import React, { createContext, useContext, useState, useEffect } from 'react';
import { getValidAuthToken, apiLogin } from '../utils/apiClient';
import { subscribeToSessionRevocations, CLIENT_SESSION_ID } from '../utils/socketClient';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  // Theme Mode State ('light' | 'dark')
  const [themeMode, setThemeMode] = useState(() => {
    try { return localStorage.getItem('app-theme') || 'light'; } catch { return 'light'; }
  });

  useEffect(() => {
    try {
      document.documentElement.setAttribute('data-theme', themeMode);
      localStorage.setItem('app-theme', themeMode);
    } catch {}
  }, [themeMode]);

  // ضمان توفر توكن مصادقة سحابي صالح فور فتح التطبيق
  useEffect(() => {
    getValidAuthToken().catch(() => {});
  }, []);

  const toggleTheme = () => {
    setThemeMode((prev) => (prev === 'light' ? 'dark' : 'light'));
  };

  // Unified Role & Navigation States (with localStorage session restoration)
  const [authRole, setAuthRole] = useState(() => {
    try {
      const saved = localStorage.getItem('app_auth_role');
      if (saved && (['owner', 'admin', 'branch', 'employee', 'developer', 'pos'].includes(saved) || saved.startsWith('outstock_'))) {
        return saved;
      }
      if (localStorage.getItem('app_pos_authenticated') === 'true') return 'pos';
      if (localStorage.getItem('app_current_emp_user')) return 'employee';
      if (localStorage.getItem('app_current_branch')) return 'branch';
      if (localStorage.getItem('app_is_admin') === 'true') return 'admin';
      return 'none';
    } catch {
      return 'none';
    }
  });

  const [currentBranch, setCurrentBranch] = useState(() => {
    try {
      const saved = localStorage.getItem('app_current_branch') || localStorage.getItem('outstock_branch') || localStorage.getItem('app_pos_branch_data');
      return saved ? JSON.parse(saved) : null;
    } catch { return null; }
  });

  const [currentEmpUser, setCurrentEmpUser] = useState(() => {
    try {
      const saved = localStorage.getItem('app_current_emp_user') || localStorage.getItem('outstock_user');
      return saved ? JSON.parse(saved) : null;
    } catch { return null; }
  });

  const [activeNavTab, setActiveNavTab] = useState(() => {
    try {
      if (typeof window !== 'undefined' && window.location?.search) {
        const urlParams = new URLSearchParams(window.location.search);
        const tabParam = urlParams.get('tab');
        if (tabParam && tabParam !== 'kiosk') return tabParam;
      }
      const saved = localStorage.getItem('app_active_nav_tab');
      return saved && saved !== 'kiosk' ? saved : 'dashboard';
    } catch { return 'dashboard'; }
  });

  // مزامنة التبويب المباشر عند فتح روابط الإيميل التي تحتوي على ?tab=requests أو غيرها
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleCheckUrlTab = () => {
      try {
        const urlParams = new URLSearchParams(window.location.search);
        const tabParam = urlParams.get('tab');
        if (tabParam && tabParam !== 'kiosk') {
          setActiveNavTab(tabParam);
        }
      } catch {}
    };
    handleCheckUrlTab();
    window.addEventListener('popstate', handleCheckUrlTab);
    return () => window.removeEventListener('popstate', handleCheckUrlTab);
  }, []);

  const [activeSubTab, setActiveSubTab] = useState(() => {
    try { return localStorage.getItem('app_active_sub_tab') || 'cards'; } catch { return 'cards'; }
  });

  // Admin Auth State
  const [isAdminLoggedIn, setIsAdminLoggedIn] = useState(() => {
    try {
      const savedRole = localStorage.getItem('app_auth_role');
      const savedIsAdmin = localStorage.getItem('app_is_admin');
      return (
        savedRole === 'admin' ||
        savedRole === 'owner' ||
        savedIsAdmin === 'true' ||
        (typeof savedRole === 'string' && savedRole.startsWith('outstock_'))
      );
    } catch {
      return false;
    }
  });

  // Persist session slices to localStorage granularly (prevents heavy JSON serialization on tab switch)
  useEffect(() => {
    try {
      localStorage.setItem('app_auth_role', authRole);
      localStorage.setItem(
        'app_is_admin',
        (authRole === 'admin' || authRole === 'owner' || isAdminLoggedIn || (typeof authRole === 'string' && authRole.startsWith('outstock_')))
          ? 'true'
          : 'false'
      );
    } catch {}
  }, [authRole, isAdminLoggedIn]);

  useEffect(() => {
    try {
      if (currentBranch) localStorage.setItem('app_current_branch', JSON.stringify(currentBranch));
      else localStorage.removeItem('app_current_branch');
    } catch {}
  }, [currentBranch]);

  useEffect(() => {
    try {
      if (currentEmpUser) localStorage.setItem('app_current_emp_user', JSON.stringify(currentEmpUser));
      else localStorage.removeItem('app_current_emp_user');
    } catch {}
  }, [currentEmpUser]);

  useEffect(() => {
    try {
      localStorage.setItem('app_active_nav_tab', activeNavTab);
    } catch {}
  }, [activeNavTab]);

  useEffect(() => {
    try {
      localStorage.setItem('app_active_sub_tab', activeSubTab);
    } catch {}
  }, [activeSubTab]);

  // ── الاستماع اللحظي الفوري لأوامر إبطال وطرد الجلسات عبر WebSockets (< 10ms) ──
  useEffect(() => {
    const unsubscribe = subscribeToSessionRevocations((payload) => {
      if (!payload || !payload.role) return;
      const { role, targetId, targetCode, exceptClientId, reason } = payload;

      // إذا كان هذا التبويب/الجهاز هو المستثنى الصريح
      if (exceptClientId && exceptClientId === CLIENT_SESSION_ID) {
        return;
      }

      const activeRole = localStorage.getItem('app_auth_role') || authRole;

      // 1. طرد فوري للمالك
      if (role === 'owner') {
        const isOwnerActive =
          activeRole === 'owner' ||
          localStorage.getItem('app_owner_authenticated') === 'true' ||
          sessionStorage.getItem('app_owner_authenticated') === 'true' ||
          sessionStorage.getItem('app_settings_owner_tab_unlocked') === 'true';

        const isAdminActive =
          activeRole === 'admin' ||
          localStorage.getItem('app_is_admin') === 'true' ||
          isAdminLoggedIn;

        const shouldKick = isOwnerActive || (Boolean(payload.includeAdmin) && isAdminActive);

        if (shouldKick) {
          console.warn('🔒 [AuthContext] تم استلام أمر طرد فوري لجلسات المالك/الإدارة');
          handleLogout();
          setTimeout(() => {
            alert('🔒 تم إنهاء الجلسات أو تسجيل الخروج من حساب المالك. تم تسجيل الخروج فوراً لحماية الحساب.');
          }, 100);
          return;
        }
      }

      // 2. طرد فوري للأدمن
      if (role === 'admin') {
        const isAdminActive =
          activeRole === 'admin' ||
          localStorage.getItem('app_is_admin') === 'true' ||
          isAdminLoggedIn;

        if (isAdminActive) {
          console.warn('🔒 [AuthContext] تم استلام أمر طرد فوري لجلسات الأدمن');
          handleLogout();
          setTimeout(() => {
            alert('🔒 تم تغيير كلمة مرور حساب الإدارة (الأدمن) أو إنهاء جلسات الأدمن. تم تسجيل الخروج من هذا الجهاز.');
          }, 100);
          return;
        }
      }

      // 3. طرد فوري لمدير الفرع
      if (role === 'branch' && activeRole === 'branch') {
        const bSnapshotId = localStorage.getItem('app_branch_id_snapshot');
        const bCurrId = currentBranch?.id;
        const bCurrCode = currentBranch?.branchCode || currentBranch?.code;
        const isMatch = (targetId && (String(bSnapshotId) === String(targetId) || String(bCurrId) === String(targetId))) ||
                        (targetCode && (String(bCurrCode).toLowerCase() === String(targetCode).toLowerCase()));
        if (isMatch) {
          console.warn('🔒 [AuthContext] تم استلام أمر طرد فوري لحساب الفرع:', targetId || targetCode);
          handleLogout();
          setTimeout(() => {
            alert('🔒 تم تعديل كلمة مرور الفرع. تم تسجيل الخروج من هذا الجهاز.');
          }, 100);
          return;
        }
      }

      // 4. طرد فوري للموظف
      if (role === 'employee') {
        const eSnapshotId = localStorage.getItem('app_emp_id_snapshot');
        const eSnapshotCode = localStorage.getItem('app_emp_code_snapshot');
        const eCurrId = currentEmpUser?.id;
        const eCurrCode = currentEmpUser?.code;
        const isMatch = (targetId && (String(eSnapshotId) === String(targetId) || String(eCurrId) === String(targetId))) ||
                        (targetCode && (String(eSnapshotCode).toLowerCase() === String(targetCode).toLowerCase() || String(eCurrCode).toLowerCase() === String(targetCode).toLowerCase()));
        if (isMatch && activeRole !== 'admin' && activeRole !== 'owner') {
          console.warn('🔒 [AuthContext] تم استلام أمر طرد فوري لحساب الموظف:', targetId || targetCode);
          handleLogout();
          setTimeout(() => {
            alert('🔒 تم تعديل كلمة المرور أو إيقاف حساب الموظف. تم تسجيل الخروج فوراً.');
          }, 100);
          return;
        }
      }
    });

    return () => {
      unsubscribe?.();
    };
  }, [authRole, currentBranch, currentEmpUser, isAdminLoggedIn]);

  // التحقق من صحة الجلسة ومطابقتها لحالة البيانات الفعلية وإنهاء الجلسات عند تغيير كلمات المرور
  const validateSessionAgainstData = (latestState) => {
    if (!latestState) return;

    const savedRole = localStorage.getItem('app_auth_role') || authRole;

    // 0. فحص تغيير كلمة مرور المالك أو تقدم رقم الجلسة
    const isOwnerSession =
      savedRole === 'owner' ||
      ((localStorage.getItem('app_owner_authenticated') === 'true' ||
        sessionStorage.getItem('app_owner_authenticated') === 'true' ||
        sessionStorage.getItem('app_settings_owner_tab_unlocked') === 'true') &&
       !savedRole.startsWith('outstock_'));

    if (isOwnerSession) {
      const myOwnerPass = localStorage.getItem('app_owner_password_snapshot');
      const myOwnerUser = String(localStorage.getItem('app_owner_username_snapshot') || '').trim().toLowerCase();
      const myOwnerVer = Number(localStorage.getItem('app_owner_session_version') || 0);

      const systemOwners = Array.isArray(latestState?.orgSettings?.systemOwners) ? latestState.orgSettings.systemOwners : [];
      const matchedOwner = systemOwners.find(o => o && String(o.username || '').trim().toLowerCase() === myOwnerUser);

      // إذا كان المالك مسجلاً في systemOwners ولكن تم تعطيل حسابه من قبل الإدارة
      if (matchedOwner && matchedOwner.isActive === false) {
        console.warn('🔒 [AuthContext] تم تعطيل حساب المالك من قبل الإدارة العليا');
        handleLogout();
        return;
      }

      const srvOwnerPass = matchedOwner
        ? matchedOwner.password
        : (latestState?.orgSettings?.ownerPassword || '181013');

      const srvOwnerVer = Number(
        (matchedOwner?.sessionVersion !== undefined
          ? matchedOwner.sessionVersion
          : latestState?.orgSettings?.ownerSessionVersion) || 0
      );

      // إذا كانت نسخة الجلسة غير مسجلة محلياً، نسجلها تلقائياً بدلاً من الطرد الخاطئ
      if (myOwnerVer === 0 && srvOwnerVer > 0) {
        try { localStorage.setItem('app_owner_session_version', String(srvOwnerVer)); } catch {}
      } else if (
        (myOwnerPass && srvOwnerPass && myOwnerPass !== srvOwnerPass) ||
        (myOwnerVer > 0 && srvOwnerVer > 0 && srvOwnerVer > myOwnerVer)
      ) {
        // فحص أمان إضافي قبل الطرد: هل كلمة المرور المسجلة محلياً لا تزال تطابق إما كلمة المرور الأساسية أو كلمة مرور المالك النشط؟
        const isStillValidPassword =
          myOwnerPass === (latestState?.orgSettings?.ownerPassword || '181013') ||
          systemOwners.some(o => o && o.isActive !== false && String(o.username || '').trim().toLowerCase() === myOwnerUser && o.password === myOwnerPass);

        const isVersionStale = myOwnerVer > 0 && srvOwnerVer > 0 && srvOwnerVer > myOwnerVer;

        if (!isStillValidPassword || isVersionStale) {
          console.warn('🔒 [AuthContext] انتهاء جلسة المالك بسبب تغيير كلمة المرور أو تقدم رقم الجلسة بالسيرفر');
          handleLogout();
          return;
        }
      }
    }

    // 0.5 فحص تغيير كلمة مرور الأدمن أو تقدم رقم الجلسة
    const isAdminSession =
      (savedRole === 'admin' ||
       localStorage.getItem('app_is_admin') === 'true' ||
       isAdminLoggedIn) &&
      !savedRole.startsWith('outstock_');

    if (isAdminSession) {
      const myAdminPass = localStorage.getItem('app_admin_password_snapshot');
      const myAdminVer = Number(localStorage.getItem('app_admin_session_version') || 0);
      const srvAdminPass = latestState?.orgSettings?.adminPassword || latestState?.orgSettings?.adminPass;
      const srvAdminVer = Number(latestState?.orgSettings?.adminSessionVersion || 0);

      if (myAdminVer === 0 && srvAdminVer > 0) {
        try { localStorage.setItem('app_admin_session_version', String(srvAdminVer)); } catch {}
      } else if ((myAdminPass && srvAdminPass && myAdminPass !== srvAdminPass) ||
          (myAdminVer > 0 && srvAdminVer > 0 && srvAdminVer > myAdminVer)) {
        console.warn('🔒 [AuthContext] انتهاء جلسة الأدمن بسبب تقدم رقم الجلسة بالسيرفر');
        handleLogout();
        return;
      }
    }

    // 1. إذا كان الموظف المسجل غير موجود أو تم إيقاف حسابه أو إنهاء خدمته أو تغيير كلمة مروره
    if (currentEmpUser && latestState.employees && latestState.employees.length > 0) {
      const liveEmp = (latestState.employees || []).find(e => String(e.id) === String(currentEmpUser.id) || String(e.code) === String(currentEmpUser.code));
      if (liveEmp) {
        if (liveEmp.accountSuspended || liveEmp.status === 'معلق' || liveEmp.isTerminated || liveEmp.status === 'تم الاستقالة' || liveEmp.is_active === false) {
          handleLogout();
          return;
        }
        const myEmpPass = localStorage.getItem('app_emp_password_snapshot');
        const myEmpVer = Number(localStorage.getItem('app_emp_session_version') || 0);
        const srvEmpVer = Number(liveEmp.sessionVersion || 0);

        if (myEmpVer === 0 && srvEmpVer > 0) {
          try { localStorage.setItem('app_emp_session_version', String(srvEmpVer)); } catch {}
        } else if ((myEmpPass && liveEmp.password && myEmpPass !== liveEmp.password) ||
            (myEmpVer > 0 && srvEmpVer > 0 && srvEmpVer > myEmpVer)) {
          handleLogout();
          return;
        }
      }
    }

    // 2. إذا كان الفرع المسجل غير موجود في قائمة الفروع أو تم تغيير كلمة مروره
    if (currentBranch && latestState.branches && latestState.branches.length > 0) {
      const liveBranch = (latestState.branches || []).find(b => b && (String(b.id) === String(currentBranch?.id) || String(b.branchCode) === String(currentBranch?.branchCode)));
      if (liveBranch) {
        const myBranchPass = localStorage.getItem('app_branch_password_snapshot');
        const myBranchVer = Number(localStorage.getItem('app_branch_session_version') || 0);
        const srvBranchVer = Number(liveBranch.sessionVersion || 0);

        if (myBranchVer === 0 && srvBranchVer > 0) {
          try { localStorage.setItem('app_branch_session_version', String(srvBranchVer)); } catch {}
        } else if ((myBranchPass && liveBranch.password && myBranchPass !== liveBranch.password) ||
            (myBranchVer > 0 && srvBranchVer > 0 && srvBranchVer > myBranchVer)) {
          handleLogout();
          return;
        }
      }
    }
  };

  // Unified Login Handler
  const handleUnifiedLogin = (options = {}) => {
    const role = typeof options === 'string' ? options : (options.role || 'none');
    const user = options.user || null;
    const branch = options.branch || null;
    const redirectTab = options.redirectTab || (role === 'employee' ? 'portal' : role === 'branch' ? 'branch' : 'dashboard');
    const loginState = options.state || options.latestState || null;

    try {
      if (loginState?.orgSettings?.sessionInvalidationEpoch) {
        localStorage.setItem('last_known_session_epoch', String(loginState.orgSettings.sessionInvalidationEpoch));
      }
      if (loginState?._systemResetToken) {
        localStorage.setItem('last_known_reset_token', String(loginState._systemResetToken));
      }
      if (branch?.id) {
        localStorage.setItem('app_branch_id_snapshot', String(branch.id));
      }
      if (branch?.sessionVersion !== undefined) {
        localStorage.setItem('app_branch_session_version', String(branch.sessionVersion || 0));
      }
      if (branch?.password || branch?.managerPin) {
        localStorage.setItem('app_branch_password_snapshot', String(branch.password || branch.managerPin));
      }
      if (user?.sessionVersion !== undefined) {
        localStorage.setItem('app_emp_session_version', String(user.sessionVersion || 0));
      }
      if (user?.password) {
        localStorage.setItem('app_emp_password_snapshot', String(user.password));
      }
      if (user?.id) {
        localStorage.setItem('app_emp_id_snapshot', String(user.id));
      }
      if (user?.code) {
        localStorage.setItem('app_emp_code_snapshot', String(user.code));
      }
    } catch {}

    setAuthRole(role);
    if (role === 'owner') {
      setIsAdminLoggedIn(true);
      setCurrentBranch(null);
      setCurrentEmpUser(null);
      try {
        // Clear stale non-owner JWT (e.g. employee/branch) so owner sessions never carry a lower-role JWT
        const existingTok = localStorage.getItem('app_auth_token');
        if (existingTok && existingTok.includes('.')) {
          const parts = existingTok.split('.');
          if (parts.length === 3) {
            const payload = JSON.parse(atob(parts[1]));
            if (payload?.role && payload.role !== 'owner' && payload.role !== 'developer') {
              localStorage.removeItem('app_auth_token');
            }
          }
        }
        localStorage.setItem('app_auth_role', 'owner');
        localStorage.setItem('app_owner_authenticated', 'true');
        sessionStorage.setItem('app_owner_authenticated', 'true');
        if (user) {
          const ownerUser = user.username || 'saif';
          localStorage.setItem('app_owner_username_snapshot', ownerUser);
          sessionStorage.setItem('app_owner_username_snapshot', ownerUser);
          if (user.password) {
            localStorage.setItem('app_owner_password_snapshot', String(user.password));
          }
          if (user.sessionVersion !== undefined) {
            localStorage.setItem('app_owner_session_version', String(user.sessionVersion));
          }
          if (user.fullName || user.name) {
            localStorage.setItem('app_owner_display_name', user.fullName || user.name);
          }
          localStorage.setItem('app_current_owner', JSON.stringify({
            id: user.id || `owner_${ownerUser}`,
            username: ownerUser,
            name: user.fullName || user.name || 'مالك المنظومة',
            fullName: user.fullName || user.name || 'مالك المنظومة',
            isOwner: true,
            ...(user.password ? { password: user.password } : {})
          }));
        }
      } catch {}
    } else if (role === 'admin') {
      setIsAdminLoggedIn(true);
      setCurrentBranch(null);
      if (user) {
        setCurrentEmpUser(user);
        try { localStorage.setItem('app_current_emp_user', JSON.stringify(user)); } catch {}
      } else {
        setCurrentEmpUser(null);
        try { localStorage.removeItem('app_current_emp_user'); } catch {}
      }
      try {
        localStorage.setItem('app_auth_role', 'admin');
        localStorage.removeItem('app_owner_authenticated');
        sessionStorage.removeItem('app_owner_authenticated');
        sessionStorage.removeItem('app_settings_owner_tab_unlocked');
      } catch {}
    } else if (role === 'branch') {
      const resolvedBranch = branch || user;
      setIsAdminLoggedIn(false);
      setCurrentBranch(resolvedBranch);
      if (user) {
        setCurrentEmpUser(user);
        try { localStorage.setItem('app_current_emp_user', JSON.stringify(user)); } catch {}
      }
      try {
        localStorage.setItem('app_auth_role', 'branch');
        localStorage.setItem('app_is_admin', 'false');
        if (resolvedBranch) localStorage.setItem('app_current_branch', JSON.stringify(resolvedBranch));
        if (resolvedBranch?.id) localStorage.setItem('app_branch_id_snapshot', String(resolvedBranch.id));
        if (resolvedBranch?.password || resolvedBranch?.managerPin) {
          localStorage.setItem('app_branch_password_snapshot', String(resolvedBranch.password || resolvedBranch.managerPin));
        }
        localStorage.removeItem('app_owner_authenticated');
        sessionStorage.removeItem('app_owner_authenticated');
      } catch {}
    } else if (role === 'employee') {
      setIsAdminLoggedIn(false);
      setCurrentBranch(null);
      setCurrentEmpUser(user);
      try {
        localStorage.setItem('app_auth_role', 'employee');
        localStorage.setItem('app_is_admin', 'false');
        localStorage.removeItem('app_owner_authenticated');
        sessionStorage.removeItem('app_owner_authenticated');
      } catch {}
    } else if (role === 'developer') {
      setIsAdminLoggedIn(false);
      setCurrentBranch(null);
      setCurrentEmpUser(null);
      try {
        localStorage.setItem('app_auth_role', 'developer');
        localStorage.setItem('app_is_developer', 'true');
      } catch {}
    } else if (typeof role === 'string' && role.startsWith('outstock_')) {
      setIsAdminLoggedIn(true);
      const effectiveBranch = branch || user?.branch || user?.branchData || null;
      setCurrentBranch(effectiveBranch);
      setCurrentEmpUser(user || null);
      try {
        localStorage.setItem('app_auth_role', role);
        if (user) localStorage.setItem('outstock_user', JSON.stringify(user));
        if (effectiveBranch) localStorage.setItem('outstock_branch', JSON.stringify(effectiveBranch));
      } catch {}
    } else if (role === 'pos') {
      setIsAdminLoggedIn(false);
      const effectiveBranch = branch || user?.branch || null;
      setCurrentBranch(effectiveBranch);
      setCurrentEmpUser(user || null);
      try {
        localStorage.setItem('app_auth_role', 'pos');
        localStorage.setItem('app_pos_authenticated', 'true');
        if (user) {
          localStorage.setItem('app_pos_terminal', user.terminalCode || user.id);
          localStorage.setItem('app_pos_terminal_data', JSON.stringify(user));
        }
        if (effectiveBranch) {
          localStorage.setItem('app_pos_branch_id', effectiveBranch.id);
          localStorage.setItem('app_pos_branch_name', effectiveBranch.name || 'الفرع');
          localStorage.setItem('app_active_branch_id', effectiveBranch.id);
          localStorage.setItem('app_pos_branch_data', JSON.stringify(effectiveBranch));
          localStorage.setItem('app_current_branch', JSON.stringify(effectiveBranch));
        }
        localStorage.removeItem('app_owner_authenticated');
        sessionStorage.removeItem('app_owner_authenticated');
      } catch {}
    }
    setActiveNavTab(redirectTab);
  };

  // Employee Login
  const handleEmpLogin = (emp, passwordInput) => {
    if (!emp) return { success: false, message: 'الموظف غير موجود' };

    // فحص الإيقاف المؤقت وبصمة وحساب الموظف
    if (emp.accountSuspended || emp.biometricSuspended || emp.punchDisabled || emp.status === 'معلق') {
      const reason = emp.suspensionReason || 'إحالة فورية للتحقيق أو إيقاف مؤقت عن العمل لحين انتهاء التحقيق';
      return {
        success: false,
        message: `⛔ تم إيقاف بصمة وحساب الموظف مؤقتاً (${reason}). يرجى مراجعة إدارة الموارد البشرية.`
      };
    }

    // فحص إنهاء الخدمة
    if (emp.isTerminated || emp.status === 'تم الاستقالة' || emp.is_active === false) {
      return {
        success: false,
        message: `🚫 تم إنهاء خدمة هذا الموظف (${emp.terminationReason || 'استقالة أو إنهاء تعاقد'}) ولا يمكن تسجيل الدخول.`
      };
    }

    const cleanStr = (s) => String(s || '').replace(/[\u200B-\u200D\uFEFF\u200E\u200F\u00A0]/g, '').trim();
    const toStdDigits = (s) => cleanStr(s)
      .replace(/[٠-٩]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 1632 + 48))
      .replace(/[۰-۹]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 1776 + 48));

    const empPass = cleanStr(emp.password || '123');
    const inputPass = cleanStr(passwordInput);

    const isMatch = empPass === inputPass || toStdDigits(empPass) === toStdDigits(inputPass);
    if (!isMatch) {
      return { success: false, message: 'كلمة المرور غير صحيحة' };
    }

    try {
      localStorage.setItem('app_auth_role', 'employee');
      localStorage.setItem('app_emp_code_snapshot', String(emp.code || ''));
      localStorage.setItem('app_emp_id_snapshot', String(emp.id || ''));
      localStorage.setItem('app_emp_password_snapshot', String(passwordInput || '123'));
    } catch {}

    // استدعاء مصادقة السيرفر للحصول على JWT token رسمي للموظف فورياً
    apiLogin(emp.code || emp.id, passwordInput || '123', 'employee').then((res) => {
      if (res?.token) {
        try { localStorage.setItem('app_auth_token', res.token); } catch {}
      }
    }).catch((e) => {
      console.warn('[AuthContext] Silent employee token fetch notice:', e);
    });

    handleUnifiedLogin({ role: 'employee', user: emp, redirectTab: 'portal' });
    return { success: true };
  };

  // Logout Handler
  const handleLogout = () => {
    try {
      localStorage.removeItem('app_auth_role');
      localStorage.removeItem('app_current_branch');
      localStorage.removeItem('app_current_emp_user');
      localStorage.removeItem('app_is_admin');
      localStorage.removeItem('app_active_nav_tab');
      localStorage.removeItem('app_active_sub_tab');
      localStorage.removeItem('app_owner_authenticated');
      localStorage.removeItem('app_owner_password_snapshot');
      localStorage.removeItem('app_owner_session_version');
      localStorage.removeItem('app_admin_password_snapshot');
      localStorage.removeItem('app_admin_session_version');
      localStorage.removeItem('app_branch_password_snapshot');
      localStorage.removeItem('app_branch_id_snapshot');
      localStorage.removeItem('app_branch_session_version');
      localStorage.removeItem('app_emp_code_snapshot');
      localStorage.removeItem('app_emp_id_snapshot');
      localStorage.removeItem('app_emp_password_snapshot');
      localStorage.removeItem('app_emp_session_version');
      localStorage.removeItem('app_auth_token');
      localStorage.removeItem('pharmacy_owner_password');
      localStorage.removeItem('pharmacy_owner_username');
      localStorage.removeItem('outstock_token');
      localStorage.removeItem('outstock_user');
      localStorage.removeItem('app_pos_authenticated');
      localStorage.removeItem('app_pos_terminal');
      localStorage.removeItem('app_pos_terminal_data');
      localStorage.removeItem('app_pos_branch_id');
      localStorage.removeItem('app_pos_branch_name');
      localStorage.removeItem('app_pos_branch_data');
      localStorage.removeItem('app_tenant_storage_key');
      localStorage.removeItem('app_tenant_company_id');
      localStorage.removeItem('app_company_subscription');
      localStorage.removeItem('app_is_impersonating');
      localStorage.removeItem('app_impersonated_company');
      localStorage.removeItem('developer_token');
      localStorage.removeItem('developer_user');
      localStorage.removeItem('app_is_developer');
      localStorage.removeItem('app_dev_backup_token');
      sessionStorage.removeItem('app_owner_authenticated');
      sessionStorage.removeItem('app_settings_owner_tab_unlocked');
    } catch {}

    setAuthRole('none');
    setIsAdminLoggedIn(false);
    setCurrentBranch(null);
    setCurrentEmpUser(null);
    setActiveNavTab('dashboard');
  };

  const isOwner = authRole === 'owner' || (() => {
    try {
      return localStorage.getItem('app_auth_role') === 'owner';
    } catch {
      return false;
    }
  })();

  const value = {
    themeMode,
    setThemeMode,
    toggleTheme,
    authRole,
    setAuthRole,
    isOwner,
    currentBranch,
    setCurrentBranch,
    currentEmpUser,
    setCurrentEmpUser,
    activeNavTab,
    setActiveNavTab,
    activeSubTab,
    setActiveSubTab,
    isAdminLoggedIn,
    setIsAdminLoggedIn,
    handleUnifiedLogin,
    handleEmpLogin,
    handleLogout,
    validateSessionAgainstData
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}
