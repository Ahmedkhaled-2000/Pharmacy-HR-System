import React, { useEffect, useMemo, useState } from 'react';
import { apiFetchMobilePermissions, apiSaveMobilePermissions } from '../../utils/apiClient';
import { getEmpDisplayName, isEmployeeActive } from '../../utils/formatters';

export const MOBILE_PERMISSION_ITEMS = [
  { key: 'canViewSalary', label: 'كشف الراتب ومسير الأجور والـ PDF', desc: 'إتاحة شاشة الراتب، البدلات، السلف، ومعاينة كشف الراتب الرسمي PDF', icon: '💵', category: 'المالية والرواتب', defaultVal: true },
  { key: 'canViewAdjustments', label: 'سجل المكافآت والخصومات والتسويات', desc: 'عرض سجل الحوافز والمكافآت والخصومات الشهرية المعتمدة', icon: '📊', category: 'المالية والرواتب', defaultVal: true },
  { key: 'canApplyLoan', label: 'تقديم طلبات السلف والأدوية الآجلة', desc: 'إتاحة تقديم سلف نقدية شهرية/مقسطة أو طلب دواء بالآجل', icon: '💳', category: 'المالية والرواتب', defaultVal: true },
  { key: 'canExportExcel', label: 'مشاركة وتحميل تقارير الـ PDF / Excel', desc: 'السماح بحفظ ومشاركة الكشوف من تطبيق الهاتف', icon: '📥', category: 'المالية والرواتب', defaultVal: true },
  { key: 'canAccessKiosk', label: 'كشك البصمة والدوام الذكي بالوجه', desc: 'إظهار وتشغيل زر الدخول السريع لكشك البصمة الإلكترونية', icon: '📟', category: 'الحضور والبصمة', defaultVal: true },
  { key: 'canStartEnd', label: 'الحضور والانصراف المباشر بلمسة واحدة', desc: 'تفعيل أزرار الحضور والانصراف والبريك من الشاشة الرئيسية', icon: '🟢', category: 'الحضور والبصمة', defaultVal: true },
  { key: 'canLivePunch', label: 'التحقق بالبصمة الحية بالكاميرا', desc: 'تشغيل كاميرا الهاتف لمطابقة بصمة الوجه أثناء البصمة', icon: '📸', category: 'الحضور والبصمة', defaultVal: true },
  { key: 'canEnrollBiometric', label: 'تسجيل وتحديث بصمة الوجه الذاتية', desc: 'السماح برفع/تحديث بصمة الوجه من الهاتف لإدارة النظام', icon: '👤', category: 'الحضور والبصمة', defaultVal: true },
  { key: 'canViewShifts', label: 'سجل البصمات وساعات العمل اليومية', desc: 'عرض سجل الحضور والانصراف وساعات الإضافي والبريك', icon: '⏱️', category: 'الحضور والبصمة', defaultVal: true },
  { key: 'canViewRoster', label: 'الجدول الشهري لورديات الفرع', desc: 'استعراض جدول الورديات والأيام المتاحة والراحات الأسبوعية', icon: '📅', category: 'الحضور والبصمة', defaultVal: true },
  { key: 'canManualShift', label: 'إدخال وردية يدوية بدون بصمة', desc: 'السماح بتسجيل ساعات عمل أو طلب تصحيح بصمة يدوي', icon: '📝', category: 'الحضور والبصمة', defaultVal: false },
  { key: 'canApplyLeave', label: 'تقديم ومتابعة طلبات الإجازات', desc: 'إتاحة طلب إجازة سنوية/مرضية/عارضة/بدل راحة', icon: '🏖️', category: 'الطلبات والخدمات', defaultVal: true },
  { key: 'canApplyPermission', label: 'تقديم طلبات الأذونات والاستئذان', desc: 'إتاحة أذونات التأخير الصباحي والانصراف المبكر', icon: '⏰', category: 'الطلبات والخدمات', defaultVal: true },
  { key: 'canApplySwap', label: 'طلبات تبديل ونقل الشيفتات', desc: 'إتاحة مبادلة الورديات مع الزملاء داخل الفروع', icon: '🔄', category: 'الطلبات والخدمات', defaultVal: true },
  { key: 'canApplyResignation', label: 'تقديم ومتابعة طلبات الاستقالة', desc: 'إتاحة نموذج طلب الاستقالة ومتابعة إخلاء الطرف', icon: '🚪', category: 'الطلبات والخدمات', defaultVal: true },
  { key: 'canViewBylaws', label: 'اللائحة الداخلية وجدول الجزاءات', desc: 'الاطلاع على اللوائح، سياسات التأخير، وسجل الجزاءات', icon: '📜', category: 'الحوكمة والتقييم', defaultVal: true },
  { key: 'canViewEvaluations', label: 'تقييمات الأداء الشهرية', desc: 'استعراض تقارير التقييم الشهرية المعتمدة من المديرين', icon: '⭐', category: 'الحوكمة والتقييم', defaultVal: true },
  { key: 'canSubmitComplaint', label: 'إرسال الشكاوى والتظلمات للإدارة', desc: 'إتاحة التظلم على الجزاءات وإرسال الشكاوى الإدارية', icon: '🛡️', category: 'الحوكمة والتقييم', defaultVal: true },
  { key: 'canViewProfile', label: 'الملف الشخصي وبيانات التعاقد', desc: 'استعراض بيانات الحساب، التعاقد، والمستوى الوظيفي', icon: '🪪', category: 'الملف والفروع', defaultVal: true },
  { key: 'canViewBranchAddresses', label: 'دليل عناوين الفروع وخرائط GPS', desc: 'إتاحة دليل فروع الصيدليات وأرقام التواصل والمواقع (مهم للدليفري)', icon: '📍', category: 'الملف والفروع', defaultVal: true }
];

