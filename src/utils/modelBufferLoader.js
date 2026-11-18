/**
 * modelBufferLoader.js
 * نظام موحد وفائق الاعتمادية لتحميل وتخزين ملفات ونماذج الذكاء الاصطناعي (MediaPipe & ONNX Runtime Web)
 * 
 * المزايا الهندسية:
 * 1. دعم التحميل المباشر من الذاكرة المحلية لسطح المكتب (Desktop Native IPC Buffer)
 * 2. دعم ذاكرة التخزين الدائم بالمتصفح (CacheStorage API) للعمل الفوري بدون استهلاك للإنترنت (0ms Instant Load)
 * 3. آلية التبديل التلقائي بين مسارات متعددة (Nginx Static, REST API Proxy, Local Base, Cloud CDN)
 * 4. الحماية الصارمة من استلام صفحات الخطأ كملفات نماذج (فحص Content-Type ليس HTML وفحص الحد الأدنى للحجم)
 * 5. استقرار تام لـ WebAssembly SIMD لمنع انهيار محرك Emscripten على هواتف iOS و Android
 */

const CACHE_NAME = 'pharmacy-biometric-models-v2';
const IDB_NAME = 'pharmacy_ai_models_db';
const IDB_STORE = 'models';
const IDB_VERSION = 1;

/**
 * فتح قاعدة بيانات IndexedDB المخصصة للنماذج الحيوية
 * تعمل بكفاءة مطلقة على كل من HTTP و HTTPS دون أي قيود متصفح
 */
