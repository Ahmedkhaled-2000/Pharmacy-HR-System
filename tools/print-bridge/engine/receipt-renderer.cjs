/**
 * receipt-renderer.cjs
 * مولد قوالب الإيصالات الحرارية باللغة العربية (80mm و 58mm)
 * متطابق مع قوالب PharmaSystem للويب وتطبيق الموبايل
 */

function escapeHtml(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatMoney(val) {
  const n = Number(val);
  return Number.isFinite(n) ? n.toFixed(2) : '0.00';
}

function formatDateTime(raw) {
  try {
    const dt = raw ? new Date(raw) : new Date();
    if (Number.isNaN(dt.getTime())) return String(raw || '');
    return dt.toLocaleString('ar-EG', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true
    });
  } catch {
    return new Date().toLocaleString('ar-EG');
  }
}

function computeOrderTotals(order = {}) {
  const rawItems = Array.isArray(order.items) ? order.items : [];
  const activeItems = rawItems.filter((it) => it && !it.isPrunedFromBill && !it.is_pruned_from_bill);

  let hasEstimated = false;
  let totalMin = 0;
  let totalMax = 0;

  for (const it of activeItems) {
    const qty = Number(it.quantity || 1) || 1;
    const isEst = Boolean(it.isPriceEstimated || it.is_price_estimated || (it.minPrice != null && it.maxPrice != null));
    if (isEst) {
      hasEstimated = true;
      const pMin = Number(it.priceMin ?? it.minPrice ?? it.price ?? 0) || 0;
      const pMax = Number(it.priceMax ?? it.maxPrice ?? it.price ?? pMin) || pMin;
      totalMin += pMin * qty;
      totalMax += pMax * qty;
    } else {
      const p = Number(it.price ?? it.unitPrice ?? 0) || 0;
      totalMin += p * qty;
      totalMax += p * qty;
    }
  }

  const orderTotal = Number(order.totalAmount ?? order.total_amount ?? 0) || 0;
  if (!hasEstimated && orderTotal > 0) {
    totalMin = orderTotal;
    totalMax = orderTotal;
  }

  const disc = Number(order.discountAmount ?? order.discount_amount ?? 0) || 0;
  const isPercent = (order.discountType || order.discount_type) === 'percentage';
  const discMin = isPercent ? (totalMin * disc) / 100 : disc;
  const discMax = isPercent ? (totalMax * disc) / 100 : disc;

  const netMin = Math.max(0, totalMin - discMin);
  const netMax = Math.max(0, totalMax - discMax);
  const paid = Number(order.depositAmount ?? order.deposit_amount ?? 0) || 0;
  const remMin = Math.max(0, netMin - paid);
  const remMax = Math.max(0, netMax - paid);

  return {
    activeItems,
    hasEstimated,
    totalMin,
    totalMax,
    disc,
    isPercent,
    discMin,
    discMax,
    netMin,
    netMax,
    paid,
    remMin,
    remMax
  };
}

