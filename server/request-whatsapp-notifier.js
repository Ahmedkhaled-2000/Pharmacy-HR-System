/**
 * server/request-whatsapp-notifier.js
 * ══════════════════════════════════════════════════════════════════════════════
 * محرك إرسال والتحكم في طلبات الموظفين عبر الواتساب (WhatsApp Requests Command Engine)
 * - يدعم إرسال كافة أنواع الطلبات إلى قائمة أرقام المالك/الإدارة المتعددة
 * - حصانة كاملة ضد ارتداد الأرقام المحذوفة أو المعدلة (Monotonic configRevision)
 * - إرسال فوري إذا كان الفرع بدون مدير (Branch Without Manager Bypass)
 * - سياق ذكي لصنع القرار (رصيد الإجازات، السلف القائمة، أذونات الشهر)
 * - الساعات الهادئة والتجميع الصباحي (Quiet Hours & Morning Digest)
 * - التحكم العكسي عبر الرد بالاقتباس + الكود القصير + روابط القرار الموقّعة + التصويت + أوامر !طلبات
 * ══════════════════════════════════════════════════════════════════════════════
 */

import crypto from 'crypto';
import { getEgyptParts } from './egypt-time.js';
import { sendWhatsAppMessageDirect } from './biometric-manager.js';
import { executeServerRequestDecision } from './request-decision-executor.js';
import { evaluateServerApprovalPolicy } from './request-rbac-guard.js';
import {
  SERVER_TYPE_LABELS,
  SERVER_DEFAULT_MASTER_TEMPLATE,
  normalizeServerRequestTypeKey,
  getGroupIdForRequestType,
  sanitizePhoneEgypt,
  normalizeServerWhatsAppRequestsConfig
} from './request-whatsapp-templates.js';

const SETTING_KEY_OUTSTOCK = 'whatsapp_requests_config';

function getSecretKey() {
  return process.env.JWT_SECRET || process.env.WA_API_KEY || 'pharmacy_hr_wa_requests_secret_2026';
}

function sha256(str) {
  return crypto.createHash('sha256').update(String(str)).digest('hex');
}

function formatMoney(n) {
  const num = Number(n);
  if (isNaN(num)) return '0';
  return num.toLocaleString('en-US', { maximumFractionDigits: 2 });
}

/**
 * فحص ما إذا كان الفرع بدون مدير فرع معين (متطابق مع src/utils/jobsHelper.js)
 */
export function serverIsBranchWithoutManager(branchId, settings) {
  if (!branchId || !Array.isArray(settings?.branches)) return false;
  const targetStr = String(branchId).trim();
  if (!targetStr) return false;

  const branch = settings.branches.find(
    (b) => b && (String(b.id) === targetStr || String(b.branchCode) === targetStr || b.name === targetStr)
  );
  if (!branch) return false;
  if (!branch.managerId || branch.managerId === 'none' || String(branch.managerId).trim() === '') {
    return true;
  }
  if (Array.isArray(settings.employees)) {
    const mgr = settings.employees.find((e) => e && String(e.id) === String(branch.managerId));
    if (!mgr) return true;
  }
  return false;
}

export function findServerRequestEmployee(request, settings) {
  if (!request || !Array.isArray(settings?.employees)) return null;
  const empIdStr = String(request.employeeId || '').trim();
  const empCodeStr = String(request.employeeCode || '').trim();
  return settings.employees.find((e) =>
    e && (
      (empIdStr && String(e.id) === empIdStr) ||
      (empCodeStr && String(e.code) === empCodeStr)
    )
  ) || null;
}

export function serverIsUpperManagementEmployee(emp, settings) {
  if (!emp) return false;
  const role = String(emp.role || '').toLowerCase();
  if (role === 'owner' || role === 'admin' || role === 'upper_management' || emp.isUpperManagement) return true;
  if (emp.isBranchManager === true || role === 'branch_manager') return true;
  const jobTitle = String(emp.jobTitle || emp.roleTitle || '').trim();
  const jobLower = jobTitle.toLowerCase();
  const jobsList = Array.isArray(settings?.orgSettings?.jobs) ? settings.orgSettings.jobs : [];
  const matchedJob = jobsList.find((j) =>
    j && ((j.id && String(j.id) === String(emp.jobId)) || (j.title && j.title.trim() === jobTitle))
  );
  if (matchedJob?.isManagement) return true;
  if (
    jobTitle.includes('مدير إداري') ||
    jobTitle.includes('المدير الإداري') ||
    jobTitle.includes('الإدارة العليا') ||
    jobTitle.includes('مدير فرع') ||
    jobTitle.includes('مدير الفرع') ||
    jobTitle.includes('مدير عام') ||
    jobTitle.includes('المالك') ||
    jobLower.includes('admin') ||
    jobLower.includes('manager') ||
    jobLower.includes('director')
  ) {
    return true;
  }
  const branchesList = Array.isArray(settings?.branches) ? settings.branches : [];
  return branchesList.some((b) =>
    b && (
      (b.managerId && String(b.managerId) === String(emp.id)) ||
      (b.managerCode && emp.code && String(b.managerCode) === String(emp.code))
    )
  );
}

/**
 * فحص ما إذا كان الطلب يخضع لموافقة مزدوجة (مدير الفرع ثم الإدارة العليا)
 */
export function serverIsDualApprovalRequest(request, settings) {
  if (!request) return false;
  if (request.targetApproval === 'admin_only' || request.isDirectToAdmin === true || request.directToAdmin === true || request.bypassBranch === true || request.branchNotRequired === true) return false;
  if (request.submittedByBranchManager) return false;

  const emp = findServerRequestEmployee(request, settings);
  if (serverIsUpperManagementEmployee(emp, settings)) {
    return false;
  }

  const policy = evaluateServerApprovalPolicy(request, settings);
  return Boolean(policy.isDual);
}

export function explainServerRequestRouting(requestOrParams, settings) {
  const reqObj = requestOrParams || {};
  const norm = normalizeServerRequestTypeKey(reqObj);
  const emp = findServerRequestEmployee(reqObj, settings);
  const branchId = reqObj.branchId || emp?.branchId || '';
  const branchObj = (settings?.branches || []).find((b) => b && (String(b.id) === String(branchId) || String(b.branchCode) === String(branchId) || b.name === branchId));
  const noBranchMgr = serverIsBranchWithoutManager(branchId, settings);
  const isMgmt = serverIsUpperManagementEmployee(emp, settings);
  const isLoanAdminOnly = ['loan', 'meds', 'credit_medicine', 'advance'].includes(norm);
  const isDual = serverIsDualApprovalRequest(reqObj, settings);

  let mode = 'dual_branch_then_admin';
  const reasons = [];

  if (noBranchMgr) {
    mode = 'admin_only';
    reasons.push(`الفرع (${branchObj?.name || branchId || 'غير محدد'}) بدون مدير فرع معيّن`);
  }
  if (isMgmt) {
    mode = 'admin_only';
    reasons.push(`الموظف (${emp?.name || reqObj.employeeName || '—'}) يحمل صفة/مسمى إدارياً (${emp?.jobTitle || emp?.role || 'إدارة/مدير فرع'})`);
  }
  if (isLoanAdminOnly) {
    mode = 'admin_only';
    reasons.push(`نوع الطلب (${SERVER_TYPE_LABELS[norm] || norm}) محال مباشرة للإدارة العليا`);
  }
  if (!isDual && reasons.length === 0) {
    mode = 'admin_only';
    reasons.push('نوع الطلب أو إعداداته تحيله مباشرة إلى الإدارة العليا');
  }
  if (isDual && !noBranchMgr) {
    mode = 'dual_branch_then_admin';
    const mgr = branchObj?.managerId ? (settings?.employees || []).find((e) => e && String(e.id) === String(branchObj.managerId)) : null;
    reasons.push(`يخضع للموافقة المزدوجة: يمر أولاً بمدير الفرع (${mgr?.name || branchObj?.managerName || 'مدير الفرع'}) ثم يُحال للإدارة العليا`);
  }

  return {
    normType: norm,
    typeLabel: SERVER_TYPE_LABELS[norm] || norm,
    mode,
    isDirectToAdmin: mode === 'admin_only',
    branchHasNoManager: noBranchMgr,
    isManagementEmployee: isMgmt,
    branchName: branchObj?.name || reqObj.branchName || '',
    reasons
  };
}

const SERVER_TERMINAL_REQ_STATUSES = new Set([
  'approved', 'rejected', 'rejected_photo', 'cancelled', 'waived', 'paid', 'partial',
  'deleted', 'expired', 'completed', 'settled', 'closed', 'modified', 'overridden',
  'approved_permission_exempt'
]);

const SERVER_PENDING_REQ_STATUSES = new Set([
  '', 'pending', 'pending_admin', 'pending_branch', 'pending_target',
  'pending_local', 'queued', 'syncing', 'objection_pending'
]);

function normalizeServerReqIdAliases(id) {
  const s = String(id || '').trim();
  if (!s) return [];
  const aliases = new Set([s]);
  let cur = s;
  for (let i = 0; i < 4; i++) {
    const stripped = cur.replace(/^(req_|leave_|swap_|resig_|res_|loan_|medreq_|perm_|photo_punch_|punch_|bio_reg_|bio_reset_|eval_resp_|complaint_|roster_req_|lhist_|obj_inc_|obj_adj_|obj_|adj_|bio_)/, '');
    if (!stripped || stripped === cur) break;
    aliases.add(stripped);
    cur = stripped;
  }
  return Array.from(aliases);
}

function getServerReqCoreId(id) {
  let raw = String(id || '').trim();
  if (!raw) return '';
  let prev = '';
  while (raw !== prev) {
    prev = raw;
    raw = raw.replace(/^(req_|leave_|swap_|resig_|res_|loan_|medreq_|perm_|photo_punch_|punch_|bio_reg_|bio_reset_|eval_resp_|complaint_|roster_req_|lhist_|obj_inc_|obj_adj_|obj_|adj_|bio_)/, '');
  }
  return raw;
}

function buildServerRequestSignature(r, defaultType = null) {
  if (!r || typeof r !== 'object') return '';
  const empKey = String(r.employeeId || r.employeeCode || '');
  const typeKey = String(r.type || defaultType || 'gen');
  const dateKey = String(r.date || r.startDate || r.punchDate || r.shiftDate || (r.createdAt ? r.createdAt.substring(0, 10) : '')).slice(0, 10);
  const timeKey = r.time ? String(r.time).trim() : (r.createdAt ? r.createdAt.substring(11, 19) : '');
  const amtKey = String(r.amount || r.totalAmount || r.leaveType || r.targetEmployeeId || r.targetEmpId || '');
  const sig = `${empKey}_${typeKey}_${dateKey}_${timeKey}_${amtKey}`;
  return sig.length > 8 ? sig : '';
}

function isServerResignationOrWithdrawRequest(r) {
  if (!r) return false;
  const idStr = String(r.id || '');
  const t = String(r.type || '').toLowerCase().trim();
  return (
    t === 'resignation' ||
    t === 'withdraw' ||
    t === 'resignation_withdraw' ||
    t === 'resignation_request' ||
    Boolean(r.isResignation) ||
    idStr.startsWith('res_')
  );
}

function isServerSystemAutoPenaltyRequest(r) {
  if (!r) return false;
  const idStr = String(r.id || '');
  if (r.type === 'penalty_objection' || idStr.startsWith('obj_')) return false;
  return (
    (r.type === 'penalty' || r.type === 'late_penalty' || r.subType === 'lateness' || idStr.startsWith('req_late_inc_') || idStr.startsWith('req_inc_')) &&
    (r.source === 'system' || r.source === 'late_penalty_engine' || r.subType === 'lateness' || idStr.startsWith('req_late_inc_') || r.adminApproved === true || r.status === 'approved')
  );
}

export function isServerPendingRequest(req) {
  if (!req || req.deleted) return false;
  if (req.adminApproved === true || req.isRejected || req.rejected || req.isCancelled === true || req.waived === true) return false;
  const st = String(req.status || '').toLowerCase().trim();
  if (SERVER_TERMINAL_REQ_STATUSES.has(st) || st.includes('rejected')) return false;
  return SERVER_PENDING_REQ_STATUSES.has(st) || st.startsWith('pending');
}

function buildServerReconciliationContext(settings) {
  const deletedSet = new Set((Array.isArray(settings?._deletedIds) ? settings._deletedIds : []).flatMap(normalizeServerReqIdAliases));
  const adminHiddenSet = new Set((Array.isArray(settings?.adminHiddenRequestIds) ? settings.adminHiddenRequestIds : []).flatMap(normalizeServerReqIdAliases));

  const loansByIdMap = new Map();
  const loansByEmpMap = new Map();
  for (const l of (Array.isArray(settings?.loans) ? settings.loans : [])) {
    if (!l) continue;
    if (l.id) loansByIdMap.set(String(l.id), l);
    if (l.requestId) loansByIdMap.set(String(l.requestId), l);
    if (l.employeeId) {
      const eId = String(l.employeeId);
      if (!loansByEmpMap.has(eId)) loansByEmpMap.set(eId, []);
      loansByEmpMap.get(eId).push(l);
    }
  }

  const approvedShiftsByEmpDateMap = new Map();
  for (const s of (Array.isArray(settings?.shifts) ? settings.shifts : [])) {
    if (!s || s.adminApproved !== true || !s.date) continue;
    if (s.employeeId) {
      const k = `${s.employeeId}_${s.date}`;
      if (!approvedShiftsByEmpDateMap.has(k)) approvedShiftsByEmpDateMap.set(k, []);
      approvedShiftsByEmpDateMap.get(k).push(s);
    }
    if (s.employeeCode) {
      const kc = `${s.employeeCode}_${s.date}`;
      if (!approvedShiftsByEmpDateMap.has(kc)) approvedShiftsByEmpDateMap.set(kc, []);
      approvedShiftsByEmpDateMap.get(kc).push(s);
    }
  }

  const variableEmpIds = new Set(
    (Array.isArray(settings?.employees) ? settings.employees : [])
      .filter((e) => e && (e.scheduleType === 'variable' || e.schedule_type === 'variable'))
      .map((e) => String(e.id))
  );

  const approvedPermEmpDates = new Set();
  const allPermCandidates = [
    ...(Array.isArray(settings?.requests) ? settings.requests : []),
    ...(Array.isArray(settings?.permissionRequests) ? settings.permissionRequests : [])
  ];
  for (const r of allPermCandidates) {
    if (!r) continue;
    const isPerm = r.type === 'permission' || r.type === 'إذن' || r.type === 'late_permission' || r.type === 'early_leave' || r.permType === 'late' || r.permType === 'early';
    const isAppr = r.status === 'approved' || r.adminApproved === true || (r.branchApproved && r.status !== 'rejected');
    if (isPerm && isAppr && r.status !== 'rejected' && r.status !== 'cancelled') {
      const pEmpId = String(r.employeeId || '');
      const pDate = String(r.date || r.startDate || (r.createdAt ? r.createdAt.slice(0, 10) : '')).slice(0, 10);
      if (pEmpId && pDate) approvedPermEmpDates.add(`${pEmpId}_${pDate}`);
    }
  }

  const terminalRawIds = new Map();
  const terminalSignatures = new Map();
  const scanTerminal = (arr, defaultType = null) => {
    for (const item of (Array.isArray(arr) ? arr : [])) {
      if (!item || !item.id) continue;
      const aliases = normalizeServerReqIdAliases(item.id);
      if (aliases.some((a) => deletedSet.has(a))) continue;
      if (isServerPendingRequest(item)) continue;
      const coreId = getServerReqCoreId(item.id);
      if (coreId && !terminalRawIds.has(coreId)) terminalRawIds.set(coreId, item);
      const sig = buildServerRequestSignature(item, defaultType);
      if (sig && !terminalSignatures.has(sig)) terminalSignatures.set(sig, item);
    }
  };
  scanTerminal(settings?.requests);
  scanTerminal(settings?.leaveRequests, 'leave');
  scanTerminal(settings?.shiftSwaps, 'swap');
  scanTerminal(settings?.loans, 'loan');
  scanTerminal(settings?.permissionRequests, 'permission');

  return {
    deletedSet,
    adminHiddenSet,
    loansByIdMap,
    loansByEmpMap,
    approvedShiftsByEmpDateMap,
    variableEmpIds,
    approvedPermEmpDates,
    terminalRawIds,
    terminalSignatures
  };
}

