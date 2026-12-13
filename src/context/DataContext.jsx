import React, { createContext, useContext, useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  STORAGE_KEY,
  apiSaveSettingsSlice
} from '../utils/apiClient';
import {
  nowTimeStr,
  normalizeState,
  isEmployeeActive,
  isEmployeeInPayrollCycle
} from '../utils/formatters';
import {
  getRealTodayStr
} from '../utils/timeEngine';
import {
  getActivePayrollMonth,
  getCycleDateRange,
  reconcileCycleTerminatedBranches
} from '../utils/periodEngine';
import {
  smartSaveState,
  smartLoadState,
  loadLocalStateFast,
  saveStateLocally,
  clearLocalDatabase,
  syncNow,
  fetchLiveAttendanceSnapshot,
  mergeLiveAttendanceIntoState
} from '../utils/offlineSync';
import {
  smartMergeStates
} from '../utils/stateMerger';
import {
  saveAutoBackupOnModification
} from '../utils/backupHelper';
import {
  DEFAULT_JOBS
} from '../utils/jobsHelper';
import {
  syncAllEmployeesPermissionsAndLateness
} from '../utils/latePenaltyEngine';
import { pruneStateForPayrollCycle } from '../utils/payrollPartitionEngine';
import { useAuth } from './AuthContext';
import { useRealtimeSync } from '../hooks/useRealtimeSync';
import {
  initSyncEngine,
  subscribeToSyncEngine,
  enqueueNewRequest,
  enqueueRequestDecision,
  pullDeltaSync,
  processOutbox
} from '../utils/syncEngine';
import {
  getAllLocalRequests,
  putRequestsBatch
} from '../utils/localDatabase';
import { isRequestMutationProtected } from '../utils/requestDecisionDispatcher';
import { emitEntityChange, subscribeToPunchRecorded, subscribeToBatchPunches, joinSyncRoom } from '../utils/socketClient';
import { listenToLocalKioskPunches } from '../utils/kioskOutbox';
import { checkAndAutoSettleExpiredPayrollLoans } from '../utils/loansEngine';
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
import {
  buildPayrollIndexes,
  computeEmployeeAbsenceDaysPure,
  computeEmployeeSummaryPure
} from '../utils/payrollSummaryEngine';

/**
 * كاشف التغييرات الذرية فائق السرعة
 * يستخرج الكيان المعدل فقط لبثه عبر WebSockets في أقل من 5 مللي ثانية
 */
function detectEntityDeltas(prevState, nextState) {
  const deltas = [];
  if (!prevState || !nextState) return deltas;

  try {
    // 1. الموظفون
    if (prevState.employees !== nextState.employees) {
      const prevList = Array.isArray(prevState.employees) ? prevState.employees : [];
      const nextList = Array.isArray(nextState.employees) ? nextState.employees : [];
      const prevMap = new Map(prevList.map((e) => [String(e.id || e.code), e]));
      const nextMap = new Map(nextList.map((e) => [String(e.id || e.code), e]));

      for (const [id, nextItem] of nextMap.entries()) {
        const prevItem = prevMap.get(id);
        if (!prevItem) {
          deltas.push({ entityType: 'employee', entityId: id, data: nextItem, action: 'create' });
        } else if (prevItem !== nextItem && (prevItem.updatedAt !== nextItem.updatedAt || JSON.stringify(prevItem) !== JSON.stringify(nextItem))) {
          deltas.push({ entityType: 'employee', entityId: id, data: nextItem, action: 'update' });
        }
      }

      for (const [id] of prevMap.entries()) {
        if (!nextMap.has(id)) {
          deltas.push({ entityType: 'employee', entityId: id, action: 'delete' });
        }
      }
    }

    // 2. الورديات
    if (prevState.shifts !== nextState.shifts) {
      const prevShifts = Array.isArray(prevState.shifts) ? prevState.shifts : [];
      const nextShifts = Array.isArray(nextState.shifts) ? nextState.shifts : [];
      if (nextShifts.length > prevShifts.length && nextShifts[0]) {
        deltas.push({ entityType: 'shift', entityId: nextShifts[0].id, data: nextShifts[0], action: 'create' });
      } else {
        // فحص مناعي سريع O(N) لكافة الورديات لاكتشاف أي تعديل مهما كان موقع الوردية في المصفوفة
        let foundDiff = false;
        const maxLen = Math.max(prevShifts.length, nextShifts.length);
        for (let i = 0; i < maxLen; i++) {
          const nextS = nextShifts[i];
          const prevS = prevShifts[i];
          if (nextS !== prevS) {
            deltas.push({ entityType: 'shift', entityId: String(nextS?.id || prevS?.id || 'all'), data: nextS, action: 'update' });
            foundDiff = true;
            break;
          }
        }
        if (!foundDiff && prevShifts !== nextShifts) {
          deltas.push({ entityType: 'shift', entityId: 'all', action: 'update' });
        }
      }
    }

    // 3. الورديات النشطة (تُبث فقط عند وجود فرق فعلي بالبيانات وليس مجرد تغير مرجع الكائن)
    if (prevState.activeShifts !== nextState.activeShifts && JSON.stringify(prevState.activeShifts || {}) !== JSON.stringify(nextState.activeShifts || {})) {
      deltas.push({ entityType: 'activeShifts', entityId: 'all', data: nextState.activeShifts, action: 'update' });
    }

    // 4. المكافآت والخصومات
    if (prevState.adjustments !== nextState.adjustments) {
      const prevAdj = Array.isArray(prevState.adjustments) ? prevState.adjustments : [];
      const nextAdj = Array.isArray(nextState.adjustments) ? nextState.adjustments : [];
      if (nextAdj.length > prevAdj.length && nextAdj[0]) {
        deltas.push({ entityType: 'adjustment', entityId: nextAdj[0].id, data: nextAdj[0], action: 'create' });
      } else {
        deltas.push({ entityType: 'adjustment', entityId: 'all', data: nextAdj, action: 'update' });
      }
    }

    // 5. الجداول
    if (prevState.rosters !== nextState.rosters) {
      deltas.push({ entityType: 'roster', entityId: 'active', data: nextState.rosters, action: 'update' });
    }

    // 6. الفروع
    if (prevState.branches !== nextState.branches) {
      deltas.push({ entityType: 'branches', entityId: 'all', data: nextState.branches, action: 'update' });
    }

    // 7. اللائحة والإعدادات وقواعد الموافقات
    if (prevState.approvalRules !== nextState.approvalRules) {
      deltas.push({ entityType: 'approvalRules', entityId: 'all', data: nextState.approvalRules, action: 'update' });
    }
    if (prevState.bylaws !== nextState.bylaws) {
      deltas.push({ entityType: 'bylaws', entityId: 'bylaws', data: nextState.bylaws, action: 'update' });
    }
    if (prevState.orgSettings !== nextState.orgSettings) {
      deltas.push({ entityType: 'orgSettings', entityId: 'orgSettings', data: nextState.orgSettings, action: 'update' });
    }

    // 8. الطلبات والإجازات والسلف وتظلمات الجزاءات (Instant Delta Broadcast < 5ms)
    if (prevState.requests !== nextState.requests) {
      const prevReqs = Array.isArray(prevState.requests) ? prevState.requests : [];
      const nextReqs = Array.isArray(nextState.requests) ? nextState.requests : [];
      const prevMap = new Map(prevReqs.map(r => [String(r.id), r]));
      const nextMap = new Map(nextReqs.map(r => [String(r.id), r]));
      for (const nextR of nextReqs) {
        if (!nextR) continue;
        const id = String(nextR.id);
        const prevR = prevMap.get(id);
        if (!prevR) {
          deltas.push({ entityType: 'request', entityId: id, data: nextR, action: 'create' });
        } else if (
          prevR.status !== nextR.status ||
          prevR.adminApproved !== nextR.adminApproved ||
          prevR.branchApproved !== nextR.branchApproved ||
          prevR.approvedAt !== nextR.approvedAt ||
          prevR.rejectedAt !== nextR.rejectedAt ||
          prevR.updatedAt !== nextR.updatedAt
        ) {
          deltas.push({ entityType: 'request', entityId: id, data: nextR, action: 'update' });
        }
      }
      for (const [id] of prevMap.entries()) {
        if (!nextMap.has(id)) {
          deltas.push({ entityType: 'request', entityId: id, action: 'delete' });
        }
      }
    }
    if (prevState.leaveRequests !== nextState.leaveRequests) {
      deltas.push({ entityType: 'leaveRequests', entityId: 'all', data: nextState.leaveRequests, action: 'update' });
    }
    if (prevState.loans !== nextState.loans) {
      deltas.push({ entityType: 'loans', entityId: 'all', data: nextState.loans, action: 'update' });
    }
    if (prevState._deletedIds !== nextState._deletedIds) {
      deltas.push({ entityType: '_deletedIds', entityId: 'all', data: nextState._deletedIds, action: 'update' });
    }
    if (prevState.lateIncidents !== nextState.lateIncidents) {
      deltas.push({ entityType: 'lateIncidents', entityId: 'all', data: nextState.lateIncidents, action: 'update' });
    }
    // 9. قرارات الانتداب والنقل بين الفروع (Zero Rebound Secondments Deltas)
    if (prevState.secondments !== nextState.secondments) {
      const prevSecs = Array.isArray(prevState.secondments) ? prevState.secondments : [];
      const nextSecs = Array.isArray(nextState.secondments) ? nextState.secondments : [];
      const prevMap = new Map(prevSecs.map((s) => [String(s.id), s]));
      const nextMap = new Map(nextSecs.map((s) => [String(s.id), s]));

      for (const nextS of nextSecs) {
        if (!nextS) continue;
        const id = String(nextS.id);
        const prevS = prevMap.get(id);
        if (!prevS) {
          deltas.push({ entityType: 'secondments', entityId: id, data: nextS, action: 'create' });
        } else if (
          prevS.status !== nextS.status ||
          prevS.endDate !== nextS.endDate ||
          prevS.updatedAt !== nextS.updatedAt ||
          JSON.stringify(prevS) !== JSON.stringify(nextS)
        ) {
          deltas.push({ entityType: 'secondments', entityId: id, data: nextS, action: 'update' });
        }
      }

      for (const [id] of prevMap.entries()) {
        if (!nextMap.has(id)) {
          deltas.push({ entityType: 'secondments', entityId: id, action: 'delete' });
        }
      }
    }
  } catch (err) {
    console.warn('[detectEntityDeltas Warn]:', err);
  }

  return deltas;
}

