import React, { useState, useEffect, useRef } from 'react';
import {
  X,
  FileText,
  ExternalLink,
  Tag,
  CheckCircle2,
  Copy,
  Building2,
  Save,
  Package,
  Pill,
  Stethoscope,
  Sparkles,
  Upload,
  Image as ImageIcon,
  DollarSign,
  Barcode,
  Ruler,
  Layers
} from 'lucide-react';
import {
  outstockConvertMedicationType,
  outstockAddNewMedication,
  outstockUpdateMedicationDetails
} from '../../../utils/outstockApiClient';

const PAPERWORK_CATEGORIES = [
  { id: 'thermal_rolls', label: 'بكر كاشير وباركود حراري (Thermal & Barcode Rolls)' },
  { id: 'prescriptions', label: 'روشتات ومطبوعات طبية (Prescriptions & Forms)' },
  { id: 'bags_packaging', label: 'شنط صيدلية ومستلزمات تغليف (Bags & Packaging)' },
  { id: 'printing_paper', label: 'ورق طباعة وتصوير (A4 / A5 Printing Paper)' },
  { id: 'labels_stickers', label: 'استيكرات وملصقات تسعير (Labels & Stickers)' },
  { id: 'office_stationery', label: 'أدوات مكتبية ودفاتر وسجلات (Office Stationery)' },
  { id: 'other', label: 'ورقيات ومطبوعات متنوعة (General Paperwork)' }
];

/**
 * PaperworkProductModal.jsx
 * بطاقة وكارتة الورقيات والمطبوعات الاحترافية (ثلاثية الأوضاع: إضافة / تعديل / استعراض)
 * - مصممة بهوية بصرية كهرمانية دافئة (Amber Gold) متميزة عن الأدوية والمستلزمات والتجميل
 * - تُخفي حقول الدواء غير المنطقية (المادة الفعالة، التركيز، الثلاجة، الجدول)
 * - تترك وحدة الصنف حرة بالكامل دون تحديد أو تقييد لوحدات ثابتة
 */
