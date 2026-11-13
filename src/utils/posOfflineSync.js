/**
 * posOfflineSync.js
 * محرك التخزين المحلي والمزامنة الذكية المقاومة للانقطاع (Offline-First POS Sync Engine)
 * - يضمن استمرار الكاشير في البيع حتى لو انقطع الإنترنت لأيام (Zero-Downtime POS).
 * - نمط Outbox Pattern: تخزين الفاتورة محلياً مع حدث المزامنة داخل معاملة ذرية.
 * - منع تكرار الفواتير والحركات المخزنية قطعياً عبر مفاتيح عدم التكرار (Idempotency Keys).
 * - رصد فوري لعودة الاتصال والمزامنة الخلفية دون تعطيل واجهة المستخدم.
 */

import { API_BASE_URL } from './apiClient';

const STORAGE_KEYS = {
  PRODUCTS: 'pharma_pos_products',
  SALES: 'pharma_pos_sales',
  OUTBOX: 'pharma_pos_outbox',
  SHIFTS: 'pharma_pos_shifts',
  CUSTOMERS: 'pharma_pos_customers',
  LAST_SYNC: 'pharma_pos_last_sync'
};

/**
 * 1. استرجاع قائمة الأحداث في طابور المزامنة المحلي (Outbox Queue)
 */
export function getLocalOutbox() {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.OUTBOX);
    return raw ? JSON.parse(raw) : [];
  } catch (e) {
    console.warn('Failed to load POS outbox:', e);
    return [];
  }
}

/**
 * 2. حفظ طابور المزامنة
 */
function saveLocalOutbox(outbox) {
  try {
    localStorage.setItem(STORAGE_KEYS.OUTBOX, JSON.stringify(outbox));
    // بث حدث تحديث عداد المزامنة
    window.dispatchEvent(new CustomEvent('pos:outbox-updated', { detail: { count: outbox.length } }));
  } catch (e) {
    console.error('Failed to save POS outbox:', e);
  }
}

/**
 * 3. حفظ فاتورة بيع جديدة محلياً مع إدراجها في طابور المزامنة
 */
export function commitLocalSale(saleData) {
  const timestamp = Date.now();
  const invoiceNumber = saleData.invoiceNumber || `INV-${new Date().toISOString().slice(2, 10).replace(/-/g, '')}-${Math.floor(1000 + Math.random() * 9000)}`;
  const branchId = saleData.branchId || 'main';
  const idempotencyKey = `pos_${branchId}_${invoiceNumber}_${timestamp}`;

  const finalizedSale = {
    ...saleData,
    id: saleData.id || `sale_${timestamp}_${Math.random().toString(36).substring(2, 7)}`,
    invoiceNumber,
    idempotencyKey,
    createdAt: new Date().toISOString(),
    syncStatus: 'pending' // 'pending' | 'synced' | 'failed'
  };

  // 1. الحفظ في سجل الفواتير المحلي الدائم مع حماية مساحة التخزين (LocalStorage Quota Guard)
  try {
    const currentSalesRaw = localStorage.getItem(STORAGE_KEYS.SALES);
    const currentSales = currentSalesRaw ? JSON.parse(currentSalesRaw) : [];
    
    // تجنب تخزين سلاسل base64 الضخمة للروشتات داخل السجل السطحي للذاكرة المحلية
    const journalSale = { ...finalizedSale };
    if (journalSale.rxImage && journalSale.rxImage.length > 5000) {
      journalSale.hasRxImage = true;
      journalSale.rxImage = undefined; // تفريغ الصورة لتفادي QuotaExceededError
    }

    currentSales.unshift(journalSale);
    // الاحتفاظ بآخر 500 فاتورة محلياً للبحث السريع
    if (currentSales.length > 500) currentSales.length = 500;
    localStorage.setItem(STORAGE_KEYS.SALES, JSON.stringify(currentSales));
  } catch (e) {
    console.warn('Error saving local sale journal (attempting trimmed fallback):', e);
    try {
      // محاولة طوارئ بتخفيض السجل
      const currentSalesRaw = localStorage.getItem(STORAGE_KEYS.SALES);
      const currentSales = currentSalesRaw ? JSON.parse(currentSalesRaw) : [];
      localStorage.setItem(STORAGE_KEYS.SALES, JSON.stringify(currentSales.slice(0, 50)));
    } catch {}
  }

  // 2. إدراج حدث البيع في طابور المزامنة Outbox
  const outbox = getLocalOutbox();
  const outboxEvent = {
    eventId: `evt_${timestamp}_${Math.random().toString(36).substring(2, 8)}`,
    eventType: 'sale.created',
    idempotencyKey,
    payload: finalizedSale,
    retryCount: 0,
    createdAt: new Date().toISOString(),
    status: 'pending'
  };
  outbox.push(outboxEvent);
  saveLocalOutbox(outbox);

  // 3. خصم المخزون المحلي اللحظي
  deductLocalStock(finalizedSale.items);

  // 4. محاولة المزامنة الفورية في الخلفية إذا كان الإنترنت متاحاً
  if (navigator.onLine) {
    triggerBackgroundSync();
  }

  return finalizedSale;
}

