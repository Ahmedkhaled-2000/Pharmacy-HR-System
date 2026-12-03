/**
 * server/state-clobber-guard.js
 * صمام الأمان السيادي لمنع طمس أو ارتداد قرارات الإدارة (الورديات اليدوية، الإضافي، البريك، الأذونات، الإعفاءات، السلف، الإجازات، المكافآت/الخصومات)
 * عبر دفعات SAVE_STATE القديمة أو بصمات الأجهزة المتأخرة.
 */

export const maxServerTimestampMs = (...vals) => {
  let best = 0;
  for (const v of vals) {
    if (!v) continue;
    if (typeof v === 'number' && Number.isFinite(v)) {
      if (v > best) best = v;
      continue;
    }
    const ms = new Date(v).getTime();
    if (!isNaN(ms) && ms > best) best = ms;
  }
  return best;
};

export const getServerDecisionRevision = (item) => {
  if (!item || typeof item !== 'object') return 0;
  const rev = Number(item.decisionRevision);
  return Number.isFinite(rev) && rev > 0 ? rev : 0;
};

export const getServerDecisionTimestampMs = (item) => {
  if (!item || typeof item !== 'object') return 0;
  return maxServerTimestampMs(
    item.decisionUpdatedAt,
    item.adminArchivedAt,
    item.adminUnarchivedAt,
    item.scheduleUpdatedAt,
    item.manualApprovedAt,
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
    item.createdAt
  );
};

export const compareServerDecisionAuthority = (existingItem, incomingItem) => {
  const exRev = getServerDecisionRevision(existingItem);
  const inRev = getServerDecisionRevision(incomingItem);
  if (exRev !== inRev) {
    return {
      winner: inRev > exRev ? 'incoming' : 'existing',
      reason: 'revision',
      exRev,
      inRev
    };
  }
  const exTime = getServerDecisionTimestampMs(existingItem);
  const inTime = getServerDecisionTimestampMs(incomingItem);
  if (exTime !== inTime) {
    return {
      winner: inTime > exTime ? 'incoming' : 'existing',
      reason: 'timestamp',
      exRev,
      inRev,
      exTime,
      inTime
    };
  }
  return { winner: 'tie', reason: 'tie', exRev, inRev, exTime, inTime };
};

export const isServerIncidentActivelyWaived = (inc) => {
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
};

export const isServerShiftActivelyWaived = (shift) => {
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
};

export function sanitizeIncomingEarlyOvernightShift(inS, exS) {
  if (!inS || !inS.date) return inS;
  const cleanDate = String(inS.date).slice(0, 10);
  const cleanOutDate = inS.timeOutDate ? String(inS.timeOutDate).slice(0, 10) : (exS?.timeOutDate ? String(exS.timeOutDate).slice(0, 10) : '');
  const tIn = String(inS.timeIn || '').slice(0, 5);
  const [inH, inM] = tIn.split(':').map(Number);
  const isNightCheckIn = !isNaN(inH) && inH === 23 && (inM || 0) >= 20;

  if (
    cleanOutDate &&
    /^\d{4}-\d{2}-\d{2}$/.test(cleanOutDate) &&
    cleanDate > cleanOutDate &&
    (inS.isEarlyOvernightIn || inS.isOvernight || isNightCheckIn)
  ) {
    let prevDay = cleanOutDate;
    try {
      const d = new Date(`${cleanOutDate}T12:00:00Z`);
      d.setUTCDate(d.getUTCDate() - 1);
      prevDay = d.toISOString().slice(0, 10);
    } catch { }
    return {
      ...inS,
      date: cleanOutDate,
      actualPunchDate: isNightCheckIn ? prevDay : (exS?.actualPunchDate || cleanOutDate)
    };
  }

  if (exS && exS.isEarlyOvernightIn === true && inS.isEarlyOvernightIn === true && exS.date && cleanDate > String(exS.date).slice(0, 10)) {
    return {
      ...inS,
      date: String(exS.date).slice(0, 10),
      actualPunchDate: exS.actualPunchDate || inS.actualPunchDate
    };
  }
  return inS;
}

