/**
 * server/pdf-worker.js
 * ══════════════════════════════════════════════════════════════════════════════
 * محرك توليد ملفات PDF فائق السرعة (Warm Headless Chromium CDP Pool)
 * - يدير متصفح Chromium واحد دائم التشغيل مع Pool من تبويبات العرض (Default: 3)
 * - يستخدم بروتوكول CDP مباشرة عبر RFC6455 WebSocket بدون أي حزم خارجية
 * - عزل كامل لملف التعريف (--user-data-dir) لمنع أخطاء SingletonLock نهائياً
 * - يدعم التوليد الفردي (/render-pdf) والتوليد المتوازي للدفعات (/render-batch)
 * - يعيد التدوير التلقائي للتبويبات والمتصفح لمنع تسرب الذاكرة
 * ══════════════════════════════════════════════════════════════════════════════
 */

import http from 'http';
import net from 'net';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { spawn, execFile } from 'child_process';
import { EventEmitter } from 'events';

export function findChromiumBinary() {
  const candidates = [
    process.env.CHROME_BIN,
    process.env.PUPPETEER_EXECUTABLE_PATH,
    '/usr/bin/chromium-browser',
    '/usr/bin/chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    path.join(process.env.LOCALAPPDATA || '', 'Microsoft\\Edge\\Application\\msedge.exe'),
    path.join(process.env.LOCALAPPDATA || '', 'Google\\Chrome\\Application\\chrome.exe')
  ].filter(Boolean);

  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

export function sanitizeHtmlForPdf(htmlContent, { stripExternalFonts = true } = {}) {
  let sanitized = String(htmlContent || '')
    .replace(/file:\/\//gi, 'blocked://')
    .replace(/ftp:\/\//gi, 'blocked://')
    .replace(/<iframe\b[^>]*>[\s\S]*?<\/iframe>/gi, '')
    .replace(/<link\s+rel=["']import["'][^>]*>/gi, '');

  if (stripExternalFonts) {
    // في بيئة الخادم تتوافر خطوط Cairo و Noto محلياً؛ إزالة روابط Google Fonts يمنع أي انتظار شبكي
    sanitized = sanitized
      .replace(/<link[^>]*href=["']https?:\/\/fonts\.(googleapis|gstatic)\.com[^"']*["'][^>]*>/gi, '');
  }
  return sanitized;
}

// ── عميل WebSocket خفيف متوافق مع RFC6455 للاتصال الداخلي بـ CDP (127.0.0.1) ─────
class MinimalLoopbackWebSocket extends EventEmitter {
  constructor(wsUrl) {
    super();
    this.wsUrl = wsUrl;
    this.socket = null;
    this.buffer = Buffer.alloc(0);
    this.connected = false;
    this.closed = false;
  }

  connect(timeoutMs = 8000) {
    return new Promise((resolve, reject) => {
      const u = new URL(this.wsUrl);
      const port = Number(u.port) || 80;
      const host = u.hostname || '127.0.0.1';
      const reqPath = `${u.pathname}${u.search || ''}`;
      const secKey = crypto.randomBytes(16).toString('base64');

      const timer = setTimeout(() => {
        if (!this.connected) {
          this.close();
          reject(new Error('CDP WebSocket handshake timeout'));
        }
      }, timeoutMs);

      const sock = net.connect({ host, port }, () => {
        const headers = [
          `GET ${reqPath} HTTP/1.1`,
          `Host: ${host}:${port}`,
          'Upgrade: websocket',
          'Connection: Upgrade',
          `Sec-WebSocket-Key: ${secKey}`,
          'Sec-WebSocket-Version: 13',
          '\r\n'
        ].join('\r\n');
        sock.write(headers);
      });
      this.socket = sock;

      let handshakeDone = false;

      sock.on('data', (chunk) => {
        this.buffer = Buffer.concat([this.buffer, chunk]);
        if (!handshakeDone) {
          const idx = this.buffer.indexOf('\r\n\r\n');
          if (idx === -1) return;
          const headerText = this.buffer.slice(0, idx).toString('utf8');
          this.buffer = this.buffer.slice(idx + 4);
          if (!headerText.startsWith('HTTP/1.1 101')) {
            clearTimeout(timer);
            this.close();
            return reject(new Error(`CDP WebSocket upgrade failed: ${headerText.split('\r\n')[0]}`));
          }
          handshakeDone = true;
          this.connected = true;
          clearTimeout(timer);
          resolve();
        }
        this._drainFrames();
      });

      sock.on('error', (err) => {
        clearTimeout(timer);
        if (!this.connected) reject(err);
        this.emit('error', err);
      });

      sock.on('close', () => {
        clearTimeout(timer);
        const wasConnected = this.connected;
        this.connected = false;
        this.closed = true;
        if (wasConnected) this.emit('close');
      });
    });
  }

  _drainFrames() {
    while (this.buffer.length >= 2) {
      const b0 = this.buffer[0];
      const b1 = this.buffer[1];
      const opcode = b0 & 0x0f;
      const isMasked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (this.buffer.length < 4) return;
        payloadLen = this.buffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (this.buffer.length < 10) return;
        const bigLen = this.buffer.readBigUInt64BE(2);
        payloadLen = Number(bigLen);
        offset = 10;
      }

      const maskLen = isMasked ? 4 : 0;
      if (this.buffer.length < offset + maskLen + payloadLen) return;

      let payload = this.buffer.slice(offset + maskLen, offset + maskLen + payloadLen);
      if (isMasked) {
        const mask = this.buffer.slice(offset, offset + 4);
        const unmasked = Buffer.allocUnsafe(payloadLen);
        for (let i = 0; i < payloadLen; i++) {
          unmasked[i] = payload[i] ^ mask[i % 4];
        }
        payload = unmasked;
      }

      this.buffer = this.buffer.slice(offset + maskLen + payloadLen);

      if (opcode === 0x8) {
        this.close();
        return;
      }
      if (opcode === 0x9) {
        // Ping -> Pong
        this._sendRawFrame(0x0a, payload);
        continue;
      }
      if (opcode === 0x1 || opcode === 0x0) {
        // Note: CDP sends complete single-frame text JSON messages in almost all cases;
        // if FIN=0 fragmentation ever occurs, accumulate fragments cleanly.
        const fin = (b0 & 0x80) !== 0;
        if (!fin) {
          this._fragments = this._fragments || [];
          this._fragments.push(payload);
          continue;
        }
        if (this._fragments && this._fragments.length > 0) {
          this._fragments.push(payload);
          const full = Buffer.concat(this._fragments);
          this._fragments = [];
          this.emit('message', full.toString('utf8'));
        } else {
          this.emit('message', payload.toString('utf8'));
        }
      }
    }
  }

  _sendRawFrame(opcode, payloadBuf) {
    if (!this.socket || this.closed) return;
    const len = payloadBuf.length;
    const mask = crypto.randomBytes(4);
    let header;
    if (len < 126) {
      header = Buffer.allocUnsafe(6);
      header[0] = 0x80 | opcode;
      header[1] = 0x80 | len;
      mask.copy(header, 2);
    } else if (len < 65536) {
      header = Buffer.allocUnsafe(8);
      header[0] = 0x80 | opcode;
      header[1] = 0x80 | 126;
      header.writeUInt16BE(len, 2);
      mask.copy(header, 4);
    } else {
      header = Buffer.allocUnsafe(14);
      header[0] = 0x80 | opcode;
      header[1] = 0x80 | 127;
      header.writeBigUInt64BE(BigInt(len), 2);
      mask.copy(header, 10);
    }

    const masked = Buffer.allocUnsafe(len);
    for (let i = 0; i < len; i++) {
      masked[i] = payloadBuf[i] ^ mask[i % 4];
    }
    this.socket.write(Buffer.concat([header, masked]));
  }

  sendText(text) {
    this._sendRawFrame(0x1, Buffer.from(String(text), 'utf8'));
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.connected = false;
    try { this.socket?.end(); } catch { }
    try { this.socket?.destroy(); } catch { }
  }
}

// ── مجمع متصفح Chromium الدافئ (Warm Chromium CDP Pool) ────────────────────────
export class WarmChromiumPdfPool {
  constructor({
    concurrency = Number(process.env.PDF_POOL_SIZE || 3),
    maxRendersPerTab = 180,
    maxRendersPerBrowser = 900,
    renderTimeoutMs = 20000
  } = {}) {
    this.concurrency = Math.max(1, Math.min(6, concurrency));
    this.maxRendersPerTab = maxRendersPerTab;
    this.maxRendersPerBrowser = maxRendersPerBrowser;
    this.renderTimeoutMs = renderTimeoutMs;

    this.binary = findChromiumBinary();
    this.proc = null;
    this.profileDir = null;
    this.ws = null;
    this.nextMsgId = 1;
    this.pendingCmds = new Map();
    this.bootPromise = null;

    this.tabs = []; // { targetId, sessionId, frameId, busy, uses }
    this.waitQueue = [];
    this.browserUses = 0;
    this.isRecyclingBrowser = false;

    this.stats = {
      totalRendered: 0,
      totalErrors: 0,
      lastRenderMs: 0,
      avgRenderMs: 0,
      browserBootCount: 0,
      cdpActive: false
    };
  }

  _cdpSend(method, params = {}, sessionId = null, timeoutMs = 15000) {
    if (!this.ws || !this.ws.connected) {
      return Promise.reject(new Error('CDP WebSocket is not connected'));
    }
    const id = this.nextMsgId++;
    const msg = { id, method, params };
    if (sessionId) msg.sessionId = sessionId;

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingCmds.delete(id);
        reject(new Error(`CDP timeout on ${method}`));
      }, timeoutMs);
      this.pendingCmds.set(id, { resolve, reject, timer });
      try {
        this.ws.sendText(JSON.stringify(msg));
      } catch (err) {
        clearTimeout(timer);
        this.pendingCmds.delete(id);
        reject(err);
      }
    });
  }

  _cleanupProcess() {
    this.stats.cdpActive = false;
    for (const [id, p] of this.pendingCmds.entries()) {
      clearTimeout(p.timer);
      p.reject(new Error('Browser process recycled'));
      this.pendingCmds.delete(id);
    }
    try { this.ws?.close(); } catch { }
    this.ws = null;
    this.tabs = [];

    if (this.proc) {
      try { this.proc.kill('SIGKILL'); } catch { }
      this.proc = null;
    }
    if (this.profileDir) {
      try { fs.rmSync(this.profileDir, { recursive: true, force: true }); } catch { }
      this.profileDir = null;
    }
  }

  async ensureReady() {
    if (this.ws && this.ws.connected && this.tabs.length > 0 && !this.isRecyclingBrowser) {
      return;
    }
    if (this.bootPromise) {
      return this.bootPromise;
    }
    this.bootPromise = this._bootBrowserAndPool().finally(() => {
      this.bootPromise = null;
    });
    return this.bootPromise;
  }

  async _bootBrowserAndPool() {
    if (!this.binary) {
      throw new Error('لم يتم العثور على متصفح Chromium لتوليد PDF.');
    }
    this._cleanupProcess();

    const tmpProfile = path.join(os.tmpdir(), `pdf_pool_chr_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`);
    fs.mkdirSync(tmpProfile, { recursive: true });
    this.profileDir = tmpProfile;

    const args = [
      '--headless=new',
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--disable-gpu',
      '--disable-software-rasterizer',
      '--disable-extensions',
      '--disable-background-networking',
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
      '--disable-backgrounding-occluded-windows',
      '--disable-default-apps',
      '--disable-sync',
      '--metrics-recording-only',
      '--no-first-run',
      '--mute-audio',
      '--remote-debugging-address=127.0.0.1',
      '--remote-debugging-port=0',
      `--user-data-dir=${tmpProfile}`,
      'about:blank'
    ];

    const wsEndpoint = await new Promise((resolve, reject) => {
      const proc = spawn(this.binary, args, { stdio: ['ignore', 'ignore', 'pipe'] });
      this.proc = proc;
      let stderrAcc = '';
      let settled = false;

      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(new Error(`Chromium boot timeout: ${stderrAcc.slice(-300)}`));
        }
      }, 12000);

      proc.stderr.on('data', (chunk) => {
        stderrAcc += chunk.toString('utf8');
        const m = stderrAcc.match(/DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[^\s\r\n]+)/i);
        if (m && !settled) {
          settled = true;
          clearTimeout(timer);
          resolve(m[1]);
        }
      });

      proc.on('exit', (code) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new Error(`Chromium exited prematurely (${code}): ${stderrAcc.slice(-300)}`));
        } else {
          this.stats.cdpActive = false;
        }
      });

      proc.on('error', (err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(err);
        }
      });
    });

    const ws = new MinimalLoopbackWebSocket(wsEndpoint);
    await ws.connect(8000);
    this.ws = ws;

    ws.on('message', (rawText) => {
      try {
        const msg = JSON.parse(rawText);
        if (msg.id && this.pendingCmds.has(msg.id)) {
          const pending = this.pendingCmds.get(msg.id);
          this.pendingCmds.delete(msg.id);
          clearTimeout(pending.timer);
          if (msg.error) {
            pending.reject(new Error(msg.error.message || 'CDP command error'));
          } else {
            pending.resolve(msg.result || {});
          }
        }
      } catch { }
    });

    ws.on('close', () => {
      this.stats.cdpActive = false;
    });

    // إنشاء التبويبات المعاد استخدامها في الـ Pool
    const createdTabs = [];
    for (let i = 0; i < this.concurrency; i++) {
      const tab = await this._createTab();
      createdTabs.push(tab);
    }
    this.tabs = createdTabs;
    this.browserUses = 0;
    this.stats.browserBootCount++;
    this.stats.cdpActive = true;
    console.log(`⚡ [Warm PDF Pool] Chromium ready (${this.tabs.length} warm tabs, boot #${this.stats.browserBootCount})`);
  }

  async _createTab() {
    const { targetId } = await this._cdpSend('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await this._cdpSend('Target.attachToTarget', { targetId, flatten: true });
    await this._cdpSend('Page.enable', {}, sessionId);
    const tree = await this._cdpSend('Page.getFrameTree', {}, sessionId);
    const frameId = tree?.frameTree?.frame?.id;
    return { targetId, sessionId, frameId, busy: false, uses: 0 };
  }

  async _recycleTab(tab) {
    try {
      await this._cdpSend('Target.closeTarget', { targetId: tab.targetId }, null, 4000).catch(() => { });
      const fresh = await this._createTab();
      tab.targetId = fresh.targetId;
      tab.sessionId = fresh.sessionId;
      tab.frameId = fresh.frameId;
      tab.uses = 0;
    } catch {
      // سيتم إعادة تشغيل المتصفح في الطلب التالي إذا تعذر إنشاء تبويب
      const idx = this.tabs.indexOf(tab);
      if (idx >= 0) this.tabs.splice(idx, 1);
    }
  }

  _acquireTab() {
    const free = this.tabs.find((t) => !t.busy);
    if (free) {
      free.busy = true;
      return Promise.resolve(free);
    }
    return new Promise((resolve) => {
      this.waitQueue.push(resolve);
    });
  }

  _releaseTab(tab) {
    if (this.waitQueue.length > 0 && this.tabs.includes(tab)) {
      const next = this.waitQueue.shift();
      next(tab);
      return;
    }
    tab.busy = false;
  }

  async renderHtmlToPdfBuffer(htmlContent, options = {}) {
    const t0 = Date.now();
    const sanitized = sanitizeHtmlForPdf(htmlContent, {
      stripExternalFonts: options.stripExternalFonts !== false
    });

    try {
      await this.ensureReady();
      const tab = await this._acquireTab();
      try {
        await this._cdpSend('Page.setDocumentContent', {
          frameId: tab.frameId,
          html: sanitized
        }, tab.sessionId, this.renderTimeoutMs);

        // انتظار جاهزية الخطوط المحلية وتثبيت التخطيط بدون requestAnimationFrame (تُعلّق في التبويبات الخلفية)
        await this._cdpSend('Runtime.evaluate', {
          expression: `(async () => {
            try { if (document.fonts && document.fonts.ready) await Promise.race([document.fonts.ready, new Promise(r => setTimeout(r, 300))]); } catch {}
            void document.body?.offsetHeight;
            return true;
          })()`,
          awaitPromise: true,
          returnByValue: true
        }, tab.sessionId, 1500).catch(() => { });

        const pdfRes = await this._cdpSend('Page.printToPDF', {
          printBackground: true,
          preferCSSPageSize: true,
          paperWidth: 8.27,
          paperHeight: 11.69,
          marginTop: 0.16,
          marginBottom: 0.16,
          marginLeft: 0.2,
          marginRight: 0.2,
          transferMode: 'ReturnAsBase64'
        }, tab.sessionId, this.renderTimeoutMs);

        const buffer = Buffer.from(pdfRes.data || '', 'base64');
        if (!buffer || buffer.length < 512) {
          throw new Error('Generated PDF buffer is empty or invalid');
        }

        const elapsed = Date.now() - t0;
        this.stats.totalRendered++;
        this.stats.lastRenderMs = elapsed;
        this.stats.avgRenderMs = this.stats.totalRendered === 1
          ? elapsed
          : Math.round((this.stats.avgRenderMs * 0.85) + (elapsed * 0.15));

        tab.uses++;
        this.browserUses++;

        if (tab.uses >= this.maxRendersPerTab) {
          await this._recycleTab(tab);
        }

        // تدوير وقائي للمتصفح بالكامل إذا تجاوز الحد (فقط عند عدم وجود تبويبات مشغولة)
        if (this.browserUses >= this.maxRendersPerBrowser && !this.tabs.some((t) => t !== tab && t.busy) && this.waitQueue.length === 0) {
          this.isRecyclingBrowser = true;
          setImmediate(async () => {
            try { await this._bootBrowserAndPool(); } catch { } finally { this.isRecyclingBrowser = false; }
          });
        }

        return buffer;
      } catch (tabErr) {
        await this._recycleTab(tab).catch(() => { });
        throw tabErr;
      } finally {
        this._releaseTab(tab);
      }
    } catch (cdpErr) {
      this.stats.totalErrors++;
      console.warn(`[Warm PDF Pool] CDP render warning, falling back to isolated CLI: ${cdpErr.message}`);
      // إعادة تهيئة الـ CDP في الخلفية + استخدام fallback معزول
      this._cleanupProcess();
      return this.renderViaIsolatedCli(sanitized);
    }
  }

  renderViaIsolatedCli(sanitizedHtml) {
    if (!this.binary) {
      return Promise.reject(new Error('لم يتم العثور على متصفح Chromium لتوليد PDF.'));
    }
    const tmpDir = os.tmpdir();
    const id = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const htmlPath = path.join(tmpDir, `payslip_${id}.html`);
    const pdfPath = path.join(tmpDir, `payslip_${id}.pdf`);
    const userDataDir = path.join(tmpDir, `chr_cli_${id}`);

    fs.writeFileSync(htmlPath, sanitizedHtml, 'utf8');
    fs.mkdirSync(userDataDir, { recursive: true });

    const args = [
      '--headless',
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-gpu',
      '--disable-local-file-access',
      '--disable-file-system',
      '--no-first-run',
      '--no-pdf-header-footer',
      `--user-data-dir=${userDataDir}`,
      '--print-to-pdf=' + pdfPath,
      htmlPath
    ];

    return new Promise((resolve, reject) => {
      execFile(this.binary, args, { timeout: 25000, maxBuffer: 25 * 1024 * 1024 }, (err) => {
        try { if (fs.existsSync(htmlPath)) fs.unlinkSync(htmlPath); } catch { }
        try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch { }

        if (err) {
          try { if (fs.existsSync(pdfPath)) fs.unlinkSync(pdfPath); } catch { }
          return reject(err);
        }
        if (!fs.existsSync(pdfPath)) {
          return reject(new Error('PDF output file was not created.'));
        }
        try {
          const buffer = fs.readFileSync(pdfPath);
          fs.unlinkSync(pdfPath);
          if (!buffer || buffer.length < 512) {
            return reject(new Error('Generated PDF buffer is empty or invalid.'));
          }
          resolve(buffer);
        } catch (readErr) {
          reject(readErr);
        }
      });
    });
  }

  async shutdown() {
    this._cleanupProcess();
  }
}

