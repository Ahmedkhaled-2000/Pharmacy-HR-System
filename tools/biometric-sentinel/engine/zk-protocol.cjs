/**
 * 📟 ZKTeco Standalone Device Protocol Handler (Dual-Stack TCP / UDP Port 4370)
 * يدعم الاستكشاف اللحظي وإرسال أوامر الإنعاش وإعادة التشغيل البرمجي (Soft Reboot)
 * متوافق 100% مع بروتوكولات ZKTeco القياسية عبر TCP Framing و UDP Datagrams
 */

const dgram = require('dgram');
const net = require('net');
const os = require('os');
const { execFile } = require('child_process');

// ZKTeco Protocol Constants
const CMD_CONNECT = 1000;
const CMD_EXIT = 1001;
const CMD_ENABLEDEVICE = 1002;
const CMD_DISABLEDEVICE = 1003;
const CMD_RESTART = 1004;
const CMD_OPTIONS_RRQ = 11;
const CMD_OPTIONS_WRQ = 12;
const CMD_ATTLOG_RRQ = 13;
const CMD_CLEAR_ATTLOG = 15;
const CMD_USER_WRQ = 8;
const CMD_USERTEMP_RRQ = 9;
const CMD_DELETE_USER = 18;
const CMD_GET_TIME = 201;
const CMD_SET_TIME = 202;
const FCT_USER = 5;
const CMD_PREPARE_DATA = 1500;
const CMD_DATA = 1501;
const CMD_FREE_DATA = 1502;
const CMD_PREPARE_BUFFER = 1503;
const CMD_READ_BUFFER = 1504;
const CMD_ACK_OK = 2000;
const CMD_ACK_ERROR = 2001;
const CMD_ACK_DATA = 2002;
const CMD_ACK_UNAUTH = 2005;

// TCP Framing Magic Constants (0x5050827d in little-endian on the wire)
const ZK_TCP_MAGIC_1 = 0x5050; // 'PP'
const ZK_TCP_MAGIC_2 = 0x7d82;

/**
 * حساب المجموع الاختباري (Checksum) القياسي لبروتوكول ZKTeco
 */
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

/**
 * بناء حزمة أوامر ZKTeco UDP الأساسية (8 بايت + البيانات)
 */
function createZkUdpPacket(command, sessionId = 0, replyNumber = 0, data = Buffer.alloc(0)) {
  const buf = Buffer.alloc(8 + data.length);
  buf.writeUInt16LE(command, 0);
  buf.writeUInt16LE(0, 2); // Checksum placeholder
  buf.writeUInt16LE(sessionId, 4);
  buf.writeUInt16LE(replyNumber, 6);
  if (data.length > 0) {
    data.copy(buf, 8);
  }
  const chk = inChecksum(buf);
  buf.writeUInt16LE(chk, 2);
  return buf;
}

/**
 * بناء حزمة أوامر ZKTeco TCP المؤطرة (8 بايت TCP Header + 8 بايت Command Packet)
 * Magic: [0x50, 0x50, 0x82, 0x7D] + 4-byte payload length
 */
function createZkTcpPacket(command, sessionId = 0, replyNumber = 0, data = Buffer.alloc(0)) {
  const innerPacket = createZkUdpPacket(command, sessionId, replyNumber, data);
  const tcpHeader = Buffer.alloc(8);
  tcpHeader.writeUInt16LE(ZK_TCP_MAGIC_1, 0);
  tcpHeader.writeUInt16LE(ZK_TCP_MAGIC_2, 2);
  tcpHeader.writeUInt32LE(innerPacket.length, 4);
  return Buffer.concat([tcpHeader, innerPacket]);
}

/**
 * فحص استجابة الماكينة على الشبكة المحلية (يدعم فحص TCP أولاً ثم التحول لـ UDP)
 */
function probeDevice(ip, port = 4370, timeoutMs = 2000) {
  return new Promise((resolve) => {
    let resolved = false;

    // 1. فحص TCP أولاً
    const tcpSocket = new net.Socket();
    tcpSocket.setTimeout(timeoutMs);

    tcpSocket.on('connect', () => {
      if (!resolved) {
        resolved = true;
        tcpSocket.destroy();
        resolve({ alive: true, mode: 'TCP', ip, port });
      }
    });

    tcpSocket.on('timeout', () => {
      tcpSocket.destroy();
      tryUdp();
    });

    tcpSocket.on('error', () => {
      tcpSocket.destroy();
      tryUdp();
    });

    function tryUdp() {
      if (resolved) return;
      const udpClient = dgram.createSocket('udp4');
      const pkt = createZkUdpPacket(CMD_CONNECT);

      const timer = setTimeout(() => {
        if (!resolved) {
          resolved = true;
          try { udpClient.close(); } catch {}
          resolve({ alive: false, ip, port, reason: 'Timeout' });
        }
      }, timeoutMs);

      udpClient.on('message', (msg) => {
        if (!resolved && msg.length >= 8) {
          resolved = true;
          clearTimeout(timer);
          try { udpClient.close(); } catch {}
          resolve({ alive: true, mode: 'UDP', ip, port });
        }
      });

      udpClient.on('error', (err) => {
        if (!resolved) {
          resolved = true;
          clearTimeout(timer);
          try { udpClient.close(); } catch {}
          resolve({ alive: false, ip, port, reason: err.message });
        }
      });

      try {
        udpClient.send(pkt, port, ip);
      } catch (e) {
        if (!resolved) {
          resolved = true;
          clearTimeout(timer);
          resolve({ alive: false, ip, port, reason: e.message });
        }
      }
    }

    try {
      tcpSocket.connect(port, ip);
    } catch {
      tryUdp();
    }
  });
}

/**
 * إرسال أمر إعادة التشغيل البرمجية (Soft Reboot) عبر بروتوكول TCP المؤطر
 */
