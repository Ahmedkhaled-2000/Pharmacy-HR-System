/**
 * server/outstock-rollup-engine.js
 * ══════════════════════════════════════════════════════════════════════════════
 * محرك هيكلة البيانات والتجميع المسبق فائق السرعة (Rollup & Materialized Engine)
 * - جدول outstock_daily_rollup (ملخص يومي لكل فرع ونوع طلب: customer / branch)
 * - أعمدة محسوبة ومفهرسة وقت الكتابة (Write-Time Materialization)
 * - حساب التكلفة وSLA مرة واحدة عند التعديل بدلاً من مسح آلاف السجلات عند القراءة
 * - آمن 100% للبيانات التاريخية (Additive Only — لا يمسح أو يحذف أي سجل قديم)
 * ══════════════════════════════════════════════════════════════════════════════
 */

import { getEgyptParts } from './egypt-time.js';

const CAIRO_SLA_FMT = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Africa/Cairo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false
});

function toCairoWallClockDate(dateInput) {
  const dt = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (Number.isNaN(dt.getTime())) return new Date(NaN);
  try {
    const parts = {};
    for (const p of CAIRO_SLA_FMT.formatToParts(dt)) {
      parts[p.type] = p.value;
    }
    const h = Number(parts.hour) === 24 ? 0 : Number(parts.hour);
    return new Date(Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), h, Number(parts.minute), Number(parts.second)));
  } catch {
    return dt;
  }
}

export function calculateNetBusinessMinutesFast(startDate, endDate, customConfig = {}) {
  const config = {
    excludedDays: [5],
    workStartHour: 9,
    workStartMinute: 0,
    workEndHour: 18,
    workEndMinute: 0,
    useWorkingHoursOnly: true,
    ...(customConfig || {})
  };
  const rawStart = new Date(startDate);
  const rawEnd = endDate ? new Date(endDate) : new Date();
  if (Number.isNaN(rawStart.getTime()) || Number.isNaN(rawEnd.getTime()) || rawStart >= rawEnd) return 0;
  if (!config.useWorkingHoursOnly) {
    return Math.max(1, Math.round((rawEnd.getTime() - rawStart.getTime()) / 60000));
  }

  const excludedDays = Array.isArray(config.excludedDays) ? config.excludedDays : [5];
  const startMinDay = (config.workStartHour ?? 9) * 60 + (config.workStartMinute ?? 0);
  const endMinDay = (config.workEndHour ?? 18) * 60 + (config.workEndMinute ?? 0);
  const isFullDay = endMinDay <= startMinDay;
  const dailyWorkMins = isFullDay ? 1440 : (endMinDay - startMinDay);

  let current = toCairoWallClockDate(rawStart);
  const end = toCairoWallClockDate(rawEnd);
  let totalNetMinutes = 0;

  const diffDays = Math.floor((end.getTime() - current.getTime()) / 86400000);
  if (diffDays >= 14) {
    const fullWeeks = Math.floor((diffDays - 2) / 7);
    if (fullWeeks > 0) {
      const workDaysPerWeek = Math.max(0, 7 - excludedDays.length);
      totalNetMinutes += fullWeeks * workDaysPerWeek * dailyWorkMins;
      current.setUTCDate(current.getUTCDate() + fullWeeks * 7);
    }
  }

  let guard = 0;
  while (current < end && guard < 400) {
    guard++;
    const dow = current.getUTCDay();
    if (excludedDays.includes(dow)) {
      const nextDay = new Date(current);
      nextDay.setUTCDate(nextDay.getUTCDate() + 1);
      nextDay.setUTCHours(0, 0, 0, 0);
      current = nextDay < end ? nextDay : new Date(end);
      continue;
    }
    if (isFullDay) {
      const nextDay = new Date(current);
      nextDay.setUTCDate(nextDay.getUTCDate() + 1);
      nextDay.setUTCHours(0, 0, 0, 0);
      const stepEnd = nextDay < end ? nextDay : end;
      totalNetMinutes += Math.round((stepEnd.getTime() - current.getTime()) / 60000);
      current = stepEnd;
      continue;
    }
    const curMinDay = current.getUTCHours() * 60 + current.getUTCMinutes();
    if (curMinDay < startMinDay) {
      current.setUTCHours(config.workStartHour ?? 9, config.workStartMinute ?? 0, 0, 0);
      if (current >= end) break;
    } else if (curMinDay >= endMinDay) {
      const nextDay = new Date(current);
      nextDay.setUTCDate(nextDay.getUTCDate() + 1);
      nextDay.setUTCHours(config.workStartHour ?? 9, config.workStartMinute ?? 0, 0, 0);
      current = nextDay < end ? nextDay : new Date(end);
    } else {
      const endToday = new Date(current);
      endToday.setUTCHours(config.workEndHour ?? 18, config.workEndMinute ?? 0, 0, 0);
      const stepEnd = endToday < end ? endToday : end;
      totalNetMinutes += Math.round((stepEnd.getTime() - current.getTime()) / 60000);
      current = stepEnd;
      if (current.getTime() === endToday.getTime()) {
        current.setUTCDate(current.getUTCDate() + 1);
        current.setUTCHours(config.workStartHour ?? 9, config.workStartMinute ?? 0, 0, 0);
      }
    }
  }
  return Math.max(1, totalNetMinutes);
}

