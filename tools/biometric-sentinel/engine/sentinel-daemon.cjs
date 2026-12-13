/**
 * 🛡️ محرك الحارس الذكي والإنعاش التلقائي (Sentinel Daemon Engine)
 * يتولى فحص الحالات الثلاث ومراقبة عودة الإنترنت والإنعاش التلقائي لماكينة البصمة
 */

const EventEmitter = require('events');
const https = require('https');
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const { execFile } = require('child_process');
const zk = require('./zk-protocol.cjs');
const admsProxy = require('./adms-proxy.cjs');

let PACKAGE_VERSION = '1.1.0';
try {
  PACKAGE_VERSION = require('../package.json').version || '1.1.0';
} catch {}

const ADMIN_PASS_SHA256 = crypto.createHash('sha256').update('ahmed2806', 'utf8').digest();

function verifyAdminPassword(password) {
  if (typeof password !== 'string' || password.length === 0) return false;
  const candidate = crypto.createHash('sha256').update(password, 'utf8').digest();
  return crypto.timingSafeEqual(candidate, ADMIN_PASS_SHA256);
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

class SentinelDaemon extends EventEmitter {
  constructor(configPath, options = {}) {
    super();
    this.configPath = configPath || path.join(__dirname, '..', 'sentinel-settings.json');
    this.appRootDir = options.appRootDir || path.join(__dirname, '..');
    this.appVersion = options.appVersion || PACKAGE_VERSION;
    this.settings = this.loadSettings();
    this.timer = null;
    this.commandTimer = null;
    this.updateTimer = null;
    this.updateStartupTimer = null;
    this.commandPollIntervalMs = options.commandPollIntervalMs || 8000;
    this.admsProxyServer = null;
    this.admsProxyPort = null;
    this._commandTickCount = 0;
    this.disableAdmsProxy = Boolean(options.disableAdmsProxy);
    this.isRunning = false;

    this.state = {
      appVersion: this.appVersion,
      internet: { status: 'checking', message: 'جاري فحص الإنترنت...', latencyMs: 0, publicIp: null },
      device: { status: 'checking', message: 'جاري فحص الماكينة...', mode: null },
      cloud: { status: 'checking', message: 'جاري فحص اتصال الماكينة بالسيرفر...', lastSeen: null, hardwareOnline: null, secondsSinceHeartbeat: null, lastHeartbeatRaw: null },
      bridge: { status: 'standby', message: 'في وضع الاستعداد', syncedCount: 0, lastSyncAt: null },
      admsProxy: { active: false, port: this.settings.admsProxyPort || 5080, localIps: [], forwardedCount: 0 },
      bridgeSyncedCount: 0,
      commandsExecutedCount: 0,
      lastCommandAt: null,
      update: { status: 'idle', currentVersion: this.appVersion, latestVersion: null, message: 'الإصدار محدّث', lastCheckedAt: null },
      autoHealCount: 0,
      lastHealAt: null,
      consecutiveCloudFailures: 0,
      consecutiveHealAttempts: 0,
      circuitBreakerActive: false,
      lastPublicIp: null,
      logs: []
    };

    this._wasInternetOffline = false;
    this._lastAutoHealAtMs = 0;
    this._circuitBreakerUntilMs = 0;
    this._lastLanScanAtMs = 0;
    this._lastLanDiagLogAtMs = 0;
    this._isScanningLan = false;
    this._verifiedSerialForIp = null;
    this._bridgeModeLogged = false;
    this.bridgeStatePath = path.join(path.dirname(this.configPath), 'sentinel-bridge-state.json');
    this._bridgeCache = this._loadBridgeState();
  }

  _canPersistFiles() {
    return path.isAbsolute(this.configPath) || fs.existsSync(this.configPath);
  }

  _loadBridgeState() {
    const empty = { lastBridgedEpochMsBySn: {}, sentKeysBySn: {} };
    try {
      if (this._canPersistFiles() && fs.existsSync(this.bridgeStatePath)) {
        const parsed = JSON.parse(fs.readFileSync(this.bridgeStatePath, 'utf8'));
        return {
          lastBridgedEpochMsBySn: parsed?.lastBridgedEpochMsBySn || {},
          sentKeysBySn: parsed?.sentKeysBySn || {}
        };
      }
    } catch {}
    return empty;
  }

  _saveBridgeState() {
    try {
      if (!this._canPersistFiles()) return;
      fs.writeFileSync(this.bridgeStatePath, JSON.stringify(this._bridgeCache), 'utf8');
    } catch {}
  }

  loadSettings() {
    const defaults = {
      deviceIp: '192.168.1.220',
      devicePort: 4370,
      deviceSerial: 'EUF7242701598',
      cloudHost: 'pharmasystem.net',
      cloudFallbackHost: '169-58-214-20.sslip.io',
      cloudIp: '169.58.214.20',
      checkIntervalSec: 30,
      healCooldownSec: 300,
      maxConsecutiveHeals: 3,
      circuitBreakerPauseSec: 1800,
      autoHealEnabled: true,
      autoDiscoverLanEnabled: true,
      autoSyncSerial: true,
      bridgeEnabled: true,
      admsProxyEnabled: true,
      admsProxyPort: 5080,
      autoUpdateEnabled: true,
      autoStartWithWindows: true,
      minimizeToTray: true,
      showNotifications: true
    };

    try {
      if (fs.existsSync(this.configPath)) {
        const raw = fs.readFileSync(this.configPath, 'utf8');
        const merged = { ...defaults, ...JSON.parse(raw) };
        if (merged.cloudHost === '169-58-214-20.sslip.io') {
          merged.cloudHost = 'pharmasystem.net';
          merged.cloudFallbackHost = '169-58-214-20.sslip.io';
        }
        return merged;
      }
    } catch (e) {
      console.warn('[Sentinel] Error reading settings, using defaults:', e.message);
    }
    return defaults;
  }

  saveSettings(newSettings) {
    this.settings = { ...this.settings, ...newSettings };
    try {
      fs.writeFileSync(this.configPath, JSON.stringify(this.settings, null, 2), 'utf8');
      this.log('⚙️ تم حفظ وتحديث الإعدادات بنجاح.', 'info');
      this.emit('settings-updated', this.settings);
    } catch (e) {
      console.error('[Sentinel] Error saving settings:', e.message);
    }
  }

  log(message, type = 'info') {
    const entry = {
      id: Date.now() + Math.random().toString(36).slice(2, 6),
      time: new Date().toLocaleTimeString('ar-EG', { hour12: true }),
      timestamp: new Date().toISOString(),
      message,
      type // 'info' | 'success' | 'warn' | 'error' | 'heal'
    };

    this.state.logs.unshift(entry);
    if (this.state.logs.length > 150) {
      this.state.logs.pop();
    }

    this.emit('log', entry);
    this.emit('state-change', this.getState());
  }

  getState() {
    return {
      ...this.state,
      settings: this.settings
    };
  }

  _getLocalIpv4List() {
    const res = [];
    try {
      const ifaces = os.networkInterfaces();
      for (const [name, addrs] of Object.entries(ifaces)) {
        const lower = String(name || '').toLowerCase();
        if (lower.includes('virtual') || lower.includes('vmware') || lower.includes('vbox') || lower.includes('wsl') || lower.includes('vethernet') || lower.includes('hyper-v') || lower.includes('vpn')) {
          continue;
        }
        for (const a of (addrs || [])) {
          if (a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.') && !a.address.startsWith('127.')) {
            res.push(a.address);
          }
        }
      }
    } catch {}
    return res;
  }

  _ensureWindowsFirewallRule(port) {
    if (process.platform !== 'win32') return;
    const ruleName = `PharmaSentinel_ADMS_${port}`;
    try {
      execFile('netsh', ['advfirewall', 'firewall', 'show', 'rule', `name=${ruleName}`], { timeout: 2500 }, (err) => {
        if (err) {
          execFile('netsh', [
            'advfirewall', 'firewall', 'add', 'rule',
            `name=${ruleName}`, 'dir=in', 'action=allow', 'protocol=TCP', `localport=${port}`
          ], { timeout: 3000 }, () => {});
        }
      });
    } catch {}
  }

  async _startAdmsProxyIfEnabled() {
    if (this.disableAdmsProxy || this.settings.admsProxyEnabled === false || this.admsProxyServer) return;
    const targetPort = Number(this.settings.admsProxyPort || 5080) || 5080;
    const localIps = this._getLocalIpv4List();
    this._ensureWindowsFirewallRule(targetPort);
    const res = await admsProxy.startAdmsProxyServer({
      listenPort: targetPort,
      listenHost: '0.0.0.0',
      getHosts: () => this._getCloudHosts(),
      upstreamPort: 443,
      upstreamProtocol: 'https:',
      onForward: (info) => {
        this.state.admsProxy.forwardedCount = (this.state.admsProxy.forwardedCount || 0) + 1;
        this.state.admsProxy.lastForwardAt = new Date().toLocaleTimeString('ar-EG');
        if (info.path && info.path.includes('table=ATTLOG')) {
          this.log(`🚇 [نفق ADMS المحلي] تم تمرير حركة بصمة مباشرة من (${info.remoteIp || 'الماكينة'}) عبر HTTPS 443 بنجاح.`, 'success');
        }
      },
      onError: (errMsg) => {
        console.warn('[Sentinel ADMS Proxy Error]:', errMsg);
      }
    });
    if (res.ok) {
      this.admsProxyServer = res.server;
      this.admsProxyPort = res.port;
      this.state.admsProxy = {
        active: true,
        port: res.port,
        localIps,
        forwardedCount: this.state.admsProxy.forwardedCount || 0
      };
      const ipDisplay = localIps[0] ? `http://${localIps[0]}:${res.port}` : `Port ${res.port}`;
      this.log(`🚇 تم تشغيل نفق ADMS المحلي (${ipDisplay} ➔ HTTPS 443) لحل مشكلة قطع الإنترنت المباشر نهائياً.`, 'info');
      this.emit('state-change', this.getState());
    }
  }

  start() {
    if (this.isRunning) return;
    this.isRunning = true;
    this.log(`🛡️ تم بدء تشغيل خدمة الحارس الذكي للماكينة (الإصدار v${this.appVersion}).`, 'info');
    this._startAdmsProxyIfEnabled().catch(() => {});
    this.runCycle();
    this.timer = setInterval(() => this.runCycle(), Math.max(10, this.settings.checkIntervalSec) * 1000);
    this.commandTimer = setInterval(() => {
      if (
        this.isRunning &&
        this.settings.bridgeEnabled !== false &&
        this.state.internet.status === 'online' &&
        this.state.device.status === 'online'
      ) {
        this._commandTickCount++;
        this.pollAndExecutePendingCommands().catch(() => {});
        if (this._commandTickCount % 2 === 0 && !this.state.cloud.hardwareOnline) {
          this.syncBridgePunches().catch(() => {});
          this.sendLanVerifiedHeartbeat().catch(() => {});
        }
      }
    }, Math.max(5000, this.commandPollIntervalMs));
    if (this.settings.autoUpdateEnabled !== false) {
      this.updateStartupTimer = setTimeout(() => {
        if (this.isRunning) this.checkForUpdates(true).catch(() => {});
      }, 15000);
      this.updateTimer = setInterval(() => {
        if (this.isRunning && this.settings.autoUpdateEnabled !== false) {
          this.checkForUpdates(true).catch(() => {});
        }
      }, 6 * 3600 * 1000);
    }
  }

  stop() {
    this.isRunning = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.commandTimer) {
      clearInterval(this.commandTimer);
      this.commandTimer = null;
    }
    if (this.updateStartupTimer) {
      clearTimeout(this.updateStartupTimer);
      this.updateStartupTimer = null;
    }
    if (this.updateTimer) {
      clearInterval(this.updateTimer);
      this.updateTimer = null;
    }
    if (this.admsProxyServer) {
      try { this.admsProxyServer.close(); } catch {}
      this.admsProxyServer = null;
      this.state.admsProxy = { ...this.state.admsProxy, active: false };
    }
    this.log('⏹️ تم إيقاف المراقبة الدورية.', 'warn');
  }

  // فحص الإنترنت الخارجي عبر /api/ping والحصول على IP الفرع العام الحالي
  _fetchJson(url, timeoutMs = 4500) {
    return new Promise((resolve) => {
      const start = Date.now();
      const lib = url.startsWith('https://') ? https : http;
      const req = lib.get(url, {
        timeout: timeoutMs,
        rejectUnauthorized: false,
        headers: { 'Cache-Control': 'no-cache' }
      }, (res) => {
        let raw = '';
        res.on('data', (c) => { raw += c; });
        res.on('end', () => {
          const latency = Date.now() - start;
          let json = null;
          try { json = JSON.parse(raw); } catch {}
          resolve({ statusCode: res.statusCode, latency, json, raw });
        });
      });
      req.on('error', (err) => resolve({ error: err.message }));
      req.on('timeout', () => { req.destroy(); resolve({ error: 'انتهت المهلة (Timeout)' }); });
    });
  }

  async checkInternet() {
    const hosts = [this.settings.cloudHost || 'pharmasystem.net'];
    if (this.settings.cloudFallbackHost && this.settings.cloudFallbackHost !== hosts[0]) {
      hosts.push(this.settings.cloudFallbackHost);
    }

    let lastErr = 'تعذر الوصول للخادم';
    for (const host of hosts) {
      const r = await this._fetchJson(`https://${host}/api/ping`, 4500);
      if (r.statusCode === 200 && r.json && r.json.status === 'ok') {
        return {
          ok: true,
          latency: r.latency,
          clientIp: r.json.clientIp || null,
          host
        };
      }
      lastErr = r.error || `رمز الاستجابة: ${r.statusCode}`;
    }
    return { ok: false, error: lastErr };
  }

  // فحص حالة اتصال الماكينة الفعلي بالسيرفر دون إرسال نبض وهمي على /iclock/cdata
  async checkCloudStatus() {
    const sn = encodeURIComponent(String(this.settings.deviceSerial || '').trim());
    if (!sn) {
      return { reachedServer: false, deviceOnline: false, error: 'الرقم التسلسلي للماكينة غير محدد' };
    }

    const hosts = [this.settings.cloudHost || 'pharmasystem.net'];
    if (this.settings.cloudFallbackHost && this.settings.cloudFallbackHost !== hosts[0]) {
      hosts.push(this.settings.cloudFallbackHost);
    }

    let lastErr = 'فشل فحص حالة الماكينة على السيرفر';
    for (const host of hosts) {
      const r = await this._fetchJson(`https://${host}/api/biometrics/devices/${sn}/heartbeat-status`, 5000);
      if (r.statusCode === 200 && r.json && r.json.success) {
        const hardwareOnline = Boolean(r.json.hardwareOnline);
        return {
          reachedServer: true,
          deviceOnline: hardwareOnline,
          secondsSinceHeartbeat: r.json.secondsSinceHardwareHeartbeat ?? r.json.secondsSinceHeartbeat ?? null,
          lastHeartbeat: r.json.lastHardwareHeartbeat || r.json.lastHeartbeat || null,
          deviceIpOnServer: r.json.ipAddress || null
        };
      }
      if (r.statusCode === 404) {
        return {
          reachedServer: true,
          deviceOnline: false,
          notRegistered: true,
          error: 'الجهاز غير مسجل بالسيرفر بهذا السيريال'
        };
      }
      lastErr = r.error || `رمز الاستجابة: ${r.statusCode}`;
    }

    return { reachedServer: false, deviceOnline: false, error: lastErr };
  }

  async scanLanNow(silentIfNotFound = false) {
    if (this._isScanningLan) return { devices: [], matchedDevice: null };
    this._isScanningLan = true;
    this._lastLanScanAtMs = Date.now();
    try {
      if (!silentIfNotFound) {
        this.log('🔍 جاري مسح الشبكة المحلية لاكتشاف عنوان IP ماكينة البصمة تلقائياً...', 'info');
      }
      const res = await zk.discoverZkDevicesOnLan({
        port: this.settings.devicePort || 4370,
        targetSerial: this.settings.deviceSerial
      });
      const subnetSummary = (res.subnets || []).map((s) => `${s.hostIp} (${s.ifaceName})`).join('، ') || 'لا توجد شبكة محلية';

      if (res.matchedDevice && res.matchedDevice.ip) {
        const prevIp = this.settings.deviceIp;
        if (res.matchedDevice.authRequired) {
          this.log(`🔐 تم رصد الماكينة على ${res.matchedDevice.ip}:4370 لكنها تطلب رمز اتصال (Comm Key). يرجى تصفيره (0) من قائمة Comm ➔ PC Connection بالماكينة.`, 'warn');
        }
        if (res.matchedDevice.ip !== prevIp) {
          this.saveSettings({ deviceIp: res.matchedDevice.ip });
          this.log(
            `📍 تم اكتشاف الماكينة تلقائياً على عنوان IP جديد (${res.matchedDevice.ip}) بدلاً من (${prevIp}) وتم تحديث الإعدادات!`,
            'success'
          );
          return { ...res, localIpChanged: true };
        }
        if (!silentIfNotFound) {
          this.log(`✅ تم التحقق من وجود الماكينة على العنوان: ${res.matchedDevice.ip} (عبر ${res.matchedDevice.mode || 'TCP'})`, 'success');
        }
      } else {
        const foundList = (res.devices || []).map((d) => `${d.ip}${d.serialNumber ? ` [SN: ${d.serialNumber}]` : ''}`).join('، ');
        const now = Date.now();
        const shouldLogDiag = !silentIfNotFound || (now - this._lastLanDiagLogAtMs) >= 300000;
        if (shouldLogDiag) {
          this._lastLanDiagLogAtMs = now;
          if (foundList) {
            this.log(
              `🔎 تم العثور على أجهزة بصمة مختلفة عن السيريال (${this.settings.deviceSerial}): ${foundList} | شبكة هذا الكمبيوتر: ${subnetSummary}`,
              'warn'
            );
          } else {
            this.log(
              `⚠️ لم يتم العثور على أي جهاز يرد على المنفذ ${this.settings.devicePort || 4370} ضمن شبكة الكمبيوتر [${subnetSummary}] (جيران ARP: ${res.arpNeighborCount || 0}). تأكد من IP الماكينة وإلغاء AP Isolation بالراوتر ومن أن المنفذ بالماكينة 4370.`,
              'warn'
            );
          }
        }
      }
      return res;
    } catch (err) {
      if (!silentIfNotFound) {
        this.log(`⚠️ تعذر إتمام مسح الشبكة المحلية: ${err.message}`, 'warn');
      }
      return { devices: [], matchedDevice: null };
    } finally {
      this._isScanningLan = false;
    }
  }

  _postText(url, bodyText, headers = {}, timeoutMs = 8000) {
    return new Promise((resolve) => {
      const parsed = new URL(url);
      const lib = parsed.protocol === 'https:' ? https : http;
      const req = lib.request({
        hostname: parsed.hostname,
        port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
        path: parsed.pathname + parsed.search,
        method: 'POST',
        rejectUnauthorized: false,
        headers: {
          'Content-Type': 'text/plain; charset=utf-8',
          'Content-Length': Buffer.byteLength(bodyText, 'utf8'),
          ...headers
        },
        timeout: timeoutMs
      }, (res) => {
        let raw = '';
        res.on('data', (c) => { raw += c; });
        res.on('end', () => resolve({ statusCode: res.statusCode, raw }));
      });
      req.on('error', (err) => resolve({ statusCode: 0, error: err.message }));
      req.on('timeout', () => { req.destroy(); resolve({ statusCode: 0, error: 'Timeout' }); });
      req.write(bodyText, 'utf8');
      req.end();
    });
  }

  async _postBridgeAttlog(sn, bodyText) {
    const hosts = [this.settings.cloudHost || 'pharmasystem.net'];
    if (this.settings.cloudFallbackHost && this.settings.cloudFallbackHost !== hosts[0]) {
      hosts.push(this.settings.cloudFallbackHost);
    }
    let lastErr = 'Bridge HTTP error';
    for (const host of hosts) {
      const r = await this._postText(
        `https://${host}/iclock/cdata?SN=${encodeURIComponent(sn)}&table=ATTLOG&bridge=1`,
        bodyText,
        { 'X-Sentinel-Bridge': '1' },
        10000
      );
      if (r.statusCode === 200) {
        return { ok: true, response: r.raw };
      }
      lastErr = r.error || `HTTP ${r.statusCode}`;
    }
    return { ok: false, error: lastErr };
  }

  async syncBridgePunches() {
    const sn = String(this.settings.deviceSerial || '').trim();
    if (!sn) return { ok: false, synced: 0, reason: 'No serial' };

    const pullRes = await zk.getAttendanceLogs(this.settings.deviceIp, this.settings.devicePort, 12000);
    if (!pullRes.success) {
      this.state.bridge = {
        status: 'error',
        message: `تعذر سحب البصمات محلياً (4370): ${pullRes.reason}`,
        syncedCount: this.state.bridgeSyncedCount,
        lastSyncAt: this.state.bridge.lastSyncAt
      };
      return { ok: false, synced: 0, reason: pullRes.reason };
    }

    const now = Date.now();
    const sentArr = Array.isArray(this._bridgeCache.sentKeysBySn[sn]) ? this._bridgeCache.sentKeysBySn[sn] : [];
    const sentSet = new Set(sentArr);
    const savedCursor = this._bridgeCache.lastBridgedEpochMsBySn[sn];

    let cutoffMs = now - 48 * 3600 * 1000;
    if (typeof savedCursor === 'number' && savedCursor > 0) {
      cutoffMs = savedCursor - 60 * 1000;
    } else if (this.state.cloud.lastHeartbeatRaw) {
      const hwMs = new Date(this.state.cloud.lastHeartbeatRaw).getTime();
      if (!Number.isNaN(hwMs) && hwMs > 0) {
        cutoffMs = Math.max(hwMs - 5 * 60 * 1000, now - 7 * 24 * 3600 * 1000);
      }
    }

    const pending = (pullRes.records || [])
      .filter(r => r.epochMs >= cutoffMs && !sentSet.has(`${r.pin}|${r.timestampStr}`))
      .sort((a, b) => a.epochMs - b.epochMs);

    if (pending.length === 0) {
      if (!savedCursor) {
        this._bridgeCache.lastBridgedEpochMsBySn[sn] = now - 60 * 1000;
        this._saveBridgeState();
      }
      if (!this._bridgeModeLogged) {
        this._bridgeModeLogged = true;
        this.log('🌉 تم تفعيل وضع الجسر التلقائي (4370 ➔ HTTPS 443) لنقل البصمات لحظياً حتى ضبط المنفذ 80 بالماكينة.', 'info');
      }
      this.state.bridge = {
        status: 'active',
        message: '🌉 الجسر نشط (4370 ➔ HTTPS 443) • لا توجد بصمات جديدة',
        syncedCount: this.state.bridgeSyncedCount,
        lastSyncAt: this.state.bridge.lastSyncAt
      };
      return { ok: true, synced: 0 };
    }

    let totalSyncedNow = 0;
    const BATCH = 100;
    for (let i = 0; i < pending.length; i += BATCH) {
      const slice = pending.slice(i, i + BATCH);
      const body = slice.map(r => `${r.pin}\t${r.timestampStr}\t${r.punchState}\t${r.verifyState}`).join('\n');
      const postRes = await this._postBridgeAttlog(sn, body);
      if (!postRes.ok) {
        this.state.bridge = {
          status: 'error',
          message: `فشل رفع البصمات عبر الجسر: ${postRes.error}`,
          syncedCount: this.state.bridgeSyncedCount,
          lastSyncAt: this.state.bridge.lastSyncAt
        };
        this.log(`⚠️ فشل رفع ${slice.length} بصمة عبر الجسر (HTTPS 443): ${postRes.error}`, 'warn');
        return { ok: false, synced: totalSyncedNow, reason: postRes.error };
      }

      let maxEpoch = this._bridgeCache.lastBridgedEpochMsBySn[sn] || 0;
      for (const rec of slice) {
        const key = `${rec.pin}|${rec.timestampStr}`;
        sentSet.add(key);
        if (rec.epochMs > maxEpoch) maxEpoch = rec.epochMs;
      }
      this._bridgeCache.lastBridgedEpochMsBySn[sn] = maxEpoch;
      totalSyncedNow += slice.length;
    }

    const trimmedSent = Array.from(sentSet).slice(-1500);
    this._bridgeCache.sentKeysBySn[sn] = trimmedSent;
    this._saveBridgeState();

    this.state.bridgeSyncedCount += totalSyncedNow;
    const syncTimeStr = new Date().toLocaleTimeString('ar-EG');
    this.state.bridge = {
      status: 'active',
      message: `🌉 الجسر نشط (4370 ➔ HTTPS 443) • تم مزامنة ${totalSyncedNow} بصمة`,
      syncedCount: this.state.bridgeSyncedCount,
      lastSyncAt: syncTimeStr
    };
    this.log(`🌉 [الجسر التلقائي] تم سحب ورفع ${totalSyncedNow} بصمة بنجاح عبر HTTPS (443)!`, 'success');
    return { ok: true, synced: totalSyncedNow };
  }

  async runCycle() {
    try {
      const now = Date.now();

      // 1. فحص الإنترنت الخارجي ومتابعة تغير IP الفرع
      const netResult = await this.checkInternet();
      let internetRecovered = false;
      let publicIpChanged = false;

      if (netResult.ok) {
        if (this._wasInternetOffline) {
          internetRecovered = true;
          this.log('🌐 عاد اتصال الإنترنت للفرع الآن! جاري فحص اتصال ماكينة البصمة فوراً...', 'info');
        }
        this._wasInternetOffline = false;

        if (netResult.clientIp) {
          if (this.state.lastPublicIp && this.state.lastPublicIp !== netResult.clientIp) {
            publicIpChanged = true;
            this.log(
              `🔄 تم رصد تغير IP الإنترنت العام للفرع (${this.state.lastPublicIp} ➔ ${netResult.clientIp}) — جاري التأكد من اتصال الماكينة...`,
              'warn'
            );
          }
          this.state.lastPublicIp = netResult.clientIp;
        }

        this.state.internet = {
          status: 'online',
          message: `متصل ومستقر (${netResult.latency}ms)${netResult.clientIp ? ` • IP: ${netResult.clientIp}` : ''}`,
          latencyMs: netResult.latency,
          publicIp: netResult.clientIp || null
        };
      } else {
        if (!this._wasInternetOffline) {
          this.log(`🔴 انقطع اتصال الإنترنت عن الفرع: ${netResult.error}`, 'warn');
        }
        this._wasInternetOffline = true;
        this.state.internet = {
          status: 'offline',
          message: `انقطاع الإنترنت: ${netResult.error}`,
          latencyMs: 0,
          publicIp: this.state.lastPublicIp || null
        };
      }

      // 2. فحص استجابة الماكينة على الشبكة المحلية (LAN) + اكتشاف تغير الـ IP المحلي تلقائياً
      let devResult = await zk.probeDevice(this.settings.deviceIp, this.settings.devicePort, 3000);
      let localIpChanged = false;
      if (!devResult.alive && this.settings.autoDiscoverLanEnabled !== false && (now - this._lastLanScanAtMs) >= 60000) {
        const scanRes = await this.scanLanNow(true);
        if (scanRes.matchedDevice && scanRes.matchedDevice.ip) {
          localIpChanged = Boolean(scanRes.localIpChanged);
          devResult = await zk.probeDevice(this.settings.deviceIp, this.settings.devicePort, 3000);
        }
      }

      if (devResult.alive) {
        this.state.device = {
          status: 'online',
          message: `مستجيبة محلياً (${devResult.mode}) عبر المنفذ ${devResult.port}`,
          mode: devResult.mode
        };

        // التعرف التلقائي على الرقم التسلسلي الفعلي للماكينة لمنع بقاء سيريال افتراضي خاطئ
        if (this.settings.autoSyncSerial !== false && this._verifiedSerialForIp !== this.settings.deviceIp) {
          this._verifiedSerialForIp = this.settings.deviceIp;
          try {
            const vRes = await zk.verifyZkDevice(this.settings.deviceIp, this.settings.devicePort, 1500);
            if (vRes.isZk && vRes.serialNumber && vRes.serialNumber !== this.settings.deviceSerial) {
              const oldSn = this.settings.deviceSerial;
              this.saveSettings({ deviceSerial: vRes.serialNumber });
              this.log(
                `📟 تم التعرف تلقائياً على الرقم التسلسلي الفعلي للماكينة (${vRes.serialNumber}) بدلاً من (${oldSn}).`,
                'success'
              );
            }
          } catch {}
        }
      } else {
        this.state.device = {
          status: 'offline',
          message: `غير مستجيبة محلياً على IP: ${this.settings.deviceIp}`,
          mode: null
        };
      }

      // 3. فحص حالة الاتصال الفعلية للماكينة بالسيرفر السحابي
      if (netResult.ok) {
        const cloudResult = await this.checkCloudStatus();
        if (cloudResult.reachedServer) {
          if (cloudResult.deviceOnline) {
            const secsText = typeof cloudResult.secondsSinceHeartbeat === 'number'
              ? ` (آخر نبض منذ ${cloudResult.secondsSinceHeartbeat} ث)`
              : '';
            const wasBlocked = this.state.circuitBreakerActive || this.state.consecutiveHealAttempts > 0;
            this.state.cloud = {
              status: 'online',
              message: `الماكينة متصلة بالسيرفر وتعمل بكفاءة${secsText}`,
              lastSeen: new Date().toLocaleTimeString('ar-EG'),
              hardwareOnline: true,
              secondsSinceHeartbeat: cloudResult.secondsSinceHeartbeat,
              lastHeartbeatRaw: cloudResult.lastHeartbeat || null
            };
            this.state.consecutiveCloudFailures = 0;
            this.state.consecutiveHealAttempts = 0;
            this.state.circuitBreakerActive = false;
            this._circuitBreakerUntilMs = 0;
            this._bridgeModeLogged = false;
            this.state.bridge = {
              status: 'standby',
              message: 'الجسر في وضع الاستعداد (اتصال ADMS المباشر يعمل)',
              syncedCount: this.state.bridgeSyncedCount,
              lastSyncAt: this.state.bridge.lastSyncAt
            };
            if (wasBlocked) {
              this.log('🟢 تم تأكيد استعادة اتصال ماكينة البصمة بالسيرفر السحابي بنجاح!', 'success');
            }
          } else {
            const secs = cloudResult.secondsSinceHeartbeat;
            const ageText = typeof secs === 'number'
              ? (secs >= 3600 ? `${Math.round(secs / 3600)} س` : `${Math.round(secs / 60)} د`)
              : 'غير معروف';
            this.state.cloud = {
              status: 'offline',
              message: cloudResult.notRegistered
                ? cloudResult.error
                : `الماكينة غير متصلة بالسيرفر (آخر نبض فعلي منذ ${ageText})`,
              lastSeen: this.state.cloud.lastSeen,
              hardwareOnline: false,
              secondsSinceHeartbeat: secs,
              lastHeartbeatRaw: cloudResult.lastHeartbeat || null
            };
            this.state.consecutiveCloudFailures++;
          }
        } else {
          this.state.cloud = {
            status: 'unknown',
            message: `تعذر الاستعلام من السيرفر: ${cloudResult.error}`,
            lastSeen: this.state.cloud.lastSeen,
            hardwareOnline: null,
            secondsSinceHeartbeat: null,
            lastHeartbeatRaw: null
          };
        }
      } else {
        this.state.cloud = {
          status: 'unknown',
          message: 'بانتظار استعادة اتصال الإنترنت للفرع...',
          lastSeen: this.state.cloud.lastSeen,
          hardwareOnline: null,
          secondsSinceHeartbeat: null,
          lastHeartbeatRaw: null
        };
        this.state.consecutiveCloudFailures = 0;
      }

      // 3.5. تشغيل الجسر التلقائي + النبض المؤكد محلياً (4370 -> HTTPS 443) + تنفيذ أوامر السيرفر المعلقة
      let bridgeServingOk = false;
      if (
        this.settings.bridgeEnabled !== false &&
        this.state.internet.status === 'online' &&
        this.state.device.status === 'online'
      ) {
        await this.sendLanVerifiedHeartbeat();
        if (!this.state.cloud.hardwareOnline) {
          const bRes = await this.syncBridgePunches();
          bridgeServingOk = Boolean(bRes.ok);
          if (bridgeServingOk) {
            this.state.cloud = {
              ...this.state.cloud,
              status: 'online',
              message: `🛡️ متصلة عبر نفق الحارس المشفّر (4370 ➔ HTTPS 443) — البصمات والأوامر تعمل`,
              lastSeen: new Date().toLocaleTimeString('ar-EG'),
              hardwareOnline: false,
              tunnelOnline: true
            };
          }
        }
        await this.pollAndExecutePendingCommands();
      }

      this.emit('state-change', this.getState());

      // 4. محرك الإنعاش التلقائي الذكي (يتوقف عن تكرار الريستارت طالما النفق المشفر يعمل بنجاح)
      const shouldHealImmediately = (internetRecovered || publicIpChanged || localIpChanged) &&
        (this.state.cloud.secondsSinceHeartbeat === null || this.state.cloud.secondsSinceHeartbeat >= 90);
      const confirmedOffline = this.state.consecutiveCloudFailures >= 2;

      if (
        !bridgeServingOk &&
        !this.state.cloud.hardwareOnline &&
        this.settings.autoHealEnabled &&
        this.state.internet.status === 'online' &&
        this.state.device.status === 'online' &&
        this.state.cloud.status === 'offline' &&
        (shouldHealImmediately || confirmedOffline)
      ) {
        const cooldownMs = Math.max(60, Number(this.settings.healCooldownSec || 300)) * 1000;
        const maxHeals = Math.max(1, Number(this.settings.maxConsecutiveHeals || 3));
        const pauseMs = Math.max(300, Number(this.settings.circuitBreakerPauseSec || 1800)) * 1000;

        if (this._circuitBreakerUntilMs > now) {
          this.state.circuitBreakerActive = true;
          return;
        }

        if (this._lastAutoHealAtMs > 0 && (now - this._lastAutoHealAtMs) < cooldownMs) {
          return;
        }

        if (this.state.consecutiveHealAttempts >= maxHeals) {
          this._circuitBreakerUntilMs = now + pauseMs;
          this.state.circuitBreakerActive = true;
          const warnMsg = `⚠️ تم إيقاف الإنعاش التلقائي مؤقتاً (30 دقيقة) بعد ${maxHeals} محاولات لم تتصل بعدها الماكينة بالسيرفر. يُرجى التأكد من أن منفذ السحاب بالماكينة مضبوط على (80) وليس (5000) ومن كابل الشبكة.`;
          this.log(warnMsg, 'error');
          this.emit('heal-blocked', { message: warnMsg, attempts: maxHeals });
          this.emit('state-change', this.getState());
          return;
        }

        this._lastAutoHealAtMs = now;
        this.state.consecutiveHealAttempts++;
        this.log(
          `⚠️ تم رصد انقطاع اتصال الماكينة بالسيرفر (${shouldHealImmediately ? 'بعد عودة الإنترنت / تغيّر IP' : 'توقف النبض'}) — بدء محاولة الإنعاش التلقائي (${this.state.consecutiveHealAttempts}/${maxHeals})...`,
          'warn'
        );
        await this.triggerSoftReboot(true);
      }
    } catch (err) {
      console.error('[Sentinel Cycle Error]:', err.message);
    }
  }

  // طلب أمر إعادة التشغيل عبر السيرفر السحابي (للاستخدام اليدوي أو عند اتصال الماكينة بالسحاب فقط)
  triggerCloudReboot(serialOverride = null) {
    return new Promise((resolve) => {
      const sn = (serialOverride || this.settings.deviceSerial || '').trim();
      if (!sn) return resolve({ ok: false, error: 'الرقم التسلسلي غير محدد' });

      const payload = JSON.stringify({});
      const host = this.settings.cloudHost || 'pharmasystem.net';
      const req = https.request({
        hostname: host,
        port: 443,
        path: `/api/biometrics/devices/${encodeURIComponent(sn)}/reboot`,
        method: 'POST',
        rejectUnauthorized: false,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload)
        },
        timeout: 4500
      }, (res) => {
        let body = '';
        res.on('data', (chunk) => { body += chunk; });
        res.on('end', () => {
          resolve({ ok: res.statusCode === 200, statusCode: res.statusCode, body });
        });
      });

      req.on('error', (err) => resolve({ ok: false, error: err.message }));
      req.on('timeout', () => { req.destroy(); resolve({ ok: false, error: 'انتهت المهلة مع السيرفر السحابي' }); });
      req.write(payload);
      req.end();
    });
  }

  // تنفيذ الإنعاش البرمجي (Soft Reboot)
  async triggerSoftReboot(isAuto = false, targetOverride = null) {
    const label = isAuto ? 'الإنعاش التلقائي' : 'إعادة التشغيل اليدوية';
    const targetIp = (targetOverride?.deviceIp || this.settings.deviceIp || '').trim();
    const targetPort = Number(targetOverride?.devicePort || this.settings.devicePort || 4370) || 4370;
    const targetSerial = (targetOverride?.deviceSerial || this.settings.deviceSerial || '').trim();
    const detectedMode = this.state.device.mode || 'TCP';
    this.log(`⚡ بدء إرسال أمر ${label} لماكينة البصمة (${targetIp}:${targetPort}) عبر بروتوكول ${detectedMode}...`, 'heal');

    let result = await zk.sendSoftReboot(targetIp, targetPort, 5000, detectedMode);

    if (result.success) {
      this.state.autoHealCount++;
      this.state.lastHealAt = new Date().toLocaleTimeString('ar-EG');
      this.state.consecutiveCloudFailures = 0;
      this.log(`✅ ${result.message} أعيد تشغيل الماكينة وكارت الشبكة بنجاح وستعاود الاتصال بالسيرفر خلال ثوانٍ.`, 'success');
      this.emit('healed', { isAuto, protocol: result.protocol || detectedMode, timestamp: new Date().toISOString() });
    } else {
      // لا نُكدس أوامر REBOOT سحابية أثناء الإنعاش التلقائي عندما تكون الماكينة منقطعة عن السحاب
      const allowCloudFallback = !isAuto || this.state.cloud.status === 'online';
      if (allowCloudFallback && this.state.internet.status === 'online' && targetSerial) {
        this.log(`⚠️ تعذر إعادة التشغيل المحلية (${result.reason}). جاري التوجيه عبر السيرفر السحابي (Cloud ADMS Fallback)...`, 'warn');
        const cloudResult = await this.triggerCloudReboot(targetSerial);
        if (cloudResult.ok) {
          this.state.autoHealCount++;
          this.state.lastHealAt = new Date().toLocaleTimeString('ar-EG');
          this.state.consecutiveCloudFailures = 0;
          this.log('✅ تم تسجيل وتوجيه أمر إعادة تشغيل الماكينة بنجاح عبر السيرفر السحابي (Cloud ADMS)!', 'success');
          this.emit('healed', { isAuto, protocol: 'CLOUD_ADMS', timestamp: new Date().toISOString() });
          result = { success: true, message: 'تم إرسال أمر إعادة التشغيل عبر السيرفر السحابي بنجاح' };
        } else {
          this.log(`❌ فشل أمر الإنعاش المحلي والسحابي: ${result.reason}`, 'error');
        }
      } else {
        this.log(`❌ فشل أمر الإنعاش المحلي: ${result.reason}`, 'error');
      }
    }

    this.emit('state-change', this.getState());
    return result;
  }

  _getCloudHosts() {
    const hosts = [this.settings.cloudHost || 'pharmasystem.net'];
    if (this.settings.cloudFallbackHost && this.settings.cloudFallbackHost !== hosts[0]) {
      hosts.push(this.settings.cloudFallbackHost);
    }
    return hosts;
  }

  _requestCloudJson(method, apiPath, bodyObj = null, timeoutMs = 8000) {
    const hosts = this._getCloudHosts();
    const payload = bodyObj !== null ? JSON.stringify(bodyObj) : null;

    const tryHost = (host) => new Promise((resolve) => {
      const headers = { 'Cache-Control': 'no-cache' };
      if (payload !== null) {
        headers['Content-Type'] = 'application/json; charset=utf-8';
        headers['Content-Length'] = Buffer.byteLength(payload, 'utf8');
      }
      const req = https.request({
        hostname: host,
        port: 443,
        path: apiPath,
        method,
        rejectUnauthorized: false,
        headers,
        timeout: timeoutMs
      }, (res) => {
        let raw = '';
        res.on('data', (c) => { raw += c; });
        res.on('end', () => {
          let json = null;
          try { json = JSON.parse(raw); } catch {}
          resolve({ statusCode: res.statusCode, json, raw });
        });
      });
      req.on('error', (err) => resolve({ statusCode: 0, error: err.message }));
      req.on('timeout', () => { req.destroy(); resolve({ statusCode: 0, error: 'انتهت المهلة' }); });
      if (payload !== null) req.write(payload, 'utf8');
      req.end();
    });

    return (async () => {
      let lastRes = { statusCode: 0, error: 'No cloud host configured' };
      for (const host of hosts) {
        const r = await tryHost(host);
        if (r.statusCode >= 200 && r.statusCode < 500) {
          return { ...r, host };
        }
        lastRes = r;
      }
      return lastRes;
    })();
  }

  // ===== التحكم المحلي في الماكينة عبر المنفذ 4370 =====

  async sendLanVerifiedHeartbeat() {
    const sn = String(this.settings.deviceSerial || '').trim();
    if (!sn || this.state.device.status !== 'online') return { ok: false };
    const localIps = this.state.admsProxy?.localIps?.length ? this.state.admsProxy.localIps : this._getLocalIpv4List();
    const res = await this._requestCloudJson(
      'POST',
      `/api/biometrics/devices/${encodeURIComponent(sn)}/sentinel-heartbeat`,
      {
        ver: this.appVersion,
        deviceIp: this.settings.deviceIp,
        devicePort: this.settings.devicePort,
        mode: this.state.device.mode || 'TCP',
        localPcIps: localIps,
        admsProxyPort: this.admsProxyPort || this.settings.admsProxyPort || 5080
      },
      6000
    );
    return { ok: res.statusCode === 200 };
  }

  async syncTimeNow(targetTime = new Date()) {
    this.log('🕒 جاري مزامنة ساعة ماكينة البصمة بالوقت الفعلي عبر المنفذ 4370...', 'info');
    const res = await zk.setDeviceTime(this.settings.deviceIp, this.settings.devicePort, targetTime, 6000);
    if (res.success) {
      this.log(`✅ ${res.message}${res.deviceTimeStr ? ` (${res.deviceTimeStr})` : ''}`, 'success');
    } else {
      this.log(`❌ تعذر ضبط ساعة الماكينة: ${res.reason}`, 'error');
    }
    this.emit('state-change', this.getState());
    return res;
  }

  async syncUsersNow() {
    const sn = String(this.settings.deviceSerial || '').trim();
    if (!sn) return { success: false, reason: 'الرقم التسلسلي غير محدد' };

    this.log('👥 جاري سحب قائمة الموظفين من ماكينة البصمة (4370) ومزامنتها مع السيرفر...', 'info');
    const res = await zk.getUsers(this.settings.deviceIp, this.settings.devicePort, 15000);
    if (!res.success) {
      this.log(`❌ فشل قراءة المستخدمين من الماكينة: ${res.reason}`, 'error');
      return res;
    }

    const push = await this._requestCloudJson(
      'POST',
      `/api/biometrics/devices/${encodeURIComponent(sn)}/sentinel-users-sync`,
      { users: res.users || [] },
      12000
    );
    if (push.statusCode === 200 && push.json?.success) {
      this.log(`✅ تمت قراءة ومزامنة ${res.users.length} مستخدم من الماكينة إلى السيرفر السحابي بنجاح.`, 'success');
      this.emit('state-change', this.getState());
      return { success: true, usersCount: res.users.length, synced: push.json.synced };
    }
    const errMsg = push.json?.error || push.error || `HTTP ${push.statusCode}`;
    this.log(`⚠️ تم سحب ${res.users.length} مستخدم محلياً ولكن تعذر رفعهم للسيرفر: ${errMsg}`, 'warn');
    return { success: false, usersCount: res.users.length, reason: errMsg };
  }

  async clearDeviceLogsNow() {
    this.log('🗑️ جاري مسح سجل الحركات من ذاكرة الماكينة عبر المنفذ 4370...', 'warn');
    const res = await zk.clearAttendanceLogs(this.settings.deviceIp, this.settings.devicePort, 8000);
    if (res.success) {
      this.log(`✅ ${res.message}`, 'success');
    } else {
      this.log(`❌ فشل مسح سجل الماكينة: ${res.reason}`, 'error');
    }
    this.emit('state-change', this.getState());
    return res;
  }

  async tryChangeCloudPort80({ serverIp, serverPort = 80 } = {}) {
    const targetIp = (serverIp || this.settings.cloudIp || '169.58.214.20').trim();
    const targetPort = Number(serverPort) || 80;
    this.log(`🌐 جاري محاولة ضبط إعدادات السيرفر بالماكينة (${targetIp}:${targetPort}) عبر TCP 4370...`, 'info');
    const res = await zk.trySetCloudServerSettings(
      this.settings.deviceIp,
      this.settings.devicePort,
      { serverIp: targetIp, serverPort: targetPort },
      10000
    );
    if (res.success) {
      this.log(res.message, res.portChanged ? 'success' : 'warn');
    } else {
      this.log(`❌ تعذر الاتصال بالماكينة لتغيير المنفذ: ${res.reason}`, 'error');
    }
    this.emit('state-change', this.getState());
    return res;
  }

  // ===== مترجم ومنفذ أوامر السيرفر المعلقة (Command Relay 443 -> 4370) =====

  async _executeSingleRelayedCommand(cmdObj) {
    const text = String(cmdObj.command_text || '').trim();
    const type = String(cmdObj.command_type || '').toUpperCase();
    const body = text.replace(/^C:\d+:/i, '').trim();
    const ip = this.settings.deviceIp;
    const port = this.settings.devicePort;

    if (type === 'TIME_SYNC_RELOAD' || /^RELOAD OPTIONS/i.test(body)) {
      return { success: true, message: 'تم تأكيد تحديث إعدادات الوقت' };
    }

    if (type === 'TIME_SYNC' || type === 'TIME_SYNC_SERVERTIME' || /^SET OPTIONS\s+(DateTime|ServerTime)=/i.test(body)) {
      const mVal = body.match(/(?:DateTime|ServerTime)=([^\t\r\n]+)/i);
      let timeArg = new Date();
      if (mVal) {
        const rawVal = mVal[1].trim();
        if (/^\d{4}-\d{2}-\d{2}[\sT]\d{2}:\d{2}:\d{2}/.test(rawVal)) {
          timeArg = rawVal;
        }
      }
      return await zk.setDeviceTime(ip, port, timeArg, 6000);
    }

    if (type === 'USER_UPDATE' || type === 'USER_DISPATCH' || type === 'USER_DISPATCH_SINGLE' || type === 'RE_ENROLL_USER' || /^DATA UPDATE USERINFO/i.test(body)) {
      const fields = {};
      body.replace(/^DATA UPDATE USERINFO\s+/i, '').split('\t').forEach((kv) => {
        const idx = kv.indexOf('=');
        if (idx > 0) fields[kv.slice(0, idx).trim().toLowerCase()] = kv.slice(idx + 1).trim();
      });
      if (!fields.pin) return { success: false, reason: 'Missing PIN in USERINFO command' };
      return await zk.setUser(ip, port, {
        pin: fields.pin,
        name: fields.name || '',
        role: Number(fields.pri || 0),
        password: fields.passwd || '',
        cardno: Number(fields.card || 0),
        group: Number(fields.grp || 1)
      }, 10000);
    }

    if (type === 'USER_DELETE' || type === 'HQ_PURGE_USER' || /^DATA DELETE USERINFO/i.test(body)) {
      const mPin = body.match(/PIN=([^\t\s]+)/i);
      if (!mPin) return { success: false, reason: 'Missing PIN in DELETE USERINFO' };
      return await zk.deleteUser(ip, port, { pin: mPin[1].trim() }, 10000);
    }

    if (type === 'QUERY_USER' || type === 'QUERY_USERS' || type === 'DATA_QUERY_USERINFO' || /^DATA QUERY USERINFO/i.test(body)) {
      return await this.syncUsersNow();
    }

    if (type === 'REBOOT' || /^REBOOT$/i.test(body)) {
      const rbRes = await zk.sendSoftReboot(ip, port, 5000, this.state.device.mode || 'TCP');
      if (rbRes.success) {
        return { success: true, message: 'تم تنفيذ أمر إعادة تشغيل الماكينة الوارد من نظام HR بنجاح عبر المنفذ 4370' };
      }
      return rbRes;
    }

    if (type === 'CLEAR_LOG' || /^CLEAR LOG$/i.test(body)) {
      return await zk.clearAttendanceLogs(ip, port, 8000);
    }

    if (type === 'DEVICE_CHECK' || type === 'PING' || type === 'QUERY_ATTLOG' || /^CHECK$/i.test(body) || /^DATA QUERY ATTLOG$/i.test(body)) {
      const b = await this.syncBridgePunches();
      return { success: Boolean(b.ok), message: `تم فحص وسحب البصمات (${b.synced || 0})` };
    }

    if (type === 'DEVICE_CANCEL' || /^CANCEL$/i.test(body)) {
      return { success: true, message: 'تم إلغاء الحالة المعلقة محلياً' };
    }

    return { success: false, reason: `نوع الأمر غير مدعوم عبر منفذ 4370 حالياً (${type})` };
  }

  async pollAndExecutePendingCommands() {
    if (this._isExecutingCommands) return { ok: false, executed: 0, reason: 'busy' };
    const sn = String(this.settings.deviceSerial || '').trim();
    if (!sn) return { ok: false, executed: 0, reason: 'No serial' };

    this._isExecutingCommands = true;
    try {
      const res = await this._requestCloudJson(
        'GET',
        `/api/biometrics/devices/${encodeURIComponent(sn)}/sentinel-pending-commands?ver=${encodeURIComponent(this.appVersion)}`,
        null,
        7000
      );
      if (res.statusCode !== 200 || !res.json?.success) {
        return { ok: false, executed: 0, reason: res.error || `HTTP ${res.statusCode}` };
      }

      const cmds = Array.isArray(res.json.commands) ? res.json.commands : [];
      if (cmds.length === 0) return { ok: true, executed: 0 };

      let successCount = 0;
      for (const cmd of cmds) {
        let execRes;
        try {
          execRes = await this._executeSingleRelayedCommand(cmd);
        } catch (e) {
          execRes = { success: false, reason: e.message };
        }

        const ackOk = Boolean(execRes?.success);
        if (ackOk) successCount++;

        await this._requestCloudJson(
          'POST',
          `/api/biometrics/devices/${encodeURIComponent(sn)}/sentinel-command-ack`,
          {
            commandId: cmd.id,
            success: ackOk,
            returnCode: ackOk ? 0 : -1,
            message: execRes?.message || execRes?.reason || ''
          },
          6000
        );

        this.log(
          `${ackOk ? '✅' : '⚠️'} [أمر سحابي #${cmd.id} • ${cmd.command_type}] ${execRes?.message || execRes?.reason || (ackOk ? 'تم التنفيذ' : 'فشل')}`,
          ackOk ? 'success' : 'warn'
        );
      }

      this.state.commandsExecutedCount += successCount;
      this.state.lastCommandAt = new Date().toLocaleTimeString('ar-EG');
      this.emit('state-change', this.getState());
      return { ok: true, executed: cmds.length, succeeded: successCount };
    } finally {
      this._isExecutingCommands = false;
    }
  }

  // ===== نظام التحديث التلقائي الداخلي الآمن (OTA Auto-Updater) =====

  async checkForUpdates(autoApply = true) {
    if (this._isUpdating) return { ok: false, reason: 'تحديث جاري بالفعل' };
    this._isUpdating = true;
    try {
      this.state.update = {
        ...this.state.update,
        status: 'checking',
        message: 'جاري البحث عن تحديثات...',
        lastCheckedAt: new Date().toLocaleTimeString('ar-EG')
      };
      this.emit('state-change', this.getState());

      const verRes = await this._requestCloudJson('GET', '/downloads/sentinel-version.json', null, 6000);
      if (verRes.statusCode !== 200 || !verRes.json?.version) {
        const msg = verRes.error || `HTTP ${verRes.statusCode}`;
        this.state.update = { ...this.state.update, status: 'idle', message: `تعذر التحقق: ${msg}` };
        this.emit('state-change', this.getState());
        return { ok: false, reason: msg };
      }

      const remote = verRes.json;
      const isNewer = compareSemver(remote.version, this.appVersion) > 0;
      if (!isNewer) {
        this.state.update = {
          ...this.state.update,
          status: 'up_to_date',
          latestVersion: remote.version,
          message: `الإصدار الحالي (v${this.appVersion}) هو الأحدث`
        };
        this.emit('state-change', this.getState());
        return { ok: true, updateAvailable: false, version: this.appVersion };
      }

      this.log(`🆕 يتوفر تحديث داخلي جديد (v${remote.version}) بدلاً من (v${this.appVersion})!`, 'info');
      this.state.update = {
        ...this.state.update,
        status: 'available',
        latestVersion: remote.version,
        message: `يتوفر إصدار جديد v${remote.version}`
      };
      this.emit('state-change', this.getState());

      if (!autoApply) {
        return { ok: true, updateAvailable: true, version: remote.version };
      }

      return await this.downloadAndApplyUpdate();
    } finally {
      this._isUpdating = false;
    }
  }

  async downloadAndApplyUpdate() {
    this.state.update = {
      ...this.state.update,
      status: 'downloading',
      message: 'جاري تنزيل حزمة التحديث الآمنة...'
    };
    this.emit('state-change', this.getState());

    const bundleRes = await this._requestCloudJson('GET', '/downloads/sentinel-app-bundle.json', null, 18000);
    if (bundleRes.statusCode !== 200 || !bundleRes.json?.files) {
      const err = bundleRes.error || `HTTP ${bundleRes.statusCode}`;
      this.state.update = { ...this.state.update, status: 'error', message: `فشل تنزيل التحديث: ${err}` };
      this.log(`❌ فشل تنزيل حزمة التحديث: ${err}`, 'error');
      this.emit('state-change', this.getState());
      return { ok: false, reason: err };
    }

    const applyRes = this.applyOtaBundle(bundleRes.json);
    if (!applyRes.ok) {
      this.state.update = { ...this.state.update, status: 'error', message: `فشل التثبيت: ${applyRes.reason}` };
      this.log(`❌ فشل تطبيق التحديث الداخلي: ${applyRes.reason}`, 'error');
      this.emit('state-change', this.getState());
      return applyRes;
    }

    this.state.update = {
      ...this.state.update,
      status: 'ready_restart',
      currentVersion: applyRes.version,
      latestVersion: applyRes.version,
      message: `تم التحديث إلى v${applyRes.version} — جاري إعادة التشغيل...`
    };
    this.log(`🚀 تم تثبيت التحديث الداخلي v${applyRes.version} بنجاح! جاري إعادة تشغيل الحارس تلقائياً...`, 'success');
    this.emit('state-change', this.getState());
    this.emit('update-ready', { version: applyRes.version });
    return applyRes;
  }

  applyOtaBundle(bundle) {
    if (!bundle || !bundle.version || !bundle.files || typeof bundle.files !== 'object') {
      return { ok: false, reason: 'Invalid OTA bundle format' };
    }

    const rootResolved = path.resolve(this.appRootDir);
    const decoded = [];
    const hashParts = [];
    const protectedFiles = new Set(['sentinel-settings.json', 'sentinel-bridge-state.json']);

    for (const relRaw of Object.keys(bundle.files).sort()) {
      const rel = String(relRaw).replace(/\\/g, '/').replace(/^\/+/, '');
      if (!rel || rel.includes('..') || path.isAbsolute(rel)) {
        return { ok: false, reason: `Unsafe path in bundle: ${relRaw}` };
      }
      if (protectedFiles.has(path.basename(rel))) continue;

      const entry = bundle.files[relRaw];
      if (!entry || typeof entry.contentBase64 !== 'string' || typeof entry.sha256 !== 'string') {
        return { ok: false, reason: `Malformed file entry: ${rel}` };
      }

      const buf = Buffer.from(entry.contentBase64, 'base64');
      const actualSha = crypto.createHash('sha256').update(buf).digest('hex');
      if (actualSha !== entry.sha256) {
        return { ok: false, reason: `SHA-256 mismatch for ${rel}` };
      }

      const targetPath = path.resolve(rootResolved, rel);
      if (!targetPath.startsWith(rootResolved + path.sep)) {
        return { ok: false, reason: `Path escape blocked: ${rel}` };
      }

      decoded.push({ rel, targetPath, buf });
      hashParts.push(`${rel}:${actualSha}`);
    }

    if (bundle.bundleHash) {
      const computedBundleHash = crypto.createHash('sha256').update(hashParts.join('\n'), 'utf8').digest('hex');
      if (computedBundleHash !== bundle.bundleHash) {
        return { ok: false, reason: 'Bundle integrity hash mismatch' };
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
        } catch {}
      }
      return { ok: false, reason: `Write failed & rolled back: ${writeErr.message}` };
    }
  }
}

SentinelDaemon.verifyAdminPassword = verifyAdminPassword;
SentinelDaemon.compareSemver = compareSemver;

module.exports = SentinelDaemon;