const LEGACY_TO_CANONICAL_PERM = {
  kiosk: 'canAccessKiosk',
  biometrics: 'canLivePunch',
  missedPunches: 'canManualShift',
  salary: 'canViewSalary',
  adjustments: 'canViewAdjustments',
  loans: 'canApplyLoan',
  shifts: 'canViewShifts',
  roster: 'canViewRoster',
  leaves: 'canApplyLeave',
  permissions: 'canApplyPermission',
  swaps: 'canApplySwap',
  resignations: 'canApplyResignation',
  bylaws: 'canViewBylaws',
  evaluations: 'canViewEvaluations',
  profile: 'canViewProfile',
  branches: 'canViewBranchAddresses',
  canViewAddresses: 'canViewBranchAddresses',
};

const normalizeScopeMap = (rawMap) => {
  if (!rawMap || typeof rawMap !== 'object') return {};
  const out = {};
  Object.entries(rawMap).forEach(([k, v]) => {
    if (v === undefined || v === null) return;
    const mapped = LEGACY_TO_CANONICAL_PERM[k] || k;
    out[mapped] = Boolean(v);
  });
  return out;
};

const normalizeScopeDict = (dict) => {
  if (!dict || typeof dict !== 'object') return {};
  const out = {};
  Object.entries(dict).forEach(([scopeId, m]) => {
    const clean = normalizeScopeMap(m);
    if (Object.keys(clean).length > 0) out[scopeId] = clean;
  });
  return out;
};

const DEFAULT_MOBILE_CONFIG = {
  global: MOBILE_PERMISSION_ITEMS.reduce((acc, item) => ({ ...acc, [item.key]: item.defaultVal }), {}),
  branches: {},
  employees: {},
  displayMode: 'hidden',
  updatedAt: null
};

