const { execSync } = require('child_process');
const fs = require('fs');

const repairScript = `
const { Client } = require('pg');
const Redis = require('ioredis');

(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres:postgres_hr_2026_super_secure@postgres:5432/postgres' });
  await db.connect();
  
  const redis = new Redis({ host: 'redis', port: 6379 });
  
  console.log('1. Updating raw punch 2186 in public.biometric_raw_punches...');
  await db.query(\`
    UPDATE public.biometric_raw_punches 
    SET action_type = 'check_out',
        raw_punch_state = 1,
        process_notes = 'تم تصحيح الحركة يدوياً إلى انصراف سليم وفق البصمة الفعلية (Check-out Repair)'
    WHERE id = 2186;
  \`);
  console.log('   ✅ Punch 2186 updated to check_out.');

  console.log('2. Fetching current pharmacy-tracker-data from public.app_settings...');
  const res = await db.query("SELECT value_data, version FROM public.app_settings WHERE key_name = 'pharmacy-tracker-data'");
  if (res.rows.length === 0) {
    console.error('   ❌ pharmacy-tracker-data not found!');
    await db.end();
    redis.disconnect();
    return;
  }
  
  const state = res.rows[0].value_data;
  let version = res.rows[0].version || 1;

  const empId = 'emp_1789144674736';
  const empCode = '103';

  console.log('3. Repairing shift record for Rawan (103) on 2026-11-09...');
  state.shifts = Array.isArray(state.shifts) ? state.shifts : [];
  
  // Find or create shift for 2026-11-09
  let targetShift = state.shifts.find(s => 
    (String(s.employeeId) === empId || String(s.employeeCode) === empCode) && 
    (s.date === '2026-11-09' || s.actualPunchDate === '2026-11-09')
  );

  const shiftStartEpoch = 1794214899000; // 2026-11-09 11:01:39
  const shiftEndEpoch = 1794258162000;   // 2026-11-09 23:02:42

  const repairedShift = {
    id: targetShift?.id || ('shift_' + empId + '_' + shiftStartEpoch),
    employeeId: empId,
    employeeCode: empCode,
    employeeName: 'روان محمد محمد احمد عبد العال',
    date: '2026-11-09',
    actualPunchDate: '2026-11-09',
    timeIn: '11:01',
    timeOut: '23:02',
    timeOutDate: '2026-11-09',
    hours: 12.02,
    actualWorkedHours: 12.02,
    netHours: 12.02,
    regularHours: 12.0,
    overtimeHours: 0.02,
    breakHours: 0,
    scheduledStart: '11:00',
    scheduledEnd: '23:00',
    scheduledHours: 12,
    lateMinutes: 1,
    status: 'completed',
    statusLabel: 'حضور حي',
    isLiveActive: false,
    source: 'biometric_device',
    punchSource: 'biometric_device',
    punchOutSource: 'biometric_device',
    branchId: 'branch_1789142992139',
    branchName: 'منار الكومي-الحضره الجديده',
    actualBranchId: 'branch_1789142992139',
    actualBranchName: 'منار الكومي-الحضره الجديده',
    primaryBranchId: 'branch_1789142992139',
    primaryBranchName: 'منار الكومي-الحضره الجديده',
    punchOutBranchId: 'branch_1789142992139',
    punchOutBranchName: 'منار الكومي-الحضره الجديده',
    biometricDeviceSerial: 'EUF7242701802',
    biometricDeviceName: 'جهاز بصمة منار الكومي',
    punchOutDeviceSerial: 'EUF7242701802',
    punchOutDeviceName: 'جهاز بصمة منار الكومي',
    verifyType: 'FINGERPRINT',
    punchOutVerifyType: 'FINGERPRINT',
    startEpoch: shiftStartEpoch,
    isOvernight: false,
    isCrossBranch: false,
    isFloatingEmp: false,
    isSuspiciousTravel: false,
    updatedAt: new Date().toISOString()
  };

  const existingIdx = state.shifts.findIndex(s => 
    (String(s.employeeId) === empId || String(s.employeeCode) === empCode) && 
    (s.date === '2026-11-09' || s.actualPunchDate === '2026-11-09')
  );

  if (existingIdx >= 0) {
    state.shifts[existingIdx] = repairedShift;
  } else {
    state.shifts.unshift(repairedShift);
  }
  console.log('   ✅ Shift for 2026-11-09 repaired: timeIn 11:01, timeOut 23:02, hours: 12.02.');

  console.log('4. Cleaning activeShifts for Rawan...');
  if (state.activeShifts) {
    delete state.activeShifts[empId];
    delete state.activeShifts[empCode];
  }

  console.log('5. Saving repaired state to PostgreSQL & Redis...');
  const nowIso = new Date().toISOString();
  const nextVersion = version + 1;
  const jsonStr = JSON.stringify(state);

  await db.query(
    'UPDATE public.app_settings SET value_data = $1::jsonb, version = $2, updated_at = $3 WHERE key_name = $4',
    [jsonStr, nextVersion, nowIso, 'pharmacy-tracker-data']
  );
  console.log('   ✅ PostgreSQL updated with version ' + nextVersion);

  await redis.set('hr:settings:pharmacy-tracker-data', jsonStr, 'EX', 86400 * 7);
  await redis.set('hr:version:pharmacy-tracker-data', JSON.stringify({ version: nextVersion, updated_at: nowIso }));
  console.log('   ✅ Redis cache updated.');

  await db.end();
  redis.disconnect();
  console.log('🎉 REPAIR COMPLETE SUCCESSFULLY!');
})().catch(err => {
  console.error('Fatal repair error:', err);
  process.exit(1);
});
`;

fs.writeFileSync('temp_repair_rawan.js', repairScript);
execSync('scp -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no temp_repair_rawan.js admin@169.58.214.20:/home/admin/temp_repair_rawan.js');
const output = execSync('ssh -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no admin@169.58.214.20 "docker exec -i hr-backend-server node < /home/admin/temp_repair_rawan.js"').toString();
console.log(output);
fs.unlinkSync('temp_repair_rawan.js');

