const { execSync } = require('child_process');
const fs = require('fs');

const nodeScript = `
const { Client } = require('pg');

(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres:postgres_hr_2026_super_secure@postgres:5432/postgres' });
  await db.connect();

  const orderId = 'ord_1794170276535_6by4b1';

  console.log('=== 1. QUERYING outstock_order_returns ===');
  const returnsRes = await db.query(
    "SELECT * FROM public.outstock_order_returns WHERE order_id = $1",
    [orderId]
  );
  console.log('Returns found:', returnsRes.rows.length);
  console.log(JSON.stringify(returnsRes.rows, null, 2));

  console.log('=== 2. QUERYING ALL RECENT OUTSTOCK_ORDER_RETURNS ===');
  const allReturns = await db.query(
    "SELECT id, order_number, branch_name, created_by_code, created_by_name, general_return_reason, created_at FROM public.outstock_order_returns ORDER BY created_at DESC LIMIT 5"
  );
  console.log(JSON.stringify(allReturns.rows, null, 2));

  console.log('=== 3. CHECKING PROCUREMENT ACTION FOR THIS ORDER ===');
  // How did procurement reply? Where is procurement reply logged or stored?
  // Let's check if there are other tables or logs
  const tables = await db.query(
    "SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_name LIKE 'outstock_%'"
  );
  console.log('All outstock tables:', tables.rows.map(r => r.table_name));

  await db.end();
})().catch(console.error);
`;

fs.writeFileSync('temp_inspect_returns.js', nodeScript);
try {
  execSync('scp -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no temp_inspect_returns.js admin@169.58.214.20:/home/admin/temp_inspect_returns.js');
  const output = execSync('ssh -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no admin@169.58.214.20 "docker exec -i hr-backend-server node < /home/admin/temp_inspect_returns.js"').toString();
  console.log(output);
} finally {
  if (fs.existsSync('temp_inspect_returns.js')) fs.unlinkSync('temp_inspect_returns.js');
}
