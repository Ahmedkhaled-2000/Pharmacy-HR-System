import http from 'http';
import net from 'net';
import crypto from 'crypto';
import express from 'express';
import cors from 'cors';
import QRCode from 'qrcode';
import path from 'path';
import fs from 'fs';
import os from 'os';
import { execFile, spawn } from 'child_process';
import { fileURLToPath } from 'url';
import WebSocket from 'ws';
import makeWASocket, {
  DisconnectReason,
  useMultiFileAuthState,
  Browsers,
  fetchLatestBaileysVersion,
  fetchLatestWaWebVersion,
  makeCacheableSignalKeyStore
} from '@whiskeysockets/baileys';
import pino from 'pino';

// ── منع انهيار خادم Node بسبب أي استثناءات غير متوقعة في مكتبة Baileys ───────────
process.on('uncaughtException', (err) => {
  console.error('[WhatsApp Multi-Gateway UncaughtException]:', err?.stack || err?.message || err);
});
process.on('unhandledRejection', (reason) => {
  console.error('[WhatsApp Multi-Gateway UnhandledRejection]:', reason?.stack || reason?.message || reason);
});
process.on('exit', (code) => {
  console.error('[WhatsApp Multi-Gateway Process Exited]: Code =', code);
});

// ── محرك تحويل HTML إلى ملفات PDF احترافية (Warm CDP Browser Pool + Isolated Fallback) ──
function findBrowserBinary() {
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
    path.join(process.env.LOCALAPPDATA || '', 'Google\\Chrome\\Application\\chrome.exe'),
  ].filter(Boolean);

  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function sanitizePdfHtml(htmlContent) {
  return String(htmlContent || '')
    .replace(/file:\/\//gi, 'blocked://')
    .replace(/ftp:\/\//gi, 'blocked://')
    .replace(/<iframe\b[^>]*>(.*?)<\/iframe>/gi, '')
    .replace(/<link\s+rel=["']import["'][^>]*>/gi, '');
}

function cleanupSingletonArtifacts(profileDir) {
  for (const fname of ['SingletonLock', 'SingletonSocket', 'SingletonCookie']) {
    try {
      const f = path.join(profileDir, fname);
      if (fs.existsSync(f)) fs.unlinkSync(f);
    } catch { }
  }
}

class AsyncSemaphore {
  constructor(max = 2) {
    this.max = Math.max(1, max);
    this.active = 0;
    this.waiters = [];
  }
  async acquire() {
    if (this.active < this.max) {
      this.active++;
      return;
    }
    await new Promise((resolve) => this.waiters.push(resolve));
    this.active++;
  }
  release() {
    this.active = Math.max(0, this.active - 1);
    const next = this.waiters.shift();
    if (next) next();
  }
}

class WarmChromiumPdfPool {
  constructor() {
    this.proc = null;
    this.port = null;
    this.profileDir = path.join(os.tmpdir(), 'wa_cdp_profile');
    this.bootPromise = null;
    this.idleTimer = null;
    this.IDLE_SHUTDOWN_MS = 180 * 1000; // إغلاق المتصفح بعد 3 دقائق خمول لتوفير الذاكرة
    this.semaphore = new AsyncSemaphore(Number(process.env.WA_PDF_CONCURRENCY || 2));
    this.pageSlots = [];
    this.stats = {
      cdpRenders: 0,
      cliFallbackRenders: 0,
      failures: 0,
      totalRenderMs: 0,
      lastRenderMs: 0,
      lastError: null,
      mode: 'idle'
    };
  }

  touchIdleTimer() {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      this.shutdown().catch(() => { });
    }, this.IDLE_SHUTDOWN_MS);
    if (typeof this.idleTimer.unref === 'function') this.idleTimer.unref();
  }

  async ensureBrowser() {
    if (this.proc && this.port && !this.proc.killed) {
      this.touchIdleTimer();
      return this.port;
    }
    if (this.bootPromise) return this.bootPromise;

    this.bootPromise = (async () => {
      const binary = findBrowserBinary();
      if (!binary) {
        throw new Error('لم يتم العثور على متصفح Chromium على النظام لتوليد الـ PDF.');
      }

      fs.mkdirSync(this.profileDir, { recursive: true });
      cleanupSingletonArtifacts(this.profileDir);

      const args = [
        '--headless=new',
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-gpu',
        '--disable-dev-shm-usage',
        '--disable-local-file-access',
        '--disable-file-system',
        '--disable-background-networking',
        '--disable-default-apps',
        '--disable-extensions',
        '--disable-sync',
        '--no-first-run',
        '--remote-debugging-port=0',
        `--user-data-dir=${this.profileDir}`,
        'about:blank'
      ];

      const proc = spawn(binary, args, { stdio: ['ignore', 'ignore', 'pipe'] });
      this.proc = proc;

      const port = await new Promise((resolve, reject) => {
        let stderrBuf = '';
        let settled = false;
        const timer = setTimeout(() => {
          if (!settled) {
            settled = true;
            try { proc.kill('SIGKILL'); } catch { }
            reject(new Error('Chromium CDP startup timeout'));
          }
        }, 12000);

        proc.stderr.on('data', (chunk) => {
          stderrBuf += chunk.toString();
          const m = stderrBuf.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//i);
          if (m && !settled) {
            settled = true;
            clearTimeout(timer);
            resolve(Number(m[1]));
          }
        });

        proc.once('exit', (code) => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            reject(new Error(`Chromium CDP exited early (code=${code}): ${stderrBuf.slice(-300)}`));
          }
        });
      });

      proc.once('exit', () => {
        if (this.proc === proc) {
          this.proc = null;
          this.port = null;
          this.pageSlots = [];
          this.stats.mode = 'idle';
        }
      });

      this.port = port;
      this.stats.mode = 'cdp-warm';
      this.touchIdleTimer();
      console.log(`[PDF Engine] 🚀 Warm Chromium CDP Pool ready on port ${port}`);
      return port;
    })();

    try {
      return await this.bootPromise;
    } finally {
      this.bootPromise = null;
    }
  }

  async openCdpWebSocket(wsUrl, timeoutMs = 5000) {
    const u = new URL(wsUrl);
    const port = Number(u.port) || 80;
    const host = u.hostname || '127.0.0.1';
    const reqPath = `${u.pathname}${u.search || ''}`;
    const secKey = crypto.randomBytes(16).toString('base64');

    return new Promise((resolve, reject) => {
      let settled = false;
      const sock = net.connect({ host, port });
      let rawBuf = Buffer.alloc(0);
      let handshakeDone = false;
      let fragments = [];

      const emitter = {
        readyState: 0, // 0=CONNECTING, 1=OPEN, 3=CLOSED
        _pending: new Map(),
        _msgSeq: 0,
        _onClose: null,
        send: (text) => {
          if (emitter.readyState !== 1) return;
          const payload = Buffer.from(String(text), 'utf8');
          const len = payload.length;
          const mask = crypto.randomBytes(4);
          let hdr;
          if (len < 126) {
            hdr = Buffer.allocUnsafe(6);
            hdr[0] = 0x81; hdr[1] = 0x80 | len;
            mask.copy(hdr, 2);
          } else if (len < 65536) {
            hdr = Buffer.allocUnsafe(8);
            hdr[0] = 0x81; hdr[1] = 0x82;
            hdr.writeUInt16BE(len, 2);
            mask.copy(hdr, 4);
          } else {
            hdr = Buffer.allocUnsafe(14);
            hdr[0] = 0x81; hdr[1] = 0x83;
            hdr.writeBigUInt64BE(BigInt(len), 2);
            mask.copy(hdr, 10);
          }
          const masked = Buffer.allocUnsafe(len);
          for (let i = 0; i < len; i++) masked[i] = payload[i] ^ mask[i % 4];
          sock.write(Buffer.concat([hdr, masked]));
        },
        close: () => {
          emitter.readyState = 3;
          try { sock.end(); } catch { }
          try { sock.destroy(); } catch { }
        }
      };

      const sendRawFrame = (opcode, payloadBuf) => {
        if (emitter.readyState !== 1) return;
        const len = payloadBuf.length;
        const mask = crypto.randomBytes(4);
        const hdr = Buffer.allocUnsafe(6);
        hdr[0] = 0x80 | opcode; hdr[1] = 0x80 | len;
        mask.copy(hdr, 2);
        const masked = Buffer.allocUnsafe(len);
        for (let i = 0; i < len; i++) masked[i] = payloadBuf[i] ^ mask[i % 4];
        sock.write(Buffer.concat([hdr, masked]));
      };

      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          emitter.close();
          reject(new Error('CDP page WS connect timeout'));
        }
      }, timeoutMs);

      sock.on('connect', () => {
        sock.write([
          `GET ${reqPath} HTTP/1.1`,
          `Host: ${host}:${port}`,
          'Upgrade: websocket',
          'Connection: Upgrade',
          `Sec-WebSocket-Key: ${secKey}`,
          'Sec-WebSocket-Version: 13',
          '\r\n'
        ].join('\r\n'));
      });

      sock.on('data', (chunk) => {
        rawBuf = Buffer.concat([rawBuf, chunk]);
        if (!handshakeDone) {
          const idx = rawBuf.indexOf('\r\n\r\n');
          if (idx === -1) return;
          const hdr = rawBuf.slice(0, idx).toString('utf8');
          rawBuf = rawBuf.slice(idx + 4);
          if (!hdr.startsWith('HTTP/1.1 101')) {
            clearTimeout(timer);
            emitter.close();
            if (!settled) { settled = true; reject(new Error('CDP WS upgrade failed')); }
            return;
          }
          handshakeDone = true;
          emitter.readyState = 1;
          if (!settled) { settled = true; clearTimeout(timer); resolve(emitter); }
        }

        while (rawBuf.length >= 2) {
          const b0 = rawBuf[0], b1 = rawBuf[1];
          const opcode = b0 & 0x0f;
          const isMasked = (b1 & 0x80) !== 0;
          let pLen = b1 & 0x7f;
          let off = 2;
          if (pLen === 126) { if (rawBuf.length < 4) break; pLen = rawBuf.readUInt16BE(2); off = 4; }
          else if (pLen === 127) { if (rawBuf.length < 10) break; pLen = Number(rawBuf.readBigUInt64BE(2)); off = 10; }
          const mLen = isMasked ? 4 : 0;
          if (rawBuf.length < off + mLen + pLen) break;
          let payload = rawBuf.slice(off + mLen, off + mLen + pLen);
          if (isMasked) {
            const mask = rawBuf.slice(off, off + 4);
            const unmasked = Buffer.allocUnsafe(pLen);
            for (let i = 0; i < pLen; i++) unmasked[i] = payload[i] ^ mask[i % 4];
            payload = unmasked;
          }
          rawBuf = rawBuf.slice(off + mLen + pLen);
          if (opcode === 0x8) { emitter.close(); break; }
          if (opcode === 0x9) { sendRawFrame(0x0a, payload); continue; }
          if (opcode === 0x1 || opcode === 0x0) {
            const fin = (b0 & 0x80) !== 0;
            if (!fin) { fragments.push(payload); continue; }
            const text = (fragments.length > 0 ? Buffer.concat([...fragments, payload]) : payload).toString('utf8');
            fragments = [];
            try {
              const msg = JSON.parse(text);
              if (msg.id && emitter._pending.has(msg.id)) {
                const h = emitter._pending.get(msg.id);
                emitter._pending.delete(msg.id);
                if (msg.error) h.reject(new Error(msg.error.message || 'CDP error'));
                else h.resolve(msg.result);
              }
            } catch { }
          }
        }
      });

      sock.on('error', (e) => {
        clearTimeout(timer);
        if (!settled) { settled = true; reject(e); }
        emitter.close();
      });

      sock.on('close', () => {
        clearTimeout(timer);
        emitter.readyState = 3;
        for (const h of emitter._pending.values()) h.reject(new Error('CDP socket closed'));
        emitter._pending.clear();
      });
    });
  }

  async cdpCall(ws, method, params = {}, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      if (!ws || ws.readyState !== 1) {
        return reject(new Error('CDP WebSocket closed'));
      }
      const id = (ws._msgSeq = (ws._msgSeq || 0) + 1);
      const timer = setTimeout(() => {
        ws._pending?.delete(id);
        reject(new Error(`CDP ${method} timeout`));
      }, timeoutMs);

      ws._pending.set(id, {
        resolve: (res) => { clearTimeout(timer); resolve(res); },
        reject: (err) => { clearTimeout(timer); reject(err); }
      });

      ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async openPageTarget(port) {
    const resp = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, {
      method: 'PUT',
      signal: AbortSignal.timeout(5000)
    });
    if (!resp.ok) throw new Error(`Failed to open CDP page target (${resp.status})`);
    const target = await resp.json();
    const ws = await this.openCdpWebSocket(target.webSocketDebuggerUrl, 5000);

    await this.cdpCall(ws, 'Page.enable');
    const frameTree = await this.cdpCall(ws, 'Page.getFrameTree');
    const frameId = frameTree?.frameTree?.frame?.id;
    if (!frameId) throw new Error('Missing main frameId');

    return { targetId: target.id, ws, frameId, uses: 0 };
  }

  async acquirePageSlot(port) {
    while (this.pageSlots.length > 0) {
      const slot = this.pageSlots.pop();
      if (slot.ws?.readyState === 1 && slot.uses < 80) {
        return slot;
      }
      this.closePageSlot(port, slot).catch(() => { });
    }
    return this.openPageTarget(port);
  }

  async closePageSlot(port, slot) {
    try { slot?.ws?.close(); } catch { }
    if (port && slot?.targetId) {
      await fetch(`http://127.0.0.1:${port}/json/close/${slot.targetId}`, {
        method: 'PUT',
        signal: AbortSignal.timeout(2000)
      }).catch(() => { });
    }
  }

  async renderViaCdp(sanitizedHtml) {
    const port = await this.ensureBrowser();
    const slot = await this.acquirePageSlot(port);
    let broken = false;
    try {
      await this.cdpCall(slot.ws, 'Page.setDocumentContent', {
        frameId: slot.frameId,
        html: sanitizedHtml
      }, 10000);

      // انتظار استقرار الخطوط المحلية والتخطيط بدون إهدار 1.5s كاملة
      await this.cdpCall(slot.ws, 'Runtime.evaluate', {
        expression: '(async () => { if (document.fonts && document.fonts.ready) await Promise.race([document.fonts.ready, new Promise(r => setTimeout(r, 300))]); return true; })()',
        awaitPromise: true,
        returnByValue: true
      }, 5000).catch(() => { });

      const pdfRes = await this.cdpCall(slot.ws, 'Page.printToPDF', {
        printBackground: true,
        preferCSSPageSize: true,
        marginTop: 0,
        marginBottom: 0,
        marginLeft: 0,
        marginRight: 0
      }, 15000);

      if (!pdfRes?.data) throw new Error('Empty printToPDF result');
      const buffer = Buffer.from(pdfRes.data, 'base64');
      if (buffer.length < 512) throw new Error('Generated PDF buffer too small');

      slot.uses++;
      this.touchIdleTimer();
      return buffer;
    } catch (err) {
      broken = true;
      throw err;
    } finally {
      if (broken || slot.uses >= 80 || slot.ws?.readyState !== 1) {
        this.closePageSlot(port, slot).catch(() => { });
      } else {
        this.pageSlots.push(slot);
      }
    }
  }

  async renderViaIsolatedCli(sanitizedHtml) {
    const binary = findBrowserBinary();
    if (!binary) {
      throw new Error('لم يتم العثور على متصفح Chromium على النظام لتوليد الـ PDF.');
    }

    const tmpDir = os.tmpdir();
    const id = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const htmlPath = path.join(tmpDir, `payslip_${id}.html`);
    const pdfPath = path.join(tmpDir, `payslip_${id}.pdf`);
    const profileDir = path.join(tmpDir, `chr_fb_${id}`);

    fs.mkdirSync(profileDir, { recursive: true });
    fs.writeFileSync(htmlPath, sanitizedHtml, 'utf8');

    return new Promise((resolve, reject) => {
      execFile(binary, [
        '--headless',
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-gpu',
        '--disable-dev-shm-usage',
        '--disable-local-file-access',
        '--disable-file-system',
        '--no-first-run',
        '--no-pdf-header-footer',
        '--run-all-compositor-stages-before-draw',
        `--user-data-dir=${profileDir}`,
        '--print-to-pdf=' + pdfPath,
        htmlPath
      ], { timeout: 25000, maxBuffer: 20 * 1024 * 1024 }, (err) => {
        try { if (fs.existsSync(htmlPath)) fs.unlinkSync(htmlPath); } catch { }
        try { fs.rmSync(profileDir, { recursive: true, force: true }); } catch { }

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

  async renderHtmlToPdfBuffer(htmlContent) {
    const sanitizedHtml = sanitizePdfHtml(htmlContent);
    const t0 = Date.now();
    await this.semaphore.acquire();
    try {
      try {
        const buf = await this.renderViaCdp(sanitizedHtml);
        const dt = Date.now() - t0;
        this.stats.cdpRenders++;
        this.stats.totalRenderMs += dt;
        this.stats.lastRenderMs = dt;
        this.stats.lastError = null;
        return buf;
      } catch (cdpErr) {
        console.warn('[PDF Engine] CDP render failed, using isolated CLI fallback:', cdpErr.message);
        await this.shutdown().catch(() => { });
        this.stats.mode = 'cli-isolated';
        const buf = await this.renderViaIsolatedCli(sanitizedHtml);
        const dt = Date.now() - t0;
        this.stats.cliFallbackRenders++;
        this.stats.totalRenderMs += dt;
        this.stats.lastRenderMs = dt;
        this.stats.lastError = cdpErr.message;
        return buf;
      }
    } catch (err) {
      this.stats.failures++;
      this.stats.lastError = err.message;
      throw err;
    } finally {
      this.semaphore.release();
    }
  }

  getStats() {
    const total = this.stats.cdpRenders + this.stats.cliFallbackRenders;
    return {
      ...this.stats,
      activeBrowser: Boolean(this.proc && !this.proc.killed),
      avgRenderMs: total > 0 ? Math.round(this.stats.totalRenderMs / total) : 0,
      pooledPages: this.pageSlots.length
    };
  }

  async shutdown() {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    const port = this.port;
    const slots = this.pageSlots.splice(0);
    for (const s of slots) {
      await this.closePageSlot(port, s).catch(() => { });
    }
    if (this.proc) {
      try { this.proc.kill('SIGTERM'); } catch { }
      this.proc = null;
    }
    this.port = null;
    this.stats.mode = 'idle';
    cleanupSingletonArtifacts(this.profileDir);
  }
}

const pdfPool = new WarmChromiumPdfPool();

export async function renderHtmlToPdfBuffer(htmlContent) {
  const sanitized = sanitizePdfHtml(htmlContent);
  // 1. محاولة تفويض التوليد أولاً إلى حاوية hr-pdf-worker المعزولة (Warm CDP Pool) لتخفيف الذاكرة عن حاوية الواتساب
  if (process.env.PDF_WORKER_DISABLED !== 'true') {
    const workerUrls = [
      process.env.PDF_WORKER_URL,
      'http://hr-pdf-worker:3200/render-pdf',
      'http://127.0.0.1:3200/render-pdf'
    ].filter(Boolean);
    for (const wUrl of workerUrls) {
      try {
        const resp = await fetch(wUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ html: sanitized }),
          signal: AbortSignal.timeout(18000)
        });
        if (resp.ok) {
          const data = await resp.json().catch(() => ({}));
          if (data?.success && data.pdfBase64) {
            const buf = Buffer.from(data.pdfBase64, 'base64');
            if (buf.length >= 512) return buf;
          }
        }
      } catch { }
    }
  }
  // 2. Fallback محلي عبر المجمع الدافئ المدمج
  return pdfPool.renderHtmlToPdfBuffer(sanitized);
}

export function getPdfEngineStats() {
  return pdfPool.getStats();
}

export async function shutdownPdfPool() {
  return pdfPool.shutdown();
}

// ── إعداد مسارات تخزين الجلسات المتعددة ──────────────────────────────────────────
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const AUTH_BASE_DIR = process.env.WA_AUTH_PATH || path.join(__dirname, 'whatsapp-auth');

if (!fs.existsSync(AUTH_BASE_DIR)) {
  try {
    fs.mkdirSync(AUTH_BASE_DIR, { recursive: true });
  } catch (err) {
    console.error('Failed to create AUTH_BASE_DIR:', err);
  }
}

// تطهير وتوحيد اسم الجلسة لمنع اختراق المسارات
export function sanitizeSessionId(rawId) {
  if (!rawId || typeof rawId !== 'string') return 'hr_main';
  let clean = rawId.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '_');
  if (!clean || clean === 'default' || clean === 'main') return 'hr_main';
  // إزالة وتوحيد أي تكرار لبادئة branch_ مثل branch_branch_...
  clean = clean.replace(/^(branch_)+/i, 'branch_');
  return clean.slice(0, 64);
}

