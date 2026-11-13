const { execSync } = require('child_process');

try {
  const cmd = `ssh -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no admin@169.58.214.20 "docker logs hr-backend-server --since 24h 2>&1 | grep -E '108|1148|1152|طه|اسماء|نعمه' | tail -n 60"`;
  const out = execSync(cmd, { encoding: 'utf8' });
  console.log(out);
} catch (e) {
  console.error(e.message);
}

