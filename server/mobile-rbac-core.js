import crypto from 'node:crypto';

/**
 * server/mobile-rbac-core.js
 * المحرك المرجعي الموحد لصلاحيات تطبيق الأندرويد وأنماط الحظر الفردية والمنح الزمنية المؤقتة.
 * يُستورد من server/hr-backend.js ومن server/request-decision-executor.js (ذري ومستقل داخل server/).
 */

export const DEFAULT_MOBILE_PERM_FLAGS = Object.freeze({
  canViewDashboard: true,
  canViewSalary: true,
  canViewAdjustments: true,
  canAddAdjustment: false,
  canExportExcel: true,
  canApplyLoan: true,
  canAccessRequestsHub: true,
  canApplyLeave: true,
  canApplyPermission: true,
  canApplySwap: true,
  canApplyResignation: true,
  canViewShifts: true,
  canViewRoster: true,
  canStartEnd: true,
  canLivePunch: true,
  canEnrollBiometric: true,
  canAccessKiosk: true,
  canManualShift: false,
  canEditShift: false,
  canViewBylaws: true,
  canViewPenalties: true,
  canViewEvaluations: true,
  canSubmitComplaint: true,
  canViewProfile: true,
  canEditPersonalProfile: false,
  canViewBranchAddresses: true,
  canViewAddresses: true,
  canViewSettings: true,
});

export const LEGACY_MOBILE_PERM_ALIAS_MAP = Object.freeze({
  dashboard: 'canViewDashboard',
  kiosk: 'canAccessKiosk',
  biometrics: 'canLivePunch',
  missedPunches: 'canManualShift',
  salary: 'canViewSalary',
  adjustments: 'canViewAdjustments',
  loans: 'canApplyLoan',
  shifts: 'canViewShifts',
  roster: 'canViewRoster',
  requests: 'canAccessRequestsHub',
  leaves: 'canApplyLeave',
  permissions: 'canApplyPermission',
  swaps: 'canApplySwap',
  resignations: 'canApplyResignation',
  bylaws: 'canViewBylaws',
  penalties: 'canViewPenalties',
  evaluations: 'canViewEvaluations',
  profile: 'canViewProfile',
  editProfile: 'canEditPersonalProfile',
  editPersonalProfile: 'canEditPersonalProfile',
  branches: 'canViewBranchAddresses',
  settings: 'canViewSettings',
});

export function normalizeMobilePermKey(rawKey) {
  const k = String(rawKey || '').trim();
  if (!k) return null;
  if (LEGACY_MOBILE_PERM_ALIAS_MAP[k]) {
    return LEGACY_MOBILE_PERM_ALIAS_MAP[k];
  }
  const clean = k.startsWith('can')
    ? k
    : (k.startsWith('allow') ? `can${k.slice(5)}` : `can${k.charAt(0).toUpperCase()}${k.slice(1)}`);
  if (Object.prototype.hasOwnProperty.call(DEFAULT_MOBILE_PERM_FLAGS, clean)) {
    return clean;
  }
  return null;
}

export function normalizeMobilePermMap(raw) {
  if (!raw || typeof raw !== 'object') return {};
  const out = {};
  const applyKeyVal = (k, v) => {
    if (v === undefined || v === null) return;
    if (LEGACY_MOBILE_PERM_ALIAS_MAP[k]) {
      const targetKey = LEGACY_MOBILE_PERM_ALIAS_MAP[k];
      out[targetKey] = Boolean(v);
      if (targetKey === 'canViewBranchAddresses') {
        out.canViewAddresses = Boolean(v);
      }
      return;
    }
    const clean = normalizeMobilePermKey(k);
    if (clean) {
      out[clean] = Boolean(v);
    }
  };
  for (const [k, v] of Object.entries(raw)) {
    if (!k.startsWith('can')) applyKeyVal(k, v);
  }
  for (const [k, v] of Object.entries(raw)) {
    if (k.startsWith('can')) applyKeyVal(k, v);
  }
  if (out.canViewBranchAddresses !== undefined && out.canViewAddresses === undefined) {
    out.canViewAddresses = out.canViewBranchAddresses;
  } else if (out.canViewAddresses !== undefined && out.canViewBranchAddresses === undefined) {
    out.canViewBranchAddresses = out.canViewAddresses;
  }
  return out;
}

