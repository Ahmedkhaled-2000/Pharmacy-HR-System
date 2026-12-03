import { shouldShowRequestToBranch } from './formatters.js';

const TERMINAL_STATUS_SET = new Set([
  'approved',
  'paid',
  'partial',
  'completed',
  'rejected',
  'rejected_photo',
  'cancelled',
  'waived',
  'modified',
  'overridden',
  'approved_permission_exempt'
]);

const PENDING_STATUS_SET = new Set([
  '',
  'pending',
  'pending_admin',
  'pending_branch',
  'pending_target',
  'pending_local',
  'queued',
  'syncing',
  'objection_pending'
]);

/**
 * فحص موحّد: هل الطلب ما زال معلقاً وقيد الاعتماد؟
 */
export function isPendingRequestUnified(r) {
  if (!r) return false;
  if (r.adminApproved === true) return false;
  if (r.isRejected || r.rejected || r.isCancelled || r.waived) return false;
  const st = String(r.status || '').toLowerCase().trim();
  if (TERMINAL_STATUS_SET.has(st) || st.includes('rejected')) return false;
  return PENDING_STATUS_SET.has(st) || st.startsWith('pending');
}

export function isDeviceMappingRequest(r) {
  if (!r) return false;
  const idStr = String(r.id || '');
  return (
    r.type === 'device_punch_mapping' ||
    r.type === 'تعديل بصمه جهاز البصمه' ||
    r.type === 'تعديل بصمة جهاز البصمة' ||
    idStr.startsWith('req_dev_punch_')
  );
}

export function isResignationOrWithdrawRequest(r) {
  if (!r) return false;
  const idStr = String(r.id || '');
  return (
    r.type === 'resignation' ||
    r.type === 'withdraw' ||
    r.type === 'resignation_withdraw' ||
    r.type === 'resignation_request' ||
    Boolean(r.isResignation) ||
    idStr.startsWith('res_')
  );
}

export function isSystemAutoPenaltyRequest(r) {
  if (!r) return false;
  const idStr = String(r.id || '');
  if (r.type === 'penalty_objection' || idStr.startsWith('obj_')) return false;
  return (
    (r.type === 'penalty' || r.type === 'late_penalty' || r.subType === 'lateness' || idStr.startsWith('req_late_inc_') || idStr.startsWith('req_inc_')) &&
    (r.source === 'system' || r.source === 'late_penalty_engine' || r.subType === 'lateness' || idStr.startsWith('req_late_inc_') || r.adminApproved === true || r.status === 'approved')
  );
}

const REQUEST_ID_PREFIX_RE = /^(req_|leave_|swap_|resig_|res_|loan_|medreq_|perm_|photo_punch_|punch_|bio_reg_|bio_reset_|eval_resp_|complaint_|roster_req_|lhist_|obj_inc_|obj_adj_|obj_)/;

export function normalizeRequestIdCore(id) {
  let raw = String(id || '').trim();
  if (!raw) return '';
  let prev = '';
  while (raw !== prev) {
    prev = raw;
    raw = raw.replace(REQUEST_ID_PREFIX_RE, '');
  }
  return raw;
}

export function buildRequestIdAliasSet(id) {
  const s = String(id || '').trim();
  const raw = normalizeRequestIdCore(s);
  const aliases = new Set();
  if (!s && !raw) return aliases;
  if (s) aliases.add(s);
  if (raw) {
    aliases.add(raw);
    [
      'req_', 'leave_', 'req_leave_', 'swap_', 'req_swap_', 'res_', 'resig_', 'req_resig_',
      'loan_', 'req_loan_', 'medreq_', 'perm_', 'req_perm_', 'punch_', 'req_punch_',
      'photo_punch_', 'req_photo_punch_', 'bio_reg_', 'bio_reset_', 'eval_resp_', 'complaint_', 'roster_req_',
      'obj_inc_', 'obj_adj_', 'obj_'
    ].forEach((p) => aliases.add(`${p}${raw}`));
  }
  return aliases;
}

export function isRequestIdDeleted(id, reqObj = null, deletedIdsSet = new Set()) {
  if (!id || !deletedIdsSet || deletedIdsSet.size === 0) return false;
  if (reqObj && isPendingRequestUnified(reqObj)) {
    // إذا حُذف الطلب المعلق صراحةً بمعرفه المباشر نحترم الحذف، ونحمي فقط من شواهد القبور القديمة على الجذر
    return deletedIdsSet.has(String(id));
  }
  for (const alias of buildRequestIdAliasSet(id)) {
    if (deletedIdsSet.has(alias)) return true;
  }
  return false;
}

