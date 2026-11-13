const { execSync } = require('child_process');
const fs = require('fs');

const script = `
const { Client } = require('pg');
(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres:postgres_hr_2026_super_secure@postgres:5432/postgres' });
  await db.connect();
  const res = await db.query("SELECT version FROM public.app_settings WHERE key_name = 'pharmacy-tracker-data'");
  console.log('Current DB version:', res.rows[0].version);

  const logs = await db.query("SELECT id, action_type, entity_key, version, client_ip, created_at FROM public.sync_logs WHERE id >= 7609 ORDER BY id ASC LIMIT 50");
  console.log('Sync logs since repair:');
  console.log(logs.rows);

  await db.end();
  process.exit(0);
})().catch(err => { console.error(err); process.exit(1); });
`;

fs.writeFileSync('temp_check_sync.cjs', script);
try {
  execSync('scp -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no temp_check_sync.cjs admin@169.58.214.20:/home/admin/temp_check_sync.cjs');
  const out = execSync('ssh -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no admin@169.58.214.20 "docker cp /home/admin/temp_check_sync.cjs hr-backend-server:/app/temp_check_sync.cjs && docker exec hr-backend-server node /app/temp_check_sync.cjs && docker exec hr-backend-server rm /app/temp_check_sync.cjs"').toString();
  console.log(out);
} finally {
  if (fs.existsSync('temp_check_sync.cjs')) fs.unlinkSync('temp_check_sync.cjs');
}