export function protectShiftsAndLatePenaltiesAgainstStaleClobber(existing, incomingShifts, incomingIncidents, nowIso = new Date().toISOString(), options = {}) {
  let protectedShifts = incomingShifts;
  let protectedIncidents = incomingIncidents;
  const incomingDeletedIds = Array.isArray(options?.incomingDeletedIds) ? options.incomingDeletedIds : [];
  const isExplicitReset = Boolean(options?.isExplicitReset);

  // 1. حماية الورديات المعفاة/المفعلة والورديات اليدوية والمعتمدة من ارتداد الكاش السحابي مع أولوية رتبة القرار (decisionRevision)
  if (Array.isArray(incomingShifts) && Array.isArray(existing?.shifts)) {
    const isShiftManualOrApplied = (s) => Boolean(
      s && (s.isManual === true || s.manualPunch === true || s.source === 'manual_admin' || s.appliedRequestId || s.manualApprovedAt)
    );
    const isShiftAuthoritativeNonWaiver = (s) => Boolean(
      s && (
        isShiftManualOrApplied(s) ||
        s.overtimeStatus === 'approved' ||
        s.overtimeStatus === 'rejected' ||
        s.breakConfirmed === true ||
        s.deviationStatus === 'approved' ||
        s.deviationStatus === 'rejected' ||
        s.hasApprovedPermission === true ||
        s.permissionApproved === true
      )
    );
    const shiftAuthorityScore = (s) => {
      if (!s) return 0;
      let sc = (Number(s.decisionRevision) || 0) * 100;
      if (isShiftManualOrApplied(s)) sc += 50;
      if (s.overtimeStatus === 'approved' || s.overtimeStatus === 'rejected') sc += 20;
      if (s.breakConfirmed) sc += 15;
      if (s.deviationStatus === 'approved') sc += 10;
      if (s.hasApprovedPermission) sc += 10;
      if (isServerShiftActivelyWaived(s)) sc += 10;
      return sc;
    };

    const exShiftMap = new Map();
    const putExShift = (k, s) => {
      if (!k || !s) return;
      const prev = exShiftMap.get(k);
      if (!prev || shiftAuthorityScore(s) >= shiftAuthorityScore(prev)) {
        exShiftMap.set(k, s);
      }
    };
    existing.shifts.forEach((s) => {
      if (!s) return;
      if (s.id) putExShift(String(s.id), s);
      if (s.date && s.employeeId) putExShift(`${s.employeeId}_${s.date}`, s);
      if (s.date && s.employeeCode) putExShift(`${s.employeeCode}_${s.date}`, s);
    });

    protectedShifts = incomingShifts.map((rawInS) => {
      if (!rawInS) return rawInS;
      const exSById = rawInS.id ? exShiftMap.get(String(rawInS.id)) : null;
      const inS = sanitizeIncomingEarlyOvernightShift(rawInS, exSById);
      const exS = exSById ||
        (inS.date && inS.employeeId && exShiftMap.get(`${inS.employeeId}_${inS.date}`)) ||
        (inS.date && inS.employeeCode && exShiftMap.get(`${inS.employeeCode}_${inS.date}`));

      if (!exS) return inS;

      const exHasWaiver = isServerShiftActivelyWaived(exS);
      const inHasWaiver = isServerShiftActivelyWaived(inS);
      const exIsManual = isShiftManualOrApplied(exS);
      const inIsManual = isShiftManualOrApplied(inS);
      const auth = compareServerDecisionAuthority(exS, inS);

      if (auth.reason === 'revision') {
        if (auth.winner === 'incoming') {
          if (!inHasWaiver && (inS.isReactivated === true || inS.latePenaltyReactivated === true || (inS.latePenaltyExempt === false && inS.latePenaltyWaived === false))) {
            return {
              ...inS,
              latePenaltyExempt: false,
              latePenaltyWaived: false,
              isReactivated: true,
              latePenaltyReactivated: true,
              reactivatedAt: inS.reactivatedAt || inS.updatedAt || nowIso,
              waiveReason: '',
              waivedAt: null,
              cancellationReason: ''
            };
          }
          if (inHasWaiver) {
            return {
              ...inS,
              latePenaltyExempt: true,
              latePenaltyWaived: true,
              isReactivated: false,
              latePenaltyReactivated: false,
              reactivatedAt: null,
              penaltyAmount: 0
            };
          }
          return inS;
        }
        return exS;
      }

      if (exIsManual && !inIsManual && exS.adminApproved !== false) {
        const exManualTs = maxServerTimestampMs(exS.manualApprovedAt, exS.decisionUpdatedAt, exS.updatedAt, exS.createdAt);
        const inDecTs = maxServerTimestampMs(inS.decisionUpdatedAt, inS.manualApprovedAt);
        if (inDecTs <= exManualTs) {
          return exS;
        }
      }

      let mergedCandidate = inS;
      const exTimeAuth = maxServerTimestampMs(exS.decisionUpdatedAt, exS.updatedAt, exS.modifiedAt);
      const inTimeAuth = maxServerTimestampMs(inS.decisionUpdatedAt, inS.updatedAt, inS.modifiedAt);
      const allowKeepExAuth = exTimeAuth >= inTimeAuth || !inS.decisionUpdatedAt;

      if (allowKeepExAuth) {
        if ((exS.overtimeStatus === 'approved' || exS.overtimeStatus === 'rejected') && mergedCandidate.overtimeStatus !== exS.overtimeStatus) {
          mergedCandidate = {
            ...mergedCandidate,
            overtimeStatus: exS.overtimeStatus,
            isOvertimeApproved: exS.overtimeStatus === 'approved',
            rejectedOvertime: exS.overtimeStatus === 'rejected',
            overtimeHours: exS.overtimeHours ?? mergedCandidate.overtimeHours,
            appliedRequestId: exS.appliedRequestId || mergedCandidate.appliedRequestId,
            notes: exS.notes || mergedCandidate.notes,
            updatedAt: exS.updatedAt || mergedCandidate.updatedAt
          };
        }
        if (exS.breakConfirmed === true && mergedCandidate.breakConfirmed !== true) {
          mergedCandidate = {
            ...mergedCandidate,
            breakHours: exS.breakHours,
            hours: exS.hours,
            netHours: exS.netHours,
            workHours: exS.workHours ?? mergedCandidate.workHours,
            actualWorkedHours: exS.actualWorkedHours ?? exS.netHours,
            regularHours: exS.regularHours,
            overtimeHours: exS.overtimeHours,
            breakConfirmed: true,
            adminApproved: true,
            updatedAt: exS.updatedAt || mergedCandidate.updatedAt
          };
        }
        if ((exS.deviationStatus === 'approved' || exS.deviationStatus === 'rejected') && mergedCandidate.deviationStatus !== exS.deviationStatus) {
          mergedCandidate = {
            ...mergedCandidate,
            deviationStatus: exS.deviationStatus,
            adminApproved: exS.deviationStatus === 'approved' ? true : mergedCandidate.adminApproved,
            statusLabel: exS.statusLabel || mergedCandidate.statusLabel,
            updatedAt: exS.updatedAt || mergedCandidate.updatedAt
          };
        }
        if ((exS.hasApprovedPermission === true || exS.permissionApproved === true) && !mergedCandidate.hasApprovedPermission) {
          mergedCandidate = {
            ...mergedCandidate,
            hasApprovedPermission: true,
            permissionApproved: true,
            latePenaltyWaived: true,
            penaltyAmount: 0,
            updatedAt: exS.updatedAt || mergedCandidate.updatedAt
          };
        }
      }

      const exTime = maxServerTimestampMs(exS.waivedAt, exS.updatedAt, exS.modifiedAt, exS.reactivatedAt);
      const inTime = maxServerTimestampMs(mergedCandidate.reactivatedAt, mergedCandidate.updatedAt, mergedCandidate.modifiedAt, mergedCandidate.waivedAt);
      const isDeliberateReactivation = Boolean(
        (mergedCandidate.isReactivated === true || mergedCandidate.latePenaltyReactivated === true) &&
        mergedCandidate.latePenaltyExempt === false &&
        mergedCandidate.latePenaltyWaived === false &&
        (inTime > exTime || (mergedCandidate.reactivatedAt && inTime >= exTime))
      );

      if (isDeliberateReactivation) {
        return {
          ...mergedCandidate,
          latePenaltyExempt: false,
          latePenaltyWaived: false,
          isReactivated: true,
          latePenaltyReactivated: true,
          reactivatedAt: mergedCandidate.reactivatedAt || mergedCandidate.updatedAt || nowIso,
          waiveReason: '',
          waivedAt: null,
          cancellationReason: ''
        };
      }

      if (exHasWaiver && !inHasWaiver) {
        return {
          ...mergedCandidate,
          latePenaltyExempt: true,
          latePenaltyWaived: true,
          isReactivated: false,
          latePenaltyReactivated: false,
          reactivatedAt: null,
          waiveReason: exS.waiveReason || 'استثناء لائحي بقرار الإدارة',
          waivedAt: exS.waivedAt || nowIso,
          penaltyAmount: 0,
          statusLabel: exS.statusLabel || mergedCandidate.statusLabel,
          updatedAt: exS.updatedAt || mergedCandidate.updatedAt || nowIso
        };
      }

      if (exS.isReactivated === true && !exHasWaiver && inHasWaiver) {
        const exReactTime = maxServerTimestampMs(exS.reactivatedAt, exS.updatedAt, exS.modifiedAt);
        const inWaiveTime = maxServerTimestampMs(mergedCandidate.waivedAt, mergedCandidate.updatedAt, mergedCandidate.modifiedAt);
        if (exReactTime > inWaiveTime) {
          return exS;
        }
      }

      return mergedCandidate;
    });

    if (!isExplicitReset && existing.shifts.length > 0) {
      const deletedKeys = new Set();
      for (const rawDel of [...(Array.isArray(existing._deletedIds) ? existing._deletedIds : []), ...incomingDeletedIds]) {
        if (!rawDel) continue;
        const delStr = String(rawDel).trim();
        deletedKeys.add(delStr);
        const stripped = delStr.replace(/^(shift_|punch_)/, '');
        if (stripped) {
          deletedKeys.add(stripped);
          deletedKeys.add(`shift_${stripped}`);
          deletedKeys.add(`punch_${stripped}`);
        }
      }

      const incomingIdSet = new Set();
      const incomingSigSet = new Set();
      let minIncomingDate = '';
      for (const s of protectedShifts) {
        if (!s) continue;
        if (s.id) {
          const idStr = String(s.id).trim();
          incomingIdSet.add(idStr);
          incomingIdSet.add(idStr.replace(/^(shift_|punch_)/, ''));
        }
        const sDate = s.date ? String(s.date).slice(0, 10) : '';
        if (sDate && (!minIncomingDate || sDate < minIncomingDate)) {
          minIncomingDate = sDate;
        }
        const empKey = s.employeeId ? String(s.employeeId).trim() : (s.employeeCode ? String(s.employeeCode).trim() : '');
        const tIn = s.timeIn ? String(s.timeIn).slice(0, 5) : '';
        if (empKey && sDate) {
          incomingSigSet.add(`${empKey}_${sDate}_${tIn}`);
          if (s.employeeCode) incomingSigSet.add(`${String(s.employeeCode).trim()}_${sDate}_${tIn}`);
        }
      }

      const missingCountRaw = existing.shifts.length - protectedShifts.length;
      const isSuspiciousBulkDrop = missingCountRaw >= 10 || (protectedShifts.length === 0 && existing.shifts.length > 0);
      let preservedHistoricalCount = 0;

      for (const exS of existing.shifts) {
        if (!exS) continue;
        const exIdStr = exS.id ? String(exS.id).trim() : '';
        const exRawId = exIdStr.replace(/^(shift_|punch_)/, '');
        const exDate = exS.date ? String(exS.date).slice(0, 10) : '';
        const exEmpId = exS.employeeId ? String(exS.employeeId).trim() : '';
        const exEmpCode = exS.employeeCode ? String(exS.employeeCode).trim() : '';
        const exIn = exS.timeIn ? String(exS.timeIn).slice(0, 5) : '';

        if (exIdStr && (incomingIdSet.has(exIdStr) || (exRawId && incomingIdSet.has(exRawId)))) continue;
        if (exDate && ((exEmpId && incomingSigSet.has(`${exEmpId}_${exDate}_${exIn}`)) || (exEmpCode && incomingSigSet.has(`${exEmpCode}_${exDate}_${exIn}`)))) {
          continue;
        }

        const isExplicitlyDeleted = Boolean(
          (exIdStr && (deletedKeys.has(exIdStr) || deletedKeys.has(`shift_${exIdStr}`) || deletedKeys.has(`punch_${exIdStr}`))) ||
          (exRawId && (deletedKeys.has(exRawId) || deletedKeys.has(`shift_${exRawId}`) || deletedKeys.has(`punch_${exRawId}`))) ||
          (exDate && exEmpId && deletedKeys.has(`${exEmpId}_${exDate}_${exIn}`)) ||
          (exDate && exEmpId && deletedKeys.has(`shift_${exEmpId}_${exDate}_${exIn}`))
        );
        if (isExplicitlyDeleted) continue;

        const isOutsideIncomingWindow = Boolean(minIncomingDate && exDate && exDate < minIncomingDate);
        const isAuthoritativeShift = isShiftAuthoritativeNonWaiver(exS) || isServerShiftActivelyWaived(exS);
        if (isOutsideIncomingWindow || isSuspiciousBulkDrop || (isAuthoritativeShift && exS.status !== 'cancelled' && !exS.isCancelled)) {
          protectedShifts.push(exS);
          if (exIdStr) {
            incomingIdSet.add(exIdStr);
            if (exRawId) incomingIdSet.add(exRawId);
          }
          if (exDate && exEmpId) incomingSigSet.add(`${exEmpId}_${exDate}_${exIn}`);
          preservedHistoricalCount++;
        }
      }

      if (preservedHistoricalCount > 0) {
        console.warn(`[Shifts Clobber Guard] 🛡️ Restored ${preservedHistoricalCount} historical/existing shifts dropped by stale/pruned client payload (incoming: ${incomingShifts.length}, existing: ${existing.shifts.length}).`);
      }
    }
  }

  // 2. حماية وقائع التأخير الملغاة أو المفعلة بقرار إداري ضد الارتداد
  if (Array.isArray(incomingIncidents) && Array.isArray(existing?.lateIncidents)) {
    const exIncMap = new Map();
    existing.lateIncidents.forEach((inc) => {
      if (!inc) return;
      if (inc.id) exIncMap.set(String(inc.id), inc);
      if (inc.shiftId) exIncMap.set(`shift_${inc.shiftId}`, inc);
      if (inc.date && inc.employeeId) exIncMap.set(`${inc.employeeId}_${inc.date}`, inc);
      if (inc.date && inc.employeeCode) exIncMap.set(`${inc.employeeCode}_${inc.date}`, inc);
    });

    const normalizeReactivatedInc = (inc) => ({
      ...inc,
      isReactivated: true,
      reactivatedAt: inc.reactivatedAt || inc.updatedAt || inc.modifiedAt || nowIso,
      isCancelled: false,
      waived: false,
      waiverSource: null,
      waiverType: null,
      waiverLabel: null,
      cancelledBy: null,
      cancelledAt: null,
      waivedAt: null,
      cancellationReason: '',
      objection: null
    });

    const enforceWaivedInc = (inInc, exInc) => ({
      ...inInc,
      ...exInc,
      status: 'cancelled',
      isCancelled: true,
      waived: true,
      isReactivated: false,
      reactivatedAt: null,
      actionType: 'grace',
      actionLabel: exInc.actionLabel || 'إلغاء بقرار الإدارة',
      waiverSource: exInc.waiverSource || 'admin_manual_override',
      waiverType: 'admin',
      waiverLabel: exInc.waiverLabel || '👔 إلغاء بقرار الإدارة (استثناء يدوي)',
      deductionMinutes: 0,
      deductionHours: 0,
      penaltyAmount: 0,
      cancellationReason: exInc.cancellationReason || 'استثناء يدوي بقرار الإدارة',
      overrideReason: exInc.overrideReason || exInc.cancellationReason || 'استثناء إداري معتمد',
      modifiedBy: exInc.modifiedBy,
      modifiedAt: exInc.modifiedAt,
      updatedAt: exInc.updatedAt || inInc.updatedAt || nowIso
    });

    protectedIncidents = incomingIncidents.map((inInc) => {
      if (!inInc) return inInc;
      const exInc = (inInc.id && exIncMap.get(String(inInc.id))) ||
        (inInc.shiftId && exIncMap.get(`shift_${inInc.shiftId}`)) ||
        (inInc.date && inInc.employeeId && exIncMap.get(`${inInc.employeeId}_${inInc.date}`)) ||
        (inInc.date && inInc.employeeCode && exIncMap.get(`${inInc.employeeCode}_${inInc.date}`));

      if (!exInc) return inInc;

      const exIsAdminWaived = isServerIncidentActivelyWaived(exInc);
      const inIsAdminWaived = isServerIncidentActivelyWaived(inInc);
      const auth = compareServerDecisionAuthority(exInc, inInc);

      if (auth.reason === 'revision') {
        if (auth.winner === 'incoming') {
          if (inIsAdminWaived) {
            return { ...inInc, isReactivated: false, reactivatedAt: null, isCancelled: true, waived: true, status: 'cancelled' };
          }
          if (inInc.isReactivated === true) {
            return normalizeReactivatedInc(inInc);
          }
          return inInc;
        }
        return exInc;
      }

      const exTime = maxServerTimestampMs(exInc.waivedAt, exInc.cancelledAt, exInc.updatedAt, exInc.modifiedAt, exInc.reactivatedAt);
      const inTime = maxServerTimestampMs(inInc.reactivatedAt, inInc.updatedAt, inInc.modifiedAt, inInc.waivedAt, inInc.cancelledAt);
      const isDeliberateReactivation = Boolean(
        inInc.isReactivated === true &&
        !inIsAdminWaived &&
        (inTime > exTime || (inInc.reactivatedAt && inTime >= exTime))
      );

      if (isDeliberateReactivation) {
        return normalizeReactivatedInc(inInc);
      }

      if (exIsAdminWaived && !inIsAdminWaived) {
        return enforceWaivedInc(inInc, exInc);
      }

      if (exInc.isReactivated === true && !exIsAdminWaived && inIsAdminWaived) {
        const exReactTime = maxServerTimestampMs(exInc.reactivatedAt, exInc.updatedAt, exInc.modifiedAt);
        const inWaiveTime = maxServerTimestampMs(inInc.waivedAt, inInc.cancelledAt, inInc.updatedAt, inInc.modifiedAt);
        if (exReactTime > inWaiveTime) {
          return exInc;
        }
      }

      return inInc;
    });

    const inIncKeys = new Set();
    protectedIncidents.forEach((inc) => {
      if (inc?.id) inIncKeys.add(String(inc.id));
      if (inc?.shiftId) inIncKeys.add(`shift_${inc.shiftId}`);
      if (inc?.date && inc?.employeeId) inIncKeys.add(`${inc.employeeId}_${inc.date}`);
      if (inc?.date && inc?.employeeCode) inIncKeys.add(`${inc.employeeCode}_${inc.date}`);
    });

    existing.lateIncidents.forEach((exInc) => {
      if (!exInc) return;
      if (isServerIncidentActivelyWaived(exInc)) {
        const hasInKey = (exInc.id && inIncKeys.has(String(exInc.id))) ||
          (exInc.shiftId && inIncKeys.has(`shift_${exInc.shiftId}`)) ||
          (exInc.date && exInc.employeeId && inIncKeys.has(`${exInc.employeeId}_${exInc.date}`)) ||
          (exInc.date && exInc.employeeCode && inIncKeys.has(`${exInc.employeeCode}_${exInc.date}`));
        if (!hasInKey) {
          protectedIncidents.push(exInc);
        }
      }
    });
  }

  return { protectedShifts, protectedIncidents };
}

