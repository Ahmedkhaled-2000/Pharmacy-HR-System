/**
 * src/utils/systemUrlHelper.js
 * مزود وموحد الروابط العامة للمنظومة (Public System URL Resolver & Clipboard Formatter)
 * 
 * يضمن دائماً أنه عند نسخ أي رابط داخل تطبيق سطح المكتب (Windows Electron) أو بيئة المتصفح (HTTP/HTTPS)
 * يضمن دائماً أنه عند نسخ أي رابط داخل تطبيق سطح المكتب (Windows Electron) أو بيئة المتصفح (HTTP/HTTPS)
 * يتم نسخ الرابط العام الحي الرسمي للمنظومة (https://pharmasystem.net) بدلاً من الروابط المحلية أو النطاقات القديمة.
 */

export const DEFAULT_PRODUCTION_URL = 'https://pharmasystem.net';

// تنظيف فوري واستباقي لأي قيم قديمة مخزنة في المتصفح للنطاقات أو الإيبيهات السابقة
try {
  if (typeof localStorage !== 'undefined') {
    const legacyPattern = /apexthunder\.com|172\.20\.10\.3|vercel\.app|63\.183\.147\.199|63-183-147-199|169\.58\.214\.20|169-58-214-20\.sslip\.io|pharmacore\.site/i;
    const saved = localStorage.getItem('pharmacy_system_url');
    if (saved && legacyPattern.test(saved)) {
      localStorage.setItem('pharmacy_system_url', DEFAULT_PRODUCTION_URL);
    }
    const localGmail = localStorage.getItem('pharmacy_gmail_config');
    if (localGmail && legacyPattern.test(localGmail)) {
      localStorage.setItem(
        'pharmacy_gmail_config',
        localGmail
          .replace(/https?:\/\/(?:63\.183\.147\.199|63-183-147-199\.sslip\.io|169\.58\.214\.20|169-58-214-20\.sslip\.io|(?:[a-z0-9-]+\.)?pharmacore\.site)(?::\d+)?/gi, DEFAULT_PRODUCTION_URL)
          .replace(/https?:\/\/[^"'\s]*apexthunder\.com/gi, DEFAULT_PRODUCTION_URL)
      );
    }
    for (const waKey of ['PHARMACY_DEVICE_WA_URL', 'pharmacy_wa_server_url']) {
      const savedWa = localStorage.getItem(waKey);
      if (savedWa && legacyPattern.test(savedWa)) {
        localStorage.setItem(waKey, `${DEFAULT_PRODUCTION_URL}/whatsapp`);
      }
    }
  }
} catch {}

/**
 * فحص ما إذا كان الرابط أو النطاق محلياً أو قديماً
 */
export function isLocalOrDesktopUrl(url) {
  if (!url || typeof url !== 'string') return false;
  const trimmed = url.trim().toLowerCase();
  return (
    trimmed.startsWith('app://') ||
    trimmed.startsWith('file://') ||
    trimmed.startsWith('electron://') ||
    trimmed.includes('localhost') ||
    trimmed.includes('127.0.0.1') ||
    trimmed.includes('0.0.0.0') ||
    trimmed.includes('apexthunder.com') ||
    trimmed.includes('172.20.10.3') ||
    trimmed.includes('63.183.147.199') ||
    trimmed.includes('63-183-147-199') ||
    trimmed.includes('169.58.214.20') ||
    trimmed.includes('169-58-214-20') ||
    trimmed.includes('pharmacore.site') ||
    trimmed.includes('pharmacy-hr-system.vercel.app')
  );
}

/**
 * فحص هل نحن داخل تطبيق سطح المكتب Electron
 */
export function isElectronDesktop() {
  if (typeof window === 'undefined') return false;
  if (window.desktopAPI?.isDesktop) return true;
  if (window.location?.protocol === 'app:' || window.location?.protocol === 'file:') return true;
  if (typeof navigator !== 'undefined' && navigator.userAgent && navigator.userAgent.toLowerCase().includes('electron')) {
    return true;
  }
  return false;
}

/**
 * جلب النطاق العام الرسمي المعتمد للمنظومة (VPS)
 */
export function getPublicSystemOrigin(stateOrConfig = null) {
  // 1. فحص الإعدادات المباشرة في كائن الحالة (state)
  const stateSystemUrl = 
    stateOrConfig?.orgSettings?.systemUrl ||
    stateOrConfig?.orgSettings?.gmailConfig?.systemUrl ||
    stateOrConfig?.systemUrl;

  if (stateSystemUrl && typeof stateSystemUrl === 'string') {
    const trimmed = stateSystemUrl.trim().replace(/\/+$/, '');
    if (trimmed.startsWith('http') && !isLocalOrDesktopUrl(trimmed) && !trimmed.includes('apexthunder.com')) {
      return trimmed;
    }
  }

  // 2. فحص التخزين المحلي الآمن (localStorage)
  try {
    if (typeof localStorage !== 'undefined') {
      const savedSystemUrl = localStorage.getItem('pharmacy_system_url');
      if (savedSystemUrl && typeof savedSystemUrl === 'string') {
        const trimmed = savedSystemUrl.trim().replace(/\/+$/, '');
        if (trimmed.startsWith('http') && !isLocalOrDesktopUrl(trimmed) && !trimmed.includes('apexthunder.com')) {
          return trimmed;
        }
      }

      const localGmail = JSON.parse(localStorage.getItem('pharmacy_gmail_config') || '{}');
      if (localGmail?.systemUrl && typeof localGmail.systemUrl === 'string') {
        const trimmed = localGmail.systemUrl.trim().replace(/\/+$/, '');
        if (trimmed.startsWith('http') && !isLocalOrDesktopUrl(trimmed) && !trimmed.includes('apexthunder.com')) {
          return trimmed;
        }
      }
    }
  } catch {}

  // 3. فحص نطاق المتصفح المباشر (مع استبعاد apexthunder و Electron)
  if (typeof window !== 'undefined' && window.location?.origin) {
    const origin = window.location.origin;
    if (
      !isElectronDesktop() &&
      origin &&
      origin !== 'null' &&
      !isLocalOrDesktopUrl(origin) &&
      !origin.includes('apexthunder.com')
    ) {
      try {
        localStorage.setItem('pharmacy_system_url', origin);
      } catch {}
      return origin.replace(/\/+$/, '');
    }
  }

  // 4. خادم الـ VPS المركزي المعتمد
  return DEFAULT_PRODUCTION_URL;
}

/**
 * تطهير واستبدال أي نطاقات قديمة فورياً بالنطاق الرسمي للـ VPS
 */
export function sanitizeSystemUrl(text) {
  if (!text || typeof text !== 'string') return text;
  const publicOrigin = getPublicSystemOrigin();
  return text
    .replace(/https?:\/\/63\.183\.147\.199(:\d+)?/gi, publicOrigin)
    .replace(/https?:\/\/[^/]*63-183-147-199\.sslip\.io(:\d+)?/gi, publicOrigin)
    .replace(/https?:\/\/169\.58\.214\.20(:\d+)?/gi, publicOrigin)
    .replace(/https?:\/\/[^/]*169-58-214-20\.sslip\.io(:\d+)?/gi, publicOrigin)
    .replace(/https?:\/\/(?:[a-z0-9-]+\.)?pharmacore\.site(:\d+)?/gi, publicOrigin)
    .replace(/https?:\/\/[^/]*apexthunder\.com/gi, publicOrigin)
    .replace(/https?:\/\/172\.20\.10\.3(:\d+)?/gi, publicOrigin)
    .replace(/https?:\/\/pharmacy-hr-system\.vercel\.app/gi, publicOrigin)
    .replace(/app:\/\/localhost/gi, publicOrigin)
    .replace(/https?:\/\/localhost:\d+/gi, publicOrigin)
    .replace(/https?:\/\/127\.0\.0\.1:\d+/gi, publicOrigin);
}

/**
 * بناء رابط عام صالح ومباشر لمسار معين
 */
export function getPublicSystemUrl(path = '', stateOrConfig = null) {
  const origin = getPublicSystemOrigin(stateOrConfig);
  if (!path) return origin;
  
  if (
    path.startsWith('http://') ||
    path.startsWith('https://') ||
    path.startsWith('app://') ||
    path.startsWith('file://')
  ) {
    if (isLocalOrDesktopUrl(path) || path.includes('apexthunder.com')) {
      try {
        const normalized = path.replace(/^(app:\/\/localhost|http:\/\/localhost:\d+|https?:\/\/[^/]*apexthunder\.com)/, 'http://localhost');
        const parsed = new URL(normalized);
        return `${origin}${parsed.pathname}${parsed.search}${parsed.hash}`;
      } catch {
        return `${origin}/${path.replace(/^(https?:\/\/[^/]+|app:\/\/localhost|file:\/\/[^/]+)\/?/, '')}`;
      }
    }
    return sanitizeSystemUrl(path);
  }

  const cleanPath = path.startsWith('/') ? path : `/${path}`;
  return `${origin}${cleanPath}`;
}

/**
 * محرك النسخ الشامل للحافظة (يعمل عبر HTTPS و HTTP وجميع البيئات بلا استثناء)
 */
export async function safeCopyToClipboard(text) {
  if (typeof text !== 'string') text = String(text || '');
  const sanitizedText = sanitizeSystemUrl(text);

  // 1. تجربة الـ Modern Clipboard API إذا كانت البيئة Secure Context
  try {
    if (navigator?.clipboard?.writeText && (window.isSecureContext || window.location?.hostname === 'localhost')) {
      await navigator.clipboard.writeText(sanitizedText);
      return true;
    }
  } catch {}

  // 2. البديل العالمي الفوري المتوافق مع HTTP والمتصفحات المقيدة (execCommand Fallback)
  try {
    const textarea = document.createElement('textarea');
    textarea.value = sanitizedText;
    textarea.setAttribute('readonly', '');
    textarea.style.contain = 'strict';
    textarea.style.position = 'fixed';
    textarea.style.left = '-9999px';
    textarea.style.top = '-9999px';
    textarea.style.opacity = '0';
    textarea.style.fontSize = '12pt';

    const selection = document.getSelection();
    let originalRange = null;
    if (selection && selection.rangeCount > 0) {
      originalRange = selection.getRangeAt(0);
    }

    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    textarea.setSelectionRange(0, textarea.value.length);

    const successful = document.execCommand('copy');
    document.body.removeChild(textarea);

    if (originalRange && selection) {
      selection.removeAllRanges();
      selection.addRange(originalRange);
    }
    return successful;
  } catch (err) {
    console.warn('[Clipboard] Copy fallback error:', err);
    return false;
  }
}

/**
 * نسخ الرابط العام للحافظة مع إشعار للمستخدم
 */
export async function copyPublicSystemUrl(urlOrPath, stateOrConfig = null, onSuccess = null) {
  const publicUrl = getPublicSystemUrl(urlOrPath, stateOrConfig);
  const success = await safeCopyToClipboard(publicUrl);
  if (success && typeof onSuccess === 'function') {
    onSuccess(publicUrl);
  }
  return publicUrl;
}

/**
 * تثبيت Polyfill واعتراض عام لـ navigator.clipboard لدعم HTTP وتطهير الروابط القديمة
 */
export function installClipboardUrlSanitizer() {
  if (typeof window === 'undefined') return;

  // 1. حقن Polyfill لـ navigator.clipboard إن لم يكن موجوداً على HTTP
  if (!navigator.clipboard) {
    navigator.clipboard = {
      writeText: async (text) => {
        const publicOrigin = getPublicSystemOrigin();
        let sanitized = String(text || '')
          .replace(/https?:\/\/63\.183\.147\.199(:\d+)?/gi, publicOrigin)
          .replace(/https?:\/\/[^/]*63-183-147-199\.sslip\.io(:\d+)?/gi, publicOrigin)
          .replace(/https?:\/\/169\.58\.214\.20(:\d+)?/gi, publicOrigin)
          .replace(/https?:\/\/[^/]*169-58-214-20\.sslip\.io(:\d+)?/gi, publicOrigin)
          .replace(/https?:\/\/(?:[a-z0-9-]+\.)?pharmacore\.site(:\d+)?/gi, publicOrigin)
          .replace(/app:\/\/localhost/gi, publicOrigin)
          .replace(/https?:\/\/localhost:\d+/gi, publicOrigin)
          .replace(/https?:\/\/127\.0\.0\.1:\d+/gi, publicOrigin)
          .replace(/https?:\/\/[^/]*apexthunder\.com/gi, publicOrigin)
          .replace(/https?:\/\/172\.20\.10\.3(:\d+)?/gi, publicOrigin);
        return safeCopyToClipboard(sanitized);
      }
    };
    return;
  }

  if (navigator.clipboard._hasUrlSanitizer) return;

  const originalWriteText = navigator.clipboard.writeText?.bind(navigator.clipboard);
  if (!originalWriteText) {
    navigator.clipboard.writeText = async (text) => safeCopyToClipboard(text);
    navigator.clipboard._hasUrlSanitizer = true;
    return;
  }

  navigator.clipboard.writeText = async function (text) {
    let sanitizedText = text;
    if (typeof text === 'string') {
      const publicOrigin = getPublicSystemOrigin();
      sanitizedText = sanitizedText
        .replace(/https?:\/\/63\.183\.147\.199(:\d+)?/gi, publicOrigin)
        .replace(/https?:\/\/[^/]*63-183-147-199\.sslip\.io(:\d+)?/gi, publicOrigin)
        .replace(/https?:\/\/169\.58\.214\.20(:\d+)?/gi, publicOrigin)
        .replace(/https?:\/\/[^/]*169-58-214-20\.sslip\.io(:\d+)?/gi, publicOrigin)
        .replace(/https?:\/\/(?:[a-z0-9-]+\.)?pharmacore\.site(:\d+)?/gi, publicOrigin)
        .replace(/app:\/\/localhost/gi, publicOrigin)
        .replace(/https?:\/\/localhost:\d+/gi, publicOrigin)
        .replace(/https?:\/\/127\.0\.0\.1:\d+/gi, publicOrigin)
        .replace(/https?:\/\/[^/]*apexthunder\.com/gi, publicOrigin)
        .replace(/https?:\/\/172\.20\.10\.3(:\d+)?/gi, publicOrigin)
        .replace(/https?:\/\/pharmacy-hr-system\.vercel\.app/gi, publicOrigin);
    }
    try {
      if (window.isSecureContext) {
        return await originalWriteText(sanitizedText);
      }
    } catch {}
    return safeCopyToClipboard(sanitizedText);
  };
  navigator.clipboard._hasUrlSanitizer = true;
}

/**
 * استرجاع رابط خادم الواتساب المعتمد والنشط بحسب البيئة (VPS / Localhost / Desktop)
 */
export function getResolvedWhatsAppServerUrl(state = null) {
  if (typeof window !== 'undefined') {
    const isHttps = window.location?.protocol === 'https:';
    const { hostname, origin } = window.location || {};

    // 1. عند العمل عبر اتصال مشفر HTTPS (خادم VPS أو أي نطاق عام):
    // يجب حتماً استخدام نفس المنشأ عبر /whatsapp لمنع حظر المتصفح لـ Mixed Content
    if (isHttps) {
      return `${origin}/whatsapp`;
    }

    if (
      hostname === 'pharmasystem.net' ||
      (hostname && hostname.endsWith('.pharmasystem.net')) ||
      (hostname && hostname.includes('169-58-214-20')) ||
      (hostname && hostname.includes('sslip.io'))
    ) {
      return `${origin}/whatsapp`;
    }

    try {
      const localOverride = (
        localStorage.getItem('PHARMACY_DEVICE_WA_URL') || 
        localStorage.getItem('pharmacy_wa_server_url') || 
        ''
      ).trim();
      if (localOverride && !localOverride.includes('apexthunder.com') && !localOverride.includes('172.20.10.3')) {
        return localOverride.replace(/\/+$/, '');
      }
    } catch {}

    if (hostname === 'localhost' || hostname === '127.0.0.1') {
      return 'http://127.0.0.1:3100';
    }
    if (hostname && /^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[0-1])\.)/.test(hostname) && !hostname.includes('172.20.10.3')) {
      return `http://${hostname}:3100`;
    }
  }

  const lanUrl = (state?.orgSettings?.waServerLanUrl || '').trim();
  if (lanUrl && !lanUrl.includes('apexthunder.com') && !lanUrl.includes('172.20.10.3')) {
    if (typeof window !== 'undefined' && window.location?.protocol === 'https:' && lanUrl.startsWith('http:')) {
      return `${window.location.origin}/whatsapp`;
    }
    return lanUrl.replace(/\/+$/, '');
  }

  const configured = (state?.orgSettings?.waServerUrl || '').trim();
  if (configured && !configured.includes('apexthunder.com') && !configured.includes('localhost:3001') && !configured.includes('172.20.10.3')) {
    if (typeof window !== 'undefined' && window.location?.protocol === 'https:' && configured.startsWith('http:')) {
      return `${window.location.origin}/whatsapp`;
    }
    return configured.replace(/\/+$/, '');
  }

  return 'https://pharmasystem.net/whatsapp';
}

export const getWhatsAppServerUrl = getResolvedWhatsAppServerUrl;

