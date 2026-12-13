import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Pill, Search, AlertTriangle, Snowflake, Sparkles, Check, ChevronDown, RefreshCw, Layers, Plus } from 'lucide-react';
import { outstockSearchMedications, outstockGetSubstitutes, outstockGetMedicationByBarcode } from '../../../utils/outstockApiClient';
import { renderActiveIngredientBadges } from '../../../utils/activeIngredientsHelper';

// يتم الاعتماد كلياً على الكتالوج المركزي الحقيقي بالخادم دون أي قوائم أدوية افتراضية أو تجريبية
const REMOVED_LOCAL_FALLBACK = [];

// دالة تظليل الحروف المطابقة أثناء البحث لتسهيل القراءة وراحة العين
const highlightMatch = (text, query) => {
  if (!text || !query) return text;
  const q = query.trim();
  if (!q) return text;
  const lowerText = text.toLowerCase();
  const lowerQ = q.toLowerCase();
  const idx = lowerText.indexOf(lowerQ);
  if (idx === -1) return text;
  return (
    <span>
      {text.substring(0, idx)}
      <mark style={{
        background: '#fef08a',
        color: '#854d0e',
        padding: '0 2px',
        borderRadius: '3px',
        fontWeight: '900'
      }}>
        {text.substring(idx, idx + q.length)}
      </mark>
      {text.substring(idx + q.length)}
    </span>
  );
};

