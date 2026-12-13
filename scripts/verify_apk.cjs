const { execSync } = require('child_process');
const path = require('path');
const fs = require('fs');

const signer = path.join(process.env.LOCALAPPDATA, 'Android', 'Sdk', 'build-tools', '35.0.0', 'apksigner.bat');
const apk = path.resolve('app-release.apk');

try {
  const out = execSync(`"${signer}" verify --print-certs -v "${apk}"`, { encoding: 'utf-8' });
  console.log('=== APKSIGNER VERIFY CERTS OUTPUT ===');
  console.log(out);
} catch (e) {
  console.error('Verify failed:');
  console.log(e.stdout?.toString());
  console.error(e.stderr?.toString());
}
