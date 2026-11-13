const { execSync } = require('child_process');
const fs = require('fs');

const nodeScript = `
const { Client } = require('pg');
(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres:postgres_hr_2026_super_secure@postgres:5432/postgres' });
  await db.connect();
  
  const res = await db.query("SELECT value_data FROM public.app_settings WHERE key_name = 'pharmacy-tracker-data'");
  if (res.rows.length === 0) {
    console.log('No app_settings found');
    await db.end();
    return;
  }
  const data = res.rows[0].value_data;
  
  console.log('=== EMPLOYEES: 103 ===');
  const emp = (data.employees || []).find(e => String(e.code) === '103' || String(e.id) === '103' || (e.name && e.name.includes('روان')));
  console.log(JSON.stringify(emp, null, 2));

  console.log('=== ATTENDANCE FOR 103 / 2026-11-09 ===');
  const attKeys = Object.keys(data.attendance || {}).filter(k => k.includes('103') || k.includes('2026-11-09') || (emp && k.includes(emp.id)));
  for (const k of attKeys) {
    if (k.includes('2026-11-09') || k.includes('2026-11-08')) {
      console.log(k, JSON.stringify(data.attendance[k], null, 2));
    }
  }

  console.log('=== PUNCHES FOR 103 ON 2026-11-09 ===');
  const punches = (data.punches || []).filter(p => (String(p.employeeCode) === '103' || (emp && String(p.employeeId) === String(emp.id))) && (p.date === '2026-11-09' || p.date === '2026-11-08'));
  console.log(JSON.stringify(punches, null, 2));

  console.log('=== SHIFTS FOR 103 ON 2026-11-09 ===');
  const shifts = (data.shifts || []).filter(s => (String(s.employeeCode) === '103' || (emp && String(s.employeeId) === String(emp.id))) && (s.date === '2026-11-09' || s.actualPunchDate === '2026-11-09'));
  console.log(JSON.stringify(shifts, null, 2));

  console.log('=== ACTIVE SHIFTS FOR 103 ===');
  const activeShifts = data.activeShifts || {};
  for (const [k, v] of Object.entries(activeShifts)) {
    if (k.includes('103') || (emp && k === emp.id)) {
      console.log(k, JSON.stringify(v, null, 2));
    }
  }

  await db.end();
})().catch(console.error);
`;

fs.writeFileSync('temp_inspect_103.js', nodeScript);
execSync('scp -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no temp_inspect_103.js admin@169.58.214.20:/home/admin/temp_inspect_103.js');
const output = execSync('ssh -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no admin@169.58.214.20 "docker exec -i hr-backend-server node < /home/admin/temp_inspect_103.js"').toString();
console.log(output);
fs.unlinkSync('temp_inspect_103.js');
