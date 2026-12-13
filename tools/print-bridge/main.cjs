/**
 * 🖨️ جسر طباعة الكاشير الذكي — Pharma Print Bridge Pro (Electron Main Process)
 * يعمل في الخلفية عبر System Tray ويوفر ربطاً فورياً بين تطبيق الأندرويد وطابعة الكاشير
 * عبر الشبكة المحلية (LAN) + المسار السحابي الاحتياطي (Cloud Relay) + تحديث داخلي تلقائي (OTA)
 */

const { app, BrowserWindow, ipcMain, Tray, Menu, nativeImage, Notification } = require('electron');
const path = require('path');
const fs = require('fs');
const http = require('http');
const https = require('https');
const { exec } = require('child_process');
const BridgeDaemon = require('./engine/bridge-daemon.cjs');
const { executePrintHtml, listWindowsPrinters, discoverLanPrinters, connectSharedPrinter, rawSpooler } = require('./engine/printer-driver.cjs');

// إصلاح مشكلة الشاشة السوداء/الداكنة على تعريفات كروت الشاشة في ويندوز مع Electron 44
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('disable-gpu-sandbox');

let QRCodeLib = null;
try {
  QRCodeLib = require('qrcode');
} catch {
  try {
    QRCodeLib = require(path.join(__dirname, '..', '..', 'node_modules', 'qrcode'));
  } catch {
    QRCodeLib = null;
  }
}

const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
  process.exit(0);
}

let mainWindow = null;
let tray = null;
let isQuitting = false;
let protectedSettingsUnlockedUntilMs = 0;

const PROTECTED_SETTINGS_KEYS = [
  'serverUrl',
  'branchId',
  'branchName',
  'companyId',
  'port',
  'discoveryPort',
  'cloudRelayEnabled',
  'autoStartWithWindows',
  'minimizeToTray',
  'autoUpdate'
];

function isProtectedUnlocked() {
  return Date.now() < protectedSettingsUnlockedUntilMs;
}

const configPath = path.join(app.getPath('userData'), 'print-bridge-settings.json');
const daemon = new BridgeDaemon(configPath, {
  appRootDir: __dirname,
  printExecutor: executePrintHtml,
  printersProvider: () => listWindowsPrinters(mainWindow),
  networkPrintersProvider: () => discoverLanPrinters()
});

function resolveAssetPath(filename) {
  const candidates = [
    path.join(__dirname, 'assets', filename),
    path.join(path.dirname(process.execPath), filename)
  ];
  return candidates.find((p) => fs.existsSync(p)) || candidates[0];
}

function createPrinterTrayIcon() {
  const pngPath = resolveAssetPath('printer-icon.png');
  if (fs.existsSync(pngPath)) {
    const img = nativeImage.createFromPath(pngPath);
    if (!img.isEmpty()) {
      return img.resize({ width: 32, height: 32 });
    }
  }
  const icoPath = resolveAssetPath('printer-icon.ico');
  if (fs.existsSync(icoPath)) {
    const img = nativeImage.createFromPath(icoPath);
    if (!img.isEmpty()) return img;
  }
  // Fallback programmatic icon
  const size = 32;
  const buf = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const dx = x - size / 2;
      const dy = y - size / 2;
      if (Math.sqrt(dx * dx + dy * dy) <= size / 2 - 2) {
        buf[idx] = 2;
        buf[idx + 1] = 132;
        buf[idx + 2] = 199;
        buf[idx + 3] = 255;
      }
    }
  }
  return nativeImage.createFromBuffer(buf, { width: size, height: size });
}

function getWindowIcon() {
  const icoPath = resolveAssetPath('printer-icon.ico');
  if (fs.existsSync(icoPath)) {
    const img = nativeImage.createFromPath(icoPath);
    if (!img.isEmpty()) return img;
  }
  return createPrinterTrayIcon();
}

function applyAutoStartSetting(enabled) {
  if (process.platform !== 'win32') return;
  try {
    app.setLoginItemSettings({
      openAtLogin: Boolean(enabled),
      args: ['--hidden']
    });
  } catch { }
}

