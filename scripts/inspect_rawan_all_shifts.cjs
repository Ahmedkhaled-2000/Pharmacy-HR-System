const { execSync } = require('child_process');
const fs = require('fs');

const nodeScript = `
const { Client } = require('pg');
(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres:postgres_hr_2026_super_secure@postgres:5432/postgres' });
  await db.connect();
  
  const res = await db.query("SELECT value_data FROM public.app_settings WHERE key_name = 'pharmacy-tracker-data'");
  const data = res.rows[0].value_data;
  const shifts = (data.shifts || []).filter(s => String(s.employeeId) === 'emp_1789144674736' || String(s.employeeCode) === '103');
  console.log('Total shifts for Rawan (103):', shifts.length);
  // Sort by date desc
  shifts.sort((a,b) => (b.date || '').localeCompare(a.date || ''));
  console.log(JSON.stringify(shifts.slice(0, 10), null, 2));

  await db.end();
})().catch(console.error);
`;

fs.writeFileSync('temp_check_rawan_shifts.js', nodeScript);
execSync('scp -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no temp_check_rawan_shifts.js admin@169.58.214.20:/home/admin/temp_check_rawan_shifts.js');
const output = execSync('ssh -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no admin@169.58.214.20 "docker exec -i hr-backend-server node < /home/admin/temp_check_rawan_shifts.js"').toString();
console.log(output);
fs.unlinkSync('temp_check_rawan_shifts.js');

