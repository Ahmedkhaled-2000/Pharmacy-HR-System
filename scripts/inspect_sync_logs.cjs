const { execSync } = require('child_process');

const sql = `
SELECT id, action_type, entity_key, version, client_ip, created_at 
FROM public.sync_logs 
ORDER BY id DESC 
LIMIT 30;
`;

const cmd = `ssh -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no admin@169.58.214.20 "docker exec -i hr-postgres psql -U postgres -d postgres -c \\"${sql.replace(/\n/g, ' ')}\\""`;
const res = execSync(cmd).toString();
console.log(res);
