import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import ExcelJS from 'exceljs';

const pkg = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf8'));

let passed = 0;

// Test 1: exceljs must be in production dependencies
{
  assert.ok(pkg.dependencies && pkg.dependencies.exceljs, 'exceljs must be in dependencies for server Docker builds');
  console.log('✅ Test 1 Passed: exceljs is in production dependencies');
  passed++;
}

// Test 2: Schema helper creates all 4 procurement whatsapp tables & migrates general_settings phones
{
  const mod = await import('../server/outstock-procurement-wa-control.js');
  assert.equal(typeof mod.ensureProcurementWhatsAppSchema, 'function');

  const queries = [];
  const mockDb = {
    query: async (sql, params = []) => {
      queries.push({ sql: String(sql), params });
      if (String(sql).includes('SELECT COUNT(*)') && String(sql).includes('outstock_procurement_whatsapp_recipients')) {
        return { rows: [{ cnt: '0' }] };
      }
      if (String(sql).includes("setting_key = 'general_settings'")) {
        return {
          rows: [{
            setting_value: {
              procurementWhatsappPhone: '01012345678',
              cosmeticsWhatsappPhone: '01198765432'
            }
          }]
        };
      }
      return { rows: [] };
    }
  };

  await mod.ensureProcurementWhatsAppSchema(mockDb);
  const allSql = queries.map((q) => q.sql).join('\n');
  assert.ok(allSql.includes('outstock_procurement_whatsapp_recipients'), 'Must create recipients table');
  assert.ok(allSql.includes('outstock_procurement_wa_dispatches'), 'Must create dispatches table');
  assert.ok(allSql.includes('outstock_procurement_wa_tokens'), 'Must create tokens table');
  assert.ok(allSql.includes('outstock_procurement_wa_schedules'), 'Must create schedules table');

  const insertQueries = queries.filter((q) => q.sql.includes('INSERT INTO public.outstock_procurement_whatsapp_recipients'));
  assert.equal(insertQueries.length, 2, 'Should auto-seed procurement & cosmetics phones from general_settings');
  console.log('✅ Test 2 Passed: 4 PostgreSQL tables & auto-seed verified');
  passed++;
}

// Test 3: WhatsApp server routing helper & document payload support
{
  process.env.WA_DISABLE_AUTO_BOOT = 'true';
  const waMod = await import('../server/whatsapp-server.js');
  assert.equal(typeof waMod.shouldRouteToProcurementBot, 'function');

  assert.equal(waMod.shouldRouteToProcurementBot('اوامر المشتريات', false), true);
  assert.equal(waMod.shouldRouteToProcurementBot('أوامر المشتريات', false), true);
  assert.equal(waMod.shouldRouteToProcurementBot('مساعدة المشتريات', false), true);
  assert.equal(waMod.shouldRouteToProcurementBot('!اوامر', false), true);
  assert.equal(waMod.shouldRouteToProcurementBot('تقرير فرع المعادي دواء اكسل', false), true);
  assert.equal(waMod.shouldRouteToProcurementBot('طلبات الفروع', false), true);
  assert.equal(waMod.shouldRouteToProcurementBot('متوفر P104', false), true);
  assert.equal(waMod.shouldRouteToProcurementBot('كمية 3 P104 رصيد محدود', false), true);
  assert.equal(waMod.shouldRouteToProcurementBot('تجهيز P104 غدا', false), true);
  assert.equal(waMod.shouldRouteToProcurementBot('غير متوفر P104 نقص مصنع', false), true);
  assert.equal(waMod.shouldRouteToProcurementBot('الكل متوفر', true), true);
  assert.equal(waMod.shouldRouteToProcurementBot('P101 متوفر\nP102 غير متوفر نقص شركة', false), true);

  assert.equal(waMod.shouldRouteToProcurementBot('السلام عليكم اخبارك ايه', false), false);
  assert.equal(waMod.shouldRouteToProcurementBot('!طلبات', false), false);
  assert.equal(waMod.shouldRouteToProcurementBot('موافق RQ12', false), false);
  console.log('✅ Test 3 Passed: shouldRouteToProcurementBot accurately classifies commands');
  passed++;
}

