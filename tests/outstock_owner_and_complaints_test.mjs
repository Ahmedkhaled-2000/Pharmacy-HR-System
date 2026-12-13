import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { registerOutstockRoutes as setupOutstockRoutes } from '../server/outstock-manager.js';
import { getFinancialReportsData } from '../server/eda-drugeye-catalog.js';
import { calculateNetBusinessMinutesServer } from '../server/outstock-monitoring-engine.js';
import { calculateNetBusinessMinutes } from '../src/utils/outstockSlaEngine.js';
import {
  OUTSTOCK_TEMPLATE_CATALOG as SERVER_TPLS,
  renderOutstockTemplate
} from '../server/outstock-whatsapp-templates.js';
import {
  OUTSTOCK_TEMPLATE_CATALOG as CLIENT_TPLS,
  renderOutstockClientTemplate,
  validateOutstockTemplatePlaceholders
} from '../src/utils/outstockWhatsappTemplates.js';

let passed = 0;

// ── Test 1: New branch order complaint & owner->procurement reply templates ──
{
  const serverKeys = SERVER_TPLS.map((t) => t.key).sort();
  const clientKeys = CLIENT_TPLS.map((t) => t.key).sort();
  assert.deepEqual(serverKeys, clientKeys, 'Server and client OutStock WhatsApp template keys must stay 100% synced');
  assert.ok(serverKeys.includes('branch_order_complaint_to_owner'), 'Missing branch_order_complaint_to_owner');
  assert.ok(serverKeys.includes('complaint_owner_reply_to_procurement'), 'Missing complaint_owner_reply_to_procurement');

  const branchWa = renderOutstockTemplate('branch_order_complaint_to_owner', {
    branch_name: 'فرع المعادي',
    order_number: 'BR-204',
    reporter_name: 'د. سارة',
    complaint_type_label: 'تأخر التوريد',
    items_list: '  1. Panadol Extra (5 علبة)',
    branch_request_reason: 'نفاذ الرصيد بالفرع',
    notes: 'مطلوب التوريد اليوم'
  });
  assert.ok(branchWa.includes('فرع المعادي') && branchWa.includes('BR-204') && branchWa.includes('نفاذ الرصيد بالفرع'));

  const ownerWaClient = renderOutstockClientTemplate('complaint_owner_reply_to_procurement', {
    order_number: 'BR-204',
    branch_name: 'فرع المعادي',
    order_type_label: 'طلب فرع',
    owner_name: 'المالك',
    owner_reply: 'يرجى التوريد خلال ساعتين',
    status_label: 'مفتوحة للمتابعة 🔔'
  });
  assert.ok(ownerWaClient.includes('BR-204') && ownerWaClient.includes('يرجى التوريد خلال ساعتين'));

  const def = CLIENT_TPLS.find((t) => t.key === 'complaint_owner_reply_to_procurement');
  const validCheck = validateOutstockTemplatePlaceholders(def.defaultText, def.variables);
  assert.equal(validCheck.isValid, true);

  console.log('✅ Test 1 Passed: Branch complaint & Owner->Procurement reply WhatsApp templates synced & validated');
  passed++;
}

// ── Helper: Mount outstock-manager routes onto a lightweight mock Express app ──
function createMockOutstockHarness(queryHandler) {
  const routes = new Map();
  const app = {
    get: (p, ...handlers) => routes.set(`GET ${p}`, handlers),
    post: (p, ...handlers) => routes.set(`POST ${p}`, handlers),
    put: (p, ...handlers) => routes.set(`PUT ${p}`, handlers),
    delete: (p, ...handlers) => routes.set(`DELETE ${p}`, handlers)
  };
  const broadcasts = [];
  const io = {
    emit: (ev, data) => broadcasts.push({ ev, data })
  };
  const db = {
    query: async (sql, params = []) => queryHandler(sql, params)
  };
  const TEST_JWT_SECRET = 'test-outstock-secret-key-2026';
  const signTestToken = (u) => {
    const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
    const payloadObj = {
      ...(u || { id: 'usr_1', role: 'owner', fullName: 'المالك التجريبي', isOwner: true }),
      exp: Math.floor(Date.now() / 1000) + 3600
    };
    const payload = Buffer.from(JSON.stringify(payloadObj)).toString('base64url');
    const sig = crypto.createHmac('sha256', TEST_JWT_SECRET).update(`${header}.${payload}`).digest('base64url');
    return `${header}.${payload}.${sig}`;
  };

  setupOutstockRoutes(app, db, io, TEST_JWT_SECRET, async () => ({}), async () => ({}));

  async function callRoute(method, routePath, { params = {}, query = {}, body = {}, user = null } = {}) {
    const handlers = routes.get(`${method} ${routePath}`);
    assert.ok(handlers && handlers.length > 0, `Route not registered: ${method} ${routePath}`);
    const token = signTestToken(user);
    const req = { params, query, body, headers: { authorization: `Bearer ${token}` } };
    let statusCode = 200;
    let jsonBody = null;
    const res = {
      status(code) { statusCode = code; return this; },
      json(payload) { jsonBody = payload; return this; }
    };
    for (const h of handlers) {
      let nextCalled = false;
      await h(req, res, () => { nextCalled = true; });
      if (!nextCalled && jsonBody !== null) break;
    }
    return { statusCode, body: jsonBody };
  }

  return { routes, broadcasts, callRoute };
}

