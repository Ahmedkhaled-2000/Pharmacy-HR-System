import dotenv from 'dotenv';
dotenv.config();
import pg from 'pg';
const { Client } = pg;

const conn = process.env.SUPABASE_POOLER_URL || process.env.DATABASE_URL;
const client = new Client({ connectionString: conn });

async function check() {
  await client.connect();
  const res = await client.query(`
    SELECT id, employee_id, employee_name, home_branch_name, target_branch_name, assignment_type, start_date, end_date, status, created_at, updated_at, recalled_at, recall_reason 
    FROM public.employee_secondments 
    ORDER BY created_at DESC LIMIT 10
  `);
  console.log('Secondments in public.employee_secondments:');
  console.log(JSON.stringify(res.rows, null, 2));

  const setRes = await client.query(`
    SELECT value->'secondments' as secs 
    FROM public.app_settings 
    WHERE key_name = 'pharmacy-tracker-data' 
    LIMIT 1
  `);
  console.log('\nSecondments in app_settings (pharmacy-tracker-data):');
  console.log(JSON.stringify(setRes.rows[0]?.secs, null, 2));

  await client.end();
}

check().catch(err => {
  console.error(err);
  process.exit(1);
});