export default function PaperworkProductModal({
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
  const [paperCategory, setPaperCategory] = useState('thermal_rolls');
  const [dimensionsSize, setDimensionsSize] = useState('');
  const [materialWeight, setMaterialWeight] = useState('');
  const [sheetsPerPack, setSheetsPerPack] = useState('');
  const [packSize, setPackSize] = useState('1');
  const [unitName, setUnitName] = useState('');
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
      setPaperCategory(item.paper_category || 'thermal_rolls');
      setDimensionsSize(item.dimensions_size || item.size_gauge || item.strength || '');
      setMaterialWeight(item.material_weight || '');
      setSheetsPerPack(item.sheets_per_pack || '');
      setPackSize(String(item.pack_size || 1));
      setUnitName(item.unit_name || '');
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
      setPaperCategory('thermal_rolls');
      setDimensionsSize('');
      setMaterialWeight('');
      setSheetsPerPack('');
      setPackSize('1');
      setUnitName('');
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

  const getPaperCategoryLabel = (catId) => {
    return PAPERWORK_CATEGORIES.find(c => c.id === catId)?.label || 'الورقيات والمطبوعات';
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

  const handleSavePaperwork = async (e) => {
    e?.preventDefault?.();
    if (!tradeNameAr.trim() && !tradeNameEn.trim()) {
      showToast?.('⚠️ يرجى إدخال اسم الصنف الورقي بالعربية أو الإنجليزية');
      return;
    }
    const numPrice = publicPrice === '' ? 0 : parseFloat(publicPrice);
    if (isNaN(numPrice) || numPrice < 0) {
      showToast?.('⚠️ يرجى إدخال سعر بيع صالح');
      return;
    }

    setIsSaving(true);
    try {
      const numPack = Math.max(1, parseInt(packSize || 1, 10));
      const freeUnit = unitName.trim() || 'وحدة';
      const payload = {
        trade_name_ar: tradeNameAr.trim() || tradeNameEn.trim(),
        trade_name_en: tradeNameEn.trim() || tradeNameAr.trim(),
        brand: brand.trim() || null,
        manufacturer: (manufacturer || brand).trim() || 'مورد ورقيات ومطبوعات',
        public_price: numPrice,
        estimated_cost_price: parseFloat(costPrice) || null,
        item_type: 'paperwork',
        department: 'ورقيات',
        category: 'الورقيات والمطبوعات',
        dosage_form: dimensionsSize.trim() ? `ورقيات (${dimensionsSize.trim()})` : 'ورقيات',
        strength: dimensionsSize.trim() || '',
        pack_size: numPack,
        unit_name: freeUnit,
        paper_category: paperCategory,
        dimensions_size: dimensionsSize.trim() || null,
        material_weight: materialWeight.trim() || null,
        sheets_per_pack: sheetsPerPack.trim() || null,
        usage_instructions: instructions.trim() || null,
        generic_name: getPaperCategoryLabel(paperCategory),
        image_url: productImage || null,
        item_link: productLink || null,
        gtin_barcode: gtinBarcode.trim() || null
      };

      const result = isAddMode
        ? await outstockAddNewMedication(payload)
        : await outstockUpdateMedicationDetails(item.id || item.medication_id, payload);

      if (result?.success) {
        showToast?.(`✅ تم ${isAddMode ? 'إضافة' : 'تحديث'} كارتة الورقيات بنجاح بالكتالوج 📄`);
        onSaved?.(result.medication || payload);
        onClose?.();
      } else {
        showToast?.(result?.error || 'تعذر حفظ صنف الورقيات بالكتالوج');
      }
    } catch (err) {
      console.error('Save paperwork error:', err);
      showToast?.('حدث خطأ أثناء حفظ صنف الورقيات');
    } finally {
      setIsSaving(false);
    }
  };

  const handleConvertType = async (targetType) => {
    const medId = item?.medication_id || item?.id;
    if (!medId || isConverting) return;
    const label = targetType === 'cosmetics'
      ? 'مستحضر تجميل 💄'
      : (targetType === 'medical_supplies' ? 'مستلزمات طبية 🩺' : 'صنف دوائي 💊');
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
      `📄 *بطاقة صنف ورقيات ومطبوعات*\n` +
      `📦 *الاسم:* ${tradeNameAr} ${tradeNameEn ? `(${tradeNameEn})` : ''}\n` +
      `🏷️ *الفئة:* ${getPaperCategoryLabel(paperCategory)}\n` +
      `${dimensionsSize ? `📏 *المقاس / الأبعاد:* ${dimensionsSize}\n` : ''}` +
      `${materialWeight ? `⚖️ *الخامة / الجراماج:* ${materialWeight}\n` : ''}` +
      `${sheetsPerPack ? `🔢 *المحتوى بالعبوة:* ${sheetsPerPack}\n` : ''}` +
      `${brand ? `🏭 *الماركة / المطبعة:* ${brand}\n` : ''}` +
      `💵 *السعر:* ${publicPrice || 0} ج.م${unitName.trim() ? ` (${packSize} ${unitName.trim()})` : ''}`;
    navigator.clipboard?.writeText(summary);
    setIsCopied(true);
    showToast?.('📋 تم نسخ بيانات صنف الورقيات بنجاح');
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
          boxShadow: '0 25px 60px rgba(217, 119, 6, 0.25)',
          direction: 'rtl',
          textAlign: 'right'
        }}
      >
        {/* رأس الكارتة الكهرماني الدافئ */}
        <div
          style={{
            padding: '18px 24px',
            background: 'linear-gradient(135deg, #d97706 0%, #b45309 100%)',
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
              <FileText size={24} color="#ffffff" />
            </div>
            <div>
              <h3 style={{ margin: 0, fontSize: '17.5px', fontWeight: '900' }}>
                {isAddMode ? '📄 إضافة كارتة ورقيات ومطبوعات جديدة' : '📄 كارتة الورقيات والمطبوعات والتغليف'}
              </h3>
              <p style={{ margin: '2px 0 0', fontSize: '12px', color: '#fef3c7' }}>
                بكر الكاشير والباركود، الروشتات، الشنط، ورق الطباعة، والمستلزمات المكتبية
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
        <form onSubmit={handleSavePaperwork} style={{ flex: 1, overflowY: 'auto', padding: '20px 24px', display: 'flex', flexDirection: 'column', gap: '14px' }}>
          {/* الأسماء */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
            <div>
              <label style={{ fontSize: '12px', fontWeight: '800', color: '#b45309', display: 'block', marginBottom: '4px' }}>
                اسم صنف الورقيات (بالعربية) * :
              </label>
              <input
                type="text"
                className="outstock-form-input"
                placeholder="مثال: بكر كاشير حراري 80×80 مم"
                value={tradeNameAr}
                onChange={(e) => setTradeNameAr(e.target.value)}
                disabled={!isEditMode}
                required
              />
            </div>
            <div>
              <label style={{ fontSize: '12px', fontWeight: '800', color: '#475569', display: 'block', marginBottom: '4px' }}>
                الاسم بالإنجليزية / الكود الفني:
              </label>
              <input
                type="text"
                dir="ltr"
                className="outstock-form-input"
                placeholder="e.g. Thermal POS Paper Roll 80x80mm"
                value={tradeNameEn}
                onChange={(e) => setTradeNameEn(e.target.value)}
                disabled={!isEditMode}
              />
            </div>
          </div>

          {/* الفئة والمقاس والخامة والمحتوى */}
          <div style={{ display: 'grid', gridTemplateColumns: '1.3fr 1fr', gap: '12px' }}>
            <div>
              <label style={{ fontSize: '12px', fontWeight: '800', color: '#475569', display: 'block', marginBottom: '4px' }}>
                <Tag size={13} style={{ verticalAlign: 'middle', marginLeft: '4px' }} />
                تصنيف الورقيات الفرعي:
              </label>
              <select
                className="outstock-form-select"
                value={paperCategory}
                onChange={(e) => setPaperCategory(e.target.value)}
                disabled={!isEditMode}
              >
                {PAPERWORK_CATEGORIES.map(c => (
                  <option key={c.id} value={c.id}>{c.label}</option>
                ))}
              </select>
            </div>
            <div>
              <label style={{ fontSize: '12px', fontWeight: '800', color: '#475569', display: 'block', marginBottom: '4px' }}>
                <Ruler size={13} style={{ verticalAlign: 'middle', marginLeft: '4px' }} />
                المقاس / الأبعاد (Dimensions):
              </label>
              <input
                type="text"
                className="outstock-form-input"
                placeholder="مثال: 80x80mm / 38x25mm / A4"
                value={dimensionsSize}
                onChange={(e) => setDimensionsSize(e.target.value)}
                disabled={!isEditMode}
              />
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '12px' }}>
            <div>
              <label style={{ fontSize: '12px', fontWeight: '800', color: '#475569', display: 'block', marginBottom: '4px' }}>
                <Layers size={13} style={{ verticalAlign: 'middle', marginLeft: '4px' }} />
                الخامة / الجراماج (Weight/Material):
              </label>
              <input
                type="text"
                className="outstock-form-input"
                placeholder="مثال: حراري 70 جم / كوشيه"
                value={materialWeight}
                onChange={(e) => setMaterialWeight(e.target.value)}
                disabled={!isEditMode}
              />
            </div>
            <div>
              <label style={{ fontSize: '12px', fontWeight: '800', color: '#475569', display: 'block', marginBottom: '4px' }}>
                الماركة / المطبعة / المورد:
              </label>
              <input
                type="text"
                className="outstock-form-input"
                placeholder="مثال: Al-Noor / مطبعة..."
                value={brand}
                onChange={(e) => setBrand(e.target.value)}
                disabled={!isEditMode}
              />
            </div>
            <div>
              <label style={{ fontSize: '12px', fontWeight: '800', color: '#475569', display: 'block', marginBottom: '4px' }}>
                <Barcode size={13} style={{ verticalAlign: 'middle', marginLeft: '4px' }} />
                الباركود (اختياري):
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

          {/* التسعير والعبوة (بدون تقييد لوحدات الورقيات) */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr 1fr', gap: '10px', background: '#fffbeb', padding: '12px', borderRadius: '12px', border: '1px solid #fde68a' }}>
            <div>
              <label style={{ fontSize: '11.5px', fontWeight: '800', color: '#b45309', display: 'block', marginBottom: '4px' }}>
                <DollarSign size={12} style={{ verticalAlign: 'middle' }} /> السعر المرجعي (ج.م):
              </label>
              <input
                type="number"
                step="0.25"
                min="0"
                className="outstock-form-input"
                placeholder="0.00"
                value={publicPrice}
                onChange={(e) => setPublicPrice(e.target.value)}
                disabled={!isEditMode}
              />
            </div>
            <div>
              <label style={{ fontSize: '11.5px', fontWeight: '700', color: '#475569', display: 'block', marginBottom: '4px' }}>
                التكلفة التقديرية:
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
                <Package size={12} style={{ verticalAlign: 'middle' }} /> العدد / المحتوى:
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
                وصف الكمية / الوحدة (حر):
              </label>
              <input
                type="text"
                className="outstock-form-input"
                placeholder="حر (اختياري)"
                value={unitName}
                onChange={(e) => setUnitName(e.target.value)}
                disabled={!isEditMode}
              />
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
            <div>
              <label style={{ fontSize: '12px', fontWeight: '700', color: '#475569', display: 'block', marginBottom: '4px' }}>
                <Building2 size={13} style={{ verticalAlign: 'middle', marginLeft: '4px' }} />
                الشركة المصنعة / جهة التوريد:
              </label>
              <input
                type="text"
                className="outstock-form-input"
                placeholder="اسم الشركة أو المطبعة..."
                value={manufacturer}
                onChange={(e) => setManufacturer(e.target.value)}
                disabled={!isEditMode}
              />
            </div>
            <div>
              <label style={{ fontSize: '12px', fontWeight: '700', color: '#475569', display: 'block', marginBottom: '4px' }}>
                تفاصيل التعبئة (مثال: 500 ورقة / 1000 استيكر):
              </label>
              <input
                type="text"
                className="outstock-form-input"
                placeholder="اختياري..."
                value={sheetsPerPack}
                onChange={(e) => setSheetsPerPack(e.target.value)}
                disabled={!isEditMode}
              />
            </div>
          </div>

          {/* ملاحظات التوريد والرابط والصورة */}
          <div>
            <label style={{ fontSize: '12px', fontWeight: '700', color: '#475569', display: 'block', marginBottom: '4px' }}>
              مواصفات الطباعة أو ملاحظات التوريد:
            </label>
            <textarea
              rows={2}
              className="outstock-form-input"
              placeholder="أي ملاحظات حول لون الطباعة، شعار الصيدلية، مقاس الكور الداخلي، أو شروط التوريد..."
              value={instructions}
              onChange={(e) => setInstructions(e.target.value)}
              disabled={!isEditMode}
            />
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px', alignItems: 'center' }}>
            <div>
              <label style={{ fontSize: '12px', fontWeight: '700', color: '#475569', display: 'block', marginBottom: '4px' }}>
                رابط مرجعي أو تصميم (اختياري):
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
                صورة الصنف / العينة:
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
                  border: isDragOver ? '2px dashed #d97706' : '1.5px dashed #cbd5e1',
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
                  <img src={productImage} alt="paperwork" style={{ width: '44px', height: '44px', objectFit: 'cover', borderRadius: '8px', border: '1px solid #cbd5e1' }} />
                ) : (
                  <ImageIcon size={22} color="#64748b" />
                )}
                <div style={{ flex: 1, fontSize: '11.5px', color: '#475569', fontWeight: '700' }}>
                  {productImage ? 'تم إرفاق صورة الصنف' : (isEditMode ? 'اضغط أو اسحب صورة العينة هنا' : 'لا توجد صورة مرفقة')}
                </div>
                {isEditMode && <Upload size={16} color="#d97706" />}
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

          {/* أزرار الحفظ والتحويل الرباعي */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px', borderTop: '1px solid #e2e8f0', paddingTop: '14px', marginTop: '4px', flexWrap: 'wrap' }}>
            {!isAddMode && (item?.id || item?.medication_id) ? (
              <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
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
                  onClick={() => handleConvertType('medical_supplies')}
                  className="outstock-btn outstock-btn-secondary"
                  style={{ fontSize: '11.5px', color: '#0284c7', borderColor: '#bae6fd', background: '#e0f2fe' }}
                >
                  <Stethoscope size={13} />
                  <span>تحويل لمستلزمات</span>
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
                    background: 'linear-gradient(135deg, #d97706 0%, #b45309 100%)',
                    borderColor: '#b45309'
                  }}
                >
                  <Save size={15} />
                  <span>{isSaving ? 'جاري الحفظ...' : (isAddMode ? 'حفظ وإضافة للكتالوج 📄' : 'حفظ التعديلات')}</span>
                </button>
              )}
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