// Test 4: Luxury ExcelJS multi-sheet workbook generation with separated statuses, hyperlinks, and privacy
{
  const { buildProcurementReportExcelBuffer } = await import('../server/outstock-procurement-excel.js');
  const sampleReport = {
    branchScopeLabel: 'فرع المعادي، فرع النخيل',
    categoryScopeLabel: 'كافة التصنيفات',
    summary: { totalItems: 4, totalQuantity: 12, pendingCount: 1, inPreparationCount: 1, unavailableCount: 1 },
    itemsByStatus: {
      pending: [{ itemId: 'it1', orderNumber: 'ORD-101', branchName: 'فرع المعادي', orderType: 'customer', hasPaidDeposit: true, itemType: 'medication', medicationName: 'كونكور 5 مجم', unitType: 'pack', quantity: 3, normalizedStatus: 'pending', shortCode: 'P101', bestSupplierMatch: { supplierName: 'ابن سينا', discountPercent: 25, unitPrice: 45 } }],
      in_preparation: [{ itemId: 'it2', orderNumber: 'ORD-102', branchName: 'فرع النخيل', orderType: 'branch', itemType: 'medical_supplies', medicationName: 'سرنجات 5 سم', unitType: 'pack', quantity: 5, normalizedStatus: 'in_preparation', shortCode: 'P102' }],
      available_by_procurement: [{ itemId: 'it3', orderNumber: 'ORD-103', branchName: 'فرع المعادي', orderType: 'customer', itemType: 'cosmetics', medicationName: 'لاروش غسول', unitType: 'pack', quantity: 2, normalizedStatus: 'available_by_procurement', shortCode: 'P103' }],
      unavailable_in_market: [{ itemId: 'it4', orderNumber: 'ORD-104', branchName: 'فرع المعادي', orderType: 'customer', itemType: 'medication', medicationName: 'كليكسان 40', unitType: 'pack', quantity: 2, normalizedStatus: 'unavailable_in_market', procurementNotes: 'نقص مصنع', shortCode: 'P104' }],
      delivered: []
    },
    aggregatedItems: [
      { medicationName: 'كونكور 5 مجم', itemType: 'medication', unitType: 'pack', totalQuantity: 3, avgUnitPrice: 60, branchesSummary: 'فرع المعادي (3)', shortCodes: ['P101'], bestSupplierMatch: { supplierName: 'ابن سينا', discountPercent: 25, unitPrice: 45 } }
    ],
    allItems: [],
    deficiencies: [{ branchName: 'فرع المعادي', medicationName: 'كليكسان 40', itemType: 'medication', unitType: 'pack', totalRequestedQty: 2, waitingCustomersCount: 2 }]
  };

  const excelRes = await buildProcurementReportExcelBuffer(sampleReport, {
    splitByStatus: true,
    includeDeficienciesSheet: true,
    actionLinksMap: { it1: 'https://example.com/api/outstock/wa-action/view/tok1' },
    batchPortalUrl: 'https://example.com/api/outstock/wa-action/view/batch1'
  });

  assert.ok(Buffer.isBuffer(excelRes.buffer) && excelRes.buffer.length > 5000, 'Excel buffer must be valid non-empty xlsx');
  assert.ok(excelRes.sheetsCount >= 6, `Expected >= 6 sheets (Summary + Agg + 4 Statuses + Deficiencies), got ${excelRes.sheetsCount}`);

  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(excelRes.buffer);
  assert.ok(wb.getWorksheet('الملخص التنفيذي'), 'Executive summary sheet missing');
  assert.ok(wb.getWorksheet('كشف المشتريات المجمع'), 'Aggregated sheet missing');
  assert.ok(wb.getWorksheet('⏳ بانتظار القرار'), 'Pending sheet missing');
  assert.ok(wb.getWorksheet('🚚 قيد التجهيز'), 'In preparation sheet missing');
  assert.ok(wb.getWorksheet('⚠️ النواقص الحرجة'), 'Unavailable sheet missing');
  assert.ok(wb.getWorksheet('سجل أدوية النواقص'), 'Deficiencies sheet missing');
  const pendingSheet = wb.getWorksheet('⏳ بانتظار القرار');
  assert.equal(pendingSheet.views[0].rightToLeft, true, 'Sheet must be RTL');
  assert.equal(pendingSheet.getRow(4).getCell(15).value?.hyperlink, 'https://example.com/api/outstock/wa-action/view/tok1');

  console.log(`✅ Test 4 Passed: Luxury ExcelJS generated (${excelRes.sheetsCount} sheets, RTL, hyperlinks & status tabs)`);
  passed++;
}

