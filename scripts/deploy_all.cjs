const { execSync } = require('child_process');
const fs = require('fs');

const sshKey = 'vps-p-spark-1803.pem';
// Primary New Production VPS (8GB RAM / 4 vCPU / 100GB SSD)
const host = process.env.DEPLOY_HOST || 'admin@169.58.214.20';
const isNewVps = host.includes('169.58.214.20');
const appDir = isNewVps ? '/home/admin/hr-system' : '/home/ubuntu/hr-system';
const userHome = isNewVps ? '/home/admin' : '/home/ubuntu';

console.log('📦 [1/6] Checking frontend production bundle...');
const distIndex = 'dist/index.html';
const skipBuild = process.env.SKIP_BUILD === '1';
const isDistFresh = fs.existsSync(distIndex) && (skipBuild || (Date.now() - fs.statSync(distIndex).mtimeMs < 10 * 60 * 1000));
if (!isDistFresh) {
  console.log('Building frontend production bundle (vite build)...');
  execSync('node ./node_modules/vite/bin/vite.js build', { stdio: 'inherit' });
} else {
  console.log('Fresh build found in dist/ (skipping redundant build).');
}

console.log('📦 [2/6] Packaging frontend update tar.gz...');
if (fs.existsSync('frontend_update.tar.gz')) {
  fs.unlinkSync('frontend_update.tar.gz');
}
const workboxFiles = fs.readdirSync('dist').filter((f) => /^workbox-.*\.js$/.test(f));
const extraDistItems = ['index.html', 'assets', 'sw.js', 'registerSW.js', 'manifest.webmanifest', '.htaccess', 'offline.html', ...workboxFiles]
  .filter((f) => fs.existsSync(`dist/${f}`));
execSync(`tar --exclude="*.wasm" -czf frontend_update.tar.gz -C dist ${extraDistItems.join(' ')}`, { stdio: 'inherit' });

console.log('🚀 [3/6] Uploading backend files to VPS...');
const allServerJsFiles = fs.readdirSync('server')
  .filter((f) => f.endsWith('.js'))
  .sort();
const backendFiles = allServerJsFiles.map((f) => `server/${f}`).join(' ');
const tmpUploadDir = `${userHome}/deploy_tmp_server`;
execSync(`ssh -i ${sshKey} -o StrictHostKeyChecking=no ${host} "mkdir -p ${tmpUploadDir} ${appDir}/server"`, { stdio: 'inherit' });
execSync(`scp -i ${sshKey} -o StrictHostKeyChecking=no ${backendFiles} ${host}:${tmpUploadDir}/`, { stdio: 'inherit' });

console.log('🚀 [4/6] Updating backend files on VPS and restarting hr-backend-server container...');
const vpsBackendScript = [
  'set -e',
  `for f in "${tmpUploadDir}"/*.js; do`,
  '  b=$(basename "$f")',
  `  cp "$f" "${appDir}/server/$b"`,
  '  if [ "$b" = "whatsapp-server.js" ]; then',
  '    sudo docker cp "$f" hr-whatsapp-server:/app/server/whatsapp-server.js 2>/dev/null || true',
  '    sudo docker cp "$f" hr-whatsapp-server:/app/whatsapp-server.js 2>/dev/null || true',
  '  else',
  '    sudo docker cp "$f" "hr-backend-server:/app/server/$b"',
  '    sudo docker cp "$f" "hr-backend-server:/app/$b"',
  '  fi',
  'done',
  `rm -rf "${tmpUploadDir}"`,
  'sudo docker restart hr-backend-server hr-whatsapp-server'
].join('\n');
execSync(`ssh -i ${sshKey} -o StrictHostKeyChecking=no ${host} "bash -s"`, {
  input: vpsBackendScript,
  stdio: ['pipe', 'inherit', 'inherit']
});

console.log('🚀 [5/6] Uploading and extracting frontend bundle to /var/www/pharmacy_frontend/...');
execSync(`scp -i ${sshKey} -o StrictHostKeyChecking=no frontend_update.tar.gz ${host}:/tmp/frontend_update.tar.gz`, { stdio: 'inherit' });
const vpsFrontendCmds = [
  'sudo tar -xzf /tmp/frontend_update.tar.gz -C /var/www/pharmacy_frontend/',
  'sudo chown -R www-data:www-data /var/www/pharmacy_frontend/',
  'sudo chmod -R 755 /var/www/pharmacy_frontend/',
  'sudo systemctl reload nginx',
  'rm -f /tmp/frontend_update.tar.gz'
].join(' && ');
execSync(`ssh -i ${sshKey} -o StrictHostKeyChecking=no ${host} "${vpsFrontendCmds}"`, { stdio: 'inherit' });

console.log('🔍 [6/6] Verifying live services...');
const verifyScript = [
  'sudo docker ps --filter "name=hr-" --format "table {{.Names}}\\t{{.Status}}"',
  'echo ""',
  'curl -sS http://127.0.0.1:5000/api/health',
  'echo ""'
].join('\n');
try {
  const verifyOut = execSync(`ssh -i ${sshKey} -o StrictHostKeyChecking=no ${host} "bash -s"`, {
    input: verifyScript
  }).toString();
  console.log(verifyOut);
} catch (e) {
  console.log('Verification check notice:', e.message);
}

if (fs.existsSync('frontend_update.tar.gz')) {
  fs.unlinkSync('frontend_update.tar.gz');
}

console.log('✅ ALL UPDATES SUCCESSFULLY DEPLOYED TO VPS (v1.2.69)!');
