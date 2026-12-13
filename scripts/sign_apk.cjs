const { execSync } = require('child_process');
const path = require('path');
const os = require('os');
const fs = require('fs');

const jarsigner = 'C:\\Users\\Ahmed Khaled\\AppData\\Local\\Programs\\Eclipse Adoptium\\jdk-17.0.20.1+1\\bin\\jarsigner.exe';
const apksigner = path.join(process.env.LOCALAPPDATA, 'Android', 'Sdk', 'build-tools', '35.0.0', 'apksigner.bat');
const ks = path.join(os.homedir(), '.android', 'debug.keystore');
const apk = path.resolve('pharma_employee_app', 'build', 'app', 'outputs', 'flutter-apk', 'app-release.apk');

if (!fs.existsSync(apk)) {
  console.error('Target APK does not exist:', apk);
  process.exit(1);
}

console.log('1. Signing with jarsigner for v1 JAR signing...');
const jarCmd = `"${jarsigner}" -keystore "${ks}" -storepass android -keypass android "${apk}" androiddebugkey`;
execSync(jarCmd, { stdio: 'inherit' });

console.log('2. Signing with apksigner for v2 & v3 schemes...');
const signCmd = `"${apksigner}" sign --ks "${ks}" --ks-pass pass:android --ks-key-alias androiddebugkey --key-pass pass:android --v1-signing-enabled true --v2-signing-enabled true --v3-signing-enabled true "${apk}"`;
execSync(signCmd, { stdio: 'inherit' });

console.log('3. Verifying signed APK...');
const verifyCmd = `"${apksigner}" verify -v --print-certs "${apk}"`;
const out = execSync(verifyCmd, { encoding: 'utf-8' });
console.log(out);
