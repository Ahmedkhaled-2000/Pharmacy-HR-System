/**
 * server/outstock-procurement-excel.js
 * ══════════════════════════════════════════════════════════════════════════════
 * مُصدر تقارير إكسل الخادمي الفاخر لإدارة المشتريات والتوريدات (ExcelJS)
 * - يدعم RTL الكامل والألوان الملكية والترويسات وبطاقات الـ KPI
 * - ورقة الملخص التنفيذي + ورقة أمر الشراء المجمع للموزعين (مع أفضل مورد/خصم)
 * - أوراق مستقلة لكل حالة على حدة (قيد الانتظار / قيد التجهيز / النواقص / المتوفر / المسلم)
 * - عمود HYPERLINK للقرار السريع المباشر + عمود مخفي وقوائم منسدلة للـ Round-Trip Excel
 * - إخفاء تام لبيانات وأرقام هواتف العملاء حفاظاً على الخصوصية
 * ══════════════════════════════════════════════════════════════════════════════
 */

import ExcelJS from 'exceljs';

const THEME = {
  headerBg: '0F766E',
  subHeaderBg: '134E4A',
  accentRoyal: '1E3A8A',
  white: 'FFFFFF',
  textDark: '0F172A',
  mutedText: '475569',
  borderGray: 'CBD5E1',
  altRowBg: 'F8FAFC',
  kpiCardBg: 'F0FDFA',
  totalBg: '0D9488',
  pendingBg: 'FEF3C7',
  pendingText: '92400E',
  prepBg: 'E0F2FE',
  prepText: '0369A1',
  availBg: 'DCFCE7',
  availText: '14532D',
  unavailBg: 'FFE4E6',
  unavailText: '9F1239',
  delivBg: 'EDE9FE',
  delivText: '5B21B6',
  urgentBg: 'FFF1F2'
};

const THIN_BORDER = {
  top: { style: 'thin', color: { argb: THEME.borderGray } },
  left: { style: 'thin', color: { argb: THEME.borderGray } },
  bottom: { style: 'thin', color: { argb: THEME.borderGray } },
  right: { style: 'thin', color: { argb: THEME.borderGray } }
};

const STATUS_META = {
  pending: { sheet: '⏳ بانتظار القرار', title: '⏳ كشف طلبات الفروع بانتظار قرار المشتريات', color: 'D97706', bg: THEME.pendingBg, text: THEME.pendingText, label: 'بانتظار القرار' },
  in_preparation: { sheet: '🚚 قيد التجهيز', title: '🚚 كشف الأصناف قيد التجهيز والتوريد', color: '0284C7', bg: THEME.prepBg, text: THEME.prepText, label: 'قيد التجهيز' },
  available_by_procurement: { sheet: '✅ متوفر بالمشتريات', title: '✅ كشف الأصناف الموفرة بالمشتريات', color: '059669', bg: THEME.availBg, text: THEME.availText, label: 'متوفر بالمشتريات' },
  unavailable_in_market: { sheet: '⚠️ النواقص الحرجة', title: '⚠️ كشف أدوية النواقص غير المتوفرة بالسوق', color: 'BE123C', bg: THEME.unavailBg, text: THEME.unavailText, label: 'غير متوفر بالسوق' },
  delivered: { sheet: '📦 المسلمة', title: '📦 كشف الطلبات المورّدة والمسلمة', color: '6D28D9', bg: THEME.delivBg, text: THEME.delivText, label: 'تم التسليم' }
};

const TYPE_AR = {
  medication: '💊 صنف دوائي',
  medical_supplies: '🩺 مستلزمات طبية',
  paperwork: '📄 ورقيات',
  cosmetics: '💄 مستحضر تجميل'
};

function styleHeaderRow(row, bgColor = THEME.headerBg) {
  row.height = 30;
  row.eachCell((cell) => {
    cell.font = { name: 'Arial', bold: true, size: 11, color: { argb: THEME.white } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: bgColor } };
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    cell.border = THIN_BORDER;
  });
}

