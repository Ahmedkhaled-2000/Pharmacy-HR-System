import React, { useState, useEffect, useRef } from 'react';
import {
  X,
  Stethoscope,
  ExternalLink,
  Tag,
  CheckCircle2,
  Copy,
  Building2,
  Save,
  ShieldCheck,
  Package,
  Pill,
  Sparkles,
  Upload,
  Image as ImageIcon,
  DollarSign,
  Barcode,
  Ruler,
  FileText
} from 'lucide-react';
import {
  outstockConvertMedicationType,
  outstockAddNewMedication,
  outstockUpdateMedicationDetails
} from '../../../utils/outstockApiClient';

const SUPPLY_CATEGORIES = [
  { id: 'syringes', label: 'سرنجات وحقن وكانيولا (Syringes & IV)' },
  { id: 'devices', label: 'أجهزة قياس طبية (ضغط / سكر / حرارة / نيبولايزر)' },
  { id: 'wound_care', label: 'غيارات وجروح وشاش ولاصقات طبية (Wound Care)' },
  { id: 'protective', label: 'كمامات وقفازات ومهمات تعقيم (PPE & Sterile)' },
  { id: 'orthopedic', label: 'دعامات وأربطة ضاغطة وجبائر (Orthopedic)' },
  { id: 'catheters', label: 'قساطر ومستلزمات رعاية منزلية (Home Care)' },
  { id: 'other', label: 'مستلزمات طبية متنوعة (General Medical Supplies)' }
];

const SUPPLY_UNITS = ['علبة', 'قطعة', 'سرنجة', 'لفة', 'كيس', 'زوج', 'جهاز', 'شريط'];

/**
 * MedicalSupplyProductModal.jsx
 * بطاقة وكارتة المستلزمات الطبية الاحترافية (Dual-Mode: إضافة / تعديل / استعراض)
 * مصممة بهوية بصرية سريرية زرقاء متميزة عن الأدوية (أخضر) ومستحضرات التجميل (وردي)
 */