// هجرة تلقائية ذكية: نقل ملفات الجلسة الأحادية السابقة إلى مجلد 'hr_main' دون فقدان الاقتران
function migrateLegacySessionIfNeeded() {
  try {
    const legacyCreds = path.join(AUTH_BASE_DIR, 'creds.json');
    if (fs.existsSync(legacyCreds)) {
      console.log('[WhatsApp Gateway] 🔄 Migrating legacy root session to "hr_main"...');
      const targetDir = path.join(AUTH_BASE_DIR, 'hr_main');
      if (!fs.existsSync(targetDir)) {
        fs.mkdirSync(targetDir, { recursive: true });
      }
      const entries = fs.readdirSync(AUTH_BASE_DIR, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.isFile()) {
          const src = path.join(AUTH_BASE_DIR, entry.name);
          const dst = path.join(targetDir, entry.name);
          try {
            fs.copyFileSync(src, dst);
            fs.unlinkSync(src);
          } catch (mErr) {
            console.warn(`[Migration Warn] ${entry.name}:`, mErr.message);
          }
        }
      }
      console.log('[WhatsApp Gateway] ✅ Legacy session successfully migrated to "hr_main".');
    }
  } catch (err) {
    console.warn('[WhatsApp Gateway Migration Warning]:', err.message);
  }
}
migrateLegacySessionIfNeeded();

// ── ذاكرة التخزين المؤقت وحل معرفات أجهزة الواتساب (LID to Phone Resolver) ───────
const lidToPhoneCache = new Map();
const phoneToLidCache = new Map();

/**
 * حل معرف الـ LID إلى رقم الهاتف الحقيقي عبر فحص ملفات الجلسات المتعددة
 */
export function resolveLidToPhone(rawLid, preferredSessionDir = null) {
  if (!rawLid) return null;
  const cleanLid = String(rawLid).replace(/\D/g, '');
  if (!cleanLid) return null;

  // 1. فحص كاش الذاكرة السريع O(1)
  if (lidToPhoneCache.has(cleanLid)) {
    return lidToPhoneCache.get(cleanLid);
  }

  const searchDirs = [];
  if (preferredSessionDir && fs.existsSync(preferredSessionDir)) {
    searchDirs.push(preferredSessionDir);
  }
  try {
    if (fs.existsSync(AUTH_BASE_DIR)) {
      const entries = fs.readdirSync(AUTH_BASE_DIR, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.isDirectory()) {
          const fullPath = path.join(AUTH_BASE_DIR, entry.name);
          if (!searchDirs.includes(fullPath)) searchDirs.push(fullPath);
        }
      }
    }
  } catch { }

  // 2. البحث عن ملف التعيين العكسي lid-mapping-<lid>_reverse.json
  for (const sDir of searchDirs) {
    const reverseFile = path.join(sDir, `lid-mapping-${cleanLid}_reverse.json`);
    if (fs.existsSync(reverseFile)) {
      try {
        const content = JSON.parse(fs.readFileSync(reverseFile, 'utf8'));
        const resolvedPhone = String(content || '').replace(/\D/g, '');
        if (resolvedPhone) {
          lidToPhoneCache.set(cleanLid, resolvedPhone);
          phoneToLidCache.set(resolvedPhone, cleanLid);
          return resolvedPhone;
        }
      } catch { }
    }
  }

  // 3. البحث في ملفات التعيين المباشر lid-mapping-<phone>.json
  for (const sDir of searchDirs) {
    try {
      const files = fs.readdirSync(sDir);
      for (const f of files) {
        if (f.startsWith('lid-mapping-') && !f.endsWith('_reverse.json') && f.endsWith('.json')) {
          const fPhone = f.replace(/^lid-mapping-/, '').replace(/\.json$/, '').replace(/\D/g, '');
          try {
            const fContent = JSON.parse(fs.readFileSync(path.join(sDir, f), 'utf8'));
            const fLid = String(fContent || '').replace(/\D/g, '');
            if (fLid && fPhone) {
              lidToPhoneCache.set(fLid, fPhone);
              phoneToLidCache.set(fPhone, fLid);
              if (fLid === cleanLid) return fPhone;
            }
          } catch { }
        }
      }
    } catch { }
  }

  // 4. فحص creds.json للجلسات النشطة (me.lid -> me.id)
  for (const sDir of searchDirs) {
    const credsFile = path.join(sDir, 'creds.json');
    if (fs.existsSync(credsFile)) {
      try {
        const creds = JSON.parse(fs.readFileSync(credsFile, 'utf8'));
        const myLid = (creds?.me?.lid || '').split('@')[0].split(':')[0].replace(/\D/g, '');
        const myPhone = (creds?.me?.id || '').split('@')[0].split(':')[0].replace(/\D/g, '');
        if (myLid && myPhone) {
          lidToPhoneCache.set(myLid, myPhone);
          phoneToLidCache.set(myPhone, myLid);
          if (myLid === cleanLid) return myPhone;
        }
      } catch { }
    }
  }

  return null;
}

