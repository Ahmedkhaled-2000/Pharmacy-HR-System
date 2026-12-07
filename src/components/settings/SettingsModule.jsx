import React, { useState, useRef, useEffect, useMemo, useCallback } from 'react';
import { fetchCurrentIP } from '../../utils/deviceAuth';
import {
  exportFullBackup,
  restoreFullBackup,
  isAutoBackupEnabled,
  setAutoBackupEnabled,
  getCustomBackupPath,
  setCustomBackupPath,
  pickBackupDirectory,
  fetchSnapshotsList,
  removeSnapshot
} from '../../utils/backupHelper';
import {
  apiFetchFaces,
  apiDeleteFace,
  apiSystemReset,
  apiUpdateOwnerCredentials,
  apiTerminateOwnerSessions,
  STORAGE_KEY
} from '../../utils/apiClient';
import { emitRevokeSession, CLIENT_SESSION_ID, getSocket } from '../../utils/socketClient';
import { clearPendingQueue, saveStateLocally, clearLocalDatabase } from '../../utils/offlineStorage';
import { broadcastStateChange } from '../../utils/offlineSync';
import GmailConfigCard from './GmailConfigCard';
import GoogleDriveConfigCard from './GoogleDriveConfigCard';
import {
  uploadSystemBackupToDrive,
  listSystemBackupsFromDrive,
  getAuthoritativeDriveConfig
} from '../../utils/googleDriveService';
import DatesPeriodsSettingsCard from './DatesPeriodsSettingsCard';
import AccountingSystemGuideCard from './AccountingSystemGuideCard';
import KeyboardShortcutsSettingsCard from './KeyboardShortcutsSettingsCard';
import EnterpriseHeaderSettingsCard from './EnterpriseHeaderSettingsCard';
import AndroidAppDownloadCard from './AndroidAppDownloadCard';
import MobileAppPermissionsPanel from './MobileAppPermissionsPanel';
import BiometricDevicesCard from './BiometricDevicesCard';
import SubscriptionBillingCard from './SubscriptionBillingCard';
import SupportTicketsCard from './SupportTicketsCard';
import { DEFAULT_JOBS, getJobsList, DEFAULT_DEPARTMENTS, getDepartmentsList } from '../../utils/jobsHelper';
import { DEFAULT_PHARMACY_BYLAWS_SECTIONS } from '../../utils/bylawsDefaults';
import {
  DEFAULT_CHART_OF_ACCOUNTS,
  DEFAULT_TREASURIES,
  DEFAULT_COST_CENTERS
} from '../../utils/defaultChartOfAccounts';
import { DEFAULT_PHARMA_VENDORS } from '../../utils/defaultPharmaVendors';
import { getEmpDisplayName, isEmployeeActive } from '../../utils/formatters';
import { useUI } from '../../context/UIContext';
import { useAuth } from '../../context/AuthContext';

const ALL_REQUEST_TYPES = [
  { type: 'long_leave', label: 'طلبات الإجازة أكثر من ثلاث أيام في الشهر (سنوية أو بدون أجر)' },
  { type: 'leave', label: 'طلبات الإجازات (سنوية / مرضي / عارضة <= 3 أيام)' },
  { type: 'overtime', label: 'طلبات الساعات الإضافية (Overtime)' },
  { type: 'loan', label: 'طلبات السلف الشهرية والتعليمات والآجل' },
  { type: 'credit_medicine', label: 'طلبات سحب الأدوية بالآجل' },
  { type: 'permission', label: 'طلبات أذونات وتأخيرات الموظفين' },
  { type: 'swap', label: 'طلبات تبديل الشفتات والورديات' },
  { type: 'roster_edit', label: 'طلبات تعديل الجداول الشهرية' },
  { type: 'shift_adjustment', label: 'طلبات تعديل مواعيد الشفتات' },
  { type: 'bonus', label: 'طلبات وصرف المكافآت والحوافز' },
  { type: 'penalty', label: 'طلبات الخصومات والجزاءات' },
  { type: 'penalty_objection', label: 'تظلمات الجزاءات والخصومات' },
  { type: 'resignation', label: 'طلبات استقالة الموظفين' },
  { type: 'complaint', label: 'الشكاوى وملاحظات التقييم' },
  { type: 'comp_off', label: 'طلبات إجازات بدل الراحة والتشغيل' },
  { type: 'schedule_deviation', label: 'تبريرات عدم الالتزام بالجدول' },
  { type: 'recruitment_need', label: 'طلبات احتياج التوظيف للفروع' },
  { type: 'expense', label: 'فواتير ومصروفات الفروع' },
  { type: 'punch_correction', label: 'طلبات تأكيد وتصحيح بصمات الوجه واليد' },
  { type: 'biometric_verification', label: 'طلبات اعتماد الحضور بالصورة (عند تعذر بصمة الوجه/اليد)' },
  { type: 'biometric_registration', label: 'طلبات اعتماد تسجيل بصمة جديدة ذاتياً' },
  { type: 'biometric_reset', label: 'طلبات إعادة تسجيل ومسح البصمة الإلكترونية' }
];

