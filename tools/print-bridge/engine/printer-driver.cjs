/**
 * printer-driver.cjs
 * محرك الطباعة المزدوج (Dual Thermal Printer Driver):
 *  1. windows_silent: طباعة صامتة عبر تعريف ويندوز (BrowserWindow.webContents.print)
 *  2. raw_escpos: تحويل الإيصال لـ Raster Bitmap وإرسال أوامر Raw ESC/POS مباشرة
 *     عبر Windows Raw Spooler (winspool.Drv) أو شبكة TCP/IP (منفذ 9100)
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const { spawn } = require('child_process');
const { encodeBgraToEscPosRaster } = require('./escpos-raster.cjs');

let BrowserWindowRef = null;
try {
  BrowserWindowRef = require('electron').BrowserWindow;
} catch {
  BrowserWindowRef = null;
}

class PersistentRawSpooler {
  constructor(scriptPath) {
    this.scriptPath = scriptPath || path.join(__dirname, 'raw-spooler.ps1');
    this.proc = null;
    this.readyPromise = null;
    this.pendingQueue = [];
    this.stdoutBuffer = '';
  }

  ensureStarted() {
    if (this.proc && !this.proc.killed && this.readyPromise) {
      return this.readyPromise;
    }

    this.readyPromise = new Promise((resolve, reject) => {
      const child = spawn(
        'powershell.exe',
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', this.scriptPath],
        {
          windowsHide: true,
          stdio: ['pipe', 'pipe', 'pipe']
        }
      );

      this.proc = child;
      this.stdoutBuffer = '';
      let isReady = false;

      const failAll = (errMsg) => {
        if (!isReady) {
          isReady = true;
          reject(new Error(errMsg));
        }
        while (this.pendingQueue.length > 0) {
          const item = this.pendingQueue.shift();
          item.reject(new Error(errMsg));
        }
        this.proc = null;
        this.readyPromise = null;
      };

      child.stdout.on('data', (chunk) => {
        this.stdoutBuffer += chunk.toString('utf8');
        let idx;
        while ((idx = this.stdoutBuffer.indexOf('\n')) !== -1) {
          const line = this.stdoutBuffer.slice(0, idx).trim();
          this.stdoutBuffer = this.stdoutBuffer.slice(idx + 1);
          if (!line) continue;
          try {
            const msg = JSON.parse(line);
            if (msg.ready && !isReady) {
              isReady = true;
              resolve();
              continue;
            }
            const job = this.pendingQueue.shift();
            if (job) {
              if (msg.ok) job.resolve(true);
              else job.reject(new Error(msg.error || 'فشل إرسال البيانات للطابعة عبر Winspool'));
            }
          } catch {
            // تجاهل أي سطر غير JSON
          }
        }
      });

      child.stderr.on('data', (chunk) => {
        const text = chunk.toString('utf8').trim();
        if (text && !isReady) {
          failAll(`PowerShell Spooler Error: ${text}`);
        }
      });

      child.on('exit', (code) => {
        failAll(`توقف معالج Winspool (Code ${code})`);
      });

      setTimeout(() => {
        if (!isReady) failAll('انتهت مهلة تهيئة معالج الطباعة الخام في ويندوز');
      }, 15000);
    });

    return this.readyPromise;
  }

  async sendRaw(printerName, rawBuffer, docName = 'PharmaReceipt') {
    if (!printerName) {
      throw new Error('يرجى اختيار اسم الطابعة أولاً لإرسال أوامر Raw ESC/POS');
    }
    await this.ensureStarted();
    return new Promise((resolve, reject) => {
      this.pendingQueue.push({ resolve, reject });
      const payload = JSON.stringify({
        printerName,
        docName,
        dataBase64: rawBuffer.toString('base64')
      });
      this.proc.stdin.write(`${payload}\n`, 'utf8');
    });
  }

  dispose() {
    if (this.proc && !this.proc.killed) {
      try {
        this.proc.kill();
      } catch { }
    }
    this.proc = null;
    this.readyPromise = null;
  }
}

const rawSpooler = new PersistentRawSpooler();

function sendRawViaTcp(ip, port, rawBuffer, timeoutMs = 4500) {
  return new Promise((resolve, reject) => {
    const socket = new net.Socket();
    let settled = false;
    const finish = (err) => {
      if (settled) return;
      settled = true;
      try { socket.destroy(); } catch { }
      if (err) reject(err);
      else resolve(true);
    };

    socket.setTimeout(timeoutMs);
    socket.on('timeout', () => finish(new Error(`انتهت مهلة الاتصال بالطابعة الشبكية ${ip}:${port}`)));
    socket.on('error', (err) => finish(new Error(`تعذر الاتصال بالطابعة الشبكية ${ip}:${port}: ${err.message}`)));
    socket.connect(Number(port) || 9100, ip, () => {
      socket.write(rawBuffer, () => {
        socket.end(() => finish(null));
      });
    });
  });
}

const VIRTUAL_PRINTER_RE = /anydesk|microsoft print to pdf|xps document writer|onenote|fax|pdfcreator|cutepdf|foxit.*pdf|adobe pdf|bullzip|dopdf|nitro pdf|pdf24|send to onenote/i;
const VIRTUAL_PORT_RE = /^(AD_Port|PORTPROMPT:|SHRFAX:|NUL:|FILE:)$/i;
const THERMAL_HINT_RE = /xprinter|xp-?\d|epson|tm-?\w+|bixolon|rongta|pos-?\d*|thermal|80mm|58mm|star\s|tsp|zebra|gprinter|sewoo|citizen|tsc|cashier|receipt/i;

function classifyPrinter(p = {}) {
  const name = String(p.name || '').trim();
  const driver = String(p.driverName || p.description || '').trim();
  const port = String(p.portName || '').trim();
  const combined = `${name} ${driver} ${port}`;

  const isVirtual = VIRTUAL_PRINTER_RE.test(combined) || VIRTUAL_PORT_RE.test(port);
  const isSharedLan = name.startsWith('\\\\') || port.startsWith('\\\\');
  const isNetworkIp = /^\d+\.\d+\.\d+\.\d+$/.test(port) || /^IP_\d+\.\d+\.\d+\.\d+/i.test(port) || /^WSD-/i.test(port);
  const isThermal = !isVirtual && (THERMAL_HINT_RE.test(combined) || /^USB\d+/i.test(port) || /^COM\d+/i.test(port));

  let score = 0;
  if (!isVirtual) score += 100;
  if (isThermal) score += 40;
  if (p.isDefault && !isVirtual) score += 30;
  if (isSharedLan || isNetworkIp) score += 20;
  if (p.isOffline) score -= 25;
  if (isVirtual) score -= 100;

  return {
    name,
    displayName: p.displayName || name,
    driverName: driver,
    portName: port,
    description: p.description || (driver || port ? `${driver}${port ? ` (${port})` : ''}`.trim() : ''),
    status: p.status ?? 'Normal',
    isDefault: Boolean(p.isDefault),
    isVirtual,
    isPhysical: !isVirtual,
    isThermal,
    isSharedLan,
    isNetworkIp,
    isOffline: Boolean(p.isOffline),
    priorityScore: score
  };
}

function queryWindowsPrintersPowershell() {
  return new Promise((resolve) => {
    const psCmd =
      'Get-CimInstance Win32_Printer | Select-Object Name,DriverName,PortName,Default,Shared,ShareName,WorkOffline,PrinterStatus | ConvertTo-Json -Compress';
    const child = spawn('powershell.exe', ['-NoProfile', '-Command', psCmd], { windowsHide: true });
    let out = '';
    const killTimer = setTimeout(() => {
      try { child.kill(); } catch { }
      resolve([]);
    }, 3200);
    child.stdout.on('data', (d) => { out += d.toString('utf8'); });
    child.on('close', () => {
      clearTimeout(killTimer);
      try {
        const parsed = JSON.parse(out.trim() || '[]');
        const arr = Array.isArray(parsed) ? parsed : [parsed];
        resolve(arr.filter((x) => x && x.Name).map((x) => ({
          name: String(x.Name),
          displayName: String(x.Name),
          driverName: String(x.DriverName || ''),
          portName: String(x.PortName || ''),
          status: x.WorkOffline ? 'Offline' : (x.PrinterStatus ?? 'Normal'),
          isDefault: Boolean(x.Default),
          isOffline: Boolean(x.WorkOffline)
        })));
      } catch {
        resolve([]);
      }
    });
  });
}

async function listWindowsPrinters(referenceWindow) {
  const byName = new Map();

  if (referenceWindow && !referenceWindow.isDestroyed() && referenceWindow.webContents?.getPrintersAsync) {
    try {
      const electronPrinters = await Promise.race([
        referenceWindow.webContents.getPrintersAsync(),
        new Promise((resolve) => setTimeout(() => resolve([]), 2200))
      ]);
      for (const p of electronPrinters || []) {
        if (!p?.name) continue;
        byName.set(p.name, {
          name: p.name,
          displayName: p.displayName || p.name,
          description: p.description || '',
          status: p.status,
          isDefault: Boolean(p.isDefault)
        });
      }
    } catch { }
  }

  // إثراء البيانات بتفاصيل المنفذ والتعريف (PortName & DriverName) من ويندوز
  const psPrinters = await queryWindowsPrintersPowershell();
  for (const p of psPrinters) {
    const prev = byName.get(p.name) || {};
    byName.set(p.name, {
      ...prev,
      ...p,
      isDefault: Boolean(p.isDefault || prev.isDefault)
    });
  }

  return Array.from(byName.values())
    .map((p) => classifyPrinter(p))
    .sort((a, b) => b.priorityScore - a.priorityScore || a.name.localeCompare(b.name));
}

function getLocalLanSubnets() {
  const ifaces = os.networkInterfaces();
  const subnets = new Set();
  for (const [name, addrs] of Object.entries(ifaces)) {
    const low = String(name || '').toLowerCase();
    if (/virtual|vmware|vbox|hyper-v|vethernet|loopback|tailscale|zerotier/.test(low)) continue;
    for (const addr of addrs || []) {
      if (addr.family === 'IPv4' && !addr.internal) {
        const parts = addr.address.split('.');
        if (parts.length === 4) {
          subnets.add({ base: `${parts[0]}.${parts[1]}.${parts[2]}`, selfIp: addr.address });
        }
      }
    }
  }
  return Array.from(subnets);
}

function probeTcpPort(ip, port, timeoutMs = 450) {
  return new Promise((resolve) => {
    const sock = new net.Socket();
    let settled = false;
    const done = (open) => {
      if (settled) return;
      settled = true;
      try { sock.destroy(); } catch { }
      resolve(open);
    };
    sock.setTimeout(timeoutMs);
    sock.on('connect', () => done(true));
    sock.on('timeout', () => done(false));
    sock.on('error', () => done(false));
    sock.connect(port, ip);
  });
}

function discoverSharedLanPrintersViaNetView() {
  return new Promise((resolve) => {
    const child = spawn('cmd.exe', ['/c', 'net view'], { windowsHide: true });
    let out = '';
    const timer = setTimeout(() => {
      try { child.kill(); } catch { }
      resolve([]);
    }, 4000);

    child.stdout.on('data', (d) => { out += d.toString('utf8'); });
    child.on('close', async () => {
      clearTimeout(timer);
      const hosts = [];
      for (const line of out.split(/\r?\n/)) {
        const m = line.match(/^\\\\([^\s\\]+)/);
        if (m && m[1]) hosts.push(m[1].trim());
      }

      const selfHost = os.hostname().toUpperCase();
      const results = [];
      await Promise.all(
        hosts.filter((h) => h.toUpperCase() !== selfHost).slice(0, 12).map((host) => new Promise((resHost) => {
          const c2 = spawn('cmd.exe', ['/c', `net view \\\\${host}`], { windowsHide: true });
          let out2 = '';
          const t2 = setTimeout(() => { try { c2.kill(); } catch { } resHost(); }, 2500);
          c2.stdout.on('data', (d) => { out2 += d.toString('utf8'); });
          c2.on('close', () => {
            clearTimeout(t2);
            for (const line of out2.split(/\r?\n/)) {
              if (/\bPrint\b|طابعة/i.test(line)) {
                const shareName = line.split(/\s{2,}/)[0]?.trim();
                if (shareName) {
                  results.push({
                    type: 'shared',
                    host,
                    shareName,
                    uncPath: `\\\\${host}\\${shareName}`,
                    label: `${shareName} على جهاز ${host}`
                  });
                }
              }
            }
            resHost();
          });
        }))
      );
      resolve(results);
    });
  });
}

/**
 * استكشاف طابعات الشبكة الحرارية (TCP 9100) والطابعات المشتركة على أجهزة كمبيوتر أخرى بالشبكة
 */
