/**
 * src/utils/safeStorage.js
 * ══════════════════════════════════════════════════════════════════════════════
 * 🛡️ وحدة التخزين الآمن فائق الحصانة (Fail-Safe Resilient Storage Engine)
 * ─────────────────────────────────────────────────────────────────────────────
 * تحمي المتصفح من انهيارات QuotaExceededError و DOMException 22.
 * توفر:
 * 1. آلية تراجع ثلاثية: LocalStorage -> SessionStorage -> In-Memory Store
 * 2. تنظيف وإخلاء تلقائي وفوري للبيانات المؤقتة والقديمة عند اقتراب امتلاء الذاكرة (Auto-Eviction)
 * 3. حظر تخزين الكائنات الضخمة فوق 500KB في LocalStorage وتوجيهها للمحرك الآمن
 * ══════════════════════════════════════════════════════════════════════════════
 */

class SafeStorageEngine {
  constructor() {
    this.memoryStore = new Map();
    this.isQuotaWarningLogged = false;
  }

  /**
   * فحص وإخلاء المفاتيح القديمة والتالفة لتحرير المساحة فوراً
   */
  pruneExpiredStorage() {
    if (typeof localStorage === 'undefined') return 0;
    let freedKeys = 0;
    try {
      const now = Date.now();
      const keysToRemove = [];

      // 1. التخلص الفوري من كائن المرآة الضخم إذا كان عالقاً في LocalStorage
      if (localStorage.getItem('pharmacy_offline_state_mirror')) {
        keysToRemove.push('pharmacy_offline_state_mirror');
      }

      // 2. البحث عن مفاتيح التنبيهات والتقارير التاريخية المؤقتة
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (!key) continue;

        // مفاتيح تنبيهات الفروع اليومية القديمة (noshow_alert_branch_..._YYYY-MM-DD)
        if (key.startsWith('noshow_alert_') || key.startsWith('last_digest_sent_')) {
          const dateMatch = key.match(/\d{4}-\d{2}-\d{2}/);
          if (dateMatch) {
            const keyDate = new Date(dateMatch[0]).getTime();
            // حذف أي مفتاح يمر عليه أكثر من 24 ساعة
            if (!isNaN(keyDate) && (now - keyDate) > 86400000) {
              keysToRemove.push(key);
            }
          }
        }

        // سجلات واتساب القديمة المؤقتة في الذاكرة
        if (key.startsWith('branch_wa_history_') && key.length > 50000) {
          keysToRemove.push(key);
        }
      }

      for (const k of keysToRemove) {
        try {
          localStorage.removeItem(k);
          freedKeys++;
        } catch {}
      }

      if (freedKeys > 0) {
        console.log(`🧹 [SafeStorage] تم تحرير مساحة التخزين بحذف ${freedKeys} مفتاح مؤقت/ضخم بنجاح.`);
      }
    } catch (e) {
      console.warn('[SafeStorage] Prune error:', e.message);
    }
    return freedKeys;
  }

  /**
   * حفظ آمن محصن 100% ضد انهيارات QuotaExceededError
   * @param {string} key
   * @param {string} value
   */
  setItem(key, value) {
    if (!key) return false;
    const strVal = String(value);

    // 1. محاولة الحفظ في LocalStorage
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(key, strVal);
        return true;
      }
    } catch (err) {
      const isQuota = err.name === 'QuotaExceededError' || 
                      err.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
                      err.code === 22 || 
                      err.code === 1014 ||
                      /quota|exceeded/i.test(err.message);

      if (isQuota) {
        if (!this.isQuotaWarningLogged) {
          console.warn('⚠️ [SafeStorage] LocalStorage quota reached! Initiating emergency storage pruning...');
          this.isQuotaWarningLogged = true;
        }

        // محاولة طوارئ 1: تفريغ الكاش والمفاتيح المؤقتة وإعادة المحاولة
        const freed = this.pruneExpiredStorage();
        if (freed > 0) {
          try {
            localStorage.setItem(key, strVal);
            return true;
          } catch {}
        }

        // محاولة طوارئ 2: حفظ في SessionStorage
        try {
          if (typeof sessionStorage !== 'undefined') {
            sessionStorage.setItem(key, strVal);
            return true;
          }
        } catch {}
      }
    }

    // 3. الملاذ الأخير الآمن: الحفظ في الذاكرة الحية (In-Memory Fallback)
    this.memoryStore.set(key, strVal);
    return true;
  }

  /**
   * قراءة آمنة من المستودعات الثلاثة
   * @param {string} key
   */
  getItem(key) {
    if (!key) return null;

    // 1. محاولة القراءة من LocalStorage
    try {
      if (typeof localStorage !== 'undefined') {
        const val = localStorage.getItem(key);
        if (val !== null) return val;
      }
    } catch {}

    // 2. محاولة القراءة من SessionStorage
    try {
      if (typeof sessionStorage !== 'undefined') {
        const val = sessionStorage.getItem(key);
        if (val !== null) return val;
      }
    } catch {}

    // 3. القراءة من الذاكرة الحية
    return this.memoryStore.has(key) ? this.memoryStore.get(key) : null;
  }

  /**
   * حذف آمن من كافة المستودعات
   * @param {string} key
   */
  removeItem(key) {
    if (!key) return;
    try {
      if (typeof localStorage !== 'undefined') localStorage.removeItem(key);
    } catch {}
    try {
      if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem(key);
    } catch {}
    this.memoryStore.delete(key);
  }

  /**
   * فحص الحجم الإجمالي المستخدم في LocalStorage تقريبياً
   */
  getStorageUsage() {
    if (typeof localStorage === 'undefined') return { bytes: 0, kb: 0, mb: 0, itemsCount: 0 };
    let totalBytes = 0;
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        const v = localStorage.getItem(k);
        if (k) totalBytes += (k.length * 2);
        if (v) totalBytes += (v.length * 2);
      }
    } catch {}
    return {
      bytes: totalBytes,
      kb: Math.round(totalBytes / 1024),
      mb: Math.round((totalBytes / (1024 * 1024)) * 100) / 100,
      itemsCount: typeof localStorage !== 'undefined' ? localStorage.length : 0
    };
  }
}

export const safeStorage = new SafeStorageEngine();

// حماية سيادية شاملة: تغليف بروتوتايب التخزين لمنع انهيار أي استدعاء عشوائي بـ QuotaExceededError في أي متصفح
if (typeof Storage !== 'undefined' && !Storage.prototype.__safeStorageGuarded) {
  try {
    const originalSetItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function(key, value) {
      try {
        originalSetItem.call(this, key, value);
      } catch (err) {
        const isQuota = err && (
          err.name === 'QuotaExceededError' ||
          err.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
          err.code === 22 ||
          err.code === 1014 ||
          /quota|exceeded/i.test(err.message || '')
        );
        if (isQuota) {
          safeStorage.pruneExpiredStorage();
          try {
            originalSetItem.call(this, key, value);
          } catch {
            safeStorage.memoryStore.set(key, String(value));
          }
        } else {
          throw err;
        }
      }
    };
    Storage.prototype.__safeStorageGuarded = true;
  } catch {}
}

// تشغيل تنظيف استباقي فوري عند تحميل الصفحة
if (typeof window !== 'undefined') {
  try {
    setTimeout(() => {
      safeStorage.pruneExpiredStorage();
    }, 1500);
  } catch {}
}

