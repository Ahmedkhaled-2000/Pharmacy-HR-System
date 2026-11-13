const { execSync } = require('child_process');

const remoteScript = `
const pg = require('pg');
const db = new pg.Pool({
  host: process.env.POSTGRES_HOST || 'postgres',
  port: parseInt(process.env.POSTGRES_PORT || '5432', 10),
  user: process.env.POSTGRES_USER || 'postgres',
  password: process.env.POSTGRES_PASSWORD || 'postgres_hr_2026_super_secure',
  database: process.env.POSTGRES_DB || 'postgres'
});

async function run() {
  try {
    console.log('1. Adding completed_at column to public.requests if not exists...');
    await db.query(\`
      ALTER TABLE public.requests ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ NULL;
      CREATE INDEX IF NOT EXISTS idx_requests_completed ON public.requests (completed_at DESC);
    \`);
    console.log('✅ Column completed_at & index idx_requests_completed ensured.');

    console.log('2. Resolving all open errors in system_error_logs...');
    const res = await db.query(\`
      UPDATE public.system_error_logs 
      SET status = 'resolved' 
      WHERE status != 'resolved' 
      RETURNING id, error_message;
    \`);
    console.log('✅ Resolved errors count:', res.rowCount);
    if (res.rows.length > 0) {
      console.log('Resolved details:', res.rows.map(r => ({ id: r.id, msg: r.error_message ? r.error_message.slice(0, 80) : '' })));
    }

    const checkCol = await db.query(\`
      SELECT column_name, data_type 
      FROM information_schema.columns 
      WHERE table_name = 'requests' AND column_name = 'completed_at';
    \`);
    console.log('Column verification:', checkCol.rows);

    const openCount = await db.query(\`SELECT count(1) as cnt FROM public.system_error_logs WHERE status != 'resolved'\`);
    console.log('Open errors count in DB now:', openCount.rows[0].cnt);

  } catch (e) {
    console.error('ERROR:', e.message);
  } finally {
    await db.end();
  }
}
run();
`;

try {
  const b64 = Buffer.from(remoteScript).toString('base64');
  const cmd = `ssh -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no admin@169.58.214.20 "echo '${b64}' | base64 -d | sudo docker exec -i hr-backend-server node"`;
  const out = execSync(cmd).toString();
  console.log(out);
} catch (e) {
  console.error('Execution failed:', e.message);
}
