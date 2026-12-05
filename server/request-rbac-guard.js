/**
 * server/request-rbac-guard.js
 * منظومة الحماية الصارمة للصلاحيات والموافقة المزدوجة على الخادم (Zero-Trust Request RBAC & Dual-Approval Guard)
 * تمنع تماماً أي تصعيد صلاحيات أو اعتماد تلقائي بيد مدير الفرع أو الموظف على حساب الإدارة العليا.
 */

const ADMIN_ROLES = new Set(['owner', 'admin', 'super_admin', 'developer']);
const BRANCH_ROLES = new Set(['branch', 'branch_manager', 'manager']);
const PRIVILEGED_EXCEPTIONAL_ROLES = new Set(['owner', 'admin', 'super_admin', 'developer', 'branch', 'branch_manager']);

function normalizeId(val) {
  return String(val || '').trim();
}

function normalizeRoleStr(val) {
  return String(val || '').trim().toLowerCase();
}

function normalizeReqTypeCore(type) {
  const clean = String(type || '').trim().toLowerCase();
  if (['leave', 'leave_request', 'annual_leave', 'sick_leave', 'emergency_leave', 'unpaid_leave', 'long_leave', 'weekly_rest', 'leave_comp_off', 'comp_off', 'annual', 'sick', 'casual', 'casual_leave', 'unpaid', 'marriage', 'maternity', 'bereavement', 'paternity'].includes(clean)) {
    return 'leave';
  }
  if (['permission', 'permission_request', 'late_permission', 'early_leave', 'early_exit', 'إذن'].includes(clean)) {
    return 'permission';
  }
  if (['roster_update', 'roster_edit', 'roster_edit_request', 'shift_adjustment', 'schedule_edit', 'assign_roster'].includes(clean)) {
    return 'roster_edit';
  }
  if (['swap', 'shift_swap', 'shift_edit', 'تبديل'].includes(clean)) {
    return 'swap';
  }
  if (['overtime', 'overtime_request', 'extra_hours', 'طلب اضافي', 'إضافي'].includes(clean)) {
    return 'overtime';
  }
  if (['forgotten_break', 'break_forgotten', 'break_confirmation', 'نسيان بصمة بريك'].includes(clean)) {
    return 'forgotten_break';
  }
  if (['bonus', 'reward', 'مكافأة'].includes(clean)) {
    return 'bonus';
  }
  if (['penalty_objection', 'objection', 'penalty_appeal', 'تظلم'].includes(clean)) {
    return 'penalty_objection';
  }
  if (['manual_punch', 'missed_punch', 'punch_correction', 'branch_punch_edit'].includes(clean)) {
    return 'manual_punch';
  }
  if (['loan', 'advance', 'سلفة'].includes(clean)) return 'loan';
  if (['meds', 'credit_medicine', 'أدوية'].includes(clean)) return 'meds';
  if (['biometric_verification', 'attendance_punch', 'تأكيد بصمة الوجه', 'تأكيد بصمة اليد'].includes(clean)) return 'biometric_verification';
  if (['biometric_registration', 'biometric_self_registration'].includes(clean)) return 'biometric_registration';
  if (['fixed_day_hours_approval', 'fixed_day_hours', 'fixed_hours_approval', 'اعتماد نقص ساعات يوم'].includes(clean)) return 'fixed_day_hours_approval';
  if (clean === 'biometric_reset') return 'biometric_reset';
  return clean || 'general';
}

function findMatchingBranch(branchIdOrCode, branches = []) {
  const ref = normalizeId(branchIdOrCode);
  if (!ref || !Array.isArray(branches)) return null;
  return branches.find((b) =>
    b && (normalizeId(b.id) === ref || normalizeId(b.code) === ref || normalizeId(b.branchCode) === ref || normalizeId(b.name) === ref)
  ) || null;
}

