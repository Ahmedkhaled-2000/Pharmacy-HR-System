import React, { useState, useEffect } from 'react';
import { QrCode, Smartphone, Copy, Check, RefreshCw, KeyRound, Clock, AlertCircle } from 'lucide-react';
import { formatPairingCode } from '../../utils/whatsappPairingClient';

const THEME_STYLES = {
  amber: {
    containerBg: '#ffffff',
    containerBorder: '2px dashed #f59e0b',
    containerShadow: '0 6px 20px rgba(245, 158, 11, 0.12)',
    titleColor: '#b45309',
    subtitleColor: '#64748b',
    tabTrackBg: '#fef3c7',
    tabActiveBg: '#d97706',
    tabActiveText: '#ffffff',
    tabInactiveText: '#92400e',
    cardBg: '#fffbeb',
    cardBorder: '1px solid #fde68a',
    codeBg: '#ffffff',
    codeBorder: '2px solid #f59e0b',
    codeText: '#0f172a',
    btnPrimaryBg: 'linear-gradient(135deg, #d97706 0%, #f59e0b 100%)',
    btnPrimaryText: '#ffffff',
    inputBg: '#ffffff',
    inputBorder: '1.5px solid #fcd34d',
    inputText: '#0f172a',
    guideBg: '#fffbeb',
    guideText: '#78350f'
  },
  emerald: {
    containerBg: 'linear-gradient(135deg, #f0fdf4 0%, #ffffff 100%)',
    containerBorder: '2px dashed #059669',
    containerShadow: '0 6px 20px rgba(5, 150, 105, 0.10)',
    titleColor: '#065f46',
    subtitleColor: '#475569',
    tabTrackBg: '#dcfce7',
    tabActiveBg: '#059669',
    tabActiveText: '#ffffff',
    tabInactiveText: '#065f46',
    cardBg: '#f0fdf4',
    cardBorder: '1px solid #bbf7d0',
    codeBg: '#ffffff',
    codeBorder: '2px solid #10b981',
    codeText: '#064e3b',
    btnPrimaryBg: 'linear-gradient(135deg, #059669 0%, #10b981 100%)',
    btnPrimaryText: '#ffffff',
    inputBg: '#ffffff',
    inputBorder: '1.5px solid #6ee7b7',
    inputText: '#0f172a',
    guideBg: '#ecfdf5',
    guideText: '#065f46'
  },
  dark: {
    containerBg: 'rgba(15, 23, 42, 0.85)',
    containerBorder: '1.5px solid rgba(56, 189, 248, 0.35)',
    containerShadow: '0 8px 30px rgba(0,0,0,0.45)',
    titleColor: '#ffffff',
    subtitleColor: '#94a3b8',
    tabTrackBg: 'rgba(30, 41, 59, 0.9)',
    tabActiveBg: '#0284c7',
    tabActiveText: '#ffffff',
    tabInactiveText: '#cbd5e1',
    cardBg: 'rgba(30, 41, 59, 0.7)',
    cardBorder: '1px solid rgba(148, 163, 184, 0.25)',
    codeBg: '#0f172a',
    codeBorder: '2px solid #38bdf8',
    codeText: '#38bdf8',
    btnPrimaryBg: 'linear-gradient(135deg, #0284c7 0%, #0ea5e9 100%)',
    btnPrimaryText: '#ffffff',
    inputBg: '#0f172a',
    inputBorder: '1.5px solid rgba(56, 189, 248, 0.45)',
    inputText: '#ffffff',
    guideBg: 'rgba(15, 23, 42, 0.65)',
    guideText: '#cbd5e1'
  }
};

/**
 * مكوّن الاقتران الموحد: يدعم التبديل بين مسح QR والربط برقم الهاتف (رمز الأمان 8 خانات)
 */
