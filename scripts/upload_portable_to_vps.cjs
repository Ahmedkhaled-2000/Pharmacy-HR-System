const { execSync } = require('child_process');
const fs = require('fs');

const sshKey = 'vps-p-spark-1803.pem';
const host = 'admin@169.58.214.20';

console.log('1. Preparing downloads directory on VPS...');
execSync(`ssh -i ${sshKey} -o StrictHostKeyChecking=no ${host} "sudo mkdir -p /var/www/pharmacy_frontend/downloads && sudo chown -R admin:admin /var/www/pharmacy_frontend/downloads"`);

console.log('2. Uploading Pharma_Sentinel_Portable.zip...');
execSync(`scp -i ${sshKey} -o StrictHostKeyChecking=no public/downloads/Pharma_Sentinel_Portable.zip ${host}:/var/www/pharmacy_frontend/downloads/Pharma_Sentinel_Portable.zip`);

console.log('3. Verifying on VPS...');
const out = execSync(`ssh -i ${sshKey} -o StrictHostKeyChecking=no ${host} "ls -lh /var/www/pharmacy_frontend/downloads/Pharma_Sentinel_Portable.zip"`).toString().trim();
console.log('VPS file:', out);
console.log('DONE!');
