const { execSync } = require('child_process');

try {
  const output = execSync('ssh -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no admin@169.58.214.20 "docker logs hr-backend-server --since 3h 2>&1 | grep -E \'(روان|103|EUF7242701802|Biometric)\' | tail -n 50"').toString();
  console.log(output);
} catch (e) {
  console.error(e.message);
  if (e.stdout) console.log(e.stdout.toString());
}

