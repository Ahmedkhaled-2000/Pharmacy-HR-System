const { execSync } = require('child_process');
const output = execSync('ssh -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no admin@169.58.214.20 "docker logs hr-backend-server --until 30m 2>&1 | tail -n 60"').toString();
console.log(output);

