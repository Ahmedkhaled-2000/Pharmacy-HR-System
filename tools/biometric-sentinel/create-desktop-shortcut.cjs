const { execSync } = require('child_process');
const path = require('path');
const os = require('os');
const fs = require('fs');

const desktopDir = path.join(os.homedir(), 'Desktop');
const currentDir = __dirname;
const vbsPath = path.join(currentDir, 'launch-silent.vbs');
const shortcutPath = path.join(desktopDir, 'Pharma_Sentinel.lnk');

// إنشاء اختصار سطح المكتب عبر VBScript لضمان عدم وجود أخطاء في المسافات
const vbsScript = `
Set WshShell = CreateObject("WScript.Shell")
Set Shortcut = WshShell.CreateShortcut("${shortcutPath.replace(/\\/g, '\\\\')}")
Shortcut.TargetPath = "wscript.exe"
Shortcut.Arguments = """${vbsPath.replace(/\\/g, '\\\\')}"""
Shortcut.WorkingDirectory = "${currentDir.replace(/\\/g, '\\\\')}"
Shortcut.Description = "Pharma Biometric Sentinel Pro"
Shortcut.WindowStyle = 7
Shortcut.Save
`;

const tempVbs = path.join(currentDir, 'temp_create_lnk.vbs');
fs.writeFileSync(tempVbs, vbsScript, 'utf8');

try {
  execSync(`cscript //nologo "${tempVbs}"`);
  if (fs.existsSync(tempVbs)) fs.unlinkSync(tempVbs);
  console.log('✅ تم إنشاء اختصار سطح المكتب بنجاح في:', shortcutPath);
} catch (e) {
  console.error('Error creating shortcut:', e.message);
}
