import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  Search,
  Save,
  RotateCcw,
  Send,
  CheckCircle2,
  AlertTriangle,
  Sparkles,
  FileText,
  Eye,
  Check,
  ToggleLeft,
  ToggleRight,
  Copy,
  RefreshCw,
  Code2,
  MessageSquare
} from 'lucide-react';
import {
  outstockGetWhatsappTemplates,
  outstockSaveWhatsappTemplates,
  outstockResetWhatsappTemplates,
  outstockTestSendWhatsappTemplate
} from '../../../utils/outstockApiClient';
import {
  OUTSTOCK_TEMPLATE_GROUPS,
  OUTSTOCK_TEMPLATE_CATALOG,
  VARIABLE_LABELS_AR,
  renderOutstockClientTemplate,
  validateOutstockTemplatePlaceholders,
  setCachedOutstockTemplates
} from '../../../utils/outstockWhatsappTemplates';

function renderWhatsAppFormattedHtml(text) {
  const escaped = String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  return escaped
    .replace(/\*([^*]+)\*/g, '<strong>$1</strong>')
    .replace(/~([^~]+)~/g, '<del style="color:#64748b;">$1</del>')
    .replace(/_([^_]+)_/g, '<em>$1</em>')
    .replace(/\n/g, '<br/>');
}