export function normalizeScopeOverrideDictionary(dict) {
  if (!dict || typeof dict !== 'object') return {};
  const normalized = {};
  for (const [scopeKey, rawMap] of Object.entries(dict)) {
    if (rawMap && typeof rawMap === 'object') {
      const cleanMap = normalizeMobilePermMap(rawMap);
      if (Object.keys(cleanMap).length > 0) {
        normalized[String(scopeKey)] = cleanMap;
      }
    }
  }
  return normalized;
}

export function normalizeBlockModeValue(val) {
  const s = String(val || '').trim().toLowerCase();
  if (s === 'locked' || s === 'lock' || s === 'popup') return 'locked';
  if (s === 'stealth' || s === 'hidden' || s === 'hide') return 'stealth';
  return null;
}

export function normalizeBlockModesMap(raw) {
  if (!raw || typeof raw !== 'object') return {};
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    const cleanKey = normalizeMobilePermKey(k);
    const cleanMode = normalizeBlockModeValue(v);
    if (cleanKey && cleanMode) {
      out[cleanKey] = cleanMode;
      if (cleanKey === 'canViewBranchAddresses') {
        out.canViewAddresses = cleanMode;
      } else if (cleanKey === 'canViewAddresses') {
        out.canViewBranchAddresses = cleanMode;
      }
    }
  }
  return out;
}

export function normalizeBlockModesScopeDict(dict) {
  if (!dict || typeof dict !== 'object') return {};
  const out = {};
  for (const [scopeKey, rawMap] of Object.entries(dict)) {
    if (rawMap && typeof rawMap === 'object') {
      const cleanMap = normalizeBlockModesMap(rawMap);
      if (Object.keys(cleanMap).length > 0) {
        out[String(scopeKey)] = cleanMap;
      }
    }
  }
  return out;
}

export function normalizeTimedGrantsStore(raw) {
  if (!raw || typeof raw !== 'object') return {};
  const out = {};
  for (const [rawEmpKey, permsObj] of Object.entries(raw)) {
    const empKey = String(rawEmpKey || '').trim();
    if (!empKey || !permsObj || typeof permsObj !== 'object') continue;
    const cleanEmpPerms = {};
    for (const [rawPermKey, grant] of Object.entries(permsObj)) {
      const permKey = normalizeMobilePermKey(rawPermKey || grant?.permKey || grant?.permissionKey);
      if (!permKey || !grant || typeof grant !== 'object') continue;
      const isPermanent = Boolean(grant.permanent === true || grant.durationMode === 'permanent' || !grant.expiresAt);
      const parsedStarts = grant.startsAt ? Date.parse(grant.startsAt) : NaN;
      const parsedExpires = grant.expiresAt ? Date.parse(grant.expiresAt) : NaN;
      if (!isPermanent && !Number.isFinite(parsedExpires)) continue;
      cleanEmpPerms[permKey] = {
        grantId: String(grant.grantId || `tgrant_${empKey}_${permKey}`),
        requestId: grant.requestId ? String(grant.requestId) : null,
        permKey,
        employeeId: grant.employeeId ? String(grant.employeeId) : null,
        employeeCode: grant.employeeCode ? String(grant.employeeCode) : empKey,
        employeeName: grant.employeeName ? String(grant.employeeName) : null,
        granted: grant.granted !== false,
        permanent: isPermanent,
        durationMode: String(grant.durationMode || (isPermanent ? 'permanent' : 'hours')),
        durationValue: grant.durationValue !== undefined && grant.durationValue !== null ? Number(grant.durationValue) : null,
        durationUnit: grant.durationUnit ? String(grant.durationUnit) : null,
        startsAt: Number.isFinite(parsedStarts) ? new Date(parsedStarts).toISOString() : null,
        expiresAt: isPermanent ? null : new Date(parsedExpires).toISOString(),
        grantedBy: grant.grantedBy ? String(grant.grantedBy) : 'الإدارة العليا',
        grantedAt: grant.grantedAt ? String(grant.grantedAt) : new Date().toISOString(),
        note: grant.note ? String(grant.note) : '',
      };
    }
    if (Object.keys(cleanEmpPerms).length > 0) {
      out[empKey] = cleanEmpPerms;
    }
  }
  return out;
}

