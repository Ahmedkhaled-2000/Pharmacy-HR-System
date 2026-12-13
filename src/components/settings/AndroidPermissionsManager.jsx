import React, { useState, useMemo, useEffect } from 'react';
import { saveStateLocally } from '../../utils/offlineStorage';
import { getSocket, emitEntityChange } from '../../utils/socketClient';
import { apiFetchMobilePermissions, apiSaveMobilePermissions, apiRevokeMobileTimedGrant } from '../../utils/apiClient';

// خريطة توحيد المفاتيح القديمة والحديثة لضمان عدم فقدان أي صلاحية محفوظة مسبقاً
export const LEGACY_TO_CANONICAL_MOBILE_PERM = {
  dashboard: 'canViewDashboard',
  kiosk: 'canAccessKiosk',
  biometrics: 'canLivePunch',
  missedPunches: 'canManualShift',
  shifts: 'canViewShifts',
  roster: 'canViewRoster',
  salary: 'canViewSalary',
  adjustments: 'canViewAdjustments',
  loans: 'canApplyLoan',
  requests: 'canAccessRequestsHub',
  leaves: 'canApplyLeave',
  permissions: 'canApplyPermission',
  swaps: 'canApplySwap',
  resignations: 'canApplyResignation',
  bylaws: 'canViewBylaws',
  penalties: 'canViewPenalties',
  evaluations: 'canViewEvaluations',
  branches: 'canViewBranchAddresses',
  canViewAddresses: 'canViewBranchAddresses',
  profile: 'canViewProfile',
  editProfile: 'canEditPersonalProfile',
  editPersonalProfile: 'canEditPersonalProfile',
  settings: 'canViewSettings',
};

// تعريف قائمة الـ 24 شاشة وميزة الموحدة في تطبيق الأندرويد مقسمة موضوعياً
export const ALL_MOBILE_SCREENS = [
  // 1. قسم لوحة التحكم والبصمات والحضور
  {
    key: 'canViewDashboard',
    legacyKey: 'dashboard',
    title: 'لوحة التحكم والمؤشرات الرئيسية',
    category: 'attendance',
    icon: '📊',
    defaultVal: true,
    desc: 'الرادار الرئيسي، متابعة الوردية الحالية، ورصيد الإجازات السنوي'
  },
  {
    key: 'canAccessKiosk',
    legacyKey: 'kiosk',
    title: 'كشك البصمة الذكية والحضور السريع',
    category: 'attendance',
    icon: '📟',
    defaultVal: true,
    desc: 'واجهة الكشك لتسجيل الحضور والانصراف بالفرع مع فحص الـ GPS'
  },
  {
    key: 'canStartEnd',
    title: 'الحضور والانصراف المباشر بلمسة واحدة',
    category: 'attendance',
    icon: '🟢',
    defaultVal: true,
    desc: 'تفعيل أزرار تسجيل الحضور والانصراف والبريك من الشاشة الرئيسية'
  },
  {
    key: 'canLivePunch',
    legacyKey: 'biometrics',
    title: 'البصمة الإلكترونية وتوثيق الملامح (AI)',
    category: 'attendance',
    icon: '📸',
    defaultVal: true,
    desc: 'شاشة التقاط ومطابقة ملامح الوجه والتحقق بالكاميرا أثناء البصمة'
  },
  {
    key: 'canEnrollBiometric',
    title: 'تسجيل وتحديث بصمة الوجه الذاتية',
    category: 'attendance',
    icon: '👤',
    defaultVal: true,
    desc: 'السماح للموظف برفع أو تحديث بصمة الوجه من الهاتف لإدارة النظام'
  },
  {
    key: 'canViewShifts',
    legacyKey: 'shifts',
    title: 'سجل حركات الحضور والورديات',
    category: 'attendance',
    icon: '⏱️',
    defaultVal: true,
    desc: 'سجل وتاريخ البصمات اليومية، أوقات الحضور والانصراف وساعات العمل'
  },
  {
    key: 'canViewRoster',
    legacyKey: 'roster',
    title: 'الجدول الشهري ومناوبات الفروع',
    category: 'attendance',
    icon: '📅',
    defaultVal: true,
    desc: 'جدول الورديات المعتمد، مواعيد الدوام وتوزيع الموظفين على الفروع'
  },

  // 2. قسم الرواتب والماليات
  {
    key: 'canViewSalary',
    legacyKey: 'salary',
    title: 'مسير الرواتب والمفردات الشهرية',
    category: 'finance',
    icon: '💵',
    defaultVal: true,
    desc: 'كشف المرتب الصافي، تفاصيل الاستحقاقات والاستقطاعات المعتمدة'
  },
  {
    key: 'canViewAdjustments',
    legacyKey: 'adjustments',
    title: 'المكافآت والخصومات والبدلات',
    category: 'finance',
    icon: '🎁',
    defaultVal: true,
    desc: 'سجل المكافآت والحوافز والخصومات المسجلة على الموظف في النظام'
  },
  {
    key: 'canApplyLoan',
    legacyKey: 'loans',
    title: 'تقديم طلب سلفة نقدية / علاج آجل',
    category: 'finance',
    icon: '💳',
    defaultVal: true,
    desc: 'إمكانية إرسال طلب سلفة مالية أو دواء بالآجل ومتابعة خطة الخصم'
  },
  {
    key: 'canExportExcel',
    title: 'مشاركة وتحميل تقارير PDF / Excel',
    category: 'finance',
    icon: '📥',
    defaultVal: true,
    desc: 'السماح بحفظ ومشاركة كشوف الرواتب وسجلات الحضور بصيغ PDF وExcel'
  },

  // 3. قسم مركز الطلبات والخدمات الذاتية
  {
    key: 'canAccessRequestsHub',
    legacyKey: 'requests',
    title: 'مركز الطلبات والموافقات العام',
    category: 'requests',
    icon: '📋',
    defaultVal: true,
    desc: 'الصفحة المركزية لاستعراض كافة الطلبات المقدمة ومتابعة حالتها'
  },
  {
    key: 'canApplyLeave',
    legacyKey: 'leaves',
    title: 'تقديم طلب إجازة اعتيادية / مرضية',
    category: 'requests',
    icon: '🏖️',
    defaultVal: true,
    desc: 'إمكانية رفع طلب إجازة وتحديد المدة والبديل ومتابعة الاعتماد'
  },
  {
    key: 'canApplyPermission',
    legacyKey: 'permissions',
    title: 'تقديم طلب إذن انصراف / تأخير',
    category: 'requests',
    icon: '🚪',
    defaultVal: true,
    desc: 'طلب إذن خروج مؤقت أو تأخير صباحي لظرف طارئ خلال ساعات العمل'
  },
  {
    key: 'canManualShift',
    legacyKey: 'missedPunches',
    title: 'طلب بصمة يدوية (نسيان التبصيم)',
    category: 'requests',
    icon: '✏️',
    defaultVal: false,
    desc: 'طلب تسجيل حضور أو انصراف يدوي في حال نسيان البصمة بالكشك'
  },
  {
    key: 'canApplySwap',
    legacyKey: 'swaps',
    title: 'تقديم طلب تبديل وردية مع زميل',
    category: 'requests',
    icon: '🔄',
    defaultVal: true,
    desc: 'إرسال طلب مناقلة وردية مع زميل عمل في نفس الفرع أو فرع آخر'
  },
  {
    key: 'canApplyResignation',
    legacyKey: 'resignations',
    title: 'تقديم طلب استقالة وإخلاء طرف',
    category: 'requests',
    icon: '📄',
    defaultVal: true,
    desc: 'نموذج تقديم طلب إنهاء الخدمة وتسوية المستحقات رسمياً'
  },

  // 4. قسم الحوكمة واللائحة ودليل الفروع
  {
    key: 'canViewBylaws',
    legacyKey: 'bylaws',
    title: 'لائحة العمل والتعليمات الإدارية',
    category: 'governance',
    icon: '⚖️',
    defaultVal: true,
    desc: 'استعراض بنود لائحة المؤسسة والتعليمات والتوجيهات الإدارية الدورية'
  },
  {
    key: 'canViewPenalties',
    legacyKey: 'penalties',
    title: 'سجل الجزاءات والإنذارات التأديبية',
    category: 'governance',
    icon: '⚠️',
    defaultVal: true,
    desc: 'استعراض الإنذارات واللفتات الإدارية المعتمدة وفقاً للائحة الجزاءات'
  },
  {
    key: 'canViewEvaluations',
    legacyKey: 'evaluations',
    title: 'تقييمات الأداء الشهرية والسنوية',
    category: 'governance',
    icon: '🌟',
    defaultVal: true,
    desc: 'استعراض نتائج تقييم الكفاءة المهنية وملاحظات الإدارة العليا'
  },
  {
    key: 'canSubmitComplaint',
    title: 'إرسال الشكاوى والتظلمات للإدارة',
    category: 'governance',
    icon: '🛡️',
    defaultVal: true,
    desc: 'إتاحة التظلم على الجزاءات وإرسال الشكاوى الإدارية الرسمية'
  },
  {
    key: 'canViewBranchAddresses',
    legacyKey: 'branches',
    title: 'دليل الفروع وأرقام التواصل والمواقع',
    category: 'governance',
    icon: '🏢',
    defaultVal: true,
    desc: 'قائمة عناوين الفروع، أرقام الهواتف، ومواقع الفروع الجغرافية (GPS)'
  },
  {
    key: 'canViewProfile',
    legacyKey: 'profile',
    title: 'الملف الشخصي والبيانات الوظيفية',
    category: 'governance',
    icon: '🪪',
    defaultVal: true,
    desc: 'بيانات الموظف، كود الوظيفة، تاريخ التعيين، وتفاصيل الحساب'
  },
  {
    key: 'canEditPersonalProfile',
    legacyKey: 'editProfile',
    title: 'تعديل البيانات الشخصية ورفع المستندات',
    category: 'governance',
    icon: '📝',
    defaultVal: false,
    desc: 'السماح للموظف بطلب تعديل بياناته الشخصية (تُعتمد من الإدارة العليا) ورفع ملفاته ومستنداته على النظام وGoogle Drive'
  },
  {
    key: 'canViewSettings',
    legacyKey: 'settings',
    title: 'إعدادات التطبيق والمظهر والإشعارات',
    category: 'governance',
    icon: '⚙️',
    defaultVal: true,
    desc: 'التحكم في الوضع الليلي، حجم الخط، وإعدادات تنبيهات الهاتف'
  }
];

