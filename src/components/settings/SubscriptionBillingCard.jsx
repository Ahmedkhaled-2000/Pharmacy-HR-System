import React, { useState, useEffect, useMemo } from 'react';
import {
  CreditCard,
  Clock,
  CheckCircle2,
  Gift,
  Copy,
  Printer,
  Sparkles,
  Zap,
  RefreshCw,
  Lock,
  ShieldCheck,
  UploadCloud
} from 'lucide-react';
import { API_BASE_URL } from '../../utils/apiClient';

export default function SubscriptionBillingCard({
  state = {},
  showToast,
  executeWithOwnerGuard
}) {
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [subscriptionData, setSubscriptionData] = useState(null);
  const [promoCodeInput, setPromoCodeInput] = useState('');
  const [applyingPromo, setApplyingPromo] = useState(false);
  const [activeInvoiceForPrint, setActiveInvoiceForPrint] = useState(null);
  const [isRenewModalOpen, setIsRenewModalOpen] = useState(false);
  const [renewMethod, setRenewMethod] = useState('instapay');
  const [transactionRef, setTransactionRef] = useState('');
  const [submittingRenewal, setSubmittingRenewal] = useState(false);
  const [paymentMethods, setPaymentMethods] = useState([]);
  const [_invoiceSettings, setInvoiceSettings] = useState(null);
  const [receiptBase64, setReceiptBase64] = useState('');
  const [receiptFileName, setReceiptFileName] = useState('');
  const [renewalNotes, setRenewalNotes] = useState('');

  const orgSettings = state.orgSettings || {};

  // جلب تفاصيل الاشتراك وسجل الفواتير من الخادم
  const fetchSubscriptionDetails = async (isManual = false) => {
    if (isManual) setRefreshing(true);
    try {
      const token = localStorage.getItem('app_auth_token');
      const compId = orgSettings.companyId || localStorage.getItem('app_company_id') || '';
      const compCode = orgSettings.companyCode || localStorage.getItem('app_company_code') || '';
      const storageKey = orgSettings.storageKey || localStorage.getItem('app_storage_key') || (orgSettings.companyCode ? `tenant_${orgSettings.companyCode.toLowerCase()}` : '');

      const headers = { 'Content-Type': 'application/json' };
      if (token) headers['Authorization'] = `Bearer ${token}`;

      const url = `${API_BASE_URL}/tenant/subscription-details?company_id=${encodeURIComponent(compId)}&company_code=${encodeURIComponent(compCode)}&storage_key=${encodeURIComponent(storageKey)}`;
      const res = await fetch(url, { headers });
      const data = await res.json();

      if (data.success && data.company) {
        setSubscriptionData(data);
        localStorage.setItem('app_company_subscription', JSON.stringify(data.company));
      } else {
        // قراءة بيانات التخزين المحلية للشركة عند العمل دون اتصال
        const savedSub = orgSettings.subscription || {};
        let localCached = null;
        try {
          localCached = localStorage.getItem('app_company_subscription') ? JSON.parse(localStorage.getItem('app_company_subscription')) : null;
        } catch (_) { }

        setSubscriptionData({
          company: localCached || {
            id: compId || 'comp_primary_default',
            company_name: orgSettings.orgName || 'منظومة الصيدليات الطبية (المركز الرئيسي)',
            company_code: orgSettings.companyCode || 'MAIN-001',
            plan_name: savedSub.planId === 'pro' ? 'باقة السلاسل المتوسطة (Pro Series)' : savedSub.planId === 'starter' ? 'باقة الصيدلية الفردية (Starter)' : (savedSub.planId || 'Pro Series'),
            plan_id: savedSub.planId || 'pro',
            base_price: 850,
            status: savedSub.status || 'active',
            subscription_start: savedSub.startDate || new Date(Date.now() - 1000 * 60 * 60 * 24 * 30).toISOString(),
            subscription_end: savedSub.endDate || new Date(Date.now() + 1000 * 60 * 60 * 24 * 365).toISOString(),
            grace_period_days: 15,
            enabled_modules: orgSettings.enabledModules || ['dashboard', 'branches', 'biometrics', 'payroll', 'requests', 'bylaws']
          },
          invoices: []
        });
      }
    } catch (err) {
      console.warn('[SubscriptionBillingCard] Offline or fetch notice:', err);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  const fetchPaymentMethods = async () => {
    try {
      const res = await fetch(`${API_BASE_URL}/system/payment-methods`);
      const data = await res.json();
      if (data?.success && Array.isArray(data.payment_methods) && data.payment_methods.length > 0) {
        setPaymentMethods(data.payment_methods);
      }
    } catch { }
  };

  const fetchInvoiceSettings = async () => {
    try {
      const res = await fetch(`${API_BASE_URL}/system/invoice-settings`);
      const data = await res.json();
      if (data?.success && data.settings) {
        setInvoiceSettings(data.settings);
      }
    } catch { }
  };

  useEffect(() => {
    fetchSubscriptionDetails();
    fetchPaymentMethods();
    fetchInvoiceSettings();
  }, [orgSettings.companyId]);

  const company = subscriptionData?.company || {};
  const invoices = subscriptionData?.invoices || [];
  const contract = subscriptionData?.contract || null;
  const pendingRenewal = subscriptionData?.pending_renewal || null;

  const modelLabels = {
    monthly: 'اشتراك شهري (1 شهر)',
    quarterly: 'اشتراك ربع سنوي (3 أشهر)',
    semi_annual: 'اشتراك نصف سنوي (6 أشهر)',
    annual: 'اشتراك سنوي معتمد (12 شهر)',
    lifetime: 'اشتراك دائم مدى الحياة'
  };

  const modelMonths = {
    monthly: 1,
    quarterly: 3,
    semi_annual: 6,
    annual: 12,
    lifetime: 120
  };

  const contractModel = contract?.subscription_model || (company.plan_id === 'starter' ? 'monthly' : 'annual');
  const contractPrice = Number(contract?.subscription_price || (company.plan_id === 'starter' ? 3500 : 6000));
  const contractNumber = contract?.contract_number || `CNT-2026-${company.company_code || 'MAIN-001'}`;
  const contractMonths = modelMonths[contractModel] || 12;
  const contractModelLabel = modelLabels[contractModel] || `${contractMonths} شهر`;

  // التحقق مما إذا كانت الشركة على الباقة المجانية الدائمة
  const isFreePlan = Boolean(
    subscriptionData?.is_free_plan ||
    company.is_free_plan ||
    company.plan_id === 'free'
  );

  // حساب الأيام المتبقية وحالة فترة السماح
  const timingStats = useMemo(() => {
    const end = company.subscription_end ? new Date(company.subscription_end) : new Date(Date.now() + 30 * 86400000);
    const now = new Date();
    const diffMs = end.getTime() - now.getTime();
    const diffDays = Math.ceil(diffMs / (1000 * 60 * 60 * 24));
    const graceDays = parseInt(company.grace_period_days || 7, 10);
    const isInGrace = diffDays <= 0 && diffDays >= -graceDays;
    const isExpired = diffDays < -graceDays;
    const isLifetime = company.plan_id === 'free' || (!company.subscription_end && isFreePlan);

    let statusText = 'نشط وسارٍ 🟢';
    let statusColor = '#10b981';
    let statusBg = 'rgba(16, 185, 129, 0.12)';

    if (isInGrace) {
      statusText = 'في فترة السماح ⚠️';
      statusColor = '#f59e0b';
      statusBg = 'rgba(245, 158, 11, 0.15)';
    } else if (isExpired || company.status === 'suspended') {
      statusText = 'معلق مؤقتاً 🛑';
      statusColor = '#ef4444';
      statusBg = 'rgba(239, 68, 68, 0.15)';
    }

    const formattedEnd = isLifetime ? 'اشتراك دائم مفتوح (غير منتهي)' : end.toLocaleDateString('ar-EG', { year: 'numeric', month: 'long', day: 'numeric' });
    const formattedStart = company.subscription_start ? new Date(company.subscription_start).toLocaleDateString('ar-EG', { year: 'numeric', month: 'long', day: 'numeric' }) : '—';

    return {
      diffDays,
      daysLeft: diffDays,
      isInGrace,
      isExpired,
      isLifetime,
      graceDays,
      statusText,
      statusColor,
      statusBg,
      formattedEnd,
      formattedStart,
      endDateFormatted: formattedEnd,
      startDateFormatted: formattedStart
    };
  }, [company]);

  // تطبيق كود خصم جديد
  const handleApplyPromo = async (e) => {
    e.preventDefault();
    if (!promoCodeInput.trim()) return;

    setApplyingPromo(true);
    try {
      const token = localStorage.getItem('app_auth_token');
      const headers = { 'Content-Type': 'application/json' };
      if (token) headers['Authorization'] = `Bearer ${token}`;

      const res = await fetch(`${API_BASE_URL}/tenant/apply-promo`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          code: promoCodeInput.trim(),
          company_id: company.id
        })
      });
      const data = await res.json();
      if (data.success) {
        showToast?.(data.message || '🎉 تم تطبيق كود الخصم بنجاح!');
        setPromoCodeInput('');
        fetchSubscriptionDetails(true);
      } else {
        showToast?.(`⚠️ ${data.error || 'كود الخصم غير صحيح'}`);
      }
    } catch {
      showToast?.('⚠️ تعذر التحقق من كود الخصم في الوقت الحالي');
    } finally {
      setApplyingPromo(false);
    }
  };

  // نسخ النصوص بضغطة زر
  const copyToClipboard = (text, label) => {
    try {
      navigator.clipboard.writeText(text);
      showToast?.(`✅ تم نسخ ${label} إلى الحافظة بنجاح!`);
    } catch {
      showToast?.(`تم النسخ: ${text}`);
    }
  };

  const handleReceiptFileChange = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      showToast?.('⚠️ حجم صورة الإيصال يجب ألا يتجاوز 5 ميجابايت');
      return;
    }
    setReceiptFileName(file.name);
    const reader = new FileReader();
    reader.onload = (ev) => {
      setReceiptBase64(ev.target.result);
    };
    reader.readAsDataURL(file);
  };

  // إرسال طلب تجديد اشتراك معتمد بالعقد
  const handleRenewSubmit = async (e) => {
    e.preventDefault();
    setSubmittingRenewal(true);
    try {
      const token = localStorage.getItem('app_auth_token');
      const headers = { 'Content-Type': 'application/json' };
      if (token) headers['Authorization'] = `Bearer ${token}`;

      const res = await fetch(`${API_BASE_URL}/tenant/subscription/renew`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          company_id: company.id,
          company_code: company.company_code,
          contract_number: contractNumber,
          months: contractMonths,
          amount: contractPrice,
          payment_method: renewMethod,
          transaction_reference: transactionRef,
          payment_proof_url: receiptBase64,
          receipt_url: receiptBase64,
          notes: renewalNotes
        })
      });
      const data = await res.json();
      if (data.success) {
        showToast?.('🎉 تم تسجيل وإرسال طلب التجديد بنجاح! جاري مراجعته واعتماده فوراً من المطور.');
        setIsRenewModalOpen(false);
        setReceiptBase64('');
        setReceiptFileName('');
        setRenewalNotes('');
        setTransactionRef('');
        fetchSubscriptionDetails(true);
      } else {
        showToast?.(`⚠️ ${data.error || 'تعذر إرسال طلب التجديد'}`);
      }
    } catch {
      showToast?.('⚠️ حدث خطأ أثناء إرسال طلب التجديد');
    } finally {
      setSubmittingRenewal(false);
    }
  };

  if (loading) {
    return (
      <div style={{ padding: '40px', textAlign: 'center', color: 'var(--muted)' }}>
        <RefreshCw size={28} className="spin" style={{ margin: '0 auto 12px auto' }} />
        <div>جاري جلب تفاصيل الاشتراك وسجل الفواتير السحابي...</div>
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '22px', direction: 'rtl', fontFamily: 'inherit' }}>

      {/* ── 1. HEADER & LIVE STATUS TITLE ── */}
      <div style={{
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: '14px',
        background: 'var(--surface)',
        border: '1px solid var(--border)',
        borderRadius: '16px',
        padding: '18px 22px',
        boxShadow: '0 2px 10px rgba(0,0,0,0.02)'
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
          <div style={{
            width: '46px',
            height: '46px',
            borderRadius: '12px',
            background: 'linear-gradient(135deg, rgba(14, 165, 233, 0.15), rgba(99, 102, 241, 0.2))',
            color: 'var(--primary, #0ea5e9)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontSize: '22px'
          }}>
            <CreditCard size={24} />
          </div>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <h3 style={{ margin: 0, fontSize: '18px', fontWeight: 900, color: 'var(--text)' }}>
                متابعة اشتراك المؤسسة والمدفوعات
              </h3>
              <span style={{
                fontSize: '11px',
                fontWeight: 800,
                color: timingStats.statusColor,
                background: timingStats.statusBg,
                border: `1px solid ${timingStats.statusColor}40`,
                padding: '3px 10px',
                borderRadius: '99px'
              }}>
                {timingStats.statusText}
              </span>
            </div>
            <p style={{ margin: '3px 0 0', fontSize: '12.5px', color: 'var(--muted)' }}>
              كود المؤسسة: <b style={{ color: 'var(--text)' }}>{company.company_code || 'MAIN-001'}</b> · باقة الاشتراك: <b style={{ color: 'var(--primary)' }}>{company.plan_name || 'Enterprise ERP'}</b>
            </p>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
          <button
            type="button"
            onClick={() => fetchSubscriptionDetails(true)}
            disabled={refreshing}
            className="btn btn-outline"
            style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '12.5px', padding: '8px 14px' }}
          >
            <RefreshCw size={14} className={refreshing ? 'spin' : ''} />
            <span>تحديث البيانات</span>
          </button>

          {isFreePlan ? (
            <div style={{
              padding: '8px 16px',
              borderRadius: '12px',
              background: 'linear-gradient(135deg, rgba(16, 185, 129, 0.15), rgba(5, 150, 105, 0.2))',
              border: '1.5px solid #10b981',
              color: '#059669',
              fontWeight: 800,
              fontSize: '13px',
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
              boxShadow: '0 4px 14px rgba(16, 185, 129, 0.15)'
            }}>
              <Sparkles size={16} />
              <span>💎 اشتراك مجاني دائم معتمد (مفعل مدى الحياة)</span>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setIsRenewModalOpen(true)}
              style={{
                padding: '9px 18px',
                borderRadius: '10px',
                background: pendingRenewal && pendingRenewal.status === 'pending'
                  ? 'linear-gradient(135deg, #f59e0b 0%, #d97706 100%)'
                  : 'linear-gradient(135deg, #0ea5e9 0%, #3b82f6 100%)',
                color: '#ffffff',
                border: 'none',
                fontWeight: 800,
                fontSize: '13px',
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                boxShadow: pendingRenewal && pendingRenewal.status === 'pending'
                  ? '0 4px 14px rgba(245, 158, 11, 0.25)'
                  : '0 4px 14px rgba(14, 165, 233, 0.25)'
              }}
            >
              {pendingRenewal && pendingRenewal.status === 'pending' ? <Clock size={15} /> : <Zap size={15} />}
              <span>{pendingRenewal && pendingRenewal.status === 'pending' ? 'متابعة طلب التجديد المعلق ⏳' : 'تجديد الاشتراك / سداد'}</span>
            </button>
          )}
        </div>
      </div>

      {/* ── PENDING RENEWAL BANNER ── */}
      {pendingRenewal && pendingRenewal.status === 'pending' && (
        <div style={{
          background: 'linear-gradient(135deg, rgba(245, 158, 11, 0.12), rgba(217, 119, 6, 0.08))',
          border: '1.5px solid #f59e0b',
          borderRadius: '16px',
          padding: '16px 20px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: '12px',
          boxShadow: '0 4px 15px rgba(245, 158, 11, 0.08)'
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
            <div style={{
              width: '42px',
              height: '42px',
              borderRadius: '10px',
              background: 'rgba(245, 158, 11, 0.2)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: '#d97706'
            }}>
              <Clock size={22} />
            </div>
            <div>
              <div style={{ fontWeight: 900, fontSize: '14.5px', color: '#92400e' }}>
                طلب تجديد الاشتراك قيد المراجعة والاعتماد لدى مطور المنظومة ⏳
              </div>
              <div style={{ fontSize: '12px', color: '#b45309', marginTop: '3px' }}>
                رقم العقد: <b>{pendingRenewal.contract_number || 'بدون عقد'}</b> · مبلغ التجديد: <b>{Number(pendingRenewal.amount || 0).toLocaleString()} ج.م</b> · المدة التعاقدية: <b>{pendingRenewal.duration_months || pendingRenewal.months || 1} شهر</b> · سيتم تفعيل التجديد وإرسال الفاتورة عبر الواتساب فور الاعتماد.
              </div>
            </div>
          </div>
          <span style={{
            background: '#fef3c7',
            color: '#b45309',
            border: '1px solid #fde68a',
            padding: '5px 14px',
            borderRadius: '99px',
            fontSize: '11.5px',
            fontWeight: 800
          }}>
            قيد التدقيق (Pending)
          </span>
        </div>
      )}

      {/* ── 2. HERO STATUS & COUNTDOWN METRICS (3 CARDS) ── */}
      <div style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))',
        gap: '16px'
      }}>
        {/* Card 1: Expiry Countdown */}
        <div style={{
          background: 'var(--surface)',
          border: '1px solid var(--border)',
          borderRadius: '16px',
          padding: '20px',
          position: 'relative',
          overflow: 'hidden',
          boxShadow: '0 2px 10px rgba(0,0,0,0.02)'
        }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '12px' }}>
            <span style={{ fontSize: '13px', color: 'var(--muted)', fontWeight: 700 }}>📅 انتهاء صلاحية الاشتراك</span>
            <div style={{
              width: '36px',
              height: '36px',
              borderRadius: '10px',
              background: timingStats.isInGrace ? 'rgba(245, 158, 11, 0.15)' : 'rgba(16, 185, 129, 0.15)',
              color: timingStats.isInGrace ? '#f59e0b' : '#10b981',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center'
            }}>
              <Clock size={18} />
            </div>
          </div>

          <div style={{ fontSize: '24px', fontWeight: 900, color: 'var(--text)', marginBottom: '4px' }}>
            {timingStats.isLifetime ? (
              <span style={{ color: '#10b981' }}>♾️ اشتراك دائم (مدى الحياة)</span>
            ) : (
              <span>{timingStats.daysLeft} يوم متبقي</span>
            )}
          </div>
          <div style={{ fontSize: '12px', color: 'var(--muted)' }}>
            تاريخ الانتهاء: {timingStats.formattedEnd}
          </div>
        </div>

        {/* Card 2: Applied Discount Tracker or Free Plan Banner */}
        <div style={{
          background: isFreePlan
            ? 'linear-gradient(135deg, rgba(16, 185, 129, 0.08), rgba(5, 150, 105, 0.14))'
            : (company.applied_discount_code ? 'linear-gradient(135deg, rgba(16, 185, 129, 0.04), rgba(5, 150, 105, 0.08))' : 'var(--surface)'),
          border: isFreePlan
            ? '1.5px solid #10b981'
            : (company.applied_discount_code ? '1.5px solid rgba(16, 185, 129, 0.35)' : '1px solid var(--border)'),
          borderRadius: '16px',
          padding: '20px',
          boxShadow: '0 2px 10px rgba(0,0,0,0.02)'
        }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '12px' }}>
            <span style={{ fontSize: '13px', color: '#059669', fontWeight: 800 }}>
              {isFreePlan ? '💎 حالة ترخيص الاشتراك' : '🎉 الخصم الترويجي المطبق'}
            </span>
            <div style={{
              width: '36px',
              height: '36px',
              borderRadius: '10px',
              background: 'rgba(16, 185, 129, 0.15)',
              color: '#059669',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center'
            }}>
              {isFreePlan ? <Sparkles size={18} /> : <Gift size={18} />}
            </div>
          </div>

          {isFreePlan ? (
            <div>
              <div style={{ fontSize: '18px', fontWeight: 900, color: '#059669', marginBottom: '6px' }}>
                اشتراك مجاني دائم بالكامل
              </div>
              <p style={{ fontSize: '12px', color: '#334155', lineHeight: 1.6, margin: '0 0 10px' }}>
                هذا الحساب معتمد بترخيص مجاني دائم مدى الحياة. كافة الخصائص مفعلة ولا يتطلب أي رسوم تجديد دورية أو مدفوعات.
              </p>
              <div style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                padding: '4px 10px',
                borderRadius: '8px',
                background: 'rgba(16, 185, 129, 0.2)',
                color: '#065f46',
                fontSize: '11px',
                fontWeight: 800
              }}>
                <CheckCircle2 size={13} />
                <span>مرخص بنسبة 100% بدون أي مطالبات مالية</span>
              </div>
            </div>
          ) : company.applied_discount_code ? (
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '6px' }}>
                <span style={{ fontSize: '22px', fontWeight: 900, color: '#059669' }}>
                  {company.discount_type === 'percentage' ? `${company.discount_value}% خصم` : `${company.discount_value} ج.م خصم`}
                </span>
                <span style={{
                  padding: '2px 8px',
                  borderRadius: '6px',
                  background: '#10b981',
                  color: '#fff',
                  fontSize: '11px',
                  fontWeight: 900
                }}>
                  {company.applied_discount_code}
                </span>
              </div>

              <div style={{ fontSize: '12px', color: 'var(--muted)', marginBottom: '12px' }}>
                عداد الشهور: متبقي <b style={{ color: '#059669' }}>{company.discount_months_remaining || 0} أشهر</b> من إجمالي مدة الخصم ({company.discount_duration_months || 1} أشهر).
              </div>

              {/* Multi-month Visual Steps Indicator */}
              <div style={{ display: 'flex', gap: '4px', alignItems: 'center' }}>
                {Array.from({ length: Math.min(company.discount_duration_months || 1, 12) }).map((_, idx) => {
                  const used = idx < ((company.discount_duration_months || 1) - (company.discount_months_remaining || 0));
                  const isCurrent = idx === ((company.discount_duration_months || 1) - (company.discount_months_remaining || 0));
                  return (
                    <div
                      key={idx}
                      title={`الشهر ${idx + 1}`}
                      style={{
                        flex: 1,
                        height: '6px',
                        borderRadius: '99px',
                        background: used ? '#10b981' : isCurrent ? '#34d399' : 'var(--border)'
                      }}
                    />
                  );
                })}
              </div>
            </div>
          ) : (
            <div>
              <div style={{ fontSize: '16px', fontWeight: 800, color: 'var(--text)', marginBottom: '4px' }}>
                لا يوجد كود خصم نشط حالياً
              </div>
              <p style={{ fontSize: '11.5px', color: 'var(--muted)', margin: '0 0 12px' }}>
                إذا كان لديك كود دعوة أو كوبون ترويجي، يمكنك تطبيقه الآن للاستفادة بالخصم على فواتير التجديد القادمة.
              </p>
            </div>
          )}

          {/* Promo code quick input - only when NOT free plan */}
          {!isFreePlan && (
            <form onSubmit={handleApplyPromo} style={{ display: 'flex', gap: '8px', marginTop: '12px' }}>
              <input
                type="text"
                placeholder="أدخل كود الخصم الجديد..."
                value={promoCodeInput}
                onChange={(e) => setPromoCodeInput(e.target.value.toUpperCase())}
                style={{
                  flex: 1,
                  padding: '8px 12px',
                  borderRadius: '8px',
                  border: '1px solid var(--border)',
                  background: 'var(--background)',
                  fontSize: '12px',
                  fontWeight: 700,
                  color: 'var(--text)'
                }}
              />
              <button
                type="submit"
                disabled={applyingPromo || !promoCodeInput.trim()}
                style={{
                  padding: '8px 14px',
                  borderRadius: '8px',
                  background: 'var(--primary)',
                  color: '#fff',
                  border: 'none',
                  fontSize: '12px',
                  fontWeight: 800,
                  cursor: 'pointer'
                }}
              >
                {applyingPromo ? '...' : 'تطبيق'}
              </button>
            </form>
          )}
        </div>

        {/* Card 3: Enterprise Plan Details */}
        <div style={{
          background: 'var(--surface)',
          border: '1px solid var(--border)',
          borderRadius: '16px',
          padding: '20px',
          boxShadow: '0 2px 10px rgba(0,0,0,0.02)'
        }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '12px' }}>
            <span style={{ fontSize: '13px', color: 'var(--muted)', fontWeight: 700 }}>💎 ميزات الباقة والموديولات</span>
            <div style={{
              width: '36px',
              height: '36px',
              borderRadius: '10px',
              background: 'rgba(99, 102, 241, 0.15)',
              color: '#6366f1',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center'
            }}>
              <Sparkles size={18} />
            </div>
          </div>

          <div style={{ fontSize: '20px', fontWeight: 900, color: 'var(--text)', marginBottom: '4px' }}>
            {company.plan_name || 'الباقة المتكاملة'}
          </div>

          <div style={{ fontSize: '12px', color: 'var(--muted)', marginBottom: '14px' }}>
            {isFreePlan ? (
              <span style={{ color: '#059669', fontWeight: 800 }}>الترخيص: 💎 اشتراك مجاني دائم معتمد</span>
            ) : (
              <span>القيمة التقديرية للباقة: <b style={{ color: 'var(--text)' }}>{company.base_price || 1100} ج.م / شهرياً</b></span>
            )}
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
            <span style={{ padding: '3px 8px', borderRadius: '6px', background: 'var(--surface-muted)', fontSize: '11px', fontWeight: 700 }}>
              👥 الحضور والورديات
            </span>
            <span style={{ padding: '3px 8px', borderRadius: '6px', background: 'var(--surface-muted)', fontSize: '11px', fontWeight: 700 }}>
              💰 مسير الرواتب
            </span>
            <span style={{ padding: '3px 8px', borderRadius: '6px', background: 'var(--surface-muted)', fontSize: '11px', fontWeight: 700 }}>
              📸 البصمة الذكية (AI)
            </span>
            <span style={{ padding: '3px 8px', borderRadius: '6px', background: 'var(--surface-muted)', fontSize: '11px', fontWeight: 700 }}>
              🏛️ شجرة الحسابات ERP
            </span>
            <span style={{ padding: '3px 8px', borderRadius: '6px', background: 'var(--surface-muted)', fontSize: '11px', fontWeight: 700 }}>
              💬 مركز الواتساب
            </span>
          </div>
        </div>
      </div>

      {/* ── 3. INSTANT PAYMENT METHODS & BANK WALLETS CARD (Hidden on Free Plan) ── */}
      {!isFreePlan && (
        <div style={{
          background: 'var(--surface)',
          border: '1px solid var(--border)',
          borderRadius: '16px',
          padding: '22px',
          boxShadow: '0 2px 10px rgba(0,0,0,0.02)'
        }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', flexWrap: 'wrap', gap: '10px' }}>
            <div>
              <h4 style={{ margin: 0, fontSize: '15.5px', fontWeight: 800, color: 'var(--text)' }}>
                ⚡ قنوات ومحافظ السداد والتحويل الفوري المعتمدة
              </h4>
              <p style={{ margin: '3px 0 0', fontSize: '12px', color: 'var(--muted)' }}>
                بيانات التحويل المباشر لتجديد الاشتراك. بعد التحويل يتم تأكيد وتفعيل الاشتراك خلال دقائق.
              </p>
            </div>
            <span style={{ fontSize: '11.5px', color: '#059669', background: 'rgba(16, 185, 129, 0.12)', padding: '4px 10px', borderRadius: '8px', fontWeight: 700 }}>
              تفعيل فوري وآمن 🔒
            </span>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '14px' }}>
            {(paymentMethods.length > 0 ? paymentMethods : [
              { id: 'pm_instapay', title: '📱 انستاباي (InstaPay)', badge_text: 'موصى به', account_identifier: 'pharmasystem@instapay', instructions: 'تحويل فوري عبر تطبيق انستاباي' },
              { id: 'pm_vodafone', title: '🔴 محفظة كاش (فودافون كاش)', badge_text: 'فوري', account_identifier: '01000000000', instructions: 'تحويل عبر محفظة الهاتف' },
              { id: 'pm_bank', title: '🏛️ تحويل بنكي رسمي (IBAN)', badge_text: 'بنك مصر / CIB', account_identifier: 'EG3800020001000000123456789', instructions: 'تحويل بنكي مباشر' }
            ]).map((pm) => (
              <div
                key={pm.id}
                style={{
                  border: '1.5px solid rgba(14, 165, 233, 0.3)',
                  borderRadius: '12px',
                  padding: '14px 16px',
                  background: 'rgba(14, 165, 233, 0.03)',
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'space-between'
                }}
              >
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '8px' }}>
                    <span style={{ fontWeight: 800, fontSize: '13.5px', color: '#0284c7' }}>{pm.title}</span>
                    {pm.badge_text && (
                      <span style={{ fontSize: '10.5px', background: '#0284c7', color: '#fff', padding: '2px 6px', borderRadius: '4px', fontWeight: 800 }}>
                        {pm.badge_text}
                      </span>
                    )}
                  </div>
                  {pm.account_name && (
                    <div style={{ fontSize: '11px', color: 'var(--muted)', marginBottom: '3px' }}>{pm.account_name}</div>
                  )}
                  <div style={{ fontSize: '13px', fontWeight: 800, color: 'var(--text)', direction: 'ltr', textAlign: 'right', wordBreak: 'break-all' }}>
                    {pm.account_identifier}
                  </div>
                  {pm.instructions && (
                    <div style={{ fontSize: '11px', color: '#64748b', marginTop: '6px' }}>{pm.instructions}</div>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => copyToClipboard(pm.account_identifier, pm.title)}
                  style={{
                    marginTop: '12px',
                    padding: '7px 10px',
                    borderRadius: '8px',
                    border: '1px solid #0284c7',
                    background: 'transparent',
                    color: '#0284c7',
                    fontSize: '11.5px',
                    fontWeight: 700,
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '6px'
                  }}
                >
                  <Copy size={13} />
                  <span>نسخ بيانات الدفع</span>
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ── 4. INVOICES & PAYMENT HISTORY LEDGER ── */}
      <div style={{
        background: 'var(--surface)',
        border: '1px solid var(--border)',
        borderRadius: '16px',
        padding: '22px',
        boxShadow: '0 2px 10px rgba(0,0,0,0.02)'
      }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', flexWrap: 'wrap', gap: '10px' }}>
          <div>
            <h4 style={{ margin: 0, fontSize: '15.5px', fontWeight: 800, color: 'var(--text)' }}>
              🧾 سجل المدفوعات والفواتير السحابية الرسمية
            </h4>
            <p style={{ margin: '3px 0 0', fontSize: '12px', color: 'var(--muted)' }}>
              أرشيف وتوثيق كافة الفواتير والاشتراكات السابقة مع إمكانية عرض وطباعة الفاتورة الضريبية الرسمية.
            </p>
          </div>
          <span style={{ fontSize: '12px', fontWeight: 800, color: 'var(--primary)' }}>
            إجمالي الفواتير المسجلة: {invoices.length}
          </span>
        </div>

        {invoices.length === 0 ? (
          <div style={{ padding: '30px', textAlign: 'center', color: 'var(--muted)', background: 'var(--surface-muted)', borderRadius: '12px' }}>
            لا توجد فواتير مسجلة حتى الآن.
          </div>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12.5px', textAlign: 'right' }}>
              <thead>
                <tr style={{ background: 'var(--surface-muted)', borderBottom: '2px solid var(--border)' }}>
                  <th style={{ padding: '12px 14px', color: 'var(--muted)' }}>رقم الفاتورة</th>
                  <th style={{ padding: '12px 14px', color: 'var(--muted)' }}>تاريخ الإصدار</th>
                  <th style={{ padding: '12px 14px', color: 'var(--muted)' }}>المدة</th>
                  <th style={{ padding: '12px 14px', color: 'var(--muted)' }}>القيمة الأساسية</th>
                  <th style={{ padding: '12px 14px', color: 'var(--muted)' }}>الخصم المطبق</th>
                  <th style={{ padding: '12px 14px', color: 'var(--muted)' }}>الصافي المسدد</th>
                  <th style={{ padding: '12px 14px', color: 'var(--muted)' }}>وسيلة الدفع</th>
                  <th style={{ padding: '12px 14px', color: 'var(--muted)' }}>الحالة</th>
                  <th style={{ padding: '12px 14px', color: 'var(--muted)', textAlign: 'center' }}>الإجراءات</th>
                </tr>
              </thead>
              <tbody>
                {invoices.map((inv) => (
                  <tr key={inv.id} style={{ borderBottom: '1px solid var(--border)' }}>
                    <td style={{ padding: '12px 14px', fontWeight: 800, color: 'var(--text)' }}>
                      {inv.invoice_number}
                    </td>
                    <td style={{ padding: '12px 14px', color: 'var(--muted)' }}>
                      {new Date(inv.created_at).toLocaleDateString('ar-EG')}
                    </td>
                    <td style={{ padding: '12px 14px', color: 'var(--text)' }}>
                      {inv.period_months > 12 ? 'اشتراك دائم' : `${inv.period_months} شهر`}
                    </td>
                    <td style={{ padding: '12px 14px', color: 'var(--muted)' }}>
                      {isFreePlan ? '—' : `${parseFloat(inv.amount || 0).toLocaleString()} ج.م`}
                    </td>
                    <td style={{ padding: '12px 14px', color: '#059669', fontWeight: 700 }}>
                      {isFreePlan ? '—' : (inv.discount_amount > 0 ? `-${parseFloat(inv.discount_amount).toLocaleString()} ج.م` : '—')}
                    </td>
                    <td style={{ padding: '12px 14px', fontWeight: 900, color: isFreePlan ? '#059669' : 'var(--primary)' }}>
                      {isFreePlan ? 'مجاني دائم 💎' : `${parseFloat(inv.net_amount || 0).toLocaleString()} ج.م`}
                    </td>
                    <td style={{ padding: '12px 14px', color: 'var(--muted)' }}>
                      {inv.payment_method === 'instapay' ? 'InstaPay' : inv.payment_method === 'vodafone_cash' ? 'فودافون كاش' : inv.payment_method === 'bank_transfer' ? 'تحويل بنكي' : inv.payment_method === 'free_grant' ? 'منحة تأسيسية' : inv.payment_method}
                    </td>
                    <td style={{ padding: '12px 14px' }}>
                      <span style={{
                        padding: '3px 8px',
                        borderRadius: '6px',
                        fontSize: '11px',
                        fontWeight: 800,
                        background: inv.status === 'approved' ? 'rgba(16, 185, 129, 0.12)' : 'rgba(245, 158, 11, 0.12)',
                        color: inv.status === 'approved' ? '#059669' : '#d97706'
                      }}>
                        {inv.status === 'approved' ? 'معتمدة ومسددة ✅' : 'قيد المراجعة ⏳'}
                      </span>
                    </td>
                    <td style={{ padding: '12px 14px', textAlign: 'center' }}>
                      <button
                        type="button"
                        onClick={() => setActiveInvoiceForPrint(inv)}
                        style={{
                          padding: '5px 10px',
                          borderRadius: '6px',
                          border: '1px solid var(--border)',
                          background: 'var(--surface-muted)',
                          color: 'var(--text)',
                          fontSize: '11.5px',
                          fontWeight: 700,
                          cursor: 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '4px'
                        }}
                      >
                        <Printer size={13} />
                        <span>عرض / طباعة</span>
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* ── 5. RENEWAL / UPGRADE MODAL ── */}
      {isRenewModalOpen && (
        <div style={{
          position: 'fixed',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          background: 'rgba(0,0,0,0.65)',
          backdropFilter: 'blur(5px)',
          zIndex: 99999,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '20px'
        }}>
          <div style={{
            background: 'var(--surface)',
            border: '1px solid var(--border)',
            borderRadius: '20px',
            maxWidth: '520px',
            width: '100%',
            padding: '28px',
            boxShadow: '0 25px 50px rgba(0,0,0,0.25)',
            maxHeight: '90vh',
            overflowY: 'auto'
          }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '18px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <div style={{ width: '40px', height: '40px', borderRadius: '12px', background: 'rgba(14, 165, 233, 0.15)', color: '#0ea5e9', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                  <ShieldCheck size={22} />
                </div>
                <div>
                  <h4 style={{ margin: 0, fontSize: '17px', fontWeight: 900, color: 'var(--text)' }}>طلب تجديد اشتراك المؤسسة</h4>
                  <p style={{ margin: '2px 0 0', fontSize: '12px', color: 'var(--muted)' }}>تجديد فوري معتمد ومقفل تلقائياً بموجب بنود العقد الرسمي</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsRenewModalOpen(false)}
                style={{ background: 'none', border: 'none', fontSize: '20px', color: 'var(--muted)', cursor: 'pointer', padding: '4px' }}
              >
                ✕
              </button>
            </div>

            {/* If pending request already exists */}
            {pendingRenewal && pendingRenewal.status === 'pending' && (
              <div style={{
                background: 'rgba(245, 158, 11, 0.12)',
                border: '1.5px solid #f59e0b',
                borderRadius: '12px',
                padding: '12px 14px',
                marginBottom: '16px',
                display: 'flex',
                alignItems: 'center',
                gap: '10px'
              }}>
                <Clock size={18} color="#d97706" />
                <div style={{ fontSize: '12px', color: '#92400e', lineHeight: 1.5 }}>
                  <b>تنبيه:</b> يوجد طلب تجديد سابق معلق حالياً بمبلغ <b>{Number(pendingRenewal.amount).toLocaleString()} ج.م</b>. يمكنك إرسال تحديث للطلب أو بيانات إضافية في النموذج أدناه.
                </div>
              </div>
            )}

            <form onSubmit={handleRenewSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>

              {/* Contract-Locked Details Card */}
              <div style={{
                background: 'linear-gradient(135deg, rgba(14, 165, 233, 0.05) 0%, rgba(99, 102, 241, 0.05) 100%)',
                border: '1.5px solid #0ea5e9',
                borderRadius: '14px',
                padding: '16px',
                position: 'relative'
              }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '12px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <Lock size={15} color="#0284c7" />
                    <span style={{ fontWeight: 800, fontSize: '12.5px', color: '#0284c7' }}>
                      بيانات التجديد مقفلة ومحمية بموجب العقد
                    </span>
                  </div>
                  <span style={{
                    fontSize: '11px',
                    fontWeight: 800,
                    color: '#0284c7',
                    background: 'rgba(14, 165, 233, 0.12)',
                    padding: '2px 8px',
                    borderRadius: '6px'
                  }}>
                    {contractNumber}
                  </span>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px', fontSize: '12.5px' }}>
                  <div style={{ background: 'var(--surface)', padding: '10px', borderRadius: '10px', border: '1px solid var(--border)' }}>
                    <span style={{ fontSize: '11px', color: 'var(--muted)', display: 'block' }}>نظام الاشتراك التعاقدي:</span>
                    <b style={{ color: 'var(--text)', fontSize: '13px' }}>{contractModelLabel}</b>
                  </div>
                  <div style={{ background: 'var(--surface)', padding: '10px', borderRadius: '10px', border: '1px solid var(--border)' }}>
                    <span style={{ fontSize: '11px', color: 'var(--muted)', display: 'block' }}>مبلغ التجديد المعتمد:</span>
                    <b style={{ color: '#059669', fontSize: '15px' }}>{contractPrice.toLocaleString()} ج.م</b>
                  </div>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: '5px', marginTop: '10px', fontSize: '11px', color: '#64748b' }}>
                  <ShieldCheck size={13} color="#059669" />
                  <span>المبلغ ومدة التجديد ثابتة قانونياً ولا يمكن تعديلها يدوياً لضمان شروط التعاقد.</span>
                </div>
              </div>

              {/* Payment Method Selector */}
              <div>
                <label style={{ display: 'block', fontSize: '12.5px', fontWeight: 800, marginBottom: '6px' }}>
                  طريقة السداد المتبعة:
                </label>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '8px' }}>
                  {[
                    { id: 'instapay', label: 'انستاباي (InstaPay)', desc: 'تحويل لحظي فوري' },
                    { id: 'vodafone_cash', label: 'فودافون كاش', desc: 'محافظ الهاتف' },
                    { id: 'bank_transfer', label: 'تحويل بنكي رسمي', desc: 'حساب IBAN' }
                  ].map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => setRenewMethod(m.id)}
                      style={{
                        padding: '10px 8px',
                        borderRadius: '10px',
                        border: renewMethod === m.id ? '2px solid #0ea5e9' : '1px solid var(--border)',
                        background: renewMethod === m.id ? 'rgba(14, 165, 233, 0.08)' : 'var(--background)',
                        color: renewMethod === m.id ? '#0ea5e9' : 'var(--text)',
                        fontWeight: 800,
                        fontSize: '11.5px',
                        cursor: 'pointer',
                        textAlign: 'center'
                      }}
                    >
                      <div>{m.label}</div>
                      <div style={{ fontSize: '10px', color: 'var(--muted)', marginTop: '2px', fontWeight: 600 }}>{m.desc}</div>
                    </button>
                  ))}
                </div>
              </div>

              {/* Payment Destination Details Box */}
              <div style={{
                background: 'var(--surface-muted)',
                borderRadius: '12px',
                padding: '12px 14px',
                border: '1px solid var(--border)',
                fontSize: '12px'
              }}>
              {(() => {
                const matchedMethod = paymentMethods.find((pm) => pm && (pm.id === renewMethod || pm.type === renewMethod));
                const methodTitle = matchedMethod?.name || (
                  renewMethod === 'instapay' ? 'بيانات الدفع عبر انستاباي (InstaPay):' :
                  renewMethod === 'vodafone_cash' ? 'بيانات الدفع عبر فودافون كاش:' :
                  'بيانات الحساب البنكي الرسمي:'
                );
                const methodAccount = matchedMethod?.account || (
                  renewMethod === 'instapay' ? '01080739315' :
                  renewMethod === 'vodafone_cash' ? '01080739315' :
                  'EG1200030000000001080739315'
                );
                const methodDetails = matchedMethod?.details || (
                  renewMethod === 'instapay' ? 'يرجى كتابة كود المؤسسة في وصف التحويل إن أمكن.' :
                  renewMethod === 'vodafone_cash' ? 'يرجى تحويل صافي المبلغ المحدد بالعقد بالضبط.' :
                  'اسم المستفيد: منظومة فارماكور السحابية.'
                );
                return (
                  <>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
                      <span style={{ fontWeight: 800, color: 'var(--text)' }}>
                        {methodTitle}
                      </span>
                      <button
                        type="button"
                        onClick={() => copyToClipboard(methodAccount, 'بيانات التحويل')}
                        style={{
                          background: 'none',
                          border: 'none',
                          color: '#0284c7',
                          fontSize: '11px',
                          fontWeight: 800,
                          cursor: 'pointer',
                          display: 'flex',
                          alignItems: 'center',
                          gap: '4px'
                        }}
                      >
                        <Copy size={12} />
                        <span>نسخ الرقم</span>
                      </button>
                    </div>
                    <div style={{ fontSize: '13px', fontWeight: 900, color: '#0ea5e9', direction: 'ltr', textAlign: 'right' }}>
                      {methodAccount}
                    </div>
                    <div style={{ fontSize: '11px', color: '#64748b', marginTop: '4px' }}>
                      {methodDetails}
                    </div>
                  </>
                );
              })()}
              </div>

              {/* Receipt Image Upload */}
              <div>
                <label style={{ display: 'block', fontSize: '12.5px', fontWeight: 800, marginBottom: '6px' }}>
                  إرفاق إيصال السداد أو لقطة شاشة التحويل:
                </label>
                {receiptBase64 ? (
                  <div style={{
                    position: 'relative',
                    borderRadius: '12px',
                    border: '1.5px solid #10b981',
                    background: 'rgba(16, 185, 129, 0.05)',
                    padding: '10px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '10px'
                  }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                      <img
                        src={receiptBase64}
                        alt="إيصال السداد"
                        style={{ width: '50px', height: '50px', objectFit: 'cover', borderRadius: '8px', border: '1px solid #10b981' }}
                      />
                      <div>
                        <div style={{ fontSize: '12px', fontWeight: 800, color: '#059669' }}>
                          ✅ تم إرفاق صورة الإيصال بنجاح
                        </div>
                        <div style={{ fontSize: '11px', color: '#64748b' }}>{receiptFileName || 'صورة التحويل'}</div>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => { setReceiptBase64(''); setReceiptFileName(''); }}
                      style={{
                        background: 'rgba(239, 68, 68, 0.1)',
                        border: '1px solid #ef4444',
                        color: '#ef4444',
                        padding: '5px 10px',
                        borderRadius: '6px',
                        fontSize: '11px',
                        fontWeight: 700,
                        cursor: 'pointer'
                      }}
                    >
                      إزالة الصورة
                    </button>
                  </div>
                ) : (
                  <label style={{
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    justifyContent: 'center',
                    padding: '16px',
                    borderRadius: '12px',
                    border: '2px dashed var(--border)',
                    background: 'var(--background)',
                    cursor: 'pointer',
                    transition: 'border-color 0.2s ease'
                  }}>
                    <UploadCloud size={24} color="#0ea5e9" style={{ marginBottom: '6px' }} />
                    <span style={{ fontSize: '12.5px', fontWeight: 800, color: 'var(--text)' }}>
                      انقر لاختيار صورة إيصال التحويل (PNG / JPG)
                    </span>
                    <span style={{ fontSize: '11px', color: 'var(--muted)', marginTop: '2px' }}>
                      سيتم فحص الإيصال ومطابقته آلياً عبر الذكاء الاصطناعي
                    </span>
                    <input
                      type="file"
                      accept="image/*"
                      onChange={handleReceiptFileChange}
                      style={{ display: 'none' }}
                    />
                  </label>
                )}
              </div>

              {/* Transaction Reference */}
              <div>
                <label style={{ display: 'block', fontSize: '12.5px', fontWeight: 800, marginBottom: '6px' }}>
                  رقم مرجع التحويل أو اسم المحول:
                </label>
                <input
                  type="text"
                  placeholder="مثال: رقم مرجع InstaPay أو اسم صاحب الحساب..."
                  value={transactionRef}
                  onChange={(e) => setTransactionRef(e.target.value)}
                  style={{ width: '100%', padding: '10px 12px', borderRadius: '10px', border: '1px solid var(--border)', background: 'var(--background)', fontSize: '13px' }}
                />
              </div>

              {/* Optional Notes */}
              <div>
                <label style={{ display: 'block', fontSize: '12.5px', fontWeight: 800, marginBottom: '6px' }}>
                  ملاحظات إضافية (اختياري):
                </label>
                <input
                  type="text"
                  placeholder="أي تفاصيل ترغب في إبلاغ المطور بها..."
                  value={renewalNotes}
                  onChange={(e) => setRenewalNotes(e.target.value)}
                  style={{ width: '100%', padding: '10px 12px', borderRadius: '10px', border: '1px solid var(--border)', background: 'var(--background)', fontSize: '13px' }}
                />
              </div>

              {/* Actions */}
              <div style={{ display: 'flex', gap: '10px', marginTop: '10px' }}>
                <button
                  type="button"
                  onClick={() => setIsRenewModalOpen(false)}
                  style={{ flex: 1, padding: '11px', borderRadius: '10px', border: '1px solid var(--border)', background: 'transparent', cursor: 'pointer', fontWeight: 700, fontSize: '13px' }}
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  disabled={submittingRenewal}
                  style={{
                    flex: 2,
                    padding: '11px',
                    borderRadius: '10px',
                    border: 'none',
                    background: 'linear-gradient(135deg, #0ea5e9 0%, #0284c7 100%)',
                    color: '#fff',
                    fontWeight: 900,
                    fontSize: '13.5px',
                    cursor: submittingRenewal ? 'wait' : 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '8px',
                    boxShadow: '0 4px 14px rgba(14, 165, 233, 0.3)'
                  }}
                >
                  {submittingRenewal ? (
                    <RefreshCw size={16} className="spin" />
                  ) : (
                    <Zap size={16} />
                  )}
                  <span>{submittingRenewal ? 'جاري إرسال الطلب...' : 'تأكيد وإرسال طلب التجديد للمطور'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ── 6. PRINTABLE OFFICIAL INVOICE MODAL ── */}
      {activeInvoiceForPrint && (
        <div style={{
          position: 'fixed',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          background: 'rgba(0,0,0,0.7)',
          backdropFilter: 'blur(5px)',
          zIndex: 999999,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '20px'
        }}>
          <div style={{
            background: '#ffffff',
            color: '#0f172a',
            borderRadius: '16px',
            maxWidth: '650px',
            width: '100%',
            padding: '36px',
            boxShadow: '0 25px 60px rgba(0,0,0,0.3)',
            maxHeight: '92vh',
            overflowY: 'auto'
          }}>
            {/* Header */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', borderBottom: '2px solid #0f172a', paddingBottom: '16px', marginBottom: '20px' }}>
              <div>
                <h2 style={{ margin: 0, fontSize: '20px', fontWeight: 900, color: '#0f172a' }}>فاتورة اشتراك سحابية رسمية</h2>
                <div style={{ fontSize: '13px', color: '#64748b', marginTop: '4px' }}>منظومة إدارة الصيدليات والموارد البشرية (SaaS Cloud)</div>
              </div>
              <div style={{ textAlign: 'left', direction: 'ltr' }}>
                <div style={{ fontSize: '16px', fontWeight: 900, color: '#0ea5e9' }}>{activeInvoiceForPrint.invoice_number}</div>
                <div style={{ fontSize: '12px', color: '#64748b' }}>{new Date(activeInvoiceForPrint.created_at).toLocaleDateString('ar-EG')}</div>
              </div>
            </div>

            {/* Client & Vendor Details */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '20px', marginBottom: '24px', background: '#f8fafc', padding: '16px', borderRadius: '12px' }}>
              <div>
                <div style={{ fontSize: '11px', color: '#64748b', fontWeight: 700 }}>صدرت إلى (العميل):</div>
                <div style={{ fontSize: '14px', fontWeight: 900, color: '#0f172a', marginTop: '2px' }}>{company.company_name}</div>
                <div style={{ fontSize: '12px', color: '#334155' }}>كود الشركة: {company.company_code}</div>
                <div style={{ fontSize: '12px', color: '#334155' }}>مسؤول الحساب: {company.owner_name}</div>
              </div>
              <div>
                <div style={{ fontSize: '11px', color: '#64748b', fontWeight: 700 }}>الجهة المصدرة:</div>
                <div style={{ fontSize: '14px', fontWeight: 900, color: '#0ea5e9', marginTop: '2px' }}>PharmaSystem SaaS Solutions</div>
                <div style={{ fontSize: '12px', color: '#334155' }}>البريد: support@pharmasystem.net</div>
                <div style={{ fontSize: '12px', color: '#334155' }}>الرقم الضريبي الموحد: 849-291-772</div>
              </div>
            </div>

            {/* Line Items Table */}
            <table style={{ width: '100%', borderCollapse: 'collapse', marginBottom: '20px', fontSize: '13px' }}>
              <thead>
                <tr style={{ background: '#f1f5f9', borderBottom: '1px solid #cbd5e1', textAlign: 'right' }}>
                  <th style={{ padding: '10px' }}>البند / الخدمة</th>
                  <th style={{ padding: '10px' }}>المدة</th>
                  <th style={{ padding: '10px' }}>القيمة</th>
                </tr>
              </thead>
              <tbody>
                <tr style={{ borderBottom: '1px solid #e2e8f0' }}>
                  <td style={{ padding: '12px 10px' }}>
                    <div style={{ fontWeight: 800 }}>اشتراك منظومة إدارة الصيدليات السحابية المتكاملة</div>
                    <div style={{ fontSize: '11px', color: '#64748b' }}>تشمل الحضور، مسير الرواتب، البصمة الذكية، والتقارير</div>
                  </td>
                  <td style={{ padding: '12px 10px' }}>
                    {activeInvoiceForPrint.period_months > 12 ? 'اشتراك دائم' : `${activeInvoiceForPrint.period_months} شهر`}
                  </td>
                  <td style={{ padding: '12px 10px', fontWeight: 700 }}>
                    {parseFloat(activeInvoiceForPrint.amount || 0).toLocaleString()} ج.م
                  </td>
                </tr>
              </tbody>
            </table>

            {/* Totals */}
            <div style={{ width: '260px', marginRight: 'auto', marginBottom: '24px', fontSize: '13px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', padding: '4px 0', color: '#64748b' }}>
                <span>المجموع:</span>
                <span>{parseFloat(activeInvoiceForPrint.amount || 0).toLocaleString()} ج.م</span>
              </div>
              {activeInvoiceForPrint.discount_amount > 0 && (
                <div style={{ display: 'flex', justifyContent: 'space-between', padding: '4px 0', color: '#059669', fontWeight: 700 }}>
                  <span>الخصم ({activeInvoiceForPrint.discount_code}):</span>
                  <span>-{parseFloat(activeInvoiceForPrint.discount_amount).toLocaleString()} ج.م</span>
                </div>
              )}
              <div style={{ display: 'flex', justifyContent: 'space-between', padding: '8px 0', borderTop: '2px solid #0f172a', fontWeight: 900, fontSize: '15px' }}>
                <span>الصافي المدفوع:</span>
                <span style={{ color: '#0ea5e9' }}>{parseFloat(activeInvoiceForPrint.net_amount || 0).toLocaleString()} ج.م</span>
              </div>
            </div>

            {/* Footer & Actions */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderTop: '1px solid #e2e8f0', paddingTop: '16px' }}>
              <div style={{ fontSize: '11px', color: '#64748b' }}>
                تم استلام المبلغ بنجاح عبر ({activeInvoiceForPrint.payment_method}) · تعتبر هذه الفاتورة سنداً إلكترونياً معتمداً.
              </div>
              <div style={{ display: 'flex', gap: '10px' }}>
                <button
                  type="button"
                  onClick={() => window.print()}
                  style={{
                    padding: '8px 16px',
                    borderRadius: '8px',
                    background: '#0f172a',
                    color: '#ffffff',
                    border: 'none',
                    fontWeight: 800,
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '6px'
                  }}
                >
                  <Printer size={15} />
                  <span>طباعة الفاتورة</span>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveInvoiceForPrint(null)}
                  style={{
                    padding: '8px 16px',
                    borderRadius: '8px',
                    background: '#e2e8f0',
                    color: '#0f172a',
                    border: 'none',
                    fontWeight: 700,
                    cursor: 'pointer'
                  }}
                >
                  إغلاق
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}
