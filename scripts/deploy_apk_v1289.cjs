const { execSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const sshKey = 'vps-p-spark-1803.pem';
const host = process.env.DEPLOY_HOST || 'admin@169.58.214.20';
const rootDir = path.resolve(__dirname, '..');
const sourceApk = path.join(
  rootDir,
  'pharma_employee_app',
  'build',
  'app',
  'outputs',
  'flutter-apk',
  'app-release.apk',
);

function findLatestBuildTools() {
  const sdkRoot = path.join(
    process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'),
    'Android',
    'Sdk',
    'build-tools',
  );
  const dirs = fs.readdirSync(sdkRoot).sort();
  if (dirs.length === 0) throw new Error('No Android SDK build-tools found');
  return path.join(sdkRoot, dirs[dirs.length - 1]);
}

function resolveHealthyJavaHome() {
  const cleanRoot = path.join(os.tmpdir(), 'jdk17_clean');
  if (fs.existsSync(cleanRoot)) {
    const stack = [cleanRoot];
    while (stack.length > 0) {
      const dir = stack.pop();
      if (fs.existsSync(path.join(dir, 'bin', 'java.exe'))) {
        return dir;
      }
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.isDirectory()) stack.push(path.join(dir, entry.name));
      }
    }
  }
  return process.env.JAVA_HOME;
}

console.log('🔍 [1/6] Verifying & Page-Aligning + Signing APK v1.2.89 (Build 72) (v1 + v2 + v3)...');
if (!fs.existsSync(sourceApk)) {
  console.error('❌ Source APK not found at:', sourceApk);
  process.exit(1);
}

const buildToolsDir = findLatestBuildTools();
const aapt2 = path.join(buildToolsDir, 'aapt2.exe');
const zipalign = path.join(buildToolsDir, 'zipalign.exe');
const apksigner = path.join(buildToolsDir, 'apksigner.bat');
const keystore = path.join(os.homedir(), '.android', 'debug.keystore');
const alignedApk = `${sourceApk}.aligned.apk`;
const env = { ...process.env };
const healthyJava = resolveHealthyJavaHome();
if (healthyJava) {
  env.JAVA_HOME = healthyJava;
  env.PATH = `${path.join(healthyJava, 'bin')};${env.PATH || ''}`;
}

execSync(`"${zipalign}" -f -p 4 "${sourceApk}" "${alignedApk}"`, { stdio: 'inherit', env });
fs.renameSync(alignedApk, sourceApk);

execSync(
  `"${apksigner}" sign --ks "${keystore}" --ks-pass pass:android --ks-key-alias androiddebugkey --key-pass pass:android --min-sdk-version 21 --v1-signing-enabled true --v2-signing-enabled true --v3-signing-enabled true --v4-signing-enabled false "${sourceApk}"`,
  { stdio: 'inherit', env },
);

const verifyOut = execSync(`"${apksigner}" verify --verbose --print-certs --min-sdk-version 21 "${sourceApk}"`, {
  encoding: 'utf-8',
  env,
});
console.log(verifyOut);
if (
  !verifyOut.includes('Verified using v1 scheme (JAR signing): true') ||
  !verifyOut.includes('Verified using v2 scheme (APK Signature Scheme v2): true') ||
  !verifyOut.includes('Verified using v3 scheme (APK Signature Scheme v3): true')
) {
  throw new Error('APK signature verification failed: v1, v2, and v3 must all be true!');
}

execSync(`"${zipalign}" -c -p 4 "${sourceApk}"`, { stdio: 'inherit', env });

if (fs.existsSync(aapt2)) {
  const badging = execSync(`"${aapt2}" dump badging "${sourceApk}"`, { encoding: 'utf-8', env });
  const firstLine = badging.split(/\r?\n/)[0] || '';
  console.log('📋 Badging:', firstLine);
  if (!firstLine.includes("versionCode='72'") || !firstLine.includes("versionName='1.2.89'")) {
    throw new Error(`Unexpected APK version metadata: ${firstLine}`);
  }
  const perms = execSync(`"${aapt2}" dump permissions "${sourceApk}"`, { encoding: 'utf-8', env });
  if (perms.includes('USE_BIOMETRIC') || perms.includes('USE_FINGERPRINT')) {
    throw new Error('Biometric/Fingerprint permission leaked into manifest!');
  }
  console.log('🛡️ Permission Check: CLEAN_NO_BIOMETRIC_OR_FINGERPRINT');
}

const stats = fs.statSync(sourceApk);
const sizeBytes = stats.size;
const sizeMB = (sizeBytes / (1024 * 1024)).toFixed(2);
const apkBuffer = fs.readFileSync(sourceApk);
const sha256Checksum = crypto.createHash('sha256').update(apkBuffer).digest('hex');
console.log(`✅ APK signed & aligned! Size: ${sizeBytes} bytes (~${sizeMB} MB)`);
console.log(`🔐 SHA-256: ${sha256Checksum}`);

