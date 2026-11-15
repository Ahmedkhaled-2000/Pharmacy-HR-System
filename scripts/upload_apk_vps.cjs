const { execSync } = require('child_process');
const fs = require('fs');

const sshKey = 'vps-p-spark-1803.pem';
const host = 'admin@169.58.214.20';

console.log('📤 Uploading updated Android APK (app-release.apk) to VPS (169.58.214.20)...');
execSync(`scp -i ${sshKey} -o StrictHostKeyChecking=no app-release.apk ${host}:/tmp/app-release.apk`, { stdio: 'inherit' });

console.log('🚀 Copying to /var/www/pharmacy_frontend/downloads/ ...');
const remoteCmd = [
  'sudo mkdir -p /var/www/pharmacy_frontend/downloads',
  'sudo cp /tmp/app-release.apk /var/www/pharmacy_frontend/downloads/app-release.apk',
  'sudo cp /tmp/app-release.apk /var/www/pharmacy_frontend/downloads/pharmacy-employee-portal.apk',
  'sudo chown -R www-data:www-data /var/www/pharmacy_frontend/downloads',
  'sudo chmod 644 /var/www/pharmacy_frontend/downloads/*.apk',
  'rm -f /tmp/app-release.apk',
  'ls -lh /var/www/pharmacy_frontend/downloads/*.apk'
].join(' && ');

const output = execSync(`ssh -i ${sshKey} -o StrictHostKeyChecking=no ${host} "${remoteCmd}"`).toString();
console.log(output);
console.log('✅ Android APK uploaded & available at:');
console.log('   - https://169-58-214-20.sslip.io/downloads/app-release.apk');
console.log('   - https://169-58-214-20.sslip.io/downloads/pharmacy-employee-portal.apk');