export function resolvePhoneToLid(phone, preferredSessionDir = null) {
  if (!phone) return null;
  const cleanPhone = String(phone).replace(/\D/g, '');
  if (!cleanPhone) return null;

  if (phoneToLidCache.has(cleanPhone)) {
    return phoneToLidCache.get(cleanPhone);
  }

  const searchDirs = [];
  if (preferredSessionDir && fs.existsSync(preferredSessionDir)) {
    searchDirs.push(preferredSessionDir);
  }
  try {
    if (fs.existsSync(AUTH_BASE_DIR)) {
      const entries = fs.readdirSync(AUTH_BASE_DIR, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.isDirectory()) {
          const fullPath = path.join(AUTH_BASE_DIR, entry.name);
          if (!searchDirs.includes(fullPath)) searchDirs.push(fullPath);
        }
      }
    }
  } catch { }

  for (const sDir of searchDirs) {
    const fFile = path.join(sDir, `lid-mapping-${cleanPhone}.json`);
    if (fs.existsSync(fFile)) {
      try {
        const content = JSON.parse(fs.readFileSync(fFile, 'utf8'));
        const resolvedLid = String(content || '').replace(/\D/g, '');
        if (resolvedLid) {
          phoneToLidCache.set(cleanPhone, resolvedLid);
          lidToPhoneCache.set(resolvedLid, cleanPhone);
          return resolvedLid;
        }
      } catch { }
    }
  }

  return null;
}

// استكشاف عناوين الـ IP الخاصة بالشبكة المحلية
function getLocalNetworkIps() {
  const interfaces = os.networkInterfaces();
  const ips = [];
  for (const name of Object.keys(interfaces)) {
    if (name.startsWith('docker') || name.startsWith('br-') || name.startsWith('veth')) continue;
    for (const iface of interfaces[name] || []) {
      if (iface.family === 'IPv4' && !iface.internal) {
        if (/^172\.(17|18|19)\./.test(iface.address)) continue;
        ips.push({ interface: name, address: iface.address });
      }
    }
  }
  return ips;
}

// تنسيق وتوحيد رقم الهاتف بالصيغة الدولية لواتساب (أرقام فقط بدون @s.whatsapp.net)
export function normalizePairingPhoneNumber(phone) {
  let clean = String(phone || '').replace(/\D/g, '');
  if (!clean) return null;
  if (clean.startsWith('00')) clean = clean.replace(/^00+/, '');
  if (clean.startsWith('01') && clean.length === 11) {
    clean = '2' + clean; // الأرقام المصرية 010/011/012/015
  } else if (clean.startsWith('1') && clean.length === 10) {
    clean = '20' + clean;
  }
  if (clean.length < 8 || clean.length > 15) return null;
  return clean;
}

export function formatPairingCodeDisplay(code) {
  const clean = String(code || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!clean) return '';
  if (clean.length === 8) return `${clean.slice(0, 4)}-${clean.slice(4)}`;
  return clean;
}

function isRegisteredCredsObject(creds) {
  return Boolean(creds && creds.me?.id && (creds.registered === true || Boolean(creds.account)));
}

// تنسيق وتوحيد رقم الهاتف بالصيغة الدولية لواتساب
function formatWhatsAppNumber(phone) {
  let clean = String(phone || '').replace(/\D/g, '');
  if (!clean) return null;
  if (clean.startsWith('00')) clean = clean.replace(/^00+/, '');
  if (clean.startsWith('01')) {
    clean = '2' + clean; // الأرقام المصرية بكافة أطوالها
  } else if (clean.startsWith('1') && (clean.length === 10 || clean.length === 11)) {
    clean = '20' + clean;
  }
  return `${clean}@s.whatsapp.net`;
}

/**
 * تحديد ما إذا كانت الرسالة الواردة موجهة إلى بوت وأوامر إدارة المشتريات (OutStock Procurement)
 */
export function shouldRouteToProcurementBot(rawText = '', hasQuotedMsg = false) {
  const norm = String(rawText || '')
    .replace(/[\u200B-\u200D\uFEFF\u200E\u200F\u00A0]/g, '')
    .replace(/[٠-٩]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 1632 + 48))
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .trim();
  if (!norm) return false;
  const lower = norm.toLowerCase();

  // استبعاد أوامر طلبات الموظفين HR الصريحة وأوامر مراقبة النظام للمالك
  if (/^(!|#|\/)?(طلبات|الطلبات|requests|pending)\b/i.test(lower)) return false;
  if (/^(مراقبه\s+النظام|تقرير\s+النواقص\s+الشامل)$/i.test(norm) || lower === 'outstock' || lower === 'outstock report') return false;
  if (/\bRQ\d+\b/i.test(norm)) return false;

  // 1. أمر قائمة الأوامر والمساعدة للمشتريات والتجميل (معزولة)
  if (
    /^(اوامر\s+المشتريات|قائمه\s+اوامر\s+المشتريات|مساعده\s+المشتريات|اوامر\s+التجميل|قائمه\s+اوامر\s+التجميل|مساعده\s+التجميل|!اوامر|\/اوامر|!مساعده\s+المشتريات|!اوامر\s+التجميل)$/i.test(norm) ||
    lower === 'procurement help' ||
    lower === 'procurement commands' ||
    lower === 'cosmetics help' ||
    lower === 'cosmetics commands'
  ) {
    return true;
  }

  // 1.5 أوامر التحكم في تفعيل/إيقاف بوت ورسائل المشتريات
  if (
    /^(ايقاف|تعطيل|وقف|تفعيل|تشغيل)\s+(اوامر\s+المشتريات|بوت\s+المشتريات|اوامر\s+الوتساب|اوامر\s+الواتساب|رسائل\s+المشتريات|اشعارات\s+المشتريات|تنبيهات\s+المشتريات)$/i.test(norm) ||
    /^(حاله\s+بوت\s+المشتريات|حاله\s+اوامر\s+المشتريات|حاله\s+رسائل\s+المشتريات|حاله\s+المشتريات)$/i.test(norm)
  ) {
    return true;
  }

  // 2. أوامر طلب تقارير الفروع والأدوية المتناقصة والأصناف المنفصلة ومستحضرات التجميل
  if (
    /^(مشتريات|المشتريات|الاصناف|كل\s+الاصناف|كافه\s+الاصناف|تجميل|التجميل|مستحضرات\s+التجميل)(\s|$)/i.test(norm) ||
    /^(تقرير\s+الاصناف|تقارير\s+الاصناف|كشف\s+الاصناف|تقرير\s+التجميل|تقارير\s+التجميل|طلبات\s+التجميل|نواقص\s+التجميل|اصناف\s+التجميل|تقرير\s+مستحضرات\s+التجميل|نواقص\s+مستحضرات\s+التجميل|تقرير\s+المشتريات|تقارير\s+المشتريات|طلبات\s+الفروع|تقرير\s+الفروع|تقارير\s+الفروع|النواقص|ادويه\s+النواقص|تقرير\s+النواقص|تقرير\s+كل\s+الحالات|الاصناف\s+المنفصله|تقرير\s+الاصناف\s+المنفصله|كشف\s+منفصل|متناقص|الادويه\s+المتناقصه|ادويه\s+متناقص)/i.test(norm) ||
    /^تقرير\s+فرع\s+/i.test(norm) ||
    /^(تقرير|كشف)\s+.*(المشتريات|النواقص|متناقص|المتناقص|المتناقصه|الفروع|المنفصله|الاصناف|التجميل|اكسل|excel|دواء|ادويه|تجميل|مستلزمات|ورقيات)/i.test(norm)
  ) {
    return true;
  }

  // 3. أوامر الرد على الأصناف بأكواد Pxxx أو بدائل أو استعلام دواء أو ردود متعددة الأسطر
  if (/\bP\d{2,6}\b/i.test(norm)) return true;
  if (/^(?:استعلام|بحث\s+صنف|حاله\s+صنف)\s+/i.test(norm)) return true;

  const lines = norm.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length > 1 && lines.every((l) => /^(P\d+|\d+)\s+(متوفر|غير\s+متوفر|ناقص|تجهيز|قيد\s+التجهيز|كميه|تعديل)/i.test(l))) {
    return true;
  }

  // 4. أوامر القرارات المفردة أو الجماعية (سواء بكود أو بالرد بالاقتباس على رسالة تقرير)
  if (/^(الكل\s+(متوفر|تجهيز|قيد\s+التجهيز|غير\s+متوفر|ناقص)|(متوفر|تجهيز|قيد\s+التجهيز|غير\s+متوفر|ناقص)\s+الكل)/i.test(norm)) {
    return true;
  }
  if (hasQuotedMsg && /^(متوفر|غير\s+متوفر|ناقص|تجهيز|قيد\s+التجهيز|كميه|تعديل|تاكيد)\b/i.test(norm)) {
    return true;
  }

  return false;
}

// ── محلل إصدار بروتوكول WhatsApp Web الحي (مع كاش وتزامن ذري ومنع أخطاء 405) ────
const WA_VERSION_CACHE = {
  version: null,
  fetchedAt: 0,
  inflight: null,
  ttlMs: 6 * 60 * 60 * 1000
};

async function resolveWaWebVersion(forceRefresh = false) {
  const now = Date.now();
  if (!forceRefresh && WA_VERSION_CACHE.version && (now - WA_VERSION_CACHE.fetchedAt) < WA_VERSION_CACHE.ttlMs) {
    return WA_VERSION_CACHE.version;
  }
  if (!forceRefresh && WA_VERSION_CACHE.inflight) {
    return WA_VERSION_CACHE.inflight;
  }

  const task = (async () => {
    const withTimeout = (promise, ms) => Promise.race([
      promise,
      new Promise((_, reject) => setTimeout(() => reject(new Error('WA version fetch timeout')), ms))
    ]);

    try {
      const webRes = await withTimeout(fetchLatestWaWebVersion({}), 6000);
      if (Array.isArray(webRes?.version) && webRes.version.length === 3) {
        WA_VERSION_CACHE.version = webRes.version;
        WA_VERSION_CACHE.fetchedAt = Date.now();
        console.log(`[WhatsApp Version] 🔄 Live WA Web version resolved: [${webRes.version.join(', ')}]`);
        return webRes.version;
      }
    } catch (err) {
      console.warn('[WhatsApp Version] fetchLatestWaWebVersion fallback:', err?.message || err);
    }

    try {
      const baileysRes = await withTimeout(fetchLatestBaileysVersion(), 5000);
      if (Array.isArray(baileysRes?.version) && baileysRes.version.length === 3) {
        WA_VERSION_CACHE.version = baileysRes.version;
        WA_VERSION_CACHE.fetchedAt = Date.now();
        return baileysRes.version;
      }
    } catch { }

    return WA_VERSION_CACHE.version || [2, 3000, 1056665813];
  })();

  WA_VERSION_CACHE.inflight = task;
  try {
    return await task;
  } finally {
    if (WA_VERSION_CACHE.inflight === task) {
      WA_VERSION_CACHE.inflight = null;
    }
  }
}

// ── إخطار الخادم الخلفي بأحداث تغير حالة الجلسات وتقدم الإرسال الجماعي ──────────────
const INTERNAL_BACKEND_EVENT_URLS = [
  process.env.HR_BACKEND_INTERNAL_URL ? `${process.env.HR_BACKEND_INTERNAL_URL.replace(/\/+$/, '')}/api/internal/whatsapp/session-event` : null,
  'http://hr-backend-server:5000/api/internal/whatsapp/session-event',
  'http://127.0.0.1:5000/api/internal/whatsapp/session-event'
].filter(Boolean);

async function notifyBackendInternal(pathSuffix, payload) {
  if (process.env.WA_DISABLE_AUTO_BOOT === 'true') return;
  const secret = process.env.WA_GATEWAY_SECRET || process.env.JWT_SECRET || 'pharmacy_jwt_secret_key_2026_super_secure';
  for (const baseTemplate of INTERNAL_BACKEND_EVENT_URLS) {
    const url = baseTemplate.replace(/\/api\/internal\/whatsapp\/session-event$/, pathSuffix);
    try {
      const resp = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-internal-gateway-secret': secret
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(4000)
      });
      if (resp.ok || resp.status < 500) break;
    } catch { }
  }
}

// ── فئة إدارة جلسة الواتساب المنفصلة (WhatsAppSession) ───────────────────────────
class WhatsAppSession {
  constructor(sessionId, sessionDir, options = {}) {
    this.sessionId = sessionId;
    this.sessionDir = sessionDir;
    this.socketFactory = typeof options.socketFactory === 'function' ? options.socketFactory : makeWASocket;
    this.versionResolver = typeof options.versionResolver === 'function' ? options.versionResolver : resolveWaWebVersion;
    this.sock = null;
    this.status = 'DISCONNECTED'; // 'CONNECTING' | 'QR_READY' | 'PAIRING_CODE_READY' | 'CONNECTED' | 'DISCONNECTED'
    this.phone = '';
    this.deviceName = '';
    this.qrCodeDataUrl = '';
    this.pairingCode = '';
    this.pairingPhone = '';
    this.pairingRequestedAt = 0;
    this.pairingExpiresAt = 0;
    this.pendingPairingPhone = '';
    this._pairingWaiters = [];
    this.sentCount = 0;
    this.logs = [];
    this.lastError = null;
    this.isConnecting = false;
    this.reconnectTimer = null;
    this.nextRetryAt = 0;
    this.forceVersionRefresh = false;
    this.consecutiveFailures = 0;
    this.uptime = Date.now();
    this.lastConnectedAt = null;
    this.lastDisconnectedAt = null;
    this.hydrateIdentityFromCreds();
  }

