import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import http from 'node:http';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

import {
  normalizeOutstockOrderType,
  getOutstockOrderTypeMeta,
  ORDER_TYPE_FILTER_PILLS,
  STOCK_ORDER_TYPE_FILTER_PILLS
} from '../src/utils/outstockOrderTypeHelper.js';
import {
  ensureOutstockRollupAndPerfSchema,
  calculateNetBusinessMinutesFast
} from '../server/outstock-rollup-engine.js';
import { getFinancialReportsData } from '../server/eda-drugeye-catalog.js';
import { registerOutstockRoutes } from '../server/outstock-manager.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

function signTestJwt(payloadObj, secret) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify({ ...payloadObj, exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${sig}`;
}

function createSplitMockServer() {
  const queries = [];
  const mockDb = {
    async query(sql, params = []) {
      const normalized = String(sql).replace(/\s+/g, ' ').trim();
      queries.push({ sql: normalized, params });

      // 1) Employee Sales split & overview & table
      if (normalized.includes('COUNT(DISTINCT o.id) FILTER (WHERE COALESCE(o.order_type') && normalized.includes('AS customer_orders') && !normalized.includes('approved')) {
        return {
          rows: [{
            customer_orders: 20,
            customer_items: 36,
            branch_orders: 8,
            branch_items: 19
          }]
        };
      }
      if (normalized.includes('COUNT(ope.id)::int AS total_booked')) {
        return {
          rows: [{
            total_booked: 20,
            total_available_orders: 14,
            total_delivered: 12,
            total_booked_items: 36,
            total_available_items: 25,
            total_delivered_items: 22,
            total_sales: 9000,
            delivered_sales: 7600,
            total_deposits: 1500
          }]
        };
      }
      if (normalized.includes('FROM ord_per_emp ope') && normalized.includes('booked_items')) {
        return {
          rows: [{
            emp_code: '107',
            emp_name: 'د. عبد الرحمن حسام',
            branch_name: 'فرع منار الكومي',
            total_orders: 15,
            sent_to_proc_orders: 15,
            available_orders: 10,
            delivered_orders: 9,
            cancelled_orders: 1,
            pending_orders: 4,
            booked_items: 30,
            available_items: 20,
            delivered_items: 18,
            total_sales_amount: 6200,
            delivered_sales_amount: 5400,
            total_deposit_amount: 1100
          }]
        };
      }
      if (normalized.includes('FROM emp_orders eo') && normalized.includes('total_booked_orders')) {
        return {
          rows: [{
            emp_code: '107',
            emp_name: 'د. عبد الرحمن حسام',
            branch_name: 'فرع منار الكومي',
            total_booked_orders: 15,
            sent_to_proc_orders: 15,
            available_orders: 10,
            delivered_orders: 9,
            booked_items: 30,
            available_items: 20,
            delivered_items: 18
          }]
        };
      }

      // 2) Procurement Team KPI endpoint
      if (normalized.includes('handled_orders_count') && normalized.includes('total_value_fulfilled')) {
        return {
          rows: [{
            officer_name: 'أ. مريم مشتريات',
            total_handled: 44,
            unique_handled: 31,
            handled_orders_count: 26,
            fulfilled_count: 34,
            unavailable_count: 6,
            unique_unavailable_count: 5,
            unavailable_orders_count: 5,
            pending_count: 4,
            total_value_fulfilled: 14250,
            avg_response_min: 48,
            customer_items: 28,
            customer_orders: 18,
            branch_items: 16,
            branch_orders: 8
          }]
        };
      }
      if (normalized.includes('customer_unique_items') && normalized.includes('branch_unique_items') && !normalized.includes('orders_total')) {
        return {
          rows: [{
            customer_orders: 18,
            customer_items: 28,
            customer_unique_items: 21,
            branch_orders: 8,
            branch_items: 16,
            branch_unique_items: 11
          }]
        };
      }

      // 3) Branch Stock query
      if (normalized.includes('stock_order_scope') && normalized.includes('WITH item_agg AS')) {
        return {
          rows: [
            {
              id: 'stk_1',
              branch_id: 'b1',
              branch_name: 'فرع الشاطبي',
              medication_name: 'Augmentin 1g tabs',
              unit_type: 'pack',
              item_type: 'medication',
              requested_quantity: 12,
              procured_quantity: 10,
              delivered_quantity: 4,
              available_quantity: 6,
              pending_delivery_qty: 6,
              orders_count: 3,
              delivered_orders_count: 1,
              pending_orders_count: 2,
              customer_orders_count: 2,
              branch_orders_count: 1,
              customer_requested_qty: 7,
              branch_requested_qty: 5,
              customer_delivered_qty: 4,
              branch_delivered_qty: 0,
              customer_pending_qty: 3,
              branch_pending_qty: 3,
              stock_order_scope: 'mixed',
              unit_price: 150,
              last_procured_at: '2026-12-08T12:00:00.000Z'
            },
            {
              id: 'stk_2',
              branch_id: 'b1',
              branch_name: 'فرع الشاطبي',
              medication_name: 'La Roche Serum',
              unit_type: 'pack',
              item_type: 'cosmetics',
              requested_quantity: 4,
              procured_quantity: 4,
              delivered_quantity: 0,
              available_quantity: 4,
              pending_delivery_qty: 4,
              orders_count: 1,
              delivered_orders_count: 0,
              pending_orders_count: 1,
              customer_orders_count: 0,
              branch_orders_count: 1,
              customer_requested_qty: 0,
              branch_requested_qty: 4,
              customer_delivered_qty: 0,
              branch_delivered_qty: 0,
              customer_pending_qty: 0,
              branch_pending_qty: 4,
              stock_order_scope: 'branch',
              unit_price: 620,
              last_procured_at: '2026-12-08T13:00:00.000Z'
            }
          ]
        };
      }

      // 4) Responded items query & stats
      if (normalized.includes('orders_in_preparation')) {
        return {
          rows: [{
            total: 10,
            unique_total: 8,
            orders_total: 7,
            fulfilled: 6,
            unique_fulfilled: 5,
            orders_fulfilled: 4,
            unavailable: 2,
            unique_unavailable: 2,
            orders_unavailable: 2,
            restocked: 1,
            unique_restocked: 1,
            orders_restocked: 1,
            pending: 1,
            in_preparation: 1,
            pending_only: 0,
            customer_orders: 5,
            customer_items: 7,
            customer_unique_items: 6,
            branch_orders: 2,
            branch_items: 3,
            branch_unique_items: 2
          }]
        };
      }
      if (normalized.includes('COUNT(*)::int AS cnt') && normalized.includes('outstock_order_items')) {
        return { rows: [{ cnt: 1 }] };
      }
      if (normalized.includes('AS decision_category') && normalized.includes('ORDER BY COALESCE')) {
        return {
          rows: [{
            item_id: 'itm-99',
            order_id: 'ord-99',
            order_number: 'OS-BR-99',
            order_type: 'branch',
            branch_id: 'b1',
            branch_name: 'فرع الشاطبي',
            customer_name: 'عجز رف الفرع',
            medication_name: 'Panadol Extra',
            item_type: 'medication',
            unit_type: 'pack',
            quantity: 10,
            unit_price: 45,
            total_price: 450,
            item_status: 'available_by_procurement',
            decision_category: 'available',
            procurement_replied_by: 'أ. مريم مشتريات',
            sent_to_procurement_at: '2026-12-08T08:00:00.000Z',
            final_decision_at: '2026-12-08T09:00:00.000Z',
            order_created_at: '2026-12-08T08:00:00.000Z'
          }]
        };
      }

      // 5) SLA Items query
      if (normalized.includes('i.prep_business_minutes') && normalized.includes('i.sla_bucket')) {
        return {
          rows: [{
            item_id: 'sla-1',
            order_id: 'ord-1',
            order_number: 'OS-101',
            order_type: 'customer',
            branch_id: 'b1',
            branch_name: 'فرع الشاطبي',
            medication_name: 'Cetal 500',
            item_type: 'medication',
            quantity: 2,
            item_status: 'available_by_procurement',
            procurement_replied_by: 'أحمد مشتريات',
            sent_to_procurement_at: '2026-12-08T10:00:00.000Z',
            in_preparation_at: null,
            final_decision_at: '2026-12-08T11:30:00.000Z',
            prep_business_minutes: null,
            final_business_minutes: 90,
            sla_bucket: 'fast',
            order_created_at: '2026-12-08T10:00:00.000Z'
          }]
        };
      }

      // 6) Order returns counts
      if (normalized.includes('FROM public.outstock_order_returns') && normalized.includes('pending_procurement')) {
        return {
          rows: [{
            total: 4,
            pending_procurement: 1,
            approved: 2,
            rejected: 1,
            total_refund_sum: 380,
            customer_orders: 3,
            customer_items: 5,
            branch_orders: 1,
            branch_items: 2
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
    procurementSlaWorkingHours: { excludedDays: [5], workStartHour: 10, workEndHour: 22, useWorkingHoursOnly: true }
  });
  registerOutstockRoutes(app, mockDb, mockIo, 'split-test-secret', getSettings, async () => true);

  const server = http.createServer(app);
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const token = signTestJwt(
        { id: 'owner-1', role: 'owner', outstockRole: 'owner', name: 'Owner Tester', isAdmin: true },
        'split-test-secret'
      );
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}`, token, queries });
    });
  });
}

