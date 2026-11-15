import React, { useState, useEffect, useRef, useCallback } from 'react';
import { normalizeDigits } from '../../utils/formatters';

/**
 * ⚡ KioskPinInputSection
 * مكون إدخال كود الموظف المعزول فائق الأداء (Zero Re-render PIN Engine)
 * 
 * المزايا الهندسية:
 * 1. عزل كود الإدخال وحركات المفاتيح تماماً داخل هذا المكون، مما يمنع إعادة رسم الشجرة الضخمة (3400+ سطر) عند كل ضغطة مفتاح
 * 2. تفعيل inputMode="numeric" لاستدعاء لوحة الأرقام الفورية في أندرويد وiOS دون تشغيل قواميس التصحيح الإملائي الثقيلة
 * 3. لوحة أرقام لمسية مدمجة (Integrated Touch Numpad) للأجهزة اللوحية والكشك بنقرة واحدة و 0ms تأخير
 * 4. تأجيل التركيز (Deferred Soft Focus) بفاصل 300ms لمنع تجمد المتصفح أثناء الرسم الأولي
 */
function KioskPinInputSection({ onSubmit, onTypingStateChange, resetSignal }) {
  const [code, setCode] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const inputRef = useRef(null);

  // إعادة ضبط الكود عند تلقي إشارة من المكون الأب
  useEffect(() => {
    setCode('');
    onTypingStateChange?.(false);
  }, [resetSignal, onTypingStateChange]);

  // تركيز ناعم ومؤجل بعد استقرار عناصر الشاشة لتفادي أي ارتداد أو تعليق عند الإقلاع
  useEffect(() => {
    const timer = setTimeout(() => {
      try {
        if (inputRef.current) {
          inputRef.current.focus({ preventScroll: true });
        }
      } catch {}
    }, 350);
    return () => clearTimeout(timer);
  }, []);

  const handleInputChange = (e) => {
    const rawVal = e.target.value;
    const clean = normalizeDigits(rawVal).replace(/\D/g, '');
    setCode(clean);
    onTypingStateChange?.(clean.length > 0);
  };

  const handleFormSubmit = (e) => {
    if (e && e.preventDefault) e.preventDefault();
    if (!code || code.trim().length === 0) return;
    onSubmit?.(code.trim());
  };

  const handleNumpadPress = useCallback((val) => {
    setCode((prev) => {
      if (prev.length >= 10) return prev;
      const next = prev + val;
      onTypingStateChange?.(next.length > 0);
      return next;
    });
  }, [onTypingStateChange]);

  const handleNumpadBackspace = useCallback(() => {
    setCode((prev) => {
      const next = prev.slice(0, -1);
      onTypingStateChange?.(next.length > 0);
      return next;
    });
  }, [onTypingStateChange]);

  const handleNumpadClear = useCallback(() => {
    setCode('');
    onTypingStateChange?.(false);
  }, [onTypingStateChange]);

  return (
    <div className="kiosk-form" style={{ width: '100%', display: 'flex', flexDirection: 'column', gap: '1.25rem', animation: 'fadeIn 0.3s ease-out' }}>
      <div style={{ fontSize: '3.4rem', textAlign: 'center', filter: 'drop-shadow(0 4px 10px rgba(0,0,0,0.08))' }}>
        🧑‍💼
      </div>
      <h2 style={{ textAlign: 'center', margin: 0, fontSize: '1.75rem', fontWeight: 800, fontFamily: 'Cairo, sans-serif', color: '#0f172a' }}>
        تسجيل الحضور والانصراف
      </h2>
      <p style={{ textAlign: 'center', color: '#64748B', marginTop: '-8px', fontSize: '1rem', fontWeight: 500 }}>
        يرجى إدخال كود الموظف عبر لوحة الأرقام أو الكيبورد
      </p>

      {/* حقل الإدخال الرقمي السريع */}
      <form onSubmit={handleFormSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '1rem', width: '100%' }}>
        <div style={{ position: 'relative', width: '100%' }}>
          <input
            ref={inputRef}
            type={showPassword ? 'text' : 'password'}
            inputMode="numeric"
            pattern="[0-9]*"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            placeholder="أدخل كود الموظف..."
            className="kiosk-glass-input"
            value={code}
            onChange={handleInputChange}
            style={{
              width: '100%',
              boxSizing: 'border-box',
              background: '#f8fafc',
              border: '2px solid #cbd5e1',
              borderRadius: '18px',
              padding: '1.1rem 3.5rem 1.1rem 1.5rem',
              fontSize: '1.6rem',
              fontWeight: 800,
              color: '#0f172a',
              textAlign: 'center',
              letterSpacing: showPassword ? '4px' : '8px',
              outline: 'none',
              direction: 'ltr',
              boxShadow: 'inset 0 2px 4px rgba(0,0,0,0.03)'
            }}
          />
          {code.length > 0 && (
            <button
              type="button"
              onClick={() => setShowPassword(p => !p)}
              style={{
                position: 'absolute',
                right: '14px',
                top: '50%',
                transform: 'translateY(-50%)',
                background: 'transparent',
                border: 'none',
                cursor: 'pointer',
                fontSize: '1.2rem',
                color: '#64748b',
                padding: '6px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center'
              }}
              title={showPassword ? 'إخفاء الرمز' : 'إظهار الرمز'}
            >
              {showPassword ? '👁️' : '🔒'}
            </button>
          )}
        </div>

        {/* ── لوحة أرقام لمسية مدمجة وشديدة السلاسة (Instant 0ms Touch Numpad) ── */}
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
              onClick={() => handleNumpadPress(digit)}
              className="kiosk-numpad-btn"
              style={{
                background: '#ffffff',
                border: '1.5px solid #e2e8f0',
                borderRadius: '16px',
                padding: '14px 0',
                fontSize: '1.45rem',
                fontWeight: 800,
                color: '#1e293b',
                fontFamily: 'Cairo, sans-serif',
                cursor: 'pointer',
                boxShadow: '0 2px 6px rgba(0,0,0,0.04)',
                transition: 'all 0.1s ease',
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
            onClick={handleNumpadBackspace}
            onDoubleClick={handleNumpadClear}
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
              touchAction: 'manipulation'
            }}
            title="مسح رقم (نقر مزدوج للمسح بالكامل)"
          >
            <span>⌫</span>
            <span style={{ fontSize: '0.85rem' }}>مسح</span>
          </button>

          {/* الرقم صفر */}
          <button
            type="button"
            onClick={() => handleNumpadPress('0')}
            className="kiosk-numpad-btn"
            style={{
              background: '#ffffff',
              border: '1.5px solid #e2e8f0',
              borderRadius: '16px',
              padding: '14px 0',
              fontSize: '1.45rem',
              fontWeight: 800,
              color: '#1e293b',
              fontFamily: 'Cairo, sans-serif',
              cursor: 'pointer',
              boxShadow: '0 2px 6px rgba(0,0,0,0.04)',
              transition: 'all 0.1s ease',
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
            className="kiosk-numpad-btn"
            disabled={!code}
            style={{
              background: code ? 'linear-gradient(135deg, #059669 0%, #10b981 100%)' : '#e2e8f0',
              color: code ? '#ffffff' : '#94a3b8',
              border: 'none',
              borderRadius: '16px',
              padding: '14px 0',
              fontSize: '1.1rem',
              fontWeight: 800,
              fontFamily: 'Cairo, sans-serif',
              cursor: code ? 'pointer' : 'not-allowed',
              boxShadow: code ? '0 4px 12px rgba(16, 185, 129, 0.35)' : 'none',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '4px',
              touchAction: 'manipulation'
            }}
          >
            <span>دخول</span>
            <span>➔</span>
          </button>
        </div>

        {/* زر إضافي عريض للمتابعة مع قارئ الباركود أو لوحة المفاتيح الخارجية */}
        <button
          type="submit"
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
            transition: 'all 0.15s ease'
          }}
        >
          متابعة لتسجيل البصمة ➔
        </button>
      </form>
    </div>
  );
}

export default React.memo(KioskPinInputSection);