/**
 * إنشاء جدول التجميع المسبق اليومي والأعمدة المحسوبة والفهارس الإضافية بشكل غير تدميري
 */
export async function ensureOutstockRollupAndPerfSchema(db) {
  if (!db) return;

  // 1. جدول التجميع اليومي المسبق (بتجزئة اليوم بتوقيت القاهرة، الفرع، ونوع الطلب)
  await db.query(`
    CREATE TABLE IF NOT EXISTS public.outstock_daily_rollup (
      stat_date             DATE NOT NULL,
      branch_id             VARCHAR(50) NOT NULL,
      order_type            VARCHAR(20) NOT NULL DEFAULT 'customer',
      orders_created        INT NOT NULL DEFAULT 0,
      orders_delivered      INT NOT NULL DEFAULT 0,
      orders_active         INT NOT NULL DEFAULT 0,
      items_created         INT NOT NULL DEFAULT 0,
      items_available       INT NOT NULL DEFAULT 0,
      items_unavailable     INT NOT NULL DEFAULT 0,
      items_pending         INT NOT NULL DEFAULT 0,
      items_in_preparation  INT NOT NULL DEFAULT 0,
      items_delivered       INT NOT NULL DEFAULT 0,
      delivered_sales       NUMERIC(14, 2) NOT NULL DEFAULT 0,
      delivered_cost        NUMERIC(14, 2) NOT NULL DEFAULT 0,
      cost_covered_sales    NUMERIC(14, 2) NOT NULL DEFAULT 0,
      delivered_discounts   NUMERIC(14, 2) NOT NULL DEFAULT 0,
      active_deposits       NUMERIC(14, 2) NOT NULL DEFAULT 0,
      pending_remaining     NUMERIC(14, 2) NOT NULL DEFAULT 0,
      pending_pipeline      NUMERIC(14, 2) NOT NULL DEFAULT 0,
      lost_revenue          NUMERIC(14, 2) NOT NULL DEFAULT 0,
      lost_items_count      INT NOT NULL DEFAULT 0,
      approved_returns      NUMERIC(14, 2) NOT NULL DEFAULT 0,
      approved_returns_count INT NOT NULL DEFAULT 0,
      zero_amount_delivered INT NOT NULL DEFAULT 0,
      updated_at            TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (stat_date, branch_id, order_type)
    );
    CREATE INDEX IF NOT EXISTS idx_daily_rollup_lookup
      ON public.outstock_daily_rollup (stat_date DESC, order_type, branch_id);
  `);

  // 2. أعمدة محسوبة وقت الكتابة لتسريع الاستعلامات المالية وSLA والأرشيف (Additive Only)
  await db.query(`
    ALTER TABLE public.outstock_orders ADD COLUMN IF NOT EXISTS realized_amount NUMERIC(12, 2) NULL;
    ALTER TABLE public.outstock_orders ADD COLUMN IF NOT EXISTS cairo_created_date DATE NULL;
    ALTER TABLE public.outstock_orders ADD COLUMN IF NOT EXISTS cairo_delivered_date DATE NULL;

    ALTER TABLE public.outstock_order_items ADD COLUMN IF NOT EXISTS unit_cost_snapshot NUMERIC(10, 2) NULL;
    ALTER TABLE public.outstock_order_items ADD COLUMN IF NOT EXISTS prep_business_minutes INT NULL;
    ALTER TABLE public.outstock_order_items ADD COLUMN IF NOT EXISTS final_business_minutes INT NULL;
    ALTER TABLE public.outstock_order_items ADD COLUMN IF NOT EXISTS prep_to_final_minutes INT NULL;
    ALTER TABLE public.outstock_order_items ADD COLUMN IF NOT EXISTS sla_bucket VARCHAR(20) NULL;
    ALTER TABLE public.outstock_order_items ADD COLUMN IF NOT EXISTS last_supplier_name VARCHAR(200) NULL;

    ALTER TABLE public.outstock_deficiencies ADD COLUMN IF NOT EXISTS order_type VARCHAR(30) DEFAULT 'customer';
  `);

  // 2.ب أعمدة مُولَّدة تلقائياً للأسماء المطبعة (PostgreSQL 12+) في كتلة مستقلة آمنة
  try {
    await db.query(`
      ALTER TABLE public.outstock_order_items ADD COLUMN IF NOT EXISTS med_name_norm VARCHAR(255) GENERATED ALWAYS AS (LOWER(TRIM(medication_name))) STORED;
      ALTER TABLE public.outstock_deficiencies ADD COLUMN IF NOT EXISTS med_name_norm VARCHAR(255) GENERATED ALWAYS AS (LOWER(TRIM(medication_name))) STORED;
      ALTER TABLE public.outstock_branch_stock ADD COLUMN IF NOT EXISTS med_name_norm VARCHAR(255) GENERATED ALWAYS AS (LOWER(TRIM(medication_name))) STORED;
    `);
  } catch (genErr) {
    console.warn('⚠️ [Outstock Generated Cols Warn]:', genErr.message);
  }

  // 3. فهارس مركبة وجزئية عالية الأداء
  try {
    await db.query(`
      CREATE INDEX IF NOT EXISTS idx_defic_orig_item_status
        ON public.outstock_deficiencies (original_item_id, status)
        WHERE original_item_id IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_defic_order_type
        ON public.outstock_deficiencies (order_type, status, branch_id);
      CREATE INDEX IF NOT EXISTS idx_orders_type_created
        ON public.outstock_orders (COALESCE(order_type, 'customer'), branch_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_orders_type_deliv
        ON public.outstock_orders (COALESCE(order_type, 'customer'), delivered_at DESC, branch_id)
        WHERE order_status IN ('delivered', 'partially_delivered');
      CREATE INDEX IF NOT EXISTS idx_orders_cairo_deliv_date
        ON public.outstock_orders (cairo_delivered_date DESC, branch_id)
        WHERE cairo_delivered_date IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_orders_cairo_created_date
        ON public.outstock_orders (cairo_created_date DESC, branch_id)
        WHERE cairo_created_date IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_items_order_status_type
        ON public.outstock_order_items (order_id, item_status, item_type)
        INCLUDE (medication_name, quantity, unit_price, total_price)
        WHERE COALESCE(pruned_from_bill, false) = false;
      CREATE INDEX IF NOT EXISTS idx_items_sla_bucket
        ON public.outstock_order_items (sla_bucket, item_status, sent_to_procurement_at DESC)
        WHERE COALESCE(pruned_from_bill, false) = false;
      CREATE INDEX IF NOT EXISTS idx_orders_receiver_cust
        ON public.outstock_orders (order_receiver_code, created_at DESC)
        WHERE COALESCE(order_type, 'customer') <> 'branch';
      CREATE INDEX IF NOT EXISTS idx_inv_items_med_norm
        ON public.outstock_supplier_invoice_items (LOWER(TRIM(medication_name)), invoice_id);
    `);
  } catch (idxErr) {
    console.warn('⚠️ [Outstock Rollup Index Warn]:', idxErr.message);
  }

  try {
    await db.query(`
      CREATE INDEX IF NOT EXISTS idx_items_med_name_norm ON public.outstock_order_items (med_name_norm, order_id);
      CREATE INDEX IF NOT EXISTS idx_defic_med_name_norm ON public.outstock_deficiencies (med_name_norm, status);
    `);
  } catch { /* fallback if generated columns unsupported */ }
}

