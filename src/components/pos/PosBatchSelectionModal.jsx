import React, { useEffect, useState, useRef } from 'react';
import { Calendar, Package, AlertTriangle, CheckCircle2, X, Zap, Clock, PlusCircle, Sparkles } from 'lucide-react';
import { checkBatchExpiryStatus } from '../../utils/posEngine';

/**
 * PosBatchSelectionModal.jsx
 * نافذة منبثقة سريعة لاختيار تشغيلة وتاريخ صلاحية الصنف (FEFO Strategy)
 * - تدعم الاختيار الفوري للتشغيلات الحقيقية بنظام FEFO (الأقرب انتهاءً أولاً).
 * - تدعم لوحة المفاتيح 100%: أرقام [1..9], الأسهم + Enter, زر [Alt+N] لإدخال تشغيلة من العلبة.
 * - تتيح للصيدلي إدخال رقم التشغيلة وتاريخ الصلاحية مباشرة من العلبة في حال عدم وجود تشغيلات مسجلة أو استلام صنف جديد.
 */
export default function PosBatchSelectionModal({
  isOpen,
  product,
  onSelectBatch,
  onClose
}) {
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [isManualMode, setIsManualMode] = useState(false);
  const [manualBatchNumber, setManualBatchNumber] = useState('');
  const [manualExpiryDate, setManualExpiryDate] = useState('');
  const containerRef = useRef(null);
  const manualBatchInputRef = useRef(null);

  const batches = React.useMemo(() => {
    if (!product || !Array.isArray(product.batches) || product.batches.length === 0) {
      return [];
    }
    // استبعاد التشغيلات المحظورة رقابياً وترتيب الباقي تصاعدياً بالأقرب انتهاءً (FEFO)
    return [...product.batches]
      .filter((b) => !b.isQuarantined && !b.is_quarantined)
      .sort((a, b) => {
        const dateA = new Date(a.expiryDate || a.expiry_date || '2099-12-31').getTime();
        const dateB = new Date(b.expiryDate || b.expiry_date || '2099-12-31').getTime();
        return dateA - dateB;
      });
  }, [product]);

  useEffect(() => {
    if (isOpen) {
      setSelectedIndex(0);
      setManualBatchNumber('');
      setManualExpiryDate('');
      // إذا لم تكن هناك تشغيلات مسجلة، نفتح وضع الإدخال اليدوي فوراً
      if (batches.length === 0) {
        setIsManualMode(true);
      } else {
        setIsManualMode(false);
      }
    }
  }, [isOpen, batches.length]);

  useEffect(() => {
    if (isManualMode && manualBatchInputRef.current) {
      manualBatchInputRef.current.focus();
    }
  }, [isManualMode]);

  // إدارة اختصارات الكيبورد (1..9, Arrows, Enter, Esc, Alt+N)
  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e) => {
      // التبديل إلى وضع إدخال تشغيلة من العلبة [Alt+N]
      if (e.altKey && (e.key === 'n' || e.key === 'N' || e.key === 'ى' || e.key === 'لا')) {
        e.preventDefault();
        setIsManualMode((prev) => !prev);
        return;
      }

      if (e.key === 'Escape') {
        e.preventDefault();
        onClose?.();
        return;
      }

      // في حالة وضع الإدخال اليدوي
      if (isManualMode) {
        if (e.key === 'Enter') {
          e.preventDefault();
          handleConfirmManualBatch();
        }
        return;
      }

      // في حالة قائمة التشغيلات
      if (batches.length > 0) {
        if (e.key >= '1' && e.key <= '9') {
          const num = parseInt(e.key, 10) - 1;
          if (batches[num]) {
            e.preventDefault();
            onSelectBatch?.(batches[num]);
            return;
          }
        }

        if (e.key === 'ArrowDown') {
          e.preventDefault();
          setSelectedIndex((prev) => (prev + 1) % batches.length);
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          setSelectedIndex((prev) => (prev - 1 + batches.length) % batches.length);
        } else if (e.key === 'Enter') {
          e.preventDefault();
          if (batches[selectedIndex]) {
            onSelectBatch?.(batches[selectedIndex]);
          }
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, isManualMode, batches, selectedIndex, manualBatchNumber, manualExpiryDate, onSelectBatch, onClose]);

  const handleConfirmManualBatch = () => {
    const cleanNum = manualBatchNumber.trim().toUpperCase() || `BOX-${new Date().toISOString().slice(2, 7).replace(/-/g, '')}`;
    let cleanExp = manualExpiryDate.trim();

    // تنسيق تلقائي إذا أدخل الصنف كـ MM/YY أو MM/YYYY
    if (/^\d{2}\/\d{2}$/.test(cleanExp)) {
      const [m, y] = cleanExp.split('/');
      cleanExp = `20${y}-${m}-28`;
    } else if (/^\d{2}\/\d{4}$/.test(cleanExp)) {
      const [m, y] = cleanExp.split('/');
      cleanExp = `${y}-${m}-28`;
    } else if (!cleanExp || !/^\d{4}-\d{2}-\d{2}$/.test(cleanExp)) {
      // تاريخ افتراضي سنتين قادمتين
      const d = new Date();
      d.setFullYear(d.getFullYear() + 2);
      cleanExp = d.toISOString().slice(0, 10);
    }

    const manualBatchObj = {
      id: null,
      batchNo: cleanNum,
      batchNumber: cleanNum,
      expiryDate: cleanExp,
      costPrice: product?.costPrice || (product?.publicPrice ? product.publicPrice * 0.75 : 0),
      qtyBase: 0,
      isProvisional: true
    };

    onSelectBatch?.(manualBatchObj);
  };

  if (!isOpen || !product) return null;

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 999998,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: 'rgba(15, 23, 42, 0.45)',
        backdropFilter: 'blur(8px)',
        WebkitBackdropFilter: 'blur(8px)',
        direction: 'rtl',
        animation: 'posFadeIn 0.15s ease-out'
      }}
    >
      <div
        ref={containerRef}
        style={{
          width: '560px',
          maxWidth: '94vw',
          maxHeight: '88vh',
          background: '#ffffff',
          border: '1.5px solid #cbd5e1',
          boxShadow: '0 25px 60px -15px rgba(0, 0, 0, 0.35)',
          borderRadius: '20px',
          padding: '20px',
          display: 'flex',
          flexDirection: 'column',
          gap: '14px',
          position: 'relative',
          overflow: 'hidden'
        }}
      >
        {/* زر الإغلاق */}
        <button
          type="button"
          onClick={onClose}
          style={{
            position: 'absolute',
            top: '16px',
            left: '16px',
            background: 'transparent',
            border: 'none',
            color: '#64748b',
            cursor: 'pointer',
            padding: '6px',
            borderRadius: '8px'
          }}
        >
          <X size={18} />
        </button>

        {/* رأس المودال ومعلومات الصنف */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
          <div
            style={{
              width: '42px',
              height: '42px',
              borderRadius: '12px',
              background: '#fef3c7',
              border: '1.5px solid #fde68a',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: '#d97706',
              flexShrink: 0
            }}
          >
            <Clock size={22} />
          </div>
          <div>
            <div style={{ fontSize: '15px', fontWeight: 900, color: '#0f172a' }}>
              اختيار تشغيلة وتاريخ الصلاحية (FEFO Strategy)
            </div>
            <div style={{ fontSize: '12.5px', color: '#475569', fontWeight: 700, marginTop: '2px' }}>
              الصنف: <strong style={{ color: '#0f766e' }}>{product.tradeNameAr}</strong> ({product.tradeNameEn})
            </div>
          </div>
        </div>

        {/* شريط الأوضاع والتبديل */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
          <div style={{ display: 'flex', gap: '6px' }}>
            {batches.length > 0 && (
              <button
                type="button"
                onClick={() => setIsManualMode(false)}
                style={{
                  padding: '6px 12px',
                  borderRadius: '8px',
                  border: !isManualMode ? '1.5px solid #0d9488' : '1px solid #cbd5e1',
                  background: !isManualMode ? '#f0fdfa' : '#ffffff',
                  color: !isManualMode ? '#0f766e' : '#64748b',
                  fontSize: '11.5px',
                  fontWeight: 800,
                  cursor: 'pointer'
                }}
              >
                تشغيلات الفرع المسجلة ({batches.length})
              </button>
            )}
            <button
              type="button"
              onClick={() => setIsManualMode(true)}
              style={{
                padding: '6px 12px',
                borderRadius: '8px',
                border: isManualMode ? '1.5px solid #d97706' : '1px solid #cbd5e1',
                background: isManualMode ? '#fffbeb' : '#ffffff',
                color: isManualMode ? '#b45309' : '#64748b',
                fontSize: '11.5px',
                fontWeight: 800,
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '4px'
              }}
            >
              <PlusCircle size={13} />
              إدخال تشغيلة من العلبة [Alt+N]
            </button>
          </div>
          <span style={{ fontSize: '11px', color: '#059669', fontWeight: 800 }}>الأقرب انتهاءً موصى به أولاً</span>
        </div>

        {/* جسم المودال: الوضع اليدوي من العلبة أو قائمة التشغيلات */}
        {isManualMode ? (
          <div
            style={{
              background: '#f8fafc',
              border: '1.5px dashed #cbd5e1',
              borderRadius: '12px',
              padding: '16px',
              display: 'flex',
              flexDirection: 'column',
              gap: '12px'
            }}
          >
            <div style={{ fontSize: '12px', fontWeight: 800, color: '#334155' }}>
              📦 قم بقراءة أو إدخال رقم التشغيلة وتاريخ الانتهاء المطبوعين على علبة الدواء مباشرة:
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
              <div>
                <label style={{ fontSize: '11.5px', fontWeight: 800, color: '#475569', display: 'block', marginBottom: '4px' }}>
                  رقم التشغيلة (Batch / Lot No):
                </label>
                <input
                  ref={manualBatchInputRef}
                  type="text"
                  placeholder="مثال: 240801 أو B12"
                  value={manualBatchNumber}
                  onChange={(e) => setManualBatchNumber(e.target.value)}
                  style={{
                    width: '100%',
                    padding: '8px 12px',
                    borderRadius: '8px',
                    border: '1.5px solid #cbd5e1',
                    fontSize: '13px',
                    fontWeight: 800,
                    direction: 'ltr',
                    textAlign: 'right'
                  }}
                />
              </div>

              <div>
                <label style={{ fontSize: '11.5px', fontWeight: 800, color: '#475569', display: 'block', marginBottom: '4px' }}>
                  تاريخ الصلاحية (MM/YY أو YYYY-MM-DD):
                </label>
                <input
                  type="text"
                  placeholder="مثال: 08/27 أو 2027-08-30"
                  value={manualExpiryDate}
                  onChange={(e) => setManualExpiryDate(e.target.value)}
                  style={{
                    width: '100%',
                    padding: '8px 12px',
                    borderRadius: '8px',
                    border: '1.5px solid #cbd5e1',
                    fontSize: '13px',
                    fontWeight: 800,
                    direction: 'ltr',
                    textAlign: 'right'
                  }}
                />
              </div>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: '4px' }}>
              <span style={{ fontSize: '11px', color: '#64748b' }}>💡 سيتم تثبيت هذه التشغيلة على الفاتورة وتوثيقها مخزنياً</span>
              <button
                type="button"
                onClick={handleConfirmManualBatch}
                style={{
                  padding: '8px 18px',
                  borderRadius: '8px',
                  background: '#0d9488',
                  color: '#ffffff',
                  border: 'none',
                  fontSize: '12.5px',
                  fontWeight: 900,
                  cursor: 'pointer'
                }}
              >
                تأكيد واعتماد التشغيلة [Enter]
              </button>
            </div>
          </div>
        ) : (
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: '8px',
              maxHeight: '340px',
              overflowY: 'auto',
              padding: '2px'
            }}
          >
            {batches.map((batch, idx) => {
              const isSelected = selectedIndex === idx;
              const isFirst = idx === 0;
              const expiryDate = batch.expiryDate || batch.expiry_date;
              const expiryStatus = checkBatchExpiryStatus(expiryDate);
              const batchNo = batch.batchNo || batch.batchNumber || batch.batch_number || `B-${idx + 1}`;
              const qty = batch.branch_stock_on_hand !== undefined
                ? batch.branch_stock_on_hand
                : (batch.batch_qty !== undefined ? batch.batch_qty : (batch.qtyBase !== undefined ? batch.qtyBase : 0));

              return (
                <div
                  key={batch.id || `b_${idx}`}
                  onClick={() => onSelectBatch?.(batch)}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '12px 14px',
                    borderRadius: '12px',
                    border: isSelected
                      ? '2px solid #0d9488'
                      : isFirst
                      ? '1.5px solid #a7f3d0'
                      : '1px solid #e2e8f0',
                    background: isSelected
                      ? '#f0fdfa'
                      : '#ffffff',
                    boxShadow: isSelected
                      ? '0 4px 12px rgba(13, 148, 136, 0.15)'
                      : '0 1px 3px rgba(0,0,0,0.02)',
                    cursor: 'pointer',
                    transition: 'all 0.15s ease'
                  }}
                >
                  {/* الجانب الأيمن: رقم الترتيب ورقم التشغيلة */}
                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                    <span
                      style={{
                        width: '26px',
                        height: '26px',
                        borderRadius: '8px',
                        background: isSelected ? '#0d9488' : '#f1f5f9',
                        color: isSelected ? '#ffffff' : '#475569',
                        fontSize: '12px',
                        fontWeight: 900,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center'
                      }}
                    >
                      {idx + 1}
                    </span>

                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                        <span style={{ fontSize: '13.5px', fontWeight: 900, color: '#0f172a' }}>
                          تشغيلة: {batchNo}
                        </span>
                        {isFirst && (
                          <span
                            style={{
                              padding: '1px 6px',
                              borderRadius: '6px',
                              background: '#dcfce7',
                              color: '#15803d',
                              fontSize: '10px',
                              fontWeight: 900
                            }}
                          >
                            ★ موصى به للبيع (FEFO)
                          </span>
                        )}
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginTop: '2px', fontSize: '11.5px', color: '#64748b' }}>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '3px' }}>
                          <Calendar size={12} color="#0d9488" />
                          صلاحية: <strong style={{ color: expiryStatus.isNearExpiry ? '#d97706' : '#0f172a' }}>{expiryDate || 'غير محدد'}</strong>
                        </span>
                        <span>•</span>
                        <span>الرصيد بالفرع: <strong style={{ color: '#059669' }}>{qty}</strong> {product.baseUnit || 'علبة'}</span>
                      </div>
                    </div>
                  </div>

                  {/* الجانب الأيسر: حالة الصلاحية وزر الاختيار */}
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <span
                      style={{
                        padding: '3px 8px',
                        borderRadius: '8px',
                        fontSize: '11px',
                        fontWeight: 800,
                        background: expiryStatus.isExpired
                          ? '#fef2f2'
                          : expiryStatus.isNearExpiry
                          ? '#fffbeb'
                          : '#f0fdf4',
                        color: expiryStatus.isExpired
                          ? '#b91c1c'
                          : expiryStatus.isNearExpiry
                          ? '#b45309'
                          : '#15803d',
                        border: `1px solid ${
                          expiryStatus.isExpired
                            ? '#fecaca'
                            : expiryStatus.isNearExpiry
                            ? '#fde68a'
                            : '#bbf7d0'
                        }`
                      }}
                    >
                      {expiryStatus.label}
                    </span>

                    <button
                      type="button"
                      style={{
                        padding: '6px 12px',
                        borderRadius: '8px',
                        background: isSelected ? '#0d9488' : '#f1f5f9',
                        color: isSelected ? '#ffffff' : '#334155',
                        border: 'none',
                        fontSize: '11.5px',
                        fontWeight: 800,
                        cursor: 'pointer'
                      }}
                    >
                      اختيار [{idx + 1}]
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* ذيل المودال */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderTop: '1px solid #f1f5f9', paddingTop: '12px' }}>
          <span style={{ fontSize: '11.5px', color: '#64748b' }}>💡 اضغط [1..9] للاختيار الفوري أو [Enter] للتأكيد</span>
          <button
            type="button"
            onClick={onClose}
            style={{
              padding: '8px 16px',
              borderRadius: '9px',
              background: '#f1f5f9',
              border: '1px solid #cbd5e1',
              color: '#475569',
              fontSize: '12.5px',
              fontWeight: 800,
              cursor: 'pointer'
            }}
          >
            إلغاء [Esc]
          </button>
        </div>
      </div>
    </div>
  );
}
