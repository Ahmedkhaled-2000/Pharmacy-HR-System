const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execSync } = require('child_process');
const os = require('os');
const resedit = require('resedit');

const rootDir = path.resolve(__dirname, '..');
const electronDist = path.join(rootDir, 'node_modules', 'electron', 'dist');
const sourceAppDir = path.join(rootDir, 'tools', 'print-bridge');
const outputDir = path.join(rootDir, 'dist', 'Pharma_Print_Bridge_Portable');
const iconIcoPath = path.join(sourceAppDir, 'assets', 'printer-icon.ico');

const otaOnly = process.argv.includes('--ota-only');
const skipZip = process.argv.includes('--no-zip');

function copyRecursive(src, dest, skipNames = new Set()) {
  if (!fs.existsSync(src)) return;
  const stat = fs.statSync(src);
  if (stat.isDirectory()) {
    if (!fs.existsSync(dest)) fs.mkdirSync(dest, { recursive: true });
    for (const item of fs.readdirSync(src)) {
      if (skipNames.has(item)) continue;
      copyRecursive(path.join(src, item), path.join(dest, item), skipNames);
    }
  } else {
    fs.copyFileSync(src, dest);
  }
}

function patchExeIconAndVersion(exePath, pkgVersion) {
  if (!fs.existsSync(exePath)) return;
  const buf = fs.readFileSync(exePath);
  const executable = resedit.NtExecutable.from(buf);
  const res = resedit.NtExecutableResource.from(executable);

  const viList = resedit.Resource.VersionInfo.fromEntries(res.entries);
  const vi = viList.length > 0 ? viList[0] : resedit.Resource.VersionInfo.createEmpty();
  const langs = vi.getAllLanguagesForStringValues();
  const lang = langs.length > 0 ? langs[0] : { lang: 0x0409, codepage: 1200 };

  const parts = String(pkgVersion || '1.0.1').split('.').map((n) => parseInt(n, 10) || 0);
  while (parts.length < 4) parts.push(0);

  vi.setFileVersion(parts[0], parts[1], parts[2], parts[3], lang.lang);
  vi.setProductVersion(parts[0], parts[1], parts[2], parts[3], lang.lang);
  vi.setStringValues(lang, {
    ProductName: 'Pharma Print Bridge Pro',
    FileDescription: 'جسر طباعة الكاشير الذكي — Pharma Print Bridge Pro',
    CompanyName: 'Pharma Core Systems',
    InternalName: 'Pharma_Print_Bridge',
    OriginalFilename: 'Pharma_Print_Bridge.exe',
    FileVersion: pkgVersion,
    ProductVersion: pkgVersion
  });
  vi.outputToResourceEntries(res.entries);

  if (fs.existsSync(iconIcoPath)) {
    const iconBuf = fs.readFileSync(iconIcoPath);
    const iconFile = resedit.Data.IconFile.from(iconBuf);
    // Replace icon group ID 1 (default Electron EXE icon group) and also 32512 if present
    resedit.Resource.IconGroupEntry.replaceIconsForResource(
      res.entries,
      1,
      lang.lang,
      iconFile.icons.map((i) => i.data)
    );
  }

  res.outputResource(executable);
  fs.writeFileSync(exePath, Buffer.from(executable.generate()));
  console.log('✅ Embedded Printer ICO & version metadata into Pharma_Print_Bridge.exe');
}

const appPkg = JSON.parse(fs.readFileSync(path.join(sourceAppDir, 'package.json'), 'utf8'));

