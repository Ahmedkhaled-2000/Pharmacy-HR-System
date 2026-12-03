/**
 * outstockExcelExporter.js
 * مُصدر تقارير إكسل الفاخر والشامل لإدارة المشتريات والتوريدات (Outstock Handling)
 * مبني باستخدام مكتبة ExcelJS مع دعم التنسيق العربي الكامل (RTL) والألوان الملكية والمعادلات الحسابية
 */

import ExcelJS from 'exceljs';

const THEME = {
  headerBg: '0F766E',       // زمردي غامق للترويسة الرئيسية
  subHeaderBg: '134E4A',    // زمردي أعمق
  accentRoyal: '1E3A8A',    // أزرق ملكي
  white: 'FFFFFF',
  textDark: '0F172A',
  mutedText: '475569',
  borderGray: 'CBD5E1',
  altRowBg: 'F8FAFC',
  highlightGreen: 'DCFCE7',
  textGreen: '14532D',
  highlightRed: 'FFE4E6',
  textRed: '9F1239',
  highlightAmber: 'FEF3C7',
  textAmber: '92400E',
  kpiCardBg: 'F0FDFA',
  totalBg: '0D9488'
};

const THIN_BORDER = {
  top: { style: 'thin', color: { argb: THEME.borderGray } },
  left: { style: 'thin', color: { argb: THEME.borderGray } },
  bottom: { style: 'thin', color: { argb: THEME.borderGray } },
  right: { style: 'thin', color: { argb: THEME.borderGray } }
};

/**
 * تصدير تقرير طلبات الفروع المجمعة لإدارة المشتريات
 * @param {Array} aggregatedData - الأصناف المجمعة
 * @param {Object} options - خيارات الفلتر (selectedBranchName, orgName, search)
 */
export async function exportProcurementOrdersExcel(aggregatedData = [], options = {}) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'منظومة إدارة النواقص والمشتريات';
  wb.lastModifiedBy = 'إدارة المشتريات والتوريدات';
  wb.created = new Date();
  wb.modified = new Date();

  const branchTitle = options.selectedBranchName && options.selectedBranchName !== 'all'
    ? options.selectedBranchName
    : 'كافة الفروع والصيدليات';
  const exportDateStr = new Date().toLocaleDateString('ar-EG', {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric'
  });
  const exportTimeStr = new Date().toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' });

  const category = options.category || 'all'; // 'medication' | 'cosmetics' | 'all'

  let sheetName = 'طلبات الفروع المجمعة';
  let sheetTitle = '📦 كشف طلبات الفروع المجمعة (أدوية ومستحضرات) — إدارة المشتريات والتوريدات';
  let headerColor = THEME.headerBg;

  if (category === 'medication') {
    sheetName = 'طلبات الأدوية المجمعة';
    sheetTitle = '💊 كشف طلبات الأدوية المجمعة للفروع — إدارة المشتريات والتوريدات';
    headerColor = '059669';
  } else if (category === 'medical_supplies') {
    sheetName = 'طلبات المستلزمات الطبية';
    sheetTitle = '🩺 كشف طلبات المستلزمات الطبية المجمعة للفروع — إدارة المشتريات والتوريدات';
    headerColor = '0284C7';
  } else if (category === 'paperwork') {
    sheetName = 'طلبات الورقيات المجمعة';
    sheetTitle = '📄 كشف طلبات الورقيات والمطبوعات المجمعة للفروع — إدارة المشتريات والتوريدات';
    headerColor = 'D97706';
  } else if (category === 'medication_supplies_paperwork' || category === 'medication_and_supplies') {
    sheetName = 'أدوية ومستلزمات وورقيات';
    sheetTitle = '💊🩺📄 كشف طلبات الأدوية والمستلزمات الطبية والورقيات المجمعة — إدارة المشتريات والتوريدات';
    headerColor = '0F766E';
  } else if (category === 'cosmetics') {
    sheetName = 'طلبات مستحضرات التجميل المجمعة';
    sheetTitle = '💄 كشف طلبات مستحضرات التجميل والعناية المجمعة للفروع — إدارة المشتريات والتوريدات';
    headerColor = 'BE185D';
  }

  // ══════════════════════════════════════════════════════════════════════════════
  // الورقة الأولى: ملخص طلبات الفروع المجمعة (Aggregated Summary)
  // ══════════════════════════════════════════════════════════════════════════════
  const wsSummary = wb.addWorksheet(sheetName, {
    views: [{ rightToLeft: true, showGridLines: true, state: 'frozen', ySplit: 6 }]
  });

  // 1. ترويسة التقرير الرئيسية
  wsSummary.mergeCells('A1:J1');
  const titleCell = wsSummary.getCell('A1');
  titleCell.value = sheetTitle;
  titleCell.font = { name: 'Arial', bold: true, size: 15, color: { argb: THEME.white } };
  titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: headerColor } };
  titleCell.alignment = { horizontal: 'center', vertical: 'middle' };
  wsSummary.getRow(1).height = 42;

  // 2. سطر الميتاداتا والفرع والتوقيت
  wsSummary.mergeCells('A2:J2');
  const metaCell = wsSummary.getCell('A2');
  metaCell.value = `نطاق البيانات: [ ${branchTitle} ]  |  تاريخ وتوقيت الاستخراج: ${exportDateStr} - ${exportTimeStr}  |  المصدر: منظومة النواقص السحابية`;
  metaCell.font = { name: 'Arial', bold: true, size: 10.5, color: { argb: THEME.white } };
  metaCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.subHeaderBg } };
  metaCell.alignment = { horizontal: 'center', vertical: 'middle' };
  wsSummary.getRow(2).height = 24;

  // 3. بطاقات الـ KPI الإحصائية السريعة
  const totalItemsCount = aggregatedData.length;
  const totalQuantitySum = aggregatedData.reduce((acc, i) => acc + Number(i.total_requested_qty || 0), 0);
  const totalOrdersCount = aggregatedData.reduce((acc, i) => acc + Number(i.orders_count || 0), 0);
  const uniqueBranchesCount = new Set(aggregatedData.map(i => i.branch_id || i.branch_name)).size;

  wsSummary.mergeCells('A3:B4');
  const kpi1 = wsSummary.getCell('A3');
  kpi1.value = `📦 إجمالي الأصناف\n${totalItemsCount} صنف مطلوب`;
  kpi1.font = { name: 'Arial', bold: true, size: 11, color: { argb: THEME.textDark } };
  kpi1.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.kpiCardBg } };
  kpi1.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
  kpi1.border = THIN_BORDER;

  wsSummary.mergeCells('C3:E4');
  const kpi2 = wsSummary.getCell('C3');
  kpi2.value = `🔢 إجمالي الكميات المطلوبة\n${totalQuantitySum} وحدة (علبة / شريط)`;
  kpi2.font = { name: 'Arial', bold: true, size: 11, color: { argb: '0E7490' } };
  kpi2.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.kpiCardBg } };
  kpi2.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
  kpi2.border = THIN_BORDER;

  wsSummary.mergeCells('F3:G4');
  const kpi3 = wsSummary.getCell('F3');
  kpi3.value = `👥 عدد طلبات العملاء\n${totalOrdersCount} عميل بانتظار التوفير`;
  kpi3.font = { name: 'Arial', bold: true, size: 11, color: { argb: '7C2D12' } };
  kpi3.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.kpiCardBg } };
  kpi3.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
  kpi3.border = THIN_BORDER;

  wsSummary.mergeCells('H3:J4');
  const kpi4 = wsSummary.getCell('H3');
  kpi4.value = `🏥 الفروع الطالبة\n${uniqueBranchesCount} فرع وصيدلية`;
  kpi4.font = { name: 'Arial', bold: true, size: 11, color: { argb: '1E3A8A' } };
  kpi4.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.kpiCardBg } };
  kpi4.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
  kpi4.border = THIN_BORDER;

  // سطر فارغ للفصل
  wsSummary.getRow(5).height = 10;

  // تجميع تنفيذي موحد لكافة الفروع لشركات التوزيع (ابن سينا، فارما أوفرسيز، المتحدة، إلخ)
  const distributorMap = new Map();
  aggregatedData.forEach((item) => {
    const medKey = `${String(item.medication_name || '').trim().toLowerCase()}_${item.unit_type || 'pack'}`;
    if (!distributorMap.has(medKey)) {
      distributorMap.set(medKey, {
        medicationName: item.medication_name,
        unitType: item.unit_type,
        itemType: item.item_type,
        totalRequestedQty: 0,
        ordersCount: 0,
        branchList: [],
        details: []
      });
    }
    const entry = distributorMap.get(medKey);
    const qty = Number(item.total_requested_qty || 0);
    entry.totalRequestedQty += qty;
    entry.ordersCount += Number(item.orders_count || 1);
    const bName = item.branch_name || item.branch_id || 'الفرع';
    entry.branchList.push(`${bName} (${qty})`);
    if (Array.isArray(item.item_details)) {
      entry.details.push(...item.item_details);
    }
  });
  const distributorAggregated = Array.from(distributorMap.values());

  // 4. عناوين جدول أمر الشراء الموحد لشركات التوزيع
  const summaryHeaders = [
    'م',
    'اسم الصنف الدوائي / المستحضر',
    'الوحدة',
    'إجمالي الكمية المطلوبة لكافة الفروع',
    'توزيع الحصص بالفروع الطالبة',
    'عدد الطلبات',
    'متوسط السعر (ج.م)',
    'إجمالي القيمة التقديرية (ج.م)',
    'شركة التوزيع المقترحة',
    'ملاحظات أمر التوريد'
  ];

  const headerRow = wsSummary.getRow(6);
  headerRow.values = summaryHeaders;
  headerRow.height = 30;
  headerRow.eachCell((cell) => {
    cell.font = { name: 'Arial', bold: true, size: 11, color: { argb: THEME.white } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.headerBg } };
    cell.alignment = { horizontal: 'center', vertical: 'middle' };
    cell.border = THIN_BORDER;
  });

  // عرض الأعمدة
  wsSummary.columns = [
    { key: 'index', width: 6 },
    { key: 'medication_name', width: 34 },
    { key: 'unit_type', width: 14 },
    { key: 'total_qty', width: 22 },
    { key: 'branch_breakdown', width: 36 },
    { key: 'orders_count', width: 14 },
    { key: 'unit_price', width: 16 },
    { key: 'total_price', width: 20 },
    { key: 'distributor', width: 24 },
    { key: 'procurement_notes', width: 26 }
  ];

  // 5. كتابة صفوف البيانات المجمعة
  let currentRowIndex = 7;
  distributorAggregated.forEach((item, idx) => {
    const isEven = idx % 2 === 0;
    const unitLabel = item.unitType === 'strip' ? 'شريط' : 'علبة';

    const details = item.details || [];
    let avgPrice = 0;
    if (details.length > 0) {
      const sumPrices = details.reduce((sum, d) => sum + parseFloat(d.unitPrice || 0), 0);
      avgPrice = (sumPrices / details.length) || 0;
    }

    const row = wsSummary.getRow(currentRowIndex);
    row.values = [
      idx + 1,
      item.medicationName || '',
      unitLabel,
      Number(item.totalRequestedQty || 0),
      item.branchList.join(' | '),
      Number(item.ordersCount || 0),
      avgPrice > 0 ? parseFloat(avgPrice.toFixed(2)) : 0,
      { formula: `D${currentRowIndex}*G${currentRowIndex}`, result: (Number(item.totalRequestedQty || 0) * avgPrice) },
      'ابن سينا / فارما أوفرسيز / المتحدة',
      'أمر شراء مجمع معتمد'
    ];
    row.height = 25;

    row.eachCell((cell, colNumber) => {
      cell.font = { name: 'Arial', size: 10.5, color: { argb: THEME.textDark } };
      cell.border = THIN_BORDER;
      cell.alignment = { vertical: 'middle' };

      if (colNumber === 1 || colNumber === 3) {
        cell.alignment = { horizontal: 'center', vertical: 'middle' };
      } else if (colNumber === 2) {
        cell.font = { name: 'Arial', bold: true, size: 11, color: { argb: '0F172A' } };
        cell.alignment = { horizontal: 'right', vertical: 'middle' };
      } else if (colNumber === 4) {
        cell.font = { name: 'Arial', bold: true, size: 12, color: { argb: '0E7490' } };
        cell.alignment = { horizontal: 'center', vertical: 'middle' };
      } else if (colNumber === 5) {
        cell.alignment = { horizontal: 'right', vertical: 'middle' };
        cell.font = { name: 'Arial', size: 10, color: { argb: '334155' } };
      } else if (colNumber === 6) {
        cell.alignment = { horizontal: 'center', vertical: 'middle' };
      } else if (colNumber === 7 || colNumber === 8) {
        cell.alignment = { horizontal: 'center', vertical: 'middle' };
        cell.numFmt = '#,##0.00';
      } else if (colNumber === 9 || colNumber === 10) {
        cell.alignment = { horizontal: 'center', vertical: 'middle' };
      }

      if (!isEven) {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.altRowBg } };
      }
    });

    currentRowIndex++;
  });

  // 6. صف المجاميع الإجمالية (Totals Row)
  const totalRow = wsSummary.getRow(currentRowIndex);
  wsSummary.mergeCells(`A${currentRowIndex}:C${currentRowIndex}`);
  const totLabel = wsSummary.getCell(`A${currentRowIndex}`);
  totLabel.value = 'الإجمالي العام لكافة أصناف أمر الشراء:';
  totLabel.font = { name: 'Arial', bold: true, size: 11.5, color: { argb: THEME.white } };
  totLabel.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.totalBg } };
  totLabel.alignment = { horizontal: 'center', vertical: 'middle' };

  totalRow.getCell(4).value = { formula: `SUM(D7:D${currentRowIndex - 1})` };
  totalRow.getCell(4).font = { name: 'Arial', bold: true, size: 12, color: { argb: THEME.white } };
  totalRow.getCell(4).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.totalBg } };
  totalRow.getCell(4).alignment = { horizontal: 'center', vertical: 'middle' };

  totalRow.getCell(5).value = '-';
  totalRow.getCell(5).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.totalBg } };
  totalRow.getCell(5).alignment = { horizontal: 'center', vertical: 'middle' };

  totalRow.getCell(6).value = { formula: `SUM(F7:F${currentRowIndex - 1})` };
  totalRow.getCell(6).font = { name: 'Arial', bold: true, size: 12, color: { argb: THEME.white } };
  totalRow.getCell(6).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.totalBg } };
  totalRow.getCell(6).alignment = { horizontal: 'center', vertical: 'middle' };

  totalRow.getCell(7).value = '-';
  totalRow.getCell(7).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.totalBg } };
  totalRow.getCell(7).alignment = { horizontal: 'center', vertical: 'middle' };

  totalRow.getCell(8).value = { formula: `SUM(H7:H${currentRowIndex - 1})` };
  totalRow.getCell(8).font = { name: 'Arial', bold: true, size: 12, color: { argb: THEME.white } };
  totalRow.getCell(8).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.totalBg } };
  totalRow.getCell(8).alignment = { horizontal: 'center', vertical: 'middle' };
  totalRow.getCell(8).numFmt = '#,##0.00';

  wsSummary.mergeCells(`I${currentRowIndex}:J${currentRowIndex}`);
  const totEnd = wsSummary.getCell(`I${currentRowIndex}`);
  totEnd.value = 'جاهز للتوريد المباشر من الموزعين';
  totEnd.font = { name: 'Arial', bold: true, size: 10, color: { argb: THEME.white } };
  totEnd.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.totalBg } };
  totEnd.alignment = { horizontal: 'center', vertical: 'middle' };

  totalRow.height = 32;
  totalRow.eachCell((c) => { c.border = THIN_BORDER; });

  // ══════════════════════════════════════════════════════════════════════════════
  // الورقة الثانية: الأصناف المنفصلة للفروع (عدم التجميع — كل طلب فرع في سطر مستقل)
  // ══════════════════════════════════════════════════════════════════════════════
  const wsDetails = wb.addWorksheet('الأصناف المنفصلة للفروع', {
    views: [{ rightToLeft: true, showGridLines: true, state: 'frozen', ySplit: 2 }]
  });

  // ترويسة الورقة الثانية
  wsDetails.mergeCells('A1:J1');
  const dTitle = wsDetails.getCell('A1');
  dTitle.value = '📋 كشف الأصناف المنفصلة للفروع (كل طلب في سطر مستقل دون تجميع الأصناف المتكررة)';
  dTitle.font = { name: 'Arial', bold: true, size: 13, color: { argb: THEME.white } };
  dTitle.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.accentRoyal } };
  dTitle.alignment = { horizontal: 'center', vertical: 'middle' };
  wsDetails.getRow(1).height = 36;

  const detailHeaders = [
    'م',
    'رقم الطلب',
    'الفرع الطالب',
    'الصيدلي المسؤول',
    'تاريخ وتوقيت الطلب الدقيق',
    'نوع الطلب',
    'اسم المستحضر / الصنف',
    'الوحدة',
    'الكمية المطلوبة',
    'ملاحظات الصيدلي ومستوى الاستعجال'
  ];

  const dHeadRow = wsDetails.getRow(2);
  dHeadRow.values = detailHeaders;
  dHeadRow.height = 28;
  dHeadRow.eachCell((cell) => {
    cell.font = { name: 'Arial', bold: true, size: 10.5, color: { argb: THEME.white } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: '1E40AF' } };
    cell.alignment = { horizontal: 'center', vertical: 'middle' };
    cell.border = THIN_BORDER;
  });

  wsDetails.columns = [
    { key: 'idx', width: 6 },
    { key: 'orderNumber', width: 20 },
    { key: 'branch', width: 22 },
    { key: 'pharmacist', width: 22 },
    { key: 'date', width: 24 },
    { key: 'type', width: 22 },
    { key: 'medication', width: 32 },
    { key: 'unit', width: 14 },
    { key: 'qty', width: 14 },
    { key: 'notes', width: 30 }
  ];

  let detailRowIdx = 3;
  let counter = 1;

  const itemsList = Array.isArray(options.individualOrders) && options.individualOrders.length > 0
    ? options.individualOrders.map(o => ({
        orderNumber: o.orderNumber,
        branchName: o.branchName || o.branchId || 'الفرع',
        responsiblePharmacist: o.responsiblePharmacist || 'الصيدلي المسؤول',
        createdAt: o.createdAt,
        orderType: o.orderType,
        medicationName: o.medicationName,
        unitType: o.unitType,
        quantity: o.quantity,
        notes: [o.pharmacistNotes, o.urgencyLevel === 'urgent' ? '⚠️ عاجل' : ''].filter(Boolean).join(' | ') || '-'
      }))
    : (() => {
        const list = [];
        aggregatedData.forEach((group) => {
          (group.item_details || []).forEach((d) => {
            list.push({
              orderNumber: d.orderNumber,
              branchName: group.branch_name || group.branch_id || 'الفرع',
              responsiblePharmacist: d.responsiblePharmacist || 'الصيدلي المسؤول',
              createdAt: d.createdAt,
              orderType: d.orderType,
              medicationName: group.medication_name,
              unitType: group.unit_type,
              quantity: d.quantity,
              notes: [d.pharmacistNotes, d.branchRequestReason].filter(Boolean).join(' | ') || (d.urgencyLevel === 'urgent' ? '⚠️ عاجل' : '-')
            });
          });
        });
        return list;
      })();

  itemsList.forEach((d) => {
    const dRow = wsDetails.getRow(detailRowIdx);
    const isEvenD = counter % 2 === 0;
    const orderDate = d.createdAt
      ? new Date(d.createdAt).toLocaleDateString('ar-EG') + ' - ' + new Date(d.createdAt).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' })
      : '-';

    const typeLabel = d.orderType === 'branch' ? '🏢 طلب مخزون للفرع (عجز رفوف)' : '👤 طلب عميل نقدي';

    dRow.values = [
      counter,
      d.orderNumber || '-',
      d.branchName,
      d.responsiblePharmacist,
      orderDate,
      typeLabel,
      d.medicationName || '',
      d.unitType === 'strip' ? 'شريط' : 'علبة',
      Number(d.quantity || 1),
      d.notes
    ];
    dRow.height = 24;

    dRow.eachCell((c, cIdx) => {
      c.font = { name: 'Arial', size: 10, color: { argb: THEME.textDark } };
      c.border = THIN_BORDER;
      c.alignment = { vertical: 'middle' };

      if (cIdx === 1 || cIdx === 8 || cIdx === 9) {
        c.alignment = { horizontal: 'center', vertical: 'middle' };
      } else if (cIdx === 2 || cIdx === 7) {
        c.font = { name: 'Arial', bold: true, size: 10.5, color: { argb: '0F172A' } };
      } else if (cIdx === 5) {
        c.alignment = { horizontal: 'center', vertical: 'middle' };
        c.font = { name: 'Arial', bold: true, size: 9.5, color: { argb: '475569' } };
      } else if (cIdx === 6) {
        c.alignment = { horizontal: 'center', vertical: 'middle' };
        c.font = { name: 'Arial', bold: true, size: 10, color: d.orderType === 'branch' ? { argb: '92400E' } : { argb: '047857' } };
      }

      if (!isEvenD) {
        c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.altRowBg } };
      }
    });

    detailRowIdx++;
    counter++;
  });

  // إنشاء الملف وتنزيله
  const buffer = await wb.xlsx.writeBuffer();
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  });

  const url = window.URL.createObjectURL(blob);
  let baseFileName = 'طلبات-الفروع-المجمعة';
  if (category === 'medication') baseFileName = 'طلبات-الأدوية-المجمعة';
  else if (category === 'medical_supplies') baseFileName = 'طلبات-المستلزمات-الطبية-المجمعة';
  else if (category === 'medication_and_supplies') baseFileName = 'طلبات-الأدوية-والمستلزمات-المجمعة';
  else if (category === 'cosmetics') baseFileName = 'طلبات-مستحضرات-التجميل-المجمعة';

  const fileNameClean = `${baseFileName}-${new Date().toISOString().slice(0, 10)}.xlsx`;
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileNameClean;
  document.body.appendChild(anchor);
  anchor.click();
  window.URL.revokeObjectURL(url);
  document.body.removeChild(anchor);

  return true;
}

