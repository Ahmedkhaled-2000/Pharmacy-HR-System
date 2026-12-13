/**
 * Zero-Rebound Fence & Timestamp-Authoritative Merge Helpers for Rosters & Employee Schedules.
 * Prevents delayed socket echoes or in-flight polls from reverting optimistic roster edits.
 */

const IN_FLIGHT_MAX_MS = 25000;
const POST_SETTLE_SHIELD_MS = 25000;
const RECENT_LOCAL_WINDOW_MS = 180000;

const inFlightEmployees = new Map(); // empId -> { startedAt, count, rosterIds: Set }
const settledEmployees = new Map(); // empId -> { settledAt, expiresAt, rosterIds: Set }
let beforeUnloadAttached = false;

function handleBeforeUnloadWhileSaving(e) {
  cleanupExpiredFences();
  if (inFlightEmployees.size === 0) {
    detachBeforeUnloadGuard();
    return undefined;
  }
  e.preventDefault();
  e.returnValue = 'جاري حفظ تعديل الجدول الشهري في السحابة، يرجى الانتظار لحظة قبل إعادة التحميل.';
  return e.returnValue;
}

function syncBeforeUnloadGuard() {
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
  if (inFlightEmployees.size > 0 && !beforeUnloadAttached) {
    window.addEventListener('beforeunload', handleBeforeUnloadWhileSaving);
    beforeUnloadAttached = true;
  } else if (inFlightEmployees.size === 0 && beforeUnloadAttached) {
    window.removeEventListener('beforeunload', handleBeforeUnloadWhileSaving);
    beforeUnloadAttached = false;
  }
}

function detachBeforeUnloadGuard() {
  if (typeof window === 'undefined' || typeof window.removeEventListener !== 'function') return;
  if (beforeUnloadAttached) {
    window.removeEventListener('beforeunload', handleBeforeUnloadWhileSaving);
    beforeUnloadAttached = false;
  }
}

function normId(val) {
  return val === undefined || val === null ? '' : String(val).trim();
}

function getTsMs(item) {
  if (!item || typeof item !== 'object') return 0;
  const candidates = [
    item.updatedAt,
    item.approvedAt,
    item.editedAt,
    item.modifiedAt,
    item.createdAt
  ];
  let best = 0;
  for (const c of candidates) {
    if (!c) continue;
    const ms = new Date(c).getTime();
    if (Number.isFinite(ms) && ms > best) best = ms;
  }
  return best;
}

function cleanupExpiredFences(now = Date.now()) {
  for (const [k, entry] of inFlightEmployees.entries()) {
    if (!entry || now - entry.startedAt > IN_FLIGHT_MAX_MS) {
      inFlightEmployees.delete(k);
    }
  }
  for (const [k, entry] of settledEmployees.entries()) {
    if (!entry || now > entry.expiresAt) {
      settledEmployees.delete(k);
    }
  }
  syncBeforeUnloadGuard();
}

/**
 * Returns true if any roster mutation is currently in flight to the server.
 */
export function hasPendingRosterMutations() {
  cleanupExpiredFences(Date.now());
  return inFlightEmployees.size > 0;
}

/**
 * Marks a roster/schedule mutation as in-flight for the given employee & roster IDs.
 */
export function markRosterMutationStarted(employeeId, rosterIds = []) {
  const empKey = normId(employeeId);
  const now = Date.now();
  cleanupExpiredFences(now);
  if (!empKey) return;
  const prev = inFlightEmployees.get(empKey);
  const nextSet = new Set(prev?.rosterIds || []);
  for (const rId of rosterIds || []) {
    const clean = normId(rId);
    if (clean) nextSet.add(clean);
  }
  inFlightEmployees.set(empKey, {
    startedAt: now,
    count: (prev?.count || 0) + 1,
    rosterIds: nextSet
  });
  syncBeforeUnloadGuard();
}

/**
 * Transitions an in-flight roster mutation into a brief post-ACK shield window.
 */
export function markRosterMutationSettled(employeeId, rosterIds = []) {
  const empKey = normId(employeeId);
  const now = Date.now();
  cleanupExpiredFences(now);
  if (!empKey) return;
  const inFlight = inFlightEmployees.get(empKey);
  if (inFlight) {
    if (inFlight.count <= 1) {
      inFlightEmployees.delete(empKey);
    } else {
      inFlight.count -= 1;
    }
  }
  const prevSettled = settledEmployees.get(empKey);
  const nextSet = new Set([...(inFlight?.rosterIds || []), ...(prevSettled?.rosterIds || [])]);
  for (const rId of rosterIds || []) {
    const clean = normId(rId);
    if (clean) nextSet.add(clean);
  }
  settledEmployees.set(empKey, {
    settledAt: now,
    expiresAt: now + POST_SETTLE_SHIELD_MS,
    rosterIds: nextSet
  });
  syncBeforeUnloadGuard();
}

