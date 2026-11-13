import pg from 'pg';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

const { Pool } = pg;
const useSsl = process.env.DB_SSL === 'true';

const connectionString = process.env.SUPABASE_POOLER_URL || process.env.DATABASE_URL ||
  (process.env.DB_HOST ? `postgresql://${process.env.DB_USER}:${encodeURIComponent(process.env.DB_PASS || '')}@${process.env.DB_HOST}:${process.env.DB_PORT || 5000}/${process.env.DB_NAME || 'postgres'}${useSsl ? '?sslmode=require' : ''}` : null);

const pool = new Pool({
  connectionString,
  ssl: useSsl ? { rejectUnauthorized: false } : false
});

async function run() {
  console.log('=== 1. SEARCH FOR ORDER BRN-BRAN-20261106-6492 ===');
  
  // Search in outstock_orders
  try {
    const orders = await pool.query(`
      SELECT * FROM public.outstock_orders 
      WHERE order_number ILIKE '%6492%' OR id::text ILIKE '%6492%'
    `);
    console.log(`outstock_orders found: ${orders.rows.length}`);
    if (orders.rows.length > 0) console.log(JSON.stringify(orders.rows, null, 2));
  } catch (e) {
    console.log('Error querying outstock_orders:', e.message);
  }

  // Search in inventory_transfers
  try {
    const transfers = await pool.query(`
      SELECT * FROM public.inventory_transfers 
      WHERE transfer_number ILIKE '%6492%' OR id::text ILIKE '%6492%'
    `);
    console.log(`inventory_transfers found: ${transfers.rows.length}`);
    if (transfers.rows.length > 0) console.log(JSON.stringify(transfers.rows, null, 2));
  } catch (e) {
    console.log('Error querying inventory_transfers:', e.message);
  }

  // Search in outstock_medication_requests
  try {
    const reqs = await pool.query(`
      SELECT * FROM public.outstock_medication_requests 
      WHERE request_number ILIKE '%6492%' OR id::text ILIKE '%6492%'
    `);
    console.log(`outstock_medication_requests found: ${reqs.rows.length}`);
    if (reqs.rows.length > 0) console.log(JSON.stringify(reqs.rows, null, 2));
  } catch (e) {
    console.log('Error querying outstock_medication_requests:', e.message);
  }

  // Search across all tables having column with 6492
  console.log('\n=== 2. GLOBAL SEARCH FOR 6492 IN DATABASE ===');
  const tableCols = await pool.query(`
    SELECT table_name, column_name 
    FROM information_schema.columns 
    WHERE table_schema = 'public' 
      AND (data_type ILIKE '%char%' OR data_type ILIKE '%text%')
      AND (table_name ILIKE '%stock%' OR table_name ILIKE '%order%' OR table_name ILIKE '%transfer%' OR table_name ILIKE '%inv%')
  `);

  for (const row of tableCols.rows) {
    try {
      const match = await pool.query(`
        SELECT "${row.column_name}" as val, * 
        FROM public."${row.table_name}" 
        WHERE "${row.column_name}"::text ILIKE '%6492%' 
        LIMIT 5
      `);
      if (match.rows.length > 0) {
        console.log(`-> MATCH in ${row.table_name}.${row.column_name}:`, match.rows);
      }
    } catch {}
  }

  console.log('\n=== 3. SEARCH FOR HELIXBROM / هليكسبروم ===');
  // In outstock_medications
  try {
    const meds = await pool.query(`
      SELECT id, trade_name, generic_name, dosage_form, public_price, barcode
      FROM public.outstock_medications
      WHERE trade_name ILIKE '%helixbrom%' OR trade_name ILIKE '%هليكسبروم%' OR generic_name ILIKE '%helixbrom%'
    `);
    console.log(`outstock_medications found: ${meds.rows.length}`);
    console.table(meds.rows);
  } catch (e) {
    console.log('Error querying outstock_medications:', e.message);
  }

  // Search in order items / transfer items
  try {
    const orderItems = await pool.query(`
      SELECT oi.*, o.order_number, o.status as order_status, o.created_at as order_created_at
      FROM public.outstock_order_items oi
      LEFT JOIN public.outstock_orders o ON o.id = oi.order_id
      WHERE oi.medication_name ILIKE '%helixbrom%' OR oi.medication_name ILIKE '%هليكسبروم%'
    `);
    console.log(`outstock_order_items found: ${orderItems.rows.length}`);
    if (orderItems.rows.length > 0) console.table(orderItems.rows);
  } catch (e) {
    console.log('Error querying outstock_order_items:', e.message);
  }

  try {
    const transItems = await pool.query(`
      SELECT ti.*, t.transfer_number, t.status as transfer_status, t.created_at as transfer_created_at
      FROM public.inventory_transfer_items ti
      LEFT JOIN public.inventory_transfers t ON t.id = ti.transfer_id
      WHERE ti.item_name ILIKE '%helixbrom%' OR ti.item_name ILIKE '%هليكسبروم%'
    `);
    console.log(`inventory_transfer_items found: ${transItems.rows.length}`);
    if (transItems.rows.length > 0) console.table(transItems.rows);
  } catch (e) {
    console.log('Error querying inventory_transfer_items:', e.message);
  }

  await pool.end();
}

run().catch(err => {
  console.error(err);
  process.exit(1);
});