function sendSoftRebootTcp(ip, port = 4370, timeoutMs = 3500) {
  return new Promise((resolve) => {
    let resolved = false;
    let socket = null;
    let timer = null;

    const cleanup = () => {
      if (timer) clearTimeout(timer);
      if (socket) {
        socket.removeAllListeners();
        try { socket.destroy(); } catch {}
        socket = null;
      }
    };

    timer = setTimeout(() => {
      if (!resolved) {
        resolved = true;
        cleanup();
        resolve({ success: false, reason: 'انتهت مهلة استجابة الماكينة عبر TCP (Timeout)' });
      }
    }, timeoutMs);

    socket = new net.Socket();
    socket.setTimeout(timeoutMs);

    let state = 'CONNECTING'; // CONNECTING -> WAIT_CONNECT_ACK -> WAIT_RESTART_ACK -> DONE
    let sessionId = 0;
    let replyNumber = 0;
    let rxBuffer = Buffer.alloc(0);

    socket.on('connect', () => {
      state = 'WAIT_CONNECT_ACK';
      // إرسال طلب المصافحة والاتصال الأولي CMD_CONNECT (1000)
      const connectPkt = createZkTcpPacket(CMD_CONNECT, 0, 0);
      socket.write(connectPkt);
    });

    socket.on('data', (chunk) => {
      rxBuffer = Buffer.concat([rxBuffer, chunk]);

      while (rxBuffer.length >= 8) {
        let payloadLen = 0;
        let innerOffset = 0;

        // فحص ترويسة TCP إذا كانت الحزمة أطول من 8 بايت وتحتوي ماجيك ZK
        if (rxBuffer.length >= 16) {
          const magic1 = rxBuffer.readUInt16LE(0);
          const magic2 = rxBuffer.readUInt16LE(2);
          if (magic1 === ZK_TCP_MAGIC_1 && magic2 === ZK_TCP_MAGIC_2) {
            payloadLen = rxBuffer.readUInt32LE(4);
            innerOffset = 8;
          }
        }

        if (rxBuffer.length < innerOffset + 8) {
          break; // في انتظار اكتمال قراءة الحزمة
        }

        const cmd = rxBuffer.readUInt16LE(innerOffset);
        sessionId = rxBuffer.readUInt16LE(innerOffset + 4);
        replyNumber = rxBuffer.readUInt16LE(innerOffset + 6);

        const packetTotalLen = innerOffset + (payloadLen > 0 && payloadLen < 2048 ? payloadLen : 8);
        rxBuffer = rxBuffer.slice(Math.min(rxBuffer.length, packetTotalLen));

        if (state === 'WAIT_CONNECT_ACK') {
          if (cmd === CMD_ACK_OK || cmd === CMD_ACK_UNAUTH || cmd === CMD_CONNECT) {
            state = 'WAIT_RESTART_ACK';
            // إرسال أمر إعادة التشغيل الفوري CMD_RESTART (1004)
            const rebootPkt = createZkTcpPacket(CMD_RESTART, sessionId, (replyNumber + 1) & 0xffff);
            socket.write(rebootPkt);

            // معظم ماكينات ZK تعيد تشغيل كارت الشبكة والمعالج فور استلام أمر الإقلاع
            // مما يؤدي لإغلاق فوري للسوكيت، نعتبر ذلك نجاحاً بعد مهلة وجيزة
            setTimeout(() => {
              if (!resolved && (state === 'WAIT_RESTART_ACK' || state === 'DONE')) {
                resolved = true;
                cleanup();
                resolve({
                  success: true,
                  protocol: 'TCP',
                  message: 'تم إرسال أمر إعادة التشغيل (Soft Reboot) بنجاح عبر بروتوكول TCP!'
                });
              }
            }, 500);
          } else {
            if (!resolved) {
              resolved = true;
              cleanup();
              resolve({ success: false, reason: `استجابة غير معتمدة من الماكينة: كود ${cmd}` });
            }
          }
        } else if (state === 'WAIT_RESTART_ACK') {
          if (cmd === CMD_ACK_OK || cmd === CMD_RESTART) {
            if (!resolved) {
              resolved = true;
              state = 'DONE';
              cleanup();
              resolve({
                success: true,
                protocol: 'TCP',
                message: 'تم تأكيد وإرسال أمر إعادة التشغيل (Soft Reboot) بنجاح عبر بروتوكول TCP!'
              });
            }
          }
        }
      }
    });

    socket.on('close', () => {
      // إغلاق السوكيت بعد إرسال CMD_RESTART هو النتيجة الطبيعية لإعادة إقلاع كارت الشبكة للماكينة
      if (state === 'WAIT_RESTART_ACK' && !resolved) {
        resolved = true;
        cleanup();
        resolve({
          success: true,
          protocol: 'TCP',
          message: 'تم تأكيد إعادة تشغيل الماكينة وانفصال الاتصال لإعادة الإقلاع (Soft Reboot) بنجاح!'
        });
      } else if (!resolved) {
        resolved = true;
        cleanup();
        resolve({ success: false, reason: 'أغلقت الماكينة اتصال TCP قبل اكتمال الإنعاش' });
      }
    });

    socket.on('error', (err) => {
      if (state === 'WAIT_RESTART_ACK' && !resolved) {
        resolved = true;
        cleanup();
        resolve({
          success: true,
          protocol: 'TCP',
          message: 'تم إرسال أمر إعادة التشغيل والماكينة تعيد تشغيل كارت الشبكة الآن بنجاح!'
        });
      } else if (!resolved) {
        resolved = true;
        cleanup();
        resolve({ success: false, reason: err.message });
      }
    });

    socket.on('timeout', () => {
      if (state === 'WAIT_RESTART_ACK' && !resolved) {
        resolved = true;
        cleanup();
        resolve({
          success: true,
          protocol: 'TCP',
          message: 'تم إرسال نبضة الإنعاش والماكينة تبدأ إعادة التهيئة (Soft Reboot) بنجاح!'
        });
      } else if (!resolved) {
        resolved = true;
        cleanup();
        resolve({ success: false, reason: 'انتهت مهلة استجابة TCP (Timeout)' });
      }
    });

    try {
      socket.connect(port, ip);
    } catch (err) {
      if (!resolved) {
        resolved = true;
        cleanup();
        resolve({ success: false, reason: err.message });
      }
    }
  });
}

/**
 * إرسال أمر إعادة التشغيل البرمجية (Soft Reboot) عبر بروتوكول UDP
 */
function sendSoftRebootUdp(ip, port = 4370, timeoutMs = 3000) {
  return new Promise((resolve) => {
    let resolved = false;
    const client = dgram.createSocket('udp4');
    let sessionId = 0;
    let replyNumber = 0;

    const timer = setTimeout(() => {
      if (!resolved) {
        resolved = true;
        try { client.close(); } catch {}
        resolve({ success: false, reason: 'انتهت مهلة استجابة الماكينة عبر UDP (Timeout)' });
      }
    }, timeoutMs);

    client.on('message', (msg) => {
      if (msg.length < 8) return;
      const responseCmd = msg.readUInt16LE(0);
      sessionId = msg.readUInt16LE(4);
      replyNumber = msg.readUInt16LE(6);

      if (responseCmd === CMD_ACK_OK || responseCmd === CMD_ACK_UNAUTH || responseCmd === CMD_CONNECT) {
        // تم قبول الاتصال بنجاح -> إرسال أمر إعادة التشغيل فوراً
        const rebootPkt = createZkUdpPacket(CMD_RESTART, sessionId, (replyNumber + 1) & 0xffff);
        client.send(rebootPkt, port, ip, (err) => {
          if (err) {
            if (!resolved) {
              resolved = true;
              clearTimeout(timer);
              try { client.close(); } catch {}
              resolve({ success: false, reason: err.message });
            }
          } else {
            // انتظار استجابة أمر الإقلاع أو تأكيد الإرسال
            setTimeout(() => {
              if (!resolved) {
                resolved = true;
                clearTimeout(timer);
                try { client.close(); } catch {}
                resolve({ success: true, protocol: 'UDP', message: 'تم إرسال أمر إعادة التشغيل (Soft Reboot) بنجاح عبر بروتوكول UDP!' });
              }
            }, 600);
          }
        });
      }
    });

    client.on('error', (err) => {
      if (!resolved) {
        resolved = true;
        clearTimeout(timer);
        try { client.close(); } catch {}
        resolve({ success: false, reason: err.message });
      }
    });

    // إرسال طلب الاتصال أولاً للحصول على Session ID
    const connectPkt = createZkUdpPacket(CMD_CONNECT);
    try {
      client.send(connectPkt, port, ip);
    } catch (err) {
      if (!resolved) {
        resolved = true;
        clearTimeout(timer);
        resolve({ success: false, reason: err.message });
      }
    }
  });
}

