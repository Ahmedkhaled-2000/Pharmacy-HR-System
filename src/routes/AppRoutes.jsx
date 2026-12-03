import React, { Suspense, lazy, useState, useMemo, useEffect, useCallback, useTransition, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { getPublicSystemUrl } from '../utils/systemUrlHelper';

import ErrorBoundary from '../components/common/ErrorBoundary';
import { selfHealingEngine } from '../utils/selfHealingEngine';
import LoginPage from '../components/auth/LoginPage';
import DesktopLayout from '../components/layout/DesktopLayout';
// Lazy Loaded Independent Systems (Code-Splitting for Lightning Speed)
import Dashboard from '../components/dashboard/Dashboard';
const EmployeesHubModule = lazy(() => import('../components/employees/EmployeesHubModule'));
const BranchManagementModule = lazy(() => import('../components/branches/BranchManagementModule'));
const BranchMonthlyRosterModule = lazy(() => import('../components/branches/BranchMonthlyRosterModule'));
const BranchSalesModule = lazy(() => import('../components/branches/BranchSalesModule'));
const BranchAttendanceTimelineModule = lazy(() => import('../components/branches/BranchAttendanceTimelineModule'));
const RequestsModule = lazy(() => import('../components/requests/RequestsModule'));
const LeavesTrackingModule = lazy(() => import('../components/leaves/LeavesTrackingModule'));
const EmployeePermissionsManagementModule = lazy(() => import('../components/permissions/EmployeePermissionsManagementModule'));
const PayrollModule = lazy(() => import('../components/payroll/PayrollModule'));
const AdjustmentsModule = lazy(() => import('../components/adjustments/AdjustmentsModule'));
const WhatsAppCenterModule = lazy(() => import('../components/whatsapp/WhatsAppCenterModule'));
const AdminDirectivesModule = lazy(() => import('../components/directives/AdminDirectivesModule'));
const BylawsModule = lazy(() => import('../components/bylaws/BylawsModule'));
const AdminResignationModule = lazy(() => import('../components/resignation/AdminResignationModule'));
const EvaluationsModule = lazy(() => import('../components/evaluations/EvaluationsModule'));
const LoansMedsModule = lazy(() => import('../components/loans/LoansMedsModule'));
const IncomeExpensesModule = lazy(() => import('../components/finance/IncomeExpensesModule'));
const FinancialReportsModule = lazy(() => import('../components/finance/FinancialReportsModule'));
const SettingsModule = lazy(() => import('../components/settings/SettingsModule'));
const NotificationCenterModule = lazy(() => import('../components/notifications/NotificationCenterModule'));
const ApprovalCenterModule = lazy(() => import('../components/approvals/ApprovalCenterModule'));

// Lazy Loaded Independent Systems (Code-Splitting for Lightning Speed)
const EmployeePortalView = lazy(() => import('../components/employee-portal/EmployeePortalView'));
const BranchManagerView = lazy(() => import('../components/branch-manager/BranchManagerView'));
const ArchiveSystemView = lazy(() => import('../components/archive/ArchiveSystemView'));
const AccountsSystemView = lazy(() => import('../components/accounts/AccountsSystemView'));
const PublicCandidateApplyPortal = lazy(() => import('../components/recruitment/PublicCandidateApplyPortal'));
const InterviewerEvaluationPortal = lazy(() => import('../components/recruitment/InterviewerEvaluationPortal'));
const ElectronicKioskView = lazy(() => import('../components/kiosk/ElectronicKioskView'));
const DeveloperPortalView = lazy(() => import('../components/developer/DeveloperPortalView'));
const CompanyRegisterPage = lazy(() => import('../components/auth/CompanyRegisterPage'));
const OutstockSystemView = lazy(() => import('../components/outstock/OutstockSystemView'));
const PosSystemView = lazy(() => import('../components/pos/PosSystemView'));
const StockSystemView = lazy(() => import('../components/stock/StockSystemView'));
const OwnerAccessAndIdentityModule = lazy(() => import('../components/permissions/OwnerAccessAndIdentityModule'));
import OwnerCommandLaunchpadModal from '../components/auth/OwnerCommandLaunchpadModal';
import UnifiedWorkspaceSwitcherModal from '../components/auth/UnifiedWorkspaceSwitcherModal';
import { applyBrandIdentityToDOM, getEffectiveBrandIdentity } from '../utils/brandThemeEngine';
import { isModuleAllowed, resolveFirstAllowedRoute, resolveEmployeeUnifiedAccess } from '../utils/permissionUtils';
import OutstockOwnerGate from '../components/outstock/OutstockOwnerGate';
import AdminSuspensionView from '../components/auth/AdminSuspensionView';
import StaffSuspensionView from '../components/auth/StaffSuspensionView';
import GhostModeBanner from '../components/common/GhostModeBanner';
import SovereignSimulationBar from '../components/common/SovereignSimulationBar';
import SystemLockScreen from '../components/common/SystemLockScreen';
import ScreenMaintenanceView from '../components/common/ScreenMaintenanceView';
import DeveloperAuthGate from '../components/developer/DeveloperAuthGate';
import { developerLogin } from '../services/developerApi';
import { RouteSkeletonSelector } from '../components/common/SkeletonLoaders';

import { useAuth } from '../context/AuthContext';
import { useData } from '../context/DataContext';
import { useUI } from '../context/UIContext';
import { useNotifications } from '../context/NotificationContext';
import { useAttendanceEngine } from '../hooks/useAttendanceEngine';
import { useRequestsManager } from '../hooks/useRequestsManager';
import { useExcelOperations } from '../hooks/useExcelOperations';
import { useDailyDigestCron } from '../hooks/useDailyDigestCron';
import { arabicMonthLabel, fmt, getEmpWhatsAppPhone, normalizeState } from '../utils/formatters';
import { fetchRemoteState, saveStateLocally } from '../utils/offlineSync';
import { smartMergeStates } from '../utils/stateMerger';
import { apiLogin, extractValidSubdomain, getValidAuthToken, API_BASE_URL, getDeveloperToken, clearDeveloperSession, getActiveStorageKey } from '../utils/apiClient';
import { outstockLogin, outstockGetBranches } from '../utils/outstockApiClient';
import {
  getAuthoritativeEmployeeRates,
  getAuthoritativeScheduledShift,
  getAuthoritativeShiftMetrics,
  calculateAuthoritativeCycleSummary,
  generateAuthoritativeAuditDossier
} from '../utils/unifiedPayrollEngine';
import {
  runPayrollHealthAudit,
  formatPayrollHealthAlertsForWhatsApp
} from '../utils/payrollWatchdog';

/**
 * ⚡ غلاف ذري فائق الأداء للتبويبات المحفوظة في الذاكرة (Keep-Alive Frozen Tab Pane)
 * يضمن تجميد إعادة الرسم تماماً (0ms CPU) طالما أن القسم غير نشط (display: none)
 * ويعيد التفعيل فور اختيار المستخدم للتبويب بأحدث البيانات دون أي تأخير
 */
const KeepAliveFrozenPane = React.memo(function KeepAliveFrozenPane({ active, children }) {
  return (
    <div
      style={{
        display: active ? 'block' : 'none',
        width: '100%',
        contentVisibility: active ? 'visible' : 'hidden'
      }}
    >
      {children}
    </div>
  );
}, (prev, next) => {
  // إذا كان التبويب مخفياً في الرندرة السابقة وما زال مخفياً في الرندرة الحالية:
  // نمنع إعادة رسم الشجرة الداخلية نهائياً (Skip Diffing & Calculations)!
  if (!prev.active && !next.active) {
    return true;
  }
  // إذا أصبح نشطاً، أو كان نشطاً وأصبح مخفياً، ننفذ التحديث
  return false;
});

export default function AppRoutes() {
  const location = useLocation();
  const navigate = useNavigate();
  const [selectedRosterBranchId, setSelectedRosterBranchId] = useState('');

  // حالة إيقاف النظام مؤقتاً (Scroll Lock) - تستمر سارية حتى بعد إغلاق التطبيق أو المتصفح أو إعادة تشغيل الجهاز
  const [isSystemLocked, setIsSystemLocked] = useState(() => {
    try {
      return localStorage.getItem('app_system_locked') === 'true' || sessionStorage.getItem('app_system_locked') === 'true';
    } catch {
      return false;
    }
  });

  const {
    themeMode,
    toggleTheme,
    authRole,
    currentBranch,
    currentEmpUser,
    setCurrentEmpUser,
    activeNavTab,
    setActiveNavTab,
    activeSubTab,
    setActiveSubTab,
    isAdminLoggedIn,
    handleUnifiedLogin,
    handleEmpLogin,
    handleLogout
  } = useAuth();

  const {
    state,
    setState,
    saveState,
    triggerManualSync,
    refreshLiveAttendanceNow,
    isLoading,
    isSyncing,
    lastSyncTime,
    isOffline,
    pendingSyncCount,
    getEmp,
    getEmpPermission,
    computeEmpSummary,
    computeGrandPayroll
  } = useData();

  // ── محرك التنقل المتزامن والكاش الذكي LRU للأقسام المفتوحة (Concurrent Navigation & Max 3 Keep-Alive Tabs) ──
  const [isTabTransitionPending, startTabTransition] = useTransition();
  const [optimisticTab, setOptimisticTab] = useState(activeNavTab);
  const [visitedTabOrder, setVisitedTabOrder] = useState(() => ['dashboard']);
  const MAX_KEEP_ALIVE_TABS = 3;

  useEffect(() => {
    setOptimisticTab(activeNavTab);
  }, [activeNavTab]);

  useEffect(() => {
    if (activeNavTab) {
      const canonicalTab = (activeNavTab === 'attendance' || activeNavTab === 'electronic-attendance' || activeNavTab === 'roster')
        ? 'employees'
        : activeNavTab;
      setVisitedTabOrder(prev => {
        if (prev[prev.length - 1] === canonicalTab) return prev;
        const next = prev.filter(t => t !== canonicalTab);
        next.push(canonicalTab);
        return next.length > MAX_KEEP_ALIVE_TABS ? next.slice(-MAX_KEEP_ALIVE_TABS) : next;
      });
    }
  }, [activeNavTab]);

  // ── تحميل استباقي خامل لأقسام الإدارة في الخلفية (Idle Preloading for Zero-Delay Navigation) ──
  useEffect(() => {
    const modulesToPreload = [
      () => import('../components/payroll/PayrollModule'),
      () => import('../components/employees/EmployeesHubModule'),
      () => import('../components/requests/RequestsModule'),
      () => import('../components/branches/BranchManagementModule'),
      () => import('../components/adjustments/AdjustmentsModule'),
      () => import('../components/leaves/LeavesTrackingModule'),
      () => import('../components/loans/LoansMedsModule'),
      () => import('../components/finance/IncomeExpensesModule'),
      () => import('../components/finance/FinancialReportsModule'),
      () => import('../components/settings/SettingsModule'),
    ];

    let currentIdx = 0;
    const loadNext = () => {
      if (currentIdx >= modulesToPreload.length) return;
      const fn = modulesToPreload[currentIdx++];
      fn().catch(() => { }).finally(() => {
        if (typeof window !== 'undefined' && 'requestIdleCallback' in window) {
          window.requestIdleCallback(loadNext, { timeout: 4000 });
        } else {
          setTimeout(loadNext, 1000);
        }
      });
    };

    const startTimer = setTimeout(() => {
      if (typeof window !== 'undefined' && 'requestIdleCallback' in window) {
        window.requestIdleCallback(loadNext, { timeout: 5000 });
      } else {
        setTimeout(loadNext, 1000);
      }
    }, 3500);

    return () => clearTimeout(startTimer);
  }, []);

  const handleTabSwitch = useCallback((targetTab) => {
    const canonicalTab = (targetTab === 'attendance' || targetTab === 'electronic-attendance' || targetTab === 'roster')
      ? 'employees'
      : targetTab;
    // استجابة تفاؤلية فورية للزر المنقور (0ms Visual Feedback)
    setOptimisticTab(targetTab);
    startTabTransition(() => {
      setVisitedTabOrder(prev => {
        if (prev[prev.length - 1] === canonicalTab) return prev;
        const next = prev.filter(t => t !== canonicalTab);
        next.push(canonicalTab);
        return next.length > MAX_KEEP_ALIVE_TABS ? next.slice(-MAX_KEEP_ALIVE_TABS) : next;
      });
      setActiveNavTab(targetTab);
    });
  }, [setActiveNavTab]);

  const handleSubTabSwitch = useCallback((sub) => {
    startTabTransition(() => {
      setActiveSubTab(sub);
    });
  }, [setActiveSubTab]);

  // دالة فحص فورية لتصيير التبويب ضمن الكاش الذكي LRU
  const isTabVisited = useCallback((tabKey) => {
    if (visitedTabOrder.includes(tabKey)) return true;
    const canonical = (activeNavTab === 'attendance' || activeNavTab === 'electronic-attendance' || activeNavTab === 'roster')
      ? 'employees'
      : activeNavTab;
    return canonical === tabKey;
  }, [visitedTabOrder, activeNavTab]);

  // ── فحص حالة إيقاف الشركة أو تعليق الحساب (Tenant Suspension State) ──
  const [tenantSuspension, setTenantSuspension] = useState(() => {
    try {
      const saved = localStorage.getItem('app_tenant_suspension');
      return saved ? JSON.parse(saved) : null;
    } catch {
      return null;
    }
  });

  useEffect(() => {
    const handleStatusChange = (e) => {
      const data = e?.detail || e;
      if (!data) return;
      if (data.status === 'suspended' || data.status === 'expired' || data.isSuspended) {
        const suspObj = {
          isSuspended: true,
          reason: data.suspension_reason || data.reason || 'تم تعليق حساب المنظومة',
          customAdminMsg: data.custom_admin_msg || data.customAdminMsg || '',
          customStaffMsg: data.custom_staff_msg || data.customStaffMsg || ''
        };
        setTenantSuspension(suspObj);
        try { localStorage.setItem('app_tenant_suspension', JSON.stringify(suspObj)); } catch { }
      } else if (data.status === 'active') {
        setTenantSuspension(null);
        try { localStorage.removeItem('app_tenant_suspension'); } catch { }
      }
    };

    window.addEventListener('app:tenant-suspended', handleStatusChange);
    return () => {
      window.removeEventListener('app:tenant-suspended', handleStatusChange);
    };
  }, []);

  // ── منظومة التبديل الموحد والتحكم السيادي (Unified Access & Switcher) ──
  const [showOwnerLaunchpad, setShowOwnerLaunchpad] = useState(false);
  const [isOwnerLoginGateActive, setIsOwnerLoginGateActive] = useState(false);
  const [pendingOwnerAuth, setPendingOwnerAuth] = useState(null);
  const [showWorkspaceSwitcher, setShowWorkspaceSwitcher] = useState(false);
  const [switcherUser, setSwitcherUser] = useState(null);
  const [ownerDisplayName, setOwnerDisplayName] = useState(() => {
    try {
      return localStorage.getItem('app_owner_display_name') || 'المالك (Owner)';
    } catch {
      return 'المالك (Owner)';
    }
  });

  // ── حالة محاكاة المالك السيادي لأي فرع أو دور ميداني (Sovereign Simulation Mode) ──
  const [isOwnerSimulating, setIsOwnerSimulating] = useState(() => {
    try {
      return sessionStorage.getItem('app_owner_simulation_active') === 'true';
    } catch {
      return false;
    }
  });
  const [ownerSimulationTitle, setOwnerSimulationTitle] = useState(() => {
    try {
      return sessionStorage.getItem('app_owner_simulation_title') || '';
    } catch {
      return '';
    }
  });

  // تطبيق هوية المنظومة تلقائياً عند الإقلاع أو تحديث الإعدادات
  useEffect(() => {
    const brand = getEffectiveBrandIdentity(state?.orgSettings);
    applyBrandIdentityToDOM(brand);
  }, [state?.orgSettings?.brandIdentity, state?.orgSettings?.orgName, state?.orgSettings?.generalManagerName]);

  // الاستماع لأحداث فتح البوابة والمحول الموحد من الشريط العلوي أو شاشات النظام
  useEffect(() => {
    const handleOpenOwnerLaunchpad = () => setShowOwnerLaunchpad(true);
    const handleOpenWorkspaceSwitcher = (e) => {
      let u = e?.detail?.user || switcherUser || currentEmpUser;
      if (!u) {
        try {
          const saved = localStorage.getItem('app_current_emp_user') || localStorage.getItem('outstock_user');
          if (saved) u = JSON.parse(saved);
        } catch { }
      }
      if (!u && authRole === 'branch' && currentBranch?.managerId) {
        u = (state?.employees || []).find(emp => emp && (String(emp.id) === String(currentBranch.managerId) || (currentBranch.code && String(emp.code) === String(currentBranch.code))));
      }
      if (u) {
        const fullEmp = (state?.employees || []).find(emp => emp && (
          (u.id && (String(emp.id) === String(u.id) || String(emp.code) === String(u.id))) ||
          (u.code && (String(emp.code) === String(u.code) || String(emp.id) === String(u.code))) ||
          (u.username && (String(emp.username) === String(u.username) || String(emp.code) === String(u.username)))
        ));
        const mergedUser = fullEmp ? { ...fullEmp, ...u } : { ...u };
        const uAccess = resolveEmployeeUnifiedAccess(mergedUser, state?.orgSettings);
        if (uAccess) {
          mergedUser.unifiedAccess = uAccess;
        }
        setSwitcherUser(mergedUser);
      }
      setShowWorkspaceSwitcher(true);
    };
    window.addEventListener('app:open-owner-launchpad', handleOpenOwnerLaunchpad);
    window.addEventListener('app:open-workspace-switcher', handleOpenWorkspaceSwitcher);
    return () => {
      window.removeEventListener('app:open-owner-launchpad', handleOpenOwnerLaunchpad);
      window.removeEventListener('app:open-workspace-switcher', handleOpenWorkspaceSwitcher);
    };
  }, [currentEmpUser, switcherUser, authRole, currentBranch, state?.employees, state?.orgSettings]);

  // إنهاء وضع محاكاة المالك والعودة الفورية لبوابة قيادة المالك المركزية
  const handleExitOwnerSimulation = useCallback(() => {
    try {
      const backupStr = localStorage.getItem('app_owner_sim_backup');
      const backup = backupStr ? JSON.parse(backupStr) : null;

      localStorage.setItem('app_auth_role', 'owner');
      localStorage.setItem('app_owner_authenticated', 'true');
      sessionStorage.setItem('app_owner_authenticated', 'true');

      if (backup?.passwordSnapshot) {
        localStorage.setItem('app_owner_password_snapshot', backup.passwordSnapshot);
      }
      if (backup?.usernameSnapshot) {
        localStorage.setItem('app_owner_username_snapshot', backup.usernameSnapshot);
      }
      if (backup?.displayName) {
        localStorage.setItem('app_owner_display_name', backup.displayName);
      }
      if (backup?.sessionVersion) {
        localStorage.setItem('app_owner_session_version', backup.sessionVersion);
      }

      sessionStorage.removeItem('app_owner_simulation_active');
      sessionStorage.removeItem('app_owner_simulation_title');
      sessionStorage.removeItem('app_owner_simulation_type');
      localStorage.removeItem('app_owner_sim_backup');
      localStorage.removeItem('outstock_user');
      localStorage.removeItem('outstock_branch');
    } catch (e) {
      console.warn('Error restoring owner simulation:', e);
    }

    setIsOwnerSimulating(false);
    setOwnerSimulationTitle('');
    handleUnifiedLogin({ role: 'owner', redirectTab: 'dashboard' });
    setActiveNavTab('dashboard');
    setShowOwnerLaunchpad(true);
  }, [handleUnifiedLogin, setActiveNavTab]);

  const handleSelectOwnerSystem = useCallback((systemAction) => {
    setShowOwnerLaunchpad(false);

    // دالة مساعدة لحفظ بيانات جلسة المالك قبل تفعيل المحاكاة
    const backupOwnerSession = (simTitle, simType) => {
      try {
        const ownerBackup = {
          authenticated: 'true',
          displayName: localStorage.getItem('app_owner_display_name') || ownerDisplayName || 'سيف',
          usernameSnapshot: localStorage.getItem('app_owner_username_snapshot') || 'saif',
          passwordSnapshot: localStorage.getItem('app_owner_password_snapshot') || '',
          sessionVersion: localStorage.getItem('app_owner_session_version') || '1'
        };
        localStorage.setItem('app_owner_sim_backup', JSON.stringify(ownerBackup));
        sessionStorage.setItem('app_owner_simulation_active', 'true');
        sessionStorage.setItem('app_owner_simulation_title', simTitle);
        sessionStorage.setItem('app_owner_simulation_type', simType);
        setIsOwnerSimulating(true);
        setOwnerSimulationTitle(simTitle);
      } catch { }
    };

    // 1. التعامل مع بوابات المحاكاة الثلاثة (صيدلية فرع / مدير فرع / فريق المشتريات والتجميل)
    if (typeof systemAction === 'object' && systemAction !== null) {
      const { type, branch, member, role } = systemAction;

      // 1.1 صيدلية نواقص لفرع محدد (OutStock Pharmacy)
      if (type === 'outstock_pharmacy') {
        const bId = branch?.id || branch?.code;
        const bName = branch?.name || branch?.branchName || bId;
        backupOwnerSession(`صيدلية فرع: ${bName}`, 'outstock_pharmacy');

        const simUser = {
          id: `sim_pharmacy_${bId}`,
          name: `صيدلية ${bName}`,
          role: 'pharmacy',
          branch_id: bId,
          branch: branch,
          isOwnerSimulating: true
        };

        try {
          localStorage.setItem('outstock_branch', JSON.stringify(branch));
          localStorage.setItem('outstock_user', JSON.stringify(simUser));
          getValidAuthToken().then((t) => { if (t) localStorage.setItem('outstock_token', t); }).catch(() => { });
        } catch { }

        handleUnifiedLogin({
          role: 'outstock_pharmacy',
          branch: branch,
          user: simUser,
          redirectTab: 'outstock'
        });
        setActiveNavTab('outstock');
        return;
      }

      // 1.2 لوحة مدير فرع محدد (Branch Manager View)
      if (type === 'branch_manager') {
        const bId = branch?.id || branch?.code;
        const bName = branch?.name || branch?.branchName || bId;
        backupOwnerSession(`مدير فرع: ${bName}`, 'branch_manager');

        const mgrEmp = (state?.employees || []).find(e => e && (
          String(e.id) === String(branch?.managerId) ||
          (String(e.branchId) === String(bId) && (e.role === 'branch_manager' || e.isBranchManager))
        ));

        const simUser = {
          ...(mgrEmp || {}),
          id: mgrEmp?.id || `sim_mgr_${bId}`,
          name: mgrEmp?.name || `مدير فرع ${bName}`,
          role: 'branch',
          branchId: bId,
          branch: branch,
          isOwnerSimulating: true
        };

        handleUnifiedLogin({
          role: 'branch',
          branch: branch,
          user: simUser,
          redirectTab: 'branch'
        });
        setActiveNavTab('branch');
        return;
      }

      // 1.3 إدارة المشتريات ومسؤولو التجميل (Procurement & Cosmetics Team)
      if (type === 'procurement_member') {
        const targetRole = role || member?.role || 'procurement_manager';

        if (targetRole === 'procurement_manager') {
          backupOwnerSession('مدير المشتريات العام (كافة الفروع 🌐)', 'procurement_manager');
          const simUser = {
            ...(member || {}),
            id: member?.id || 'sim_proc_mgr',
            name: member?.name || 'مدير المشتريات العام',
            role: 'procurement_manager',
            allBranchesAccess: true,
            isOwnerSimulating: true
          };

          try {
            localStorage.setItem('outstock_user', JSON.stringify(simUser));
            localStorage.setItem('outstock_branch', JSON.stringify({ id: 'all', name: 'كافة الفروع' }));
          } catch { }

          handleUnifiedLogin({
            role: 'outstock_procurement_manager',
            branch: { id: 'all', name: 'كافة الفروع' },
            user: simUser,
            redirectTab: 'outstock'
          });
          setActiveNavTab('outstock');
          return;
        }

        if (targetRole === 'cosmetics_officer') {
          const memName = member?.name || member?.username || 'مسؤول التجميل';
          backupOwnerSession(`${memName} (مسؤول تجميل 💄)`, 'cosmetics_officer');
          const simUser = {
            ...(member || {}),
            role: 'cosmetics_officer',
            category_scope: 'cosmetics',
            isOwnerSimulating: true
          };

          try {
            localStorage.setItem('outstock_user', JSON.stringify(simUser));
          } catch { }

          handleUnifiedLogin({
            role: 'outstock_cosmetics_officer',
            branch: { id: 'all', name: 'كافة الفروع' },
            user: simUser,
            redirectTab: 'outstock'
          });
          setActiveNavTab('outstock');
          return;
        }

        // أخصائي مشتريات عام
        const memName = member?.name || member?.username || 'أخصائي مشتريات';
        backupOwnerSession(`${memName} (فريق المشتريات 📦)`, 'procurement_officer');
        const simUser = {
          ...(member || {}),
          role: 'procurement_officer',
          isOwnerSimulating: true
        };

        try {
          localStorage.setItem('outstock_user', JSON.stringify(simUser));
        } catch { }

        handleUnifiedLogin({
          role: 'outstock_procurement_officer',
          branch: { id: 'all', name: 'كافة الفروع' },
          user: simUser,
          redirectTab: 'outstock'
        });
        setActiveNavTab('outstock');
        return;
      }
    }

    // 2. التعامل مع المنظومات السيادية الأربعة الأصلية
    const systemId = systemAction;
    let targetTab = 'dashboard';
    if (systemId === 'hr') {
      targetTab = 'dashboard';
    } else if (systemId === 'outstock') {
      targetTab = 'outstock';
    } else if (systemId === 'accounts') {
      targetTab = 'accounts';
    } else if (systemId === 'stock') {
      if (isOwnerLoginGateActive && pendingOwnerAuth) {
        const { cleanPass, dName, org, authResult } = pendingOwnerAuth;
        const ownerUsername = authResult?.ownerUser?.username || 'saif';
        try {
          localStorage.setItem('app_auth_role', 'owner');
          localStorage.setItem('app_owner_authenticated', 'true');
          localStorage.setItem('app_owner_display_name', dName);
          localStorage.setItem('app_owner_password_snapshot', cleanPass);
          localStorage.setItem('app_owner_username_snapshot', ownerUsername);
          localStorage.setItem('app_current_owner', JSON.stringify({
            id: authResult?.ownerUser?.id || `owner_${ownerUsername}`,
            username: ownerUsername,
            fullName: dName,
            name: dName,
            isOwner: true,
            password: cleanPass
          }));
          const ownerSessionVer = String(authResult?.ownerUser?.sessionVersion !== undefined ? authResult.ownerUser.sessionVersion : (org?.ownerSessionVersion || 1));
          localStorage.setItem('app_owner_session_version', ownerSessionVer);
          sessionStorage.setItem('app_owner_authenticated', 'true');
          sessionStorage.setItem('app_owner_username_snapshot', ownerUsername);
          sessionStorage.setItem('app_owner_session_version', ownerSessionVer);
        } catch { }
        setIsOwnerLoginGateActive(false);
        setPendingOwnerAuth(null);
      }
      window.location.href = '/stock';
      return;
    } else if (systemId === 'permissions') {
      targetTab = 'owner-permissions';
    }

    if (isOwnerLoginGateActive && pendingOwnerAuth) {
      const { cleanPass, dName, org, authResult } = pendingOwnerAuth;
      const ownerUsername = authResult?.ownerUser?.username || 'saif';
      try {
        localStorage.setItem('app_auth_role', 'owner');
        localStorage.setItem('app_owner_authenticated', 'true');
        localStorage.setItem('app_owner_display_name', dName);
        localStorage.setItem('app_owner_password_snapshot', cleanPass);
        localStorage.setItem('app_owner_username_snapshot', ownerUsername);
        localStorage.setItem('app_current_owner', JSON.stringify({
          id: authResult?.ownerUser?.id || `owner_${ownerUsername}`,
          username: ownerUsername,
          fullName: dName,
          name: dName,
          isOwner: true,
          password: cleanPass
        }));
        const ownerSessionVer = String(authResult?.ownerUser?.sessionVersion !== undefined ? authResult.ownerUser.sessionVersion : (org?.ownerSessionVersion || 1));
        localStorage.setItem('app_owner_session_version', ownerSessionVer);
        sessionStorage.setItem('app_owner_authenticated', 'true');
        sessionStorage.setItem('app_owner_username_snapshot', ownerUsername);
        sessionStorage.setItem('app_owner_session_version', ownerSessionVer);
      } catch { }
      setIsOwnerLoginGateActive(false);
      setPendingOwnerAuth(null);

      handleUnifiedLogin({ role: 'owner', redirectTab: targetTab, user: authResult?.ownerUser });
      setActiveNavTab(targetTab);
      return;
    }

    setActiveNavTab(targetTab);
  }, [isOwnerLoginGateActive, pendingOwnerAuth, handleUnifiedLogin, setActiveNavTab, ownerDisplayName, state?.employees]);

  const handleCancelOwnerLaunchpad = useCallback(() => {
    setShowOwnerLaunchpad(false);
    if (isOwnerLoginGateActive) {
      setIsOwnerLoginGateActive(false);
      setPendingOwnerAuth(null);
      handleLogout();
    }
  }, [isOwnerLoginGateActive, handleLogout]);

  const handleSelectWorkspace = useCallback((workspace) => {
    setShowWorkspaceSwitcher(false);
    const targetUser = switcherUser || currentEmpUser || (() => {
      try {
        const raw = localStorage.getItem('app_current_emp_user') || localStorage.getItem('outstock_user');
        return raw ? JSON.parse(raw) : null;
      } catch { return null; }
    })();
    if (!workspace || !targetUser) return;

    const kind = workspace.type || workspace.id;
    const isStandalonePath = location.pathname.startsWith('/outstock') ||
      location.pathname.startsWith('/stock') ||
      location.pathname.startsWith('/accounts') ||
      location.pathname.startsWith('/pos');

    if (kind === 'portal' || kind === 'hr_portal') {
      if (isStandalonePath) navigate('/');
      handleUnifiedLogin({ role: 'employee', user: targetUser, redirectTab: 'portal' });
    } else if (kind === 'branch' || kind === 'branch_manager') {
      if (isStandalonePath) navigate('/');
      const bId = workspace.branchId || workspace.branch?.id || targetUser.branchId;
      const foundBranch = (state?.branches || []).find(b => b && (String(b.id) === String(bId) || String(b.code) === String(bId) || String(b.branchCode) === String(bId)));
      const targetBranch = foundBranch ? { ...foundBranch, ...(workspace.branch || {}), id: foundBranch.id } : (workspace.branch || { id: bId });
      handleUnifiedLogin({ role: 'branch', branch: targetBranch, user: targetUser, redirectTab: 'branch' });
    } else if (kind === 'top_management') {
      if (isStandalonePath) navigate('/');
      const target = resolveFirstAllowedRoute(workspace.allowedModules);
      handleUnifiedLogin({
        role: 'admin',
        user: { ...targetUser, allowedModules: workspace.allowedModules, isMultiRole: true },
        redirectTab: target.tab
      });
      if (target.subTab && setActiveSubTab) {
        setActiveSubTab(target.subTab);
      }
    } else if (kind === 'outstock') {
      const outRole = workspace.role || workspace.outstockRole || 'outstock_pharmacy';
      const isProcMgr = outRole === 'procurement_manager' || outRole === 'outstock_procurement_manager';
      const bId = isProcMgr ? 'all' : (workspace.branch?.id || workspace.branchId || targetUser.branchId);
      try {
        getValidAuthToken().then((t) => { if (t) localStorage.setItem('outstock_token', t); }).catch(() => { });
      } catch { }
      handleUnifiedLogin({
        role: outRole.startsWith('outstock_') ? outRole : ('outstock_' + outRole),
        user: {
          ...targetUser,
          role: outRole,
          allBranchesAccess: isProcMgr
        },
        branch: isProcMgr ? { id: 'all', name: 'كافة الفروع' } : { id: bId },
        redirectTab: 'outstock'
      });
    } else if (kind === 'accounts') {
      handleUnifiedLogin({ role: 'admin', user: targetUser, redirectTab: 'accounts' });
    } else if (kind === 'stock') {
      window.location.href = '/stock';
    }
  }, [switcherUser, currentEmpUser, state?.branches, handleUnifiedLogin, location.pathname, navigate, setActiveSubTab]);

  // ── فحص حالة صيانة شاشات المنظومة وبيئة Sandbox ──
  const [maintenanceStatus, setMaintenanceStatus] = useState(() => {
    try {
      const saved = localStorage.getItem('app_maintenance_status');
      return saved ? JSON.parse(saved) : { disabled_screens: [], screen_messages: {}, is_global_outage: false };
    } catch {
      return { disabled_screens: [], screen_messages: {}, is_global_outage: false };
    }
  });

  const [sandboxBypassedScreens, setSandboxBypassedScreens] = useState(() => {
    try {
      const isGlobal = sessionStorage.getItem('sandbox_bypass_global') === 'true';
      return { global: isGlobal };
    } catch {
      return {};
    }
  });

  // مزامنة حالة الصيانة الدورية والتعميمات السحابية مع السيرفر
  const [devSessionTick, setDevSessionTick] = useState(0);
  const [activeAnnouncement, setActiveAnnouncement] = useState(null);

  useEffect(() => {
    const fetchMaintenance = async () => {
      try {
        const res = await fetch(`${API_BASE_URL}/system/maintenance-status`, { cache: 'no-store' });
        const data = await res.json();
        if (data && data.success) {
          setMaintenanceStatus(data);
          try { localStorage.setItem('app_maintenance_status', JSON.stringify(data)); } catch { }
        }
      } catch { }
    };

    const fetchCompanyAnnouncements = async () => {
      try {
        if (window.location.pathname.startsWith('/developer') || window.location.pathname.startsWith('/register')) return;
        const compId = state?.orgSettings?.companyId || localStorage.getItem('app_tenant_company_id') || 'all';
        const res = await fetch(`${API_BASE_URL}/company/announcements?company_id=${encodeURIComponent(compId)}`, { cache: 'no-store' });
        const data = await res.json();
        if (data?.success && Array.isArray(data.announcements) && data.announcements.length > 0) {
          const latest = data.announcements[0];
          const dismissedId = sessionStorage.getItem('dismissed_announcement_id');
          if (latest && String(latest.id) !== String(dismissedId)) {
            setActiveAnnouncement(latest);
          }
        }
      } catch { }
    };

    fetchMaintenance();
    fetchCompanyAnnouncements();
    const interval = setInterval(fetchMaintenance, 20000);

    const onDevExpired = () => setDevSessionTick((t) => t + 1);
    const onAnnouncement = (e) => {
      const payload = e?.detail;
      if (!payload) return;
      const myCompId = state?.orgSettings?.companyId || localStorage.getItem('app_tenant_company_id') || '';
      if (!payload.target_company_id || payload.target_company_id === 'all' || String(payload.target_company_id) === String(myCompId)) {
        setActiveAnnouncement(payload);
        showToast?.(`📢 تعميم من مطور المنظومة: ${payload.title || ''}`);
      }
    };
    const onGlobalOutage = (e) => {
      const isOutage = Boolean(e?.detail?.is_global_outage);
      setMaintenanceStatus((prev) => ({ ...(prev || {}), is_global_outage: isOutage }));
    };
    const onMaintenanceUpdated = (e) => {
      if (e?.detail) setMaintenanceStatus((prev) => ({ ...(prev || {}), ...e.detail }));
    };
    const onTenantStatus = (e) => {
      const payload = e?.detail;
      if (!payload) return;
      const myCompId = state?.orgSettings?.companyId || localStorage.getItem('app_tenant_company_id') || '';
      const myKey = getActiveStorageKey();
      const matchesTenant =
        (payload.companyId && String(payload.companyId) === String(myCompId)) ||
        (payload.storageKey && String(payload.storageKey) === String(myKey));
      if (!matchesTenant) return;
      if (payload.status === 'suspended' || payload.status === 'expired' || payload.status === 'deleted') {
        const suspObj = {
          isSuspended: true,
          reason: payload.reason || payload.suspension_reason || 'تم تعليق حساب المنظومة من قبل الإدارة',
          customAdminMsg: payload.customAdminMsg || payload.custom_admin_msg || '',
          customStaffMsg: payload.customStaffMsg || payload.custom_staff_msg || ''
        };
        setTenantSuspension(suspObj);
        try { localStorage.setItem('app_tenant_suspension', JSON.stringify(suspObj)); } catch { }
      } else if (payload.status === 'active') {
        setTenantSuspension(null);
        try { localStorage.removeItem('app_tenant_suspension'); } catch { }
      }
    };

    window.addEventListener('hr:developer-session-expired', onDevExpired);
    window.addEventListener('hr:system-announcement', onAnnouncement);
    window.addEventListener('hr:global-outage', onGlobalOutage);
    window.addEventListener('hr:maintenance-updated', onMaintenanceUpdated);
    window.addEventListener('hr:tenant-status', onTenantStatus);

    return () => {
      clearInterval(interval);
      window.removeEventListener('hr:developer-session-expired', onDevExpired);
      window.removeEventListener('hr:system-announcement', onAnnouncement);
      window.removeEventListener('hr:global-outage', onGlobalOutage);
      window.removeEventListener('hr:maintenance-updated', onMaintenanceUpdated);
      window.removeEventListener('hr:tenant-status', onTenantStatus);
    };
  }, [state?.orgSettings?.companyId]);

  const tabTitles = useMemo(() => ({
    dashboard: 'لوحة القيادة الرئيسية والورديات',
    employees: 'الموظفين والحضور',
    attendance: 'سجل الحضور والانصراف',
    'electronic-attendance': 'البصمة الحيوية وبصمة الوجه',
    roster: 'شفتات العمل والجدول',
    branches: 'إدارة الفروع والصيدليات',
    payroll: 'مسير الرواتب المعتمد',
    requests: 'مركز الطلبات والموافقات',
    bylaws: 'لائحة العمل والجزاءات التأديبية',
    accounts: 'شجرة الحسابات والمالية (ERP)',
    financials: 'المصروفات والإيرادات والتقارير المالية',
    income_expenses: 'المصروفات والإيرادات اليومية',
    archive: 'أرشيف الفواتير ومطابقة الموردين',
    pharmacy_archive: 'أرشيف الفواتير السحابي',
    careers: 'بوابة التوظيف والمقابلات',
    recruitment: 'بوابة التوظيف وفرز السير الذاتية',
    whatsapp_center: 'مركز مراسلات الواتساب التلقائي',
    outstock: 'نظام متابعة نواقص وطلبات أدوية العملاء والفروع (OutStock Handling)',
    'branch-whatsapp': '💬 مركز مراسلات وتوجيهات واتساب الفرع',
    'owner-permissions': '👑 صلاحيات الموظفين وهوية المنظومة السيادية',
    pos: '💊 نظام نقاط البيع وإدارة الصيدليات (PharmaOS POS)'
  }), []);

  const isScreenInMaintenance = useCallback((tabKey, subTabKey = '') => {
    if (authRole === 'developer') return false;
    if (sandboxBypassedScreens.global) return false;
    if (sandboxBypassedScreens[tabKey] || (subTabKey && sandboxBypassedScreens[subTabKey])) {
      return false;
    }

    const disabledList = maintenanceStatus?.disabled_screens || [];
    if (!Array.isArray(disabledList) || disabledList.length === 0) return false;

    const keyMap = {
      dashboard: ['dashboard'],
      employees: ['dashboard'],
      attendance: ['dashboard'],
      'electronic-attendance': ['biometrics', 'dashboard'],
      roster: ['dashboard'],
      branches: ['branches'],
      payroll: ['payroll'],
      requests: ['requests'],
      bylaws: ['bylaws'],
      accounts: ['accounts'],
      income_expenses: ['income_expenses'],
      financials: ['income_expenses'],
      archive: ['pharmacy_archive'],
      careers: ['recruitment'],
      recruitment: ['recruitment'],
      whatsapp_center: ['whatsapp_center'],
      pos: ['pos']
    };

    const targetModules = keyMap[tabKey] || [tabKey];
    return targetModules.some(modId => disabledList.includes(modId));
  }, [authRole, sandboxBypassedScreens, maintenanceStatus]);

  const handleSandboxBypass = (screenId) => {
    setSandboxBypassedScreens(prev => ({ ...prev, [screenId]: true, global: true }));
    try {
      sessionStorage.setItem(`sandbox_bypass_${screenId}`, 'true');
      sessionStorage.setItem('sandbox_bypass_global', 'true');
    } catch { }
    showToast?.('🧪 تم تفعيل وضع تجربة المطور (Sandbox) بنجاح');
  };

  // ── وضع محاكاة المطور كمالك شركة (Tenant Impersonation / Ghost Mode) ──
  const [isImpersonating, setIsImpersonating] = useState(() => {
    try {
      return localStorage.getItem('app_is_impersonating') === 'true';
    } catch {
      return false;
    }
  });

  const impersonatedCompany = useMemo(() => {
    try {
      const raw = localStorage.getItem('app_impersonated_company');
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }, [isImpersonating]);

  // ── منظومة الإصلاح الذاتي الذكي ومصيدة الأخطاء الفورية (Autonomous Self-Healing Sentry) ──
  useEffect(() => {
    const handleWindowError = (event) => {
      try {
        const error = event.error || event.message || String(event);
        selfHealingEngine.diagnoseAndHeal(error, {
          screenName: location.pathname + (location.search || ''),
          companyId: state?.orgSettings?.companyId || '',
          companyCode: state?.orgSettings?.companyCode || '',
          userRole: authRole || 'none',
          filename: event.filename,
          lineno: event.lineno,
          colno: event.colno
        }).catch(() => { });
      } catch { }
    };

    const handleUnhandledRejection = (event) => {
      try {
        const error = event.reason || 'Unhandled Promise Rejection';
        const msg = error?.message || String(error || '');
        if (/Failed to fetch|NetworkError|AbortError|انتهت مهلة الاتصال بالخادم|تعذر الاتصال بالخادم|Load failed|The user aborted|net::ERR_|Network request failed/i.test(msg)) {
          return;
        }
        selfHealingEngine.diagnoseAndHeal(error, {
          screenName: location.pathname + (location.search || ''),
          companyId: state?.orgSettings?.companyId || '',
          companyCode: state?.orgSettings?.companyCode || '',
          userRole: authRole || 'none',
          type: 'unhandledrejection'
        }).catch(() => { });
      } catch { }
    };

    window.addEventListener('error', handleWindowError);
    window.addEventListener('unhandledrejection', handleUnhandledRejection);
    return () => {
      window.removeEventListener('error', handleWindowError);
      window.removeEventListener('unhandledrejection', handleUnhandledRejection);
    };
  }, [state?.orgSettings, authRole, location.pathname]);

  const {
    showToast,
    adminFilterMode,
    setAdminFilterMode,
    monthPicker,
    setMonthPicker,
    adminCustomFrom,
    setAdminCustomFrom,
    adminCustomTo,
    setAdminCustomTo,
    currentFilterFn,
    executeWithOwnerGuard,
    openEmpCard,
    openEditShift,
    setInspectedEmp,
    openEmpFileModal,
    openEmpPhonesModal,
    setEditingEmpFile,
    setIsEmpFileModalOpen
  } = useUI();

  const {
    pendingRequestsCount,
    bylawsCount,
    resignationCount,
    notifications,
    systemNotifications,
    requestNotifications,
    unreadSystemCount,
    unreadRequestCount,
    handleMarkNotificationRead,
    handleMarkAllNotificationsRead,
    handleDeleteNotification,
    handleClearReadNotifications
  } = useNotifications();

  const {
    getActiveElapsedStr,
    getActiveBreakStr,
    startShift,
    pauseShift,
    resumeShift,
    stopShift,
    deleteShift,
    handleDeleteEmp,
    handleKioskDeviceRequest
  } = useAttendanceEngine();

  const {
    handleApproveRequest,
    handleRejectRequest,
    handleSendEarlyExitEmail,
    handleWaiveEarlyExit,
    handleSaveApprovalRules
  } = useRequestsManager();

  const {
    exportEmpExcel,
    exportAllPayrollExcel,
    handleExcelImport,
    exportEmployeesDirectoryExcel
  } = useExcelOperations();

  // Run Daily Digest & Alert Background Automated Cron
  useDailyDigestCron();

  // تفعيل إيقاف وقفل النظام مؤقتاً عبر زر Scroll Lock أو حدث app:lock-system (حفظ دائم)
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.key === 'ScrollLock' || e.code === 'ScrollLock' || e.keyCode === 145) {
        e.preventDefault();
        if (authRole && authRole !== 'none') {
          setIsSystemLocked(true);
          try {
            localStorage.setItem('app_system_locked', 'true');
            sessionStorage.setItem('app_system_locked', 'true');
          } catch { }
        }
      }
    };

    const handleLockEvent = () => {
      if (authRole && authRole !== 'none') {
        setIsSystemLocked(true);
        try {
          localStorage.setItem('app_system_locked', 'true');
          sessionStorage.setItem('app_system_locked', 'true');
        } catch { }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('app:lock-system', handleLockEvent);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('app:lock-system', handleLockEvent);
    };
  }, [authRole]);

  // Auto-heal stale activeNavTab if it was previously saved to 'kiosk' on initial boot
  useEffect(() => {
    if (activeNavTab === 'kiosk') {
      setActiveNavTab('dashboard');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Guarantee null-safe arrays for all child components and modules + Central SSOT Engines
  const sanitizedEmployees = useMemo(() => (state?.employees || []).filter((e) => e && typeof e === 'object' && (e.id || e.code)), [state?.employees]);
  const sanitizedBranches = useMemo(() => (state?.branches || []).filter((b) => b && typeof b === 'object' && b.id), [state?.branches]);
  const sanitizedShifts = useMemo(() => (state?.shifts || []).filter((s) => s && typeof s === 'object' && (s.id || s.date || s.timestamp)), [state?.shifts]);
  const sanitizedRequests = useMemo(() => (state?.requests || []).filter((r) => r && typeof r === 'object' && r.id), [state?.requests]);
  const sanitizedLeaveRequests = useMemo(() => (state?.leaveRequests || []).filter((r) => r && typeof r === 'object' && r.id), [state?.leaveRequests]);
  const sanitizedLateIncidents = useMemo(() => (state?.lateIncidents || []).filter((i) => i && typeof i === 'object' && i.id), [state?.lateIncidents]);
  const sanitizedAdjustments = useMemo(() => (state?.adjustments || []).filter((a) => a && typeof a === 'object' && a.id), [state?.adjustments]);
  const sanitizedLoans = useMemo(() => (state?.loans || []).filter((l) => l && typeof l === 'object' && l.id), [state?.loans]);
  const sanitizedEvaluations = useMemo(() => (state?.evaluations || []).filter((e) => e && typeof e === 'object' && e.id), [state?.evaluations]);
  const sanitizedRosters = useMemo(() => (state?.rosters || []).filter((r) => r && typeof r === 'object' && r.id), [state?.rosters]);

  const stateRef = useRef(state);
  stateRef.current = state;

  const getAuthRatesCallback = useCallback((emp, bId) => getAuthoritativeEmployeeRates(emp, bId, stateRef.current), []);
  const getAuthScheduledShiftCallback = useCallback((empId, dateStr, bId) => getAuthoritativeScheduledShift(empId, dateStr, stateRef.current, bId), []);
  const getAuthShiftMetricsCallback = useCallback((shift, bId) => getAuthoritativeShiftMetrics(shift, stateRef.current, bId), []);
  const calcAuthCycleSummaryCallback = useCallback((args) => calculateAuthoritativeCycleSummary({ ...args, state: stateRef.current }), []);
  const genAuthAuditDossierCallback = useCallback((empId, monthStr) => generateAuthoritativeAuditDossier(empId, monthStr, stateRef.current), []);
  const runPayrollHealthAuditCallback = useCallback((targetMonth) => runPayrollHealthAudit(stateRef.current, targetMonth), []);

  const sanitizedState = useMemo(() => {
    if (!state) return state;
    return {
      ...state,
      computeEmpSummary,
      getAuthoritativeEmployeeRates: getAuthRatesCallback,
      getAuthoritativeScheduledShift: getAuthScheduledShiftCallback,
      getAuthoritativeShiftMetrics: getAuthShiftMetricsCallback,
      calculateAuthoritativeCycleSummary: calcAuthCycleSummaryCallback,
      generateAuthoritativeAuditDossier: genAuthAuditDossierCallback,
      runPayrollHealthAudit: runPayrollHealthAuditCallback,
      formatPayrollHealthAlertsForWhatsApp,
      employees: sanitizedEmployees,
      branches: sanitizedBranches,
      shifts: sanitizedShifts,
      requests: sanitizedRequests,
      leaveRequests: sanitizedLeaveRequests,
      lateIncidents: sanitizedLateIncidents,
      adjustments: sanitizedAdjustments,
      loans: sanitizedLoans,
      evaluations: sanitizedEvaluations,
      rosters: sanitizedRosters
    };
  }, [
    state,
    computeEmpSummary,
    getAuthRatesCallback,
    getAuthScheduledShiftCallback,
    getAuthShiftMetricsCallback,
    calcAuthCycleSummaryCallback,
    genAuthAuditDossierCallback,
    runPayrollHealthAuditCallback,
    sanitizedEmployees,
    sanitizedBranches,
    sanitizedShifts,
    sanitizedRequests,
    sanitizedLeaveRequests,
    sanitizedLateIncidents,
    sanitizedAdjustments,
    sanitizedLoans,
    sanitizedEvaluations,
    sanitizedRosters
  ]);

  const userProfile = useMemo(() => {
    if (authRole === 'owner') {
      return {
        name: ownerDisplayName || 'المالك (Owner)',
        jobTitle: 'مالك المنظومة والمشرف العام',
        code: 'OWNER',
        isOwner: true,
        unifiedAccess: { isEnabled: true }
      };
    }
    if (authRole === 'branch') {
      const mgr = (state.employees || []).find((e) => e && e.id === currentBranch?.managerId);
      return {
        name: mgr?.name || (currentBranch?.name ? `مدير فرع ${currentBranch.name}` : 'مدير الفرع'),
        jobTitle: mgr?.jobTitle || 'مدير فرع',
        code: mgr?.code || 'MGR',
        photoUrl: mgr?.photoUrl || '',
        unifiedAccess: resolveEmployeeUnifiedAccess(currentEmpUser || mgr, state?.orgSettings)
      };
    }
    return {
      name: currentEmpUser?.name || 'الإدارة العليا',
      jobTitle: currentEmpUser?.jobTitle || 'Super Admin',
      code: currentEmpUser?.code || 'ADMIN',
      unifiedAccess: resolveEmployeeUnifiedAccess(currentEmpUser, state?.orgSettings),
      allowedModules: currentEmpUser?.allowedModules || currentEmpUser?.unifiedAccess?.permissions?.topManagement?.allowedModules || null
    };
  }, [authRole, ownerDisplayName, currentBranch, currentEmpUser, state.employees, state?.orgSettings]);

  // Navigation mode via URL
  const viewMode = location.pathname.startsWith('/developer')
    ? 'developer'
    : location.pathname.startsWith('/register') || location.pathname.startsWith('/subscribe')
      ? 'register'
      : location.pathname.startsWith('/careers')
        ? 'careers'
        : location.pathname.startsWith('/interview')
          ? 'interview'
          : location.pathname.startsWith('/archive')
            ? 'archive'
            : location.pathname.startsWith('/accounts')
              ? 'accounts'
              : location.pathname.startsWith('/kiosk')
                ? 'kiosk'
                : location.pathname.startsWith('/outstock')
                  ? 'outstock'
                  : location.pathname.startsWith('/stock') || authRole === 'stock'
                    ? 'stock'
                    : location.pathname.startsWith('/pos') || authRole === 'pos'
                      ? 'pos'
                      : location.pathname === '/employee'
                        ? 'employee'
                        : 'admin';

  const kioskBranchId = (() => {
    if (location.pathname.startsWith('/kiosk/')) {
      const seg = location.pathname.split('/')[2];
      if (seg) return decodeURIComponent(seg.split('?')[0].split('#')[0].trim());
    }
    try {
      const q = new URLSearchParams(location.search);
      const bParam = q.get('branchId') || q.get('branch');
      if (bParam) return decodeURIComponent(bParam.trim());
    } catch { }
    return null;
  })();

  const [outstockUnlockedEpoch, setOutstockUnlockedEpoch] = useState(0);

  // تجهيز بيانات وصلاحيات المستخدم لمنظومة النواقص والمشتريات بدقة تامة
  const getOutstockCurrentUser = useCallback((empUser, isOwnerSim = false) => {
    if (authRole === 'owner') {
      return {
        ...(empUser || {}),
        role: 'owner',
        allBranchesAccess: true,
        isOwnerSimulating: false,
        permissions: {
          can_edit_items: true,
          can_view_orders: true,
          can_change_status: true,
          can_access_suppliers: true,
          can_access_supplier_accounts: true,
          can_access_order_receiving: true,
          can_access_supplier_invoices: true,
          can_access_branch_withdrawals: true,
          can_access_discounts_comparison: true,
          can_access_pharmafly: true,
          can_manage_team: true,
          can_access_order_returns: true,
          can_delivery_tracking: true,
          can_unavailable_items: true,
          can_access_procurement_whatsapp: true,
          can_access_medications_catalog: true,
          can_access_complaints: true,
          can_access_cosmetics_customers: true
        }
      };
    }
    if (!empUser && !isOwnerSim) return null;

    const uAccess = resolveEmployeeUnifiedAccess(empUser, state?.orgSettings);
    const outHandling = uAccess?.permissions?.outstockHandling || {};
    const outPerms = outHandling.permissions || outHandling.customPermissions || {};
    const outRole = outHandling.role || empUser?.role;
    const isProcMgr = authRole === 'outstock_procurement_manager' || authRole === 'procurement_manager' || empUser?.role === 'procurement_manager' || outRole === 'procurement_manager';
    const isCosmetics = authRole === 'outstock_cosmetics_officer' || empUser?.role === 'cosmetics_officer' || outRole === 'cosmetics_officer';
    const isProcTeam = authRole === 'outstock_procurement_officer' || empUser?.role === 'procurement_officer' || outRole === 'procurement_team';

    const assignedBranchIds = outHandling.assignedBranchIds || (outHandling.assignedBranchId && outHandling.assignedBranchId !== 'ALL' ? [outHandling.assignedBranchId] : []);
    const allBranchesAccess = isProcMgr || outHandling.assignedBranchId === 'ALL' || (Array.isArray(assignedBranchIds) && assignedBranchIds.includes('ALL'));

    const effectiveRole = isProcMgr ? 'procurement_manager' : (isCosmetics ? 'cosmetics_officer' : (isProcTeam ? 'procurement_officer' : (empUser?.role || 'outstock_pharmacy')));

    return {
      ...empUser,
      unifiedAccess: uAccess,
      role: effectiveRole,
      category_scope: isCosmetics ? 'cosmetics' : (outPerms.category_scope || empUser?.category_scope || 'all'),
      allBranchesAccess,
      allowedBranches: assignedBranchIds,
      assignedBranches: assignedBranchIds,
      isOwnerSimulating: isOwnerSim,
      permissions: {
        ...(empUser?.permissions || {}),
        ...outPerms
      },
      ...outPerms
    };
  }, [authRole, state?.orgSettings]);

  // Domain Handlers
  const handleSaveBranch = async (branchData) => {
    const currentBranches = state.branches || [];
    const exists = currentBranches.some((b) => b && b.id === branchData.id);

    if (branchData.username && String(branchData.username).trim()) {
      const cleanUsername = String(branchData.username).trim().toLowerCase();
      const duplicateBranch = currentBranches.find(
        (b) => b && b.id !== branchData.id && (b.username && String(b.username).trim().toLowerCase() === cleanUsername)
      );
      if (duplicateBranch) {
        showToast(`⚠️ خطأ: اسم المستخدم (${branchData.username}) مستخدم بالفعل لفرع "${duplicateBranch.name}"!`);
        return;
      }
      const duplicateEmp = (state.employees || []).find(
        (e) => e && ((e.code && String(e.code).trim().toLowerCase() === cleanUsername) ||
          (e.username && String(e.username).trim().toLowerCase() === cleanUsername))
      );
      if (duplicateEmp) {
        showToast(`⚠️ خطأ: اسم المستخدم (${branchData.username}) مستخدم بالفعل ككود للموظف "${duplicateEmp.name}" (كود: ${duplicateEmp.code})!`);
        return;
      }

      // التحقق من عدم استخدام هذا الاسم في نظام النواقص والمشتريات (OutStock)
      try {
        const outRes = await outstockGetBranches();
        if (outRes?.success && Array.isArray(outRes.branches)) {
          const outDuplicate = outRes.branches.find(
            (ob) => ob && ob.username && String(ob.username).trim().toLowerCase() === cleanUsername
          );
          if (outDuplicate) {
            showToast(`⛔ لا يمكن استخدام اسم المستخدم (${branchData.username}) لأنه مستخدم بالفعل في نظام النواقص (OutStock) لفرع "${outDuplicate.name}". يرجى اختيار اسم مستخدم مخصص للـ HR.`);
            return;
          }
        }
      } catch (e) { }
    }

    const performSaveBranch = async () => {
      let updatedBranches;
      const latestBranches = state?.branches || currentBranches;
      const alreadyExists = latestBranches.some((b) => b && b.id === branchData.id);
      if (alreadyExists) {
        updatedBranches = latestBranches.map((b) => (b && b.id === branchData.id ? { ...b, ...branchData } : b));
      } else {
        updatedBranches = [...latestBranches, branchData];
      }
      const updatedState = { ...state, branches: updatedBranches };
      setState(updatedState);
      await saveState(updatedState);
      showToast('✅ تم حفظ بيانات الفرع بنجاح');
    };

    executeWithOwnerGuard({
      lockKey: 'lockManageBranches',
      actionTitle: exists ? `تعديل بيانات فرع (${branchData.name})` : `إضافة فرع جديد (${branchData.name})`,
      actionDetails: `اسم الفرع: ${branchData.name} · الكود: ${branchData.branchCode || branchData.code || '—'}`,
      onExecute: performSaveBranch
    });
  };

  const handleDeleteBranch = async (branchId) => {
    const branch = (state.branches || []).find((b) => b.id === branchId);
    const performDeleteBranch = async () => {
      const updatedBranches = (state.branches || []).filter((b) => b.id !== branchId);
      const updatedDeletedIds = Array.from(new Set([...(state._deletedIds || []), String(branchId), `branch_${branchId}`])).slice(-2000);
      // تسكين أي موظف كان تابعاً للفرع المحذوف على المركز الرئيسي تلقائياً
      const updatedEmployees = (state.employees || []).map((emp) => {
        if (!emp) return emp;
        const bId = emp.branchId ? String(emp.branchId) : '';
        if (bId === String(branchId)) {
          return { ...emp, branchId: '' };
        }
        return emp;
      });
      const updatedState = { ...state, branches: updatedBranches, employees: updatedEmployees, _deletedIds: updatedDeletedIds };
      setState(updatedState);
      await saveState(updatedState);
      showToast('🗑️ تم حذف الفرع ونقل موظفيه للمركز الرئيسي بنجاح');
    };

    executeWithOwnerGuard({
      lockKey: 'lockManageBranches',
      actionTitle: `حذف فرع (${branch?.name || branchId})`,
      actionDetails: 'حذف الفرع نهائياً من قاعدة البيانات',
      onExecute: performDeleteBranch
    });
  };

  const handleSaveEvaluation = async (evalData) => {
    const performSaveEval = async () => {
      const updatedState = {
        ...state,
        evaluations: [...(state.evaluations || []), evalData]
      };
      setState(updatedState);
      await saveState(updatedState);
      showToast('⭐ تم حفظ التقييم الدوري بنجاح');
    };

    if (executeWithOwnerGuard) {
      executeWithOwnerGuard({
        lockKey: 'lockEditEvaluations',
        actionTitle: 'إضافة / تعديل تقييم أداء لموظف',
        actionDetails: `الموظف: ${evalData?.employeeName || evalData?.employeeId || ''}`,
        onExecute: performSaveEval
      });
    } else {
      await performSaveEval();
    }
  };

  const handleSaveEmployeeNote = async (noteData) => {
    const updatedState = {
      ...state,
      employeeNotes: [...(state.employeeNotes || []), noteData]
    };
    setState(updatedState);
    await saveState(updatedState);
    showToast('📝 تم حفظ الملاحظة بنجاح');
  };

  const handleReplyToNote = async (noteId, replyData) => {
    const updatedNotes = (state.employeeNotes || []).map((n) => {
      if (n.id === noteId) {
        return { ...n, replies: [...(n.replies || []), replyData] };
      }
      return n;
    });
    const updatedState = { ...state, employeeNotes: updatedNotes };
    setState(updatedState);
    await saveState(updatedState);
    showToast('💬 تم إرسال الرد بنجاح');
  };

  const handleApproveLoan = async (loanId) => {
    handleApproveRequest(loanId, 'admin');
  };

  const handleRejectLoan = async (loanId) => {
    handleRejectRequest(loanId, 'admin');
  };

  const sendWhatsAppMsg = (empId, text) => {
    const emp = getEmp(empId);
    if (!emp) return;
    // استخدام رقم الواتساب المخصص أو أول رقم صالح في بيانات الموظف
    const rawPhone = getEmpWhatsAppPhone(emp);
    if (!rawPhone || rawPhone.length < 10) {
      showToast('❌ لا يوجد رقم هاتف صالح مسجل لهذا الموظف');
      return;
    }
    let cleanPhone = rawPhone;
    if (cleanPhone.startsWith('01')) cleanPhone = '2' + cleanPhone;

    const url = `https://api.whatsapp.com/send?phone=${cleanPhone}&text=${encodeURIComponent(text)}`;
    window.open(url, '_blank');
    showToast(`جاري فتح WhatsApp لمراسلة ${emp.name}...`);
  };

  const generatePayslipMsg = (empId, targetMonth = monthPicker) => {
    const emp = getEmp(empId);
    if (!emp) return '';
    const summary = computeEmpSummary(empId, (d) => d.startsWith(targetMonth), targetMonth);
    const monthLabel = arabicMonthLabel(targetMonth);
    const orgName = state.orgSettings?.orgName || 'المؤسسة';

    return `السلام عليكم ورحمة الله وبركاته،\n\nعزيزي الموظف: ${emp.name} (كود: ${emp.code})\nإليك تفاصيل مرتب شهر ${monthLabel}:\n\n• ساعات العمل المسجلة: ${fmt(summary.hours)} ساعة\n• المستحقات الأساسية: ${fmt(summary.baseEarnings)} ج.م\n• إجمالي المكافآت (+): ${fmt(summary.totalBonus)} ج.م\n• إجمالي الخصومات (-): ${fmt(summary.totalDeduction)} ج.م\n-----------------------------------------\n★ صافي المرتب المستحق: ${fmt(summary.netSalary)} ج.م\n\nمع تحيات إدارة ${orgName}.`;
  };

  const handleLogin = async (username, password, companyCode = '') => {
    // ── دوال مساعدة لتنقية المدخلات وتوحيد الأرقام والمحارف الخفية ──
    const cleanStr = (str) => {
      if (!str) return '';
      return String(str)
        .replace(/[\u200B-\u200D\uFEFF\u200E\u200F\u00A0]/g, '')
        .trim();
    };

    const toStdDigits = (str) => {
      if (!str) return '';
      return cleanStr(str)
        .replace(/[٠-٩]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 1632 + 48))
        .replace(/[۰-۹]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 1776 + 48));
    };

    const normCode = (c) => {
      return toStdDigits(c).toLowerCase().replace(/^(emp|e)[\-_]?/, '').trim();
    };

    const normPhone = (p) => {
      if (!p) return '';
      const digits = toStdDigits(p).replace(/\D/g, '');
      return digits.replace(/^20/, '').replace(/^0+/, '');
    };

    const isPasswordMatch = (savedPass, inputPass) => {
      const s = cleanStr(savedPass);
      const i = cleanStr(inputPass);
      if (s === i) return true;
      if (toStdDigits(s) === toStdDigits(i)) return true;
      return false;
    };

    const rawUser = cleanStr(username);
    const rawPass = cleanStr(password);
    const cleanUser = rawUser.toLowerCase();
    const stdUser = toStdDigits(cleanUser);
    const cleanPass = rawPass;
    const cleanCompanyCode = cleanStr(companyCode);

    if (!cleanUser || !cleanPass) {
      return { success: false, error: 'يرجى إدخال اسم المستخدم وكلمة المرور' };
    }

    // 0. فحص هوية المطور السيادي (المستثنى الوحيد من إجبارية كود المؤسسة)
    const isDev = cleanUser === 'developer';

    // فحص سياسات المصادقة المركزية (Company Code Mode & Subdomains)
    let cachedAuthSettings = null;
    try {
      const raw = localStorage.getItem('cached_auth_settings');
      if (raw) cachedAuthSettings = JSON.parse(raw);
    } catch (_) { }

    const companyCodeMode = cachedAuthSettings?.company_code_mode || 'smart';
    const isMandatoryMode = companyCodeMode === 'required' || companyCodeMode === 'mandatory';
    const detectedSub = typeof window !== 'undefined' && typeof extractValidSubdomain === 'function' ? extractValidSubdomain(window.location?.hostname) : '';
    const isSubdomainActive = Boolean(detectedSub && cachedAuthSettings?.enable_subdomain_routing !== false);

    // ⛔ التحقق الإجباري من كود المؤسسة/الصيدلية لجميع المستخدمين عدا مطور النظام
    if (!isDev && isMandatoryMode && !isSubdomainActive && !cleanCompanyCode) {
      return {
        success: false,
        require_company_code: true,
        error: 'كود المؤسسة / الصيدلية إجباري لتسجيل الدخول. يرجى كتابة كود المؤسسة للمتابعة.'
      };
    }

    // ⛔ منع صريح لأي محاولة دخول باستخدام يوزر owner القديم أو admin-stock الملغى
    if (cleanUser === 'owner') {
      return {
        success: false,
        error: 'تم إلغاء حساب owner القديم نهائياً. يرجى تسجيل الدخول بحساب المالك المعتمد (saif).'
      };
    }
    if (cleanUser === 'admin-stock') {
      return {
        success: false,
        error: 'تم إلغاء حساب admin-stock نهائياً. يتم الدخول كمدير مشتريات فقط من خلال حساب الموظف المعتمد.'
      };
    }

    // الدخول المباشر لنظام إدارة النواقص والمشتريات (OutStock Handling)
    if (cleanUser === 'out' || cleanUser.startsWith('outstock')) {
      try {
        const outRes = await outstockLogin(cleanUser, cleanPass);
        if (outRes?.success && outRes?.user) {
          const oUser = outRes.user;
          const targetRole = 'outstock_' + (oUser.role || 'owner');
          if (outRes.token) {
            try {
              localStorage.setItem('outstock_token', outRes.token);
              localStorage.setItem('app_auth_token', outRes.token);
            } catch { }
          }
          const isBranchRole = oUser.role === 'branch' || targetRole === 'outstock_branch' || Boolean(oUser.branch_id || oUser.branchData?.id);
          handleUnifiedLogin({
            role: targetRole,
            user: oUser,
            branch: isBranchRole ? (oUser.branchData || {
              id: oUser.branch_id || oUser.branchData?.id || oUser.id,
              name: oUser.branch_name || oUser.branchData?.name || oUser.full_name || oUser.name
            }) : null,
            redirectTab: 'outstock'
          });
          return { success: true, role: targetRole };
        } else if (outRes?.error && !outRes?.networkError) {
          return { success: false, error: outRes.error };
        }
      } catch (err) {
        console.warn('[Outstock Login Direct Error]:', err);
      }
    }

    const checkMatch = (currentState) => {
      const org = currentState?.orgSettings || {};
      let savedOwnerPass = '';
      try {
        savedOwnerPass = localStorage.getItem('pharmacy_owner_password') || '';
      } catch { }

      const adminUser = cleanStr(org.adminUsername || org.adminUser || 'admin').toLowerCase();
      const adminPass = cleanStr(org.adminPassword || org.adminPass || '123');

      // 0. Check Stock Manager 2806
      if ((cleanUser === '2806' || stdUser === '2806') && isPasswordMatch('2806', cleanPass)) {
        return {
          role: 'stock',
          matched: true,
          user: {
            id: 'stock_manager_2806',
            username: '2806',
            role: 'stock',
            name: 'أمين المخازن المعتمد (2806)',
            fullName: 'أمين المخازن المعتمد (2806)',
            displayName: 'أمين المخازن المعتمد (2806)'
          }
        };
      }

      // 1. Check Sovereign Primary Owner 'saif' or any multi-owner in systemOwners
      const isSaif = cleanUser === 'saif' || stdUser === 'saif';
      const saifPass = org.ownerPassword || savedOwnerPass || '181013';
      if (isSaif && (isPasswordMatch('181013', cleanPass) || isPasswordMatch(saifPass, cleanPass))) {
        return {
          role: 'owner',
          matched: true,
          org,
          ownerUser: { username: 'saif', name: 'المالك سيف', fullName: 'المالك سيف', isOwner: true, isPrimaryOwner: true, password: cleanPass }
        };
      }

      // فحص المالك الأساسي المخصص في إعدادات المنظومة
      const primaryOwnerUser = cleanStr(org.ownerUsername || 'saif').toLowerCase();
      if ((cleanUser === primaryOwnerUser || stdUser === toStdDigits(primaryOwnerUser)) &&
        (isPasswordMatch('181013', cleanPass) || isPasswordMatch(saifPass, cleanPass))) {
        return {
          role: 'owner',
          matched: true,
          org,
          ownerUser: {
            username: org.ownerUsername || 'saif',
            name: org.ownerFullName || 'المالك سيف',
            fullName: org.ownerFullName || 'المالك سيف',
            isOwner: true,
            isPrimaryOwner: true,
            password: cleanPass
          }
        };
      }

      // فحص المالكين الإضافيين المسجلين في systemOwners
      const systemOwners = Array.isArray(org.systemOwners) ? org.systemOwners : [];
      const matchedMultiOwner = systemOwners.find((o) => {
        if (!o || o.isActive === false) return false;
        const u = cleanStr(o.username || '').toLowerCase();
        const p = cleanStr(o.password || '');
        const isUser = cleanUser === u || stdUser === toStdDigits(u);
        return isUser && isPasswordMatch(p, cleanPass);
      });
      if (matchedMultiOwner) {
        return {
          role: 'owner',
          matched: true,
          org,
          ownerUser: {
            id: matchedMultiOwner.id || `owner_${matchedMultiOwner.username}`,
            username: matchedMultiOwner.username,
            name: matchedMultiOwner.fullName || matchedMultiOwner.name || 'مالك المنظومة',
            fullName: matchedMultiOwner.fullName || matchedMultiOwner.name || 'مالك المنظومة',
            isOwner: true,
            isPrimaryOwner: Boolean(matchedMultiOwner.isPrimaryOwner),
            password: cleanPass
          }
        };
      }

      // 2. Check Admin (يوزر الأدمن)
      const isAdminUserMatch = cleanUser === adminUser || stdUser === toStdDigits(adminUser);
      const isAdminPassMatch = isPasswordMatch(adminPass, cleanPass) ||
        ((adminPass === '123' || adminPass === 'admin123') && (cleanPass === '123' || cleanPass === 'admin123' || stdUser === '123'));
      if (isAdminUserMatch && isAdminPassMatch) {
        return { role: 'admin', matched: true, org };
      }

      // 3. Check Branch Manager (مدير الفرع)
      const branches = currentState?.branches || [];
      const matchedBranch = branches.find((b) => {
        if (!b) return false;
        const bUser = cleanStr(b.username || '').toLowerCase();
        const bCode = cleanStr(b.code || b.branchCode || '').toLowerCase();
        const bId = cleanStr(b.id || '').toLowerCase();
        const bPass = cleanStr(b.password || '');
        const bPin = cleanStr(b.managerPin || '');
        const isBUserMatch = cleanUser === bUser || cleanUser === bCode || cleanUser === bId ||
          (stdUser && (stdUser === toStdDigits(bUser) || stdUser === toStdDigits(bCode) || stdUser === toStdDigits(bId)));
        const isPassOk = isPasswordMatch(bPass, cleanPass) || (bPin && isPasswordMatch(bPin, cleanPass)) || (!bPass && !bPin && (cleanPass === '1234' || cleanPass === '123'));
        return isBUserMatch && isPassOk;
      });
      if (matchedBranch) {
        return { role: 'branch', matched: true, branch: matchedBranch };
      }

      // 4. Check Employee (الموظف)
      const employees = currentState?.employees || [];
      const employeeUnifiedAccess = currentState?.orgSettings?.employeeUnifiedAccess || {};
      const userPhoneNorm = normPhone(cleanUser);
      const userCodeNorm = normCode(cleanUser);

      let matchedEmpAccess = null;

      const matchedEmp = employees.find((e) => {
        if (!e) return false;
        const eCode = cleanStr(e.code || '').toLowerCase();
        const eUser = cleanStr(e.username || '').toLowerCase();
        const ePhone = cleanStr(e.phone || '');
        const ePass = cleanStr(e.password || '123');

        // أ) فحص مطابقة حساب الدخول الموحد المخصص
        const uAccess = employeeUnifiedAccess[e.id] || employeeUnifiedAccess[e.code] || e.unifiedAccess;
        if (uAccess && uAccess.isEnabled && uAccess.credentials?.username && uAccess.credentials?.password) {
          const uUser = cleanStr(uAccess.credentials.username).toLowerCase();
          const uPass = cleanStr(uAccess.credentials.password);
          if ((uUser === cleanUser || toStdDigits(uUser) === stdUser) && isPasswordMatch(uPass, cleanPass)) {
            matchedEmpAccess = uAccess;
            return true;
          }
        }

        // ب) مطابقة الكود
        const isCodeMatch = eCode === cleanUser ||
          toStdDigits(eCode) === stdUser ||
          (userCodeNorm && normCode(eCode) === userCodeNorm);

        // ج) مطابقة اسم المستخدم
        const isUsernameMatch = eUser && (eUser === cleanUser || toStdDigits(eUser) === stdUser);

        // د) مطابقة رقم الهاتف
        const ePhoneNorm = normPhone(ePhone);
        const isPhoneMatch = (userPhoneNorm && ePhoneNorm && userPhoneNorm.length >= 7 && ePhoneNorm === userPhoneNorm) ||
          ePhone === cleanUser || toStdDigits(ePhone) === stdUser;

        const isUserMatch = isCodeMatch || isUsernameMatch || isPhoneMatch;
        if (isUserMatch && isPasswordMatch(ePass, cleanPass)) {
          matchedEmpAccess = uAccess || null;
          return true;
        }
        return false;
      });

      if (matchedEmp) {
        const empUser = {
          ...matchedEmp,
          unifiedAccess: matchedEmpAccess || matchedEmp.unifiedAccess || null
        };
        if (matchedEmp.accountSuspended || matchedEmp.biometricSuspended || matchedEmp.punchDisabled || matchedEmp.status === 'معلق') {
          return {
            matched: true,
            suspended: true,
            reason: matchedEmp.suspensionReason || 'إيقاف مؤقت لحين المراجعة',
            user: empUser
          };
        }
        if (matchedEmp.isTerminated || matchedEmp.status === 'تم الاستقالة' || matchedEmp.is_active === false) {
          return {
            matched: true,
            terminated: true,
            reason: matchedEmp.terminationReason || 'إنهاء تعاقد أو استقالة',
            user: empUser
          };
        }
        return { role: 'employee', matched: true, user: empUser };
      }

      // 5. Check POS Terminals (محطات نقاط البيع المستقلة للفروع)
      const posTerminals = Array.isArray(currentState?.orgSettings?.posTerminals)
        ? currentState.orgSettings.posTerminals
        : [];
      const matchedTerminal = posTerminals.find((term) => {
        if (!term || term.isActive === false) return false;
        const tUser = cleanStr(term.username || '').toLowerCase();
        const tPass = cleanStr(term.password || '');
        const isUserMatch = cleanUser === tUser || (stdUser && stdUser === toStdDigits(tUser));
        return isUserMatch && isPasswordMatch(tPass, cleanPass);
      });

      if (matchedTerminal) {
        const branches = currentState?.branches || [];
        const termBranch = branches.find(b => String(b.id) === String(matchedTerminal.branchId)) || {
          id: matchedTerminal.branchId,
          name: matchedTerminal.name || 'فرع الصيدلية'
        };
        return {
          role: 'pos',
          matched: true,
          terminal: matchedTerminal,
          branch: termBranch
        };
      }

      return { matched: false };
    };

    // مصادقة مطور النظام السيادي حصرياً عبر الخادم (Server-Side Scrypt + JWT) دون كلمات مرور محلية
    if (isDev) {
      const devRes = await developerLogin({ username: cleanUser, password: cleanPass });
      if (devRes?.success && devRes?.token) {
        try {
          localStorage.setItem('app_auth_role', 'developer');
          localStorage.setItem('app_is_developer', 'true');
        } catch { }
        setDevSessionTick((t) => t + 1);
        handleUnifiedLogin({ role: 'developer', redirectTab: 'overview' });
        return { success: true, role: 'developer' };
      }
      return { success: false, error: devRes?.error || 'بيانات اعتماد مطور النظام غير صحيحة' };
    }

    // لكافة المستخدمين الآخرين: نتوجه للـ API السحابي للتحقق من هوية المؤسسة والفرع وعزل البيانات
    let authResult = { matched: false };

    // إذا لم يتطابق محلياً (أو كان مستخدماً عادياً يتطلب التحقق من مساحة عمل شركته):
    // نقوم بالمصادقة المباشرة أولاً عبر API الخادم السحابي
    if (!authResult.matched) {
      try {
        const loginRes = await apiLogin({ username: cleanUser, password: cleanPass, role: 'auto', company_code: cleanCompanyCode });
        if (loginRes?.require_workspace_selection || loginRes?.require_company_code) {
          return loginRes;
        }
        if (loginRes?.is_suspended) {
          const suspObj = {
            isSuspended: true,
            reason: loginRes.suspension_reason || 'تم تعليق حساب المنظومة',
            customAdminMsg: loginRes.custom_admin_msg || loginRes.suspension_reason || '',
            customStaffMsg: loginRes.custom_staff_msg || loginRes.suspension_reason || ''
          };
          setTenantSuspension(suspObj);
          try { localStorage.setItem('app_tenant_suspension', JSON.stringify(suspObj)); } catch { }
          return {
            success: false,
            error: loginRes.error || 'تم إيقاف حساب هذه المنظومة من قبل المطور.'
          };
        }
        if (loginRes && loginRes.success && loginRes.user) {
          if (loginRes.token) {
            try {
              localStorage.setItem('app_auth_token', loginRes.token);
              localStorage.setItem('outstock_token', loginRes.token);
            } catch { }
          }
          if (loginRes?.company?.storage_key) {
            try {
              localStorage.setItem('app_tenant_storage_key', loginRes.company.storage_key);
              localStorage.setItem('app_tenant_company_id', loginRes.company.id);
            } catch { }
          }
          const sRole = loginRes.role || 'employee';
          const sUser = loginRes.user;

          if (sRole === 'employee') {
            if (sUser.accountSuspended || sUser.biometricSuspended || sUser.punchDisabled || sUser.status === 'معلق') {
              return {
                success: false,
                error: `⛔ تم إيقاف بصمة وحساب الموظف مؤقتاً (${sUser.suspensionReason || 'إيقاف مؤقت لحين المراجعة'}). يرجى مراجعة إدارة الموارد البشرية.`
              };
            }
            if (sUser.isTerminated || sUser.status === 'تم الاستقالة' || sUser.is_active === false) {
              return {
                success: false,
                error: `🚫 تم إنهاء خدمة هذا الموظف (${sUser.terminationReason || 'إنهاء تعاقد أو استقالة'}) ولا يمكن تسجيل الدخول.`
              };
            }
            authResult = { role: 'employee', matched: true, user: sUser };
            setState((prev) => {
              const emps = Array.isArray(prev?.employees) ? [...prev.employees] : [];
              const idx = emps.findIndex((e) => String(e.id) === String(sUser.id) || String(e.code) === String(sUser.code));
              if (idx >= 0) emps[idx] = { ...emps[idx], ...sUser };
              else emps.push(sUser);
              return { ...prev, employees: emps };
            });
          } else if (sRole === 'branch') {
            authResult = { role: 'branch', matched: true, branch: sUser };
            setState((prev) => {
              const branches = Array.isArray(prev?.branches) ? [...prev.branches] : [];
              const idx = branches.findIndex((b) => String(b.id) === String(sUser.id) || String(b.code || b.branchCode) === String(sUser.code || sUser.branchCode));
              if (idx >= 0) branches[idx] = { ...branches[idx], ...sUser };
              else branches.push(sUser);
              return { ...prev, branches };
            });
          } else if (sRole.startsWith('outstock_')) {
            const targetRole = sRole;
            if (loginRes.token) {
              try {
                localStorage.setItem('outstock_token', loginRes.token);
                localStorage.setItem('app_auth_token', loginRes.token);
              } catch { }
            }
            const isBranchRole = sRole === 'outstock_branch' || sUser.role === 'branch' || Boolean(sUser.branch_id || sUser.branchId);
            handleUnifiedLogin({
              role: targetRole,
              user: sUser,
              branch: isBranchRole ? {
                id: sUser.branch_id || sUser.branchId || sUser.id,
                name: sUser.name || sUser.fullName || sUser.full_name
              } : null,
              redirectTab: 'outstock'
            });
            return { success: true, role: targetRole };
          } else if (sRole === 'pos') {
            const terminal = sUser;
            const termBranch = sUser.branch || (state?.branches || []).find(b => String(b.id) === String(sUser.branchId)) || {
              id: sUser.branchId,
              name: sUser.name || 'الفرع'
            };
            handleUnifiedLogin({
              role: 'pos',
              branch: termBranch,
              user: terminal,
              redirectTab: 'pos'
            });
            try {
              if (window.location.pathname !== '/pos') {
                window.history.pushState({}, '', '/pos');
              }
            } catch { }
            return { success: true, role: 'pos' };
          } else if (sRole === 'stock') {
            authResult = {
              role: 'stock',
              matched: true,
              user: sUser || {
                id: 'stock_manager_2806',
                username: '2806',
                role: 'stock',
                name: 'أمين المخازن المعتمد (2806)',
                fullName: 'أمين المخازن المعتمد (2806)'
              }
            };
            handleUnifiedLogin({
              role: 'stock',
              user: authResult.user,
              redirectTab: 'stock'
            });
            try {
              localStorage.setItem('app_auth_role', 'stock');
              localStorage.setItem('outstock_user', JSON.stringify(authResult.user));
            } catch { }
            return { success: true, role: 'stock' };
          } else if (sRole === 'admin') {
            authResult = { role: 'admin', matched: true, org: state?.orgSettings || {} };
          } else if (sRole === 'owner') {
            authResult = {
              role: 'owner',
              matched: true,
              org: state?.orgSettings || {},
              ownerUser: sUser ? {
                ...sUser,
                username: sUser.username || cleanUser,
                name: sUser.fullName || sUser.name || 'مالك المنظومة',
                fullName: sUser.fullName || sUser.name || 'مالك المنظومة',
                isOwner: true,
                password: cleanPass
              } : { username: cleanUser, name: 'مالك المنظومة', fullName: 'مالك المنظومة', isOwner: true, password: cleanPass }
            };
          }

          if (loginRes.brandIdentity) {
            applyBrandIdentityToDOM(loginRes.brandIdentity);
          }

          // مزامنة حالة التطبيق بالكامل في الخلفية دون تعطيل أو تأخير الدخول
          fetchRemoteState({ timeout: 15000, isBackground: true })
            .then((freshCloud) => {
              if (freshCloud && typeof freshCloud === 'object' && !freshCloud.notModified) {
                const freshNormalized = normalizeState(freshCloud);
                setState((prev) => normalizeState(smartMergeStates(prev, freshNormalized)));
                saveStateLocally(freshNormalized).catch(() => { });
              }
            })
            .catch(() => { });
        } else if (loginRes && loginRes.networkError) {
          // تعذر الاتصال بالخادم، نحاول التحقق في وضع عدم الاتصال (Offline Mode) مع التأكد من مطابقة كود المؤسسة
          const localCompCode = (localStorage.getItem('app_company_code') || '').toUpperCase();
          const isCompMatch = isDev || !cleanCompanyCode || cleanCompanyCode.toUpperCase() === localCompCode || isSubdomainActive;
          if (isCompMatch) {
            try {
              const freshCloud = await fetchRemoteState({ timeout: 6000, useETag: false, isBackground: false });
              if (freshCloud && typeof freshCloud === 'object' && !freshCloud.notModified) {
                const freshNormalized = normalizeState(freshCloud);
                const cloudAuthResult = checkMatch(freshNormalized);
                if (cloudAuthResult.matched) {
                  authResult = cloudAuthResult;
                  setState((prev) => normalizeState(smartMergeStates(prev, freshNormalized)));
                  saveStateLocally(freshNormalized).catch(() => { });
                }
              }
            } catch (e) {
              console.warn('[Login Cloud Fetch Warning]:', e);
            }
            if (!authResult.matched) {
              const localAuthResult = checkMatch(state);
              if (localAuthResult.matched) {
                authResult = localAuthResult;
              }
            }
          }
          if (!authResult.matched) {
            return {
              success: false,
              error: 'تعذر الاتصال بالخادم، يرجى التأكد من اتصال الإنترنت على الهاتف والمحاولة مرة أخرى.'
            };
          }
        } else if (loginRes && loginRes.error) {
          // جرب outstockLogin كإجراء بديل قبل إظهار الخطأ (للدخول المباشر لنظام النواقص)
          try {
            const outRes = await outstockLogin(cleanUser, cleanPass);
            if (outRes?.success && outRes?.user) {
              const oUser = outRes.user;
              const targetRole = (oUser.role === 'branch' || oUser.role === 'outstock_branch') ? 'outstock_branch' : ('outstock_' + (oUser.role || 'owner'));
              if (outRes.token) {
                try {
                  localStorage.setItem('outstock_token', outRes.token);
                  localStorage.setItem('app_auth_token', outRes.token);
                  localStorage.setItem('outstock_user', JSON.stringify(oUser));
                } catch { }
              }
              handleUnifiedLogin({
                role: targetRole,
                user: oUser,
                branch: oUser.branchData || (oUser.branch_id ? { id: oUser.branch_id, name: oUser.branch_name || oUser.full_name } : null),
                redirectTab: 'outstock'
              });
              return { success: true, role: targetRole };
            } else {
              return {
                success: false,
                error: loginRes.error || 'اسم المستخدم أو كلمة المرور غير صحيحة'
              };
            }
          } catch (outErr) {
            return {
              success: false,
              error: loginRes.error || 'اسم المستخدم أو كلمة المرور غير صحيحة'
            };
          }
        }
      } catch (err) {
        console.warn('[apiLogin direct call error]:', err);
        // Fallback: try fetching remote state
        try {
          const freshCloud = await fetchRemoteState({ timeout: 8000, useETag: false, isBackground: false });
          if (freshCloud && typeof freshCloud === 'object' && !freshCloud.notModified) {
            const freshNormalized = normalizeState(freshCloud);
            const cloudAuthResult = checkMatch(freshNormalized);
            if (cloudAuthResult.matched) {
              authResult = cloudAuthResult;
              setState((prev) => normalizeState(smartMergeStates(prev, freshNormalized)));
              saveStateLocally(freshNormalized).catch(() => { });
            }
          }
        } catch (e) {
          console.warn('[Login Cloud Fetch Warning]:', e);
        }
      }
    }

    if (authResult.matched) {
      if (authResult.suspended) {
        return {
          success: false,
          error: `⛔ تم إيقاف بصمة وحساب الموظف مؤقتاً (${authResult.reason}). يرجى مراجعة إدارة الموارد البشرية.`
        };
      }
      if (authResult.terminated) {
        return {
          success: false,
          error: `🚫 تم إنهاء خدمة هذا الموظف (${authResult.reason}) ولا يمكن تسجيل الدخول.`
        };
      }

      const { role, org, branch, user } = authResult;

      // إصدار وحفظ توكن JWT رسمي من السيرفر للمصادقة وتفويض العمليات الحساسة
      try {
        const loginPromise = apiLogin({ username: cleanUser, password: cleanPass, role: role || 'auto' });
        loginPromise.then((bgRes) => {
          if (bgRes && bgRes.token) {
            try {
              localStorage.setItem('app_auth_token', bgRes.token);
              localStorage.setItem('outstock_token', bgRes.token);
            } catch { }
          }
        }).catch(() => { });
        const timeoutPromise = new Promise((resolve) => setTimeout(() => resolve(null), 3500));
        const res = await Promise.race([loginPromise, timeoutPromise]);
        if (res && res.token) {
          try {
            localStorage.setItem('app_auth_token', res.token);
            localStorage.setItem('outstock_token', res.token);
          } catch { }
        }
        if (res?.company) {
          try {
            localStorage.setItem('app_company_subscription', JSON.stringify(res.company));
            if (res.company.storage_key) {
              localStorage.setItem('app_tenant_storage_key', res.company.storage_key);
              localStorage.setItem('app_tenant_company_id', res.company.id);
            }
          } catch { }
        }
        if (res?.isSuspended) {
          const suspObj = {
            isSuspended: true,
            reason: res.suspensionReason || 'تم إيقاف حساب الشركة مؤقتاً',
            customAdminMsg: res.customMsg || '',
            customStaffMsg: res.customMsg || ''
          };
          setTenantSuspension(suspObj);
          try { localStorage.setItem('app_tenant_suspension', JSON.stringify(suspObj)); } catch { }
        }
      } catch (err) {
        console.warn('[apiLogin handling in handleLogin]:', err);
      }

      try {
        const currentOrgEpoch = String(org?.sessionInvalidationEpoch || state?.orgSettings?.sessionInvalidationEpoch || '0');
        if (currentOrgEpoch !== '0') {
          localStorage.setItem('last_known_session_epoch', currentOrgEpoch);
        }
        const currentResetTok = state?._systemResetToken || '';
        if (currentResetTok) {
          localStorage.setItem('last_known_reset_token', currentResetTok);
        }
      } catch { }

      if (role === 'developer') {
        handleUnifiedLogin({ role: 'developer', redirectTab: 'overview' });
        try {
          localStorage.setItem('app_auth_role', 'developer');
          localStorage.setItem('app_is_developer', 'true');
        } catch { }
        return { success: true, role: 'developer' };
      }

      if (role === 'owner') {
        const dName = authResult.ownerUser?.name || authResult.ownerUser?.fullName || 'المالك (Owner)';
        const oUser = authResult.ownerUser?.username || cleanUser || 'saif';
        const ownerSessionVer = String(authResult.ownerUser?.sessionVersion !== undefined ? authResult.ownerUser.sessionVersion : (org?.ownerSessionVersion || 1));
        try {
          localStorage.setItem('app_owner_username_snapshot', oUser);
          localStorage.setItem('app_owner_password_snapshot', cleanPass);
          localStorage.setItem('app_owner_session_version', ownerSessionVer);
          localStorage.setItem('app_owner_display_name', dName);
          localStorage.setItem('app_current_owner', JSON.stringify({
            id: authResult.ownerUser?.id || `owner_${oUser}`,
            username: oUser,
            name: dName,
            fullName: dName,
            isOwner: true,
            password: cleanPass
          }));
        } catch { }
        setOwnerDisplayName(dName);
        setPendingOwnerAuth({
          authResult,
          cleanPass,
          dName,
          org
        });
        setIsOwnerLoginGateActive(true);
        setShowOwnerLaunchpad(true);
        return { success: true, role: 'owner', pendingOwnerLaunchpad: true };
      }

      if (role === 'admin') {
        handleUnifiedLogin({ role: 'admin', user: authResult.user || null, redirectTab: 'dashboard' });
        try {
          localStorage.setItem('app_auth_role', 'admin');
          localStorage.setItem('app_admin_password_snapshot', cleanPass);
          localStorage.setItem('app_admin_session_version', String(org?.adminSessionVersion || 1));
          localStorage.removeItem('app_owner_authenticated');
          sessionStorage.removeItem('app_owner_authenticated');
          sessionStorage.removeItem('app_settings_owner_tab_unlocked');
        } catch { }
        return { success: true, role: 'admin' };
      }

      if (role === 'stock') {
        const stockUser = authResult.user || {
          id: 'stock_manager_2806',
          username: '2806',
          role: 'stock',
          name: 'أمين المخازن المعتمد (2806)',
          fullName: 'أمين المخازن المعتمد (2806)'
        };
        handleUnifiedLogin({
          role: 'stock',
          user: stockUser,
          redirectTab: 'stock'
        });
        try {
          localStorage.setItem('app_auth_role', 'stock');
          localStorage.setItem('outstock_user', JSON.stringify(stockUser));
        } catch { }
        return { success: true, role: 'stock' };
      }

      if (role === 'branch') {
        handleUnifiedLogin({ role: 'branch', branch, redirectTab: 'branch' });
        try {
          localStorage.setItem('app_branch_password_snapshot', cleanPass);
          localStorage.setItem('app_branch_session_version', String(branch?.sessionVersion || 1));
        } catch { }
        return { success: true, role: 'branch' };
      }

      if (role === 'pos') {
        const terminal = authResult.terminal || authResult.user;
        const termBranch = authResult.branch || terminal?.branch;

        handleUnifiedLogin({
          role: 'pos',
          branch: termBranch,
          user: terminal,
          redirectTab: 'pos'
        });

        try {
          if (window.location.pathname !== '/pos') {
            window.history.pushState({}, '', '/pos');
          }
        } catch { }

        return { success: true, role: 'pos' };
      }

      if (role === 'employee') {
        const targetUser = user;
        const uAccess = targetUser?.unifiedAccess || state?.orgSettings?.employeeUnifiedAccess?.[targetUser?.id] || state?.orgSettings?.employeeUnifiedAccess?.[targetUser?.code];

        if (uAccess && uAccess.isEnabled) {
          const perms = uAccess.permissions || {};
          const workspaces = [];

          // 1. بوابة الموظف الذاتية
          const isPortalEnabled = perms.hrPersonalPortal ? perms.hrPersonalPortal.enabled === true : perms.personalPortal !== false;
          if (isPortalEnabled) {
            workspaces.push({
              id: 'portal',
              type: 'portal',
              title: 'بوابة الموظف الذاتية (HR Portal)',
              desc: 'عرض كشف الراتب، تسجيل الحضور، تقديم الإجازات والطلبات'
            });
          }

          // 2. مدير الفرع
          if (perms.branchManager?.enabled) {
            const bId = perms.branchManager.assignedBranchId || perms.branchManager.branchId;
            const bObj = (state?.branches || []).find(b => String(b.id) === String(bId) || String(b.code) === String(bId));
            workspaces.push({
              id: 'branch',
              type: 'branch',
              branchId: bId,
              branch: bObj,
              title: `لوحة إدارة فرع (${bObj?.name || bId || 'الفرع المحدد'})`,
              desc: 'إدارة حضور وورديات ومبيعات موظفي الفرع'
            });
          }

          // 3. الإدارة العليا
          if (perms.topManagement?.enabled) {
            const mods = perms.topManagement.allowedModules || [];
            workspaces.push({
              id: 'top_management',
              type: 'top_management',
              allowedModules: mods,
              title: 'شاشات الإدارة العليا المعتمدة',
              desc: `الوصول إلى (${mods.length}) شاشات إدارية مخصصة لك`
            });
          }

          // 4. النواقص والمشتريات
          if (perms.outstockHandling?.enabled || perms.outstock?.enabled) {
            const outPerm = perms.outstockHandling || perms.outstock || {};
            const isProcMgr = outPerm.role === 'procurement_manager' || outPerm.role === 'outstock_procurement_manager';
            const isCosmeticsAll = outPerm.role === 'cosmetics_officer' && (outPerm.assignedBranchId === 'ALL' || outPerm.assignedBranchId === 'all' || !outPerm.assignedBranchId);
            const isProcTeam = outPerm.role === 'procurement_team';
            const isAll = isProcMgr || isCosmeticsAll || isProcTeam;
            const bId = isAll ? 'all' : (outPerm.assignedBranchId || outPerm.branchId);
            workspaces.push({
              id: 'outstock',
              type: 'outstock',
              outstockRole: isProcTeam ? 'outstock_procurement_officer' : (outPerm.role || 'outstock_pharmacy'),
              branchId: bId,
              allBranches: isAll,
              title: isProcMgr ? 'نظام النواقص والمشتريات (مدير مشتريات - كافة الفروع)' : (isCosmeticsAll ? 'نظام النواقص (مسؤول مستحضرات تجميل - كافة الفروع)' : (isProcTeam ? 'نظام النواقص (فريق المشتريات العام)' : 'نظام متابعة النواقص والمشتريات (OutStock)')),
              desc: isProcMgr ? 'إدارة مشتريات مركزية شاملة لكافة الفروع والموردين والطلبيات' : (isCosmeticsAll ? 'إشراف مركزي كامل على طلبات ومستحضرات التجميل لجميع الفروع' : (isProcTeam ? 'متابعة وتنفيذ توريدات النواقص لفريق المشتريات' : 'تسجيل ومتابعة طلبات ونواقص الأدوية'))
            });
          }

          // 5. شجرة الحسابات والمالية
          if (perms.accountsSystem?.enabled || perms.accounts?.enabled) {
            workspaces.push({
              id: 'accounts',
              type: 'accounts',
              title: 'شجرة الحسابات والمالية (ERP)',
              desc: 'القيود اليومية والتقارير المحاسبية والميزانية'
            });
          }

          if (workspaces.length > 1) {
            const userWithWorkspaces = {
              ...targetUser,
              unifiedAccess: {
                ...uAccess,
                hasMultiWorkspaces: true,
                workspaces
              }
            };
            setSwitcherUser(userWithWorkspaces);
            setShowWorkspaceSwitcher(true);
            try {
              localStorage.setItem('app_emp_password_snapshot', cleanPass);
              localStorage.setItem('app_emp_session_version', String(targetUser?.sessionVersion || 1));
            } catch { }
            return { success: true, pendingWorkspaceSelection: true, user: userWithWorkspaces };
          } else if (workspaces.length === 1) {
            const single = workspaces[0];
            try {
              localStorage.setItem('app_emp_password_snapshot', cleanPass);
              localStorage.setItem('app_emp_session_version', String(targetUser?.sessionVersion || 1));
            } catch { }
            if (single.type === 'portal') {
              handleUnifiedLogin({ role: 'employee', user: targetUser, redirectTab: 'portal' });
            } else if (single.type === 'branch') {
              handleUnifiedLogin({ role: 'branch', branch: single.branch || { id: single.branchId }, user: targetUser, redirectTab: 'branch' });
            } else if (single.type === 'top_management') {
              const target = resolveFirstAllowedRoute(single.allowedModules);
              handleUnifiedLogin({
                role: 'admin',
                user: { ...targetUser, allowedModules: single.allowedModules, isMultiRole: false },
                redirectTab: target.tab
              });
              if (target.subTab && setActiveSubTab) {
                setActiveSubTab(target.subTab);
              }
            } else if (single.type === 'outstock') {
              const isProcMgr = single.outstockRole === 'procurement_manager' || single.outstockRole === 'outstock_procurement_manager';
              const targetBranch = isProcMgr ? { id: 'all', name: 'كافة الفروع' } : { id: single.branchId };
              handleUnifiedLogin({
                role: single.outstockRole ? (single.outstockRole.startsWith('outstock_') ? single.outstockRole : 'outstock_' + single.outstockRole) : 'outstock_pharmacy',
                user: {
                  ...targetUser,
                  role: single.outstockRole,
                  allBranchesAccess: isProcMgr
                },
                branch: targetBranch,
                redirectTab: 'outstock'
              });
            } else if (single.type === 'accounts') {
              handleUnifiedLogin({ role: 'admin', user: targetUser, redirectTab: 'accounts' });
            }
            return { success: true, role: single.type };
          }
        }

        handleUnifiedLogin({ role: 'employee', user: targetUser, redirectTab: 'portal' });
        try {
          localStorage.setItem('app_emp_password_snapshot', cleanPass);
          localStorage.setItem('app_emp_session_version', String(targetUser?.sessionVersion || 1));
        } catch { }
        return { success: true, role: 'employee' };
      }
    }

    // Fallback: فحص الدخول عبر نظام إدارة النواقص والمشتريات
    try {
      const outRes = await outstockLogin(cleanUser, cleanPass);
      if (outRes?.success && outRes?.user) {
        const oUser = outRes.user;
        const targetRole = (oUser.role === 'branch' || oUser.role === 'outstock_branch') ? 'outstock_branch' : ('outstock_' + (oUser.role || 'pharmacy'));
        if (outRes.token) {
          try {
            localStorage.setItem('outstock_token', outRes.token);
            localStorage.setItem('app_auth_token', outRes.token);
            localStorage.setItem('outstock_user', JSON.stringify(oUser));
          } catch { }
        }
        handleUnifiedLogin({
          role: targetRole,
          user: oUser,
          branch: oUser.branchData || (oUser.branch_id ? { id: oUser.branch_id, name: oUser.branch_name || oUser.full_name } : null),
          redirectTab: 'outstock'
        });
        return { success: true, role: targetRole };
      }
    } catch { }

    return { success: false, error: 'اسم المستخدم أو كلمة المرور غير صحيحة' };
  };

  return (
    <div className={`mode-${viewMode}`}>
      {/* 0. Initial Loading Spinner with Organization Logo (Exempt Kiosk view so it renders instantly) */}
      {isLoading && viewMode !== 'kiosk' && (() => {
        const effectiveLogo = state?.orgSettings?.logoUrl ||
          (() => {
            try {
              const saved = localStorage.getItem('pharmacy-tracker-data');
              if (saved) {
                const parsed = JSON.parse(saved);
                if (parsed?.orgSettings?.logoUrl) return parsed.orgSettings.logoUrl;
              }
            } catch { }
            return '/icons/logo_512x512.png';
          })();

        const rawOrg = state?.orgSettings?.orgName ||
          (() => {
            try {
              const saved = localStorage.getItem('pharmacy-tracker-data');
              if (saved) {
                const parsed = JSON.parse(saved);
                if (parsed?.orgSettings?.orgName) return parsed.orgSettings.orgName;
              }
            } catch { }
            return 'نظام إدارة الصيدليات';
          })();
        const isCorruptedOrg = !rawOrg || rawOrg.includes('?') || rawOrg.includes('الموارد البشرية');
        const effectiveOrgName = isCorruptedOrg ? 'نظام إدارة الصيدليات' : rawOrg;

        return (
          <div style={{
            position: 'fixed',
            inset: 0,
            background: 'linear-gradient(135deg, #0f172a 0%, #134e4a 50%, #064e3b 100%)',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 99999,
            color: '#ffffff',
            fontFamily: "'Cairo', 'Tajawal', sans-serif",
            direction: 'rtl'
          }}>
            <div style={{
              background: 'rgba(255, 255, 255, 0.08)',
              backdropFilter: 'blur(16px)',
              border: '1px solid rgba(255, 255, 255, 0.18)',
              borderRadius: '24px',
              padding: '40px 48px',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              boxShadow: '0 24px 50px rgba(0, 0, 0, 0.35)',
              maxWidth: '90%',
              textAlign: 'center',
              animation: 'fadeIn 0.3s ease-out'
            }}>
              {/* Organization Logo Card */}
              <div style={{
                marginBottom: '20px',
                background: '#ffffff',
                padding: '10px 20px',
                borderRadius: '18px',
                boxShadow: '0 10px 28px rgba(0, 0, 0, 0.25)',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center'
              }}>
                <img
                  src={effectiveLogo}
                  alt={effectiveOrgName}
                  style={{
                    maxHeight: '75px',
                    maxWidth: 'min(220px, 70vw)',
                    objectFit: 'contain',
                    display: 'block'
                  }}
                  onError={(e) => {
                    e.target.onerror = null;
                    e.target.src = '/icons/logo_512x512.png';
                  }}
                />
              </div>

              <div className="spinner" style={{
                width: '42px',
                height: '42px',
                borderWidth: '3.5px',
                borderColor: 'rgba(255,255,255,0.2)',
                borderTopColor: '#38bdf8',
                marginBottom: '18px'
              }}></div>

              <h2 style={{ margin: '0 0 8px', fontSize: '21px', fontWeight: '800', color: '#ffffff' }}>
                {effectiveOrgName}
              </h2>
              <p style={{ margin: 0, fontSize: '13.5px', color: '#94a3b8' }}>
                جاري الاتصال بقاعدة البيانات ومزامنة السجلات الحية...
              </p>
            </div>
          </div>
        );
      })()}

      {/* ── وضع التوقف الشامل للصيانة الطارئة من المطور ── */}
      {maintenanceStatus?.is_global_outage && viewMode !== 'developer' && authRole !== 'developer' && !sandboxBypassedScreens.global && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 999995, background: '#f8fafc', overflowY: 'auto' }}>
          <ScreenMaintenanceView
            screenId="global_outage"
            screenTitle="توقف الصيانة الشامل للنظام"
            customMessage={maintenanceStatus?.global_outage_message || 'جاري تنفيذ تحديثات وترقيات سيادية شاملة للمنظومة حالياً. سيعود العمل خلال دقائق.'}
            onBypassSandbox={() => handleSandboxBypass('global_outage')}
            onNavigateHome={null}
          />
        </div>
      )}

      {/* ── تعميم مطور المنظومة النشط للعملاء ── */}
      {activeAnnouncement && viewMode !== 'developer' && viewMode !== 'register' && (
        <div
          role="region"
          aria-label="تعميم إداري من مطور النظام"
          style={{
            background: activeAnnouncement.priority === 'urgent' ? '#fef2f2' : '#eff6ff',
            borderBottom: `1.5px solid ${activeAnnouncement.priority === 'urgent' ? '#fecaca' : '#bfdbfe'}`,
            color: activeAnnouncement.priority === 'urgent' ? '#991b1b' : '#1e3a8a',
            padding: '10px 18px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '12px',
            direction: 'rtl',
            fontSize: '13px',
            fontWeight: 700,
            zIndex: 90000
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
            <span
              style={{
                background: activeAnnouncement.priority === 'urgent' ? '#dc2626' : '#1d4ed8',
                color: '#ffffff',
                padding: '2px 8px',
                borderRadius: '999px',
                fontSize: '11px',
                fontWeight: 800
              }}
            >
              {activeAnnouncement.priority === 'urgent' ? 'تعميم عاجل' : 'تعميم النظام'}
            </span>
            <strong>{activeAnnouncement.title}</strong>
            <span>{activeAnnouncement.content}</span>
          </div>
          <button
            type="button"
            onClick={() => {
              try {
                if (activeAnnouncement.id) sessionStorage.setItem('dismissed_announcement_id', String(activeAnnouncement.id));
              } catch { }
              setActiveAnnouncement(null);
            }}
            style={{
              background: '#ffffff',
              border: '1px solid #cbd5e1',
              borderRadius: '8px',
              padding: '4px 10px',
              fontSize: '12px',
              fontWeight: 800,
              color: '#334155',
              cursor: 'pointer',
              flexShrink: 0
            }}
          >
            إخفاء
          </button>
        </div>
      )}

      {/* ── الشريط الذهبي العائم لوضع محاكاة المطور (Ghost Impersonation Mode) ── */}
      {isImpersonating && (
        <GhostModeBanner
          companyName={impersonatedCompany?.name}
          companyCode={impersonatedCompany?.code}
          onExitGhostMode={() => {
            try {
              const backupDevToken = localStorage.getItem('app_dev_backup_token') || localStorage.getItem('developer_token');
              if (backupDevToken) {
                localStorage.setItem('developer_token', backupDevToken);
                localStorage.setItem('app_auth_token', backupDevToken);
                localStorage.setItem('app_auth_role', 'developer');
              } else {
                localStorage.removeItem('app_auth_token');
                localStorage.removeItem('app_auth_role');
              }
              localStorage.removeItem('app_dev_backup_token');
              localStorage.removeItem('app_is_impersonating');
              localStorage.removeItem('app_impersonated_company');
              localStorage.removeItem('app_tenant_storage_key');
              localStorage.removeItem('app_tenant_company_id');
              window.location.href = '/developer';
            } catch {
              window.location.href = '/developer';
            }
          }}
        />
      )}

      {/* ── شريط العودة السيادي اللحظي للمالك في وضع المحاكاة ── */}
      {isOwnerSimulating && (
        <SovereignSimulationBar
          simulationTitle={ownerSimulationTitle}
          onExitSimulation={handleExitOwnerSimulation}
        />
      )}

      {/* ── 1. Standalone Systems ── */}
      {viewMode === 'archive' && (
        isScreenInMaintenance('pharmacy_archive') ? (
          <ScreenMaintenanceView
            screenId="pharmacy_archive"
            screenTitle="أرشيف الفواتير السحابي"
            customMessage={maintenanceStatus?.screen_messages?.['pharmacy_archive'] || ''}
            onBypassSandbox={() => handleSandboxBypass('pharmacy_archive')}
            onNavigateHome={() => { window.location.href = '/'; }}
          />
        ) : (
          <ErrorBoundary fallbackTitle="حدث خطأ في نظام أرشيف الصيدلية">
            <Suspense fallback={<RouteSkeletonSelector system="archive" />}>
              <ArchiveSystemView isStandalone={true} />
            </Suspense>
          </ErrorBoundary>
        )
      )}

      {viewMode === 'accounts' && (
        isScreenInMaintenance('accounts') ? (
          <ScreenMaintenanceView
            screenId="accounts"
            screenTitle="منظومة الحسابات العامة (ERP)"
            customMessage={maintenanceStatus?.screen_messages?.['accounts'] || ''}
            onBypassSandbox={() => handleSandboxBypass('accounts')}
            onNavigateHome={() => { window.location.href = '/'; }}
          />
        ) : (
          <ErrorBoundary fallbackTitle="حدث خطأ في منظومة الحسابات العامة">
            <Suspense fallback={<RouteSkeletonSelector system="accounts" />}>
              <AccountsSystemView
                isStandalone={true}
                themeMode={themeMode}
                toggleTheme={toggleTheme}
                state={state}
                setState={setState}
                saveState={saveState}
                showToast={showToast}
                computeGrandPayroll={computeGrandPayroll}
                authRole={authRole}
              />
            </Suspense>
          </ErrorBoundary>
        )
      )}

      {viewMode === 'pos' && (
        (authRole === 'pos' || authRole === 'admin' || authRole === 'owner' || localStorage.getItem('app_pos_authenticated') === 'true') ? (
          <ErrorBoundary fallbackTitle="حدث خطأ في نظام نقاط البيع (POS)">
            <Suspense fallback={<RouteSkeletonSelector system="pos" />}>
              <PosSystemView
                isStandalone={true}
                themeMode={themeMode}
                toggleTheme={toggleTheme}
                state={sanitizedState}
                setState={setState}
                saveState={saveState}
                showToast={showToast}
                currentBranch={currentBranch}
                authRole={authRole}
                currentEmpUser={currentEmpUser}
                onLogout={handleLogout}
              />
            </Suspense>
          </ErrorBoundary>
        ) : (
          <ErrorBoundary fallbackTitle="تسجيل الدخول لمحطة نقطة البيع">
            <LoginPage
              onLogin={handleLogin}
              onOpenRegister={() => { window.location.href = '/register'; }}
              onOpenDeveloper={() => { window.location.href = '/developer'; }}
              state={state}
              themeMode={themeMode}
              toggleTheme={toggleTheme}
            />
          </ErrorBoundary>
        )
      )}

      {viewMode === 'careers' && (
        isScreenInMaintenance('recruitment') ? (
          <ScreenMaintenanceView
            screenId="recruitment"
            screenTitle="بوابة التوظيف العامة"
            customMessage={maintenanceStatus?.screen_messages?.['recruitment'] || ''}
            onBypassSandbox={() => handleSandboxBypass('recruitment')}
            onNavigateHome={() => { window.location.href = '/'; }}
          />
        ) : (
          <ErrorBoundary fallbackTitle="حدث خطأ في بوابة التوظيف">
            <Suspense fallback={<RouteSkeletonSelector system="settings" />}>
              <PublicCandidateApplyPortal state={state} setState={setState} saveState={saveState} showToast={showToast} />
            </Suspense>
          </ErrorBoundary>
        )
      )}

      {viewMode === 'interview' && (
        <ErrorBoundary fallbackTitle="حدث خطأ في تقييم المقابلات">
          <Suspense fallback={<RouteSkeletonSelector system="settings" />}>
            <InterviewerEvaluationPortal state={state} setState={setState} saveState={saveState} showToast={showToast} />
          </Suspense>
        </ErrorBoundary>
      )}

      {viewMode === 'kiosk' && (
        <ErrorBoundary fallbackTitle="حدث خطأ في كشك البصمة والحضور">
          <Suspense fallback={<RouteSkeletonSelector system="kiosk" />}>
            <ElectronicKioskView
              orgSettings={state?.orgSettings}
              state={state}
              startShift={startShift}
              pauseShift={pauseShift}
              resumeShift={resumeShift}
              stopShift={stopShift}
              onKioskDeviceRequest={handleKioskDeviceRequest}
              kioskBranchId={kioskBranchId}
            />
          </Suspense>
        </ErrorBoundary>
      )}

      {/* ── Developer Super Admin Portal ── */}
      {(viewMode === 'developer' || authRole === 'developer') && (() => {
        const hasValidDevJwt = Boolean(getDeveloperToken());
        if (!hasValidDevJwt) {
          return (
            <ErrorBoundary fallbackTitle="حدث خطأ في بوابة دخول المطور">
              <DeveloperAuthGate
                key={`dev-gate-${devSessionTick}`}
                showToast={showToast}
                onAuthenticated={() => {
                  setDevSessionTick((t) => t + 1);
                  handleUnifiedLogin({ role: 'developer', redirectTab: 'overview' });
                }}
                onBackToHome={() => {
                  clearDeveloperSession();
                  handleLogout();
                  window.location.href = '/';
                }}
              />
            </ErrorBoundary>
          );
        }
        return (
          <ErrorBoundary fallbackTitle="حدث خطأ في لوحة مطور النظام">
            <Suspense fallback={<RouteSkeletonSelector system="developer" />}>
              <DeveloperPortalView
                onLogout={() => {
                  clearDeveloperSession();
                  handleLogout();
                  setDevSessionTick((t) => t + 1);
                }}
                showToast={showToast}
              />
            </Suspense>
          </ErrorBoundary>
        );
      })()}

      {/* ── Company Public Registration ── */}
      {viewMode === 'register' && (
        <ErrorBoundary fallbackTitle="حدث خطأ في صفحة تسجيل الشركة">
          <Suspense fallback={<RouteSkeletonSelector system="settings" />}>
            <CompanyRegisterPage
              onLoginSuccess={(data) => {
                handleUnifiedLogin({ role: 'owner', redirectTab: 'dashboard' });
                window.location.href = '/';
              }}
              onBackToLogin={() => {
                window.location.href = '/';
              }}
              showToast={showToast}
            />
          </Suspense>
        </ErrorBoundary>
      )}

      {/* ── Outstock Handling System (نظام متابعة نواقص وطلبات أدوية العملاء والفروع) ── */}
      {(viewMode === 'outstock' || (typeof authRole === 'string' && authRole.startsWith('outstock_'))) && (
        <ErrorBoundary fallbackTitle="حدث خطأ في منظومة نواقص الأدوية والطلبات">
          <Suspense fallback={<RouteSkeletonSelector system="outstock" />}>
            <OutstockSystemView
              initialRole={authRole}
              currentBranch={
                (() => {
                  const outUser = getOutstockCurrentUser(currentEmpUser, isOwnerSimulating);
                  return (outUser?.allBranchesAccess || outUser?.role === 'procurement_manager')
                    ? { id: 'all', name: 'كافة الفروع' }
                    : currentBranch;
                })()
              }
              currentUser={getOutstockCurrentUser(currentEmpUser, isOwnerSimulating)}
              orgSettings={state?.orgSettings}
              onOpenWorkspaceSwitcher={() => {
                const targetUser = currentEmpUser || getOutstockCurrentUser(currentEmpUser, isOwnerSimulating);
                window.dispatchEvent(new CustomEvent('app:open-workspace-switcher', { detail: { user: targetUser } }));
              }}
              isOwnerSimulating={isOwnerSimulating}
              onLogout={handleLogout}
              themeMode={themeMode}
              toggleTheme={toggleTheme}
              showToast={showToast}
            />
          </Suspense>
        </ErrorBoundary>
      )}

      {/* ── PharmaOS Stock Central Warehouse System ── */}
      {(viewMode === 'stock' || authRole === 'stock') && (
        <ErrorBoundary fallbackTitle="حدث خطأ في منظومة إدارة المخازن المركزية والفروع (PharmaOS Stock)">
          <Suspense fallback={<RouteSkeletonSelector system="stock" />}>
            <StockSystemView
              currentUser={currentEmpUser || { name: 'مدير المخازن', role: authRole }}
              currentBranch={currentBranch}
              onLogout={handleLogout}
              themeMode={themeMode}
              toggleTheme={toggleTheme}
              showToast={showToast}
            />
          </Suspense>
        </ErrorBoundary>
      )}

      {/* ── 2. Authenticated / Unauthenticated App Views ── */}
      {viewMode !== 'kiosk' && viewMode !== 'archive' && viewMode !== 'accounts' && viewMode !== 'careers' && viewMode !== 'interview' && viewMode !== 'developer' && viewMode !== 'register' && viewMode !== 'outstock' && viewMode !== 'stock' && viewMode !== 'pos' && authRole !== 'developer' && authRole !== 'pos' && !(typeof authRole === 'string' && authRole.startsWith('outstock_')) && (
        (!isAdminLoggedIn && !currentEmpUser && !currentBranch) || authRole === 'none' ? (
          <ErrorBoundary fallbackTitle="حدث خطأ في شاشة تسجيل الدخول">
            <LoginPage
              onLogin={handleLogin}
              onOpenRegister={() => { window.location.href = '/register'; }}
              onOpenDeveloper={() => { window.location.href = '/developer'; }}
              state={state}
              themeMode={themeMode}
              toggleTheme={toggleTheme}
            />
          </ErrorBoundary>
        ) : tenantSuspension?.isSuspended ? (
          (authRole === 'owner' || authRole === 'admin') ? (
            <AdminSuspensionView
              reason={tenantSuspension.reason}
              customMessage={tenantSuspension.customAdminMsg}
              onLogout={() => {
                try { localStorage.removeItem('app_tenant_suspension'); } catch { }
                setTenantSuspension(null);
                handleLogout();
              }}
            />
          ) : (
            <StaffSuspensionView
              customMessage={tenantSuspension.customStaffMsg}
              onLogout={() => {
                try { localStorage.removeItem('app_tenant_suspension'); } catch { }
                setTenantSuspension(null);
                handleLogout();
              }}
            />
          )
        ) : (authRole === 'employee' && currentEmpUser) ? (
          <ErrorBoundary fallbackTitle="حدث خطأ في عرض بوابة الموظف">
            <Suspense fallback={<RouteSkeletonSelector system="employee-portal" />}>
              <EmployeePortalView
                currentEmpUser={currentEmpUser}
                setCurrentEmpUser={setCurrentEmpUser}
                handleEmpLogin={handleEmpLogin}
                state={sanitizedState}
                setState={setState}
                saveState={saveState}
                computeEmpSummary={computeEmpSummary}
                getEmpPermission={getEmpPermission}
                showToast={showToast}
                orgSettings={state.orgSettings}
                startShift={startShift}
                pauseShift={pauseShift}
                resumeShift={resumeShift}
                stopShift={stopShift}
                getActiveElapsedStr={getActiveElapsedStr}
                getActiveBreakStr={getActiveBreakStr}
                openEditShift={openEditShift}
                handleLogout={handleLogout}
                deleteShift={deleteShift}
                themeMode={themeMode}
                toggleTheme={toggleTheme}
                notifications={state.notifications || []}
                onMarkNotificationRead={handleMarkNotificationRead}
                onMarkAllNotificationsRead={handleMarkAllNotificationsRead}
                onDeleteNotification={handleDeleteNotification}
                onClearReadNotifications={handleClearReadNotifications}
              />
            </Suspense>
          </ErrorBoundary>
        ) : (
          <DesktopLayout
            currentRole={authRole}
            currentBranch={currentBranch}
            isSyncing={isSyncing}
            lastSyncTime={lastSyncTime}
            isOffline={isOffline}
            pendingSyncCount={pendingSyncCount}
            onTriggerSync={triggerManualSync}
            notifications={notifications}
            systemNotifications={systemNotifications}
            requestNotifications={requestNotifications}
            unreadSystemCount={unreadSystemCount}
            unreadRequestCount={unreadRequestCount}
            onMarkNotificationRead={handleMarkNotificationRead}
            onMarkAllNotificationsRead={handleMarkAllNotificationsRead}
            onDeleteNotification={handleDeleteNotification}
            onClearReadNotifications={handleClearReadNotifications}
            userProfile={userProfile}
            orgSettings={state?.orgSettings}
            activeTab={optimisticTab}
            setActiveTab={handleTabSwitch}
            activeSubTab={activeSubTab}
            setActiveSubTab={handleSubTabSwitch}
            isNavPending={isTabTransitionPending}
            onLogout={handleLogout}
            pendingCount={pendingRequestsCount}
            resignationCount={resignationCount}
            bylawsCount={bylawsCount}
            themeMode={themeMode}
            toggleTheme={toggleTheme}
            adminFilterMode={adminFilterMode}
            setFilterMode={setAdminFilterMode}
            monthPicker={monthPicker}
            setMonthPicker={setMonthPicker}
            adminCustomFrom={adminCustomFrom}
            setAdminCustomFrom={setAdminCustomFrom}
            adminCustomTo={adminCustomTo}
            setAdminCustomTo={setAdminCustomTo}
            onExportExcel={
              authRole === 'branch'
                ? () => {
                  const mgrEmp = (state.employees || []).find((e) => e && e.id === currentBranch?.managerId) || (state.employees || []).find((e) => e && e.branchId === currentBranch?.id);
                  if (mgrEmp) exportEmpExcel(mgrEmp.id, 'month');
                  else exportAllPayrollExcel();
                }
                : undefined
            }
          >
            {authRole === 'branch' ? (
              <ErrorBoundary fallbackTitle="حدث خطأ في عرض لوحة مدير الفرع">
                <Suspense fallback={<RouteSkeletonSelector system="branch-manager" />}>
                  <BranchManagerView
                    state={sanitizedState}
                    setState={setState}
                    saveState={saveState}
                    computeEmpSummary={computeEmpSummary}
                    currentBranch={currentBranch}
                    activeTab={activeNavTab}
                    setActiveTab={handleTabSwitch}
                    showToast={showToast}
                    startShift={startShift}
                    pauseShift={pauseShift}
                    resumeShift={resumeShift}
                    stopShift={stopShift}
                    monthPicker={monthPicker}
                    setMonthPicker={setMonthPicker}
                    filterMode={adminFilterMode}
                    setFilterMode={setAdminFilterMode}
                    customFrom={adminCustomFrom}
                    setCustomFrom={setAdminCustomFrom}
                    customTo={adminCustomTo}
                    setCustomTo={setAdminCustomTo}
                    filterFn={currentFilterFn}
                    getEmpPermission={getEmpPermission}
                    onExportExcel={() => {
                      const mgrEmp = (sanitizedState.employees || []).find((e) => e && e.id === currentBranch?.managerId) || (sanitizedState.employees || []).find((e) => e && e.branchId === currentBranch?.id);
                      if (mgrEmp) exportEmpExcel(mgrEmp.id, 'month');
                      else exportAllPayrollExcel();
                    }}
                  />
                </Suspense>
              </ErrorBoundary>
            ) : isScreenInMaintenance(activeNavTab, activeSubTab) ? (
              <ScreenMaintenanceView
                screenId={activeNavTab}
                screenTitle={tabTitles[activeNavTab] || activeNavTab}
                customMessage={maintenanceStatus?.screen_messages?.[activeNavTab] || ''}
                onBypassSandbox={() => handleSandboxBypass(activeNavTab)}
                onNavigateHome={() => setActiveNavTab('dashboard')}
              />
            ) : (authRole === 'admin' && Array.isArray(currentEmpUser?.allowedModules) && currentEmpUser.allowedModules.length > 0 && !isModuleAllowed(activeNavTab, activeSubTab, currentEmpUser.allowedModules)) ? (
              <div style={{
                background: 'var(--surface)',
                border: '1px solid var(--border)',
                borderRadius: '16px',
                padding: '48px 24px',
                textAlign: 'center',
                fontFamily: "'Tajawal', 'Cairo', sans-serif",
                margin: '20px'
              }}>
                <div style={{ fontSize: '56px', marginBottom: '16px' }}>🔒</div>
                <h3 style={{ margin: '0 0 10px', color: 'var(--text)', fontSize: '22px', fontWeight: '800' }}>
                  غير مصرح بالدخول لهذا القسم
                </h3>
                <p style={{ color: 'var(--muted)', fontSize: '14px', margin: '0 0 24px', maxWidth: '500px', marginInline: 'auto' }}>
                  صلاحيات حسابك المحددة لا تسمح بالوصول إلى هذا القسم ({tabTitles[activeNavTab] || activeNavTab}). يرجى مراجعة إدارة المنظومة أو العودة إلى شاشاتك المصرح بها.
                </p>
                <button
                  type="button"
                  className="btn btn-start"
                  onClick={() => {
                    const target = resolveFirstAllowedRoute(currentEmpUser.allowedModules);
                    if (target.subTab && setActiveSubTab) {
                      setActiveSubTab(target.subTab);
                    }
                    setActiveNavTab(target.tab);
                  }}
                  style={{ padding: '10px 24px', fontSize: '14px', fontWeight: 'bold' }}
                >
                  العودة للقسم المصرح به
                </button>
              </div>
            ) : (
              <ErrorBoundary fallbackTitle="حدث خطأ في عرض هذا القسم">
                <Suspense fallback={<RouteSkeletonSelector tabKey={activeNavTab} />}>
                  {/* 1. Dashboard (محمل مسبقاً ومحتفظ به في الذاكرة لسرعة 0ms) */}
                  {isTabVisited('dashboard') && (
                    <KeepAliveFrozenPane key="tab-dashboard" active={activeNavTab === 'dashboard'}>
                      <Dashboard
                        state={sanitizedState}
                        setState={setState}
                        saveState={saveState}
                        monthPicker={monthPicker}
                        setMonthPicker={setMonthPicker}
                        filterMode={adminFilterMode}
                        setFilterMode={setAdminFilterMode}
                        customFrom={adminCustomFrom}
                        setCustomFrom={setAdminCustomFrom}
                        customTo={adminCustomTo}
                        setCustomTo={setAdminCustomTo}
                        filterFn={currentFilterFn}
                        exportAllPayrollExcel={exportAllPayrollExcel}
                        showToast={showToast}
                        onApproveRequest={(reqId) => handleApproveRequest(reqId, 'admin')}
                        onRejectRequest={(reqId) => handleRejectRequest(reqId, 'admin')}
                        onSendEarlyExitEmail={handleSendEarlyExitEmail}
                        onWaiveEarlyExit={handleWaiveEarlyExit}
                        isSyncing={isSyncing}
                        isOffline={isOffline}
                        lastSyncTime={lastSyncTime}
                        onRefreshLive={refreshLiveAttendanceNow || triggerManualSync}
                      />
                    </KeepAliveFrozenPane>
                  )}

                  {/* 2. Employees Hub (محمل ومحتفظ به في الذاكرة) */}
                  {isTabVisited('employees') && (
                    <KeepAliveFrozenPane key="tab-employees" active={(activeNavTab === 'employees' || activeNavTab === 'attendance' || activeNavTab === 'electronic-attendance' || activeNavTab === 'roster')}>
                      <EmployeesHubModule
                        subTab={
                          activeNavTab === 'attendance'
                            ? 'attendance'
                            : activeNavTab === 'electronic-attendance'
                              ? 'biometrics'
                              : activeNavTab === 'roster'
                                ? 'roster'
                                : activeSubTab
                        }
                        onSubTabChange={handleSubTabSwitch}
                        state={sanitizedState}
                        setState={setState}
                        saveState={saveState}
                        showToast={showToast}
                        monthPicker={monthPicker}
                        setMonthPicker={setMonthPicker}
                        filterMode={adminFilterMode}
                        setFilterMode={setAdminFilterMode}
                        customFrom={adminCustomFrom}
                        setCustomFrom={setAdminCustomFrom}
                        customTo={adminCustomTo}
                        setCustomTo={setAdminCustomTo}
                        filterFn={currentFilterFn}
                        computeEmpSummary={computeEmpSummary}
                        openEmpCard={openEmpCard}
                        openEditEmpModal={(emp) => {
                          setEditingEmpFile(emp);
                          setIsEmpFileModalOpen(true);
                        }}
                        handleDeleteEmp={handleDeleteEmp}
                        getActiveElapsedStr={getActiveElapsedStr}
                        getActiveBreakStr={getActiveBreakStr}
                        startShift={startShift}
                        pauseShift={pauseShift}
                        resumeShift={resumeShift}
                        stopShift={stopShift}
                        setInspectedEmp={setInspectedEmp}
                        sendWhatsAppMsg={sendWhatsAppMsg}
                        generatePayslipMsg={generatePayslipMsg}
                        importEmployeesFromExcel={handleExcelImport}
                        exportEmployeesToExcel={exportEmployeesDirectoryExcel}
                        openAddEmpModal={() => {
                          setEditingEmpFile(null);
                          setIsEmpFileModalOpen(true);
                        }}
                        openEmpPhonesModal={openEmpPhonesModal}
                        setIsEmpPhonesModalOpen={openEmpPhonesModal}
                        setEditingEmpFile={setEditingEmpFile}
                        setIsEmpFileModalOpen={setIsEmpFileModalOpen}
                      />
                    </KeepAliveFrozenPane>
                  )}

                  {/* 3. Branch Management & Branch Monthly Roster & Branch Sales (محمل ومحتفظ به) */}
                  {isTabVisited('branches') && (
                    <KeepAliveFrozenPane key="tab-branches" active={activeNavTab === 'branches'}>
                      {activeSubTab === 'sales' ? (
                        <BranchSalesModule
                          state={sanitizedState}
                          setState={setState}
                          saveState={saveState}
                          showToast={showToast}
                          onSwitchSubTab={handleSubTabSwitch}
                        />
                      ) : activeSubTab === 'roster' ? (
                        <BranchMonthlyRosterModule
                          state={sanitizedState}
                          setState={setState}
                          saveState={saveState}
                          showToast={showToast}
                          initialBranchId={selectedRosterBranchId}
                          onNavigateTab={handleTabSwitch}
                          onSwitchSubTab={handleSubTabSwitch}
                        />
                      ) : activeSubTab === 'punches_timeline' ? (
                        <BranchAttendanceTimelineModule
                          state={sanitizedState}
                          setState={setState}
                          saveState={saveState}
                          showToast={showToast}
                          onSwitchSubTab={handleSubTabSwitch}
                        />
                      ) : (
                        <BranchManagementModule
                          state={sanitizedState}
                          onSaveBranch={handleSaveBranch}
                          onDeleteBranch={handleDeleteBranch}
                          onSwitchSubTab={handleSubTabSwitch}
                          showToast={showToast}
                          onOpenBranchRoster={(branchId) => {
                            setSelectedRosterBranchId(branchId);
                            handleSubTabSwitch('roster');
                          }}
                        />
                      )}
                    </KeepAliveFrozenPane>
                  )}

                  {/* 4. Requests Center (محمل ومحتفظ به) */}
                  {isTabVisited('requests') && (
                    <KeepAliveFrozenPane key="tab-requests" active={activeNavTab === 'requests'}>
                      <RequestsModule
                        state={sanitizedState}
                        setState={setState}
                        saveState={saveState}
                        showToast={showToast}
                        startShift={startShift}
                        pauseShift={pauseShift}
                        resumeShift={resumeShift}
                        stopShift={stopShift}
                        filterFn={currentFilterFn}
                        monthPicker={monthPicker}
                        filterMode={adminFilterMode}
                        customFrom={adminCustomFrom}
                        customTo={adminCustomTo}
                        currentBranch={currentBranch}
                        authRole={authRole}
                        currentRole={authRole === 'branch' ? 'branch' : 'admin'}
                        executeWithOwnerGuard={executeWithOwnerGuard}
                        currentEmpUser={currentEmpUser}
                        userProfile={userProfile}
                      />
                    </KeepAliveFrozenPane>
                  )}

                  {/* 5. Leaves Tracking (محمل ومحتفظ به) */}
                  {isTabVisited('leaves-tracking') && (
                    <KeepAliveFrozenPane key="tab-leaves" active={activeNavTab === 'leaves-tracking'}>
                      <LeavesTrackingModule
                        state={sanitizedState}
                        setState={setState}
                        saveState={saveState}
                        showToast={showToast}
                        filterFn={currentFilterFn}
                        monthPicker={monthPicker}
                        filterMode={adminFilterMode}
                        customFrom={adminCustomFrom}
                        customTo={adminCustomTo}
                      />
                    </KeepAliveFrozenPane>
                  )}

                  {/* 6. Employee Permissions Management (محمل ومحتفظ به) */}
                  {isTabVisited('permissions-management') && (
                    <KeepAliveFrozenPane key="tab-permissions" active={activeNavTab === 'permissions-management'}>
                      <EmployeePermissionsManagementModule
                        state={sanitizedState}
                        setState={setState}
                        saveState={saveState}
                        currentBranch={currentBranch}
                        authRole={authRole}
                        currentEmployee={null}
                        showToast={showToast}
                        filterFn={currentFilterFn}
                        monthPicker={monthPicker}
                        filterMode={adminFilterMode}
                        customFrom={adminCustomFrom}
                        customTo={adminCustomTo}
                        executeWithOwnerGuard={executeWithOwnerGuard}
                      />
                    </KeepAliveFrozenPane>
                  )}

                  {/* 7. Payroll Summary (محمل ومحتفظ به - سرعة فورية 0ms عند العودة للرواتب) */}
                  {isTabVisited('payroll') && (
                    <KeepAliveFrozenPane key="tab-payroll" active={activeNavTab === 'payroll'}>
                      <PayrollModule
                        state={sanitizedState}
                        setState={setState}
                        saveState={saveState}
                        monthPicker={monthPicker}
                        setMonthPicker={setMonthPicker}
                        filterMode={adminFilterMode}
                        setFilterMode={setAdminFilterMode}
                        customFrom={adminCustomFrom}
                        setCustomFrom={setAdminCustomFrom}
                        customTo={adminCustomTo}
                        setCustomTo={setAdminCustomTo}
                        filterFn={currentFilterFn}
                        exportAllPayrollExcel={exportAllPayrollExcel}
                        exportEmpExcel={exportEmpExcel}
                        showToast={showToast}
                      />
                    </KeepAliveFrozenPane>
                  )}

                  {/* 8. Adjustments & Bonuses/Deductions (محمل ومحتفظ به) */}
                  {isTabVisited('adjustments-module') && (
                    <KeepAliveFrozenPane key="tab-adjustments" active={activeNavTab === 'adjustments-module'}>
                      <AdjustmentsModule
                        state={sanitizedState}
                        setState={setState}
                        saveState={saveState}
                        showToast={showToast}
                        filterFn={currentFilterFn}
                        monthPicker={monthPicker}
                        filterMode={adminFilterMode}
                        customFrom={adminCustomFrom}
                        customTo={adminCustomTo}
                        executeWithOwnerGuard={executeWithOwnerGuard}
                      />
                    </KeepAliveFrozenPane>
                  )}

                  {/* 8.5. Admin Directives */}
                  {activeNavTab === 'admin-directives' && (
                    <AdminDirectivesModule
                      state={sanitizedState}
                      setState={setState}
                      saveState={saveState}
                      showToast={showToast}
                    />
                  )}

                  {activeNavTab === 'branch-directives' && (
                    <AdminDirectivesModule
                      state={sanitizedState}
                      setState={setState}
                      saveState={saveState}
                      showToast={showToast}
                      initialTab="branch_directives"
                    />
                  )}

                  {/* 9. WhatsApp Center */}
                  {activeNavTab === 'whatsapp-center' && (
                    <WhatsAppCenterModule
                      state={sanitizedState}
                      setState={setState}
                      saveState={saveState}
                      showToast={showToast}
                      monthPicker={monthPicker}
                      computeEmpSummary={computeEmpSummary}
                      arabicMonthLabel={arabicMonthLabel}
                    />
                  )}

                  {/* 10. Work Bylaws */}
                  {activeNavTab === 'bylaws' && (
                    <BylawsModule
                      state={sanitizedState}
                      setState={setState}
                      saveState={saveState}
                      showToast={showToast}
                      userRole={authRole === 'branch' ? 'branch' : 'admin'}
                      currentBranch={authRole === 'branch' ? currentBranch : null}
                      currentBranchId={authRole === 'branch' ? currentBranch?.id : null}
                      activeSubTab={activeSubTab}
                      setActiveSubTab={handleSubTabSwitch}
                      filterFn={currentFilterFn}
                      monthPicker={monthPicker}
                      filterMode={adminFilterMode}
                      customFrom={adminCustomFrom}
                      customTo={adminCustomTo}
                      executeWithOwnerGuard={executeWithOwnerGuard}
                    />
                  )}

                  {/* 11. Resignation Module */}
                  {activeNavTab === 'resignation' && (
                    <AdminResignationModule
                      state={sanitizedState}
                      setState={setState}
                      saveState={saveState}
                      showToast={showToast}
                      executeWithOwnerGuard={executeWithOwnerGuard}
                    />
                  )}

                  {/* 12. Performance Evaluations */}
                  {activeNavTab === 'evaluations' && (
                    <EvaluationsModule
                      subTab={activeSubTab}
                      onSubTabChange={handleSubTabSwitch}
                      state={sanitizedState}
                      setState={setState}
                      saveState={saveState}
                      currentRole={authRole === 'branch' ? 'branch' : 'admin'}
                      currentBranchId={currentBranch?.id}
                      onSaveEvaluation={handleSaveEvaluation}
                      onSaveEmployeeNote={handleSaveEmployeeNote}
                      onReplyToNote={handleReplyToNote}
                      showToast={showToast}
                    />
                  )}

                  {/* 13. Loans & Credit Meds */}
                  {activeNavTab === 'loans-meds' && (
                    <LoansMedsModule
                      state={sanitizedState}
                      setState={setState}
                      saveState={saveState}
                      showToast={showToast}
                      executeWithOwnerGuard={executeWithOwnerGuard}
                    />
                  )}

                  {/* 14. Income & Expenses */}
                  {activeNavTab === 'income-expenses' && (
                    <IncomeExpensesModule
                      state={sanitizedState}
                      setState={setState}
                      saveState={saveState}
                      showToast={showToast}
                      filterFn={currentFilterFn}
                      monthPicker={monthPicker}
                      filterMode={adminFilterMode}
                      customFrom={adminCustomFrom}
                      customTo={adminCustomTo}
                    />
                  )}

                  {/* 14.5. Financial Reports & Comprehensive P&L (محمل ومحتفظ به في الذاكرة لسرعة 0ms) */}
                  {isTabVisited('financial-reports') && (
                    <KeepAliveFrozenPane key="tab-financial-reports" active={activeNavTab === 'financial-reports'}>
                      {authRole !== 'branch' ? (
                        <FinancialReportsModule
                          state={sanitizedState}
                          setState={setState}
                          saveState={saveState}
                          showToast={showToast}
                          monthPicker={monthPicker}
                          setMonthPicker={setMonthPicker}
                          filterMode={adminFilterMode}
                          setFilterMode={setAdminFilterMode}
                          customFrom={adminCustomFrom}
                          setCustomFrom={setAdminCustomFrom}
                          customTo={adminCustomTo}
                          setCustomTo={setAdminCustomTo}
                        />
                      ) : (
                        <div className="card settings-card" style={{ padding: '30px', textAlign: 'center' }}>
                          <h3 style={{ color: '#dc2626' }}>⛔ غير مصرح بالدخول</h3>
                          <p style={{ color: 'var(--muted)' }}>التقارير المالية والأرباح مخصصة حصرياً للإدارة العليا والمالك.</p>
                        </div>
                      )}
                    </KeepAliveFrozenPane>
                  )}

                  {/* 15. System Settings */}
                  {activeNavTab === 'settings' && (
                    <SettingsModule
                      state={sanitizedState}
                      setState={setState}
                      saveState={saveState}
                      showToast={showToast}
                      authRole={authRole}
                      activeSubTab={activeSubTab}
                      setActiveSubTab={handleSubTabSwitch}
                      executeWithOwnerGuard={executeWithOwnerGuard}
                    />
                  )}

                  {/* 16. Notification Center */}
                  {activeNavTab === 'notifications' && (
                    <NotificationCenterModule
                      state={sanitizedState}
                      setState={setState}
                      saveState={saveState}
                      showToast={showToast}
                      onNavigateTab={setActiveNavTab}
                      onNavigateSubTab={setActiveSubTab}
                      setActiveSubTab={setActiveSubTab}
                      onApproveRequest={(id) => handleApproveRequest(id, authRole === 'branch' ? 'branch' : 'admin')}
                      onRejectRequest={(id) => handleRejectRequest(id, authRole === 'branch' ? 'branch' : 'admin')}
                      onApproveLoan={handleApproveLoan}
                      onRejectLoan={handleRejectLoan}
                      onSendEarlyExitEmail={handleSendEarlyExitEmail}
                      onWaiveEarlyExit={handleWaiveEarlyExit}
                      filterFn={currentFilterFn}
                      monthPicker={monthPicker}
                      filterMode={adminFilterMode}
                      customFrom={adminCustomFrom}
                      customTo={adminCustomTo}
                      currentBranch={currentBranch}
                      authRole={authRole}
                    />
                  )}

                  {/* 17. Dual Approval Rules */}
                  {(activeNavTab === 'approval-rules' || activeNavTab === 'approvals') && (
                    <ApprovalCenterModule
                      state={sanitizedState}
                      setState={setState}
                      saveState={saveState}
                      showToast={showToast}
                      currentRole="admin"
                      currentBranchId={null}
                      onApproveRequest={(reqId) => handleApproveRequest(reqId, 'admin')}
                      onRejectRequest={(reqId) => handleRejectRequest(reqId, 'admin')}
                      onSaveApprovalRules={handleSaveApprovalRules}
                    />
                  )}

                  {/* 18. Pharmacy Archive System */}
                  {activeNavTab === 'pharmacy-archive' && (
                    <ErrorBoundary fallbackTitle="حدث خطأ في نظام أرشيف الصيدلية">
                      <Suspense fallback={<RouteSkeletonSelector system="archive" />}>
                        <ArchiveSystemView isStandalone={false} />
                      </Suspense>
                    </ErrorBoundary>
                  )}

                  {/* 19. General Accounts & Chart of Accounts System */}
                  {activeNavTab === 'accounts' && (
                    <div style={{
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      justifyContent: 'center',
                      minHeight: '65vh',
                      padding: '40px 20px',
                      textAlign: 'center',
                      background: 'var(--surface, #ffffff)',
                      borderRadius: '16px',
                      border: '1px solid var(--border, #e2e8f0)',
                      boxShadow: '0 4px 20px rgba(0,0,0,0.05)',
                      maxWidth: '680px',
                      margin: '30px auto',
                    }}>
                      <div style={{
                        width: '64px',
                        height: '64px',
                        borderRadius: '16px',
                        background: 'linear-gradient(135deg, #0d9488 0%, #0284c7 100%)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        fontSize: '32px',
                        marginBottom: '16px',
                        boxShadow: '0 8px 16px rgba(13, 148, 136, 0.25)',
                      }}>
                        🏛️
                      </div>
                      <h2 style={{ fontSize: '20px', fontWeight: '900', color: 'var(--text, #0f172a)', margin: '0 0 8px' }}>
                        منظومة الحسابات العامة وشجرة الحسابات (ERP)
                      </h2>
                      <p style={{ fontSize: '13px', color: 'var(--muted, #64748b)', maxWidth: '480px', lineHeight: '1.6', margin: '0 0 20px' }}>
                        تعمل منظومة الحسابات العامة في بيئة سطح مكتب احترافية منفصلة تماماً (مثل الأرشيف الإلكتروني) لمنحك أقصى قدر من السرعة والتركيز وسهولة مراجعة القيود والتقارير.
                      </p>
                      <div style={{ display: 'flex', gap: '10px' }}>
                        <button
                          type="button"
                          className="btn btn-primary"
                          onClick={() => {
                            window.open(getPublicSystemUrl('/accounts'), '_blank');
                            setActiveNavTab('dashboard');
                          }}
                          style={{
                            padding: '10px 24px',
                            fontSize: '14px',
                            fontWeight: '800',
                            borderRadius: '10px',
                            display: 'flex',
                            alignItems: 'center',
                            gap: '8px',
                            background: '#0d9488',
                            borderColor: '#0f766e',
                          }}
                        >
                          🚀 فتح منظومة الحسابات في صفحة منفصلة
                        </button>
                        <button
                          type="button"
                          className="btn btn-secondary"
                          onClick={() => setActiveNavTab('dashboard')}
                          style={{ padding: '10px 18px', fontSize: '13px', borderRadius: '10px' }}
                        >
                          العودة للوحة التحكم
                        </button>
                      </div>
                    </div>
                  )}

                  {/* 20. Fingerprint Kiosk Mode System */}
                  {activeNavTab === 'kiosk' && (
                    <div style={{
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      justifyContent: 'center',
                      minHeight: '65vh',
                      padding: '40px 20px',
                      textAlign: 'center',
                      background: 'var(--surface, #ffffff)',
                      borderRadius: '16px',
                      border: '1px solid var(--border, #e2e8f0)',
                      boxShadow: '0 4px 20px rgba(0,0,0,0.05)',
                      maxWidth: '680px',
                      margin: '30px auto',
                    }}>
                      <div style={{
                        width: '64px',
                        height: '64px',
                        borderRadius: '16px',
                        background: 'linear-gradient(135deg, #10b981 0%, #059669 100%)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        fontSize: '32px',
                        marginBottom: '16px',
                        boxShadow: '0 8px 16px rgba(16, 185, 129, 0.25)',
                      }}>
                        📱
                      </div>
                      <h2 style={{ fontSize: '20px', fontWeight: '900', color: 'var(--text, #0f172a)', margin: '0 0 8px' }}>
                        شاشة كشك البصمة السريعة (Kiosk Mode)
                      </h2>
                      <p style={{ fontSize: '13px', color: 'var(--muted, #64748b)', maxWidth: '480px', lineHeight: '1.6', margin: '0 0 20px' }}>
                        تعمل شاشة كشك البصمة في صفحة مستقلة كاملة مخصصة للموظفين لتسجيل الحضور والانصراف بالوجه واليد، مع بقاء لوحة تحكم الإدارة قيد العمل في صفحتك الحالية دون مقاطعة.
                      </p>
                      <div style={{ display: 'flex', gap: '10px' }}>
                        <button
                          type="button"
                          className="btn btn-primary"
                          onClick={() => {
                            const link = document.createElement('a');
                            link.href = getPublicSystemUrl('/kiosk');
                            link.target = '_blank';
                            link.rel = 'noopener noreferrer';
                            document.body.appendChild(link);
                            link.click();
                            document.body.removeChild(link);
                            setActiveNavTab('dashboard');
                          }}
                          style={{
                            padding: '10px 24px',
                            fontSize: '14px',
                            fontWeight: '800',
                            borderRadius: '10px',
                            display: 'flex',
                            alignItems: 'center',
                            gap: '8px',
                            background: '#10b981',
                            borderColor: '#059669',
                          }}
                        >
                          🚀 فتح كشك البصمة في صفحة جديدة ↗
                        </button>
                        <button
                          type="button"
                          className="btn btn-secondary"
                          onClick={() => setActiveNavTab('dashboard')}
                          style={{ padding: '10px 18px', fontSize: '13px', borderRadius: '10px' }}
                        >
                          العودة للوحة التحكم
                        </button>
                      </div>
                    </div>
                  )}

                  {/* 21. OutStock Handling System (نظام النواقص والمشتريات) */}
                  {activeNavTab === 'outstock' && (
                    <ErrorBoundary fallbackTitle="حدث خطأ في نظام نواقص الأدوية والطلبات">
                      <Suspense fallback={<RouteSkeletonSelector system="outstock" />}>
                        {authRole === 'admin' && !((() => {
                          try {
                            return localStorage.getItem('app_auth_role') === 'owner' ||
                              localStorage.getItem('app_owner_authenticated') === 'true' ||
                              sessionStorage.getItem('app_owner_authenticated') === 'true' ||
                              sessionStorage.getItem('app_outstock_owner_unlocked') === 'true';
                          } catch {
                            return false;
                          }
                        })()) ? (
                          <OutstockOwnerGate
                            orgSettings={state?.orgSettings}
                            onUnlocked={() => {
                              setOutstockUnlockedEpoch(Date.now());
                            }}
                            onCancel={() => {
                              setActiveNavTab('dashboard');
                            }}
                            showToast={showToast}
                          />
                        ) : (
                          <OutstockSystemView
                            key={`${outstockUnlockedEpoch}_${currentBranch?.id || currentBranch?.code || 'default'}_${authRole}`}
                            initialRole={
                              authRole === 'owner' ? 'outstock_owner' :
                                (authRole === 'outstock_procurement_manager' || authRole === 'procurement_manager' || currentEmpUser?.role === 'procurement_manager' || currentEmpUser?.unifiedAccess?.permissions?.outstockHandling?.role === 'procurement_manager') ? 'procurement_manager' :
                                  (authRole === 'outstock_cosmetics_officer' || currentEmpUser?.role === 'cosmetics_officer' || currentEmpUser?.unifiedAccess?.permissions?.outstockHandling?.role === 'cosmetics_officer') ? 'cosmetics_officer' :
                                    (authRole === 'outstock_procurement_officer' || currentEmpUser?.role === 'procurement_officer' || currentEmpUser?.unifiedAccess?.permissions?.outstockHandling?.role === 'procurement_team') ? 'procurement_officer' :
                                      authRole === 'branch' ? 'outstock_pharmacy' :
                                        (typeof authRole === 'string' && authRole.startsWith('outstock_')) ? authRole : 'outstock_owner'
                            }
                            currentBranch={
                              (() => {
                                const outUser = getOutstockCurrentUser(currentEmpUser, isOwnerSimulating);
                                return (outUser?.allBranchesAccess || outUser?.role === 'procurement_manager')
                                  ? { id: 'all', name: 'كافة الفروع' }
                                  : currentBranch;
                              })()
                            }
                            currentUser={getOutstockCurrentUser(currentEmpUser, isOwnerSimulating)}
                            orgSettings={state?.orgSettings}
                            onOpenWorkspaceSwitcher={() => {
                              const targetUser = currentEmpUser || getOutstockCurrentUser(currentEmpUser, isOwnerSimulating);
                              window.dispatchEvent(new CustomEvent('app:open-workspace-switcher', { detail: { user: targetUser } }));
                            }}
                            isOwnerSimulating={isOwnerSimulating}
                            onLogout={handleLogout}
                            themeMode={themeMode}
                            toggleTheme={toggleTheme}
                            showToast={showToast}
                          />
                        )}
                      </Suspense>
                    </ErrorBoundary>
                  )}

                  {/* 22. Sovereign Owner Access & Brand Identity (صلاحيات الموظفين وهوية النظام السيادية) */}
                  {activeNavTab === 'owner-permissions' && (
                    <ErrorBoundary fallbackTitle="حدث خطأ في عرض صلاحيات الموظفين وهوية النظام">
                      <Suspense fallback={<RouteSkeletonSelector system="permissions" />}>
                        <OwnerAccessAndIdentityModule
                          state={sanitizedState}
                          setState={setState}
                          saveState={saveState}
                          currentRole={authRole}
                          showToast={showToast}
                          themeMode={themeMode}
                          onNavigateTab={setActiveNavTab}
                        />
                      </Suspense>
                    </ErrorBoundary>
                  )}

                  {/* Fallback for Unknown Tab */}
                  {![
                    'dashboard',
                    'employees',
                    'branches',
                    'attendance',
                    'electronic-attendance',
                    'roster',
                    'requests',
                    'leaves-tracking',
                    'payroll',
                    'adjustments-module',
                    'admin-directives',
                    'branch-directives',
                    'branch-whatsapp',
                    'financial-reports',
                    'whatsapp-center',
                    'bylaws',
                    'evaluations',
                    'loans-meds',
                    'income-expenses',
                    'pharmacy-archive',
                    'accounts',
                    'permissions-management',
                    'settings',
                    'notifications',
                    'approval-rules',
                    'approvals',
                    'resignation',
                    'kiosk',
                    'outstock',
                    'owner-permissions'
                  ].includes(activeNavTab) && (
                      <div style={{
                        background: 'var(--surface)',
                        border: '1px solid var(--border)',
                        borderRadius: '16px',
                        padding: '40px 24px',
                        textAlign: 'center',
                        fontFamily: "'Tajawal', 'Cairo', sans-serif"
                      }}>
                        <div style={{ fontSize: '48px', marginBottom: '12px' }}>📊</div>
                        <h3 style={{ margin: '0 0 8px', color: 'var(--text)', fontSize: '20px', fontWeight: '800' }}>
                          القسم غير معرّف أو تم نقله
                        </h3>
                        <p style={{ color: 'var(--muted)', fontSize: '14px', margin: '0 0 20px' }}>
                          القسم المطلوب ({activeNavTab}) غير متوفر حالياً. يمكنك العودة إلى لوحة التحكم الرئيسية.
                        </p>
                        <button
                          type="button"
                          className="btn btn-start"
                          onClick={() => setActiveNavTab('dashboard')}
                          style={{ padding: '10px 24px', fontSize: '14px', fontWeight: 'bold' }}
                        >
                          🏠 الانتقال إلى لوحة التحكم الرئيسية
                        </button>
                      </div>
                    )}
                </Suspense>
              </ErrorBoundary>
            )}
          </DesktopLayout>
        )
      )}

      {/* 🌟 بوابة قيادة المالك للتبديل بين المنظومات الأربعة وبوابات المحاكاة الميدانية */}
      <OwnerCommandLaunchpadModal
        isOpen={showOwnerLaunchpad}
        onClose={handleCancelOwnerLaunchpad}
        onSelectSystem={handleSelectOwnerSystem}
        ownerName={ownerDisplayName}
        brandIdentity={getEffectiveBrandIdentity(state?.orgSettings)}
        isGateMode={isOwnerLoginGateActive}
        branches={state?.branches || []}
        employees={state?.employees || []}
      />

      {/* 🌟 محول مسارات العمل الموحد للموظف متعدد الصلاحيات */}
      <UnifiedWorkspaceSwitcherModal
        isOpen={showWorkspaceSwitcher}
        onClose={() => setShowWorkspaceSwitcher(false)}
        employeeName={(switcherUser || currentEmpUser)?.name || ''}
        unifiedAccess={resolveEmployeeUnifiedAccess(switcherUser || currentEmpUser, state?.orgSettings)}
        branches={state?.branches || []}
        onSelectWorkspace={handleSelectWorkspace}
      />

      {/* ── System Temporary Lock Overlay (Scroll Lock) ── */}
      {isSystemLocked && authRole && authRole !== 'none' && (
        <SystemLockScreen
          authRole={authRole}
          currentBranch={currentBranch}
          currentEmpUser={currentEmpUser}
          state={state}
          onUnlock={() => {
            setIsSystemLocked(false);
            try {
              localStorage.removeItem('app_system_locked');
              sessionStorage.removeItem('app_system_locked');
            } catch { }
          }}
          onLogout={() => {
            setIsSystemLocked(false);
            try {
              localStorage.removeItem('app_system_locked');
              sessionStorage.removeItem('app_system_locked');
            } catch { }
            handleLogout();
          }}
          themeMode={themeMode}
        />
      )}

      {/* ── Sandbox Mode Floating Pill Indicator ── */}
      {sandboxBypassedScreens.global && (
        <div style={{
          position: 'fixed',
          bottom: '22px',
          left: '24px',
          zIndex: 999999,
          background: 'linear-gradient(135deg, rgba(15, 23, 42, 0.95), rgba(30, 41, 59, 0.95))',
          backdropFilter: 'blur(12px)',
          WebkitBackdropFilter: 'blur(12px)',
          color: '#f59e0b',
          padding: '8px 16px',
          borderRadius: '999px',
          fontSize: '0.82rem',
          fontWeight: '700',
          display: 'flex',
          alignItems: 'center',
          gap: '10px',
          boxShadow: '0 10px 30px rgba(0,0,0,0.35)',
          border: '1.5px solid rgba(245, 158, 11, 0.45)',
          direction: 'rtl'
        }}>
          <span style={{ display: 'inline-block', width: '8px', height: '8px', borderRadius: '50%', background: '#10b981', boxShadow: '0 0 8px #10b981' }} />
          <span>🧪 وضع تجربة المطور (Sandbox) مفعل</span>
          <button
            onClick={() => {
              sessionStorage.removeItem('sandbox_bypass_global');
              setSandboxBypassedScreens({});
              window.location.reload();
            }}
            style={{
              background: 'rgba(245, 158, 11, 0.2)',
              border: '1px solid rgba(245, 158, 11, 0.3)',
              color: '#fef3c7',
              borderRadius: '6px',
              padding: '3px 9px',
              cursor: 'pointer',
              fontSize: '0.75rem',
              fontWeight: '700'
            }}
          >
            إنهاء الفحص
          </button>
        </div>
      )}
    </div>
  );
}