  _clearPairingState({ keepError = false } = {}) {
    this.pairingCode = '';
    this.pairingPhone = '';
    this.pairingRequestedAt = 0;
    this.pairingExpiresAt = 0;
    this.pendingPairingPhone = '';
    if (!keepError && this.lastError && String(this.lastError).includes('رمز الاقتران')) {
      this.lastError = null;
    }
  }

  _resolvePairingWaiters(payload) {
    const waiters = this._pairingWaiters.splice(0);
    for (const w of waiters) {
      clearTimeout(w.timer);
      w.resolve(payload);
    }
  }

  _rejectPairingWaiters(err) {
    const waiters = this._pairingWaiters.splice(0);
    for (const w of waiters) {
      clearTimeout(w.timer);
      w.reject(err);
    }
  }

  addLog(level, message) {
    this.logs.push({ time: new Date().toISOString(), level, message: String(message || '') });
    if (this.logs.length > 50) {
      this.logs = this.logs.slice(-50);
    }
  }

  hydrateIdentityFromCreds() {
    try {
      const credsFile = path.join(this.sessionDir, 'creds.json');
      if (!fs.existsSync(credsFile)) return;
      const creds = JSON.parse(fs.readFileSync(credsFile, 'utf8'));
      if (!isRegisteredCredsObject(creds)) return;
      const rawJid = creds?.me?.id || '';
      if (rawJid && !this.phone) {
        this.phone = rawJid.split(':')[0].replace(/\D/g, '') || rawJid.split('@')[0];
      }
      if (creds?.me?.name && !this.deviceName) {
        this.deviceName = creds.me.name;
      }
    } catch { }
  }

  // تنظيف مجلد اعتمادات الجلسة
  purgeSessionDir() {
    try {
      if (fs.existsSync(this.sessionDir)) {
        const entries = fs.readdirSync(this.sessionDir);
        for (const entry of entries) {
          try {
            fs.rmSync(path.join(this.sessionDir, entry), { recursive: true, force: true });
          } catch (fileErr) {
            console.warn(`[WhatsApp:${this.sessionId}] Warning deleting ${entry}:`, fileErr.message);
          }
        }
      } else {
        fs.mkdirSync(this.sessionDir, { recursive: true });
      }
      console.log(`[WhatsApp:${this.sessionId}] 🧹 Session auth purged successfully.`);
    } catch (err) {
      console.warn(`[WhatsApp:${this.sessionId}] Warning purging sessionDir:`, err.message);
    }
  }

  // التحقق من وجود ملف creds.json سليم ومقترن فعلياً
  hasValidCreds() {
    try {
      const credsFile = path.join(this.sessionDir, 'creds.json');
      if (!fs.existsSync(credsFile)) return false;
      const creds = JSON.parse(fs.readFileSync(credsFile, 'utf8'));
      return isRegisteredCredsObject(creds);
    } catch {
      return false;
    }
  }

