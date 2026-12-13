import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { getFinancialReportsData } from '../server/eda-drugeye-catalog.js';

let passed = 0;

// ── Test 1: P0 Crashes & Null Guards ──
{
  const empSalesSrc = fs.readFileSync(path.resolve('src/components/outstock/owner/OwnerEmployeeSalesReportTab.jsx'), 'utf8');
  assert.ok(
    empSalesSrc.includes('outstockGetOwnerEmployeeSales') || empSalesSrc.includes('const netAmt = parseFloat('),
    'OwnerEmployeeSalesReportTab must aggregate on server or declare netAmt before summing'
  );
  assert.ok(
    !empSalesSrc.includes('sum + netAmt'),
    'OwnerEmployeeSalesReportTab must not reference undeclared netAmt'
  );

  const procMonSrc = fs.readFileSync(path.resolve('src/components/outstock/owner/OwnerProcurementMonitoringTab.jsx'), 'utf8');
  assert.ok(!procMonSrc.includes('outstockGetUnavailableItems(null'), 'OwnerProcurementMonitoringTab must NOT pass null to outstockGetUnavailableItems');
  assert.ok(
    procMonSrc.includes('outstockGetProcurementMonitoring') || procMonSrc.includes('Promise.allSettled'),
    'OwnerProcurementMonitoringTab must load reconciled monitoring data safely'
  );

  const systemViewSrc = fs.readFileSync(path.resolve('src/components/outstock/OutstockSystemView.jsx'), 'utf8');
  assert.ok(systemViewSrc.includes('<OwnerProcurementMonitoringTab showToast={triggerNotification} />'), 'OutstockSystemView must pass showToast to OwnerProcurementMonitoringTab');

  const apiSrc = fs.readFileSync(path.resolve('src/utils/outstockApiClient.js'), 'utf8');
  assert.ok(apiSrc.includes('const safeParams = params && typeof params === \'object\' ? params : {};'), 'outstockGetUnavailableItems must guard against null params');
  assert.ok(apiSrc.includes('export async function outstockGetOwnerRespondedItems'), 'outstockApiClient must export outstockGetOwnerRespondedItems');
  assert.ok(apiSrc.includes('export async function outstockGetOwnerSlaItems'), 'outstockApiClient must export outstockGetOwnerSlaItems');
  assert.ok(apiSrc.includes('export async function outstockGetCrossBranchItemHistory'), 'outstockApiClient must export outstockGetCrossBranchItemHistory');
  assert.ok(apiSrc.includes('export async function outstockGetBranchStockItemOrders'), 'outstockApiClient must export outstockGetBranchStockItemOrders');

  console.log('✅ Test 1 Passed: P0 crashes fixed (netAmt, outstockGetUnavailableItems(null), Promise.allSettled, showToast)');
  passed++;
}

