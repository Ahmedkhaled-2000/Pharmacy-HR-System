const { execSync } = require('child_process');
const fs = require('fs');

const script = `
const { Client } = require('pg');
(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres:postgres_hr_2026_super_secure@postgres:5432/postgres' });
  await db.connect();

  const res = await db.query("SELECT value_data FROM public.app_settings WHERE key_name = 'pharmacy-tracker-data'");
  const trackerData = res.rows[0]?.value_data || {};
  const shifts = trackerData.shifts || [];

  console.log('--- ALL SHIFTS FOR TAHA, NEAMA, ASMAA ON 2026-11-12 & 2026-11-13 ---');
  const targetIds = ['emp_1789231533592', 'emp_1789405811945_q0y1k', 'emp_1789327409504_d16gd'];
  const matches = shifts.filter(s => targetIds.includes(String(s.employeeId)) && (s.date === '2026-11-12' || s.date === '2026-11-13'));
  console.log(JSON.stringify(matches, null, 2));

  await db.end();
})();
`;

fs.writeFileSync('temp_check_exact.cjs', script);

try {
  execSync('scp -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no temp_check_exact.cjs admin@169.58.214.20:/home/admin/temp_check_exact.cjs');
  const out = execSync('ssh -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no admin@169.58.214.20 "docker cp /home/admin/temp_check_exact.cjs hr-backend-server:/app/temp_check_exact.cjs && docker exec hr-backend-server node /app/temp_check_exact.cjs && docker exec hr-backend-server rm /app/temp_check_exact.cjs"').toString();
  console.log(out);
} finally {
  if (fs.existsSync('temp_check_exact.cjs')) fs.unlinkSync('temp_check_exact.cjs');
}

