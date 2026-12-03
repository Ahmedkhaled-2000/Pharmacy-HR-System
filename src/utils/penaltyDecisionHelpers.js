/**
 * Shared Penalty & Request Decision Authority Helpers (Zero-Rebound Architecture)
 * -----------------------------------------------------------------------------
 * Centralizes monotonic decisionRevision arithmetic, timestamp extraction,
 * terminal status classification, and consistent field-clearing patches across
 * frontend modules, normalizer, stateMerger, realtimeSync, and latePenaltyEngine.
 */

export const PENALTY_TERMINAL_STATUSES = [
  'approved',
  'rejected',
  'paid',
  'partial',
  'cancelled',
  'waived',
  'completed',
  'modified',
  'overridden'
];

export const PENALTY_TERMINAL_STATUS_SET = new Set(PENALTY_TERMINAL_STATUSES);

export function getDecisionRevision(item) {
  if (!item || typeof item !== 'object') return 0;
  const rev = Number(item.decisionRevision);
  return Number.isFinite(rev) && rev > 0 ? rev : 0;
}

/**
 * Computes the next monotonic decisionRevision from one or more related records
 * (e.g. lateIncident + matching shift + matching request) so any explicit
 * admin action always strictly supersedes previous states regardless of PC clock skew.
 */
export function nextDecisionRevision(...items) {
  let maxRev = 0;
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const rev = getDecisionRevision(item);
    if (rev > maxRev) maxRev = rev;
  }
  return maxRev + 1;
}

export function getDecisionTimestampMs(...items) {
  let best = 0;
  for (const item of items) {
    if (!item) continue;
    if (typeof item === 'string' || typeof item === 'number') {
      const ms = new Date(item).getTime();
      if (Number.isFinite(ms) && ms > best) best = ms;
      continue;
    }
    if (typeof item !== 'object') continue;
    const candidates = [
      item.decisionUpdatedAt,
      item.reactivatedAt,
      item.cancelledAt,
      item.waivedAt,
      item.modifiedAt,
      item.approvedAt,
      item.rejectedAt,
      item.decided_at,
      item.branchApprovedAt,
      item.branchRejectedAt,
      item.updatedAt,
      item.editedAt,
      item.createdAt
    ];
    for (const c of candidates) {
      if (!c) continue;
      const ms = new Date(c).getTime();
      if (Number.isFinite(ms) && ms > best) best = ms;
    }
  }
  return best;
}

/**
 * Compares authority between two versions of the same entity.
 * Primary key: monotonic decisionRevision (clock-skew proof).
 * Secondary key: latest decision timestamp in ms.
 */
export function compareDecisionAuthority(localItem, remoteItem) {
  const lRev = getDecisionRevision(localItem);
  const rRev = getDecisionRevision(remoteItem);
  if (lRev !== rRev) {
    return {
      winner: lRev > rRev ? 'local' : 'remote',
      reason: 'revision',
      lRev,
      rRev,
      lTime: getDecisionTimestampMs(localItem),
      rTime: getDecisionTimestampMs(remoteItem)
    };
  }
  const lTime = getDecisionTimestampMs(localItem);
  const rTime = getDecisionTimestampMs(remoteItem);
  if (lTime !== rTime) {
    return {
      winner: lTime > rTime ? 'local' : 'remote',
      reason: 'timestamp',
      lRev,
      rRev,
      lTime,
      rTime
    };
  }
  return { winner: 'tie', reason: 'tie', lRev, rRev, lTime, rTime };
}

export function isIncidentActivelyWaived(inc) {
  if (!inc || typeof inc !== 'object') return false;
  const st = String(inc.status || '').trim().toLowerCase();
  const isExplicitlyActive = Boolean(
    st !== 'cancelled' &&
    st !== 'waived' &&
    inc.isCancelled !== true &&
    inc.waived !== true &&
    (inc.isReactivated === true || st === 'approved' || st === 'modified' || st === 'overridden')
  );
  if (isExplicitlyActive) return false;
  // Pure permission-linked exemptions depend on the underlying permission remaining active;
  // they are NOT standalone admin manual waivers unless converted explicitly via `admin_perm_cancel_hours_only`.
  if (
    st === 'approved_permission_exempt' ||
    inc.waiverSource === 'system_permission' ||
    (
      String(inc.cancellationReason || '').includes('إذن معتمد') &&
      inc.waiverSource !== 'admin_manual_override' &&
      inc.waiverSource !== 'admin_perm_cancel_hours_only'
    )
  ) {
    return false;
  }
  return Boolean(
    st === 'cancelled' ||
    st === 'waived' ||
    inc.isCancelled === true ||
    inc.waived === true ||
    inc.waiverSource === 'admin_manual_override' ||
    inc.waiverSource === 'admin_perm_cancel_hours_only' ||
    inc.waiverType === 'admin' ||
    (inc.cancellationReason && !String(inc.cancellationReason).includes('سماح تلقائي'))
  );
}