/**
 * ══════════════════════════════════════════════════════════════════════════════
 * تصدير ملف إكسل فارغ بتصميم احترافي لكتالوج الأدوية وتحديث الأسعار
 * يحتوي على جميع حقول كارتة الصنف مع أمثلة إرشادية وتنسيق ملكي
 * ══════════════════════════════════════════════════════════════════════════════
 */
export async function exportMedicationCatalogTemplateExcel() {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'منظومة إدارة النواقص والمشتريات';
  wb.lastModifiedBy = 'المسؤول - هيئة الدواء المصرية ودراج آي';
  wb.created = new Date();
  wb.modified = new Date();

  const ws = wb.addWorksheet('تحديث وتعديل أسعار الأدوية', {
    views: [{ rtl: true, showGridLines: true }],
    pageSetup: { orientation: 'landscape', fitToPage: true }
  });

  // ترويسة النموذج الاحترافي الشامل (20 عموداً من A إلى T)
  ws.mergeCells('A1:T1');
  const titleCell = ws.getCell('A1');
  titleCell.value = '📋 نموذج كارتة الأصناف والكتالوج الدوائي والمشتريات الرسمي (Master Pharmacy Catalog & Pricing Sheet)';
  titleCell.font = { name: 'Arial', size: 14, bold: true, color: { argb: THEME.white } };
  titleCell.alignment = { horizontal: 'center', vertical: 'middle' };
  titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.headerBg } };
  ws.getRow(1).height = 36;

  // سطر الإرشادات
  ws.mergeCells('A2:T2');
  const infoCell = ws.getCell('A2');
  infoCell.value = '💡 تعليمات: يرجى ملء الحقول الإلزامية (*). يتيح النظام التعرف التلقائي على الأصناف، حساب هوامش الربح، وفحص وتعديل البيانات في نافذة المعاينة التفاعلية قبل الحفظ والاعتماد النهائي.';
  infoCell.font = { name: 'Arial', size: 10, italic: true, color: { argb: '134E4A' } };
  infoCell.alignment = { horizontal: 'center', vertical: 'middle' };
  infoCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'CCFBF1' } };
  ws.getRow(2).height = 24;

  // الأعمدة العشرين الرسمية المطلوبة بالضبط
  const columns = [
    { key: 'nameAr', header: 'اسم الصنف *', width: 28 },
    { key: 'detailedName', header: 'الاسم التفصيلي', width: 30 },
    { key: 'publicPrice', header: 'سعر البيع *', width: 16 },
    { key: 'supplier', header: 'المورد', width: 22 },
    { key: 'discount', header: 'خصم %', width: 14 },
    { key: 'extraDiscount', header: 'خصم اضافي %', width: 14 },
    { key: 'applyVat', header: 'تطبيق ضريبة القيمة المضافة (نعم/لا)', width: 26 },
    { key: 'department', header: 'القسم', width: 18 },
    { key: 'category', header: 'فئة التصنيف', width: 22 },
    { key: 'isCostCalculated', header: 'بحساب سعر التكلفة (نعم/لا)', width: 22 },
    { key: 'lastCostPrice', header: 'اخر سعر تكلفة', width: 16 },
    { key: 'packSize', header: 'الاجزاء (الشرائط/الوحدات) *', width: 22 },
    { key: 'maxSaleDiscount', header: 'اقصى خصم على المبيعات %', width: 22 },
    { key: 'currentStock', header: 'الرصيد الحالي', width: 16 },
    { key: 'avgCostPrice', header: 'متوسط سعر التكلفة', width: 18 },
    { key: 'profitMargin', header: '% الربح', width: 14 },
    { key: 'applyExpiryDate', header: 'تطبيق تاريخ صلاحية (نعم/لا)', width: 24 },
    { key: 'printStickers', header: 'طباعة لواصق (نعم/لا)', width: 18 },
    { key: 'isImported', header: 'صنف مستورد (نعم/لا)', width: 18 },
    { key: 'barcode', header: 'الباركود الدولي', width: 22 }
  ];

  ws.columns = columns;

  // صف الترويسة الرئيسية للأعمدة
  const headerRow = ws.getRow(3);
  headerRow.values = columns.map(c => c.header);
  headerRow.height = 30;
  headerRow.eachCell((cell) => {
    cell.font = { name: 'Arial', size: 10.5, bold: true, color: { argb: THEME.white } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.subHeaderBg } };
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    cell.border = THIN_BORDER;
  });

  // أمثلة إرشادية عملية واقعية (صنف دوائي محلي + مستحضر تجميلي + صنف مستورد)
  const sampleRows = [
    [
      'أوجمنتين 1 جم أقراص',
      'Augmentin 1000mg F.C. Tablets - 14 Tabs',
      130.00,
      'الشركة المتحدة للتوزيع (UCP)',
      20.0,
      2.5,
      'لا',
      'أدوية',
      'مضادات حيوية واسعة المجال',
      'نعم',
      100.75,
      2,
      5.0,
      45,
      101.20,
      29.0,
      'نعم',
      'نعم',
      'لا',
      '6221001001011'
    ],
    [
      'لاروش بوزيه واقي شمس 50 مل',
      'La Roche-Posay Anthelios UVMune 400 Fluid 50ml',
      580.00,
      'لوريال بروفيشنال إيجيبت',
      15.0,
      0.0,
      'نعم',
      'مستحضرات تجميل',
      'العناية بالبشرة والحماية من الشمس',
      'نعم',
      450.00,
      1,
      0.0,
      18,
      450.00,
      28.8,
      'نعم',
      'نعم',
      'نعم',
      '3337875777482'
    ],
    [
      'كونكور 5 مجم 30 قرص',
      'Concor 5mg Tablets (Bisoprolol Fumarate) 30 Tabs',
      78.00,
      'ابن سينا فارما',
      18.5,
      1.5,
      'لا',
      'أدوية',
      'أدوية الضغط والقلب (Beta Blockers)',
      'نعم',
      62.40,
      3,
      3.0,
      60,
      62.40,
      25.0,
      'نعم',
      'نعم',
      'لا',
      '6221025032362'
    ]
  ];

  sampleRows.forEach((rowValues) => {
    const row = ws.addRow(rowValues);
    row.height = 24;
    row.eachCell((cell, colNumber) => {
      cell.font = { name: 'Arial', size: 9.5, color: { argb: THEME.textDark } };
      cell.border = THIN_BORDER;
      cell.alignment = { vertical: 'middle', horizontal: 'center' };

      // اسم الصنف والاسم التفصيلي
      if (colNumber === 1 || colNumber === 2 || colNumber === 4 || colNumber === 9) {
        cell.alignment = { vertical: 'middle', horizontal: 'right' };
      }

      // أسعار ونسب
      if (colNumber === 3 || colNumber === 11 || colNumber === 15) {
        cell.numFmt = '#,##0.00';
        cell.font = { name: 'Arial', size: 10, bold: true, color: { argb: '065F46' } };
      } else if (colNumber === 5 || colNumber === 6 || colNumber === 13 || colNumber === 16) {
        cell.numFmt = '0.0"%"';
      } else if (colNumber === 12 || colNumber === 14) {
        cell.numFmt = '#,##0';
      } else if (colNumber === 20) {
        cell.numFmt = '@'; // باركود كنص
      }
    });
  });

  const buffer = await wb.xlsx.writeBuffer();
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  });

  const url = window.URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `نموذج-كتالوج-الأدوية-المعتمد-20-حقل-${new Date().toISOString().slice(0, 10)}.xlsx`;
  document.body.appendChild(anchor);
  anchor.click();
  window.URL.revokeObjectURL(url);
  document.body.removeChild(anchor);

  return true;
}

