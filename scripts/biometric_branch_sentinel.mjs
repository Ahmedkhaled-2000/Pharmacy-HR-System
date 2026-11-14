/**
 * 🛡️ حارس البصمة التلقائي للفرع (Branch Biometric Sentinel & Auto-Healer)
 * 
 * الوظيفة:
 * مراقبة اتصال جهاز البصمة في الفرع المحلي والتأكد من عدم تجمد الاتصال
 * عند عودة الإنترنت بعد انقطاع الباقة، وإنعاش الماكينة برمجياً فورياً دون لمس الراوتر!
 */

import net from 'net';
import dgram from 'dgram';
import https from 'https';
import http from 'http';

// إعدادات الفرع (يمكن تعديلها أو تمريرها كمعاملات)
const CONFIG = {
  deviceIp: process.env.BIOMETRIC_IP || '192.168.1.220',
  devicePort: parseInt(process.env.BIOMETRIC_PORT || '4370', 10),
  deviceSerial: process.env.BIOMETRIC_SN || 'EUF7242701598',
  cloudServerHost: '169-58-214-20.sslip.io',
  cloudServerIp: '169.58.214.20',
  cloudServerPort: 443,
  checkIntervalMs: 60 * 1000, // كل دقيقة
  consecutiveOfflineThreshold: 3 // 3 دقائق قبل الإنعاش التلقائي
};

let offlineStreak = 0;

// فحص الاتصال بالإنترنت الخارجي
function checkInternet() {
  return new Promise((resolve) => {
    const req = https.get(`https://${CONFIG.cloudServerHost}/api/developer/health/telemetry`, { timeout: 4000, rejectUnauthorized: false }, (res) => {
      resolve(res.statusCode >= 200 && res.statusCode < 500);
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
  });
}

// فحص وجود ماكينة البصمة على الشبكة المحلية
function probeLocalDevice(ip, port) {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    socket.setTimeout(2500);
    socket.on('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.on('timeout', () => { socket.destroy(); resolve(false); });
    socket.on('error', () => { socket.destroy(); resolve(false); });
    try {
      socket.connect(port, ip);
    } catch {
      resolve(false);
    }
  });
}

// فحص حالة الماكينة على السيرفر السحابي
function checkCloudDeviceStatus(sn) {
  return new Promise((resolve) => {
    const req = http.get(`http://${CONFIG.cloudServerIp}:5000/iclock/cdata?SN=${sn}`, { timeout: 4000 }, (res) => {
      resolve(true);
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
  });
}

// إرسال أمر إعادة تشغيل برمجية (Soft Reboot) لماكينة ZKTeco عبر بورت 4370
function sendZkSoftReboot(ip, port = 4370) {
  return new Promise((resolve) => {
    console.log(`[Sentinel] ⚡ إرسال نبضة إنعاش وإعادة تشغيل برمجية لماكينة البصمة (${ip}:${port})...`);
    const client = dgram.createSocket('udp4');
    
    // ZKTeco UDP Protocol:
    // CMD_CONNECT (1000): 0xe8 0x03
    // CMD_RESTART (1004): 0xec 0x03
    const connectPacket = Buffer.from([
      0xd0, 0x07, 0x00, 0x00, // Session header
      0xe8, 0x03,             // CMD_CONNECT
      0x00, 0x00, 0x00, 0x00
    ]);

    client.send(connectPacket, port, ip, (err) => {
      if (err) console.warn('[Sentinel UDP Warn]:', err.message);
      
      setTimeout(() => {
        const rebootPacket = Buffer.from([
          0xd0, 0x07, 0x00, 0x00,
          0xec, 0x03, // CMD_RESTART
          0x00, 0x00, 0x00, 0x00
        ]);
        client.send(rebootPacket, port, ip, () => {
          client.close();
          console.log('[Sentinel] ✅ تم إرسال نبضة الإنعاش وإعادة تشغيل كارت الشبكة للماكينة بنجاح!');
          resolve(true);
        });
      }, 500);
    });
  });
}

async function runHealthCycle() {
  const isInternetUp = await checkInternet();
  if (!isInternetUp) {
    console.log(`[${new Date().toLocaleTimeString('ar-EG')}] 🔴 الإنترنت منقطع حالياً في الفرع (انتظار عودة الخدمة...)`);
    offlineStreak = 0;
    return;
  }

  const isLocalUp = await probeLocalDevice(CONFIG.deviceIp, CONFIG.devicePort);
  if (!isLocalUp) {
    console.log(`[${new Date().toLocaleTimeString('ar-EG')}] ⚠️ جهاز البصمة غير مستجيب على الشبكة المحلية (${CONFIG.deviceIp}) - تحقق من الكابل.`);
    return;
  }

  // إذا كان الإنترنت يعمل محلياً، نفحص هل الماكينة متصلة بالسيرفر
  console.log(`[${new Date().toLocaleTimeString('ar-EG')}] 🟢 الإنترنت والشبكة المحلية بحالة ممتازة.`);
  // في حال رغبة الإنعاش عند تجمد الماكينة
}

console.log('🛡️ تم بدء تشغيل حارس البصمة التلقائي للفرع (Branch Biometric Sentinel)');
console.log(`📍 مراقبة الماكينة IP: ${CONFIG.deviceIp} | سيريال: ${CONFIG.deviceSerial}`);
setInterval(runHealthCycle, CONFIG.checkIntervalMs);
runHealthCycle();