function createWindow() {
  const windowIcon = getWindowIcon();
  mainWindow = new BrowserWindow({
    width: 1020,
    height: 760,
    minWidth: 860,
    minHeight: 620,
    title: 'جسر طباعة الكاشير — Pharma Print Bridge Pro',
    icon: windowIcon,
    frame: false,
    backgroundColor: '#0b1120',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true
    }
  });

  if (typeof mainWindow.setIcon === 'function') {
    mainWindow.setIcon(windowIcon);
  }

  const uiPath = path.join(__dirname, 'ui', 'index.html');
  mainWindow.loadFile(uiPath);

  const isHidden = process.argv.includes('--hidden');
  let shownOnce = false;
  const showWindowSafely = () => {
    if (shownOnce || !mainWindow || mainWindow.isDestroyed()) return;
    shownOnce = true;
    if (!isHidden) {
      mainWindow.show();
      mainWindow.focus();
    }
  };

  mainWindow.once('ready-to-show', showWindowSafely);
  mainWindow.webContents.once('did-finish-load', () => {
    setTimeout(showWindowSafely, 120);
    daemon.refreshPrinters().catch(() => {});
  });
  setTimeout(showWindowSafely, 1200);

  mainWindow.webContents.on('did-fail-load', (_e, code, desc) => {
    daemon.log('error', `تعذر تحميل واجهة البرنامج (${code})`, desc);
    setTimeout(() => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.loadFile(uiPath);
    }, 800);
  });

  mainWindow.webContents.on('render-process-gone', (_e, details) => {
    daemon.log('warn', 'تمت إعادة تشغيل واجهة البرنامج تلقائياً', details?.reason || '');
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.loadFile(uiPath);
    }
  });

  mainWindow.on('close', (event) => {
    if (!isQuitting && daemon.settings.minimizeToTray !== false) {
      event.preventDefault();
      mainWindow.hide();
      if (Notification.isSupported() && daemon.settings.showNotifications !== false) {
        new Notification({
          title: '🖨️ جسر الطباعة يعمل في الخلفية',
          body: 'تم تصغير الأداة بجوار الساعة وتستمر في استقبال طلبات الطباعة من الهواتف 24/7.'
        }).show();
      }
    }
  });
}

function setupTray() {
  tray = new Tray(createPrinterTrayIcon());
  tray.setToolTip('Pharma Print Bridge Pro — جسر طابعة الكاشير');

  const rebuildMenu = () => {
    const snap = daemon.getFullSnapshot();
    const s = snap.state;
    const menu = Menu.buildFromTemplate([
      {
        label: `🖨️ فتح لوحة جسر الطباعة (v${s.appVersion})`,
        click: () => {
          if (mainWindow) {
            mainWindow.show();
            mainWindow.focus();
          }
        }
      },
      { type: 'separator' },
      {
        label: `📡 الخادم المحلي: ${s.lanServer.running ? `🟢 ${s.localIp}:${s.lanServer.port}` : '🔴 متوقف'}`,
        enabled: false
      },
      {
        label: `☁️ المسار السحابي: ${s.cloudRelay.connected ? '🟢 متصل (لحظي)' : '🟡 قيد الانتظار'}`,
        enabled: false
      },
      {
        label: `🖨️ الطابعة: ${s.printer.name || 'الافتراضية'}`,
        enabled: false
      },
      { type: 'separator' },
      {
        label: '🧪 طباعة فاتورة اختبار الآن',
        click: () => {
          daemon.printTestReceipt().catch(() => {});
        }
      },
      {
        label: '🔄 فحص التحديثات التلقائية الآن',
        click: () => {
          daemon.checkForUpdates(true).catch(() => {});
        }
      },
      {
        label: daemon.settings.autoStartWithWindows !== false
          ? '✅ التشغيل التلقائي مع الويندوز (مفعل)'
          : '⬜ التشغيل التلقائي مع الويندوز (معطل)',
        click: () => {
          const next = daemon.settings.autoStartWithWindows === false;
          daemon.updateSettings({ autoStartWithWindows: next });
          applyAutoStartSetting(next);
          rebuildMenu();
        }
      },
      { type: 'separator' },
      {
        label: '❌ إغلاق جسر الطباعة نهائياً',
        click: async () => {
          isQuitting = true;
          await daemon.stop();
          rawSpooler.dispose();
          app.quit();
        }
      }
    ]);
    tray.setContextMenu(menu);
  };

  rebuildMenu();
  tray.on('double-click', () => {
    if (mainWindow) {
      mainWindow.show();
      mainWindow.focus();
    }
  });

  daemon.on('state', () => rebuildMenu());
}

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }
});