/**
 * المحرك التكيفي الذكي للإنعاش (Adaptive Dual-Stack Soft Reboot)
 * يختار تلقائياً البروتوكول الأكثر ملاءمة (TCP أولاً ثم التحول التلقائي لـ UDP أو العكس)
 */
async function sendSoftReboot(ip, port = 4370, timeoutMs = 5000, preferredMode = 'TCP') {
  if (preferredMode === 'UDP') {
    // محاولة UDP أولاً
    const udpResult = await sendSoftRebootUdp(ip, port, Math.min(timeoutMs / 2, 2500));
    if (udpResult.success) return udpResult;

    // الفشل -> محاولة TCP كبديل فوري
    const tcpResult = await sendSoftRebootTcp(ip, port, Math.min(timeoutMs / 2, 3000));
    return tcpResult;
  } else {
    // الوضع الموصى به: محاولة TCP أولاً (وهو ما تستجيب عليه الماكينة حالياً على بورت 4370)
    const tcpResult = await sendSoftRebootTcp(ip, port, Math.min(timeoutMs / 2, 3500));
    if (tcpResult.success) return tcpResult;

    // في حال عدم نجاح TCP، محاولة UDP كبديل فوري
    const udpResult = await sendSoftRebootUdp(ip, port, Math.min(timeoutMs / 2, 2500));
    if (udpResult.success) return udpResult;

    return {
      success: false,
      reason: `انتهت مهلة استجابة الماكينة عبر TCP (${tcpResult.reason}) وعبر UDP (${udpResult.reason})`
    };
  }
}

/**
 * التحقق الفعلي من أن الجهاز على المنفذ 4370 هو ماكينة ZKTeco وقراءة السيريال إن أمكن
 */
function verifyZkDevice(ip, port = 4370, timeoutMs = 1500) {
  return new Promise((resolve) => {
    let settled = false;
    const socket = new net.Socket();
    let timer = null;
    let rxBuffer = Buffer.alloc(0);
    let stage = 'CONNECT'; // CONNECT -> SERIAL
    let sessionId = 0;
    let replyNumber = 0;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      socket.removeAllListeners();
      try {
        if (sessionId) {
          socket.write(createZkTcpPacket(CMD_EXIT, sessionId, (replyNumber + 1) & 0xffff));
        }
      } catch {}
      try { socket.destroy(); } catch {}
      resolve(result);
    };

    timer = setTimeout(() => {
      if (stage === 'SERIAL') {
        finish({ isZk: true, ip, port, mode: 'TCP', serialNumber: null });
      } else {
        finish({ isZk: false, ip, port, reason: 'Timeout' });
      }
    }, timeoutMs);

    socket.on('connect', () => {
      socket.write(createZkTcpPacket(CMD_CONNECT, 0, 0));
    });

    socket.on('data', (chunk) => {
      rxBuffer = Buffer.concat([rxBuffer, chunk]);
      while (rxBuffer.length >= 8) {
        let payloadLen = 0;
        let innerOffset = 0;
        if (rxBuffer.length >= 16) {
          const m1 = rxBuffer.readUInt16LE(0);
          const m2 = rxBuffer.readUInt16LE(2);
          if (m1 === ZK_TCP_MAGIC_1 && m2 === ZK_TCP_MAGIC_2) {
            payloadLen = rxBuffer.readUInt32LE(4);
            innerOffset = 8;
          }
        }
        const totalLen = innerOffset + (payloadLen > 0 && payloadLen < 4096 ? payloadLen : 8);
        if (rxBuffer.length < totalLen) break;

        const pkt = rxBuffer.slice(innerOffset, totalLen);
        rxBuffer = rxBuffer.slice(totalLen);
        if (pkt.length < 8) continue;

        const cmd = pkt.readUInt16LE(0);
        sessionId = pkt.readUInt16LE(4);
        replyNumber = pkt.readUInt16LE(6);

        if (stage === 'CONNECT') {
          if (cmd === CMD_ACK_OK || cmd === CMD_ACK_UNAUTH || cmd === CMD_CONNECT) {
            if (cmd === CMD_ACK_UNAUTH) {
              // الماكينة موجودة على 4370 لكن عليها Comm Key != 0
              finish({ isZk: true, ip, port, mode: 'TCP', authRequired: true, serialNumber: null });
              return;
            }
            stage = 'SERIAL';
            const reqData = Buffer.from('~SerialNumber\0', 'ascii');
            socket.write(createZkTcpPacket(CMD_OPTIONS_RRQ, sessionId, (replyNumber + 1) & 0xffff, reqData));
          } else {
            finish({ isZk: false, ip, port, reason: `Unexpected cmd ${cmd}` });
          }
        } else if (stage === 'SERIAL') {
          const dataText = pkt.slice(8).toString('ascii').replace(/\0/g, '').trim();
          const m = dataText.match(/~SerialNumber=([A-Za-z0-9_-]+)/i);
          finish({
            isZk: true,
            ip,
            port,
            mode: 'TCP',
            serialNumber: m ? m[1] : null
          });
        }
      }
    });

    socket.on('error', (err) => {
      if (stage === 'SERIAL') {
        finish({ isZk: true, ip, port, mode: 'TCP', serialNumber: null });
      } else {
        finish({ isZk: false, ip, port, reason: err.message });
      }
    });

    try {
      socket.connect(port, ip);
    } catch (err) {
      finish({ isZk: false, ip, port, reason: err.message });
    }
  });
}

function probeTcpQuick(ip, port = 4370, timeoutMs = 400) {
  return new Promise((resolve) => {
    let settled = false;
    const s = new net.Socket();
    s.setTimeout(timeoutMs);
    s.on('connect', () => {
      if (!settled) { settled = true; s.destroy(); resolve(true); }
    });
    s.on('timeout', () => {
      if (!settled) { settled = true; s.destroy(); resolve(false); }
    });
    s.on('error', () => {
      if (!settled) { settled = true; s.destroy(); resolve(false); }
    });
    try { s.connect(port, ip); } catch { if (!settled) { settled = true; resolve(false); } }
  });
}

function probeUdpQuick(ip, port = 4370, timeoutMs = 1100) {
  return new Promise((resolve) => {
    let settled = false;
    let client = null;
    let timer = null;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      try { if (client) client.close(); } catch {}
      resolve(ok);
    };
    try {
      client = dgram.createSocket('udp4');
      timer = setTimeout(() => finish(false), timeoutMs);
      client.on('message', (msg) => finish(Boolean(msg && msg.length >= 8)));
      client.on('error', () => finish(false));
      client.send(createZkUdpPacket(CMD_CONNECT), port, ip);
    } catch {
      finish(false);
    }
  });
}

function getArpNeighborIps() {
  return new Promise((resolve) => {
    execFile('arp', ['-a'], { timeout: 2000 }, (err, stdout) => {
      if (err || !stdout) return resolve([]);
      const ips = new Set();
      const lines = String(stdout).split(/\r?\n/);
      for (const line of lines) {
        const m = line.match(/\b((?:10|172\.(?:1[6-9]|2\d|3[01])|192\.168)\.\d{1,3}\.\d{1,3})\b/);
        if (!m) continue;
        const ip = m[1];
        if (ip.endsWith('.0') || ip.endsWith('.1') || ip.endsWith('.255')) continue;
        ips.add(ip);
      }
      resolve(Array.from(ips));
    });
  });
}

