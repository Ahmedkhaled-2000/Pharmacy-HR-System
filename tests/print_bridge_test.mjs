import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import http from 'node:http';
import dgram from 'node:dgram';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { initPrintBridgeTables, registerPrintBridgeRoutes } from '../server/print-bridge-manager.js';

const require = createRequire(import.meta.url);
const { encodeBgraToEscPosRaster } = require('../tools/print-bridge/engine/escpos-raster.cjs');
const { buildThermalReceiptHtml } = require('../tools/print-bridge/engine/receipt-renderer.cjs');
const { classifyPrinter } = require('../tools/print-bridge/engine/printer-driver.cjs');
const BridgeDaemon = require('../tools/print-bridge/engine/bridge-daemon.cjs');

function makeTempConfigPath(suffix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `pb_test_${suffix}_`));
  return {
    dir,
    configPath: path.join(dir, 'settings.json'),
    historyPath: path.join(dir, 'history.json')
  };
}

test('1. ESC/POS Rasterizer encodes BGRA pixels into GS v 0 + cut + drawer pulse', () => {
  const width = 16;
  const height = 10;
  const bgra = Buffer.alloc(width * height * 4, 255); // White canvas

  // Paint a dark black stripe on row 2
  for (let x = 0; x < 8; x++) {
    const idx = (2 * width + x) * 4;
    bgra[idx] = 0;
    bgra[idx + 1] = 0;
    bgra[idx + 2] = 0;
    bgra[idx + 3] = 255;
  }

  const out = encodeBgraToEscPosRaster(bgra, width, height, {
    targetWidthPx: 16,
    autoCut: true,
    openDrawer: true,
    feedLinesAfter: 3
  });

  // Starts with ESC @ (0x1b 0x40) followed by drawer kick ESC p (0x1b 0x70)
  assert.equal(out[0], 0x1b);
  assert.equal(out[1], 0x40);
  assert.equal(out[2], 0x1b);
  assert.equal(out[3], 0x70);

  // Contains GS v 0 raster command (0x1d 0x76 0x30 0x00)
  const gsvIdx = out.indexOf(Buffer.from([0x1d, 0x76, 0x30, 0x00]));
  assert.ok(gsvIdx > 0, 'Expected GS v 0 raster command');

  // Ends with cut command GS V 66 0 (0x1d 0x56 0x42 0x00)
  assert.deepEqual(out.subarray(out.length - 4), Buffer.from([0x1d, 0x56, 0x42, 0x00]));
});

test('2. Receipt HTML renderer builds RTL order, inquiry & test receipts safely', () => {
  const html = buildThermalReceiptHtml({
    jobType: 'order_receipt',
    paperWidth: '80mm',
    dualCopy: true,
    payload: {
      pharmacyName: 'صيدليات مداواة',
      branchName: 'قناة السويس',
      order: {
        orderNumber: 'ORD-7712',
        customerName: 'أحمد <script>alert(1)</script>',
        customerPhone: '01001234567',
        depositAmount: 50,
        items: [
          { medicationName: 'Panadol Extra', quantity: 2, unitType: 'box', price: 65 }
        ]
      }
    }
  });

  assert.ok(html.includes('dir="rtl"'));
  assert.ok(html.includes('#ORD-7712'));
  assert.ok(html.includes('Panadol Extra'));
  assert.ok(html.includes('نسخة العميل'));
  assert.ok(html.includes('نسخة الصيدلية'));
  assert.ok(!html.includes('<script>alert(1)</script>'), 'XSS script tag must be escaped');

  const html58 = buildThermalReceiptHtml({
    jobType: 'test_print',
    paperWidth: '58mm',
    payload: { branchName: 'فرع النخبة', printMode: 'raw_escpos', paperWidth: '58mm' }
  });
  assert.ok(html58.includes('size: 58mm auto'));
  assert.ok(html58.includes('Raw ESC/POS Raster'));
});