/**
 * تعبئة آمنة للبيانات المفقودة فقط (Non-Destructive Backfill) + بناء Rollup بالخلفية
 */
export async function runSafeHistoricalBackfillAndRollupWarmup(db) {
  if (!db) return;
  try {
    // 1. ربط نوع الطلب في جدول النواقص من الطلب الأصلي (دون مسح أي سجل)
    await db.query(`
      UPDATE public.outstock_deficiencies d
      SET order_type = COALESCE(o.order_type, 'customer')
      FROM public.outstock_orders o
      WHERE d.original_order_id = o.id
        AND (d.order_type IS NULL OR d.order_type <> COALESCE(o.order_type, 'customer'))
    `);

    // 2. استكمال تاريخ التسليم المفقود للطلبات المسلمة فقط
    await db.query(`
      UPDATE public.outstock_orders
      SET delivered_at = COALESCE(updated_at, created_at)
      WHERE order_status IN ('delivered', 'partially_delivered')
        AND delivered_at IS NULL
    `);

    // 3. تعبئة التواريخ المطبعة بتوقيت القاهرة للحقول الفارغة فقط
    await db.query(`
      UPDATE public.outstock_orders
      SET cairo_created_date = (created_at AT TIME ZONE 'Africa/Cairo')::date,
          cairo_delivered_date = CASE
            WHEN delivered_at IS NOT NULL THEN (delivered_at AT TIME ZONE 'Africa/Cairo')::date
            WHEN order_status IN ('delivered', 'partially_delivered') THEN (COALESCE(updated_at, created_at) AT TIME ZONE 'Africa/Cairo')::date
            ELSE NULL
          END
      WHERE cairo_created_date IS NULL
         OR (order_status IN ('delivered', 'partially_delivered') AND cairo_delivered_date IS NULL)
    `);

    // 4. تعبئة المبلغ المحقق الفعلي (realized_amount) للطلبات المسلمة التي لم يُحسب لها بعد
    await db.query(`
      UPDATE public.outstock_orders o
      SET realized_amount = CASE
        WHEN o.order_status = 'partially_delivered' THEN
          GREATEST(
            COALESCE((SELECT SUM(i.total_price) FROM public.outstock_order_items i WHERE i.order_id = o.id AND i.item_status = 'delivered' AND COALESCE(i.pruned_from_bill, false) = false), 0),
            COALESCE((SELECT SUM(GREATEST(COALESCE(s.total_order_amount, 0), COALESCE(s.advance_deposit, 0) + COALESCE(s.remaining_collected, 0))) FROM public.outstock_branch_sales s WHERE s.order_id = o.id), 0)
          )
        ELSE
          CASE
            WHEN COALESCE(o.net_amount, 0) > 0 THEN o.net_amount
            ELSE GREATEST(
              COALESCE((SELECT SUM(i.total_price) FROM public.outstock_order_items i WHERE i.order_id = o.id AND i.item_status = 'delivered' AND COALESCE(i.pruned_from_bill, false) = false), 0),
              COALESCE((SELECT SUM(GREATEST(COALESCE(s.total_order_amount, 0), COALESCE(s.advance_deposit, 0) + COALESCE(s.remaining_collected, 0))) FROM public.outstock_branch_sales s WHERE s.order_id = o.id), 0)
            )
          END
      END
      WHERE o.order_status IN ('delivered', 'partially_delivered')
        AND o.realized_amount IS NULL
    `);

    // 5. تعبئة لقطة التكلفة (unit_cost_snapshot) للأصناف المسلمة الفارغة فقط على دفعات سريعة
    await db.query(`
      WITH target_items AS (
        SELECT i.id, i.medication_id, i.medication_name, i.unit_type, i.unit_price
        FROM public.outstock_order_items i
        WHERE i.item_status = 'delivered'
          AND i.unit_cost_snapshot IS NULL
        LIMIT 2500
      ),
      matched AS (
        SELECT
          ti.id,
          COALESCE((
            SELECT
              CASE
                WHEN COALESCE(m.last_cost_price, 0) > 0 THEN
                  CASE WHEN LOWER(COALESCE(ti.unit_type, 'pack')) = 'strip' THEN m.last_cost_price / GREATEST(1, COALESCE(m.pack_size, 1)) ELSE m.last_cost_price END
                WHEN COALESCE(m.avg_cost_price, 0) > 0 THEN
                  CASE WHEN LOWER(COALESCE(ti.unit_type, 'pack')) = 'strip' THEN m.avg_cost_price / GREATEST(1, COALESCE(m.pack_size, 1)) ELSE m.avg_cost_price END
                WHEN COALESCE(m.discount_percent, 0) > 0 THEN
                  COALESCE(ti.unit_price, 0) * (1 - LEAST(99, m.discount_percent) / 100.0)
                ELSE 0
              END
            FROM public.outstock_medications m
            WHERE (ti.medication_id IS NOT NULL AND m.id = ti.medication_id)
               OR LOWER(TRIM(m.trade_name_en)) = LOWER(TRIM(ti.medication_name))
               OR LOWER(TRIM(m.trade_name_ar)) = LOWER(TRIM(ti.medication_name))
            LIMIT 1
          ), 0) AS calc_cost
        FROM target_items ti
      )
      UPDATE public.outstock_order_items i
      SET unit_cost_snapshot = ROUND(m.calc_cost::numeric, 2)
      FROM matched m
      WHERE i.id = m.id
    `);

    // 6. تعبئة SLA المحسوب مسبقاً للبنود المحسومة التي تفتقد prep_business_minutes / final_business_minutes
    await syncMissingItemSlaSnapshots(db, 1500);

    // 7. بناء جدول التجميع اليومي لأي تواريخ غير موجودة في outstock_daily_rollup
    await ensureMissingDailyRollups(db);
  } catch (err) {
    console.warn('⚠️ [Outstock Safe Backfill Warn]:', err.message);
  }
}

