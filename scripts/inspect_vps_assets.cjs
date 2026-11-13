const { execSync } = require('child_process');

try {
  const output = execSync('ssh -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no admin@169.58.214.20 "ls -la /var/www/pharmacy_frontend/assets/index-*.js"').toString();
  console.log(output);
} catch (e) {
  console.error(e.message);
}