/**
 * ══════════════════════════════════════════════════════════════════════════════
 * محرك التحليل الذكي وقراءة ملفات الإكسل مع الفلترة الصارمة والتعرف الصيدلاني (Clinical Pharma Parser)
 * يضمن:
 * 1. استبعاد صفوف التعليمات والإرشادات وترويسات الأعمدة والمجاميع نهائياً.
 * 2. قراءة الأصناف الحقيقية فقط بدقة فائقة واكتشاف الأشكال الصيدلانية وأحجام العلب.
 * 3. تصحيح الباركودات الدولية ومعالجة الأرقام والنسب وهوامش الربح.
 * ══════════════════════════════════════════════════════════════════════════════
 */

// قائمة الكلمات الدلالية لصفوف التعليمات والإرشادات المستبعدة تماماً
const INSTRUCTION_KEYWORDS = [
  'تعليمات',
  'يرجى ملء',
  'يرجى ملء الحقول',
  'الحقول الإلزامية',
  'الحقول الالزامية',
  'نموذج كارتة',
  'نموذج كارته',
  'إرشادات',
  'ارشادات',
  'شروط',
  'ملاحظة',
  'ملحوظة',
  'تنبيه',
  'master pharmacy',
  'pricing sheet',
  'catalog template',
  'التعرف التلقائي',
  'وفحص وتعديل البيانات',
  'نافذة المعاينة التفاعلية',
  'نافذه المعاينه',
  'دليل الاستخدام',
  'كشف أسعار',
  'كشف اسعار'
];

// قائمة أسماء ترويسات الأعمدة التي يجب عدم اعتبارها أصنافاً
const COLUMN_HEADER_KEYWORDS = [
  'اسم الصنف',
  'اسم الصنف *',
  'اسم الدواء',
  'اسم المستحضر',
  'الاسم التجاري',
  'الاسم التفصيلي',
  'سعر البيع',
  'سعر البيع *',
  'الباركود الدولي',
  'المورد',
  'القسم',
  'فئة التصنيف',
  'بحساب سعر التكلفة',
  'اخر سعر تكلفة',
  'الاجزاء',
  'الاجزاء (الشرائط/الوحدات) *',
  'الأجزاء (الشرائط/الوحدات) *',
  'اقصى خصم على المبيعات %',
  'أقصى خصم على المبيعات %',
  'الرصيد الحالي',
  'متوسط سعر التكلفة',
  '% الربح',
  'تطبيق تاريخ صلاحية (نعم/لا)',
  'طباعة لواصق (نعم/لا)',
  'صنف مستورد (نعم/لا)',
  'تطبيق ضريبة القيمة المضافة (نعم/لا)',
  'trade name',
  'detailed name',
  'public price',
  'gtin barcode',
  'item name',
  'product name',
  'pack size'
];

// كلمات المجاميع والإجماليات
const TOTAL_SUMMARY_KEYWORDS = [
  'الإجمالي',
  'الاجمالي',
  'المجموع',
  'المجموع الكلي',
  'المجموع العام',
  'total',
  'grand total',
  'subtotal'
];

/**
 * تنظيف وتنسيق الباركود الدولي ومعالجة الصيغ العلمية الناتجة عن إكسل
 */
