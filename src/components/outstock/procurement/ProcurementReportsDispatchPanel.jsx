import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  FileSpreadsheet,
  Send,
  RefreshCw,
  CheckCircle2,
  AlertCircle,
  Download,
  Eye,
  Users,
  Building2,
  Layers,
  Filter,
  Sparkles
} from 'lucide-react';
import {
  outstockGetProcurementWaRecipients,
  outstockPreviewProcurementWaReport,
  outstockSendProcurementWaReport,
  outstockDownloadProcurementWaExcel
} from '../../../utils/outstockApiClient';

const CATEGORY_OPTIONS = [
  { id: 'non_cosmetics', label: 'كل الأصناف (بدون التجميل)', icon: '📦' },
  { id: 'medication', label: 'أدوية', icon: '💊' },
  { id: 'medical_supplies', label: 'مستلزمات طبية', icon: '🩺' },
  { id: 'paperwork', label: 'ورقيات', icon: '📄' },
  { id: 'cosmetics', label: 'مستحضرات تجميل', icon: '💄' }
];

const STATUS_OPTIONS = [
  { id: 'pending', label: '⏳ بانتظار القرار' },
  { id: 'in_preparation', label: '🚚 قيد التجهيز' },
  { id: 'available_by_procurement', label: '✅ متوفر بالمشتريات' },
  { id: 'unavailable_in_market', label: '⚠️ النواقص (غير متوفر)' },
  { id: 'delivered', label: '📦 المسلمة' }
];

const REPORT_TYPE_PRESETS = [
  { id: 'all_active_orders', label: '📦 الطلبات النشطة', statuses: ['pending', 'in_preparation'], split: true, defic: true, indList: false, indOnly: false, defOnly: false },
  { id: 'pending_only', label: '⏳ انتظار القرار فقط', statuses: ['pending'], split: false, defic: false, indList: false, indOnly: false, defOnly: false },
  { id: 'in_preparation_only', label: '🚚 قيد التجهيز فقط', statuses: ['in_preparation'], split: false, defic: false, indList: false, indOnly: false, defOnly: false },
  { id: 'deficiencies_only', label: '⚠️ الأدوية المتناقصة / النواقص', statuses: ['unavailable_in_market'], split: false, defic: true, indList: false, indOnly: false, defOnly: true },
  { id: 'individual_branch_items', label: '📋 الأصناف المنفصلة (دون تجميع)', statuses: ['pending', 'in_preparation'], split: false, defic: false, indList: true, indOnly: true, defOnly: false },
  { id: 'all_statuses_separated', label: '🗂️ كافة الحالات (مستقلة)', statuses: ['pending', 'in_preparation', 'available_by_procurement', 'unavailable_in_market', 'delivered'], split: true, defic: true, indList: true, indOnly: false, defOnly: false }
];