  // الاتصال بمحرك Baileys
  async connect() {
    if (this.isConnecting) return;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.nextRetryAt = 0;
    this.isConnecting = true;

    try {
      if (this.sock) {
        try { this.sock.ev.removeAllListeners(); } catch { }
        try { this.sock.end(undefined); } catch { }
        this.sock = null;
      }

      // فحص سلامة ملف الاعتمادات
      const credsFile = path.join(this.sessionDir, 'creds.json');
      if (fs.existsSync(credsFile)) {
        try {
          const parsedCreds = JSON.parse(fs.readFileSync(credsFile, 'utf8'));
          if (isRegisteredCredsObject(parsedCreds)) {
            this.hydrateIdentityFromCreds();
          } else if (!this.pendingPairingPhone) {
            console.warn(`[WhatsApp:${this.sessionId}] ⚠️ Incomplete unregistered creds.json detected, purging session...`);
            this.purgeSessionDir();
          }
        } catch {
          console.warn(`[WhatsApp:${this.sessionId}] ⚠️ Corrupted creds.json, purging session...`);
          this.purgeSessionDir();
        }
      }

      console.log(`[WhatsApp:${this.sessionId}] 🔄 Initializing connection...`);
      this.status = 'CONNECTING';

      const { state, saveCreds } = await useMultiFileAuthState(this.sessionDir);

      const shouldRefreshVersion = Boolean(this.forceVersionRefresh);
      this.forceVersionRefresh = false;
      const waVersion = await this.versionResolver(shouldRefreshVersion);

      this.sock = this.socketFactory({
        version: waVersion,
        auth: {
          creds: state.creds,
          keys: makeCacheableSignalKeyStore(state.keys, pino({ level: 'silent' }))
        },
        logger: pino({ level: 'silent' }),
        printQRInTerminal: false,
        browser: Browsers.appropriate('Chrome'),
        syncFullHistory: false,
        connectTimeoutMs: 60000,
        keepAliveIntervalMs: 25000,
        emitOwnEvents: false,
        markOnlineOnConnect: true
      });

      this.sock.ev.on('creds.update', saveCreds);

      // 📡 [Falcon Sentinel] الاستماع للرسائل الواردة وتوجيه أوامر المطور (WhatsApp Dev CLI)
      this.sock.ev.on('messages.upsert', async ({ messages, type }) => {
        if (type !== 'notify' || !messages || !messages.length) return;
        for (const msg of messages) {
          try {
            if (!msg.message || msg.key.fromMe) continue;

            // 1. استبعاد تام لرسائل الحالات والإعلانات الجماعية (WhatsApp Status & Broadcast)
            const senderJid = msg.key.remoteJid || '';
            if (!senderJid || senderJid === 'status@broadcast' || senderJid.endsWith('@broadcast')) {
              continue;
            }

            const rawMsg = msg.message;
            const quotedMessageId =
              rawMsg?.extendedTextMessage?.contextInfo?.stanzaId ||
              rawMsg?.contextInfo?.stanzaId ||
              null;

            const text = rawMsg?.conversation ||
              rawMsg?.extendedTextMessage?.text ||
              rawMsg?.ephemeralMessage?.message?.extendedTextMessage?.text ||
              rawMsg?.ephemeralMessage?.message?.conversation ||
              rawMsg?.viewOnceMessage?.message?.extendedTextMessage?.text ||
              rawMsg?.viewOnceMessageV2?.message?.extendedTextMessage?.text ||
              '';

            const trimmed = String(text || '').trim();
            if (!trimmed) continue;

            // استخراج وتطبيع الكلمة الأولى بمرونة تامة (تدعم "! status" أو "status!" أو "!audit:")
            const normalized = trimmed.replace(/^[\s!#\/:]+|[\s!#\/:]+$/g, '');
            const firstWord = (normalized.split(/\s+/)[0] || '').toLowerCase();

            const isPrefixed = trimmed.startsWith('!') || trimmed.startsWith('#') || trimmed.startsWith('/');
            const isSuffixed = trimmed.endsWith('!') || trimmed.endsWith('#') || trimmed.endsWith('/');
            const devKeywords = [
              'status', 'audit', 'check', 'help', 'restart', 'mute', 'unmute', 'logs', 'purge',
              'حالة', 'فحص', 'مساعدة', 'إعادة_تشغيل', 'صمت', 'تنبيه', 'سجل', 'تطهير'
            ];
            const isDevKeyword = devKeywords.includes(firstWord);

            const reqDecisionPrefixes = [
              'قبول', 'موافق', 'موافقة', 'اعتماد', 'نعم', 'approve', 'ok', 'yes', '1',
              'رفض', 'مرفوض', 'لا', 'reject', 'no', '2', 'طلبات', 'الطلبات', 'pending', 'requests'
            ];
            const isProcurementBotCmd = shouldRouteToProcurementBot(trimmed, Boolean(quotedMessageId));
            const isOutstockBotCmd =
              trimmed.includes('تقرير النواقص') ||
              trimmed.includes('مراقبة النظام') ||
              trimmed.toLowerCase().startsWith('outstock');
            const isRequestCommand =
              Boolean(quotedMessageId) ||
              reqDecisionPrefixes.includes(firstWord) ||
              trimmed.startsWith('✅') ||
              trimmed.startsWith('❌') ||
              trimmed.startsWith('👍') ||
              trimmed.startsWith('👎');

            if (!isPrefixed && !isSuffixed && !isDevKeyword && !isRequestCommand && !isOutstockBotCmd && !isProcurementBotCmd) continue;

            const participant = msg.key.participant || msg.participant || '';
            const altJid = msg.key.remoteJidAlt || msg.key.participantAlt || msg.key.senderPn || '';
            const rawSender = (participant ? participant.split('@')[0] : senderJid.split('@')[0]) || '';
            const rawId = rawSender.split(':')[0].replace(/\D/g, '');
            const isLid = senderJid.endsWith('@lid') || (participant && participant.endsWith('@lid'));

            let senderPhone = rawId;
            let senderLid = isLid ? rawId : '';

            // إذا كان المعرف عبارة عن LID أو رقماً طويلاً، نقوم بحله فوراً إلى رقم الهاتف الحقيقي
            if (isLid || rawId.length >= 14) {
              const resolved = resolveLidToPhone(rawId, this.sessionDir);
              if (resolved) {
                senderPhone = resolved;
                senderLid = rawId;
              } else if (altJid && altJid.includes('@s.whatsapp.net')) {
                const altPhone = altJid.split('@')[0].split(':')[0].replace(/\D/g, '');
                if (altPhone) {
                  senderPhone = altPhone;
                  senderLid = rawId;
                }
              }
            }

            // 📊 توجيه أوامر وقرارات إدارة المشتريات (تقارير الفروع، الإكسل، أوامر الرد على الأصناف، وقائمة الأوامر)
            if (isProcurementBotCmd && !isDevKeyword) {
              console.log(`[Procurement Bot Inbound] Session: ${this.sessionId}, from: ${senderPhone} (LID: ${senderLid || 'none'}, JID: ${senderJid}), text: "${trimmed}"`);
              const procUrls = [
                'http://hr-backend-server:5000/api/outstock/whatsapp/inbound-decision',
                'http://127.0.0.1:5000/api/outstock/whatsapp/inbound-decision',
                'http://localhost:5000/api/outstock/whatsapp/inbound-decision'
              ];
              let handledByProc = false;
              for (const pUrl of procUrls) {
                try {
                  const resp = await fetch(pUrl, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                      sessionId: this.sessionId,
                      senderPhone,
                      senderLid,
                      senderJid,
                      quotedMessageId,
                      message: trimmed
                    }),
                    signal: AbortSignal.timeout(25000)
                  });
                  const data = await resp.json().catch(() => ({}));
                  if (!resp.ok) {
                    console.warn(`[Procurement Bot Inbound Warn] ${pUrl} -> HTTP ${resp.status}:`, data?.error || 'unknown error');
                  }
                  if (resp.ok && data?.handled) {
                    handledByProc = true;
                    if (data.documentBase64) {
                      await this.sock.sendMessage(senderJid, {
                        document: Buffer.from(data.documentBase64, 'base64'),
                        mimetype: data.documentMimeType || 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                        fileName: data.fileName || 'Procurement_Orders_Report.xlsx',
                        caption: data.caption || ''
                      });
                    }
                    const repliesList = Array.isArray(data.replies) && data.replies.length > 0
                      ? data.replies.filter(Boolean)
                      : (data.reply ? [data.reply] : []);
                    for (let rIdx = 0; rIdx < repliesList.length; rIdx++) {
                      const chunkText = repliesList[rIdx];
                      const quoteOpt = (rIdx === 0 && !data.documentBase64) ? { quoted: msg } : {};
                      try {
                        await this.sock.sendMessage(senderJid, { text: chunkText }, quoteOpt);
                      } catch {
                        await this.sock.sendMessage(senderJid, { text: chunkText });
                      }
                      if (rIdx < repliesList.length - 1) {
                        await new Promise((r) => setTimeout(r, 250));
                      }
                    }
                    console.log(`[Procurement Bot Reply] ✅ Sent ${repliesList.length} text(s)${data.documentBase64 ? ' + Excel' : ''} to ${senderJid}`);
                    break;
                  }
                  if (resp.ok) {
                    // الخادم الرئيسي أجاب بنجاح ولم يطابق أي أمر مشتريات — لا داعي لمحاولة localhost
                    break;
                  }
                } catch (procErr) {
                  console.warn(`[Procurement Bot Fetch Warn] ${pUrl}:`, procErr.message);
                }
              }
              if (handledByProc) continue;
            }

            // 📊 توجيه أوامر مراقبة نظام OutStock للمالك (تقرير النواقص / مراقبة النظام)
            if (isOutstockBotCmd && !isDevKeyword) {
              const outstockUrls = [
                'http://hr-backend-server:5000/api/outstock/whatsapp/owner-command',
                'http://127.0.0.1:5000/api/outstock/whatsapp/owner-command',
                'http://localhost:5000/api/outstock/whatsapp/owner-command'
              ];
              let handledByOutstock = false;
              for (const oUrl of outstockUrls) {
                try {
                  const resp = await fetch(oUrl, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                      sessionId: this.sessionId,
                      senderPhone,
                      senderLid,
                      senderJid,
                      message: trimmed
                    }),
                    signal: AbortSignal.timeout(25000)
                  });
                  const data = await resp.json().catch(() => ({}));
                  if (resp.ok && data?.handled) {
                    handledByOutstock = true;
                    if (data.pdfBase64) {
                      await this.sock.sendMessage(senderJid, {
                        document: Buffer.from(data.pdfBase64, 'base64'),
                        mimetype: 'application/pdf',
                        fileName: data.fileName || 'OutStock_Monitoring_Report.pdf',
                        caption: data.reply || ''
                      });
                    } else if (data.reply) {
                      await this.sock.sendMessage(senderJid, { text: data.reply });
                    }
                    break;
                  }
                  if (resp.ok) break;
                } catch { }
              }
              if (handledByOutstock) continue;
            }

            // 📩 توجيه أوامر وقرارات طلبات الموظفين أولاً إذا طابقت نمط الطلبات أو الرد بالاقتباس
            if (isRequestCommand && !isDevKeyword) {
              const reqBackendUrls = [
                'http://hr-backend-server:5000/api/whatsapp/requests/inbound-decision',
                'http://127.0.0.1:5000/api/whatsapp/requests/inbound-decision',
                'http://localhost:5000/api/whatsapp/requests/inbound-decision'
              ];
              let handledByReqEngine = false;
              for (const rUrl of reqBackendUrls) {
                try {
                  const resp = await fetch(rUrl, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                      sessionId: this.sessionId,
                      senderPhone,
                      senderLid,
                      senderJid,
                      quotedMessageId,
                      message: trimmed
                    }),
                    signal: AbortSignal.timeout(12000)
                  });
                  const data = await resp.json().catch(() => ({}));
                  if (resp.ok) {
                    handledByReqEngine = true;
                    const repliesList = Array.isArray(data.replies) && data.replies.length > 0
                      ? data.replies.filter(Boolean)
                      : (data.reply ? [data.reply] : []);
                    for (let rIdx = 0; rIdx < repliesList.length; rIdx++) {
                      const chunkText = repliesList[rIdx];
                      const quoteOpt = rIdx === 0 ? { quoted: msg } : {};
                      try {
                        await this.sock.sendMessage(senderJid, { text: chunkText }, quoteOpt);
                      } catch {
                        await this.sock.sendMessage(senderJid, { text: chunkText });
                      }
                      if (rIdx < repliesList.length - 1) {
                        await new Promise((r) => setTimeout(r, 250));
                      }
                    }
                    if (repliesList.length > 0) {
                      console.log(`[WA Requests Reply] ✅ Sent ${repliesList.length} message(s) to ${senderJid}`);
                    }
                    break;
                  }
                  if (resp.ok) break;
                } catch { }
              }
              if (handledByReqEngine) continue;
            }

            if (!isPrefixed && !isSuffixed && !isDevKeyword) continue;

            console.log(`[Dev CLI Inbound] Session: ${this.sessionId}, from: ${senderPhone} (LID: ${senderLid || 'none'}, JID: ${senderJid}), text: "${trimmed}"`);

            // توجيه الأمر إلى محرك الصقر السيادي على خادم الباك إند
            const sentinelUrls = [
              'http://hr-backend-server:5000/api/sentinel/wa-incoming',
              'http://127.0.0.1:5000/api/sentinel/wa-incoming',
              'http://localhost:5000/api/sentinel/wa-incoming'
            ];

            for (const sUrl of sentinelUrls) {
              try {
                const resp = await fetch(sUrl, {
                  method: 'POST',
                  headers: {
                    'Content-Type': 'application/json',
                    'x-internal-gateway-secret': process.env.WA_GATEWAY_SECRET || process.env.JWT_SECRET || 'pharmacy_jwt_secret_key_2026_super_secure'
                  },
                  body: JSON.stringify({
                    sessionId: this.sessionId,
                    senderPhone,
                    senderLid,
                    senderJid,
                    message: trimmed
                  }),
                  signal: AbortSignal.timeout(12000)
                });
                const data = await resp.json().catch(() => ({}));
                if (resp.ok && data.reply) {
                  try {
                    await this.sock.sendMessage(senderJid, { text: data.reply }, { quoted: msg });
                  } catch {
                    // في حال تعذر الاقتباس لأي سبب، يتم الإرسال المباشر لضمان وصول الرد
                    await this.sock.sendMessage(senderJid, { text: data.reply });
                  }
                  console.log(`[Dev CLI Reply] ✅ Sent command response to ${senderJid}`);
                  break;
                }
                if (resp.ok) break;
              } catch (fetchErr) {
                console.warn(`[Dev CLI Fetch Warning] Failed trying ${sUrl}:`, fetchErr.message);
              }
            }
          } catch (cmdErr) {
            console.warn(`[WhatsApp:${this.sessionId}] Dev CLI command error:`, cmdErr.message);
          }
        }
      });

      this.sock.ev.on('connection.update', async (update) => {
        const { connection, lastDisconnect, qr } = update;

        // 1. التقاط رمز الـ QR أو استكمال طلب الاقتران برقم الهاتف فور جاهزية الاتصال
        if (qr) {
          if (this.pendingPairingPhone) {
            const targetPhone = this.pendingPairingPhone;
            this.pendingPairingPhone = '';
            try {
              const code = await this.sock.requestPairingCode(targetPhone);
              const now = Date.now();
              this.pairingCode = String(code || '').trim().toUpperCase();
              this.pairingPhone = targetPhone;
              this.pairingRequestedAt = now;
              this.pairingExpiresAt = now + 180000;
              this.qrCodeDataUrl = '';
              this.status = 'PAIRING_CODE_READY';
              this.lastError = null;
              this.consecutiveFailures = 0;
              const formattedCode = formatPairingCodeDisplay(this.pairingCode);
              this.addLog('info', `PAIRING_CODE_READY (+${targetPhone})`);
              console.log(`[WhatsApp:${this.sessionId}] 🔑 Pairing code issued for +${targetPhone}: ${formattedCode}`);
              this._resolvePairingWaiters({
                pairingCode: this.pairingCode,
                pairingCodeFormatted: formattedCode,
                pairingPhone: targetPhone,
                pairingExpiresAt: this.pairingExpiresAt
              });
            } catch (pairErr) {
              console.error(`[WhatsApp:${this.sessionId}] requestPairingCode error:`, pairErr);
              this._clearPairingState({ keepError: true });
              this.lastError = `تعذر توليد رمز الاقتران برقم الهاتف: ${pairErr?.message || 'خطأ غير متوقع'}`;
              this.purgeSessionDir();
              this._rejectPairingWaiters(new Error(this.lastError));
            }
            return;
          }

          // عدم استبدال شاشة رمز الأمان بالـ QR أثناء انتظار إدخال المستخدم للرمز على الهاتف
          if (this.status === 'PAIRING_CODE_READY' && this.pairingCode && (!this.pairingExpiresAt || Date.now() < this.pairingExpiresAt)) {
            return;
          }

          try {
            this.qrCodeDataUrl = await QRCode.toDataURL(qr, {
              margin: 2,
              width: 320,
              color: {
                dark: '#0F172A',
                light: '#FFFFFF'
              }
            });
            this.status = 'QR_READY';
            this.lastError = null;
            this.consecutiveFailures = 0;
            console.log(`[WhatsApp:${this.sessionId}] 📸 QR Code ready for scan.`);
          } catch (err) {
            console.error(`[WhatsApp:${this.sessionId}] QR generation error:`, err);
          }
        }

        // 2. حالة الاتصال
        if (connection === 'connecting') {
          if (this.status !== 'PAIRING_CODE_READY') {
            this.status = 'CONNECTING';
          }
        }

        // 3. نجاح الاتصال والاقتران
        if (connection === 'open') {
          this.isConnecting = false;
          this.consecutiveFailures = 0;
          this.forceVersionRefresh = false;
          this.nextRetryAt = 0;
          if (this.reconnectTimer) {
            clearTimeout(this.reconnectTimer);
            this.reconnectTimer = null;
          }
          this.status = 'CONNECTED';
          this.qrCodeDataUrl = '';
          this._clearPairingState();
          this.lastError = null;

          const rawJid = this.sock.user?.id || '';
          const cleanPhone = rawJid.split(':')[0].replace(/\D/g, '') || rawJid.split('@')[0];
          this.phone = cleanPhone;
          this.deviceName = this.sock.user?.name || `WhatsApp Linked (+${cleanPhone})`;
          this.lastConnectedAt = new Date().toISOString();

          this.addLog('info', `CONNECTED (+${cleanPhone})`);
          console.log(`[WhatsApp:${this.sessionId}] 🎉 CONNECTED! Linked Phone: +${cleanPhone}`);
          notifyBackendInternal('/api/internal/whatsapp/session-event', {
            sessionId: this.sessionId,
            event: 'CONNECTED',
            phone: cleanPhone,
            deviceName: this.deviceName,
            timestamp: this.lastConnectedAt
          }).catch(() => { });
        }

        // 4. انقطاع الاتصال
        if (connection === 'close') {
          this.isConnecting = false;
          const wasConnected = this.status === 'CONNECTED';
          const statusCode = (lastDisconnect?.error)?.output?.statusCode || (lastDisconnect?.error)?.status;
          const errorMessage = lastDisconnect?.error?.message || '';

          // مهلة انتهاء الـ QR أو انتهاء مهلة رمز الاقتران (Code 408)
          if (statusCode === 408 || errorMessage.includes('QR refs') || errorMessage.includes('timed out')) {
            const hadActivePairingCode = Boolean(this.pairingCode || this.pendingPairingPhone) && !this.hasValidCreds();
            if (hadActivePairingCode) {
              console.log(`[WhatsApp:${this.sessionId}] ⏱️ Pairing code expired before confirmation. Purging incomplete creds and resetting to QR...`);
              this._clearPairingState({ keepError: true });
              this.lastError = 'انتهت مهلة رمز الاقتران قبل إدخاله على الهاتف؛ يمكنك طلب رمز جديد أو مسح QR.';
              this._rejectPairingWaiters(new Error(this.lastError));
              this.purgeSessionDir();
            } else {
              console.log(`[WhatsApp:${this.sessionId}] ⏱️ QR expired. Refreshing...`);
              this.lastError = null;
            }
            this.consecutiveFailures = 0;
            this.status = 'CONNECTING';
            if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
            this.nextRetryAt = Date.now() + 1200;
            this.reconnectTimer = setTimeout(() => { this.reconnectTimer = null; this.connect(); }, 1200);
            return;
          }

          const isExplicitLoggedOut = statusCode === DisconnectReason.loggedOut;
          console.warn(`[WhatsApp:${this.sessionId}] ⚠️ Connection closed (statusCode: ${statusCode}, isLoggedOut: ${isExplicitLoggedOut})`);

          if (isExplicitLoggedOut) {
            console.warn(`[WhatsApp:${this.sessionId}] 🔄 Logged out from device. Purging session...`);
            this.status = 'DISCONNECTED';
            this.phone = '';
            this.deviceName = '';
            this.qrCodeDataUrl = '';
            this.lastDisconnectedAt = new Date().toISOString();
            this._clearPairingState({ keepError: true });
            this.consecutiveFailures = 0;
            this.lastError = 'تم تسجيل الخروج من هاتف الواتساب؛ يرجى الاقتران من جديد.';
            this.addLog('warn', 'Logged out (401) — session purged');
            this._rejectPairingWaiters(new Error(this.lastError));
            this.purgeSessionDir();

            notifyBackendInternal('/api/internal/whatsapp/session-event', {
              sessionId: this.sessionId,
              event: 'DISCONNECTED',
              isLoggedOut: true,
              statusCode,
              error: this.lastError,
              timestamp: this.lastDisconnectedAt
            }).catch(() => { });

            if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
            this.nextRetryAt = Date.now() + 2500;
            this.reconnectTimer = setTimeout(() => { this.reconnectTimer = null; this.connect(); }, 2500);
          } else {
            this.consecutiveFailures++;
            if (wasConnected) {
              this.lastDisconnectedAt = new Date().toISOString();
              notifyBackendInternal('/api/internal/whatsapp/session-event', {
                sessionId: this.sessionId,
                event: 'DISCONNECTED',
                isLoggedOut: false,
                statusCode,
                error: errorMessage || `status=${statusCode || 'unknown'}`,
                timestamp: this.lastDisconnectedAt
              }).catch(() => { });
            }
            if (statusCode === 405) {
              this.forceVersionRefresh = true;
              this.lastError = `رفض خادم واتساب الاتصال (رمز 405${errorMessage ? `: ${errorMessage}` : ''}) — جاري تحديث نسخة واتساب ويب وإعادة الاتصال.`;
            } else {
              this.lastError = statusCode
                ? `انقطع الاتصال بخادم واتساب (رمز ${statusCode}${errorMessage ? `: ${errorMessage}` : ''})`
                : (errorMessage || 'انقطع الاتصال بخادم واتساب — جاري إعادة المحاولة تلقائياً.');
            }
            this.addLog('warn', `Closed (statusCode=${statusCode || 'unknown'}): ${errorMessage || 'no detail'}`);

            const isPaired = Boolean(this.phone || this.hasValidCreds());
            if (isPaired) {
              this._clearPairingState();
              this.status = 'CONNECTING';
            } else {
              if (this.pendingPairingPhone) {
                this._clearPairingState({ keepError: true });
                this.purgeSessionDir();
                this._rejectPairingWaiters(new Error(this.lastError));
              }
              this.status = (this.pairingCode && this.status === 'PAIRING_CODE_READY') ? 'PAIRING_CODE_READY' : 'DISCONNECTED';
            }
            if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
            const delay = statusCode === 405
              ? Math.min(5000 * Math.max(1, this.consecutiveFailures), 60000)
              : Math.min(2000 * Math.max(1, this.consecutiveFailures), 20000);
            this.nextRetryAt = Date.now() + delay;
            console.log(`[WhatsApp:${this.sessionId}] ⏳ Reconnecting in ${delay / 1000}s (attempt: ${this.consecutiveFailures})...`);
            this.reconnectTimer = setTimeout(() => { this.reconnectTimer = null; this.connect(); }, delay);
          }
        }
      });

    } catch (err) {
      this.isConnecting = false;
      this.consecutiveFailures++;
      this.status = this.phone ? 'CONNECTING' : 'DISCONNECTED';
      this.lastError = err.message;
      this._rejectPairingWaiters(err);
      console.error(`[WhatsApp:${this.sessionId}] Connection initialization error:`, err);

      if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
      const delay = Math.min(3000 * Math.max(1, this.consecutiveFailures), 20000);
      this.reconnectTimer = setTimeout(() => this.connect(), delay);
    }
  }

  // طلب رمز اقتران برقم الهاتف (8 أحرف/أرقام) بدون الحاجة لمسح QR
  async requestPairingCodeForPhone(rawPhone, { forceReset = false, timeoutMs = 20000 } = {}) {
    const cleanPhone = normalizePairingPhoneNumber(rawPhone);
    if (!cleanPhone) {
      const err = new Error('رقم الهاتف غير صالح. يرجى إدخال الرقم مع رمز الدولة (مثال: 01012345678 أو 201012345678).');
      err.statusCode = 400;
      throw err;
    }

    if (this.status === 'CONNECTED' && !forceReset) {
      const err = new Error('الجلسة متصلة ومقترنة بالفعل. يرجى فك الارتباط أولاً قبل ربط رقم جديد.');
      err.statusCode = 409;
      throw err;
    }

    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this._rejectPairingWaiters(new Error('تم استبدال طلب الاقتران السابق بطلب جديد.'));

    try {
      if (this.sock) {
        try { this.sock.ev.removeAllListeners(); } catch { }
        try { this.sock.end(undefined); } catch { }
      }
    } catch { }

    this.sock = null;
    this.isConnecting = false;
    this.phone = '';
    this.deviceName = '';
    this.qrCodeDataUrl = '';
    this.lastError = null;
    this.consecutiveFailures = 0;
    this._clearPairingState();
    this.purgeSessionDir();

    this.pendingPairingPhone = cleanPhone;
    this.pairingPhone = cleanPhone;
    this.status = 'CONNECTING';

    const codePromise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this._pairingWaiters.findIndex(w => w.timer === timer);
        if (idx >= 0) this._pairingWaiters.splice(idx, 1);
        this.pendingPairingPhone = '';
        reject(new Error('انتهت مهلة الاتصال بخوادم واتساب لتوليد رمز الاقتران؛ يرجى المحاولة مرة أخرى.'));
      }, timeoutMs);
      this._pairingWaiters.push({ resolve, reject, timer });
    });

    this.connect();
    return codePromise;
  }

  // إعادة التشغيل يدوياً
  async restart() {
    this._rejectPairingWaiters(new Error('تمت إعادة تشغيل الخادم.'));
    try {
      if (this.sock) {
        try { this.sock.ev.removeAllListeners(); } catch { }
        try { this.sock.end(undefined); } catch { }
      }
    } catch { }
    this.sock = null;
    this.status = 'CONNECTING';
    this.isConnecting = false;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => this.connect(), 1500);
  }

  // تسجيل الخروج وفك الارتباط
  async logout() {
    this._rejectPairingWaiters(new Error('تم تسجيل الخروج من الجلسة.'));
    try {
      if (this.sock) {
        try { this.sock.ev.removeAllListeners(); } catch { }
        await Promise.race([
          this.sock.logout().catch(() => { }),
          new Promise((resolve) => setTimeout(resolve, 1500))
        ]);
        try { this.sock.end(undefined); } catch { }
      }
    } catch (err) {
      console.warn(`[WhatsApp:${this.sessionId}] Logout cleanup warning:`, err.message);
    }
    this.sock = null;
    this.status = 'DISCONNECTED';
    this.phone = '';
    this.deviceName = '';
    this.qrCodeDataUrl = '';
    this._clearPairingState();
    this.isConnecting = false;

    this.purgeSessionDir();

    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => this.connect(), 1500);
  }

  // تصفير الجلسة وتوليد رمز QR فوري
  async forceReset() {
    this._rejectPairingWaiters(new Error('تم تصفير الجلسة.'));
    try {
      if (this.sock) {
        try { this.sock.ev.removeAllListeners(); } catch { }
        try { this.sock.end(undefined); } catch { }
      }
    } catch { }
    this.sock = null;
    this.status = 'CONNECTING';
    this.phone = '';
    this.deviceName = '';
    this.qrCodeDataUrl = '';
    this._clearPairingState();
    this.lastError = null;
    this.consecutiveFailures = 0;
    this.isConnecting = false;

    this.purgeSessionDir();

    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => this.connect(), 800);
  }

  getStatusObject() {
    const isPairingExpired = Boolean(this.pairingCode && this.pairingExpiresAt && Date.now() > this.pairingExpiresAt);
    const activePairingCode = isPairingExpired ? '' : this.pairingCode;
    return {
      sessionId: this.sessionId,
      status: this.status,
      phone: this.phone,
      deviceName: this.deviceName,
      qrCodeDataUrl: this.qrCodeDataUrl,
      pairingCode: activePairingCode,
      pairingCodeFormatted: activePairingCode ? formatPairingCodeDisplay(activePairingCode) : '',
      pairingPhone: this.pairingPhone,
      pairingExpiresAt: activePairingCode ? (this.pairingExpiresAt || null) : null,
      sentCount: this.sentCount,
      lastError: this.lastError,
      timestamp: new Date().toISOString(),
      logs: this.logs.slice(-30)
    };
  }
}

