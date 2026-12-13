import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';

process.env.WA_DISABLE_AUTO_BOOT = 'true';

const {
  app,
  sessionRegistry,
  WhatsAppSession,
  normalizePairingPhoneNumber,
  formatPairingCodeDisplay
} = await import('../server/whatsapp-server.js');

const {
  isWhatsAppPendingPairingStatus,
  formatPairingCode,
  normalizePhoneInputForPairing,
  requestSessionPairingCode
} = await import('../src/utils/whatsappPairingClient.js');

let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`✅ [PASS] ${name}`);
  } catch (err) {
    console.error(`❌ [FAIL] ${name}:`, err);
    process.exitCode = 1;
  }
}

function createFakeSocketController({ issuedCode = 'ABCD1234', failPairing = false } = {}) {
  const calls = [];
  const sockets = [];
  const factory = (config) => {
    const ev = new EventEmitter();
    const sock = {
      ev,
      user: null,
      config,
      end: () => {},
      logout: async () => {},
      requestPairingCode: async (phoneNumber) => {
        calls.push({ type: 'requestPairingCode', phoneNumber, browser: config.browser });
        if (failPairing) {
          throw new Error('Mock pairing rejection');
        }
        // Simulate Baileys writing unregistered creds.me immediately before phone confirmation
        config.auth.creds.me = { id: `${phoneNumber}@s.whatsapp.net`, name: '~' };
        config.auth.creds.pairingCode = issuedCode;
        ev.emit('creds.update', config.auth.creds);
        return issuedCode;
      }
    };
    sockets.push(sock);
    // Emit initial connecting + QR right after creation
    queueMicrotask(() => {
      ev.emit('connection.update', { connection: 'connecting' });
      ev.emit('connection.update', { qr: 'mock-qr-payload-1' });
    });
    return sock;
  };
  return { factory, calls, sockets };
}

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-pair-test-'));

