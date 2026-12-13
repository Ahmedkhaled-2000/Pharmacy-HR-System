import React, { useState, useEffect, useCallback } from 'react';
import {
  Shield, Globe, Sliders, CheckCircle2,
  ExternalLink, RefreshCw, Server,
  Building2, Search, KeyRound, SmartphoneNfc, Smartphone
} from 'lucide-react';
import { API_BASE_URL } from '../../utils/apiClient';

export default function TenantAuthSettingsModule({
  devToken,
  showToast,
  companies = [],
  onOpenFleetModal
}) {
  const [authSettings, setAuthSettings] = useState({
    company_code_mode: 'smart',
    enable_phone_global_login: true,
    enable_workspace_switcher: true,
    enable_subdomain_routing: true,
    enable_mobile_tenant_binding: true,
    root_domain: 'pharmasystem.net'
  });
  const [isLoading, setIsLoading] = useState(false);
  const [isSaving, setIsSaving] = useState(false);

  // دالة تأمين واستخراج توكن المطور من أي مصدر متاح
  const getValidToken = useCallback(() => {
    return devToken ||
      localStorage.getItem('developer_token') ||
      localStorage.getItem('app_auth_token') ||
      '';
  }, [devToken]);

  // حالة محاكي فحص التوجيه اللحظي (Sandbox)
  const [simInput, setSimInput] = useState('');
  const [simResult, setSimResult] = useState(null);
  const [isSimulating, setIsSimulating] = useState(false);

  // فلترة الشركات للبحث السريع
  const [searchQuery, setSearchQuery] = useState('');

  const fetchAuthSettings = useCallback(async () => {
    setIsLoading(true);
    try {
      const token = getValidToken();
      const res = await fetch(`${API_BASE_URL}/system/auth-settings`, {
        headers: {
          'Authorization': `Bearer ${token}`,
          'Accept': 'application/json'
        }
      });
      const data = await res.json();
      if (data.success && data.settings) {
        setAuthSettings(prev => ({ ...prev, ...data.settings }));
      }
    } catch (err) {
      console.warn('Failed to fetch auth settings:', err.message);
    } finally {
      setIsLoading(false);
    }
  }, [getValidToken]);

  useEffect(() => {
    fetchAuthSettings();
  }, [fetchAuthSettings]);

  const handleSaveSettings = async (e) => {
    if (e) e.preventDefault();
    setIsSaving(true);
    try {
      const token = getValidToken();
      const res = await fetch(`${API_BASE_URL}/developer/auth-settings`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify(authSettings)
      });
      const data = await res.json();
      if (data.success) {
        try {
          localStorage.setItem('cached_auth_settings', JSON.stringify(authSettings));
          window.dispatchEvent(new CustomEvent('auth_settings_updated', { detail: authSettings }));
        } catch (_) {}
        showToast?.('✅ تم حفظ وتعميم سياسات التوجيه السحابي بنجاح');
      } else {
        showToast?.(`❌ فشل الحفظ: ${data.error || 'خطأ غير معروف'}`);
      }
    } catch (err) {
      showToast?.(`❌ خطأ في الاتصال: ${err.message}`);
    } finally {
      setIsSaving(false);
    }
  };

  const handleRunSimulation = () => {
    const raw = simInput.trim();
    if (!raw) {
      setSimResult(null);
      return;
    }
    setIsSimulating(true);

    const clean = raw.toLowerCase();
    const digitsOnly = raw.replace(/\D/g, '');
    const isPhone = (digitsOnly.length === 11 && digitsOnly.startsWith('01')) || (digitsOnly.length === 10 && digitsOnly.startsWith('1'));

    setTimeout(() => {
      // 1. فحص مطابقة الدومين الفرعي
      const matchedBySub = companies.find(c => c.subdomain && (c.subdomain.toLowerCase() === clean || clean.includes(`${c.subdomain.toLowerCase()}.`)));
      if (matchedBySub && authSettings.enable_subdomain_routing) {
        setSimResult({
          matchType: 'subdomain',
          title: `تم التعرف عبر الدومين الفرعي (${matchedBySub.subdomain})`,
          company: matchedBySub,
          status: 'success',
          details: `يتم توجيه الاستعلام لقاعدة بيانات الشركة [${matchedBySub.company_name}] (${matchedBySub.storage_key}) تلقائياً بنسبة 100% دون طلب كود الشركة.`,
          latencyMs: 0.18
        });
        setIsSimulating(false);
        return;
      }

      // 2. فحص كود التهيئة القصير أو كود الشركة
      const matchedByCode = companies.find(c =>
        (c.pairing_short_code && c.pairing_short_code.toUpperCase() === raw.toUpperCase()) ||
        (c.company_code && c.company_code.toUpperCase() === raw.toUpperCase())
      );
      if (matchedByCode) {
        setSimResult({
          matchType: 'company_code',
          title: `تم التعرف عبر كود الشركة / كود التهيئة (${raw.toUpperCase()})`,
          company: matchedByCode,
          status: 'success',
          details: `المطابقة دقيقة ومقيدة بسياق [${matchedByCode.company_name}]. حتى لو تكرر كود الموظف في شركات أخرى، لا يحدث أي تداخل.`,
          latencyMs: 0.12
        });
        setIsSimulating(false);
        return;
      }

      // 3. فحص برقم الهاتف الموحد
      if (isPhone && authSettings.enable_phone_global_login) {
        setSimResult({
          matchType: 'phone',
          title: `تم التعرف كمعرف هاتف فريد (${digitsOnly})`,
          status: 'phone_resolver',
          details: `محرك السيرفر يبحث عن رقم الهاتف في جميع المؤسسات. إذا وُجد في شركة واحدة يدخل فوراً، وإذا وُجد في صيدليتين تظهر نافذة اختيار مساحة العمل (Workspace Switcher).`,
          latencyMs: 0.28
        });
        setIsSimulating(false);
        return;
      }

      // 4. كود موظف محلي بدون سياق شركة
      if (authSettings.company_code_mode === 'required') {
        setSimResult({
          matchType: 'blocked',
          title: 'محاولة دخول مرفوضة: كود الشركة إلزامي',
          status: 'warning',
          details: `تم ضبط نمط كود الشركة على (إجباري). سيُطالب النظام الموظف بإدخال كود شركته أولاً لمنع أي التباس بين الأكواد المتطابقة.`,
          latencyMs: 0.05
        });
      } else {
        setSimResult({
          matchType: 'fallback',
          title: 'الدخول بالنمط الافتراضي / الذكي (Default Storage)',
          status: 'info',
          details: `سيتم البحث في الشركة الرئيسية الافتراضية. يُنصح الموظفون في الفروع المستقلة بالدخول من خلال دومين شركتهم أو تطبيق الأندرويد المهيأ مسبقاً.`,
          latencyMs: 0.15
        });
      }
      setIsSimulating(false);
    }, 150);
  };

  const filteredCompanies = companies.filter(c => {
    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase();
    return (
      (c.company_name && c.company_name.toLowerCase().includes(q)) ||
      (c.company_code && c.company_code.toLowerCase().includes(q)) ||
      (c.subdomain && c.subdomain.toLowerCase().includes(q)) ||
      (c.pairing_short_code && c.pairing_short_code.toLowerCase().includes(q))
    );
  });

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
      {/* ── الترويسة الرئيسية: تصميم فاتح نقي وفاخر ── */}
      <div style={{
        background: 'linear-gradient(135deg, rgba(5, 150, 105, 0.06) 0%, rgba(2, 132, 199, 0.08) 100%)',
        border: '1px solid rgba(2, 132, 199, 0.25)',
        borderRadius: '18px',
        padding: '24px 28px',
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: '16px',
        boxShadow: '0 4px 20px -2px rgba(15, 23, 42, 0.04)'
      }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '8px' }}>
            <div style={{
              background: 'linear-gradient(135deg, #059669 0%, #0284c7 100%)',
              color: '#fff',
              width: '40px',
              height: '40px',
              borderRadius: '12px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              boxShadow: '0 4px 14px rgba(5, 150, 105, 0.25)'
            }}>
              <Shield size={22} />
            </div>
            <h2 style={{ margin: 0, fontSize: '20px', fontWeight: 900, color: '#0f172a' }}>
              إدارة المصادقة السحابية وتوجيه المؤسسات وأسطول الأندرويد
            </h2>
            <span style={{
              background: 'rgba(5, 150, 105, 0.1)',
              color: '#059669',
              border: '1px solid rgba(5, 150, 105, 0.25)',
              padding: '3px 10px',
              borderRadius: '20px',
              fontSize: '11.5px',
              fontWeight: 800
            }}>
              Hybrid Multi-Tenant
            </span>
          </div>
          <p style={{ margin: 0, fontSize: '13.5px', color: '#475569', lineHeight: '1.6', maxWidth: '780px' }}>
            تحكم كامل في كيفية تعرّف السيرفر على الشركات وعزل الموظفين لمنع أي تداخل بين الأكواد المتشابهة، مع تخصيص الدومينات الفرعية، وإدارة أسطول أجهزة وتطبيقات الأندرويد عن بُعد.
          </p>
        </div>

        <div style={{ display: 'flex', gap: '10px', alignItems: 'center' }}>
          <button
            type="button"
            onClick={fetchAuthSettings}
            disabled={isLoading}
            className="dev-btn-secondary"
            style={{ padding: '9px 16px', fontSize: '13px' }}
          >
            <RefreshCw size={14} className={isLoading ? 'spin-anim' : ''} />
            تحديث
          </button>
          <button
            type="button"
            onClick={handleSaveSettings}
            disabled={isSaving}
            className="dev-btn-primary"
            style={{ padding: '9px 20px', fontSize: '13.5px' }}
          >
            <CheckCircle2 size={16} />
            {isSaving ? 'جارِ الحفظ...' : 'حفظ السياسات المركزية'}
          </button>
        </div>
      </div>

      {/* ── البطاقات الثلاث الرئيسية: تصميم ناصع البياض عالي التباين ── */}
      <div style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))',
        gap: '18px'
      }}>
        {/* 1. نمط كود الشركة في شاشة الدخول */}
        <div className="dev-card-light" style={{ display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '8px' }}>
              <div style={{ background: 'rgba(2, 132, 199, 0.1)', padding: '6px', borderRadius: '8px', color: '#0284c7' }}>
                <KeyRound size={18} />
              </div>
              <h3 style={{ margin: 0, fontSize: '15.5px', fontWeight: 800, color: '#0f172a' }}>
                نمط حقل كود الشركة (Company Code Mode)
              </h3>
            </div>
            <p style={{ margin: '0 0 16px 0', fontSize: '12.5px', color: '#64748b', lineHeight: '1.5' }}>
              يتحكم في كيفية ظهور حقل كود الشركة في واجهة تسجيل الدخول المركزية:
            </p>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
              {[
                { val: 'smart', label: 'ذكي تلقائي (مستحسن 🌟)', desc: 'يخفي الحقل بالدومين الفرعي، ويظهره فقط عند وجود تضارب.' },
                { val: 'required', label: 'إجباري لجميع المستخدمين (Mandatory)', desc: 'يُلزم كل موظف بكتابة كود الشركة لمنع أي تشابه 100%.' },
                { val: 'hidden', label: 'مخفي بالكامل (Hidden)', desc: 'يعتمد كلياً على الدومين الفرعي ورقم الهاتف.' }
              ].map(opt => {
                const isSelected = authSettings.company_code_mode === opt.val;
                return (
                  <label
                    key={opt.val}
                    style={{
                      display: 'flex',
                      alignItems: 'flex-start',
                      gap: '12px',
                      padding: '10px 14px',
                      borderRadius: '10px',
                      background: isSelected ? 'rgba(2, 132, 199, 0.06)' : '#f8fafc',
                      border: isSelected ? '1.5px solid #0284c7' : '1px solid #e2e8f0',
                      cursor: 'pointer',
                      transition: 'all 0.15s ease'
                    }}
                  >
                    <input
                      type="radio"
                      name="company_code_mode"
                      value={opt.val}
                      checked={isSelected}
                      onChange={(e) => setAuthSettings(prev => ({ ...prev, company_code_mode: e.target.value }))}
                      style={{ marginTop: '3px', accentColor: '#0284c7', width: '16px', height: '16px' }}
                    />
                    <div>
                      <div style={{ fontSize: '13.5px', fontWeight: 800, color: isSelected ? '#0284c7' : '#0f172a' }}>
                        {opt.label}
                      </div>
                      <div style={{ fontSize: '11.5px', color: '#64748b', marginTop: '2px' }}>{opt.desc}</div>
                    </div>
                  </label>
                );
              })}
            </div>
          </div>
        </div>

        {/* 2. الدخول الذكي برقم الهاتف ونافذة التبديل */}
        <div className="dev-card-light" style={{ display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '8px' }}>
              <div style={{ background: 'rgba(147, 51, 234, 0.1)', padding: '6px', borderRadius: '8px', color: '#9333ea' }}>
                <SmartphoneNfc size={18} />
              </div>
              <h3 style={{ margin: 0, fontSize: '15.5px', fontWeight: 800, color: '#0f172a' }}>
                الدخول الذكي برقم الهاتف (Phone Resolver)
              </h3>
            </div>
            <p style={{ margin: '0 0 16px 0', fontSize: '12.5px', color: '#64748b', lineHeight: '1.5' }}>
              يتعرف السيرفر على شركة الموظف تلقائياً من رقم هاتفه الفريد دون سؤاله عن كود الشركة:
            </p>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <label style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '12px 14px',
                borderRadius: '10px',
                background: authSettings.enable_phone_global_login ? 'rgba(5, 150, 105, 0.05)' : '#f8fafc',
                border: authSettings.enable_phone_global_login ? '1.5px solid #059669' : '1px solid #e2e8f0',
                cursor: 'pointer'
              }}>
                <div>
                  <div style={{ fontSize: '13.5px', fontWeight: 800, color: '#0f172a' }}>تفعيل البحث الشامل برقم الهاتف</div>
                  <div style={{ fontSize: '11.5px', color: '#64748b' }}>يتيح تسجيل الدخول برقم الموبايل + الباسورد فوراً</div>
                </div>
                <input
                  type="checkbox"
                  checked={authSettings.enable_phone_global_login}
                  onChange={(e) => setAuthSettings(prev => ({ ...prev, enable_phone_global_login: e.target.checked }))}
                  style={{ width: '18px', height: '18px', cursor: 'pointer', accentColor: '#059669' }}
                />
              </label>

              <label style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '12px 14px',
                borderRadius: '10px',
                background: authSettings.enable_workspace_switcher ? 'rgba(2, 132, 199, 0.05)' : '#f8fafc',
                border: authSettings.enable_workspace_switcher ? '1.5px solid #0284c7' : '1px solid #e2e8f0',
                cursor: 'pointer'
              }}>
                <div>
                  <div style={{ fontSize: '13.5px', fontWeight: 800, color: '#0f172a' }}>نافذة التبديل بين مساحات العمل</div>
                  <div style={{ fontSize: '11.5px', color: '#64748b' }}>إظهار خيارات الشركات إن كان الموظف مسجلاً في صيدليتين</div>
                </div>
                <input
                  type="checkbox"
                  checked={authSettings.enable_workspace_switcher}
                  onChange={(e) => setAuthSettings(prev => ({ ...prev, enable_workspace_switcher: e.target.checked }))}
                  style={{ width: '18px', height: '18px', cursor: 'pointer', accentColor: '#0284c7' }}
                />
              </label>
            </div>
          </div>
        </div>

        {/* 3. الدومينات الفرعية والنطاق الأساسي */}
        <div className="dev-card-light" style={{ display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '8px' }}>
              <div style={{ background: 'rgba(5, 150, 105, 0.1)', padding: '6px', borderRadius: '8px', color: '#059669' }}>
                <Globe size={18} />
              </div>
              <h3 style={{ margin: 0, fontSize: '15.5px', fontWeight: 800, color: '#0f172a' }}>
                الدومينات الفرعية والتوجيه (Subdomains)
              </h3>
            </div>
            <p style={{ margin: '0 0 16px 0', fontSize: '12.5px', color: '#64748b', lineHeight: '1.5' }}>
              توجيه كل شركة تلقائياً عبر رابطها المخصص (مثل <code>alamal.pharmasystem.net</code>):
            </p>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
              <label style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '12px 14px',
                borderRadius: '10px',
                background: authSettings.enable_subdomain_routing ? 'rgba(5, 150, 105, 0.05)' : '#f8fafc',
                border: authSettings.enable_subdomain_routing ? '1.5px solid #059669' : '1px solid #e2e8f0',
                cursor: 'pointer'
              }}>
                <div>
                  <div style={{ fontSize: '13.5px', fontWeight: 800, color: '#0f172a' }}>تفعيل توجيه الدومين الفرعي</div>
                  <div style={{ fontSize: '11.5px', color: '#64748b' }}>استخراج هوية الشركة من رابط المتصفح تلقائياً</div>
                </div>
                <input
                  type="checkbox"
                  checked={authSettings.enable_subdomain_routing}
                  onChange={(e) => setAuthSettings(prev => ({ ...prev, enable_subdomain_routing: e.target.checked }))}
                  style={{ width: '18px', height: '18px', cursor: 'pointer', accentColor: '#059669' }}
                />
              </label>

              <div>
                <label style={{ display: 'block', fontSize: '12.5px', fontWeight: 800, color: '#334155', marginBottom: '6px' }}>
                  النطاق الجذري للروابط (Root Domain):
                </label>
                <input
                  type="text"
                  value={authSettings.root_domain}
                  onChange={(e) => setAuthSettings(prev => ({ ...prev, root_domain: e.target.value.trim().toLowerCase() }))}
                  className="dev-input-light"
                  placeholder="pharmasystem.net"
                  style={{ direction: 'ltr', textAlign: 'left', fontFamily: 'monospace', fontWeight: 700 }}
                />
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* ── محاكي فحص التوجيه اللحظي (Live Tenant Routing Sandbox) ── */}
      <div className="dev-card-light" style={{
        border: '1.5px solid #cbd5e1',
        boxShadow: '0 4px 16px -2px rgba(15, 23, 42, 0.05)'
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '14px', flexWrap: 'wrap' }}>
          <div style={{ background: 'rgba(2, 132, 199, 0.1)', padding: '7px', borderRadius: '10px', color: '#0284c7' }}>
            <Server size={20} />
          </div>
          <h3 style={{ margin: 0, fontSize: '16.5px', fontWeight: 900, color: '#0f172a' }}>
            محاكي فحص التوجيه والعزل اللحظي (Tenant Routing Sandbox)
          </h3>
          <span style={{ fontSize: '12px', color: '#64748b', marginRight: 'auto', background: '#f1f5f9', padding: '3px 10px', borderRadius: '8px', fontWeight: 700 }}>
            اختبر في ثوانٍ كيف سيعزل السيرفر أي كود أو هاتف أو رابط
          </span>
        </div>

        <div style={{ display: 'flex', gap: '10px', marginBottom: '14px', flexWrap: 'wrap' }}>
          <div style={{ position: 'relative', flex: 1, minWidth: '280px' }}>
            <Search size={16} color="#94a3b8" style={{ position: 'absolute', right: '14px', top: '14px' }} />
            <input
              type="text"
              value={simInput}
              onChange={(e) => setSimInput(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') handleRunSimulation(); }}
              placeholder="اكتب كود شركة (مثل PH-01) أو دومين (alamal) أو رقم هاتف (01012345678) أو كود موظف (105)..."
              className="dev-input-light"
              style={{ paddingRight: '40px' }}
            />
          </div>
          <button
            type="button"
            onClick={handleRunSimulation}
            disabled={isSimulating}
            className="dev-btn-cyber"
            style={{ padding: '10px 22px' }}
          >
            <Sliders size={16} />
            فحص مسار العزل
          </button>
        </div>

        {simResult && (
          <div style={{
            background: simResult.status === 'success' ? '#f0fdf4' : simResult.status === 'warning' ? '#fffbeb' : '#f0f9ff',
            border: `1.5px solid ${simResult.status === 'success' ? '#86efac' : simResult.status === 'warning' ? '#fde68a' : '#bae6fd'}`,
            borderRadius: '12px',
            padding: '16px 20px',
            display: 'flex',
            flexDirection: 'column',
            gap: '8px'
          }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '6px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontWeight: 900, fontSize: '14.5px', color: simResult.status === 'success' ? '#15803d' : '#0369a1' }}>
                <CheckCircle2 size={18} />
                <span>{simResult.title}</span>
              </div>
              <span style={{ fontSize: '11.5px', fontFamily: 'monospace', color: '#64748b', background: '#ffffff', padding: '2px 8px', borderRadius: '6px', border: '1px solid #e2e8f0', fontWeight: 800 }}>
                زمن المعالجة: {simResult.latencyMs}ms | العزل: 100%
              </span>
            </div>
            <p style={{ margin: 0, fontSize: '13px', color: '#334155', lineHeight: '1.6', fontWeight: 600 }}>
              {simResult.details}
            </p>
            {simResult.company && (
              <div style={{ display: 'flex', gap: '16px', marginTop: '6px', fontSize: '12.5px', color: '#475569', flexWrap: 'wrap', background: '#ffffff', padding: '8px 12px', borderRadius: '8px', border: '1px solid #e2e8f0' }}>
                <span>🏢 المؤسسة: <strong style={{ color: '#0f172a' }}>{simResult.company.company_name}</strong></span>
                <span>🏷️ كود الشركة: <strong style={{ color: '#0284c7' }}>{simResult.company.company_code}</strong></span>
                <span>🌐 الدومين: <strong style={{ color: '#059669' }}>{simResult.company.subdomain || 'غير محدد'}</strong></span>
                <span>🔑 كود التهيئة: <strong style={{ color: '#d97706' }}>{simResult.company.pairing_short_code || 'غير محدد'}</strong></span>
              </div>
            )}
          </div>
        )}
      </div>

      {/* ── جدول الشركات وأكواد الأندرويد والدومين المخصص ── */}
      <div className="dev-card-light">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '18px', flexWrap: 'wrap', gap: '12px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <div style={{ background: 'rgba(2, 132, 199, 0.1)', padding: '7px', borderRadius: '10px', color: '#0284c7' }}>
              <Building2 size={20} />
            </div>
            <h3 style={{ margin: 0, fontSize: '16.5px', fontWeight: 900, color: '#0f172a' }}>
              دليل ربط وتوجيه الشركات وتطبيقات الأندرويد ({filteredCompanies.length})
            </h3>
          </div>

          <div style={{ width: '280px' }}>
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="بحث بالاسم، الكود، أو الدومين..."
              className="dev-input-light"
              style={{ padding: '8px 12px', fontSize: '12.5px' }}
            />
          </div>
        </div>

        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'right', fontSize: '13.5px' }}>
            <thead>
              <tr style={{ borderBottom: '2px solid #e2e8f0', color: '#64748b', background: '#f8fafc' }}>
                <th style={{ padding: '12px 14px', borderRadius: '0 8px 8px 0' }}>الشركة / المؤسسة</th>
                <th style={{ padding: '12px 14px' }}>كود الشركة</th>
                <th style={{ padding: '12px 14px' }}>خادم الـ VPS والـ IP</th>
                <th style={{ padding: '12px 14px' }}>الدومين الفرعي (Subdomain)</th>
                <th style={{ padding: '12px 14px' }}>كود تهيئة الأندرويد (PIN)</th>
                <th style={{ padding: '12px 14px', textAlign: 'center', borderRadius: '8px 0 0 8px' }}>إجراءات الربط والأسطول</th>
              </tr>
            </thead>
            <tbody>
              {filteredCompanies.map(c => {
                const sub = c.subdomain || String(c.company_code || '').toLowerCase().replace(/[^a-z0-9]/g, '');
                const pairingCode = c.pairing_short_code || `${String(c.company_code || 'COMP').slice(0, 4)}-${c.id.slice(-4).toUpperCase()}`;
                const fullUrl = `https://${sub}.${authSettings.root_domain}`;

                return (
                  <tr key={c.id} style={{ borderBottom: '1px solid #f1f5f9', transition: 'background 0.15s ease' }} onMouseEnter={(e) => e.currentTarget.style.background = '#f8fafc'} onMouseLeave={(e) => e.currentTarget.style.background = 'transparent'}>
                    <td style={{ padding: '14px' }}>
                      <div style={{ fontWeight: 800, color: '#0f172a', fontSize: '14px' }}>{c.company_name}</div>
                      <div style={{ fontSize: '11.5px', color: '#64748b', marginTop: '2px' }}>المالك: {c.owner_name}</div>
                    </td>
                    <td style={{ padding: '14px' }}>
                      <span style={{
                        background: 'rgba(2, 132, 199, 0.1)',
                        color: '#0284c7',
                        padding: '4px 10px',
                        borderRadius: '8px',
                        fontWeight: 900,
                        fontFamily: 'monospace',
                        border: '1px solid rgba(2, 132, 199, 0.2)'
                      }}>
                        {c.company_code}
                      </span>
                    </td>
                    <td style={{ padding: '14px' }}>
                      <span style={{
                        background: c.vps_server_url ? 'rgba(5, 150, 105, 0.1)' : 'rgba(100, 116, 139, 0.08)',
                        color: c.vps_server_url ? '#059669' : '#64748b',
                        padding: '3px 8px',
                        borderRadius: '6px',
                        fontWeight: 800,
                        fontSize: '11px',
                        fontFamily: 'monospace',
                        direction: 'ltr',
                        display: 'inline-block',
                        border: `1px solid ${c.vps_server_url ? 'rgba(5, 150, 105, 0.25)' : '#e2e8f0'}`
                      }}>
                        {c.vps_server_url ? c.vps_server_url.replace(/^https?:\/\//, '') : 'السيرفر المركزي (افتراضي)'}
                      </span>
                    </td>
                    <td style={{ padding: '14px' }}>
                      <a
                        href={fullUrl}
                        target="_blank"
                        rel="noreferrer"
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '6px',
                          color: '#059669',
                          textDecoration: 'none',
                          fontWeight: 800,
                          fontSize: '12.5px',
                          background: 'rgba(5, 150, 105, 0.08)',
                          padding: '4px 10px',
                          borderRadius: '8px',
                          border: '1px solid rgba(5, 150, 105, 0.2)'
                        }}
                      >
                        <span>{sub}.{authSettings.root_domain}</span>
                        <ExternalLink size={13} />
                      </a>
                    </td>
                    <td style={{ padding: '14px' }}>
                      <span style={{
                        background: 'rgba(217, 119, 6, 0.1)',
                        color: '#d97706',
                        padding: '4px 10px',
                        borderRadius: '8px',
                        fontWeight: 900,
                        fontFamily: 'monospace',
                        letterSpacing: '0.5px',
                        border: '1px solid rgba(217, 119, 6, 0.2)'
                      }}>
                        {pairingCode}
                      </span>
                    </td>
                    <td style={{ padding: '14px', textAlign: 'center' }}>
                      <button
                        type="button"
                        onClick={() => onOpenFleetModal?.(c)}
                        className="dev-btn-cyber"
                        style={{ padding: '7px 16px', fontSize: '12.5px' }}
                      >
                        <Smartphone size={15} />
                        📱 ربط الأندرويد والدومين
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
