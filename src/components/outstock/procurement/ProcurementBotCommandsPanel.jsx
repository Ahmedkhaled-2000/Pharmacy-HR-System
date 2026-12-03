import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Bot,
  Power,
  Copy,
  Check,
  Send,
  Search,
  RefreshCw,
  ShieldCheck,
  Bell,
  FileText,
  Clock,
  Terminal,
  Sparkles
} from 'lucide-react';
import {
  outstockGetProcurementWaBotSettings,
  outstockSaveProcurementWaBotSettings,
  outstockGetProcurementWaCommandsCatalog,
  outstockGetProcurementWaRecipients,
  outstockSendProcurementWaHelp
} from '../../../utils/outstockApiClient';

export default function ProcurementBotCommandsPanel({ showToast }) {
  const [settings, setSettings] = useState({
    commandsBotEnabled: true,
    reportCommandsEnabled: true,
    decisionCommandsEnabled: true,
    realtimeOrderAlertsEnabled: true,
    scheduledReportsEnabled: true,
    defaultOutputFormat: 'both',
    includeIndividualBranchText: true,
    includeIndividualExcelSheet: true
  });
  const [canManage, setCanManage] = useState(false);
  const [catalog, setCatalog] = useState([]);
  const [recipients, setRecipients] = useState([]);
  const [selectedRcpId, setSelectedRcpId] = useState('');
  const [searchTerm, setSearchTerm] = useState('');
  const [copiedCmd, setCopiedCmd] = useState('');
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [isSendingHelp, setIsSendingHelp] = useState(false);

  const loadAll = useCallback(async () => {
    setIsLoading(true);
    try {
      const [setRes, catRes, rcpRes] = await Promise.all([
        outstockGetProcurementWaBotSettings(),
        outstockGetProcurementWaCommandsCatalog(),
        outstockGetProcurementWaRecipients()
      ]);
      if (setRes?.success && setRes.settings) {
        setSettings(setRes.settings);
        setCanManage(Boolean(setRes.canManage));
      }
      if (catRes?.success && Array.isArray(catRes.catalog)) {
        setCatalog(catRes.catalog);
      }
      if (rcpRes?.success && Array.isArray(rcpRes.recipients)) {
        const active = rcpRes.recipients.filter((r) => r.is_active !== false);
        setRecipients(active);
        if (active.length > 0 && !selectedRcpId) {
          setSelectedRcpId(active[0].id);
        }
      }
    } catch { } finally {
      setIsLoading(false);
    }
  }, [selectedRcpId]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const handleUpdateSetting = async (patch) => {
    if (!canManage) {
      showToast?.('🔒 تعديل إعدادات البوت متاح للمالك ومدير المشتريات فقط');
      return;
    }
    const optimistic = { ...settings, ...patch };
    setSettings(optimistic);
    setIsSaving(true);
    try {
      const res = await outstockSaveProcurementWaBotSettings(patch);
      if (res?.success && res.settings) {
        setSettings(res.settings);
        showToast?.(res.message || '✅ تم حفظ الإعداد بنجاح');
      } else {
        showToast?.(`⚠️ ${res?.error || 'تعذر حفظ الإعداد'}`);
      }
    } catch (err) {
      showToast?.(`⚠️ ${err.message}`);
    } finally {
      setIsSaving(false);
    }
  };

  const handleCopyCommand = (cmdText) => {
    navigator.clipboard?.writeText(cmdText).catch(() => {});
    setCopiedCmd(cmdText);
    showToast?.(`📋 تم نسخ الأمر: ${cmdText}`);
    setTimeout(() => setCopiedCmd(''), 1800);
  };

  const handleSendHelpToSelected = async () => {
    if (!selectedRcpId) {
      showToast?.('⚠️ يرجى اختيار رقم من قائمة فريق المشتريات أولاً');
      return;
    }
    setIsSendingHelp(true);
    try {
      const res = await outstockSendProcurementWaHelp(selectedRcpId);
      if (res?.success) {
        showToast?.(res.message || '✅ تم إرسال قائمة الأوامر بنجاح');
      } else {
        showToast?.(`⚠️ ${res?.error || 'تعذر إرسال القائمة'}`);
      }
    } finally {
      setIsSendingHelp(false);
    }
  };

  const filteredCatalog = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return catalog;
    return catalog
      .map((grp) => ({
        ...grp,
        items: (grp.items || []).filter(
          (it) =>
            it.command.toLowerCase().includes(q) ||
            it.description.toLowerCase().includes(q) ||
            it.example.toLowerCase().includes(q)
        )
      }))
      .filter((grp) => grp.items.length > 0);
  }, [catalog, searchTerm]);

  const switchCards = [
    {
      key: 'commandsBotEnabled',
      title: 'نظام أوامر بوت الواتساب للمشتريات',
      desc: 'تشغيل أو إيقاف استقبال والرد على أوامر الواتساب الواردة من مدير وفريق المشتريات',
      icon: Bot,
      color: '#0f766e'
    },
    {
      key: 'reportCommandsEnabled',
      title: 'أوامر سحب التقارير والأدوية المتناقصة',
      desc: 'السماح بسحب تقارير الفروع، تقرير الأدوية متناقص، الأصناف المنفصلة، والإكسل عبر الواتساب',
      icon: FileText,
      color: '#0284c7'
    },
    {
      key: 'decisionCommandsEnabled',
      title: 'أوامر الرد واتخاذ القرار على الأصناف',
      desc: 'السماح بإرسال متوفر / كمية / تجهيز / غير متوفر / الكل متوفر عبر رسائل الواتساب',
      icon: ShieldCheck,
      color: '#059669'
    },
    {
      key: 'realtimeOrderAlertsEnabled',
      title: 'إشعارات الطلبات الفورية لمدير المشتريات',
      desc: 'إرسال رسالة تلقائية فورية لمدير المشتريات عند تسجيل أو تعديل طلب نواقص بالفرع',
      icon: Bell,
      color: '#d97706'
    },
    {
      key: 'scheduledReportsEnabled',
      title: 'نظام إرسال التقارير المجدولة آلياً',
      desc: 'تفعيل أو إيقاف المرسل الآلي لكافة التقارير المجدولة بتوقيت القاهرة',
      icon: Clock,
      color: '#6d28d9'
    },
    {
      key: 'includeIndividualBranchText',
      title: 'رسالة الأصناف المنفصلة للفروع (دون تجميع)',
      desc: 'تفعيل إرسال قائمة الأصناف المنفصلة في النص عند سحب التقارير دون جمع المتكرر داخل الفرع',
      icon: Sparkles,
      color: '#be185d'
    }
  ];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      {/* ── 1. لوحة التحكم الفوري بتفعيل/إيقاف البوت والرسائل ── */}
      <div style={{ background: '#ffffff', border: '1.5px solid #cbd5e1', borderRadius: '16px', padding: '18px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px', marginBottom: '14px' }}>
          <div>
            <strong style={{ fontSize: '15px', color: '#0f172a', display: 'flex', alignItems: 'center', gap: '8px' }}>
              <Power size={18} color="#0d9488" />
              <span>التحكم في تفعيل وإيقاف نظام رسائل وأوامر واتساب مدير المشتريات</span>
            </strong>
            <p style={{ margin: '4px 0 0', fontSize: '12px', color: '#64748b' }}>
              يمكنك التحكم من هنا أو مباشرة من الواتساب بإرسال: <code>ايقاف اوامر المشتريات</code> / <code>تفعيل اوامر المشتريات</code> / <code>ايقاف رسائل المشتريات</code> / <code>تفعيل رسائل المشتريات</code>
            </p>
          </div>
          <button type="button" onClick={loadAll} className="outstock-btn outstock-btn-secondary" style={{ padding: '6px 12px', fontSize: '12px' }}>
            <RefreshCw size={13} className={isLoading ? 'outstock-spin' : ''} />
            <span>تحديث الحالة</span>
          </button>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(290px, 1fr))', gap: '10px' }}>
          {switchCards.map((item) => {
            const Icon = item.icon;
            const enabled = settings[item.key] !== false;
            return (
              <div
                key={item.key}
                style={{
                  border: `1.5px solid ${enabled ? '#99f6e4' : '#fecaca'}`,
                  background: enabled ? '#f0fdfa' : '#fef2f2',
                  borderRadius: '12px',
                  padding: '12px',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: '10px'
                }}
              >
                <div style={{ display: 'flex', gap: '10px', alignItems: 'flex-start' }}>
                  <div style={{ padding: '8px', borderRadius: '10px', background: '#ffffff', color: item.color, border: '1px solid #e2e8f0' }}>
                    <Icon size={17} />
                  </div>
                  <div>
                    <div style={{ fontSize: '13px', fontWeight: '800', color: '#0f172a' }}>{item.title}</div>
                    <div style={{ fontSize: '11px', color: '#475569', marginTop: '2px', lineHeight: 1.4 }}>{item.desc}</div>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={isSaving || !canManage}
                  onClick={() => handleUpdateSetting({ [item.key]: !enabled })}
                  style={{
                    minWidth: '84px',
                    padding: '7px 12px',
                    borderRadius: '9px',
                    border: 'none',
                    fontWeight: '900',
                    fontSize: '12px',
                    cursor: canManage ? 'pointer' : 'not-allowed',
                    background: enabled ? '#059669' : '#dc2626',
                    color: '#ffffff'
                  }}
                >
                  {enabled ? 'مفعّل ✓' : 'موقوف ✕'}
                </button>
              </div>
            );
          })}
        </div>

        {/* الصيغة الافتراضية عند طلب التقارير عبر البوت */}
        <div style={{ marginTop: '14px', padding: '12px', borderRadius: '12px', background: '#f8fafc', border: '1px solid #e2e8f0', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
          <div>
            <strong style={{ fontSize: '12.5px', color: '#0f172a' }}>الصيغة الافتراضية للرد عند طلب تقرير بالواتساب (مثل أمر «مشتريات» أو «تقارير الفروع»):</strong>
            <div style={{ fontSize: '11px', color: '#64748b', marginTop: '2px' }}>
              يمكن للمرسل دائماً التجاوز بإضافة كلمة <code>اكسل</code> أو <code>نص</code> أو <code>الاثنين</code> في نهاية الأمر.
            </div>
          </div>
          <div style={{ display: 'flex', gap: '6px' }}>
            {[
              { id: 'text', label: '💬 نص فقط' },
              { id: 'excel', label: '📊 إكسل فقط' },
              { id: 'both', label: '⚡ الاثنين معاً' }
            ].map((opt) => {
              const active = settings.defaultOutputFormat === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  disabled={isSaving || !canManage}
                  onClick={() => handleUpdateSetting({ defaultOutputFormat: opt.id })}
                  style={{
                    padding: '7px 12px',
                    borderRadius: '9px',
                    border: `1.5px solid ${active ? '#0f766e' : '#cbd5e1'}`,
                    background: active ? '#0f766e' : '#ffffff',
                    color: active ? '#ffffff' : '#334155',
                    fontWeight: '800',
                    fontSize: '12px',
                    cursor: 'pointer'
                  }}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* ── 2. قائمة أوامر الواتساب الكاملة لمدير المشتريات ── */}
      <div style={{ background: '#ffffff', border: '1.5px solid #cbd5e1', borderRadius: '16px', padding: '18px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px', marginBottom: '12px' }}>
          <div>
            <strong style={{ fontSize: '15px', color: '#0f172a', display: 'flex', alignItems: 'center', gap: '8px' }}>
              <Terminal size={18} color="#0d9488" />
              <span>قائمة أوامر الواتساب المعتمدة لمدير وفريق المشتريات</span>
            </strong>
            <p style={{ margin: '3px 0 0', fontSize: '12px', color: '#64748b' }}>
              عند إرسال جملة <strong>«اوامر المشتريات»</strong> في الواتساب سيرد البوت تلقائياً بهذه القائمة حسب صلاحيات المرسل.
            </p>
          </div>

          <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
            {recipients.length > 0 && (
              <>
                <select
                  value={selectedRcpId}
                  onChange={(e) => setSelectedRcpId(e.target.value)}
                  className="outstock-form-select"
                  style={{ minHeight: '36px', fontSize: '12px', minWidth: '185px' }}
                >
                  {recipients.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.label} ({r.phone})
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={handleSendHelpToSelected}
                  disabled={isSendingHelp}
                  className="outstock-btn outstock-btn-whatsapp"
                  style={{ padding: '7px 12px', fontSize: '12px', fontWeight: '800' }}
                >
                  <Send size={14} />
                  <span>{isSendingHelp ? 'جاري الإرسال...' : 'إرسال القائمة للمستلم عبر واتساب'}</span>
                </button>
              </>
            )}
          </div>
        </div>

        <div style={{ position: 'relative', marginBottom: '14px' }}>
          <Search size={15} style={{ position: 'absolute', right: '12px', top: '50%', transform: 'translateY(-50%)', color: '#94a3b8' }} />
          <input
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="🔍 ابحث في أوامر الواتساب (مثال: متناقص، منفصلة، اكسل، متوفر، ايقاف)..."
            className="outstock-form-input"
            style={{ paddingRight: '36px', minHeight: '38px', fontSize: '12.5px', width: '100%' }}
          />
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
          {filteredCatalog.map((grp) => (
            <div key={grp.group} style={{ border: '1px solid #e2e8f0', borderRadius: '14px', padding: '12px', background: '#f8fafc' }}>
              <strong style={{ display: 'block', fontSize: '13.5px', color: '#0f766e', marginBottom: '10px' }}>
                {grp.groupTitle}
              </strong>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(290px, 1fr))', gap: '8px' }}>
                {grp.items.map((item) => {
                  const isCopied = copiedCmd === item.example;
                  return (
                    <div
                      key={item.command}
                      style={{
                        background: '#ffffff',
                        border: '1px solid #cbd5e1',
                        borderRadius: '10px',
                        padding: '10px 12px',
                        display: 'flex',
                        flexDirection: 'column',
                        justifyContent: 'space-between',
                        gap: '6px'
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                        <code style={{
                          background: '#f0fdfa',
                          color: '#0f766e',
                          border: '1px solid #99f6e4',
                          padding: '3px 8px',
                          borderRadius: '7px',
                          fontSize: '12px',
                          fontWeight: '800'
                        }}>
                          {item.command}
                        </code>
                        <button
                          type="button"
                          onClick={() => handleCopyCommand(item.example)}
                          style={{
                            border: '1px solid #cbd5e1',
                            background: isCopied ? '#dcfce7' : '#f8fafc',
                            color: isCopied ? '#15803d' : '#334155',
                            borderRadius: '7px',
                            padding: '4px 8px',
                            fontSize: '11px',
                            fontWeight: '700',
                            cursor: 'pointer',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '4px'
                          }}
                        >
                          {isCopied ? <Check size={12} /> : <Copy size={12} />}
                          <span>{isCopied ? 'تم النسخ' : 'نسخ'}</span>
                        </button>
                      </div>
                      <div style={{ fontSize: '11.5px', color: '#334155', lineHeight: 1.45 }}>{item.description}</div>
                      <div style={{ fontSize: '11px', color: '#64748b' }}>
                        مثال: <span style={{ fontWeight: '700', color: '#0f172a' }}>{item.example}</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
