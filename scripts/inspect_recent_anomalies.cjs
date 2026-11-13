const { execSync } = require('child_process');
const fs = require('fs');

const inspector = `
const { Client } = require('pg');

async function run() {
  const db = new Client({ connectionString: 'postgresql://postgres:postgres_hr_2026_super_secure@postgres:5432/postgres' });
  await db.connect();

  console.log('=== RAW PUNCHES FOR TAHA (108), ASMAA (1148), NEAMA (1152) ON NOV 12 & 13 ===');
  const res = await db.query(\`
    SELECT id, device_serial, device_user_pin, punch_time, employee_id, employee_name, branch_id, action_type, raw_punch_state, process_status, process_notes, created_at
    FROM public.biometric_raw_punches
    WHERE device_user_pin IN ('108', '1148', '1152', '104', '1150', '1157', '1153', '102')
      AND punch_time >= '2026-11-12 00:00:00'
    ORDER BY punch_time ASC
  \`);
  console.table(res.rows);

  console.log('\\n=== SHIFTS FOR TAHA, ASMAA, NEAMA IN APP_SETTINGS ===');
  const appSettingsRes = await db.query("SELECT value_data FROM public.app_settings WHERE key_name = 'pharmacy-tracker-data'");
  const trackerData = appSettingsRes.rows[0]?.value_data || {};
  const shifts = trackerData.shifts || [];

  const targetEmps = ['طه', 'اسماء', 'نعمه', 'ادهم', 'عمر ياسر', 'محمد عادل', 'ياسين', 'صبري'];
  const relevantShifts = shifts.filter(s => 
    targetEmps.some(name => (s.employeeName || '').includes(name)) &&
    (s.date >= '2026-11-11' || s.actualPunchDate >= '2026-11-11')
  );
  
  console.log('Relevant shifts count:', relevantShifts.length);
  for (const s of relevantShifts) {
    console.log({
      id: s.id,
      emp: s.employeeName,
      date: s.date,
      actualPunchDate: s.actualPunchDate,
      timeIn: s.timeIn,
      timeOut: s.timeOut,
      timeOutDate: s.timeOutDate,
      hours: s.hours,
      status: s.status,
      statusLabel: s.statusLabel,
      isLiveActive: s.isLiveActive,
      notes: s.notes
    });
  }

  await db.end();
}

run().catch(console.error);
`;

fs.writeFileSync('temp_inspect_recent.cjs', inspector);

try {
  execSync('scp -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no temp_inspect_recent.cjs admin@169.58.214.20:/home/admin/temp_inspect_recent.cjs');
  const out = execSync('ssh -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no admin@169.58.214.20 "docker cp /home/admin/temp_inspect_recent.cjs hr-backend-server:/app/temp_inspect_recent.cjs && docker exec hr-backend-server node /app/temp_inspect_recent.cjs && docker exec hr-backend-server rm /app/temp_inspect_recent.cjs"').toString();
  console.log(out);
} finally {
  if (fs.existsSync('temp_inspect_recent.cjs')) fs.unlinkSync('temp_inspect_recent.cjs');
}

