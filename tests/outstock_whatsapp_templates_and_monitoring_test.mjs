import assert from 'node:assert/strict';
import {
  OUTSTOCK_TEMPLATE_GROUPS,
  OUTSTOCK_TEMPLATE_CATALOG,
  normalizeOutstockTemplatesConfig,
  renderOutstockTemplate
} from '../server/outstock-whatsapp-templates.js';
import {
  OUTSTOCK_TEMPLATE_CATALOG as CLIENT_CATALOG,
  renderOutstockClientTemplate,
  validateOutstockTemplatePlaceholders
} from '../src/utils/outstockWhatsappTemplates.js';
import {
  normalizeMonitoringConfig,
  calculateNetBusinessMinutesServer,
  formatOutstockMonitoringWhatsAppMessage,
  buildOutstockMonitoringPdfHtml
} from '../server/outstock-monitoring-engine.js';
import { calculateNetBusinessMinutes } from '../src/utils/outstockSlaEngine.js';

let passed = 0;

// Test 1: Server & Client template catalogs are aligned and complete
{
  assert.equal(OUTSTOCK_TEMPLATE_GROUPS.length, 6, 'Expected 6 OutStock template groups');
  const serverKeys = OUTSTOCK_TEMPLATE_CATALOG.map((t) => t.key).sort();
  const clientKeys = CLIENT_CATALOG.map((t) => t.key).sort();
  assert.deepEqual(serverKeys, clientKeys, 'Server and client OutStock template keys must match 100%');
  assert.ok(serverKeys.length >= 30, `Expected >= 30 templates, got ${serverKeys.length}`);
  console.log(`✅ Test 1 Passed: Server & Client template catalogs match (${serverKeys.length} templates across 6 groups)`);
  passed++;
}

// Test 2: Template normalization, custom override, disable flag, and Arabic aliases
{
  const cfg = normalizeOutstockTemplatesConfig({
    configRevision: 3,
    templates: {
      order_arrived: { text: 'أهلاً {customer_name} طلبك #{order_number} جاهز في {الفرع}', enabled: true },
      chronic_reminder: { text: 'مخصص', enabled: false }
    }
  });
  assert.equal(cfg.configRevision, 3);
  assert.equal(cfg.templates.order_arrived.isCustomized, true);
  assert.equal(cfg.templates.order_confirmation.isCustomized, false);

  const rendered = renderOutstockTemplate('order_arrived', {
    customer_name: 'أحمد',
    order_number: '991',
    branch_name: 'فرع المعادي'
  }, cfg);
  assert.equal(rendered, 'أهلاً أحمد طلبك #991 جاهز في فرع المعادي');

  const disabledRender = renderOutstockTemplate('chronic_reminder', { customer_name: 'س' }, cfg);
  assert.equal(disabledRender, null, 'Disabled template must return null');

  const clientRender = renderOutstockClientTemplate('order_arrived', {
    customer_name: 'أحمد',
    order_number: '991',
    branch_name: 'فرع المعادي'
  }, cfg);
  assert.equal(clientRender, rendered);
  console.log('✅ Test 2 Passed: Template normalization, overrides, disable toggle, and Arabic aliases work identically');
  passed++;
}

// Test 3: Placeholder validation
{
  const ok = validateOutstockTemplatePlaceholders('مرحباً {customer_name} رقم #{order_number}', ['customer_name', 'order_number']);
  assert.equal(ok.isValid, true);

  const unbalanced = validateOutstockTemplatePlaceholders('مرحباً {customer_name', ['customer_name']);
  assert.equal(unbalanced.isValid, false);
  assert.equal(unbalanced.unbalancedBraces, true);

  const unknown = validateOutstockTemplatePlaceholders('مرحباً {unknown_field}', ['customer_name']);
  assert.equal(unknown.isValid, false);
  assert.deepEqual(unknown.unknownTokens, ['unknown_field']);
  console.log('✅ Test 3 Passed: Placeholder validator catches unbalanced braces and unknown tokens');
  passed++;
}