/**
 * قراءة إعدادات SLA وساعات العمل بتوقيت القاهرة
 */
export async function loadSlaConfigFromDb(db) {
  let slaBuckets = { fastMinutes: 360, standardMinutes: 720, lateMinutes: 1440 };
  let workingHoursConfig = { excludedDays: [5], workStartHour: 9, workStartMinute: 0, workEndHour: 18, workEndMinute: 0, useWorkingHoursOnly: true };
  try {
    const cfgRes = await db.query("SELECT setting_value FROM public.outstock_settings WHERE setting_key = 'general_settings' LIMIT 1");
    const cfg = cfgRes.rows[0]?.setting_value || {};
    if (cfg.speedSlaBuckets) slaBuckets = { ...slaBuckets, ...cfg.speedSlaBuckets };
    if (cfg.procurementSlaWorkingHours || cfg.procurement_sla_working_hours) {
      workingHoursConfig = { ...workingHoursConfig, ...(cfg.procurementSlaWorkingHours || cfg.procurement_sla_working_hours) };
    }
  } catch { /* fallback defaults */ }
  return { slaBuckets, workingHoursConfig };
}

/**
 * حساب وتثبيت أعمدة SLA لبنود محددة (أو البنود المحسومة الناقصة) وقت الكتابة
 */
