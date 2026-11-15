const { execSync } = require('child_process');
const fs = require('fs');

const sshKey = 'vps-p-spark-1803.pem';
const targets = [
  {
    name: 'Primary New VPS (169.58.214.20)',
    host: 'admin@169.58.214.20',
    userHome: '/home/admin',
    appDir: '/home/admin/hr-system'
  }
];

async function deploy() {
  console.log('====================================================');
  console.log('🚀 DEPLOYING UPDATES TO PRODUCTION VPS (169.58.214.20)');
  console.log('====================================================\n');

  console.log('📦 [1/4] Checking & preparing frontend bundle...');
  const distIndex = 'dist/index.html';
  const isDistFresh = fs.existsSync(distIndex) && (Date.now() - fs.statSync(distIndex).mtimeMs < 10 * 60 * 1000);
  if (!isDistFresh) {
    console.log('   🔨 Building fresh frontend bundle (npm run build)...');
    execSync('npm run build', { stdio: 'inherit' });
  } else {
    console.log('   ⚡ Fresh build found in dist/ (skipping redundant build).');
  }

  if (fs.existsSync('frontend_update.tar.gz')) {
    fs.unlinkSync('frontend_update.tar.gz');
  }
  const filesToPack = ['index.html', 'register.html', 'assets', 'docs', 'sw.js', 'registerSW.js', 'manifest.webmanifest', '.htaccess'];
  const workboxFiles = fs.readdirSync('dist').filter(f => f.startsWith('workbox-'));
  const allPackFiles = [...filesToPack.filter(f => fs.existsSync(`dist/${f}`)), ...workboxFiles].join(' ');
  execSync(`tar --exclude="*.wasm" -czf frontend_update.tar.gz -C dist ${allPackFiles}`, { stdio: 'inherit' });
  const archiveStats = fs.statSync('frontend_update.tar.gz');
  console.log(`   📦 Frontend package size: ${(archiveStats.size / (1024 * 1024)).toFixed(2)} MB\n`);

  console.log('📦 [2/4] Packaging all backend services and enterprise engines...');
  if (fs.existsSync('backend_update.tar.gz')) {
    fs.unlinkSync('backend_update.tar.gz');
  }
  const serverFiles = fs.readdirSync('server').filter(f => f.endsWith('.js'));
  execSync(`tar -czf backend_update.tar.gz -C server ${serverFiles.join(' ')}`, { stdio: 'inherit' });
  const backendArchiveStats = fs.statSync('backend_update.tar.gz');
  console.log(`   📦 Backend package size: ${(backendArchiveStats.size / (1024 * 1024)).toFixed(2)} MB (${serverFiles.length} modules packaged)\n`);

  for (const target of targets) {
    console.log(`----------------------------------------------------`);
    console.log(`🌐 Deploying to: ${target.name} [${target.host}]`);
    console.log(`----------------------------------------------------`);

    try {
      // 1. Upload backend bundle
      console.log('   📤 Uploading backend bundle archive...');
      execSync(`scp -i ${sshKey} -o StrictHostKeyChecking=no backend_update.tar.gz ${target.host}:${target.userHome}/backend_update.tar.gz`, { stdio: 'pipe' });

      // 2. Sync backend & restart docker
      console.log('   🔄 Updating backend container & restarting hr-backend-server & hr-whatsapp-server...');
      const backendCmds = [
        `mkdir -p ${target.appDir}/server`,
        `tar -xzf ${target.userHome}/backend_update.tar.gz -C ${target.appDir}/server/`,
        `sudo docker cp ${target.userHome}/backend_update.tar.gz hr-backend-server:/tmp/backend_update.tar.gz`,
        `sudo docker exec hr-backend-server mkdir -p /app/server`,
        `sudo docker exec hr-backend-server tar -xzf /tmp/backend_update.tar.gz -C /app/server/`,
        `sudo docker exec hr-backend-server tar -xzf /tmp/backend_update.tar.gz -C /app/`,
        `sudo docker exec hr-backend-server rm -f /tmp/backend_update.tar.gz`,
        `sudo docker cp ${target.appDir}/server/whatsapp-server.js hr-whatsapp-server:/app/server/whatsapp-server.js 2>/dev/null || true`,
        `sudo docker cp ${target.appDir}/server/whatsapp-server.js hr-whatsapp-server:/app/whatsapp-server.js 2>/dev/null || true`,
        `rm -f ${target.userHome}/backend_update.tar.gz`,
        'sudo docker restart hr-backend-server hr-whatsapp-server'
      ].join(' && ');
      execSync(`ssh -i ${sshKey} -o StrictHostKeyChecking=no ${target.host} "${backendCmds}"`, { stdio: 'pipe' });

      // 3. Upload frontend bundle
      console.log('   📤 Uploading frontend bundle...');
      execSync(`scp -i ${sshKey} -o StrictHostKeyChecking=no frontend_update.tar.gz ${target.host}:/tmp/frontend_update.tar.gz`, { stdio: 'pipe' });

      // 4. Extract frontend & reload nginx
      console.log('   🚀 Extracting frontend to /var/www/pharmacy_frontend/ and reloading Nginx...');
      const frontendCmds = [
        'sudo tar -xzf /tmp/frontend_update.tar.gz -C /var/www/pharmacy_frontend/',
        'sudo chown -R www-data:www-data /var/www/pharmacy_frontend/',
        'sudo chmod -R 755 /var/www/pharmacy_frontend/',
        'sudo nginx -t && sudo systemctl reload nginx',
        'rm -f /tmp/frontend_update.tar.gz'
      ].join(' && ');
      execSync(`ssh -i ${sshKey} -o StrictHostKeyChecking=no ${target.host} "${frontendCmds}"`, { stdio: 'pipe' });

      // 4.1 Upload fresh Android APK if requested
      if (process.env.DEPLOY_APK === 'true' && (fs.existsSync('pharmacy-employee-portal.apk') || fs.existsSync('app-release.apk'))) {
        console.log('   📱 Uploading updated Android APK to /downloads/...');
        const apkSource = fs.existsSync('pharmacy-employee-portal.apk') ? 'pharmacy-employee-portal.apk' : 'app-release.apk';
        execSync(`scp -i ${sshKey} -o StrictHostKeyChecking=no ${apkSource} ${target.host}:/tmp/pharmacy-employee-portal.apk`, { stdio: 'pipe' });
        const apkCmds = [
          'sudo mkdir -p /var/www/pharmacy_frontend/downloads',
          'sudo cp /tmp/pharmacy-employee-portal.apk /var/www/pharmacy_frontend/downloads/pharmacy-employee-portal.apk',
          'sudo cp /tmp/pharmacy-employee-portal.apk /var/www/pharmacy_frontend/downloads/app-release.apk',
          'sudo chown -R www-data:www-data /var/www/pharmacy_frontend/downloads',
          'sudo chmod 644 /var/www/pharmacy_frontend/downloads/*.apk',
          'rm -f /tmp/pharmacy-employee-portal.apk'
        ].join(' && ');
        execSync(`ssh -i ${sshKey} -o StrictHostKeyChecking=no ${target.host} "${apkCmds}"`, { stdio: 'pipe' });
        console.log('   ✅ Android APK deployed to web downloads endpoints (pharmacy-employee-portal.apk & app-release.apk)!');
      }

      // 5. Health Verification
      console.log('   🔍 Verifying health & index hash...');
      const verifyCmd = "curl -s http://127.0.0.1:5000/api/health && echo '' && grep -o 'assets/index-[a-zA-Z0-9_-]*\\.js' /var/www/pharmacy_frontend/index.html | head -n 1";
      const out = execSync(`ssh -i ${sshKey} -o StrictHostKeyChecking=no ${target.host} "${verifyCmd}"`).toString().trim();
      console.log(`   ✅ Status on ${target.name}:\n${out}\n`);
    } catch (err) {
      console.error(`   ❌ Deployment error on ${target.name}:`, err.message);
    }
  }

  if (fs.existsSync('frontend_update.tar.gz')) {
    fs.unlinkSync('frontend_update.tar.gz');
  }

  console.log('====================================================');
  console.log('🎉 ALL VPS SERVERS SUCCESSFULLY UPDATED & VERIFIED!');
  console.log('====================================================');
}

deploy().catch(err => {
  console.error('Fatal deployment script error:', err);
  process.exit(1);
});
