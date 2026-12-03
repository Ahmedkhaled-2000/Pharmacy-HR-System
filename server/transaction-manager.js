/**
 * server/transaction-manager.js
 * ══════════════════════════════════════════════════════════════════════════════
 * 🛡️ [Enterprise Addition 1] نظام حماية المعاملات المركزي (Central Transaction Protection Layer)
 * يضمن الذرية المطلقة (ACID Atomicity)، حظر التعديلات المتعارضة (Row-Level Locking)،
 * والتحكم التفاؤلي بالتزامن (Optimistic Concurrency Control - OCC) لمنع ارتداد العمليات.
 * ══════════════════════════════════════════════════════════════════════════════
 */

import crypto from 'crypto';
import { sanitizeSqlIdentifier } from './saas-billing-helpers.js';

export class ConcurrencyConflictError extends Error {
  constructor(message = 'تم تعديل هذا السجل بواسطة مستخدم أو جهاز آخر. يرجى تحديث الصفحة.', details = {}) {
    super(message);
    this.name = 'ConcurrencyConflictError';
    this.statusCode = 409;
    this.code = 'CONCURRENCY_CONFLICT';
    this.details = details;
  }
}

export class TransactionExecutionError extends Error {
  constructor(message, originalError = null) {
    super(message);
    this.name = 'TransactionExecutionError';
    this.statusCode = 500;
    this.originalError = originalError;
  }
}

/**
 * ⚡ تنفيذ وحدة عمل ذرية كاملة (All-or-Nothing Unit of Work)
 * تضمن إما نجاح كافة الخطوات معاً أو التراجع التام (ROLLBACK) عند حدوث أي خطأ
 * @param {import('pg').Pool} dbPool حوض اتصالات قاعدة البيانات
 * @param {Function} workFn دالة العمل المستلمة لعميل المعاملة (client)
 * @param {Object} options خيارات المعاملة (مستوى العزل، المهلة، معرّف المعاملة)
 */
