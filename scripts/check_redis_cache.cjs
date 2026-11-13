const { execSync } = require('child_process');
const fs = require('fs');

const script = `
const Redis = require('ioredis');
(async () => {
  const redis = new Redis({ host: 'redis', port: 6379 });
  const keys = await redis.keys('*');
  console.log('All Redis keys:', keys);

  const hrCached = await redis.get('hr:settings:pharmacy-tracker-data');
  if (hrCached) {
    const data = JSON.parse(hrCached);
    console.log('hr:settings:pharmacy-tracker-data activeShifts keys:', Object.keys(data.activeShifts || {}));
    console.log('119 active in hr:settings:', data.activeShifts?.['119']);
    console.log('emp_1789243330471 active in hr:settings:', data.activeShifts?.['emp_1789243330471']);
    const s119 = (data.shifts || []).filter(s => s.date === '2026-11-09' && (s.employeeCode === '119' || String(s.employeeId).includes('1789243330471')));
    console.log('s119 in hr:settings for 2026-11-09:', s119);
  } else {
    console.log('hr:settings:pharmacy-tracker-data is null in Redis');
  }

  await redis.quit();
  process.exit(0);
})().catch(err => { console.error(err); process.exit(1); });
`;

fs.writeFileSync('temp_check_redis.cjs', script);
try {
  execSync('scp -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no temp_check_redis.cjs admin@169.58.214.20:/home/admin/temp_check_redis.cjs');
  const out = execSync('ssh -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no admin@169.58.214.20 "docker cp /home/admin/temp_check_redis.cjs hr-backend-server:/app/temp_check_redis.cjs && docker exec hr-backend-server node /app/temp_check_redis.cjs && docker exec hr-backend-server rm /app/temp_check_redis.cjs"').toString();
  console.log(out);
} finally {
  if (fs.existsSync('temp_check_redis.cjs')) fs.unlinkSync('temp_check_redis.cjs');
}