// Test 5: Status-separated & chunked WhatsApp text formatting + category permissions
{
  const {
    normalizeCategoryList,
    formatProcurementReportWhatsAppChunks,
    splitTextIntoSafeChunks
  } = await import('../server/outstock-procurement-reports.js');

  assert.deepEqual(
    normalizeCategoryList('all', { role: 'cosmetics_officer' }),
    ['cosmetics'],
    'Cosmetics officer must strictly receive cosmetics only'
  );
  assert.deepEqual(
    normalizeCategoryList('medication', { role: 'cosmetics_officer' }),
    [],
    'Cosmetics officer must not receive medications'
  );

  const chunks = await formatProcurementReportWhatsAppChunks(null, {
    branchScopeLabel: 'كافة الفروع',
    categoryScopeLabel: 'أدوية ومستلزمات',
    requestedStatuses: ['pending', 'in_preparation', 'unavailable_in_market'],
    itemsByStatus: {
      pending: [{ itemId: '1', medicationName: 'كونكور 5', unitType: 'pack', quantity: 2, branchName: 'المعادي', hasPaidDeposit: true }],
      in_preparation: [{ itemId: '2', medicationName: 'أوجمنتين 1 جم', unitType: 'pack', quantity: 4, branchName: 'المعادي' }],
      available_by_procurement: [],
      unavailable_in_market: [],
      delivered: []
    },
    allItems: [],
    deficiencies: [{ branchName: 'المعادي', medicationName: 'كليكسان 40', unitType: 'pack', totalRequestedQty: 3, waitingCustomersCount: 2 }]
  }, {
    splitByStatus: true,
    includeDeficienciesMessage: true,
    shortCodeByItemId: { '1': 'P101', '2': 'P102' },
    batchPortalUrl: 'https://example.com/wa/batch'
  });

  assert.equal(chunks.length, 3, 'Should emit separate messages for pending, in_preparation, and deficiencies');
  assert.ok(chunks[0].includes('P101') && chunks[0].includes('كونكور 5'));
  assert.ok(chunks[1].includes('P102') && chunks[1].includes('أوجمنتين'));
  assert.ok(chunks[2].includes('كليكسان 40') && chunks[2].includes('2 عميل'));

  const longText = Array.from({ length: 120 }, (_, i) => `Line ${i + 1}: Item sample description with details`).join('\n');
  const splitChunks = splitTextIntoSafeChunks(longText, 500);
  assert.ok(splitChunks.length > 3 && splitChunks.every((c) => c.length <= 500), 'Safe chunker must respect maxLen');
  console.log('✅ Test 5 Passed: Status-separated WhatsApp chunks & cosmetics isolation verified');
  passed++;
}

// Test 6: Procurement Manager recipient management permissions, command parser, and Help command
{
  const {
    canManageProcurementRecipients,
    parseProcurementWhatsAppCommand,
    buildProcurementCommandsHelpMessage,
    executeProcurementDecisionsAtomic
  } = await import('../server/outstock-procurement-wa-control.js');

  assert.equal(canManageProcurementRecipients({ role: 'owner' }), true);
  assert.equal(canManageProcurementRecipients({ role: 'procurement_manager' }), true);
  assert.equal(canManageProcurementRecipients({ role: 'outstock_procurement_manager' }), true);
  assert.equal(canManageProcurementRecipients({ isProcurementManager: true }), true);
  assert.equal(canManageProcurementRecipients({ role: 'procurement_officer' }), false);

  assert.deepEqual(parseProcurementWhatsAppCommand('اوامر المشتريات'), { type: 'help' });
  const repCmd = parseProcurementWhatsAppCommand('تقرير فرع المعادي دواء اكسل');
  assert.equal(repCmd.type, 'report');
  assert.equal(repCmd.wantsExcel, true);
  assert.equal(repCmd.category, 'medication');
  assert.equal(repCmd.branchQuery, 'المعادي');

  const multiCmd = parseProcurementWhatsAppCommand('P101 متوفر\nP102 كمية 3 رصيد محدود\nP103 تجهيز غدا\nP104 غير متوفر نقص مصنع');
  assert.equal(multiCmd.type, 'multi_line');
  assert.equal(multiCmd.items.length, 4);
  assert.equal(multiCmd.items[1].modifiedQuantity, 3);
  assert.equal(multiCmd.items[2].action, 'in_preparation');
  assert.equal(multiCmd.items[3].action, 'unavailable');
  assert.equal(multiCmd.items[3].notes, 'نقص مصنع');

  const allCmd = parseProcurementWhatsAppCommand('الكل غير متوفر سحب تشغيلة');
  assert.equal(allCmd.type, 'batch_all');
  assert.equal(allCmd.action, 'unavailable');
  assert.equal(allCmd.notes, 'سحب تشغيلة');

  // Help message adapts to permissions
  const fullHelp = buildProcurementCommandsHelpMessage({
    label: 'د. أحمد',
    role: 'procurement_manager',
    can_request_reports: true,
    can_decide_via_whatsapp: true,
    can_modify_quantity: true
  });
  assert.ok(fullHelp.includes('تقرير المشتريات اكسل') && fullHelp.includes('كمية 3 P101') && fullHelp.includes('الكل متوفر'));

  const readOnlyHelp = buildProcurementCommandsHelpMessage({
    label: 'مراقب',
    role: 'procurement_officer',
    can_request_reports: true,
    can_decide_via_whatsapp: false
  });
  assert.ok(readOnlyHelp.includes('تقرير المشتريات') && !readOnlyHelp.includes('كمية 3 P101'));

  // Atomic concurrency check prevents double decision on already-decided item
  const mockDbConflict = {
    query: async (sql) => {
      if (String(sql).includes('FROM public.outstock_order_items')) {
        return {
          rows: [{
            id: 'it_done',
            medication_name: 'بنادول أزرق',
            item_status: 'available_by_procurement',
            procurement_replied_by: 'د. سارة'
          }]
        };
      }
      return { rows: [] };
    }
  };
  const conflictRes = await executeProcurementDecisionsAtomic(mockDbConflict, null, {
    actions: [{ itemId: 'it_done', branchId: 'br1', medicationName: 'بنادول أزرق', action: 'available' }]
  }, {
    executeSingleItemProcurementAction: async () => { throw new Error('Should not execute on already-decided item'); }
  });
  assert.equal(conflictRes.alreadyDecided, true);
  assert.ok(conflictRes.error.includes('د. سارة'));

  console.log('✅ Test 6 Passed: Permissions, multi-line/batch parser, help command & atomic lock verified');
  passed++;
}

