/**
 * 🏛️ Comprehensive Executive Daily Summary Engine (الملخص التنفيذي الشامل المطور)
 * ══════════════════════════════════════════════════════════════════════════════
 * - تجميع مؤشرات الفروع الشاملة (حضور، انصراف، غياب، تأخيرات بالأسماء، مبيعات، نواقص، وأجهزة)
 * - رصد وتجميع الطلبات المعلقة التي لم يتم الرد عليها من قبل الإدارة العليا
 * - رصد وتجميع الجزاءات التأديبية وجزاءات التأخير المنفذة اليوم
 * - إنشاء مخطط بصمة الفرع وساعات التغطية والتداخل (Branch Punch Timeline Matrix & Hourly Overlap)
 * - توليد نص رسالة الواتساب اليومية المنسقة الشاملة
 * - توليد كود HTML فخم للتقرير التنفيذي A4 مع دعم تام للخط العربي المتصل (Cairo & Noto Sans Arabic)
 * - توليد الموجز الذكي التنفيذي (AI Executive Briefing)
 * ══════════════════════════════════════════════════════════════════════════════
 */


const ARABIC_DAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
const ARABIC_MONTHS = [
  'يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو',
  'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'
];

export function formatArabicDate(dateStr) {
  if (!dateStr) return '';
  const d = new Date(dateStr);
  if (isNaN(d.getTime())) return dateStr;
  const dayName = ARABIC_DAYS[d.getDay()] || '';
  const day = d.getDate();
  const monthName = ARABIC_MONTHS[d.getMonth()] || '';
  const year = d.getFullYear();
  return `${dayName}، ${day} ${monthName} ${year}`;
}

export function cleanBranchKey(val) {
  if (val === null || val === undefined) return '';
  return String(val)
    .trim()
    .toLowerCase()
    .replace(/^branch_/, '')
    .replace(/^br-?/i, '')
    .replace(/[-_\s]+/g, '');
}

export function isBranchMatch(branchIdentifier, currentBranch) {
  if (!branchIdentifier || !currentBranch) return false;
  if (typeof branchIdentifier === 'object') {
    const bId = branchIdentifier.id || branchIdentifier.branchId || branchIdentifier.code || branchIdentifier.branchCode;
    const bName = branchIdentifier.name || branchIdentifier.branchName;
    return isBranchMatch(bId, currentBranch) || isBranchMatch(bName, currentBranch);
  }

  const raw = String(branchIdentifier).trim();
  const cId = String(currentBranch.id || '').trim();
  const cCode = String(currentBranch.code || currentBranch.branchCode || '').trim();
  const cName = String(currentBranch.name || currentBranch.branchName || '').trim();

  if (cId && raw.toLowerCase() === cId.toLowerCase()) return true;
  if (cCode && raw.toLowerCase() === cCode.toLowerCase()) return true;
  if (cName && raw.toLowerCase() === cName.toLowerCase()) return true;

  const cleanRaw = cleanBranchKey(raw);
  const cleanId = cleanBranchKey(cId);
  const cleanCode = cleanBranchKey(cCode);
  const cleanName = cleanBranchKey(cName);

  if (cleanRaw && (cleanRaw === cleanId || cleanRaw === cleanCode || cleanRaw === cleanName)) {
    return true;
  }
  return false;
}

export function timeToMinutes(timeStr) {
  if (!timeStr) return null;
  const str = String(timeStr).trim();
  if (!str || str === '—' || str === '-' || str === 'null' || str === 'undefined') return null;

  let cleanTime = str;
  if (str.includes('T')) {
    cleanTime = str.split('T')[1].slice(0, 5);
  } else if (str.includes(' ')) {
    cleanTime = str.split(' ')[1].slice(0, 5);
  } else {
    cleanTime = str.slice(0, 5);
  }

  const [hours, minutes] = cleanTime.split(':').map(Number);
  if (isNaN(hours) || isNaN(minutes)) return null;
  return hours * 60 + minutes;
}

export function minutesToTime(totalMinutes) {
  if (totalMinutes === null || totalMinutes === undefined || isNaN(totalMinutes)) return '--:--';
  const normalized = Math.max(0, Math.floor(totalMinutes));
  const hours = Math.floor(normalized / 60) % 24;
  const minutes = normalized % 60;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}

export function getBranchOperatingHours(branch) {
  if (!branch) {
    return {
      is24h: true,
      label: '24 ساعة متواصلة',
      openingTime: '00:00',
      closingTime: '23:59',
      openMinutes: 0,
      closeMinutes: 1440,
      expectedOperatingHours: 24,
      isHourInOperatingWindow: () => true
    };
  }

  const openingTime = (branch.openingTime || branch.openTime || '').trim();
  const closingTime = (branch.closingTime || branch.closeTime || '').trim();
  const isExplicit24h = Boolean(
    branch.is24Hours === true ||
    branch.is24h === true ||
    branch.is_24h === true ||
    branch.operatingType === '24h' ||
    branch.operatingType === '24_hours'
  );

  if (isExplicit24h || (!openingTime && !closingTime) || (openingTime === '00:00' && (closingTime === '23:59' || closingTime === '00:00'))) {
    return {
      is24h: true,
      label: '24 ساعة متواصلة',
      openingTime: openingTime || '00:00',
      closingTime: closingTime || '23:59',
      openMinutes: 0,
      closeMinutes: 1440,
      expectedOperatingHours: 24,
      isHourInOperatingWindow: () => true
    };
  }

  const openMinutes = timeToMinutes(openingTime) ?? 480;
  const closeMinutes = timeToMinutes(closingTime) ?? 120;

  let totalOperatingMinutes = 0;
  const crossesMidnight = closeMinutes <= openMinutes;

  if (crossesMidnight) {
    totalOperatingMinutes = (1440 - openMinutes) + closeMinutes;
  } else {
    totalOperatingMinutes = closeMinutes - openMinutes;
  }

  const expectedHours = Math.round((totalOperatingMinutes / 60) * 10) / 10;

  return {
    is24h: false,
    label: `${openingTime} - ${closingTime} (${expectedHours} ساعة)`,
    openingTime,
    closingTime,
    openMinutes,
    closeMinutes,
    crossesMidnight,
    expectedOperatingHours: expectedHours,
    isHourInOperatingWindow: (hour) => {
      const hMin = hour * 60;
      if (crossesMidnight) {
        return hMin >= openMinutes || hMin < closeMinutes;
      }
      return hMin >= openMinutes && hMin < closeMinutes;
    }
  };
}


/**
 * 📦 توليد كائن ملخص النواقص والمشتريات الافتراضي الفارغ
 */
export function getEmptyOutstockSummary() {
  return {
    hasData: false,
    orders: {
      totalOrders: 0,
      totalAmount: 0,
      totalDeposits: 0,
      totalRemaining: 0,
      deliveredOrders: 0,
      totalCollectedOnDelivery: 0
    },
    procurement: {
      totalItemsHandled: 0,
      fulfilledItems: 0,
      unavailableItems: 0,
      pendingItems: 0,
      fulfillmentRate: 100
    },
    unavailableItemsList: [],
    deficiencies: {
      logged: 0,
      restocked: 0
    },
    suppliers: {
      invoicesCount: 0,
      totalInvoicesAmount: 0,
      totalDiscountsAmount: 0,
      receiptsCount: 0,
      totalQuantityReceived: 0,
      paymentsCount: 0,
      totalPaymentsAmount: 0
    },
    withdrawals: {
      withdrawalsCount: 0,
      totalWithdrawalsAmount: 0
    },
    complaintsList: [],
    branchOutstockMap: {}
  };
}

/**
 * 🏛️ استعلام وسحب كافة مؤشرات وحركات نظام النواقص (OutStock) لتاريخ التقرير من PostgreSQL
 */