test('3. BridgeDaemon LAN HTTP (/health, /pair, /print), Idempotency & UDP Discovery', async () => {
  const tmp = makeTempConfigPath('lan');
  const printedCalls = [];
  const daemon = new BridgeDaemon(tmp.configPath, {
    historyPath: tmp.historyPath,
    printExecutor: async (html, settings, meta) => {
      printedCalls.push({ html, mode: settings.printMode, printerName: settings.printerName, docName: meta.docName });
      return { success: true, mode: settings.printMode, printerName: settings.printerName || 'XP-80C' };
    },
    printersProvider: async () => [
      { name: 'XP-80C', isDefault: true },
      { name: 'Epson-Cashier-2', isDefault: false }
    ]
  });

  daemon.updateSettings({
    port: 19191,
    discoveryPort: 19192,
    cloudRelayEnabled: false,
    branchId: 'br_1',
    branchName: 'فرع التحرير'
  });

  await daemon.start();

  try {
    // 1. /health
    const healthRes = await fetch('http://127.0.0.1:19191/health');
    assert.equal(healthRes.status, 200);
    const healthJson = await healthRes.json();
    assert.equal(healthJson.type, 'pharma_print_bridge');
    assert.equal(healthJson.secret, undefined);

    // 2. /pair wrong PIN -> 403
    const badPair = await fetch('http://127.0.0.1:19191/pair', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin: '000000' })
    });
    assert.equal(badPair.status, 403);

    // 3. /pair valid PIN -> 200 + secret
    const goodPair = await fetch('http://127.0.0.1:19191/pair', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin: daemon.settings.pairingPin, deviceName: 'Pixel 8' })
    });
    assert.equal(goodPair.status, 200);
    const pairJson = await goodPair.json();
    assert.equal(pairJson.pairing.secret, daemon.settings.bridgeSecret);

    // 4. /print unauthorized -> 401
    const unauthPrint = await fetch('http://127.0.0.1:19191/print', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Bridge-Token': 'wrong' },
      body: JSON.stringify({ jobId: 'j1', payload: { order: { orderNumber: '100' } } })
    });
    assert.equal(unauthPrint.status, 401);

    // 5. /print valid + idempotency
    const printBody = JSON.stringify({
      jobId: 'job_unique_101',
      jobType: 'order_receipt',
      payload: {
        order: {
          orderNumber: '101',
          customerName: 'عميل تجريبي',
          items: [{ medicationName: 'Augmentin 1g', quantity: 1, price: 95 }]
        }
      }
    });
    const p1 = await fetch('http://127.0.0.1:19191/print', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Bridge-Token': daemon.settings.bridgeSecret
      },
      body: printBody
    });
    assert.equal(p1.status, 200);
    const p1Json = await p1.json();
    assert.equal(p1Json.success, true);
    assert.equal(p1Json.mode, 'windows_silent');
    assert.equal(printedCalls.length, 1);

    // Duplicate jobId must not print twice
    const p2 = await fetch('http://127.0.0.1:19191/print', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Bridge-Token': daemon.settings.bridgeSecret
      },
      body: printBody
    });
    const p2Json = await p2.json();
    assert.equal(p2Json.deduplicated, true);
    assert.equal(printedCalls.length, 1);

    // 6. Switch mode to raw_escpos and print another job
    daemon.updateSettings({ printMode: 'raw_escpos' });
    const p3 = await fetch('http://127.0.0.1:19191/print', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Bridge-Token': daemon.settings.bridgeSecret
      },
      body: JSON.stringify({
        jobId: 'job_unique_102',
        jobType: 'order_receipt',
        payload: { order: { orderNumber: '102', items: [] } }
      })
    });
    const p3Json = await p3.json();
    assert.equal(p3Json.mode, 'raw_escpos');
    assert.equal(printedCalls.length, 2);

    // 6b. /printers + per-job targetPrinterName override
    const printersRes = await fetch('http://127.0.0.1:19191/printers', {
      headers: { 'X-Bridge-Token': daemon.settings.bridgeSecret }
    });
    assert.equal(printersRes.status, 200);
    const printersJson = await printersRes.json();
    assert.equal(printersJson.printers.length, 2);

    const p4 = await fetch('http://127.0.0.1:19191/print', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Bridge-Token': daemon.settings.bridgeSecret
      },
      body: JSON.stringify({
        jobId: 'job_unique_103',
        jobType: 'order_receipt',
        targetPrinterName: 'Epson-Cashier-2',
        payload: { order: { orderNumber: '103', items: [] } }
      })
    });
    const p4Json = await p4.json();
    assert.equal(p4Json.printerName, 'Epson-Cashier-2');
    assert.equal(printedCalls[2].printerName, 'Epson-Cashier-2');

    // 7. UDP Discovery
    const discovered = await new Promise((resolve, reject) => {
      const cli = dgram.createSocket('udp4');
      let timer;
      cli.on('message', (msg) => {
        clearTimeout(timer);
        try { cli.close(); } catch {}
        resolve(JSON.parse(msg.toString('utf8')));
      });
      timer = setTimeout(() => {
        try { cli.close(); } catch {}
        reject(new Error('UDP Discovery timeout'));
      }, 2500);
      cli.bind(0, () => {
        const probe = Buffer.from('PHARMA_PRINT_DISCOVER');
        cli.send(probe, 0, probe.length, 19192, '127.0.0.1', (err) => {
          if (err) {
            clearTimeout(timer);
            try { cli.close(); } catch {}
            reject(err);
          }
        });
      });
    });
    assert.equal(discovered.type, 'PHARMA_PRINT_BRIDGE');
    assert.equal(discovered.branchId, 'br_1');
    assert.equal(discovered.port, 19191);
    assert.equal(discovered.secret, undefined);
  } finally {
    await daemon.stop();
    fs.rmSync(tmp.dir, { recursive: true, force: true });
  }
});