function cleanBarcodeString(val) {
  if (!val) return '';
  let str = String(val).trim();
  if (/[0-9]+(?:\.[0-9]+)?[eE]\+[0-9]+/.test(str)) {
    try {
      const num = Number(str);
      if (!isNaN(num)) {
        str = BigInt(Math.round(num)).toString();
      }
    } catch (_) {}
  }
  return str.replace(/[\s\t\r\n'"]/g, '');
}

/**
 * تنظيف اسم الصنف من علامات النجمة والأرقام الإرشادية والرموز
 */
function cleanTradeName(name) {
  if (!name) return '';
  return String(name)
    .replace(/^[*#💡📋⚠️\s]+/, '')
    .replace(/[*#💡📋⚠️\s]+$/, '')
    .replace(/\s*\*+\s*$/, '')
    .trim();
}

/**
 * فحص صارم ومحكم لتأكيد ما إذا كان السطر صنفاً حقيقياً وليس ترويسة أو تعليمة أو سطر فارغ
 */
function isGenuineProductRow(nameAr, detailedName, nameEn, barcode, price, rawRowText) {
  const normName = String(nameAr || '').trim().toLowerCase();
  const normDetail = String(detailedName || '').trim().toLowerCase();
  const normEn = String(nameEn || '').trim().toLowerCase();
  const normRow = String(rawRowText || '').trim().toLowerCase();

  // 1. استبعاد تام إذا احتوى السطر على أي من كلمات التعليمات أو الإرشادات
  for (const kw of INSTRUCTION_KEYWORDS) {
    if (normRow.includes(kw) || normName.includes(kw) || normDetail.includes(kw)) {
      return false;
    }
  }

  // 2. استبعاد تام إذا كان اسم الصنف يطابق أو يبدأ بأسماء ترويسات الأعمدة
  for (const hdr of COLUMN_HEADER_KEYWORDS) {
    if (normName === hdr || normName === `${hdr} *` || normName.startsWith(`${hdr} *`) || normDetail === hdr) {
      return false;
    }
  }

  // 3. استبعاد سطور الإجماليات والمجاميع
  for (const tot of TOTAL_SUMMARY_KEYWORDS) {
    if (normName.startsWith(tot) || normRow.startsWith(tot)) {
      return false;
    }
  }

  // 4. استبعاد الأسطر الوهمية / التجريبية الناتجة عن القوالب الفارغة مثل "صنف جديد" بدون أي سعر أو باركود
  if (/^صنف\s+جديد\s*\d*$/i.test(normName) || /^صنف\s+تجريبي/i.test(normName) || /^مثال\s*\d*/i.test(normName)) {
    if (!barcode && (!price || price <= 0)) {
      return false;
    }
  }

  // 5. التحقق من وجود اسم فعلي ومعقول
  const stripped = normName.replace(/[*#💡📋⚠️\-_/\\().+\d\s]/g, '').trim();
  if (stripped.length < 2 && !barcode && !normEn) {
    return false;
  }

  // 6. التحقق من ألا يكون السطر مجرد أرقام ورموز دون هوية صيدلانية
  if (/^[\d\s.,\-_*]+$/.test(normName) && !normEn && !normDetail) {
    return false;
  }

  return true;
}

/**
 * محرك استنتاج الخصائص الصيدلانية والتجميلية (Clinical Pharma Deduction)
 */
function deduceClinicalProductMeta(nameAr, nameEn, detailedName, supplier = '') {
  const combined = `${nameAr || ''} ${nameEn || ''} ${detailedName || ''} ${supplier || ''}`.toLowerCase();

  // 1. تصنيف المستحضرات والعناية
  const isCosmetic = /\b(واقي\s*شمس|صن\s*بلوك|sunblock|sunscreen|كريم\s*ترطيب|مرطب|لوشن|سيروم|serum|شامبو|shampoo|بلسم|conditioner|غسول\s*بشرة|غسول\s*وجه|micellar|ميسيلار|صابون|معجون\s*اسنان|معجون\s*أسنان|toothpaste|عطر|body\s*splash|سبلاش|deodorant|مزيل\s*عرق|زيت\s*شعر|تونر|toner|لاروش|لاروش\s*بوزيه|la\s*roche|vichy|فيشي|cerave|سيرافي|bioderma|بيوديرما|eucerin|يوسيرين|لوريال|loreal)\b/i.test(combined);

  const department = isCosmetic ? 'مستحضرات تجميل' : 'أدوية';
  const category = isCosmetic ? 'العناية بالبشرة والتجميل' : 'أدوية علاجية';
  const itemType = isCosmetic ? 'cosmetics' : 'medication';

  // 2. استنتاج الشكل الصيدلاني ووحدة الصرف
  let dosageForm = 'أقراص مغلفة';
  let unitName = 'شريط';
  let packSize = 1;

  if (/\b(syrup|شراب)\b/i.test(combined)) {
    dosageForm = 'شراب فموي';
    unitName = 'زجاجة';
    packSize = 1;
  } else if (/\b(susp|suspension|معلق)\b/i.test(combined)) {
    dosageForm = 'معلق للشرب';
    unitName = 'زجاجة';
    packSize = 1;
  } else if (/\b(drop|drops|نقط|قطرة|قطره)\b/i.test(combined)) {
    dosageForm = 'نقط (قطرة)';
    unitName = 'زجاجة';
    packSize = 1;
  } else if (/\b(cream|كريم)\b/i.test(combined)) {
    dosageForm = 'كريم موضعي';
    unitName = 'أنبوبة';
    packSize = 1;
  } else if (/\b(oint|ointment|مرهم)\b/i.test(combined)) {
    dosageForm = 'مرهم موضعي';
    unitName = 'أنبوبة';
    packSize = 1;
  } else if (/\b(gel|جل)\b/i.test(combined)) {
    dosageForm = 'جل موضعي';
    unitName = 'أنبوبة';
    packSize = 1;
  } else if (/\b(spray|بخاخ|بخاخة|رذاذ)\b/i.test(combined)) {
    dosageForm = 'بخاخ موضعي';
    unitName = 'عبوة';
    packSize = 1;
  } else if (/\b(lotion|لوشن)\b/i.test(combined)) {
    dosageForm = 'لوشن موضعي';
    unitName = 'زجاجة';
    packSize = 1;
  } else if (/\b(vial|فيال)\b/i.test(combined)) {
    const vm = combined.match(/(\d+)\s*(vial|فيال)/i);
    dosageForm = 'فيال حقن';
    unitName = 'فيال';
    packSize = vm ? parseInt(vm[1], 10) : 1;
  } else if (/\b(amp|ampoule|امبول|أمبول|أمبولات|امبولات)\b/i.test(combined)) {
    const am = combined.match(/(\d+)\s*(amp|امبول|أمبول|أمبولات)/i);
    dosageForm = 'أمبولات حقن';
    unitName = 'أمبول';
    packSize = am ? parseInt(am[1], 10) : 5;
  } else if (/\b(sachet|sachets|فوار|أكياس|اكياس|كيس)\b/i.test(combined)) {
    const sm = combined.match(/(\d+)\s*(sachet|كيس|أكياس|اكياس)/i);
    dosageForm = 'أكياس فوار';
    unitName = 'كيس فوار';
    packSize = sm ? parseInt(sm[1], 10) : 10;
  } else if (/\b(supp|suppository|لبوس|تحاميل)\b/i.test(combined)) {
    dosageForm = 'لبوس (تحاميل)';
    unitName = 'شريط';
    packSize = 2;
  } else if (/\b(cap|capsule|كبسول|كبسولات)\b/i.test(combined)) {
    dosageForm = 'كبسولات';
    unitName = 'شريط';
    const cm = combined.match(/(\d+)\s*(cap|capsule|كبسول|كبسولة|كبسولات)/i);
    if (cm) {
      const tot = parseInt(cm[1], 10);
      packSize = tot >= 30 ? Math.round(tot / 10) : (tot >= 14 ? 2 : 1);
    } else {
      packSize = 2;
    }
  } else {
    dosageForm = isCosmetic ? 'مستحضر تجميلي' : 'أقراص مغلفة';
    unitName = isCosmetic ? 'عبوة' : 'شريط';
    if (!isCosmetic) {
      const tm = combined.match(/(\d+)\s*(tab|tabs|tablet|tablets|قرص|أقراص|اقراص)/i);
      if (tm) {
        const tot = parseInt(tm[1], 10);
        if (tot === 30) packSize = 3;
        else if (tot === 20 || tot === 28 || tot === 14) packSize = 2;
        else if (tot === 21) packSize = 3;
        else if (tot === 10) packSize = 1;
        else if (tot >= 40) packSize = Math.round(tot / 10);
        else packSize = 2;
      } else {
        const stm = combined.match(/(\d+)\s*(strip|strips|شريط|شرائط)/i);
        packSize = stm ? parseInt(stm[1], 10) : 2;
      }
    }
  }

  // فحص أدوية الجدول والثلاجة
  const isTableDrug = /\b(ترامادول|زولام|ليريكا|بريجابالين|كلونازيبام|أبتريل|ابتريل|ترامال|مورفين|فاليوم|ديازيبام|زانكس|ميدودرين)\b/i.test(combined);
  const isRefrigerated = /\b(انسولين|أنسولين|insulin|ميكستارد|لانتوس|نوفورابيد|تطعيم|لقاح|فاكسين|قطرة\s*عين\s*كلورامفينيكول)\b/i.test(combined);

  return {
    department,
    category,
    itemType,
    dosageForm,
    unitName,
    packSize: Math.max(1, packSize),
    isTableDrug,
    isRefrigerated
  };
}

export async function parseMedicationExcelFile(file) {
  if (!file) throw new Error('يرجى اختيار ملف إكسل');

  const arrayBuffer = await file.arrayBuffer();
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(arrayBuffer);

  const ws = wb.worksheets[0];
  if (!ws) throw new Error('الملف فارغ أو لا يحتوي على أوراق عمل صالحة');

  // ── فحص أول 15 سطراً لاكتشاف صف ترويسة الأعمدة الحقيقي بنظام الدرجات الذكي (Scoring Engine) ──
  let bestHeaderScore = 0;
  let headerRowIndex = 3; // افتراضي آمن إذا لم يتم العثور على ترويسة واضحة

  let barcodeCol = -1;
  let nameArCol = -1;
  let detailedNameCol = -1;
  let priceCol = -1;
  let supplierCol = -1;
  let discountCol = -1;
  let extraDiscountCol = -1;
  let vatCol = -1;
  let departmentCol = -1;
  let categoryCol = -1;
  let costCalculatedCol = -1;
  let lastCostCol = -1;
  let packSizeCol = -1;
  let maxDiscountCol = -1;
  let stockCol = -1;
  let avgCostCol = -1;
  let profitMarginCol = -1;
  let expiryCol = -1;
  let printStickersCol = -1;
  let importedCol = -1;
  let nameEnCol = -1;
  let genericCol = -1;
  let dosageFormCol = -1;
  let unitNameCol = -1;
  let manufacturerCol = -1;
  let tableDrugCol = -1;
  let refrigeratedCol = -1;

  for (let r = 1; r <= Math.min(ws.rowCount, 15); r++) {
    const row = ws.getRow(r);
    let rowText = '';
    row.eachCell((cell) => {
      rowText += ' ' + String(cell.value || '');
    });
    rowText = rowText.toLowerCase();

    // استبعاد صفوف التعليمات والإرشادات والعناوين العريضة
    let isInstruction = false;
    for (const kw of INSTRUCTION_KEYWORDS) {
      if (rowText.includes(kw)) {
        isInstruction = true;
        break;
      }
    }
    if (isInstruction) continue;

    // قياس عدد الأعمدة المتعرف عليها في هذا السطر
    let currentScore = 0;
    const tempCols = {};

    row.eachCell((cell, colNumber) => {
      const txt = String(cell.value || '').trim().toLowerCase();
      if (!txt) return;

      if (txt.includes('باركود') || txt.includes('gtin') || txt.includes('barcode')) {
        tempCols.barcode = colNumber;
      } else if (txt.includes('تفصيلي') || txt.includes('detailed')) {
        tempCols.detailed = colNumber;
      } else if (txt.includes('صنف') || (txt.includes('اسم') && !txt.includes('مورد')) || txt.includes('trade name')) {
        tempCols.nameAr = colNumber;
      } else if (txt.includes('بيع') || (txt.includes('سعر') && !txt.includes('تكلفة')) || txt.includes('price')) {
        tempCols.price = colNumber;
      } else if (txt.includes('مورد') || txt.includes('supplier') || txt.includes('vendor')) {
        tempCols.supplier = colNumber;
      } else if (txt.includes('اضافي') && txt.includes('خصم')) {
        tempCols.extraDiscount = colNumber;
      } else if (txt.includes('خصم') && !txt.includes('اضافي')) {
        tempCols.discount = colNumber;
      } else if (txt.includes('قيمة مضافة') || txt.includes('مضافة') || txt.includes('vat')) {
        tempCols.vat = colNumber;
      } else if (txt.includes('قسم') || txt.includes('department')) {
        tempCols.department = colNumber;
      } else if (txt.includes('تصنيف') || txt.includes('category')) {
        tempCols.category = colNumber;
      } else if (txt.includes('تكلفة') || txt.includes('cost')) {
        tempCols.cost = colNumber;
      } else if (txt.includes('اجزاء') || txt.includes('أجزاء') || txt.includes('شرائط') || txt.includes('pack')) {
        tempCols.packSize = colNumber;
      } else if (txt.includes('رصيد') || txt.includes('stock')) {
        tempCols.stock = colNumber;
      } else if (txt.includes('ربح') || txt.includes('profit')) {
        tempCols.profit = colNumber;
      }
    });

    currentScore = Object.keys(tempCols).length;
    if (currentScore > bestHeaderScore && currentScore >= 3) {
      bestHeaderScore = currentScore;
      headerRowIndex = r;
    }
  }

  // الآن بعد تحديد سطر الترويسة الأفضل، نقوم بربط مواقع الأعمدة بدقة
  const winningRow = ws.getRow(headerRowIndex);
  winningRow.eachCell((cell, colNumber) => {
    const txt = String(cell.value || '').trim().toLowerCase();

    if (txt.includes('باركود') || txt.includes('gtin') || txt.includes('barcode')) {
      barcodeCol = colNumber;
    } else if (txt.includes('تفصيلي') || txt.includes('detailed')) {
      detailedNameCol = colNumber;
    } else if (txt.includes('صنف') || (txt.includes('اسم') && !txt.includes('مورد')) || txt.includes('trade name')) {
      nameArCol = colNumber;
    } else if (txt.includes('بيع') || (txt.includes('سعر') && !txt.includes('تكلفة')) || txt.includes('price')) {
      priceCol = colNumber;
    } else if (txt.includes('مورد') || txt.includes('supplier') || txt.includes('vendor')) {
      supplierCol = colNumber;
    } else if (txt.includes('اضافي') && txt.includes('خصم')) {
      extraDiscountCol = colNumber;
    } else if (txt.includes('اقصى') && txt.includes('خصم')) {
      maxDiscountCol = colNumber;
    } else if (txt.includes('خصم') && !txt.includes('اضافي') && !txt.includes('اقصى')) {
      discountCol = colNumber;
    } else if (txt.includes('قيمة مضافة') || txt.includes('مضافة') || txt.includes('vat')) {
      vatCol = colNumber;
    } else if (txt.includes('قسم') || txt.includes('department') || txt.includes('section')) {
      departmentCol = colNumber;
    } else if (txt.includes('تصنيف') || txt.includes('category') || txt.includes('classification')) {
      categoryCol = colNumber;
    } else if (txt.includes('بحساب') && txt.includes('تكلفة')) {
      costCalculatedCol = colNumber;
    } else if (txt.includes('اخر') && txt.includes('تكلفة')) {
      lastCostCol = colNumber;
    } else if (txt.includes('متوسط') && txt.includes('تكلفة')) {
      avgCostCol = colNumber;
    } else if (txt.includes('اجزاء') || txt.includes('أجزاء') || txt.includes('شرائط') || txt.includes('pack')) {
      packSizeCol = colNumber;
    } else if (txt.includes('رصيد') || txt.includes('stock') || txt.includes('balance')) {
      stockCol = colNumber;
    } else if (txt.includes('ربح') || txt.includes('profit')) {
      profitMarginCol = colNumber;
    } else if (txt.includes('صلاحية') || txt.includes('expiry')) {
      expiryCol = colNumber;
    } else if (txt.includes('لواصق') || txt.includes('ملصق') || txt.includes('label')) {
      printStickersCol = colNumber;
    } else if (txt.includes('مستورد') || txt.includes('imported')) {
      importedCol = colNumber;
    } else if (txt.includes('إنجليزي') || txt.includes('english')) {
      nameEnCol = colNumber;
    } else if (txt.includes('فعالة') || txt.includes('generic')) {
      genericCol = colNumber;
    } else if (txt.includes('شكل') || txt.includes('dosage')) {
      dosageFormCol = colNumber;
    } else if (txt.includes('وحدة') || txt.includes('unit')) {
      unitNameCol = colNumber;
    } else if (txt.includes('شركة') || txt.includes('مصنع') || txt.includes('manufacturer')) {
      manufacturerCol = colNumber;
    } else if (txt.includes('جدول') || txt.includes('مخدر')) {
      tableDrugCol = colNumber;
    } else if (txt.includes('ثلاجة') || txt.includes('تبريد')) {
      refrigeratedCol = colNumber;
    }
  });

  // تعيين الترتيب الافتراضي للأعمدة كـ Fallback للنموذج القياسي المكون من 20 عموداً
  if (nameArCol === -1) nameArCol = 1;
  if (detailedNameCol === -1) detailedNameCol = 2;
  if (priceCol === -1) priceCol = 3;
  if (supplierCol === -1) supplierCol = 4;
  if (discountCol === -1) discountCol = 5;
  if (extraDiscountCol === -1) extraDiscountCol = 6;
  if (vatCol === -1) vatCol = 7;
  if (departmentCol === -1) departmentCol = 8;
  if (categoryCol === -1) categoryCol = 9;
  if (costCalculatedCol === -1) costCalculatedCol = 10;
  if (lastCostCol === -1) lastCostCol = 11;
  if (packSizeCol === -1) packSizeCol = 12;
  if (maxDiscountCol === -1) maxDiscountCol = 13;
  if (stockCol === -1) stockCol = 14;
  if (avgCostCol === -1) avgCostCol = 15;
  if (profitMarginCol === -1) profitMarginCol = 16;
  if (expiryCol === -1) expiryCol = 17;
  if (printStickersCol === -1) printStickersCol = 18;
  if (importedCol === -1) importedCol = 19;
  if (barcodeCol === -1) barcodeCol = 20;

  const parsedItems = [];
  const seenBarcodes = new Set();
  const seenNames = new Set();
  let duplicatesCount = 0;
  const warnings = [];

  for (let r = headerRowIndex + 1; r <= ws.rowCount; r++) {
    const row = ws.getRow(r);

    let rawRowText = '';
    row.eachCell((cell) => {
      rawRowText += ' ' + String(cell.value || '');
    });

    const getVal = (col) => {
      if (col <= 0) return '';
      const cell = row.getCell(col);
      if (!cell || cell.value === null || cell.value === undefined) return '';
      if (typeof cell.value === 'object' && cell.value.text) return String(cell.value.text).trim();
      if (typeof cell.value === 'object' && cell.value.result !== undefined) return String(cell.value.result).trim();
      return String(cell.value).trim();
    };

    const barcode = cleanBarcodeString(getVal(barcodeCol));
    const nameAr = getVal(nameArCol);
    const detailedName = getVal(detailedNameCol);
    const nameEn = getVal(nameEnCol);
    const rawPrice = getVal(priceCol).replace(/[^\d.-]/g, '');
    const price = parseFloat(rawPrice || 0);

    // ── الفلترة الصارمة: استبعاد صفوف التعليمات وصف الترويسة وصف الصنف الإرشادي ──
    if (!isGenuineProductRow(nameAr, detailedName, nameEn, barcode, price, rawRowText)) {
      continue;
    }

    const cleanAr = cleanTradeName(nameAr || detailedName || nameEn);
    const cleanEn = cleanTradeName(nameEn || nameAr || detailedName);
    const cleanDetail = cleanTradeName(detailedName || nameAr);

    if (!cleanAr && !cleanEn && !barcode) {
      continue;
    }

    // استبعاد تكرار الأصناف داخل نفس الملف
    const uniqueKey = barcode || cleanAr.toLowerCase();
    if (uniqueKey) {
      if (seenBarcodes.has(uniqueKey) || (barcode && seenBarcodes.has(barcode)) || seenNames.has(cleanAr.toLowerCase())) {
        duplicatesCount++;
        warnings.push(`تم تخطي صنف مكرر بالملف في السطر ${r}: ${cleanAr || cleanDetail || barcode}`);
        continue;
      }
      if (barcode) seenBarcodes.add(barcode);
      seenNames.add(cleanAr.toLowerCase());
      seenBarcodes.add(uniqueKey);
    }

    const supplier = getVal(supplierCol);
    const discount = parseFloat(getVal(discountCol).replace(/[^\d.-]/g, '') || 0) || 0;
    const extraDiscount = parseFloat(getVal(extraDiscountCol).replace(/[^\d.-]/g, '') || 0) || 0;

    // المحرك الصيدلاني لاستنتاج البيانات غير المعرفة
    const meta = deduceClinicalProductMeta(cleanAr, cleanEn, cleanDetail, supplier);

    const explicitPack = parseInt(getVal(packSizeCol).replace(/[^\d]/g, ''), 10);
    const packSize = (!isNaN(explicitPack) && explicitPack > 0) ? explicitPack : meta.packSize;
    const unitPrice = packSize > 0 ? parseFloat((price / packSize).toFixed(2)) : price;

    const vatVal = getVal(vatCol).toLowerCase();
    const applyVat = vatVal.includes('نعم') || vatVal.includes('true') || vatVal === '1';

    const department = getVal(departmentCol) || meta.department;
    const category = getVal(categoryCol) || meta.category;
    const itemType = (department.includes('تجميل') || category.includes('تجميل') || meta.itemType === 'cosmetics') ? 'cosmetics' : 'medication';

    const costCalcVal = getVal(costCalculatedCol).toLowerCase();
    const isCostCalculated = !costCalcVal.includes('لا') && !costCalcVal.includes('false') && costCalcVal !== '0';

    let lastCost = parseFloat(getVal(lastCostCol).replace(/[^\d.-]/g, '') || 0) || 0;
    if (lastCost === 0 && (discount > 0 || extraDiscount > 0) && price > 0) {
      const totalDisc = Math.min(90, discount + extraDiscount);
      lastCost = parseFloat((price * (1 - totalDisc / 100)).toFixed(2));
    }

    const maxDiscount = parseFloat(getVal(maxDiscountCol).replace(/[^\d.-]/g, '') || 0) || 0;
    const stock = parseFloat(getVal(stockCol).replace(/[^\d.-]/g, '') || 0) || 0;
    const avgCost = parseFloat(getVal(avgCostCol).replace(/[^\d.-]/g, '') || 0) || lastCost;

    let profitMargin = parseFloat(getVal(profitMarginCol).replace(/[^\d.-]/g, '') || 0) || 0;
    if (profitMargin === 0 && lastCost > 0 && price > 0) {
      profitMargin = parseFloat((((price - lastCost) / lastCost) * 100).toFixed(1));
    }

    const expiryVal = getVal(expiryCol).toLowerCase();
    const applyExpiryDate = !expiryVal.includes('لا') && !expiryVal.includes('false') && expiryVal !== '0';

    const stickersVal = getVal(printStickersCol).toLowerCase();
    const printStickers = !stickersVal.includes('لا') && !stickersVal.includes('false') && stickersVal !== '0';

    const importedVal = getVal(importedCol).toLowerCase();
    const isImported = importedVal.includes('نعم') || importedVal.includes('true') || importedVal === '1';

    const tableVal = getVal(tableDrugCol).toLowerCase();
    const isTableDrug = tableVal.includes('نعم') || tableVal.includes('true') || tableVal.includes('1') || tableVal.includes('جدول') || meta.isTableDrug;

    const fridgeVal = getVal(refrigeratedCol).toLowerCase();
    const isRefrigerated = fridgeVal.includes('نعم') || fridgeVal.includes('true') || fridgeVal.includes('1') || fridgeVal.includes('ثلاجة') || meta.isRefrigerated;

    const dosageForm = getVal(dosageFormCol) || meta.dosageForm;
    const unitName = getVal(unitNameCol) || meta.unitName;
    const genericName = getVal(genericCol) || cleanAr;
    const manufacturer = getVal(manufacturerCol) || supplier || 'شركة معتمدة';

    parsedItems.push({
      rowNumber: parsedItems.length + 1,
      trade_name_ar: cleanAr,
      trade_name_en: cleanEn,
      detailed_name: cleanDetail,
      public_price: price,
      unit_price: unitPrice,
      supplier_name: supplier,
      discount_percent: discount,
      extra_discount_percent: extraDiscount,
      apply_vat: applyVat,
      department: department,
      category: category,
      is_cost_calculated: isCostCalculated,
      last_cost_price: lastCost,
      pack_size: packSize,
      max_sale_discount: maxDiscount,
      current_stock: stock,
      avg_cost_price: avgCost,
      profit_margin_percent: profitMargin,
      apply_expiry_date: applyExpiryDate,
      print_stickers: printStickers,
      is_imported: isImported,
      gtin_barcode: barcode,
      item_type: itemType,
      generic_name: genericName,
      dosage_form: dosageForm,
      unit_name: unitName,
      manufacturer: manufacturer,
      is_table_drug: isTableDrug,
      is_refrigerated: isRefrigerated,
      isValid: cleanAr.length >= 2 && price > 0,
      validationWarnings: price <= 0 ? ['سعر البيع 0 ج.م'] : []
    });
  }

  return {
    success: true,
    items: parsedItems,
    totalRows: parsedItems.length,
    duplicatesCount,
    warnings
  };
}

/**
 * تصدير سجل مسحوبات المورد إلى ملف إكسل احترافي
 */
export async function exportSupplierWithdrawalsExcel(supplier = {}, withdrawals = [], options = {}) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'منظومة إدارة النواقص والمشتريات';
  wb.created = new Date();

  const ws = wb.addWorksheet(`مسحوبات ${supplier.name || 'المورد'}`, {
    views: [{ rightToLeft: true, showGridLines: true, state: 'frozen', ySplit: 4 }]
  });

  // ترويسة رئيسية
  ws.mergeCells('A1:J1');
  const titleCell = ws.getCell('A1');
  titleCell.value = `📦 كشف وسجل مسحوبات المورد: ${supplier.name || ''} (${supplier.code || 'بدون كود'})`;
  titleCell.font = { name: 'Arial', bold: true, size: 14, color: { argb: THEME.white } };
  titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.headerBg } };
  titleCell.alignment = { horizontal: 'center', vertical: 'middle' };
  ws.getRow(1).height = 36;

  // سطر بيانات المورد
  ws.mergeCells('A2:J2');
  const infoCell = ws.getCell('A2');
  infoCell.value = `نوع الحساب: ${supplier.payment_type === 'credit' ? 'أجل (ائتمان)' : 'نقدي'} | حد الائتمان: ${supplier.credit_limit || 0} ج.م | فترة السداد: ${supplier.credit_term_days || 0} يوم | الرصيد الحالي: ${supplier.current_balance || 0} ج.م | تاريخ الاستخراج: ${new Date().toLocaleDateString('ar-EG')}`;
  infoCell.font = { name: 'Arial', size: 10.5, color: { argb: THEME.white } };
  infoCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.subHeaderBg } };
  infoCell.alignment = { horizontal: 'center', vertical: 'middle' };
  ws.getRow(2).height = 24;

  // عناوين الأعمدة
  const headers = [
    'م',
    'رقم الفاتورة',
    'تاريخ الفاتورة',
    'اسم الدواء / الصنف',
    'حجم العبوة',
    'الكمية',
    'سعر الجمهور',
    'نسبة الخصم %',
    'سعر الشراء الصافي',
    'إجمالي القيمة (ج.م)'
  ];

  const headRow = ws.getRow(4);
  headRow.values = headers;
  headRow.height = 28;
  headRow.eachCell((cell) => {
    cell.font = { name: 'Arial', bold: true, size: 10.5, color: { argb: THEME.white } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: '1E3A8A' } };
    cell.alignment = { horizontal: 'center', vertical: 'middle' };
    cell.border = THIN_BORDER;
  });

  let rowIdx = 5;
  let totalQty = 0;
  let totalVal = 0;

  withdrawals.forEach((item, idx) => {
    const qty = Number(item.quantity || item.qty || 0);
    const pubPrice = Number(item.public_price || item.unit_price || 0);
    const disc = Number(item.discount_percent || item.discount || 0);
    const buyPrice = Number(item.buy_price || (pubPrice * (1 - disc / 100)) || 0);
    const itemTotal = Number(item.total_price || (qty * buyPrice) || 0);

    totalQty += qty;
    totalVal += itemTotal;

    const row = ws.getRow(rowIdx);
    row.values = [
      idx + 1,
      item.invoice_number || item.invoiceNumber || '-',
      item.invoice_date || item.created_at ? new Date(item.invoice_date || item.created_at).toLocaleDateString('ar-EG') : '-',
      item.medication_name || item.name || '-',
      item.pack_size || 1,
      qty,
      pubPrice,
      disc ? `${disc}%` : '0%',
      buyPrice,
      itemTotal
    ];

    const isEven = idx % 2 === 0;
    row.eachCell((cell, cIdx) => {
      cell.font = { name: 'Arial', size: 10, color: { argb: THEME.textDark } };
      cell.border = THIN_BORDER;
      cell.alignment = { vertical: 'middle', horizontal: cIdx === 4 ? 'right' : 'center' };
      if (!isEven) {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.altRowBg } };
      }
    });
    row.height = 24;
    rowIdx++;
  });

  // سطر الإجمالي
  const totRow = ws.getRow(rowIdx);
  totRow.values = ['الإجمالي', '', '', '', '', totalQty, '', '', '', totalVal];
  totRow.height = 30;
  ws.mergeCells(`A${rowIdx}:E${rowIdx}`);
  totRow.eachCell((cell) => {
    cell.font = { name: 'Arial', bold: true, size: 11, color: { argb: THEME.white } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.totalBg } };
    cell.alignment = { horizontal: 'center', vertical: 'middle' };
    cell.border = THIN_BORDER;
  });

  ws.columns = [
    { width: 6 },
    { width: 14 },
    { width: 14 },
    { width: 32 },
    { width: 12 },
    { width: 10 },
    { width: 13 },
    { width: 13 },
    { width: 16 },
    { width: 18 }
  ];

  const buffer = await wb.xlsx.writeBuffer();
  const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const url = window.URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `مسحوبات-${supplier.name || 'مورد'}-${new Date().toISOString().slice(0, 10)}.xlsx`;
  document.body.appendChild(a);
  a.click();
  window.URL.revokeObjectURL(url);
  document.body.removeChild(a);
  return true;
}