export async function executeAtomicTransaction(dbPool, workFn, options = {}) {
  if (!dbPool || typeof dbPool.connect !== 'function') {
    throw new Error('[TransactionManager] Database pool instance is required.');
  }

  const txId = options.txId || `tx_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const isolationLevel = options.isolationLevel || 'READ COMMITTED'; // أو 'REPEATABLE READ'
  const client = await dbPool.connect();

  try {
    await client.query(`BEGIN TRANSACTION ISOLATION LEVEL ${isolationLevel}`);
    
    // إذا حُددت مهلة زمنية للقفل (Lock Timeout لمنع الـ Deadlocks)
    if (options.lockTimeoutMs) {
      await client.query(`SET LOCAL lock_timeout = '${parseInt(options.lockTimeoutMs, 10)}ms'`);
    }

    const result = await workFn(client, txId);

    await client.query('COMMIT');
    return result;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackErr) {
      console.error(`[TransactionManager ${txId}] Rollback failed:`, rollbackErr.message);
    }

    if (error instanceof ConcurrencyConflictError) {
      throw error;
    }
    throw new TransactionExecutionError(`[Transaction ${txId}] فشل تنفيذ المعاملة الذرية: ${error.message}`, error);
  } finally {
    client.release();
  }
}

/**
 * 🔒 قفل الصف لمنع التعديل المتزامن (Row-Level Lock)
 * @param {import('pg').PoolClient} client عميل المعاملة النشطة
 * @param {string} tableName اسم الجدول
 * @param {string} idColumn اسم عمود المعرف الأساسي
 * @param {any} idValue قيمة المعرف
 */
export async function lockRowForUpdate(client, tableName, idColumn, idValue) {
  const safeTable = sanitizeSqlIdentifier(tableName);
  const safeIdCol = sanitizeSqlIdentifier(idColumn);
  const query = `
    SELECT * FROM "${safeTable}"
    WHERE "${safeIdCol}" = $1
    FOR UPDATE
  `;
  const res = await client.query(query, [idValue]);
  return res.rows[0] || null;
}

/**
 * 🛡️ فحص رقم الإصدار وتحديثه تفاؤلياً (Optimistic Concurrency Control)
 * يمنع التحديث إذا كان السجل قد تم تعديله بالفعل برقم إصدار أحدث
 * @param {import('pg').PoolClient} client عميل المعاملة
 * @param {string} tableName اسم الجدول
 * @param {string} idColumn اسم عمود المعرف
 * @param {any} idValue قيمة المعرف
 * @param {number} expectedVersion رقم الإصدار المتوقع من العميل
 * @param {string} extraSetClause جملة SQL إضافية للتحديث
 * @param {Array} extraParams مصفوفة المعاملات الإضافية
 */
export async function updateWithVersionCheck(client, tableName, idColumn, idValue, expectedVersion, extraSetClause = '', extraParams = []) {
  const safeTable = sanitizeSqlIdentifier(tableName);
  const safeIdCol = sanitizeSqlIdentifier(idColumn);
  const expectedVerNum = parseInt(expectedVersion, 10);
  if (isNaN(expectedVerNum)) {
    // إذا لم يرسل العميل إصداراً، نقرأ الإصدار الحالي ونحدثه بأمان
    const curRes = await client.query(`SELECT version FROM "${safeTable}" WHERE "${safeIdCol}" = $1 LIMIT 1`, [idValue]);
    if (curRes.rows.length === 0) return null;
    const curVer = curRes.rows[0].version || 1;
    const updateSql = `
      UPDATE "${safeTable}"
      SET version = version + 1,
          updated_at = CURRENT_TIMESTAMP
          ${extraSetClause ? `, ${extraSetClause}` : ''}
      WHERE "${safeIdCol}" = $1 AND version = $2
      RETURNING *;
    `;
    const res = await client.query(updateSql, [idValue, curVer, ...extraParams]);
    return res.rows[0];
  }

  const updateSql = `
    UPDATE "${safeTable}"
    SET version = version + 1,
        updated_at = CURRENT_TIMESTAMP
        ${extraSetClause ? `, ${extraSetClause}` : ''}
    WHERE "${safeIdCol}" = $1 AND version = $2
    RETURNING *;
  `;

  const res = await client.query(updateSql, [idValue, expectedVerNum, ...extraParams]);

  if (res.rowCount === 0) {
    // السجل موجود ولكن الإصدار اختلف!
    const checkRes = await client.query(`SELECT version, updated_at FROM "${safeTable}" WHERE "${safeIdCol}" = $1 LIMIT 1`, [idValue]);
    if (checkRes.rows.length > 0) {
      const serverVer = checkRes.rows[0].version;
      throw new ConcurrencyConflictError(
        `تعارض تزامن: السجل تم تحديثه على الخادم (إصدار ${serverVer}) بينما أرسل العميل (إصدار ${expectedVerNum}). يرجى تحديث الشاشة.`,
        { serverVersion: serverVer, clientVersion: expectedVerNum, id: idValue }
      );
    }
    return null;
  }

  return res.rows[0];
}

/**
 * 🪦 الحذف الناعم وتوثيق شاهد القبر (Tombstone Soft Deletion)
 * يمنع استرجاع السجل المحذوف نهائياً عند مزامنة الأجهزة القديمة
 */
export async function tombstoneDeleteEntity(client, tableName, idColumn, idValue, deletedBy = 'SYSTEM', tombstoneReason = 'حذف إداري') {
  const safeTable = sanitizeSqlIdentifier(tableName);
  const safeIdCol = sanitizeSqlIdentifier(idColumn);
  const tombstoneHash = crypto.createHash('sha256').update(`${safeTable}:${idValue}:${Date.now()}`).digest('hex').substring(0, 32);
  const sql = `
    UPDATE "${safeTable}"
    SET is_deleted = true,
        deleted_at = CURRENT_TIMESTAMP,
        deleted_by = $2,
        deletion_tombstone = $3,
        updated_at = CURRENT_TIMESTAMP,
        version = version + 1
    WHERE "${safeIdCol}" = $1
    RETURNING *;
  `;
  const res = await client.query(sql, [idValue, deletedBy, `${tombstoneHash}:${tombstoneReason}`]);
  return res.rows[0] || null;
}
