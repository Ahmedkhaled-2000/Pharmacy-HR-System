const { execSync } = require('child_process');

const sql = `
SELECT table_name 
FROM information_schema.tables 
WHERE table_schema = 'public' 
ORDER BY table_name;
`;

const cmd = `ssh -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no admin@169.58.214.20 "docker exec -i hr-postgres psql -U postgres -d postgres -c \\"${sql.replace(/\n/g, ' ')}\\""`;
const res = execSync(cmd).toString();
console.log(res);