function addItemsStatusSheet(wb, sheetName, sheetTitle, headerColor, items = [], options = {}) {
  const ws = wb.addWorksheet(sheetName, {
    views: [{ rightToLeft: true, showGridLines: true, state: 'frozen', ySplit: 3 }]
  });

  ws.mergeCells('A1:O1');
  const titleCell = ws.getCell('A1');
  titleCell.value = sheetTitle;
  titleCell.font = { name: 'Arial', bold: true, size: 13.5, color: { argb: THEME.white } };
  titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: headerColor } };
  titleCell.alignment = { horizontal: 'center', vertical: 'middle' };
  ws.getRow(1).height = 36;

  ws.mergeCells('A2:O2');
  const subCell = ws.getCell('A2');
  subCell.value = `النطاق: ${options.branchTitle || 'كافة الفروع'} | التصنيف: ${options.categoryTitle || 'كافة التصنيفات'} | عدد البنود: ${items.length} | التوليد: ${options.generatedAtLabel || ''}`;
  subCell.font = { name: 'Arial', bold: true, size: 10, color: { argb: THEME.white } };
  subCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.subHeaderBg } };
  subCell.alignment = { horizontal: 'center', vertical: 'middle' };
  ws.getRow(2).height = 22;

  const headers = [
    'كود الرد',
    'الفرع الطالب',
    'رقم الطلب',
    'نوع الطلب والأولوية',
    'التصنيف',
    'اسم الصنف / المستحضر',
    'الوحدة',
    'الكمية المطلوبة',
    'الحالة الحالية',
    'ملاحظات / سبب النقص',
    'أفضل مورد وخصم',
    'قرار المشتريات (للملء)',
    'الكمية المعتمدة',
    'ملاحظة القرار / السبب',
    'رابط القرار السريع',
    '_item_ids_key'
  ];

  const hRow = ws.getRow(3);
  hRow.values = headers;
  styleHeaderRow(hRow, headerColor);

  ws.columns = [
    { key: 'shortCode', width: 11 },
    { key: 'branchName', width: 22 },
    { key: 'orderNumber', width: 16 },
    { key: 'orderKind', width: 22 },
    { key: 'itemType', width: 17 },
    { key: 'medName', width: 34 },
    { key: 'unit', width: 11 },
    { key: 'qty', width: 13 },
    { key: 'status', width: 18 },
    { key: 'notes', width: 28 },
    { key: 'supplier', width: 26 },
    { key: 'decisionInput', width: 19 },
    { key: 'qtyInput', width: 15 },
    { key: 'reasonInput', width: 26 },
    { key: 'actionLink', width: 18 },
    { key: 'internalKey', width: 28, hidden: true }
  ];

  ws.autoFilter = {
    from: { row: 3, column: 1 },
    to: { row: 3 + Math.max(items.length, 1), column: 15 }
  };

  const actionLinksMap = options.actionLinksMap || {};
  let rIdx = 4;

  items.forEach((it, idx) => {
    const row = ws.getRow(rIdx);
    const normSt = it.normalizedStatus || 'pending';
    const stMeta = STATUS_META[normSt] || STATUS_META.pending;
    const isPriority = Boolean(it.hasPaidDeposit || it.urgencyLevel === 'urgent');
    const orderKind = it.orderType === 'branch'
      ? 'طلب رصيد فرع'
      : (isPriority ? '🔴 طلب عميل (عربون/عاجل)' : 'طلب عميل نقدي');
    const supplierTxt = it.bestSupplierMatch
      ? `${it.bestSupplierMatch.supplierName} (خصم ${it.bestSupplierMatch.discountPercent}% - ${it.bestSupplierMatch.unitPrice} ج.م)`
      : '—';
    const unitLabel = it.unitType === 'strip' ? 'شريط' : 'علبة';
    const shortCode = it.shortCode || `P${idx + 101}`;
    const actionUrl = actionLinksMap[String(it.itemId)] || actionLinksMap[shortCode] || it.actionUrl || '';

    row.values = [
      shortCode,
      it.branchName || 'الفرع',
      it.orderNumber || '',
      orderKind,
      TYPE_AR[it.itemType] || TYPE_AR.medication,
      it.medicationName || '',
      unitLabel,
      Number(it.quantity || 0),
      stMeta.label,
      it.procurementNotes || it.pharmacistNotes || '',
      supplierTxt,
      '', // decision dropdown
      '', // modified qty
      '', // decision notes
      actionUrl ? { text: '🔗 فتح بطاقة القرار', hyperlink: actionUrl } : '—',
      String(it.itemId || '')
    ];

    row.height = 24;
    row.eachCell((cell, colNum) => {
      cell.font = { name: 'Arial', size: 10, color: { argb: THEME.textDark } };
      cell.border = THIN_BORDER;
      cell.alignment = {
        horizontal: (colNum === 6 || colNum === 10 || colNum === 11) ? 'right' : 'center',
        vertical: 'middle',
        wrapText: true
      };

      if (isPriority) {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.urgentBg } };
      } else if (idx % 2 === 1) {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.altRowBg } };
      }

      if (colNum === 1) {
        cell.font = { name: 'Arial', bold: true, size: 10.5, color: { argb: '0F766E' } };
      } else if (colNum === 6) {
        cell.font = { name: 'Arial', bold: true, size: 10.5, color: { argb: THEME.textDark } };
      } else if (colNum === 9) {
        cell.font = { name: 'Arial', bold: true, size: 10, color: { argb: stMeta.text } };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: stMeta.bg } };
      } else if (colNum === 15 && actionUrl) {
        cell.font = { name: 'Arial', bold: true, underline: true, size: 10, color: { argb: '1D4ED8' } };
      }
    });

    // قائمة منسدلة لاتخاذ القرار مباشرة داخل الإكسل (Round-Trip Excel Support)
    row.getCell(12).dataValidation = {
      type: 'list',
      allowBlank: true,
      formulae: ['"متوفر,قيد التجهيز,غير متوفر"']
    };

    rIdx++;
  });

  return ws;
}

/**
 * بناء ملف إكسل احترافي متعدد الأوراق من بيانات تقرير المشتريات
 */
