/**
 * 📟 ZKTeco Standalone Device Protocol Handler (UDP / TCP Port 4370)
 * يدعم الاستكشاف اللحظي وإرسال أوامر الإنعاش وإعادة التشغيل البرمجي (Soft Reboot)
 */

const dgram = require('dgram');
const net = require('net');

const CMD_CONNECT = 1000;
const CMD_EXIT = 1001;
const CMD_ENABLEDEVICE = 1002;
const CMD_DISABLEDEVICE = 1003;
const CMD_RESTART = 1004;
const CMD_ACK_OK = 2000;
const CMD_ACK_ERROR = 2001;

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
  if (data.length > 0) {
    data.copy(buf, 8);
  }
  const chk = inChecksum(buf);
  buf.writeUInt16LE(chk, 2);
  return buf;
}

/**
 * فحص استجابة الماكينة على الشبكة المحلية
 */
function probeDevice(ip, port = 4370, timeoutMs = 2000) {
  return new Promise((resolve) => {
    let resolved = false;

    // 1. فحص TCP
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
 * إرسال أمر إعادة التشغيل البرمجية (Soft Reboot) عبر بروتوكول ZKTeco
 */
function sendSoftReboot(ip, port = 4370, timeoutMs = 4000) {
  return new Promise((resolve) => {
    let resolved = false;
    const client = dgram.createSocket('udp4');
    let sessionId = 0;
    let replyNumber = 0;

    const timer = setTimeout(() => {
      if (!resolved) {
        resolved = true;
        try { client.close(); } catch {}
        resolve({ success: false, reason: 'انتهت مهلة استجابة الماكينة (Timeout)' });
      }
    }, timeoutMs);

    client.on('message', (msg) => {
      if (msg.length < 8) return;
      const responseCmd = msg.readUInt16LE(0);
      sessionId = msg.readUInt16LE(4);
      replyNumber = msg.readUInt16LE(6);

      if (responseCmd === CMD_ACK_OK || responseCmd === CMD_CONNECT) {
        // تم قبول الاتصال بنجاح -> إرسال أمر إعادة التشغيل فوراً
        const rebootPkt = createZkUdpPacket(CMD_RESTART, sessionId, replyNumber + 1);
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
                resolve({ success: true, message: 'تم إرسال أمر إعادة التشغيل (Soft Reboot) بنجاح!' });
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

module.exports = {
  probeDevice,
  sendSoftReboot
};
