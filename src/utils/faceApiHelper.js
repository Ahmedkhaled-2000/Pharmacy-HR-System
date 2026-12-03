/**
 * faceApiHelper.js
 * الجيل الجديد من محرك التعرف على الوجوه ونظام الحيوية
 * مبني على ONNX Runtime Web + InsightFace MobileFaceNet (512D ArcFace)
 * + MediaPipe Face Mesh & Blendshapes + CLAHE & Low-Light Enhancement
 */

import * as ort from 'onnxruntime-web';
import { FaceLandmarker, FilesetResolver } from '@mediapipe/tasks-vision';
import { extract5LandmarksFromMediaPipe, alignAndCropFace } from './faceAlignment';
import { evaluateLighting, enhanceLowLightCanvas, applyFastCLAHE } from './lowLightEnhancer';
import { fetchModelBufferWithCache, getAssetBaseUrl, isWasmSimdSupported } from './modelBufferLoader';

export { isWasmSimdSupported };

let isFaceModelLoaded = false;
let faceLandmarker = null;
let onnxSession = null;
let alignCanvas = null;

// ⚡ كائنات وذاكرة ثابتة لتفادي ضغط مجمّع النفايات (Zero-GC Architecture)
let reusableCheckCanvas = null;
let reusableCheckCtx = null;
let reusableEnhancedCanvas = null;
let reusableEnhancedCtx = null;
let sharedTensorData = null;
let cachedFilesetResolver = null;
let preferCpuDelegate = false;

function getReusableCheckCanvas() {
  if (!reusableCheckCanvas && typeof document !== 'undefined') {
    reusableCheckCanvas = document.createElement('canvas');
    reusableCheckCanvas.width = 64;
    reusableCheckCanvas.height = 64;
    reusableCheckCtx = reusableCheckCanvas.getContext('2d', { willReadFrequently: true });
  }
  return { canvas: reusableCheckCanvas, ctx: reusableCheckCtx };
}

function getReusableEnhancedCanvas() {
  if (!reusableEnhancedCanvas && typeof document !== 'undefined') {
    reusableEnhancedCanvas = document.createElement('canvas');
    reusableEnhancedCanvas.width = 112;
    reusableEnhancedCanvas.height = 112;
    reusableEnhancedCtx = reusableEnhancedCanvas.getContext('2d', { willReadFrequently: true });
  }
  return { canvas: reusableEnhancedCanvas, ctx: reusableEnhancedCtx };
}

function getSharedTensorData() {
  if (!sharedTensorData) {
    sharedTensorData = new Float32Array(1 * 3 * 112 * 112);
  }
  return sharedTensorData;
}

let initPromise = null;
let lastFaceTimestamp = 0;

let engineStatus = 'idle'; // 'idle' | 'loading' | 'ready' | 'error'
const engineListeners = new Set();

let engineProgress = 0; // 0 إلى 100
const progressListeners = new Set();

/**
 * الحصول على النسبة المئوية اللحظية لجاهزية المحرك (0 - 100)
 */
export const getFaceEngineProgress = () => {
  if (isFaceModelLoaded && Boolean(faceLandmarker) && Boolean(onnxSession)) {
    return 100;
  }
  return engineProgress;
};

/**
 * الاشتراك في تغيرات النسبة المئوية لتحميل المحرك
 */
export const subscribeFaceEngineProgress = (listener) => {
  if (typeof listener !== 'function') return () => { };
  progressListeners.add(listener);
  listener(getFaceEngineProgress());
  return () => progressListeners.delete(listener);
};

function setEngineProgress(pct) {
  engineProgress = Math.max(0, Math.min(100, Math.round(pct)));
  progressListeners.forEach(fn => {
    try { fn(engineProgress); } catch { }
  });
}

/**
 * الحصول على الحالة اللحظية لمحرك الوجه
 */
export const getFaceEngineStatus = () => {
  if (isFaceModelLoaded && Boolean(faceLandmarker) && Boolean(onnxSession)) {
    return 'ready';
  }
  return engineStatus;
};

/**
 * الاشتراك في تغيرات حالة المحرك اللحظية
 */
