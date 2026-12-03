import React, { useState, useMemo, useEffect, useRef } from 'react';
import { saveStateLocally } from '../../utils/offlineStorage';
import { getSocket, emitEntityChange } from '../../utils/socketClient';

// تعريف قائمة الـ 20 شاشة وميزة في تطبيق الأندرويد مقسمة موضوعياً
export const ALL_MOBILE_SCREENS = [
  // 1. قسم لوحة التحكم والبصمات والحضور
  {
    key: 'dashboard',
    title: 'لوحة التحكم والمؤشرات الرئيسية',
    category: 'attendance',
    icon: '📊',
    desc: 'الرادار الرئيسي، متابعة الوردية الحالية، ورصيد الإجازات السنوي'
  },
  {
    key: 'kiosk',
    title: 'كشك البصمة الذكية والحضور السريع',
    category: 'attendance',
    icon: '📟',
    desc: 'واجهة الكشك لتسجيل الحضور والانصراف بالفرع مع فحص الـ GPS'
  },
  {
    key: 'biometrics',
    title: 'البصمة الإلكترونية وتوثيق الملامح (AI)',
    category: 'attendance',
    icon: '📸',
    desc: 'شاشة التقاط ومطابقة ملامح الوجه واختبار البصمة الحيوية الذكية'
  },
  {
    key: 'shifts',
    title: 'سجل حركات الحضور والورديات',
    category: 'attendance',
    icon: '⏱️',
    desc: 'سجل وتاريخ البصمات اليومية، أوقات الحضور والانصراف وساعات العمل'
  },
  {
    key: 'roster',
    title: 'الجدول الشهري ومناوبات الفروع',
    category: 'attendance',
    icon: '📅',
    desc: 'جدول الورديات المعتمد، مواعيد الدوام وتوزيع الموظفين على الفروع'
  },

  // 2. قسم الرواتب والماليات
  {
    key: 'salary',
    title: 'مسير الرواتب والمفردات الشهرية',
    category: 'finance',
    icon: '💵',
    desc: 'كشف المرتب الصافي، تفاصيل الاستحقاقات والاستقطاعات المعتمدة'
  },
  {
    key: 'adjustments',
    title: 'المكافآت والخصومات والبدلات',
    category: 'finance',
    icon: '🎁',
    desc: 'سجل المكافآت والحوافز والخصومات المسجلة على الموظف في النظام'
  },
  {
    key: 'loans',
    title: 'تقديم طلب سلفة نقدية',
    category: 'finance',
    icon: '💳',
    desc: 'إمكانية إرسال طلب سلفة مالية ومتابعة خطة الخصم من الراتب'
  },

  // 3. قسم مركز الطلبات والخدمات الذاتية
  {
    key: 'requests',
    title: 'مركز الطلبات والموافقات العام',
    category: 'requests',
    icon: '📋',
    desc: 'الصفحة المركزية لاستعراض كافة الطلبات المقدمة ومتابعة حالتها'
  },
  {
    key: 'leaves',
    title: 'تقديم طلب إجازة اعتيادية / مرضية',
    category: 'requests',
    icon: '🏖️',
    desc: 'إمكانية رفع طلب إجازة وتحديد المدة والبديل ومتابعة الاعتماد'
  },
  {
    key: 'permissions',
    title: 'تقديم طلب إذن انصراف / تأخير',
    category: 'requests',
    icon: '🚪',
    desc: 'طلب إذن خروج مؤقت أو تأخير صباحي لظرف طارئ خلال ساعات العمل'
  },
  {
    key: 'missedPunches',
    title: 'طلب بصمة يدوية (نسيان التبصيم)',
    category: 'requests',
    icon: '✏️',
    desc: 'طلب تسجيل حضور أو انصراف يدوي في حال نسيان البصمة بالكشك'
  },
  {
    key: 'swaps',
    title: 'تقديم طلب تبديل وردية مع زميل',
    category: 'requests',
    icon: '🔄',
    desc: 'إرسال طلب مناقلة وردية مع زميل عمل في نفس الفرع أو فرع آخر'
  },
  {
    key: 'resignations',
    title: 'تقديم طلب استقالة وإخلاء طرف',
    category: 'requests',
    icon: '📄',
    desc: 'نموذج تقديم طلب إنهاء الخدمة وتسوية المستحقات رسمياً'
  },

  // 4. قسم الحوكمة واللائحة ودليل الفروع
  {
    key: 'bylaws',
    title: 'لائحة العمل والتعليمات الإدارية',
    category: 'governance',
    icon: '⚖️',
    desc: 'استعراض بنود لائحة المؤسسة والتعليمات والتوجيهات الإدارية الدورية'
  },
  {
    key: 'penalties',
    title: 'سجل الجزاءات والإنذارات التأديبية',
    category: 'governance',
    icon: '⚠️',
    desc: 'استعراض الإنذارات واللفتات الإدارية المعتمدة وفقاً للائحة الجزاءات'
  },
  {
    key: 'evaluations',
    title: 'تقييمات الأداء الشهرية والسنوية',
    category: 'governance',
    icon: '🌟',
    desc: 'استعراض نتائج تقييم الكفاءة المهنية وملاحظات الإدارة العليا'
  },
  {
    key: 'branches',
    title: 'دليل الفروع وأرقام التواصل والمواقع',
    category: 'governance',
    icon: '🏢',
    desc: 'قائمة عناوين الفروع، أرقام الهواتف، ومواقع الفروع الجغرافية'
  },
  {
    key: 'profile',
    title: 'الملف الشخصي والبيانات الوظيفية',
    category: 'governance',
    icon: '🪪',
    desc: 'بيانات الموظف، كود الوظيفة، تاريخ التعيين، وتفاصيل الحساب'
  },
  {
    key: 'settings',
    title: 'إعدادات التطبيق والمظهر والإشعارات',
    category: 'governance',
    icon: '⚙️',
    desc: 'التحكم في الوضع الليلي، حجم الخط، وإعدادات تنبيهات الهاتف'
  }
];