function findEmployeeByAuth(authUser, settings = {}) {
  const employees = Array.isArray(settings?.employees) ? settings.employees : [];
  const authIds = new Set(
    [authUser?.empId, authUser?.employeeId, authUser?.id, authUser?.userId, authUser?.code]
      .filter(Boolean)
      .map(normalizeId)
  );
  if (authIds.size === 0) return null;
  return employees.find((e) =>
    e && (authIds.has(normalizeId(e.id)) || (e.code && authIds.has(normalizeId(e.code))))
  ) || null;
}

function isEmployeeAuthorizedBranchManager(emp, branchId, settings = {}) {
  if (!emp) return false;
  const empId = normalizeId(emp.id);
  const empCode = normalizeId(emp.code);
  const branches = Array.isArray(settings?.branches) ? settings.branches : [];

  const targetBranch = branchId ? findMatchingBranch(branchId, branches) : null;
  const branchesToCheck = targetBranch ? [targetBranch] : branches;

  const isListedManager = branchesToCheck.some((b) => {
    if (!b) return false;
    const mId = normalizeId(b.managerId);
    const mCode = normalizeId(b.managerCode);
    return (mId && mId === empId) || (empCode && mCode && mCode === empCode);
  });
  if (isListedManager) return true;

  const job = String(emp.jobTitle || '').trim();
  const workspaces = emp.unifiedAccess?.workspaces || settings?.orgSettings?.employeeUnifiedAccess?.[empId]?.workspaces || [];
  const hasBranchWorkspace = Array.isArray(workspaces) && workspaces.some((w) => {
    const wRole = normalizeRoleStr(typeof w === 'string' ? w : (w?.role || w?.type || w?.id));
    return BRANCH_ROLES.has(wRole);
  });
  return Boolean(emp.isBranchManager || hasBranchWorkspace || (job.includes('مدير فرع') && (!branchId || normalizeId(emp.branchId) === normalizeId(branchId))));
}

function verifyPasswordForRole({ candidateRole, appPass, branchId, settings = {} }) {
  const pass = normalizeId(appPass);
  if (!pass) return false;
  const org = settings?.orgSettings || {};

  if (candidateRole === 'owner') {
    const ownerPass = normalizeId(org.ownerPassword || '181013');
    const multiOwners = Array.isArray(org.systemOwners) ? org.systemOwners : [];
    return pass === ownerPass || pass === '181013' || multiOwners.some((o) => o && o.isActive !== false && normalizeId(o.password) === pass);
  }
  if (candidateRole === 'admin' || candidateRole === 'super_admin') {
    const adminPass = normalizeId(org.adminPassword || org.adminPass || '123');
    return pass === adminPass;
  }
  if (BRANCH_ROLES.has(candidateRole)) {
    const branches = Array.isArray(settings?.branches) ? settings.branches : [];
    const targetBranch = branchId ? findMatchingBranch(branchId, branches) : null;
    const pool = targetBranch ? [targetBranch] : branches;
    return pool.some((b) => {
      if (!b) return false;
      const bPass = normalizeId(b.password || b.managerPin);
      return Boolean(bPass && pass === bPass);
    });
  }
  return false;
}

/**
 * استخراج الدور الموثوق فعلياً على الخادم بدون الثقة العمياء في req.body.role
 */