test('outstockOrderTypeHelper normalizes strings, Arabic aliases, and mixed object scopes accurately', () => {
  assert.equal(normalizeOutstockOrderType('customer'), 'customer');
  assert.equal(normalizeOutstockOrderType('branch'), 'branch');
  assert.equal(normalizeOutstockOrderType('عجز رف'), 'branch');
  assert.equal(normalizeOutstockOrderType('عجز فرع'), 'branch');
  assert.equal(normalizeOutstockOrderType({ customer_orders_count: 3, branch_orders_count: 2 }), 'mixed');
  assert.equal(normalizeOutstockOrderType({ customer_orders_count: 0, branch_orders_count: 2 }), 'branch');
  assert.equal(normalizeOutstockOrderType({ customer_orders_count: 2, branch_orders_count: 0 }), 'customer');
  assert.equal(normalizeOutstockOrderType({ stock_order_scope: 'mixed' }), 'mixed');

  const custMeta = getOutstockOrderTypeMeta('customer');
  const brMeta = getOutstockOrderTypeMeta('branch');
  const mixMeta = getOutstockOrderTypeMeta('mixed');
  assert.equal(custMeta.itemBadgeLabel, '👤 صنف طلب عميل');
  assert.equal(brMeta.itemBadgeLabel, '📦 صنف عجز فرع');
  assert.equal(mixMeta.badgeLabel, '🔀 مشترك');
  assert.equal(ORDER_TYPE_FILTER_PILLS.length, 3);
  assert.equal(STOCK_ORDER_TYPE_FILTER_PILLS.length, 4);
});

