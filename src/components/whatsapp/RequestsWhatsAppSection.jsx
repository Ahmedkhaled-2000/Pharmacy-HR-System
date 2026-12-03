import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  Inbox, Send, Plus, Trash2, CheckCircle2, AlertCircle, ShieldCheck,
  Sliders, Sparkles, Eye, RotateCcw, Search, Phone, Moon, Lock,
  RefreshCw, ChevronDown, ChevronUp, Crown, CheckSquare, Square, Clock, FileEdit
} from 'lucide-react';
import {
  REQUEST_TYPE_GROUPS,
  ALL_REQUEST_TYPE_KEYS,
  REQUEST_TYPE_META_MAP,
  DEFAULT_MASTER_REQUEST_TEMPLATE,
  TEMPLATE_VARIABLES,
  getDefaultWhatsAppRequestsConfig,
  mergeWithDefaultWhatsAppRequestsConfig,
  buildSampleRequestByType,
  renderRequestWhatsAppPreview
} from '../../utils/whatsappRequestTemplates';

function normalizePhone(raw) {
  if (!raw) return '';
  let c = String(raw).replace(/\D/g, '');
  if (c.startsWith('00')) c = c.replace(/^00+/, '');
  if (c.startsWith('01') && c.length === 11) c = '2' + c;
  else if (c.startsWith('1') && c.length === 10) c = '20' + c;
  return c;
}

/**
 * تنسيق نص الواتساب للعرض الواقعي في المعاينة الحية (*عريض*، `كود`، روابط)
 */