// Test 7: New WhatsApp commands routing & parsing (مشتريات, تقارير الفروع, تقرير الادوية متناقص, الاصناف المنفصلة, الاثنين, تفعيل/ايقاف, بدائل, استعلام)
{
  process.env.WA_DISABLE_AUTO_BOOT = 'true';
  const waMod = await import('../server/whatsapp-server.js');
  const ctlMod = await import('../server/outstock-procurement-wa-control.js');

  assert.equal(waMod.shouldRouteToProcurementBot('مشتريات', false), true);
  assert.equal(waMod.shouldRouteToProcurementBot('تقارير الفروع', false), true);
  assert.equal(waMod.shouldRouteToProcurementBot('تقرير الادوية متناقص', false), true);
  assert.equal(waMod.shouldRouteToProcurementBot('الاصناف المنفصلة', false), true);
  assert.equal(waMod.shouldRouteToProcurementBot('تقرير المشتريات الاثنين', false), true);
  assert.equal(waMod.shouldRouteToProcurementBot('ايقاف اوامر المشتريات', false), true);
  assert.equal(waMod.shouldRouteToProcurementBot('تفعيل اوامر المشتريات', false), true);
  assert.equal(waMod.shouldRouteToProcurementBot('ايقاف رسائل المشتريات', false), true);
  assert.equal(waMod.shouldRouteToProcurementBot('بدائل P101', false), true);
  assert.equal(waMod.shouldRouteToProcurementBot('استعلام كونكور', false), true);

  const cmd1 = ctlMod.parseProcurementWhatsAppCommand('تقرير الادوية متناقص');
  assert.equal(cmd1.type, 'report');
  assert.equal(cmd1.wantsDeficiencies, true);

  const cmd2 = ctlMod.parseProcurementWhatsAppCommand('الاصناف المنفصلة');
  assert.equal(cmd2.type, 'report');
  assert.equal(cmd2.wantsIndividual, true);

  const cmd3 = ctlMod.parseProcurementWhatsAppCommand('تقرير المشتريات الاثنين');
  assert.equal(cmd3.type, 'report');
  assert.equal(cmd3.explicitFormat, 'both');

  const cmd4 = ctlMod.parseProcurementWhatsAppCommand('تقرير المشتريات نص');
  assert.equal(cmd4.type, 'report');
  assert.equal(cmd4.explicitFormat, 'text');

  assert.deepEqual(ctlMod.parseProcurementWhatsAppCommand('ايقاف اوامر المشتريات'), { type: 'bot_control', action: 'disable_commands' });
  assert.deepEqual(ctlMod.parseProcurementWhatsAppCommand('تفعيل رسائل المشتريات'), { type: 'bot_control', action: 'enable_alerts' });
  assert.deepEqual(ctlMod.parseProcurementWhatsAppCommand('بدائل P101'), { type: 'substitutes', shortCode: 'P101' });
  assert.deepEqual(ctlMod.parseProcurementWhatsAppCommand('استعلام كونكور'), { type: 'med_lookup', query: 'كونكور' });

  console.log('✅ Test 7 Passed: New WhatsApp bot commands (مشتريات, متناقص, منفصلة, الاثنين, تحكم, بدائل, استعلام) verified');
  passed++;
}