export async function buildProcurementReportExcelBuffer(reportData = {}, options = {}) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'PharmaSystem OutStock Procurement Engine';
  wb.lastModifiedBy = options.actorName || 'إدارة المشتريات';
  wb.created = new Date();
  wb.modified = new Date();

  const summary = reportData.summary || {};
  const aggregatedItems = Array.isArray(reportData.aggregatedItems) ? reportData.aggregatedItems : [];
  const itemsByStatus = reportData.itemsByStatus || {};
  const deficiencies = Array.isArray(reportData.deficiencies) ? reportData.deficiencies : [];
  const statusOrder = ['pending', 'in_preparation', 'available_by_procurement', 'unavailable_in_market', 'delivered'];
  const allItems = (Array.isArray(reportData.allItems) && reportData.allItems.length > 0)
    ? reportData.allItems
    : statusOrder.flatMap((st) => (Array.isArray(itemsByStatus[st]) ? itemsByStatus[st] : []));

  const now = new Date();
  const generatedAtLabel = `${now.toLocaleDateString('ar-EG')} - ${now.toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' })}`;
  const branchTitle = options.branchTitle || reportData.branchScopeLabel || 'كافة الفروع';
  const categoryTitle = options.categoryTitle || reportData.categoryScopeLabel || 'كافة التصنيفات';
  const sheetOpts = {
    branchTitle,
    categoryTitle,
    generatedAtLabel,
    actionLinksMap: options.actionLinksMap || reportData.actionLinksMap || {}
  };

  // ════════════════════════════════════════════════════════════════════════════
  // الورقة 1: الملخص التنفيذي ومؤشرات الأداء (KPIs & Executive Summary)
  // ════════════════════════════════════════════════════════════════════════════
  const wsSummary = wb.addWorksheet('الملخص التنفيذي', {
    views: [{ rightToLeft: true, showGridLines: true }]
  });

  wsSummary.mergeCells('A1:H1');
  const tCell = wsSummary.getCell('A1');
  tCell.value = '📊 التقرير التنفيذي لطلبات الفروع والنواقص — إدارة المشتريات والتوريدات';
  tCell.font = { name: 'Arial', bold: true, size: 15, color: { argb: THEME.white } };
  tCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.headerBg } };
  tCell.alignment = { horizontal: 'center', vertical: 'middle' };
  wsSummary.getRow(1).height = 42;

  wsSummary.mergeCells('A2:H2');
  const mCell = wsSummary.getCell('A2');
  mCell.value = `نطاق الفروع: [ ${branchTitle} ]  |  التصنيف: [ ${categoryTitle} ]  |  تاريخ التوليد: ${generatedAtLabel}`;
  mCell.font = { name: 'Arial', bold: true, size: 10.5, color: { argb: THEME.white } };
  mCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.subHeaderBg } };
  mCell.alignment = { horizontal: 'center', vertical: 'middle' };
  wsSummary.getRow(2).height = 24;

  const defTotalQty = deficiencies.reduce((acc, d) => acc + Number(d.totalRequestedQty || d.requestedQuantity || 1), 0);
  const kpis = options.deficienciesOnly
    ? [
      { range: 'A4:B5', title: '⚠️ أصناف النواقص (سجل السوق)', val: `${deficiencies.length} صنف` },
      { range: 'C4:D5', title: '📦 إجمالي الكمية المطلوبة', val: `${defTotalQty} وحدة` },
      { range: 'E4:F5', title: '👥 إجمالي العملاء المنتظرين', val: `${deficiencies.reduce((acc, d) => acc + Number(d.waitingCustomersCount || 1), 0)} عميل` },
      { range: 'G4:H5', title: '🏥 الفروع المتأثرة', val: `${new Set(deficiencies.map((d) => d.branchId || d.branchName)).size} فرع` }
    ]
    : [
      { range: 'A4:B5', title: '📦 إجمالي البنود', val: `${summary.totalItems || allItems.length} بند (${summary.totalQuantity || 0} وحدة)` },
      { range: 'C4:D5', title: '⏳ بانتظار القرار', val: `${summary.pendingCount || 0} بند` },
      { range: 'E4:F5', title: '🚚 قيد التجهيز', val: `${summary.inPreparationCount || 0} بند` },
      { range: 'G4:H5', title: '⚠️ النواقص الحرجة (سجل السوق)', val: `${deficiencies.length > 0 ? deficiencies.length : (summary.unavailableCount || 0)} صنف` }
    ];
  kpis.forEach((k) => {
    wsSummary.mergeCells(k.range);
    const c = wsSummary.getCell(k.range.split(':')[0]);
    c.value = `${k.title}\n${k.val}`;
    c.font = { name: 'Arial', bold: true, size: 11.5, color: { argb: THEME.textDark } };
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.kpiCardBg } };
    c.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    c.border = THIN_BORDER;
  });

  wsSummary.columns = [
    { width: 16 }, { width: 22 }, { width: 18 }, { width: 18 },
    { width: 18 }, { width: 18 }, { width: 18 }, { width: 22 }
  ];

  // جدول توزيع الحالات / التصنيفات في الملخص التنفيذي
  const breakdownHeader = wsSummary.getRow(7);
  let sumRowIdx = 8;
  if (options.deficienciesOnly) {
    breakdownHeader.values = ['التصنيف', 'عدد أصناف النواقص', 'إجمالي الكمية المطلوبة', 'عدد الفروع المتأثرة', 'العملاء المنتظرين', 'متوسط الكمية للصنف', 'الوصف التشغيلي', 'حالة السجل'];
    styleHeaderRow(breakdownHeader, '9F1239');

    const catOrder = ['medication', 'medical_supplies', 'paperwork', 'cosmetics'];
    catOrder.forEach((catKey) => {
      const catList = deficiencies.filter((d) => (d.itemType || 'medication') === catKey);
      if (catList.length === 0) return;
      const qtySum = catList.reduce((acc, d) => acc + Number(d.totalRequestedQty || d.requestedQuantity || 1), 0);
      const custSum = catList.reduce((acc, d) => acc + Number(d.waitingCustomersCount || 1), 0);
      const brCount = new Set(catList.map((d) => d.branchId || d.branchName)).size;
      const avgQty = catList.length > 0 ? Number((qtySum / catList.length).toFixed(2)) : 0;

      const r = wsSummary.getRow(sumRowIdx);
      r.values = [
        TYPE_AR[catKey] || catKey,
        catList.length,
        qtySum,
        brCount,
        custSum,
        avgQty,
        '⚠️ عجز سوقي نشط مطابق لسجل النواقص بالنظام',
        'market_shortage'
      ];
      r.height = 24;
      r.eachCell((cell, col) => {
        cell.border = THIN_BORDER;
        cell.font = { name: 'Arial', size: 10.5, bold: col === 1, color: { argb: col === 1 ? THEME.unavailText : THEME.textDark } };
        if (col === 1) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.unavailBg } };
        cell.alignment = { horizontal: col === 7 ? 'right' : 'center', vertical: 'middle' };
      });
      sumRowIdx++;
    });

    const totDefSumRow = wsSummary.getRow(sumRowIdx);
    totDefSumRow.values = [
      'الإجمالي المطابق للنظام',
      deficiencies.length,
      defTotalQty,
      new Set(deficiencies.map((d) => d.branchId || d.branchName)).size,
      deficiencies.reduce((acc, d) => acc + Number(d.waitingCustomersCount || 1), 0),
      deficiencies.length > 0 ? Number((defTotalQty / deficiencies.length).toFixed(2)) : 0,
      '✅ إجمالي أصناف النواقص النشطة بالسوق',
      'market_shortage'
    ];
    totDefSumRow.height = 26;
    totDefSumRow.eachCell((cell) => {
      cell.border = THIN_BORDER;
      cell.font = { name: 'Arial', bold: true, size: 11, color: { argb: THEME.white } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: '9F1239' } };
      cell.alignment = { horizontal: 'center', vertical: 'middle' };
    });
    sumRowIdx++;
  } else {
    breakdownHeader.values = ['الحالة', 'عدد البنود', 'إجمالي الكميات', 'عدد الفروع المتأثرة', 'الطلبات ذات الأولوية (عربون/عاجل)', 'القيمة التقديرية (ج.م)', 'الوصف التشغيلي', 'الحالة بالنظام'];
    styleHeaderRow(breakdownHeader, THEME.accentRoyal);

    const statusOrderForSummary = ['pending', 'in_preparation', 'available_by_procurement', 'unavailable_in_market', 'delivered'];
    statusOrderForSummary.forEach((stKey) => {
      const list = Array.isArray(itemsByStatus[stKey]) ? itemsByStatus[stKey] : [];
      const meta = STATUS_META[stKey];
      const qtySum = list.reduce((acc, x) => acc + Number(x.quantity || 0), 0);
      const branchCount = new Set(list.map((x) => x.branchId || x.branchName)).size;
      const priorityCount = list.filter((x) => x.hasPaidDeposit || x.urgencyLevel === 'urgent').length;
      const estVal = list.reduce((acc, x) => acc + (Number(x.quantity || 0) * Number(x.unitPrice || 0)), 0);

      const r = wsSummary.getRow(sumRowIdx);
      r.values = [meta.label, list.length, qtySum, branchCount, priorityCount, Number(estVal.toFixed(2)), meta.title, stKey];
      r.height = 24;
      r.eachCell((cell, col) => {
        cell.border = THIN_BORDER;
        cell.font = { name: 'Arial', size: 10.5, bold: col === 1, color: { argb: col === 1 ? meta.text : THEME.textDark } };
        if (col === 1) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: meta.bg } };
        if (col === 6) cell.numFmt = '#,##0.00';
        cell.alignment = { horizontal: col === 7 ? 'right' : 'center', vertical: 'middle' };
      });
      sumRowIdx++;
    });
  }

  if (options.batchPortalUrl) {
    wsSummary.mergeCells(`A${sumRowIdx + 1}:H${sumRowIdx + 1}`);
    const linkCell = wsSummary.getCell(`A${sumRowIdx + 1}`);
    linkCell.value = { text: '⚡ اضغط هنا لفتح لوحة اتخاذ القرار الجماعي عبر الهاتف/المتصفح', hyperlink: options.batchPortalUrl };
    linkCell.font = { name: 'Arial', bold: true, underline: true, size: 12, color: { argb: '1D4ED8' } };
    linkCell.alignment = { horizontal: 'center', vertical: 'middle' };
    wsSummary.getRow(sumRowIdx + 1).height = 28;
  }

  // ════════════════════════════════════════════════════════════════════════════
  // الورقة 2: كشف المشتريات المجمّع (أو كشف النواقص المجمع في حالة تقرير النواقص فقط)
  // ════════════════════════════════════════════════════════════════════════════
  if (options.deficienciesOnly) {
    const defAggMap = new Map();
    deficiencies.forEach((d) => {
      const k = `${String(d.medicationName || '').trim().toLowerCase()}__${d.unitType || 'pack'}__${d.itemType || 'medication'}`;
      if (!defAggMap.has(k)) {
        defAggMap.set(k, {
          medicationName: d.medicationName,
          unitType: d.unitType || 'pack',
          itemType: d.itemType || 'medication',
          totalQty: 0,
          waitingCustomers: 0,
          branchQtyMap: new Map(),
          latestAt: d.latestAt || null
        });
      }
      const entry = defAggMap.get(k);
      const qty = Number(d.totalRequestedQty || d.requestedQuantity || 1);
      entry.totalQty += qty;
      entry.waitingCustomers += Number(d.waitingCustomersCount || 1);
      entry.branchQtyMap.set(d.branchName || 'الفرع', (entry.branchQtyMap.get(d.branchName || 'الفرع') || 0) + qty);
      if (d.latestAt && (!entry.latestAt || new Date(d.latestAt) > new Date(entry.latestAt))) {
        entry.latestAt = d.latestAt;
      }
    });
    const defAggList = Array.from(defAggMap.values()).sort((a, b) => b.waitingCustomers - a.waitingCustomers || b.totalQty - a.totalQty);

    const wsDefAgg = wb.addWorksheet('كشف النواقص المجمع', {
      views: [{ rightToLeft: true, showGridLines: true, state: 'frozen', ySplit: 3 }]
    });
    wsDefAgg.mergeCells('A1:H1');
    const daTitle = wsDefAgg.getCell('A1');
    daTitle.value = '⚠️ كشف أدوية النواقص المجمع (فريد حسب الصنف عبر الفروع)';
    daTitle.font = { name: 'Arial', bold: true, size: 14, color: { argb: THEME.white } };
    daTitle.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: '9F1239' } };
    daTitle.alignment = { horizontal: 'center', vertical: 'middle' };
    wsDefAgg.getRow(1).height = 36;

    wsDefAgg.mergeCells('A2:H2');
    const daMeta = wsDefAgg.getCell('A2');
    daMeta.value = `النطاق: ${branchTitle} | التصنيف: ${categoryTitle} | عدد الأصناف الفريدة: ${defAggList.length} | إجمالي سجلات الفروع: ${deficiencies.length}`;
    daMeta.font = { name: 'Arial', bold: true, size: 10, color: { argb: THEME.white } };
    daMeta.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: '881337' } };
    daMeta.alignment = { horizontal: 'center', vertical: 'middle' };
    wsDefAgg.getRow(2).height = 22;

    const daHead = wsDefAgg.getRow(3);
    daHead.values = ['م', 'اسم الصنف الناقص', 'التصنيف', 'الوحدة', 'إجمالي الكمية المطلوبة', 'توزيع الفروع', 'إجمالي العملاء المنتظرين', 'أحدث تسجيل'];
    styleHeaderRow(daHead, 'BE123C');
    wsDefAgg.columns = [
      { width: 7 }, { width: 34 }, { width: 17 }, { width: 11 },
      { width: 18 }, { width: 36 }, { width: 20 }, { width: 22 }
    ];

    let daIdx = 4;
    defAggList.forEach((g, idx) => {
      const r = wsDefAgg.getRow(daIdx);
      const branchesSummary = Array.from(g.branchQtyMap.entries()).map(([b, q]) => `${b} (${q})`).join(' | ');
      r.values = [
        idx + 1,
        g.medicationName || '',
        TYPE_AR[g.itemType] || TYPE_AR.medication,
        g.unitType === 'strip' ? 'شريط' : 'علبة',
        g.totalQty,
        branchesSummary,
        g.waitingCustomers,
        g.latestAt ? new Date(g.latestAt).toLocaleString('ar-EG') : ''
      ];
      r.height = 24;
      r.eachCell((cell, col) => {
        cell.border = THIN_BORDER;
        cell.font = { name: 'Arial', size: 10, bold: col === 2 || col === 5, color: { argb: THEME.textDark } };
        cell.alignment = { horizontal: (col === 2 || col === 6) ? 'right' : 'center', vertical: 'middle', wrapText: true };
        if (idx % 2 === 1) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.altRowBg } };
      });
      daIdx++;
    });

    const totDaRow = wsDefAgg.getRow(daIdx);
    wsDefAgg.mergeCells(`A${daIdx}:D${daIdx}`);
    wsDefAgg.getCell(`A${daIdx}`).value = `الإجمالي (${defAggList.length} صنف فريد):`;
    totDaRow.getCell(5).value = defAggList.length > 0 ? { formula: `SUM(E4:E${daIdx - 1})` } : 0;
    totDaRow.getCell(7).value = defAggList.length > 0 ? { formula: `SUM(G4:G${daIdx - 1})` } : 0;
    totDaRow.height = 28;
    totDaRow.eachCell((c) => {
      c.font = { name: 'Arial', bold: true, size: 11, color: { argb: THEME.white } };
      c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: '9F1239' } };
      c.alignment = { horizontal: 'center', vertical: 'middle' };
      c.border = THIN_BORDER;
    });
  } else {
  const wsAgg = wb.addWorksheet('كشف المشتريات المجمع', {
    views: [{ rightToLeft: true, showGridLines: true, state: 'frozen', ySplit: 3 }]
  });
  wsAgg.mergeCells('A1:J1');
  const aggTitle = wsAgg.getCell('A1');
  aggTitle.value = '📦 أمر الشراء المجمع للموزعين (أدوية ومستلزمات وتجميل حسب الفلتر)';
  aggTitle.font = { name: 'Arial', bold: true, size: 14, color: { argb: THEME.white } };
  aggTitle.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.headerBg } };
  aggTitle.alignment = { horizontal: 'center', vertical: 'middle' };
  wsAgg.getRow(1).height = 36;

  wsAgg.mergeCells('A2:J2');
  const aggMeta = wsAgg.getCell('A2');
  aggMeta.value = `النطاق: ${branchTitle} | التصنيف: ${categoryTitle} | بدون كشف بيانات العملاء للخصوصية`;
  aggMeta.font = { name: 'Arial', bold: true, size: 10, color: { argb: THEME.white } };
  aggMeta.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.subHeaderBg } };
  aggMeta.alignment = { horizontal: 'center', vertical: 'middle' };
  wsAgg.getRow(2).height = 22;

  const aggHead = wsAgg.getRow(3);
  aggHead.values = [
    'م', 'اسم الصنف', 'التصنيف', 'الوحدة', 'الكمية الإجمالية',
    'توزيع الحصص بالفروع', 'متوسط السعر (ج.م)', 'القيمة التقديرية (ج.م)',
    'أفضل مورد وأعلى خصم مسجل', 'الأكواد المرتبطة'
  ];
  styleHeaderRow(aggHead, THEME.headerBg);

  wsAgg.columns = [
    { width: 7 }, { width: 34 }, { width: 17 }, { width: 11 }, { width: 16 },
    { width: 36 }, { width: 17 }, { width: 19 }, { width: 30 }, { width: 20 }
  ];

  let aggRowIdx = 4;
  aggregatedItems.forEach((g, idx) => {
    const r = wsAgg.getRow(aggRowIdx);
    const avgPrice = Number(g.avgUnitPrice || 0);
    const totalQty = Number(g.totalQuantity || 0);
    const bestSupp = g.bestSupplierMatch
      ? `${g.bestSupplierMatch.supplierName} (خصم ${g.bestSupplierMatch.discountPercent}% | صافي ${g.bestSupplierMatch.unitPrice})`
      : 'لا يوجد خصم مسجل';

    r.values = [
      idx + 1,
      g.medicationName || '',
      TYPE_AR[g.itemType] || TYPE_AR.medication,
      g.unitType === 'strip' ? 'شريط' : 'علبة',
      totalQty,
      g.branchesSummary || '',
      Number(avgPrice.toFixed(2)),
      { formula: `E${aggRowIdx}*G${aggRowIdx}`, result: Number((totalQty * avgPrice).toFixed(2)) },
      bestSupp,
      (g.shortCodes || []).join(', ')
    ];
    r.height = 24;
    r.eachCell((cell, col) => {
      cell.border = THIN_BORDER;
      cell.font = { name: 'Arial', size: 10, bold: col === 2 || col === 5, color: { argb: THEME.textDark } };
      cell.alignment = { horizontal: (col === 2 || col === 6 || col === 9) ? 'right' : 'center', vertical: 'middle', wrapText: true };
      if (col === 7 || col === 8) cell.numFmt = '#,##0.00';
      if (idx % 2 === 1) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.altRowBg } };
    });
    aggRowIdx++;
  });

  const totAggRow = wsAgg.getRow(aggRowIdx);
  wsAgg.mergeCells(`A${aggRowIdx}:D${aggRowIdx}`);
  wsAgg.getCell(`A${aggRowIdx}`).value = 'الإجمالي العام لأمر الشراء:';
  totAggRow.getCell(5).value = aggregatedItems.length > 0 ? { formula: `SUM(E4:E${aggRowIdx - 1})` } : 0;
  totAggRow.getCell(8).value = aggregatedItems.length > 0 ? { formula: `SUM(H4:H${aggRowIdx - 1})` } : 0;
  totAggRow.getCell(8).numFmt = '#,##0.00';
  totAggRow.height = 28;
  totAggRow.eachCell((c) => {
    c.font = { name: 'Arial', bold: true, size: 11, color: { argb: THEME.white } };
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.totalBg } };
    c.alignment = { horizontal: 'center', vertical: 'middle' };
    c.border = THIN_BORDER;
  });

  // ════════════════════════════════════════════════════════════════════════════
  // الورقة 3: الأصناف المنفصلة للفروع (دون تجميع — كل طلب في سطر مستقل تماماً)
  // ════════════════════════════════════════════════════════════════════════════
  const includeIndividualSheet = options.includeIndividualSheet !== false;
  if (includeIndividualSheet) {
    const separatedList = [...allItems].sort((a, b) => {
      const bCmp = String(a.branchName || '').localeCompare(String(b.branchName || ''), 'ar');
      if (bCmp !== 0) return bCmp;
      return new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime();
    });

    const wsSep = wb.addWorksheet('الأصناف المنفصلة للفروع', {
      views: [{ rightToLeft: true, showGridLines: true, state: 'frozen', ySplit: 3 }]
    });

    wsSep.mergeCells('A1:R1');
    const sepTitle = wsSep.getCell('A1');
    sepTitle.value = '📋 كشف الأصناف المنفصلة للفروع — كل طلب فرع في سطر مستقل (دون جمع الأصناف المتكررة)';
    sepTitle.font = { name: 'Arial', bold: true, size: 13.5, color: { argb: THEME.white } };
    sepTitle.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.accentRoyal } };
    sepTitle.alignment = { horizontal: 'center', vertical: 'middle' };
    wsSep.getRow(1).height = 36;

    wsSep.mergeCells('A2:R2');
    const sepSub = wsSep.getCell('A2');
    sepSub.value = `النطاق: ${branchTitle} | التصنيف: ${categoryTitle} | عدد الطلبات المنفصلة: ${separatedList.length} سطر (غير مجمعة) | التوليد: ${generatedAtLabel}`;
    sepSub.font = { name: 'Arial', bold: true, size: 10, color: { argb: THEME.white } };
    sepSub.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: '1E40AF' } };
    sepSub.alignment = { horizontal: 'center', vertical: 'middle' };
    wsSep.getRow(2).height = 22;

    const sepHeaders = [
      'م', 'كود الرد', 'الفرع الطالب', 'رقم الطلب', 'تاريخ وتوقيت الطلب',
      'الصيدلي المسجل', 'نوع الطلب والأولوية', 'التصنيف', 'اسم الصنف / المستحضر',
      'الوحدة', 'الكمية المطلوبة', 'الحالة الحالية', 'ملاحظات / سبب النقص',
      'أفضل مورد وخصم', 'قرار المشتريات (للملء)', 'الكمية المعتمدة',
      'ملاحظة القرار / السبب', 'رابط القرار السريع', '_item_ids_key'
    ];
    const sepHeadRow = wsSep.getRow(3);
    sepHeadRow.values = sepHeaders;
    styleHeaderRow(sepHeadRow, THEME.accentRoyal);

    wsSep.columns = [
      { width: 6 }, { width: 11 }, { width: 21 }, { width: 16 }, { width: 21 },
      { width: 19 }, { width: 22 }, { width: 17 }, { width: 32 },
      { width: 11 }, { width: 14 }, { width: 18 }, { width: 26 },
      { width: 26 }, { width: 19 }, { width: 15 },
      { width: 24 }, { width: 18 }, { width: 28, hidden: true }
    ];

    wsSep.autoFilter = {
      from: { row: 3, column: 1 },
      to: { row: 3 + Math.max(separatedList.length, 1), column: 18 }
    };

    const actionLinksMap = options.actionLinksMap || {};
    let sepRowIdx = 4;
    separatedList.forEach((it, idx) => {
      const row = wsSep.getRow(sepRowIdx);
      const normSt = it.normalizedStatus || 'pending';
      const stMeta = STATUS_META[normSt] || STATUS_META.pending;
      const isPriority = Boolean(it.hasPaidDeposit || it.urgencyLevel === 'urgent');
      const orderKind = it.orderType === 'branch'
        ? 'طلب رصيد فرع'
        : (isPriority ? '🔴 طلب عميل (عربون/عاجل)' : 'طلب عميل نقدي');
      const supplierTxt = it.bestSupplierMatch
        ? `${it.bestSupplierMatch.supplierName} (خصم ${it.bestSupplierMatch.discountPercent}% - ${it.bestSupplierMatch.unitPrice} ج.م)`
        : '—';
      const unitLabel = it.unitType === 'strip' ? 'شريط' : 'علبة';
      const shortCode = it.shortCode || `P${idx + 101}`;
      const actionUrl = actionLinksMap[String(it.itemId)] || actionLinksMap[shortCode] || it.actionUrl || '';
      const dtLabel = it.createdAt
        ? `${new Date(it.createdAt).toLocaleDateString('ar-EG')} - ${new Date(it.createdAt).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' })}`
        : '—';

      row.values = [
        idx + 1,
        shortCode,
        it.branchName || 'الفرع',
        it.orderNumber || '',
        dtLabel,
        it.responsiblePharmacist || 'الصيدلي المسؤول',
        orderKind,
        TYPE_AR[it.itemType] || TYPE_AR.medication,
        it.medicationName || '',
        unitLabel,
        Number(it.quantity || 0),
        stMeta.label,
        it.procurementNotes || it.pharmacistNotes || '',
        supplierTxt,
        '',
        '',
        '',
        actionUrl ? { text: '🔗 فتح بطاقة القرار', hyperlink: actionUrl } : '—',
        String(it.itemId || '')
      ];
      row.height = 24;
      row.eachCell((cell, colNum) => {
        cell.font = { name: 'Arial', size: 10, color: { argb: THEME.textDark } };
        cell.border = THIN_BORDER;
        cell.alignment = {
          horizontal: (colNum === 9 || colNum === 13 || colNum === 14) ? 'right' : 'center',
          vertical: 'middle',
          wrapText: true
        };
        if (isPriority) {
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.urgentBg } };
        } else if (idx % 2 === 1) {
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.altRowBg } };
        }
        if (colNum === 2) cell.font = { name: 'Arial', bold: true, size: 10.5, color: { argb: '0F766E' } };
        else if (colNum === 9) cell.font = { name: 'Arial', bold: true, size: 10.5, color: { argb: THEME.textDark } };
        else if (colNum === 12) {
          cell.font = { name: 'Arial', bold: true, size: 10, color: { argb: stMeta.text } };
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: stMeta.bg } };
        } else if (colNum === 18 && actionUrl) {
          cell.font = { name: 'Arial', bold: true, underline: true, size: 10, color: { argb: '1D4ED8' } };
        }
      });

      row.getCell(15).dataValidation = {
        type: 'list',
        allowBlank: true,
        formulae: ['"متوفر,قيد التجهيز,غير متوفر"']
      };
      sepRowIdx++;
    });

    const totSepRow = wsSep.getRow(sepRowIdx);
    wsSep.mergeCells(`A${sepRowIdx}:J${sepRowIdx}`);
    wsSep.getCell(`A${sepRowIdx}`).value = `إجمالي البنود المنفصلة (${separatedList.length} طلب غير مجمّع):`;
    totSepRow.getCell(11).value = separatedList.length > 0 ? { formula: `SUM(K4:K${sepRowIdx - 1})` } : 0;
    totSepRow.height = 28;
    totSepRow.eachCell((c) => {
      c.font = { name: 'Arial', bold: true, size: 11, color: { argb: THEME.white } };
      c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.totalBg } };
      c.alignment = { horizontal: 'center', vertical: 'middle' };
      c.border = THIN_BORDER;
    });
  }

  // ════════════════════════════════════════════════════════════════════════════
  // الأوراق المستقلة حسب الحالة (تُستثنى في وضع النواقص فقط لمنع تضارب الأرقام)
  // ════════════════════════════════════════════════════════════════════════════
  const splitByStatus = options.splitByStatus !== false;
  if (splitByStatus) {
    statusOrder.forEach((stKey) => {
      const list = Array.isArray(itemsByStatus[stKey]) ? itemsByStatus[stKey] : [];
      if (list.length === 0 && !options.includeEmptyStatusSheets) return;
      const meta = STATUS_META[stKey];
      addItemsStatusSheet(wb, meta.sheet, meta.title, meta.color, list, sheetOpts);
    });
  } else {
    addItemsStatusSheet(
      wb,
      'تفاصيل طلبات الفروع',
      '📋 كشف تفاصيل طلبات الفروع المجمعة',
      THEME.accentRoyal,
      allItems,
      sheetOpts
    );
  }
  } // نهاية الفرع غير الخاص بـ deficienciesOnly

  // ورقة مستقلة لأدوية النواقص المسجلة في outstock_deficiencies (إذا وُجدت)
  if (deficiencies.length > 0 || options.includeDeficienciesSheet || options.deficienciesOnly) {
    const wsDef = wb.addWorksheet('سجل أدوية النواقص', {
      views: [{ rightToLeft: true, showGridLines: true, state: 'frozen', ySplit: 3 }]
    });
    wsDef.mergeCells('A1:H1');
    const dTitle = wsDef.getCell('A1');
    dTitle.value = '💊 سجل أدوية النواقص الحرجة والعملاء المنتظرين لإعادة التوفير';
    dTitle.font = { name: 'Arial', bold: true, size: 13.5, color: { argb: THEME.white } };
    dTitle.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: '9F1239' } };
    dTitle.alignment = { horizontal: 'center', vertical: 'middle' };
    wsDef.getRow(1).height = 36;

    wsDef.mergeCells('A2:H2');
    const dMeta = wsDef.getCell('A2');
    dMeta.value = `النطاق: ${branchTitle} | عدد سجلات النواقص: ${deficiencies.length} | التوليد: ${generatedAtLabel}`;
    dMeta.font = { name: 'Arial', bold: true, size: 10, color: { argb: THEME.white } };
    dMeta.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: '881337' } };
    dMeta.alignment = { horizontal: 'center', vertical: 'middle' };
    wsDef.getRow(2).height = 22;

    const dHead = wsDef.getRow(3);
    dHead.values = ['م', 'الفرع', 'اسم الصنف الناقص', 'التصنيف', 'الوحدة', 'الكمية المطلوبة', 'عدد العملاء المنتظرين', 'تاريخ التسجيل'];
    styleHeaderRow(dHead, 'BE123C');
    wsDef.columns = [
      { width: 7 }, { width: 22 }, { width: 34 }, { width: 17 },
      { width: 12 }, { width: 16 }, { width: 20 }, { width: 22 }
    ];

    deficiencies.forEach((d, idx) => {
      const r = wsDef.getRow(4 + idx);
      r.values = [
        idx + 1,
        d.branchName || 'الفرع',
        d.medicationName || '',
        TYPE_AR[d.itemType] || TYPE_AR.medication,
        d.unitType === 'strip' ? 'شريط' : 'علبة',
        Number(d.totalRequestedQty || d.requestedQuantity || 1),
        Number(d.waitingCustomersCount || 1),
        d.latestAt ? new Date(d.latestAt).toLocaleString('ar-EG') : ''
      ];
      r.height = 24;
      r.eachCell((cell, col) => {
        cell.border = THIN_BORDER;
        cell.font = { name: 'Arial', size: 10, bold: col === 3, color: { argb: THEME.textDark } };
        cell.alignment = { horizontal: col === 3 ? 'right' : 'center', vertical: 'middle' };
        if (idx % 2 === 1) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.altRowBg } };
      });
    });

    const defTotRowIdx = 4 + deficiencies.length;
    const defTotRow = wsDef.getRow(defTotRowIdx);
    wsDef.mergeCells(`A${defTotRowIdx}:E${defTotRowIdx}`);
    wsDef.getCell(`A${defTotRowIdx}`).value = `إجمالي أصناف النواقص (${deficiencies.length} صنف):`;
    defTotRow.getCell(6).value = deficiencies.length > 0 ? { formula: `SUM(F4:F${defTotRowIdx - 1})` } : 0;
    defTotRow.getCell(7).value = deficiencies.length > 0 ? { formula: `SUM(G4:G${defTotRowIdx - 1})` } : 0;
    defTotRow.height = 28;
    defTotRow.eachCell((c) => {
      c.font = { name: 'Arial', bold: true, size: 11, color: { argb: THEME.white } };
      c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: '9F1239' } };
      c.alignment = { horizontal: 'center', vertical: 'middle' };
      c.border = THIN_BORDER;
    });
  }

  const rawBuf = await wb.xlsx.writeBuffer();
  const buffer = Buffer.isBuffer(rawBuf) ? rawBuf : Buffer.from(rawBuf);
  const dateTag = now.toISOString().slice(0, 10);
  const fileName = `Procurement_Orders_${dateTag}.xlsx`;

  return {
    buffer,
    fileName,
    sheetsCount: wb.worksheets.length,
    sheetNames: wb.worksheets.map((w) => w.name)
  };
}