export function isShiftActivelyWaived(shift) {
  if (!shift || typeof shift !== 'object') return false;
  if (shift.latePenaltyExempt === false && shift.latePenaltyWaived === false && shift.isReactivated === true) {
    return false;
  }
  return Boolean(
    shift.latePenaltyWaived === true ||
    (shift.latePenaltyExempt === true &&
      (shift.waiveReason || shift.modifiedBy || shift.cancellationReason || shift.waivedAt) &&
      !String(shift.waiveReason || '').includes('سماح تلقائي'))
  );
}

export function buildWaivedIncidentFields({
  reason = 'استثناء يدوي بقرار الإدارة',
  nowIso = new Date().toISOString(),
  actor = { userId: 'admin', userName: 'الإدارة العليا', role: 'admin' },
  revision,
  waiverSource = 'admin_manual_override',
  waiverLabel = '👔 إلغاء بقرار الإدارة (استثناء يدوي)',
  actionLabel = 'إلغاء بقرار الإدارة',
  objection = undefined
} = {}) {
  const fields = {
    status: 'cancelled',
    isCancelled: true,
    waived: true,
    isReactivated: false,
    reactivatedAt: null,
    isConfirmedByAdmin: true,
    waiverSource,
    waiverType: 'admin',
    waiverLabel,
    actionType: 'grace',
    actionLabel,
    deductionMinutes: 0,
    deductionHours: 0,
    penaltyAmount: 0,
    cancellationReason: reason,
    overrideReason: reason,
    cancelledBy: actor,
    modifiedBy: actor,
    cancelledAt: nowIso,
    waivedAt: nowIso,
    modifiedAt: nowIso,
    updatedAt: nowIso,
    decisionUpdatedAt: nowIso,
    decisionSource: waiverSource === 'admin_objection_approval' ? 'admin_objection' : 'admin_manual'
  };
  if (Number.isFinite(revision)) fields.decisionRevision = revision;
  if (objection !== undefined) fields.objection = objection;
  return fields;
}

export function buildActiveIncidentFields({
  nowIso = new Date().toISOString(),
  actor = { userId: 'admin', userName: 'الإدارة العليا', role: 'admin' },
  revision,
  status = 'approved',
  decisionSource = 'admin_reactivated',
  overrideReason = 'تفعيل الجزاء وإلغاء الاستثناء بقرار الإدارة'
} = {}) {
  const fields = {
    status,
    isCancelled: false,
    waived: false,
    isReactivated: true,
    reactivatedAt: nowIso,
    isConfirmedByAdmin: true,
    waiverSource: null,
    waiverType: null,
    waiverLabel: null,
    cancelledBy: null,
    cancelledAt: null,
    waivedAt: null,
    cancellationReason: '',
    objection: null,
    modifiedBy: actor,
    modifiedAt: nowIso,
    updatedAt: nowIso,
    decisionUpdatedAt: nowIso,
    decisionSource,
    overrideReason
  };
  if (Number.isFinite(revision)) fields.decisionRevision = revision;
  return fields;
}

export function buildWaivedShiftFields({
  reason = 'استثناء لائحي بقرار الإدارة',
  nowIso = new Date().toISOString(),
  revision,
  prevStatusLabel
} = {}) {
  const fields = {
    latePenaltyExempt: true,
    latePenaltyWaived: true,
    isReactivated: false,
    latePenaltyReactivated: false,
    reactivatedAt: null,
    waiveReason: reason,
    cancellationReason: reason,
    waivedAt: nowIso,
    updatedAt: nowIso,
    decisionUpdatedAt: nowIso,
    penaltyAmount: 0
  };
  if (prevStatusLabel !== undefined) {
    fields.statusLabel = prevStatusLabel
      ? (String(prevStatusLabel).includes('(معفى لائحي)') ? prevStatusLabel : `${prevStatusLabel} (معفى لائحي)`)
      : 'معفى لائحي';
  }
  if (Number.isFinite(revision)) fields.decisionRevision = revision;
  return fields;
}

export function buildActiveShiftFields({
  nowIso = new Date().toISOString(),
  revision,
  prevStatusLabel
} = {}) {
  const fields = {
    latePenaltyExempt: false,
    latePenaltyWaived: false,
    isReactivated: true,
    latePenaltyReactivated: true,
    reactivatedAt: nowIso,
    waiveReason: '',
    waivedAt: null,
    cancellationReason: '',
    updatedAt: nowIso,
    decisionUpdatedAt: nowIso
  };
  if (prevStatusLabel !== undefined) {
    fields.statusLabel = prevStatusLabel
      ? String(prevStatusLabel).replace(/\s*\(معفى لائحي\)/g, '').trim()
      : undefined;
  }
  if (Number.isFinite(revision)) fields.decisionRevision = revision;
  return fields;
}