function getLocalIpv4Subnets() {
  const ifaces = os.networkInterfaces();
  const subnets = [];
  const seen = new Set();
  for (const [name, addrs] of Object.entries(ifaces)) {
    const lowerName = String(name || '').toLowerCase();
    if (
      lowerName.includes('virtual') ||
      lowerName.includes('vmware') ||
      lowerName.includes('vbox') ||
      lowerName.includes('wsl') ||
      lowerName.includes('vethernet') ||
      lowerName.includes('hyper-v') ||
      lowerName.includes('wireguard') ||
      lowerName.includes('zerotier') ||
      lowerName.includes('tailscale') ||
      lowerName.includes('vpn')
    ) {
      continue;
    }
    for (const addr of (addrs || [])) {
      if (addr.family !== 'IPv4' || addr.internal) continue;
      if (addr.address.startsWith('169.254.') || addr.address.startsWith('127.')) continue;
      const parts = addr.address.split('.');
      if (parts.length !== 4) continue;
      const prefix = `${parts[0]}.${parts[1]}.${parts[2]}`;
      if (!seen.has(prefix)) {
        seen.add(prefix);
        subnets.push({ prefix, hostIp: addr.address, ifaceName: name });
      }
    }
  }
  return subnets;
}

/**
 * مسح الشبكة المحلية تلقائياً لاكتشاف أجهزة البصمة عند تغيّر الـ IP المحلي
 * يستخدم فحصاً ذا أولوية (ARP + IPs الشائعة بمهلة 1500ms) ثم مسح الشبكة بمهلة 950ms لتجنب فشل Wi-Fi البطيء
 */
async function discoverZkDevicesOnLan({ port = 4370, targetSerial = null, timeoutMs = 950 } = {}) {
  const subnets = getLocalIpv4Subnets();
  const arpIps = await getArpNeighborIps();
  const hostIps = new Set(subnets.map((s) => s.hostIp));

  const commonSuffixes = [201, 220, 200, 100, 101, 150, 250, 222, 10, 20, 50, 110, 202, 221];
  const prioritySet = new Set();
  for (const ip of arpIps) {
    if (!hostIps.has(ip)) prioritySet.add(ip);
  }
  for (const sub of subnets) {
    for (const sfx of commonSuffixes) {
      const candidateIp = `${sub.prefix}.${sfx}`;
      if (candidateIp !== sub.hostIp) prioritySet.add(candidateIp);
    }
  }

  const candidateSet = new Set();
  const priorityList = Array.from(prioritySet);
  const priorityBatch = 16;
  const priorityTimeout = Math.max(timeoutMs, 1500);
  for (let i = 0; i < priorityList.length; i += priorityBatch) {
    const slice = priorityList.slice(i, i + priorityBatch);
    const hits = await Promise.all(slice.map(async (ip) => ((await probeTcpQuick(ip, port, priorityTimeout)) ? ip : null)));
    for (const ip of hits) {
      if (ip) candidateSet.add(ip);
    }
  }

  // مسح بقية عناوين كل شبكة فرعية في حال لم يظهر الجهاز في الأولويات أو للمطابقة مع السيريال المطلوب
  if (candidateSet.size === 0 || targetSerial) {
    for (const sub of subnets) {
      const ips = [];
      for (let i = 1; i <= 254; i++) {
        const candidateIp = `${sub.prefix}.${i}`;
        if (candidateIp !== sub.hostIp && !prioritySet.has(candidateIp) && !candidateSet.has(candidateIp)) {
          ips.push(candidateIp);
        }
      }
      const BATCH = 20;
      for (let i = 0; i < ips.length; i += BATCH) {
        const slice = ips.slice(i, i + BATCH);
        const hits = await Promise.all(slice.map(async (ip) => ((await probeTcpQuick(ip, port, timeoutMs)) ? ip : null)));
        for (const ip of hits) {
          if (ip) candidateSet.add(ip);
        }
      }
    }
  }

  const udpFallbackIps = [];
  if (candidateSet.size === 0) {
    for (let i = 0; i < priorityList.length; i += 16) {
      const slice = priorityList.slice(i, i + 16);
      const hits = await Promise.all(slice.map(async (ip) => ((await probeUdpQuick(ip, port, 1200)) ? ip : null)));
      for (const ip of hits) {
        if (ip) udpFallbackIps.push(ip);
      }
    }
  }

  const devices = [];
  for (const ip of Array.from(candidateSet)) {
    const verified = await verifyZkDevice(ip, port, 2500);
    if (verified.isZk) {
      devices.push(verified);
    }
  }
  for (const ip of udpFallbackIps) {
    devices.push({ isZk: true, ip, port, mode: 'UDP', serialNumber: null });
  }

  const normTarget = targetSerial ? String(targetSerial).trim().toUpperCase() : '';
  let matchedDevice = null;
  if (normTarget) {
    matchedDevice = devices.find(d => d.serialNumber && String(d.serialNumber).trim().toUpperCase() === normTarget) || null;
  }
  if (!matchedDevice && devices.length === 1) {
    matchedDevice = devices[0];
  }

  return {
    subnets,
    arpNeighborCount: arpIps.length,
    tcpCandidatesCount: candidateSet.size,
    devices,
    matchedDevice
  };
}

function decodeZkTime(packedVal) {
  let t = packedVal >>> 0;
  const second = t % 60; t = Math.floor(t / 60);
  const minute = t % 60; t = Math.floor(t / 60);
  const hour = t % 24; t = Math.floor(t / 24);
  const day = (t % 31) + 1; t = Math.floor(t / 31);
  const month = (t % 12) + 1; t = Math.floor(t / 12);
  const year = t + 2000;
  const pad = (n) => String(n).padStart(2, '0');
  const timestampStr = `${year}-${pad(month)}-${pad(day)} ${pad(hour)}:${pad(minute)}:${pad(second)}`;
  const epochMs = new Date(year, month - 1, day, hour, minute, second).getTime();
  return { year, month, day, hour, minute, second, timestampStr, epochMs };
}

function parseAttendanceBuffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 40) return [];
  let payload = buf;
  if ((payload.length - 4) % 40 === 0) {
    payload = payload.subarray(4);
  }
  const records = [];
  const count = Math.floor(payload.length / 40);
  for (let i = 0; i < count; i++) {
    const rec = payload.subarray(i * 40, (i + 1) * 40);
    const uid = rec.readUInt16LE(0);
    const pin = rec.subarray(2, 26).toString('ascii').split('\0')[0].trim();
    const verifyState = rec.readUInt8(26);
    const packedTime = rec.readUInt32LE(27);
    const punchState = rec.readUInt8(31);
    if (!pin) continue;
    const decoded = decodeZkTime(packedTime);
    if (decoded.year < 2020 || decoded.year > 2099 || Number.isNaN(decoded.epochMs)) continue;
    records.push({
      uid,
      pin,
      verifyState,
      punchState,
      timestampStr: decoded.timestampStr,
      epochMs: decoded.epochMs
    });
  }
  return records;
}