// ── Test 2: Branch order complaint escalation -> Owner reply -> Procurement ack ──
{
  const executedQueries = [];
  const harness = createMockOutstockHarness(async (sql, params) => {
    executedQueries.push({ sql, params });
    if (sql.includes('FROM public.outstock_orders o') && sql.includes('WHERE o.id = $1')) {
      return {
        rows: [{
          id: 'ord_br_1',
          order_number: 'BR-550',
          order_type: 'branch',
          branch_id: 'b_1',
          branch_name: 'فرع مدينة نصر',
          branch_request_reason: 'عجز أرفف',
          created_at: new Date().toISOString()
        }]
      };
    }
    if (sql.includes('FROM public.outstock_order_items') && sql.includes('WHERE order_id = $1')) {
      return { rows: [{ id: 'it_1', medication_name: 'Augmentin 1g', unit_type: 'pack', quantity: 4, item_status: 'pending' }] };
    }
    if (sql.includes('INSERT INTO public.outstock_order_complaints')) {
      return { rowCount: 1, rows: [] };
    }
    if (sql.includes('UPDATE public.outstock_order_complaints') && sql.includes('owner_responder_name')) {
      return {
        rowCount: 1,
        rows: [{
          id: params[4],
          order_id: 'ord_br_1',
          order_number: 'BR-550',
          order_type: 'branch',
          branch_id: 'b_1',
          branch_name: 'فرع مدينة نصر',
          owner_reply: params[1],
          status: params[0]
        }]
      };
    }
    if (sql.includes('SET procurement_seen_owner_reply_at = CURRENT_TIMESTAMP')) {
      return { rowCount: 1, rows: [{ id: params[0], branch_id: 'b_1', procurement_seen_owner_reply_at: new Date().toISOString() }] };
    }
    return { rowCount: 0, rows: [] };
  });

  // 2a. Escalate branch order complaint
  const compRes = await harness.callRoute('POST', '/api/outstock/orders/:id/complaint', {
    params: { id: 'ord_br_1' },
    body: { complaintType: 'urgent_branch_need', notes: 'نفاذ الرصيد تماماً', pharmacistName: 'د. أحمد' },
    user: { id: 'u_ph', role: 'pharmacy', fullName: 'د. أحمد', isOwner: false }
  });
  assert.equal(compRes.statusCode, 200);
  assert.equal(compRes.body.success, true);
  assert.equal(compRes.body.orderType, 'branch');
  const insertCall = executedQueries.find((q) => q.sql.includes('INSERT INTO public.outstock_order_complaints'));
  assert.ok(insertCall, 'Complaint insert query must execute');
  assert.equal(insertCall.params[5], 'branch', 'order_type must persist as branch');
  assert.ok(harness.broadcasts.some((b) => b.ev === 'outstock:owner_complaint_escalation'));
  assert.ok(harness.broadcasts.some((b) => b.ev === 'outstock:procurement_alert' && b.data.orderType === 'branch'));

  // 2b. Non-owner forbidden from posting Owner reply
  const forbiddenRes = await harness.callRoute('POST', '/api/outstock/owner/complaints/:id/reply', {
    params: { id: 'comp_1' },
    body: { ownerReply: 'غير مصرح' },
    user: { id: 'u_proc', role: 'procurement', isOwner: false }
  });
  assert.equal(forbiddenRes.statusCode, 403);

  // 2c. Owner open reply notifies Procurement & Pharmacy
  harness.broadcasts.length = 0;
  const ownerReplyRes = await harness.callRoute('POST', '/api/outstock/owner/complaints/:id/reply', {
    params: { id: 'comp_1' },
    body: { ownerReply: 'اعتمد التوريد من المخزن الرئيسي فوراً', closeComplaint: false },
    user: { id: 'owner_1', role: 'owner', fullName: 'سيف', isOwner: true }
  });
  assert.equal(ownerReplyRes.statusCode, 200);
  assert.equal(ownerReplyRes.body.complaint.status, 'owner_replied');
  assert.ok(harness.broadcasts.some((b) => b.ev === 'outstock:owner_replied_complaint'));
  assert.ok(harness.broadcasts.some((b) => b.ev === 'outstock:procurement_alert' && b.data.type === 'owner_complaint_reply'));
  assert.ok(harness.broadcasts.some((b) => b.ev === 'outstock:branch_complaint_reply'));

  // 2d. Procurement ack marks owner reply as seen
  const ackRes = await harness.callRoute('POST', '/api/outstock/procurement/complaints/:id/ack-owner-reply', {
    params: { id: 'comp_1' },
    user: { id: 'u_proc', role: 'procurement_manager', isOwner: false }
  });
  assert.equal(ackRes.statusCode, 200);
  assert.equal(ackRes.body.success, true);

  console.log('✅ Test 2 Passed: Full branch order complaint -> Owner reply -> Procurement ack contract verified');
  passed++;
}