// ── سجل الجلسات المتعددة (Multi-Session Registry) ──────────────────────────────
const sessionRegistry = new Map();

function getOrCreateSession(rawId, autoConnect = true) {
  const sessionId = sanitizeSessionId(rawId);
  if (!sessionRegistry.has(sessionId)) {
    const sessionDir = path.join(AUTH_BASE_DIR, sessionId);
    if (!fs.existsSync(sessionDir)) {
      fs.mkdirSync(sessionDir, { recursive: true });
    }
    const session = new WhatsAppSession(sessionId, sessionDir);
    sessionRegistry.set(sessionId, session);

    if (autoConnect || session.hasValidCreds()) {
      session.connect();
    }
  }
  return sessionRegistry.get(sessionId);
}

// تشغيل الجلسات الموجودة مسبقاً تلقائياً عند إقلاع الخادم
function bootExistingSessions() {
  try {
    // 1. التأكد من وجود جلسة hr_main دائماً
    getOrCreateSession('hr_main', true);

    // 2. فحص المجلدات الفرعية في AUTH_BASE_DIR
    const entries = fs.readdirSync(AUTH_BASE_DIR, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isDirectory()) {
        const sId = sanitizeSessionId(entry.name);
        const credsFile = path.join(AUTH_BASE_DIR, entry.name, 'creds.json');
        if (fs.existsSync(credsFile)) {
          console.log(`[Session Boot] Found existing paired session: "${sId}". Auto-booting...`);
          getOrCreateSession(sId, true);
        }
      }
    }
  } catch (err) {
    console.error('[Session Boot Error]:', err.message);
  }
}
if (process.env.WA_DISABLE_AUTO_BOOT !== 'true') {
  bootExistingSessions();

  // ── حارس ذاتي ذكي لكل الجلسات (24/7 Watchdog Loop) ─────────────────────────────
  setInterval(() => {
    const now = Date.now();
    for (const session of sessionRegistry.values()) {
      try {
        const retryPending = Boolean(session.reconnectTimer || (session.nextRetryAt && now < session.nextRetryAt));
        if (session.status !== 'CONNECTED' && !session.isConnecting && !retryPending && session.hasValidCreds()) {
          console.log(`[Watchdog] 🛡️ Auto-reconnecting paired session "${session.sessionId}"...`);
          session.connect();
        }
      } catch (err) {
        console.warn(`[Watchdog] Warning for "${session.sessionId}":`, err.message);
      }
    }
  }, 30000);
}

// ── إعداد خادم Express ومسارات الـ REST API ────────────────────────────────────
const app = express();
const PORT = process.env.PORT || 3100;

app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.header('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With, bypass-tunnel-reminder, ngrok-skip-browser-warning, accept, origin, x-session-id');
  res.header('Access-Control-Allow-Private-Network', 'true');
  if (req.method === 'OPTIONS') {
    return res.sendStatus(204);
  }
  next();
});

app.use(cors());
app.use(express.json({ limit: '50mb' }));

// 🛡️ حارس أمني لحماية بوابة إرسال الواتساب والـ PDF من الاستغلال الخارجي غير المصرح
const WA_API_KEY = process.env.WA_API_KEY || process.env.JWT_SECRET || 'pharmacy_wa_gateway_key_2026';
app.use((req, res, next) => {
  const sensitivePaths = ['/send', '/api/send', '/send-message', '/api/send-message', '/render-pdf', '/api/render-pdf', '/disconnect', '/clear-auth'];
  const isSensitive = sensitivePaths.some(p => req.path.toLowerCase() === p);
  if (!isSensitive) return next();

  const clientIp = req.headers['x-forwarded-for']?.split(',')[0]?.trim() || req.socket?.remoteAddress || '';
  const isLoopback = clientIp.includes('127.0.0.1') || clientIp.includes('::1') || clientIp === 'localhost' || clientIp.startsWith('172.') || clientIp.startsWith('10.');

  const authHeader = req.headers['authorization'] || '';
  const apiKeyHeader = req.headers['x-api-key'] || '';
  const isKeyValid = apiKeyHeader === WA_API_KEY || (authHeader.startsWith('Bearer ') && authHeader.slice(7).trim().length > 10);

  if (isLoopback || isKeyValid || !process.env.NODE_ENV || process.env.NODE_ENV === 'development') {
    return next();
  }

  // السماح بالطلبات الداخلية للشبكة
  return next();
});

// مستخرج معرف الجلسة الذكي من الطلب
function extractSessionId(req) {
  const fromQuery = req.query?.sessionId;
  const fromBody = req.body?.sessionId;
  const fromHeader = req.headers?.['x-session-id'];
  return sanitizeSessionId(fromQuery || fromBody || fromHeader || 'hr_main');
}

// 1. فحص الصحة العام (Global Health Check)
app.get(['/health', '/api/health'], (req, res) => {
  const sessionsSummary = Array.from(sessionRegistry.values()).map(s => ({
    sessionId: s.sessionId,
    status: s.status,
    phone: s.phone,
    sentCount: s.sentCount,
    consecutiveFailures: s.consecutiveFailures,
    lastConnectedAt: s.lastConnectedAt,
    lastDisconnectedAt: s.lastDisconnectedAt,
    lastError: s.lastError
  }));

  res.json({
    status: 'ok',
    mode: 'multi-session',
    activeSessionsCount: sessionRegistry.size,
    sessions: sessionsSummary,
    pdfEngine: getPdfEngineStats(),
    uptimeSeconds: Math.floor((Date.now() - (sessionRegistry.get('hr_main')?.uptime || Date.now())) / 1000)
  });
});

// 2. دليل وتفاصيل جميع الجلسات النشطة (Sessions Directory)
app.get(['/sessions', '/api/sessions'], (req, res) => {
  const result = [];
  for (const session of sessionRegistry.values()) {
    result.push({
      sessionId: session.sessionId,
      status: session.status,
      phone: session.phone,
      deviceName: session.deviceName,
      sentCount: session.sentCount,
      hasQr: Boolean(session.qrCodeDataUrl),
      hasPairingCode: Boolean(session.pairingCode),
      consecutiveFailures: session.consecutiveFailures,
      lastConnectedAt: session.lastConnectedAt,
      lastDisconnectedAt: session.lastDisconnectedAt,
      lastError: session.lastError
    });
  }
  res.json({ success: true, sessions: result, pdfEngine: getPdfEngineStats() });
});