export function pruneExpiredTimedGrants(rawGrants, nowMs = Date.now()) {
  const normalized = normalizeTimedGrantsStore(rawGrants);
  const nextGrants = {};
  const expiredEntries = [];
  let changed = false;

  for (const [empKey, permsObj] of Object.entries(normalized)) {
    const activePerms = {};
    for (const [permKey, grant] of Object.entries(permsObj)) {
      if (grant.permanent === true || !grant.expiresAt) {
        activePerms[permKey] = grant;
        continue;
      }
      const expMs = Date.parse(grant.expiresAt);
      if (Number.isFinite(expMs) && expMs > nowMs) {
        activePerms[permKey] = grant;
      } else {
        expiredEntries.push({ empKey, permKey, grant });
        changed = true;
      }
    }
    if (Object.keys(activePerms).length > 0) {
      nextGrants[empKey] = activePerms;
    } else if (Object.keys(permsObj).length > 0) {
      changed = true;
    }
  }

  return { nextGrants, expiredEntries, changed };
}

export function normalizeMobileConfig(rawCfg = {}, existingFallback = null, fallbackUpdatedAt = null) {
  const src = rawCfg && typeof rawCfg === 'object' ? rawCfg : {};
  const fb = existingFallback && typeof existingFallback === 'object' ? existingFallback : {};
  const displayMode = src.displayMode === 'locked'
    ? 'locked'
    : (src.displayMode === 'stealth' ? 'stealth' : (src.displayMode === 'hidden' ? 'hidden' : (
      fb.displayMode === 'locked' ? 'locked' : (fb.displayMode === 'hidden' ? 'hidden' : 'stealth')
    )));

  const rawGrants = src.timedEmployeeGrants !== undefined
    ? src.timedEmployeeGrants
    : fb.timedEmployeeGrants;
  const { nextGrants } = pruneExpiredTimedGrants(rawGrants || {});

  return {
    global: normalizeMobilePermMap(src.global !== undefined ? src.global : (fb.global || {})),
    branches: normalizeScopeOverrideDictionary(src.branches !== undefined ? src.branches : (fb.branches || {})),
    employees: normalizeScopeOverrideDictionary(src.employees !== undefined ? src.employees : (fb.employees || {})),
    displayMode,
    globalBlockModes: normalizeBlockModesMap(
      src.globalBlockModes !== undefined ? src.globalBlockModes : (fb.globalBlockModes || {})
    ),
    branchesBlockModes: normalizeBlockModesScopeDict(
      src.branchesBlockModes !== undefined ? src.branchesBlockModes : (fb.branchesBlockModes || {})
    ),
    employeesBlockModes: normalizeBlockModesScopeDict(
      src.employeesBlockModes !== undefined ? src.employeesBlockModes : (fb.employeesBlockModes || {})
    ),
    timedEmployeeGrants: nextGrants,
    updatedAt: src.updatedAt || fallbackUpdatedAt || fb.updatedAt || null,
    auditLog: Array.isArray(src.auditLog)
      ? src.auditLog.slice(0, 50)
      : (Array.isArray(fb.auditLog) ? fb.auditLog.slice(0, 50) : []),
  };
}

