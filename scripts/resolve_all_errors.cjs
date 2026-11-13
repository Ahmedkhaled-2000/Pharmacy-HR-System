const { execSync } = require('child_process');

const sshKey = 'vps-p-spark-1803.pem';
const host = 'admin@169.58.214.20';

const script = `
const { Pool } = require('pg');
const pool = new Pool({
  host: process.env.POSTGRES_HOST || 'postgres',
  port: parseInt(process.env.POSTGRES_PORT || '5432', 10),
  user: process.env.POSTGRES_USER || 'postgres',
  password: process.env.POSTGRES_PASSWORD || 'postgres_hr_2026_super_secure',
  database: process.env.POSTGRES_DB || 'postgres',
  ssl: false
});

(async () => {
  try {
    const r = await pool.query("UPDATE public.system_error_logs SET status = 'resolved', resolved_at = CURRENT_TIMESTAMP WHERE status != 'resolved' OR status IS NULL");
    console.log('✅ Marked resolved count:', r.rowCount);

    const check = await pool.query("SELECT COUNT(*) FROM public.system_error_logs WHERE status != 'resolved'");
    console.log('Remaining open errors:', check.rows[0].count);
  } catch (e) {
    console.error('Error:', e);
  } finally {
    await pool.end();
  }
})();
`;

const b64 = Buffer.from(script).toString('base64');
const out = execSync(`ssh -i ${sshKey} -o StrictHostKeyChecking=no ${host} "echo ${b64} | base64 -d | sudo docker exec -i hr-backend-server node"`).toString();
console.log(out);