async function discoverLanPrinters() {
  const discovered = [];
  const subnets = getLocalLanSubnets();

  const tcpScanPromise = (async () => {
    for (const sub of subnets.slice(0, 2)) {
      const ips = [];
      for (let i = 1; i <= 254; i++) {
        const candidate = `${sub.base}.${i}`;
        if (candidate !== sub.selfIp) ips.push(candidate);
      }
      const BATCH = 36;
      for (let i = 0; i < ips.length; i += BATCH) {
        const slice = ips.slice(i, i + BATCH);
        const hits = await Promise.all(
          slice.map(async (ip) => ((await probeTcpPort(ip, 9100, 420)) ? ip : null))
        );
        for (const ip of hits) {
          if (ip) {
            discovered.push({
              type: 'network',
              ip,
              port: 9100,
              label: `طابعة حرارية شبكية (${ip}:9100)`
            });
          }
        }
      }
    }
  })();

  const [_, sharedPrinters] = await Promise.all([
    tcpScanPromise,
    discoverSharedLanPrintersViaNetView()
  ]);

  return [...discovered, ...sharedPrinters];
}

function connectSharedPrinter(uncPath) {
  return new Promise((resolve) => {
    const clean = String(uncPath || '').trim();
    if (!clean.startsWith('\\\\')) {
      return resolve({ success: false, error: 'مسار الطابعة المشتركة غير صالح' });
    }
    const safePs = clean.replace(/'/g, "''");
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-Command', `Add-Printer -ConnectionName '${safePs}'`],
      { windowsHide: true }
    );
    let errText = '';
    child.stderr.on('data', (d) => { errText += d.toString('utf8'); });
    child.on('close', (code) => {
      if (code === 0) resolve({ success: true, uncPath: clean });
      else resolve({ success: false, error: errText.trim() || `تعذر ربط الطابعة المشتركة (Code ${code})` });
    });
  });
}

