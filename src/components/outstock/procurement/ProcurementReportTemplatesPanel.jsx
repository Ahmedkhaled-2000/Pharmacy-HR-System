import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import {
  FileText,
  Save,
  RotateCcw,
  CheckSquare,
  Square,
  Code2,
  Eye,
  AlertTriangle,
  RefreshCw,
  ToggleLeft,
  ToggleRight,
  Lock
} from 'lucide-react';
import {
  outstockGetProcurementWaReportTemplates,
  outstockSaveProcurementWaReportTemplate,
  outstockResetProcurementWaReportTemplate
} from '../../../utils/outstockApiClient';
import {
  VARIABLE_LABELS_AR,
  getDefaultPartsForTemplate,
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
    .replace(/_([^_]+)_/g, '<em>$1</em>')
    .replace(/`([^`]+)`/g, '<code style="background:#ffffffb0;padding:1px 4px;border-radius:4px;">$1</code>')
    .replace(/\n/g, '<br/>');
}

export default function ProcurementReportTemplatesPanel({ showToast }) {
  const [catalog, setCatalog] = useState([]);
  const [config, setConfig] = useState(null);
  const [canManage, setCanManage] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [selectedKey, setSelectedKey] = useState('proc_branch_orders_report_header');

  const [draftText, setDraftText] = useState('');
  const [draftEnabled, setDraftEnabled] = useState(true);
  const [draftParts, setDraftParts] = useState({});
  const [isSaving, setIsSaving] = useState(false);
  const [isResetting, setIsResetting] = useState(false);

  const textareaRef = useRef(null);

  const loadTemplates = useCallback(async () => {
    setIsLoading(true);
    try {
      const res = await outstockGetProcurementWaReportTemplates();
      if (res?.success) {
        setCatalog(Array.isArray(res.catalog) ? res.catalog : []);
        setConfig(res.config || null);
        setCanManage(Boolean(res.canManage));
        if (res.config) setCachedOutstockTemplates(res.config);
      }
    } catch (err) {
      showToast?.(`⚠️ تعذر تحميل قوالب التقارير: ${err.message}`);
    } finally {
      setIsLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    loadTemplates();
  }, [loadTemplates]);

  const selectedDef = useMemo(
    () => catalog.find((t) => t.key === selectedKey) || catalog[0] || null,
    [catalog, selectedKey]
  );

  useEffect(() => {
    if (!selectedDef) return;
    const saved = config?.templates?.[selectedDef.key];
    setDraftText(saved?.text || selectedDef.defaultText || '');
    setDraftEnabled(saved?.enabled !== false);
    const defParts = getDefaultPartsForTemplate(selectedDef);
    setDraftParts({ ...defParts, ...(saved?.parts || {}) });
  }, [selectedDef, config]);

  const validation = useMemo(
    () => validateOutstockTemplatePlaceholders(draftText, selectedDef?.variables || []),
    [draftText, selectedDef]
  );

  const livePreviewText = useMemo(() => {
    if (!selectedDef) return '';
    const sample = { ...(selectedDef.sampleData || {}) };
    if (draftParts.showPortalLink === false) sample.portal_link_block = '';
    if (draftParts.showNotes === false) sample.notes_line = '';
    if (draftParts.showGeneratedAt === false) sample.generated_at = '';
    const tempCfg = {
      templates: {
        ...(config?.templates || {}),
        [selectedDef.key]: {
          key: selectedDef.key,
          text: draftText,
          enabled: draftEnabled,
          parts: draftParts
        }
      }
    };
    return renderOutstockClientTemplate(selectedDef.key, sample, tempCfg);
  }, [selectedDef, draftText, draftEnabled, draftParts, config]);

  const handleTogglePart = (partKey) => {
    setDraftParts((prev) => ({ ...prev, [partKey]: prev[partKey] === false }));
  };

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
      el.setSelectionRange(start + token.length, start + token.length);
    }, 10);
  };

  const handleSave = async () => {
    if (!selectedDef || !canManage) return;
    if (!draftText.trim()) {
      showToast?.('⚠️ نص القالب لا يمكن أن يكون فارغاً');
      return;
    }
    if (validation.unbalancedBraces) {
      showToast?.('⚠️ يرجى إغلاق جميع الأقواس { } بشكل صحيح');
      return;
    }
    setIsSaving(true);
    try {
      const res = await outstockSaveProcurementWaReportTemplate({
        templateKey: selectedDef.key,
        text: draftText,
        enabled: draftEnabled,
        parts: draftParts
      });
      if (res?.success) {
        setConfig(res.config);
        setCachedOutstockTemplates(res.config);
        showToast?.(res.message || '✅ تم حفظ القالب وأجزائه بنجاح');
      } else {
        showToast?.(`⚠️ ${res?.error || 'تعذر حفظ القالب'}`);
      }
    } finally {
      setIsSaving(false);
    }
  };

  const handleReset = async () => {
    if (!selectedDef || !canManage) return;
    if (!window.confirm(`هل تريد استعادة القالب الأصلي لـ "${selectedDef.title}" بجميع أجزائه الافتراضية؟`)) return;
    setIsResetting(true);
    try {
      const res = await outstockResetProcurementWaReportTemplate(selectedDef.key);
      if (res?.success) {
        setConfig(res.config);
        setCachedOutstockTemplates(res.config);
        showToast?.('🔄 تم استعادة القالب الأصلي بنجاح');
      } else {
        showToast?.(`⚠️ ${res?.error || 'تعذر الاستعادة'}`);
      }
    } finally {
      setIsResetting(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      <div style={{ background: '#ffffff', border: '1.5px solid #cbd5e1', borderRadius: '16px', padding: '16px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
        <div>
          <strong style={{ fontSize: '15px', color: '#0f172a', display: 'flex', alignItems: 'center', gap: '8px' }}>
            <FileText size={18} color="#0d9488" />
            <span>استوديو قوالب تقارير مدير المشتريات (تخصيص وتفعيل أجزاء كل تقرير)</span>
          </strong>
          <p style={{ margin: '3px 0 0', fontSize: '12px', color: '#64748b' }}>
            لكل تقرير قالب مستقل: يمكنك تفعيل أو إزالة أي جزء من الرسالة بضغطة زر، أو تعديل النص وحفظه مع إمكانية استعادة القالب الأصلي في أي وقت.
          </p>
        </div>
        <button type="button" onClick={loadTemplates} className="outstock-btn outstock-btn-secondary" style={{ padding: '6px 12px', fontSize: '12px' }}>
          <RefreshCw size={13} className={isLoading ? 'outstock-spin' : ''} />
          <span>تحديث</span>
        </button>
      </div>

      {!canManage && (
        <div style={{ background: '#fffbeb', border: '1px solid #fde68a', borderRadius: '12px', padding: '10px 14px', fontSize: '12px', color: '#92400e', display: 'flex', alignItems: 'center', gap: '8px' }}>
          <Lock size={15} />
          <span>تعديل وحفظ القوالب متاح لمدير المشتريات والمالك فقط.</span>
        </div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(260px, 0.85fr) 1.55fr', gap: '16px', alignItems: 'start' }}>
        {/* قائمة قوالب تقارير المشتريات */}
        <div style={{ background: '#ffffff', border: '1.5px solid #cbd5e1', borderRadius: '16px', padding: '12px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
          <strong style={{ fontSize: '13px', color: '#334155', padding: '0 4px' }}>اختر التقرير المطلوب تخصيصه:</strong>
          {catalog.map((tpl) => {
            const active = tpl.key === selectedDef?.key;
            const saved = config?.templates?.[tpl.key];
            const isCust = Boolean(saved?.isCustomized);
            return (
              <button
                key={tpl.key}
                type="button"
                onClick={() => setSelectedKey(tpl.key)}
                style={{
                  textAlign: 'right',
                  padding: '10px 12px',
                  borderRadius: '11px',
                  cursor: 'pointer',
                  border: active ? '1.5px solid #0d9488' : '1px solid #e2e8f0',
                  background: active ? '#f0fdfa' : '#f8fafc',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '4px'
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px' }}>
                  <span style={{ fontSize: '12.5px', fontWeight: '800', color: active ? '#0f766e' : '#0f172a' }}>{tpl.title}</span>
                  {isCust && (
                    <span style={{ background: '#dbeafe', color: '#1d4ed8', fontSize: '10px', fontWeight: '800', padding: '1px 7px', borderRadius: '99px' }}>
                      معدّل
                    </span>
                  )}
                </div>
                <span style={{ fontSize: '11px', color: '#64748b', lineHeight: 1.4 }}>{tpl.description}</span>
              </button>
            );
          })}
        </div>

        {/* محرر القالب وأجزائه القابلة للتفعيل/الإزالة */}
        {selectedDef && (
          <div style={{ background: '#ffffff', border: '1.5px solid #cbd5e1', borderRadius: '16px', padding: '16px', display: 'flex', flexDirection: 'column', gap: '14px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px', borderBottom: '1px solid #e2e8f0', paddingBottom: '10px' }}>
              <div>
                <h4 style={{ margin: 0, fontSize: '15px', fontWeight: '900', color: '#0f172a' }}>{selectedDef.title}</h4>
                <span style={{ fontSize: '11.5px', color: '#64748b' }}>{selectedDef.description}</span>
              </div>
              <button
                type="button"
                disabled={!canManage}
                onClick={() => setDraftEnabled((p) => !p)}
                className="outstock-btn outstock-btn-secondary"
                style={{
                  fontSize: '12px',
                  padding: '6px 12px',
                  background: draftEnabled ? '#f0fdf4' : '#fef2f2',
                  color: draftEnabled ? '#15803d' : '#b91c1c',
                  borderColor: draftEnabled ? '#86efac' : '#fecaca',
                  fontWeight: '800'
                }}
              >
                {draftEnabled ? <ToggleRight size={17} /> : <ToggleLeft size={17} />}
                <span>{draftEnabled ? 'مفعّل' : 'معطّل'}</span>
              </button>
            </div>

            {/* تفعيل / إزالة أجزاء الرسالة بضغطة زر */}
            {Array.isArray(selectedDef.partDefinitions) && selectedDef.partDefinitions.length > 0 && (
              <div style={{ background: '#f8fafc', border: '1px solid #cbd5e1', borderRadius: '12px', padding: '12px' }}>
                <strong style={{ display: 'block', fontSize: '12.5px', color: '#0f172a', marginBottom: '8px' }}>
                  🎛️ تفعيل أو إزالة أجزاء من الرسالة / التقرير:
                </strong>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '7px' }}>
                  {selectedDef.partDefinitions.map((p) => {
                    const checked = draftParts[p.key] !== false;
                    return (
                      <button
                        key={p.key}
                        type="button"
                        disabled={!canManage}
                        onClick={() => handleTogglePart(p.key)}
                        style={{
                          padding: '6px 10px',
                          borderRadius: '9px',
                          border: `1.5px solid ${checked ? '#0d9488' : '#cbd5e1'}`,
                          background: checked ? '#ecfdf5' : '#ffffff',
                          color: checked ? '#065f46' : '#64748b',
                          fontSize: '11.5px',
                          fontWeight: '800',
                          cursor: canManage ? 'pointer' : 'not-allowed',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '5px'
                        }}
                      >
                        {checked ? <CheckSquare size={14} /> : <Square size={14} />}
                        <span>{p.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* المتغيرات المتاحة */}
            <div style={{ background: '#f0fdfa', border: '1px solid #99f6e4', borderRadius: '10px', padding: '10px' }}>
              <div style={{ fontSize: '11.5px', fontWeight: '800', color: '#0f766e', marginBottom: '6px', display: 'flex', alignItems: 'center', gap: '5px' }}>
                <Code2 size={14} />
                <span>المتغيرات المتاحة (اضغط لإدراجها في النص):</span>
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '5px' }}>
                {(selectedDef.variables || []).map((v) => (
                  <button
                    key={v}
                    type="button"
                    onClick={() => handleInsertVariable(v)}
                    style={{
                      background: '#ffffff',
                      border: '1px solid #99f6e4',
                      borderRadius: '12px',
                      padding: '2px 8px',
                      fontSize: '11px',
                      fontWeight: '700',
                      color: '#0f766e',
                      cursor: 'pointer'
                    }}
                  >
                    <code dir="ltr">{`{${v}}`}</code> {VARIABLE_LABELS_AR[v] ? `• ${VARIABLE_LABELS_AR[v]}` : ''}
                  </button>
                ))}
              </div>
            </div>

            {/* محرر النص + معاينة واتساب */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
              <div>
                <label style={{ fontSize: '12px', fontWeight: '800', color: '#334155', display: 'block', marginBottom: '5px' }}>
                  نص القالب:
                </label>
                <textarea
                  ref={textareaRef}
                  rows={11}
                  value={draftText}
                  disabled={!canManage}
                  onChange={(e) => setDraftText(e.target.value)}
                  className="outstock-form-input"
                  style={{ width: '100%', padding: '10px', fontSize: '12.5px', lineHeight: 1.6, borderRadius: '10px', resize: 'vertical' }}
                />
                {!validation.isValid && (
                  <div style={{ marginTop: '6px', background: '#fffbeb', border: '1px solid #fde68a', padding: '6px 10px', borderRadius: '8px', fontSize: '11px', color: '#92400e', display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <AlertTriangle size={14} />
                    <span>{validation.unbalancedBraces ? 'يوجد أقواس { } غير مغلقة' : `وسوم غير معرفة: ${validation.unknownTokens.join('، ')}`}</span>
                  </div>
                )}
              </div>

              <div>
                <label style={{ fontSize: '12px', fontWeight: '800', color: '#334155', display: 'flex', alignItems: 'center', gap: '5px', marginBottom: '5px' }}>
                  <Eye size={14} color="#0d9488" />
                  <span>معاينة فورية لشكل الرسالة على الواتساب:</span>
                </label>
                <div style={{ background: '#efeae2', borderRadius: '12px', padding: '12px', minHeight: '235px', border: '1px solid #d6d3d1' }}>
                  <div
                    style={{
                      background: '#d9fdd3',
                      padding: '10px 12px',
                      borderRadius: '10px',
                      fontSize: '12px',
                      lineHeight: 1.6,
                      color: '#0f172a',
                      boxShadow: '0 1px 2px rgba(0,0,0,0.08)'
                    }}
                    dangerouslySetInnerHTML={{ __html: renderWhatsAppFormattedHtml(livePreviewText) }}
                  />
                </div>
              </div>
            </div>

            {canManage && (
              <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  onClick={handleSave}
                  disabled={isSaving || validation.unbalancedBraces}
                  className="outstock-btn outstock-btn-whatsapp"
                  style={{ padding: '9px 18px', fontSize: '13px', fontWeight: '900' }}
                >
                  <Save size={15} />
                  <span>{isSaving ? 'جاري الحفظ...' : 'حفظ القالب وأجزائه وتطبيقه فوراً'}</span>
                </button>
                <button
                  type="button"
                  onClick={handleReset}
                  disabled={isResetting}
                  className="outstock-btn outstock-btn-secondary"
                  style={{ padding: '9px 14px', fontSize: '12.5px', fontWeight: '800', color: '#dc2626', borderColor: '#fecaca', background: '#fef2f2' }}
                >
                  <RotateCcw size={14} />
                  <span>{isResetting ? 'جاري الاستعادة...' : 'استعادة القالب الأصلي'}</span>
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