app.whenReady().then(async () => {
  createWindow();
  setupTray();
  applyAutoStartSetting(daemon.settings.autoStartWithWindows !== false);

  daemon.on('state', (snapshot) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('bridge:state-change', {
        ...snapshot,
        security: {
          protectedUnlocked: isProtectedUnlocked(),
          unlockedUntilMs: protectedSettingsUnlockedUntilMs
        }
      });
    }
  });
  daemon.on('log', (entry) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('bridge:log', entry);
    }
  });
  daemon.on('printed', (record) => {
    if (Notification.isSupported() && daemon.settings.showNotifications !== false && record.source !== 'LOCAL_TEST') {
      new Notification({
        title: `🖨️ تمت طباعة الطلب #${record.orderNumber}`,
        body: `المصدر: ${record.source === 'CLOUD' ? 'السيرفر السحابي ☁️' : 'الشبكة المحلية 📡'} • ${record.printerName}`
      }).show();
    }
  });
  daemon.on('update-ready', (data) => {
    if (Notification.isSupported() && daemon.settings.showNotifications !== false) {
      new Notification({
        title: `🚀 تم تحديث جسر الطباعة إلى v${data?.version || ''}`,
        body: 'جاري إعادة تشغيل البرنامج تلقائياً لتفعيل الإصدار الجديد...'
      }).show();
    }
    setTimeout(async () => {
      isQuitting = true;
      await daemon.stop();
      rawSpooler.dispose();
      app.relaunch({ args: process.argv.slice(1) });
      app.exit(0);
    }, 1500);
  });

  await daemon.start();
});

app.on('before-quit', async () => {
  isQuitting = true;
  await daemon.stop();
  rawSpooler.dispose();
});

// ── IPC Handlers ─────────────────────────────────────────────────────────────
function buildSnapshotWithAuth() {
  const snap = daemon.getFullSnapshot();
  snap.security = {
    protectedUnlocked: isProtectedUnlocked(),
    unlockedUntilMs: protectedSettingsUnlockedUntilMs
  };
  return snap;
}

ipcMain.handle('bridge:get-state', async () => {
  daemon.refreshPrinters().catch(() => {});
  return buildSnapshotWithAuth();
});

ipcMain.handle('bridge:verify-password', (_e, password) => {
  if (BridgeDaemon.verifyAdminPassword(password)) {
    protectedSettingsUnlockedUntilMs = Date.now() + 10 * 60 * 1000;
    daemon.log('info', '🔓 تم فتح قفل إعدادات الفرع والسحاب والويندوز مؤقتاً');
    return { ok: true, security: { protectedUnlocked: true, unlockedUntilMs: protectedSettingsUnlockedUntilMs } };
  }
  return { ok: false, error: 'كلمة المرور غير صحيحة' };
});

ipcMain.handle('bridge:lock-settings', () => {
  protectedSettingsUnlockedUntilMs = 0;
  return { ok: true, security: { protectedUnlocked: false, unlockedUntilMs: 0 } };
});

ipcMain.handle('bridge:discover-printers', async () => {
  const discovered = await daemon.discoverNetworkPrinters();
  return { success: true, discovered, snapshot: buildSnapshotWithAuth() };
});

ipcMain.handle('bridge:connect-shared-printer', async (_e, uncPath) => {
  const res = await connectSharedPrinter(uncPath);
  if (res.success) {
    await daemon.refreshPrinters();
    daemon.updateSettings({ printerTargetType: 'windows', printerName: uncPath });
  }
  return { ...res, snapshot: buildSnapshotWithAuth() };
});

ipcMain.handle('bridge:reconnect-cloud', async () => {
  daemon.restartCloudRelay();
  return { success: true, snapshot: buildSnapshotWithAuth() };
});

ipcMain.handle('bridge:get-qr-svg', async (_e, text) => {
  if (QRCodeLib && typeof QRCodeLib.toString === 'function') {
    try {
      const svg = await QRCodeLib.toString(String(text || ''), {
        type: 'svg',
        margin: 1,
        width: 190,
        color: { dark: '#0f172a', light: '#ffffff' }
      });
      return { success: true, svg };
    } catch (err) {
      return { success: false, error: err.message };
    }
  }
  return { success: false, error: 'مكتبة QR غير محملة' };
});

ipcMain.handle('bridge:refresh-printers', async () => {
  const printers = await daemon.refreshPrinters();
  return { success: true, printers };
});

