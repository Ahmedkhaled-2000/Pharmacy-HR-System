import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import http from 'node:http';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

function signTestJwt(payloadObj, secret) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify({ ...payloadObj, exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${sig}`;
}

import {
  shiftYearMonth,
  monthToRangeDates,
  buildRecentMonthsList,
  formatYearMonthAr
} from '../src/utils/outstockDateUtils.js';
import { registerOutstockRoutes } from '../server/outstock-manager.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

function startTestServer() {
  const queries = [];
  const mockDb = {
    async query(sql, params = []) {
      const normalized = String(sql).replace(/\s+/g, ' ').trim();
      queries.push({ sql: normalized, params });

      if (normalized.includes('total_booked_orders')) {
        return {
          rows: [{
            emp_code: '107',
            emp_name: 'عبد الرحمن حسام الدين',
            branch_name: 'منار الكومي',
            total_booked_orders: 88,
            sent_to_proc_orders: 88,
            delivered_orders: 35
          }]
        };
      }

      if (normalized.includes('FROM public.outstock_order_items i') && normalized.includes('total_items_handled')) {
        return {
          rows: [{
            total_items_handled: 120,
            unique_items_handled: 95,
            total_orders_handled: 102,
            fulfilled_items: 92,
            unique_fulfilled_items: 75,
            fulfilled_orders_count: 80,
            historical_unavailable_items: 28,
            historical_unavailable_unique: 22,
            historical_unavailable_orders: 24,
            unrestocked_unavailable_items: 20,
            unrestocked_unavailable_unique: 16,
            unrestocked_unavailable_orders: 18,
            pending_procurement_items: 5,
            unique_pending_items: 4,
            pending_orders_count: 5,
            in_preparation_items: 2
          }]
        };
      }
      if (normalized.includes('FROM public.outstock_deficiencies d') && normalized.includes('active_shortage_rows')) {
        return {
          rows: [{
            active_shortage_rows: 19,
            active_shortage_unique: 16,
            active_shortage_branch_groups: 16,
            active_shortage_orders_count: 17,
            restocked_rows: 8,
            restocked_unique: 7,
            contacted_rows: 3
          }]
        };
      }
      if (normalized.includes('FROM public.outstock_branches b') && normalized.includes('fulfilled_items')) {
        return {
          rows: [{
            branch_id: 'b1',
            branch_name: 'فرع الشاطبي',
            fulfilled_items: 45,
            unavailable_items: 10,
            pending_items: 2,
            active_shortages: 6
          }]
        };
      }
      if (normalized.includes('FROM public.outstock_deficiencies d') && normalized.includes('customers_waiting_count')) {
        return {
          rows: [{
            medication_name: 'Ketosteril 100 tabs',
            unit_type: 'pack',
            branch_id: 'b1',
            branch_name: 'فرع الشاطبي',
            customers_waiting_count: 4,
            total_wanted_qty: 6,
            occurrences_count: 4,
            created_at: '2026-12-08T10:00:00.000Z',
            notes: 'نقص بالسوق'
          }]
        };
      }
      if (normalized.includes('FROM public.outstock_deficiencies d') && normalized.includes('branches_count')) {
        return {
          rows: [{
            medication_name: 'Ketosteril 100 tabs',
            branches_count: 3,
            total_wanted_qty: 9,
            customers_count: 5,
            branch_names: 'فرع الشاطبي، فرع الحضرة'
          }]
        };
      }

      if (normalized.includes('FROM public.outstock_order_items i') && normalized.includes('i.in_preparation_at') && normalized.includes('o.branch_id') && !normalized.includes('AS decision_category')) {
        return {
          rows: [
            {
              item_id: 'item-prep-1',
              order_id: 'ord-1',
              order_number: 'ORD-2026-101',
              order_type: 'customer',
              branch_id: 'b1',
              branch_name: 'فرع الشاطبي',
              customer_name: 'عميل 1',
              medication_name: 'In Prep Undecided Drug',
              item_type: 'medication',
              quantity: 2,
              unit_type: 'pack',
              item_status: 'in_preparation',
              sent_at: '2026-12-08T08:00:00.000Z',
              in_preparation_at: '2026-12-08T09:00:00.000Z',
              in_preparation_by: 'مسؤول المشتريات',
              final_at: null,
              final_by: null,
              procurement_replied_at: '2026-12-08T09:00:00.000Z',
              procurement_replied_by: 'مسؤول المشتريات'
            }
          ]
        };
      }

      if (normalized.includes('FROM public.outstock_orders o') && normalized.includes('COUNT(*)::int AS cnt')) {
        return { rows: [{ cnt: 1 }] };
      }

      if (normalized.includes('FROM public.outstock_orders o') && normalized.includes("'inPreparationAt'")) {
        return {
          rows: [{
            id: 'ord-1',
            order_number: 'ORD-2026-101',
            order_status: 'delivered',
            branch_id: 'b1',
            branch_name: 'فرع الشاطبي',
            total_amount: 350,
            discount_value: 0,
            net_amount: 350,
            paid_amount: 100,
            remaining_amount: 250,
            responsible_pharmacist: 'د. أحمد خالد',
            order_receiver_code: '1042',
            order_receiver_name: 'د. أحمد خالد',
            delivered_by_name: 'د. محمود',
            delivered_by_code: '1099',
            created_at: '2026-12-08T08:00:00.000Z',
            delivered_at: '2026-12-08T14:00:00.000Z',
            customer_name: 'محمد علي',
            customer_phone: '01000000001',
            items: [{
              id: 'item-1',
              medicationName: 'Augmentin 1g',
              medication_name: 'Augmentin 1g',
              unitType: 'pack',
              quantity: 2,
              unitPrice: 175,
              totalPrice: 350,
              itemStatus: 'delivered',
              procurementRepliedBy: 'أحمد مشتريات',
              sentToProcurementAt: '2026-12-08T08:05:00.000Z',
              inPreparationAt: '2026-12-08T08:30:00.000Z',
              finalDecisionAt: '2026-12-08T10:00:00.000Z',
              deliveredAt: '2026-12-08T14:00:00.000Z'
            }]
          }]
        };
      }

      if (normalized.includes('AS total_booked') && !normalized.includes('total_booked_orders')) {
        return {
          rows: [{
            total_booked: 12,
            total_delivered: 10,
            total_sales: 4200,
            delivered_sales: 3600,
            total_deposits: 900
          }]
        };
      }

      if (normalized.includes('FROM ord_per_emp ope') || (normalized.includes('COALESCE(NULLIF(TRIM(o.order_receiver_code)') && !normalized.includes('WITH ord_per_emp') && !normalized.includes('total_booked_orders') && !normalized.includes('json_agg('))) {
        return {
          rows: [{
            emp_code: '1042',
            emp_name: 'د. أحمد خالد',
            branch_name: 'فرع الشاطبي',
            total_orders: 12,
            delivered_orders: 10,
            cancelled_orders: 0,
            pending_orders: 2,
            total_sales_amount: 4200,
            delivered_sales_amount: 3600,
            total_deposit_amount: 900
          }]
        };
      }

      if (normalized.includes('FROM public.outstock_order_items i') && normalized.includes('AS decision_category')) {
        return {
          rows: [{
            item_id: 'cos-prep-1',
            order_id: 'ord-cos-1',
            order_number: 'ORD-BRAN-20261208-9963',
            order_type: 'customer',
            branch_id: 'b1',
            branch_name: 'منار الكومي',
            customer_name: 'عميل تجميل',
            medication_name: 'LOREAL SERUM',
            item_type: 'cosmetics',
            quantity: 1,
            unit_type: 'pack',
            item_status: 'in_preparation',
            decision_category: 'in_preparation',
            procurement_replied_by: 'تقى احمد',
            sent_to_procurement_at: '2026-12-08T12:45:00.000Z',
            in_preparation_at: '2026-12-08T14:13:50.000Z',
            final_decision_at: null,
            procurement_replied_at: '2026-12-08T14:13:50.000Z'
          }]
        };
      }

      if ((normalized.includes('FROM public.outstock_orders o') || normalized.includes('FROM emp_orders eo')) && normalized.includes('total_booked_orders')) {
        return {
          rows: [{
            emp_code: '107',
            emp_name: 'عبد الرحمن حسام الدين',
            branch_name: 'منار الكومي',
            total_booked_orders: 88,
            sent_to_proc_orders: 88,
            delivered_orders: 35
          }]
        };
      }

      if (normalized.includes('SELECT COUNT(*)::int AS total_count')) {
        return {
          rows: [{
            total_count: 1,
            available_count: 0,
            unavailable_count: 0,
            restocked_count: 1,
            pending_count: 0
          }]
        };
      }

      return { rows: [] };
    }
  };

  const app = express();
  app.use(express.json());
  const mockIo = { emit: () => {}, to: () => ({ emit: () => {} }) };
  const getSettings = async () => ({
    speedSlaBuckets: { fastMinutes: 360, standardMinutes: 720, lateMinutes: 1440 },
    procurementSlaWorkingHours: { excludedDays: [5], workStartHour: 9, workEndHour: 18, useWorkingHoursOnly: true }
  });
  const saveSettings = async () => true;

  registerOutstockRoutes(app, mockDb, mockIo, 'phase2-test-secret', getSettings, saveSettings);
  const server = http.createServer(app);
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const token = signTestJwt(
        { id: 'owner-1', role: 'owner', outstockRole: 'owner', name: 'Owner Tester', isAdmin: true },
        'phase2-test-secret'
      );
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}`, token, queries });
    });
  });
}

