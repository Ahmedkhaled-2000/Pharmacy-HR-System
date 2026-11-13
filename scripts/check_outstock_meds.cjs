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

async function check() {
  try {
    const sample = await db.query("SELECT id, trade_name_ar, trade_name_en, gtin_barcode, public_price, last_cost_price, search_normalized FROM public.outstock_medications WHERE search_normalized IS NOT NULL LIMIT 5");
    console.log('SAMPLE:', JSON.stringify(sample.rows));
  } catch (e) {
    console.error('ERROR:', e.message);
  } finally {
    await db.end();
  }
}
check();
`;

try {
  const b64 = Buffer.from(remoteScript).toString('base64');
  const cmd = `ssh -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no admin@169.58.214.20 "sudo docker exec hr-backend-server node -e \\"eval(Buffer.from('${b64}', 'base64').toString('utf8'))\\""`;
  const out = execSync(cmd).toString();
  console.log(out);
} catch (e) {
  console.error(e.message);
}
