const { execSync } = require('child_process');

const sql = `
SELECT serial_number, device_name, branch_id, branch_name, company_id 
FROM public.biometric_devices 
WHERE serial_number = 'EUF7242701802';
`;

const cmd = `ssh -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no admin@169.58.214.20 "docker exec -i hr-postgres psql -U postgres -d postgres -c \\"${sql.replace(/\n/g, ' ')}\\""`;
const res = execSync(cmd).toString();
console.log(res);

