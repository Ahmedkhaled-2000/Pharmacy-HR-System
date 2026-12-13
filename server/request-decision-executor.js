/**
 * server/request-decision-executor.js
 * محرك التنفيذ الذري لقرارات الطلبات على الخادم (Server-Side Atomic Request Decision Executor)
 * - ينفذ القبول والرفض وكافة الآثار الجانبية (السلف، الإجازات، الأذونات، الإضافي، البصمة، تبديل الورديات، الجزاءات، الاستقالات)
 * - يدعم التعديل المضمن للمبلغ أو ساعات الاستراحة (Inline Overrides)
 * - محمي بقفل التزامن ومنع التكرار والتعارض بين تعدد الملاك (Multi-Owner Race Guard & Idempotency)
 */

import { sendWhatsAppMessageDirect } from './biometric-manager.js';
import { SERVER_TYPE_LABELS, normalizeServerRequestTypeKey, sanitizePhoneEgypt } from './request-whatsapp-templates.js';
import { upsertAdjustmentFromRequestServer, resolveAdjustmentAmountServer } from './adjustment-helpers.js';
import { enforceDecisionRBAC } from './request-rbac-guard.js';
import { normalizeLoanSchedule } from './payroll-loans-daemon.js';
import {
  resolveAdjustmentUpdateServer,
  resolveLeaveUpdateServer,
  resolvePermissionUpdateServer
} from './request-attributes-core.js';
import {
  FIXED_HOURS_DEFICIT_REJECTION_REASON,
  evaluateShiftFixedHoursDeficit
} from './fixed-salary-helpers.js';
import {
  applyTimedPermissionGrantToSettings,
  revokeTimedPermissionGrantFromSettings
} from './mobile-rbac-core.js';

const TERMINAL_STATUSES = new Set(['approved', 'rejected', 'cancelled', 'waived', 'paid', 'partial', 'modified', 'overridden']);

function getRev(item) {
  return Number(item?.decisionRevision) || 0;
}

function nextBumpRev(...items) {
  let maxRev = 0;
  for (const it of items) {
    if (it && typeof it === 'object') {
      const r = Number(it.decisionRevision) || 0;
      if (r > maxRev) maxRev = r;
    }
  }
  return maxRev + 1;
}

function appendDeletedIds(settings, ids = []) {
  if (!settings || !Array.isArray(ids) || ids.length === 0) return false;
  if (!Array.isArray(settings._deletedIds)) settings._deletedIds = [];
  const existing = new Set(settings._deletedIds.map((x) => String(x)));
  let added = false;
  for (const id of ids) {
    const s = String(id || '').trim();
    if (s && !existing.has(s)) {
      settings._deletedIds.push(s);
      existing.add(s);
      added = true;
    }
  }
  if (settings._deletedIds.length > 5000) {
    settings._deletedIds = settings._deletedIds.slice(-5000);
  }
  return added;
}

function matchEmpItem(item, empIdStr, empCodeStr) {
  if (!item || typeof item !== 'object') return false;
  if (empIdStr && String(item.employeeId || '') === empIdStr) return true;
  if (empCodeStr && String(item.employeeCode || item.code || '') === empCodeStr) return true;
  return false;
}

function resolveBranchWorkHoursServer(empObj, branchId, settings) {
  if (empObj && branchId && Array.isArray(empObj.branchesDetails)) {
    const bd = empObj.branchesDetails.find((b) => b && (String(b.branchId) === String(branchId) || String(b.id) === String(branchId)));
    const bdHours = parseFloat(bd?.workHoursPerDay || bd?.workHours);
    if (Number.isFinite(bdHours) && bdHours > 0) return bdHours;
  }
  const branchObj = (settings?.branches || []).find((b) => b && String(b.id) === String(branchId));
  const bHours = parseFloat(branchObj?.workHoursPerDay || branchObj?.defaultWorkHours);
  if (Number.isFinite(bHours) && bHours > 0) return bHours;
  return parseFloat(empObj?.workHoursPerDay || empObj?.workHours || settings?.orgSettings?.workHoursPerDay || 8) || 8;
}

function buildIdVariations(targetId) {
  const s = String(targetId || '').trim();
  if (!s) return new Set();
  const out = new Set([s]);
  let cur = s;
  for (let i = 0; i < 4; i++) {
    const raw = cur.replace(/^(req_|leave_|swap_|resig_|res_|loan_|medreq_|perm_|photo_punch_|punch_|bio_reg_|bio_reset_|eval_resp_|complaint_|roster_req_|lhist_|obj_inc_|obj_adj_|obj_|adj_|bio_)/, '');
    if (!raw || raw === cur) break;
    out.add(raw);
    cur = raw;
  }
  const core = cur;
  ['req_', 'leave_', 'swap_', 'res_', 'loan_', 'perm_', 'medreq_', 'resig_'].forEach(p => out.add(`${p}${core}`));
  return out;
}

function calcShiftDiffHours(timeIn, timeOut, breakHours = 0) {
  const [inH, inM] = String(timeIn || '09:00').split(':').map(Number);
  const [outH, outM] = String(timeOut || '17:00').split(':').map(Number);
  let diff = ((outH || 0) * 60 + (outM || 0)) - ((inH || 0) * 60 + (inM || 0));
  if (diff < 0) diff += 24 * 60;
  const gross = Math.round((diff / 60) * 100) / 100;
  const net = Math.max(0, Math.round((gross - (parseFloat(breakHours) || 0)) * 100) / 100);
  return { grossHours: gross, netHours: net };
}

function applyServerShiftSwapToRosters(swapReq, rosters = [], employees = []) {
  if (!swapReq || !Array.isArray(rosters)) return rosters;
  const emp1Id = String(swapReq.employeeId || '');
  const emp2Id = String(swapReq.targetEmployeeId || swapReq.targetEmpId || '');
  const date1 = swapReq.requesterDate || swapReq.date;
  const date2 = swapReq.targetDate || swapReq.requesterDate || swapReq.date;
  if (!emp1Id || !emp2Id || !date1) return rosters;

  const m1 = String(date1).slice(0, 7);
  const m2 = String(date2).slice(0, 7);
  const nextRosters = rosters.map((r) => (r ? { ...r, schedule: { ...(r.schedule || {}) } } : r));

  const r1Idx = nextRosters.findIndex((r) => r && String(r.employeeId) === emp1Id && (!r.month || r.month === m1));
  const r2Idx = nextRosters.findIndex((r) => r && String(r.employeeId) === emp2Id && (!r.month || r.month === m2));
  if (r1Idx < 0 || r2Idx < 0) return rosters;

  const sched1 = nextRosters[r1Idx].schedule?.[date1] || null;
  const sched2 = nextRosters[r2Idx].schedule?.[date2] || null;
  if (sched2) nextRosters[r1Idx].schedule[date1] = { ...sched2, swappedFrom: emp2Id, updatedAt: new Date().toISOString() };
  if (sched1) nextRosters[r2Idx].schedule[date2] = { ...sched1, swappedFrom: emp1Id, updatedAt: new Date().toISOString() };
  nextRosters[r1Idx].updatedAt = new Date().toISOString();
  nextRosters[r2Idx].updatedAt = new Date().toISOString();
  return nextRosters;
}

/**
 * إرسال إشعار واتساب تلقائي للموظف فور اتخاذ القرار (قبول / رفض) من أي قناة
 */
async function sendEmployeeDecisionWhatsAppNotification({ settings, request, decision, reason, actorName }) {
  try {
    if (settings?.orgSettings?.whatsappAutoNotifyOnDecision === false) return false;
    const employees = Array.isArray(settings?.employees) ? settings.employees : [];
    const emp = employees.find((e) => e && (String(e.id) === String(request.employeeId) || (request.employeeCode && String(e.code) === String(request.employeeCode))));
    if (!emp) return false;

    let phone = '';
    if (Array.isArray(emp.phones) && emp.phones.length > 0) {
      const waEntry = emp.phones.find((p) => p && typeof p === 'object' && p.type === 'whatsapp' && p.number) || emp.phones[0];
      phone = typeof waEntry === 'object' ? waEntry.number : String(waEntry || '');
    }
    phone = sanitizePhoneEgypt(phone || emp.whatsappPhone || emp.phone || '');
    if (!phone || phone.length < 9) return false;

    const isApproved = decision === 'approve';
    const normKey = normalizeServerRequestTypeKey(request);
    const typeLabel = request.typeLabel || SERVER_TYPE_LABELS[normKey] || 'طلب إداري';
    const orgName = (settings?.orgSettings?.orgName || settings?.orgSettings?.pharmacyName || settings?.orgSettings?.name || 'إدارة الصيدلية').trim();
    const branchName = request.branchName || emp.branchName || (settings?.branches || []).find((b) => b && String(b.id) === String(request.branchId || emp.branchId))?.name || 'الفرع الرئيسي';

    const detailsParts = [];
    if (request.amount || request.totalAmount) {
      const amt = request.amount || request.totalAmount;
      const hasAdminModifiedAmt = request.originalAmount !== undefined && request.originalAmount !== null && Math.abs(Number(request.originalAmount) - Number(amt)) > 0.01;
      detailsParts.push(
        hasAdminModifiedAmt
          ? `المبلغ المعتمد: ${amt} ج.م (المقترح أصلاً: ${request.originalAmount} ج.م)`
          : `المبلغ: ${amt} ج.م`
      );
    }
    if (request.daysCount || request.days) detailsParts.push(`المدة: ${request.daysCount || request.days} يوم`);
    if (request.hoursCount || request.hours || request.overtimeHours) detailsParts.push(`الساعات: ${request.hoursCount || request.hours || request.overtimeHours} س`);
    if (request.startDate || request.date) detailsParts.push(`التاريخ: ${request.startDate || request.date}`);
    const detailsSummary = detailsParts.join(' | ');

    const headerTitle = isApproved ? '✅ *إشعار اعتماد وموافقة على طلبكم الإداري*' : '❌ *إشعار بشأن نتيجة طلبكم الإداري*';
    const decisionText = isApproved
      ? `نحيطكم علماً بأنه قد تمت *الموافقة والاعتماد* رسمياً على طلبكم (${typeLabel}) بنجاح.`
      : `نحيطكم علماً بأنه بعد المراجعة والدراسة قد تقرر *عدم الموافقة / رفض* طلبكم (${typeLabel}).`;

    const msg = `السلام عليكم ورحمة الله وبركاته،
الزميل العزيز: *${emp.displayName || emp.name || 'الزميل'}* 🌸
(كود: ${emp.code || 'EMP'})

${headerTitle}
━━━━━━━━━━━━━━━━━━━━━
${decisionText}

📋 *تفاصيل الطلب:*
• نوع الطلب: *${typeLabel}*
• الفرع: ${branchName}
${detailsSummary ? `• ملخص الطلب: ${detailsSummary}\n` : ''}${reason ? `💬 *ملاحظات وقرار الإدارة:* ${reason}\n` : ''}━━━━━━━━━━━━━━━━━━━━━
${isApproved ? '⭐ تم تطبيق الأثر الإداري والمالي للطلب بنجاح في المنظومة.' : '📌 شاكرين تفهمكم وحسن تعاونكم، ويمكنكم مراجعة الإدارة لأي استفسار.'}

مع خالص التقدير،
إدارة: *${orgName}* ✨`;

    await sendWhatsAppMessageDirect(phone, msg, { sessionId: 'hr_main' });
    return true;
  } catch (err) {
    console.warn('[DecisionExecutor] Employee WA notification warning:', err.message);
    return false;
  }
}

/**
 * محرك تطبيق الآثار الجانبية الذري لقرارات الطلبات على حالة الخادم (Server-Side Side-Effect Engine)
 * يُستدعى من /api/requests/decide ومن /api/sync/push (DECIDE_REQUEST) ومن رد الواتساب (executeServerRequestDecision)
 * ويضمن تغليف جميع السجلات المعدلة بـ decisionRevision و decisionUpdatedAt لمنع أي طمس (Stale Clobber).
 */