export default function OutstockTemplatesStudioTab({ showToast, ownerPhones = [], waStatus = 'DISCONNECTED' }) {
  const [groups, setGroups] = useState(OUTSTOCK_TEMPLATE_GROUPS);
  const [catalog, setCatalog] = useState(OUTSTOCK_TEMPLATE_CATALOG);
  const [config, setConfig] = useState(null);
  const [isLoading, setIsLoading] = useState(true);

  const [selectedGroup, setSelectedGroup] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [onlyCustomized, setOnlyCustomized] = useState(false);
  const [selectedKey, setSelectedKey] = useState(OUTSTOCK_TEMPLATE_CATALOG[0].key);

  const [draftText, setDraftText] = useState('');
  const [draftEnabled, setDraftEnabled] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [isResetting, setIsResetting] = useState(false);
  const [isTesting, setIsTesting] = useState(false);
  const [testPhone, setTestPhone] = useState('');
  const [copiedPreview, setCopiedPreview] = useState(false);

  const textareaRef = useRef(null);

  const loadTemplates = async () => {
    setIsLoading(true);
    try {
      const res = await outstockGetWhatsappTemplates();
      if (res?.success) {
        if (Array.isArray(res.groups) && res.groups.length > 0) setGroups(res.groups);
        if (Array.isArray(res.catalog) && res.catalog.length > 0) setCatalog(res.catalog);
        if (res.config) {
          setConfig(res.config);
          setCachedOutstockTemplates(res.config);
        }
      }
    } catch (err) {
      showToast?.(`⚠️ تعذر تحميل القوالب: ${err.message}`);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    loadTemplates();
  }, []);

  useEffect(() => {
    if (!testPhone && ownerPhones.length > 0) {
      setTestPhone(ownerPhones[0]);
    }
  }, [ownerPhones, testPhone]);

  const selectedDef = useMemo(
    () => catalog.find((t) => t.key === selectedKey) || catalog[0],
    [catalog, selectedKey]
  );

  useEffect(() => {
    if (!selectedDef) return;
    const saved = config?.templates?.[selectedDef.key];
    setDraftText(saved?.text || selectedDef.defaultText || '');
    setDraftEnabled(saved?.enabled !== false);
  }, [selectedDef, config]);

  const filteredCatalog = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return catalog.filter((t) => {
      if (selectedGroup !== 'all' && t.group !== selectedGroup) return false;
      const isCust = Boolean(config?.templates?.[t.key]?.isCustomized);
      if (onlyCustomized && !isCust) return false;
      if (q) {
        const hay = `${t.title} ${t.description} ${t.key} ${t.defaultText}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [catalog, selectedGroup, searchQuery, onlyCustomized, config]);

  const validation = useMemo(
    () => validateOutstockTemplatePlaceholders(draftText, selectedDef?.variables || []),
    [draftText, selectedDef]
  );

  const livePreviewText = useMemo(() => {
    if (!selectedDef) return '';
    const tempCfg = {
      templates: {
        ...(config?.templates || {}),
        [selectedDef.key]: { key: selectedDef.key, text: draftText, enabled: draftEnabled }
      }
    };
    return renderOutstockClientTemplate(selectedDef.key, selectedDef.sampleData || {}, tempCfg);
  }, [selectedDef, draftText, draftEnabled, config]);

  const customizedCount = useMemo(
    () => catalog.filter((t) => config?.templates?.[t.key]?.isCustomized).length,
    [catalog, config]
  );

  const handleInsertVariable = (varName) => {
    const token = `{${varName}}`;
    const el = textareaRef.current;
    if (!el) {
      setDraftText((prev) => prev + token);
      return;
    }
    const start = el.selectionStart ?? draftText.length;
    const end = el.selectionEnd ?? draftText.length;
    const next = draftText.slice(0, start) + token + draftText.slice(end);
    setDraftText(next);
    setTimeout(() => {
      el.focus();
      const pos = start + token.length;
      el.setSelectionRange(pos, pos);
    }, 10);
  };

  const handleSaveTemplate = async () => {
    if (!selectedDef) return;
    if (!draftText.trim()) {
      showToast?.('⚠️ نص القالب لا يمكن أن يكون فارغاً');
      return;
    }
    if (validation.unbalancedBraces) {
      showToast?.('⚠️ يرجى إغلاق جميع الأقواس المعقوفة { } بشكل صحيح قبل الحفظ');
      return;
    }

    setIsSaving(true);
    try {
      const res = await outstockSaveWhatsappTemplates({
        templateKey: selectedDef.key,
        text: draftText,
        enabled: draftEnabled
      });
      if (res?.success) {
        setConfig(res.config);
        setCachedOutstockTemplates(res.config);
        showToast?.(`✅ تم حفظ قالب "${selectedDef.title}" وتعميمه فوراً على المنظومة!`);
      } else {
        showToast?.(`⚠️ ${res?.error || 'تعذر حفظ القالب'}`);
      }
    } catch (err) {
      showToast?.(`❌ خطأ: ${err.message}`);
    } finally {
      setIsSaving(false);
    }
  };

  const handleResetSingle = async () => {
    if (!selectedDef) return;
    if (!window.confirm(`هل تريد استعادة قالب "${selectedDef.title}" إلى نصه الافتراضي الأصلي؟`)) return;
    setIsResetting(true);
    try {
      const res = await outstockResetWhatsappTemplates(selectedDef.key);
      if (res?.success) {
        setConfig(res.config);
        setCachedOutstockTemplates(res.config);
        showToast?.('🔄 تم استعادة القالب للنص الافتراضي');
      } else {
        showToast?.(`⚠️ ${res?.error || 'تعذر الاستعادة'}`);
      }
    } catch (err) {
      showToast?.(`❌ ${err.message}`);
    } finally {
      setIsResetting(false);
    }
  };

  const handleResetAll = async () => {
    if (!window.confirm('هل أنت متأكد من استعادة جميع قوالب نظام OutStock إلى النصوص الافتراضية؟')) return;
    setIsResetting(true);
    try {
      const res = await outstockResetWhatsappTemplates(null);
      if (res?.success) {
        setConfig(res.config);
        setCachedOutstockTemplates(res.config);
        showToast?.('🔄 تم استعادة كافة القوالب الافتراضية بنجاح');
      }
    } catch (err) {
      showToast?.(`❌ ${err.message}`);
    } finally {
      setIsResetting(false);
    }
  };

  const handleTestSend = async () => {
    if (!selectedDef) return;
    const clean = String(testPhone || '').replace(/\D/g, '');
    if (!clean || clean.length < 10) {
      showToast?.('⚠️ يرجى إدخال رقم هاتف صحيح لإرسال المعاينة التجريبية');
      return;
    }
    setIsTesting(true);
    try {
      const res = await outstockTestSendWhatsappTemplate({
        templateKey: selectedDef.key,
        text: draftText,
        phone: clean
      });
      showToast?.(res?.message || (res?.success ? '✅ تم إرسال التجربة بنجاح' : '⚠️ تعذر الإرسال'));
    } catch (err) {
      showToast?.(`❌ ${err.message}`);
    } finally {
      setIsTesting(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px', direction: 'rtl' }}>
      {/* ── ترويسة استوديو القوالب ── */}
      <div style={{
        background: '#ffffff',
        border: '1.5px solid #cbd5e1',
        borderRadius: '16px',
        padding: '16px 20px',
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: '12px',
        boxShadow: '0 4px 14px rgba(0,0,0,0.03)'
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
          <div style={{
            width: '44px',
            height: '44px',
            borderRadius: '12px',
            background: '#f0fdfa',
            color: '#0d9488',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center'
          }}>
            <Sparkles size={22} />
          </div>
          <div>
            <h3 style={{ margin: 0, fontSize: '16px', fontWeight: '900', color: '#0f172a', display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span>استوديو تحرير جميع قوالب واتساب نظام OutStock</span>
              <span style={{ background: '#ccfbf1', color: '#0f766e', padding: '2px 9px', borderRadius: '12px', fontSize: '11px', fontWeight: '800' }}>
                {catalog.length} قالب معتمد
              </span>
              {customizedCount > 0 && (
                <span style={{ background: '#dbeafe', color: '#1d4ed8', padding: '2px 9px', borderRadius: '12px', fontSize: '11px', fontWeight: '800' }}>
                  {customizedCount} معدّل
                </span>
              )}
            </h3>
            <p style={{ margin: '3px 0 0', fontSize: '12px', color: '#64748b' }}>
              تحكم مركزي كامل في صياغة وتنسيق رسائل العملاء، المحفظة، توجيه المشتريات والتجميل، ردود الفروع، الشكاوى، والتقرير الشامل.
            </p>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <button
            type="button"
            onClick={loadTemplates}
            disabled={isLoading}
            className="outstock-btn outstock-btn-secondary"
            style={{ fontSize: '12px', padding: '7px 12px' }}
          >
            <RefreshCw size={14} className={isLoading ? 'animate-spin' : ''} />
            <span>تحديث</span>
          </button>
          <button
            type="button"
            onClick={handleResetAll}
            disabled={isResetting || customizedCount === 0}
            className="outstock-btn"
            style={{
              fontSize: '12px',
              padding: '7px 12px',
              background: '#fef2f2',
              color: '#dc2626',
              border: '1px solid #fecaca',
              opacity: customizedCount === 0 ? 0.5 : 1
            }}
          >
            <RotateCcw size={14} />
            <span>استعادة كافة الافتراضيات</span>
          </button>
        </div>
      </div>

      {/* ── فلاتر المجموعات ── */}
      <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
        <button
          type="button"
          onClick={() => setSelectedGroup('all')}
          className={`outstock-btn ${selectedGroup === 'all' ? 'outstock-btn-primary' : 'outstock-btn-secondary'}`}
          style={{ fontSize: '12px', padding: '6px 12px', borderRadius: '20px' }}
        >
          الكل ({catalog.length})
        </button>
        {groups.map((g) => {
          const count = catalog.filter((t) => t.group === g.id).length;
          return (
            <button
              key={g.id}
              type="button"
              onClick={() => setSelectedGroup(g.id)}
              className={`outstock-btn ${selectedGroup === g.id ? 'outstock-btn-primary' : 'outstock-btn-secondary'}`}
              style={{ fontSize: '12px', padding: '6px 12px', borderRadius: '20px' }}
              title={g.description}
            >
              <span>{g.icon}</span>
              <span>{g.title} ({count})</span>
            </button>
          );
        })}
      </div>

      {/* ── شبكة الاستوديو المقسومة (قائمة القوالب + المحرر والمعاينة) ── */}
      <div style={{
        display: 'grid',
        gridTemplateColumns: 'minmax(290px, 0.95fr) minmax(380px, 1.45fr)',
        gap: '16px',
        alignItems: 'start'
      }}>
        {/* العمود الأيمن: فهرس القوالب */}
        <div style={{
          background: '#ffffff',
          border: '1.5px solid #cbd5e1',
          borderRadius: '16px',
          padding: '14px',
          display: 'flex',
          flexDirection: 'column',
          gap: '10px'
        }}>
          <div style={{ position: 'relative' }}>
            <Search size={15} style={{ position: 'absolute', right: '11px', top: '50%', transform: 'translateY(-50%)', color: '#94a3b8' }} />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="ابحث باسم القالب أو محتواه..."
              className="outstock-form-input"
              style={{ paddingRight: '34px', height: '38px', fontSize: '12.5px' }}
            />
          </div>

          <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '11.5px', color: '#475569', fontWeight: '700', cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={onlyCustomized}
              onChange={(e) => setOnlyCustomized(e.target.checked)}
            />
            <span>إظهار القوالب المعدّلة يدوياً فقط ({customizedCount})</span>
          </label>

          <div style={{ maxHeight: '590px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '6px', paddingLeft: '2px' }}>
            {filteredCatalog.length === 0 ? (
              <div style={{ textAlign: 'center', padding: '24px', color: '#94a3b8', fontSize: '12px' }}>
                لا توجد قوالب مطابقة للبحث.
              </div>
            ) : (
              filteredCatalog.map((tpl) => {
                const isSelected = tpl.key === selectedDef?.key;
                const savedEntry = config?.templates?.[tpl.key];
                const isCust = Boolean(savedEntry?.isCustomized);
                const isDisabled = savedEntry?.enabled === false;
                return (
                  <div
                    key={tpl.key}
                    onClick={() => setSelectedKey(tpl.key)}
                    style={{
                      padding: '10px 12px',
                      borderRadius: '10px',
                      cursor: 'pointer',
                      background: isSelected ? '#f0fdfa' : '#f8fafc',
                      border: isSelected ? '1.5px solid #0d9488' : '1px solid #e2e8f0',
                      transition: 'all 0.15s ease'
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '6px' }}>
                      <div style={{ fontSize: '12.5px', fontWeight: '800', color: isSelected ? '#0f766e' : '#1e293b' }}>
                        {tpl.title}
                      </div>
                      <div style={{ display: 'flex', gap: '4px', flexShrink: 0 }}>
                        {isCust && (
                          <span style={{ background: '#dbeafe', color: '#1d4ed8', fontSize: '10px', fontWeight: '800', padding: '1px 6px', borderRadius: '8px' }}>
                            معدّل
                          </span>
                        )}
                        {isDisabled && (
                          <span style={{ background: '#fee2e2', color: '#b91c1c', fontSize: '10px', fontWeight: '800', padding: '1px 6px', borderRadius: '8px' }}>
                            متوقف
                          </span>
                        )}
                      </div>
                    </div>
                    <div style={{ fontSize: '11px', color: '#64748b', marginTop: '4px', lineHeight: 1.45 }}>
                      {tpl.description}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* العمود الأيسر: محرر القالب + المعاينة الحية */}
        {selectedDef && (
          <div style={{
            background: '#ffffff',
            border: '1.5px solid #cbd5e1',
            borderRadius: '16px',
            padding: '18px',
            display: 'flex',
            flexDirection: 'column',
            gap: '14px'
          }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '10px', borderBottom: '1px solid #e2e8f0', paddingBottom: '12px' }}>
              <div>
                <h4 style={{ margin: 0, fontSize: '15px', fontWeight: '900', color: '#0f172a' }}>
                  {selectedDef.title}
                </h4>
                <p style={{ margin: '3px 0 0', fontSize: '12px', color: '#64748b' }}>
                  {selectedDef.description} • <code style={{ fontSize: '11px', color: '#0d9488' }}>{selectedDef.key}</code>
                </p>
              </div>

              <button
                type="button"
                onClick={() => setDraftEnabled((prev) => !prev)}
                className="outstock-btn outstock-btn-secondary"
                style={{
                  fontSize: '12px',
                  padding: '6px 12px',
                  background: draftEnabled ? '#f0fdf4' : '#fef2f2',
                  borderColor: draftEnabled ? '#86efac' : '#fecaca',
                  color: draftEnabled ? '#15803d' : '#b91c1c',
                  fontWeight: '800'
                }}
              >
                {draftEnabled ? <ToggleRight size={17} /> : <ToggleLeft size={17} />}
                <span>{draftEnabled ? 'القالب مفعّل للإرسال' : 'القالب معطّل'}</span>
              </button>
            </div>

            {/* شرائح المتغيرات القابلة للإدراج */}
            <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '12px', padding: '10px 12px' }}>
              <div style={{ fontSize: '11.5px', fontWeight: '800', color: '#334155', marginBottom: '7px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                <Code2 size={14} color="#0d9488" />
                <span>المتغيرات المتاحة لهذا القالب (اضغط لإدراجها في موضع المؤشر):</span>
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                {(selectedDef.variables || []).map((v) => (
                  <button
                    key={v}
                    type="button"
                    onClick={() => handleInsertVariable(v)}
                    style={{
                      background: '#ffffff',
                      border: '1px solid #99f6e4',
                      color: '#0f766e',
                      borderRadius: '14px',
                      padding: '3px 9px',
                      fontSize: '11px',
                      fontWeight: '800',
                      cursor: 'pointer',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '5px'
                    }}
                    title={`إدراج {${v}}`}
                  >
                    <code dir="ltr">{`{${v}}`}</code>
                    {VARIABLE_LABELS_AR[v] && <span style={{ color: '#475569', fontWeight: '600' }}>• {VARIABLE_LABELS_AR[v]}</span>}
                  </button>
                ))}
              </div>
            </div>

            {/* محرر النص */}
            <div>
              <textarea
                ref={textareaRef}
                rows={10}
                value={draftText}
                onChange={(e) => setDraftText(e.target.value)}
                className="outstock-form-input"
                style={{
                  width: '100%',
                  padding: '12px',
                  fontSize: '13px',
                  lineHeight: 1.65,
                  borderRadius: '12px',
                  resize: 'vertical',
                  fontFamily: 'Cairo, Tajawal, sans-serif'
                }}
              />

              {/* تنبيه صحة المتغيرات */}
              {(!validation.isValid) && (
                <div style={{
                  marginTop: '8px',
                  background: '#fffbeb',
                  border: '1px solid #fde68a',
                  borderRadius: '8px',
                  padding: '8px 12px',
                  fontSize: '11.5px',
                  color: '#92400e',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '8px'
                }}>
                  <AlertTriangle size={15} />
                  <span>
                    {validation.unbalancedBraces
                      ? 'تحذير: يوجد أقواس معقوفة { } غير متوازنة في النص.'
                      : `ملاحظة: توجد وسوم غير مسجلة لهذا القالب (${validation.unknownTokens.map((t) => `{${t}}`).join('، ')}) — ستظهر فارغة عند الإرسال.`}
                  </span>
                </div>
              )}
            </div>

            {/* أزرار الحفظ والاستعادة والتجربة */}
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between' }}>
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  onClick={handleSaveTemplate}
                  disabled={isSaving || validation.unbalancedBraces}
                  className="outstock-btn outstock-btn-primary"
                  style={{ fontSize: '13px', fontWeight: '900', padding: '9px 18px' }}
                >
                  <Save size={15} />
                  <span>{isSaving ? 'جاري الحفظ...' : 'حفظ القالب وتطبيقه فوراً'}</span>
                </button>

                <button
                  type="button"
                  onClick={handleResetSingle}
                  disabled={isResetting}
                  className="outstock-btn outstock-btn-secondary"
                  style={{ fontSize: '12px', padding: '9px 14px' }}
                >
                  <RotateCcw size={14} />
                  <span>استعادة الافتراضي</span>
                </button>
              </div>

              <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                <input
                  type="tel"
                  value={testPhone}
                  onChange={(e) => setTestPhone(e.target.value.replace(/\D/g, '').slice(0, 11))}
                  placeholder="رقم اختبار 01xxxxxxxxx"
                  className="outstock-form-input"
                  dir="ltr"
                  style={{ width: '145px', height: '36px', fontSize: '12px', textAlign: 'right' }}
                />
                <button
                  type="button"
                  onClick={handleTestSend}
                  disabled={isTesting || waStatus !== 'CONNECTED'}
                  className="outstock-btn outstock-btn-secondary"
                  style={{ height: '36px', fontSize: '12px', fontWeight: '800', borderColor: '#86efac', color: '#15803d' }}
                  title={waStatus !== 'CONNECTED' ? 'تأكد من اتصال خادم الواتساب أولاً' : 'إرسال معاينة حية عبر الواتساب'}
                >
                  <Send size={13} />
                  <span>{isTesting ? 'جاري الإرسال...' : 'إرسال تجريبي'}</span>
                </button>
              </div>
            </div>

            {/* معاينة فقاعة واتساب حية */}
            <div style={{
              background: '#efeae2',
              border: '1px solid #cbd5e1',
              borderRadius: '14px',
              padding: '14px'
            }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                <span style={{ fontSize: '12px', fontWeight: '900', color: '#0f766e', display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <Eye size={14} />
                  <span>معاينة حية لشكل الرسالة على WhatsApp</span>
                </span>
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard?.writeText(livePreviewText);
                    setCopiedPreview(true);
                    setTimeout(() => setCopiedPreview(false), 1800);
                  }}
                  style={{
                    background: '#ffffff',
                    border: '1px solid #cbd5e1',
                    borderRadius: '8px',
                    padding: '3px 9px',
                    fontSize: '11px',
                    fontWeight: '700',
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '4px'
                  }}
                >
                  {copiedPreview ? <Check size={12} color="#16a34a" /> : <Copy size={12} />}
                  <span>{copiedPreview ? 'تم النسخ' : 'نسخ النص'}</span>
                </button>
              </div>
              <div
                style={{
                  background: '#d9fdd3',
                  borderRadius: '12px',
                  padding: '12px 14px',
                  fontSize: '12.5px',
                  lineHeight: 1.65,
                  color: '#111b21',
                  boxShadow: '0 1px 2px rgba(0,0,0,0.08)',
                  maxWidth: '95%'
                }}
                dangerouslySetInnerHTML={{ __html: renderWhatsAppFormattedHtml(livePreviewText) }}
              />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
