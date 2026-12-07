const { execSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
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

console.log('🔍 [1/5] Verifying built APK at:', sourceApk);
if (!fs.existsSync(sourceApk)) {
  console.error('❌ Source APK not found at:', sourceApk);
  process.exit(1);
}

const stats = fs.statSync(sourceApk);
const sizeBytes = stats.size;
const sizeMB = (sizeBytes / (1024 * 1024)).toFixed(2);
const apkBuffer = fs.readFileSync(sourceApk);
const sha256Checksum = crypto.createHash('sha256').update(apkBuffer).digest('hex');
console.log(`✅ APK verified! Size: ${sizeBytes} bytes (~${sizeMB} MB)`);
console.log(`🔐 SHA-256: ${sha256Checksum}`);

console.log('📦 [2/5] Extracting APK to public/downloads, dist/downloads, and workspace root...');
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

console.log(`🚀 [3/5] Uploading APK to VPS (${host}) via SCP...`);
execSync(`scp -i ${sshKey} -o StrictHostKeyChecking=no "${sourceApk}" ${host}:/tmp/app-release.apk`, {
  stdio: 'inherit',
  cwd: rootDir,
});

console.log('🚀 [4/5] Publishing APK in VPS web downloads directory...');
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

console.log('🗄️ [5/5] Registering v1.2.85 (Build 67) in PostgreSQL app_versions on VPS...');
const changeLogText = [
  'تحديث v1.2.85 (Build 67):',
  '• استعادة واجهة تسجيل الدخول الموحدة وبوابة مساحات العمل والتنقل التفاعلي',
  '• استعادة منظومة الصيدلية والمشتريات OutStock بالكامل مع معالجة الشاشات الصغيرة 320dp',
  '• تشغيل فيديو الافتتاحية كاملاً حتى نهايته مع مؤشر نقاط الموشن الاحترافي وإزالة شريط التحميل',
  '• توحيد أيقونة التطبيق على الأندرويد (Adaptive Icons + إشعارات أحادية) وعبر واجهات التطبيق',
  '• تحسين الأداء ومنع التهنيج (Isolate لبصمة الوجه + عزل ساعة الكشك + مزامنة ذرية مستهدفة)',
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
  '1.2.85',
  67,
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

console.log('✅ APK v1.2.85 (Build 67) EXTRACTED, UPLOADED, AND REGISTERED ON VPS!');
