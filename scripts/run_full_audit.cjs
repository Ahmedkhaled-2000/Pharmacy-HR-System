const { execSync } = require('child_process');
const fs = require('fs');

const fullAuditScript = `
const { Client } = require('pg');

async function run() {
  const db = new Client({ connectionString: 'postgresql://postgres:postgres_hr_2026_super_secure@postgres:5432/postgres' });
  await db.connect();

  const res = await db.query("SELECT value_data FROM public.app_settings WHERE key_name = 'pharmacy-tracker-data'");
  const trackerData = res.rows[0]?.value_data || {};
  const employees = trackerData.employees || [];
  const shifts = trackerData.shifts || [];
  const activeShifts = trackerData.activeShifts || {};

  console.log('=== SYSTEM AUDIT SUMMARY ===');
  console.log('Total Employees:', employees.length);
  console.log('Total Shifts in State:', shifts.length);

  // Fetch all biometric raw punches
  const rawPunchesRes = await db.query(\`
    SELECT id, device_serial, device_user_pin, punch_time, employee_id, employee_name, branch_id, action_type, raw_punch_state, process_status, process_notes, created_at
    FROM public.biometric_raw_punches
    ORDER BY punch_time ASC
  \`);
  const allPunches = rawPunchesRes.rows;
  console.log('Total Biometric Raw Punches:', allPunches.length);

  // 1. Group punches by employee
  const punchesByEmp = new Map();
  for (const p of allPunches) {
    // Match to an employee
    const pin = String(p.device_user_pin || '').trim();
    const pEmpId = String(p.employee_id || '').trim();
    const pEmpName = String(p.employee_name || '').trim();

    const emp = employees.find(e => 
      (pEmpId && String(e.id) === pEmpId) ||
      (pin && (String(e.code) === pin || String(e.enrollmentId) === pin || String(e.biometricPin) === pin)) ||
      (pEmpName && e.name && (e.name.includes(pEmpName) || pEmpName.includes(e.name)))
    );

    const empKey = emp ? emp.id : (pEmpId || pin || pEmpName);
    const empDisplay = emp ? { id: emp.id, code: emp.code, name: emp.name, branchId: emp.branchId } : { id: pEmpId, code: pin, name: pEmpName, branchId: p.branch_id };

    if (!punchesByEmp.has(empKey)) {
      punchesByEmp.set(empKey, { employee: empDisplay, punches: [] });
    }
    punchesByEmp.get(empKey).punches.push(p);
  }

  // 2. Identify cases where a punch that was supposed to be an exit punch (check_out) was recorded as check_in
  const affectedEmployees = new Map();

  for (const [empKey, data] of punchesByEmp.entries()) {
    const { employee, punches } = data;
    const incidents = [];

    // Filter relevant punches (check_in, check_out)
    const actionPunches = punches.filter(p => p.action_type === 'check_in' || p.action_type === 'check_out');

    for (let i = 0; i < actionPunches.length - 1; i++) {
      const p1 = actionPunches[i];
      const p2 = actionPunches[i + 1];

      if (p1.action_type === 'check_in' && p2.action_type === 'check_in') {
        const t1 = new Date(p1.punch_time).getTime();
        const t2 = new Date(p2.punch_time).getTime();
        const diffHours = (t2 - t1) / (1000 * 3600);

        // If two check-ins occur between 1.5 hours and 18 hours apart, the second punch is almost certainly an exit punch misrecorded as attendance
        if (diffHours >= 1.5 && diffHours <= 18) {
          incidents.push({
            type: 'CONSECUTIVE_CHECK_INS',
            severity: 'HIGH',
            firstPunch: {
              id: p1.id,
              time: p1.punch_time,
              action: p1.action_type,
              device: p1.device_serial
            },
            secondPunch: {
              id: p2.id,
              time: p2.punch_time,
              action: p2.action_type,
              device: p2.device_serial,
              notes: p2.process_notes
            },
            durationBetweenHours: diffHours.toFixed(2),
            diagnosis: 'بصمة الخروج تم قراءتها وتسجيلها كبصمة حضور ثانية بدلاً من انصراف'
          });
        }
      }
    }

    // Also check shifts for this employee
    const empShifts = shifts.filter(s => 
      String(s.employeeId) === String(employee.id) || 
      (employee.code && (String(s.employeeCode) === String(employee.code) || String(s.employeeId) === String(employee.code)))
    );

    // Look for shifts with abnormal patterns:
    // a) An orphan shift without timeout followed by another shift starting within 2-16 hours
    // b) A shift that started around late night (e.g. 00:00 - 02:00) with short duration or closed by safety valve
    for (let i = 0; i < empShifts.length; i++) {
      const s = empShifts[i];
      
      // Check if shift notes mention manual correction or safety valve
      if (s.notes && (s.notes.includes('تم تصحيح الانصراف') || s.notes.includes('تعديل بصمة يدوي بواسطة الإدارة العليا: التوقيت: من') || s.notes.includes('تسجيل انصراف بلمسة واحدة'))) {
        incidents.push({
          type: 'MANUALLY_REPAIRED_AFTER_CHECKOUT_FAILURE',
          severity: 'MEDIUM',
          shiftId: s.id,
          date: s.date,
          timeIn: s.timeIn,
          timeOut: s.timeOut,
          notes: s.notes,
          diagnosis: 'تم التدخل اليدوي من الإدارة لتصحيح انصراف لم يسجل أو تم تسجيله كحضور خطأ'
        });
      }

      if (s.statusLabel && s.statusLabel.includes('صمام الأمان')) {
        incidents.push({
          type: 'CLOSED_BY_SAFETY_VALVE_MISSING_EXIT',
          severity: 'MEDIUM',
          shiftId: s.id,
          date: s.date,
          timeIn: s.timeIn,
          timeOut: s.timeOut,
          statusLabel: s.statusLabel,
          diagnosis: 'أغلقت الوردية بصمام الأمان لعدم تسجيل بصمة الخروج (أو تسجيلها كحضور جديد في اليوم التالي)'
        });
      }
    }

    if (incidents.length > 0) {
      affectedEmployees.set(empKey, {
        employee,
        totalIncidents: incidents.length,
        incidents
      });
    }
  }

  console.log('\\n=== AFFECTED EMPLOYEES AUDIT RESULTS ===');
  console.log('Total Affected Employees Count:', affectedEmployees.size);

  const results = [];
  for (const [empKey, data] of affectedEmployees.entries()) {
    results.push({
      employeeId: data.employee.id,
      code: data.employee.code,
      name: data.employee.name,
      branchId: data.employee.branchId,
      incidentCount: data.totalIncidents,
      consecutiveCheckInsCount: data.incidents.filter(i => i.type === 'CONSECUTIVE_CHECK_INS').length,
      safetyValveCount: data.incidents.filter(i => i.type === 'CLOSED_BY_SAFETY_VALVE_MISSING_EXIT').length,
      manualRepairCount: data.incidents.filter(i => i.type === 'MANUALLY_REPAIRED_AFTER_CHECKOUT_FAILURE').length,
      sampleIncidents: data.incidents.slice(0, 5)
    });
  }

  // Sort by consecutive check-ins descending
  results.sort((a, b) => b.consecutiveCheckInsCount - a.consecutiveCheckInsCount);
  console.log(JSON.stringify(results, null, 2));

  await db.end();
}

run().catch(console.error);
`;

fs.writeFileSync('temp_full_audit.cjs', fullAuditScript);

try {
  execSync('scp -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no temp_full_audit.cjs admin@169.58.214.20:/home/admin/temp_full_audit.cjs');
  const out = execSync('ssh -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no admin@169.58.214.20 "docker cp /home/admin/temp_full_audit.cjs hr-backend-server:/app/temp_full_audit.cjs && docker exec hr-backend-server node /app/temp_full_audit.cjs && docker exec hr-backend-server rm /app/temp_full_audit.cjs"').toString();
  console.log(out);
} finally {
  if (fs.existsSync('temp_full_audit.cjs')) fs.unlinkSync('temp_full_audit.cjs');
}

