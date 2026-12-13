import React, { useState, useEffect, useCallback } from 'react';
import {
  Activity,
  Send,
  Download,
  RefreshCw,
  Calendar,
  Clock,
  Plus,
  Trash2,
  CheckCircle2,
  AlertTriangle,
  FileText,
  MessageSquare,
  ShieldCheck,
  Building2,
  Users,
  TrendingUp,
  Package,
  Crown,
  Copy,
  Check,
  Save,
  Eye,
  Sliders
} from 'lucide-react';
import {
  outstockGetMonitoringReport,
  outstockDownloadMonitoringPdf,
  outstockSendMonitoringReport,
  outstockGetMonitoringConfig,
  outstockSaveMonitoringConfig,
  outstockGetMonitoringHistory
} from '../../../utils/outstockApiClient';

const WEEK_DAYS_AR = [
  { id: 0, label: 'الأحد' },
  { id: 1, label: 'الإثنين' },
  { id: 2, label: 'الثلاثاء' },
  { id: 3, label: 'الأربعاء' },
  { id: 4, label: 'الخميس' },
  { id: 5, label: 'الجمعة' },
  { id: 6, label: 'السبت' }
];

const REPORT_SECTIONS_META = [
  { key: 'financial', label: 'المالية ومبيعات الصيادلة' },
  { key: 'branches', label: 'طلبات وأرصدة الفروع' },
  { key: 'procurementKpi', label: 'تقرير المشتريات و SLA' },
  { key: 'procurementReplies', label: 'تفاصيل ردود المشتريات' },
  { key: 'customerOrders', label: 'العملاء والمحافظ والمرتجعات' },
  { key: 'deficiencies', label: 'نواقص الأدوية والعجز' },
  { key: 'complaintsAndSuppliers', label: 'الشكاوى والموردين' }
];

const getCairoTodayDate = () => {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
};

