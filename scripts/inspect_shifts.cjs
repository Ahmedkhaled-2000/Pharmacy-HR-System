const { execSync } = require('child_process');
const fs = require('fs');

const nodeScript = `
const { Client } = require('pg');

(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres:postgres_hr_2026_super_secure@postgres:5432/postgres' });
  await db.connect();

  console.log('=== ATTENDANCE FOR BRANCH 1789241974051 (سعيد بكري) ON 2026-11-08 and 2026-11-09 ===');
  const res = await db.query("SELECT value_data FROM public.app_settings WHERE key_name = 'pharmacy-tracker-data'");
  const current = res.rows[0].value_data;
  const shifts = current.shifts || [];

  const branchShifts = shifts.filter(s => 
    (s.branchId === 'branch_1789241974051' || String(s.branchName).includes('سعيد') || String(s.branchName).includes('السويس')) &&
    (s.date === '2026-11-08' || s.date === '2026-11-09')
  );

  console.log('Shifts found for branch:', branchShifts.length);
  for (const s of branchShifts) {
    console.log(\`[\${s.date}] Emp: \${s.employeeCode} - \${s.employeeName} | Time: \${s.timeIn} - \${s.timeOut || 'ACTIVE'} | Hours: \${s.hours}\`);
  }

  console.log('=== ATTENDANCE FOR MOHAMED EL-HADARY ===');
  const hadaryShifts = shifts.filter(s => 
    (String(s.employeeName).includes('الحضري') || String(s.employeeCode) === '101' || String(s.employeeName).includes('حضري')) &&
    (s.date === '2026-11-08' || s.date === '2026-11-09')
  );
  for (const s of hadaryShifts) {
    console.log(\`[\${s.date}] Emp: \${s.employeeCode} - \${s.employeeName} | Branch: \${s.branchName} | Time: \${s.timeIn} - \${s.timeOut || 'ACTIVE'}\`);
  }

  console.log('=== CHECK WHATSAPP MESSAGES LOGS (IF ANY) ===');
  const waTables = await db.query(
    "SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND (table_name ILIKE '%wa%' OR table_name ILIKE '%whats%')"
  );
  console.log('WhatsApp tables:', waTables.rows.map(r => r.table_name));

  await db.end();
})().catch(console.error);
`;

fs.writeFileSync('temp_inspect_shifts.js', nodeScript);
try {
  execSync('scp -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no temp_inspect_shifts.js admin@169.58.214.20:/home/admin/temp_inspect_shifts.js');
  const output = execSync('ssh -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no admin@169.58.214.20 "docker exec -i hr-backend-server node < /home/admin/temp_inspect_shifts.js"').toString();
  console.log(output);
} finally {
  if (fs.existsSync('temp_inspect_shifts.js')) fs.unlinkSync('temp_inspect_shifts.js');
}
