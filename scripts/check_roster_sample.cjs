const { execSync } = require('child_process');
const fs = require('fs');

const script = `
const { Client } = require('pg');
(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres:postgres_hr_2026_super_secure@postgres:5432/postgres' });
  await db.connect();

  const res = await db.query("SELECT value_data FROM public.app_settings WHERE key_name = 'pharmacy-tracker-data'");
  const trackerData = res.rows[0]?.value_data || {};
  const rosters = trackerData.rosters || [];
  console.log('Roster count:', Array.isArray(rosters) ? rosters.length : Object.keys(rosters).length);
  const sample = Array.isArray(rosters) ? rosters.slice(0, 3) : Object.values(rosters).slice(0, 3);
  console.log(JSON.stringify(sample, null, 2));

  await db.end();
})();
`;

fs.writeFileSync('temp_sample_roster.cjs', script);

try {
  execSync('scp -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no temp_sample_roster.cjs admin@169.58.214.20:/home/admin/temp_sample_roster.cjs');
  const out = execSync('ssh -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no admin@169.58.214.20 "docker cp /home/admin/temp_sample_roster.cjs hr-backend-server:/app/temp_sample_roster.cjs && docker exec hr-backend-server node /app/temp_sample_roster.cjs && docker exec hr-backend-server rm /app/temp_sample_roster.cjs"').toString();
  console.log(out);
} finally {
  if (fs.existsSync('temp_sample_roster.cjs')) fs.unlinkSync('temp_sample_roster.cjs');
}