export function resolveAuthoritativeEmployeePermissions(emp, settings, externalMobCfg = null, nowMs = Date.now()) {
  const org = settings?.orgSettings || {};
  const stateMobCfg = org.mobileAppPermissions && typeof org.mobileAppPermissions === 'object'
    ? org.mobileAppPermissions
    : {};
  const extTs = externalMobCfg?.updatedAt ? new Date(externalMobCfg.updatedAt).getTime() : 0;
  const stateTs = stateMobCfg?.updatedAt ? new Date(stateMobCfg.updatedAt).getTime() : 0;
  const mobCfg = (externalMobCfg && extTs >= stateTs)
    ? externalMobCfg
    : (Object.keys(stateMobCfg).length > 0 ? stateMobCfg : (externalMobCfg || {}));

  const displayMode = mobCfg.displayMode === 'locked'
    ? 'locked'
    : (mobCfg.displayMode === 'stealth' ? 'stealth' : 'hidden');
  const defaultBlockMode = displayMode === 'locked' ? 'locked' : 'stealth';

  const empId = emp?.id ? String(emp.id).trim() : '';
  const empCode = emp?.code ? String(emp.code).trim() : '';
  const cleanEmpId = empId.replace(/^emp_/, '');
  const cleanEmpCode = empCode.replace(/^emp_/, '');

  const isSuperAdmin = Boolean(
    emp?.isSuperAdmin === true ||
    emp?.isOwner === true ||
    emp?.role === 'owner' ||
    empCode === '00' ||
    empCode === '0'
  );

  const resolved = { ...DEFAULT_MOBILE_PERM_FLAGS };
  const screenBlockModes = {};
  for (const key of Object.keys(DEFAULT_MOBILE_PERM_FLAGS)) {
    screenBlockModes[key] = defaultBlockMode;
  }

  const mergeLayer = (layer) => {
    if (!layer || typeof layer !== 'object') return;
    const norm = normalizeMobilePermMap(layer);
    Object.assign(resolved, norm);
  };

  const mergeBlockModeLayer = (layer) => {
    if (!layer || typeof layer !== 'object') return;
    const norm = normalizeBlockModesMap(layer);
    Object.assign(screenBlockModes, norm);
  };

  const candidateBranchIds = new Set();
  if (emp?.branchId) candidateBranchIds.add(String(emp.branchId).trim());
  if (Array.isArray(emp?.branches)) {
    for (const b of emp.branches) {
      if (typeof b === 'string') candidateBranchIds.add(b.trim());
      else if (b && typeof b === 'object' && (b.id || b.branchId)) {
        candidateBranchIds.add(String(b.id || b.branchId).trim());
      }
    }
  }

  // Merge per-permission block modes across hierarchy
  if (mobCfg.globalBlockModes && typeof mobCfg.globalBlockModes === 'object') {
    mergeBlockModeLayer(mobCfg.globalBlockModes);
  }
  const branchBlockOverrides = mobCfg.branchesBlockModes && typeof mobCfg.branchesBlockModes === 'object'
    ? mobCfg.branchesBlockModes
    : {};
  for (const bId of candidateBranchIds) {
    if (bId && branchBlockOverrides[bId]) {
      mergeBlockModeLayer(branchBlockOverrides[bId]);
    }
  }
  const empBlockOverrides = mobCfg.employeesBlockModes && typeof mobCfg.employeesBlockModes === 'object'
    ? mobCfg.employeesBlockModes
    : {};
  for (const candEmp of [empCode, empId, cleanEmpCode, cleanEmpId]) {
    if (candEmp && empBlockOverrides[candEmp]) {
      mergeBlockModeLayer(empBlockOverrides[candEmp]);
    }
  }

  if (!isSuperAdmin) {
    // 1. الطبقة الأساسية التاريخية على المؤسسة وسجل الموظف
    mergeLayer(org.permissions);
    mergeLayer(emp?.permissions);
    const orgEmpPerms = org.empPermissions && typeof org.empPermissions === 'object' ? org.empPermissions : {};
    if (empCode && orgEmpPerms[empCode]) mergeLayer(orgEmpPerms[empCode]);
    if (empId && orgEmpPerms[empId]) mergeLayer(orgEmpPerms[empId]);
    if (emp && typeof emp === 'object') {
      for (const permKey of Object.keys(DEFAULT_MOBILE_PERM_FLAGS)) {
        if (typeof emp[permKey] === 'boolean') {
          resolved[permKey] = emp[permKey];
        }
      }
    }

    // 2. الطبقة السيادية العامة لتطبيق الأندرويد (Mobile RBAC Global)
    mergeLayer(mobCfg.global);

    // 3. تخصيص الفروع المعينة للموظف في حوكمة الأندرويد (Mobile RBAC Branches)
    const branchOverrides = mobCfg.branches && typeof mobCfg.branches === 'object' ? mobCfg.branches : {};
    for (const bId of candidateBranchIds) {
      if (bId && branchOverrides[bId]) {
        mergeLayer(branchOverrides[bId]);
      }
    }
  } else {
    // المالك / SuperAdmin يتجاوز التعميم العام والفروع وتُفعّل له كامل الصلاحيات ما لم يُقيد فردياً
    Object.keys(DEFAULT_MOBILE_PERM_FLAGS).forEach((k) => {
      resolved[k] = true;
    });
  }

  // 4. تخصيص الموظف الفردي في حوكمة الأندرويد (Mobile RBAC Employees)
  const mobEmpPerms = mobCfg.employees && typeof mobCfg.employees === 'object' ? mobCfg.employees : {};
  if (empCode && mobEmpPerms[empCode]) mergeLayer(mobEmpPerms[empCode]);
  if (empId && mobEmpPerms[empId]) mergeLayer(mobEmpPerms[empId]);

  // 5. المنح الزمنية المؤقتة/الدائمة للموظف المحددة بقرار الإدارة العليا (أعلى أولوية فعالة خلال فترة السريان)
  const grantsStore = normalizeTimedGrantsStore(mobCfg.timedEmployeeGrants || {});
  const activeTimedGrantsMap = {};
  const matchedGrantLookupKeys = [empCode, empId, cleanEmpCode, cleanEmpId]
    .filter(Boolean);

  for (const lookupKey of matchedGrantLookupKeys) {
    const empGrants = grantsStore[lookupKey];
    if (!empGrants || typeof empGrants !== 'object') continue;
    for (const [permKey, grant] of Object.entries(empGrants)) {
      if (!grant || grant.granted === false) continue;
      const startMs = grant.startsAt ? Date.parse(grant.startsAt) : null;
      if (startMs && Number.isFinite(startMs) && startMs > nowMs) continue;

      const isPerm = grant.permanent === true || !grant.expiresAt;
      const expMs = grant.expiresAt ? Date.parse(grant.expiresAt) : null;
      if (!isPerm && (!expMs || !Number.isFinite(expMs) || expMs <= nowMs)) {
        continue;
      }

      resolved[permKey] = true;
      if (permKey === 'canViewBranchAddresses') resolved.canViewAddresses = true;
      if (permKey === 'canViewAddresses') resolved.canViewBranchAddresses = true;

      activeTimedGrantsMap[permKey] = {
        ...grant,
        remainingMs: isPerm ? null : Math.max(0, expMs - nowMs),
      };
    }
  }

  resolved.canViewAddresses = resolved.canViewBranchAddresses !== false && resolved.canViewAddresses !== false;
  resolved.canViewBranchAddresses = resolved.canViewAddresses;
  screenBlockModes.canViewAddresses = screenBlockModes.canViewBranchAddresses;

  const activeTimedGrants = Object.values(activeTimedGrantsMap).sort((a, b) => {
    if (a.permanent && !b.permanent) return 1;
    if (!a.permanent && b.permanent) return -1;
    if (!a.expiresAt || !b.expiresAt) return 0;
    return Date.parse(a.expiresAt) - Date.parse(b.expiresAt);
  });

  const permissionsHash = crypto
    .createHash('sha256')
    .update(JSON.stringify({
      permissions: resolved,
      displayMode,
      screenBlockModes,
      activeTimedGrants: activeTimedGrants.map(g => ({
        permKey: g.permKey,
        startsAt: g.startsAt,
        expiresAt: g.expiresAt,
        permanent: g.permanent,
      })),
    }))
    .digest('hex')
    .slice(0, 16);

  return {
    permissions: resolved,
    displayMode,
    screenBlockModes,
    activeTimedGrants,
    permissionsHash,
  };
}