// ── تشغيل خادم HTTP المستقل عندما يُستدعى الملف مباشرة (hr-pdf-worker) ───────────
const isMainModule = process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1]));

if (isMainModule && process.env.PDF_WORKER_DISABLE_SERVER !== 'true') {
  const PORT = Number(process.env.PDF_WORKER_PORT || process.env.PORT || 3200);
  const pool = new WarmChromiumPdfPool({
    concurrency: Number(process.env.PDF_POOL_SIZE || 3)
  });

  // تسخين المتصفح فور الإقلاع حتى يكون أول طلب < 150ms
  pool.ensureReady().catch((err) => {
    console.warn('[Warm PDF Worker] Initial warmup deferred:', err.message);
  });

  const readJsonBody = (req, limitBytes = 40 * 1024 * 1024) => new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (c) => {
      total += c.length;
      if (total > limitBytes) {
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });

  const sendJson = (res, status, obj) => {
    const body = JSON.stringify(obj);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(body)
    });
    res.end(body);
  };

  const server = http.createServer(async (req, res) => {
    const urlPath = (req.url || '/').split('?')[0];

    if (req.method === 'GET' && urlPath === '/health') {
      return sendJson(res, 200, {
        status: 'ok',
        service: 'hr-pdf-worker',
        concurrency: pool.concurrency,
        tabsCount: pool.tabs.length,
        busyTabs: pool.tabs.filter((t) => t.busy).length,
        waitQueue: pool.waitQueue.length,
        stats: pool.stats
      });
    }

    if (req.method === 'POST' && (urlPath === '/render-pdf' || urlPath === '/api/render-pdf')) {
      try {
        const body = await readJsonBody(req);
        if (!body?.html) {
          return sendJson(res, 400, { success: false, error: 'كود HTML مطلوب للتحويل.' });
        }
        const t0 = Date.now();
        const buf = await pool.renderHtmlToPdfBuffer(body.html, {
          stripExternalFonts: body.stripExternalFonts !== false
        });
        return sendJson(res, 200, {
          success: true,
          pdfBase64: buf.toString('base64'),
          size: buf.length,
          renderMs: Date.now() - t0
        });
      } catch (err) {
        return sendJson(res, 500, { success: false, error: err.message });
      }
    }

    if (req.method === 'POST' && (urlPath === '/render-batch' || urlPath === '/api/render-batch')) {
      try {
        const body = await readJsonBody(req, 60 * 1024 * 1024);
        const items = Array.isArray(body?.items) ? body.items : [];
        if (items.length === 0) {
          return sendJson(res, 400, { success: false, error: 'items array required' });
        }
        const t0 = Date.now();
        const results = await Promise.all(items.map(async (it, idx) => {
          const id = it?.id ?? idx;
          if (!it?.html) return { id, success: false, error: 'missing html' };
          const itemT0 = Date.now();
          try {
            const buf = await pool.renderHtmlToPdfBuffer(it.html, {
              stripExternalFonts: it.stripExternalFonts !== false
            });
            return {
              id,
              success: true,
              pdfBase64: buf.toString('base64'),
              size: buf.length,
              renderMs: Date.now() - itemT0
            };
          } catch (e) {
            return { id, success: false, error: e.message };
          }
        }));
        return sendJson(res, 200, {
          success: true,
          totalMs: Date.now() - t0,
          results
        });
      } catch (err) {
        return sendJson(res, 500, { success: false, error: err.message });
      }
    }

    return sendJson(res, 404, { success: false, error: 'Not found' });
  });

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`⚡ [HR PDF Worker] Warm Headless Chromium Pool listening on port ${PORT} (tabs=${pool.concurrency})`);
  });

  const stop = async () => {
    await pool.shutdown();
    server.close(() => process.exit(0));
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
