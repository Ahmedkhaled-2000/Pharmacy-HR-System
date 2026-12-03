import React, { useState, useEffect, useRef, useCallback, memo } from 'react';
import { normalizeDigits } from '../../utils/formatters';

/**
 * ⚡ KioskPinInputSection - محرك إدخال كود الموظف الفوري (Zero-Latency 0ms Touch PIN Engine)
 * 
 * المزايا الهندسية الفائقة:
 * 1. الاستجابة اللمسية الفورية (0ms Touch Response via onPointerDown):
 *    التقاط الضغطة في اللحظة الميكروثانية لملامسة الإصبع لزجاج الشاشة قبل رفع الإصبع،
 *    مع منع تأخير الـ 300ms الافتراضي في متصفحات الموبايل.
 * 2. تغذية لمسية اهتزازية خفيفة (Haptic Feedback 10ms) للأجهزة المتوافقة لإحساس الصراف الآلي (ATM feel).
 * 3. حظر تام وقطعي لصعود كيبورد الهاتف (Zero Virtual Keyboard) عبر readOnly و inputMode="none".
 * 4. مستمع عالمي مستقر (Zero-Rebind Global Hardware Listener) لقارئ الباركود والكيبورد الخارجي عبر codeRef.
 * 5. حماية ذرية للكود من المسح العشوائي (Atomic State Shield).
 */