/**
 * تصدير مسحوبات الفروع الشهرية إلى ملف إكسل
 */
export async function exportBranchWithdrawalsExcel(monthPeriod = '', branchesData = [], extraWithdrawals = []) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'منظومة إدارة النواقص والمشتريات';
  wb.created = new Date();

  // الورقة 1: ملخص الفروع
  const ws1 = wb.addWorksheet(`مسحوبات الفروع ${monthPeriod}`, {
    views: [{ rightToLeft: true, showGridLines: true, state: 'frozen', ySplit: 3 }]
  });

  ws1.mergeCells('A1:F1');
  const t1 = ws1.getCell('A1');
  t1.value = `📊 تقرير مسحوبات الفروع والصيدليات لشهر: ${monthPeriod || new Date().toISOString().slice(0, 7)}`;
  t1.font = { name: 'Arial', bold: true, size: 14, color: { argb: THEME.white } };
  t1.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.headerBg } };
  t1.alignment = { horizontal: 'center', vertical: 'middle' };
  ws1.getRow(1).height = 36;

  const h1 = ['م', 'الفرع / الصيدلية', 'عدد الأصناف المستلمة', 'إجمالي الكميات المسحوبة', 'إجمالي التكلفة (ج.م)', 'آخر عملية توريد'];
  const hr1 = ws1.getRow(3);
  hr1.values = h1;
  hr1.height = 28;
  hr1.eachCell((c) => {
    c.font = { name: 'Arial', bold: true, size: 10.5, color: { argb: THEME.white } };
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: '0F766E' } };
    c.alignment = { horizontal: 'center', vertical: 'middle' };
    c.border = THIN_BORDER;
  });

  let r1Idx = 4;
  let totalCostSum = 0;
  let totalQtySum = 0;

  branchesData.forEach((b, idx) => {
    const cost = Number(b.total_cost || b.totalAmount || 0);
    const qty = Number(b.total_quantity || b.itemsCount || 0);
    totalCostSum += cost;
    totalQtySum += qty;

    const row = ws1.getRow(r1Idx);
    row.values = [
      idx + 1,
      b.branch_name || b.name || '-',
      b.items_count || b.distinctItems || 0,
      qty,
      cost,
      b.last_withdrawal_date ? new Date(b.last_withdrawal_date).toLocaleDateString('ar-EG') : '-'
    ];

    row.eachCell((cell, cIdx) => {
      cell.font = { name: 'Arial', size: 10, color: { argb: THEME.textDark } };
      cell.border = THIN_BORDER;
      cell.alignment = { vertical: 'middle', horizontal: cIdx === 2 ? 'right' : 'center' };
      if (idx % 2 === 1) {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.altRowBg } };
      }
    });
    row.height = 24;
    r1Idx++;
  });

  // سطر إجمالي الفروع
  const tot1 = ws1.getRow(r1Idx);
  tot1.values = ['الإجمالي العام', '', '', totalQtySum, totalCostSum, ''];
  tot1.height = 30;
  ws1.mergeCells(`A${r1Idx}:C${r1Idx}`);
  tot1.eachCell((cell) => {
    cell.font = { name: 'Arial', bold: true, size: 11, color: { argb: THEME.white } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.totalBg } };
    cell.alignment = { horizontal: 'center', vertical: 'middle' };
    cell.border = THIN_BORDER;
  });

  ws1.columns = [{ width: 6 }, { width: 30 }, { width: 18 }, { width: 20 }, { width: 22 }, { width: 18 }];

  // الورقة 2: المسحوبات الإضافية
  if (extraWithdrawals.length > 0) {
    const ws2 = wb.addWorksheet('المسحوبات الإضافية', {
      views: [{ rightToLeft: true, showGridLines: true, state: 'frozen', ySplit: 2 }]
    });

    ws2.mergeCells('A1:G1');
    const t2 = ws2.getCell('A1');
    t2.value = '📋 كشف المسحوبات الإضافية والتوريدات الميدانية المباشرة';
    t2.font = { name: 'Arial', bold: true, size: 12, color: { argb: THEME.white } };
    t2.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.accentRoyal } };
    t2.alignment = { horizontal: 'center', vertical: 'middle' };
    ws2.getRow(1).height = 30;

    const h2 = ['م', 'الفرع', 'التاريخ', 'اسم الصنف', 'الكمية', 'سعر التكلفة', 'سبب المسحوب'];
    const hr2 = ws2.getRow(2);
    hr2.values = h2;
    hr2.height = 26;
    hr2.eachCell((c) => {
      c.font = { name: 'Arial', bold: true, size: 10, color: { argb: THEME.white } };
      c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: '1E3A8A' } };
      c.alignment = { horizontal: 'center', vertical: 'middle' };
      c.border = THIN_BORDER;
    });

    extraWithdrawals.forEach((ew, idx) => {
      const r = ws2.getRow(idx + 3);
      r.values = [
        idx + 1,
        ew.branch_name || ew.branchId || '-',
        ew.withdrawal_date ? new Date(ew.withdrawal_date).toLocaleDateString('ar-EG') : '-',
        ew.medication_name || ew.name || '-',
        ew.quantity || 0,
        ew.unit_cost || 0,
        ew.notes || ew.reason || '-'
      ];
      r.eachCell((c) => {
        c.font = { name: 'Arial', size: 9.5, color: { argb: THEME.textDark } };
        c.border = THIN_BORDER;
        c.alignment = { vertical: 'middle', horizontal: 'center' };
      });
      r.height = 22;
    });

    ws2.columns = [{ width: 6 }, { width: 22 }, { width: 14 }, { width: 28 }, { width: 10 }, { width: 14 }, { width: 28 }];
  }

  const buffer = await wb.xlsx.writeBuffer();
  const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const url = window.URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `مسحوبات-الفروع-${monthPeriod || new Date().toISOString().slice(0, 7)}.xlsx`;
  document.body.appendChild(a);
  a.click();
  window.URL.revokeObjectURL(url);
  document.body.removeChild(a);
  return true;
}

