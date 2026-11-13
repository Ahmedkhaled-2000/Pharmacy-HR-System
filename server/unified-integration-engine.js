/**
 * server/unified-integration-engine.js
 * ══════════════════════════════════════════════════════════════════════════════
 * 🔗 [Enterprise Addition 3] محرك التكامل الموحد (Unified Integration Engine)
 * يوحد طريقة تواصل الوحدات الداخلية، بث السوكت، إشعارات الواتساب، والمهام الخلفية
 * عبر عقد أحداث موحد (Standardized Event Contract) ونمط الـ Outbox المنضبط.
 * ══════════════════════════════════════════════════════════════════════════════
 */

export class UnifiedIntegrationEngine {
  constructor({ outboxManager, io, db, falconSentinel } = {}) {
    this.outboxManager = outboxManager;
    this.io = io;
    this.db = db;
    this.falconSentinel = falconSentinel;
    this.eventListeners = new Map();
  }

  /**
   * تسجيل مستمع لحدث معين
   */
  on(eventType, handler) {
    if (!this.eventListeners.has(eventType)) {
      this.eventListeners.set(eventType, []);
    }
    this.eventListeners.get(eventType).push(handler);
  }

  subscribe(eventType, handler) {
    return this.on(eventType, handler);
  }

  /**
   * نشر حدث داخلي للمستمعين
   */
  publishEvent(eventType, data) {
    const handlers = this.eventListeners.get(eventType) || [];
    for (const h of handlers) {
      try {
        h(data);
      } catch (e) {
        console.warn(`[IntegrationEngine Listener Error for ${eventType}]:`, e.message);
      }
    }
  }

  /**
   * 📤 نشر حدث معتمد داخل سياق المعاملة الذرية النشطة
   * يضمن إدراج الحدث في الـ Outbox بحيث يُنفذ فقط بعد نجاح الـ COMMIT
   */
  async publishTransactionalEvent(client, { eventType, aggregateType, aggregateId, payload = {} }) {
    if (!client || typeof client.query !== 'function') {
      throw new Error('[IntegrationEngine] Active transaction client is required to publish transactional event.');
    }

    if (!this.outboxManager) {
      throw new Error('[IntegrationEngine] OutboxManager is not initialized.');
    }

    return await this.outboxManager.enqueueEvent(client, eventType, aggregateType, aggregateId, payload);
  }

  /**
   * بث تحديث فوري لجميع الأجهزة والتبويبات
   */
  broadcastEntityDelta(entityType, entityId, data, action = 'update') {
    if (!this.io) return;
    this.io.emit('entity:changed', {
      entityType,
      entityId,
      data,
      action,
      timestamp: new Date().toISOString()
    });
  }

  /**
   * بث تحديث شريحة محددة
   */
  broadcastSliceDelta(sliceKey, sliceData, version = 1) {
    if (!this.io) return;
    this.io.emit('delta:sync', {
      entityType: sliceKey,
      data: sliceData,
      version,
      updated_at: new Date().toISOString()
    });
  }
}
