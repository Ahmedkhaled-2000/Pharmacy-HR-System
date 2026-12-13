/**
 * 🏛️ تطبيق حارس البصمة التلقائي — Pharma Sentinel Pro (Electron Main Process)
 * يعمل كبرنامج سطح مكتب فائق الأناقة مع دعم كامل للـ System Tray والتشغيل الصامت عند إقلاع الويندوز
 */

const { app, BrowserWindow, ipcMain, Tray, Menu, nativeImage, Notification } = require('electron');
const path = require('path');
const SentinelDaemon = require('./engine/sentinel-daemon.cjs');

// منع فتح أكثر من نسخة في نفس الوقت
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
  process.exit(0);
}

let mainWindow = null;
let tray = null;
let isQuitting = false;

const configPath = path.join(app.getPath('userData'), 'sentinel-settings.json');
const daemon = new SentinelDaemon(configPath);

// إنشاء أيقونة خضراء أنيقة للـ System Tray برمجياً
function createTrayIcon() {
  const size = 32;
  const canvas = Buffer.alloc(size * size * 4);
  // رسم أيقونة درع/دائرة خضراء مضيئة
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const dx = x - size / 2;
      const dy = y - size / 2;
      const dist = Math.sqrt(dx * dx + dy * dy);

      if (dist <= size / 2 - 2) {
        // أخضر زمردي جذاب
        canvas[idx] = 13;     // R
        canvas[idx + 1] = 148; // G
        canvas[idx + 2] = 136; // B
        canvas[idx + 3] = 255; // Alpha
      } else {
        canvas[idx + 3] = 0;   // Transparent
      }
    }
  }
  return nativeImage.createFromBuffer(canvas, { width: size, height: size });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 860,
    height: 640,
    minWidth: 780,
    minHeight: 580,
    title: 'حارس البصمة التلقائي — Pharma Sentinel Pro',
    frame: false, // تصميم مخصص فائق الأناقة بدون إطارات قديمة
    backgroundColor: '#0f172a',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true
    }
  });

  mainWindow.loadFile(path.join(__dirname, 'ui', 'index.html'));

  mainWindow.once('ready-to-show', () => {
    const isHiddenStart = process.argv.includes('--hidden');
    if (!isHiddenStart) {
      mainWindow.show();
    }
  });

  // عند النقر على إغلاق، التصغير إلى System Tray بجوار الساعة بدلاً من الخروج
  mainWindow.on('close', (event) => {
    if (!isQuitting && daemon.settings.minimizeToTray !== false) {
      event.preventDefault();
      mainWindow.hide();
      if (Notification.isSupported() && daemon.settings.showNotifications !== false) {
        new Notification({
          title: '🛡️ حارس البصمة يعمل في الخلفية',
          body: 'تم تصغير التطبيق لشريط المهام بجوار الساعة ويستمر في المراقبة والإنعاش التلقائي 24/7.'
        }).show();
      }
    }
  });
}