test('4. Cloud Relay End-to-End: Mobile POST /jobs -> SSE Push -> Bridge Prints -> Ack & Socket Emit', async () => {
  // In-memory PostgreSQL simulation for outstock_print_bridges & outstock_print_jobs
  const bridges = new Map();
  const jobs = new Map();

  const mockDb = {
    async query(sql, params = []) {
      const s = sql.replace(/\s+/g, ' ').trim();
      if (s.startsWith('CREATE TABLE') || s.startsWith('CREATE INDEX') || s.startsWith('ALTER TABLE')) {
        return { rows: [] };
      }
      if (s.startsWith('SELECT bridge_id, bridge_secret_hash')) {
        const b = bridges.get(params[0]);
        return { rows: b ? [b] : [] };
      }
      if (s.startsWith('SELECT * FROM public.outstock_print_bridges WHERE bridge_id = $1')) {
        const b = bridges.get(params[0]);
        return { rows: b ? [b] : [] };
      }
      if (s.startsWith('INSERT INTO public.outstock_print_bridges')) {
        const row = {
          bridge_id: params[0],
          company_id: params[1],
          branch_id: params[2],
          branch_name: params[3],
          device_name: params[4],
          local_ip: params[5],
          local_port: params[6],
          printer_name: params[7],
          print_mode: params[8],
          paper_width: params[9],
          available_printers: JSON.parse(params[10] || '[]'),
          bridge_secret_hash: params[11],
          app_version: params[12],
          status: 'online',
          last_seen_at: new Date()
        };
        bridges.set(row.bridge_id, row);
        return { rows: [row] };
      }
      if (s.startsWith('UPDATE public.outstock_print_bridges SET branch_id')) {
        const b = bridges.get(params[0]);
        if (b) {
          b.branch_id = params[1];
          b.branch_name = params[2];
          b.device_name = params[3];
          b.local_ip = params[4];
          b.local_port = params[5];
          b.printer_name = params[6];
          b.print_mode = params[7];
          b.paper_width = params[8];
          b.app_version = params[9];
          b.available_printers = JSON.parse(params[10] || '[]');
          b.last_seen_at = new Date();
        }
        return { rows: b ? [b] : [] };
      }
      if (s.startsWith('UPDATE public.outstock_print_bridges SET status')) {
        const b = bridges.get(params[0]);
        if (b) b.last_seen_at = new Date();
        return { rows: [] };
      }
      if (s.startsWith('UPDATE public.outstock_print_bridges SET last_seen_at')) {
        return { rows: [] };
      }
      if (s.startsWith('INSERT INTO public.outstock_print_jobs')) {
        if (jobs.has(params[0])) return { rows: [] };
        const row = {
          id: params[0],
          company_id: params[1],
          branch_id: params[2],
          target_bridge_id: params[3],
          job_type: params[4],
          payload: JSON.parse(params[5]),
          status: 'pending',
          requested_by_id: params[6],
          requested_by_code: params[7],
          requested_by_name: params[8],
          created_at: new Date(),
          dispatched_at: null,
          completed_at: null
        };
        jobs.set(row.id, row);
        return { rows: [row] };
      }
      if (s.startsWith('SELECT bridge_id, device_name, printer_name, last_seen_at FROM public.outstock_print_bridges')) {
        const rows = Array.from(bridges.values()).filter(
          (b) => b.company_id === params[0] && b.branch_id === params[1]
        );
        return { rows };
      }
      if (s.startsWith('SELECT * FROM public.outstock_print_jobs WHERE company_id')) {
        const rows = Array.from(jobs.values()).filter(
          (j) => j.company_id === params[0] && j.branch_id === params[1] && (j.status === 'pending' || j.status === 'dispatched')
        );
        return { rows };
      }
      if (s.startsWith("UPDATE public.outstock_print_jobs SET status = 'dispatched'")) {
        if (s.includes('RETURNING')) {
          const rows = Array.from(jobs.values()).filter(
            (j) => j.company_id === params[0] && j.branch_id === params[1] && j.status === 'pending'
          );
          rows.forEach((j) => { j.status = 'dispatched'; j.dispatched_at = new Date(); });
          return { rows };
        }
        const j = jobs.get(params[0]);
        if (j && j.status === 'pending') {
          j.status = 'dispatched';
          j.dispatched_at = new Date();
        }
        return { rows: [] };
      }
      if (s.startsWith('UPDATE public.outstock_print_jobs SET status = $1')) {
        const j = jobs.get(params[5]);
        if (!j) return { rows: [] };
        j.status = params[0];
        j.printed_by_bridge_id = params[1];
        j.printer_name = params[2];
        j.print_mode = params[3];
        j.error_message = params[4];
        j.completed_at = new Date();
        return { rows: [j] };
      }
      if (s.startsWith('SELECT id, branch_id, job_type, status')) {
        const j = jobs.get(params[0]);
        return { rows: j ? [j] : [] };
      }
      if (s.startsWith('SELECT bridge_id, branch_id, branch_name')) {
        const rows = Array.from(bridges.values()).filter((b) => b.company_id === params[0]);
        return { rows };
      }
      return { rows: [] };
    }
  };

  const emittedEvents = [];
  const mockIo = {
    to(room) {
      return {
        emit(eventName, data) {
          emittedEvents.push({ room, eventName, data });
        }
      };
    }
  };

  const app = express();
  app.use(express.json());
  await initPrintBridgeTables(mockDb);
  registerPrintBridgeRoutes(app, mockDb, mockIo, {
    getAuthFromReq: (req) => {
      if (req.headers.authorization === 'Bearer mobile-jwt') {
        return { id: 'emp_1', code: '101', name: 'د. سارة', company_id: 'comp_A', branchId: 'branch_nasr' };
      }
      return null;
    }
  });

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const tmp = makeTempConfigPath('cloud');
  const cloudPrinted = [];
  const daemon = new BridgeDaemon(tmp.configPath, {
    historyPath: tmp.historyPath,
    printExecutor: async (html, settings, meta) => {
      cloudPrinted.push({ html, printerName: settings.printerName, docName: meta.docName });
      return { success: true, mode: settings.printMode, printerName: settings.printerName || 'Epson TM-T20' };
    }
  });

  daemon.updateSettings({
    port: 19291,
    discoveryPort: 19292,
    companyId: 'comp_A',
    branchId: 'branch_nasr',
    branchName: 'مدينة نصر',
    serverUrl: baseUrl,
    cloudRelayEnabled: true
  });

  await daemon.start();

  try {
    // Wait briefly for SSE stream connection
    await new Promise((resolve) => {
      const check = setInterval(() => {
        if (daemon.state.cloudRelay.connected) {
          clearInterval(check);
          resolve();
        }
      }, 50);
      setTimeout(() => { clearInterval(check); resolve(); }, 3000);
    });
    assert.equal(daemon.state.cloudRelay.connected, true);

    // Mobile submits job via Cloud Relay
    const submitRes = await fetch(`${baseUrl}/api/print-bridge/jobs`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer mobile-jwt'
      },
      body: JSON.stringify({
        jobId: 'cloud_job_999',
        branchId: 'branch_nasr',
        targetPrinterName: 'XP-80C-Secondary',
        jobType: 'order_receipt',
        payload: {
          order: {
            orderNumber: 'ORD-CLOUD-999',
            customerName: 'عميل 4G',
            items: [{ medicationName: 'Cataflam 50', quantity: 1, price: 42 }]
          }
        }
      })
    });
    assert.equal(submitRes.status, 200);
    const submitJson = await submitRes.json();
    assert.equal(submitJson.success, true);
    assert.equal(submitJson.bridgeOnline, true);

    // Wait for bridge to receive SSE job, print it, and ACK back to server
    await new Promise((resolve) => {
      const check = setInterval(() => {
        const j = jobs.get('cloud_job_999');
        if (j && j.status === 'printed') {
          clearInterval(check);
          resolve();
        }
      }, 40);
      setTimeout(() => { clearInterval(check); resolve(); }, 4000);
    });

    assert.equal(cloudPrinted.length, 1);
    assert.ok(cloudPrinted[0].html.includes('#ORD-CLOUD-999'));

    const jobStatusRes = await fetch(`${baseUrl}/api/print-bridge/jobs/cloud_job_999`, {
      headers: { Authorization: 'Bearer mobile-jwt' }
    });
    const jobStatusJson = await jobStatusRes.json();
    assert.equal(jobStatusJson.job.status, 'printed');
    assert.equal(jobStatusJson.job.printer_name, 'XP-80C-Secondary');
    assert.equal(cloudPrinted[0].printerName, 'XP-80C-Secondary');

    const ackEmit = emittedEvents.find(
      (e) => e.eventName === 'print_bridge:job_status' && e.data?.jobId === 'cloud_job_999' && e.data?.status === 'printed'
    );
    assert.ok(ackEmit, 'Expected Socket.IO print_bridge:job_status emit to branch room');
  } finally {
    await daemon.stop();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmp.dir, { recursive: true, force: true });
  }
});