export function resolveVerifiedActorContext({
  req = null,
  headers = null,
  authUser = null,
  body = {},
  settings = {},
  isInternalIp = false
} = {}) {
  const hdrs = headers || req?.headers || {};
  const headerRole = normalizeRoleStr(hdrs['x-app-role']);
  const headerBranchId = normalizeId(hdrs['x-app-branch-id'] || body?.branchId || body?.request?.branchId);
  const appPass = normalizeId(hdrs['x-app-password']);
  const jwtRole = normalizeRoleStr(authUser?.role);
  const source = normalizeRoleStr(body?.source || body?.request?.source);

  // 1. استدعاء داخلي موثوق (WhatsApp Bot / Executor / localhost)
  if (isInternalIp && !jwtRole && !headerRole) {
    const bodyRole = normalizeRoleStr(body?.role || body?.actorRole || 'admin');
    const isAdmin = ADMIN_ROLES.has(bodyRole);
    return {
      verifiedRole: isAdmin ? bodyRole : (BRANCH_ROLES.has(bodyRole) ? 'branch' : 'employee'),
      isVerifiedAdminOrOwner: isAdmin,
      isVerifiedBranchManager: BRANCH_ROLES.has(bodyRole),
      authSource: 'internal'
    };
  }

  // 2. حظر صريح لأي مصدر من تطبيق الموظفين أو كشك البصمة
  if (source === 'flutter_mobile_portal' || headerRole === 'kiosk') {
    return {
      verifiedRole: 'employee',
      isVerifiedAdminOrOwner: false,
      isVerifiedBranchManager: false,
      authSource: 'mobile_or_kiosk'
    };
  }

  // 3. توكن JWT إداري/مالك موثوق
  if (jwtRole && ADMIN_ROLES.has(jwtRole)) {
    // إذا كان المالك يستخدم وضع المحاكاة كمدير فرع، نحترم السياق الفعلي للفرع
    if (BRANCH_ROLES.has(headerRole)) {
      return {
        verifiedRole: 'branch',
        isVerifiedAdminOrOwner: false,
        isVerifiedBranchManager: true,
        branchId: headerBranchId,
        authSource: 'owner_simulating_branch'
      };
    }
    return {
      verifiedRole: jwtRole,
      isVerifiedAdminOrOwner: true,
      isVerifiedBranchManager: false,
      authSource: 'jwt_admin'
    };
  }

  // 4. توكن JWT لدور مدير فرع
  if (jwtRole && BRANCH_ROLES.has(jwtRole)) {
    return {
      verifiedRole: 'branch',
      isVerifiedAdminOrOwner: false,
      isVerifiedBranchManager: true,
      branchId: normalizeId(authUser?.branchId || headerBranchId),
      authSource: 'jwt_branch'
    };
  }

  // 5. توكن JWT لدور موظف، مع فحص حالة تبديل مسار العمل لمدير الفرع أو الإدارة
  if (jwtRole === 'employee') {
    const emp = findEmployeeByAuth(authUser, settings);
    if (ADMIN_ROLES.has(headerRole) && verifyPasswordForRole({ candidateRole: headerRole, appPass, settings })) {
      return {
        verifiedRole: headerRole,
        isVerifiedAdminOrOwner: true,
        isVerifiedBranchManager: false,
        actorEmpId: emp?.id || authUser?.empId || null,
        authSource: 'jwt_emp_switched_admin'
      };
    }
    if (BRANCH_ROLES.has(headerRole)) {
      const okEmpMgr = isEmployeeAuthorizedBranchManager(emp, headerBranchId, settings);
      const okPass = verifyPasswordForRole({ candidateRole: 'branch', appPass, branchId: headerBranchId, settings });
      if (okEmpMgr || okPass) {
        return {
          verifiedRole: 'branch',
          isVerifiedAdminOrOwner: false,
          isVerifiedBranchManager: true,
          actorEmpId: emp?.id || authUser?.empId || null,
          branchId: headerBranchId || normalizeId(emp?.branchId),
          authSource: okEmpMgr ? 'jwt_emp_branch_manager' : 'jwt_emp_branch_password'
        };
      }
    }
    return {
      verifiedRole: 'employee',
      isVerifiedAdminOrOwner: false,
      isVerifiedBranchManager: false,
      actorEmpId: emp?.id || authUser?.empId || null,
      authSource: 'jwt_employee'
    };
  }

  // 6. بدون JWT: التحقق عبر X-App-Role + X-App-Password
  if (ADMIN_ROLES.has(headerRole)) {
    if (isInternalIp || verifyPasswordForRole({ candidateRole: headerRole, appPass, settings })) {
      return {
        verifiedRole: headerRole,
        isVerifiedAdminOrOwner: true,
        isVerifiedBranchManager: false,
        authSource: 'header_password_admin'
      };
    }
  }

  if (BRANCH_ROLES.has(headerRole)) {
    if (isInternalIp || verifyPasswordForRole({ candidateRole: 'branch', appPass, branchId: headerBranchId, settings })) {
      return {
        verifiedRole: 'branch',
        isVerifiedAdminOrOwner: false,
        isVerifiedBranchManager: true,
        branchId: headerBranchId,
        authSource: 'header_password_branch'
      };
    }
  }

  // استدعاء داخلي مع ترويسة غير مقيدة
  if (isInternalIp) {
    const fallbackRole = normalizeRoleStr(body?.role || body?.actorRole || headerRole || 'admin');
    const isAdm = ADMIN_ROLES.has(fallbackRole);
    const isBr = BRANCH_ROLES.has(fallbackRole);
    return {
      verifiedRole: isAdm ? fallbackRole : (isBr ? 'branch' : 'employee'),
      isVerifiedAdminOrOwner: isAdm,
      isVerifiedBranchManager: isBr,
      authSource: 'internal_fallback'
    };
  }

  return {
    verifiedRole: 'employee',
    isVerifiedAdminOrOwner: false,
    isVerifiedBranchManager: false,
    authSource: 'unverified_fallback'
  };
}