export const subscribeFaceEngineStatus = (listener) => {
  if (typeof listener !== 'function') return () => { };
  engineListeners.add(listener);
  listener(getFaceEngineStatus());
  return () => engineListeners.delete(listener);
};

function setEngineStatus(status) {
  engineStatus = status;
  if (status === 'ready') {
    setEngineProgress(100);
  }
  engineListeners.forEach(fn => {
    try { fn(status); } catch { }
  });
}

/**
 * فحص ما إذا كان محرك الوجه جاهزاً بالفعل
 */
export const isFaceEngineReady = () => {
  return isFaceModelLoaded && Boolean(faceLandmarker) && Boolean(onnxSession);
};

/**
 * فحص سريع لدعم WebGL لتفادي هدر الوقت في محاولات GPU الفاشلة
 */
const isWebGlSupported = () => {
  if (typeof window === 'undefined') return false;
  try {
    const canvas = document.createElement('canvas');
    return Boolean(canvas.getContext('webgl2') || canvas.getContext('webgl'));
  } catch {
    return false;
  }
};

/**
 * تسليم تحكم مجهري للمتصفح مع إتاحة رسم إطار الشاشة (Tick & Paint Yield)
 * يضمن بقاء المتصفح مستجيباً بنسبة 100% وبدون أي تجمد أثناء ترجمة كتل WebAssembly الضخمة
 */
const yieldToBrowserFrame = (delayMs = 35) => {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        setTimeout(resolve, delayMs);
      });
    } else {
      setTimeout(resolve, delayMs);
    }
  });
};

/**
 * تهيئة وتحميل محركات الذكاء الاصطناعي (MediaPipe + ONNX Runtime Web)
 * متوافقة 100% مع بيئة الويندوز المكتبية (Electron)، الهواتف الذكية (iOS Safari, Android Chrome) وكافة المتصفحات
 */
