const { execSync } = require('child_process');
const fs = require('fs');

const script = `
const { Client } = require('pg');
(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres:postgres_hr_2026_super_secure@postgres:5432/postgres' });
  await db.connect();

  console.log('--- ALL TABLES CONTAINING PUNCHES OR SHIFTS ---');
  // Check if there are other tables like shifts, attendance, etc.
  const rawQ = await db.query(\`
    SELECT * FROM public.biometric_raw_punches 
    WHERE employee_name LIKE '%طه%' AND punch_time >= '2026-11-12 00:00:00'
    ORDER BY id ASC
  \`);
  console.log('Taha raw punches since Nov 12:');
  console.table(rawQ.rows);

  const trackerRes = await db.query("SELECT value_data FROM public.app_settings WHERE key_name = 'pharmacy-tracker-data'");
  const trackerData = trackerRes.rows[0]?.value_data || {};
  
  // Find all shifts matching Taha anywhere
  const allTaha = (trackerData.shifts || []).filter(s => 
    String(s.employeeId) === 'emp_1789231533592' || 
    String(s.employeeCode) === '108' || 
    (s.employeeName || '').includes('طه')
  );
  console.log('All Taha shifts count in trackerData.shifts:', allTaha.length);
  console.log(allTaha.slice(0, 10).map(s => ({ id: s.id, date: s.date, actualPunchDate: s.actualPunchDate, in: s.timeIn, out: s.timeOut, status: s.status })));

  await db.end();
})();
`;

fs.writeFileSync('temp_deep_taha.cjs', script);

try {
  execSync('scp -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no temp_deep_taha.cjs admin@169.58.214.20:/home/admin/temp_deep_taha.cjs');
  const out = execSync('ssh -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no admin@169.58.214.20 "docker cp /home/admin/temp_deep_taha.cjs hr-backend-server:/app/temp_deep_taha.cjs && docker exec hr-backend-server node /app/temp_deep_taha.cjs && docker exec hr-backend-server rm /app/temp_deep_taha.cjs"').toString();
  console.log(out);
} finally {
  if (fs.existsSync('temp_deep_taha.cjs')) fs.unlinkSync('temp_deep_taha.cjs');
}