function renderOrderHalfHtml(payload, copyTitle) {
  const order = payload.order || payload;
  const pharmacyName = escapeHtml(payload.pharmacyName || order.pharmacyName || 'مجموعة صيدليات مداواة');
  const branchName = escapeHtml(payload.branchName || order.branchName || '');
  const branchPhone = escapeHtml(payload.branchPhone || order.branchPhone || '');
  const branchAddress = escapeHtml(payload.branchAddress || order.branchAddress || '');
  const orderNumber = escapeHtml(order.orderNumber || order.order_number || '---');
  const orderDateStr = escapeHtml(formatDateTime(order.createdAt || order.created_at));
  const customerName = escapeHtml(order.customerName || order.customer_name || '');
  const customerPhone = escapeHtml(order.customerPhone || order.customer_phone || '');
  const customerAddress = escapeHtml(order.customerAddress || order.customer_address || '');
  const deliveryOption = order.deliveryOption || order.delivery_option || '';
  const deliveryZone = escapeHtml(order.deliveryZone || order.delivery_zone || '');
  const receiverName = escapeHtml(order.orderReceiverName || order.order_receiver_name || '');
  const receiverCode = escapeHtml(order.orderReceiverCode || order.order_receiver_code || '');
  const notes = escapeHtml(order.notes || '');

  let deliveryText = 'استلام من الفرع';
  if (deliveryOption === 'delivery' || customerAddress) {
    deliveryText = deliveryZone ? `دليفري للعنوان (${deliveryZone})` : 'دليفري للعنوان';
  } else if (deliveryZone) {
    deliveryText = `استلام من فرع: ${deliveryZone}`;
  }

  const t = computeOrderTotals(order);

  const itemsHtml = t.activeItems.map((it, idx) => {
    const name = escapeHtml(it.medicationName || it.medication_name || it.name || 'صنف دوائي');
    const qty = Number(it.quantity || 1) || 1;
    const unitRaw = String(it.unitType || it.unit_type || 'box').toLowerCase();
    const unit = unitRaw === 'strip' ? 'شريط' : (unitRaw === 'ampoule' ? 'أمبول' : 'علبة');
    const isEst = Boolean(it.isPriceEstimated || it.is_price_estimated || (it.minPrice != null && it.maxPrice != null));
    let priceStr = '';
    let rowTotalStr = '';
    if (isEst) {
      const pMin = Number(it.priceMin ?? it.minPrice ?? it.price ?? 0) || 0;
      const pMax = Number(it.priceMax ?? it.maxPrice ?? it.price ?? pMin) || pMin;
      priceStr = `${pMin.toFixed(0)}-${pMax.toFixed(0)}`;
      rowTotalStr = `${(pMin * qty).toFixed(0)}-${(pMax * qty).toFixed(0)}`;
    } else {
      const p = Number(it.price ?? it.unitPrice ?? 0) || 0;
      priceStr = p > 0 ? p.toFixed(2) : '---';
      rowTotalStr = p > 0 ? (p * qty).toFixed(2) : 'يحدد';
    }

    return `
      <tr>
        <td class="col-name">${idx + 1}. ${name}</td>
        <td class="col-unit">${escapeHtml(unit)}</td>
        <td class="col-qty">${qty}</td>
        <td class="col-price">${escapeHtml(priceStr)}</td>
        <td class="col-total">${escapeHtml(rowTotalStr)}</td>
      </tr>
    `;
  }).join('');

  const totalLabel = t.hasEstimated
    ? `من ${t.totalMin.toFixed(1)} إلى ${t.totalMax.toFixed(1)} ج.م`
    : `${formatMoney(t.totalMin)} ج.م`;

  const netLabel = t.hasEstimated
    ? `من ${t.netMin.toFixed(1)} إلى ${t.netMax.toFixed(1)} ج.م`
    : `${formatMoney(t.netMin)} ج.م`;

  const remLabel = t.hasEstimated
    ? `من ${t.remMin.toFixed(1)} إلى ${t.remMax.toFixed(1)} ج.م`
    : `${formatMoney(t.remMin)} ج.م`;

  return `
    <div class="receipt-half">
      <div class="header">
        <div class="org-name">${pharmacyName}</div>
        ${branchName ? `<div class="branch-name">فرع: ${branchName}</div>` : ''}
        ${branchAddress ? `<div class="branch-meta">${branchAddress}</div>` : ''}
        ${branchPhone ? `<div class="branch-meta" dir="ltr">${branchPhone}</div>` : ''}
        <div class="copy-badge">${escapeHtml(copyTitle)}</div>
      </div>

      <div class="meta-grid">
        <div><span>رقم الطلب:</span> <strong>#${orderNumber}</strong></div>
        <div><span>التاريخ:</span> <strong>${orderDateStr}</strong></div>
        ${customerName ? `<div><span>العميل:</span> <strong>${customerName}</strong></div>` : ''}
        ${customerPhone ? `<div><span>الهاتف:</span> <strong dir="ltr">${customerPhone}</strong></div>` : ''}
        <div><span>التسليم:</span> <strong>${escapeHtml(deliveryText)}</strong></div>
        ${customerAddress ? `<div><span>العنوان:</span> <strong>${customerAddress}</strong></div>` : ''}
        ${receiverName ? `<div><span>الصيدلي:</span> <strong>${receiverName}${receiverCode ? ` (${receiverCode})` : ''}</strong></div>` : ''}
      </div>

      <table class="items-table">
        <thead>
          <tr>
            <th class="col-name">الصنف</th>
            <th class="col-unit">الوحدة</th>
            <th class="col-qty">ع</th>
            <th class="col-price">السعر</th>
            <th class="col-total">الإجمالي</th>
          </tr>
        </thead>
        <tbody>
          ${itemsHtml || '<tr><td colspan="5" style="text-align:center;">لا توجد أصناف</td></tr>'}
        </tbody>
      </table>

      <div class="totals-box">
        <div class="tot-row"><span>إجمالي الطلب:</span><strong>${escapeHtml(totalLabel)}</strong></div>
        ${t.disc > 0 ? `<div class="tot-row"><span>الخصم (${t.isPercent ? `${t.disc}%` : 'قيمة'}):</span><strong>-${formatMoney(t.discMin)} ج.م</strong></div>` : ''}
        ${t.disc > 0 ? `<div class="tot-row"><span>الصافي:</span><strong>${escapeHtml(netLabel)}</strong></div>` : ''}
        <div class="tot-row"><span>العربون المدفوع:</span><strong>${formatMoney(t.paid)} ج.م</strong></div>
        <div class="tot-row grand"><span>المتبقي عند الاستلام:</span><strong>${escapeHtml(remLabel)}</strong></div>
      </div>

      ${notes ? `<div class="notes-box">ملاحظات: ${notes}</div>` : ''}

      <div class="footer-note">
        يُرجى الاحتفاظ بهذا الإيصال عند الاستلام — شكراً لثقتكم بنا
      </div>
    </div>
  `;
}

