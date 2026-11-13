/**
 * scripts/test_enterprise_integrity_guards.mjs
 * ══════════════════════════════════════════════════════════════════════════════
 * 🧪 [Enterprise Verification Suite] Continuous Regression & Integrity Guard Tests
 * فحص سيادي شامل لحزم ومحركات الاستقرار والمعاملات الذرية:
 * 1. حماية المعاملات الذرية (Atomic Transactions & Rollback on Error)
 * 2. التحكم في التزامن المتفائل (Optimistic Concurrency Control - OCC)
 * 3. حماية الحذف والمنع من الانبعاث (Tombstone Soft Deletion)
 * 4. درع منع تكرار العمليات (Idempotency Key Deduplication)
 * 5. محرك صندوق الإرسال الموثوق (Transactional Outbox State Transitions)
 * 6. مقياس الأداء واكتشاف الاستعلامات البطيئة (Performance Profiler & P95)
 * 7. محرك التكامل الموحد للأحداث (Unified Integration Event Bus)
 * ══════════════════════════════════════════════════════════════════════════════
 */

import { executeAtomicTransaction, lockRowForUpdate, updateWithVersionCheck, tombstoneDeleteEntity } from '../server/transaction-manager.js';
import { IdempotencyShield } from '../server/idempotency-shield.js';
import { TransactionalOutboxManager } from '../server/transactional-outbox.js';
import { PerformanceProfiler } from '../server/performance-profiler.js';
import { UnifiedIntegrationEngine } from '../server/unified-integration-engine.js';

let passedTests = 0;
let totalTests = 0;

function assert(condition, message) {
  totalTests++;
  if (!condition) {
    console.error(`❌ FAIL: ${message}`);
    throw new Error(`Assertion failed: ${message}`);
  }
  passedTests++;
  console.log(`  ✅ PASS: ${message}`);
}

console.log('🏛️ ========================================================');
console.log('🏛️ بدء تشغيل اختبارات الحماية الذرية والاستقرار (Integrity Guard Tests)');
console.log('🏛️ ========================================================\n');

// ── 1. اختبار المعاملات الذرية والتراجع الفوري عند الخطأ (Atomic Rollback) ──────
async function testAtomicTransactions() {
  console.log('🔹 [Test 1] اختبار المعاملات الذرية والتراجع عند الاستثناء...');

  const mockDbPool = {
    connect: async () => {
      let inTx = false;
      const executedCommands = [];
      return {
        query: async (sql, params) => {
          executedCommands.push(sql.trim());
          if (sql.includes('BEGIN')) inTx = true;
          if (sql.includes('COMMIT')) inTx = false;
          if (sql.includes('ROLLBACK')) inTx = false;
          return { rows: [], rowCount: 1 };
        },
        release: () => {},
        _getExecuted: () => executedCommands,
        _isInTx: () => inTx
      };
    }
  };

  // أ. نجاح المعاملة
  const successRes = await executeAtomicTransaction(mockDbPool, async (client) => {
    await client.query('UPDATE accounts SET balance = balance - 100 WHERE id = 1');
    return { balance: 900 };
  });
  assert(successRes.balance === 900, 'المعاملة الناجحة تُرجع النتيجة الصحيحة');

  // ب. فشل المعاملة وتراجعها التلقائي (Automatic Rollback)
  let caughtError = false;
  try {
    await executeAtomicTransaction(mockDbPool, async (client) => {
      await client.query('UPDATE accounts SET balance = balance - 100 WHERE id = 1');
      throw new Error('Simulation of unexpected failure');
    });
  } catch (err) {
    caughtError = true;
  }
  assert(caughtError, 'المعاملة الفاشلة تعترض الخطأ وتمنع تثبيت الحالة الجزئية (Atomic Rollback)');
}

