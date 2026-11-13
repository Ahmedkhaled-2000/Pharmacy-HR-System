const { execSync } = require('child_process');
const fs = require('fs');

const script = `
const { Client } = require('pg');
(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres:postgres_hr_2026_super_secure@postgres:5432/postgres' });
  await db.connect();

  const res = await db.query("SELECT value_data FROM public.app_settings WHERE key_name = 'pharmacy-tracker-data'");
  const trackerData = res.rows[0]?.value_data || {};
  console.log('Keys in trackerData:', Object.keys(trackerData));
  console.log('Roster keys:', Object.keys(trackerData.rosters || {}).slice(0, 20));
  if (trackerData.branchRosters) console.log('branchRosters keys:', Object.keys(trackerData.branchRosters));

  await db.end();
})();
`;

fs.writeFileSync('temp_check_roster_keys.cjs', script);

try {
  execSync('scp -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no temp_check_roster_keys.cjs admin@169.58.214.20:/home/admin/temp_check_roster_keys.cjs');
  const out = execSync('ssh -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no admin@169.58.214.20 "docker cp /home/admin/temp_check_roster_keys.cjs hr-backend-server:/app/temp_check_roster_keys.cjs && docker exec hr-backend-server node /app/temp_check_roster_keys.cjs && docker exec hr-backend-server rm /app/temp_check_roster_keys.cjs"').toString();
  console.log(out);
} finally {
  if (fs.existsSync('temp_check_roster_keys.cjs')) fs.unlinkSync('temp_check_roster_keys.cjs');
}