function resolveGrantDateIso(rawDateOrIso, isEndOfDay = false) {
  const s = String(rawDateOrIso || '').trim();
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const timePart = isEndOfDay ? 'T23:59:59.999+02:00' : 'T00:00:00.000+02:00';
    const d = new Date(`${s}${timePart}`);
    return Number.isFinite(d.getTime()) ? d.toISOString() : null;
  }
  const d = new Date(s);
  return Number.isFinite(d.getTime()) ? d.toISOString() : null;
}

export function applyTimedPermissionGrantToSettings({
  settings,
  decidedRequest,
  grantSpec = {},
  actorName = 'الإدارة العليا',
  nowIso = new Date().toISOString(),
}) {
  if (!settings || typeof settings !== 'object' || !decidedRequest) {
    return { applied: false, reason: 'missing_settings_or_request' };
  }
  if (!settings.orgSettings) settings.orgSettings = {};
  const currentCfg = normalizeMobileConfig(settings.orgSettings.mobileAppPermissions || {});

  const permKey = normalizeMobilePermKey(
    grantSpec.permissionKey ||
    grantSpec.permKey ||
    decidedRequest.permissionKey ||
    decidedRequest.permKey
  );
  if (!permKey) {
    return { applied: false, reason: 'invalid_permission_key' };
  }

  const empCode = String(decidedRequest.employeeCode || decidedRequest.code || '').trim();
  const empId = String(decidedRequest.employeeId || '').trim();
  const primaryEmpKey = empCode || empId;
  if (!primaryEmpKey) {
    return { applied: false, reason: 'missing_employee_identifier' };
  }

  const rawMode = String(
    grantSpec.durationMode ||
    grantSpec.unlockMode ||
    decidedRequest.durationMode ||
    (grantSpec.permanent ? 'permanent' : '') ||
    'hours'
  ).trim().toLowerCase();

  const startsAtIso =
    resolveGrantDateIso(grantSpec.startsAt || grantSpec.startDate || decidedRequest.startsAt, false) ||
    nowIso;
  const startMs = Date.parse(startsAtIso);
  let permanent = rawMode === 'permanent' || grantSpec.permanent === true;
  let expiresAtIso = null;
  let durationValue = grantSpec.durationValue !== undefined
    ? Number(grantSpec.durationValue)
    : (decidedRequest.durationValue !== undefined ? Number(decidedRequest.durationValue) : null);
  let durationUnit = rawMode;

  if (!permanent) {
    if (rawMode === 'date_range' || rawMode === 'custom_range' || grantSpec.expiresAt || grantSpec.endDate) {
      expiresAtIso = resolveGrantDateIso(
        grantSpec.expiresAt || grantSpec.endDate || decidedRequest.expiresAt || decidedRequest.endDate,
        true
      );
      if (!expiresAtIso) {
        expiresAtIso = new Date(startMs + 24 * 3600 * 1000).toISOString();
      }
      durationUnit = 'date_range';
    } else if (rawMode === 'minutes' || rawMode === 'minute') {
      const mins = Math.max(1, Number.isFinite(durationValue) && durationValue > 0 ? durationValue : 30);
      durationValue = mins;
      durationUnit = 'minutes';
      expiresAtIso = new Date(startMs + mins * 60 * 1000).toISOString();
    } else if (rawMode === 'days' || rawMode === 'day') {
      const days = Math.max(1, Number.isFinite(durationValue) && durationValue > 0 ? durationValue : 1);
      durationValue = days;
      durationUnit = 'days';
      expiresAtIso = new Date(startMs + days * 24 * 3600 * 1000).toISOString();
    } else {
      // hours default
      const hrs = Math.max(1, Number.isFinite(durationValue) && durationValue > 0 ? durationValue : 24);
      durationValue = hrs;
      durationUnit = 'hours';
      expiresAtIso = new Date(startMs + hrs * 3600 * 1000).toISOString();
    }
  } else {
    durationUnit = 'permanent';
    durationValue = null;
  }

  const grantRecord = {
    grantId: `tgrant_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    requestId: String(decidedRequest.id || ''),
    permKey,
    employeeId: empId || null,
    employeeCode: empCode || primaryEmpKey,
    employeeName: decidedRequest.employeeName ? String(decidedRequest.employeeName) : null,
    granted: true,
    permanent,
    durationMode: rawMode,
    durationValue,
    durationUnit,
    startsAt: startsAtIso,
    expiresAt: expiresAtIso,
    grantedBy: actorName,
    grantedAt: nowIso,
    note: String(grantSpec.note || decidedRequest.adminNotes || decidedRequest.reason || ''),
  };

  if (!currentCfg.timedEmployeeGrants[primaryEmpKey]) {
    currentCfg.timedEmployeeGrants[primaryEmpKey] = {};
  }
  currentCfg.timedEmployeeGrants[primaryEmpKey][permKey] = grantRecord;
  currentCfg.updatedAt = nowIso;

  const permLabel = decidedRequest.permissionLabel || permKey;
  const durationDesc = permanent
    ? 'بشكل دائم'
    : (durationUnit === 'date_range'
      ? `من ${startsAtIso.slice(0, 10)} إلى ${String(expiresAtIso).slice(0, 10)}`
      : `${durationValue} ${durationUnit === 'minutes' ? 'دقيقة' : (durationUnit === 'hours' ? 'ساعة' : 'يوم')}`);

  currentCfg.auditLog = [
    {
      id: `audit_${Date.now()}`,
      scope: 'timed_grant',
      target: `${grantRecord.employeeName || primaryEmpKey} (${permLabel})`,
      action: `إتاحة مؤقتة (${durationDesc}) بواسطة ${actorName}`,
      at: nowIso,
    },
    ...(currentCfg.auditLog || []),
  ].slice(0, 50);

  settings.orgSettings.mobileAppPermissions = currentCfg;
  settings.orgSettings.updatedAt = nowIso;

  return {
    applied: true,
    grant: grantRecord,
    mobileAppPermissions: currentCfg,
    durationDesc,
  };
}

export function revokeTimedPermissionGrantFromSettings({
  settings,
  empIdentifier,
  permKey,
  grantId,
  actorName = 'الإدارة العليا',
  nowIso = new Date().toISOString(),
}) {
  if (!settings || typeof settings !== 'object') return { revoked: false };
  if (!settings.orgSettings) settings.orgSettings = {};
  const currentCfg = normalizeMobileConfig(settings.orgSettings.mobileAppPermissions || {});
  const targetPermKey = permKey ? normalizeMobilePermKey(permKey) : null;
  let revoked = false;
  let revokedInfo = null;

  for (const [eKey, permsObj] of Object.entries(currentCfg.timedEmployeeGrants)) {
    const empMatches = !empIdentifier || eKey === String(empIdentifier).trim() ||
      Object.values(permsObj).some(g => g?.employeeId === empIdentifier || g?.employeeCode === empIdentifier);
    if (!empMatches && !grantId) continue;

    for (const [pKey, grant] of Object.entries(permsObj)) {
      const idMatches = grantId && grant?.grantId === String(grantId);
      const keyMatches = empMatches && (!targetPermKey || pKey === targetPermKey);
      if (idMatches || keyMatches) {
        revokedInfo = grant;
        delete permsObj[pKey];
        revoked = true;
      }
    }
    if (Object.keys(permsObj).length === 0) {
      delete currentCfg.timedEmployeeGrants[eKey];
    }
  }

  if (revoked) {
    currentCfg.updatedAt = nowIso;
    currentCfg.auditLog = [
      {
        id: `audit_${Date.now()}`,
        scope: 'timed_grant_revoke',
        target: `${revokedInfo?.employeeName || empIdentifier || ''} (${revokedInfo?.permKey || targetPermKey || ''})`,
        action: `سحب/إلغاء الإتاحة المؤقتة بواسطة ${actorName}`,
        at: nowIso,
      },
      ...(currentCfg.auditLog || []),
    ].slice(0, 50);
    settings.orgSettings.mobileAppPermissions = currentCfg;
    settings.orgSettings.updatedAt = nowIso;
  }

  return { revoked, revokedInfo, mobileAppPermissions: currentCfg };
}
