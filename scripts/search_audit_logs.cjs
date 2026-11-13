const { execSync } = require('child_process');
const fs = require('fs');

const script = `
const { Client } = require('pg');
(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres:postgres_hr_2026_super_secure@postgres:5432/postgres' });
  await db.connect();

  console.log('--- SEARCHING IN change_log & audit_logs for Taha and Neama on Nov 12 ---');
  try {
    const cl = await db.query(\`
      SELECT id, entity_name, entity_key, action, old_data, new_data, created_at 
      FROM public.change_log 
      WHERE (entity_key LIKE '%108%' OR entity_key LIKE '%emp_1789231533592%' OR entity_key LIKE '%1152%' OR entity_key LIKE '%emp_1789405811945_q0y1k%')
        AND created_at >= '2026-11-12 12:00:00'
      ORDER BY id ASC LIMIT 20
    \`);
    console.log('change_log matches:', cl.rows.length);
    console.table(cl.rows);
  } catch (e) {
    console.log('change_log error:', e.message);
  }

  try {
    const al = await db.query(\`
      SELECT id, action, details, created_at 
      FROM public.audit_logs 
      WHERE created_at >= '2026-11-12 14:00:00'
        AND (details::text LIKE '%طه%' OR details::text LIKE '%نعمه%' OR details::text LIKE '%108%' OR details::text LIKE '%1152%')
      ORDER BY id ASC LIMIT 20
    \`);
    console.log('audit_logs matches:', al.rows.length);
    console.table(al.rows);
  } catch (e) {
    console.log('audit_logs error:', e.message);
  }

  await db.end();
})();
`;

fs.writeFileSync('temp_search_logs.cjs', script);

try {
  execSync('scp -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no temp_search_logs.cjs admin@169.58.214.20:/home/admin/temp_search_logs.cjs');
  const out = execSync('ssh -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no admin@169.58.214.20 "docker cp /home/admin/temp_search_logs.cjs hr-backend-server:/app/temp_search_logs.cjs && docker exec hr-backend-server node /app/temp_search_logs.cjs && docker exec hr-backend-server rm /app/temp_search_logs.cjs"').toString();
  console.log(out);
} finally {
  if (fs.existsSync('temp_search_logs.cjs')) fs.unlinkSync('temp_search_logs.cjs');
}