const DataContext = createContext(null);

export function DataProvider({ children, showToast = () => { } }) {
  const {
    authRole,
    setAuthRole,
    currentBranch,
    setCurrentBranch,
    currentEmpUser,
    setCurrentEmpUser,
    setIsAdminLoggedIn,
    handleLogout,
    validateSessionAgainstData
  } = useAuth();

  // Core Data State with Default Settings
  const [state, setState] = useState({
    orgSettings: {
      orgName: 'نظام إدارة الصيدليات',
      logoUrl: '',
      ownerUsername: 'saif',
      ownerPassword: (() => {
        try {
          return localStorage.getItem('pharmacy_owner_password') || '181013';
        } catch { return '181013'; }
      })(),
      adminUsername: 'admin',
      adminPassword: '123',
      ownerModificationLocks: (() => {
        const defaultLocks = {
          lockEditSalary: false,
          lockEditAllowances: false,
          lockApproveLoans: false,
          lockDirectBonusDeduction: false,
          lockEditCutoffRules: false,
          lockDeleteEmployee: true,
          lockTerminateEmployee: false,
          lockSuspendBiometric: false,
          lockDeleteShifts: true,
          lockEditPastShifts: false,
          lockManualShiftEntry: false,
          lockManageBranches: false,
          lockManageJobs: false,
          lockEditSystemPermissions: false,
          lockApproveRequests: false,
          lockApproveLeaves: false,
          lockApprovePermissions: false,
          lockApproveDisciplinaryPenalties: false,
          lockApproveShiftSwaps: false,
          lockApproveRosters: false,
          lockApproveManualPunches: false,
          lockApproveResignations: false,
          lockApproveBonuses: false,
          lockApproveComplaints: false,
          lockRejectRequests: false,
          lockDeleteRequests: false,
          lockEditEvaluations: false,
          lockDeletePenalties: false,
          lockFactoryReset: true,
          lockRestoreBackup: true,
          lockChangeAdminCredentials: true,
          lockEditOrgSettings: false
        };
        try {
          if (typeof localStorage !== 'undefined') {
            const saved = localStorage.getItem('pharmacy-owner-locks');
            if (saved) return { ...defaultLocks, ...JSON.parse(saved) };
          }
        } catch { }
        return defaultLocks;
      })(),
      payrollPayoutStartDay: (() => {
        try {
          const v = localStorage.getItem('payroll_payout_start_day');
          return v !== null ? parseInt(v, 10) : 21;
        } catch { return 21; }
      })(),
      payrollPayoutEndDay: (() => {
        try {
          const v = localStorage.getItem('payroll_payout_end_day');
          return v !== null ? parseInt(v, 10) : 20;
        } catch { return 20; }
      })(),
      payrollPayoutDay: (() => {
        try {
          const v = localStorage.getItem('payroll_payout_end_day');
          return v !== null ? parseInt(v, 10) : 20;
        } catch { return 20; }
      })(),
      gmailConfig: (() => {
        const defaultCfg = {
          enabled: true,
          userEmail: '',
          appPassword: '',
          targetAdminEmail: '',
          serviceUrl: '',
          sendOnRequest: true,
          sendOnDecision: true,
          sendOnLateness: true,
          sendOnPenalty: true,
          sendDailyDigest: true
        };
        try {
          if (typeof localStorage !== 'undefined') {
            const saved = localStorage.getItem('pharmacy_gmail_config');
            if (saved) return { ...defaultCfg, ...JSON.parse(saved) };
          }
        } catch { }
        return defaultCfg;
      })()
    },
    jobs: DEFAULT_JOBS,
    branches: [],
    employees: [],
    bylaws: {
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
    },
    approvalRules: [
      {
        id: 'rule_leave_over_3_days',
        requestType: 'long_leave',
        name: 'طلبات الإجازة أكثر من ثلاث أيام في الشهر (سنوية أو بدون أجر)',
        typeLabel: 'طلبات الإجازة أكثر من ثلاث أيام في الشهر (سنوية أو بدون أجر)',
        reqBranch: false,
        reqAdmin: true,
        requiresBranchManager: false,
        requiresSuperAdmin: true,
        autoExecuteOnBoth: false
      },
      {
        id: 'rule_loan',
        requestType: 'loan',
        name: 'طلبات السلف الشهرية والتعليمات والآجل',
        typeLabel: 'طلبات السلف الشهرية والتعليمات والآجل',
        reqBranch: false,
        reqAdmin: true,
        requiresBranchManager: false,
        requiresSuperAdmin: true,
        autoExecuteOnBoth: false
      },
      {
        id: 'rule_meds',
        requestType: 'credit_medicine',
        name: 'طلبات سحب الأدوية بالآجل',
        typeLabel: 'طلبات سحب الأدوية بالآجل',
        reqBranch: false,
        reqAdmin: true,
        requiresBranchManager: false,
        requiresSuperAdmin: true,
        autoExecuteOnBoth: false
      },
      {
        id: 'rule_leave',
        requestType: 'leave',
        name: 'طلبات الإجازات (سنوية / مرضي / عارضة <= 3 أيام)',
        typeLabel: 'طلبات الإجازات (سنوية / مرضي / عارضة <= 3 أيام)',
        reqBranch: true,
        reqAdmin: true,
        requiresBranchManager: true,
        requiresSuperAdmin: true,
        autoExecuteOnBoth: true
      },
      {
        id: 'rule_swap',
        requestType: 'swap',
        name: 'طلبات تبديل الشفتات والورديات',
        typeLabel: 'طلبات تبديل الشفتات والورديات',
        reqBranch: true,
        reqAdmin: true,
        requiresBranchManager: true,
        requiresSuperAdmin: true,
        autoExecuteOnBoth: true
      },
      {
        id: 'rule_roster_edit',
        requestType: 'roster_update',
        name: 'طلبات تعديل الجدول الشهري والورديات والراحات',
        typeLabel: 'طلبات تعديل الجدول الشهري والورديات والراحات',
        reqBranch: true,
        reqAdmin: true,
        requiresBranchManager: true,
        requiresSuperAdmin: true,
        autoExecuteOnBoth: true
      },
      {
        id: 'rule_permission',
        requestType: 'permission',
        name: 'طلبات أذونات وتأخيرات الموظفين',
        typeLabel: 'طلبات أذونات وتأخيرات الموظفين',
        reqBranch: true,
        reqAdmin: true,
        requiresBranchManager: true,
        requiresSuperAdmin: true,
        autoExecuteOnBoth: true
      },
      {
        id: 'rule_bonus',
        requestType: 'bonus',
        name: 'طلبات المكافآت والحوافز',
        typeLabel: 'طلبات المكافآت والحوافز',
        reqBranch: true,
        reqAdmin: true,
        requiresBranchManager: true,
        requiresSuperAdmin: true,
        autoExecuteOnBoth: true
      },
      {
        id: 'rule_biometric_verification',
        requestType: 'biometric_verification',
        name: 'طلبات اعتماد الحضور بالصورة (عند تعذر بصمة الوجه/اليد)',
        typeLabel: 'طلبات اعتماد الحضور بالصورة (عند تعذر بصمة الوجه/اليد)',
        reqBranch: true,
        reqAdmin: true,
        requiresBranchManager: true,
        requiresSuperAdmin: true,
        autoExecuteOnBoth: true
      },
      {
        id: 'rule_biometric_registration',
        requestType: 'biometric_registration',
        name: 'طلبات اعتماد تسجيل بصمة جديدة ذاتياً',
        typeLabel: 'طلبات اعتماد تسجيل بصمة جديدة ذاتياً',
        reqBranch: false,
        reqAdmin: true,
        requiresBranchManager: false,
        requiresSuperAdmin: true,
        autoExecuteOnBoth: true
      },
      {
        id: 'rule_biometric_reset',
        requestType: 'biometric_reset',
        name: 'طلبات إعادة تسجيل ومسح البصمة الإلكترونية',
        typeLabel: 'طلبات إعادة تسجيل ومسح البصمة الإلكترونية',
        reqBranch: false,
        reqAdmin: true,
        requiresBranchManager: false,
        requiresSuperAdmin: true,
        autoExecuteOnBoth: true
      },
      {
        id: 'rule_forgotten_break',
        requestType: 'forgotten_break',
        name: 'طلبات تأكيد وتعديل ساعات نسيان بصمة البريك',
        typeLabel: 'نسيان بصمة بريك',
        reqBranch: true,
        reqAdmin: true,
        requiresBranchManager: true,
        requiresSuperAdmin: true,
        autoExecuteOnBoth: true
      }
    ],
    shifts: [],
    activeShifts: {},
    adjustments: [],
    requests: [],
    resignationRequests: [],
    evaluations: [],
    employeeNotes: [],
    loans: [],
    ipRestrictions: { enabled: false, allowedIps: [] },
    authorizedDevices: [],
    branchDirectives: [],
    adminDirectives: [],
    branchSales: [],
    branchSalesTargets: {},
    branchSalesSettings: {
      allowBranchManagersEntry: false,
      topN: 3
    }
  });

  const [isLoading, setIsLoading] = useState(true);
  const [isSyncing, setIsSyncing] = useState(false);
  const isSyncingWatchdogRef = useRef(null);

  // صمام أمان زمني هندسي: يضمن عدم بقاء الأيقونة زرقاء لأكثر من 6 ثوانٍ تحت أي ظرف
  const startSyncing = useCallback(() => {
    setIsSyncing(true);
    if (isSyncingWatchdogRef.current) clearTimeout(isSyncingWatchdogRef.current);
    isSyncingWatchdogRef.current = setTimeout(() => {
      setIsSyncing(false);
    }, 6000);
  }, []);

  const stopSyncing = useCallback(() => {
    if (isSyncingWatchdogRef.current) clearTimeout(isSyncingWatchdogRef.current);
    setIsSyncing(false);
  }, []);

  const [lastSyncTime, setLastSyncTime] = useState('الآن');
  const [isOffline, setIsOffline] = useState(!navigator.onLine);
  const [pendingSyncCount, setPendingSyncCount] = useState(0);

  const authRoleRef = useRef(authRole);
  authRoleRef.current = authRole;
  const currentEmpUserRef = useRef(currentEmpUser);
  currentEmpUserRef.current = currentEmpUser;
  const currentBranchRef = useRef(currentBranch);
  currentBranchRef.current = currentBranch;

  // Sync active user session with fresh database data safely without triggering re-render loops
  const syncSessionWithFreshData = useCallback((freshState) => {
    try {
      const activeRole = authRoleRef.current;
      const activeEmp = currentEmpUserRef.current;
      const activeBranch = currentBranchRef.current;

      if (activeRole === 'employee' && activeEmp) {
        const freshEmp = (freshState.employees || []).find(
          (e) => String(e.id) === String(activeEmp.id) || (activeEmp.code && String(e.code) === String(activeEmp.code))
        );
        if (freshEmp) {
          const oldJson = JSON.stringify(activeEmp);
          const newJson = JSON.stringify(freshEmp);
          if (oldJson !== newJson) {
            setCurrentEmpUser(freshEmp);
            localStorage.setItem('app_current_emp_user', newJson);
          }
        }
      } else if (activeRole === 'branch' && activeBranch) {
        const freshBranch = (freshState.branches || []).find(
          (b) => String(b.id) === String(activeBranch.id)
        );
        if (freshBranch) {
          const oldJson = JSON.stringify(activeBranch);
          const newJson = JSON.stringify(freshBranch);
          if (oldJson !== newJson) {
            setCurrentBranch(freshBranch);
            localStorage.setItem('app_current_branch', newJson);
          }
        }
      }
    } catch { }
  }, [setCurrentEmpUser, setCurrentBranch]);

  // Initial Load (Fast Local Cache -> Cloud Sync) - MUST RUN ONCE ON MOUNT
  useEffect(() => {
    let isMounted = true;
    const isIsolatedSystemRoute =
      typeof window !== 'undefined' &&
      (window.location.pathname.startsWith('/developer') || window.location.pathname.startsWith('/register')) &&
      localStorage.getItem('app_is_impersonating') !== 'true';

    if (isIsolatedSystemRoute) {
      window.__hrInitialSyncInProgress = false;
      setIsLoading(false);
      return () => {
        isMounted = false;
      };
    }

    if (typeof window !== 'undefined') {
      window.__hrInitialSyncInProgress = true;
    }

    loadLocalStateFast().then((cachedData) => {
      if (cachedData && isMounted) {
        const normalizedCached = normalizeState(cachedData);
        // ⚡ عرض الكاش المحلي فورياً دون حجز الخيط الرئيسي بمزامنة التأخيرات المتزامنة
        setState(normalizedCached);
        syncSessionWithFreshData(normalizedCached);
        setIsLoading(false);
      }
    }).catch(() => { });

    // 🚀 جلب فوري بالتوازي للقطة الحضور الحي الخفيفة (< 25KB) لظهور بصمات الموظفين خلال < 300ms قبل اكتمال الحالة الكاملة
    if (typeof navigator === 'undefined' || navigator.onLine !== false) {
      fetchLiveAttendanceSnapshot('', { timeout: 6000, isBackground: true }).then((liveSnap) => {
        if (liveSnap && liveSnap.success && isMounted) {
          setState((prev) => {
            const next = mergeLiveAttendanceIntoState(prev, liveSnap);
            saveStateLocally(next).catch(() => { });
            return next;
          });
          setLastSyncTime(nowTimeStr());
        }
      }).catch(() => { });
    }

    const safetyTimer = setTimeout(() => {
      if (isMounted) setIsLoading(false);
    }, 10000);

    smartLoadState().then(({ data }) => {
      if (!isMounted) return;
      setIsLoading(false);
      if (!data) return;

      const normalized = normalizeState(data);

      // Check Factory Reset or Session Invalidation Epoch
      const currentKnownResetToken = localStorage.getItem('last_known_reset_token') || '';
      const currentKnownEpoch = localStorage.getItem('last_known_session_epoch') || '0';
      const serverEpoch = String(normalized?.orgSettings?.sessionInvalidationEpoch || '0');

      if (serverEpoch !== '0' && (!currentKnownEpoch || currentKnownEpoch === '0')) {
        try { localStorage.setItem('last_known_session_epoch', serverEpoch); } catch { }
      }
      if (normalized._systemResetToken && !currentKnownResetToken) {
        try { localStorage.setItem('last_known_reset_token', normalized._systemResetToken); } catch { }
      }

      const effectiveKnownResetToken = localStorage.getItem('last_known_reset_token') || '';
      const effectiveKnownEpoch = localStorage.getItem('last_known_session_epoch') || '0';

      const isResetTriggered = (normalized._systemResetToken && effectiveKnownResetToken && normalized._systemResetToken !== effectiveKnownResetToken) ||
        (serverEpoch !== '0' && effectiveKnownEpoch !== '0' && serverEpoch !== effectiveKnownEpoch);

      if (isResetTriggered) {
        if (normalized._systemResetToken) localStorage.setItem('last_known_reset_token', normalized._systemResetToken);
        if (serverEpoch !== '0') localStorage.setItem('last_known_session_epoch', serverEpoch);
        localStorage.removeItem('app_auth_role');
        localStorage.removeItem('app_current_emp_user');
        localStorage.removeItem('app_current_branch');
        localStorage.removeItem('app_is_admin');
        localStorage.removeItem('app_active_nav_tab');
        localStorage.removeItem('app_active_sub_tab');
        localStorage.removeItem('app_owner_authenticated');
        sessionStorage.clear();
        clearLocalDatabase().catch(() => { });
        setAuthRole('none');
        setIsAdminLoggedIn(false);
        setCurrentEmpUser(null);
        setCurrentBranch(null);
        setState(normalized);
        return;
      }

      // التحقق من صلاحية الجلسات ومطابقتها لأحدث بيانات واعتمادات عند تحميل البيانات
      if (validateSessionAgainstData) {
        validateSessionAgainstData(normalized);
      }

      const activeRole = localStorage.getItem('app_auth_role') || authRoleRef.current;
      const activeEmp = currentEmpUserRef.current;
      const activeBranch = currentBranchRef.current;

      if (activeRole === 'owner') {
        const myOwnerPass = localStorage.getItem('app_owner_password_snapshot');
        const myOwnerUser = String(localStorage.getItem('app_owner_username_snapshot') || '').trim().toLowerCase();
        const myOwnerVer = Number(localStorage.getItem('app_owner_session_version') || 0);

        const systemOwners = Array.isArray(normalized?.orgSettings?.systemOwners) ? normalized.orgSettings.systemOwners : [];
        const matchedOwner = systemOwners.find(o => o && String(o.username || '').trim().toLowerCase() === myOwnerUser);

        if (matchedOwner && matchedOwner.isActive === false) {
          if (handleLogout) handleLogout();
          else {
            localStorage.removeItem('app_auth_role');
            localStorage.removeItem('app_owner_authenticated');
            setAuthRole('none');
            setIsAdminLoggedIn(false);
          }
          return;
        }

        const srvOwnerPass = matchedOwner
          ? matchedOwner.password
          : (normalized?.orgSettings?.ownerPassword || '181013');

        const srvOwnerVer = Number(
          (matchedOwner?.sessionVersion !== undefined
            ? matchedOwner.sessionVersion
            : normalized?.orgSettings?.ownerSessionVersion) || 0
        );

        if (myOwnerVer === 0 && srvOwnerVer > 0) {
          try { localStorage.setItem('app_owner_session_version', String(srvOwnerVer)); } catch { }
        } else if (
          (myOwnerPass && srvOwnerPass && myOwnerPass !== srvOwnerPass) ||
          (myOwnerVer > 0 && srvOwnerVer > 0 && srvOwnerVer > myOwnerVer)
        ) {
          const isStillValidPassword =
            myOwnerPass === (normalized?.orgSettings?.ownerPassword || '181013') ||
            systemOwners.some(o => o && o.isActive !== false && String(o.username || '').trim().toLowerCase() === myOwnerUser && o.password === myOwnerPass);

          const isVersionStale = myOwnerVer > 0 && srvOwnerVer > 0 && srvOwnerVer > myOwnerVer;

          if (!isStillValidPassword || isVersionStale) {
            if (handleLogout) handleLogout();
            else {
              localStorage.removeItem('app_auth_role');
              localStorage.removeItem('app_owner_authenticated');
              setAuthRole('none');
              setIsAdminLoggedIn(false);
            }
          }
        }
      } else if (activeRole === 'admin') {
        const myAdminPass = localStorage.getItem('app_admin_password_snapshot');
        const myAdminVer = Number(localStorage.getItem('app_admin_session_version') || 0);
        const srvAdminPass = normalized?.orgSettings?.adminPassword || normalized?.orgSettings?.adminPass;
        const srvAdminVer = Number(normalized?.orgSettings?.adminSessionVersion || 0);
        if (myAdminVer === 0 && srvAdminVer > 0) {
          try { localStorage.setItem('app_admin_session_version', String(srvAdminVer)); } catch { }
        } else if ((myAdminPass && srvAdminPass && myAdminPass !== srvAdminPass) ||
          (myAdminVer > 0 && srvAdminVer > 0 && srvAdminVer > myAdminVer)) {
          if (handleLogout) handleLogout();
          else {
            localStorage.removeItem('app_auth_role');
            localStorage.removeItem('app_is_admin');
            setAuthRole('none');
            setIsAdminLoggedIn(false);
          }
        }
      } else if (activeRole === 'employee' && activeEmp) {
        const liveEmp = (normalized.employees || []).find(e => String(e.id) === String(activeEmp.id) || String(e.code) === String(activeEmp.code));
        const myEmpPass = localStorage.getItem('app_emp_password_snapshot');
        const myEmpVer = Number(localStorage.getItem('app_emp_session_version') || 0);
        if (liveEmp) {
          const srvEmpVer = Number(liveEmp.sessionVersion || 0);
          if (myEmpVer === 0 && srvEmpVer > 0) {
            try { localStorage.setItem('app_emp_session_version', String(srvEmpVer)); } catch { }
          } else if ((myEmpPass && liveEmp.password && myEmpPass !== liveEmp.password) ||
            (myEmpVer > 0 && srvEmpVer > 0 && srvEmpVer > myEmpVer)) {
            if (handleLogout) handleLogout();
            else {
              localStorage.removeItem('app_auth_role');
              localStorage.removeItem('app_current_emp_user');
              setAuthRole('none');
              setCurrentEmpUser(null);
            }
          }
        }
      } else if (activeRole === 'branch' && activeBranch) {
        const liveBranch = (normalized.branches || []).find(b => String(b.id) === String(activeBranch.id) || String(b.branchCode) === String(activeBranch.branchCode));
        const myBranchPass = localStorage.getItem('app_branch_password_snapshot');
        const myBranchVer = Number(localStorage.getItem('app_branch_session_version') || 0);
        if (liveBranch) {
          const srvBranchVer = Number(liveBranch.sessionVersion || 0);
          if (myBranchVer === 0 && srvBranchVer > 0) {
            try { localStorage.setItem('app_branch_session_version', String(srvBranchVer)); } catch { }
          } else if ((myBranchPass && liveBranch.password && myBranchPass !== liveBranch.password) ||
            (myBranchVer > 0 && srvBranchVer > 0 && srvBranchVer > myBranchVer)) {
            if (handleLogout) handleLogout();
            else {
              localStorage.removeItem('app_auth_role');
              localStorage.removeItem('app_current_branch');
              setAuthRole('none');
              setCurrentBranch(null);
            }
          }
        }
      }

      const isKioskPath = typeof window !== 'undefined' && window.location.pathname.startsWith('/kiosk');

      if (isKioskPath) {
        // ⚡ المسار الفوري للكشك: عرض البيانات فورياً وبثبات مطلق
        // إعفاء تام للكشك من تسويات السلف وفحص ترحيل الفروع لتوفير 100% من المعالج ومنع أي إعادة رسم مفاجئة
        setState((prev) => {
          const mergedQuick = normalizeState(smartMergeStates(prev, normalized));
          saveStateLocally(mergedQuick).catch(() => { });
          return mergedQuick;
        });
        setLastSyncTime(nowTimeStr());
        syncSessionWithFreshData(normalized);

        // ترقية وتغذية متجر IndexedDB بالطلبات السابقة تلقائياً لدعم العمل دون اتصال
        if (Array.isArray(normalized.requests) && normalized.requests.length > 0) {
          putRequestsBatch(normalized.requests).catch(() => { });
        }
        return;
      }

      // ⚡ تشغيل مزامنة الأذونات والتأخيرات في خيط خلفي معزول (Zero Boot UI Blocking)
      const effectiveData = checkAndAutoSettleExpiredPayrollLoans(normalized);
      const effectiveStateObj = effectiveData.shouldUpdate ? effectiveData.nextState : normalized;

      const rolloverSlices = {};
      if (effectiveData.shouldUpdate) {
        rolloverSlices.loans = effectiveStateObj.loans;
        rolloverSlices.requests = effectiveStateObj.requests;
        rolloverSlices.orgSettings = effectiveStateObj.orgSettings;
      }

      // 🔄 فحص وترحيل الفروع المنتهية وتثبيتها فور انقضاء دورتها الشهرية
      const { updatedEmployees: rolledOverEmployees, hasChanges: branchesRolledOver } = reconcileCycleTerminatedBranches(effectiveStateObj.employees || [], effectiveStateObj.orgSettings || {});
      if (branchesRolledOver) {
        effectiveStateObj.employees = rolledOverEmployees;
        rolloverSlices.employees = rolledOverEmployees;
      }

      if (Object.keys(rolloverSlices).length > 0) {
        apiSaveSettingsSlice(rolloverSlices).catch(err => console.warn('[DataContext] Rollover batch slice error:', err));
      }

      setState((prev) => {
        const mergedFinal = normalizeState(smartMergeStates(prev, effectiveStateObj));
        saveStateLocally(mergedFinal).catch(() => { });
        return mergedFinal;
      });
      setLastSyncTime(nowTimeStr());
      syncSessionWithFreshData(effectiveStateObj);

      // 🚀 ترحيل syncAllEmployeesPermissionsAndLateness إلى Web Worker خلفي مع الحفاظ الكامل على الورديات والوقائع التاريخية خارج الدورة
      const mergeCycleShifts = (prevShifts = [], updatedCycleShifts = []) => {
        if (!Array.isArray(updatedCycleShifts) || updatedCycleShifts.length === 0) return prevShifts;
        const updatedMap = new Map();
        for (const s of updatedCycleShifts) {
          if (s && s.id) updatedMap.set(String(s.id), s);
        }
        const merged = (prevShifts || []).map((s) => (s && s.id && updatedMap.has(String(s.id)) ? updatedMap.get(String(s.id)) : s));
        const seen = new Set(merged.filter((s) => s && s.id).map((s) => String(s.id)));
        for (const s of updatedCycleShifts) {
          if (s && s.id && !seen.has(String(s.id))) {
            merged.push(s);
            seen.add(String(s.id));
          }
        }
        return merged;
      };

      const mergeCycleIncidents = (prevIncidents = [], updatedCycleIncidents = [], cycleWindow = null) => {
        if (!Array.isArray(updatedCycleIncidents)) return prevIncidents;
        if (!cycleWindow?.winStart || !cycleWindow?.winEnd) {
          return updatedCycleIncidents.length > 0 ? updatedCycleIncidents : prevIncidents;
        }
        const { winStart, winEnd } = cycleWindow;
        const historical = (prevIncidents || []).filter((inc) => {
          if (!inc || !inc.date) return false;
          const d = String(inc.date).slice(0, 10);
          return d < winStart || d > winEnd;
        });
        const updatedIds = new Set(updatedCycleIncidents.filter((i) => i && i.id).map((i) => String(i.id)));
        return [...updatedCycleIncidents, ...historical.filter((i) => !updatedIds.has(String(i.id)))];
      };

      const runDeferredLatenessWorker = () => {
        if (!isMounted) return;
        const activeMonthStr = getActivePayrollMonth(effectiveStateObj.orgSettings || {});
        if (typeof Worker !== 'undefined') {
          try {
            const lWorker = new Worker(new URL('../workers/latenessSync.worker.js', import.meta.url), { type: 'module' });
            const lJobId = Date.now();
            const prunedSnapshot = pruneStateForPayrollCycle(effectiveStateObj, activeMonthStr);
            const activeRange = getPayrollCutoffRange(activeMonthStr);
            const cycleWindow = activeRange?.startDate && activeRange?.endDate
              ? {
                winStart: new Date(new Date(activeRange.startDate).getTime() - 2 * 86400000).toISOString().slice(0, 10),
                winEnd: new Date(new Date(activeRange.endDate).getTime() + 2 * 86400000).toISOString().slice(0, 10)
              }
              : null;

            lWorker.onmessage = (ev) => {
              const msg = ev?.data;
              if (isMounted && msg?.type === 'done' && msg.jobId === lJobId) {
                setState((prev) => ({
                  ...prev,
                  lateIncidents: mergeCycleIncidents(prev.lateIncidents, msg.lateIncidents, cycleWindow),
                  shifts: mergeCycleShifts(prev.shifts, msg.shifts)
                }));
              }
              try { lWorker.terminate(); } catch { }
            };
            lWorker.onerror = () => {
              try { lWorker.terminate(); } catch { }
            };
            lWorker.postMessage({
              jobId: lJobId,
              stateSnapshot: prunedSnapshot
            });
            return;
          } catch { }
        }
        const idleRun = () => {
          if (!isMounted) return;
          const synced = syncAllEmployeesPermissionsAndLateness(effectiveStateObj);
          setState((prev) => ({
            ...prev,
            lateIncidents: mergeCycleIncidents(prev.lateIncidents, synced.lateIncidents, null),
            shifts: mergeCycleShifts(prev.shifts, synced.shifts)
          }));
        };
        if (typeof requestIdleCallback === 'function') requestIdleCallback(idleRun, { timeout: 2000 });
        else setTimeout(idleRun, 150);
      };
      setTimeout(runDeferredLatenessWorker, 30);

      // ترقية وتغذية متجر IndexedDB بالطلبات السابقة تلقائياً لدعم العمل دون اتصال
      if (Array.isArray(normalized.requests) && normalized.requests.length > 0) {
        putRequestsBatch(normalized.requests).catch(() => { });
      }

      // دمج أي طلبات محلية تم إنشاؤها أوفلاين في الـ State مع حماية كاملة ضد المحذوفات
      getAllLocalRequests().then((localReqs) => {
        if (localReqs && localReqs.length > 0) {
          setState((prev) => {
            const rawSnap = localStorage.getItem('app_deleted_ids_snapshot');
            const snapList = rawSnap ? JSON.parse(rawSnap) : [];
            const deletedSet = new Set([...(prev._deletedIds || []), ...snapList]);
            const clearedTime = Math.max(
              prev._requestsClearedAt ? new Date(prev._requestsClearedAt).getTime() : 0,
              localStorage.getItem('app_requests_cleared_at') ? new Date(localStorage.getItem('app_requests_cleared_at')).getTime() : 0
            );

            const isReqDeleted = (r) => {
              if (!r || !r.id) return true;
              const idStr = String(r.id);
              const rawId = idStr.replace(/^(req_|leave_|swap_|res_|loan_|notif_)/, '');
              if (deletedSet.has(idStr) || deletedSet.has(rawId) || deletedSet.has(`req_${rawId}`) || deletedSet.has(`leave_${rawId}`) || deletedSet.has(`swap_${rawId}`) || deletedSet.has(`loan_${rawId}`)) {
                return true;
              }
              if (clearedTime > 0) {
                const rTime = new Date(r.createdAt || r.date || r.timestamp || 0).getTime();
                if (rTime > 0 && rTime < clearedTime) return true;
              }
              return false;
            };

            const map = new Map((prev.requests || []).filter((r) => !isReqDeleted(r)).map((r) => [String(r.id), r]));
            const toUpdateInDb = [];
            localReqs.forEach((lr) => {
              if (lr && lr.id && !isReqDeleted(lr)) {
                const idStr = String(lr.id);
                const srv = map.get(idStr);
                if (srv) {
                  // السيرفر هو المصدر الموثوق للحالات النهائية (approved, rejected, cancelled, completed)
                  const isSrvFinal = srv.status === 'approved' || srv.status === 'rejected' || srv.status === 'completed' || srv.status === 'cancelled' || srv.adminApproved || srv.branchApproved;
                  const isLrFinal = lr.status === 'approved' || lr.status === 'rejected' || lr.status === 'completed' || lr.status === 'cancelled';

                  if (isSrvFinal) {
                    // السيرفر معتمد أو مرفوض أو به اعتماد، نعتمد بيانات السيرفر ونحدث IndexedDB
                    toUpdateInDb.push({ ...lr, ...srv });
                    map.set(idStr, { ...lr, ...srv });
                  } else if (isLrFinal) {
                    map.set(idStr, { ...srv, ...lr });
                  } else {
                    // كلاهما معلق - ندمج مع إعطاء الأولوية للبيانات القادمة من السيرفر
                    map.set(idStr, { ...lr, ...srv });
                  }
                } else {
                  // طلب محلي غير موجود بالسيرفر: يقبل فقط إذا كان تم إنشاؤه محلياً أو بحاجة للمزامنة
                  if (lr._isLocal || lr._offline || lr.sync_status === 'pending') {
                    map.set(idStr, lr);
                  }
                }
              }
            });
            if (toUpdateInDb.length > 0) {
              putRequestsBatch(toUpdateInDb).catch(() => { });
            }
            return { ...prev, requests: Array.from(map.values()) };
          });
        }
      }).catch(() => { });
    }).catch((err) => {
      if (isMounted) setIsLoading(false);
      console.error('Load error:', err);
    }).finally(() => {
      if (typeof window !== 'undefined') {
        window.__hrInitialSyncInProgress = false;
        window.dispatchEvent(new CustomEvent('hr:initial-sync-complete'));
      }
    });

    return () => {
      isMounted = false;
      clearTimeout(safetyTimer);
    };
  }, []);

  // Unify Document Title and Dynamic Favicon
  useEffect(() => {
    const orgName = state.orgSettings?.orgName;
    if (orgName) {
      document.title = `${orgName} — منظومة إدارة الموارد البشرية`;
    }
    const logoUrl = state.orgSettings?.logoUrl;
    if (logoUrl) {
      let link = document.querySelector("link[rel~='icon']");
      if (!link) {
        link = document.createElement('link');
        link.rel = 'icon';
        document.getElementsByTagName('head')[0].appendChild(link);
      }
      link.href = logoUrl;
    }
  }, [state.orgSettings?.orgName, state.orgSettings?.logoUrl]);

  // تفعيل محرك المزامنة التزايدية الذكي والـ Transactional Outbox
  useEffect(() => {
    initSyncEngine(() => currentBranch?.id);

    const unsubscribe = subscribeToSyncEngine((event) => {
      if (!event) return;

      if (event.type === 'REQUEST_CREATED_OPTIMISTIC' || event.type === 'CROSS_TAB_REQUEST_SYNC') {
        setState((prev) => {
          const existing = prev.requests || [];
          const idx = existing.findIndex((r) => r && String(r.id) === String(event.request.id));
          if (idx >= 0) {
            const updated = [...existing];
            updated[idx] = { ...updated[idx], ...event.request };
            return { ...prev, requests: updated };
          }
          return { ...prev, requests: [event.request, ...existing] };
        });
      } else if (event.type === 'REQUEST_UPDATED_OPTIMISTIC' || event.type === 'REQUEST_SENT_CONFIRMED') {
        setState((prev) => ({
          ...prev,
          requests: (prev.requests || []).map((r) =>
            r && String(r.id) === String(event.request.id) ? { ...r, ...event.request } : r
          )
        }));
      } else if (event.type === 'DELTA_CHANGES_APPLIED') {
        // تحديث تزايدي فائق الخفة (< 2KB) تم تطبيقه على IndexedDB مع التحقق من المحذوفات
        getAllLocalRequests().then((localReqs) => {
          setState((prev) => {
            const rawSnap = localStorage.getItem('app_deleted_ids_snapshot');
            const snapList = rawSnap ? JSON.parse(rawSnap) : [];
            const deletedSet = new Set([...(prev._deletedIds || []), ...snapList]);
            const clearedTime = Math.max(
              prev._requestsClearedAt ? new Date(prev._requestsClearedAt).getTime() : 0,
              localStorage.getItem('app_requests_cleared_at') ? new Date(localStorage.getItem('app_requests_cleared_at')).getTime() : 0
            );

            const isReqDeleted = (r) => {
              if (!r || !r.id) return true;
              const idStr = String(r.id);
              const rawId = idStr.replace(/^(req_|leave_|swap_|res_|loan_|notif_)/, '');
              if (deletedSet.has(idStr) || deletedSet.has(rawId) || deletedSet.has(`req_${rawId}`) || deletedSet.has(`leave_${rawId}`) || deletedSet.has(`swap_${rawId}`) || deletedSet.has(`loan_${rawId}`)) {
                return true;
              }
              if (clearedTime > 0) {
                const rTime = new Date(r.createdAt || r.date || r.timestamp || 0).getTime();
                if (rTime > 0 && rTime < clearedTime) return true;
              }
              return false;
            };

            const map = new Map((prev.requests || []).filter((r) => !isReqDeleted(r)).map((r) => [String(r.id), r]));
            const TERMINAL_STATUSES = new Set(['approved', 'rejected', 'paid', 'partial', 'cancelled', 'waived', 'completed', 'modified', 'overridden']);

            (localReqs || []).forEach((lr) => {
              if (lr && lr.id && !isReqDeleted(lr)) {
                const idStr = String(lr.id);
                const current = map.get(idStr);
                if (current) {
                  if (isRequestMutationProtected(idStr, lr)) {
                    map.set(idStr, current);
                    return;
                  }
                  const curRev = Number(current.decisionRevision || 0);
                  const lrRev = Number(lr.decisionRevision || 0);
                  if (curRev > lrRev) {
                    map.set(idStr, current);
                    return;
                  }
                  const curStatus = String(current.status || '').toLowerCase();
                  const lrStatus = String(lr.status || '').toLowerCase();
                  // إذا كان الطلب في الحالة الحالية معتمداً أو مرفوضاً، والوارد معلقاً، لا يتم الرجوع للحالة المعلقة أبداً
                  if (TERMINAL_STATUSES.has(curStatus) && !TERMINAL_STATUSES.has(lrStatus)) {
                    map.set(idStr, {
                      ...lr,
                      ...current,
                      status: current.status,
                      adminApproved: current.adminApproved,
                      branchApproved: current.branchApproved ?? lr.branchApproved,
                      branchDecision: current.branchDecision ?? lr.branchDecision
                    });
                    return;
                  }
                  // حماية قرار مدير الفرع إذا كان معتمداً حالياً لمنع مسحه بالمزامنة التزايدية
                  if (current.branchApproved && !lr.branchApproved) {
                    lr.branchApproved = true;
                    lr.branchDecision = current.branchDecision || 'approved';
                    lr.branchApprovedAt = current.branchApprovedAt || lr.branchApprovedAt;
                  }
                  if (current.branchRejected && !lr.branchRejected) {
                    lr.branchRejected = true;
                    lr.branchDecision = current.branchDecision || 'rejected';
                    lr.branchRejectedAt = current.branchRejectedAt || lr.branchRejectedAt;
                  }
                }
                map.set(idStr, { ...(current || {}), ...lr });
              }
            });
            return { ...prev, requests: Array.from(map.values()) };
          });
        }).catch(() => { });
      }
    });

    return unsubscribe;
  }, [currentBranch]);

  // ══════════════════════════════════════════════════════════════════════
  // 🚀 استماع أحداث البصمات الذرية الفورية من نقطة الاتصال /api/punches/record
  // يضمن ظهور بصمة الكشك فوراً (< 30ms) في لوحة الإدارة والكشاكش الأخرى
  // ══════════════════════════════════════════════════════════════════════
  useEffect(() => {
    const unsubscribePunch = subscribeToPunchRecorded((punchPayload) => {
      if (!punchPayload || !punchPayload.employeeId) return;
      const { employeeId, actionType, activeShifts: remoteActiveShifts, shiftRecord, time } = punchPayload;

      setState((prev) => {
        const prevActiveShifts = { ...(prev.activeShifts || {}) };
        const empIdStr = String(employeeId);

        // العثور على الموظف للوصول لكوده ومعرفه الفعلي
        const emp = (prev.employees || []).find(e =>
          String(e.id) === empIdStr || (e.code && String(e.code) === empIdStr)
        );
        const actualEmpId = emp?.id ? String(emp.id) : empIdStr;
        const empCode = emp?.code ? String(emp.code) : '';

        if (actionType === 'check_in' || actionType === 'start_shift' || actionType === 'check_in_restored') {
          if (remoteActiveShifts && typeof remoteActiveShifts === 'object') {
            const remoteShift = remoteActiveShifts[employeeId] || remoteActiveShifts[empIdStr] || (empCode && remoteActiveShifts[empCode]);
            if (remoteShift) {
              prevActiveShifts[employeeId] = remoteShift;
              prevActiveShifts[empIdStr] = remoteShift;
              if (actualEmpId) prevActiveShifts[actualEmpId] = remoteShift;
              if (empCode) prevActiveShifts[empCode] = remoteShift;
            }
          }

          let updatedShifts = [...(prev.shifts || [])];
          if (shiftRecord && shiftRecord.id) {
            const sIdx = updatedShifts.findIndex(s => s && s.id === shiftRecord.id);
            if (sIdx >= 0) {
              updatedShifts[sIdx] = { ...updatedShifts[sIdx], ...shiftRecord };
            } else {
              updatedShifts = [shiftRecord, ...updatedShifts];
            }
          }

          const cleanedEnded = (prev._endedShiftEmpIds || []).filter(id => {
            const idStr = String(id);
            return idStr !== employeeId && idStr !== empIdStr && idStr !== actualEmpId && idStr !== empCode;
          });

          return {
            ...prev,
            activeShifts: prevActiveShifts,
            shifts: updatedShifts,
            _endedShiftEmpIds: cleanedEnded
          };
        } else if (actionType === 'check_out' || actionType === 'stop_shift') {
          // حذف الوردية من الذاكرة المحلية فوراً بكافة المفاتيح الممكنة
          delete prevActiveShifts[employeeId];
          delete prevActiveShifts[empIdStr];
          if (actualEmpId) delete prevActiveShifts[actualEmpId];
          if (empCode) delete prevActiveShifts[empCode];

          Object.keys(prevActiveShifts).forEach(k => {
            const s = prevActiveShifts[k];
            if (
              k === employeeId || k === empIdStr || k === actualEmpId || k === empCode ||
              (s && (
                String(s.employeeId) === empIdStr ||
                String(s.employeeId) === actualEmpId ||
                (empCode && (String(s.employeeId) === empCode || String(s.employeeCode) === empCode))
              ))
            ) {
              delete prevActiveShifts[k];
            }
          });

          // تحديث مصفوفة shifts فوراً لإغلاق الوردية دون انتظار دورة المزامنة الكاملة
          let updatedShifts = [...(prev.shifts || [])];
          const isMatch = (s) => {
            if (!s) return false;
            const sId = String(s.employeeId || '');
            const sCode = String(s.employeeCode || '');
            return sId === empIdStr || sId === actualEmpId || (empCode && (sId === empCode || sCode === empCode));
          };

          if (shiftRecord && shiftRecord.id) {
            const idx = updatedShifts.findIndex(s => s.id === shiftRecord.id || (isMatch(s) && (!s.timeOut || s.timeOut === '' || s.timeOut === '—' || s.isLiveActive)));
            if (idx >= 0) {
              updatedShifts[idx] = { ...updatedShifts[idx], ...shiftRecord, isLiveActive: false, status: 'completed' };
            } else {
              updatedShifts = [{ ...shiftRecord, isLiveActive: false, status: 'completed' }, ...updatedShifts];
            }
          } else {
            // إغلاق أي وردية مفتوحة للموظف في الواجهة فوراً
            updatedShifts = updatedShifts.map(s => {
              if (isMatch(s) && (!s.timeOut || s.timeOut === '' || s.timeOut === '—' || s.isLiveActive)) {
                return {
                  ...s,
                  timeOut: time || s.timeOut || new Date().toISOString().slice(11, 16),
                  isLiveActive: false,
                  status: 'completed'
                };
              }
              return s;
            });
          }

          const endedList = Array.from(new Set([
            ...(prev._endedShiftEmpIds || []),
            employeeId,
            empIdStr,
            actualEmpId,
            empCode
          ].filter(Boolean)));

          return {
            ...prev,
            activeShifts: prevActiveShifts,
            shifts: updatedShifts,
            _endedShiftEmpIds: endedList
          };
        } else if (actionType === 'break_start' || actionType === 'pause_shift') {
          // ☕ تحديث حالة الاستراحة والبريك في الذاكرة الحية فورياً
          const punchTime = time || new Date().toISOString().slice(11, 16);
          const punchEpoch = Date.now();
          [employeeId, empIdStr, actualEmpId, empCode].filter(Boolean).forEach(k => {
            if (prevActiveShifts[k]) {
              prevActiveShifts[k] = {
                ...prevActiveShifts[k],
                isPaused: true,
                isOnBreak: true,
                breakStartTime: punchTime,
                pauseStartEpoch: punchEpoch,
                updatedAt: punchEpoch
              };
            }
          });

          let updatedShifts = [...(prev.shifts || [])];
          if (shiftRecord && shiftRecord.id) {
            const sIdx = updatedShifts.findIndex(s => s && s.id === shiftRecord.id);
            if (sIdx >= 0) {
              updatedShifts[sIdx] = { ...updatedShifts[sIdx], ...shiftRecord, isPaused: true, isOnBreak: true, breakStartTime: punchTime };
            } else {
              updatedShifts = [{ ...shiftRecord, isPaused: true, isOnBreak: true, breakStartTime: punchTime }, ...updatedShifts];
            }
          } else {
            const isMatch = (s) => {
              if (!s) return false;
              const sId = String(s.employeeId || '');
              const sCode = String(s.employeeCode || '');
              return sId === empIdStr || sId === actualEmpId || (empCode && (sId === empCode || sCode === empCode));
            };
            updatedShifts = updatedShifts.map(s => {
              if (isMatch(s) && (!s.timeOut || s.timeOut === '' || s.timeOut === '—' || s.isLiveActive)) {
                return { ...s, isPaused: true, isOnBreak: true, breakStartTime: punchTime };
              }
              return s;
            });
          }

          return {
            ...prev,
            activeShifts: prevActiveShifts,
            shifts: updatedShifts
          };
        } else if (actionType === 'break_end' || actionType === 'resume_shift') {
          // 🟢 إنهاء الاستراحة واستئناف العمل فورياً
          const punchEpoch = Date.now();
          [employeeId, empIdStr, actualEmpId, empCode].filter(Boolean).forEach(k => {
            if (prevActiveShifts[k]) {
              prevActiveShifts[k] = {
                ...prevActiveShifts[k],
                isPaused: false,
                isOnBreak: false,
                breakStartTime: null,
                pauseStartEpoch: null,
                updatedAt: punchEpoch
              };
            }
          });

          let updatedShifts = [...(prev.shifts || [])];
          if (shiftRecord && shiftRecord.id) {
            const sIdx = updatedShifts.findIndex(s => s && s.id === shiftRecord.id);
            if (sIdx >= 0) {
              updatedShifts[sIdx] = { ...updatedShifts[sIdx], ...shiftRecord, isPaused: false, isOnBreak: false, breakStartTime: null };
            }
          } else {
            const isMatch = (s) => {
              if (!s) return false;
              const sId = String(s.employeeId || '');
              const sCode = String(s.employeeCode || '');
              return sId === empIdStr || sId === actualEmpId || (empCode && (sId === empCode || sCode === empCode));
            };
            updatedShifts = updatedShifts.map(s => {
              if (isMatch(s) && (!s.timeOut || s.timeOut === '' || s.timeOut === '—' || s.isLiveActive)) {
                return { ...s, isPaused: false, isOnBreak: false, breakStartTime: null };
              }
              return s;
            });
          }

          return {
            ...prev,
            activeShifts: prevActiveShifts,
            shifts: updatedShifts
          };
        }

        return prev;
      });
    });

    return unsubscribePunch;
  }, []);

  // 🚀 الانضمام التلقائي لغرف المزامنة الموزعة بحسب الفرع والدور والموظف
  useEffect(() => {
    joinSyncRoom({
      role: authRole,
      branchId: currentBranch?.id || null,
      employeeId: currentEmpUser?.id || null
    });
  }, [authRole, currentBranch?.id, currentEmpUser?.id]);

  // 🚀 الاستماع لدفعات البصمات المزامنة والبث المحلي الفوري (0ms Cross-Tab Mesh)
  useEffect(() => {
    const unsubBatch = subscribeToBatchPunches((batchPayload) => {
      if (!batchPayload) return;
      setState((prev) => {
        let prevActive = { ...(prev.activeShifts || {}) };
        let prevShifts = [...(prev.shifts || [])];
        const punches = Array.isArray(batchPayload.punches) ? batchPayload.punches : [];

        for (const p of punches) {
          const empId = String(p.employeeId || '');
          const empCode = p.employeeCode ? String(p.employeeCode) : '';

          if (p.actionType === 'check_out') {
            // حذف الموظف من الورديات النشطة فورياً
            delete prevActive[empId];
            if (empCode) delete prevActive[empCode];
            Object.keys(prevActive).forEach(k => {
              const s = prevActive[k];
              if (k === empId || k === empCode || (s && (String(s.employeeId) === empId || (empCode && String(s.employeeCode) === empCode)))) {
                delete prevActive[k];
              }
            });

            // تحديث سجل الوردية في قائمة الورديات
            if (p.shiftRecord && p.shiftRecord.id) {
              const idx = prevShifts.findIndex(s => s.id === p.shiftRecord.id || ((String(s.employeeId) === empId || (empCode && String(s.employeeCode) === empCode)) && (!s.timeOut || s.timeOut === '' || s.timeOut === '—' || s.isLiveActive)));
              if (idx >= 0) {
                prevShifts[idx] = { ...prevShifts[idx], ...p.shiftRecord, isLiveActive: false, status: 'completed' };
              } else {
                prevShifts = [{ ...p.shiftRecord, isLiveActive: false, status: 'completed' }, ...prevShifts];
              }
            } else {
              prevShifts = prevShifts.map(s => {
                if ((String(s.employeeId) === empId || (empCode && String(s.employeeCode) === empCode)) && (!s.timeOut || s.timeOut === '' || s.timeOut === '—' || s.isLiveActive)) {
                  return { ...s, timeOut: p.time || s.timeOut || new Date().toISOString().slice(11, 16), isLiveActive: false, status: 'completed' };
                }
                return s;
              });
            }
          } else if (p.actionType === 'check_in') {
            if (p.shiftData) {
              prevActive[empId] = p.shiftData;
            }
            if (p.shiftRecord) {
              const exists = prevShifts.some(s => s.id === p.shiftRecord.id);
              if (!exists) {
                prevShifts = [{ ...p.shiftRecord, isLiveActive: true }, ...prevShifts];
              }
            }
          }
        }

        // إذا أرسل السيرفر activeShifts صريحة ندمج فقط الورديات النشطة غير المنتهية
        if (batchPayload.activeShifts && typeof batchPayload.activeShifts === 'object') {
          Object.assign(prevActive, batchPayload.activeShifts);
        }

        return {
          ...prev,
          activeShifts: prevActive,
          shifts: prevShifts
        };
      });
    });

    const unsubLocal = listenToLocalKioskPunches((localPunch) => {
      if (!localPunch || !localPunch.employeeId) return;
      console.log('⚡ [Local Mesh] 0ms punch received across tabs:', localPunch.employeeId, localPunch.actionType);
    });

    return () => {
      unsubBatch();
      unsubLocal();
    };
  }, []);
  // ══════════════════════════════════════════════════════════════════════

  // Real-Time Push Stream & Adaptive Polling Hook
  useRealtimeSync({
    state,
    setState,
    authRole,
    setAuthRole,
    currentBranch,
    setCurrentBranch,
    currentEmpUser,
    setCurrentEmpUser,
    setIsAdminLoggedIn,
    handleLogout,
    validateSessionAgainstData,
    setIsLoading,
    setIsOffline,
    setPendingSyncCount,
    setLastSyncTime,
    showToast
  });

  // Save State with Optimistic UI, WebSocket Atomic Delta Broadcasting, & Auto-Backup
  const saveState = async (updatedState, deltaHint = null, customSlices = null, extraOptions = {}) => {
    let detectedDeltas = [];
    // 1. بث ذري فوري عبر WebSockets لكافة الأجهزة والتبويبات (< 20ms)
    try {
      if (deltaHint && deltaHint.entityType) {
        emitEntityChange(deltaHint);
      } else {
        detectedDeltas = detectEntityDeltas(state, updatedState);
        for (const d of detectedDeltas.slice(0, 5)) {
          emitEntityChange(d);
        }
      }
    } catch (broadcastErr) {
      console.warn('[Sync] Instant delta broadcast error:', broadcastErr);
    }

    // قاموس تحويل أسماء الكيانات الذرية إلى مفاتيح الشرائح في الـ State
    const ENTITY_TO_SLICE = {
      employee: 'employees',
      employees: 'employees',
      shift: 'shifts',
      shifts: 'shifts',
      activeShifts: 'activeShifts',
      adjustment: 'adjustments',
      adjustments: 'adjustments',
      roster: 'rosters',
      rosters: 'rosters',
      branches: 'branches',
      branch: 'branches',
      approvalRules: 'approvalRules',
      bylaws: 'bylaws',
      orgSettings: 'orgSettings',
      request: 'requests',
      requests: 'requests',
      leaveRequests: 'leaveRequests',
      loans: 'loans',
      _deletedIds: '_deletedIds',
      lateIncidents: 'lateIncidents',
      notifications: 'notifications',
      finances: 'finances',
      transactions: 'transactions'
    };

    // استخراج sliceKey أو حزمة شرائح (slices) لتسريع الحفظ السحابي وتفادي إرسال 4.8MB
    let sliceKey = deltaHint?.entityType ? (ENTITY_TO_SLICE[deltaHint.entityType] || deltaHint.entityType) : null;
    let sliceValue = sliceKey && updatedState[sliceKey] !== undefined ? updatedState[sliceKey] : null;
    let slices = null;

    if (customSlices && typeof customSlices === 'object' && Object.keys(customSlices).length > 0) {
      slices = customSlices;
    } else if (deltaHint && typeof deltaHint === 'object' && !deltaHint.entityType && (deltaHint.shifts || deltaHint.lateIncidents || deltaHint.requests || deltaHint.slices)) {
      slices = deltaHint.slices || deltaHint;
    } else if (!sliceKey && detectedDeltas.length > 0) {
      const sliceKeySet = new Set();
      for (const d of detectedDeltas) {
        const mapped = ENTITY_TO_SLICE[d.entityType] || d.entityType;
        if (mapped && updatedState[mapped] !== undefined) {
          sliceKeySet.add(mapped);
        }
      }

      if (sliceKeySet.size === 1) {
        sliceKey = Array.from(sliceKeySet)[0];
        sliceValue = updatedState[sliceKey];
      } else if (sliceKeySet.size > 1 && sliceKeySet.size <= 12) {
        slices = {};
        for (const k of sliceKeySet) {
          slices[k] = updatedState[k];
        }
      }
    }

    const isImmediateSync = Boolean(
      extraOptions?.immediate ||
      extraOptions?.waitForServer ||
      deltaHint?.immediate ||
      deltaHint?.waitForServer
    );
    const keepaliveSync = Boolean(extraOptions?.keepalive || deltaHint?.keepalive || isImmediateSync);

    startSyncing();
    let result = null;
    try {
      result = await smartSaveState(updatedState, {
        sliceKey,
        sliceValue,
        slices,
        waitForServer: Boolean(extraOptions?.waitForServer || deltaHint?.waitForServer),
        immediate: isImmediateSync,
        keepalive: keepaliveSync,
        onSyncSuccess: (finalMerged) => {
          stopSyncing();
          setLastSyncTime(nowTimeStr());
          setPendingSyncCount(0);
        },
        onSyncFail: (msg) => {
          stopSyncing();
          console.error('Database write error:', msg);
          showToast?.('⚠️ تعذر الحفظ في قاعدة البيانات السحابية، تم الحفظ محلياً');
        },
        onQueuedOffline: async () => {
          stopSyncing();
          showToast?.('📴 أنت أوف لاين - تم الحفظ محلياً وسيتم التزامن عند عودة الإنترنت');
        }
      });
    } catch (saveErr) {
      stopSyncing();
      console.warn('[Sync] smartSaveState error:', saveErr);
    }

    // تحديث فوري وسلس لحالة التطبيق بدون أي تجميد
    if (result?.mergedState) {
      setState(result.mergedState);
    } else {
      setState(updatedState);
    }

    // ⚡ استخراج جراحي دقيق لهوية الموظف المستهدف لمنع المسح العشوائي لكاش كافة موظفي الشركة
    let targetId = deltaHint?.employeeId || deltaHint?.entityId || null;

    if (!targetId && detectedDeltas.length > 0) {
      const affectedEmpIds = new Set();
      for (const d of detectedDeltas) {
        const dEmpId = d.data?.employeeId || d.data?.employeeCode;
        if (dEmpId && dEmpId !== 'all') affectedEmpIds.add(String(dEmpId));
      }
      if (affectedEmpIds.size === 1) {
        targetId = Array.from(affectedEmpIds)[0];
      }
    }

    if (!targetId && customSlices && typeof customSlices === 'object') {
      const affectedEmpIds = new Set();
      if (Array.isArray(customSlices.shifts)) {
        for (let i = 0; i < customSlices.shifts.length; i++) {
          const s = customSlices.shifts[i];
          const prevS = state.shifts?.[i];
          if (s !== prevS && s?.employeeId) {
            affectedEmpIds.add(String(s.employeeId));
            if (affectedEmpIds.size > 2) break;
          }
        }
      }
      if (Array.isArray(customSlices.lateIncidents)) {
        for (let i = 0; i < customSlices.lateIncidents.length; i++) {
          const inc = customSlices.lateIncidents[i];
          const prevInc = state.lateIncidents?.[i];
          if (inc !== prevInc && inc?.employeeId) {
            affectedEmpIds.add(String(inc.employeeId));
            if (affectedEmpIds.size > 2) break;
          }
        }
      }
      if (affectedEmpIds.size === 1) {
        targetId = Array.from(affectedEmpIds)[0];
      }
    }

    if (targetId && targetId !== 'all') {
      clearPayrollSummaryCache(targetId);
    } else {
      clearPayrollSummaryCache();
    }

    saveAutoBackupOnModification(result?.mergedState || updatedState, 'تعديل وحفظ بالمنظومة').catch((e) => {
      console.warn('[AutoBackup] Snapshot trigger skipped:', e);
    });

    return result;
  };


  // 🚀 تحديث لحظي خفيف (< 25KB) للورديات الحية وبصمات اليوم على لوحة التحكم
  const refreshLiveAttendanceNow = useCallback(async (targetDate = '') => {
    startSyncing();
    try {
      const snap = await fetchLiveAttendanceSnapshot(targetDate, { timeout: 8000, isBackground: false });
      if (snap && snap.success) {
        setState((prev) => {
          const next = normalizeState(mergeLiveAttendanceIntoState(prev, snap));
          saveStateLocally(next).catch(() => { });
          return next;
        });
        setLastSyncTime(nowTimeStr());
        setIsOffline(false);
        return true;
      }
      return false;
    } catch {
      return false;
    } finally {
      stopSyncing();
    }
  }, [startSyncing, stopSyncing]);

  // Manual Live Sync Trigger with Instant Feedback
  const triggerManualSync = async () => {
    startSyncing();
    try {
      const res = await syncNow((msg) => console.log('[ManualSync]', msg));
      if (res?.success) {
        if (res.mergedState) {
          const normalized = normalizeState(res.mergedState);
          setState(normalized);
        }
        setLastSyncTime(nowTimeStr());
        setPendingSyncCount(0);
        setIsOffline(false);
        showToast('✅ تمت المزامنة اللحظية مع السحابة بنجاح!');
        return true;
      } else {
        if (res?.reason === 'offline') {
          setIsOffline(true);
          showToast('📴 وضع عدم الاتصال - المنظومة تعمل محلياً بكفاءة 100%');
        } else {
          showToast('⚠️ لم تكتمل المزامنة، تم الحفظ والتأمين محلياً');
        }
        return false;
      }
    } catch (e) {
      showToast('⚠️ تعذر إتمام المزامنة: ' + (e?.message || 'خطأ اتصال'));
      return false;
    } finally {
      stopSyncing();
    }
  };

  // بث ذري مباشر لكائن محدد فوراً (< 5ms) عبر WebSockets
  const broadcastEntityChange = useCallback((entityType, entityId, data, action = 'update') => {
    emitEntityChange({ entityType, entityId, data, action });
  }, []);

  // Helper Methods
  const getEmp = useCallback((id) => {
    return (state.employees || []).find((e) => e.id === id || String(e.id) === String(id) || String(e.code) === String(id)) || null;
  }, [state.employees]);

  const getEmpPermission = useCallback((empOrId, permKey) => {
    if ((authRole === 'admin' || authRole === 'owner') && !empOrId) return true;

    let actionName = permKey;
    if (permKey.startsWith('can')) {
      actionName = permKey.slice(3);
    } else if (permKey.startsWith('allow')) {
      actionName = permKey.slice(5);
    }
    const canKey = 'can' + actionName;
    const allowKey = 'allow' + actionName;

    let empId = null;
    let empCode = null;
    let empUsername = null;
    let empObject = null;

    if (typeof empOrId === 'object' && empOrId !== null) {
      empObject = empOrId;
      empId = empOrId.id !== undefined && empOrId.id !== null ? String(empOrId.id) : null;
      empCode = empOrId.code !== undefined && empOrId.code !== null ? String(empOrId.code) : null;
      empUsername = empOrId.username !== undefined && empOrId.username !== null ? String(empOrId.username) : null;
    } else if (empOrId && empOrId !== 'all') {
      empId = String(empOrId);
    }

    const freshEmp = (state.employees || []).find((e) =>
      (empId && (String(e.id) === empId || String(e.code) === empId)) ||
      (empCode && (String(e.id) === empCode || String(e.code) === empCode)) ||
      (empUsername && (String(e.username) === empUsername || String(e.code) === empUsername))
    ) || empObject;

    const targetId = freshEmp?.id !== undefined ? String(freshEmp.id) : empId;
    const targetCode = freshEmp?.code !== undefined ? String(freshEmp.code) : empCode;

    // Helper to check key in a permissions object across all naming variations
    const checkInPermObj = (permObj) => {
      if (!permObj || typeof permObj !== 'object') return undefined;
      if (permObj[canKey] !== undefined) return Boolean(permObj[canKey]);
      if (permObj[allowKey] !== undefined) return Boolean(permObj[allowKey]);
      if (permObj[actionName] !== undefined) return Boolean(permObj[actionName]);
      if (permObj[permKey] !== undefined) return Boolean(permObj[permKey]);
      const lowerKey = actionName.toLowerCase();
      for (const [k, v] of Object.entries(permObj)) {
        const cleanK = k.replace(/^(can|allow)/i, '').toLowerCase();
        if (cleanK === lowerKey && v !== undefined) return Boolean(v);
      }
      return undefined;
    };

    // 1. Employee Specific Overrides in orgSettings.empPermissions (Highest Priority)
    const empOverrides = state.orgSettings?.empPermissions;
    if (empOverrides && typeof empOverrides === 'object') {
      const specificPerms = (targetId && empOverrides[targetId]) ||
        (targetCode && empOverrides[targetCode]);
      const specificVal = checkInPermObj(specificPerms);
      if (specificVal !== undefined) return specificVal;
    }

    // 2. Global Permissions set by Top Management in orgSettings.permissions
    const globalPerms = state.orgSettings?.permissions;
    const globalVal = checkInPermObj(globalPerms);
    if (globalVal !== undefined) return globalVal;

    // 3. Fallback to Employee Object internal permissions (if any specific legacy override)
    const empPerms = freshEmp?.permissions;
    const empVal = checkInPermObj(empPerms);
    if (empVal !== undefined) return empVal;

    // 4. Default Permission Policies
    // Actions that are restricted/disabled by default (require explicit admin grant)
    const defaultFalseActions = ['addadjustment', 'manualshift', 'editshift'];
    const lowerAction = (actionName || '').toLowerCase();
    if (defaultFalseActions.includes(lowerAction)) {
      return false;
    }

    // All standard employee portal viewing and request actions default to true
    return true;
  }, [authRole, state.employees, state.orgSettings]);

  const getPayrollCutoffRange = useCallback((monthStr) => {
    return getCycleDateRange(monthStr, state.orgSettings);
  }, [state.orgSettings]);

  const getAbsenceDaysCount = useCallback((empId, monthStr) => {
    return computeEmployeeAbsenceDaysPure(empId, monthStr, state);
  }, [state]);

  // ⚡ كاش ذري فائق السرعة لنتائج computeEmpSummary وفهارس الدورة (Microsecond Fast-Cache)
  const empSummaryFastCacheRef = useRef(new Map());
  const payrollIndexesCacheRef = useRef({ stateRef: null, map: new Map() });

  const clearPayrollSummaryCache = useCallback((targetEmpId = null, monthStr = null) => {
    if (payrollIndexesCacheRef.current?.map) {
      payrollIndexesCacheRef.current.map.clear();
    }
    if (!empSummaryFastCacheRef.current) return;
    if (!targetEmpId) {
      empSummaryFastCacheRef.current.clear();
    } else {
      const targetStr = String(targetEmpId).trim();
      const emp = getEmp(targetStr);
      const idStr = String(emp?.id || targetStr);
      const codeStr = emp?.code ? String(emp.code) : null;
      for (const key of empSummaryFastCacheRef.current.keys()) {
        const matchId = monthStr
          ? (key.startsWith(`${idStr}|${monthStr}|`) || key.startsWith(`${idStr}_${monthStr}_`))
          : (key.startsWith(`${idStr}|`) || key.startsWith(`${idStr}_`));
        const matchCode = codeStr ? (
          monthStr
            ? (key.startsWith(`${codeStr}|${monthStr}|`) || key.startsWith(`${codeStr}_${monthStr}_`))
            : (key.startsWith(`${codeStr}|`) || key.startsWith(`${codeStr}_`))
        ) : false;
        if (matchId || matchCode) {
          empSummaryFastCacheRef.current.delete(key);
        }
      }
    }
  }, [getEmp]);

  const invalidateEmployeeSummary = useCallback((targetEmpId = null, monthStr = null) => {
    clearPayrollSummaryCache(targetEmpId, monthStr);
  }, [clearPayrollSummaryCache]);

  const computeEmpSummary = useCallback((empId, filterFn, monthStr = null, targetBranchId = null, precomputedIndexes = null, partitionedStateOverride = null) => {
    if (payrollIndexesCacheRef.current.stateRef !== state) {
      payrollIndexesCacheRef.current.stateRef = state;
      payrollIndexesCacheRef.current.map.clear();
      empSummaryFastCacheRef.current.clear();
    }

    let resolvedIndexes = precomputedIndexes;
    if (!resolvedIndexes && !partitionedStateOverride && monthStr && typeof monthStr === 'string' && monthStr.length >= 7) {
      const targetMonth = monthStr.slice(0, 7);
      const cacheKey = `${targetMonth}|${targetBranchId || 'all'}`;
      resolvedIndexes = payrollIndexesCacheRef.current.map.get(cacheKey);
      if (!resolvedIndexes) {
        resolvedIndexes = buildPayrollIndexes(state, targetMonth, { targetBranchId });
        payrollIndexesCacheRef.current.map.set(cacheKey, resolvedIndexes);
      }
    }

    const effectiveState = partitionedStateOverride || resolvedIndexes?.partitionedState || state;
    return computeEmployeeSummaryPure(empId, effectiveState, {
      filterFn,
      monthStr,
      targetBranchId,
      indexes: resolvedIndexes,
      cacheMap: empSummaryFastCacheRef.current
    });
  }, [state]);

  const computeGrandPayroll = useCallback((filterFn, monthStr = null) => {
    const perEmp = {};
    const targetCycleMonth = monthStr || getActivePayrollMonth(state.orgSettings);
    const sharedIdx = buildPayrollIndexes(state, targetCycleMonth);
    const pState = sharedIdx?.partitionedState || state;
    (state.employees || []).forEach((e) => {
      if (!e || !e.id) return;
      if (!isEmployeeActive(e) && !isEmployeeInPayrollCycle(e, targetCycleMonth, null, state.orgSettings)) return;
      perEmp[e.id] = computeEmpSummary(e.id, filterFn, monthStr, null, sharedIdx, pState);
    });

    const totalHours = Object.values(perEmp).reduce((s, e) => s + e.hours, 0);
    const totalBaseEarnings = Object.values(perEmp).reduce((s, e) => s + e.baseEarnings, 0);
    const totalOvertimeHours = Object.values(perEmp).reduce((s, e) => s + (e.approvedOvertimeHours || 0), 0);
    const totalOvertimeEarnings = Object.values(perEmp).reduce((s, e) => s + (e.overtimeEarnings || 0), 0);
    const totalBonus = Object.values(perEmp).reduce((s, e) => s + e.totalBonus, 0);
    const totalAllowances = Object.values(perEmp).reduce((s, e) => s + (e.totalAllowances || 0), 0);
    const totalDailyAllowances = Object.values(perEmp).reduce((s, e) => s + (e.dailyAllowanceTotal || 0), 0);
    const totalDeduction = Object.values(perEmp).reduce((s, e) => s + e.totalDeduction, 0);
    const totalNetSalary = Object.values(perEmp).reduce((s, e) => s + e.netSalary, 0);

    return {
      perEmp,
      totalHours,
      totalBaseEarnings,
      totalOvertimeHours,
      totalOvertimeEarnings,
      totalBonus,
      totalAllowances,
      totalDailyAllowances,
      totalDeduction,
      totalNetSalary
    };
  }, [state.employees, computeEmpSummary]);

  const getAuthoritativeEmployeeRatesFn = useCallback((emp, bId) => getAuthoritativeEmployeeRates(emp, bId, state), [state]);
  const getAuthoritativeScheduledShiftFn = useCallback((empId, dateStr, bId) => getAuthoritativeScheduledShift(empId, dateStr, state, bId), [state]);
  const getAuthoritativeShiftMetricsFn = useCallback((shift, bId) => getAuthoritativeShiftMetrics(shift, state, bId), [state]);
  const calculateAuthoritativeCycleSummaryFn = useCallback((args) => calculateAuthoritativeCycleSummary({ ...args, state }), [state]);
  const generateAuthoritativeAuditDossierFn = useCallback((empId, monthStr) => generateAuthoritativeAuditDossier(empId, monthStr, state), [state]);
  const runPayrollHealthAuditFn = useCallback((targetMonth) => runPayrollHealthAudit(state, targetMonth), [state]);

  const value = useMemo(() => ({
    state,
    setState,
    saveState,
    broadcastEntityChange,
    triggerManualSync,
    refreshLiveAttendanceNow,
    isLoading,
    setIsLoading,
    isSyncing,
    lastSyncTime,
    isOffline,
    pendingSyncCount,
    setPendingSyncCount,
    getEmp,
    getEmpPermission,
    getAbsenceDaysCount,
    getPayrollCutoffRange,
    computeEmpSummary,
    clearPayrollSummaryCache,
    invalidateEmployeeSummary,
    computeGrandPayroll,
    getAuthoritativeEmployeeRates: getAuthoritativeEmployeeRatesFn,
    getAuthoritativeScheduledShift: getAuthoritativeScheduledShiftFn,
    getAuthoritativeShiftMetrics: getAuthoritativeShiftMetricsFn,
    calculateAuthoritativeCycleSummary: calculateAuthoritativeCycleSummaryFn,
    generateAuthoritativeAuditDossier: generateAuthoritativeAuditDossierFn,
    runPayrollHealthAudit: runPayrollHealthAuditFn,
    formatPayrollHealthAlertsForWhatsApp,
    enqueueNewRequest,
    enqueueRequestDecision,
    pullDeltaSync,
    processOutbox
  }), [
    state,
    saveState,
    broadcastEntityChange,
    triggerManualSync,
    refreshLiveAttendanceNow,
    isLoading,
    isSyncing,
    lastSyncTime,
    isOffline,
    pendingSyncCount,
    getEmp,
    getEmpPermission,
    getAbsenceDaysCount,
    getPayrollCutoffRange,
    computeEmpSummary,
    clearPayrollSummaryCache,
    invalidateEmployeeSummary,
    computeGrandPayroll,
    getAuthoritativeEmployeeRatesFn,
    getAuthoritativeScheduledShiftFn,
    getAuthoritativeShiftMetricsFn,
    calculateAuthoritativeCycleSummaryFn,
    generateAuthoritativeAuditDossierFn,
    runPayrollHealthAuditFn
  ]);

  return <DataContext.Provider value={value}>{children}</DataContext.Provider>;
}

export function useData() {
  const context = useContext(DataContext);
  if (!context) {
    throw new Error('useData must be used within a DataProvider');
  }
  return context;
}
