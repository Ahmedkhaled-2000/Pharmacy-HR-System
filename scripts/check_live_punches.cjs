const { execSync } = require('child_process');
const fs = require('fs');

const script = `
const { Client } = require('pg');
(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres:postgres_hr_2026_super_secure@postgres:5432/postgres' });
  await db.connect();
  
  console.log('--- RECENT BIOMETRIC RAW PUNCHES ---');
  const recent = await db.query("SELECT * FROM public.biometric_raw_punches ORDER BY id DESC LIMIT 20");
  console.log(JSON.stringify(recent.rows, null, 2));

  console.log('--- RECENT AUDIT LOGS OR PUNCH LOGS ---');
  const tables = await db.query("SELECT table_name FROM information_schema.tables WHERE table_schema='public'");
  console.log(tables.rows.map(r => r.table_name));

  await db.end();
  process.exit(0);
})().catch(err => {
  console.error(err);
  process.exit(1);
});
`;

fs.writeFileSync('temp_check_punches.cjs', script);
try {
  execSync('scp -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no temp_check_punches.cjs admin@169.58.214.20:/home/admin/temp_check_punches.cjs');
  const out = execSync('ssh -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no admin@169.58.214.20 "docker cp /home/admin/temp_check_punches.cjs hr-backend-server:/app/temp_check_punches.cjs && docker exec hr-backend-server node /app/temp_check_punches.cjs && docker exec hr-backend-server rm /app/temp_check_punches.cjs"').toString();
  console.log(out);
} finally {
  if (fs.existsSync('temp_check_punches.cjs')) fs.unlinkSync('temp_check_punches.cjs');
}

