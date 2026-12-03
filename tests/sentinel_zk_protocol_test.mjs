import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'net';
import dgram from 'dgram';
import http from 'http';

// Load zk-protocol & sentinel daemon
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const zk = require('../tools/biometric-sentinel/engine/zk-protocol.cjs');
const SentinelDaemon = require('../tools/biometric-sentinel/engine/sentinel-daemon.cjs');

test('ZKTeco Protocol - inChecksum calculates valid checksum', () => {
  const buf = Buffer.alloc(8);
  buf.writeUInt16LE(1000, 0); // CMD_CONNECT
  buf.writeUInt16LE(0, 2);
  buf.writeUInt16LE(0, 4);
  buf.writeUInt16LE(0, 6);
  
  const chk = zk.inChecksum(buf);
  assert.equal(typeof chk, 'number');
  assert.ok(chk > 0 && chk <= 0xffff);
});

test('ZKTeco Protocol - createZkUdpPacket constructs correct 8-byte packet', () => {
  const pkt = zk.createZkUdpPacket(1000, 12, 1);
  assert.equal(pkt.length, 8);
  assert.equal(pkt.readUInt16LE(0), 1000); // command
  assert.ok(pkt.readUInt16LE(2) !== 0);    // checksum
  assert.equal(pkt.readUInt16LE(4), 12);   // sessionId
  assert.equal(pkt.readUInt16LE(6), 1);    // replyNumber
});

test('ZKTeco Protocol - createZkTcpPacket constructs correct TCP frame with magic header', () => {
  const pkt = zk.createZkTcpPacket(1000, 12, 1);
  assert.equal(pkt.length, 16);
  
  // TCP magic header: 0x50, 0x50, 0x82, 0x7d
  assert.equal(pkt[0], 0x50);
  assert.equal(pkt[1], 0x50);
  assert.equal(pkt[2], 0x82);
  assert.equal(pkt[3], 0x7d);
  
  // Payload length: 8 bytes
  assert.equal(pkt.readUInt32LE(4), 8);
  
  // Inner command
  assert.equal(pkt.readUInt16LE(8), 1000);
  assert.equal(pkt.readUInt16LE(12), 12);
  assert.equal(pkt.readUInt16LE(14), 1);
});

test('ZKTeco Protocol - sendSoftRebootTcp successfully completes handshake and reboot with mock device', async () => {
  const testPort = 14371;
  let receivedConnect = false;
  let receivedRestart = false;
  
  const server = net.createServer((socket) => {
    socket.on('data', (data) => {
      if (data.length >= 16) {
        const magic1 = data.readUInt16LE(0);
        const magic2 = data.readUInt16LE(2);
        const cmd = data.readUInt16LE(8);
        
        if (magic1 === 0x5050 && magic2 === 0x7d82) {
          if (cmd === 1000) { // CMD_CONNECT
            receivedConnect = true;
            const ackPkt = zk.createZkTcpPacket(2000, 555, 1);
            socket.write(ackPkt);
          } else if (cmd === 1004) { // CMD_RESTART
            receivedRestart = true;
            const ackPkt = zk.createZkTcpPacket(2000, 555, 2);
            socket.write(ackPkt);
            setTimeout(() => socket.destroy(), 50);
          }
        }
      }
    });
  });

  await new Promise((resolve) => server.listen(testPort, '127.0.0.1', resolve));

  try {
    const res = await zk.sendSoftRebootTcp('127.0.0.1', testPort, 2000);
    assert.equal(res.success, true);
    assert.equal(receivedConnect, true);
    assert.equal(receivedRestart, true);
    assert.equal(res.protocol, 'TCP');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('ZKTeco Protocol - sendSoftRebootTcp handles immediate socket drop upon CMD_RESTART as reboot success', async () => {
  const testPort = 14372;
  let receivedRestart = false;
  
  const server = net.createServer((socket) => {
    socket.on('data', (data) => {
      if (data.length >= 16) {
        const cmd = data.readUInt16LE(8);
        if (cmd === 1000) {
          const ackPkt = zk.createZkTcpPacket(2000, 777, 1);
          socket.write(ackPkt);
        } else if (cmd === 1004) {
          receivedRestart = true;
          // Device CPU instantly resets, severing TCP socket immediately without ACK
          socket.destroy();
        }
      }
    });
  });

  await new Promise((resolve) => server.listen(testPort, '127.0.0.1', resolve));

  try {
    const res = await zk.sendSoftRebootTcp('127.0.0.1', testPort, 2000);
    assert.equal(res.success, true);
    assert.equal(receivedRestart, true);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('ZKTeco Protocol - sendSoftReboot falls back from TCP to UDP when TCP is closed', async () => {
  const testPort = 14373;
  let receivedUdpRestart = false;

  // Create mock UDP server
  const udpServer = dgram.createSocket('udp4');
  udpServer.on('message', (msg, rinfo) => {
    if (msg.length >= 8) {
      const cmd = msg.readUInt16LE(0);
      if (cmd === 1000) { // CMD_CONNECT
        const ack = zk.createZkUdpPacket(2000, 888, 1);
        udpServer.send(ack, rinfo.port, rinfo.address);
      } else if (cmd === 1004) { // CMD_RESTART
        receivedUdpRestart = true;
        const ack = zk.createZkUdpPacket(2000, 888, 2);
        udpServer.send(ack, rinfo.port, rinfo.address);
      }
    }
  });

  await new Promise((resolve) => udpServer.bind(testPort, '127.0.0.1', resolve));

  try {
    // Port 14373 has no TCP server, only UDP server
    const res = await zk.sendSoftReboot('127.0.0.1', testPort, 3000, 'TCP');
    assert.equal(res.success, true);
    assert.equal(res.protocol, 'UDP');
    assert.equal(receivedUdpRestart, true);
  } finally {
    await new Promise((resolve) => udpServer.close(resolve));
  }
});

test('Sentinel Daemon - triggerSoftReboot utilizes Cloud ADMS Fallback when local device is unreachable', async () => {
  const mockCloudPort = 15000;
  let receivedCloudRebootReq = false;

  // Create mock Cloud Server with ADMS reboot route
  const cloudServer = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url.includes('/reboot')) {
      receivedCloudRebootReq = true;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, message: 'Command queued' }));
    } else {
      res.writeHead(404);
      res.end();
    }
  });

  await new Promise((resolve) => cloudServer.listen(mockCloudPort, '127.0.0.1', resolve));

  try {
    const daemon = new SentinelDaemon();
    daemon.settings.deviceIp = '127.0.0.1';
    daemon.settings.devicePort = 19999; // Closed port
    daemon.settings.cloudIp = '127.0.0.1:15000'; // Target mock cloud
    daemon.settings.deviceSerial = 'TEST_SN_123';
    daemon.state.internet.status = 'online';

    // Mock triggerCloudReboot with mock port
    daemon.triggerCloudReboot = function() {
      return new Promise((resolve) => {
        const req = http.request({
          hostname: '127.0.0.1',
          port: mockCloudPort,
          path: `/api/biometrics/devices/${daemon.settings.deviceSerial}/reboot`,
          method: 'POST'
        }, (res) => {
          resolve({ ok: res.statusCode === 200 });
        });
        req.on('error', () => resolve({ ok: false }));
        req.end();
      });
    };

    const res = await daemon.triggerSoftReboot(false);
    assert.equal(res.success, true);
    assert.equal(receivedCloudRebootReq, true);
    assert.equal(daemon.state.autoHealCount, 1);
  } finally {
    await new Promise((resolve) => cloudServer.close(resolve));
  }
});