/**
 * 4. خصم أرصدة المخزون المحلي اللحظي بعد البيع (يدعم المخزون السالب المؤقت للأوفلاين)
 */
export function deductLocalStock(items = []) {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.PRODUCTS);
    const products = raw ? JSON.parse(raw) : [];

    items.forEach((item) => {
      let p = products.find((prod) => prod.id === item.productId || (item.barcode && prod.barcode === item.barcode));
      if (!p) {
        // إنشاء صنف مؤقت محلياً لحين المزامنة
        p = {
          id: item.productId || `prod_${Date.now()}`,
          barcode: item.barcode,
          tradeNameAr: item.tradeNameAr,
          tradeNameEn: item.tradeNameEn || item.tradeNameAr,
          packSize: item.packSize || 1,
          piecesPerSubUnit: item.piecesPerSubUnit || 10,
          publicPrice: item.unitPrice || 0,
          batches: []
        };
        products.push(p);
      }

      if (!Array.isArray(p.batches)) p.batches = [];

      let remainingQtyToDeduct = item.unitType === 'base'
        ? item.quantity
        : item.unitType === 'sub'
        ? item.quantity / (p.packSize || 1)
        : item.quantity / ((p.packSize || 1) * (p.piecesPerSubUnit || 1));

      // 1. إذا تم تحديد تشغيلة معينة (مثل إدخالها من العلبة)
      const targetBatchNo = item.selectedBatch?.batchNumber || item.batchNumber;
      if (targetBatchNo) {
        let b = p.batches.find((bRow) => (bRow.batchNumber || bRow.batchNo) === targetBatchNo);
        if (!b) {
          b = {
            id: item.selectedBatch?.id || `b_${p.id}_${targetBatchNo}`,
            batchNo: targetBatchNo,
            batchNumber: targetBatchNo,
            expiryDate: item.selectedBatch?.expiryDate || item.expiryDate || '2028-12-31',
            qtyBase: 0,
            isProvisional: true
          };
          p.batches.push(b);
        }
        b.qtyBase = parseFloat((parseFloat(b.qtyBase || 0) - remainingQtyToDeduct).toFixed(4));
        remainingQtyToDeduct = 0;
      } else {
        // 2. خصم FEFO من التشغيلات المتوفرة
        for (const batch of p.batches) {
          if (remainingQtyToDeduct <= 0) break;
          const currentBatchQty = parseFloat(batch.qtyBase || 0);
          if (currentBatchQty > 0) {
            if (currentBatchQty >= remainingQtyToDeduct) {
              batch.qtyBase = parseFloat((currentBatchQty - remainingQtyToDeduct).toFixed(4));
              remainingQtyToDeduct = 0;
            } else {
              remainingQtyToDeduct -= currentBatchQty;
              batch.qtyBase = 0;
            }
          }
        }

        // 3. إذا تبقى رصيد مطلوب خصمه، ننشئ تشغيلة سالبة مؤقتة
        if (remainingQtyToDeduct > 0) {
          const provBatch = {
            id: `b_prov_${p.id}_${Date.now()}`,
            batchNo: 'PROV-OFFLINE',
            batchNumber: 'PROV-OFFLINE',
            expiryDate: '2028-12-31',
            qtyBase: -parseFloat(remainingQtyToDeduct.toFixed(4)),
            isProvisional: true
          };
          p.batches.push(provBatch);
        }
      }
    });

    localStorage.setItem(STORAGE_KEYS.PRODUCTS, JSON.stringify(products));
  } catch (e) {
    console.warn('Error deducting local stock:', e);
  }
}

