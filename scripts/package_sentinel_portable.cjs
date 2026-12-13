const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const crypto = require('crypto');
const os = require('os');

const rootDir = path.resolve(__dirname, '..');
const electronDist = path.join(rootDir, 'node_modules', 'electron', 'dist');
const sourceAppDir = path.join(rootDir, 'tools', 'biometric-sentinel');
const outputDir = path.join(rootDir, 'dist', 'Pharma_Sentinel_Portable');
const desktopDir = path.join(os.homedir(), 'Desktop');
const zipFileDesktop = path.join(desktopDir, 'Pharma_Sentinel_Portable.zip');

const otaOnly = process.argv.includes('--ota-only');

if (!otaOnly) {
  console.log('1. Preparing standalone distribution directory...');
  if (fs.existsSync(outputDir)) {
    fs.rmSync(outputDir, { recursive: true, force: true });
  }
  fs.mkdirSync(outputDir, { recursive: true });
}

if (!otaOnly) {
  console.log('2. Copying Electron runtime binary assets...');
// Copy all files from electron/dist
function copyRecursive(src, dest) {
  const stat = fs.statSync(src);
  if (stat.isDirectory()) {
    if (!fs.existsSync(dest)) fs.mkdirSync(dest, { recursive: true });
    for (const item of fs.readdirSync(src)) {
      copyRecursive(path.join(src, item), path.join(dest, item));
    }
  } else {
    fs.copyFileSync(src, dest);
  }
}

copyRecursive(electronDist, outputDir);

// Rename electron.exe to Pharma_Sentinel.exe
const oldExe = path.join(outputDir, 'electron.exe');
const newExe = path.join(outputDir, 'Pharma_Sentinel.exe');
if (fs.existsSync(oldExe)) {
  fs.renameSync(oldExe, newExe);
}

// Remove default_app.asar if exists
const defaultApp = path.join(outputDir, 'resources', 'default_app.asar');
if (fs.existsSync(defaultApp)) {
  fs.unlinkSync(defaultApp);
}

console.log('3. Packaging application into resources/app...');
const appDestDir = path.join(outputDir, 'resources', 'app');
fs.mkdirSync(appDestDir, { recursive: true });

// Copy sentinel app source files
copyRecursive(sourceAppDir, appDestDir);

console.log('4. Creating portable auto-startup and shortcut helpers...');
// Helper 1: تثبيت_التشغيل_التلقائي.vbs
const installVbs = `' 🏛️ تثبيت التشغيل التلقائي مع فتح الويندوز في الخلفية بدون أي شاشة سوداء
Set WshShell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")

currentDir = fso.GetParentFolderName(WScript.ScriptFullName)
exePath = currentDir & "\\Pharma_Sentinel.exe"

If Not fso.FileExists(exePath) Then
    MsgBox "خطأ: لم يتم العثور على ملف البرنامج Pharma_Sentinel.exe في هذا المجلد!", 16, "خطأ في التثبيت"
    WScript.Quit
End If

' 1. التسجيل في سجل ويندوز
regCmd = "reg add ""HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run"" /v ""PharmaBiometricSentinel"" /t REG_SZ /d """"" & exePath & """ --hidden"" /f"
WshShell.Run regCmd, 0, True

' 2. إنشاء اختصار على سطح المكتب
desktopPath = WshShell.SpecialFolders("Desktop")
Set Shortcut = WshShell.CreateShortcut(desktopPath & "\\Pharma_Sentinel.lnk")
Shortcut.TargetPath = exePath
Shortcut.WorkingDirectory = currentDir
Shortcut.Description = "حارس ماكينة البصمة — Pharma Sentinel Pro"
Shortcut.Save

MsgBox "✅ تم بنجاح!" & vbCrLf & vbCrLf & "1. تم إنشاء اختصار للبرنامج على سطح المكتب." & vbCrLf & "2. تم تفعيل تشغيل البرنامج تلقائياً في الخلفية بجوار الساعة عند فتح الكمبيوتر.", 64, "Pharma Sentinel Pro"
`;
fs.writeFileSync(path.join(outputDir, 'تثبيت_التشغيل_التلقائي_واختصار_سطح_المكتب.vbs'), installVbs, 'utf8');

// Helper 2: إلغاء_التشغيل_التلقائي.vbs
const uninstallVbs = `' 🏛️ إلغاء التشغيل التلقائي مع فتح الويندوز
Set WshShell = CreateObject("WScript.Shell")
regCmd = "reg delete ""HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run"" /v ""PharmaBiometricSentinel"" /f"
On Error Resume Next
WshShell.Run regCmd, 0, True
On Error GoTo 0
MsgBox "تم إلغاء التشغيل التلقائي بنجاح.", 64, "Pharma Sentinel Pro"
`;
fs.writeFileSync(path.join(outputDir, 'إلغاء_التشغيل_التلقائي.vbs'), uninstallVbs, 'utf8');

// Helper 3: اقرأني
const readme = `🏛️ برنامج حارس ماكينات البصمة التلقائي — Pharma Sentinel Pro (النسخة المحمولة Portable)
========================================================================================

📌 ما هي هذه الأداة؟
هذه الأداة تعمل كحارس ذكي على جهاز كمبيوتر الصيدلية (الكاشير):
1. تراقب اتصال الإنترنت الخارجي وحالة ماكينة البصمة وسيرفر السحاب 24 ساعة في الخلفية بدون أي شاشات سوداء نهائياً.
2. عند انتهاء باقة الإنترنت ثم شحنها وعودة الخدمة، إذا تجمدت الماكينة ولم تعد للاتصال، يقوم البرنامج تلقائياً بإرسال نبضة برمجية للماكينة لعمل (Soft Reboot) فتعود للاتصال بالسيرفر فوراً دون الحاجة لإغلاق الراوتر!

🚀 طريقة التشغيل على أي جهاز كمبيوتر:
---------------------------------------------
1. لتشغيل البرنامج مباشرة:
   اضغط مرتين على: Pharma_Sentinel.exe

2. لتفعيل عمل البرنامج تلقائياً مع فتح الويندوز وإنشاء اختصار على سطح المكتب:
   اضغط مرتين على: تثبيت_التشغيل_التلقائي_واختصار_سطح_المكتب.vbs

3. للتحكم بالإعدادات (تغيير IP الماكينة أو السيريال):
   افتح واجهة البرنامج واضغط على زر "⚙️ إعدادات الفرع" ثم احفظ الإعدادات.

4. البرنامج يدعم العمل بجوار الساعة (System Tray):
   عند الضغط على علامة (X)، يصغر البرنامج بجوار الساعة ويظل يعمل في صمت دون مضايقة الكاشير.
`;
fs.writeFileSync(path.join(outputDir, 'اقرأني_دليل_الاستخدام.txt'), readme, 'utf8');
}