// Test 8: Separated Branch Items sheet in Excel (no aggregation when same branch requests same item twice) + separated text list
{
  const { buildProcurementReportExcelBuffer } = await import('../server/outstock-procurement-excel.js');
  const { formatProcurementReportWhatsAppChunks } = await import('../server/outstock-procurement-reports.js');

  const duplicateSameBranchReport = {
    branchScopeLabel: 'فرع المعادي',
    categoryScopeLabel: 'كافة التصنيفات',
    summary: { totalItems: 2, totalQuantity: 3, pendingCount: 2, inPreparationCount: 0, unavailableCount: 0 },
    itemsByStatus: {
      pending: [
        { itemId: 'itA', orderNumber: 'ORD-301', branchName: 'فرع المعادي', responsiblePharmacist: 'د. أحمد', orderType: 'customer', itemType: 'medication', medicationName: 'كونكور 5 مجم', unitType: 'pack', quantity: 2, normalizedStatus: 'pending', shortCode: 'P201', createdAt: '2026-11-28T10:00:00Z' },
        { itemId: 'itB', orderNumber: 'ORD-305', branchName: 'فرع المعادي', responsiblePharmacist: 'د. سارة', orderType: 'customer', itemType: 'medication', medicationName: 'كونكور 5 مجم', unitType: 'pack', quantity: 1, normalizedStatus: 'pending', shortCode: 'P202', createdAt: '2026-11-28T11:30:00Z' }
      ],
      in_preparation: [], available_by_procurement: [], unavailable_in_market: [], delivered: []
    },
    aggregatedItems: [
      { medicationName: 'كونكور 5 مجم', itemType: 'medication', unitType: 'pack', totalQuantity: 3, avgUnitPrice: 60, branchesSummary: 'فرع المعادي (3)', shortCodes: ['P201', 'P202'] }
    ],
    allItems: [
      { itemId: 'itA', orderNumber: 'ORD-301', branchName: 'فرع المعادي', responsiblePharmacist: 'د. أحمد', orderType: 'customer', itemType: 'medication', medicationName: 'كونكور 5 مجم', unitType: 'pack', quantity: 2, normalizedStatus: 'pending', shortCode: 'P201', createdAt: '2026-11-28T10:00:00Z' },
      { itemId: 'itB', orderNumber: 'ORD-305', branchName: 'فرع المعادي', responsiblePharmacist: 'د. سارة', orderType: 'customer', itemType: 'medication', medicationName: 'كونكور 5 مجم', unitType: 'pack', quantity: 1, normalizedStatus: 'pending', shortCode: 'P202', createdAt: '2026-11-28T11:30:00Z' }
    ],
    deficiencies: []
  };

  const excelRes = await buildProcurementReportExcelBuffer(duplicateSameBranchReport, {
    splitByStatus: true,
    includeIndividualSheet: true
  });
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(excelRes.buffer);

  const aggWs = wb.getWorksheet('كشف المشتريات المجمع');
  const sepWs = wb.getWorksheet('الأصناف المنفصلة للفروع');
  assert.ok(aggWs && sepWs, 'Both Aggregated and Separated Branch Items sheets must exist');
  // In Aggregated: 1 data row (row 4) + totals row (row 5)
  assert.equal(aggWs.getRow(4).getCell(5).value, 3);
  // In Separated: 2 distinct data rows (row 4 and row 5) for ORD-301 (qty 2) and ORD-305 (qty 1)
  assert.equal(sepWs.getRow(4).getCell(4).value, 'ORD-305');
  assert.equal(sepWs.getRow(5).getCell(4).value, 'ORD-301');
  assert.equal(sepWs.getRow(4).getCell(11).value, 1);
  assert.equal(sepWs.getRow(5).getCell(11).value, 2);

  const indChunks = await formatProcurementReportWhatsAppChunks(null, duplicateSameBranchReport, {
    includeIndividualBranchList: true,
    individualOnly: true,
    shortCodeByItemId: { itA: 'P201', itB: 'P202' }
  });
  assert.equal(indChunks.length, 1);
  assert.ok(indChunks[0].includes('ORD-301') && indChunks[0].includes('ORD-305'), 'Separated WhatsApp text must keep both orders distinct');
  assert.ok(indChunks[0].includes('P201') && indChunks[0].includes('P202'));

  console.log('✅ Test 8 Passed: Separated Branch Items Excel sheet & WhatsApp text keep duplicate branch items unmerged');
  passed++;
}

// Test 9: Template part toggles (enable/remove sections) + restore original
{
  const tplMod = await import('../server/outstock-whatsapp-templates.js');
  const customCfg = tplMod.normalizeOutstockTemplatesConfig({
    templates: {
      proc_branch_orders_report_header: {
        parts: {
          showHeader: true,
          showScope: false,
          showCount: false,
          showQuickReplyHint: false,
          showGeneratedAt: false
        }
      }
    }
  });
  assert.equal(customCfg.templates.proc_branch_orders_report_header.isCustomized, true);
  assert.equal(customCfg.templates.proc_branch_orders_report_header.parts.showScope, false);

  const rendered = tplMod.renderOutstockTemplate('proc_branch_orders_report_header', {
    batch_code: 'B999',
    branch_scope: 'فرع المعادي',
    category_scope: 'الأدوية',
    items_count: '5',
    items_block: '1. [P101] كونكور 5 مجم',
    portal_link_block: '',
    generated_at: '2026-11-28'
  }, customCfg);

  assert.ok(rendered.includes('B999') && rendered.includes('كونكور 5 مجم'));
  assert.ok(!rendered.includes('فرع المعادي'), 'showScope: false must remove scope line');
  assert.ok(!rendered.includes('عدد البنود'), 'showCount: false must remove count line');
  assert.ok(!rendered.includes('للرد السريع'), 'showQuickReplyHint: false must remove hint line');

  // Reset restores defaults
  const resetCfg = tplMod.normalizeOutstockTemplatesConfig({});
  assert.equal(resetCfg.templates.proc_branch_orders_report_header.isCustomized, false);
  assert.equal(resetCfg.templates.proc_branch_orders_report_header.parts.showScope, true);

  console.log('✅ Test 9 Passed: Template part toggles & restore original verified');
  passed++;
}