function reconcileServerRequestItem(r, ctx) {
  if (!r || !r.id) return { item: r, reason: null };

  const isLoanType = r.type === 'loan' || r.type === 'meds' || r.type === 'credit_medicine' || r.type === 'advance';
  if (isLoanType) {
    const rIdStr = String(r.id || '');
    const rAmt = parseFloat(r.amount || r.totalAmount) || 0;
    let matchingLoan = ctx.loansByIdMap.get(rIdStr) || (r.requestId ? ctx.loansByIdMap.get(String(r.requestId)) : null);
    if (!matchingLoan && r.employeeId && rAmt > 0) {
      const empLoans = ctx.loansByEmpMap.get(String(r.employeeId)) || [];
      matchingLoan = empLoans.find((l) => {
        const lAmt = parseFloat(l.amount || l.totalAmount) || 0;
        return lAmt > 0 && Math.abs(rAmt - lAmt) < 0.01;
      });
    }
    if (matchingLoan) {
      const isApprovedOrPaid =
        matchingLoan.status === 'approved' ||
        matchingLoan.status === 'paid' ||
        matchingLoan.status === 'partial' ||
        matchingLoan.adminApproved === true ||
        parseFloat(matchingLoan.paidAmount) > 0 ||
        (Array.isArray(matchingLoan.paymentsHistory) && matchingLoan.paymentsHistory.length > 0);
      if (isApprovedOrPaid) {
        const mPaid = Math.max(parseFloat(matchingLoan.paidAmount) || 0, parseFloat(r.paidAmount) || 0);
        const totalAmt = parseFloat(matchingLoan.amount || r.amount || rAmt) || 0;
        const status = mPaid >= totalAmt && totalAmt > 0 ? 'paid' : (mPaid > 0 ? 'partial' : (matchingLoan.status || 'approved'));
        return {
          item: { ...r, ...matchingLoan, id: r.id, status, adminApproved: true, paidAmount: mPaid },
          reason: 'loan_already_settled_or_approved'
        };
      }
    } else if (parseFloat(r.paidAmount) > 0 || (Array.isArray(r.paymentsHistory) && r.paymentsHistory.length > 0)) {
      const mPaid = parseFloat(r.paidAmount) || 0;
      const totalAmt = parseFloat(r.amount || r.totalAmount) || 0;
      return {
        item: { ...r, status: mPaid >= totalAmt && totalAmt > 0 ? 'paid' : 'partial', adminApproved: true },
        reason: 'loan_already_settled_or_approved'
      };
    }
  }

  const isBio = r.type === 'biometric_verification' || r.type === 'تأكيد بصمة الوجه' || r.type === 'تأكيد بصمة اليد' || r.requestType === 'biometric_verification';
  if (isBio && isServerPendingRequest(r)) {
    const reqDate = String(r.date || (r.createdAt ? r.createdAt.slice(0, 10) : '')).slice(0, 10);
    const actionType = r.targetAction || r.actionType;
    const empShifts = ctx.approvedShiftsByEmpDateMap.get(`${r.employeeId}_${reqDate}`) ||
      (r.employeeCode ? ctx.approvedShiftsByEmpDateMap.get(`${r.employeeCode}_${reqDate}`) : null) ||
      [];
    if (empShifts.some((s) => s.id === r.shiftId || (actionType === 'shift_end' && s.timeOut) || (actionType === 'shift_start' && s.timeIn))) {
      return {
        item: { ...r, status: 'approved', adminApproved: true },
        reason: 'biometric_shift_already_approved'
      };
    }
  }

  const isLatePenalty = r.subType === 'lateness' || r.type === 'late_penalty' || String(r.id).startsWith('req_late_inc_');
  if (isLatePenalty && isServerPendingRequest(r)) {
    const pEmpId = String(r.employeeId || '');
    const pDate = String(r.date || r.startDate || (r.createdAt ? r.createdAt.slice(0, 10) : '')).slice(0, 10);
    if (ctx.variableEmpIds.has(pEmpId) || (pEmpId && pDate && ctx.approvedPermEmpDates.has(`${pEmpId}_${pDate}`))) {
      return {
        item: { ...r, status: 'approved_permission_exempt', isCancelled: true, waived: true },
        reason: 'system_auto_penalty'
      };
    }
  }

  return { item: r, reason: null };
}

/**
 * جامِع الطلبات المعلق الموحد على الخادم (مطابق رياضياً 100% لصفحة الإدارة العليا RequestsModule + requestsSelector.js)
 */
export function collectUnifiedServerPendingRequests(settings, options = {}) {
  if (!settings || typeof settings !== 'object') return [];
  const { includeAdminHidden = false, includeResignations = false } = options;
  const ctx = buildServerReconciliationContext(settings);
  const seenAliases = new Set();
  const seenSignatures = new Set();
  const collected = [];

  const pushIfUnique = (rawItem, inferredType = null) => {
    if (!rawItem || !rawItem.id) return;
    const baseItem = inferredType && !rawItem.type
      ? { ...rawItem, type: inferredType }
      : (rawItem.loanType === 'medicine' && rawItem.type === 'loan' ? { ...rawItem, type: 'meds' } : rawItem);

    const idStr = String(baseItem.id);
    const aliases = normalizeServerReqIdAliases(idStr);
    if (aliases.some((a) => ctx.deletedSet.has(a) || seenAliases.has(a))) return;

    const t = String(baseItem.type || '').toLowerCase();
    if (t === 'device_punch_mapping' || t === 'تعديل بصمه جهاز البصمه' || t === 'تعديل بصمة جهاز البصمة' || idStr.startsWith('req_dev_punch_')) return;
    if (!includeResignations && isServerResignationOrWithdrawRequest(baseItem)) return;
    if (isServerSystemAutoPenaltyRequest(baseItem)) return;

    const { item } = reconcileServerRequestItem(baseItem, ctx);
    const isPending = isServerPendingRequest(item);
    const coreId = getServerReqCoreId(idStr);
    const sigKey = buildServerRequestSignature(item, inferredType);

    if (isPending && (ctx.terminalRawIds.has(coreId) || (sigKey && ctx.terminalSignatures.has(sigKey)))) {
      return;
    }
    if (!isPending && sigKey && seenSignatures.has(sigKey)) {
      return;
    }

    aliases.forEach((a) => seenAliases.add(a));
    if (sigKey) seenSignatures.add(sigKey);

    if (!isPending) return;
    if (!includeAdminHidden && (item.hiddenFromAdmin || aliases.some((a) => ctx.adminHiddenSet.has(a)))) return;

    collected.push(item);
  };

  (settings.requests || []).forEach((r) => pushIfUnique(r));
  (settings.leaveRequests || []).forEach((r) => pushIfUnique(r, 'leave'));
  (settings.shiftSwaps || []).forEach((r) => pushIfUnique(r, 'swap'));
  (settings.loans || []).forEach((r) => pushIfUnique(r, r?.loanType === 'medicine' ? 'meds' : 'loan'));
  (settings.permissionRequests || []).forEach((r) => pushIfUnique(r, 'permission'));
  if (includeResignations) {
    (settings.resignationRequests || []).forEach((r) => pushIfUnique(r, 'resignation'));
  }

  (settings.lateIncidents || []).forEach((inc) => {
    if (!inc || inc.status === 'cancelled' || inc.isCancelled) return;
    if (inc?.objection && (String(inc.objection.status || '').toLowerCase() === 'pending' || inc.status === 'objection_pending')) {
      pushIfUnique({
        id: `obj_inc_${inc.id}`,
        type: 'penalty_objection',
        penaltyId: inc.id,
        sourceType: 'late_incident',
        employeeId: inc.employeeId,
        employeeCode: inc.employeeCode,
        employeeName: inc.employeeName,
        branchId: inc.branchId,
        branchName: inc.branchName,
        date: inc.date,
        penaltyAmount: inc.penaltyAmount,
        deductionMinutes: inc.deductionMinutes,
        reason: inc.objection.reason || 'تظلم على جزاء تأخير',
        status: inc.objection.status || 'pending',
        adminApproved: inc.objection.status === 'approved',
        createdAt: inc.objection.submittedAt || inc.createdAt
      });
    }
  });

  (settings.adjustments || []).forEach((adj) => {
    if (!adj || adj.status === 'cancelled' || adj.isCancelled) return;
    if (adj?.objection && String(adj.objection.status || '').toLowerCase() === 'pending') {
      pushIfUnique({
        id: `obj_adj_${adj.id}`,
        type: 'penalty_objection',
        penaltyId: adj.id,
        sourceType: 'adjustment',
        employeeId: adj.employeeId,
        employeeCode: adj.employeeCode,
        employeeName: adj.employeeName,
        branchId: adj.branchId,
        branchName: adj.branchName,
        date: adj.date,
        penaltyAmount: adj.amount,
        reason: adj.objection.reason || 'تظلم على خصم إداري',
        status: adj.objection.status || 'pending',
        adminApproved: adj.objection.status === 'approved',
        createdAt: adj.objection.submittedAt || adj.createdAt
      });
    }
  });

  const allFinances = [
    ...(Array.isArray(settings.finances) ? settings.finances : []),
    ...(Array.isArray(settings.transactions) ? settings.transactions : [])
  ];
  for (const tx of allFinances) {
    if (!tx || !tx.id || tx.isDeleted) continue;
    if (tx.approvalStatus || tx.createdByRole === 'branch' || tx.attachmentData || tx.attachmentName || tx.subType === 'invoice' || tx.type === 'expense' || tx.type === 'financial_expense') {
      const isExpense = tx.type === 'expense' || !tx.type;
      const bName = tx.branchName || 'الفرع';
      pushIfUnique({
        id: String(tx.id),
        transactionId: String(tx.id),
        type: isExpense ? 'expense' : 'income',
        subType: 'invoice',
        typeLabel: isExpense ? 'فاتورة مصروف فرع' : 'حركة إيراد للفرع',
        employeeName: tx.createdByName || `مدير فرع ${bName}`,
        employeeId: tx.createdBy || tx.branchId,
        branchId: tx.branchId,
        branchName: bName,
        amount: tx.amount,
        totalAmount: tx.amount,
        date: tx.date || (tx.createdAt ? tx.createdAt.slice(0, 10) : ''),
        createdAt: tx.createdAt,
        reason: tx.notes || tx.category || 'فاتورة مصروف',
        status: tx.approvalStatus === 'approved' ? 'approved' : (tx.approvalStatus === 'rejected' ? 'rejected' : 'pending'),
        adminApproved: tx.approvalStatus === 'approved',
        submittedByBranchManager: true,
        isDirectToAdmin: true
      }, isExpense ? 'expense' : 'income');
    }
  }

  return collected.sort((a, b) => {
    const tA = new Date(a.createdAt || a.created_at || a.timestamp || a.date || 0).getTime() || 0;
    const tB = new Date(b.createdAt || b.created_at || b.timestamp || b.date || 0).getTime() || 0;
    return tB - tA;
  });
}

/**
 * كاشف التطابق التاريخي (Legacy vs Unified Admin) لتشخيص وتنظيف الفوارق بأمان تام
 */
function collectLegacyServerPendingRequestsSnapshot(settings) {
  if (!settings || typeof settings !== 'object') return [];
  const legacyTerminal = new Set(['approved', 'rejected', 'cancelled', 'waived', 'paid', 'partial', 'deleted', 'expired', 'completed', 'settled', 'closed']);
  const deletedSet = new Set((Array.isArray(settings._deletedIds) ? settings._deletedIds : []).flatMap(normalizeServerReqIdAliases));
  const seenAliases = new Set();
  const out = [];
  const isLegacyPending = (r) => {
    if (!r || r.deleted) return false;
    if (r.adminApproved === true || r.isCancelled === true || r.waived === true) return false;
    return !legacyTerminal.has(String(r.status || 'pending').toLowerCase().trim());
  };
  const pushLegacy = (rawItem, inferredType = null) => {
    if (!rawItem || !rawItem.id) return;
    const item = inferredType && !rawItem.type
      ? { ...rawItem, type: inferredType }
      : (rawItem.loanType === 'medicine' && rawItem.type === 'loan' ? { ...rawItem, type: 'meds' } : rawItem);
    const t = String(item.type || '').toLowerCase();
    if (t === 'device_punch_mapping') return;
    if (t === 'resignation_request' && item.resignationId) return;
    const aliases = normalizeServerReqIdAliases(item.id);
    if (aliases.some((a) => deletedSet.has(a) || seenAliases.has(a))) return;
    if (!isLegacyPending(item)) return;
    aliases.forEach((a) => seenAliases.add(a));
    out.push({ item, sourceArray: inferredType || 'requests' });
  };

  (settings.requests || []).forEach((r) => pushLegacy(r));
  (settings.leaveRequests || []).forEach((r) => pushLegacy(r, 'leave'));
  (settings.loans || []).forEach((r) => pushLegacy(r, r?.loanType === 'medicine' ? 'meds' : 'loan'));
  (settings.shiftSwaps || []).forEach((r) => pushLegacy(r, 'swap'));
  (settings.resignationRequests || []).forEach((r) => pushLegacy(r, 'resignation'));
  (settings.permissionRequests || []).forEach((r) => pushLegacy(r, 'permission'));
  (settings.lateIncidents || []).forEach((inc) => {
    if (inc?.objection && String(inc.objection.status || '').toLowerCase() === 'pending') {
      pushLegacy({ id: `obj_inc_${inc.id}`, type: 'penalty_objection', employeeId: inc.employeeId, employeeName: inc.employeeName, date: inc.date, status: 'pending', createdAt: inc.objection.submittedAt || inc.createdAt }, 'lateIncidents');
    }
  });
  (settings.adjustments || []).forEach((adj) => {
    if (adj?.objection && String(adj.objection.status || '').toLowerCase() === 'pending') {
      pushLegacy({ id: `obj_adj_${adj.id}`, type: 'penalty_objection', employeeId: adj.employeeId, employeeName: adj.employeeName, date: adj.date, status: 'pending', createdAt: adj.objection.submittedAt || adj.createdAt }, 'adjustments');
    }
  });
  return out;
}

