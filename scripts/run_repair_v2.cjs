const { execSync } = require('child_process');
const fs = require('fs');

const script = `
const { Client } = require('pg');
const Redis = require('ioredis');

(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres:postgres_hr_2026_super_secure@postgres:5432/postgres' });
  await db.connect();
  const redis = new Redis({ host: 'redis', port: 6379 });

  console.log('=== 1. FETCHING CURRENT DATA FROM POSTGRESQL ===');
  const res = await db.query("SELECT value_data, version FROM public.app_settings WHERE key_name = 'pharmacy-tracker-data'");
  const current = res.rows[0].value_data;
  const currentVersion = parseInt(res.rows[0].version || '1', 10);

  const empId = 'emp_1789243330471';
  const empCode = '119';

  console.log('=== 2. REMOVING 119 FROM ACTIVE SHIFTS ===');
  const activeShifts = current.activeShifts || {};
  delete activeShifts[empId];
  delete activeShifts[empCode];
  delete activeShifts['119'];
  current.activeShifts = activeShifts;

  console.log('=== 3. CREATING / UPDATING COMPLETED SHIFT FOR 2026-11-09 ===');
  let shifts = current.shifts || [];
  
  // Remove any stale unclosed or open shift for 119 on 2026-11-09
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
    latenessMinutes: 15,
    lateMinutes: 15,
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
  current.shifts = shifts;

  // Add empId to _endedShiftEmpIds so guard never revives it
  current._endedShiftEmpIds = Array.from(new Set([
    ...(current._endedShiftEmpIds || []).map(String),
    empId,
    empCode
  ]));

  const newVersion = currentVersion + 1;
  const nowIso = new Date().toISOString();

  console.log('=== 4. SAVING TO POSTGRESQL (version ' + newVersion + ') ===');
  await db.query(
    'UPDATE public.app_settings SET value_data = $1, version = $2, updated_at = NOW() WHERE key_name = $3',
    [JSON.stringify(current), newVersion, 'pharmacy-tracker-data']
  );

  console.log('=== 5. SAVING TO REAL REDIS KEYS (hr:settings:pharmacy-tracker-data) ===');
  await redis.set('hr:settings:pharmacy-tracker-data', JSON.stringify(current), 'EX', 86400 * 7);
  await redis.set('hr:version:pharmacy-tracker-data', JSON.stringify({ version: newVersion, updated_at: nowIso }));

  // Clean obsolete/mistaken keys
  await redis.del('app_settings:pharmacy-tracker-data');
  await redis.del('app_settings:pharmacy-tracker-data:version');

  console.log('=== 6. RECORDING AUDIT / SYNC LOG ===');
  await db.query(
    'INSERT INTO public.sync_logs (action_type, entity_key, version, client_ip, created_at) VALUES ($1, $2, $3, $4, NOW())',
    ['REPAIR_NADA_PUNCH_V2', empId, newVersion, 'fix_active_shift']
  );

  console.log('✅ REPAIR EXECUTED SUCCESSFULLY!');
  console.log('Active shifts keys remaining:', Object.keys(current.activeShifts));
  console.log('Nada shift on 2026-11-09:', completedShift.timeIn, '->', completedShift.timeOut, '(' + completedShift.hours + ' hrs)');

  await redis.quit();
  await db.end();
  process.exit(0);
})().catch(err => {
  console.error(err);
  process.exit(1);
});
`;

fs.writeFileSync('temp_repair_v2.cjs', script);
try {
  execSync('scp -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no temp_repair_v2.cjs admin@169.58.214.20:/home/admin/temp_repair_v2.cjs');
  const out = execSync('ssh -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no admin@169.58.214.20 "docker cp /home/admin/temp_repair_v2.cjs hr-backend-server:/app/temp_repair_v2.cjs && docker exec hr-backend-server node /app/temp_repair_v2.cjs && docker exec hr-backend-server rm /app/temp_repair_v2.cjs"').toString();
  console.log(out);
} finally {
  if (fs.existsSync('temp_repair_v2.cjs')) fs.unlinkSync('temp_repair_v2.cjs');
}