const DEFAULT_PERM_MAP = ALL_MOBILE_SCREENS.reduce(
  (acc, item) => ({ ...acc, [item.key]: item.defaultVal !== false }),
  {}
);

export const normalizeMobileScopeMap = (rawMap) => {
  if (!rawMap || typeof rawMap !== 'object') return {};
  const out = {};
  Object.entries(rawMap).forEach(([k, v]) => {
    if (v === undefined || v === null) return;
    const canonical = LEGACY_TO_CANONICAL_MOBILE_PERM[k] || k;
    out[canonical] = Boolean(v);
    if (canonical === 'canViewBranchAddresses') {
      out.canViewAddresses = Boolean(v);
    }
  });
  return out;
};

const normalizeMobileScopeDict = (dict) => {
  if (!dict || typeof dict !== 'object') return {};
  const out = {};
  Object.entries(dict).forEach(([scopeId, m]) => {
    if (!m || typeof m !== 'object') return;
    const clean = normalizeMobileScopeMap(m);
    if (Object.keys(clean).length > 0) {
      out[String(scopeId)] = clean;
    }
  });
  return out;
};

const normalizeDisplayMode = (rawMode) => {
  return rawMode === 'locked' ? 'locked' : 'stealth';
};

const normalizeBlockModeMap = (rawMap) => {
  if (!rawMap || typeof rawMap !== 'object') return {};
  const out = {};
  Object.entries(rawMap).forEach(([k, v]) => {
    const canonical = LEGACY_TO_CANONICAL_MOBILE_PERM[k] || k;
    const s = String(v || '').trim().toLowerCase();
    if (s === 'locked' || s === 'stealth' || s === 'hidden') {
      const m = s === 'locked' ? 'locked' : 'stealth';
      out[canonical] = m;
      if (canonical === 'canViewBranchAddresses') out.canViewAddresses = m;
      if (canonical === 'canViewAddresses') out.canViewBranchAddresses = m;
    }
  });
  return out;
};

const normalizeBlockModeScopeDict = (dict) => {
  if (!dict || typeof dict !== 'object') return {};
  const out = {};
  Object.entries(dict).forEach(([scopeId, m]) => {
    if (!m || typeof m !== 'object') return;
    const clean = normalizeBlockModeMap(m);
    if (Object.keys(clean).length > 0) {
      out[String(scopeId)] = clean;
    }
  });
  return out;
};

const normalizeFullConfig = (rawCfg) => {
  const src = rawCfg && typeof rawCfg === 'object' ? rawCfg : {};
  return {
    global: normalizeMobileScopeMap(src.global || {}),
    branches: normalizeMobileScopeDict(src.branches || {}),
    employees: normalizeMobileScopeDict(src.employees || {}),
    displayMode: normalizeDisplayMode(src.displayMode),
    globalBlockModes: normalizeBlockModeMap(src.globalBlockModes || {}),
    branchesBlockModes: normalizeBlockModeScopeDict(src.branchesBlockModes || {}),
    employeesBlockModes: normalizeBlockModeScopeDict(src.employeesBlockModes || {}),
    timedEmployeeGrants: src.timedEmployeeGrants && typeof src.timedEmployeeGrants === 'object' ? src.timedEmployeeGrants : {},
    updatedAt: src.updatedAt || null,
    auditLog: Array.isArray(src.auditLog) ? src.auditLog.slice(0, 50) : []
  };
};

// قوالب الصلاحيات الجاهزة بحسب المسمى الوظيفي (محدّثة على المفاتيح الموحدة الـ 24)
export const ROLE_PRESETS = {
  pharmacist: {
    label: '💊 قالب الصيدلي الميداني',
    desc: 'صلاحيات قياسية للصيدلي بالفرع مع حجب الاستقالة والوردية اليدوية',
    permissions: {
      ...DEFAULT_PERM_MAP,
      canManualShift: false,
      canApplyResignation: false
    }
  },
  cashier: {
    label: '🧾 قالب الكاشير وموظف الفرع',
    desc: 'حضور بالـ GPS والجدول والطلبات الأساسية مع حجب مسير الرواتب والسلف',
    permissions: {
      ...DEFAULT_PERM_MAP,
      canViewSalary: false,
      canViewAdjustments: false,
      canApplyLoan: false,
      canExportExcel: false,
      canManualShift: false,
      canApplyResignation: false
    }
  },
  branchManager: {
    label: '🏢 قالب مدير الفرع',
    desc: 'صلاحية كاملة لجميع الشاشات والكشك ومتابعة جداول وتفاصيل الفرع بالكامل',
    permissions: ALL_MOBILE_SCREENS.reduce((acc, s) => ({ ...acc, [s.key]: true }), {})
  },
  trainee: {
    label: '🎓 قالب المتدرب / المؤقت',
    desc: 'حضور وانصراف ولائحة العمل فقط مع حجب كافة الشاشات المالية والطلبات الرسمية',
    permissions: {
      ...DEFAULT_PERM_MAP,
      canEnrollBiometric: false,
      canViewSalary: false,
      canViewAdjustments: false,
      canApplyLoan: false,
      canExportExcel: false,
      canAccessRequestsHub: false,
      canApplyLeave: false,
      canManualShift: false,
      canApplySwap: false,
      canApplyResignation: false,
      canViewPenalties: false,
      canViewEvaluations: false,
      canSubmitComplaint: false
    }
  }
};