if (!otaOnly) {
  console.log('1. Preparing Pharma Print Bridge standalone directory...');
  if (fs.existsSync(outputDir)) {
    fs.rmSync(outputDir, { recursive: true, force: true });
  }
  fs.mkdirSync(outputDir, { recursive: true });

  console.log('2. Copying Electron runtime binaries...');
  copyRecursive(electronDist, outputDir);

  const oldExe = path.join(outputDir, 'electron.exe');
  const newExe = path.join(outputDir, 'Pharma_Print_Bridge.exe');
  if (fs.existsSync(oldExe)) {
    fs.renameSync(oldExe, newExe);
  }

  const defaultApp = path.join(outputDir, 'resources', 'default_app.asar');
  if (fs.existsSync(defaultApp)) {
    fs.unlinkSync(defaultApp);
  }

  patchExeIconAndVersion(newExe, appPkg.version);

  if (fs.existsSync(iconIcoPath)) {
    fs.copyFileSync(iconIcoPath, path.join(outputDir, 'printer-icon.ico'));
  }

  console.log('3. Copying Pharma Print Bridge application into resources/app...');
  const appDestDir = path.join(outputDir, 'resources', 'app');
  copyRecursive(
    sourceAppDir,
    appDestDir,
    new Set(['node_modules', '.git', 'print-bridge-settings.json', 'print-bridge-history.json'])
  );

  // Copy qrcode + minimal deps so QR generation works in portable mode
  const appNodeModules = path.join(appDestDir, 'node_modules');
  for (const pkgName of ['qrcode', 'dijkstrajs', 'pngjs']) {
    const pkgSrc = path.join(rootDir, 'node_modules', pkgName);
    if (fs.existsSync(pkgSrc)) {
      copyRecursive(pkgSrc, path.join(appNodeModules, pkgName));
    }
  }

  console.log('4. Creating Windows auto-startup, firewall, and guide helpers...');
  const installVbs = `' 🖨️ تثبيت التشغيل التلقائي لجسر طباعة الكاشير في الخلفية
Set WshShell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")

currentDir = fso.GetParentFolderName(WScript.ScriptFullName)
exePath = currentDir & "\\Pharma_Print_Bridge.exe"

If Not fso.FileExists(exePath) Then
    MsgBox "خطأ: لم يتم العثور على Pharma_Print_Bridge.exe في هذا المجلد!", 16, "خطأ"
    WScript.Quit
End If

regCmd = "reg add ""HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run"" /v ""PharmaPrintBridgePro"" /t REG_SZ /d """"" & exePath & """ --hidden"" /f"
WshShell.Run regCmd, 0, True

desktopPath = WshShell.SpecialFolders("Desktop")
Set Shortcut = WshShell.CreateShortcut(desktopPath & "\\Pharma_Print_Bridge.lnk")
Shortcut.TargetPath = exePath
Shortcut.WorkingDirectory = currentDir
If fso.FileExists(currentDir & "\\printer-icon.ico") Then
    Shortcut.IconLocation = currentDir & "\\printer-icon.ico, 0"
Else
    Shortcut.IconLocation = exePath & ", 0"
End If
Shortcut.Description = "جسر طباعة الكاشير الذكي — Pharma Print Bridge Pro"
Shortcut.Save

MsgBox "✅ تم بنجاح!" & vbCrLf & vbCrLf & "1. تم إنشاء اختصار للبرنامج على سطح المكتب بأيقونة الطابعة." & vbCrLf & "2. سيتم تشغيل جسر الطباعة تلقائياً في الخلفية بجوار الساعة عند تشغيل الويندوز.", 64, "Pharma Print Bridge Pro"
`;
  fs.writeFileSync(path.join(outputDir, 'تثبيت_التشغيل_التلقائي_واختصار_سطح_المكتب.vbs'), installVbs, 'utf8');

  const uninstallVbs = `' إلغاء التشغيل التلقائي لجسر طباعة الكاشير
Set WshShell = CreateObject("WScript.Shell")
regCmd = "reg delete ""HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run"" /v ""PharmaPrintBridgePro"" /f"
On Error Resume Next
WshShell.Run regCmd, 0, True
On Error GoTo 0
MsgBox "تم إلغاء التشغيل التلقائي بنجاح.", 64, "Pharma Print Bridge Pro"
`;
  fs.writeFileSync(path.join(outputDir, 'إلغاء_التشغيل_التلقائي.vbs'), uninstallVbs, 'utf8');

  const firewallBat = `@echo off
netsh advfirewall firewall delete rule name="PharmaPrintBridge_TCP" >nul 2>&1
netsh advfirewall firewall add rule name="PharmaPrintBridge_TCP" dir=in action=allow protocol=TCP localport=9191 profile=private,domain
netsh advfirewall firewall delete rule name="PharmaPrintBridge_UDP" >nul 2>&1
netsh advfirewall firewall add rule name="PharmaPrintBridge_UDP" dir=in action=allow protocol=UDP localport=9192 profile=private,domain
echo Done! Ports 9191/TCP and 9192/UDP allowed for Pharma Print Bridge Pro.
pause
`;
  fs.writeFileSync(path.join(outputDir, 'فتح_منافذ_الجدار_الناري.bat'), firewallBat, 'utf8');

  const readmeTxt = `🖨️ جسر طباعة الكاشير الذكي — Pharma Print Bridge Pro (v${appPkg.version})
====================================================================

1. التشغيل الفوري:
   اضغط مرتين على: Pharma_Print_Bridge.exe

2. التشغيل التلقائي مع الويندوز واختصار سطح المكتب:
   اضغط مرتين على: تثبيت_التشغيل_التلقائي_واختصار_سطح_المكتب.vbs

3. فتح منافذ الجدار الناري (إذا حجب الويندوز اتصال الهاتف عبر الواي فاي):
   كليك يمين على: فتح_منافذ_الجدار_الناري.bat -> Run as administrator

4. التحديث التلقائي الداخلي (OTA):
   يقوم البرنامج تلقائياً بفحص التحديثات من السيرفر وتنزيلها وإعادة التشغيل دون حذف إعداداتك.
`;
  fs.writeFileSync(path.join(outputDir, 'اقرأني_دليل_الاستخدام.txt'), readmeTxt, 'utf8');
}

