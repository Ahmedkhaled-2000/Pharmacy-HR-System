const { execSync } = require('child_process');
const fs = require('fs');

const script = `
const { Client } = require('pg');
(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres:postgres_hr_2026_super_secure@postgres:5432/postgres' });
  await db.connect();
  const res = await db.query("SELECT value_data FROM public.app_settings WHERE key_name = 'pharmacy-tracker-data'");
  const data = res.rows[0].value_data;
  
  const emp1155 = (data.employees || []).find(e => String(e.code) === '1155' || String(e.id) === 'emp_1790011532177_tzj77');
  console.log('Emp 1155:', emp1155?.name, emp1155?.code);
  console.log('Active 1155:', data.activeShifts?.['1155'] || data.activeShifts?.['emp_1790011532177_tzj77']);
  
  const raw1155 = await db.query("SELECT id, device_user_pin, punch_time, action_type FROM public.biometric_raw_punches WHERE device_user_pin = '1155' ORDER BY id DESC LIMIT 5");
  console.log('Raw punches for 1155:', raw1155.rows);

  await db.end();
  process.exit(0);
})().catch(err => { console.error(err); process.exit(1); });
`;

fs.writeFileSync('temp_check_1155.cjs', script);
try {
  execSync('scp -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no temp_check_1155.cjs admin@169.58.214.20:/home/admin/temp_check_1155.cjs');
  const out = execSync('ssh -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no admin@169.58.214.20 "docker cp /home/admin/temp_check_1155.cjs hr-backend-server:/app/temp_check_1155.cjs && docker exec hr-backend-server node /app/temp_check_1155.cjs && docker exec hr-backend-server rm /app/temp_check_1155.cjs"').toString();
  console.log(out);
} finally {
  if (fs.existsSync('temp_check_1155.cjs')) fs.unlinkSync('temp_check_1155.cjs');
}