/**
 * تحليل واستخراج بنود فاتورة مورد من ملف Excel (.xlsx)
 */
export async function parseSupplierInvoiceExcel(file) {
  try {
    const buffer = await file.arrayBuffer();
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer);
    const ws = wb.worksheets[0];
    if (!ws) {
      return { success: false, error: 'الملف فارغ أو لا يحتوي على أوراق عمل' };
    }

    // استكشاف سطر الترويسة
    let headerRowIdx = -1;
    let nameCol = -1;
    let qtyCol = -1;
    let pubPriceCol = -1;
    let discountCol = -1;
    let buyPriceCol = -1;
    let barcodeCol = -1;
    let expiryCol = -1;
    let batchCol = -1;

    for (let r = 1; r <= Math.min(15, ws.rowCount); r++) {
      const row = ws.getRow(r);
      for (let c = 1; c <= row.cellCount; c++) {
        const val = String(row.getCell(c).value || '').trim().toLowerCase();
        if (val.includes('صنف') || val.includes('دواء') || val.includes('item') || val.includes('product') || val.includes('name') || val.includes('بيان')) {
          nameCol = c;
          headerRowIdx = r;
        }
        if (val.includes('كمية') || val.includes('qty') || val.includes('quantity') || val.includes('العدد')) {
          qtyCol = c;
        }
        if (val.includes('جمهور') || val.includes('public') || val.includes('سعر البيع') || val.includes('price')) {
          pubPriceCol = c;
        }
        if (val.includes('خصم') || val.includes('discount') || val.includes('نسبة')) {
          discountCol = c;
        }
        if (val.includes('شراء') || val.includes('صافي') || val.includes('cost') || val.includes('net') || val.includes('توليد')) {
          buyPriceCol = c;
        }
        if (val.includes('باركود') || val.includes('barcode') || val.includes('gtin') || val.includes('كود')) {
          barcodeCol = c;
        }
        if (val.includes('صلاحية') || val.includes('صلاحيه') || val.includes('expiry') || val.includes('exp') || val.includes('انتهاء')) {
          expiryCol = c;
        }
        if (val.includes('تشغيلة') || val.includes('تشغيله') || val.includes('batch') || val.includes('lot') || val.includes('رقم التشغيلة')) {
          batchCol = c;
        }
      }
      if (nameCol !== -1 && qtyCol !== -1) break;
    }

    if (nameCol === -1) {
      // افتراض أعمدة تلقائية
      nameCol = 1;
      qtyCol = 2;
      pubPriceCol = 3;
      discountCol = 4;
      headerRowIdx = 1;
    }

    const items = [];
    for (let r = headerRowIdx + 1; r <= ws.rowCount; r++) {
      const row = ws.getRow(r);
      const name = String(row.getCell(nameCol).value || '').trim();
      if (!name || name === 'الإجمالي' || name === 'Total') continue;

      const rawQty = parseFloat(String(row.getCell(qtyCol).value || '0').replace(/[^\d.-]/g, '')) || 1;
      const rawPub = pubPriceCol !== -1 ? parseFloat(String(row.getCell(pubPriceCol).value || '0').replace(/[^\d.-]/g, '')) || 0 : 0;
      const rawDisc = discountCol !== -1 ? parseFloat(String(row.getCell(discountCol).value || '0').replace(/[^\d.-]/g, '')) || 0 : 0;
      let rawBuy = buyPriceCol !== -1 ? parseFloat(String(row.getCell(buyPriceCol).value || '0').replace(/[^\d.-]/g, '')) || 0 : 0;
      if (!rawBuy && rawPub > 0) {
        rawBuy = rawPub * (1 - (rawDisc / 100));
      }

      let rawExpiry = '';
      if (expiryCol !== -1) {
        const expCell = row.getCell(expiryCol).value;
        if (expCell instanceof Date) {
          const m = String(expCell.getMonth() + 1).padStart(2, '0');
          const y = String(expCell.getFullYear()).slice(-2);
          rawExpiry = `${m}/${y}`;
        } else {
          rawExpiry = String(expCell || '').trim();
        }
      }

      const rawBatch = batchCol !== -1 ? String(row.getCell(batchCol).value || '').trim() : '';

      items.push({
        id: `inv_item_${r}_${Date.now()}`,
        medication_name: name,
        barcode: barcodeCol !== -1 ? String(row.getCell(barcodeCol).value || '').trim() : '',
        pack_size: 1,
        quantity: Math.max(1, rawQty),
        public_price: Math.max(0, rawPub),
        discount_percent: Math.max(0, rawDisc),
        buy_price: Math.max(0, parseFloat(rawBuy.toFixed(2))),
        total_price: parseFloat((rawQty * (rawBuy || rawPub)).toFixed(2)),
        expiry_date: rawExpiry,
        batch_number: rawBatch
      });
    }

    return {
      success: true,
      items,
      count: items.length
    };
  } catch (err) {
    console.error('Error parsing supplier invoice excel:', err);
    return { success: false, error: err.message || 'فشل قراءة ملف الإكسل' };
  }
}