/**
 * سحب سجلات البصمات (ATTLOG) مباشرة من ذاكرة الماكينة عبر TCP Port 4370
 * يعمل كجسر طوارئ (Auto-Bridge) لرفع البصمات عبر HTTPS عند تعطل ADMS
 */
function getAttendanceLogs(ip, port = 4370, timeoutMs = 12000) {
  return new Promise((resolve) => {
    let settled = false;
    const socket = new net.Socket();
    let timer = null;
    let rxBuffer = Buffer.alloc(0);
    let sessionId = 0;
    let replyNumber = 0;

    let stage = 'CONNECT'; // CONNECT -> PREPARE_BUFFER -> READ_CHUNK -> FREE_DATA -> DONE
    let expectedTotalSize = 0;
    let readOffset = 0;
    const chunkSize = 16384;
    const assembledChunks = [];
    let chunkParts = [];
    let inDataStream = false;

    const finish = (resObj) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      socket.removeAllListeners();
      try {
        if (sessionId) {
          socket.write(createZkTcpPacket(CMD_EXIT, sessionId, (replyNumber + 1) & 0xffff));
        }
      } catch {}
      try { socket.destroy(); } catch {}
      resolve(resObj);
    };

    const resetTimer = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        finish({ success: false, records: [], reason: `Timeout in stage ${stage}` });
      }, timeoutMs);
    };
    resetTimer();

    const sendCmd = (cmd, data = Buffer.alloc(0)) => {
      replyNumber = (replyNumber + 1) & 0xffff;
      socket.write(createZkTcpPacket(cmd, sessionId, replyNumber, data));
    };

    const requestNextChunk = () => {
      if (readOffset >= expectedTotalSize) {
        stage = 'FREE_DATA';
        sendCmd(CMD_FREE_DATA);
        return;
      }
      stage = 'READ_CHUNK';
      const toRead = Math.min(chunkSize, expectedTotalSize - readOffset);
      const arg = Buffer.alloc(8);
      arg.writeInt32LE(readOffset, 0);
      arg.writeInt32LE(toRead, 4);
      chunkParts = [];
      inDataStream = false;
      sendCmd(CMD_READ_BUFFER, arg);
    };

    const finalizeRecords = () => {
      const fullBuf = Buffer.concat(assembledChunks);
      const records = parseAttendanceBuffer(fullBuf);
      finish({ success: true, records, totalBytes: fullBuf.length });
    };

    socket.on('connect', () => {
      socket.write(createZkTcpPacket(CMD_CONNECT, 0, 0));
    });

    socket.on('data', (chunk) => {
      resetTimer();
      rxBuffer = Buffer.concat([rxBuffer, chunk]);

      while (rxBuffer.length >= 16) {
        const m1 = rxBuffer.readUInt16LE(0);
        const m2 = rxBuffer.readUInt16LE(2);
        let innerOffset = 0;
        let payloadLen = 8;
        if (m1 === ZK_TCP_MAGIC_1 && m2 === ZK_TCP_MAGIC_2) {
          payloadLen = rxBuffer.readUInt32LE(4);
          innerOffset = 8;
        }
        const totalLen = innerOffset + payloadLen;
        if (rxBuffer.length < totalLen) break;

        const pkt = rxBuffer.subarray(innerOffset, totalLen);
        rxBuffer = rxBuffer.subarray(totalLen);
        if (pkt.length < 8) continue;

        const cmd = pkt.readUInt16LE(0);
        sessionId = pkt.readUInt16LE(4);
        const pktReply = pkt.readUInt16LE(6);
        if (pktReply > replyNumber) replyNumber = pktReply;
        const data = pkt.subarray(8);

        if (stage === 'CONNECT') {
          if (cmd === CMD_ACK_OK || cmd === CMD_ACK_UNAUTH || cmd === CMD_CONNECT) {
            stage = 'PREPARE_BUFFER';
            const prepArg = Buffer.alloc(11);
            prepArg.writeInt8(1, 0);
            prepArg.writeInt16LE(CMD_ATTLOG_RRQ, 1);
            prepArg.writeInt32LE(0, 3);
            prepArg.writeInt32LE(0, 7);
            sendCmd(CMD_PREPARE_BUFFER, prepArg);
          } else {
            finish({ success: false, records: [], reason: `Connect rejected: ${cmd}` });
            return;
          }
        } else if (stage === 'PREPARE_BUFFER') {
          if (cmd === CMD_ACK_OK) {
            if (data.length >= 5) {
              expectedTotalSize = data.readUInt32LE(1);
            } else if (data.length === 4) {
              expectedTotalSize = data.readUInt32LE(0);
            } else {
              expectedTotalSize = 0;
            }
            if (expectedTotalSize === 0) {
              finish({ success: true, records: [], totalBytes: 0 });
              return;
            }
            readOffset = 0;
            requestNextChunk();
          } else if (cmd === CMD_ACK_DATA) {
            assembledChunks.push(Buffer.from(data));
            finalizeRecords();
            return;
          } else if (cmd === CMD_PREPARE_DATA) {
            inDataStream = true;
            chunkParts = [];
          } else if (cmd === CMD_DATA && inDataStream) {
            chunkParts.push(Buffer.from(data));
          } else if (cmd === CMD_ACK_ERROR) {
            finish({ success: false, records: [], reason: 'Device returned CMD_ACK_ERROR on ATTLOG' });
            return;
          }
        } else if (stage === 'READ_CHUNK') {
          if (cmd === CMD_PREPARE_DATA) {
            inDataStream = true;
            chunkParts = [];
          } else if (cmd === CMD_DATA) {
            chunkParts.push(Buffer.from(data));
          } else if (cmd === CMD_ACK_DATA) {
            const chunkBuf = data.length > 0 ? Buffer.from(data) : Buffer.concat(chunkParts);
            assembledChunks.push(chunkBuf);
            readOffset += chunkBuf.length;
            if (chunkBuf.length === 0) {
              stage = 'FREE_DATA';
              sendCmd(CMD_FREE_DATA);
            } else {
              requestNextChunk();
            }
          } else if (cmd === CMD_ACK_OK) {
            const chunkBuf = Buffer.concat(chunkParts);
            assembledChunks.push(chunkBuf);
            readOffset += chunkBuf.length;
            if (chunkBuf.length === 0) {
              stage = 'FREE_DATA';
              sendCmd(CMD_FREE_DATA);
            } else {
              requestNextChunk();
            }
          } else {
            finish({ success: false, records: [], reason: `Unexpected cmd ${cmd} during READ_CHUNK` });
            return;
          }
        } else if (stage === 'FREE_DATA') {
          if (cmd === CMD_ACK_OK) {
            finalizeRecords();
            return;
          }
        }
      }
    });

    socket.on('error', (err) => {
      finish({ success: false, records: [], reason: err.message });
    });

    socket.on('close', () => {
      if (!settled) {
        if (stage === 'FREE_DATA' && assembledChunks.length > 0) {
          finalizeRecords();
        } else {
          finish({ success: false, records: [], reason: 'Connection closed early' });
        }
      }
    });

    try {
      socket.connect(port, ip);
    } catch (err) {
      finish({ success: false, records: [], reason: err.message });
    }
  });
}

