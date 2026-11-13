const { execSync } = require('child_process');

const sql = `
SELECT key_name, version, updated_at 
FROM public.app_settings;
`;

const cmd = `ssh -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no admin@169.58.214.20 "docker exec -i hr-postgres psql -U postgres -d postgres -c \\"${sql.replace(/\n/g, ' ')}\\""`;
const res = execSync(cmd).toString();
console.log(res);