// ── Test 3: Owner Overview CTE SQL, Notifications Unread Owner Replies, Honest iSupply, Financial Engine ──
{
  const sqlLog = [];
  const harness = createMockOutstockHarness(async (sql, params) => {
    sqlLog.push(sql);
    if (sql.includes('WITH order_agg AS')) {
      return { rows: [{ id: 'b1', name: 'فرع 1', total_orders: 5, delivered_orders: 4, staging_stock_qty: 10 }] };
    }
    if (sql.includes('SELECT COUNT(*) as total_orders') || sql.includes('FROM public.outstock_orders o')) {
      return { rows: [{ total_orders: 5, delivered_orders: 4, pending_complaints_count: 2 }] };
    }
    if (sql.includes('SELECT * FROM public.outstock_isupply_config')) {
      return { rows: [{ account_phone: '', auth_token: '' }] };
    }
    if (sql.includes('FROM public.outstock_order_complaints')) {
      return { rows: [{ count: 3, pending_proc: 2, unread_owner_replies: 1, open_cnt: 3, updates_cnt: 1, total_all: 3 }] };
    }
    return { rows: [{ count: 0 }] };
  });

  // Duplicate /settings route removed verification
  const managerSrc = fs.readFileSync(path.resolve('server/outstock-manager.js'), 'utf8');
  const getSettingsMatches = managerSrc.match(/app\.get\('\/api\/outstock\/settings'/g) || [];
  assert.equal(getSettingsMatches.length, 1, 'Duplicate GET /api/outstock/settings must be removed');
  assert.ok(!managerSrc.includes('const mockSessionSuccess = true'), 'Simulated mockSessionSuccess must be removed');
  assert.ok(!managerSrc.includes('mock_data') && !managerSrc.includes('fallbackMeds'), 'Hardcoded fallbackMeds must be removed');

  // Owner Overview non-Cartesian SQL check
  const ovRes = await harness.callRoute('GET', '/api/outstock/owner/overview');
  assert.equal(ovRes.statusCode, 200);
  assert.ok(sqlLog.some((s) => s.includes('WITH order_agg AS') && s.includes('stock_agg AS')), 'Overview must separate order_agg and stock_agg CTEs');

  // Honest iSupply test-session rejection when unconfigured
  const isupplyRes = await harness.callRoute('POST', '/api/outstock/isupply/test-session', { body: { accountPhone: '' } });
  assert.equal(isupplyRes.statusCode, 400);
  assert.equal(isupplyRes.body.isConnected, false);

  // Notifications summary includes procurementOwnerRepliesUnreadCount & fixes ownerPendingComplaintsCount IN clause
  const notifRes = await harness.callRoute('GET', '/api/outstock/notifications/summary', { query: { branchId: 'b1' } });
  assert.equal(notifRes.statusCode, 200);
  assert.ok('procurementOwnerRepliesUnreadCount' in notifRes.body.counts, 'Summary must include procurementOwnerRepliesUnreadCount');
  assert.ok(sqlLog.some((s) => s.includes("status IN ('pending', 'pending_procurement', 'pending_owner')")));

  // Financial report engine SQL check
  const finQueries = [];
  const finMockDb = {
    query: async (sql, params) => {
      finQueries.push({ sql, params });
      if (sql.includes('delivered_discounts_total')) {
        return { rows: [{ delivered_count: 3, delivered_sales_total: 1000, delivered_paid_total: 800, delivered_discounts_total: 120 }] };
      }
      if (sql.includes('approved_returns_total')) {
        return { rows: [{ approved_returns_total: 100, approved_returns_count: 1 }] };
      }
      if (sql.includes('known_cost_total')) {
        return { rows: [{ known_cost_total: 600, cost_covered_sales: 900 }] };
      }
      if (sql.includes('branch_id as branch_id')) {
        return { rows: [{ branch_id: 'b1', branch_name: 'فرع 1', total_orders: 3, delivered_orders: 3, delivered_sales: 1000, active_deposits: 0, pending_amount: 0, lost_revenue: 0 }] };
      }
      return { rows: [{ active_count: 0, active_deposits_total: 0, active_pipeline_total: 0, active_remaining_total: 0, lost_items_count: 0, lost_revenue_total: 0 }] };
    }
  };
  const finRes = await getFinancialReportsData(finMockDb, { fromDate: '2026-12-01', toDate: '2026-12-08' });
  assert.equal(finRes.success, true);
  assert.equal(finRes.kpis.deliveredSales, 1000);
  assert.equal(finRes.kpis.netSalesAfterReturns, 900);
  assert.equal(finRes.kpis.estimatedGrossProfit, 300);
  assert.equal(finRes.kpis.grossMarginPct, 33.3);
  assert.ok(finQueries.some((q) => q.sql.includes("AT TIME ZONE 'Africa/Cairo')")), 'Financial report queries must filter using Africa/Cairo timezone');
  assert.ok(finQueries.some((q) => q.sql.includes("COALESCE(o.order_type, 'customer') <> 'branch'")), 'Financial reports must exclude internal branch stock orders from customer sales');

  console.log('✅ Test 3 Passed: Overview CTE, Notifications unread count, Honest iSupply, Financial Gross Profit & Cairo TZ verified');
  passed++;
}

// ── Test 4: SLA Cairo parity & Frontend UI contract checks ──
{
  const start = '2026-12-03T16:30:00+02:00'; // Thursday 16:30 Cairo
  const end = '2026-12-05T10:30:00+02:00';   // Saturday 10:30 Cairo (Friday excluded)
  const cfg = { excludedDays: [5], workStartHour: 9, workStartMinute: 0, workEndHour: 18, workEndMinute: 0, useWorkingHoursOnly: true };
  assert.equal(calculateNetBusinessMinutes(start, end, cfg), 180);
  assert.equal(calculateNetBusinessMinutesServer(start, end, cfg), 180);

  const systemViewSrc = fs.readFileSync(path.resolve('src/components/outstock/OutstockSystemView.jsx'), 'utf8');
  assert.ok(systemViewSrc.includes("'owner_returns'"), 'OutstockSystemView ownerTabs must include owner_returns');
  assert.ok(systemViewSrc.includes('outstock:inspect_medication'), 'OutstockSystemView must listen for outstock:inspect_medication');

  const kpiSrc = fs.readFileSync(path.resolve('src/components/outstock/owner/OwnerProcurementTeamKpiTab.jsx'), 'utf8');
  assert.ok(!kpiSrc.includes("s.includes('available')"), "KPI tab must NOT use s.includes('available') which matches unavailable");
  assert.ok(!kpiSrc.includes('|| 999'), 'KPI tab must NOT use hardcoded 999 minutes fallback');

  const medsSrc = fs.readFileSync(path.resolve('src/components/outstock/owner/OwnerMedicationsPricingTab.jsx'), 'utf8');
  assert.ok(!medsSrc.includes('26633') && !medsSrc.includes('|| 124'), 'OwnerMedicationsPricingTab must NOT contain hardcoded 26633 or 124 stats');

  const autoSrc = fs.readFileSync(path.resolve('src/components/outstock/pharmacy/MedicationAutocompleteInput.jsx'), 'utf8');
  assert.ok(!autoSrc.includes('LOCAL_FALLBACK_MEDS'), 'MedicationAutocompleteInput must NOT contain hardcoded LOCAL_FALLBACK_MEDS');

  const cssSrc = fs.readFileSync(path.resolve('src/components/outstock/outstock.css'), 'utf8');
  assert.ok(cssSrc.includes('.outstock-modal {'), 'outstock.css must define .outstock-modal class');
  assert.ok(cssSrc.includes('outstock-printing-a4'), 'outstock.css must scope 72mm print away from A4 reports');

  console.log('✅ Test 4 Passed: SLA Cairo parity + All Frontend/CSS audit contracts verified');
  passed++;
}

console.log(`\n🎉 All ${passed}/4 OutStock Owner & Branch Order Complaints tests passed!`);
process.exit(0);
