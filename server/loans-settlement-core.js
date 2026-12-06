/**
 * server/loans-settlement-core.js
 * المحرك المركزي الموحّد والنقي لإدارة واحتساب ومعاينة وتسوية السلف والأقساط الشهرية
 * مشترك بين السيرفر (payroll-loans-daemon.js) والواجهة (src/utils/loansEngine.js)
 * لضمان تطابق الحسابات بنسبة 100% ومنع الإغلاق المبكر للدورات النشطة ومعالجة السلف بأثر رجعي.
 */

const CAIRO_TIMEZONE = 'Africa/Cairo';

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

const LOAN_RECORD_TYPES = new Set(['loan', 'advance', 'meds', 'credit_medicine', 'medication', 'monthly', 'installment']);

function getActiveRevertedPaymentIds(loan) {
  const revertedMap = new Map();
  const logs = Array.isArray(loan?.deferralsLog) ? loan.deferralsLog : [];
  for (const d of logs) {
    if (!d || typeof d !== 'object') continue;
    const dMs = new Date(d.deferredAt || d.createdAt || 0).getTime() || 0;
    if (d.revertedAutoPaymentId) {
      const rid = String(d.revertedAutoPaymentId);
      const prev = revertedMap.get(rid) || 0;
      if (dMs >= prev) revertedMap.set(rid, dMs);
    }
  }
  if (revertedMap.size === 0) return new Set();
  for (const d of logs) {
    if (!d || typeof d !== 'object' || !d.toMonth) continue;
    const dMs = new Date(d.deferredAt || d.createdAt || 0).getTime() || 0;
    const loanIdStr = String(loan?.id || '');
    const candidatePayId = loanIdStr ? `pay_auto_${d.toMonth}_${loanIdStr}` : '';
    if (candidatePayId && revertedMap.has(candidatePayId) && dMs > revertedMap.get(candidatePayId)) {
      revertedMap.delete(candidatePayId);
    }
  }
  return new Set(revertedMap.keys());
}

function resolveUnifiedArchiveFields(baseItem, overlayItem) {
  const aHas = baseItem && baseItem.adminArchivedFromList !== undefined;
  const bHas = overlayItem && overlayItem.adminArchivedFromList !== undefined;
  if (!aHas && !bHas) return {};
  if (bHas && !aHas) {
    return {
      adminArchivedFromList: overlayItem.adminArchivedFromList,
      ...(overlayItem.adminArchivedAt !== undefined ? { adminArchivedAt: overlayItem.adminArchivedAt } : {}),
      ...(overlayItem.adminArchivedBy !== undefined ? { adminArchivedBy: overlayItem.adminArchivedBy } : {}),
      ...(overlayItem.adminArchiveReason !== undefined ? { adminArchiveReason: overlayItem.adminArchiveReason } : {}),
      ...(overlayItem.adminUnarchivedAt !== undefined ? { adminUnarchivedAt: overlayItem.adminUnarchivedAt } : {}),
      ...(overlayItem.adminUnarchivedBy !== undefined ? { adminUnarchivedBy: overlayItem.adminUnarchivedBy } : {}),
      decisionRevision: Math.max(Number(baseItem?.decisionRevision) || 0, Number(overlayItem?.decisionRevision) || 0),
      decisionUpdatedAt: overlayItem.decisionUpdatedAt || baseItem?.decisionUpdatedAt || null
    };
  }
  if (aHas && !bHas) {
    return {
      adminArchivedFromList: baseItem.adminArchivedFromList,
      ...(baseItem.adminArchivedAt !== undefined ? { adminArchivedAt: baseItem.adminArchivedAt } : {}),
      ...(baseItem.adminArchivedBy !== undefined ? { adminArchivedBy: baseItem.adminArchivedBy } : {}),
      ...(baseItem.adminArchiveReason !== undefined ? { adminArchiveReason: baseItem.adminArchiveReason } : {}),
      ...(baseItem.adminUnarchivedAt !== undefined ? { adminUnarchivedAt: baseItem.adminUnarchivedAt } : {}),
      ...(baseItem.adminUnarchivedBy !== undefined ? { adminUnarchivedBy: baseItem.adminUnarchivedBy } : {}),
      decisionRevision: Math.max(Number(baseItem?.decisionRevision) || 0, Number(overlayItem?.decisionRevision) || 0),
      decisionUpdatedAt: baseItem.decisionUpdatedAt || overlayItem?.decisionUpdatedAt || null
    };
  }
  const aRev = Number(baseItem.decisionRevision) || 0;
  const bRev = Number(overlayItem.decisionRevision) || 0;
  let winner = overlayItem;
  if (aRev !== bRev) {
    winner = aRev > bRev ? baseItem : overlayItem;
  } else {
    const aMs = new Date(baseItem.adminUnarchivedAt || baseItem.adminArchivedAt || baseItem.decisionUpdatedAt || baseItem.updatedAt || 0).getTime() || 0;
    const bMs = new Date(overlayItem.adminUnarchivedAt || overlayItem.adminArchivedAt || overlayItem.decisionUpdatedAt || overlayItem.updatedAt || 0).getTime() || 0;
    winner = aMs > bMs ? baseItem : overlayItem;
  }
  return {
    adminArchivedFromList: winner.adminArchivedFromList,
    ...(winner.adminArchivedAt !== undefined ? { adminArchivedAt: winner.adminArchivedAt } : {}),
    ...(winner.adminArchivedBy !== undefined ? { adminArchivedBy: winner.adminArchivedBy } : {}),
    ...(winner.adminArchiveReason !== undefined ? { adminArchiveReason: winner.adminArchiveReason } : {}),
    ...(winner.adminUnarchivedAt !== undefined ? { adminUnarchivedAt: winner.adminUnarchivedAt } : {}),
    ...(winner.adminUnarchivedBy !== undefined ? { adminUnarchivedBy: winner.adminUnarchivedBy } : {}),
    decisionRevision: Math.max(aRev, bRev),
    decisionUpdatedAt: winner.decisionUpdatedAt || baseItem.decisionUpdatedAt || overlayItem.decisionUpdatedAt || null
  };
}

function computePureRecordRemaining(rec, normalizeFn = null, orgSettings = {}) {
  if (!rec || typeof rec !== 'object') return 0;
  const total = round2(parseFloat(rec.totalAmount || rec.amount) || 0);
  if (total <= 0) return 0;
  if (typeof normalizeFn === 'function') {
    const norm = normalizeFn(rec, orgSettings);
    return Math.max(0, round2(total - (norm?.totalPaid || 0)));
  }
  const revertedIds = getActiveRevertedPaymentIds(rec);
  const rawHistory = (Array.isArray(rec.paymentsHistory) && rec.paymentsHistory.length > 0)
    ? rec.paymentsHistory
    : (rec.payments || rec.paidHistory || []);
  const cleanHistory = rawHistory.filter((p) => p && (!p.id || !revertedIds.has(String(p.id))));
  const histSum = round2(cleanHistory.reduce((s, p) => s + (parseFloat(p?.amount) || 0), 0));
  const rawPaid = round2(parseFloat(rec.paidAmount) || 0);
  const hadRevertedStripped = rawHistory.length > cleanHistory.length;
  const effectivePaid = cleanHistory.length > 0
    ? Math.min(total, histSum)
    : (hadRevertedStripped ? 0 : Math.min(total, rawPaid));
  return Math.max(0, round2(total - effectivePaid));
}

function archiveSettledEmployeeLoansInternal(records = [], options = {}, normalizeFn = null) {
  const {
    employeeId = null,
    loanIds = null,
    archived = true,
    actorName = 'الإدارة العليا',
    reason = '',
    nowIso = new Date().toISOString(),
    orgSettings = {},
    onlyLoanTypes = false,
    skipBalanceCheck = false
  } = options;

  const list = Array.isArray(records) ? records : [];
  const rawLoanIds = Array.isArray(loanIds)
    ? loanIds
    : (loanIds instanceof Set ? Array.from(loanIds) : (loanIds ? [loanIds] : []));
  const targetIdSet = new Set();
  for (const raw of rawLoanIds) {
    if (raw === null || raw === undefined) continue;
    const s = String(raw).trim();
    if (!s) continue;
    targetIdSet.add(s);
    const stripped = s.replace(/^(loan_|req_|medreq_)/, '');
    if (stripped) targetIdSet.add(stripped);
  }
  const empTarget = (employeeId !== null && employeeId !== undefined && String(employeeId).trim() !== '')
    ? String(employeeId).trim()
    : null;

  if (targetIdSet.size === 0 && !empTarget) {
    return { updatedRecords: [...list], affectedIds: [], archivedCount: 0 };
  }

  const isTargetRecord = (rec) => {
    if (!rec || typeof rec !== 'object') return false;
    if (rec._isDeleted || rec.isDeleted || rec.status === 'deleted') return false;
    const statusNorm = String(rec.status || '').toLowerCase().trim();
    if (statusNorm === 'rejected' || statusNorm === 'cancelled' || rec.isCancelled) return false;

    const rawType = String(rec.type || rec.requestType || '').toLowerCase().trim();
    const isExplicitLoanType = LOAN_RECORD_TYPES.has(rawType);
    if (onlyLoanTypes && !isExplicitLoanType) return false;
    if (rawType && !isExplicitLoanType) return false;

    if (onlyLoanTypes && targetIdSet.size === 0) {
      const isApproved = statusNorm === 'approved' || statusNorm === 'partial' || statusNorm === 'paid' || Boolean(rec.adminApproved);
      if (!isApproved) return false;
    }

    if (targetIdSet.size > 0) {
      const rId = rec.id !== undefined && rec.id !== null ? String(rec.id).trim() : '';
      const rReqId = rec.requestId !== undefined && rec.requestId !== null ? String(rec.requestId).trim() : '';
      const rIdStripped = rId.replace(/^(loan_|req_|medreq_)/, '');
      const rReqIdStripped = rReqId.replace(/^(loan_|req_|medreq_)/, '');
      const idMatched = (rId && (targetIdSet.has(rId) || targetIdSet.has(rIdStripped))) ||
        (rReqId && (targetIdSet.has(rReqId) || targetIdSet.has(rReqIdStripped)));
      if (!idMatched) return false;
      if (empTarget) {
        const recEmpId = String(rec.employeeId || '').trim();
        const recEmpCode = String(rec.employeeCode || '').trim();
        if (recEmpId !== empTarget && recEmpCode !== empTarget) return false;
      }
      return true;
    }

    const recEmpId = String(rec.employeeId || '').trim();
    const recEmpCode = String(rec.employeeCode || '').trim();
    return recEmpId === empTarget || (Boolean(recEmpCode) && recEmpCode === empTarget);
  };

  const matchedIndexes = [];
  for (let i = 0; i < list.length; i++) {
    if (isTargetRecord(list[i])) {
      matchedIndexes.push(i);
    }
  }

  if (archived === true && !skipBalanceCheck) {
    for (const idx of matchedIndexes) {
      const remaining = computePureRecordRemaining(list[idx], normalizeFn, orgSettings);
      if (remaining > 0.01) {
        throw Object.assign(
          new Error('لا يمكن إزالة أو أرشفة سلفة ما زال بها رصيد متبقٍ غير مسدد.'),
          { statusCode: 400 }
        );
      }
    }
  }

  const matchedSet = new Set(matchedIndexes);
  const affectedIds = [];
  const updatedRecords = list.map((rec, idx) => {
    if (!matchedSet.has(idx)) return rec;
    if (rec.id !== undefined && rec.id !== null) {
      affectedIds.push(String(rec.id));
    }
    const nextRev = (Number(rec.decisionRevision) || 0) + 1;
    if (archived === false) {
      return {
        ...rec,
        adminArchivedFromList: false,
        adminUnarchivedAt: nowIso,
        adminUnarchivedBy: actorName,
        decisionRevision: nextRev,
        decisionUpdatedAt: nowIso,
        updatedAt: nowIso
      };
    }
    return {
      ...rec,
      adminArchivedFromList: true,
      adminArchivedAt: nowIso,
      adminArchivedBy: actorName,
      adminArchiveReason: String(reason || '').trim(),
      decisionRevision: nextRev,
      decisionUpdatedAt: nowIso,
      updatedAt: nowIso
    };
  });

  return {
    updatedRecords,
    affectedIds,
    archivedCount: matchedIndexes.length
  };
}