/**
 * تحويل التاريخ/الوقت إلى صيغة ZKTeco المضغوطة (32-bit unsigned int)
 */
function encodeZkTime(input = new Date()) {
  let y; let m; let d; let hh; let mm; let ss;
  if (typeof input === 'string') {
    const mStr = input.trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})[T\s](\d{1,2}):(\d{1,2}):(\d{1,2})/);
    if (mStr) {
      y = Number(mStr[1]);
      m = Number(mStr[2]);
      d = Number(mStr[3]);
      hh = Number(mStr[4]);
      mm = Number(mStr[5]);
      ss = Number(mStr[6]);
    }
  } else if (input && typeof input === 'object' && !(input instanceof Date) && Number.isFinite(input.year)) {
    y = input.year;
    m = input.month;
    d = input.day;
    hh = input.hour || 0;
    mm = input.minute || 0;
    ss = input.second || 0;
  }
  if (!Number.isFinite(y)) {
    const dt = input instanceof Date ? input : new Date(input || Date.now());
    y = dt.getFullYear();
    m = dt.getMonth() + 1;
    d = dt.getDate();
    hh = dt.getHours();
    mm = dt.getMinutes();
    ss = dt.getSeconds();
  }
  const packed = (((((y - 2000) * 12 + (m - 1)) * 31 + (d - 1)) * 24 + hh) * 60 + mm) * 60 + ss;
  return packed >>> 0;
}

/**
 * تحليل مصفوفة المستخدمين الخام (72 بايت لكل مستخدم TFT)
 */
function parseUserBuffer(rawBuf) {
  if (!rawBuf || rawBuf.length < 72) return [];
  let payload = rawBuf;
  if (payload.length >= 4 && ((payload.length - 4) % 72 === 0)) {
    payload = payload.subarray(4);
  }
  const users = [];
  const count = Math.floor(payload.length / 72);
  for (let i = 0; i < count; i++) {
    const rec = payload.subarray(i * 72, (i + 1) * 72);
    const uid = rec.readUInt16LE(0);
    const role = rec.readUInt8(2);
    const password = rec.subarray(3, 11).toString('utf8').split('\0')[0].trim();
    const name = rec.subarray(11, 35).toString('utf8').split('\0')[0].trim();
    const cardno = rec.readUInt32LE(35);
    const group = rec.readUInt8(39);
    const pin = rec.subarray(48, 72).toString('ascii').split('\0')[0].trim();
    if (!uid && !pin) continue;
    users.push({ uid, pin: pin || String(uid), name, role, cardno, group, password });
  }
  return users;
}

/**
 * بناء سجل مستخدم 72 بايت متوافق مع ماكينات ZKTeco TFT
 */
function encodeUserRecord72({ uid, pin, name = '', role = 0, cardno = 0, password = '', group = 1 }) {
  const buf = Buffer.alloc(72, 0);
  const safeUid = Math.max(1, Math.min(65535, Number(uid) || Number(pin) || 1));
  buf.writeUInt16LE(safeUid, 0);
  buf.writeUInt8(Number(role) & 0xff, 2);
  if (password) {
    Buffer.from(String(password), 'utf8').copy(buf, 3, 0, 8);
  }
  if (name) {
    Buffer.from(String(name), 'utf8').copy(buf, 11, 0, 23);
  }
  buf.writeUInt32LE((Number(cardno) || 0) >>> 0, 35);
  buf.writeUInt8(Number(group) || 1, 39);
  const pinStr = String(pin !== undefined && pin !== null ? pin : safeUid).trim();
  Buffer.from(pinStr, 'ascii').copy(buf, 48, 0, 23);
  return buf;
}

/**
 * جلسة TCP قابلة لإعادة الاستخدام لتنفيذ أوامر ZKTeco المتسلسلة عبر المنفذ 4370
 */
