/**
 * 🛡️ محرك الحارس الذكي والإنعاش التلقائي (Sentinel Daemon Engine)
 * يتولى فحص الحالات الثلاث ومراقبة عودة الإنترنت والإنعاش التلقائي لماكينة البصمة
 */

const EventEmitter = require('events');
const https = require('https');
const http = require('http');
const fs = require('fs');
const path = require('path');
const zk = require('./zk-protocol.cjs');

class SentinelDaemon extends EventEmitter {
  constructor(configPath) {
    super();
    this.configPath = configPath || path.join(__dirname, '..', 'sentinel-settings.json');
    this.settings = this.loadSettings();
    this.timer = null;
    this.isRunning = false;

    this.state = {
      internet: { status: 'checking', message: 'جاري فحص الإنترنت...', latencyMs: 0 },
      device: { status: 'checking', message: 'جاري فحص الماكينة...', mode: null },
      cloud: { status: 'checking', message: 'جاري فحص اتصال السيرفر...', lastSeen: null },
      autoHealCount: 0,
      lastHealAt: null,
      consecutiveCloudFailures: 0,
      logs: []
    };
  }

  loadSettings() {
    const defaults = {
      deviceIp: '192.168.1.220',
      devicePort: 4370,
      deviceSerial: 'EUF7242701598',
      cloudHost: '169-58-214-20.sslip.io',
      cloudIp: '169.58.214.20',
      checkIntervalSec: 30,
      autoHealEnabled: true,
      autoStartWithWindows: true,
      minimizeToTray: true,
      showNotifications: true
    };

    try {
      if (fs.existsSync(this.configPath)) {
        const raw = fs.readFileSync(this.configPath, 'utf8');
        return { ...defaults, ...JSON.parse(raw) };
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

  start() {
    if (this.isRunning) return;
    this.isRunning = true;
    this.log('🛡️ تم بدء تشغيل خدمة الحارس الذكي للماكينة.', 'info');
    this.runCycle();
    this.timer = setInterval(() => this.runCycle(), Math.max(10, this.settings.checkIntervalSec) * 1000);
  }

  stop() {
    this.isRunning = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.log('⏹️ تم إيقاف المراقبة الدورية.', 'warn');
  }

  // فحص الإنترنت الخارجي
  checkInternet() {
    return new Promise((resolve) => {
      const start = Date.now();
      const req = https.get(`https://${this.settings.cloudHost}/api/developer/health/telemetry`, {
        timeout: 4000,
        rejectUnauthorized: false
      }, (res) => {
        const latency = Date.now() - start;
        if (res.statusCode >= 200 && res.statusCode < 500) {
          resolve({ ok: true, latency });
        } else {
          resolve({ ok: false, error: `رمز الاستجابة: ${res.statusCode}` });
        }
      });

      req.on('error', (err) => resolve({ ok: false, error: err.message }));
      req.on('timeout', () => { req.destroy(); resolve({ ok: false, error: 'انتهت المهلة (Timeout)' }); });
    });
  }

  // فحص استجابة الماكينة على السيرفر السحابي
  checkCloudStatus() {
    return new Promise((resolve) => {
      const sn = this.settings.deviceSerial;
      // نتحقق من استجابة مسار ADMS بالسيرفر
      const req = http.get(`http://${this.settings.cloudIp}:5000/iclock/cdata?SN=${sn}`, {
        timeout: 4000
      }, (res) => {
        if (res.statusCode === 200) {
          resolve({ ok: true });
        } else {
          resolve({ ok: false, error: `رمز الاستجابة: ${res.statusCode}` });
        }
      });

      req.on('error', (err) => resolve({ ok: false, error: err.message }));
      req.on('timeout', () => { req.destroy(); resolve({ ok: false, error: 'Timeout' }); });
    });
  }

  async runCycle() {
    try {
      // 1. فحص الإنترنت الخارجي
      const netResult = await this.checkInternet();
      if (netResult.ok) {
        this.state.internet = {
          status: 'online',
          message: `متصل ومستقر (${netResult.latency}ms)`,
          latencyMs: netResult.latency
        };
      } else {
        this.state.internet = {
          status: 'offline',
          message: `انقطاع الإنترنت: ${netResult.error}`,
          latencyMs: 0
        };
      }

      // 2. فحص استجابة الماكينة على الشبكة المحلية (LAN)
      const devResult = await zk.probeDevice(this.settings.deviceIp, this.settings.devicePort, 2000);
      if (devResult.alive) {
        this.state.device = {
          status: 'online',
          message: `مستجيبة محلياً (${devResult.mode}) عبر المنفذ ${devResult.port}`,
          mode: devResult.mode
        };
      } else {
        this.state.device = {
          status: 'offline',
          message: `غير مستجيبة محلياً على IP: ${this.settings.deviceIp}`,
          mode: null
        };
      }

      // 3. فحص حالة الاتصال بالسيرفر السحابي
      if (netResult.ok) {
        const cloudResult = await this.checkCloudStatus();
        if (cloudResult.ok) {
          this.state.cloud = {
            status: 'online',
            message: 'الخادم السحابي جاهز ومستقبل لبيانات الجهاز',
            lastSeen: new Date().toLocaleTimeString('ar-EG')
          };
          this.state.consecutiveCloudFailures = 0;
        } else {
          this.state.cloud = {
            status: 'offline',
            message: `فشل الوصول لمسار الجهاز بالسيرفر: ${cloudResult.error}`,
            lastSeen: this.state.cloud.lastSeen
          };
          this.state.consecutiveCloudFailures++;
        }
      } else {
        this.state.cloud = {
          status: 'unknown',
          message: 'بانتظار استعادة اتصال الإنترنت للفرع...',
          lastSeen: this.state.cloud.lastSeen
        };
        this.state.consecutiveCloudFailures = 0;
      }

      this.emit('state-change', this.getState());

      // 4. محرك الإنعاش التلقائي الذكي (Auto-Healing Engine)
      // الشرط: الإنترنت يعمل، والماكينة حية على الشبكة المحلية، لكنها لا تتصل بالسيرفر (سوكيت متجمد بعد انقطاع الباقة)
      if (
        this.settings.autoHealEnabled &&
        this.state.internet.status === 'online' &&
        this.state.device.status === 'online' &&
        this.state.cloud.status === 'offline' &&
        this.state.consecutiveCloudFailures >= 2
      ) {
        this.log('⚠️ تم رصد تجمد اتصال الماكينة بعد عودة الإنترنت! بدء الإنعاش التلقائي الفوري...', 'warn');
        await this.triggerSoftReboot(true);
      }
    } catch (err) {
      console.error('[Sentinel Cycle Error]:', err.message);
    }
  }

  // طلب أمر إعادة التشغيل عبر السيرفر السحابي كصمام أمان إضافي (Cloud ADMS Fallback)
  triggerCloudReboot() {
    return new Promise((resolve) => {
      const sn = this.settings.deviceSerial;
      if (!sn) return resolve({ ok: false, error: 'الرقم التسلسلي غير محدد' });

      const payload = JSON.stringify({});
      const req = http.request({
        hostname: this.settings.cloudIp,
        port: 5000,
        path: `/api/biometrics/devices/${encodeURIComponent(sn)}/reboot`,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload)
        },
        timeout: 4000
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
  async triggerSoftReboot(isAuto = false) {
    const label = isAuto ? 'الإنعاش التلقائي' : 'الإنعاش اليدوي';
    const detectedMode = this.state.device.mode || 'TCP';
    this.log(`⚡ بدء إرسال نبضة ${label} لماكينة البصمة (${this.settings.deviceIp}) عبر بروتوكول ${detectedMode}...`, 'heal');

    let result = await zk.sendSoftReboot(this.settings.deviceIp, this.settings.devicePort, 5000, detectedMode);

    if (result.success) {
      this.state.autoHealCount++;
      this.state.lastHealAt = new Date().toLocaleTimeString('ar-EG');
      this.state.consecutiveCloudFailures = 0;
      this.log(`✅ ${result.message} أعيد تنشيط كارت شبكة الماكينة بنجاح وستتصل بالسيرفر خلال 10 ثوانٍ.`, 'success');
      this.emit('healed', { isAuto, protocol: result.protocol || detectedMode, timestamp: new Date().toISOString() });
    } else {
      // صمام الأمان الثالث: في حال فشل الاتصال المباشر على الشبكة المحلية، نرسل أمر الإنعاش عبر السيرفر السحابي (ADMS)
      if (this.state.internet.status === 'online' && this.settings.deviceSerial) {
        this.log(`⚠️ تعذر الإنعاش المحلي (${result.reason}). جاري التوجيه للإنعاش السحابي (Cloud ADMS Fallback)...`, 'warn');
        const cloudResult = await this.triggerCloudReboot();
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
        this.log(`❌ فشل أمر الإنعاش: ${result.reason}`, 'error');
      }
    }

    this.emit('state-change', this.getState());
    return result;
  }
}

module.exports = SentinelDaemon;
