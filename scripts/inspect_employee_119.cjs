const { execSync } = require('child_process');
const fs = require('fs');

const nodeScript = `
const { Client } = require('pg');
(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres:postgres_hr_2026_super_secure@postgres:5432/postgres' });
  await db.connect();
  
  console.log('=== 1. EMPLOYEE 119 DETAILS ===');
  const res = await db.query("SELECT value_data FROM public.app_settings WHERE key_name = 'pharmacy-tracker-data'");
  const data = res.rows[0].value_data;
  const emp = (data.employees || []).find(e => String(e.code) === '119' || (e.name && e.name.includes('ندى')));
  console.log('Employee:', emp ? { id: emp.id, code: emp.code, name: emp.name, branchId: emp.branchId } : 'NOT FOUND');

  const empId = emp?.id || '119';

  console.log('=== 2. SHIFTS FOR 119 (RECENT 5) ===');
  const shifts = (data.shifts || []).filter(s => String(s.employeeId) === empId || String(s.employeeCode) === '119');
  shifts.sort((a,b) => (b.date || '').localeCompare(a.date || ''));
  console.log(JSON.stringify(shifts.slice(0, 5), null, 2));

  console.log('=== 3. ACTIVE SHIFTS FOR 119 ===');
  console.log('By empId (' + empId + '):', data.activeShifts?.[empId]);
  console.log('By code (119):', data.activeShifts?.['119']);

  console.log('=== 4. PUNCHES FOR 119 ===');
  const punches = (data.punches || []).filter(p => (String(p.employeeId) === empId || String(p.employeeCode) === '119') && p.date === '2026-11-09');
  console.log(JSON.stringify(punches, null, 2));

  console.log('=== 5. RAW BIOMETRIC PUNCHES FOR 119 ON 2026-11-09 ===');
  const rawPunches = await db.query("SELECT id, punch_time, raw_punch_state, action_type, device_serial, process_status, raw_payload, created_at FROM public.biometric_raw_punches WHERE (employee_id = $1 OR employee_name LIKE '%ندى%') AND punch_time >= '2026-11-09 00:00:00' ORDER BY punch_time ASC", [empId]);
  console.log(JSON.stringify(rawPunches.rows, null, 2));

  console.log('=== 6. SYNC LOGS NEAR 20:20 ON 2026-11-09 ===');
  const syncLogs = await db.query("SELECT id, action_type, entity_key, version, client_ip, created_at FROM public.sync_logs WHERE created_at >= '2026-11-09 18:15:00+00' AND created_at <= '2026-11-09 18:30:00+00' ORDER BY created_at ASC");
  console.log(JSON.stringify(syncLogs.rows, null, 2));

  await db.end();
})().catch(console.error);
`;

fs.writeFileSync('temp_inspect_119.js', nodeScript);
execSync('scp -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no temp_inspect_119.js admin@169.58.214.20:/home/admin/temp_inspect_119.js');
const output = execSync('ssh -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no admin@169.58.214.20 "docker exec -i hr-backend-server node < /home/admin/temp_inspect_119.js"').toString();
console.log(output);
fs.unlinkSync('temp_inspect_119.js');

