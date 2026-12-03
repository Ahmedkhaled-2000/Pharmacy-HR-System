import React, { useState } from 'react';
import { ShieldCheck, Lock, User, ArrowRight, Eye, EyeOff, AlertCircle, Loader2 } from 'lucide-react';
import { developerLogin } from '../../services/developerApi';

/**
 * DeveloperAuthGate
 * بوابة التحقق السيادية للمطور (/developer)
 * تمنع عرض لوحة التحكم أو إطلاق أي طلبات شبكة قبل مصادقة الخادم وإصدار JWT رسمي.
 */
export default function DeveloperAuthGate({ onAuthenticated, onBackToHome, showToast }) {
  const [username, setUsername] = useState('developer');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!username.trim() || !password) {
      setErrorMsg('يرجى إدخال اسم المستخدم وكلمة المرور الخاصة بمطور النظام.');
      return;
    }

    setIsSubmitting(true);
    setErrorMsg('');
    try {
      const data = await developerLogin({ username: username.trim(), password });
      if (data?.success && data?.token) {
        showToast?.('تم تسجيل دخول مطور النظام بنجاح');
        onAuthenticated?.(data);
      } else {
        setErrorMsg(data?.error || 'بيانات اعتماد المطور غير صحيحة أو تم رفض الوصول.');
      }
    } catch {
      setErrorMsg('تعذر الاتصال بخادم المصادقة السحابي. يرجى المحاولة لاحقاً.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div
      style={{
        minHeight: '100dvh',
        background: 'linear-gradient(135deg, #f8fafc 0%, #eff6ff 55%, #f1f5f9 100%)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '24px',
        direction: 'rtl',
        fontFamily: "'Cairo', 'Tajawal', system-ui, sans-serif",
        color: '#0f172a'
      }}
    >
      <div
        style={{
          width: '100%',
          maxWidth: '440px',
          background: '#ffffff',
          border: '1px solid #e2e8f0',
          borderRadius: '20px',
          padding: '32px',
          boxShadow: '0 20px 40px -15px rgba(15, 23, 42, 0.08)'
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '14px', marginBottom: '22px' }}>
          <div
            style={{
              width: '52px',
              height: '52px',
              borderRadius: '14px',
              background: '#eff6ff',
              border: '1px solid #bfdbfe',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: '#1d4ed8',
              flexShrink: 0
            }}
          >
            <ShieldCheck size={28} />
          </div>
          <div>
            <h1 style={{ margin: 0, fontSize: '20px', fontWeight: 900, color: '#0f172a' }}>
              بوابة المطور السيادية
            </h1>
            <p style={{ margin: '4px 0 0', fontSize: '13px', color: '#475569', fontWeight: 600 }}>
              مطلوب تحقق السيرفر وإصدار رمز JWT للدخول إلى وحدة التحكم المركزية
            </p>
          </div>
        </div>

        {errorMsg && (
          <div
            role="alert"
            style={{
              display: 'flex',
              alignItems: 'flex-start',
              gap: '10px',
              background: '#fef2f2',
              border: '1px solid #fecaca',
              color: '#991b1b',
              borderRadius: '12px',
              padding: '12px 14px',
              fontSize: '13px',
              fontWeight: 700,
              marginBottom: '18px'
            }}
          >
            <AlertCircle size={18} style={{ flexShrink: 0, marginTop: '1px' }} />
            <span>{errorMsg}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
          <div>
            <label
              htmlFor="dev-gate-username"
              style={{ display: 'block', fontSize: '13px', fontWeight: 800, color: '#1e293b', marginBottom: '6px' }}
            >
              معرف المطور (Username)
            </label>
            <div style={{ position: 'relative' }}>
              <User
                size={16}
                style={{
                  position: 'absolute',
                  right: '13px',
                  top: '50%',
                  transform: 'translateY(-50%)',
                  color: '#64748b',
                  pointerEvents: 'none'
                }}
              />
              <input
                id="dev-gate-username"
                type="text"
                autoComplete="username"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="developer"
                disabled={isSubmitting}
                style={{
                  width: '100%',
                  boxSizing: 'border-box',
                  padding: '11px 38px 11px 14px',
                  borderRadius: '12px',
                  border: '1.5px solid #cbd5e1',
                  background: '#f8fafc',
                  color: '#0f172a',
                  fontSize: '14px',
                  fontWeight: 700,
                  outline: 'none'
                }}
              />
            </div>
          </div>

          <div>
            <label
              htmlFor="dev-gate-password"
              style={{ display: 'block', fontSize: '13px', fontWeight: 800, color: '#1e293b', marginBottom: '6px' }}
            >
              كلمة المرور السرية
            </label>
            <div style={{ position: 'relative' }}>
              <Lock
                size={16}
                style={{
                  position: 'absolute',
                  right: '13px',
                  top: '50%',
                  transform: 'translateY(-50%)',
                  color: '#64748b',
                  pointerEvents: 'none'
                }}
              />
              <input
                id="dev-gate-password"
                type={showPassword ? 'text' : 'password'}
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••••••"
                disabled={isSubmitting}
                style={{
                  width: '100%',
                  boxSizing: 'border-box',
                  padding: '11px 38px 11px 42px',
                  borderRadius: '12px',
                  border: '1.5px solid #cbd5e1',
                  background: '#f8fafc',
                  color: '#0f172a',
                  fontSize: '14px',
                  fontWeight: 700,
                  outline: 'none'
                }}
              />
              <button
                type="button"
                aria-label={showPassword ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'}
                onClick={() => setShowPassword((prev) => !prev)}
                style={{
                  position: 'absolute',
                  left: '10px',
                  top: '50%',
                  transform: 'translateY(-50%)',
                  background: 'transparent',
                  border: 'none',
                  color: '#475569',
                  cursor: 'pointer',
                  padding: '4px',
                  display: 'flex',
                  alignItems: 'center'
                }}
              >
                {showPassword ? <EyeOff size={17} /> : <Eye size={17} />}
              </button>
            </div>
          </div>

          <button
            type="submit"
            disabled={isSubmitting}
            style={{
              marginTop: '4px',
              width: '100%',
              padding: '12px 18px',
              borderRadius: '12px',
              border: 'none',
              background: isSubmitting ? '#94a3b8' : '#1d4ed8',
              color: '#ffffff',
              fontSize: '14.5px',
              fontWeight: 900,
              cursor: isSubmitting ? 'not-allowed' : 'pointer',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '8px',
              boxShadow: '0 8px 18px -6px rgba(29, 78, 216, 0.45)'
            }}
          >
            {isSubmitting ? <Loader2 size={18} className="spin" /> : <ShieldCheck size={18} />}
            <span>{isSubmitting ? 'جاري التحقق وتوقيع الجلسة...' : 'فتح لوحة مطور النظام'}</span>
          </button>
        </form>

        <div
          style={{
            marginTop: '20px',
            paddingTop: '16px',
            borderTop: '1px solid #e2e8f0',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            fontSize: '12.5px',
            color: '#475569'
          }}
        >
          <span style={{ fontWeight: 700 }}>حماية scrypt + JWT مشفر</span>
          <button
            type="button"
            onClick={() => (onBackToHome ? onBackToHome() : (window.location.href = '/'))}
            style={{
              background: 'transparent',
              border: 'none',
              color: '#1d4ed8',
              fontWeight: 800,
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              gap: '5px',
              fontSize: '12.5px'
            }}
          >
            <ArrowRight size={14} />
            <span>العودة لشاشة الدخول</span>
          </button>
        </div>
      </div>
    </div>
  );
}