const pubDownloads = path.join(rootDir, 'public', 'downloads');
const distDownloads = path.join(rootDir, 'dist', 'downloads');
if (!fs.existsSync(pubDownloads)) fs.mkdirSync(pubDownloads, { recursive: true });
if (!fs.existsSync(distDownloads)) fs.mkdirSync(distDownloads, { recursive: true });

// Always generate OTA Auto-Update manifests (sentinel-app-bundle.json & sentinel-version.json) first
console.log('Generating OTA auto-update manifests (sentinel-app-bundle.json & sentinel-version.json)...');
const appPkg = JSON.parse(fs.readFileSync(path.join(sourceAppDir, 'package.json'), 'utf8'));
const bundleFiles = {};
const skipDirs = new Set(['node_modules', '.git']);
const skipFiles = new Set(['sentinel-settings.json', 'sentinel-bridge-state.json']);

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
  bundleUrl: '/downloads/sentinel-app-bundle.json'
};

for (const dir of [pubDownloads, distDownloads]) {
  fs.writeFileSync(path.join(dir, 'sentinel-app-bundle.json'), JSON.stringify(bundlePayload), 'utf8');
  fs.writeFileSync(path.join(dir, 'sentinel-version.json'), JSON.stringify(versionPayload, null, 2), 'utf8');
}
console.log(`✅ OTA manifests ready: v${appPkg.version} (${Object.keys(bundleFiles).length} files, hash ${bundleHash.slice(0, 12)})`);

if (process.argv.includes('--ota-only')) {
  process.exit(0);
}

console.log('5. Compressing into standalone ZIP archive...');
if (fs.existsSync(zipFileDesktop)) {
  fs.unlinkSync(zipFileDesktop);
}
try {
  execSync(`tar -a -cf "${zipFileDesktop}" -C "${outputDir}" .`, { stdio: 'inherit' });
} catch {
  const zipScript = `
$src = "${outputDir.replace(/\\/g, '\\\\')}"
$zip = "${zipFileDesktop.replace(/\\/g, '\\\\')}"
if (Test-Path $zip) { Remove-Item $zip -Force }
Add-Type -AssemblyName System.IO.Compression.FileSystem
[System.IO.Compression.ZipFile]::CreateFromDirectory($src, $zip, [System.IO.Compression.CompressionLevel]::Fastest, $false)
`;
  const psTmp = path.join(rootDir, 'temp_zip.ps1');
  fs.writeFileSync(psTmp, zipScript, 'utf8');
  execSync(`powershell -ExecutionPolicy Bypass -File "${psTmp}"`);
  if (fs.existsSync(psTmp)) fs.unlinkSync(psTmp);
}

fs.copyFileSync(zipFileDesktop, path.join(pubDownloads, 'Pharma_Sentinel_Portable.zip'));
fs.copyFileSync(zipFileDesktop, path.join(distDownloads, 'Pharma_Sentinel_Portable.zip'));

const sizeMb = Math.round(fs.statSync(zipFileDesktop).size / (1024 * 1024) * 10) / 10;
console.log('======================================================');
console.log('🎉 PORTABLE DISTRIBUTION CREATED SUCCESSFULLY!');
console.log('📍 Zip Archive on Desktop:', zipFileDesktop, '(' + sizeMb + ' MB)');
console.log('📍 Uncompressed Portable Folder:', outputDir);
console.log('======================================================');