export default function OutstockMonitoringTab({ showToast, branches = [], ownerRoutingPhones = [] }) {
  // فلاتر التقرير المباشر بتوقيت القاهرة الدقيق
  const [rangeMode, setRangeMode] = useState('today');
  const [customFromDate, setCustomFromDate] = useState(getCairoTodayDate);
  const [customToDate, setCustomToDate] = useState(getCairoTodayDate);
  const [branchId, setBranchId] = useState('all');
  const [orderTypeFilter, setOrderTypeFilter] = useState('all'); // 'all' | 'customer' | 'branch'
  const [includedSections, setIncludedSections] = useState({
    financial: true,
    branches: true,
    procurementKpi: true,
    procurementReplies: true,
    customerOrders: true,
    deficiencies: true,
    complaintsAndSuppliers: true
  });

  // بيانات التقرير المجمعة
  const [reportBundle, setReportBundle] = useState(null); // { report, whatsappMessage, pdfHtml }
  const [isLoadingReport, setIsLoadingReport] = useState(true);
  const [previewMode, setPreviewMode] = useState('interactive'); // 'interactive' | 'whatsapp' | 'pdf'
  const [copiedMsg, setCopiedMsg] = useState(false);

  // إرسال يدوي وتجريبي
  const [isSendingNow, setIsSendingNow] = useState(false);
  const [isDownloadingPdf, setIsDownloadingPdf] = useState(false);
  const [sendAttachPdf, setSendAttachPdf] = useState(true);
  const [oneOffPhone, setOneOffPhone] = useState('');

  // إعدادات الأرقام المتعددة للمالك + جدولة الإرسال التلقائي
  const [config, setConfig] = useState({
    enabled: false,
    frequency: 'daily',
    dispatchTime: '22:00',
    scheduledDays: [0, 1, 2, 3, 4, 5, 6],
    reportRangeMode: 'today',
    branchScope: 'all',
    attachPdf: true,
    recipientPhones: []
  });
  const [newPhoneInput, setNewPhoneInput] = useState('');
  const [newPhoneLabel, setNewPhoneLabel] = useState('');
  const [isSavingConfig, setIsSavingConfig] = useState(false);
  const [history, setHistory] = useState([]);

  const fetchReport = useCallback(async () => {
    setIsLoadingReport(true);
    try {
      const params = {
        rangeMode,
        branchId,
        orderType: orderTypeFilter,
        sections: includedSections
      };
      if (rangeMode === 'custom') {
        params.fromDate = customFromDate;
        params.toDate = customToDate;
      }
      const res = await outstockGetMonitoringReport(params);
      if (res?.success) {
        setReportBundle({
          report: res.report,
          whatsappMessage: res.whatsappMessage,
          pdfHtml: res.pdfHtml
        });
      } else {
        showToast?.(`⚠️ ${res?.error || 'تعذر تجميع التقرير الشامل'}`);
      }
    } catch (err) {
      showToast?.(`❌ خطأ في تحميل بيانات المراقبة: ${err.message}`);
    } finally {
      setIsLoadingReport(false);
    }
  }, [rangeMode, customFromDate, customToDate, branchId, orderTypeFilter, includedSections, showToast]);

  const fetchConfigAndHistory = useCallback(async () => {
    try {
      const [cfgRes, histRes] = await Promise.all([
        outstockGetMonitoringConfig(),
        outstockGetMonitoringHistory().catch(() => null)
      ]);
      if (cfgRes?.success && cfgRes.config) {
        setConfig(cfgRes.config);
        if (cfgRes.config.includedSections && typeof cfgRes.config.includedSections === 'object') {
          setIncludedSections((prev) => ({ ...prev, ...cfgRes.config.includedSections }));
        }
      }
      if (histRes?.success && Array.isArray(histRes.history)) {
        setHistory(histRes.history);
      }
    } catch { }
  }, []);

  useEffect(() => {
    fetchReport();
  }, [fetchReport]);

  useEffect(() => {
    fetchConfigAndHistory();
  }, [fetchConfigAndHistory]);

  const handleAddRecipientPhone = () => {
    const clean = String(newPhoneInput || '').replace(/\D/g, '');
    if (!clean || clean.length !== 11 || !clean.startsWith('01')) {
      showToast?.('⚠️ يرجى إدخال رقم هاتف مصري صحيح مكون من 11 رقماً يبدأ بـ 01');
      return;
    }
    if ((config.recipientPhones || []).some((r) => r.phone === clean)) {
      showToast?.('⚠️ هذا الرقم مضاف بالفعل ضمن قائمة مستلمي التقرير الشامل');
      return;
    }
    setConfig((prev) => ({
      ...prev,
      recipientPhones: [
        ...(prev.recipientPhones || []),
        {
          phone: clean,
          label: newPhoneLabel.trim() || `مالك / مشرف #${(prev.recipientPhones || []).length + 1}`,
          active: true
        }
      ]
    }));
    setNewPhoneInput('');
    setNewPhoneLabel('');
    showToast?.('➕ تم إضافة الرقم للقائمة. لا تنسَ الضغط على "حفظ إعدادات الجدولة والأرقام" لتثبيته.');
  };

  const handleImportOwnerRoutingPhones = () => {
    if (!Array.isArray(ownerRoutingPhones) || ownerRoutingPhones.length === 0) {
      showToast?.('⚠️ لا توجد أرقام محفوظة حالياً في بطاقة المالك بالتبويب الرئيسي');
      return;
    }
    let added = 0;
    setConfig((prev) => {
      const existing = new Set((prev.recipientPhones || []).map((r) => r.phone));
      const next = [...(prev.recipientPhones || [])];
      ownerRoutingPhones.forEach((raw) => {
        const clean = String(raw || '').replace(/\D/g, '');
        if (clean.length >= 10 && !existing.has(clean)) {
          existing.add(clean);
          next.push({ phone: clean, label: 'من أرقام المالك', active: true });
          added++;
        }
      });
      return { ...prev, recipientPhones: next };
    });
    showToast?.(added > 0 ? `✅ تم استيراد ${added} رقم من أرقام المالك` : 'ℹ️ جميع أرقام المالك مضافة بالفعل');
  };

  const handleToggleRecipientActive = (phone) => {
    setConfig((prev) => ({
      ...prev,
      recipientPhones: (prev.recipientPhones || []).map((r) =>
        r.phone === phone ? { ...r, active: r.active === false } : r
      )
    }));
  };

  const handleRemoveRecipient = (phone) => {
    setConfig((prev) => ({
      ...prev,
      recipientPhones: (prev.recipientPhones || []).filter((r) => r.phone !== phone)
    }));
  };

  const handleToggleScheduledDay = (dayId) => {
    setConfig((prev) => {
      const curr = Array.isArray(prev.scheduledDays) ? prev.scheduledDays : [];
      const exists = curr.includes(dayId);
      const next = exists ? curr.filter((d) => d !== dayId) : [...curr, dayId].sort((a, b) => a - b);
      return { ...prev, scheduledDays: next.length > 0 ? next : [dayId] };
    });
  };

  const handleSaveConfig = async () => {
    setIsSavingConfig(true);
    try {
      const res = await outstockSaveMonitoringConfig({
        ...config,
        includedSections
      });
      if (res?.success) {
        setConfig(res.config);
        showToast?.('✅ تم حفظ أرقام المالك وجدولة التقرير الشامل بنجاح!');
      } else {
        showToast?.(`⚠️ ${res?.error || 'تعذر حفظ الإعدادات'}`);
      }
    } catch (err) {
      showToast?.(`❌ ${err.message}`);
    } finally {
      setIsSavingConfig(false);
    }
  };

  const handleSendReportNow = async (attachPdfFlag = sendAttachPdf, overrideSinglePhone = null) => {
    const activeConfiguredPhones = (config.recipientPhones || []).filter((r) => r.active !== false).map((r) => r.phone);
    const targetPhones = overrideSinglePhone ? [overrideSinglePhone] : activeConfiguredPhones;
    if (targetPhones.length === 0) {
      showToast?.('⚠️ يرجى إضافة وتفعيل رقم واحد على الأقل للمالك لاستلام التقرير');
      return;
    }

    setIsSendingNow(true);
    try {
      const payload = {
        rangeMode,
        branchId,
        orderType: orderTypeFilter,
        includedSections,
        customPhones: targetPhones,
        attachPdf: attachPdfFlag
      };
      if (rangeMode === 'custom') {
        payload.fromDate = customFromDate;
        payload.toDate = customToDate;
      }
      const res = await outstockSendMonitoringReport(payload);
      if (res?.success) {
        showToast?.(res.message || '🚀 تم إرسال التقرير الشامل بنجاح!');
        fetchConfigAndHistory();
      } else {
        showToast?.(`⚠️ ${res?.error || 'فشل إرسال التقرير الشامل'}`);
      }
    } catch (err) {
      showToast?.(`❌ خطأ أثناء الإرسال: ${err.message}`);
    } finally {
      setIsSendingNow(false);
    }
  };

  const handleDownloadPdf = async () => {
    setIsDownloadingPdf(true);
    try {
      const params = { rangeMode, branchId, orderType: orderTypeFilter, sections: includedSections };
      if (rangeMode === 'custom') {
        params.fromDate = customFromDate;
        params.toDate = customToDate;
      }
      const res = await outstockDownloadMonitoringPdf(params);
      if (res?.success) {
        showToast?.('📄 تم تحميل ملف الـ PDF التنفيذي بنجاح!');
      } else {
        showToast?.(`⚠️ ${res?.error || 'تعذر توليد الـ PDF'}`);
      }
    } finally {
      setIsDownloadingPdf(false);
    }
  };

  const rpt = reportBundle?.report;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px', direction: 'rtl' }}>
      {/* ── 1. لوحة أرقام المالك المتعددة + جدولة الموعد التلقائي ── */}
      <div style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))',
        gap: '16px'
      }}>
        {/* بطاقة أرقام المالك المستلمة للتقرير الشامل */}
        <div style={{
          background: '#ffffff',
          border: '1.5px solid #10b981',
          borderRadius: '16px',
          padding: '18px',
          display: 'flex',
          flexDirection: 'column',
          gap: '12px',
          boxShadow: '0 4px 14px rgba(16, 185, 129, 0.06)'
        }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <Crown size={18} color="#eab308" />
              <h4 style={{ margin: 0, fontSize: '14.5px', fontWeight: '900', color: '#065f46' }}>
                أرقام المالك المستلمة للتقرير الشامل ({(config.recipientPhones || []).filter((x) => x.active !== false).length} مفعّل)
              </h4>
            </div>
            <button
              type="button"
              onClick={handleImportOwnerRoutingPhones}
              className="outstock-btn outstock-btn-secondary"
              style={{ fontSize: '11px', padding: '4px 10px', borderColor: '#86efac', color: '#15803d' }}
            >
              <span>استيراد أرقام المالك</span>
            </button>
          </div>

          <p style={{ margin: 0, fontSize: '11.5px', color: '#64748b' }}>
            أضف أكثر من رقم للمالك أو الشركاء ليصلهم التقرير التنفيذي (رسالة + PDF) تلقائياً أو عند الإرسال الفوري.
          </p>

          {/* قائمة الأرقام المضافة */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', maxHeight: '150px', overflowY: 'auto' }}>
            {(config.recipientPhones || []).length === 0 ? (
              <div style={{ fontSize: '12px', color: '#94a3b8', padding: '10px', background: '#f8fafc', borderRadius: '8px', textAlign: 'center' }}>
                لا توجد أرقام مضافة بعد — أضف رقم المالك أدناه.
              </div>
            ) : (
              (config.recipientPhones || []).map((rec) => (
                <div
                  key={rec.phone}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '8px',
                    padding: '7px 10px',
                    borderRadius: '10px',
                    background: rec.active !== false ? '#f0fdf4' : '#f8fafc',
                    border: rec.active !== false ? '1px solid #86efac' : '1px solid #e2e8f0'
                  }}
                >
                  <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', flex: 1 }}>
                    <input
                      type="checkbox"
                      checked={rec.active !== false}
                      onChange={() => handleToggleRecipientActive(rec.phone)}
                    />
                    <span dir="ltr" style={{ fontWeight: '900', fontSize: '12.5px', color: '#0f172a' }}>{rec.phone}</span>
                    <span style={{ fontSize: '11px', color: '#475569', background: '#ffffff', padding: '1px 7px', borderRadius: '8px', border: '1px solid #e2e8f0' }}>
                      {rec.label || 'مالك'}
                    </span>
                  </label>
                  <button
                    type="button"
                    onClick={() => handleRemoveRecipient(rec.phone)}
                    style={{ background: 'none', border: 'none', color: '#dc2626', cursor: 'pointer', padding: '2px 4px' }}
                    title="حذف الرقم"
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              ))
            )}
          </div>

          {/* إضافة رقم جديد */}
          <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
            <input
              type="tel"
              value={newPhoneInput}
              onChange={(e) => setNewPhoneInput(e.target.value.replace(/\D/g, '').slice(0, 11))}
              placeholder="رقم الهاتف 01xxxxxxxxx"
              className="outstock-form-input"
              dir="ltr"
              style={{ flex: '1.2', minWidth: '130px', height: '36px', fontSize: '12px', textAlign: 'right' }}
            />
            <input
              type="text"
              value={newPhoneLabel}
              onChange={(e) => setNewPhoneLabel(e.target.value)}
              placeholder="الاسم/الصفة (اختياري)"
              className="outstock-form-input"
              style={{ flex: '1', minWidth: '110px', height: '36px', fontSize: '12px' }}
            />
            <button
              type="button"
              onClick={handleAddRecipientPhone}
              className="outstock-btn outstock-btn-primary"
              style={{ height: '36px', padding: '0 12px', fontSize: '12px', fontWeight: '800' }}
            >
              <Plus size={14} />
              <span>إضافة</span>
            </button>
          </div>
        </div>

        {/* بطاقة جدولة الموعد التلقائي للإرسال */}
        <div style={{
          background: '#ffffff',
          border: '1.5px solid #0284c7',
          borderRadius: '16px',
          padding: '18px',
          display: 'flex',
          flexDirection: 'column',
          gap: '12px',
          boxShadow: '0 4px 14px rgba(2, 132, 199, 0.06)'
        }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <Clock size={18} color="#0284c7" />
              <h4 style={{ margin: 0, fontSize: '14.5px', fontWeight: '900', color: '#0c4a6e' }}>
                جدولة الموعد التلقائي للتقرير الشامل
              </h4>
            </div>
            <label style={{ display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer', fontSize: '12px', fontWeight: '900', color: config.enabled ? '#15803d' : '#64748b' }}>
              <input
                type="checkbox"
                checked={Boolean(config.enabled)}
                onChange={(e) => setConfig((prev) => ({ ...prev, enabled: e.target.checked }))}
              />
              <span>{config.enabled ? 'مفعّل تلقائياً 🟢' : 'متوقف'}</span>
            </label>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: '8px' }}>
            <div>
              <label style={{ fontSize: '11px', fontWeight: '800', color: '#475569', display: 'block', marginBottom: '3px' }}>
                التوقيت المحدد (بتوقيت مصر):
              </label>
              <input
                type="time"
                value={config.dispatchTime || '22:00'}
                onChange={(e) => setConfig((prev) => ({ ...prev, dispatchTime: e.target.value }))}
                className="outstock-form-input"
                style={{ height: '36px', fontSize: '13px', fontWeight: '800' }}
              />
            </div>
            <div>
              <label style={{ fontSize: '11px', fontWeight: '800', color: '#475569', display: 'block', marginBottom: '3px' }}>
                دورية الإرسال:
              </label>
              <select
                value={config.frequency || 'daily'}
                onChange={(e) => setConfig((prev) => ({ ...prev, frequency: e.target.value }))}
                className="outstock-form-select"
                style={{ height: '36px', fontSize: '12px', fontWeight: '700' }}
              >
                <option value="daily">يومياً في نفس الموعد</option>
                <option value="weekly">أيام محددة أسبوعياً</option>
              </select>
            </div>
            <div>
              <label style={{ fontSize: '11px', fontWeight: '800', color: '#475569', display: 'block', marginBottom: '3px' }}>
                نطاق بيانات الجدولة:
              </label>
              <select
                value={config.reportRangeMode || 'today'}
                onChange={(e) => setConfig((prev) => ({ ...prev, reportRangeMode: e.target.value }))}
                className="outstock-form-select"
                style={{ height: '36px', fontSize: '12px', fontWeight: '700' }}
              >
                <option value="today">تقرير اليوم الحالي</option>
                <option value="yesterday">تقرير يوم أمس</option>
                <option value="last_7_days">آخر 7 أيام</option>
                <option value="month_to_date">الشهر حتى تاريخه</option>
              </select>
            </div>
            <div>
              <label style={{ fontSize: '11px', fontWeight: '800', color: '#475569', display: 'block', marginBottom: '3px' }}>
                نطاق الفروع بالجدولة:
              </label>
              <select
                value={config.branchScope || 'all'}
                onChange={(e) => setConfig((prev) => ({ ...prev, branchScope: e.target.value }))}
                className="outstock-form-select"
                style={{ height: '36px', fontSize: '12px', fontWeight: '700' }}
              >
                <option value="all">🏢 كافة الفروع ({branches.length})</option>
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>{b.name}</option>
                ))}
              </select>
            </div>
          </div>

          {config.frequency === 'weekly' && (
            <div>
              <div style={{ fontSize: '11px', fontWeight: '800', color: '#475569', marginBottom: '5px' }}>
                اختر أيام الإرسال الأسبوعية:
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '5px' }}>
                {WEEK_DAYS_AR.map((d) => {
                  const active = (config.scheduledDays || []).includes(d.id);
                  return (
                    <button
                      key={d.id}
                      type="button"
                      onClick={() => handleToggleScheduledDay(d.id)}
                      style={{
                        padding: '4px 9px',
                        borderRadius: '14px',
                        fontSize: '11px',
                        fontWeight: '800',
                        border: active ? '1px solid #0284c7' : '1px solid #cbd5e1',
                        background: active ? '#e0f2fe' : '#f8fafc',
                        color: active ? '#0369a1' : '#64748b',
                        cursor: 'pointer'
                      }}
                    >
                      {d.label}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px', marginTop: 'auto' }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', fontWeight: '800', color: '#0f766e', cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={config.attachPdf !== false}
                onChange={(e) => setConfig((prev) => ({ ...prev, attachPdf: e.target.checked }))}
              />
              <span>إرفاق ملف PDF احترافي مع الجدولة</span>
            </label>

            <button
              type="button"
              onClick={handleSaveConfig}
              disabled={isSavingConfig}
              className="outstock-btn outstock-btn-primary"
              style={{ fontSize: '12.5px', fontWeight: '900', padding: '8px 16px' }}
            >
              <Save size={14} />
              <span>{isSavingConfig ? 'جاري الحفظ...' : 'حفظ إعدادات الجدولة والأرقام'}</span>
            </button>
          </div>
        </div>
      </div>

      {/* ── 2. شريط الفلاتر وإرسال التقرير الشامل فوراً ── */}
      <div style={{
        background: '#ffffff',
        border: '1.5px solid #cbd5e1',
        borderRadius: '16px',
        padding: '16px 18px',
        display: 'flex',
        flexDirection: 'column',
        gap: '12px'
      }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            <span style={{ fontSize: '11.5px', fontWeight: '800', color: '#475569' }}>الأقسام المضمنة:</span>
            {REPORT_SECTIONS_META.map((sec) => {
              const checked = includedSections[sec.key] !== false;
              return (
                <label
                  key={sec.key}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '4px',
                    padding: '4px 10px',
                    borderRadius: '99px',
                    border: checked ? '1.5px solid #0d9488' : '1px solid #cbd5e1',
                    background: checked ? '#f0fdfa' : '#f8fafc',
                    color: checked ? '#0f766e' : '#64748b',
                    fontSize: '11.5px',
                    fontWeight: 800,
                    cursor: 'pointer'
                  }}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={(e) => setIncludedSections((prev) => ({ ...prev, [sec.key]: e.target.checked }))}
                    style={{ accentColor: '#0d9488' }}
                  />
                  <span>{sec.label}</span>
                </label>
              );
            })}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            <Activity size={18} color="#0d9488" />
            <span style={{ fontSize: '14.5px', fontWeight: '900', color: '#0f172a' }}>
              نطاق التقرير المباشر والإرسال الفوري:
            </span>
            <select
              value={rangeMode}
              onChange={(e) => setRangeMode(e.target.value)}
              className="outstock-form-select"
              style={{ height: '36px', fontSize: '12px', fontWeight: '800', minWidth: '140px' }}
            >
              <option value="today">📅 اليوم</option>
              <option value="yesterday">📅 أمس</option>
              <option value="last_7_days">📅 آخر 7 أيام</option>
              <option value="month_to_date">📅 الشهر الحالي</option>
              <option value="custom">📅 فترة مخصصة</option>
            </select>

            {rangeMode === 'custom' && (
              <>
                <input type="date" value={customFromDate} onChange={(e) => setCustomFromDate(e.target.value)} className="outstock-form-input" style={{ height: '36px', fontSize: '12px' }} />
                <span style={{ fontSize: '12px', color: '#64748b' }}>إلى</span>
                <input type="date" value={customToDate} onChange={(e) => setCustomToDate(e.target.value)} className="outstock-form-input" style={{ height: '36px', fontSize: '12px' }} />
              </>
            )}

            <select
              value={branchId}
              onChange={(e) => setBranchId(e.target.value)}
              className="outstock-form-select"
              style={{ height: '36px', fontSize: '12px', fontWeight: '800', minWidth: '165px' }}
            >
              <option value="all">🏢 كافة الفروع ({branches.length})</option>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>{b.name}</option>
              ))}
            </select>

            <select
              value={orderTypeFilter}
              onChange={(e) => setOrderTypeFilter(e.target.value)}
              className="outstock-form-select"
              style={{ height: '36px', fontSize: '12px', fontWeight: '800', minWidth: '155px' }}
            >
              <option value="all">🌐 الكل (عملاء + عجز فرع)</option>
              <option value="customer">👤 طلبات العملاء فقط</option>
              <option value="branch">📦 عجز الفروع فقط</option>
            </select>

            <button
              type="button"
              onClick={fetchReport}
              disabled={isLoadingReport}
              className="outstock-btn outstock-btn-secondary"
              style={{ height: '36px', fontSize: '12px' }}
            >
              <RefreshCw size={14} className={isLoadingReport ? 'animate-spin' : ''} />
              <span>تحديث البيانات</span>
            </button>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            <span style={{ fontSize: '11.5px', fontWeight: '800', color: '#475569' }}>الأقسام المضمنة:</span>
            {REPORT_SECTIONS_META.map((sec) => {
              const checked = includedSections[sec.key] !== false;
              return (
                <label
                  key={sec.key}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '4px',
                    padding: '4px 10px',
                    borderRadius: '99px',
                    border: checked ? '1.5px solid #0d9488' : '1px solid #cbd5e1',
                    background: checked ? '#f0fdfa' : '#f8fafc',
                    color: checked ? '#0f766e' : '#64748b',
                    fontSize: '11.5px',
                    fontWeight: 800,
                    cursor: 'pointer'
                  }}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={(e) => setIncludedSections((prev) => ({ ...prev, [sec.key]: e.target.checked }))}
                    style={{ accentColor: '#0d9488' }}
                  />
                  <span>{sec.label}</span>
                </label>
              );
            })}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            <button
              type="button"
              onClick={handleDownloadPdf}
              disabled={isDownloadingPdf || isLoadingReport}
              className="outstock-btn outstock-btn-secondary"
              style={{ height: '38px', fontSize: '12.5px', fontWeight: '800', borderColor: '#0284c7', color: '#0369a1' }}
            >
              <Download size={15} />
              <span>{isDownloadingPdf ? 'جاري التوليد...' : 'تحميل PDF'}</span>
            </button>

            <button
              type="button"
              onClick={() => handleSendReportNow(sendAttachPdf, null)}
              disabled={isSendingNow || isLoadingReport}
              className="outstock-btn"
              style={{
                height: '38px',
                padding: '0 16px',
                fontSize: '13px',
                fontWeight: '900',
                border: 'none',
                borderRadius: '10px',
                background: 'linear-gradient(135deg, #0d9488 0%, #0f766e 100%)',
                color: '#ffffff',
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '7px',
                boxShadow: '0 4px 12px rgba(13, 148, 136, 0.25)'
              }}
            >
              <Send size={15} />
              <span>{isSendingNow ? 'جاري الإرسال...' : 'إرسال التقرير الشامل الآن (رسالة + PDF) 🚀'}</span>
            </button>
          </div>
        </div>

        {/* تخصيص الأقسام المضمنة + إرسال سريع لرقم مخصص */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px', borderTop: '1px solid #f1f5f9', paddingTop: '10px' }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center' }}>
            <span style={{ fontSize: '11.5px', fontWeight: '800', color: '#475569' }}>الأقسام المضمنة:</span>
            {REPORT_SECTIONS_META.map((sec) => {
              const active = includedSections[sec.key] !== false;
              return (
                <button
                  key={sec.key}
                  type="button"
                  onClick={() => setIncludedSections((prev) => ({ ...prev, [sec.key]: !active }))}
                  style={{
                    padding: '3px 9px',
                    borderRadius: '14px',
                    fontSize: '11px',
                    fontWeight: '800',
                    border: active ? '1px solid #0d9488' : '1px solid #cbd5e1',
                    background: active ? '#f0fdfa' : '#f8fafc',
                    color: active ? '#0f766e' : '#94a3b8',
                    cursor: 'pointer'
                  }}
                >
                  {active ? '✓ ' : ''}{sec.label}
                </button>
              );
            })}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: '11.5px', fontWeight: '700', color: '#334155', cursor: 'pointer' }}>
              <input type="checkbox" checked={sendAttachPdf} onChange={(e) => setSendAttachPdf(e.target.checked)} />
              <span>إرفاق PDF</span>
            </label>
            <input
              type="tel"
              value={oneOffPhone}
              onChange={(e) => setOneOffPhone(e.target.value.replace(/\D/g, '').slice(0, 11))}
              placeholder="إرسال سريع لرقم 01..."
              className="outstock-form-input"
              dir="ltr"
              style={{ width: '140px', height: '32px', fontSize: '11.5px', textAlign: 'right' }}
            />
            <button
              type="button"
              onClick={() => {
                if (oneOffPhone.length < 10) {
                  showToast?.('⚠️ أدخل رقم هاتف صحيح');
                  return;
                }
                handleSendReportNow(sendAttachPdf, oneOffPhone);
              }}
              disabled={isSendingNow}
              className="outstock-btn outstock-btn-secondary"
              style={{ height: '32px', fontSize: '11.5px', padding: '0 10px' }}
            >
              إرسال للرقم
            </button>
          </div>
        </div>
      </div>

      {/* ── 3. بطاقات المؤشرات السريعة والمعاينة الثلاثية ── */}
      {isLoadingReport ? (
        <div style={{ background: '#ffffff', borderRadius: '16px', padding: '40px', textAlign: 'center', color: '#64748b', border: '1px solid #cbd5e1' }}>
          ⏳ جاري تحليل كافة تقارير النظام والفروع والمشتريات والنواقص...
        </div>
      ) : rpt && (
        <>
          <div className="outstock-stats-grid">
            <div className="outstock-stat-card">
              <div className="outstock-stat-info">
                <p>مؤشر صحة منظومة OutStock</p>
                <h3 style={{ color: rpt.meta.healthScore >= 85 ? '#16a34a' : rpt.meta.healthScore >= 65 ? '#d97706' : '#dc2626' }}>
                  {rpt.meta.healthScore}%
                </h3>
                <span style={{ fontSize: '11px', color: '#64748b' }}>{rpt.meta.healthBadge}</span>
              </div>
              <div className="outstock-stat-icon" style={{ background: '#f0fdf4', color: '#16a34a' }}><ShieldCheck size={22} /></div>
            </div>

            <div className="outstock-stat-card">
              <div className="outstock-stat-info">
                <p>المبيعات المسلمة والعربونات</p>
                <h3 style={{ color: '#0f766e' }}>{rpt.financial.deliveredSales.toLocaleString()} ج.م</h3>
                <span style={{ fontSize: '11px', color: '#64748b' }}>عربونات: {rpt.financial.totalDeposits.toLocaleString()} | متبقي: {rpt.financial.pendingReceivables.toLocaleString()}</span>
              </div>
              <div className="outstock-stat-icon" style={{ background: '#ccfbf1', color: '#0f766e' }}><TrendingUp size={22} /></div>
            </div>

            <div className="outstock-stat-card">
              <div className="outstock-stat-info">
                <p>كفاءة المشتريات ومتوسط SLA</p>
                <h3 style={{ color: '#0284c7' }}>{rpt.procurement.fulfillmentRate}%</h3>
                <span style={{ fontSize: '11px', color: '#64748b' }}>الاستجابة: {rpt.procurement.avgResponseFormatted} | معلق: {rpt.procurement.allLivePendingCount}</span>
              </div>
              <div className="outstock-stat-icon" style={{ background: '#e0f2fe', color: '#0284c7' }}><Package size={22} /></div>
            </div>

            <div className="outstock-stat-card">
              <div className="outstock-stat-info">
                <p>نواقص الأدوية والشكاوى المفتوحة</p>
                <h3 style={{ color: '#dc2626' }}>{rpt.deficiencies.activeShortages} نقص</h3>
                <span style={{ fontSize: '11px', color: '#64748b' }}>أُعيد توفيره: {rpt.deficiencies.restockedWaitingContact} | شكاوى: {rpt.complaintsAndSuppliers.pendingOwnerComplaintsCount}</span>
              </div>
              <div className="outstock-stat-icon" style={{ background: '#fee2e2', color: '#dc2626' }}><AlertTriangle size={22} /></div>
            </div>
          </div>

          {rpt.urgentAlerts?.length > 0 && (
            <div style={{ background: '#fffbeb', border: '1.5px solid #fcd34d', borderRadius: '14px', padding: '12px 16px' }}>
              <div style={{ fontWeight: '900', color: '#92400e', fontSize: '13px', marginBottom: '6px' }}>
                🚨 تنبيهات عاجلة تتطلب تدخل المالك ({rpt.urgentAlerts.length}):
              </div>
              <ul style={{ margin: 0, paddingRight: '20px', fontSize: '12px', color: '#78350f', lineHeight: 1.7 }}>
                {rpt.urgentAlerts.map((a, idx) => <li key={idx}>{a}</li>)}
              </ul>
            </div>
          )}

          {/* تبويبات المعاينة */}
          <div style={{ background: '#ffffff', border: '1.5px solid #cbd5e1', borderRadius: '16px', padding: '16px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px', marginBottom: '14px', borderBottom: '1px solid #e2e8f0', paddingBottom: '10px' }}>
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  onClick={() => setPreviewMode('interactive')}
                  className={`outstock-btn ${previewMode === 'interactive' ? 'outstock-btn-primary' : 'outstock-btn-secondary'}`}
                  style={{ fontSize: '12.5px', padding: '6px 14px' }}
                >
                  <Eye size={14} />
                  <span>عرض البيانات الشامل</span>
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewMode('whatsapp')}
                  className={`outstock-btn ${previewMode === 'whatsapp' ? 'outstock-btn-primary' : 'outstock-btn-secondary'}`}
                  style={{ fontSize: '12.5px', padding: '6px 14px' }}
                >
                  <MessageSquare size={14} />
                  <span>معاينة رسالة الواتساب</span>
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewMode('pdf')}
                  className={`outstock-btn ${previewMode === 'pdf' ? 'outstock-btn-primary' : 'outstock-btn-secondary'}`}
                  style={{ fontSize: '12.5px', padding: '6px 14px' }}
                >
                  <FileText size={14} />
                  <span>معاينة ملف الـ PDF الاحترافي</span>
                </button>
              </div>

              {previewMode === 'whatsapp' && (
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard?.writeText(reportBundle.whatsappMessage || '');
                    setCopiedMsg(true);
                    setTimeout(() => setCopiedMsg(false), 1800);
                  }}
                  className="outstock-btn outstock-btn-secondary"
                  style={{ fontSize: '12px', padding: '5px 12px' }}
                >
                  {copiedMsg ? <Check size={13} color="#16a34a" /> : <Copy size={13} />}
                  <span>{copiedMsg ? 'تم النسخ' : 'نسخ نص الرسالة'}</span>
                </button>
              )}
            </div>

            {previewMode === 'interactive' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                {/* جدول الفروع */}
                <div>
                  <h4 style={{ margin: '0 0 8px', fontSize: '13.5px', fontWeight: '900', color: '#0f766e' }}>
                    🏢 أداء الفروع وطلباتها وأرصدتها ({rpt.branches.matrix.length} فرع)
                  </h4>
                  <div style={{ overflowX: 'auto' }}>
                    <table className="outstock-table" style={{ width: '100%', fontSize: '12px' }}>
                      <thead>
                        <tr>
                          <th>الفرع</th><th>الإجمالي</th><th>المسلمة</th><th>المعلقة</th><th>الجاهزة</th><th>المحولة</th><th>العهدة</th><th>المبيعات</th><th>العربونات</th><th>المتبقي</th>
                        </tr>
                      </thead>
                      <tbody>
                        {rpt.branches.matrix.map((b) => (
                          <tr key={b.id}>
                            <td style={{ fontWeight: '800' }}>{b.name}</td>
                            <td>{b.totalOrders}</td>
                            <td style={{ color: '#15803d', fontWeight: '800' }}>{b.deliveredOrders}</td>
                            <td style={{ color: '#d97706', fontWeight: '800' }}>{b.pendingOrders}</td>
                            <td style={{ color: '#0284c7', fontWeight: '800' }}>{b.readyOrders}</td>
                            <td>{b.transferredOrders}</td>
                            <td>{b.stagingStockQty}</td>
                            <td style={{ fontWeight: '800' }}>{b.deliveredSales.toFixed(2)}</td>
                            <td>{b.depositsCollected.toFixed(2)}</td>
                            <td>{b.remainingAmount.toFixed(2)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* كفاءة فريق المشتريات */}
                <div>
                  <h4 style={{ margin: '0 0 8px', fontSize: '13.5px', fontWeight: '900', color: '#0284c7' }}>
                    ⚡ كفاءة مسؤولي المشتريات وسرعة الاستجابة ({rpt.procurement.teamKpis.length} عضو)
                  </h4>
                  <div style={{ overflowX: 'auto' }}>
                    <table className="outstock-table" style={{ width: '100%', fontSize: '12px' }}>
                      <thead>
                        <tr>
                          <th>المسؤول</th><th>المعالجة</th><th>موفر</th><th>معدل كمية</th><th>تجهيز</th><th>عجز</th><th>التلبية %</th><th>متوسط الرد</th><th>قيمة الموفر</th>
                        </tr>
                      </thead>
                      <tbody>
                        {rpt.procurement.teamKpis.length === 0 ? (
                          <tr><td colSpan={9} style={{ textAlign: 'center', color: '#94a3b8' }}>لا توجد ردود مشتريات مسجلة في هذه الفترة</td></tr>
                        ) : rpt.procurement.teamKpis.map((m) => (
                          <tr key={m.name}>
                            <td style={{ fontWeight: '800' }}>{m.name}</td>
                            <td>{m.totalHandled}</td>
                            <td style={{ color: '#15803d', fontWeight: '800' }}>{m.fulfilled}</td>
                            <td>{m.modified}</td>
                            <td>{m.inPreparation}</td>
                            <td style={{ color: '#dc2626', fontWeight: '800' }}>{m.unavailable}</td>
                            <td><strong>{m.fulfillmentRate}%</strong></td>
                            <td>{m.avgResponseFormatted}</td>
                            <td>{m.totalValue.toFixed(2)} ج.م</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* تفاصيل ردود المشتريات */}
                <div>
                  <h4 style={{ margin: '0 0 8px', fontSize: '13.5px', fontWeight: '900', color: '#0f172a' }}>
                    📋 أحدث تفاصيل ردود المشتريات ({rpt.procurement.repliedItemsDetails.length})
                  </h4>
                  <div style={{ overflowX: 'auto', maxHeight: '260px' }}>
                    <table className="outstock-table" style={{ width: '100%', fontSize: '11.5px' }}>
                      <thead>
                        <tr>
                          <th>الصنف</th><th>الفرع</th><th>الطلب</th><th>الكمية</th><th>القرار</th><th>المسؤول</th><th>الملاحظات</th>
                        </tr>
                      </thead>
                      <tbody>
                        {rpt.procurement.repliedItemsDetails.length === 0 ? (
                          <tr><td colSpan={7} style={{ textAlign: 'center', color: '#94a3b8' }}>لا توجد ردود مسجلة</td></tr>
                        ) : rpt.procurement.repliedItemsDetails.map((it, idx) => (
                          <tr key={idx}>
                            <td style={{ fontWeight: '800' }}>{it.medicationName}</td>
                            <td>{it.branchName}</td>
                            <td>#{it.orderNumber}</td>
                            <td>{it.decisionCode === 'modified' ? `${it.originalQuantity} ➔ ${it.quantity}` : it.quantity} {it.unitType}</td>
                            <td><strong>{it.decision}</strong></td>
                            <td>{it.repliedBy}</td>
                            <td style={{ color: '#64748b' }}>{it.notes || '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            )}

            {previewMode === 'whatsapp' && (
              <div style={{
                background: '#efeae2',
                borderRadius: '14px',
                padding: '16px',
                border: '1px solid #cbd5e1'
              }}>
                <pre style={{
                  margin: 0,
                  whiteSpace: 'pre-wrap',
                  fontFamily: 'Cairo, Tajawal, sans-serif',
                  fontSize: '13px',
                  lineHeight: 1.7,
                  background: '#d9fdd3',
                  padding: '14px 16px',
                  borderRadius: '12px',
                  color: '#111b21'
                }}>
                  {reportBundle.whatsappMessage}
                </pre>
              </div>
            )}

            {previewMode === 'pdf' && (
              <iframe
                title="OutStock Comprehensive PDF Preview"
                srcDoc={reportBundle.pdfHtml}
                style={{
                  width: '100%',
                  height: '720px',
                  border: '1.5px solid #cbd5e1',
                  borderRadius: '12px',
                  background: '#ffffff'
                }}
              />
            )}
          </div>

          {/* ── 4. سجل الإرسالات السابقة ── */}
          <div style={{ background: '#ffffff', border: '1.5px solid #cbd5e1', borderRadius: '16px', padding: '16px' }}>
            <h4 style={{ margin: '0 0 10px', fontSize: '14px', fontWeight: '900', color: '#0f172a' }}>
              📜 سجل عمليات إرسال التقرير الشامل ({history.length})
            </h4>
            {history.length === 0 ? (
              <div style={{ textAlign: 'center', padding: '16px', color: '#94a3b8', fontSize: '12px' }}>
                لم يتم إرسال تقارير مراقبة شاملة بعد.
              </div>
            ) : (
              <div style={{ overflowX: 'auto' }}>
                <table className="outstock-table" style={{ width: '100%', fontSize: '12px' }}>
                  <thead>
                    <tr>
                      <th>التاريخ والوقت</th><th>النوع</th><th>الفترة المغطاة</th><th>الأرقام</th><th>النجاح / الفشل</th><th>PDF</th><th>صحة النظام</th><th>الحالة</th>
                    </tr>
                  </thead>
                  <tbody>
                    {history.map((h) => (
                      <tr key={h.id}>
                        <td>{new Date(h.dispatched_at).toLocaleString('ar-EG')}</td>
                        <td>{h.dispatch_type === 'scheduled' ? '⏰ مجدول آلياً' : '🚀 إرسال يدوي'}</td>
                        <td>{h.period_from} ➔ {h.period_to}</td>
                        <td>{Array.isArray(h.recipient_phones) ? h.recipient_phones.join('، ') : '—'}</td>
                        <td>✅ {h.sent_count} / ❌ {h.failed_count}</td>
                        <td>{h.attach_pdf ? 'نعم 📄' : 'نص فقط'}</td>
                        <td><strong>{h.health_score}%</strong></td>
                        <td>
                          <span style={{
                            padding: '2px 8px',
                            borderRadius: '10px',
                            fontSize: '11px',
                            fontWeight: '800',
                            background: h.status === 'success' ? '#dcfce7' : '#fee2e2',
                            color: h.status === 'success' ? '#15803d' : '#dc2626'
                          }}>
                            {h.status === 'success' ? 'تم التسليم' : 'فشل'}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
