import React, { useState, useMemo } from 'react';
import {
  CreditCard, Search,
  MessageSquare, CheckCircle2, AlertTriangle, XCircle,
  Eye, Edit3, Layers, RefreshCw, Sparkles, Plus, Phone, QrCode
} from 'lucide-react';
import { API_BASE_URL } from '../../utils/apiClient';

export default function CompanySubscriptionsModule({
  companies = [],
  plans: _plans = [],
  fetchData,
  onOpenEditCompany,
  onOpenPlanModal,
  onOpenFleetModal,
  onGhostLogin,
  onToggleStatus,
  onOpenNewCompanyModal,
  devToken,
  showToast
}) {
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedPlanFilter, setSelectedPlanFilter] = useState('all');
  const [selectedStatusFilter, setSelectedStatusFilter] = useState('all');
  const [sendingWhatsappId, setSendingWhatsappId] = useState(null);

  const getToken = () => {
    return devToken ||
      localStorage.getItem('developer_token') ||
      localStorage.getItem('app_auth_token') ||
      '';
  };

  // إحصائيات ومؤشرات الاشتراكات الحية (Subscription KPIs)
  const stats = useMemo(() => {
    const total = companies.length;
    let active = 0;
    let expiringSoon = 0;
    let expired = 0;
    let lifetime = 0;

    companies.forEach(comp => {
      const isFreeLifetime = comp.plan_id === 'free' || !comp.subscription_end;
      if (isFreeLifetime) {
        lifetime++;
        active++;
      } else if (comp.status === 'suspended') {
        expired++;
      } else if (comp.days_left !== undefined && comp.days_left <= 0) {
        expired++;
      } else if (comp.days_left !== undefined && comp.days_left <= 7) {
        expiringSoon++;
        active++;
      } else {
        active++;
      }
    });

    return { total, active, expiringSoon, expired, lifetime };
  }, [companies]);

  // تصفية الشركات والاشتراكات
  const filteredCompanies = useMemo(() => {
    return companies.filter(comp => {
      // 1. البحث النصي
      const term = searchTerm.trim().toLowerCase();
      if (term) {
        const name = String(comp.company_name || '').toLowerCase();
        const code = String(comp.company_code || '').toLowerCase();
        const owner = String(comp.owner_username || '').toLowerCase();
        const ownerName = String(comp.owner_name || '').toLowerCase();
        const phone = String(comp.phone || '').toLowerCase();
        if (!name.includes(term) && !code.includes(term) && !owner.includes(term) && !ownerName.includes(term) && !phone.includes(term)) {
          return false;
        }
      }

      // 2. تصفية الباقة
      if (selectedPlanFilter !== 'all') {
        if (comp.plan_id !== selectedPlanFilter) return false;
      }

      // 3. تصفية الحالة
      if (selectedStatusFilter === 'active') {
        if (comp.status !== 'active') return false;
      } else if (selectedStatusFilter === 'expiring_soon') {
        const isFree = comp.plan_id === 'free' || !comp.subscription_end;
        if (isFree || comp.days_left === undefined || comp.days_left > 7 || comp.days_left <= 0) return false;
      } else if (selectedStatusFilter === 'expired') {
        const isFree = comp.plan_id === 'free' || !comp.subscription_end;
        if (isFree) return false;
        if (comp.status !== 'suspended' && (comp.days_left === undefined || comp.days_left > 0)) return false;
      } else if (selectedStatusFilter === 'lifetime') {
        const isFree = comp.plan_id === 'free' || !comp.subscription_end;
        if (!isFree) return false;
      }

      return true;
    });
  }, [companies, searchTerm, selectedPlanFilter, selectedStatusFilter]);

  // إرسال تنبيه واتساب مباشر للمدير العام للشركة
  const handleSendWhatsAppNotification = async (comp) => {
    if (!comp?.phone || comp.phone.trim().length < 8) {
      showToast?.('⚠️ لا يوجد رقم هاتف مسجل للمدير العام لهذه المؤسسة');
      return;
    }

    setSendingWhatsappId(comp.id);
    try {
      const res = await fetch(`${API_BASE_URL}/developer/companies/${comp.id}/send-subscription-whatsapp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${getToken()}`
        }
      });
      const data = await res.json();
      if (data.success) {
        showToast?.(data.message || `✅ تم إرسال إشعار الاشتراك عبر واتساب بنجاح لـ [${comp.company_name}]!`);
      } else {
        showToast?.(data.message || `❌ تعذر الإرسال: ${data.error || 'يرجى مراجعة خادم الواتساب'}`);
      }
    } catch (err) {
      showToast?.(`❌ فشل الاتصال بخادم الواتساب: ${err.message}`);
    } finally {
      setSendingWhatsappId(null);
    }
  };

  const getPlanMeta = (planId) => {
    switch (planId) {
      case 'enterprise':
        return { label: 'Enterprise (ERP)', color: '#9333ea', bg: '#faf5ff', border: '#e9d5ff' };
      case 'pro':
        return { label: 'Pro (احترافية)', color: '#d97706', bg: '#fffbeb', border: '#fde68a' };
      case 'starter':
        return { label: 'Starter (أساسية)', color: '#0284c7', bg: '#f0f9ff', border: '#bae6fd' };
      case 'free':
        return { label: 'Free (دائم مجاني)', color: '#10b981', bg: '#f0fdf4', border: '#bbf7d0' };
      default:
        return { label: planId || 'Custom', color: '#64748b', bg: '#f8fafc', border: '#e2e8f0' };
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '22px' }}>
      
      {/* 1. Header & Actions */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '14px' }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <h2 style={{ margin: 0, fontSize: '22px', fontWeight: 900, color: '#0f172a' }}>
              إدارة اشتراكات المؤسسات، فترات التجديد، وتنبيهات الواتساب
            </h2>
            <span style={{
              background: '#e0f2fe',
              color: '#0284c7',
              padding: '3px 10px',
              borderRadius: '12px',
              fontSize: '12px',
              fontWeight: 800
            }}>
              SaaS Subscriptions Hub
            </span>
          </div>
          <p style={{ margin: '4px 0 0', fontSize: '13px', color: '#64748b' }}>
            متابعة حية لدورة حياة الاشتراكات وتواريخ البدء والانتهاء، ترقية الباقات، وتوجيه إشعارات الواتساب التلقائية للمديرين
          </p>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          <button
            onClick={() => fetchData?.()}
            style={{
              background: '#f8fafc',
              border: '1px solid #cbd5e1',
              color: '#334155',
              padding: '9px 14px',
              borderRadius: '10px',
              fontSize: '13px',
              fontWeight: 800,
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: '6px'
            }}
          >
            <RefreshCw size={15} />
            <span>تحديث البيانات</span>
          </button>

          <button
            onClick={() => onOpenNewCompanyModal?.()}
            style={{
              background: '#0d9488',
              color: '#ffffff',
              border: 'none',
              padding: '9px 16px',
              borderRadius: '10px',
              fontSize: '13px',
              fontWeight: 800,
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
              boxShadow: '0 2px 8px rgba(13, 148, 136, 0.25)'
            }}
          >
            <Plus size={16} />
            <span>إضافة اشتراك جديد</span>
          </button>
        </div>
      </div>

      {/* 2. KPI Cards (مؤشرات الاشتراكات) */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: '14px' }}>
        
        {/* إجمالي الشركات المسجلة */}
        <div className="dev-card-light" style={{ padding: '16px', display: 'flex', alignItems: 'center', gap: '14px', borderLeft: '4px solid #0284c7' }}>
          <div style={{ width: '42px', height: '42px', borderRadius: '12px', background: '#f0f9ff', color: '#0284c7', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <CreditCard size={22} />
          </div>
          <div>
            <div style={{ fontSize: '12px', color: '#64748b', fontWeight: 700 }}>إجمالي المؤسسات</div>
            <div style={{ fontSize: '22px', fontWeight: 900, color: '#0f172a' }}>{stats.total}</div>
          </div>
        </div>

        {/* الاشتراكات النشطة */}
        <div className="dev-card-light" style={{ padding: '16px', display: 'flex', alignItems: 'center', gap: '14px', borderLeft: '4px solid #10b981' }}>
          <div style={{ width: '42px', height: '42px', borderRadius: '12px', background: '#ecfdf5', color: '#10b981', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <CheckCircle2 size={22} />
          </div>
          <div>
            <div style={{ fontSize: '12px', color: '#64748b', fontWeight: 700 }}>الاشتراكات النشطة</div>
            <div style={{ fontSize: '22px', fontWeight: 900, color: '#10b981' }}>{stats.active}</div>
          </div>
        </div>

        {/* قرب انتهاء الاشتراك */}
        <div className="dev-card-light" style={{ padding: '16px', display: 'flex', alignItems: 'center', gap: '14px', borderLeft: '4px solid #f59e0b' }}>
          <div style={{ width: '42px', height: '42px', borderRadius: '12px', background: '#fffbeb', color: '#f59e0b', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <AlertTriangle size={22} />
          </div>
          <div>
            <div style={{ fontSize: '12px', color: '#64748b', fontWeight: 700 }}>قرب الانتهاء (≤ 7 أيام)</div>
            <div style={{ fontSize: '22px', fontWeight: 900, color: '#d97706' }}>{stats.expiringSoon}</div>
          </div>
        </div>

        {/* الاشتراكات المنتهية / موقوفة */}
        <div className="dev-card-light" style={{ padding: '16px', display: 'flex', alignItems: 'center', gap: '14px', borderLeft: '4px solid #ef4444' }}>
          <div style={{ width: '42px', height: '42px', borderRadius: '12px', background: '#fef2f2', color: '#ef4444', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <XCircle size={22} />
          </div>
          <div>
            <div style={{ fontSize: '12px', color: '#64748b', fontWeight: 700 }}>منتهية / موقوفة</div>
            <div style={{ fontSize: '22px', fontWeight: 900, color: '#ef4444' }}>{stats.expired}</div>
          </div>
        </div>

        {/* دائم مجاني */}
        <div className="dev-card-light" style={{ padding: '16px', display: 'flex', alignItems: 'center', gap: '14px', borderLeft: '4px solid #8b5cf6' }}>
          <div style={{ width: '42px', height: '42px', borderRadius: '12px', background: '#f5f3ff', color: '#8b5cf6', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <Sparkles size={22} />
          </div>
          <div>
            <div style={{ fontSize: '12px', color: '#64748b', fontWeight: 700 }}>مجانية دائمة</div>
            <div style={{ fontSize: '22px', fontWeight: 900, color: '#8b5cf6' }}>{stats.lifetime}</div>
          </div>
        </div>

      </div>

      {/* 3. Search & Filter Bar */}
      <div className="dev-card-light" style={{ padding: '16px', display: 'flex', flexWrap: 'wrap', gap: '12px', alignItems: 'center', justifyContent: 'space-between' }}>
        
        {/* Search */}
        <div style={{ position: 'relative', minWidth: '280px', flex: 1 }}>
          <Search size={16} style={{ position: 'absolute', right: '12px', top: '12px', color: '#94a3b8' }} />
          <input
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="ابحث باسم الصيدلية، الكود، اسم المالك، أو رقم الهاتف..."
            className="dev-input-light"
            style={{ paddingRight: '36px', height: '40px', fontSize: '13px' }}
          />
        </div>

        {/* Plan Filter */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
          <span style={{ fontSize: '12.5px', color: '#64748b', fontWeight: 700 }}>الباقة:</span>
          <select
            value={selectedPlanFilter}
            onChange={(e) => setSelectedPlanFilter(e.target.value)}
            className="dev-select-light"
            style={{ height: '40px', padding: '0 12px', fontSize: '13px', minWidth: '140px' }}
          >
            <option value="all">كافة الباقات</option>
            <option value="pro">Pro Series</option>
            <option value="enterprise">Enterprise ERP</option>
            <option value="starter">Starter</option>
            <option value="free">Free Lifetime</option>
            <option value="custom">Custom</option>
          </select>
        </div>

        {/* Status Filter */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
          <span style={{ fontSize: '12.5px', color: '#64748b', fontWeight: 700 }}>الحالة:</span>
          <select
            value={selectedStatusFilter}
            onChange={(e) => setSelectedStatusFilter(e.target.value)}
            className="dev-select-light"
            style={{ height: '40px', padding: '0 12px', fontSize: '13px', minWidth: '150px' }}
          >
            <option value="all">كافة الحالات</option>
            <option value="active">الاشتراكات النشطة</option>
            <option value="expiring_soon">قرب الانتهاء (≤ 7 أيام)</option>
            <option value="expired">منتهية أو موقوفة</option>
            <option value="lifetime">دائم مجاني</option>
          </select>
        </div>

      </div>

      {/* 4. Subscriptions Lifecycle Table */}
      <div className="dev-card-light" style={{ padding: '0', overflow: 'hidden' }}>
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'right', fontSize: '13px' }}>
            <thead>
              <tr style={{ background: '#f8fafc', borderBottom: '1px solid #e2e8f0', color: '#475569', fontWeight: 800 }}>
                <th style={{ padding: '14px 16px' }}>الصيدلية / الشركة</th>
                <th style={{ padding: '14px 16px' }}>المالك والمدير العام</th>
                <th style={{ padding: '14px 16px' }}>الباقة المعتمدة</th>
                <th style={{ padding: '14px 16px' }}>تاريخ البدء</th>
                <th style={{ padding: '14px 16px' }}>تاريخ الانتهاء</th>
                <th style={{ padding: '14px 16px' }}>المدة والمتبقي</th>
                <th style={{ padding: '14px 16px' }}>حالة الاشتراك</th>
                <th style={{ padding: '14px 16px', textAlign: 'center' }}>إجراءات دورة الاشتراك</th>
              </tr>
            </thead>
            <tbody>
              {filteredCompanies.length === 0 ? (
                <tr>
                  <td colSpan="8" style={{ padding: '36px', textAlign: 'center', color: '#94a3b8', fontSize: '14px' }}>
                    لم يتم العثور على أي اشتراكات تطابق معايير البحث والتصفية المحددة
                  </td>
                </tr>
              ) : (
                filteredCompanies.map(comp => {
                  const isLifetime = comp.plan_id === 'free' || !comp.subscription_end;
                  const planMeta = getPlanMeta(comp.plan_id);
                  const isExpiring = !isLifetime && comp.days_left !== undefined && comp.days_left <= 7 && comp.days_left > 0;
                  const isExpired = !isLifetime && (comp.status === 'suspended' || (comp.days_left !== undefined && comp.days_left <= 0));

                  const startDateStr = comp.subscription_start ? new Date(comp.subscription_start).toLocaleDateString('ar-EG') : '—';
                  const endDateStr = isLifetime ? 'دائم مفتوح ♾️' : (comp.subscription_end ? new Date(comp.subscription_end).toLocaleDateString('ar-EG') : '—');

                  // هاتف المدير العام
                  const phoneList = String(comp.phone || '').split(/[,;|\n]+/).map(p => p.trim()).filter(Boolean);

                  return (
                    <tr key={comp.id} style={{ borderBottom: '1px solid #f1f5f9', transition: 'background 0.15s ease' }}>
                      
                      {/* Company Info */}
                      <td style={{ padding: '14px 16px' }}>
                        <div style={{ fontWeight: 900, color: '#0f172a', fontSize: '14px' }}>
                          {comp.company_name}
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginTop: '2px' }}>
                          <span style={{ fontSize: '11px', fontFamily: 'monospace', fontWeight: 800, color: '#0284c7', background: '#f0f9ff', padding: '1px 6px', borderRadius: '4px' }}>
                            {comp.company_code}
                          </span>
                          <span style={{ fontSize: '11px', color: '#94a3b8' }}>
                            {comp.subdomain ? `${comp.subdomain}.domain` : comp.storage_key}
                          </span>
                        </div>
                      </td>

                      {/* Owner & Phone */}
                      <td style={{ padding: '14px 16px' }}>
                        <div style={{ fontWeight: 800, color: '#334155' }}>
                          {comp.owner_name || comp.owner_username}
                        </div>
                        {phoneList.length > 0 ? (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: '2px', marginTop: '2px' }}>
                            {phoneList.map((p, idx) => (
                              <a
                                key={idx}
                                href={`https://wa.me/${p.replace(/\D/g, '').replace(/^0/, '20')}`}
                                target="_blank"
                                rel="noreferrer"
                                style={{ fontSize: '11.5px', color: '#16a34a', textDecoration: 'none', display: 'flex', alignItems: 'center', gap: '4px', fontWeight: 700 }}
                                title="فتح محادثة واتساب مباشرة"
                              >
                                <Phone size={11} />
                                <span>{p}</span>
                              </a>
                            ))}
                          </div>
                        ) : (
                          <span style={{ fontSize: '11px', color: '#94a3b8' }}>لا يوجد رقم</span>
                        )}
                      </td>

                      {/* Plan Badge */}
                      <td style={{ padding: '14px 16px' }}>
                        <span style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '5px',
                          background: planMeta.bg,
                          color: planMeta.color,
                          border: `1px solid ${planMeta.border}`,
                          padding: '3px 10px',
                          borderRadius: '8px',
                          fontSize: '12px',
                          fontWeight: 800
                        }}>
                          <Layers size={13} />
                          <span>{planMeta.label}</span>
                        </span>
                      </td>

                      {/* Start Date */}
                      <td style={{ padding: '14px 16px', color: '#475569', fontSize: '12.5px', fontWeight: 700 }}>
                        {startDateStr}
                      </td>

                      {/* End Date */}
                      <td style={{ padding: '14px 16px', color: isExpired ? '#ef4444' : (isExpiring ? '#d97706' : '#0f172a'), fontSize: '12.5px', fontWeight: 800 }}>
                        {endDateStr}
                      </td>

                      {/* Duration & Days Left */}
                      <td style={{ padding: '14px 16px' }}>
                        {isLifetime ? (
                          <span style={{ color: '#8b5cf6', fontWeight: 900, fontSize: '12px', background: '#f5f3ff', padding: '2px 8px', borderRadius: '6px' }}>
                            غير محدود ♾️
                          </span>
                        ) : (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                            <div style={{ fontSize: '12px', fontWeight: 800, color: isExpired ? '#ef4444' : (isExpiring ? '#d97706' : '#0284c7') }}>
                              {comp.days_left !== undefined ? (comp.days_left > 0 ? `${comp.days_left} يوم متبقي` : `منتهي (${Math.abs(comp.days_left)} يوم)`) : '—'}
                            </div>

                            {/* Progress Bar */}
                            <div style={{ width: '90px', height: '5px', background: '#e2e8f0', borderRadius: '3px', overflow: 'hidden' }}>
                              <div
                                style={{
                                  width: `${Math.min(100, Math.max(5, (comp.days_left || 0) * 100 / 365))}%`,
                                  height: '100%',
                                  background: isExpired ? '#ef4444' : (isExpiring ? '#f59e0b' : '#10b981')
                                }}
                              />
                            </div>
                          </div>
                        )}
                      </td>

                      {/* Status */}
                      <td style={{ padding: '14px 16px' }}>
                        <span style={{
                          padding: '3px 8px',
                          borderRadius: '8px',
                          fontSize: '11.5px',
                          fontWeight: 800,
                          background: isExpired ? '#fef2f2' : (isExpiring ? '#fffbeb' : '#ecfdf5'),
                          color: isExpired ? '#ef4444' : (isExpiring ? '#d97706' : '#10b981'),
                          border: `1px solid ${isExpired ? '#fecaca' : (isExpiring ? '#fde68a' : '#a7f3d0')}`
                        }}>
                          {isExpired ? 'منتهي / موقوف' : (isExpiring ? 'قرب الانتهاء ⚠️' : 'نشط')}
                        </span>
                      </td>

                      {/* Actions */}
                      <td style={{ padding: '14px 16px', textAlign: 'center' }}>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px' }}>
                          
                          {/* تغيير الباقة والمدة */}
                          <button
                            onClick={() => onOpenPlanModal?.(comp)}
                            style={{
                              background: '#f5f3ff',
                              border: '1px solid #ddd6fe',
                              color: '#7c3aed',
                              padding: '6px 10px',
                              borderRadius: '8px',
                              fontSize: '11.5px',
                              fontWeight: 800,
                              cursor: 'pointer',
                              display: 'flex',
                              alignItems: 'center',
                              gap: '4px'
                            }}
                            title="تغيير باقة ونوع الاشتراك وعدد الأشهر"
                          >
                            <Layers size={13} />
                            <span>الباقة والمدة</span>
                          </button>

                          {/* إعطاء المؤسسة QR / IP الأندرويد */}
                          <button
                            onClick={() => onOpenFleetModal?.(comp)}
                            style={{
                              background: '#eff6ff',
                              border: '1px solid #bfdbfe',
                              color: '#1d4ed8',
                              padding: '6px 10px',
                              borderRadius: '8px',
                              fontSize: '11.5px',
                              fontWeight: 800,
                              cursor: 'pointer',
                              display: 'flex',
                              alignItems: 'center',
                              gap: '4px'
                            }}
                            title="إعطاء المؤسسة رمز QR والـ IP والربط بتطبيق الأندرويد"
                          >
                            <QrCode size={13} />
                            <span>QR / IP الأندرويد</span>
                          </button>

                          {/* إرسال إشعار واتساب للمدير العام */}
                          <button
                            onClick={() => handleSendWhatsAppNotification(comp)}
                            disabled={sendingWhatsappId === comp.id}
                            style={{
                              background: '#f0fdf4',
                              border: '1px solid #bbf7d0',
                              color: '#16a34a',
                              padding: '6px 10px',
                              borderRadius: '8px',
                              fontSize: '11.5px',
                              fontWeight: 800,
                              cursor: 'pointer',
                              display: 'flex',
                              alignItems: 'center',
                              gap: '4px'
                            }}
                            title="إرسال تفاصيل الاشتراك عبر واتساب لكافة أرقام المدير العام"
                          >
                            <MessageSquare size={13} />
                            <span>{sendingWhatsappId === comp.id ? 'إرسال...' : 'واتساب'}</span>
                          </button>

                          {/* وضع الشبح */}
                          <button
                            onClick={() => onGhostLogin?.(comp)}
                            style={{
                              background: '#fffbeb',
                              border: '1px solid #fde68a',
                              color: '#b45309',
                              padding: '6px 8px',
                              borderRadius: '8px',
                              fontSize: '11.5px',
                              fontWeight: 800,
                              cursor: 'pointer',
                              display: 'flex',
                              alignItems: 'center',
                              gap: '3px'
                            }}
                            title="دخول فوري بحساب مالك المؤسسة"
                          >
                            <Eye size={13} />
                          </button>

                          {/* تعديل الشركة */}
                          <button
                            onClick={() => onOpenEditCompany?.(comp)}
                            style={{
                              background: '#f8fafc',
                              border: '1px solid #cbd5e1',
                              color: '#475569',
                              padding: '6px 8px',
                              borderRadius: '8px',
                              fontSize: '11.5px',
                              fontWeight: 800,
                              cursor: 'pointer',
                              display: 'flex',
                              alignItems: 'center',
                              gap: '3px'
                            }}
                            title="تعديل بيانات الشركة الكاملة"
                          >
                            <Edit3 size={13} />
                          </button>

                        </div>
                      </td>

                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

    </div>
  );
}