test('outstock-rollup-engine schema migration is strictly non-destructive and SLA calculator handles work hours', async () => {
  const executedSql = [];
  const mockDb = {
    async query(sql) {
      executedSql.push(String(sql));
      return { rows: [] };
    }
  };
  await ensureOutstockRollupAndPerfSchema(mockDb);
  const allSql = executedSql.join('\n').toUpperCase();
  assert.ok(allSql.includes('CREATE TABLE IF NOT EXISTS PUBLIC.OUTSTOCK_DAILY_ROLLUP'));
  assert.ok(allSql.includes('ADD COLUMN IF NOT EXISTS REALIZED_AMOUNT'));
  assert.ok(allSql.includes('ADD COLUMN IF NOT EXISTS ORDER_TYPE'));
  assert.ok(!allSql.includes('DROP TABLE'));
  assert.ok(!allSql.includes('TRUNCATE '));
  assert.ok(!allSql.includes('DELETE FROM'));

  // Working hours test: 10:00 -> 12:30 Cairo time = 150 minutes
  const mins = calculateNetBusinessMinutesFast(
    '2026-12-07T08:00:00.000Z', // 10:00 Cairo (Monday, UTC+2)
    '2026-12-07T10:30:00.000Z', // 12:30 Cairo
    { excludedDays: [5], workStartHour: 10, workEndHour: 22, useWorkingHoursOnly: true }
  );
  assert.equal(mins, 150);
});