const PARITY_REASON_LABELS = {
  biometric_shift_already_approved: 'بصمة بالصورة ورديتها معتمدة بالفعل في سجل الورديات',
  stale_duplicate_of_decided_request: 'نسخة مكررة معلقة لطلب تم حسمه في مصفوفة أخرى',
  loan_already_settled_or_approved: 'سلفة/أدوية معتمدة أو مسددة في سجل السلف',
  resignation_separate_module: 'طلب استقالة/تراجع (يُدار في شاشة الاستقالات المستقلة)',
  terminal_status_unrecognized: 'طلب مرفوض بالصورة أو بحالة منتهية غير مقروءة سابقاً',
  admin_hidden_archived: 'طلب مخفي/مؤرشف إدارياً (hiddenFromAdmin / adminHiddenRequestIds)',
  system_auto_penalty: 'جزاء تأخير تلقائي للنظام أو معفى بإذن/دوام مرن',
  orphan_db_pending_mismatch: 'طلب ما زال PENDING في public.requests رغم حسمه/حذفه'
};

export async function runWhatsAppRequestsParityAudit({
  db,
  io,
  redis,
  storageKey,
  withSettingsWriteLock,
  getSettingsFromStorage,
  saveSettingsToStorage,
  applyCleanup = false
}) {
  const analyzeSettings = (settings) => {
    const ctx = buildServerReconciliationContext(settings);
    const unified = collectUnifiedServerPendingRequests(settings);
    const unifiedIds = new Set(unified.map((r) => String(r.id)));
    const legacy = collectLegacyServerPendingRequestsSnapshot(settings);

    const diffItems = [];
    const reasonCounts = {};
    const addReason = (reasonKey) => {
      reasonCounts[reasonKey] = (reasonCounts[reasonKey] || 0) + 1;
    };

    for (const { item, sourceArray } of legacy) {
      const idStr = String(item.id);
      if (unifiedIds.has(idStr)) continue;

      const aliases = normalizeServerReqIdAliases(idStr);
      const coreId = getServerReqCoreId(idStr);
      const sigKey = buildServerRequestSignature(item);
      const { item: reconciledItem, reason: reconReason } = reconcileServerRequestItem(item, ctx);

      let reasonKey = 'terminal_status_unrecognized';
      if (isServerResignationOrWithdrawRequest(item)) {
        reasonKey = 'resignation_separate_module';
      } else if (isServerSystemAutoPenaltyRequest(item) || reconReason === 'system_auto_penalty') {
        reasonKey = 'system_auto_penalty';
      } else if (reconReason === 'biometric_shift_already_approved') {
        reasonKey = 'biometric_shift_already_approved';
      } else if (reconReason === 'loan_already_settled_or_approved') {
        reasonKey = 'loan_already_settled_or_approved';
      } else if (ctx.terminalRawIds.has(coreId) || (sigKey && ctx.terminalSignatures.has(sigKey))) {
        reasonKey = 'stale_duplicate_of_decided_request';
      } else if (item.hiddenFromAdmin || aliases.some((a) => ctx.adminHiddenSet.has(a))) {
        reasonKey = 'admin_hidden_archived';
      } else if (!isServerPendingRequest(reconciledItem)) {
        reasonKey = 'terminal_status_unrecognized';
      }

      addReason(reasonKey);
      const normKey = normalizeServerRequestTypeKey(item);
      diffItems.push({
        id: idStr,
        sourceArray,
        type: normKey,
        typeLabel: item.typeLabel || SERVER_TYPE_LABELS[normKey] || item.type || 'طلب',
        employeeName: item.employeeName || '—',
        employeeCode: item.employeeCode || '',
        date: String(item.date || item.startDate || item.createdAt || '').slice(0, 10),
        status: item.status || 'pending',
        reasonKey,
        reasonLabel: PARITY_REASON_LABELS[reasonKey] || reasonKey
      });
    }

    return { ctx, unified, unifiedIds, legacy, diffItems, reasonCounts };
  };

  const initialSettings = await getSettingsFromStorage(storageKey);
  if (!initialSettings) {
    return { success: false, error: 'تعذر تحميل بيانات المنظومة' };
  }

  const initialAudit = analyzeSettings(initialSettings);

  let orphanDbRows = [];
  if (db) {
    const dbPending = await db.query(
      `SELECT id, request_type, employee_name, status, created_at
       FROM public.requests
       WHERE UPPER(COALESCE(status, 'PENDING')) IN ('PENDING', 'PENDING_ADMIN')`
    ).catch(() => ({ rows: [] }));

    const unifiedAliasSet = new Set(initialAudit.unified.flatMap((r) => normalizeServerReqIdAliases(r.id)));
    orphanDbRows = dbPending.rows.filter((row) => !normalizeServerReqIdAliases(row.id).some((a) => unifiedAliasSet.has(a)));
  }

  if (!applyCleanup) {
    return {
      success: true,
      dryRun: true,
      summary: {
        unifiedPendingCount: initialAudit.unified.length,
        legacyServerCount: initialAudit.legacy.length,
        discrepancyCount: initialAudit.diffItems.length,
        orphanDbPendingCount: orphanDbRows.length,
        reasonCounts: initialAudit.reasonCounts
      },
      diffItems: initialAudit.diffItems,
      orphanDbRows: orphanDbRows.slice(0, 50)
    };
  }

  // تنفيذ التنظيف الذري الآمن دون مساس بالطلبات المعلقة الحقيقية
  const cleanupResult = await withSettingsWriteLock(storageKey, async () => {
    const settings = await getSettingsFromStorage(storageKey);
    if (!settings) return { reconciledArrays: 0, cleanedDeletedLeftovers: 0, syncedDbRows: 0, closedWaDispatches: 0 };

    const ctx = buildServerReconciliationContext(settings);
    const nowIso = new Date().toISOString();
    let reconciledArrays = 0;
    let cleanedDeletedLeftovers = 0;

    const arrNames = ['requests', 'leaveRequests', 'loans', 'shiftSwaps', 'permissionRequests', 'resignationRequests'];
    for (const arrName of arrNames) {
      if (!Array.isArray(settings[arrName])) continue;
      const nextArr = [];
      for (const item of settings[arrName]) {
        if (!item || !item.id) continue;
        const aliases = normalizeServerReqIdAliases(item.id);
        if (aliases.some((a) => ctx.deletedSet.has(a))) {
          cleanedDeletedLeftovers++;
          continue;
        }
        if (isServerPendingRequest(item)) {
          const { item: recItem, reason } = reconcileServerRequestItem(item, ctx);
          if (reason && !isServerPendingRequest(recItem)) {
            reconciledArrays++;
            nextArr.push({ ...recItem, reconciledByParityAudit: true, updatedAt: nowIso });
            continue;
          }
          const coreId = getServerReqCoreId(item.id);
          const sigKey = buildServerRequestSignature(item);
          const decidedPeer = ctx.terminalRawIds.get(coreId) || (sigKey ? ctx.terminalSignatures.get(sigKey) : null);
          if (decidedPeer && arrName !== 'resignationRequests') {
            reconciledArrays++;
            nextArr.push({
              ...item,
              status: decidedPeer.status || (decidedPeer.adminApproved ? 'approved' : 'rejected'),
              adminApproved: Boolean(decidedPeer.adminApproved),
              isCancelled: Boolean(decidedPeer.isCancelled),
              waived: Boolean(decidedPeer.waived),
              approvedAt: decidedPeer.approvedAt || item.approvedAt,
              approvedBy: decidedPeer.approvedBy || item.approvedBy,
              rejectedAt: decidedPeer.rejectedAt || item.rejectedAt,
              rejectedBy: decidedPeer.rejectedBy || item.rejectedBy,
              reconciledByParityAudit: true,
              updatedAt: nowIso
            });
            continue;
          }
          if (item.isRejected || item.rejected || String(item.status || '').toLowerCase().includes('rejected')) {
            reconciledArrays++;
            nextArr.push({ ...item, status: item.status || 'rejected', adminApproved: false, updatedAt: nowIso });
            continue;
          }
        }
        nextArr.push(item);
      }
      settings[arrName] = nextArr;
    }

    settings._requestsUpdatedAt = nowIso;
    settings.updatedAt = nowIso;
    await saveSettingsToStorage(storageKey, settings, 'parity-audit-cleanup', settings);

    const postAudit = analyzeSettings(settings);
    let syncedDbRows = 0;
    let closedWaDispatches = 0;

    if (db) {
      const keepAliasSet = new Set(postAudit.unified.flatMap((r) => normalizeServerReqIdAliases(r.id)));
      const dbPending = await db.query(
        `SELECT id, payload FROM public.requests WHERE UPPER(COALESCE(status, 'PENDING')) IN ('PENDING', 'PENDING_ADMIN')`
      ).catch(() => ({ rows: [] }));

      for (const row of dbPending.rows) {
        const aliases = normalizeServerReqIdAliases(row.id);
        if (aliases.some((a) => keepAliasSet.has(a))) continue;
        const p = (row.payload && typeof row.payload === 'object') ? row.payload : {};
        const coreId = getServerReqCoreId(row.id);
        const peer = ctx.terminalRawIds.get(coreId) || (settings.requests || []).find((r) => r && aliases.includes(String(r.id)));
        const resolvedStatus = peer && !isServerPendingRequest(peer)
          ? String(peer.status || (peer.adminApproved ? 'APPROVED' : 'REJECTED')).toUpperCase()
          : (aliases.some((a) => ctx.deletedSet.has(a)) ? 'DELETED' : 'APPROVED');

        await db.query(
          `UPDATE public.requests SET status = $1, payload = $2::jsonb, completed_at = NOW(), updated_at = NOW() WHERE id = $3`,
          [resolvedStatus, JSON.stringify({ ...p, ...(peer || {}), status: resolvedStatus.toLowerCase(), reconciledByParityAudit: true }), row.id]
        ).catch(() => { });
        syncedDbRows++;
      }

      const activeUnifiedIds = postAudit.unified.map((r) => String(r.id));
      const closeDispRes = await db.query(
        `UPDATE public.whatsapp_request_dispatches
         SET dispatch_status = 'DECIDED',
             decided_via = COALESCE(decided_via, 'parity_audit_sync'),
             decided_at = COALESCE(decided_at, NOW())
         WHERE dispatch_status IN ('SENT', 'SENDING', 'QUEUED_QUIET', 'FAILED')
           AND NOT (request_id = ANY($1::text[]))`,
        [activeUnifiedIds.length > 0 ? activeUnifiedIds : ['__none__']]
      ).catch(() => ({ rowCount: 0 }));
      closedWaDispatches = closeDispRes.rowCount || 0;

      await db.query(
        `UPDATE public.whatsapp_request_messages
         SET consumed_at = NOW()
         WHERE consumed_at IS NULL
           AND NOT (request_id = ANY($1::text[]))`,
        [activeUnifiedIds.length > 0 ? activeUnifiedIds : ['__none__']]
      ).catch(() => { });
    }

    if (io) {
      io.emit('requests:parity_cleaned', {
        unifiedPendingCount: postAudit.unified.length,
        reconciledArrays,
        syncedDbRows,
        timestamp: nowIso
      });
    }

    return {
      reconciledArrays,
      cleanedDeletedLeftovers,
      syncedDbRows,
      closedWaDispatches,
      postUnifiedCount: postAudit.unified.length,
      postLegacyCount: postAudit.legacy.length,
      postDiscrepancyCount: postAudit.diffItems.length
    };
  });

  return {
    success: true,
    dryRun: false,
    before: {
      unifiedPendingCount: initialAudit.unified.length,
      legacyServerCount: initialAudit.legacy.length,
      discrepancyCount: initialAudit.diffItems.length,
      orphanDbPendingCount: orphanDbRows.length
    },
    cleanup: cleanupResult,
    cleanedItemsPreview: initialAudit.diffItems.slice(0, 50)
  };
}

/**
 * تهيئة جداول قاعدة البيانات في PostgreSQL
 */
export async function ensureWhatsAppRequestsSchema(db) {
  if (!db) return;
  try {
    await db.query(`
      CREATE TABLE IF NOT EXISTS public.whatsapp_request_messages (
        id BIGSERIAL PRIMARY KEY,
        short_code INTEGER GENERATED ALWAYS AS IDENTITY (START WITH 1001),
        request_id VARCHAR(120) NOT NULL,
        wa_message_id VARCHAR(160) NULL,
        poll_message_id VARCHAR(160) NULL,
        session_id VARCHAR(64) NOT NULL DEFAULT 'hr_main',
        recipient_phone VARCHAR(32) NOT NULL,
        recipient_jid VARCHAR(100) NULL,
        approve_token_hash VARCHAR(128) NULL,
        reject_token_hash VARCHAR(128) NULL,
        token_expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '72 hours'),
        consumed_at TIMESTAMPTZ NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_wa_req_msg_shortcode ON public.whatsapp_request_messages (short_code);
      CREATE INDEX IF NOT EXISTS idx_wa_req_msg_waid ON public.whatsapp_request_messages (wa_message_id) WHERE wa_message_id IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_wa_req_msg_pollid ON public.whatsapp_request_messages (poll_message_id) WHERE poll_message_id IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_wa_req_msg_req ON public.whatsapp_request_messages (request_id, recipient_phone);
      CREATE INDEX IF NOT EXISTS idx_wa_req_msg_tokens ON public.whatsapp_request_messages (approve_token_hash, reject_token_hash);

      CREATE TABLE IF NOT EXISTS public.whatsapp_request_dispatches (
        id BIGSERIAL PRIMARY KEY,
        request_id VARCHAR(120) NOT NULL,
        request_type VARCHAR(100) NOT NULL,
        recipient_phone VARCHAR(32) NOT NULL,
        dispatch_status VARCHAR(30) NOT NULL DEFAULT 'SENT',
        message_preview TEXT NULL,
        request_snapshot JSONB NULL,
        error_message TEXT NULL,
        decided_action VARCHAR(30) NULL,
        decided_by_phone VARCHAR(32) NULL,
        decided_via VARCHAR(30) NULL,
        decision_notes TEXT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        decided_at TIMESTAMPTZ NULL,
        UNIQUE (request_id, recipient_phone)
      );
      CREATE INDEX IF NOT EXISTS idx_wa_req_disp_status ON public.whatsapp_request_dispatches (dispatch_status, created_at DESC);
    `);
    console.log('🐘 [PostgreSQL] جداول إشعارات وقرارات الطلبات عبر الواتساب مهيأة ومفهرسة بنجاح.');
  } catch (err) {
    console.warn('[WA Requests Schema Warning]:', err.message);
  }
}

/**
 * مقارنة نسختين من إعدادات طلبات الواتساب واختيار النسخة الحاكمة دون إحياء أرقام محذوفة
 */