/**
 * تصدير عروض وخصومات منصة i'SUPPLY وشبكة المخازن إلى ملف إكسل احترافي
 * @param {Array} feeds - عروض السوق والموزعين
 * @param {Object} options - خيارات إضافية (عنوان، تصفية المخزن، مخصصة)
 */
export async function exportISupplyMarketFeedsExcel(feeds = [], options = {}) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'منظومة إدارة النواقص والمشتريات - iSupply Gateway';
  wb.lastModifiedBy = 'إدارة المشتريات والتوريدات';
  wb.created = new Date();
  wb.modified = new Date();

  const ws = wb.addWorksheet('عروض iSupply والمخازن', {
    views: [{ rightToLeft: true, state: 'normal' }],
    pageSetup: { paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 }
  });

  const exportDateStr = new Date().toLocaleDateString('ar-EG', {
    year: 'numeric',
    month: 'long',
    day: 'numeric'
  });
  const exportTimeStr = new Date().toLocaleTimeString('ar-EG', {
    hour: '2-digit',
    minute: '2-digit'
  });

  // 1. الترويسة الفاخرة
  ws.mergeCells('A1:L1');
  const titleCell = ws.getCell('A1');
  titleCell.value = options.title || '🌐 كشف عروض وخصومات كبار الموزعين وشبكة المخازن - بوابة i\'SUPPLY المركزية';
  titleCell.font = { name: 'Segoe UI', size: 15, bold: true, color: { argb: THEME.white } };
  titleCell.alignment = { vertical: 'middle', horizontal: 'center' };
  titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.headerBg } };
  ws.getRow(1).height = 36;

  ws.mergeCells('A2:L2');
  const subCell = ws.getCell('A2');
  const warehouseFilterStr = options.selectedWarehouse ? ` | تصفية المخزن: ${options.selectedWarehouse}` : '';
  const scopeStr = options.isSelectedOnly ? ' (أصناف محددة يدوياً من الشاشة)' : ' (كافة عروض السوق المتاحة)';
  subCell.value = `تاريخ الاستخراج: ${exportDateStr} - ${exportTimeStr} | إجمالي الأصناف: ${feeds.length} صنف${scopeStr}${warehouseFilterStr}`;
  subCell.font = { name: 'Segoe UI', size: 10.5, italic: true, color: { argb: 'E0F2FE' } };
  subCell.alignment = { vertical: 'middle', horizontal: 'center' };
  subCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.subHeaderBg } };
  ws.getRow(2).height = 24;

  ws.getRow(3).height = 10;

  // 2. عناوين الأعمدة
  const headers = [
    'م',
    'اسم الصنف الدوائي',
    'الاسم التجاري / العلمي',
    'الباركود',
    'سعر الجمهور (ج.م)',
    'أفضل موزع / شركة 👑',
    'المستودع / المخزن المورد',
    'أعلى خصم %',
    'سعر الشراء الصافي (ج.م)',
    'وفر الصنف للعلبة (ج.م)',
    'البوانص والكوتات',
    'حالة التوفر بالسوق'
  ];

  const headerRow = ws.getRow(4);
  headerRow.values = headers;
  headerRow.height = 28;

  headerRow.eachCell((cell) => {
    cell.font = { name: 'Segoe UI', size: 11, bold: true, color: { argb: THEME.white } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.accentRoyal } };
    cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    cell.border = THIN_BORDER;
  });

  // 3. تعبئة البيانات
  let startRow = 5;
  feeds.forEach((feed, idx) => {
    const r = ws.getRow(startRow + idx);
    const pub = Number(feed.public_price || 0);
    const disc = Number(feed.best_discount_percent || 0);
    const buy = Number(feed.best_buy_price || (pub > 0 ? pub * (1 - disc / 100) : 0));
    const savings = Math.max(0, pub - buy);

    let stockText = 'متوفر بالسوق';
    if (feed.stock_status === 'low_stock') stockText = 'رصيد منخفض ⚠️';
    else if (feed.stock_status === 'out_of_stock') stockText = 'غير متوفر ❌';

    let bonusText = feed.bonus_info || '';
    if (feed.quota_limit) {
      bonusText += (bonusText ? ' | ' : '') + `كوتة: ${feed.quota_limit} علب`;
    }
    if (!bonusText) bonusText = 'متاح بدون قيود';

    r.values = [
      idx + 1,
      feed.medication_name || '-',
      feed.trade_name_ar || feed.trade_name_en || '-',
      feed.barcode || '-',
      pub,
      feed.best_distributor_name || 'غير محدد',
      feed.warehouse_name || 'المستودع الرئيسي',
      disc,
      buy,
      savings,
      bonusText,
      stockText
    ];

    r.height = 22;

    const isAlt = idx % 2 === 1;
    const isTopDiscount = disc >= 24;

    r.eachCell((cell, colNum) => {
      cell.border = THIN_BORDER;
      cell.font = { name: 'Segoe UI', size: 10 };
      cell.alignment = { vertical: 'middle', horizontal: 'center' };

      if (isAlt) {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.altRowBg } };
      }

      if (colNum === 2 || colNum === 3) {
        cell.alignment = { vertical: 'middle', horizontal: 'right' };
        if (colNum === 2) cell.font = { name: 'Segoe UI', size: 10.5, bold: true, color: { argb: THEME.textDark } };
      }

      if (colNum === 5 || colNum === 9 || colNum === 10) {
        cell.numFmt = '#,##0.00';
      }

      if (colNum === 8) {
        cell.numFmt = '0.0"%"';
        if (isTopDiscount) {
          cell.font = { name: 'Segoe UI', size: 10.5, bold: true, color: { argb: THEME.textGreen } };
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.highlightGreen } };
        }
      }

      if (colNum === 9) {
        cell.font = { name: 'Segoe UI', size: 10.5, bold: true, color: { argb: THEME.headerBg } };
      }

      if (colNum === 10 && savings > 0) {
        cell.font = { name: 'Segoe UI', size: 10, bold: true, color: { argb: THEME.textGreen } };
      }
    });
  });

  // 4. صف الإجماليات
  const totalRowIndex = startRow + feeds.length;
  if (feeds.length > 0) {
    const totRow = ws.getRow(totalRowIndex);
    totRow.getCell(1).value = 'الإجمالي والمتوسط العام';
    ws.mergeCells(`A${totalRowIndex}:D${totalRowIndex}`);
    totRow.getCell(5).value = { formula: `AVERAGE(E${startRow}:E${totalRowIndex - 1})` };
    totRow.getCell(5).numFmt = '#,##0.00';
    totRow.getCell(8).value = { formula: `AVERAGE(H${startRow}:H${totalRowIndex - 1})` };
    totRow.getCell(8).numFmt = '0.0"%"';
    totRow.getCell(9).value = { formula: `AVERAGE(I${startRow}:I${totalRowIndex - 1})` };
    totRow.getCell(9).numFmt = '#,##0.00';
    totRow.getCell(10).value = { formula: `SUM(J${startRow}:J${totalRowIndex - 1})` };
    totRow.getCell(10).numFmt = '#,##0.00';

    totRow.height = 26;
    totRow.eachCell((cell) => {
      cell.font = { name: 'Segoe UI', size: 11, bold: true, color: { argb: THEME.white } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.totalBg } };
      cell.alignment = { vertical: 'middle', horizontal: 'center' };
      cell.border = THIN_BORDER;
    });
  }

  // 5. ضبط عروض الأعمدة
  const colWidths = [6, 28, 26, 16, 15, 22, 24, 13, 16, 16, 22, 16];
  colWidths.forEach((w, i) => {
    ws.getColumn(i + 1).width = w;
  });

  // 6. التنزيل بالمتصفح
  const buffer = await wb.xlsx.writeBuffer();
  const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const url = window.URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  const fileNameSuffix = options.isSelectedOnly ? '-محدد' : '';
  a.download = `عروض-سوق-iSupply${fileNameSuffix}-${new Date().toISOString().slice(0, 10)}.xlsx`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.URL.revokeObjectURL(url);
}

/**
 * تصدير كشف أصناف الأدوية غير المتوفرة بالسوق (نواقص معلقة) إلى شيت إكسل احترافي
 * @param {Array} items - قائمة الأصناف غير المتوفرة
 * @param {Object} options - خيارات إضافية (orgName, exportTitle)
 */
