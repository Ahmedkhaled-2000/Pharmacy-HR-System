const { execSync } = require('child_process');
const fs = require('fs');

const nodeScript = `
const { Client } = require('pg');

(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres:postgres_hr_2026_super_secure@postgres:5432/postgres' });
  await db.connect();

  const orderId = 'ord_1794170276535_6by4b1';

  console.log('=== ORDER DETAILS ===');
  const order = (await db.query("SELECT * FROM public.outstock_orders WHERE id = $1", [orderId])).rows[0];
  // Omit image from console output so it doesn't flood/truncate
  delete order.medication_image_url;
  console.log(JSON.stringify(order, null, 2));

  console.log('=== BRANCH DETAILS ===');
  const branch = (await db.query("SELECT * FROM public.outstock_branches WHERE id = $1", [order.branch_id])).rows[0];
  console.log(JSON.stringify(branch, null, 2));

  console.log('=== ORDER ITEMS ===');
  const items = (await db.query("SELECT * FROM public.outstock_order_items WHERE order_id = $1", [orderId])).rows;
  console.log(JSON.stringify(items, null, 2));

  console.log('=== ANY RETURNS (outstock_returns or similar) ===');
  const returnsTables = await db.query(
    "SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_name ILIKE '%return%'"
  );
  console.log('Return tables:', returnsTables.rows.map(r => r.table_name));
  for (const t of returnsTables.rows) {
    try {
      const res = await db.query(\`SELECT * FROM public.\${t.table_name} WHERE order_id = $1 OR order_number ILIKE '%7755%'\`, [orderId]);
      console.log(\`Data in \${t.table_name}:\`, JSON.stringify(res.rows, null, 2));
    } catch(e) {}
  }

  console.log('=== AUDIT LOGS SEARCH ===');
  // Check audit logs table structure and contents
  const auditAll = await db.query(
    "SELECT * FROM public.outstock_audit_logs WHERE target_id ILIKE '%ord_%' OR target_id ILIKE '%7755%' OR details::text ILIKE '%7755%' OR details_json::text ILIKE '%7755%' ORDER BY created_at DESC LIMIT 30"
  );
  console.log('Audit matching 7755 count:', auditAll.rows.length);
  console.log(JSON.stringify(auditAll.rows, null, 2));

  console.log('=== CHECK outstock_medication_requests ===');
  const medReqs = await db.query("SELECT * FROM public.outstock_medication_requests WHERE medication_name ILIKE $1 OR branch_id = $2 ORDER BY created_at DESC LIMIT 10", 
    [items[0]?.medication_name || '%', order.branch_id]
  );
  console.log('Medication requests:', JSON.stringify(medReqs.rows, null, 2));

  console.log('=== ALL LOGS WITH USER "اسماء الهوارى" or "نعمه" ===');
  const userLogs = await db.query(
    "SELECT * FROM public.outstock_audit_logs WHERE performed_by_name ILIKE '%اسماء%' OR performed_by_name ILIKE '%نعمه%' OR username ILIKE '%اسماء%' OR username ILIKE '%نعمه%' ORDER BY created_at DESC LIMIT 20"
  );
  console.log('User logs count:', userLogs.rows.length);
  console.log(JSON.stringify(userLogs.rows, null, 2));

  await db.end();
})().catch(console.error);
`;

fs.writeFileSync('temp_inspect_detail.js', nodeScript);
try {
  execSync('scp -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no temp_inspect_detail.js admin@169.58.214.20:/home/admin/temp_inspect_detail.js');
  const output = execSync('ssh -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no admin@169.58.214.20 "docker exec -i hr-backend-server node < /home/admin/temp_inspect_detail.js"').toString();
  console.log(output);
} catch (e) {
  console.error(e.message);
  if (e.stdout) console.log(e.stdout.toString());
  if (e.stderr) console.error(e.stderr.toString());
} finally {
  if (fs.existsSync('temp_inspect_detail.js')) fs.unlinkSync('temp_inspect_detail.js');
}
