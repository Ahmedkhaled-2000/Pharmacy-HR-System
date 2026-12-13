import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'net';
import dgram from 'dgram';
import http from 'http';
import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';

// Load zk-protocol & sentinel daemon
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const zk = require('../tools/biometric-sentinel/engine/zk-protocol.cjs');
const SentinelDaemon = require('../tools/biometric-sentinel/engine/sentinel-daemon.cjs');
const admsProxy = require('../tools/biometric-sentinel/engine/adms-proxy.cjs');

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

test('ZKTeco Protocol - verifyZkDevice confirms ZKTeco handshake and reads ~SerialNumber', async () => {
  const testPort = 14374;
  const server = net.createServer((socket) => {
    socket.on('data', (data) => {
      if (data.length < 16) return;
      const cmd = data.readUInt16LE(8);
      if (cmd === 1000) {
        socket.write(zk.createZkTcpPacket(2000, 321, 1));
      } else if (cmd === 11) { // CMD_OPTIONS_RRQ
        const payload = Buffer.from('~SerialNumber=EUF7242701598\0', 'ascii');
        socket.write(zk.createZkTcpPacket(2000, 321, 2, payload));
      } else if (cmd === 1001) {
        socket.destroy();
      }
    });
  });

  await new Promise((resolve) => server.listen(testPort, '127.0.0.1', resolve));
  try {
    const res = await zk.verifyZkDevice('127.0.0.1', testPort, 1500);
    assert.equal(res.isZk, true);
    assert.equal(res.serialNumber, 'EUF7242701598');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('Sentinel Daemon - checks /api/ping and /heartbeat-status without hitting /iclock/cdata and enforces cooldown & circuit breaker', async () => {
  let cdataHitCount = 0;
  let pingHitCount = 0;
  let heartbeatStatusHitCount = 0;
  let softRebootCount = 0;
  let hardwareOnlineMock = false;
  let currentClientIp = '156.192.226.100';

  const mockCloud = http.createServer((req, res) => {
    if (req.url.includes('/iclock/cdata')) {
      cdataHitCount++;
      res.writeHead(200);
      res.end('OK');
      return;
    }
    if (req.url.includes('/api/ping')) {
      pingHitCount++;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok', clientIp: currentClientIp }));
      return;
    }
    if (req.url.includes('/heartbeat-status')) {
      heartbeatStatusHitCount++;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        success: true,
        serialNumber: 'EUF7242701598',
        hardwareOnline: hardwareOnlineMock,
        secondsSinceHardwareHeartbeat: hardwareOnlineMock ? 5 : 240,
        lastHardwareHeartbeat: new Date().toISOString()
      }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  // Mock local ZKTeco port so LAN probe succeeds
  const mockDevice = net.createServer((socket) => {
    socket.on('data', (data) => {
      if (data.length >= 16) {
        const cmd = data.readUInt16LE(8);
        if (cmd === 1000) socket.write(zk.createZkTcpPacket(2000, 111, 1));
        if (cmd === 1004) {
          softRebootCount++;
          socket.write(zk.createZkTcpPacket(2000, 111, 2));
          setTimeout(() => socket.destroy(), 20);
        }
      }
    });
  });

  await new Promise((resolve) => mockCloud.listen(15001, '127.0.0.1', resolve));
  await new Promise((resolve) => mockDevice.listen(14375, '127.0.0.1', resolve));

  try {
    const daemon = new SentinelDaemon('nonexistent-test-path-' + Date.now() + '.json');
    daemon.settings.deviceIp = '127.0.0.1';
    daemon.settings.devicePort = 14375;
    daemon.settings.deviceSerial = 'EUF7242701598';
    daemon.settings.healCooldownSec = 300;
    daemon.settings.maxConsecutiveHeals = 2;
    daemon.settings.bridgeEnabled = false;
    daemon.settings.autoSyncSerial = false;

    daemon.checkInternet = async () => {
      const r = await daemon._fetchJson('http://127.0.0.1:15001/api/ping', 2000);
      return { ok: r.statusCode === 200, latency: 5, clientIp: r.json?.clientIp || null };
    };
    daemon.checkCloudStatus = async () => {
      const r = await daemon._fetchJson('http://127.0.0.1:15001/api/biometrics/devices/EUF7242701598/heartbeat-status', 2000);
      return {
        reachedServer: r.statusCode === 200,
        deviceOnline: Boolean(r.json?.hardwareOnline),
        secondsSinceHeartbeat: r.json?.secondsSinceHardwareHeartbeat ?? null
      };
    };

    // Cycle 1 & 2: device offline on server -> triggers 1st heal on cycle 2
    await daemon.runCycle();
    assert.equal(softRebootCount, 0);
    await daemon.runCycle();
    assert.equal(softRebootCount, 1);
    assert.equal(cdataHitCount, 0);
    assert.equal(pingHitCount, 2);
    assert.equal(heartbeatStatusHitCount, 2);

    // Cycle 3 immediately after: cooldown (300s) MUST block repeat reboot even if IP changes!
    currentClientIp = '156.192.226.200';
    await daemon.runCycle();
    assert.equal(softRebootCount, 1, 'Cooldown must prevent immediate repeat reboot');

    // Simulate cooldown elapsed -> 2nd heal happens
    daemon._lastAutoHealAtMs = Date.now() - 301 * 1000;
    await daemon.runCycle();
    assert.equal(softRebootCount, 2);

    // Simulate cooldown elapsed -> 2 cycles needed after reboot (60s grace) -> circuit breaker blocks 3rd consecutive heal
    daemon._lastAutoHealAtMs = Date.now() - 301 * 1000;
    await daemon.runCycle();
    await daemon.runCycle();
    assert.equal(softRebootCount, 2, 'Circuit breaker must pause auto-heal after maxConsecutiveHeals');
    assert.equal(daemon.state.circuitBreakerActive, true);

    // Device comes back online -> resets circuit breaker & counters
    hardwareOnlineMock = true;
    await daemon.runCycle();
    assert.equal(daemon.state.circuitBreakerActive, false);
    assert.equal(daemon.state.consecutiveHealAttempts, 0);
  } finally {
    await new Promise((resolve) => mockCloud.close(resolve));
    await new Promise((resolve) => mockDevice.close(resolve));
  }
});

function encodeZkTime(year, month, day, hour, minute, second) {
  return ((((((year - 2000) * 12 + (month - 1)) * 31 + (day - 1)) * 24 + hour) * 60 + minute) * 60 + second) >>> 0;
}

function buildMockAttRecord(uid, pin, verifyState, punchState, year, month, day, hour, minute, second) {
  const buf = Buffer.alloc(40);
  buf.writeUInt16LE(uid, 0);
  Buffer.from(String(pin), 'ascii').copy(buf, 2, 0, 24);
  buf.writeUInt8(verifyState, 26);
  buf.writeUInt32LE(encodeZkTime(year, month, day, hour, minute, second), 27);
  buf.writeUInt8(punchState, 31);
  return buf;
}

test('ZKTeco Protocol - getAttendanceLogs pulls and decodes buffered 40-byte ATTLOG records over TCP 4370', async () => {
  const testPort = 14376;
  const now = new Date();
  const r1 = buildMockAttRecord(1, '107', 1, 0, now.getFullYear(), now.getMonth() + 1, now.getDate(), 9, 15, 0);
  const r2 = buildMockAttRecord(2, '1157', 15, 1, now.getFullYear(), now.getMonth() + 1, now.getDate(), 18, 16, 30);
  const sizeHdr = Buffer.alloc(4);
  sizeHdr.writeUInt32LE(80, 0);
  const fullPayload = Buffer.concat([sizeHdr, r1, r2]);

  const server = net.createServer((socket) => {
    socket.on('data', (chunk) => {
      if (chunk.length < 16) return;
      const cmd = chunk.readUInt16LE(8);
      const replyNum = chunk.readUInt16LE(14);
      if (cmd === zk.CMD_CONNECT) {
        socket.write(zk.createZkTcpPacket(zk.CMD_ACK_OK, 901, replyNum));
      } else if (cmd === zk.CMD_PREPARE_BUFFER) {
        const resp = Buffer.alloc(5);
        resp.writeUInt8(1, 0);
        resp.writeUInt32LE(fullPayload.length, 1);
        socket.write(zk.createZkTcpPacket(zk.CMD_ACK_OK, 901, replyNum, resp));
      } else if (cmd === zk.CMD_READ_BUFFER) {
        socket.write(zk.createZkTcpPacket(zk.CMD_ACK_DATA, 901, replyNum, fullPayload));
      } else if (cmd === zk.CMD_FREE_DATA) {
        socket.write(zk.createZkTcpPacket(zk.CMD_ACK_OK, 901, replyNum));
      } else if (cmd === zk.CMD_EXIT) {
        socket.destroy();
      }
    });
  });

  await new Promise((resolve) => server.listen(testPort, '127.0.0.1', resolve));
  try {
    const res = await zk.getAttendanceLogs('127.0.0.1', testPort, 3000);
    assert.equal(res.success, true);
    assert.equal(res.records.length, 2);
    assert.equal(res.records[0].pin, '107');
    assert.equal(res.records[0].punchState, 0);
    assert.equal(res.records[0].verifyState, 1);
    assert.ok(res.records[0].timestampStr.endsWith('09:15:00'));
    assert.equal(res.records[1].pin, '1157');
    assert.equal(res.records[1].punchState, 1);
    assert.equal(res.records[1].verifyState, 15);
    assert.ok(res.records[1].timestampStr.endsWith('18:16:30'));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('Sentinel Daemon - Auto-Serial detection and 4370 -> HTTPS Bridge syncs missed punches once without reboot loops', async () => {
  const testPort = 14377;
  const mockCloudPort = 15002;
  const now = new Date();
  const rOld = buildMockAttRecord(1, '102', 1, 0, 2026, 1, 5, 10, 0, 0); // Historical punch (> 7 days old)
  const rFresh = buildMockAttRecord(2, '109', 1, 0, now.getFullYear(), now.getMonth() + 1, now.getDate(), now.getHours(), now.getMinutes(), 10);
  const sizeHdr = Buffer.alloc(4);
  sizeHdr.writeUInt32LE(80, 0);
  const fullPayload = Buffer.concat([sizeHdr, rOld, rFresh]);

  let rebootCount = 0;
  const postedBatches = [];

  const devServer = net.createServer((socket) => {
    socket.on('data', (chunk) => {
      if (chunk.length < 16) return;
      const cmd = chunk.readUInt16LE(8);
      const replyNum = chunk.readUInt16LE(14);
      if (cmd === zk.CMD_CONNECT) {
        socket.write(zk.createZkTcpPacket(zk.CMD_ACK_OK, 902, replyNum));
      } else if (cmd === zk.CMD_OPTIONS_RRQ) {
        socket.write(zk.createZkTcpPacket(zk.CMD_ACK_OK, 902, replyNum, Buffer.from('~SerialNumber=EUF7242701836\0', 'ascii')));
      } else if (cmd === zk.CMD_PREPARE_BUFFER) {
        const resp = Buffer.alloc(5);
        resp.writeUInt8(1, 0);
        resp.writeUInt32LE(fullPayload.length, 1);
        socket.write(zk.createZkTcpPacket(zk.CMD_ACK_OK, 902, replyNum, resp));
      } else if (cmd === zk.CMD_READ_BUFFER) {
        socket.write(zk.createZkTcpPacket(zk.CMD_ACK_DATA, 902, replyNum, fullPayload));
      } else if (cmd === zk.CMD_FREE_DATA) {
        socket.write(zk.createZkTcpPacket(zk.CMD_ACK_OK, 902, replyNum));
      } else if (cmd === zk.CMD_RESTART) {
        rebootCount++;
        socket.destroy();
      } else if (cmd === zk.CMD_EXIT) {
        socket.destroy();
      }
    });
  });

  const cloudServer = http.createServer((req, res) => {
    if (req.url.includes('/api/ping')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok', clientIp: '154.180.231.222' }));
      return;
    }
    if (req.url.includes('/heartbeat-status')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        success: true,
        serialNumber: 'EUF7242701836',
        hardwareOnline: false,
        secondsSinceHardwareHeartbeat: 3600,
        lastHardwareHeartbeat: new Date(Date.now() - 3600 * 1000).toISOString()
      }));
      return;
    }
    if (req.method === 'POST' && req.url.includes('/iclock/cdata')) {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        postedBatches.push({ url: req.url, headerBridge: req.headers['x-sentinel-bridge'], body });
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('OK: 1');
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => devServer.listen(testPort, '127.0.0.1', resolve));
  await new Promise((resolve) => cloudServer.listen(mockCloudPort, '127.0.0.1', resolve));

  try {
    const daemon = new SentinelDaemon('nonexistent-bridge-test-' + Date.now() + '.json');
    daemon.settings.deviceIp = '127.0.0.1';
    daemon.settings.devicePort = testPort;
    daemon.settings.deviceSerial = 'EUF7242701598'; // Wrong initial default serial!
    daemon._requestCloudJson = async () => ({ statusCode: 404 });

    daemon.checkInternet = async () => {
      const r = await daemon._fetchJson(`http://127.0.0.1:${mockCloudPort}/api/ping`, 2000);
      return { ok: r.statusCode === 200, latency: 5, clientIp: r.json?.clientIp || null };
    };
    daemon.checkCloudStatus = async () => {
      const sn = daemon.settings.deviceSerial;
      const r = await daemon._fetchJson(`http://127.0.0.1:${mockCloudPort}/api/biometrics/devices/${sn}/heartbeat-status`, 2000);
      return {
        reachedServer: r.statusCode === 200,
        deviceOnline: Boolean(r.json?.hardwareOnline),
        secondsSinceHeartbeat: r.json?.secondsSinceHardwareHeartbeat ?? null,
        lastHeartbeat: r.json?.lastHardwareHeartbeat || null
      };
    };
    daemon._postBridgeAttlog = async (sn, bodyText) => {
      const r = await daemon._postText(
        `http://127.0.0.1:${mockCloudPort}/iclock/cdata?SN=${sn}&table=ATTLOG&bridge=1`,
        bodyText,
        { 'X-Sentinel-Bridge': '1' }
      );
      return { ok: r.statusCode === 200, response: r.raw };
    };

    await daemon.runCycle();
    assert.equal(daemon.settings.deviceSerial, 'EUF7242701836', 'Must auto-detect true machine serial over 4370');
    assert.equal(postedBatches.length, 1, 'Must push fresh punch via HTTPS bridge');
    assert.equal(postedBatches[0].headerBridge, '1');
    assert.ok(postedBatches[0].url.includes('SN=EUF7242701836'));
    assert.ok(postedBatches[0].body.startsWith('109\t'), 'Only fresh punch 109 must be bridged (not old 2026-01-05 punch)');
    assert.equal(daemon.state.bridgeSyncedCount, 1);

    // Second cycle: deduplication prevents re-sending same punch, and bridge stays active without rebooting device
    await daemon.runCycle();
    assert.equal(postedBatches.length, 1, 'Deduplication must prevent duplicate bridge upload');
    assert.equal(rebootCount, 0, 'Active bridge must not trigger unnecessary Soft Reboot');
    assert.equal(daemon.state.bridge.status, 'active');
  } finally {
    await new Promise((resolve) => devServer.close(resolve));
    await new Promise((resolve) => cloudServer.close(resolve));
  }
});

function buildMockUserRecord72({ uid, pin, name, role = 0, cardno = 0, password = '', group = 1 }) {
  return zk.encodeUserRecord72({ uid, pin, name, role, cardno, password, group });
}

test('ZKTeco Protocol - setDeviceTime, getUsers, setUser, deleteUser, clearAttendanceLogs over TCP 4370', async () => {
  const testPort = 14378;
  let storedUsers = [
    { uid: 1, pin: '102', name: 'Sabry', role: 14, cardno: 12345, password: '', group: 1 }
  ];
  let deviceTimePacked = zk.encodeZkTime('2026-12-10 10:00:00');
  let clearedLogs = false;

  const server = net.createServer((socket) => {
    let rx = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      rx = Buffer.concat([rx, chunk]);
      while (rx.length >= 16) {
        const m1 = rx.readUInt16LE(0);
        const m2 = rx.readUInt16LE(2);
        const plen = (m1 === zk.ZK_TCP_MAGIC_1 && m2 === zk.ZK_TCP_MAGIC_2) ? rx.readUInt32LE(4) : 8;
        const offset = (m1 === zk.ZK_TCP_MAGIC_1 && m2 === zk.ZK_TCP_MAGIC_2) ? 8 : 0;
        if (rx.length < offset + plen) break;
        const pkt = rx.subarray(offset, offset + plen);
        rx = rx.subarray(offset + plen);
        const cmd = pkt.readUInt16LE(0);
        const reply = pkt.readUInt16LE(6);
        const data = pkt.subarray(8);

        if (cmd === zk.CMD_CONNECT) {
          socket.write(zk.createZkTcpPacket(zk.CMD_ACK_OK, 910, reply));
        } else if (cmd === zk.CMD_SET_TIME) {
          deviceTimePacked = data.readUInt32LE(0);
          socket.write(zk.createZkTcpPacket(zk.CMD_ACK_OK, 910, reply));
        } else if (cmd === zk.CMD_GET_TIME) {
          const b = Buffer.alloc(4);
          b.writeUInt32LE(deviceTimePacked, 0);
          socket.write(zk.createZkTcpPacket(zk.CMD_ACK_OK, 910, reply, b));
        } else if (cmd === zk.CMD_PREPARE_BUFFER) {
          const rows = storedUsers.map(buildMockUserRecord72);
          const body = Buffer.concat(rows);
          const hdr = Buffer.alloc(4);
          hdr.writeUInt32LE(body.length, 0);
          const payload = Buffer.concat([hdr, body]);
          socket.write(zk.createZkTcpPacket(zk.CMD_ACK_DATA, 910, reply, payload));
        } else if (cmd === 8 /* CMD_USER_WRQ */) {
          const parsed = zk.parseUserBuffer(data)[0];
          const idx = storedUsers.findIndex((u) => u.uid === parsed.uid || u.pin === parsed.pin);
          if (idx >= 0) storedUsers[idx] = parsed;
          else storedUsers.push(parsed);
          socket.write(zk.createZkTcpPacket(zk.CMD_ACK_OK, 910, reply));
        } else if (cmd === 18 /* CMD_DELETE_USER */) {
          const targetUid = data.readUInt16LE(0);
          storedUsers = storedUsers.filter((u) => u.uid !== targetUid);
          socket.write(zk.createZkTcpPacket(zk.CMD_ACK_OK, 910, reply));
        } else if (cmd === 15 /* CMD_CLEAR_ATTLOG */) {
          clearedLogs = true;
          socket.write(zk.createZkTcpPacket(zk.CMD_ACK_OK, 910, reply));
        } else if (cmd === 1002 || cmd === 1003 /* ENABLE/DISABLE */) {
          socket.write(zk.createZkTcpPacket(zk.CMD_ACK_OK, 910, reply));
        } else if (cmd === zk.CMD_EXIT) {
          socket.destroy();
        }
      }
    });
  });

  await new Promise((resolve) => server.listen(testPort, '127.0.0.1', resolve));
  try {
    const tRes = await zk.setDeviceTime('127.0.0.1', testPort, '2026-12-10 20:30:45', 3000);
    assert.equal(tRes.success, true);
    assert.equal(tRes.deviceTimeStr, '2026-12-10 20:30:45');

    const uRes1 = await zk.getUsers('127.0.0.1', testPort, 3000);
    assert.equal(uRes1.success, true);
    assert.equal(uRes1.users.length, 1);
    assert.equal(uRes1.users[0].pin, '102');

    const addRes = await zk.setUser('127.0.0.1', testPort, { pin: '109', name: 'Ali Ahmed', role: 0, cardno: 777 }, 3000);
    assert.equal(addRes.success, true);
    const uRes2 = await zk.getUsers('127.0.0.1', testPort, 3000);
    assert.equal(uRes2.users.length, 2);
    assert.ok(uRes2.users.some((u) => u.pin === '109' && u.name === 'Ali Ahmed'));

    const delRes = await zk.deleteUser('127.0.0.1', testPort, { pin: '109' }, 3000);
    assert.equal(delRes.success, true);
    const uRes3 = await zk.getUsers('127.0.0.1', testPort, 3000);
    assert.equal(uRes3.users.length, 1);

    const clrRes = await zk.clearAttendanceLogs('127.0.0.1', testPort, 3000);
    assert.equal(clrRes.success, true);
    assert.equal(clearedLogs, true);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('ZKTeco Protocol - trySetCloudServerSettings verifies readback honestly', async () => {
  const testPort = 14379;
  const makeServer = (allowPortChange) => {
    const opts = {
      WebServerIP: '169.58.214.20',
      ServerIP: '169.58.214.20',
      WebServerPort: '5000',
      ServerPort: '5000'
    };
    return net.createServer((socket) => {
      let rx = Buffer.alloc(0);
      socket.on('data', (chunk) => {
        rx = Buffer.concat([rx, chunk]);
        while (rx.length >= 16) {
          const m1 = rx.readUInt16LE(0);
          const m2 = rx.readUInt16LE(2);
          const plen = (m1 === zk.ZK_TCP_MAGIC_1 && m2 === zk.ZK_TCP_MAGIC_2) ? rx.readUInt32LE(4) : 8;
          const offset = (m1 === zk.ZK_TCP_MAGIC_1 && m2 === zk.ZK_TCP_MAGIC_2) ? 8 : 0;
          if (rx.length < offset + plen) break;
          const pkt = rx.subarray(offset, offset + plen);
          rx = rx.subarray(offset + plen);
          const cmd = pkt.readUInt16LE(0);
          const reply = pkt.readUInt16LE(6);
          const keyStr = pkt.subarray(8).toString('utf8').replace(/\0+$/g, '');

          if (cmd === zk.CMD_CONNECT) {
            socket.write(zk.createZkTcpPacket(zk.CMD_ACK_OK, 911, reply));
          } else if (cmd === zk.CMD_OPTIONS_RRQ) {
            const val = opts[keyStr] || '';
            socket.write(zk.createZkTcpPacket(zk.CMD_ACK_OK, 911, reply, Buffer.from(`${keyStr}=${val}\0`, 'utf8')));
          } else if (cmd === zk.CMD_OPTIONS_WRQ) {
            const eq = keyStr.indexOf('=');
            const k = eq >= 0 ? keyStr.slice(0, eq) : keyStr;
            const v = eq >= 0 ? keyStr.slice(eq + 1) : '';
            if (allowPortChange || !k.includes('Port')) {
              opts[k] = v;
            }
            socket.write(zk.createZkTcpPacket(zk.CMD_ACK_OK, 911, reply));
          } else if (cmd === zk.CMD_EXIT) {
            socket.destroy();
          }
        }
      });
    });
  };

  // Case 1: Firmware locks ServerPort at 5000
  const srvLocked = makeServer(false);
  await new Promise((resolve) => srvLocked.listen(testPort, '127.0.0.1', resolve));
  try {
    const rLocked = await zk.trySetCloudServerSettings('127.0.0.1', testPort, { serverIp: '169.58.214.20', serverPort: 80 }, 4000);
    assert.equal(rLocked.success, true);
    assert.equal(rLocked.portChanged, false, 'Must report portChanged=false when readback still reads 5000');
    assert.equal(rLocked.after.WebServerPort, '5000');
  } finally {
    await new Promise((resolve) => srvLocked.close(resolve));
  }

  // Case 2: Firmware accepts Port 80 change
  const srvOpen = makeServer(true);
  await new Promise((resolve) => srvOpen.listen(testPort, '127.0.0.1', resolve));
  try {
    const rOpen = await zk.trySetCloudServerSettings('127.0.0.1', testPort, { serverIp: '169.58.214.20', serverPort: 80 }, 4000);
    assert.equal(rOpen.success, true);
    assert.equal(rOpen.portChanged, true, 'Must report portChanged=true when readback confirms 80');
    assert.equal(rOpen.after.WebServerPort, '80');
  } finally {
    await new Promise((resolve) => srvOpen.close(resolve));
  }
});

test('Sentinel Daemon - Command Relay executes queued TIME_SYNC & USERINFO via 4370 and ACKs server', async () => {
  const testPort = 14380;
  let updatedUsers = [];
  let acks = [];
  let setTimeDone = false;

  const devServer = net.createServer((socket) => {
    let rx = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      rx = Buffer.concat([rx, chunk]);
      while (rx.length >= 16) {
        const m1 = rx.readUInt16LE(0);
        const m2 = rx.readUInt16LE(2);
        const plen = (m1 === zk.ZK_TCP_MAGIC_1 && m2 === zk.ZK_TCP_MAGIC_2) ? rx.readUInt32LE(4) : 8;
        const offset = (m1 === zk.ZK_TCP_MAGIC_1 && m2 === zk.ZK_TCP_MAGIC_2) ? 8 : 0;
        if (rx.length < offset + plen) break;
        const pkt = rx.subarray(offset, offset + plen);
        rx = rx.subarray(offset + plen);
        const cmd = pkt.readUInt16LE(0);
        const reply = pkt.readUInt16LE(6);
        const data = pkt.subarray(8);

        if (cmd === zk.CMD_CONNECT) {
          socket.write(zk.createZkTcpPacket(zk.CMD_ACK_OK, 912, reply));
        } else if (cmd === zk.CMD_SET_TIME) {
          setTimeDone = true;
          socket.write(zk.createZkTcpPacket(zk.CMD_ACK_OK, 912, reply));
        } else if (cmd === zk.CMD_GET_TIME) {
          const b = Buffer.alloc(4);
          b.writeUInt32LE(zk.encodeZkTime('2026-12-10 21:00:00'), 0);
          socket.write(zk.createZkTcpPacket(zk.CMD_ACK_OK, 912, reply, b));
        } else if (cmd === zk.CMD_PREPARE_BUFFER) {
          socket.write(zk.createZkTcpPacket(zk.CMD_ACK_DATA, 912, reply, Buffer.alloc(0)));
        } else if (cmd === 8 /* USER_WRQ */) {
          updatedUsers.push(zk.parseUserBuffer(data)[0]);
          socket.write(zk.createZkTcpPacket(zk.CMD_ACK_OK, 912, reply));
        } else if (cmd === 1002 || cmd === 1003) {
          socket.write(zk.createZkTcpPacket(zk.CMD_ACK_OK, 912, reply));
        } else if (cmd === zk.CMD_EXIT) {
          socket.destroy();
        }
      }
    });
  });

  await new Promise((resolve) => devServer.listen(testPort, '127.0.0.1', resolve));
  try {
    const daemon = new SentinelDaemon('nonexistent-relay-test-' + Date.now() + '.json');
    daemon.settings.deviceIp = '127.0.0.1';
    daemon.settings.devicePort = testPort;
    daemon.settings.deviceSerial = 'EUF7242701836';

    daemon._requestCloudJson = async (method, apiPath, bodyObj) => {
      if (method === 'GET' && apiPath.includes('/sentinel-pending-commands')) {
        return {
          statusCode: 200,
          json: {
            success: true,
            commands: [
              { id: 101, command_type: 'TIME_SYNC_SERVERTIME', command_text: 'C:1:SET OPTIONS ServerTime=2026-12-10 21:00:00' },
              { id: 102, command_type: 'USER_UPDATE', command_text: 'C:2:DATA UPDATE USERINFO PIN=555\tName=Dr Omar\tPri=0\tPasswd=\tCard=999\tGrp=1' }
            ]
          }
        };
      }
      if (method === 'POST' && apiPath.includes('/sentinel-command-ack')) {
        acks.push(bodyObj);
        return { statusCode: 200, json: { success: true } };
      }
      return { statusCode: 404 };
    };

    const res = await daemon.pollAndExecutePendingCommands();
    assert.equal(res.ok, true);
    assert.equal(res.executed, 2);
    assert.equal(res.succeeded, 2);
    assert.equal(setTimeDone, true);
    assert.equal(updatedUsers.length, 1);
    assert.equal(updatedUsers[0].pin, '555');
    assert.equal(updatedUsers[0].name, 'Dr Omar');
    assert.equal(acks.length, 2);
    assert.ok(acks.every((a) => a.success === true));
  } finally {
    await new Promise((resolve) => devServer.close(resolve));
  }
});

test('Sentinel Security & OTA - Password lock enforces ahmed2806 and OTA preserves userData & verifies SHA-256', () => {
  assert.equal(SentinelDaemon.verifyAdminPassword('ahmed2806'), true);
  assert.equal(SentinelDaemon.verifyAdminPassword('wrongpass'), false);
  assert.equal(SentinelDaemon.verifyAdminPassword(''), false);
  assert.equal(SentinelDaemon.compareSemver('1.1.0', '1.0.0'), 1);
  assert.equal(SentinelDaemon.compareSemver('1.1.0', '1.1.0'), 0);
  assert.equal(SentinelDaemon.compareSemver('1.0.0', '1.1.0'), -1);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-ota-'));
  try {
    const cfgPath = path.join(tmpDir, 'sentinel-settings.json');
    fs.writeFileSync(cfgPath, JSON.stringify({ deviceIp: '192.168.1.99' }), 'utf8');

    const daemon = new SentinelDaemon(cfgPath, { appRootDir: tmpDir, appVersion: '1.0.0' });
    const uiBuf = Buffer.from('<html>Updated UI v1.1.0</html>', 'utf8');
    const pkgBuf = Buffer.from(JSON.stringify({ version: '1.1.0' }), 'utf8');
    const uiSha = crypto.createHash('sha256').update(uiBuf).digest('hex');
    const pkgSha = crypto.createHash('sha256').update(pkgBuf).digest('hex');
    const bundleHash = crypto.createHash('sha256').update(`package.json:${pkgSha}\nui/index.html:${uiSha}`, 'utf8').digest('hex');

    // Valid bundle applies and preserves settings
    const okRes = daemon.applyOtaBundle({
      version: '1.1.0',
      bundleHash,
      files: {
        'package.json': { sha256: pkgSha, contentBase64: pkgBuf.toString('base64') },
        'ui/index.html': { sha256: uiSha, contentBase64: uiBuf.toString('base64') },
        'sentinel-settings.json': { sha256: 'deadbeef', contentBase64: Buffer.from('{}').toString('base64') }
      }
    });
    assert.equal(okRes.ok, true);
    assert.equal(daemon.appVersion, '1.1.0');
    assert.equal(fs.readFileSync(path.join(tmpDir, 'ui', 'index.html'), 'utf8'), '<html>Updated UI v1.1.0</html>');
    assert.equal(JSON.parse(fs.readFileSync(cfgPath, 'utf8')).deviceIp, '192.168.1.99', 'User settings must never be overwritten');

    // Reject corrupted hash
    const badHashRes = daemon.applyOtaBundle({
      version: '1.2.0',
      files: {
        'ui/index.html': { sha256: '00000000', contentBase64: Buffer.from('evil').toString('base64') }
      }
    });
    assert.equal(badHashRes.ok, false);

    // Reject path traversal
    const evilBuf = Buffer.from('pwned', 'utf8');
    const evilSha = crypto.createHash('sha256').update(evilBuf).digest('hex');
    const traversalRes = daemon.applyOtaBundle({
      version: '1.2.0',
      files: {
        '../outside.txt': { sha256: evilSha, contentBase64: evilBuf.toString('base64') }
      }
    });
    assert.equal(traversalRes.ok, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('ZKTeco Protocol - verifyZkDevice detects Comm Key (CMD_ACK_UNAUTH) without false negative', async () => {
  const testPort = 14381;
  const server = net.createServer((socket) => {
    socket.on('data', (chunk) => {
      if (chunk.length < 16) return;
      const cmd = chunk.readUInt16LE(8);
      const replyNum = chunk.readUInt16LE(14);
      if (cmd === zk.CMD_CONNECT) {
        socket.write(zk.createZkTcpPacket(zk.CMD_ACK_UNAUTH, 920, replyNum));
      } else if (cmd === zk.CMD_EXIT) {
        socket.destroy();
      }
    });
  });

  await new Promise((resolve) => server.listen(testPort, '127.0.0.1', resolve));
  try {
    const res = await zk.verifyZkDevice('127.0.0.1', testPort, 2000);
    assert.equal(res.isZk, true);
    assert.equal(res.authRequired, true);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('ADMS Local Proxy - forwards /iclock requests to upstream over tunnel preserving method, query, and body', async () => {
  const upstreamPort = 15081;
  const received = [];

  const upstream = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      received.push({
        method: req.method,
        url: req.url,
        proxyHeader: req.headers['x-sentinel-adms-proxy'],
        body
      });
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('OK: 1');
    });
  });

  await new Promise((resolve) => upstream.listen(upstreamPort, '127.0.0.1', resolve));
  const proxyStart = await admsProxy.startAdmsProxyServer({
    listenPort: 0,
    listenHost: '127.0.0.1',
    getHosts: () => ['127.0.0.1'],
    upstreamPort,
    upstreamProtocol: 'http:'
  });
  assert.equal(proxyStart.ok, true);

  try {
    const postRes = await new Promise((resolve, reject) => {
      const payload = '107\t2026-12-12 18:10:00\t0\t1';
      const req = http.request({
        hostname: '127.0.0.1',
        port: proxyStart.port,
        path: '/iclock/cdata?SN=EUF7242701802&table=ATTLOG',
        method: 'POST',
        headers: { 'Content-Type': 'text/plain', 'Content-Length': Buffer.byteLength(payload) }
      }, (res) => {
        let raw = '';
        res.on('data', (c) => { raw += c; });
        res.on('end', () => resolve({ statusCode: res.statusCode, raw }));
      });
      req.on('error', reject);
      req.write(payload);
      req.end();
    });

    assert.equal(postRes.statusCode, 200);
    assert.equal(postRes.raw, 'OK: 1');
    assert.equal(received.length, 1);
    assert.equal(received[0].method, 'POST');
    assert.equal(received[0].url, '/iclock/cdata?SN=EUF7242701802&table=ATTLOG');
    assert.equal(received[0].proxyHeader, '1');
    assert.equal(received[0].body, '107\t2026-12-12 18:10:00\t0\t1');
  } finally {
    await new Promise((resolve) => proxyStart.server.close(resolve));
    await new Promise((resolve) => upstream.close(resolve));
  }
});