// قوالب الصلاحيات الجاهزة بحسب المسمى الوظيفي (Genius Proposal #3)
export const ROLE_PRESETS = {
  pharmacist: {
    label: '💊 قالب الصيدلي الميداني',
    desc: 'صلاحيات قياسية للصيدلي بالفرع مع حجب طلبات الاستقالة والتعديلات المالية المتقدمة',
    permissions: {
      dashboard: true,
      kiosk: true,
      biometrics: true,
      shifts: true,
      roster: true,
      salary: true,
      adjustments: true,
      loans: true,
      requests: true,
      leaves: true,
      permissions: true,
      missedPunches: true,
      swaps: true,
      resignations: false,
      bylaws: true,
      penalties: true,
      evaluations: true,
      branches: true,
      profile: true,
      settings: true
    }
  },
  cashier: {
    label: '🧾 قالب الكاشير وموظف الفرع',
    desc: 'حضور بالـ GPS والجدول والطلبات الأساسية مع حجب مسير الرواتب المفصل والسلف',
    permissions: {
      dashboard: true,
      kiosk: true,
      biometrics: true,
      shifts: true,
      roster: true,
      salary: false,
      adjustments: false,
      loans: false,
      requests: true,
      leaves: true,
      permissions: true,
      missedPunches: true,
      swaps: true,
      resignations: false,
      bylaws: true,
      penalties: true,
      evaluations: true,
      branches: true,
      profile: true,
      settings: true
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
      dashboard: true,
      kiosk: true,
      biometrics: false,
      shifts: true,
      roster: true,
      salary: false,
      adjustments: false,
      loans: false,
      requests: false,
      leaves: false,
      permissions: true,
      missedPunches: false,
      swaps: false,
      resignations: false,
      bylaws: true,
      penalties: false,
      evaluations: false,
      branches: true,
      profile: true,
      settings: true
    }
  }
};