/**
 * 🛡️ حماية حالة أرشفة السلف المسددة من القائمة (adminArchivedFromList) ضد الطمس عبر دفعات قديمة
 * مع السماح بإلغاء الأرشفة الصريح ذي الرتبة الأعلى أو الطابع الزمني الأحدث.
 */
export function resolveServerAdminArchiveFields(existingItem, incomingItem, targetItem = incomingItem) {
  if (!targetItem || typeof targetItem !== 'object') return targetItem;
  const exHas = Boolean(existingItem && typeof existingItem === 'object' && existingItem.adminArchivedFromList !== undefined);
  const inHas = Boolean(incomingItem && typeof incomingItem === 'object' && incomingItem.adminArchivedFromList !== undefined);
  if (!exHas && !inHas) return targetItem;

  const exRev = getServerDecisionRevision(existingItem);
  const inRev = getServerDecisionRevision(incomingItem);
  const maxRev = Math.max(exRev, inRev, getServerDecisionRevision(targetItem));

  let winner = null;
  if (exHas && !inHas) {
    winner = existingItem;
  } else if (!exHas && inHas) {
    winner = incomingItem;
  } else if (inRev !== exRev) {
    winner = inRev > exRev ? incomingItem : existingItem;
  } else {
    const exArchState = Boolean(existingItem.adminArchivedFromList);
    const inArchState = Boolean(incomingItem.adminArchivedFromList);
    if (exArchState && !inArchState) {
      const inUnarchExplicit = maxServerTimestampMs(incomingItem.adminUnarchivedAt);
      const exArchExplicit = maxServerTimestampMs(existingItem.adminArchivedAt);
      if (inUnarchExplicit > 0 || exArchExplicit > 0) {
        winner = inUnarchExplicit > exArchExplicit ? incomingItem : existingItem;
      } else {
        const inTs = maxServerTimestampMs(incomingItem.decisionUpdatedAt, incomingItem.updatedAt);
        const exTs = maxServerTimestampMs(existingItem.decisionUpdatedAt, existingItem.updatedAt);
        winner = inTs > exTs ? incomingItem : existingItem;
      }
    } else if (!exArchState && inArchState) {
      const inArchExplicit = maxServerTimestampMs(incomingItem.adminArchivedAt);
      const exUnarchExplicit = maxServerTimestampMs(existingItem.adminUnarchivedAt);
      if (inArchExplicit > 0 || exUnarchExplicit > 0) {
        winner = inArchExplicit > exUnarchExplicit ? incomingItem : existingItem;
      } else {
        const inTs = maxServerTimestampMs(incomingItem.decisionUpdatedAt, incomingItem.updatedAt);
        const exTs = maxServerTimestampMs(existingItem.decisionUpdatedAt, existingItem.updatedAt);
        winner = inTs > exTs ? incomingItem : existingItem;
      }
    } else {
      const inTs = maxServerTimestampMs(incomingItem.adminUnarchivedAt, incomingItem.adminArchivedAt, incomingItem.decisionUpdatedAt, incomingItem.updatedAt);
      const exTs = maxServerTimestampMs(existingItem.adminUnarchivedAt, existingItem.adminArchivedAt, existingItem.decisionUpdatedAt, existingItem.updatedAt);
      winner = inTs > exTs ? incomingItem : existingItem;
    }
  }

  const next = {
    ...targetItem,
    adminArchivedFromList: Boolean(winner.adminArchivedFromList),
    ...(maxRev > 0 ? { decisionRevision: maxRev } : {})
  };
  if (winner.adminArchivedAt !== undefined) next.adminArchivedAt = winner.adminArchivedAt;
  if (winner.adminArchivedBy !== undefined) next.adminArchivedBy = winner.adminArchivedBy;
  if (winner.adminArchiveReason !== undefined) next.adminArchiveReason = winner.adminArchiveReason;
  if (winner.adminUnarchivedAt !== undefined) next.adminUnarchivedAt = winner.adminUnarchivedAt;
  if (winner.adminUnarchivedBy !== undefined) next.adminUnarchivedBy = winner.adminUnarchivedBy;
  if (winner.decisionUpdatedAt !== undefined) {
    const winDecMs = maxServerTimestampMs(winner.decisionUpdatedAt);
    const curDecMs = maxServerTimestampMs(next.decisionUpdatedAt);
    if (winDecMs >= curDecMs) next.decisionUpdatedAt = winner.decisionUpdatedAt;
  }
  return next;
}