export const initFaceRecognition = async () => {
  if (isFaceEngineReady()) {
    setEngineStatus('ready');
    return;
  }
  if (initPromise) return initPromise;

  setEngineStatus('loading');

  initPromise = (async () => {
    try {
      console.log('⚡ [FaceEngine] جاري تهيئة محرك التعرف على الوجه بالتوازي الفائق...');

      const baseUrl = getAssetBaseUrl();

      // 1. إعداد مسارات تشغيل ONNX WebAssembly
      try {
        ort.env.wasm.numThreads = 1;
        ort.env.wasm.simd = true;
        const wasmDir = baseUrl ? `${baseUrl}/onnx-wasm/` : '/onnx-wasm/';
        ort.env.wasm.wasmPaths = wasmDir;
      } catch (e) {
        console.warn('[FaceEngine] WASM path setup note:', e);
      }

      setEngineProgress(5);

      let landmarkerPct = 0;
      let onnxPct = 0;
      const updateDownloadProgress = () => {
        // Face landmarker: 25%, ONNX model: 40% -> Total download = 70%
        const combined = 5 + (landmarkerPct * 0.25) + (onnxPct * 0.40);
        setEngineProgress(combined);
      };

      // 2. التحميل المتوازي الفوري لكافة ملفات النماذج مع حساب النسبة المئوية اللحظية
      const [landmarkerBuffer, onnxModelBuffer] = await Promise.all([
        fetchModelBufferWithCache(
          'face_landmarker.task',
          [
            'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task'
          ],
          2000000, // 3.7MB
          (p) => {
            landmarkerPct = p.percent || 0;
            updateDownloadProgress();
          }
        ),
        fetchModelBufferWithCache(
          'w600k_mbf.onnx',
          [],
          10000000, // 13.6MB
          (p) => {
            onnxPct = p.percent || 0;
            updateDownloadProgress();
          }
        )
      ]);

      setEngineProgress(72);
      // إعطاء المتصفح فرصة لرسم الإطارات واستقبال النقرات فوراً بعد تنزيل النماذج
      await yieldToBrowserFrame(30);

      // 3. تحميل نموذج MediaPipe FaceLandmarker مع مسار Fast-Path فوري وفحص ذكي للـ GPU/CPU
      setEngineProgress(75);
      const primaryWasmPath = baseUrl ? `${baseUrl}/mediapipe-wasm` : '/mediapipe-wasm';
      const candidatePaths = [
        primaryWasmPath,
        '/mediapipe-wasm',
        'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.0.1/wasm'
      ];
      const uniqueWasmPaths = Array.from(new Set(candidatePaths.filter(Boolean)));

      // فحص الأجهزة اللوحية والمحمولة: CPU SIMD أسرع وأكثر استقراراً بمراحل ويمنع تجميد الشيدرز
      const isMobileOrTabletDevice = typeof navigator !== 'undefined' &&
        /android|ipad|iphone|tablet|mobile|sm-t|kiosk/i.test(navigator.userAgent || '');

      const delegates = (isMobileOrTabletDevice || preferCpuDelegate)
        ? ['CPU']
        : (isWebGlSupported() ? ['GPU', 'CPU'] : ['CPU']);

      let landmarkerCreated = false;
      let lastLandmarkerErr = null;

      for (const wasmPath of uniqueWasmPaths) {
        if (landmarkerCreated) break;
        let vision = cachedFilesetResolver;
        if (!vision) {
          try {
            setEngineProgress(78);
            await yieldToBrowserFrame(20);
            // صمام مهلة أمان قصوى (7 ثوانٍ) لمنع تعليق FilesetResolver نهائياً
            const resolverPromise = FilesetResolver.forVisionTasks(wasmPath);
            const timeoutPromise = new Promise((_, reject) =>
              setTimeout(() => reject(new Error(`FilesetResolver timeout after 7s (${wasmPath})`)), 7000)
            );
            vision = await Promise.race([resolverPromise, timeoutPromise]);
            cachedFilesetResolver = vision;
          } catch (visErr) {
            console.warn(`[FaceEngine] Vision resolver (${wasmPath}) error/timeout:`, visErr.message || visErr);
            continue;
          }
        }

        setEngineProgress(82);

        for (const dlg of delegates) {
          try {
            await yieldToBrowserFrame(25);
            setEngineProgress(85);

            // صمام مهلة أمان صارمة (3.5 ثانية للـ GPU لمنع تجميد المتصفح، و 8 ثوانٍ للـ CPU)
            const timeoutMs = dlg === 'GPU' ? 3500 : 8000;
            const landmarkerPromise = FaceLandmarker.createFromOptions(vision, {
              baseOptions: {
                modelAssetBuffer: landmarkerBuffer,
                delegate: dlg
              },
              outputFaceBlendshapes: true,
              runningMode: 'VIDEO',
              numFaces: 1
            });
            const timeoutPromise = new Promise((_, reject) =>
              setTimeout(() => reject(new Error(`FaceLandmarker init timeout for delegate ${dlg}`)), timeoutMs)
            );

            faceLandmarker = await Promise.race([landmarkerPromise, timeoutPromise]);
            landmarkerCreated = true;
            console.log(`✅ [FaceEngine] FaceLandmarker loaded successfully (${wasmPath}, delegate: ${dlg})`);
            break;
          } catch (dlgErr) {
            lastLandmarkerErr = dlgErr;
            if (dlg === 'GPU') {
              preferCpuDelegate = true;
              console.warn(`[FaceEngine] GPU delegate timed out or failed (${dlgErr.message || dlgErr}), falling back immediately to CPU SIMD.`);
            } else {
              console.warn(`[FaceEngine] FaceLandmarker delegate note (${wasmPath}, ${dlg}):`, dlgErr.message || dlgErr);
            }
          }
        }
      }

      if (!landmarkerCreated || !faceLandmarker) {
        throw new Error('تعذر تهيئة نموذج معالم الوجه (FaceLandmarker): ' + (lastLandmarkerErr?.message || 'تأكد من توفر الملفات'));
      }

      setEngineProgress(88);
      // تسليم إطار شاشة إضافي قبل بناء شبكة ONNX لتفادي تجميد المتصفح
      await yieldToBrowserFrame(35);

      // 4. بناء جلسة الاستدلال ONNX InferenceSession (ArcFace 512D)
      setEngineProgress(92);
      try {
        const sessionPromise = ort.InferenceSession.create(onnxModelBuffer, {
          executionProviders: ['wasm'],
          graphOptimizationLevel: 'all',
          enableCpuMemArena: true,
          enableMemPattern: true
        });
        const sessionTimeout = new Promise((_, reject) =>
          setTimeout(() => reject(new Error('ONNX optimized session init timeout')), 6000)
        );
        onnxSession = await Promise.race([sessionPromise, sessionTimeout]);
        console.log('✅ [FaceEngine] ONNX InferenceSession created successfully with optimizations.');
      } catch (sessionErr) {
        console.warn('[FaceEngine] First session attempt failed, retrying with basic wasm configuration:', sessionErr);
        setEngineProgress(95);
        await yieldToBrowserFrame(25);
        onnxSession = await ort.InferenceSession.create(onnxModelBuffer, {
          executionProviders: ['wasm']
        });
        console.log('✅ [FaceEngine] ONNX InferenceSession created with basic configuration.');
      }

      setEngineProgress(98);
      // تهيئة Canvas ثابت لإجراء عمليات التحويل (Zero-GC)
      if (!alignCanvas && typeof document !== 'undefined') {
        alignCanvas = document.createElement('canvas');
        alignCanvas.width = 112;
        alignCanvas.height = 112;
      }

      isFaceModelLoaded = true;
      setEngineProgress(100);
      setEngineStatus('ready');
      console.log('✅ تم تحميل محرك التعرف على الوجه بنجاح (ArcFace 512D + MediaPipe Mobile-Ready).');
    } catch (error) {
      console.error('❌ خطأ في تحميل نماذج الذكاء الاصطناعي للوجه:', error);
      initPromise = null;
      isFaceModelLoaded = false;
      faceLandmarker = null;
      onnxSession = null;
      setEngineStatus('error');
      // إذا حدث خطأ، نقوم بجدولة إعادة محاولة واحدة هادئة وآمنة بوضع CPU SIMD فقط بعد ثانية ونصف
      if (!preferCpuDelegate) {
        preferCpuDelegate = true;
        console.log('🔄 [FaceEngine] جدولة إعادة محاولة آمنة بوضع CPU SIMD...');
        setTimeout(() => {
          initFaceRecognition().catch(() => { });
        }, 1500);
      }
      throw error;
    }
  })();

  return initPromise;
};