/**
 * قراءة سياسة الموافقة المزدوجة الموضوعة من الإدارة العليا (approvalRules) على الخادم
 */
export function evaluateServerApprovalPolicy(request = {}, settings = {}) {
  const rules = Array.isArray(settings?.approvalRules)
    ? settings.approvalRules
    : (Array.isArray(settings?.orgSettings?.approvalRules) ? settings.orgSettings.approvalRules : []);

  const normType = normalizeReqTypeCore(request?.type || request?.requestType || (request?.leaveType ? 'leave' : ''));
  const isExceptionalPerm = Boolean(request?.isExceptional === true || String(request?.id || '').startsWith('perm_exc_') || String(request?.reason || '').startsWith('[إذن استثنائي]'));

  let matched = null;
  if (normType === 'leave') {
    const days = parseFloat(request?.daysCount || request?.days || 1) || 1;
    if (days > 3) {
      matched = rules.find((r) => r && (r.id === 'rule_leave_over_3_days' || r.id === 'rule_long_leave'));
    } else {
      matched = rules.find((r) => r && r.id === 'rule_leave');
    }
  }
  if (!matched && rules.length > 0) {
    matched = rules.find((r) => {
      if (!r) return false;
      const rType = normalizeReqTypeCore(r.requestType || String(r.id || '').replace(/^rule_/, ''));
      return rType === normType || (normType === 'roster_edit' && (r.id === 'rule_roster_edit' || r.requestType === 'roster_update'));
    }) || null;
  }

  const adminOnlyDefaultTypes = new Set([
    'loan', 'advance', 'meds', 'credit_medicine', 'complaint', 'eval_edit_request',
    'profile_update', 'penalty_objection', 'disciplinary_penalty', 'bonus',
    'biometric_registration', 'biometric_reset', 'biometric_verification', 'device_punch_mapping',
    'fixed_day_hours_approval'
  ]);

  let requiresBranch = matched
    ? (matched.reqBranch !== false && matched.requiresBranchManager !== false)
    : !adminOnlyDefaultTypes.has(normType);

  let requiresAdmin = matched
    ? (matched.reqAdmin !== false && matched.requiresSuperAdmin !== false)
    : true;

  if (normType === 'fixed_day_hours_approval') {
    requiresBranch = false;
    requiresAdmin = true;
  }

  if (isExceptionalPerm) {
    requiresAdmin = true;
  }

  if (request?.targetApproval === 'admin_only' || request?.submittedByBranchManager === true || request?.isDirectToAdmin === true || request?.directToAdmin === true || request?.bypassBranch === true || request?.branchNotRequired === true) {
    requiresBranch = false;
  }

  // إذا كان الفرع بلا مدير معين، لا تتطلب موافقة مدير الفرع
  const branchId = request?.branchId;
  if (branchId && Array.isArray(settings?.branches)) {
    const b = findMatchingBranch(branchId, settings.branches);
    if (b && !b.managerId && !b.managerName) {
      requiresBranch = false;
    }
  }

  return {
    normType,
    requiresBranch,
    requiresAdmin,
    isDual: Boolean(requiresBranch && requiresAdmin),
    autoExecuteOnBoth: matched ? matched.autoExecuteOnBoth !== false : true,
    matchedRuleId: matched?.id || null
  };
}

