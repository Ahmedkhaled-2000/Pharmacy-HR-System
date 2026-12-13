const { Pool } = require('pg');

const pool = new Pool({
  host: process.env.POSTGRES_HOST || 'postgres',
  port: parseInt(process.env.POSTGRES_PORT || '5432', 10),
  user: process.env.POSTGRES_USER || 'postgres',
  password: process.env.POSTGRES_PASSWORD || 'postgres_hr_2026_super_secure',
  database: process.env.POSTGRES_DB || 'postgres'
});

async function healImages() {
  console.log('🩺 [Outstock Image Healing Engine]: Starting database image inspection...');

  // 1. Inspect and heal outstock_order_items with relative /api/ URLs
  const itemsRes = await pool.query(`
    SELECT id, order_id, medication_name, image_url
    FROM public.outstock_order_items
    WHERE image_url LIKE '/api/%' OR image_url LIKE '%/api/outstock/%'
  `);

  console.log(`🔍 Found ${itemsRes.rows.length} items with virtual relative image URLs.`);

  for (const item of itemsRes.rows) {
    let resolvedImage = null;
    const refMatch = item.image_url.match(/\/api\/outstock\/order-items\/([^/]+)\/image/);
    if (refMatch) {
      const refId = refMatch[1];
      const refCheck = await pool.query('SELECT image_url FROM public.outstock_order_items WHERE id = $1', [refId]);
      if (refCheck.rows[0]?.image_url && !refCheck.rows[0].image_url.startsWith('/api/')) {
        resolvedImage = refCheck.rows[0].image_url;
      }
    }

    if (!resolvedImage && item.order_id) {
      const ordCheck = await pool.query('SELECT medication_image_url FROM public.outstock_orders WHERE id = $1', [item.order_id]);
      if (ordCheck.rows[0]?.medication_image_url && !ordCheck.rows[0].medication_image_url.startsWith('/api/')) {
        resolvedImage = ordCheck.rows[0].medication_image_url;
      }
    }

    if (!resolvedImage && item.medication_name) {
      const catCheck = await pool.query(`
        SELECT image_url FROM public.outstock_medications
        WHERE (LOWER(trade_name_en) = LOWER($1) OR LOWER(trade_name_ar) = LOWER($1))
          AND image_url IS NOT NULL AND image_url <> '' AND image_url NOT LIKE '/api/%'
        LIMIT 1
      `, [item.medication_name.trim()]);
      if (catCheck.rows[0]?.image_url) {
        resolvedImage = catCheck.rows[0].image_url;
      }
    }

    await pool.query('UPDATE public.outstock_order_items SET image_url = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2', [resolvedImage, item.id]);
    console.log(`  -> Healed item ${item.id} (${item.medication_name}): image_url set to ${resolvedImage ? (resolvedImage.slice(0, 30) + '...') : 'NULL'}`);
  }

  // 2. Inspect and heal outstock_orders with relative /api/ URLs
  const ordersRes = await pool.query(`
    SELECT id, order_number, medication_image_url
    FROM public.outstock_orders
    WHERE medication_image_url LIKE '/api/%' OR medication_image_url LIKE '%/api/outstock/%'
  `);

  console.log(`🔍 Found ${ordersRes.rows.length} orders with virtual relative medication_image_url.`);

  for (const ord of ordersRes.rows) {
    let resolvedImage = null;
    const refMatch = ord.medication_image_url.match(/\/api\/outstock\/order-items\/([^/]+)\/image/);
    if (refMatch) {
      const refId = refMatch[1];
      const refCheck = await pool.query('SELECT image_url FROM public.outstock_order_items WHERE id = $1', [refId]);
      if (refCheck.rows[0]?.image_url && !refCheck.rows[0].image_url.startsWith('/api/')) {
        resolvedImage = refCheck.rows[0].image_url;
      }
    }

    if (!resolvedImage) {
      const itmCheck = await pool.query(`
        SELECT image_url FROM public.outstock_order_items
        WHERE order_id = $1 AND image_url IS NOT NULL AND image_url <> '' AND image_url NOT LIKE '/api/%'
        LIMIT 1
      `, [ord.id]);
      if (itmCheck.rows[0]?.image_url) {
        resolvedImage = itmCheck.rows[0].image_url;
      }
    }

    await pool.query('UPDATE public.outstock_orders SET medication_image_url = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2', [resolvedImage, ord.id]);
    console.log(`  -> Healed order ${ord.id} (#${ord.order_number}): medication_image_url set to ${resolvedImage ? (resolvedImage.slice(0, 30) + '...') : 'NULL'}`);
  }

  console.log('✅ [Outstock Image Healing Engine]: Completed successfully!');
  await pool.end();
}

healImages().catch((err) => {
  console.error('❌ Healing Failed:', err);
  process.exit(1);
});