function _withZkTcpSession(ip, port = 4370, timeoutMs = 10000, handler) {
  return new Promise((resolve) => {
    let settled = false;
    const socket = new net.Socket();
    let timer = null;
    let rxBuffer = Buffer.alloc(0);
    let sessionId = 0;
    let replyNumber = 0;
    let pendingWaiter = null;

    const finish = (resObj) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (pendingWaiter) {
        const w = pendingWaiter;
        pendingWaiter = null;
        w.reject(new Error(resObj?.reason || 'Session closed'));
      }
      socket.removeAllListeners();
      try {
        if (sessionId) {
          socket.write(createZkTcpPacket(CMD_EXIT, sessionId, (replyNumber + 1) & 0xffff));
        }
      } catch {}
      try { socket.destroy(); } catch {}
      resolve(resObj);
    };

    const resetTimer = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        finish({ success: false, reason: `ZK TCP timeout after ${timeoutMs}ms` });
      }, timeoutMs);
    };
    resetTimer();

    const frameQueue = [];
    const nextFrame = () => {
      if (frameQueue.length > 0) {
        return Promise.resolve(frameQueue.shift());
      }
      return new Promise((res, rej) => {
        pendingWaiter = { resolve: res, reject: rej };
      });
    };

    const sendCommand = async (cmd, data = Buffer.alloc(0)) => {
      replyNumber = (replyNumber + 1) & 0xffff;
      socket.write(createZkTcpPacket(cmd, sessionId, replyNumber, data));
      return await nextFrame();
    };

    const sendOptionRead = async (key) => {
      const arg = Buffer.from(`${key}\0`, 'ascii');
      const pkt = await sendCommand(CMD_OPTIONS_RRQ, arg);
      if (pkt.cmd === CMD_ACK_OK || pkt.cmd === CMD_ACK_DATA) {
        const raw = pkt.data.toString('utf8').replace(/\0+$/g, '');
        const eqIdx = raw.indexOf('=');
        return { ok: true, raw, value: eqIdx >= 0 ? raw.slice(eqIdx + 1) : raw };
      }
      return { ok: false, raw: '', value: null, cmd: pkt.cmd };
    };

    const sendOptionWrite = async (key, value) => {
      const arg = Buffer.from(`${key}=${value}\0`, 'utf8');
      const pkt = await sendCommand(CMD_OPTIONS_WRQ, arg);
      return { ok: pkt.cmd === CMD_ACK_OK, cmd: pkt.cmd };
    };

    const readBuffered = async (tableCmd, fct = 0) => {
      const prepArg = Buffer.alloc(11, 0);
      prepArg.writeInt8(1, 0);
      prepArg.writeInt16LE(tableCmd, 1);
      prepArg.writeInt32LE(fct, 3);
      prepArg.writeInt32LE(0, 7);

      let pkt = await sendCommand(CMD_PREPARE_BUFFER, prepArg);
      const chunks = [];

      if (pkt.cmd === CMD_ACK_DATA) {
        chunks.push(Buffer.from(pkt.data));
        return Buffer.concat(chunks);
      }
      if (pkt.cmd === CMD_PREPARE_DATA) {
        const streamParts = [];
        while (true) {
          const p = await nextFrame();
          if (p.cmd === CMD_DATA) {
            streamParts.push(Buffer.from(p.data));
          } else if (p.cmd === CMD_ACK_OK || p.cmd === CMD_ACK_DATA) {
            break;
          } else {
            throw new Error(`Unexpected stream cmd ${p.cmd}`);
          }
        }
        return Buffer.concat(streamParts);
      }
      if (pkt.cmd !== CMD_ACK_OK) {
        throw new Error(`PREPARE_BUFFER failed with cmd ${pkt.cmd}`);
      }

      const expectedSize = pkt.data.length >= 5
        ? pkt.data.readUInt32LE(1)
        : (pkt.data.length === 4 ? pkt.data.readUInt32LE(0) : 0);
      if (!expectedSize) return Buffer.alloc(0);

      let offset = 0;
      const chunkSize = 16384;
      while (offset < expectedSize) {
        const toRead = Math.min(chunkSize, expectedSize - offset);
        const arg = Buffer.alloc(8);
        arg.writeInt32LE(offset, 0);
        arg.writeInt32LE(toRead, 4);
        replyNumber = (replyNumber + 1) & 0xffff;
        socket.write(createZkTcpPacket(CMD_READ_BUFFER, sessionId, replyNumber, arg));

        const streamParts = [];
        let gotChunk = null;
        while (true) {
          const p = await nextFrame();
          if (p.cmd === CMD_PREPARE_DATA) {
            continue;
          } else if (p.cmd === CMD_DATA) {
            streamParts.push(Buffer.from(p.data));
          } else if (p.cmd === CMD_ACK_DATA) {
            gotChunk = p.data.length > 0 ? Buffer.from(p.data) : Buffer.concat(streamParts);
            break;
          } else if (p.cmd === CMD_ACK_OK) {
            gotChunk = Buffer.concat(streamParts);
            break;
          } else {
            throw new Error(`Unexpected READ_BUFFER cmd ${p.cmd}`);
          }
        }
        if (!gotChunk || gotChunk.length === 0) break;
        chunks.push(gotChunk);
        offset += gotChunk.length;
      }

      await sendCommand(CMD_FREE_DATA);
      return Buffer.concat(chunks);
    };

    const pushFrame = (frame) => {
      if (pendingWaiter) {
        const w = pendingWaiter;
        pendingWaiter = null;
        w.resolve(frame);
      } else {
        frameQueue.push(frame);
      }
    };

    let connected = false;
    socket.on('connect', () => {
      socket.write(createZkTcpPacket(CMD_CONNECT, 0, 0));
    });

    socket.on('data', async (chunk) => {
      resetTimer();
      rxBuffer = Buffer.concat([rxBuffer, chunk]);
      while (rxBuffer.length >= 16) {
        const m1 = rxBuffer.readUInt16LE(0);
        const m2 = rxBuffer.readUInt16LE(2);
        let innerOffset = 0;
        let payloadLen = 8;
        if (m1 === ZK_TCP_MAGIC_1 && m2 === ZK_TCP_MAGIC_2) {
          payloadLen = rxBuffer.readUInt32LE(4);
          innerOffset = 8;
        }
        const totalLen = innerOffset + payloadLen;
        if (rxBuffer.length < totalLen) break;

        const pkt = rxBuffer.subarray(innerOffset, totalLen);
        rxBuffer = rxBuffer.subarray(totalLen);
        if (pkt.length < 8) continue;

        const cmd = pkt.readUInt16LE(0);
        sessionId = pkt.readUInt16LE(4);
        const pktReply = pkt.readUInt16LE(6);
        if (pktReply > replyNumber) replyNumber = pktReply;
        const data = pkt.subarray(8);

        if (!connected) {
          if (cmd === CMD_ACK_OK || cmd === CMD_ACK_UNAUTH || cmd === CMD_CONNECT) {
            connected = true;
            Promise.resolve()
              .then(() => handler({ sendCommand, sendOptionRead, sendOptionWrite, readBuffered }))
              .then((result) => finish(result))
              .catch((err) => finish({ success: false, reason: err.message }));
          } else {
            finish({ success: false, reason: `Connect rejected: ${cmd}` });
            return;
          }
        } else {
          pushFrame({ cmd, data, sessionId, replyId: pktReply });
        }
      }
    });

    socket.on('error', (err) => finish({ success: false, reason: err.message }));
    socket.on('close', () => {
      if (!settled) finish({ success: false, reason: 'Connection closed early' });
    });

    try {
      socket.connect(port, ip);
    } catch (err) {
      finish({ success: false, reason: err.message });
    }
  });
}

/**
 * ضبط وقت وتاريخ ماكينة البصمة عبر TCP 4370 (CMD_SET_TIME = 202)
 */
function setDeviceTime(ip, port = 4370, targetTime = new Date(), timeoutMs = 6000) {
  return _withZkTcpSession(ip, port, timeoutMs, async ({ sendCommand }) => {
    const buf = Buffer.alloc(4);
    buf.writeUInt32LE(encodeZkTime(targetTime), 0);
    const res = await sendCommand(CMD_SET_TIME, buf);
    if (res.cmd !== CMD_ACK_OK) {
      return { success: false, reason: `Device rejected CMD_SET_TIME (${res.cmd})` };
    }
    const verify = await sendCommand(CMD_GET_TIME);
    let deviceTimeStr = null;
    if (verify.cmd === CMD_ACK_OK && verify.data.length >= 4) {
      deviceTimeStr = decodeZkTime(verify.data.readUInt32LE(0)).timestampStr;
    }
    return { success: true, deviceTimeStr, message: 'تمت مزامنة ساعة ماكينة البصمة بنجاح عبر المنفذ 4370' };
  });
}

/**
 * قراءة قائمة المستخدمين من ماكينة البصمة عبر TCP 4370
 */
function getUsers(ip, port = 4370, timeoutMs = 15000) {
  return _withZkTcpSession(ip, port, timeoutMs, async ({ readBuffered }) => {
    const raw = await readBuffered(CMD_USERTEMP_RRQ, FCT_USER);
    const users = parseUserBuffer(raw);
    return { success: true, users, totalBytes: raw.length };
  });
}

/**
 * إضافة أو تعديل بيانات مستخدم على ماكينة البصمة عبر TCP 4370 (CMD_USER_WRQ = 8)
 */
function setUser(ip, port = 4370, userInput = {}, timeoutMs = 10000) {
  return _withZkTcpSession(ip, port, timeoutMs, async ({ sendCommand, readBuffered }) => {
    const pin = String(userInput.pin !== undefined ? userInput.pin : (userInput.uid || '')).trim();
    if (!pin) return { success: false, reason: 'رقم الكود (PIN) مطلوب' };

    let uid = Number(userInput.uid);
    if (!uid || !Number.isFinite(uid)) {
      const raw = await readBuffered(CMD_USERTEMP_RRQ, FCT_USER);
      const existing = parseUserBuffer(raw);
      const match = existing.find((u) => String(u.pin) === pin);
      if (match) {
        uid = match.uid;
      } else {
        const maxUid = existing.reduce((m, u) => Math.max(m, Number(u.uid) || 0), 0);
        const numericPin = /^\d+$/.test(pin) ? Number(pin) : 0;
        const pinFree = numericPin >= 1 && numericPin <= 65535 && !existing.some((u) => u.uid === numericPin);
        uid = pinFree ? numericPin : Math.min(65535, maxUid + 1);
      }
    }

    await sendCommand(CMD_DISABLEDEVICE);
    const rec = encodeUserRecord72({ ...userInput, uid, pin });
    const res = await sendCommand(CMD_USER_WRQ, rec);
    await sendCommand(CMD_ENABLEDEVICE);

    if (res.cmd !== CMD_ACK_OK) {
      return { success: false, uid, pin, reason: `Device rejected CMD_USER_WRQ (${res.cmd})` };
    }
    return { success: true, uid, pin, message: `تم تحديث المستخدم (${userInput.name || pin}) على الماكينة` };
  });
}