function renderInquiryHtml(payload) {
  const pharmacyName = escapeHtml(payload.pharmacyName || 'مجموعة صيدليات مداواة');
  const branchName = escapeHtml(payload.branchName || '');
  const pharmacistName = escapeHtml(payload.pharmacistName || '');
  const customerName = escapeHtml(payload.customerName || '');
  const customerPhone = escapeHtml(payload.customerPhone || '');
  const medicationName = escapeHtml(payload.medicationName || '');
  const depositAmount = formatMoney(payload.depositAmount || 0);
  const dateStr = escapeHtml(formatDateTime(payload.createdAt));

  const buildHalf = (copyTitle) => `
    <div class="receipt-half">
      <div class="header">
        <div class="org-name">${pharmacyName}</div>
        ${branchName ? `<div class="branch-name">فرع: ${branchName}</div>` : ''}
        <div class="copy-badge">إيصال حجز وعربون صنف · ${escapeHtml(copyTitle)}</div>
      </div>
      <div class="meta-grid">
        <div><span>التاريخ:</span> <strong>${dateStr}</strong></div>
        ${pharmacistName ? `<div><span>الصيدلي:</span> <strong>${pharmacistName}</strong></div>` : ''}
        ${customerName ? `<div><span>العميل:</span> <strong>${customerName}</strong></div>` : ''}
        ${customerPhone ? `<div><span>الهاتف:</span> <strong dir="ltr">${customerPhone}</strong></div>` : ''}
      </div>
      <div class="inquiry-item-box">
        <div class="inquiry-label">الصنف المطلوب:</div>
        <div class="inquiry-med">${medicationName}</div>
      </div>
      <div class="totals-box">
        <div class="tot-row grand"><span>مبلغ العربون المسلم:</span><strong>${depositAmount} ج.م</strong></div>
      </div>
      <div class="footer-note">يُرجى الاحتفاظ بهذا الإيصال لتأكيد الاستلام أو التسوية</div>
    </div>
  `;

  return buildHalf('نسخة العميل') + '<div class="cut-divider"><span>خط قص الإيصال</span></div>' + buildHalf('نسخة الصيدلية');
}