/**
 * استخراج تاريخ الطلب المعياري (YYYY-MM-DD)
 */
export function getUnifiedRequestDate(r) {
  if (!r) return '';
  if (r.startDate && typeof r.startDate === 'string' && /^\d{4}-\d{2}-\d{2}/.test(r.startDate)) return r.startDate.slice(0, 10);
  if (r.date && typeof r.date === 'string' && /^\d{4}-\d{2}-\d{2}/.test(r.date)) return r.date.slice(0, 10);
  if (r.punchDate && typeof r.punchDate === 'string' && /^\d{4}-\d{2}-\d{2}/.test(r.punchDate)) return r.punchDate.slice(0, 10);
  if (r.shiftDate && typeof r.shiftDate === 'string' && /^\d{4}-\d{2}-\d{2}/.test(r.shiftDate)) return r.shiftDate.slice(0, 10);
  if (r.createdAt && typeof r.createdAt === 'string' && /^\d{4}-\d{2}-\d{2}/.test(r.createdAt)) return r.createdAt.slice(0, 10);
  if (r.timestamp && typeof r.timestamp === 'string' && /^\d{4}-\d{2}-\d{2}/.test(r.timestamp)) return r.timestamp.slice(0, 10);
  if (r.requestDate && typeof r.requestDate === 'string' && /^\d{4}-\d{2}-\d{2}/.test(r.requestDate)) return r.requestDate.slice(0, 10);
  if (r.submissionDate && typeof r.submissionDate === 'string' && /^\d{4}-\d{2}-\d{2}/.test(r.submissionDate)) return r.submissionDate.slice(0, 10);
  if (r.lastWorkingDay && typeof r.lastWorkingDay === 'string' && /^\d{4}-\d{2}-\d{2}/.test(r.lastWorkingDay)) return r.lastWorkingDay.slice(0, 10);
  if (r.effectiveDate && typeof r.effectiveDate === 'string' && /^\d{4}-\d{2}-\d{2}/.test(r.effectiveDate)) return r.effectiveDate.slice(0, 10);
  if (r.month && typeof r.month === 'string' && /^\d{4}-\d{2}/.test(r.month)) return `${r.month.slice(0, 7)}-01`;
  if (r.id) {
    const parts = String(r.id).split('_');
    for (const p of parts) {
      const num = parseInt(p, 10);
      if (!isNaN(num) && num > 1000000000000) {
        try {
          return new Date(num).toISOString().slice(0, 10);
        } catch { }
      }
    }
  }
  return '';
}

/**
 * 🎯 المجمع الموحد الوحيد للطلبات (Single Source of Truth)
 * يضمن تطابقاً رياضياً بنسبة 100% بين عداد الإشعارات، وقائمة التبويب المنسدلة، وجدول صفحة الطلبات.
 */