// Test 4: Multi-owner recipients and schedule config normalization
{
  const monCfg = normalizeMonitoringConfig({
    enabled: true,
    frequency: 'weekly',
    dispatchTime: '21:30',
    scheduledDays: [0, 4],
    reportRangeMode: 'last_7_days',
    attachPdf: true,
    recipientPhones: [
      { phone: '01092005213', label: 'المالك', active: true },
      { phone: '201092005213', label: 'مكرر', active: true },
      { phone: '01124633223', label: 'الشريك', active: false }
    ]
  });
  assert.equal(monCfg.enabled, true);
  assert.equal(monCfg.frequency, 'weekly');
  assert.equal(monCfg.dispatchTime, '21:30');
  assert.deepEqual(monCfg.scheduledDays, [0, 4]);
  assert.equal(monCfg.recipientPhones.length, 2, 'Duplicate international/local phone should be deduplicated');
  assert.equal(monCfg.recipientPhones[0].phone, '01092005213');
  assert.equal(monCfg.recipientPhones[1].active, false);
  console.log('✅ Test 4 Passed: Multi-owner phone deduplication and schedule config normalization verified');
  passed++;
}

// Test 5: Business-Hours SLA engine parity between frontend and server
{
  const start = '2026-11-26T16:30:00+02:00'; // Thursday 16:30
  const end = '2026-11-28T10:30:00+02:00';   // Saturday 10:30 (Friday excluded)
  const cfg = { excludedDays: [5], workStartHour: 9, workStartMinute: 0, workEndHour: 18, workEndMinute: 0, useWorkingHoursOnly: true };
  const clientMins = calculateNetBusinessMinutes(start, end, cfg);
  const serverMins = calculateNetBusinessMinutesServer(start, end, cfg);
  assert.equal(serverMins, clientMins, 'Server and client SLA minutes must match');
  assert.equal(serverMins, 180, 'Expected 90 mins Thu + 90 mins Sat = 180 mins');
  console.log('✅ Test 5 Passed: Business-Hours SLA engine parity verified (180 net mins across Friday exclusion)');
  passed++;
}