async function renderHtmlInHiddenWindow(html, { widthPx, offscreen = false }) {
  if (!BrowserWindowRef) {
    throw new Error('Electron BrowserWindow غير متاح خارج بيئة التطبيق');
  }
  const tmpFile = path.join(
    os.tmpdir(),
    `pharma_receipt_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.html`
  );
  fs.writeFileSync(tmpFile, html, 'utf8');

  const win = new BrowserWindowRef({
    show: false,
    width: widthPx,
    height: 700,
    useContentSize: true,
    enableLargerThanScreen: true,
    backgroundColor: '#ffffff',
    webPreferences: {
      offscreen,
      nodeIntegration: false,
      contextIsolation: true
    }
  });

  try {
    await win.loadFile(tmpFile);
    await new Promise((r) => setTimeout(r, 120));
    const measuredHeight = await win.webContents.executeJavaScript(
      'Math.max(document.body.scrollHeight, document.documentElement.scrollHeight, 120)'
    );
    const clampedHeight = Math.min(9000, Math.max(140, Math.ceil(Number(measuredHeight) || 400) + 12));
    win.setContentSize(widthPx, clampedHeight);
    await new Promise((r) => setTimeout(r, 90));
    return { win, heightPx: clampedHeight, cleanup: () => {
      try { if (!win.isDestroyed()) win.destroy(); } catch { }
      try { if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile); } catch { }
    } };
  } catch (err) {
    try { if (!win.isDestroyed()) win.destroy(); } catch { }
    try { if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile); } catch { }
    throw err;
  }
}

