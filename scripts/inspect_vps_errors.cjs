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
    const r = await pool.query("SELECT id, error_message, error_stack, code_snippet, target_file, target_line FROM public.system_error_logs WHERE id = 'err_1794391487409_ndfj'");
    console.log('CRITICAL ERROR DETAILS:');
    console.log(JSON.stringify(r.rows, null, 2));

    const slowQueries = await pool.query("SELECT id, error_message, code_snippet, error_stack FROM public.system_error_logs WHERE error_message LIKE 'Slow Database Query%' ORDER BY id DESC LIMIT 5");
    console.log('\\nSLOW QUERIES SNIPPETS:');
    for (const q of slowQueries.rows) {
      console.log('---', q.id, q.error_message, '---');
      console.log('Snippet:', q.code_snippet);
      console.log('Stack first 3 lines:', (q.error_stack || '').split('\\n').slice(0, 3).join('\\n'));
    }

  } catch (e) {
    console.error('Error running check:', e);
  } finally {
    await pool.end();
  }
})();
`;

const b64 = Buffer.from(script).toString('base64');
const out = execSync(`ssh -i ${sshKey} -o StrictHostKeyChecking=no ${host} "echo ${b64} | base64 -d | sudo docker exec -i hr-backend-server node"`).toString();
console.log(out);
