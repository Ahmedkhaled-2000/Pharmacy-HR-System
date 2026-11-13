const { execSync } = require('child_process');
const fs = require('fs');

const script = `
const { Client } = require('pg');
(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres:postgres_hr_2026_super_secure@postgres:5432/postgres' });
  await db.connect();

  console.log('--- ALL BIOMETRIC RAW PUNCHES ON NOV 12 FROM 15:00 to NOV 13 02:00 ---');
  const res = await db.query(\`
    SELECT id, device_serial, device_user_pin, punch_time, employee_name, action_type, process_status, process_notes, created_at
    FROM public.biometric_raw_punches
    WHERE punch_time >= '2026-11-12 15:00:00' AND punch_time <= '2026-11-13 02:00:00'
    ORDER BY punch_time ASC
  \`);
  console.table(res.rows);

  await db.end();
})();
`;

fs.writeFileSync('temp_check_all_punches_evening.cjs', script);

try {
  execSync('scp -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no temp_check_all_punches_evening.cjs admin@169.58.214.20:/home/admin/temp_check_all_punches_evening.cjs');
  const out = execSync('ssh -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no admin@169.58.214.20 "docker cp /home/admin/temp_check_all_punches_evening.cjs hr-backend-server:/app/temp_check_all_punches_evening.cjs && docker exec hr-backend-server node /app/temp_check_all_punches_evening.cjs && docker exec hr-backend-server rm /app/temp_check_all_punches_evening.cjs"').toString();
  console.log(out);
} finally {
  if (fs.existsSync('temp_check_all_punches_evening.cjs')) fs.unlinkSync('temp_check_all_punches_evening.cjs');
}

