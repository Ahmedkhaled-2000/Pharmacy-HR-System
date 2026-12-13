import assert from 'assert';
import http from 'http';
import { WarmChromiumPdfPool, sanitizeHtmlForPdf, findChromiumBinary } from '../server/pdf-worker.js';
import {
  normalizeWaPhone,
  sendThroughGatewayWithOutbox,
  WhatsAppOutboxService
} from '../server/whatsapp-outbox.js';
import { TransactionalOutboxManager } from '../server/transactional-outbox.js';

process.env.WA_DISABLE_AUTO_BOOT = 'true';
const waMod = await import('../server/whatsapp-server.js');

let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`✅ [PASS] ${name}`);
  } catch (err) {
    console.error(`❌ [FAIL] ${name}:`, err);
    process.exitCode = 1;
  }
}

await test('1. sanitizeHtmlForPdf strips SSRF vectors and external Google font links', async () => {
  const dirty = `
    <link href="https://fonts.googleapis.com/css2?family=Cairo" rel="stylesheet">
    <link rel="import" href="/etc/passwd">
    <iframe src="http://169.254.169.254/"></iframe>
    <img src="file:///etc/shadow">
    <p>كشف مرتب</p>
  `;
  const clean = sanitizeHtmlForPdf(dirty, { stripExternalFonts: true });
  assert(!clean.includes('file://'), 'file:// must be blocked');
  assert(!clean.includes('<iframe'), 'iframe must be stripped');
  assert(!clean.includes('rel="import"'), 'link import must be stripped');
  assert(!clean.includes('fonts.googleapis.com'), 'external Google Fonts must be stripped');
  assert(clean.includes('كشف مرتب'), 'Arabic content must remain');
});

await test('2. WarmChromiumPdfPool renders concurrent Arabic PDFs with zero SingletonLock errors', async () => {
  const bin = findChromiumBinary();
  if (!bin) {
    console.log('   ⏭️ Skipping Chromium binary render test (no local browser binary)');
    return;
  }
  const pool = new WarmChromiumPdfPool({ concurrency: 2 });
  try {
    const htmls = [1, 2, 3].map((n) => `<!DOCTYPE html><html dir="rtl" lang="ar"><head><meta charset="utf-8"><style>@page{size:A4;margin:10mm;}body{font-family:Tahoma,Arial;}</style></head><body><h1>كشف مرتب تجريبي رقم ${n}</h1><p>الصافي: ${1000 * n} ج.م</p></body></html>`);
    const bufs = await Promise.all(htmls.map((h) => pool.renderHtmlToPdfBuffer(h)));
    assert.strictEqual(bufs.length, 3);
    for (const buf of bufs) {
      assert(Buffer.isBuffer(buf) && buf.length > 1000, 'PDF buffer must be > 1KB');
      assert.strictEqual(buf.slice(0, 4).toString('utf8'), '%PDF', 'Output must be valid %PDF header');
    }
    assert.strictEqual(pool.stats.totalErrors, 0, 'Warm pool should have zero CDP errors');
  } finally {
    await pool.shutdown();
  }
});

await test('3. whatsapp-server /send and /send-bulk return 503 WHATSAPP_NOT_CONNECTED when unpaired', async () => {
  const srv = waMod.app.listen(0, '127.0.0.1');
  await new Promise((r) => srv.once('listening', r));
  const port = srv.address().port;
  try {
    const r1 = await fetch(`http://127.0.0.1:${port}/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: 'hr_main', phone: '01012345678', message: 'test' })
    });
    assert.strictEqual(r1.status, 503);
    const d1 = await r1.json();
    assert.strictEqual(d1.errorCode, 'WHATSAPP_NOT_CONNECTED');

    const r2 = await fetch(`http://127.0.0.1:${port}/send-bulk`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: 'hr_main', messages: [{ phone: '01012345678', message: 'bulk' }] })
    });
    assert.strictEqual(r2.status, 503);
    const d2 = await r2.json();
    assert.strictEqual(d2.errorCode, 'WHATSAPP_NOT_CONNECTED');
  } finally {
    srv.close();
  }
});