export default function WhatsAppPairingBox({
  status = '',
  qrCodeDataUrl = '',
  pairingCode = '',
  pairingCodeFormatted = '',
  pairingPhone = '',
  pairingExpiresAt = null,
  onRequestPairingCode,
  onRefreshQr,
  isActionLoading = false,
  title = 'ربط هاتف الواتساب بالمنظومة',
  subtitle = '',
  theme = 'amber',
  compact = false,
  showToast
}) {
  const palette = THEME_STYLES[theme] || THEME_STYLES.amber;
  const [mode, setMode] = useState(status === 'PAIRING_CODE_READY' || pairingCode ? 'phone' : 'qr');
  const [phoneInput, setPhoneInput] = useState(pairingPhone || '');
  const [isRequestingCode, setIsRequestingCode] = useState(false);
  const [localError, setLocalError] = useState('');
  const [localPairing, setLocalPairing] = useState(null);
  const [copiedCode, setCopiedCode] = useState(false);
  const [secondsLeft, setSecondsLeft] = useState(0);

  // مزامنة الحالة عند وصول رمز اقتران من الخادم
  useEffect(() => {
    if (status === 'PAIRING_CODE_READY' && pairingCode) {
      setMode('phone');
      setLocalPairing({
        pairingCode,
        pairingCodeFormatted: pairingCodeFormatted || formatPairingCode(pairingCode),
        pairingPhone: pairingPhone || '',
        pairingExpiresAt: pairingExpiresAt || null
      });
      if (pairingPhone && !phoneInput) {
        setPhoneInput(pairingPhone);
      }
    } else if (status === 'QR_READY' && !pairingCode && !isRequestingCode) {
      setLocalPairing(null);
    } else if (status === 'CONNECTED') {
      setLocalPairing(null);
      setLocalError('');
    }
  }, [status, pairingCode, pairingCodeFormatted, pairingPhone, pairingExpiresAt, isRequestingCode, phoneInput]);

  const effectivePairingCode = pairingCode || localPairing?.pairingCode || '';
  const effectiveFormatted = pairingCodeFormatted || localPairing?.pairingCodeFormatted || formatPairingCode(effectivePairingCode);
  const effectivePhone = pairingPhone || localPairing?.pairingPhone || '';
  const effectiveExpiresAt = pairingExpiresAt || localPairing?.pairingExpiresAt || null;

  // عداد تنازلي لصلاحية رمز الاقتران
  useEffect(() => {
    if (!effectivePairingCode || !effectiveExpiresAt) {
      setSecondsLeft(0);
      return;
    }
    const updateRemaining = () => {
      const rem = Math.max(0, Math.floor((effectiveExpiresAt - Date.now()) / 1000));
      setSecondsLeft(rem);
    };
    updateRemaining();
    const timer = setInterval(updateRemaining, 1000);
    return () => clearInterval(timer);
  }, [effectivePairingCode, effectiveExpiresAt]);

  const handleSubmitPhonePairing = async (e) => {
    if (e?.preventDefault) e.preventDefault();
    setLocalError('');
    if (!phoneInput.trim()) {
      setLocalError('يرجى إدخال رقم الهاتف أولاً (مثال: 01012345678).');
      return;
    }
    if (typeof onRequestPairingCode !== 'function') {
      setLocalError('خدمة الربط برقم الهاتف غير مفعلة لهذه الشاشة.');
      return;
    }

    setIsRequestingCode(true);
    try {
      const res = await onRequestPairingCode(phoneInput.trim());
      if (res && res.success !== false && res.pairingCode) {
        setLocalPairing({
          pairingCode: res.pairingCode,
          pairingCodeFormatted: res.pairingCodeFormatted || formatPairingCode(res.pairingCode),
          pairingPhone: res.pairingPhone || phoneInput.trim(),
          pairingExpiresAt: res.pairingExpiresAt || (Date.now() + 180000)
        });
        showToast?.('🔑 تم إصدار رمز الاقتران! أدخل الرمز في تطبيق واتساب على هاتفك.');
      } else {
        const errMsg = res?.error || 'تعذر توليد رمز الاقتران برقم الهاتف.';
        setLocalError(errMsg);
        showToast?.(`⚠️ ${errMsg}`);
      }
    } catch (err) {
      const errMsg = err?.message || 'حدث خطأ أثناء طلب رمز الاقتران.';
      setLocalError(errMsg);
      showToast?.(`⚠️ ${errMsg}`);
    } finally {
      setIsRequestingCode(false);
    }
  };

  const handleCopyCode = async () => {
    const textToCopy = effectivePairingCode || effectiveFormatted.replace(/-/g, '');
    if (!textToCopy) return;
    try {
      await navigator.clipboard.writeText(textToCopy);
      setCopiedCode(true);
      showToast?.('📋 تم نسخ رمز الاقتران!');
      setTimeout(() => setCopiedCode(false), 2000);
    } catch { }
  };

  const handleSwitchToQr = () => {
    setMode('qr');
    setLocalError('');
    if (status === 'PAIRING_CODE_READY' && typeof onRefreshQr === 'function') {
      onRefreshQr();
    }
  };

  const qrSize = compact ? '190px' : '220px';
  const remMins = Math.floor(secondsLeft / 60);
  const remSecs = String(secondsLeft % 60).padStart(2, '0');

  return (
    <div style={{
      background: palette.containerBg,
      border: palette.containerBorder,
      borderRadius: '16px',
      padding: compact ? '16px' : '22px',
      marginBottom: compact ? '0' : '22px',
      textAlign: 'center',
      boxShadow: palette.containerShadow
    }}>
      {/* ── رأس البطاقة ومبدّل طريقة الاقتران ── */}
      <h3 style={{ margin: '0 0 6px 0', color: palette.titleColor, fontSize: compact ? '15px' : '17px', fontWeight: 800 }}>
        {mode === 'phone' ? '🔑 ربط هاتف الواتساب برقم الهاتف (رمز الأمان)' : `📱 ${title}`}
      </h3>
      {subtitle && (
        <p style={{ color: palette.subtitleColor, fontSize: '12.5px', margin: '0 0 12px 0' }}>
          {subtitle}
        </p>
      )}

      <div style={{
        display: 'inline-flex',
        background: palette.tabTrackBg,
        padding: '4px',
        borderRadius: '12px',
        gap: '4px',
        marginBottom: '16px',
        flexWrap: 'wrap',
        justifyContent: 'center'
      }}>
        <button
          type="button"
          onClick={handleSwitchToQr}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '6px',
            padding: '7px 14px',
            borderRadius: '9px',
            border: 'none',
            cursor: 'pointer',
            fontSize: '12.5px',
            fontWeight: 800,
            background: mode === 'qr' ? palette.tabActiveBg : 'transparent',
            color: mode === 'qr' ? palette.tabActiveText : palette.tabInactiveText,
            transition: 'all 0.2s ease'
          }}
        >
          <QrCode size={15} />
          <span>مسح رمز QR</span>
        </button>

        <button
          type="button"
          onClick={() => { setMode('phone'); setLocalError(''); }}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '6px',
            padding: '7px 14px',
            borderRadius: '9px',
            border: 'none',
            cursor: 'pointer',
            fontSize: '12.5px',
            fontWeight: 800,
            background: mode === 'phone' ? palette.tabActiveBg : 'transparent',
            color: mode === 'phone' ? palette.tabActiveText : palette.tabInactiveText,
            transition: 'all 0.2s ease'
          }}
        >
          <Smartphone size={15} />
          <span>الربط برقم الهاتف (رمز الأمان)</span>
        </button>
      </div>

      {/* ── الوضع الأول: مسح رمز QR ── */}
      {mode === 'qr' ? (
        <div>
          <p style={{ color: palette.subtitleColor, fontSize: '12.5px', margin: '0 0 14px 0' }}>
            افتح WhatsApp ➔ الأجهزة المرتبطة (Linked Devices) ➔ ربط جهاز ووجّه الكاميرا نحو الرمز:
          </p>
          <div style={{
            display: 'inline-block',
            background: '#ffffff',
            padding: '10px',
            borderRadius: '12px',
            border: '1px solid #e2e8f0'
          }}>
            {qrCodeDataUrl ? (
              <img src={qrCodeDataUrl} alt="WhatsApp QR Code" style={{ width: qrSize, height: qrSize, display: 'block', borderRadius: '6px' }} />
            ) : (
              <div style={{ width: qrSize, height: qrSize, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '8px', color: '#64748b' }}>
                <RefreshCw size={26} className="animate-spin" />
                <span style={{ fontSize: '12.5px', fontWeight: 700 }}>جاري تجهيز رمز الـ QR...</span>
              </div>
            )}
          </div>
          {typeof onRefreshQr === 'function' && (
            <div style={{ marginTop: '12px' }}>
              <button
                type="button"
                disabled={isActionLoading}
                onClick={onRefreshQr}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  padding: '6px 14px',
                  borderRadius: '8px',
                  border: palette.cardBorder,
                  background: theme === 'dark' ? 'rgba(30,41,59,0.9)' : '#ffffff',
                  color: palette.titleColor,
                  fontSize: '12px',
                  fontWeight: 800,
                  cursor: isActionLoading ? 'not-allowed' : 'pointer'
                }}
              >
                <RefreshCw size={13} className={isActionLoading ? 'animate-spin' : ''} />
                <span>تجديد رمز الـ QR</span>
              </button>
            </div>
          )}
        </div>
      ) : (
        /* ── الوضع الثاني: الربط برقم الهاتف وإصدار رمز الأمان (8 خانات) ── */
        <div style={{ maxWidth: '520px', margin: '0 auto' }}>
          <form onSubmit={handleSubmitPhonePairing} style={{
            display: 'flex',
            gap: '8px',
            flexWrap: 'wrap',
            justifyContent: 'center',
            marginBottom: '12px'
          }}>
            <input
              type="tel"
              dir="ltr"
              value={phoneInput}
              onChange={(e) => setPhoneInput(e.target.value)}
              placeholder="01012345678 أو 201012345678"
              disabled={isRequestingCode || isActionLoading}
              style={{
                flex: '1 1 220px',
                minWidth: '200px',
                padding: '10px 14px',
                borderRadius: '10px',
                border: palette.inputBorder,
                background: palette.inputBg,
                color: palette.inputText,
                fontSize: '14px',
                fontWeight: 700,
                textAlign: 'center',
                outline: 'none'
              }}
            />
            <button
              type="submit"
              disabled={isRequestingCode || isActionLoading}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '7px',
                padding: '10px 18px',
                borderRadius: '10px',
                border: 'none',
                background: palette.btnPrimaryBg,
                color: palette.btnPrimaryText,
                fontSize: '13px',
                fontWeight: 800,
                cursor: (isRequestingCode || isActionLoading) ? 'not-allowed' : 'pointer',
                opacity: (isRequestingCode || isActionLoading) ? 0.75 : 1,
                whiteSpace: 'nowrap'
              }}
            >
              {isRequestingCode ? <RefreshCw size={15} className="animate-spin" /> : <KeyRound size={15} />}
              <span>{isRequestingCode ? 'جاري إصدار الرمز...' : (effectivePairingCode ? 'طلب رمز جديد' : 'إرسال طلب الاقتران')}</span>
            </button>
          </form>

          <div style={{ fontSize: '11.5px', color: palette.subtitleColor, marginBottom: '14px' }}>
            أدخل رقم واتساب الهاتف المطلوب ربطه (يدعم أرقام مصر مباشرة مثل <span dir="ltr">010...</span> أو أي رقم دولي بمفتاح الدولة).
          </div>

          {localError && (
            <div style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '6px',
              padding: '9px 12px',
              borderRadius: '10px',
              background: '#fef2f2',
              border: '1px solid #fecaca',
              color: '#dc2626',
              fontSize: '12px',
              fontWeight: 700,
              marginBottom: '14px'
            }}>
              <AlertCircle size={15} />
              <span>{localError}</span>
            </div>
          )}

          {effectivePairingCode && (
            <div style={{
              background: palette.cardBg,
              border: palette.cardBorder,
              borderRadius: '14px',
              padding: '16px',
              marginBottom: '12px'
            }}>
              <div style={{ fontSize: '12px', fontWeight: 800, color: palette.titleColor, marginBottom: '8px' }}>
                🔐 رمز الأمان الخاص بالرقم <span dir="ltr">+{effectivePhone}</span>:
              </div>

              <div style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '12px',
                background: palette.codeBg,
                border: palette.codeBorder,
                borderRadius: '12px',
                padding: '10px 20px',
                marginBottom: '10px',
                flexWrap: 'wrap',
                justifyContent: 'center'
              }}>
                <span
                  dir="ltr"
                  style={{
                    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
                    fontSize: compact ? '24px' : '28px',
                    fontWeight: 900,
                    letterSpacing: '0.18em',
                    color: palette.codeText,
                    userSelect: 'all'
                  }}
                >
                  {effectiveFormatted}
                </span>

                <button
                  type="button"
                  onClick={handleCopyCode}
                  title="نسخ رمز الاقتران"
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '4px',
                    padding: '6px 10px',
                    borderRadius: '8px',
                    border: palette.cardBorder,
                    background: theme === 'dark' ? 'rgba(56,189,248,0.15)' : '#f8fafc',
                    color: palette.titleColor,
                    fontSize: '11.5px',
                    fontWeight: 800,
                    cursor: 'pointer'
                  }}
                >
                  {copiedCode ? <Check size={14} /> : <Copy size={14} />}
                  <span>{copiedCode ? 'تم النسخ' : 'نسخ'}</span>
                </button>
              </div>

              {secondsLeft > 0 && (
                <div style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '5px',
                  fontSize: '11.5px',
                  fontWeight: 700,
                  color: secondsLeft <= 30 ? '#dc2626' : palette.subtitleColor,
                  marginBottom: '10px'
                }}>
                  <Clock size={13} />
                  <span>صالح لمدة {remMins}:{remSecs}</span>
                </div>
              )}

              <div style={{
                background: palette.guideBg,
                borderRadius: '10px',
                padding: '10px 14px',
                textAlign: 'right',
                fontSize: '12px',
                lineHeight: 1.75,
                color: palette.guideText,
                border: palette.cardBorder
              }}>
                <div>1. سيصلك إشعار فوري على تطبيق <strong>WhatsApp</strong> في هاتفك بعنوان <strong>"أدخل الرمز لربط جهاز جديد"</strong>.</div>
                <div>2. أو افتح <strong>WhatsApp ➔ الأجهزة المرتبطة ➔ ربط جهاز ➔ الربط برقم الهاتف بدلاً من ذلك</strong>.</div>
                <div>3. أدخل رمز الأمان الظاهر بالأعلى داخل هاتفك وسيتم الاتصال تلقائياً خلال ثوانٍ.</div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