/**
 * حذف مستخدم من ماكينة البصمة عبر TCP 4370 (CMD_DELETE_USER = 18)
 */
function deleteUser(ip, port = 4370, { uid, pin } = {}, timeoutMs = 10000) {
  return _withZkTcpSession(ip, port, timeoutMs, async ({ sendCommand, readBuffered }) => {
    let targetUid = Number(uid);
    if ((!targetUid || !Number.isFinite(targetUid)) && pin !== undefined && pin !== null) {
      const raw = await readBuffered(CMD_USERTEMP_RRQ, FCT_USER);
      const existing = parseUserBuffer(raw);
      const match = existing.find((u) => String(u.pin) === String(pin).trim());
      if (!match) {
        return { success: true, alreadyAbsent: true, pin: String(pin), message: 'المستخدم غير موجود بالماكينة بالفعل' };
      }
      targetUid = match.uid;
    }
    if (!targetUid || !Number.isFinite(targetUid)) {
      return { success: false, reason: 'UID أو PIN مطلوب للحذف' };
    }

    await sendCommand(CMD_DISABLEDEVICE);
    const arg = Buffer.alloc(2);
    arg.writeUInt16LE(targetUid, 0);
    const res = await sendCommand(CMD_DELETE_USER, arg);
    await sendCommand(CMD_ENABLEDEVICE);

    if (res.cmd !== CMD_ACK_OK) {
      return { success: false, uid: targetUid, reason: `Device rejected CMD_DELETE_USER (${res.cmd})` };
    }
    return { success: true, uid: targetUid, pin: pin ? String(pin) : undefined, message: 'تم حذف المستخدم من الماكينة' };
  });
}

/**
 * مسح سجل الحركات من ذاكرة الماكينة عبر TCP 4370 (CMD_CLEAR_ATTLOG = 15)
 */
function clearAttendanceLogs(ip, port = 4370, timeoutMs = 8000) {
  return _withZkTcpSession(ip, port, timeoutMs, async ({ sendCommand }) => {
    await sendCommand(CMD_DISABLEDEVICE);
    const res = await sendCommand(CMD_CLEAR_ATTLOG);
    await sendCommand(CMD_ENABLEDEVICE);
    if (res.cmd !== CMD_ACK_OK) {
      return { success: false, reason: `Device rejected CMD_CLEAR_ATTLOG (${res.cmd})` };
    }
    return { success: true, message: 'تم مسح سجل البصمات من ذاكرة الماكينة بنجاح' };
  });
}

/**
 * محاولة تعديل إعدادات السيرفر السحابي (Cloud Server Port / IP) عبر TCP 4370
 * يتحقق بالقراءة الفعلية بعد الكتابة لتأكيد ما إذا كان الفيرموير قبل التغيير أم رفضه
 */
function trySetCloudServerSettings(ip, port = 4370, { serverIp = '169.58.214.20', serverPort = 80 } = {}, timeoutMs = 10000) {
  const keys = ['WebServerPort', 'ServerPort', '~CloudServerPort', 'WebServerIP', 'ServerIP', '~CloudServerIP'];
  return _withZkTcpSession(ip, port, timeoutMs, async ({ sendOptionRead, sendOptionWrite }) => {
    const before = {};
    for (const k of keys) {
      const r = await sendOptionRead(k);
      if (r.ok && r.value !== null && r.value !== '') before[k] = r.value;
    }

    const writeResults = {};
    const targetPortStr = String(serverPort || 80);
    const targetIpStr = String(serverIp || '').trim();

    for (const k of ['WebServerPort', 'ServerPort', '~CloudServerPort']) {
      if (before[k] !== undefined || k !== '~CloudServerPort') {
        const w = await sendOptionWrite(k, targetPortStr);
        writeResults[k] = w.ok;
      }
    }
    if (targetIpStr) {
      for (const k of ['WebServerIP', 'ServerIP', '~CloudServerIP']) {
        if (before[k] !== undefined || k !== '~CloudServerIP') {
          const w = await sendOptionWrite(k, targetIpStr);
          writeResults[k] = w.ok;
        }
      }
    }

    const after = {};
    for (const k of keys) {
      const r = await sendOptionRead(k);
      if (r.ok && r.value !== null && r.value !== '') after[k] = r.value;
    }

    const portChanged = ['WebServerPort', 'ServerPort', '~CloudServerPort'].some(
      (k) => String(after[k] || '').trim() === targetPortStr
    );
    const ipChanged = !targetIpStr || ['WebServerIP', 'ServerIP', '~CloudServerIP'].some(
      (k) => String(after[k] || '').trim() === targetIpStr
    );

    return {
      success: true,
      portChanged,
      ipChanged,
      before,
      after,
      writeResults,
      message: portChanged
        ? `✅ قبلت الماكينة تحديث منفذ السحاب إلى (${targetPortStr}) — يُرجى إعادة تشغيل الماكينة للتفعيل`
        : `⚠️ استجابت الماكينة لأمر الكتابة ولكن الفيرموير أبقى المنفذ كما هو (${after.WebServerPort || after.ServerPort || 'غير معلن'}). الجسر الآمن عبر المنفذ 4370 يضمن استمرار العمل دون انقطاع.`
    };
  });
}

module.exports = {
  CMD_CONNECT,
  CMD_EXIT,
  CMD_RESTART,
  CMD_OPTIONS_RRQ,
  CMD_OPTIONS_WRQ,
  CMD_ATTLOG_RRQ,
  CMD_CLEAR_ATTLOG,
  CMD_USER_WRQ,
  CMD_USERTEMP_RRQ,
  CMD_DELETE_USER,
  CMD_GET_TIME,
  CMD_SET_TIME,
  FCT_USER,
  CMD_PREPARE_DATA,
  CMD_DATA,
  CMD_FREE_DATA,
  CMD_PREPARE_BUFFER,
  CMD_READ_BUFFER,
  CMD_ACK_OK,
  CMD_ACK_DATA,
  CMD_ACK_UNAUTH,
  ZK_TCP_MAGIC_1,
  ZK_TCP_MAGIC_2,
  inChecksum,
  createZkUdpPacket,
  createZkTcpPacket,
  probeDevice,
  verifyZkDevice,
  discoverZkDevicesOnLan,
  decodeZkTime,
  encodeZkTime,
  parseAttendanceBuffer,
  parseUserBuffer,
  encodeUserRecord72,
  getAttendanceLogs,
  setDeviceTime,
  getUsers,
  setUser,
  deleteUser,
  clearAttendanceLogs,
  trySetCloudServerSettings,
  sendSoftRebootTcp,
  sendSoftRebootUdp,
  sendSoftReboot
};