export function pickAuthoritativeWhatsAppRequestsConfig(cfgA, cfgB) {
  if (!cfgA && !cfgB) return null;
  if (!cfgA) return cfgB;
  if (!cfgB) return cfgA;

  const revA = Number(cfgA.configRevision) || 0;
  const revB = Number(cfgB.configRevision) || 0;
  if (revA !== revB) {
    return revA > revB ? cfgA : cfgB;
  }

  const timeA = new Date(cfgA.updatedAt || 0).getTime() || 0;
  const timeB = new Date(cfgB.updatedAt || 0).getTime() || 0;
  return timeA >= timeB ? cfgA : cfgB;
}

/**
 * جلب الإعدادات الموثوقة من app_settings و outstock_settings
 */
export async function getAuthoritativeWhatsAppRequestsConfig(db, settingsState) {
  const fromState = settingsState?.orgSettings?.whatsappRequestsConfig || null;
  let fromOutstock = null;
  if (db) {
    try {
      const r = await db.query(
        'SELECT setting_value FROM public.outstock_settings WHERE setting_key = $1 LIMIT 1',
        [SETTING_KEY_OUTSTOCK]
      );
      if (r.rows.length > 0 && r.rows[0].setting_value) {
        fromOutstock = typeof r.rows[0].setting_value === 'string'
          ? JSON.parse(r.rows[0].setting_value)
          : r.rows[0].setting_value;
      }
    } catch { }
  }
  const chosen = pickAuthoritativeWhatsAppRequestsConfig(fromState, fromOutstock);
  return normalizeServerWhatsAppRequestsConfig(chosen);
}

/**
 * حساب السياق الذكي لاتخاذ القرار (رصيد الإجازات، السلف القائمة، أذونات الشهر)
 */
function buildDecisionIntelligenceLine(request, settings) {
  try {
    const norm = normalizeServerRequestTypeKey(request);
    const empIdStr = String(request.employeeId || '');
    const empCodeStr = String(request.employeeCode || '');
    const emp = (settings?.employees || []).find((e) => e && (String(e.id) === empIdStr || (empCodeStr && String(e.code) === empCodeStr)));
    if (!emp) return '';

    const matchEmp = (x) => x && (String(x.employeeId) === String(emp.id) || (emp.code && String(x.employeeCode) === String(emp.code)));
    const curMonth = new Date().toISOString().slice(0, 7);

    if (norm.includes('leave') || ['weekly_rest', 'marriage', 'maternity', 'bereavement'].includes(norm)) {
      const annualQuota = parseFloat(emp.annualLeaveBalance ?? settings?.orgSettings?.annualLeaveBalance ?? 21) || 21;
      const usedDays = (settings?.leaveRequests || [])
        .filter((lr) => matchEmp(lr) && lr.status === 'approved' && (!lr.leaveType || lr.leaveType === 'annual'))
        .reduce((sum, lr) => sum + (parseInt(lr.daysCount || lr.days || 1, 10) || 1), 0);
      const remaining = Math.max(0, annualQuota - usedDays);
      return `📊 *مؤشر ذكي:* رصيد الإجازات المتبقي: *${remaining} يوم* · المستهلك: ${usedDays} يوم`;
    }

    if (norm === 'loan' || norm === 'meds') {
      const activeLoans = (settings?.loans || [])
        .filter((l) => matchEmp(l) && ['approved', 'partial'].includes(String(l.status || '').toLowerCase()));
      const remainingDebt = activeLoans.reduce((sum, l) => {
        const total = parseFloat(l.totalAmount || l.amount || 0) || 0;
        const paid = parseFloat(l.paidAmount || 0) || 0;
        return sum + Math.max(0, total - paid);
      }, 0);
      return `📊 *مؤشر ذكي:* إجمالي السلف/المديونيات القائمة حالياً: *${formatMoney(remainingDebt)} ج.م* (${activeLoans.length} قيد)`;
    }

    if (norm === 'permission' || norm === 'early_exit') {
      const monthPerms = (settings?.requests || [])
        .filter((r) => matchEmp(r) && ['permission', 'early_exit'].includes(normalizeServerRequestTypeKey(r)) && String(r.date || r.createdAt || '').startsWith(curMonth))
        .length;
      return `📊 *مؤشر ذكي:* إجمالي أذونات هذا الشهر: *${monthPerms}*`;
    }

    const monthLates = (settings?.lateIncidents || [])
      .filter((i) => matchEmp(i) && i.status !== 'cancelled' && !i.isCancelled && String(i.date || '').startsWith(curMonth))
      .length;
    return `📊 *مؤشر ذكي:* وقائع التأخير النشطة هذا الشهر: *${monthLates}*`;
  } catch {
    return '';
  }
}

function buildRequestDetailsText(req) {
  const lines = [];
  if (req.subject) lines.push(`• الموضوع: ${req.subject}`);
  if (req.category) lines.push(`• القسم/التصنيف: ${req.category}`);
  if (req.permType) lines.push(`• نوع الإذن: ${req.permType}`);
  if (req.leaveType) lines.push(`• نوع الإجازة: ${req.leaveType}`);
  if (req.month) lines.push(`• الشهر المستهدف: ${req.month}`);
  if (req.startDate && req.endDate) lines.push(`• الفترة: من ${req.startDate} إلى ${req.endDate}`);
  else if (req.startDate || req.date) lines.push(`• التاريخ: ${req.startDate || req.date}`);
  if (req.daysCount || req.days) lines.push(`• عدد الأيام: ${req.daysCount || req.days} يوم`);
  if (req.amount || req.totalAmount) lines.push(`• المبلغ المطلوب: *${formatMoney(req.amount || req.totalAmount)} ج.م*`);
  if ((req.installmentsCount > 1 || req.monthsCount > 1) && (req.monthlyDeduction || req.installmentAmount)) {
    lines.push(`• خطة السداد: ${req.installmentsCount || req.monthsCount} أقساط (${formatMoney(req.monthlyDeduction || req.installmentAmount)} ج.م / شهر)`);
  }
  if (req.hours || req.overtimeHours) lines.push(`• عدد الساعات: ${req.hours || req.overtimeHours} ساعة`);
  if (req.durationText) lines.push(`• المدة: ${req.durationText}`);
  if (req.startTime && req.endTime) lines.push(`• التوقيت: من ${req.startTime} إلى ${req.endTime}`);
  else if (req.timeIn || req.timeOut) lines.push(`• البصمة: دخول ${req.timeIn || '—'} | خروج ${req.timeOut || '—'}`);
  else if (req.time) lines.push(`• الوقت: ${req.time}`);

  if (req.targetEmpName || req.targetEmployeeName) {
    lines.push(`• الزميل البديل: ${req.targetEmpName || req.targetEmployeeName}${req.peerApproved ? ' ✅ (موافق)' : ''}`);
  }
  if (req.requestedLastWorkingDate) lines.push(`• آخر يوم عمل مقترح: ${req.requestedLastWorkingDate}`);
  if (req.noticeDaysProvided !== undefined && req.noticeDaysProvided > 0) {
    lines.push(`• مهلة الإشعار: ${req.noticeDaysProvided} يوم (المطلوب ${req.requiredNoticeDays || 30} يوم)`);
  }
  if (req.violationTitle || req.ruleTitle) lines.push(`• الواقعة: ${req.violationTitle || req.ruleTitle}`);
  if (req.penaltyAmount) lines.push(`• قيمة الخصم: ${formatMoney(req.penaltyAmount)} ج.م`);
  if (req.deductionMinutes) lines.push(`• دقائق الخصم: ${req.deductionMinutes} دقيقة`);
  if (req.summary) lines.push(`• ملخص التعديلات: ${req.summary}`);

  if (lines.length === 0) lines.push('• طلب إداري بانتظار المراجعة والاعتماد');
  return lines.join('\n');
}

function getSystemPublicBaseUrl(settings) {
  const raw = String(process.env.PUBLIC_SYSTEM_URL || settings?.orgSettings?.systemUrl || settings?.orgSettings?.gmailConfig?.systemUrl || '').trim();
  if (
    raw &&
    raw.startsWith('http') &&
    !raw.includes('localhost') &&
    !raw.includes('127.0.0.1') &&
    !raw.includes('172.') &&
    !raw.includes('sslip.io') &&
    !raw.includes('169.58.214.20') &&
    !raw.includes('pharmacore.site')
  ) {
    return raw.replace(/\/+$/, '');
  }
  return 'https://pharmasystem.net';
}

function formatServerRequestWhatsAppMessage({
  request,
  settings,
  config,
  shortCode,
  approveToken,
  rejectToken,
  canRecipientDecide = true
}) {
  const normKey = normalizeServerRequestTypeKey(request);
  const typeLabel = request.typeLabel || SERVER_TYPE_LABELS[normKey] || '📋 طلب إداري';
  const emp = findServerRequestEmployee(request, settings);
  const branchObj = (settings?.branches || []).find((b) => b && String(b.id) === String(request.branchId || emp?.branchId));
  const branchName = request.branchName || branchObj?.name || emp?.branchName || 'الفرع الرئيسي';
  const empName = request.employeeName || emp?.displayName || emp?.name || 'موظف';
  const empCode = request.employeeCode || emp?.code || '—';
  const jobTitle = request.jobTitle || emp?.jobTitle || 'موظف';
  const orgName = (settings?.orgSettings?.orgName || settings?.orgSettings?.pharmacyName || settings?.orgSettings?.name || 'مجموعة الصيدليات').trim();

  const noManager = serverIsBranchWithoutManager(request.branchId || emp?.branchId, settings);
  const isMgmtEmp = serverIsUpperManagementEmployee(emp, settings);
  const branchMgrLine = request.branchApproved
    ? `👔 *قرار مدير الفرع:* ✅ موافق (${request.branchApproverName || 'مدير الفرع'})`
    : request.branchRejected
      ? `👔 *قرار مدير الفرع:* ❌ لم يوافق (${request.branchComment || 'محال للإدارة'})`
      : isMgmtEmp
        ? `👔 *التوجيه المباشر:* 👑 كادر إداري (${jobTitle}) — موجّه مباشرة للإدارة العليا`
        : noManager
          ? `👔 *التوجيه الفوري:* 🚨 فرع بدون مدير معيّن — مُحال فوراً للإدارة العليا`
          : `👔 *التوجيه:* موجه مباشرة للإدارة العليا`;

  const detailsBlock = buildRequestDetailsText(request);
  const reasonText = request.reason || request.details || request.notes || '';
  const reasonBlock = reasonText ? `💬 *السبب والبيان:* ${reasonText}` : '';
  const smartContext = buildDecisionIntelligenceLine(request, settings);

  const ctrl = config?.interactiveControl || {};
  const baseUrl = getSystemPublicBaseUrl(settings);
  const ctrlLines = [];
  if (canRecipientDecide && ctrl.enabled !== false) {
    if (ctrl.enableQuoteAndCodeReply !== false) {
      ctrlLines.push('⚡ *للتنفيذ الفوري من الواتساب:*');
      ctrlLines.push('↩️ اسحب هذه الرسالة للرد واكتب *قبول* أو *رفض [السبب]*');
      if (normKey === 'loan' || normKey === 'meds') {
        ctrlLines.push(`💡 أو للتعديل: \`قبول 1000\` · أو: \`قبول #${shortCode}\` / \`رفض #${shortCode}\``);
      } else {
        ctrlLines.push(`أو أرسل مباشرة: \`قبول #${shortCode}\` / \`رفض #${shortCode}\``);
      }
    }
    if (ctrl.enableMagicActionLinks !== false && approveToken && rejectToken) {
      if (ctrlLines.length > 0) ctrlLines.push('');
      ctrlLines.push('🔗 *أزرار القرار السريع (بضغطة واحدة):*');
      ctrlLines.push(`✅ قبول واعتماد: ${baseUrl}/api/wa-action/view/a/${approveToken}`);
      ctrlLines.push(`❌ رفض الطلب: ${baseUrl}/api/wa-action/view/r/${rejectToken}`);
    }
  } else if (!canRecipientDecide) {
    ctrlLines.push('👁️ *نسخة للمتابعة والاطلاع فقط (بدون صلاحية تنفيذ من الواتساب)*');
  }

  const createdStr = new Date(request.createdAt || Date.now()).toLocaleString('ar-EG', {
    timeZone: 'Africa/Cairo',
    dateStyle: 'medium',
    timeStyle: 'short'
  });
  const rawDate = request.date || request.startDate || new Date().toISOString().slice(0, 10);
  const durationVal = request.daysCount ? `${request.daysCount} يوم` : (request.hours ? `${request.hours} ساعة` : (request.durationText || '—'));
  const amountVal = request.amount || request.totalAmount ? `${formatMoney(request.amount || request.totalAmount)} ج.م` : '—';

  const tpl = config?.templates?.byType?.[normKey] || config?.templates?.default || SERVER_DEFAULT_MASTER_TEMPLATE;

  return tpl
    .replace(/\{كود_الطلب\}/g, String(shortCode))
    .replace(/\{نوع_الطلب\}/g, typeLabel)
    .replace(/\{اسم_الموظف\}/g, empName)
    .replace(/\{كود_الموظف\}/g, String(empCode))
    .replace(/\{المسمى_الوظيفي\}/g, jobTitle)
    .replace(/\{الفرع\}/g, branchName)
    .replace(/\{تاريخ_التقديم\}/g, createdStr)
    .replace(/\{التاريخ\}/g, rawDate)
    .replace(/\{المدة\}/g, durationVal)
    .replace(/\{المبلغ\}/g, amountVal)
    .replace(/\{تفاصيل_الطلب\}/g, detailsBlock)
    .replace(/\{السبب\}/g, reasonBlock)
    .replace(/\{رأي_مدير_الفرع\}/g, branchMgrLine)
    .replace(/\{السياق_الذكي\}/g, smartContext)
    .replace(/\{أزرار_القرار\}/g, ctrlLines.join('\n'))
    .replace(/\{اسم_المؤسسة\}/g, orgName)
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * فحص الساعات الهادئة بتوقيت القاهرة
 */
function isInQuietHoursNow(quietHours) {
  if (!quietHours || !quietHours.enabled) return false;
  const parseMin = (hhmm, fallback) => {
    const [h, m] = String(hhmm || '').split(':').map(Number);
    if (isNaN(h) || isNaN(m)) return fallback;
    return h * 60 + m;
  };
  const startM = parseMin(quietHours.start, 60); // 01:00
  const endM = parseMin(quietHours.end, 480);  // 08:00
  const egypt = getEgyptParts();
  const [ch, cm] = String(egypt.time || '12:00').split(':').map(Number);
  const nowM = (ch || 0) * 60 + (cm || 0);

  if (startM < endM) {
    return nowM >= startM && nowM < endM;
  }
  return nowM >= startM || nowM < endM;
}

async function sendToWhatsAppGateway(payload) {
  const waUrls = [
    'http://hr-whatsapp-server:3100/send',
    'http://127.0.0.1:3100/send'
  ];
  for (const url of waUrls) {
    try {
      const resp = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(5000)
      });
      const data = await resp.json().catch(() => ({}));
      if (resp.ok && data.success) {
        return { success: true, messageId: data.messageId || null };
      }
      if (data?.error) {
        return { success: false, error: data.error };
      }
    } catch { }
  }
  return { success: false, error: 'تعذر الوصول لبوابة الواتساب' };
}