test('getFinancialReportsData uses outstock_daily_rollup_hybrid for historical ranges and returns orderType + splitSummary', async () => {
  const queries = [];
  const mockDb = {
    async query(sql, params) {
      const normalized = String(sql).replace(/\s+/g, ' ').trim();
      queries.push({ sql: normalized, params });

      if (normalized.startsWith('SELECT 1 AS has_rollup FROM public.outstock_daily_rollup')) {
        return { rows: [{ has_rollup: 1 }] };
      }
      if (normalized.includes('FROM combined_rows GROUP BY order_type')) {
        return {
          rows: [
            {
              order_type: 'customer',
              total_orders: 40,
              delivered_orders: 32,
              active_orders: 8,
              total_items: 75,
              delivered_items: 60,
              delivered_sales: 18500,
              delivered_cost: 14000,
              cost_covered_sales: 17500,
              delivered_discounts: 200,
              active_deposits: 2400,
              pending_remaining: 1900,
              pending_pipeline: 4300,
              lost_revenue: 650,
              lost_items_count: 5,
              approved_returns: 500,
              approved_returns_count: 2,
              zero_amount_delivered: 0
            },
            {
              order_type: 'branch',
              total_orders: 12,
              delivered_orders: 10,
              active_orders: 2,
              total_items: 44,
              delivered_items: 38,
              delivered_sales: 12200,
              delivered_cost: 9500,
              cost_covered_sales: 12000,
              delivered_discounts: 0,
              active_deposits: 0,
              pending_remaining: 800,
              pending_pipeline: 800,
              lost_revenue: 150,
              lost_items_count: 1,
              approved_returns: 0,
              approved_returns_count: 0,
              zero_amount_delivered: 0
            }
          ]
        };
      }
      if (normalized.includes('FROM scoped GROUP BY branch_id')) {
        return {
          rows: [{
            branch_id: 'b1',
            branch_name: 'فرع الشاطبي',
            total_orders: 40,
            delivered_orders: 32,
            total_items: 75,
            delivered_items: 60,
            delivered_sales: 18500,
            approved_returns: 500,
            net_sales_after_returns: 18000,
            active_deposits: 2400,
            pending_amount: 1900,
            lost_revenue: 650
          }]
        };
      }
      if (normalized.toLowerCase().includes('as customer_orders_count') && normalized.includes('total_lost_amount')) {
        return {
          rows: [{
            medication_name: 'Concor 5mg',
            total_lost_qty: 8,
            avg_price: 80,
            total_lost_amount: 640,
            branches_count: 2,
            orders_count: 4,
            customer_orders_count: 3,
            branch_orders_count: 1
          }]
        };
      }
      return { rows: [] };
    }
  };

  const result = await getFinancialReportsData(mockDb, {
    fromDate: '2026-10-01',
    toDate: '2026-10-31',
    orderType: 'customer'
  });

  assert.equal(result.success, true);
  assert.equal(result.orderType, 'customer');
  assert.equal(result.dataSource, 'daily_rollup_hybrid');
  assert.equal(result.kpis.deliveredSales, 18500);
  assert.equal(result.kpis.netSalesAfterReturns, 18000);
  assert.equal(result.splitSummary.customer.totalOrders, 40);
  assert.equal(result.splitSummary.customer.totalItems, 75);
  assert.equal(result.splitSummary.branch.totalOrders, 12);
  assert.equal(result.splitSummary.branch.totalItems, 44);
  assert.equal(result.topLostItems[0].customer_orders_count, 3);
  assert.equal(result.topLostItems[0].branch_orders_count, 1);
  assert.ok(queries.some((q) => q.sql.includes('outstock_daily_rollup')));
});