// ── Test 2: Branch Stock Delivered Subtraction & Item Details + Returns Counts ──
{
  const managerSrc = fs.readFileSync(path.resolve('server/outstock-manager.js'), 'utf8');
  assert.ok(managerSrc.includes("app.get('/api/outstock/branch-stock/item-orders'"), 'Backend must expose branch-stock/item-orders endpoint');
  assert.ok(managerSrc.includes('adjustBranchStockAtomic('), 'Backend must normalize and sync branch stock on deliver, receive-branch-stock, and POS sales');
  assert.ok(managerSrc.includes('pending_procurement: parseInt(countsRow.pending_procurement'), 'GET /api/outstock/order-returns must return independent counts across statuses');

  const branchTabSrc = fs.readFileSync(path.resolve('src/components/outstock/owner/OwnerBranchOrdersTab.jsx'), 'utf8');
  assert.ok(branchTabSrc.includes('outstockGetBranchStock(branch.id, true, true)'), 'OwnerBranchOrdersTab must pass includeDelivered=true');
  assert.ok(branchTabSrc.includes('outstockGetBranchStockItemOrders'), 'OwnerBranchOrdersTab must fetch per-item order history');
  assert.ok(branchTabSrc.includes('handleInspectStockItem'), 'OwnerBranchOrdersTab must provide item details icon action');

  const returnsTabSrc = fs.readFileSync(path.resolve('src/components/outstock/procurement/ProcurementReturnsTab.jsx'), 'utf8');
  assert.ok(returnsTabSrc.includes('serverCounts'), 'ProcurementReturnsTab must preserve global status counts via serverCounts');

  const inquirySrc = fs.readFileSync(path.resolve('src/components/outstock/common/ItemInquiryAndCorrectionTab.jsx'), 'utf8');
  assert.ok(inquirySrc.includes("WebkitLineClamp: 2"), 'ItemInquiryAndCorrectionTab must clamp reply preview cleanly');
  assert.ok(inquirySrc.includes("flexWrap: 'wrap'"), 'ItemInquiryAndCorrectionTab reply footer must wrap cleanly to avoid text overlap');

  console.log('✅ Test 2 Passed: Branch stock reconciliation/details, Returns global counts, Inquiry text spacing verified');
  passed++;
}

// ── Test 3: Archive 3-Stage Timestamps, Item-Level SLA, UnifiedItem360Modal & Schema Indexes ──
{
  const managerSrc = fs.readFileSync(path.resolve('server/outstock-manager.js'), 'utf8');
  assert.ok(managerSrc.includes('in_preparation_at TIMESTAMPTZ NULL'), 'Schema must add in_preparation_at column');
  assert.ok(managerSrc.includes('final_decision_at TIMESTAMPTZ NULL'), 'Schema must add final_decision_at column');
  assert.ok(managerSrc.includes('CREATE TABLE IF NOT EXISTS public.outstock_order_item_events'), 'Schema must create outstock_order_item_events table');
  assert.ok(managerSrc.includes('idx_orders_cust_created_at'), 'Schema must create covering index on outstock_orders');
  assert.ok(managerSrc.includes('idx_order_items_sla_covering'), 'Schema must create covering SLA index on outstock_order_items');
  assert.ok(managerSrc.includes("app.get('/api/outstock/owner/responded-items'"), 'Backend must expose paginated responded-items endpoint');
  assert.ok(managerSrc.includes("app.get('/api/outstock/owner/sla-items'"), 'Backend must expose item-level sla-items endpoint');
  assert.ok(managerSrc.includes("app.get('/api/outstock/medications/cross-branch-history'"), 'Backend must expose cross-branch-history endpoint');

  const respondedSrc = fs.readFileSync(path.resolve('src/components/outstock/owner/OwnerProcurementRespondedOrdersTab.jsx'), 'utf8');
  assert.ok(!respondedSrc.includes('today.getFullYear()'), 'OwnerProcurementRespondedOrdersTab must not reference undefined today');
  assert.ok(respondedSrc.includes('UnifiedItem360Modal'), 'OwnerProcurementRespondedOrdersTab must integrate UnifiedItem360Modal');
  assert.ok(respondedSrc.includes('inPreparationAt') && respondedSrc.includes('finalDecisionAt'), 'OwnerProcurementRespondedOrdersTab must render all 3 stage timestamps');

  const speedSrc = fs.readFileSync(path.resolve('src/components/outstock/owner/OwnerProcurementResponseSpeedTab.jsx'), 'utf8');
  assert.ok(speedSrc.includes("color: '#ffffff'"), 'OwnerProcurementResponseSpeedTab must explicitly set white color on header h3');
  assert.ok(speedSrc.includes('outstockGetOwnerSlaItems'), 'OwnerProcurementResponseSpeedTab must use item-level SLA endpoint');
  assert.ok(speedSrc.includes('bottleneckStage'), 'OwnerProcurementResponseSpeedTab must display Bottleneck Radar');
  assert.ok(speedSrc.includes('UnifiedItem360Modal'), 'OwnerProcurementResponseSpeedTab must open UnifiedItem360Modal for item details');

  console.log('✅ Test 3 Passed: 3-stage timestamps, Item-Level SLA, UnifiedItem360Modal & DB indexes verified');
  passed++;
}

