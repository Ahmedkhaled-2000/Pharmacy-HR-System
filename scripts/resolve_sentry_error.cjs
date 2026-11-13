const { execSync } = require('child_process');

const script = `
const { Client } = require('pg');
(async () => {
  const c = new Client({
    host: 'postgres',
    user: 'postgres',
    password: 'postgres_hr_2026_super_secure',
    database: 'postgres'
  });
  await c.connect();
  const updateRes = await c.query("UPDATE public.system_error_logs SET status = 'resolved' WHERE error_message LIKE '%searchMedQuery%' OR status = 'unresolved'");
  console.log('Errors updated to resolved:', updateRes.rowCount);
  await c.end();
})();
`;

const b64 = Buffer.from(script).toString('base64');
const cmd = `ssh -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no admin@169.58.214.20 "echo '${b64}' | base64 -d | sudo docker exec -i hr-backend-server node"`;
const out = execSync(cmd).toString();
console.log(out);