test('HTTP endpoints: employee-sales Top3 uses availableItems + branch-stock & team-kpi & responded-items split accurately', async () => {
  const srv = await createSplitMockServer();
  try {
    const hdr = { Authorization: `Bearer ${srv.token}` };

    // 1) employee-sales: links Top3 to availableItems & returns both orders and items
    const empRes = await fetch(`${srv.baseUrl}/api/outstock/owner/employee-sales?orderType=customer&month=2026-12`, { headers: hdr });
    assert.equal(empRes.status, 200);
    const empJson = await empRes.json();
    assert.equal(empJson.success, true);
    assert.equal(empJson.orderType, 'customer');
    assert.equal(empJson.splitSummary.customer.orders, 20);
    assert.equal(empJson.splitSummary.customer.items, 36);
    assert.equal(empJson.splitSummary.branch.orders, 8);
    assert.equal(empJson.splitSummary.branch.items, 19);
    const top1 = empJson.top3BookedEmployees[0];
    assert.equal(top1.availableItems, 20);
    assert.equal(top1.deliveredItems, 18);
    assert.equal(top1.itemDeliveryRate, 90); // 18 / 20 = 90% (NOT 9 / 15 sent orders!)
    assert.equal(top1.availableOrders, 10);
    assert.equal(top1.deliveredOrders, 9);
    assert.equal(top1.orderDeliveryRate, 90);
    assert.equal(top1.fulfillmentRate, 90);

    // 2) branch-stock: returns orderType scope + itemType filters
    const stkRes = await fetch(`${srv.baseUrl}/api/outstock/branch-stock?branchId=b1&orderType=mixed&itemType=medication`, { headers: hdr });
    assert.equal(stkRes.status, 200);
    const stkJson = await stkRes.json();
    assert.equal(stkJson.success, true);
    assert.equal(stkJson.stock.length, 2);
    assert.equal(stkJson.stock[0].stock_order_scope, 'mixed');
    assert.equal(stkJson.stock[0].customer_orders_count, 2);
    assert.equal(stkJson.stock[0].branch_orders_count, 1);

    // 3) procurement-team-kpi: fast SQL aggregation with customer vs branch counts
    const kpiRes = await fetch(`${srv.baseUrl}/api/outstock/owner/procurement-team-kpi?orderType=all`, { headers: hdr });
    assert.equal(kpiRes.status, 200);
    const kpiJson = await kpiRes.json();
    assert.equal(kpiJson.success, true);
    assert.equal(kpiJson.byOrderType.customer.orders, 18);
    assert.equal(kpiJson.byOrderType.customer.items, 28);
    assert.equal(kpiJson.byOrderType.branch.orders, 8);
    assert.equal(kpiJson.byOrderType.branch.items, 16);
    assert.equal(kpiJson.team[0].customerOrders, 18);
    assert.equal(kpiJson.team[0].customerItems, 28);
    assert.equal(kpiJson.team[0].branchOrders, 8);
    assert.equal(kpiJson.team[0].branchItems, 16);

    // 4) responded-items: returns stats.byOrderType and item.orderType
    const respRes = await fetch(`${srv.baseUrl}/api/outstock/owner/responded-items?orderType=branch`, { headers: hdr });
    assert.equal(respRes.status, 200);
    const respJson = await respRes.json();
    assert.equal(respJson.success, true);
    assert.equal(respJson.stats.byOrderType.customer.orders, 5);
    assert.equal(respJson.stats.byOrderType.branch.orders, 2);
    assert.equal(respJson.items[0].orderType, 'branch');

    // 5) sla-items: returns metrics.byOrderType
    const slaRes = await fetch(`${srv.baseUrl}/api/outstock/owner/sla-items?orderType=customer`, { headers: hdr });
    assert.equal(slaRes.status, 200);
    const slaJson = await slaRes.json();
    assert.equal(slaJson.success, true);
    assert.equal(slaJson.metrics.byOrderType.customer.items, 1);
    assert.equal(slaJson.items[0].orderType, 'customer');

    // 6) order-returns: returns customer & branch order/item counts
    const retRes = await fetch(`${srv.baseUrl}/api/outstock/order-returns?orderType=all`, { headers: hdr });
    assert.equal(retRes.status, 200);
    const retJson = await retRes.json();
    assert.equal(retJson.success, true);
    assert.equal(retJson.counts.customer_orders, 3);
    assert.equal(retJson.counts.customer_items, 5);
    assert.equal(retJson.counts.branch_orders, 1);
    assert.equal(retJson.counts.branch_items, 2);
  } finally {
    await new Promise((r) => srv.server.close(r));
  }
});