test('outstockDateUtils produces valid Cairo month boundaries & shifts', () => {
  assert.equal(shiftYearMonth('2026-01', -1), '2025-12');
  assert.equal(shiftYearMonth('2026-12', 1), '2027-01');
  assert.deepEqual(monthToRangeDates('2024-02'), { fromDate: '2024-02-01', toDate: '2024-02-29' });
  assert.deepEqual(monthToRangeDates('2026-12'), { fromDate: '2026-12-01', toDate: '2026-12-31' });
  const list = buildRecentMonthsList(6, '2026-12');
  assert.equal(list.length, 6);
  assert.equal(list[0].value, '2026-12');
  assert.equal(list[5].value, '2026-07');
  assert.ok(formatYearMonthAr('2026-12').length > 3);
});

test('Phase 2 Owner Portal API routes return reconciled KPIs, SLA in_preparation bucket, restocked_available, branch financial orders, and employee sales', async () => {
  const { server, baseUrl, token, queries } = await startTestServer();
  const headers = { Authorization: `Bearer ${token}` };

  try {
    // 1. Monitoring with itemType=non_cosmetics + separated unique vs orders
    const monRes = await fetch(`${baseUrl}/api/outstock/owner/procurement-monitoring?month=2026-12&itemType=non_cosmetics&compareMonth=prev`, { headers });
    assert.equal(monRes.status, 200);
    const monJson = await monRes.json();
    assert.equal(monJson.success, true);
    assert.equal(monJson.itemType, 'non_cosmetics');
    assert.equal(monJson.kpis.activeShortageUnique, 16);
    assert.equal(monJson.kpis.activeShortageOrdersCount, 17);
    assert.equal(monJson.kpis.historicalUnavailableUnique, 22);
    assert.equal(monJson.kpis.historicalUnavailableOrders, 24);
    assert.equal(monJson.kpis.historicalUnavailableItems, 28);
    assert.ok(monJson.comparison && monJson.comparison.compareMonth === '2026-11');
    assert.equal(monJson.branchBreakdown.length, 1);
    assert.equal(monJson.chronicShortages.length, 1);
    assert.equal(monJson.unavailableItems.length, 1);

    // 2. SLA items: in_preparation without final_decision_at MUST have bucket = 'in_preparation', NEVER 'fast'
    const slaRes = await fetch(`${baseUrl}/api/outstock/owner/sla-items?month=2026-12`, { headers });
    assert.equal(slaRes.status, 200);
    const slaJson = await slaRes.json();
    assert.equal(slaJson.success, true);
    assert.equal(slaJson.items.length, 1);
    assert.equal(slaJson.items[0].bucket, 'in_preparation');
    assert.equal(slaJson.items[0].isInPreparationOnly, true);

    // 3. Responded items: verifies SQL checks restocked_available, itemType filter, & never leaks prep timestamp into finalDecisionAt
    const respRes = await fetch(`${baseUrl}/api/outstock/owner/responded-items?decision=all&itemType=cosmetics&month=2026-12`, { headers });
    assert.equal(respRes.status, 200);
    const respJson = await respRes.json();
    assert.equal(respJson.success, true);
    assert.ok(queries.some((q) => q.sql.includes("'restocked_available'")), 'responded-items query must include restocked_available');
    assert.ok(queries.some((q) => q.sql.includes("IN ('cosmetics', 'cosmetic')")), 'responded-items must filter cosmetics cleanly');
    assert.equal(respJson.items[0].decisionCategory, 'in_preparation');
    assert.ok(respJson.items[0].inPreparationAt);
    assert.equal(respJson.items[0].finalDecisionAt, null, 'in_preparation cosmetics item must NEVER show finalDecisionAt = inPreparationAt');
    assert.equal(respJson.items[0].procurementRepliedAt, null, 'in_preparation item must not expose procurementRepliedAt as fallback final time');

    // 3b. Responded items supports non_cosmetics + pending_only + separated unique & order stats
    const nonCosmRes = await fetch(`${baseUrl}/api/outstock/owner/responded-items?decision=pending_only&itemType=non_cosmetics&month=2026-12`, { headers });
    assert.equal(nonCosmRes.status, 200);
    const nonCosmJson = await nonCosmRes.json();
    assert.equal(nonCosmJson.success, true);
    assert.ok('uniqueUnavailable' in nonCosmJson.stats && 'ordersUnavailable' in nonCosmJson.stats);
    assert.ok('pendingOnly' in nonCosmJson.stats && 'inPreparation' in nonCosmJson.stats);
    assert.ok(queries.some((q) => q.sql.includes("NOT IN ('cosmetics', 'cosmetic')")), 'Responded items must support non_cosmetics exclusion filter');

    // 4. Branch Financial Orders
    const brRes = await fetch(`${baseUrl}/api/outstock/owner/branch-financial-orders?branchId=b1&month=2026-12`, { headers });
    assert.equal(brRes.status, 200);
    const brJson = await brRes.json();
    assert.equal(brJson.success, true);
    assert.equal(brJson.orders.length, 1);
    assert.equal(brJson.orders[0].items.length, 1);
    assert.ok(brJson.orders[0].items[0].inPreparationAt);
    assert.ok(brJson.orders[0].items[0].finalDecisionAt);

    // 5. Employee Sales + Comparison Radar + Unified Smart Search
    const empRes = await fetch(`${baseUrl}/api/outstock/owner/employee-sales?month=2026-12&compareMonth=prev&smartSearch=Augmentin`, { headers });
    assert.equal(empRes.status, 200);
    const empJson = await empRes.json();
    assert.equal(empJson.success, true);
    assert.equal(empJson.overallStats.totalBooked, 12);
    assert.equal(empJson.employees.length, 1);
    assert.equal(empJson.employees[0].earnedCommission, 50);
    assert.ok(empJson.comparison && empJson.comparison.compareMonth === '2026-11');
    assert.equal(empJson.orders.length, 1);
    assert.ok(Array.isArray(empJson.top3BookedEmployees) && empJson.top3BookedEmployees.length === 1);
    assert.equal(empJson.top3BookedEmployees[0].deliveredOrders, 35);
    assert.equal(empJson.top3BookedEmployees[0].sentToProcurementOrders, 88);
    assert.ok(queries.some((q) => q.sql.includes('si.medication_name ILIKE')), 'smartSearch must match items inside orders');
  } finally {
    server.closeAllConnections?.();
    await new Promise((r) => server.close(r));
  }
});

