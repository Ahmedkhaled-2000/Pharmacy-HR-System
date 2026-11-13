const { execSync } = require('child_process');
const fs = require('fs');

const nodeScript = `
const { Client } = require('pg');
(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres:postgres_hr_2026_super_secure@postgres:5432/postgres' });
  await db.connect();
  
  const res = await db.query("SELECT value_data FROM public.app_settings WHERE key_name = 'pharmacy-tracker-data'");
  const data = res.rows[0].value_data;
  console.log('=== ORG SETTINGS ===');
  console.log('biometricWhatsAppAlerts:', JSON.stringify(data.orgSettings?.biometricWhatsAppAlerts, null, 2));
  console.log('workHoursPerDay:', data.orgSettings?.workHoursPerDay);

  await db.end();
})().catch(console.error);
`;

fs.writeFileSync('temp_check_org.js', nodeScript);
execSync('scp -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no temp_check_org.js admin@169.58.214.20:/home/admin/temp_check_org.js');
const output = execSync('ssh -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no admin@169.58.214.20 "docker exec -i hr-backend-server node < /home/admin/temp_check_org.js"').toString();
console.log(output);
fs.unlinkSync('temp_check_org.js');

