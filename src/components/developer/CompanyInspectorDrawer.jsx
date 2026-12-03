import React from 'react';
import { X, Building2, Eye, RefreshCw, ShieldAlert, MessageSquare, Layers, Calendar } from 'lucide-react';

/**
 * CompanyInspectorDrawer
 * درج المعاينة السريعة للمؤسسة: يجمع بيانات الباقة، الانتهاء، الموديولات، وإجراءات التحكم المباشرة
 */
export default function CompanyInspectorDrawer({
  company,
  onClose,
  onGhostLogin,
  onRenew,
  onChangePlan,
  onToggleSuspend,
  onOpenAndroidFleet,
  onSendWhatsApp
}) {
  if (!company) return null;

  const isSuspended = company.status === 'suspended' || company.status === 'expired';
  const modules = Array.isArray(company.enabled_modules) ? company.enabled_modules : [];

  return (
    <div
      className="dev-modal-overlay"
      style={{ justifyContent: 'flex-end', padding: 0 }}
      role="dialog"
      aria-modal="true"
      aria-label={`تفاصيل مؤسسة ${company.company_name || company.name}`}
      onClick={(e) => { if (e.target === e.currentTarget) onClose?.(); }}
    >
      <div
        style={{
          width: 'min(430px, 94vw)',
          height: '100%',
          background: '#ffffff',
          borderRight: '1px solid #cbd5e1',
          boxShadow: '12px 0 32px rgba(15, 23, 42, 0.14)',
          display: 'flex',
          flexDirection: 'column',
          direction: 'rtl',
          color: '#0f172a'
        }}
      >
        <div style={{ padding: '18px 20px', borderBottom: '1px solid #e2e8f0', background: '#f8fafc', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <div style={{ width: '38px', height: '38px', borderRadius: '10px', background: '#ecfdf5', border: '1px solid #a7f3d0', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#047857' }}>
              <Building2 size={19} />
            </div>
            <div>
              <h3 style={{ margin: 0, fontSize: '15.5px', fontWeight: 900, color: '#0f172a' }}>
                {company.company_name || company.name}
              </h3>
              <div style={{ fontSize: '12px', color: '#475569', fontWeight: 700 }}>
                كود: {company.company_code} · مفتاح: {company.storage_key || '—'}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="إغلاق المعاينة"
            style={{ background: '#ffffff', border: '1px solid #cbd5e1', borderRadius: '8px', padding: '6px', cursor: 'pointer', color: '#334155', display: 'flex' }}
          >
            <X size={18} />
          </button>
        </div>

        <div style={{ padding: '18px 20px', overflowY: 'auto', flex: 1, display: 'flex', flexDirection: 'column', gap: '16px' }}>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
            <div style={{ padding: '12px', borderRadius: '12px', background: '#f8fafc', border: '1px solid #e2e8f0' }}>
              <div style={{ fontSize: '11.5px', color: '#475569', fontWeight: 700 }}>الحالة الحالية</div>
              <div style={{ fontSize: '14px', fontWeight: 900, marginTop: '4px', color: isSuspended ? '#991b1b' : '#047857' }}>
                {isSuspended ? `موقوفة (${company.status})` : 'نشطة وتعمل'}
              </div>
            </div>
            <div style={{ padding: '12px', borderRadius: '12px', background: '#f8fafc', border: '1px solid #e2e8f0' }}>
              <div style={{ fontSize: '11.5px', color: '#475569', fontWeight: 700 }}>الباقة</div>
              <div style={{ fontSize: '14px', fontWeight: 900, marginTop: '4px', color: '#1d4ed8' }}>
                {company.plan_name || company.plan_id || 'pro'}
              </div>
            </div>
            <div style={{ padding: '12px', borderRadius: '12px', background: '#f8fafc', border: '1px solid #e2e8f0' }}>
              <div style={{ fontSize: '11.5px', color: '#475569', fontWeight: 700 }}>انتهاء الاشتراك</div>
              <div style={{ fontSize: '13px', fontWeight: 800, marginTop: '4px', color: '#0f172a', display: 'flex', alignItems: 'center', gap: '4px' }}>
                <Calendar size={13} color="#475569" />
                <span>{company.subscription_end ? new Date(company.subscription_end).toLocaleDateString('ar-EG') : 'دائم'}</span>
              </div>
            </div>
            <div style={{ padding: '12px', borderRadius: '12px', background: '#f8fafc', border: '1px solid #e2e8f0' }}>
              <div style={{ fontSize: '11.5px', color: '#475569', fontWeight: 700 }}>هاتف التواصل</div>
              <div style={{ fontSize: '13px', fontWeight: 800, marginTop: '4px', color: '#0f172a', direction: 'ltr', textAlign: 'right' }}>
                {company.phone || '—'}
              </div>
            </div>
          </div>

          <div style={{ padding: '14px', borderRadius: '12px', background: '#f8fafc', border: '1px solid #e2e8f0' }}>
            <div style={{ fontSize: '12.5px', fontWeight: 800, color: '#0f172a', marginBottom: '8px', display: 'flex', alignItems: 'center', gap: '6px' }}>
              <Layers size={14} color="#0369a1" />
              <span>الشاشات المفعلة ({modules.length})</span>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
              {modules.length === 0 ? (
                <span style={{ fontSize: '12px', color: '#475569' }}>لا توجد موديولات مسجلة</span>
              ) : (
                modules.map((mod) => (
                  <span key={mod} style={{ fontSize: '11px', fontWeight: 800, padding: '3px 9px', borderRadius: '999px', background: '#eff6ff', border: '1px solid #bfdbfe', color: '#1e3a8a' }}>
                    {mod}
                  </span>
                ))
              )}
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            <button type="button" onClick={() => onGhostLogin?.(company)} className="dev-btn-primary" style={{ justifyContent: 'center' }}>
              <Eye size={16} />
              <span>دخول الشبح كمالك المؤسسة (Ghost Mode)</span>
            </button>
            <button type="button" onClick={() => onRenew?.(company)} className="dev-btn-cyber" style={{ justifyContent: 'center' }}>
              <RefreshCw size={16} />
              <span>تجديد الاشتراك وإصدار فاتورة</span>
            </button>
            <button type="button" onClick={() => onChangePlan?.(company)} className="dev-btn-secondary" style={{ justifyContent: 'center' }}>
              <span>تعديل الباقة والموديولات</span>
            </button>
            <button type="button" onClick={() => onSendWhatsApp?.(company)} className="dev-btn-secondary" style={{ justifyContent: 'center' }}>
              <MessageSquare size={15} />
              <span>إرسال تذكير واتساب للمؤسسة</span>
            </button>
            <button type="button" onClick={() => onOpenAndroidFleet?.(company)} className="dev-btn-secondary" style={{ justifyContent: 'center' }}>
              <span>إدارة أسطول الجوال والدومين الفرعي</span>
            </button>
            <button
              type="button"
              onClick={() => onToggleSuspend?.(company)}
              style={{
                background: isSuspended ? '#ecfdf5' : '#fef2f2',
                border: `1px solid ${isSuspended ? '#a7f3d0' : '#fecaca'}`,
                color: isSuspended ? '#065f46' : '#991b1b',
                padding: '10px 14px',
                borderRadius: '10px',
                fontWeight: 800,
                fontSize: '13px',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '6px'
              }}
            >
              <ShieldAlert size={15} />
              <span>{isSuspended ? 'إعادة تفعيل المؤسسة' : 'تعليق / إيقاف المؤسسة'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