export function archiveSettledEmployeeLoans(records = [], options = {}) {
  return archiveSettledEmployeeLoansInternal(records, options, null);
}

export function isCycleFrozen(monthStr, orgSettings = {}) {
  if (!monthStr || !orgSettings || typeof orgSettings !== 'object') return false;
  const entry = orgSettings?.payrollPeriodFrozen?.[String(monthStr).slice(0, 7)];
  return Boolean(entry && (entry.isFrozen === true || entry.frozen === true));
}

export function getCairoParts(dateInput = new Date()) {
  const d = dateInput instanceof Date && !isNaN(dateInput.getTime())
    ? dateInput
    : (typeof dateInput === 'number' || typeof dateInput === 'string' ? new Date(dateInput) : new Date());
  const safeDate = isNaN(d.getTime()) ? new Date() : d;

  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone: CAIRO_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  });
  const parts = formatter.formatToParts(safeDate);
  const p = {};
  for (const part of parts) {
    p[part.type] = part.value;
  }
  const hour = p.hour === '24' ? '00' : (p.hour || '00');
  const dateStr = `${p.year}-${p.month}-${p.day}`;
  const timeStr = `${hour}:${p.minute}`;
  const timeWithSeconds = `${hour}:${p.minute}:${p.second}`;

  return {
    year: Number(p.year),
    month: Number(p.month),
    day: Number(p.day),
    hour,
    minute: p.minute,
    second: p.second,
    date: dateStr,
    time: timeStr,
    timeWithSeconds,
    dateTime: `${dateStr} ${timeWithSeconds}`
  };
}

export function addMonthsToMonthStr(monthStr, deltaMonths) {
  if (!monthStr || typeof monthStr !== 'string' || monthStr.length < 7) return '';
  const [yStr, mStr] = monthStr.slice(0, 7).split('-');
  let y = parseInt(yStr, 10);
  let m = parseInt(mStr, 10);
  if (isNaN(y) || isNaN(m)) return '';
  const totalMonths = y * 12 + (m - 1) + deltaMonths;
  const nextY = Math.floor(totalMonths / 12);
  const nextM = ((totalMonths % 12) + 12) % 12 + 1;
  return `${nextY}-${String(nextM).padStart(2, '0')}`;
}

export function getMonthDiff(startMonthStr, targetMonthStr) {
  if (!startMonthStr || !targetMonthStr) return 0;
  const [y1, m1] = String(startMonthStr).slice(0, 7).split('-').map(Number);
  const [y2, m2] = String(targetMonthStr).slice(0, 7).split('-').map(Number);
  if (isNaN(y1) || isNaN(m1) || isNaN(y2) || isNaN(m2)) return 0;
  return (y2 - y1) * 12 + (m2 - m1);
}

export function isAutoPayrollPayment(p, targetMonth = null, orgSettings = {}, getPayrollMonthForDateFn = null) {
  if (!p || typeof p !== 'object') return false;
  const idStr = p.id ? String(p.id) : '';
  const isAutoType = p.type === 'payroll_auto' || p.type === 'auto_payroll' ||
    idStr.startsWith('pay_auto_') || idStr.startsWith('auto_pay_');
  if (!isAutoType) return false;
  if (!targetMonth) return true;
  if (p.month === targetMonth) return true;
  if (idStr.startsWith(`pay_auto_${targetMonth}`) || idStr.startsWith(`auto_pay_${targetMonth}`)) return true;
  if (p.date && typeof getPayrollMonthForDateFn === 'function' && getPayrollMonthForDateFn(p.date, orgSettings) === targetMonth) return true;
  if (p.note && String(p.note).includes(targetMonth)) return true;
  return false;
}

/**
 * إنشاء محرك السلف والأقساط الموحد بناءً على محولات الفترات والوقت للبيئة (سيرفر أو واجهة)
 */
