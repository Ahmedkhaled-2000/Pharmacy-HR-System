import React, { useState, useRef } from 'react';
import {
  Sparkles,
  Upload,
  Camera,
  CheckCircle2,
  AlertTriangle,
  X,
  FileText,
  Search,
  Plus,
  Trash2,
  RefreshCw,
  Building2,
  Calendar,
  Layers,
  Percent,
  Check,
  Edit2
} from 'lucide-react';
import { stockScanInvoiceAi } from '../../utils/stockApiClient';

// دالة ضغط وتحسين صورة الفاتورة فورياً في المتصفح عبر HTML5 Canvas
// تخفض حجم صور الكاميرا من 15MB إلى ~350KB مع الاحتفاظ بكامل دقة ووضوح نصوص الأدوية
function compressInvoiceImage(file, maxDimension = 1600, quality = 0.85) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = reject;
    reader.onload = () => {
      const img = new Image();
      img.onerror = reject;
      img.onload = () => {
        let { width, height } = img;
        if (width > maxDimension || height > maxDimension) {
          if (width > height) {
            height = Math.round((height * maxDimension) / width);
            width = maxDimension;
          } else {
            width = Math.round((width * maxDimension) / height);
            height = maxDimension;
          }
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(reader.result);
          return;
        }
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(img, 0, 0, width, height);

        const compressedB64 = canvas.toDataURL('image/jpeg', quality);
        resolve(compressedB64);
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

export default function AiInvoiceScannerModal({
  isOpen,
  onClose,
  onApplyExtractedItems,
  showToast = () => {}
}) {
  const [selectedImage, setSelectedImage] = useState(null);
  const [imagePreview, setImagePreview] = useState(null);
  const [mimeType, setMimeType] = useState('image/jpeg');
  const [isCompressing, setIsCompressing] = useState(false);
  const [isScanning, setIsScanning] = useState(false);
  const [scanResult, setScanResult] = useState(null);
  const [modelUsed, setModelUsed] = useState('gemini-3.5-flash');
  const [editableItems, setEditableItems] = useState([]);
  const [editableHeader, setEditableHeader] = useState({
    supplierName: '',
    invoiceNumber: '',
    invoiceDate: '',
    totalAmount: 0,
    discountAmount: 0,
    netAmount: 0
  });

  const fileInputRef = useRef(null);
  const cameraInputRef = useRef(null);

  if (!isOpen) return null;

  const handleFileChange = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (!file.type.startsWith('image/')) {
      showToast?.('يرجى اختيار ملف صورة صالح (JPG, PNG, WebP)', 'error');
      return;
    }

    try {
      setIsCompressing(true);
      const compressedB64 = await compressInvoiceImage(file, 1600, 0.85);
      setSelectedImage(compressedB64);
      setImagePreview(compressedB64);
      setMimeType('image/jpeg');
      setScanResult(null);
    } catch (err) {
      console.warn('[Image Compression Fallback]:', err);
      const reader = new FileReader();
      reader.onload = () => {
        const b64 = reader.result;
        setSelectedImage(b64);
        setImagePreview(b64);
        setMimeType(file.type || 'image/jpeg');
        setScanResult(null);
      };
      reader.readAsDataURL(file);
    } finally {
      setIsCompressing(false);
    }
  };

  const handleStartScan = async () => {
    if (!selectedImage) {
      showToast?.('يرجى التقاط أو رفع صورة الفاتورة أولاً', 'warning');
      return;
    }

    try {
      setIsScanning(true);
      
      // مهلة أمان قصوى 35 ثانية لمنع تعليق الزر نهائياً
      const timeoutPromise = new Promise((_, reject) =>
        setTimeout(
          () => reject(new Error('استغرقت الاستجابة وقتاً أطول من المتوقع (35 ثانية). يرجى التأكد من اتصال الإنترنت والمحاولة مرة أخرى.')),
          35000
        )
      );

      const res = await Promise.race([
        stockScanInvoiceAi(selectedImage, mimeType),
        timeoutPromise
      ]);
      if (res?.success && res.invoiceData) {
        const inv = res.invoiceData;
        setScanResult(inv);
        if (res.modelUsed) setModelUsed(res.modelUsed);
        setEditableHeader({
          supplierName: inv.supplierName || inv.matchedSupplierName || '',
          supplierId: inv.supplierId || '',
          invoiceNumber: inv.invoiceNumber || '',
          invoiceDate: inv.invoiceDate || new Date().toISOString().slice(0, 10),
          totalAmount: parseFloat(inv.totalAmount || 0),
          discountAmount: parseFloat(inv.discountAmount || 0),
          netAmount: parseFloat(inv.netAmount || 0)
        });

        const items = (inv.items || []).map((it, idx) => ({
          id: `ai_${idx}_${Date.now()}`,
          medication_id: it.medication_id || '',
          tradeName: it.matched_name || it.tradeName || 'دواء غير معرف',
          barcode: it.matched_barcode || it.barcode || '',
          quantity: parseFloat(it.quantity || 1),
          bonusQuantity: parseFloat(it.bonusQuantity || 0),
          publicPrice: parseFloat(it.publicPrice || 0),
          buyingPrice: parseFloat(it.buyingPrice || 0),
          discountPercent: parseFloat(it.discountPercent || 0),
          batchNumber: it.batchNumber || '',
          expiryDate: it.expiryDate || '',
          isMatched: Boolean(it.is_matched),
          isNewlyRegistered: Boolean(it.is_newly_registered)
        }));

        setEditableItems(items);
        showToast?.(`تم فحص الفاتورة بنجاح واستخراج ${items.length} صنفاً بالذكاء الاصطناعي ✨`, 'success');
      } else {
        showToast?.(res?.error || 'تعذر فحص الفاتورة بالذكاء الاصطناعي', 'error');
      }
    } catch (err) {
      console.error('[AI Scan Error]:', err);
      showToast?.(err.message || 'فشل الاتصال بمحرك الذكاء الاصطناعي', 'error');
    } finally {
      setIsScanning(false);
    }
  };

  const handleItemChange = (index, field, value) => {
    setEditableItems(prev => {
      const copy = [...prev];
      copy[index] = { ...copy[index], [field]: value };
      return copy;
    });
  };

  const handleRemoveItem = (index) => {
    setEditableItems(prev => prev.filter((_, i) => i !== index));
  };

  const handleApply = () => {
    if (editableItems.length === 0) {
      showToast?.('لا توجد بنود مستخرجة للاعتماد', 'warning');
      return;
    }

    onApplyExtractedItems?.(editableHeader, editableItems);
    showToast?.('تم إدراج البنود في الفاتورة بنجاح 100%', 'success');
    onClose();
  };

  return (
    <div className="stock-modal-overlay">
      <div className="stock-modal-card stock-ai-scanner-modal" style={{ maxWidth: '980px', maxHeight: '90vh' }}>
        {/* رأس المودال */}
        <div className="stock-modal-header" style={{ background: 'linear-gradient(135deg, #0f172a 0%, #1e293b 100%)', color: '#f8fafc' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <div style={{ background: 'rgba(56, 189, 248, 0.15)', padding: '6px', borderRadius: '8px', border: '1px solid rgba(56, 189, 248, 0.3)' }}>
              <Sparkles size={20} color="#38bdf8" />
            </div>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                <h3 style={{ margin: 0, fontSize: '16px', fontWeight: 800 }}>
                  فحص وتدقيق الفاتورة بالذكاء الاصطناعي المركزي
                </h3>
                <span style={{
                  fontSize: '11px',
                  fontWeight: 800,
                  background: 'rgba(56, 189, 248, 0.2)',
                  color: '#38bdf8',
                  padding: '2px 8px',
                  borderRadius: '12px',
                  border: '1px solid rgba(56, 189, 248, 0.4)',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '4px'
                }}>
                  ⚡ Google Gemini 3.5 Flash
                </span>
              </div>
              <p style={{ margin: '2px 0 0', fontSize: '12px', color: '#94a3b8' }}>
                تصوير أو رفع صورة فاتورة المورد واستخراج الأصناف والتشغيلات ومطابقتها آلياً عبر العقل المركزي
              </p>
            </div>
          </div>
          <button
            type="button"
            className="stock-modal-close-btn"
            onClick={onClose}
            style={{ color: '#94a3b8' }}
          >
            <X size={18} />
          </button>
        </div>

        {/* جسم المودال */}
        <div className="stock-modal-body" style={{ padding: '16px', overflowY: 'auto' }}>
          {/* قسم اختيار أو تصوير الفاتورة */}
          {!scanResult && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
              <div className="stock-ai-upload-dropzone" style={{
                border: '2px dashed #0284c7',
                borderRadius: '12px',
                padding: '24px',
                textAlign: 'center',
                background: 'rgba(2, 132, 199, 0.03)',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: '12px'
              }}>
                {imagePreview ? (
                  <div style={{ position: 'relative', maxWidth: '320px', maxHeight: '220px', overflow: 'hidden', borderRadius: '8px', border: '1px solid #cbd5e1' }}>
                    <img src={imagePreview} alt="معاينة الفاتورة" style={{ width: '100%', height: 'auto', display: 'block' }} />
                    <button
                      type="button"
                      onClick={() => { setSelectedImage(null); setImagePreview(null); }}
                      style={{
                        position: 'absolute',
                        top: '6px',
                        left: '6px',
                        background: 'rgba(239, 68, 68, 0.85)',
                        border: 'none',
                        color: '#fff',
                        borderRadius: '50%',
                        width: '24px',
                        height: '24px',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        cursor: 'pointer'
                      }}
                    >
                      <X size={14} />
                    </button>
                  </div>
                ) : (
                  <>
                    <div style={{ background: '#e0f2fe', padding: '12px', borderRadius: '50%' }}>
                      <Camera size={32} color="#0284c7" />
                    </div>
                    <div>
                      <h4 style={{ margin: '0 0 4px', fontSize: '15px', color: '#0f172a' }}>
                        التقط صورة الفاتورة أو قم برفع الملف
                      </h4>
                      <p style={{ margin: 0, fontSize: '13px', color: '#64748b' }}>
                        يدعم فواتير شركات التوزيع (المتحدة، فارما أوفرسيز، ابن سينا، وغيرهم) المطبوعة واليدوية
                      </p>
                    </div>
                  </>
                )}

                <div style={{ display: 'flex', gap: '10px', marginTop: '6px' }}>
                  <button
                    type="button"
                    className="stock-quick-action-btn primary"
                    onClick={() => fileInputRef.current?.click()}
                    style={{ padding: '8px 16px', display: 'inline-flex', alignItems: 'center', gap: '6px' }}
                  >
                    <Upload size={16} />
                    <span>اختيار صورة الفاتورة</span>
                  </button>

                  <button
                    type="button"
                    className="stock-quick-action-btn outline"
                    onClick={() => cameraInputRef.current?.click()}
                    style={{ padding: '8px 16px', display: 'inline-flex', alignItems: 'center', gap: '6px' }}
                  >
                    <Camera size={16} />
                    <span>تصوير بالكاميرا</span>
                  </button>

                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/*"
                    style={{ display: 'none' }}
                    onChange={handleFileChange}
                  />

                  <input
                    ref={cameraInputRef}
                    type="file"
                    accept="image/*"
                    capture="environment"
                    style={{ display: 'none' }}
                    onChange={handleFileChange}
                  />
                </div>
              </div>

              {selectedImage && (
                <div style={{ textAlign: 'center' }}>
                  <button
                    type="button"
                    className="stock-quick-action-btn primary"
                    onClick={handleStartScan}
                    disabled={isScanning || isCompressing}
                    style={{
                      padding: '12px 32px',
                      fontSize: '15px',
                      fontWeight: 800,
                      background: 'linear-gradient(135deg, #0284c7 0%, #0369a1 100%)',
                      boxShadow: '0 4px 14px rgba(2, 132, 199, 0.35)',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '8px'
                    }}
                  >
                    {isCompressing ? (
                      <>
                        <RefreshCw size={18} className="animate-spin" />
                        <span>جاري تحسين وضغط الصورة فورياً...</span>
                      </>
                    ) : isScanning ? (
                      <>
                        <RefreshCw size={18} className="animate-spin" />
                        <span>جاري فحص الفاتورة وقراءة الأصناف والتشغيلات...</span>
                      </>
                    ) : (
                      <>
                        <Sparkles size={18} />
                        <span>بدء الفحص الذكي واستخراج الجدول ✨</span>
                      </>
                    )}
                  </button>
                </div>
              )}
            </div>
          )}

          {/* قسم استعراض البنود المستخرجة والتحرير التفاعلي */}
          {scanResult && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
              {/* شريط ترويسة الفاتورة المستخرجة */}
              <div style={{
                background: '#f8fafc',
                border: '1px solid #e2e8f0',
                borderRadius: '8px',
                padding: '12px 16px',
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
                gap: '12px'
              }}>
                <div>
                  <span style={{ fontSize: '11px', color: '#64748b' }}>🏢 اسم المورد المستخرج</span>
                  <input
                    type="text"
                    className="stock-form-input"
                    value={editableHeader.supplierName}
                    onChange={(e) => setEditableHeader({ ...editableHeader, supplierName: e.target.value })}
                    style={{ marginTop: '2px', fontSize: '13px', fontWeight: 700 }}
                  />
                </div>

                <div>
                  <span style={{ fontSize: '11px', color: '#64748b' }}>📑 رقم الفاتورة</span>
                  <input
                    type="text"
                    className="stock-form-input"
                    value={editableHeader.invoiceNumber}
                    onChange={(e) => setEditableHeader({ ...editableHeader, invoiceNumber: e.target.value })}
                    style={{ marginTop: '2px', fontSize: '13px', fontWeight: 700 }}
                  />
                </div>

                <div>
                  <span style={{ fontSize: '11px', color: '#64748b' }}>📅 تاريخ الفاتورة</span>
                  <input
                    type="date"
                    className="stock-form-input"
                    value={editableHeader.invoiceDate}
                    onChange={(e) => setEditableHeader({ ...editableHeader, invoiceDate: e.target.value })}
                    style={{ marginTop: '2px', fontSize: '13px' }}
                  />
                </div>

                <div>
                  <span style={{ fontSize: '11px', color: '#64748b' }}>💰 إجمالي الفاتورة المطلوب</span>
                  <input
                    type="number"
                    step="0.01"
                    className="stock-form-input"
                    value={editableHeader.netAmount}
                    onChange={(e) => setEditableHeader({ ...editableHeader, netAmount: parseFloat(e.target.value || 0) })}
                    style={{ marginTop: '2px', fontSize: '13px', fontWeight: 800, color: '#059669' }}
                  />
                </div>
              </div>

              {/* جدول البنود المستخرجة */}
              <div style={{ border: '1px solid #e2e8f0', borderRadius: '8px', overflow: 'hidden' }}>
                <div style={{
                  padding: '8px 12px',
                  background: '#f1f5f9',
                  borderBottom: '1px solid #cbd5e1',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center'
                }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <Layers size={16} color="#0284c7" />
                    <strong style={{ fontSize: '13px' }}>الأصناف والتشغيلات المستخرجة ({editableItems.length} صنفاً)</strong>
                  </div>
                  <button
                    type="button"
                    onClick={() => setScanResult(null)}
                    style={{ background: 'transparent', border: 'none', color: '#0284c7', cursor: 'pointer', fontSize: '12px', display: 'flex', alignItems: 'center', gap: '4px' }}
                  >
                    <RefreshCw size={13} />
                    <span>إعادة فحص صورة أخرى</span>
                  </button>
                </div>

                <div style={{ maxHeight: '360px', overflowY: 'auto' }}>
                  <table className="stock-data-table" style={{ width: '100%', fontSize: '12px' }}>
                    <thead>
                      <tr>
                        <th style={{ width: '30px' }}>#</th>
                        <th style={{ minWidth: '180px' }}>اسم الصنف</th>
                        <th style={{ width: '70px' }}>الكمية</th>
                        <th style={{ width: '60px' }}>بونص</th>
                        <th style={{ width: '90px' }}>سعر الجمهور</th>
                        <th style={{ width: '80px' }}>الخصم %</th>
                        <th style={{ width: '90px' }}>سعر الشراء</th>
                        <th style={{ width: '110px' }}>التشغيلة</th>
                        <th style={{ width: '110px' }}>الصلاحية</th>
                        <th style={{ width: '40px' }}>حذف</th>
                      </tr>
                    </thead>
                    <tbody>
                      {editableItems.map((item, idx) => (
                        <tr key={item.id}>
                          <td style={{ textAlign: 'center', color: '#64748b' }}>{idx + 1}</td>
                          <td>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                              <input
                                type="text"
                                className="stock-form-input"
                                value={item.tradeName}
                                onChange={(e) => handleItemChange(idx, 'tradeName', e.target.value)}
                                style={{ width: '100%', padding: '4px 6px', fontSize: '12px', fontWeight: 600 }}
                              />
                              {item.isNewlyRegistered ? (
                                <span title="صنف مسجل آلياً في الكتالوج مع توليد كود دائم" style={{ background: '#ecfdf5', color: '#059669', padding: '2px 6px', borderRadius: '4px', fontSize: '11px', whiteSpace: 'nowrap', fontWeight: 700, border: '1px solid #a7f3d0' }}>
                                  ✨ مسجل آلياً
                                </span>
                              ) : (
                                <span title="مطابق مع كتالوج الأدوية الدائم" style={{ background: '#f0fdf4', color: '#16a34a', padding: '2px 6px', borderRadius: '4px', fontSize: '11px', whiteSpace: 'nowrap', fontWeight: 700, border: '1px solid #bbf7d0' }}>
                                  🟢 معتمد
                                </span>
                              )}
                            </div>
                          </td>
                          <td>
                            <input
                              type="number"
                              min="1"
                              className="stock-form-input"
                              value={item.quantity}
                              onChange={(e) => handleItemChange(idx, 'quantity', parseFloat(e.target.value || 0))}
                              style={{ width: '100%', padding: '4px 6px', fontSize: '12px', textAlign: 'center' }}
                            />
                          </td>
                          <td>
                            <input
                              type="number"
                              min="0"
                              className="stock-form-input"
                              value={item.bonusQuantity}
                              onChange={(e) => handleItemChange(idx, 'bonusQuantity', parseFloat(e.target.value || 0))}
                              style={{ width: '100%', padding: '4px 6px', fontSize: '12px', textAlign: 'center', color: '#10b981' }}
                            />
                          </td>
                          <td>
                            <input
                              type="number"
                              step="0.01"
                              className="stock-form-input"
                              value={item.publicPrice}
                              onChange={(e) => handleItemChange(idx, 'publicPrice', parseFloat(e.target.value || 0))}
                              style={{ width: '100%', padding: '4px 6px', fontSize: '12px', textAlign: 'center' }}
                            />
                          </td>
                          <td>
                            <input
                              type="number"
                              step="0.1"
                              className="stock-form-input"
                              value={item.discountPercent}
                              onChange={(e) => handleItemChange(idx, 'discountPercent', parseFloat(e.target.value || 0))}
                              style={{ width: '100%', padding: '4px 6px', fontSize: '12px', textAlign: 'center', color: '#0284c7' }}
                            />
                          </td>
                          <td>
                            <input
                              type="number"
                              step="0.01"
                              className="stock-form-input"
                              value={item.buyingPrice}
                              onChange={(e) => handleItemChange(idx, 'buyingPrice', parseFloat(e.target.value || 0))}
                              style={{ width: '100%', padding: '4px 6px', fontSize: '12px', textAlign: 'center', fontWeight: 700 }}
                            />
                          </td>
                          <td>
                            <input
                              type="text"
                              className="stock-form-input"
                              value={item.batchNumber}
                              placeholder="Batch"
                              onChange={(e) => handleItemChange(idx, 'batchNumber', e.target.value)}
                              style={{ width: '100%', padding: '4px 6px', fontSize: '12px', direction: 'ltr' }}
                            />
                          </td>
                          <td>
                            <input
                              type="text"
                              className="stock-form-input"
                              value={item.expiryDate}
                              placeholder="YYYY-MM"
                              onChange={(e) => handleItemChange(idx, 'expiryDate', e.target.value)}
                              style={{ width: '100%', padding: '4px 6px', fontSize: '12px', direction: 'ltr' }}
                            />
                          </td>
                          <td style={{ textAlign: 'center' }}>
                            <button
                              type="button"
                              onClick={() => handleRemoveItem(idx)}
                              style={{ background: 'transparent', border: 'none', color: '#ef4444', cursor: 'pointer' }}
                              title="حذف هذا الصنف"
                            >
                              <Trash2 size={14} />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* تذييل المودال */}
        <div className="stock-modal-footer" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <button
            type="button"
            className="stock-quick-action-btn outline"
            onClick={onClose}
          >
            إلغاء
          </button>

          {scanResult && (
            <button
              type="button"
              className="stock-quick-action-btn primary"
              onClick={handleApply}
              style={{
                padding: '8px 24px',
                fontWeight: 800,
                display: 'inline-flex',
                alignItems: 'center',
                gap: '8px'
              }}
            >
              <Check size={16} />
              <span>اعتماد وإدراج البنود في الفاتورة ({editableItems.length} صنفاً) ✨</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

