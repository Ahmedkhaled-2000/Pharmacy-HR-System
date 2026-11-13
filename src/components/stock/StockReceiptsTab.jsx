import React, { useState, useRef, useEffect, useCallback } from 'react';
import {
  FilePlus,
  Plus,
  Trash2,
  Save,
  CheckCircle2,
  Calendar,
  Building,
  DollarSign,
  Search,
  Warehouse,
  Barcode,
  Sparkles,
  Percent,
  Gift,
  HelpCircle,
  TrendingUp,
  Receipt,
  Tag,
  FileSpreadsheet,
  PackageCheck,
  AlertCircle,
  Check,
  RefreshCw
} from 'lucide-react';
import StockExcelInvoiceImportModal from './StockExcelInvoiceImportModal';
import AiInvoiceScannerModal from './AiInvoiceScannerModal';
import { outstockGetOrderReceipts } from '../../utils/outstockApiClient';
import { stockSearchMedications } from '../../utils/stockApiClient';

export default function StockReceiptsTab({
  locations = [],
  suppliers = [],
  medications = [],
  onSaveReceipt,
  isLoading = false
}) {
  const [locationId, setLocationId] = useState('');
  const [supplierId, setSupplierId] = useState('');
  const [invoiceNumber, setInvoiceNumber] = useState('');
  const [invoiceDate, setInvoiceDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [notes, setNotes] = useState('');

  // استيراد الإكسيل
  const [isImportModalOpen, setIsImportModalOpen] = useState(false);
  // فحص الفاتورة بالذكاء الاصطناعي
  const [isAiScannerOpen, setIsAiScannerOpen] = useState(false);

  // ── ربط استلام الطلبيات والملء التلقائي الذكي ──
  const [supplierOrders, setSupplierOrders] = useState([]);
  const [isLoadingOrders, setIsLoadingOrders] = useState(false);
  const [selectedOrderId, setSelectedOrderId] = useState('');
  const [activeOrderBaseline, setActiveOrderBaseline] = useState(null);

  // ── محرك البحث الدوائي الذكي (30,000 صنف) ──
  const [searchResults, setSearchResults] = useState([]);
  const [isSearchingMed, setIsSearchingMed] = useState(false);

  // مسح الباركود السريع
  const [barcodeInput, setBarcodeInput] = useState('');
  const barcodeInputRef = useRef(null);

  // بنود الفاتورة المدعمة بالبونص وحسابات فارمافلاي الدقيقة
  const [items, setItems] = useState([
    {
      medication_id: '',
      med_name: '',
      barcode: '',
      batch_number: '',
      expiry_date: '',
      quantity: 10,
      bonus_quantity: 0,
      public_price: 0,
      buying_price: 0,
      discount_percent: 25,
      net_unit_cost: 0,
      total_cost: 0,
      profit_margin: 0
    }
  ]);

  // ── البحث في الأصناف والسطر النشط للبحث ──
  const [searchMedQuery, setSearchMedQuery] = useState('');
  const [activeItemIndexForSearch, setActiveItemIndexForSearch] = useState(null);

  // ── استرجاع طلبيات المورد المستلمة فور اختيار الشركة الموردة ──
  useEffect(() => {
    if (!supplierId) {
      setSupplierOrders([]);
      setSelectedOrderId('');
      setActiveOrderBaseline(null);
      return;
    }

    let isMounted = true;
    setIsLoadingOrders(true);
    outstockGetOrderReceipts({ supplierId })
      .then((res) => {
        if (!isMounted) return;
        const orders = res?.orderReceipts || res?.receipts || (Array.isArray(res) ? res : []);
        setSupplierOrders(orders);
      })
      .catch((err) => {
        console.warn('[Supplier Orders Fetch Error]:', err);
        if (isMounted) setSupplierOrders([]);
      })
      .finally(() => {
        if (isMounted) setIsLoadingOrders(false);
      });

    return () => {
      isMounted = false;
    };
  }, [supplierId]);

  // ── تطبيق الملء التلقائي الذكي من الطلبية المستلمة ──
  const handleApplyOrderAutoFill = (orderToApply) => {
    const order = orderToApply || supplierOrders.find((o) => String(o.id) === String(selectedOrderId));
    if (!order) return;

    if (order.invoice_number) {
      setInvoiceNumber(order.invoice_number);
    }
    if (order.receipt_date) {
      setInvoiceDate(String(order.receipt_date).slice(0, 10));
    }
    if (order.notes && !notes) {
      setNotes(`مطابقة استلام طلبية #${order.id.slice(0, 8)}: ${order.notes}`);
    }

    const orderItems = Array.isArray(order.items) ? order.items : [];
    if (orderItems.length > 0) {
      const mappedRows = orderItems.map((itm) => {
        const pub = parseFloat(itm.public_price || 0);
        const buy = parseFloat(itm.buying_price || (pub > 0 ? pub * 0.75 : 0));
        return calculateRowValues({
          medication_id: itm.medication_id || itm.id || '',
          med_name: itm.medication_name || itm.trade_name_en || 'صنف مستلم',
          barcode: itm.barcode || '',
          batch_number: itm.batch_number || '',
          expiry_date: itm.expiry_date ? String(itm.expiry_date).slice(0, 10) : '',
          quantity: parseFloat(itm.quantity_received || itm.quantity || 1),
          bonus_quantity: parseFloat(itm.bonus_quantity || 0),
          public_price: pub,
          buying_price: buy,
          discount_percent: itm.discount_percent !== undefined ? parseFloat(itm.discount_percent) : 25
        });
      });

      setItems(mappedRows);
      setActiveOrderBaseline(order);
    }
  };

  // ── صمام الأمان والإنذار اللحظي للبنود مقارنة بالطلبية المستلمة ──
  const getItemAuditStatus = (it) => {
    if (!activeOrderBaseline || !Array.isArray(activeOrderBaseline.items) || activeOrderBaseline.items.length === 0) {
      return null;
    }

    const itName = (it.med_name || '').trim().toLowerCase();
    const itBar = (it.barcode || '').trim().toLowerCase();
    if (!itName && !itBar) return null;

    const matchInOrder = activeOrderBaseline.items.find((oItem) => {
      const oName = (oItem.medication_name || oItem.trade_name_en || '').trim().toLowerCase();
      const oBar = (oItem.barcode || '').trim().toLowerCase();
      if (itBar && oBar && itBar === oBar) return true;
      if (itName && oName && (itName === oName || oName.includes(itName) || itName.includes(oName))) return true;
      return false;
    });

    if (!matchInOrder) {
      return {
        status: 'extra',
        message: '⚠️ صنف إضافي غير وارد بإذن الاستلام'
      };
    }

    const expectedQty = parseFloat(matchInOrder.quantity_received || matchInOrder.quantity || 0);
    const currentQty = parseFloat(it.quantity || 0);

    if (currentQty !== expectedQty) {
      return {
        status: 'qty_mismatch',
        expectedQty,
        currentQty,
        message: `⚠️ الكمية المدخلة (${currentQty}) تختلف عن المستلم بالطلبية (${expectedQty})`
      };
    }

    return {
      status: 'matched',
      expectedQty,
      currentQty,
      message: '✅ مطابق لإذن الاستلام'
    };
  };

  // ── محرك البحث الدوائي المركزي الفوري (30,000 صنف) ──
  useEffect(() => {
    const query = searchMedQuery.trim();
    if (query.length < 3) {
      setSearchResults([]);
      setIsSearchingMed(false);
      return;
    }

    setIsSearchingMed(true);
    const timer = setTimeout(async () => {
      try {
        const res = await stockSearchMedications({ q: query, locationId });
        const fetchedMeds = res?.medications || [];

        // قائمة أصناف الطلبية المستلمة المرجعية لرفع أولويتها في رأس البحث (Priority Hoisting)
        const orderItems = activeOrderBaseline?.items || [];

        const sorted = [...fetchedMeds].sort((a, b) => {
          const aInOrder = orderItems.some((o) =>
            (o.barcode && o.barcode === (a.barcode || a.gtin_barcode)) ||
            (o.medication_name && a.trade_name_ar && o.medication_name.includes(a.trade_name_ar)) ||
            (o.medication_name && a.trade_name_en && o.medication_name.toLowerCase().includes(a.trade_name_en.toLowerCase()))
          );
          const bInOrder = orderItems.some((o) =>
            (o.barcode && o.barcode === (b.barcode || b.gtin_barcode)) ||
            (o.medication_name && b.trade_name_ar && o.medication_name.includes(b.trade_name_ar)) ||
            (o.medication_name && b.trade_name_en && o.medication_name.toLowerCase().includes(b.trade_name_en.toLowerCase()))
          );
          if (aInOrder && !bInOrder) return -1;
          if (!aInOrder && bInOrder) return 1;
          return 0;
        });

        setSearchResults(sorted);
      } catch (err) {
        console.warn('[Medication Central Search Error]:', err);
      } finally {
        setIsSearchingMed(false);
      }
    }, 180);

    return () => clearTimeout(timer);
  }, [searchMedQuery, activeOrderBaseline, locationId]);

  // حساب الحقول الرياضية لكل سطر تلقائياً وفق معادلة فارمافلاي المحاسبية
  const calculateRowValues = (row) => {
    const qty = parseFloat(row.quantity || 0);
    const bonus = parseFloat(row.bonus_quantity || 0);
    const buyPrice = parseFloat(row.buying_price || 0);
    const pubPrice = parseFloat(row.public_price || 0);
    const disc = parseFloat(row.discount_percent || 0);

    // إجمالي الفاتورة للسطر قبل الخصم (يحسب فقط على الكمية المدفوعة)
    const grossCost = qty * buyPrice;
    // صافي المبلغ المطلوب دفعه للمورد عن هذا السطر بعد الخصم التجاري
    const lineNetPayable = grossCost * (1 - disc / 100);

    // إجمالي عدد العبوات الفعلية المستلمة في المخزن (المدفوع + المجاني)
    const totalPacks = qty + bonus;

    // صافي تكلفة العبوة الحقيقية بعد توزيع البونص والخصم
    const netCostPerPack = totalPacks > 0 ? (lineNetPayable / totalPacks) : (buyPrice * (1 - disc / 100));

    // نسبة هامش ربح الصيدلية المتوقعة
    const margin = pubPrice > 0 ? (((pubPrice - netCostPerPack) / pubPrice) * 100) : 0;

    return {
      ...row,
      total_cost: parseFloat(lineNetPayable.toFixed(2)),
      net_unit_cost: parseFloat(netCostPerPack.toFixed(2)),
      profit_margin: parseFloat(margin.toFixed(1))
    };
  };

  const handleAddItemRow = (preset = {}) => {
    const newRow = calculateRowValues({
      medication_id: preset.id || '',
      med_name: preset.tradeNameAr || preset.name_ar || preset.trade_name_ar || '',
      barcode: preset.barcode || '',
      batch_number: preset.batch_number || '',
      expiry_date: preset.expiry_date || '',
      quantity: preset.quantity || 10,
      bonus_quantity: preset.bonus_quantity || 0,
      public_price: parseFloat(preset.publicPrice || preset.public_price || 0),
      buying_price: parseFloat(preset.costPrice || preset.cost_price || (preset.publicPrice ? preset.publicPrice * 0.75 : 0)),
      discount_percent: preset.discount_percent !== undefined ? preset.discount_percent : 25
    });

    setItems((prev) => [...prev, newRow]);
  };

  // استيراد بنود الإكسيل ومطابقتها
  const handleImportItemsFromExcel = (newItems) => {
    const formattedRows = newItems.map(calculateRowValues);
    setItems((prev) => {
      const isFirstRowEmpty = prev.length === 1 && !prev[0].medication_id && (!prev[0].med_name || prev[0].med_name === '');
      return isFirstRowEmpty ? formattedRows : [...prev, ...formattedRows];
    });
  };

  const handleApplyInvoiceMeta = (meta) => {
    if (meta.invoiceNumber && !invoiceNumber) {
      setInvoiceNumber(meta.invoiceNumber);
    }
  };

  // تطبيق بيانات الفاتورة المستخرجة بالذكاء الاصطناعي
  const handleApplyAiExtractedItems = (header, extractedItems) => {
    if (header.supplierId) {
      setSupplierId(header.supplierId);
    } else if (header.supplierName && suppliers.length > 0) {
      const match = suppliers.find(s => s.name?.toLowerCase().includes(header.supplierName.toLowerCase()));
      if (match) setSupplierId(match.id);
    }
    if (header.invoiceNumber) setInvoiceNumber(header.invoiceNumber);
    if (header.invoiceDate) setInvoiceDate(header.invoiceDate);

    const convertedRows = extractedItems.map(it => {
      return calculateRowValues({
        medication_id: it.medication_id || '',
        med_name: it.tradeName || '',
        barcode: it.barcode || '',
        batch_number: it.batchNumber || '',
        expiry_date: it.expiryDate || '',
        quantity: it.quantity || 1,
        bonus_quantity: it.bonusQuantity || 0,
        public_price: it.publicPrice || 0,
        buying_price: it.buyingPrice || (it.publicPrice ? it.publicPrice * 0.75 : 0),
        discount_percent: it.discountPercent !== undefined ? it.discountPercent : 25
      });
    });

    setItems((prev) => {
      const isFirstRowEmpty = prev.length === 1 && !prev[0].medication_id && (!prev[0].med_name || prev[0].med_name === '');
      return isFirstRowEmpty ? convertedRows : [...prev, ...convertedRows];
    });
  };

  const handleRemoveItemRow = (idx) => {
    if (items.length <= 1) return;
    setItems((prev) => prev.filter((_, i) => i !== idx));
  };

  const handleItemChange = (idx, field, value) => {
    setItems((prev) => {
      const updated = [...prev];
      const cur = { ...updated[idx], [field]: value };
      updated[idx] = calculateRowValues(cur);
      return updated;
    });
  };

  const handleSelectMedication = (idx, med) => {
    setItems((prev) => {
      const updated = [...prev];
      const pub = parseFloat(med.public_price || med.publicPrice || 0);
      const cost = parseFloat(med.cost_price || med.costPrice || (pub > 0 ? pub * 0.75 : 0));
      const tradeName = med.trade_name_ar || med.tradeNameAr || med.trade_name_en || med.tradeNameEn || med.name_ar || 'صنف دوائي';
      const barcode = med.barcode || med.gtin_barcode || '';

      // فحص ما إذا كان الصنف جزءاً من إذن الاستلام المرجعي الحالي لنقل التشغيلة والصلاحية والكمية
      let batchNumber = updated[idx]?.batch_number || '';
      let expiryDate = updated[idx]?.expiry_date || '';
      let qty = updated[idx]?.quantity || 10;
      let bonus = updated[idx]?.bonus_quantity || 0;

      if (activeOrderBaseline?.items) {
        const orderMatch = activeOrderBaseline.items.find(
          (o) =>
            (barcode && o.barcode === barcode) ||
            (o.medication_name && (o.medication_name === tradeName || tradeName.includes(o.medication_name)))
        );
        if (orderMatch) {
          if (orderMatch.batch_number) batchNumber = orderMatch.batch_number;
          if (orderMatch.expiry_date) expiryDate = String(orderMatch.expiry_date).slice(0, 10);
          if (orderMatch.quantity_received || orderMatch.quantity) {
            qty = parseFloat(orderMatch.quantity_received || orderMatch.quantity);
          }
          if (orderMatch.bonus_quantity) {
            bonus = parseFloat(orderMatch.bonus_quantity);
          }
        }
      }

      const cur = {
        ...updated[idx],
        medication_id: med.id,
        med_name: tradeName,
        barcode: barcode,
        batch_number: batchNumber,
        expiry_date: expiryDate,
        quantity: qty,
        bonus_quantity: bonus,
        public_price: pub,
        buying_price: cost
      };
      updated[idx] = calculateRowValues(cur);
      return updated;
    });
    setActiveItemIndexForSearch(null);
    setSearchMedQuery('');
    setSearchResults([]);
  };

  // المسح السريع بالباركود
  const handleBarcodeSubmit = (e) => {
    e.preventDefault();
    const cleanBar = barcodeInput.trim();
    if (!cleanBar) return;

    // محاولة استخراج الباركود العادي أو الـ DataMatrix
    let targetBarcode = cleanBar;
    let extractedExpiry = '';
    let extractedBatch = '';

    // تحليل كود GS1 DataMatrix المصري إن وجد
    if (cleanBar.startsWith('01') && cleanBar.length > 16) {
      targetBarcode = cleanBar.substring(2, 16);
      if (cleanBar.includes('17')) {
        const expIdx = cleanBar.indexOf('17');
        const rawDate = cleanBar.substring(expIdx + 2, expIdx + 8);
        if (rawDate.length === 6) {
          extractedExpiry = `20${rawDate.substring(0, 2)}-${rawDate.substring(2, 4)}-${rawDate.substring(4, 6)}`;
        }
      }
      if (cleanBar.includes('10')) {
        const batchIdx = cleanBar.indexOf('10');
        extractedBatch = cleanBar.substring(batchIdx + 2, batchIdx + 12);
      }
    }

    const matchedMed = medications.find(
      (m) => (m.barcode && m.barcode === targetBarcode) ||
             (m.tradeNameEn && m.tradeNameEn.toLowerCase() === cleanBar.toLowerCase())
    );

    if (matchedMed) {
      handleAddItemRow({
        ...matchedMed,
        batch_number: extractedBatch || '',
        expiry_date: extractedExpiry || ''
      });
      setBarcodeInput('');
    } else {
      alert(`⚠️ لم يتم العثور على صنف بالباركود: ${cleanBar}`);
    }
  };

  // الإجماليات العامة لفاتورة الاستلام
  const invoiceGrossTotal = items.reduce(
    (sum, it) => sum + (parseFloat(it.quantity || 0) * parseFloat(it.buying_price || 0)),
    0
  );
  const invoiceTotalPublicValue = items.reduce(
    (sum, it) => sum + ((parseFloat(it.quantity || 0) + parseFloat(it.bonus_quantity || 0)) * parseFloat(it.public_price || 0)),
    0
  );
  const invoiceNetTotal = items.reduce((sum, it) => sum + (parseFloat(it.total_cost || 0)), 0);
  const invoiceTotalDiscount = invoiceGrossTotal - invoiceNetTotal;
  const invoiceTotalProfit = invoiceTotalPublicValue - invoiceNetTotal;
  const invoiceProfitMargin = invoiceTotalPublicValue > 0 ? ((invoiceTotalProfit / invoiceTotalPublicValue) * 100) : 0;
  const totalReceivedPacks = items.reduce(
    (sum, it) => sum + (parseFloat(it.quantity || 0) + parseFloat(it.bonus_quantity || 0)),
    0
  );

  const handleSubmit = (e) => {
    e.preventDefault();

    if (!locationId) {
      alert('⚠️ يرجى اختيار المستودع المستلم أولاً.');
      return;
    }
    if (!invoiceNumber.trim()) {
      alert('⚠️ يرجى إدخال رقم فاتورة المورد.');
      return;
    }

    const validItems = items.filter((it) => (it.medication_id || it.med_name) && (parseFloat(it.quantity) > 0 || parseFloat(it.bonus_quantity) > 0));
    if (validItems.length === 0) {
      alert('⚠️ يرجى إضافة صنف دوائي واحد على الأقل بكمية صالحة.');
      return;
    }

    onSaveReceipt?.({
      location_id: locationId,
      supplier_id: supplierId || null,
      invoice_number: invoiceNumber.trim(),
      invoice_date: invoiceDate,
      notes: notes.trim(),
      items: validItems
    });

    // تفريغ النموذج بعد الحفظ
    setInvoiceNumber('');
    setNotes('');
    setItems([
      {
        medication_id: '',
        med_name: '',
        barcode: '',
        batch_number: '',
        expiry_date: '',
        quantity: 10,
        bonus_quantity: 0,
        public_price: 0,
        buying_price: 0,
        discount_percent: 25,
        net_unit_cost: 0,
        total_cost: 0,
        profit_margin: 0
      }
    ]);
  };

  // قائمة الأدوية المعروضة في البحث (تعتمد على الكتالوج المركزي 30,000 صنف عند كتابة >= 3 أحرف)
  const displayMeds = searchMedQuery.trim().length >= 3
    ? searchResults
    : medications
        .filter((m) => {
          if (!searchMedQuery.trim()) return false;
          const q = searchMedQuery.trim().toLowerCase();
          const ar = (m.trade_name_ar || m.tradeNameAr || m.name_ar || '').toLowerCase();
          const en = (m.trade_name_en || m.tradeNameEn || m.name_en || '').toLowerCase();
          const bar = (m.barcode || '').toLowerCase();
          return ar.includes(q) || en.includes(q) || bar.includes(q);
        })
        .slice(0, 10);

  const selectedSupplierObj = suppliers.find((s) => s.id === supplierId);

  return (
    <div className="stock-receipts-page" style={{ padding: '16px', display: 'flex', flexDirection: 'column', gap: '14px' }}>
      
      {/* ── 1. بطاقة ترويسة الفاتورة المريحة للعين (Ergonomic Invoice Header) ── */}
      <div className="stock-card" style={{ padding: '16px 20px', border: '1px solid var(--stock-border)' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '14px', flexWrap: 'wrap', gap: '10px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <div style={{ width: '36px', height: '36px', borderRadius: '8px', background: 'rgba(2, 132, 199, 0.1)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <Receipt size={20} color="#0284c7" />
            </div>
            <div>
              <h2 style={{ margin: 0, fontSize: '16px', fontWeight: 900, color: 'var(--stock-text-main)' }}>
                تسجيل واستلام فاتورة مشتريات وتوريد بضاعة (Goods Receipt Note)
              </h2>
              <span style={{ fontSize: '12px', color: 'var(--stock-text-muted)' }}>
                محرك التوريد المتطور: يدعم البونص المجاني، الخصومات المركبة، وحساب صافي التكلفة الحقيقي لكل عبوة
              </span>
            </div>
          </div>

          {selectedSupplierObj && (
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', background: 'var(--stock-surface-2)', padding: '6px 12px', borderRadius: '20px', border: '1px solid var(--stock-border)' }}>
              <Building size={14} color="#0284c7" />
              <span style={{ fontSize: '12px', fontWeight: 700, color: 'var(--stock-text-main)' }}>
                {selectedSupplierObj.name || selectedSupplierObj.trade_name}
              </span>
              <span className="stock-status-chip success" style={{ fontSize: '11px', padding: '2px 8px' }}>
                مورد معتمد
              </span>
            </div>
          )}
        </div>

        {/* شبكة الحقول الرئيسية الأربعة المتناسقة */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
            gap: '12px'
          }}
        >
          <div>
            <label className="stock-field-label">
              <Warehouse size={13} style={{ display: 'inline', marginLeft: '4px', verticalAlign: 'middle' }} />
              المستودع المستلم (إلزامي):
            </label>
            <select
              className="stock-select-filter"
              style={{ width: '100%', height: '38px', fontWeight: 700 }}
              value={locationId}
              onChange={(e) => setLocationId(e.target.value)}
              required
            >
              <option value="">-- اختر مستودع الاستلام --</option>
              {locations.map((loc) => (
                <option key={loc.id} value={loc.id}>
                  {loc.is_sub_warehouse ? `↳ ${loc.name_ar || loc.name} (فرعي)` : (loc.name || loc.name_ar)} {loc.is_central ? '⭐ (المخزن الرئيسي)' : ''}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="stock-field-label">
              <Building size={13} style={{ display: 'inline', marginLeft: '4px', verticalAlign: 'middle' }} />
              الشركة الموردة:
            </label>
            <select
              className="stock-select-filter"
              style={{ width: '100%', height: '38px', fontWeight: 700 }}
              value={supplierId}
              onChange={(e) => setSupplierId(e.target.value)}
            >
              <option value="">-- توريد مباشر / مورد عام --</option>
              {suppliers.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name || s.trade_name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="stock-field-label">
              <Receipt size={13} style={{ display: 'inline', marginLeft: '4px', verticalAlign: 'middle' }} />
              رقم فاتورة المورد (إلزامي):
            </label>
            <input
              type="text"
              className="stock-input"
              style={{ width: '100%', height: '38px', fontWeight: 700 }}
              placeholder="مثال: INV-99824 أو 84210"
              value={invoiceNumber}
              onChange={(e) => setInvoiceNumber(e.target.value)}
              required
            />
          </div>

          <div>
            <label className="stock-field-label">
              <Calendar size={13} style={{ display: 'inline', marginLeft: '4px', verticalAlign: 'middle' }} />
              تاريخ الفاتورة:
            </label>
            <input
              type="date"
              className="stock-date-input"
              style={{ width: '100%', height: '38px' }}
              value={invoiceDate}
              onChange={(e) => setInvoiceDate(e.target.value)}
            />
          </div>
        </div>

        {/* ── بطاقة ربط استلام الطلبيات والملء التلقائي الذكي للمورد ── */}
        {supplierId && (
          <div
            style={{
              marginTop: '14px',
              padding: '12px 16px',
              background: 'linear-gradient(135deg, rgba(16, 185, 129, 0.08) 0%, rgba(6, 182, 212, 0.06) 100%)',
              border: '1.5px dashed #10b981',
              borderRadius: '8px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: '12px'
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
              <div
                style={{
                  width: '36px',
                  height: '36px',
                  borderRadius: '8px',
                  background: '#dcfce7',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  border: '1px solid #bbf7d0'
                }}
              >
                <PackageCheck size={20} color="#059669" />
              </div>
              <div>
                <div style={{ fontSize: '13.5px', fontWeight: 800, color: '#065f46', display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <span>ربط استلام الطلبيات والملء التلقائي الذكي</span>
                  {activeOrderBaseline && (
                    <span className="stock-status-chip success" style={{ fontSize: '11px', padding: '1px 8px' }}>
                      إذن استلام نشط: #{activeOrderBaseline.invoice_number || activeOrderBaseline.id.slice(0, 8)}
                    </span>
                  )}
                </div>
                <div style={{ fontSize: '12px', color: '#047857', marginTop: '2px' }}>
                  {isLoadingOrders ? (
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                      <RefreshCw size={12} className="animate-spin" />
                      جاري فحص طلبيات المورد المسجلة بالمستودع...
                    </span>
                  ) : supplierOrders.length > 0 ? (
                    `تم العثور على (${supplierOrders.length}) إذن استلام بضاعة مسجل لهذا المورد. اختر طلبية لتعبئة الفاتورة والبنود والتشغيلات آلياً.`
                  ) : (
                    'لا توجد أذون استلام طلبية مسجلة لهذا المورد حالياً (يمكنك الإدخال اليدوي أو فحص صورة الفاتورة بالذكاء الاصطناعي).'
                  )}
                </div>
              </div>
            </div>

            {supplierOrders.length > 0 && (
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                <select
                  className="stock-select-filter"
                  style={{ height: '36px', fontSize: '12.5px', fontWeight: 700, borderColor: '#10b981', minWidth: '240px' }}
                  value={selectedOrderId}
                  onChange={(e) => {
                    setSelectedOrderId(e.target.value);
                    const ord = supplierOrders.find((o) => String(o.id) === String(e.target.value));
                    if (ord) handleApplyOrderAutoFill(ord);
                  }}
                >
                  <option value="">-- اختر طلبية مستلمة للمطابقة والملء --</option>
                  {supplierOrders.map((ord) => (
                    <option key={ord.id} value={ord.id}>
                      {ord.invoice_number ? `فاتورة #${ord.invoice_number}` : `إذن #${ord.id.slice(0, 8)}`} | {ord.receipt_date?.slice(0, 10)} | ({ord.items?.length || ord.total_items_count || 0} صنف)
                    </option>
                  ))}
                </select>

                <button
                  type="button"
                  className="stock-quick-action-btn primary"
                  onClick={() => handleApplyOrderAutoFill()}
                  disabled={!selectedOrderId}
                  style={{
                    height: '36px',
                    padding: '0 16px',
                    fontSize: '12.5px',
                    background: '#059669',
                    borderColor: '#059669',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '6px'
                  }}
                >
                  <Sparkles size={14} />
                  <span>تطبيق الملء التلقائي للبنود</span>
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* ── 2. شريط مسح الباركود و الـ DataMatrix الفوري ── */}
      <div className="stock-card" style={{ padding: '10px 18px', background: 'var(--stock-surface-2)', border: '1px solid var(--stock-border)' }}>
        <form onSubmit={handleBarcodeSubmit} style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: '#0284c7', fontWeight: 800, fontSize: '13px', whiteSpace: 'nowrap' }}>
            <Barcode size={18} />
            <span>مسح سريع بالباركود / DataMatrix:</span>
          </div>
          <input
            ref={barcodeInputRef}
            type="text"
            className="stock-input"
            style={{ flex: 1, height: '36px', fontSize: '13px', fontWeight: 600 }}
            placeholder="مرر قارئ الباركود هنا (يدعم أكواد هيئة الدواء 2D DataMatrix و EAN-13)..."
            value={barcodeInput}
            onChange={(e) => setBarcodeInput(e.target.value)}
          />
          <button
            type="submit"
            className="stock-quick-action-btn primary"
            style={{ height: '36px', padding: '0 16px', fontSize: '12px' }}
          >
            <span>إدراج الصنف</span>
          </button>
        </form>
      </div>

      {/* ── 3. جدول بنود الفاتورة بحسابات البونص المتقدمة ── */}
      <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
        <div className="stock-card" style={{ padding: 0, overflow: 'hidden', border: '1px solid var(--stock-border)' }}>
          <div
            style={{
              padding: '12px 18px',
              background: 'var(--stock-surface-2)',
              borderBottom: '1px solid var(--stock-border)',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center'
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span style={{ fontWeight: 800, fontSize: '14px', color: 'var(--stock-text-main)' }}>
                جدول الأصناف والتشغيلات المستلمة
              </span>
              <span className="stock-status-chip info" style={{ fontSize: '11.5px' }}>
                {items.length} أصناف • إجمالي {totalReceivedPacks} عبوة
              </span>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <button
                type="button"
                className="stock-menu-trigger-btn"
                onClick={() => setIsAiScannerOpen(true)}
                style={{
                  fontSize: '12px',
                  padding: '5px 12px',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px',
                  color: '#0284c7',
                  borderColor: '#bae6fd',
                  background: '#f0f9ff',
                  fontWeight: 700
                }}
              >
                <Sparkles size={15} color="#0284c7" />
                <span>فحص الفاتورة بالذكاء الاصطناعي ✨</span>
              </button>

              <button
                type="button"
                className="stock-menu-trigger-btn"
                onClick={() => setIsImportModalOpen(true)}
                style={{
                  fontSize: '12px',
                  padding: '5px 12px',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px',
                  color: '#059669',
                  borderColor: '#a7f3d0',
                  background: '#f0fdf4'
                }}
              >
                <FileSpreadsheet size={15} />
                <span>استيراد فاتورة إكسيل (Excel / CSV)</span>
              </button>

              <button
                type="button"
                className="stock-quick-action-btn primary"
                onClick={() => handleAddItemRow()}
                style={{ fontSize: '12px', padding: '5px 14px' }}
              >
                <Plus size={14} />
                <span>إضافة سطر صنف جديد</span>
              </button>
            </div>
          </div>

          <div className="stock-table-container">
            <table className="stock-data-table" style={{ fontSize: '12px' }}>
              <thead>
                <tr>
                  <th style={{ width: '30px' }}>#</th>
                  <th style={{ minWidth: '220px' }}>الصنف الدوائي</th>
                  <th style={{ width: '120px' }}>التشغيلة (Batch)</th>
                  <th style={{ width: '115px' }}>الصلاحية</th>
                  <th style={{ width: '80px', textAlign: 'center' }}>الكمية</th>
                  <th style={{ width: '80px', textAlign: 'center', color: '#059669' }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '3px' }}>
                      <Gift size={12} />
                      بونص
                    </span>
                  </th>
                  <th style={{ width: '90px', textAlign: 'center' }}>سعر الجمهور</th>
                  <th style={{ width: '90px', textAlign: 'center' }}>سعر الشراء</th>
                  <th style={{ width: '80px', textAlign: 'center' }}>خصم %</th>
                  <th style={{ width: '100px', textAlign: 'center', color: '#0284c7' }}>صافي التكلفة</th>
                  <th style={{ width: '110px', textAlign: 'right' }}>إجمالي السطر</th>
                  <th style={{ width: '45px', textAlign: 'center' }}>حذف</th>
                </tr>
              </thead>
              <tbody>
                {items.map((it, idx) => {
                  const audit = getItemAuditStatus(it);

                  return (
                    <tr key={idx}>
                      <td style={{ color: 'var(--stock-text-muted)', textAlign: 'center', fontWeight: 700 }}>
                        {idx + 1}
                      </td>

                      {/* الصنف الدوائي مع البحث الذكي */}
                      <td>
                        <div style={{ position: 'relative' }}>
                          <input
                            type="text"
                            className="stock-input"
                            style={{
                              width: '100%',
                              height: '32px',
                              fontSize: '12px',
                              fontWeight: 700,
                              ...(audit?.status === 'extra'
                                ? { borderColor: '#f97316', background: '#fffaf5' }
                                : audit?.status === 'qty_mismatch'
                                ? { borderColor: '#ef4444' }
                                : it.medication_id && audit?.status === 'matched'
                                ? { borderColor: '#10b981' }
                                : {})
                            }}
                            placeholder="ابحث باسم الدواء (3 حروف) أو الباركود..."
                            value={it.med_name}
                            onFocus={() => {
                              setActiveItemIndexForSearch(idx);
                              setSearchMedQuery(it.med_name || '');
                            }}
                            onChange={(e) => {
                              handleItemChange(idx, 'med_name', e.target.value);
                              setSearchMedQuery(e.target.value);
                              setActiveItemIndexForSearch(idx);
                            }}
                          />

                          {/* مؤشر وملاحظات صمام الأمان والمطابقة اللحظية */}
                          {audit && (
                            <div style={{ marginTop: '3px', fontSize: '11px', display: 'flex', alignItems: 'center', gap: '4px' }}>
                              {audit.status === 'matched' ? (
                                <span style={{ color: '#059669', fontWeight: 800 }}>✅ مطابق لإذن الاستلام</span>
                              ) : audit.status === 'extra' ? (
                                <span style={{ color: '#c2410c', background: '#fff7ed', border: '1px solid #fdba74', padding: '1px 6px', borderRadius: '4px', fontWeight: 800 }}>
                                  {audit.message}
                                </span>
                              ) : (
                                <span style={{ color: '#dc2626', background: '#fef2f2', border: '1px solid #fca5a5', padding: '1px 6px', borderRadius: '4px', fontWeight: 800 }}>
                                  {audit.message}
                                </span>
                              )}
                            </div>
                          )}

                          {/* قائمة البحث المنسدلة المرتبطة بقاعدة الأدوية المركزية */}
                          {activeItemIndexForSearch === idx && searchMedQuery.trim() && (
                            <div
                              style={{
                                position: 'absolute',
                                top: '100%',
                                right: 0,
                                left: 0,
                                background: 'var(--stock-surface)',
                                border: '1px solid var(--stock-primary)',
                                borderRadius: '8px',
                                boxShadow: 'var(--stock-shadow-lg)',
                                zIndex: 100,
                                maxHeight: '280px',
                                overflowY: 'auto'
                              }}
                            >
                              {/* شريط حالة البحث المركزي */}
                              {isSearchingMed ? (
                                <div style={{ padding: '10px 14px', fontSize: '12px', color: '#0284c7', display: 'flex', alignItems: 'center', gap: '8px', background: 'rgba(2, 132, 199, 0.05)' }}>
                                  <RefreshCw size={14} className="animate-spin" />
                                  <span>جاري البحث الفوري في كتالوج الأدوية المركزي (30,000 دواء)...</span>
                                </div>
                              ) : searchMedQuery.trim().length < 3 ? (
                                <div style={{ padding: '8px 12px', fontSize: '11.5px', color: 'var(--stock-text-muted)' }}>
                                  اكتب 3 أحرف على الأقل للبحث في الكتالوج المركزي الشامل...
                                </div>
                              ) : null}

                              {displayMeds.length === 0 && !isSearchingMed && searchMedQuery.trim().length >= 3 ? (
                                <div style={{ padding: '12px', fontSize: '12px', color: 'var(--stock-text-muted)', textAlign: 'center' }}>
                                  <div>لم يتم العثور على أدوية مطابقة لـ "{searchMedQuery}"</div>
                                  <div style={{ fontSize: '11px', color: '#0284c7', marginTop: '4px' }}>
                                    ✨ سيتم قيد وتكويد هذا الصنف تلقائياً عند حفظ الفاتورة
                                  </div>
                                </div>
                              ) : (
                                displayMeds.map((med) => {
                                  const tradeAr = med.trade_name_ar || med.tradeNameAr || med.name_ar || '';
                                  const tradeEn = med.trade_name_en || med.tradeNameEn || med.name_en || '';
                                  const bar = med.barcode || med.gtin_barcode || '';
                                  const isPriorityInOrder = activeOrderBaseline?.items?.some((o) =>
                                    (bar && (o.barcode === bar)) ||
                                    (o.medication_name && tradeAr && o.medication_name.includes(tradeAr))
                                  );

                                  return (
                                    <div
                                      key={med.id}
                                      onClick={() => handleSelectMedication(idx, med)}
                                      style={{
                                        padding: '8px 12px',
                                        borderBottom: '1px solid var(--stock-border-subtle)',
                                        cursor: 'pointer',
                                        display: 'flex',
                                        justifyContent: 'space-between',
                                        alignItems: 'center',
                                        background: isPriorityInOrder ? 'rgba(16, 185, 129, 0.08)' : undefined
                                      }}
                                      className="stock-search-dropdown-row"
                                    >
                                      <div>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                                          <span style={{ fontWeight: 800, color: 'var(--stock-text-main)' }}>
                                            {tradeAr || tradeEn}
                                          </span>
                                          {isPriorityInOrder && (
                                            <span style={{ background: '#dcfce7', color: '#047857', border: '1px solid #86efac', fontSize: '10px', padding: '1px 6px', borderRadius: '4px', fontWeight: 900 }}>
                                              📦 ضمن إذن الاستلام
                                            </span>
                                          )}
                                        </div>
                                        <div style={{ fontSize: '11px', color: 'var(--stock-text-muted)' }}>
                                          {tradeEn && tradeEn !== tradeAr ? `${tradeEn} ` : ''}
                                          {bar ? `| باركود: ${bar} ` : ''}
                                          {med.generic_name ? `| مادة: ${med.generic_name}` : ''}
                                        </div>
                                      </div>
                                      <div style={{ textAlign: 'left', fontSize: '11px', whiteSpace: 'nowrap' }}>
                                        <div style={{ color: '#059669', fontWeight: 800 }}>
                                          سعر بيع: {med.public_price || med.publicPrice || 0} ج
                                        </div>
                                        {Boolean(med.cost_price || med.costPrice) && (
                                          <div style={{ color: '#0284c7', fontSize: '10px' }}>
                                            تكلفة: {med.cost_price || med.costPrice} ج
                                          </div>
                                        )}
                                      </div>
                                    </div>
                                  );
                                })
                              )}
                            </div>
                          )}
                        </div>
                      </td>

                      {/* رقم التشغيلة */}
                      <td>
                        <input
                          type="text"
                          className="stock-input"
                          style={{ width: '100%', height: '32px', textAlign: 'center', fontFamily: 'var(--stock-font-mono)', fontWeight: 700 }}
                          placeholder="B-2026-X"
                          value={it.batch_number}
                          onChange={(e) => handleItemChange(idx, 'batch_number', e.target.value)}
                          required
                        />
                      </td>

                      {/* تاريخ الصلاحية */}
                      <td>
                        <input
                          type="date"
                          className="stock-date-input"
                          style={{ width: '100%', height: '32px', padding: '4px 6px', fontSize: '11.5px' }}
                          value={it.expiry_date}
                          onChange={(e) => handleItemChange(idx, 'expiry_date', e.target.value)}
                          required
                        />
                      </td>

                      {/* الكمية المشتراة */}
                      <td>
                        <input
                          type="number"
                          min="1"
                          step="1"
                          className="stock-input"
                          style={{
                            width: '100%',
                            height: '32px',
                            textAlign: 'center',
                            fontWeight: 800,
                            ...(audit?.status === 'qty_mismatch'
                              ? { border: '1.5px solid #ef4444', background: '#fef2f2', color: '#b91c1c' }
                              : audit?.status === 'matched'
                              ? { border: '1.5px solid #10b981' }
                              : {})
                          }}
                          value={it.quantity}
                          onChange={(e) => handleItemChange(idx, 'quantity', e.target.value)}
                          required
                        />
                        {audit?.status === 'qty_mismatch' && (
                          <div style={{ fontSize: '10px', color: '#b91c1c', fontWeight: 800, textAlign: 'center', marginTop: '2px' }}>
                            المستلم: {audit.expectedQty}
                          </div>
                        )}
                      </td>

                      {/* بونص مجاني */}
                      <td>
                        <input
                          type="number"
                          min="0"
                          step="1"
                          className="stock-input"
                          style={{ width: '100%', height: '32px', textAlign: 'center', fontWeight: 800, color: '#059669', background: 'rgba(5, 150, 105, 0.05)' }}
                          placeholder="0"
                          value={it.bonus_quantity}
                          onChange={(e) => handleItemChange(idx, 'bonus_quantity', e.target.value)}
                        />
                      </td>

                      {/* سعر الجمهور */}
                      <td>
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          className="stock-input"
                          style={{ width: '100%', height: '32px', textAlign: 'center', fontWeight: 700 }}
                          value={it.public_price}
                          onChange={(e) => handleItemChange(idx, 'public_price', e.target.value)}
                        />
                      </td>

                      {/* سعر الشراء */}
                      <td>
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          className="stock-input"
                          style={{ width: '100%', height: '32px', textAlign: 'center', fontWeight: 700 }}
                          value={it.buying_price}
                          onChange={(e) => handleItemChange(idx, 'buying_price', e.target.value)}
                          required
                        />
                      </td>

                      {/* الخصم % */}
                      <td>
                        <input
                          type="number"
                          min="0"
                          max="100"
                          step="0.1"
                          className="stock-input"
                          style={{ width: '100%', height: '32px', textAlign: 'center', fontWeight: 700 }}
                          value={it.discount_percent}
                          onChange={(e) => handleItemChange(idx, 'discount_percent', e.target.value)}
                        />
                      </td>

                      {/* صافي التكلفة الحقيقي للعبوة بعد البونص */}
                      <td style={{ textAlign: 'center' }}>
                        <span style={{ fontWeight: 800, color: '#0284c7', fontSize: '12.5px' }}>
                          {it.net_unit_cost.toFixed(2)} ج
                        </span>
                        {it.profit_margin > 0 && (
                          <div style={{ fontSize: '10px', color: '#059669', fontWeight: 700 }}>
                            ربح {it.profit_margin}%
                          </div>
                        )}
                      </td>

                      {/* إجمالي السطر المستحق */}
                      <td style={{ fontWeight: 900, color: 'var(--stock-text-main)', textAlign: 'right', fontSize: '13px' }}>
                        {it.total_cost.toFixed(2)} ج
                      </td>

                      {/* زر الحذف */}
                      <td style={{ textAlign: 'center' }}>
                        <button
                          type="button"
                          className="stock-table-row-btn"
                          onClick={() => handleRemoveItemRow(idx)}
                          disabled={items.length <= 1}
                          style={{ color: items.length > 1 ? '#ef4444' : '#94a3b8', padding: '4px 6px' }}
                        >
                          <Trash2 size={13} />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        {/* ── 4. شريط الإجماليات المالي التنفيذي الفاخر (Executive Financial Summary Dock) ── */}
        <div
          className="stock-card"
          style={{
            padding: '16px 20px',
            border: '1px solid var(--stock-border)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: '16px'
          }}
        >
          {/* كروت المؤشرات المالية الخمسة */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '20px', flexWrap: 'wrap' }}>
            <div>
              <span style={{ fontSize: '11.5px', color: 'var(--stock-text-muted)', display: 'block' }}>إجمالي سعر الجمهور:</span>
              <strong style={{ fontSize: '16px', fontWeight: 800, color: 'var(--stock-text-main)' }}>
                {invoiceTotalPublicValue.toLocaleString('ar-EG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ج
              </strong>
            </div>

            <div style={{ borderRight: '1px solid var(--stock-border)', paddingRight: '20px' }}>
              <span style={{ fontSize: '11.5px', color: 'var(--stock-text-muted)', display: 'block' }}>قبل الخصم:</span>
              <strong style={{ fontSize: '16px', fontWeight: 800, color: 'var(--stock-text-main)' }}>
                {invoiceGrossTotal.toLocaleString('ar-EG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ج
              </strong>
            </div>

            <div style={{ borderRight: '1px solid var(--stock-border)', paddingRight: '20px' }}>
              <span style={{ fontSize: '11.5px', color: '#d97706', display: 'block' }}>الخصم والتوفير المكتسب:</span>
              <strong style={{ fontSize: '16px', fontWeight: 800, color: '#d97706' }}>
                {invoiceTotalDiscount.toLocaleString('ar-EG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ج
              </strong>
            </div>

            <div style={{ borderRight: '1px solid var(--stock-border)', paddingRight: '20px' }}>
              <span style={{ fontSize: '11.5px', color: '#059669', display: 'block' }}>صافي المستحق للمورد:</span>
              <strong style={{ fontSize: '20px', fontWeight: 900, color: '#059669' }}>
                {invoiceNetTotal.toLocaleString('ar-EG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ج
              </strong>
            </div>

            <div style={{ borderRight: '1px solid var(--stock-border)', paddingRight: '20px' }}>
              <span style={{ fontSize: '11.5px', color: '#0284c7', display: 'block' }}>الربح التقديري للصيدلية:</span>
              <strong style={{ fontSize: '16px', fontWeight: 900, color: '#0284c7' }}>
                {invoiceTotalProfit.toLocaleString('ar-EG', { minimumFractionDigits: 2 })} ج ({invoiceProfitMargin.toFixed(1)}%)
              </strong>
            </div>
          </div>

          {/* زر الاعتماد النهائي */}
          <button
            type="submit"
            className="stock-quick-action-btn primary"
            disabled={isLoading}
            style={{ height: '44px', padding: '0 28px', fontSize: '14px', fontWeight: 800, borderRadius: '8px' }}
          >
            <CheckCircle2 size={18} />
            <span>{isLoading ? 'جاري الاعتماد والترحيل...' : 'اعتماد وترحيل الفاتورة للمخزن'}</span>
          </button>
        </div>
      </form>

      {/* مودال استيراد فواتير الموزعين إكسيل الذكي */}
      <StockExcelInvoiceImportModal
        isOpen={isImportModalOpen}
        onClose={() => setIsImportModalOpen(false)}
        medications={medications}
        onImportItems={handleImportItemsFromExcel}
        onApplyInvoiceMeta={handleApplyInvoiceMeta}
      />

      {/* مودال فحص الفواتير بالذكاء الاصطناعي */}
      <AiInvoiceScannerModal
        isOpen={isAiScannerOpen}
        onClose={() => setIsAiScannerOpen(false)}
        onApplyExtractedItems={handleApplyAiExtractedItems}
      />
    </div>
  );
}