test('5. Internal OTA Auto-Updater downloads, verifies SHA-256, preserves settings, and rejects tampered bundles', async () => {
  const crypto = await import('node:crypto');
  const tmp = makeTempConfigPath('ota');
  const appRoot = path.join(tmp.dir, 'app_root');
  fs.mkdirSync(path.join(appRoot, 'ui'), { recursive: true });
  fs.writeFileSync(path.join(appRoot, 'ui', 'index.html'), '<h1>old</h1>', 'utf8');
  fs.writeFileSync(path.join(appRoot, 'print-bridge-settings.json'), '{"keep":true}', 'utf8');

  const newUiBuf = Buffer.from('<h1>v2.0.0 updated</h1>', 'utf8');
  const newUiSha = crypto.createHash('sha256').update(newUiBuf).digest('hex');
  const pkgBuf = Buffer.from(JSON.stringify({ name: 'pharma-print-bridge', version: '2.0.0' }), 'utf8');
  const pkgSha = crypto.createHash('sha256').update(pkgBuf).digest('hex');

  const files = {
    'package.json': { sha256: pkgSha, contentBase64: pkgBuf.toString('base64') },
    'ui/index.html': { sha256: newUiSha, contentBase64: newUiBuf.toString('base64') },
    'print-bridge-settings.json': { sha256: 'ignored', contentBase64: Buffer.from('{"keep":false}').toString('base64') }
  };
  const hashParts = ['package.json:' + pkgSha, 'ui/index.html:' + newUiSha].sort();
  const bundleHash = crypto.createHash('sha256').update(hashParts.join('\n'), 'utf8').digest('hex');

  const app = express();
  app.get('/downloads/print-bridge-version.json', (_req, res) => {
    res.json({ version: '2.0.0', bundleHash, bundleUrl: '/downloads/print-bridge-app-bundle.json' });
  });
  app.get('/downloads/print-bridge-app-bundle.json', (_req, res) => {
    res.json({ version: '2.0.0', bundleHash, files });
  });

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const daemon = new BridgeDaemon(tmp.configPath, {
    historyPath: tmp.historyPath,
    appRootDir: appRoot,
    appVersion: '1.0.1'
  });
  daemon.settings.serverUrl = baseUrl;

  let readyEvent = null;
  daemon.on('update-ready', (d) => { readyEvent = d; });

  try {
    const res = await daemon.checkForUpdates(true);
    assert.equal(res.ok, true);
    assert.equal(res.version, '2.0.0');
    assert.equal(readyEvent?.version, '2.0.0');
    assert.equal(fs.readFileSync(path.join(appRoot, 'ui', 'index.html'), 'utf8'), '<h1>v2.0.0 updated</h1>');
    assert.equal(fs.readFileSync(path.join(appRoot, 'print-bridge-settings.json'), 'utf8'), '{"keep":true}');

    // Tampered SHA must be rejected
    const badRes = daemon.applyOtaBundle({
      version: '2.0.1',
      files: {
        'ui/index.html': { sha256: 'deadbeef', contentBase64: newUiBuf.toString('base64') }
      }
    });
    assert.equal(badRes.ok, false);
  } finally {
    await daemon.stop();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmp.dir, { recursive: true, force: true });
  }
});

