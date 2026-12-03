import React, { useState, useEffect, useMemo } from 'react';
import {
  CheckCircle2,
  XCircle,
  Clock,
  Search,
  Filter,
  Building2,
  Users,
  Calendar,
  FileSpreadsheet,
  RefreshCw,
  Truck,
  DollarSign,
  AlertTriangle,
  ArrowRightLeft,
  Tag,
  Package,
  RotateCcw
} from 'lucide-react';
import {
  outstockGetOrders,
  outstockGetBranches,
  outstockGetRestockedItems,
  outstockGetUnavailableItems
} from '../../../utils/outstockApiClient';
import { getOutstockItemTypeMeta } from '../../../utils/outstockItemTypeHelper';

/**
 * OwnerProcurementRespondedOrdersTab.jsx
 * أرشيف وسجل جميع الطلبات والأصناف التي تم الرد عليها وحسمها من إدارة المشتريات
 * - كشف تفصيلي بقرارات التوريد الصادرة من المشتريات
 * - متابعة أسماء الموردين المعتمدين والأسعار وتكلفة الشراء ومسؤول الرد
 * - فلترة متقدمة بالفرع، الصنف، نوع القرار (متوفر، قيد الانتظار، عجز سوقي، أُعيد توافره)، والتاريخ
 * - بطاقات إحصائية منفصلة ومستقلة تماماً لكل فئة (متوفر، عجز سوقي، أُعيد توافره، قيد الانتظار)
 */