export async function fetchOutstockDailySummaryData(db, targetDate) {
  if (!db || typeof db.query !== 'function' || !targetDate) {
    return getEmptyOutstockSummary();
  }

  const dateStr = String(targetDate).slice(0, 10);

  try {
    const [
      ordersRes,
      deliveredRes,
      itemsSlaRes,
      unavailableItemsRes,
      deficienciesRes,
      invoicesRes,
      receiptsRes,
      paymentsRes,
      withdrawalsRes,
      complaintsRes,
      branchOrdersRes
    ] = await Promise.all([
      // 1. طلبات العملاء المنشأة لتاريخ اليوم
      db.query(`
        SELECT
          COUNT(id) as total_orders,
          COALESCE(SUM(total_amount), 0) as total_amount,
          COALESCE(SUM(paid_amount), 0) as total_deposits,
          COALESCE(SUM(remaining_amount), 0) as total_remaining
        FROM public.outstock_orders
        WHERE (created_at AT TIME ZONE 'Africa/Cairo')::date = $1::date
           OR created_at::date = $1::date
      `, [dateStr]).catch(() => ({ rows: [{ total_orders: 0, total_amount: 0, total_deposits: 0, total_remaining: 0 }] })),

      // 2. الطلبات المسلمة والتحصيل الميداني بالفرع
      db.query(`
        SELECT
          COUNT(id) as delivered_orders,
          COALESCE(SUM(net_collected_now), 0) as total_collected_on_delivery
        FROM public.outstock_branch_sales
        WHERE (created_at AT TIME ZONE 'Africa/Cairo')::date = $1::date
           OR created_at::date = $1::date
      `, [dateStr]).catch(() => ({ rows: [{ delivered_orders: 0, total_collected_on_delivery: 0 }] })),

      // 3. أداء وكفاءة المشتريات (Procurement SLA) لتاريخ التقرير
      db.query(`
        SELECT
          COUNT(id) as total_items_handled,
          COUNT(id) FILTER (WHERE item_status = 'available_by_procurement' OR item_status = 'delivered') as fulfilled_items,
          COUNT(id) FILTER (WHERE item_status = 'unavailable_in_market') as unavailable_items,
          COUNT(id) FILTER (WHERE item_status = 'pending') as pending_items
        FROM public.outstock_order_items
        WHERE (updated_at AT TIME ZONE 'Africa/Cairo')::date = $1::date
           OR (created_at AT TIME ZONE 'Africa/Cairo')::date = $1::date
      `, [dateStr]).catch(() => ({ rows: [{ total_items_handled: 0, fulfilled_items: 0, unavailable_items: 0, pending_items: 0 }] })),

      // 4. حصر الأصناف التي تعذر توفيرها في السوق اليوم بالكامل
      db.query(`
        SELECT
          i.id,
          i.medication_name,
          i.quantity,
          i.procurement_notes,
          o.order_number,
          o.branch_id,
          COALESCE(b.name, o.branch_id) as branch_name,
          COALESCE(c.full_name, 'عميل الصيدلية') as customer_name
        FROM public.outstock_order_items i
        JOIN public.outstock_orders o ON i.order_id = o.id
        LEFT JOIN public.outstock_branches b ON o.branch_id = b.id
        LEFT JOIN public.outstock_customers c ON o.customer_id = c.id
        WHERE i.item_status = 'unavailable_in_market'
          AND ((i.updated_at AT TIME ZONE 'Africa/Cairo')::date = $1::date
            OR (i.created_at AT TIME ZONE 'Africa/Cairo')::date = $1::date)
        ORDER BY i.created_at DESC
        LIMIT 60
      `, [dateStr]).catch(() => ({ rows: [] })),

      // 5. النواقص المسجلة والمحلولة لتاريخ اليوم
      db.query(`
        SELECT
          COUNT(id) as logged_deficiencies,
          COUNT(id) FILTER (WHERE (restocked_at AT TIME ZONE 'Africa/Cairo')::date = $1::date) as restocked_deficiencies
        FROM public.outstock_deficiencies
        WHERE (created_at AT TIME ZONE 'Africa/Cairo')::date = $1::date
           OR (restocked_at AT TIME ZONE 'Africa/Cairo')::date = $1::date
      `, [dateStr]).catch(() => ({ rows: [{ logged_deficiencies: 0, restocked_deficiencies: 0 }] })),

      // 6. فواتير الموردين المستلمة اليوم
      db.query(`
        SELECT
          COUNT(inv.id) as invoices_count,
          COALESCE(SUM(inv.net_total_amount), 0) as total_invoices_amount,
          COALESCE(SUM(inv.discount_amount), 0) as total_discounts_amount
        FROM public.outstock_supplier_invoices inv
        WHERE inv.invoice_date = $1::date
           OR (inv.created_at AT TIME ZONE 'Africa/Cairo')::date = $1::date
      `, [dateStr]).catch(() => ({ rows: [{ invoices_count: 0, total_invoices_amount: 0, total_discounts_amount: 0 }] })),

      // 7. استلامات طلبيات الموردين بالصيدليات اليوم
      db.query(`
        SELECT
          COUNT(rec.id) as receipts_count,
          COALESCE(SUM(rec.items_count), 0) as total_items_received,
          COALESCE(SUM(rec.total_quantity), 0) as total_quantity_received
        FROM public.outstock_order_receipts rec
        WHERE rec.receipt_date = $1::date
           OR (rec.created_at AT TIME ZONE 'Africa/Cairo')::date = $1::date
      `, [dateStr]).catch(() => ({ rows: [{ receipts_count: 0, total_items_received: 0, total_quantity_received: 0 }] })),

      // 8. سدادات الموردين اليومية
      db.query(`
        SELECT
          COUNT(id) as payments_count,
          COALESCE(SUM(payment_amount), 0) as total_payments_amount
        FROM public.outstock_supplier_payments
        WHERE payment_date = $1::date
           OR (created_at AT TIME ZONE 'Africa/Cairo')::date = $1::date
      `, [dateStr]).catch(() => ({ rows: [{ payments_count: 0, total_payments_amount: 0 }] })),

      // 9. مسحوبات الفروع اليومية
      db.query(`
        SELECT
          COUNT(id) as withdrawals_count,
          COALESCE(SUM(amount), 0) as total_withdrawals_amount
        FROM public.outstock_branch_withdrawals
        WHERE withdrawal_date = $1::date
           OR (created_at AT TIME ZONE 'Africa/Cairo')::date = $1::date
      `, [dateStr]).catch(() => ({ rows: [{ withdrawals_count: 0, total_withdrawals_amount: 0 }] })),

      // 10. شكاوى الفروع المسجلة لتاريخ اليوم
      db.query(`
        SELECT
          c.id,
          c.order_id,
          c.order_number,
          c.branch_id,
          c.branch_name,
          c.complaint_type,
          c.pharmacist_name,
          c.notes,
          c.status,
          c.procurement_reply,
          c.created_at
        FROM public.outstock_order_complaints c
        WHERE (c.created_at AT TIME ZONE 'Africa/Cairo')::date = $1::date
           OR c.created_at::date = $1::date
        ORDER BY c.created_at DESC
        LIMIT 40
      `, [dateStr]).catch(() => ({ rows: [] })),

      // 11. توزيع حركات الـ OutStock حسب كل فرع
      db.query(`
        SELECT
          o.branch_id,
          COUNT(o.id) as branch_orders_count,
          COALESCE(SUM(o.total_amount), 0) as branch_orders_amount,
          COALESCE(SUM(o.paid_amount), 0) as branch_deposits_collected
        FROM public.outstock_orders o
        WHERE (o.created_at AT TIME ZONE 'Africa/Cairo')::date = $1::date
           OR o.created_at::date = $1::date
        GROUP BY o.branch_id
      `, [dateStr]).catch(() => ({ rows: [] }))
    ]);

    const ord = ordersRes.rows[0] || {};
    const deliv = deliveredRes.rows[0] || {};
    const sla = itemsSlaRes.rows[0] || {};
    const defic = deficienciesRes.rows[0] || {};
    const inv = invoicesRes.rows[0] || {};
    const rec = receiptsRes.rows[0] || {};
    const pay = paymentsRes.rows[0] || {};
    const wth = withdrawalsRes.rows[0] || {};

    const totalHandled = parseInt(sla.total_items_handled, 10) || 0;
    const fulfilled = parseInt(sla.fulfilled_items, 10) || 0;
    const unavailable = parseInt(sla.unavailable_items, 10) || 0;
    const pending = parseInt(sla.pending_items, 10) || 0;
    const fulfillmentRate = totalHandled > 0 ? Math.round((fulfilled / totalHandled) * 100) : (unavailable > 0 ? 0 : 100);

    const branchOutstockMap = {};
    (branchOrdersRes.rows || []).forEach(row => {
      const bKey = cleanBranchKey(row.branch_id);
      if (bKey) {
        branchOutstockMap[bKey] = {
          ordersCount: parseInt(row.branch_orders_count, 10) || 0,
          ordersAmount: parseFloat(row.branch_orders_amount) || 0,
          depositsCollected: parseFloat(row.branch_deposits_collected) || 0
        };
      }
    });

    return {
      hasData: true,
      orders: {
        totalOrders: parseInt(ord.total_orders, 10) || 0,
        totalAmount: parseFloat(ord.total_amount) || 0,
        totalDeposits: parseFloat(ord.total_deposits) || 0,
        totalRemaining: parseFloat(ord.total_remaining) || 0,
        deliveredOrders: parseInt(deliv.delivered_orders, 10) || 0,
        totalCollectedOnDelivery: parseFloat(deliv.total_collected_on_delivery) || 0
      },
      procurement: {
        totalItemsHandled: totalHandled,
        fulfilledItems: fulfilled,
        unavailableItems: unavailable,
        pendingItems: pending,
        fulfillmentRate
      },
      unavailableItemsList: unavailableItemsRes.rows || [],
      deficiencies: {
        logged: parseInt(defic.logged_deficiencies, 10) || 0,
        restocked: parseInt(defic.restocked_deficiencies, 10) || 0
      },
      suppliers: {
        invoicesCount: parseInt(inv.invoices_count, 10) || 0,
        totalInvoicesAmount: parseFloat(inv.total_invoices_amount) || 0,
        totalDiscountsAmount: parseFloat(inv.total_discounts_amount) || 0,
        receiptsCount: parseInt(rec.receipts_count, 10) || 0,
        totalQuantityReceived: parseInt(rec.total_quantity_received, 10) || 0,
        paymentsCount: parseInt(pay.payments_count, 10) || 0,
        totalPaymentsAmount: parseFloat(pay.total_payments_amount) || 0
      },
      withdrawals: {
        withdrawalsCount: parseInt(wth.withdrawals_count, 10) || 0,
        totalWithdrawalsAmount: parseFloat(wth.total_withdrawals_amount) || 0
      },
      complaintsList: (complaintsRes.rows || []).map(c => ({
        id: c.id,
        orderNumber: c.order_number,
        branchName: c.branch_name || c.branch_id,
        complaintType: c.complaint_type,
        pharmacistName: c.pharmacist_name,
        notes: c.notes,
        status: c.status,
        procurementReply: c.procurement_reply,
        createdAt: c.created_at
      })),
      branchOutstockMap
    };
  } catch (err) {
    console.error('❌ [OutStock Daily Summary Extractor Error]:', err.message);
    return getEmptyOutstockSummary();
  }
}

/**
 * محرك تجميع وحساب بيانات الملخص الشامل لليوم
 */