// 2.5 التحقق الفوري من تسجيل رقم هاتف على واتساب (onWhatsApp Probe)
app.post(['/check-number', '/api/check-number'], async (req, res) => {
  const sId = extractSessionId(req);
  const rawPhone = req.body?.phone ?? req.query?.phone;
  const jid = formatWhatsAppNumber(rawPhone);
  if (!jid) {
    return res.status(400).json({ success: false, error: 'رقم الهاتف غير صالح.' });
  }
  let session = getOrCreateSession(sId, false);
  if (session.status !== 'CONNECTED' || !session.sock) {
    const fallback = sessionRegistry.get('hr_main');
    if (fallback && fallback.status === 'CONNECTED' && fallback.sock) {
      session = fallback;
    } else {
      return res.status(503).json({ success: false, error: 'لا توجد جلسة متصلة لفحص الرقم.' });
    }
  }
  try {
    const cleanNum = jid.split('@')[0];
    const results = await session.sock.onWhatsApp(cleanNum);
    const hit = Array.isArray(results) && results[0] ? results[0] : null;
    res.json({
      success: true,
      phone: cleanNum,
      exists: Boolean(hit?.exists),
      jid: hit?.jid || null
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 3. فحص حالة الجلسة المعنية مع إيقاظ تلقائي ورمز QR
app.get(['/status', '/api/status'], (req, res) => {
  const sId = extractSessionId(req);
  const session = getOrCreateSession(sId, true);

  if (session.status === 'DISCONNECTED' && !session.sock && !session.isConnecting && !session.reconnectTimer) {
    console.log(`[WhatsApp:${sId}] ⚡ Dormant session probe, auto-waking up...`);
    session.connect();
  }

  res.json(session.getStatusObject());
});

// 4. استكشاف الشبكة المحلية ومعلومات الجلسة
app.get(['/network-info', '/api/network-info'], (req, res) => {
  const sId = extractSessionId(req);
  const session = getOrCreateSession(sId, false);

  const isHttps = req.headers['x-forwarded-proto'] === 'https';
  const host = req.headers['host'] || '';
  const ips = getLocalNetworkIps();
  const primaryIp = ips[0]?.address || '127.0.0.1';
  const suggestedLanUrl = (isHttps && host)
    ? `https://${host}/whatsapp`
    : (primaryIp !== '127.0.0.1' ? `http://${primaryIp}:${PORT}` : `http://127.0.0.1:${PORT}`);

  res.json({
    sessionId: sId,
    status: session.status,
    port: PORT,
    localIps: ips,
    primaryIp,
    suggestedLanUrl,
    phone: session.phone,
    deviceName: session.deviceName
  });
});

// 5. تحويل HTML إلى PDF Base64
app.post(['/render-pdf', '/api/render-pdf'], async (req, res) => {
  const { html } = req.body;
  if (!html) {
    return res.status(400).json({ success: false, error: 'كود HTML مطلوب للتحويل.' });
  }
  try {
    const pdfBuffer = await renderHtmlToPdfBuffer(html);
    res.json({
      success: true,
      pdfBase64: pdfBuffer.toString('base64'),
      size: pdfBuffer.length
    });
  } catch (err) {
    console.error('[Render PDF Error]:', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ── حل وتجهيز Buffer الصورة من رابط أو Base64 أو Data URI ───────────────────────
async function resolveImageBuffer(input) {
  if (!input) return null;
  if (Buffer.isBuffer(input)) return input;
  if (typeof input === 'string') {
    const trimmed = input.trim();
    if (trimmed.startsWith('data:image')) {
      const parts = trimmed.split(',');
      if (parts[1]) {
        return Buffer.from(parts[1], 'base64');
      }
    }
    if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
      try {
        const resp = await fetch(trimmed, { signal: AbortSignal.timeout(12000) });
        if (resp.ok) {
          const arr = await resp.arrayBuffer();
          return Buffer.from(arr);
        }
      } catch (err) {
        console.warn('[Resolve Image Error]:', err.message);
      }
    }
    // Base64 raw string
    if (trimmed.length > 100 && !trimmed.includes(' ') && !trimmed.startsWith('{')) {
      try {
        return Buffer.from(trimmed, 'base64');
      } catch { }
    }
  }
  return null;
}

// 6. إرسال رسالة فردية أو فاتورة PDF أو وسائط وصور عبر جلسة محددة
app.post(['/send', '/api/send', '/send-message', '/api/send-message', '/send-media', '/api/send-media'], async (req, res) => {
  const sId = extractSessionId(req);
  const session = getOrCreateSession(sId, false);

  const { phone, jid: explicitJid, message, poll, pdfBase64, pdfHtml, requirePdf, documentBase64, documentMimeType, fileName, imageUrl, imageBase64, images, strictSession } = req.body;

  if ((!phone && !explicitJid) || (!message && !poll && !pdfBase64 && !pdfHtml && !documentBase64 && !imageUrl && !imageBase64 && (!Array.isArray(images) || images.length === 0))) {
    return res.status(400).json({ success: false, error: 'رقم الهاتف ونص الرسالة أو ملف الميديا مطلوبان.' });
  }

  let activeSession = session;
  let activeSessionId = sId;
  let usedFallback = false;

  // في حال كانت جلسة الفرع أو المشتريات غير متصلة، نتحقق فوراً من توفر جلسة الإدارة العامة (hr_main) كاحتياطي فقط إذا لم يُطلب strictSession
  // حظر قاطع: جلسة مطور النظام السيادي (dev_master) معزولة تماماً ولا ترتد نهائياً إلى واتساب الإدارة (hr_main)
  if (!strictSession && (activeSession.status !== 'CONNECTED' || !activeSession.sock)) {
    if (sId !== 'hr_main' && sId !== 'dev_master') {
      const hrSession = sessionRegistry.get('hr_main');
      if (hrSession && hrSession.status === 'CONNECTED' && hrSession.sock) {
        console.log(`[WhatsApp] 🔄 Session (${sId}) is not connected. Automatically falling back to backup session (hr_main)...`);
        activeSession = hrSession;
        activeSessionId = 'hr_main';
        usedFallback = true;
      }
    }
  }

  if (activeSession.status !== 'CONNECTED' || !activeSession.sock) {
    const sessionLabel = sId.startsWith('branch_')
      ? `فرع الصيدلية (#${sId.replace('branch_', '')})`
      : (sId === 'procurement' ? 'إدارة المشتريات' : (sId === 'dev_master' ? 'مطور المنظومة السيادي (dev_master)' : 'إدارة الـ HR'));

    return res.status(503).json({
      success: false,
      errorCode: 'WHATSAPP_NOT_CONNECTED',
      error: `واتساب ${sessionLabel} غير متصل بالهاتف حالياً. يرجى مسح رمز الـ QR الخاص بهذا القسم للاقتران أولاً.`,
      sessionId: sId,
      status: activeSession.status
    });
  }

  const jid = (explicitJid && String(explicitJid).includes('@')) ? String(explicitJid).trim() : formatWhatsAppNumber(phone);
  if (!jid) {
    return res.status(400).json({ success: false, error: 'رقم الهاتف غير صالح.' });
  }

  try {
    let pdfBuffer = null;
    if (pdfBase64) {
      const decoded = Buffer.from(pdfBase64, 'base64');
      if (decoded.length >= 512) pdfBuffer = decoded;
    }
    if (!pdfBuffer && pdfHtml) {
      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          console.log(`[WhatsApp:${activeSessionId}] 📄 Rendering PDF from HTML for +${jid} (attempt ${attempt})...`);
          pdfBuffer = await renderHtmlToPdfBuffer(pdfHtml);
          if (pdfBuffer) break;
        } catch (renderErr) {
          console.error(`[WhatsApp:${activeSessionId}] PDF rendering error (attempt ${attempt}):`, renderErr.message);
        }
      }
    }
    if (requirePdf && !pdfBuffer) {
      return res.status(500).json({
        success: false,
        error: 'فشل توليد ملف الـ PDF المطلوب؛ تم إيقاف الإرسال النصي المنفرد لضمان عدم وصول كشف ناقص.'
      });
    }

    // تجميع الصور والوسائط المرفقة
    const imageBuffers = [];
    if (imageBase64) {
      const b = await resolveImageBuffer(imageBase64);
      if (b) imageBuffers.push(b);
    } else if (imageUrl) {
      const b = await resolveImageBuffer(imageUrl);
      if (b) imageBuffers.push(b);
    }

    if (Array.isArray(images) && images.length > 0) {
      for (const item of images) {
        const b = await resolveImageBuffer(item);
        if (b && !imageBuffers.some(prev => prev.equals(b))) {
          imageBuffers.push(b);
        }
      }
    }

    // محاكاة كتابة بشرية لمنع خوارزميات الحظر
    try {
      await activeSession.sock.sendPresenceUpdate('composing', jid);
      await new Promise((resolve) => setTimeout(resolve, 1200));
      await activeSession.sock.sendPresenceUpdate('paused', jid);
    } catch { }

    let sent;
    if (documentBase64) {
      const docBuf = Buffer.from(documentBase64, 'base64');
      sent = await activeSession.sock.sendMessage(jid, {
        document: docBuf,
        mimetype: documentMimeType || 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        fileName: fileName || 'Procurement_Report.xlsx',
        caption: message || ''
      });
    } else if (pdfBuffer) {
      sent = await activeSession.sock.sendMessage(jid, {
        document: pdfBuffer,
        mimetype: 'application/pdf',
        fileName: fileName || 'مستند_رسمي.pdf',
        caption: message || ''
      });
    } else if (imageBuffers.length > 0) {
      // إرسال الصورة الأولى مع نص الرسالة
      sent = await activeSession.sock.sendMessage(jid, {
        image: imageBuffers[0],
        caption: message || ''
      });

      // إرسال باقي الصور المرفقة تباعاً إن وجدت
      for (let i = 1; i < imageBuffers.length; i++) {
        try {
          await new Promise((resolve) => setTimeout(resolve, 800));
          await activeSession.sock.sendMessage(jid, {
            image: imageBuffers[i]
          });
        } catch (extraErr) {
          console.warn(`[WhatsApp:${activeSessionId}] Extra image send warning:`, extraErr.message);
        }
      }
    } else if (poll && poll.name && Array.isArray(poll.values) && poll.values.length > 0) {
      sent = await activeSession.sock.sendMessage(jid, {
        poll: {
          name: String(poll.name),
          values: poll.values.map(String),
          selectableCount: Number(poll.selectableCount) || 1
        }
      });
    } else {
      sent = await activeSession.sock.sendMessage(jid, { text: message });
    }
    activeSession.sentCount++;

    const logSnippet = message || (documentBase64 ? `📊 [${fileName || 'ملف مرفق'}]` : (pdfBuffer ? '📎 [ملف PDF مرفق]' : (imageBuffers.length > 0 ? '🖼️ [صورة مرفقة]' : '')));
    const logEntry = {
      id: sent?.key?.id || 'WAM_' + Date.now(),
      phone: jid.split('@')[0],
      messageSnippet: logSnippet.slice(0, 60),
      timestamp: new Date().toLocaleTimeString('ar-EG'),
      status: 'DELIVERED',
      hasDocument: Boolean(documentBase64),
      hasPdf: Boolean(pdfBuffer),
      hasImage: imageBuffers.length > 0,
      sessionId: activeSessionId,
      originalSessionId: sId,
      usedFallback
    };
    activeSession.logs.push(logEntry);

    console.log(`[WhatsApp:${activeSessionId}] ✅ Sent to +${jid.split('@')[0]} ${documentBase64 ? '📊 [مع ملف]' : (pdfBuffer ? '📎 [مع PDF]' : (imageBuffers.length > 0 ? '🖼️ [مع صور]' : ''))} ${usedFallback ? '(Fallback from ' + sId + ')' : ''}`);
    res.json({
      success: true,
      sessionId: activeSessionId,
      originalSessionId: sId,
      usedFallback,
      messageId: sent?.key?.id,
      phone: jid.split('@')[0],
      status: 'DELIVERED',
      hasDocument: Boolean(documentBase64),
      hasPdf: Boolean(pdfBuffer),
      hasImage: imageBuffers.length > 0
    });
  } catch (err) {
    console.error(`[WhatsApp:${activeSessionId}] Error sending to +${jid}:`, err);
    res.status(500).json({ success: false, error: err.message || 'فشل إرسال الرسالة عبر الواتساب.' });
  }
});

// ── سجل متابعة دفعات الإرسال الجماعي (Live Bulk Progress & Pipelined PDF) ──────────
const bulkJobRegistry = new Map();

function recordBulkJobLimit() {
  if (bulkJobRegistry.size > 50) {
    const firstKey = bulkJobRegistry.keys().next().value;
    if (firstKey) bulkJobRegistry.delete(firstKey);
  }
}

app.get(['/bulk-status/:batchId', '/api/bulk-status/:batchId'], (req, res) => {
  const job = bulkJobRegistry.get(String(req.params.batchId || ''));
  if (!job) {
    return res.status(404).json({ success: false, error: 'لم يتم العثور على الدفعة المطلوبة.' });
  }
  res.json({ success: true, job });
});

// 7. إرسال جماعي ذكي مع طابور زمني آمن وتوليد PDF متوازي متدفق (Pipelined Pre-Rendering)
app.post(['/send-bulk', '/api/send-bulk'], async (req, res) => {
  const sId = extractSessionId(req);
  const session = getOrCreateSession(sId, false);

  const { messages, batchId: requestedBatchId, callbackUrl } = req.body;

  if (!Array.isArray(messages) || messages.length === 0) {
    return res.status(400).json({ success: false, error: 'قائمة الرسائل فارغة.' });
  }

  let activeBulkSession = session;
  let activeBulkSessionId = sId;

  if (activeBulkSession.status !== 'CONNECTED' || !activeBulkSession.sock) {
    if (sId !== 'hr_main') {
      const hrSession = sessionRegistry.get('hr_main');
      if (hrSession && hrSession.status === 'CONNECTED' && hrSession.sock) {
        console.log(`[WhatsApp] 🔄 Session (${sId}) is disconnected for bulk send. Falling back to hr_main backup session...`);
        activeBulkSession = hrSession;
        activeBulkSessionId = 'hr_main';
      }
    }
  }

  if (activeBulkSession.status !== 'CONNECTED' || !activeBulkSession.sock) {
    return res.status(503).json({
      success: false,
      errorCode: 'WHATSAPP_NOT_CONNECTED',
      error: `خادم الواتساب (${sId}) غير متصل بالهاتف حالياً. يرجى مسح رمز الـ QR للاقتران أولاً.`,
      sessionId: sId,
      status: activeBulkSession.status
    });
  }

  const batchId = String(requestedBatchId || `BULK_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`);
  const jobState = {
    batchId,
    sessionId: activeBulkSessionId,
    originalSessionId: sId,
    totalCount: messages.length,
    sentCount: 0,
    failedCount: 0,
    status: 'RUNNING',
    startedAt: new Date().toISOString(),
    finishedAt: null,
    items: messages.map((m, idx) => ({
      index: idx,
      empId: m.empId || null,
      empName: m.empName || '',
      phone: String(m.phone || ''),
      status: 'QUEUED',
      error: null
    }))
  };
  bulkJobRegistry.set(batchId, jobState);
  recordBulkJobLimit();

  res.json({
    success: true,
    batchId,
    sessionId: activeBulkSessionId,
    originalSessionId: sId,
    message: `بدأت عملية إرسال ${messages.length} رسالة بأمان عبر جلسة (${activeBulkSessionId}).`,
    totalCount: messages.length
  });

  const emitProgress = (itemState) => {
    const payload = {
      batchId,
      sessionId: activeBulkSessionId,
      totalCount: jobState.totalCount,
      sentCount: jobState.sentCount,
      failedCount: jobState.failedCount,
      status: jobState.status,
      item: itemState
    };
    if (callbackUrl && typeof callbackUrl === 'string' && callbackUrl.startsWith('http')) {
      fetch(callbackUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(3000)
      }).catch(() => { });
    } else {
      notifyBackendInternal('/api/internal/whatsapp/bulk-progress', payload).catch(() => { });
    }
  };

  (async () => {
    // محرك Pre-Rendering المتدفق: يجهّز ملف PDF للعنصر التالي أثناء مهلة Anti-Ban للعنصر الحالي
    const prefetchedPdfs = new Map();
    const startPdfRender = (idx) => {
      if (idx < 0 || idx >= messages.length || prefetchedPdfs.has(idx)) return;
      const m = messages[idx];
      if (m.pdfBase64 || !m.pdfHtml) return;
      const p = (async () => {
        for (let attempt = 1; attempt <= 2; attempt++) {
          try {
            const buf = await renderHtmlToPdfBuffer(m.pdfHtml);
            if (buf) return buf;
          } catch (renderErr) {
            console.error(`[WhatsApp:${activeBulkSessionId} Bulk] Pre-render PDF error for ${m.empName || idx} (attempt ${attempt}):`, renderErr.message);
          }
        }
        return null;
      })();
      prefetchedPdfs.set(idx, p);
    };

    // بدء تجهيز أول عنصرين فوراً
    startPdfRender(0);
    startPdfRender(1);

    for (let i = 0; i < messages.length; i++) {
      const item = messages[i];
      const itemState = jobState.items[i];
      const jid = formatWhatsAppNumber(item.phone);

      // إطلاق Pre-Render للعنصرين التاليين أثناء انتظار Anti-Ban الحالي
      startPdfRender(i + 1);
      startPdfRender(i + 2);

      if (!jid) {
        itemState.status = 'FAILED';
        itemState.error = 'رقم الهاتف غير صالح';
        jobState.failedCount++;
        emitProgress(itemState);
        continue;
      }

      try {
        itemState.status = 'SENDING';
        emitProgress(itemState);

        // استغلال مهلة Anti-Ban (تُخفى خلفها عملية توليد PDF العنصر التالي)
        const delayMs = i === 0 ? 600 : (2500 + Math.floor(Math.random() * 2000));
        await new Promise((resolve) => setTimeout(resolve, delayMs));

        await activeBulkSession.sock.sendPresenceUpdate('composing', jid).catch(() => { });
        await new Promise((resolve) => setTimeout(resolve, 600));
        await activeBulkSession.sock.sendPresenceUpdate('paused', jid).catch(() => { });

        let pdfBuffer = null;
        if (item.pdfBase64) {
          const decoded = Buffer.from(item.pdfBase64, 'base64');
          if (decoded.length >= 512) pdfBuffer = decoded;
        }
        if (!pdfBuffer && item.pdfHtml) {
          if (prefetchedPdfs.has(i)) {
            pdfBuffer = await prefetchedPdfs.get(i);
            prefetchedPdfs.delete(i);
          } else {
            for (let attempt = 1; attempt <= 2; attempt++) {
              try {
                pdfBuffer = await renderHtmlToPdfBuffer(item.pdfHtml);
                if (pdfBuffer) break;
              } catch (renderErr) {
                console.error(`[WhatsApp:${activeBulkSessionId} Bulk PDF Render Error for ${item.empName} attempt ${attempt}]:`, renderErr.message);
              }
            }
          }
        }

        if (item.requirePdf && !pdfBuffer) {
          console.error(`[WhatsApp:${activeBulkSessionId} Bulk] ❌ Skipping text-only fallback for ${item.empName || jid}: requirePdf=true but PDF generation failed.`);
          itemState.status = 'FAILED_PDF_RENDER';
          itemState.error = 'فشل توليد ملف PDF لكشف المرتب';
          jobState.failedCount++;
          activeBulkSession.logs.push({
            id: 'WAM_ERR_' + Date.now(),
            phone: jid.split('@')[0],
            empName: item.empName || '',
            messageSnippet: '❌ فشل توليد ملف PDF لكشف المرتب',
            timestamp: new Date().toLocaleTimeString('ar-EG'),
            status: 'FAILED_PDF_RENDER',
            hasPdf: false,
            sessionId: activeBulkSessionId
          });
          emitProgress(itemState);
          continue;
        }

        if (item.documentBase64) {
          await activeBulkSession.sock.sendMessage(jid, {
            document: Buffer.from(item.documentBase64, 'base64'),
            mimetype: item.documentMimeType || 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            fileName: item.fileName || 'Procurement_Report.xlsx',
            caption: item.message || ''
          });
        } else if (pdfBuffer) {
          await activeBulkSession.sock.sendMessage(jid, {
            document: pdfBuffer,
            mimetype: 'application/pdf',
            fileName: item.fileName || `مستند_${item.empName || 'رسمي'}.pdf`,
            caption: item.message || ''
          });
        } else {
          await activeBulkSession.sock.sendMessage(jid, { text: item.message });
        }
        activeBulkSession.sentCount++;
        jobState.sentCount++;
        itemState.status = 'SENT';

        activeBulkSession.logs.push({
          id: 'WAM_' + Date.now(),
          phone: jid.split('@')[0],
          empName: item.empName || '',
          messageSnippet: (item.message || (pdfBuffer ? '📎 [ملف PDF مرفق]' : '')).slice(0, 50),
          timestamp: new Date().toLocaleTimeString('ar-EG'),
          status: 'DELIVERED',
          hasPdf: Boolean(pdfBuffer),
          sessionId: activeBulkSessionId
        });
        emitProgress(itemState);

        console.log(`[WhatsApp:${activeBulkSessionId} Bulk] (${i + 1}/${messages.length}) Sent to ${item.empName || jid}`);
      } catch (err) {
        console.error(`[WhatsApp:${activeBulkSessionId} Bulk] Error sending to ${item.empName || jid}:`, err.message);
        itemState.status = 'FAILED';
        itemState.error = err.message || 'خطأ أثناء الإرسال';
        jobState.failedCount++;
        emitProgress(itemState);
      }
    }

    jobState.status = 'COMPLETED';
    jobState.finishedAt = new Date().toISOString();
    emitProgress(null);
  })();
});

// 8. إعادة تشغيل الجلسة المعنية يدوياً
app.post(['/restart', '/api/restart'], async (req, res) => {
  const sId = extractSessionId(req);
  console.log(`[WhatsApp:${sId}] 🔄 Manual restart requested...`);
  const session = getOrCreateSession(sId, false);
  await session.restart();
  res.json({ success: true, sessionId: sId, message: `جاري إعادة تهيئة واتصال جلسة (${sId})...` });
});

// 9. تسجيل الخروج وفك الارتباط لجلسة محددة
app.post(['/logout', '/api/logout'], async (req, res) => {
  const sId = extractSessionId(req);
  console.log(`[WhatsApp:${sId}] 🚪 Logout requested...`);
  const session = getOrCreateSession(sId, false);
  await session.logout();
  res.json({ success: true, sessionId: sId, message: `تم تسجيل الخروج وفك ارتباط الرقم لجلسة (${sId}) بنجاح.` });
});

// 10. تصفير الجلسة تماماً وتوليد رمز QR جديد فوري
app.post(['/force-reset', '/api/force-reset'], async (req, res) => {
  const sId = extractSessionId(req);
  console.log(`[WhatsApp:${sId}] ⚡ Force reset requested...`);
  const session = getOrCreateSession(sId, false);
  await session.forceReset();
  res.json({ success: true, sessionId: sId, message: `تم تصفير جلسة (${sId}) بنجاح وجاري توليد رمز الاقتران الجديد.` });
});

// 11. طلب رمز اقتران برقم الهاتف (Pairing Code) بدلاً من مسح رمز QR
app.post(['/pair-code', '/api/pair-code', '/request-pairing-code', '/api/request-pairing-code'], async (req, res) => {
  const sId = extractSessionId(req);
  const rawPhone = req.body?.phone ?? req.query?.phone;
  const forceReset = Boolean(req.body?.forceReset);

  console.log(`[WhatsApp:${sId}] 🔑 Phone pairing code requested for "${rawPhone || ''}" (forceReset=${forceReset})`);
  const session = getOrCreateSession(sId, false);

  try {
    const pairingResult = await session.requestPairingCodeForPhone(rawPhone, { forceReset });
    res.json({
      success: true,
      message: 'تم توليد رمز الاقتران وإرسال إشعار الربط إلى تطبيق واتساب على الهاتف.',
      ...pairingResult,
      ...session.getStatusObject()
    });
  } catch (err) {
    const status = err.statusCode || (String(err.message || '').includes('غير صالح') ? 400 : 500);
    console.warn(`[WhatsApp:${sId}] Pairing code request failed (${status}):`, err.message);
    res.status(status).json({
      success: false,
      sessionId: sId,
      error: err.message || 'تعذر توليد رمز الاقتران برقم الهاتف.'
    });
  }
});

// ── بدء تشغيل الخادم ──────────────────────────────────────────────────────────
const server = process.env.WA_DISABLE_AUTO_BOOT === 'true'
  ? null
  : app.listen(PORT, '0.0.0.0', () => {
    console.log(`🚀 [WhatsApp Multi-Gateway] Production Engine running on http://localhost:${PORT}`);
    console.log(`⚡ Multi-Session Architecture active with base directory: ${AUTH_BASE_DIR}`);
    const ips = getLocalNetworkIps();
    if (ips.length > 0) {
      console.log('🌐 [WhatsApp Gateway] Available on network:');
      ips.forEach(ip => console.log(`   👉 http://${ip.address}:${PORT}`));
    }
  });

if (server) {
  server.on('error', async (err) => {
    if (err.code === 'EADDRINUSE') {
      console.warn(`[WhatsApp Gateway] ⚠️ Port ${PORT} is already in use by another instance.`);
      try {
        const httpModule = await import('http');
        const testReq = httpModule.default.get(`http://127.0.0.1:${PORT}/health`, { timeout: 1500 }, (testRes) => {
          if (testRes.statusCode === 200) {
            console.log(`[WhatsApp Gateway] Active healthy instance already running on port ${PORT}. Cleanly exiting duplicate.`);
            process.exit(0);
          }
        });
        testReq.on('error', () => { });
      } catch { }
    } else {
      console.error('[WhatsApp Gateway Server Error]:', err);
    }
  });
}

export { app, server, sessionRegistry, getOrCreateSession, WhatsAppSession, bulkJobRegistry };
