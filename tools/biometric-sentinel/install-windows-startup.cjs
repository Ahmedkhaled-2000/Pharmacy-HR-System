const { execSync } = require('child_process');
const path = require('path');
const os = require('os');
const fs = require('fs');

const rootDir = path.resolve(__dirname, '..', '..');
const vbsPath = path.join(rootDir, 'run_biometric_sentinel.vbs');

// 1. تسجيل البرنامج في سجل ويندوز (Windows Run Registry)
const regCommand = `reg add "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run" /v "PharmaBiometricSentinel" /t REG_SZ /d "wscript.exe \\"${vbsPath}\\" --hidden" /f`;

try {
  execSync(regCommand, { stdio: 'inherit' });
  console.log('✅ تم تسجيل التطبيق في سجل بدء تشغيل الويندوز بنجاح (Startup Registry Key Installed)');
} catch (e) {
  console.error('Error adding registry key:', e.message);
}

// 2. وضع اختصار صامت في مجلد بدء التشغيل
const startupDir = path.join(os.homedir(), 'AppData', 'Roaming', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
if (fs.existsSync(startupDir)) {
  const startupShortcut = path.join(startupDir, 'Pharma_Sentinel.lnk');
  const vbsScript = `
Set WshShell = CreateObject("WScript.Shell")
Set Shortcut = WshShell.CreateShortcut("${startupShortcut.replace(/\\/g, '\\\\')}")
Shortcut.TargetPath = "wscript.exe"
Shortcut.Arguments = """${vbsPath.replace(/\\/g, '\\\\')}"" --hidden"
Shortcut.WorkingDirectory = "${rootDir.replace(/\\/g, '\\\\')}"
Shortcut.Description = "Pharma Biometric Sentinel Pro"
Shortcut.WindowStyle = 7
Shortcut.Save
`;
  const tmpVbs = path.join(__dirname, 'temp_startup_lnk.vbs');
  fs.writeFileSync(tmpVbs, vbsScript, 'utf8');
  try {
    execSync(`cscript //nologo "${tmpVbs}"`);
    if (fs.existsSync(tmpVbs)) fs.unlinkSync(tmpVbs);
    console.log('✅ تم إنشاء اختصار الإقلاع التلقائي في مجلد Startup:', startupShortcut);
  } catch (err) {
    if (fs.existsSync(tmpVbs)) fs.unlinkSync(tmpVbs);
  }
}
