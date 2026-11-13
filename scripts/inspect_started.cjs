const { execSync } = require('child_process');
const output = execSync('ssh -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no admin@169.58.214.20 "docker inspect hr-backend-server --format \'{{.State.StartedAt}}\'"').toString();
console.log('StartedAt:', output);