export async function applyServerRequestDecisionSideEffects({
  db = null,
  settings,
  decidedRequest,
  decision = 'approve',
  overrides = {},
  actorName = 'الإدارة العليا',
  actorRole = 'admin',
  decidedVia = 'api',
  nowIso = new Date().toISOString(),
  touchedSlices = new Set()
}) {
  if (!settings || typeof settings !== 'object' || !decidedRequest) {
    return { touchedSlices: Array.from(touchedSlices), decidedRequest };
  }

  const reqStatusLower = String(decidedRequest.status || '').toLowerCase().trim();
  const isUpdateAttributes = decision === 'update_attributes';
  const isReactivate = !isUpdateAttributes && (decision === 'reactivate' || reqStatusLower === 'reactivated');
  const isCancel = !isUpdateAttributes && (decision === 'cancel' || reqStatusLower === 'cancelled');
  const isReject = !isUpdateAttributes && (decision === 'reject' || decision === 'rejected' || reqStatusLower === 'rejected');
  const isPendingAdminOnly = reqStatusLower === 'pending_admin' && decidedRequest.adminApproved !== true;
  const isFinalApprove = !isUpdateAttributes && !isPendingAdminOnly && !isReject && !isCancel && !isReactivate && (
    decidedRequest.adminApproved === true ||
    decision === 'approve' ||
    decision === 'approved' ||
    reqStatusLower === 'approved' ||
    reqStatusLower === 'modified' ||
    reqStatusLower === 'overridden'
  );

  // عدم تنفيذ أي آثار نهائية أثناء موافقة المرحلة الأولى (مدير الفرع فقط بانتظار الإدارة العليا)
  if (!isUpdateAttributes && !isFinalApprove && !isReject && !isCancel && !isReactivate) {
    return { touchedSlices: Array.from(touchedSlices), decidedRequest, deltaResult: {} };
  }

  const deltaResult = {
    changedRequests: [],
    changedAdjustments: [],
    removedAdjustmentIds: [],
    changedEmployees: [],
    changedShifts: [],
    changedLateIncidents: [],
    changedLeaveRequests: [],
    changedLeaveHistory: [],
    changedPermissionRequests: [],
    changedLoans: []
  };
  const pushDelta = (arr, item) => {
    if (!item || !Array.isArray(arr)) return;
    if (item.id !== undefined) {
      const idStr = String(item.id);
      const idx = arr.findIndex((x) => x && String(x.id) === idStr);
      if (idx >= 0) {
        arr[idx] = item;
        return;
      }
    }
    arr.push(item);
  };

  const idVariations = buildIdVariations(decidedRequest.id);
  const normType = normalizeServerRequestTypeKey(decidedRequest);
  const empIdStr = String(decidedRequest.employeeId || '');
  const empCodeStr = String(decidedRequest.employeeCode || '');

  if (!Array.isArray(settings.requests)) settings.requests = [];
  if (!Array.isArray(settings.shifts)) settings.shifts = [];
  if (!Array.isArray(settings.adjustments)) settings.adjustments = [];
  if (!Array.isArray(settings.lateIncidents)) settings.lateIncidents = [];
  if (!Array.isArray(settings.rosters)) settings.rosters = [];
  if (!Array.isArray(settings.leaveRequests)) settings.leaveRequests = [];
  if (!Array.isArray(settings.leaveHistory)) settings.leaveHistory = [];
  if (!Array.isArray(settings.loans)) settings.loans = [];
  if (!Array.isArray(settings.permissionRequests)) settings.permissionRequests = [];
  if (!Array.isArray(settings.shiftSwaps)) settings.shiftSwaps = [];
  if (!Array.isArray(settings.resignationRequests)) settings.resignationRequests = [];
  if (!Array.isArray(settings.employees)) settings.employees = [];
  if (!Array.isArray(settings.finances)) settings.finances = [];
  if (!Array.isArray(settings.transactions)) settings.transactions = [];
  if (!settings.activeShifts || typeof settings.activeShifts !== 'object') settings.activeShifts = {};

  const employees = settings.employees;
  const empObj = employees.find((e) => matchEmpItem(e, empIdStr, empCodeStr) || (empIdStr && String(e?.id || '') === empIdStr));
  const resolvedEmpId = empObj?.id ?? decidedRequest.employeeId;
  const resolvedEmpCode = empObj?.code || empCodeStr || '';
  const resolvedEmpName = decidedRequest.employeeName || empObj?.name || 'موظف';
  const finalBreakHours = (overrides?.breakHours !== undefined && overrides?.breakHours !== null && !isNaN(Number(overrides.breakHours)))
    ? Math.max(0, parseFloat(overrides.breakHours) || 0)
    : Math.max(0, parseFloat(decidedRequest.adjustedBreakHours ?? decidedRequest.currentBreakHours ?? decidedRequest.breakHours ?? 0) || 0);

  const patchReqMirror = () => {
    settings.requests = settings.requests.map((r) => (r && idVariations.has(String(r.id)) ? { ...r, ...decidedRequest, id: r.id } : r));
    touchedSlices.add('requests');
  };

  if (isUpdateAttributes) {
    const isDirectAdj =
      normType === 'bonus' ||
      normType === 'adjustment' ||
      decidedRequest.type === 'bonus' ||
      decidedRequest.type === 'deduction' ||
      decidedRequest.type === 'adjustment' ||
      (
        (decidedRequest.type === 'penalty' || decidedRequest.type === 'disciplinary_penalty' || decidedRequest.type === 'violation') &&
        decidedRequest.subType !== 'lateness' &&
        !String(decidedRequest.id || '').startsWith('req_late_') &&
        !String(decidedRequest.id || '').startsWith('late_inc_')
      );
    const isLeaveAttr = ['leave', 'annual_leave', 'sick_leave', 'emergency_leave', 'unpaid_leave', 'long_leave', 'weekly_rest', 'leave_comp_off', 'marriage', 'maternity', 'paternity', 'bereavement'].includes(normType);
    const isPermAttr = normType === 'permission' || normType === 'early_exit';

    if (isDirectAdj) {
      const adjOut = resolveAdjustmentUpdateServer({
        settings,
        reqItem: decidedRequest,
        updates: overrides,
        empObj,
        actorName,
        actorRole,
        nowIso
      });
      decidedRequest = adjOut.updatedRequest;
      adjOut.touchedSlices.forEach((s) => touchedSlices.add(s));
      deltaResult.changedRequests.push(adjOut.updatedRequest);
      if (adjOut.upsertedAdjustment) deltaResult.changedAdjustments.push(adjOut.upsertedAdjustment);
      if (adjOut.removedAdjustmentIds?.length) deltaResult.removedAdjustmentIds.push(...adjOut.removedAdjustmentIds);
    } else if (isLeaveAttr) {
      const lvOut = resolveLeaveUpdateServer({
        settings,
        reqItem: decidedRequest,
        updates: overrides,
        empObj,
        actorName,
        actorRole,
        nowIso
      });
      decidedRequest = lvOut.updatedRequest;
      lvOut.touchedSlices.forEach((s) => touchedSlices.add(s));
      deltaResult.changedRequests.push(lvOut.updatedRequest);
      if (lvOut.updatedEmployee && lvOut.touchedSlices.includes('employees')) {
        deltaResult.changedEmployees.push(lvOut.updatedEmployee);
      }
      const lrHit = settings.leaveRequests.find((lr) => lr && idVariations.has(String(lr.id)));
      const lhHit = settings.leaveHistory.find((lh) => lh && (idVariations.has(String(lh.id)) || idVariations.has(String(lh.originalRequestId))));
      if (lrHit) deltaResult.changedLeaveRequests.push(lrHit);
      if (lhHit) deltaResult.changedLeaveHistory.push(lhHit);
    } else if (isPermAttr) {
      const permOut = resolvePermissionUpdateServer({
        settings,
        reqItem: decidedRequest,
        updates: overrides,
        clientDeltas: overrides?.clientDeltas || {},
        empObj,
        actorName,
        actorRole,
        nowIso
      });
      decidedRequest = permOut.updatedRequest;
      permOut.touchedSlices.forEach((s) => touchedSlices.add(s));
      deltaResult.changedRequests.push(permOut.updatedRequest);
      if (permOut.updatedShifts?.length) deltaResult.changedShifts.push(...permOut.updatedShifts);
      if (permOut.updatedLateIncidents?.length) deltaResult.changedLateIncidents.push(...permOut.updatedLateIncidents);
      const prHit = settings.permissionRequests.find((p) => p && idVariations.has(String(p.id)));
      if (prHit) pushDelta(deltaResult.changedPermissionRequests, prHit);
    } else if (overrides && typeof overrides === 'object') {
      const nextRev = nextBumpRev(decidedRequest);
      decidedRequest = {
        ...decidedRequest,
        ...overrides,
        id: decidedRequest.id,
        decisionRevision: nextRev,
        decisionUpdatedAt: nowIso,
        updatedAt: nowIso
      };
      patchReqMirror();
      pushDelta(deltaResult.changedRequests, decidedRequest);
    }
    return { touchedSlices: Array.from(touchedSlices), decidedRequest, deltaResult };
  }

  if (isFinalApprove) {
    // 1. السلف والأدوية الآجل
    if (normType === 'loan' || normType === 'meds') {
      const totalAmount = parseFloat(overrides?.amount ?? decidedRequest.amount ?? decidedRequest.totalAmount) || 0;
      const monthsCount = parseInt(overrides?.installmentsCount ?? overrides?.monthsCount ?? decidedRequest.monthsCount ?? decidedRequest.installmentsCount ?? 1, 10) || 1;
      const monthlyInstallment = parseFloat(overrides?.monthlyDeduction ?? overrides?.installmentAmount ?? decidedRequest.monthlyDeduction ?? decidedRequest.installmentAmount) || (monthsCount > 1 ? Math.ceil(totalAmount / monthsCount) : totalAmount);
      const isInst = (overrides?.loanType ?? decidedRequest.loanType) === 'installment' || monthsCount > 1;
      const requestedDueMonth = overrides?.dueMonth || overrides?.firstInstallmentMonth || overrides?.startMonth || decidedRequest.dueMonth || decidedRequest.firstInstallmentMonth || decidedRequest.startMonth || null;
      const lIdx = settings.loans.findIndex((l) => l && (idVariations.has(String(l.id)) || idVariations.has(String(l.requestId))));
      const prevL = lIdx >= 0 ? settings.loans[lIdx] : null;
      const baseLoanObj = {
        ...(prevL || {}),
        id: prevL?.id || decidedRequest.id,
        requestId: decidedRequest.id,
        appliedRequestId: decidedRequest.id,
        employeeId: resolvedEmpId,
        employeeCode: resolvedEmpCode,
        employeeName: resolvedEmpName,
        type: normType === 'meds' ? 'meds' : 'loan',
        loanType: isInst ? 'installment' : 'monthly',
        amount: totalAmount,
        totalAmount,
        paidAmount: parseFloat(decidedRequest.paidAmount ?? prevL?.paidAmount) || 0,
        monthlyDeduction: monthlyInstallment,
        installmentAmount: monthlyInstallment,
        installmentsCount: monthsCount,
        monthsCount,
        ...(requestedDueMonth ? { dueMonth: requestedDueMonth, startMonth: requestedDueMonth, firstInstallmentMonth: isInst ? requestedDueMonth : null } : {}),
        notes: decidedRequest.reason || decidedRequest.details || decidedRequest.adminNotes || (normType === 'meds' ? 'مشتريات أدوية آجل معتمدة' : 'سلفة مالية معتمدة'),
        date: String(decidedRequest.date || decidedRequest.createdAt || nowIso).slice(0, 10),
        status: 'approved',
        adminApproved: true,
        approvedBy: decidedRequest.approvedBy || actorName,
        decidedVia,
        approvedAt: decidedRequest.approvedAt || prevL?.approvedAt || nowIso,
        decisionRevision: nextBumpRev(prevL, decidedRequest),
        decisionUpdatedAt: nowIso,
        updatedAt: nowIso
      };
      const normSched = normalizeLoanSchedule(baseLoanObj, settings.orgSettings || {});
      const approvedLoan = {
        ...baseLoanObj,
        dueMonth: normSched.dueMonth,
        startMonth: normSched.startMonth,
        firstInstallmentMonth: isInst ? normSched.dueMonth : null,
        scheduleSource: 'explicit',
        installmentSchedule: normSched.schedule
      };
      decidedRequest.dueMonth = approvedLoan.dueMonth;
      decidedRequest.startMonth = approvedLoan.startMonth;
      decidedRequest.firstInstallmentMonth = approvedLoan.firstInstallmentMonth;
      decidedRequest.installmentSchedule = approvedLoan.installmentSchedule;
      if (lIdx >= 0) settings.loans[lIdx] = approvedLoan;
      else settings.loans.unshift(approvedLoan);
      pushDelta(deltaResult.changedLoans, approvedLoan);
      touchedSlices.add('loans');
    }

    // 2. الإجازات
    if (['leave', 'annual_leave', 'sick_leave', 'emergency_leave', 'unpaid_leave', 'long_leave', 'weekly_rest', 'leave_comp_off', 'marriage', 'maternity', 'paternity', 'bereavement'].includes(normType)) {
      const leaveTypeResolved = decidedRequest.leaveType || normType.replace('_leave', '');
      const daysCountResolved = parseInt(decidedRequest.daysCount || decidedRequest.days || 1, 10) || 1;
      const lrIdx = settings.leaveRequests.findIndex((lr) => lr && idVariations.has(String(lr.id)));
      const lhIdx = settings.leaveHistory.findIndex((lh) => lh && (idVariations.has(String(lh.id)) || idVariations.has(String(lh.originalRequestId))));
      const prevLr = lrIdx >= 0 ? settings.leaveRequests[lrIdx] : null;
      const prevLh = lhIdx >= 0 ? settings.leaveHistory[lhIdx] : null;
      const approvedLeaveObj = {
        ...(prevLr || prevLh || {}),
        id: prevLr?.id || decidedRequest.id,
        originalRequestId: decidedRequest.id,
        appliedRequestId: decidedRequest.id,
        employeeId: resolvedEmpId,
        employeeCode: resolvedEmpCode,
        employeeName: resolvedEmpName,
        branchId: decidedRequest.branchId || empObj?.branchId || prevLr?.branchId || null,
        branchName: decidedRequest.branchName || empObj?.branchName || prevLr?.branchName || '',
        leaveType: leaveTypeResolved,
        startDate: String(decidedRequest.startDate || decidedRequest.date || nowIso).slice(0, 10),
        endDate: String(decidedRequest.endDate || decidedRequest.startDate || decidedRequest.date || nowIso).slice(0, 10),
        daysCount: daysCountResolved,
        status: 'approved',
        adminApproved: true,
        branchApproved: true,
        approvedBy: decidedRequest.approvedBy || actorName,
        decidedVia,
        reason: decidedRequest.reason || decidedRequest.details || '',
        approvedAt: decidedRequest.approvedAt || prevLr?.approvedAt || nowIso,
        decisionRevision: nextBumpRev(prevLr, prevLh, decidedRequest),
        decisionUpdatedAt: nowIso,
        updatedAt: nowIso
      };
      if (lrIdx >= 0) settings.leaveRequests[lrIdx] = approvedLeaveObj;
      else settings.leaveRequests.unshift(approvedLeaveObj);
      pushDelta(deltaResult.changedLeaveRequests, approvedLeaveObj);

      const historyObj = { ...approvedLeaveObj, id: prevLh?.id || `lhist_${decidedRequest.id}` };
      if (lhIdx >= 0) settings.leaveHistory[lhIdx] = historyObj;
      else settings.leaveHistory.unshift(historyObj);
      pushDelta(deltaResult.changedLeaveHistory, historyObj);

      touchedSlices.add('leaveRequests');
      touchedSlices.add('leaveHistory');

      if (leaveTypeResolved === 'comp_off' && empObj && !decidedRequest._compOffDeducted) {
        decidedRequest._compOffDeducted = true;
        decidedRequest._compOffDeductedDays = daysCountResolved;
        patchReqMirror();
        const nextEmpComp = { ...empObj, compOffBalance: Math.max(0, (parseFloat(empObj.compOffBalance) || 0) - daysCountResolved), updatedAt: nowIso };
        settings.employees = employees.map((e) => (e && String(e.id) === String(empObj.id) ? nextEmpComp : e));
        pushDelta(deltaResult.changedEmployees, nextEmpComp);
        touchedSlices.add('employees');
      }
    }

    // 2.5 رصيد بدل الراحة الإضافي
    if (normType === 'comp_off_grant' && empObj && !decidedRequest._compOffCredited) {
      const creditDays = parseFloat(decidedRequest.daysCount || decidedRequest.compOffDays || 1) || 1;
      decidedRequest._compOffCredited = true;
      patchReqMirror();
      const nextEmpCredit = { ...empObj, compOffBalance: (parseFloat(empObj.compOffBalance) || 0) + creditDays, updatedAt: nowIso };
      settings.employees = employees.map((e) => (e && String(e.id) === String(empObj.id) ? nextEmpCredit : e));
      pushDelta(deltaResult.changedEmployees, nextEmpCredit);
      touchedSlices.add('employees');
    }

    // 3. الأذونات
    if (normType === 'permission' || normType === 'early_exit') {
      const pIdx = settings.permissionRequests.findIndex((p) => p && idVariations.has(String(p.id)));
      const permItem = {
        ...(pIdx >= 0 ? settings.permissionRequests[pIdx] : {}),
        ...decidedRequest,
        decisionRevision: nextBumpRev(pIdx >= 0 ? settings.permissionRequests[pIdx] : null, decidedRequest),
        decisionUpdatedAt: nowIso
      };
      if (pIdx >= 0) settings.permissionRequests[pIdx] = permItem;
      else settings.permissionRequests.unshift(permItem);
      pushDelta(deltaResult.changedPermissionRequests, permItem);
      touchedSlices.add('permissionRequests');

      const permDate = String(decidedRequest.date || decidedRequest.startDate || '').slice(0, 10);
      if (permDate) {
        let shiftChanged = false;
        settings.shifts = settings.shifts.map((s) => {
          if (s && matchEmpItem(s, empIdStr, empCodeStr) && s.date === permDate) {
            shiftChanged = true;
            const nextShift = {
              ...s,
              hasApprovedPermission: true,
              permissionApproved: true,
              appliedRequestId: decidedRequest.id,
              latePenaltyWaived: true,
              penaltyAmount: 0,
              deductionMinutes: 0,
              decisionRevision: nextBumpRev(s, decidedRequest),
              decisionUpdatedAt: nowIso,
              updatedAt: nowIso
            };
            pushDelta(deltaResult.changedShifts, nextShift);
            return nextShift;
          }
          return s;
        });
        if (shiftChanged) touchedSlices.add('shifts');

        let incChanged = false;
        settings.lateIncidents = settings.lateIncidents.map((inc) => {
          if (inc && matchEmpItem(inc, empIdStr, empCodeStr) && inc.date === permDate) {
            incChanged = true;
            const nextInc = {
              ...inc,
              status: 'cancelled',
              isCancelled: true,
              waived: true,
              latePenaltyWaived: true,
              waiverSource: 'permission_approved',
              originalPenaltyAmount: inc.originalPenaltyAmount ?? inc.penaltyAmount ?? 0,
              originalDeductionMinutes: inc.originalDeductionMinutes ?? inc.deductionMinutes ?? inc.lateMinutes ?? 0,
              penaltyAmount: 0,
              deductionMinutes: 0,
              decisionRevision: nextBumpRev(inc, decidedRequest),
              decisionUpdatedAt: nowIso,
              updatedAt: nowIso
            };
            pushDelta(deltaResult.changedLateIncidents, nextInc);
            return nextInc;
          }
          return inc;
        });
        if (incChanged) touchedSlices.add('lateIncidents');

        let reqChanged = false;
        settings.requests = settings.requests.map((r) => {
          if (r && matchEmpItem(r, empIdStr, empCodeStr) && r.date === permDate && (r.subType === 'lateness' || r.type === 'late_penalty' || String(r.id).startsWith('req_late_inc_'))) {
            reqChanged = true;
            const nextExemptReq = {
              ...r,
              status: 'approved_permission_exempt',
              isCancelled: true,
              waived: true,
              amount: 0,
              deductionMinutes: 0,
              actionType: 'grace',
              decisionRevision: nextBumpRev(r, decidedRequest),
              decisionUpdatedAt: nowIso,
              cancellationReason: `تم إلغاء الجزاء تلقائياً لوجود إذن معتمد بتاريخ ${permDate}`
            };
            pushDelta(deltaResult.changedRequests, nextExemptReq);
            return nextExemptReq;
          }
          return r;
        });
        if (reqChanged) touchedSlices.add('requests');
      }
    }

    // 4. الساعات الإضافية
    if (normType === 'overtime') {
      const reqDate = String(decidedRequest.date || decidedRequest.targetDate || '').slice(0, 10);
      const hasExactShiftId = Boolean(decidedRequest.shiftId && settings.shifts.some((s) => s && (s.id === decidedRequest.shiftId || s.id === decidedRequest.id)));
      let shiftChanged = false;
      settings.shifts = settings.shifts.map((s) => {
        if (!s || s.status === 'cancelled' || s.isCancelled) return s;
        const matchEmp = matchEmpItem(s, empIdStr, empCodeStr);
        const isMatch = hasExactShiftId
          ? (s.id === decidedRequest.shiftId || s.id === decidedRequest.id)
          : ((s.id && (s.id === decidedRequest.shiftId || s.id === decidedRequest.id)) || (matchEmp && reqDate && s.date === reqDate));
        if (isMatch) {
          shiftChanged = true;
          const otHrs = Math.round((parseFloat(decidedRequest.hours ?? decidedRequest.overtimeHours ?? decidedRequest.extraHours ?? s.overtimeHours ?? 0) || 0) * 100) / 100;
          const nextOtShift = {
            ...s,
            overtimeStatus: 'approved',
            isOvertimeApproved: true,
            rejectedOvertime: false,
            overtimeHours: otHrs,
            adminApproved: true,
            branchApproved: true,
            appliedRequestId: decidedRequest.id,
            approvedBy: decidedRequest.approvedBy || actorName || s.approvedBy,
            decisionRevision: nextBumpRev(s, decidedRequest),
            decisionUpdatedAt: nowIso,
            notes: `${(s.notes || s.note || '').replace(/⏳?\s*إضافي قيد الاعتماد.*?(\)|$)/g, '').replace(/\|\s*✅ إضافي معتمد.*$/g, '').trim()} | ✅ إضافي معتمد (+${otHrs} س)`.trim(),
            updatedAt: nowIso
          };
          pushDelta(deltaResult.changedShifts, nextOtShift);
          return nextOtShift;
        }
        return s;
      });
      if (shiftChanged) touchedSlices.add('shifts');
    }

    // 5. نسيان بصمة البريك
    if (normType === 'forgotten_break') {
      const hasExactShiftId = Boolean(decidedRequest.shiftId && settings.shifts.some((s) => s && s.id === decidedRequest.shiftId));
      let shiftChanged = false;
      settings.shifts = settings.shifts.map((s) => {
        if (!s || s.status === 'cancelled' || s.isCancelled) return s;
        const isMatch = hasExactShiftId
          ? s.id === decidedRequest.shiftId
          : (s.id === decidedRequest.shiftId || (matchEmpItem(s, empIdStr, empCodeStr) && s.date === decidedRequest.date));
        if (isMatch) {
          shiftChanged = true;
          const { grossHours, netHours } = calcShiftDiffHours(s.timeIn || decidedRequest.timeIn, s.timeOut || decidedRequest.timeOut, finalBreakHours);
          const schedHrs = parseFloat(s.scheduledHours) || resolveBranchWorkHoursServer(empObj, s.branchId || decidedRequest.branchId, settings);
          const regHrs = Math.min(netHours, schedHrs);
          const otHrs = Math.max(0, Math.round((netHours - schedHrs) * 100) / 100);
          const nextBrkShift = {
            ...s,
            breakHours: finalBreakHours,
            hours: netHours,
            netHours,
            grossHours,
            workHours: regHrs,
            actualWorkedHours: netHours,
            regularHours: regHrs,
            overtimeHours: otHrs,
            overtimeStatus: otHrs > 0 ? (s.overtimeStatus === 'rejected' ? 'rejected' : 'approved') : (s.overtimeStatus || 'none'),
            breakConfirmed: true,
            adminApproved: true,
            appliedRequestId: decidedRequest.id,
            decisionRevision: nextBumpRev(s, decidedRequest),
            decisionUpdatedAt: nowIso,
            updatedAt: nowIso
          };
          pushDelta(deltaResult.changedShifts, nextBrkShift);
          return nextBrkShift;
        }
        return s;
      });
      if (shiftChanged) touchedSlices.add('shifts');
    }

    // 5.5 عدم الالتزام بالجدول (schedule_deviation)
    if (normType === 'schedule_deviation' || decidedRequest.type === 'عدم الالتزام بالجدول') {
      const devDate = String(decidedRequest.date || '').slice(0, 10);
      const hasExactShiftId = Boolean(decidedRequest.shiftId && settings.shifts.some((s) => s && s.id === decidedRequest.shiftId));
      let shiftChanged = false;
      settings.shifts = settings.shifts.map((s) => {
        if (!s || s.status === 'cancelled' || s.isCancelled) return s;
        const isMatch = hasExactShiftId
          ? s.id === decidedRequest.shiftId
          : (s.id === decidedRequest.shiftId || (matchEmpItem(s, empIdStr, empCodeStr) && (!devDate || s.date === devDate)));
        if (isMatch) {
          shiftChanged = true;
          const nextDevShift = {
            ...s,
            deviationStatus: 'approved',
            adminApproved: true,
            branchApproved: true,
            appliedRequestId: decidedRequest.id,
            statusLabel: s.isLiveActive ? 'حضور حي (معتمد من الإدارة)' : (s.statusLabel || 'حضور معتمد من الإدارة'),
            approvedBy: decidedRequest.approvedBy || actorName || 'الإدارة العليا',
            decisionRevision: nextBumpRev(s, decidedRequest),
            decisionUpdatedAt: nowIso,
            updatedAt: nowIso
          };
          pushDelta(deltaResult.changedShifts, nextDevShift);
          return nextDevShift;
        }
        return s;
      });
      if (shiftChanged) touchedSlices.add('shifts');
    }

    // 6. البصمة اليدوية وتصحيح البصمة
    if (normType === 'manual_punch' || normType === 'punch_correction' || ['manual_punch', 'punch_correction', 'missed_punch'].includes(String(decidedRequest.type || '').toLowerCase())) {
      const daysToProcess = (Array.isArray(decidedRequest.batchDays) && decidedRequest.batchDays.length > 0)
        ? decidedRequest.batchDays
        : [{
          date: decidedRequest.date || decidedRequest.punchDate || nowIso.slice(0, 10),
          timeIn: decidedRequest.timeIn,
          timeOut: decidedRequest.timeOut,
          breakHours: decidedRequest.breakHours,
          shiftId: decidedRequest.shiftId,
          punchType: decidedRequest.punchType
        }];

      const punchDatesSet = new Set();
      const droppedDupIds = [];
      for (const dayItem of daysToProcess) {
        const punchDate = String(dayItem.date || decidedRequest.date || decidedRequest.punchDate || nowIso.slice(0, 10)).slice(0, 10);
        punchDatesSet.add(punchDate);
        const timeIn = dayItem.timeIn || decidedRequest.timeIn || '09:00';
        const isCheckInOnly = dayItem.punchType === 'in' || decidedRequest.targetAction === 'shift_start' || (!dayItem.timeOut && !decidedRequest.timeOut);
        const timeOut = isCheckInOnly ? '' : (dayItem.timeOut || decidedRequest.timeOut || '17:00');
        const bH = parseFloat(dayItem.breakHours ?? decidedRequest.breakHours ?? empObj?.breakHours ?? 0) || 0;
        const { grossHours, netHours } = isCheckInOnly ? { grossHours: 0, netHours: 0 } : calcShiftDiffHours(timeIn, timeOut, bH);
        const targetBranchId = dayItem.branchId || decidedRequest.branchId || empObj?.branchId || '';
        const schedHrs = parseFloat(dayItem.scheduledHours || decidedRequest.scheduledHours) || resolveBranchWorkHoursServer(empObj, targetBranchId, settings);
        const regHrs = isCheckInOnly ? 0 : Math.min(netHours, schedHrs);
        const otHrs = isCheckInOnly ? 0 : Math.max(0, Math.round((netHours - schedHrs) * 100) / 100);

        const existingIdx = settings.shifts.findIndex((s) => s && (
          (dayItem.shiftId && s.id === dayItem.shiftId) ||
          (matchEmpItem(s, empIdStr, empCodeStr) && s.date === punchDate && s.status !== 'cancelled' && !s.isCancelled)
        ));

        let targetShiftId;
        if (existingIdx >= 0) {
          const exS = settings.shifts[existingIdx];
          targetShiftId = exS.id;
          settings.shifts[existingIdx] = {
            ...exS,
            employeeId: exS.employeeId || resolvedEmpId,
            employeeCode: exS.employeeCode || resolvedEmpCode,
            employeeName: exS.employeeName || resolvedEmpName,
            branchId: targetBranchId || exS.branchId || '',
            date: punchDate,
            timeIn,
            endTime: isCheckInOnly ? (exS.endTime || '') : timeOut,
            startTime: timeIn,
            timeOut: isCheckInOnly ? (exS.timeOut || '') : timeOut,
            breakHours: bH,
            hours: isCheckInOnly ? exS.hours : netHours,
            netHours: isCheckInOnly ? exS.netHours : netHours,
            grossHours: isCheckInOnly ? exS.grossHours : grossHours,
            workHours: isCheckInOnly ? exS.workHours : regHrs,
            actualWorkedHours: isCheckInOnly ? exS.actualWorkedHours : netHours,
            scheduledHours: schedHrs,
            regularHours: isCheckInOnly ? exS.regularHours : regHrs,
            overtimeHours: isCheckInOnly ? exS.overtimeHours : otHrs,
            overtimeStatus: otHrs > 0 ? 'approved' : (exS.overtimeStatus || 'none'),
            isOvertimeApproved: otHrs > 0 ? true : Boolean(exS.isOvertimeApproved),
            isManual: true,
            manualPunch: true,
            source: 'manual_admin',
            appliedRequestId: decidedRequest.id,
            adminApproved: true,
            approvedBy: decidedRequest.approvedBy || actorName || 'الإدارة العليا',
            manualApprovedAt: decidedRequest.approvedAt || nowIso,
            status: isCheckInOnly ? 'active' : 'completed',
            isLiveActive: isCheckInOnly,
            statusLabel: isCheckInOnly ? 'حضور يدوي مفتوح (معتمد)' : 'تسجيل يدوي إداري',
            lateMinutes: isCheckInOnly ? (exS.lateMinutes || 0) : 0,
            deductionMinutes: 0,
            penaltyAmount: 0,
            latePenaltyWaived: true,
            decisionRevision: nextBumpRev(exS, decidedRequest),
            decisionUpdatedAt: nowIso,
            updatedAt: nowIso
          };
          pushDelta(deltaResult.changedShifts, settings.shifts[existingIdx]);
        } else {
          targetShiftId = dayItem.shiftId || `shift_manual_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
          const newManualShift = {
            id: targetShiftId,
            employeeId: resolvedEmpId,
            employeeCode: resolvedEmpCode,
            employeeName: resolvedEmpName,
            branchId: targetBranchId,
            date: punchDate,
            timeIn,
            timeOut,
            startTime: timeIn,
            endTime: timeOut,
            breakHours: bH,
            hours: netHours,
            netHours,
            grossHours,
            workHours: regHrs,
            actualWorkedHours: netHours,
            scheduledHours: schedHrs,
            regularHours: regHrs,
            overtimeHours: otHrs,
            overtimeStatus: otHrs > 0 ? 'approved' : 'none',
            isOvertimeApproved: otHrs > 0,
            isManual: true,
            manualPunch: true,
            source: 'manual_admin',
            appliedRequestId: decidedRequest.id,
            adminApproved: true,
            approvedBy: decidedRequest.approvedBy || actorName || 'الإدارة العليا',
            manualApprovedAt: decidedRequest.approvedAt || nowIso,
            status: isCheckInOnly ? 'active' : 'completed',
            isLiveActive: isCheckInOnly,
            statusLabel: isCheckInOnly ? 'حضور يدوي مفتوح (معتمد)' : 'تسجيل يدوي إداري',
            lateMinutes: 0,
            deductionMinutes: 0,
            penaltyAmount: 0,
            latePenaltyWaived: true,
            decisionRevision: nextBumpRev(decidedRequest),
            decisionUpdatedAt: nowIso,
            createdAt: nowIso,
            updatedAt: nowIso
          };
          settings.shifts.unshift(newManualShift);
          pushDelta(deltaResult.changedShifts, newManualShift);
        }

        // تقييم عجز ساعات اليوم للراتب الثابت عند البصمة اليدوية المعتمدة إدارياً (تجاوز توليد طلب معلق -> approved)
        if (!isCheckInOnly && targetShiftId) {
          const mpShiftIdx = settings.shifts.findIndex((s) => s && String(s.id) === String(targetShiftId));
          if (mpShiftIdx >= 0) {
            const deficitEval = evaluateShiftFixedHoursDeficit({
              emp: empObj,
              shift: settings.shifts[mpShiftIdx],
              state: settings,
              isAdminDirect: true,
              nowIso
            });
            if (deficitEval.updatedShift) {
              settings.shifts[mpShiftIdx] = deficitEval.updatedShift;
              pushDelta(deltaResult.changedShifts, deficitEval.updatedShift);
            }
            if (Array.isArray(deficitEval.clearedSiblingShifts) && deficitEval.clearedSiblingShifts.length > 0) {
              const sibMap = new Map(deficitEval.clearedSiblingShifts.map((s) => [String(s.id), s]));
              settings.shifts = settings.shifts.map((s) => (s && sibMap.has(String(s.id)) ? sibMap.get(String(s.id)) : s));
              deficitEval.clearedSiblingShifts.forEach((s) => pushDelta(deltaResult.changedShifts, s));
            }
            if (deficitEval.cancelledRequest) {
              const cr = deficitEval.cancelledRequest;
              const crIdx = settings.requests.findIndex((r) => r && String(r.id) === String(cr.id));
              if (crIdx >= 0) settings.requests[crIdx] = cr;
              else settings.requests.unshift(cr);
              pushDelta(deltaResult.changedRequests, cr);
              touchedSlices.add('requests');
            }
          }
        }

        // إزالة أي وردية شبحية مكررة لنفس الموظف في نفس اليوم (دون المساس بورديات Split Shift المعتمدة)
        if (!isCheckInOnly && targetShiftId) {
          settings.shifts = settings.shifts.filter((s) => {
            if (!s || s.id === targetShiftId || s.status === 'cancelled' || s.isCancelled) return true;
            if (matchEmpItem(s, empIdStr, empCodeStr) && s.date === punchDate && !s.isSplitShift && !s.isManual && !s.manualPunch) {
              droppedDupIds.push(s.id);
              return false;
            }
            return true;
          });
        }

        if (!isCheckInOnly && timeOut) {
          delete settings.activeShifts[empIdStr];
          if (empCodeStr) delete settings.activeShifts[empCodeStr];
          if (resolvedEmpId) delete settings.activeShifts[String(resolvedEmpId)];
          touchedSlices.add('activeShifts');
        }
      }

      if (droppedDupIds.length > 0 && appendDeletedIds(settings, droppedDupIds)) {
        touchedSlices.add('_deletedIds');
      }

      settings.lateIncidents = settings.lateIncidents.map((inc) => {
        if (inc && matchEmpItem(inc, empIdStr, empCodeStr) && punchDatesSet.has(String(inc.date || '').slice(0, 10))) {
          const nextInc = {
            ...inc,
            status: 'cancelled',
            isCancelled: true,
            waived: true,
            latePenaltyWaived: true,
            waiverSource: 'manual_punch_approved',
            penaltyAmount: 0,
            deductionMinutes: 0,
            decisionRevision: nextBumpRev(inc, decidedRequest),
            decisionUpdatedAt: nowIso,
            updatedAt: nowIso
          };
          pushDelta(deltaResult.changedLateIncidents, nextInc);
          return nextInc;
        }
        return inc;
      });
      settings.requests = settings.requests.map((r) => {
        if (r && r.id !== decidedRequest.id && matchEmpItem(r, empIdStr, empCodeStr) && punchDatesSet.has(String(r.date || '').slice(0, 10)) && (r.subType === 'lateness' || r.type === 'late_penalty' || String(r.id).startsWith('req_late_inc_'))) {
          const nextCancelledLateReq = {
            ...r,
            status: 'cancelled',
            isCancelled: true,
            waived: true,
            amount: 0,
            deductionMinutes: 0,
            actionType: 'grace',
            decisionRevision: nextBumpRev(r, decidedRequest),
            decisionUpdatedAt: nowIso,
            cancellationReason: `تم إلغاء جزاء التأخير تلقائياً لاعتماد البصمة اليدوية (${decidedRequest.id})`
          };
          pushDelta(deltaResult.changedRequests, nextCancelledLateReq);
          return nextCancelledLateReq;
        }
        return r;
      });
      const removedPenAdjIds = [];
      settings.adjustments = settings.adjustments.filter((a) => {
        if (a && matchEmpItem(a, empIdStr, empCodeStr) && punchDatesSet.has(String(a.date || '').slice(0, 10)) && (String(a.id).startsWith('adj_pen_') || String(a.id).startsWith('adj_disc_') || a.subType === 'lateness')) {
          removedPenAdjIds.push(a.id);
          return false;
        }
        return true;
      });
      if (removedPenAdjIds.length > 0) {
        appendDeletedIds(settings, removedPenAdjIds);
        deltaResult.removedAdjustmentIds.push(...removedPenAdjIds.map(String));
        touchedSlices.add('adjustments');
        touchedSlices.add('_deletedIds');
      }
      touchedSlices.add('shifts');
      touchedSlices.add('lateIncidents');
      touchedSlices.add('requests');
    }

    // 7. تبديل الورديات
    if (normType === 'swap') {
      settings.rosters = applyServerShiftSwapToRosters(decidedRequest, settings.rosters, employees);
      touchedSlices.add('rosters');
      if (settings.shiftSwaps.some((s) => s && idVariations.has(String(s.id)))) {
        touchedSlices.add('shiftSwaps');
      }
    }

    // 7.5 تعديلات الجداول الشهرية (roster_edit / shift_adjustment) وتغطية الطوارئ
    if (['roster_edit', 'shift_adjustment'].includes(normType) || ['roster_update', 'roster_edit', 'roster_edit_request', 'shift_adjustment', 'schedule_edit', 'assign_roster'].includes(String(decidedRequest.type || ''))) {
      const sch = decidedRequest.newSchedule || decidedRequest.schedule || decidedRequest.requestedSchedule || decidedRequest.details?.schedule || decidedRequest.roster?.schedule;
      if (sch && typeof sch === 'object' && Object.keys(sch).length > 0) {
        const targetMonth = String(decidedRequest.month || decidedRequest.cycleMonth || (decidedRequest.fromDate ? String(decidedRequest.fromDate).slice(0, 7) : '') || nowIso.slice(0, 7)).slice(0, 7);
        const targetBranchId = decidedRequest.branchId || empObj?.branchId || null;
        const isMultiB = Boolean(empObj?.isMultiBranch || (Array.isArray(empObj?.branchesDetails) && empObj.branchesDetails.length > 1));
        const canonicalId = (isMultiB && targetBranchId)
          ? `roster_${resolvedEmpId}_${targetMonth}_b_${targetBranchId}`
          : (String(decidedRequest.id).startsWith('roster_') ? decidedRequest.id : `roster_${resolvedEmpId}_${targetMonth}`);
        const rIdx = settings.rosters.findIndex((ros) => {
          if (!ros) return false;
          if (idVariations.has(String(ros.id)) || String(ros.id) === canonicalId) return true;
          if (!matchEmpItem(ros, empIdStr, empCodeStr)) return false;
          const rosMonth = ros.month ? String(ros.month).slice(0, 7) : '';
          if (rosMonth && rosMonth !== targetMonth) return false;
          const isUni = Boolean(ros.isUnifiedMaster || String(ros.id || '').includes('unified'));
          if (isMultiB && targetBranchId) {
            return !isUni && ros.branchId && String(ros.branchId) === String(targetBranchId);
          }
          return !targetBranchId || !ros.branchId || String(ros.branchId) === String(targetBranchId);
        });
        if (rIdx >= 0) {
          const prevRos = settings.rosters[rIdx];
          settings.rosters[rIdx] = {
            ...prevRos,
            id: isMultiB && targetBranchId ? canonicalId : prevRos.id,
            branchId: targetBranchId || prevRos.branchId,
            isMultiBranch: isMultiB,
            isUnifiedMaster: !isMultiB || !targetBranchId ? prevRos.isUnifiedMaster : false,
            schedule: decidedRequest.type === 'shift_adjustment' ? { ...(prevRos.schedule || {}), ...sch } : sch,
            status: 'approved',
            adminApproved: true,
            branchApproved: true,
            approvedAt: decidedRequest.approvedAt || nowIso,
            decisionRevision: nextBumpRev(prevRos, decidedRequest),
            decisionUpdatedAt: nowIso,
            updatedAt: nowIso
          };
        } else {
          settings.rosters.unshift({
            id: canonicalId,
            employeeId: resolvedEmpId,
            employeeCode: resolvedEmpCode,
            employeeName: resolvedEmpName,
            branchId: targetBranchId,
            branchName: decidedRequest.branchName || empObj?.branchName || '',
            isMultiBranch: isMultiB,
            isUnifiedMaster: !isMultiB || !targetBranchId,
            month: targetMonth,
            schedule: sch,
            status: 'approved',
            adminApproved: true,
            branchApproved: true,
            approvedAt: decidedRequest.approvedAt || nowIso,
            decisionRevision: nextBumpRev(decidedRequest),
            decisionUpdatedAt: nowIso,
            updatedAt: nowIso
          });
        }
        touchedSlices.add('rosters');
      }
      if (decidedRequest.type === 'shift_adjustment') {
        const datesToAdjust = Array.isArray(decidedRequest.dates) && decidedRequest.dates.length > 0 ? decidedRequest.dates : (decidedRequest.date ? [decidedRequest.date] : []);
        if (datesToAdjust.length > 0) {
          settings.lateIncidents = settings.lateIncidents.map((inc) => (inc && matchEmpItem(inc, empIdStr, empCodeStr) && datesToAdjust.includes(inc.date))
            ? { ...inc, status: 'cancelled', isCancelled: true, waived: true, penaltyAmount: 0, deductionMinutes: 0, decisionRevision: nextBumpRev(inc, decidedRequest), decisionUpdatedAt: nowIso, updatedAt: nowIso }
            : inc);
          touchedSlices.add('lateIncidents');
        }
      }
    }

    if (normType === 'emergency_cover') {
      const coveredEmpId = String(decidedRequest.candidateEmpId || empIdStr);
      const targetDate = String(decidedRequest.date || decidedRequest.targetDate || '').slice(0, 10);
      if (coveredEmpId && targetDate) {
        const targetMonth = String(decidedRequest.month || targetDate.slice(0, 7)).slice(0, 7);
        const dayEntry = {
          start: decidedRequest.startTime || '09:00',
          end: decidedRequest.endTime || '17:00',
          isOff: false,
          branchId: decidedRequest.branchId,
          branchName: decidedRequest.branchName,
          isEmergencyCover: true,
          surgeAllowance: parseFloat(decidedRequest.surgeAllowance) || 0
        };
        const rIdx = settings.rosters.findIndex((ros) => ros && String(ros.employeeId) === coveredEmpId && (!ros.month || ros.month === targetMonth));
        if (rIdx >= 0) {
          settings.rosters[rIdx] = {
            ...settings.rosters[rIdx],
            schedule: { ...(settings.rosters[rIdx].schedule || {}), [targetDate]: dayEntry },
            decisionRevision: nextBumpRev(settings.rosters[rIdx], decidedRequest),
            decisionUpdatedAt: nowIso,
            updatedAt: nowIso
          };
        } else {
          settings.rosters.unshift({
            id: `roster_cov_${decidedRequest.id}`,
            employeeId: coveredEmpId,
            branchId: decidedRequest.branchId || null,
            month: targetMonth,
            schedule: { [targetDate]: dayEntry },
            status: 'approved',
            adminApproved: true,
            approvedAt: nowIso,
            decisionRevision: nextBumpRev(decidedRequest),
            decisionUpdatedAt: nowIso,
            updatedAt: nowIso
          });
        }
        touchedSlices.add('rosters');

        const surgeAmt = parseFloat(decidedRequest.surgeAllowance) || 0;
        if (surgeAmt > 0) {
          const surgeAdjId = `adj_surge_${decidedRequest.id}`;
          if (!settings.adjustments.some((a) => a && String(a.id) === surgeAdjId)) {
            const surgeAdjObj = {
              id: surgeAdjId,
              requestId: decidedRequest.id,
              employeeId: coveredEmpId,
              type: 'bonus',
              amount: surgeAmt,
              reason: `بدل طوارئ وتغطية فورية لفرع ${decidedRequest.branchName || decidedRequest.branchId || ''} في ${targetDate}`,
              date: targetDate,
              month: targetMonth,
              status: 'approved',
              adminApproved: true,
              approvedAt: nowIso,
              decisionRevision: nextBumpRev(decidedRequest),
              decisionUpdatedAt: nowIso
            };
            settings.adjustments.unshift(surgeAdjObj);
            pushDelta(deltaResult.changedAdjustments, surgeAdjObj);
            touchedSlices.add('adjustments');
          }
        }
      }
    }

    // 8. تظلم على جزاء
    if (normType === 'penalty_objection') {
      const targetPenId = decidedRequest.penaltyId || String(decidedRequest.id).replace(/^obj_(inc|adj|req)_/, '');
      const cleanPenId = String(targetPenId).replace(/^req_/, '');
      settings.lateIncidents = settings.lateIncidents.map((inc) => {
        if (inc && (String(inc.id) === String(targetPenId) || String(inc.id) === cleanPenId || String(inc.id) === `late_inc_${cleanPenId}` || (matchEmpItem(inc, empIdStr, empCodeStr) && inc.date === decidedRequest.date))) {
          const nextInc = {
            ...inc,
            status: 'cancelled',
            isCancelled: true,
            waived: true,
            latePenaltyWaived: true,
            isReactivated: false,
            reactivatedAt: null,
            penaltyAmount: 0,
            deductionMinutes: 0,
            deductionHours: 0,
            waiverSource: 'admin_objection_approval',
            waivedAt: nowIso,
            cancelledAt: nowIso,
            decisionRevision: nextBumpRev(inc, decidedRequest),
            decisionUpdatedAt: nowIso,
            updatedAt: nowIso
          };
          pushDelta(deltaResult.changedLateIncidents, nextInc);
          return nextInc;
        }
        return inc;
      });
      settings.shifts = settings.shifts.map((s) => {
        if (s && matchEmpItem(s, empIdStr, empCodeStr) && s.date === decidedRequest.date) {
          const nextShift = {
            ...s,
            latePenaltyWaived: true,
            penaltyAmount: 0,
            deductionMinutes: 0,
            waiverSource: 'admin_objection_approval',
            waivedAt: nowIso,
            decisionRevision: nextBumpRev(s, decidedRequest),
            decisionUpdatedAt: nowIso,
            updatedAt: nowIso
          };
          pushDelta(deltaResult.changedShifts, nextShift);
          return nextShift;
        }
        return s;
      });
      const removedObjAdjs = [];
      settings.adjustments = settings.adjustments.filter((a) => {
        if (!a) return false;
        const aId = String(a.id);
        const shouldDrop =
          aId === String(targetPenId) || aId === cleanPenId || aId === `adj_${targetPenId}` || aId === `adj_disc_${targetPenId}` || aId === `adj_disc_${cleanPenId}` || a.requestId === targetPenId || a.requestId === cleanPenId ||
          (matchEmpItem(a, empIdStr, empCodeStr) && a.date === decidedRequest.date && (a.type === 'penalty' || a.type === 'deduction'));
        if (shouldDrop) {
          removedObjAdjs.push(a.id);
          return false;
        }
        return true;
      });
      if (removedObjAdjs.length > 0) {
        appendDeletedIds(settings, removedObjAdjs);
        deltaResult.removedAdjustmentIds.push(...removedObjAdjs.map(String));
        touchedSlices.add('_deletedIds');
      }
      touchedSlices.add('lateIncidents');
      touchedSlices.add('shifts');
      touchedSlices.add('adjustments');
    }

    // 9. المكافآت والخصومات الإدارية (ثابت | أيام | ساعات)
    const isDirectAdjustmentReq =
      normType === 'bonus' ||
      normType === 'adjustment' ||
      decidedRequest.type === 'bonus' ||
      decidedRequest.type === 'deduction' ||
      decidedRequest.type === 'adjustment' ||
      (
        (decidedRequest.type === 'penalty' || decidedRequest.type === 'disciplinary_penalty' || decidedRequest.type === 'violation') &&
        decidedRequest.subType !== 'lateness' &&
        !String(decidedRequest.id || '').startsWith('req_late_') &&
        !String(decidedRequest.id || '').startsWith('late_inc_')
      );

    if (isDirectAdjustmentReq) {
      const adjOut = resolveAdjustmentUpdateServer({
        settings,
        reqItem: { ...decidedRequest, adminApproved: true, status: decidedRequest.status || 'approved' },
        updates: overrides || {},
        empObj,
        actorName,
        actorRole,
        nowIso
      });
      if (adjOut.updatedRequest) {
        decidedRequest = adjOut.updatedRequest;
        patchReqMirror();
        if (adjOut.upsertedAdjustment) pushDelta(deltaResult.changedAdjustments, adjOut.upsertedAdjustment);
        if (adjOut.removedAdjustmentIds?.length) deltaResult.removedAdjustmentIds.push(...adjOut.removedAdjustmentIds);
        adjOut.touchedSlices.forEach((s) => touchedSlices.add(s));
      }
    }

    // 9.5 الفواتير والمصروفات
    const isExpenseReq = Boolean(
      ['expense', 'financial_expense', 'financial_alert', 'invoice'].includes(decidedRequest.type) ||
      decidedRequest.subType === 'invoice' ||
      decidedRequest.transactionId ||
      String(decidedRequest.id || '').startsWith('req_fin_') ||
      String(decidedRequest.id || '').startsWith('req_tx_')
    );
    if (isExpenseReq) {
      const targetTxId = String(decidedRequest.transactionId || decidedRequest.id || '');
      const cleanTxId = targetTxId.replace(/^req_(fin|tx)_/, '');
      const patchFin = (item) => {
        if (!item) return item;
        if (String(item.id) === targetTxId || String(item.id) === cleanTxId || String(item.requestId) === String(decidedRequest.id)) {
          return { ...item, approvalStatus: 'approved', adminApproved: true, status: 'approved', approvedAt: nowIso, decisionRevision: nextBumpRev(item, decidedRequest), decisionUpdatedAt: nowIso, updatedAt: nowIso };
        }
        return item;
      };
      settings.finances = settings.finances.map(patchFin);
      settings.transactions = settings.transactions.map(patchFin);
      touchedSlices.add('finances');
      touchedSlices.add('transactions');
    }

    // 10. الاستقالة والتراجع
    if (normType === 'resignation') {
      settings.employees = employees.map((e) => {
        if (e && String(e.id) === String(resolvedEmpId)) {
          const nextEmp = {
            ...e,
            status: 'تم الاستقالة',
            is_active: false,
            isTerminated: true,
            terminationDate: decidedRequest.requestedLastWorkingDate || decidedRequest.date || decidedRequest.lastWorkingDate || nowIso.slice(0, 10),
            terminationReason: decidedRequest.reason || decidedRequest.details || 'استقالة معتمدة',
            updatedAt: nowIso
          };
          pushDelta(deltaResult.changedEmployees, nextEmp);
          return nextEmp;
        }
        return e;
      });
      touchedSlices.add('employees');
    } else if (normType === 'withdraw') {
      settings.employees = employees.map((e) => {
        if (e && String(e.id) === String(resolvedEmpId)) {
          const nextEmp = { ...e, status: 'على رأس العمل', is_active: true, isTerminated: false, terminationDate: null, updatedAt: nowIso };
          pushDelta(deltaResult.changedEmployees, nextEmp);
          return nextEmp;
        }
        return e;
      });
      settings.resignationRequests = settings.resignationRequests.map((r) => (r && matchEmpItem(r, empIdStr, empCodeStr) && r.type === 'resignation')
        ? { ...r, isCancelled: true, adminStatus: 'cancelled', status: 'cancelled', cancelledReason: 'تم إلغاء الاستقالة لقبول طلب التراجع', updatedAt: nowIso }
        : r);
      touchedSlices.add('employees');
      touchedSlices.add('resignationRequests');
    }

    // 11. اعتماد البصمة بالصورة (biometric_verification)
    if (normType === 'biometric_verification') {
      const action = decidedRequest.targetAction || decidedRequest.actionType;
      const reqDate = String(decidedRequest.date || nowIso).slice(0, 10);
      const reqTime = decidedRequest.time || '09:00';
      if (action === 'shift_start') {
        if (reqDate === nowIso.slice(0, 10)) {
          settings.activeShifts[empIdStr] = {
            branchId: decidedRequest.branchId || empObj?.branchId || '',
            date: reqDate,
            timeIn: reqTime,
            startEpoch: decidedRequest.epoch || Date.now(),
            source: 'photo_attendance_approved',
            approvedBy: actorName,
            updatedAt: Date.now()
          };
          touchedSlices.add('activeShifts');
        }
        const hasShift = settings.shifts.some((s) => s && matchEmpItem(s, empIdStr, empCodeStr) && s.date === reqDate && s.status !== 'cancelled' && !s.isCancelled);
        if (!hasShift) {
          const newBioShift = {
            id: decidedRequest.shiftId || `shift_${Date.now()}`,
            employeeId: resolvedEmpId,
            employeeCode: resolvedEmpCode,
            employeeName: resolvedEmpName,
            date: reqDate,
            timeIn: reqTime,
            timeOut: '—',
            branchId: decidedRequest.branchId || empObj?.branchId || null,
            source: 'photo_attendance_approved',
            appliedRequestId: decidedRequest.id,
            adminApproved: true,
            approvedBy: actorName,
            decisionRevision: nextBumpRev(decidedRequest),
            decisionUpdatedAt: nowIso,
            createdAt: nowIso,
            updatedAt: nowIso
          };
          settings.shifts.unshift(newBioShift);
          pushDelta(deltaResult.changedShifts, newBioShift);
          touchedSlices.add('shifts');
        }
      } else if (action === 'shift_end') {
        delete settings.activeShifts[empIdStr];
        if (empCodeStr) delete settings.activeShifts[empCodeStr];
        touchedSlices.add('activeShifts');
        settings.shifts = settings.shifts.map((s) => {
          if (s && (s.id === decidedRequest.shiftId || (matchEmpItem(s, empIdStr, empCodeStr) && s.date === reqDate && (!s.timeOut || s.timeOut === '—')))) {
            const { netHours } = calcShiftDiffHours(s.timeIn || '09:00', reqTime, s.breakHours || 0);
            const sched = parseFloat(s.scheduledHours) || resolveBranchWorkHoursServer(empObj, s.branchId || decidedRequest.branchId, settings);
            const nextBioEndShift = {
              ...s,
              timeOut: reqTime,
              endTime: reqTime,
              hours: Math.min(netHours, sched),
              netHours,
              workHours: Math.min(netHours, sched),
              actualWorkedHours: netHours,
              regularHours: Math.min(netHours, sched),
              overtimeHours: Math.max(0, Math.round((netHours - sched) * 100) / 100),
              adminApproved: true,
              appliedRequestId: decidedRequest.id,
              approvedBy: actorName,
              decisionRevision: nextBumpRev(s, decidedRequest),
              decisionUpdatedAt: nowIso,
              updatedAt: nowIso
            };
            pushDelta(deltaResult.changedShifts, nextBioEndShift);
            return nextBioEndShift;
          }
          return s;
        });
        touchedSlices.add('shifts');
      }
    }

    // 11.5 ربط بصمة جهاز البصمة بالموظف (device_punch_mapping)
    if (normType === 'device_punch_mapping') {
      const selectedEmpId = decidedRequest.selectedEmployeeId || decidedRequest.suggestedEmployeeId || decidedRequest.employeeId;
      const targetEmp = employees.find((e) => e && (String(e.id) === String(selectedEmpId) || (decidedRequest.employeeCode && String(e.code) === String(decidedRequest.employeeCode))));
      const pin = String(decidedRequest.devicePin || decidedRequest.pin || '').trim();
      if (targetEmp && pin) {
        settings.employees = employees.map((e) => {
          if (e && String(e.id) === String(targetEmp.id)) {
            const pins = new Set([...(Array.isArray(e.biometricPins) ? e.biometricPins.map(String) : []), pin]);
            const nextEmp = { ...e, biometric_pin: e.biometric_pin || pin, biometricPins: Array.from(pins), updatedAt: nowIso };
            pushDelta(deltaResult.changedEmployees, nextEmp);
            return nextEmp;
          }
          return e;
        });
        touchedSlices.add('employees');
      }
    }

    // 12. تسجيل ومسح البصمة الذكية
    if (normType === 'biometric_reset') {
      settings.employees = employees.map((e) => {
        if (e && String(e.id) === String(resolvedEmpId)) {
          const nextEmp = { ...e, has_face_descriptor: false, face_descriptor: null, has_hand_descriptor: false, hand_descriptor: null, biometricResetAt: nowIso, updatedAt: nowIso };
          pushDelta(deltaResult.changedEmployees, nextEmp);
          return nextEmp;
        }
        return e;
      });
      touchedSlices.add('employees');
      if (db) {
        await db.query('DELETE FROM public.employee_faces WHERE employee_id = $1 OR employee_id = $2', [empIdStr, empCodeStr || empIdStr]).catch(() => { });
      }
    } else if (normType === 'biometric_registration') {
      const desc = decidedRequest.descriptors || decidedRequest.descriptor || decidedRequest.face_descriptor;
      const bioType = decidedRequest.biometricType || 'face';
      if (desc) {
        settings.employees = employees.map((e) => {
          if (e && String(e.id) === String(resolvedEmpId)) {
            const nextEmp = {
              ...e,
              has_face_descriptor: bioType !== 'hand' ? true : e.has_face_descriptor,
              face_descriptor: bioType !== 'hand' ? desc : e.face_descriptor,
              has_hand_descriptor: bioType === 'hand' ? true : e.has_hand_descriptor,
              hand_descriptor: bioType === 'hand' ? desc : e.hand_descriptor,
              preferred_biometric: bioType,
              biometricApprovedAt: nowIso,
              biometricApprovedBy: actorName,
              updatedAt: nowIso
            };
            pushDelta(deltaResult.changedEmployees, nextEmp);
            return nextEmp;
          }
          return e;
        });
        touchedSlices.add('employees');
        if (db) {
          const descStr = typeof desc === 'string' ? desc : JSON.stringify(desc);
          await db.query(`
            INSERT INTO public.employee_faces (employee_id, descriptor, biometric_type, updated_at)
            VALUES ($1, $2::jsonb, $3, NOW())
            ON CONFLICT (employee_id) DO UPDATE SET descriptor = EXCLUDED.descriptor, biometric_type = EXCLUDED.biometric_type, updated_at = NOW()
          `, [empIdStr, descStr, bioType]).catch(() => { });
        }
      }
    }

    // 13. تحديث البيانات الشخصية (تُعتمد وتُطبق في ملف الموظف فقط عند موافقة الإدارة العليا)
    if (normType === 'profile_update') {
      const proposed = decidedRequest.proposedChanges || decidedRequest.proposed || {};
      const normalizedPhones = Array.isArray(proposed.phones)
        ? proposed.phones
            .map((p, idx) => typeof p === 'object' && p
              ? { id: String(p.id || idx + 1), number: String(p.number || '').replace(/\D/g, ''), type: p.type || 'mobile' }
              : { id: String(idx + 1), number: String(p || '').replace(/\D/g, ''), type: 'mobile' })
            .filter((p) => p.number.length > 0)
        : null;
      const primaryPhoneFromProposed = (proposed.phone && String(proposed.phone).trim())
        ? String(proposed.phone).replace(/\D/g, '')
        : (normalizedPhones && normalizedPhones.length > 0 ? normalizedPhones[0].number : undefined);

      settings.employees = employees.map((e) => {
        if (e && String(e.id) === String(resolvedEmpId)) {
          const nextEmp = {
            ...e,
            ...(proposed.name !== undefined && String(proposed.name).trim() ? { name: String(proposed.name).trim(), displayName: String(proposed.name).trim() } : {}),
            ...(proposed.nickname !== undefined ? { nickname: String(proposed.nickname || '').trim() } : {}),
            ...(primaryPhoneFromProposed !== undefined && primaryPhoneFromProposed ? { phone: primaryPhoneFromProposed } : {}),
            ...(normalizedPhones && normalizedPhones.length > 0 ? { phones: normalizedPhones } : {}),
            ...(proposed.email !== undefined ? { email: String(proposed.email || '').trim() } : {}),
            ...(proposed.relativePhone !== undefined ? { relativePhone: String(proposed.relativePhone || '').replace(/\D/g, '') } : {}),
            ...(proposed.nationalId !== undefined && String(proposed.nationalId).trim() ? { nationalId: String(proposed.nationalId).replace(/\D/g, '') } : {}),
            ...(proposed.dob !== undefined ? { dob: String(proposed.dob || '').trim() } : {}),
            ...(proposed.address !== undefined ? { address: String(proposed.address || '').trim() } : {}),
            ...(proposed.maritalStatus ? { maritalStatus: String(proposed.maritalStatus).trim() } : {}),
            ...(proposed.photoUrl ? { photoUrl: proposed.photoUrl, photo: proposed.photoUrl } : {}),
            updatedAt: nowIso
          };
          pushDelta(deltaResult.changedEmployees, nextEmp);
          return nextEmp;
        }
        return e;
      });
      touchedSlices.add('employees');
    }

    // 14. اعتماد نقص ساعات يوم للراتب الثابت الأساسي (fixed_day_hours_approval)
    if (normType === 'fixed_day_hours_approval') {
      const reqDate = String(decidedRequest.date || decidedRequest.targetDate || '').slice(0, 10);
      const shiftIdsSet = new Set(
        [decidedRequest.shiftId, ...(Array.isArray(decidedRequest.shiftIds) ? decidedRequest.shiftIds : [])]
          .filter(Boolean)
          .map(String)
      );
      let shiftChanged = false;
      settings.shifts = settings.shifts.map((s) => {
        if (!s || s.status === 'cancelled' || s.isCancelled) return s;
        const isMatch = (s.id && shiftIdsSet.has(String(s.id))) || (matchEmpItem(s, empIdStr, empCodeStr) && reqDate && String(s.date || '').slice(0, 10) === reqDate);
        if (!isMatch) return s;
        shiftChanged = true;
        const nextFdhShift = {
          ...s,
          fixedHoursApprovalStatus: 'approved',
          fixedHoursDeficitReason: null,
          fixedHoursApprovedBy: decidedRequest.approvedBy || actorName || 'الإدارة العليا',
          fixedHoursApprovedAt: decidedRequest.approvedAt || nowIso,
          appliedRequestId: decidedRequest.id,
          decisionRevision: nextBumpRev(s, decidedRequest),
          decisionUpdatedAt: nowIso,
          updatedAt: nowIso
        };
        pushDelta(deltaResult.changedShifts, nextFdhShift);
        return nextFdhShift;
      });
      if (shiftChanged) touchedSlices.add('shifts');
    }

    // 15. اعتماد طلب إتاحة صلاحية تطبيق الأندرويد (mobile_permission_unlock) لهذا الموظف فقط
    if (normType === 'mobile_permission_unlock') {
      const grantOutcome = applyTimedPermissionGrantToSettings({
        settings,
        decidedRequest,
        grantSpec: {
          permissionKey: overrides.permissionKey || overrides.permKey || decidedRequest.permissionKey || decidedRequest.permKey,
          durationMode: overrides.durationMode || overrides.unlockMode || decidedRequest.durationMode || (overrides.permanent ? 'permanent' : 'hours'),
          durationValue: overrides.durationValue ?? decidedRequest.durationValue,
          startsAt: overrides.startsAt || decidedRequest.startsAt,
          expiresAt: overrides.expiresAt || decidedRequest.expiresAt,
          permanent: overrides.permanent === true || overrides.durationMode === 'permanent',
          note: overrides.adminNotes || overrides.reason || decidedRequest.adminNotes || decidedRequest.reason || ''
        },
        actorName,
        nowIso
      });
      if (grantOutcome?.applied && grantOutcome.grant) {
        decidedRequest.grantedPermission = grantOutcome.grant;
        decidedRequest.unlockDurationMode = grantOutcome.grant.durationMode;
        decidedRequest.unlockDurationValue = grantOutcome.grant.durationValue;
        decidedRequest.unlockDurationDesc = grantOutcome.durationDesc;
        decidedRequest.unlockStartsAt = grantOutcome.grant.startsAt;
        decidedRequest.unlockExpiresAt = grantOutcome.grant.expiresAt;
        decidedRequest.unlockPermanent = grantOutcome.grant.permanent;
        touchedSlices.add('orgSettings');
      }
    }
  } else if (isReject || isCancel) {
    // آثار الرفض أو الإلغاء
    if (normType === 'biometric_verification') {
      delete settings.activeShifts[empIdStr];
      settings.shifts = settings.shifts.filter((s) => !(s && s.id === decidedRequest.shiftId));
      touchedSlices.add('activeShifts');
      touchedSlices.add('shifts');
    } else if (normType === 'fixed_day_hours_approval') {
      const reqDate = String(decidedRequest.date || decidedRequest.targetDate || '').slice(0, 10);
      const shiftIdsSet = new Set(
        [decidedRequest.shiftId, ...(Array.isArray(decidedRequest.shiftIds) ? decidedRequest.shiftIds : [])]
          .filter(Boolean)
          .map(String)
      );
      let shiftChanged = false;
      settings.shifts = settings.shifts.map((s) => {
        if (!s || s.status === 'cancelled' || s.isCancelled) return s;
        const isMatch = (s.id && shiftIdsSet.has(String(s.id))) || (matchEmpItem(s, empIdStr, empCodeStr) && reqDate && String(s.date || '').slice(0, 10) === reqDate);
        if (!isMatch) return s;
        shiftChanged = true;
        const nextFdhShift = isCancel
          ? {
              ...s,
              fixedHoursApprovalStatus: 'none',
              fixedHoursDeficitReason: null,
              decisionRevision: nextBumpRev(s, decidedRequest),
              decisionUpdatedAt: nowIso,
              updatedAt: nowIso
            }
          : {
              ...s,
              fixedHoursApprovalStatus: 'rejected',
              fixedHoursDeficitReason: FIXED_HOURS_DEFICIT_REJECTION_REASON,
              fixedHoursRejectedBy: decidedRequest.rejectedBy || actorName || 'الإدارة العليا',
              fixedHoursRejectedAt: decidedRequest.rejectedAt || nowIso,
              appliedRequestId: decidedRequest.id,
              decisionRevision: nextBumpRev(s, decidedRequest),
              decisionUpdatedAt: nowIso,
              updatedAt: nowIso
            };
        pushDelta(deltaResult.changedShifts, nextFdhShift);
        return nextFdhShift;
      });
      if (shiftChanged) touchedSlices.add('shifts');
    } else if (isCancel && (normType === 'permission' || normType === 'early_exit')) {
      const cancellationMode = overrides?.cancellationMode || decidedRequest.cancellationMode || 'full_recalc';
      const effectiveWaiveLateness = cancellationMode === 'hours_only' && decidedRequest.permType !== 'early';
      const permDate = String(decidedRequest.date || decidedRequest.startDate || '').slice(0, 10);

      const pIdx = settings.permissionRequests.findIndex((p) => p && idVariations.has(String(p.id)));
      const prevPermReq = pIdx >= 0 ? settings.permissionRequests[pIdx] : null;
      const cancelledPermItem = {
        ...(prevPermReq || {}),
        ...decidedRequest,
        id: prevPermReq?.id || decidedRequest.id,
        status: 'cancelled',
        isCancelled: true,
        waived: true,
        adminApproved: false,
        branchApproved: false,
        isApproved: false,
        cancellationMode,
        waiveLatePenaltyOnCancel: effectiveWaiveLateness,
        cancelledAt: decidedRequest.cancelledAt || nowIso,
        cancelledBy: decidedRequest.cancelledBy || actorName,
        decisionRevision: nextBumpRev(prevPermReq, decidedRequest),
        decisionUpdatedAt: nowIso,
        updatedAt: nowIso
      };
      if (pIdx >= 0) settings.permissionRequests[pIdx] = cancelledPermItem;
      else settings.permissionRequests.unshift(cancelledPermItem);
      pushDelta(deltaResult.changedPermissionRequests, cancelledPermItem);
      touchedSlices.add('permissionRequests');

      if (Array.isArray(settings.permissions)) {
        let permSliceChanged = false;
        settings.permissions = settings.permissions.map((p) => {
          if (p && idVariations.has(String(p.id))) {
            permSliceChanged = true;
            return { ...p, ...cancelledPermItem, id: p.id };
          }
          return p;
        });
        if (permSliceChanged) touchedSlices.add('permissions');
      }

      if (permDate || decidedRequest.id) {
        let shiftChanged = false;
        settings.shifts = settings.shifts.map((s) => {
          if (!s) return s;
          const matchByPermId = s.permissionId && idVariations.has(String(s.permissionId));
          const matchByEmpDate = matchEmpItem(s, empIdStr, empCodeStr) && permDate && String(s.date || '').slice(0, 10) === permDate;
          if (!matchByPermId && !matchByEmpDate) return s;
          shiftChanged = true;
          const nextShift = {
            ...s,
            hasApprovedPermission: false,
            permissionApproved: false,
            isUnpaidPermission: false,
            permissionUnpaid: false,
            compensationType: null,
            permissionId: null,
            permissionType: null,
            permissionHours: 0,
            approvedPermissionHours: 0,
            approvedPermissionMinutes: 0,
            unpaidPermissionHours: 0,
            permissionTimeRange: null,
            permissionNotes: null,
            permissionCancelledMode: cancellationMode,
            ...(effectiveWaiveLateness
              ? {
                  latePenaltyExempt: true,
                  latePenaltyWaived: true,
                  waivedAt: nowIso,
                  penaltyAmount: 0
                }
              : {
                  latePenaltyExempt: false,
                  latePenaltyWaived: false,
                  isReactivated: true,
                  latePenaltyReactivated: true,
                  reactivatedAt: nowIso,
                  waiveReason: '',
                  waivedAt: null
                }),
            decisionRevision: nextBumpRev(s, decidedRequest),
            decisionUpdatedAt: nowIso,
            updatedAt: nowIso
          };
          pushDelta(deltaResult.changedShifts, nextShift);
          return nextShift;
        });
        if (shiftChanged) touchedSlices.add('shifts');

        if (!effectiveWaiveLateness && permDate) {
          let incChanged = false;
          settings.lateIncidents = settings.lateIncidents.map((inc) => {
            if (!inc || !matchEmpItem(inc, empIdStr, empCodeStr) || String(inc.date || '').slice(0, 10) !== permDate) {
              return inc;
            }
            const wasWaivedByPerm = Boolean(
              inc.waiverSource === 'permission_approved' ||
              inc.waiverSource === 'system_permission' ||
              inc.status === 'approved_permission_exempt' ||
              (inc.isCancelled && inc.latePenaltyWaived)
            );
            if (!wasWaivedByPerm) return inc;
            incChanged = true;
            const restoredInc = {
              ...inc,
              status: 'pending',
              isCancelled: false,
              waived: false,
              latePenaltyWaived: false,
              waiverSource: null,
              isReactivated: true,
              reactivatedAt: nowIso,
              deductionMinutes: inc.originalDeductionMinutes ?? (inc.deductionMinutes || inc.lateMinutes || 0),
              penaltyAmount: inc.originalPenaltyAmount ?? (inc.penaltyAmount || 0),
              decisionRevision: nextBumpRev(inc, decidedRequest),
              decisionUpdatedAt: nowIso,
              updatedAt: nowIso
            };
            pushDelta(deltaResult.changedLateIncidents, restoredInc);
            return restoredInc;
          });
          if (incChanged) touchedSlices.add('lateIncidents');

          let reqChanged = false;
          settings.requests = settings.requests.map((r) => {
            if (!r || !matchEmpItem(r, empIdStr, empCodeStr) || String(r.date || '').slice(0, 10) !== permDate) return r;
            const isPermExemptLateReq = Boolean(
              (r.subType === 'lateness' || r.type === 'late_penalty' || String(r.id).startsWith('req_late_inc_')) &&
              r.status === 'approved_permission_exempt'
            );
            if (!isPermExemptLateReq) return r;
            reqChanged = true;
            const reopenedReq = {
              ...r,
              status: 'pending',
              isCancelled: false,
              waived: false,
              isReactivated: true,
              reactivatedAt: nowIso,
              cancellationReason: null,
              decisionRevision: nextBumpRev(r, decidedRequest),
              decisionUpdatedAt: nowIso,
              updatedAt: nowIso
            };
            pushDelta(deltaResult.changedRequests, reopenedReq);
            return reopenedReq;
          });
          if (reqChanged) touchedSlices.add('requests');
        }
      }
    } else if (normType === 'overtime') {
      const reqDate = String(decidedRequest.date || decidedRequest.targetDate || '').slice(0, 10);
      settings.shifts = settings.shifts.map((s) => {
        if (s && (s.id === decidedRequest.shiftId || (matchEmpItem(s, empIdStr, empCodeStr) && (!reqDate || s.date === reqDate)))) {
          const nextRejOtShift = {
            ...s,
            overtimeStatus: 'rejected',
            isOvertimeApproved: false,
            rejectedOvertime: true,
            decisionRevision: nextBumpRev(s, decidedRequest),
            decisionUpdatedAt: nowIso,
            updatedAt: nowIso
          };
          pushDelta(deltaResult.changedShifts, nextRejOtShift);
          return nextRejOtShift;
        }
        return s;
      });
      touchedSlices.add('shifts');
    } else if (isCancel && (normType === 'bonus' || normType === 'adjustment' || decidedRequest.type === 'bonus' || decidedRequest.type === 'deduction')) {
      const removedIds = [];
      settings.adjustments = settings.adjustments.filter((a) => {
        if (a && (String(a.requestId) === String(decidedRequest.id) || String(a.appliedRequestId) === String(decidedRequest.id))) {
          removedIds.push(a.id);
          return false;
        }
        return true;
      });
      if (removedIds.length > 0) {
        appendDeletedIds(settings, removedIds);
        deltaResult.removedAdjustmentIds.push(...removedIds.map(String));
        touchedSlices.add('adjustments');
        touchedSlices.add('_deletedIds');
      }
    } else if (isCancel && normType === 'mobile_permission_unlock') {
      const revokeRes = revokeTimedPermissionGrantFromSettings({
        settings,
        empIdentifier: empCodeStr || empIdStr,
        permKey: decidedRequest.permissionKey || decidedRequest.permKey,
        grantId: decidedRequest.grantedPermission?.grantId,
        actorName,
        nowIso
      });
      if (revokeRes?.revoked) {
        touchedSlices.add('orgSettings');
      }
    }
  }

  if (deltaResult.changedRequests.length === 0 && decidedRequest) {
    pushDelta(deltaResult.changedRequests, decidedRequest);
  }
  return { touchedSlices: Array.from(touchedSlices), decidedRequest, deltaResult };
}

/**
 * تنفيذ قرار القبول أو الرفض ذرياً على الخادم مع تطبيق كافة الآثار الجانبية ومنع التضارب
 */
export async function executeServerRequestDecision({
  db,
  io,
  redis,
  storageKey,
  withSettingsWriteLock,
  getSettingsFromStorage,
  saveSettingsToStorage,
  requestId,
  decision = 'approve', // 'approve' | 'reject'
  reason = '',
  overrides = {}, // { amount, breakHours }
  actor = {} // { name, role, phone, via }
}) {
  const targetId = String(requestId || '').trim();
  if (!targetId) {
    return { success: false, error: 'معرّف الطلب مفقود' };
  }

  const isApprove = decision === 'approve' || decision === 'approved';
  const finalStatus = isApprove ? 'approved' : 'rejected';
  const nowIso = new Date().toISOString();
  const actorName = String(actor.name || 'د/ سيف مقرب (المالك)').trim();
  const actorRole = String(actor.role || 'admin').trim();
  const decidedVia = String(actor.via || 'wa_reply').trim();
  const decidedByPhone = String(actor.phone || '').trim();
  const idVariations = buildIdVariations(targetId);

  const lockResult = await withSettingsWriteLock(storageKey, async () => {
    const settings = await getSettingsFromStorage(storageKey);
    if (!settings || typeof settings !== 'object') {
      return { success: false, error: 'تعذر تحميل بيانات المنظومة' };
    }

    const findInArr = (arr) => (Array.isArray(arr) ? arr.find((r) => r && (idVariations.has(String(r.id)) || (r.requestId && idVariations.has(String(r.requestId))))) : null);
    let target =
      findInArr(settings.requests) ||
      findInArr(settings.leaveRequests) ||
      findInArr(settings.loans) ||
      findInArr(settings.shiftSwaps) ||
      findInArr(settings.resignationRequests) ||
      findInArr(settings.permissionRequests);

    // احتياطي: البحث داخل جدول public.requests
    if (!target && db) {
      try {
        const dbRes = await db.query(
          'SELECT id, payload, status FROM public.requests WHERE id = ANY($1::text[]) LIMIT 1',
          [Array.from(idVariations)]
        );
        if (dbRes.rows.length > 0) {
          const row = dbRes.rows[0];
          target = (row.payload && typeof row.payload === 'object') ? { ...row.payload, id: row.id } : { id: row.id, status: row.status };
        }
      } catch { }
    }

    if (!target) {
      return { success: false, notFound: true, error: 'لم يتم العثور على الطلب في السجل' };
    }

    // 🛡️ حارس عدم التكرار وتضارب تعدد الملاك (Multi-Owner Race Guard)
    const curStatus = String(target.status || '').toLowerCase().trim();
    const isAlreadyTerminal =
      target.adminApproved === true ||
      TERMINAL_STATUSES.has(curStatus) ||
      Boolean(target.rejectedAt && curStatus === 'rejected');

    if (isAlreadyTerminal) {
      return {
        success: true,
        alreadyDecided: true,
        existingStatus: curStatus || (target.adminApproved ? 'approved' : 'rejected'),
        decidedBy: target.approvedBy || target.rejectedBy || 'الإدارة العليا',
        decidedAt: target.approvedAt || target.rejectedAt || target.updatedAt || nowIso,
        request: target
      };
    }

    // 🛡️ Defense-in-depth RBAC check inside executor (never allow non-admin to self-approve admin-required items)
    const isAdminExecutor = Boolean(
      actorRole === 'admin' ||
      actorRole === 'owner' ||
      actorRole === 'system' ||
      actorRole === 'whatsapp_owner' ||
      decidedVia === 'wa_reply'
    );
    const executorRbac = enforceDecisionRBAC({
      verifiedActor: {
        verifiedRole: isAdminExecutor ? 'admin' : (actorRole === 'branch' ? 'branch' : 'employee'),
        isVerifiedAdminOrOwner: isAdminExecutor,
        isVerifiedBranchManager: !isAdminExecutor && actorRole === 'branch'
      },
      decision,
      existingRequest: target,
      explicitStatus: finalStatus,
      settings
    });
    if (!executorRbac.allowed) {
      return { success: false, statusCode: executorRbac.statusCode || 403, error: executorRbac.error || 'غير مصرح باتخاذ هذا القرار' };
    }
    const executorPendingAdminOnly = Boolean(isApprove && (executorRbac.forcePendingAdmin || (!isAdminExecutor && executorRbac.policy?.requiresAdmin)));

    // تطبيق التعديلات المضمنة (Inline Overrides: تعديل مبلغ السلفة أو ساعات البريك أو ساعات الإضافي)
    const modifiedTarget = { ...target };
    if (isApprove && overrides?.amount !== undefined && overrides?.amount !== null && !isNaN(Number(overrides.amount)) && Number(overrides.amount) > 0) {
      const newAmt = Number(overrides.amount);
      const origAmt = Number(target.originalAmount || target.amount || target.totalAmount || newAmt);
      const months = parseInt(target.installmentsCount || target.monthsCount || 1, 10) || 1;
      modifiedTarget.originalAmount = origAmt;
      modifiedTarget.amount = newAmt;
      modifiedTarget.totalAmount = newAmt;
      modifiedTarget.monthlyDeduction = months > 1 ? Math.ceil(newAmt / months) : newAmt;
      modifiedTarget.installmentAmount = modifiedTarget.monthlyDeduction;
      modifiedTarget.adminModified = origAmt !== newAmt;
    }

    if (isApprove && overrides?.overtimeHours !== undefined && overrides?.overtimeHours !== null && !isNaN(Number(overrides.overtimeHours)) && Number(overrides.overtimeHours) >= 0) {
      const newOt = Math.round(Number(overrides.overtimeHours) * 100) / 100;
      const origOt = Number(target.originalOvertimeHours || target.overtimeHours || target.hours || newOt);
      modifiedTarget.originalOvertimeHours = origOt;
      modifiedTarget.hours = newOt;
      modifiedTarget.overtimeHours = newOt;
      modifiedTarget.extraHours = newOt;
      modifiedTarget.adminModified = origOt !== newOt;
    }

    const finalBreakHours = (overrides?.breakHours !== undefined && overrides?.breakHours !== null && !isNaN(Number(overrides.breakHours)))
      ? Math.max(0, parseFloat(overrides.breakHours) || 0)
      : Math.max(0, parseFloat(target.adjustedBreakHours ?? target.currentBreakHours ?? target.breakHours ?? 0) || 0);
    if (overrides?.breakHours !== undefined && overrides?.breakHours !== null) {
      modifiedTarget.adjustedBreakHours = finalBreakHours;
    }

    const nextRev = getRev(target) + 1;
    const effectiveFinalStatus = executorPendingAdminOnly ? 'pending_admin' : finalStatus;
    const effectiveAdminApproved = isApprove && !executorPendingAdminOnly;
    const decidedRequest = {
      ...modifiedTarget,
      status: effectiveFinalStatus,
      adminApproved: effectiveAdminApproved,
      branchApproved: isApprove ? true : Boolean(target.branchApproved),
      ...(effectiveAdminApproved && !target.branchApprovedAt && !target.submittedByBranchManager ? { branchAutoApprovedByAdmin: true } : {}),
      decisionRevision: nextRev,
      decisionUpdatedAt: nowIso,
      updatedAt: nowIso,
      decidedVia,
      decidedByPhone,
      ...(isApprove && !executorPendingAdminOnly
        ? {
          approvedAt: target.approvedAt || nowIso,
          approvedBy: target.approvedBy || actorName,
          approverRole: target.approverRole || actorRole,
          adminNotes: reason || modifiedTarget.adminNotes || '',
          isCancelled: false,
          waived: false
        }
        : isApprove
        ? {
          branchApprovedAt: target.branchApprovedAt || nowIso,
          branchApproverName: target.branchApproverName || actorName,
          branchDecision: 'approved'
        }
        : {
          rejectedAt: nowIso,
          rejectedBy: actorName,
          rejectorRole: actorRole,
          rejectionReason: reason || modifiedTarget.rejectionReason || '',
          rejectReason: reason || modifiedTarget.rejectReason || ''
        })
    };

    const touchedSlices = new Set(['requests', 'notifications']);
    const patchArray = (arrName, extraFilter) => {
      if (!Array.isArray(settings[arrName])) return;
      let matched = false;
      settings[arrName] = settings[arrName].map((item) => {
        if (!item) return item;
        if (idVariations.has(String(item.id)) || (item.requestId && idVariations.has(String(item.requestId))) || (extraFilter && extraFilter(item))) {
          matched = true;
          return { ...item, ...decidedRequest, id: item.id };
        }
        return item;
      });
      if (matched) touchedSlices.add(arrName);
    };

    patchArray('requests');
    if (!Array.isArray(settings.requests)) settings.requests = [];
    if (!settings.requests.some((r) => r && idVariations.has(String(r.id)))) {
      settings.requests.unshift(decidedRequest);
    }

    patchArray('leaveRequests');
    patchArray('loans');
    patchArray('shiftSwaps');
    patchArray('resignationRequests');
    patchArray('permissionRequests');

    const normType = normalizeServerRequestTypeKey(decidedRequest);
    await applyServerRequestDecisionSideEffects({
      db,
      settings,
      decidedRequest,
      decision: effectiveAdminApproved ? 'approve' : (isApprove ? 'approve' : 'reject'),
      overrides: { ...overrides, breakHours: finalBreakHours },
      actorName,
      actorRole,
      decidedVia,
      nowIso,
      touchedSlices
    });
    patchArray('requests');

    // إنشاء إشعار داخلي للموظف وتحديث إشعار الطلب للإدارة
    const typeLabel = decidedRequest.typeLabel || SERVER_TYPE_LABELS[normType] || 'طلب إداري';
    const decisionNotif = {
      id: `notif_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      requestId: decidedRequest.id,
      employeeId: decidedRequest.employeeId || null,
      targetEmployeeId: decidedRequest.employeeId || null,
      targetRole: 'employee',
      creatorRole: 'admin',
      isAdminCreated: true,
      hiddenFromAdmin: true,
      type: decidedRequest.type || 'request',
      typeLabel,
      icon: isApprove ? '✅' : '❌',
      action: isApprove ? 'approved' : 'rejected',
      approverRole: actorRole,
      title: isApprove ? `✅ موافقة الإدارة العليا` : `❌ رفض الطلب من الإدارة العليا`,
      message: isApprove
        ? `تمت الموافقة واعتماد (${typeLabel}) الخاص بك بنجاح من قِبل ${actorName}.${reason ? ` ملاحظات: ${reason}` : ''}`
        : `تم رفض (${typeLabel}) الخاص بك من قِبل ${actorName}.${reason ? ` السبب: ${reason}` : ''}`,
      details: reason || '',
      date: nowIso.slice(0, 10),
      timestamp: nowIso,
      read: false,
      readBy: []
    };

    if (!Array.isArray(settings.notifications)) settings.notifications = [];
    settings.notifications = [
      decisionNotif,
      ...settings.notifications.map((n) => (n && String(n.requestId) === String(decidedRequest.id) ? { ...n, read: true, readByAdmin: true } : n))
    ].slice(0, 400);

    settings._requestsUpdatedAt = nowIso;
    settings.updatedAt = nowIso;

    const saveRes = await saveSettingsToStorage(storageKey, settings, decidedByPhone || 'whatsapp-decision', settings);

    // تحديث جدول public.requests
    if (db) {
      try {
        await db.query(
          `UPDATE public.requests
           SET status = $1, payload = $2::jsonb, completed_at = NOW(), updated_at = NOW()
           WHERE id = ANY($3::text[])`,
          [finalStatus.toUpperCase(), JSON.stringify(decidedRequest), Array.from(idVariations)]
        );
      } catch (dbErr) {
        console.warn('[DecisionExecutor] public.requests update warning:', dbErr.message);
      }
    }

    return {
      success: true,
      alreadyDecided: false,
      decision: isApprove ? 'approved' : 'rejected',
      request: decidedRequest,
      notification: decisionNotif,
      touchedSlices: Array.from(touchedSlices),
      settingsSnapshot: settings,
      version: saveRes?.version
    };
  });

  if (!lockResult?.success || lockResult.alreadyDecided) {
    return lockResult;
  }

  // بث لحظي عبر Socket.IO لجميع شاشات الإدارة العليا والموظفين
  if (io) {
    try {
      io.emit('request:updated', {
        requestId: lockResult.request.id,
        id: lockResult.request.id,
        decision: isApprove ? 'approve' : 'reject',
        status: finalStatus,
        adminApproved: isApprove,
        branchApproved: lockResult.request.branchApproved,
        decisionRevision: lockResult.request.decisionRevision,
        updatedAt: nowIso,
        request: lockResult.request,
        notification: lockResult.notification,
        decidedVia
      });
      for (const sliceName of lockResult.touchedSlices) {
        if (sliceName !== 'requests' && lockResult.settingsSnapshot?.[sliceName] !== undefined) {
          io.emit('entity:changed', {
            entityType: sliceName,
            entityId: 'all',
            action: 'sync',
            data: lockResult.settingsSnapshot[sliceName],
            source: 'whatsapp_decision'
          });
        }
      }
      if (lockResult.touchedSlices.includes('orgSettings') && lockResult.settingsSnapshot?.orgSettings?.mobileAppPermissions) {
        io.emit('mobile_permissions:updated', lockResult.settingsSnapshot.orgSettings.mobileAppPermissions);
      }
    } catch (ioErr) {
      console.warn('[DecisionExecutor] Socket emit warning:', ioErr.message);
    }
  }

  // إرسال إشعار الواتساب للموظف في الخلفية
  sendEmployeeDecisionWhatsAppNotification({
    settings: lockResult.settingsSnapshot,
    request: lockResult.request,
    decision: isApprove ? 'approve' : 'reject',
    reason,
    actorName
  }).catch(() => { });

  return lockResult;
}