// ── Test 4: Financial Report Accuracy, Month Picker, MoM & Anomaly Guard ──
{
  const finTabSrc = fs.readFileSync(path.resolve('src/components/outstock/owner/OwnerFinancialReportsTab.jsx'), 'utf8');
  assert.ok(finTabSrc.includes("'month_pick'"), 'OwnerFinancialReportsTab must support specific month filter (month_pick)');
  assert.ok(finTabSrc.includes('type="month"'), 'OwnerFinancialReportsTab must render <input type="month">');
  assert.ok(finTabSrc.includes('previousPeriodComparison'), 'OwnerFinancialReportsTab must render MoM comparison badge');
  assert.ok(finTabSrc.includes('zeroAmountDeliveredCount'), 'OwnerFinancialReportsTab must render Financial Anomaly Guard');

  const queries = [];
  const mockDb = {
    query: async (sql, params) => {
      queries.push({ sql, params });
      if (sql.includes('zero_amount_delivered_count')) {
        return { rows: [{ delivered_count: 4, delivered_sales_total: 2500, delivered_discounts_total: 50, zero_amount_delivered_count: 1 }] };
      }
      if (sql.includes('approved_returns_total')) {
        return { rows: [{ approved_returns_total: 200, approved_returns_count: 1 }] };
      }
      if (sql.includes('known_cost_total')) {
        return { rows: [{ known_cost_total: 1400, cost_covered_sales: 2000 }] };
      }
      if (sql.includes('active_pipeline_total')) {
        return { rows: [{ active_count: 5, active_deposits_total: 350, active_pipeline_total: 1200, active_remaining_total: 850 }] };
      }
      if (sql.includes('lost_revenue_total')) {
        return { rows: [{ lost_items_count: 2, lost_revenue_total: 400 }] };
      }
      if (sql.includes('net_sales_after_returns')) {
        return { rows: [{ branch_id: 'b1', branch_name: 'فرع 1', total_orders: 9, delivered_orders: 4, delivered_sales: 2500, net_sales_after_returns: 2300, approved_returns: 200, active_deposits: 350, pending_amount: 850, lost_revenue: 400 }] };
      }
      if (sql.includes('prev_delivered_sales')) {
        return { rows: [{ prev_delivered_count: 3, prev_delivered_sales: 2000 }] };
      }
      if (sql.includes('staleBranchStockCount') || sql.includes("INTERVAL '7 days'")) {
        return { rows: [{ cnt: 2 }] };
      }
      return { rows: [] };
    }
  };

  const res = await getFinancialReportsData(mockDb, { fromDate: '2026-12-01', toDate: '2026-12-31' });
  assert.equal(res.success, true);
  assert.equal(res.kpis.deliveredSales, 2500);
  assert.equal(res.kpis.netSalesAfterReturns, 2300);
  assert.equal(res.anomalies.zeroAmountDeliveredCount, 1);
  assert.equal(res.anomalies.staleBranchStockCount, 2);
  assert.equal(res.previousPeriodComparison.salesGrowthPct, 25);
  assert.ok(queries.some(q => q.sql.includes("'partially_delivered'") && q.sql.includes('active_deposits_total')), 'Deposits SQL must include partially_delivered orders');
  assert.ok(queries.some(q => q.sql.includes("COALESCE(o.delivered_at, o.created_at)")), 'Delivered SQL must filter by delivered_at');

  console.log('✅ Test 4 Passed: Financial Reports Accuracy, Month Filter, MoM & Anomaly Guard verified');
  passed++;
}

console.log(`\n🎉 All ${passed}/4 OutStock Owner Overhaul tests passed!`);
process.exit(0);
