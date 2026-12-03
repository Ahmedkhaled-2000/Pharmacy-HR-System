const { execSync } = require('child_process');

console.log('🚀 Copying server files to VPS 169.58.214.20...');
const sshKey = 'vps-p-spark-1803.pem';
const host = 'admin@169.58.214.20';
const files = [
  'error-sentinel.js',
  'code-server-auditor.js',
  'hr-backend.js',
  'biometric-manager.js',
  'outstock-manager.js',
  'loans-settlement-core.js',
  'payroll-loans-daemon.js',
  'saas-manager.js'
];

for (const f of files) {
  execSync(`scp -i ${sshKey} -o StrictHostKeyChecking=no server/${f} ${host}:/home/admin/${f}`);
}

console.log('🔄 Updating containers & persistent directories...');
const remoteCmds = [
  // 1. Host repo
  'mkdir -p /home/admin/hr-system/server',
  ...files.map(f => `cp /home/admin/${f} /home/admin/hr-system/server/${f}`),
  // 2. hr-backend-server container
  ...files.map(f => `sudo docker cp /home/admin/${f} hr-backend-server:/app/server/${f} 2>/dev/null || true`),
  ...files.map(f => `sudo docker cp /home/admin/${f} hr-backend-server:/app/${f} 2>/dev/null || true`),
  // 3. hr-whatsapp-server container (shares error-sentinel if needed)
  'sudo docker cp /home/admin/error-sentinel.js hr-whatsapp-server:/app/server/error-sentinel.js 2>/dev/null || true',
  'sudo docker cp /home/admin/error-sentinel.js hr-whatsapp-server:/app/error-sentinel.js 2>/dev/null || true',
  // 4. Restart backend
  'sudo docker restart hr-backend-server'
].join(' && ');

execSync(`ssh -i ${sshKey} -o StrictHostKeyChecking=no ${host} "${remoteCmds}"`, { stdio: 'inherit' });
console.log('✅ Deployment & container restart finished in seconds!');
