const { execSync } = require('child_process');
const fs = require('fs');

const nodeScript = `
const { Client } = require('pg');
const Redis = require('ioredis');

(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres:postgres_hr_2026_super_secure@postgres:5432/postgres' });
  await db.connect();
  const redis = new Redis({ host: 'redis', port: 6379 });

  console.log('=== 1. FETCHING CURRENT APP SETTINGS ===');
  const res = await db.query("SELECT value_data, version FROM public.app_settings WHERE key_name = 'pharmacy-tracker-data'");
  const current = res.rows[0].value_data;
  const currentVersion = res.rows[0].version || 1;

  const empId = 'emp_1789243330471';
  const empCode = '119';

  console.log('=== 2. REMOVING 119 FROM ACTIVE SHIFTS ===');
  const activeShifts = current.activeShifts || {};
  delete activeShifts[empId];
  delete activeShifts[empCode];
  delete activeShifts['119'];

  console.log('=== 3. CREATING / UPDATING COMPLETED SHIFT FOR 2026-11-09 ===');
  let shifts = current.shifts || [];
  
  // Remove any existing shift for 119 on 2026-11-09 to prevent duplicates
  shifts = shifts.filter(s => !(
    (String(s.employeeId) === empId || String(s.employeeCode) === empCode) &&
    s.date === '2026-11-09'
  ));

  const completedShift = {
    id: 'shift_emp_1789243330471_1794215707484',
    employeeId: empId,
    employeeCode: empCode,
    employeeName: 'ندى اشرف محمود احمد',
    branchId: 'branch_1789240173448',
    branchName: 'عماد القيم - المخزن',
    date: '2026-11-09',
    actualPunchDate: '2026-11-09',
    timeIn: '11:15',
    timeOut: '20:20',
    hours: 9.08,
    actualWorkedHours: 9.08,
    regularHours: 9.08,
    scheduledHours: 11,
    scheduledStart: '11:00',
    scheduledEnd: '22:00',
    breakHours: 0,
    overtimeHours: 0,
    overtimeStatus: 'none',
    deviationType: 'none',
    deviationStatus: 'none',
    isScheduleDeviation: false,
    earlyArrivalMinutes: 0,
    earlyDepartureMinutes: 100,
    lateOtHours: 0,
    earlyOtHours: 0,
    source: 'kiosk',
    punchSource: 'kiosk',
    punchType: 'kiosk_app',
    status: 'completed',
    statusLabel: 'حضور حي · انصراف مسجل',
    isLiveActive: false,
    isPaused: false,
    isOnBreak: false,
    isOfflineSynced: true,
    excludeDailyAllowance: false,
    note: 'تسجيل حضور حي في تمام الساعة 11:15 · انصراف مسجل 20:20 (كشك البصمة الذكي)',
    createdAt: '2026-11-09T09:15:07.484Z',
    updatedAt: '2026-11-09T18:20:44.173Z',
    syncedAt: '2026-11-09T18:20:44.173Z'
  };

  shifts.unshift(completedShift);

  current.activeShifts = activeShifts;
  current.shifts = shifts;

  const newVersion = currentVersion + 1;

  console.log('=== 4. SAVING UPDATED SETTINGS TO POSTGRESQL ===');
  await db.query(
    'UPDATE public.app_settings SET value_data = $1, version = $2, updated_at = NOW() WHERE key_name = $3',
    [JSON.stringify(current), newVersion, 'pharmacy-tracker-data']
  );

  console.log('=== 5. SAVING TO REDIS ===');
  await redis.set('app_settings:pharmacy-tracker-data', JSON.stringify(current));
  await redis.set('app_settings:pharmacy-tracker-data:version', String(newVersion));

  console.log('=== 6. RECORDING SYNC LOG ===');
  await db.query(
    'INSERT INTO public.sync_logs (action_type, entity_key, version, client_ip, created_at) VALUES ($1, $2, $3, $4, NOW())',
    ['REPAIR_NADA_PUNCH', 'emp_1789243330471', newVersion, 'manual_repair']
  );

  console.log('✅ REPAIR COMPLETED SUCCESSFULLY! Nada Ashraf shift 2026-11-09: 11:15 to 20:20 (9.08 hrs). ActiveShifts cleared.');

  await redis.quit();
  await db.end();
})().catch(console.error);
`;

fs.writeFileSync('temp_repair_119.js', nodeScript);
try {
  execSync('scp -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no temp_repair_119.js admin@169.58.214.20:/home/admin/temp_repair_119.js');
  const output = execSync('ssh -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no admin@169.58.214.20 "docker exec -i hr-backend-server node < /home/admin/temp_repair_119.js"').toString();
  console.log(output);
} finally {
  if (fs.existsSync('temp_repair_119.js')) fs.unlinkSync('temp_repair_119.js');
}

