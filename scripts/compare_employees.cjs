const { execSync } = require('child_process');
const fs = require('fs');

const script = `
const { Client } = require('pg');
(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres:postgres_hr_2026_super_secure@postgres:5432/postgres' });
  await db.connect();

  const res = await db.query("SELECT value_data FROM public.app_settings WHERE key_name = 'pharmacy-tracker-data'");
  const trackerData = res.rows[0]?.value_data || {};
  const employees = trackerData.employees || [];
  const shifts = trackerData.shifts || [];

  const codes = ['108', '1152', '1148', '1150', '1153', '1157', '104', '102'];
  console.log('--- EMPLOYEE OBJECTS ---');
  for (const c of codes) {
    const emp = employees.find(e => String(e.code) === c);
    console.log(c, emp?.name, {
      id: emp?.id,
      code: emp?.code,
      branchId: emp?.branchId,
      branches: emp?.branches,
      workHours: emp?.workHours,
      workHoursPerDay: emp?.workHoursPerDay,
      isFloating: emp?.isFloating,
      enrollmentId: emp?.enrollmentId,
      biometricPin: emp?.biometricPin
    });
  }

  console.log('\\n--- SHIFTS CREATED ON NOV 12 FOR EACH ---');
  for (const c of codes) {
    const emp = employees.find(e => String(e.code) === c);
    const empShifts = shifts.filter(s => (s.employeeId === emp?.id || s.employeeCode === c) && (s.date === '2026-11-12' || s.actualPunchDate === '2026-11-12'));
    console.log(c, emp?.name, empShifts.map(s => ({ id: s.id, date: s.date, actualPunchDate: s.actualPunchDate, timeIn: s.timeIn, timeOut: s.timeOut, status: s.status })));
  }

  await db.end();
})();
`;

fs.writeFileSync('temp_compare_emps.cjs', script);

try {
  execSync('scp -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no temp_compare_emps.cjs admin@169.58.214.20:/home/admin/temp_compare_emps.cjs');
  const out = execSync('ssh -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no admin@169.58.214.20 "docker cp /home/admin/temp_compare_emps.cjs hr-backend-server:/app/temp_compare_emps.cjs && docker exec hr-backend-server node /app/temp_compare_emps.cjs && docker exec hr-backend-server rm /app/temp_compare_emps.cjs"').toString();
  console.log(out);
} finally {
  if (fs.existsSync('temp_compare_emps.cjs')) fs.unlinkSync('temp_compare_emps.cjs');
}