await test('4. normalizeWaPhone handles all Egyptian phone variants', async () => {
  assert.strictEqual(normalizeWaPhone('01012345678'), '201012345678');
  assert.strictEqual(normalizeWaPhone('1012345678'), '201012345678');
  assert.strictEqual(normalizeWaPhone('00201012345678'), '201012345678');
  assert.strictEqual(normalizeWaPhone('+20 101-234-5678'), '201012345678');
});

await test('5. sendThroughGatewayWithOutbox queues on 503 and sends on 200', async () => {
  const insertedRows = [];
  const mockDb = {
    query: async (sql, params) => {
      if (sql.includes('INSERT INTO public.whatsapp_outbox_queue')) {
        insertedRows.push({ sql, params });
        return { rows: [{ id: insertedRows.length, status: params[10] }] };
      }
      return { rows: [] };
    }
  };

  let mockStatus = 503;
  const mockGw = http.createServer((req, res) => {
    res.writeHead(mockStatus, { 'Content-Type': 'application/json' });
    if (mockStatus === 503) {
      res.end(JSON.stringify({ success: false, error: 'واتساب إدارة الـ HR غير متصل' }));
    } else {
      res.end(JSON.stringify({ success: true, messageId: 'MSG_OK_1' }));
    }
  });
  await new Promise((r) => mockGw.listen(0, '127.0.0.1', r));
  const gwPort = mockGw.address().port;

  // Point WA_GATEWAY_BASE_URL? Note module reads env at import time; instead test direct gateway outage or mock fetch
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    if (String(url).includes(':3100')) {
      return origFetch(`http://127.0.0.1:${gwPort}${new URL(url).pathname}`, opts);
    }
    return origFetch(url, opts);
  };

  try {
    const rFail = await sendThroughGatewayWithOutbox({
      db: mockDb,
      phone: '01012345678',
      message: 'تنبيه بصمة',
      sourceModule: 'attendance_employee'
    });
    assert.strictEqual(rFail.success, false);
    assert.strictEqual(rFail.queued, true);
    assert.strictEqual(rFail.unpaired, true);
    assert.strictEqual(insertedRows.length, 1);

    mockStatus = 200;
    const rOk = await sendThroughGatewayWithOutbox({
      db: mockDb,
      phone: '01012345678',
      message: 'تنبيه بصمة',
      sourceModule: 'attendance_employee'
    });
    assert.strictEqual(rOk.success, true);
    assert.strictEqual(rOk.messageId, 'MSG_OK_1');
  } finally {
    globalThis.fetch = origFetch;
    mockGw.close();
  }
});

await test('6. WhatsAppOutboxService drainDueQueue expires closed requests and drains active ones', async () => {
  const updates = [];
  const mockRows = [
    {
      id: 101,
      source_module: 'hr_request',
      session_id: 'hr_main',
      strict_session: false,
      recipient_phone: '201092005213',
      message_text: 'طلب منتهي',
      media_payload: {},
      retry_count: 0,
      max_retries: 10,
      metadata: { requestId: 'req_done_1' }
    },
    {
      id: 102,
      source_module: 'attendance_employee',
      session_id: 'hr_main',
      strict_session: false,
      recipient_phone: '201012345678',
      message_text: 'حضور',
      media_payload: {},
      retry_count: 0,
      max_retries: 10,
      metadata: {}
    }
  ];

  const mockDb = {
    connect: async () => ({
      query: async (sql) => {
        if (sql.includes('SELECT * FROM public.whatsapp_outbox_queue')) return { rows: mockRows };
        return { rows: [] };
      },
      release: () => {}
    }),
    query: async (sql, params) => {
      if (sql.includes('SELECT status FROM public.requests')) {
        return { rows: [{ status: 'APPROVED' }] };
      }
      if (sql.includes('UPDATE public.whatsapp_outbox_queue')) {
        updates.push({ sql, params });
      }
      return { rows: [] };
    }
  };

  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (String(url).includes(':3100/send')) {
      return new Response(JSON.stringify({ success: true, messageId: 'DRAIN_OK' }), { status: 200 });
    }
    return origFetch(url);
  };

  try {
    const svc = new WhatsAppOutboxService({ db: mockDb, io: { emit: () => {} } });
    const res = await svc.drainDueQueue({ limit: 10, forceAllUnpaired: true });
    assert.strictEqual(res.processed, 2);
    assert.strictEqual(res.expired, 1);
    assert.strictEqual(res.sent, 1);
    assert(updates.some((u) => u.params[0] === 101 && u.sql.includes("status = 'EXPIRED'")));
    assert(updates.some((u) => u.params[0] === 102 && u.sql.includes("status = 'SENT'")));
  } finally {
    globalThis.fetch = origFetch;
  }
});