console.log('📦 [2/6] Extracting APK to public/downloads, dist/downloads, and workspace root...');
const localTargets = [
  path.join(rootDir, 'public', 'downloads', 'app-release.apk'),
  path.join(rootDir, 'public', 'downloads', 'pharmacy-employee-portal.apk'),
  path.join(rootDir, 'dist', 'downloads', 'app-release.apk'),
  path.join(rootDir, 'dist', 'downloads', 'pharmacy-employee-portal.apk'),
  path.join(rootDir, 'app-release.apk'),
  path.join(rootDir, 'pharmacy-employee-portal.apk'),
  path.join(rootDir, 'pharma_employee_app.apk'),
];

for (const target of localTargets) {
  const dir = path.dirname(target);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(sourceApk, target);
  console.log(`  -> Copied to: ${target}`);
}

console.log(`🚀 [3/6] Uploading APK to VPS (${host}) via SSH stream...`);
const apkFd = fs.openSync(sourceApk, 'r');
try {
  execSync(`ssh -i ${sshKey} -o StrictHostKeyChecking=no ${host} "cat > /tmp/app-release.apk"`, {
    stdio: [apkFd, 'inherit', 'inherit'],
    cwd: rootDir,
  });
} finally {
  fs.closeSync(apkFd);
}

console.log('🚀 [4/6] Publishing APK in VPS web downloads directory...');
const vpsCommands = [
  'sudo mkdir -p /var/www/pharmacy_frontend/downloads',
  'sudo cp /tmp/app-release.apk /var/www/pharmacy_frontend/downloads/app-release.apk',
  'sudo cp /tmp/app-release.apk /var/www/pharmacy_frontend/downloads/pharmacy-employee-portal.apk',
  'sudo chown -R www-data:www-data /var/www/pharmacy_frontend/downloads',
  'sudo chmod 755 /var/www/pharmacy_frontend/downloads/app-release.apk',
  'sudo chmod 755 /var/www/pharmacy_frontend/downloads/pharmacy-employee-portal.apk',
  'cp /tmp/app-release.apk /home/admin/app-release.apk',
  'rm -f /tmp/app-release.apk',
].join(' && ');

execSync(`ssh -i ${sshKey} -o StrictHostKeyChecking=no ${host} "${vpsCommands}"`, {
  stdio: 'inherit',
  cwd: rootDir,
});

console.log('🗄️ [5/6] Registering v1.2.89 (Build 72) in PostgreSQL app_versions on VPS...');
const changeLogText = [
  'تحديث v1.2.89 (Build 72):',
  '• ترقية النطاق الرسمي السحابي للمنظومة إلى https://pharmasystem.net مع الترحيل التلقائي الصامت للأجهزة المربوطة مسبقاً دون الحاجة لإعادة مسح رمز QR',
  '• تعزيز أمان الاتصال وتشفير حركة البيانات عبر البوابة الرسمية الجديدة',
].join('\\n');

const sql = `
UPDATE public.app_versions SET is_active = false WHERE platform = 'android';
INSERT INTO public.app_versions (
  platform,
  version_name,
  version_code,
  min_supported_code,
  download_url,
  sha256_checksum,
  file_size,
  mandatory_update,
  release_notes,
  is_active,
  created_at
) VALUES (
  'android',
  '1.2.89',
  72,
  60,
  '/downloads/pharmacy-employee-portal.apk',
  '${sha256Checksum}',
  ${sizeBytes},
  false,
  E'${changeLogText}',
  true,
  NOW()
)
ON CONFLICT (platform, version_code) DO UPDATE SET
  version_name = EXCLUDED.version_name,
  min_supported_code = EXCLUDED.min_supported_code,
  download_url = EXCLUDED.download_url,
  sha256_checksum = EXCLUDED.sha256_checksum,
  file_size = EXCLUDED.file_size,
  mandatory_update = false,
  release_notes = EXCLUDED.release_notes,
  is_active = true,
  created_at = NOW();
SELECT platform, version_name, version_code, is_active, sha256_checksum, file_size FROM public.app_versions ORDER BY version_code DESC LIMIT 3;
`;

const psqlCmd = `ssh -i ${sshKey} -o StrictHostKeyChecking=no ${host} "sudo docker exec -i hr-postgres psql -U postgres -d postgres"`;
const dbOut = execSync(psqlCmd, { input: sql, encoding: 'utf-8', cwd: rootDir });
console.log('PostgreSQL Output:\n', dbOut);

console.log('🎉 [6/6] APK v1.2.89 (Build 72) SIGNED (v1+v2+v3), ALIGNED, UPLOADED, AND REGISTERED ON VPS!');
