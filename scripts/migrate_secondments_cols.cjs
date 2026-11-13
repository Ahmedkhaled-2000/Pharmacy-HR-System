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
    console.log('1. Adding columns to public.employee_secondments if not exists...');
    await db.query(\`
      ALTER TABLE public.employee_secondments ADD COLUMN IF NOT EXISTS notified_48h BOOLEAN DEFAULT FALSE;
      ALTER TABLE public.employee_secondments ADD COLUMN IF NOT EXISTS last_whatsapp_sent_at TIMESTAMPTZ NULL;
      ALTER TABLE public.employee_secondments ADD COLUMN IF NOT EXISTS whatsapp_sent_count INT DEFAULT 0;
      ALTER TABLE public.employee_secondments ADD COLUMN IF NOT EXISTS handover_window_hours INT DEFAULT 0;
      ALTER TABLE public.employee_secondments ADD COLUMN IF NOT EXISTS old_device_revoked BOOLEAN DEFAULT FALSE;
      ALTER TABLE public.employee_secondments ADD COLUMN IF NOT EXISTS transferred_at TIMESTAMPTZ NULL;
    \`);
    console.log('✅ Columns ensured.');

    const checkCol = await db.query(\`
      SELECT column_name, data_type 
      FROM information_schema.columns 
      WHERE table_name = 'employee_secondments' 
        AND column_name IN ('notified_48h', 'last_whatsapp_sent_at', 'whatsapp_sent_count', 'handover_window_hours', 'old_device_revoked', 'transferred_at');
    \`);
    console.log('Column verification:', checkCol.rows);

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