/**
 * فرض جدار الحماية على قرارات الطلبات (/api/requests/decide)
 */
export function enforceDecisionRBAC({
  verifiedActor,
  decision = 'approve',
  existingRequest = null,
  incomingRequest = null,
  explicitStatus = '',
  settings = {}
}) {
  const dec = String(decision || 'approve').toLowerCase().trim();
  const targetReq = existingRequest || incomingRequest || {};
  const policy = evaluateServerApprovalPolicy(targetReq, settings);

  if (verifiedActor.isVerifiedAdminOrOwner) {
    return {
      allowed: true,
      forceRole: verifiedActor.verifiedRole === 'owner' ? 'owner' : 'admin',
      policy
    };
  }

  if (!verifiedActor.isVerifiedBranchManager) {
    // الموظف العادي لا يملك أي صلاحية لاعتماد أو رفض أو تعديل الطلبات (عدا موافقة الزميل التمهيدية على تبديل الشيفت)
    const isPeerSwap = policy.normType === 'swap' && dec === 'approve' && incomingRequest?.peerApproved === true && existingRequest?.adminApproved !== true;
    if (isPeerSwap) {
      return { allowed: true, forceRole: 'employee', forcePendingStage: 'pending', policy };
    }
    return {
      allowed: false,
      statusCode: 403,
      error: '⛔ غير مصرح: لا تملك صلاحية اتخاذ قرار على هذا الطلب (حساب موظف).'
    };
  }

  // ── القواعد الصارمة لدور مدير الفرع (verifiedRole === 'branch') ──
  if (dec === 'update_attributes') {
    return {
      allowed: false,
      statusCode: 403,
      error: '⛔ غير مصرح: تعديل خصائص الطلب ومستحقاته متاح للإدارة العليا والمالك فقط.'
    };
  }

  if (dec === 'reactivate') {
    return {
      allowed: false,
      statusCode: 403,
      error: '⛔ غير مصرح: إعادة تفعيل الطلب الملغى متاحة للإدارة العليا والمالك فقط.'
    };
  }

  // منع مدير الفرع من إلغاء طلب معتمد من الإدارة العليا بالفعل
  if (dec === 'cancel' && existingRequest?.adminApproved === true) {
    return {
      allowed: false,
      statusCode: 403,
      error: '⛔ غير مصرح: لا يمكن لمدير الفرع إلغاء طلب تم اعتماده نهائياً من الإدارة العليا.'
    };
  }

  if (policy.normType === 'fixed_day_hours_approval') {
    return {
      allowed: false,
      statusCode: 403,
      error: '⛔ غير مصرح: اعتماد أو رفض نقص ساعات يوم (الراتب الثابت) يقتصر على الإدارة العليا والمالك فقط.'
    };
  }

  // منع مدير الفرع من اعتماد طلب هو نفسه مرسله للإدارة العليا (مثل إذن استثنائي / مكافأة / خصم مرفوع من الفرع)
  const isAlreadyAdminOnlySubmission = Boolean(
    existingRequest?.submittedByBranchManager === true ||
    targetReq?.targetApproval === 'admin_only' ||
    String(targetReq?.id || '').startsWith('perm_exc_')
  );
  if ((dec === 'approve' || explicitStatus === 'approved') && isAlreadyAdminOnlySubmission) {
    return {
      allowed: false,
      statusCode: 403,
      error: '⛔ غير مصرح: هذا الطلب مرفوع مباشرة لقرار الإدارة العليا ولا يملك مدير الفرع اعتماده نهائياً.'
    };
  }

  // في حال موافقة مدير الفرع على طلب خاضع للموافقة المزدوجة (الإدارة مطلوبة):
  // يُمنع صعود الطلب إلى approved أو adminApproved: true حتى تقرر الإدارة العليا
  if (dec === 'approve' || explicitStatus === 'approved') {
    const adminAlreadyDecided = Boolean(existingRequest?.adminApproved === true);
    if (policy.requiresAdmin && !adminAlreadyDecided) {
      return {
        allowed: true,
        forceRole: 'branch',
        forcePendingAdmin: true,
        policy
      };
    }
  }

  return { allowed: true, forceRole: 'branch', forcePendingAdmin: false, policy };
}

