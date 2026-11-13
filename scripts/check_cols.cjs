const { execSync } = require('child_process');
const fs = require('fs');

const script = `
const { Client } = require('pg');
(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres:postgres_hr_2026_super_secure@postgres:5432/postgres' });
  await db.connect();

  const cols = await db.query("SELECT table_name, column_name FROM information_schema.columns WHERE table_name IN ('change_log', 'audit_logs', 'app_settings')");
  console.log(cols.rows);

  const res = await db.query("SELECT version, updated_at FROM public.app_settings WHERE key_name = 'pharmacy-tracker-data'");
  console.log('app_settings pharmacy-tracker-data version:', res.rows);

  await db.end();
})();
`;

fs.writeFileSync('temp_check_cols.cjs', script);

try {
  execSync('scp -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no temp_check_cols.cjs admin@169.58.214.20:/home/admin/temp_check_cols.cjs');
  const out = execSync('ssh -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no admin@169.58.214.20 "docker cp /home/admin/temp_check_cols.cjs hr-backend-server:/app/temp_check_cols.cjs && docker exec hr-backend-server node /app/temp_check_cols.cjs && docker exec hr-backend-server rm /app/temp_check_cols.cjs"').toString();
  console.log(out);
} finally {
  if (fs.existsSync('temp_check_cols.cjs')) fs.unlinkSync('temp_check_cols.cjs');
}

