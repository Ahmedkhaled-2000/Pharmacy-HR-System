const { execSync } = require('child_process');
const fs = require('fs');

const summaryScript = `
const { Client } = require('pg');

async function run() {
  const db = new Client({ connectionString: 'postgresql://postgres:postgres_hr_2026_super_secure@postgres:5432/postgres' });
  await db.connect();

  const res = await db.query("SELECT value_data FROM public.app_settings WHERE key_name = 'pharmacy-tracker-data'");
  const trackerData = res.rows[0]?.value_data || {};
  const employees = trackerData.employees || [];
  const branches = trackerData.branches || [];

  const branchNameMap = new Map();
  branches.forEach(b => branchNameMap.set(String(b.id), b.name));

  // Get raw punches ordered
  const rawRes = await db.query(\`
    SELECT id, device_serial, device_user_pin, punch_time, employee_id, employee_name, branch_id, action_type, raw_punch_state, process_status, process_notes, created_at
    FROM public.biometric_raw_punches
    WHERE action_type IN ('check_in', 'check_out')
    ORDER BY punch_time ASC
  \`);
  
  const empPunches = new Map();
  for (const p of rawRes.rows) {
    const pin = String(p.device_user_pin || '').trim();
    const pEmpId = String(p.employee_id || '').trim();
    const pEmpName = String(p.employee_name || '').trim();

    const emp = employees.find(e => 
      (pEmpId && String(e.id) === pEmpId) ||
      (pin && (String(e.code) === pin || String(e.enrollmentId) === pin || String(e.biometricPin) === pin)) ||
      (pEmpName && e.name && (e.name.includes(pEmpName) || pEmpName.includes(e.name)))
    );

    const empId = emp ? emp.id : (pEmpId || pin || pEmpName);
    if (!empPunches.has(empId)) {
      empPunches.set(empId, { emp: emp || { id: pEmpId, code: pin, name: pEmpName, branchId: p.branch_id }, punches: [] });
    }
    empPunches.get(empId).punches.push(p);
  }

  const directMisclassified = [];

  for (const [empId, data] of empPunches.entries()) {
    const { emp, punches } = data;
    const directIncidents = [];

    for (let i = 0; i < punches.length - 1; i++) {
      const p1 = punches[i];
      const p2 = punches[i + 1];

      if (p1.action_type === 'check_in' && p2.action_type === 'check_in') {
        const t1 = new Date(p1.punch_time).getTime();
        const t2 = new Date(p2.punch_time).getTime();
        const diffH = (t2 - t1) / (1000 * 3600);

        if (diffH >= 2 && diffH <= 18) {
          directIncidents.push({
            p1Id: p1.id,
            p1Time: p1.punch_time,
            p2Id: p2.id,
            p2Time: p2.punch_time,
            diffHours: diffH.toFixed(2),
            device: p2.device_serial,
            branch: branchNameMap.get(p2.branch_id) || p2.branch_id
          });
        }
      }
    }

    if (directIncidents.length > 0) {
      directMisclassified.push({
        code: emp.code,
        name: emp.name,
        branch: branchNameMap.get(emp.branchId) || emp.branchId || 'غير محدد',
        count: directIncidents.length,
        incidents: directIncidents
      });
    }
  }

  directMisclassified.sort((a, b) => b.count - a.count);

  console.log('=== DIRECT MISCLASSIFIED PUNCHES (PUNCH OUT REGISTERED AS CHECK_IN) ===');
  console.log('Total Employees with Direct Misclassified Exit Punches:', directMisclassified.length);
  console.log(JSON.stringify(directMisclassified, null, 2));

  await db.end();
}

run().catch(console.error);
`;

fs.writeFileSync('temp_summary.cjs', summaryScript);

try {
  execSync('scp -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no temp_summary.cjs admin@169.58.214.20:/home/admin/temp_summary.cjs');
  const out = execSync('ssh -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no admin@169.58.214.20 "docker cp /home/admin/temp_summary.cjs hr-backend-server:/app/temp_summary.cjs && docker exec hr-backend-server node /app/temp_summary.cjs && docker exec hr-backend-server rm /app/temp_summary.cjs"').toString();
  console.log(out);
} finally {
  if (fs.existsSync('temp_summary.cjs')) fs.unlinkSync('temp_summary.cjs');
}

