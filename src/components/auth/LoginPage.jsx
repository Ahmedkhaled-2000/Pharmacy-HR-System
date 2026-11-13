import React, { useState, useEffect } from 'react';
import { Eye, EyeOff, Fingerprint, Building2, Globe, ChevronRight, X, Hash } from 'lucide-react';
import { isBiometricAvailable, authenticateUserBiometrics } from '../../utils/webauthn';
import { API_BASE_URL, extractValidSubdomain } from '../../utils/apiClient';

export default function LoginPage({ onLogin, onOpenRegister, onOpenDeveloper, state, themeMode = 'light', toggleTheme }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [focusedField, setFocusedField] = useState(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Multi-tenant & Workspace Switcher States
  const [detectedSubdomain] = useState(() => {
    try {
      if (typeof extractValidSubdomain === 'function') {
        return extractValidSubdomain(window.location?.hostname || '');
      }
      return '';
    } catch {
      return '';
    }
  });

  const [authSettings, setAuthSettings] = useState(() => {
    try {
      const cached = localStorage.getItem('cached_auth_settings');
      return cached ? JSON.parse(cached) : null;
    } catch {
      return null;
    }
  });

  // مزامنة سياسات المصادقة السحابية مع السيرفر
  useEffect(() => {
    let isMounted = true;
    const loadAuthSettings = async () => {
      try {
        const res = await fetch(`${API_BASE_URL}/system/auth-settings`, { cache: 'no-store' });
        if (res.ok) {
          const data = await res.json();
          if (data?.success && data.settings && isMounted) {
            setAuthSettings(data.settings);
            localStorage.setItem('cached_auth_settings', JSON.stringify(data.settings));
          }
        }
      } catch (err) {
        console.warn('[AuthSettings Fetch Error]:', err.message);
      }
    };

    loadAuthSettings();

    const handleSettingsUpdate = (e) => {
      if (e?.detail && isMounted) {
        setAuthSettings(e.detail);
      }
    };
    window.addEventListener('auth_settings_updated', handleSettingsUpdate);

    return () => {
      isMounted = false;
      window.removeEventListener('auth_settings_updated', handleSettingsUpdate);
    };
  }, []);

  const [companyCode, setCompanyCode] = useState('');
  const [showCompanyCodeInput, setShowCompanyCodeInput] = useState(false);
  const [workspaceList, setWorkspaceList] = useState([]);
  const [isWorkspaceModalOpen, setIsWorkspaceModalOpen] = useState(false);
  const [selectedWorkspaceLoading, setSelectedWorkspaceLoading] = useState(false);

  const [hasBiometricSupport, setHasBiometricSupport] = useState(false);
  const [savedBiometricUser, setSavedBiometricUser] = useState(() => {
    try {
      const saved = localStorage.getItem('app_saved_biometric_user');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed && parsed.username) return parsed;
      }
    } catch { }
    return null;
  });
  const [rememberBiometric, setRememberBiometric] = useState(() => {
    try {
      const saved = localStorage.getItem('app_biometric_enabled');
      return saved === null ? true : saved === 'true';
    } catch {
      return true;
    }
  });

  const companyCodeMode = authSettings?.company_code_mode || 'smart';
  const isHiddenMode = companyCodeMode === 'hidden';
  const isMandatoryMode = companyCodeMode === 'required' || companyCodeMode === 'mandatory';
  const isSubdomainActive = Boolean(detectedSubdomain && authSettings?.enable_subdomain_routing !== false);
  // إخفاء حقل كود الشركة بالكامل عند الدخول بالدومين الفرعي (أو في النمط المخفي)
  const shouldDisplayCompanyCodeInput = !isHiddenMode && !isSubdomainActive && (isMandatoryMode || showCompanyCodeInput);
  const shouldDisplayToggleBtn = !isHiddenMode && !isSubdomainActive && !isMandatoryMode && !showCompanyCodeInput;

  // جلب الهوية البصرية واسم المؤسسة والمدير العام ديناميكياً حسب النطاق
  const [tenantBranding, setTenantBranding] = useState(null);

  useEffect(() => {
    let isMounted = true;
    const fetchBranding = async () => {
      try {
        const query = detectedSubdomain ? `?subdomain=${encodeURIComponent(detectedSubdomain)}` : '';
        const res = await fetch(`${API_BASE_URL}/system/tenant-branding${query}`, { cache: 'no-store' });
        if (res.ok) {
          const data = await res.json();
          if (data?.success && isMounted) {
            setTenantBranding(data);
          }
        }
      } catch (e) {
        console.warn('[Branding fetch error]:', e);
      }
    };
    fetchBranding();
    return () => { isMounted = false; };
  }, [detectedSubdomain]);

  const orgRaw = state?.orgSettings?.orgName?.trim();
  const isCorrupted = !orgRaw || orgRaw.includes('?') || orgRaw.includes('الموارد البشرية');

  // إذا كنا داخل دومين فرعي للشركة: نأخذ اسمها الخاص؛ وإذا كنا بالدومين المركزي: تكون بوابة مركزية محايدة
  const orgName = isSubdomainActive && tenantBranding?.company_name
    ? tenantBranding.company_name
    : (!isSubdomainActive ? 'بوابة تسجيل الدخول المركزية' : (isCorrupted ? 'نظام إدارة الصيدليات' : orgRaw));

  // إخفاء اسم المدير بالكامل على الدومين الرئيسي؛ وإظهاره فقط إذا كان دوميناً فرعياً لشركة محددة
  const generalManager = isSubdomainActive
    ? (tenantBranding?.general_manager || state?.orgSettings?.generalManagerName || '')
    : null;

  const brandColor = tenantBranding?.brand_color || '#0d9488';
  const orgLogo = tenantBranding?.logo_url || state?.orgSettings?.logoUrl;

  // فحص توفر البصمة الحيوية على الجهاز واسترجاع الحساب المحفوظ
  useEffect(() => {
    if (savedBiometricUser) {
      if (savedBiometricUser.companyCode) {
        setCompanyCode(savedBiometricUser.companyCode);
      }
      setHasBiometricSupport(true);
    }

    // التحقق من دعم عتاد البصمة أو المتصفح
    isBiometricAvailable().then((available) => {
      if (available) {
        setHasBiometricSupport(true);
      }
    }).catch(() => { });
  }, [savedBiometricUser]);

  const handleBiometricLogin = async () => {
    if (isSubmitting) return;
    setErrorMsg('');

    let targetUser = savedBiometricUser;
    if (!targetUser) {
      try {
        const raw = localStorage.getItem('app_saved_biometric_user');
        if (raw) targetUser = JSON.parse(raw);
      } catch { }
    }

    const typedUser = String(username || '').trim();
    const typedPass = String(password || '').trim();

    // إذا لم تكن هناك بصمة مربوطة مسبقاً ولكن المستخدم أدخل بياناته في الحقول
    if ((!targetUser || !targetUser.username) && typedUser && typedPass) {
      targetUser = {
        username: typedUser,
        password: typedPass,
        displayName: typedUser
      };
    }

    if (!targetUser || !targetUser.username) {
      setErrorMsg('سجّل دخولك بكود الموظف وكلمة المرور لمرة واحدة أولاً، وسيتم تفعيل الدخول الفوري ببصمتك دائماً.');
      return;
    }

    // ⛔ التحقق الإجباري من كود المؤسسة في البصمة (يُستثنى مطور النظام السيادي فقط)
    const targetU = String(targetUser.username || '').trim().toLowerCase();
    const isDevBio = targetU === 'developer';
    const effectiveBioCompanyCode = isHiddenMode ? '' : String(targetUser.companyCode || companyCode || '').trim();

    if (!isDevBio && isMandatoryMode && !isSubdomainActive && !effectiveBioCompanyCode) {
      setErrorMsg('كود المؤسسة / الصيدلية إجباري لتسجيل الدخول ببصمة الإصبع. يرجى كتابة كود المؤسسة أولاً.');
      setShowCompanyCodeInput(true);
      return;
    }

    setIsSubmitting(true);
    try {
      // 1. استدعاء المصادقة بالبصمة (تطبيق أندرويد + متصفح الويب)
      const authRes = await authenticateUserBiometrics({
        username: targetUser.username,
        displayName: targetUser.displayName,
        savedCredentialId: targetUser.credentialId || null
      });

      // 2. تسجيل الدخول المباشر
      const res = await onLogin(targetUser.username, targetUser.password, effectiveBioCompanyCode);
      if (res && typeof res === 'object' && !res.success) {
        if (res.require_workspace_selection) {
          setWorkspaceList(res.workspaces || []);
          setIsWorkspaceModalOpen(true);
          return;
        }
        if (res.require_company_code) {
          setShowCompanyCodeInput(true);
          setErrorMsg(res.error || 'يرجى إدخال كود المؤسسة / الصيدلية للمتابعة.');
          return;
        }
        setErrorMsg(res.error || 'اسم المستخدم أو كلمة المرور للبصمة المحفوظة غير صحيحة');
      } else {
        // تحديث بيانات البصمة المحفوظة
        try {
          localStorage.setItem('app_biometric_enabled', 'true');
          localStorage.setItem('app_saved_biometric_user', JSON.stringify({
            ...targetUser,
            companyCode: targetUser.companyCode || companyCode,
            credentialId: authRes?.credentialId || targetUser.credentialId || null
          }));
        } catch { }
      }
    } catch (err) {
      console.warn('[BiometricAuth Error]:', err);
      setErrorMsg(err.message || 'تم إلغاء التحقق بالبصمة أو لم يتم التعرف على الهوية.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSubmit = async (e, overrideCompanyCode) => {
    if (e && e.preventDefault) e.preventDefault();
    if (isSubmitting) return;

    setErrorMsg('');
    const cleanU = String(username || '').trim();
    const cleanP = String(password || '').trim();
    const codeToUse = isHiddenMode ? '' : (overrideCompanyCode !== undefined ? overrideCompanyCode : String(companyCode || '').trim());

    if (!cleanU || !cleanP) {
      setErrorMsg('يرجى إدخال اسم المستخدم / الكود وكلمة المرور');
      return;
    }

    // ⛔ التحقق الإجباري من كود المؤسسة / الصيدلية (يُستثنى مطور النظام السيادي فقط)
    const isDev = cleanU.toLowerCase() === 'developer';
    if (!isDev && isMandatoryMode && !isSubdomainActive && !codeToUse) {
      setErrorMsg('كود المؤسسة / الصيدلية إجباري لتسجيل الدخول. يرجى كتابة كود المؤسسة للمتابعة.');
      setShowCompanyCodeInput(true);
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await onLogin(cleanU, cleanP, codeToUse);
      if (res && typeof res === 'object') {
        if (res.require_workspace_selection) {
          setWorkspaceList(res.workspaces || []);
          setIsWorkspaceModalOpen(true);
          return;
        }
        if (res.require_company_code && !isHiddenMode) {
          setShowCompanyCodeInput(true);
          setErrorMsg(res.error || 'يرجى إدخال كود المؤسسة / الصيدلية لتحديد مساحة العمل.');
          return;
        }
        if (!res.success) {
          setErrorMsg(res.error || 'اسم المستخدم أو كلمة المرور غير صحيحة');
        } else if (rememberBiometric) {
          // حفظ بيانات الجلسة للبصمة الحيوية
          try {
            localStorage.setItem('app_biometric_enabled', 'true');
            localStorage.setItem('app_saved_biometric_user', JSON.stringify({
              username: cleanU,
              password: cleanP,
              companyCode: codeToUse,
              displayName: cleanU
            }));
          } catch { }
        }
      } else if (!res) {
        setErrorMsg('اسم المستخدم أو كلمة المرور غير صحيحة');
      } else if (rememberBiometric) {
        try {
          localStorage.setItem('app_biometric_enabled', 'true');
          localStorage.setItem('app_saved_biometric_user', JSON.stringify({
            username: cleanU,
            password: cleanP,
            companyCode: codeToUse,
            displayName: cleanU
          }));
        } catch { }
      }
    } catch (err) {
      console.error('[LoginPage Error]:', err);
      setErrorMsg('حدث خطأ أثناء تسجيل الدخول، يرجى التحقق من الاتصال والمحاولة ثانية');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSelectWorkspace = async (ws) => {
    if (selectedWorkspaceLoading) return;
    setSelectedWorkspaceLoading(true);
    try {
      const code = ws.company_code || ws.code || ws.subdomain;
      setCompanyCode(code);
      const res = await onLogin(String(username || '').trim(), String(password || '').trim(), code);
      if (res && res.success) {
        setIsWorkspaceModalOpen(false);
      } else {
        setErrorMsg(res?.error || 'تعذر الدخول إلى مساحة العمل المختارة');
      }
    } catch (err) {
      console.error('[handleSelectWorkspace Error]:', err);
      setErrorMsg('فشل الدخول لمساحة العمل المختارة');
    } finally {
      setSelectedWorkspaceLoading(false);
    }
  };

  return (
    <div
      style={{
        minHeight: '100dvh',
        width: '100%',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        background: 'linear-gradient(145deg, #f0fdfa 0%, #f8fafc 40%, #e0f2fe 100%)',
        fontFamily: "'Cairo', 'Tajawal', sans-serif",
        direction: 'rtl',
        position: 'relative',
        padding: '20px 14px',
        boxSizing: 'border-box',
        overflowX: 'hidden'
      }}
    >
      {/* Decorative subtle background elements */}
      <div
        style={{
          position: 'absolute',
          top: '-120px',
          right: '-120px',
          width: '320px',
          height: '320px',
          borderRadius: '50%',
          background: 'radial-gradient(circle, rgba(20, 184, 166, 0.15) 0%, rgba(20, 184, 166, 0) 70%)',
          pointerEvents: 'none',
          zIndex: 0
        }}
      />
      <div
        style={{
          position: 'absolute',
          bottom: '-100px',
          left: '-100px',
          width: '300px',
          height: '300px',
          borderRadius: '50%',
          background: 'radial-gradient(circle, rgba(59, 130, 246, 0.12) 0%, rgba(59, 130, 246, 0) 70%)',
          pointerEvents: 'none',
          zIndex: 0
        }}
      />

      {/* Main Login Card */}
      <div
        style={{
          position: 'relative',
          zIndex: 1,
          width: '100%',
          maxWidth: '430px',
          background: '#ffffff',
          borderRadius: '24px',
          padding: 'clamp(24px, 5vw, 40px) clamp(20px, 4.5vw, 36px)',
          boxShadow: '0 20px 45px -10px rgba(15, 23, 42, 0.08), 0 0 1px 1px rgba(15, 23, 42, 0.04)',
          border: '1px solid rgba(226, 232, 240, 0.9)',
          boxSizing: 'border-box',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          animation: 'fadeIn 0.3s ease-out'
        }}
      >
        {/* Logo / Brand Header */}
        <div style={{ marginBottom: '18px', textAlign: 'center' }}>
          {orgLogo ? (
            <div
              style={{
                background: '#f8fafc',
                padding: '10px 18px',
                borderRadius: '18px',
                border: '1px solid #e2e8f0',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                boxShadow: '0 4px 14px rgba(0, 0, 0, 0.04)',
                maxWidth: '100%'
              }}
            >
              <img
                src={orgLogo}
                alt={orgName}
                style={{
                  maxHeight: '70px',
                  maxWidth: 'min(200px, 75vw)',
                  objectFit: 'contain'
                }}
              />
            </div>
          ) : (
            <div
              style={{
                width: '68px',
                height: '68px',
                borderRadius: '18px',
                background: 'linear-gradient(135deg, #0d9488 0%, #0f766e 100%)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: '32px',
                color: '#ffffff',
                boxShadow: '0 10px 22px rgba(13, 148, 136, 0.3)',
                margin: '0 auto'
              }}
            >
              🏥
            </div>
          )}
        </div>

        {/* Organization Name (Dynamic from Settings) */}
        <h1
          style={{
            margin: '0 0 6px 0',
            fontSize: 'clamp(20px, 5.5vw, 24px)',
            fontWeight: 900,
            color: '#0f172a',
            textAlign: 'center',
            lineHeight: '1.35',
            letterSpacing: '-0.3px',
            wordBreak: 'break-word',
            width: '100%'
          }}
        >
          {orgName}
        </h1>

        {/* Subtitle / Management Tag */}
        <div
          style={{
            margin: '0 0 16px 0',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: '4px',
            width: '100%',
            textAlign: 'center'
          }}
        >
          {generalManager && (
            <div style={{ fontSize: '13px', fontWeight: 700, color: '#0f766e', lineHeight: '1.4' }}>
              إدارة: {generalManager}
            </div>
          )}
          <div style={{ fontSize: '12.5px', fontWeight: 600, color: '#64748b', display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
            <span>🔐</span>
            <span>بوابة تسجيل الدخول إلى النظام</span>
          </div>
        </div>

        {/* Subdomain Visual Badge (If loaded from valid tenant subdomain) */}
        {isSubdomainActive && (
          <div
            style={{
              marginBottom: '16px',
              padding: '6px 14px',
              background: '#eff6ff',
              border: '1px solid #bfdbfe',
              borderRadius: '20px',
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
              fontSize: '12px',
              color: '#1d4ed8',
              fontWeight: 700
            }}
          >
            <Globe size={14} />
            <span>مساحة عمل فرعية:</span>
            <span style={{ direction: 'ltr', fontFamily: 'monospace', fontWeight: 800 }}>{detectedSubdomain}</span>
          </div>
        )}

        {/* Error Notification */}
        {errorMsg && (
          <div
            style={{
              width: '100%',
              background: '#fef2f2',
              border: '1px solid #fecaca',
              borderRadius: '12px',
              padding: '12px 14px',
              fontSize: '13.5px',
              color: '#b91c1c',
              fontWeight: 700,
              display: 'flex',
              alignItems: 'center',
              gap: '8px',
              marginBottom: '20px',
              boxSizing: 'border-box',
              lineHeight: '1.5',
              animation: 'shake 0.25s ease-in-out'
            }}
          >
            <span style={{ fontSize: '16px' }}>⚠️</span>
            <span>{errorMsg}</span>
          </div>
        )}

        {/* Login Form */}
        <form
          onSubmit={handleSubmit}
          style={{
            width: '100%',
            display: 'flex',
            flexDirection: 'column',
            gap: '18px'
          }}
        >
          {/* Username / Code Field */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', textAlign: 'right' }}>
            <label
              style={{
                fontSize: '13.5px',
                fontWeight: 800,
                color: '#334155',
                display: 'flex',
                alignItems: 'center',
                gap: '6px'
              }}
            >
              <span>👤</span>
              <span>اسم المستخدم / كود الموظف</span>
            </label>
            <input
              type="text"
              inputMode="text"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck="false"
              placeholder="owner (المالك) / admin (الإدارة) / محطة الكاشير (pos_branch) / كود الموظف"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              onFocus={() => setFocusedField('username')}
              onBlur={() => setFocusedField(null)}
              autoFocus
              style={{
                width: '100%',
                height: '48px',
                borderRadius: '12px',
                border: `1.8px solid ${focusedField === 'username' ? '#0d9488' : '#cbd5e1'}`,
                background: focusedField === 'username' ? '#ffffff' : '#f8fafc',
                padding: '0 16px',
                fontSize: '15px',
                fontFamily: "'Cairo', 'Tajawal', sans-serif",
                color: '#0f172a',
                outline: 'none',
                boxSizing: 'border-box',
                transition: 'all 0.2s ease',
                boxShadow: focusedField === 'username' ? '0 0 0 3.5px rgba(13, 148, 136, 0.15)' : 'none',
                direction: 'rtl',
                textAlign: 'right'
              }}
            />
          </div>

          {/* Password Field */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', textAlign: 'right' }}>
            <label
              style={{
                fontSize: '13.5px',
                fontWeight: 800,
                color: '#334155',
                display: 'flex',
                alignItems: 'center',
                gap: '6px'
              }}
            >
              <span>🔑</span>
              <span>كلمة المرور</span>
            </label>
            <div style={{ position: 'relative', width: '100%' }}>
              <input
                type={showPassword ? 'text' : 'password'}
                placeholder="أدخل كلمة المرور الخاصة بك"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                onFocus={() => setFocusedField('password')}
                onBlur={() => setFocusedField(null)}
                style={{
                  width: '100%',
                  height: '48px',
                  borderRadius: '12px',
                  border: `1.8px solid ${focusedField === 'password' ? '#0d9488' : '#cbd5e1'}`,
                  background: focusedField === 'password' ? '#ffffff' : '#f8fafc',
                  padding: '0 44px 0 16px',
                  fontSize: '15px',
                  fontFamily: "'Cairo', 'Tajawal', sans-serif",
                  color: '#0f172a',
                  outline: 'none',
                  boxSizing: 'border-box',
                  transition: 'all 0.2s ease',
                  boxShadow: focusedField === 'password' ? '0 0 0 3.5px rgba(13, 148, 136, 0.15)' : 'none',
                  direction: 'rtl',
                  textAlign: 'right'
                }}
              />
              <button
                type="button"
                onClick={() => setShowPassword(!showPassword)}
                style={{
                  position: 'absolute',
                  left: '10px',
                  top: '50%',
                  transform: 'translateY(-50%)',
                  background: 'none',
                  border: 'none',
                  cursor: 'pointer',
                  color: '#64748b',
                  padding: '6px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  borderRadius: '8px',
                  transition: 'color 0.2s ease, transform 0.15s ease'
                }}
                title={showPassword ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'}
              >
                {showPassword ? (
                  <EyeOff size={19} style={{ color: '#0d9488' }} />
                ) : (
                  <Eye size={19} style={{ color: '#64748b' }} />
                )}
              </button>
            </div>
          </div>

          {/* Optional / Required Company Code Field (Controlled by company_code_mode) */}
          {shouldDisplayCompanyCodeInput && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', textAlign: 'right', animation: 'fadeIn 0.2s ease-out' }}>
              <label
                style={{
                  fontSize: '13px',
                  fontWeight: 800,
                  color: '#334155',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between'
                }}
              >
                <span style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <Building2 size={15} color="#0d9488" />
                  <span>كود المؤسسة / الصيدلية (للشركات المتعددة)</span>
                  {isMandatoryMode && (
                    <span style={{ color: '#ef4444', fontSize: '11px', fontWeight: 800 }}>* (إجباري)</span>
                  )}
                </span>
                {!isMandatoryMode && showCompanyCodeInput && (
                  <button
                    type="button"
                    onClick={() => { setShowCompanyCodeInput(false); setCompanyCode(''); }}
                    style={{ background: 'none', border: 'none', color: '#64748b', fontSize: '11px', cursor: 'pointer' }}
                  >
                    إلغاء التحديد
                  </button>
                )}
              </label>
              <div style={{ position: 'relative', width: '100%' }}>
                <input
                  type="text"
                  placeholder="مثال: AMAL-9421 أو كود الصيدلية"
                  value={companyCode}
                  onChange={(e) => setCompanyCode(e.target.value.toUpperCase())}
                  onFocus={() => setFocusedField('companyCode')}
                  onBlur={() => setFocusedField(null)}
                  style={{
                    width: '100%',
                    height: '44px',
                    borderRadius: '12px',
                    border: `1.8px solid ${focusedField === 'companyCode' ? '#0d9488' : '#cbd5e1'}`,
                    background: focusedField === 'companyCode' ? '#ffffff' : '#f8fafc',
                    padding: '0 38px 0 14px',
                    fontSize: '14px',
                    fontFamily: 'monospace',
                    color: '#0f172a',
                    outline: 'none',
                    boxSizing: 'border-box',
                    transition: 'all 0.2s ease',
                    boxShadow: focusedField === 'companyCode' ? '0 0 0 3.5px rgba(13, 148, 136, 0.15)' : 'none',
                    direction: 'ltr',
                    textAlign: 'left'
                  }}
                />
                <Hash size={16} style={{ position: 'absolute', right: '12px', top: '14px', color: '#94a3b8' }} />
              </div>
            </div>
          )}

          {shouldDisplayToggleBtn && (
            <div style={{ textAlign: 'center', marginTop: '-4px' }}>
              <button
                type="button"
                onClick={() => setShowCompanyCodeInput(true)}
                style={{
                  background: 'none',
                  border: 'none',
                  color: '#0d9488',
                  fontSize: '12px',
                  fontWeight: 700,
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '4px',
                  padding: '4px 8px',
                  borderRadius: '6px'
                }}
              >
                <Building2 size={13} />
                <span>تسجيل الدخول بمساحة عمل / صيدلية محددة</span>
              </button>
            </div>
          )}

          {/* Remember Biometric Switch */}
          {hasBiometricSupport && (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '2px 2px',
                userSelect: 'none'
              }}
            >
              <label
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '8px',
                  fontSize: '13px',
                  fontWeight: 700,
                  color: '#475569',
                  cursor: 'pointer'
                }}
              >
                <input
                  type="checkbox"
                  checked={rememberBiometric}
                  onChange={(e) => setRememberBiometric(e.target.checked)}
                  style={{
                    width: '18px',
                    height: '18px',
                    accentColor: '#0d9488',
                    cursor: 'pointer',
                    borderRadius: '4px'
                  }}
                />
                <span>تفعيل الدخول السريع بالبصمة على هذا الجهاز</span>
              </label>
              <Fingerprint size={18} style={{ color: '#0d9488', opacity: 0.85 }} />
            </div>
          )}

          {/* Submit Button */}
          <button
            type="submit"
            disabled={isSubmitting}
            style={{
              width: '100%',
              height: '50px',
              background: 'linear-gradient(135deg, #0d9488 0%, #0f766e 100%)',
              color: '#ffffff',
              border: 'none',
              borderRadius: '12px',
              fontFamily: "'Cairo', sans-serif",
              fontSize: '16.5px',
              fontWeight: 800,
              cursor: isSubmitting ? 'wait' : 'pointer',
              marginTop: '6px',
              boxShadow: '0 6px 18px rgba(13, 148, 136, 0.35)',
              transition: 'transform 0.15s ease, box-shadow 0.15s ease',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '8px'
            }}
            onMouseOver={(e) => {
              if (!isSubmitting) {
                e.currentTarget.style.transform = 'translateY(-1px)';
                e.currentTarget.style.boxShadow = '0 8px 24px rgba(13, 148, 136, 0.45)';
              }
            }}
            onMouseOut={(e) => {
              e.currentTarget.style.transform = 'none';
              e.currentTarget.style.boxShadow = '0 6px 18px rgba(13, 148, 136, 0.35)';
            }}
            onMouseDown={(e) => {
              e.currentTarget.style.transform = 'translateY(1px)';
            }}
          >
            <span>🚪</span>
            <span>{isSubmitting ? 'جاري التحقق والدخول...' : 'تسجيل الدخول للنظام'}</span>
          </button>

          {/* Quick Biometric Login Button */}
          {hasBiometricSupport && (
            <button
              type="button"
              onClick={handleBiometricLogin}
              disabled={isSubmitting}
              style={{
                width: '100%',
                height: '48px',
                background: 'linear-gradient(135deg, #f0fdfa 0%, #e6fffa 100%)',
                color: '#0f766e',
                border: '1.5px solid #5eead4',
                borderRadius: '12px',
                fontFamily: "'Cairo', sans-serif",
                fontSize: '15px',
                fontWeight: 800,
                cursor: isSubmitting ? 'wait' : 'pointer',
                transition: 'all 0.2s ease',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '8px',
                boxShadow: '0 3px 10px rgba(13, 148, 136, 0.12)',
                marginTop: '2px'
              }}
              onMouseOver={(e) => {
                if (!isSubmitting) {
                  e.currentTarget.style.background = '#ccfbf1';
                  e.currentTarget.style.borderColor = '#2dd4bf';
                  e.currentTarget.style.transform = 'translateY(-1px)';
                  e.currentTarget.style.boxShadow = '0 5px 14px rgba(13, 148, 136, 0.2)';
                }
              }}
              onMouseOut={(e) => {
                e.currentTarget.style.background = 'linear-gradient(135deg, #f0fdfa 0%, #e6fffa 100%)';
                e.currentTarget.style.borderColor = '#5eead4';
                e.currentTarget.style.transform = 'none';
                e.currentTarget.style.boxShadow = '0 3px 10px rgba(13, 148, 136, 0.12)';
              }}
            >
              <Fingerprint size={22} style={{ color: '#0d9488' }} />
              <span>
                {savedBiometricUser
                  ? `دخول فوري بالبصمة (${savedBiometricUser.displayName || savedBiometricUser.username})`
                  : 'دخول سريع بالبصمة الحيوية'}
              </span>
            </button>
          )}
        </form>


        {/* Quick Help & Roles hint */}
        <div
          style={{
            marginTop: '12px',
            width: '100%',
            textAlign: 'center',
            fontSize: '12px',
            color: '#64748b',
            fontWeight: 600,
            lineHeight: '1.6'
          }}
        >
          <div>يدعم النظام تسجيل دخول الإدارة، مدراء الفروع، وكافة موظفي المؤسسة</div>
        </div>
      </div>

      {/* Footer Info & Developer Portal Link */}
      <div
        style={{
          marginTop: '16px',
          textAlign: 'center',
          fontSize: '12px',
          color: '#64748b',
          fontWeight: 600,
          zIndex: 1,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: '6px'
        }}
      >
        <div>
          <span>{orgName}</span> · <span>جميع الحقوق محفوظة © {new Date().getFullYear()}</span>
        </div>
      </div>

      {/* Workspace Switcher Modal */}
      {isWorkspaceModalOpen && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 9999,
            background: 'rgba(15, 23, 42, 0.65)',
            backdropFilter: 'blur(6px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '16px'
          }}
        >
          <div
            style={{
              width: '100%',
              maxWidth: '460px',
              background: '#ffffff',
              borderRadius: '24px',
              boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.25)',
              border: '1px solid #e2e8f0',
              padding: '24px',
              direction: 'rtl',
              fontFamily: "'Cairo', sans-serif",
              animation: 'fadeIn 0.2s ease-out'
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <div style={{ width: '38px', height: '38px', borderRadius: '10px', background: '#ecfdf5', color: '#059669', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                  <Building2 size={20} />
                </div>
                <div>
                  <h3 style={{ margin: 0, fontSize: '16px', fontWeight: 900, color: '#0f172a' }}>اختر مساحة العمل (الشركة / الصيدلية)</h3>
                  <p style={{ margin: 0, fontSize: '12px', color: '#64748b' }}>تم العثور على حسابك في أكثر من مؤسسة</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsWorkspaceModalOpen(false)}
                style={{ background: '#f1f5f9', border: 'none', borderRadius: '8px', width: '32px', height: '32px', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', color: '#64748b' }}
              >
                <X size={18} />
              </button>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', maxHeight: '340px', overflowY: 'auto', paddingRight: '2px' }}>
              {workspaceList.map((ws, idx) => (
                <div
                  key={ws.company_id || ws.id || idx}
                  onClick={() => handleSelectWorkspace(ws)}
                  style={{
                    padding: '14px 16px',
                    borderRadius: '16px',
                    border: '1.5px solid #e2e8f0',
                    background: '#ffffff',
                    cursor: selectedWorkspaceLoading ? 'wait' : 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    transition: 'all 0.2s ease',
                    boxShadow: '0 2px 4px rgba(0,0,0,0.02)'
                  }}
                  onMouseOver={(e) => {
                    e.currentTarget.style.borderColor = '#0d9488';
                    e.currentTarget.style.background = '#f0fdfa';
                    e.currentTarget.style.transform = 'translateY(-1px)';
                  }}
                  onMouseOut={(e) => {
                    e.currentTarget.style.borderColor = '#e2e8f0';
                    e.currentTarget.style.background = '#ffffff';
                    e.currentTarget.style.transform = 'none';
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                    <div style={{
                      width: '42px',
                      height: '42px',
                      borderRadius: '12px',
                      background: 'linear-gradient(135deg, #0d9488, #0f766e)',
                      color: '#fff',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      fontWeight: 900,
                      fontSize: '15px'
                    }}>
                      {(ws.company_name || ws.name || 'P')[0]}
                    </div>
                    <div>
                      <div style={{ fontSize: '14.5px', fontWeight: 800, color: '#0f172a' }}>
                        {ws.company_name || ws.name || 'مؤسسة غير معروفة'}
                      </div>
                      <div style={{ fontSize: '12px', color: '#64748b', display: 'flex', alignItems: 'center', gap: '6px', marginTop: '2px' }}>
                        <span>كود: {ws.company_code || ws.code || 'COMP'}</span>
                        {ws.employee_name && <span>• {ws.employee_name}</span>}
                        {ws.branch_name && <span>({ws.branch_name})</span>}
                      </div>
                    </div>
                  </div>
                  <div style={{ color: '#0d9488' }}>
                    <ChevronRight size={18} />
                  </div>
                </div>
              ))}
            </div>

            <div style={{ marginTop: '16px', textAlign: 'center', fontSize: '12px', color: '#94a3b8' }}>
              عند اختيار مساحة العمل سيتم تسجيل الدخول واستدعاء بيانات المؤسسة المحددة تلقائياً
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