export async function syncItemSlaSnapshots(db, itemIds = []) {
  if (!db || !Array.isArray(itemIds) || itemIds.length === 0) return;
  try {
    const { slaBuckets, workingHoursConfig } = await loadSlaConfigFromDb(db);
    const fastLimit = Number(slaBuckets.fastMinutes || 360);
    const stdLimit = Number(slaBuckets.standardMinutes || 720);
    const lateLimit = Number(slaBuckets.lateMinutes || 1440);

    const res = await db.query(`
      SELECT
        i.id,
        i.item_status,
        COALESCE(i.sent_to_procurement_at, o.sent_to_procurement_at, o.created_at) AS sent_at,
        i.in_preparation_at,
        COALESCE(i.final_decision_at, CASE WHEN LOWER(COALESCE(i.item_status, '')) NOT IN ('pending', 'pending_procurement', 'in_preparation') THEN i.procurement_replied_at ELSE NULL END) AS final_at
      FROM public.outstock_order_items i
      JOIN public.outstock_orders o ON i.order_id = o.id
      WHERE i.id = ANY($1::text[])
    `, [itemIds]);

    for (const r of res.rows) {
      const sentAt = r.sent_at ? new Date(r.sent_at) : null;
      const inPrepAt = r.in_preparation_at ? new Date(r.in_preparation_at) : null;
      const finalAt = r.final_at ? new Date(r.final_at) : null;
      const st = String(r.item_status || '').toLowerCase();

      const prepMin = (sentAt && inPrepAt) ? calculateNetBusinessMinutesFast(sentAt, inPrepAt, workingHoursConfig) : null;
      const finalMin = (sentAt && finalAt) ? calculateNetBusinessMinutesFast(sentAt, finalAt, workingHoursConfig) : null;
      const p2fMin = (inPrepAt && finalAt) ? calculateNetBusinessMinutesFast(inPrepAt, finalAt, workingHoursConfig) : null;

      let bucket = 'pending';
      if (finalAt && finalMin !== null) {
        if (finalMin <= fastLimit) bucket = 'fast';
        else if (finalMin <= stdLimit) bucket = 'standard';
        else if (finalMin <= lateLimit) bucket = 'late';
        else bucket = 'critical';
      } else if (st === 'in_preparation') {
        bucket = 'in_preparation';
      }

      await db.query(`
        UPDATE public.outstock_order_items
        SET prep_business_minutes = $1,
            final_business_minutes = $2,
            prep_to_final_minutes = $3,
            sla_bucket = $4
        WHERE id = $5
      `, [prepMin, finalMin, p2fMin, bucket, r.id]);
    }
  } catch (err) {
    console.warn('⚠️ [Sync Item SLA Snapshot Warn]:', err.message);
  }
}

export async function syncMissingItemSlaSnapshots(db, limit = 1500) {
  if (!db) return;
  try {
    const res = await db.query(`
      SELECT id
      FROM public.outstock_order_items
      WHERE sla_bucket IS NULL
        AND COALESCE(pruned_from_bill, false) = false
      ORDER BY created_at DESC
      LIMIT $1
    `, [limit]);
    if (res.rows.length > 0) {
      await syncItemSlaSnapshots(db, res.rows.map((r) => r.id));
    }
  } catch (err) {
    console.warn('⚠️ [Missing SLA Snapshots Warn]:', err.message);
  }
}

/**
 * تحديث الحقول المحسوبة على الطلب وبنوده عند أي عملية كتابة (إنشاء / تسليم / تعديل / مرتجع)
 */
export async function syncOrderAndItemsMaterializedState(db, orderId) {
  if (!db || !orderId) return;
  try {
    await db.query(`
      UPDATE public.outstock_orders o
      SET cairo_created_date = COALESCE(o.cairo_created_date, (o.created_at AT TIME ZONE 'Africa/Cairo')::date),
          cairo_delivered_date = CASE
            WHEN o.delivered_at IS NOT NULL THEN (o.delivered_at AT TIME ZONE 'Africa/Cairo')::date
            WHEN o.order_status IN ('delivered', 'partially_delivered') THEN (COALESCE(o.updated_at, o.created_at) AT TIME ZONE 'Africa/Cairo')::date
            ELSE o.cairo_delivered_date
          END,
          realized_amount = CASE
            WHEN o.order_status = 'partially_delivered' THEN
              GREATEST(
                COALESCE((SELECT SUM(i.total_price) FROM public.outstock_order_items i WHERE i.order_id = o.id AND i.item_status = 'delivered' AND COALESCE(i.pruned_from_bill, false) = false), 0),
                COALESCE((SELECT SUM(GREATEST(COALESCE(s.total_order_amount, 0), COALESCE(s.advance_deposit, 0) + COALESCE(s.remaining_collected, 0))) FROM public.outstock_branch_sales s WHERE s.order_id = o.id), 0)
              )
            WHEN o.order_status = 'delivered' THEN
              CASE
                WHEN COALESCE(o.net_amount, 0) > 0 THEN o.net_amount
                ELSE GREATEST(
                  COALESCE((SELECT SUM(i.total_price) FROM public.outstock_order_items i WHERE i.order_id = o.id AND i.item_status = 'delivered' AND COALESCE(i.pruned_from_bill, false) = false), 0),
                  COALESCE((SELECT SUM(GREATEST(COALESCE(s.total_order_amount, 0), COALESCE(s.advance_deposit, 0) + COALESCE(s.remaining_collected, 0))) FROM public.outstock_branch_sales s WHERE s.order_id = o.id), 0)
                )
              END
            ELSE 0
          END
      WHERE o.id = $1
    `, [orderId]);

    // تحديث تكلفة البنود التي لم تُحسب بعد
    await db.query(`
      UPDATE public.outstock_order_items i
      SET unit_cost_snapshot = COALESCE((
        SELECT ROUND((
          CASE
            WHEN COALESCE(m.last_cost_price, 0) > 0 THEN
              CASE WHEN LOWER(COALESCE(i.unit_type, 'pack')) = 'strip' THEN m.last_cost_price / GREATEST(1, COALESCE(m.pack_size, 1)) ELSE m.last_cost_price END
            WHEN COALESCE(m.avg_cost_price, 0) > 0 THEN
              CASE WHEN LOWER(COALESCE(i.unit_type, 'pack')) = 'strip' THEN m.avg_cost_price / GREATEST(1, COALESCE(m.pack_size, 1)) ELSE m.avg_cost_price END
            WHEN COALESCE(m.discount_percent, 0) > 0 THEN
              COALESCE(i.unit_price, 0) * (1 - LEAST(99, m.discount_percent) / 100.0)
            ELSE 0
          END)::numeric, 2)
        FROM public.outstock_medications m
        WHERE (i.medication_id IS NOT NULL AND m.id = i.medication_id)
           OR LOWER(TRIM(m.trade_name_en)) = LOWER(TRIM(i.medication_name))
           OR LOWER(TRIM(m.trade_name_ar)) = LOWER(TRIM(i.medication_name))
        LIMIT 1
      ), 0)
      WHERE i.order_id = $1 AND i.unit_cost_snapshot IS NULL
    `, [orderId]);

    const itRes = await db.query('SELECT id FROM public.outstock_order_items WHERE order_id = $1', [orderId]);
    if (itRes.rows.length > 0) {
      await syncItemSlaSnapshots(db, itRes.rows.map((r) => r.id));
    }
  } catch (err) {
    console.warn('⚠️ [Sync Order Materialized State Warn]:', err.message);
  }
}

