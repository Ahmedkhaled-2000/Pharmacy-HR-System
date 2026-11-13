const { execSync } = require('child_process');

try {
  const cmd = `ssh -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no admin@169.58.214.20 "docker logs hr-backend-server --since 36h 2>&1 | grep -E 'Safety Sweeper|صمام الأمان|مكنسة|17:00|16:28|16:39|طه|نعمه' | head -n 80"`;
  const out = execSync(cmd, { encoding: 'utf8' });
  console.log(out);
} catch (e) {
  console.error(e.message);
}

