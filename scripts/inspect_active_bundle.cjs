const { execSync } = require('child_process');

try {
  const output = execSync('ssh -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no admin@169.58.214.20 "grep -oE \'index-[a-zA-Z0-9_-]+\\.js\' /var/www/pharmacy_frontend/index.html"').toString();
  console.log('Current active bundle in index.html:', output);
} catch (e) {
  console.error(e.message);
}