/**
 * إعادة احتساب جدول التجميع اليومي لتواريخ محددة (Upsert ذري — لا يحذف السجلات القديمة)
 */
export async function recomputeDailyRollupForDates(db, dateStrings = []) {
  if (!db || !Array.isArray(dateStrings) || dateStrings.length === 0) return;
  const cleanDates = Array.from(new Set(
    dateStrings
      .map((d) => String(d || '').slice(0, 10))
      .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
  ));
  if (cleanDates.length === 0) return;

  await db.query(`
    WITH target_dates AS (
      SELECT UNNEST($1::date[]) AS stat_date
    ),
    ord_created AS (
      SELECT
        COALESCE(o.cairo_created_date, (o.created_at AT TIME ZONE 'Africa/Cairo')::date) AS stat_date,
        o.branch_id,
        COALESCE(NULLIF(LOWER(TRIM(o.order_type)), ''), 'customer') AS order_type,
        COUNT(*)::int AS orders_created,
        COUNT(*) FILTER (WHERE o.order_status IN ('pending_procurement', 'in_preparation', 'partially_restocked', 'ready_for_pickup', 'partially_delivered'))::int AS orders_active,
        COALESCE(SUM(o.paid_amount) FILTER (WHERE o.order_status IN ('pending_procurement', 'in_preparation', 'partially_restocked', 'ready_for_pickup', 'partially_delivered')), 0) AS active_deposits,
        COALESCE(SUM(o.remaining_amount) FILTER (WHERE o.order_status IN ('pending_procurement', 'in_preparation', 'partially_restocked', 'ready_for_pickup', 'partially_delivered')), 0) AS pending_remaining,
        COALESCE(SUM(
          CASE
            WHEN o.order_status = 'partially_delivered' THEN GREATEST(COALESCE(o.paid_amount, 0) + COALESCE(o.remaining_amount, 0), 0)
            WHEN o.order_status IN ('pending_procurement', 'in_preparation', 'partially_restocked', 'ready_for_pickup') THEN COALESCE(o.net_amount, 0)
            ELSE 0
          END
        ), 0) AS pending_pipeline
      FROM public.outstock_orders o
      JOIN target_dates td ON COALESCE(o.cairo_created_date, (o.created_at AT TIME ZONE 'Africa/Cairo')::date) = td.stat_date
      GROUP BY 1, 2, 3
    ),
    ord_delivered AS (
      SELECT
        COALESCE(o.cairo_delivered_date, (COALESCE(o.delivered_at, o.created_at) AT TIME ZONE 'Africa/Cairo')::date) AS stat_date,
        o.branch_id,
        COALESCE(NULLIF(LOWER(TRIM(o.order_type)), ''), 'customer') AS order_type,
        COUNT(*)::int AS orders_delivered,
        COALESCE(SUM(COALESCE(o.realized_amount, o.net_amount, 0)), 0) AS delivered_sales,
        COALESCE(SUM(COALESCE(o.discount_value, GREATEST(0, COALESCE(o.total_amount, 0) - COALESCE(o.net_amount, 0)))), 0) AS delivered_discounts,
        COUNT(*) FILTER (WHERE COALESCE(o.realized_amount, o.net_amount, 0) <= 0)::int AS zero_amount_delivered
      FROM public.outstock_orders o
      JOIN target_dates td ON COALESCE(o.cairo_delivered_date, (COALESCE(o.delivered_at, o.created_at) AT TIME ZONE 'Africa/Cairo')::date) = td.stat_date
      WHERE o.order_status IN ('delivered', 'partially_delivered')
      GROUP BY 1, 2, 3
    ),
    itm_created AS (
      SELECT
        COALESCE(o.cairo_created_date, (o.created_at AT TIME ZONE 'Africa/Cairo')::date) AS stat_date,
        o.branch_id,
        COALESCE(NULLIF(LOWER(TRIM(o.order_type)), ''), 'customer') AS order_type,
        COUNT(i.id) FILTER (WHERE i.item_status <> 'cancelled_by_customer')::int AS items_created,
        COUNT(i.id) FILTER (WHERE i.item_status IN ('available_by_procurement', 'available', 'ready_for_pickup', 'delivered'))::int AS items_available,
        COUNT(i.id) FILTER (WHERE i.item_status IN ('unavailable', 'unavailable_in_market'))::int AS items_unavailable,
        COUNT(i.id) FILTER (WHERE i.item_status IN ('pending', 'pending_procurement'))::int AS items_pending,
        COUNT(i.id) FILTER (WHERE i.item_status = 'in_preparation')::int AS items_in_preparation,
        COALESCE(SUM(i.total_price) FILTER (WHERE i.item_status IN ('unavailable', 'unavailable_in_market') OR o.order_status = 'cancelled'), 0) AS lost_revenue,
        COUNT(DISTINCT i.id) FILTER (WHERE i.item_status IN ('unavailable', 'unavailable_in_market') OR o.order_status = 'cancelled')::int AS lost_items_count
      FROM public.outstock_order_items i
      JOIN public.outstock_orders o ON i.order_id = o.id
      JOIN target_dates td ON COALESCE(o.cairo_created_date, (o.created_at AT TIME ZONE 'Africa/Cairo')::date) = td.stat_date
      GROUP BY 1, 2, 3
    ),
    itm_delivered AS (
      SELECT
        COALESCE(o.cairo_delivered_date, (COALESCE(o.delivered_at, o.created_at) AT TIME ZONE 'Africa/Cairo')::date) AS stat_date,
        o.branch_id,
        COALESCE(NULLIF(LOWER(TRIM(o.order_type)), ''), 'customer') AS order_type,
        COUNT(i.id)::int AS items_delivered,
        COALESCE(SUM(i.quantity * COALESCE(i.unit_cost_snapshot, 0)), 0) AS delivered_cost,
        COALESCE(SUM(CASE WHEN COALESCE(i.unit_cost_snapshot, 0) > 0 THEN i.total_price ELSE 0 END), 0) AS cost_covered_sales
      FROM public.outstock_order_items i
      JOIN public.outstock_orders o ON i.order_id = o.id
      JOIN target_dates td ON COALESCE(o.cairo_delivered_date, (COALESCE(o.delivered_at, o.created_at) AT TIME ZONE 'Africa/Cairo')::date) = td.stat_date
      WHERE o.order_status IN ('delivered', 'partially_delivered')
        AND i.item_status = 'delivered'
      GROUP BY 1, 2, 3
    ),
    ret_approved AS (
      SELECT
        (COALESCE(r.procurement_replied_at, r.updated_at, r.created_at) AT TIME ZONE 'Africa/Cairo')::date AS stat_date,
        r.branch_id,
        COALESCE(NULLIF(LOWER(TRIM(o.order_type)), ''), 'customer') AS order_type,
        COALESCE(SUM(r.total_refund_amount), 0) AS approved_returns,
        COUNT(*)::int AS approved_returns_count
      FROM public.outstock_order_returns r
      LEFT JOIN public.outstock_orders o ON r.order_id = o.id
      JOIN target_dates td ON (COALESCE(r.procurement_replied_at, r.updated_at, r.created_at) AT TIME ZONE 'Africa/Cairo')::date = td.stat_date
      WHERE r.status = 'approved'
      GROUP BY 1, 2, 3
    ),
    all_keys AS (
      SELECT stat_date, branch_id, order_type FROM ord_created
      UNION
      SELECT stat_date, branch_id, order_type FROM ord_delivered
      UNION
      SELECT stat_date, branch_id, order_type FROM itm_created
      UNION
      SELECT stat_date, branch_id, order_type FROM itm_delivered
      UNION
      SELECT stat_date, branch_id, order_type FROM ret_approved
    )
    INSERT INTO public.outstock_daily_rollup (
      stat_date, branch_id, order_type,
      orders_created, orders_delivered, orders_active,
      items_created, items_available, items_unavailable, items_pending, items_in_preparation, items_delivered,
      delivered_sales, delivered_cost, cost_covered_sales, delivered_discounts,
      active_deposits, pending_remaining, pending_pipeline,
      lost_revenue, lost_items_count, approved_returns, approved_returns_count, zero_amount_delivered,
      updated_at
    )
    SELECT
      k.stat_date,
      k.branch_id,
      k.order_type,
      COALESCE(oc.orders_created, 0),
      COALESCE(od.orders_delivered, 0),
      COALESCE(oc.orders_active, 0),
      COALESCE(ic.items_created, 0),
      COALESCE(ic.items_available, 0),
      COALESCE(ic.items_unavailable, 0),
      COALESCE(ic.items_pending, 0),
      COALESCE(ic.items_in_preparation, 0),
      COALESCE(id2.items_delivered, 0),
      COALESCE(od.delivered_sales, 0),
      COALESCE(id2.delivered_cost, 0),
      COALESCE(id2.cost_covered_sales, 0),
      COALESCE(od.delivered_discounts, 0),
      COALESCE(oc.active_deposits, 0),
      COALESCE(oc.pending_remaining, 0),
      COALESCE(oc.pending_pipeline, 0),
      COALESCE(ic.lost_revenue, 0),
      COALESCE(ic.lost_items_count, 0),
      COALESCE(ra.approved_returns, 0),
      COALESCE(ra.approved_returns_count, 0),
      COALESCE(od.zero_amount_delivered, 0),
      CURRENT_TIMESTAMP
    FROM all_keys k
    LEFT JOIN ord_created oc ON k.stat_date = oc.stat_date AND k.branch_id = oc.branch_id AND k.order_type = oc.order_type
    LEFT JOIN ord_delivered od ON k.stat_date = od.stat_date AND k.branch_id = od.branch_id AND k.order_type = od.order_type
    LEFT JOIN itm_created ic ON k.stat_date = ic.stat_date AND k.branch_id = ic.branch_id AND k.order_type = ic.order_type
    LEFT JOIN itm_delivered id2 ON k.stat_date = id2.stat_date AND k.branch_id = id2.branch_id AND k.order_type = id2.order_type
    LEFT JOIN ret_approved ra ON k.stat_date = ra.stat_date AND k.branch_id = ra.branch_id AND k.order_type = ra.order_type
    ON CONFLICT (stat_date, branch_id, order_type) DO UPDATE SET
      orders_created         = EXCLUDED.orders_created,
      orders_delivered       = EXCLUDED.orders_delivered,
      orders_active          = EXCLUDED.orders_active,
      items_created          = EXCLUDED.items_created,
      items_available        = EXCLUDED.items_available,
      items_unavailable      = EXCLUDED.items_unavailable,
      items_pending          = EXCLUDED.items_pending,
      items_in_preparation   = EXCLUDED.items_in_preparation,
      items_delivered        = EXCLUDED.items_delivered,
      delivered_sales        = EXCLUDED.delivered_sales,
      delivered_cost         = EXCLUDED.delivered_cost,
      cost_covered_sales     = EXCLUDED.cost_covered_sales,
      delivered_discounts    = EXCLUDED.delivered_discounts,
      active_deposits        = EXCLUDED.active_deposits,
      pending_remaining      = EXCLUDED.pending_remaining,
      pending_pipeline       = EXCLUDED.pending_pipeline,
      lost_revenue           = EXCLUDED.lost_revenue,
      lost_items_count       = EXCLUDED.lost_items_count,
      approved_returns       = EXCLUDED.approved_returns,
      approved_returns_count = EXCLUDED.approved_returns_count,
      zero_amount_delivered  = EXCLUDED.zero_amount_delivered,
      updated_at             = CURRENT_TIMESTAMP
  `, [cleanDates]);
}

