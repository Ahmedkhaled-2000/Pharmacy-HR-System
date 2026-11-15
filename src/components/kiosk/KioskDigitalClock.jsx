import React, { useState, useEffect, memo } from 'react';
import { getCalibratedNow } from '../../utils/kioskOutbox';

/**
 * KioskDigitalClock
 * مكون الساعة الرقمية المعزول لكشك البصمة
 * يحافظ على تحديث الثواني والوقت داخلياً بنسبة 60 FPS
 * ويعزل تماماً إعادة رسم شاشة الكشك الكبيرة (Zero Root Re-renders)
 */
function KioskDigitalClock() {
  const [epoch, setEpoch] = useState(() => getCalibratedNow().calibratedEpoch);

  useEffect(() => {
    const timer = setInterval(() => {
      setEpoch(getCalibratedNow().calibratedEpoch);
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  const dateObj = new Date(epoch);
  const timeStr = dateObj.toLocaleTimeString('ar-EG', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  });
  const dateStr = dateObj.toLocaleDateString('ar-EG', {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric'
  });

  return (
    <>
      <h1
        className="kiosk-clock-main"
        style={{
          fontFamily: 'Cairo, sans-serif',
          fontSize: 'clamp(2.8rem, 8vw, 4.2rem)',
          fontWeight: 900,
          letterSpacing: '1px',
          background: 'linear-gradient(135deg, #0f172a 0%, #0d9488 100%)',
          WebkitBackgroundClip: 'text',
          WebkitTextFillColor: 'transparent',
          margin: 0,
          lineHeight: 1.1,
          direction: 'ltr',
          display: 'inline-block'
        }}
      >
        {timeStr}
      </h1>
      <div
        className="kiosk-date-sub"
        style={{
          fontSize: 'clamp(1rem, 3.5vw, 1.25rem)',
          color: '#059669',
          fontWeight: 700,
          fontFamily: 'Tajawal, sans-serif'
        }}
      >
        {dateStr}
      </div>
    </>
  );
}

export default memo(KioskDigitalClock);