test('6. Printer classification skips AnyDesk virtual printer & Ahmed2806 password check works', async () => {
  assert.equal(BridgeDaemon.verifyAdminPassword('Ahmed2806'), true);
  assert.equal(BridgeDaemon.verifyAdminPassword('ahmed2806'), false);
  assert.equal(BridgeDaemon.verifyAdminPassword('wrong'), false);
  assert.equal(BridgeDaemon.verifyAdminPassword(''), false);

  const virtualP = classifyPrinter({ name: 'AnyDesk Printer', portName: 'AD_Port', driverName: 'AnyDesk v4 Printer Driver' });
  const physicalP = classifyPrinter({ name: 'Xprinter XP-80C', portName: 'USB001', driverName: 'XP-80C' });
  assert.equal(virtualP.isVirtual, true);
  assert.equal(physicalP.isVirtual, false);
  assert.equal(physicalP.isThermal, true);
  assert.ok(physicalP.priorityScore > virtualP.priorityScore);

  const tmp = makeTempConfigPath('phys');
  const daemon = new BridgeDaemon(tmp.configPath, {
    historyPath: tmp.historyPath,
    printersProvider: async () => [virtualP, physicalP].sort((a, b) => b.priorityScore - a.priorityScore)
  });
  // Simulate previously saved AnyDesk Printer
  daemon.settings.printerName = 'AnyDesk Printer';
  await daemon.refreshPrinters();
  assert.equal(daemon.settings.printerName, 'Xprinter XP-80C');
  assert.equal(daemon.state.printer.hasPhysicalPrinter, true);
  fs.rmSync(tmp.dir, { recursive: true, force: true });
});