/**
 * إرسال الطلب إلى أرقام المالك/الإدارة المحددة عند توفر الشروط
 */
export async function dispatchRequestWhatsAppAlert({
  db,
  storageKey,
  getSettingsFromStorage,
  request,
  triggerSource = 'submit' // 'submit' | 'branch_forward' | 'quiet_flush'
}) {
  try {
    if (!request || !request.id) return { dispatched: false, reason: 'missing_request' };

    const st = String(request.status || '').toLowerCase().trim();
    if (request.adminApproved === true || ['approved', 'rejected', 'cancelled', 'waived', 'paid'].includes(st)) {
      return { dispatched: false, reason: 'already_terminal' };
    }

    const settings = await getSettingsFromStorage(storageKey);
    if (!settings) return { dispatched: false, reason: 'missing_settings' };

    const config = await getAuthoritativeWhatsAppRequestsConfig(db, settings);
    if (!config.enabled) return { dispatched: false, reason: 'feature_disabled' };

    const normKey = normalizeServerRequestTypeKey(request);
    if (config.typeSelectionMode !== 'all' && config.enabledTypes?.[normKey] === false) {
      return { dispatched: false, reason: `type_filtered:${normKey}` };
    }
    if (config.typeSelectionMode === 'all' && config.enabledTypes?.[normKey] === false) {
      // احترام إيقاف النوع المحدد صراحةً حتى في وضع الكل
      return { dispatched: false, reason: `type_disabled:${normKey}` };
    }

    // فحص تبديل الوردية: الانتظار لموافقة الزميل البديل
    if (normKey === 'swap' && config.deferSwapUntilPeerApproved !== false && request.peerApproved === false) {
      return { dispatched: false, reason: 'awaiting_peer_approval' };
    }

    // فحص الموافقة المزدوجة + استثناء الفروع بدون مدير أو الكوادر الإدارية (إرسال فوري!)
    const emp = findServerRequestEmployee(request, settings);
    const branchId = request.branchId || emp?.branchId;
    const branchHasNoManager = serverIsBranchWithoutManager(branchId, settings);
    const isUpperMgmtEmp = serverIsUpperManagementEmployee(emp, settings);
    const isDual = serverIsDualApprovalRequest(request, settings);

    if (
      triggerSource === 'submit' &&
      config.waitForBranchManagerOnDualApproval !== false &&
      isDual &&
      !(config.sendImmediatelyIfBranchHasNoManager !== false && branchHasNoManager) &&
      !isUpperMgmtEmp &&
      !request.branchApproved &&
      !request.branchRejected &&
      !request.submittedByBranchManager
    ) {
      return { dispatched: false, reason: 'awaiting_branch_manager' };
    }

    const activeRecipients = (config.recipients || []).filter((r) => {
      if (!r || r.enabled === false || !r.phone) return false;
      const cats = Array.isArray(r.allowedCategories) ? r.allowedCategories : ['all'];
      if (cats.includes('all')) return true;
      const grp = getGroupIdForRequestType(normKey);
      return cats.includes(grp) || cats.includes(normKey);
    });

    if (activeRecipients.length === 0) {
      return { dispatched: false, reason: 'no_matching_recipients' };
    }

    // فحص الساعات الهادئة (Quiet Hours) — باستثناء الأنواع الحرجة
    const urgentSet = new Set(config.quietHours?.urgentBypassTypes || []);
    if (triggerSource !== 'quiet_flush' && isInQuietHoursNow(config.quietHours) && !urgentSet.has(normKey)) {
      if (db) {
        for (const rcp of activeRecipients) {
          await db.query(
            `INSERT INTO public.whatsapp_request_dispatches (request_id, request_type, recipient_phone, dispatch_status, request_snapshot)
             VALUES ($1, $2, $3, 'QUEUED_QUIET', $4::jsonb)
             ON CONFLICT (request_id, recipient_phone) DO NOTHING`,
            [String(request.id), normKey, rcp.phone, JSON.stringify(request)]
          ).catch(() => { });
        }
      }
      return { dispatched: false, queuedQuiet: true, reason: 'quiet_hours' };
    }

    let sentCount = 0;
    const ttlHours = Math.max(1, parseInt(config.interactiveControl?.tokenTtlHours || '72', 10) || 72);

    for (const rcp of activeRecipients) {
      // منع التكرار الذري على قاعدة البيانات
      if (db) {
        const insDisp = await db.query(
          `INSERT INTO public.whatsapp_request_dispatches (request_id, request_type, recipient_phone, dispatch_status, request_snapshot)
           VALUES ($1, $2, $3, 'SENDING', $4::jsonb)
           ON CONFLICT (request_id, recipient_phone) DO UPDATE
           SET dispatch_status = CASE WHEN public.whatsapp_request_dispatches.dispatch_status IN ('QUEUED_QUIET', 'FAILED') THEN 'SENDING' ELSE public.whatsapp_request_dispatches.dispatch_status END
           RETURNING id, dispatch_status`,
          [String(request.id), normKey, rcp.phone, JSON.stringify(request)]
        );
        const rowStatus = insDisp.rows[0]?.dispatch_status;
        if (rowStatus !== 'SENDING') {
          continue; // تم إرساله مسبقاً لهذا الرقم
        }
      }

      const approveToken = rcp.canDecide ? crypto.randomBytes(20).toString('base64url') : null;
      const rejectToken = rcp.canDecide ? crypto.randomBytes(20).toString('base64url') : null;

      let shortCode = Math.floor(1000 + Math.random() * 8999);
      let msgRowId = null;

      if (db) {
        const msgIns = await db.query(
          `INSERT INTO public.whatsapp_request_messages
           (request_id, session_id, recipient_phone, approve_token_hash, reject_token_hash, token_expires_at)
           VALUES ($1, 'hr_main', $2, $3, $4, NOW() + ($5 || ' hours')::interval)
           RETURNING id, short_code`,
          [
            String(request.id),
            rcp.phone,
            approveToken ? sha256(approveToken) : null,
            rejectToken ? sha256(rejectToken) : null,
            String(ttlHours)
          ]
        );
        if (msgIns.rows[0]) {
          msgRowId = msgIns.rows[0].id;
          shortCode = msgIns.rows[0].short_code;
        }
      }

      const message = formatServerRequestWhatsAppMessage({
        request,
        settings,
        config,
        shortCode,
        approveToken,
        rejectToken,
        canRecipientDecide: rcp.canDecide !== false
      });

      const sendRes = await sendToWhatsAppGateway({
        sessionId: 'hr_main',
        phone: rcp.phone,
        message
      });

      let pollMsgId = null;
      if (sendRes.success && rcp.canDecide !== false && config.interactiveControl?.enabled !== false && config.interactiveControl?.enablePollWidget === true) {
        const pollRes = await sendToWhatsAppGateway({
          sessionId: 'hr_main',
          phone: rcp.phone,
          poll: {
            name: `قرار سريع للطلب #${shortCode} (${request.employeeName || ''})`,
            values: ['✅ قبول واعتماد الطلب', '❌ رفض الطلب'],
            selectableCount: 1
          }
        });
        if (pollRes.success) pollMsgId = pollRes.messageId;
      }

      if (db) {
        if (msgRowId && (sendRes.messageId || pollMsgId)) {
          await db.query(
            `UPDATE public.whatsapp_request_messages SET wa_message_id = $1, poll_message_id = $2 WHERE id = $3`,
            [sendRes.messageId || null, pollMsgId || null, msgRowId]
          ).catch(() => { });
        }
        await db.query(
          `UPDATE public.whatsapp_request_dispatches
           SET dispatch_status = $1, message_preview = $2, error_message = $3
           WHERE request_id = $4 AND recipient_phone = $5`,
          [sendRes.success ? 'SENT' : 'FAILED', message, sendRes.error || null, String(request.id), rcp.phone]
        ).catch(() => { });
      }

      if (sendRes.success) sentCount++;
    }

    return { dispatched: sentCount > 0, sentCount };
  } catch (err) {
    console.warn('[WA Requests Notifier Error]:', err.message);
    return { dispatched: false, error: err.message };
  }
}

/**
 * التحقق من صلاحية المرسل في الواتساب لاتخاذ قرارات الطلبات
 */
async function resolveAuthorizedWhatsAppDecider(db, settings, senderPhone, senderLid, senderJid) {
  const config = await getAuthoritativeWhatsAppRequestsConfig(db, settings);
  const candidates = Array.from(new Set([
    sanitizePhoneEgypt(senderPhone),
    String(senderPhone || '').replace(/\D/g, ''),
    String(senderLid || '').replace(/\D/g, ''),
    String(senderJid || '').split('@')[0].split(':')[0].replace(/\D/g, '')
  ].filter(Boolean)));

  const matched = (config.recipients || []).find((r) => {
    if (!r || r.enabled === false || !r.phone) return false;
    const cleanAuth = sanitizePhoneEgypt(r.phone);
    const suffix = cleanAuth.slice(-9);
    return candidates.some((cand) => cand === cleanAuth || (suffix.length === 9 && cand.endsWith(suffix)));
  });

  if (matched) return { authorized: Boolean(matched.canDecide), recipient: matched, config };

  // التوافق العكسي مع رقم المالك العام إذا كان مضافاً بالمنظومة ولم يكن ضمن القائمة
  const ownerFallback = sanitizePhoneEgypt(settings?.orgSettings?.biometricWhatsAppAlerts?.ownerWhatsAppNumber || settings?.orgSettings?.ownerPhone || '');
  if (ownerFallback) {
    const suffix = ownerFallback.slice(-9);
    const isOwner = candidates.some((cand) => cand === ownerFallback || (suffix.length === 9 && cand.endsWith(suffix)));
    if (isOwner) {
      return {
        authorized: true,
        recipient: { phone: ownerFallback, label: 'د/ سيف مقرب (المالك)', role: 'owner', canDecide: true },
        config
      };
    }
  }

  return { authorized: false, recipient: null, config };
}

/**
 * تحليل رسائل وأوامر الطلبات الواردة من الواتساب (اقتباس / كود قصير / تصويت / !طلبات)
 */