export default function MobileAppPermissionsPanel({
  state,
  setState,
  saveState,
  showToast,
  executeWithOwnerGuard
}) {
  const [config, setConfig] = useState(() => ({
    ...DEFAULT_MOBILE_CONFIG,
    ...(state?.orgSettings?.mobileAppPermissions || {}),
    global: {
      ...DEFAULT_MOBILE_CONFIG.global,
      ...normalizeScopeMap(state?.orgSettings?.permissions || {}),
      ...normalizeScopeMap(state?.orgSettings?.mobileAppPermissions?.global || {})
    },
    branches: normalizeScopeDict(state?.orgSettings?.mobileAppPermissions?.branches || {}),
    employees: normalizeScopeDict(state?.orgSettings?.mobileAppPermissions?.employees || {}),
    displayMode: state?.orgSettings?.mobileAppPermissions?.displayMode === 'locked' ? 'locked' : 'hidden'
  }));
  const [scopeType, setScopeType] = useState('global'); // 'global' | 'branch' | 'employee'
  const [selectedBranchId, setSelectedBranchId] = useState('');
  const [selectedEmpId, setSelectedEmpId] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [isLoadingRemote, setIsLoadingRemote] = useState(false);

  const branches = useMemo(() => Array.isArray(state?.branches) ? state.branches : [], [state?.branches]);
  const employees = useMemo(
    () => (Array.isArray(state?.employees) ? state.employees : []).filter(isEmployeeActive),
    [state?.employees]
  );

  // تحميل آخر نسخة موثوقة مباشرة من الخادم (outstock_settings) لضمان عدم تأثرها بالكاش المحلي
  useEffect(() => {
    let cancelled = false;
    (async () => {
      setIsLoadingRemote(true);
      try {
        const res = await apiFetchMobilePermissions();
        if (!cancelled && res?.success && res?.permissions) {
          const srv = res.permissions;
          setConfig((prev) => ({
            global: { ...DEFAULT_MOBILE_CONFIG.global, ...normalizeScopeMap(srv.global || prev.global) },
            branches: srv.branches && typeof srv.branches === 'object' ? normalizeScopeDict(srv.branches) : prev.branches,
            employees: srv.employees && typeof srv.employees === 'object' ? normalizeScopeDict(srv.employees) : prev.employees,
            displayMode: srv.displayMode === 'locked' ? 'locked' : 'hidden',
            updatedAt: srv.updatedAt || prev.updatedAt
          }));
        }
      } catch (_) {
      } finally {
        if (!cancelled) setIsLoadingRemote(false);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const currentScopeTargetId = scopeType === 'branch' ? selectedBranchId : (scopeType === 'employee' ? selectedEmpId : 'global');
  const selectedEmpObj = useMemo(
    () => employees.find((e) => String(e.id) === String(selectedEmpId) || String(e.code) === String(selectedEmpId)),
    [employees, selectedEmpId]
  );

  // القيم الفعالة للعرض مع توضيح ما إذا كانت موروثة من النطاق الأعلى أو مخصصة
  const effectiveMap = useMemo(() => {
    const out = {};
    MOBILE_PERMISSION_ITEMS.forEach((item) => {
      const baseVal = config.global?.[item.key] !== undefined ? Boolean(config.global[item.key]) : item.defaultVal;
      if (scopeType === 'global') {
        out[item.key] = { value: baseVal, source: 'عام' };
      } else if (scopeType === 'branch') {
        const bMap = (selectedBranchId && config.branches?.[selectedBranchId]) || {};
        if (bMap[item.key] !== undefined) {
          out[item.key] = { value: Boolean(bMap[item.key]), source: 'مخصص للفرع' };
        } else {
          out[item.key] = { value: baseVal, source: 'موروث من العام' };
        }
      } else {
        const bId = selectedEmpObj?.branchId ? String(selectedEmpObj.branchId) : '';
        const bMap = (bId && config.branches?.[bId]) || {};
        const branchOrBase = bMap[item.key] !== undefined ? Boolean(bMap[item.key]) : baseVal;
        const empById = selectedEmpObj?.id ? config.employees?.[String(selectedEmpObj.id)] : null;
        const empByCode = selectedEmpObj?.code ? config.employees?.[String(selectedEmpObj.code)] : null;
        const empMap = { ...(empById || {}), ...(empByCode || {}) };
        if (empMap[item.key] !== undefined) {
          out[item.key] = { value: Boolean(empMap[item.key]), source: 'مخصص للموظف' };
        } else {
          out[item.key] = {
            value: branchOrBase,
            source: bMap[item.key] !== undefined ? 'موروث من الفرع' : 'موروث من العام'
          };
        }
      }
    });
    return out;
  }, [config, scopeType, selectedBranchId, selectedEmpObj]);

  const persistConfig = async (nextConfig, toastMessage = '📱 تم حفظ ومزامنة صلاحيات تطبيق الأندرويد مع الخادم') => {
    const stamped = {
      ...nextConfig,
      updatedAt: new Date().toISOString()
    };
    const runSave = async () => {
      setIsSaving(true);
      setConfig(stamped);
      try {
        const apiRes = await apiSaveMobilePermissions(stamped);
        const authoritativeCfg = apiRes?.permissions || stamped;

        // مزامنة الحالة العامة لضمان تطابق empPermissions / orgSettings.mobileAppPermissions مع اللوحة
        if (setState && state) {
          const nextOrg = {
            ...(state.orgSettings || {}),
            mobileAppPermissions: authoritativeCfg,
            updatedAt: Date.now()
          };
          if (scopeType === 'global') {
            nextOrg.permissions = { ...(nextOrg.permissions || {}), ...(authoritativeCfg.global || {}) };
          }
          const nextState = { ...state, orgSettings: nextOrg };
          setState(nextState);
          if (saveState) await saveState(nextState);
        }
        showToast?.(toastMessage);
      } catch (err) {
        showToast?.(`⚠️ تعذر حفظ الصلاحيات: ${err?.message || 'خطأ في الشبكة'}`);
      } finally {
        setIsSaving(false);
      }
    };

    if (state?.orgSettings?.ownerLocks?.lockEditSystemPermissions && executeWithOwnerGuard) {
      executeWithOwnerGuard({
        lockKey: 'lockEditSystemPermissions',
        actionTitle: 'تعديل صلاحيات تطبيق الأندرويد',
        actionDetails: 'تحديث مصفوفة صلاحيات الهاتف على السيرفر لجميع الأجهزة',
        onExecute: runSave
      });
    } else {
      await runSave();
    }
  };

  const handleToggleItem = (itemKey, nextBool) => {
    if (scopeType !== 'global' && !currentScopeTargetId) {
      showToast?.('⚠️ يرجى اختيار الفرع أو الموظف المستهدف أولاً');
      return;
    }

    const nextConfig = {
      ...config,
      global: { ...config.global },
      branches: { ...config.branches },
      employees: { ...config.employees }
    };

    if (scopeType === 'global') {
      nextConfig.global[itemKey] = nextBool;
      if (itemKey === 'canViewBranchAddresses') nextConfig.global.canViewAddresses = nextBool;
    } else if (scopeType === 'branch') {
      nextConfig.branches[selectedBranchId] = {
        ...(nextConfig.branches[selectedBranchId] || {}),
        [itemKey]: nextBool
      };
      if (itemKey === 'canViewBranchAddresses') {
        nextConfig.branches[selectedBranchId].canViewAddresses = nextBool;
      }
    } else {
      const targetKeys = [selectedEmpObj?.id, selectedEmpObj?.code].filter(Boolean).map(String);
      for (const k of targetKeys) {
        nextConfig.employees[k] = {
          ...(nextConfig.employees[k] || {}),
          [itemKey]: nextBool
        };
        if (itemKey === 'canViewBranchAddresses') {
          nextConfig.employees[k].canViewAddresses = nextBool;
        }
      }
    }

    persistConfig(
      nextConfig,
      nextBool ? '✅ تم تفعيل الصلاحية في تطبيق الأندرويد وبثها للأجهزة فوراً' : '🚫 تم حجب الصلاحية في تطبيق الأندرويد وتأمينها على الخادم فوراً'
    );
  };

  const handleResetScopeOverride = () => {
    if (scopeType === 'global') return;
    if (!currentScopeTargetId) return;
    const nextConfig = {
      ...config,
      branches: { ...config.branches },
      employees: { ...config.employees }
    };
    if (scopeType === 'branch') {
      delete nextConfig.branches[selectedBranchId];
    } else {
      if (selectedEmpObj?.id) delete nextConfig.employees[String(selectedEmpObj.id)];
      if (selectedEmpObj?.code) delete nextConfig.employees[String(selectedEmpObj.code)];
    }
    persistConfig(nextConfig, '🔄 تم إلغاء التخصيص واستعادة التوريث من النطاق العام');
  };

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return MOBILE_PERMISSION_ITEMS;
    return MOBILE_PERMISSION_ITEMS.filter(
      (i) =>
        i.label.toLowerCase().includes(q) ||
        i.desc.toLowerCase().includes(q) ||
        i.category.toLowerCase().includes(q) ||
        i.key.toLowerCase().includes(q)
    );
  }, [searchQuery]);

  return (
    <div
      className="card settings-card fade-in"
      style={{
        background: 'var(--surface, #ffffff)',
        border: '1px solid var(--border, #e2e8f0)',
        borderRadius: '16px',
        padding: '22px',
        marginBottom: '24px',
        boxShadow: '0 4px 16px rgba(15, 23, 42, 0.04)'
      }}
    >
      {/* Header */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '12px', borderBottom: '1px solid var(--border, #e2e8f0)', paddingBottom: '16px', marginBottom: '18px' }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            <h3 style={{ margin: 0, fontFamily: 'Cairo', fontSize: '18px', fontWeight: 800, color: '#0f172a' }}>
              📱 حوكمة وصلاحيات تطبيق الأندرويد (Android Mobile RBAC)
            </h3>
            <span style={{
              fontSize: '11px',
              background: isSaving || isLoadingRemote ? '#fef3c7' : '#dcfce7',
              color: isSaving || isLoadingRemote ? '#b45309' : '#166534',
              border: `1px solid ${isSaving || isLoadingRemote ? '#fcd34d' : '#86efac'}`,
              padding: '3px 10px',
              borderRadius: '99px',
              fontWeight: 800
            }}>
              {isLoadingRemote ? '⏳ جاري الجلب من الخادم...' : (isSaving ? '⏳ جاري الحفظ والبث...' : '🛡️ محفوظ بالخادم وملزم للأجهزة')}
            </span>
          </div>
          <p style={{ margin: '6px 0 0', fontSize: '13px', color: '#64748b' }}>
            تحكم مركزي مباشر في شاشات وميزات تطبيق الهاتف على مستوى المؤسسة أو الفرع أو الموظف مع حظر فوري من السيرفر يمنع تجاوزه عند إعادة تثبيت التطبيق.
          </p>
        </div>

        {/* Display Mode Toggle */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', background: '#f8fafc', padding: '6px 10px', borderRadius: '12px', border: '1px solid #e2e8f0' }}>
          <span style={{ fontSize: '12px', fontWeight: 800, color: '#334155' }}>نمط الحجب بالتطبيق:</span>
          {[
            { id: 'hidden', label: '🙈 إخفاء تام' },
            { id: 'locked', label: '🔒 قفل برسالة منع' }
          ].map((mode) => (
            <button
              key={mode.id}
              type="button"
              onClick={() => persistConfig({ ...config, displayMode: mode.id }, `✅ تم اعتماد نمط الحجب: ${mode.label}`)}
              style={{
                padding: '5px 10px',
                borderRadius: '8px',
                border: config.displayMode === mode.id ? '1.5px solid #0f766e' : '1px solid #cbd5e1',
                background: config.displayMode === mode.id ? '#0f766e' : '#ffffff',
                color: config.displayMode === mode.id ? '#ffffff' : '#334155',
                fontSize: '11.5px',
                fontWeight: 800,
                cursor: 'pointer'
              }}
            >
              {mode.label}
            </button>
          ))}
        </div>
      </div>

      {/* Scope Bar */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px', alignItems: 'center', background: '#f8fafc', padding: '14px', borderRadius: '12px', border: '1px solid #e2e8f0', marginBottom: '16px' }}>
        <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
          {[
            { id: 'global', label: '🌐 عام لجميع الموظفين' },
            { id: 'branch', label: '🏪 تخصيص فرع / صيدلية' },
            { id: 'employee', label: '👤 تخصيص موظف محدد' }
          ].map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => setScopeType(s.id)}
              style={{
                padding: '8px 14px',
                borderRadius: '10px',
                border: scopeType === s.id ? '1.5px solid #0f766e' : '1px solid #cbd5e1',
                background: scopeType === s.id ? '#0f766e' : '#ffffff',
                color: scopeType === s.id ? '#ffffff' : '#334155',
                fontWeight: 800,
                fontSize: '12.5px',
                cursor: 'pointer'
              }}
            >
              {s.label}
            </button>
          ))}
        </div>

        {scopeType === 'branch' && (
          <select
            value={selectedBranchId}
            onChange={(e) => setSelectedBranchId(e.target.value)}
            style={{ padding: '8px 12px', borderRadius: '10px', border: '1.5px solid #0f766e', background: '#ffffff', fontWeight: 700, fontSize: '13px', minWidth: '220px' }}
          >
            <option value="">-- اختر الفرع / الصيدلية --</option>
            {branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name} {config.branches?.[String(b.id)] ? '⭐ [مخصص]' : ''}
              </option>
            ))}
          </select>
        )}

        {scopeType === 'employee' && (
          <select
            value={selectedEmpId}
            onChange={(e) => setSelectedEmpId(e.target.value)}
            style={{ padding: '8px 12px', borderRadius: '10px', border: '1.5px solid #0f766e', background: '#ffffff', fontWeight: 700, fontSize: '13px', minWidth: '250px' }}
          >
            <option value="">-- اختر الموظف المستهدف --</option>
            {employees.map((e) => {
              const hasOverride = Boolean(config.employees?.[String(e.id)] || config.employees?.[String(e.code)]);
              return (
                <option key={e.id} value={e.id}>
                  {getEmpDisplayName(e)} ({e.code}) {hasOverride ? '⭐ [مخصص]' : ''}
                </option>
              );
            })}
          </select>
        )}

        {scopeType !== 'global' && currentScopeTargetId && (
          <button
            type="button"
            onClick={handleResetScopeOverride}
            style={{ padding: '7px 12px', borderRadius: '8px', border: '1px solid #cbd5e1', background: '#ffffff', color: '#475569', fontSize: '12px', fontWeight: 700, cursor: 'pointer' }}
          >
            🔄 إلغاء التخصيص واستعادة الموروث
          </button>
        )}
      </div>

      {/* Search */}
      <input
        type="text"
        value={searchQuery}
        onChange={(e) => setSearchQuery(e.target.value)}
        placeholder="🔍 ابحث في صلاحيات تطبيق الأندرويد..."
        style={{ width: '100%', padding: '9px 14px', borderRadius: '10px', border: '1px solid #cbd5e1', fontSize: '13px', marginBottom: '16px', boxSizing: 'border-box' }}
      />

      {/* Cards */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(310px, 1fr))', gap: '12px' }}>
        {filteredItems.map((item) => {
          const eff = effectiveMap[item.key] || { value: item.defaultVal, source: 'عام' };
          const isEnabled = eff.value !== false;

          return (
            <div
              key={item.key}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '12px',
                padding: '13px 15px',
                borderRadius: '12px',
                border: isEnabled ? '1.5px solid #86efac' : '1.5px solid #fecaca',
                background: isEnabled ? '#f0fdf4' : '#fef2f2'
              }}
            >
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '4px' }}>
                  <span style={{ fontSize: '17px' }}>{item.icon}</span>
                  <span style={{ fontWeight: 800, fontSize: '13px', color: isEnabled ? '#14532d' : '#991b1b' }}>
                    {item.label}
                  </span>
                </div>
                <p style={{ margin: '0 0 6px', fontSize: '11.5px', color: '#475569', lineHeight: 1.4 }}>{item.desc}</p>
                <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                  <span style={{ fontSize: '10.5px', padding: '2px 8px', borderRadius: '6px', background: '#ffffff', border: '1px solid #e2e8f0', fontWeight: 700, color: '#334155' }}>
                    {item.category}
                  </span>
                  <span style={{ fontSize: '10.5px', padding: '2px 8px', borderRadius: '6px', background: isEnabled ? '#16a34a' : '#dc2626', color: '#ffffff', fontWeight: 800 }}>
                    {isEnabled ? 'مسموح ✅' : 'محظور 🚫'} • {eff.source}
                  </span>
                </div>
              </div>

              <button
                type="button"
                role="switch"
                aria-checked={isEnabled}
                onClick={() => handleToggleItem(item.key, !isEnabled)}
                style={{
                  width: '52px',
                  height: '28px',
                  borderRadius: '99px',
                  border: 'none',
                  padding: '2px',
                  cursor: 'pointer',
                  background: isEnabled ? '#16a34a' : '#dc2626',
                  position: 'relative',
                  flexShrink: 0,
                  transition: 'all 0.2s ease'
                }}
              >
                <span
                  style={{
                    display: 'block',
                    width: '24px',
                    height: '24px',
                    borderRadius: '50%',
                    background: '#ffffff',
                    transform: isEnabled ? 'translateX(-24px)' : 'translateX(0)',
                    transition: 'transform 0.2s ease',
                    boxShadow: '0 2px 4px rgba(0,0,0,0.2)'
                  }}
                />
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