function openModelsDatabase() {
  return new Promise((resolve) => {
    if (typeof window === 'undefined' || !('indexedDB' in window)) {
      return resolve(null);
    }
    try {
      const request = window.indexedDB.open(IDB_NAME, IDB_VERSION);
      request.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE);
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

/**
 * استرجاع بايتات النموذج مباشرة من IndexedDB (0ms Instant)
 */
async function getModelFromIndexedDb(fileName, minBytes) {
  try {
    const db = await openModelsDatabase();
    if (!db) return null;

    return new Promise((resolve) => {
      try {
        const tx = db.transaction([IDB_STORE], 'readonly');
        const store = tx.objectStore(IDB_STORE);
        const req = store.get(fileName);
        req.onsuccess = () => {
          const val = req.result;
          if (val && val instanceof ArrayBuffer && val.byteLength >= minBytes) {
            resolve(new Uint8Array(val));
          } else {
            resolve(null);
          }
        };
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  } catch {
    return null;
  }
}

/**
 * حفظ بايتات النموذج في IndexedDB لضمان البقاء الفوري بدون اتصال
 */
async function saveModelToIndexedDb(fileName, arrayBuffer) {
  try {
    const db = await openModelsDatabase();
    if (!db) return;

    return new Promise((resolve) => {
      try {
        const tx = db.transaction([IDB_STORE], 'readwrite');
        const store = tx.objectStore(IDB_STORE);
        store.put(arrayBuffer, fileName);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      } catch {
        resolve(false);
      }
    });
  } catch {
    // Non-blocking
  }
}

/**
 * استخراج النطاق الأساسي لبيئة التشغيل (Electron, Web, Mobile PWA)
 */
export const getAssetBaseUrl = () => {
  if (typeof window === 'undefined') return '';
  if (window.location.origin && window.location.origin !== 'null' && !window.location.origin.startsWith('file:')) {
    return window.location.origin;
  }
  return '';
};

/**
 * فحص ما إذا كان المتصفح يدعم تعليمات WebAssembly SIMD
 */
export const isWasmSimdSupported = () => {
  try {
    return typeof WebAssembly === 'object' && typeof WebAssembly.validate === 'function' &&
      WebAssembly.validate(new Uint8Array([
        0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 26, 11
      ]));
  } catch {
    return false;
  }
};

/**
 * جلب بايتات النموذج كـ Uint8Array مع الحماية من أخطاء 403/404 وتخزينها في CacheStorage و IndexedDB مع دعم التدفق والنسبة المئوية
 * @param {string} fileName اسم الملف (مثل 'w600k_mbf.onnx' أو 'face_landmarker.task')
 * @param {string[]} extraCandidateUrls روابط إضافية بديلة
 * @param {number} minBytes الحجم الأدنى المقبول للبايتات (لضمان سلامة الملف وعدم كونه صفحة HTML)
 * @param {Function|null} onProgress دالة رد نداء للتقدم اللحظي ({ fileName, loadedBytes, totalBytes, percent })
 * @returns {Promise<Uint8Array>}
 */
export async function fetchModelBufferWithCache(fileName, extraCandidateUrls = [], minBytes = 500000, onProgress = null) {
  // 1. بيئة تطبيق سطح المكتب Electron عبر IPC المباشر
  if (typeof window !== 'undefined' && window.desktopAPI?.readModelBinary) {
    try {
      const buf = await window.desktopAPI.readModelBinary(`models/${fileName}`);
      if (buf && buf.byteLength >= minBytes) {
        console.log(`✅ [ModelLoader] ${fileName} loaded directly from native desktop disk (${buf.byteLength} bytes)`);
        try { onProgress?.({ fileName, loadedBytes: buf.byteLength, totalBytes: buf.byteLength, percent: 100 }); } catch {}
        return new Uint8Array(buf);
      }
    } catch (desktopErr) {
      console.warn(`[ModelLoader] Native desktop load fallback for ${fileName}:`, desktopErr);
    }
  }

  // 2. فحص IndexedDB أولاً (يعمل على HTTP و HTTPS ولا يتأثر نهائياً بمسح الـ Service Worker)
  const idbBuffer = await getModelFromIndexedDb(fileName, minBytes);
  if (idbBuffer) {
    console.log(`⚡ [ModelLoader] ${fileName} loaded from persistent IndexedDB (${idbBuffer.byteLength} bytes) [0ms Instant]`);
    try { onProgress?.({ fileName, loadedBytes: idbBuffer.byteLength, totalBytes: idbBuffer.byteLength, percent: 100 }); } catch {}
    return idbBuffer;
  }

  // 3. فحص ذاكرة CacheStorage المستمرة في المتصفح / الهاتف (تحميل فوري 0ms وبدون استهلاك للإنترنت)
  if (typeof window !== 'undefined' && 'caches' in window) {
    try {
      const cache = await window.caches.open(CACHE_NAME);
      const cachedResponse = await cache.match(fileName);
      if (cachedResponse && cachedResponse.ok) {
        const buffer = await cachedResponse.arrayBuffer();
        if (buffer && buffer.byteLength >= minBytes) {
          console.log(`⚡ [ModelLoader] ${fileName} loaded from persistent CacheStorage (${buffer.byteLength} bytes) [0ms Instant]`);
          // نسخه احتياطياً إلى IndexedDB لضمان دوامه واستقراره
          saveModelToIndexedDb(fileName, buffer).catch(() => {});
          try { onProgress?.({ fileName, loadedBytes: buffer.byteLength, totalBytes: buffer.byteLength, percent: 100 }); } catch {}
          return new Uint8Array(buffer);
        } else {
          // ملف تالف أو أصغر من المتوقع، نقوم بحذفه من الكاش لتحديثه
          await cache.delete(fileName);
        }
      }
    } catch (cacheErr) {
      console.warn(`[ModelLoader] CacheStorage lookup note for ${fileName}:`, cacheErr);
    }
  }

  // 4. إعداد الروابط المرشحة بالترتيب الأفضل للأداء والموثوقية
  const baseUrl = getAssetBaseUrl();
  const defaultCandidates = [
    baseUrl ? `${baseUrl}/models/${fileName}` : `/models/${fileName}`,
    `/models/${fileName}`,
    `./models/${fileName}`
  ];

  const allCandidates = Array.from(new Set([...defaultCandidates, ...extraCandidateUrls])).filter(Boolean);

  let lastError = null;

  for (const url of allCandidates) {
    try {
      console.log(`🌐 [ModelLoader] Fetching ${fileName} from: ${url}`);
      
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const isRemote = url.startsWith('http') && typeof window !== 'undefined' && !url.includes(window.location.host);
      const timeoutMs = isRemote ? 15000 : 8000;
      const timeoutId = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;

      const response = await fetch(url, {
        method: 'GET',
        signal: controller ? controller.signal : undefined,
        cache: 'default',
        headers: {
          'Accept': 'application/octet-stream,application/wasm,*/*'
        }
      });
      if (timeoutId) clearTimeout(timeoutId);

      if (!response.ok) {
        throw new Error(`HTTP ${response.status} ${response.statusText}`);
      }

      const contentType = response.headers.get('content-type') || '';
      if (contentType.includes('text/html')) {
        throw new Error(`Unexpected HTML response (possible 404/403 rewrite): ${contentType}`);
      }

      const contentLengthHeader = response.headers.get('content-length');
      const totalBytes = contentLengthHeader ? parseInt(contentLengthHeader, 10) : minBytes;

      let uint8 = null;
      let arrayBuffer = null;

      // قراءة البايتات تدفقياً لحساب النسبة المئوية للتحميل
      if (response.body && typeof response.body.getReader === 'function') {
        const reader = response.body.getReader();
        const chunks = [];
        let receivedBytes = 0;

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          chunks.push(value);
          receivedBytes += value.length;
          const pct = Math.min(100, Math.round((receivedBytes / (totalBytes || minBytes)) * 100));
          if (typeof onProgress === 'function') {
            try { onProgress({ fileName, loadedBytes: receivedBytes, totalBytes, percent: pct }); } catch {}
          }
        }

        uint8 = new Uint8Array(receivedBytes);
        let pos = 0;
        for (const chunk of chunks) {
          uint8.set(chunk, pos);
          pos += chunk.length;
        }
        arrayBuffer = uint8.buffer;
      } else {
        arrayBuffer = await response.arrayBuffer();
        uint8 = new Uint8Array(arrayBuffer);
        if (typeof onProgress === 'function') {
          try { onProgress({ fileName, loadedBytes: uint8.byteLength, totalBytes: uint8.byteLength, percent: 100 }); } catch {}
        }
      }

      if (!arrayBuffer || arrayBuffer.byteLength < minBytes) {
        throw new Error(`Incomplete binary data: got ${arrayBuffer?.byteLength || 0} bytes, expected >= ${minBytes}`);
      }

      console.log(`✅ [ModelLoader] Successfully downloaded ${fileName} (${uint8.byteLength} bytes) from ${url}`);

      // 1. الحفظ الفوري في IndexedDB المنيع ضد أي مسح
      saveModelToIndexedDb(fileName, arrayBuffer).catch((err) => {
        console.warn(`[ModelLoader] IndexedDB save note for ${fileName}:`, err);
      });

      // 2. حفظ الملف في CacheStorage لاستخدامه في المرات القادمة بدون أي استهلاك للشبكة
      if (typeof window !== 'undefined' && 'caches' in window) {
        try {
          const cache = await window.caches.open(CACHE_NAME);
          await cache.put(
            fileName,
            new Response(arrayBuffer.slice(0), {
              headers: {
                'Content-Type': 'application/octet-stream',
                'Content-Length': String(uint8.byteLength),
                'Cache-Control': 'public, max-age=31536000, immutable'
              }
            })
          );
        } catch (saveErr) {
          console.warn(`[ModelLoader] Could not persist ${fileName} to CacheStorage:`, saveErr);
        }
      }

      return uint8;
    } catch (err) {
      lastError = err;
      console.warn(`[ModelLoader] Candidate failed (${url}):`, err.message || err);
    }
  }

  throw new Error(`تعذر تحميل ملف النموذج (${fileName}) من أي مسار: ${lastError?.message || 'تحقق من اتصال الإنترنت'}`);
}