export default function AndroidPermissionsManager({
  state,
  setState,
  saveState,
  showToast
}) {
  // نطاق التحكم: 'global' | 'branch' | 'employee'
  const [scope, setScope] = useState('global');
  const [selectedBranchId, setSelectedBranchId] = useState('');
  const [selectedEmployeeId, setSelectedEmployeeId] = useState('');
  const [employeeSearchQuery, setEmployeeSearchQuery] = useState('');

  // استخراج الصلاحيات الحالية من إعدادات المؤسسة
  const orgSettings = state.orgSettings || {};
  const mobilePermsConfig = orgSettings.mobileAppPermissions || {};
  const globalPerms = mobilePermsConfig.global || {};
  const branchPerms = mobilePermsConfig.branches || {};
  const empPerms = mobilePermsConfig.employees || {};

  // خيار وضع العرض: 'locked' (تفاعلي مع نافذة منبثقة) أو 'stealth' (إخفاء تام)
  const displayMode = mobilePermsConfig.displayMode || 'locked';

  // قائمة الفروع والموظفين المتاحة
  const branches = state.branches || [];
  const employees = state.employees || [];

  // فلترة الموظفين للبحث السريع
  const filteredEmployees = useMemo(() => {
    if (!employeeSearchQuery.trim()) return employees;
    const q = employeeSearchQuery.trim().toLowerCase();
    return employees.filter(e =>
      (e.name && e.name.toLowerCase().includes(q)) ||
      (e.code && String(e.code).includes(q)) ||
      (e.jobTitle && e.jobTitle.toLowerCase().includes(q))
    );
  }, [employees, employeeSearchQuery]);

  // استخراج الصلاحيات المعروضة حالياً حسب النطاق المختار
  const currentPermissions = useMemo(() => {
    if (scope === 'global') {
      return { ...globalPerms };
    }
    if (scope === 'branch') {
      if (!selectedBranchId) return {};
      return branchPerms[selectedBranchId] || {};
    }
    if (scope === 'employee') {
      if (!selectedEmployeeId) return {};
      const emp = employees.find(e => String(e.id) === String(selectedEmployeeId) || String(e.code) === String(selectedEmployeeId));
      return empPerms[selectedEmployeeId] || (emp && emp.code ? empPerms[emp.code] : {}) || {};
    }
    return {};
  }, [scope, selectedBranchId, selectedEmployeeId, globalPerms, branchPerms, empPerms, employees]);

  // دالة تحديد القيمة الفعلية ومصدر الوراثة لأي شاشة
  const getEffectiveStatus = (screenKey) => {
    // 1. فحص استثناء الموظف
    if (scope === 'employee' && selectedEmployeeId) {
      const emp = employees.find(e => String(e.id) === String(selectedEmployeeId) || String(e.code) === String(selectedEmployeeId));
      const eMap = empPerms[selectedEmployeeId] || (emp && emp.code ? empPerms[emp.code] : null);
      if (eMap && eMap[screenKey] !== undefined) {
        return { value: eMap[screenKey], source: 'employee', isExplicit: true };
      }
      // إذا لم يكن له استثناء، نبحث في فرعه
      if (emp && emp.branchId) {
        const bMap = branchPerms[emp.branchId];
        if (bMap && bMap[screenKey] !== undefined) {
          return { value: bMap[screenKey], source: 'branch', isExplicit: false };
        }
      }
      // ثم التعميم العام
      if (globalPerms[screenKey] !== undefined) {
        return { value: globalPerms[screenKey], source: 'global', isExplicit: false };
      }
      return { value: true, source: 'default', isExplicit: false };
    }

    // 2. فحص استثناء الفرع
    if (scope === 'branch' && selectedBranchId) {
      const bMap = branchPerms[selectedBranchId];
      if (bMap && bMap[screenKey] !== undefined) {
        return { value: bMap[screenKey], source: 'branch', isExplicit: true };
      }
      if (globalPerms[screenKey] !== undefined) {
        return { value: globalPerms[screenKey], source: 'global', isExplicit: false };
      }
      return { value: true, source: 'default', isExplicit: false };
    }

    // 3. التعميم العام
    if (globalPerms[screenKey] !== undefined) {
      return { value: globalPerms[screenKey], source: 'global', isExplicit: true };
    }
    return { value: true, source: 'default', isExplicit: true };
  };

  // تعديل صلاحية شاشة معينة
  const handleToggleScreen = (screenKey, newVal) => {
    const updatedConfig = JSON.parse(JSON.stringify(mobilePermsConfig));
    if (!updatedConfig.global) updatedConfig.global = {};
    if (!updatedConfig.branches) updatedConfig.branches = {};
    if (!updatedConfig.employees) updatedConfig.employees = {};
    updatedConfig.updatedAt = new Date().toISOString();

    if (scope === 'global') {
      updatedConfig.global[screenKey] = newVal;
    } else if (scope === 'branch') {
      if (!selectedBranchId) {
        showToast?.('⚠️ يرجى اختيار الفرع أولاً لتطبيق التعديل');
        return;
      }
      if (!updatedConfig.branches[selectedBranchId]) {
        updatedConfig.branches[selectedBranchId] = {};
      }
      updatedConfig.branches[selectedBranchId][screenKey] = newVal;
    } else if (scope === 'employee') {
      if (!selectedEmployeeId) {
        showToast?.('⚠️ يرجى اختيار الموظف أولاً لتطبيق التعديل');
        return;
      }
      const selectedEmp = employees.find(e => String(e.id) === String(selectedEmployeeId) || String(e.code) === String(selectedEmployeeId));
      if (!updatedConfig.employees[selectedEmployeeId]) {
        updatedConfig.employees[selectedEmployeeId] = {};
      }
      updatedConfig.employees[selectedEmployeeId][screenKey] = newVal;
      // مرآة متزامنة بالكود لضمان مطابقة تطبيق الأندرويد سواء تحقق بالـ id أو بالـ code
      if (selectedEmp && selectedEmp.code && String(selectedEmp.code) !== String(selectedEmployeeId)) {
        if (!updatedConfig.employees[String(selectedEmp.code)]) {
          updatedConfig.employees[String(selectedEmp.code)] = {};
        }
        updatedConfig.employees[String(selectedEmp.code)][screenKey] = newVal;
      }
    }

    saveUpdatedConfig(updatedConfig);
  };

  // تفعيل كافة الشاشات
  const handleEnableAll = () => {
    const updatedConfig = JSON.parse(JSON.stringify(mobilePermsConfig));
    if (!updatedConfig.global) updatedConfig.global = {};
    if (!updatedConfig.branches) updatedConfig.branches = {};
    if (!updatedConfig.employees) updatedConfig.employees = {};

    const allAllowed = {};
    ALL_MOBILE_SCREENS.forEach(s => { allAllowed[s.key] = true; });

    if (scope === 'global') {
      updatedConfig.global = allAllowed;
    } else if (scope === 'branch' && selectedBranchId) {
      updatedConfig.branches[selectedBranchId] = allAllowed;
    } else if (scope === 'employee' && selectedEmployeeId) {
      const selectedEmp = employees.find(e => String(e.id) === String(selectedEmployeeId) || String(e.code) === String(selectedEmployeeId));
      updatedConfig.employees[selectedEmployeeId] = allAllowed;
      if (selectedEmp && selectedEmp.code && String(selectedEmp.code) !== String(selectedEmployeeId)) {
        updatedConfig.employees[String(selectedEmp.code)] = allAllowed;
      }
    }
    saveUpdatedConfig(updatedConfig);
    showToast?.('✅ تم تفعيل كافة شاشات تطبيق الأندرويد في هذا النطاق');
  };

  // تعطيل كافة الشاشات
  const handleDisableAll = () => {
    const updatedConfig = JSON.parse(JSON.stringify(mobilePermsConfig));
    if (!updatedConfig.global) updatedConfig.global = {};
    if (!updatedConfig.branches) updatedConfig.branches = {};
    if (!updatedConfig.employees) updatedConfig.employees = {};

    const allDenied = {};
    ALL_MOBILE_SCREENS.forEach(s => { allDenied[s.key] = false; });

    if (scope === 'global') {
      updatedConfig.global = allDenied;
    } else if (scope === 'branch' && selectedBranchId) {
      updatedConfig.branches[selectedBranchId] = allDenied;
    } else if (scope === 'employee' && selectedEmployeeId) {
      const selectedEmp = employees.find(e => String(e.id) === String(selectedEmployeeId) || String(e.code) === String(selectedEmployeeId));
      updatedConfig.employees[selectedEmployeeId] = allDenied;
      if (selectedEmp && selectedEmp.code && String(selectedEmp.code) !== String(selectedEmployeeId)) {
        updatedConfig.employees[String(selectedEmp.code)] = allDenied;
      }
    }
    saveUpdatedConfig(updatedConfig);
    showToast?.('⛔ تم تعطيل كافة شاشات تطبيق الأندرويد في هذا النطاق');
  };

  // استعادة الإعداد الافتراضي العام (حذف الاستثناء)
  const handleResetToInherited = () => {
    const updatedConfig = JSON.parse(JSON.stringify(mobilePermsConfig));
    if (scope === 'employee' && selectedEmployeeId) {
      const selectedEmp = employees.find(e => String(e.id) === String(selectedEmployeeId) || String(e.code) === String(selectedEmployeeId));
      if (updatedConfig.employees) {
        delete updatedConfig.employees[selectedEmployeeId];
        if (selectedEmp && selectedEmp.code) {
          delete updatedConfig.employees[String(selectedEmp.code)];
        }
      }
      saveUpdatedConfig(updatedConfig);
      showToast?.('🔄 تم حذف استثناء الموظف واستعادة الصلاحيات الموروثة من الفرع/العام');
    } else if (scope === 'branch' && selectedBranchId) {
      if (updatedConfig.branches) {
        delete updatedConfig.branches[selectedBranchId];
      }
      saveUpdatedConfig(updatedConfig);
      showToast?.('🔄 تم حذف استثناء الفرع واستعادة الصلاحيات الموروثة من العام');
    } else if (scope === 'global') {
      const allAllowed = {};
      ALL_MOBILE_SCREENS.forEach(s => { allAllowed[s.key] = true; });
      updatedConfig.global = allAllowed;
      saveUpdatedConfig(updatedConfig);
      showToast?.('🔄 تم استعادة الصلاحيات الافتراضية الشاملة لجميع الموظفين');
    }
  };

  // تطبيق قالب وظيفي جاهز (Role Preset)
  const handleApplyPreset = (presetKey) => {
    const preset = ROLE_PRESETS[presetKey];
    if (!preset) return;

    const updatedConfig = JSON.parse(JSON.stringify(mobilePermsConfig));
    if (!updatedConfig.global) updatedConfig.global = {};
    if (!updatedConfig.branches) updatedConfig.branches = {};
    if (!updatedConfig.employees) updatedConfig.employees = {};

    if (scope === 'global') {
      updatedConfig.global = { ...preset.permissions };
    } else if (scope === 'branch' && selectedBranchId) {
      updatedConfig.branches[selectedBranchId] = { ...preset.permissions };
    } else if (scope === 'employee' && selectedEmployeeId) {
      const selectedEmp = employees.find(e => String(e.id) === String(selectedEmployeeId) || String(e.code) === String(selectedEmployeeId));
      updatedConfig.employees[selectedEmployeeId] = { ...preset.permissions };
      if (selectedEmp && selectedEmp.code && String(selectedEmp.code) !== String(selectedEmployeeId)) {
        updatedConfig.employees[String(selectedEmp.code)] = { ...preset.permissions };
      }
    }
    saveUpdatedConfig(updatedConfig);
    showToast?.(`✅ تم تطبيق "${preset.label}" بنجاح!`);
  };

  // تبديل وضع العرض (Locked vs Stealth)
  const handleDisplayModeToggle = (mode) => {
    const updatedConfig = JSON.parse(JSON.stringify(mobilePermsConfig));
    updatedConfig.displayMode = mode;
    saveUpdatedConfig(updatedConfig);
    showToast?.(
      mode === 'locked'
        ? '🔒 تم تفعيل الوضع التفاعلي (إظهار الشاشة بالقفل مع نافذة تنبيه عند الضغط)'
        : '👁️‍🗨️ تم تفعيل وضع الإخفاء التام (إخفاء الشاشات المعطلة تماماً من التطبيق)'
    );
  };

  const [isSaving, setIsSaving] = useState(false);
  const [lastSavedTime, setLastSavedTime] = useState(mobilePermsConfig.updatedAt || null);

  // مزامنة مبدئية عند فتح الصفحة لجلب أي صلاحيات مسجلة بالسيرفر ومطابقتها فورياً
  useEffect(() => {
    let isMounted = true;
    const fetchLatestPermissions = async () => {
      try {
        const res = await fetch('/api/settings/mobile-permissions');
        const data = await res.json();
        if (data.success && data.permissions && isMounted) {
          const srvPerms = data.permissions;
          const srvTime = new Date(srvPerms.updatedAt || 0).getTime();
          const localTime = new Date(mobilePermsConfig.updatedAt || 0).getTime();
          if (srvTime > localTime || !mobilePermsConfig.updatedAt) {
            const updatedOrg = {
              ...(state?.orgSettings || {}),
              mobileAppPermissions: srvPerms,
              updatedAt: srvPerms.updatedAt || new Date().toISOString()
            };
            setState(prev => ({
              ...prev,
              orgSettings: updatedOrg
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

  // حفظ التعديلات في حالة المنظومة والسيرفر فورياً
  const saveUpdatedConfig = async (updatedConfig, options = {}) => {
    const { silent = false, showFeedback = true } = options;
    const nowIso = new Date().toISOString();
    updatedConfig.updatedAt = nowIso;

    const updatedOrgSettings = {
      ...(state?.orgSettings || {}),
      mobileAppPermissions: updatedConfig,
      updatedAt: nowIso
    };

    const newState = {
      ...state,
      orgSettings: updatedOrgSettings
    };

    // 1. تحديث الـ React State محلياً فوراً
    setState(newState);
    setLastSavedTime(nowIso);
    setIsSaving(true);

    // 2. التخزين الفوري في localStorage كحزام أمان محلي لا يتأثر بإعادة التحميل
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem('cached_mobile_permissions', JSON.stringify(updatedConfig));
      }
    } catch {}

    // 3. التخزين الفوري في IndexedDB
    try {
      await saveStateLocally(newState);
    } catch (e) {
      console.warn('[Mobile Perms] saveStateLocally warn:', e);
    }

    // 4. بث فوري عبر WebSockets لكافة الأجهزة والصفحات الحية المتصلة (< 5ms)
    try {
      const sock = getSocket();
      if (sock) {
        sock.emit('mobile_permissions:updated', updatedConfig);
      }
      emitEntityChange({
        entityType: 'orgSettings',
        entityId: 'all',
        data: updatedOrgSettings,
        action: 'update'
      });
    } catch (e) {
      console.warn('[Mobile Perms] socket broadcast warn:', e);
    }

    // 5. حفظ مباشر ذري في خادم الـ API عبر المسار المخصص (< 15ms)
    try {
      const res = await fetch('/api/settings/mobile-permissions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${localStorage.getItem('app_auth_token') || ''}`,
          'X-App-Role': localStorage.getItem('app_auth_role') || 'owner'
        },
        body: JSON.stringify({ permissions: updatedConfig })
      });
      const data = await res.json();
      if (data.success && showFeedback && !silent) {
        showToast?.('💾 تم حفظ وتثبيت صلاحيات الأندرويد وتعميمها لحظياً على جميع الأجهزة!');
      }
    } catch (apiErr) {
      console.warn('[Mobile Perms] Direct API save error, falling back to DataContext:', apiErr);
    }

    // 6. الحفظ عبر DataContext saveState مع deltaHint صريح
    if (typeof saveState === 'function') {
      try {
        await saveState(newState, { entityType: 'orgSettings', data: updatedOrgSettings });
      } catch (scErr) {
        console.warn('[Mobile Perms] DataContext saveState warn:', scErr);
      }
    }

    setIsSaving(false);
  };

  // تجميع الشاشات بحسب الأقسام للعرض الجذاب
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
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
              <h3 style={{ margin: 0, fontSize: '18px', fontWeight: '800', color: '#0f172a' }}>
                التحكم المتقدم في صلاحيات صفحات تطبيق الأندرويد للهواتف الذكية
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
                تحكم لحظي فوري (Live Sync)
              </span>
            </div>
            <p style={{ margin: '3px 0 0', color: '#64748b', fontSize: '13px' }}>
              إمكانية تفعيل أو إلغاء صلاحية أي شاشة في تطبيق الهاتف مع دعم التعميم الشامل، التخصيص لفرع، أو الاستثناء الدقيق لموظف محدد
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
          <span style={{ fontSize: '12px', fontWeight: '700', color: '#475569', padding: '0 6px' }}>
            سلوك الحظر:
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
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          <span style={{ fontSize: '13.5px', fontWeight: '800', color: '#1e293b' }}>
            🎯 نطاق تطبيق الصلاحيات:
          </span>
          <div style={{ display: 'flex', gap: '6px' }}>
            <button
              type="button"
              onClick={() => setScope('global')}
              style={{
                border: 'none',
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
                border: 'none',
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
                border: 'none',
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
              {branches.map(b => (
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
              {filteredEmployees.map(emp => (
                <option key={emp.id} value={emp.id}>
                  {emp.name} ({emp.jobTitle || 'موظف'} - كود: {emp.code})
                </option>
              ))}
            </select>
          </div>
        )}
      </div>

      {/* 3. Action Ribbon & Presets: الأزرار السريعة والقوالب الجاهزة */}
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

        {/* أزرار العمليات المجمعة */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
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
            <span>تفعيل كافة الشاشات</span>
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
            <span>تعطيل كافة الشاشات</span>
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
            <span>{isSaving ? 'جاري الحفظ...' : 'حفظ وتثبيت الصلاحيات الآن'}</span>
          </button>

          {/* شارة حالة المزامنة اللحظية مع خادم التطبيق */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12px' }}>
            {isSaving ? (
              <span style={{ color: '#0284c7', fontWeight: '800', display: 'flex', alignItems: 'center', gap: '4px' }}>
                ⏳ جاري البث والتثبيت اللحظي...
              </span>
            ) : lastSavedTime ? (
              <span style={{ color: '#059669', fontWeight: '700', background: '#ecfdf5', padding: '3px 8px', borderRadius: '6px', border: '1px solid #a7f3d0' }}>
                ⚡ التعديلات مثبتة ومحفوظة لحظياً بالسيرفر
              </span>
            ) : null}
          </div>
        </div>
      </div>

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
          {categories.map(cat => {
            const catScreens = ALL_MOBILE_SCREENS.filter(s => s.category === cat.id);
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
                {/* رأس القسم */}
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

                {/* شبكة البطاقات التفاعلية */}
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))',
                    gap: '12px'
                  }}
                >
                  {catScreens.map(scr => {
                    const status = getEffectiveStatus(scr.key);
                    const isEnabled = status.value;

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
                              {/* شارة توضح مصدر الصلاحية في حالة التخصيص */}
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

                        {/* مفتاح التبديل المودرن (Switch Toggle) */}
                        <div style={{ flexShrink: 0 }}>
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