/**
 * التحميل الاستباقي في الخلفية (Pre-Warming) لتشغيل المحرك بدون أي تأخير عند النقر
 */
export const preWarmFaceModels = () => {
  if (isFaceEngineReady()) return Promise.resolve();
  return initFaceRecognition().catch(err => {
    console.warn('[FacePreWarm] Pre-warming models encounter:', err);
  });
};

/**
 * استخراج بصمة الوجه (512D Vector) مع دعم الهواتف والإضاءة المنخفضة والزوايا الحادة
 * @param {HTMLVideoElement|HTMLCanvasElement} videoElement
 * @param {Object} options
 * @returns {Promise<{ descriptor?: number[], error?: string, luminance?: number, isLowLight?: boolean }>}
 */
export const getFaceEmbedding = async (videoElement, _options = {}) => {
  if (!isFaceModelLoaded || !faceLandmarker || !onnxSession) {
    throw new Error('النماذج لم تكتمل في التحميل بعد.');
  }

  const width = videoElement.videoWidth || videoElement.width || 0;
  const height = videoElement.videoHeight || videoElement.height || 0;

  // التحقق من جاهزية الفيديو واستلام أول إطار من الكاميرا
  if (width === 0 || height === 0 || (videoElement.readyState !== undefined && videoElement.readyState < 2)) {
    return { error: 'جاري تشغيل الكاميرا وتجهيز الإطار...' };
  }

  // ضمان زيادة زمنية مستمرة صارمة لتفادي انهيار MediaPipe على الهواتف
  const now = performance.now();
  const startTimeMs = Math.max(now, lastFaceTimestamp + 10);
  lastFaceTimestamp = startTimeMs;

  // 1. كشف الوجه والمعالم باستخدام MediaPipe
  let results;
  try {
    results = faceLandmarker.detectForVideo(videoElement, startTimeMs);
  } catch (e) {
    console.warn('[FaceEngine] detectForVideo frame error:', e);
    return { error: 'تعذر تحليل إطار الكاميرا. يرجى الانتظار ثانية والمحاولة مجدداً.' };
  }

  if (!results.faceLandmarks || results.faceLandmarks.length === 0) {
    return { error: 'لم يتم العثور على وجه. يرجى توجيه وجهك للكاميرا مباشرة.' };
  }

  const landmarks478 = results.faceLandmarks[0];

  // 2. فحص مستوى الإضاءة الشامل (باستخدام Canvas ثابت لمنع ضغط GC)
  let lightingInfo = { isLowLight: false, isVeryDark: false, isUneven: false, luminance: 100 };
  try {
    const { canvas: checkCanvas, ctx: checkCtx } = getReusableCheckCanvas();
    if (checkCtx) {
      checkCtx.drawImage(videoElement, 0, 0, 64, 64);
      lightingInfo = evaluateLighting(checkCanvas);
    }
  } catch {
    // Non-blocking
  }

  // 3. استخراج النقاط الخمس الأساسية ومحاذاة الوجه هندسياً إلى 112x112
  const fivePoints = extract5LandmarksFromMediaPipe(landmarks478, width, height);
  if (!fivePoints) {
    return { error: 'يرجى الاقتراب من الكاميرا والنظر للأمام بوضوح.' };
  }

  alignAndCropFace(videoElement, fivePoints, alignCanvas);

  // فحص مستوى إضاءة منطقة الوجه المباشرة (Face ROI Luminance)
  const faceLighting = evaluateLighting(alignCanvas);
  const isChallengingLight = lightingInfo.isLowLight || faceLighting.isLowLight || faceLighting.isUneven || faceLighting.isVeryDark;

  // دالة مساعدة لتشغيل استخراج المتجه من Canvas بدقة واستخدام المخزن المشترك (Zero-GC)
  const extractEmbeddingFromCanvas = async (targetCanvas) => {
    const tCtx = targetCanvas.getContext('2d', { willReadFrequently: true });
    const imgData = tCtx.getImageData(0, 0, 112, 112);
    const data = imgData.data;

    const floatArray = getSharedTensorData();
    const planeSize = 112 * 112;

    for (let i = 0; i < planeSize; i++) {
      const r = data[i * 4];
      const g = data[i * 4 + 1];
      const b = data[i * 4 + 2];

      floatArray[i] = (b - 127.5) / 127.5;                  // B
      floatArray[planeSize + i] = (g - 127.5) / 127.5;      // G
      floatArray[2 * planeSize + i] = (r - 127.5) / 127.5;  // R
    }

    const inputTensor = new ort.Tensor('float32', floatArray, [1, 3, 112, 112]);
    const feeds = {};
    feeds[onnxSession.inputNames[0]] = inputTensor;

    const runResults = await onnxSession.run(feeds);
    const outputData = runResults[onnxSession.outputNames[0]].data;

    let sumSq = 0;
    for (let i = 0; i < outputData.length; i++) {
      sumSq += outputData[i] * outputData[i];
    }
    const norm = Math.sqrt(sumSq) || 1e-6;

    const desc = new Array(outputData.length);
    for (let i = 0; i < outputData.length; i++) {
      desc[i] = Number((outputData[i] / norm).toFixed(6));
    }
    return desc;
  };

  // 4. استخراج البصمة الأساسية من الوجه المحاذى
  const primaryDescriptor = await extractEmbeddingFromCanvas(alignCanvas);
  const collectedDescriptors = [primaryDescriptor];

  // 5. في ظروف الإضاءة الخافتة أو المعقدة: توليد معالجة مزدوجة محسنة (Zero-GC Dual-Pass CLAHE)
  if (isChallengingLight) {
    try {
      const { canvas: enhancedCanvas, ctx: eCtx } = getReusableEnhancedCanvas();
      if (eCtx) {
        eCtx.drawImage(alignCanvas, 0, 0);

        enhanceLowLightCanvas(enhancedCanvas);
        const eImgData = eCtx.getImageData(0, 0, 112, 112);
        applyFastCLAHE(eImgData);
        eCtx.putImageData(eImgData, 0, 0);

        const enhancedDescriptor = await extractEmbeddingFromCanvas(enhancedCanvas);
        if (enhancedDescriptor && enhancedDescriptor.length > 0) {
          collectedDescriptors.push(enhancedDescriptor);
        }
      }
    } catch (enhErr) {
      console.warn('[FaceEngine] Dual-pass low-light enhancement note:', enhErr);
    }
  }

  return {
    descriptor: primaryDescriptor,
    descriptors: collectedDescriptors,
    luminance: faceLighting.luminance,
    isLowLight: isChallengingLight,
    isVeryDark: faceLighting.isVeryDark || lightingInfo.isVeryDark
  };
};

