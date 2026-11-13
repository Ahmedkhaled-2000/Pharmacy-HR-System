const { execSync } = require('child_process');
const fs = require('fs');

const script = `
const { Client } = require('pg');
(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres:postgres_hr_2026_super_secure@postgres:5432/postgres' });
  await db.connect();
  const res = await db.query("SELECT value_data FROM public.app_settings WHERE key_name = 'pharmacy-tracker-data'");
  const data = res.rows[0].value_data;
  console.log('--- ACTIVE SHIFTS KEYS ---');
  console.log(Object.keys(data.activeShifts || {}));
  console.log('--- ACTIVE SHIFTS FOR NADA ---');
  console.log('Key 119:', JSON.stringify(data.activeShifts?.['119'], null, 2));
  console.log('Key emp_1789243330471:', JSON.stringify(data.activeShifts?.['emp_1789243330471'], null, 2));

  console.log('--- ALL ACTIVE SHIFTS SUMMARY ---');
  for (const [k, v] of Object.entries(data.activeShifts || {})) {
    console.log(k, v ? { name: v.name, employeeCode: v.employeeCode, date: v.date, timeIn: v.timeIn } : 'null/empty');
  }

  console.log('--- SHIFTS FOR NADA (119) ---');
  const nadaShifts = (data.shifts || []).filter(s => String(s.employeeCode) === '119' || String(s.employeeId).includes('1789243330471') || (s.name && s.name.includes('ندى')));
  console.log(JSON.stringify(nadaShifts.slice(-5), null, 2));

  console.log('--- RAW PUNCHES FOR NADA (119 / emp_1789243330471) ---');
  const rawPunches = await db.query("SELECT id, employee_id, punch_time, action_type, raw_punch_state FROM public.biometric_raw_punches WHERE employee_id LIKE '%1789243330471%' OR employee_id = '119' ORDER BY punch_time DESC LIMIT 10");
  console.log(JSON.stringify(rawPunches.rows, null, 2));

  await db.end();
  process.exit(0);
})().catch(err => {
  console.error(err);
  process.exit(1);
});
`;

fs.writeFileSync('temp_check_live.cjs', script);
try {
  execSync('scp -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no temp_check_live.cjs admin@169.58.214.20:/home/admin/temp_check_live.cjs');
  const out = execSync('ssh -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no admin@169.58.214.20 "docker cp /home/admin/temp_check_live.cjs hr-backend-server:/app/temp_check_live.cjs && docker exec hr-backend-server node /app/temp_check_live.cjs && docker exec hr-backend-server rm /app/temp_check_live.cjs"').toString();
  console.log(out);
} finally {
  if (fs.existsSync('temp_check_live.cjs')) fs.unlinkSync('temp_check_live.cjs');
}
