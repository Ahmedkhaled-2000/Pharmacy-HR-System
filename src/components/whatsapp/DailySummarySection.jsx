import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  Clock, Calendar, Send, Download, Copy, Check, RefreshCw, Sparkles,
  ShieldCheck, AlertTriangle, CheckCircle2, XCircle, Phone, Plus, Trash2,
  FileText, Layers, TrendingUp, Users, DollarSign, Wifi, Building2, Eye,
  ChevronRight, ChevronLeft, AlertCircle, Info, Sliders, CheckSquare,
  Package, ShoppingCart, Truck, AlertOctagon, MessageSquare
} from 'lucide-react';
import {
  compileDailySummaryData,
  formatDailySummaryWhatsAppMessage,
  formatArabicDate
} from '../../utils/dailySummaryEngine';

export default function DailySummarySection({
  state,
  setState,
  saveState,
  showToast
}) {
  // التاريخ المختار للملخص (افتراضياً: يوم أمس المنقضي، وهو اليوم المعتمد للإرسال الآلي)
  const [selectedDate, setSelectedDate] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() - 1);
    return d.toISOString().slice(0, 10);
  });
  const [isLoading, setIsLoading] = useState(false);
  const [isSavingConfig, setIsSavingConfig] = useState(false);
  const [isSending, setIsSending] = useState(false);
  const [isCopied, setIsCopied] = useState(false);

  // حالة النافذة المنبثقة للإرسال الفوري التجريبي
  const [showSendModal, setShowSendModal] = useState(false);
  const [testSendPhone, setTestSendPhone] = useState('');
  const [testSendMode, setTestSendMode] = useState('all'); // 'all' | 'custom'
  const [testAttachPdf, setTestAttachPdf] = useState(true);

  // إعدادات وجدولة الملخص اليومي (مع الافتراضيات: 03:00 ص، تفعيل PDF، الأرقام)
  const [summaryConfig, setSummaryConfig] = useState(() => {
    const orgConfig = state?.orgSettings?.dailySummaryConfig || {};
    const fallbackPhones = state?.orgSettings?.biometricWhatsAppAlerts?.recipientPhones || [];
    return {
      enabled: orgConfig.enabled !== false,
      dispatchTime: orgConfig.dispatchTime || '03:00', // الافتراضي 03:00 فجراً
      attachPdfReport: orgConfig.attachPdfReport !== false,
      recipientPhones: (Array.isArray(orgConfig.recipientPhones) && orgConfig.recipientPhones.length > 0)
        ? orgConfig.recipientPhones
        : fallbackPhones,
      lastDispatchedDate: orgConfig.lastDispatchedDate || '',
      lastDispatchedAt: orgConfig.lastDispatchedAt || null
    };
  });

  const [newRecipientPhone, setNewRecipientPhone] = useState('');

  // جلب إعدادات الجدولة من الخادم عند بدء التحميل
  const fetchConfigFromServer = useCallback(async () => {
    try {
      const resp = await fetch('/api/whatsapp/daily-summary/config', {
        headers: {
          'Authorization': `Bearer ${localStorage.getItem('app_auth_token') || ''}`,
          'X-App-Role': localStorage.getItem('app_auth_role') || 'owner'
        }
      });
      if (resp.ok) {
        const data = await resp.json();
        if (data.success && data.config) {
          setSummaryConfig((prev) => ({
            ...prev,
            ...data.config,
            recipientPhones: Array.isArray(data.config.recipientPhones) && data.config.recipientPhones.length > 0
              ? data.config.recipientPhones
              : (prev.recipientPhones || [])
          }));
        }
      }
    } catch (err) {
      console.warn('[Fetch Daily Summary Config Error]:', err.message);
    }
  }, []);

  useEffect(() => {
    fetchConfigFromServer();
  }, [fetchConfigFromServer]);

  // ── جلب بيانات الملخص الشامل المعتمدة من الخادم متضمنة دورة النواقص والمشتريات (OutStock) ──
  const [serverSummary, setServerSummary] = useState(null);
  const [isFetchingServerSummary, setIsFetchingServerSummary] = useState(false);

  useEffect(() => {
    let isCancelled = false;
    const fetchServerSummary = async () => {
      setIsFetchingServerSummary(true);
      try {
        const resp = await fetch(`/api/whatsapp/daily-summary?date=${selectedDate}`, {
          headers: {
            'Authorization': `Bearer ${localStorage.getItem('app_auth_token') || ''}`,
            'X-App-Role': localStorage.getItem('app_auth_role') || 'owner'
          }
        });
        if (resp.ok) {
          const data = await resp.json();
          if (!isCancelled && data.success && data.summary) {
            setServerSummary(data);
          }
        }
      } catch (e) {
        console.warn('[Fetch Server Daily Summary Error]:', e.message);
      } finally {
        if (!isCancelled) setIsFetchingServerSummary(false);
      }
    };
    fetchServerSummary();
    return () => { isCancelled = true; };
  }, [selectedDate]);

  // حساب بيانات الملخص محلياً ولحظياً كاحتياطي فوري
  const localSummaryData = useMemo(() => {
    return compileDailySummaryData(state, selectedDate);
  }, [state, selectedDate]);

  // صياغة نص رسالة الواتساب المحلية
  const formattedTextMessage = useMemo(() => {
    return formatDailySummaryWhatsAppMessage(localSummaryData);
  }, [localSummaryData]);

  // البيانات والنص النهائي المعتمد (يفضل بيانات الخادم الشاملة لدمج النواقص وسدادات الموردين)
  const effectiveSummaryData = serverSummary?.summary || localSummaryData;
  const effectiveTextMessage = serverSummary?.message || formattedTextMessage;

  // حفظ الإعدادات مع الحفظ المزدوج والتثبيت الذري المنيع ضد الارتداد
  const handleSaveConfig = async () => {
    setIsSavingConfig(true);
    const toSave = {
      ...summaryConfig,
      updatedAt: new Date().toISOString()
    };
    try {
      // 1. التحديث المحلي في State و IndexedDB والبث اللحظي
      const updatedState = {
        ...state,
        orgSettings: {
          ...(state?.orgSettings || {}),
          dailySummaryConfig: toSave
        }
      };
      if (typeof setState === 'function') setState(updatedState);
      if (typeof saveState === 'function') {
        await saveState(updatedState, { entityType: 'orgSettings' });
      }

      // 2. الحفظ في خادم الـ API وقاعدة البيانات outstock_settings
      const resp = await fetch('/api/whatsapp/daily-summary/config', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${localStorage.getItem('app_auth_token') || ''}`,
          'X-App-Role': localStorage.getItem('app_auth_role') || 'owner'
        },
        body: JSON.stringify({ config: toSave })
      });

      if (resp.ok) {
        const data = await resp.json();
        if (data.success && data.config) {
          setSummaryConfig(prev => ({ ...prev, ...data.config }));
        }
        if (typeof showToast === 'function') {
          showToast('✅ تم حفظ وتثبيت إعدادات موعد وجدولة الملخص اليومي بنجاح دون أي ارتداد', 'success');
        }
      } else {
        throw new Error('فشل الحفظ في خادم الـ API');
      }
    } catch (err) {
      console.error('Save daily summary config error:', err);
      if (typeof showToast === 'function') {
        showToast('حدث خطأ أثناء حفظ الإعدادات في الخادم', 'error');
      }
    } finally {
      setIsSavingConfig(false);
    }
  };

  // إضافة رقم مستلم جديد
  const handleAddRecipientPhone = () => {
    let raw = String(newRecipientPhone || '').trim();
    if (!raw) return;
    let clean = raw.replace(/\D/g, '');
    if (clean.startsWith('01') && clean.length === 11) clean = '2' + clean;
    else if (clean.startsWith('1') && clean.length === 10) clean = '20' + clean;

    if (clean.length < 9) {
      if (typeof showToast === 'function') showToast('يرجى إدخال رقم هاتف صحيح (مثال: 01080739315)', 'error');
      return;
    }

    if (summaryConfig.recipientPhones.includes(clean)) {
      if (typeof showToast === 'function') showToast('هذا الرقم مضاف بالفعل مسبقاً', 'warning');
      return;
    }

    setSummaryConfig((prev) => ({
      ...prev,
      recipientPhones: [...prev.recipientPhones, clean]
    }));
    setNewRecipientPhone('');
  };

  // حذف رقم مستلم
  const handleRemoveRecipientPhone = (phoneToRemove) => {
    setSummaryConfig((prev) => ({
      ...prev,
      recipientPhones: prev.recipientPhones.filter((p) => p !== phoneToRemove)
    }));
  };

  // نسخ أرقام هواتف البصمة المعتمدة
  const handleCopyBiometricPhones = () => {
    const bioPhones = state?.orgSettings?.biometricWhatsAppAlerts?.recipientPhones || [];
    if (bioPhones.length === 0) {
      if (typeof showToast === 'function') showToast('لا توجد أرقام مسجلة في تبويب البصمة لنسخها', 'warning');
      return;
    }
    const merged = [...new Set([...summaryConfig.recipientPhones, ...bioPhones])];
    setSummaryConfig((prev) => ({ ...prev, recipientPhones: merged }));
    if (typeof showToast === 'function') {
      showToast(`تم استيراد ودمج ${bioPhones.length} رقم من أرقام الإدارة العليا بنجاح`, 'success');
    }
  };

  // نسخ نص الرسالة للحافظة
  const handleCopyMessage = () => {
    navigator.clipboard.writeText(effectiveTextMessage);
    setIsCopied(true);
    setTimeout(() => setIsCopied(false), 2000);
    if (typeof showToast === 'function') showToast('تم نسخ نص الملخص الشامل للحافظة', 'success');
  };

  // تحميل تقرير الـ PDF التنفيذي مباشرة
  const handleDownloadPdf = () => {
    const url = `/api/whatsapp/daily-summary/pdf?date=${selectedDate}`;
    const link = document.createElement('a');
    link.href = url;
    link.download = `Executive_Daily_Summary_${selectedDate}.pdf`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    if (typeof showToast === 'function') showToast('جاري تجهيز وتحميل ملف الـ PDF التنفيذي...', 'info');
  };

  // إرسال الملخص تجريبياً عبر الخادم
  const handleExecuteSend = async () => {
    setIsSending(true);
    try {
      const payload = {
        date: selectedDate,
        phone: testSendMode === 'custom' ? testSendPhone : '',
        attachPdf: testAttachPdf
      };

      const resp = await fetch('/api/whatsapp/daily-summary/send', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${localStorage.getItem('app_auth_token') || ''}`,
          'X-App-Role': localStorage.getItem('app_auth_role') || 'owner'
        },
        body: JSON.stringify(payload)
      });

      const data = await resp.json();
      if (resp.ok && data.success) {
        setShowSendModal(false);
        if (typeof showToast === 'function') {
          showToast(`تم إرسال الملخص الشامل بنجاح إلى ${data.results?.length || 1} رقم`, 'success');
        }
      } else {
        throw new Error(data.error || 'تعذر الإرسال عبر خادم الواتساب');
      }
    } catch (err) {
      console.error('Send daily summary error:', err);
      if (typeof showToast === 'function') {
        showToast(err.message || 'حدث خطأ أثناء إرسال الملخص', 'error');
      }
    } finally {
      setIsSending(false);
    }
  };

  // التنقل السريع بين الأيام
  const handleShiftDate = (days) => {
    const d = new Date(selectedDate);
    d.setDate(d.getDate() + days);
    setSelectedDate(d.toISOString().slice(0, 10));
  };

  const handleSetToday = () => {
    setSelectedDate(new Date().toISOString().slice(0, 10));
  };

  const handleSetYesterday = () => {
    const d = new Date();
    d.setDate(d.getDate() - 1);
    setSelectedDate(d.toISOString().slice(0, 10));
  };

  const kpis = effectiveSummaryData?.overallKPIs || {};
  const outstock = effectiveSummaryData?.outstock;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '20px', direction: 'rtl' }}>

      {/* ── 1. بطاقة إعدادات وجدولة الإرسال التلقائي ── */}
      <div
        style={{
          background: '#ffffff',
          border: '1.5px solid #ccfbf1',
          borderRadius: '16px',
          padding: '24px',
          boxShadow: '0 4px 20px -2px rgba(13, 148, 136, 0.08)'
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '16px', marginBottom: '20px' }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
              <div style={{ width: '40px', height: '40px', borderRadius: '10px', background: 'linear-gradient(135deg, #0d9488, #059669)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#ffffff' }}>
                <Clock size={22} />
              </div>
              <div>
                <h3 style={{ margin: 0, fontSize: '18px', fontWeight: 800, color: '#0f172a' }}>
                  جدولة وإعدادات إرسال الملخص التنفيذي الشامل (Daily Summary Auto-Dispatch)
                </h3>
                <p style={{ margin: '3px 0 0 0', fontSize: '13px', color: '#64748b' }}>
                  إرسال تقرير تشغيلي ومالي موحد بصيغة نصية وملف PDF تلقائياً لهواتف الإدارة العليا في التوقيت المحدد
                </p>
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <button
              type="button"
              onClick={handleSaveConfig}
              disabled={isSavingConfig}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '8px',
                padding: '10px 22px',
                borderRadius: '10px',
                fontSize: '13.5px',
                fontWeight: 800,
                color: '#ffffff',
                background: 'linear-gradient(135deg, #0d9488, #059669)',
                border: 'none',
                cursor: isSavingConfig ? 'not-allowed' : 'pointer',
                boxShadow: '0 4px 14px rgba(13, 148, 136, 0.35)',
                opacity: isSavingConfig ? 0.7 : 1
              }}
            >
              {isSavingConfig ? <RefreshCw className="animate-spin" size={16} /> : <Check size={16} />}
              <span>{isSavingConfig ? 'جاري الحفظ...' : 'حفظ وتثبيت الإعدادات'}</span>
            </button>
          </div>
        </div>

        {/* شبكة خيارات الجدولة */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '16px', background: '#f8fafc', padding: '16px', borderRadius: '12px', border: '1px solid #e2e8f0' }}>

          {/* تفعيل / تعطيل الإرسال التلقائي */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', background: '#ffffff', padding: '12px 14px', borderRadius: '10px', border: '1px solid #e2e8f0' }}>
            <div>
              <div style={{ fontSize: '13.5px', fontWeight: 800, color: '#1e293b' }}>الإرسال التلقائي اليومي</div>
              <div style={{ fontSize: '11px', color: '#64748b' }}>تشغيل شيطان الخادم 24/7</div>
            </div>
            <label style={{ position: 'relative', display: 'inline-block', width: '46px', height: '24px', cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={summaryConfig.enabled}
                onChange={(e) => setSummaryConfig(prev => ({ ...prev, enabled: e.target.checked }))}
                style={{ opacity: 0, width: 0, height: 0 }}
              />
              <span style={{
                position: 'absolute', cursor: 'pointer', top: 0, left: 0, right: 0, bottom: 0,
                backgroundColor: summaryConfig.enabled ? '#0d9488' : '#cbd5e1',
                borderRadius: '24px', transition: '0.3s'
              }}>
                <span style={{
                  position: 'absolute', content: '""', height: '18px', width: '18px', left: summaryConfig.enabled ? '24px' : '3px', bottom: '3px',
                  backgroundColor: 'white', borderRadius: '50%', transition: '0.3s'
                }}></span>
              </span>
            </label>
          </div>

          {/* محدد موعد الإرسال (افتراضي 03:00 ص) */}
          <div style={{ background: '#ffffff', padding: '12px 14px', borderRadius: '10px', border: '1px solid #e2e8f0' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
              <div style={{ fontSize: '13.5px', fontWeight: 800, color: '#1e293b' }}>موعد الإرسال اليومي</div>
              <span style={{ fontSize: '10.5px', background: '#f0fdfa', color: '#0d9488', padding: '2px 8px', borderRadius: '6px', fontWeight: 800 }}>بتوقيت القاهرة</span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <input
                type="time"
                value={summaryConfig.dispatchTime}
                onChange={(e) => setSummaryConfig(prev => ({ ...prev, dispatchTime: e.target.value }))}
                style={{
                  padding: '6px 12px',
                  borderRadius: '8px',
                  border: '1.5px solid #cbd5e1',
                  fontSize: '15px',
                  fontWeight: 800,
                  color: '#0f172a',
                  background: '#f8fafc',
                  width: '120px'
                }}
              />
              {/* خيارات سريعة للمواعيد */}
              <div style={{ display: 'flex', gap: '4px', flexWrap: 'wrap' }}>
                {['00:00', '01:00', '02:00', '03:00', '04:00'].map((time) => (
                  <button
                    key={time}
                    type="button"
                    onClick={() => setSummaryConfig(prev => ({ ...prev, dispatchTime: time }))}
                    style={{
                      padding: '4px 7px',
                      borderRadius: '6px',
                      fontSize: '11px',
                      fontWeight: 700,
                      border: summaryConfig.dispatchTime === time ? '1px solid #0d9488' : '1px solid #e2e8f0',
                      background: summaryConfig.dispatchTime === time ? '#ccfbf1' : '#ffffff',
                      color: summaryConfig.dispatchTime === time ? '#0f766e' : '#475569',
                      cursor: 'pointer'
                    }}
                  >
                    {time === '03:00' ? '03:00 (افتراضي)' : time}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* خيار إرفاق ملف PDF */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', background: '#ffffff', padding: '12px 14px', borderRadius: '10px', border: '1px solid #e2e8f0' }}>
            <div>
              <div style={{ fontSize: '13.5px', fontWeight: 800, color: '#1e293b' }}>إرفاق تقرير PDF تنفيذي</div>
              <div style={{ fontSize: '11px', color: '#64748b' }}>توليد وإرسال ملف PDF رسمي مع الرسالة</div>
            </div>
            <label style={{ position: 'relative', display: 'inline-block', width: '46px', height: '24px', cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={summaryConfig.attachPdfReport}
                onChange={(e) => setSummaryConfig(prev => ({ ...prev, attachPdfReport: e.target.checked }))}
                style={{ opacity: 0, width: 0, height: 0 }}
              />
              <span style={{
                position: 'absolute', cursor: 'pointer', top: 0, left: 0, right: 0, bottom: 0,
                backgroundColor: summaryConfig.attachPdfReport ? '#0d9488' : '#cbd5e1',
                borderRadius: '24px', transition: '0.3s'
              }}>
                <span style={{
                  position: 'absolute', content: '""', height: '18px', width: '18px', left: summaryConfig.attachPdfReport ? '24px' : '3px', bottom: '3px',
                  backgroundColor: 'white', borderRadius: '50%', transition: '0.3s'
                }}></span>
              </span>
            </label>
          </div>
        </div>

        {/* تنبيه قاعدة الإرسال المعتمدة: يوم أمس المنقضي */}
        <div style={{ background: '#f0fdfa', border: '1px solid #ccfbf1', borderRadius: '10px', padding: '10px 14px', fontSize: '12px', color: '#0f766e', display: 'flex', alignItems: 'center', gap: '8px', marginTop: '14px' }}>
          <Info size={16} color="#0d9488" style={{ flexShrink: 0 }} />
          <span>
            <strong>قاعدة الإرسال المعتمدة:</strong> يتم إرسال التقرير الشامل آلياً عند حلول الموعد المجدول عن <strong>يوم أمس المنقضي بالكامل</strong> لضمان حصر وإغلاق كافة المبيعات والورديات بعد إغلاق الفروع (مثال: إرسال فجر يوم 15 يلخص كامل يوم 14).
          </span>
        </div>

        {/* توثيق آخر إرسال آلي وزر الوصول السريع */}
        {summaryConfig.lastDispatchedDate && (
          <div style={{
            background: '#f8fafc',
            border: '1px solid #e2e8f0',
            borderRadius: '10px',
            padding: '10px 14px',
            fontSize: '12px',
            color: '#334155',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: '10px',
            marginTop: '10px'
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span className="badge badge-success">✓ آخر إرسال آلي ناجح</span>
              <span>تاريخ التقرير الملخص: <strong>{summaryConfig.lastDispatchedReportDate || summaryConfig.lastDispatchedDate}</strong></span>
              {summaryConfig.lastDispatchedAt && <span>(توقيت الإرسال: {new Date(summaryConfig.lastDispatchedAt).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' })})</span>}
            </div>
            <button
              type="button"
              onClick={() => {
                const yDate = new Date();
                yDate.setDate(yDate.getDate() - 1);
                setSelectedDate(yDate.toISOString().slice(0, 10));
                setShowSendModal(true);
              }}
              style={{
                background: '#ffffff',
                border: '1px solid #0d9488',
                borderRadius: '6px',
                padding: '4px 10px',
                color: '#0d9488',
                fontWeight: 700,
                fontSize: '11.5px',
                cursor: 'pointer'
              }}
            >
              🔄 إعادة إرسال تقرير الأمس يدوياً الآن
            </button>
          </div>
        )}

        {/* قسم إدارة أرقام الهواتف المستلمة */}
        <div style={{ marginTop: '18px', paddingTop: '16px', borderTop: '1px solid #f1f5f9' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px', marginBottom: '10px' }}>
            <div style={{ fontSize: '13.5px', fontWeight: 800, color: '#0f172a', display: 'flex', alignItems: 'center', gap: '6px' }}>
              <Phone size={16} color="#0d9488" />
              <span>أرقام هواتف الإدارة العليا المستلمة للملخص اليومي ({summaryConfig.recipientPhones.length} رقم):</span>
            </div>
            <button
              type="button"
              onClick={handleCopyBiometricPhones}
              style={{
                fontSize: '11.5px',
                fontWeight: 700,
                color: '#0f766e',
                background: '#f0fdfa',
                border: '1px solid #a7f3d0',
                padding: '4px 10px',
                borderRadius: '6px',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: '4px'
              }}
            >
              <Copy size={13} />
              <span>مزامنة واستيراد أرقام إشعارات البصمة</span>
            </button>
          </div>

          {/* إضافة رقم جديد */}
          <div style={{ display: 'flex', gap: '8px', marginBottom: '12px', maxWidth: '480px' }}>
            <input
              type="tel"
              dir="ltr"
              value={newRecipientPhone}
              onChange={(e) => setNewRecipientPhone(e.target.value)}
              placeholder="مثال: 01080739315 أو 201500027730"
              style={{
                flex: 1,
                padding: '8px 12px',
                borderRadius: '8px',
                border: '1px solid #cbd5e1',
                fontSize: '13px',
                fontWeight: 700,
                color: '#0f172a',
                background: '#f8fafc'
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleAddRecipientPhone();
                }
              }}
            />
            <button
              type="button"
              onClick={handleAddRecipientPhone}
              style={{
                padding: '8px 16px',
                borderRadius: '8px',
                background: '#0d9488',
                color: '#ffffff',
                border: 'none',
                fontWeight: 800,
                fontSize: '12.5px',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: '4px'
              }}
            >
              <Plus size={15} />
              <span>إضافة</span>
            </button>
          </div>

          {/* قائمة الأرقام الحالية */}
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
            {summaryConfig.recipientPhones.map((phone) => (
              <span
                key={phone}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  background: '#f0fdfa',
                  border: '1px solid #99f6e4',
                  color: '#0f766e',
                  padding: '5px 12px',
                  borderRadius: '20px',
                  fontSize: '12.5px',
                  fontWeight: 800,
                  direction: 'ltr'
                }}
              >
                <span>+{phone}</span>
                <button
                  type="button"
                  onClick={() => handleRemoveRecipientPhone(phone)}
                  style={{
                    background: 'transparent',
                    border: 'none',
                    color: '#dc2626',
                    cursor: 'pointer',
                    padding: '0',
                    display: 'flex',
                    alignItems: 'center'
                  }}
                  title="حذف الرقم"
                >
                  <Trash2 size={13} />
                </button>
              </span>
            ))}
            {summaryConfig.recipientPhones.length === 0 && (
              <span style={{ fontSize: '12.5px', color: '#94a3b8' }}>لم يتم تسجيل أي أرقام بعد. يرجى إضافة رقم مستلم.</span>
            )}
          </div>
        </div>
      </div>

      {/* ── 2. شريط اختيار التاريخ والإجراءات اللحظية ── */}
      <div
        style={{
          background: '#ffffff',
          border: '1px solid #e2e8f0',
          borderRadius: '14px',
          padding: '16px 20px',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '14px',
          boxShadow: '0 1px 3px rgba(0,0,0,0.05)'
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <Calendar size={18} color="#0d9488" />
            <span style={{ fontSize: '13.5px', fontWeight: 800, color: '#1e293b' }}>تاريخ تقرير الملخص:</span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
            <button
              type="button"
              onClick={() => handleShiftDate(1)}
              style={{ background: '#f1f5f9', border: '1px solid #cbd5e1', borderRadius: '6px', padding: '6px 8px', cursor: 'pointer' }}
              title="اليوم التالي"
            >
              <ChevronRight size={16} />
            </button>
            <input
              type="date"
              value={selectedDate}
              onChange={(e) => setSelectedDate(e.target.value)}
              style={{
                padding: '6px 12px',
                borderRadius: '8px',
                border: '1.5px solid #cbd5e1',
                fontSize: '13px',
                fontWeight: 800,
                color: '#0f172a',
                background: '#f8fafc'
              }}
            />
            <button
              type="button"
              onClick={() => handleShiftDate(-1)}
              style={{ background: '#f1f5f9', border: '1px solid #cbd5e1', borderRadius: '6px', padding: '6px 8px', cursor: 'pointer' }}
              title="اليوم السابق"
            >
              <ChevronLeft size={16} />
            </button>
          </div>

          <div style={{ display: 'flex', gap: '6px' }}>
            <button
              type="button"
              onClick={handleSetYesterday}
              style={{
                padding: '5px 12px',
                borderRadius: '6px',
                fontSize: '12px',
                fontWeight: 800,
                border: selectedDate !== new Date().toISOString().slice(0, 10) ? '1.5px solid #0d9488' : '1px solid #cbd5e1',
                background: selectedDate !== new Date().toISOString().slice(0, 10) ? '#f0fdfa' : '#f8fafc',
                color: selectedDate !== new Date().toISOString().slice(0, 10) ? '#0f766e' : '#334155',
                cursor: 'pointer'
              }}
            >
              ⭐ تقرير أمس (المعتمد للإرسال)
            </button>
            <button
              type="button"
              onClick={handleSetToday}
              style={{
                padding: '5px 10px',
                borderRadius: '6px',
                fontSize: '12px',
                fontWeight: 700,
                border: '1px solid #cbd5e1',
                background: selectedDate === new Date().toISOString().slice(0, 10) ? '#0d9488' : '#f8fafc',
                color: selectedDate === new Date().toISOString().slice(0, 10) ? '#ffffff' : '#334155',
                cursor: 'pointer'
              }}
            >
              اليوم الحالي
            </button>
          </div>

          <span style={{ fontSize: '13px', fontWeight: 800, color: '#0d9488', marginRight: '6px' }}>
            ({formatArabicDate(selectedDate)})
          </span>
        </div>

        {/* أزرار الإجراءات الفورية */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          <button
            type="button"
            onClick={handleCopyMessage}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
              padding: '8px 14px',
              borderRadius: '8px',
              fontSize: '12.5px',
              fontWeight: 700,
              background: '#f1f5f9',
              border: '1px solid #cbd5e1',
              color: '#334155',
              cursor: 'pointer'
            }}
          >
            {isCopied ? <Check size={14} color="#059669" /> : <Copy size={14} />}
            <span>{isCopied ? 'تم النسخ!' : 'نسخ الرسالة'}</span>
          </button>

          <button
            type="button"
            onClick={handleDownloadPdf}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
              padding: '8px 14px',
              borderRadius: '8px',
              fontSize: '12.5px',
              fontWeight: 700,
              background: '#f0fdfa',
              border: '1px solid #99f6e4',
              color: '#0f766e',
              cursor: 'pointer'
            }}
          >
            <Download size={14} />
            <span>تحميل PDF تنفيذي</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setTestSendPhone(summaryConfig.recipientPhones[0] || '');
              setShowSendModal(true);
            }}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
              padding: '8px 16px',
              borderRadius: '8px',
              fontSize: '12.5px',
              fontWeight: 800,
              background: 'linear-gradient(135deg, #059669, #10b981)',
              color: '#ffffff',
              border: 'none',
              cursor: 'pointer',
              boxShadow: '0 2px 8px rgba(16, 185, 129, 0.3)'
            }}
          >
            <Send size={14} />
            <span>إرسال تجريبي الآن</span>
          </button>
        </div>
      </div>

      {/* ── 3. شبكة بطاقات المؤشرات الرقمية الكبرى (KPIs Grid) ── */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '12px' }}>

        {/* طلبات معلقة */}
        <div style={{ background: '#ffffff', border: (kpis.pendingRequestsCount || 0) > 0 ? '1.5px solid #fde68a' : '1px solid #e2e8f0', borderRadius: '12px', padding: '14px', textAlign: 'center', boxShadow: '0 1px 3px rgba(0,0,0,0.03)' }}>
          <div style={{ fontSize: '11px', fontWeight: 700, color: '#64748b', marginBottom: '4px' }}>⏳ طلبات معلقة للإدارة</div>
          <div style={{ fontSize: '19px', fontWeight: 900, color: (kpis.pendingRequestsCount || 0) > 0 ? '#b45309' : '#059669' }}>
            {kpis.pendingRequestsCount || 0}
          </div>
          <div style={{ fontSize: '10px', color: '#94a3b8', marginTop: '2px' }}>
            {(kpis.pendingRequestsCount || 0) > 0 ? 'بانتظار قرار الإدارة' : 'لا توجد طلبات'}
          </div>
        </div>

        {/* الجزاءات والخصومات */}
        <div style={{ background: '#ffffff', border: (kpis.penaltiesCount || 0) > 0 ? '1.5px solid #fecdd3' : '1px solid #e2e8f0', borderRadius: '12px', padding: '14px', textAlign: 'center', boxShadow: '0 1px 3px rgba(0,0,0,0.03)' }}>
          <div style={{ fontSize: '11px', fontWeight: 700, color: '#64748b', marginBottom: '4px' }}>⚖️ الجزاءات والخصومات</div>
          <div style={{ fontSize: '19px', fontWeight: 900, color: (kpis.penaltiesCount || 0) > 0 ? '#dc2626' : '#059669' }}>
            {kpis.penaltiesCount || 0}
          </div>
          <div style={{ fontSize: '10px', color: '#94a3b8', marginTop: '2px' }}>
            {(kpis.penaltiesCount || 0) > 0 ? 'حالات مسجلة اليوم' : 'سجل أبيض ناصع'}
          </div>
        </div>

        {/* المبيعات الكلية */}
        <div style={{ background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '12px', padding: '16px', textAlign: 'center', boxShadow: '0 1px 3px rgba(0,0,0,0.03)' }}>
          <div style={{ fontSize: '11.5px', fontWeight: 700, color: '#64748b', marginBottom: '4px' }}>💰 إجمالي مبيعات اليوم</div>
          <div style={{ fontSize: '20px', fontWeight: 900, color: '#0284c7' }}>
            {(kpis.totalSales || 0).toLocaleString('ar-EG')} <span style={{ fontSize: '11px' }}>ج.م</span>
          </div>
          <div style={{ fontSize: '10.5px', color: '#94a3b8', marginTop: '2px' }}>
            {kpis.totalReceiptsCount || 0} فاتورة صادرة
          </div>
        </div>

        {/* نسبة الحضور والانضباط */}
        <div style={{ background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '12px', padding: '16px', textAlign: 'center', boxShadow: '0 1px 3px rgba(0,0,0,0.03)' }}>
          <div style={{ fontSize: '11.5px', fontWeight: 700, color: '#64748b', marginBottom: '4px' }}>👥 نسبة الحضور الكلية</div>
          <div style={{ fontSize: '20px', fontWeight: 900, color: '#059669' }}>
            {kpis.overallAttendanceRate || 100}%
          </div>
          <div style={{ fontSize: '10.5px', color: '#94a3b8', marginTop: '2px' }}>
            {kpis.totalPresent || 0} حاضر من {kpis.totalScheduled || 0} مجدول
          </div>
        </div>

        {/* المتأخرون */}
        <div style={{ background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '12px', padding: '16px', textAlign: 'center', boxShadow: '0 1px 3px rgba(0,0,0,0.03)' }}>
          <div style={{ fontSize: '11.5px', fontWeight: 700, color: '#64748b', marginBottom: '4px' }}>⏱️ حالات التأخير</div>
          <div style={{ fontSize: '20px', fontWeight: 900, color: (kpis.totalLateCount || 0) > 0 ? '#d97706' : '#059669' }}>
            {kpis.totalLateCount || 0}
          </div>
          <div style={{ fontSize: '10.5px', color: '#94a3b8', marginTop: '2px' }}>
            إجمالي {kpis.totalLateMinutes || 0} دقيقة تأخير
          </div>
        </div>

        {/* الساعات الإضافية المتزامنة والهدر المالي */}
        <div style={{ background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '12px', padding: '16px', textAlign: 'center', boxShadow: '0 1px 3px rgba(0,0,0,0.03)' }}>
          <div style={{ fontSize: '11.5px', fontWeight: 700, color: '#64748b', marginBottom: '4px' }}>⚠️ هدر إضافي متزامن</div>
          <div style={{ fontSize: '20px', fontWeight: 900, color: (kpis.totalSimultaneousOvertimeHours || 0) > 0 ? '#dc2626' : '#059669' }}>
            {kpis.totalSimultaneousOvertimeHours || 0} <span style={{ fontSize: '11px' }}>ساعة</span>
          </div>
          <div style={{ fontSize: '10.5px', color: '#94a3b8', marginTop: '2px' }}>
            تكلفة تقديرية: {(kpis.totalSimultaneousOvertimeCost || 0).toLocaleString('ar-EG')} ج.م
          </div>
        </div>

        {/* أجهزة البصمة */}
        <div style={{ background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '12px', padding: '16px', textAlign: 'center', boxShadow: '0 1px 3px rgba(0,0,0,0.03)' }}>
          <div style={{ fontSize: '11.5px', fontWeight: 700, color: '#64748b', marginBottom: '4px' }}>🌐 جاهزية أجهزة البصمة</div>
          <div style={{ fontSize: '20px', fontWeight: 900, color: kpis.onlineDevices === kpis.totalDevices ? '#059669' : '#dc2626' }}>
            {kpis.onlineDevices || 0} / {kpis.totalDevices || 0}
          </div>
          <div style={{ fontSize: '10.5px', color: '#94a3b8', marginTop: '2px' }}>
            {kpis.onlineDevices === kpis.totalDevices ? '100% متصلة بالشبكة' : 'يوجد أجهزة منقطعة'}
          </div>
        </div>

        {/* النواقص */}
        <div style={{ background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '12px', padding: '16px', textAlign: 'center', boxShadow: '0 1px 3px rgba(0,0,0,0.03)' }}>
          <div style={{ fontSize: '11.5px', fontWeight: 700, color: '#64748b', marginBottom: '4px' }}>📦 أصناف النواقص</div>
          <div style={{ fontSize: '20px', fontWeight: 900, color: '#6366f1' }}>
            {kpis.todayDeficienciesCount || 0}
          </div>
          <div style={{ fontSize: '10.5px', color: '#94a3b8', marginTop: '2px' }}>
            صنف مطلوب مسجل
          </div>
        </div>
      </div>

      {/* ── 4. بطاقة الموجز التنفيذي الذكي (AI Executive Briefing) ── */}
      {effectiveSummaryData?.aiBriefPoints && effectiveSummaryData.aiBriefPoints.length > 0 && (
        <div
          style={{
            background: 'linear-gradient(135deg, #f0fdfa, #f8fafc)',
            border: '1.5px solid #ccfbf1',
            borderRight: '5px solid #0d9488',
            borderRadius: '12px',
            padding: '16px 20px',
            boxShadow: '0 2px 8px rgba(13, 148, 136, 0.05)'
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '8px' }}>
            <Sparkles size={18} color="#0d9488" />
            <h4 style={{ margin: 0, fontSize: '14.5px', fontWeight: 800, color: '#0f766e' }}>
              الموجز التنفيذي الذكي واستخلاصات الإدارة العليا:
            </h4>
          </div>
          <ul style={{ margin: 0, paddingRight: '22px', fontSize: '13px', color: '#334155', lineHeight: '1.8' }}>
            {effectiveSummaryData.aiBriefPoints.map((point, idx) => (
              <li key={idx} dangerouslySetInnerHTML={{ __html: point.replace(/\*(.*?)\*/g, '<strong style="color: #0f172a;">$1</strong>') }} />
            ))}
          </ul>
        </div>
      )}

      {/* ── 4.1 بطاقة الطلبات المعلقة للإدارة العليا ── */}
      {effectiveSummaryData?.pendingRequestsList && effectiveSummaryData.pendingRequestsList.length > 0 && (
        <div style={{ background: '#fffdf5', border: '1.5px solid #fde68a', borderRadius: '12px', padding: '16px', boxShadow: '0 2px 8px rgba(217, 119, 6, 0.05)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <Clock size={18} color="#d97706" />
              <h4 style={{ margin: 0, fontSize: '15px', fontWeight: 800, color: '#92400e' }}>
                ⏳ طلبات معلقة لم يتم الرد عليها من قبل الإدارة ({effectiveSummaryData.pendingRequestsList.length} طلبات):
              </h4>
            </div>
            <span style={{ fontSize: '11px', background: '#fef3c7', color: '#92400e', padding: '3px 10px', borderRadius: '12px', fontWeight: 800 }}>
              تتطلب اعتماد الإدارة العليا
            </span>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))', gap: '10px' }}>
            {effectiveSummaryData.pendingRequestsList.map((req) => (
              <div key={req.id} style={{ background: '#ffffff', border: '1px solid #fde68a', borderRadius: '8px', padding: '12px', fontSize: '12px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' }}>
                  <span style={{ background: '#fef3c7', color: '#92400e', padding: '2px 8px', borderRadius: '4px', fontWeight: 800, fontSize: '11px' }}>
                    {req.typeLabel}
                  </span>
                  <span style={{ color: '#64748b', fontSize: '10.5px' }}>{req.createdAtStr}</span>
                </div>
                <div style={{ fontWeight: 800, color: '#0f172a', margin: '4px 0' }}>
                  {req.employeeName} <span style={{ fontSize: '10.5px', color: '#64748b' }}>({req.employeeCode})</span>
                </div>
                <div style={{ color: '#0f766e', fontWeight: 700, fontSize: '11px', marginBottom: '4px' }}>
                  📍 فرع {req.branchName} {req.detailStr ? `| ${req.detailStr}` : ''}
                </div>
                <div style={{ color: '#475569', fontSize: '11px', background: '#f8fafc', padding: '6px 8px', borderRadius: '4px' }}>
                  السبب: {req.reason}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ── 4.2 بطاقة الجزاءات التأديبية وجزاءات التأخير المنفذة ── */}
      {effectiveSummaryData?.penaltiesList && effectiveSummaryData.penaltiesList.length > 0 && (
        <div style={{ background: '#fff5f5', border: '1.5px solid #fecdd3', borderRadius: '12px', padding: '16px', boxShadow: '0 2px 8px rgba(220, 38, 38, 0.05)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <AlertTriangle size={18} color="#dc2626" />
              <h4 style={{ margin: 0, fontSize: '15px', fontWeight: 800, color: '#991b1b' }}>
                ⚖️ سجل الجزاءات التأديبية وجزاءات التأخير المنفذة اليوم ({effectiveSummaryData.penaltiesList.length} حالة):
              </h4>
            </div>
            <span style={{ fontSize: '11px', background: '#fee2e2', color: '#991b1b', padding: '3px 10px', borderRadius: '12px', fontWeight: 800 }}>
              خصومات لائحة وإدارة
            </span>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))', gap: '10px' }}>
            {effectiveSummaryData.penaltiesList.map((pen) => (
              <div key={pen.id} style={{ background: '#ffffff', border: '1px solid #fecdd3', borderRadius: '8px', padding: '12px', fontSize: '12px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' }}>
                  <span style={{ background: '#fee2e2', color: '#991b1b', padding: '2px 8px', borderRadius: '4px', fontWeight: 800, fontSize: '11px' }}>
                    {pen.categoryLabel}
                  </span>
                  <span style={{ color: '#b91c1c', fontWeight: 900 }}>{pen.penaltyDesc}</span>
                </div>
                <div style={{ fontWeight: 800, color: '#0f172a', margin: '4px 0' }}>
                  {pen.employeeName} <span style={{ fontSize: '10.5px', color: '#64748b' }}>({pen.employeeCode})</span> - {pen.branchName}
                </div>
                <div style={{ color: '#475569', fontSize: '11px', background: '#f8fafc', padding: '6px 8px', borderRadius: '4px' }}>
                  السبب: {pen.reason}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ── 4.3 حصاد دورة النواقص والمشتريات وتوريدات الموردين (OutStock Supply Chain) ── */}
      {outstock && (
        <div style={{ background: '#f8fafc', border: '1.5px solid #cbd5e1', borderRadius: '12px', padding: '16px', boxShadow: '0 2px 8px rgba(15, 118, 110, 0.05)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <Package size={18} color="#0d9488" />
              <h4 style={{ margin: 0, fontSize: '15px', fontWeight: 800, color: '#0f766e' }}>
                📦 حصاد دورة النواقص والمشتريات وتوريدات الموردين (OutStock Supply Chain):
              </h4>
            </div>
            <span style={{ fontSize: '11px', background: '#ccfbf1', color: '#0f766e', padding: '3px 10px', borderRadius: '12px', fontWeight: 800 }}>
              دورة التوريد والمشتريات
            </span>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '10px', marginBottom: '10px' }}>
            <div style={{ background: '#ffffff', border: '1px solid #bfdbfe', borderRadius: '8px', padding: '10px' }}>
              <div style={{ fontSize: '11px', color: '#1e40af', fontWeight: 800 }}>🛒 طلبات العملاء الجديدة</div>
              <div style={{ fontSize: '18px', fontWeight: 900, color: '#1d4ed8' }}>{outstock.orders?.totalOrders || 0} طلب</div>
              <div style={{ fontSize: '10.5px', color: '#475569' }}>بقيمة {(outstock.orders?.totalAmount || 0).toLocaleString('ar-EG')} ج.م (عربون {(outstock.orders?.totalDeposits || 0).toLocaleString('ar-EG')})</div>
            </div>

            <div style={{ background: '#ffffff', border: '1px solid #bbf7d0', borderRadius: '8px', padding: '10px' }}>
              <div style={{ fontSize: '11px', color: '#166534', fontWeight: 800 }}>✅ تسليمات الصيدليات</div>
              <div style={{ fontSize: '18px', fontWeight: 900, color: '#15803d' }}>{outstock.orders?.deliveredOrders || 0} مسلّم</div>
              <div style={{ fontSize: '10.5px', color: '#475569' }}>تحصيل تسليم: {(outstock.orders?.totalCollectedOnDelivery || 0).toLocaleString('ar-EG')} ج.م</div>
            </div>

            <div style={{ background: '#ffffff', border: '1px solid #e9d5ff', borderRadius: '8px', padding: '10px' }}>
              <div style={{ fontSize: '11px', color: '#6b21a8', fontWeight: 800 }}>🎯 كفاءة المشتريات (SLA)</div>
              <div style={{ fontSize: '18px', fontWeight: 900, color: '#7e22ce' }}>{outstock.procurement?.fulfillmentRate || 0}%</div>
              <div style={{ fontSize: '10.5px', color: '#475569' }}>تم توفير {outstock.procurement?.fulfilledItems || 0} | تعذر {outstock.procurement?.unavailableItems || 0} صنف</div>
            </div>

            <div style={{ background: '#ffffff', border: '1px solid #fed7aa', borderRadius: '8px', padding: '10px' }}>
              <div style={{ fontSize: '11px', color: '#9a3412', fontWeight: 800 }}>🚚 فواتير واستلامات الموردين</div>
              <div style={{ fontSize: '18px', fontWeight: 900, color: '#c2410c' }}>{outstock.suppliers?.invoicesCount || 0} فواتير</div>
              <div style={{ fontSize: '10.5px', color: '#475569' }}>بقيمة {(outstock.suppliers?.totalInvoicesAmount || 0).toLocaleString('ar-EG')} ج.م | {outstock.suppliers?.receiptsCount || 0} استلامة</div>
            </div>
          </div>

          {(outstock.suppliers?.paymentsCount > 0 || outstock.withdrawals?.withdrawalsCount > 0) && (
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: '#f1f5f9', padding: '8px 12px', borderRadius: '6px', fontSize: '11.5px', color: '#334155' }}>
              <span>💳 سدادات الموردين: <strong>{(outstock.suppliers?.totalPaymentsAmount || 0).toLocaleString('ar-EG')} ج.م</strong> ({outstock.suppliers?.paymentsCount || 0} دفعة)</span>
              <span>🏦 مسحوبات الفروع: <strong>{(outstock.withdrawals?.totalWithdrawalsAmount || 0).toLocaleString('ar-EG')} ج.م</strong> ({outstock.withdrawals?.withdrawalsCount || 0} حركة)</span>
            </div>
          )}
        </div>
      )}

      {/* ── 4.4 بطاقة أصناف النواقص التي تعذر توفيرها في السوق ── */}
      {outstock?.unavailableItemsList && outstock.unavailableItemsList.length > 0 && (
        <div style={{ background: '#fff5f5', border: '1.5px solid #fca5a5', borderRadius: '12px', padding: '16px', boxShadow: '0 2px 8px rgba(220, 38, 38, 0.05)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <AlertOctagon size={18} color="#dc2626" />
              <h4 style={{ margin: 0, fontSize: '15px', fontWeight: 800, color: '#991b1b' }}>
                🚨 أصناف نواقص تعذر توفيرها في السوق اليوم ({outstock.unavailableItemsList.length} صنف):
              </h4>
            </div>
            <span style={{ fontSize: '11px', background: '#fee2e2', color: '#991b1b', padding: '3px 10px', borderRadius: '12px', fontWeight: 800 }}>
              نقص عام بالموزعين
            </span>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))', gap: '10px' }}>
            {outstock.unavailableItemsList.map((item, idx) => (
              <div key={idx} style={{ background: '#ffffff', border: '1px solid #fca5a5', borderRadius: '8px', padding: '12px', fontSize: '12px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' }}>
                  <span style={{ fontWeight: 900, color: '#b91c1c', fontSize: '13px' }}>{item.medication_name}</span>
                  <span style={{ background: '#fee2e2', color: '#991b1b', padding: '2px 8px', borderRadius: '4px', fontWeight: 800, fontSize: '11px' }}>
                    كمية: {item.quantity}
                  </span>
                </div>
                <div style={{ color: '#0f766e', fontWeight: 700, fontSize: '11px', margin: '4px 0' }}>
                  📍 {item.branch_name || item.branch_id} | طلب #{item.order_number || '—'}
                </div>
                <div style={{ color: '#475569', fontSize: '11px' }}>العميل: {item.customer_name || 'عميل الصيدلية'}</div>
                <div style={{ color: '#b45309', fontSize: '10.5px', marginTop: '4px', background: '#fefce8', padding: '4px 6px', borderRadius: '4px' }}>
                  {item.procurement_notes || 'تعذر توفيره بالسوق والموزعين'}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ── 4.5 بطاقة شكاوى الفروع التشغيلية ── */}
      {outstock?.complaintsList && outstock.complaintsList.length > 0 && (
        <div style={{ background: '#fffaf0', border: '1.5px solid #fed7aa', borderRadius: '12px', padding: '16px', boxShadow: '0 2px 8px rgba(234, 88, 12, 0.05)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <MessageSquare size={18} color="#ea580c" />
              <h4 style={{ margin: 0, fontSize: '15px', fontWeight: 800, color: '#c2410c' }}>
                📢 شكاوى الفروع التشغيلية حول طلبيات النواقص ({outstock.complaintsList.length} شكوى):
              </h4>
            </div>
            <span style={{ fontSize: '11px', background: '#ffedd5', color: '#9a3412', padding: '3px 10px', borderRadius: '12px', fontWeight: 800 }}>
              متابعة قسم المشتريات
            </span>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))', gap: '10px' }}>
            {outstock.complaintsList.map((c) => (
              <div key={c.id} style={{ background: '#ffffff', border: '1px solid #fed7aa', borderRadius: '8px', padding: '12px', fontSize: '12px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' }}>
                  <span style={{ background: '#ffedd5', color: '#9a3412', padding: '2px 8px', borderRadius: '4px', fontWeight: 800, fontSize: '11px' }}>
                    {c.complaintType}
                  </span>
                  <span style={{ color: '#0284c7', fontWeight: 800 }}>#{c.orderNumber || 'عام'}</span>
                </div>
                <div style={{ fontWeight: 800, color: '#0f172a', margin: '4px 0' }}>
                  📍 {c.branchName} <span style={{ fontSize: '11px', color: '#64748b' }}>({c.pharmacistName || 'صيدلي'})</span>
                </div>
                <div style={{ color: '#475569', fontSize: '11px', background: '#f8fafc', padding: '6px 8px', borderRadius: '4px', marginBottom: '4px' }}>
                  {c.notes || 'لا توجد ملاحظات'}
                </div>
                <div style={{ color: '#0f766e', fontSize: '10.5px', fontWeight: 700 }}>
                  رد الإدارة: {c.procurementReply || 'قيد المتابعة والحل'}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ── 5. الشبكة المزدوجة: تفصيل الفروع (يمين) + محاكي رسالة الواتساب (يسار) ── */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(400px, 1fr))', gap: '20px', alignItems: 'start' }}>

        {/* أ. بطاقات الفروع التفصيلية */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Building2 size={18} color="#0d9488" />
            <h4 style={{ margin: 0, fontSize: '15px', fontWeight: 800, color: '#0f172a' }}>
              التقرير التفصيلي لكل فرع بالأسماء والمؤشرات ({effectiveSummaryData?.branchReports?.length || 0} فروع):
            </h4>
          </div>

          {(effectiveSummaryData?.branchReports || []).map((br) => {
            const isGreen = br.trafficLight === 'green';
            const isYellow = br.trafficLight === 'yellow';
            const isRed = br.trafficLight === 'red';

            const badgeBg = isGreen ? '#ecfdf5' : (isYellow ? '#fefce8' : '#fff1f2');
            const badgeColor = isGreen ? '#047857' : (isYellow ? '#b45309' : '#b91c1c');
            const badgeBorder = isGreen ? '#a7f3d0' : (isYellow ? '#fde68a' : '#fecdd3');

            return (
              <div
                key={br.branchId}
                style={{
                  background: '#ffffff',
                  border: '1px solid #e2e8f0',
                  borderRadius: '12px',
                  padding: '16px',
                  boxShadow: '0 1px 3px rgba(0,0,0,0.03)'
                }}
              >
                {/* رأس بطاقة الفرع */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid #f1f5f9', paddingBottom: '10px', marginBottom: '12px' }}>
                  <div>
                    <h5 style={{ margin: 0, fontSize: '15px', fontWeight: 800, color: '#0f172a' }}>
                      📍 {br.branchName}
                    </h5>
                    <span style={{ fontSize: '11px', color: '#64748b' }}>كود: {br.branchCode || 'BR'}</span>
                  </div>
                  <span
                    style={{
                      background: badgeBg,
                      color: badgeColor,
                      border: `1px solid ${badgeBorder}`,
                      padding: '4px 12px',
                      borderRadius: '20px',
                      fontSize: '11.5px',
                      fontWeight: 800
                    }}
                  >
                    {br.statusLabel}
                  </span>
                </div>

                {/* شبكة أرقام الفرع */}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '10px', marginBottom: '12px' }}>
                  <div style={{ background: '#f8fafc', padding: '10px', borderRadius: '8px', textAlign: 'center' }}>
                    <div style={{ fontSize: '11px', color: '#64748b' }}>المبيعات</div>
                    <div style={{ fontSize: '15px', fontWeight: 900, color: '#0284c7' }}>
                      {Number(br.sales?.totalSales || 0).toLocaleString('ar-EG')} <span style={{ fontSize: '10px' }}>ج.م</span>
                    </div>
                    <div style={{ fontSize: '10px', color: '#059669', fontWeight: 700 }}>
                      {Number(br.sales?.dailyTarget || 0) > 0 ? `🎯 ${br.sales?.achievementRate || 0}%` : `${br.sales?.receiptsCount || 0} فاتورة`}
                    </div>
                  </div>

                  <div style={{ background: '#f8fafc', padding: '10px', borderRadius: '8px', textAlign: 'center' }}>
                    <div style={{ fontSize: '11px', color: '#64748b' }}>الحضور</div>
                    <div style={{ fontSize: '15px', fontWeight: 900, color: '#0f172a' }}>
                      {br.attendance?.presentCount || 0} / {br.attendance?.scheduledCount || 0}
                    </div>
                    <div style={{ fontSize: '10px', color: '#059669', fontWeight: 700 }}>
                      نسبة {br.attendance?.attendanceRate || 0}%
                    </div>
                  </div>

                  <div style={{ background: '#f8fafc', padding: '10px', borderRadius: '8px', textAlign: 'center' }}>
                    <div style={{ fontSize: '11px', color: '#64748b' }}>جهاز البصمة</div>
                    <div style={{ fontSize: '13px', fontWeight: 800, color: br.hardware?.isDeviceOnline ? '#059669' : '#dc2626', marginTop: '2px' }}>
                      {br.hardware?.isDeviceOnline ? 'متصل 🟢' : 'منقطع 🔴'}
                    </div>
                    <div style={{ fontSize: '10px', color: '#94a3b8' }}>
                      {br.attendance?.activeOnDutyCount || 0} بالعمل الآن
                    </div>
                  </div>
                </div>

                {/* ملخص نواقص ومشتريات الفرع */}
                {br.outstock && (Number(br.outstock.ordersCount || 0) > 0 || Number(br.outstock.deliveredOrdersCount || 0) > 0) && (
                  <div style={{ background: '#f0fdfa', border: '1px solid #ccfbf1', borderRadius: '8px', padding: '8px 10px', marginBottom: '10px', fontSize: '11.5px', color: '#0f766e', display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: '6px' }}>
                    <span>📦 طلبات نواقص جديدة: <strong>{br.outstock.ordersCount || 0}</strong> (عربون {Number(br.outstock.depositsCollected || br.outstock.deposits || 0).toLocaleString('ar-EG')} ج.م)</span>
                    <span>✅ تم تسليمه للعميل: <strong>{br.outstock.deliveredOrdersCount || 0}</strong> (تحصيل {Number(br.outstock.collectedOnDelivery || 0).toLocaleString('ar-EG')} ج.م)</span>
                  </div>
                )}

                {/* مخطط التداخل الساعي للفرع (Hourly Staff Overlap 24h) */}
                {br.coverage?.hourlyCoverage && (
                  <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '8px', padding: '10px', marginBottom: '10px' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
                      <span style={{ fontSize: '11.5px', fontWeight: 800, color: '#334155' }}>
                        📊 التداخل الساعي للفرع (Staff Overlap 24h):
                      </span>
                      <span style={{ fontSize: '10.5px', color: br.coverage.gapHours.length > 0 ? '#dc2626' : '#059669', fontWeight: 800 }}>
                        {br.coverage.gapHours.length > 0 ? `⚠️ عجز في ${br.coverage.gapHours.length} ساعات (${br.coverage.gapHours.join('، ')})` : `🟢 تغطية متصلة (ذروة ${br.coverage.peakStaffCount} موظفين)`}
                      </span>
                    </div>
                    <div style={{ display: 'flex', width: '100%', gap: '2px', overflowX: 'auto', paddingBottom: '4px' }}>
                      {br.coverage.hourlyCoverage.map((hc) => {
                        let bg = '#f1f5f9';
                        let textColor = '#64748b';
                        let border = '1px solid #e2e8f0';
                        if (hc.count === 0 && hc.isInOperatingWindow) {
                          bg = '#fee2e2';
                          textColor = '#dc2626';
                          border = '1px solid #fecdd3';
                        } else if (hc.count === 1) {
                          bg = '#fef3c7';
                          textColor = '#d97706';
                          border = '1px solid #fde68a';
                        } else if (hc.count >= 2) {
                          bg = '#ccfbf1';
                          textColor = '#0f766e';
                          border = '1px solid #99f6e4';
                        }
                        return (
                          <div key={hc.hour} style={{ flex: 1, minWidth: '20px', textAlign: 'center', background: bg, border, padding: '3px 1px', borderRadius: '4px' }}>
                            <div style={{ fontSize: '8px', color: '#64748b' }}>{hc.hour}</div>
                            <div style={{ fontSize: '10.5px', fontWeight: 900, color: textColor }}>{hc.count}</div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* جدول مخطط بصمات الكوادر بالفرع */}
                {br.attendance?.timelineRows && br.attendance.timelineRows.length > 0 && (
                  <div style={{ border: '1px solid #f1f5f9', borderRadius: '8px', overflow: 'hidden', marginBottom: '10px' }}>
                    <div style={{ background: '#f8fafc', padding: '6px 10px', fontSize: '11px', fontWeight: 800, color: '#475569', borderBottom: '1px solid #e2e8f0' }}>
                      ⏱️ سجل بصمات الدوام ومخطط حضور الموظفين بالفرع:
                    </div>
                    <div style={{ maxHeight: '200px', overflowY: 'auto' }}>
                      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '11px' }}>
                        <thead>
                          <tr style={{ background: '#f1f5f9', color: '#475569', fontWeight: 800 }}>
                            <th style={{ padding: '5px 8px', textAlign: 'right' }}>الموظف</th>
                            <th style={{ padding: '5px 8px', textAlign: 'right' }}>أول بصمة</th>
                            <th style={{ padding: '5px 8px', textAlign: 'right' }}>آخر بصمة</th>
                            <th style={{ padding: '5px 8px', textAlign: 'right' }}>المدة</th>
                            <th style={{ padding: '5px 8px', textAlign: 'right' }}>الحالة</th>
                          </tr>
                        </thead>
                        <tbody>
                          {br.attendance.timelineRows.map((row) => {
                            const isPresent = row.status.includes('حاضر') || row.status.includes('قيد العمل');
                            return (
                              <tr key={row.id} style={{ borderBottom: '1px solid #f1f5f9', background: isPresent ? '#ffffff' : '#fff5f5' }}>
                                <td style={{ padding: '4px 8px', fontWeight: 800, color: '#0f172a' }}>
                                  {row.name} <span style={{ fontSize: '9.5px', color: '#64748b' }}>({row.jobTitle})</span>
                                </td>
                                <td style={{ padding: '4px 8px', fontWeight: 700, color: '#0284c7' }}>{row.timeIn}</td>
                                <td style={{ padding: '4px 8px', fontWeight: 700, color: '#0f172a' }}>{row.timeOut}</td>
                                <td style={{ padding: '4px 8px', fontWeight: 800, color: '#0f766e' }}>{row.totalHours}</td>
                                <td style={{ padding: '4px 8px' }}>
                                  <span style={{ fontSize: '10px', fontWeight: 800, color: isPresent ? '#047857' : '#b91c1c' }}>
                                    {row.status}
                                  </span>
                                  {row.lateMinutes > 0 && (
                                    <span style={{ fontSize: '9.5px', color: '#d97706', fontWeight: 800, marginRight: '4px' }}>
                                      (+{row.lateMinutes}د)
                                    </span>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                {/* قائمة المتأخرين بالأسماء */}
                <div style={{ marginBottom: '8px', fontSize: '12px', background: br.attendance.lateStaffList.length > 0 ? '#fffbeb' : '#f8fafc', padding: '8px 12px', borderRadius: '8px', border: br.attendance.lateStaffList.length > 0 ? '1px solid #fde68a' : '1px solid #e2e8f0' }}>
                  {br.attendance.lateStaffList.length > 0 ? (
                    <div>
                      <strong style={{ color: '#b45309' }}>⚠️ المتأخرون ({br.attendance.lateStaffList.length}):</strong>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginTop: '4px' }}>
                        {br.attendance.lateStaffList.map((l) => (
                          <span key={l.id} style={{ background: '#fef3c7', color: '#92400e', padding: '2px 8px', borderRadius: '6px', fontSize: '11px', fontWeight: 800 }}>
                            {l.name} (+{l.minutes} دقيقة)
                          </span>
                        ))}
                      </div>
                    </div>
                  ) : (
                    <span style={{ color: '#059669', fontWeight: 700 }}>✅ لا توجد أي تأخيرات مسجلة بالفرع اليوم</span>
                  )}
                </div>

                {/* قائمة الغياب بالأسماء */}
                {br.attendance.absentStaffList.length > 0 && (
                  <div style={{ fontSize: '12px', background: '#fef2f2', padding: '8px 12px', borderRadius: '8px', border: '1px solid #fecdd3' }}>
                    <strong style={{ color: '#b91c1c' }}>❌ الغائبون ({br.attendance.absentStaffList.length}):</strong>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginTop: '4px' }}>
                      {br.attendance.absentStaffList.map((a) => (
                        <span key={a.id} style={{ background: '#fee2e2', color: '#991b1b', padding: '2px 8px', borderRadius: '6px', fontSize: '11px', fontWeight: 800 }}>
                          {a.name} ({a.jobTitle || 'موظف'})
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* ب. محاكي رسالة الواتساب الحية (Live WhatsApp Chat Simulator) */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '14px', position: 'sticky', top: '20px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <Eye size={18} color="#0d9488" />
              <h4 style={{ margin: 0, fontSize: '15px', fontWeight: 800, color: '#0f172a' }}>
                معاينة محاكي رسالة الواتساب (Live Chat Preview):
              </h4>
            </div>
            <span style={{ fontSize: '11.5px', background: '#ecfdf5', color: '#047857', padding: '3px 8px', borderRadius: '6px', fontWeight: 800 }}>
              كما ستصل للهاتف 100%
            </span>
          </div>

          <div
            style={{
              background: '#efeae2',
              borderRadius: '16px',
              padding: '16px',
              border: '1px solid #d1d5db',
              boxShadow: 'inset 0 2px 4px rgba(0,0,0,0.06)'
            }}
          >
            {/* فقاعة رسالة الواتساب */}
            <div
              style={{
                background: '#ffffff',
                borderRadius: '12px 0 12px 12px',
                padding: '14px 16px',
                boxShadow: '0 1px 2px rgba(0,0,0,0.15)',
                fontSize: '12.5px',
                lineHeight: '1.6',
                color: '#111827',
                whiteSpace: 'pre-wrap',
                fontFamily: 'system-ui, -apple-system, sans-serif'
              }}
            >
              {effectiveTextMessage}
              <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: '4px', marginTop: '8px', color: '#6b7280', fontSize: '11px' }}>
                <span>{summaryConfig.dispatchTime}</span>
                <span style={{ color: '#3b82f6', fontWeight: 'bold' }}>✓✓</span>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* ── 6. النافذة المنبثقة للإرسال التجريبي الفوري ── */}
      {showSendModal && (
        <div
          style={{
            position: 'fixed',
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            background: 'rgba(15, 23, 42, 0.6)',
            backdropFilter: 'blur(3px)',
            zIndex: 9999,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '16px',
            direction: 'rtl'
          }}
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowSendModal(false);
          }}
        >
          <div
            style={{
              background: '#ffffff',
              borderRadius: '16px',
              width: '100%',
              maxWidth: '460px',
              padding: '24px',
              boxShadow: '0 20px 25px -5px rgba(0,0,0,0.1)'
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', borderBottom: '1px solid #f1f5f9', paddingBottom: '12px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <Send size={18} color="#0d9488" />
                <h4 style={{ margin: 0, fontSize: '16px', fontWeight: 800, color: '#0f172a' }}>
                  إرسال فوري للملخص التنفيذي الشامل
                </h4>
              </div>
              <button
                type="button"
                onClick={() => setShowSendModal(false)}
                style={{ background: 'transparent', border: 'none', fontSize: '18px', cursor: 'pointer', color: '#64748b' }}
              >
                ✕
              </button>
            </div>

            <p style={{ margin: '0 0 16px 0', fontSize: '13px', color: '#64748b' }}>
              سيتم إرسال ملخص تاريخ <strong>{formatArabicDate(selectedDate)}</strong> فورياً عبر بوابة الواتساب.
            </p>

            {/* وضع الإرسال */}
            <div style={{ marginBottom: '16px' }}>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: 800, color: '#334155', marginBottom: '6px' }}>
                وجهة الإرسال:
              </label>
              <div style={{ display: 'flex', gap: '8px' }}>
                <button
                  type="button"
                  onClick={() => setTestSendMode('all')}
                  style={{
                    flex: 1,
                    padding: '8px 12px',
                    borderRadius: '8px',
                    fontSize: '12px',
                    fontWeight: 800,
                    border: testSendMode === 'all' ? '1.5px solid #0d9488' : '1px solid #cbd5e1',
                    background: testSendMode === 'all' ? '#f0fdfa' : '#ffffff',
                    color: testSendMode === 'all' ? '#0f766e' : '#475569',
                    cursor: 'pointer'
                  }}
                >
                  كافة أرقام الإدارة ({summaryConfig.recipientPhones.length} رقم)
                </button>
                <button
                  type="button"
                  onClick={() => setTestSendMode('custom')}
                  style={{
                    flex: 1,
                    padding: '8px 12px',
                    borderRadius: '8px',
                    fontSize: '12px',
                    fontWeight: 800,
                    border: testSendMode === 'custom' ? '1.5px solid #0d9488' : '1px solid #cbd5e1',
                    background: testSendMode === 'custom' ? '#f0fdfa' : '#ffffff',
                    color: testSendMode === 'custom' ? '#0f766e' : '#475569',
                    cursor: 'pointer'
                  }}
                >
                  رقم تجريبي مخصص
                </button>
              </div>
            </div>

            {testSendMode === 'custom' && (
              <div style={{ marginBottom: '16px' }}>
                <label style={{ display: 'block', fontSize: '12.5px', fontWeight: 800, color: '#334155', marginBottom: '6px' }}>
                  أدخل رقم الهاتف التجريبي:
                </label>
                <input
                  type="tel"
                  dir="ltr"
                  value={testSendPhone}
                  onChange={(e) => setTestSendPhone(e.target.value)}
                  placeholder="مثال: 01080739315"
                  style={{
                    width: '100%',
                    padding: '9px 12px',
                    borderRadius: '8px',
                    border: '1.5px solid #cbd5e1',
                    fontSize: '14px',
                    fontWeight: 800,
                    color: '#0f172a',
                    background: '#f8fafc',
                    boxSizing: 'border-box'
                  }}
                />
              </div>
            )}

            {/* خيار إرفاق ملف PDF */}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', background: '#f8fafc', padding: '10px 14px', borderRadius: '10px', marginBottom: '20px', border: '1px solid #e2e8f0' }}>
              <span style={{ fontSize: '13px', fontWeight: 700, color: '#334155' }}>إرفاق تقرير PDF تنفيذي ملون</span>
              <input
                type="checkbox"
                checked={testAttachPdf}
                onChange={(e) => setTestAttachPdf(e.target.checked)}
                style={{ width: '18px', height: '18px', cursor: 'pointer', accentColor: '#0d9488' }}
              />
            </div>

            {/* أزرار الحوار */}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
              <button
                type="button"
                onClick={() => setShowSendModal(false)}
                style={{
                  padding: '9px 16px',
                  borderRadius: '8px',
                  background: '#f1f5f9',
                  border: '1px solid #cbd5e1',
                  color: '#475569',
                  fontWeight: 700,
                  fontSize: '13px',
                  cursor: 'pointer'
                }}
              >
                إلغاء
              </button>
              <button
                type="button"
                onClick={handleExecuteSend}
                disabled={isSending}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  padding: '9px 20px',
                  borderRadius: '8px',
                  background: 'linear-gradient(135deg, #059669, #10b981)',
                  color: '#ffffff',
                  border: 'none',
                  fontWeight: 800,
                  fontSize: '13px',
                  cursor: isSending ? 'not-allowed' : 'pointer',
                  opacity: isSending ? 0.7 : 1
                }}
              >
                {isSending ? <RefreshCw className="animate-spin" size={15} /> : <Send size={15} />}
                <span>{isSending ? 'جاري الإرسال...' : 'تأكيد وإرسال الآن'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}