// Test 6: Comprehensive Monitoring WhatsApp Message & Executive PDF HTML generation
{
  const mockReport = {
    meta: {
      orgName: 'صيدليات مداواة',
      pharmacyLogo: '',
      slogan: 'رعاية دوائية متكاملة',
      fromDate: '2026-11-27',
      toDate: '2026-11-27',
      periodLabel: 'اليوم (2026-11-27)',
      branchId: 'all',
      branchScopeLabel: 'كافة الفروع (2 فرع)',
      includedSections: {
        financial: true,
        branches: true,
        procurementKpi: true,
        procurementReplies: true,
        customerOrders: true,
        deficiencies: true,
        complaintsAndSuppliers: true
      },
      generatedAt: '2026-11-27 14:00',
      healthScore: 88,
      healthBadge: '🟢 ممتاز'
    },
    financial: {
      totalOrders: 24,
      deliveredOrders: 18,
      deliveredSales: 18450,
      deliveredDiscounts: 150,
      totalDeposits: 4200,
      pendingReceivables: 5100,
      collectionRate: 78.3,
      lostRevenueTotal: 950,
      salesDeltaPct: 12.5,
      employeeSales: [{ emp_name: 'د. أحمد', emp_code: '101', total_orders: 10, delivered_orders: 8, delivered_sales: 9200 }]
    },
    branches: {
      totalBranches: 2,
      branchStockOrders: 4,
      customerOrdersCount: 20,
      transferredOrdersCount: 2,
      pendingOrdersCount: 3,
      readyOrdersCount: 5,
      matrix: [
        { id: 'b1', name: 'فرع المعادي', totalOrders: 14, deliveredOrders: 11, pendingOrders: 2, readyOrders: 3, transferredOrders: 1, deliveredSales: 12000, depositsCollected: 2500, remainingAmount: 3000, stagingStockQty: 6 },
        { id: 'b2', name: 'فرع الدقي', totalOrders: 10, deliveredOrders: 7, pendingOrders: 1, readyOrders: 2, transferredOrders: 1, deliveredSales: 6450, depositsCollected: 1700, remainingAmount: 2100, stagingStockQty: 3 }
      ],
      stuckReadyOrders: [{ order_number: 'ORD-101', branch_name: 'فرع المعادي', customer_name: 'خالد', remaining_amount: 120, whatsapp_notified_at: null }]
    },
    procurement: {
      totalHandled: 30,
      suppliedCount: 22,
      modifiedCount: 3,
      inPreparationCount: 2,
      unavailableCount: 3,
      pendingCount: 0,
      fulfillmentRate: 89,
      avgResponseFormatted: '32 دقيقة',
      slaBucketsCount: { fast: 15, standard: 8, late: 5, critical: 2 },
      allLivePendingCount: 3,
      criticalDelayedItems: [],
      teamKpis: [{ name: 'أ. محمود', totalHandled: 25, fulfilled: 22, modified: 3, inPreparation: 0, unavailable: 3, fulfillmentRate: 88, avgResponseFormatted: '30 دقيقة', totalValue: 16500 }],
      repliedItemsDetails: [{ medicationName: 'Panadol Extra', branchName: 'فرع المعادي', orderNumber: 'ORD-205', quantity: 2, originalQuantity: 2, unitType: 'علبة', decision: 'تم التوفير', decisionCode: 'supplied', repliedBy: 'أ. محمود', responseMinutes: 25, notes: 'متاح' }],
      inquiriesTotal: 5,
      inquiriesPendingCount: 1,
      inquiriesRepliedCount: 4
    },
    customersAndReturns: {
      partiallyDeliveredCount: 1,
      overdueOrders: [],
      wallet: { totalLiability: 1200, customersWithBalance: 4 },
      returns: { total: 2, pendingCount: 1, approvedCount: 1, rejectedCount: 0 }
    },
    deficiencies: {
      activeShortages: 6,
      medShortages: 5,
      cosmShortages: 1,
      restockedWaitingContact: 2,
      restockedContacted: 3,
      topLostMeds: [{ medication_name: 'Ozempic 1mg', total_lost_qty: 2, orders_count: 2, branches_count: 2, total_lost_amount: 950 }],
      items: [{ medication_name: 'Ozempic 1mg', branch_name: 'فرع المعادي', requested_quantity: 2, unit_type: 'pack', customer_name: 'عميل', status: 'market_shortage' }]
    },
    complaintsAndSuppliers: {
      complaintsTotal: 2,
      pendingOwnerComplaintsCount: 1,
      resolvedComplaintsCount: 1,
      complaintsList: [{ order_number: 'ORD-99', resolved_branch_name: 'فرع المعادي', complaint_type: 'delayed_response', notes: 'تأخر الرد', procurement_reply: 'تم الطلب من الموزع', status: 'pending_owner' }],
      suppliers: { invoicesCount: 3, invoicesTotal: 35000, invoicesDiscounts: 4500, totalOpenPayables: 12000, paymentsCount: 2, paymentsTotal: 15000, receiptsCount: 3, receiptsTotalQty: 140, withdrawalsCount: 2, withdrawalsTotal: 8000 }
    },
    urgentAlerts: ['يوجد 1 شكوى فرع مصعدة بانتظار قرار المالك.']
  };

  const waMsg = formatOutstockMonitoringWhatsAppMessage(mockReport);
  assert.ok(waMsg.includes('صيدليات مداواة'), 'WhatsApp digest must include org name');
  assert.ok(waMsg.includes('88%'), 'WhatsApp digest must include health score');
  assert.ok(waMsg.includes('18,450.00'), 'WhatsApp digest must include delivered sales');

  const pdfHtml = buildOutstockMonitoringPdfHtml(mockReport);
  assert.ok(pdfHtml.includes('<!DOCTYPE html>'), 'PDF HTML must be a full HTML document');
  assert.ok(pdfHtml.includes('<svg'), 'PDF HTML must include embedded SVG charts');
  assert.ok(pdfHtml.includes('Panadol Extra'), 'PDF HTML must include procurement replies table');
  assert.ok(pdfHtml.includes('Ozempic 1mg'), 'PDF HTML must include top lost medicines');
  console.log('✅ Test 6 Passed: WhatsApp executive digest & multi-page SVG PDF HTML verified');
  passed++;
}

console.log(`\n🎉 All ${passed}/6 OutStock WhatsApp Templates & Monitoring tests passed!`);