// Test 10: Bot Enable/Disable enforcement & Schedule report_type resolution
{
  const ctlMod = await import('../server/outstock-procurement-wa-control.js');

  const resolvedDefic = ctlMod.resolveProcurementReportFilters('deficiencies_only', { category: 'medication' });
  assert.equal(resolvedDefic.deficienciesOnly, true);
  assert.equal(resolvedDefic.includeDeficiencies, true);
  assert.equal(resolvedDefic.category, 'medication');

  const resolvedInd = ctlMod.resolveProcurementReportFilters('individual_branch_items', {});
  assert.equal(resolvedInd.individualOnly, true);
  assert.equal(resolvedInd.includeIndividualBranchList, true);

  // Mock DB with bot paused
  const pausedDb = {
    query: async (sql) => {
      const s = String(sql);
      if (s.includes('FROM public.outstock_procurement_whatsapp_recipients')) {
        return { rows: [{ id: 'r1', label: 'د. أحمد', phone: '201012345678', role: 'procurement_manager', is_active: true, can_request_reports: true, can_decide_via_whatsapp: true }] };
      }
      if (s.includes("setting_key = 'procurement_wa_bot_settings'")) {
        return { rows: [{ setting_value: { commandsBotEnabled: false, realtimeOrderAlertsEnabled: false } }] };
      }
      return { rows: [] };
    }
  };

  ctlMod.invalidateProcurementWaBotSettingsCache();
  const pausedReportReply = await ctlMod.handleIncomingProcurementWhatsAppCommand(pausedDb, null, {
    senderPhone: '01012345678',
    message: 'تقارير الفروع'
  });
  assert.equal(pausedReportReply.handled, true);
  assert.ok(pausedReportReply.replies[0].includes('موقوف حالياً'), 'Paused bot must reject report commands politely');

  const helpWhilePaused = await ctlMod.handleIncomingProcurementWhatsAppCommand(pausedDb, null, {
    senderPhone: '01012345678',
    message: 'اوامر المشتريات'
  });
  assert.equal(helpWhilePaused.handled, true);
  assert.ok(helpWhilePaused.replies[0].includes('تفعيل اوامر المشتريات'), 'Help command must still reply with enable instructions');

  console.log('✅ Test 10 Passed: Bot disable/enable enforcement & schedule report_type presets verified');
  passed++;
}

// Test 11: Public Base URL Resolver rejects internal Docker/local hosts (e.g. http://hr-backend-server:5000) & relative links
{
  const ctlMod = await import('../server/outstock-procurement-wa-control.js');
  assert.equal(ctlMod.sanitizePublicBaseUrl('http://hr-backend-server:5000', ''), '');
  assert.equal(ctlMod.sanitizePublicBaseUrl('http://localhost:5000', ''), '');
  assert.equal(ctlMod.sanitizePublicBaseUrl('http://127.0.0.1:5000', ''), '');
  assert.equal(ctlMod.sanitizePublicBaseUrl('http://172.18.0.4:5000', ''), '');
  assert.equal(ctlMod.sanitizePublicBaseUrl('http://169-58-214-20.sslip.io/', ''), 'https://169-58-214-20.sslip.io');

  const resolvedFromInternalReq = await ctlMod.resolvePublicAppBaseUrl(null, {
    protocol: 'http',
    headers: { host: 'hr-backend-server:5000' },
    get: () => 'hr-backend-server:5000'
  });
  assert.equal(resolvedFromInternalReq, 'https://169-58-214-20.sslip.io');

  const mockTokenDb = {
    query: async () => ({ rows: [] })
  };
  const tokMeta = await ctlMod.createDispatchAndTokens(mockTokenDb, {
    recipient: { id: 'r1', phone: '01012345678', role: 'procurement_manager' },
    reportData: {
      allItems: [{ itemId: 'it1', branchId: 'b1', medicationName: 'كونكور 5', normalizedStatus: 'pending' }]
    },
    baseUrl: 'http://hr-backend-server:5000'
  });
  assert.ok(tokMeta.batchPortalUrl.startsWith('https://169-58-214-20.sslip.io/api/outstock/wa-action/view/'));
  assert.ok(!tokMeta.batchPortalUrl.includes('hr-backend-server'));
  assert.ok(tokMeta.actionLinksMap.it1.startsWith('https://169-58-214-20.sslip.io/api/outstock/wa-action/view/'));
  console.log('✅ Test 11 Passed: Public URL resolver blocks internal Docker hosts & emits HTTPS action links');
  passed++;
}

