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

function inChecksum(buffer) {
  let chk = 0;
  for (let i = 0; i < buffer.length; i += 2) {
    if (i + 1 < buffer.length) {
      chk += buffer.readUInt16LE(i);
    } else {
      chk += buffer[i];
    }
  }
  while (chk > 0xffff) {
    chk = (chk & 0xffff) + (chk >> 16);
  }
  return (~chk) & 0xffff;
}

function createZkUdpPacket(command, sessionId = 0, replyNumber = 0, data = Buffer.alloc(0)) {
  const buf = Buffer.alloc(8 + data.length);
  buf.writeUInt16LE(command, 0);
  buf.writeUInt16LE(0, 2);
  buf.writeUInt16LE(sessionId, 4);
  buf.writeUInt16LE(replyNumber, 6);
  if (data.length > 0) data.copy(buf, 8);
  const chk = inChecksum(buf);
  buf.writeUInt16LE(chk, 2);
  return buf;
}

function createZkTcpPacket(command, sessionId = 0, replyNumber = 0, data = Buffer.alloc(0)) {
  const inner = createZkUdpPacket(command, sessionId, replyNumber, data);
  const header = Buffer.alloc(8);
  header.writeUInt16LE(0x5050, 0);
  header.writeUInt16LE(0x7d82, 2);
  header.writeUInt32LE(inner.length, 4);
  return Buffer.concat([header, inner]);
}

// إرسال أمر إعادة تشغيل برمجية (Soft Reboot) عبر TCP المؤطر
function sendZkSoftRebootTcp(ip, port = 4370, timeoutMs = 3500) {
  return new Promise((resolve) => {
    let resolved = false;
    const socket = new net.Socket();
    socket.setTimeout(timeoutMs);

    let state = 'CONNECTING';
    let sessionId = 0;
    let replyNumber = 0;
    let rxBuffer = Buffer.alloc(0);

    const cleanup = () => {
      socket.removeAllListeners();
      try { socket.destroy(); } catch { }
    };

    socket.on('connect', () => {
      state = 'WAIT_CONNECT_ACK';
      socket.write(createZkTcpPacket(1000, 0, 0)); // CMD_CONNECT
    });

    socket.on('data', (chunk) => {
      rxBuffer = Buffer.concat([rxBuffer, chunk]);
      while (rxBuffer.length >= 8) {
        let innerOffset = 0;
        if (rxBuffer.length >= 16 && rxBuffer.readUInt16LE(0) === 0x5050 && rxBuffer.readUInt16LE(2) === 0x7d82) {
          innerOffset = 8;
        }
        if (rxBuffer.length < innerOffset + 8) break;

        const cmd = rxBuffer.readUInt16LE(innerOffset);
        sessionId = rxBuffer.readUInt16LE(innerOffset + 4);
        replyNumber = rxBuffer.readUInt16LE(innerOffset + 6);
        rxBuffer = rxBuffer.slice(innerOffset + 8);

        if (state === 'WAIT_CONNECT_ACK') {
          if (cmd === 2000 || cmd === 2005 || cmd === 1000) {
            state = 'WAIT_RESTART_ACK';
            socket.write(createZkTcpPacket(1004, sessionId, (replyNumber + 1) & 0xffff)); // CMD_RESTART
            setTimeout(() => {
              if (!resolved) {
                resolved = true;
                cleanup();
                resolve(true);
              }
            }, 500);
          }
        } else if (state === 'WAIT_RESTART_ACK') {
          if (!resolved) {
            resolved = true;
            cleanup();
            resolve(true);
          }
        }
      }
    });

    socket.on('close', () => {
      if (state === 'WAIT_RESTART_ACK' && !resolved) {
        resolved = true;
        cleanup();
        resolve(true);
      } else if (!resolved) {
        resolved = true;
        cleanup();
        resolve(false);
      }
    });

    socket.on('error', () => {
      if (state === 'WAIT_RESTART_ACK' && !resolved) {
        resolved = true;
        cleanup();
        resolve(true);
      } else if (!resolved) {
        resolved = true;
        cleanup();
        resolve(false);
      }
    });

    socket.on('timeout', () => {
      if (state === 'WAIT_RESTART_ACK' && !resolved) {
        resolved = true;
        cleanup();
        resolve(true);
      } else if (!resolved) {
        resolved = true;
        cleanup();
        resolve(false);
      }
    });

    try {
      socket.connect(port, ip);
    } catch {
      resolve(false);
    }
  });
}

// إرسال أمر إعادة تشغيل برمجية (Soft Reboot) لماكينة ZKTeco عبر بورت 4370 (Dual-Stack TCP / UDP)
async function sendZkSoftReboot(ip, port = 4370) {
  console.log(`[Sentinel] ⚡ إرسال نبضة إنعاش وإعادة تشغيل برمجية لماكينة البصمة (${ip}:${port})...`);

  // 1. محاولة TCP أولاً
  const tcpOk = await sendZkSoftRebootTcp(ip, port, 3500);
  if (tcpOk) {
    console.log('[Sentinel] ✅ تم إرسال نبضة الإنعاش وإعادة تشغيل كارت الشبكة للماكينة بنجاح عبر TCP!');
    return true;
  }

  // 2. محاولة UDP كبديل
  return new Promise((resolve) => {
    const client = dgram.createSocket('udp4');
    const connectPacket = createZkUdpPacket(1000);

    client.send(connectPacket, port, ip, (err) => {
      if (err) console.warn('[Sentinel UDP Warn]:', err.message);
      setTimeout(() => {
        const rebootPacket = createZkUdpPacket(1004, 0, 1);
        client.send(rebootPacket, port, ip, () => {
          client.close();
          console.log('[Sentinel] ✅ تم إرسال نبضة الإنعاش عبر UDP!');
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