export default function OwnerProcurementRespondedOrdersTab({
  showToast = alert,
  categoryScope = null, // 'cosmetics' | 'medication' | null (الكل)
  showOrderNumber = true,
  initialDecision = 'all',
  pageTitle = 'سجل وأرشيف الأصناف التي تم حسمها والرد عليها'
}) {
  const [orders, setOrders] = useState([]);
  const [branches, setBranches] = useState([]);
  const [restockedItemsList, setRestockedItemsList] = useState([]);
  const [unavailableItemsList, setUnavailableItemsList] = useState([]);
  const [isLoading, setIsLoading] = useState(true);

  // ── الفلاتر ──
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedBranch, setSelectedBranch] = useState('all');
  const [selectedDecision, setSelectedDecision] = useState(initialDecision || 'all');
  const [dateRangeType, setDateRangeType] = useState('all'); // افتراضياً كل الأوقات لشمول كامل الأرشيف
  const [customFromDate, setCustomFromDate] = useState('');
  const [customToDate, setCustomToDate] = useState('');

  useEffect(() => {
    if (initialDecision) {
      setSelectedDecision(initialDecision);
    }
  }, [initialDecision]);

  const fetchData = async () => {
    setIsLoading(true);
    try {
      const [ordRes, bRes, restockedRes, unavailRes] = await Promise.all([
        outstockGetOrders({ limit: 1000 }),
        outstockGetBranches().catch(() => null),
        outstockGetRestockedItems().catch(() => null),
        outstockGetUnavailableItems({ category_scope: categoryScope || 'all' }).catch(() => null)
      ]);

      if (ordRes?.success && Array.isArray(ordRes.orders)) {
        setOrders(ordRes.orders);
      }
      if (bRes?.success && Array.isArray(bRes.branches)) {
        setBranches(bRes.branches);
      }
      if (restockedRes?.success && Array.isArray(restockedRes.items)) {
        setRestockedItemsList(restockedRes.items);
      }
      if (unavailRes?.success && Array.isArray(unavailRes.unavailableItems)) {
        setUnavailableItemsList(unavailRes.unavailableItems);
      }
    } catch (e) {
      console.warn('Fetch responded orders error:', e);
      showToast?.(`⚠️ خطأ في جلب أرشيف الردود: ${e.message}`);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    fetchData();
  }, []);

  // تفكيك الطلبات إلى بنود فردية مع دمج الأصناف التي أُعيد توفرها والعجز السوقي وقيد الانتظار بدقة متناهية
  const respondedItems = useMemo(() => {
    const list = [];
    const seenOrderItemIds = new Set();

    // تجهيز خرائط النواقص التي أُعيد توفرها بناءً على المعرف الفردي للبند
    const restockedOriginalItemIds = new Set(
      restockedItemsList.map(r => r.original_item_id).filter(Boolean)
    );

    orders.forEach((ord) => {
      const items = Array.isArray(ord.items) ? ord.items : [];
      items.forEach((it) => {
        const itType = it.itemType || it.item_type || 'medication';
        if (categoryScope && itType !== categoryScope) {
          return;
        }

        const rawStatus = String(it.itemStatus || it.item_status || ord.order_status || 'pending').toLowerCase();

        // 1. هل الصنف أُعيد توافره صراحة
        const isRestocked = Boolean(
          rawStatus.includes('restock') ||
          restockedOriginalItemIds.has(it.id)
        );

        // 2. هل الصنف عجز سوقي غير متوفر
        const isUnavailable = !isRestocked && (rawStatus.includes('unavail') || rawStatus.includes('shortage'));

        // 3. هل الصنف متوفر بنجاح أو تم تسليمه
        const isAvailable = !isRestocked && !isUnavailable && (rawStatus.includes('available') || rawStatus === 'delivered');

        // 4. هل الصنف قيد الانتظار والمراجعة الفعلي
        const isPending = !isRestocked && !isUnavailable && !isAvailable && (rawStatus.includes('pending') || rawStatus.includes('preparation'));

        // 5. حالات أخرى محددة (مرتجع / ملغي من العميل)
        const isReturned = !isRestocked && !isUnavailable && !isAvailable && !isPending && rawStatus.includes('return');
        const isCancelled = !isRestocked && !isUnavailable && !isAvailable && !isPending && !isReturned && rawStatus.includes('cancel');

        seenOrderItemIds.add(it.id);

        list.push({
          orderId: ord.id,
          orderNumber: ord.order_number,
          branchId: ord.branch_id,
          branchName: ord.branch_name || 'الفرع',
          customerName: ord.customer_name,
          customerPhone: ord.customer_phone,
          pharmacistName: ord.order_receiver_name || ord.responsible_pharmacist || 'صيدلي الفرع',
          pharmacistCode: ord.order_receiver_code,
          itemId: it.id,
          medicationName: it.medicationName || it.medication_name,
          quantity: it.quantity || 1,
          unitType: it.unitType || it.unit_type || 'علبة',
          unitPrice: it.unitPrice || it.unit_price || 0,
          itemType: itType,
          itemStatus: isRestocked
            ? 'restocked'
            : isUnavailable
            ? 'unavailable_in_market'
            : isAvailable
            ? (it.itemStatus || 'available_by_procurement')
            : isPending
            ? 'pending'
            : (it.itemStatus || it.item_status || 'pending'),
          isRestocked,
          isAvailable,
          isUnavailable,
          isPending,
          isReturned,
          isCancelled,
          procurementNotes: it.procurementNotes || it.procurement_notes || (
            isRestocked
              ? 'تم إعادة توفير الصنف من المشتريات'
              : isUnavailable
              ? 'غير متوفر بالسوق المحلي حالياً'
              : isPending
              ? 'بانتظار قرار التوريد والمراجعة'
              : ''
          ),
          procurementRepliedBy: it.procurementRepliedBy || it.procurement_replied_by || ord.procurement_replied_by || (isPending ? 'بانتظار قرار المشتريات' : 'إدارة المشتريات'),
          procurementRepliedAt: it.procurementRepliedAt || it.procurement_replied_at || ord.procurement_replied_at || ord.created_at,
          createdAt: ord.created_at,
          supplierName: it.supplier_name || it.supplierName || (
            isRestocked
              ? 'إدارة المشتريات والتوريدات'
              : isUnavailable
              ? 'عجز سوقي شامل'
              : isPending
              ? 'قيد التحديد'
              : 'المخزن / مورد معتمد'
          )
        });
      });
    });

    // دمج النواقص التي أُعيد توفرها من جدول outstock_deficiencies التي لم ترتبط مباشرة ببند في orders
    restockedItemsList.forEach((def) => {
      if (def.original_item_id && seenOrderItemIds.has(def.original_item_id)) {
        return;
      }
      const itType = def.item_type || 'medication';
      if (categoryScope && itType !== categoryScope) {
        return;
      }

      list.push({
        orderId: def.original_order_id || def.id,
        orderNumber: def.order_number || '—',
        branchId: def.branch_id,
        branchName: def.branch_name || 'الفرع',
        customerName: def.customer_name,
        customerPhone: def.customer_phone,
        pharmacistName: def.responsible_pharmacist || 'صيدلي الفرع',
        pharmacistCode: null,
        itemId: def.id,
        medicationName: def.medication_name,
        quantity: def.requested_quantity || 1,
        unitType: def.unit_type || 'علبة',
        unitPrice: 0,
        itemType: itType,
        itemStatus: 'restocked',
        isRestocked: true,
        isAvailable: false,
        isUnavailable: false,
        isPending: false,
        isReturned: false,
        isCancelled: false,
        procurementNotes: def.contact_notes || 'تم إعادة توفير الصنف من إدارة المشتريات',
        procurementRepliedBy: def.contacted_by || 'إدارة المشتريات',
        procurementRepliedAt: def.restocked_at || def.updated_at || def.created_at,
        createdAt: def.created_at,
        supplierName: 'إدارة المشتريات والتوريدات'
      });
    });

    // دمج أصناف العجز السوقي والنواقص المعلقة المسجلة في جدول outstock_deficiencies
    const seenUnavailableKeys = new Set(
      list.filter(x => x.isUnavailable).map(x => `${String(x.branchId || '')}_${String(x.medicationName || '').trim().toLowerCase()}`)
    );

    unavailableItemsList.forEach((un) => {
      const itType = un.item_type || 'medication';
      if (categoryScope && itType !== categoryScope) return;

      const shortageKey = `${String(un.branch_id || '')}_${String(un.medication_name || '').trim().toLowerCase()}`;
      if (seenUnavailableKeys.has(shortageKey)) return;
      seenUnavailableKeys.add(shortageKey);

      list.push({
        orderId: un.waiting_customers?.[0]?.deficiencyId || `shortage_${un.medication_name}`,
        orderNumber: '—',
        branchId: un.branch_id,
        branchName: un.branch_name || 'كافة الفروع',
        customerName: un.waiting_customers?.[0]?.customerName || (un.customers_waiting_count > 0 ? `${un.customers_waiting_count} عملاء بالانتظار` : 'عجز فرع / نواقص سوق'),
        customerPhone: un.waiting_customers?.[0]?.customerPhone || '',
        pharmacistName: 'صيدلي الفرع',
        pharmacistCode: null,
        itemId: un.waiting_customers?.[0]?.deficiencyId || `shortage_${un.medication_name}`,
        medicationName: un.medication_name,
        quantity: un.total_wanted_qty || 1,
        unitType: un.unit_type || 'علبة',
        unitPrice: 0,
        itemType: itType,
        itemStatus: 'unavailable_in_market',
        isRestocked: false,
        isAvailable: false,
        isUnavailable: true,
        isPending: false,
        isReturned: false,
        isCancelled: false,
        procurementNotes: un.notes || (un.waiting_customers?.map(c => c.notes).filter(Boolean).join(' | ') || 'غير متوفر بالسوق المحلي (عجز سوقي)'),
        procurementRepliedBy: 'إدارة المشتريات والتوريدات',
        procurementRepliedAt: un.created_at,
        createdAt: un.created_at,
        supplierName: 'عجز سوقي شامل'
      });
    });

    return list;
  }, [orders, restockedItemsList, unavailableItemsList, categoryScope]);

  // تطبيق الفلاتر بدقة
  const filteredItems = useMemo(() => {
    const today = new Date();
    const todayStr = today.toISOString().slice(0, 10);

    return respondedItems.filter((item) => {
      // فلتر الفرع
      if (selectedBranch !== 'all' && item.branchId !== selectedBranch && item.branchId !== 'all') return false;

      // فلتر القرار والحالة
      if (selectedDecision === 'available') {
        if (!item.isAvailable) return false;
      } else if (selectedDecision === 'unavailable') {
        if (!item.isUnavailable) return false;
      } else if (selectedDecision === 'pending') {
        if (!item.isPending) return false;
      } else if (selectedDecision === 'restocked') {
        if (!item.isRestocked) return false;
      }

      // فلتر التاريخ
      const itemDateStr = (item.procurementRepliedAt || item.createdAt || '').slice(0, 10);
      if (itemDateStr) {
        if (dateRangeType === 'today' && itemDateStr !== todayStr) return false;
        if (dateRangeType === 'week') {
          const past = new Date();
          past.setDate(past.getDate() - 7);
          const pastStr = past.toISOString().slice(0, 10);
          if (itemDateStr < pastStr || itemDateStr > todayStr) return false;
        }
        if (dateRangeType === 'month') {
          const firstDay = new Date(today.getFullYear(), today.getMonth(), 1).toISOString().slice(0, 10);
          if (itemDateStr < firstDay || itemDateStr > todayStr) return false;
        }
        if (dateRangeType === 'custom') {
          if (customFromDate && itemDateStr < customFromDate) return false;
          if (customToDate && itemDateStr > customToDate) return false;
        }
      }

      // البحث
      if (searchQuery && String(searchQuery).trim()) {
        const q = String(searchQuery).trim().toLowerCase();
        const med = String(item.medicationName || '').toLowerCase();
        const ord = String(item.orderNumber || '').toLowerCase();
        const cust = String(item.customerName || '').toLowerCase();
        const resp = String(item.procurementRepliedBy || '').toLowerCase();
        const supp = String(item.supplierName || '').toLowerCase();
        const br = String(item.branchName || '').toLowerCase();

        return med.includes(q) || (showOrderNumber && ord.includes(q)) || cust.includes(q) || resp.includes(q) || supp.includes(q) || br.includes(q);
      }

      return true;
    });
  }, [respondedItems, selectedBranch, selectedDecision, dateRangeType, customFromDate, customToDate, searchQuery, showOrderNumber]);

  // إحصائيات دقيقة ومستقلة 100% لكل قرار
  const stats = useMemo(() => {
    const total = filteredItems.length;
    let fulfilled = 0;
    let unavailable = 0;
    let pending = 0;
    let restocked = 0;
    let returned = 0;
    let cancelled = 0;

    filteredItems.forEach((it) => {
      if (it.isRestocked) restocked += 1;
      else if (it.isUnavailable) unavailable += 1;
      else if (it.isAvailable) fulfilled += 1;
      else if (it.isPending) pending += 1;
      else if (it.isReturned) returned += 1;
      else if (it.isCancelled) cancelled += 1;
    });

    const fulfillmentRate = total > 0 ? Math.round(((fulfilled + restocked) / total) * 100) : 0;
    return { total, fulfilled, unavailable, pending, restocked, returned, cancelled, fulfillmentRate };
  }, [filteredItems]);

  // تصدير لملف CSV
  const handleExportCSV = () => {
    if (filteredItems.length === 0) {
      showToast?.('⚠️ لا توجد بيانات للتصدير');
      return;
    }

    const headers = [];
    if (showOrderNumber) headers.push('رقم الطلب');
    headers.push(
      'الفرع',
      'الصيدلي المحرر',
      'اسم الصنف',
      'الكمية',
      'سعر الوحدة (ج.م)',
      'قرار المشتريات',
      'مسؤول المشتريات',
      'المورد المعتمد',
      'تاريخ ووقت الرد',
      'ملاحظات المشتريات'
    );

    const rows = filteredItems.map((it) => {
      const r = [];
      if (showOrderNumber) r.push(it.orderNumber || '');
      r.push(
        `"${it.branchName}"`,
        `"${it.pharmacistName}"`,
        `"${it.medicationName}"`,
        it.quantity,
        it.unitPrice,
        `"${it.isRestocked ? 'أُعيد توافره' : (it.isUnavailable ? 'عجز سوقي' : (it.isAvailable ? 'تم التوفير بنجاح' : (it.isPending ? 'قيد الانتظار' : 'معلق')))}"`,
        `"${it.procurementRepliedBy}"`,
        `"${it.supplierName}"`,
        `"${it.procurementRepliedAt ? new Date(it.procurementRepliedAt).toLocaleString('ar-EG') : ''}"`,
        `"${it.procurementNotes || ''}"`
      );
      return r;
    });

    const csvContent = '\uFEFF' + [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.setAttribute('href', url);
    link.setAttribute('download', `${pageTitle.replace(/[\s/\\:*?"<>|]/g, '_')}_${new Date().toISOString().slice(0, 10)}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px', width: '100%' }}>
      {/* ── بطاقات الإحصائيات المركزية (مفصولة ومستقلة 100%) ── */}
      <div className="outstock-stats-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))' }}>
        {/* 1. إجمالي الأصناف */}
        <div className="outstock-stat-card">
          <div className="outstock-stat-info">
            <p>إجمالي الأصناف المسجلة</p>
            <h3 style={{ color: '#0f766e' }}>{stats.total} صنف</h3>
          </div>
          <div className="outstock-stat-icon" style={{ background: '#ccfbf1', color: '#0f766e' }}>
            <Package size={22} />
          </div>
        </div>

        {/* 2. تم التوفير بنجاح */}
        <div className="outstock-stat-card">
          <div className="outstock-stat-info">
            <p>أصناف تم توفيرها (Available)</p>
            <h3 style={{ color: '#16a34a' }}>{stats.fulfilled} صنف</h3>
          </div>
          <div className="outstock-stat-icon" style={{ background: '#dcfce7', color: '#16a34a' }}>
            <CheckCircle2 size={22} />
          </div>
        </div>

        {/* 3. عجز سوقي غير متوفر */}
        <div className="outstock-stat-card">
          <div className="outstock-stat-info">
            <p>أصناف غير متوفرة (عجز سوقي)</p>
            <h3 style={{ color: '#dc2626' }}>{stats.unavailable} صنف</h3>
          </div>
          <div className="outstock-stat-icon" style={{ background: '#fee2e2', color: '#dc2626' }}>
            <XCircle size={22} />
          </div>
        </div>

        {/* 4. بطاقة مستقلة: أصناف تم إعادة توافرها */}
        <div className="outstock-stat-card">
          <div className="outstock-stat-info">
            <p>أصناف أُعيد توافرها (Restocked)</p>
            <h3 style={{ color: '#059669' }}>{stats.restocked} صنف</h3>
          </div>
          <div className="outstock-stat-icon" style={{ background: '#ecfdf5', color: '#059669' }}>
            <RefreshCw size={22} />
          </div>
        </div>

        {/* 5. بطاقة مستقلة: أصناف قيد الانتظار والمراجعة */}
        <div className="outstock-stat-card">
          <div className="outstock-stat-info">
            <p>أصناف قيد الانتظار (Pending)</p>
            <h3 style={{ color: '#d97706' }}>{stats.pending} صنف</h3>
          </div>
          <div className="outstock-stat-icon" style={{ background: '#fef3c7', color: '#d97706' }}>
            <Clock size={22} />
          </div>
        </div>
      </div>

      {/* ── شريط الفلاتر والبحث ── */}
      <div className="outstock-card" style={{ padding: '16px' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flex: 1, minWidth: '320px', flexWrap: 'wrap' }}>
            <div className="outstock-search-bar" style={{ flex: '1 1 240px' }}>
              <Search size={16} className="outstock-search-icon" />
              <input
                type="text"
                placeholder={showOrderNumber ? "ابحث باسم الصنف، رقم الطلب، الفرع، أو مسؤول المشتريات..." : "ابحث باسم الصنف، الفرع، العميل، أو مسؤول المشتريات..."}
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="outstock-search-input"
              />
            </div>

            {/* فلتر الفرع */}
            <select
              value={selectedBranch}
              onChange={(e) => setSelectedBranch(e.target.value)}
              className="outstock-form-select"
              style={{ minWidth: '150px', height: '40px' }}
            >
              <option value="all">🏢 جميع الفروع ({branches.length})</option>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>{b.name}</option>
              ))}
            </select>

            {/* فلتر قرار المشتريات والحالة */}
            <select
              value={selectedDecision}
              onChange={(e) => setSelectedDecision(e.target.value)}
              className="outstock-form-select"
              style={{ minWidth: '200px', height: '40px', fontWeight: 600 }}
            >
              <option value="all">كافة قرارات وحالات الأصناف ({stats.total})</option>
              <option value="available">تم التوفير بنجاح ✅ ({stats.fulfilled})</option>
              <option value="unavailable">عجز سوقي غير متوفر ❌ ({stats.unavailable})</option>
              <option value="restocked">أصناف تم إعادة توافرها 🔄 ({stats.restocked})</option>
              <option value="pending">قيد الانتظار والمراجعة ⏳ ({stats.pending})</option>
            </select>

            {/* فلتر التاريخ */}
            <select
              value={dateRangeType}
              onChange={(e) => setDateRangeType(e.target.value)}
              className="outstock-form-select"
              style={{ minWidth: '130px', height: '40px' }}
            >
              <option value="all">كل الأوقات</option>
              <option value="month">الشهر الحالي</option>
              <option value="week">آخر 7 أيام</option>
              <option value="today">اليوم</option>
              <option value="custom">نطاق مخصص...</option>
            </select>

            {dateRangeType === 'custom' && (
              <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                <input
                  type="date"
                  value={customFromDate}
                  onChange={(e) => setCustomFromDate(e.target.value)}
                  className="outstock-form-input"
                  style={{ height: '40px', fontSize: '12px' }}
                />
                <span style={{ fontSize: '12px' }}>إلى</span>
                <input
                  type="date"
                  value={customToDate}
                  onChange={(e) => setCustomToDate(e.target.value)}
                  className="outstock-form-input"
                  style={{ height: '40px', fontSize: '12px' }}
                />
              </div>
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <button
              type="button"
              className="outstock-btn outstock-btn-secondary"
              onClick={fetchData}
              title="تحديث البيانات"
            >
              <RefreshCw size={14} className={isLoading ? 'outstock-spin' : ''} />
              <span>تحديث</span>
            </button>

            <button
              type="button"
              className="outstock-btn outstock-btn-secondary"
              onClick={handleExportCSV}
              style={{ display: 'flex', alignItems: 'center', gap: '5px' }}
              title="تصدير لملف Excel"
            >
              <FileSpreadsheet size={15} color="#16a34a" />
              <span>تصدير Excel</span>
            </button>
          </div>
        </div>
      </div>

      {/* ── جدول كشف ردود وأرشيف الأصناف ── */}
      <div className="outstock-card">
        <div className="outstock-card-header">
          <h3 className="outstock-card-title">
            <span>{pageTitle}</span>
            <span style={{ fontSize: '13px', color: '#0d9488', fontWeight: 'bold' }}>
              ({filteredItems.length} صنف مسجل)
            </span>
          </h3>
        </div>

        {isLoading ? (
          <div style={{ textAlign: 'center', padding: '50px', color: '#64748b' }}>
            <RefreshCw size={24} className="outstock-spin" style={{ margin: '0 auto 12px auto' }} />
            <p>جاري استرجاع سجلات وقرارات المشتريات والأصناف...</p>
          </div>
        ) : filteredItems.length === 0 ? (
          <div style={{ textAlign: 'center', padding: '50px', color: '#64748b' }}>
            <CheckCircle2 size={36} style={{ opacity: 0.3, margin: '0 auto 10px auto' }} />
            <p style={{ fontWeight: 'bold' }}>لا توجد أصناف تطابق خيارات الفلترة المحددة</p>
          </div>
        ) : (
          <div className="outstock-table-wrap">
            <table className="outstock-table">
              <thead>
                <tr>
                  {showOrderNumber && <th>رقم الطلب</th>}
                  <th>الفرع الطالب</th>
                  <th>اسم الصنف</th>
                  <th>الكمية</th>
                  <th>السعر</th>
                  <th>قرار المشتريات والحالة</th>
                  <th>مسؤول المشتريات</th>
                  <th>المورد المعتمد</th>
                  <th>تاريخ ووقت الرد</th>
                  <th>ملاحظات المشتريات</th>
                </tr>
              </thead>
              <tbody>
                {filteredItems.map((it, idx) => {
                  return (
                    <tr key={idx}>
                      {showOrderNumber && (
                        <td>
                          <strong style={{ color: '#0f172a' }}>{it.orderNumber || '—'}</strong>
                        </td>
                      )}

                      <td>
                        <span style={{ fontWeight: 'bold', color: '#0f766e' }}>
                          {it.branchName}
                        </span>
                      </td>

                      <td>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                          {(() => {
                            const typeMeta = getOutstockItemTypeMeta(it.itemType || it.item_type);
                            return (
                              <span style={{
                                fontSize: '10.5px',
                                background: typeMeta.bgStrong,
                                color: typeMeta.darkText,
                                padding: '1px 5px',
                                borderRadius: '4px',
                                fontWeight: 'bold'
                              }}>
                                {typeMeta.badgeLabel}
                              </span>
                            );
                          })()}
                          <strong style={{ color: '#0f172a' }}>{it.medicationName}</strong>
                        </div>
                      </td>

                      <td>
                        <strong>{it.quantity}</strong> {it.unitType}
                      </td>

                      <td>
                        <span style={{ fontWeight: 'bold', color: '#0284c7' }}>
                          {parseFloat(it.unitPrice || 0).toFixed(2)} ج.م
                        </span>
                      </td>

                      <td>
                        {it.isRestocked ? (
                          <span
                            className="outstock-badge"
                            style={{
                              background: '#ecfdf5',
                              color: '#047857',
                              border: '1px solid #a7f3d0',
                              fontWeight: 800,
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '4px'
                            }}
                          >
                            <RefreshCw size={11} /> تم إعادة توافره 🔄
                          </span>
                        ) : it.isUnavailable ? (
                          <span className="outstock-badge danger" style={{ fontWeight: 800 }}>
                            عجز سوقي غير متوفر ❌
                          </span>
                        ) : it.isAvailable ? (
                          <span className="outstock-badge success" style={{ fontWeight: 800 }}>
                            تم التوفير بنجاح ✅
                          </span>
                        ) : it.isPending ? (
                          <span
                            className="outstock-badge"
                            style={{
                              background: '#fef3c7',
                              color: '#b45309',
                              border: '1px solid #fde68a',
                              fontWeight: 800,
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '4px'
                            }}
                          >
                            <Clock size={11} /> قيد الانتظار ⏳
                          </span>
                        ) : it.isReturned ? (
                          <span className="outstock-badge" style={{ background: '#f1f5f9', color: '#475569', fontWeight: 800 }}>
                            مرتجع ↩️
                          </span>
                        ) : it.isCancelled ? (
                          <span className="outstock-badge" style={{ background: '#f8fafc', color: '#94a3b8', fontWeight: 800 }}>
                            ملغي 🚫
                          </span>
                        ) : (
                          <span className="outstock-badge info" style={{ fontWeight: 800 }}>
                            {it.itemStatus || 'معلق'}
                          </span>
                        )}
                      </td>

                      <td>
                        <span style={{ fontWeight: 'bold', color: '#334155' }}>
                          {it.procurementRepliedBy}
                        </span>
                      </td>

                      <td>
                        <span style={{ fontSize: '12px', color: '#475569', display: 'inline-flex', alignItems: 'center', gap: '3px' }}>
                          <Truck size={11} /> {it.supplierName}
                        </span>
                      </td>

                      <td>
                        <span style={{ fontSize: '11.5px', color: '#64748b' }}>
                          {it.procurementRepliedAt ? new Date(it.procurementRepliedAt).toLocaleString('ar-EG', { dateStyle: 'short', timeStyle: 'short' }) : '—'}
                        </span>
                      </td>

                      <td>
                        <span style={{ fontSize: '12px', color: '#64748b' }}>
                          {it.procurementNotes || '—'}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
