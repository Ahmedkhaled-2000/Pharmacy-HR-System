/**
 * bridge-daemon.cjs
 * المحرك الرئيسي لجسر طباعة الكاشير (Pharma Print Bridge Daemon):
 *  - خادم HTTP محلي فائق السرعة لاستقبال أوامر الطباعة على الشبكة المحلية (LAN)
 *  - مستجيب اكتشاف تلقائي UDP Broadcast (Zero-Config Wi-Fi Discovery)
 *  - عميل ترحيل سحابي (Cloud Relay: SSE Live Stream + Pending Fallback + Ack)
 *  - طابور طباعة متسلسل مضاد للتكرار (Idempotent Serial Print Queue)
 */

const EventEmitter = require('events');
const http = require('http');
const https = require('https');
const dgram = require('dgram');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { URL } = require('url');
const { buildThermalReceiptHtml } = require('./receipt-renderer.cjs');

let PACKAGE_VERSION = '1.0.2';
try {
  PACKAGE_VERSION = require('../package.json').version || '1.0.2';
} catch { }

const ADMIN_PASS_SHA256 = crypto.createHash('sha256').update('Ahmed2806', 'utf8').digest();

function generateRandomPin() {
  return String(crypto.randomInt(100000, 999999));
}

function generateSecretHex(bytes = 16) {
  return crypto.randomBytes(bytes).toString('hex');
}

function safeTimingEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function compareSemver(a, b) {
  const pa = String(a || '0.0.0').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '0.0.0').split('.').map((n) => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i++) {
    const va = pa[i] || 0;
    const vb = pb[i] || 0;
    if (va > vb) return 1;
    if (va < vb) return -1;
  }
  return 0;
}