function renderWhatsAppRichText(text) {
  if (!text) return null;
  const lines = String(text).split('\n');
  return lines.map((line, lineIdx) => {
    const tokens = line.split(/(\*[^*]+\*|`[^`]+`|https?:\/\/[^\s]+)/g);
    return (
      <div key={lineIdx} style={{ minHeight: '1.35em', wordBreak: 'break-word' }}>
        {tokens.map((tok, i) => {
          if (!tok) return null;
          if (tok.startsWith('*') && tok.endsWith('*') && tok.length > 2) {
            return <strong key={i} style={{ fontWeight: 800, color: '#0f172a' }}>{tok.slice(1, -1)}</strong>;
          }
          if (tok.startsWith('`') && tok.endsWith('`') && tok.length > 2) {
            return (
              <code key={i} style={{
                background: 'rgba(15, 23, 42, 0.08)',
                padding: '1px 5px',
                borderRadius: '5px',
                fontFamily: 'monospace',
                fontSize: '12px',
                color: '#0f766e',
                fontWeight: 700
              }}>
                {tok.slice(1, -1)}
              </code>
            );
          }
          if (tok.startsWith('http://') || tok.startsWith('https://')) {
            return (
              <span key={i} style={{ color: '#0284c7', textDecoration: 'underline', fontWeight: 600, direction: 'ltr', unicodeBidi: 'embed' }}>
                {tok}
              </span>
            );
          }
          return <React.Fragment key={i}>{tok}</React.Fragment>;
        })}
      </div>
    );
  });
}

export default function RequestsWhatsAppSection({
  state,
  setState,
  saveState,
  showToast,
  ownerWhatsAppFallback = ''
}) {
  const [config, setConfig] = useState(() =>
    mergeWithDefaultWhatsAppRequestsConfig(state?.orgSettings?.whatsappRequestsConfig)
  );
  const [isSaving, setIsSaving] = useState(false);
  const [isTesting, setIsTesting] = useState(false);
  // إرسال رسالة تجريبية
  const [logs, setLogs] = useState([]);
  const [isLoadingLogs, setIsLoadingLogs] = useState(false);
  const [healthData, setHealthData] = useState(null);
  const [isCheckingHealth, setIsCheckingHealth] = useState(false);
  const [isRunningBackfill, setIsRunningBackfill] = useState(false);
  const [parityAuditData, setParityAuditData] = useState(null);
  const [isAuditingParity, setIsAuditingParity] = useState(false);
  const [isCleaningParity, setIsCleaningParity] = useState(false);
  const [explainEmpId, setExplainEmpId] = useState('');
  const [explainType, setExplainType] = useState('overtime');
  const [routingExplanation, setRoutingExplanation] = useState(null);

  // إضافة رقم جديد
  const [newPhone, setNewPhone] = useState('');
  const [newLabel, setNewLabel] = useState('');
  const [newRole, setNewRole] = useState('owner');
  const [newCanDecide, setNewCanDecide] = useState(true);

  // تصفية وعرض أنواع الطلبات
  const [typeSearch, setTypeSearch] = useState('');
  const [expandedGroups, setExpandedGroups] = useState(() => {
    const m = {};
    REQUEST_TYPE_GROUPS.forEach((g, idx) => { m[g.id] = idx < 3; });
    return m;
  });

  // استوديو القوالب والمعاينة
  const [editingTemplateTarget, setEditingTemplateTarget] = useState('default'); // 'default' | typeKey
  const [previewTypeKey, setPreviewTypeKey] = useState('loan');
  const [testTargetPhone, setTestTargetPhone] = useState('');
  const textareaRef = useRef(null);

  const authHeaders = useMemo(() => ({
    'Content-Type': 'application/json',
    'Authorization': `Bearer ${localStorage.getItem('app_auth_token') || ''}`,
    'X-App-Role': localStorage.getItem('app_auth_role') || 'owner'
  }), []);

  // جلب الإعدادات الحاكمة من الخادم (بحيث يحترم التعديلات والحذف دون ارتداد)
  const fetchConfigFromServer = useCallback(async () => {
    try {
      const resp = await fetch('/api/whatsapp/requests/config', { headers: authHeaders });
      if (resp.ok) {
        const data = await resp.json();
        if (data.success && data.config) {
          const merged = mergeWithDefaultWhatsAppRequestsConfig(data.config);
          setConfig((prev) => {
            const prevRev = Number(prev?.configRevision) || 0;
            const srvRev = Number(merged?.configRevision) || 0;
            const prevTime = new Date(prev?.updatedAt || 0).getTime() || 0;
            const srvTime = new Date(merged?.updatedAt || 0).getTime() || 0;
            if (srvRev > prevRev || (srvRev === prevRev && srvTime >= prevTime)) {
              return merged;
            }
            return prev;
          });
          if (typeof setState === 'function') {
            setState((prev) => {
              const cur = prev?.orgSettings?.whatsappRequestsConfig;
              const curRev = Number(cur?.configRevision) || 0;
              if ((Number(merged.configRevision) || 0) >= curRev) {
                return {
                  ...prev,
                  orgSettings: {
                    ...(prev?.orgSettings || {}),
                    whatsappRequestsConfig: merged
                  }
                };
              }
              return prev;
            });
          }
        }
      }
    } catch (err) {
      console.warn('[WA Requests] Fetch config warning:', err.message);
    }
  }, [authHeaders, setState]);

  const fetchLogs = useCallback(async () => {
    setIsLoadingLogs(true);
    try {
      const resp = await fetch('/api/whatsapp/requests/logs?limit=15', { headers: authHeaders });
      if (resp.ok) {
        const data = await resp.json();
        if (data.success && Array.isArray(data.logs)) {
          setLogs(data.logs);
        }
      }
    } catch {} finally {
      setIsLoadingLogs(false);
    }
  }, [authHeaders]);

  useEffect(() => {
    fetchConfigFromServer();
    fetchLogs();
  }, [fetchConfigFromServer, fetchLogs]);

  // دالة الحفظ الذري المحصّن ضد ارتداد الأرقام المحذوفة أو المعدلة
  const persistConfig = useCallback(async (nextConfigPartial, toastMessage = null, silent = false) => {
    const nowIso = new Date().toISOString();
    const nextConfig = mergeWithDefaultWhatsAppRequestsConfig({
      ...config,
      ...nextConfigPartial,
      configRevision: (Number(config?.configRevision) || 1) + 1,
      updatedAt: nowIso
    });

    // 1. تحديث فوري للواجهة لمنع أي وميض أو ارتداد
    setConfig(nextConfig);
    if (typeof setState === 'function') {
      setState((prev) => ({
        ...prev,
        orgSettings: {
          ...(prev?.orgSettings || {}),
          whatsappRequestsConfig: nextConfig
        }
      }));
    }

    setIsSaving(true);
    try {
      const resp = await fetch('/api/whatsapp/requests/config', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ config: nextConfig })
      });
      const data = await resp.json().catch(() => ({}));
      if (resp.ok && data.success && data.config) {
        const serverSaved = mergeWithDefaultWhatsAppRequestsConfig(data.config);
        setConfig(serverSaved);
        if (typeof setState === 'function') {
          const nextStateSnapshot = {
            ...(state || {}),
            orgSettings: {
              ...(state?.orgSettings || {}),
              whatsappRequestsConfig: serverSaved
            }
          };
          setState((prev) => ({
            ...prev,
            orgSettings: {
              ...(prev?.orgSettings || {}),
              whatsappRequestsConfig: serverSaved
            }
          }));
          if (typeof saveState === 'function') {
            saveState(nextStateSnapshot, { entityType: 'orgSettings' }).catch(() => {});
          }
        }
        if (!silent) {
          showToast?.(toastMessage || '💾 تم حفظ إعدادات وأرقام طلبات الواتساب وتثبيتها بنجاح!');
        }
      } else {
        if (!silent) showToast?.(`⚠️ ${data.error || 'تعذر الحفظ على الخادم'}`);
      }
    } catch {
      if (!silent) showToast?.('❌ تعذر الاتصال بالخادم لحفظ الإعدادات');
    } finally {
      setIsSaving(false);
    }
  }, [config, authHeaders, setState, saveState, state, showToast]);

  // إضافة رقم هاتف جديد للمالك/الإدارة
  const handleAddRecipient = async () => {
    const clean = normalizePhone(newPhone);
    if (!clean || clean.length < 9) {
      showToast?.('⚠️ يرجى إدخال رقم هاتف صحيح (مثال: 01012345678)');
      return;
    }
    const existing = config.recipients || [];
    if (existing.some((r) => normalizePhone(r.phone) === clean)) {
      showToast?.('⚠️ هذا الرقم مسجل بالفعل في القائمة');
      return;
    }
    const added = {
      id: `rcp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      phone: clean,
      label: newLabel.trim() || (newRole === 'owner' ? 'المالك' : newRole === 'gm' ? 'المدير العام' : 'مسؤول الإدارة'),
      role: newRole,
      canDecide: Boolean(newCanDecide),
      enabled: true,
      allowedCategories: ['all']
    };
    const nextRecipients = [...existing, added];
    setNewPhone('');
    setNewLabel('');
    await persistConfig({ recipients: nextRecipients }, `📱 تم إضافة الرقم (+${clean}) وتثبيته بنجاح!`);
  };

  // حذف رقم نهائياً مع ضمان عدم الارتداد
  const handleRemoveRecipient = async (phoneToRemove) => {
    const cleanTarget = normalizePhone(phoneToRemove);
    const nextRecipients = (config.recipients || []).filter((r) => normalizePhone(r.phone) !== cleanTarget);
    await persistConfig({ recipients: nextRecipients }, `🗑️ تم حذف الرقم (+${cleanTarget}) نهائياً من القائمة.`);
  };

  // تحديث خصائص رقم موجود (صلاحية القرار، التفعيل، التسمية، الفئات)
  const handleUpdateRecipient = async (phoneTarget, patch) => {
    const cleanTarget = normalizePhone(phoneTarget);
    const nextRecipients = (config.recipients || []).map((r) =>
      normalizePhone(r.phone) === cleanTarget ? { ...r, ...patch } : r
    );
    await persistConfig({ recipients: nextRecipients }, '✅ تم تحديث صلاحيات الرقم وحفظها.');
  };

  // استيراد رقم المالك من تبويب VIP إذا كان مسجلاً
  const handleImportOwnerFallback = async () => {
    const clean = normalizePhone(ownerWhatsAppFallback || state?.orgSettings?.ownerPhone || '');
    if (!clean || clean.length < 9) {
      showToast?.('⚠️ لا يوجد رقم مالك مسجل حالياً للاستيراد');
      return;
    }
    if ((config.recipients || []).some((r) => normalizePhone(r.phone) === clean)) {
      showToast?.('ℹ️ رقم المالك موجود بالفعل في القائمة');
      return;
    }
    const nextRecipients = [
      ...(config.recipients || []),
      {
        id: `rcp_owner_${Date.now()}`,
        phone: clean,
        label: 'د/ سيف مقرب (المالك)',
        role: 'owner',
        canDecide: true,
        enabled: true,
        allowedCategories: ['all']
      }
    ];
    await persistConfig({ recipients: nextRecipients }, `👑 تم استيراد وتثبيت رقم المالك (+${clean}) بنجاح!`);
  };

  // تبديل نوع طلب واحد أو مجموعة كاملة
  const handleToggleSingleType = (typeKey) => {
    const cur = config.enabledTypes?.[typeKey] !== false;
    const nextMap = { ...(config.enabledTypes || {}), [typeKey]: !cur };
    persistConfig({ typeSelectionMode: 'selected', enabledTypes: nextMap }, null, true);
  };

  const handleToggleGroup = (group, enableVal) => {
    const nextMap = { ...(config.enabledTypes || {}) };
    group.types.forEach((t) => { nextMap[t.key] = enableVal; });
    persistConfig({ typeSelectionMode: 'selected', enabledTypes: nextMap }, `${enableVal ? '✅ تم تفعيل' : '⏸️ تم إيقاف'} فئة (${group.title})`);
  };

  const handleApplyPreset = (preset) => {
    const nextMap = { ...(config.enabledTypes || {}) };
    if (preset === 'all') {
      ALL_REQUEST_TYPE_KEYS.forEach((k) => { nextMap[k] = true; });
      persistConfig({ typeSelectionMode: 'all', enabledTypes: nextMap }, '✅ تم تفعيل جميع أنواع الطلبات في المنظومة.');
    } else if (preset === 'none') {
      ALL_REQUEST_TYPE_KEYS.forEach((k) => { nextMap[k] = false; });
      persistConfig({ typeSelectionMode: 'selected', enabledTypes: nextMap }, '⏸️ تم إلغاء تحديد جميع الأنواع.');
    } else if (preset === 'financial_critical') {
      const hot = new Set(['loan', 'meds', 'bonus', 'resignation', 'withdraw', 'emergency_cover', 'expense', 'penalty_objection', 'disciplinary_penalty']);
      ALL_REQUEST_TYPE_KEYS.forEach((k) => { nextMap[k] = hot.has(k); });
      persistConfig({ typeSelectionMode: 'selected', enabledTypes: nextMap }, '💳 تم تحديد الطلبات المالية والحساسة فقط.');
    } else if (preset === 'leaves_perms') {
      const lp = new Set(['leave', 'annual_leave', 'sick_leave', 'emergency_leave', 'unpaid_leave', 'long_leave', 'weekly_rest', 'leave_comp_off', 'permission', 'early_exit', 'swap']);
      ALL_REQUEST_TYPE_KEYS.forEach((k) => { nextMap[k] = lp.has(k); });
      persistConfig({ typeSelectionMode: 'selected', enabledTypes: nextMap }, '🏖️ تم تحديد الإجازات والأذونات وتبديل الورديات.');
    }
  };

  // تحرير القوالب وإدراج المتغيرات
  const currentEditingText = useMemo(() => {
    if (editingTemplateTarget === 'default') {
      return config.templates?.default || DEFAULT_MASTER_REQUEST_TEMPLATE;
    }
    return config.templates?.byType?.[editingTemplateTarget] ?? (config.templates?.default || DEFAULT_MASTER_REQUEST_TEMPLATE);
  }, [config.templates, editingTemplateTarget]);

  const handleTemplateTextChange = (val) => {
    if (editingTemplateTarget === 'default') {
      setConfig((prev) => ({
        ...prev,
        templates: { ...(prev.templates || {}), default: val }
      }));
    } else {
      setConfig((prev) => ({
        ...prev,
        templates: {
          ...(prev.templates || {}),
          byType: { ...(prev.templates?.byType || {}), [editingTemplateTarget]: val }
        }
      }));
    }
  };

  const handleInsertVariable = (token) => {
    const el = textareaRef.current;
    if (!el) {
      handleTemplateTextChange(currentEditingText + ' ' + token);
      return;
    }
    const start = el.selectionStart || 0;
    const end = el.selectionEnd || 0;
    const updated = currentEditingText.slice(0, start) + token + currentEditingText.slice(end);
    handleTemplateTextChange(updated);
    setTimeout(() => {
      el.focus();
      el.setSelectionRange(start + token.length, start + token.length);
    }, 0);
  };

  const handleResetTemplate = async () => {
    if (editingTemplateTarget === 'default') {
      await persistConfig({
        templates: { ...(config.templates || {}), default: DEFAULT_MASTER_REQUEST_TEMPLATE }
      }, '🔄 تم استعادة النموذج الموحد الافتراضي.');
    } else {
      const nextByType = { ...(config.templates?.byType || {}) };
      delete nextByType[editingTemplateTarget];
      await persistConfig({
        templates: { ...(config.templates || {}), byType: nextByType }
      }, '🔄 تم إلغاء التخصيص والعودة للنموذج الموحد.');
    }
  };

  // المعاينة الحية التفاعلية
  const activePreviewType = editingTemplateTarget !== 'default' ? editingTemplateTarget : previewTypeKey;
  const sampleRequestObj = useMemo(() => (
    buildSampleRequestByType(activePreviewType, state?.employees || [], state?.branches || [], state?.requests || [])
  ), [activePreviewType, state?.employees, state?.branches, state?.requests]);

  const livePreviewMessage = useMemo(() => {
    const tpl = editingTemplateTarget !== 'default'
      ? currentEditingText
      : (config.templates?.byType?.[activePreviewType] || currentEditingText);
    return renderRequestWhatsAppPreview({
      templateText: tpl,
      sampleRequest: sampleRequestObj,
      orgSettings: state?.orgSettings,
      interactiveControl: config.interactiveControl
    });
  }, [editingTemplateTarget, currentEditingText, config.templates, activePreviewType, sampleRequestObj, state?.orgSettings, config.interactiveControl]);

  // إرسال رسالة اختبار حية
  const handleSendTest = async () => {
    const target = normalizePhone(testTargetPhone || config.recipients?.[0]?.phone || ownerWhatsAppFallback || '');
    if (!target || target.length < 9) {
      showToast?.('⚠️ يرجى إضافة رقم هاتف في القائمة أولاً أو اختيار رقم للاختبار');
      return;
    }
    setIsTesting(true);
    try {
      // حفظ القالب الحالي قبل الاختبار لضمان تطابق الرسالة المرسلة
      await persistConfig({ templates: config.templates }, null, true);
      const resp = await fetch('/api/whatsapp/requests/test', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          phone: target,
          requestType: activePreviewType,
          sampleRequest: sampleRequestObj
        })
      });
      const data = await resp.json().catch(() => ({}));
      if (resp.ok && data.success) {
        showToast?.(`📲 ${data.message}`);
        fetchLogs();
      } else {
        showToast?.(`⚠️ ${data.error || 'تعذر إرسال رسالة الاختبار'}`);
      }
    } catch {
      showToast?.('❌ خطأ في الاتصال بخادم الواتساب');
    } finally {
      setIsTesting(false);
    }
  };

  const enabledTypesCount = useMemo(() => (
    ALL_REQUEST_TYPE_KEYS.filter((k) => config.enabledTypes?.[k] !== false).length
  ), [config.enabledTypes]);

  const filteredGroups = useMemo(() => {
    const q = typeSearch.trim().toLowerCase();
    if (!q) return REQUEST_TYPE_GROUPS;
    return REQUEST_TYPE_GROUPS
      .map((g) => ({
        ...g,
        types: g.types.filter((t) => t.label.toLowerCase().includes(q) || t.key.toLowerCase().includes(q))
      }))
      .filter((g) => g.types.length > 0 || g.title.toLowerCase().includes(q));
  }, [typeSearch]);

  const cardStyle = {
    background: '#ffffff',
    border: '1.5px solid #e2e8f0',
    borderRadius: '16px',
    padding: '20px 22px',
    marginBottom: '18px',
    boxShadow: '0 4px 16px rgba(15, 23, 42, 0.04)'
  };

  return (
    <div style={{ direction: 'rtl', color: '#0f172a' }}>
      {/* ── 1. شريط القيادة والحالة والمفاتيح الرئيسية ─────────────────────── */}
      <div style={{
        ...cardStyle,
        background: config.enabled
          ? 'linear-gradient(135deg, rgba(16, 185, 129, 0.06) 0%, #ffffff 100%)'
          : 'linear-gradient(135deg, rgba(148, 163, 184, 0.08) 0%, #ffffff 100%)',
        border: config.enabled ? '1.5px solid #10b981' : '1.5px solid #cbd5e1'
      }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '16px', paddingBottom: '14px', borderBottom: '1px solid #e2e8f0' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
            <div style={{
              width: '48px', height: '48px', borderRadius: '14px',
              background: config.enabled ? 'linear-gradient(135deg, #059669, #10b981)' : 'linear-gradient(135deg, #64748b, #94a3b8)',
              color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center',
              boxShadow: config.enabled ? '0 4px 14px rgba(16, 185, 129, 0.3)' : 'none'
            }}>
              <Inbox style={{ width: '24px', height: '24px' }} />
            </div>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                <h3 style={{ margin: 0, fontSize: '17px', fontWeight: 900, color: '#0f172a' }}>
                  إرسال والتحكم في طلبات الموظفين عبر الواتساب
                </h3>
                <span style={{
                  fontSize: '11.5px', fontWeight: 800, padding: '3px 10px', borderRadius: '20px',
                  background: config.enabled ? '#d1fae5' : '#f1f5f9',
                  color: config.enabled ? '#065f46' : '#475569'
                }}>
                  {config.enabled ? `🟢 مفعل · ${enabledTypesCount}/${ALL_REQUEST_TYPE_KEYS.length} نوع` : '⏸️ متوقف حالياً'}
                </span>
                {isSaving && (
                  <span style={{ fontSize: '11.5px', color: '#0284c7', fontWeight: 700 }}>⏳ جاري الحفظ...</span>
                )}
              </div>
              <p style={{ margin: '4px 0 0', fontSize: '12.5px', color: '#475569' }}>
                إرسال كافة طلبات الموظفين ومديري الفروع فورياً إلى أرقام المالك والإدارة (على غرار رسائل Gmail) مع إمكانية القبول أو الرفض الفوري مباشرة من الواتساب.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => persistConfig({ enabled: !config.enabled }, !config.enabled ? '🟢 تم تفعيل إرسال طلبات الموظفين عبر الواتساب!' : '⏸️ تم إيقاف إرسال الطلبات عبر الواتساب.')}
            style={{
              display: 'inline-flex', alignItems: 'center', gap: '10px',
              padding: '10px 18px', borderRadius: '12px', border: 'none', cursor: 'pointer',
              background: config.enabled ? '#059669' : '#e2e8f0',
              color: config.enabled ? '#ffffff' : '#334155',
              fontSize: '13.5px', fontWeight: 800,
              boxShadow: config.enabled ? '0 4px 12px rgba(5, 150, 105, 0.3)' : 'none'
            }}
          >
            <span>{config.enabled ? '✅ النظام مفعل (اضغط للإيقاف)' : '▶️ تفعيل النظام الآن'}</span>
          </button>
        </div>

        {/* قواعد التوجيه الذكي */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '12px', marginTop: '14px' }}>
          <label style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', background: '#f8fafc', padding: '10px 12px', borderRadius: '10px', border: '1px solid #e2e8f0', cursor: 'pointer', margin: 0 }}>
            <input
              type="checkbox"
              checked={config.waitForBranchManagerOnDualApproval !== false}
              onChange={(e) => persistConfig({ waitForBranchManagerOnDualApproval: e.target.checked })}
              style={{ width: '18px', height: '18px', accentColor: '#059669', marginTop: '2px' }}
            />
            <div>
              <div style={{ fontSize: '13px', fontWeight: 800, color: '#0f172a' }}>انتظار مراجعة مدير الفرع للطلبات المزدوجة</div>
              <div style={{ fontSize: '11.5px', color: '#64748b' }}>لا يصل إشعار للمالك إلا بعد اعتماد/إحالة مدير الفرع (مثل الإجازات والاستقالات)</div>
            </div>
          </label>

          <label style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', background: '#ecfdf5', padding: '10px 12px', borderRadius: '10px', border: '1px solid #a7f3d0', cursor: 'pointer', margin: 0 }}>
            <input
              type="checkbox"
              checked={config.sendImmediatelyIfBranchHasNoManager !== false}
              onChange={(e) => persistConfig({ sendImmediatelyIfBranchHasNoManager: e.target.checked })}
              style={{ width: '18px', height: '18px', accentColor: '#059669', marginTop: '2px' }}
            />
            <div>
              <div style={{ fontSize: '13px', fontWeight: 800, color: '#065f46' }}>🚨 إرسال فوري للفروع بدون مدير معيّن</div>
              <div style={{ fontSize: '11.5px', color: '#047857' }}>في حال عدم تعيين مدير للفرع، يُرسل الطلب فوراً لواتساب المالك دون انتظار</div>
            </div>
          </label>

          <label style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', background: '#f8fafc', padding: '10px 12px', borderRadius: '10px', border: '1px solid #e2e8f0', cursor: 'pointer', margin: 0 }}>
            <input
              type="checkbox"
              checked={config.deferSwapUntilPeerApproved !== false}
              onChange={(e) => persistConfig({ deferSwapUntilPeerApproved: e.target.checked })}
              style={{ width: '18px', height: '18px', accentColor: '#059669', marginTop: '2px' }}
            />
            <div>
              <div style={{ fontSize: '13px', fontWeight: 800, color: '#0f172a' }}>تأجيل تبديل الوردية حتى موافقة الزميل</div>
              <div style={{ fontSize: '11.5px', color: '#64748b' }}>تجنب إزعاج المالك بطلبات تبديل لم يوافق عليها الزميل البديل بعد</div>
            </div>
          </label>
        </div>
      </div>

      {/* ── 2. أرقام المالك والإدارة المستلمة وصلاحيات القرار (Anti-Rebound) ── */}
      <div style={cardStyle}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px', marginBottom: '14px' }}>
          <div>
            <h4 style={{ margin: 0, fontSize: '15.5px', fontWeight: 900, color: '#0f172a', display: 'flex', alignItems: 'center', gap: '8px' }}>
              <Phone style={{ width: '18px', height: '18px', color: '#059669' }} />
              <span>أرقام المالك والإدارة المستلمة للطلبات ({(config.recipients || []).length})</span>
            </h4>
            <p style={{ margin: '3px 0 0', fontSize: '12px', color: '#64748b' }}>
              أضف رقماً واحداً أو عدة أرقام وحدد لكل رقم هل يملك صلاحية القبول والرفض عبر الواتساب أم المتابعة فقط. (محصنة ضد الارتداد برقم إصدار تصاعدي v{config.configRevision || 1})
            </p>
          </div>
          {(ownerWhatsAppFallback || state?.orgSettings?.ownerPhone) && (
            <button
              type="button"
              onClick={handleImportOwnerFallback}
              style={{
                display: 'inline-flex', alignItems: 'center', gap: '6px',
                padding: '7px 12px', borderRadius: '9px', border: '1px solid #fcd34d',
                background: '#fefce8', color: '#92400e', fontSize: '12px', fontWeight: 800, cursor: 'pointer'
              }}
            >
              <Crown style={{ width: '14px', height: '14px' }} />
              <span>استيراد رقم المالك المسجل</span>
            </button>
          )}
        </div>

        {/* فورم إضافة رقم جديد */}
        <div style={{
          display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: '10px',
          background: '#f8fafc', padding: '12px', borderRadius: '12px', border: '1px solid #e2e8f0', marginBottom: '14px', alignItems: 'center'
        }}>
          <input
            type="text"
            value={newPhone}
            onChange={(e) => setNewPhone(e.target.value)}
            placeholder="رقم الواتساب (مثال: 01012345678)"
            style={{ padding: '9px 12px', borderRadius: '9px', border: '1.5px solid #cbd5e1', fontSize: '13.5px', fontFamily: 'monospace', fontWeight: 700, background: '#fff' }}
          />
          <input
            type="text"
            value={newLabel}
            onChange={(e) => setNewLabel(e.target.value)}
            placeholder="الاسم / الصفة (مثال: د. سيف - المالك)"
            style={{ padding: '9px 12px', borderRadius: '9px', border: '1.5px solid #cbd5e1', fontSize: '13px', background: '#fff' }}
          />
          <select
            value={newRole}
            onChange={(e) => setNewRole(e.target.value)}
            style={{ padding: '9px 10px', borderRadius: '9px', border: '1.5px solid #cbd5e1', fontSize: '13px', background: '#fff', fontWeight: 700 }}
          >
            <option value="owner">👑 المالك</option>
            <option value="gm">👔 المدير العام</option>
            <option value="hr">📋 مدير الموارد البشرية</option>
            <option value="viewer">👁️ متابعة فقط</option>
          </select>
          <label style={{ display: 'flex', alignItems: 'center', gap: '7px', fontSize: '12.5px', fontWeight: 700, cursor: 'pointer', margin: 0 }}>
            <input
              type="checkbox"
              checked={newCanDecide}
              onChange={(e) => setNewCanDecide(e.target.checked)}
              style={{ width: '17px', height: '17px', accentColor: '#059669' }}
            />
            <span>صلاحية قبول/رفض من الواتساب</span>
          </label>
          <button
            type="button"
            onClick={handleAddRecipient}
            disabled={isSaving}
            style={{
              display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '6px',
              padding: '9px 14px', borderRadius: '9px', border: 'none',
              background: '#059669', color: '#fff', fontSize: '13px', fontWeight: 800, cursor: 'pointer'
            }}
          >
            <Plus style={{ width: '16px', height: '16px' }} />
            <span>إضافة وحفظ فوري</span>
          </button>
        </div>

        {/* قائمة الأرقام المضافة */}
        {(config.recipients || []).length === 0 ? (
          <div style={{ padding: '16px', borderRadius: '12px', border: '1.5px dashed #cbd5e1', textAlign: 'center', color: '#64748b', fontSize: '13px' }}>
            لم يتم إضافة أرقام لاستلام الطلبات بعد. أضف رقم المالك أو استورده من الزر أعلاه.
          </div>
        ) : (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(310px, 1fr))', gap: '10px' }}>
            {(config.recipients || []).map((rcp) => (
              <div key={rcp.phone} style={{
                border: rcp.enabled !== false ? '1.5px solid #a7f3d0' : '1.5px solid #e2e8f0',
                background: rcp.enabled !== false ? '#f0fdf4' : '#f8fafc',
                borderRadius: '12px', padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: '8px'
              }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                  <div>
                    <div style={{ fontSize: '13.5px', fontWeight: 800, color: '#0f172a' }}>{rcp.label}</div>
                    <div style={{ fontSize: '12.5px', fontFamily: 'monospace', color: '#047857', fontWeight: 800, direction: 'ltr', textAlign: 'right' }}>+{rcp.phone}</div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <button
                      type="button"
                      onClick={() => handleUpdateRecipient(rcp.phone, { enabled: rcp.enabled === false })}
                      style={{
                        padding: '4px 9px', borderRadius: '7px', border: '1px solid #cbd5e1',
                        background: rcp.enabled !== false ? '#dcfce7' : '#e2e8f0',
                        color: rcp.enabled !== false ? '#166534' : '#475569', fontSize: '11.5px', fontWeight: 800, cursor: 'pointer'
                      }}
                    >
                      {rcp.enabled !== false ? '🟢 مفعّل' : '⏸️ موقوف'}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleRemoveRecipient(rcp.phone)}
                      title="حذف الرقم نهائياً"
                      style={{
                        padding: '5px 8px', borderRadius: '7px', border: '1px solid #fecaca',
                        background: '#fef2f2', color: '#dc2626', cursor: 'pointer', display: 'inline-flex', alignItems: 'center'
                      }}
                    >
                      <Trash2 style={{ width: '14px', height: '14px' }} />
                    </button>
                  </div>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px', paddingTop: '6px', borderTop: '1px dashed #cbd5e1' }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', fontWeight: 700, cursor: 'pointer', margin: 0 }}>
                    <input
                      type="checkbox"
                      checked={rcp.canDecide !== false}
                      onChange={(e) => handleUpdateRecipient(rcp.phone, { canDecide: e.target.checked })}
                      style={{ width: '15px', height: '15px', accentColor: '#059669' }}
                    />
                    <span>{rcp.canDecide !== false ? '⚡ يملك صلاحية القبول والرفض' : '👁️ استلام للمتابعة فقط'}</span>
                  </label>

                  <select
                    value={(rcp.allowedCategories || ['all']).includes('all') ? 'all' : (rcp.allowedCategories?.[0] || 'all')}
                    onChange={(e) => handleUpdateRecipient(rcp.phone, { allowedCategories: [e.target.value] })}
                    style={{ fontSize: '11.5px', padding: '4px 8px', borderRadius: '7px', border: '1px solid #cbd5e1', background: '#fff', fontWeight: 700 }}
                  >
                    <option value="all">📋 كل الطلبات المفعلة</option>
                    {REQUEST_TYPE_GROUPS.map((g) => (
                      <option key={g.id} value={g.id}>{g.icon} {g.title} فقط</option>
                    ))}
                  </select>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* ── 3. مصفوفة اختيار أنواع الطلبات ─────────────────────────────────── */}
      <div style={cardStyle}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px', marginBottom: '14px' }}>
          <div>
            <h4 style={{ margin: 0, fontSize: '15.5px', fontWeight: 900, color: '#0f172a', display: 'flex', alignItems: 'center', gap: '8px' }}>
              <Sliders style={{ width: '18px', height: '18px', color: '#0284c7' }} />
              <span>تحديد أنواع الطلبات المرسلة عبر الواتساب ({enabledTypesCount} من {ALL_REQUEST_TYPE_KEYS.length})</span>
            </h4>
            <p style={{ margin: '3px 0 0', fontSize: '12px', color: '#64748b' }}>
              اختر أنواع الطلبات التي ترغب في استلامها على الواتساب؛ الأنواع غير المحددة لن تُرسل للواتساب وتبقى في صفحة الإدارة العليا كالمعتاد.
            </p>
          </div>

          <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
            <button type="button" onClick={() => handleApplyPreset('all')} style={{ padding: '6px 10px', borderRadius: '8px', border: '1px solid #86efac', background: '#ecfdf5', color: '#065f46', fontSize: '11.5px', fontWeight: 800, cursor: 'pointer' }}>✅ تحديد الكل</button>
            <button type="button" onClick={() => handleApplyPreset('financial_critical')} style={{ padding: '6px 10px', borderRadius: '8px', border: '1px solid #fde68a', background: '#fffbeb', color: '#92400e', fontSize: '11.5px', fontWeight: 800, cursor: 'pointer' }}>💳 المالية والحرجة فقط</button>
            <button type="button" onClick={() => handleApplyPreset('leaves_perms')} style={{ padding: '6px 10px', borderRadius: '8px', border: '1px solid #bae6fd', background: '#f0f9ff', color: '#0369a1', fontSize: '11.5px', fontWeight: 800, cursor: 'pointer' }}>🏖️ الإجازات والأذونات</button>
            <button type="button" onClick={() => handleApplyPreset('none')} style={{ padding: '6px 10px', borderRadius: '8px', border: '1px solid #cbd5e1', background: '#f8fafc', color: '#475569', fontSize: '11.5px', fontWeight: 800, cursor: 'pointer' }}>⬜ إلغاء الكل</button>
          </div>
        </div>

        <div style={{ position: 'relative', marginBottom: '12px' }}>
          <Search style={{ width: '15px', height: '15px', position: 'absolute', right: '12px', top: '50%', transform: 'translateY(-50%)', color: '#94a3b8' }} />
          <input
            type="text"
            value={typeSearch}
            onChange={(e) => setTypeSearch(e.target.value)}
            placeholder="ابحث عن نوع طلب (مثال: سلفة، إجازة، بريك، تظلم، بصمة...)"
            style={{ width: '100%', boxSizing: 'border-box', padding: '9px 36px 9px 12px', borderRadius: '10px', border: '1.5px solid #e2e8f0', fontSize: '13px', background: '#f8fafc' }}
          />
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(290px, 1fr))', gap: '12px' }}>
          {filteredGroups.map((grp) => {
            const activeInGrp = grp.types.filter((t) => config.enabledTypes?.[t.key] !== false).length;
            const isExpanded = typeSearch.trim() ? true : Boolean(expandedGroups[grp.id]);
            return (
              <div key={grp.id} style={{ border: '1px solid #e2e8f0', borderRadius: '12px', background: '#f8fafc', overflow: 'hidden' }}>
                <div
                  onClick={() => setExpandedGroups((prev) => ({ ...prev, [grp.id]: !prev[grp.id] }))}
                  style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '10px 12px', cursor: 'pointer', background: '#fff', borderBottom: isExpanded ? '1px solid #e2e8f0' : 'none' }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <span style={{ fontSize: '17px' }}>{grp.icon}</span>
                    <div>
                      <div style={{ fontSize: '13px', fontWeight: 800, color: '#0f172a' }}>{grp.title}</div>
                      <div style={{ fontSize: '11px', color: '#64748b' }}>{activeInGrp} / {grp.types.length} مفعّل</div>
                    </div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }} onClick={(e) => e.stopPropagation()}>
                    <button
                      type="button"
                      onClick={() => handleToggleGroup(grp, activeInGrp < grp.types.length)}
                      style={{ padding: '3px 8px', borderRadius: '6px', border: '1px solid #cbd5e1', background: '#f8fafc', fontSize: '11px', fontWeight: 700, cursor: 'pointer' }}
                    >
                      {activeInGrp < grp.types.length ? 'تفعيل الكل' : 'إيقاف الكل'}
                    </button>
                    {isExpanded ? <ChevronUp style={{ width: '16px', height: '16px', color: '#64748b' }} /> : <ChevronDown style={{ width: '16px', height: '16px', color: '#64748b' }} />}
                  </div>
                </div>

                {isExpanded && (
                  <div style={{ padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: '6px' }}>
                    {grp.types.map((t) => {
                      const checked = config.enabledTypes?.[t.key] !== false;
                      return (
                        <label key={t.key} style={{
                          display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                          padding: '6px 8px', borderRadius: '8px', cursor: 'pointer', margin: 0,
                          background: checked ? '#ffffff' : 'transparent',
                          border: checked ? '1px solid #bbf7d0' : '1px solid transparent'
                        }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => handleToggleSingleType(t.key)}
                              style={{ width: '16px', height: '16px', accentColor: '#059669' }}
                            />
                            <span style={{ fontSize: '12.5px', fontWeight: checked ? 700 : 500, color: checked ? '#0f172a' : '#64748b' }}>
                              {t.icon} {t.label}
                            </span>
                          </div>
                          {config.templates?.byType?.[t.key] && (
                            <span style={{ fontSize: '10px', background: '#fef3c7', color: '#92400e', padding: '1px 6px', borderRadius: '10px', fontWeight: 800 }}>قالب مخصص</span>
                          )}
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* ── 4. استوديو تعديل القوالب والمعاينة الحية للواتساب ─────────────────── */}
      <div style={cardStyle}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px', marginBottom: '14px' }}>
          <div>
            <h4 style={{ margin: 0, fontSize: '15.5px', fontWeight: 900, color: '#0f172a', display: 'flex', alignItems: 'center', gap: '8px' }}>
              <FileEdit style={{ width: '18px', height: '18px', color: '#7c3aed' }} />
              <span>تخصيص نموذج الرسالة والمعاينة الحية (لكل طلب أو نموذج موحد)</span>
            </h4>
            <p style={{ margin: '3px 0 0', fontSize: '12px', color: '#64748b' }}>
              عدّل صياغة الرسالة الموحدة أو خصّص نموذجاً مستقلاً لأي نوع طلب محدد وشاهد النتيجة فوراً داخل فقاعة واتساب.
            </p>
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', gap: '18px', alignItems: 'start' }}>
          {/* عمود المحرر */}
          <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '14px', padding: '14px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', marginBottom: '10px', flexWrap: 'wrap' }}>
              <select
                value={editingTemplateTarget}
                onChange={(e) => setEditingTemplateTarget(e.target.value)}
                style={{ flex: 1, minWidth: '200px', padding: '8px 10px', borderRadius: '9px', border: '1.5px solid #cbd5e1', fontSize: '13px', fontWeight: 800, background: '#fff' }}
              >
                <option value="default">📌 النموذج الموحد الافتراضي (ينطبق على جميع الطلبات)</option>
                {REQUEST_TYPE_GROUPS.map((g) => (
                  <optgroup key={g.id} label={`${g.icon} ${g.title}`}>
                    {g.types.map((t) => (
                      <option key={t.key} value={t.key}>
                        {t.icon} تخصيص نموذج: {t.label} {config.templates?.byType?.[t.key] ? '✨' : ''}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>

              <button
                type="button"
                onClick={handleResetTemplate}
                style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', padding: '7px 10px', borderRadius: '8px', border: '1px solid #cbd5e1', background: '#fff', color: '#475569', fontSize: '12px', fontWeight: 700, cursor: 'pointer' }}
              >
                <RotateCcw style={{ width: '13px', height: '13px' }} />
                <span>استعادة الافتراضي</span>
              </button>
            </div>

            {/* أزرار المتغيرات */}
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '5px', marginBottom: '10px' }}>
              {TEMPLATE_VARIABLES.map((v) => (
                <button
                  key={v.token}
                  type="button"
                  title={v.label}
                  onClick={() => handleInsertVariable(v.token)}
                  style={{
                    fontSize: '11px', fontWeight: 700, padding: '3px 8px', borderRadius: '6px',
                    border: '1px solid #ddd6fe', background: '#f5f3ff', color: '#5b21b6', cursor: 'pointer'
                  }}
                >
                  + {v.token}
                </button>
              ))}
            </div>

            <textarea
              ref={textareaRef}
              rows={13}
              value={currentEditingText}
              onChange={(e) => handleTemplateTextChange(e.target.value)}
              style={{
                width: '100%', boxSizing: 'border-box', padding: '12px', borderRadius: '10px',
                border: '1.5px solid #cbd5e1', fontSize: '12.5px', lineHeight: 1.6,
                fontFamily: 'system-ui, -apple-system, sans-serif', background: '#ffffff', resize: 'vertical'
              }}
            />

            <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '10px' }}>
              <button
                type="button"
                disabled={isSaving}
                onClick={() => persistConfig({ templates: config.templates }, '💾 تم حفظ نموذج الرسالة وتفعيله بنجاح!')}
                style={{
                  display: 'inline-flex', alignItems: 'center', gap: '6px',
                  padding: '9px 18px', borderRadius: '10px', border: 'none',
                  background: '#059669', color: '#fff', fontSize: '13px', fontWeight: 800, cursor: 'pointer'
                }}
              >
                <CheckCircle2 style={{ width: '15px', height: '15px' }} />
                <span>حفظ تعديلات النموذج</span>
              </button>
            </div>
          </div>

          {/* عمود المعاينة الحية والاختبار */}
          <div style={{ background: '#e5ddd5', borderRadius: '14px', border: '1px solid #cbd5e1', overflow: 'hidden' }}>
            <div style={{ background: '#075e54', color: '#fff', padding: '10px 14px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <Eye style={{ width: '16px', height: '16px' }} />
                <span style={{ fontSize: '13px', fontWeight: 800 }}>معاينة رسالة الواتساب الحية</span>
              </div>

              {editingTemplateTarget === 'default' && (
                <select
                  value={previewTypeKey}
                  onChange={(e) => setPreviewTypeKey(e.target.value)}
                  style={{ fontSize: '11.5px', padding: '4px 8px', borderRadius: '7px', border: 'none', background: '#128c7e', color: '#fff', fontWeight: 700 }}
                >
                  {ALL_REQUEST_TYPE_KEYS.map((k) => (
                    <option key={k} value={k}>معاينة: {REQUEST_TYPE_META_MAP[k]?.label || k}</option>
                  ))}
                </select>
              )}
            </div>

            <div style={{ padding: '14px' }}>
              <div style={{
                background: '#dcf8c6', borderRadius: '12px', padding: '12px 14px',
                fontSize: '12.5px', lineHeight: 1.6, boxShadow: '0 2px 6px rgba(0,0,0,0.08)',
                border: '1px solid rgba(5, 150, 105, 0.15)'
              }}>
                {renderWhatsAppRichText(livePreviewMessage)}
                <div style={{ textAlign: 'left', fontSize: '10.5px', color: '#64748b', marginTop: '6px' }}>
                  {new Date().toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' })} ✓✓
                </div>
              </div>

              {/* اختبار الإرسال الحي */}
              <div style={{ marginTop: '12px', display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center', background: 'rgba(255,255,255,0.9)', padding: '10px', borderRadius: '10px' }}>
                <select
                  value={testTargetPhone}
                  onChange={(e) => setTestTargetPhone(e.target.value)}
                  style={{ flex: 1, minWidth: '170px', padding: '7px 9px', borderRadius: '8px', border: '1px solid #cbd5e1', fontSize: '12px', fontWeight: 700 }}
                >
                  <option value="">-- اختر رقم الاختبار (الافتراضي: أول رقم) --</option>
                  {(config.recipients || []).map((r) => (
                    <option key={r.phone} value={r.phone}>{r.label} (+{r.phone})</option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={isTesting}
                  onClick={handleSendTest}
                  style={{
                    display: 'inline-flex', alignItems: 'center', gap: '6px',
                    padding: '8px 14px', borderRadius: '8px', border: 'none',
                    background: '#0284c7', color: '#fff', fontSize: '12px', fontWeight: 800, cursor: isTesting ? 'not-allowed' : 'pointer'
                  }}
                >
                  <Send style={{ width: '13px', height: '13px' }} />
                  <span>{isTesting ? 'جاري الإرسال...' : '🧪 إرسال تجريبي الآن'}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* ── 5. التحكم العكسي، الأمان، الساعات الهادئة، وسجل القرارات ─────────── */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(330px, 1fr))', gap: '18px', marginBottom: '18px' }}>
        {/* بطاقة التحكم العكسي والأمان */}
        <div style={{ ...cardStyle, marginBottom: 0 }}>
          <h4 style={{ margin: '0 0 12px', fontSize: '15px', fontWeight: 900, color: '#0f172a', display: 'flex', alignItems: 'center', gap: '8px' }}>
            <ShieldCheck style={{ width: '18px', height: '18px', color: '#059669' }} />
            <span>خيارات القبول والرفض المباشر من الواتساب</span>
          </h4>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '9px' }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12.5px', fontWeight: 700, cursor: 'pointer', margin: 0 }}>
              <input
                type="checkbox"
                checked={config.interactiveControl?.enableQuoteAndCodeReply !== false}
                onChange={(e) => persistConfig({ interactiveControl: { ...(config.interactiveControl || {}), enableQuoteAndCodeReply: e.target.checked } })}
                style={{ width: '16px', height: '16px', accentColor: '#059669' }}
              />
              <span>↩️ الرد بالاقتباس والكود (قبول / رفض / قبول 600 / !طلبات)</span>
            </label>

            <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12.5px', fontWeight: 700, cursor: 'pointer', margin: 0 }}>
              <input
                type="checkbox"
                checked={config.interactiveControl?.enableMagicActionLinks !== false}
                onChange={(e) => persistConfig({ interactiveControl: { ...(config.interactiveControl || {}), enableMagicActionLinks: e.target.checked } })}
                style={{ width: '16px', height: '16px', accentColor: '#059669' }}
              />
              <span>🔗 روابط القرار السريع بضغطة واحدة (محمية ضد بوت المعاينة)</span>
            </label>

            <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12.5px', fontWeight: 700, cursor: 'pointer', margin: 0 }}>
              <input
                type="checkbox"
                checked={config.interactiveControl?.notifyOtherRecipientsOnDecision !== false}
                onChange={(e) => persistConfig({ interactiveControl: { ...(config.interactiveControl || {}), notifyOtherRecipientsOnDecision: e.target.checked } })}
                style={{ width: '16px', height: '16px', accentColor: '#059669' }}
              />
              <span>🔄 إشعار بقية أرقام الإدارة عند حسم الطلب لمنع التضارب</span>
            </label>

            <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12.5px', fontWeight: 700, cursor: 'pointer', margin: 0 }}>
              <input
                type="checkbox"
                checked={Boolean(config.interactiveControl?.enablePollWidget)}
                onChange={(e) => persistConfig({ interactiveControl: { ...(config.interactiveControl || {}), enablePollWidget: e.target.checked } })}
                style={{ width: '16px', height: '16px', accentColor: '#059669' }}
              />
              <span>📊 إرفاق تصويت واتساب تفاعلي أسفل الرسالة (اختياري)</span>
            </label>

            <div style={{ marginTop: '6px', padding: '10px', borderRadius: '10px', background: '#f8fafc', border: '1px solid #e2e8f0' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12.5px', fontWeight: 800, cursor: 'pointer', margin: '0 0 8px' }}>
                <input
                  type="checkbox"
                  checked={Boolean(config.interactiveControl?.requirePinOnMagicLink)}
                  onChange={(e) => persistConfig({ interactiveControl: { ...(config.interactiveControl || {}), requirePinOnMagicLink: e.target.checked } })}
                  style={{ width: '16px', height: '16px', accentColor: '#059669' }}
                />
                <Lock style={{ width: '14px', height: '14px', color: '#d97706' }} />
                <span>طلب رمز PIN أمان عند استخدام رابط القرار السريع</span>
              </label>

              <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                <input
                  type="password"
                  maxLength={6}
                  value={config.interactiveControl?.magicLinkPin || ''}
                  onChange={(e) => setConfig((prev) => ({
                    ...prev,
                    interactiveControl: { ...(prev.interactiveControl || {}), magicLinkPin: e.target.value.replace(/\D/g, '') }
                  }))}
                  placeholder="رمز PIN (مثال: 1234)"
                  style={{ width: '140px', padding: '6px 10px', borderRadius: '8px', border: '1px solid #cbd5e1', fontSize: '12.5px', fontFamily: 'monospace' }}
                />
                <input
                  type="number"
                  value={config.interactiveControl?.pinHighRiskThreshold ?? 2000}
                  onChange={(e) => setConfig((prev) => ({
                    ...prev,
                    interactiveControl: { ...(prev.interactiveControl || {}), pinHighRiskThreshold: Number(e.target.value) || 0 }
                  }))}
                  placeholder="أو للمبالغ فوق"
                  style={{ width: '110px', padding: '6px 10px', borderRadius: '8px', border: '1px solid #cbd5e1', fontSize: '12.5px' }}
                />
                <button
                  type="button"
                  onClick={() => persistConfig({ interactiveControl: config.interactiveControl }, '🔐 تم حفظ إعدادات الحماية.')}
                  style={{ padding: '6px 12px', borderRadius: '8px', border: 'none', background: '#0f172a', color: '#fff', fontSize: '12px', fontWeight: 700, cursor: 'pointer' }}
                >
                  حفظ الأمان
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* بطاقة الساعات الهادئة */}
        <div style={{ ...cardStyle, marginBottom: 0 }}>
          <h4 style={{ margin: '0 0 12px', fontSize: '15px', fontWeight: 900, color: '#0f172a', display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Moon style={{ width: '18px', height: '18px', color: '#6366f1' }} />
            <span>الساعات الهادئة والتجميع الصباحي (Quiet Hours)</span>
          </h4>
          <p style={{ margin: '0 0 12px', fontSize: '12px', color: '#64748b' }}>
            تأجيل الطلبات العادية أثناء ساعات النوم وإرسالها تلقائياً عند انتهاء الفترة، مع السماح للطلبات الحرجة (الطوارئ والاستقالات وبصمة الصورة) بالوصول فوراً.
          </p>

          <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px', fontWeight: 800, cursor: 'pointer', marginBottom: '12px' }}>
            <input
              type="checkbox"
              checked={Boolean(config.quietHours?.enabled)}
              onChange={(e) => persistConfig({ quietHours: { ...(config.quietHours || {}), enabled: e.target.checked } })}
              style={{ width: '17px', height: '17px', accentColor: '#6366f1' }}
            />
            <span>🌙 تفعيل وضع الساعات الهادئة</span>
          </label>

          <div style={{ display: 'flex', gap: '12px', alignItems: 'center', flexWrap: 'wrap', marginBottom: '10px' }}>
            <div>
              <div style={{ fontSize: '11.5px', fontWeight: 700, color: '#475569', marginBottom: '4px' }}>من الساعة:</div>
              <input
                type="time"
                value={config.quietHours?.start || '01:00'}
                onChange={(e) => persistConfig({ quietHours: { ...(config.quietHours || {}), start: e.target.value } })}
                style={{ padding: '7px 10px', borderRadius: '8px', border: '1.5px solid #cbd5e1', fontWeight: 700 }}
              />
            </div>
            <div>
              <div style={{ fontSize: '11.5px', fontWeight: 700, color: '#475569', marginBottom: '4px' }}>إلى الساعة:</div>
              <input
                type="time"
                value={config.quietHours?.end || '08:00'}
                onChange={(e) => persistConfig({ quietHours: { ...(config.quietHours || {}), end: e.target.value } })}
                style={{ padding: '7px 10px', borderRadius: '8px', border: '1.5px solid #cbd5e1', fontWeight: 700 }}
              />
            </div>
          </div>

          <div style={{ fontSize: '11.5px', color: '#4338ca', background: '#eef2ff', padding: '8px 10px', borderRadius: '8px', fontWeight: 700 }}>
            🚨 الطلبات المعفاة من الصمت: تغطية الطوارئ · الاستقالات · اعتماد البصمة بالصورة · المخالفات التأديبية
          </div>
        </div>
      </div>

      {/* ── 6. سجل الإرسال وقرارات الواتساب الأخير ────────────────────────── */}
      <div style={cardStyle}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
          <h4 style={{ margin: 0, fontSize: '15px', fontWeight: 900, color: '#0f172a', display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Clock style={{ width: '17px', height: '17px', color: '#0284c7' }} />
            <span>سجل إرسال وقرارات الطلبات عبر الواتساب (آخر 15 عملية)</span>
          </h4>
          <button
            type="button"
            onClick={fetchLogs}
            style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', padding: '6px 11px', borderRadius: '8px', border: '1px solid #cbd5e1', background: '#f8fafc', fontSize: '12px', fontWeight: 700, cursor: 'pointer' }}
          >
            <RefreshCw style={{ width: '13px', height: '13px' }} className={isLoadingLogs ? 'animate-spin' : ''} />
            <span>تحديث السجل</span>
          </button>
        </div>

        {logs.length === 0 ? (
          <div style={{ padding: '14px', textAlign: 'center', fontSize: '12.5px', color: '#64748b' }}>
            لا توجد سجلات إرسال بعد. ستظهر هنا كل رسالة طلب أُرسلت للمالك أو تم البت فيها عبر الواتساب.
          </div>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12.5px' }}>
              <thead>
                <tr style={{ background: '#f8fafc', borderBottom: '1.5px solid #e2e8f0', textAlign: 'right' }}>
                  <th style={{ padding: '8px 10px' }}>الكود</th>
                  <th style={{ padding: '8px 10px' }}>نوع الطلب</th>
                  <th style={{ padding: '8px 10px' }}>المستلم</th>
                  <th style={{ padding: '8px 10px' }}>الحالة</th>
                  <th style={{ padding: '8px 10px' }}>طريقة البت</th>
                  <th style={{ padding: '8px 10px' }}>الوقت</th>
                </tr>
              </thead>
              <tbody>
                {logs.map((row) => (
                  <tr key={row.id} style={{ borderBottom: '1px solid #f1f5f9' }}>
                    <td style={{ padding: '8px 10px', fontFamily: 'monospace', fontWeight: 800 }}>
                      {row.short_code ? `#${row.short_code}` : '—'}
                    </td>
                    <td style={{ padding: '8px 10px', fontWeight: 700 }}>
                      {REQUEST_TYPE_META_MAP[row.request_type]?.label || row.request_type}
                    </td>
                    <td style={{ padding: '8px 10px', fontFamily: 'monospace', direction: 'ltr', textAlign: 'right' }}>
                      +{row.recipient_phone}
                    </td>
                    <td style={{ padding: '8px 10px' }}>
                      {row.dispatch_status === 'DECIDED' ? (
                        <span style={{
                          padding: '2px 8px', borderRadius: '10px', fontSize: '11px', fontWeight: 800,
                          background: row.decided_action === 'approved' ? '#dcfce7' : '#fee2e2',
                          color: row.decided_action === 'approved' ? '#166534' : '#991b1b'
                        }}>
                          {row.decided_action === 'approved' ? '✅ معتمد من واتساب' : '❌ مرفوض من واتساب'}
                        </span>
                      ) : row.dispatch_status === 'SENT' ? (
                        <span style={{ padding: '2px 8px', borderRadius: '10px', fontSize: '11px', fontWeight: 800, background: '#e0f2fe', color: '#0369a1' }}>📤 تم الإرسال</span>
                      ) : row.dispatch_status === 'QUEUED_QUIET' ? (
                        <span style={{ padding: '2px 8px', borderRadius: '10px', fontSize: '11px', fontWeight: 800, background: '#eef2ff', color: '#4338ca' }}>🌙 مؤجل للساعات الهادئة</span>
                      ) : (
                        <span style={{ padding: '2px 8px', borderRadius: '10px', fontSize: '11px', fontWeight: 800, background: '#fee2e2', color: '#991b1b' }}>⚠️ تعذر</span>
                      )}
                    </td>
                    <td style={{ padding: '8px 10px', fontSize: '11.5px', color: '#475569' }}>
                      {row.decided_via || '—'}
                    </td>
                    <td style={{ padding: '8px 10px', fontSize: '11.5px', color: '#64748b' }}>
                      {row.created_at ? new Date(row.created_at).toLocaleString('ar-EG', { dateStyle: 'short', timeStyle: 'short' }) : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* ── 7. مراقب صحة القنوات وكاشف الطلبات المفقودة + فاحص التوجيه ────────── */}
      <div style={cardStyle}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px', marginBottom: '12px' }}>
          <div>
            <h4 style={{ margin: 0, fontSize: '15px', fontWeight: 900, color: '#0f172a', display: 'flex', alignItems: 'center', gap: '8px' }}>
              <ShieldCheck style={{ width: '17px', height: '17px', color: '#059669' }} />
              <span>مراقب صحة قنوات الطلبات ومزامنة المتأخرات (Channel Health &amp; Watchdog)</span>
            </h4>
            <p style={{ margin: '3px 0 0', fontSize: '12px', color: '#64748b' }}>
              فحص فوري لمطابقة الطلبات بين قاعدة البيانات، الإدارة العليا، والواتساب مع إمكانية إعادة إرسال الطلبات المعلقة غير المرسلة بضغطة واحدة.
            </p>
          </div>
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
            <button
              type="button"
              disabled={isCheckingHealth}
              onClick={async () => {
                setIsCheckingHealth(true);
                try {
                  const res = await fetch('/api/whatsapp/requests/health', {
                    headers: {
                      'Authorization': `Bearer ${localStorage.getItem('app_auth_token') || ''}`,
                      'X-App-Role': localStorage.getItem('app_auth_role') || 'owner'
                    }
                  });
                  const data = await res.json();
                  if (data.success) setHealthData(data.health);
                  else showToast?.(`⚠️ ${data.error || 'تعذر الفحص'}`);
                } catch (e) {
                  showToast?.('❌ تعذر الاتصال بالخادم للفحص: ' + e.message);
                } finally {
                  setIsCheckingHealth(false);
                }
              }}
              style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', padding: '7px 12px', borderRadius: '9px', border: '1px solid #cbd5e1', background: '#f8fafc', fontSize: '12px', fontWeight: 800, cursor: 'pointer' }}
            >
              <RefreshCw style={{ width: '13px', height: '13px' }} className={isCheckingHealth ? 'animate-spin' : ''} />
              <span>فحص الصحة والمطابقة الآن</span>
            </button>
            <button
              type="button"
              disabled={isRunningBackfill}
              onClick={async () => {
                setIsRunningBackfill(true);
                try {
                  const res = await fetch('/api/whatsapp/requests/backfill-pending', {
                    method: 'POST',
                    headers: {
                      'Content-Type': 'application/json',
                      'Authorization': `Bearer ${localStorage.getItem('app_auth_token') || ''}`,
                      'X-App-Role': localStorage.getItem('app_auth_role') || 'owner'
                    },
                    body: JSON.stringify({ forceBypassBranch: false, limit: 40 })
                  });
                  const data = await res.json();
                  if (data.success) {
                    showToast?.(`✅ تمت المزامنة: دمج ${data.reconciledFromDb} طلب + إرسال ${data.dispatchedCount} إشعار واتساب جديد`);
                    fetchLogs();
                  } else {
                    showToast?.(`⚠️ ${data.error || 'تعذر التشغيل'}`);
                  }
                } catch (e) {
                  showToast?.('❌ خطأ أثناء المزامنة: ' + e.message);
                } finally {
                  setIsRunningBackfill(false);
                }
              }}
              style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', padding: '7px 12px', borderRadius: '9px', border: 'none', background: '#059669', color: '#ffffff', fontSize: '12px', fontWeight: 800, cursor: 'pointer' }}
            >
              <Send style={{ width: '13px', height: '13px' }} />
              <span>{isRunningBackfill ? 'جاري المزامنة والإرسال...' : '🔄 مطابقة وإرسال الطلبات غير المرسلة'}</span>
            </button>
            <button
              type="button"
              disabled={isAuditingParity}
              onClick={async () => {
                setIsAuditingParity(true);
                try {
                  const res = await fetch('/api/whatsapp/requests/parity-audit', {
                    headers: {
                      'Authorization': `Bearer ${localStorage.getItem('app_auth_token') || ''}`,
                      'X-App-Role': localStorage.getItem('app_auth_role') || 'owner'
                    }
                  });
                  const data = await res.json();
                  if (data.success) setParityAuditData(data);
                  else showToast?.(`⚠️ ${data.error || 'تعذر تشخيص التطابق'}`);
                } catch (e) {
                  showToast?.('❌ تعذر الاتصال بالخادم لتشخيص التطابق: ' + e.message);
                } finally {
                  setIsAuditingParity(false);
                }
              }}
              style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', padding: '7px 12px', borderRadius: '9px', border: '1px solid #6366f1', background: '#eef2ff', color: '#4338ca', fontSize: '12px', fontWeight: 800, cursor: 'pointer' }}
            >
              <Search style={{ width: '13px', height: '13px' }} />
              <span>{isAuditingParity ? 'جاري تشخيص الفوارق...' : '🔍 تشخيص فوارق الواتساب والإدارة'}</span>
            </button>
            {parityAuditData?.summary?.discrepancyCount > 0 && (
              <button
                type="button"
                disabled={isCleaningParity}
                onClick={async () => {
                  setIsCleaningParity(true);
                  try {
                    const res = await fetch('/api/whatsapp/requests/parity-audit', {
                      method: 'POST',
                      headers: {
                        'Content-Type': 'application/json',
                        'Authorization': `Bearer ${localStorage.getItem('app_auth_token') || ''}`,
                        'X-App-Role': localStorage.getItem('app_auth_role') || 'owner'
                      },
                      body: JSON.stringify({ applyCleanup: true })
                    });
                    const data = await res.json();
                    if (data.success) {
                      showToast?.(`🧹 تم تنظيف وتسوية ${data.cleanup?.reconciledArrays || 0} سجل مكرر/معلق + ${data.cleanup?.syncedDbRows || 0} صف DB بأمان!`);
                      const recheck = await fetch('/api/whatsapp/requests/parity-audit', {
                        headers: {
                          'Authorization': `Bearer ${localStorage.getItem('app_auth_token') || ''}`,
                          'X-App-Role': localStorage.getItem('app_auth_role') || 'owner'
                        }
                      });
                      const recheckData = await recheck.json().catch(() => null);
                      if (recheckData?.success) setParityAuditData(recheckData);
                    } else {
                      showToast?.(`⚠️ ${data.error || 'تعذر التنظيف'}`);
                    }
                  } catch (e) {
                    showToast?.('❌ خطأ أثناء تنظيف الفوارق: ' + e.message);
                  } finally {
                    setIsCleaningParity(false);
                  }
                }}
                style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', padding: '7px 12px', borderRadius: '9px', border: 'none', background: '#d97706', color: '#ffffff', fontSize: '12px', fontWeight: 800, cursor: 'pointer' }}
              >
                <CheckCircle2 style={{ width: '13px', height: '13px' }} />
                <span>{isCleaningParity ? 'جاري التنظيف...' : `🧹 تنظيف الفوارق (${parityAuditData.summary.discrepancyCount})`}</span>
              </button>
            )}
          </div>
        </div>

        {parityAuditData?.summary && (
          <div style={{ marginBottom: '12px', padding: '12px', borderRadius: '11px', background: parityAuditData.summary.discrepancyCount > 0 ? '#fffbeb' : '#f0fdf4', border: `1px solid ${parityAuditData.summary.discrepancyCount > 0 ? '#fcd34d' : '#bbf7d0'}` }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px', marginBottom: '8px' }}>
              <span style={{ fontSize: '12.5px', fontWeight: 900, color: '#0f172a' }}>
                📊 نتيجة فحص التطابق: الإدارة الموحدة ({parityAuditData.summary.unifiedPendingCount}) · السجل الخام القديم ({parityAuditData.summary.legacyServerCount}) · الفارق ({parityAuditData.summary.discrepancyCount}) · معلقات DB اليتيمة ({parityAuditData.summary.orphanDbPendingCount})
              </span>
            </div>
            {Array.isArray(parityAuditData.diffItems) && parityAuditData.diffItems.length > 0 && (
              <div style={{ maxHeight: '210px', overflowY: 'auto', background: '#ffffff', borderRadius: '8px', border: '1px solid #e2e8f0' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '11.5px' }}>
                  <thead>
                    <tr style={{ background: '#f8fafc', borderBottom: '1px solid #e2e8f0', textAlign: 'right' }}>
                      <th style={{ padding: '6px 8px' }}>الموظف</th>
                      <th style={{ padding: '6px 8px' }}>النوع</th>
                      <th style={{ padding: '6px 8px' }}>التاريخ</th>
                      <th style={{ padding: '6px 8px' }}>سبب الاختلاف</th>
                    </tr>
                  </thead>
                  <tbody>
                    {parityAuditData.diffItems.slice(0, 40).map((d) => (
                      <tr key={`${d.sourceArray}_${d.id}`} style={{ borderBottom: '1px solid #f1f5f9' }}>
                        <td style={{ padding: '5px 8px', fontWeight: 700 }}>{d.employeeName}</td>
                        <td style={{ padding: '5px 8px' }}>{d.typeLabel}</td>
                        <td style={{ padding: '5px 8px', fontFamily: 'monospace' }}>{d.date || '—'}</td>
                        <td style={{ padding: '5px 8px', color: '#b45309', fontWeight: 700 }}>{d.reasonLabel}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {healthData && (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '8px', marginBottom: '12px' }}>
            <div style={{ padding: '10px', borderRadius: '10px', background: '#f8fafc', border: '1px solid #e2e8f0' }}>
              <div style={{ fontSize: '11px', color: '#64748b', fontWeight: 700 }}>المعلق بالإدارة العليا</div>
              <div style={{ fontSize: '18px', fontWeight: 900, color: '#0f172a' }}>{healthData.totalPendingInAdmin}</div>
            </div>
            <div style={{ padding: '10px', borderRadius: '10px', background: '#f0fdf4', border: '1px solid #bbf7d0' }}>
              <div style={{ fontSize: '11px', color: '#166534', fontWeight: 700 }}>مُرسل عبر الواتساب</div>
              <div style={{ fontSize: '18px', fontWeight: 900, color: '#15803d' }}>{healthData.dispatchedPendingCount}</div>
            </div>
            <div style={{ padding: '10px', borderRadius: '10px', background: '#fffbeb', border: '1px solid #fde68a' }}>
              <div style={{ fontSize: '11px', color: '#92400e', fontWeight: 700 }}>بانتظار مدير الفرع</div>
              <div style={{ fontSize: '18px', fontWeight: 900, color: '#b45309' }}>{healthData.awaitingBranchManagerCount}</div>
            </div>
            <div style={{ padding: '10px', borderRadius: '10px', background: healthData.readyToDispatchNowCount > 0 ? '#fef2f2' : '#f8fafc', border: '1px solid #e2e8f0' }}>
              <div style={{ fontSize: '11px', color: '#991b1b', fontWeight: 700 }}>جاهز ولم يُرسل بعد</div>
              <div style={{ fontSize: '18px', fontWeight: 900, color: healthData.readyToDispatchNowCount > 0 ? '#dc2626' : '#0f172a' }}>{healthData.readyToDispatchNowCount}</div>
            </div>
            <div style={{ padding: '10px', borderRadius: '10px', background: healthData.missingFromStateCount > 0 ? '#fef2f2' : '#f8fafc', border: '1px solid #e2e8f0' }}>
              <div style={{ fontSize: '11px', color: '#64748b', fontWeight: 700 }}>غائب من الجدول الموحد</div>
              <div style={{ fontSize: '18px', fontWeight: 900, color: healthData.missingFromStateCount > 0 ? '#dc2626' : '#059669' }}>{healthData.missingFromStateCount}</div>
            </div>
          </div>
        )}

        {/* مستكشف مسار توجيه الطلبات للموظفين الإداريين */}
        <div style={{ padding: '10px 12px', borderRadius: '10px', background: '#f8fafc', border: '1px solid #e2e8f0', display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' }}>
          <span style={{ fontSize: '12px', fontWeight: 800, color: '#334155' }}>🧭 فاحص مسار التوجيه:</span>
          <select
            value={explainEmpId}
            onChange={(e) => setExplainEmpId(e.target.value)}
            style={{ padding: '6px 9px', borderRadius: '8px', border: '1px solid #cbd5e1', fontSize: '12px', fontWeight: 700, maxWidth: '210px' }}
          >
            <option value="">اختر موظفاً للفحص...</option>
            {(state?.employees || []).map((emp) => (
              <option key={emp.id} value={emp.id}>
                {emp.code ? `[${emp.code}] ` : ''}{emp.name} ({emp.jobTitle || 'موظف'})
              </option>
            ))}
          </select>
          <select
            value={explainType}
            onChange={(e) => setExplainType(e.target.value)}
            style={{ padding: '6px 9px', borderRadius: '8px', border: '1px solid #cbd5e1', fontSize: '12px', fontWeight: 700 }}
          >
            <option value="overtime">ساعات إضافية</option>
            <option value="leave">إجازة</option>
            <option value="permission">إذن</option>
            <option value="loan">سلفة</option>
            <option value="biometric_verification">توثيق بصمة بالصورة</option>
          </select>
          <button
            type="button"
            onClick={async () => {
              if (!explainEmpId) return;
              const empObj = (state?.employees || []).find((e) => String(e.id) === String(explainEmpId));
              try {
                const res = await fetch('/api/whatsapp/requests/explain-routing', {
                  method: 'POST',
                  headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${localStorage.getItem('app_auth_token') || ''}`,
                    'X-App-Role': localStorage.getItem('app_auth_role') || 'owner'
                  },
                  body: JSON.stringify({ employeeId: explainEmpId, branchId: empObj?.branchId || '', requestType: explainType })
                });
                const data = await res.json();
                if (data.success) setRoutingExplanation(data.explanation);
              } catch {}
            }}
            style={{ padding: '6px 12px', borderRadius: '8px', border: 'none', background: '#0284c7', color: '#ffffff', fontSize: '12px', fontWeight: 800, cursor: 'pointer' }}
          >
            توضيح المسار
          </button>
          {routingExplanation && (
            <div style={{ width: '100%', fontSize: '12px', fontWeight: 700, color: routingExplanation.isDirectToAdmin ? '#065f46' : '#92400e', background: routingExplanation.isDirectToAdmin ? '#ecfdf5' : '#fffbeb', padding: '7px 10px', borderRadius: '8px' }}>
              {routingExplanation.isDirectToAdmin ? '👑 مباشر للإدارة العليا فورا (يرسل للواتساب مباشرة)' : '🏢 موافقة مزدوجة (مدير الفرع ثم الإدارة العليا)'} — {routingExplanation.reasons?.join(' · ')}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