function setupTray() {
  const icon = createTrayIcon();
  tray = new Tray(icon);
  tray.setToolTip('حارس ماكينة البصمة — يعمل في الخلفية 24/7');

  const updateContextMenu = () => {
    const state = daemon.getState();
    const isAutoStart = daemon.settings.autoStartWithWindows !== false;

    const contextMenu = Menu.buildFromTemplate([
      {
        label: '🏛️ فتح لوحة تحكم الحارس (Pharma Sentinel)',
        click: () => {
          if (mainWindow) {
            mainWindow.show();
            mainWindow.focus();
          }
        }
      },
      { type: 'separator' },
      {
        label: `🌐 الإنترنت: ${state.internet.status === 'online' ? '🟢 متصل' : '🔴 منقطع'}`,
        enabled: false
      },
      {
        label: `📟 الماكينة المحلية: ${state.device.status === 'online' ? '🟢 مستجيبة' : '🔴 غير مستجيبة'}`,
        enabled: false
      },
      {
        label: `☁️ خادم السحاب: ${state.cloud.status === 'online' ? '🟢 جاهز' : '🔴 غير متصل'}`,
        enabled: false
      },
      { type: 'separator' },
      {
        label: '⚡ إنعاش الماكينة فوري الآن (Soft Reboot)',
        click: async () => {
          await daemon.triggerSoftReboot(false);
        }
      },
      {
        label: '🔄 فحص الاتصال الآن',
        click: () => daemon.runCycle()
      },
      { type: 'separator' },
      {
        label: '🚀 التشغيل التلقائي مع فتح الويندوز',
        type: 'checkbox',
        checked: isAutoStart,
        click: (menuItem) => {
          daemon.saveSettings({ autoStartWithWindows: menuItem.checked });
          applyAutoStart(menuItem.checked);
        }
      },
      { type: 'separator' },
      {
        label: '❌ إغلاق البرنامج تماماً',
        click: () => {
          isQuitting = true;
          app.quit();
        }
      }
    ]);

    tray.setContextMenu(contextMenu);
  };

  updateContextMenu();
  daemon.on('state-change', updateContextMenu);

  tray.on('double-click', () => {
    if (mainWindow) {
      if (mainWindow.isVisible()) {
        mainWindow.hide();
      } else {
        mainWindow.show();
        mainWindow.focus();
      }
    }
  });
}

// تطبيق إعداد بدء التشغيل التلقائي مع الويندوز (Run at Startup)
function applyAutoStart(enabled) {
  try {
    app.setLoginItemSettings({
      openAtLogin: enabled,
      openAsHidden: true,
      path: process.execPath,
      args: [
        path.resolve(__dirname),
        '--hidden'
      ]
    });
  } catch (err) {
    console.warn('[AutoStart Registry Warning]:', err.message);
  }
}

// معالجات اتصالات IPC مع الواجهة الرسومية
let settingsUnlockedUntilMs = 0;

function isSettingsAuthorized(password) {
  if (Date.now() < settingsUnlockedUntilMs) return true;
  if (typeof SentinelDaemon.verifyAdminPassword === 'function' && SentinelDaemon.verifyAdminPassword(password)) {
    settingsUnlockedUntilMs = Date.now() + 10 * 60 * 1000;
    return true;
  }
  return false;
}