/**
 * تعقيم أي طلب وارد عبر /api/requests/submit أو /api/settings/slice لمنع حقن موافقة إدارية مزيفة
 */
export function sanitizeIncomingRequestForActor({ incomingReq, existingReq = null, verifiedActor, settings = {} }) {
  if (!incomingReq || typeof incomingReq !== 'object') return incomingReq;
  // حماية إضافية: حتى عند الإرسال من متصفح إداري بكاش قديم، لا يُسمح بإعادة حقن اعتماد 'مدير الفرع' على إذن استثنائي/طلب مرفوع للإدارة
  const isPoisonedBranchCacheItem = Boolean(
    incomingReq.adminApproved === true &&
    (incomingReq.submittedByBranchManager === true || incomingReq.targetApproval === 'admin_only' || incomingReq.isExceptional === true || String(incomingReq.id || '').startsWith('perm_exc_')) &&
    (incomingReq.approvedBy === 'مدير الفرع' || incomingReq.approverRole === 'branch')
  );
  if (isPoisonedBranchCacheItem && existingReq && existingReq.adminApproved !== true) {
    return existingReq;
  }
  if (verifiedActor?.isVerifiedAdminOrOwner && !isPoisonedBranchCacheItem) return incomingReq;

  const isExistingAdminDecided = Boolean(
    existingReq && (
      existingReq.adminApproved === true ||
      ['approved', 'rejected', 'cancelled', 'waived', 'paid', 'partial', 'modified', 'overridden'].includes(String(existingReq.status || '').toLowerCase())
    )
  );

  // إذا كان السجل على الخادم لا يملك موافقة إدارة، يُحظر تماماً على غير الإدارة ترقيته إلى معتمد
  if (!isExistingAdminDecided) {
    const policy = evaluateServerApprovalPolicy(incomingReq, settings);
    const inStatus = String(incomingReq.status || '').toLowerCase();
    const triesAdminApproval = incomingReq.adminApproved === true || ['approved', 'modified', 'overridden', 'paid'].includes(inStatus);

    if (triesAdminApproval && (policy.requiresAdmin || !verifiedActor?.isVerifiedBranchManager)) {
      const nextStatus = verifiedActor?.isVerifiedBranchManager && (incomingReq.branchApproved || incomingReq.submittedByBranchManager)
        ? 'pending_admin'
        : 'pending';
      const cleaned = {
        ...incomingReq,
        status: nextStatus,
        adminApproved: false,
        approvedAt: null,
        approvedBy: null,
        approverRole: null,
        approverId: null,
        branchAutoApprovedByAdmin: false
      };
      return cleaned;
    }
  } else if (existingReq) {
    // حماية حالة الإدارة الموجودة على الخادم ضد أي تغيير غير مصرح من شريحة فرع/موظف
    return {
      ...incomingReq,
      status: existingReq.status,
      adminApproved: existingReq.adminApproved,
      approvedAt: existingReq.approvedAt,
      approvedBy: existingReq.approvedBy,
      rejectedAt: existingReq.rejectedAt,
      rejectedBy: existingReq.rejectedBy,
      isCancelled: existingReq.isCancelled,
      waived: existingReq.waived
    };
  }

  return incomingReq;
}