// Test 12: Complete Cosmetics Officer vs Procurement Manager isolation (categories, commands, help menus, reports)
{
  const rptMod = await import('../server/outstock-procurement-reports.js');
  const ctlMod = await import('../server/outstock-procurement-wa-control.js');
  process.env.WA_DISABLE_AUTO_BOOT = 'true';
  const waMod = await import('../server/whatsapp-server.js');

  assert.deepEqual(
    rptMod.normalizeCategoryList('all', { role: 'procurement_manager', allowed_categories: ['medication', 'medical_supplies', 'paperwork', 'cosmetics'] }),
    ['medication', 'medical_supplies', 'paperwork'],
    'Procurement manager requesting all must strictly exclude cosmetics'
  );
  assert.deepEqual(
    rptMod.normalizeCategoryList('non_cosmetics', { role: 'procurement_manager' }),
    ['medication', 'medical_supplies', 'paperwork']
  );
  assert.deepEqual(
    rptMod.normalizeCategoryList('cosmetics', { role: 'procurement_manager' }),
    [],
    'Procurement manager cannot query cosmetics'
  );
  assert.deepEqual(
    rptMod.normalizeCategoryList('all', { role: 'cosmetics_officer' }),
    ['cosmetics'],
    'Cosmetics officer only sees cosmetics'
  );

  assert.equal(waMod.shouldRouteToProcurementBot('الاصناف', false), true);
  assert.equal(waMod.shouldRouteToProcurementBot('تجميل', false), true);
  assert.equal(waMod.shouldRouteToProcurementBot('نواقص التجميل', false), true);
  assert.equal(waMod.shouldRouteToProcurementBot('اوامر التجميل', false), true);
  assert.equal(waMod.shouldRouteToProcurementBot('مراقبة النظام', false), false);
  assert.equal(waMod.shouldRouteToProcurementBot('تقرير النواقص الشامل', false), false);

  const itemsCmd = ctlMod.parseProcurementWhatsAppCommand('الاصناف');
  assert.equal(itemsCmd.type, 'report');
  assert.equal(itemsCmd.category, 'non_cosmetics');

  const cosmCmd = ctlMod.parseProcurementWhatsAppCommand('نواقص التجميل');
  assert.equal(cosmCmd.type, 'report');
  assert.equal(cosmCmd.isCosmeticsCommand, true);
  assert.equal(cosmCmd.category, 'cosmetics');
  assert.equal(cosmCmd.wantsDeficiencies, true);

  const branchCmd3Words = ctlMod.parseProcurementWhatsAppCommand('تقرير فرع المدينة الجامعية الجديدة اكسل');
  assert.equal(branchCmd3Words.branchQuery, 'المدينة الجامعية الجديدة');
  assert.equal(branchCmd3Words.wantsExcel, true);

  const mgrMockDb = {
    query: async (sql) => {
      const s = String(sql);
      if (s.includes('FROM public.outstock_procurement_whatsapp_recipients')) {
        return { rows: [{ id: 'm1', label: 'د. سيف', phone: '201011112222', role: 'procurement_manager', is_active: true, allowed_categories: ['medication', 'medical_supplies', 'paperwork'], can_request_reports: true }] };
      }
      if (s.includes("setting_key = 'procurement_wa_bot_settings'")) {
        return { rows: [{ setting_value: { commandsBotEnabled: true, reportCommandsEnabled: true } }] };
      }
      return { rows: [] };
    }
  };
  ctlMod.invalidateProcurementWaBotSettingsCache();
  const mgrCosmReject = await ctlMod.handleIncomingProcurementWhatsAppCommand(mgrMockDb, null, {
    senderPhone: '01011112222',
    message: 'تقارير التجميل'
  });
  assert.equal(mgrCosmReject.handled, true);
  assert.ok(mgrCosmReject.replies[0].includes('معزولة تماماً'));

  const cosmHelp = ctlMod.buildProcurementCommandsHelpMessage({
    label: 'أ. ندى',
    role: 'cosmetics_officer',
    can_request_reports: true,
    can_decide_via_whatsapp: true
  });
  assert.ok(cosmHelp.includes('تجميل') && cosmHelp.includes('نواقص التجميل') && !cosmHelp.includes('ادويه النواقص'));

  console.log('✅ Test 12 Passed: Complete cosmetics vs procurement isolation verified');
  passed++;
}