function setupIpc() {
  ipcMain.handle('sentinel:get-state', () => daemon.getState());

  ipcMain.handle('sentinel:verify-password', (_event, password) => {
    const ok = typeof SentinelDaemon.verifyAdminPassword === 'function' && SentinelDaemon.verifyAdminPassword(password);
    if (ok) {
      settingsUnlockedUntilMs = Date.now() + 10 * 60 * 1000;
      return { ok: true };
    }
    return { ok: false, error: 'كلمة المرور غير صحيحة' };
  });

  ipcMain.handle('sentinel:lock-settings', () => {
    settingsUnlockedUntilMs = 0;
    return { ok: true };
  });

  ipcMain.handle('sentinel:trigger-heal', async () => {
    return await daemon.triggerSoftReboot(false);
  });

  ipcMain.handle('sentinel:run-diagnose', async () => {
    await daemon.runCycle();
    return daemon.getState();
  });

  ipcMain.handle('sentinel:scan-lan', async () => {
    const res = await daemon.scanLanNow(false);
    await daemon.runCycle();
    return { scan: res, state: daemon.getState() };
  });

  ipcMain.handle('sentinel:save-settings', (_event, payload) => {
    const newSettings = payload && payload.settings ? payload.settings : payload;
    const pwd = payload && payload.password ? payload.password : undefined;
    if (!isSettingsAuthorized(pwd)) {
      return { ok: false, error: 'يجب إدخال كلمة المرور الصحيحة لتعديل الإعدادات', state: daemon.getState() };
    }
    daemon.saveSettings(newSettings);
    if (newSettings.autoStartWithWindows !== undefined) {
      applyAutoStart(newSettings.autoStartWithWindows);
    }
    return { ok: true, state: daemon.getState() };
  });

  ipcMain.handle('sentinel:set-cloud-port', async (_event, payload) => {
    if (!isSettingsAuthorized(payload?.password)) {
      return { success: false, reason: 'يجب فتح قفل الإعدادات بكلمة المرور أولاً' };
    }
    return await daemon.tryChangeCloudPort80({
      serverIp: payload?.serverIp,
      serverPort: payload?.serverPort || 80
    });
  });

  ipcMain.handle('sentinel:sync-time', async () => {
    return await daemon.syncTimeNow();
  });

  ipcMain.handle('sentinel:sync-users', async () => {
    return await daemon.syncUsersNow();
  });

  ipcMain.handle('sentinel:run-commands', async () => {
    return await daemon.pollAndExecutePendingCommands();
  });

  ipcMain.handle('sentinel:clear-logs', async (_event, payload) => {
    if (!isSettingsAuthorized(payload?.password)) {
      return { success: false, reason: 'يجب فتح قفل الإعدادات بكلمة المرور أولاً' };
    }
    return await daemon.clearDeviceLogsNow();
  });

  ipcMain.handle('sentinel:reboot-device', async (_event, payload) => {
    if (!isSettingsAuthorized(payload?.password)) {
      return { success: false, reason: 'يجب فتح قفل الإعدادات بكلمة المرور أولاً' };
    }
    return await daemon.triggerSoftReboot(false, payload?.target || null);
  });

  ipcMain.handle('sentinel:check-update', async () => {
    return await daemon.checkForUpdates(true);
  });

  ipcMain.on('window:minimize', () => {
    if (mainWindow) mainWindow.minimize();
  });

  ipcMain.on('window:close', () => {
    if (mainWindow) mainWindow.close();
  });

  ipcMain.on('window:hide-to-tray', () => {
    if (mainWindow) mainWindow.hide();
  });

  // بث التغييرات للواجهة
  daemon.on('state-change', (state) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('sentinel:state-change', state);
    }
  });

  daemon.on('log', (entry) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('sentinel:log', entry);
    }
  });

  daemon.on('healed', (data) => {
    if (Notification.isSupported() && daemon.settings.showNotifications !== false) {
      new Notification({
        title: '⚡ تم إنعاش ماكينة البصمة بنجاح!',
        body: 'أعيد تنشيط كارت شبكة الماكينة برمجياً وعادت للاتصال بالسيرفر دون لمس الراوتر.'
      }).show();
    }
  });

  daemon.on('heal-blocked', (data) => {
    if (Notification.isSupported() && daemon.settings.showNotifications !== false) {
      new Notification({
        title: '⚠️ تنبيه اتصال ماكينة البصمة',
        body: data?.message || 'تم إيقاف الإنعاش التلقائي مؤقتاً بعد 3 محاولات؛ تأكد من ضبط المنفذ 80 بالماكينة.'
      }).show();
    }
  });

  daemon.on('update-ready', (data) => {
    if (Notification.isSupported() && daemon.settings.showNotifications !== false) {
      new Notification({
        title: `🚀 تم تحديث حارس البصمة إلى v${data?.version || ''}`,
        body: 'جاري إعادة تشغيل البرنامج تلقائياً لتفعيل التحديث الجديد...'
      }).show();
    }
    setTimeout(() => {
      app.relaunch({ args: process.argv.slice(1) });
      app.exit(0);
    }, 1500);
  });
}

app.whenReady().then(() => {
  createWindow();
  setupTray();
  setupIpc();

  // ضبط التشغيل التلقائي بحسب الإعدادات
  applyAutoStart(daemon.settings.autoStartWithWindows !== false);

  // بدء تشغيل محرك المراقبة
  daemon.start();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }
});

app.on('before-quit', () => {
  isQuitting = true;
  daemon.stop();
});
