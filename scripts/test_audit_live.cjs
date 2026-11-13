const { execSync } = require('child_process');

const sshKey = 'vps-p-spark-1803.pem';
const host = 'admin@169.58.214.20';

const script = `
(async () => {
  try {
    const falconSentinel = (await import('/app/server/error-sentinel.js')).default;
    const falconHealthAuditor = (await import('/app/server/code-server-auditor.js')).default;
    const { Pool } = require('pg');
    const pool = new Pool({
      host: process.env.POSTGRES_HOST || 'postgres',
      port: 5432,
      user: 'postgres',
      password: 'postgres_hr_2026_super_secure',
      database: 'postgres'
    });
    falconSentinel.init({ db: pool });
    falconHealthAuditor.init({ db: pool, falconSentinel });

    console.log('--- TESTING handleDevCommand with "Audit" ---');
    const reply = await falconSentinel.handleDevCommand('201080739315', 'Audit', {
      senderJid: '219468919754781@lid',
      sessionId: 'branch_1789278073821'
    });
    console.log('REPLY TEXT:');
    console.log(reply);

    await pool.end();
    process.exit(0);
  } catch (e) {
    console.error('Error:', e);
    process.exit(1);
  }
})();
`;

const b64 = Buffer.from(script).toString('base64');
const out = execSync(`ssh -i ${sshKey} -o StrictHostKeyChecking=no ${host} "echo ${b64} | base64 -d | sudo docker exec -i hr-backend-server node"`).toString();
console.log(out);
