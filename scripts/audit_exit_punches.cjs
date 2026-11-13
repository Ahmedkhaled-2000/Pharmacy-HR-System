const { execSync } = require('child_process');
const fs = require('fs');

const auditRunner = `
const { Client } = require('pg');

async function run() {
  const db = new Client({ connectionString: 'postgresql://postgres:postgres_hr_2026_super_secure@postgres:5432/postgres' });
  await db.connect();

  console.log('=== 1. FETCHING APP SETTINGS & EMPLOYEES ===');
  const res = await db.query("SELECT value_data FROM public.app_settings WHERE key_name = 'pharmacy-tracker-data'");
  const trackerData = res.rows[0]?.value_data || {};
  const employees = trackerData.employees || [];
  const shifts = trackerData.shifts || [];
  const activeShifts = trackerData.activeShifts || {};

  console.log('Total registered employees:', employees.length);
  console.log('Total shifts in system:', shifts.length);
  console.log('Active shifts keys:', Object.keys(activeShifts));

  // Map employee IDs and codes
  const empMap = new Map();
  employees.forEach(e => {
    empMap.set(String(e.id), e);
    if (e.code) empMap.set(String(e.code), e);
  });

  console.log('\\n=== 2. ANALYZING BIOMETRIC RAW PUNCHES ===');
  // Get all raw punches ordered by employee and punch_time
  const rawPunchesRes = await db.query(\`
    SELECT id, device_serial, device_user_pin, punch_time, employee_id, employee_name, branch_id, action_type, raw_punch_state, process_status, process_notes, created_at
    FROM public.biometric_raw_punches
    WHERE action_type IN ('check_in', 'check_out', 'CONFIRMED')
    ORDER BY COALESCE(employee_id, employee_name, device_user_pin), punch_time ASC
  \`);
  console.log('Total processed punches analyzed:', rawPunchesRes.rows.length);

  // Group punches by employee
  const punchesByEmp = new Map();
  for (const p of rawPunchesRes.rows) {
    const key = p.employee_id || p.employee_name || p.device_user_pin;
    if (!punchesByEmp.has(key)) {
      punchesByEmp.set(key, []);
    }
    punchesByEmp.get(key).push(p);
  }

  const suspiciousRawCases = [];

  for (const [key, punches] of punchesByEmp.entries()) {
    for (let i = 0; i < punches.length - 1; i++) {
      const curr = punches[i];
      const next = punches[i + 1];

      // If we see two consecutive check_in's
      if (curr.action_type === 'check_in' && next.action_type === 'check_in') {
        const t1 = new Date(curr.punch_time).getTime();
        const t2 = new Date(next.punch_time).getTime();
        const diffHours = (t2 - t1) / (1000 * 60 * 60);

        // If the second check_in happened between 2 hours and 18 hours after the first check_in,
        // it is VERY likely that the second punch was actually an exit (check_out) punch that was misclassified as check_in!
        if (diffHours >= 2 && diffHours <= 18) {
          suspiciousRawCases.push({
            employeeKey: key,
            employeeName: curr.employee_name || next.employee_name,
            employeeId: curr.employee_id || next.employee_id,
            firstPunch: {
              id: curr.id,
              time: curr.punch_time,
              action: curr.action_type,
              notes: curr.process_notes
            },
            secondPunch: {
              id: next.id,
              time: next.punch_time,
              action: next.action_type,
              notes: next.process_notes
            },
            diffHours: diffHours.toFixed(2),
            issue: 'Two consecutive check-ins between 2 and 18 hours apart (Second punch likely an exit punch recorded as attendance!)'
          });
        }
      }
    }
  }

  console.log('\\n=== 3. SUSPICIOUS CONSECUTIVE CHECK-IN PUNCHES IN RAW DATA ===');
  console.log('Count of suspicious consecutive check-ins:', suspiciousRawCases.length);
  console.log(JSON.stringify(suspiciousRawCases, null, 2));

  console.log('\\n=== 4. ANALYZING SHIFTS FOR ABNORMAL CHECK-IN / MISSING CHECK-OUT PATTERNS ===');
  // Group shifts by employee
  const shiftsByEmp = new Map();
  for (const s of shifts) {
    const key = String(s.employeeId || s.employeeCode || s.employeeName);
    if (!shiftsByEmp.has(key)) {
      shiftsByEmp.set(key, []);
    }
    shiftsByEmp.get(key).push(s);
  }

  const suspiciousShiftCases = [];

  for (const [empKey, empShifts] of shiftsByEmp.entries()) {
    // Sort shifts by date and timeIn
    empShifts.sort((a, b) => (a.date + ' ' + (a.timeIn || '00:00')).localeCompare(b.date + ' ' + (b.timeIn || '00:00')));

    for (let i = 0; i < empShifts.length; i++) {
      const s = empShifts[i];

      // Case A: Shift has no timeOut, but there's a subsequent shift starting within 2-16 hours
      if (!s.timeOut || s.timeOut === '—' || s.isLiveActive) {
        if (i < empShifts.length - 1) {
          const nextS = empShifts[i + 1];
          const d1 = new Date(s.date + 'T' + (s.timeIn || '00:00') + ':00').getTime();
          const d2 = new Date(nextS.date + 'T' + (nextS.timeIn || '00:00') + ':00').getTime();
          const diffH = (d2 - d1) / (1000 * 60 * 60);
          if (diffH >= 2 && diffH <= 18) {
            suspiciousShiftCases.push({
              type: 'ORPHAN_SHIFT_FOLLOWED_BY_NEXT_SHIFT',
              employee: s.employeeName,
              employeeId: s.employeeId,
              shift1: { id: s.id, date: s.date, timeIn: s.timeIn, timeOut: s.timeOut, status: s.status },
              shift2: { id: nextS.id, date: nextS.date, timeIn: nextS.timeIn, timeOut: nextS.timeOut, status: nextS.status },
              diffHours: diffH.toFixed(2),
              reason: 'Shift 1 has no timeOut; Shift 2 starts ' + diffH.toFixed(2) + 'h later (Shift 2 timeIn might be Shift 1 checkout!)'
            });
          }
        }
      }

      // Case B: Shifts closed by 24h safety valve
      if ((s.statusLabel && s.statusLabel.includes('صمام الأمان')) || (s.notes && s.notes.includes('صمام الأمان'))) {
        suspiciousShiftCases.push({
          type: 'CLOSED_BY_SAFETY_VALVE_24H',
          employee: s.employeeName,
          employeeId: s.employeeId,
          shift: { id: s.id, date: s.date, timeIn: s.timeIn, timeOut: s.timeOut, notes: s.notes, statusLabel: s.statusLabel },
          reason: 'Shift was closed automatically by 24h safety valve because exit punch was never registered or was registered as a new check_in'
        });
      }

      // Case C: Same employee having 2 shifts on same date where shift 2 has timeIn matching normal departure
      if (i < empShifts.length - 1) {
        const nextS = empShifts[i + 1];
        if (s.date === nextS.date) {
          suspiciousShiftCases.push({
            type: 'SAME_DAY_MULTIPLE_SHIFTS',
            employee: s.employeeName,
            employeeId: s.employeeId,
            date: s.date,
            shift1: { id: s.id, timeIn: s.timeIn, timeOut: s.timeOut, hours: s.hours },
            shift2: { id: nextS.id, timeIn: nextS.timeIn, timeOut: nextS.timeOut, hours: nextS.hours }
          });
        }
      }
    }
  }

  console.log('Count of suspicious shift cases:', suspiciousShiftCases.length);
  console.log(JSON.stringify(suspiciousShiftCases, null, 2));

  console.log('\\n=== 5. CHECKING CURRENT ACTIVE SHIFTS IN MEMORY/STATE ===');
  console.log(JSON.stringify(activeShifts, null, 2));

  await db.end();
}

run().catch(console.error);
`;

fs.writeFileSync('temp_audit_runner.cjs', auditRunner);

try {
  execSync('scp -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no temp_audit_runner.cjs admin@169.58.214.20:/home/admin/temp_audit_runner.cjs');
  const out = execSync('ssh -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no admin@169.58.214.20 "docker cp /home/admin/temp_audit_runner.cjs hr-backend-server:/app/temp_audit_runner.cjs && docker exec hr-backend-server node /app/temp_audit_runner.cjs && docker exec hr-backend-server rm /app/temp_audit_runner.cjs"').toString();
  console.log(out);
} finally {
  if (fs.existsSync('temp_audit_runner.cjs')) fs.unlinkSync('temp_audit_runner.cjs');
}

