import React, { useState, useEffect } from 'react';
import {
  X, Layers, CheckCircle2,
  Calendar, Check, MessageSquare, Send, Clock
} from 'lucide-react';
import { API_BASE_URL } from '../../utils/apiClient';

export default function ChangeCompanyPlanModal({
  isOpen,
  onClose,
  company,
  devToken,
  showToast,
  onPlanChanged
}) {
  const [selectedPlanId, setSelectedPlanId] = useState('pro');
  const [syncModules, setSyncModules] = useState(true);
  const [subscriptionStart, setSubscriptionStart] = useState('');
  const [durationMonths, setDurationMonths] = useState(12);
  const [subscriptionEnd, setSubscriptionEnd] = useState('');
  const [phones, setPhones] = useState('');
  const [sendWhatsAppAlert, setSendWhatsAppAlert] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [isSendingWhatsApp, setIsSendingWhatsApp] = useState(false);

  // إعادة ضبط ومزامنة بيانات النموذج فور فتح النافذة أو تغيير الشركة المستهدفة
  useEffect(() => {
    if (company && isOpen) {
      const initialPlan = company.plan_id || 'pro';
      setSelectedPlanId(initialPlan);
      setSyncModules(true);
      setPhones(company.phone || '');

      const start = company.subscription_start
        ? new Date(company.subscription_start).toISOString().slice(0, 10)
        : new Date().toISOString().slice(0, 10);
      setSubscriptionStart(start);

      // إذا كان تاريخ النهاية الحالي بعيداً جداً (أكثر من سنتين) بسبب باقة قديمة مجانية، نعيد الحساب لـ 12 شهراً
      const baseDate = new Date(start);
      let isFarFuture = false;
      if (company.subscription_end) {
        const existingEnd = new Date(company.subscription_end);
        const diffYears = (existingEnd.getFullYear() - baseDate.getFullYear());
        if (diffYears >= 3) isFarFuture = true;
      }

      if (initialPlan === 'free') {
        setSubscriptionEnd('');
        setDurationMonths('lifetime');
      } else if (company.subscription_end && !isFarFuture) {
        setSubscriptionEnd(new Date(company.subscription_end).toISOString().slice(0, 10));
        const s = new Date(start);
        const e = new Date(company.subscription_end);
        const diffMonths = (e.getFullYear() - s.getFullYear()) * 12 + (e.getMonth() - s.getMonth());
        setDurationMonths(diffMonths > 0 ? diffMonths : 12);
      } else {
        const d = new Date(start);
        d.setFullYear(d.getFullYear() + 1);
        setSubscriptionEnd(d.toISOString().slice(0, 10));
        setDurationMonths(12);
      }
    }
  }, [company, isOpen]);

  // الحساب التلقائي لتاريخ الانتهاء عند تغيير نوع الباقة
  const handlePlanSelect = (planId) => {
    setSelectedPlanId(planId);
    if (planId === 'free') {
      setSubscriptionEnd('');
      setDurationMonths('lifetime');
    } else {
      const baseDate = subscriptionStart ? new Date(subscriptionStart) : new Date();
      const months = (durationMonths && durationMonths !== 'lifetime') ? parseInt(durationMonths, 10) : 12;
      const target = new Date(baseDate);
      target.setMonth(target.getMonth() + (months > 0 ? months : 12));
      setSubscriptionEnd(target.toISOString().slice(0, 10));
      if (!durationMonths || durationMonths === 'lifetime') {
        setDurationMonths(12);
      }
    }
  };

  // الحساب التلقائي لتاريخ الانتهاء عند تغيير تاريخ البدء أو عدد الأشهر
  const handleDurationChange = (months, newStartVal = subscriptionStart) => {
    setDurationMonths(months);
    if (selectedPlanId === 'free' || months === 'lifetime') {
      return;
    }
    const baseDate = newStartVal ? new Date(newStartVal) : new Date();
    if (isNaN(baseDate.getTime())) return;

    const numM = parseInt(months, 10);
    if (!isNaN(numM) && numM > 0) {
      const target = new Date(baseDate);
      target.setMonth(target.getMonth() + numM);
      setSubscriptionEnd(target.toISOString().slice(0, 10));
    }
  };

  const handleStartDateChange = (val) => {
    setSubscriptionStart(val);
    if (durationMonths && durationMonths !== 'lifetime') {
      handleDurationChange(durationMonths, val);
    }
  };

  if (!isOpen || !company) return null;

  const defaultPlansList = [
    {
      id: 'free',
      name_ar: 'الاشتراك المجاني الدائم (Free Lifetime)',
      description: 'اشتراك مجاني دائم غير محدد بمدة بدون أي فواتير، إخفاء أسعار النظام، وصول كامل.',
      badge: 'مجاني دائم',
      color: '#10b981',
      bg: 'rgba(16, 185, 129, 0.08)'
    },
    {
      id: 'starter',
      name_ar: 'باقة الصيدلية الفردية (Starter)',
      description: 'الشاشات الأساسية: الحضور، الورديات، الموظفين، والطلبات، والدخل والمصروفات.',
      badge: 'الأساسية',
      color: '#0284c7',
      bg: 'rgba(2, 132, 199, 0.08)'
    },
    {
      id: 'pro',
      name_ar: 'باقة السلاسل المتوسطة (Pro Series)',
      description: 'إدارة الفروع، البصمة الحيوية وكشك الفروع، اللائحة التأديبية، ومركز الواتساب.',
      badge: 'الأكثر طلباً ⭐',
      color: '#d97706',
      bg: 'rgba(217, 119, 6, 0.08)'
    },
    {
      id: 'enterprise',
      name_ar: 'باقة المنظومة المتكاملة (Enterprise ERP)',
      description: 'كافة شاشات وموديولات المنظومة بما فيها شجرة الحسابات، المستودعات، وأرشيف الفواتير.',
      badge: 'المؤسسية الشاملة',
      color: '#9333ea',
      bg: 'rgba(147, 51, 234, 0.08)'
    },
    {
      id: 'custom',
      name_ar: 'باقة مخصصة (Custom Plan)',
      description: 'تحديد يدوي خاص للشاشات والموديولات المفعلة بحسب الاتفاق التجاري.',
      badge: 'مخصصة',
      color: '#64748b',
      bg: 'rgba(100, 116, 139, 0.08)'
    }
  ];

  const getToken = () => {
    return devToken ||
      localStorage.getItem('developer_token') ||
      localStorage.getItem('app_auth_token') ||
      '';
  };

  const handleSave = async (e) => {
    e.preventDefault();
    setIsSaving(true);
    try {
      const token = getToken();
      const res = await fetch(`${API_BASE_URL}/developer/companies/${company.id}/plan`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({
          plan_id: selectedPlanId,
          sync_default_modules: syncModules,
          subscription_start: subscriptionStart || null,
          subscription_end: selectedPlanId === 'free' ? null : (subscriptionEnd || null),
          duration_months: durationMonths,
          phone: phones,
          send_whatsapp_alert: sendWhatsAppAlert
        })
      });

      const data = await res.json();
      if (data.success) {
        showToast?.(data.message || '✅ تم تغيير باقة الشركة وتحديث مدة الاشتراك بنجاح');
        if (data.whatsapp_result?.message) {
          showToast?.(data.whatsapp_result.message);
        }
        onPlanChanged?.();
        onClose();
      } else {
        showToast?.(`❌ فشل التغيير: ${data.error || 'خطأ غير معروف'}`);
      }
    } catch (err) {
      showToast?.(`❌ خطأ في الاتصال: ${err.message}`);
    } finally {
      setIsSaving(false);
    }
  };

  // إرسال تنبيه تجريبي فوري عبر واتساب قبل الحفظ
  const handleSendTestWhatsApp = async () => {
    if (!phones || phones.trim().length < 8) {
      showToast?.('⚠️ يرجى إدخال رقم هاتف واتساب صحيح أولاً');
      return;
    }
    setIsSendingWhatsApp(true);
    try {
      const token = getToken();
      const res = await fetch(`${API_BASE_URL}/developer/companies/${company.id}/send-subscription-whatsapp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({ extra_phone: phones })
      });
      const data = await res.json();
      if (data.success) {
        showToast?.(data.message || '✅ تم إرسال رسالة الواتساب بنجاح إلى أرقام المدير العام!');
      } else {
        showToast?.(data.message || `❌ تعذر الإرسال: ${data.error || 'تأكد من تشغيل خادم الواتساب'}`);
      }
    } catch (err) {
      showToast?.(`❌ فشل إرسال الواتساب: ${err.message}`);
    } finally {
      setIsSendingWhatsApp(false);
    }
  };

  return (
    <div className="dev-modal-overlay">
      <div className="dev-modal-surface" style={{ maxWidth: '780px', maxHeight: '92vh', overflowY: 'auto' }}>
        {/* Header */}
        <div className="dev-modal-header" style={{ padding: '16px 20px', borderBottom: '1px solid #e2e8f0' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
            <div style={{
              background: 'linear-gradient(135deg, #0284c7 0%, #0369a1 100%)',
              color: '#fff',
              width: '42px',
              height: '42px',
              borderRadius: '12px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              boxShadow: '0 4px 12px rgba(2, 132, 199, 0.25)'
            }}>
              <Layers size={22} />
            </div>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <h3 style={{ margin: 0, fontSize: '18px', fontWeight: 900, color: '#0f172a' }}>
                  تغيير باقة ونوع ومدة اشتراك الشركة
                </h3>
                <span style={{
                  background: 'rgba(2, 132, 199, 0.1)',
                  color: '#0284c7',
                  padding: '2px 8px',
                  borderRadius: '6px',
                  fontSize: '12px',
                  fontFamily: 'monospace',
                  fontWeight: 900
                }}>
                  {company.company_code}
                </span>
              </div>
              <div style={{ fontSize: '12.5px', color: '#64748b', marginTop: '3px' }}>
                المؤسسة: <strong style={{ color: '#0f172a' }}>{company.company_name}</strong> · المالك: <strong style={{ color: '#0f172a' }}>{company.owner_name || company.owner_username}</strong>
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            style={{
              background: '#f1f5f9',
              border: '1px solid #e2e8f0',
              borderRadius: '8px',
              color: '#64748b',
              width: '32px',
              height: '32px',
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center'
            }}
          >
            <X size={16} />
          </button>
        </div>

        {/* Form Body */}
        <form onSubmit={handleSave} style={{ display: 'flex', flexDirection: 'column' }}>
          <div className="dev-modal-body" style={{ display: 'flex', flexDirection: 'column', gap: '18px', padding: '20px' }}>

            {/* 1. اختيار الباقة */}
            <div>
              <div style={{ fontSize: '13px', color: '#0f172a', fontWeight: 800, marginBottom: '8px' }}>
                1. اختر نوع باقة الاشتراك المستهدفة:
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                {defaultPlansList.map(plan => {
                  const isSelected = selectedPlanId === plan.id;
                  return (
                    <label
                      key={plan.id}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        padding: '12px 14px',
                        borderRadius: '12px',
                        background: isSelected ? plan.bg : '#ffffff',
                        border: isSelected ? `2px solid ${plan.color}` : '1.5px solid #e2e8f0',
                        cursor: 'pointer',
                        transition: 'all 0.15s ease',
                        boxShadow: isSelected ? `0 4px 14px -2px ${plan.color}30` : 'none'
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'flex-start', gap: '10px' }}>
                        <input
                          type="radio"
                          name="selected_plan"
                          value={plan.id}
                          checked={isSelected}
                          onChange={() => handlePlanSelect(plan.id)}
                          style={{ marginTop: '3px', accentColor: plan.color, width: '16px', height: '16px' }}
                        />
                        <div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                            <span style={{ fontSize: '13.5px', fontWeight: 900, color: '#0f172a' }}>
                              {plan.name_ar}
                            </span>
                            <span style={{
                              fontSize: '11px',
                              fontWeight: 800,
                              color: plan.color,
                              background: '#ffffff',
                              padding: '1px 8px',
                              borderRadius: '8px',
                              border: `1px solid ${plan.color}40`
                            }}>
                              {plan.badge}
                            </span>
                            {company.plan_id === plan.id && (
                              <span style={{ fontSize: '10.5px', color: '#64748b', fontWeight: 800 }}>
                                (الحالية)
                              </span>
                            )}
                          </div>
                          <div style={{ fontSize: '11.5px', color: '#64748b', marginTop: '2px', lineHeight: '1.4' }}>
                            {plan.description}
                          </div>
                        </div>
                      </div>

                      <div style={{ flexShrink: 0, paddingRight: '6px' }}>
                        {isSelected ? (
                          <CheckCircle2 size={18} color={plan.color} />
                        ) : (
                          <div style={{ width: '18px', height: '18px', borderRadius: '50%', border: '1.5px solid #cbd5e1' }} />
                        )}
                      </div>
                    </label>
                  );
                })}
              </div>
            </div>

            {/* 2. مدة وتواريخ الاشتراك (Start, End & Duration in Months) */}
            {selectedPlanId !== 'free' && (
              <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '12px', padding: '16px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px', fontWeight: 800, color: '#0f172a' }}>
                  <Calendar size={16} color="#0284c7" />
                  <span>2. تحديد مدة الاشتراك وتواريخ البدء والانتهاء:</span>
                </div>

                {/* Quick Duration Buttons (الأشهر) */}
                <div>
                  <label style={{ display: 'block', fontSize: '12px', fontWeight: 700, color: '#475569', marginBottom: '6px' }}>
                    اختر مدة الاشتراك السريعة بالأشهر (تُحسب تلقائياً من تاريخ البدء):
                  </label>
                  <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                    {[
                      { m: 1, label: 'شهر واحد' },
                      { m: 3, label: '3 أشهر (ربع سنوي)' },
                      { m: 6, label: '6 أشهر (نصف سنوي)' },
                      { m: 12, label: 'سنة كاملة (12 شهر)' },
                      { m: 24, label: 'سنتين (24 شهر)' },
                      { m: 36, label: '3 سنوات' }
                    ].map(item => (
                      <button
                        key={item.m}
                        type="button"
                        onClick={() => handleDurationChange(item.m)}
                        style={{
                          background: durationMonths === item.m ? '#0284c7' : '#ffffff',
                          color: durationMonths === item.m ? '#ffffff' : '#334155',
                          border: durationMonths === item.m ? '1px solid #0284c7' : '1px solid #cbd5e1',
                          padding: '6px 12px',
                          borderRadius: '8px',
                          fontSize: '12px',
                          fontWeight: 800,
                          cursor: 'pointer',
                          display: 'flex',
                          alignItems: 'center',
                          gap: '4px'
                        }}
                      >
                        <Clock size={12} />
                        <span>{item.label}</span>
                      </button>
                    ))}
                  </div>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '12px' }}>
                  <div>
                    <label style={{ display: 'block', fontSize: '12px', fontWeight: 700, color: '#334155', marginBottom: '4px' }}>
                      تاريخ بدء الاشتراك:
                    </label>
                    <input
                      type="date"
                      value={subscriptionStart}
                      onChange={(e) => handleStartDateChange(e.target.value)}
                      className="dev-input-light"
                      required
                    />
                  </div>

                  <div>
                    <label style={{ display: 'block', fontSize: '12px', fontWeight: 700, color: '#334155', marginBottom: '4px' }}>
                      عدد الأشهر (يدوي):
                    </label>
                    <input
                      type="number"
                      min="1"
                      max="120"
                      value={durationMonths}
                      onChange={(e) => handleDurationChange(parseInt(e.target.value, 10) || 1)}
                      className="dev-input-light"
                      placeholder="أدخل عدد الأشهر"
                    />
                  </div>

                  <div>
                    <label style={{ display: 'block', fontSize: '12px', fontWeight: 700, color: '#334155', marginBottom: '4px' }}>
                      تاريخ نهاية الاشتراك المحسوب:
                    </label>
                    <input
                      type="date"
                      value={subscriptionEnd}
                      onChange={(e) => setSubscriptionEnd(e.target.value)}
                      className="dev-input-light"
                      required
                    />
                  </div>
                </div>
              </div>
            )}

            {/* 3. أرقام هواتف المدير العام للواتساب (أرقام متعددة) */}
            <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '12px', padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '13px', fontWeight: 800, color: '#0f172a' }}>
                  <MessageSquare size={16} color="#16a34a" />
                  <span>3. أرقام هواتف المدير العام لتنبيهات الواتساب:</span>
                </div>

                <button
                  type="button"
                  onClick={handleSendTestWhatsApp}
                  disabled={isSendingWhatsApp}
                  style={{
                    background: '#f0fdf4',
                    border: '1px solid #86efac',
                    color: '#16a34a',
                    padding: '5px 12px',
                    borderRadius: '8px',
                    fontSize: '11.5px',
                    fontWeight: 800,
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '4px'
                  }}
                  title="إرسال رسالة تجريبية فورية للواتساب المسجل"
                >
                  <Send size={12} />
                  <span>{isSendingWhatsApp ? 'جارِ الإرسال...' : '📲 إرسال إشعار تجريبي الآن'}</span>
                </button>
              </div>

              <input
                type="text"
                value={phones}
                onChange={(e) => setPhones(e.target.value)}
                placeholder="مثال: 010920005213, 01272129532 (افصل بين الأرقام بفاصلة ,)"
                className="dev-input-light"
              />
              <div style={{ fontSize: '11px', color: '#64748b', display: 'flex', alignItems: 'center', gap: '4px' }}>
                <span>💡 يمكنك إدخال أكثر من رقم هاتف للمدير العام أو الشركاء مفصولين بفاصلة (,) وسيتم إرسال إشعار الاشتراك لهم معاً.</span>
              </div>

              <label style={{ display: 'flex', alignItems: 'center', gap: '8px', marginTop: '4px', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={sendWhatsAppAlert}
                  onChange={(e) => setSendWhatsAppAlert(e.target.checked)}
                  style={{ accentColor: '#16a34a', width: '16px', height: '16px' }}
                />
                <span style={{ fontSize: '12px', fontWeight: 700, color: '#166534' }}>
                  ☑️ إرسال رسالة رسمية تفصيلية للمدير العام عبر واتساب تلقائياً فور حفظ الترقية/التجديد.
                </span>
              </label>
            </div>

            {/* Sync Modules Option */}
            <div style={{
              background: '#f0f9ff',
              border: '1px solid #bae6fd',
              borderRadius: '12px',
              padding: '12px 14px'
            }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: '10px', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={syncModules}
                  onChange={(e) => setSyncModules(e.target.checked)}
                  style={{ width: '18px', height: '18px', accentColor: '#0284c7' }}
                />
                <div>
                  <div style={{ fontSize: '13px', fontWeight: 800, color: '#0369a1' }}>
                    تحديث الشاشات والموديولات تلقائياً بحسب الباقة الجديدة (مستحسن 🌟)
                  </div>
                  <div style={{ fontSize: '11px', color: '#0284c7', marginTop: '1px' }}>
                    تفعيل الشاشات المشمولة في الباقة وإخفاء ما لا ينتمي إليها في حساب المالك والموظفين.
                  </div>
                </div>
              </label>
            </div>

          </div>

          {/* Footer */}
          <div className="dev-modal-footer" style={{ padding: '14px 20px', borderTop: '1px solid #e2e8f0', display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
            <button
              type="button"
              onClick={onClose}
              className="dev-btn-secondary"
            >
              إلغاء
            </button>
            <button
              type="submit"
              disabled={isSaving}
              className="dev-btn-primary"
              style={{ minWidth: '180px' }}
            >
              <Check size={16} />
              {isSaving ? 'جارِ حفظ الترقية...' : 'تأكيد وحفظ تغيير الباقة والمدة'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