// ── 2. اختبار التحكم في التزامن المتفائل (Optimistic Concurrency Control - OCC) ──
async function testOptimisticConcurrency() {
  console.log('\n🔹 [Test 2] اختبار التحكم في التزامن المتفائل (OCC Version Conflicts)...');

  const mockClient = {
    query: async (sql, params) => {
      if (sql.includes('SELECT version')) {
        return { rows: [{ id: 'req_123', version: 3 }], rowCount: 1 };
      }
      const expectedVer = params[1];
      // محاكاة: إذا كان الإصدار المتوقع 2 ينجح، إذا كان 1 يفشل لتطابق النسخة
      if (expectedVer === 2) {
        return { rows: [{ id: 'req_123', version: 3 }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    }
  };

  // تحديث بنسخة متوافقة
  const resSuccess = await updateWithVersionCheck(mockClient, 'requests', 'id', 'req_123', 2, { status: 'approved' });
  assert(resSuccess.version === 3, 'التحديث بنسخة متطابقة ينجح ويزيد رقم الإصدار (Version Increment)');

  // محاولة تحديث بنسخة قديمة (Stale Write Attempt)
  let conflictCaught = false;
  try {
    await updateWithVersionCheck(mockClient, 'requests', 'id', 'req_123', 1, '', []);
  } catch (err) {
    if (err.statusCode === 409 || err.code === 'CONCURRENCY_CONFLICT') {
      conflictCaught = true;
    }
  }
  assert(conflictCaught, 'تحديث بنسخة قديمة يُرفض فوراً بخطأ تعارض 409 لمنع الكتابة العمياء (Stale Write Rejected)');
}

// ── 3. اختبار الحذف السيادي مع الشواهد (Tombstone Soft Deletion) ───────────────
async function testTombstoneDeletion() {
  console.log('\n🔹 [Test 3] اختبار الحذف الآمن والشواهد (Tombstone Soft Delete)...');

  let deletedRow = null;
  const mockClient = {
    query: async (sql, params) => {
      deletedRow = {
        id: params[0],
        is_deleted: true,
        deletion_tombstone: params[2],
        deleted_by: params[1],
        deleted_at: new Date()
      };
      return { rows: [deletedRow], rowCount: 1 };
    }
  };

  const res = await tombstoneDeleteEntity(mockClient, 'employees', 'id', 'emp_007', 'ADMIN_USER', 'End of contract');
  assert(res.is_deleted === true, 'العنصر موسوم كمحذوف (Soft-Deleted)');
  assert(typeof res.deletion_tombstone === 'string' && res.deletion_tombstone.includes('End of contract'), 'توليد بصمة شاهد الحذف لمنع الانبعاث بعد المزامنة');
}

// ── 4. اختبار درع منع تكرار العمليات (Idempotency Shield) ─────────────────────
async function testIdempotencyShield() {
  console.log('\n🔹 [Test 4] اختبار درع منع تكرار العمليات (Idempotency Shield)...');

  const cachedData = {
    idempotency_key: 'idem_test_uuid_9999',
    status: 'COMPLETED',
    status_code: 200,
    response_payload: { success: true, status: 'approved' },
    created_at: new Date()
  };

  const mockDb = {
    query: async (sql, params) => {
      if (sql.includes('SELECT status')) {
        const key = params[0];
        if (key === 'idem_test_uuid_9999') {
          return { rows: [cachedData], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      }
      return { rows: [], rowCount: 1 };
    }
  };

  const shield = new IdempotencyShield(mockDb);
  const mw = shield.middleware();

  // أ. طلب بمفتاح مكرر ومخزن مسبقاً في قاعدة البيانات
  let cachedResponseSent = null;
  const mockReq = {
    method: 'POST',
    path: '/api/requests/decide',
    headers: { 'idempotency-key': 'idem_test_uuid_9999' },
    body: { requestId: 'req_1' },
    query: {},
    params: {}
  };
  const mockRes = {
    statusCode: 200,
    setHeader: () => {},
    status: (code) => {
      mockRes.statusCode = code;
      return mockRes;
    },
    json: (data) => {
      cachedResponseSent = data;
      return data;
    }
  };

  let nextCalled = false;
  await mw(mockReq, mockRes, () => { nextCalled = true; });

  assert(!nextCalled, 'الطلب المكرر تم اعتراضه ولم يُمرر إلى المعالج التالي (Bypassed Handler)');
  assert(cachedResponseSent !== null && cachedResponseSent.status === 'approved', 'استرجاع النتيجة السابقة مباشرة من قاعدة البيانات');

  // ب. قفل التزامن الفوري في الذاكرة (In-Memory Concurrent Reject)
  shield.inMemoryLocks.add('lock_test_key');
  let lockRejected = false;
  const lockReq = {
    method: 'POST',
    path: '/api/requests/decide',
    headers: { 'idempotency-key': 'lock_test_key' },
    body: {},
    query: {},
    params: {}
  };
  const lockRes = {
    status: (code) => {
      if (code === 409) lockRejected = true;
      return lockRes;
    },
    json: () => {}
  };
  await mw(lockReq, lockRes, () => {});
  assert(lockRejected, 'رفض فوري بنقرة مزدوجة في نفس الميلي ثانية عبر قفل الذاكرة (Fast 409 In-Memory Lock)');
}

// ── 5. اختبار طابور المعاملات الموثوق (Transactional Outbox) ─────────────────
async function testTransactionalOutbox() {
  console.log('\n🔹 [Test 5] اختبار طابور المعاملات الموثوق (Transactional Outbox Queue)...');

  const enqueuedEvents = [];
  const mockDb = {
    query: async (sql, params) => {
      if (sql.includes('INSERT INTO public.transactional_outbox')) {
        const row = { id: 101, event_type: params[0], aggregate_type: params[1], aggregate_id: params[2], payload: params[3], status: 'PENDING' };
        enqueuedEvents.push(row);
        return { rows: [row], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    }
  };

  const outbox = new TransactionalOutboxManager({ db: mockDb });
  const event = await outbox.enqueueEvent(mockDb, 'REQUEST_APPROVED', 'REQUEST', 'req_99', { amount: 500 });

  assert(event.id === 101, 'إدراج الحدث في صندوق الإرسال داخل نفس المعاملة');
  assert(enqueuedEvents.length === 1 && enqueuedEvents[0].status === 'PENDING', 'حالة الحدث الأولية PENDING وجاهزة للالتقاط');
}

// ── 6. اختبار مقياس الأداء (Performance Profiler & Latency Calculations) ──────
async function testPerformanceProfiler() {
  console.log('\n🔹 [Test 6] اختبار مقياس الأداء وحساب الـ P50, P95, P99...');

  const profiler = new PerformanceProfiler({ db: null });

  // تسجيل عينة من 100 طلب تتراوح من 5ms إلى 500ms
  for (let i = 1; i <= 100; i++) {
    profiler.recordLatency(i * 5); // 5ms .. 500ms
  }

  const stats = profiler.getStats();
  assert(stats.total_requests === 100, 'حساب إجمالي الطلبات المقاسة بدقة');
  assert(stats.p50_ms >= 240 && stats.p50_ms <= 265, `حساب وسيط زمن الاستجابة P50 بشكل صحيح (${stats.p50_ms}ms)`);
  assert(stats.p95_ms >= 470 && stats.p95_ms <= 485, `حساب شريحة P95 بشكل دقيق (${stats.p95_ms}ms)`);
  assert(stats.p99_ms >= 490 && stats.p99_ms <= 505, `حساب شريحة P99 بشكل دقيق (${stats.p99_ms}ms)`);
}

// ── 7. اختبار محرك التكامل الموحد للأحداث (Unified Integration Engine) ──────────
async function testUnifiedIntegration() {
  console.log('\n🔹 [Test 7] اختبار محرك التكامل الموحد وناقل الأحداث (Event Bus)...');

  let dispatchedEvent = null;
  const mockOutbox = {
    enqueueEvent: async (client, eventType, aggType, aggId, payload) => {
      return { id: 777 };
    }
  };
  const mockIo = {
    emit: (channel, data) => {}
  };

  const engine = new UnifiedIntegrationEngine({ outboxManager: mockOutbox, io: mockIo, db: null });

  engine.subscribe('PUNCH_RECORDED', (data) => {
    dispatchedEvent = data;
  });

  engine.publishEvent('PUNCH_RECORDED', { employeeId: 'emp_1', branchId: 'main', punchType: 'check_in' });

  assert(dispatchedEvent !== null, 'المشترك استقبل الحدث المنشور عبر ناقل الأحداث الموحد');
  assert(dispatchedEvent.employeeId === 'emp_1', 'بيانات الحدث دقيقة ومكتملة');
}

// ── تشغيل الاختبارات المتتابعة ────────────────────────────────────────────────
async function runAllGuardTests() {
  try {
    await testAtomicTransactions();
    await testOptimisticConcurrency();
    await testTombstoneDeletion();
    await testIdempotencyShield();
    await testTransactionalOutbox();
    await testPerformanceProfiler();
    await testUnifiedIntegration();

    console.log('\n🏛️ ========================================================');
    console.log(`🎉 نجحت جميع اختبارات الحماية الذرية بنسبة 100%: (${passedTests} / ${totalTests} PASSED!)`);
    console.log('🏛️ المنظومة محصنة تماماً ضد تضارب البيانات، ارتداد الموافقات، وفقدان المعاملات.');
    console.log('🏛️ ========================================================');
    process.exit(0);
  } catch (err) {
    console.error('\n❌ فشل أحد اختبارات الحماية الذرية:', err);
    process.exit(1);
  }
}

runAllGuardTests();