export async function exportUnavailableItemsExcel(items = [], options = {}) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'منظومة إدارة النواقص والمشتريات';
  wb.lastModifiedBy = 'إدارة المشتريات والتوريدات';
  wb.created = new Date();
  wb.modified = new Date();

  const exportDateStr = new Date().toLocaleDateString('ar-EG', {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric'
  });
  const exportTimeStr = new Date().toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' });

  const ws = wb.addWorksheet('نواقص السوق المعلقة', {
    views: [{ rightToLeft: true, showGridLines: true, state: 'frozen', ySplit: 6 }]
  });

  const headerColor = '991B1B';     // أحمر قرمزي داكن للنواقص
  const subHeaderColor = '7F1D1D';  // قرمزي أعمق

  // 1. ترويسة التقرير الرئيسية
  ws.mergeCells('A1:I1');
  const titleCell = ws.getCell('A1');
  titleCell.value = '❌ كشف أصناف الأدوية غير المتوفرة بالسوق (عجز سوقي معلق) — إدارة المشتريات والتوريدات';
  titleCell.font = { name: 'Arial', bold: true, size: 14, color: { argb: THEME.white } };
  titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: headerColor } };
  titleCell.alignment = { horizontal: 'center', vertical: 'middle' };
  ws.getRow(1).height = 40;

  // 2. سطر الميتاداتا
  ws.mergeCells('A2:I2');
  const metaCell = ws.getCell('A2');
  metaCell.value = `تاريخ وتوقيت الاستخراج: ${exportDateStr} - ${exportTimeStr}  |  المصدر: منظومة النواقص والمشتريات السحابية`;
  metaCell.font = { name: 'Arial', bold: true, size: 10, color: { argb: THEME.white } };
  metaCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: subHeaderColor } };
  metaCell.alignment = { horizontal: 'center', vertical: 'middle' };
  ws.getRow(2).height = 24;

  // 3. بطاقات إحصائية سريعة
  const totalItemsCount = items.length;
  const totalWantedQty = items.reduce((sum, it) => sum + (Number(it.total_wanted_qty || it.requested_quantity || 1) || 0), 0);
  const totalWaitingCust = items.reduce((sum, it) => sum + (Number(it.customers_waiting_count || it.waiting_customers?.length || 0) || 0), 0);
  const affectedBranchesCount = new Set(items.map(it => it.branch_id || it.branch_name)).size;

  ws.mergeCells('A4:B4');
  const kpi1 = ws.getCell('A4');
  kpi1.value = `إجمالي الأصناف: ${totalItemsCount} صنف`;
  kpi1.font = { name: 'Arial', bold: true, size: 11, color: { argb: '991B1B' } };
  kpi1.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FEE2E2' } };
  kpi1.alignment = { horizontal: 'center', vertical: 'middle' };
  kpi1.border = THIN_BORDER;

  ws.mergeCells('C4:D4');
  const kpi2 = ws.getCell('C4');
  kpi2.value = `إجمالي الكميات المطلوبة: ${totalWantedQty}`;
  kpi2.font = { name: 'Arial', bold: true, size: 11, color: { argb: '1E3A8A' } };
  kpi2.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'EFF6FF' } };
  kpi2.alignment = { horizontal: 'center', vertical: 'middle' };
  kpi2.border = THIN_BORDER;

  ws.mergeCells('E4:F4');
  const kpi3 = ws.getCell('E4');
  kpi3.value = `العملاء المنتظرين: ${totalWaitingCust} عميل`;
  kpi3.font = { name: 'Arial', bold: true, size: 11, color: { argb: '92400E' } };
  kpi3.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FEF3C7' } };
  kpi3.alignment = { horizontal: 'center', vertical: 'middle' };
  kpi3.border = THIN_BORDER;

  ws.mergeCells('G4:I4');
  const kpi4 = ws.getCell('G4');
  kpi4.value = `الفروع المتأثرة بالعجز: ${affectedBranchesCount} فرع`;
  kpi4.font = { name: 'Arial', bold: true, size: 11, color: { argb: '065F46' } };
  kpi4.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'ECFDF5' } };
  kpi4.alignment = { horizontal: 'center', vertical: 'middle' };
  kpi4.border = THIN_BORDER;

  ws.getRow(4).height = 28;

  // 4. ترويسة الجدول
  const headers = [
    'م',
    'باركود الصنف الدولي',
    'اسم الدواء / الصنف الناقص بالسوق',
    'الفرع الطالب / النطاق',
    'نوع الوحدة',
    'إجمالي الكمية المطلوبة',
    'عدد العملاء المنتظرين',
    'أسماء وهواتف العملاء المنتظرين',
    'ملاحظات الصنف وسبب النقص'
  ];

  const headerRow = ws.getRow(6);
  headers.forEach((h, idx) => {
    const cell = headerRow.getCell(idx + 1);
    cell.value = h;
    cell.font = { name: 'Arial', bold: true, size: 11, color: { argb: THEME.white } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: headerColor } };
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    cell.border = THIN_BORDER;
  });
  headerRow.height = 32;

  // 5. تعبئة الصفوف
  let rIdx = 7;
  items.forEach((it, idx) => {
    const row = ws.getRow(rIdx);
    const isAlt = idx % 2 === 1;
    const bg = isAlt ? 'FFF5F5' : THEME.white;

    const customersText = Array.isArray(it.waiting_customers) && it.waiting_customers.length > 0
      ? it.waiting_customers.map(c => `${c.customerName || c.name || ''} (${c.customerPhone || ''})`).join(' | ')
      : '—';

    const unitLabel = it.unit_type === 'strip' ? 'شريط' : 'علبة';

    row.getCell(1).value = idx + 1;
    row.getCell(2).value = it.barcode || '—';
    row.getCell(3).value = it.medication_name || '—';
    row.getCell(4).value = it.branch_name || 'كافة الفروع / الإدارة العامة';
    row.getCell(5).value = unitLabel;
    row.getCell(6).value = Number(it.total_wanted_qty || it.requested_quantity || 1) || 1;
    row.getCell(7).value = Number(it.customers_waiting_count || it.waiting_customers?.length || 0) || 0;
    row.getCell(8).value = customersText;
    row.getCell(9).value = it.notes || (it.source === 'manual' ? 'تسجيل يدوي من المشتريات' : it.source === 'excel_import' ? 'استيراد إكسل' : 'عجز طلبات الفروع');

    row.height = 26;
    for (let c = 1; c <= 9; c++) {
      const cell = row.getCell(c);
      cell.font = { name: 'Arial', size: 10, bold: c === 3 };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: bg } };
      cell.border = THIN_BORDER;
      if (c === 1 || c === 5 || c === 6 || c === 7) {
        cell.alignment = { horizontal: 'center', vertical: 'middle' };
      } else if (c === 2) {
        cell.alignment = { horizontal: 'center', vertical: 'middle' };
      } else {
        cell.alignment = { horizontal: 'right', vertical: 'middle', wrapText: c === 8 || c === 9 };
      }
    }

    rIdx++;
  });

  // 6. صف الإجمالي
  if (items.length > 0) {
    const totRow = ws.getRow(rIdx);
    ws.mergeCells(`A${rIdx}:E${rIdx}`);
    totRow.getCell(1).value = `الإجمالي العام (${items.length} أصناف)`;
    totRow.getCell(6).value = { formula: `SUM(F7:F${rIdx - 1})` };
    totRow.getCell(7).value = { formula: `SUM(G7:G${rIdx - 1})` };
    totRow.getCell(8).value = '';
    totRow.getCell(9).value = '';

    totRow.height = 28;
    for (let c = 1; c <= 9; c++) {
      const cell = totRow.getCell(c);
      cell.font = { name: 'Arial', bold: true, size: 11, color: { argb: THEME.white } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: headerColor } };
      cell.alignment = { horizontal: 'center', vertical: 'middle' };
      cell.border = THIN_BORDER;
    }
  }

  // 7. ضبط عرض الأعمدة
  const colWidths = [6, 18, 36, 26, 12, 16, 16, 36, 28];
  colWidths.forEach((w, i) => {
    ws.getColumn(i + 1).width = w;
  });

  // 8. تحميل الملف
  const buffer = await wb.xlsx.writeBuffer();
  const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const url = window.URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `أصناف_غير_متوفرة_بالسوق_${new Date().toISOString().slice(0, 10)}.xlsx`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.URL.revokeObjectURL(url);
}

/**
 * تحميل نموذج شيت إكسل فارغ لاستيراد أصناف النواقص
 */
export async function downloadUnavailableItemsTemplateExcel() {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'منظومة إدارة النواقص والمشتريات';
  const ws = wb.addWorksheet('قالب استيراد النواقص', {
    views: [{ rightToLeft: true, showGridLines: true }]
  });

  // ترويسة القالب
  ws.mergeCells('A1:F1');
  const tCell = ws.getCell('A1');
  tCell.value = '📋 قالب استيراد أصناف الأدوية غير المتوفرة بالسوق (املأ البيانات وارفع الملف)';
  tCell.font = { name: 'Arial', bold: true, size: 13, color: { argb: 'FFFFFF' } };
  tCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: '0F766E' } };
  tCell.alignment = { horizontal: 'center', vertical: 'middle' };
  ws.getRow(1).height = 36;

  const headers = [
    'اسم الدواء / الصنف * (إلزامي)',
    'الباركود الدولي (اختياري)',
    'نوع الوحدة (علبة أو شريط)',
    'الكمية المطلوبة (افتراضي 1)',
    'اسم الفرع أو الكود (اختياري)',
    'سبب النقص أو ملاحظات المشتريات (اختياري)'
  ];

  const hRow = ws.getRow(2);
  headers.forEach((h, i) => {
    const c = hRow.getCell(i + 1);
    c.value = h;
    c.font = { name: 'Arial', bold: true, size: 10.5, color: { argb: 'FFFFFF' } };
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: '134E4A' } };
    c.alignment = { horizontal: 'center', vertical: 'middle' };
    c.border = THIN_BORDER;
  });
  hRow.height = 30;

  // صفوف تجريبية توضيحية
  const sampleRows = [
    ['Panadol Extra 500mg Tab', '622100000001', 'علبة', 10, 'كافة الفروع', 'شحيح لدى الموزعين'],
    ['Augmentin 1gm 14 Tab', '622100000002', 'علبة', 5, 'فرع المعادي', 'نقص إنتاج بالشركة'],
    ['Cataflam 50mg 20 Tab', '622100000003', 'شريط', 15, 'الفرع الرئيسي', 'متوقع توريده الأسبوع القادم']
  ];

  sampleRows.forEach((r, idx) => {
    const row = ws.getRow(3 + idx);
    r.forEach((val, cIdx) => {
      const cell = row.getCell(cIdx + 1);
      cell.value = val;
      cell.font = { name: 'Arial', size: 10 };
      cell.alignment = { horizontal: cIdx === 0 || cIdx === 5 ? 'right' : 'center', vertical: 'middle' };
      cell.border = THIN_BORDER;
    });
    row.height = 24;
  });

  ws.getColumn(1).width = 34;
  ws.getColumn(2).width = 20;
  ws.getColumn(3).width = 16;
  ws.getColumn(4).width = 16;
  ws.getColumn(5).width = 24;
  ws.getColumn(6).width = 34;

  const buffer = await wb.xlsx.writeBuffer();
  const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const url = window.URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `قالب_استيراد_نواقص_السوق.xlsx`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.URL.revokeObjectURL(url);
}

/**
 * تحليل ملف إكسل لاستيراد أصناف النواقص
 * @param {File} file - ملف الإكسل
 * @returns {Promise<{success: boolean, items: Array, error?: string}>}
 */
export async function parseUnavailableItemsExcel(file) {
  try {
    const buffer = await file.arrayBuffer();
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer);
    const ws = wb.worksheets[0];
    if (!ws) {
      return { success: false, error: 'الملف فارغ أو لا يحتوي على أوراق عمل' };
    }

    let nameCol = -1;
    let barcodeCol = -1;
    let unitCol = -1;
    let qtyCol = -1;
    let branchCol = -1;
    let notesCol = -1;
    let headerRowIdx = 1;

    // البحث عن سطر العناوين
    for (let r = 1; r <= Math.min(10, ws.rowCount); r++) {
      const row = ws.getRow(r);
      for (let c = 1; c <= row.cellCount; c++) {
        const val = String(row.getCell(c).value || '').trim().toLowerCase();
        if (val.includes('صنف') || val.includes('دواء') || val.includes('medication') || val.includes('item') || val.includes('name') || val.includes('product')) {
          nameCol = c;
          headerRowIdx = r;
        }
        if (val.includes('باركود') || val.includes('barcode') || val.includes('gtin') || val.includes('كود')) {
          barcodeCol = c;
        }
        if (val.includes('وحدة') || val.includes('unit') || val.includes('نوع الوحدة')) {
          unitCol = c;
        }
        if (val.includes('كمية') || val.includes('qty') || val.includes('quantity') || val.includes('العدد') || val.includes('المطلوب')) {
          qtyCol = c;
        }
        if (val.includes('فرع') || val.includes('branch') || val.includes('صيدلية')) {
          branchCol = c;
        }
        if (val.includes('ملاحظ') || val.includes('note') || val.includes('سبب') || val.includes('reason')) {
          notesCol = c;
        }
      }
      if (nameCol !== -1) break;
    }

    if (nameCol === -1) {
      nameCol = 1;
      barcodeCol = 2;
      unitCol = 3;
      qtyCol = 4;
      branchCol = 5;
      notesCol = 6;
    }

    const items = [];
    for (let r = headerRowIdx + 1; r <= ws.rowCount; r++) {
      const row = ws.getRow(r);
      const nameVal = String(row.getCell(nameCol).value || '').trim();
      if (!nameVal || nameVal.startsWith('الإجمالي') || nameVal.startsWith('المجموع') || nameVal === 'م') {
        continue;
      }

      const barcodeVal = barcodeCol !== -1 ? String(row.getCell(barcodeCol).value || '').trim() : '';
      const unitValRaw = unitCol !== -1 ? String(row.getCell(unitCol).value || '').trim() : '';
      const unitType = unitValRaw.includes('شريط') || unitValRaw.toLowerCase().includes('strip') ? 'strip' : 'pack';
      const qtyVal = qtyCol !== -1 ? parseInt(row.getCell(qtyCol).value, 10) : 1;
      const branchVal = branchCol !== -1 ? String(row.getCell(branchCol).value || '').trim() : '';
      const notesVal = notesCol !== -1 ? String(row.getCell(notesCol).value || '').trim() : '';

      items.push({
        medicationName: nameVal,
        barcode: barcodeVal || null,
        unitType,
        requestedQuantity: Math.max(1, isNaN(qtyVal) ? 1 : qtyVal),
        branchName: branchVal || null,
        notes: notesVal || null
      });
    }

    if (items.length === 0) {
      return { success: false, error: 'لم يتم العثور على أي أصناف صالحة في الملف، تأكد من وجود عمود اسم الدواء' };
    }

    return { success: true, items };
  } catch (err) {
    console.error('Parse unavailable items error:', err);
    return { success: false, error: `حدث خطأ أثناء قراءة ملف الإكسل: ${err.message}` };
  }
}