/**
 * Returns true if the given employee currently has an active or recently settled roster edit.
 */
export function isRosterEmployeeProtected(employeeId) {
  const empKey = normId(employeeId);
  if (!empKey) return false;
  const now = Date.now();
  cleanupExpiredFences(now);
  return inFlightEmployees.has(empKey) || settledEmployees.has(empKey);
}

/**
 * Returns true if a roster item matches any protected employee or roster ID.
 */
export function isRosterRecordProtected(rosterObj) {
  if (!rosterObj || typeof rosterObj !== 'object') return false;
  const empKey = normId(rosterObj.employeeId);
  if (empKey && isRosterEmployeeProtected(empKey)) return true;
  const rId = normId(rosterObj.id);
  if (!rId) return false;
  const now = Date.now();
  cleanupExpiredFences(now);
  for (const entry of inFlightEmployees.values()) {
    if (entry.rosterIds?.has(rId)) return true;
  }
  for (const entry of settledEmployees.values()) {
    if (entry.rosterIds?.has(rId)) return true;
  }
  return false;
}

/**
 * Safely merges incoming full or partial roster arrays into local rosters without losing
 * protected/in-flight local edits or strictly newer local updates.
 */
export function mergeIncomingRostersSafely(localRosters = [], incomingRosters = []) {
  const localList = Array.isArray(localRosters) ? localRosters.filter(Boolean) : [];
  const incomingList = Array.isArray(incomingRosters) ? incomingRosters.filter(Boolean) : [];
  const now = Date.now();
  cleanupExpiredFences(now);

  const mergedById = new Map();
  for (const r of incomingList) {
    const id = normId(r.id);
    if (id) mergedById.set(id, r);
  }

  for (const loc of localList) {
    const id = normId(loc.id);
    if (!id) continue;
    const rem = mergedById.get(id);
    const isProtected = isRosterRecordProtected(loc);
    const locTs = getTsMs(loc);
    const remTs = rem ? getTsMs(rem) : 0;
    const isRecentLocal = locTs > 0 && now - locTs < RECENT_LOCAL_WINDOW_MS;

    if (!rem) {
      // Keep local protected or very recent roster until server confirms or tombstone removes it
      if (isProtected || (isRecentLocal && now - locTs < POST_SETTLE_SHIELD_MS * 3)) {
        mergedById.set(id, loc);
      }
      continue;
    }

    if (isProtected && locTs >= remTs) {
      mergedById.set(id, loc);
    } else if (isRecentLocal && locTs > remTs) {
      mergedById.set(id, loc);
    }
  }

  return Array.from(mergedById.values());
}

/**
 * Preserves existing employees when their local updatedAt is strictly newer than incoming
 * or when they are currently under a roster mutation fence.
 */
export function mergeIncomingEmployeesSafely(localEmployees = [], incomingEmployees = [], deletedIdsSet = new Set()) {
  const localList = Array.isArray(localEmployees) ? localEmployees.filter(Boolean) : [];
  const incomingList = Array.isArray(incomingEmployees) ? incomingEmployees.filter(Boolean) : [];
  const now = Date.now();
  cleanupExpiredFences(now);

  const localById = new Map();
  for (const e of localList) {
    const id = normId(e.id);
    if (id) localById.set(id, e);
  }

  const seenIds = new Set();
  const result = incomingList.map((rem) => {
    const id = normId(rem.id);
    if (!id) return rem;
    seenIds.add(id);
    const loc = localById.get(id);
    if (!loc) return rem;
    const locTs = getTsMs(loc);
    const remTs = getTsMs(rem);
    const isProtected = isRosterEmployeeProtected(id);
    const isRecent = locTs > 0 && now - locTs < RECENT_LOCAL_WINDOW_MS;
    if ((isProtected && locTs >= remTs) || (isRecent && locTs > remTs)) {
      return loc;
    }
    return rem;
  });

  // Re-append very recently created missing employees (mirrors existing behavior safely)
  for (const loc of localList) {
    const id = normId(loc.id);
    const code = normId(loc.code).toLowerCase();
    if (!id || seenIds.has(id)) continue;
    if (deletedIdsSet.has(id) || (code && deletedIdsSet.has(code)) || loc._isDeleted || loc.isDeleted || loc.status === 'deleted') {
      continue;
    }
    const locTs = getTsMs(loc);
    if (locTs > 0 && now - locTs < 120000) {
      result.push(loc);
    }
  }

  return result;
}