function renderTestHtml(payload = {}) {
  const bridgeName = escapeHtml(payload.deviceName || 'جهاز الكاشير');
  const branchName = escapeHtml(payload.branchName || 'الفرع الرئيسي');
  const printerName = escapeHtml(payload.printerName || 'الطابعة الافتراضية');
  const printMode = payload.printMode === 'raw_escpos' ? 'Raw ESC/POS Raster' : 'Windows Silent Print';
  const paperWidth = escapeHtml(payload.paperWidth || '80mm');
  const nowStr = escapeHtml(formatDateTime(new Date()));

  return `
    <div class="receipt-half">
      <div class="header">
        <div class="org-name">Pharma Print Bridge Pro</div>
        <div class="branch-name">اختبار طباعة طابعة الكاشير</div>
        <div class="copy-badge">اختبار نجاح الربط واللغة العربية</div>
      </div>
      <div class="meta-grid">
        <div><span>الفرع:</span> <strong>${branchName}</strong></div>
        <div><span>جهاز الكمبيوتر:</span> <strong>${bridgeName}</strong></div>
        <div><span>الطابعة:</span> <strong>${printerName}</strong></div>
        <div><span>وضع الطباعة:</span> <strong>${escapeHtml(printMode)}</strong></div>
        <div><span>مقاس الورق:</span> <strong>${paperWidth}</strong></div>
        <div><span>الوقت:</span> <strong>${nowStr}</strong></div>
      </div>
      <div class="totals-box">
        <div class="tot-row grand"><span>الحالة:</span><strong>جاهز لاستقبال طلبات الأندرويد ✅</strong></div>
      </div>
      <div class="footer-note">PharmaSystem · جسر الكاشير المحلي + السحابي</div>
    </div>
  `;
}

/**
 * بناء مستند HTML كامل جاهز للطباعة الحرارية
 */
