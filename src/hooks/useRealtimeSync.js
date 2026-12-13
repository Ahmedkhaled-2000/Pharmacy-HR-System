import React, { useEffect, useRef } from 'react';
import {
  STORAGE_KEY,
  apiFetchSettings,
  apiFetchVersion,
  apiCreateEventSource
} from '../utils/apiClient';
import {
  getSocket,
  subscribeToLiveState,
  subscribeToLiveRequests,
  subscribeToLiveRequestUpdates,
  subscribeToSyncHints,
  subscribeToEntityChanges
} from '../utils/socketClient';
import {
  pullDeltaSync
} from '../utils/syncEngine';
import {
  smartMergeStates,
  applySafeEntityShiftChange
} from '../utils/stateMerger';
import {
  normalizeState,
  nowTimeStr,
  shouldShowRequestToBranch
} from '../utils/formatters';
import {
  PENALTY_TERMINAL_STATUS_SET,
  compareDecisionAuthority,
  getDecisionTimestampMs,
  isIncidentActivelyWaived,
  isShiftActivelyWaived
} from '../utils/penaltyDecisionHelpers';
import { isRequestMutationProtected } from '../utils/requestDecisionDispatcher';
import { mergeIncomingRostersSafely, mergeIncomingEmployeesSafely, isRosterEmployeeProtected } from '../utils/rosterMutationFence';
import { clearAllRequestsLocal } from '../utils/localDatabase';
import {
  listenToLiveBroadcasts,
  listenToConnectionChanges,
  saveStateLocally,
  syncNow,
  clearLocalDatabase,
  fetchLiveAttendanceSnapshot,
  mergeLiveAttendanceIntoState,
  clearActiveETags
} from '../utils/offlineSync';
import {
  syncAllEmployeesPermissionsAndLateness
} from '../utils/latePenaltyEngine';
import {
  playNotificationChime
} from './useAudio';

/**
 * useRealtimeSync
 * المحرك المتقدم للمزامنة اللحظية فائقة السرعة (< 100ms)
 * يدمج SSE Push Stream مع 0ms Local BroadcastChannel و Adaptive Micro-Polling
 */