/**
 * 5. محرك المزامنة الخلفية مع السيرفر السحابي (Background Sync Engine)
 */
let isSyncingActive = false;

export async function triggerBackgroundSync() {
  if (isSyncingActive || !navigator.onLine) return;
  const outbox = getLocalOutbox();
  if (outbox.length === 0) return;

  isSyncingActive = true;
  window.dispatchEvent(new CustomEvent('pos:sync-status', { detail: { isSyncing: true } }));

  try {
    const remainingOutbox = [];

    for (const evt of outbox) {
      try {
        const token = localStorage.getItem('outstock_token') || localStorage.getItem('app_auth_token') || localStorage.getItem('app_token') || '';
        const headers = { 'Content-Type': 'application/json' };
        if (token) headers['Authorization'] = `Bearer ${token}`;

        let res = null;
        if (evt.endpoint) {
          // حدث ذو نقطة نهاية مخصصة (مثل خصم المحفظة أو تسجيل عميل جديد)
          res = await fetch(evt.endpoint, {
            method: 'POST',
            headers,
            body: JSON.stringify(evt.payload || {})
          }).catch(() => null);
        } else {
          // محاولة الإرسال لنقطة النهاية الذرية المباشرة أولاً
          const primarySyncUrl = API_BASE_URL ? `${API_BASE_URL}/stock/pos/sale-checkout` : '/api/stock/pos/sale-checkout';
          res = await fetch(primarySyncUrl, {
            method: 'POST',
            headers,
            body: JSON.stringify(evt.payload || evt)
          }).catch(() => null);

          if (!res || !res.ok) {
            // الرجوع إلى نقطة النهاية الاحتياطية pos/sync-event
            const fallbackUrl = API_BASE_URL ? `${API_BASE_URL}/pos/sync-event` : '/api/pos/sync-event';
            res = await fetch(fallbackUrl, {
              method: 'POST',
              headers,
              body: JSON.stringify(evt)
            }).catch(() => null);
          }
        }

        if (res && res.ok) {
          // تم التأكيد بنجاح من السيرفر
          markSaleAsSynced(evt.payload?.id);
        } else {
          // فشل الاتصال أو السيرفر غير متوفر: يظل في الطابور لإعادة المحاولة لاحقاً
          evt.retryCount = (evt.retryCount || 0) + 1;
          remainingOutbox.push(evt);
        }
      } catch (err) {
        evt.retryCount = (evt.retryCount || 0) + 1;
        remainingOutbox.push(evt);
      }
    }

    saveLocalOutbox(remainingOutbox);
    localStorage.setItem(STORAGE_KEYS.LAST_SYNC, new Date().toISOString());
  } finally {
    isSyncingActive = false;
    window.dispatchEvent(new CustomEvent('pos:sync-status', { detail: { isSyncing: false } }));
  }
}

function markSaleAsSynced(saleId) {
  if (!saleId) return;
  try {
    const currentSalesRaw = localStorage.getItem(STORAGE_KEYS.SALES);
    if (!currentSalesRaw) return;
    const sales = JSON.parse(currentSalesRaw);
    const target = sales.find((s) => s.id === saleId);
    if (target) {
      target.syncStatus = 'synced';
      localStorage.setItem(STORAGE_KEYS.SALES, JSON.stringify(sales));
    }
  } catch {}
}

/**
 * 6. الاستماع المباشر لحالة الشبكة لإطلاق المزامنة تلقائياً
 */
if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    console.log('🌐 POS Network restored. Initiating automatic outbox sync...');
    triggerBackgroundSync();
  });
}
