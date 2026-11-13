const { execSync } = require('child_process');
const fs = require('fs');

const script = `
const { Client } = require('pg');
(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres:postgres_hr_2026_super_secure@postgres:5432/postgres' });
  await db.connect();

  const res = await db.query("SELECT value_data FROM public.app_settings WHERE key_name = 'pharmacy-tracker-data'");
  const trackerData = res.rows[0]?.value_data || {};
  const rosters = trackerData.rosters || {};
  const employees = trackerData.employees || [];

  console.log('--- SCHEDULES FOR ALL EMPLOYEES ON 2026-11-12 & 2026-11-13 ---');
  for (const emp of employees) {
    const r12 = rosters[\`\${emp.id}_2026-11-12\`] || rosters[\`\${emp.code}_2026-11-12\`];
    const r13 = rosters[\`\${emp.id}_2026-11-13\`] || rosters[\`\${emp.code}_2026-11-13\`];
    if (r12 || r13 || ['108', '1152', '1148', '104', '1150', '1157', '1153', '102'].includes(emp.code)) {
      console.log({
        code: emp.code,
        name: emp.name,
        branchId: emp.branchId,
        r12: r12 ? { shift: r12.shiftType, start: r12.start, end: r12.end, isOff: r12.isOff } : 'none',
        r13: r13 ? { shift: r13.shiftType, start: r13.start, end: r13.end, isOff: r13.isOff } : 'none'
      });
    }
  }

  await db.end();
})();
`;

fs.writeFileSync('temp_check_schedules.cjs', script);

try {
  execSync('scp -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no temp_check_schedules.cjs admin@169.58.214.20:/home/admin/temp_check_schedules.cjs');
  const out = execSync('ssh -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no admin@169.58.214.20 "docker cp /home/admin/temp_check_schedules.cjs hr-backend-server:/app/temp_check_schedules.cjs && docker exec hr-backend-server node /app/temp_check_schedules.cjs && docker exec hr-backend-server rm /app/temp_check_schedules.cjs"').toString();
  console.log(out);
} finally {
  if (fs.existsSync('temp_check_schedules.cjs')) fs.unlinkSync('temp_check_schedules.cjs');
}