export function compileDailySummaryData(state = {}, targetDate = '', options = {}) {
  const dateStr = targetDate || new Date().toISOString().slice(0, 10);
  const formattedDate = formatArabicDate(dateStr);
  const orgName = state?.orgSettings?.name || state?.orgSettings?.orgName || 'مجموعة الصيدليات';
  const outstock = options.outstockData || getEmptyOutstockSummary();

  const branches = (state?.branches || []).filter((b) => b && b.id);
  const employees = (state?.employees || []).filter((e) => e && (e.id || e.code));
  const shifts = state?.shifts || [];
  const rosters = state?.rosters || [];
  const activeShiftsRaw = state?.activeShifts || {};
  const branchSales = state?.branchSales || [];
  const branchSalesTargets = state?.branchSalesTargets || {};
  const secondments = state?.secondments || [];
  const requests = state?.requests || [];
  const leaveRequests = state?.leaveRequests || [];
  const adjustments = state?.adjustments || [];
  const lateIncidents = state?.lateIncidents || [];
  const biometricDevices = state?.biometricDevices || state?.devices || [];
  const deficiencies = state?.deficiencies || [];

  const monthStr = dateStr.slice(0, 7);
  const dayNum = parseInt(dateStr.slice(8, 10), 10);
  const monthTargets = (branchSalesTargets && typeof branchSalesTargets === 'object') ? (branchSalesTargets[monthStr] || {}) : {};

  // تصفية الورديات المكتملة لتاريخ التقرير
  const dayShifts = shifts.filter((s) => {
    if (!s || s.status === 'cancelled' || s.isCancelled) return false;
    const sDate = String(s.date || s.timestamp || '').slice(0, 10);
    return sDate === dateStr;
  });

  // ── 1. تجميع وفلترة الطلبات المعلقة التي لم يتم الرد عليها من قبل الإدارة ───────────
  const allRawRequests = [...requests, ...leaveRequests];
  const pendingRequestsList = [];
  const seenReqIds = new Set();

  for (const req of allRawRequests) {
    if (!req || !req.id || seenReqIds.has(req.id)) continue;
    seenReqIds.add(req.id);

    if (req.isCancelled || req.isDeleted) continue;

    // حالة الانتظار أو عدم البت من الإدارة
    const isPending =
      req.status === 'pending' ||
      req.status === 'معلق' ||
      req.status === 'under_review' ||
      (!req.adminApproved && req.status !== 'approved' && req.status !== 'rejected');

    if (!isPending) continue;

    const emp = employees.find((e) => String(e.id) === String(req.employeeId) || (req.employeeCode && String(e.code) === String(req.employeeCode))) || null;
    const empName = req.employeeName || emp?.name || emp?.displayName || 'موظف';
    const empCode = req.employeeCode || emp?.code || '';
    const bId = req.branchId || emp?.branchId || '';
    const branchObj = branches.find((b) => isBranchMatch(bId, b)) || null;
    const branchName = branchObj?.name || req.branchName || 'غير محدد';

    let typeLabel = 'طلب إداري';
    const rawType = String(req.type || req.leaveType || '').toLowerCase();
    if (rawType.includes('leave') || req.leaveType) {
      const lt = req.leaveType === 'sick' ? 'مرضية' : (req.leaveType === 'casual' ? 'عارضة' : 'اعتيادية');
      typeLabel = `طلب إجازة (${lt})`;
    } else if (rawType.includes('perm') || req.permType) {
      const pt = req.permType === 'late' ? 'تأخير' : (req.permType === 'early' ? 'انصراف مبكر' : 'إذن شخصي');
      typeLabel = `إذن (${pt})`;
    } else if (rawType.includes('loan') || rawType.includes('advance')) {
      typeLabel = 'طلب سلفة / قرض';
    } else if (rawType.includes('objection') || rawType.includes('dispute')) {
      typeLabel = 'اعتراض على بصمة/جزاء';
    } else if (rawType.includes('resignation')) {
      typeLabel = 'طلب استقالة';
    } else if (rawType.includes('swap')) {
      typeLabel = 'تبديل وردية';
    }

    let detailStr = '';
    if (req.durationText) {
      detailStr = req.durationText;
    } else if (req.hours) {
      detailStr = `${req.hours} ساعة`;
    } else if (req.daysCount || req.days) {
      detailStr = `${req.daysCount || req.days} يوم`;
    } else if (req.amount) {
      detailStr = `${Number(req.amount).toLocaleString('ar-EG')} ج.م`;
    }

    const reason = req.reason || req.details || req.notes || 'بدون تفاصيل إضافية';
    const createdAtStr = req.createdAt ? new Date(req.createdAt).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' }) : '';

    pendingRequestsList.push({
      id: req.id,
      employeeId: req.employeeId,
      employeeName: empName,
      employeeCode: empCode,
      branchId: bId,
      branchName,
      type: req.type || 'request',
      typeLabel,
      detailStr,
      reason,
      date: req.date || req.startDate || dateStr,
      createdAtStr,
      raw: req
    });
  }

  // ── 2. تجميع الجزاءات التأديبية وجزاءات التأخير المنفذة اليوم ───────────────────────
  const penaltiesList = [];

  // أ. جزاءات التأخير على الورديات
  for (const s of dayShifts) {
    const lateMin = Number(s.lateMinutes || s.latenessMinutes || 0);
    const dedHours = Number(s.latePenaltyHours || s.deductionHours || 0);
    const dedDays = Number(s.latePenaltyDays || s.deductionDays || 0);
    const penaltyAmt = Number(s.penaltyAmount || 0);

    if (lateMin > 0 && (dedHours > 0 || dedDays > 0 || penaltyAmt > 0)) {
      const emp = employees.find((e) => String(e.id) === String(s.employeeId) || (s.employeeCode && String(e.code) === String(s.employeeCode))) || null;
      const branchObj = branches.find((b) => isBranchMatch(s.branchId || s.actualBranchId, b)) || null;
      let penaltyDesc = '';
      if (dedDays > 0) penaltyDesc = `خصم ${dedDays} يوم`;
      else if (dedHours > 0) penaltyDesc = `خصم ${dedHours} ساعة`;
      if (penaltyAmt > 0) penaltyDesc += (penaltyDesc ? ' + ' : '') + `${penaltyAmt} ج.م`;

      penaltiesList.push({
        id: `late_pen_${s.id}`,
        category: 'lateness',
        categoryLabel: 'جزاء تأخير لائحي',
        employeeName: s.employeeName || emp?.name || 'موظف',
        employeeCode: s.employeeCode || emp?.code || '',
        branchName: branchObj?.name || s.branchName || 'الفرع',
        reason: `تأخير ${lateMin} دقيقة عن الوردية`,
        penaltyDesc: penaltyDesc || 'خصم لائحي',
        amount: penaltyAmt
      });
    }
  }

  // ب. حالات lateIncidents المسجلة لتاريخ اليوم
  for (const inc of lateIncidents) {
    if (!inc || inc.date !== dateStr) continue;
    if (inc.waived || inc.isCancelled || inc.status === 'cancelled') continue;
    const dedMins = Number(inc.deductionMinutes || 0);
    const dedHours = Number(inc.deductionHours || 0);
    const amt = Number(inc.penaltyAmount || 0);

    if (dedMins > 0 || dedHours > 0 || amt > 0) {
      if (!penaltiesList.some((p) => p.employeeCode === inc.employeeCode && p.category === 'lateness')) {
        penaltiesList.push({
          id: inc.id,
          category: 'lateness',
          categoryLabel: 'جزاء تأخير لائحي',
          employeeName: inc.employeeName || 'موظف',
          employeeCode: inc.employeeCode || '',
          branchName: inc.branchName || 'الفرع',
          reason: `تأخير ${inc.lateMinutes} دقيقة (${inc.tierName || 'لائحي'})`,
          penaltyDesc: inc.actionLabel || (dedHours > 0 ? `خصم ${dedHours} ساعة` : `${amt} ج.م`),
          amount: amt
        });
      }
    }
  }

  // ج. الخصومات التأديبية في adjustments
  for (const adj of adjustments) {
    if (!adj) continue;
    const adjDate = String(adj.date || adj.createdAt || '').slice(0, 10);
    if (adjDate !== dateStr) continue;

    const isDeduction = adj.type === 'deduction' || adj.type === 'penalty' || adj.category === 'disciplinary' || adj.isPenalty;
    if (!isDeduction) continue;

    const emp = employees.find((e) => String(e.id) === String(adj.employeeId) || (adj.employeeCode && String(e.code) === String(adj.employeeCode))) || null;
    const branchObj = branches.find((b) => isBranchMatch(adj.branchId || emp?.branchId, b)) || null;

    penaltiesList.push({
      id: adj.id,
      category: 'disciplinary',
      categoryLabel: 'جزاء / خصم تأديبي',
      employeeName: adj.employeeName || emp?.name || 'موظف',
      employeeCode: adj.employeeCode || emp?.code || '',
      branchName: branchObj?.name || 'الفرع',
      reason: adj.reason || adj.details || 'خصم إداري',
      penaltyDesc: `خصم ${Number(adj.amount || 0).toLocaleString('ar-EG')} ج.م`,
      amount: Number(adj.amount || 0)
    });
  }

  // ── 3. تحليل فروع المجموعة وحساب مؤشرات كل فرع والمخطط الزمني ────────────────────
  let totalSalesAll = 0;
  let totalCashAll = 0;
  let totalVisaAll = 0;
  let totalWalletAll = 0;
  let totalInstapayAll = 0;
  let totalDeliveryAll = 0;
  let totalCreditAll = 0;
  let totalReceiptsCountAll = 0;

  let totalScheduledAll = 0;
  let totalPresentAll = 0;
  let totalAbsentAll = 0;
  let totalLateCountAll = 0;
  let totalLateMinutesAll = 0;
  let totalSimultaneousOvertimeHoursAll = 0;
  let totalSimultaneousOvertimeCostAll = 0;

  const branchReports = branches.map((branch) => {
    const bId = String(branch.id);
    const bCode = branch.code || branch.branchCode || '';
    const bName = branch.name || branch.branchName || `فرع ${bId}`;
    const opHours = getBranchOperatingHours(branch);

    const branchEmps = employees.filter((emp) => {
      if (!emp || !emp.id) return false;

      const hasActiveInBranch = isBranchMatch(emp.branchId || emp.branchCode || emp.branchName || emp.branch, branch) ||
        (Array.isArray(emp.branchesDetails) && emp.branchesDetails.some((bd) => {
          if (!bd || bd.status === 'cycle_terminated' || bd.isTerminatedInCycle || bd.status === 'terminated' || bd.isResigned) return false;
          return isBranchMatch(bd.branchId || bd.id || bd.code || bd.branchName || bd.name, branch);
        }));

      const isTerminatedFromBranch =
        (Array.isArray(emp.archivedBranchesDetails) && emp.archivedBranchesDetails.some((ab) => isBranchMatch(ab.branchId, branch))) ||
        (Array.isArray(emp.branchesDetails) && emp.branchesDetails.some((bd) => isBranchMatch(bd.branchId, branch) && (bd.status === 'cycle_terminated' || bd.isTerminatedInCycle || bd.status === 'terminated' || bd.isResigned)));

      if (!hasActiveInBranch && isTerminatedFromBranch) {
        const hasShiftInThisBranch = dayShifts.some((s) => {
          const isEmp = String(s.employeeId) === String(emp.id) || (emp.code && String(s.employeeCode) === String(emp.code));
          return isEmp && isBranchMatch(s.branchId || s.actualBranchId || s.branchCode || s.branchName, branch);
        });
        return hasShiftInThisBranch;
      }

      if (emp.is_active === false || emp.status === 'تم الاستقالة' || emp.status === 'resigned') {
        const hasShiftToday = dayShifts.some((s) => {
          const isEmp = String(s.employeeId) === String(emp.id) || (emp.code && String(s.employeeCode) === String(emp.code));
          return isEmp && isBranchMatch(s.branchId || s.actualBranchId || s.branchCode || s.branchName, branch);
        });
        return hasShiftToday;
      }

      if (hasActiveInBranch) return true;

      // الانتداب النشط
      const isSec = Array.isArray(secondments) && secondments.some((sec) => {
        if (!sec || sec.status === 'RECALLED' || sec.status === 'CANCELLED' || sec.isDeleted) return false;
        const isEmp = String(sec.employeeId) === String(emp.id) || (emp.code && String(sec.employeeCode) === String(emp.code));
        if (!isEmp) return false;
        if (sec.startDate && dateStr < String(sec.startDate).slice(0, 10)) return false;
        if (sec.endDate && dateStr > String(sec.endDate).slice(0, 10)) return false;
        return isBranchMatch(sec.targetBranchId, branch);
      });
      if (isSec) return true;

      // الروستر المعتمد
      const hasRoster = Array.isArray(rosters) && rosters.some((r) => {
        if (!r || r.isDeleted) return false;
        const isEmp = String(r.employeeId) === String(emp.id) || (emp.code && String(r.employeeCode) === String(emp.code));
        if (!isEmp) return false;
        if (!isBranchMatch(r.branchId || r.branchCode || r.branchName, branch)) return false;
        if (r.month && String(r.month).slice(0, 7) !== monthStr) return false;
        if (r.shifts && typeof r.shifts === 'object') {
          const dayVal = r.shifts[dayNum] || r.shifts[String(dayNum)];
          if (dayVal && dayVal !== 'off' && !dayVal.isOff) return true;
        }
        return false;
      });
      if (hasRoster) return true;

      // البصمات المسجلة اليوم
      const hasShiftInBranch = dayShifts.some((s) => {
        const isEmp = String(s.employeeId) === String(emp.id) || (emp.code && String(s.employeeCode) === String(emp.code));
        return isEmp && isBranchMatch(s.branchId || s.actualBranchId || s.branchCode || s.branchName, branch);
      });
      return hasShiftInBranch;
    });

    const branchDayShifts = dayShifts.filter((s) => isBranchMatch(s.branchId || s.actualBranchId || s.branchCode || s.branchName, branch));

    const branchActiveShifts = [];
    if (activeShiftsRaw && typeof activeShiftsRaw === 'object') {
      const activeEntries = Array.isArray(activeShiftsRaw) ? activeShiftsRaw : Object.values(activeShiftsRaw);
      for (const act of activeEntries) {
        if (act && isBranchMatch(act.branchId || act.actualBranchId || act.branchCode || act.branchName, branch)) {
          branchActiveShifts.push(act);
        }
      }
    }

    const presentEmpMap = new Map();
    const lateStaffList = [];
    const earlyExitStaffList = [];
    const timelineRows = [];

    const empShiftMap = new Map();
    for (const s of branchDayShifts) {
      const key = String(s.employeeId || s.empId || s.employeeCode || '');
      empShiftMap.set(key, s);
    }
    for (const act of branchActiveShifts) {
      const key = String(act.employeeId || act.empId || act.employeeCode || '');
      if (!empShiftMap.has(key)) empShiftMap.set(key, act);
    }

    // بناء سطر المخطط الزمني لكل موظف بالفرع
    for (const emp of branchEmps) {
      const empId = String(emp.id);
      const empCode = String(emp.code || '');
      const s = empShiftMap.get(empId) || (empCode ? empShiftMap.get(empCode) : null);

      if (s) {
        presentEmpMap.set(empId, { empId, empName: emp.name, empCode, shift: s });

        const timeIn = s.timeIn || s.checkIn || s.startTime || (s.punches && s.punches[0]?.time) || '--:--';
        const hasOut = Boolean(s.timeOut || s.checkOut || s.endTime);
        const timeOut = hasOut ? (s.timeOut || s.checkOut || s.endTime) : (s.isActive || !s.timeOut ? 'قيد العمل الآن 🟢' : '--:--');

        const inMin = timeToMinutes(timeIn);
        const outMin = timeToMinutes(timeOut);
        let workedMins = 0;
        if (inMin !== null) {
          if (outMin !== null) {
            workedMins = outMin >= inMin ? (outMin - inMin) : (1440 - inMin + outMin);
          } else {
            workedMins = Math.max(60, Number(s.totalWorkedMinutes || s.workedMinutes || 480));
          }
        }
        const totalHoursFormatted = `${Math.floor(workedMins / 60)}:${String(workedMins % 60).padStart(2, '0')}`;

        const hourlyPresence = [];
        for (let h = 0; h < 24; h++) {
          const sampleMin = h * 60 + 30;
          let isPresent = false;
          if (inMin !== null) {
            if (outMin !== null) {
              if (outMin >= inMin) {
                isPresent = sampleMin >= inMin && sampleMin <= outMin;
              } else {
                isPresent = sampleMin >= inMin || sampleMin <= outMin;
              }
            } else {
              isPresent = sampleMin >= inMin && sampleMin <= (inMin + workedMins);
            }
          }
          hourlyPresence.push(isPresent);
        }

        const lateMin = Number(s.lateMinutes || s.latenessMinutes || 0);
        if (lateMin > 0) {
          lateStaffList.push({
            id: empId,
            code: empCode,
            name: emp.name || s.employeeName || 'موظف',
            minutes: lateMin,
            timeIn
          });
        }

        const earlyMin = Number(s.earlyExitMinutes || s.earlyDepartureMinutes || 0);
        if (earlyMin > 0) {
          earlyExitStaffList.push({
            id: empId,
            code: empCode,
            name: emp.name || s.employeeName || 'موظف',
            minutes: earlyMin,
            timeOut
          });
        }

        timelineRows.push({
          id: empId,
          code: empCode,
          name: emp.name || emp.displayName || 'موظف',
          jobTitle: emp.jobTitle || emp.role || 'موظف',
          status: hasOut ? 'حاضر (اكتملت)' : 'قيد العمل الآن 🟢',
          timeIn,
          timeOut,
          totalHours: totalHoursFormatted,
          workedMinutes: workedMins,
          lateMinutes: lateMin,
          hourlyPresence,
          punchesCount: Array.isArray(s.punches) ? s.punches.length : (hasOut ? 2 : 1)
        });
      } else {
        timelineRows.push({
          id: empId,
          code: empCode,
          name: emp.name || emp.displayName || 'موظف',
          jobTitle: emp.jobTitle || emp.role || 'موظف',
          status: 'إجازة / لم يحضر ❌',
          timeIn: '—',
          timeOut: '—',
          totalHours: '0:00',
          workedMinutes: 0,
          lateMinutes: 0,
          hourlyPresence: new Array(24).fill(false),
          punchesCount: 0
        });
      }
    }

    const presentCount = presentEmpMap.size;
    const scheduledCount = branchEmps.length;
    const absentStaffList = branchEmps
      .filter((emp) => !presentEmpMap.has(String(emp.id)) && (!emp.code || !presentEmpMap.has(String(emp.code))))
      .map((emp) => ({
        id: String(emp.id),
        code: String(emp.code || ''),
        name: emp.name || emp.displayName || 'موظف',
        jobTitle: emp.jobTitle || emp.role || 'موظف'
      }));

    const absentCount = absentStaffList.length;
    const attendanceRate = scheduledCount > 0 ? Math.min(100, Math.round((presentCount / scheduledCount) * 100)) : 100;

    // حساب كثافة وتداخل الموظفين لكل ساعة من الـ 24 ساعة (Staff Overlap)
    const hourlyCoverage = [];
    let peakStaffCount = 0;
    let peakHours = [];
    let gapHours = [];

    for (let h = 0; h < 24; h++) {
      const presentCountAtHour = timelineRows.filter((r) => r.hourlyPresence[h]).length;
      const isInOperatingWindow = opHours.isHourInOperatingWindow(h);

      if (presentCountAtHour > peakStaffCount) {
        peakStaffCount = presentCountAtHour;
        peakHours = [`${String(h).padStart(2, '0')}:00`];
      } else if (presentCountAtHour === peakStaffCount && peakStaffCount > 0) {
        peakHours.push(`${String(h).padStart(2, '0')}:00`);
      }

      if (isInOperatingWindow && presentCountAtHour === 0) {
        gapHours.push(`${String(h).padStart(2, '0')}:00`);
      }

      let coverageStatus = 'optimal';
      if (presentCountAtHour === 0) {
        coverageStatus = isInOperatingWindow ? 'gap_empty' : 'closed';
      } else if (presentCountAtHour === 1) {
        coverageStatus = 'solo';
      } else if (presentCountAtHour >= 4) {
        coverageStatus = 'peak';
      }

      hourlyCoverage.push({
        hour: h,
        hourLabel: `${String(h).padStart(2, '0')}:00`,
        count: presentCountAtHour,
        isInOperatingWindow,
        status: coverageStatus
      });
    }

    // مبيعات الفرع
    const branchSalesList = branchSales.filter((s) => s && s.date === dateStr && isBranchMatch(s.branchId || s.branchCode || s.branchName, branch));
    let bTotalSales = 0;
    let bCash = 0;
    let bVisa = 0;
    let bWallet = 0;
    let bInstapay = 0;
    let bDelivery = 0;
    let bCredit = 0;
    let bReceiptsCount = 0;

    for (const s of branchSalesList) {
      const c = parseFloat(s.cashSales) || 0;
      const v = parseFloat(s.visaSales) || 0;
      const w = parseFloat(s.walletSales ?? s.electronicWalletSales) || 0;
      const ip = parseFloat(s.instapaySales) || 0;
      const d = parseFloat(s.deliverySales) || 0;
      const cr = parseFloat(s.creditSales) || 0;
      const rc = parseInt(s.receiptsCount, 10) || 0;
      const tot = parseFloat(s.totalSales) || (c + v + w + ip + d + cr);

      bTotalSales += tot;
      bCash += c;
      bVisa += v;
      bWallet += w;
      bInstapay += ip;
      bDelivery += d;
      bCredit += cr;
      bReceiptsCount += rc;
    }

    const bMonthTarget = parseFloat(monthTargets[bId] || monthTargets[bCode] || 0) || 0;
    const bDailyTarget = bMonthTarget > 0 ? Math.round(bMonthTarget / 30) : 0;
    const bAchievementRate = bDailyTarget > 0 ? Math.min(200, Math.round((bTotalSales / bDailyTarget) * 100)) : (bTotalSales > 0 ? 100 : 0);

    const branchDevices = (biometricDevices || []).filter((d) => isBranchMatch(d.branchId || d.branchCode || d.branchName, branch));
    const isDeviceOnline = branchDevices.length === 0 || branchDevices.some((d) => d.status === 'ONLINE' || d.is_online === true || d.online === true);

    let simOtHours = 0;
    let simOtCost = 0;
    if (branchDayShifts.length >= 2) {
      for (const s of branchDayShifts) {
        const otH = parseFloat(s.overtimeHours) || 0;
        if (otH > 0) {
          simOtHours += otH;
          simOtCost += Math.round(otH * 35);
        }
      }
    }

    let trafficLight = 'green';
    let statusLabel = 'ممتاز ومستقر';
    const issues = [];

    if (!isDeviceOnline && branchDevices.length > 0) {
      trafficLight = 'red';
      issues.push('جهاز البصمة منقطع');
    }
    if (gapHours.length > 0) {
      trafficLight = 'red';
      issues.push(`عجز تغطية في ${gapHours.length} ساعة`);
    }
    if (absentCount > 1 || (scheduledCount > 0 && attendanceRate < 70)) {
      trafficLight = 'red';
      issues.push(`غياب ${absentCount} موظفين`);
    } else if (absentCount === 1) {
      if (trafficLight !== 'red') trafficLight = 'yellow';
      issues.push('غياب موظف واحد');
    }
    if (lateStaffList.length >= 2) {
      if (trafficLight !== 'red') trafficLight = 'yellow';
      issues.push(`تأخر ${lateStaffList.length} موظفين`);
    }
    if (bDailyTarget > 0 && bAchievementRate < 60 && bTotalSales > 0) {
      if (trafficLight !== 'red') trafficLight = 'yellow';
      issues.push('مبيعات أقل من المستهدف');
    }

    if (trafficLight === 'red') {
      statusLabel = issues.length > 0 ? issues.join('، ') : 'يحتاج تدخل إداري';
    } else if (trafficLight === 'yellow') {
      statusLabel = issues.length > 0 ? issues.join('، ') : 'انتباه ومتابعة';
    }

    totalSalesAll += bTotalSales;
    totalCashAll += bCash;
    totalVisaAll += bVisa;
    totalWalletAll += bWallet;
    totalInstapayAll += bInstapay;
    totalDeliveryAll += bDelivery;
    totalCreditAll += bCredit;
    totalReceiptsCountAll += bReceiptsCount;

    totalScheduledAll += scheduledCount;
    totalPresentAll += presentCount;
    totalAbsentAll += absentCount;
    totalLateCountAll += lateStaffList.length;
    totalLateMinutesAll += lateStaffList.reduce((acc, curr) => acc + curr.minutes, 0);
    totalSimultaneousOvertimeHoursAll += simOtHours;
    totalSimultaneousOvertimeCostAll += simOtCost;

    return {
      branchId: bId,
      branchCode: bCode,
      branchName: bName,
      operatingHours: opHours,
      trafficLight,
      statusLabel,
      attendance: {
        scheduledCount,
        presentCount,
        absentCount,
        attendanceRate,
        lateStaffList,
        earlyExitStaffList,
        absentStaffList,
        activeOnDutyCount: branchActiveShifts.length,
        timelineRows
      },
      coverage: {
        hourlyCoverage,
        peakStaffCount,
        peakHours,
        gapHours,
        isFullyCovered: gapHours.length === 0
      },
      sales: {
        totalSales: bTotalSales,
        cash: bCash,
        visa: bVisa,
        wallet: bWallet,
        instapay: bInstapay,
        delivery: bDelivery,
        credit: bCredit,
        receiptsCount: bReceiptsCount,
        dailyTarget: bDailyTarget,
        monthTarget: bMonthTarget,
        achievementRate: bAchievementRate
      },
      hardware: {
        isDeviceOnline,
        devicesCount: branchDevices.length,
        devices: branchDevices
      },
      operations: {
        simultaneousOvertimeHours: simOtHours,
        simultaneousOvertimeCost: simOtCost
      },
      outstock: (outstock && outstock.branchOutstockMap) ? (() => {
        const mapped = outstock.branchOutstockMap[cleanBranchKey(bId)] ||
          outstock.branchOutstockMap[cleanBranchKey(bCode)] ||
          outstock.branchOutstockMap[cleanBranchKey(bName)] ||
          {};
        const ordersCount = Number(mapped.ordersCount || 0);
        const ordersAmount = Number(mapped.ordersAmount || 0);
        const deposits = Number(mapped.depositsCollected || mapped.deposits || 0);
        const deliveredOrdersCount = Number(mapped.deliveredOrdersCount || 0);
        const collectedOnDelivery = Number(mapped.collectedOnDelivery || 0);
        return {
          ordersCount,
          ordersAmount,
          depositsCollected: deposits,
          deposits,
          deliveredOrdersCount,
          collectedOnDelivery
        };
      })() : { ordersCount: 0, ordersAmount: 0, depositsCollected: 0, deposits: 0, deliveredOrdersCount: 0, collectedOnDelivery: 0 }
    };
  });

  let topBranch = null;
  const sortedBranchesBySales = [...branchReports].sort((a, b) => b.sales.totalSales - a.sales.totalSales);
  if (sortedBranchesBySales.length > 0 && sortedBranchesBySales[0].sales.totalSales > 0) {
    topBranch = sortedBranchesBySales[0];
  }

  const overallAttendanceRate = totalScheduledAll > 0 ? Math.min(100, Math.round((totalPresentAll / totalScheduledAll) * 100)) : 100;
  const totalDevices = (biometricDevices || []).length;
  const onlineDevices = (biometricDevices || []).filter((d) => d.status === 'ONLINE' || d.is_online === true || d.online === true).length;
  const todayDeficienciesCount = (deficiencies || []).length;

  // ── مقارنة الأداء باليوم السابق (Day-over-Day Trends) ──────────────────────────
  const [ty, tm, td] = dateStr.split('-').map(Number);
  const prevDayDate = new Date(Date.UTC(ty, tm - 1, td - 1)).toISOString().slice(0, 10);
  const prevDayFormatted = formatArabicDate(prevDayDate);

  const prevDaySales = (branchSales || [])
    .filter(s => s && (s.date === prevDayDate || String(s.createdAt || '').slice(0, 10) === prevDayDate))
    .reduce((sum, s) => sum + (parseFloat(s.totalSales || s.amount || s.sales) || 0), 0);

  let salesDeltaPct = null;
  if (prevDaySales > 0 && totalSalesAll > 0) {
    salesDeltaPct = Math.round(((totalSalesAll - prevDaySales) / prevDaySales) * 100);
  }

  const aiBriefPoints = [];

  if (salesDeltaPct !== null) {
    if (salesDeltaPct > 0) {
      aiBriefPoints.push(`📈 *نمو المبيعات:* نمو بنسبة *+${salesDeltaPct}%* مقارنة باليوم السابق (${prevDayFormatted}).`);
    } else if (salesDeltaPct < 0) {
      aiBriefPoints.push(`📉 *مؤشر المبيعات:* انخفاض بنسبة *${salesDeltaPct}%* مقارنة باليوم السابق (${prevDayFormatted}).`);
    } else {
      aiBriefPoints.push(`📊 *مؤشر المبيعات:* مبيعات مطابقة لمبيعات اليوم السابق.`);
    }
  }

  if (pendingRequestsList.length > 0) {
    aiBriefPoints.push(
      `⏳ *تنبيه قرارات الإدارة:* يوجد *${pendingRequestsList.length} طلبات معلقة لم يتم الرد عليها* (أذونات/إجازات/سلف) تحتاج اعتماد الإدارة العليا.`
    );
  }

  if (totalSalesAll > 0) {
    if (topBranch) {
      aiBriefPoints.push(
        `🏆 الفرع الأعلى أداءً في المبيعات: *${topBranch.branchName}* بإجمالي *${topBranch.sales.totalSales.toLocaleString('ar-EG')} ج.م* (إنجاز ${topBranch.sales.achievementRate}% من المستهدف).`
      );
    }
  } else {
    aiBriefPoints.push('ℹ️ لم تُسجل مبيعات ختامية بالمنظومة حتى توقيت إصدار التقرير.');
  }

  if (penaltiesList.length > 0) {
    aiBriefPoints.push(
      `⚖️ *الانضباط والجزاءات:* تم رصد *${penaltiesList.length} جزاءات وخصومات تأديبية/تأخير* منفذة على الكوادر اليوم.`
    );
  } else if (overallAttendanceRate >= 95) {
    aiBriefPoints.push(`🟢 انضباط عالي للكوادر: بلغت نسبة الحضور الكلية *${overallAttendanceRate}%* عبر كافة الفروع دون جزاءات.`);
  } else {
    aiBriefPoints.push(`🟡 نسبة الحضور العامة *${overallAttendanceRate}%* مع رصد ${totalAbsentAll} حالات غياب و ${totalLateCountAll} حالات تأخير.`);
  }

  const branchesWithGaps = branchReports.filter((b) => b.coverage.gapHours.length > 0);
  if (branchesWithGaps.length > 0) {
    aiBriefPoints.push(
      `🚨 *ثغرة تغطية حرجة:* رُصد خلو تام من الصيادلة أثناء ساعات العمل الرسمية في ${branchesWithGaps.length} فروع (${branchesWithGaps.map(b => b.branchName).join('، ')}).`
    );
  } else if (totalSimultaneousOvertimeHoursAll > 0) {
    aiBriefPoints.push(
      `⚠️ هدر مالي مرصود: تم تسجيل *${totalSimultaneousOvertimeHoursAll} ساعة إضافية متزامنة* بتكلفة تقديرية *${totalSimultaneousOvertimeCostAll.toLocaleString('ar-EG')} ج.م* في وجود طواقم العمل الأساسية.`
    );
  }

  // إدراج نبذة المشتريات والنواقص في الموجز التنفيذي الذكي
  if (outstock && outstock.hasData) {
    if (outstock.orders.totalOrders > 0) {
      aiBriefPoints.push(
        `💊 *حركة النواقص والطلبيات:* تسجيل *${outstock.orders.totalOrders} طلب جديد للعملاء* بقيمة *${outstock.orders.totalAmount.toLocaleString('ar-EG')} ج.م* (عربون: ${outstock.orders.totalDeposits.toLocaleString('ar-EG')} ج.م) بنسبة إنجاز مشتريات *${outstock.procurement.fulfillmentRate}%*.`
      );
    }
    if (outstock.procurement.unavailableItems > 0) {
      aiBriefPoints.push(
        `🚨 *نواقص متعذرة بالسوق:* رُصد *${outstock.procurement.unavailableItems} أصناف نواقص لم تتوفر في السوق اليوم* تم إدراجها تفصيلياً بجدول الـ PDF المرفق.`
      );
    }
    if (outstock.complaintsList.length > 0) {
      aiBriefPoints.push(
        `📢 *شكاوى تشغيلية من الفروع:* وردت *${outstock.complaintsList.length} شكوى من الصيادلة بالفروع* بشأن طلبيات النواقص والتوريد.`
      );
    }
    if (outstock.suppliers.invoicesCount > 0) {
      aiBriefPoints.push(
        `🚚 *توريدات الموردين:* استلام *${outstock.suppliers.invoicesCount} فاتورة موردين* بقيمة *${outstock.suppliers.totalInvoicesAmount.toLocaleString('ar-EG')} ج.م* (خصومات: ${outstock.suppliers.totalDiscountsAmount.toLocaleString('ar-EG')} ج.م) و ${outstock.suppliers.receiptsCount} استلامة بضاعة بالصيدليات.`
      );
    }
  }

  return {
    dateStr,
    formattedDate,
    orgName,
    branchesCount: branches.length,
    overallKPIs: {
      totalSales: totalSalesAll,
      totalCash: totalCashAll,
      totalVisa: totalVisaAll,
      totalWallet: totalWalletAll,
      totalInstapay: totalInstapayAll,
      totalDelivery: totalDeliveryAll,
      totalCredit: totalCreditAll,
      totalReceiptsCount: totalReceiptsCountAll,
      averageBasketSize: totalReceiptsCountAll > 0 ? Math.round(totalSalesAll / totalReceiptsCountAll) : 0,
      totalScheduled: totalScheduledAll,
      totalPresent: totalPresentAll,
      totalAbsent: totalAbsentAll,
      overallAttendanceRate,
      totalLateCount: totalLateCountAll,
      totalLateMinutes: totalLateMinutesAll,
      totalSimultaneousOvertimeHours: totalSimultaneousOvertimeHoursAll,
      totalSimultaneousOvertimeCost: totalSimultaneousOvertimeCostAll,
      pendingRequestsCount: pendingRequestsList.length,
      penaltiesCount: penaltiesList.length,
      todayDeficienciesCount,
      totalDevices,
      onlineDevices,
      topBranch: topBranch ? { name: topBranch.branchName, sales: topBranch.sales.totalSales, rate: topBranch.sales.achievementRate } : null,
      dayOverDay: {
        prevDayDate,
        prevDayFormatted,
        prevDaySales,
        salesDeltaPct
      },
      outstockSummary: {
        totalOrders: outstock.orders.totalOrders,
        totalAmount: outstock.orders.totalAmount,
        totalDeposits: outstock.orders.totalDeposits,
        totalRemaining: outstock.orders.totalRemaining,
        deliveredOrders: outstock.orders.deliveredOrders,
        totalCollectedOnDelivery: outstock.orders.totalCollectedOnDelivery,
        fulfillmentRate: outstock.procurement.fulfillmentRate,
        fulfilledItems: outstock.procurement.fulfilledItems,
        unavailableItems: outstock.procurement.unavailableItems,
        pendingItems: outstock.procurement.pendingItems,
        invoicesCount: outstock.suppliers.invoicesCount,
        totalInvoicesAmount: outstock.suppliers.totalInvoicesAmount,
        receiptsCount: outstock.suppliers.receiptsCount,
        complaintsCount: outstock.complaintsList.length
      }
    },
    outstock,
    pendingRequestsList,
    penaltiesList,
    aiBriefPoints,
    branchReports
  };
}


