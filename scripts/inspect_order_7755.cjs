const { execSync } = require('child_process');
const fs = require('fs');

const nodeScript = `
const { Client } = require('pg');

(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres:postgres_hr_2026_super_secure@postgres:5432/postgres' });
  await db.connect();

  console.log('=== 1. SEARCHING IN outstock_orders FOR 7755 ===');
  const orderRes = await db.query(
    "SELECT * FROM public.outstock_orders WHERE order_number ILIKE '%7755%' OR id ILIKE '%7755%'"
  );
  console.log('Orders found:', orderRes.rows.length);
  console.log(JSON.stringify(orderRes.rows, null, 2));

  if (orderRes.rows.length > 0) {
    const orderId = orderRes.rows[0].id;
    console.log('=== 2. SEARCHING IN outstock_order_items ===');
    const itemsRes = await db.query(
      "SELECT * FROM public.outstock_order_items WHERE order_id = $1",
      [orderId]
    );
    console.log('Items found:', itemsRes.rows.length);
    console.log(JSON.stringify(itemsRes.rows, null, 2));

    console.log('=== 3. SEARCHING IN outstock_audit_logs FOR THIS ORDER / TARGET ID ===');
    const logsRes = await db.query(
      "SELECT * FROM public.outstock_audit_logs WHERE target_id = $1 OR target_id ILIKE '%7755%' OR details::text ILIKE '%7755%' ORDER BY created_at ASC",
      [orderId]
    );
    console.log('Audit logs found:', logsRes.rows.length);
    console.log(JSON.stringify(logsRes.rows, null, 2));

    console.log('=== 4. SEARCHING IN customer info ===');
    if (orderRes.rows[0].customer_id) {
      const custRes = await db.query(
        "SELECT * FROM public.outstock_customers WHERE id = $1",
        [orderRes.rows[0].customer_id]
      );
      console.log('Customer:', JSON.stringify(custRes.rows, null, 2));
    }
  } else {
    console.log('=== SEARCHING ANY TABLE FOR 7755 ===');
    const medReqRes = await db.query(
      "SELECT * FROM public.outstock_medication_requests WHERE id ILIKE '%7755%' OR pharmacist_notes ILIKE '%7755%' OR requested_data::text ILIKE '%7755%'"
    );
    console.log('Medication requests found:', medReqRes.rows.length);
    console.log(JSON.stringify(medReqRes.rows, null, 2));

    const allAuditRes = await db.query(
      "SELECT * FROM public.outstock_audit_logs WHERE target_id ILIKE '%7755%' OR details::text ILIKE '%7755%' OR details_json::text ILIKE '%7755%'"
    );
    console.log('All audit logs matching 7755:', allAuditRes.rows.length);
    console.log(JSON.stringify(allAuditRes.rows, null, 2));
  }

  await db.end();
})().catch(console.error);
`;

fs.writeFileSync('temp_inspect_7755.js', nodeScript);
try {
  execSync('scp -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no temp_inspect_7755.js admin@169.58.214.20:/home/admin/temp_inspect_7755.js');
  const output = execSync('ssh -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no admin@169.58.214.20 "docker exec -i hr-backend-server node < /home/admin/temp_inspect_7755.js"').toString();
  console.log(output);
} catch (e) {
  console.error(e.message);
  if (e.stdout) console.log(e.stdout.toString());
  if (e.stderr) console.error(e.stderr.toString());
} finally {
  if (fs.existsSync('temp_inspect_7755.js')) fs.unlinkSync('temp_inspect_7755.js');
}