/**
 * فحص الحيوية ومكافحة التزييف (Liveness & Anti-Spoofing)
 */
export const checkLiveness = (videoElement, lastVideoTime) => {
  if (!faceLandmarker) throw new Error('FaceLandmarker not initialized');

  const startTimeMs = performance.now();
  if (videoElement.currentTime !== lastVideoTime) {
    const results = faceLandmarker.detectForVideo(videoElement, startTimeMs);

    if (results.faceBlendshapes && results.faceBlendshapes.length > 0 && results.faceLandmarks && results.faceLandmarks.length > 0) {
      const blendshapes = results.faceBlendshapes[0].categories;
      const landmarks = results.faceLandmarks[0];

      const eyeBlinkLeft = blendshapes.find(b => b.categoryName === 'eyeBlinkLeft')?.score || 0;
      const eyeBlinkRight = blendshapes.find(b => b.categoryName === 'eyeBlinkRight')?.score || 0;
      const smile = blendshapes.find(b => b.categoryName === 'mouthSmileLeft')?.score || 0;
      const smileRight = blendshapes.find(b => b.categoryName === 'mouthSmileRight')?.score || 0;

      // حساب زوايا حركة الرأس (Yaw & Pitch)
      const noseTip = landmarks[1];
      const leftCheek = landmarks[234];
      const rightCheek = landmarks[454];

      const leftDist = Math.abs(noseTip.x - leftCheek.x);
      const rightDist = Math.abs(rightCheek.x - noseTip.x);

      const isLookingRight = (leftDist / (rightDist || 0.001)) > 1.7;
      const isLookingLeft = (rightDist / (leftDist || 0.001)) > 1.7;

      return {
        hasFace: true,
        isBlinking: (eyeBlinkLeft > 0.35 && eyeBlinkRight > 0.35),
        isSmiling: (smile > 0.45 || smileRight > 0.45),
        isLookingLeft,
        isLookingRight,
        results
      };
    }
    return { hasFace: false, results };
  }
  return null;
};