/**
 * استكمال أي تواريخ مفقودة في outstock_daily_rollup + تحديث اليوم الحالي بتوقيت القاهرة
 */
export async function ensureMissingDailyRollups(db) {
  if (!db) return;
  try {
    const todayCairo = getEgyptParts().date;
    const missingRes = await db.query(`
      WITH active_dates AS (
        SELECT DISTINCT COALESCE(cairo_created_date, (created_at AT TIME ZONE 'Africa/Cairo')::date) AS d
        FROM public.outstock_orders
        UNION
        SELECT DISTINCT COALESCE(cairo_delivered_date, (delivered_at AT TIME ZONE 'Africa/Cairo')::date) AS d
        FROM public.outstock_orders
        WHERE delivered_at IS NOT NULL
      )
      SELECT ad.d::text AS dt
      FROM active_dates ad
      WHERE ad.d IS NOT NULL
        AND (
          ad.d = $1::date
          OR NOT EXISTS (SELECT 1 FROM public.outstock_daily_rollup r WHERE r.stat_date = ad.d)
        )
      ORDER BY ad.d DESC
      LIMIT 120
    `, [todayCairo]);

    if (missingRes.rows.length > 0) {
      await recomputeDailyRollupForDates(db, missingRes.rows.map((r) => r.dt));
    }
  } catch (err) {
    console.warn('⚠️ [Ensure Daily Rollup Warn]:', err.message);
  }
}

// ── مجدول التحديث المجمع (Debounced Incremental Rollup Refresh) ──
const dirtyRollupDates = new Set();
let dirtyRollupTimer = null;

export function scheduleDailyRollupRefresh(db, dates = []) {
  if (!db) return;
  const todayCairo = getEgyptParts().date;
  dirtyRollupDates.add(todayCairo);
  for (const d of dates) {
    const clean = String(d || '').slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(clean)) dirtyRollupDates.add(clean);
  }

  if (dirtyRollupTimer) return;
  dirtyRollupTimer = setTimeout(async () => {
    const batch = Array.from(dirtyRollupDates);
    dirtyRollupDates.clear();
    dirtyRollupTimer = null;
    try {
      await recomputeDailyRollupForDates(db, batch);
    } catch (err) {
      console.warn('⚠️ [Scheduled Rollup Refresh Warn]:', err.message);
    }
  }, 450);
}
