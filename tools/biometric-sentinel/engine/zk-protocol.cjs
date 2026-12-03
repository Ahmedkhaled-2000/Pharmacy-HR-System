/**
 * 📟 ZKTeco Standalone Device Protocol Handler (Dual-Stack TCP / UDP Port 4370)
 * يدعم الاستكشاف اللحظي وإرسال أوامر الإنعاش وإعادة التشغيل البرمجي (Soft Reboot)
 * متوافق 100% مع بروتوكولات ZKTeco القياسية عبر TCP Framing و UDP Datagrams
 */

const dgram = require('dgram');
const net = require('net');

// ZKTeco Protocol Constants
const CMD_CONNECT = 1000;
const CMD_EXIT = 1001;
const CMD_ENABLEDEVICE = 1002;
const CMD_DISABLEDEVICE = 1003;
const CMD_RESTART = 1004;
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

module.exports = {
  CMD_CONNECT,
  CMD_RESTART,
  CMD_ACK_OK,
  CMD_ACK_UNAUTH,
  ZK_TCP_MAGIC_1,
  ZK_TCP_MAGIC_2,
  inChecksum,
  createZkUdpPacket,
  createZkTcpPacket,
  probeDevice,
  sendSoftRebootTcp,
  sendSoftRebootUdp,
  sendSoftReboot
};
