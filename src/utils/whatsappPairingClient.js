/**
 * أدوات مساعدة مشتركة للاقتران عبر رقم الهاتف (WhatsApp Pairing Code)
 */

export function isWhatsAppPendingPairingStatus(status) {
  return status === 'QR_READY' || status === 'PAIRING_CODE_READY';
}

export function formatPairingCode(code) {
  const clean = String(code || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!clean) return '';
  if (clean.length === 8) return `${clean.slice(0, 4)}-${clean.slice(4)}`;
  return clean;
}

export function normalizePhoneInputForPairing(rawPhone) {
  let clean = String(rawPhone || '').replace(/\D/g, '');
  if (!clean) return '';
  if (clean.startsWith('00')) clean = clean.replace(/^00+/, '');
  if (clean.startsWith('01') && clean.length === 11) {
    clean = '2' + clean;
  } else if (clean.startsWith('1') && clean.length === 10) {
    clean = '20' + clean;
  }
  return clean;
}

/**
 * طلب رمز اقتران برقم الهاتف من خادم الواتساب أو جسر Electron
 */
export async function requestSessionPairingCode({
  serverUrl,
  sessionId = 'hr_main',
  phone,
  forceReset = false,
  useDesktopIpc = false,
  customRequestFn = null
}) {
  const cleanPhone = normalizePhoneInputForPairing(phone);
  if (!cleanPhone || cleanPhone.length < 8 || cleanPhone.length > 15) {
    return {
      success: false,
      error: 'يرجى إدخال رقم هاتف صحيح مع رمز الدولة (مثال: 01012345678 أو 201012345678).'
    };
  }

  if (typeof customRequestFn === 'function') {
    return await customRequestFn({ phone: cleanPhone, sessionId, forceReset });
  }

  if (
    useDesktopIpc &&
    typeof window !== 'undefined' &&
    typeof window.desktopAPI?.requestWhatsAppPairingCode === 'function'
  ) {
    try {
      const ipcRes = await window.desktopAPI.requestWhatsAppPairingCode({
        sessionId,
        phone: cleanPhone,
        forceReset
      });
      if (ipcRes && (ipcRes.success || ipcRes.pairingCode)) {
        return ipcRes;
      }
      if (ipcRes?.error) {
        return ipcRes;
      }
    } catch {
      // fallback to HTTP request
    }
  }

  const base = String(serverUrl || '').trim().replace(/\/+$/, '');
  if (!base) {
    return { success: false, error: 'عنوان خادم الواتساب غير محدد.' };
  }

  const endpoint = base.endsWith('/api')
    ? `${base}/pair-code?sessionId=${encodeURIComponent(sessionId)}`
    : `${base}/api/pair-code?sessionId=${encodeURIComponent(sessionId)}`;

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'bypass-tunnel-reminder': 'true',
      'x-session-id': sessionId
    },
    body: JSON.stringify({
      sessionId,
      phone: cleanPhone,
      forceReset: Boolean(forceReset)
    }),
    signal: AbortSignal.timeout(22000)
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok || data?.success === false) {
    return {
      success: false,
      error: data?.error || `فشل طلب رمز الاقتران (HTTP ${res.status})`
    };
  }

  return {
    success: true,
    ...data,
    pairingCode: data.pairingCode || '',
    pairingCodeFormatted: data.pairingCodeFormatted || formatPairingCode(data.pairingCode),
    pairingPhone: data.pairingPhone || cleanPhone
  };
}
