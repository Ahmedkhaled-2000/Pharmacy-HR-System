const { execSync } = require('child_process');
const fs = require('fs');

const script = `
const { Client } = require('pg');
(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres:postgres_hr_2026_super_secure@postgres:5432/postgres' });
  await db.connect();

  console.log('--- SEARCHING TAHA (108 / emp_1789231533592) in app_settings_backups around Nov 12-13 ---');
  const backups = await db.query(\`
    SELECT id, key_name, version, created_at 
    FROM public.app_settings_backups 
    WHERE key_name = 'pharmacy-tracker-data' AND created_at >= '2026-11-12 16:00:00'
    ORDER BY created_at ASC
  \`);
  console.log('Backups count:', backups.rows.length);

  for (const b of backups.rows) {
    const bDataRes = await db.query("SELECT value_data FROM public.app_settings_backups WHERE id = $1", [b.id]);
    const bShifts = bDataRes.rows[0]?.value_data?.shifts || [];
    const tahaS = bShifts.filter(s => String(s.employeeId) === 'emp_1789231533592' && (s.date === '2026-11-12' || s.date === '2026-11-13'));
    const tahaActive = bDataRes.rows[0]?.value_data?.activeShifts?.['emp_1789231533592'] || bDataRes.rows[0]?.value_data?.activeShifts?.['108'];
    console.log(\`Backup id=\${b.id} time=\${b.created_at}: tahaShifts=\${tahaS.length}, active=\${JSON.stringify(tahaActive || null)}\`);
    if (tahaS.length > 0) {
      console.log('  Shifts:', tahaS.map(s => ({ id: s.id, date: s.date, in: s.timeIn, out: s.timeOut, status: s.status })));
    }
  }

  await db.end();
})();
`;

fs.writeFileSync('temp_check_backups_taha.cjs', script);

try {
  execSync('scp -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no temp_check_backups_taha.cjs admin@169.58.214.20:/home/admin/temp_check_backups_taha.cjs');
  const out = execSync('ssh -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no admin@169.58.214.20 "docker cp /home/admin/temp_check_backups_taha.cjs hr-backend-server:/app/temp_check_backups_taha.cjs && docker exec hr-backend-server node /app/temp_check_backups_taha.cjs && docker exec hr-backend-server rm /app/temp_check_backups_taha.cjs"').toString();
  console.log(out);
} finally {
  if (fs.existsSync('temp_check_backups_taha.cjs')) fs.unlinkSync('temp_check_backups_taha.cjs');
}