/**
 * حساب تشابه جيب التمام (Cosine Similarity) بين متجهين
 * @param {number[]} v1 
 * @param {number[]} v2 
 * @returns {number} قيمة بين -1 و 1 (الأقرب لـ 1 يعني تطابقاً تاماً)
 */
export function calculateCosineSimilarity(v1, v2) {
  if (!v1 || !v2 || v1.length === 0 || v2.length === 0) return 0;

  if (v1.length !== v2.length) {
    // في حال وجود بصمة قديمة (128D) مسجلة بالنظام القديم مقارنة ببصمة جديدة (512D)
    console.warn(`[FaceMatch] Vector dimension mismatch: ${v1.length} vs ${v2.length}`);
    return 0;
  }

  let dotProduct = 0;
  let norm1 = 0;
  let norm2 = 0;

  for (let i = 0; i < v1.length; i++) {
    dotProduct += v1[i] * v2[i];
    norm1 += v1[i] * v1[i];
    norm2 += v2[i] * v2[i];
  }

  const denom = Math.sqrt(norm1) * Math.sqrt(norm2);
  if (denom === 0) return 0;

  return dotProduct / denom;
}

/**
 * مطابقة بصمة الوجه الحية مع البصمات المسجلة بقاعدة البيانات
 * تدعم البصمات الفردية والبصمات المتعددة (Multi-Angle/Multi-Condition)
 * @param {Array|Float32Array} savedDescriptor - البصمة المسجلة (أو مصفوفة بصمات)
 * @param {Array|Float32Array} liveDescriptor - البصمة الحية الملتقطة
 * @param {number} threshold - نسبة التطابق المطلوبة (افتراضي 70%)
 * @returns {{ isMatch: boolean, matchPercentage: number, similarity: number, distance: number, isLegacy?: boolean }}
 */
