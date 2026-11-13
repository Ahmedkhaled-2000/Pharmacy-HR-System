const { execSync } = require('child_process');

try {
  const output = execSync('ssh -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no admin@169.58.214.20 "docker logs hr-backend-server --since 7h 2>&1 | grep -E \'(18:20|20:20|119|ندى|emp_1789243330471|PUNCH_STOP|stop_shift)\' | head -n 50"').toString();
  console.log(output);
} catch (e) {
  console.error(e.message);
  if (e.stdout) console.log(e.stdout.toString());
}

