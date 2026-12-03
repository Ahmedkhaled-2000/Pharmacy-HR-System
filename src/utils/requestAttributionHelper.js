/**
 * Request Attribution & Decision Identity Helper
 * Resolves exact employee identities, branch managers, and higher management authorities.
 */

export function formatArabicDateTime(dateVal) {
  if (!dateVal) return '—';
  const d = new Date(dateVal);
  if (isNaN(d.getTime())) return String(dateVal);
  return d.toLocaleString('ar-EG-u-nu-latn', {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true
  });
}

/**
 * Determines whether a request was originally submitted/created by a Branch Manager
 * rather than submitted by an employee and later approved by the Branch Manager.
 */
export function isBranchCreatedRequest(req) {
  if (!req || typeof req !== 'object') return false;
  const detailsStr = typeof req.details === 'string' ? req.details : '';
  const reasonStr = typeof req.reason === 'string' ? req.reason : '';
  const reqId = String(req.id || '');
  return Boolean(
    req.submittedByBranchManager ||
    req.createdRole === 'branch' ||
    req.createdRole === 'branch_manager' ||
    req.creatorRole === 'branch' ||
    req.creatorRole === 'branch_manager' ||
    req.createdBy === 'branch' ||
    req.senderRole === 'branch' ||
    req.submittedBy === 'branch_manager' ||
    req.submittedBy === 'branch' ||
    req.issuedByRole === 'branch' ||
    req.branchManagerStatus === 'branch_sent' ||
    req.branchStatus === 'branch_sent' ||
    req.type === 'disciplinary_penalty' ||
    req.type === 'roster_update' ||
    req.type === 'roster_edit' ||
    req.type === 'roster_edit_request' ||
    reqId.startsWith('perm_exc_') ||
    ((reqId.startsWith('req_leave_') || reqId.startsWith('req_punch_') || reqId.startsWith('req_bonus_')) &&
      (req.targetApproval === 'admin_only' || req.applyOnlyToBranch === true || req.branchApproved === true)) ||
    reasonStr.includes('مرفوع من مدير الفرع') ||
    detailsStr.includes('قام مدير فرع') ||
    detailsStr.includes('مدير الفرع')
  );
}

/**
 * Resolves the exact Branch Stage display status, actor, and immutable timestamp.
 * Never falls back to mutable `updatedAt` so background syncs/audits cannot corrupt approval timestamps.
 */
export function resolveBranchStageDisplay(req, state, options = {}) {
  if (!req) {
    return {
      kind: 'pending',
      badgeText: '⏳ بانتظار المراجعة',
      actor: { name: 'مدير الفرع', role: 'مدير الفرع', id: null },
      timestamp: null,
      timestampLabel: '⏱️ التوقيت بالثانية:',
      showDetailsBox: false
    };
  }

  const {
    isBranchNotReq = false,
    isWithoutManager = false
  } = options;

  const branchCreated = isBranchCreatedRequest(req);
  const actor = resolveBranchDecisionActor(req, state);

  if (branchCreated) {
    return {
      kind: 'submitted',
      badgeText: '🏢 مرسل من مدير الفرع',
      actor,
      actorLabel: '👤 مرسل الطلب:',
      timestamp: req.branchSubmittedAt || req.branchApprovedAt || req.createdAt || null,
      timestampLabel: '⏱️ توقيت الإرسال بالثانية:',
      showDetailsBox: true
    };
  }

  if (
    req.managerComment === 'الفرع بدون مدير' ||
    req.managerStatus === 'skipped' ||
    req.branchApprovalStatus === 'skipped' ||
    isWithoutManager
  ) {
    return {
      kind: 'without_manager',
      badgeText: '🏢 بدون مدير فرع',
      actor,
      actorLabel: '👤 المسؤول المعتمد:',
      timestamp: null,
      timestampLabel: '⏱️ التوقيت بالثانية:',
      showDetailsBox: false
    };
  }

  if (isBranchNotReq) {
    return {
      kind: 'admin_only',
      badgeText: '🔒 موجهة للإدارة العليا فقط',
      actor,
      actorLabel: '👤 المسؤول المعتمد:',
      timestamp: null,
      timestampLabel: '⏱️ التوقيت بالثانية:',
      showDetailsBox: false
    };
  }

  const hasExplicitBranchReject = Boolean(
    req.branchRejected ||
    req.branchApprovalStatus === 'rejected' ||
    req.managerStatus === 'rejected' ||
    req.branchDecision === 'rejected' ||
    (req.branchApproved === false && (req.branchRejectedAt || req.branchDecision === 'rejected'))
  );

  if (hasExplicitBranchReject) {
    return {
      kind: 'rejected',
      badgeText: '❌ لم يوافق مدير الفرع',
      actor,
      actorLabel: '👤 مسؤول الفرع:',
      timestamp: req.branchRejectedAt || null,
      timestampLabel: '⏱️ توقيت القرار بالثانية:',
      showDetailsBox: true
    };
  }

  const hasBranchApproval = Boolean(
    req.branchApproved ||
    req.branchApprovalStatus === 'approved' ||
    req.managerStatus === 'approved' ||
    req.branchDecision === 'approved' ||
    req.branchApprovedAt
  );

  if (hasBranchApproval) {
    const isAutoAdminBypass = Boolean(
      req.branchAutoApprovedByAdmin ||
      (!req.branchApprovedAt && (req.adminApproved || req.status === 'approved'))
    );
    if (isAutoAdminBypass && !req.branchApprovedAt) {
      return {
        kind: 'auto_admin',
        badgeText: '⚡ اعتماد مباشر من الإدارة العليا',
        actor: { name: 'تم التجاوز والاعتماد من الإدارة العليا', role: 'اعتماد إداري مباشر', id: null },
        actorLabel: '👤 مسار الاعتماد:',
        timestamp: null,
        timestampLabel: '⏱️ التوقيت بالثانية:',
        fallbackTimeText: '— (اعتُمد مباشرة من الإدارة العليا)',
        showDetailsBox: true
      };
    }
    return {
      kind: 'approved',
      badgeText: '🟢 معتمد وموافق عليه',
      actor,
      actorLabel: '👤 المسؤول المعتمد:',
      timestamp: req.branchApprovedAt || null,
      timestampLabel: '⏱️ التوقيت بالثانية:',
      fallbackTimeText: '— (غير مسجل تاريخياً)',
      showDetailsBox: true
    };
  }

  return {
    kind: 'pending',
    badgeText: '⏳ بانتظار المراجعة',
    actor,
    actorLabel: '👤 المسؤول المعتمد:',
    timestamp: null,
    timestampLabel: '⏱️ التوقيت بالثانية:',
    showDetailsBox: false
  };
}