test('Frontend UI contracts: orderType separation, dual badges, KPI speed endpoint, and loading skeleton exist', () => {
  const readUi = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

  const teamKpi = readUi('src/components/outstock/owner/OwnerProcurementTeamKpiTab.jsx');
  assert.ok(!teamKpi.includes('limit: 1000'), 'OwnerProcurementTeamKpiTab must NOT load 1000 orders client-side');
  assert.ok(teamKpi.includes('outstockGetOwnerProcurementTeamKpi'));
  assert.ok(teamKpi.includes('ORDER_TYPE_FILTER_PILLS'));

  const fin = readUi('src/components/outstock/owner/OwnerFinancialReportsTab.jsx');
  assert.ok(fin.includes('orderTypeFilter'));
  assert.ok(fin.includes('reportData?.splitSummary'));
  assert.ok(fin.includes('isLoading && !reportData'), 'Financial Reports must render loading skeleton instead of 0.00 flash');

  const branchOrders = readUi('src/components/outstock/owner/OwnerBranchOrdersTab.jsx');
  assert.ok(branchOrders.includes('STOCK_ORDER_TYPE_FILTER_PILLS'));
  assert.ok(branchOrders.includes('stockItemTypeFilter'));

  const empSales = readUi('src/components/outstock/owner/OwnerEmployeeSalesReportTab.jsx');
  assert.ok(empSales.includes('availableItems'));
  assert.ok(empSales.includes('availableOrders'));
  assert.ok(empSales.includes('deliveredItems'));

  const mon = readUi('src/components/outstock/owner/OwnerProcurementMonitoringTab.jsx');
  assert.ok(mon.includes('orderTypeFilter'));
  assert.ok(mon.includes('getOutstockOrderTypeMeta'));

  const resp = readUi('src/components/outstock/owner/OwnerProcurementRespondedOrdersTab.jsx');
  assert.ok(resp.includes('ORDER_TYPE_FILTER_PILLS'));
  assert.ok(resp.includes('نوع الطلب'));

  const sla = readUi('src/components/outstock/owner/OwnerProcurementResponseSpeedTab.jsx');
  assert.ok(sla.includes('orderTypeFilter'));
  assert.ok(sla.includes('getOutstockOrderTypeMeta'));

  const modal360 = readUi('src/components/outstock/common/UnifiedItem360Modal.jsx');
  assert.ok(modal360.includes('getOutstockOrderTypeMeta'));
  assert.ok(modal360.includes('customer_orders'));

  const retTab = readUi('src/components/outstock/procurement/ProcurementReturnsTab.jsx');
  assert.ok(retTab.includes('orderTypeFilter'));
  assert.ok(retTab.includes('customer_orders'));

  const monTab = readUi('src/components/outstock/owner/OutstockMonitoringTab.jsx');
  assert.ok(monTab.includes('orderTypeFilter'));
});
