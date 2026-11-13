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

  console.log('--- ALL SHIFTS FOR TAHA (emp_1789231533592) in November 2026 ---');
  const tahaShifts = shifts.filter(s => String(s.employeeId) === 'emp_1789231533592' && s.date >= '2026-11-01');
  console.log(JSON.stringify(tahaShifts, null, 2));

  console.log('--- ALL SHIFTS FOR NEAMA (emp_1789405811945_q0y1k) in November 2026 ---');
  const neamaShifts = shifts.filter(s => String(s.employeeId) === 'emp_1789405811945_q0y1k' && s.date >= '2026-11-01');
  console.log(JSON.stringify(neamaShifts, null, 2));

  await db.end();
})();
`;

fs.writeFileSync('temp_check_taha_nov.cjs', script);

try {
  execSync('scp -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no temp_check_taha_nov.cjs admin@169.58.214.20:/home/admin/temp_check_taha_nov.cjs');
  const out = execSync('ssh -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no admin@169.58.214.20 "docker cp /home/admin/temp_check_taha_nov.cjs hr-backend-server:/app/temp_check_taha_nov.cjs && docker exec hr-backend-server node /app/temp_check_taha_nov.cjs && docker exec hr-backend-server rm /app/temp_check_taha_nov.cjs"').toString();
  console.log(out);
} finally {
  if (fs.existsSync('temp_check_taha_nov.cjs')) fs.unlinkSync('temp_check_taha_nov.cjs');
}