/**
 * 🛡️ حماية الآثار الجانبية المعتمدة (السلف، المكافآت/الخصومات، الإجازات، الجداول) من المسح أو الارتداد عبر SAVE_STATE قديم
 */
export function protectApprovedSideEffectsAgainstStaleClobber(existing, stateValue, options = {}) {
  if (!existing || !stateValue || typeof stateValue !== 'object' || options?.isExplicitReset) {
    return;
  }
  const deletedSet = new Set(
    [...(Array.isArray(existing._deletedIds) ? existing._deletedIds : []), ...(Array.isArray(stateValue._deletedIds) ? stateValue._deletedIds : [])]
      .filter(Boolean)
      .map(String)
  );

  const isTerminalOrServerApplied = (item) => {
    if (!item || typeof item !== 'object') return false;
    const st = String(item.status || '').toLowerCase();
    return Boolean(
      item.adminApproved === true ||
      Number(item.decisionRevision) >= 1 ||
      item.appliedRequestId ||
      ['approved', 'rejected', 'cancelled', 'waived', 'paid', 'partial', 'completed'].includes(st)
    );
  };

  const exRequestsClearMs = maxServerTimestampMs(existing._requestsClearedAt);
  const inRequestsClearMs = maxServerTimestampMs(stateValue._requestsClearedAt);
  const skipRequestsResurrection = inRequestsClearMs > exRequestsClearMs;

  const protectCollection = (sliceName, altKeyFn = null, colOptions = {}) => {
    if (!Array.isArray(existing[sliceName]) || !Array.isArray(stateValue[sliceName])) return;
    const exById = new Map();
    const exByAlt = new Map();
    for (const ex of existing[sliceName]) {
      if (!ex) continue;
      if (ex.id) exById.set(String(ex.id), ex);
      if (altKeyFn) {
        const ak = altKeyFn(ex);
        if (ak) exByAlt.set(ak, ex);
      }
    }

    const seenIds = new Set();
    const seenAlts = new Set();
    stateValue[sliceName] = stateValue[sliceName]
      .filter((inItem) => !(inItem?.id && deletedSet.has(String(inItem.id))))
      .map((inItem) => {
      if (!inItem) return inItem;
      if (inItem.id) seenIds.add(String(inItem.id));
      const ak = altKeyFn ? altKeyFn(inItem) : null;
      if (ak) seenAlts.add(ak);

      const exItem = (inItem.id && exById.get(String(inItem.id))) || (ak && exByAlt.get(ak));
      if (!exItem) return inItem;

      const auth = compareServerDecisionAuthority(exItem, inItem);
      const getSchedMs = (item) => {
        if (!item || typeof item !== 'object') return 0;
        let best = maxServerTimestampMs(item.scheduleUpdatedAt);
        if (Array.isArray(item.deferralsLog)) {
          for (const d of item.deferralsLog) {
            const dm = maxServerTimestampMs(d?.deferredAt, d?.createdAt);
            if (dm > best) best = dm;
          }
        }
        return best;
      };
      const exSchedMs = sliceName === 'loans' ? getSchedMs(exItem) : 0;
      const inSchedMs = sliceName === 'loans' ? getSchedMs(inItem) : 0;
      const exSchedulePreferred = sliceName === 'loans' && (
        (exSchedMs > inSchedMs && (inSchedMs === 0 || getServerDecisionRevision(exItem) >= getServerDecisionRevision(inItem))) ||
        (exSchedMs > 0 && inSchedMs === 0)
      );

      let chosen = (auth.reason === 'revision' && auth.winner === 'existing')
        ? exItem
        : (exSchedulePreferred
          ? exItem
          : ((auth.reason === 'timestamp' && auth.winner === 'existing' && (exItem.scheduleUpdatedAt || (Array.isArray(exItem.deferralsLog) && exItem.deferralsLog.length > 0)))
            ? exItem
            : ((isTerminalOrServerApplied(exItem) && !isTerminalOrServerApplied(inItem) && maxServerTimestampMs(inItem.decisionUpdatedAt, inItem.updatedAt) <= maxServerTimestampMs(exItem.decisionUpdatedAt, exItem.approvedAt, exItem.updatedAt))
              ? exItem
              : inItem)));

      if (sliceName === 'loans' && chosen) {
        const mergedDeferrals = [];
        const defMap = new Map();
        for (const d of [...(Array.isArray(exItem.deferralsLog) ? exItem.deferralsLog : []), ...(Array.isArray(inItem.deferralsLog) ? inItem.deferralsLog : [])]) {
          if (!d || typeof d !== 'object') continue;
          const dk = d.id || `${d.fromMonth}_${d.toMonth}_${d.createdAt || ''}`;
          defMap.set(dk, d);
        }
        defMap.forEach((v) => mergedDeferrals.push(v));

        const revertedIds = new Set(
          mergedDeferrals
            .map((d) => d?.revertedAutoPaymentId)
            .filter(Boolean)
            .map(String)
        );
        if (exSchedulePreferred && chosen === exItem && getServerDecisionRevision(inItem) >= getServerDecisionRevision(exItem)) {
          chosen = {
            ...exItem,
            decisionRevision: Math.max(getServerDecisionRevision(exItem), getServerDecisionRevision(inItem)) + 1
          };
        }
        if (mergedDeferrals.length > 0) {
          chosen = { ...chosen, deferralsLog: mergedDeferrals };
        }
        if (revertedIds.size > 0 && Array.isArray(chosen.paymentsHistory)) {
          const cleanHistory = chosen.paymentsHistory.filter((p) => p && !deletedSet.has(String(p.id || '')) && !revertedIds.has(String(p.id || '')));
          if (cleanHistory.length !== chosen.paymentsHistory.length) {
            const total = parseFloat(chosen.amount || chosen.totalAmount) || 0;
            const histSum = cleanHistory.reduce((s, p) => s + (parseFloat(p?.amount) || 0), 0);
            const newPaid = total > 0 ? Math.min(total, histSum) : histSum;
            const isPaid = newPaid >= total && total > 0;
            const cleanSched = Array.isArray(chosen.installmentSchedule)
              ? chosen.installmentSchedule.map((se) => {
                  const pId = se?.paymentId ? String(se.paymentId) : '';
                  if ((pId && (revertedIds.has(pId) || deletedSet.has(pId))) || newPaid === 0) {
                    const ne = { ...se, paidAmount: 0, manualPaidAmount: 0, status: 'scheduled' };
                    delete ne.paymentId;
                    return ne;
                  }
                  return se;
                })
              : chosen.installmentSchedule;
            const healed = {
              ...chosen,
              ...(cleanSched !== undefined ? { installmentSchedule: cleanSched } : {}),
              paymentsHistory: cleanHistory,
              paidAmount: newPaid,
              remainingAmount: Math.max(0, total - newPaid),
              isPaid,
              status: isPaid ? 'paid' : (newPaid > 0 ? 'partial' : 'approved')
            };
            return resolveServerAdminArchiveFields(exItem, inItem, healed);
          }
        }
      }
      if ((sliceName === 'loans' || sliceName === 'requests') && chosen) {
        return resolveServerAdminArchiveFields(exItem, inItem, chosen);
      }
      return chosen;
    });

    if (!colOptions.skipMissingResurrection) {
      for (const ex of existing[sliceName]) {
        if (!ex || !ex.id) continue;
        const idStr = String(ex.id);
        if (seenIds.has(idStr) || deletedSet.has(idStr)) continue;
        const ak = altKeyFn ? altKeyFn(ex) : null;
        if (ak && seenAlts.has(ak)) continue;
        if (isTerminalOrServerApplied(ex)) {
          stateValue[sliceName].push(ex);
          seenIds.add(idStr);
          if (ak) seenAlts.add(ak);
        }
      }
    }
  };

  protectCollection('adjustments', (a) => (a.requestId ? `req_${a.requestId}` : null));
  protectCollection('loans', (l) => (l.requestId ? `req_${l.requestId}` : null));
  protectCollection('requests', (r) => (r.requestId ? `req_${r.requestId}` : null), { skipMissingResurrection: skipRequestsResurrection });
  protectCollection('leaveRequests', (lr) => (lr.originalRequestId ? `orig_${lr.originalRequestId}` : null));
  protectCollection('leaveHistory', (lh) => (lh.originalRequestId ? `orig_${lh.originalRequestId}` : null));
  protectCollection('rosters', (r) => (r.employeeId && r.month ? `${r.employeeId}_${r.month}_${r.branchId || 'all'}` : null));
}