// 5. توليد حزمة التحديث الداخلي التلقائي (print-bridge-version.json + print-bridge-app-bundle.json)
const pubDownloads = path.join(rootDir, 'public', 'downloads');
const distDownloads = path.join(rootDir, 'dist', 'downloads');
fs.mkdirSync(pubDownloads, { recursive: true });
fs.mkdirSync(distDownloads, { recursive: true });

console.log('Generating OTA auto-update manifests (print-bridge-version.json & print-bridge-app-bundle.json)...');
const bundleFiles = {};
const skipDirs = new Set(['node_modules', '.git']);
const skipFiles = new Set(['print-bridge-settings.json', 'print-bridge-history.json']);

function collectBundleFiles(dir, relBase = '') {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      if (!skipDirs.has(entry.name)) collectBundleFiles(full, rel);
    } else if (entry.isFile() && !skipFiles.has(entry.name)) {
      const buf = fs.readFileSync(full);
      const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
      bundleFiles[rel] = { sha256, contentBase64: buf.toString('base64') };
    }
  }
}
collectBundleFiles(sourceAppDir);

const bundleHashParts = Object.keys(bundleFiles).sort().map((rel) => `${rel}:${bundleFiles[rel].sha256}`);
const bundleHash = crypto.createHash('sha256').update(bundleHashParts.join('\n'), 'utf8').digest('hex');
const releasedAt = new Date().toISOString();

const bundlePayload = {
  version: appPkg.version,
  bundleHash,
  releasedAt,
  files: bundleFiles
};

const versionPayload = {
  version: appPkg.version,
  bundleHash,
  releasedAt,
  bundleUrl: '/downloads/print-bridge-app-bundle.json'
};

for (const dir of [pubDownloads, distDownloads]) {
  fs.writeFileSync(path.join(dir, 'print-bridge-app-bundle.json'), JSON.stringify(bundlePayload), 'utf8');
  fs.writeFileSync(path.join(dir, 'print-bridge-version.json'), JSON.stringify(versionPayload, null, 2), 'utf8');
}
console.log(`✅ OTA manifests ready: v${appPkg.version} (${Object.keys(bundleFiles).length} files, hash ${bundleHash.slice(0, 12)})`);

if (otaOnly) {
  process.exit(0);
}

if (!skipZip && process.platform === 'win32') {
  const zipDest = path.join(distDownloads, 'Pharma_Print_Bridge_Portable.zip');
  const pubZipDest = path.join(pubDownloads, 'Pharma_Print_Bridge_Portable.zip');
  const desktopZip = path.join(os.homedir(), 'Desktop', 'Pharma_Print_Bridge_Portable.zip');

  console.log('6. Compressing portable ZIP archive...');
  try {
    if (fs.existsSync(zipDest)) fs.unlinkSync(zipDest);
    execSync(
      `tar.exe -a -cf "${zipDest}" -C "${outputDir}" .`,
      { stdio: 'inherit' }
    );
    fs.copyFileSync(zipDest, pubZipDest);
    try { fs.copyFileSync(zipDest, desktopZip); } catch { }
    console.log(`✅ Built portable package: ${zipDest}`);
  } catch (err) {
    console.warn('⚠️ ZIP compression warning:', err.message);
  }
} else {
  console.log(`✅ Prepared standalone folder at: ${outputDir}`);
}