test('Phase 2 Frontend & Backend files preserve data safety, remove minWidth 100% overlap trap, and implement all required UI controls', () => {
  const css = fs.readFileSync(path.join(ROOT, 'src/components/outstock/outstock.css'), 'utf8');
  assert.ok(css.includes('.outstock-desktop-only'));
  assert.ok(css.includes('.outstock-mobile-only'));

  const apiClient = fs.readFileSync(path.join(ROOT, 'src/utils/outstockApiClient.js'), 'utf8');
  for (const fn of [
    'outstockGetProcurementMonitoring',
    'outstockGetBranchFinancialOrders',
    'outstockGetOwnerEmployeeSales',
    'outstockGetOwnerRespondedItems',
    'outstockGetOwnerSlaItems',
    'outstockGetFinancialReports'
  ]) {
    assert.ok(apiClient.includes(fn), `apiClient missing ${fn}`);
  }
  assert.ok(apiClient.includes('AbortError'), 'apiClient must handle AbortError gracefully');

  const monTab = fs.readFileSync(path.join(ROOT, 'src/components/outstock/owner/OwnerProcurementMonitoringTab.jsx'), 'utf8');
  assert.ok(monTab.includes('outstockGetProcurementMonitoring'));
  assert.ok(monTab.includes('compareMonth'));
  assert.ok(monTab.includes('UnifiedItem360Modal'));
  assert.ok(monTab.includes("id: 'non_cosmetics'"), 'Monitoring must include non_cosmetics option');
  assert.ok(monTab.includes('savedPrefs?.selectedMonth || currentCairoMonth'), 'Monitoring must default to currentCairoMonth');
  assert.ok(monTab.includes('activeShortageOrdersCount') && monTab.includes('historicalUnavailableOrders'), 'Monitoring must separate unique items from order counts');
  assert.ok(!monTab.includes("minWidth: '100%'"));

  const branchOrdersTab = fs.readFileSync(path.join(ROOT, 'src/components/outstock/owner/OwnerBranchOrdersTab.jsx'), 'utf8');
  assert.ok(branchOrdersTab.includes('selectedMonth') && branchOrdersTab.includes('outstockGetOwnerOverview(monthOverride'), 'OwnerBranchOrdersTab must filter by month');

  const sysView = fs.readFileSync(path.join(ROOT, 'src/components/outstock/OutstockSystemView.jsx'), 'utf8');
  assert.ok(sysView.includes('showStageTimelines={false}'), 'Procurement team archive views must hide stage timelines column');

  const unavailTab = fs.readFileSync(path.join(ROOT, 'src/components/outstock/procurement/ProcurementUnavailableTab.jsx'), 'utf8');
  assert.ok(unavailTab.includes('dedupedUniqueItems') && unavailTab.includes('totalOrdersCount'), 'ProcurementUnavailableTab must dedupe unique items and separate order counts');

  const archTab = fs.readFileSync(path.join(ROOT, 'src/components/outstock/owner/OwnerProcurementRespondedOrdersTab.jsx'), 'utf8');
  assert.ok(archTab.includes('outstock-mobile-only'));
  assert.ok(archTab.includes('month_pick'));
  assert.ok(archTab.includes('res.stats'), 'Archive tab must consume res.stats from responded-items API');
  assert.ok(archTab.includes('decisionCategory'), 'Archive tab must consume item.decisionCategory');
  assert.ok(archTab.includes('resolveStageTimestamps'), 'Archive tab must prevent prep timestamp leaking into final decision');
  assert.ok(archTab.includes('ITEM_TYPE_FILTER_PILLS'), 'Archive tab must provide itemType filter pills');
  assert.ok(archTab.includes("id: 'non_cosmetics'"), 'Archive tab must support non_cosmetics filter');
  assert.ok(archTab.includes('showStageTimelines') && archTab.includes('inPreparationCount') && archTab.includes('pendingOnlyCount'), 'Archive tab must expose separated prep/pending counts & stage toggle');
  assert.ok(!archTab.includes("minWidth: '100%'"), 'Archive table must not force minWidth: 100% causing column overlap');

  const slaTab = fs.readFileSync(path.join(ROOT, 'src/components/outstock/owner/OwnerProcurementResponseSpeedTab.jsx'), 'utf8');
  assert.ok(slaTab.includes("bucket === 'in_preparation'"));
  assert.ok(slaTab.includes('month_pick'));
  assert.ok(slaTab.includes('outstock-mobile-only'));
  assert.ok(!slaTab.includes("minWidth: '100%'"), 'SLA table must not force minWidth: 100%');

  const finTab = fs.readFileSync(path.join(ROOT, 'src/components/outstock/owner/OwnerFinancialReportsTab.jsx'), 'utf8');
  assert.ok(finTab.includes('outstockGetBranchFinancialOrders'));
  assert.ok(finTab.includes('handleOpenBranchOrdersModal'));
  assert.ok(finTab.includes('inPreparationAt'));
  assert.ok(finTab.includes('finalDecisionAt'));

  const empTab = fs.readFileSync(path.join(ROOT, 'src/components/outstock/owner/OwnerEmployeeSalesReportTab.jsx'), 'utf8');
  assert.ok(empTab.includes('outstockGetOwnerEmployeeSales'));
  assert.ok(empTab.includes('smartSearch'));
  assert.ok(empTab.includes('top3BookedEmployees'), 'Employee Sales must render Top 3 booking employees banner');
  assert.ok(empTab.includes('renderItemStatusBadge'), 'Employee Sales must translate item statuses cleanly');
  assert.ok(!empTab.includes('commissionType'), 'Employee Sales must remove commissionType filter');
  assert.ok(!empTab.includes('نوع العمولة'), 'Employee Sales must remove نوع العمولة filter');
  assert.ok(empTab.includes('رقم الطلب'));
  assert.ok(empTab.includes('اسم الصنف'));
  assert.ok(empTab.includes('اسم الصيدلي الحاجز'));
  assert.ok(empTab.includes('compareMonth'));
  assert.ok(empTab.includes('selectedOrderDetails'));

  const edaSrc = fs.readFileSync(path.join(ROOT, 'server/eda-drugeye-catalog.js'), 'utf8');
  assert.ok(edaSrc.includes("AT TIME ZONE 'Africa/Cairo'"));
  assert.ok(edaSrc.includes('Promise.all('));

  const outstockSrc = fs.readFileSync(path.join(ROOT, 'server/outstock-manager.js'), 'utf8');
  assert.ok(outstockSrc.includes('final_decision_at IS NULL'), 'Backfill must be strictly additive where NULL');
});
