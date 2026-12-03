import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

describe('Outstock Images Resilience & Normalization Engine', () => {
  // دالة فحص ما إذا كان الرابط هو رابط افتراضي داخلي للسيرفر
  const isOutstockVirtualImageUrl = (url) => {
    if (!url || typeof url !== 'string') return false;
    const clean = url.trim();
    return clean.startsWith('/api/outstock/') || 
           clean.includes('/api/outstock/order-items/') || 
           clean.includes('/api/outstock/orders/');
  };

  // دالة تطبيع وتطهير بيانات الصورة القادمة قبل تخزينها بقاعدة البيانات
  const normalizeIncomingImageData = (img) => {
    if (!img || typeof img !== 'string') return null;
    const trimmed = img.trim();
    if (!trimmed) return null;

    // منع تخزين الروابط الوهمية النسبية إطلاقاً
    if (isOutstockVirtualImageUrl(trimmed)) {
      return null;
    }

    // إذا كانت صورة مباشرة عبر الإنترنت
    if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
      return trimmed;
    }

    // إذا كانت Data URL صالحة
    if (trimmed.startsWith('data:image/')) {
      return trimmed;
    }

    // إذا كانت Base64 خاماً قادمة من الكاميرا أو الهاتف بدون ترويسة
    if (trimmed.startsWith('/9j/')) {
      return `data:image/jpeg;base64,${trimmed}`;
    }
    if (trimmed.startsWith('iVBORw0KGgo')) {
      return `data:image/png;base64,${trimmed}`;
    }
    if (trimmed.startsWith('UklGR')) {
      return `data:image/webp;base64,${trimmed}`;
    }
    if (trimmed.startsWith('R0lGOD')) {
      return `data:image/gif;base64,${trimmed}`;
    }

    // إذا كانت سلسلة Base64 طويلة دون ترويسة
    if (trimmed.length > 100 && /^[A-Za-z0-9+/=_\-\r\n\s]+$/.test(trimmed)) {
      return `data:image/jpeg;base64,${trimmed.replace(/\s/g, '')}`;
    }

    return trimmed;
  };

  // فحص استخراج الـ Buffer ونوع الوسائط
  const extractBufferFromImageData = (raw) => {
    if (!raw || typeof raw !== 'string') return null;
    let mimeType = 'image/jpeg';
    let cleanBase64 = '';

    if (raw.startsWith('data:image/')) {
      const commaIdx = raw.indexOf(',');
      if (commaIdx !== -1) {
        const meta = raw.slice(0, commaIdx);
        const match = meta.match(/image\/([a-zA-Z0-9+.-]+)/);
        if (match) mimeType = `image/${match[1]}`;
        cleanBase64 = raw.slice(commaIdx + 1).replace(/\s/g, '');
      }
    } else if (raw.startsWith('/9j/')) {
      mimeType = 'image/jpeg';
      cleanBase64 = raw.replace(/\s/g, '');
    } else if (raw.startsWith('iVBORw0KGgo')) {
      mimeType = 'image/png';
      cleanBase64 = raw.replace(/\s/g, '');
    } else if (raw.startsWith('UklGR')) {
      mimeType = 'image/webp';
      cleanBase64 = raw.replace(/\s/g, '');
    }

    if (!cleanBase64) return null;
    return {
      mimeType,
      buffer: Buffer.from(cleanBase64, 'base64')
    };
  };

  // توليد SVG البديل الطبي
  const generateFallbackSvg = (title = 'صورة الصنف', subtitle = 'غير متوفرة حالياً أو تمت أرشفتها') => {
    const cleanTitle = String(title || 'صورة الصنف').slice(0, 45).replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const cleanSub = String(subtitle || '').slice(0, 50).replace(/</g, '&lt;').replace(/>/g, '&gt;');
    return `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="400" viewBox="0 0 600 400">
      <text>${cleanTitle}</text>
      <text>${cleanSub}</text>
    </svg>`;
  };

  it('rejects virtual API links and prevents overwriting images with relative URLs', () => {
    const virtualLink1 = '/api/outstock/order-items/item_1794939571152_lqvko0/image';
    const virtualLink2 = '/api/outstock/orders/ord_123/image';
    const virtualLink3 = 'https://169-58-214-20.sslip.io/api/outstock/order-items/item_abc/image';

    assert.equal(isOutstockVirtualImageUrl(virtualLink1), true);
    assert.equal(isOutstockVirtualImageUrl(virtualLink2), true);
    assert.equal(isOutstockVirtualImageUrl(virtualLink3), true);

    assert.equal(normalizeIncomingImageData(virtualLink1), null);
    assert.equal(normalizeIncomingImageData(virtualLink2), null);
    assert.equal(normalizeIncomingImageData(virtualLink3), null);
  });

  it('normalizes raw base64 camera images from mobile into standard Data URLs', () => {
    const rawJpeg = '/9j/4AAQSkZJRgABAQEAAAAAAAD/2wBD...';
    const normalized = normalizeIncomingImageData(rawJpeg);
    assert.ok(normalized.startsWith('data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEAAAAAAAD/2wBD'));

    const rawPng = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    const normalizedPng = normalizeIncomingImageData(rawPng);
    assert.ok(normalizedPng.startsWith('data:image/png;base64,iVBORw0KGgo'));
  });

  it('preserves valid Data URLs and HTTP image links', () => {
    const validDataUrl = 'data:image/jpeg;base64,/9j/4AAQSkZJRg==';
    const validHttp = 'https://images.unsplash.com/photo-sample.jpg';

    assert.equal(normalizeIncomingImageData(validDataUrl), validDataUrl);
    assert.equal(normalizeIncomingImageData(validHttp), validHttp);
  });

  it('successfully extracts buffers from Data URLs and Raw Base64 with newlines', () => {
    const rawWithNewlines = 'data:image/jpeg;base64,\n/9j/4AAQ\r\nSkZJRg==\n';
    const result = extractBufferFromImageData(rawWithNewlines);
    assert.ok(result);
    assert.equal(result.mimeType, 'image/jpeg');
    assert.ok(Buffer.isBuffer(result.buffer));
    assert.ok(result.buffer.length > 0);
  });

  it('generates valid fallback SVG image with sanitization', () => {
    const svg = generateFallbackSvg('سيرافي منظف رغوي <script>', 'فرع منار الكومي');
    assert.ok(svg.includes('<svg'));
    assert.ok(svg.includes('سيرافي منظف رغوي &lt;script&gt;'));
    assert.ok(svg.includes('فرع منار الكومي'));
  });
});