/**
 * صياغة نص رسالة الواتساب اليومية المنسقة الشاملة لكل شيء
 */
export function formatDailySummaryWhatsAppMessage(summary) {
  if (!summary) return '';
  const { formattedDate, orgName, overallKPIs, aiBriefPoints, pendingRequestsList, penaltiesList, branchReports } = summary;

  let msg = `🏛️ *${orgName} — الملخص التنفيذي الشامل*\n`;
  msg += `📅 *تقرير يوم:* ${formattedDate}\n`;
  msg += `⏰ *وقت الإرسال:* ${new Date().toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' })}\n`;
  msg += `═════════════════════════\n\n`;

  // 1. الموجز التنفيذي الذكي
  if (aiBriefPoints && aiBriefPoints.length > 0) {
    msg += `💡 *الموجز التنفيذي الذكي:*\n`;
    aiBriefPoints.forEach((pt) => {
      msg += `• ${pt}\n`;
    });
    msg += `\n─────────────────────\n\n`;
  }

  // 2. المؤشرات المالية والمبيعات الكلية
  msg += `💼 *أولاً: الحصاد المالي والمبيعات الكلية 💰*\n`;
  msg += `• *إجمالي مبيعات اليوم:* ${overallKPIs.totalSales.toLocaleString('ar-EG')} ج.م\n`;
  msg += `• *عدد الفواتير:* ${overallKPIs.totalReceiptsCount.toLocaleString('ar-EG')} فاتورة (متوسط الفاتورة: ${overallKPIs.averageBasketSize.toLocaleString('ar-EG')} ج.م)\n`;
  msg += `• *تصنيف التحصيل:* كاش ${overallKPIs.totalCash.toLocaleString('ar-EG')} ج.م | شبكة/فيزا ${overallKPIs.totalVisa.toLocaleString('ar-EG')} ج.م`;
  if (overallKPIs.totalInstapay > 0 || overallKPIs.totalWallet > 0) {
    msg += ` | محافظ/إنستاباي ${(overallKPIs.totalInstapay + overallKPIs.totalWallet).toLocaleString('ar-EG')} ج.م`;
  }
  msg += `\n`;
  if (overallKPIs.topBranch) {
    msg += `• 🌟 *الفرع الأعلى مبيعاً:* ${overallKPIs.topBranch.name} (${overallKPIs.topBranch.sales.toLocaleString('ar-EG')} ج.م)\n`;
  }
  msg += `\n─────────────────────\n\n`;

  // 3. الحضور والانضباط العام
  msg += `👥 *ثانياً: مؤشرات الكوادر البشرية والدوام ⏱️*\n`;
  msg += `• *نسبة الالتزام بالدوام:* ${overallKPIs.overallAttendanceRate}% (${overallKPIs.totalPresent} حاضر من أصل ${overallKPIs.totalScheduled} مجدول)\n`;
  msg += `• *حالات الغياب:* ${overallKPIs.totalAbsent} موظفاً\n`;
  msg += `• *حالات التأخير:* ${overallKPIs.totalLateCount} موظفاً (إجمالي ${overallKPIs.totalLateMinutes} دقيقة تأخير)\n`;
  if (overallKPIs.totalSimultaneousOvertimeHours > 0) {
    msg += `• ⚠️ *ساعات إضافية متزامنة:* ${overallKPIs.totalSimultaneousOvertimeHours} ساعة (هدر مالي تقديري: ${overallKPIs.totalSimultaneousOvertimeCost.toLocaleString('ar-EG')} ج.م)\n`;
  }
  msg += `\n─────────────────────\n\n`;

  // 4. الطلبات المعلقة التي لم يتم الرد عليها من قبل الإدارة
  msg += `⏳ *ثالثاً: طلبات معلقة بانتظار قرار الإدارة العليا (${pendingRequestsList?.length || 0} طلب) 📋*\n`;
  if (pendingRequestsList && pendingRequestsList.length > 0) {
    pendingRequestsList.forEach((req, idx) => {
      msg += `${idx + 1}. *${req.typeLabel}:* ${req.employeeName} (كود: ${req.employeeCode}) - *فرع ${req.branchName}*\n`;
      msg += `   📌 التفاصيل: ${req.detailStr ? req.detailStr + ' | ' : ''}السبب: ${req.reason}\n`;
    });
  } else {
    msg += `✅ لا توجد أي طلبات معلقة، تم البت في كافة طلبات الكوادر البشرية بنجاح.\n`;
  }
  msg += `\n─────────────────────\n\n`;

  // 5. تقرير الجزاءات التأديبية وجزاءات التأخير
  msg += `⚖️ *رابعاً: الجزاءات التأديبية وجزاءات التأخير المنفذة (${penaltiesList?.length || 0} جزاء) 🚫*\n`;
  if (penaltiesList && penaltiesList.length > 0) {
    penaltiesList.forEach((pen, idx) => {
      msg += `${idx + 1}. *[${pen.categoryLabel}]* ${pen.employeeName} (${pen.branchName}): ${pen.penaltyDesc} — *السبب:* ${pen.reason}\n`;
    });
  } else {
    msg += `✅ سجل أبيض ناصع: لم يتم توقيع أي جزاءات تأديبية أو خصومات تأخير اليوم.\n`;
  }
  msg += `\n─────────────────────\n\n`;

  // 6. تقرير تفصيلي لكل فرع ومخطط بصمات الفرع
  msg += `🏢 *خامساً: تقارير الفروع التفصيلية ومخطط بصمات الدوام 📍*\n\n`;
  branchReports.forEach((br, index) => {
    const icon = br.trafficLight === 'green' ? '🟢' : (br.trafficLight === 'yellow' ? '🟡' : '🔴');
    msg += `${index + 1}. *فرع ${br.branchName}* ${icon} (${br.statusLabel})\n`;

    msg += `   💰 المبيعات: ${br.sales.totalSales.toLocaleString('ar-EG')} ج.م`;
    if (br.sales.dailyTarget > 0) {
      msg += ` (🎯 ${br.sales.achievementRate}% من المستهدف)`;
    }
    msg += ` | فواتير: ${br.sales.receiptsCount}\n`;

    msg += `   👥 الحضور: ${br.attendance.presentCount}/${br.attendance.scheduledCount} (${br.attendance.attendanceRate}%)\n`;

    msg += `   ⏱️ *سجل البصمات ومخطط الفرع:*\n`;
    const activeStaffRows = br.attendance.timelineRows.filter((r) => r.status.includes('حاضر') || r.status.includes('قيد العمل'));
    if (activeStaffRows.length > 0) {
      activeStaffRows.forEach((row) => {
        msg += `      ▪️ ${row.name} (${row.jobTitle}): حضور ${row.timeIn} ➔ انصراف ${row.timeOut} [عمل: ${row.totalHours}س]${row.lateMinutes > 0 ? ` (⚠️ تأخر +${row.lateMinutes}د)` : ''}\n`;
      });
    } else {
      msg += `      ▪️ لم تسجل بصمات حضور فعلية اليوم بالفرع\n`;
    }

    if (br.attendance.lateStaffList && br.attendance.lateStaffList.length > 0) {
      const lateNames = br.attendance.lateStaffList.map((l) => `${l.name} (+${l.minutes}د)`).join('، ');
      msg += `   ⚠️ *المتأخرون:* ${lateNames}\n`;
    }

    if (br.attendance.absentStaffList && br.attendance.absentStaffList.length > 0) {
      const absentNames = br.attendance.absentStaffList.map((a) => `${a.name} (${a.jobTitle || 'موظف'})`).join('، ');
      msg += `   ❌ *الغياب:* ${absentNames}\n`;
    }

    if (br.coverage.gapHours.length > 0) {
      msg += `   🚨 *ساعات عجز وخلو:* ${br.coverage.gapHours.join('، ')}\n`;
    } else if (br.coverage.peakHours.length > 0) {
      msg += `   ⚡ *ذروة التواجد:* ${br.coverage.peakStaffCount} موظفين في الساعة ${br.coverage.peakHours[0]}\n`;
    }

    if (br.outstock && (br.outstock.ordersCount > 0 || br.outstock.depositsCollected > 0)) {
      msg += `   💊 *النواقص بالفرع:* ${br.outstock.ordersCount} طلب جديد (عربون: ${br.outstock.depositsCollected.toLocaleString('ar-EG')} ج.م)\n`;
    }

    msg += `   🔐 *جهاز البصمة:* ${br.hardware.isDeviceOnline ? 'متصل بنجاح 🟢' : 'منقطع Offline 🔴'}\n\n`;
  });

  msg += `─────────────────────\n`;
  const outstock = summary.outstock || getEmptyOutstockSummary();
  msg += `📦 *سادساً: حصاد دورة النواقص والمشتريات (OutStock) 💊*\n`;
  msg += `• *طلبات عملاء النواقص:* ${outstock.orders.totalOrders} طلب جديد (بقيمة ${outstock.orders.totalAmount.toLocaleString('ar-EG')} ج.م | عربون محصل: ${outstock.orders.totalDeposits.toLocaleString('ar-EG')} ج.م | متبقي: ${outstock.orders.totalRemaining.toLocaleString('ar-EG')} ج.م)\n`;
  msg += `• *تسليمات اليوم بالصيدليات:* ${outstock.orders.deliveredOrders} طلب مسلّم (تحصيل عند الاستلام: ${outstock.orders.totalCollectedOnDelivery.toLocaleString('ar-EG')} ج.م)\n`;
  msg += `• *أداء المشتريات (SLA):* تم توفير ${outstock.procurement.fulfilledItems} صنف بنجاح | تعذر توفير ${outstock.procurement.unavailableItems} صنف | قيد البحث ${outstock.procurement.pendingItems} صنف (إنجاز: ${outstock.procurement.fulfillmentRate}%)\n`;
  msg += `• *فواتير واستلامات الموردين:* ${outstock.suppliers.invoicesCount} فاتورة (بقيمة ${outstock.suppliers.totalInvoicesAmount.toLocaleString('ar-EG')} ج.م | خصومات: ${outstock.suppliers.totalDiscountsAmount.toLocaleString('ar-EG')} ج.م) | ${outstock.suppliers.receiptsCount} استلامة بضاعة (${outstock.suppliers.totalQuantityReceived} عبوة)\n`;
  if (outstock.suppliers.paymentsCount > 0 || outstock.withdrawals.withdrawalsCount > 0) {
    msg += `• *المدفوعات والمسحوبات:* سداد موردين ${outstock.suppliers.totalPaymentsAmount.toLocaleString('ar-EG')} ج.م (${outstock.suppliers.paymentsCount} دفعة) | مسحوبات فروع ${outstock.withdrawals.totalWithdrawalsAmount.toLocaleString('ar-EG')} ج.م (${outstock.withdrawals.withdrawalsCount} حركة)\n`;
  }

  // الأصناف التي تعذر توفيرها في السوق
  if (outstock.unavailableItemsList && outstock.unavailableItemsList.length > 0) {
    msg += `\n🚨 *أصناف تعذر توفيرها في السوق اليوم (${outstock.unavailableItemsList.length} صنف):*\n`;
    outstock.unavailableItemsList.slice(0, 8).forEach((item, idx) => {
      msg += `   ${idx + 1}. *${item.medication_name}* (${item.quantity} علبة) - فرع ${item.branch_name}${item.procurement_notes ? ` [${item.procurement_notes}]` : ''}\n`;
    });
    if (outstock.unavailableItemsList.length > 8) {
      msg += `   ... و ${outstock.unavailableItemsList.length - 8} أصناف أخرى موضحة بملف الـ PDF المرفق.\n`;
    }
  }

  // شكاوى الفروع الواردة اليوم
  msg += `\n📢 *شكاوى الفروع الواردة اليوم (${outstock.complaintsList.length} شكوى):*\n`;
  if (outstock.complaintsList.length > 0) {
    outstock.complaintsList.forEach((c, idx) => {
      msg += `   ${idx + 1}. *فرع ${c.branchName}:* ${c.complaintType} (طلب #${c.orderNumber || 'عام'}) - الصيدلي: ${c.pharmacistName || 'صيدلي'}\n`;
      msg += `      📝 الشكوى: ${c.notes || '—'}${c.procurementReply ? ` ➔ *رد المشتريات:* ${c.procurementReply}` : ''}\n`;
    });
  } else {
    msg += `   ✅ لم تسجل أي شكاوى من الفروع اليوم بشأن طلبيات النواقص.\n`;
  }

  msg += `\n─────────────────────\n`;
  msg += `🌐 *سابعاً: جاهزية أجهزة المنظومة والبصمة 📟*\n`;
  msg += `• أصناف النواقص المسجلة اليوم: ${overallKPIs.todayDeficienciesCount} صنفاً\n`;
  msg += `• جاهزية أجهزة البصمة: ${overallKPIs.onlineDevices}/${overallKPIs.totalDevices} جهاز متصل بنجاح 🟢\n`;
  msg += `═════════════════════════\n`;
  msg += `📎 *ملاحظة:* التقرير التنفيذي الرسمي الملون مرفق كملف PDF عالي الجودة متضمناً مخططات البصمات الكاملة والجداول الزمنية.\n`;
  msg += `🤖 *تم الإصدار والإرسال الآلي المعتمد عبر خادم PharmaSystem 2026*`;

  return msg;
}