/**
 * Resolves the exact Higher Management decision timestamp without falling back to mutable `updatedAt`.
 */
export function resolveHigherMgmtStageTimestamp(req) {
  if (!req || typeof req !== 'object') return null;
  const st = String(req.status || '').trim().toLowerCase();
  if (st === 'rejected' || req.isRejected) {
    return req.rejectedAt || null;
  }
  if (st === 'cancelled' || st === 'waived' || req.isCancelled || req.waived) {
    return req.cancelledAt || req.waivedAt || req.approvedAt || null;
  }
  return req.approvedAt || req.adminApprovedAt || null;
}

/**
 * Formats human-readable elapsed duration between two ISO timestamps (when valid and chronological).
 */
export function formatElapsedArabicDuration(fromIso, toIso) {
  if (!fromIso || !toIso) return null;
  const t1 = new Date(fromIso).getTime();
  const t2 = new Date(toIso).getTime();
  if (!Number.isFinite(t1) || !Number.isFinite(t2) || t2 < t1) return null;
  const diffSec = Math.floor((t2 - t1) / 1000);
  if (diffSec < 60) return `${diffSec} ثانية`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} دقيقة`;
  const hrs = Math.floor(diffMin / 60);
  const remMin = diffMin % 60;
  if (hrs < 24) return remMin > 0 ? `${hrs} س و ${remMin} د` : `${hrs} ساعة`;
  const days = Math.floor(hrs / 24);
  const remHrs = hrs % 24;
  return remHrs > 0 ? `${days} يوم و ${remHrs} س` : `${days} يوم`;
}

/**
 * Resolves the designated Branch Manager for a given branch from state data.
 */
export function resolveBranchManager(branchId, state) {
  if (!branchId || !state) {
    return { name: 'مدير الفرع', role: 'مدير الفرع', id: null, code: null };
  }

  const bIdStr = String(branchId).trim();
  const branches = state.branches || [];
  const employees = state.employees || [];

  const branch = branches.find(
    (b) => String(b.id) === bIdStr || String(b.branchCode) === bIdStr || b.name === bIdStr
  );

  // 1. If branch has managerName directly
  if (branch?.managerName && !['مدير الفرع', 'branch', 'none', ''].includes(branch.managerName.trim())) {
    return {
      name: branch.managerName,
      role: branch.name ? `مدير فرع (${branch.name})` : 'مدير الفرع',
      id: branch.managerId || null,
      code: branch.managerCode || null
    };
  }

  // 2. If branch has managerId, look up in employees
  if (branch?.managerId && branch.managerId !== 'none' && String(branch.managerId).trim() !== '') {
    const mgrEmp = employees.find(
      (e) => String(e.id) === String(branch.managerId) || (e.code && String(e.code) === String(branch.managerId))
    );
    if (mgrEmp?.name) {
      return {
        name: mgrEmp.name,
        role: mgrEmp.jobTitle || (branch.name ? `مدير فرع (${branch.name})` : 'مدير الفرع'),
        id: mgrEmp.id,
        code: mgrEmp.code
      };
    }
  }

  // 3. Fallback: Search employees assigned to this branch who have jobTitle 'مدير فرع' or isBranchManager
  const branchEmp = employees.find(
    (e) =>
      (String(e.branchId || '') === bIdStr ||
        (e.branchesDetails && e.branchesDetails.some((bd) => String(bd.branchId) === bIdStr))) &&
      (e.isBranchManager ||
        String(e.jobTitle || '').includes('مدير فرع') ||
        String(e.jobTitle || '').includes('مدير إداري'))
  );

  if (branchEmp?.name) {
    return {
      name: branchEmp.name,
      role: branchEmp.jobTitle || (branch?.name ? `مدير فرع (${branch.name})` : 'مدير الفرع'),
      id: branchEmp.id,
      code: branchEmp.code
    };
  }

  return {
    name: branch?.name ? `مدير فرع (${branch.name})` : 'مدير الفرع',
    role: 'مدير الفرع',
    id: null,
    code: null
  };
}

/**
 * Resolves the Branch Decision Actor (who approved/rejected on branch level).
 */
export function resolveBranchDecisionActor(req, state) {
  if (!req) return { name: 'مدير الفرع', role: 'مدير الفرع', id: null };

  const rawName = String(req.branchApproverName || '').trim();
  const isGeneric = !rawName || ['مدير الفرع', 'branch', 'branch_manager', 'مدير فرع', 'الإدارة', 'admin'].includes(rawName.toLowerCase());

  // If a specific, non-generic name is already recorded on the request
  if (!isGeneric) {
    return {
      name: rawName,
      role: req.branchApproverRole || 'مدير الفرع',
      id: req.branchApproverId || null
    };
  }

  // If request was submitted by a branch manager
  if (req.submittedByBranchManager && req.creatorName) {
    return {
      name: req.creatorName,
      role: req.creatorRole || 'مدير الفرع',
      id: req.creatorId || null
    };
  }

  // Dynamically resolve manager from branch
  const effectiveBranchId = req.branchId || req.targetBranchId || (state?.employees || []).find(e => String(e.id) === String(req.employeeId))?.branchId;
  return resolveBranchManager(effectiveBranchId, state);
}

/**
 * Resolves Higher Management Decision Actor.
 * Intelligently identifies if an employee with Top Management permissions made the decision,
 * or if it was Dr. Saif / Executive Owner.
 */
export function resolveHigherManagementActor(req, state) {
  if (!req) {
    return {
      name: 'د/ سيف مقرب (المدير العام والمالك)',
      role: 'المالك والمشرف العام',
      id: 'admin'
    };
  }

  const isRejected = req.status === 'rejected';
  const rawName = isRejected ? (req.rejectedBy || '') : (req.approvedBy || '');
  const rawId = isRejected ? (req.rejectorId || '') : (req.approverId || '');
  const rawRole = isRejected ? (req.rejectorRole || '') : (req.approverRole || '');

  const cleanName = String(rawName).trim();
  const cleanId = String(rawId).trim();

  const employees = state?.employees || [];
  const orgSettings = state?.orgSettings || {};
  const empUnified = orgSettings?.employeeUnifiedAccess || {};

  // 1. Check if approverId or rawName matches an authorized employee in state
  const matchedEmp = employees.find(
    (e) =>
      (cleanId && (String(e.id) === cleanId || String(e.code) === cleanId)) ||
      (cleanName && (e.name?.trim() === cleanName || (e.code && String(e.code) === cleanName)))
  );

  if (matchedEmp) {
    const uAccess = matchedEmp.unifiedAccess || empUnified[String(matchedEmp.id)] || empUnified[String(matchedEmp.code)];
    const hasTopMgmt = uAccess?.permissions?.topManagement?.enabled === true || 
                       uAccess?.topManagement?.enabled === true ||
                       matchedEmp.role === 'admin' || matchedEmp.role === 'owner';

    const roleSuffix = hasTopMgmt ? ' (صلاحية إدارة عليا)' : ' (الإدارة العليا)';
    return {
      name: matchedEmp.name,
      role: rawRole || `${matchedEmp.jobTitle || 'إدارة'}${roleSuffix}`,
      id: matchedEmp.id,
      code: matchedEmp.code
    };
  }

  // 2. Check if cleanName is a generic placeholder ('الإدارة', 'الإدارة العليا', 'admin', 'owner', '')
  const genericTokens = ['الإدارة', 'الادارة', 'الإدارة العليا', 'الادارة العليا', 'admin', 'owner', 'super_admin', 'super admin', ''];
  if (genericTokens.includes(cleanName.toLowerCase())) {
    return {
      name: 'د/ سيف مقرب (المدير العام والمالك)',
      role: 'المالك والمشرف العام',
      id: 'admin',
      isOwner: true
    };
  }

  // 3. If explicit non-generic name was provided
  return {
    name: cleanName,
    role: rawRole || 'الإدارة العليا',
    id: cleanId || 'admin'
  };
}