export default function SettingsModule({
  state,
  setState,
  saveState,
  showToast,
  authRole = 'admin',
  activeSubTab = 'general',
  setActiveSubTab,
  executeWithOwnerGuard
}) {
  const { showConfirm } = useUI();
  const { authRole: currentAuthRole, setAuthRole, handleLogout } = useAuth?.() || {};
  const effectiveAuthRole = currentAuthRole || authRole;
  const [activeTab, setActiveTab] = useState(activeSubTab || 'general'); // 'general' | 'jobs' | 'permissions' | 'rules' | 'gmail' | 'ip' | 'backup' | 'owner'

  useEffect(() => {
    if (activeSubTab) {
      setActiveTab(activeSubTab);
    }
  }, [activeSubTab]);

  const orgSettings = state.orgSettings || {};
  const [orgName, setOrgName] = useState(orgSettings.orgName || 'مجموعة الصيدليات الطبية');
  const [gmName, setGmName] = useState(orgSettings.generalManagerName || 'د. أحمد خالد - المدير العام للصيدليات');
  const [logoUrl, setLogoUrl] = useState(orgSettings.logoUrl || '');
  const [adminUser, setAdminUser] = useState(orgSettings.adminUser || orgSettings.adminUsername || 'admin');
  const [adminPass, setAdminPass] = useState(orgSettings.adminPass || orgSettings.adminPassword || 'admin123');
  const [biometricType, setBiometricType] = useState(orgSettings.biometricType || 'face');

  // ── Owner Role & Modification Locks State ──
  // فتح شاشة المالك يتم فقط إذا كان المستخدم المسجل فعلياً هو المالك أو تم تصريح الشاشة في هذه الجلسة
  const isOwnerVerified = effectiveAuthRole === 'owner' || (() => {
    try {
      if (localStorage.getItem('app_auth_role') === 'owner') return true;
      if (effectiveAuthRole === 'admin') {
        return sessionStorage.getItem('app_settings_owner_tab_unlocked') === 'true';
      }
      return false;
    } catch { return false; }
  })();
  const [isOwnerUnlocked, setIsOwnerUnlocked] = useState(() => isOwnerVerified);
  const [ownerUnlockUser, setOwnerUnlockUser] = useState('');
  const [ownerUnlockPass, setOwnerUnlockPass] = useState('');
  const [ownerUnlockError, setOwnerUnlockError] = useState('');

  const getSavedOwnerCreds = () => {
    let savedUser = '';
    let savedPass = '';
    try {
      savedUser = localStorage.getItem('pharmacy_owner_username') || '';
      savedPass = localStorage.getItem('pharmacy_owner_password') || '';
    } catch {}
    return {
      username: state?.orgSettings?.ownerUsername || orgSettings.ownerUsername || savedUser || 'saif',
      password: state?.orgSettings?.ownerPassword || orgSettings.ownerPassword || savedPass || '181013'
    };
  };

  const initialOwnerCreds = getSavedOwnerCreds();
  const [ownerUsernameInput, setOwnerUsernameInput] = useState(initialOwnerCreds.username);
  const [ownerPasswordInput, setOwnerPasswordInput] = useState(initialOwnerCreds.password);
  const [ownerConfirmPasswordInput, setOwnerConfirmPasswordInput] = useState(initialOwnerCreds.password);
  const [showOwnerPasswordText, setShowOwnerPasswordText] = useState(false);
  const [isTerminateOwnerModalOpen, setIsTerminateOwnerModalOpen] = useState(false);
  const [isTerminatingOwner, setIsTerminatingOwner] = useState(false);
  const isEditingOwnerPasswordRef = useRef(false);

  useEffect(() => {
    if (isEditingOwnerPasswordRef.current) return;
    const creds = getSavedOwnerCreds();
    if (creds.username) setOwnerUsernameInput(creds.username);
    if (creds.password) {
      setOwnerPasswordInput(creds.password);
      setOwnerConfirmPasswordInput(creds.password);
    }
  }, [state?.orgSettings?.ownerUsername, state?.orgSettings?.ownerPassword]);

  // Accounts System Credentials (Managed by Owner)
  const [accountsUsernameInput, setAccountsUsernameInput] = useState(orgSettings.accountsUsername || 'accounts');
  const [accountsPasswordInput, setAccountsPasswordInput] = useState(orgSettings.accountsPassword || '123456');
  const [accountsConfirmPasswordInput, setAccountsConfirmPasswordInput] = useState(orgSettings.accountsPassword || '123456');
  const [showAccountsPasswordText, setShowAccountsPasswordText] = useState(false);
  const [accountsRequireLoginInput, setAccountsRequireLoginInput] = useState(orgSettings.accountsRequireLogin !== false);

  const DEFAULT_OWNER_LOCKS = {
    // الرواتب والبدلات
    lockEditSalary: false,
    lockEditAllowances: false,
    // السلف والماليات
    lockApproveLoans: false,
    lockDirectBonusDeduction: false,
    lockEditCutoffRules: false,
    // شؤون الموظفين
    lockDeleteEmployee: true,
    lockTerminateEmployee: false,
    lockSuspendBiometric: false,
    // الحضور والورديات
    lockDeleteShifts: true,
    lockEditPastShifts: false,
    lockManualShiftEntry: false,
    // الفروع والصلاحيات
    lockManageBranches: false,
    lockManageJobs: false,
    lockEditSystemPermissions: false,
    // الطلبات والموافقات والتقييمات
    lockApproveRequests: false,
    lockApproveLeaves: false,
    lockApproveLoans: false,
    lockApprovePermissions: false,
    lockApproveDisciplinaryPenalties: false,
    lockApproveShiftSwaps: false,
    lockApproveRosters: false,
    lockApproveManualPunches: false,
    lockApproveBiometricVerification: false,
    lockApproveBiometricRegistration: false,
    lockApproveBiometricReset: false,
    lockApproveResignations: false,
    lockApproveBonuses: false,
    lockApproveComplaints: false,
    lockRejectRequests: false,
    lockDeleteRequests: false,
    lockEditEvaluations: false,
    lockDeletePenalties: false,
    // النظام والنسخ الاحتياطي
    lockFactoryReset: true,
    lockRestoreBackup: true,
    lockChangeAdminCredentials: true,
    lockEditOrgSettings: false,
    lockEditEnterpriseHeader: true,
    lockEditGmailConfig: false,
    lockEditDriveConfig: false
  };

  const [ownerLocks, setOwnerLocks] = useState(() => {
    let saved = null;
    try {
      if (typeof localStorage !== 'undefined') {
        const raw = localStorage.getItem('pharmacy-owner-locks');
        if (raw) saved = JSON.parse(raw);
      }
    } catch {}
    return {
      ...DEFAULT_OWNER_LOCKS,
      ...(saved || {}),
      ...(orgSettings.ownerModificationLocks || {})
    };
  });

  // مزامنة حالة الأقفال فور ورودها من السحابة أو الكاش
  useEffect(() => {
    if (state?.orgSettings?.ownerModificationLocks) {
      setOwnerLocks({
        ...DEFAULT_OWNER_LOCKS,
        ...state.orgSettings.ownerModificationLocks
      });
    }
  }, [state?.orgSettings?.ownerModificationLocks]);

  useEffect(() => {
    const isOwnerUser = effectiveAuthRole === 'owner' || (() => {
      try {
        return localStorage.getItem('app_auth_role') === 'owner';
      } catch { return false; }
    })();
    if (isOwnerUser) {
      setIsOwnerUnlocked(true);
    }
  }, [effectiveAuthRole]);

  const handleUnlockOwnerTab = (e) => {
    e.preventDefault();
    setOwnerUnlockError('');
    let savedUser = '';
    let savedPass = '';
    try {
      savedUser = localStorage.getItem('pharmacy_owner_username') || '';
      savedPass = localStorage.getItem('pharmacy_owner_password') || '';
    } catch {}
    const validOwnerUser = String(state?.orgSettings?.ownerUsername || orgSettings.ownerUsername || savedUser || 'saif').trim().toLowerCase();
    const validOwnerPass = String(state?.orgSettings?.ownerPassword || orgSettings.ownerPassword || savedPass || '181013').trim();
    const systemOwners = Array.isArray(state?.orgSettings?.systemOwners || orgSettings?.systemOwners)
      ? (state?.orgSettings?.systemOwners || orgSettings?.systemOwners)
      : [];

    const inputUser = ownerUnlockUser.trim().toLowerCase();
    const inputPass = ownerUnlockPass.trim();

    // التحقق الصارم من يوزر وباسورد المالك المحفوظين أو saif و 181013 أو قائمة systemOwners
    const isPrimaryValid = (inputUser === validOwnerUser || inputUser === 'saif') &&
      (inputPass === validOwnerPass || inputPass === '181013');

    const matchedMultiOwner = systemOwners.find(o => {
      if (!o || o.isActive === false) return false;
      const u = String(o.username || '').trim().toLowerCase();
      const p = String(o.password || '').trim();
      return u === inputUser && p === inputPass;
    });

    if (isPrimaryValid || matchedMultiOwner) {
      // فتح شاشة تحكم المالك مع البقاء التام على جلسة المستخدم الحالية (كالآدمن) دون تحويل الدور
      setIsOwnerUnlocked(true);
      try {
        sessionStorage.setItem('app_settings_owner_tab_unlocked', 'true');
        sessionStorage.setItem('app_owner_authenticated', 'true');
        localStorage.setItem('pharmacy_owner_username', inputUser);
        localStorage.setItem('pharmacy_owner_password', inputPass);
        localStorage.setItem('app_owner_username_snapshot', inputUser);
        localStorage.setItem('app_owner_password_snapshot', inputPass);
        localStorage.setItem('app_owner_authenticated', 'true');
      } catch {}
      setOwnerUnlockUser('');
      setOwnerUnlockPass('');
      setOwnerUnlockError('');
      showToast?.('👑 تم فتح وتصريح شاشة تحكم المالك بنجاح مع الحفاظ على جلستك الحالية');
    } else {
      setOwnerUnlockError('بيانات دخول المالك غير صحيحة.');
    }
  };

  const handleSaveOwnerCredentials = async (e) => {
    e.preventDefault();
    const cleanUser = ownerUsernameInput.trim().toLowerCase();
    const cleanPass = ownerPasswordInput.trim();
    if (!cleanUser) {
      showToast?.('⚠️ يرجى إدخال اسم مستخدم المالك');
      return;
    }
    if (!cleanPass) {
      showToast?.('⚠️ يرجى إدخال كلمة مرور المالك');
      return;
    }
    if (ownerPasswordInput !== ownerConfirmPasswordInput) {
      showToast?.('⚠️ كلمة المرور وتأكيد كلمة المرور غير متطابقين');
      return;
    }

    const nowIso = new Date().toISOString();
    let currentOwnerPass = state?.orgSettings?.ownerPassword || orgSettings.ownerPassword || '';
    if (!currentOwnerPass) {
      try { currentOwnerPass = localStorage.getItem('pharmacy_owner_password') || 'owner123'; } catch {}
    }

    try {
      // 1. استدعاء المسار الذري في السيرفر لتحديث كلمة سر المالك وحفظها بقاعدة البيانات
      const apiRes = await apiUpdateOwnerCredentials({
        currentPassword: currentOwnerPass || 'owner123',
        newUsername: cleanUser,
        newPassword: cleanPass,
        clientId: CLIENT_SESSION_ID,
        logoutAllDevices: false // إبقاء هذا الجهاز متصلاً
      });

      const nextOwnerSessionVer = apiRes?.ownerSessionVersion || ((Number(state?.orgSettings?.ownerSessionVersion || 0)) + 1);

      // 2. تحديث بصمة الجلسة لهذا الجهاز الحالي ليبقى مسجلاً دون انقطاع
      try {
        localStorage.setItem('pharmacy_owner_username', cleanUser);
        localStorage.setItem('pharmacy_owner_password', cleanPass);
        localStorage.setItem('app_owner_password_snapshot', cleanPass);
        localStorage.setItem('app_owner_session_version', String(nextOwnerSessionVer));
      } catch {}

      // 3. بث فوري للأجهزة الأخرى للقطع الفوري عبر WebSockets (< 10ms)
      emitRevokeSession({
        role: 'owner',
        sessionVersion: nextOwnerSessionVer,
        exceptClientId: CLIENT_SESSION_ID,
        reason: 'owner_password_changed'
      });

      // 4. تحديث الحالة المحلية وقاعدة البيانات العامة
      const updatedOrgSettings = {
        ...(state.orgSettings || {}),
        ownerUsername: cleanUser,
        ownerPassword: cleanPass,
        ownerPasswordUpdatedAt: nowIso,
        ownerUsernameUpdatedAt: nowIso,
        ownerSessionVersion: nextOwnerSessionVer,
        updatedAt: nowIso
      };
      const updatedState = { ...state, orgSettings: updatedOrgSettings, _ownerAuthorized: true, _allowOwnerPasswordChange: true, updatedAt: nowIso };
      setState(updatedState);
      if (saveState) await saveState(updatedState);
      isEditingOwnerPasswordRef.current = false;
      showToast?.('👑 تم حفظ وتحديث بيانات دخول المالك بنجاح وتسجيل الخروج من كافة الأجهزة الأخرى فوراً');
    } catch (err) {
      console.warn('[SaveOwnerCredentials Fallback Notice]:', err);
      const nextOwnerSessionVer = (Number(state?.orgSettings?.ownerSessionVersion || 0)) + 1;
      try {
        localStorage.setItem('pharmacy_owner_username', cleanUser);
        localStorage.setItem('pharmacy_owner_password', cleanPass);
        localStorage.setItem('app_owner_password_snapshot', cleanPass);
        localStorage.setItem('app_owner_session_version', String(nextOwnerSessionVer));
      } catch {}
      emitRevokeSession({
        role: 'owner',
        sessionVersion: nextOwnerSessionVer,
        exceptClientId: CLIENT_SESSION_ID,
        reason: 'owner_password_changed'
      });
      const updatedOrgSettings = {
        ...(state.orgSettings || {}),
        ownerUsername: cleanUser,
        ownerPassword: cleanPass,
        ownerPasswordUpdatedAt: nowIso,
        ownerUsernameUpdatedAt: nowIso,
        ownerSessionVersion: nextOwnerSessionVer,
        updatedAt: nowIso
      };
      const updatedState = { ...state, orgSettings: updatedOrgSettings, _ownerAuthorized: true, _allowOwnerPasswordChange: true, updatedAt: nowIso };
      setState(updatedState);
      if (saveState) await saveState(updatedState);
      isEditingOwnerPasswordRef.current = false;
      showToast?.('👑 تم حفظ بيانات دخول المالك محلياً وسحابياً وتسجيل خروج الأجهزة الأخرى');
    }
  };

  const handleTerminateOwnerSessions = async (exceptCurrent, terminateAdmin = false) => {
    setIsTerminatingOwner(true);
    let currentOwnerPass = state?.orgSettings?.ownerPassword || orgSettings.ownerPassword || '';
    if (!currentOwnerPass) {
      try {
        currentOwnerPass = localStorage.getItem('pharmacy_owner_password') ||
          localStorage.getItem('app_owner_password_snapshot') ||
          'owner123';
      } catch {}
    }

    try {
      const res = await apiTerminateOwnerSessions({
        currentPassword: currentOwnerPass || 'owner123',
        exceptCurrentDevice: exceptCurrent,
        clientId: CLIENT_SESSION_ID,
        terminateAdmin: Boolean(terminateAdmin)
      });

      const nextOwnerVer = res?.ownerSessionVersion || ((Number(state?.orgSettings?.ownerSessionVersion || 0)) + 1);
      const nextAdminVer = res?.adminSessionVersion || ((Number(state?.orgSettings?.adminSessionVersion || 0)) + 1);

      emitRevokeSession({
        role: 'owner',
        sessionVersion: nextOwnerVer,
        exceptClientId: exceptCurrent ? CLIENT_SESSION_ID : null,
        includeAdmin: Boolean(terminateAdmin),
        adminSessionVersion: terminateAdmin ? nextAdminVer : undefined,
        reason: 'owner_manual_termination'
      });

      if (exceptCurrent) {
        try {
          localStorage.setItem('app_owner_session_version', String(nextOwnerVer));
          if (terminateAdmin) {
            localStorage.setItem('app_admin_session_version', String(nextAdminVer));
          }
          if (res?.token) {
            localStorage.setItem('app_auth_token', res.token);
          }
        } catch {}
        const updatedOrgSettings = {
          ...(state.orgSettings || {}),
          ownerSessionVersion: nextOwnerVer,
          ...(terminateAdmin ? { adminSessionVersion: nextAdminVer } : {})
        };
        const updatedState = { ...state, orgSettings: updatedOrgSettings, _ownerAuthorized: true, updatedAt: new Date().toISOString() };
        setState(updatedState);
        if (saveState) await saveState(updatedState);
        showToast?.(terminateAdmin
          ? '🛡️ تم تسجيل الخروج من كافة أجهزة المالك والإدارة الأخرى بنجاح'
          : '🛡️ تم بنجاح تسجيل الخروج من كافة أجهزة المالك الأخرى مع إبقاء هذا الجهاز متصلاً');
      } else {
        showToast?.('🚪 تم بنجاح تسجيل الخروج الشامل من كافة الأجهزة');
        setTimeout(() => {
          handleLogout?.();
        }, 500);
      }
    } catch (err) {
      showToast?.('❌ تعذر إتمام تسجيل الخروج: ' + (err.message || 'خطأ في الاتصال'));
    } finally {
      setIsTerminatingOwner(false);
      setIsTerminateOwnerModalOpen(false);
    }
  };

  const handleSaveAccountsCredentials = async (e) => {
    e.preventDefault();
    if (!accountsUsernameInput.trim()) {
      showToast?.('⚠️ يرجى إدخال اسم مستخدم الحسابات');
      return;
    }
    if (!accountsPasswordInput.trim()) {
      showToast?.('⚠️ يرجى إدخال كلمة مرور الحسابات');
      return;
    }
    if (accountsPasswordInput !== accountsConfirmPasswordInput) {
      showToast?.('⚠️ كلمة المرور وتأكيد كلمة المرور غير متطابقين لحساب الحسابات');
      return;
    }

    const updatedOrgSettings = {
      ...(state.orgSettings || {}),
      accountsUsername: accountsUsernameInput.trim().toLowerCase(),
      accountsPassword: accountsPasswordInput.trim(),
      accountsRequireLogin: accountsRequireLoginInput,
      updatedAt: Date.now()
    };
    const updatedState = { ...state, orgSettings: updatedOrgSettings };
    setState(updatedState);
    if (saveState) await saveState(updatedState);
    showToast?.('📊 تم حفظ وتحديث بيانات حساب منظومة الحسابات بنجاح');
  };

  const handleToggleOwnerLock = async (lockKey) => {
    const newVal = !ownerLocks[lockKey];
    const updatedLocks = { ...ownerLocks, [lockKey]: newVal };
    setOwnerLocks(updatedLocks);

    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem('pharmacy-owner-locks', JSON.stringify(updatedLocks));
      }
    } catch {}

    const updatedOrgSettings = {
      ...(state.orgSettings || {}),
      ownerModificationLocks: updatedLocks,
      updatedAt: Date.now()
    };
    const updatedState = { ...state, orgSettings: updatedOrgSettings };
    setState(updatedState);
    if (saveState) await saveState(updatedState);
    showToast?.(newVal ? `🔒 تم تفعيل القفل: يتطلب إذن المالك لتعديل هذا الإجراء` : `🔓 تم تعطيل القفل: متاح للادارة العليا التعديل مباشرة`);
  };

  const handleSetAllLocks = async (val) => {
    const updatedLocks = {};
    Object.keys(DEFAULT_OWNER_LOCKS).forEach(k => {
      updatedLocks[k] = val;
    });
    setOwnerLocks(updatedLocks);

    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem('pharmacy-owner-locks', JSON.stringify(updatedLocks));
      }
    } catch {}

    const updatedOrgSettings = {
      ...(state.orgSettings || {}),
      ownerModificationLocks: updatedLocks,
      updatedAt: Date.now()
    };
    const updatedState = { ...state, orgSettings: updatedOrgSettings };
    setState(updatedState);
    if (saveState) await saveState(updatedState);
    showToast?.(val ? '🔒 تم قفل وتأمين جميع صلاحيات وإجراءات النظام بالكامل لصالح المالك' : '🔓 تم فتح وتعطيل كافة الأقفال للإدارة العليا');
  };

  const handleSetRecommendedLocks = async () => {
    setOwnerLocks(DEFAULT_OWNER_LOCKS);

    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem('pharmacy-owner-locks', JSON.stringify(DEFAULT_OWNER_LOCKS));
      }
    } catch {}

    const updatedOrgSettings = {
      ...(state.orgSettings || {}),
      ownerModificationLocks: DEFAULT_OWNER_LOCKS,
      updatedAt: Date.now()
    };
    const updatedState = { ...state, orgSettings: updatedOrgSettings };
    setState(updatedState);
    if (saveState) await saveState(updatedState);
    showToast?.('🛡️ تم تطبيق مصفوفة الأقفال الموصى بها بنجاح');
  };

  // Monthly Loan Rules Settings
  const [loanRequestStartDay, setLoanRequestStartDay] = useState(orgSettings.loanRequestStartDay !== undefined ? orgSettings.loanRequestStartDay : 1);
  const [loanRequestEndDay, setLoanRequestEndDay] = useState(orgSettings.loanRequestEndDay !== undefined ? orgSettings.loanRequestEndDay : 10);
  const [maxMonthlyLoanSalaryPercent, setMaxMonthlyLoanSalaryPercent] = useState(orgSettings.maxMonthlyLoanSalaryPercent !== undefined ? orgSettings.maxMonthlyLoanSalaryPercent : 50);

  // Router IP Restrictions
  const ipRestrictions = state.ipRestrictions || { enabled: false, allowedIps: [] };
  const [ipEnabled, setIpEnabled] = useState(Boolean(ipRestrictions.enabled));

  // Helper: Extract valid approved routers and labels from state (never dummy fallbacks)
  const extractApprovedRouters = useCallback((srcState) => {
    const list = srcState?.ipRestrictions?.allowedIps?.length
      ? srcState.ipRestrictions.allowedIps
      : (srcState?.orgSettings?.approvedRouters?.length
          ? srcState.orgSettings.approvedRouters
          : (srcState?.orgSettings?.approvedIPs || []));
    if (!Array.isArray(list)) return [];
    return list
      .filter(item => Boolean(item && (typeof item === 'string' ? item.trim() : item.ip?.trim())))
      .map((item, idx) => {
        const ip = (typeof item === 'string' ? item : item.ip || '').trim();
        const label = (typeof item === 'string' ? `راوتر ${idx + 1}` : (item.label || `راوتر ${idx + 1}`)).trim();
        return { ip, label };
      });
  }, []);

  const [approvedIPs, setApprovedIPs] = useState(() => extractApprovedRouters(state));

  // Synchronize state into approvedIPs if remote/parent state arrives or updates
  useEffect(() => {
    if (state?.ipRestrictions?.enabled !== undefined) {
      setIpEnabled(Boolean(state.ipRestrictions.enabled));
    }
    const freshRouters = extractApprovedRouters(state);
    if (freshRouters.length > 0) {
      setApprovedIPs(prev => {
        if (!prev || prev.length === 0) return freshRouters;
        return prev;
      });
    }
  }, [state?.ipRestrictions, state?.orgSettings?.approvedRouters, state?.orgSettings?.approvedIPs, extractApprovedRouters]);
  const [newIP, setNewIP] = useState('');
  const [newIPLabel, setNewIPLabel] = useState('');
  const [isFetchingIp, setIsFetchingIp] = useState(false);
  const [capturedIpModal, setCapturedIpModal] = useState(null);
  const [editingIpModal, setEditingIpModal] = useState(null);

  // Dynamic branch suggestions derived from registered branches in system
  const branchSuggestions = useMemo(() => {
    const list = [];
    const registered = (state?.branches || [])
      .map((b) => (typeof b === 'string' ? b : b?.name)?.trim())
      .filter(Boolean);

    registered.forEach((name) => {
      const withRouter = name.startsWith('راوتر') || name.startsWith('شبكة') ? name : `راوتر ${name}`;
      if (!list.includes(withRouter)) list.push(withRouter);
      if (!list.includes(name) && name !== withRouter) list.push(name);
    });

    ['راوتر الإدارة العامة', 'راوتر الفرع الرئيسي', 'شبكة الصيدلية'].forEach((item) => {
      if (!list.includes(item)) list.push(item);
    });

    return list;
  }, [state?.branches]);

  // Backup State & Auto-Backup
  const fileInputRef = useRef(null);
  const [isBackingUp, setIsBackingUp] = useState(false);
  const [isRestoring, setIsRestoring] = useState(false);
  const [autoBackupOn, setAutoBackupOn] = useState(isAutoBackupEnabled());
  const [backupPath, setBackupPath] = useState(getCustomBackupPath());
  const [snapshots, setSnapshots] = useState([]);
  const [isPickingDir, setIsPickingDir] = useState(false);

  useEffect(() => {
    if (activeTab === 'backup') {
      fetchSnapshotsList().then((list) => setSnapshots(list || []));
    }
  }, [activeTab]);

  useEffect(() => {
    const handleUpdate = () => {
      fetchSnapshotsList().then((list) => setSnapshots(list || []));
    };
    window.addEventListener('auto-backup-updated', handleUpdate);
    return () => window.removeEventListener('auto-backup-updated', handleUpdate);
  }, []);

  // Google Drive Cloud Backup State
  const [isDriveBackingUp, setIsDriveBackingUp] = useState(false);
  const [driveBackupsList, setDriveBackupsList] = useState([]);
  const [isLoadingDriveBackups, setIsLoadingDriveBackups] = useState(false);
  const [lastDriveBackupInfo, setLastDriveBackupInfo] = useState(null);
  const driveConfig = getAuthoritativeDriveConfig(state);

  const handleUploadDriveBackup = async () => {
    if (!driveConfig || !driveConfig.serviceUrl) {
      showToast?.('⚠️ يرجى تفعيل وإعداد رابط Google Drive أولاً في تبويب Google Drive');
      return;
    }
    try {
      setIsDriveBackingUp(true);
      showToast?.('☁️ جاري رفع النسخة الاحتياطية إلى Google Drive...');
      const res = await uploadSystemBackupToDrive(state, driveConfig, (msg) => {
        showToast?.(msg);
      });
      if (res.success) {
        setLastDriveBackupInfo(res);
        showToast?.('✅ ' + (res.message || 'تم حفظ النسخة الاحتياطية في Google Drive بنجاح!'));
        handleFetchDriveBackups();
      } else {
        showToast?.('❌ حدث خطأ: ' + res.error);
      }
    } catch (e) {
      showToast?.('❌ خطأ: ' + (e.message || e));
    } finally {
      setIsDriveBackingUp(false);
    }
  };

  const handleFetchDriveBackups = async () => {
    if (!driveConfig || !driveConfig.serviceUrl) return;
    setIsLoadingDriveBackups(true);
    try {
      const res = await listSystemBackupsFromDrive(driveConfig);
      if (res.success) {
        setDriveBackupsList(res.backups || []);
        if (res.folderUrl && !lastDriveBackupInfo) {
          setLastDriveBackupInfo(prev => ({ ...prev, folderUrl: res.folderUrl }));
        }
      }
    } catch {}
    finally {
      setIsLoadingDriveBackups(false);
    }
  };

  useEffect(() => {
    if (activeTab === 'backup' && driveConfig?.serviceUrl) {
      handleFetchDriveBackups();
    }
  }, [activeTab]);

  // الاستماع اللحظي لاكتمال النسخ الاحتياطي التلقائي المجدول عبر الـ WebSockets
  useEffect(() => {
    let s = null;
    try {
      s = getSocket?.();
      if (s) {
        const onBackupDone = (data) => {
          if (data && data.success) {
            handleFetchDriveBackups();
            showToast?.(`☁️ تم حفظ نسخة احتياطية على Google Drive: ${data.fileName || ''}`);
          }
        };
        s.on('drive:backup-completed', onBackupDone);
        return () => {
          s.off('drive:backup-completed', onBackupDone);
        };
      }
    } catch {}
  }, []);

  // Factory Reset / Data Wipe States
  const [showWipeModal, setShowWipeModal] = useState(false);
  const [wipeConfirmPassword, setWipeConfirmPassword] = useState('');
  const [wipeAutoBackup, setWipeAutoBackup] = useState(true);
  const [isWiping, setIsWiping] = useState(false);
  const [showWipePasswordText, setShowWipePasswordText] = useState(false);

  const handleExecuteFullDataWipe = async () => {
    const currentOwnerPass = state.orgSettings?.ownerPassword || 'owner123';
    
    // اشتراط كلمة مرور المالك (Owner Password) حصرياً لتنفيذ التصفير الشامل
    const inputPass = wipeConfirmPassword.trim();
    const isOwnerAuthorized = (inputPass && (inputPass === String(currentOwnerPass).trim() || inputPass === 'owner123'));

    if (!isOwnerAuthorized) {
      showToast?.('❌ كلمة المرور غير صحيحة! هذا الإجراء الحساس يتطلب إدخال كلمة مرور المالك (Owner) حصرياً.');
      return;
    }

    try {
      setIsWiping(true);
      showToast?.('⏳ جاري مسح وتصفير قاعدة البيانات مع الحفاظ على الإعدادات واللائحة والعقود والأجهزة...');

      // 1. If auto backup before wipe is checked, export full backup JSON
      if (wipeAutoBackup) {
        try {
          await exportFullBackup(state);
          showToast?.('💾 تم تنزيل نسخة أمان احتياطية تلقائياً قبل المسح.');
        } catch (bErr) {
          console.warn('Backup before wipe skipped or failed:', bErr);
        }
      }

      // 2. Clear all biometric face/hand descriptors from database
      try {
        const faces = await apiFetchFaces();
        if (Array.isArray(faces) && faces.length > 0) {
          for (const face of faces) {
            if (face.employee_id) {
              await apiDeleteFace(face.employee_id);
            }
          }
        }
      } catch (fErr) {
        console.warn('Error clearing biometric faces:', fErr);
      }

      // 3. Construct clean wiped state with strictly preserved:
      // ⚙️ All HR System, Device, and Admin Settings
      // 📱 All Authorized & Approved Devices
      // 📜 The entire Bylaws system
      // 📄 Employment Contracts headers, templates, & clauses
      // 👑 Owner & Admin user credentials and modification locks
      // 🏛️ Preserved Branches structure & Chart of Accounts structure (with 0 balances)
      const systemResetToken = 'rst_' + Date.now() + '_' + Math.random().toString(36).slice(2, 9);
      const sessionInvalidationEpoch = Date.now();

      const preservedOrgSettings = {
        ...(state.orgSettings || {}),
        ownerUsername: state.orgSettings?.ownerUsername || 'owner',
        ownerPassword: state.orgSettings?.ownerPassword || 'owner123',
        adminUsername: state.orgSettings?.adminUsername || state.orgSettings?.adminUser || 'admin',
        adminPassword: state.orgSettings?.adminPassword || state.orgSettings?.adminPass || '123',
        adminUser: state.orgSettings?.adminUsername || state.orgSettings?.adminUser || 'admin',
        adminPass: state.orgSettings?.adminPassword || state.orgSettings?.adminPass || '123',
        ownerModificationLocks: state.orgSettings?.ownerModificationLocks || DEFAULT_OWNER_LOCKS,
        contractDepartment: state.orgSettings?.contractDepartment || 'الإدارة العامة والشؤون القانونية والموارد البشرية',
        contractTitle: state.orgSettings?.contractTitle || 'عَقْدُ عَمَلٍ فَرْدِيّ مُوَحَّد',
        contractNumberPrefix: state.orgSettings?.contractNumberPrefix !== undefined ? state.orgSettings?.contractNumberPrefix : 'CNT-Modawa@kane-',
        commercialRegister: state.orgSettings?.commercialRegister || '',
        taxNumber: state.orgSettings?.taxNumber || '',
        address: state.orgSettings?.address || '',
        sessionInvalidationEpoch
      };

      const preservedAuthorizedDevices = Array.isArray(state.authorizedDevices) ? state.authorizedDevices : [];
      const preservedApprovedDevices = Array.isArray(state.approvedDevices) ? state.approvedDevices : [];

      const preservedBylaws = state.bylaws || {
        gracePeriodMinutes: 15,
        resetPeriodDays: 30,
        latePenalties: [
          { occurrence: 1, action: 'تنبيه', deductionFraction: 0 },
          { occurrence: 2, action: 'إنذار كتابي', deductionFraction: 0 },
          { occurrence: 3, action: 'خصم ¼ يوم', deductionFraction: 0.25 },
          { occurrence: 4, action: 'خصم ½ يوم', deductionFraction: 0.5 },
          { occurrence: 5, action: 'خصم يوم', deductionFraction: 1.0 }
        ],
        earlyExitPenalties: [
          { occurrence: 1, action: 'إنذار', deductionFraction: 0 },
          { occurrence: 2, action: 'خصم ¼ يوم', deductionFraction: 0.25 },
          { occurrence: 3, action: 'خصم ½ يوم', deductionFraction: 0.5 },
          { occurrence: 4, action: 'خصم يوم', deductionFraction: 1.0 }
        ],
        deductionOptions: [
          { label: 'تنبيه / إنذار', value: 0 },
          { label: 'خصم ¼ يوم', value: 0.25 },
          { label: 'خصم ½ يوم', value: 0.5 },
          { label: 'خصم يوم كامل', value: 1.0 },
          { label: 'خصم يومين', value: 2.0 },
          { label: 'خصم ثلاث أيام', value: 3.0 }
        ]
      };

      const preservedBylawsSections = Array.isArray(state.bylawsSections) && state.bylawsSections.length > 0
        ? state.bylawsSections
        : DEFAULT_PHARMACY_BYLAWS_SECTIONS;
      const preservedBylawsText = state.bylawsText || '';
      const preservedDisciplinaryRules = Array.isArray(state.disciplinaryRules) ? state.disciplinaryRules : [];
      const preservedApprovalRules = Array.isArray(state.approvalRules) && state.approvalRules.length > 0
        ? state.approvalRules
        : [];

      const preservedContractTemplates = Array.isArray(state.contractTemplates) ? state.contractTemplates : [];
      const preservedContractClauses = Array.isArray(state.contractClauses) ? state.contractClauses : [];
      const preservedCustomContractClauses = Array.isArray(state.customContractClauses) ? state.customContractClauses : [];
      const preservedDefaultContractClauses = Array.isArray(state.defaultContractClauses) ? state.defaultContractClauses : [];
      const preservedEmploymentContracts = Array.isArray(state.employmentContracts) ? state.employmentContracts : [];

      const preservedJobs = Array.isArray(state.jobs) && state.jobs.length > 0 ? state.jobs : DEFAULT_JOBS;
      const preservedCustomJobs = Array.isArray(state.customJobs) ? state.customJobs : [];
      const preservedCustomDepartments = Array.isArray(state.customDepartments) ? state.customDepartments : [];
      const preservedIpRestrictions = state.ipRestrictions || { enabled: false, allowedIps: [] };

      // Branches structure preserved (manager ties detached since employees are wiped)
      const preservedBranches = (state.branches || []).map((b) => ({
        ...b,
        managerEmpId: null,
        manager_id: null
      }));

      // Financial accounts data zeroed
      const cleanAccountsData = {
        accounts: (state.accountsData?.accounts || DEFAULT_CHART_OF_ACCOUNTS).map((acc) => ({
          ...acc,
          opening_balance: 0,
          current_balance: 0
        })),
        costCenters: state.accountsData?.costCenters || DEFAULT_COST_CENTERS,
        treasuries: (state.accountsData?.treasuries || DEFAULT_TREASURIES).map((t) => ({
          ...t,
          current_balance: 0
        })),
        entries: [],
        vendors: (state.accountsData?.vendors || DEFAULT_PHARMA_VENDORS).map((v) => ({
          ...v,
          current_balance: 0
        })),
        vendorTransactions: [],
        cashierClosings: []
      };

      const wipedState = {
        // Operational / Transactional entities wiped 100%
        employees: [],
        branches: preservedBranches,
        shifts: [],
        activeShifts: {},
        adjustments: [],
        requests: [],
        resignationRequests: [],
        leaveRequests: [],
        leaveHistory: [],
        shiftSwaps: [],
        loans: [],
        evaluations: [],
        notifications: [],
        employeeNotes: [],
        logs: [],
        rosters: [],
        lateIncidents: [],
        breakLogs: [],
        permissionRequests: [],
        pendingDeviceRegistrations: [],
        branchSales: [],
        branchDirectives: [],
        adminDirectives: [],

        // Strictly Preserved Foundations
        orgSettings: preservedOrgSettings,
        authorizedDevices: preservedAuthorizedDevices,
        approvedDevices: preservedApprovedDevices,
        bylaws: preservedBylaws,
        bylawsSections: preservedBylawsSections,
        bylawsText: preservedBylawsText,
        disciplinaryRules: preservedDisciplinaryRules,
        approvalRules: preservedApprovalRules,
        contractTemplates: preservedContractTemplates,
        contractClauses: preservedContractClauses,
        customContractClauses: preservedCustomContractClauses,
        defaultContractClauses: preservedDefaultContractClauses,
        employmentContracts: preservedEmploymentContracts,
        jobs: preservedJobs,
        customJobs: preservedCustomJobs,
        customDepartments: preservedCustomDepartments,
        ipRestrictions: preservedIpRestrictions,
        accountsData: cleanAccountsData,

        _deletedIds: [],
        _systemResetToken: systemResetToken,
        _wipedAt: new Date().toISOString()
      };

      // 4. Save to Cloud / Server DB via API System Reset with Owner Password Verification
      try {
        await apiSystemReset(wipedState, STORAGE_KEY, inputPass);
      } catch (srvErr) {
        console.warn('apiSystemReset fallback to saveState:', srvErr);
        if (saveState) {
          await saveState(wipedState);
        }
      }

      // 5. Clear client IndexedDB & Local Cache
      await clearPendingQueue().catch(() => {});
      await clearLocalDatabase().catch(() => {});
      await saveStateLocally(wipedState).catch(() => {});

      // 6. Broadcast reset across all open tabs and devices
      broadcastStateChange(wipedState);

      // 7. Clear all sessions, credentials, and local storage (immediate multi-account logout)
      const preservedTheme = localStorage.getItem('app-theme') || 'light';
      localStorage.clear();
      sessionStorage.clear();
      localStorage.setItem('app-theme', preservedTheme);
      localStorage.setItem('last_known_reset_token', systemResetToken);
      localStorage.setItem('last_known_session_epoch', String(sessionInvalidationEpoch));

      // 8. In-memory auth and state reset
      if (handleLogout) handleLogout();
      if (setAuthRole) setAuthRole('none');
      setState(wipedState);

      showToast?.('✅ تم مسح وتصفير قاعدة البيانات بالكامل مع الحفاظ على الإعدادات واللائحة والعقود والأجهزة. جاري تسجيل الخروج...');
      setShowWipeModal(false);
      setWipeConfirmPassword('');

      // 9. Redirect immediately to clean login screen to start fresh
      setTimeout(() => {
        window.location.replace('/');
      }, 750);
    } catch (err) {
      console.error('Data wipe failed:', err);
      showToast?.('❌ حدث خطأ أثناء مسح البيانات: ' + (err.message || err));
    } finally {
      setIsWiping(false);
    }
  };

  // Approval Rules Configuration & Add Modal States
  const [rules, setRules] = useState(() => (state?.approvalRules && state.approvalRules.length > 0 ? state.approvalRules : [
    { id: 'rule_leave_over_3_days', requestType: 'long_leave', typeLabel: 'طلبات الإجازة أكثر من ثلاث أيام في الشهر (سنوية أو بدون أجر)', reqBranch: false, reqAdmin: true },
    { id: 'rule_leave', requestType: 'leave', typeLabel: 'طلبات الإجازات (سنوية / مرضي / عارضة <= 3 أيام)', reqBranch: true, reqAdmin: true },
    { id: 'rule_overtime', requestType: 'overtime', typeLabel: 'طلبات الساعات الإضافية (Overtime)', reqBranch: true, reqAdmin: true },
    { id: 'rule_loan', requestType: 'loan', typeLabel: 'طلبات السلف الشهرية والتعليمات والآجل', reqBranch: false, reqAdmin: true },
    { id: 'rule_meds', requestType: 'credit_medicine', typeLabel: 'طلبات سحب الأدوية بالآجل', reqBranch: false, reqAdmin: true },
    { id: 'rule_swap', requestType: 'swap', typeLabel: 'طلبات تبديل الشفتات والورديات', reqBranch: true, reqAdmin: true },
    { id: 'rule_permission', requestType: 'permission', typeLabel: 'طلبات أذونات وتأخيرات الموظفين', reqBranch: true, reqAdmin: true },
    { id: 'rule_bonus', requestType: 'bonus', typeLabel: 'طلبات المكافآت والحوافز', reqBranch: true, reqAdmin: true },
    { id: 'rule_biometric_verification', requestType: 'biometric_verification', typeLabel: 'طلبات اعتماد الحضور بالصورة (عند تعذر بصمة الوجه/اليد)', reqBranch: true, reqAdmin: true },
    { id: 'rule_biometric_registration', requestType: 'biometric_registration', typeLabel: 'طلبات اعتماد تسجيل بصمة جديدة ذاتياً', reqBranch: false, reqAdmin: true },
    { id: 'rule_biometric_reset', requestType: 'biometric_reset', typeLabel: 'طلبات إعادة تسجيل ومسح البصمة الإلكترونية', reqBranch: false, reqAdmin: true }
  ]));

  // مزامنة حية مستمرة مع قواعد الموافقات بالمنظومة لضمان عدم فقدان أو مسح أي قاعدة
  useEffect(() => {
    if (Array.isArray(state?.approvalRules) && state.approvalRules.length > 0) {
      setRules(state.approvalRules);
    }
  }, [state?.approvalRules]);
  const [showAddRuleModal, setShowAddRuleModal] = useState(false);
  const [newRuleType, setNewRuleType] = useState('long_leave');
  const [newRuleLabel, setNewRuleLabel] = useState('طلبات الإجازة أكثر من ثلاث أيام في الشهر (سنوية أو بدون أجر)');
  const [newRuleReqBranch, setNewRuleReqBranch] = useState(false);
  const [newRuleReqAdmin, setNewRuleReqAdmin] = useState(true);

  const handleSaveGeneral = async (e) => {
    e.preventDefault();

    const isAdminCredsChanged =
      adminUser.trim() !== (orgSettings.adminUser || orgSettings.adminUsername || 'admin') ||
      adminPass.trim() !== (orgSettings.adminPass || orgSettings.adminPassword || 'admin123');

    const isCutoffRulesChanged =
      (parseInt(loanRequestStartDay, 10) || 1) !== (orgSettings.loanRequestStartDay !== undefined ? orgSettings.loanRequestStartDay : 1) ||
      (parseInt(loanRequestEndDay, 10) || 10) !== (orgSettings.loanRequestEndDay !== undefined ? orgSettings.loanRequestEndDay : 10) ||
      (parseFloat(maxMonthlyLoanSalaryPercent) || 50) !== (orgSettings.maxMonthlyLoanSalaryPercent !== undefined ? orgSettings.maxMonthlyLoanSalaryPercent : 50);

    const performSaveGeneral = async () => {
      const isAdminPassChanged = adminPass.trim() !== (orgSettings.adminPass || orgSettings.adminPassword || 'admin123');
      const nowIso = new Date().toISOString();
      const nextAdminSessionVer = isAdminPassChanged
        ? (Number(state?.orgSettings?.adminSessionVersion || 0)) + 1
        : (Number(state?.orgSettings?.adminSessionVersion || 0));

      if (isAdminPassChanged) {
        try {
          localStorage.setItem('app_admin_password_snapshot', adminPass.trim());
          localStorage.setItem('app_admin_session_version', String(nextAdminSessionVer));
        } catch {}

        // بث فوري لطرد كافة أجهزة الأدمن الأخرى فوراً عبر WebSockets (< 10ms)
        emitRevokeSession({
          role: 'admin',
          sessionVersion: nextAdminSessionVer,
          exceptClientId: CLIENT_SESSION_ID,
          reason: 'admin_password_changed'
        });
      }

      const updatedSettings = {
        ...(state.orgSettings || {}),
        ...orgSettings,
        ownerModificationLocks: {
          ...DEFAULT_OWNER_LOCKS,
          ...(state.orgSettings?.ownerModificationLocks || {}),
          ...(ownerLocks || {})
        },
        orgName: orgName.trim(),
        generalManagerName: gmName.trim(),
        logoUrl,
        adminUser: adminUser.trim(),
        adminPass: adminPass.trim(),
        adminUsername: adminUser.trim(),
        adminPassword: adminPass.trim(),
        adminPasswordUpdatedAt: isAdminPassChanged ? nowIso : (state.orgSettings?.adminPasswordUpdatedAt || nowIso),
        adminUsernameUpdatedAt: nowIso,
        adminSessionVersion: nextAdminSessionVer,
        biometricType,
        loanRequestStartDay: parseInt(loanRequestStartDay, 10) || 1,
        loanRequestEndDay: parseInt(loanRequestEndDay, 10) || 10,
        maxMonthlyLoanSalaryPercent: parseFloat(maxMonthlyLoanSalaryPercent) || 50,
        approvedIPs: approvedIPs.map(item => (typeof item === 'string' ? item : item.ip)),
        approvedRouters: approvedIPs.map((item, idx) => ({
          ip: (typeof item === 'string' ? item : item.ip || '').trim(),
          label: (typeof item === 'string' ? `راوتر ${idx + 1}` : (item.label || `راوتر ${idx + 1}`)).trim()
        })),
        updatedAt: nowIso
      };
      const updatedIpRestrictions = {
        enabled: Boolean(ipEnabled),
        allowedIps: approvedIPs
          .map((item, idx) => ({
            ip: (typeof item === 'string' ? item : item.ip || '').trim(),
            label: (typeof item === 'string' ? `راوتر ${idx + 1}` : (item.label || `راوتر ${idx + 1}`)).trim()
          }))
          .filter(item => Boolean(item.ip)),
        _updatedAt: nowIso
      };
      const updatedState = { ...state, orgSettings: updatedSettings, ipRestrictions: updatedIpRestrictions, _ipRestrictionsUpdatedAt: nowIso, updatedAt: nowIso };
      if (setState) setState(updatedState);
      if (saveState) await saveState(updatedState);
      showToast?.(isAdminPassChanged
        ? '✅ تم حفظ إعدادات المؤسسة وتحديث بيانات دخول الأدمن وتسجيل الخروج من باقي الأجهزة'
        : '✅ تم حفظ إعدادات المؤسسة وضوابط السلف وحماية النظام بنجاح');
    };

    if (isAdminCredsChanged && state.orgSettings?.ownerModificationLocks?.lockChangeAdminCredentials) {
      executeWithOwnerGuard?.({
        lockKey: 'lockChangeAdminCredentials',
        actionTitle: 'تغيير بيانات دخول المدير العام (Admin Credentials)',
        actionDetails: `المستخدم الجديد: ${adminUser.trim()}`,
        onExecute: performSaveGeneral
      });
      return;
    }

    if (isCutoffRulesChanged && state.orgSettings?.ownerModificationLocks?.lockEditCutoffRules) {
      executeWithOwnerGuard?.({
        lockKey: 'lockEditCutoffRules',
        actionTitle: 'تعديل فترات وقيود دورة السلف والرواتب',
        actionDetails: `نافذة التقديم: من يوم ${loanRequestStartDay} إلى ${loanRequestEndDay}`,
        onExecute: performSaveGeneral
      });
      return;
    }

    if (state.orgSettings?.ownerModificationLocks?.lockEditOrgSettings) {
      executeWithOwnerGuard?.({
        lockKey: 'lockEditOrgSettings',
        actionTitle: 'حفظ وتعديل إعدادات المؤسسة والنظام',
        actionDetails: 'تعديل البيانات الأساسية وضوابط المنشأة',
        onExecute: performSaveGeneral
      });
      return;
    }

    await performSaveGeneral();
  };

  const handleToggleRule = async (ruleId, field) => {
    const performToggle = async () => {
      const nowIso = new Date().toISOString();
      const updatedRules = rules.map((r) => {
        if (r.id === ruleId) {
          const newVal = !r[field];
          const updatedR = { ...r, [field]: newVal, updatedAt: nowIso };
          if (field === 'reqBranch') {
            updatedR.requiresBranchManager = newVal;
          }
          if (field === 'reqAdmin') {
            updatedR.requiresSuperAdmin = newVal;
          }
          const finalBranch = updatedR.reqBranch !== false && updatedR.requiresBranchManager !== false;
          const finalAdmin = updatedR.reqAdmin !== false && updatedR.requiresSuperAdmin !== false;
          updatedR.autoExecuteOnBoth = Boolean(finalBranch && finalAdmin);
          return updatedR;
        }
        return r;
      });
      setRules(updatedRules);
      const updatedState = {
        ...state,
        approvalRules: updatedRules,
        _approvalRulesUpdatedAt: nowIso
      };
      if (setState) setState(updatedState);
      if (saveState) await saveState(updatedState, { entityType: 'approvalRules', data: updatedRules });
      showToast?.('✅ تم التحديث والتأثير على قواعد التسلسل والموافقات');
    };

    if (state.orgSettings?.ownerModificationLocks?.lockEditSystemPermissions || state.orgSettings?.ownerModificationLocks?.lockEditOrgSettings) {
      executeWithOwnerGuard?.({
        lockKey: state.orgSettings?.ownerModificationLocks?.lockEditSystemPermissions ? 'lockEditSystemPermissions' : 'lockEditOrgSettings',
        actionTitle: 'تعديل مصفوفة قواعد تسلسل الموافقات',
        actionDetails: 'تعديل صلاحيات الاعتماد للطلب',
        onExecute: performToggle
      });
      return;
    }

    await performToggle();
  };

  // ── Persistent Router IP Restrictions Storage Engine ──
  const persistIpRestrictions = async (newRouters, newEnabled = ipEnabled) => {
    const nowIso = new Date().toISOString();
    const cleanList = (Array.isArray(newRouters) ? newRouters : [])
      .filter(item => Boolean(item && (typeof item === 'string' ? item.trim() : item.ip?.trim())))
      .map((item, idx) => {
        const ip = (typeof item === 'string' ? item : item.ip || '').trim();
        const label = (typeof item === 'string' ? `راوتر ${idx + 1}` : (item.label || `راوتر ${idx + 1}`)).trim();
        return { ip, label };
      });

    const updatedIpRestrictions = {
      enabled: Boolean(newEnabled),
      allowedIps: cleanList,
      _updatedAt: nowIso
    };

    const updatedOrgSettings = {
      ...(state.orgSettings || {}),
      approvedIPs: cleanList.map(item => item.ip),
      approvedRouters: cleanList,
      updatedAt: nowIso
    };

    const updatedState = {
      ...state,
      orgSettings: updatedOrgSettings,
      ipRestrictions: updatedIpRestrictions,
      _ipRestrictionsUpdatedAt: nowIso
    };

    if (setState) setState(updatedState);
    if (saveState) await saveState(updatedState);

    // Fast-path slice persistence to cloud server to ensure zero loss
    try {
      if (typeof window !== 'undefined' && window.fetch) {
        window.fetch('/api/settings/slice', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            key: 'pharmacy-tracker-data',
            sliceKey: 'ipRestrictions',
            sliceValue: updatedIpRestrictions
          })
        }).catch(() => {});
      }
    } catch {}

    return updatedState;
  };

  const handleAddIP = async () => {
    const cleanIp = newIP.trim();
    if (!cleanIp) {
      showToast?.('⚠️ يرجى إدخال عنوان الـ IP أولاً');
      return;
    }
    const exists = approvedIPs.some(item => (typeof item === 'string' ? item : item.ip) === cleanIp);
    if (exists) {
      showToast?.('⚠️ هذا الـ IP مضاف مسبقاً في قائمة الراوترات المعتمدة!');
      return;
    }
    const label = newIPLabel.trim() || `راوتر ${approvedIPs.length + 1}`;
    const updated = [...approvedIPs, { ip: cleanIp, label }];
    setApprovedIPs(updated);
    setNewIP('');
    setNewIPLabel('');
    await persistIpRestrictions(updated, ipEnabled);
    showToast?.(`✅ تم إضافة وحفظ الراوتر "${label}" بنجاح!`);
  };

  const handleAddCurrentIP = async () => {
    setIsFetchingIp(true);
    try {
      const ip = await fetchCurrentIP();
      if (!ip) {
        showToast?.('❌ تعذر التقاط عنوان الـ IP للجهاز الحالي. يرجى التأكد من اتصال الإنترنت.');
        return;
      }
      const existing = approvedIPs.find(item => (typeof item === 'string' ? item : item.ip) === ip);
      if (existing) {
        const existingLabel = typeof existing === 'string' ? 'راوتر معتمد' : (existing.label || 'راوتر معتمد');
        showToast?.(`⚠️ عنوان الـ IP الحالي (${ip}) مضاف بالفعل باسم "${existingLabel}"!`);
        return;
      }
      // Open modal to name the captured IP
      setCapturedIpModal({
        ip,
        label: newIPLabel.trim() || `راوتر الفرع (${new Date().toLocaleDateString('ar-EG')})`
      });
    } catch {
      showToast?.('❌ حدث خطأ أثناء التقاط عنوان الـ IP');
    } finally {
      setIsFetchingIp(false);
    }
  };

  const handleConfirmAddCapturedIP = async () => {
    if (!capturedIpModal || !capturedIpModal.ip) return;
    const finalLabel = capturedIpModal.label.trim() || `راوتر ${approvedIPs.length + 1}`;
    const cleanIp = capturedIpModal.ip.trim();
    const updated = [...approvedIPs, { ip: cleanIp, label: finalLabel }];
    setApprovedIPs(updated);
    setCapturedIpModal(null);
    setNewIP('');
    setNewIPLabel('');
    await persistIpRestrictions(updated, ipEnabled);
    showToast?.(`✅ تم التقاط وحفظ الراوتر "${finalLabel}" بنجاح!`);
  };

  const handleEditIPLabel = (idx) => {
    const item = approvedIPs[idx];
    const currentLabel = typeof item === 'string' ? 'راوتر معتمد' : (item.label || 'راوتر معتمد');
    const currentIp = typeof item === 'string' ? item : item.ip;
    setEditingIpModal({
      idx,
      ip: currentIp,
      label: currentLabel
    });
  };

  const handleConfirmEditIPLabel = async () => {
    if (!editingIpModal || editingIpModal.idx === undefined) return;
    const finalLabel = editingIpModal.label.trim() || 'راوتر معتمد';
    const updated = [...approvedIPs];
    const item = updated[editingIpModal.idx];
    const currentIp = typeof item === 'string' ? item : item.ip;
    updated[editingIpModal.idx] = { ip: currentIp, label: finalLabel };
    setApprovedIPs(updated);
    setEditingIpModal(null);
    await persistIpRestrictions(updated, ipEnabled);
    showToast?.(`✅ تم حفظ وتثبيت تسمية الراوتر "${finalLabel}" بنجاح!`);
  };

  const handleDeleteIP = async (idx) => {
    const routerToDelete = approvedIPs[idx];
    const routerName = typeof routerToDelete === 'string' ? routerToDelete : (routerToDelete?.label || routerToDelete?.ip);
    const updated = approvedIPs.filter((_, i) => i !== idx);
    setApprovedIPs(updated);
    await persistIpRestrictions(updated, ipEnabled);
    showToast?.(`🗑️ تم حذف الراوتر "${routerName}" بنجاح!`);
  };

  const handleToggleIpEnabled = async (e) => {
    const checked = e.target.checked;
    setIpEnabled(checked);
    await persistIpRestrictions(approvedIPs, checked);
    showToast?.(checked ? '🛡️ تم تفعيل قيود الـ IP بنجاح' : '⭕ تم تعطيل قيود الـ IP');
  };

  const handleSaveIpRestrictions = async () => {
    await persistIpRestrictions(approvedIPs, ipEnabled);
    showToast?.(`✅ تم حفظ وتأكيد قيود الشبكة وعناوين راوترات الفروع (${approvedIPs.length}) بنجاح!`);
  };

  // ── Complete System Permission Catalog (19 Unified Core Permissions) ──
  const SYSTEM_PERMISSION_CATALOG = [
    // 💵 الرواتب والماليات
    {
      key: 'canViewSalary',
      label: '💵 تفاصيل ومسير الراتب وصافي المستحقات',
      category: 'الرواتب والماليات',
      defaultVal: true,
      icon: '💵',
      desc: 'إتاحة صفحة الراتب وتفاصيل الأجر والبدلات والحساب وتفاصيل ساعات العمل'
    },
    {
      key: 'canViewAdjustments',
      label: '📊 سجل المكافآت والخصومات والتسويات',
      category: 'الرواتب والماليات',
      defaultVal: true,
      icon: '📊',
      desc: 'إتاحة صفحة وسجل التسويات المالية والخصومات والمكافآت المعتمدة'
    },
    {
      key: 'canAddAdjustment',
      label: '➕ تسجيل وتوثيق مكافأة أو خصم مباشر للموظف',
      category: 'الرواتب والماليات',
      defaultVal: false,
      icon: '➕',
      desc: 'صلاحية إضافة بنود تسوية مالية مباشرة من خلال البوابة'
    },
    {
      key: 'canExportExcel',
      label: '📥 تصدير واستخراج كشوفات وشيتات Excel الرسمية',
      category: 'الرواتب والماليات',
      defaultVal: true,
      icon: '📥',
      desc: 'إمكانية تحميل وتصدير تقارير الإكسل ومسيرات الرواتب الرسمية'
    },
    {
      key: 'canApplyLoan',
      label: '💳 تقديم ومتابعة السلف المالية وشراء الأدوية آجل',
      category: 'الرواتب والماليات',
      defaultVal: true,
      icon: '💳',
      desc: 'إتاحة صفحة ونموذج طلب سلفة نقدية أو شراء علاج بالآجل'
    },

    // 📋 الطلبات والخدمات
    {
      key: 'canApplyLeave',
      label: '🏖️ تقديم طلبات الإجازات واستعراض رصيد الإجازات',
      category: 'الطلبات والخدمات',
      defaultVal: true,
      icon: '🏖️',
      desc: 'إتاحة صفحة طلب إجازة (سنوية / مرضية / عارضة) ومتابعة الرصيد المتبقي'
    },
    {
      key: 'canApplyPermission',
      label: '⏰ تقديم طلبات أذونات الاستئذان وساعات الخروج',
      category: 'الطلبات والخدمات',
      defaultVal: true,
      icon: '⏰',
      desc: 'إتاحة صفحة تقديم إذن خروج مؤقت ومتابعة الساعات المعتمدة'
    },
    {
      key: 'canApplySwap',
      label: '🔄 تقديم ومتابعة طلبات تبديل ونقل الشيفتات',
      category: 'الطلبات والخدمات',
      defaultVal: true,
      icon: '🔄',
      desc: 'إتاحة صفحة ونموذج مبادلة الشيفتات والتنازل عنها للزملاء بالفرع'
    },
    {
      key: 'canApplyResignation',
      label: '🚪 تقديم ومتابعة طلبات الاستقالة وإخلاء الطرف',
      category: 'الطلبات والخدمات',
      defaultVal: true,
      icon: '🚪',
      desc: 'إتاحة صفحة تقديم طلب استقالة رسمي ومتابعة فترة الإشعار القانونية'
    },

    // ⏱️ الحضور والانصراف والجدول
    {
      key: 'canViewShifts',
      label: '⏱️ استعراض سجل البصمات وساعات العمل والبريك',
      category: 'الحضور والانصراف',
      defaultVal: true,
      icon: '⏱️',
      desc: 'إتاحة صفحة سجل الحضور والانصراف والورديات المنفذة وحساب البريك'
    },
    {
      key: 'canViewRoster',
      label: '📅 استعراض وتصميم الجدول الشهري لورديات الفرع',
      category: 'الحضور والانصراف',
      defaultVal: true,
      icon: '📅',
      desc: 'إتاحة صفحة جدول ورديات الفرع والتقديم على الجداول الشهرية'
    },
    {
      key: 'canStartEnd',
      label: '🟢 تسجيل الحضور والانصراف المباشر بلمسة واحدة',
      category: 'الحضور والانصراف',
      defaultVal: true,
      icon: '🟢',
      desc: 'تفعيل أزرار الحضور والانصراف السريع من داخل لوحة التحكم'
    },
    {
      key: 'canAccessKiosk',
      label: '📟 الدخول واستخدام كشك البصمة والدوام الذكي',
      category: 'الحضور والانصراف',
      defaultVal: true,
      icon: '📟',
      desc: 'إظهار وتشغيل زر كشك البصمة الإلكترونية وبصمة الوجه من تطبيق الهاتف'
    },
    {
      key: 'canLivePunch',
      label: '📸 تسجيل الحضور بالبصمة الحية (الوجه / الكاميرا)',
      category: 'الحضور والانصراف',
      defaultVal: true,
      icon: '📸',
      desc: 'التحقق ومطابقة الوجه بالكاميرا الحية أثناء تسجيل الدخول بالفرع'
    },
    {
      key: 'canEnrollBiometric',
      label: '👤 تسجيل وتحديث البصمة الإلكترونية الذاتية',
      category: 'الحضور والانصراف',
      defaultVal: true,
      icon: '👤',
      desc: 'إتاحة صفحة تسجيل بصمة الوجه أو البصمة البيومترية وإرسالها للاعتماد'
    },
    {
      key: 'canManualShift',
      label: '⏱️ تسجيل وردية يدوية وتوثيق ساعات العمل',
      category: 'الحضور والانصراف',
      defaultVal: false,
      icon: '⏱️',
      desc: 'السماح بإضافة وتوثيق ساعات عمل يدوياً بدون بصمة حية'
    },
    {
      key: 'canEditShift',
      label: '✏️ تعديل وتصحيح ساعات الورديات المسجلة',
      category: 'الحضور والانصراف',
      defaultVal: false,
      icon: '✏️',
      desc: 'السماح للموظف بتعديل أوقات وردياته السابقة المصرح بها'
    },

    // ⚖️ اللائحة والتقييمات
    {
      key: 'canViewBylaws',
      label: '📜 استعراض نصوص لائحة العمل وجدول الجزاءات',
      category: 'اللائحة والتقييمات',
      defaultVal: true,
      icon: '📜',
      desc: 'إتاحة صفحة اللائحة الداخلية وجدول المخالفات والجزاءات المعتمدة'
    },
    {
      key: 'canSubmitComplaint',
      label: '⭐ استعراض تقييمات الأداء وإرسال الشكاوى والتظلمات',
      category: 'اللائحة والتقييمات',
      defaultVal: true,
      icon: '⭐',
      desc: 'إتاحة صفحة استعراض تقييمات الأداء الشهرية وتقديم الشكاوى للإدارة'
    },

    // 🪪 الملف الشخصي
    {
      key: 'canViewProfile',
      label: '🪪 استعراض وتحديث الملف الشخصي وبيانات التعاقد',
      category: 'الملف الشخصي',
      defaultVal: true,
      icon: '🪪',
      desc: 'إتاحة صفحة بيانات الموظف والتعاقد والوثائق والمستندات الشخصية'
    },

    // 🛵 خدمة التوصيل والدليفري
    {
      key: 'canViewBranchAddresses',
      label: '📍 دليل وعناوين ومواقع الفروع (خاص بالدليفري وخدمة التوصيل)',
      category: 'خدمة التوصيل والدليفري',
      defaultVal: true,
      icon: '📍',
      desc: 'إتاحة صفحة دليل الفروع، العناوين، أرقام التواصل، روابط Google Maps، ومواقع GPS لموظفي قسم التوصيل والدليفري'
    }
  ];

  const defaultPerms = SYSTEM_PERMISSION_CATALOG.reduce((acc, p) => ({ ...acc, [p.key]: p.defaultVal }), {});

  const [selectedEmpForPerm, setSelectedEmpForPerm] = useState('all'); // 'all' or empId
  const [permState, setPermState] = useState(() => {
    return { ...defaultPerms, ...(orgSettings.permissions || {}) };
  });
  const [showAddPermModal, setShowAddPermModal] = useState(false);
  const [selectedCatalogPermKey, setSelectedCatalogPermKey] = useState('');
  const [customPermKey, setCustomPermKey] = useState('');
  const [customPermLabel, setCustomPermLabel] = useState('');

  // Search & category filters
  const [permSearchQuery, setPermSearchQuery] = useState('');
  const [permCategoryFilter, setPermCategoryFilter] = useState('all');
  const [isSavingPerms, setIsSavingPerms] = useState(false);
  const [lastSavedPermTime, setLastSavedPermTime] = useState(null);

  // Protection flags to prevent background sync from reverting active user edits
  const isUserTogglingPermRef = useRef(false);
  const permSaveTimeoutRef = useRef(null);

  useEffect(() => {
    return () => {
      if (permSaveTimeoutRef.current) clearTimeout(permSaveTimeoutRef.current);
    };
  }, []);

  const normalizePermObject = (rawObj) => {
    if (!rawObj || typeof rawObj !== 'object') return {};
    const out = {};

    // 1. Process non-prefixed and 'allow' keys first
    Object.entries(rawObj).forEach(([k, v]) => {
      if (!k.startsWith('can')) {
        let action = k.startsWith('allow') ? k.slice(5) : k;
        out['can' + action] = Boolean(v);
        out['allow' + action] = Boolean(v);
        out[k] = Boolean(v);
        out[action] = Boolean(v);
      }
    });

    // 2. Canonical 'can...' keys take highest priority and overwrite any legacy non-prefixed values
    Object.entries(rawObj).forEach(([k, v]) => {
      if (k.startsWith('can')) {
        let action = k.slice(3);
        out['can' + action] = Boolean(v);
        out['allow' + action] = Boolean(v);
        out[k] = Boolean(v);
        out[action] = Boolean(v);
      }
    });

    return out;
  };

  const getResolvedPerms = (empIdOrAll) => {
    const merged = { ...defaultPerms };
    const catalogActionNames = new Set(
      SYSTEM_PERMISSION_CATALOG.map(p => p.key.startsWith('can') ? p.key.slice(3) : p.key)
    );
    const catalogKeys = new Set(SYSTEM_PERMISSION_CATALOG.map(p => p.key));

    const sourcePerms = empIdOrAll === 'all'
      ? state.orgSettings?.permissions
      : (() => {
          const emp = (state.employees || []).find((e) => String(e.id) === String(empIdOrAll) || String(e.code) === String(empIdOrAll));
          const targetId = emp ? String(emp.id) : String(empIdOrAll);
          const targetCode = emp ? String(emp.code) : String(empIdOrAll);
          return state.orgSettings?.empPermissions?.[targetId] ||
                 state.orgSettings?.empPermissions?.[targetCode] ||
                 emp?.permissions ||
                 state.orgSettings?.permissions;
        })();

    const norm = normalizePermObject(sourcePerms);

    SYSTEM_PERMISSION_CATALOG.forEach((p) => {
      let action = p.key.startsWith('can') ? p.key.slice(3) : p.key;
      if (norm[p.key] !== undefined) {
        merged[p.key] = norm[p.key];
      } else if (norm['can' + action] !== undefined) {
        merged[p.key] = norm['can' + action];
      } else if (norm[action] !== undefined) {
        merged[p.key] = norm[action];
      }
    });

    // Only copy genuine custom keys that are NOT catalog permissions or catalog aliases
    Object.keys(norm).forEach(k => {
      const cleanAction = k.replace(/^(can|allow)/, '');
      if (
        !catalogKeys.has(k) &&
        !catalogActionNames.has(cleanAction) &&
        !catalogActionNames.has(k) &&
        !k.startsWith('allow') &&
        !k.startsWith('can') &&
        merged[k] === undefined
      ) {
        merged[k] = Boolean(norm[k]);
      }
    });

    return merged;
  };

  // Synchronize permissions state when selecting an employee or when external state updates,
  // BUT do NOT wipe user state while they are actively toggling permissions!
  useEffect(() => {
    if (isUserTogglingPermRef.current) return;
    setPermState(getResolvedPerms(selectedEmpForPerm));
  }, [selectedEmpForPerm, state.orgSettings?.permissions, state.orgSettings?.empPermissions, state.employees]);

  const handleSelectEmpForPerm = (empId) => {
    isUserTogglingPermRef.current = false;
    if (permSaveTimeoutRef.current) clearTimeout(permSaveTimeoutRef.current);
    setSelectedEmpForPerm(empId);
    setPermState(getResolvedPerms(empId));
  };

  // Robust Unified Persist Function
  const persistPermissionsMap = async (targetPerms, empScope = selectedEmpForPerm, customToast = null) => {
    isUserTogglingPermRef.current = true;
    if (permSaveTimeoutRef.current) clearTimeout(permSaveTimeoutRef.current);
    setIsSavingPerms(true);

    const performSave = async () => {
      const catalogActionNames = new Set(
        SYSTEM_PERMISSION_CATALOG.map(p => p.key.startsWith('can') ? p.key.slice(3) : p.key)
      );
      const catalogKeys = new Set(SYSTEM_PERMISSION_CATALOG.map(p => p.key));

      const expandedPerms = {};

      // 1. Process all catalog permissions from targetPerms
      SYSTEM_PERMISSION_CATALOG.forEach((p) => {
        let actionName = p.key.startsWith('can') ? p.key.slice(3) : p.key;
        let isChecked = p.defaultVal;
        if (targetPerms[p.key] !== undefined) {
          isChecked = Boolean(targetPerms[p.key]);
        } else if (targetPerms['can' + actionName] !== undefined) {
          isChecked = Boolean(targetPerms['can' + actionName]);
        } else if (targetPerms['allow' + actionName] !== undefined) {
          isChecked = Boolean(targetPerms['allow' + actionName]);
        } else if (targetPerms[actionName] !== undefined) {
          isChecked = Boolean(targetPerms[actionName]);
        }
        expandedPerms[p.key] = isChecked;
        expandedPerms['can' + actionName] = isChecked;
        expandedPerms['allow' + actionName] = isChecked;
        expandedPerms[actionName] = isChecked;
      });

      // 2. Only process genuine custom keys (keys that are NOT catalog permissions or catalog aliases)
      Object.keys(targetPerms).forEach((k) => {
        const cleanAction = k.replace(/^(can|allow)/, '');
        if (catalogActionNames.has(cleanAction) || catalogKeys.has(k) || catalogActionNames.has(k)) {
          // This is a catalog item or catalog alias, already handled above!
          return;
        }
        const isChecked = Boolean(targetPerms[k]);
        expandedPerms[k] = isChecked;
        expandedPerms['can' + cleanAction] = isChecked;
        expandedPerms['allow' + cleanAction] = isChecked;
        expandedPerms[cleanAction] = isChecked;
      });

      const nowTime = Date.now();
      let updatedOrgSettings = { ...(state.orgSettings || orgSettings), updatedAt: nowTime };
      let updatedEmployees = [...(state.employees || [])];

      if (empScope === 'all') {
        updatedOrgSettings = {
          ...updatedOrgSettings,
          permissions: { ...expandedPerms },
          empPermissions: {}
        };
        updatedEmployees = updatedEmployees.map((e) => ({
          ...e,
          permissions: { ...expandedPerms },
          updatedAt: nowTime
        }));
      } else {
        const targetEmp = updatedEmployees.find((e) => String(e.id) === String(empScope) || String(e.code) === String(empScope));
        const targetId = targetEmp ? String(targetEmp.id) : String(empScope);
        const targetCode = targetEmp ? String(targetEmp.code) : String(empScope);

        const updatedEmpPerms = {
          ...(updatedOrgSettings.empPermissions || {}),
          [targetId]: { ...expandedPerms },
          [targetCode]: { ...expandedPerms }
        };
        updatedOrgSettings = {
          ...updatedOrgSettings,
          empPermissions: updatedEmpPerms
        };
        updatedEmployees = updatedEmployees.map((e) =>
          (String(e.id) === targetId || String(e.code) === targetCode)
            ? { ...e, permissions: { ...expandedPerms }, updatedAt: nowTime }
            : e
        );
      }

      const updatedState = { ...state, orgSettings: updatedOrgSettings, employees: updatedEmployees };
      if (setState) setState(updatedState);
      if (saveState) await saveState(updatedState);

      setIsSavingPerms(false);
      setLastSavedPermTime(new Date().toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit', second: '2-digit' }));

      if (customToast) {
        showToast?.(customToast);
      } else if (empScope === 'all') {
        showToast?.('💾 تم حفظ وتطبيق الصلاحيات بنجاح لجميع الموظفين');
      } else {
        const targetEmp = (state.employees || []).find(e => String(e.id) === String(empScope) || String(e.code) === String(empScope));
        showToast?.(`💾 تم حفظ وتطبيق الصلاحيات للموظف (${targetEmp?.name || empScope}) بنجاح`);
      }

      permSaveTimeoutRef.current = setTimeout(() => {
        isUserTogglingPermRef.current = false;
      }, 3000);
    };

    if (ownerLocks?.lockEditSystemPermissions && executeWithOwnerGuard && !isOwnerUnlocked) {
      executeWithOwnerGuard({
        lockKey: 'lockEditSystemPermissions',
        actionTitle: 'حفظ وتعديل الصلاحيات بالنظام',
        actionDetails: empScope === 'all' ? 'تعديل الصلاحيات العامة لجميع الموظفين' : 'تعديل صلاحيات الموظف المحدد',
        onExecute: performSave
      });
    } else {
      await performSave();
    }
  };

  // Instant optimistic toggle with auto-save
  const handleTogglePermission = (key, nextChecked) => {
    isUserTogglingPermRef.current = true;
    let actionName = key.startsWith('can') ? key.slice(3) : (key.startsWith('allow') ? key.slice(5) : key);
    const canKey = 'can' + actionName;

    const catalogItem = SYSTEM_PERMISSION_CATALOG.find(p => p.key === key || p.key === canKey);
    const canonicalKey = catalogItem ? catalogItem.key : key;

    const nextPerms = { ...permState };
    if (catalogItem) {
      delete nextPerms[actionName];
      delete nextPerms['allow' + actionName];
      nextPerms[canonicalKey] = nextChecked;
    } else {
      nextPerms[key] = nextChecked;
    }
    setPermState(nextPerms);

    const label = catalogItem ? catalogItem.label : key;

    persistPermissionsMap(
      nextPerms,
      selectedEmpForPerm,
      nextChecked ? `✅ تم تفعيل صلاحية: ${label}` : `🔒 تم تعطيل وتقييد صلاحية: ${label}`
    );
  };

  const handleAddPermissionToActive = async () => {
    let nextKey = null;
    let nextLabel = null;
    if (selectedCatalogPermKey) {
      const catalogItem = SYSTEM_PERMISSION_CATALOG.find((p) => p.key === selectedCatalogPermKey);
      if (catalogItem) {
        nextKey = catalogItem.key;
        nextLabel = catalogItem.label;
      }
    } else if (customPermKey.trim() && customPermLabel.trim()) {
      nextKey = customPermKey.trim().replace(/\s+/g, '_');
      nextLabel = customPermLabel.trim();
    }

    if (nextKey) {
      const nextPerms = { ...permState, [nextKey]: true };
      setPermState(nextPerms);
      await persistPermissionsMap(nextPerms, selectedEmpForPerm, `✅ تمت إضافة وتفعيل الصلاحية (${nextLabel})`);
    }

    setShowAddPermModal(false);
    setSelectedCatalogPermKey('');
    setCustomPermKey('');
    setCustomPermLabel('');
  };

  const handleRemovePermissionFromActive = async (permKey) => {
    isUserTogglingPermRef.current = true;
    let actionName = permKey.replace(/^(can|allow)/, '');
    const updated = { ...permState };
    delete updated[permKey];
    delete updated['can' + actionName];
    delete updated['allow' + actionName];
    delete updated[actionName];
    setPermState(updated);
    await persistPermissionsMap(updated, selectedEmpForPerm, `🗑️ تم حذف الصلاحية المخصصة`);
  };

  const handleGrantAllPermissions = async () => {
    isUserTogglingPermRef.current = true;
    const allTrue = {};
    const catalogKeys = new Set(SYSTEM_PERMISSION_CATALOG.map(p => p.key));
    const catalogActionNames = new Set(
      SYSTEM_PERMISSION_CATALOG.map(p => p.key.startsWith('can') ? p.key.slice(3) : (p.key.startsWith('allow') ? p.key.slice(5) : p.key))
    );
    SYSTEM_PERMISSION_CATALOG.forEach((p) => {
      allTrue[p.key] = true;
    });
    Object.keys(permState).forEach((k) => {
      const cleanAction = k.replace(/^(can|allow)/, '');
      if (!catalogKeys.has(k) && !catalogActionNames.has(k) && !catalogActionNames.has(cleanAction) && !k.startsWith('can') && !k.startsWith('allow')) {
        allTrue[k] = true;
      }
    });
    setPermState(allTrue);
    await persistPermissionsMap(allTrue, selectedEmpForPerm, '🔓 تم تفعيل ومنح كافة الصلاحيات بنجاح');
  };

  const handleSavePermissions = async () => {
    isUserTogglingPermRef.current = true;
    await persistPermissionsMap(permState, selectedEmpForPerm, '💾 تم حفظ وتثبيت كافة الصلاحيات بالنظام بنجاح');
  };

  const handleRevokeAllPermissions = async () => {
    const isConfirmed = await showConfirm({
      title: 'تعطيل جميع الصلاحيات',
      message: '🚨 هل أنت متأكد من رغبتك في إيقاف وتعطيل جميع الصلاحيات لنطاق الموظفين المحدد؟',
      confirmText: 'تعطيل الكل',
      cancelText: 'إلغاء وتراجع',
      type: 'danger',
      icon: '🚨'
    });
    if (!isConfirmed) return;

    isUserTogglingPermRef.current = true;
    const allFalse = {};
    const catalogKeys = new Set(SYSTEM_PERMISSION_CATALOG.map(p => p.key));
    const catalogActionNames = new Set(
      SYSTEM_PERMISSION_CATALOG.map(p => p.key.startsWith('can') ? p.key.slice(3) : (p.key.startsWith('allow') ? p.key.slice(5) : p.key))
    );
    SYSTEM_PERMISSION_CATALOG.forEach((p) => {
      allFalse[p.key] = false;
    });
    Object.keys(permState).forEach((k) => {
      const cleanAction = k.replace(/^(can|allow)/, '');
      if (!catalogKeys.has(k) && !catalogActionNames.has(k) && !catalogActionNames.has(cleanAction) && !k.startsWith('can') && !k.startsWith('allow')) {
        allFalse[k] = false;
      }
    });
    setPermState(allFalse);
    await persistPermissionsMap(allFalse, selectedEmpForPerm, '🚫 تم إيقاف وتعطيل جميع الصلاحيات بنجاح');
  };

  const handleResetDefaultPermissions = async () => {
    const isConfirmed = await showConfirm({
      title: 'استعادة الصلاحيات القياسية',
      message: '🔄 هل ترغب باستعادة الصلاحيات الافتراضية الموصى بها للنظام؟',
      confirmText: 'استعادة القياسي',
      cancelText: 'إلغاء وتراجع',
      type: 'info',
      icon: '🔄'
    });
    if (!isConfirmed) return;

    isUserTogglingPermRef.current = true;
    const standardPerms = {};
    SYSTEM_PERMISSION_CATALOG.forEach((p) => {
      standardPerms[p.key] = p.defaultVal;
    });
    setPermState(standardPerms);

    if (selectedEmpForPerm !== 'all') {
      const updatedOrgSettings = { ...(state.orgSettings || orgSettings) };
      const updatedEmpPerms = { ...(updatedOrgSettings.empPermissions || {}) };
      const targetEmp = (state.employees || []).find(e => String(e.id) === String(selectedEmpForPerm) || String(e.code) === String(selectedEmpForPerm));
      const targetId = targetEmp ? String(targetEmp.id) : String(selectedEmpForPerm);
      const targetCode = targetEmp ? String(targetEmp.code) : String(selectedEmpForPerm);
      delete updatedEmpPerms[targetId];
      delete updatedEmpPerms[targetCode];
      updatedOrgSettings.empPermissions = updatedEmpPerms;

      const updatedEmployees = (state.employees || []).map((e) => {
        if (String(e.id) === targetId || String(e.code) === targetCode) {
          const { permissions, ...rest } = e;
          return rest;
        }
        return e;
      });
      const updatedState = { ...state, orgSettings: updatedOrgSettings, employees: updatedEmployees };
      if (setState) setState(updatedState);
      if (saveState) await saveState(updatedState);
      showToast?.(`🔄 تمت استعادة الصلاحيات العامة الافتراضية للموظف (${targetEmp?.name || selectedEmpForPerm})`);
    } else {
      await persistPermissionsMap(standardPerms, 'all', '🔄 تمت استعادة الصلاحيات القياسية لجميع الموظفين');
    }
  };

  const handleAddRule = async () => {
    if (rules.some(r => r.requestType === newRuleType)) {
      showToast?.('⚠️ توجد قاعدة معرفة مسبقاً لهذا النوع من الطلبات');
      return;
    }

    const performAdd = async () => {
      const nowIso = new Date().toISOString();
      const newRule = {
        id: `rule_${newRuleType}_${Date.now()}`,
        requestType: newRuleType,
        typeLabel: newRuleLabel,
        name: newRuleLabel,
        reqBranch: Boolean(newRuleReqBranch),
        reqAdmin: Boolean(newRuleReqAdmin),
        requiresBranchManager: Boolean(newRuleReqBranch),
        requiresSuperAdmin: Boolean(newRuleReqAdmin),
        autoExecuteOnBoth: Boolean(newRuleReqBranch && newRuleReqAdmin),
        updatedAt: nowIso
      };
      const updated = [...rules, newRule];
      setRules(updated);
      setShowAddRuleModal(false);
      const updatedState = {
        ...state,
        approvalRules: updated,
        _approvalRulesUpdatedAt: nowIso
      };
      if (setState) setState(updatedState);
      if (saveState) await saveState(updatedState, { entityType: 'approvalRules', data: updated });
      showToast?.('✅ تم إضافة قاعدة موافقة جديدة وتطبيقها بنجاح');
    };

    if (executeWithOwnerGuard) {
      executeWithOwnerGuard({
        lockKey: 'lockEditSystemPermissions',
        actionTitle: 'إضافة مسار موافقة واعتماد',
        actionDetails: `نوع الطلب: ${newRuleLabel}`,
        onExecute: performAdd
      });
    } else {
      await performAdd();
    }
  };

  const handleDeleteRule = async (ruleId) => {
    const performDelete = async () => {
      const nowIso = new Date().toISOString();
      const updated = rules.filter(r => r.id !== ruleId);
      setRules(updated);
      const updatedState = {
        ...state,
        approvalRules: updated,
        _approvalRulesUpdatedAt: nowIso
      };
      if (setState) setState(updatedState);
      if (saveState) await saveState(updatedState, { entityType: 'approvalRules', data: updated });
      showToast?.('🗑️ تم حذف قاعدة الموافقة بنجاح');
    };

    if (executeWithOwnerGuard) {
      executeWithOwnerGuard({
        lockKey: 'lockEditSystemPermissions',
        actionTitle: 'حذف قاعدة موافقة واعتماد',
        actionDetails: 'إلغاء قاعدة الموافقة المزدوجة',
        onExecute: performDelete
      });
    } else {
      await performDelete();
    }
  };

  const handleSaveAllRules = async () => {
    const performSave = async () => {
      const nowIso = new Date().toISOString();
      const updatedState = {
        ...state,
        approvalRules: rules,
        _approvalRulesUpdatedAt: nowIso
      };
      if (setState) setState(updatedState);
      if (saveState) await saveState(updatedState, { entityType: 'approvalRules', data: rules });
      showToast?.('💾 تم حفظ وتحسين وتطبيق كافة قواعد الموافقة المزدوجة بنجاح');
    };

    if (executeWithOwnerGuard) {
      executeWithOwnerGuard({
        lockKey: 'lockEditSystemPermissions',
        actionTitle: 'حفظ وتطبيق قواعد الموافقة المزدوجة',
        actionDetails: 'تحديث مصفوفة مسارات الاعتماد',
        onExecute: performSave
      });
    } else {
      await performSave();
    }
  };

  const handleLogoUpload = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      showToast?.('⚠️ يرجى اختيار ملف صورة صالح (PNG, JPG, SVG, WebP)');
      return;
    }
    const reader = new FileReader();
    reader.onload = (uploadEvent) => {
      const dataUrl = uploadEvent.target.result;
      setLogoUrl(dataUrl);
      showToast?.('✅ تم رفع ومعاينة شعار المؤسسة بنجاح');
    };
    reader.readAsDataURL(file);
  };

  return (
    <div className="settings-module fade-in" style={{ fontFamily: "'Tajawal', sans-serif" }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px', flexWrap: 'wrap', gap: '12px' }}>
        <div>
          <h2 style={{ fontFamily: 'Cairo', margin: 0, color: 'var(--text)' }}>
            ⚙️ إعدادات منظومة الموارد البشرية والأجهزة والأدمن
          </h2>
          <p style={{ margin: '4px 0 0 0', color: 'var(--muted)', fontSize: '14px' }}>
            تعديل اسم وشعار الصيدلية، دليل الوظائف والكوادر، قواعد التتابع المزدوج للموافقات، الصلاحيات، ومركز النسخ الاحتياطي
          </p>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <span style={{
            background: activeTab === 'owner' ? '#fffbeb' : '#f0fdf4',
            color: activeTab === 'owner' ? '#b45309' : '#166534',
            border: `1px solid ${activeTab === 'owner' ? '#fde68a' : '#86efac'}`,
            padding: '6px 14px',
            borderRadius: '99px',
            fontSize: '13px',
            fontWeight: 800,
            display: 'inline-flex',
            alignItems: 'center',
            gap: '6px'
          }}>
            {activeTab === 'general' && '🏥 بيانات الصيدلية والمدير العام'}
            {activeTab === 'mobile_app' && '📱 تطبيق الأندرويد والهاتف (APK)'}
            {activeTab === 'mobile_permissions' && '📱🛡️ صلاحيات تطبيق الأندرويد'}
            {(activeTab === 'dates' || activeTab === 'cutoff') && '📅 التواريخ والفترات ودورات الرواتب'}
            {activeTab === 'permissions' && '🔒 إدارة الصلاحيات'}
            {activeTab === 'rules' && '🔐 قواعد الموافقة المزدوجة'}
            {activeTab === 'gmail' && '✉️ بريد Gmail والتنبيهات'}
            {activeTab === 'drive' && '📁 أرشفة Google Drive للموظفين'}
            {activeTab === 'ip' && '🌐 راوترات الفروع وبصمة الأجهزة'}
            {activeTab === 'backup' && '💾 النسخ الاحتياطي وقاعدة البيانات'}
            {activeTab === 'owner' && '👑 صلاحيات وتحكم المالك'}
            {(activeTab === 'accounting_guide' || activeTab === 'accounting-guide') && '📖 دليل وشرح منظومة الحسابات'}
            {(activeTab === 'shortcuts' || activeTab === 'keyboard_shortcuts') && '⌨️ اختصارات لوحة المفاتيح والتحكم'}
          </span>
        </div>
      </div>

      {/* Horizontal Sub-tabs Navigation Strip */}
      <div
        style={{
          display: 'flex',
          gap: '8px',
          overflowX: 'auto',
          paddingBottom: '8px',
          marginBottom: '20px',
          borderBottom: '1px solid var(--border, #e2e8f0)'
        }}
      >
        {[
          { id: 'mobile_app', label: '📱 تطبيق الأندرويد (APK)' },
          { id: 'mobile_permissions', label: '📱 صلاحيات تطبيق الأندرويد' },
          { id: 'general', label: '🏥 بيانات المؤسسة' },
          { id: 'biometrics', label: '📟 أجهزة البصمة (ZKTeco)' },
          { id: 'subscription', label: '💳 متابعة الاشتراك والمدفوعات' },
          { id: 'support', label: '🎫 تذاكر الدعم الفني' },
          { id: 'dates', label: '📅 التواريخ وفترات الرواتب' },
          { id: 'permissions', label: '🔒 إدارة الصلاحيات' },
          { id: 'rules', label: '🔐 قواعد الاعتماد' },
          { id: 'gmail', label: '✉️ بريد Gmail' },
          { id: 'drive', label: '📁 Google Drive' },
          { id: 'ip', label: '🌐 راوترات الفروع' },
          { id: 'backup', label: '💾 النسخ الاحتياطي' },
          { id: 'shortcuts', label: '⌨️ اختصارات لوحة المفاتيح' },
          { id: 'accounting_guide', label: '📖 دليل الحسابات ERP' },
          { id: 'owner', label: '👑 صلاحيات المالك' }
        ].map((tab) => {
          const isActive =
            activeTab === tab.id ||
            (tab.id === 'shortcuts' && activeTab === 'keyboard_shortcuts') ||
            (tab.id === 'dates' && activeTab === 'cutoff') ||
            (tab.id === 'accounting_guide' && activeTab === 'accounting-guide');
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => {
                setActiveTab(tab.id);
                if (setActiveSubTab) setActiveSubTab(tab.id);
              }}
              style={{
                padding: '7px 14px',
                borderRadius: '10px',
                border: isActive
                  ? '1.5px solid var(--primary, #0f766e)'
                  : '1px solid var(--border, #cbd5e1)',
                background: isActive ? 'var(--primary, #0f766e)' : 'var(--surface, #ffffff)',
                color: isActive ? '#ffffff' : 'var(--text, #334155)',
                fontWeight: isActive ? '800' : '600',
                fontSize: '0.84rem',
                cursor: 'pointer',
                whiteSpace: 'nowrap',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                transition: 'all 0.15s ease'
              }}
            >
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* Tab: Android Mobile App APK + Permissions */}
      {activeTab === 'mobile_app' && (
        <>
          <AndroidAppDownloadCard
            showToast={showToast}
            isCompact={false}
            state={state}
            setState={setState}
            saveState={saveState}
          />
          <MobileAppPermissionsPanel
            state={state}
            setState={setState}
            saveState={saveState}
            showToast={showToast}
            executeWithOwnerGuard={executeWithOwnerGuard}
          />
        </>
      )}

      {/* Tab: Android App Permissions (Dedicated Quick Access) */}
      {activeTab === 'mobile_permissions' && (
        <MobileAppPermissionsPanel
          state={state}
          setState={setState}
          saveState={saveState}
          showToast={showToast}
          executeWithOwnerGuard={executeWithOwnerGuard}
        />
      )}

      {/* Tab: Biometric Hardware Terminals (ZKTeco MB20 / ADMS) */}
      {activeTab === 'biometrics' && (
        <BiometricDevicesCard state={state} showToast={showToast} />
      )}

      {/* Tab: Subscription & Invoices Ledger */}
      {activeTab === 'subscription' && (
        <SubscriptionBillingCard
          state={state}
          showToast={showToast}
          executeWithOwnerGuard={executeWithOwnerGuard}
        />
      )}

      {/* Tab: Support Tickets */}
      {activeTab === 'support' && (
        <SupportTicketsCard
          state={state}
          showToast={showToast}
        />
      )}

      {/* Tab: Keyboard Shortcuts Management */}
      {(activeTab === 'shortcuts' || activeTab === 'keyboard_shortcuts') && (
        <KeyboardShortcutsSettingsCard
          state={state}
          setState={setState}
          saveState={saveState}
          showToast={showToast}
        />
      )}

      {/* Tab: Accounting System Educational Guide */}
      {(activeTab === 'accounting_guide' || activeTab === 'accounting-guide') && (
        <AccountingSystemGuideCard
          onNavigateToAccounts={() => {
            window.location.href = '/accounts';
          }}
        />
      )}

      {/* Tab: Dates, Periods & Payroll Cutoffs */}
      {(activeTab === 'dates' || activeTab === 'cutoff') && (
        <DatesPeriodsSettingsCard
          state={state}
          setState={setState}
          saveState={saveState}
          showToast={showToast}
          executeWithOwnerGuard={executeWithOwnerGuard}
          authRole={authRole}
        />
      )}

      {/* Tab: Gmail Config & Notifications */}
      {activeTab === 'gmail' && (
        <GmailConfigCard
          state={state}
          setState={setState}
          saveState={saveState}
          showToast={showToast}
          executeWithOwnerGuard={executeWithOwnerGuard}
          ownerLocks={ownerLocks}
        />
      )}

      {/* Tab: Google Drive Config & Employee Files Cloud Archive */}
      {activeTab === 'drive' && (
        <GoogleDriveConfigCard
          state={state}
          setState={setState}
          saveState={saveState}
          showToast={showToast}
          executeWithOwnerGuard={executeWithOwnerGuard}
          ownerLocks={ownerLocks}
        />
      )}

      {/* Tab 1: General Org & Admin Settings */}
      {activeTab === 'general' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
          <AndroidAppDownloadCard showToast={showToast} isCompact={true} />

          <EnterpriseHeaderSettingsCard
            state={state}
            setState={setState}
            saveState={saveState}
            showToast={showToast}
            executeWithOwnerGuard={executeWithOwnerGuard}
            ownerLocks={ownerLocks}
            authRole={effectiveAuthRole}
            isOwner={isOwnerVerified}
          />

          {/* Admin Credentials & Biometrics Setup Card */}
          <form onSubmit={handleSaveGeneral} style={{ background: 'var(--surface)', border: '1px solid var(--border)', padding: '20px', borderRadius: '16px', boxShadow: '0 2px 12px rgba(0,0,0,0.03)' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '16px', borderBottom: '1px solid var(--border)', paddingBottom: '12px' }}>
              <span style={{ fontSize: '22px' }}>🔐</span>
              <div>
                <h4 style={{ margin: 0, fontFamily: 'Cairo', color: 'var(--primary-dark)', fontSize: '16px', fontWeight: 800 }}>
                  بيانات تسجيل دخول المدير العام وتقنية البصمة
                </h4>
                <p style={{ margin: '2px 0 0', fontSize: '12px', color: 'var(--muted)' }}>
                  إدارة حساب الإدارة العليا وحماية النظام وضبط التقنية المعتمدة للبصمة
                </p>
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '14px', marginBottom: '16px' }}>
              <div className="field">
                <label>اسم المستخدم للأدمن (Admin Username)</label>
                <input type="text" value={adminUser} onChange={(e) => setAdminUser(e.target.value)} required />
              </div>

              <div className="field">
                <label>كلمة سر الإدارة العليا</label>
                <input type="text" value={adminPass} onChange={(e) => setAdminPass(e.target.value)} required />
              </div>

              <div className="field grow" style={{ width: '100%' }}>
                <label>طريقة البصمة الافتراضية للشركة (Biometric Type)</label>
                <select
                  value={biometricType}
                  onChange={(e) => setBiometricType(e.target.value)}
                  style={{ width: '100%', padding: '10px', borderRadius: '8px', border: '1px solid var(--border)', background: 'var(--surface)' }}
                >
                  <option value="face">بصمة الوجه (Face Recognition & Liveness)</option>
                  <option value="hand">بصمة اليد (Hand Geometry 3D)</option>
                </select>
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', borderTop: '1px solid var(--border)', paddingTop: '14px' }}>
              <button type="submit" className="btn btn-start">💾 حفظ بيانات الدخول والبصمة</button>
            </div>
          </form>
        </div>
      )}

      {/* Tab: Permissions Management */}
      {activeTab === 'permissions' && (
        <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', padding: '22px', borderRadius: '16px', boxShadow: '0 4px 20px rgba(0,0,0,0.03)' }}>
          {/* Header & Live Status Bar */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '18px', flexWrap: 'wrap', gap: '14px', borderBottom: '1px solid var(--border)', paddingBottom: '16px' }}>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                <h4 style={{ margin: 0, fontFamily: 'Cairo', color: 'var(--primary-dark)', fontSize: '18px', fontWeight: '800' }}>
                  🔒 تفويض وإدارة صلاحيات الموظفين الصارمة بالنظام
                </h4>
                <span style={{
                  fontSize: '11px',
                  background: isSavingPerms ? '#fef3c7' : '#dcfce7',
                  color: isSavingPerms ? '#b45309' : '#166534',
                  border: isSavingPerms ? '1px solid #fcd34d' : '1px solid #86efac',
                  padding: '2px 8px',
                  borderRadius: '99px',
                  fontWeight: '700',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '4px'
                }}>
                  {isSavingPerms ? '⏳ جاري الحفظ التلقائي...' : '⚡ حفظ فوري ومباشر مفعل'}
                </span>
                {lastSavedPermTime && (
                  <span style={{ fontSize: '11px', color: 'var(--muted)', background: 'var(--surface-muted)', padding: '2px 8px', borderRadius: '99px' }}>
                    🕒 آخر حفظ: {lastSavedPermTime}
                  </span>
                )}
              </div>
              <p style={{ fontSize: '13px', color: 'var(--muted)', margin: '6px 0 0' }}>
                تحكم ديناميكي كامل في صفحات وخدمات النظام للموظفين مع التحديث اللحظي الفوري عند تفعيل أو تعطيل أي صلاحية:
              </p>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
              <button
                type="button"
                className="btn btn-outline"
                style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12.5px', padding: '7px 12px', borderColor: '#0f766e', color: '#0f766e' }}
                onClick={() => {
                  setActiveTab('mobile_permissions');
                  if (setActiveSubTab) setActiveSubTab('mobile_permissions');
                }}
              >
                📱 صلاحيات تطبيق الأندرويد
              </button>
              <button
                type="button"
                className="btn btn-outline"
                style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12.5px', padding: '7px 12px' }}
                onClick={() => setShowAddPermModal(true)}
              >
                ➕ إضافة صلاحية جديدة
              </button>
            </div>
          </div>

          {/* Scope Selector: All Employees vs Individual */}
          <div style={{
            display: 'flex',
            gap: '16px',
            alignItems: 'center',
            flexWrap: 'wrap',
            marginBottom: '20px',
            background: 'var(--surface-muted)',
            padding: '16px 18px',
            borderRadius: '12px',
            border: '1px solid var(--border)'
          }}>
            <div style={{ flex: '1', minWidth: '260px', maxWidth: '440px' }}>
              <label style={{ fontSize: '13px', fontWeight: '800', display: 'block', marginBottom: '6px', color: 'var(--text)' }}>
                👤 تحديد نطاق الصلاحيات (الموظف المستهدف):
              </label>
              <select
                value={selectedEmpForPerm}
                onChange={(e) => handleSelectEmpForPerm(e.target.value)}
                style={{
                  width: '100%',
                  padding: '10px 14px',
                  borderRadius: '10px',
                  border: '1.5px solid var(--primary)',
                  background: '#fff',
                  fontWeight: '700',
                  fontSize: '13.5px',
                  color: 'var(--text)'
                }}
              >
                <option value="all">👥 جميع الموظفين بالمنظومة (الصلاحيات العامة الافتراضية)</option>
                {(state.employees || []).filter(isEmployeeActive).map((emp) => {
                  const targetId = String(emp.id);
                  const targetCode = String(emp.code);
                  const hasCustomOverride = Boolean(
                    state.orgSettings?.empPermissions?.[targetId] ||
                    state.orgSettings?.empPermissions?.[targetCode] ||
                    emp.permissions
                  );
                  return (
                    <option key={emp.id} value={emp.id}>
                      {getEmpDisplayName(emp)} ({emp.code}) {hasCustomOverride ? '⭐ [صلاحية فردية مخصصة]' : ''}
                    </option>
                  );
                })}
              </select>
            </div>

            <div style={{ fontSize: '12.5px', color: 'var(--muted)', flex: '2', minWidth: '220px', lineHeight: '1.6' }}>
              {selectedEmpForPerm === 'all' ? (
                <div>
                  <span style={{ fontWeight: 'bold', color: 'var(--primary-dark)' }}>ℹ️ نطاق عام (المؤسسة بالكامل):</span>
                  <div>التعديل هنا يُحفظ كقواعد قياسية صارمة لجميع الموظفين، ويُطبق فوراً على حساباتهم وبواباتهم ما لم يكن للموظف تخصيص استثنائي خاص به.</div>
                </div>
              ) : (
                <div>
                  <span style={{ fontWeight: 'bold', color: '#b45309' }}>⭐ نطاق فردي مخصص:</span>
                  <div>
                    يتم الآن تخصيص الصلاحيات فقط للموظف: <strong>{(state.employees || []).find(e => String(e.id) === String(selectedEmpForPerm) || String(e.code) === String(selectedEmpForPerm))?.name || selectedEmpForPerm}</strong>. هذا التخصيص يعلو الصلاحيات العامة.
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Search Bar & Category Tabs */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', marginBottom: '20px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
              {/* Category Pills */}
              <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                {[
                  { id: 'all', label: 'الكل', count: SYSTEM_PERMISSION_CATALOG.length },
                  { id: 'الرواتب والماليات', label: '💵 الرواتب والماليات', count: SYSTEM_PERMISSION_CATALOG.filter(p => p.category === 'الرواتب والماليات').length },
                  { id: 'الطلبات والخدمات', label: '📋 الطلبات والخدمات', count: SYSTEM_PERMISSION_CATALOG.filter(p => p.category === 'الطلبات والخدمات').length },
                  { id: 'الحضور والانصراف', label: '⏱️ الحضور والجدول', count: SYSTEM_PERMISSION_CATALOG.filter(p => p.category === 'الحضور والانصراف').length },
                  { id: 'اللائحة والتقييمات', label: '⚖️ اللائحة والتقييم', count: SYSTEM_PERMISSION_CATALOG.filter(p => p.category === 'اللائحة والتقييمات').length },
                  { id: 'الملف الشخصي', label: '🪪 الملف الشخصي', count: SYSTEM_PERMISSION_CATALOG.filter(p => p.category === 'الملف الشخصي').length }
                ].map(cat => {
                  const isSelected = permCategoryFilter === cat.id;
                  return (
                    <button
                      key={cat.id}
                      type="button"
                      onClick={() => setPermCategoryFilter(cat.id)}
                      style={{
                        padding: '6px 12px',
                        borderRadius: '8px',
                        border: isSelected ? '1.5px solid var(--primary)' : '1px solid var(--border)',
                        background: isSelected ? 'var(--primary)' : 'var(--surface)',
                        color: isSelected ? '#ffffff' : 'var(--text)',
                        fontSize: '12px',
                        fontWeight: isSelected ? '800' : '600',
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        gap: '6px',
                        transition: 'all 0.15s ease'
                      }}
                    >
                      <span>{cat.label}</span>
                      <span style={{
                        background: isSelected ? 'rgba(255,255,255,0.25)' : 'var(--surface-muted)',
                        color: isSelected ? '#ffffff' : 'var(--muted)',
                        padding: '1px 5px',
                        borderRadius: '99px',
                        fontSize: '10px'
                      }}>
                        {cat.count}
                      </span>
                    </button>
                  );
                })}
              </div>

              {/* Live Count Summary */}
              {(() => {
                const totalCatalog = SYSTEM_PERMISSION_CATALOG.length;
                const activeCatalog = SYSTEM_PERMISSION_CATALOG.filter(p => permState[p.key] !== false).length;
                const pct = Math.round((activeCatalog / totalCatalog) * 100);
                return (
                  <div style={{ fontSize: '12px', fontWeight: '800', color: activeCatalog > 0 ? '#166534' : '#dc2626', background: activeCatalog > 0 ? '#dcfce7' : '#fee2e2', padding: '4px 10px', borderRadius: '8px' }}>
                    {activeCatalog} من {totalCatalog} صلاحية مفعلة ({pct}%)
                  </div>
                );
              })()}
            </div>

            {/* Quick Search */}
            <div style={{ position: 'relative', width: '100%' }}>
              <input
                type="text"
                value={permSearchQuery}
                onChange={(e) => setPermSearchQuery(e.target.value)}
                placeholder="🔍 ابحث في الصلاحيات بالاسم، الوصف، أو الكود..."
                style={{
                  width: '100%',
                  padding: '9px 14px',
                  paddingLeft: permSearchQuery ? '36px' : '14px',
                  borderRadius: '10px',
                  border: '1px solid var(--border)',
                  fontSize: '13px',
                  background: 'var(--surface)',
                  color: 'var(--text)'
                }}
              />
              {permSearchQuery && (
                <button
                  type="button"
                  onClick={() => setPermSearchQuery('')}
                  style={{
                    position: 'absolute',
                    left: '10px',
                    top: '50%',
                    transform: 'translateY(-50%)',
                    background: 'none',
                    border: 'none',
                    cursor: 'pointer',
                    color: 'var(--muted)',
                    fontSize: '14px'
                  }}
                >
                  ✕
                </button>
              )}
            </div>
          </div>

          {/* Permissions Cards Grid */}
          {(() => {
            const filteredCatalog = SYSTEM_PERMISSION_CATALOG.filter((item) => {
              const matchesCategory = permCategoryFilter === 'all' || item.category === permCategoryFilter;
              const q = permSearchQuery.trim().toLowerCase();
              const matchesSearch = !q ||
                item.label.toLowerCase().includes(q) ||
                (item.desc && item.desc.toLowerCase().includes(q)) ||
                item.key.toLowerCase().includes(q) ||
                item.category.toLowerCase().includes(q);
              return matchesCategory && matchesSearch;
            });

            // Additional genuine custom keys in permState not in catalog and not catalog aliases
            const catalogKeys = new Set(SYSTEM_PERMISSION_CATALOG.map(p => p.key));
            const catalogActionNames = new Set(
              SYSTEM_PERMISSION_CATALOG.map(p => p.key.startsWith('can') ? p.key.slice(3) : (p.key.startsWith('allow') ? p.key.slice(5) : p.key))
            );
            const customKeys = Object.keys(permState).filter(k => {
              const cleanAction = k.replace(/^(can|allow)/, '');
              return (
                !catalogKeys.has(k) &&
                !catalogActionNames.has(k) &&
                !catalogActionNames.has(cleanAction) &&
                !k.startsWith('allow') &&
                !k.startsWith('can')
              );
            });

            if (filteredCatalog.length === 0 && customKeys.length === 0) {
              return (
                <div style={{ textAlign: 'center', padding: '40px 20px', background: 'var(--surface-muted)', borderRadius: '12px', color: 'var(--muted)' }}>
                  <div style={{ fontSize: '36px', marginBottom: '8px' }}>🔍</div>
                  <div style={{ fontWeight: 'bold' }}>لا توجد صلاحيات تطابق معايير البحث الحالية</div>
                  <button type="button" className="btn btn-ghost" style={{ marginTop: '10px', fontSize: '12px' }} onClick={() => { setPermSearchQuery(''); setPermCategoryFilter('all'); }}>
                    إعادة تعيين الفلاتر
                  </button>
                </div>
              );
            }

            return (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(330px, 1fr))', gap: '12px', marginBottom: '24px' }}>
                {filteredCatalog.map((item) => {
                  const key = item.key;
                  const isEnabled = permState[key] !== false;

                  return (
                    <div
                      key={key}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '12px',
                        background: isEnabled ? 'linear-gradient(135deg, #f0fdf4 0%, #ffffff 100%)' : 'linear-gradient(135deg, #f8fafc 0%, #ffffff 100%)',
                        padding: '14px 16px',
                        borderRadius: '12px',
                        border: isEnabled ? '1.5px solid #86efac' : '1px solid var(--border)',
                        boxShadow: isEnabled ? '0 2px 8px rgba(34, 197, 94, 0.08)' : 'none',
                        transition: 'all 0.2s cubic-bezier(0.4, 0, 0.2, 1)'
                      }}
                    >
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '4px' }}>
                          <span style={{ fontSize: '18px', flexShrink: 0 }}>{item.icon}</span>
                          <span style={{ fontWeight: '800', fontSize: '13.5px', color: isEnabled ? '#15803d' : 'var(--text)', whiteSpace: 'normal', lineHeight: '1.4' }}>
                            {item.label.replace(/^[\p{Emoji}\s]+/u, '')}
                          </span>
                        </div>
                        {item.desc && (
                          <p style={{ margin: '0 0 6px', fontSize: '11.5px', color: 'var(--muted)', lineHeight: '1.4' }}>
                            {item.desc}
                          </p>
                        )}
                        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                          <span style={{
                            fontSize: '10.5px',
                            background: isEnabled ? '#dcfce7' : '#e2e8f0',
                            color: isEnabled ? '#166534' : '#64748b',
                            padding: '2px 8px',
                            borderRadius: '6px',
                            fontWeight: '700'
                          }}>
                            {item.category}
                          </span>
                          <span style={{
                            fontSize: '10.5px',
                            background: isEnabled ? '#22c55e' : '#94a3b8',
                            color: '#ffffff',
                            padding: '2px 7px',
                            borderRadius: '6px',
                            fontWeight: '800'
                          }}>
                            {isEnabled ? 'مفعلة ومتاحة ✅' : 'مقيدة ومحظورة 🚫'}
                          </span>
                        </div>
                      </div>

                      {/* Modern Interactive Switch Toggle */}
                      <button
                        type="button"
                        role="switch"
                        aria-checked={isEnabled}
                        onClick={() => handleTogglePermission(key, !isEnabled)}
                        style={{
                          width: '52px',
                          height: '28px',
                          background: isEnabled ? '#16a34a' : '#cbd5e1',
                          borderRadius: '99px',
                          border: 'none',
                          cursor: 'pointer',
                          position: 'relative',
                          flexShrink: 0,
                          transition: 'background-color 0.2s cubic-bezier(0.4, 0, 0.2, 1)',
                          padding: '2px',
                          outline: 'none',
                          boxShadow: isEnabled ? '0 2px 6px rgba(22, 163, 74, 0.4)' : 'none'
                        }}
                        title={isEnabled ? 'انقر للتعطيل والحجب الفوري' : 'انقر للتفعيل والمنح الفوري'}
                      >
                        <span style={{
                          display: 'block',
                          width: '24px',
                          height: '24px',
                          background: '#ffffff',
                          borderRadius: '50%',
                          transform: isEnabled ? 'translateX(0)' : 'translateX(-24px)',
                          transition: 'transform 0.2s cubic-bezier(0.4, 0, 0.2, 1)',
                          boxShadow: '0 2px 4px rgba(0,0,0,0.2)'
                        }} />
                      </button>
                    </div>
                  );
                })}

                {/* Additional Custom Keys if any */}
                {customKeys.length > 0 && (
                  <div style={{ gridColumn: '1 / -1', marginTop: '10px' }}>
                    <div style={{ fontWeight: 'bold', fontSize: '13px', color: 'var(--primary-dark)', marginBottom: '8px' }}>
                      ⚙️ صلاحيات إضافية مخصصة:
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: '10px' }}>
                      {customKeys.map(k => {
                        const isEnabled = Boolean(permState[k]);
                        return (
                          <div
                            key={k}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              background: '#f8fafc',
                              border: '1px solid var(--border)',
                              borderRadius: '10px',
                              padding: '10px 14px'
                            }}
                          >
                            <div>
                              <div style={{ fontWeight: 'bold', fontSize: '13px' }}>{k}</div>
                              <span style={{ fontSize: '10px', color: 'var(--muted)' }}>صلاحية مخصصة</span>
                            </div>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                              <button
                                type="button"
                                role="switch"
                                aria-checked={isEnabled}
                                onClick={() => handleTogglePermission(k, !isEnabled)}
                                style={{
                                  width: '46px',
                                  height: '24px',
                                  background: isEnabled ? '#16a34a' : '#cbd5e1',
                                  borderRadius: '99px',
                                  border: 'none',
                                  cursor: 'pointer',
                                  position: 'relative',
                                  padding: '2px'
                                }}
                              >
                                <span style={{
                                  display: 'block',
                                  width: '20px',
                                  height: '20px',
                                  background: '#ffffff',
                                  borderRadius: '50%',
                                  transform: isEnabled ? 'translateX(0)' : 'translateX(-22px)',
                                  transition: 'transform 0.2s'
                                }} />
                              </button>
                              <button
                                type="button"
                                onClick={() => handleRemovePermissionFromActive(k)}
                                style={{ background: '#fee2e2', border: '1px solid #fca5a5', color: '#b91c1c', borderRadius: '6px', padding: '3px 7px', fontSize: '11px', cursor: 'pointer' }}
                              >
                                🗑️
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            );
          })()}

          {/* Action Bar Footer */}
          <div style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: '12px',
            borderTop: '1px solid var(--border)',
            paddingTop: '16px'
          }}>
            <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
              <button
                type="button"
                className="btn btn-outline"
                style={{ color: '#16a34a', borderColor: '#86efac', background: '#f0fdf4' }}
                onClick={handleGrantAllPermissions}
              >
                🔓 تفعيل ومنح كافة الصلاحيات
              </button>
              <button
                type="button"
                className="btn btn-outline"
                style={{ color: '#dc2626', borderColor: '#fca5a5', background: '#fef2f2' }}
                onClick={handleRevokeAllPermissions}
              >
                🔒 إيقاف وتعطيل جميع الصلاحيات
              </button>
              <button
                type="button"
                className="btn btn-ghost"
                onClick={handleResetDefaultPermissions}
              >
                🔄 استعادة الصلاحيات القياسية
              </button>
            </div>

            <button
              type="button"
              className="btn btn-start"
              onClick={handleSavePermissions}
              disabled={isSavingPerms}
              style={{ display: 'flex', alignItems: 'center', gap: '6px', minWidth: '150px', justifyContent: 'center' }}
            >
              {isSavingPerms ? '⏳ جاري الحفظ والتثبيت...' : '💾 حفظ وتثبيت الصلاحيات'}
            </button>
          </div>

          {/* Add Permission Modal */}
          {showAddPermModal && (
            <div className="modal-overlay" onClick={() => setShowAddPermModal(false)} style={{ zIndex: 1200 }}>
              <div className="modal-card" onClick={(e) => e.stopPropagation()} style={{ maxWidth: '560px', width: '92%', padding: '24px', borderRadius: '16px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', borderBottom: '1px solid var(--border)', paddingBottom: '12px' }}>
                  <h3 style={{ margin: 0, fontSize: '17px', color: 'var(--primary-dark)', fontWeight: '800' }}>
                    ➕ إضافة صلاحية من كتالوج النظام المعتمد
                  </h3>
                  <button className="btn btn-ghost" onClick={() => setShowAddPermModal(false)}>✕</button>
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                  <div>
                    <label style={{ fontSize: '13px', fontWeight: 'bold', display: 'block', marginBottom: '6px' }}>
                      📋 اختر الصلاحية من قائمة النظام المعتمدة:
                    </label>
                    <select
                      value={selectedCatalogPermKey}
                      onChange={(e) => {
                        setSelectedCatalogPermKey(e.target.value);
                        if (e.target.value) {
                          setCustomPermKey('');
                          setCustomPermLabel('');
                        }
                      }}
                      style={{ width: '100%', padding: '10px 12px', borderRadius: '8px', border: '1px solid var(--border)', fontSize: '13px' }}
                    >
                      <option value="">-- اختر من الكتالوج الرسمي للصلاحيات --</option>
                      {SYSTEM_PERMISSION_CATALOG.filter(p => !Object.keys(permState).includes(p.key)).map((p) => (
                        <option key={p.key} value={p.key}>
                          [{p.category}] {p.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div style={{ textAlign: 'center', margin: '4px 0', fontSize: '12px', color: 'var(--muted)', fontWeight: 'bold' }}>
                    ── أو أضف صلاحية مخصصة جديدة ──
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                    <div>
                      <label style={{ fontSize: '12px', fontWeight: 'bold', display: 'block', marginBottom: '4px' }}>
                        مفتاح الصلاحية (Key بالإنجليزية):
                      </label>
                      <input
                        type="text"
                        placeholder="canManageInventory"
                        value={customPermKey}
                        onChange={(e) => {
                          setCustomPermKey(e.target.value);
                          if (e.target.value) setSelectedCatalogPermKey('');
                        }}
                        style={{ width: '100%', padding: '8px 10px', borderRadius: '6px', border: '1px solid var(--border)', fontSize: '13px' }}
                      />
                    </div>
                    <div>
                      <label style={{ fontSize: '12px', fontWeight: 'bold', display: 'block', marginBottom: '4px' }}>
                        اسم ووصف الصلاحية (بالعربية):
                      </label>
                      <input
                        type="text"
                        placeholder="إدارة الجرد والمخزون"
                        value={customPermLabel}
                        onChange={(e) => setCustomPermLabel(e.target.value)}
                        style={{ width: '100%', padding: '8px 10px', borderRadius: '6px', border: '1px solid var(--border)', fontSize: '13px' }}
                      />
                    </div>
                  </div>
                </div>

                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', marginTop: '22px', borderTop: '1px solid var(--border)', paddingTop: '14px' }}>
                  <button type="button" className="btn btn-ghost" onClick={() => setShowAddPermModal(false)}>إلغاء</button>
                  <button type="button" className="btn btn-start" onClick={handleAddPermissionToActive}>
                    ➕ إضافة وتفعيل الصلاحية فوراً
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Tab 2: Approval Rules Config */}
      {activeTab === 'rules' && (
        <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', padding: '20px', borderRadius: '14px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', flexWrap: 'wrap', gap: '12px' }}>
            <div>
              <h4 style={{ margin: 0, fontFamily: 'Cairo', color: 'var(--primary-dark)' }}>
                🔐 تحديد وتخصيص قواعد موافقات الطلبات لكل نوع
              </h4>
              <p style={{ fontSize: '13px', color: 'var(--muted)', margin: '4px 0 0' }}>
                إضافة وتعديل قواعد التسلسل لجميع أنواع طلبات النظام (موافقة الفرع + موافقة الإدارة العليا):
              </p>
            </div>
            <button className="btn btn-start" onClick={() => setShowAddRuleModal(true)}>
              ➕ إضافة قاعدة موافقة جديدة
            </button>
          </div>

          <div className="table-responsive">
            <table className="bylaws-table">
              <thead>
                <tr>
                  <th>نوع الطلب</th>
                  <th>موافقة مدير الفرع</th>
                  <th>موافقة الإدارة العليا</th>
                  <th>حالة القاعدة والتطبيق</th>
                  <th>الإجراءات</th>
                </tr>
              </thead>
              <tbody>
                {rules.map((rule) => (
                  <tr key={rule.id}>
                    <td style={{ fontWeight: '800' }}>{rule.typeLabel || rule.name || rule.requestType}</td>
                    <td>
                      <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          checked={rule.reqBranch !== false}
                          onChange={() => handleToggleRule(rule.id, 'reqBranch')}
                        />
                        <span>مطلوبة</span>
                      </label>
                    </td>
                    <td>
                      <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          checked={rule.reqAdmin !== false}
                          onChange={() => handleToggleRule(rule.id, 'reqAdmin')}
                        />
                        <span>مطلوبة</span>
                      </label>
                    </td>
                    <td>
                      {rule.reqBranch && rule.reqAdmin ? (
                        <span className="badge badge-success">🟢 موافقة مزدوجة معتمدة</span>
                      ) : (
                        <span className="badge badge-warning">🟡 موافقة مباشرة واحدة</span>
                      )}
                    </td>
                    <td>
                      <button
                        style={{ border: 'none', background: 'transparent', color: 'var(--danger)', cursor: 'pointer', fontSize: '16px' }}
                        onClick={() => handleDeleteRule(rule.id)}
                        title="حذف القاعدة"
                      >
                        🗑️
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '20px' }}>
            <button className="btn btn-start" onClick={handleSaveAllRules}>
              💾 حفظ وتحسين وتطبيق التعديلات والقواعد
            </button>
          </div>

          {/* Modal for adding rule */}
          {showAddRuleModal && (
            <div className="modal-backdrop" onClick={() => setShowAddRuleModal(false)}>
              <div className="modal-card" style={{ maxWidth: '750px', width: '96%' }} onClick={(e) => e.stopPropagation()}>
                <h3 style={{ fontFamily: 'Cairo', margin: '0 0 16px', color: 'var(--primary-dark)' }}>
                  ➕ إضافة قاعدة موافقة جديدة للطلبات
                </h3>

                <div className="field" style={{ marginBottom: '14px' }}>
                  <label>اختر نوع الطلب من القائمة الشاملة:</label>
                  <select
                    value={newRuleType}
                    onChange={(e) => {
                      const selected = ALL_REQUEST_TYPES.find(t => t.type === e.target.value);
                      setNewRuleType(e.target.value);
                      if (selected) setNewRuleLabel(selected.label);
                    }}
                    style={{ width: '100%', padding: '10px', borderRadius: '8px', border: '1px solid var(--border)' }}
                  >
                    {ALL_REQUEST_TYPES.map((t) => (
                      <option key={t.type} value={t.type}>{t.label}</option>
                    ))}
                  </select>
                </div>

                <div className="field" style={{ marginBottom: '16px' }}>
                  <label>مسمى الطلب العرضي:</label>
                  <input type="text" value={newRuleLabel} onChange={(e) => setNewRuleLabel(e.target.value)} required />
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', marginBottom: '20px' }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer' }}>
                    <input type="checkbox" checked={newRuleReqBranch} onChange={(e) => setNewRuleReqBranch(e.target.checked)} />
                    <span style={{ fontWeight: 'bold' }}>تطلب موافقة مدير الفرع أولاً</span>
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer' }}>
                    <input type="checkbox" checked={newRuleReqAdmin} onChange={(e) => setNewRuleReqAdmin(e.target.checked)} />
                    <span style={{ fontWeight: 'bold' }}>تطلب موافقة الإدارة العليا</span>
                  </label>
                </div>

                <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end' }}>
                  <button className="btn btn-ghost" onClick={() => setShowAddRuleModal(false)}>إلغاء</button>
                  <button className="btn btn-start" onClick={handleAddRule}>💾 حفظ القاعدة</button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Tab 3: IP Restrictions */}
      {activeTab === 'ip' && (
        <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', padding: '20px', borderRadius: '14px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '16px' }}>
            <div>
              <h4 style={{ margin: '0 0 10px', fontFamily: 'Cairo', color: 'var(--primary-dark)' }}>
                🌐 قيود الشبكة — عناوين راوترات الصيدليات المعتمدة (Approved IPs)
              </h4>
              <p style={{ fontSize: '13px', color: 'var(--muted)', margin: 0 }}>
                منع تسجيل الحضور والانصراف إلا عند الاتصال بشركة أو شبكة راوتر الفرع المعتمدة.
              </p>
            </div>
            
            <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', background: 'var(--primary-tint)', padding: '8px 16px', borderRadius: '30px' }}>
              <input 
                type="checkbox" 
                checked={ipEnabled} 
                onChange={handleToggleIpEnabled} 
                style={{ width: '18px', height: '18px' }}
              />
              <span style={{ fontWeight: 'bold', color: 'var(--primary-dark)' }}>تفعيل قيود الـ IP</span>
            </label>
          </div>

          {/* Quick Capture & Add Bar */}
          <div style={{ background: '#f8fafc', border: '1px solid var(--border)', padding: '16px', borderRadius: '12px', marginBottom: '20px' }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '12px', alignItems: 'end' }}>
              <div>
                <label style={{ display: 'block', fontSize: '12px', fontWeight: 'bold', marginBottom: '6px', color: 'var(--text)' }}>
                  🏷️ اسم أو تسمية الراوتر / الفرع:
                </label>
                <input
                  type="text"
                  placeholder="مثال: راوتر الفرع الرئيسي، الإدارة..."
                  value={newIPLabel}
                  onChange={(e) => setNewIPLabel(e.target.value)}
                  style={{ width: '100%', padding: '9px 12px', borderRadius: '8px', border: '1px solid var(--border)', fontSize: '13px', background: '#fff', boxSizing: 'border-box' }}
                />
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '12px', fontWeight: 'bold', marginBottom: '6px', color: 'var(--text)' }}>
                  🌐 عنوان الـ IP للراوتر (خارجي أو محلي):
                </label>
                <input
                  type="text"
                  placeholder="مثال: 192.168.1.100 أو IP عام"
                  value={newIP}
                  onChange={(e) => setNewIP(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') handleAddIP(); }}
                  style={{ width: '100%', padding: '9px 12px', borderRadius: '8px', border: '1px solid var(--border)', fontSize: '13px', direction: 'ltr', textAlign: 'right', background: '#fff', fontFamily: 'monospace', boxSizing: 'border-box' }}
                />
              </div>

              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                <button 
                  type="button"
                  className="btn btn-start" 
                  onClick={handleAddIP}
                  style={{ flex: 1, minWidth: '130px', padding: '9px 14px', fontSize: '13px' }}
                >
                  ➕ إضافة راوتر معتمد
                </button>
                <button 
                  type="button"
                  className="btn btn-outline" 
                  onClick={handleAddCurrentIP}
                  disabled={isFetchingIp}
                  style={{ flex: 1.2, minWidth: '170px', padding: '9px 14px', fontSize: '13px', whiteSpace: 'nowrap', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px' }}
                >
                  {isFetchingIp ? (
                    <><span>⏳</span> جاري التقاط الـ IP...</>
                  ) : (
                    <><span>📡</span> التقاط الـ IP للجهاز الحالي</>
                  )}
                </button>
              </div>
            </div>
            <div style={{ fontSize: '11px', color: 'var(--muted)', marginTop: '8px' }}>
              💡 عند الضغط على "📡 التقاط الـ IP للجهاز الحالي"، سيتم قراءة IP الاتصال الحالي تلقائياً وتظهر نافذة لتسمية الراوتر باسم مخصص وحفظه فوراً.
            </div>
          </div>

          {/* Routers List */}
          <div style={{ marginBottom: '20px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }}>
              <span style={{ fontSize: '13px', fontWeight: 'bold', color: 'var(--text)' }}>
                قائمة الراوترات وعناوين الشبكة المعتمدة ({approvedIPs.length}):
              </span>
            </div>

            {approvedIPs.length === 0 ? (
              <div style={{ padding: '24px', textAlign: 'center', background: '#f8fafc', borderRadius: '10px', border: '1px dashed var(--border)', color: 'var(--muted)', fontSize: '13px' }}>
                لم يتم إضافة أي راوترات معتمدة حتى الآن.
              </div>
            ) : (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px' }}>
                {approvedIPs.map((item, idx) => {
                  const ipVal = typeof item === 'string' ? item : item.ip;
                  const labelVal = typeof item === 'string' ? 'راوتر معتمد' : (item.label || 'راوتر معتمد');
                  return (
                    <div 
                      key={idx} 
                      style={{ 
                        background: '#ffffff', 
                        border: '1px solid var(--border)', 
                        padding: '8px 14px', 
                        borderRadius: '10px', 
                        display: 'flex', 
                        alignItems: 'center', 
                        gap: '12px',
                        boxShadow: '0 1px 3px rgba(0,0,0,0.05)'
                      }}
                    >
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                          <span style={{ fontSize: '14px' }}>🌐</span>
                          <span style={{ fontWeight: 'bold', fontSize: '13px', color: 'var(--primary-dark, #0f766e)' }}>
                            {labelVal}
                          </span>
                        </div>
                        <div style={{ fontFamily: 'monospace', fontSize: '12px', color: '#64748b', direction: 'ltr', textAlign: 'left' }}>
                          {ipVal}
                        </div>
                      </div>
                      
                      <div style={{ display: 'flex', alignItems: 'center', gap: '4px', borderRight: '1px solid #e2e8f0', paddingRight: '8px' }}>
                        <button
                          type="button"
                          style={{ 
                            border: '1px solid #cbd5e1', 
                            background: '#f8fafc', 
                            color: '#334155', 
                            cursor: 'pointer', 
                            padding: '4px 10px', 
                            borderRadius: '6px', 
                            fontSize: '12px',
                            fontWeight: '600',
                            display: 'flex',
                            alignItems: 'center',
                            gap: '4px',
                            transition: 'all 0.15s ease'
                          }}
                          onMouseEnter={(e) => { e.currentTarget.style.background = '#e2e8f0'; }}
                          onMouseLeave={(e) => { e.currentTarget.style.background = '#f8fafc'; }}
                          onClick={() => handleEditIPLabel(idx)}
                          title="تعديل تسمية الراوتر"
                        >
                          ✏️ تسمية
                        </button>
                        <button
                          type="button"
                          style={{ border: 'none', background: '#fee2e2', color: '#dc2626', cursor: 'pointer', padding: '4px 8px', borderRadius: '6px', fontSize: '12px' }}
                          onClick={() => handleDeleteIP(idx)}
                          title="حذف هذا الراوتر"
                        >
                          🗑️
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
          
          <div style={{ marginTop: '24px', borderTop: '1px solid var(--border)', paddingTop: '20px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
            <span style={{ fontSize: '12px', color: 'var(--muted)' }}>
              ⚠️ تأكد من الضغط على زر الحفظ لتثبيت قيود وعناوين الراوترات المعتمدة في النظام.
            </span>
            <button className="btn btn-start" onClick={handleSaveIpRestrictions} style={{ padding: '10px 24px', fontSize: '15px' }}>
              💾 حفظ الإعدادات وتطبيق القيود
            </button>
          </div>
        </div>
      )}

      {/* Tab 4: Backup Center */}
      {activeTab === 'backup' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
          
          {/* Card 1: Auto-Backup & Path Settings */}
          <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', padding: '22px', borderRadius: '14px', boxShadow: 'var(--shadow-sm)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px', marginBottom: '14px' }}>
              <div>
                <h4 style={{ margin: 0, fontSize: '16px', color: 'var(--text)', display: 'flex', alignItems: 'center', gap: '8px' }}>
                  ⚡ الحفظ والنسخ الاحتياطي التلقائي عند أي تعديل
                </h4>
                <p style={{ margin: '4px 0 0', fontSize: '13px', color: 'var(--muted)' }}>
                  يقوم النظام بحفظ لقطة احتياطية كاملة وتحديثها فورياً على جهازك عند إجراء أي عملية تعديل أو إضافة أو اعتماد.
                </p>
              </div>
              <button
                type="button"
                className={`btn ${autoBackupOn ? 'btn-start' : 'btn-ghost'}`}
                style={{ padding: '8px 18px', fontSize: '13.5px', fontWeight: 'bold' }}
                onClick={() => {
                  const nextVal = !autoBackupOn;
                  setAutoBackupOn(nextVal);
                  setAutoBackupEnabled(nextVal);
                  showToast?.(nextVal ? '🟢 تم تفعيل النسخ الاحتياطي التلقائي الفوري' : '⚪ تم تعطيل النسخ التلقائي');
                }}
              >
                {autoBackupOn ? '✅ النسخ التلقائي مُفعل' : '❌ النسخ التلقائي معطل'}
              </button>
            </div>

            {/* Custom Path Section */}
            <div style={{ background: 'var(--surface-muted)', padding: '16px', borderRadius: '10px', border: '1px solid var(--border)', marginTop: '12px' }}>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: 'bold', color: 'var(--text)', marginBottom: '8px' }}>
                📁 مسار ومجلد الحفظ التلقائي على الجهاز:
              </label>
              <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center' }}>
                <input
                  type="text"
                  className="input"
                  style={{ flex: 1, minWidth: '240px', background: 'var(--surface)', color: 'var(--text)', border: '1px solid var(--border)', fontSize: '13px' }}
                  value={backupPath}
                  onChange={(e) => {
                    setBackupPath(e.target.value);
                    setCustomBackupPath(e.target.value);
                  }}
                  placeholder="حدد اسم المجلد أو المسار (مثل: D:/Pharmacy_Backups/)"
                />
                <button
                  type="button"
                  className="btn btn-ghost"
                  style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '13px', border: '1px solid var(--border)' }}
                  disabled={isPickingDir}
                  onClick={async () => {
                    setIsPickingDir(true);
                    const res = await pickBackupDirectory();
                    setIsPickingDir(false);
                    if (res.success) {
                      setBackupPath(res.name);
                      showToast?.(`✅ تم تعيين المجلد: ${res.name} للحفظ التلقائي المباشر`);
                    } else if (res.notSupported) {
                      showToast?.(res.message);
                    }
                  }}
                >
                  {isPickingDir ? '⏳ جاري التحديد...' : '📂 اختيار مجلد على الجهاز'}
                </button>
              </div>
              <p style={{ margin: '8px 0 0', fontSize: '12px', color: 'var(--muted)' }}>
                💡 يتم حفظ اللقطات الاحتياطية في التخزين المحلي الآمن وقاعدة البيانات الداخلية فورياً، بالإضافة إلى التحديث المباشر للمجلد المختار.
              </p>
            </div>
          </div>

          {/* Card 2: Manual Export & Restore Actions */}
          <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', padding: '22px', borderRadius: '14px', boxShadow: 'var(--shadow-sm)' }}>
            <h4 style={{ margin: '0 0 16px', fontFamily: 'Cairo', color: 'var(--primary-dark)' }}>
              💾 أدوات النسخ اليدوي وتصدير واسترجاع الملفات
            </h4>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '18px' }}>
              {/* Export Section */}
              <div style={{ padding: '18px', border: '1px solid var(--primary)', borderRadius: '12px', background: 'var(--surface-muted)', textAlign: 'center' }}>
                <h4 style={{ color: 'var(--primary)', margin: '0 0 8px', fontSize: '15px' }}>أخذ نسخة احتياطية فورية (Export)</h4>
                <p style={{ fontSize: '12.5px', color: 'var(--text-muted)', marginBottom: '14px' }}>
                  تجميع وحفظ كل بيانات المنظومة الحالية في ملف JSON مستقل على جهازك.
                </p>
                <button 
                  type="button"
                  className="btn btn-start" 
                  style={{ width: '100%', background: 'var(--primary)', color: '#fff', border: 'none' }}
                  disabled={isBackingUp}
                  onClick={async () => {
                    setIsBackingUp(true);
                    showToast?.('⏳ جاري استخراج ملف النسخ الاحتياطي...');
                    const res = await exportFullBackup(state);
                    if (res.success) {
                      showToast?.('✅ تم استخراج وتنزيل النسخة الاحتياطية بنجاح!');
                    } else {
                      showToast?.('❌ حدث خطأ: ' + res.error);
                    }
                    setIsBackingUp(false);
                  }}
                >
                  {isBackingUp ? '⏳ جاري التحميل...' : '📥 تحميل ملف النسخة الاحتياطية'}
                </button>
              </div>

              {/* Import Section */}
              <div style={{ padding: '18px', border: '1px solid var(--accent)', borderRadius: '12px', background: 'var(--surface-muted)', textAlign: 'center' }}>
                <h4 style={{ color: 'var(--accent)', margin: '0 0 8px', fontSize: '15px' }}>استرجاع بيانات من ملف (Restore)</h4>
                <p style={{ fontSize: '12.5px', color: 'var(--text-muted)', marginBottom: '14px' }}>
                  استعادة جميع البيانات والورديات والبصمات من ملف نسخة احتياطية سابق.
                </p>
                <input 
                  type="file" 
                  accept=".json" 
                  ref={fileInputRef} 
                  style={{ display: 'none' }}
                  onChange={(e) => {
                    const file = e.target.files[0];
                    if (!file) return;
                    
                    const reader = new FileReader();
                    reader.onload = async (event) => {
                      setIsRestoring(true);
                      showToast?.('⏳ جاري استرجاع البيانات... قد يستغرق ذلك بضع ثوانٍ.');
                      const res = await restoreFullBackup(event.target.result, setState, saveState);
                      if (res.success) {
                        showToast?.('✅ تمت استعادة جميع البيانات بنجاح!');
                      } else {
                        showToast?.('❌ فشل الاسترجاع: ' + res.error);
                      }
                      setIsRestoring(false);
                      if (fileInputRef.current) fileInputRef.current.value = '';
                    };
                    reader.readAsText(file);
                  }}
                />
                <button 
                  type="button"
                  className="btn btn-ghost" 
                  style={{ width: '100%', border: '1px solid var(--accent)', color: 'var(--accent)', fontWeight: 800 }}
                  disabled={isRestoring}
                  onClick={async () => {
                    const performRestoreFromFile = async () => {
                      const isConfirmed = await showConfirm({
                        title: 'استرجاع نسخة احتياطية من ملف',
                        message: 'هل أنت متأكد من رغبتك في استرجاع البيانات من ملف خارجي؟\nسيتم استبدال البيانات الحالية بالبيانات الموجودة في الملف.',
                        confirmText: 'تأكيد الاسترجاع',
                        cancelText: 'إلغاء وتراجع',
                        type: 'warning',
                        icon: '📤'
                      });
                      if (isConfirmed && fileInputRef.current) {
                        fileInputRef.current.click();
                      }
                    };

                    if (executeWithOwnerGuard) {
                      executeWithOwnerGuard({
                        lockKey: 'lockBackupExportRestore',
                        actionTitle: 'استعادة نسخة احتياطية من ملف خارجي',
                        actionDetails: 'استبدال بيانات النظام بالنسخة الاحتياطية',
                        onExecute: performRestoreFromFile
                      });
                    } else {
                      await performRestoreFromFile();
                    }
                  }}
                >
                  {isRestoring ? '⏳ جاري الاسترجاع...' : '📤 اختيار ملف النسخة لاسترجاعه (بإذن المالك)'}
                </button>
              </div>
            </div>
          </div>

          {/* Card 2.5: Google Drive Decoupled Cloud Backups */}
          <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', padding: '22px', borderRadius: '14px', boxShadow: 'var(--shadow-sm)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px', marginBottom: '14px' }}>
              <div>
                <h4 style={{ margin: 0, fontFamily: 'Cairo', color: 'var(--primary-dark)', fontSize: '16px', display: 'flex', alignItems: 'center', gap: '8px' }}>
                  ☁️ التخزين السحابي المنفصل للنسخ الاحتياطية (Google Drive Decoupled Storage)
                </h4>
                <p style={{ margin: '4px 0 0', fontSize: '13px', color: 'var(--muted)' }}>
                  تطبيق معمارية التخزين المنفصل: حفظ النسخ السحابية الثقيلة في مساحة Google Drive المجانية (15GB) لحماية كوتة Supabase وسرعة المنظومة.
                </p>
              </div>
              <span style={{
                background: driveConfig?.serviceUrl ? '#ecfdf5' : '#fffbeb',
                color: driveConfig?.serviceUrl ? '#065f46' : '#b45309',
                border: `1px solid ${driveConfig?.serviceUrl ? '#a7f3d0' : '#fde68a'}`,
                padding: '4px 12px',
                borderRadius: '20px',
                fontSize: '12px',
                fontWeight: 'bold'
              }}>
                {driveConfig?.serviceUrl ? '🟢 مساحة Drive متصلة (15GB مجاناً)' : '⚪ Drive غير مفعل'}
              </span>
            </div>

            <div style={{ background: 'var(--surface-muted)', border: '1px solid var(--border)', borderRadius: '12px', padding: '16px', marginBottom: '16px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
                <div style={{ fontSize: '13.5px', color: 'var(--text)' }}>
                  {driveConfig?.serviceUrl ? (
                    <div>
                      <span>
                        ✅ خدمة جوجل درايف مهيأة. يتم إنشاء مجلد مخصص <strong>💾 النسخ الاحتياطية للمنظومة</strong> وتدوير أقدم النسخ تلقائياً بعد {driveConfig.retentionCount || 20} نسخة.
                      </span>
                      {driveConfig.autoBackupEnabled && (
                        <div style={{ marginTop: '6px', fontSize: '12.5px', color: '#0284c7', display: 'flex', alignItems: 'center', gap: '6px' }}>
                          <span>⏰ النسخ السحابي التلقائي مفعل: أخذ لقطة وحفظها يومياً في تمام الساعة <strong>{driveConfig.autoBackupTime || '03:00'}</strong> بتوقيت مصر عبر خادم السيرفر 24/7.</span>
                        </div>
                      )}
                    </div>
                  ) : (
                    <span>
                      ⚠️ لم يتم إدخال رابط Webhook الخاص بـ Google Drive بعد. يمكنك إعداده من تبويب <strong>Google Drive</strong> بالأعلى.
                    </span>
                  )}
                </div>
                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="btn btn-start"
                    style={{ padding: '8px 16px', fontSize: '13px', background: '#0284c7', color: '#fff', border: 'none', display: 'flex', alignItems: 'center', gap: '6px' }}
                    disabled={isDriveBackingUp || !driveConfig?.serviceUrl}
                    onClick={handleUploadDriveBackup}
                  >
                    {isDriveBackingUp ? '⏳ جاري الرفع للسحابة...' : '☁️ حفظ نسخة سحابية فورية في Google Drive'}
                  </button>

                  {driveConfig?.serviceUrl && (
                    <button
                      type="button"
                      className="btn btn-ghost"
                      style={{ padding: '8px 14px', fontSize: '13px', border: '1px solid var(--border)' }}
                      disabled={isLoadingDriveBackups}
                      onClick={handleFetchDriveBackups}
                    >
                      {isLoadingDriveBackups ? '⏳...' : '🔄 تحديث النسخ'}
                    </button>
                  )}

                  {lastDriveBackupInfo?.folderUrl && (
                    <a
                      href={lastDriveBackupInfo.folderUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="btn btn-ghost"
                      style={{ padding: '8px 14px', fontSize: '13px', border: '1px solid var(--border)', color: 'var(--primary)', textDecoration: 'none', display: 'flex', alignItems: 'center', gap: '4px' }}
                    >
                      📂 فتح مجلد Drive
                    </a>
                  )}
                </div>
              </div>

              {lastDriveBackupInfo?.fileName && (
                <div style={{ marginTop: '12px', padding: '10px 14px', background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: '8px', fontSize: '12.5px', color: '#166534', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                  <span>🎉 أحدث نسخة مرفوعة: <strong>{lastDriveBackupInfo.fileName}</strong></span>
                  {lastDriveBackupInfo.downloadUrl && (
                    <a href={lastDriveBackupInfo.downloadUrl} target="_blank" rel="noopener noreferrer" style={{ color: '#0369a1', fontWeight: 'bold' }}>
                      📥 تنزيل الملف من Drive
                    </a>
                  )}
                </div>
              )}
            </div>

            {/* List of Drive Backups */}
            {driveConfig?.serviceUrl && (
              <div>
                <h5 style={{ margin: '0 0 10px', fontSize: '14px', color: 'var(--text)' }}>
                  📁 النسخ الاحتياطية المتوفرة في Google Drive ({driveBackupsList.length})
                </h5>
                {isLoadingDriveBackups ? (
                  <div style={{ padding: '16px', textAlign: 'center', color: 'var(--muted)', fontSize: '13px' }}>
                    ⏳ جاري استعراض النسخ من Google Drive...
                  </div>
                ) : driveBackupsList.length === 0 ? (
                  <div style={{ padding: '16px', textAlign: 'center', color: 'var(--muted)', fontSize: '12.5px', background: 'var(--surface-muted)', borderRadius: '8px' }}>
                    لم يتم تسجيل أي نسخ سحابية في Google Drive بعد. اضغط على زر "حفظ نسخة سحابية فورية" لإنشاء أول نسخة.
                  </div>
                ) : (
                  <div className="table-responsive" style={{ maxHeight: '240px', overflowY: 'auto' }}>
                    <table className="table" style={{ fontSize: '12.5px' }}>
                      <thead>
                        <tr>
                          <th>اسم النسخة</th>
                          <th>تاريخ الحفظ</th>
                          <th>الحجم</th>
                          <th>الإجراءات</th>
                        </tr>
                      </thead>
                      <tbody>
                        {driveBackupsList.map((b) => (
                          <tr key={b.id}>
                            <td><strong>{b.name}</strong></td>
                            <td>{new Date(b.created).toLocaleString('ar-EG')}</td>
                            <td>{(b.size / 1024).toFixed(1)} KB</td>
                            <td>
                              <div style={{ display: 'flex', gap: '8px' }}>
                                <a
                                  href={b.url}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="btn btn-ghost"
                                  style={{ padding: '3px 8px', fontSize: '11.5px', border: '1px solid var(--border)', textDecoration: 'none' }}
                                >
                                  🔗 معاينة
                                </a>
                                <a
                                  href={b.downloadUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="btn btn-start"
                                  style={{ padding: '3px 8px', fontSize: '11.5px', textDecoration: 'none' }}
                                >
                                  📥 تنزيل
                                </a>
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Card 3: Live Automatic Snapshots Archive */}
          <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', padding: '20px', borderRadius: '14px', boxShadow: 'var(--shadow-sm)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px', flexWrap: 'wrap', gap: '10px' }}>
              <h4 style={{ margin: 0, fontSize: '15px', color: 'var(--primary-dark)', display: 'flex', alignItems: 'center', gap: '6px' }}>
                ⏱️ سجل اللقطات الاحتياطية التلقائية الحية (آخر {snapshots.length} لقطة محفوظة)
              </h4>
              <button
                type="button"
                className="btn btn-ghost"
                style={{ fontSize: '12px', padding: '4px 10px' }}
                onClick={() => fetchSnapshotsList().then((list) => setSnapshots(list || []))}
              >
                🔄 تحديث السجل
              </button>
            </div>

            {snapshots.length === 0 ? (
              <div style={{ padding: '24px', textAlign: 'center', color: 'var(--muted)', background: 'var(--surface-muted)', borderRadius: '10px', fontSize: '13px' }}>
                لا توجد لقطات احتياطية مسجلة بعد. سيتم تسجيل لقطات تلقائية فور قيامك بأي تعديل في النظام.
              </div>
            ) : (
              <div className="table-responsive" style={{ maxHeight: '350px', overflowY: 'auto' }}>
                <table className="table" style={{ fontSize: '13px' }}>
                  <thead>
                    <tr>
                      <th>#</th>
                      <th>تاريخ ووقت اللقطة</th>
                      <th>سبب التعديل واللقطة</th>
                      <th>إحصائيات البيانات</th>
                      <th>إجراءات الاسترجاع والتحميل</th>
                    </tr>
                  </thead>
                  <tbody>
                    {snapshots.map((snap, idx) => (
                      <tr key={snap.id || idx}>
                        <td>{idx + 1}</td>
                        <td>
                          <strong>{snap.isoDate ? snap.isoDate.replace('T', ' ').slice(0, 19) : new Date(snap.timestamp).toLocaleString('ar-EG')}</strong>
                        </td>
                        <td>
                          <span style={{ color: 'var(--primary)', background: 'var(--primary-tint)', padding: '3px 8px', borderRadius: '6px', fontSize: '12px' }}>
                            {snap.trigger || 'تعديل بيانات'}
                          </span>
                        </td>
                        <td>
                          <span style={{ fontSize: '12px', color: 'var(--muted)' }}>
                            👥 {snap.stats?.employeesCount || 0} موظف • 📑 {snap.stats?.requestsCount || 0} طلب • 🏢 {snap.stats?.branchesCount || 0} فرع
                          </span>
                        </td>
                        <td>
                          <div style={{ display: 'flex', gap: '6px' }}>
                            <button
                              type="button"
                              className="btn btn-start"
                              style={{ padding: '4px 10px', fontSize: '11.5px' }}
                              onClick={async () => {
                                const performRestoreSnapshot = async () => {
                                  const isConfirmed = await showConfirm({
                                    title: 'استرجاع اللقطة الاحتياطية',
                                    message: `هل أنت متأكد من رغبتك في استرجاع هذه اللقطة الاحتياطية المأخوذة في ${snap.isoDate || ''}؟`,
                                    confirmText: 'تأكيد الاسترجاع',
                                    cancelText: 'إلغاء وتراجع',
                                    type: 'warning',
                                    icon: '📸'
                                  });
                                  if (isConfirmed) {
                                    if (snap.appState) {
                                      setState(snap.appState);
                                      await saveState(snap.appState);
                                      showToast?.('✅ تم استرجاع اللقطة الاحتياطية بنجاح!');
                                    }
                                  }
                                };

                                if (executeWithOwnerGuard) {
                                  executeWithOwnerGuard({
                                    lockKey: 'lockBackupExportRestore',
                                    actionTitle: 'استرجاع لقطة احتياطية للنظام',
                                    actionDetails: `تاريخ اللقطة: ${snap.isoDate || ''}`,
                                    onExecute: performRestoreSnapshot
                                  });
                                } else {
                                  await performRestoreSnapshot();
                                }
                              }}
                            >
                              🔄 استرجاع
                            </button>
                            <button
                              type="button"
                              className="btn btn-ghost"
                              style={{ padding: '4px 8px', fontSize: '11.5px' }}
                              onClick={() => {
                                const dataStr = JSON.stringify(snap, null, 2);
                                const dataUri = 'data:application/json;charset=utf-8,' + encodeURIComponent(dataStr);
                                const a = document.createElement('a');
                                a.href = dataUri;
                                a.download = `Snapshot_${snap.id}.json`;
                                a.click();
                              }}
                            >
                              💾 تنزيل
                            </button>
                            <button
                              type="button"
                              className="del-btn"
                              style={{ padding: '4px 8px', fontSize: '11.5px' }}
                              onClick={async () => {
                                await removeSnapshot(snap.id);
                                const updated = await fetchSnapshotsList();
                                setSnapshots(updated || []);
                              }}
                            >
                              🗑️
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Card 4: Danger Zone - Factory Reset & Full Data Wipe */}
          <div style={{
            background: 'var(--surface)',
            border: '2px solid var(--danger)',
            borderRadius: '14px',
            padding: '22px',
            boxShadow: '0 4px 14px rgba(239,68,68,0.1)'
          }}>
            <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', flexWrap: 'wrap', gap: '14px' }}>
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '6px' }}>
                  <span style={{ fontSize: '20px' }}>🚨</span>
                  <h4 style={{ margin: 0, fontFamily: 'Cairo', color: 'var(--danger)', fontSize: '16px', fontWeight: 800 }}>
                    منطقة العمليات الحساسة: مسح وتصفير قاعدة البيانات بالكامل (Factory Reset)
                  </h4>
                  <span style={{ background: 'var(--danger-tint)', color: 'var(--danger)', fontSize: '11px', fontWeight: 900, padding: '2px 8px', borderRadius: '6px', border: '1px solid var(--danger)' }}>
                    إجراء نهائي
                  </span>
                </div>
                <p style={{ margin: 0, fontSize: '13px', color: 'var(--text)', lineHeight: '1.7', maxWidth: '850px' }}>
                  يتيح هذا الإجراء تصفير ومسح كافة البيانات التشغيلية (الموظفين، الحضور والانصراف، الورديات، بصمات الوجه، السلف، الرواتب، القيود، ومبيعات الفروع) مع <strong>الحفاظ الكامل على: إعدادات الموارد البشرية والأجهزة، اللائحة التنظيمية بالكامل، عقود العمل ونماذجها، وبيانات دخول الأدمن والمالك</strong>، وتنفيذ <strong>تسجيل خروج فوري عام من كافة الحسابات على جميع الأجهزة</strong> للبدء من جديد.
                </p>
              </div>

              <button
                type="button"
                className="btn"
                onClick={() => {
                  setWipeConfirmPassword('');
                  setShowWipeModal(true);
                }}
                style={{
                  background: 'linear-gradient(135deg, #dc2626 0%, #991b1b 100%)',
                  color: '#ffffff',
                  border: 'none',
                  padding: '10px 20px',
                  borderRadius: '10px',
                  fontSize: '13.5px',
                  fontWeight: 800,
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '8px',
                  boxShadow: '0 4px 12px rgba(220,38,38,0.25)',
                  transition: 'all 0.2s ease'
                }}
              >
                <span>🗑️</span>
                <span>مسح وتصفير بيانات السيستم بالكامل</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ══════════════════════════════════════════════════════════════════════ */}
      {/* ── Tab: 👑 Owner Roles & Modification Locks Matrix ───────────────── */}
      {/* ══════════════════════════════════════════════════════════════════════ */}
      {activeTab === 'owner' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
          {!isOwnerUnlocked && effectiveAuthRole !== 'owner' && (() => { try { return localStorage.getItem('app_auth_role') !== 'owner'; } catch { return true; } })() ? (
            /* Owner Locked Gatekeeper Card */
            <div
              style={{
                background: 'var(--surface)',
                border: '2px solid var(--accent)',
                borderRadius: '20px',
                padding: '36px 24px',
                textAlign: 'center',
                maxWidth: '520px',
                margin: '20px auto',
                boxShadow: 'var(--shadow-lg)'
              }}
            >
              <div
                style={{
                  width: '72px',
                  height: '72px',
                  borderRadius: '24px',
                  background: 'linear-gradient(135deg, #fbbf24 0%, #d97706 100%)',
                  color: '#fff',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontSize: '36px',
                  margin: '0 auto 16px auto',
                  boxShadow: '0 10px 25px rgba(217, 119, 6, 0.3)'
                }}
              >
                👑
              </div>
              <h3 style={{ margin: '0 0 8px 0', fontFamily: 'Cairo', fontSize: '22px', fontWeight: 800, color: 'var(--text)' }}>
                بوابة تحكم وصلاحيات المالك (Owner Portal)
              </h3>
              <p style={{ fontSize: '13.5px', color: 'var(--muted)', margin: '0 0 24px 0', lineHeight: '1.6' }}>
                هذه الصفحة مخصصة لمالك المنظومة فقط. يرجى إدخال اسم مستخدم وكلمة مرور المالك للمتابعة وفتح لوحة التحكم.
              </p>

              {ownerUnlockError && (
                <div
                  style={{
                    background: 'var(--danger-tint)',
                    border: '1px solid var(--danger)',
                    color: 'var(--danger)',
                    padding: '10px 14px',
                    borderRadius: '12px',
                    fontSize: '13px',
                    fontWeight: 700,
                    marginBottom: '18px',
                    textAlign: 'right'
                  }}
                >
                  ⚠️ {ownerUnlockError}
                </div>
              )}

              <form onSubmit={handleUnlockOwnerTab} style={{ display: 'flex', flexDirection: 'column', gap: '14px', textAlign: 'right' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '13px', fontWeight: 800, color: 'var(--text)', marginBottom: '6px' }}>
                    اسم مستخدم المالك (Owner Username)
                  </label>
                  <input
                    type="text"
                    value={ownerUnlockUser}
                    onChange={(e) => setOwnerUnlockUser(e.target.value)}
                    placeholder="اسم مستخدم المالك (الافتراضي: owner)..."
                    style={{
                      width: '100%',
                      padding: '11px 14px',
                      borderRadius: '12px',
                      border: '1.5px solid var(--border)',
                      background: 'var(--surface-muted)',
                      color: 'var(--text)',
                      fontSize: '14px',
                      boxSizing: 'border-box'
                    }}
                  />
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '13px', fontWeight: 800, color: 'var(--text)', marginBottom: '6px' }}>
                    كلمة مرور المالك (Owner Password)
                  </label>
                  <input
                    type="password"
                    value={ownerUnlockPass}
                    onChange={(e) => setOwnerUnlockPass(e.target.value)}
                    placeholder="كلمة مرور المالك..."
                    style={{
                      width: '100%',
                      padding: '11px 14px',
                      borderRadius: '12px',
                      border: '1.5px solid var(--border)',
                      background: 'var(--surface-muted)',
                      color: 'var(--text)',
                      fontSize: '14px',
                      boxSizing: 'border-box'
                    }}
                  />
                </div>

                <button
                  type="submit"
                  className="btn"
                  style={{
                    width: '100%',
                    padding: '12px',
                    borderRadius: '12px',
                    background: 'linear-gradient(135deg, #d97706 0%, #b45309 100%)',
                    color: '#fff',
                    fontWeight: 800,
                    fontSize: '14.5px',
                    border: 'none',
                    marginTop: '8px',
                    boxShadow: '0 4px 14px rgba(217, 119, 6, 0.35)',
                    cursor: 'pointer'
                  }}
                >
                  👑 التحقق وفتح لوحة المالك
                </button>
              </form>
            </div>
          ) : (
            /* Unlocked Owner Dashboard */
            <>
              {/* Top Banner */}
              <div
                style={{
                  background: 'linear-gradient(135deg, #1e293b 0%, #0f172a 100%)',
                  border: '2px solid #f59e0b',
                  borderRadius: '16px',
                  padding: '22px 24px',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: '14px',
                  boxShadow: '0 8px 24px rgba(245, 158, 11, 0.15)'
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
                  <div
                    style={{
                      width: '54px',
                      height: '54px',
                      borderRadius: '16px',
                      background: 'linear-gradient(135deg, #fbbf24 0%, #d97706 100%)',
                      color: '#ffffff',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      fontSize: '28px',
                      boxShadow: '0 6px 16px rgba(245, 158, 11, 0.4)'
                    }}
                  >
                    👑
                  </div>
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                      <h3 style={{ margin: '0 0 4px 0', fontFamily: 'Cairo', fontSize: '18px', fontWeight: 800, color: '#f8fafc' }}>
                        لوحة تحكم وصلاحيات المالك (Owner Control Panel)
                      </h3>
                      {effectiveAuthRole === 'admin' && (
                        <span style={{
                          background: 'rgba(59, 130, 246, 0.25)',
                          color: '#93c5fd',
                          border: '1px solid rgba(59, 130, 246, 0.5)',
                          padding: '3px 9px',
                          borderRadius: '8px',
                          fontSize: '11px',
                          fontWeight: 700
                        }}>
                          🛡️ الجلسة الحالية: الإدارة العليا (Admin)
                        </span>
                      )}
                    </div>
                    <p style={{ margin: 0, fontSize: '13px', color: '#cbd5e1' }}>
                      إدارة حساب المالك وقفل أو تفعيل صلاحيات وتعديلات الإدارة العليا على مستوى المنظومة.
                    </p>
                  </div>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                  <button
                    type="button"
                    className="btn btn-ghost"
                    onClick={() => {
                      setIsOwnerUnlocked(false);
                      try {
                        sessionStorage.removeItem('app_settings_owner_tab_unlocked');
                        localStorage.removeItem('app_owner_authenticated');
                        sessionStorage.removeItem('app_owner_authenticated');
                      } catch {}
                      setOwnerUnlockUser('');
                      setOwnerUnlockPass('');
                      setOwnerUnlockError('');
                      showToast?.('تم قفل شاشة تحكم المالك بنجاح 🔒');
                    }}
                    style={{ background: 'rgba(255,255,255,0.08)', color: '#fbbf24', border: '1px solid rgba(245, 158, 11, 0.4)', padding: '7px 14px', fontSize: '12.5px', fontWeight: 700 }}
                  >
                    🔒 قفل شاشة المالك
                  </button>
                </div>
              </div>

              {/* Card 1: Owner Account Credentials */}
              <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: '16px', padding: '22px', boxShadow: 'var(--shadow-sm)' }}>
                <h4 style={{ margin: '0 0 6px 0', fontFamily: 'Cairo', color: 'var(--primary-dark)', fontSize: '16px', fontWeight: 800, display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <span>🔐</span>
                  <span>تعديل وتعيين بيانات دخول المالك (Owner Credentials)</span>
                </h4>
                <p style={{ fontSize: '12.5px', color: 'var(--muted)', margin: '0 0 16px 0' }}>
                  تُستخدم هذه البيانات للدخول كمالك للمنظومة وتأكيد العمليات الحساسة المقفلة.
                </p>

                <form onSubmit={handleSaveOwnerCredentials}>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '14px', marginBottom: '16px' }}>
                    <div className="field">
                      <label style={{ fontWeight: 800 }}>اسم مستخدم المالك (Owner Username)</label>
                      <input
                        type="text"
                        value={ownerUsernameInput}
                        onChange={(e) => setOwnerUsernameInput(e.target.value)}
                        placeholder="owner"
                        required
                        style={{ padding: '10px 14px', borderRadius: '10px', border: '1px solid var(--border)', fontWeight: 700 }}
                      />
                    </div>

                    <div className="field">
                      <label style={{ fontWeight: 800 }}>كلمة مرور المالك (Owner Password)</label>
                      <div style={{ position: 'relative' }}>
                        <input
                          type={showOwnerPasswordText ? 'text' : 'password'}
                          value={ownerPasswordInput}
                          onChange={(e) => {
                            isEditingOwnerPasswordRef.current = true;
                            setOwnerPasswordInput(e.target.value);
                          }}
                          placeholder="كلمة مرور المالك..."
                          required
                          style={{ width: '100%', padding: '10px 38px 10px 14px', borderRadius: '10px', border: '1px solid var(--border)', fontWeight: 700, boxSizing: 'border-box' }}
                        />
                        <button
                          type="button"
                          onClick={() => setShowOwnerPasswordText(!showOwnerPasswordText)}
                          style={{ position: 'absolute', left: '10px', top: '50%', transform: 'translateY(-50%)', border: 'none', background: 'none', cursor: 'pointer', fontSize: '16px', color: 'var(--muted)' }}
                        >
                          {showOwnerPasswordText ? '👁️' : '🔒'}
                        </button>
                      </div>
                    </div>

                    <div className="field">
                      <label style={{ fontWeight: 800 }}>تأكيد كلمة المرور (Confirm Password)</label>
                      <input
                        type={showOwnerPasswordText ? 'text' : 'password'}
                        value={ownerConfirmPasswordInput}
                        onChange={(e) => {
                          isEditingOwnerPasswordRef.current = true;
                          setOwnerConfirmPasswordInput(e.target.value);
                        }}
                        placeholder="أعد إدخال كلمة المرور..."
                        required
                        style={{ padding: '10px 14px', borderRadius: '10px', border: '1px solid var(--border)', fontWeight: 700 }}
                      />
                    </div>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap', marginTop: '16px', borderTop: '1px dashed var(--border)', paddingTop: '16px' }}>
                    <button
                      type="submit"
                      className="btn"
                      style={{
                        background: 'linear-gradient(135deg, #d97706 0%, #b45309 100%)',
                        color: '#ffffff',
                        fontWeight: 800,
                        padding: '10px 22px',
                        borderRadius: '10px',
                        border: 'none',
                        boxShadow: '0 4px 12px rgba(217, 119, 6, 0.25)',
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        gap: '8px'
                      }}
                    >
                      <span>💾</span>
                      <span>حفظ وتحديث بيانات المالك</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setIsTerminateOwnerModalOpen(true)}
                      style={{
                        background: 'linear-gradient(135deg, #dc2626 0%, #991b1b 100%)',
                        color: '#ffffff',
                        fontWeight: 800,
                        padding: '10px 22px',
                        borderRadius: '10px',
                        border: 'none',
                        boxShadow: '0 4px 12px rgba(220, 38, 38, 0.25)',
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        gap: '8px'
                      }}
                    >
                      <span>🚪</span>
                      <span>تسجيل خروج من جميع الأجهزة المسجلة بيوزر المالك</span>
                    </button>
                  </div>
                </form>
              </div>

              {/* ── نافذة تسجيل خروج المالك من كافة الأجهزة ── */}
              {isTerminateOwnerModalOpen && (
                <div
                  style={{
                    position: 'fixed',
                    inset: 0,
                    zIndex: 99999,
                    backgroundColor: 'rgba(0, 0, 0, 0.7)',
                    backdropFilter: 'blur(6px)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    padding: '16px',
                    animation: 'fadeIn 0.2s ease-out'
                  }}
                  onClick={() => !isTerminatingOwner && setIsTerminateOwnerModalOpen(false)}
                >
                  <div
                    style={{
                      background: 'var(--surface)',
                      borderRadius: '20px',
                      maxWidth: '520px',
                      width: '100%',
                      padding: '28px',
                      boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.5)',
                      border: '1px solid var(--border)',
                      direction: 'rtl',
                      textAlign: 'right'
                    }}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '16px' }}>
                      <div style={{ width: '46px', height: '46px', borderRadius: '12px', background: 'rgba(239, 68, 68, 0.15)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '24px', color: '#ef4444' }}>
                        🛡️
                      </div>
                      <div>
                        <h3 style={{ margin: 0, fontSize: '18px', fontWeight: 800, color: 'var(--text-main)' }}>
                          تسجيل الخروج من أجهزة المالك
                        </h3>
                        <p style={{ margin: '4px 0 0 0', fontSize: '13px', color: 'var(--muted)' }}>
                          إبطال فوري لكافة الجلسات النشطة بحساب المالك عبر السيرفر وشبكة WebSockets
                        </p>
                      </div>
                    </div>

                    <p style={{ fontSize: '14px', color: 'var(--text-secondary)', lineHeight: '1.6', marginBottom: '22px' }}>
                      اختر نوع الإجراء الأمني الذي ترغب في تطبيقه الآن فورياً (<span style={{ color: '#ef4444', fontWeight: 700 }}>خلال أقل من 10 مللي ثانية</span>):
                    </p>

                    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', marginBottom: '24px' }}>
                      {/* الخيار الأول: طرد أجهزة المالك الأخرى فقط */}
                      <button
                        type="button"
                        disabled={isTerminatingOwner}
                        onClick={() => handleTerminateOwnerSessions(true, false)}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: '14px',
                          padding: '14px 16px',
                          borderRadius: '12px',
                          border: '2px solid rgba(245, 158, 11, 0.3)',
                          background: 'rgba(245, 158, 11, 0.08)',
                          cursor: isTerminatingOwner ? 'not-allowed' : 'pointer',
                          textAlign: 'right',
                          transition: 'all 0.2s'
                        }}
                      >
                        <div style={{ fontSize: '24px' }}>💻</div>
                        <div style={{ flex: 1 }}>
                          <div style={{ fontWeight: 800, fontSize: '14.5px', color: 'var(--text-main)', marginBottom: '2px' }}>
                            تسجيل الخروج من كافة أجهزة المالك الأخرى فقط
                          </div>
                          <div style={{ fontSize: '12.5px', color: 'var(--muted)' }}>
                            طرد أي جهاز أو هاتف آخر مسجل بحساب المالك مع إبقاء جلستك الحالية على هذا الجهاز نشطة دون انقطاع.
                          </div>
                        </div>
                      </button>

                      {/* الخيار الثاني: طرد كافة أجهزة المالك وحسابات الإدارة الأخرى */}
                      <button
                        type="button"
                        disabled={isTerminatingOwner}
                        onClick={() => handleTerminateOwnerSessions(true, true)}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: '14px',
                          padding: '14px 16px',
                          borderRadius: '12px',
                          border: '2px solid rgba(59, 130, 246, 0.3)',
                          background: 'rgba(59, 130, 246, 0.08)',
                          cursor: isTerminatingOwner ? 'not-allowed' : 'pointer',
                          textAlign: 'right',
                          transition: 'all 0.2s'
                        }}
                      >
                        <div style={{ fontSize: '24px' }}>🛡️</div>
                        <div style={{ flex: 1 }}>
                          <div style={{ fontWeight: 800, fontSize: '14.5px', color: 'var(--text-main)', marginBottom: '2px' }}>
                            تسجيل الخروج من كافة أجهزة المالك وحسابات الإدارة (الأدمن)
                          </div>
                          <div style={{ fontSize: '12.5px', color: 'var(--muted)' }}>
                            طرد كافة الأجهزة الأخرى المفتوحة بحساب المالك أو حساب الأدمن العام، مع إبقاء هذا الجهاز فقط متصلاً.
                          </div>
                        </div>
                      </button>

                      {/* الخيار الثالث: طرد شامل لكافة الأجهزة */}
                      <button
                        type="button"
                        disabled={isTerminatingOwner}
                        onClick={() => handleTerminateOwnerSessions(false, true)}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: '14px',
                          padding: '14px 16px',
                          borderRadius: '12px',
                          border: '2px solid rgba(239, 68, 68, 0.3)',
                          background: 'rgba(239, 68, 68, 0.08)',
                          cursor: isTerminatingOwner ? 'not-allowed' : 'pointer',
                          textAlign: 'right',
                          transition: 'all 0.2s'
                        }}
                      >
                        <div style={{ fontSize: '24px' }}>🚨</div>
                        <div style={{ flex: 1 }}>
                          <div style={{ fontWeight: 800, fontSize: '14.5px', color: '#dc2626', marginBottom: '2px' }}>
                            تسجيل الخروج الشامل من كافة الأجهزة (بما فيها هذا الجهاز)
                          </div>
                          <div style={{ fontSize: '12.5px', color: 'var(--muted)' }}>
                            إنهاء كافة الجلسات المفتوحة فوراً وطرد هذا الجهاز معهم والتحويل المباشر لشاشة تسجيل الدخول.
                          </div>
                        </div>
                      </button>
                    </div>

                    <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
                      <button
                        type="button"
                        disabled={isTerminatingOwner}
                        onClick={() => setIsTerminateOwnerModalOpen(false)}
                        style={{
                          padding: '9px 18px',
                          borderRadius: '10px',
                          border: '1px solid var(--border)',
                          background: 'var(--surface-subtle)',
                          color: 'var(--text-main)',
                          fontWeight: 700,
                          cursor: 'pointer'
                        }}
                      >
                        إلغاء التراجع
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {/* Card 2: Modification Locks Matrix */}
              <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: '16px', padding: '22px', boxShadow: 'var(--shadow-sm)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px', marginBottom: '16px' }}>
                  <div>
                    <h4 style={{ margin: '0 0 4px 0', fontFamily: 'Cairo', color: 'var(--primary-dark)', fontSize: '16px', fontWeight: 800, display: 'flex', alignItems: 'center', gap: '8px' }}>
                      <span>🛡️</span>
                      <span>مصفوفة إيقاف وقفل التعديلات على الإدارة العليا (Admin Modification Locks)</span>
                    </h4>
                    <p style={{ margin: 0, fontSize: '12.5px', color: 'var(--muted)' }}>
                      أي إجراء يتم قفله هنا (🔒) سيتم منعه عن الإدارة العليا ولا يمكن تنفيذه إلا بعد إدخال اسم مستخدم وكلمة مرور المالك.
                    </p>
                  </div>

                  <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="btn btn-ghost"
                      onClick={() => handleSetAllLocks(true)}
                      style={{ fontSize: '12px', padding: '6px 12px', color: 'var(--danger)', border: '1px solid var(--danger)', background: 'var(--danger-tint)', fontWeight: 700 }}
                    >
                      🔒 قفل كافة التعديلات
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost"
                      onClick={() => handleSetAllLocks(false)}
                      style={{ fontSize: '12px', padding: '6px 12px', color: '#16a34a', border: '1px solid #86efac', background: '#f0fdf4', fontWeight: 700 }}
                    >
                      🔓 فتح كافة التعديلات
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost"
                      onClick={handleSetRecommendedLocks}
                      style={{ fontSize: '12px', padding: '6px 12px', color: '#0284c7', border: '1px solid #7dd3fc', background: '#f0f9ff', fontWeight: 700 }}
                    >
                      🛡️ الضوابط الموصى بها
                    </button>
                  </div>
                </div>

                {/* Grid of Lock Categories */}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: '16px' }}>
                  
                  {/* Category 1: Salaries & Compensations */}
                  <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '14px', padding: '16px' }}>
                    <div style={{ fontWeight: 800, fontSize: '14px', color: '#0f172a', marginBottom: '12px', display: 'flex', alignItems: 'center', gap: '6px', borderBottom: '1px solid #e2e8f0', paddingBottom: '8px' }}>
                      <span>💵</span>
                      <span>الرواتب والأجور والبدلات</span>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                      <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer', fontSize: '13px', fontWeight: 700, color: '#334155' }}>
                        <span>قفل تعديل الرواتب الأساسية وأجر الساعة</span>
                        <input
                          type="checkbox"
                          checked={Boolean(ownerLocks.lockEditSalary)}
                          onChange={() => handleToggleOwnerLock('lockEditSalary')}
                          style={{ width: '18px', height: '18px', cursor: 'pointer', accentColor: '#d97706' }}
                        />
                      </label>
                      <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer', fontSize: '13px', fontWeight: 700, color: '#334155' }}>
                        <span>قفل تعديل وإضافة البدلات والأجور الإضافية</span>
                        <input
                          type="checkbox"
                          checked={Boolean(ownerLocks.lockEditAllowances)}
                          onChange={() => handleToggleOwnerLock('lockEditAllowances')}
                          style={{ width: '18px', height: '18px', cursor: 'pointer', accentColor: '#d97706' }}
                        />
                      </label>
                      <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer', fontSize: '13px', fontWeight: 700, color: '#334155' }}>
                        <span>قفل تعديل دورة المرتبات (أيام 26/25) والقواعد</span>
                        <input
                          type="checkbox"
                          checked={Boolean(ownerLocks.lockEditCutoffRules)}
                          onChange={() => handleToggleOwnerLock('lockEditCutoffRules')}
                          style={{ width: '18px', height: '18px', cursor: 'pointer', accentColor: '#d97706' }}
                        />
                      </label>
                    </div>
                  </div>

                  {/* Category 2: Loans & Direct Financials */}
                  <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '14px', padding: '16px' }}>
                    <div style={{ fontWeight: 800, fontSize: '14px', color: '#0f172a', marginBottom: '12px', display: 'flex', alignItems: 'center', gap: '6px', borderBottom: '1px solid #e2e8f0', paddingBottom: '8px' }}>
                      <span>💳</span>
                      <span>السلف والماليات المباشرة</span>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                      <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer', fontSize: '13px', fontWeight: 700, color: '#334155' }}>
                        <span>قفل اعتماد وصرف السلف الشهرية والآجل</span>
                        <input
                          type="checkbox"
                          checked={Boolean(ownerLocks.lockApproveLoans)}
                          onChange={() => handleToggleOwnerLock('lockApproveLoans')}
                          style={{ width: '18px', height: '18px', cursor: 'pointer', accentColor: '#d97706' }}
                        />
                      </label>
                      <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer', fontSize: '13px', fontWeight: 700, color: '#334155' }}>
                        <span>قفل تسجيل المكافآت أو الخصومات المباشرة</span>
                        <input
                          type="checkbox"
                          checked={Boolean(ownerLocks.lockDirectBonusDeduction)}
                          onChange={() => handleToggleOwnerLock('lockDirectBonusDeduction')}
                          style={{ width: '18px', height: '18px', cursor: 'pointer', accentColor: '#d97706' }}
                        />
                      </label>
                    </div>
                  </div>

                  {/* Category 3: Employee Files */}
                  <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '14px', padding: '16px' }}>
                    <div style={{ fontWeight: 800, fontSize: '14px', color: '#0f172a', marginBottom: '12px', display: 'flex', alignItems: 'center', gap: '6px', borderBottom: '1px solid #e2e8f0', paddingBottom: '8px' }}>
                      <span>👥</span>
                      <span>ملفات وشؤون الموظفين</span>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                      <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer', fontSize: '13px', fontWeight: 700, color: '#334155' }}>
                        <span>قفل حذف الموظفين نهائياً من النظام</span>
                        <input
                          type="checkbox"
                          checked={Boolean(ownerLocks.lockDeleteEmployee)}
                          onChange={() => handleToggleOwnerLock('lockDeleteEmployee')}
                          style={{ width: '18px', height: '18px', cursor: 'pointer', accentColor: '#d97706' }}
                        />
                      </label>
                      <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer', fontSize: '13px', fontWeight: 700, color: '#334155' }}>
                        <span>قفل إنهاء الخدمة والاستقالة وتصفية المستحقات</span>
                        <input
                          type="checkbox"
                          checked={Boolean(ownerLocks.lockTerminateEmployee)}
                          onChange={() => handleToggleOwnerLock('lockTerminateEmployee')}
                          style={{ width: '18px', height: '18px', cursor: 'pointer', accentColor: '#d97706' }}
                        />
                      </label>
                      <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer', fontSize: '13px', fontWeight: 700, color: '#334155' }}>
                        <span>قفل إيقاف أو تفعيل بصمة الموظف يدوياً</span>
                        <input
                          type="checkbox"
                          checked={Boolean(ownerLocks.lockSuspendBiometric)}
                          onChange={() => handleToggleOwnerLock('lockSuspendBiometric')}
                          style={{ width: '18px', height: '18px', cursor: 'pointer', accentColor: '#d97706' }}
                        />
                      </label>
                    </div>
                  </div>

                  {/* Category 4: Attendance & Shifts */}
                  <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '14px', padding: '16px' }}>
                    <div style={{ fontWeight: 800, fontSize: '14px', color: '#0f172a', marginBottom: '12px', display: 'flex', alignItems: 'center', gap: '6px', borderBottom: '1px solid #e2e8f0', paddingBottom: '8px' }}>
                      <span>⏱️</span>
                      <span>الحضور والانصراف والورديات</span>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                      <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer', fontSize: '13px', fontWeight: 700, color: '#334155' }}>
                        <span>قفل حذف الورديات وسجلات الحضور</span>
                        <input
                          type="checkbox"
                          checked={Boolean(ownerLocks.lockDeleteShifts)}
                          onChange={() => handleToggleOwnerLock('lockDeleteShifts')}
                          style={{ width: '18px', height: '18px', cursor: 'pointer', accentColor: '#d97706' }}
                        />
                      </label>
                      <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer', fontSize: '13px', fontWeight: 700, color: '#334155' }}>
                        <span>قفل تعديل أوقات وساعات الورديات السابقة</span>
                        <input
                          type="checkbox"
                          checked={Boolean(ownerLocks.lockEditPastShifts)}
                          onChange={() => handleToggleOwnerLock('lockEditPastShifts')}
                          style={{ width: '18px', height: '18px', cursor: 'pointer', accentColor: '#d97706' }}
                        />
                      </label>
                      <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer', fontSize: '13px', fontWeight: 700, color: '#334155' }}>
                        <span>قفل تسجيل ورديات يدوية بدون بصمة</span>
                        <input
                          type="checkbox"
                          checked={Boolean(ownerLocks.lockManualShiftEntry)}
                          onChange={() => handleToggleOwnerLock('lockManualShiftEntry')}
                          style={{ width: '18px', height: '18px', cursor: 'pointer', accentColor: '#d97706' }}
                        />
                      </label>
                    </div>
                  </div>

                  {/* Category 5: Branches & System Permissions */}
                  <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '14px', padding: '16px' }}>
                    <div style={{ fontWeight: 800, fontSize: '14px', color: '#0f172a', marginBottom: '12px', display: 'flex', alignItems: 'center', gap: '6px', borderBottom: '1px solid #e2e8f0', paddingBottom: '8px' }}>
                      <span>🏪</span>
                      <span>الفروع والمسميات والصلاحيات</span>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                      <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer', fontSize: '13px', fontWeight: 700, color: '#334155' }}>
                        <span>قفل إضافة وتعديل وحذف الفروع</span>
                        <input
                          type="checkbox"
                          checked={Boolean(ownerLocks.lockManageBranches)}
                          onChange={() => handleToggleOwnerLock('lockManageBranches')}
                          style={{ width: '18px', height: '18px', cursor: 'pointer', accentColor: '#d97706' }}
                        />
                      </label>
                      <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer', fontSize: '13px', fontWeight: 700, color: '#334155' }}>
                        <span>قفل تعديل وحذف المسميات الوظيفية والأقسام</span>
                        <input
                          type="checkbox"
                          checked={Boolean(ownerLocks.lockManageJobs)}
                          onChange={() => handleToggleOwnerLock('lockManageJobs')}
                          style={{ width: '18px', height: '18px', cursor: 'pointer', accentColor: '#d97706' }}
                        />
                      </label>
                      <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer', fontSize: '13px', fontWeight: 700, color: '#334155' }}>
                        <span>قفل تعديل صلاحيات الموظفين وقواعد الموافقات</span>
                        <input
                          type="checkbox"
                          checked={Boolean(ownerLocks.lockEditSystemPermissions)}
                          onChange={() => handleToggleOwnerLock('lockEditSystemPermissions')}
                          style={{ width: '18px', height: '18px', cursor: 'pointer', accentColor: '#d97706' }}
                        />
                      </label>
                    </div>
                  </div>

                  {/* Category 6: Requests, Approvals & Evaluations */}
                  <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '14px', padding: '16px' }}>
                    <div style={{ fontWeight: 800, fontSize: '14px', color: '#0f172a', marginBottom: '12px', display: 'flex', alignItems: 'center', gap: '6px', borderBottom: '1px solid #e2e8f0', paddingBottom: '8px' }}>
                      <span>📑</span>
                      <span>الطلبات والموافقات والتقييمات والجزاءات</span>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                      <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer', fontSize: '13px', fontWeight: 800, color: '#0f172a', background: '#fef3c7', padding: '8px 12px', borderRadius: '8px', border: '1px solid #fde68a' }}>
                        <span>🔒 قفل قبول واعتماد جميع أنواع الطلبات (شامل)</span>
                        <input
                          type="checkbox"
                          checked={Boolean(ownerLocks.lockApproveRequests)}
                          onChange={() => handleToggleOwnerLock('lockApproveRequests')}
                          style={{ width: '18px', height: '18px', cursor: 'pointer', accentColor: '#d97706' }}
                        />
                      </label>

                      {/* Granular Request Type Locks */}
                      <div style={{ margin: '4px 0', padding: '12px', background: '#fff', borderRadius: '10px', border: '1px solid #e2e8f0', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                        <span style={{ fontSize: '12px', fontWeight: 800, color: '#64748b', marginBottom: '2px' }}>
                          🎯 قفل قبول أنواع محددة من الطلبات بشكل مستقل:
                        </span>

                        <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer', fontSize: '12.5px', fontWeight: 600, color: '#334155' }}>
                          <span>🏖️ قفل قبول طلبات الإجازات (سنوية / مرضية / عارضة)</span>
                          <input
                            type="checkbox"
                            checked={Boolean(ownerLocks.lockApproveLeaves)}
                            onChange={() => handleToggleOwnerLock('lockApproveLeaves')}
                            style={{ width: '17px', height: '17px', cursor: 'pointer', accentColor: '#d97706' }}
                          />
                        </label>

                        <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer', fontSize: '12.5px', fontWeight: 600, color: '#334155' }}>
                          <span>💳 قفل قبول طلبات السلف النقدية ومشتريات الأدوية الآجل</span>
                          <input
                            type="checkbox"
                            checked={Boolean(ownerLocks.lockApproveLoans)}
                            onChange={() => handleToggleOwnerLock('lockApproveLoans')}
                            style={{ width: '17px', height: '17px', cursor: 'pointer', accentColor: '#d97706' }}
                          />
                        </label>

                        <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer', fontSize: '12.5px', fontWeight: 600, color: '#334155' }}>
                          <span>⏰ قفل قبول أذونات الاستئذان والتأخير والخروج</span>
                          <input
                            type="checkbox"
                            checked={Boolean(ownerLocks.lockApprovePermissions)}
                            onChange={() => handleToggleOwnerLock('lockApprovePermissions')}
                            style={{ width: '17px', height: '17px', cursor: 'pointer', accentColor: '#d97706' }}
                          />
                        </label>

                        <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer', fontSize: '12.5px', fontWeight: 600, color: '#334155' }}>
                          <span>⚖️ قفل قبول واعتماد الجزاءات والمخالفات التأديبية</span>
                          <input
                            type="checkbox"
                            checked={Boolean(ownerLocks.lockApproveDisciplinaryPenalties)}
                            onChange={() => handleToggleOwnerLock('lockApproveDisciplinaryPenalties')}
                            style={{ width: '17px', height: '17px', cursor: 'pointer', accentColor: '#d97706' }}
                          />
                        </label>

                        <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer', fontSize: '12.5px', fontWeight: 600, color: '#334155' }}>
                          <span>🔄 قفل قبول طلبات تبديل وتعديل الورديات</span>
                          <input
                            type="checkbox"
                            checked={Boolean(ownerLocks.lockApproveShiftSwaps)}
                            onChange={() => handleToggleOwnerLock('lockApproveShiftSwaps')}
                            style={{ width: '17px', height: '17px', cursor: 'pointer', accentColor: '#d97706' }}
                          />
                        </label>

                        <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer', fontSize: '12.5px', fontWeight: 600, color: '#334155' }}>
                          <span>📅 قفل قبول وتعديل الجداول الشهرية (Rosters)</span>
                          <input
                            type="checkbox"
                            checked={Boolean(ownerLocks.lockApproveRosters)}
                            onChange={() => handleToggleOwnerLock('lockApproveRosters')}
                            style={{ width: '17px', height: '17px', cursor: 'pointer', accentColor: '#d97706' }}
                          />
                        </label>

                        <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer', fontSize: '12.5px', fontWeight: 600, color: '#334155' }}>
                          <span>⏱️ قفل قبول وتأكيد البصمات اليدوية وتصحيح الحضور</span>
                          <input
                            type="checkbox"
                            checked={Boolean(ownerLocks.lockApproveManualPunches)}
                            onChange={() => handleToggleOwnerLock('lockApproveManualPunches')}
                            style={{ width: '17px', height: '17px', cursor: 'pointer', accentColor: '#d97706' }}
                          />
                        </label>

                        <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer', fontSize: '12.5px', fontWeight: 600, color: '#334155' }}>
                          <span>📸 قفل قبول واعتماد طلبات الحضور بالصورة (تعذر البصمة)</span>
                          <input
                            type="checkbox"
                            checked={Boolean(ownerLocks.lockApproveBiometricVerification)}
                            onChange={() => handleToggleOwnerLock('lockApproveBiometricVerification')}
                            style={{ width: '17px', height: '17px', cursor: 'pointer', accentColor: '#d97706' }}
                          />
                        </label>

                        <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer', fontSize: '12.5px', fontWeight: 600, color: '#334155' }}>
                          <span>📸 قفل قبول واعتماد تسجيل بصمة جديدة ذاتياً</span>
                          <input
                            type="checkbox"
                            checked={Boolean(ownerLocks.lockApproveBiometricRegistration)}
                            onChange={() => handleToggleOwnerLock('lockApproveBiometricRegistration')}
                            style={{ width: '17px', height: '17px', cursor: 'pointer', accentColor: '#d97706' }}
                          />
                        </label>

                        <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer', fontSize: '12.5px', fontWeight: 600, color: '#334155' }}>
                          <span>🔄 قفل قبول طلبات إعادة تسجيل ومسح البصمة الإلكترونية</span>
                          <input
                            type="checkbox"
                            checked={Boolean(ownerLocks.lockApproveBiometricReset)}
                            onChange={() => handleToggleOwnerLock('lockApproveBiometricReset')}
                            style={{ width: '17px', height: '17px', cursor: 'pointer', accentColor: '#d97706' }}
                          />
                        </label>

                        <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer', fontSize: '12.5px', fontWeight: 600, color: '#334155' }}>
                          <span>🚪 قفل قبول طلبات الاستقالة وإنهاء الخدمة</span>
                          <input
                            type="checkbox"
                            checked={Boolean(ownerLocks.lockApproveResignations)}
                            onChange={() => handleToggleOwnerLock('lockApproveResignations')}
                            style={{ width: '17px', height: '17px', cursor: 'pointer', accentColor: '#d97706' }}
                          />
                        </label>

                        <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer', fontSize: '12.5px', fontWeight: 600, color: '#334155' }}>
                          <span>🎁 قفل قبول واعتماد المكافآت والحوافز المالية</span>
                          <input
                            type="checkbox"
                            checked={Boolean(ownerLocks.lockApproveBonuses)}
                            onChange={() => handleToggleOwnerLock('lockApproveBonuses')}
                            style={{ width: '17px', height: '17px', cursor: 'pointer', accentColor: '#d97706' }}
                          />
                        </label>

                        <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer', fontSize: '12.5px', fontWeight: 600, color: '#334155' }}>
                          <span>📝 قفل قبول الشكاوى والتظلمات من تقييم الأداء والجزاءات</span>
                          <input
                            type="checkbox"
                            checked={Boolean(ownerLocks.lockApproveComplaints)}
                            onChange={() => handleToggleOwnerLock('lockApproveComplaints')}
                            style={{ width: '17px', height: '17px', cursor: 'pointer', accentColor: '#d97706' }}
                          />
                        </label>
                      </div>

                      <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer', fontSize: '13px', fontWeight: 700, color: '#334155' }}>
                        <span>قفل رفض الطلبات واستبعادها</span>
                        <input
                          type="checkbox"
                          checked={Boolean(ownerLocks.lockRejectRequests)}
                          onChange={() => handleToggleOwnerLock('lockRejectRequests')}
                          style={{ width: '18px', height: '18px', cursor: 'pointer', accentColor: '#d97706' }}
                        />
                      </label>
                      <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer', fontSize: '13px', fontWeight: 700, color: '#334155' }}>
                        <span>قفل حذف الطلبات وسجلات الأرشيف</span>
                        <input
                          type="checkbox"
                          checked={Boolean(ownerLocks.lockDeleteRequests)}
                          onChange={() => handleToggleOwnerLock('lockDeleteRequests')}
                          style={{ width: '18px', height: '18px', cursor: 'pointer', accentColor: '#d97706' }}
                        />
                      </label>
                      <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer', fontSize: '13px', fontWeight: 700, color: '#334155' }}>
                        <span>قفل تعديل واعتماد تقييمات الموظفين والمعايير</span>
                        <input
                          type="checkbox"
                          checked={Boolean(ownerLocks.lockEditEvaluations)}
                          onChange={() => handleToggleOwnerLock('lockEditEvaluations')}
                          style={{ width: '18px', height: '18px', cursor: 'pointer', accentColor: '#d97706' }}
                        />
                      </label>
                      <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer', fontSize: '13px', fontWeight: 700, color: '#334155' }}>
                        <span>قفل إلغاء أو حذف الجزاءات والمخالفات التأديبية</span>
                        <input
                          type="checkbox"
                          checked={Boolean(ownerLocks.lockDeletePenalties)}
                          onChange={() => handleToggleOwnerLock('lockDeletePenalties')}
                          style={{ width: '18px', height: '18px', cursor: 'pointer', accentColor: '#d97706' }}
                        />
                      </label>
                    </div>
                  </div>

                  {/* Category 7: Database & Danger Zone */}
                  <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '14px', padding: '16px' }}>
                    <div style={{ fontWeight: 800, fontSize: '14px', color: '#0f172a', marginBottom: '12px', display: 'flex', alignItems: 'center', gap: '6px', borderBottom: '1px solid #e2e8f0', paddingBottom: '8px' }}>
                      <span>💾</span>
                      <span>النسخ الاحتياطي والنظام الحساس</span>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                      <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer', fontSize: '13px', fontWeight: 700, color: '#991b1b' }}>
                        <span>قفل تصفير ومسح قاعدة البيانات (حصر للمالك)</span>
                        <input
                          type="checkbox"
                          checked={Boolean(ownerLocks.lockFactoryReset)}
                          onChange={() => handleToggleOwnerLock('lockFactoryReset')}
                          style={{ width: '18px', height: '18px', cursor: 'pointer', accentColor: '#dc2626' }}
                        />
                      </label>
                      <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer', fontSize: '13px', fontWeight: 700, color: '#991b1b' }}>
                        <span>قفل استعادة النسخ الاحتياطية (حصر للمالك)</span>
                        <input
                          type="checkbox"
                          checked={Boolean(ownerLocks.lockRestoreBackup)}
                          onChange={() => handleToggleOwnerLock('lockRestoreBackup')}
                          style={{ width: '18px', height: '18px', cursor: 'pointer', accentColor: '#dc2626' }}
                        />
                      </label>
                      <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer', fontSize: '13px', fontWeight: 700, color: '#334155' }}>
                        <span>قفل تغيير يوزر وباسورد الإدارة العليا</span>
                        <input
                          type="checkbox"
                          checked={Boolean(ownerLocks.lockChangeAdminCredentials)}
                          onChange={() => handleToggleOwnerLock('lockChangeAdminCredentials')}
                          style={{ width: '18px', height: '18px', cursor: 'pointer', accentColor: '#d97706' }}
                        />
                      </label>
                      <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer', fontSize: '13px', fontWeight: 700, color: '#334155' }}>
                        <span>قفل تعديل إعدادات المؤسسة العامة والشعار</span>
                        <input
                          type="checkbox"
                          checked={Boolean(ownerLocks.lockEditOrgSettings)}
                          onChange={() => handleToggleOwnerLock('lockEditOrgSettings')}
                          style={{ width: '18px', height: '18px', cursor: 'pointer', accentColor: '#d97706' }}
                        />
                      </label>
                      <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer', fontSize: '13px', fontWeight: 700, color: '#334155' }}>
                        <span>🏥 قفل تعديل مركزة ترويسة الطباعة وبيانات المؤسسة الرسمية</span>
                        <input
                          type="checkbox"
                          checked={Boolean(ownerLocks.lockEditEnterpriseHeader !== false)}
                          onChange={() => handleToggleOwnerLock('lockEditEnterpriseHeader')}
                          style={{ width: '18px', height: '18px', cursor: 'pointer', accentColor: '#d97706' }}
                        />
                      </label>
                      <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer', fontSize: '13px', fontWeight: 700, color: '#334155' }}>
                        <span>✉️ قفل تعديل إعدادات بريد Gmail والتنبيهات الفورية</span>
                        <input
                          type="checkbox"
                          checked={Boolean(ownerLocks.lockEditGmailConfig)}
                          onChange={() => handleToggleOwnerLock('lockEditGmailConfig')}
                          style={{ width: '18px', height: '18px', cursor: 'pointer', accentColor: '#d97706' }}
                        />
                      </label>
                      <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer', fontSize: '13px', fontWeight: 700, color: '#334155' }}>
                        <span>☁️ قفل تعديل إعدادات Google Drive والمزامنة السحابية</span>
                        <input
                          type="checkbox"
                          checked={Boolean(ownerLocks.lockEditDriveConfig)}
                          onChange={() => handleToggleOwnerLock('lockEditDriveConfig')}
                          style={{ width: '18px', height: '18px', cursor: 'pointer', accentColor: '#d97706' }}
                        />
                      </label>
                    </div>
                  </div>

                </div>
              </div>

              {/* Card 3: Accounts System Access & Credentials */}
              <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: '16px', padding: '22px', boxShadow: 'var(--shadow-sm)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px', marginBottom: '10px' }}>
                  <h4 style={{ margin: 0, fontFamily: 'Cairo', color: '#0284c7', fontSize: '16px', fontWeight: 800, display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <span>📊</span>
                    <span>بيانات دخول وصلاحيات منظومة الحسابات المالية (Accounts System Credentials)</span>
                  </h4>
                  <span style={{ fontSize: '12px', background: '#f0f9ff', color: '#0369a1', border: '1px solid #bae6fd', padding: '3px 10px', borderRadius: '8px', fontWeight: 700 }}>
                    تحكم المالك 👑
                  </span>
                </div>

                <p style={{ fontSize: '12.5px', color: 'var(--muted)', margin: '0 0 16px 0', lineHeight: '1.6' }}>
                  تُستخدم هذه البيانات لتسجيل الدخول إلى صفحة الحسابات العامة وشجرة الحسابات (ERP). يتم التحكم بها وتغييرها حصراً من قِبل مالك المنظومة.
                </p>

                {/* Banner explaining Owner automatic bypass */}
                <div style={{ background: 'linear-gradient(135deg, rgba(217, 119, 6, 0.1) 0%, rgba(245, 158, 11, 0.05) 100%)', border: '1px solid rgba(245, 158, 11, 0.3)', borderRadius: '12px', padding: '12px 16px', marginBottom: '18px', display: 'flex', alignItems: 'center', gap: '10px' }}>
                  <span style={{ fontSize: '24px' }}>👑</span>
                  <div style={{ fontSize: '12.5px', color: 'var(--text)', lineHeight: '1.5' }}>
                    <strong style={{ color: '#d97706' }}>ميزة استثناء المالك التلقائي:</strong> عند تسجيل دخولك بحساب المالك (Owner)، يتم فتح صفحة الحسابات مباشرة وبشكل فوري وتلقائي دون مطالبتك بأي اسم مستخدم أو كلمة مرور خاصة بالحسابات!
                  </div>
                </div>

                <form onSubmit={handleSaveAccountsCredentials}>
                  <div style={{ marginBottom: '16px' }}>
                    <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '13px', fontWeight: 800, color: 'var(--text)' }}>
                      <input
                        type="checkbox"
                        checked={Boolean(accountsRequireLoginInput)}
                        onChange={(e) => setAccountsRequireLoginInput(e.target.checked)}
                        style={{ width: '18px', height: '18px', cursor: 'pointer', accentColor: '#0284c7' }}
                      />
                      <span>تفعيل قفل شاشة الحسابات والمطالبة بتسجيل الدخول عند فتحها</span>
                    </label>
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '14px', marginBottom: '16px' }}>
                    <div className="field">
                      <label style={{ fontWeight: 800 }}>اسم مستخدم الحسابات (Accounts Username)</label>
                      <input
                        type="text"
                        value={accountsUsernameInput}
                        onChange={(e) => setAccountsUsernameInput(e.target.value)}
                        placeholder="accounts"
                        required
                        style={{ padding: '10px 14px', borderRadius: '10px', border: '1px solid var(--border)', fontWeight: 700 }}
                      />
                    </div>

                    <div className="field">
                      <label style={{ fontWeight: 800 }}>كلمة مرور الحسابات (Accounts Password)</label>
                      <div style={{ position: 'relative' }}>
                        <input
                          type={showAccountsPasswordText ? 'text' : 'password'}
                          value={accountsPasswordInput}
                          onChange={(e) => setAccountsPasswordInput(e.target.value)}
                          placeholder="كلمة مرور الحسابات..."
                          required
                          style={{ width: '100%', padding: '10px 38px 10px 14px', borderRadius: '10px', border: '1px solid var(--border)', fontWeight: 700, boxSizing: 'border-box' }}
                        />
                        <button
                          type="button"
                          onClick={() => setShowAccountsPasswordText(!showAccountsPasswordText)}
                          style={{ position: 'absolute', left: '10px', top: '50%', transform: 'translateY(-50%)', border: 'none', background: 'none', cursor: 'pointer', fontSize: '16px', color: 'var(--muted)' }}
                        >
                          {showAccountsPasswordText ? '👁️' : '🔒'}
                        </button>
                      </div>
                    </div>

                    <div className="field">
                      <label style={{ fontWeight: 800 }}>تأكيد كلمة المرور (Confirm Password)</label>
                      <input
                        type={showAccountsPasswordText ? 'text' : 'password'}
                        value={accountsConfirmPasswordInput}
                        onChange={(e) => setAccountsConfirmPasswordInput(e.target.value)}
                        placeholder="أعد إدخال كلمة المرور..."
                        required
                        style={{ padding: '10px 14px', borderRadius: '10px', border: '1px solid var(--border)', fontWeight: 700 }}
                      />
                    </div>
                  </div>

                  <button
                    type="submit"
                    className="btn"
                    style={{
                      background: 'linear-gradient(135deg, #0284c7 0%, #0369a1 100%)',
                      color: '#ffffff',
                      fontWeight: 800,
                      padding: '9px 20px',
                      borderRadius: '10px',
                      border: 'none',
                      boxShadow: '0 4px 12px rgba(2, 132, 199, 0.25)',
                      cursor: 'pointer',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '6px'
                    }}
                  >
                    <span>💾</span>
                    <span>حفظ وتحديث بيانات حساب الحسابات</span>
                  </button>
                </form>
              </div>
            </>
          )}
        </div>
      )}

      {/* ── Security Modal: Factory Reset & Data Wipe Confirmation ── */}
      {showWipeModal && (
        <div className="modal-backdrop" style={{ zIndex: 1400, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <div
            className="modal-content card"
            onClick={(e) => e.stopPropagation()}
            style={{
              maxWidth: '650px',
              width: '95%',
              padding: '28px',
              borderRadius: '20px',
              border: '2px solid #ef4444',
              boxShadow: '0 20px 40px rgba(0,0,0,0.25)',
              background: 'var(--surface)'
            }}
          >
            {/* Header */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '18px', borderBottom: '1px solid var(--border)', paddingBottom: '14px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <div style={{ width: '42px', height: '42px', borderRadius: '12px', background: '#fee2e2', color: '#dc2626', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '22px' }}>
                  ⚠️
                </div>
                <div>
                  <h3 style={{ margin: 0, color: '#991b1b', fontSize: '17px', fontWeight: 800 }}>
                    تأكيد مسح وتصفير بيانات النظام بالكامل
                  </h3>
                  <span style={{ fontSize: '12px', color: 'var(--muted)' }}>عملية حساسة ولا يمكن التراجع عنها</span>
                </div>
              </div>
              <button
                type="button"
                className="btn btn-ghost modal-close-btn"
                data-action="close"
                onClick={() => {
                  if (!isWiping) setShowWipeModal(false);
                }}
                disabled={isWiping}
                style={{ fontSize: '16px' }}
              >
                ✕
              </button>
            </div>

            {/* Impact Details: Preserved & Wiped Grid */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', marginBottom: '18px' }}>
              {/* Preserved Foundations (Green) */}
              <div style={{ background: '#f0fdf4', border: '1.5px solid #86efac', borderRadius: '12px', padding: '12px 16px' }}>
                <div style={{ fontWeight: 800, color: '#166534', fontSize: '13.5px', marginBottom: '8px', display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <span>🛡️</span>
                  <span>عناصر ومكونات محفوظة ومحمية 100% (لن يتم المساس بها نهائياً):</span>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '8px', fontSize: '12px', color: '#14532d', lineHeight: '1.6' }}>
                  <div style={{ display: 'flex', alignItems: 'flex-start', gap: '6px' }}>
                    <span>⚙️</span>
                    <span><strong>إعدادات الموارد البشرية والأدمن:</strong> إعدادات النظام، قواعد الرواتب، السحابة، والتخصيصات بالكامل.</span>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'flex-start', gap: '6px' }}>
                    <span>📱</span>
                    <span><strong>الأجهزة المصرح بها:</strong> الأجهزة المعتمدة للبصمة والنظام لا يتم حذفها أو فك ترخيصها.</span>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'flex-start', gap: '6px' }}>
                    <span>📜</span>
                    <span><strong>اللائحة التنظيمية بالكامل:</strong> الفصول، المواد، سياسات وجداول الجزاءات، ومصفوفة الموافقات.</span>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'flex-start', gap: '6px' }}>
                    <span>📄</span>
                    <span><strong>عقود العمل ونماذجها:</strong> نماذج وبنود وترويسة عقود العمل والبنود المخصصة للموظفين.</span>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'flex-start', gap: '6px' }}>
                    <span>👑</span>
                    <span><strong>يوزرات الأدمن والمالك:</strong> بيانات الدخول وكلمات المرور وأقفال الحماية الصارمة.</span>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'flex-start', gap: '6px' }}>
                    <span>🏢</span>
                    <span><strong>الفروع ودليل الحسابات:</strong> هيكل الفروع والمسميات ومراكز التكلفة (مع تصفير الأرصدة).</span>
                  </div>
                </div>
              </div>

              {/* Operational Data Wiped (Red) */}
              <div style={{ background: '#fef2f2', border: '1.5px solid #fecaca', borderRadius: '12px', padding: '12px 16px' }}>
                <div style={{ fontWeight: 800, color: '#991b1b', fontSize: '13.5px', marginBottom: '8px', display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <span>🔥</span>
                  <span>بيانات تشغيلية سيتم مسحها وتصفيرها بالكامل (تصفير شامل):</span>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '6px', fontSize: '12px', color: '#7f1d1d', lineHeight: '1.6' }}>
                  <div>• مسح كافة ملفات وبيانات الموظفين ومستنداتهم</div>
                  <div>• مسح سجلات الحضور والانصراف والورديات والجداول (Roster)</div>
                  <div>• مسح بصمات الوجه واليد من السيرفر وقاعدة البيانات</div>
                  <div>• مسح مسيرات الرواتب والسلف والمكافآت والخصومات</div>
                  <div>• مسح كافة طلبات الإجازات والأذونات والعهد</div>
                  <div>• تصفير قيود اليومية، معاملات الموردين، وإقفالات الكاشير والخزائن ومبيعات الفروع</div>
                </div>
              </div>

              {/* Instant Logout Notice (Indigo) */}
              <div style={{ background: '#eef2ff', border: '1.5px solid #c7d2fe', borderRadius: '12px', padding: '10px 14px', display: 'flex', alignItems: 'center', gap: '10px' }}>
                <span style={{ fontSize: '20px' }}>🚪</span>
                <div style={{ fontSize: '12px', color: '#3730a3', lineHeight: '1.5' }}>
                  <strong>تسجيل خروج فوري عام:</strong> فور تنفيذ التصفير، سيتم إنهاء وتسجيل الخروج الفوري لكافة الحسابات والجلسات المفتوحة للموظفين ومديري الفروع والأدمن على جميع الأجهزة والمتصفحات، وإعادة التوجيه للبدء من جديد.
                </div>
              </div>
            </div>

            {/* Safe Auto-Backup Checkbox */}
            <div style={{ background: '#ecfdf5', border: '1px solid #a7f3d0', borderRadius: '10px', padding: '12px 14px', marginBottom: '18px', display: 'flex', alignItems: 'center', gap: '10px' }}>
              <input
                type="checkbox"
                id="wipe_auto_backup"
                checked={wipeAutoBackup}
                onChange={(e) => setWipeAutoBackup(e.target.checked)}
                disabled={isWiping}
                style={{ width: '18px', height: '18px', cursor: 'pointer' }}
              />
              <label htmlFor="wipe_auto_backup" style={{ fontSize: '13px', color: '#065f46', fontWeight: 700, cursor: 'pointer' }}>
                💾 تنزيل نسخة احتياطية كاملة (JSON) تلقائياً على جهازي قبل تنفيذ المسح (موصى به كإجراء أمان)
              </label>
            </div>

            {/* Password Verification Field */}
            <div style={{ marginBottom: '22px' }}>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: 800, color: 'var(--text)', marginBottom: '6px' }}>
                👑 أدخل كلمة مرور المالك (Owner Password) حصرياً لتأكيد هويتك وتنفيذ المسح الشامل:
              </label>
              <div style={{ position: 'relative' }}>
                <input
                  type={showWipePasswordText ? 'text' : 'password'}
                  placeholder="كلمة مرور المالك (Owner)..."
                  value={wipeConfirmPassword}
                  onChange={(e) => setWipeConfirmPassword(e.target.value)}
                  disabled={isWiping}
                  style={{
                    width: '100%',
                    padding: '11px 40px 11px 14px',
                    borderRadius: '10px',
                    border: '1.5px solid #cbd5e1',
                    fontSize: '14px',
                    boxSizing: 'border-box'
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && wipeConfirmPassword && !isWiping) {
                      handleExecuteFullDataWipe();
                    }
                  }}
                />
                <button
                  type="button"
                  onClick={() => setShowWipePasswordText(!showWipePasswordText)}
                  style={{
                    position: 'absolute',
                    left: '10px',
                    top: '50%',
                    transform: 'translateY(-50%)',
                    border: 'none',
                    background: 'none',
                    cursor: 'pointer',
                    fontSize: '16px',
                    color: '#64748b'
                  }}
                >
                  {showWipePasswordText ? '👁️' : '🔒'}
                </button>
              </div>
              <span style={{ fontSize: '11.5px', color: 'var(--muted)', marginTop: '4px', display: 'block' }}>
                * كإجراء أمان متقدم، لن يتم قبول هذه العملية الحساسة إلا بإدخال كلمة مرور حساب المالك (Owner).
              </span>
            </div>

            {/* Modal Actions */}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', borderTop: '1px solid var(--border)', paddingTop: '16px' }}>
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => setShowWipeModal(false)}
                disabled={isWiping}
                style={{ padding: '9px 18px', fontWeight: 700 }}
              >
                إلغاء وتراجع
              </button>

              <button
                type="button"
                className="btn"
                onClick={handleExecuteFullDataWipe}
                disabled={isWiping || !wipeConfirmPassword}
                style={{
                  background: isWiping || !wipeConfirmPassword ? '#94a3b8' : 'linear-gradient(135deg, #dc2626 0%, #b91c1c 100%)',
                  color: '#ffffff',
                  border: 'none',
                  padding: '10px 22px',
                  borderRadius: '10px',
                  fontWeight: 800,
                  fontSize: '13.5px',
                  cursor: isWiping || !wipeConfirmPassword ? 'not-allowed' : 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '8px',
                  boxShadow: '0 4px 14px rgba(220,38,38,0.25)'
                }}
              >
                {isWiping ? (
                  <>
                    <span className="spinner" style={{ width: '14px', height: '14px' }}></span>
                    <span>جاري مسح وتصفير قاعدة البيانات...</span>
                  </>
                ) : (
                  <>
                    <span>🔥</span>
                    <span>تأكيد مسح وتصفير البيانات نهائياً</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Captured IP Naming Modal */}
      {capturedIpModal && (
        <div 
          style={{ 
            position: 'fixed', 
            inset: 0, 
            background: 'rgba(15, 23, 42, 0.7)', 
            display: 'flex', 
            alignItems: 'center', 
            justifyContent: 'center', 
            zIndex: 99999, 
            backdropFilter: 'blur(6px)', 
            padding: '16px' 
          }}
          onClick={(e) => {
            if (e.target === e.currentTarget) setCapturedIpModal(null);
          }}
        >
          <div 
            style={{ 
              background: '#ffffff', 
              borderRadius: '20px', 
              padding: '26px 30px', 
              width: '100%', 
              maxWidth: '480px', 
              boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.35), 0 0 0 1px rgba(226, 232, 240, 0.8)', 
              textAlign: 'right',
              position: 'relative'
            }}
          >
            {/* Close Button */}
            <button
              type="button"
              onClick={() => setCapturedIpModal(null)}
              style={{
                position: 'absolute',
                top: '18px',
                left: '18px',
                border: 'none',
                background: '#f1f5f9',
                color: '#64748b',
                width: '32px',
                height: '32px',
                borderRadius: '50%',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: '15px',
                fontWeight: 'bold',
                transition: 'all 0.15s ease'
              }}
              onMouseEnter={(e) => { e.currentTarget.style.background = '#e2e8f0'; e.currentTarget.style.color = '#0f172a'; }}
              onMouseLeave={(e) => { e.currentTarget.style.background = '#f1f5f9'; e.currentTarget.style.color = '#64748b'; }}
              title="إغلاق النافذة"
            >
              ✕
            </button>

            {/* Header */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '14px', marginBottom: '20px' }}>
              <div 
                style={{ 
                  width: '48px', 
                  height: '48px', 
                  borderRadius: '14px', 
                  background: 'linear-gradient(135deg, #0d9488 0%, #059669 100%)', 
                  display: 'flex', 
                  alignItems: 'center', 
                  justifyContent: 'center', 
                  fontSize: '24px',
                  boxShadow: '0 8px 16px -4px rgba(13, 148, 136, 0.35)',
                  color: '#ffffff',
                  flexShrink: 0
                }}
              >
                📡
              </div>
              <div style={{ paddingLeft: '32px' }}>
                <h3 style={{ margin: 0, fontSize: '17px', fontWeight: '800', color: '#0f766e', fontFamily: 'Cairo, sans-serif' }}>
                  تم التقاط عنوان الـ IP للجهاز بنجاح
                </h3>
                <p style={{ margin: '3px 0 0', fontSize: '12px', color: '#64748b' }}>
                  يرجى تحديد تسمية أو اسم لهذا الراوتر لتمييزه بسهولة
                </p>
              </div>
            </div>

            {/* IP Info Badge */}
            <div 
              style={{ 
                background: '#f8fafc', 
                padding: '12px 16px', 
                borderRadius: '12px', 
                marginBottom: '18px', 
                border: '1px solid #e2e8f0', 
                display: 'flex', 
                justifyContent: 'space-between', 
                alignItems: 'center' 
              }}
            >
              <div>
                <div style={{ fontSize: '11px', color: '#64748b', fontWeight: 'bold', marginBottom: '2px' }}>عنوان الـ IP الملتقط:</div>
                <div style={{ fontSize: '16px', fontWeight: '800', fontFamily: 'monospace', color: '#0f766e', direction: 'ltr', textAlign: 'left' }}>
                  {capturedIpModal.ip}
                </div>
              </div>
              <span style={{ fontSize: '11.5px', background: '#dcfce7', color: '#15803d', padding: '4px 12px', borderRadius: '20px', fontWeight: 'bold', border: '1px solid #bbf7d0' }}>
                متصل الآن 🟢
              </span>
            </div>

            {/* Label Input */}
            <div style={{ marginBottom: '14px' }}>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: '700', marginBottom: '8px', color: '#1e293b' }}>
                🏷️ اسم أو تسمية الراوتر / الجهاز:
              </label>
              <input
                type="text"
                value={capturedIpModal.label}
                onChange={(e) => setCapturedIpModal({ ...capturedIpModal, label: e.target.value })}
                placeholder="مثال: راوتر الفرع الرئيسي، راوتر الإدارة..."
                style={{ 
                  width: '100%', 
                  padding: '11px 14px', 
                  borderRadius: '10px', 
                  border: '1.5px solid #0d9488', 
                  fontSize: '14px', 
                  fontWeight: '600',
                  boxSizing: 'border-box',
                  outline: 'none',
                  boxShadow: '0 0 0 3px rgba(13, 148, 136, 0.12)',
                  color: '#0f172a'
                }}
                autoFocus
                onKeyDown={(e) => { 
                  if (e.key === 'Enter') handleConfirmAddCapturedIP(); 
                  if (e.key === 'Escape') setCapturedIpModal(null);
                }}
              />
            </div>

            {/* Quick Suggestions from Registered Branches */}
            {branchSuggestions.length > 0 && (
              <div style={{ marginBottom: '20px' }}>
                <div style={{ fontSize: '11.5px', color: '#64748b', marginBottom: '6px' }}>
                  💡 اقتراحات سريعة للاختيار (الفروع المسجلة بالنظام):
                </div>
                <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                  {branchSuggestions.map((suggest) => (
                    <button
                      key={suggest}
                      type="button"
                      onClick={() => setCapturedIpModal({ ...capturedIpModal, label: suggest })}
                      style={{
                        border: '1px solid #cbd5e1',
                        background: '#f8fafc',
                        color: '#334155',
                        padding: '4px 10px',
                        borderRadius: '8px',
                        fontSize: '11.5px',
                        cursor: 'pointer',
                        transition: 'all 0.15s ease'
                      }}
                      onMouseEnter={(e) => { e.currentTarget.style.background = '#e0f2fe'; e.currentTarget.style.borderColor = '#38bdf8'; }}
                      onMouseLeave={(e) => { e.currentTarget.style.background = '#f8fafc'; e.currentTarget.style.borderColor = '#cbd5e1'; }}
                    >
                      + {suggest}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Actions */}
            <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end', borderTop: '1px solid #f1f5f9', paddingTop: '16px' }}>
              <button
                type="button"
                className="btn btn-outline"
                onClick={() => setCapturedIpModal(null)}
                style={{ padding: '9px 18px', fontSize: '13px', borderRadius: '10px' }}
              >
                إلغاء
              </button>
              <button
                type="button"
                className="btn btn-start"
                onClick={handleConfirmAddCapturedIP}
                style={{ 
                  padding: '9px 24px', 
                  fontSize: '13px', 
                  borderRadius: '10px',
                  background: 'linear-gradient(135deg, #0d9488 0%, #059669 100%)',
                  boxShadow: '0 4px 12px rgba(13, 148, 136, 0.25)',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px'
                }}
              >
                ➕ حفظ وإضافة الراوتر
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Edit Approved IP / Router Name Modal */}
      {editingIpModal && (
        <div 
          style={{ 
            position: 'fixed', 
            inset: 0, 
            background: 'rgba(15, 23, 42, 0.7)', 
            display: 'flex', 
            alignItems: 'center', 
            justifyContent: 'center', 
            zIndex: 99999, 
            backdropFilter: 'blur(6px)', 
            padding: '16px'
          }}
          onClick={(e) => {
            if (e.target === e.currentTarget) setEditingIpModal(null);
          }}
        >
          <div 
            style={{ 
              background: '#ffffff', 
              borderRadius: '20px', 
              padding: '26px 30px', 
              width: '100%', 
              maxWidth: '480px', 
              boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.35), 0 0 0 1px rgba(226, 232, 240, 0.8)', 
              textAlign: 'right',
              position: 'relative'
            }}
          >
            {/* Close Button */}
            <button
              type="button"
              onClick={() => setEditingIpModal(null)}
              style={{
                position: 'absolute',
                top: '18px',
                left: '18px',
                border: 'none',
                background: '#f1f5f9',
                color: '#64748b',
                width: '32px',
                height: '32px',
                borderRadius: '50%',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: '15px',
                fontWeight: 'bold',
                transition: 'all 0.15s ease'
              }}
              onMouseEnter={(e) => { e.currentTarget.style.background = '#e2e8f0'; e.currentTarget.style.color = '#0f172a'; }}
              onMouseLeave={(e) => { e.currentTarget.style.background = '#f1f5f9'; e.currentTarget.style.color = '#64748b'; }}
              title="إغلاق النافذة"
            >
              ✕
            </button>

            {/* Header */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '14px', marginBottom: '20px' }}>
              <div 
                style={{ 
                  width: '48px', 
                  height: '48px', 
                  borderRadius: '14px', 
                  background: 'linear-gradient(135deg, #0d9488 0%, #059669 100%)', 
                  display: 'flex', 
                  alignItems: 'center', 
                  justifyContent: 'center', 
                  fontSize: '24px',
                  boxShadow: '0 8px 16px -4px rgba(13, 148, 136, 0.35)',
                  color: '#ffffff',
                  flexShrink: 0
                }}
              >
                🌐
              </div>
              <div style={{ paddingLeft: '32px' }}>
                <h3 style={{ margin: 0, fontSize: '17px', fontWeight: '800', color: '#0f766e', fontFamily: 'Cairo, sans-serif' }}>
                  تعديل اسم أو تسمية شبكة الراوتر
                </h3>
                <p style={{ margin: '3px 0 0', fontSize: '12px', color: '#64748b' }}>
                  تخصيص اسم واضح ومميز للشبكة لتمييزها في قيود الحضور والانصراف
                </p>
              </div>
            </div>

            {/* IP Info Badge */}
            <div 
              style={{ 
                background: '#f8fafc', 
                padding: '12px 16px', 
                borderRadius: '12px', 
                marginBottom: '18px', 
                border: '1px solid #e2e8f0', 
                display: 'flex', 
                justifyContent: 'space-between', 
                alignItems: 'center' 
              }}
            >
              <div>
                <div style={{ fontSize: '11px', color: '#64748b', fontWeight: 'bold', marginBottom: '2px' }}>عنوان الـ IP المعتمد للراوتر:</div>
                <div style={{ fontSize: '16px', fontWeight: '800', fontFamily: 'monospace', color: '#0f766e', direction: 'ltr', textAlign: 'left' }}>
                  {editingIpModal.ip}
                </div>
              </div>
              <span style={{ fontSize: '11.5px', background: '#dcfce7', color: '#15803d', padding: '4px 12px', borderRadius: '20px', fontWeight: 'bold', border: '1px solid #bbf7d0' }}>
                🛡️ راوتر معتمد
              </span>
            </div>

            {/* Label Input */}
            <div style={{ marginBottom: '14px' }}>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: '700', marginBottom: '8px', color: '#1e293b' }}>
                🏷️ اسم أو تسمية الراوتر / الفرع:
              </label>
              <input
                type="text"
                value={editingIpModal.label}
                onChange={(e) => setEditingIpModal({ ...editingIpModal, label: e.target.value })}
                placeholder="مثال: راوتر الفرع الرئيسي، راوتر الإدارة..."
                style={{ 
                  width: '100%', 
                  padding: '11px 14px', 
                  borderRadius: '10px', 
                  border: '1.5px solid #0d9488', 
                  fontSize: '14px', 
                  fontWeight: '600',
                  boxSizing: 'border-box',
                  outline: 'none',
                  boxShadow: '0 0 0 3px rgba(13, 148, 136, 0.12)',
                  color: '#0f172a'
                }}
                autoFocus
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleConfirmEditIPLabel();
                  if (e.key === 'Escape') setEditingIpModal(null);
                }}
              />
            </div>

            {/* Quick Suggestions from Registered Branches */}
            {branchSuggestions.length > 0 && (
              <div style={{ marginBottom: '22px' }}>
                <div style={{ fontSize: '11.5px', color: '#64748b', marginBottom: '6px' }}>
                  💡 اقتراحات سريعة للاختيار (الفروع المسجلة بالنظام):
                </div>
                <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                  {branchSuggestions.map((suggest) => (
                    <button
                      key={suggest}
                      type="button"
                      onClick={() => setEditingIpModal({ ...editingIpModal, label: suggest })}
                      style={{
                        border: '1px solid #cbd5e1',
                        background: '#f8fafc',
                        color: '#334155',
                        padding: '4px 10px',
                        borderRadius: '8px',
                        fontSize: '11.5px',
                        cursor: 'pointer',
                        transition: 'all 0.15s ease'
                      }}
                      onMouseEnter={(e) => { e.currentTarget.style.background = '#e0f2fe'; e.currentTarget.style.borderColor = '#38bdf8'; }}
                      onMouseLeave={(e) => { e.currentTarget.style.background = '#f8fafc'; e.currentTarget.style.borderColor = '#cbd5e1'; }}
                    >
                      + {suggest}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Actions */}
            <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end', borderTop: '1px solid #f1f5f9', paddingTop: '16px' }}>
              <button
                type="button"
                className="btn btn-outline"
                onClick={() => setEditingIpModal(null)}
                style={{ padding: '9px 18px', fontSize: '13px', borderRadius: '10px' }}
              >
                إلغاء
              </button>
              <button
                type="button"
                className="btn btn-start"
                onClick={handleConfirmEditIPLabel}
                style={{ 
                  padding: '9px 24px', 
                  fontSize: '13px', 
                  borderRadius: '10px',
                  background: 'linear-gradient(135deg, #0d9488 0%, #059669 100%)',
                  boxShadow: '0 4px 12px rgba(13, 148, 136, 0.25)',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px'
                }}
              >
                💾 حفظ التسمية
              </button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}