try {
  await test('1. Phone number normalization and 8-char code formatting parity (server & client)', () => {
    assert.equal(normalizePairingPhoneNumber('01012345678'), '201012345678');
    assert.equal(normalizePairingPhoneNumber('+20 101-234-5678'), '201012345678');
    assert.equal(normalizePairingPhoneNumber('00966501234567'), '966501234567');
    assert.equal(normalizePairingPhoneNumber('1012345678'), '201012345678');
    assert.equal(normalizePairingPhoneNumber('12345'), null);
    assert.equal(normalizePairingPhoneNumber(''), null);

    assert.equal(normalizePhoneInputForPairing('01112223334'), '201112223334');
    assert.equal(formatPairingCodeDisplay('abcd1234'), 'ABCD-1234');
    assert.equal(formatPairingCode('wxyz9876'), 'WXYZ-9876');
    assert.equal(isWhatsAppPendingPairingStatus('QR_READY'), true);
    assert.equal(isWhatsAppPendingPairingStatus('PAIRING_CODE_READY'), true);
    assert.equal(isWhatsAppPendingPairingStatus('CONNECTED'), false);
  });

  await test('2. Incomplete pairing creds (registered=false, no account) never spoof hasValidCreds or hydrate phone', () => {
    const dir = path.join(tmpRoot, 's_incomplete');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'creds.json'), JSON.stringify({
      registered: false,
      me: { id: '201012345678@s.whatsapp.net', name: '~' }
    }));

    const session = new WhatsAppSession('test_incomplete', dir);
    assert.equal(session.hasValidCreds(), false);
    assert.equal(session.phone, '');

    // QR-paired creds have account + me.id
    fs.writeFileSync(path.join(dir, 'creds.json'), JSON.stringify({
      registered: false,
      account: { details: 'abc' },
      me: { id: '201099988877:1@s.whatsapp.net', name: 'Pharmacy' }
    }));
    const qrPaired = new WhatsAppSession('test_qr_paired', dir);
    assert.equal(qrPaired.hasValidCreds(), true);
    assert.equal(qrPaired.phone, '201099988877');
  });

  await test('3. requestPairingCodeForPhone issues 8-char code, sets PAIRING_CODE_READY, uses Chrome browser, and ignores subsequent QR ticks', async () => {
    const dir = path.join(tmpRoot, 's_pair');
    fs.mkdirSync(dir, { recursive: true });
    const fake = createFakeSocketController({ issuedCode: 'K9P2M4X8' });
    const session = new WhatsAppSession('hr_test', dir, {
      socketFactory: fake.factory,
      versionResolver: async () => [2, 3000, 1056665813]
    });

    const result = await session.requestPairingCodeForPhone('01098765432');
    assert.equal(result.pairingCode, 'K9P2M4X8');
    assert.equal(result.pairingCodeFormatted, 'K9P2-M4X8');
    assert.equal(result.pairingPhone, '201098765432');
    assert.equal(session.status, 'PAIRING_CODE_READY');
    assert.equal(session.qrCodeDataUrl, '');
    assert.equal(fake.calls.length, 1);
    assert.equal(fake.calls[0].phoneNumber, '201098765432');
    assert.equal(fake.calls[0].browser[1], 'Chrome');

    // Subsequent QR refresh from Baileys timer must NOT overwrite PAIRING_CODE_READY
    fake.sockets[0].ev.emit('connection.update', { qr: 'mock-qr-payload-2' });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(session.status, 'PAIRING_CODE_READY');
    assert.equal(session.qrCodeDataUrl, '');
    assert.equal(session.getStatusObject().pairingCodeFormatted, 'K9P2-M4X8');

    // Unconfirmed creds.json must still report hasValidCreds() === false
    assert.equal(session.hasValidCreds(), false);

    // Simulate 408 expiry before user enters code on phone -> purges incomplete creds cleanly
    fake.sockets[0].ev.emit('connection.update', {
      connection: 'close',
      lastDisconnect: { error: { output: { statusCode: 408 }, message: 'QR refs attempts ended' } }
    });
    assert.equal(session.pairingCode, '');
    assert.equal(fs.existsSync(path.join(dir, 'creds.json')), false);
    if (session.reconnectTimer) {
      clearTimeout(session.reconnectTimer);
      session.reconnectTimer = null;
    }
  });

  await test('4. Completing pairing transitions cleanly to CONNECTED, clears pairingCode, and blocks duplicate request without forceReset', async () => {
    const dir = path.join(tmpRoot, 's_open');
    fs.mkdirSync(dir, { recursive: true });
    const fake = createFakeSocketController({ issuedCode: 'ABCD5678' });
    const session = new WhatsAppSession('branch_1', dir, {
      socketFactory: fake.factory,
      versionResolver: async () => [2, 3000, 1056665813]
    });

    await session.requestPairingCodeForPhone('201234567890');
    assert.equal(session.status, 'PAIRING_CODE_READY');

    // Simulate successful pairing completion
    const sock = fake.sockets[0];
    sock.user = { id: '201234567890:2@s.whatsapp.net', name: 'Branch Phone' };
    sock.ev.emit('connection.update', { connection: 'open' });

    assert.equal(session.status, 'CONNECTED');
    assert.equal(session.phone, '201234567890');
    assert.equal(session.pairingCode, '');
    assert.equal(session.getStatusObject().pairingCode, '');

    await assert.rejects(
      () => session.requestPairingCodeForPhone('201000000001'),
      (err) => err.statusCode === 409
    );
  });

  await test('5. Express /api/pair-code + /api/status + client requestSessionPairingCode end-to-end HTTP flow', async () => {
    const dir = path.join(tmpRoot, 's_http');
    fs.mkdirSync(dir, { recursive: true });
    const fake = createFakeSocketController({ issuedCode: 'ZXCV1234' });
    const testSession = new WhatsAppSession('hr_main', dir, {
      socketFactory: fake.factory,
      versionResolver: async () => [2, 3000, 1056665813]
    });
    sessionRegistry.set('hr_main', testSession);

    const server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const port = server.address().port;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      // Invalid phone returns 400 cleanly via client helper
      const badRes = await requestSessionPairingCode({
        serverUrl: baseUrl,
        sessionId: 'hr_main',
        phone: '123'
      });
      assert.equal(badRes.success, false);

      // Valid phone issues pairing code and updates /api/status
      const okRes = await requestSessionPairingCode({
        serverUrl: baseUrl,
        sessionId: 'hr_main',
        phone: '01055566677'
      });
      assert.equal(okRes.success, true);
      assert.equal(okRes.pairingCode, 'ZXCV1234');
      assert.equal(okRes.pairingCodeFormatted, 'ZXCV-1234');
      assert.equal(okRes.pairingPhone, '201055566677');
      assert.equal(okRes.status, 'PAIRING_CODE_READY');

      const statusResp = await fetch(`${baseUrl}/api/status?sessionId=hr_main`);
      const statusJson = await statusResp.json();
      assert.equal(statusJson.status, 'PAIRING_CODE_READY');
      assert.equal(statusJson.pairingCodeFormatted, 'ZXCV-1234');
      assert.equal(statusJson.pairingPhone, '201055566677');
    } finally {
      if (testSession.reconnectTimer) clearTimeout(testSession.reconnectTimer);
      sessionRegistry.delete('hr_main');
      await new Promise((resolve) => server.close(resolve));
    }
  });
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}

console.log(`\nSummary: ${passed}/5 WhatsApp pairing code tests passed.`);