export function createLoansEngine(adapters = {}) {
  const {
    getCycleDateRange,
    getPayrollMonthForDate,
    getActivePayrollMonth,
    getNowDate = () => new Date(),
    getTodayStr = () => getCairoParts(getNowDate()).date
  } = adapters;

  if (typeof getCycleDateRange !== 'function' || typeof getPayrollMonthForDate !== 'function' || typeof getActivePayrollMonth !== 'function') {
    throw new Error('createLoansEngine requires getCycleDateRange, getPayrollMonthForDate, and getActivePayrollMonth adapters.');
  }

  function isCycleEnded(monthStr, orgSettings = {}, refDate = null) {
    if (!monthStr || typeof monthStr !== 'string' || monthStr.length < 7) return false;
    const cycleRange = getCycleDateRange(monthStr, orgSettings);
    if (!cycleRange?.endDate) return false;

    const nowDate = refDate instanceof Date && !isNaN(refDate.getTime()) ? refDate : getNowDate();
    const cairoNow = getCairoParts(nowDate);
    const rawEndTime = orgSettings?.payrollPayoutEndTime;
    const effectiveEndTime = (!rawEndTime || rawEndTime === '00:00' || rawEndTime === '0:00') ? '23:59' : String(rawEndTime).slice(0, 5);

    if (cairoNow.date > cycleRange.endDate) return true;
    if (cairoNow.date < cycleRange.endDate) return false;
    return cairoNow.time >= effectiveEndTime;
  }

  function getEmployeeUnifiedLoans(empId, state = {}) {
    if (!empId) return [];
    const empIdStr = String(empId).trim();
    const partition = state?._payrollPartition?._isPayrollPartition ? state._payrollPartition : null;
    if (partition && partition.unifiedLoansMemo?.has(empIdStr)) {
      return partition.unifiedLoansMemo.get(empIdStr);
    }

    const orgSettings = state.orgSettings || {};
    const deletedSet = partition ? partition.deletedIdsSet : new Set((state._deletedIds || []).map(String));

    const isNotDeleted = (item) => {
      if (!item) return false;
      const idStr = String(item.id || '');
      const rawId = idStr.replace(/^(loan_|req_|medreq_)/, '');
      if (deletedSet.has(idStr) || (rawId && deletedSet.has(rawId))) return false;
      if (item._isDeleted || item.isDeleted || item.status === 'deleted') return false;
      if (item.status === 'rejected' || item.status === 'cancelled' || item.isCancelled) return false;
      return true;
    };

    const isEmpMatch = (item) => {
      if (!item) return false;
      const itemId = String(item.employeeId || '').trim();
      const itemCode = String(item.employeeCode || '').trim();
      return itemId === empIdStr || (itemCode && itemCode === empIdStr);
    };

    const isApprovedStatus = (status, adminApproved) => {
      return status === 'approved' || status === 'partial' || status === 'paid' || Boolean(adminApproved);
    };

    const isLoanType = (type) => {
      const norm = String(type || '').toLowerCase();
      return norm === 'loan' || norm === 'advance' || norm === 'meds' || norm === 'credit_medicine' || norm === 'medication';
    };

    const loanMap = new Map();
    const reqsSource = partition ? (partition.reqBucketsByEmp.get(empIdStr)?.loanReqs || []) : (state.requests || []);
    const loansSource = partition ? (partition.loansByEmp.get(empIdStr) || []) : (state.loans || []);

    reqsSource
      .filter((r) => isNotDeleted(r) && isEmpMatch(r) && isLoanType(r.type || r.requestType) && isApprovedStatus(r.status, r.adminApproved))
      .forEach((r) => {
        loanMap.set(String(r.id), { ...r });
      });

    loansSource
      .filter((l) => isNotDeleted(l) && isEmpMatch(l) && isApprovedStatus(l.status, l.adminApproved))
      .forEach((l) => {
        const key = String(l.id);
        const existing = loanMap.get(key) || (l.requestId ? loanMap.get(String(l.requestId)) : null);
        if (l.requestId && loanMap.has(String(l.requestId)) && String(l.requestId) !== key) {
          loanMap.delete(String(l.requestId));
        }
        const resolvedHistory = (Array.isArray(l.paymentsHistory) && l.paymentsHistory.length > 0)
          ? l.paymentsHistory
          : (Array.isArray(existing?.paymentsHistory) && existing.paymentsHistory.length > 0
            ? existing.paymentsHistory
            : (l.payments || l.paidHistory || existing?.payments || existing?.paidHistory || []));
        const archiveFields = resolveUnifiedArchiveFields(existing, l);
        loanMap.set(key, {
          ...(existing || {}),
          ...l,
          ...archiveFields,
          paymentsHistory: resolvedHistory
        });
      });

    const unified = Array.from(loanMap.values()).map((l) => {
      const totalAmount = parseFloat(l.amount || l.totalAmount) || 0;
      const rawType = String(l.type || l.requestType || '').toLowerCase();
      const isMeds = rawType === 'meds' || rawType === 'credit_medicine' || rawType === 'medication';
      const monthsCount = Math.max(1, parseInt(l.monthsCount || l.installmentsCount || l.installmentMonths, 10) || 1);
      const rawMonthly = parseFloat(l.monthlyDeduction || l.installmentAmount || l.monthlyAmount) || 0;
      const isInstallment = l.loanType === 'installment' || l.loanType === 'installments' || monthsCount > 1 || (
        rawMonthly > 0 && rawMonthly < totalAmount
      );

      const monthlyDeduction = rawMonthly > 0
        ? rawMonthly
        : (isInstallment ? Math.ceil(totalAmount / monthsCount) : totalAmount);

      const history = (l.paymentsHistory && l.paymentsHistory.length > 0)
        ? l.paymentsHistory
        : (l.payments || l.paidHistory || []);

      const historySum = history.reduce((sum, p) => sum + (parseFloat(p?.amount) || 0), 0);
      const rawPaid = parseFloat(l.paidAmount) || 0;
      const paidAmount = totalAmount > 0
        ? Math.min(totalAmount, history.length > 0 ? historySum : rawPaid)
        : (history.length > 0 ? historySum : rawPaid);

      const loanDate = l.date || (l.createdAt ? String(l.createdAt).slice(0, 10) : getTodayStr());
      const explicitDueMonth = l.dueMonth || l.firstInstallmentMonth || l.startMonth || null;
      const dueMonth = explicitDueMonth || getPayrollMonthForDate(loanDate, orgSettings);
      const firstInstallmentMonth = l.firstInstallmentMonth || (isInstallment ? dueMonth : null);
      const startMonth = dueMonth;

      return {
        ...l,
        id: l.id,
        employeeId: l.employeeId,
        branchId: l.branchId,
        type: isMeds ? 'meds' : 'loan',
        loanType: isInstallment ? 'installment' : 'monthly',
        isInstallment,
        amount: totalAmount,
        totalAmount,
        paidAmount,
        remainingAmount: Math.max(0, totalAmount - paidAmount),
        monthsCount: isInstallment ? monthsCount : 1,
        monthlyDeduction,
        paymentsHistory: history,
        date: loanDate,
        dueMonth,
        firstInstallmentMonth,
        startMonth,
        installmentSchedule: Array.isArray(l.installmentSchedule) ? l.installmentSchedule : null,
        deferralsLog: Array.isArray(l.deferralsLog) ? l.deferralsLog : [],
        scheduleUpdatedAt: l.scheduleUpdatedAt || null,
        adminArchivedFromList: l.adminArchivedFromList === true ? true : (l.adminArchivedFromList === false ? false : false),
        adminArchivedAt: l.adminArchivedAt || null,
        adminArchivedBy: l.adminArchivedBy || null,
        adminArchiveReason: l.adminArchiveReason || '',
        adminUnarchivedAt: l.adminUnarchivedAt || null,
        adminUnarchivedBy: l.adminUnarchivedBy || null,
        decisionRevision: Number(l.decisionRevision) || 0,
        decisionUpdatedAt: l.decisionUpdatedAt || null,
        status: (paidAmount >= totalAmount && totalAmount > 0) || l.status === 'paid'
          ? 'paid'
          : (paidAmount > 0 ? 'partial' : (l.status || 'approved'))
      };
    });

    if (partition && partition.unifiedLoansMemo) {
      partition.unifiedLoansMemo.set(empIdStr, unified);
    }
    return unified;
  }

  function buildBaseSchedule(total, isInstallment, monthsCount, monthlyDeduction, startMonth) {
    if (!isInstallment || monthsCount <= 1) {
      return [{
        installmentNumber: 1,
        originalMonth: startMonth,
        dueMonth: startMonth,
        amount: round2(total),
        paidAmount: 0,
        manualPaidAmount: 0,
        status: 'scheduled'
      }];
    }
    const schedule = [];
    let rem = round2(total);
    for (let i = 0; i < monthsCount; i++) {
      const m = addMonthsToMonthStr(startMonth, i);
      const amt = (i === monthsCount - 1) ? Math.max(0, rem) : Math.min(rem, round2(monthlyDeduction));
      rem = Math.max(0, round2(rem - amt));
      schedule.push({
        installmentNumber: i + 1,
        originalMonth: m,
        dueMonth: m,
        amount: amt,
        paidAmount: 0,
        manualPaidAmount: 0,
        status: 'scheduled'
      });
    }
    return schedule;
  }

  function allocateAmountAcrossSchedule(schedule, amountToApply, options = {}) {
    const {
      targetMonth = null,
      mode = 'tail',
      isManual = true,
      paymentId = null
    } = options;
    let remPay = round2(amountToApply);
    if (remPay <= 0 || !Array.isArray(schedule) || schedule.length === 0) return;

    const addPaidToEntry = (entry, amt) => {
      if (!entry || amt <= 0) return;
      const prevPaid = round2(entry.paidAmount || 0);
      const nextPaid = Math.min(round2(entry.amount), round2(prevPaid + amt));
      entry.paidAmount = nextPaid;
      if (isManual) {
        entry.manualPaidAmount = round2((entry.manualPaidAmount || 0) + amt);
      }
      if (paymentId) entry.paymentId = paymentId;
      entry.status = nextPaid >= round2(entry.amount) - 0.005 ? 'paid' : (nextPaid > 0 ? 'partial' : 'scheduled');
    };

    let targetIdx = -1;
    if (targetMonth) {
      targetIdx = schedule.findIndex((e) => e.dueMonth === targetMonth && round2(e.amount - (e.paidAmount || 0)) > 0.005);
    }
    if (targetIdx < 0) {
      targetIdx = schedule.findIndex((e) => round2(e.amount - (e.paidAmount || 0)) > 0.005);
    }

    if (mode === 'fifo') {
      const startOrder = targetIdx >= 0
        ? [
            ...schedule.slice(targetIdx),
            ...schedule.slice(0, targetIdx)
          ]
        : schedule;
      for (const entry of startOrder) {
        if (remPay <= 0.005) break;
        const due = Math.max(0, round2(entry.amount - (entry.paidAmount || 0)));
        if (due <= 0.005) continue;
        const take = Math.min(due, remPay);
        addPaidToEntry(entry, take);
        remPay = round2(remPay - take);
      }
      return;
    }

    // Tail mode: cover targetMonth entry up to its due amount first, then deduct remainder from tail backward
    if (targetIdx >= 0) {
      const tEntry = schedule[targetIdx];
      const tDue = Math.max(0, round2(tEntry.amount - (tEntry.paidAmount || 0)));
      if (tDue > 0.005) {
        const take = Math.min(tDue, remPay);
        addPaidToEntry(tEntry, take);
        remPay = round2(remPay - take);
      }
    }
    for (let i = schedule.length - 1; i >= 0 && remPay > 0.005; i--) {
      const entry = schedule[i];
      const due = Math.max(0, round2(entry.amount - (entry.paidAmount || 0)));
      if (due <= 0.005) continue;
      const take = Math.min(due, remPay);
      addPaidToEntry(entry, take);
      remPay = round2(remPay - take);
    }
  }

  function applyPaymentsHistoryToSchedule(schedule, autoPayments, manualPayments, orgSettings, loan, hadRevertedStripped = false) {
    for (const p of autoPayments) {
      const pMonth = p.month || (p.date ? getPayrollMonthForDate(p.date, orgSettings) : '');
      const amt = parseFloat(p.amount) || 0;
      if (amt <= 0) continue;
      const match = schedule.find((e) => e.dueMonth === pMonth && round2(e.amount - e.paidAmount) > 0.005)
        || schedule.find((e) => round2(e.amount - e.paidAmount) > 0.005);
      if (match) {
        match.paidAmount = Math.min(match.amount, round2(match.paidAmount + amt));
        match.status = match.paidAmount >= match.amount - 0.005 ? 'paid' : 'partial';
        if (p.id) match.paymentId = String(p.id);
      }
    }
    for (const p of manualPayments) {
      const amt = parseFloat(p.amount) || 0;
      if (amt <= 0) continue;
      const pMonth = p.targetMonth || p.month || (p.date ? getPayrollMonthForDate(p.date, orgSettings) : '');
      const mode = p.allocationMode === 'fifo' ? 'fifo' : 'tail';
      allocateAmountAcrossSchedule(schedule, amt, { targetMonth: pMonth, mode, isManual: true, paymentId: p.id ? String(p.id) : null });
    }
    if (!hadRevertedStripped && autoPayments.length === 0 && manualPayments.length === 0 && (parseFloat(loan?.paidAmount) || 0) > 0) {
      allocateAmountAcrossSchedule(schedule, parseFloat(loan.paidAmount) || 0, { mode: 'fifo', isManual: false });
    }
  }

  function normalizeLoanSchedule(loan, orgSettings = {}) {
    if (!loan || typeof loan !== 'object') {
      return { schedule: [], dueMonth: '', firstInstallmentMonth: null, startMonth: '' };
    }
    const total = parseFloat(loan.totalAmount || loan.amount) || 0;
    const monthsCount = Math.max(1, parseInt(loan.monthsCount || loan.installmentsCount || loan.installmentMonths, 10) || 1);
    const rawMonthly = parseFloat(loan.monthlyDeduction || loan.installmentAmount || loan.monthlyAmount) || 0;
    const isInstallment = loan.loanType === 'installment' || loan.loanType === 'installments' || monthsCount > 1 || (
      rawMonthly > 0 && rawMonthly < total
    );
    const monthlyDeduction = rawMonthly > 0
      ? rawMonthly
      : (isInstallment ? Math.ceil(total / monthsCount) : total);
    const loanDate = loan.date || (loan.createdAt ? String(loan.createdAt).slice(0, 10) : getTodayStr());
    const dueMonth = loan.dueMonth || loan.firstInstallmentMonth || loan.startMonth || getPayrollMonthForDate(loanDate, orgSettings);
    const firstInstallmentMonth = isInstallment ? (loan.firstInstallmentMonth || dueMonth) : null;
    const revertedIds = getActiveRevertedPaymentIds(loan);
    const rawHistory = (Array.isArray(loan.paymentsHistory) && loan.paymentsHistory.length > 0)
      ? loan.paymentsHistory
      : (loan.payments || loan.paidHistory || []);
    const history = rawHistory.filter((p) => p && (!p.id || !revertedIds.has(String(p.id))));

    const hasExplicitSchedule = Array.isArray(loan.installmentSchedule) && loan.installmentSchedule.length > 0;
    let schedule = hasExplicitSchedule
      ? loan.installmentSchedule.map((item, idx) => {
          const amt = round2(item.amount ?? monthlyDeduction);
          const itemPayId = item.paymentId ? String(item.paymentId) : null;
          const isItemReverted = Boolean(itemPayId && revertedIds.has(itemPayId));
          const paid = isItemReverted ? 0 : Math.min(amt, round2(item.paidAmount || 0));
          return {
            installmentNumber: parseInt(item.installmentNumber, 10) || (idx + 1),
            originalMonth: item.originalMonth || item.dueMonth || dueMonth,
            dueMonth: item.dueMonth || item.originalMonth || dueMonth,
            amount: amt,
            paidAmount: paid,
            manualPaidAmount: isItemReverted ? 0 : round2(item.manualPaidAmount || 0),
            status: paid >= amt - 0.005 ? 'paid' : (paid > 0 ? 'partial' : (isItemReverted ? 'scheduled' : (item.status === 'paid' ? 'paid' : 'scheduled'))),
            ...(item.deferredFrom ? { deferredFrom: item.deferredFrom } : {}),
            ...(item.deferredAt ? { deferredAt: item.deferredAt } : {}),
            ...(itemPayId && !isItemReverted ? { paymentId: itemPayId } : {})
          };
        })
      : buildBaseSchedule(total, isInstallment, isInstallment ? monthsCount : 1, monthlyDeduction, dueMonth);

    // Reconcile paymentsHistory onto schedule deterministically
    const stampedPaymentIds = new Set(schedule.map((e) => e.paymentId).filter(Boolean).map(String));
    const autoPayments = history.filter((p) => p && isAutoPayrollPayment(p, null, orgSettings, getPayrollMonthForDate));
    const manualPayments = history.filter((p) => p && !isAutoPayrollPayment(p, null, orgSettings, getPayrollMonthForDate));
    const histSum = round2(history.reduce((s, p) => s + (parseFloat(p?.amount) || 0), 0));
    const recordedTotalPaid = round2(schedule.reduce((s, e) => s + (e.paidAmount || 0), 0));
    const hadStalePaidMarker = schedule.some((e) => e.status === 'paid' && (e.paidAmount || 0) <= 0.005);
    const shouldRebuildSchedulePayments = !hasExplicitSchedule || hadStalePaidMarker || (recordedTotalPaid > histSum + 0.01 && (history.length > 0 || rawHistory.length > history.length || (parseFloat(loan.paidAmount) || 0) <= histSum + 0.01));

    if (shouldRebuildSchedulePayments) {
      if (hasExplicitSchedule) {
        schedule = schedule.map((e) => ({
          ...e,
          paidAmount: 0,
          manualPaidAmount: 0,
          status: 'scheduled',
          paymentId: undefined
        }));
      }
      applyPaymentsHistoryToSchedule(schedule, autoPayments, manualPayments, orgSettings, loan, rawHistory.length > history.length);
    } else {
      // Explicit schedule exists: ensure any new auto_payroll / un-stamped payments are reflected
      for (const p of autoPayments) {
        if (p.id && stampedPaymentIds.has(String(p.id))) continue;
        const pMonth = p.month || (p.date ? getPayrollMonthForDate(p.date, orgSettings) : '');
        const amt = parseFloat(p.amount) || 0;
        if (amt <= 0) continue;
        const match = schedule.find((e) => e.dueMonth === pMonth && round2(e.amount - e.paidAmount) > 0.005);
        if (match) {
          match.paidAmount = Math.min(match.amount, round2(match.paidAmount + amt));
          match.status = match.paidAmount >= match.amount - 0.005 ? 'paid' : 'partial';
          if (p.id) match.paymentId = String(p.id);
        }
      }
      // If a legacy caller appended a manual payment directly to paymentsHistory without updating schedule
      const updatedRecordedPaid = round2(schedule.reduce((s, e) => s + (e.paidAmount || 0), 0));
      if (histSum > updatedRecordedPaid + 0.01 && manualPayments.length > 0) {
        const delta = round2(histSum - updatedRecordedPaid);
        const lastManual = manualPayments[manualPayments.length - 1];
        const pMonth = lastManual.targetMonth || lastManual.month || (lastManual.date ? getPayrollMonthForDate(lastManual.date, orgSettings) : '');
        const mode = lastManual.allocationMode === 'fifo' ? 'fifo' : 'tail';
        allocateAmountAcrossSchedule(schedule, delta, { targetMonth: pMonth, mode, isManual: true });
      }
    }

    const totalPaid = round2(schedule.reduce((s, e) => s + (e.paidAmount || 0), 0));
    const effectiveDue = schedule[0]?.dueMonth || dueMonth;
    return {
      schedule,
      dueMonth: effectiveDue,
      firstInstallmentMonth: isInstallment ? effectiveDue : null,
      startMonth: effectiveDue,
      totalPaid
    };
  }

  function computeEmployeeLoanDeductionsForPeriod(empId, targetMonth, state = {}, targetBranchId = null) {
    let effectiveMonth = targetMonth;
    let effectiveState = state;
    if (typeof targetMonth === 'object' && targetMonth !== null && typeof state === 'string') {
      effectiveMonth = state;
      effectiveState = targetMonth;
    }

    const orgSettings = effectiveState?.orgSettings || {};
    const activeMonth = (typeof effectiveMonth === 'string' && effectiveMonth)
      ? effectiveMonth
      : getActivePayrollMonth(orgSettings, getNowDate());
    const cycleRange = getCycleDateRange(activeMonth, orgSettings);

    const unifiedLoans = getEmployeeUnifiedLoans(empId, effectiveState);
    if (unifiedLoans.length === 0) {
      return { totalDeduction: 0, items: [], deferredItems: [], hasLoans: false };
    }

    const partition = effectiveState?._payrollPartition?._isPayrollPartition ? effectiveState._payrollPartition : null;
    const emp = partition
      ? partition.empByKey.get(String(empId))
      : (effectiveState?.employees || []).find((e) => String(e.id) === String(empId) || (e.code && String(e.code) === String(empId)));
    const primaryBranchId = emp?.branchesDetails?.[0]?.branchId || emp?.branchId;

    if (targetBranchId && primaryBranchId && String(targetBranchId) !== String(primaryBranchId)) {
      return { totalDeduction: 0, items: [], deferredItems: [], hasLoans: false };
    }

    const items = [];
    const deferredItems = [];
    let totalDeduction = 0;

    unifiedLoans.forEach((loan) => {
      const total = loan.totalAmount;
      if (total <= 0) return;

      const isInstallment = loan.isInstallment;
      const monthsCount = loan.monthsCount;
      const { schedule, dueMonth: startMonth } = normalizeLoanSchedule(loan, orgSettings);

      const autoPayrollRecord = (loan.paymentsHistory || []).find((p) =>
        isAutoPayrollPayment(p, activeMonth, orgSettings, getPayrollMonthForDate)
      );

      const activeScheduleEntries = schedule.filter((e) => e.dueMonth === activeMonth && round2(e.amount - (e.paidAmount || 0)) > 0.005);

      let deductedThisMonth = 0;
      let previouslyPaid = 0;
      let currentInstallmentNum = 1;
      let matchedEntriesCount = activeScheduleEntries.length;

      if (autoPayrollRecord) {
        deductedThisMonth = parseFloat(autoPayrollRecord.amount) || 0;
        const paymentsBeforeOrManual = (loan.paymentsHistory || []).filter((p) => {
          if (!p || p === autoPayrollRecord) return false;
          const pMonth = p.month || (p.date ? getPayrollMonthForDate(p.date, orgSettings) : '');
          if (!pMonth) return false;
          const mDiff = getMonthDiff(pMonth, activeMonth);
          if (mDiff > 0) return true;
          return mDiff === 0 && !isAutoPayrollPayment(p, null, orgSettings, getPayrollMonthForDate);
        });
        previouslyPaid = paymentsBeforeOrManual.reduce((sum, p) => sum + (parseFloat(p.amount) || 0), 0);
        const matchEntry = schedule.find((e) => e.paymentId === autoPayrollRecord.id || e.dueMonth === activeMonth);
        currentInstallmentNum = isInstallment ? (matchEntry?.installmentNumber || Math.min(monthsCount, Math.max(1, getMonthDiff(startMonth, activeMonth) + 1))) : 1;
      } else if (loan.status !== 'paid' && loan.isPaid !== true && loan.remainingAmount > 0 && activeScheduleEntries.length > 0) {
        deductedThisMonth = round2(activeScheduleEntries.reduce((s, e) => s + Math.max(0, round2(e.amount - (e.paidAmount || 0))), 0));
        deductedThisMonth = Math.min(deductedThisMonth, loan.remainingAmount);
        currentInstallmentNum = activeScheduleEntries[0]?.installmentNumber || 1;
        previouslyPaid = round2(Math.max(0, total - loan.remainingAmount));
      }

      if (deductedThisMonth > 0) {
        const remainingAfter = Math.max(0, round2(total - (previouslyPaid + deductedThisMonth)));
        let typeLabel = '';
        if (loan.type === 'meds') {
          typeLabel = isInstallment
            ? (matchedEntriesCount > 1
              ? `💊 أقساط أدوية آجل مجمعة (${activeScheduleEntries.map((e) => e.installmentNumber).join('، ')}/${monthsCount})`
              : `💊 قسط أدوية آجل (${currentInstallmentNum}/${monthsCount})`)
            : '💊 مشتريات أدوية بالآجل';
        } else {
          typeLabel = isInstallment
            ? (matchedEntriesCount > 1
              ? `💳 أقساط سلفة مجمعة (${activeScheduleEntries.map((e) => e.installmentNumber).join('، ')}/${monthsCount})`
              : `💳 قسط سلفة مقسطة (${currentInstallmentNum}/${monthsCount})`)
            : '💳 سلفة نقدية شهرية';
        }

        items.push({
          id: loan.id,
          loanId: loan.id,
          requestId: loan.requestId || null,
          employeeId: emp?.id || loan.employeeId,
          employeeName: emp?.name || loan.employeeName || 'موظف',
          employeeCode: emp?.code || loan.employeeCode || '',
          branchId: primaryBranchId || loan.branchId || '',
          date: loan.date,
          dueMonth: startMonth,
          startMonth,
          targetMonth: activeMonth,
          type: loan.type,
          loanType: loan.loanType,
          isInstallment,
          currentInstallmentNumber: currentInstallmentNum,
          currentInstallmentNum,
          installmentsCount: monthsCount,
          totalInstallments: isInstallment ? monthsCount : 1,
          typeLabel,
          totalAmount: total,
          paidAmount: previouslyPaid,
          previouslyPaid,
          deductedThisMonth,
          remainingBalance: remainingAfter,
          remainingAfterMonth: remainingAfter,
          alreadySettledInRecord: Boolean(autoPayrollRecord),
          notes: loan.notes || loan.reason || '—'
        });

        totalDeduction += deductedThisMonth;
      } else {
        // Check if this loan had a deferral OUT OF activeMonth to display transparently in payslip & payroll
        const deferralsFromThisMonth = (Array.isArray(loan.deferralsLog) ? loan.deferralsLog : [])
          .filter((d) => d && d.fromMonth === activeMonth && d.toMonth && d.toMonth !== activeMonth);
        if (deferralsFromThisMonth.length > 0) {
          const latestDef = deferralsFromThisMonth[deferralsFromThisMonth.length - 1];
          const deferredLabelBase = loan.type === 'meds'
            ? (isInstallment ? '💊 قسط أدوية آجل' : '💊 مشتريات أدوية بالآجل')
            : (isInstallment ? '💳 قسط سلفة مقسطة' : '💳 سلفة نقدية شهرية');
          deferredItems.push({
            id: `${loan.id}_def_${activeMonth}`,
            loanId: loan.id,
            requestId: loan.requestId || null,
            employeeId: emp?.id || loan.employeeId,
            employeeName: emp?.name || loan.employeeName || 'موظف',
            employeeCode: emp?.code || loan.employeeCode || '',
            branchId: primaryBranchId || loan.branchId || '',
            date: loan.date,
            dueMonth: startMonth,
            startMonth,
            targetMonth: activeMonth,
            type: loan.type,
            loanType: loan.loanType,
            isInstallment,
            currentInstallmentNumber: latestDef.affectedInstallments?.[0] || 1,
            installmentsCount: monthsCount,
            typeLabel: `${deferredLabelBase} (مؤجلة إلى ${latestDef.toMonth})`,
            totalAmount: total,
            paidAmount: loan.paidAmount,
            previouslyPaid: loan.paidAmount,
            deductedThisMonth: 0,
            remainingBalance: loan.remainingAmount,
            isDeferred: true,
            deferredFrom: latestDef.fromMonth,
            deferredTo: latestDef.toMonth,
            deferralReason: latestDef.reason || '',
            notes: loan.notes || loan.reason || '—'
          });
        }
      }
    });

    let cashLoanDeduction = 0;
    let medsDeduction = 0;
    items.forEach((it) => {
      const t = String(it?.type || '').trim().toLowerCase();
      if (t === 'meds' || t === 'credit_medicine' || t === 'medication') {
        medsDeduction += parseFloat(it?.deductedThisMonth) || 0;
      } else {
        cashLoanDeduction += parseFloat(it?.deductedThisMonth) || 0;
      }
    });

    return {
      totalDeduction: round2(totalDeduction),
      cashLoanDeduction: round2(cashLoanDeduction),
      medsDeduction: round2(medsDeduction),
      items,
      deferredItems,
      hasLoans: items.length > 0
    };
  }

  function applyLoanDeferral(loan, options = {}) {
    if (!loan || typeof loan !== 'object') {
      throw new Error('بيانات السلفة غير صالحة للتأجيل.');
    }
    const {
      fromMonth,
      toMonth,
      shiftRemaining = true,
      reason = '',
      actorName = 'الإدارة العليا',
      nowIso = new Date().toISOString(),
      orgSettings = {}
    } = options;

    if (!/^\d{4}-\d{2}$/.test(String(fromMonth || '')) || !/^\d{4}-\d{2}$/.test(String(toMonth || ''))) {
      throw new Error('يرجى تحديد شهر التأجيل والشهر المستهدف بصيغة صحيحة (YYYY-MM).');
    }
    if (fromMonth === toMonth) {
      throw new Error('الشهر المستهدف يجب أن يختلف عن الشهر الحالي.');
    }
    if (isCycleFrozen(fromMonth, orgSettings)) {
      throw new Error(`لا يمكن تأجيل سلفة دورة (${fromMonth}) لأن مسير رواتبها مجمد بالفعل. يرجى فك التجميد أولاً.`);
    }
    if (isCycleFrozen(toMonth, orgSettings)) {
      throw new Error(`لا يمكن نقل السلفة إلى دورة (${toMonth}) لأن مسير رواتبها مجمد بالفعل.`);
    }

    const total = parseFloat(loan.totalAmount || loan.amount) || 0;
    const rawHistory = Array.isArray(loan.paymentsHistory) ? [...loan.paymentsHistory] : [];
    let revertedAutoPaymentId = null;
    const nextHistory = [];
    for (const p of rawHistory) {
      if (p && isAutoPayrollPayment(p, fromMonth, orgSettings, getPayrollMonthForDate)) {
        revertedAutoPaymentId = p.id ? String(p.id) : `pay_auto_${fromMonth}_${loan.id}`;
      } else if (p) {
        nextHistory.push(p);
      }
    }

    const preDeferHistSum = round2(nextHistory.reduce((s, p) => s + (parseFloat(p?.amount) || 0), 0));
    const preDeferPaid = total > 0 ? Math.min(total, preDeferHistSum) : preDeferHistSum;
    const loanForNorm = {
      ...loan,
      paymentsHistory: nextHistory,
      paidAmount: preDeferPaid,
      remainingAmount: Math.max(0, round2(total - preDeferPaid)),
      status: preDeferPaid >= total && total > 0 ? 'paid' : (preDeferPaid > 0 ? 'partial' : 'approved'),
      // Force re-evaluation of the reverted month inside explicit schedule
      installmentSchedule: Array.isArray(loan.installmentSchedule)
        ? loan.installmentSchedule.map((entry) => {
            if (revertedAutoPaymentId && (entry.paymentId === revertedAutoPaymentId || entry.dueMonth === fromMonth)) {
              const manualOnly = round2(entry.manualPaidAmount || 0);
              return {
                ...entry,
                paidAmount: manualOnly,
                status: manualOnly >= entry.amount - 0.005 ? 'paid' : (manualOnly > 0 ? 'partial' : 'scheduled'),
                paymentId: undefined
              };
            }
            return entry;
          })
        : null
    };

    const { schedule, dueMonth: oldDueMonth } = normalizeLoanSchedule(loanForNorm, orgSettings);
    const monthsCount = Math.max(1, parseInt(loan.monthsCount || loan.installmentsCount || schedule.length, 10) || 1);
    const isInstallment = loan.loanType === 'installment' || loan.loanType === 'installments' || monthsCount > 1 || schedule.length > 1;

    const targetEntry = schedule.find((e) => e.dueMonth === fromMonth && e.status !== 'paid');
    if (!targetEntry) {
      const paidEntry = schedule.find((e) => e.dueMonth === fromMonth && e.status === 'paid');
      if (paidEntry) {
        throw new Error(`القسط المستحق في شهر (${fromMonth}) مسدد بالفعل ولا يمكن تأجيله.`);
      }
      throw new Error(`لا يوجد قسط أو استحقاق مجدول في شهر (${fromMonth}).`);
    }

    const delta = getMonthDiff(fromMonth, toMonth);
    const affectedInstallments = [];

    if (!isInstallment) {
      targetEntry.deferredFrom = fromMonth;
      targetEntry.dueMonth = toMonth;
      targetEntry.deferredAt = nowIso;
      affectedInstallments.push(1);
    } else if (shiftRemaining !== false) {
      const targetNum = targetEntry.installmentNumber;
      const latestPaidMonth = schedule
        .filter((e) => e.installmentNumber < targetNum && e.status === 'paid')
        .reduce((maxM, e) => (!maxM || e.dueMonth > maxM ? e.dueMonth : maxM), '');

      for (const entry of schedule) {
        if (entry.installmentNumber >= targetNum && entry.status !== 'paid') {
          const nextM = addMonthsToMonthStr(entry.dueMonth, delta);
          if (isCycleFrozen(nextM, orgSettings)) {
            throw new Error(`ترحيل القسط (${entry.installmentNumber}) إلى (${nextM}) مرفوض لأن دورة هذا الشهر مجمدة.`);
          }
          if (latestPaidMonth && nextM <= latestPaidMonth) {
            throw new Error(`لا يمكن ترحيل القسط (${entry.installmentNumber}) إلى (${nextM}) لأنه يتداخل مع قسط مسدد في (${latestPaidMonth}).`);
          }
          entry.deferredFrom = entry.dueMonth;
          entry.dueMonth = nextM;
          entry.deferredAt = nowIso;
          affectedInstallments.push(entry.installmentNumber);
        }
      }
    } else {
      targetEntry.deferredFrom = fromMonth;
      targetEntry.dueMonth = toMonth;
      targetEntry.deferredAt = nowIso;
      affectedInstallments.push(targetEntry.installmentNumber);
    }

    const nextDueMonth = schedule[0]?.dueMonth || toMonth;
    const prevLog = Array.isArray(loan.deferralsLog) ? [...loan.deferralsLog] : [];
    prevLog.push({
      id: `def_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      fromMonth,
      toMonth,
      shiftRemaining: isInstallment ? Boolean(shiftRemaining !== false) : false,
      affectedInstallments,
      revertedAutoPaymentId,
      reason: String(reason || '').trim(),
      actorName,
      createdAt: nowIso
    });

    const nextPaid = preDeferPaid;
    const nextRemaining = Math.max(0, round2(total - nextPaid));
    const isFullyPaid = nextPaid >= total && total > 0;
    const shouldUnarchive = Boolean(loan.adminArchivedFromList) && !isFullyPaid && nextRemaining > 0.01;
    let updatedLoan = {
      ...loan,
      dueMonth: isInstallment ? nextDueMonth : toMonth,
      startMonth: isInstallment ? nextDueMonth : toMonth,
      firstInstallmentMonth: isInstallment ? nextDueMonth : null,
      scheduleSource: 'explicit',
      installmentSchedule: schedule,
      deferralsLog: prevLog,
      paymentsHistory: nextHistory,
      paidAmount: nextPaid,
      remainingAmount: nextRemaining,
      isPaid: isFullyPaid,
      settledAt: isFullyPaid ? (loan.settledAt || nowIso) : null,
      status: isFullyPaid ? 'paid' : (nextPaid > 0 ? 'partial' : 'approved'),
      ...(shouldUnarchive ? {
        adminArchivedFromList: false,
        adminUnarchivedAt: nowIso,
        adminUnarchivedBy: actorName || 'الإدارة العليا'
      } : {}),
      decisionRevision: (Number(loan.decisionRevision) || 0) + 1,
      scheduleUpdatedAt: nowIso,
      decisionUpdatedAt: nowIso,
      updatedAt: nowIso
    };

    // If moved into an already-ended, daemon-settled, unfrozen past cycle, settle target installment cleanly
    let settledNewMonthPayment = null;
    if (
      !isFullyPaid &&
      isCycleEnded(toMonth, orgSettings, getNowDate()) &&
      !isCycleFrozen(toMonth, orgSettings) &&
      orgSettings?.payrollLoanSettlements?.[toMonth]?.settled === true
    ) {
      const dueInTarget = round2(
        schedule
          .filter((e) => e.dueMonth === toMonth && round2(e.amount - (e.paidAmount || 0)) > 0.005)
          .reduce((s, e) => s + round2(e.amount - (e.paidAmount || 0)), 0)
      );
      if (dueInTarget > 0) {
        const cycleRange = getCycleDateRange(toMonth, orgSettings);
        settledNewMonthPayment = buildSettlementPayRecord(
          toMonth,
          String(loan.id),
          {
            deductedThisMonth: dueInTarget,
            isInstallment,
            currentInstallmentNumber: targetEntry.installmentNumber,
            installmentsCount: monthsCount
          },
          cycleRange.endDate || `${toMonth}-25`,
          nowIso
        );
        updatedLoan = applyPayRecordToEntry(updatedLoan, settledNewMonthPayment, toMonth, nowIso, orgSettings);
        updatedLoan.installmentSchedule = updatedLoan.installmentSchedule.map((e) => {
          if (e.dueMonth === toMonth && round2(e.amount - (e.paidAmount || 0)) > 0.005) {
            return { ...e, paidAmount: e.amount, status: 'paid', paymentId: settledNewMonthPayment.id };
          }
          return e;
        });
      }
    }

    return {
      updatedLoan,
      revertedAutoPaymentId,
      settledNewMonthPayment,
      oldDueMonth
    };
  }

  function applyLoanScheduleUpdate(loan, updates = {}) {
    if (!loan || typeof loan !== 'object') {
      throw new Error('بيانات السلفة غير صالحة للتعديل.');
    }
    const {
      date,
      amount,
      loanType,
      monthsCount,
      monthlyDeduction,
      dueMonth: requestedDueMonth,
      firstInstallmentMonth: requestedFirstMonth,
      notes,
      actorName = 'الإدارة العليا',
      nowIso = new Date().toISOString(),
      orgSettings = {}
    } = updates;

    const total = parseFloat(amount ?? loan.amount ?? loan.totalAmount) || 0;
    const isInst = (loanType || loan.loanType) === 'installment';
    const mCount = isInst ? Math.max(1, parseInt(monthsCount ?? loan.monthsCount ?? loan.installmentsCount, 10) || 1) : 1;
    const mDed = isInst ? (parseFloat(monthlyDeduction ?? loan.monthlyDeduction) || Math.ceil(total / mCount)) : total;
    const effDate = date || loan.date || getTodayStr();
    const cycleFromDate = getPayrollMonthForDate(effDate, orgSettings);

    const prevNorm = normalizeLoanSchedule(loan, orgSettings);
    const oldDueMonth = prevNorm.dueMonth;
    const nextDueMonth = requestedDueMonth || requestedFirstMonth || (isInst ? oldDueMonth : cycleFromDate) || cycleFromDate;

    const monthChanged = Boolean(oldDueMonth && nextDueMonth && oldDueMonth !== nextDueMonth);
    if (monthChanged) {
      if (isCycleFrozen(oldDueMonth, orgSettings)) {
        throw new Error(`لا يمكن تعديل موعد سلفة دورة (${oldDueMonth}) لأن مسير رواتبها مجمد بالفعل.`);
      }
      if (isCycleFrozen(nextDueMonth, orgSettings)) {
        throw new Error(`لا يمكن نقل السلفة إلى دورة (${nextDueMonth}) لأن مسير رواتبها مجمد بالفعل.`);
      }
    }

    // Reverse any payroll_auto receipts belonging to unpaid/moved months no longer matching
    const rawHistory = Array.isArray(loan.paymentsHistory) ? [...loan.paymentsHistory] : [];
    const revertedAutoPaymentIds = [];
    const nextHistory = [];
    const newMonthSet = new Set();
    for (let i = 0; i < mCount; i++) {
      newMonthSet.add(addMonthsToMonthStr(nextDueMonth, i));
    }
    for (const p of rawHistory) {
      if (p && isAutoPayrollPayment(p, null, orgSettings, getPayrollMonthForDate)) {
        const pm = p.month || (p.date ? getPayrollMonthForDate(p.date, orgSettings) : '');
        if (monthChanged && pm && !newMonthSet.has(pm)) {
          if (isCycleFrozen(pm, orgSettings)) {
            throw new Error(`لا يمكن تغيير الجدول لأن شهر (${pm}) مسوى ومجمد بالفعل.`);
          }
          revertedAutoPaymentIds.push(p.id ? String(p.id) : `pay_auto_${pm}_${loan.id}`);
          continue;
        }
      }
      if (p) nextHistory.push(p);
    }

    const paidSum = round2(nextHistory.reduce((s, p) => s + (parseFloat(p?.amount) || 0), 0));
    const cappedPaid = total > 0 ? Math.min(total, paidSum) : paidSum;

    // Build updated schedule and preserve paid entries/amounts
    const nextSchedule = buildBaseSchedule(total, isInst, mCount, mDed, nextDueMonth);
    for (const p of nextHistory) {
      const amt = parseFloat(p.amount) || 0;
      if (amt <= 0) continue;
      if (isAutoPayrollPayment(p, null, orgSettings, getPayrollMonthForDate)) {
        const pm = p.month || (p.date ? getPayrollMonthForDate(p.date, orgSettings) : '');
        const match = nextSchedule.find((e) => e.dueMonth === pm && round2(e.amount - e.paidAmount) > 0.005);
        if (match) {
          match.paidAmount = Math.min(match.amount, round2(match.paidAmount + amt));
          match.status = match.paidAmount >= match.amount - 0.005 ? 'paid' : 'partial';
          if (p.id) match.paymentId = String(p.id);
        }
      } else {
        const pm = p.targetMonth || p.month || (p.date ? getPayrollMonthForDate(p.date, orgSettings) : '');
        allocateAmountAcrossSchedule(nextSchedule, amt, {
          targetMonth: pm,
          mode: p.allocationMode === 'fifo' ? 'fifo' : 'tail',
          isManual: true,
          paymentId: p.id ? String(p.id) : null
        });
      }
    }

    const nextLog = Array.isArray(loan.deferralsLog) ? [...loan.deferralsLog] : [];
    if (monthChanged && getMonthDiff(oldDueMonth, nextDueMonth) > 0) {
      nextLog.push({
        id: `def_edit_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        fromMonth: oldDueMonth,
        toMonth: nextDueMonth,
        shiftRemaining: isInst,
        affectedInstallments: nextSchedule.map((e) => e.installmentNumber),
        revertedAutoPaymentId: revertedAutoPaymentIds[0] || null,
        reason: 'تعديل موعد الاستحقاق من بيانات السلفة',
        actorName,
        createdAt: nowIso
      });
    }

    const nextRemaining = Math.max(0, round2(total - cappedPaid));
    const isFullyPaid = cappedPaid >= total && total > 0;
    const shouldUnarchive = Boolean(loan.adminArchivedFromList) && !isFullyPaid && nextRemaining > 0.01;
    const updatedLoan = {
      ...loan,
      date: effDate,
      amount: total,
      totalAmount: total,
      loanType: isInst ? 'installment' : 'monthly',
      isInstallment: isInst,
      monthsCount: mCount,
      installmentsCount: mCount,
      monthlyDeduction: mDed,
      installmentAmount: mDed,
      dueMonth: nextDueMonth,
      firstInstallmentMonth: isInst ? nextDueMonth : null,
      startMonth: nextDueMonth,
      scheduleSource: 'explicit',
      installmentSchedule: nextSchedule,
      deferralsLog: nextLog,
      paymentsHistory: nextHistory,
      paidAmount: cappedPaid,
      remainingAmount: nextRemaining,
      isPaid: isFullyPaid,
      settledAt: isFullyPaid ? (loan.settledAt || nowIso) : null,
      status: isFullyPaid ? 'paid' : (cappedPaid > 0 ? 'partial' : 'approved'),
      ...(shouldUnarchive ? {
        adminArchivedFromList: false,
        adminUnarchivedAt: nowIso,
        adminUnarchivedBy: actorName || 'الإدارة العليا'
      } : {}),
      ...(notes !== undefined ? { notes: String(notes).trim(), reason: String(notes).trim() } : {}),
      decisionRevision: (Number(loan.decisionRevision) || 0) + 1,
      scheduleUpdatedAt: nowIso,
      decisionUpdatedAt: nowIso,
      updatedAt: nowIso
    };

    return { updatedLoan, revertedAutoPaymentIds };
  }

  function previewManualPaymentAllocation(loan, options = {}) {
    const { amount, targetMonth = null, orgSettings = {} } = options;
    const { schedule } = normalizeLoanSchedule(loan, orgSettings);
    const unpaidEntries = schedule.filter((e) => round2(e.amount - (e.paidAmount || 0)) > 0.005);
    const targetEntry = (targetMonth ? unpaidEntries.find((e) => e.dueMonth === targetMonth) : null) || unpaidEntries[0] || null;
    const resolvedTargetMonth = targetEntry?.dueMonth || targetMonth || getActivePayrollMonth(orgSettings, getNowDate());
    const currentMonthDue = targetEntry ? round2(targetEntry.amount - (targetEntry.paidAmount || 0)) : 0;
    const totalRemaining = round2(unpaidEntries.reduce((s, e) => s + round2(e.amount - (e.paidAmount || 0)), 0));
    const payAmt = Math.min(totalRemaining, Math.max(0, parseFloat(amount) || 0));
    const isFullPayoff = totalRemaining > 0 && payAmt >= totalRemaining - 0.01;
    const isOverpayment = !isFullPayoff && payAmt > currentMonthDue + 0.01 && unpaidEntries.length > 1;

    const targetIdx = targetEntry ? schedule.findIndex((e) => e.installmentNumber === targetEntry.installmentNumber) : -1;
    const nextEntryBefore = targetIdx >= 0
      ? schedule.slice(targetIdx + 1).find((e) => round2(e.amount - (e.paidAmount || 0)) > 0.005) || null
      : null;
    const lastEntryBefore = [...schedule].reverse().find((e) => round2(e.amount - (e.paidAmount || 0)) > 0.005) || null;

    const simulateMode = (mode) => {
      const cloned = schedule.map((e) => ({ ...e }));
      allocateAmountAcrossSchedule(cloned, payAmt, { targetMonth: resolvedTargetMonth, mode, isManual: true });
      const nextAfterEntry = nextEntryBefore ? cloned.find((e) => e.installmentNumber === nextEntryBefore.installmentNumber) : null;
      const lastAfterEntry = lastEntryBefore ? cloned.find((e) => e.installmentNumber === lastEntryBefore.installmentNumber) : null;
      return {
        schedule: cloned,
        nextInstallmentMonth: nextAfterEntry?.dueMonth || null,
        nextInstallmentNumber: nextAfterEntry?.installmentNumber || null,
        nextInstallmentAfter: nextAfterEntry ? Math.max(0, round2(nextAfterEntry.amount - (nextAfterEntry.paidAmount || 0))) : 0,
        lastInstallmentMonth: lastAfterEntry?.dueMonth || null,
        lastInstallmentNumber: lastAfterEntry?.installmentNumber || null,
        lastInstallmentAfter: lastAfterEntry ? Math.max(0, round2(lastAfterEntry.amount - (lastAfterEntry.paidAmount || 0))) : 0
      };
    };

    return {
      targetMonth: resolvedTargetMonth,
      currentInstallmentNumber: targetEntry?.installmentNumber || 1,
      currentMonthDue,
      totalRemaining,
      paymentAmount: payAmt,
      isFullPayoff,
      isOverpayment,
      nextInstallmentBefore: nextEntryBefore
        ? {
            installmentNumber: nextEntryBefore.installmentNumber,
            dueMonth: nextEntryBefore.dueMonth,
            remainingDue: Math.max(0, round2(nextEntryBefore.amount - (nextEntryBefore.paidAmount || 0)))
          }
        : null,
      lastInstallmentBefore: lastEntryBefore
        ? {
            installmentNumber: lastEntryBefore.installmentNumber,
            dueMonth: lastEntryBefore.dueMonth,
            remainingDue: Math.max(0, round2(lastEntryBefore.amount - (lastEntryBefore.paidAmount || 0)))
          }
        : null,
      fifoPreview: simulateMode('fifo'),
      tailPreview: simulateMode('tail')
    };
  }

  function applyManualPaymentToSchedule(loan, options = {}) {
    if (!loan || typeof loan !== 'object') {
      throw new Error('بيانات السلفة غير صالحة للسداد.');
    }
    const {
      amount,
      targetMonth = null,
      allocationMode = 'fifo',
      date = getTodayStr(),
      note = '',
      nowIso = new Date().toISOString(),
      orgSettings = {}
    } = options;

    const total = parseFloat(loan.totalAmount || loan.amount) || 0;
    const { schedule } = normalizeLoanSchedule(loan, orgSettings);
    const totalRemaining = round2(schedule.reduce((s, e) => s + Math.max(0, round2(e.amount - (e.paidAmount || 0))), 0));
    const parsedPay = Math.min(totalRemaining, Math.max(0, parseFloat(amount) || 0));
    if (parsedPay <= 0) {
      throw new Error('يرجى إدخال مبلغ سداد صحيح أكبر من صفر.');
    }

    const preview = previewManualPaymentAllocation(loan, { amount: parsedPay, targetMonth, orgSettings });
    const mode = allocationMode === 'tail' ? 'tail' : 'fifo';
    const payId = `pay_manual_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const modeNoteSuffix = preview.isOverpayment
      ? (mode === 'fifo' ? ' [ترحيل الفائض للقسط التالي]' : ' [خصم الفائض من نهاية السلفة]')
      : '';

    const payRecord = {
      id: payId,
      date,
      month: preview.targetMonth,
      targetMonth: preview.targetMonth,
      amount: parsedPay,
      type: 'manual_settlement',
      allocationMode: mode,
      note: `${String(note || 'سداد نقدي مباشر').trim()}${modeNoteSuffix}`,
      createdAt: nowIso
    };

    const nextSchedule = schedule.map((e) => ({ ...e }));
    allocateAmountAcrossSchedule(nextSchedule, parsedPay, {
      targetMonth: preview.targetMonth,
      mode,
      isManual: true,
      paymentId: payId
    });

    const nextHistory = [...(Array.isArray(loan.paymentsHistory) ? loan.paymentsHistory : []), payRecord];
    const histSum = round2(nextHistory.reduce((s, p) => s + (parseFloat(p?.amount) || 0), 0));
    const nextPaid = total > 0 ? Math.min(total, histSum) : histSum;
    const isPaid = nextPaid >= total - 0.005 && total > 0;

    const updatedLoan = {
      ...loan,
      scheduleSource: 'explicit',
      installmentSchedule: nextSchedule,
      paymentsHistory: nextHistory,
      paidAmount: nextPaid,
      remainingAmount: Math.max(0, round2(total - nextPaid)),
      isPaid,
      settledAt: isPaid ? nowIso : loan.settledAt,
      status: isPaid ? 'paid' : 'partial',
      decisionRevision: (Number(loan.decisionRevision) || 0) + 1,
      scheduleUpdatedAt: nowIso,
      decisionUpdatedAt: nowIso,
      updatedAt: nowIso
    };

    const chosenPreview = mode === 'tail' ? preview.tailPreview : preview.fifoPreview;
    return {
      updatedLoan,
      payRecord,
      nextInstallmentPreview: chosenPreview.nextInstallmentMonth
        ? { month: chosenPreview.nextInstallmentMonth, installmentNumber: chosenPreview.nextInstallmentNumber, remainingDue: chosenPreview.nextInstallmentAfter }
        : null,
      lastInstallmentPreview: chosenPreview.lastInstallmentMonth
        ? { month: chosenPreview.lastInstallmentMonth, installmentNumber: chosenPreview.lastInstallmentNumber, remainingDue: chosenPreview.lastInstallmentAfter }
        : null
    };
  }

  function buildSettlementPayRecord(monthStr, loanIdStr, item, cycleEndDate, nowIso) {
    return {
      id: `pay_auto_${monthStr}_${loanIdStr}`,
      date: cycleEndDate,
      month: monthStr,
      amount: item.deductedThisMonth,
      type: 'payroll_auto',
      note: `خصم آلي من مسير رواتب شهر (${monthStr}) (${item.isInstallment ? `قسط ${item.currentInstallmentNumber}/${item.installmentsCount}` : 'سداد كامل'})`,
      createdAt: nowIso
    };
  }

  function applyPayRecordToEntry(entry, payRecord, monthStr, nowIso, orgSettings = {}) {
    const revertedIds = getActiveRevertedPaymentIds(entry);
    const history = (Array.isArray(entry.paymentsHistory) ? [...entry.paymentsHistory] : [])
      .filter((p) => p && (!p.id || !revertedIds.has(String(p.id))));
    const existingPayIdx = history.findIndex((p) =>
      p && (p.id === payRecord.id || isAutoPayrollPayment(p, monthStr, orgSettings, getPayrollMonthForDate))
    );

    if (existingPayIdx >= 0) {
      history[existingPayIdx] = payRecord;
    } else {
      history.push(payRecord);
    }

    const total = parseFloat(entry.amount || entry.totalAmount) || 0;
    const histSum = history.reduce((acc, p) => acc + (parseFloat(p?.amount) || 0), 0);
    const newPaid = total > 0 ? Math.min(total, histSum) : histSum;
    const isPaid = newPaid >= total && total > 0;

    const draft = {
      ...entry,
      paidAmount: newPaid,
      remainingAmount: Math.max(0, total - newPaid),
      paymentsHistory: history,
      isPaid,
      settledAt: isPaid ? (entry.settledAt || nowIso) : undefined,
      status: isPaid ? 'paid' : (newPaid > 0 ? 'partial' : entry.status),
      updatedAt: nowIso
    };
    if (Array.isArray(entry.installmentSchedule) && entry.installmentSchedule.length > 0) {
      const norm = normalizeLoanSchedule(draft, orgSettings);
      draft.installmentSchedule = norm.schedule;
    }
    return draft;
  }

  function autoSettlePeriodLoans(monthStr, state = {}, options = {}) {
    if (!monthStr) {
      return { updatedLoans: state.loans, updatedRequests: state.requests, settledCount: 0, updatedRequestsCount: 0, totalAmountCollected: 0 };
    }

    const orgSettings = state.orgSettings || {};
    const refDate = options.refDate instanceof Date ? options.refDate : getNowDate();
    if (options.requireEnded !== false && !isCycleEnded(monthStr, orgSettings, refDate)) {
      return {
        updatedLoans: state.loans,
        updatedRequests: state.requests,
        settledCount: 0,
        updatedRequestsCount: 0,
        totalAmountCollected: 0,
        blockedUnended: true
      };
    }

    const cycleRange = getCycleDateRange(monthStr, orgSettings);
    const cycleEndDate = cycleRange.endDate || `${monthStr}-25`;
    const allowedSet = options.allowedLoanIds
      ? new Set(Array.from(options.allowedLoanIds).map(String))
      : null;
    const deletedSet = new Set(Array.isArray(state._deletedIds) ? state._deletedIds.map(String) : []);

    let updatedLoans = Array.isArray(state.loans) ? [...state.loans] : [];
    let updatedRequests = Array.isArray(state.requests) ? [...state.requests] : [];
    let settledCount = 0;
    let updatedRequestsCount = 0;
    let totalAmountCollected = 0;
    const nowIso = new Date().toISOString();

    const employees = state.employees || [];

    employees.forEach((emp) => {
      if (!emp || !emp.id) return;
      const loanCalc = computeEmployeeLoanDeductionsForPeriod(emp.id, monthStr, state);
      if (!loanCalc.hasLoans) return;

      loanCalc.items.forEach((item) => {
        if (item.alreadySettledInRecord) return;
        const loanIdStr = String(item.loanId);
        if (allowedSet && !allowedSet.has(loanIdStr)) return;

        const payAmount = parseFloat(item.deductedThisMonth) || 0;
        if (payAmount <= 0) return;

        const payRecord = buildSettlementPayRecord(monthStr, loanIdStr, item, cycleEndDate, nowIso);
        const lIdx = updatedLoans.findIndex((l) => l && (String(l.id) === loanIdStr || (l.requestId && String(l.requestId) === loanIdStr)));
        const matchedLoanReqId = lIdx >= 0 && updatedLoans[lIdx]?.requestId ? String(updatedLoans[lIdx].requestId) : null;
        const rIdx = updatedRequests.findIndex((r) =>
          r && (String(r.id) === loanIdStr || (matchedLoanReqId && String(r.id) === matchedLoanReqId) || (item.requestId && String(r.id) === String(item.requestId)))
        );
        const sourceRecord = lIdx >= 0 ? updatedLoans[lIdx] : (rIdx >= 0 ? updatedRequests[rIdx] : null);
        if (options.respectDeletedIds !== false && deletedSet.has(payRecord.id)) return;
        if (sourceRecord && getActiveRevertedPaymentIds(sourceRecord).has(payRecord.id)) return;

        let touched = false;
        if (lIdx >= 0) {
          updatedLoans[lIdx] = applyPayRecordToEntry(updatedLoans[lIdx], payRecord, monthStr, nowIso, orgSettings);
          touched = true;
        }
        if (rIdx >= 0) {
          updatedRequests[rIdx] = applyPayRecordToEntry(updatedRequests[rIdx], payRecord, monthStr, nowIso, orgSettings);
          updatedRequestsCount++;
          touched = true;
        }

        if (touched) {
          settledCount++;
          totalAmountCollected += payAmount;
        }
      });
    });

    return {
      updatedLoans,
      updatedRequests,
      settledCount,
      updatedRequestsCount,
      totalAmountCollected: Math.round(totalAmountCollected * 100) / 100
    };
  }

  function inspectLoansSettlementPreview(state = {}, options = {}) {
    const orgSettings = state.orgSettings || {};
    const refDate = options.refDate instanceof Date ? options.refDate : getNowDate();
    const activeMonth = getActivePayrollMonth(orgSettings, refDate);
    const activeCycleRange = getCycleDateRange(activeMonth, orgSettings);
    const isActiveCycleEnded = isCycleEnded(activeMonth, orgSettings, refDate);
    const employees = Array.isArray(state.employees) ? state.employees : [];
    const settlements = orgSettings.payrollLoanSettlements || {};
    const frozenMap = orgSettings.payrollPeriodFrozen || {};

    // جمع جميع الأشهر المنتهية المرشحة: آخر 6 أشهر + أي شهر ماضٍ ورد في سلفة نشطة أو غير مسددة بالكامل
    const candidateMonthsSet = new Set();
    for (let offset = 1; offset <= 6; offset++) {
      const m = addMonthsToMonthStr(activeMonth, -offset);
      if (m && m < activeMonth) candidateMonthsSet.add(m);
    }

    employees.forEach((emp) => {
      if (!emp || !emp.id) return;
      const unified = getEmployeeUnifiedLoans(emp.id, state);
      unified.forEach((loan) => {
        if (!loan || loan.status === 'paid' || loan.remainingAmount <= 0) return;
        const { schedule } = normalizeLoanSchedule(loan, orgSettings);
        schedule.forEach((entry) => {
          if (entry && entry.dueMonth && entry.dueMonth < activeMonth && entry.status !== 'paid') {
            candidateMonthsSet.add(entry.dueMonth);
          }
        });
      });
    });

    const candidateMonths = Array.from(candidateMonthsSet).sort();
    const endedCycles = [];
    const retroactiveItems = [];
    let totalSettleableCount = 0;
    let totalSettleableAmount = 0;

    for (const monthStr of candidateMonths) {
      if (!isCycleEnded(monthStr, orgSettings, refDate)) continue;
      const cycleRange = getCycleDateRange(monthStr, orgSettings);
      const isRetroactive = Boolean(settlements[monthStr]?.settled);
      const isFrozen = isCycleFrozen(monthStr, orgSettings);
      const items = [];
      let cycleTotal = 0;

      employees.forEach((emp) => {
        if (!emp || !emp.id) return;
        const res = computeEmployeeLoanDeductionsForPeriod(emp.id, monthStr, state);
        if (!res.hasLoans) return;
        res.items.forEach((item) => {
          if (item.alreadySettledInRecord || item.deductedThisMonth <= 0) return;
          const enriched = {
            ...item,
            monthStr,
            selectionKey: `${monthStr}::${item.loanId}`,
            isRetroactive,
            isFrozen
          };
          items.push(enriched);
          cycleTotal += item.deductedThisMonth;
          if (isRetroactive) retroactiveItems.push(enriched);
        });
      });

      if (items.length > 0) {
        cycleTotal = Math.round(cycleTotal * 100) / 100;
        endedCycles.push({
          monthStr,
          cycleRange,
          isRetroactive,
          isFrozen,
          items,
          totalAmount: cycleTotal
        });
        totalSettleableCount += items.length;
        totalSettleableAmount += cycleTotal;
      }
    }

    // معاينة الدورة الحالية النشطة (استرشادية فقط طالما لم تنتهِ)
    const activeItems = [];
    let activeTotal = 0;
    employees.forEach((emp) => {
      if (!emp || !emp.id) return;
      const res = computeEmployeeLoanDeductionsForPeriod(emp.id, activeMonth, state);
      if (!res.hasLoans) return;
      res.items.forEach((item) => {
        if (item.alreadySettledInRecord || item.deductedThisMonth <= 0) return;
        activeItems.push({
          ...item,
          monthStr: activeMonth,
          selectionKey: `${activeMonth}::${item.loanId}`
        });
        activeTotal += item.deductedThisMonth;
      });
    });

    return {
      activeMonth,
      activeCycleRange,
      isActiveCycleEnded,
      endedCycles,
      retroactiveItems,
      currentCyclePreview: {
        monthStr: activeMonth,
        cycleRange: activeCycleRange,
        canSettle: isActiveCycleEnded,
        items: activeItems,
        totalAmount: Math.round(activeTotal * 100) / 100
      },
      totalSettleableCount,
      totalSettleableAmount: Math.round(totalSettleableAmount * 100) / 100
    };
  }

  function applySelectedLoanSettlements(state = {}, selectedEntries = [], options = {}) {
    const orgSettings = state.orgSettings || {};
    const refDate = options.refDate instanceof Date ? options.refDate : getNowDate();
    const byMonth = new Map();
    const blockedUnendedMonths = [];

    for (const entry of selectedEntries || []) {
      if (!entry || !entry.monthStr || !entry.loanId) continue;
      const m = String(entry.monthStr);
      if (!isCycleEnded(m, orgSettings, refDate)) {
        if (!blockedUnendedMonths.includes(m)) blockedUnendedMonths.push(m);
        continue;
      }
      if (!byMonth.has(m)) byMonth.set(m, new Set());
      byMonth.get(m).add(String(entry.loanId));
    }

    const sortedMonths = Array.from(byMonth.keys()).sort();
    let currentState = state;
    let totalSettledCount = 0;
    let totalAmountCollected = 0;
    const settledMonths = [];
    const settlements = { ...(orgSettings.payrollLoanSettlements || {}) };

    for (const monthStr of sortedMonths) {
      const allowedLoanIds = byMonth.get(monthStr);
      const res = autoSettlePeriodLoans(monthStr, currentState, {
        refDate,
        requireEnded: true,
        allowedLoanIds
      });

      if (res.settledCount > 0) {
        const nowIso = new Date().toISOString();
        const cycleRange = getCycleDateRange(monthStr, currentState.orgSettings || {});
        const prevRecord = settlements[monthStr] || {};
        settlements[monthStr] = {
          ...prevRecord,
          settled: true,
          settledAt: prevRecord.settledAt || nowIso,
          lastRetroactiveSettledAt: prevRecord.settled ? nowIso : undefined,
          settledCount: (parseInt(prevRecord.settledCount, 10) || 0) + res.settledCount,
          cycleRange
        };

        const settledPrefix = `pay_auto_${monthStr}_`;
        const cleanedDeletedIds = Array.isArray(currentState._deletedIds)
          ? currentState._deletedIds.filter((delId) => !(String(delId).startsWith(settledPrefix) && allowedLoanIds.has(String(delId).slice(settledPrefix.length))))
          : currentState._deletedIds;

        currentState = {
          ...currentState,
          loans: res.updatedLoans,
          requests: res.updatedRequests,
          ...(cleanedDeletedIds !== undefined ? { _deletedIds: cleanedDeletedIds } : {}),
          orgSettings: {
            ...(currentState.orgSettings || {}),
            payrollLoanSettlements: settlements,
            updatedAt: nowIso
          }
        };

        totalSettledCount += res.settledCount;
        totalAmountCollected += res.totalAmountCollected;
        settledMonths.push(monthStr);
      }
    }

    return {
      nextState: currentState,
      settledCount: totalSettledCount,
      totalAmountCollected: Math.round(totalAmountCollected * 100) / 100,
      settledMonths,
      blockedUnendedMonths
    };
  }

  function revertPeriodLoanSettlements(monthStr, state = {}) {
    if (!monthStr) return { updatedLoans: state.loans, updatedRequests: state.requests, revertedCount: 0, revertedPaymentIds: [] };

    let updatedLoans = Array.isArray(state.loans) ? [...state.loans] : [];
    let updatedRequests = Array.isArray(state.requests) ? [...state.requests] : [];
    const touchedLoanKeys = new Set();
    const revertedPaymentIds = [];
    const nowIso = new Date().toISOString();

    const splitHistory = (history) => {
      const kept = [];
      for (const p of (history || [])) {
        if (!p) continue;
        if (isAutoPayrollPayment(p, monthStr, state?.orgSettings || {}, getPayrollMonthForDate)) {
          if (p.id) revertedPaymentIds.push(String(p.id));
        } else {
          kept.push(p);
        }
      }
      return kept;
    };

    updatedLoans = updatedLoans.map((loan) => {
      if (!loan) return loan;
      const origHistory = loan.paymentsHistory || [];
      const newHistory = splitHistory(origHistory);
      if (newHistory.length !== origHistory.length) {
        touchedLoanKeys.add(String(loan.requestId || loan.id));
        const total = parseFloat(loan.amount || loan.totalAmount) || 0;
        const histSum = newHistory.reduce((acc, p) => acc + (parseFloat(p?.amount) || 0), 0);
        const newPaid = total > 0 ? Math.min(total, histSum) : histSum;
        const isPaid = newPaid >= total && total > 0;
        return {
          ...loan,
          paidAmount: newPaid,
          remainingAmount: Math.max(0, total - newPaid),
          paymentsHistory: newHistory,
          isPaid,
          settledAt: isPaid ? loan.settledAt : null,
          status: isPaid ? 'paid' : (newPaid > 0 ? 'partial' : 'approved'),
          updatedAt: nowIso
        };
      }
      return loan;
    });

    updatedRequests = updatedRequests.map((req) => {
      if (!req) return req;
      const origHistory = req.paymentsHistory || [];
      const newHistory = splitHistory(origHistory);
      if (newHistory.length !== origHistory.length) {
        touchedLoanKeys.add(String(req.id));
        const total = parseFloat(req.amount || req.totalAmount) || 0;
        const histSum = newHistory.reduce((acc, p) => acc + (parseFloat(p?.amount) || 0), 0);
        const newPaid = total > 0 ? Math.min(total, histSum) : histSum;
        const isPaid = newPaid >= total && total > 0;
        return {
          ...req,
          paidAmount: newPaid,
          remainingAmount: Math.max(0, total - newPaid),
          paymentsHistory: newHistory,
          isPaid,
          settledAt: isPaid ? req.settledAt : null,
          status: isPaid ? 'paid' : (newPaid > 0 ? 'partial' : 'approved'),
          updatedAt: nowIso
        };
      }
      return req;
    });

    return {
      updatedLoans,
      updatedRequests,
      revertedCount: touchedLoanKeys.size,
      revertedPaymentIds: Array.from(new Set(revertedPaymentIds))
    };
  }

  function buildFreezeLoanSettlementState(state = {}, monthStr, nextStatus, cycleRange = null) {
    if (!monthStr) return { nextState: state, settledCount: 0, revertedCount: 0 };
    const settlements = { ...(state.orgSettings?.payrollLoanSettlements || {}) };
    const effectiveRange = cycleRange || getCycleDateRange(monthStr, state.orgSettings || {});
    const nowIso = new Date().toISOString();

    if (nextStatus) {
      const settlementRes = autoSettlePeriodLoans(monthStr, state, { requireEnded: false });
      settlements[monthStr] = {
        ...(settlements[monthStr] || {}),
        settled: true,
        settledAt: nowIso,
        settledCount: (parseInt(settlements[monthStr]?.settledCount, 10) || 0) + settlementRes.settledCount,
        cycleRange: effectiveRange,
        source: 'payroll_freeze'
      };
      const cleanedDeletedIds = Array.isArray(state._deletedIds)
        ? state._deletedIds.filter((delId) => !String(delId).startsWith(`pay_auto_${monthStr}_`) && !String(delId).startsWith(`auto_pay_${monthStr}_`))
        : state._deletedIds;

      return {
        nextState: {
          ...state,
          loans: settlementRes.updatedLoans,
          requests: settlementRes.updatedRequests,
          ...(cleanedDeletedIds !== undefined ? { _deletedIds: cleanedDeletedIds } : {}),
          orgSettings: {
            ...(state.orgSettings || {}),
            payrollLoanSettlements: settlements,
            updatedAt: nowIso
          }
        },
        settledCount: settlementRes.settledCount,
        revertedCount: 0
      };
    }

    const revertRes = revertPeriodLoanSettlements(monthStr, state);
    settlements[monthStr] = {
      ...(settlements[monthStr] || {}),
      settled: false,
      revertedAt: nowIso,
      revertedCount: revertRes.revertedCount,
      cycleRange: effectiveRange
    };
    const nextDeletedIds = Array.from(
      new Set([...(Array.isArray(state._deletedIds) ? state._deletedIds : []), ...(revertRes.revertedPaymentIds || [])])
    ).slice(-25000);

    return {
      nextState: {
        ...state,
        loans: revertRes.updatedLoans,
        requests: revertRes.updatedRequests,
        _deletedIds: nextDeletedIds,
        orgSettings: {
          ...(state.orgSettings || {}),
          payrollLoanSettlements: settlements,
          updatedAt: nowIso
        }
      },
      settledCount: 0,
      revertedCount: revertRes.revertedCount
    };
  }

  function checkAndAutoSettleExpiredPayrollLoans(state = {}, options = {}) {
    if (!state || typeof state !== 'object') {
      return { shouldUpdate: false, state };
    }

    const orgSettings = state.orgSettings || {};
    const refDate = options.refDate instanceof Date ? options.refDate : getNowDate();
    const activeMonth = getActivePayrollMonth(orgSettings, refDate);
    if (!activeMonth) return { shouldUpdate: false, state };

    // فحص آخر 3 أشهر منتهية، مع دعم إعادة فحص أي سلفة مضافة بأثر رجعي في أشهر منتهية غير مجمدة
    const candidateMonths = [];
    for (let offset = 3; offset >= 1; offset--) {
      const m = addMonthsToMonthStr(activeMonth, -offset);
      if (m) candidateMonths.push(m);
    }

    let currentState = state;
    let totalSettledAcrossCycles = 0;
    let totalCollectedAcrossCycles = 0;
    const settledMonths = [];
    const settlements = { ...(currentState.orgSettings?.payrollLoanSettlements || {}) };
    const frozenMap = currentState.orgSettings?.payrollPeriodFrozen || {};
    let anyCycleUpdated = false;
    const nowIso = new Date().toISOString();

    for (const monthStr of candidateMonths) {
      if (isCycleFrozen(monthStr, currentState.orgSettings || {})) {
        continue;
      }
      if (!isCycleEnded(monthStr, currentState.orgSettings || {}, refDate)) {
        continue;
      }

      const cycleRange = getCycleDateRange(monthStr, currentState.orgSettings || {});
      const { updatedLoans, updatedRequests, settledCount, totalAmountCollected } = autoSettlePeriodLoans(monthStr, currentState, {
        refDate,
        requireEnded: true
      });

      const wasAlreadySettled = Boolean(settlements[monthStr]?.settled);
      if (wasAlreadySettled && settledCount === 0) {
        continue;
      }

      const prevRecord = settlements[monthStr] || {};
      settlements[monthStr] = {
        ...prevRecord,
        settled: true,
        settledAt: prevRecord.settledAt || nowIso,
        lastRetroactiveSettledAt: wasAlreadySettled ? nowIso : undefined,
        settledCount: (parseInt(prevRecord.settledCount, 10) || 0) + settledCount,
        totalAmountCollected: (parseFloat(prevRecord.totalAmountCollected) || 0) + totalAmountCollected,
        cycleRange
      };

      currentState = {
        ...currentState,
        loans: updatedLoans,
        requests: updatedRequests,
        orgSettings: {
          ...(currentState.orgSettings || {}),
          payrollLoanSettlements: settlements,
          updatedAt: nowIso
        }
      };

      totalSettledAcrossCycles += settledCount;
      totalCollectedAcrossCycles += totalAmountCollected;
      if (settledCount > 0) settledMonths.push(monthStr);
      anyCycleUpdated = true;
    }

    return {
      shouldUpdate: anyCycleUpdated && totalSettledAcrossCycles > 0,
      settledCount: totalSettledAcrossCycles,
      totalAmountCollected: Math.round(totalCollectedAcrossCycles * 100) / 100,
      settledMonths,
      nextState: currentState
    };
  }

  function archiveSettledEmployeeLoansInEngine(records = [], options = {}) {
    return archiveSettledEmployeeLoansInternal(records, options, normalizeLoanSchedule);
  }

  function archiveSettledLoansAcrossCollections(state = {}, options = {}) {
    const loansList = Array.isArray(state?.loans) ? state.loans : [];
    const requestsList = Array.isArray(state?.requests) ? state.requests : [];
    const orgSettings = state?.orgSettings || {};
    const {
      employeeId = null,
      loanIds = null,
      archived = true,
      actorName = 'الإدارة العليا',
      reason = '',
      nowIso = new Date().toISOString()
    } = options;

    const rawLoanIds = Array.isArray(loanIds)
      ? loanIds
      : (loanIds instanceof Set ? Array.from(loanIds) : (loanIds ? [loanIds] : []));
    const explicitIds = rawLoanIds.map((id) => String(id).trim()).filter(Boolean);
    const hasExplicitLoanIds = explicitIds.length > 0;
    const stripPrefix = (val) => String(val || '').trim().replace(/^(loan_|req_|medreq_)/, '');

    let targetIdsForLoans = null;
    let targetIdsForRequests = null;

    if (hasExplicitLoanIds) {
      const dryLoans = archiveSettledEmployeeLoansInternal(loansList, {
        employeeId,
        loanIds: explicitIds,
        archived,
        actorName,
        reason,
        nowIso,
        orgSettings,
        skipBalanceCheck: true
      }, normalizeLoanSchedule);
      const linkedIds = new Set(explicitIds);
      dryLoans.affectedIds.forEach((id) => linkedIds.add(id));
      loansList.forEach((l) => {
        if (l && dryLoans.affectedIds.includes(String(l.id)) && l.requestId) {
          linkedIds.add(String(l.requestId));
        }
      });

      const dryReqs = archiveSettledEmployeeLoansInternal(requestsList, {
        employeeId,
        loanIds: Array.from(linkedIds),
        archived,
        actorName,
        reason,
        nowIso,
        orgSettings,
        onlyLoanTypes: true,
        skipBalanceCheck: true
      }, normalizeLoanSchedule);
      dryReqs.affectedIds.forEach((id) => linkedIds.add(id));

      targetIdsForLoans = Array.from(linkedIds);
      targetIdsForRequests = Array.from(linkedIds);
    }

    const finalLoansProbe = archiveSettledEmployeeLoansInternal(loansList, {
      employeeId,
      loanIds: targetIdsForLoans,
      archived,
      actorName,
      reason,
      nowIso,
      orgSettings,
      skipBalanceCheck: true
    }, normalizeLoanSchedule);
    const finalReqsProbe = archiveSettledEmployeeLoansInternal(requestsList, {
      employeeId,
      loanIds: targetIdsForRequests,
      archived,
      actorName,
      reason,
      nowIso,
      orgSettings,
      onlyLoanTypes: true,
      skipBalanceCheck: true
    }, normalizeLoanSchedule);

    if (finalLoansProbe.archivedCount === 0 && finalReqsProbe.archivedCount === 0) {
      throw Object.assign(new Error('لم يتم العثور على سلف مطابقة في قاعدة البيانات'), { statusCode: 404 });
    }

    const loanAffSet = new Set(finalLoansProbe.affectedIds);
    const reqAffSet = new Set(finalReqsProbe.affectedIds);

    if (archived === true) {
      const unifiedMatchedMap = new Map();
      const reqKeyByStripped = new Map();
      requestsList.forEach((r) => {
        if (r && reqAffSet.has(String(r.id))) {
          const rKey = String(r.id);
          unifiedMatchedMap.set(rKey, { ...r });
          const stripped = stripPrefix(rKey);
          if (stripped) reqKeyByStripped.set(stripped, rKey);
        }
      });
      loansList.forEach((l) => {
        if (!l || !loanAffSet.has(String(l.id))) return;
        const keyId = String(l.id);
        const lStripped = stripPrefix(keyId);
        const linkedReqKey = (l.requestId && unifiedMatchedMap.has(String(l.requestId)))
          ? String(l.requestId)
          : (unifiedMatchedMap.has(keyId)
            ? keyId
            : (lStripped && reqKeyByStripped.has(lStripped) ? reqKeyByStripped.get(lStripped) : null));
        const linkedReq = linkedReqKey ? unifiedMatchedMap.get(linkedReqKey) : null;
        if (linkedReqKey && linkedReqKey !== keyId) {
          unifiedMatchedMap.delete(linkedReqKey);
        }
        const resolvedHistory = (Array.isArray(l.paymentsHistory) && l.paymentsHistory.length > 0)
          ? l.paymentsHistory
          : (Array.isArray(linkedReq?.paymentsHistory) && linkedReq.paymentsHistory.length > 0
            ? linkedReq.paymentsHistory
            : (l.payments || l.paidHistory || linkedReq?.payments || linkedReq?.paidHistory || []));
        unifiedMatchedMap.set(keyId, { ...(linkedReq || {}), ...l, paymentsHistory: resolvedHistory });
      });

      for (const uLoan of unifiedMatchedMap.values()) {
        const total = parseFloat(uLoan.totalAmount || uLoan.amount) || 0;
        const norm = normalizeLoanSchedule(uLoan, orgSettings);
        const remaining = Math.max(0, round2(total - (norm?.totalPaid || 0)));
        if (remaining > 0.01) {
          throw Object.assign(
            new Error('لا يمكن إزالة أو أرشفة سلفة ما زال بها رصيد متبقٍ غير مسدد.'),
            { statusCode: 400 }
          );
        }
      }
    }

    const affectedIds = Array.from(new Set([...finalLoansProbe.affectedIds, ...finalReqsProbe.affectedIds]));
    const updatedTargetMap = new Map();
    const targetReqKeyByStripped = new Map();
    finalReqsProbe.updatedRecords.forEach((r) => {
      if (r && reqAffSet.has(String(r.id))) {
        const rKey = String(r.id);
        updatedTargetMap.set(rKey, r);
        const stripped = stripPrefix(rKey);
        if (stripped) targetReqKeyByStripped.set(stripped, rKey);
      }
    });
    finalLoansProbe.updatedRecords.forEach((l) => {
      if (l && loanAffSet.has(String(l.id))) {
        const lKey = String(l.id);
        const lStripped = stripPrefix(lKey);
        if (l.requestId) updatedTargetMap.delete(String(l.requestId));
        if (lStripped && targetReqKeyByStripped.has(lStripped) && targetReqKeyByStripped.get(lStripped) !== lKey) {
          updatedTargetMap.delete(targetReqKeyByStripped.get(lStripped));
        }
        updatedTargetMap.set(lKey, l);
      }
    });

    return {
      updatedLoans: finalLoansProbe.updatedRecords,
      updatedRequests: finalReqsProbe.updatedRecords,
      updatedTargetLoans: Array.from(updatedTargetMap.values()),
      affectedIds,
      archivedCount: affectedIds.length
    };
  }

  return {
    getMonthDiff,
    isCycleFrozen,
    isAutoPayrollPayment: (p, targetMonth = null, orgSettings = {}) =>
      isAutoPayrollPayment(p, targetMonth, orgSettings, getPayrollMonthForDate),
    isCycleEnded,
    getEmployeeUnifiedLoans,
    normalizeLoanSchedule,
    applyLoanDeferral,
    applyLoanScheduleUpdate,
    previewManualPaymentAllocation,
    applyManualPaymentToSchedule,
    archiveSettledEmployeeLoans: archiveSettledEmployeeLoansInEngine,
    archiveSettledLoansAcrossCollections,
    computeEmployeeLoanDeductionsForPeriod,
    inspectLoansSettlementPreview,
    autoSettlePeriodLoans,
    applySelectedLoanSettlements,
    revertPeriodLoanSettlements,
    buildFreezeLoanSettlementState,
    checkAndAutoSettleExpiredPayrollLoans
  };
}