export async function handleIncomingWhatsAppRequestCommand({
  db,
  io,
  redis,
  storageKey,
  withSettingsWriteLock,
  getSettingsFromStorage,
  saveSettingsToStorage,
  senderPhone,
  senderLid,
  senderJid,
  quotedMessageId,
  pollVote,
  message,
  returnDetailed = false
}) {
  const wrapReply = (replyText, allChunks = null) => {
    if (!returnDetailed) return replyText;
    const list = Array.isArray(allChunks) && allChunks.length > 0
      ? allChunks.filter(Boolean)
      : (replyText ? [replyText] : []);
    return { reply: replyText || null, replies: list };
  };
  try {
    const settings = await getSettingsFromStorage(storageKey);
    if (!settings) return wrapReply(null);

    const auth = await resolveAuthorizedWhatsAppDecider(db, settings, senderPhone, senderLid, senderJid);
    if (!auth.recipient) return wrapReply(null); // تجاهل صامت للأرقام غير المصرح لها

    const rawText = String(message || '').trim();
    const normCmd = rawText.replace(/^[\s!#\/:]+/, '').trim();

    // 1. أمر الاستعلام الفوري عن الطلبات المعلقة (!طلبات / طلبات [اليوم|إضافي|إجازات|سلف|بصمة|جزاءات] / !pending)
    const listCmdMatch = normCmd.match(/^(?:طلبات|الطلبات|pending|requests)(?:\s+(.+))?$/i);
    if (listCmdMatch) {
      const filterArg = String(listCmdMatch[1] || '').trim().toLowerCase();
      let pendingReqs = collectUnifiedServerPendingRequests(settings);

      let headerLabel = 'الطلبات المعلقة بانتظار القرار';
      if (filterArg && !/^(الكل|all)$/i.test(filterArg)) {
        const todayStr = new Date().toISOString().slice(0, 10);
        if (/اليوم|today/.test(filterArg)) {
          headerLabel = `طلبات اليوم المعلقة (${todayStr})`;
          pendingReqs = pendingReqs.filter((r) => String(r.date || r.startDate || r.createdAt || '').slice(0, 10) === todayStr);
        } else if (/اضاف|إضاف|overtime/.test(filterArg)) {
          headerLabel = 'طلبات الساعات الإضافية المعلقة';
          pendingReqs = pendingReqs.filter((r) => normalizeServerRequestTypeKey(r) === 'overtime');
        } else if (/اجاز|إجاز|leave/.test(filterArg)) {
          headerLabel = 'طلبات الإجازات المعلقة';
          pendingReqs = pendingReqs.filter((r) => getGroupIdForRequestType(normalizeServerRequestTypeKey(r)) === 'leaves');
        } else if (/سلف|ادوي|أدوي|مديون|loan|meds/.test(filterArg)) {
          headerLabel = 'طلبات السلف والأدوية المعلقة';
          pendingReqs = pendingReqs.filter((r) => getGroupIdForRequestType(normalizeServerRequestTypeKey(r)) === 'loans');
        } else if (/بصم|استراح|بريك|punch|break/.test(filterArg)) {
          headerLabel = 'طلبات البصمة والاستراحة المعلقة';
          pendingReqs = pendingReqs.filter((r) => getGroupIdForRequestType(normalizeServerRequestTypeKey(r)) === 'attendance_punch');
        } else if (/جز|تظلم|penalty/.test(filterArg)) {
          headerLabel = 'طلبات الجزاءات والتظلمات المعلقة';
          pendingReqs = pendingReqs.filter((r) => getGroupIdForRequestType(normalizeServerRequestTypeKey(r)) === 'penalties');
        }
      }

      if (pendingReqs.length === 0) {
        return `✅ لا توجد طلبات مطابقة في (${headerLabel}) حالياً.`;
      }

      const codeMap = new Map();
      if (db) {
        const ids = pendingReqs.map((r) => String(r.id));
        const resCodes = await db.query(
          'SELECT request_id, MAX(short_code) AS short_code FROM public.whatsapp_request_messages WHERE request_id = ANY($1::text[]) GROUP BY request_id',
          [ids]
        ).catch(() => ({ rows: [] }));
        for (const row of resCodes.rows) codeMap.set(String(row.request_id), row.short_code);

        // ⚡ Auto-Mint: منح كود سريع فوراً لأي طلب قديم أو غير مرسل سابقاً ليمكن البت فيه فوراً بالرد!
        const missingIds = ids.filter((id) => !codeMap.has(id));
        for (const reqId of missingIds) {
          const ttlHours = Math.max(24, parseInt(auth.config?.interactiveControl?.tokenTtlHours || '72', 10) || 72);
          const ins = await db.query(
            `INSERT INTO public.whatsapp_request_messages
             (request_id, session_id, recipient_phone, token_expires_at)
             VALUES ($1, 'hr_main', $2, NOW() + ($3 || ' hours')::interval)
             RETURNING short_code`,
            [reqId, auth.recipient.phone, String(ttlHours)]
          ).catch(() => ({ rows: [] }));
          if (ins.rows?.[0]?.short_code) {
            codeMap.set(reqId, ins.rows[0].short_code);
          }
        }
      }

      const formattedLines = pendingReqs.map((r, i) => {
        const sc = codeMap.get(String(r.id));
        const norm = normalizeServerRequestTypeKey(r);
        const label = r.typeLabel || SERVER_TYPE_LABELS[norm] || 'طلب إداري';
        const otExtra = r.hours || r.overtimeHours ? ` (+${r.hours || r.overtimeHours} س)` : '';
        const extra = r.amount ? ` (${formatMoney(r.amount)} ج.م)` : (r.daysCount ? ` (${r.daysCount} يوم)` : otExtra);
        const dateTag = r.date || r.startDate ? ` · ${String(r.date || r.startDate).slice(0, 10)}` : '';
        const stageTag = (serverIsDualApprovalRequest(r, settings) && !serverIsBranchWithoutManager(r.branchId, settings) && !r.branchApproved) ? ' 🏢' : '';
        return `${i + 1}. ${sc ? `*#${sc}* ` : ''}${label} — *${r.employeeName || 'موظف'}*${extra}${dateTag}${stageTag}`;
      });

      const CHUNK_SIZE = 12;
      const chunks = [];
      for (let i = 0; i < formattedLines.length; i += CHUNK_SIZE) {
        chunks.push(formattedLines.slice(i, i + CHUNK_SIZE));
      }

      const totalCount = formattedLines.length;
      const messages = chunks.map((chunkLines, pageIdx) => {
        const pageHeader = chunks.length > 1
          ? `📋 *${headerLabel} (${totalCount} طلب) — جزء ${pageIdx + 1}/${chunks.length}:*`
          : `📋 *${headerLabel} (${totalCount}):*`;
        const footer = pageIdx === chunks.length - 1
          ? `━━━━━━━━━━━━━━━━━━━━━\n💡 للبت الفوري: \`قبول #الكود\` · \`رفض #الكود السبب\`\n🔍 التفاصيل: \`تفاصيل #الكود\` · ✏️ تعديل: \`تعديل #الكود 2.5 س\``
          : `━━━━━━━━━━━━━━━━━━━━━\n⏬ يتبع باقي الطلبات في الرسالة التالية...`;
        return `${pageHeader}\n━━━━━━━━━━━━━━━━━━━━━\n${chunkLines.join('\n')}\n${footer}`;
      });

      // عند الاستدعاء التفصيلي من البوابة نعيد كافة الأجزاء لتُرسل مباشرةً إلى نفس senderJid دون تشتيت بين @s.whatsapp.net و @lid
      if (returnDetailed) {
        return wrapReply(messages[messages.length - 1], messages);
      }

      // إرسال الأجزاء الأولى مباشرة والرد بالجزء الأخير حتى لا يتم قص القائمة أبداً
      for (let i = 0; i < messages.length - 1; i++) {
        await sendToWhatsAppGateway({
          sessionId: 'hr_main',
          phone: auth.recipient.phone,
          jid: senderJid || undefined,
          message: messages[i]
        }).catch(() => { });
      }

      return messages[messages.length - 1];
    }

    // 1.5. أمر استعراض التفاصيل الكاملة لطلب بالكود (!تفاصيل #1042)
    const detailsMatch = normCmd.match(/^(?:تفاصيل|معاينة|معاينه|details|info|show)\s+#?(\d{3,8})$/i);
    if (detailsMatch) {
      const targetSc = parseInt(detailsMatch[1], 10);
      let reqIdFromDb = null;
      if (db) {
        const sRes = await db.query('SELECT request_id FROM public.whatsapp_request_messages WHERE short_code = $1 LIMIT 1', [targetSc]).catch(() => ({ rows: [] }));
        reqIdFromDb = sRes.rows?.[0]?.request_id || null;
      }
      if (!reqIdFromDb) {
        return `⚠️ لم يتم العثور على طلب مرتبط بالكود *#${targetSc}*. أرسل \`طلبات\` لتحديث الأكواد.`;
      }
      const allPending = collectUnifiedServerPendingRequests(settings);
      const reqObj = allPending.find((r) => String(r.id) === String(reqIdFromDb)) ||
        (settings.requests || []).find((r) => r && String(r.id) === String(reqIdFromDb));
      if (!reqObj) {
        return `⚠️ الطلب *#${targetSc}* غير موجود في السجلات الحالية.`;
      }
      return formatServerRequestWhatsAppMessage({
        request: reqObj,
        settings,
        config: auth.config,
        shortCode: targetSc,
        approveToken: null,
        rejectToken: null,
        canRecipientDecide: auth.authorized
      });
    }

    // 2. معالجة التصويت (WhatsApp Poll) أو الرد النصي بالاقتباس أو الكود أو أمر "تعديل"
    let action = null;
    let shortCode = null;
    let inlineAmount = null;
    let inlineHours = null;
    let notes = '';

    if (pollVote && pollVote.selectedOption) {
      const opt = String(pollVote.selectedOption);
      if (opt.includes('قبول') || opt.includes('✅')) action = 'approve';
      else if (opt.includes('رفض') || opt.includes('❌')) action = 'reject';
    } else if (rawText) {
      const cleaned = rawText.replace(/[✅👍]/g, 'قبول ').replace(/[❌👎]/g, 'رفض ').trim();
      const m = cleaned.match(/^(قبول|موافق|موافقة|اعتماد|تعديل|تحديث|نعم|approve|ok|yes|edit|1|رفض|مرفوض|لا|reject|no|2)(?:\s+#?(\d{3,8}))?(?:\s+([\s\S]+))?$/i);
      if (!m) return null;

      const verb = m[1].toLowerCase();
      action = ['قبول', 'موافق', 'موافقة', 'اعتماد', 'تعديل', 'تحديث', 'نعم', 'approve', 'ok', 'yes', 'edit', '1'].includes(verb) ? 'approve' : 'reject';
      if (m[2]) shortCode = parseInt(m[2], 10);
      const restText = (m[3] || '').trim();

      if (action === 'approve' && restText) {
        // دعم: "تعديل #1042 2.5 س" أو "قبول #1042 2.5 ساعة" أو "قبول #1042 600"
        const hoursMatch = restText.match(/^(\d+(?:\.\d+)?)\s*(?:س|ساعة|ساعات|hr|hrs|h)(?:\s+(.*))?$/i);
        const amtMatch = restText.match(/^(\d+(?:\.\d+)?)(?:\s+(.*))?$/);
        if (hoursMatch) {
          inlineHours = parseFloat(hoursMatch[1]);
          notes = (hoursMatch[2] || '').trim();
        } else if (amtMatch) {
          inlineAmount = parseFloat(amtMatch[1]);
          notes = (amtMatch[2] || '').trim();
        } else {
          notes = restText;
        }
      } else {
        notes = restText;
      }

      // في حال كتب المستخدم: "قبول 600" أو "تعديل 2.5" مع الاقتباس
      if (quotedMessageId && shortCode && !restText) {
        // سيُفحص نوع الطلب بعد جلب msgRow لتحديد هل الرقم مبلغ أم ساعات أم كود طلب
      }
    }

    if (!action) return null;
    if (!auth.authorized) {
      return '⛔ عذراً، هذا الرقم مسجل للمتابعة والاطلاع فقط ولا يملك صلاحية القبول أو الرفض عبر الواتساب.';
    }

    // البحث عن الطلب المرتبط في قاعدة البيانات
    let msgRow = null;
    if (db) {
      if (quotedMessageId) {
        const qRes = await db.query(
          'SELECT * FROM public.whatsapp_request_messages WHERE wa_message_id = $1 OR poll_message_id = $1 LIMIT 1',
          [String(quotedMessageId)]
        );
        msgRow = qRes.rows[0] || null;
        // إذا كان الرد باقتباس وكان الرقم هو تعديل مبلغ أو ساعات
        if (msgRow && shortCode && inlineAmount === null && inlineHours === null) {
          const unified = collectUnifiedServerPendingRequests(settings);
          const reqObj = unified.find((r) => r && String(r.id) === String(msgRow.request_id)) ||
            (settings.requests || []).find((r) => r && String(r.id) === String(msgRow.request_id));
          const rk = reqObj ? normalizeServerRequestTypeKey(reqObj) : '';
          if (shortCode !== msgRow.short_code) {
            if (rk === 'loan' || rk === 'meds' || rk === 'bonus') {
              inlineAmount = shortCode;
              shortCode = msgRow.short_code;
            } else if (rk === 'overtime') {
              inlineHours = shortCode;
              shortCode = msgRow.short_code;
            }
          }
        }
      } else if (shortCode) {
        const sRes = await db.query(
          'SELECT * FROM public.whatsapp_request_messages WHERE short_code = $1 LIMIT 1',
          [shortCode]
        );
        msgRow = sRes.rows[0] || null;
      }
    }

    if (!msgRow) {
      if (shortCode || quotedMessageId) {
        return '⚠️ لم يتم العثور على طلب مطابق لهذه الرسالة أو الكود. أرسل `طلبات` لعرض المعلقات الحالية ومنح أكواد فورية للطلبات القديمة.';
      }
      return null;
    }

    // تحديد هل الرقم في inlineAmount هو فعلياً ساعات لطلب إضافي أم بريك أم مبلغ سلفة
    let overridePayload = {};
    const targetReqObj = collectUnifiedServerPendingRequests(settings).find((r) => String(r.id) === String(msgRow.request_id)) ||
      (settings.requests || []).find((r) => r && String(r.id) === String(msgRow.request_id));
    const targetNormKey = targetReqObj ? normalizeServerRequestTypeKey(targetReqObj) : '';

    if (inlineHours !== null) {
      if (targetNormKey === 'forgotten_break') {
        overridePayload.breakHours = inlineHours;
      } else {
        overridePayload.overtimeHours = inlineHours;
      }
    } else if (inlineAmount !== null) {
      if (targetNormKey === 'overtime') {
        overridePayload.overtimeHours = inlineAmount;
        inlineHours = inlineAmount;
        inlineAmount = null;
      } else if (targetNormKey === 'forgotten_break') {
        overridePayload.breakHours = inlineAmount;
        inlineHours = inlineAmount;
        inlineAmount = null;
      } else {
        overridePayload.amount = inlineAmount;
      }
    }

    const execRes = await executeServerRequestDecision({
      db,
      io,
      redis,
      storageKey,
      withSettingsWriteLock,
      getSettingsFromStorage,
      saveSettingsToStorage,
      requestId: msgRow.request_id,
      decision: action,
      reason: notes,
      overrides: overridePayload,
      actor: {
        name: `${auth.recipient.label} (واتساب)`,
        role: auth.recipient.role || 'owner',
        phone: auth.recipient.phone,
        via: pollVote ? 'wa_poll' : (quotedMessageId ? 'wa_quote_reply' : 'wa_short_code')
      }
    });

    if (!execRes.success) {
      return `❌ تعذر تنفيذ القرار: ${execRes.error || 'خطأ غير متوقع'}`;
    }

    if (execRes.alreadyDecided) {
      const stAr = execRes.existingStatus === 'approved' ? '✅ معتمد' : '❌ مرفوض';
      return `ℹ️ تم البت في الطلب *#${msgRow.short_code}* مسبقاً (${stAr}) بواسطة *${execRes.decidedBy}*.`;
    }

    if (db) {
      await db.query(
        `UPDATE public.whatsapp_request_messages SET consumed_at = NOW() WHERE request_id = $1`,
        [msgRow.request_id]
      ).catch(() => { });
      await db.query(
        `UPDATE public.whatsapp_request_dispatches
         SET dispatch_status = 'DECIDED', decided_action = $1, decided_by_phone = $2, decided_via = $3, decision_notes = $4, decided_at = NOW()
         WHERE request_id = $5`,
        [execRes.decision, auth.recipient.phone, pollVote ? 'wa_poll' : (quotedMessageId ? 'wa_quote_reply' : 'wa_short_code'), notes || null, msgRow.request_id]
      ).catch(() => { });
    }

    // إشعار بقية أرقام الإدارة بتضارب/حسم الطلب لمنع التكرار (Multi-Owner Conflict Sync)
    if (auth.config?.interactiveControl?.notifyOtherRecipientsOnDecision !== false) {
      const otherPhones = (auth.config.recipients || [])
        .filter((r) => r && r.enabled !== false && r.phone && r.phone !== auth.recipient.phone)
        .map((r) => r.phone);
      for (const otherPhone of otherPhones) {
        sendToWhatsAppGateway({
          sessionId: 'hr_main',
          phone: otherPhone,
          message: `ℹ️ *إشعار متابعة:* تم حسم الطلب *#${msgRow.short_code}* (${execRes.request.employeeName || ''}) بـ *${execRes.decision === 'approved' ? '✅ القبول' : '❌ الرفض'}* بواسطة *${auth.recipient.label}* عبر الواتساب.`
        }).catch(() => { });
      }
    }

    const r = execRes.request;
    const norm = normalizeServerRequestTypeKey(r);
    const label = r.typeLabel || SERVER_TYPE_LABELS[norm] || 'طلب إداري';
    const overrideText = inlineAmount !== null
      ? `\n💰 تم تعديل المبلغ المعتمد إلى: *${formatMoney(inlineAmount)} ج.م*`
      : (inlineHours !== null ? `\n⏱️ تم تعديل الساعات المعتمدة إلى: *${inlineHours} ساعة*` : '');
    const notesText = notes ? `\n💬 الملاحظة المسجلة: ${notes}` : '';

    return (
      `${execRes.decision === 'approved' ? '✅ *تم اعتماد وتنفيذ الطلب بنجاح!*' : '❌ *تم رفض الطلب وتحديث السجلات بنجاح!*'}\n` +
      `━━━━━━━━━━━━━━━━━━━━━\n` +
      `🔖 الكود: *#${msgRow.short_code}*\n` +
      `📋 النوع: ${label}\n` +
      `👤 الموظف: *${r.employeeName || 'موظف'}*` +
      `${overrideText}${notesText}\n` +
      `━━━━━━━━━━━━━━━━━━━━━\n` +
      `⚡ تم التحديث الفوري في صفحة الإدارة العليا وإشعار الموظف.`
    );
  } catch (err) {
    console.warn('[WA Inbound Request Command Error]:', err.message);
    return null;
  }
}

/**
 * تسجيل كافة مسارات الـ API وصفحة القرار السريع للموبايل وشيطان تفريغ الساعات الهادئة
 */
export function registerWhatsAppRequestsRoutes(app, db, io, redis, storageKey, withSettingsWriteLock, getSettingsFromStorage, saveSettingsToStorage, verifyClientRequest) {
  ensureWhatsAppRequestsSchema(db);

  // 1. جلب الإعدادات (مع مقارنة موثوقة بدون ارتداد)
  app.get('/api/whatsapp/requests/config', async (req, res) => {
    try {
      const settings = await getSettingsFromStorage(storageKey);
      const config = await getAuthoritativeWhatsAppRequestsConfig(db, settings);
      res.json({ success: true, config });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 2. حفظ الإعدادات وتثبيتها ذرياً في app_settings + Redis + outstock_settings
  app.post('/api/whatsapp/requests/config', async (req, res) => {
    try {
      const auth = verifyClientRequest(req);
      if (!auth.isAuthorized) {
        return res.status(401).json({ success: false, error: 'غير مصرح' });
      }
      const incoming = req.body?.config;
      if (!incoming || typeof incoming !== 'object') {
        return res.status(400).json({ success: false, error: 'بيانات الإعدادات مفقودة' });
      }

      const nowIso = new Date().toISOString();
      const saved = await withSettingsWriteLock(storageKey, async () => {
        const settings = (await getSettingsFromStorage(storageKey)) || {};
        const currentCfg = await getAuthoritativeWhatsAppRequestsConfig(db, settings);
        const nextRevision = Math.max(Number(currentCfg?.configRevision) || 1, Number(incoming.configRevision) || 1) + 1;

        const cleanConfig = normalizeServerWhatsAppRequestsConfig({
          ...incoming,
          configRevision: nextRevision,
          updatedAt: nowIso
        });

        if (!settings.orgSettings || typeof settings.orgSettings !== 'object') settings.orgSettings = {};
        settings.orgSettings.whatsappRequestsConfig = cleanConfig;
        settings.updatedAt = nowIso;

        if (db) {
          await db.query(
            `INSERT INTO public.outstock_settings (setting_key, setting_value, updated_at)
             VALUES ($1, $2::jsonb, NOW())
             ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value, updated_at = NOW()`,
            [SETTING_KEY_OUTSTOCK, JSON.stringify(cleanConfig)]
          ).catch(() => { });
        }

        await saveSettingsToStorage(storageKey, settings, req.ip || 'wa-requests-config', settings);
        return cleanConfig;
      });

      if (io) {
        io.emit('entity:changed', {
          entityType: 'orgSettings',
          entityId: 'whatsappRequestsConfig',
          action: 'sync',
          data: { whatsappRequestsConfig: saved }
        });
      }

      res.json({ success: true, config: saved });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 3. سجل إرسال وقرارات الواتساب
  app.get('/api/whatsapp/requests/logs', async (req, res) => {
    try {
      if (!db) return res.json({ success: true, logs: [] });
      const limit = Math.min(Math.max(parseInt(req.query.limit || '20', 10) || 20, 1), 100);
      const q = await db.query(
        `SELECT d.*, m.short_code
         FROM public.whatsapp_request_dispatches d
         LEFT JOIN LATERAL (
           SELECT short_code FROM public.whatsapp_request_messages m
           WHERE m.request_id = d.request_id AND m.recipient_phone = d.recipient_phone
           ORDER BY m.id DESC LIMIT 1
         ) m ON TRUE
         ORDER BY d.created_at DESC LIMIT $1`,
        [limit]
      );
      res.json({ success: true, logs: q.rows || [] });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 4. إرسال رسالة تجريبية تفاعلية
  app.post('/api/whatsapp/requests/test', async (req, res) => {
    try {
      const auth = verifyClientRequest(req);
      if (!auth.isAuthorized) {
        return res.status(401).json({ success: false, error: 'غير مصرح' });
      }
      const { phone, requestType = 'leave', sampleRequest = null } = req.body || {};
      const settings = await getSettingsFromStorage(storageKey);
      const config = await getAuthoritativeWhatsAppRequestsConfig(db, settings);

      const targetPhone = sanitizePhoneEgypt(phone || config.recipients?.[0]?.phone || settings?.orgSettings?.ownerPhone || '');
      if (!targetPhone || targetPhone.length < 9) {
        return res.status(400).json({ success: false, error: 'يرجى إضافة أو تحديد رقم هاتف صحيح للاختبار أولاً' });
      }

      const normKey = normalizeServerRequestTypeKey(requestType);
      const testReq = sampleRequest || {
        id: `test_wa_${Date.now()}`,
        type: normKey,
        typeLabel: SERVER_TYPE_LABELS[normKey] || 'طلب تجريبي',
        employeeName: settings?.employees?.[0]?.name || 'د. أحمد محمود (تجربة)',
        employeeCode: settings?.employees?.[0]?.code || '105',
        branchId: settings?.branches?.[0]?.id || 'BR01',
        branchName: settings?.branches?.[0]?.name || 'الفرع الرئيسي',
        date: new Date().toISOString().slice(0, 10),
        amount: (normKey === 'loan' || normKey === 'meds') ? 1000 : undefined,
        daysCount: normKey.includes('leave') ? 2 : undefined,
        reason: 'رسالة اختبار حية من تبويب الطلبات بمركز الواتساب',
        createdAt: new Date().toISOString()
      };

      const msg = formatServerRequestWhatsAppMessage({
        request: testReq,
        settings,
        config,
        shortCode: 9999,
        approveToken: 'test_preview_token',
        rejectToken: 'test_preview_token',
        canRecipientDecide: true
      });

      const sendRes = await sendToWhatsAppGateway({
        sessionId: 'hr_main',
        phone: targetPhone,
        message: `🧪 *[رسالة اختبار نموذج طلب]*\n\n${msg}`
      });

      if (!sendRes.success) {
        return res.status(503).json({ success: false, error: sendRes.error || 'تعذر الإرسال عبر خادم الواتساب' });
      }

      res.json({ success: true, message: `تم إرسال الرسالة التجريبية بنجاح إلى +${targetPhone}` });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 5. استقبال الردود والأوامر الواردة من whatsapp-server.js
  app.post('/api/whatsapp/requests/inbound-decision', async (req, res) => {
    try {
      const { senderPhone, senderLid, senderJid, quotedMessageId, pollVote, message } = req.body || {};
      const result = await handleIncomingWhatsAppRequestCommand({
        db, io, redis, storageKey, withSettingsWriteLock, getSettingsFromStorage, saveSettingsToStorage,
        senderPhone, senderLid, senderJid, quotedMessageId, pollVote, message,
        returnDetailed: true
      });
      const replyText = typeof result === 'string' ? result : (result?.reply || null);
      const repliesArr = (result && Array.isArray(result.replies) && result.replies.length > 0)
        ? result.replies
        : (replyText ? [replyText] : []);
      res.json({ success: true, reply: replyText, replies: repliesArr });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 6. صفحة القرار السريع بضغطة واحدة (GET لا ينفذ أبداً لحمايتها من بوت معاينة الروابط!)
  app.get('/api/wa-action/view/:action/:token', async (req, res) => {
    try {
      const action = req.params.action === 'r' ? 'reject' : 'approve';
      const token = String(req.params.token || '').trim();

      if (token === 'test_preview_token' || token.startsWith('demo_')) {
        return res.send(renderMagicLinkHtml({
          isDemo: true,
          action,
          title: 'بطاقة معاينة تجريبية',
          subtitle: 'هذه معاينة تفاعلية لكيفية ظهور صفحة القرار للمالك عند الضغط من الواتساب.'
        }));
      }

      if (!db) return res.status(503).send('Database unavailable');
      const tokenHash = sha256(token);
      const col = action === 'approve' ? 'approve_token_hash' : 'reject_token_hash';
      const q = await db.query(
        `SELECT m.*, d.request_snapshot
         FROM public.whatsapp_request_messages m
         LEFT JOIN public.whatsapp_request_dispatches d ON d.request_id = m.request_id AND d.recipient_phone = m.recipient_phone
         WHERE m.${col} = $1 LIMIT 1`,
        [tokenHash]
      );

      if (q.rows.length === 0) {
        return res.status(404).send(renderMagicLinkHtml({ error: 'رابط القرار غير صالح أو غير موجود.' }));
      }
      const row = q.rows[0];
      if (row.consumed_at) {
        return res.send(renderMagicLinkHtml({ error: 'تم استخدام هذا الرابط وحسم الطلب مسبقاً.' }));
      }
      const settings = await getSettingsFromStorage(storageKey);
      const config = await getAuthoritativeWhatsAppRequestsConfig(db, settings);
      const reqObj = (settings?.requests || []).find((r) => r && String(r.id) === String(row.request_id)) || row.request_snapshot || { id: row.request_id };
      const stillPending = isServerPendingRequest(reqObj);
      if (new Date(row.token_expires_at).getTime() < Date.now() && !stillPending) {
        return res.status(410).send(renderMagicLinkHtml({ error: 'انتهت صلاحية رابط القرار السريع.' }));
      }
      const normKey = normalizeServerRequestTypeKey(reqObj);

      const ctrl = config.interactiveControl || {};
      const amountVal = parseFloat(reqObj.amount || reqObj.totalAmount || 0) || 0;
      const needsPin = Boolean(ctrl.magicLinkPin) && (
        ctrl.requirePinOnMagicLink === true ||
        (amountVal > 0 && amountVal >= (parseFloat(ctrl.pinHighRiskThreshold) || 2000))
      );

      return res.send(renderMagicLinkHtml({
        action,
        token,
        shortCode: row.short_code,
        request: reqObj,
        typeLabel: reqObj.typeLabel || SERVER_TYPE_LABELS[normKey] || 'طلب إداري',
        needsPin,
        allowAmountEdit: action === 'approve' && (normKey === 'loan' || normKey === 'meds' || normKey === 'bonus'),
        allowBreakEdit: action === 'approve' && normKey === 'forgotten_break'
      }));
    } catch (err) {
      res.status(500).send(renderMagicLinkHtml({ error: err.message }));
    }
  });

  // 7. تنفيذ القرار عبر POST من بطاقة القرار السريع وحرق التوكن
  app.post('/api/wa-action/execute', async (req, res) => {
    try {
      const { action, token, reason = '', overrideAmount = null, overrideBreakHours = null, pin = '' } = req.body || {};
      if (!db || !token) return res.status(400).json({ success: false, error: 'بيانات الطلب غير مكتملة' });

      const act = action === 'reject' ? 'reject' : 'approve';
      const col = act === 'approve' ? 'approve_token_hash' : 'reject_token_hash';
      const tokenHash = sha256(token);

      const q = await db.query(`SELECT * FROM public.whatsapp_request_messages WHERE ${col} = $1 LIMIT 1`, [tokenHash]);
      if (q.rows.length === 0) return res.status(404).json({ success: false, error: 'الرابط غير صالح' });
      const row = q.rows[0];
      if (row.consumed_at) return res.status(409).json({ success: false, error: 'تم حسم هذا الطلب مسبقاً' });
      const settings = await getSettingsFromStorage(storageKey);
      const config = await getAuthoritativeWhatsAppRequestsConfig(db, settings);
      const ctrl = config.interactiveControl || {};
      const reqObj = (settings?.requests || []).find((r) => r && String(r.id) === String(row.request_id)) || {};
      if (new Date(row.token_expires_at).getTime() < Date.now() && !isServerPendingRequest(reqObj)) {
        return res.status(410).json({ success: false, error: 'انتهت صلاحية الرابط' });
      }
      const amountVal = parseFloat(reqObj.amount || reqObj.totalAmount || 0) || 0;
      const needsPin = Boolean(ctrl.magicLinkPin) && (
        ctrl.requirePinOnMagicLink === true ||
        (amountVal > 0 && amountVal >= (parseFloat(ctrl.pinHighRiskThreshold) || 2000))
      );

      if (needsPin && String(pin).trim() !== String(ctrl.magicLinkPin).trim()) {
        return res.status(403).json({ success: false, error: 'رمز الحماية (PIN) غير صحيح' });
      }

      const rcp = (config.recipients || []).find((r) => r && sanitizePhoneEgypt(r.phone) === sanitizePhoneEgypt(row.recipient_phone));
      const execRes = await executeServerRequestDecision({
        db, io, redis, storageKey, withSettingsWriteLock, getSettingsFromStorage, saveSettingsToStorage,
        requestId: row.request_id,
        decision: act,
        reason: String(reason || '').trim(),
        overrides: {
          ...(overrideAmount !== null && overrideAmount !== '' ? { amount: Number(overrideAmount) } : {}),
          ...(overrideBreakHours !== null && overrideBreakHours !== '' ? { breakHours: Number(overrideBreakHours) } : {})
        },
        actor: {
          name: `${rcp?.label || 'د/ سيف مقرب'} (واتساب سريع)`,
          role: rcp?.role || 'owner',
          phone: row.recipient_phone,
          via: 'wa_magic_link'
        }
      });

      if (!execRes.success) {
        return res.status(400).json({ success: false, error: execRes.error || 'تعذر تنفيذ القرار' });
      }

      await db.query('UPDATE public.whatsapp_request_messages SET consumed_at = NOW() WHERE request_id = $1', [row.request_id]).catch(() => { });
      await db.query(
        `UPDATE public.whatsapp_request_dispatches
         SET dispatch_status = 'DECIDED', decided_action = $1, decided_by_phone = $2, decided_via = 'wa_magic_link', decision_notes = $3, decided_at = NOW()
         WHERE request_id = $4`,
        [act === 'approve' ? 'approved' : 'rejected', row.recipient_phone, reason || null, row.request_id]
      ).catch(() => { });

      res.json({
        success: true,
        alreadyDecided: Boolean(execRes.alreadyDecided),
        decision: execRes.decision || execRes.existingStatus,
        message: execRes.alreadyDecided
          ? `تم البت في هذا الطلب مسبقاً (${execRes.existingStatus === 'approved' ? 'مقبول' : 'مرفوض'})`
          : (act === 'approve' ? '✅ تم اعتماد الطلب وتحديث صفحة الإدارة العليا بنجاح!' : '❌ تم رفض الطلب وتحديث صفحة الإدارة العليا بنجاح!')
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 8.5. مصفوفة صحة القنوات وكاشف الطلبات المفقودة/غير المرسلة + اختبار التوجيه الإداري (Genius Upgrades)
  app.get('/api/whatsapp/requests/health', async (req, res) => {
    try {
      const auth = verifyClientRequest(req);
      if (!auth.isAuthorized) return res.status(401).json({ success: false, error: 'غير مصرح' });

      const settings = await getSettingsFromStorage(storageKey);
      const config = await getAuthoritativeWhatsAppRequestsConfig(db, settings);
      const pending = collectUnifiedServerPendingRequests(settings);
      const pendingIds = pending.map((r) => String(r.id));

      let dispatchedSet = new Set();
      let failedCount = 0;
      let sentCount = 0;
      let quietCount = 0;
      let dbRequestsCount = 0;
      let missingFromStateCount = 0;

      if (db) {
        if (pendingIds.length > 0) {
          const dispQ = await db.query(
            `SELECT request_id, dispatch_status FROM public.whatsapp_request_dispatches WHERE request_id = ANY($1::text[])`,
            [pendingIds]
          ).catch(() => ({ rows: [] }));
          for (const d of dispQ.rows) {
            if (d.dispatch_status === 'SENT' || d.dispatch_status === 'DECIDED') {
              dispatchedSet.add(String(d.request_id));
              sentCount++;
            } else if (d.dispatch_status === 'QUEUED_QUIET') {
              dispatchedSet.add(String(d.request_id));
              quietCount++;
            } else if (d.dispatch_status === 'FAILED') {
              failedCount++;
            }
          }
        }
        const prQ = await db.query(
          `SELECT id FROM public.requests WHERE UPPER(COALESCE(status, 'PENDING')) IN ('PENDING', 'PENDING_ADMIN')`
        ).catch(() => ({ rows: [] }));
        dbRequestsCount = prQ.rows.length;
        const pendingAliasSet = new Set(pendingIds.flatMap(normalizeServerReqIdAliases));
        missingFromStateCount = prQ.rows.filter((row) => !normalizeServerReqIdAliases(row.id).some((a) => pendingAliasSet.has(a))).length;
      }

      const undispatchedPending = pending.filter((r) => !dispatchedSet.has(String(r.id))).map((r) => {
        const routing = explainServerRequestRouting(r, settings);
        const blockedByBranch = routing.mode === 'dual_branch_then_admin' && !r.branchApproved && config.waitForBranchManagerOnDualApproval !== false;
        return {
          id: r.id,
          type: normalizeServerRequestTypeKey(r),
          typeLabel: routing.typeLabel,
          employeeName: r.employeeName || '',
          employeeCode: r.employeeCode || '',
          branchName: r.branchName || routing.branchName || '',
          date: String(r.date || r.startDate || '').slice(0, 10),
          routingMode: routing.mode,
          blockedByBranch,
          reasonText: routing.reasons[0] || ''
        };
      });

      res.json({
        success: true,
        health: {
          waFeatureEnabled: config.enabled !== false,
          recipientsCount: (config.recipients || []).filter((r) => r && r.enabled !== false && r.phone).length,
          totalPendingInAdmin: pending.length,
          dispatchedPendingCount: dispatchedSet.size,
          undispatchedPendingCount: undispatchedPending.length,
          awaitingBranchManagerCount: undispatchedPending.filter((x) => x.blockedByBranch).length,
          readyToDispatchNowCount: undispatchedPending.filter((x) => !x.blockedByBranch).length,
          sentCount,
          failedCount,
          quietCount,
          dbPendingRequestsCount: dbRequestsCount,
          missingFromStateCount,
          undispatchedPreview: undispatchedPending.slice(0, 25)
        }
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.post('/api/whatsapp/requests/backfill-pending', async (req, res) => {
    try {
      const auth = verifyClientRequest(req);
      if (!auth.isAuthorized) return res.status(401).json({ success: false, error: 'غير مصرح' });

      const { forceBypassBranch = false, limit = 30 } = req.body || {};
      const maxBatch = Math.min(Math.max(parseInt(limit, 10) || 30, 1), 80);

      // 1. دمج أي طلبات موجودة في public.requests وغائبة عن app_settings.requests أولاً
      let reconciledFromDb = 0;
      if (db) {
        const prRows = await db.query(
          `SELECT id, request_type, status, payload FROM public.requests
           WHERE created_at >= NOW() - INTERVAL '45 days'
              OR UPPER(COALESCE(status, 'PENDING')) IN ('PENDING', 'PENDING_ADMIN')
           ORDER BY created_at DESC LIMIT 200`
        ).catch(() => ({ rows: [] }));

        if (prRows.rows.length > 0) {
          reconciledFromDb = await withSettingsWriteLock(storageKey, async () => {
            const st = (await getSettingsFromStorage(storageKey)) || {};
            if (!Array.isArray(st.requests)) st.requests = [];
            const deletedSet = new Set((Array.isArray(st._deletedIds) ? st._deletedIds : []).flatMap(normalizeServerReqIdAliases));
            const existAliases = new Set();
            ['requests', 'leaveRequests', 'loans', 'shiftSwaps', 'resignationRequests', 'permissionRequests'].forEach((k) => {
              (Array.isArray(st[k]) ? st[k] : []).forEach((item) => {
                if (item && item.id) normalizeServerReqIdAliases(item.id).forEach((a) => existAliases.add(a));
              });
            });
            let added = 0;
            for (const row of prRows.rows) {
              const p = typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload;
              if (!p || typeof p !== 'object') continue;
              const rId = String(p.id || row.id);
              const aliases = normalizeServerReqIdAliases(rId);
              if (aliases.some((a) => existAliases.has(a) || deletedSet.has(a))) continue;
              const rowSt = String(p.status || row.status || 'pending').toLowerCase();
              if (rowSt === 'deleted' || p.deleted) continue;
              st.requests.unshift({ ...p, id: rId, type: p.type || row.request_type || 'general' });
              aliases.forEach((a) => existAliases.add(a));
              added++;
            }
            if (added > 0) {
              st._requestsUpdatedAt = new Date().toISOString();
              await saveSettingsToStorage(storageKey, st, 'requests-backfill', st);
            }
            return added;
          });
        }
      }

      // 2. إعادة إرسال الطلبات المعلقة غير المرسلة أو الفاشلة عبر الواتساب
      const settings = await getSettingsFromStorage(storageKey);
      const pending = collectUnifiedServerPendingRequests(settings);
      let sentIds = new Set();
      if (db && pending.length > 0) {
        const dRes = await db.query(
          `SELECT request_id FROM public.whatsapp_request_dispatches
           WHERE request_id = ANY($1::text[]) AND dispatch_status IN ('SENT', 'DECIDED')`,
          [pending.map((r) => String(r.id))]
        ).catch(() => ({ rows: [] }));
        sentIds = new Set(dRes.rows.map((r) => String(r.request_id)));
      }

      const toSend = pending.filter((r) => !sentIds.has(String(r.id))).slice(0, maxBatch);
      let dispatchedCount = 0;
      let skippedCount = 0;
      for (const reqItem of toSend) {
        const resDisp = await dispatchRequestWhatsAppAlert({
          db,
          storageKey,
          getSettingsFromStorage,
          request: reqItem,
          triggerSource: forceBypassBranch ? 'quiet_flush' : (reqItem.branchApproved ? 'branch_forward' : 'submit')
        });
        if (resDisp?.dispatched) dispatchedCount++;
        else skippedCount++;
      }

      res.json({
        success: true,
        reconciledFromDb,
        totalPending: pending.length,
        attemptedCount: toSend.length,
        dispatchedCount,
        skippedCount
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.post('/api/whatsapp/requests/explain-routing', async (req, res) => {
    try {
      const auth = verifyClientRequest(req);
      if (!auth.isAuthorized) return res.status(401).json({ success: false, error: 'غير مصرح' });
      const { employeeId = '', employeeCode = '', branchId = '', requestType = 'overtime' } = req.body || {};
      const settings = await getSettingsFromStorage(storageKey);
      const explanation = explainServerRequestRouting({ employeeId, employeeCode, branchId, type: requestType }, settings);
      res.json({ success: true, explanation });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 8.6. نقطة تشخيص وتنظيف فوارق الطلبات المعلقة بين الإدارة والواتساب (Parity Audit & Safe Cleanup)
  app.get('/api/whatsapp/requests/parity-audit', async (req, res) => {
    try {
      const auth = verifyClientRequest(req);
      if (!auth.isAuthorized) return res.status(401).json({ success: false, error: 'غير مصرح' });
      const audit = await runWhatsAppRequestsParityAudit({
        db, io, redis, storageKey, withSettingsWriteLock, getSettingsFromStorage, saveSettingsToStorage,
        applyCleanup: false
      });
      if (!audit.success) return res.status(500).json(audit);
      res.json(audit);
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.post('/api/whatsapp/requests/parity-audit', async (req, res) => {
    try {
      const auth = verifyClientRequest(req);
      if (!auth.isAuthorized) return res.status(401).json({ success: false, error: 'غير مصرح' });
      const applyCleanup = req.body?.applyCleanup !== false && req.body?.dryRun !== true;
      const result = await runWhatsAppRequestsParityAudit({
        db, io, redis, storageKey, withSettingsWriteLock, getSettingsFromStorage, saveSettingsToStorage,
        applyCleanup
      });
      if (!result.success) return res.status(500).json(result);
      res.json(result);
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 8. شيطان تفريغ الساعات الهادئة (Quiet Hours Morning Digest Flusher)
  setInterval(async () => {
    try {
      if (!db) return;
      const settings = await getSettingsFromStorage(storageKey);
      if (!settings) return;
      const config = await getAuthoritativeWhatsAppRequestsConfig(db, settings);
      if (!config.enabled || isInQuietHoursNow(config.quietHours)) return;

      const q = await db.query(
        `SELECT DISTINCT ON (request_id) request_id, request_snapshot
         FROM public.whatsapp_request_dispatches
         WHERE dispatch_status = 'QUEUED_QUIET'
         ORDER BY request_id, created_at ASC LIMIT 15`
      );
      if (!q.rows.length) return;

      for (const row of q.rows) {
        const reqObj = (settings.requests || []).find((r) => r && String(r.id) === String(row.request_id)) || row.request_snapshot;
        if (reqObj) {
          await dispatchRequestWhatsAppAlert({
            db,
            storageKey,
            getSettingsFromStorage,
            request: reqObj,
            triggerSource: 'quiet_flush'
          });
        }
      }
    } catch { }
  }, 60000);
}

function escapeHtml(s) {
  return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function renderMagicLinkHtml({
  isDemo = false,
  error = '',
  action = 'approve',
  token = '',
  shortCode = '',
  request = {},
  typeLabel = '',
  needsPin = false,
  allowAmountEdit = false,
  allowBreakEdit = false
}) {
  const isApprove = action === 'approve';
  const accent = isApprove ? '#059669' : '#dc2626';
  const titleText = isApprove ? '✅ تأكيد قبول واعتماد الطلب' : '❌ تأكيد رفض الطلب';

  return `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(titleText)}</title>
  <style>
    body { font-family: system-ui, -apple-system, 'Segoe UI', Tahoma, sans-serif; background: #f1f5f9; margin: 0; padding: 18px; color: #0f172a; }
    .card { max-width: 460px; margin: 20px auto; background: #ffffff; border-radius: 18px; box-shadow: 0 12px 32px rgba(15,23,42,0.1); overflow: hidden; border: 1px solid #e2e8f0; }
    .hdr { background: ${accent}; color: #fff; padding: 20px; text-align: center; }
    .hdr h1 { margin: 0; font-size: 19px; font-weight: 800; }
    .hdr p { margin: 6px 0 0; font-size: 13px; opacity: 0.92; }
    .body { padding: 20px; }
    .meta { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 12px; padding: 14px; font-size: 13.5px; line-height: 1.7; margin-bottom: 16px; }
    label { display: block; font-size: 13px; font-weight: 700; margin: 12px 0 6px; color: #334155; }
    input, textarea { width: 100%; box-sizing: border-box; padding: 11px 12px; border-radius: 10px; border: 1.5px solid #cbd5e1; font-size: 14px; font-family: inherit; }
    .btn { width: 100%; padding: 14px; border: none; border-radius: 12px; background: ${accent}; color: #fff; font-size: 15px; font-weight: 800; cursor: pointer; margin-top: 16px; }
    .btn:disabled { opacity: 0.6; cursor: not-allowed; }
    .res { margin-top: 16px; padding: 14px; border-radius: 12px; font-weight: 700; text-align: center; display: none; }
  </style>
</head>
<body>
  <div class="card">
    <div class="hdr">
      <h1>${error ? '⚠️ تنبيه' : escapeHtml(titleText)}</h1>
      ${shortCode ? `<p>مرجع الطلب السريع: #${escapeHtml(shortCode)}</p>` : ''}
    </div>
    <div class="body">
      ${error ? `<div style="background:#fef2f2;color:#b91c1c;padding:16px;border-radius:12px;text-align:center;font-weight:700;">${escapeHtml(error)}</div>` :
      isDemo ? `<div style="background:#ecfdf5;color:#065f46;padding:16px;border-radius:12px;text-align:center;font-weight:700;">بطاقة المعاينة التجريبية — عند الإرسال الفعلي سيظهر هنا اسم الموظف وتفاصيل الطلب مع زر التأكيد الفوري.</div>` :
        `
        <div class="meta">
          <div><strong>نوع الطلب:</strong> ${escapeHtml(typeLabel)}</div>
          <div><strong>الموظف:</strong> ${escapeHtml(request.employeeName || 'موظف')}</div>
          <div><strong>الفرع:</strong> ${escapeHtml(request.branchName || 'الفرع الرئيسي')}</div>
          ${request.amount ? `<div><strong>المبلغ المطلوب:</strong> ${escapeHtml(request.amount)} ج.م</div>` : ''}
          ${request.reason ? `<div><strong>البيان:</strong> ${escapeHtml(request.reason)}</div>` : ''}
        </div>
        ${allowAmountEdit ? `<label>تعديل المبلغ المعتمد (اختياري - ج.م):</label><input id="overrideAmount" type="number" value="${escapeHtml(request.amount || '')}" />` : ''}
        ${allowBreakEdit ? `<label>ساعات الاستراحة المعتمدة:</label><input id="overrideBreak" type="number" step="0.25" value="${escapeHtml(request.currentBreakHours || 1)}" />` : ''}
        <label>${isApprove ? 'ملاحظات الإدارة (اختياري):' : 'سبب الرفض (يُرسل للموظف):'}</label>
        <textarea id="reason" rows="2" placeholder="${isApprove ? 'أضف ملاحظة اختيارية...' : 'اكتب سبب الرفض...'}"></textarea>
        ${needsPin ? `<label>🔐 رمز الحماية السريع (PIN):</label><input id="pin" type="password" inputmode="numeric" maxlength="6" placeholder="أدخل الرمز السري" />` : ''}
        <button id="execBtn" class="btn" onclick="submitDecision()">${isApprove ? '✅ تأكيد الاعتماد الآن' : '❌ تأكيد الرفض الآن'}</button>
        <div id="resultBox" class="res"></div>
        <script>
          async function submitDecision() {
            const btn = document.getElementById('execBtn');
            const box = document.getElementById('resultBox');
            btn.disabled = true;
            btn.textContent = '⏳ جاري التنفيذ...';
            try {
              const payload = {
                action: ${JSON.stringify(action)},
                token: ${JSON.stringify(token)},
                reason: document.getElementById('reason')?.value || '',
                overrideAmount: document.getElementById('overrideAmount')?.value || null,
                overrideBreakHours: document.getElementById('overrideBreak')?.value || null,
                pin: document.getElementById('pin')?.value || ''
              };
              const resp = await fetch('/api/wa-action/execute', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
              });
              const data = await resp.json();
              box.style.display = 'block';
              if (data.success) {
                box.style.background = '#dcfce7';
                box.style.color = '#166534';
                box.textContent = data.message;
                btn.style.display = 'none';
              } else {
                box.style.background = '#fee2e2';
                box.style.color = '#991b1b';
                box.textContent = '❌ ' + (data.error || 'فشل التنفيذ');
                btn.disabled = false;
                btn.textContent = ${JSON.stringify(isApprove ? '✅ تأكيد الاعتماد الآن' : '❌ تأكيد الرفض الآن')};
              }
            } catch (e) {
              box.style.display = 'block';
              box.style.background = '#fee2e2';
              box.style.color = '#991b1b';
              box.textContent = '❌ تعذر الاتصال بالخادم';
              btn.disabled = false;
            }
          }
        </script>
      `}
    </div>
  </div>
</body>
</html>`;
}