export default function AndroidPermissionsManager({
  state,
  setState,
  saveState,
  showToast,
  executeWithOwnerGuard
}) {
  // نطاق التحكم: 'global' | 'branch' | 'employee'
  const [scope, setScope] = useState('global');
  const [selectedBranchId, setSelectedBranchId] = useState('');
  const [selectedEmployeeId, setSelectedEmployeeId] = useState('');
  const [employeeSearchQuery, setEmployeeSearchQuery] = useState('');
  const [screenSearchQuery, setScreenSearchQuery] = useState('');
  const [showAuditLog, setShowAuditLog] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [revokingGrantId, setRevokingGrantId] = useState('');

  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 15000);
    return () => clearInterval(timer);
  }, []);

  const orgSettings = state.orgSettings || {};
  const mobilePermsConfig = useMemo(
    () => normalizeFullConfig(orgSettings.mobileAppPermissions || {}),
    [orgSettings.mobileAppPermissions]
  );
  const globalPerms = mobilePermsConfig.global;
  const branchPerms = mobilePermsConfig.branches;
  const empPerms = mobilePermsConfig.employees;
  const globalBlockModes = mobilePermsConfig.globalBlockModes;
  const branchBlockModes = mobilePermsConfig.branchesBlockModes;
  const empBlockModes = mobilePermsConfig.employeesBlockModes;
  const displayMode = mobilePermsConfig.displayMode;

  const branches = state.branches || [];
  const employees = state.employees || [];

  const selectedEmployeeObj = useMemo(() => {
    if (!selectedEmployeeId) return null;
    return employees.find(
      (e) => String(e.id) === String(selectedEmployeeId) || String(e.code) === String(selectedEmployeeId)
    ) || null;
  }, [employees, selectedEmployeeId]);

  const isSelectedEmpAdminOrOwner = Boolean(
    selectedEmployeeObj && (
      selectedEmployeeObj.isAdmin ||
      selectedEmployeeObj.isOwner ||
      selectedEmployeeObj.role === 'owner' ||
      selectedEmployeeObj.role === 'admin' ||
      String(selectedEmployeeObj.code) === '00' ||
      String(selectedEmployeeObj.code) === '0'
    )
  );

  // فلترة الموظفين للبحث السريع
  const filteredEmployees = useMemo(() => {
    if (!employeeSearchQuery.trim()) return employees;
    const q = employeeSearchQuery.trim().toLowerCase();
    return employees.filter((e) =>
      (e.name && e.name.toLowerCase().includes(q)) ||
      (e.code && String(e.code).includes(q)) ||
      (e.jobTitle && e.jobTitle.toLowerCase().includes(q))
    );
  }, [employees, employeeSearchQuery]);

  // دالة تحديد القيمة الفعلية ومصدر الوراثة لأي شاشة (مع دعم المفاتيح القديمة)
  const getEffectiveStatus = (screenKey) => {
    const screenDef = ALL_MOBILE_SCREENS.find((s) => s.key === screenKey);
    const defaultVal = screenDef ? screenDef.defaultVal !== false : true;

    const readFromMap = (m) => {
      if (!m || typeof m !== 'object') return undefined;
      if (m[screenKey] !== undefined) return Boolean(m[screenKey]);
      if (screenDef?.legacyKey && m[screenDef.legacyKey] !== undefined) {
        return Boolean(m[screenDef.legacyKey]);
      }
      if (screenKey === 'canViewBranchAddresses' && m.canViewAddresses !== undefined) {
        return Boolean(m.canViewAddresses);
      }
      return undefined;
    };

    // 1. فحص استثناء الموظف
    if (scope === 'employee' && selectedEmployeeId) {
      const emp = selectedEmployeeObj;
      const empById = empPerms[String(selectedEmployeeId)];
      const empByCode = emp?.code ? empPerms[String(emp.code)] : null;
      const mergedEmpMap = { ...(empById || {}), ...(empByCode || {}) };
      const empVal = readFromMap(mergedEmpMap);
      if (empVal !== undefined) {
        return { value: empVal, source: 'employee', isExplicit: true };
      }
      if (emp && emp.branchId) {
        const bVal = readFromMap(branchPerms[String(emp.branchId)]);
        if (bVal !== undefined) {
          return { value: bVal, source: 'branch', isExplicit: false };
        }
      }
      const gVal = readFromMap(globalPerms);
      if (gVal !== undefined) {
        return { value: gVal, source: 'global', isExplicit: false };
      }
      return { value: defaultVal, source: 'default', isExplicit: false };
    }

    // 2. فحص استثناء الفرع
    if (scope === 'branch' && selectedBranchId) {
      const bVal = readFromMap(branchPerms[String(selectedBranchId)]);
      if (bVal !== undefined) {
        return { value: bVal, source: 'branch', isExplicit: true };
      }
      const gVal = readFromMap(globalPerms);
      if (gVal !== undefined) {
        return { value: gVal, source: 'global', isExplicit: false };
      }
      return { value: defaultVal, source: 'default', isExplicit: false };
    }

    // 3. التعميم العام
    const gVal = readFromMap(globalPerms);
    if (gVal !== undefined) {
      return { value: gVal, source: 'global', isExplicit: true };
    }
    return { value: defaultVal, source: 'default', isExplicit: true };
  };

  // تحديد نمط الحظر الفردي لكل شاشة (قفل + نافذة منبثقة مقابل إخفاء تام)
  const getEffectiveBlockMode = (screenKey) => {
    const fallbackMode = displayMode === 'locked' ? 'locked' : 'stealth';
    if (scope === 'employee' && selectedEmployeeId) {
      const empById = empBlockModes[String(selectedEmployeeId)];
      const empByCode = selectedEmployeeObj?.code ? empBlockModes[String(selectedEmployeeObj.code)] : null;
      const mergedEmp = { ...(empById || {}), ...(empByCode || {}) };
      if (mergedEmp[screenKey]) return { mode: mergedEmp[screenKey], source: 'employee', isExplicit: true };
      if (selectedEmployeeObj?.branchId && branchBlockModes[String(selectedEmployeeObj.branchId)]?.[screenKey]) {
        return { mode: branchBlockModes[String(selectedEmployeeObj.branchId)][screenKey], source: 'branch', isExplicit: false };
      }
      if (globalBlockModes[screenKey]) return { mode: globalBlockModes[screenKey], source: 'global', isExplicit: false };
      return { mode: fallbackMode, source: 'default', isExplicit: false };
    }
    if (scope === 'branch' && selectedBranchId) {
      if (branchBlockModes[String(selectedBranchId)]?.[screenKey]) {
        return { mode: branchBlockModes[String(selectedBranchId)][screenKey], source: 'branch', isExplicit: true };
      }
      if (globalBlockModes[screenKey]) return { mode: globalBlockModes[screenKey], source: 'global', isExplicit: false };
      return { mode: fallbackMode, source: 'default', isExplicit: false };
    }
    if (globalBlockModes[screenKey]) {
      return { mode: globalBlockModes[screenKey], source: 'global', isExplicit: true };
    }
    return { mode: fallbackMode, source: 'default', isExplicit: false };
  };

  const activeTimedGrantsList = useMemo(() => {
    const store = mobilePermsConfig.timedEmployeeGrants || {};
    const list = [];
    Object.entries(store).forEach(([empKey, permsObj]) => {
      if (!permsObj || typeof permsObj !== 'object') return;
      Object.entries(permsObj).forEach(([permKey, grant]) => {
        if (!grant || grant.granted === false) return;
        const isPerm = grant.permanent === true || !grant.expiresAt;
        const expMs = grant.expiresAt ? Date.parse(grant.expiresAt) : null;
        if (!isPerm && (!expMs || !Number.isFinite(expMs) || expMs <= nowMs)) return;
        const scrDef = ALL_MOBILE_SCREENS.find((s) => s.key === permKey);
        const empObj = employees.find(
          (e) => String(e.code) === String(empKey) || String(e.id) === String(empKey) || String(e.id) === String(grant.employeeId)
        );
        list.push({
          ...grant,
          empKey,
          permKey,
          permTitle: scrDef?.title || permKey,
          permIcon: scrDef?.icon || '🔑',
          displayEmployeeName: grant.employeeName || empObj?.name || `موظف (${empKey})`,
          remainingMs: isPerm ? null : Math.max(0, expMs - nowMs),
        });
      });
    });
    return list;
  }, [mobilePermsConfig.timedEmployeeGrants, employees, nowMs]);

  // ملخص الإحصاءات الفورية للنطاق المختار
  const scopeStats = useMemo(() => {
    let allowed = 0;
    let denied = 0;
    ALL_MOBILE_SCREENS.forEach((s) => {
      if (getEffectiveStatus(s.key).value) allowed += 1;
      else denied += 1;
    });
    return { allowed, denied, total: ALL_MOBILE_SCREENS.length };
  });

  const [isSaving, setIsSaving] = useState(false);
  const [lastSavedTime, setLastSavedTime] = useState(mobilePermsConfig.updatedAt || null);

  // مزامنة مبدئية عند فتح الصفحة لجلب أحدث صلاحيات محفوظة بالخادم ومطابقتها فوراً
  useEffect(() => {
    let isMounted = true;
    const fetchLatestPermissions = async () => {
      try {
        const data = await apiFetchMobilePermissions();
        if (data?.success && data?.permissions && isMounted) {
          const srvPerms = normalizeFullConfig(data.permissions);
          const srvTime = new Date(srvPerms.updatedAt || 0).getTime();
          const localTime = new Date(mobilePermsConfig.updatedAt || 0).getTime();
          if (srvTime >= localTime || !mobilePermsConfig.updatedAt) {
            setState((prev) => ({
              ...prev,
              orgSettings: {
                ...(prev?.orgSettings || {}),
                mobileAppPermissions: srvPerms,
                updatedAt: srvPerms.updatedAt || new Date().toISOString()
              }
            }));
            setLastSavedTime(srvPerms.updatedAt);
            try {
              localStorage.setItem('cached_mobile_permissions', JSON.stringify(srvPerms));
            } catch {}
          }
        }
      } catch (err) {
        console.warn('[Mobile Permissions] Initial sync fetch warn:', err);
      }
    };
    fetchLatestPermissions();
    return () => { isMounted = false; };
  }, []);

  // حفظ التعديلات في حالة المنظومة والسيرفر فورياً مع حراسة المالك
  const saveUpdatedConfig = async (rawNextConfig, options = {}) => {
    const { silent = false, showFeedback = true, auditSummary = null } = options;
    const nowIso = new Date().toISOString();
    const updatedConfig = normalizeFullConfig(rawNextConfig);
    updatedConfig.updatedAt = nowIso;

    if (auditSummary) {
      const targetLabel =
        scope === 'global'
          ? 'عام لجميع الموظفين'
          : scope === 'branch'
          ? (branches.find((b) => String(b.id) === String(selectedBranchId))?.name || selectedBranchId)
          : (selectedEmployeeObj?.name || selectedEmployeeId);
      updatedConfig.auditLog = [
        { at: nowIso, scope, targetLabel, summary: auditSummary },
        ...(updatedConfig.auditLog || [])
      ].slice(0, 30);
    }

    const executeSave = async () => {
      const updatedOrgSettings = {
        ...(state?.orgSettings || {}),
        mobileAppPermissions: updatedConfig,
        updatedAt: nowIso
      };

      const newState = {
        ...state,
        orgSettings: updatedOrgSettings
      };

      // 1. تحديث React State محلياً فوراً
      setState(newState);
      setLastSavedTime(nowIso);
      setIsSaving(true);

      // 2. التخزين في localStorage و IndexedDB
      try {
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem('cached_mobile_permissions', JSON.stringify(updatedConfig));
        }
      } catch {}

      try {
        await saveStateLocally(newState);
      } catch (e) {
        console.warn('[Mobile Perms] saveStateLocally warn:', e);
      }

      // 3. حفظ ذري مباشر في خادم الـ API (والخادم يتولى البث اللحظي الموثوق لكافة الأجهزة)
      let authoritativeCfg = updatedConfig;
      try {
        const apiRes = await apiSaveMobilePermissions(updatedConfig);
        if (apiRes?.success) {
          if (apiRes.permissions) {
            authoritativeCfg = normalizeFullConfig(apiRes.permissions);
            setState((prev) => ({
              ...prev,
              orgSettings: {
                ...(prev?.orgSettings || {}),
                mobileAppPermissions: authoritativeCfg,
                updatedAt: authoritativeCfg.updatedAt || nowIso
              }
            }));
          }
          if (showFeedback && !silent) {
            showToast?.('💾 تم حفظ وتعميم صلاحيات الأندرويد لحظياً على كافة الأجهزة!');
          }
        }
      } catch (apiErr) {
        console.warn('[Mobile Perms] Direct API save warn, broadcasting fallback:', apiErr);
        try {
          const sock = getSocket();
          if (sock) sock.emit('mobile_permissions:updated', updatedConfig);
          emitEntityChange({
            entityType: 'orgSettings',
            entityId: 'all',
            data: updatedOrgSettings,
            action: 'update'
          });
        } catch {}
      }

      // 4. حفظ عبر DataContext saveState مع deltaHint صريح لضمان التزامن الشامل
      if (typeof saveState === 'function') {
        try {
          await saveState(
            {
              ...newState,
              orgSettings: {
                ...(newState.orgSettings || {}),
                mobileAppPermissions: authoritativeCfg
              }
            },
            { entityType: 'orgSettings', data: { ...updatedOrgSettings, mobileAppPermissions: authoritativeCfg } }
          );
        } catch (scErr) {
          console.warn('[Mobile Perms] DataContext saveState warn:', scErr);
        }
      }

      setIsSaving(false);
    };

    if (state?.orgSettings?.ownerLocks?.lockEditSystemPermissions && executeWithOwnerGuard) {
      executeWithOwnerGuard({
        lockKey: 'lockEditSystemPermissions',
        actionTitle: 'تعديل صلاحيات تطبيق الأندرويد',
        actionDetails: auditSummary || 'تحديث مصفوفة صلاحيات تطبيق الهاتف على الخادم',
        onExecute: executeSave
      });
    } else {
      await executeSave();
    }
  };

  // تعديل صلاحية شاشة معينة
  const handleToggleScreen = (screenKey, newVal) => {
    const scrDef = ALL_MOBILE_SCREENS.find((s) => s.key === screenKey);
    const updatedConfig = JSON.parse(JSON.stringify(mobilePermsConfig));
    if (!updatedConfig.global) updatedConfig.global = {};
    if (!updatedConfig.branches) updatedConfig.branches = {};
    if (!updatedConfig.employees) updatedConfig.employees = {};

    const applyMapEntry = (mapObj) => {
      mapObj[screenKey] = Boolean(newVal);
      if (screenKey === 'canViewBranchAddresses') {
        mapObj.canViewAddresses = Boolean(newVal);
      }
    };

    if (scope === 'global') {
      applyMapEntry(updatedConfig.global);
    } else if (scope === 'branch') {
      if (!selectedBranchId) {
        showToast?.('⚠️ يرجى اختيار الفرع أولاً لتطبيق التعديل');
        return;
      }
      if (!updatedConfig.branches[selectedBranchId]) {
        updatedConfig.branches[selectedBranchId] = {};
      }
      applyMapEntry(updatedConfig.branches[selectedBranchId]);
    } else if (scope === 'employee') {
      if (!selectedEmployeeId) {
        showToast?.('⚠️ يرجى اختيار الموظف أولاً لتطبيق التعديل');
        return;
      }
      const selectedEmp = selectedEmployeeObj;
      if (!updatedConfig.employees[selectedEmployeeId]) {
        updatedConfig.employees[selectedEmployeeId] = {};
      }
      applyMapEntry(updatedConfig.employees[selectedEmployeeId]);
      if (selectedEmp && selectedEmp.code && String(selectedEmp.code) !== String(selectedEmployeeId)) {
        if (!updatedConfig.employees[String(selectedEmp.code)]) {
          updatedConfig.employees[String(selectedEmp.code)] = {};
        }
        applyMapEntry(updatedConfig.employees[String(selectedEmp.code)]);
      }
    }

    const actionWord = newVal ? 'تفعيل' : 'إيقاف';
    saveUpdatedConfig(updatedConfig, {
      auditSummary: `${actionWord}: ${scrDef?.title || screenKey}`
    });
  };

  // تبديل سلوك الحظر لشاشة محددة بشكل منفصل (🔒 قفل + نافذة منبثقة أو 👁️ إخفاء تام)
  const handleToggleBlockMode = (screenKey, nextMode) => {
    const scrDef = ALL_MOBILE_SCREENS.find((s) => s.key === screenKey);
    const cleanMode = nextMode === 'locked' ? 'locked' : 'stealth';
    const updatedConfig = JSON.parse(JSON.stringify(mobilePermsConfig));
    if (!updatedConfig.globalBlockModes) updatedConfig.globalBlockModes = {};
    if (!updatedConfig.branchesBlockModes) updatedConfig.branchesBlockModes = {};
    if (!updatedConfig.employeesBlockModes) updatedConfig.employeesBlockModes = {};

    const applyModeEntry = (mapObj) => {
      mapObj[screenKey] = cleanMode;
      if (screenKey === 'canViewBranchAddresses') mapObj.canViewAddresses = cleanMode;
    };

    if (scope === 'global') {
      applyModeEntry(updatedConfig.globalBlockModes);
    } else if (scope === 'branch') {
      if (!selectedBranchId) {
        showToast?.('⚠️ يرجى اختيار الفرع أولاً لتخصيص سلوك الحظر');
        return;
      }
      if (!updatedConfig.branchesBlockModes[selectedBranchId]) {
        updatedConfig.branchesBlockModes[selectedBranchId] = {};
      }
      applyModeEntry(updatedConfig.branchesBlockModes[selectedBranchId]);
    } else if (scope === 'employee') {
      if (!selectedEmployeeId) {
        showToast?.('⚠️ يرجى اختيار الموظف أولاً لتخصيص سلوك الحظر');
        return;
      }
      if (!updatedConfig.employeesBlockModes[selectedEmployeeId]) {
        updatedConfig.employeesBlockModes[selectedEmployeeId] = {};
      }
      applyModeEntry(updatedConfig.employeesBlockModes[selectedEmployeeId]);
      if (selectedEmployeeObj?.code && String(selectedEmployeeObj.code) !== String(selectedEmployeeId)) {
        if (!updatedConfig.employeesBlockModes[String(selectedEmployeeObj.code)]) {
          updatedConfig.employeesBlockModes[String(selectedEmployeeObj.code)] = {};
        }
        applyModeEntry(updatedConfig.employeesBlockModes[String(selectedEmployeeObj.code)]);
      }
    }

    const modeLabel = cleanMode === 'locked' ? 'قفل + نافذة منبثقة' : 'إخفاء تام من الواجهة';
    saveUpdatedConfig(updatedConfig, {
      auditSummary: `سلوك حظر (${scrDef?.title || screenKey}): ${modeLabel}`
    });
  };

  // سحب منحة زمنية لموظف فوراً
  const handleRevokeTimedGrant = async (grant) => {
    if (!grant) return;
    setRevokingGrantId(grant.grantId || `${grant.empKey}_${grant.permKey}`);
    try {
      const res = await apiRevokeMobileTimedGrant({
        employeeCode: grant.employeeCode || grant.empKey,
        employeeId: grant.employeeId,
        permKey: grant.permKey,
        grantId: grant.grantId,
        actorName: state?.currentUser?.name || 'الإدارة العليا'
      });
      if (res?.success && res?.permissions) {
        const nextCfg = normalizeFullConfig(res.permissions);
        setState((prev) => ({
          ...prev,
          orgSettings: {
            ...(prev?.orgSettings || {}),
            mobileAppPermissions: nextCfg,
            updatedAt: nextCfg.updatedAt || new Date().toISOString()
          }
        }));
        showToast?.(`🚫 تم سحب إتاحة "${grant.permTitle}" من ${grant.displayEmployeeName} فوراً`);
      } else {
        showToast?.(`⚠️ ${res?.error || 'تعذر سحب الإتاحة'}`);
      }
    } catch (err) {
      showToast?.(`⚠️ تعذر سحب الإتاحة: ${err?.message || 'خطأ في الاتصال'}`);
    } finally {
      setRevokingGrantId('');
    }
  };

  // تفعيل كافة الشاشات
  const handleEnableAll = () => {
    const updatedConfig = JSON.parse(JSON.stringify(mobilePermsConfig));
    const allAllowed = {};
    ALL_MOBILE_SCREENS.forEach((s) => {
      allAllowed[s.key] = true;
      if (s.key === 'canViewBranchAddresses') allAllowed.canViewAddresses = true;
    });

    if (scope === 'global') {
      updatedConfig.global = allAllowed;
    } else if (scope === 'branch' && selectedBranchId) {
      updatedConfig.branches[selectedBranchId] = allAllowed;
    } else if (scope === 'employee' && selectedEmployeeId) {
      updatedConfig.employees[selectedEmployeeId] = allAllowed;
      if (selectedEmployeeObj?.code && String(selectedEmployeeObj.code) !== String(selectedEmployeeId)) {
        updatedConfig.employees[String(selectedEmployeeObj.code)] = allAllowed;
      }
    }
    saveUpdatedConfig(updatedConfig, { auditSummary: 'تفعيل كافة شاشات التطبيق (24/24)' });
    showToast?.('✅ تم تفعيل كافة شاشات تطبيق الأندرويد في هذا النطاق');
  };

  // تعطيل كافة الشاشات
  const handleDisableAll = () => {
    const updatedConfig = JSON.parse(JSON.stringify(mobilePermsConfig));
    const allDenied = {};
    ALL_MOBILE_SCREENS.forEach((s) => {
      allDenied[s.key] = false;
      if (s.key === 'canViewBranchAddresses') allDenied.canViewAddresses = false;
    });

    if (scope === 'global') {
      updatedConfig.global = allDenied;
    } else if (scope === 'branch' && selectedBranchId) {
      updatedConfig.branches[selectedBranchId] = allDenied;
    } else if (scope === 'employee' && selectedEmployeeId) {
      updatedConfig.employees[selectedEmployeeId] = allDenied;
      if (selectedEmployeeObj?.code && String(selectedEmployeeObj.code) !== String(selectedEmployeeId)) {
        updatedConfig.employees[String(selectedEmployeeObj.code)] = allDenied;
      }
    }
    saveUpdatedConfig(updatedConfig, { auditSummary: 'تعطيل كافة شاشات التطبيق (0/24)' });
    showToast?.('⛔ تم تعطيل كافة شاشات تطبيق الأندرويد في هذا النطاق');
  };

  // استعادة الإعداد الافتراضي (حذف الاستثناء)
  const handleResetToInherited = () => {
    const updatedConfig = JSON.parse(JSON.stringify(mobilePermsConfig));
    if (scope === 'employee' && selectedEmployeeId) {
      if (updatedConfig.employees) {
        delete updatedConfig.employees[selectedEmployeeId];
        if (selectedEmployeeObj?.code) {
          delete updatedConfig.employees[String(selectedEmployeeObj.code)];
        }
      }
      if (updatedConfig.employeesBlockModes) {
        delete updatedConfig.employeesBlockModes[selectedEmployeeId];
        if (selectedEmployeeObj?.code) {
          delete updatedConfig.employeesBlockModes[String(selectedEmployeeObj.code)];
        }
      }
      saveUpdatedConfig(updatedConfig, { auditSummary: 'حذف الاستثناء الفردي والعودة للوراثة' });
      showToast?.('🔄 تم حذف استثناء الموظف واستعادة الصلاحيات الموروثة من الفرع/العام');
    } else if (scope === 'branch' && selectedBranchId) {
      if (updatedConfig.branches) {
        delete updatedConfig.branches[selectedBranchId];
      }
      if (updatedConfig.branchesBlockModes) {
        delete updatedConfig.branchesBlockModes[selectedBranchId];
      }
      saveUpdatedConfig(updatedConfig, { auditSummary: 'حذف استثناء الفرع والعودة للتعميم العام' });
      showToast?.('🔄 تم حذف استثناء الفرع واستعادة الصلاحيات الموروثة من العام');
    } else if (scope === 'global') {
      updatedConfig.global = { ...DEFAULT_PERM_MAP };
      updatedConfig.globalBlockModes = {};
      saveUpdatedConfig(updatedConfig, { auditSummary: 'استعادة القيم الافتراضية للتعميم العام' });
      showToast?.('🔄 تم استعادة الصلاحيات الافتراضية الشاملة لجميع الموظفين');
    }
  };

  // تطبيق قالب وظيفي جاهز (Role Preset)
  const handleApplyPreset = (presetKey) => {
    const preset = ROLE_PRESETS[presetKey];
    if (!preset) return;

    const updatedConfig = JSON.parse(JSON.stringify(mobilePermsConfig));
    const presetPayload = normalizeMobileScopeMap(preset.permissions);

    if (scope === 'global') {
      updatedConfig.global = presetPayload;
    } else if (scope === 'branch' && selectedBranchId) {
      updatedConfig.branches[selectedBranchId] = presetPayload;
    } else if (scope === 'employee' && selectedEmployeeId) {
      updatedConfig.employees[selectedEmployeeId] = presetPayload;
      if (selectedEmployeeObj?.code && String(selectedEmployeeObj.code) !== String(selectedEmployeeId)) {
        updatedConfig.employees[String(selectedEmployeeObj.code)] = presetPayload;
      }
    }
    saveUpdatedConfig(updatedConfig, { auditSummary: `تطبيق قالب: ${preset.label}` });
    showToast?.(`✅ تم تطبيق "${preset.label}" بنجاح!`);
  };

  // تبديل وضع العرض (Locked vs Stealth)
  const handleDisplayModeToggle = (mode) => {
    const updatedConfig = JSON.parse(JSON.stringify(mobilePermsConfig));
    updatedConfig.displayMode = normalizeDisplayMode(mode);
    saveUpdatedConfig(updatedConfig, {
      auditSummary: updatedConfig.displayMode === 'locked'
        ? 'تغيير نمط الحظر إلى: قفل تفاعلي + نافذة منع'
        : 'تغيير نمط الحظر إلى: إخفاء تام من الواجهة'
    });
    showToast?.(
      updatedConfig.displayMode === 'locked'
        ? '🔒 تم تفعيل الوضع التفاعلي (إظهار الشاشة بالقفل مع نافذة تنبيه عند الضغط)'
        : '👁️‍🗨️ تم تفعيل وضع الإخفاء التام (إخفاء الشاشات المعطلة تماماً من التطبيق)'
    );
  };

  const categories = [
    {
      id: 'attendance',
      title: '⏱️ قسم الحضور والانصراف والبصمات والكشك',
      color: '#059669',
      bg: '#f0fdf4',
      border: '#bbf7d0'
    },
    {
      id: 'finance',
      title: '💵 قسم مسير الرواتب والمستحقات والسلف',
      color: '#0284c7',
      bg: '#f0f9ff',
      border: '#bae6fd'
    },
    {
      id: 'requests',
      title: '📋 قسم مركز الطلبات الإدارية والخدمات الذاتية',
      color: '#d97706',
      bg: '#fffbeb',
      border: '#fde68a'
    },
    {
      id: 'governance',
      title: '⚖️ قسم اللائحة والجزاءات والتقييمات ودليل الفروع',
      color: '#7c3aed',
      bg: '#faf5ff',
      border: '#e9d5ff'
    }
  ];

  const normalizedScreenFilter = screenSearchQuery.trim().toLowerCase();

  return (
    <div
      style={{
        background: '#ffffff',
        border: '1px solid #e2e8f0',
        borderRadius: '16px',
        padding: '24px',
        marginTop: '24px',
        boxShadow: '0 4px 20px rgba(0,0,0,0.04)'
      }}
    >
      {/* 1. Header: العنوان والشارة والتحكم بوضع العرض */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '16px',
          paddingBottom: '20px',
          borderBottom: '1px solid #e2e8f0'
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
          <div
            style={{
              width: '50px',
              height: '50px',
              borderRadius: '12px',
              background: 'linear-gradient(135deg, #059669 0%, #10b981 100%)',
              color: '#ffffff',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: '26px',
              boxShadow: '0 4px 12px rgba(5, 150, 105, 0.25)',
              flexShrink: 0
            }}
          >
            🛡️
          </div>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
              <h3 style={{ margin: 0, fontSize: '18px', fontWeight: '800', color: '#0f172a' }}>
                التحكم الموحّد في صلاحيات صفحات وميزات تطبيق الأندرويد
              </h3>
              <span
                style={{
                  background: '#10b981',
                  color: '#ffffff',
                  fontSize: '11px',
                  fontWeight: '800',
                  padding: '3px 9px',
                  borderRadius: '99px'
                }}
              >
                بث لحظي فوري بدون إعادة تشغيل (0ms Live RBAC)
              </span>
            </div>
            <p style={{ margin: '4px 0 0', color: '#64748b', fontSize: '13px' }}>
              تحكم مركزي موثوق يُطبّق فوراً على الهواتف النشطة مع دعم التعميم العام، تخصيص الفروع، أو الاستثناء الدقيق لموظف محدد
            </p>
          </div>
        </div>

        {/* وضع العرض: تفاعلي بالقفل مع نافذة منبثقة أو إخفاء تام */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
            background: '#f8fafc',
            border: '1px solid #cbd5e1',
            borderRadius: '10px',
            padding: '5px'
          }}
        >
          <span style={{ fontSize: '12px', fontWeight: '700', color: '#475569', padding: '0 6px' }} title="الافتراضي العام — يمكن تخصيص كل شاشة على حدة بالبطاقات أدناه">
            النمط الافتراضي:
          </span>
          <button
            type="button"
            onClick={() => handleDisplayModeToggle('locked')}
            style={{
              border: 'none',
              padding: '6px 12px',
              borderRadius: '7px',
              fontSize: '12px',
              fontWeight: displayMode === 'locked' ? '800' : '600',
              cursor: 'pointer',
              background: displayMode === 'locked' ? '#059669' : 'transparent',
              color: displayMode === 'locked' ? '#ffffff' : '#64748b',
              transition: 'all 0.15s ease'
            }}
            title="إبقاء الزر ظاهراً في التطبيق مع قفل، وعند الضغط يظهر إشعار منبثق بعدم وجود صلاحية"
          >
            🔒 قفل تفاعلي + نافذة منبثقة
          </button>
          <button
            type="button"
            onClick={() => handleDisplayModeToggle('stealth')}
            style={{
              border: 'none',
              padding: '6px 12px',
              borderRadius: '7px',
              fontSize: '12px',
              fontWeight: displayMode === 'stealth' ? '800' : '600',
              cursor: 'pointer',
              background: displayMode === 'stealth' ? '#059669' : 'transparent',
              color: displayMode === 'stealth' ? '#ffffff' : '#64748b',
              transition: 'all 0.15s ease'
            }}
            title="إخفاء الشاشة تماماً من شريط التطبيق والقائمة الجانبية"
          >
            👁️‍🗨️ إخفاء تام من الواجهة
          </button>
        </div>
      </div>

      {/* 2. Scope Selector: اختيار النطاق (عام / فرع / موظف) */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: '14px',
          marginTop: '20px',
          padding: '14px 18px',
          background: '#f8fafc',
          borderRadius: '12px',
          border: '1px solid #e2e8f0'
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
          <span style={{ fontSize: '13.5px', fontWeight: '800', color: '#1e293b' }}>
            🎯 نطاق تطبيق الصلاحيات:
          </span>
          <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
            <button
              type="button"
              onClick={() => setScope('global')}
              style={{
                padding: '8px 16px',
                borderRadius: '8px',
                fontSize: '13px',
                fontWeight: scope === 'global' ? '800' : '600',
                cursor: 'pointer',
                background: scope === 'global' ? '#059669' : '#ffffff',
                color: scope === 'global' ? '#ffffff' : '#334155',
                border: scope === 'global' ? 'none' : '1px solid #cbd5e1',
                boxShadow: scope === 'global' ? '0 2px 6px rgba(5,150,105,0.25)' : 'none'
              }}
            >
              🌐 التعميم على جميع الموظفين
            </button>
            <button
              type="button"
              onClick={() => setScope('branch')}
              style={{
                padding: '8px 16px',
                borderRadius: '8px',
                fontSize: '13px',
                fontWeight: scope === 'branch' ? '800' : '600',
                cursor: 'pointer',
                background: scope === 'branch' ? '#059669' : '#ffffff',
                color: scope === 'branch' ? '#ffffff' : '#334155',
                border: scope === 'branch' ? 'none' : '1px solid #cbd5e1',
                boxShadow: scope === 'branch' ? '0 2px 6px rgba(5,150,105,0.25)' : 'none'
              }}
            >
              🏢 تخصيص لفرع معين
            </button>
            <button
              type="button"
              onClick={() => setScope('employee')}
              style={{
                padding: '8px 16px',
                borderRadius: '8px',
                fontSize: '13px',
                fontWeight: scope === 'employee' ? '800' : '600',
                cursor: 'pointer',
                background: scope === 'employee' ? '#059669' : '#ffffff',
                color: scope === 'employee' ? '#ffffff' : '#334155',
                border: scope === 'employee' ? 'none' : '1px solid #cbd5e1',
                boxShadow: scope === 'employee' ? '0 2px 6px rgba(5,150,105,0.25)' : 'none'
              }}
            >
              👤 تخصيص استثنائي لموظف محدد
            </button>
          </div>
        </div>

        {/* اختيارات الفرع أو الموظف */}
        {scope === 'branch' && (
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <span style={{ fontSize: '13px', fontWeight: '700', color: '#475569' }}>اختر الفرع:</span>
            <select
              value={selectedBranchId}
              onChange={(e) => setSelectedBranchId(e.target.value)}
              style={{
                padding: '8px 14px',
                borderRadius: '8px',
                border: '1px solid #cbd5e1',
                fontSize: '13px',
                fontWeight: '700',
                background: '#ffffff',
                color: '#0f172a',
                minWidth: '220px'
              }}
            >
              <option value="">-- اضغط لاختيار الفرع --</option>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name} (كود: {b.code || b.id})
                </option>
              ))}
            </select>
          </div>
        )}

        {scope === 'employee' && (
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            <input
              type="text"
              placeholder="🔍 بحث بالاسم أو الكود..."
              value={employeeSearchQuery}
              onChange={(e) => setEmployeeSearchQuery(e.target.value)}
              style={{
                padding: '7px 12px',
                borderRadius: '8px',
                border: '1px solid #cbd5e1',
                fontSize: '12.5px',
                width: '160px'
              }}
            />
            <select
              value={selectedEmployeeId}
              onChange={(e) => setSelectedEmployeeId(e.target.value)}
              style={{
                padding: '8px 14px',
                borderRadius: '8px',
                border: '1px solid #cbd5e1',
                fontSize: '13px',
                fontWeight: '700',
                background: '#ffffff',
                color: '#0f172a',
                minWidth: '240px'
              }}
            >
              <option value="">-- اضغط لاختيار الموظف --</option>
              {filteredEmployees.map((emp) => (
                <option key={emp.id} value={emp.id}>
                  {emp.name} ({emp.jobTitle || 'موظف'} - كود: {emp.code})
                </option>
              ))}
            </select>
          </div>
        )}
      </div>

      {/* تنبيه مهم لحسابات الإدارة/المالك عند المعاينة الفردية */}
      {scope === 'employee' && isSelectedEmpAdminOrOwner && (
        <div
          style={{
            marginTop: '12px',
            padding: '10px 14px',
            borderRadius: '10px',
            background: '#eff6ff',
            border: '1px solid #bfdbfe',
            color: '#1e40af',
            fontSize: '12.5px',
            fontWeight: '700'
          }}
        >
          ℹ️ ملاحظة أمان: هذا الحساب يحمل صلاحية مدير/مالك؛ لذا يتجاوز التعميم العام وتخصيص الفروع تلقائياً، ولكن أي استثناء فردي تُغيّره هنا له الأولوية القصوى ويُطبّق عليه فوراً.
        </div>
      )}

      {/* 3. Action Ribbon, Live Stats & Search */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '12px',
          marginTop: '16px',
          paddingBottom: '16px',
          borderBottom: '1px solid #f1f5f9'
        }}
      >
        {/* القوالب الجاهزة (Role Presets) */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          <span style={{ fontSize: '12.5px', fontWeight: '800', color: '#64748b' }}>
            ⚡ تطبيق قالب وظيفي سريع:
          </span>
          {Object.entries(ROLE_PRESETS).map(([pKey, pVal]) => (
            <button
              key={pKey}
              type="button"
              onClick={() => handleApplyPreset(pKey)}
              style={{
                background: '#ffffff',
                border: '1px solid #e2e8f0',
                padding: '5px 11px',
                borderRadius: '6px',
                fontSize: '12px',
                fontWeight: '700',
                color: '#334155',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: '4px',
                transition: 'all 0.15s ease'
              }}
              title={pVal.desc}
            >
              {pVal.label}
            </button>
          ))}
        </div>

        {/* أزرار العمليات المجمعة وشارة المعاينة */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          <input
            type="text"
            value={screenSearchQuery}
            onChange={(e) => setScreenSearchQuery(e.target.value)}
            placeholder="🔍 بحث في الشاشات الـ 24..."
            style={{
              padding: '6px 12px',
              borderRadius: '8px',
              border: '1px solid #cbd5e1',
              fontSize: '12px',
              width: '175px',
              background: '#ffffff',
              color: '#0f172a'
            }}
          />

          <span
            style={{
              background: '#f1f5f9',
              border: '1px solid #cbd5e1',
              color: '#0f172a',
              padding: '5px 10px',
              borderRadius: '8px',
              fontSize: '11.5px',
              fontWeight: '800'
            }}
          >
            ✅ {scopeStats.allowed} مسموح &nbsp;|&nbsp; 🔒 {scopeStats.denied} مقيد
          </span>

          <button
            type="button"
            onClick={handleEnableAll}
            style={{
              background: '#ecfdf5',
              border: '1px solid #a7f3d0',
              color: '#065f46',
              padding: '6px 14px',
              borderRadius: '7px',
              fontSize: '12.5px',
              fontWeight: '800',
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: '5px'
            }}
          >
            <span>✅</span>
            <span>تفعيل الكل</span>
          </button>
          <button
            type="button"
            onClick={handleDisableAll}
            style={{
              background: '#fef2f2',
              border: '1px solid #fecaca',
              color: '#991b1b',
              padding: '6px 14px',
              borderRadius: '7px',
              fontSize: '12.5px',
              fontWeight: '800',
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: '5px'
            }}
          >
            <span>⛔</span>
            <span>تعطيل الكل</span>
          </button>
          <button
            type="button"
            onClick={handleResetToInherited}
            style={{
              background: '#f8fafc',
              border: '1px solid #cbd5e1',
              color: '#475569',
              padding: '6px 12px',
              borderRadius: '7px',
              fontSize: '12.5px',
              fontWeight: '700',
              cursor: 'pointer'
            }}
            title="استعادة الصلاحيات الموروثة وحذف أي استثناءات خاصة بهذا النطاق"
          >
            🔄 استعادة الافتراضي
          </button>

          <button
            type="button"
            disabled={isSaving}
            onClick={() => saveUpdatedConfig(mobilePermsConfig, { showFeedback: true })}
            style={{
              background: 'linear-gradient(135deg, #059669, #10b981)',
              border: 'none',
              color: '#ffffff',
              padding: '7px 18px',
              borderRadius: '8px',
              fontSize: '13px',
              fontWeight: '800',
              cursor: isSaving ? 'wait' : 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
              boxShadow: '0 2px 8px rgba(5, 150, 105, 0.25)',
              opacity: isSaving ? 0.7 : 1
            }}
            title="حفظ الصلاحيات فورياً في قاعدة البيانات وبثها لحظياً لتطبيق الأندرويد"
          >
            <span>{isSaving ? '⏳' : '💾'}</span>
            <span>{isSaving ? 'جاري الحفظ...' : 'حفظ وتثبيت الآن'}</span>
          </button>

          {mobilePermsConfig.auditLog?.length > 0 && (
            <button
              type="button"
              onClick={() => setShowAuditLog((v) => !v)}
              style={{
                background: '#f8fafc',
                border: '1px solid #cbd5e1',
                color: '#334155',
                padding: '6px 10px',
                borderRadius: '7px',
                fontSize: '11.5px',
                fontWeight: '700',
                cursor: 'pointer'
              }}
            >
              📜 سجل التعديلات ({mobilePermsConfig.auditLog.length})
            </button>
          )}

          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12px' }}>
            {isSaving ? (
              <span style={{ color: '#0284c7', fontWeight: '800', display: 'flex', alignItems: 'center', gap: '4px' }}>
                ⏳ جاري البث والتثبيت اللحظي...
              </span>
            ) : lastSavedTime ? (
              <span style={{ color: '#059669', fontWeight: '700', background: '#ecfdf5', padding: '3px 8px', borderRadius: '6px', border: '1px solid #a7f3d0' }}>
                ⚡ مثبّت ومتزامن بالسيرفر ({new Date(lastSavedTime).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' })})
              </span>
            ) : null}
          </div>
        </div>
      </div>

      {/* سجل آخر التعديلات الإدارية */}
      {showAuditLog && mobilePermsConfig.auditLog?.length > 0 && (
        <div
          style={{
            marginTop: '12px',
            padding: '12px 16px',
            borderRadius: '10px',
            background: '#f8fafc',
            border: '1px solid #e2e8f0',
            maxHeight: '160px',
            overflowY: 'auto'
          }}
        >
          <div style={{ fontSize: '12px', fontWeight: '800', color: '#334155', marginBottom: '6px' }}>
            📜 آخر تعديلات صلاحيات تطبيق الأندرويد:
          </div>
          {mobilePermsConfig.auditLog.slice(0, 10).map((item, idx) => (
            <div key={idx} style={{ fontSize: '11.5px', color: '#475569', padding: '2px 0' }}>
              • <strong>{item.targetLabel}</strong>: {item.summary}{' '}
              <span style={{ color: '#94a3b8' }}>
                ({item.at ? new Date(item.at).toLocaleString('ar-EG') : ''})
              </span>
            </div>
          ))}
        </div>
      )}

      {/* 3.5. المنح الزمنية النشطة (إتاحة صلاحيات فردية مؤقتة أو دائمة لموظفين محددين) */}
      {activeTimedGrantsList.length > 0 && (
        <div
          style={{
            marginTop: '14px',
            padding: '14px 18px',
            borderRadius: '12px',
            background: '#ecfdf5',
            border: '1px solid #6ee7b7'
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '10px', flexWrap: 'wrap', gap: '8px' }}>
            <div style={{ fontSize: '13.5px', fontWeight: '900', color: '#065f46', display: 'flex', alignItems: 'center', gap: '6px' }}>
              <span>🔑</span>
              <span>المنح الزمنية النشطة للصلاحيات ({activeTimedGrantsList.length})</span>
            </div>
            <span style={{ fontSize: '11.5px', color: '#047857', fontWeight: '700' }}>
              تسري حصرياً للموظف المعتمد وتُغلق تلقائياً بانتهاء المدة أو عند السحب اليدوي
            </span>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))', gap: '10px' }}>
            {activeTimedGrantsList.map((grant) => {
              const remMins = grant.remainingMs !== null ? Math.ceil(grant.remainingMs / 60000) : null;
              const remLabel = grant.permanent
                ? '♾️ إتاحة دائمة فردية'
                : remMins >= 1440
                  ? `⏳ متبقي ${Math.floor(remMins / 1440)} يوم و ${Math.floor((remMins % 1440) / 60)} س`
                  : remMins >= 60
                    ? `⏳ متبقي ${Math.floor(remMins / 60)} س و ${remMins % 60} د`
                    : `⏳ متبقي ${remMins} دقيقة`;
              const isBusy = revokingGrantId === (grant.grantId || `${grant.empKey}_${grant.permKey}`);
              return (
                <div
                  key={grant.grantId || `${grant.empKey}_${grant.permKey}`}
                  style={{
                    background: '#ffffff',
                    border: '1px solid #a7f3d0',
                    borderRadius: '10px',
                    padding: '10px 12px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '10px'
                  }}
                >
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: '12.5px', fontWeight: '800', color: '#0f172a', display: 'flex', alignItems: 'center', gap: '5px', flexWrap: 'wrap' }}>
                      <span>{grant.permIcon}</span>
                      <span>{grant.displayEmployeeName}</span>
                      <span style={{ fontSize: '11px', color: '#64748b' }}>({grant.employeeCode || grant.empKey})</span>
                    </div>
                    <div style={{ fontSize: '11.5px', color: '#047857', fontWeight: '700', marginTop: '2px' }}>
                      {grant.permTitle}
                    </div>
                    <div style={{ fontSize: '11px', color: '#0369a1', fontWeight: '700', marginTop: '2px' }}>
                      {remLabel} {grant.expiresAt ? `• حتى ${new Date(grant.expiresAt).toLocaleString('ar-EG', { dateStyle: 'short', timeStyle: 'short' })}` : ''}
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => handleRevokeTimedGrant(grant)}
                    style={{
                      background: '#fef2f2',
                      border: '1px solid #fecaca',
                      color: '#b91c1c',
                      padding: '5px 10px',
                      borderRadius: '7px',
                      fontSize: '11px',
                      fontWeight: '800',
                      cursor: isBusy ? 'wait' : 'pointer',
                      flexShrink: 0
                    }}
                  >
                    {isBusy ? '⏳...' : '🚫 سحب'}
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* تنبيه إذا لم يتم اختيار الفرع أو الموظف */}
      {scope === 'branch' && !selectedBranchId && (
        <div
          style={{
            background: '#fffbeb',
            border: '1px solid #fde68a',
            color: '#b45309',
            padding: '16px',
            borderRadius: '10px',
            marginTop: '20px',
            textAlign: 'center',
            fontSize: '14px',
            fontWeight: '700'
          }}
        >
          ⚠️ يرجى اختيار فرع من القائمة المنسدلة أعلاه لعرض وتخصيص صلاحيات موظفي هذا الفرع
        </div>
      )}

      {scope === 'employee' && !selectedEmployeeId && (
        <div
          style={{
            background: '#fffbeb',
            border: '1px solid #fde68a',
            color: '#b45309',
            padding: '16px',
            borderRadius: '10px',
            marginTop: '20px',
            textAlign: 'center',
            fontSize: '14px',
            fontWeight: '700'
          }}
        >
          ⚠️ يرجى اختيار موظف من القائمة المنسدلة أعلاه لتخصيص استثناءات الصلاحيات الخاصة به
        </div>
      )}

      {/* 4. Categorized Screens Grid: مصفوفة الشاشات التفاعلية */}
      {((scope === 'global') || (scope === 'branch' && selectedBranchId) || (scope === 'employee' && selectedEmployeeId)) && (
        <div style={{ marginTop: '20px', display: 'flex', flexDirection: 'column', gap: '22px' }}>
          {categories.map((cat) => {
            const catScreens = ALL_MOBILE_SCREENS.filter((s) => {
              if (s.category !== cat.id) return false;
              if (!normalizedScreenFilter) return true;
              return (
                s.title.toLowerCase().includes(normalizedScreenFilter) ||
                s.desc.toLowerCase().includes(normalizedScreenFilter) ||
                s.key.toLowerCase().includes(normalizedScreenFilter)
              );
            });
            if (catScreens.length === 0) return null;

            return (
              <div
                key={cat.id}
                style={{
                  background: cat.bg,
                  border: `1px solid ${cat.border}`,
                  borderRadius: '14px',
                  padding: '18px 20px'
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    marginBottom: '14px',
                    paddingBottom: '8px',
                    borderBottom: `1px solid ${cat.border}`
                  }}
                >
                  <h4 style={{ margin: 0, fontSize: '15px', fontWeight: '800', color: cat.color }}>
                    {cat.title} ({catScreens.length} شاشات)
                  </h4>
                </div>

                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))',
                    gap: '12px'
                  }}
                >
                  {catScreens.map((scr) => {
                    const status = getEffectiveStatus(scr.key);
                    const isEnabled = status.value;
                    const blockState = getEffectiveBlockMode(scr.key);
                    const screenBlockMode = blockState.mode;

                    return (
                      <div
                        key={scr.key}
                        style={{
                          background: '#ffffff',
                          border: isEnabled ? '1px solid #bbf7d0' : '1px solid #fecaca',
                          borderRadius: '10px',
                          padding: '12px 14px',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: '12px',
                          boxShadow: '0 2px 4px rgba(0,0,0,0.02)',
                          transition: 'all 0.15s ease'
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flex: 1, minWidth: 0 }}>
                          <span style={{ fontSize: '22px', flexShrink: 0 }}>{scr.icon}</span>
                          <div style={{ minWidth: 0 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                              <span style={{ fontSize: '13.5px', fontWeight: '800', color: '#1e293b' }}>
                                {scr.title}
                              </span>
                              {scope === 'employee' && (
                                <span
                                  style={{
                                    fontSize: '10px',
                                    fontWeight: '800',
                                    padding: '1px 6px',
                                    borderRadius: '4px',
                                    background: status.source === 'employee' ? '#dbeafe' : status.source === 'branch' ? '#fef3c7' : '#f1f5f9',
                                    color: status.source === 'employee' ? '#1e40af' : status.source === 'branch' ? '#92400e' : '#475569'
                                  }}
                                >
                                  {status.source === 'employee' ? '👤 استثناء مخصص' : status.source === 'branch' ? '🏢 موروث من الفرع' : '🌐 موروث عام'}
                                </span>
                              )}
                              {scope === 'branch' && (
                                <span
                                  style={{
                                    fontSize: '10px',
                                    fontWeight: '800',
                                    padding: '1px 6px',
                                    borderRadius: '4px',
                                    background: status.source === 'branch' ? '#fef3c7' : '#f1f5f9',
                                    color: status.source === 'branch' ? '#92400e' : '#475569'
                                  }}
                                >
                                  {status.source === 'branch' ? '🏢 مخصص للفرع' : '🌐 موروث عام'}
                                </span>
                              )}
                            </div>
                            <p
                              style={{
                                margin: '3px 0 0',
                                fontSize: '11.5px',
                                color: '#64748b',
                                whiteSpace: 'nowrap',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis'
                              }}
                              title={scr.desc}
                            >
                              {scr.desc}
                            </p>
                          </div>
                        </div>

                        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '6px', flexShrink: 0 }}>
                          <label
                            style={{
                              position: 'relative',
                              display: 'inline-block',
                              width: '46px',
                              height: '24px',
                              cursor: 'pointer'
                            }}
                          >
                            <input
                              type="checkbox"
                              checked={isEnabled}
                              onChange={(e) => handleToggleScreen(scr.key, e.target.checked)}
                              style={{ opacity: 0, width: 0, height: 0 }}
                            />
                            <span
                              style={{
                                position: 'absolute',
                                cursor: 'pointer',
                                top: 0,
                                left: 0,
                                right: 0,
                                bottom: 0,
                                backgroundColor: isEnabled ? '#059669' : '#cbd5e1',
                                transition: '0.2s',
                                borderRadius: '24px'
                              }}
                            >
                              <span
                                style={{
                                  position: 'absolute',
                                  content: '""',
                                  height: '18px',
                                  width: '18px',
                                  left: isEnabled ? '24px' : '3px',
                                  bottom: '3px',
                                  backgroundColor: '#ffffff',
                                  transition: '0.2s',
                                  borderRadius: '50%',
                                  boxShadow: '0 2px 4px rgba(0,0,0,0.2)'
                                }}
                              />
                            </span>
                          </label>
                          <div
                            style={{
                              display: 'inline-flex',
                              borderRadius: '6px',
                              border: `1px solid ${!isEnabled ? '#fca5a5' : '#e2e8f0'}`,
                              background: '#f8fafc',
                              padding: '2px',
                              gap: '2px'
                            }}
                            title="تحديد سلوك الحظر لهذه الشاشة عند إغلاقها: قفل + نافذة منبثقة أو إخفاء تام"
                          >
                            <button
                              type="button"
                              onClick={() => handleToggleBlockMode(scr.key, 'locked')}
                              style={{
                                border: 'none',
                                padding: '2px 6px',
                                borderRadius: '4px',
                                fontSize: '10px',
                                fontWeight: screenBlockMode === 'locked' ? '800' : '600',
                                cursor: 'pointer',
                                background: screenBlockMode === 'locked' ? '#d97706' : 'transparent',
                                color: screenBlockMode === 'locked' ? '#ffffff' : '#64748b'
                              }}
                              title="عند الإيقاف: إظهار الشاشة/الزر مقفولاً مع نافذة منبثقة وزر طلب إتاحة"
                            >
                              🔒 قفل
                            </button>
                            <button
                              type="button"
                              onClick={() => handleToggleBlockMode(scr.key, 'stealth')}
                              style={{
                                border: 'none',
                                padding: '2px 6px',
                                borderRadius: '4px',
                                fontSize: '10px',
                                fontWeight: screenBlockMode === 'stealth' ? '800' : '600',
                                cursor: 'pointer',
                                background: screenBlockMode === 'stealth' ? '#475569' : 'transparent',
                                color: screenBlockMode === 'stealth' ? '#ffffff' : '#64748b'
                              }}
                              title="عند الإيقاف: إخفاء الشاشة والزر تماماً من التطبيق"
                            >
                              👁️ إخفاء
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