export default function MedicationAutocompleteInput({
  value = '',
  unitType = 'pack',
  selectedMed = null,
  onMedicationSelect,
  onSelect,
  onTextChange,
  onChange,
  placeholder = 'اسم الدواء أو التركيز (مثل: أوجمنتين 1 جم)...',
  required = true,
  disabled = false,
  inputRef = null,
  onAddNewMedication = null
}) {
  const [inputValue, setInputValue] = useState(value || '');
  const [suggestions, setSuggestions] = useState([]);
  const [isOpen, setIsOpen] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [substitutes, setSubstitutes] = useState([]);
  const [isLoadingSubs, setIsLoadingSubs] = useState(false);
  const [showSubstitutesModal, setShowSubstitutesModal] = useState(false);

  // إحداثيات وأبعاد القائمة المنسدلة الموسعة لضمان التنسيق العريض وملاءمة الشاشة
  const [dropdownCoords, setDropdownCoords] = useState({
    width: 720,
    top: 100,
    left: 14
  });

  const containerRef = useRef(null);
  const debounceTimerRef = useRef(null);
  const itemRefs = useRef([]);

  // حساب دقيق لعرض وموضع القائمة المنسدلة الموسعة لظهورها بشكل عريض ومريح للعين
  const calculateDropdownPosition = useCallback(() => {
    if (!containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;

    // العرض المستهدف الموسع: 720px إلى 740px أو عرض الشاشة المتاح
    const maxAllowedWidth = Math.max(300, viewportWidth - 28);
    const targetWidth = Math.min(740, maxAllowedWidth);

    // الحافة اليمنى لـ RTL
    let leftPos = rect.right - targetWidth;
    if (leftPos < 14) {
      leftPos = 14;
    }
    if (leftPos + targetWidth > viewportWidth - 14) {
      leftPos = Math.max(14, viewportWidth - 14 - targetWidth);
    }

    let topPos = rect.bottom + 6;
    if (viewportHeight - rect.bottom < 220 && rect.top > 260) {
      topPos = Math.max(14, rect.top - 410);
    }

    setDropdownCoords({
      width: Math.round(targetWidth),
      top: Math.round(topPos),
      left: Math.round(leftPos)
    });
  }, []);

  useEffect(() => {
    if (!isOpen) return;

    calculateDropdownPosition();
    const handleRecalc = () => calculateDropdownPosition();

    window.addEventListener('resize', handleRecalc);
    window.addEventListener('scroll', handleRecalc, true);

    return () => {
      window.removeEventListener('resize', handleRecalc);
      window.removeEventListener('scroll', handleRecalc, true);
    };
  }, [isOpen, calculateDropdownPosition, suggestions.length]);

  // التمرير التلقائي اللحظي في القائمة المنسدلة عند النزول والصعود بالأسهم
  useEffect(() => {
    if (activeIndex >= 0 && itemRefs.current[activeIndex]) {
      itemRefs.current[activeIndex].scrollIntoView({
        block: 'nearest',
        behavior: 'smooth'
      });
    }
  }, [activeIndex]);

  // مزامنة القيمة عند تغيرها خارجياً
  useEffect(() => {
    setInputValue(value || '');
  }, [value]);

  // إغلاق القائمة المنسدلة عند النقر خارج المكوّن
  useEffect(() => {
    const handleOutsideClick = (e) => {
      if (containerRef.current && !containerRef.current.contains(e.target)) {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, []);

  // دالة البحث التلقائي مع Debounce
  const handleInputChange = (e) => {
    const text = e.target.value;
    setInputValue(text);
    if (onTextChange) onTextChange(text);
    if (onChange) onChange(text);

    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
    }

    const clean = text.trim();
    if (clean.length < 2) {
      setSuggestions([]);
      setIsOpen(false);
      return;
    }

    debounceTimerRef.current = setTimeout(async () => {
      setIsLoading(true);
      try {
        // 1. الاستعلام من خادم الـ API لهيئة الدواء ودراج آي
        const res = await outstockSearchMedications(clean, 12);
        if (res?.success && Array.isArray(res.medications)) {
          setSuggestions(res.medications);
          setIsOpen(true);
          setActiveIndex(-1);
        } else {
          setSuggestions([]);
          setIsOpen(true);
          setActiveIndex(-1);
        }
      } catch (err) {
        console.warn('Medication autocomplete search error:', err);
        setIsOpen(true);
      } finally {
        setIsLoading(false);
      }
    }, 180);
  };

  // اختيار صنف من القائمة
  const handleSelectMedication = (med) => {
    const finalDisplayName = med.displayName || `${med.trade_name_ar || ''} (${med.trade_name_en || ''})`.trim() || med.name || '';
    setInputValue(finalDisplayName);
    setIsOpen(false);
    setSuggestions([]);

    if (onMedicationSelect) {
      onMedicationSelect(finalDisplayName, med);
    }
    if (onSelect) {
      onSelect(med, finalDisplayName);
    }
    if (onTextChange) {
      onTextChange(finalDisplayName);
    }
    if (onChange) {
      onChange(finalDisplayName);
    }
  };

  // التنقل بالأسهم واختيار بزر Enter أو قراءة الباركود بالسكانر اليدوي
  const handleKeyDown = async (e) => {
    if (e.key === 'Enter') {
      const trimmed = String(inputValue || '').trim();
      // فحص سريع إذا كان الإدخال باركود دولي (أرقام أو كود سكانر)
      if (/^\d{6,16}$/.test(trimmed)) {
        e.preventDefault();
        try {
          setIsLoading(true);
          // استعلام خادم الباركود مباشرة دون بيانات تجريبية
          const bRes = await outstockGetMedicationByBarcode(trimmed);
          if (bRes?.success && bRes.medication) {
            handleSelectMedication(bRes.medication);
            return;
          }
        } catch (bErr) {
          console.warn('Barcode scanner lookup error:', bErr);
        } finally {
          setIsLoading(false);
        }
      }

      if (isOpen && activeIndex >= 0 && activeIndex < suggestions.length) {
        e.preventDefault();
        handleSelectMedication(suggestions[activeIndex]);
        return;
      } else if (isOpen && suggestions.length > 0) {
        e.preventDefault();
        handleSelectMedication(suggestions[0]);
        return;
      }
    }

    if (!isOpen || suggestions.length === 0) return;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex(prev => (prev < suggestions.length - 1 ? prev + 1 : 0));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex(prev => (prev > 0 ? prev - 1 : suggestions.length - 1));
    } else if (e.key === 'Escape') {
      setIsOpen(false);
    }
  };

  // استعراض البدائل والمثائل للصنف الحالي (Drug Eye Equivalents)
  const handleFetchSubstitutes = async () => {
    if (!selectedMed?.generic_name) return;
    setIsLoadingSubs(true);
    setShowSubstitutesModal(true);
    try {
      const res = await outstockGetSubstitutes(selectedMed.generic_name, selectedMed.id);
      if (res?.success && Array.isArray(res.substitutes)) {
        setSubstitutes(res.substitutes);
      } else {
        setSubstitutes([]);
      }
    } catch (err) {
      console.warn('Failed to fetch substitutes:', err);
    } finally {
      setIsLoadingSubs(false);
    }
  };

  return (
    <div ref={containerRef} style={{ position: 'relative', width: '100%', flex: 1, zIndex: isOpen ? 9999 : 'auto' }}>
      {/* حقل الإدخال الذكي */}
      <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
        <input
          ref={inputRef}
          type="text"
          required={required}
          disabled={disabled}
          placeholder={placeholder}
          value={inputValue}
          onChange={handleInputChange}
          onFocus={() => {
            if (suggestions.length > 0 || (onAddNewMedication && inputValue.trim().length >= 1)) {
              setIsOpen(true);
            }
          }}
          onKeyDown={handleKeyDown}
          className="outstock-form-input"
          style={{
            paddingRight: '36px',
            paddingLeft: selectedMed ? '100px' : '36px',
            minHeight: '40px',
            fontSize: '13px',
            fontWeight: '600',
            borderColor: selectedMed ? '#0d9488' : undefined,
            backgroundColor: selectedMed ? '#f0fdfa' : undefined
          }}
        />

        {/* أيقونة البحث / التحميل في البداية */}
        <div style={{
          position: 'absolute',
          right: '10px',
          top: '50%',
          transform: 'translateY(-50%)',
          color: selectedMed ? '#0d9488' : '#94a3b8',
          display: 'flex',
          alignItems: 'center',
          pointerEvents: 'none'
        }}>
          {isLoading ? (
            <RefreshCw size={16} className="animate-spin" style={{ animation: 'spin 1s linear infinite' }} />
          ) : (
            <Pill size={16} />
          )}
        </div>

        {/* شارة السعر السريع أو زر استعراض البدائل داخل الحقل */}
        {selectedMed && (
          <div style={{
            position: 'absolute',
            left: '8px',
            top: '50%',
            transform: 'translateY(-50%)',
            display: 'flex',
            alignItems: 'center',
            gap: '4px'
          }}>
            <button
              type="button"
              onClick={handleFetchSubstitutes}
              title="عرض المثائل والبدائل المعتمدة (Drug Eye)"
              style={{
                background: '#e0f2fe',
                color: '#0369a1',
                border: '1px solid #bae6fd',
                borderRadius: '6px',
                padding: '2px 7px',
                fontSize: '11px',
                fontWeight: '700',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: '3px'
              }}
            >
              <Sparkles size={12} />
              <span>بدائل</span>
            </button>
          </div>
        )}
      </div>

      {/* شارة تنبيه أدوية الجدول أو الحفظ في الثلاجة تحت الحقل */}
      {selectedMed && (
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginTop: '4px', flexWrap: 'wrap' }}>
          {selectedMed.is_table_drug && (
            <span style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '4px',
              padding: '2px 8px',
              background: '#fef2f2',
              border: '1px solid #fecaca',
              borderRadius: '6px',
              fontSize: '11px',
              fontWeight: 'bold',
              color: '#dc2626'
            }}>
              <AlertTriangle size={12} />
              صنف جدول ومؤثرات عقلية (EDA Controlled)
            </span>
          )}

          {selectedMed.is_refrigerated && (
            <span style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '4px',
              padding: '2px 8px',
              background: '#eff6ff',
              border: '1px solid #bfdbfe',
              borderRadius: '6px',
              fontSize: '11px',
              fontWeight: 'bold',
              color: '#2563eb'
            }}>
              <Snowflake size={12} />
              يحفظ بالثلاجة (2-8°C)
            </span>
          )}

          {selectedMed.pack_size > 1 && (
            <span style={{
              fontSize: '11px',
              color: '#64748b',
              fontWeight: '600'
            }}>
              📦 العلبة تحتوي على {selectedMed.pack_size} {selectedMed.unit_name || 'شرائط'} (سعر الشريط: {selectedMed.unit_price} ج.م)
            </span>
          )}
        </div>
      )}

      {/* ── القائمة المنسدلة الذكية الموسعة (Expanded High-Comfort Autocomplete Dropdown) ── */}
      {isOpen && (suggestions.length > 0 || (onAddNewMedication && inputValue.trim().length >= 1)) && (
        <div
          style={{
            position: 'fixed',
            top: `${dropdownCoords.top || 100}px`,
            left: `${dropdownCoords.left || 14}px`,
            width: `${dropdownCoords.width}px`,
            maxWidth: 'calc(100vw - 20px)',
            background: '#ffffff',
            border: '1.5px solid #0d9488',
            borderRadius: '16px',
            boxShadow: '0 22px 50px -10px rgba(15, 23, 42, 0.35), 0 0 0 1px rgba(13, 148, 136, 0.15)',
            maxHeight: '420px',
            overflowY: 'auto',
            zIndex: 125000,
            padding: '10px',
            direction: 'rtl'
          }}
        >
          {suggestions.length > 0 ? (
            <>
              {/* شريط معلومات رأس القائمة الذكي */}
              <div
                style={{
                  padding: '9px 14px',
                  fontSize: '12px',
                  fontWeight: '800',
                  color: '#334155',
                  background: 'linear-gradient(135deg, #f0fdfa 0%, #f8fafc 100%)',
                  borderRadius: '11px',
                  marginBottom: '8px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  border: '1px solid #ccfbf1',
                  flexWrap: 'wrap',
                  gap: '6px'
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', color: '#0f766e' }}>
                  <Pill size={15} color="#0d9488" />
                  <span>نتائج كتالوج الأدوية المعتمد (هيئة الدواء المصرية & Drug Eye) — {suggestions.length} صنف</span>
                </div>
                <div style={{
                  fontSize: '11px',
                  color: '#475569',
                  background: '#ffffff',
                  padding: '3px 10px',
                  borderRadius: '7px',
                  border: '1px solid #e2e8f0',
                  fontWeight: '700'
                }}>
                  استخدم الأسهم ⬇️ ⬆️ للتنقل • اضغط <strong style={{ color: '#0d9488' }}>Enter</strong> للاختيار • <span style={{ color: '#94a3b8' }}>Esc</span> للإلغاء
                </div>
              </div>

              {suggestions.map((med, idx) => {
                const isSelected = activeIndex === idx;
                const packPrice = parseFloat(med.public_price || 0);
                const unitPrice = parseFloat(med.unit_price || (packPrice / (med.pack_size || 1))).toFixed(2);

                return (
                  <div
                    key={med.id || idx}
                    ref={(el) => (itemRefs.current[idx] = el)}
                    onClick={() => handleSelectMedication(med)}
                    onMouseEnter={() => setActiveIndex(idx)}
                    style={{
                      padding: '12px 14px',
                      borderRadius: '12px',
                      cursor: 'pointer',
                      backgroundColor: isSelected ? '#f0fdfa' : '#ffffff',
                      border: isSelected ? '1.5px solid #0d9488' : '1px solid #e2e8f0',
                      borderRight: isSelected ? '5px solid #0d9488' : '1px solid #e2e8f0',
                      boxShadow: isSelected ? '0 4px 14px rgba(13, 148, 136, 0.15)' : 'none',
                      marginBottom: '6px',
                      transition: 'all 0.12s ease',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '8px'
                    }}
                  >
                    {/* ── السطر الأول: الاسم التجاري العربي والإنجليزي + شارات الجدول/الثلاجة + الأسعار الرسمية ── */}
                    <div style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: '12px',
                      flexWrap: 'wrap'
                    }}>
                      {/* الجانب الأيمن: الأيقونة والأسماء والشارات */}
                      <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap', flex: 1, minWidth: '240px' }}>
                        <div style={{
                          width: '32px',
                          height: '32px',
                          borderRadius: '8px',
                          background: isSelected ? '#ccfbf1' : '#f1f5f9',
                          color: isSelected ? '#0d9488' : '#64748b',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          flexShrink: 0
                        }}>
                          <Pill size={17} />
                        </div>

                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                          <span style={{
                            fontWeight: '900',
                            fontSize: '14.5px',
                            color: isSelected ? '#0f766e' : '#0f172a',
                            letterSpacing: '-0.2px'
                          }}>
                            {highlightMatch(med.trade_name_ar, inputValue)}
                          </span>

                          <span style={{
                            fontSize: '12px',
                            color: '#475569',
                            direction: 'ltr',
                            fontWeight: '700',
                            background: isSelected ? '#ffffff' : '#f8fafc',
                            padding: '2px 8px',
                            borderRadius: '6px',
                            border: '1px solid #e2e8f0'
                          }}>
                            {highlightMatch(med.trade_name_en, inputValue)}
                          </span>

                          {(med.item_type === 'cosmetics' || med.item_type === 'cosmetic' || (med.category && med.category.includes('تجميل')) || (med.department && med.department.includes('تجميل'))) ? (
                            <span style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '3px',
                              padding: '2px 7px',
                              background: '#fdf2f8',
                              color: '#db2777',
                              border: '1px solid #fbcfe8',
                              borderRadius: '6px',
                              fontSize: '11px',
                              fontWeight: '800'
                            }}>
                              💄 مستحضرات تجميل
                            </span>
                          ) : (
                            <span style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '3px',
                              padding: '2px 7px',
                              background: '#ecfdf5',
                              color: '#059669',
                              border: '1px solid #a7f3d0',
                              borderRadius: '6px',
                              fontSize: '11px',
                              fontWeight: '800'
                            }}>
                              💊 صنف دوائي
                            </span>
                          )}

                          {med.is_table_drug && (
                            <span style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '4px',
                              padding: '2px 7px',
                              background: '#fee2e2',
                              color: '#b91c1c',
                              border: '1px solid #fca5a5',
                              borderRadius: '6px',
                              fontSize: '11px',
                              fontWeight: '900'
                            }}>
                              <AlertTriangle size={12} />
                              <span>صنف جدول</span>
                            </span>
                          )}

                          {med.is_refrigerated && (
                            <span style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '4px',
                              padding: '2px 7px',
                              background: '#eff6ff',
                              color: '#1d4ed8',
                              border: '1px solid #bfdbfe',
                              borderRadius: '6px',
                              fontSize: '11px',
                              fontWeight: '800'
                            }}>
                              <Snowflake size={12} />
                              <span>ثلاجة (2-8°C)</span>
                            </span>
                          )}
                        </div>
                      </div>

                      {/* الجانب الأيسر: بطاقات الأسعار الرسمية البارزة */}
                      <div style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '8px',
                        flexShrink: 0
                      }}>
                        <div style={{
                          background: '#ecfdf5',
                          color: '#065f46',
                          border: '1.5px solid #a7f3d0',
                          padding: '4px 11px',
                          borderRadius: '8px',
                          display: 'flex',
                          alignItems: 'center',
                          gap: '5px'
                        }}>
                          <span style={{ fontSize: '11px', fontWeight: '700', color: '#047857' }}>سعر العلبة:</span>
                          <span style={{ fontSize: '13.5px', fontWeight: '900' }}>{packPrice} ج.م</span>
                        </div>

                        {med.pack_size > 1 && (
                          <div style={{
                            background: '#f0f9ff',
                            color: '#0369a1',
                            border: '1.5px solid #bae6fd',
                            padding: '4px 10px',
                            borderRadius: '8px',
                            display: 'flex',
                            alignItems: 'center',
                            gap: '5px'
                          }}>
                            <span style={{ fontSize: '11px', fontWeight: '700' }}>{med.unit_name || 'شريط'}:</span>
                            <span style={{ fontSize: '13px', fontWeight: '900', color: '#075985' }}>{unitPrice} ج.م</span>
                            <span style={{ fontSize: '10.5px', color: '#64748b' }}>({med.pack_size} شرائط)</span>
                          </div>
                        )}
                      </div>
                    </div>

                    {/* ── السطر الثاني: التفاصيل العلمية والصيدلانية في صف عريض مريح للعين ── */}
                    <div style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: '12px',
                      background: isSelected ? 'rgba(255, 255, 255, 0.9)' : '#f8fafc',
                      padding: '6px 12px',
                      borderRadius: '8px',
                      border: '1px solid #f1f5f9',
                      fontSize: '11.5px',
                      flexWrap: 'wrap'
                    }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap', flex: 1 }}>
                        {/* المادة الفعالة */}
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
                          <span style={{ color: '#64748b', fontWeight: '700' }}>🧬 المادة الفعالة:</span>
                          <span style={{
                            color: '#0369a1',
                            fontWeight: '800',
                            background: '#e0f2fe',
                            padding: '1px 8px',
                            borderRadius: '5px'
                          }}>
                            {highlightMatch(med.generic_name || 'غير محدد', inputValue)}
                          </span>
                        </span>

                        {/* الشكل الصيدلي والتركيز */}
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
                          <span style={{ color: '#64748b', fontWeight: '700' }}>💊 الشكل والتركيز:</span>
                          <span style={{ color: '#334155', fontWeight: '800' }}>
                            {med.dosage_form || 'أقراص'}{med.strength ? ` (${med.strength})` : ''}
                          </span>
                        </span>

                        {/* الشركة المصنعة */}
                        {med.manufacturer && (
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
                            <span style={{ color: '#64748b', fontWeight: '700' }}>🏢 الشركة:</span>
                            <span style={{ color: '#475569', fontWeight: '700' }}>{med.manufacturer}</span>
                          </span>
                        )}
                      </div>

                      {/* مؤشر الاختيار السريع عند التمرير بالماوس أو الأسهم */}
                      <div style={{
                        fontSize: '11px',
                        fontWeight: '800',
                        color: isSelected ? '#0d9488' : 'transparent',
                        display: 'flex',
                        alignItems: 'center',
                        gap: '4px',
                        flexShrink: 0
                      }}>
                        <span>اضغط للاختيار</span>
                        <span style={{
                          background: '#ccfbf1',
                          padding: '2px 6px',
                          borderRadius: '4px',
                          fontSize: '10.5px'
                        }}>↵ Enter</span>
                      </div>
                    </div>
                  </div>
                );
              })}
            </>
          ) : (
            <div style={{ padding: '20px 16px', textAlign: 'center', color: '#64748b', fontSize: '13px', background: '#f8fafc', borderRadius: '12px', border: '1px dashed #cbd5e1' }}>
              <div style={{ marginBottom: '6px', fontWeight: '800', color: '#334155', fontSize: '14px' }}>
                🔍 لا توجد أدوية مطابقة لـ "{inputValue.trim()}" في الكتالوج المعتمد
              </div>
              <div style={{ fontSize: '12px', color: '#64748b' }}>
                يمكنك الضغط على الزر أدناه لتسجيل هذا الدواء فوراً باسمه وسعره وطلبه للعميل
              </div>
            </div>
          )}

          {/* زر إضافة دواء غير مسجل */}
          {onAddNewMedication && inputValue.trim().length >= 1 && (
            <div
              onClick={(e) => {
                e.stopPropagation();
                setIsOpen(false);
                onAddNewMedication(inputValue.trim());
              }}
              style={{
                marginTop: '8px',
                padding: '12px 16px',
                background: 'linear-gradient(135deg, #f0fdf4 0%, #ecfdf5 100%)',
                border: '1.5px dashed #10b981',
                borderRadius: '12px',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                transition: 'all 0.15s ease'
              }}
              onMouseEnter={(e) => { e.currentTarget.style.background = '#dcfce7'; }}
              onMouseLeave={(e) => { e.currentTarget.style.background = 'linear-gradient(135deg, #f0fdf4 0%, #ecfdf5 100%)'; }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: '#065f46', fontWeight: '800', fontSize: '13.5px' }}>
                <Plus size={18} color="#059669" />
                <span>+ تسجيل وإضافة دواء غير مسجل: <strong style={{ textDecoration: 'underline' }}>"{inputValue.trim()}"</strong></span>
              </div>
              <span
                style={{
                  background: '#059669',
                  color: '#ffffff',
                  fontSize: '11.5px',
                  fontWeight: '800',
                  padding: '4px 12px',
                  borderRadius: '8px',
                  boxShadow: '0 2px 6px rgba(5, 150, 105, 0.25)'
                }}
              >
                تسجيل فوري بالكتالوج والطلب ⚡
              </span>
            </div>
          )}
        </div>
      )}

      {/* ── نافذة استعراض المثائل والبدائل الدوائية (Drug Eye Modal) ── */}
      {showSubstitutesModal && (
        <div style={{
          position: 'fixed',
          inset: 0,
          backgroundColor: 'rgba(15, 23, 42, 0.65)',
          backdropFilter: 'blur(3px)',
          zIndex: 130000,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '16px'
        }}>
          <div style={{
            background: '#ffffff',
            borderRadius: '16px',
            width: '100%',
            maxWidth: '560px',
            maxHeight: '85vh',
            display: 'flex',
            flexDirection: 'column',
            boxShadow: '0 20px 40px rgba(0,0,0,0.25)',
            border: '1.5px solid #cbd5e1'
          }}>
            <div style={{
              padding: '16px',
              borderBottom: '1px solid #e2e8f0',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              background: '#f8fafc',
              borderTopLeftRadius: '16px',
              borderTopRightRadius: '16px'
            }}>
              <div>
                <h3 style={{ margin: 0, fontSize: '15px', fontWeight: '900', color: '#0f172a', display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <Sparkles size={18} color="#0284c7" />
                  <span>المثائل والبدائل المعتمدة (منظومة Drug Eye)</span>
                </h3>
                <div style={{ fontSize: '12px', color: '#64748b', marginTop: '3px' }}>
                  <span style={{ fontWeight: '700', display: 'block', marginBottom: '2px' }}>المادة الفعالة:</span>
                  {renderActiveIngredientBadges(selectedMed?.generic_name, selectedMed?.active_ingredients_list)}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowSubstitutesModal(false)}
                className="outstock-modal-close"
              >
                ✕
              </button>
            </div>

            <div style={{ padding: '16px', overflowY: 'auto', flex: 1 }}>
              {isLoadingSubs ? (
                <div style={{ textAlign: 'center', padding: '30px', color: '#64748b' }}>
                  <RefreshCw size={24} className="animate-spin" style={{ animation: 'spin 1s linear infinite', margin: '0 auto 10px' }} />
                  <div>جاري البحث عن البدائل والمثائل في قاعدة بيانات الأدوية...</div>
                </div>
              ) : substitutes.length === 0 ? (
                <div style={{ textAlign: 'center', padding: '30px', color: '#94a3b8' }}>
                  لا توجد بدائل مسجلة بنفس المادة الفعالة حالياً.
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                  {substitutes.map((sub, idx) => (
                    <div
                      key={sub.id || idx}
                      style={{
                        border: '1.5px solid #e2e8f0',
                        borderRadius: '10px',
                        padding: '10px 14px',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        background: '#ffffff',
                        transition: 'all 0.15s ease'
                      }}
                    >
                      <div>
                        <div style={{ fontWeight: '800', fontSize: '13.5px', color: '#0f172a' }}>
                          {sub.trade_name_ar} ({sub.trade_name_en})
                        </div>
                        <div style={{ fontSize: '11.5px', color: '#64748b', marginTop: '2px' }}>
                          {sub.dosage_form} • الشركة: {sub.manufacturer || 'محلية'}
                        </div>
                        <div style={{ fontSize: '12px', fontWeight: '700', color: '#0d9488', marginTop: '4px' }}>
                          علبة: {sub.public_price} ج.م {sub.pack_size > 1 && `(شريط: ${sub.unit_price} ج.م)`}
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => {
                          handleSelectMedication(sub);
                          setShowSubstitutesModal(false);
                        }}
                        className="outstock-btn outstock-btn-primary"
                        style={{ padding: '6px 12px', fontSize: '12px', flexShrink: 0 }}
                      >
                        <Check size={14} />
                        <span>اختيار البديل</span>
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div style={{ padding: '12px 16px', background: '#f8fafc', borderTop: '1px solid #e2e8f0', textAlign: 'left', borderBottomLeftRadius: '16px', borderBottomRightRadius: '16px' }}>
              <button
                type="button"
                onClick={() => setShowSubstitutesModal(false)}
                className="outstock-btn outstock-btn-secondary"
                style={{ padding: '6px 16px', fontSize: '12.5px' }}
              >
                إغلاق
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