async function printViaWindowsSilent(html, options = {}) {
  const {
    printerName = '',
    paperWidth = '80mm'
  } = options;
  const is58 = String(paperWidth) === '58mm';
  const cssWidthPx = is58 ? 220 : 302;
  const widthMicrons = is58 ? 58000 : 80000;

  const { win, heightPx, cleanup } = await renderHtmlInHiddenWindow(html, {
    widthPx: cssWidthPx,
    offscreen: false
  });

  try {
    const heightMicrons = Math.max(60000, Math.ceil((heightPx / 96) * 25400) + 8000);
    await new Promise((resolve, reject) => {
      const printOpts = {
        silent: true,
        printBackground: true,
        margins: { marginType: 'none' },
        pageSize: {
          width: widthMicrons,
          height: heightMicrons
        }
      };
      if (printerName) {
        printOpts.deviceName = printerName;
      }
      win.webContents.print(printOpts, (success, failureReason) => {
        if (!success) {
          reject(new Error(failureReason || 'فشلت الطباعة الصامتة عبر ويندوز'));
        } else {
          resolve(true);
        }
      });
    });
    return {
      success: true,
      mode: 'windows_silent',
      printerName: printerName || 'Default Windows Printer'
    };
  } finally {
    cleanup();
  }
}

async function printViaRawEscPos(html, options = {}) {
  const {
    printerTargetType = 'windows',
    printerName = '',
    networkIp = '',
    networkPort = 9100,
    paperWidth = '80mm',
    autoCut = true,
    openDrawer = false,
    docName = 'PharmaReceipt'
  } = options;

  const is58 = String(paperWidth) === '58mm';
  const targetPxWidth = is58 ? 384 : 576;

  const { win, cleanup } = await renderHtmlInHiddenWindow(html, {
    widthPx: targetPxWidth,
    offscreen: true
  });

  let rawBuffer;
  try {
    const img = await win.webContents.capturePage();
    const scaled = img.resize({ width: targetPxWidth, quality: 'best' });
    const size = scaled.getSize();
    const bitmap = scaled.toBitmap();
    rawBuffer = encodeBgraToEscPosRaster(bitmap, size.width, size.height, {
      targetWidthPx: targetPxWidth,
      autoCut: Boolean(autoCut),
      openDrawer: Boolean(openDrawer)
    });
  } finally {
    cleanup();
  }

  if (printerTargetType === 'network' || (networkIp && !printerName)) {
    const ip = String(networkIp || '').trim();
    if (!ip) throw new Error('يرجى إدخال عنوان IP الطابعة الشبكية (منفذ 9100)');
    await sendRawViaTcp(ip, Number(networkPort) || 9100, rawBuffer);
    return {
      success: true,
      mode: 'raw_escpos',
      printerName: `tcp://${ip}:${Number(networkPort) || 9100}`,
      bytesSent: rawBuffer.length
    };
  }

  await rawSpooler.sendRaw(printerName, rawBuffer, docName);
  return {
    success: true,
    mode: 'raw_escpos',
    printerName,
    bytesSent: rawBuffer.length
  };
}

/**
 * تنفيذ الطباعة باستخدام الوضع المحدد في الإعدادات
 */
async function executePrintHtml(html, settings = {}, meta = {}) {
  const mode = settings.printMode === 'raw_escpos' ? 'raw_escpos' : 'windows_silent';
  if (mode === 'raw_escpos') {
    return printViaRawEscPos(html, {
      printerTargetType: settings.printerTargetType || 'windows',
      printerName: settings.printerName || '',
      networkIp: settings.networkIp || '',
      networkPort: settings.networkPort || 9100,
      paperWidth: settings.paperWidth || '80mm',
      autoCut: settings.autoCut !== false,
      openDrawer: Boolean(settings.openDrawer),
      docName: meta.docName || 'PharmaReceipt'
    });
  }
  return printViaWindowsSilent(html, {
    printerName: settings.printerName || '',
    paperWidth: settings.paperWidth || '80mm'
  });
}

module.exports = {
  executePrintHtml,
  listWindowsPrinters,
  classifyPrinter,
  discoverLanPrinters,
  connectSharedPrinter,
  rawSpooler,
  sendRawViaTcp
};
