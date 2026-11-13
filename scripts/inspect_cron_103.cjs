const { execSync } = require('child_process');

try {
  const output = execSync('ssh -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no admin@169.58.214.20 "docker logs hr-backend-server --since 14h 2>&1 | grep -iE \'(auto|cron|watchdog|reconcil|safety|shift|close)\' | grep -E \'(103|روان|emp_1789144674736)\'"').toString();
  console.log('OUTPUT:', output);
} catch (e) {
  console.error(e.message);
  if (e.stdout) console.log(e.stdout.toString());
}

