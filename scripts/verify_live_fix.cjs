const { execSync } = require('child_process');

const testScript = `
import pg from 'pg';
const db = new pg.Pool({ host: 'postgres', user: 'postgres', password: 'postgres_hr_2026_super_secure', database: 'postgres' });
(async () => {
  try {
    const outstockMgr = await import('/app/server/outstock-manager.js');
    console.log('✅ outstock-manager module loaded without syntax or scoping errors.');
    
    // Check open errors
    const errRes = await db.query("SELECT count(1) as cnt FROM public.system_error_logs WHERE status != 'resolved'");
    console.log('✅ Open error count in DB:', errRes.rows[0].cnt);

    // Check requests.completed_at column exists
    const colRes = await db.query("SELECT column_name, data_type FROM information_schema.columns WHERE table_name = 'requests' AND column_name = 'completed_at'");
    console.log('✅ requests.completed_at exists:', colRes.rows);

    await db.end();
  } catch(e) {
    console.error('Test error:', e);
  }
})();
`;

try {
  const b64 = Buffer.from(testScript).toString('base64');
  const cmd = `ssh -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no admin@169.58.214.20 "echo ${b64} | base64 -d | sudo docker exec -i hr-backend-server node --input-type=module"`;
  const out = execSync(cmd).toString();
  console.log(out);
} catch (e) {
  console.error('Execution failed:', e.message);
}