/**
 * توليد كود HTML فخم للتقرير التنفيذي A4 مع دعم تام للخط العربي والطباعة
 */
export function generateDailySummaryPdfHtml(summary) {
  if (!summary) return '<html><body>لا توجد بيانات</body></html>';
  const { formattedDate, orgName, overallKPIs, aiBriefPoints, pendingRequestsList, penaltiesList, branchReports, outstock: summaryOutstock } = summary;
  const outstock = summaryOutstock || summary.outstock || getEmptyOutstockSummary();

  const branchCardsHtml = branchReports.map((br) => {
    const badgeBg = br.trafficLight === 'green' ? '#ecfdf5' : (br.trafficLight === 'yellow' ? '#fefce8' : '#fff1f2');
    const badgeColor = br.trafficLight === 'green' ? '#047857' : (br.trafficLight === 'yellow' ? '#b45309' : '#b91c1c');
    const badgeBorder = br.trafficLight === 'green' ? '#a7f3d0' : (br.trafficLight === 'yellow' ? '#fde68a' : '#fecdd3');

    const staffRowsHtml = br.attendance.timelineRows.map((row) => {
      const isPresent = row.status.includes('حاضر') || row.status.includes('قيد العمل');
      const rowBg = isPresent ? '#ffffff' : '#fef2f2';
      const statusColor = isPresent ? '#047857' : '#b91c1c';

      const hourPills = row.hourlyPresence.map((active, h) => {
        const bg = active ? '#0d9488' : '#f1f5f9';
        return `<span style="display: inline-block; width: 8px; height: 14px; background: ${bg}; margin: 0 1px; border-radius: 2px;" title="${h}:00"></span>`;
      }).join('');

      return `
        <tr style="background: ${rowBg}; border-bottom: 1px solid #f1f5f9;">
          <td style="padding: 6px 8px; font-weight: 800; color: #0f172a;">${row.name}</td>
          <td style="padding: 6px 8px; color: #64748b;">${row.jobTitle}</td>
          <td style="padding: 6px 8px; font-weight: 700; color: #0284c7;">${row.timeIn}</td>
          <td style="padding: 6px 8px; font-weight: 700; color: #0f172a;">${row.timeOut}</td>
          <td style="padding: 6px 8px; font-weight: 800; color: #0f766e;">${row.totalHours}</td>
          <td style="padding: 6px 8px; color: ${statusColor}; font-weight: 800;">
            ${row.status}
            ${row.lateMinutes > 0 ? `<span style="color: #d97706; font-size: 10px; margin-right: 4px;">(+${row.lateMinutes}د)</span>` : ''}
          </td>
          <td style="padding: 6px 8px; text-align: center;">
            <div style="display: flex; align-items: center; justify-content: center;">
              ${hourPills}
            </div>
          </td>
        </tr>
      `;
    }).join('');

    const overlapPills = br.coverage.hourlyCoverage.map((hc) => {
      let bg = '#e2e8f0';
      let textColor = '#64748b';
      if (hc.count === 0 && hc.isInOperatingWindow) {
        bg = '#fee2e2';
        textColor = '#dc2626';
      } else if (hc.count === 1) {
        bg = '#fef3c7';
        textColor = '#d97706';
      } else if (hc.count >= 2) {
        bg = '#ccfbf1';
        textColor = '#0f766e';
      }
      return `
        <div style="flex: 1; text-align: center; background: ${bg}; padding: 3px 1px; border-radius: 3px; margin: 0 1px;">
          <div style="font-size: 8px; color: #64748b;">${hc.hour}</div>
          <div style="font-size: 10px; font-weight: 900; color: ${textColor};">${hc.count}</div>
        </div>
      `;
    }).join('');

    let lateHtml = '';
    if (br.attendance.lateStaffList && br.attendance.lateStaffList.length > 0) {
      lateHtml = `
        <div style="font-size: 11px; color: #b45309; margin-top: 6px; line-height: 1.5;">
          <strong>⚠️ متأخرون (${br.attendance.lateStaffList.length}):</strong>
          ${br.attendance.lateStaffList.map(l => `<span style="display: inline-block; background: #fef3c7; padding: 1px 6px; border-radius: 4px; margin: 2px;">${l.name} (+${l.minutes}د)</span>`).join('')}
        </div>
      `;
    }

    let absentHtml = '';
    if (br.attendance.absentStaffList && br.attendance.absentStaffList.length > 0) {
      absentHtml = `
        <div style="font-size: 11px; color: #b91c1c; margin-top: 4px; line-height: 1.5;">
          <strong>❌ غياب (${br.attendance.absentStaffList.length}):</strong>
          ${br.attendance.absentStaffList.map(a => `<span style="display: inline-block; background: #fee2e2; padding: 1px 6px; border-radius: 4px; margin: 2px;">${a.name} (${a.jobTitle})</span>`).join('')}
        </div>
      `;
    }

    return `
      <div style="border: 1px solid #e2e8f0; border-radius: 10px; padding: 12px; margin-bottom: 14px; background: #ffffff; break-inside: avoid; page-break-inside: avoid;">
        <div style="display: flex; justify-content: space-between; align-items: center; border-bottom: 1px solid #f1f5f9; padding-bottom: 8px; margin-bottom: 8px;">
          <div>
            <h3 style="margin: 0; font-size: 15px; font-weight: 900; color: #0f172a;">📍 فرع ${br.branchName}</h3>
            <span style="font-size: 10.5px; color: #64748b;">كود: ${br.branchCode || 'BR'} | ساعات العمل: ${br.operatingHours?.label || '24 ساعة'}</span>
          </div>
          <span style="background: ${badgeBg}; color: ${badgeColor}; border: 1px solid ${badgeBorder}; padding: 3px 10px; border-radius: 20px; font-size: 11px; font-weight: 800;">
            ${br.statusLabel}
          </span>
        </div>

        <div style="display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin-bottom: 8px;">
          <div style="background: #f8fafc; padding: 8px; border-radius: 6px; text-align: center;">
            <div style="font-size: 10px; color: #64748b;">إجمالي المبيعات</div>
            <div style="font-size: 14px; font-weight: 900; color: #0284c7;">${br.sales.totalSales.toLocaleString('ar-EG')} <span style="font-size: 9px;">ج.م</span></div>
            <div style="font-size: 9px; color: #94a3b8;">${br.sales.receiptsCount} فاتورة</div>
          </div>
          <div style="background: #f8fafc; padding: 8px; border-radius: 6px; text-align: center;">
            <div style="font-size: 10px; color: #64748b;">الحضور والانضباط</div>
            <div style="font-size: 14px; font-weight: 900; color: #0f172a;">${br.attendance.presentCount} / ${br.attendance.scheduledCount}</div>
            <div style="font-size: 9px; color: #059669; font-weight: 700;">نسبة ${br.attendance.attendanceRate}%</div>
          </div>
          <div style="background: #f8fafc; padding: 8px; border-radius: 6px; text-align: center;">
            <div style="font-size: 10px; color: #64748b;">تغطية وذروة الكوادر</div>
            <div style="font-size: 13px; font-weight: 900; color: #0f766e;">ذروة ${br.coverage.peakStaffCount} موظفين</div>
            <div style="font-size: 9px; color: ${br.coverage.gapHours.length > 0 ? '#dc2626' : '#059669'}; font-weight: 700;">
              ${br.coverage.gapHours.length > 0 ? `عجز ${br.coverage.gapHours.length} ساعات` : 'تغطية متصلة 100%'}
            </div>
          </div>
          <div style="background: #f8fafc; padding: 8px; border-radius: 6px; text-align: center;">
            <div style="font-size: 10px; color: #64748b;">جهاز البصمة</div>
            <div style="font-size: 12px; font-weight: 900; color: ${br.hardware.isDeviceOnline ? '#059669' : '#dc2626'}; margin-top: 3px;">
              ${br.hardware.isDeviceOnline ? 'متصل 🟢' : 'منقطع 🔴'}
            </div>
            <div style="font-size: 9px; color: #64748b;">${br.attendance.activeOnDutyCount} بالعمل الآن</div>
          </div>
        </div>

        <!-- مخطط التداخل الساعي للفرع (Staff Overlap 24h) -->
        <div style="background: #fafafa; border: 1px solid #f1f5f9; border-radius: 6px; padding: 6px 8px; margin-bottom: 8px;">
          <div style="font-size: 10px; font-weight: 800; color: #334155; margin-bottom: 4px;">
            📊 كثافة وتداخل الموظفين لكل ساعة من الـ 24 ساعة (Hourly Staff Overlap):
          </div>
          <div style="display: flex; width: 100%; gap: 1px;">
            ${overlapPills}
          </div>
        </div>

        <!-- جدول مخطط بصمات موظفي الفرع -->
        <table style="width: 100%; border-collapse: collapse; font-size: 11px; margin-top: 6px; border: 1px solid #f1f5f9;">
          <thead>
            <tr style="background: #f8fafc; border-bottom: 2px solid #e2e8f0; color: #475569; font-weight: 800;">
              <th style="padding: 6px 8px; text-align: right;">اسم الموظف</th>
              <th style="padding: 6px 8px; text-align: right;">الوظيفة</th>
              <th style="padding: 6px 8px; text-align: right;">أول بصمة</th>
              <th style="padding: 6px 8px; text-align: right;">آخر بصمة</th>
              <th style="padding: 6px 8px; text-align: right;">المدة</th>
              <th style="padding: 6px 8px; text-align: right;">الحالة</th>
              <th style="padding: 6px 8px; text-align: center;">مخطط اليوم (24h)</th>
            </tr>
          </thead>
          <tbody>
            ${staffRowsHtml}
          </tbody>
        </table>

        ${lateHtml}
        ${absentHtml}
        ${br.outstock && (br.outstock.ordersCount > 0 || br.outstock.depositsCollected > 0) ? `
        <div style="background: #f0fdf4; border: 1px solid #bbf7d0; border-radius: 6px; padding: 4px 8px; margin-top: 6px; font-size: 10.5px; color: #166534; font-weight: 800; display: flex; justify-content: space-between;">
          <span>💊 حركة النواقص والطلبيات بالفرع: ${br.outstock.ordersCount} طلب جديد</span>
          <span>عربون محصل: ${br.outstock.depositsCollected.toLocaleString('ar-EG')} ج.م | إجمالي القيمة: ${br.outstock.ordersAmount.toLocaleString('ar-EG')} ج.م</span>
        </div>
        ` : ''}
      </div>
    `;
  }).join('');

  let pendingRequestsHtml = '';
  if (pendingRequestsList && pendingRequestsList.length > 0) {
    const rows = pendingRequestsList.map((req, idx) => `
      <tr style="border-bottom: 1px solid #f1f5f9;">
        <td style="padding: 6px 8px; font-weight: 800; color: #0f172a;">${idx + 1}</td>
        <td style="padding: 6px 8px; font-weight: 800; color: #b45309;">${req.typeLabel}</td>
        <td style="padding: 6px 8px; font-weight: 800;">${req.employeeName} <span style="font-size: 10px; color: #64748b;">(كود: ${req.employeeCode})</span></td>
        <td style="padding: 6px 8px; color: #0f766e; font-weight: 700;">${req.branchName}</td>
        <td style="padding: 6px 8px; color: #0284c7; font-weight: 700;">${req.detailStr || '—'}</td>
        <td style="padding: 6px 8px; color: #475569;">${req.reason}</td>
        <td style="padding: 6px 8px; text-align: center; color: #d97706; font-weight: 800;">بانتظار قرار الإدارة ⏳</td>
      </tr>
    `).join('');

    pendingRequestsHtml = `
      <div style="border: 1.5px solid #fde68a; background: #fffdf5; border-radius: 10px; padding: 12px; margin-bottom: 14px; break-inside: avoid;">
        <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px;">
          <h4 style="margin: 0; font-size: 13.5px; font-weight: 900; color: #b45309;">
            ⏳ طلبات معلقة لم يتم الرد عليها من قبل الإدارة (${pendingRequestsList.length} طلبات):
          </h4>
          <span style="font-size: 10.5px; background: #fef3c7; color: #92400e; padding: 2px 8px; border-radius: 12px; font-weight: 800;">
            تتطلب اعتماد الإدارة العليا
          </span>
        </div>
        <table style="width: 100%; border-collapse: collapse; font-size: 11px; background: #ffffff; border-radius: 6px; overflow: hidden; border: 1px solid #fde68a;">
          <thead>
            <tr style="background: #fef3c7; color: #78350f; font-weight: 900;">
              <th style="padding: 6px 8px; text-align: right;">#</th>
              <th style="padding: 6px 8px; text-align: right;">نوع الطلب</th>
              <th style="padding: 6px 8px; text-align: right;">الموظف</th>
              <th style="padding: 6px 8px; text-align: right;">الفرع</th>
              <th style="padding: 6px 8px; text-align: right;">المدة / المبلغ</th>
              <th style="padding: 6px 8px; text-align: right;">السبب / الملاحظات</th>
              <th style="padding: 6px 8px; text-align: center;">الحالة</th>
            </tr>
          </thead>
          <tbody>
            ${rows}
          </tbody>
        </table>
      </div>
    `;
  }

  let penaltiesHtml = '';
  if (penaltiesList && penaltiesList.length > 0) {
    const rows = penaltiesList.map((pen, idx) => `
      <tr style="border-bottom: 1px solid #fee2e2;">
        <td style="padding: 6px 8px; font-weight: 800; color: #0f172a;">${idx + 1}</td>
        <td style="padding: 6px 8px; font-weight: 800; color: #b91c1c;">${pen.categoryLabel}</td>
        <td style="padding: 6px 8px; font-weight: 800;">${pen.employeeName} <span style="font-size: 10px; color: #64748b;">(${pen.employeeCode})</span></td>
        <td style="padding: 6px 8px; color: #475569;">${pen.branchName}</td>
        <td style="padding: 6px 8px; color: #b91c1c; font-weight: 900;">${pen.penaltyDesc}</td>
        <td style="padding: 6px 8px; color: #334155;">${pen.reason}</td>
      </tr>
    `).join('');

    penaltiesHtml = `
      <div style="border: 1.5px solid #fecdd3; background: #fff5f5; border-radius: 10px; padding: 12px; margin-bottom: 14px; break-inside: avoid;">
        <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px;">
          <h4 style="margin: 0; font-size: 13.5px; font-weight: 900; color: #991b1b;">
            ⚖️ سجل الجزاءات التأديبية وجزاءات التأخير المنفذة اليوم (${penaltiesList.length} جزاء):
          </h4>
          <span style="font-size: 10.5px; background: #fee2e2; color: #991b1b; padding: 2px 8px; border-radius: 12px; font-weight: 800;">
            خصومات لائحة وإدارة
          </span>
        </div>
        <table style="width: 100%; border-collapse: collapse; font-size: 11px; background: #ffffff; border-radius: 6px; overflow: hidden; border: 1px solid #fecdd3;">
          <thead>
            <tr style="background: #fee2e2; color: #7f1d1d; font-weight: 900;">
              <th style="padding: 6px 8px; text-align: right;">#</th>
              <th style="padding: 6px 8px; text-align: right;">نوع الجزاء</th>
              <th style="padding: 6px 8px; text-align: right;">الموظف</th>
              <th style="padding: 6px 8px; text-align: right;">الفرع</th>
              <th style="padding: 6px 8px; text-align: right;">العقوبة / الخصم</th>
              <th style="padding: 6px 8px; text-align: right;">السبب والتفاصيل</th>
            </tr>
          </thead>
          <tbody>
            ${rows}
          </tbody>
        </table>
      </div>
    `;
  }

  // ── حصاد دورة النواقص والمشتريات وتوريدات الموردين (OutStock Supply Chain Section) ──
  const outstockKpisHtml = `
    <div style="border: 1.5px solid #cbd5e1; background: #f8fafc; border-radius: 10px; padding: 12px; margin-bottom: 14px; break-inside: avoid;">
      <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px;">
        <h4 style="margin: 0; font-size: 13.5px; font-weight: 900; color: #0f766e;">
          📦 حصاد دورة النواقص والمشتريات وتوريدات الموردين (OutStock Supply Chain):
        </h4>
        <span style="font-size: 10.5px; background: #e0f2fe; color: #0369a1; padding: 2px 8px; border-radius: 12px; font-weight: 800;">
          دورة المشتريات والطلبيات
        </span>
      </div>
      <div style="display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px;">
        <div style="background: #ffffff; border: 1px solid #bfdbfe; border-radius: 8px; padding: 8px;">
          <div style="font-size: 10px; color: #1e40af; font-weight: 800;">🛒 طلبات العملاء الجديدة</div>
          <div style="font-size: 16px; font-weight: 900; color: #1d4ed8;">${outstock.orders.totalOrders} <span style="font-size: 10px;">طلب</span></div>
          <div style="font-size: 9px; color: #475569;">بقيمة ${outstock.orders.totalAmount.toLocaleString('ar-EG')} ج.م (عربون ${outstock.orders.totalDeposits.toLocaleString('ar-EG')})</div>
        </div>
        <div style="background: #ffffff; border: 1px solid #bbf7d0; border-radius: 8px; padding: 8px;">
          <div style="font-size: 10px; color: #166534; font-weight: 800;">✅ تسليمات الصيدليات</div>
          <div style="font-size: 16px; font-weight: 900; color: #15803d;">${outstock.orders.deliveredOrders} <span style="font-size: 10px;">مسلّم</span></div>
          <div style="font-size: 9px; color: #475569;">تحصيل تسليم: ${outstock.orders.totalCollectedOnDelivery.toLocaleString('ar-EG')} ج.م</div>
        </div>
        <div style="background: #ffffff; border: 1px solid #e9d5ff; border-radius: 8px; padding: 8px;">
          <div style="font-size: 10px; color: #6b21a8; font-weight: 800;">🎯 كفاءة المشتريات (SLA)</div>
          <div style="font-size: 16px; font-weight: 900; color: #7e22ce;">${outstock.procurement.fulfillmentRate}%</div>
          <div style="font-size: 9px; color: #475569;">تم توفير ${outstock.procurement.fulfilledItems} | تعذر ${outstock.procurement.unavailableItems} صنف</div>
        </div>
        <div style="background: #ffffff; border: 1px solid #fed7aa; border-radius: 8px; padding: 8px;">
          <div style="font-size: 10px; color: #9a3412; font-weight: 800;">🚚 فواتير واستلامات الموردين</div>
          <div style="font-size: 16px; font-weight: 900; color: #c2410c;">${outstock.suppliers.invoicesCount} <span style="font-size: 10px;">فواتير</span></div>
          <div style="font-size: 9px; color: #475569;">بقيمة ${outstock.suppliers.totalInvoicesAmount.toLocaleString('ar-EG')} ج.م | ${outstock.suppliers.receiptsCount} استلامة</div>
        </div>
      </div>
      ${(outstock.suppliers.paymentsCount > 0 || outstock.withdrawals.withdrawalsCount > 0) ? `
      <div style="margin-top: 8px; padding-top: 6px; border-top: 1px dashed #cbd5e1; font-size: 10.5px; color: #334155; display: flex; justify-content: space-between;">
        <span>💳 سدادات الموردين اليومية: <strong>${outstock.suppliers.totalPaymentsAmount.toLocaleString('ar-EG')} ج.م</strong> (${outstock.suppliers.paymentsCount} دفعة)</span>
        <span>🏦 مسحوبات الفروع اليومية: <strong>${outstock.withdrawals.totalWithdrawalsAmount.toLocaleString('ar-EG')} ج.م</strong> (${outstock.withdrawals.withdrawalsCount} حركة)</span>
      </div>
      ` : ''}
    </div>
  `;

  // جدول الأصناف التي تعذر توفيرها في السوق اليوم
  let unavailableItemsHtml = '';
  if (outstock && outstock.unavailableItemsList && outstock.unavailableItemsList.length > 0) {
    const rows = outstock.unavailableItemsList.map((item, idx) => `
      <tr style="border-bottom: 1px solid #fee2e2;">
        <td style="padding: 6px 8px; font-weight: 800; color: #0f172a;">${idx + 1}</td>
        <td style="padding: 6px 8px; font-weight: 900; color: #b91c1c;">${item.medication_name}</td>
        <td style="padding: 6px 8px; text-align: center; font-weight: 800; color: #0f172a;">${item.quantity}</td>
        <td style="padding: 6px 8px; font-weight: 700; color: #0284c7;">#${item.order_number || '—'}</td>
        <td style="padding: 6px 8px; color: #0f766e; font-weight: 700;">${item.branch_name || item.branch_id}</td>
        <td style="padding: 6px 8px; color: #334155;">${item.customer_name || 'عميل الصيدلية'}</td>
        <td style="padding: 6px 8px; color: #b45309; font-weight: 700;">${item.procurement_notes || 'تعذر توفيره بالسوق والموزعين'}</td>
      </tr>
    `).join('');

    unavailableItemsHtml = `
      <div style="border: 1.5px solid #fca5a5; background: #fff5f5; border-radius: 10px; padding: 12px; margin-bottom: 14px; break-inside: avoid;">
        <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px;">
          <h4 style="margin: 0; font-size: 13.5px; font-weight: 900; color: #991b1b;">
            🚨 أصناف نواقص تعذر توفيرها في السوق اليوم (${outstock.unavailableItemsList.length} صنف):
          </h4>
          <span style="font-size: 10.5px; background: #fee2e2; color: #991b1b; padding: 2px 8px; border-radius: 12px; font-weight: 800;">
            نقص عام بالموزعين
          </span>
        </div>
        <table style="width: 100%; border-collapse: collapse; font-size: 11px; background: #ffffff; border-radius: 6px; overflow: hidden; border: 1px solid #fecdd3;">
          <thead>
            <tr style="background: #fee2e2; color: #7f1d1d; font-weight: 900;">
              <th style="padding: 6px 8px; text-align: right;">#</th>
              <th style="padding: 6px 8px; text-align: right;">اسم الدواء / الصنف</th>
              <th style="padding: 6px 8px; text-align: center;">الكمية</th>
              <th style="padding: 6px 8px; text-align: right;">رقم الطلب</th>
              <th style="padding: 6px 8px; text-align: right;">الفرع</th>
              <th style="padding: 6px 8px; text-align: right;">العميل</th>
              <th style="padding: 6px 8px; text-align: right;">ملاحظات المشتريات والتوريد</th>
            </tr>
          </thead>
          <tbody>
            ${rows}
          </tbody>
        </table>
      </div>
    `;
  }

  // جدول شكاوى الفروع التشغيلية المسجلة اليوم
  let complaintsHtml = '';
  if (outstock && outstock.complaintsList && outstock.complaintsList.length > 0) {
    const rows = outstock.complaintsList.map((c, idx) => `
      <tr style="border-bottom: 1px solid #fed7aa;">
        <td style="padding: 6px 8px; font-weight: 800; color: #0f172a;">${idx + 1}</td>
        <td style="padding: 6px 8px; font-weight: 800; color: #c2410c;">${c.branchName}</td>
        <td style="padding: 6px 8px; font-weight: 700; color: #0284c7;">#${c.orderNumber || 'عام'}</td>
        <td style="padding: 6px 8px; font-weight: 800; color: #9a3412;">${c.complaintType}</td>
        <td style="padding: 6px 8px; color: #334155;">${c.pharmacistName || 'صيدلي'}</td>
        <td style="padding: 6px 8px; color: #475569;">${c.notes || '—'}</td>
        <td style="padding: 6px 8px; color: #0f766e; font-weight: 700;">${c.procurementReply || 'قيد المتابعة والحل'}</td>
      </tr>
    `).join('');

    complaintsHtml = `
      <div style="border: 1.5px solid #fed7aa; background: #fffaf0; border-radius: 10px; padding: 12px; margin-bottom: 14px; break-inside: avoid;">
        <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px;">
          <h4 style="margin: 0; font-size: 13.5px; font-weight: 900; color: #c2410c;">
            📢 شكاوى الفروع التشغيلية المسجلة اليوم حول طلبيات النواقص (${outstock.complaintsList.length} شكوى):
          </h4>
          <span style="font-size: 10.5px; background: #ffedd5; color: #9a3412; padding: 2px 8px; border-radius: 12px; font-weight: 800;">
            متابعة المشتريات
          </span>
        </div>
        <table style="width: 100%; border-collapse: collapse; font-size: 11px; background: #ffffff; border-radius: 6px; overflow: hidden; border: 1px solid #fed7aa;">
          <thead>
            <tr style="background: #ffedd5; color: #7c2d12; font-weight: 900;">
              <th style="padding: 6px 8px; text-align: right;">#</th>
              <th style="padding: 6px 8px; text-align: right;">الفرع</th>
              <th style="padding: 6px 8px; text-align: right;">رقم الطلب</th>
              <th style="padding: 6px 8px; text-align: right;">نوع الشكوى</th>
              <th style="padding: 6px 8px; text-align: right;">الصيدلي الشاكي</th>
              <th style="padding: 6px 8px; text-align: right;">مضمون الشكوى والملاحظات</th>
              <th style="padding: 6px 8px; text-align: right;">رد المشتريات والإدارة</th>
            </tr>
          </thead>
          <tbody>
            ${rows}
          </tbody>
        </table>
      </div>
    `;
  }

  const briefHtml = (aiBriefPoints || []).map(p => `<li style="margin-bottom: 4px;">${p.replace(/\*(.*?)\*/g, '<strong>$1</strong>')}</li>`).join('');

  return `
    <!DOCTYPE html>
    <html lang="ar" dir="rtl">
    <head>
      <meta charset="utf-8" />
      <title>الملخص التنفيذي الشامل - ${orgName}</title>
      <style>
        @import url('https://fonts.googleapis.com/css2?family=Cairo:wght@400;600;700;800;900&family=Noto+Sans+Arabic:wght@400;600;700;800;900&display=swap');
        
        @page {
          size: A4 portrait;
          margin: 10mm 12mm;
        }
        * {
          box-sizing: border-box;
          -webkit-print-color-adjust: exact !important;
          print-color-adjust: exact !important;
        }
        body {
          font-family: 'Cairo', 'Noto Sans Arabic', 'Noto Kufi Arabic', Tahoma, Arial, sans-serif !important;
          color: #0f172a;
          background: #ffffff;
          margin: 0;
          padding: 0;
          direction: rtl;
          text-align: right;
          font-size: 12px;
          line-height: 1.5;
          -webkit-font-smoothing: antialiased;
          text-rendering: optimizeLegibility;
        }
        .header-box {
          display: flex;
          justify-content: space-between;
          align-items: center;
          border-bottom: 2.5px solid #0f766e;
          padding-bottom: 12px;
          margin-bottom: 14px;
        }
        .kpi-grid {
          display: grid;
          grid-template-columns: repeat(6, 1fr);
          gap: 8px;
          margin-bottom: 14px;
        }
        .kpi-card {
          background: #f8fafc;
          border: 1px solid #e2e8f0;
          border-radius: 8px;
          padding: 8px;
          text-align: center;
        }
        .kpi-title {
          font-size: 10px;
          color: #64748b;
          font-weight: 800;
          margin-bottom: 3px;
        }
        .kpi-val {
          font-size: 15px;
          font-weight: 900;
          color: #0f766e;
        }
        .kpi-sub {
          font-size: 9px;
          color: #94a3b8;
          margin-top: 2px;
        }
        .brief-box {
          background: #f0fdfa;
          border: 1px solid #ccfbf1;
          border-right: 4px solid #0d9488;
          border-radius: 8px;
          padding: 10px 14px;
          margin-bottom: 14px;
        }
        .section-title {
          font-size: 13.5px;
          font-weight: 900;
          color: #1e293b;
          margin: 0 0 10px 0;
          display: flex;
          align-items: center;
          gap: 6px;
        }
        .footer-note {
          margin-top: 16px;
          border-top: 1px solid #e2e8f0;
          padding-top: 8px;
          font-size: 9.5px;
          color: #94a3b8;
          text-align: center;
        }
      </style>
    </head>
    <body>
      <div class="header-box">
        <div>
          <h1 style="margin: 0; font-size: 21px; font-weight: 900; color: #0f766e;">🏛️ ${orgName}</h1>
          <p style="margin: 2px 0 0 0; font-size: 12.5px; color: #475569; font-weight: 800;">الملخص التنفيذي الشامل، مخططات البصمات، وسجل القرارات الموحد</p>
        </div>
        <div style="text-align: left;">
          <div style="font-size: 13px; font-weight: 900; color: #0f172a;">📅 ${formattedDate}</div>
          <div style="font-size: 10px; color: #64748b; font-weight: 700;">توقيت الإغلاق: 03:00 ص بتوقيت مصر</div>
        </div>
      </div>

      <!-- شبكة المؤشرات الرقمية الكبرى (6 بطاقات) -->
      <div class="kpi-grid">
        <div class="kpi-card">
          <div class="kpi-title">💰 إجمالي المبيعات</div>
          <div class="kpi-val">${overallKPIs.totalSales.toLocaleString('ar-EG')} <span style="font-size: 9px;">ج.م</span></div>
          <div class="kpi-sub">${overallKPIs.totalReceiptsCount} فاتورة</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-title">👥 نسبة الحضور الكلية</div>
          <div class="kpi-val" style="color: #0284c7;">${overallKPIs.overallAttendanceRate}%</div>
          <div class="kpi-sub">${overallKPIs.totalPresent} حاضر من ${overallKPIs.totalScheduled}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-title">⏱️ حالات التأخير</div>
          <div class="kpi-val" style="color: #d97706;">${overallKPIs.totalLateCount}</div>
          <div class="kpi-sub">${overallKPIs.totalLateMinutes} دقيقة تأخير</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-title">⏳ طلبات معلقة</div>
          <div class="kpi-val" style="color: ${overallKPIs.pendingRequestsCount > 0 ? '#b45309' : '#059669'};">
            ${overallKPIs.pendingRequestsCount}
          </div>
          <div class="kpi-sub">${overallKPIs.pendingRequestsCount > 0 ? 'بانتظار قرار الإدارة' : 'لا توجد طلبات'}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-title">⚖️ الجزاءات والخصومات</div>
          <div class="kpi-val" style="color: ${overallKPIs.penaltiesCount > 0 ? '#dc2626' : '#059669'};">
            ${overallKPIs.penaltiesCount}
          </div>
          <div class="kpi-sub">${overallKPIs.penaltiesCount > 0 ? 'حالات مسجلة اليوم' : 'سجل ناصع'}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-title">🌐 جاهزية البصمة</div>
          <div class="kpi-val" style="color: ${overallKPIs.onlineDevices === overallKPIs.totalDevices ? '#059669' : '#dc2626'};">
            ${overallKPIs.onlineDevices} / ${overallKPIs.totalDevices}
          </div>
          <div class="kpi-sub">${overallKPIs.onlineDevices === overallKPIs.totalDevices ? '100% متصلة' : 'يوجد انقطاع'}</div>
        </div>
      </div>

      <!-- الموجز التنفيذي الذكي -->
      ${briefHtml ? `
      <div class="brief-box">
        <div style="font-weight: 900; color: #0f766e; font-size: 12.5px; margin-bottom: 6px;">💡 الموجز الذكي واستخلاصات الإدارة العليا:</div>
        <ul style="margin: 0; padding-right: 18px; color: #334155; font-size: 11.5px;">
          ${briefHtml}
        </ul>
      </div>
      ` : ''}

      <!-- جدول الطلبات المعلقة -->
      ${pendingRequestsHtml}

      <!-- جدول الجزاءات التأديبية -->
      ${penaltiesHtml}

      <!-- حصاد دورة النواقص والمشتريات وتوريدات الموردين -->
      ${outstockKpisHtml}

      <!-- جدول الأصناف التي تعذر توفيرها في السوق اليوم -->
      ${unavailableItemsHtml}

      <!-- جدول شكاوى الفروع التشغيلية -->
      ${complaintsHtml}

      <!-- التقرير التفصيلي لكل فرع ومخطط بصمات الدوام -->
      <div class="section-title">🏢 تقارير الفروع التفصيلية ومخططات بصمات الدوام (${branchReports.length} فروع):</div>
      <div>
        ${branchCardsHtml}
      </div>

      <div class="footer-note">
        تم توليد هذا التقرير التنفيذي الشامل واعتماده آلياً عبر خادم الإدارة العليا — PharmaSystem Enterprise Edition 2026
      </div>
    </body>
    </html>
  `;
}