export default function ProcurementReportsDispatchPanel({ branches = [], showToast }) {
  const [recipients, setRecipients] = useState([]);
  const [selectedRecipientIds, setSelectedRecipientIds] = useState([]);
  const [customPhone, setCustomPhone] = useState('');

  // فلاتر التقرير
  const [reportType, setReportType] = useState('all_active_orders');
  const [branchMode, setBranchMode] = useState('all'); // 'all' | 'selected'
  const [selectedBranchIds, setSelectedBranchIds] = useState([]);
  const [selectedCategory, setSelectedCategory] = useState('non_cosmetics');
  const [selectedStatuses, setSelectedStatuses] = useState(['pending', 'in_preparation']);
  const [splitByStatus, setSplitByStatus] = useState(true);
  const [includeDeficiencies, setIncludeDeficiencies] = useState(true);
  const [includeIndividualBranchList, setIncludeIndividualBranchList] = useState(true);
  const [includeIndividualExcelSheet, setIncludeIndividualExcelSheet] = useState(true);
  const [outputFormat, setOutputFormat] = useState('both'); // 'text' | 'excel' | 'both'

  // المعاينة والإرسال
  const [previewData, setPreviewData] = useState(null);
  const [isLoadingPreview, setIsLoadingPreview] = useState(false);
  const [isDownloadingExcel, setIsDownloadingExcel] = useState(false);
  const [isSending, setIsSending] = useState(false);
  const [lastResults, setLastResults] = useState([]);

  const loadRecipients = useCallback(async () => {
    try {
      const res = await outstockGetProcurementWaRecipients();
      if (res?.success && Array.isArray(res.recipients)) {
        const active = res.recipients.filter((r) => r.is_active !== false);
        setRecipients(active);
        setSelectedRecipientIds(active.map((r) => r.id));
      }
    } catch { }
  }, []);

  useEffect(() => {
    loadRecipients();
  }, [loadRecipients]);

  const currentFilters = useMemo(() => {
    const preset = REPORT_TYPE_PRESETS.find((p) => p.id === reportType);
    return {
      reportType,
      branchIds: branchMode === 'all' ? ['all'] : selectedBranchIds,
      category: selectedCategory,
      statuses: selectedStatuses,
      overrideStatuses: true,
      splitByStatus,
      includeDeficiencies,
      includeIndividualBranchList,
      includeIndividualExcelSheet,
      individualOnly: Boolean(preset?.indOnly),
      deficienciesOnly: Boolean(preset?.defOnly)
    };
  }, [reportType, branchMode, selectedBranchIds, selectedCategory, selectedStatuses, splitByStatus, includeDeficiencies, includeIndividualBranchList, includeIndividualExcelSheet]);

  const applyPreset = (preset) => {
    setReportType(preset.id);
    setSelectedStatuses(preset.statuses);
    setSplitByStatus(preset.split);
    setIncludeDeficiencies(preset.defic);
    if (preset.indOnly || preset.indList) {
      setIncludeIndividualBranchList(true);
    }
  };

  const handlePreview = useCallback(async () => {
    setIsLoadingPreview(true);
    try {
      const res = await outstockPreviewProcurementWaReport(currentFilters);
      if (res?.success) {
        setPreviewData(res);
      } else {
        showToast?.(`⚠️ ${res?.error || 'تعذر تحميل معاينة التقرير'}`);
      }
    } catch (err) {
      showToast?.(`⚠️ ${err.message}`);
    } finally {
      setIsLoadingPreview(false);
    }
  }, [currentFilters, showToast]);

  useEffect(() => {
    handlePreview();
  }, [handlePreview]);

  const handleSelectAllStatusesSeparated = () => {
    setSelectedStatuses(STATUS_OPTIONS.map((s) => s.id));
    setSplitByStatus(true);
    setIncludeDeficiencies(true);
  };

  const toggleStatus = (id) => {
    setSelectedStatuses((prev) =>
      prev.includes(id) ? (prev.length > 1 ? prev.filter((x) => x !== id) : prev) : [...prev, id]
    );
  };

  const toggleBranch = (id) => {
    setSelectedBranchIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const handleDownloadExcel = async () => {
    setIsDownloadingExcel(true);
    const res = await outstockDownloadProcurementWaExcel(currentFilters);
    setIsDownloadingExcel(false);
    if (res?.success) {
      showToast?.('📊 تم توليد وتحميل شيت الإكسل الاحترافي بنجاح ✅');
    } else {
      showToast?.(`⚠️ ${res?.error || 'فشل تحميل الإكسل'}`);
    }
  };

  const handleSendReport = async () => {
    const customPhones = customPhone.trim() ? [customPhone.trim()] : [];
    if (selectedRecipientIds.length === 0 && customPhones.length === 0) {
      showToast?.('⚠️ يرجى اختيار رقم واحد على الأقل من مديري أو فريق المشتريات');
      return;
    }
    setIsSending(true);
    try {
      const res = await outstockSendProcurementWaReport({
        filters: currentFilters,
        format: outputFormat,
        recipientIds: selectedRecipientIds,
        customPhones
      });
      setLastResults(Array.isArray(res?.results) ? res.results : []);
      if (res?.success) {
        showToast?.(res.message || '✅ تم إرسال التقرير للمشتريات بنجاح');
      } else {
        showToast?.(`⚠️ ${res?.error || res?.message || 'تعذر الإرسال'}`);
      }
    } catch (err) {
      showToast?.(`⚠️ ${err.message}`);
    } finally {
      setIsSending(false);
    }
  };

  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'minmax(340px, 1.15fr) 1fr', gap: '16px', alignItems: 'start' }}>
      {/* العمود الأيمن: استوديو الفلاتر والمستلمين وصيغة الإرسال */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
        {/* 1. اختيار المستلمين */}
        <div style={{ background: '#fff', border: '1.5px solid #cbd5e1', borderRadius: '16px', padding: '16px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }}>
            <strong style={{ fontSize: '14px', color: '#0f172a', display: 'flex', alignItems: 'center', gap: '6px' }}>
              <Users size={16} color="#0d9488" />
              <span>المستهدفون (مدير المشتريات وفريق العمل)</span>
            </strong>
            <button
              type="button"
              onClick={() => setSelectedRecipientIds(
                selectedRecipientIds.length === recipients.length ? [] : recipients.map((r) => r.id)
              )}
              style={{ border: 'none', background: '#ecfdf5', color: '#065f46', padding: '4px 10px', borderRadius: '8px', fontSize: '11px', fontWeight: '800', cursor: 'pointer' }}
            >
              {selectedRecipientIds.length === recipients.length ? 'إلغاء الكل' : 'تحديد الكل'}
            </button>
          </div>

          {recipients.length === 0 ? (
            <div style={{ fontSize: '12px', color: '#b45309', background: '#fffbeb', padding: '10px', borderRadius: '10px' }}>
              ⚠️ لا توجد أرقام مسجلة بعد. انتقل لتبويب «أرقام فريق المشتريات والجدولة» لإضافة الأرقام، أو اكتب رقماً مخصصاً أدناه.
            </div>
          ) : (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
              {recipients.map((r) => {
                const active = selectedRecipientIds.includes(r.id);
                return (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => setSelectedRecipientIds((prev) => active ? prev.filter((x) => x !== r.id) : [...prev, r.id])}
                    style={{
                      padding: '7px 12px',
                      borderRadius: '10px',
                      border: `1.5px solid ${active ? '#0d9488' : '#e2e8f0'}`,
                      background: active ? '#f0fdfa' : '#f8fafc',
                      color: active ? '#0f766e' : '#475569',
                      fontSize: '12px',
                      fontWeight: '800',
                      cursor: 'pointer'
                    }}
                  >
                    {r.role === 'procurement_manager' ? '👑 ' : r.role === 'cosmetics_officer' ? '💄 ' : '👤 '}
                    {r.label} <span dir="ltr" style={{ fontSize: '11px', opacity: 0.8 }}>({r.phone})</span>
                  </button>
                );
              })}
            </div>
          )}

          <input
            type="tel"
            value={customPhone}
            onChange={(e) => setCustomPhone(e.target.value)}
            placeholder="أو أضف رقم واتساب إضافي سريع (اختياري) 01xxxxxxxxx"
            className="outstock-form-input"
            dir="ltr"
            style={{ marginTop: '10px', minHeight: '36px', fontSize: '12.5px', textAlign: 'right' }}
          />
        </div>

        {/* 2. الفروع والتصنيفات والحالات */}
        <div style={{ background: '#fff', border: '1.5px solid #cbd5e1', borderRadius: '16px', padding: '16px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
          <strong style={{ fontSize: '14px', color: '#0f172a', display: 'flex', alignItems: 'center', gap: '6px' }}>
            <Filter size={16} color="#0284c7" />
            <span>تخصيص نطاق الفروع، التصنيف، والحالات</span>
          </strong>

          {/* نوع التقرير الجاهز */}
          <div>
            <label style={{ fontSize: '12px', fontWeight: '800', color: '#475569', display: 'block', marginBottom: '6px' }}>
              نوع التقرير المطلوب إرساله:
            </label>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
              {REPORT_TYPE_PRESETS.map((pr) => {
                const active = reportType === pr.id;
                return (
                  <button
                    key={pr.id}
                    type="button"
                    onClick={() => applyPreset(pr)}
                    style={{
                      padding: '6px 10px', borderRadius: '9px', fontSize: '11.5px', fontWeight: '800', cursor: 'pointer',
                      border: `1.5px solid ${active ? '#0f766e' : '#cbd5e1'}`,
                      background: active ? '#0f766e' : '#f8fafc',
                      color: active ? '#fff' : '#334155'
                    }}
                  >
                    {pr.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* نطاق الفروع */}
          <div>
            <div style={{ display: 'flex', gap: '8px', marginBottom: '8px' }}>
              <button
                type="button"
                onClick={() => setBranchMode('all')}
                style={{
                  flex: 1, padding: '7px', borderRadius: '9px', border: '1px solid #cbd5e1', cursor: 'pointer', fontWeight: '800', fontSize: '12px',
                  background: branchMode === 'all' ? '#0f766e' : '#f8fafc', color: branchMode === 'all' ? '#fff' : '#475569'
                }}
              >
                🏥 كل الفروع ({branches.length})
              </button>
              <button
                type="button"
                onClick={() => setBranchMode('selected')}
                style={{
                  flex: 1, padding: '7px', borderRadius: '9px', border: '1px solid #cbd5e1', cursor: 'pointer', fontWeight: '800', fontSize: '12px',
                  background: branchMode === 'selected' ? '#0f766e' : '#f8fafc', color: branchMode === 'selected' ? '#fff' : '#475569'
                }}
              >
                🎯 فرع / فروع محددة
              </button>
            </div>
            {branchMode === 'selected' && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', maxHeight: '110px', overflowY: 'auto', padding: '6px', background: '#f8fafc', borderRadius: '10px' }}>
                {branches.map((b) => {
                  const sel = selectedBranchIds.includes(b.id);
                  return (
                    <button
                      key={b.id}
                      type="button"
                      onClick={() => toggleBranch(b.id)}
                      style={{
                        padding: '4px 10px', borderRadius: '8px', fontSize: '11.5px', fontWeight: '700', cursor: 'pointer',
                        border: `1px solid ${sel ? '#0284c7' : '#cbd5e1'}`,
                        background: sel ? '#e0f2fe' : '#fff',
                        color: sel ? '#0369a1' : '#334155'
                      }}
                    >
                      {b.name}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* تصنيف الأصناف */}
          <div>
            <label style={{ fontSize: '12px', fontWeight: '800', color: '#475569', display: 'block', marginBottom: '6px' }}>
              تصنيف الأصناف:
            </label>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
              {CATEGORY_OPTIONS.map((cat) => {
                const active = selectedCategory === cat.id;
                return (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => setSelectedCategory(cat.id)}
                    style={{
                      padding: '6px 11px', borderRadius: '9px', fontSize: '12px', fontWeight: '800', cursor: 'pointer',
                      border: `1.5px solid ${active ? '#0d9488' : '#e2e8f0'}`,
                      background: active ? '#ecfdf5' : '#fff',
                      color: active ? '#065f46' : '#475569'
                    }}
                  >
                    {cat.icon} {cat.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* حالات الطلبات */}
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
              <label style={{ fontSize: '12px', fontWeight: '800', color: '#475569' }}>
                الحالات المشمولة في التقرير:
              </label>
              <button
                type="button"
                onClick={handleSelectAllStatusesSeparated}
                style={{ border: 'none', background: '#eff6ff', color: '#1d4ed8', padding: '4px 10px', borderRadius: '8px', fontSize: '11px', fontWeight: '800', cursor: 'pointer' }}
              >
                ✨ تحديد كافة الحالات (كل حالة على حدة)
              </button>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
              {STATUS_OPTIONS.map((st) => {
                const active = selectedStatuses.includes(st.id);
                return (
                  <button
                    key={st.id}
                    type="button"
                    onClick={() => toggleStatus(st.id)}
                    style={{
                      padding: '5px 10px', borderRadius: '8px', fontSize: '11.5px', fontWeight: '800', cursor: 'pointer',
                      border: `1.5px solid ${active ? '#1e3a8a' : '#e2e8f0'}`,
                      background: active ? '#eef2ff' : '#fff',
                      color: active ? '#1e3a8a' : '#475569'
                    }}
                  >
                    {st.label}
                  </button>
                );
              })}
            </div>

            <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', marginTop: '10px', fontSize: '12px', fontWeight: '700', color: '#334155', background: '#f8fafc', padding: '10px', borderRadius: '10px', border: '1px solid #e2e8f0' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer' }}>
                <input type="checkbox" checked={splitByStatus} onChange={(e) => setSplitByStatus(e.target.checked)} />
                <span>فصل كل حالة في رسالة / ورقة Excel مستقلة</span>
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer' }}>
                <input type="checkbox" checked={includeDeficiencies} onChange={(e) => setIncludeDeficiencies(e.target.checked)} />
                <span>تضمين تفاصيل أدوية النواقص / المتناقصة</span>
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer', color: '#1e3a8a' }}>
                <input type="checkbox" checked={includeIndividualBranchList} onChange={(e) => setIncludeIndividualBranchList(e.target.checked)} />
                <span>إرسال رسالة نصية بقائمة الأصناف المنفصلة للفروع (دون تجميع)</span>
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer', color: '#0f766e' }}>
                <input type="checkbox" checked={includeIndividualExcelSheet} onChange={(e) => setIncludeIndividualExcelSheet(e.target.checked)} />
                <span>تضمين ورقة «الأصناف المنفصلة للفروع» في شيت Excel</span>
              </label>
            </div>
          </div>

          {/* صيغة الإرسال */}
          <div>
            <label style={{ fontSize: '12px', fontWeight: '800', color: '#475569', display: 'block', marginBottom: '6px' }}>
              صيغة التقرير المرسل عبر الواتساب:
            </label>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '8px' }}>
              {[
                { id: 'text', label: '💬 الرسالة النصية فقط' },
                { id: 'excel', label: '📊 شيت Excel فقط' },
                { id: 'both', label: '⚡ الاثنين معاً (نص + Excel)' }
              ].map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setOutputFormat(m.id)}
                  style={{
                    padding: '9px 8px', borderRadius: '10px', fontSize: '12px', fontWeight: '800', cursor: 'pointer',
                    border: `1.5px solid ${outputFormat === m.id ? '#0f766e' : '#cbd5e1'}`,
                    background: outputFormat === m.id ? '#0f766e' : '#f8fafc',
                    color: outputFormat === m.id ? '#fff' : '#334155'
                  }}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>

          {/* أزرار التنفيذ */}
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginTop: '4px' }}>
            <button
              type="button"
              onClick={handleSendReport}
              disabled={isSending}
              className="outstock-btn outstock-btn-whatsapp"
              style={{ flex: 1, padding: '11px 16px', fontSize: '13.5px', fontWeight: '900' }}
            >
              <Send size={16} />
              <span>{isSending ? 'جاري التجهيز والإرسال...' : 'إرسال التقرير للمشتريات عبر الواتساب ⚡'}</span>
            </button>

            <button
              type="button"
              onClick={handleDownloadExcel}
              disabled={isDownloadingExcel}
              className="outstock-btn outstock-btn-secondary"
              style={{ padding: '11px 14px', fontSize: '12.5px', fontWeight: '800' }}
            >
              <Download size={15} />
              <span>{isDownloadingExcel ? 'جاري التحميل...' : 'تحميل Excel للمعاينة'}</span>
            </button>
          </div>
        </div>
      </div>

      {/* العمود الأيسر: الإحصائيات والمعاينة الحية لفقاعات الواتساب */}
      <div style={{ background: '#fff', border: '1.5px solid #cbd5e1', borderRadius: '16px', padding: '16px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <strong style={{ fontSize: '14px', color: '#0f172a', display: 'flex', alignItems: 'center', gap: '6px' }}>
            <Eye size={16} color="#0d9488" />
            <span>معاينة فورية للتقرير قبل الإرسال</span>
          </strong>
          <button
            type="button"
            onClick={handlePreview}
            disabled={isLoadingPreview}
            className="outstock-btn outstock-btn-secondary"
            style={{ padding: '5px 10px', fontSize: '11.5px' }}
          >
            <RefreshCw size={13} className={isLoadingPreview ? 'outstock-spin' : ''} />
            <span>تحديث</span>
          </button>
        </div>

        {previewData?.summary && (
          <>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '8px' }}>
              <div style={{ background: '#f0fdfa', padding: '8px', borderRadius: '10px', textAlign: 'center', border: '1px solid #99f6e4' }}>
                <div style={{ fontSize: '11px', color: '#0f766e', fontWeight: '700' }}>بنود الطلبات</div>
                <div style={{ fontSize: '16px', fontWeight: '900', color: '#134e4a' }}>{previewData.summary.totalItems}</div>
              </div>
              <div style={{ background: '#fffbeb', padding: '8px', borderRadius: '10px', textAlign: 'center', border: '1px solid #fde68a' }}>
                <div style={{ fontSize: '11px', color: '#92400e', fontWeight: '700' }}>انتظار</div>
                <div style={{ fontSize: '16px', fontWeight: '900', color: '#78350f' }}>{previewData.summary.pendingCount}</div>
              </div>
              <div style={{ background: '#eff6ff', padding: '8px', borderRadius: '10px', textAlign: 'center', border: '1px solid #bfdbfe' }}>
                <div style={{ fontSize: '11px', color: '#1e40af', fontWeight: '700' }}>تجهيز</div>
                <div style={{ fontSize: '16px', fontWeight: '900', color: '#1e3a8a' }}>{previewData.summary.inPreparationCount}</div>
              </div>
              <div style={{ background: '#fff1f2', padding: '8px', borderRadius: '10px', textAlign: 'center', border: '1px solid #fecdd3' }} title="أصناف العجز السوقي المجمعة من سجل النواقص بالنظام (market_shortage)">
                <div style={{ fontSize: '11px', color: '#9f1239', fontWeight: '700' }}>أصناف النواقص (السوق)</div>
                <div style={{ fontSize: '16px', fontWeight: '900', color: '#881337' }}>{previewData.deficienciesCount || 0}</div>
              </div>
            </div>
            {previewData.publicBaseUrl && (
              <div style={{ fontSize: '11px', color: '#065f46', background: '#ecfdf5', border: '1px solid #a7f3d0', borderRadius: '9px', padding: '6px 10px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                <span style={{ fontWeight: '800' }}>🔗 النطاق المعتمد لرابط القرار السريع:</span>
                <code dir="ltr" style={{ fontWeight: '700', color: '#0f766e' }}>{previewData.publicBaseUrl}</code>
              </div>
            )}
          </>
        )}

        <div style={{
          background: '#efeae2',
          borderRadius: '14px',
          padding: '12px',
          maxHeight: '420px',
          overflowY: 'auto',
          display: 'flex',
          flexDirection: 'column',
          gap: '10px',
          border: '1px solid #d6d3d1'
        }}>
          {(outputFormat === 'text' || outputFormat === 'both') && (previewData?.previewChunks || []).map((chunk, i) => (
            <div key={i} style={{
              background: '#d9fdd3',
              padding: '10px 12px',
              borderRadius: '12px',
              fontSize: '12px',
              lineHeight: 1.55,
              whiteSpace: 'pre-wrap',
              color: '#0f172a',
              boxShadow: '0 1px 2px rgba(0,0,0,0.08)'
            }}>
              {chunk}
            </div>
          ))}
          {(outputFormat === 'excel' || outputFormat === 'both') && (
            <div style={{ background: '#ffffff', padding: '10px 12px', borderRadius: '12px', display: 'flex', alignItems: 'center', gap: '10px', border: '1px solid #cbd5e1' }}>
              <FileSpreadsheet size={24} color="#15803d" />
              <div style={{ fontSize: '12px' }}>
                <strong style={{ display: 'block', color: '#0f172a' }}>Procurement_Orders_{new Date().toISOString().slice(0, 10)}.xlsx</strong>
                <span style={{ color: '#64748b' }}>
                  {includeIndividualExcelSheet
                    ? 'شامل ورقة «الأصناف المنفصلة للفروع» (دون تجميع) + «كشف المشتريات المجمع» + أوراق الحالات + روابط القرار'
                    : 'شيت إكسل احترافي متعدد الأوراق + روابط قرار سريع + معادلات'}
                </span>
              </div>
            </div>
          )}
        </div>

        {lastResults.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
            <strong style={{ fontSize: '12px', color: '#334155' }}>نتائج الإرسال الأخيرة:</strong>
            {lastResults.map((r, idx) => (
              <div key={idx} style={{
                display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '7px 10px', borderRadius: '8px', fontSize: '12px',
                background: r.success ? '#f0fdf4' : '#fef2f2', border: `1px solid ${r.success ? '#bbf7d0' : '#fecaca'}`
              }}>
                <span style={{ display: 'flex', alignItems: 'center', gap: '6px', fontWeight: '700' }}>
                  {r.success ? <CheckCircle2 size={14} color="#15803d" /> : <AlertCircle size={14} color="#dc2626" />}
                  {r.label} ({r.phone})
                </span>
                <span style={{ fontWeight: '800', color: r.success ? '#15803d' : '#dc2626' }}>
                  {r.success ? `دفعة #${r.batchCode} (${r.itemsCount} بند)` : (r.error || 'فشل')}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