export function collectUnifiedRequests(state, options = {}) {
  const {
    authRole = 'admin',
    currentBranch = null,
    includeAdminHidden = false
  } = options;

  if (!state) {
    return {
      allRequests: [],
      visibleRequests: [],
      pendingRequests: [],
      hiddenAdminCount: 0,
      deletedIdsSet: new Set(),
      adminHiddenSet: new Set()
    };
  }

  const deletedIdsSet = new Set((state._deletedIds || []).map(String));
  const adminHiddenSet = new Set((state.adminHiddenRequestIds || []).map(String));
  const loansList = state.loans || [];
  const isBranch = authRole === 'branch';
  const cIdStr = String(currentBranch?.id || '');

  // فهرسة السلف والورديات المعتمدة بـ O(1)
  const loansByIdMap = new Map();
  const loansByEmpMap = new Map();
  for (let i = 0; i < loansList.length; i++) {
    const l = loansList[i];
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
  const shiftsArr = state.shifts || [];
  for (let i = 0; i < shiftsArr.length; i++) {
    const s = shiftsArr[i];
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

  const branchEmpIdSet = new Set();
  if (isBranch && cIdStr) {
    for (const e of state.employees || []) {
      if (!e) continue;
      const inB = String(e.branchId || '') === cIdStr ||
        (Array.isArray(e.branchesDetails) && e.branchesDetails.some((bd) => String(bd.branchId) === cIdStr));
      if (inB) {
        if (e.id) branchEmpIdSet.add(String(e.id));
        if (e.code) branchEmpIdSet.add(String(e.code));
      }
    }
  }

  const existingIds = new Set();
  const approvedRawIds = new Set();
  const seenSignatures = new Set();
  const approvedSignatures = new Set();
  const list = [];

  // مسح استباقي مستقل عن الترتيب لتسجيل كل الطلبات المحسومة عبر كافة المصفوفات
  const preScanTerminal = (arr, defaultType = null) => {
    for (const r of (arr || [])) {
      if (!r || !r.id) continue;
      if (isRequestIdDeleted(String(r.id), r, deletedIdsSet)) continue;
      if (isPendingRequestUnified(r)) continue;
      const rawId = normalizeRequestIdCore(String(r.id));
      if (rawId) approvedRawIds.add(rawId);
      const empKey = String(r.employeeId || r.employeeCode || '');
      const typeKey = String(r.type || defaultType || 'gen');
      const dateKey = String(r.date || r.startDate || r.punchDate || r.shiftDate || (r.createdAt ? r.createdAt.substring(0, 10) : '')).slice(0, 10);
      const timeKey = r.time ? String(r.time).trim() : (r.createdAt ? r.createdAt.substring(11, 19) : '');
      const amtKey = String(r.amount || r.totalAmount || r.leaveType || r.targetEmployeeId || r.targetEmpId || '');
      const sigKey = `${empKey}_${typeKey}_${dateKey}_${timeKey}_${amtKey}`;
      if (sigKey.length > 8) approvedSignatures.add(sigKey);
    }
  };
  preScanTerminal(state.requests);
  preScanTerminal(state.leaveRequests, 'leave');
  preScanTerminal(state.shiftSwaps, 'swap');
  preScanTerminal(state.loans, 'loan');
  preScanTerminal(state.permissionRequests, 'permission');

  const addIfUnique = (r, defaultType = null) => {
    if (!r || !r.id) return;
    const idStr = String(r.id);
    const rawId = normalizeRequestIdCore(idStr);
    const aliasSet = buildRequestIdAliasSet(idStr);

    if (isRequestIdDeleted(idStr, r, deletedIdsSet)) return;
    for (const alias of aliasSet) {
      if (existingIds.has(alias)) return;
    }

    if (isResignationOrWithdrawRequest(r)) return;
    if (isDeviceMappingRequest(r)) return;
    if (isSystemAutoPenaltyRequest(r)) return;

    const isPending = isPendingRequestUnified(r);
    const isTerminal = !isPending;
    const empKey = String(r.employeeId || r.employeeCode || '');
    const typeKey = String(r.type || defaultType || 'gen');
    const dateKey = String(r.date || r.startDate || r.punchDate || r.shiftDate || (r.createdAt ? r.createdAt.substring(0, 10) : '')).slice(0, 10);
    const timeKey = r.time ? String(r.time).trim() : (r.createdAt ? r.createdAt.substring(11, 19) : '');
    const amtKey = String(r.amount || r.totalAmount || r.leaveType || r.targetEmployeeId || r.targetEmpId || '');
    const sigKey = `${empKey}_${typeKey}_${dateKey}_${timeKey}_${amtKey}`;

    if (isPending && (approvedRawIds.has(rawId) || (sigKey.length > 8 && approvedSignatures.has(sigKey)))) {
      return;
    }
    if (!isPending && sigKey.length > 8 && seenSignatures.has(sigKey)) {
      return;
    }

    for (const alias of aliasSet) {
      existingIds.add(alias);
    }

    if (isTerminal) {
      approvedRawIds.add(rawId);
      if (sigKey.length > 8) approvedSignatures.add(sigKey);
    }
    if (sigKey.length > 8) seenSignatures.add(sigKey);

    list.push(defaultType && !r.type ? { ...r, type: defaultType } : r);
  };

  (state.requests || []).forEach((r) => addIfUnique(r));
  (state.leaveRequests || []).forEach((lr) => addIfUnique(lr, 'leave'));
  (state.shiftSwaps || []).forEach((sw) => addIfUnique(sw, 'swap'));
  (state.loans || []).forEach((ln) => addIfUnique(ln, 'loan'));
  (state.permissionRequests || []).forEach((pr) => addIfUnique(pr, 'permission'));

  // تظلمات وقائع التأخير (المعلقة أو المحسومة غير الملغاة)
  (state.lateIncidents || []).forEach((inc) => {
    if (!inc || inc.status === 'cancelled' || inc.isCancelled) return;
    if (inc.objection && (inc.objection.status || inc.status === 'objection_pending')) {
      const objReqId = `obj_inc_${inc.id}`;
      if (!existingIds.has(objReqId) && !existingIds.has(String(inc.id))) {
        const emp = (state.employees || []).find((e) => String(e.id) === String(inc.employeeId) || (inc.employeeCode && String(e.code) === String(inc.employeeCode)));
        addIfUnique({
          id: objReqId,
          penaltyId: inc.id,
          sourceType: 'late_incident',
          type: 'penalty_objection',
          typeLabel: 'تظلم على جزاء لائحى',
          employeeId: inc.employeeId || emp?.id,
          employeeCode: inc.employeeCode || emp?.code,
          employeeName: inc.employeeName || emp?.name,
          branchId: inc.branchId || emp?.branchId,
          date: inc.date,
          reason: inc.objection.reason || 'تظلم على واقعة تأخير / جزاء لائحى',
          details: `تظلم على جزاء (${inc.penaltyAmount || 0} ج.م / ${inc.deductionMinutes || 0} دقيقة تأخير) — مبررات الموظف: ${inc.objection.reason || '—'}`,
          penaltyAmount: inc.penaltyAmount || 0,
          deductionMinutes: inc.deductionMinutes || 0,
          violationTitle: inc.violationTitle || `تأخير (${inc.lateMinutes || 0} دقيقة)`,
          status: inc.objection.status || 'pending',
          adminApproved: inc.objection.status === 'approved',
          createdAt: inc.objection.submittedAt || inc.date || new Date().toISOString()
        });
      }
    }
  });

  // تظلمات الخصومات المالية
  (state.adjustments || []).forEach((adj) => {
    if (!adj || adj.status === 'cancelled' || adj.isCancelled) return;
    if (adj.objection && adj.objection.status) {
      const objReqId = `obj_adj_${adj.id}`;
      if (!existingIds.has(objReqId) && !existingIds.has(String(adj.id))) {
        const emp = (state.employees || []).find((e) => String(e.id) === String(adj.employeeId) || (adj.employeeCode && String(e.code) === String(adj.employeeCode)));
        addIfUnique({
          id: objReqId,
          penaltyId: adj.id,
          sourceType: 'adjustment',
          type: 'penalty_objection',
          typeLabel: 'تظلم على خصم مالي',
          employeeId: adj.employeeId || emp?.id,
          employeeCode: adj.employeeCode || emp?.code,
          employeeName: adj.employeeName || emp?.name,
          branchId: adj.branchId || emp?.branchId,
          date: adj.date,
          reason: adj.objection.reason || 'تظلم على خصم مالي',
          details: `تظلم على خصم (${adj.amount || 0} ج.م) — مبررات الموظف: ${adj.objection.reason || '—'}`,
          penaltyAmount: adj.amount || 0,
          status: adj.objection.status || 'pending',
          adminApproved: adj.objection.status === 'approved',
          createdAt: adj.objection.submittedAt || adj.date || new Date().toISOString()
        });
      }
    }
  });

  // فواتير ومصروفات الفروع
  const allFinances = [
    ...(Array.isArray(state.finances) ? state.finances : []),
    ...(Array.isArray(state.transactions) ? state.transactions : [])
  ];
  allFinances.forEach((tx) => {
    if (!tx || !tx.id || tx.isDeleted) return;
    const txId = String(tx.id);
    if (tx.approvalStatus || tx.createdByRole === 'branch' || tx.attachmentData || tx.attachmentName || tx.subType === 'invoice' || tx.type === 'expense' || tx.type === 'financial_expense') {
      const isExpense = tx.type === 'expense' || !tx.type;
      const bName = tx.branchName || 'الفرع';
      addIfUnique({
        id: txId,
        transactionId: txId,
        type: isExpense ? 'expense' : 'income',
        subType: 'invoice',
        typeLabel: isExpense ? 'فاتورة مصروف فرع' : 'حركة إيراد للفرع',
        employeeName: tx.createdByName || `مدير فرع ${bName}`,
        employeeId: tx.createdBy || tx.branchId,
        branchId: tx.branchId,
        branchName: bName,
        category: tx.category,
        amount: tx.amount,
        totalAmount: tx.amount,
        date: tx.date || (tx.createdAt ? tx.createdAt.slice(0, 10) : ''),
        createdAt: tx.createdAt,
        reason: tx.notes || tx.category || 'فاتورة مصروف',
        details: `${tx.category || 'مصروف'} — بمبلغ ${tx.amount} ج.م ${tx.notes ? `(${tx.notes})` : ''}`,
        notes: tx.notes,
        status: tx.approvalStatus === 'approved' ? 'approved' : (tx.approvalStatus === 'rejected' ? 'rejected' : 'pending'),
        adminApproved: tx.approvalStatus === 'approved',
        attachmentData: tx.attachmentData,
        attachmentName: tx.attachmentName,
        attachmentType: tx.attachmentType,
        driveFileId: tx.driveFileId,
        driveFileUrl: tx.driveFileUrl,
        driveWebViewLink: tx.driveWebViewLink,
        driveMonthFolderUrl: tx.driveMonthFolderUrl,
        submittedByBranchManager: true,
        isDirectToAdmin: true
      }, isExpense ? 'expense' : 'income');
    }
  });

  // تسوية حالة السلف والبصمات المعتمدة
  const reconciled = list.map((r) => {
    if (!r) return r;
    const isLoanType = r.type === 'loan' || r.type === 'meds' || r.type === 'credit_medicine' || r.type === 'advance';
    if (isLoanType) {
      const rIdStr = String(r.id || '');
      const rAmt = parseFloat(r.amount || r.totalAmount) || 0;
      let matchingLoan = loansByIdMap.get(rIdStr) || (r.requestId ? loansByIdMap.get(String(r.requestId)) : null);
      if (!matchingLoan && r.employeeId && rAmt > 0) {
        const empLoans = loansByEmpMap.get(String(r.employeeId)) || [];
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
          const history = (Array.isArray(matchingLoan.paymentsHistory) && matchingLoan.paymentsHistory.length > 0)
            ? matchingLoan.paymentsHistory
            : (Array.isArray(r.paymentsHistory) ? r.paymentsHistory : []);

          return {
            ...r,
            ...matchingLoan,
            status,
            adminApproved: true,
            paidAmount: mPaid,
            paymentsHistory: history
          };
        }
      } else if (parseFloat(r.paidAmount) > 0 || (Array.isArray(r.paymentsHistory) && r.paymentsHistory.length > 0)) {
        const mPaid = parseFloat(r.paidAmount) || 0;
        const totalAmt = parseFloat(r.amount || r.totalAmount) || 0;
        return {
          ...r,
          status: mPaid >= totalAmt && totalAmt > 0 ? 'paid' : 'partial',
          adminApproved: true
        };
      }
    }

    // تسوية البصمات البيومترية التي اعتمدت ورديتها فعلياً
    const isBio = r.type === 'biometric_verification' || r.type === 'تأكيد بصمة الوجه' || r.type === 'تأكيد بصمة اليد' || r.requestType === 'biometric_verification';
    if (isBio && isPendingRequestUnified(r)) {
      const reqDate = r.date || (r.createdAt ? r.createdAt.slice(0, 10) : '');
      const actionType = r.targetAction || r.actionType;
      const empShifts = approvedShiftsByEmpDateMap.get(`${r.employeeId}_${reqDate}`) ||
        (r.employeeCode ? approvedShiftsByEmpDateMap.get(`${r.employeeCode}_${reqDate}`) : null) ||
        [];
      if (empShifts.some((s) => s.id === r.shiftId || (actionType === 'shift_end' && s.timeOut) || (actionType === 'shift_start' && s.timeIn))) {
        return { ...r, status: 'approved', adminApproved: true };
      }
    }

    return r;
  }).filter((r) => {
    if (!r || !r.id) return false;
    if (isRequestIdDeleted(String(r.id), r, deletedIdsSet)) return false;
    if (isBranch) {
      if (!shouldShowRequestToBranch(r, state)) return false;
      const reqBranchId = r.branchId || (state.employees || []).find((e) => String(e.id) === String(r.employeeId))?.branchId;
      return (reqBranchId && String(reqBranchId) === cIdStr) || (r.employeeId && branchEmpIdSet.has(String(r.employeeId))) || (r.employeeCode && branchEmpIdSet.has(String(r.employeeCode)));
    }
    return true;
  });

  const isHiddenFromAdmin = (r) => Boolean(r && (r.hiddenFromAdmin || adminHiddenSet.has(String(r.id || ''))));
  const hiddenAdminCount = isBranch ? 0 : reconciled.filter(isHiddenFromAdmin).length;

  const visibleRequests = isBranch
    ? reconciled
    : reconciled.filter((r) => (includeAdminHidden ? true : !isHiddenFromAdmin(r)));

  const pendingRequests = visibleRequests.filter((r) => {
    if (!isPendingRequestUnified(r)) return false;
    if (isBranch) {
      if (r.submittedByBranchManager || r.createdRole === 'branch' || r.createdRole === 'branch_manager') return false;
      if (r.branchApproved || r.branchApprovalStatus === 'approved' || r.branchApprovalStatus === 'rejected') return false;
      if (r.status === 'pending_admin') return false;
      return r.status === 'pending' || !r.status;
    }
    return true;
  });

  return {
    allRequests: reconciled,
    visibleRequests,
    pendingRequests,
    hiddenAdminCount,
    deletedIdsSet,
    adminHiddenSet
  };
}