export default function MedicalSupplyProductModal({
  isOpen,
  onClose,
  item = null,
  mode = 'view', // 'add' | 'edit' | 'view'
  onSaved,
  showToast
}) {
  const [currentMode, setCurrentMode] = useState(mode);
  const [tradeNameAr, setTradeNameAr] = useState('');
  const [tradeNameEn, setTradeNameEn] = useState('');
  const [brand, setBrand] = useState('');
  const [manufacturer, setManufacturer] = useState('');
  const [supplyCategory, setSupplyCategory] = useState('syringes');
  const [sizeGauge, setSizeGauge] = useState('');
  const [isSterile, setIsSterile] = useState(false);
  const [warrantyPeriod, setWarrantyPeriod] = useState('');
  const [packSize, setPackSize] = useState('1');
  const [unitName, setUnitName] = useState('علبة');
  const [publicPrice, setPublicPrice] = useState('');
  const [costPrice, setCostPrice] = useState('');
  const [gtinBarcode, setGtinBarcode] = useState('');
  const [instructions, setInstructions] = useState('');
  const [productLink, setProductLink] = useState('');
  const [productImage, setProductImage] = useState('');
  const [isDragOver, setIsDragOver] = useState(false);
  const fileInputRef = useRef(null);

  const [isSaving, setIsSaving] = useState(false);
  const [isConverting, setIsConverting] = useState(false);
  const [isCopied, setIsCopied] = useState(false);

  const isAddMode = currentMode === 'add' || !item?.id;
  const isEditMode = currentMode === 'edit' || isAddMode;

  useEffect(() => {
    if (!isOpen) return;
    setCurrentMode(mode);

    if (item) {
      setTradeNameAr(item.trade_name_ar || item.medication_name || item.name || '');
      setTradeNameEn(item.trade_name_en || item.medication_name_en || '');
      setBrand(item.brand || '');
      setManufacturer(item.manufacturer || '');
      setSupplyCategory(item.supply_category || 'syringes');
      setSizeGauge(item.size_gauge || item.strength || '');
      setIsSterile(Boolean(item.is_sterile));
      setWarrantyPeriod(item.warranty_period || '');
      setPackSize(String(item.pack_size || 1));
      setUnitName(item.unit_name || 'علبة');
      setPublicPrice(item.public_price ? String(item.public_price) : (item.price ? String(item.price) : ''));
      setCostPrice(item.estimated_cost_price ? String(item.estimated_cost_price) : '');
      setGtinBarcode(item.gtin_barcode || item.barcode || '');
      setInstructions(item.usage_instructions || item.instructions || '');
      setProductImage(item.image_url || item.medication_image_url || item.imageUrl || '');
      setProductLink(item.item_link || item.itemLink || '');
    } else {
      setTradeNameAr('');
      setTradeNameEn('');
      setBrand('');
      setManufacturer('');
      setSupplyCategory('syringes');
      setSizeGauge('');
      setIsSterile(false);
      setWarrantyPeriod('');
      setPackSize('1');
      setUnitName('علبة');
      setPublicPrice('');
      setCostPrice('');
      setGtinBarcode('');
      setInstructions('');
      setProductImage('');
      setProductLink('');
    }
  }, [isOpen, item, mode]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e) => {
      if (e.key === 'Escape' && !isSaving) onClose?.();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, isSaving, onClose]);

  if (!isOpen) return null;

  const getSupplyCategoryLabel = (catId) => {
    return SUPPLY_CATEGORIES.find(c => c.id === catId)?.label || 'المستلزمات الطبية';
  };

  const handleImageUpload = (file) => {
    if (!file || !file.type.startsWith('image/')) {
      showToast?.('⚠️ يرجى اختيار ملف صورة صالح');
      return;
    }
    const reader = new FileReader();
    reader.onload = (ev) => {
      const img = new Image();
      img.onload = () => {
        const maxW = 900;
        let w = img.width;
        let h = img.height;
        if (w > maxW) {
          h = Math.round((h * maxW) / w);
          w = maxW;
        }
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        canvas.getContext('2d').drawImage(img, 0, 0, w, h);
        setProductImage(canvas.toDataURL('image/jpeg', 0.78));
      };
      img.onerror = () => setProductImage(ev.target.result);
      img.src = ev.target.result;
    };
    reader.readAsDataURL(file);
  };

  const handleSaveSupply = async (e) => {
    e?.preventDefault?.();
    if (!tradeNameAr.trim() && !tradeNameEn.trim()) {
      showToast?.('⚠️ يرجى إدخال اسم المستلزم الطبي بالعربية أو الإنجليزية');
      return;
    }
    const numPrice = parseFloat(publicPrice);
    if (isNaN(numPrice) || numPrice < 0) {
      showToast?.('⚠️ يرجى إدخال سعر بيع صالح');
      return;
    }

    setIsSaving(true);
    try {
      const numPack = Math.max(1, parseInt(packSize || 1, 10));
      const payload = {
        trade_name_ar: tradeNameAr.trim() || tradeNameEn.trim(),
        trade_name_en: tradeNameEn.trim() || tradeNameAr.trim(),
        brand: brand.trim() || null,
        manufacturer: (manufacturer || brand).trim() || 'شركة مستلزمات طبية',
        public_price: numPrice,
        estimated_cost_price: parseFloat(costPrice) || null,
        item_type: 'medical_supplies',
        department: 'مستلزمات طبية',
        category: 'المستلزمات الطبية',
        dosage_form: sizeGauge.trim() ? `مستلزم طبي (${sizeGauge.trim()})` : 'مستلزم طبي',
        strength: sizeGauge.trim() || '',
        pack_size: numPack,
        unit_name: unitName || 'علبة',
        supply_category: supplyCategory,
        size_gauge: sizeGauge.trim() || null,
        is_sterile: Boolean(isSterile),
        warranty_period: warrantyPeriod.trim() || null,
        usage_instructions: instructions.trim() || null,
        generic_name: getSupplyCategoryLabel(supplyCategory),
        image_url: productImage || null,
        item_link: productLink || null,
        gtin_barcode: gtinBarcode.trim() || null
      };

      const result = isAddMode
        ? await outstockAddNewMedication(payload)
        : await outstockUpdateMedicationDetails(item.id || item.medication_id, payload);

      if (result?.success) {
        showToast?.(`✅ تم ${isAddMode ? 'إضافة' : 'تحديث'} كارتة المستلزم الطبي بنجاح بالكتالوج 🩺`);
        onSaved?.(result.medication || payload);
        onClose?.();
      } else {
        showToast?.(result?.error || 'تعذر حفظ المستلزم الطبي بالكتالوج');
      }
    } catch (err) {
      console.error('Save medical supply error:', err);
      showToast?.('حدث خطأ أثناء حفظ المستلزم الطبي');
    } finally {
      setIsSaving(false);
    }
  };

  const handleConvertType = async (targetType) => {
    const medId = item?.medication_id || item?.id;
    if (!medId || isConverting) return;
    const label = targetType === 'cosmetics'
      ? 'مستحضر تجميل 💄'
      : (targetType === 'paperwork' ? 'ورقيات 📄' : 'صنف دوائي 💊');
    if (!window.confirm(`هل أنت متأكد من تحويل "${tradeNameAr || tradeNameEn}" إلى ${label}؟`)) return;
    setIsConverting(true);
    try {
      const res = await outstockConvertMedicationType(medId, targetType);
      if (res?.success) {
        showToast?.(`✅ تم تحويل الصنف بنجاح إلى ${label}`);
        onSaved?.();
        onClose?.();
      } else {
        showToast?.(`⚠️ فشل التحويل: ${res?.error || 'حدث خطأ'}`);
      }
    } catch (e) {
      showToast?.(`❌ خطأ: ${e.message}`);
    } finally {
      setIsConverting(false);
    }
  };

  const handleCopySummary = () => {
    const summary =
      `🩺 *بطاقة مستلزم طبي*\n` +
      `📦 *الاسم:* ${tradeNameAr} ${tradeNameEn ? `(${tradeNameEn})` : ''}\n` +
      `🏷️ *الفئة:* ${getSupplyCategoryLabel(supplyCategory)}\n` +
      `${sizeGauge ? `📏 *المقاس / السعة:* ${sizeGauge}\n` : ''}` +
      `${brand ? `🏭 *الماركة:* ${brand}\n` : ''}` +
      `💵 *السعر:* ${publicPrice || 0} ج.م (${packSize} ${unitName})\n` +
      `${isSterile ? '🛡️ *الحالة:* معقم / استخدام واحد\n' : ''}` +
      `${warrantyPeriod ? `⏱️ *الضمان:* ${warrantyPeriod}\n` : ''}`;
    navigator.clipboard?.writeText(summary);
    setIsCopied(true);
    showToast?.('📋 تم نسخ بيانات المستلزم الطبي بنجاح');
    setTimeout(() => setIsCopied(false), 2000);
  };

  return (
    <div
      className="outstock-modal-backdrop"
      onClick={() => !isSaving && onClose?.()}
      style={{
        position: 'fixed',
        inset: 0,
        backgroundColor: 'rgba(15, 23, 42, 0.72)',
        backdropFilter: 'blur(6px)',
        zIndex: 135000,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '16px',
        overscrollBehavior: 'contain'
      }}
    >
      <div
        className="outstock-modal-panel"
        onClick={(e) => e.stopPropagation()}
        style={{
          background: '#ffffff',
          borderRadius: '22px',
          width: '100%',
          maxWidth: '780px',
          maxHeight: '92vh',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          boxShadow: '0 25px 60px rgba(2, 132, 199, 0.25)',
          direction: 'rtl',
          textAlign: 'right'
        }}
      >
        {/* رأس الكارتة السريري الأزرق */}
        <div
          style={{
            padding: '18px 24px',
            background: 'linear-gradient(135deg, #0284c7 0%, #0369a1 100%)',
            color: '#ffffff',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '12px'
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
            <div
              style={{
                width: '44px',
                height: '44px',
                borderRadius: '12px',
                background: 'rgba(255, 255, 255, 0.2)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center'
              }}
            >
              <Stethoscope size={24} color="#ffffff" />
            </div>
            <div>
              <h3 style={{ margin: 0, fontSize: '17.5px', fontWeight: '900' }}>
                {isAddMode ? '🩺 إضافة كارتة مستلزمات طبية جديدة' : '🩺 كارتة المستلزم الطبي والتوريد'}
              </h3>
              <p style={{ margin: '2px 0 0', fontSize: '12px', color: '#e0f2fe' }}>
                تصنيف المستلزمات الطبية والأجهزة ومهمات الرعاية والوقاية
              </p>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            {!isAddMode && !isEditMode && (
              <button
                type="button"
                onClick={() => setCurrentMode('edit')}
                style={{
                  background: 'rgba(255,255,255,0.2)',
                  border: '1px solid rgba(255,255,255,0.4)',
                  color: '#ffffff',
                  borderRadius: '10px',
                  padding: '6px 12px',
                  fontSize: '12px',
                  fontWeight: '800',
                  cursor: 'pointer'
                }}
              >
                ✏️ تعديل
              </button>
            )}
            <button
              type="button"
              onClick={handleCopySummary}
              style={{
                background: 'rgba(255,255,255,0.18)',
                border: '1px solid rgba(255,255,255,0.35)',
                color: '#ffffff',
                borderRadius: '10px',
                padding: '6px 10px',
                fontSize: '12px',
                fontWeight: '700',
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '4px'
              }}
            >
              {isCopied ? <CheckCircle2 size={14} /> : <Copy size={14} />}
              <span>{isCopied ? 'تم النسخ' : 'نسخ'}</span>
            </button>
            <button
              type="button"
              onClick={() => !isSaving && onClose?.()}
              style={{ background: 'transparent', border: 'none', color: '#ffffff', cursor: 'pointer', padding: '4px' }}
            >
              <X size={22} />
            </button>
          </div>
        </div>

        {/* محتوى النموذج */}
        <form onSubmit={handleSaveSupply} style={{ flex: 1, overflowY: 'auto', padding: '20px 24px', display: 'flex', flexDirection: 'column', gap: '14px' }}>
          {/* الأسماء */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
            <div>
              <label style={{ fontSize: '12px', fontWeight: '800', color: '#0369a1', display: 'block', marginBottom: '4px' }}>
                اسم المستلزم الطبي (بالعربية) * :
              </label>
              <input
                type="text"
                className="outstock-form-input"
                placeholder="مثال: جهاز قياس ضغط ديجيتال أومرون M2"
                value={tradeNameAr}
                onChange={(e) => setTradeNameAr(e.target.value)}
                disabled={!isEditMode}
                required
              />
            </div>
            <div>
              <label style={{ fontSize: '12px', fontWeight: '800', color: '#475569', display: 'block', marginBottom: '4px' }}>
                الاسم بالإنجليزية / الموديل:
              </label>
              <input
                type="text"
                dir="ltr"
                className="outstock-form-input"
                placeholder="e.g. Omron M2 Blood Pressure Monitor"
                value={tradeNameEn}
                onChange={(e) => setTradeNameEn(e.target.value)}
                disabled={!isEditMode}
              />
            </div>
          </div>

          {/* الفئة والمقاس والماركة */}
          <div style={{ display: 'grid', gridTemplateColumns: '1.3fr 1fr', gap: '12px' }}>
            <div>
              <label style={{ fontSize: '12px', fontWeight: '800', color: '#475569', display: 'block', marginBottom: '4px' }}>
                <Tag size={13} style={{ verticalAlign: 'middle', marginLeft: '4px' }} />
                فئة المستلزم الطبي:
              </label>
              <select
                className="outstock-form-select"
                value={supplyCategory}
                onChange={(e) => setSupplyCategory(e.target.value)}
                disabled={!isEditMode}
              >
                {SUPPLY_CATEGORIES.map(c => (
                  <option key={c.id} value={c.id}>{c.label}</option>
                ))}
              </select>
            </div>
            <div>
              <label style={{ fontSize: '12px', fontWeight: '800', color: '#475569', display: 'block', marginBottom: '4px' }}>
                <Ruler size={13} style={{ verticalAlign: 'middle', marginLeft: '4px' }} />
                المقاس / السعة / القياس (Size/Gauge):
              </label>
              <input
                type="text"
                className="outstock-form-input"
                placeholder="مثال: 5ml / 24G / Large / 10x10cm"
                value={sizeGauge}
                onChange={(e) => setSizeGauge(e.target.value)}
                disabled={!isEditMode}
              />
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '12px' }}>
            <div>
              <label style={{ fontSize: '12px', fontWeight: '800', color: '#475569', display: 'block', marginBottom: '4px' }}>
                الماركة / البراند (Brand):
              </label>
              <input
                type="text"
                className="outstock-form-input"
                placeholder="مثال: Omron / Accu-Chek / BD"
                value={brand}
                onChange={(e) => setBrand(e.target.value)}
                disabled={!isEditMode}
              />
            </div>
            <div>
              <label style={{ fontSize: '12px', fontWeight: '800', color: '#475569', display: 'block', marginBottom: '4px' }}>
                <Building2 size={13} style={{ verticalAlign: 'middle', marginLeft: '4px' }} />
                الشركة المصنعة / المنشأ:
              </label>
              <input
                type="text"
                className="outstock-form-input"
                placeholder="مثال: ألماني / ياباني / مصر"
                value={manufacturer}
                onChange={(e) => setManufacturer(e.target.value)}
                disabled={!isEditMode}
              />
            </div>
            <div>
              <label style={{ fontSize: '12px', fontWeight: '800', color: '#475569', display: 'block', marginBottom: '4px' }}>
                <Barcode size={13} style={{ verticalAlign: 'middle', marginLeft: '4px' }} />
                الباركود الدولي (GTIN):
              </label>
              <input
                type="text"
                dir="ltr"
                className="outstock-form-input"
                placeholder="622..."
                value={gtinBarcode}
                onChange={(e) => setGtinBarcode(e.target.value)}
                disabled={!isEditMode}
              />
            </div>
          </div>

          {/* التسعير والعبوة */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr 1fr', gap: '10px', background: '#f0f9ff', padding: '12px', borderRadius: '12px', border: '1px solid #bae6fd' }}>
            <div>
              <label style={{ fontSize: '11.5px', fontWeight: '800', color: '#0369a1', display: 'block', marginBottom: '4px' }}>
                <DollarSign size={12} style={{ verticalAlign: 'middle' }} /> سعر البيع للجمهور (ج.م) *:
              </label>
              <input
                type="number"
                step="0.25"
                min="0"
                className="outstock-form-input"
                value={publicPrice}
                onChange={(e) => setPublicPrice(e.target.value)}
                disabled={!isEditMode}
                required
              />
            </div>
            <div>
              <label style={{ fontSize: '11.5px', fontWeight: '700', color: '#475569', display: 'block', marginBottom: '4px' }}>
                سعر التكلفة التقديري:
              </label>
              <input
                type="number"
                step="0.25"
                min="0"
                className="outstock-form-input"
                value={costPrice}
                onChange={(e) => setCostPrice(e.target.value)}
                disabled={!isEditMode}
              />
            </div>
            <div>
              <label style={{ fontSize: '11.5px', fontWeight: '700', color: '#475569', display: 'block', marginBottom: '4px' }}>
                <Package size={12} style={{ verticalAlign: 'middle' }} /> العدد بالعبوة:
              </label>
              <input
                type="number"
                min="1"
                className="outstock-form-input"
                value={packSize}
                onChange={(e) => setPackSize(e.target.value)}
                disabled={!isEditMode}
              />
            </div>
            <div>
              <label style={{ fontSize: '11.5px', fontWeight: '700', color: '#475569', display: 'block', marginBottom: '4px' }}>
                وحدة الصنف:
              </label>
              <select
                className="outstock-form-select"
                value={unitName}
                onChange={(e) => setUnitName(e.target.value)}
                disabled={!isEditMode}
              >
                {SUPPLY_UNITS.map(u => (
                  <option key={u} value={u}>{u}</option>
                ))}
              </select>
            </div>
          </div>

          {/* التعقيم والضمان */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px', alignItems: 'center' }}>
            <label
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
                background: isSterile ? '#e0f2fe' : '#f8fafc',
                border: isSterile ? '1.5px solid #0284c7' : '1px solid #cbd5e1',
                borderRadius: '10px',
                padding: '10px 12px',
                cursor: isEditMode ? 'pointer' : 'default',
                fontWeight: '800',
                fontSize: '12.5px',
                color: '#0369a1'
              }}
            >
              <input
                type="checkbox"
                checked={isSterile}
                onChange={(e) => setIsSterile(e.target.checked)}
                disabled={!isEditMode}
                style={{ width: '16px', height: '16px', accentColor: '#0284c7' }}
              />
              <ShieldCheck size={16} />
              <span>مستلزم معقم / للاستخدام لمرة واحدة (Sterile)</span>
            </label>

            <div>
              <label style={{ fontSize: '12px', fontWeight: '700', color: '#475569', display: 'block', marginBottom: '4px' }}>
                مدة الضمان (للأجهزة الطبية إن وجدت):
              </label>
              <input
                type="text"
                className="outstock-form-input"
                placeholder="مثال: ضمان سنتان ضد عيوب الصناعة"
                value={warrantyPeriod}
                onChange={(e) => setWarrantyPeriod(e.target.value)}
                disabled={!isEditMode}
              />
            </div>
          </div>

          {/* تعليمات الاستخدام والصورة والرابط */}
          <div>
            <label style={{ fontSize: '12px', fontWeight: '700', color: '#475569', display: 'block', marginBottom: '4px' }}>
              مواصفات فنية أو تعليمات استخدام:
            </label>
            <textarea
              rows={2}
              className="outstock-form-input"
              placeholder="أي ملاحظات فنية أو تعليمات استخدام أو توافق مع أجهزة محددة..."
              value={instructions}
              onChange={(e) => setInstructions(e.target.value)}
              disabled={!isEditMode}
            />
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px', alignItems: 'center' }}>
            <div>
              <label style={{ fontSize: '12px', fontWeight: '700', color: '#475569', display: 'block', marginBottom: '4px' }}>
                رابط مرجعي أو كتالوج (اختياري):
              </label>
              <div style={{ display: 'flex', gap: '6px' }}>
                <input
                  type="url"
                  dir="ltr"
                  className="outstock-form-input"
                  placeholder="https://..."
                  value={productLink}
                  onChange={(e) => setProductLink(e.target.value)}
                  disabled={!isEditMode}
                />
                {productLink && (
                  <a
                    href={productLink}
                    target="_blank"
                    rel="noreferrer"
                    className="outstock-btn outstock-btn-secondary"
                    style={{ padding: '0 10px' }}
                  >
                    <ExternalLink size={15} />
                  </a>
                )}
              </div>
            </div>

            <div>
              <label style={{ fontSize: '12px', fontWeight: '700', color: '#475569', display: 'block', marginBottom: '4px' }}>
                صورة المستلزم الطبي:
              </label>
              <div
                onDragOver={(e) => { e.preventDefault(); setIsDragOver(true); }}
                onDragLeave={() => setIsDragOver(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setIsDragOver(false);
                  if (isEditMode && e.dataTransfer.files?.[0]) handleImageUpload(e.dataTransfer.files[0]);
                }}
                onClick={() => isEditMode && fileInputRef.current?.click()}
                style={{
                  border: isDragOver ? '2px dashed #0284c7' : '1.5px dashed #cbd5e1',
                  borderRadius: '10px',
                  padding: '8px 12px',
                  background: '#f8fafc',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '10px',
                  cursor: isEditMode ? 'pointer' : 'default'
                }}
              >
                {productImage ? (
                  <img src={productImage} alt="supply" style={{ width: '44px', height: '44px', objectFit: 'cover', borderRadius: '8px', border: '1px solid #cbd5e1' }} />
                ) : (
                  <ImageIcon size={22} color="#64748b" />
                )}
                <div style={{ flex: 1, fontSize: '11.5px', color: '#475569', fontWeight: '700' }}>
                  {productImage ? 'تم إرفاق صورة المستلزم' : (isEditMode ? 'اضغط أو اسحب صورة المستلزم هنا' : 'لا توجد صورة مرفقة')}
                </div>
                {isEditMode && <Upload size={16} color="#0284c7" />}
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/*"
                  style={{ display: 'none' }}
                  onChange={(e) => e.target.files?.[0] && handleImageUpload(e.target.files[0])}
                />
              </div>
            </div>
          </div>

          {/* أزرار الحفظ والتحويل */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px', borderTop: '1px solid #e2e8f0', paddingTop: '14px', marginTop: '4px', flexWrap: 'wrap' }}>
            {!isAddMode && (item?.id || item?.medication_id) ? (
              <div style={{ display: 'flex', gap: '6px' }}>
                <button
                  type="button"
                  disabled={isConverting}
                  onClick={() => handleConvertType('medication')}
                  className="outstock-btn outstock-btn-secondary"
                  style={{ fontSize: '11.5px', color: '#059669', borderColor: '#a7f3d0', background: '#ecfdf5' }}
                >
                  <Pill size={13} />
                  <span>تحويل لدوائي</span>
                </button>
                <button
                  type="button"
                  disabled={isConverting}
                  onClick={() => handleConvertType('paperwork')}
                  className="outstock-btn outstock-btn-secondary"
                  style={{ fontSize: '11.5px', color: '#d97706', borderColor: '#fde68a', background: '#fffbeb' }}
                >
                  <FileText size={13} />
                  <span>تحويل لورقيات</span>
                </button>
                <button
                  type="button"
                  disabled={isConverting}
                  onClick={() => handleConvertType('cosmetics')}
                  className="outstock-btn outstock-btn-secondary"
                  style={{ fontSize: '11.5px', color: '#db2777', borderColor: '#fbcfe8', background: '#fdf2f8' }}
                >
                  <Sparkles size={13} />
                  <span>تحويل لتجميل</span>
                </button>
              </div>
            ) : <div />}

            <div style={{ display: 'flex', gap: '8px' }}>
              <button
                type="button"
                onClick={() => !isSaving && onClose?.()}
                className="outstock-btn outstock-btn-secondary"
              >
                إغلاق
              </button>
              {isEditMode && (
                <button
                  type="submit"
                  disabled={isSaving}
                  className="outstock-btn outstock-btn-primary"
                  style={{
                    background: 'linear-gradient(135deg, #0284c7 0%, #0369a1 100%)',
                    borderColor: '#0369a1'
                  }}
                >
                  <Save size={15} />
                  <span>{isSaving ? 'جاري الحفظ...' : (isAddMode ? 'حفظ وإضافة للكتالوج 🩺' : 'حفظ التعديلات')}</span>
                </button>
              )}
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
