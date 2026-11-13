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

async function runMigration() {
  try {
    await db.query(\`
      ALTER TABLE public.outstock_medications ADD COLUMN IF NOT EXISTS barcode VARCHAR(100);
      UPDATE public.outstock_medications SET barcode = gtin_barcode WHERE barcode IS NULL AND gtin_barcode IS NOT NULL;
      
      ALTER TABLE public.outstock_medications ADD COLUMN IF NOT EXISTS cost_price NUMERIC(12,2) DEFAULT 0;
      UPDATE public.outstock_medications SET cost_price = COALESCE(last_cost_price, estimated_cost_price, avg_cost_price, 0) WHERE cost_price IS NULL OR cost_price = 0;

      CREATE INDEX IF NOT EXISTS idx_outstock_meds_barcode ON public.outstock_medications (barcode);
      CREATE INDEX IF NOT EXISTS idx_outstock_meds_gtin ON public.outstock_medications (gtin_barcode);
    \`);
    console.log('MIGRATION_SUCCESS!');
  } catch (e) {
    console.error('MIGRATION_ERROR:', e.message);
  } finally {
    await db.end();
  }
}
runMigration();
`;

try {
  const b64 = Buffer.from(remoteScript).toString('base64');
  const cmd = `ssh -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no admin@169.58.214.20 "sudo docker exec hr-backend-server node -e \\"eval(Buffer.from('${b64}', 'base64').toString('utf8'))\\""`;
  const out = execSync(cmd).toString();
  console.log(out);
} catch (e) {
  console.error(e.message);
}