function KioskPinInputSection({ onSubmit, onTypingStateChange, resetSignal }) {
  const [code, setCode] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const inputRef = useRef(null);
  const codeRef = useRef('');

  // مزامنة المرجع دائماً مع القيمة الحالية
  codeRef.current = code;

  // 1. إعادة ضبط الكود حصرياً عند تلقي إشارة فعلية جديدة من المكون الأب
  useEffect(() => {
    setCode('');
    codeRef.current = '';
    onTypingStateChange?.(false);
  }, [resetSignal]);

  // 2. مستمع عالمي مستقر 100% لا يُعاد بناؤه مع كل ضغطة (Zero-Rebind Event Listener)
  useEffect(() => {
    const handleGlobalKeyDown = (e) => {
      // إذا كان التركيز في حقل نصي منفصل لا نتدخل
      if (
        e.target &&
        (e.target.tagName === 'TEXTAREA' ||
          (e.target.tagName === 'INPUT' && e.target !== inputRef.current))
      ) {
        return;
      }

      // أرقام 0-9
      if (/^[0-9]$/.test(e.key)) {
        e.preventDefault();
        const current = codeRef.current;
        if (current.length >= 10) return;
        const next = current + e.key;
        codeRef.current = next;
        setCode(next);
        onTypingStateChange?.(next.length > 0);
        return;
      }

      // مسح رقم (Backspace)
      if (e.key === 'Backspace') {
        e.preventDefault();
        const current = codeRef.current;
        const next = current.slice(0, -1);
        codeRef.current = next;
        setCode(next);
        onTypingStateChange?.(next.length > 0);
        return;
      }

      // مسح الكود كاملاً (Escape)
      if (e.key === 'Escape') {
        e.preventDefault();
        codeRef.current = '';
        setCode('');
        onTypingStateChange?.(false);
        return;
      }

      // تأكيد وإرسال (Enter)
      if (e.key === 'Enter') {
        e.preventDefault();
        const current = codeRef.current;
        if (current && current.trim().length > 0) {
          onSubmit?.(current.trim());
        }
        return;
      }
    };

    window.addEventListener('keydown', handleGlobalKeyDown, { capture: true });
    return () => window.removeEventListener('keydown', handleGlobalKeyDown, { capture: true });
  }, [onSubmit, onTypingStateChange]);

  // دالة اهتزاز لمسي خفيفة وناعمة (Haptic Pulse)
  const triggerHaptic = useCallback(() => {
    try {
      if (typeof navigator !== 'undefined' && navigator.vibrate) {
        navigator.vibrate(10);
      }
    } catch {}
  }, []);

  // 3. دوال النقر اللمسي الفوري (0ms Instant Pointer Handlers)
  const handleNumpadPress = useCallback((val) => {
    triggerHaptic();
    const current = codeRef.current;
    if (current.length >= 10) return;
    const next = current + val;
    codeRef.current = next;
    setCode(next);
    onTypingStateChange?.(true);
  }, [onTypingStateChange, triggerHaptic]);

  const handleNumpadBackspace = useCallback(() => {
    triggerHaptic();
    const current = codeRef.current;
    const next = current.slice(0, -1);
    codeRef.current = next;
    setCode(next);
    onTypingStateChange?.(next.length > 0);
  }, [onTypingStateChange, triggerHaptic]);

  const handleNumpadClear = useCallback(() => {
    triggerHaptic();
    codeRef.current = '';
    setCode('');
    onTypingStateChange?.(false);
  }, [onTypingStateChange, triggerHaptic]);

  const handleFormSubmit = useCallback((e) => {
    if (e && e.preventDefault) e.preventDefault();
    triggerHaptic();
    const current = codeRef.current;
    if (!current || current.trim().length === 0) return;
    onSubmit?.(current.trim());
  }, [onSubmit, triggerHaptic]);

  // تنسيق قيمة العرض (تشفير كـ نقاط أو إظهار كأرقام)
  const displayValue = code
    ? (showPassword ? code : '● '.repeat(code.length).trim())
    : '';

  return (
    <div
      className="kiosk-form"
      style={{
        width: '100%',
        display: 'flex',
        flexDirection: 'column',
        gap: '1.25rem',
        animation: 'fadeIn 0.3s ease-out'
      }}
    >
      <div
        style={{
          fontSize: '3.4rem',
          textAlign: 'center',
          filter: 'drop-shadow(0 4px 10px rgba(0,0,0,0.08))'
        }}
      >
        🧑‍💼
      </div>
      <h2
        style={{
          textAlign: 'center',
          margin: 0,
          fontSize: '1.75rem',
          fontWeight: 800,
          fontFamily: 'Cairo, sans-serif',
          color: '#0f172a'
        }}
      >
        تسجيل الحضور والانصراف
      </h2>
      <p
        style={{
          textAlign: 'center',
          color: '#64748B',
          marginTop: '-8px',
          fontSize: '1rem',
          fontWeight: 500
        }}
      >
        يرجى إدخال كود الموظف عبر لوحة الأرقام أدناه
      </p>

      {/* حقل العرض الرقمي المشفر والمحمي من فتح كيبورد الهاتف */}
      <form
        onSubmit={handleFormSubmit}
        style={{ display: 'flex', flexDirection: 'column', gap: '1rem', width: '100%' }}
      >
        <div style={{ position: 'relative', width: '100%' }}>
          <input
            ref={inputRef}
            type="text"
            readOnly={true}
            inputMode="none"
            tabIndex={-1}
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            placeholder="أدخل كود الموظف..."
            className="kiosk-glass-input"
            value={displayValue}
            onPointerDown={(e) => {
              // حظر أي سلوك متصفح يحاول فتح الكيبورد عند لمس الشاشة
              e.preventDefault();
            }}
            style={{
              width: '100%',
              boxSizing: 'border-box',
              background: '#f8fafc',
              border: code ? '2px solid #10b981' : '2px solid #cbd5e1',
              borderRadius: '18px',
              padding: '1.1rem 3.5rem 1.1rem 1.5rem',
              fontSize: showPassword ? '1.75rem' : '1.85rem',
              fontWeight: 800,
              color: '#0f172a',
              textAlign: 'center',
              letterSpacing: showPassword ? '4px' : '6px',
              outline: 'none',
              direction: 'ltr',
              cursor: 'default',
              userSelect: 'none',
              WebkitUserSelect: 'none',
              boxShadow: code
                ? '0 0 0 4px rgba(16, 185, 129, 0.15), inset 0 2px 4px rgba(0,0,0,0.03)'
                : 'inset 0 2px 4px rgba(0,0,0,0.03)',
              transition: 'all 0.1s ease'
            }}
          />

          {/* زر إظهار/إخفاء الرمز */}
          {code.length > 0 && (
            <button
              type="button"
              onPointerDown={(e) => {
                e.preventDefault();
                setShowPassword((p) => !p);
              }}
              onClick={(e) => e.preventDefault()}
              style={{
                position: 'absolute',
                right: '14px',
                top: '50%',
                transform: 'translateY(-50%)',
                background: 'transparent',
                border: 'none',
                cursor: 'pointer',
                fontSize: '1.25rem',
                color: '#64748b',
                padding: '6px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                touchAction: 'manipulation'
              }}
              title={showPassword ? 'إخفاء الرمز' : 'إظهار الرمز'}
            >
              {showPassword ? '👁️' : '🔒'}
            </button>
          )}
        </div>

        {/* ── لوحة أرقام لمسية مدمجة وفورية 0ms (Instant Real-time Touch Numpad) ── */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(3, 1fr)',
            gap: '10px',
            width: '100%',
            maxWidth: '380px',
            margin: '0 auto',
            userSelect: 'none',
            WebkitUserSelect: 'none'
          }}
        >
          {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((digit) => (
            <button
              key={digit}
              type="button"
              onPointerDown={(e) => {
                e.preventDefault();
                handleNumpadPress(digit);
              }}
              onClick={(e) => e.preventDefault()}
              className="kiosk-numpad-btn"
              style={{
                background: '#ffffff',
                border: '1.5px solid #e2e8f0',
                borderRadius: '16px',
                padding: '14px 0',
                fontSize: '1.5rem',
                fontWeight: 800,
                color: '#1e293b',
                fontFamily: 'Cairo, sans-serif',
                cursor: 'pointer',
                boxShadow: '0 2px 6px rgba(0,0,0,0.04)',
                transition: 'transform 0.08s ease, background-color 0.08s ease',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                touchAction: 'manipulation'
              }}
            >
              {digit}
            </button>
          ))}

          {/* زر المسح السريع */}
          <button
            type="button"
            onPointerDown={(e) => {
              e.preventDefault();
              handleNumpadBackspace();
            }}
            onClick={(e) => e.preventDefault()}
            onDoubleClick={(e) => {
              e.preventDefault();
              handleNumpadClear();
            }}
            className="kiosk-numpad-btn kiosk-numpad-backspace"
            style={{
              background: '#f1f5f9',
              border: '1.5px solid #cbd5e1',
              borderRadius: '16px',
              padding: '14px 0',
              fontSize: '1.15rem',
              fontWeight: 700,
              color: '#475569',
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '4px',
              touchAction: 'manipulation',
              transition: 'transform 0.08s ease, background-color 0.08s ease'
            }}
            title="مسح رقم (نقر مزدوج للمسح بالكامل)"
          >
            <span>⌫</span>
            <span style={{ fontSize: '0.85rem' }}>مسح</span>
          </button>

          {/* الرقم صفر */}
          <button
            type="button"
            onPointerDown={(e) => {
              e.preventDefault();
              handleNumpadPress('0');
            }}
            onClick={(e) => e.preventDefault()}
            className="kiosk-numpad-btn"
            style={{
              background: '#ffffff',
              border: '1.5px solid #e2e8f0',
              borderRadius: '16px',
              padding: '14px 0',
              fontSize: '1.5rem',
              fontWeight: 800,
              color: '#1e293b',
              fontFamily: 'Cairo, sans-serif',
              cursor: 'pointer',
              boxShadow: '0 2px 6px rgba(0,0,0,0.04)',
              transition: 'transform 0.08s ease, background-color 0.08s ease',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              touchAction: 'manipulation'
            }}
          >
            0
          </button>

          {/* زر التأكيد والمتابعة السريعة */}
          <button
            type="submit"
            onPointerDown={(e) => {
              if (code) {
                e.preventDefault();
                handleFormSubmit(e);
              }
            }}
            className="kiosk-numpad-btn"
            disabled={!code}
            style={{
              background: code ? 'linear-gradient(135deg, #059669 0%, #10b981 100%)' : '#e2e8f0',
              color: code ? '#ffffff' : '#94a3b8',
              border: 'none',
              borderRadius: '16px',
              padding: '14px 0',
              fontSize: '1.15rem',
              fontWeight: 800,
              fontFamily: 'Cairo, sans-serif',
              cursor: code ? 'pointer' : 'not-allowed',
              boxShadow: code ? '0 4px 12px rgba(16, 185, 129, 0.35)' : 'none',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '4px',
              touchAction: 'manipulation',
              transition: 'transform 0.08s ease, background-color 0.08s ease'
            }}
          >
            <span>دخول</span>
            <span>➔</span>
          </button>
        </div>

        {/* زر إضافي عريض للمتابعة مع قارئ الباركود أو لوحة المفاتيح الخارجية */}
        <button
          type="submit"
          onPointerDown={(e) => {
            if (code) {
              e.preventDefault();
              handleFormSubmit(e);
            }
          }}
          className="kiosk-glass-submit"
          disabled={!code}
          style={{
            width: '100%',
            maxWidth: '380px',
            margin: '6px auto 0',
            background: code ? 'linear-gradient(135deg, #059669 0%, #10b981 100%)' : '#e2e8f0',
            color: code ? '#ffffff' : '#94a3b8',
            border: 'none',
            borderRadius: '18px',
            padding: '1.1rem 1.5rem',
            fontSize: '1.25rem',
            fontWeight: 800,
            fontFamily: 'Cairo, Tajawal, sans-serif',
            cursor: code ? 'pointer' : 'not-allowed',
            boxShadow: code ? '0 10px 25px -5px rgba(16, 185, 129, 0.4)' : 'none',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: '0.75rem',
            transition: 'transform 0.1s ease, background-color 0.1s ease'
          }}
        >
          متابعة لتسجيل البصمة ➔
        </button>
      </form>
    </div>
  );
}

export default memo(KioskPinInputSection);