function buildThermalReceiptHtml({ jobType = 'order_receipt', payload = {}, paperWidth = '80mm', dualCopy = true }) {
  const is58 = String(paperWidth) === '58mm';
  const pageWidthMm = is58 ? '58mm' : '80mm';
  const bodyWidthMm = is58 ? '54mm' : '74mm';
  const baseFontPx = is58 ? '10.5px' : '12px';

  let bodyHtml = '';
  if (jobType === 'test_print') {
    bodyHtml = renderTestHtml(payload);
  } else if (jobType === 'inquiry_receipt') {
    bodyHtml = renderInquiryHtml(payload);
  } else {
    const useDual = payload.dualCopy !== undefined ? Boolean(payload.dualCopy) : Boolean(dualCopy);
    if (useDual) {
      bodyHtml =
        renderOrderHalfHtml(payload, 'نسخة العميل') +
        '<div class="cut-divider"><span>✂ خط قص الإيصال</span></div>' +
        renderOrderHalfHtml(payload, 'نسخة الصيدلية / الإدارة');
    } else {
      bodyHtml = renderOrderHalfHtml(payload, 'إيصال طلب عميل');
    }
  }

  return `<!DOCTYPE html>
<html dir="rtl" lang="ar">
<head>
  <meta charset="utf-8" />
  <title>إيصال كاشير حراري</title>
  <style>
    @page {
      margin: 0;
      size: ${pageWidthMm} auto;
    }
    * {
      box-sizing: border-box;
      margin: 0;
      padding: 0;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    html, body {
      width: ${bodyWidthMm};
      margin: 0 auto;
      padding: 4px 2px 12px 2px;
      background: #ffffff;
      color: #000000;
      font-family: 'Cairo', 'Segoe UI', Tahoma, Arial, sans-serif;
      font-size: ${baseFontPx};
      line-height: 1.38;
      direction: rtl;
    }
    .receipt-half {
      padding: 4px 2px;
    }
    .header {
      text-align: center;
      border-bottom: 1.5px dashed #000;
      padding-bottom: 6px;
      margin-bottom: 6px;
    }
    .org-name {
      font-size: ${is58 ? '13px' : '15px'};
      font-weight: 900;
      color: #000;
    }
    .branch-name {
      font-size: ${is58 ? '11px' : '12.5px'};
      font-weight: 800;
      margin-top: 2px;
    }
    .branch-meta {
      font-size: ${is58 ? '9.5px' : '10.5px'};
      font-weight: 600;
      margin-top: 1px;
    }
    .copy-badge {
      display: inline-block;
      margin-top: 5px;
      padding: 2px 8px;
      border: 1.5px solid #000;
      border-radius: 4px;
      font-size: ${is58 ? '10px' : '11px'};
      font-weight: 800;
    }
    .meta-grid {
      font-size: ${is58 ? '10px' : '11px'};
      border-bottom: 1px dashed #000;
      padding-bottom: 5px;
      margin-bottom: 5px;
    }
    .meta-grid div {
      display: flex;
      justify-content: space-between;
      gap: 6px;
      margin-bottom: 2px;
    }
    .items-table {
      width: 100%;
      border-collapse: collapse;
      margin-bottom: 6px;
      font-size: ${is58 ? '9.5px' : '10.8px'};
    }
    .items-table th {
      border-top: 1.5px solid #000;
      border-bottom: 1.5px solid #000;
      padding: 3px 2px;
      font-weight: 900;
      text-align: center;
      background: #f1f5f9;
    }
    .items-table th.col-name,
    .items-table td.col-name {
      text-align: right;
      font-weight: 700;
    }
    .items-table td {
      border-bottom: 1px dotted #475569;
      padding: 4px 2px;
      text-align: center;
      vertical-align: top;
      word-break: break-word;
    }
    .col-qty { width: 10%; font-weight: 800; }
    .col-unit { width: 14%; }
    .col-price { width: 18%; }
    .col-total { width: 20%; font-weight: 800; }
    .totals-box {
      border-top: 1.5px dashed #000;
      border-bottom: 1.5px dashed #000;
      padding: 5px 2px;
      margin-bottom: 5px;
    }
    .tot-row {
      display: flex;
      justify-content: space-between;
      font-size: ${is58 ? '10.5px' : '11.5px'};
      margin-bottom: 2px;
    }
    .tot-row.grand {
      font-size: ${is58 ? '11.5px' : '13px'};
      font-weight: 900;
      border-top: 1px solid #000;
      padding-top: 3px;
      margin-top: 3px;
    }
    .notes-box {
      font-size: ${is58 ? '9.5px' : '10.5px'};
      border: 1px dashed #000;
      padding: 4px;
      margin-bottom: 5px;
      font-weight: 600;
    }
    .inquiry-item-box {
      border: 1.5px solid #000;
      padding: 6px;
      margin: 6px 0;
      text-align: center;
    }
    .inquiry-label {
      font-size: 10px;
      font-weight: 700;
    }
    .inquiry-med {
      font-size: 13px;
      font-weight: 900;
      margin-top: 2px;
    }
    .footer-note {
      text-align: center;
      font-size: ${is58 ? '9px' : '10px'};
      font-weight: 700;
      margin-top: 4px;
    }
    .cut-divider {
      margin: 10px 0;
      border-top: 1.5px dashed #000;
      text-align: center;
      position: relative;
      height: 12px;
    }
    .cut-divider span {
      position: relative;
      top: -9px;
      background: #fff;
      padding: 0 6px;
      font-size: 10px;
      font-weight: 800;
    }
  </style>
</head>
<body>
  ${bodyHtml}
</body>
</html>`;
}

module.exports = {
  buildThermalReceiptHtml,
  computeOrderTotals,
  escapeHtml
};