// Test 13: Deficiencies query parity (market_shortage, branch_id='all', SQL status filter before LIMIT) & Excel KPI parity
{
  const rptMod = await import('../server/outstock-procurement-reports.js');
  const { buildProcurementReportExcelBuffer } = await import('../server/outstock-procurement-excel.js');
  const executedSqls = [];
  const mockDb = {
    query: async (sql, params = []) => {
      executedSqls.push({ sql: String(sql), params });
      if (String(sql).includes('FROM public.outstock_deficiencies d')) {
        return {
          rows: [
            { branch_id: 'b1', branch_name: 'فرع المدينة الجامعية', medication_name: 'كليكسان 40', unit_type: 'pack', item_type: 'medication', total_requested_qty: 4, waiting_customers_count: 2, latest_at: '2026-11-28T10:00:00Z' },
            { branch_id: 'all', branch_name: 'كافة الفروع / الإدارة العامة', medication_name: 'بالميكورت', unit_type: 'pack', item_type: 'medication', total_requested_qty: 1, waiting_customers_count: 1, latest_at: '2026-11-28T09:00:00Z' }
          ]
        };
      }
      if (String(sql).includes('FROM public.outstock_branches WHERE id = ANY')) {
        return { rows: [{ name: 'فرع المدينة الجامعية' }] };
      }
      return { rows: [] };
    }
  };

  const rpt = await rptMod.compileProcurementBranchOrdersReport(mockDb, {
    branchId: 'b1',
    category: 'all',
    status: 'unavailable_in_market',
    includeDeficiencies: true
  }, { role: 'procurement_manager', allowed_categories: ['medication', 'medical_supplies', 'paperwork'] });

  const itemsSql = executedSqls.find((q) => q.sql.includes('FROM public.outstock_order_items i'));
  assert.ok(itemsSql && itemsSql.sql.includes("= ANY($"), 'Status filter must run inside SQL WHERE before LIMIT');
  assert.ok(itemsSql.sql.includes('LIMIT 5000'));

  const defSql = executedSqls.find((q) => q.sql.includes('FROM public.outstock_deficiencies d'));
  assert.ok(defSql.sql.includes("d.status = 'market_shortage'"));
  assert.ok(defSql.sql.includes("OR d.branch_id = 'all'"));
  assert.ok(defSql.sql.includes('LEFT JOIN public.outstock_order_items oi'));
  assert.equal(rpt.deficiencies.length, 2);
  assert.equal(rpt.branchScopeLabel, 'فرع المدينة الجامعية');

  const excelDef = await buildProcurementReportExcelBuffer({
    ...rpt,
    itemsByStatus: {
      ...rpt.itemsByStatus,
      unavailable_in_market: [
        { itemId: 'old1', branchName: 'فرع 1', medicationName: 'صنف قديم 1', unitType: 'pack', quantity: 10, normalizedStatus: 'unavailable_in_market' },
        { itemId: 'old2', branchName: 'فرع 2', medicationName: 'صنف قديم 2', unitType: 'pack', quantity: 10, normalizedStatus: 'unavailable_in_market' },
        { itemId: 'old3', branchName: 'فرع 3', medicationName: 'صنف قديم 3', unitType: 'pack', quantity: 10, normalizedStatus: 'unavailable_in_market' }
      ]
    }
  }, { deficienciesOnly: true, splitByStatus: true, includeIndividualSheet: true });
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(excelDef.buffer);
  const summaryWs = wb.getWorksheet('الملخص التنفيذي');
  assert.ok(String(summaryWs.getCell('A4').value).includes('2 صنف'), 'Deficiencies-only Excel KPI must show exact deficiencies count');
  assert.equal(summaryWs.getCell('B9').value, 2, 'Deficiencies-only summary total row must match deficiencies.length (not stale order_items)');
  assert.ok(wb.getWorksheet('كشف النواقص المجمع'), 'Aggregated deficiencies sheet must exist');
  assert.ok(wb.getWorksheet('سجل أدوية النواقص'), 'Deficiencies detail sheet must exist');
  assert.equal(wb.getWorksheet('⚠️ النواقص الحرجة'), undefined, 'Stale order-items unavailable sheet must not appear in deficiencies-only Excel');
  assert.equal(wb.getWorksheet('كشف المشتريات المجمع'), undefined, 'Order-items aggregated sheet must not appear in deficiencies-only Excel');

  console.log('✅ Test 13 Passed: Deficiencies SQL parity, pre-LIMIT status filtering, and Excel KPI/sheets accuracy verified');
  passed++;
}

console.log(`\n🎉 All ${passed}/13 Procurement WhatsApp Reports & Control tests passed!`);