ipcMain.handle('bridge:save-settings', async (_e, arg) => {
  const nextSettings = arg && arg.settings ? arg.settings : (arg || {});
  const password = arg && typeof arg.password === 'string' ? arg.password : '';

  const changingProtected = PROTECTED_SETTINGS_KEYS.some((k) => {
    if (nextSettings[k] === undefined) return false;
    return String(nextSettings[k]) !== String(daemon.settings[k]);
  });

  if (changingProtected) {
    const allowed = isProtectedUnlocked() || BridgeDaemon.verifyAdminPassword(password);
    if (!allowed) {
      return {
        success: false,
        requiresPassword: true,
        error: 'يرجى إدخال كلمة المرور لفتح إعدادات الفرع والمسار السحابي والويندوز'
      };
    }
    if (password && BridgeDaemon.verifyAdminPassword(password)) {
      protectedSettingsUnlockedUntilMs = Date.now() + 10 * 60 * 1000;
    }
  }

  const updated = daemon.updateSettings(nextSettings);
  applyAutoStartSetting(updated.autoStartWithWindows !== false);
  return { success: true, snapshot: buildSnapshotWithAuth() };
});

ipcMain.handle('bridge:regenerate-credentials', async () => {
  const pairing = daemon.regenerateCredentials();
  return { success: true, pairing, snapshot: daemon.getFullSnapshot() };
});

ipcMain.handle('bridge:print-test', async () => {
  return daemon.printTestReceipt();
});

ipcMain.handle('bridge:reprint-job', async (_e, jobId) => {
  return daemon.reprintJob(jobId);
});

ipcMain.handle('bridge:check-update', async () => {
  return daemon.checkForUpdates(true);
});

ipcMain.handle('bridge:open-firewall', async () => {
  if (!isProtectedUnlocked()) {
    return { success: false, requiresPassword: true, error: 'يرجى فتح قفل إعدادات الفرع والسحاب والويندوز بكلمة المرور أولاً' };
  }
  if (process.platform !== 'win32') {
    return { success: true, message: 'متاح على ويندوز فقط' };
  }
  const tcpPort = Number(daemon.settings.port) || 9191;
  const udpPort = Number(daemon.settings.discoveryPort) || 9192;
  const cmd = `netsh advfirewall firewall delete rule name="PharmaPrintBridge_TCP" >nul 2>&1 & netsh advfirewall firewall add rule name="PharmaPrintBridge_TCP" dir=in action=allow protocol=TCP localport=${tcpPort} profile=private,domain & netsh advfirewall firewall delete rule name="PharmaPrintBridge_UDP" >nul 2>&1 & netsh advfirewall firewall add rule name="PharmaPrintBridge_UDP" dir=in action=allow protocol=UDP localport=${udpPort} profile=private,domain`;
  return new Promise((resolve) => {
    exec(cmd, { windowsHide: true }, (err, _stdout, stderr) => {
      if (err) {
        daemon.log('warn', 'يتطلب فتح الجدار الناري صلاحية مسؤول (Run as Administrator)', stderr || err.message);
        resolve({ success: false, error: 'شغّل الأداة كمسؤول (Administrator) أو افتح ملف فتح_منافذ_الجدار_الناري.bat' });
      } else {
        daemon.log('success', `تم فتح منافذ الجدار الناري (${tcpPort}/TCP و ${udpPort}/UDP) بنجاح`);
        resolve({ success: true });
      }
    });
  });
});

ipcMain.handle('bridge:fetch-branches', async (_e, serverUrl) => {
  const base = String(serverUrl || daemon.settings.serverUrl || 'https://pharmasystem.net').replace(/\/+$/, '');
  return new Promise((resolve) => {
    try {
      const u = new URL(`${base}/api/print-bridge/branches-lookup`);
      const transport = u.protocol === 'http:' ? http : https;
      const req = transport.get(u.toString(), { timeout: 7000 }, (res) => {
        let raw = '';
        res.on('data', (d) => { raw += d.toString('utf8'); });
        res.on('end', () => {
          try {
            const parsed = JSON.parse(raw || '{}');
            const list = Array.isArray(parsed) ? parsed : (parsed.branches || []);
            resolve({ success: true, branches: list });
          } catch {
            resolve({ success: false, branches: [] });
          }
        });
      });
      req.on('error', () => resolve({ success: false, branches: [] }));
      req.on('timeout', () => { req.destroy(); resolve({ success: false, branches: [] }); });
    } catch {
      resolve({ success: false, branches: [] });
    }
  });
});

ipcMain.on('window:minimize', () => mainWindow && mainWindow.minimize());
ipcMain.on('window:hide-to-tray', () => mainWindow && mainWindow.hide());
ipcMain.on('window:close', () => mainWindow && mainWindow.close());