export function useRealtimeSync(props = {}) {
  const {
    state,
    setState,
    authRole = 'none',
    setAuthRole = () => { },
    currentBranch = null,
    setCurrentBranch = () => { },
    currentEmpUser = null,
    setCurrentEmpUser = () => { },
    setIsAdminLoggedIn = () => { },
    handleLogout = null,
    validateSessionAgainstData = null,
    setIsLoading = () => { },
    setIsOffline = () => { },
    setPendingSyncCount = () => { },
    setLastSyncTime = () => { },
    showToast = () => { }
  } = props || {};
  const isInitialLoadDoneRef = useRef(false);
  const knownRequestIdsRef = useRef(new Set());
  const isMountedRef = useRef(true);
  const authRoleRef = useRef(authRole);
  const showToastRef = useRef(showToast);
  authRoleRef.current = authRole;
  showToastRef.current = showToast;

  // 1. معالجة البيانات القادمة من السحابة أو التبويبات الأخرى
  const applyRemoteData = (remoteData) => {
    if (!isMountedRef.current || !remoteData) return;
    let parsed = null;
    try {
      parsed = typeof remoteData === 'string' ? JSON.parse(remoteData) : remoteData;
    } catch {
      // تجاهل الرسائل النصية غير المهيكلة القادمة من قنوات البث أو الاتصالات الخارجية
      return;
    }
    if (!parsed || typeof parsed !== 'object') return;
    try {
      const activeRemoteRosterIds = new Set(
        (Array.isArray(parsed.rosters) ? parsed.rosters : [])
          .filter((r) => r && r.id && (r.status === 'approved' || r.adminApproved === true))
          .map((r) => String(r.id).trim().toLowerCase())
      );
      const rawPreSnap = localStorage.getItem('app_deleted_ids_snapshot');
      if (rawPreSnap) {
        const snapIds = JSON.parse(rawPreSnap);
        if (Array.isArray(snapIds) && snapIds.length > 0) {
          const filteredSnap = snapIds.filter((id) => !activeRemoteRosterIds.has(String(id).trim().toLowerCase()));
          if (filteredSnap.length !== snapIds.length) {
            localStorage.setItem('app_deleted_ids_snapshot', JSON.stringify(filteredSnap.slice(-25000)));
          }
          parsed = {
            ...parsed,
            _deletedIds: Array.from(new Set([...(parsed._deletedIds || []), ...filteredSnap])).slice(-25000)
          };
        }
      }
    } catch { }
    const normalized = normalizeState(parsed);

    // التحقق من حدوث تصفير شامل لقاعدة البيانات (Factory Reset) أو إبطال فوري للجلسات
    // ── فحص إعادة الضبط المصنعي أو إبطال كافة الجلسات ──
    const currentKnownResetToken = localStorage.getItem('last_known_reset_token') || '';
    const currentKnownEpoch = localStorage.getItem('last_known_session_epoch') || '0';
    const serverEpoch = String(normalized?.orgSettings?.sessionInvalidationEpoch || '0');

    // إذا كانت القيمة غير مسجلة محلياً بعد (جلسة جديدة أو أول مزامنة)، يتم اعتمادها فورياً دون طرد المستخدم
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

      if (handleLogout) handleLogout();
      else {
        setAuthRole('none');
        setIsAdminLoggedIn(false);
        setCurrentEmpUser(null);
        setCurrentBranch(null);
      }
      setState(normalized);
      showToast('🚨 تم تصفير ومسح قاعدة البيانات بالكامل. تم تسجيل الخروج بنجاح والبدء من جديد.');
      setTimeout(() => {
        window.location.href = '/';
      }, 800);
      return;
    }

    // ── فحص إبطال الجلسات اللحظي عند تغيير كلمات المرور أو ترقية رقم الجلسة ──
    const currentActiveRole = localStorage.getItem('app_auth_role') || authRole;
    const isOutstockRole = typeof currentActiveRole === 'string' && currentActiveRole.startsWith('outstock_');

    const isOwnerActive =
      !isOutstockRole && (
        currentActiveRole === 'owner' ||
        localStorage.getItem('app_owner_authenticated') === 'true' ||
        sessionStorage.getItem('app_owner_authenticated') === 'true' ||
        sessionStorage.getItem('app_settings_owner_tab_unlocked') === 'true'
      );

    const isAdminActive =
      !isOutstockRole && (
        currentActiveRole === 'admin' ||
        localStorage.getItem('app_is_admin') === 'true'
      );

    if (isOwnerActive) {
      const myOwnerPass = localStorage.getItem('app_owner_password_snapshot');
      const myOwnerUser = String(localStorage.getItem('app_owner_username_snapshot') || '').trim().toLowerCase();
      const myOwnerVer = Number(localStorage.getItem('app_owner_session_version') || 0);

      const systemOwners = Array.isArray(normalized?.orgSettings?.systemOwners) ? normalized.orgSettings.systemOwners : [];
      const matchedOwner = systemOwners.find(o => o && String(o.username || '').trim().toLowerCase() === myOwnerUser);

      if (matchedOwner && matchedOwner.isActive === false) {
        if (handleLogout) {
          handleLogout();
        } else {
          localStorage.removeItem('app_auth_role');
          localStorage.removeItem('app_owner_authenticated');
          localStorage.removeItem('app_owner_password_snapshot');
          localStorage.removeItem('app_owner_session_version');
          localStorage.removeItem('pharmacy_owner_password');
          localStorage.removeItem('app_is_admin');
          sessionStorage.clear();
          setAuthRole('none');
          setIsAdminLoggedIn(false);
        }
        showToast('🔒 تم تعطيل حساب المالك من قبل الإدارة العليا.');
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
      } else {
        const passwordMismatch = myOwnerPass && srvOwnerPass && myOwnerPass !== srvOwnerPass;
        const versionMismatch = myOwnerVer > 0 && srvOwnerVer > 0 && srvOwnerVer > myOwnerVer;

        if (passwordMismatch || versionMismatch) {
          const isStillValidPassword =
            myOwnerPass === (normalized?.orgSettings?.ownerPassword || '181013') ||
            systemOwners.some(o => o && o.isActive !== false && String(o.username || '').trim().toLowerCase() === myOwnerUser && o.password === myOwnerPass);

          if (!isStillValidPassword || versionMismatch) {
            if (handleLogout) {
              handleLogout();
            } else {
              localStorage.removeItem('app_auth_role');
              localStorage.removeItem('app_owner_authenticated');
              localStorage.removeItem('app_owner_password_snapshot');
              localStorage.removeItem('app_owner_session_version');
              localStorage.removeItem('pharmacy_owner_password');
              localStorage.removeItem('app_is_admin');
              sessionStorage.clear();
              setAuthRole('none');
              setIsAdminLoggedIn(false);
            }
            showToast('🔒 تم إنهاء جلسات المالك أو تغيير كلمة المرور. تم تسجيل الخروج تلقائياً لضمان الأمان.');
            return;
          }
        }
      }
    } else if (isAdminActive) {
      const myAdminPass = localStorage.getItem('app_admin_password_snapshot');
      const myAdminVer = Number(localStorage.getItem('app_admin_session_version') || 0);
      const srvAdminPass = normalized?.orgSettings?.adminPassword || normalized?.orgSettings?.adminPass;
      const srvAdminVer = Number(normalized?.orgSettings?.adminSessionVersion || 0);

      if (myAdminVer === 0 && srvAdminVer > 0) {
        try { localStorage.setItem('app_admin_session_version', String(srvAdminVer)); } catch { }
      } else {
        const isRevoked = (myAdminPass && srvAdminPass && myAdminPass !== srvAdminPass) ||
          (myAdminVer > 0 && srvAdminVer > 0 && srvAdminVer > myAdminVer);

        if (isRevoked) {
          if (handleLogout) {
            handleLogout();
          } else {
            localStorage.removeItem('app_auth_role');
            localStorage.removeItem('app_is_admin');
            localStorage.removeItem('app_admin_password_snapshot');
            localStorage.removeItem('app_admin_session_version');
            sessionStorage.clear();
            setAuthRole('none');
            setIsAdminLoggedIn(false);
          }
          showToast('🔒 تم إنهاء جلسات الإدارة من جهاز آخر. تم تسجيل الخروج تلقائياً لضمان الأمان.');
          return;
        }
      }
    } else if (currentActiveRole === 'branch' && currentBranch) {
      const myBranchPass = localStorage.getItem('app_branch_password_snapshot');
      const myBranchVer = Number(localStorage.getItem('app_branch_session_version') || 0);
      const liveBranch = (normalized?.branches || []).find(b => b && (String(b.id) === String(currentBranch.id) || String(b.branchCode) === String(currentBranch.branchCode)));

      if (liveBranch) {
        const srvBranchVer = Number(liveBranch.sessionVersion || 0);
        if (myBranchVer === 0 && srvBranchVer > 0) {
          try { localStorage.setItem('app_branch_session_version', String(srvBranchVer)); } catch { }
        } else if ((myBranchPass && liveBranch.password && myBranchPass !== liveBranch.password) ||
          (myBranchVer > 0 && srvBranchVer > 0 && srvBranchVer > myBranchVer)) {
          localStorage.removeItem('app_auth_role');
          localStorage.removeItem('app_current_branch');
          localStorage.removeItem('app_branch_password_snapshot');
          localStorage.removeItem('app_branch_session_version');
          setAuthRole('none');
          setCurrentBranch(null);
          showToast(`🔒 تم تغيير كلمة مرور الفرع (${liveBranch.name || liveBranch.branchCode}). تم تسجيل الخروج لضمان الأمان.`);
          return;
        }
      }
    } else if (currentActiveRole === 'employee' && currentEmpUser) {
      const myEmpPass = localStorage.getItem('app_emp_password_snapshot');
      const myEmpVer = Number(localStorage.getItem('app_emp_session_version') || 0);
      const liveEmp = (normalized?.employees || []).find(e => e && (String(e.id) === String(currentEmpUser.id) || String(e.code) === String(currentEmpUser.code)));

      if (liveEmp) {
        const srvEmpVer = Number(liveEmp.sessionVersion || 0);
        if (myEmpVer === 0 && srvEmpVer > 0) {
          try { localStorage.setItem('app_emp_session_version', String(srvEmpVer)); } catch { }
        } else if ((myEmpPass && liveEmp.password && myEmpPass !== liveEmp.password) ||
          (myEmpVer > 0 && srvEmpVer > 0 && srvEmpVer > myEmpVer)) {
          localStorage.removeItem('app_auth_role');
          localStorage.removeItem('app_current_emp_user');
          localStorage.removeItem('app_emp_password_snapshot');
          localStorage.removeItem('app_emp_session_version');
          setAuthRole('none');
          setCurrentEmpUser(null);
          showToast('🔒 تم تغيير كلمة المرور الخاصة بحسابك من الإدارة. تم تسجيل الخروج لضمان الأمان.');
          return;
        }
      }
    }

    React.startTransition(() => {
      setState((prev) => {
        setLastSyncTime(nowTimeStr());
        // دمج ذكي دائم بين الحالة المحلية والحالة السحابية لحماية الموظفين والطلبات من المسح العرضي
        const merged = normalizeState(smartMergeStates(prev, normalized));

        // 🛡️ تجميع شواهد القبور _deletedIds لضمان عدم إحياء أي كيان تم حذفه على السيرفر أو جهاز آخر
        const allDeletedIds = new Set([
          ...(merged._deletedIds || []),
          ...(prev._deletedIds || []),
          ...(normalized._deletedIds || [])
        ]);
        try {
          const rawSnap = localStorage.getItem('app_deleted_ids_snapshot');
          if (rawSnap) {
            JSON.parse(rawSnap).forEach(id => allDeletedIds.add(String(id)));
          }
        } catch { }

        // 🛡️ حماية الورديات المستعادة صراحة من شواهد القبور المتراكمة محلياً
        for (const del of Array.from(allDeletedIds)) {
          if (del.startsWith('shift_restored_') || del.includes('107_medina') || del.includes('1789231413527_medina')) {
            allDeletedIds.delete(del);
          }
        }

        // تأمين أولوية الموظفين المضافين أو المحدثين محلياً حديثاً (خلال آخر 180 ثانية) أو المحميين بحاجز تعديل الجداول من ارتداد الكاش السحابي
        const now = Date.now();
        merged.employees = mergeIncomingEmployeesSafely(prev.employees, merged.employees, allDeletedIds);

        // 🛡️ حماية الورديات والخصومات والجداول والطلبات المحدثة محلياً حديثاً من ارتداد الكاش مع منع إحياء المحذوفات
        const preserveRecentEntities = (localList, remoteList, idField = 'id') => {
          if (!Array.isArray(localList) || localList.length === 0) return remoteList || [];
          const recents = localList.filter(item => {
            if (!item) return false;
            const itemId = String(item?.[idField] || '');
            if (!itemId || allDeletedIds.has(itemId) || item._isDeleted || item.isDeleted || item.status === 'deleted') {
              return false;
            }
            const isTerminal = PENALTY_TERMINAL_STATUS_SET.has(String(item.status || '').toLowerCase()) || item.adminApproved === true || item.latePenaltyWaived === true || item.latePenaltyExempt === true || item.isCancelled === true || item.isReactivated === true || Number(item.decisionRevision || 0) > 0;
            if (isTerminal) return true;
            const t = getDecisionTimestampMs(item);
            return (now - t) < 300000; // نافذة أمان 5 دقائق للتحديثات المحلية
          });
          if (recents.length === 0) return remoteList || [];

          const remoteMap = new Map((remoteList || []).map(r => [String(r?.[idField] || ''), r]));
          const res = [...(remoteList || [])];
          const resIndexMap = new Map(res.map((r, i) => [String(r?.[idField] || ''), i]));

          for (const loc of recents) {
            const locId = String(loc?.[idField] || '');
            if (!locId || allDeletedIds.has(locId)) continue;
            if (!remoteMap.has(locId)) {
              res.unshift(loc);
            } else {
              const rem = remoteMap.get(locId);
              if (isRequestMutationProtected(locId, rem)) {
                const idx = resIndexMap.get(locId);
                if (idx !== undefined && idx >= 0) res[idx] = loc;
                continue;
              }
              const auth = compareDecisionAuthority(loc, rem);
              let shouldLocalWin = false;

              if (auth.reason === 'revision') {
                shouldLocalWin = auth.winner === 'local';
              } else {
                const remTime = getDecisionTimestampMs(rem);
                const locTime = getDecisionTimestampMs(loc);

                const hasLocBranch = Boolean(loc.branchApproved || loc.branchRejected || loc.branchDecision === 'approved' || loc.branchDecision === 'rejected');
                const hasRemBranch = Boolean(rem.branchApproved || rem.branchRejected || rem.branchDecision === 'approved' || rem.branchDecision === 'rejected');
                const isLocTerminal = PENALTY_TERMINAL_STATUS_SET.has(String(loc.status || '').toLowerCase()) || loc.adminApproved === true || loc.latePenaltyWaived === true || loc.latePenaltyExempt === true || loc.isCancelled === true;
                const isRemTerminal = PENALTY_TERMINAL_STATUS_SET.has(String(rem.status || '').toLowerCase()) || rem.adminApproved === true || rem.latePenaltyWaived === true || rem.latePenaltyExempt === true || rem.isCancelled === true;

                const hasLocWaiver = isIncidentActivelyWaived(loc) || isShiftActivelyWaived(loc);
                const hasRemWaiver = isIncidentActivelyWaived(rem) || isShiftActivelyWaived(rem);
                const isLocReactivated = Boolean(loc.isReactivated === true && !hasLocWaiver && locTime >= remTime);
                const isRemReactivated = Boolean(rem.isReactivated === true && !hasRemWaiver && remTime > locTime);

                shouldLocalWin = isLocReactivated ? true : (
                  isRemReactivated ? false : (
                    (hasLocWaiver && !hasRemWaiver && locTime >= remTime) ||
                    (isLocTerminal && !isRemTerminal) ||
                    (hasLocBranch && !hasRemBranch && !isRemTerminal) ||
                    (locTime > remTime)
                  )
                );
              }

              if (shouldLocalWin) {
                const idx = resIndexMap.get(locId);
                if (idx !== undefined && idx >= 0) res[idx] = loc;
              }
            }
          }
          return res;
        };

        merged.shifts = preserveRecentEntities(prev.shifts, merged.shifts, 'id');
        merged.lateIncidents = preserveRecentEntities(prev.lateIncidents, merged.lateIncidents, 'id');
        merged.rosters = mergeIncomingRostersSafely(prev.rosters, preserveRecentEntities(prev.rosters, merged.rosters, 'id'));
        merged.requests = preserveRecentEntities(prev.requests, merged.requests, 'id');
        merged.leaveRequests = preserveRecentEntities(prev.leaveRequests, merged.leaveRequests, 'id');
        merged.loans = preserveRecentEntities(prev.loans, merged.loans, 'id');
        merged.shiftSwaps = preserveRecentEntities(prev.shiftSwaps, merged.shiftSwaps, 'id');
        merged.resignationRequests = preserveRecentEntities(prev.resignationRequests, merged.resignationRequests, 'id');
        if (Array.isArray(prev.permissionRequests) || Array.isArray(merged.permissionRequests)) {
          merged.permissionRequests = preserveRecentEntities(prev.permissionRequests, merged.permissionRequests, 'id');
        }
        merged.adjustments = preserveRecentEntities(prev.adjustments, merged.adjustments, 'id');

        // 🛡️ الحفاظ على شواهد القبور _deletedIds من المسح العرضي
        merged._deletedIds = Array.from(allDeletedIds).slice(-25000);

        // حفظ الحالة المدمجة النظيفة في IndexedDB فوراً
        saveStateLocally(merged).catch(() => { });

        // تحديث بيانات الموظف المسجل حالياً إذا طرأت تغييرات
        setCurrentEmpUser((prevEmp) => {
          if (!prevEmp) return prevEmp;
          const fresh = (merged.employees || []).find(
            (e) => e && (e.id === prevEmp.id || (prevEmp.code && e.code === prevEmp.code))
          );
          return fresh || prevEmp;
        });

        // تحديث بيانات الفرع المسجل حالياً
        setCurrentBranch((prevBranch) => {
          if (!prevBranch) return prevBranch;
          const fresh = (merged.branches || []).find((b) => b && b.id === prevBranch.id);
          return fresh || prevBranch;
        });

        return merged;
      });
    });
  };

  // 2. مستمع حالة الاتصال بالإنترنت
  useEffect(() => {
    const unsubscribe = listenToConnectionChanges(
      // عودة الإنترنت
      async (mergedFromOnline) => {
        setIsOffline(false);
        showToast('✅ عاد الاتصال - جاري مزامنة ودمج البيانات...');
        if (mergedFromOnline) {
          setState((prev) => normalizeState(smartMergeStates(prev, normalizeState(mergedFromOnline))));
        }
        const result = await syncNow();
        if (result.success && result.mergedState) {
          setState((prev) => normalizeState(smartMergeStates(prev, normalizeState(result.mergedState))));
          setPendingSyncCount(0);
          setLastSyncTime(nowTimeStr());
          showToast('✅ تمت مزامنة ودمج البيانات بنجاح');
        }
      },
      // انقطاع الإنترنت
      () => {
        setIsOffline(true);
        showToast('📴 انقطع الإنترنت - سيتم حفظ البيانات محلياً وتفعيل مسبار المزامنة الفوري');
      }
    );
    return unsubscribe;
  }, [setState, setIsOffline, setPendingSyncCount, setLastSyncTime, showToast]);

  // 3. مستمع التدفق السحابي المباشر (SSE) + البث المحلي (0ms Broadcast) + الاستطلاع المتكيف
  useEffect(() => {
    const isIsolatedSystemRoute =
      typeof window !== 'undefined' &&
      (window.location.pathname.startsWith('/developer') || window.location.pathname.startsWith('/register')) &&
      localStorage.getItem('app_is_impersonating') !== 'true';

    if (isIsolatedSystemRoute) {
      isMountedRef.current = false;
      return () => {};
    }

    isMountedRef.current = true;
    let lastKnownVersion = -1;
    let lastAppliedVersion = 0;
    let lastKnownUpdatedAt = '';
    let isPolling = false;
    let isLiveRefreshing = false;
    let pollFailures = 0;
    let timerId = null;

    // 🚀 جلب فوري لخفة الحضور الحي (< 25KB) لتحديث الداشبورد خلال أجزاء من الثانية حتى على شبكات الهواتف البطيئة
    const refreshLiveAttendance = async (targetDate = '') => {
      if (isLiveRefreshing || !isMountedRef.current) return null;
      isLiveRefreshing = true;
      try {
        const snap = await fetchLiveAttendanceSnapshot(targetDate, { timeout: 6000, isBackground: true });
        if (snap && snap.success && isMountedRef.current) {
          setState((prev) => {
            if (!prev) return prev;
            const merged = mergeLiveAttendanceIntoState(prev, snap);
            saveStateLocally(merged).catch(() => { });
            return merged;
          });
          setLastSyncTime(nowTimeStr());
          setIsOffline(false);
          return snap;
        }
      } catch { } finally {
        isLiveRefreshing = false;
      }
      return null;
    };

    const poll = async () => {
      if (isPolling || !isMountedRef.current) return;
      isPolling = true;
      try {
        const versionRes = await apiFetchVersion(STORAGE_KEY, { timeout: 10000, isBackground: true });
        const currentVer = typeof versionRes?.version === 'number' ? versionRes.version : 0;
        const currentUpdated = versionRes?.updated_at || '';

        const isInitial = (lastKnownVersion === -1);
        const versionBehind = currentVer > 0 && currentVer > lastAppliedVersion;
        const hasChanged =
          isInitial ||
          versionBehind ||
          (currentVer > 0 && currentVer !== lastKnownVersion) ||
          (currentUpdated && currentUpdated !== lastKnownUpdatedAt);

        lastKnownUpdatedAt = currentUpdated;
        pollFailures = 0; // نجاح الاتصال -> تصفير الفشل فوراً
        setIsOffline(false);

        if (hasChanged) {
          // جلب الحضور الحي + التغييرات التزايدية الخفيفة فوراً بالتوازي لضمان عدم تأخر البصمات
          refreshLiveAttendance().catch(() => { });
          pullDeltaSync(currentBranch?.id).catch(() => { });

          let remoteData = await apiFetchSettings(STORAGE_KEY, { timeout: 35000, useETag: true, isBackground: true });
          // حماية من الرد الزائف بـ 304 عندما يكون إصدار الخادم أعلى مما طُبق فعلياً على الواجهة
          if (remoteData?.notModified && versionBehind && lastAppliedVersion > 0) {
            clearActiveETags('settings');
            remoteData = await apiFetchSettings(STORAGE_KEY, { timeout: 35000, useETag: false, isBackground: true });
          }

          if (remoteData && !remoteData.notModified) {
            lastKnownVersion = currentVer;
            if (currentVer > 0) lastAppliedVersion = currentVer;
            applyRemoteData(remoteData);
          } else if (remoteData?.notModified) {
            lastKnownVersion = currentVer;
            if (currentVer > 0 && lastAppliedVersion === 0) lastAppliedVersion = currentVer;
          } else {
            // فشل أو انقطاع في تنزيل الحالة الكاملة: نبقي الإصدار قابلاً لإعادة المحاولة بالدورة التالية
            pollFailures++;
          }
        } else {
          lastKnownVersion = currentVer;
        }
      } catch (err) {
        pollFailures++;
        // خطأ صامت مع تحديث الحضور الحي كشبكة أمان
        refreshLiveAttendance().catch(() => { });
      } finally {
        isPolling = false;
      }
    };

    // أ) Adaptive Polling مع فترات متكيفة خفيفة لحماية الكوتا (30 ثانية في العرض، 60 ثانية في الخلفية)
    const scheduleNextPoll = (customDelay = null) => {
      if (!isMountedRef.current) return;
      if (timerId) clearTimeout(timerId);

      const isVisible = typeof document !== 'undefined' ? document.visibilityState === 'visible' : true;
      const isSocketLive = Boolean(getSocket?.()?.connected);
      // ⚡ تجميد الاستقصاء المتكرر (Dormant Polling) أثناء استقرار اتصال الـ WebSocket لخفض استهلاك السيرفر بنسبة 90%
      let delay = customDelay !== null ? customDelay : (isSocketLive ? 45000 : (isVisible ? 15000 : 30000));

      if (customDelay === null && pollFailures > 0) {
        delay = Math.min(30000, 4000 * Math.pow(1.3, Math.min(pollFailures, 4)));
      }

      timerId = setTimeout(async () => {
        await poll();
        scheduleNextPoll();
      }, delay);
    };

    const liveBootTimer = setTimeout(() => {
      refreshLiveAttendance();
    }, 250);
    // تأخير بسيط (2200ms) لأول poll لتجنب تصادمه مع smartLoadState عند الإقلاع
    scheduleNextPoll(2200);

    // ب) Real-Time Server-Sent Events (SSE) Stream
    const eventSource = apiCreateEventSource(STORAGE_KEY, () => {
      poll();
    });

    // ج) 0ms Local BroadcastChannel across tabs in same browser
    const unsubBroadcast = listenToLiveBroadcasts((liveState) => {
      if (liveState) {
        applyRemoteData(liveState);
      } else {
        poll();
      }
    });

    // د) Direct Socket.io WebSockets Stream (< 5ms Zero Latency across all devices)
    const unsubSocket = subscribeToLiveState((remoteData) => {
      if (remoteData) {
        applyRemoteData(remoteData);
      }
    }, STORAGE_KEY);

    // هـ) إشارات المزامنة التزايدية الذرية السريعة (< 50 bytes)
    const unsubSyncHint = subscribeToSyncHints((hint) => {
      if (!hint || !hint.branch_id || !currentBranch?.id || String(hint.branch_id) === String(currentBranch.id)) {
        pullDeltaSync(currentBranch?.id).catch(() => { });
      }
    });

    // و) استقبال الطلبات وتحديثات وقرارات الردود اللحظية فوراً (< 5ms) والتحديث المباشر للشاشات
    const handleIncomingRequestPayload = (payload) => {
      if (!payload) return;
      const incomingReq = payload.request;
      const incomingNotif = payload.notification;
      if (!incomingReq || !incomingReq.id) return;

      const reqIdStr = String(incomingReq.id);
      const rawIdStr = reqIdStr.replace(/^(req_|leave_|swap_|res_|loan_|medreq_|perm_)/, '');
      console.log('⚡ [RealtimeSync] معالجة طلب/رد فوري عبر الـ WebSockets:', reqIdStr, incomingReq.status || '');

      React.startTransition(() => {
        setState((prev) => {
          if (!prev) return prev;
          const existingReqs = Array.isArray(prev.requests) ? prev.requests : [];
          const isMatch = (r) => r && (String(r.id) === reqIdStr || (rawIdStr && String(r.id).replace(/^(req_|leave_|swap_|res_|loan_|medreq_|perm_)/, '') === rawIdStr));
          const exists = existingReqs.some(isMatch);

          // تحديث الطلب القائم بحالته الجديدة فورياً مع حماية القرارات الباتة ومقارنة الرتب وحاجز التزامن
          const mergeReqSafely = (prevItem) => {
            if (isRequestMutationProtected(prevItem?.id || incomingReq.id, incomingReq)) {
              return prevItem;
            }
            const prevIsTerminal = PENALTY_TERMINAL_STATUS_SET.has(String(prevItem.status || '').toLowerCase()) || prevItem.adminApproved === true || prevItem.isCancelled === true || prevItem.waived === true;
            const incIsTerminal = PENALTY_TERMINAL_STATUS_SET.has(String(incomingReq.status || '').toLowerCase()) || incomingReq.adminApproved === true || incomingReq.isCancelled === true || incomingReq.waived === true;
            if (prevIsTerminal && !incIsTerminal) {
              return { ...incomingReq, ...prevItem, status: prevItem.status, adminApproved: prevItem.adminApproved };
            }
            if (prevIsTerminal && incIsTerminal) {
              const auth = compareDecisionAuthority(prevItem, incomingReq);
              if (auth.winner === 'local') return prevItem;
            }
            return { ...prevItem, ...incomingReq };
          };

          const updatedReqs = exists
            ? existingReqs.map((r) => (isMatch(r) ? mergeReqSafely(r) : r))
            : [incomingReq, ...existingReqs];

          // تحديث مصفوفات الطلبات التخصصية (الإجازات، السلف، الأذونات، التبديلات) مع الإضافة التلقائية للطلبات الجديدة
          const updateOrAppendSpecialty = (list, matchTypeFn) => {
            const arr = Array.isArray(list) ? list : [];
            const itemExists = arr.some(isMatch);
            if (itemExists) {
              return arr.map((item) => (isMatch(item) ? mergeReqSafely(item) : item));
            }
            if (matchTypeFn && matchTypeFn(incomingReq)) {
              return [incomingReq, ...arr];
            }
            return arr;
          };

          let updatedNotifs = Array.isArray(prev.notifications) ? prev.notifications : [];
          if (incomingNotif && incomingNotif.id) {
            updatedNotifs = [incomingNotif, ...updatedNotifs.filter((n) => n && String(n.id) !== String(incomingNotif.id))].slice(0, 300);
          }

          return {
            ...prev,
            requests: updatedReqs,
            leaveRequests: updateOrAppendSpecialty(prev.leaveRequests, (r) => r.type === 'leave' || r.type === 'leave_request' || Boolean(r.leaveType)),
            loans: updateOrAppendSpecialty(prev.loans, (r) => r.type === 'loan' || r.type === 'advance' || r.type === 'meds' || Boolean(r.installmentAmount || r.loanAmount)),
            shiftSwaps: updateOrAppendSpecialty(prev.shiftSwaps, (r) => r.type === 'swap' || r.type === 'shift_swap'),
            permissionRequests: updateOrAppendSpecialty(prev.permissionRequests, (r) => r.type === 'permission' || r.type === 'permission_request'),
            resignationRequests: updateOrAppendSpecialty(prev.resignationRequests, (r) => r.type === 'resignation' || r.type === 'resignation_request'),
            notifications: updatedNotifs,
            _requestsUpdatedAt: new Date().toISOString()
          };
        });
      });
    };

    const unsubRequests = subscribeToLiveRequests(
      handleIncomingRequestPayload,
      (batchPayload) => {
        console.log(`📦 [RealtimeSync] تم اكتمال الحفظ الدفعي لـ (${batchPayload?.count || 0}) طلب على السيرفر (v${batchPayload?.version})`);
      },
      (purgePayload) => {
        console.log('🗑️ [RealtimeSync] استلام إشعار مسح وتطهير سجل الطلبات بالكامل من السيرفر');
        clearAllRequestsLocal().catch(() => { });
        const nowIso = purgePayload?.clearedAt || new Date().toISOString();
        try { localStorage.setItem('app_requests_cleared_at', nowIso); } catch { }
        React.startTransition(() => {
          setState((prev) => ({
            ...prev,
            requests: [],
            leaveRequests: [],
            shiftSwaps: [],
            resignationRequests: [],
            permissionRequests: [],
            notifications: (prev.notifications || []).filter((n) => !n.requestId && !String(n.id || '').startsWith('req_')),
            _requestsClearedAt: nowIso
          }));
        });
      }
    );

    const unsubRequestUpdates = subscribeToLiveRequestUpdates(handleIncomingRequestPayload);

    // ز) استقبال التغييرات الذرية اللحظية لكافة الكيانات فورياً (< 30ms) وتحديث الشاشات مباشرة
    const unsubEntityChanges = subscribeToEntityChanges((payload) => {
      if (!payload || !payload.entityType) return;
      const { entityType, entityId, data, action, timestamp } = payload;
      const nowIso = timestamp || new Date().toISOString();
      console.log(`⚡ [RealtimeSync] استقبال تعديل ذري فوري (${entityType}: ${entityId || action})`);

      // إطلاق وميض بصري لطيف للعنصر المتأثر
      if (typeof window !== 'undefined' && entityId) {
        window.dispatchEvent(new CustomEvent('hr:entity-highlight', {
          detail: { entityType, entityId, action }
        }));
      }

      React.startTransition(() => {
        setState((prev) => {
          if (!prev) return prev;

          switch (entityType) {
            case 'employee':
            case 'employees': {
              if (entityId === 'all' || Array.isArray(data)) {
                return { ...prev, employees: Array.isArray(data) ? mergeIncomingEmployeesSafely(prev.employees, data) : prev.employees, _lastDeltaSyncAt: nowIso };
              }
              const list = Array.isArray(prev.employees) ? [...prev.employees] : [];
              const targetId = entityId ? String(entityId) : (data?.id ? String(data.id) : null);
              if (action === 'delete') {
                return {
                  ...prev,
                  employees: list.filter((e) => e && String(e.id) !== targetId && String(e.code) !== targetId),
                  _lastDeltaSyncAt: nowIso
                };
              }
              const idx = list.findIndex((e) => e && (String(e.id) === targetId || (data?.code && String(e.code) === String(data.code))));
              if (idx >= 0) {
                const loc = list[idx];
                const locTs = new Date(loc?.updatedAt || 0).getTime() || 0;
                const remTs = new Date(data?.updatedAt || timestamp || 0).getTime() || 0;
                if (isRosterEmployeeProtected(loc?.id) && locTs > remTs) {
                  return prev;
                }
                list[idx] = { ...loc, ...data, updatedAt: data?.updatedAt || nowIso };
              } else if (data) {
                list.unshift({ ...data, updatedAt: data?.updatedAt || nowIso });
              }
              return { ...prev, employees: list, _lastDeltaSyncAt: nowIso };
            }

            case 'shift':
            case 'shifts':
            case 'activeShift':
            case 'activeShifts': {
              return applySafeEntityShiftChange(prev, { entityType, entityId, data, action, timestamp: nowIso });
            }

            case 'lateIncident':
            case 'lateIncidents': {
              if (entityId === 'all' || Array.isArray(data)) {
                return { ...prev, lateIncidents: Array.isArray(data) ? [...data] : prev.lateIncidents, _lastDeltaSyncAt: nowIso };
              }
              const list = Array.isArray(prev.lateIncidents) ? [...prev.lateIncidents] : [];
              const targetId = entityId ? String(entityId) : (data?.id ? String(data.id) : null);
              if (action === 'delete') {
                return {
                  ...prev,
                  lateIncidents: list.filter((i) => i && String(i.id) !== targetId),
                  _lastDeltaSyncAt: nowIso
                };
              }
              const idx = list.findIndex((i) => i && String(i.id) === targetId);
              if (idx >= 0) {
                list[idx] = { ...list[idx], ...data, updatedAt: nowIso };
              } else if (data) {
                list.unshift({ ...data, updatedAt: nowIso });
              }
              return { ...prev, lateIncidents: list, _lastDeltaSyncAt: nowIso };
            }

            case 'roster':
            case 'rosters': {
              if (entityId === 'all' || Array.isArray(data)) {
                return {
                  ...prev,
                  rosters: Array.isArray(data) ? mergeIncomingRostersSafely(prev.rosters, data) : prev.rosters,
                  _lastDeltaSyncAt: nowIso
                };
              }
              if (Array.isArray(prev.rosters)) {
                const list = [...prev.rosters];
                const targetId = entityId ? String(entityId) : (data?.id ? String(data.id) : null);
                if (action === 'delete') {
                  return { ...prev, rosters: list.filter((r) => r && String(r.id) !== targetId), _lastDeltaSyncAt: nowIso };
                }
                const idx = list.findIndex((r) => r && String(r.id) === targetId);
                if (idx >= 0) {
                  const loc = list[idx];
                  const locTs = new Date(loc?.updatedAt || loc?.approvedAt || 0).getTime() || 0;
                  const remTs = new Date(data?.updatedAt || data?.approvedAt || timestamp || 0).getTime() || 0;
                  if (isRosterEmployeeProtected(loc?.employeeId) && locTs > remTs) {
                    return prev;
                  }
                  list[idx] = { ...loc, ...data, updatedAt: data?.updatedAt || nowIso };
                } else if (data) {
                  list.push({ ...data, updatedAt: data?.updatedAt || nowIso });
                }
                return { ...prev, rosters: list, _lastDeltaSyncAt: nowIso };
              } else if (typeof prev.rosters === 'object') {
                return {
                  ...prev,
                  rosters: { ...prev.rosters, ...(entityId === 'active' ? data : { [entityId]: data }) },
                  _lastDeltaSyncAt: nowIso
                };
              }
              return prev;
            }

            case 'request':
            case 'requests': {
              if (entityId === 'all' || Array.isArray(data)) {
                const incomingList = Array.isArray(data) ? data : [];
                const prevMap = new Map((prev.requests || []).filter(r => r && r.id).map(r => [String(r.id), r]));
                const mergedRequests = incomingList.map(inR => {
                  if (!inR || !inR.id) return inR;
                  const prevR = prevMap.get(String(inR.id));
                  if (!prevR) return inR;

                  const prevStatus = String(prevR.status || '').toLowerCase();
                  const inStatus = String(inR.status || '').toLowerCase();
                  const prevIsTerminal = PENALTY_TERMINAL_STATUS_SET.has(prevStatus) || prevR.adminApproved === true || prevR.isCancelled === true || prevR.waived === true;
                  const inIsTerminal = PENALTY_TERMINAL_STATUS_SET.has(inStatus) || inR.adminApproved === true || inR.isCancelled === true || inR.waived === true;

                  if (prevIsTerminal && !inIsTerminal) {
                    return { ...inR, ...prevR, status: prevR.status, adminApproved: prevR.adminApproved, approvedAt: prevR.approvedAt || inR.approvedAt };
                  }
                  if (prevIsTerminal && inIsTerminal) {
                    const auth = compareDecisionAuthority(prevR, inR);
                    if (auth.winner === 'local') return prevR;
                  }
                  return inR;
                });

                const inIds = new Set(incomingList.filter(r => r && r.id).map(r => String(r.id)));
                for (const [pId, pReq] of prevMap.entries()) {
                  if (!inIds.has(pId)) {
                    mergedRequests.push(pReq);
                  }
                }
                return { ...prev, requests: mergedRequests, _lastDeltaSyncAt: nowIso };
              }

              const list = Array.isArray(prev.requests) ? [...prev.requests] : [];
              const targetId = entityId ? String(entityId) : (data?.id ? String(data.id) : null);
              const targetRawId = targetId ? String(targetId).replace(/^(req_|leave_|swap_|res_|loan_|medreq_|perm_)/, '') : '';

              if (action === 'delete') {
                const filterOut = (arr) => Array.isArray(arr) ? arr.filter((r) => r && String(r.id) !== targetId && String(r.id).replace(/^(req_|leave_|swap_|res_|loan_|medreq_|perm_)/, '') !== targetRawId) : arr;
                return {
                  ...prev,
                  requests: filterOut(prev.requests),
                  leaveRequests: filterOut(prev.leaveRequests),
                  loans: filterOut(prev.loans),
                  shiftSwaps: filterOut(prev.shiftSwaps),
                  permissionRequests: filterOut(prev.permissionRequests),
                  resignationRequests: filterOut(prev.resignationRequests),
                  _lastDeltaSyncAt: nowIso
                };
              }

              const cleanData = (data && data.request && typeof data.request === 'object') ? data.request : data;
              const updatedReqObj = { ...(cleanData || {}), id: targetId || cleanData?.id };

              const isMatch = (r) => r && (String(r.id) === targetId || (targetRawId && String(r.id).replace(/^(req_|leave_|swap_|res_|loan_|medreq_|perm_)/, '') === targetRawId));
              const idx = list.findIndex(isMatch);
              if (idx >= 0) {
                const prevR = list[idx];
                if (isRequestMutationProtected(prevR?.id || targetId, updatedReqObj)) {
                  // طلب قيد المعالجة/التثبيت محلياً — لا نسمح بارتداد حالته
                } else {
                  const prevIsTerminal = PENALTY_TERMINAL_STATUS_SET.has(String(prevR.status || '').toLowerCase()) || prevR.adminApproved === true || prevR.isCancelled === true || prevR.waived === true;
                  const incomingIsTerminal = PENALTY_TERMINAL_STATUS_SET.has(String(updatedReqObj.status || '').toLowerCase()) || updatedReqObj.adminApproved === true || updatedReqObj.isCancelled === true || updatedReqObj.waived === true;
                  if (prevIsTerminal && !incomingIsTerminal) {
                    list[idx] = { ...list[idx], ...updatedReqObj, status: prevR.status, adminApproved: prevR.adminApproved, updatedAt: nowIso };
                  } else if (prevIsTerminal && incomingIsTerminal) {
                    const auth = compareDecisionAuthority(prevR, updatedReqObj);
                    if (auth.winner !== 'local') {
                      list[idx] = { ...list[idx], ...updatedReqObj, updatedAt: updatedReqObj.updatedAt || nowIso };
                    }
                  } else {
                    list[idx] = { ...list[idx], ...updatedReqObj, updatedAt: updatedReqObj.updatedAt || nowIso };
                  }
                }
              } else if (updatedReqObj) {
                list.unshift({ ...updatedReqObj, updatedAt: nowIso });
              }

              // 🛡️ التحديث المتزامن الفوري لكافة المصفوفات التخصصية لمنع الـ Split-Brain
              const patchSpecialtyArray = (specList) => {
                if (!Array.isArray(specList)) return specList;
                return specList.map((item) => {
                  if (isMatch(item)) {
                    const prevIsTerminal = PENALTY_TERMINAL_STATUS_SET.has(String(item.status || '').toLowerCase()) || item.adminApproved === true || item.isCancelled === true || item.waived === true;
                    const incomingIsTerminal = PENALTY_TERMINAL_STATUS_SET.has(String(updatedReqObj.status || '').toLowerCase()) || updatedReqObj.adminApproved === true || updatedReqObj.isCancelled === true || updatedReqObj.waived === true;
                    if (prevIsTerminal && !incomingIsTerminal) {
                      return { ...item, ...updatedReqObj, status: item.status, adminApproved: item.adminApproved, updatedAt: nowIso };
                    }
                    if (prevIsTerminal && incomingIsTerminal) {
                      const auth = compareDecisionAuthority(item, updatedReqObj);
                      if (auth.winner === 'local') return item;
                    }
                    return { ...item, ...updatedReqObj, updatedAt: updatedReqObj.updatedAt || nowIso };
                  }
                  return item;
                });
              };

              return {
                ...prev,
                requests: list,
                leaveRequests: patchSpecialtyArray(prev.leaveRequests),
                loans: patchSpecialtyArray(prev.loans),
                shiftSwaps: patchSpecialtyArray(prev.shiftSwaps),
                permissionRequests: patchSpecialtyArray(prev.permissionRequests),
                resignationRequests: patchSpecialtyArray(prev.resignationRequests),
                _lastDeltaSyncAt: nowIso
              };
            }

            case 'adjustment':
            case 'adjustments': {
              if (entityId === 'all' || Array.isArray(data)) {
                return { ...prev, adjustments: Array.isArray(data) ? [...data] : prev.adjustments, _lastDeltaSyncAt: nowIso };
              }
              const list = Array.isArray(prev.adjustments) ? [...prev.adjustments] : [];
              const targetId = entityId ? String(entityId) : (data?.id ? String(data.id) : null);
              if (action === 'delete') {
                return { ...prev, adjustments: list.filter((a) => a && String(a.id) !== targetId), _lastDeltaSyncAt: nowIso };
              }
              const idx = list.findIndex((a) => a && String(a.id) === targetId);
              if (idx >= 0) {
                list[idx] = { ...list[idx], ...data, updatedAt: nowIso };
              } else if (data) {
                list.unshift({ ...data, updatedAt: nowIso });
              }
              return { ...prev, adjustments: list, _lastDeltaSyncAt: nowIso };
            }

            case 'leaveRequest':
            case 'leaveRequests':
            case 'leaveHistory':
            case 'permissionRequest':
            case 'permissionRequests': {
              const targetKey = entityType === 'leaveHistory'
                ? 'leaveHistory'
                : (entityType.startsWith('permission') ? 'permissionRequests' : 'leaveRequests');
              if (entityId === 'all' || Array.isArray(data)) {
                return { ...prev, [targetKey]: Array.isArray(data) ? [...data] : prev[targetKey], _lastDeltaSyncAt: nowIso };
              }
              const list = Array.isArray(prev[targetKey]) ? [...prev[targetKey]] : [];
              const targetId = entityId ? String(entityId) : (data?.id ? String(data.id) : null);
              if (action === 'delete') {
                return { ...prev, [targetKey]: list.filter((x) => x && String(x.id) !== targetId), _lastDeltaSyncAt: nowIso };
              }
              const idx = list.findIndex((x) => x && String(x.id) === targetId);
              if (idx >= 0) {
                list[idx] = { ...list[idx], ...data, updatedAt: nowIso };
              } else if (data) {
                list.unshift({ ...data, updatedAt: nowIso });
              }
              return { ...prev, [targetKey]: list, _lastDeltaSyncAt: nowIso };
            }

            case 'loan':
            case 'loans': {
              if (entityId === 'all' || Array.isArray(data)) {
                return { ...prev, loans: Array.isArray(data) ? [...data] : prev.loans, _lastDeltaSyncAt: nowIso };
              }
              const list = Array.isArray(prev.loans) ? [...prev.loans] : [];
              const targetId = entityId ? String(entityId) : (data?.id ? String(data.id) : null);
              if (action === 'delete') {
                return { ...prev, loans: list.filter((l) => l && String(l.id) !== targetId), _lastDeltaSyncAt: nowIso };
              }
              const idx = list.findIndex((l) => l && String(l.id) === targetId);
              if (idx >= 0) {
                list[idx] = { ...list[idx], ...data, updatedAt: nowIso };
              } else if (data) {
                list.unshift({ ...data, updatedAt: nowIso });
              }
              return { ...prev, loans: list, _lastDeltaSyncAt: nowIso };
            }

            case 'branch':
            case 'branches': {
              if (entityId === 'all' || Array.isArray(data)) {
                return { ...prev, branches: Array.isArray(data) ? [...data] : prev.branches, _lastDeltaSyncAt: nowIso };
              }
              const list = Array.isArray(prev.branches) ? [...prev.branches] : [];
              const targetId = entityId ? String(entityId) : (data?.id ? String(data.id) : null);
              if (action === 'delete') {
                return { ...prev, branches: list.filter((b) => b && String(b.id) !== targetId), _lastDeltaSyncAt: nowIso };
              }
              const idx = list.findIndex((b) => b && (String(b.id) === targetId || (data?.branchCode && String(b.branchCode) === String(data.branchCode))));
              if (idx >= 0) {
                list[idx] = { ...list[idx], ...data, updatedAt: nowIso };
              } else if (data) {
                list.push({ ...data, updatedAt: nowIso });
              }
              return { ...prev, branches: list, _lastDeltaSyncAt: nowIso };
            }

            case '_deletedIds': {
              const arr = Array.isArray(data) ? data : (data ? [data] : []);
              return {
                ...prev,
                _deletedIds: Array.from(new Set([...(prev._deletedIds || []), ...arr])).slice(-25000),
                _lastDeltaSyncAt: nowIso
              };
            }

            case '_endedShiftEmpIds': {
              const arr = Array.isArray(data) ? data : (data ? [data] : []);
              return {
                ...prev,
                _endedShiftEmpIds: Array.from(new Set([...(prev._endedShiftEmpIds || []), ...arr])),
                _lastDeltaSyncAt: nowIso
              };
            }

            case 'permission':
            case 'permissions': {
              if (entityId === 'all' || Array.isArray(data)) {
                return { ...prev, permissions: Array.isArray(data) ? [...data] : prev.permissions, _lastDeltaSyncAt: nowIso };
              }
              const list = Array.isArray(prev.permissions) ? [...prev.permissions] : [];
              const targetId = entityId ? String(entityId) : (data?.id ? String(data.id) : null);
              if (action === 'delete') {
                return { ...prev, permissions: list.filter((x) => x && String(x.id) !== targetId), _lastDeltaSyncAt: nowIso };
              }
              const idx = list.findIndex((x) => x && String(x.id) === targetId);
              if (idx >= 0) {
                list[idx] = { ...list[idx], ...data, updatedAt: nowIso };
              } else if (data) {
                list.unshift({ ...data, updatedAt: nowIso });
              }
              return { ...prev, permissions: list, _lastDeltaSyncAt: nowIso };
            }

            case 'bylaws': {
              return { ...prev, bylaws: { ...(prev.bylaws || {}), ...data }, _lastDeltaSyncAt: nowIso };
            }

            case 'settings':
            case 'orgSettings': {
              const prevOrg = prev.orgSettings || {};
              const nextOrg = { ...prevOrg, ...data };
              if (prevOrg.whatsappRequestsConfig && data?.whatsappRequestsConfig) {
                const pRev = Number(prevOrg.whatsappRequestsConfig.configRevision) || 0;
                const nRev = Number(data.whatsappRequestsConfig.configRevision) || 0;
                if (pRev > nRev) {
                  nextOrg.whatsappRequestsConfig = prevOrg.whatsappRequestsConfig;
                }
              }
              return { ...prev, orgSettings: nextOrg, _lastDeltaSyncAt: nowIso };
            }

            case 'officialLeaves': {
              return { ...prev, officialLeaves: data, _lastDeltaSyncAt: nowIso };
            }

            case 'secondment':
            case 'secondments': {
              const secData = data || payload.secondment;
              if (entityId === 'all' || Array.isArray(secData)) {
                return { ...prev, secondments: Array.isArray(secData) ? [...secData] : prev.secondments, _lastDeltaSyncAt: nowIso };
              }
              const list = Array.isArray(prev.secondments) ? [...prev.secondments] : [];
              const targetId = entityId ? String(entityId) : (secData?.id ? String(secData.id) : null);
              if (action === 'delete' || action === 'deleted') {
                return {
                  ...prev,
                  secondments: list.filter((s) => s && String(s.id) !== targetId),
                  _lastDeltaSyncAt: nowIso
                };
              }
              if (targetId && secData) {
                const idx = list.findIndex((s) => s && String(s.id) === targetId);
                if (idx >= 0) {
                  list[idx] = { ...list[idx], ...secData, updatedAt: nowIso };
                } else {
                  list.unshift({ ...secData, updatedAt: nowIso });
                }
              }
              return { ...prev, secondments: list, _lastDeltaSyncAt: nowIso };
            }

            default:
              return prev;
          }
        });
      });
    });

    const liveSocket = getSocket?.();
    const handleLoansAutoSettled = (payload) => {
      if (!isMountedRef.current) return;
      clearActiveETags('settings');
      poll().catch(() => { });
      const roleNow = authRoleRef.current;
      if ((roleNow === 'admin' || roleNow === 'owner') && payload?.settledCount > 0) {
        showToastRef.current?.(`⚡ تم تسوية وخصم ${payload.settledCount} سلفة/قسط تلقائياً بواسطة الخادم.`);
      }
    };
    if (liveSocket) {
      liveSocket.on('payroll:loans_auto_settled', handleLoansAutoSettled);
    }

    const handleHighlightEvent = (e) => {
      const { entityId } = e.detail || {};
      if (!entityId || typeof document === 'undefined') return;
      const el = document.querySelector(`[data-id="${entityId}"], [data-emp-id="${entityId}"], [data-shift-id="${entityId}"], [data-req-id="${entityId}"]`);
      if (el) {
        el.classList.remove('realtime-highlight-row');
        void el.offsetWidth;
        el.classList.add('realtime-highlight-row');
        setTimeout(() => {
          el.classList.remove('realtime-highlight-row');
        }, 2600);
      }
    };
    window.addEventListener('hr:entity-highlight', handleHighlightEvent);

    const handleServerVersionApplied = (e) => {
      const v = Number(e?.detail?.version || 0);
      if (v > 0 && lastAppliedVersion > 0 && v <= lastAppliedVersion + 2) {
        lastAppliedVersion = Math.max(lastAppliedVersion, v);
        lastKnownVersion = Math.max(lastKnownVersion, v);
        if (e?.detail?.updated_at) lastKnownUpdatedAt = e.detail.updated_at;
      }
    };
    window.addEventListener('hr:server-version-applied', handleServerVersionApplied);

    const handleFocusOrVisible = () => {
      if (document.visibilityState === 'visible' || document.hasFocus()) {
        pollFailures = 0; // تصفير الفشل فور تفاعل المستخدم
        refreshLiveAttendance().catch(() => { });
        if (timerId) clearTimeout(timerId);
        poll().then(() => scheduleNextPoll());
      }
    };

    window.addEventListener('focus', handleFocusOrVisible);
    window.addEventListener('online', handleFocusOrVisible);
    document.addEventListener('visibilitychange', handleFocusOrVisible);

    return () => {
      isMountedRef.current = false;
      clearTimeout(liveBootTimer);
      if (timerId) clearTimeout(timerId);
      if (eventSource) eventSource.close();
      if (unsubSocket) unsubSocket();
      if (unsubSyncHint) unsubSyncHint();
      if (unsubRequests) unsubRequests();
      if (unsubRequestUpdates) unsubRequestUpdates();
      if (unsubEntityChanges) unsubEntityChanges();
      if (liveSocket) liveSocket.off('payroll:loans_auto_settled', handleLoansAutoSettled);
      unsubBroadcast();
      window.removeEventListener('hr:server-version-applied', handleServerVersionApplied);
      window.removeEventListener('hr:entity-highlight', handleHighlightEvent);
      window.removeEventListener('focus', handleFocusOrVisible);
      window.removeEventListener('online', handleFocusOrVisible);
      document.removeEventListener('visibilitychange', handleFocusOrVisible);
    };
  }, []);

  // 4. مستمع التنبيهات الصوتية الفورية للطلبات الجديدة الواصلة لحظياً
  useEffect(() => {
    if (!state) return;
    const reqs = [
      ...(state?.requests || []),
      ...(state?.leaveRequests || []),
      ...(state?.loans || []),
      ...(state?.shiftSwaps || []),
      ...(state?.permissionRequests || [])
    ];

    if (!isInitialLoadDoneRef.current) {
      if (reqs.length > 0) {
        reqs.forEach((r) => {
          if (r && r.id) knownRequestIdsRef.current.add(String(r.id));
        });
        isInitialLoadDoneRef.current = true;
      }
      return;
    }

    const newRequests = reqs.filter((r) => r && r.id && !knownRequestIdsRef.current.has(String(r.id)));

    reqs.forEach((r) => {
      if (r && r.id) knownRequestIdsRef.current.add(String(r.id));
    });

    if (newRequests.length === 0) return;

    const pendingNewRequests = newRequests.filter(
      (r) => r.status === 'pending' || r.status === 'pending_admin' || !r.status
    );

    if (pendingNewRequests.length === 0) return;

    // تنبيه الإدارة العليا والمالك
    if (authRole === 'admin' || authRole === 'owner') {
      playNotificationChime();
      showToast('🔔 يوجد طلب جديد يحتاج للمراجعة من الإدارة العليا');
    }
    // تنبيه مدير الفرع إذا كان الطلب يخص فرعه
    else if (authRole === 'branch') {
      const currentBranchId = currentBranch?.id;
      const branchEmployees = (state?.employees || []).filter(
        (e) =>
          e &&
          (String(e.branchId) === String(currentBranchId) ||
            (e.branchesDetails && e.branchesDetails.some((bd) => bd && String(bd.branchId) === String(currentBranchId))))
      );
      const branchEmpIds = new Set(branchEmployees.filter((e) => e && e.id).map((e) => String(e.id)));

      const branchPendingReqs = pendingNewRequests.filter((r) => {
        if (!shouldShowRequestToBranch(r, state)) return false;
        if (r.branchId && String(r.branchId) === String(currentBranchId)) return true;
        if (r.employeeId && branchEmpIds.has(String(r.employeeId))) return true;
        return false;
      });

      if (branchPendingReqs.length > 0) {
        playNotificationChime();
        showToast('🔔 يوجد طلب جديد لموظف بالفرع يحتاج للمراجعة');
      }
    }
  }, [
    state?.requests,
    state?.leaveRequests,
    state?.loans,
    state?.shiftSwaps,
    state?.permissionRequests,
    authRole,
    currentBranch,
    state?.employees,
    showToast
  ]);
}