function getPreferredLanIp() {
  const ifaces = os.networkInterfaces();
  const candidates = [];
  for (const [name, addrs] of Object.entries(ifaces)) {
    const lowName = String(name || '').toLowerCase();
    if (
      lowName.includes('virtual') ||
      lowName.includes('vmware') ||
      lowName.includes('vbox') ||
      lowName.includes('hyper-v') ||
      lowName.includes('vethernet') ||
      lowName.includes('loopback') ||
      lowName.includes('tailscale') ||
      lowName.includes('zerotier')
    ) {
      continue;
    }
    for (const addr of addrs || []) {
      if (addr.family === 'IPv4' && !addr.internal) {
        let score = 1;
        if (addr.address.startsWith('192.168.')) score = 3;
        else if (addr.address.startsWith('10.')) score = 2;
        if (lowName.includes('wi-fi') || lowName.includes('wifi') || lowName.includes('wlan') || lowName.includes('ethernet')) {
          score += 2;
        }
        candidates.push({ ip: addr.address, name, score });
      }
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  return candidates[0]?.ip || '127.0.0.1';
}

class BridgeDaemon extends EventEmitter {
  constructor(configPath, options = {}) {
    super();
    this.configPath = configPath || path.join(__dirname, '..', 'print-bridge-settings.json');
    this.historyPath = options.historyPath || path.join(path.dirname(this.configPath), 'print-bridge-history.json');
    this.appRootDir = options.appRootDir || path.join(__dirname, '..');
    this.appVersion = options.appVersion || PACKAGE_VERSION;
    this.printExecutor = options.printExecutor || null;
    this.printersProvider = options.printersProvider || null;
    this.networkPrintersProvider = options.networkPrintersProvider || null;

    this.settings = this.loadSettings();
    this.history = this.loadHistory();
    this.logs = [];
    this.jobQueue = [];
    this.isProcessingQueue = false;
    this.printers = [];
    this.discoveredLanPrinters = [];

    this.httpServer = null;
    this.udpServer = null;
    this.sseReq = null;
    this.sseRetryTimer = null;
    this.registerTimer = null;
    this.pendingPollTimer = null;
    this.otaBootTimer = null;
    this.otaIntervalTimer = null;
    this.sseBackoffMs = 1000;
    this.isStopping = false;
    this._isUpdating = false;

    this.state = {
      appVersion: this.appVersion,
      deviceName: os.hostname(),
      localIp: getPreferredLanIp(),
      lanServer: { running: false, port: this.settings.port, error: null },
      cloudRelay: {
        enabled: this.settings.cloudRelayEnabled !== false,
        connected: false,
        lastRegisteredAt: null,
        lastSyncAt: null,
        lastError: null
      },
      printer: {
        name: this.settings.printerName || '',
        mode: this.settings.printMode || 'windows_silent',
        hasPhysicalPrinter: false,
        onlyVirtualDetected: false,
        lastPrintedAt: null,
        lastError: null
      },
      update: {
        status: 'idle',
        currentVersion: this.appVersion,
        latestVersion: this.appVersion,
        message: `الإصدار v${this.appVersion}`,
        lastCheckedAt: null
      },
      stats: {
        totalPrinted: this.history.filter((h) => h.status === 'printed').length,
        totalFailed: this.history.filter((h) => h.status === 'failed').length,
        queueLength: 0
      }
    };
  }

  loadSettings() {
    const defaults = {
      bridgeId: `pb_${crypto.randomBytes(6).toString('hex')}`,
      bridgeSecret: generateSecretHex(16),
      pairingPin: generateRandomPin(),
      port: 9191,
      discoveryPort: 9192,
      companyId: 'default',
      branchId: 'default_branch',
      branchName: 'الفرع الرئيسي',
      pharmacyName: 'مجموعة صيدليات مداواة',
      serverUrl: 'https://pharmasystem.net',
      cloudRelayEnabled: true,
      printMode: 'windows_silent', // 'windows_silent' | 'raw_escpos'
      paperWidth: '80mm', // '80mm' | '58mm'
      dualCopy: true,
      autoCut: true,
      openDrawer: false,
      printerTargetType: 'windows', // 'windows' | 'network'
      printerName: '',
      networkIp: '',
      networkPort: 9100,
      autoStartWithWindows: true,
      minimizeToTray: true,
      showNotifications: true,
      autoUpdate: true
    };

    try {
      if (fs.existsSync(this.configPath)) {
        const raw = JSON.parse(fs.readFileSync(this.configPath, 'utf8'));
        const merged = { ...defaults, ...raw };
        if (!merged.bridgeId) merged.bridgeId = defaults.bridgeId;
        if (!merged.bridgeSecret) merged.bridgeSecret = defaults.bridgeSecret;
        if (!merged.pairingPin) merged.pairingPin = defaults.pairingPin;
        return merged;
      }
    } catch { }

    this.saveSettingsToDisk(defaults);
    return defaults;
  }

  saveSettingsToDisk(nextSettings) {
    try {
      const dir = path.dirname(this.configPath);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(this.configPath, JSON.stringify(nextSettings, null, 2), 'utf8');
    } catch { }
  }

  loadHistory() {
    try {
      if (fs.existsSync(this.historyPath)) {
        const parsed = JSON.parse(fs.readFileSync(this.historyPath, 'utf8'));
        if (Array.isArray(parsed)) return parsed.slice(0, 120);
      }
    } catch { }
    return [];
  }

  saveHistoryToDisk() {
    try {
      const dir = path.dirname(this.historyPath);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(this.historyPath, JSON.stringify(this.history.slice(0, 120), null, 2), 'utf8');
    } catch { }
  }

  log(level, message, details = '') {
    const entry = {
      id: `log_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      timestamp: new Date().toISOString(),
      level,
      message,
      details
    };
    this.logs.unshift(entry);
    if (this.logs.length > 150) this.logs.length = 150;
    this.emit('log', entry);
  }

  emitState() {
    this.state.localIp = getPreferredLanIp();
    this.state.stats = {
      totalPrinted: this.history.filter((h) => h.status === 'printed').length,
      totalFailed: this.history.filter((h) => h.status === 'failed').length,
      queueLength: this.jobQueue.length
    };
    this.state.printer.name =
      this.settings.printerTargetType === 'network' && this.settings.networkIp
        ? `tcp://${this.settings.networkIp}:${this.settings.networkPort || 9100}`
        : (this.settings.printerName || 'الطابعة الافتراضية');
    this.state.printer.mode = this.settings.printMode || 'windows_silent';
    this.emit('state', this.getFullSnapshot());
  }

  getPairingPayload() {
    const localIp = getPreferredLanIp();
    return {
      v: 1,
      type: 'pharma_print_bridge',
      bridgeId: this.settings.bridgeId,
      branchId: this.settings.branchId,
      branchName: this.settings.branchName,
      deviceName: os.hostname(),
      ip: localIp,
      port: Number(this.settings.port) || 9191,
      secret: this.settings.bridgeSecret,
      printerName: this.state.printer.name,
      printMode: this.settings.printMode,
      paperWidth: this.settings.paperWidth,
      printers: (this.printers || []).slice(0, 12).map((p) => p.name)
    };
  }

  getFullSnapshot() {
    return {
      settings: { ...this.settings },
      state: { ...this.state },
      pairing: this.getPairingPayload(),
      printers: this.printers,
      discoveredLanPrinters: this.discoveredLanPrinters,
      history: this.history.slice(0, 40).map((h) => ({
        jobId: h.jobId,
        source: h.source,
        jobType: h.jobType,
        orderNumber: h.orderNumber,
        customerName: h.customerName,
        requestedBy: h.requestedBy,
        status: h.status,
        printMode: h.printMode,
        printerName: h.printerName,
        errorMessage: h.errorMessage,
        createdAt: h.createdAt,
        completedAt: h.completedAt
      })),
      logs: this.logs.slice(0, 80)
    };
  }

  async refreshPrinters() {
    if (typeof this.printersProvider === 'function') {
      try {
        const list = await Promise.race([
          Promise.resolve(this.printersProvider()),
          new Promise((resolve) => setTimeout(() => resolve(null), 4000))
        ]);
        if (Array.isArray(list)) {
          this.printers = list;
        }
        const physicalPrinters = this.printers.filter((p) => p && !p.isVirtual);
        this.state.printer.hasPhysicalPrinter = physicalPrinters.length > 0;
        this.state.printer.onlyVirtualDetected = this.printers.length > 0 && physicalPrinters.length === 0;

        // لا نختار الطابعات الوهمية (مثل AnyDesk Printer) تلقائياً أبداً إذا وُجدت طابعة حقيقية
        const currentObj = this.printers.find((p) => p.name === this.settings.printerName);
        if (physicalPrinters.length > 0 && (!this.settings.printerName || currentObj?.isVirtual)) {
          const preferred = physicalPrinters.find((p) => p.isDefault) || physicalPrinters[0];
          if (preferred?.name) {
            this.settings.printerName = preferred.name;
            this.saveSettingsToDisk(this.settings);
            this.log('success', `تم التعرف تلقائياً على طابعة الكاشير: ${preferred.name}`);
          }
        } else if (physicalPrinters.length === 0 && currentObj?.isVirtual && /anydesk/i.test(currentObj.name)) {
          // تنظيف الاختيار التلقائي الخاطئ لطابعة AnyDesk إذا لم يربطها المستخدم يدوياً بوجود طابعة حقيقية
          this.settings.printerName = '';
          this.saveSettingsToDisk(this.settings);
        }
      } catch { }
    }
    this.emitState();
    return this.printers;
  }

  async discoverNetworkPrinters() {
    if (typeof this.networkPrintersProvider !== 'function') {
      return [];
    }
    this.log('info', 'جاري البحث عن طابعات الشبكة والطابعات المشتركة على الأجهزة الأخرى...');
    try {
      const list = await this.networkPrintersProvider();
      this.discoveredLanPrinters = Array.isArray(list) ? list : [];
      this.log(
        this.discoveredLanPrinters.length > 0 ? 'success' : 'warn',
        this.discoveredLanPrinters.length > 0
          ? `تم اكتشاف ${this.discoveredLanPrinters.length} طابعة على الشبكة المحلية`
          : 'لم يتم العثور على طابعات شبكية (9100) أو طابعات مشتركة على أجهزة أخرى'
      );
      this.emitState();
      return this.discoveredLanPrinters;
    } catch (err) {
      this.log('error', 'خطأ أثناء استكشاف طابعات الشبكة', err.message);
      return [];
    }
  }

  updateSettings(patch = {}) {
    const prevPort = Number(this.settings.port) || 9191;
    const prevServerUrl = this.settings.serverUrl;
    const prevCloudEnabled = this.settings.cloudRelayEnabled !== false;
    const prevBranchId = this.settings.branchId;

    this.settings = {
      ...this.settings,
      ...patch,
      port: Number(patch.port ?? this.settings.port) || 9191,
      discoveryPort: Number(patch.discoveryPort ?? this.settings.discoveryPort) || 9192,
      networkPort: Number(patch.networkPort ?? this.settings.networkPort) || 9100
    };
    this.saveSettingsToDisk(this.settings);
    this.log('info', 'تم تحديث وحفظ إعدادات جسر الطباعة بنجاح');

    if (this.settings.port !== prevPort && this.httpServer) {
      this.restartLanServer().catch((e) => this.log('error', 'فشل إعادة تشغيل الخادم المحلي', e.message));
    }
    if (
      this.settings.serverUrl !== prevServerUrl ||
      (this.settings.cloudRelayEnabled !== false) !== prevCloudEnabled ||
      this.settings.branchId !== prevBranchId
    ) {
      this.restartCloudRelay();
    } else {
      this.registerWithCloud().catch(() => {});
    }

    this.emitState();
    return this.settings;
  }

  regenerateCredentials() {
    this.settings.bridgeSecret = generateSecretHex(16);
    this.settings.pairingPin = generateRandomPin();
    this.saveSettingsToDisk(this.settings);
    this.log('warn', 'تم توليد رمز أمان وPIN اقتران جديد — يرجى مسح الـ QR من الهواتف لإعادة الربط');
    this.registerWithCloud().catch(() => {});
    this.emitState();
    return this.getPairingPayload();
  }

  async start() {
    this.isStopping = false;
    await this.startLanServer();
    await this.startUdpDiscovery();
    this.startCloudRelay();
    this.startOtaScheduler();
    this.refreshPrinters().catch(() => {});
    this.emitState();
  }

  async stop() {
    this.isStopping = true;
    this.stopOtaScheduler();
    this.stopCloudRelay();
    if (this.udpServer) {
      try { this.udpServer.close(); } catch { }
      this.udpServer = null;
    }
    if (this.httpServer) {
      await new Promise((resolve) => {
        try {
          this.httpServer.close(() => resolve());
        } catch {
          resolve();
        }
      });
      this.httpServer = null;
    }
  }

  // ── 1. خادم LAN HTTP المحلي ─────────────────────────────────────────────────
  async restartLanServer() {
    if (this.httpServer) {
      await new Promise((resolve) => {
        try { this.httpServer.close(() => resolve()); } catch { resolve(); }
      });
      this.httpServer = null;
    }
    return this.startLanServer();
  }

  startLanServer() {
    const port = Number(this.settings.port) || 9191;
    return new Promise((resolve) => {
      const server = http.createServer((req, res) => this.handleHttpRequest(req, res));
      server.on('error', (err) => {
        this.state.lanServer = { running: false, port, error: err.message };
        this.log('error', `تعذر تشغيل خادم الشبكة المحلية على المنفذ ${port}`, err.message);
        this.emitState();
        resolve(false);
      });
      server.listen(port, '0.0.0.0', () => {
        this.httpServer = server;
        this.state.lanServer = { running: true, port, error: null };
        this.log('success', `خادم الطباعة المحلي جاهز على http://${getPreferredLanIp()}:${port}`);
        this.emitState();
        resolve(true);
      });
    });
  }

  readJsonBody(req) {
    return new Promise((resolve, reject) => {
      let raw = '';
      let bytes = 0;
      req.on('data', (chunk) => {
        bytes += chunk.length;
        if (bytes > 5 * 1024 * 1024) {
          reject(new Error('حجم طلب الطباعة كبير جداً'));
          req.destroy();
          return;
        }
        raw += chunk.toString('utf8');
      });
      req.on('end', () => {
        if (!raw.trim()) return resolve({});
        try {
          resolve(JSON.parse(raw));
        } catch {
          reject(new Error('تنسيق JSON غير صالح'));
        }
      });
      req.on('error', reject);
    });
  }

  sendJson(res, statusCode, obj) {
    res.writeHead(statusCode, {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, X-Bridge-Token, X-Bridge-Secret'
    });
    res.end(JSON.stringify(obj));
  }

  async handleHttpRequest(req, res) {
    if (req.method === 'OPTIONS') {
      return this.sendJson(res, 200, { ok: true });
    }

    const reqUrl = new URL(req.url || '/', 'http://localhost');
    const pathname = reqUrl.pathname;

    if (req.method === 'GET' && pathname === '/health') {
      return this.sendJson(res, 200, {
        success: true,
        type: 'pharma_print_bridge',
        version: this.appVersion,
        bridgeId: this.settings.bridgeId,
        branchId: this.settings.branchId,
        branchName: this.settings.branchName,
        deviceName: os.hostname(),
        ip: getPreferredLanIp(),
        port: Number(this.settings.port) || 9191,
        printerName: this.state.printer.name,
        printMode: this.settings.printMode,
        paperWidth: this.settings.paperWidth,
        printers: (this.printers || []).slice(0, 20).map((p) => ({
          name: p.name,
          displayName: p.displayName || p.name,
          isDefault: Boolean(p.isDefault)
        }))
      });
    }

    if (req.method === 'GET' && pathname === '/printers') {
      const token = String(
        req.headers['x-bridge-token'] || req.headers['x-bridge-secret'] || ''
      ).trim();
      if (!safeTimingEqual(token, String(this.settings.bridgeSecret))) {
        return this.sendJson(res, 401, { success: false, error: 'غير مصرح' });
      }
      await this.refreshPrinters();
      return this.sendJson(res, 200, {
        success: true,
        activePrinterName: this.state.printer.name,
        printers: (this.printers || []).map((p) => ({
          name: p.name,
          displayName: p.displayName || p.name,
          isDefault: Boolean(p.isDefault)
        }))
      });
    }

    if (req.method === 'POST' && pathname === '/pair') {
      try {
        const body = await this.readJsonBody(req);
        const pin = String(body.pin || '').trim();
        if (!safeTimingEqual(pin, String(this.settings.pairingPin))) {
          return this.sendJson(res, 403, { success: false, error: 'رمز الاقتران (PIN) غير صحيح' });
        }
        this.log('success', `تم اقتران هاتف جديد بنجاح عبر PIN (${body.deviceName || 'Android'})`);
        return this.sendJson(res, 200, {
          success: true,
          pairing: this.getPairingPayload()
        });
      } catch (err) {
        return this.sendJson(res, 400, { success: false, error: err.message });
      }
    }

    if (req.method === 'POST' && pathname === '/print') {
      const token = String(
        req.headers['x-bridge-token'] || req.headers['x-bridge-secret'] || ''
      ).trim();

      if (!safeTimingEqual(token, String(this.settings.bridgeSecret))) {
        this.log('warn', 'تم رفض محاولة طباعة محلية برمز أمان غير صالح');
        return this.sendJson(res, 401, {
          success: false,
          error: 'رمز أمان الجسر غير صالح — يرجى إعادة مسح QR من شاشة الكمبيوتر'
        });
      }

      try {
        const body = await this.readJsonBody(req);
        const jobId = String(body.jobId || body.id || `lan_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`).trim();
        const result = await this.enqueuePrintJob({
          jobId,
          source: 'LAN',
          jobType: body.jobType || 'order_receipt',
          payload: body.payload || body,
          targetPrinterName: body.targetPrinterName || body.payload?.targetPrinterName || null,
          targetPrinterType: body.targetPrinterType || body.payload?.targetPrinterType || null,
          targetNetworkIp: body.targetNetworkIp || body.payload?.targetNetworkIp || null,
          targetNetworkPort: body.targetNetworkPort || body.payload?.targetNetworkPort || null,
          targetPrintMode: body.targetPrintMode || body.payload?.targetPrintMode || null,
          targetPaperWidth: body.targetPaperWidth || body.payload?.targetPaperWidth || null,
          requestedBy: body.requestedByName || body.requestedBy || 'تطبيق الأندرويد'
        });

        return this.sendJson(res, result.success ? 200 : 500, result);
      } catch (err) {
        return this.sendJson(res, 400, { success: false, error: err.message });
      }
    }

    return this.sendJson(res, 404, { success: false, error: 'Endpoint not found' });
  }

  // ── 2. مستجيب الاكتشاف التلقائي على الواي فاي (UDP Discovery) ──────────────
  startUdpDiscovery() {
    const discoveryPort = Number(this.settings.discoveryPort) || 9192;
    return new Promise((resolve) => {
      try {
        const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
        sock.on('error', (err) => {
          this.log('warn', `تعذر فتح منفذ الاكتشاف UDP ${discoveryPort}`, err.message);
          resolve(false);
        });
        sock.on('message', (msg, rinfo) => {
          const text = msg.toString('utf8').trim();
          if (text === 'PHARMA_PRINT_DISCOVER' || text.startsWith('PHARMA_PRINT_DISCOVER')) {
            const reply = JSON.stringify({
              type: 'PHARMA_PRINT_BRIDGE',
              version: this.appVersion,
              bridgeId: this.settings.bridgeId,
              branchId: this.settings.branchId,
              branchName: this.settings.branchName,
              deviceName: os.hostname(),
              ip: getPreferredLanIp(),
              port: Number(this.settings.port) || 9191,
              printerName: this.state.printer.name,
              printMode: this.settings.printMode,
              paperWidth: this.settings.paperWidth,
              printers: (this.printers || []).slice(0, 10).map((p) => p.name)
            });
            const buf = Buffer.from(reply, 'utf8');
            try {
              if (this.udpServer) {
                sock.send(buf, 0, buf.length, rinfo.port, rinfo.address, () => {});
              }
            } catch { }
          }
        });
        sock.bind(discoveryPort, '0.0.0.0', () => {
          try { sock.setBroadcast(true); } catch { }
          this.udpServer = sock;
          resolve(true);
        });
      } catch (err) {
        this.log('warn', 'تعذر تشغيل UDP Discovery', err.message);
        resolve(false);
      }
    });
  }

  // ── 3. طابور الطباعة المتسلسل ومضاد التكرار ────────────────────────────────
  enqueuePrintJob(jobInput) {
    const jobId = String(jobInput.jobId || '').trim();
    const existing = this.history.find((h) => h.jobId === jobId && h.status === 'printed');
    if (existing && !jobInput.forceReprint) {
      this.log('info', `تم تجاهل طلب طباعة مكرر (${jobId}) حفاظاً على الورق`);
      return Promise.resolve({
        success: true,
        deduplicated: true,
        jobId,
        status: 'printed',
        printerName: existing.printerName,
        mode: existing.printMode
      });
    }

    return new Promise((resolve) => {
      this.jobQueue.push({ ...jobInput, jobId, resolve });
      this.emitState();
      this.processQueue();
    });
  }

  async processQueue() {
    if (this.isProcessingQueue) return;
    this.isProcessingQueue = true;

    while (this.jobQueue.length > 0) {
      const item = this.jobQueue.shift();
      this.emitState();
      const result = await this.executeSinglePrintJob(item);
      item.resolve(result);
      this.emitState();
    }

    this.isProcessingQueue = false;
  }

  async executeSinglePrintJob(item) {
    const payload = item.payload || {};
    const orderObj = payload.order || payload;
    const orderNumber = String(orderObj?.orderNumber || orderObj?.order_number || '').trim();
    const customerName = String(orderObj?.customerName || orderObj?.customer_name || '').trim();

    const overridePrinterName = String(item.targetPrinterName || payload.targetPrinterName || '').trim();
    const overridePrinterType = String(item.targetPrinterType || payload.targetPrinterType || '').trim();
    const overrideNetworkIp = String(item.targetNetworkIp || payload.targetNetworkIp || '').trim();
    const overrideNetworkPort = Number(item.targetNetworkPort || payload.targetNetworkPort || 0);
    const overridePrintMode = String(item.targetPrintMode || payload.targetPrintMode || '').trim();
    const overridePaperWidth = String(item.targetPaperWidth || payload.targetPaperWidth || '').trim();

    const effectiveSettings = {
      ...this.settings,
      ...(overridePrinterName ? { printerTargetType: overridePrinterType || 'windows', printerName: overridePrinterName } : {}),
      ...(overrideNetworkIp ? { printerTargetType: 'network', networkIp: overrideNetworkIp, networkPort: overrideNetworkPort || 9100 } : {}),
      ...(overridePrintMode ? { printMode: overridePrintMode } : {}),
      ...(overridePaperWidth ? { paperWidth: overridePaperWidth } : {})
    };

    const resolvedTargetName =
      effectiveSettings.printerTargetType === 'network' && effectiveSettings.networkIp
        ? `tcp://${effectiveSettings.networkIp}:${effectiveSettings.networkPort || 9100}`
        : (effectiveSettings.printerName || this.state.printer.name);

    const record = {
      jobId: item.jobId,
      source: item.source || 'LAN',
      jobType: item.jobType || 'order_receipt',
      orderNumber: orderNumber || (item.jobType === 'test_print' ? 'TEST' : '---'),
      customerName: customerName || '',
      requestedBy: item.requestedBy || '',
      payload,
      status: 'printing',
      printMode: effectiveSettings.printMode,
      printerName: resolvedTargetName,
      errorMessage: null,
      createdAt: item.createdAt || new Date().toISOString(),
      completedAt: null
    };

    try {
      const html = buildThermalReceiptHtml({
        jobType: record.jobType,
        payload: {
          ...payload,
          branchName: payload.branchName || orderObj.branchName || this.settings.branchName,
          pharmacyName: payload.pharmacyName || orderObj.pharmacyName || this.settings.pharmacyName
        },
        paperWidth: effectiveSettings.paperWidth || '80mm',
        dualCopy: payload.dualCopy !== undefined ? payload.dualCopy : this.settings.dualCopy !== false
      });

      if (typeof this.printExecutor !== 'function') {
        throw new Error('محرك الطباعة غير متصل');
      }

      const printRes = await this.printExecutor(html, effectiveSettings, {
        docName: `Pharma_${record.orderNumber}_${record.jobId}`
      });

      record.status = 'printed';
      record.printMode = printRes?.mode || this.settings.printMode;
      record.printerName = printRes?.printerName || this.state.printer.name;
      record.completedAt = new Date().toISOString();

      this.state.printer.lastPrintedAt = record.completedAt;
      this.state.printer.lastError = null;

      this.upsertHistory(record);
      this.log(
        'success',
        `تمت طباعة ${record.jobType === 'test_print' ? 'فاتورة الاختبار' : `طلب #${record.orderNumber}`} (${record.source})`,
        `${record.printMode} → ${record.printerName}`
      );
      this.emit('printed', record);

      if (item.source === 'CLOUD') {
        this.sendCloudAck(item.jobId, {
          status: 'printed',
          printerName: record.printerName,
          printMode: record.printMode
        }).catch(() => {});
      }

      return {
        success: true,
        jobId: item.jobId,
        status: 'printed',
        printerName: record.printerName,
        mode: record.printMode
      };
    } catch (err) {
      record.status = 'failed';
      record.errorMessage = err.message;
      record.completedAt = new Date().toISOString();
      this.state.printer.lastError = err.message;

      this.upsertHistory(record);
      this.log('error', `فشلت طباعة #${record.orderNumber}`, err.message);

      if (item.source === 'CLOUD') {
        this.sendCloudAck(item.jobId, {
          status: 'failed',
          printerName: record.printerName,
          printMode: record.printMode,
          errorMessage: err.message
        }).catch(() => {});
      }

      return {
        success: false,
        jobId: item.jobId,
        status: 'failed',
        error: err.message
      };
    }
  }

  upsertHistory(record) {
    const idx = this.history.findIndex((h) => h.jobId === record.jobId);
    if (idx !== -1) {
      this.history[idx] = record;
    } else {
      this.history.unshift(record);
    }
    if (this.history.length > 120) this.history.length = 120;
    this.saveHistoryToDisk();
  }

  async printTestReceipt() {
    return this.enqueuePrintJob({
      jobId: `test_${Date.now()}`,
      source: 'LOCAL_TEST',
      jobType: 'test_print',
      requestedBy: 'اختبار يدوي من الكمبيوتر',
      forceReprint: true,
      payload: {
        deviceName: os.hostname(),
        branchName: this.settings.branchName,
        printerName: this.state.printer.name,
        printMode: this.settings.printMode,
        paperWidth: this.settings.paperWidth
      }
    });
  }

  async reprintJob(jobId) {
    const found = this.history.find((h) => h.jobId === jobId);
    if (!found) {
      return { success: false, error: 'السجل غير موجود في الذاكرة المحلية' };
    }
    return this.enqueuePrintJob({
      jobId: `${found.jobId}_reprint_${Date.now()}`,
      source: 'REPRINT',
      jobType: found.jobType,
      payload: found.payload,
      requestedBy: 'إعادة طباعة من الكمبيوتر',
      forceReprint: true
    });
  }

  // ── 4. محرك الترحيل السحابي الاحتياطي (Cloud Relay SSE + Pending Poll) ──────
  startCloudRelay() {
    this.stopCloudRelay();
    if (this.settings.cloudRelayEnabled === false || !this.settings.serverUrl) {
      this.state.cloudRelay.enabled = false;
      this.state.cloudRelay.connected = false;
      this.emitState();
      return;
    }
    this.state.cloudRelay.enabled = true;

    this.registerWithCloud()
      .then(() => {
        this.connectCloudSseStream();
        this.pollCloudPending().catch(() => {});
      })
      .catch(() => {
        this.scheduleSseReconnect();
      });

    this.registerTimer = setInterval(() => {
      this.registerWithCloud().catch(() => {});
    }, 45000);

    this.pendingPollTimer = setInterval(() => {
      this.pollCloudPending().catch(() => {});
    }, 15000);
  }

  stopCloudRelay() {
    if (this.registerTimer) { clearInterval(this.registerTimer); this.registerTimer = null; }
    if (this.pendingPollTimer) { clearInterval(this.pendingPollTimer); this.pendingPollTimer = null; }
    if (this.sseRetryTimer) { clearTimeout(this.sseRetryTimer); this.sseRetryTimer = null; }
    if (this.sseReq) {
      try { this.sseReq.destroy(); } catch { }
      this.sseReq = null;
    }
    this.state.cloudRelay.connected = false;
  }

  restartCloudRelay() {
    this.sseBackoffMs = 1000;
    this.startCloudRelay();
  }

  cloudRequest(method, apiPath, bodyObj = null) {
    return new Promise((resolve, reject) => {
      let targetUrl;
      try {
        const base = String(this.settings.serverUrl || '').replace(/\/+$/, '');
        targetUrl = new URL(`${base}${apiPath}`);
      } catch (err) {
        return reject(new Error(`رابط السيرفر غير صالح: ${err.message}`));
      }

      const transport = targetUrl.protocol === 'http:' ? http : https;
      const bodyStr = bodyObj ? JSON.stringify(bodyObj) : null;
      const headers = {
        'X-Bridge-Id': this.settings.bridgeId,
        'X-Bridge-Secret': this.settings.bridgeSecret,
        'X-Company-Id': this.settings.companyId || 'default'
      };
      if (bodyStr) {
        headers['Content-Type'] = 'application/json';
        headers['Content-Length'] = Buffer.byteLength(bodyStr);
      }

      const req = transport.request(
        {
          hostname: targetUrl.hostname,
          port: targetUrl.port || (targetUrl.protocol === 'http:' ? 80 : 443),
          path: targetUrl.pathname + targetUrl.search,
          method,
          headers,
          timeout: 6000
        },
        (res) => {
          let raw = '';
          res.on('data', (d) => { raw += d.toString('utf8'); });
          res.on('end', () => {
            try {
              const parsed = JSON.parse(raw || '{}');
              if (res.statusCode >= 200 && res.statusCode < 300) {
                resolve(parsed);
              } else {
                reject(new Error(parsed.error || `HTTP ${res.statusCode}`));
              }
            } catch {
              reject(new Error(`استجابة غير متوقعة من السيرفر (${res.statusCode})`));
            }
          });
        }
      );

      req.on('timeout', () => {
        req.destroy();
        reject(new Error('انتهت مهلة الاتصال بالسيرفر'));
      });
      req.on('error', reject);
      if (bodyStr) req.write(bodyStr);
      req.end();
    });
  }

  async registerWithCloud() {
    if (this.settings.cloudRelayEnabled === false || !this.settings.serverUrl) return;
    try {
      await this.cloudRequest('POST', '/api/print-bridge/register', {
        bridgeId: this.settings.bridgeId,
        bridgeSecret: this.settings.bridgeSecret,
        companyId: this.settings.companyId || 'default',
        branchId: this.settings.branchId || 'default_branch',
        branchName: this.settings.branchName || '',
        deviceName: os.hostname(),
        localIp: getPreferredLanIp(),
        localPort: Number(this.settings.port) || 9191,
        printerName: this.state.printer.name,
        printMode: this.settings.printMode || 'windows_silent',
        paperWidth: this.settings.paperWidth || '80mm',
        availablePrinters: (this.printers || []).slice(0, 20).map((p) => ({
          name: p.name,
          displayName: p.displayName || p.name,
          isDefault: Boolean(p.isDefault)
        })),
        appVersion: this.appVersion
      });
      this.state.cloudRelay.lastRegisteredAt = new Date().toISOString();
      this.state.cloudRelay.lastError = null;
      this.emitState();
    } catch (err) {
      this.state.cloudRelay.lastError = err.message;
      this.emitState();
      throw err;
    }
  }

  connectCloudSseStream() {
    if (this.isStopping || this.settings.cloudRelayEnabled === false || !this.settings.serverUrl) return;
    if (this.sseReq) {
      try { this.sseReq.destroy(); } catch { }
      this.sseReq = null;
    }

    let targetUrl;
    try {
      const base = String(this.settings.serverUrl || '').replace(/\/+$/, '');
      targetUrl = new URL(`${base}/api/print-bridge/stream`);
    } catch {
      return;
    }

    const transport = targetUrl.protocol === 'http:' ? http : https;
    const req = transport.request(
      {
        hostname: targetUrl.hostname,
        port: targetUrl.port || (targetUrl.protocol === 'http:' ? 80 : 443),
        path: targetUrl.pathname,
        method: 'GET',
        headers: {
          Accept: 'text/event-stream',
          'X-Bridge-Id': this.settings.bridgeId,
          'X-Bridge-Secret': this.settings.bridgeSecret
        }
      },
      (res) => {
        if (res.statusCode !== 200) {
          this.state.cloudRelay.connected = false;
          this.state.cloudRelay.lastError = `SSE HTTP ${res.statusCode}`;
          this.emitState();
          res.resume();
          this.scheduleSseReconnect();
          return;
        }

        this.sseBackoffMs = 1000;
        this.state.cloudRelay.connected = true;
        this.state.cloudRelay.lastError = null;
        this.state.cloudRelay.lastSyncAt = new Date().toISOString();
        this.log('success', 'تم الاتصال بقناة الترحيل السحابي الاحتياطية (Cloud Relay SSE)');
        this.emitState();

        let buffer = '';
        res.on('data', (chunk) => {
          buffer += chunk.toString('utf8');
          const frames = buffer.split(/\r?\n\r?\n/);
          buffer = frames.pop() || '';
          for (const frame of frames) {
            this.handleSseFrame(frame);
          }
        });

        res.on('end', () => {
          this.state.cloudRelay.connected = false;
          this.emitState();
          this.scheduleSseReconnect();
        });
      }
    );

    req.on('error', (err) => {
      this.state.cloudRelay.connected = false;
      this.state.cloudRelay.lastError = err.message;
      this.emitState();
      this.scheduleSseReconnect();
    });

    req.end();
    this.sseReq = req;
  }

  scheduleSseReconnect() {
    if (this.isStopping || this.settings.cloudRelayEnabled === false) return;
    if (this.sseRetryTimer) clearTimeout(this.sseRetryTimer);
    const delay = this.sseBackoffMs;
    this.sseBackoffMs = Math.min(8000, Math.round(this.sseBackoffMs * 1.5));
    this.sseRetryTimer = setTimeout(() => {
      this.registerWithCloud()
        .then(() => this.connectCloudSseStream())
        .catch(() => this.scheduleSseReconnect());
    }, delay);
  }

  handleSseFrame(frame) {
    if (!frame || frame.startsWith(':')) return;
    const lines = frame.split(/\r?\n/);
    let eventName = 'message';
    const dataLines = [];
    for (const line of lines) {
      if (line.startsWith('event:')) eventName = line.slice(6).trim();
      else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
    }
    if (dataLines.length === 0) return;
    try {
      const data = JSON.parse(dataLines.join('\n'));
      this.state.cloudRelay.lastSyncAt = new Date().toISOString();
      if (eventName === 'job' && data?.jobId) {
        this.enqueuePrintJob({
          jobId: data.jobId,
          source: 'CLOUD',
          jobType: data.jobType || 'order_receipt',
          payload: data.payload || {},
          requestedBy: data.requestedByName || 'المسار السحابي',
          createdAt: data.createdAt
        }).catch(() => {});
      }
    } catch { }
  }

  async pollCloudPending() {
    if (this.isStopping || this.settings.cloudRelayEnabled === false || !this.settings.serverUrl) return;
    try {
      const res = await this.cloudRequest('GET', '/api/print-bridge/pending');
      this.state.cloudRelay.lastSyncAt = new Date().toISOString();
      if (Array.isArray(res?.jobs)) {
        for (const job of res.jobs) {
          this.enqueuePrintJob({
            jobId: job.jobId || job.id,
            source: 'CLOUD',
            jobType: job.jobType || 'order_receipt',
            payload: job.payload || {},
            requestedBy: job.requestedByName || 'المسار السحابي',
            createdAt: job.createdAt
          }).catch(() => {});
        }
      }
    } catch { }
  }

  async sendCloudAck(jobId, ackBody) {
    await this.cloudRequest('POST', `/api/print-bridge/jobs/${encodeURIComponent(jobId)}/ack`, ackBody);
  }

  // ── 5. نظام التحديث التلقائي الداخلي (OTA Auto-Updater) ─────────────────────
  startOtaScheduler() {
    this.stopOtaScheduler();
    if (this.settings.autoUpdate === false || !this.settings.serverUrl) return;
    this.otaBootTimer = setTimeout(() => {
      this.checkForUpdates(true).catch(() => {});
    }, 12000);
    if (typeof this.otaBootTimer.unref === 'function') this.otaBootTimer.unref();

    this.otaIntervalTimer = setInterval(() => {
      if (this.settings.autoUpdate !== false) {
        this.checkForUpdates(true).catch(() => {});
      }
    }, 30 * 60 * 1000);
    if (typeof this.otaIntervalTimer.unref === 'function') this.otaIntervalTimer.unref();
  }

  stopOtaScheduler() {
    if (this.otaBootTimer) { clearTimeout(this.otaBootTimer); this.otaBootTimer = null; }
    if (this.otaIntervalTimer) { clearInterval(this.otaIntervalTimer); this.otaIntervalTimer = null; }
  }

  fetchRemoteJson(apiPath, timeoutMs = 8000) {
    return new Promise((resolve) => {
      let targetUrl;
      try {
        const base = String(this.settings.serverUrl || '').replace(/\/+$/, '');
        targetUrl = new URL(`${base}${apiPath}`);
      } catch (err) {
        return resolve({ statusCode: 0, error: err.message, json: null });
      }

      const transport = targetUrl.protocol === 'http:' ? http : https;
      const req = transport.get(
        {
          hostname: targetUrl.hostname,
          port: targetUrl.port || (targetUrl.protocol === 'http:' ? 80 : 443),
          path: targetUrl.pathname + targetUrl.search,
          timeout: timeoutMs,
          headers: { 'Accept': 'application/json' }
        },
        (res) => {
          let raw = '';
          res.on('data', (d) => { raw += d.toString('utf8'); });
          res.on('end', () => {
            try {
              const json = JSON.parse(raw || '{}');
              resolve({ statusCode: res.statusCode || 0, json, error: null });
            } catch (e) {
              resolve({ statusCode: res.statusCode || 0, json: null, error: e.message });
            }
          });
        }
      );
      req.on('timeout', () => {
        req.destroy();
        resolve({ statusCode: 0, json: null, error: 'انتهت مهلة الاتصال بخادم التحديثات' });
      });
      req.on('error', (err) => resolve({ statusCode: 0, json: null, error: err.message }));
    });
  }

  async checkForUpdates(autoApply = true) {
    if (this._isUpdating) return { ok: false, reason: 'جاري فحص التحديث بالفعل' };
    if (!this.settings.serverUrl) return { ok: false, reason: 'رابط السيرفر غير مضبوط' };
    this._isUpdating = true;

    try {
      this.state.update = {
        ...this.state.update,
        status: 'checking',
        message: 'جاري البحث عن تحديثات...',
        lastCheckedAt: new Date().toLocaleTimeString('ar-EG')
      };
      this.emitState();

      const verRes = await this.fetchRemoteJson('/downloads/print-bridge-version.json', 6000);
      if (verRes.statusCode !== 200 || !verRes.json?.version) {
        const msg = verRes.error || `HTTP ${verRes.statusCode}`;
        this.state.update = {
          ...this.state.update,
          status: 'idle',
          message: `الإصدار الحالي v${this.appVersion}`
        };
        this.emitState();
        return { ok: false, reason: msg };
      }

      const remote = verRes.json;
      const isNewer = compareSemver(remote.version, this.appVersion) > 0;
      if (!isNewer) {
        this.state.update = {
          ...this.state.update,
          status: 'up_to_date',
          latestVersion: remote.version,
          message: `محدّث (v${this.appVersion})`
        };
        this.emitState();
        return { ok: true, updateAvailable: false, version: this.appVersion };
      }

      this.log('info', `🆕 يتوفر تحديث داخلي جديد (v${remote.version}) بدلاً من (v${this.appVersion})`);
      this.state.update = {
        ...this.state.update,
        status: 'available',
        latestVersion: remote.version,
        message: `يتوفر إصدار جديد v${remote.version}`
      };
      this.emitState();

      if (!autoApply) {
        return { ok: true, updateAvailable: true, version: remote.version };
      }

      const bundlePath = remote.bundleUrl || '/downloads/print-bridge-app-bundle.json';
      return await this.downloadAndApplyUpdate(bundlePath);
    } finally {
      this._isUpdating = false;
    }
  }

  async downloadAndApplyUpdate(bundlePath = '/downloads/print-bridge-app-bundle.json') {
    this.state.update = {
      ...this.state.update,
      status: 'downloading',
      message: 'جاري تنزيل التحديث الآمن...'
    };
    this.emitState();

    const bundleRes = await this.fetchRemoteJson(bundlePath, 20000);
    if (bundleRes.statusCode !== 200 || !bundleRes.json?.files) {
      const err = bundleRes.error || `HTTP ${bundleRes.statusCode}`;
      this.state.update = { ...this.state.update, status: 'error', message: `فشل التنزيل: ${err}` };
      this.log('error', 'فشل تنزيل حزمة التحديث الداخلي', err);
      this.emitState();
      return { ok: false, reason: err };
    }

    const applyRes = this.applyOtaBundle(bundleRes.json);
    if (!applyRes.ok) {
      this.state.update = { ...this.state.update, status: 'error', message: `فشل التثبيت: ${applyRes.reason}` };
      this.log('error', 'فشل تثبيت التحديث الداخلي', applyRes.reason);
      this.emitState();
      return applyRes;
    }

    this.state.appVersion = applyRes.version;
    this.state.update = {
      ...this.state.update,
      status: 'ready_restart',
      currentVersion: applyRes.version,
      latestVersion: applyRes.version,
      message: `تم التحديث إلى v${applyRes.version} — جاري إعادة التشغيل...`
    };
    this.log('success', `🚀 تم تثبيت التحديث الداخلي v${applyRes.version} بنجاح — جاري إعادة التشغيل`);
    this.emitState();
    this.emit('update-ready', { version: applyRes.version });
    return applyRes;
  }

  applyOtaBundle(bundle) {
    if (!bundle || !bundle.version || !bundle.files || typeof bundle.files !== 'object') {
      return { ok: false, reason: 'تنسيق حزمة التحديث غير صالح' };
    }

    const rootResolved = path.resolve(this.appRootDir);
    const decoded = [];
    const hashParts = [];
    const protectedFiles = new Set(['print-bridge-settings.json', 'print-bridge-history.json']);

    for (const relRaw of Object.keys(bundle.files).sort()) {
      const rel = String(relRaw).replace(/\\/g, '/').replace(/^\/+/, '');
      if (!rel || rel.includes('..') || path.isAbsolute(rel)) {
        return { ok: false, reason: `مسار غير آمن داخل الحزمة: ${relRaw}` };
      }
      if (protectedFiles.has(path.basename(rel))) continue;

      const entry = bundle.files[relRaw];
      if (!entry || typeof entry.contentBase64 !== 'string' || typeof entry.sha256 !== 'string') {
        return { ok: false, reason: `بيانات ملف تالفة داخل الحزمة: ${rel}` };
      }

      const buf = Buffer.from(entry.contentBase64, 'base64');
      const actualSha = crypto.createHash('sha256').update(buf).digest('hex');
      if (actualSha !== entry.sha256) {
        return { ok: false, reason: `فشل التحقق الأمني SHA-256 للملف ${rel}` };
      }

      const targetPath = path.resolve(rootResolved, rel);
      if (!targetPath.startsWith(rootResolved + path.sep)) {
        return { ok: false, reason: `محاولة خروج عن مجلد التطبيق: ${rel}` };
      }

      decoded.push({ rel, targetPath, buf });
      hashParts.push(`${rel}:${actualSha}`);
    }

    if (bundle.bundleHash) {
      const computedBundleHash = crypto.createHash('sha256').update(hashParts.join('\n'), 'utf8').digest('hex');
      if (computedBundleHash !== bundle.bundleHash) {
        return { ok: false, reason: 'توقيع الحزمة الإجمالي غير متطابق' };
      }
    }

    const backups = [];
    try {
      for (const item of decoded) {
        const existed = fs.existsSync(item.targetPath);
        backups.push({
          targetPath: item.targetPath,
          existed,
          prevBuf: existed ? fs.readFileSync(item.targetPath) : null
        });
        fs.mkdirSync(path.dirname(item.targetPath), { recursive: true });
        fs.writeFileSync(item.targetPath, item.buf);
      }
      this.appVersion = bundle.version;
      this.state.appVersion = bundle.version;
      return { ok: true, version: bundle.version, filesUpdated: decoded.length };
    } catch (writeErr) {
      for (let i = backups.length - 1; i >= 0; i--) {
        const b = backups[i];
        try {
          if (b.existed && b.prevBuf !== null) {
            fs.writeFileSync(b.targetPath, b.prevBuf);
          } else if (!b.existed && fs.existsSync(b.targetPath)) {
            fs.unlinkSync(b.targetPath);
          }
        } catch { }
      }
      return { ok: false, reason: writeErr.message };
    }
  }
}

BridgeDaemon.verifyAdminPassword = function verifyAdminPassword(password) {
  if (typeof password !== 'string' || password.length === 0) return false;
  const candidate = crypto.createHash('sha256').update(password, 'utf8').digest();
  return crypto.timingSafeEqual(candidate, ADMIN_PASS_SHA256);
};

module.exports = BridgeDaemon;