export const compareFaces = (savedDescriptor, liveDescriptor, threshold = 70) => {
  if (!savedDescriptor || !liveDescriptor) {
    return { isMatch: false, matchPercentage: 0, similarity: 0, distance: 1 };
  }

  // التحقق إن كانت البصمة المخزنة مصفوفة من البصمات (Multi-descriptor)
  const isMulti = Array.isArray(savedDescriptor) && Array.isArray(savedDescriptor[0]);
  const descriptorsList = isMulti ? savedDescriptor : [savedDescriptor];

  // دعم البصمات الحية المتعددة (مثل المعالجة المزدوجة الأصلية والمحسنة)
  const isLiveMulti = Array.isArray(liveDescriptor) && Array.isArray(liveDescriptor[0]);
  const liveList = isLiveMulti ? liveDescriptor : [liveDescriptor];

  let bestSimilarity = -1;
  let hasDimensionMismatch = false;

  for (const sDesc of descriptorsList) {
    if (!sDesc || sDesc.length === 0) continue;
    for (const lDesc of liveList) {
      if (!lDesc || lDesc.length === 0) continue;

      if (sDesc.length !== lDesc.length) {
        hasDimensionMismatch = true;
        continue;
      }

      const sim = calculateCosineSimilarity(sDesc, lDesc);
      if (sim > bestSimilarity) {
        bestSimilarity = sim;
      }
    }
  }

  if (bestSimilarity === -1) {
    if (hasDimensionMismatch) {
      // إشارة إلى أن الموظف يحتاج تحديث بصمته للنموذج عالي الدقة الجديد
      return {
        isMatch: false,
        matchPercentage: 0,
        similarity: 0,
        distance: 1,
        isLegacy: true,
        error: 'البصمة المسجلة قديمة وتحتاج لإعادة تسجيل بالنموذج الحديث عالي الدقة.'
      };
    }
    return { isMatch: false, matchPercentage: 0, similarity: 0, distance: 1 };
  }

  // تحويل تشابه جيب التمام لموديل ArcFace إلى نسبة مئوية دقيقة وموزونة:
  // في ArcFace 512D:
  // التشابه < 0.20 = شخص مختلف تماماً (0%)
  // التشابه = 0.40 = شبه ضعيف (~35%)
  // التشابه = 0.55 = تطابق مؤكد (~70%)
  // التشابه >= 0.75 = تطابق تام (100%)
  let matchPercentage = 0;
  if (bestSimilarity <= 0.20) {
    matchPercentage = Math.max(0, Math.round(bestSimilarity * 50));
  } else if (bestSimilarity < 0.50) {
    // 0.20 to 0.50 maps to 10% - 60%
    matchPercentage = Math.round(10 + ((bestSimilarity - 0.20) / 0.30) * 50);
  } else {
    // 0.50 to 0.80 maps to 60% - 100%
    matchPercentage = Math.min(100, Math.round(60 + ((bestSimilarity - 0.50) / 0.30) * 40));
  }

  // اعتماد عتبة الـ 70% بدقة صارمة وفق طلب المؤسسة
  const isMatch = matchPercentage >= threshold;

  return {
    isMatch,
    matchPercentage,
    similarity: Number(bestSimilarity.toFixed(4)),
    distance: Number((1 - bestSimilarity).toFixed(4))
  };
};