await test('7. WhatsAppOutboxService startPayrollWhatsAppBatch uses Redis cache & emits Socket.IO progress', async () => {
  const emitted = [];
  const fakeCache = new Map([['pdf:payslip:payslip_2026-12_emp1_v1', Buffer.alloc(900, 'A').toString('base64')]]);
  const mockRedis = {
    get: async (k) => fakeCache.get(k) || null,
    set: async (k, v) => fakeCache.set(k, v)
  };

  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('/status')) {
      return new Response(JSON.stringify({ status: 'CONNECTED' }), { status: 200 });
    }
    if (u.includes('/send')) {
      return new Response(JSON.stringify({ success: true, messageId: 'PAY_OK' }), { status: 200 });
    }
    return origFetch(url);
  };

  try {
    const svc = new WhatsAppOutboxService({
      db: null,
      redis: mockRedis,
      io: { emit: (evt, payload) => emitted.push({ evt, payload }) }
    });
    const startRes = await svc.startPayrollWhatsAppBatch({
      sessionId: 'hr_main',
      cycleMonth: '2026-12',
      templateId: 'payslip_detailed',
      items: [
        {
          empId: 'emp1',
          empName: 'أحمد خالد',
          phone: '01012345678',
          message: 'كشف المرتب',
          pdfHtml: '<html><body>Test</body></html>',
          requirePdf: true,
          fileName: 'payslip.pdf',
          cacheKey: 'payslip_2026-12_emp1_v1'
        }
      ]
    });
    assert(startRes.batchId.startsWith('PAYWA_'));

    // انتظار إتمام الخلفية
    for (let i = 0; i < 30; i++) {
      const b = svc.activePayrollBatches.get(startRes.batchId);
      if (b?.status === 'COMPLETED') break;
      await new Promise((r) => setTimeout(r, 100));
    }
    const finalBatch = svc.activePayrollBatches.get(startRes.batchId);
    assert.strictEqual(finalBatch.status, 'COMPLETED');
    assert.strictEqual(finalBatch.sentCount, 1);
    assert.strictEqual(finalBatch.cacheHits, 1);
    assert(emitted.some((e) => e.evt === 'payroll_wa:batch_progress' && e.payload.status === 'COMPLETED'));
  } finally {
    globalThis.fetch = origFetch;
  }
});

await test('8. TransactionalOutboxManager does not silently mark WA failures as COMPLETED', async () => {
  const queries = [];
  const mockDb = {
    query: async (sql, params) => {
      queries.push({ sql, params });
      return { rows: [] };
    }
  };
  const mgr = new TransactionalOutboxManager({
    db: mockDb,
    io: null,
    customSendWhatsApp: async () => ({ success: false, queued: false, error: 'Gateway offline' })
  });
  await mgr.dispatchSingleEvent({
    id: 55,
    event_type: 'REQUEST_DECISION_UPDATED',
    aggregate_type: 'REQUEST',
    aggregate_id: 'r1',
    payload: { whatsappNotification: { recipient: '01012345678', message: 'hello' } },
    retry_count: 0,
    max_retries: 5
  });
  assert(queries.some((q) => q.sql.includes("status = CASE WHEN $2::boolean THEN 'DEAD_LETTER' ELSE 'PENDING' END")));
  assert(!queries.some((q) => q.sql.includes("SET status = 'COMPLETED'")));
});

console.log(`\n🎉 Summary: ${passed}/8 tests passed!`);
