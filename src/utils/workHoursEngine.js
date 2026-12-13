/**
 * workHoursEngine.js
 * المحرك المركزي الموحد لحساب ساعات العمل وتفصيل الورديات (Authoritative Work Hours Engine)
 * 
 * المرجع الرياضي والبرمجي الوحيد للمنظومة لاحتساب:
 * 1. فرق التوقيت الصافي بين الدخول والخروج مع تحصين ضد أخطاء البصمات المزدوجة المتطابقة (Zero-Duration Guard).
 * 2. معالجة الورديات الليلية العابرة لمنتصف الليل بدقة وأمان.
 * 3. القواعد الموحدة لخصم ساعات الراحة (Break Deduction) لإنهاء التضارب بين الخادم والواجهة.
 * 4. توزيع الساعات (أساسي، إضافي معتمد، معلق، مرفوض) ومنع تسمم الحسابات بقيم غير رقمية (NaN).
 */

import { findEmployeeRoster, getEmployeeDaySchedule, isOffDayItem, isNoShiftDayItem } from './rosterEngine.js';
import { isBranchMatch } from './branchMatcher.js';
import { getCycleDateRange, buildCycleAttendanceTimeline } from './periodEngine.js';
import { getEmployeeCurrentApprovedLeave, getRealTodayStr } from './formatters.js';

export { buildCycleAttendanceTimeline };

/**
 * فحص ما إذا كان للموظف جدول شهري معتمد رسمي
 */
export function hasEmployeeApprovedRoster(employeeId, dateStr, state, targetBranchId = null) {
  if (!employeeId || !state) return false;
  const empIdStr = String(employeeId);
  const partition = state?._payrollPartition?._isPayrollPartition ? state._payrollPartition : null;
  const emp = partition
    ? partition.empByKey.get(empIdStr)
    : (state.employees || []).find((e) => e && (String(e.id) === empIdStr || (e.code && String(e.code) === empIdStr)));
  if (!emp) return false;

  // إذا كان الموظف مصنفاً كدوام مرن أو بدون جدول شهري
  if (emp.noMonthlySchedule || emp.isVariableHours || emp.variableHours || emp.hasNoRoster || emp.scheduleType === 'flexible' || emp.scheduleType === 'variable') {
    return false;
  }

  // البحث عن جدول معتمد رسمي لهذا الموظف والفرع المحدد دون الجداول التوليدية الافتراضية
  const roster = findEmployeeRoster(emp.id, dateStr, state, targetBranchId);
  return Boolean(
    roster &&
    !roster.isFallback &&
    (roster.status === 'approved' || roster.adminApproved === true || roster.isApproved === true || roster.branchApproved === true)
  );
}

/**
 * فحص ما إذا كان هناك إذن معتمد رسمي للموظف لتاريخ معين
 */
export function findApprovedPermission(employeeId, dateStr, state) {
  if (!employeeId || !dateStr || !state) return null;
  const empIdStr = String(employeeId);
  const targetDate = String(dateStr).slice(0, 10);
  const partition = state?._payrollPartition?._isPayrollPartition ? state._payrollPartition : null;
  const emp = partition
    ? partition.empByKey.get(empIdStr)
    : (state.employees || []).find((e) => e && (String(e.id) === empIdStr || (e.code && String(e.code) === empIdStr)));
  const empCodeStr = emp?.code ? String(emp.code) : '';

  const rawReqs = partition
    ? (partition.reqBucketsByEmp.get(emp?.id ? String(emp.id) : empIdStr)?.permissionsByDate.get(targetDate) ||
      (empCodeStr ? partition.reqBucketsByEmp.get(empCodeStr)?.permissionsByDate.get(targetDate) : null) ||
      [])
    : [
      ...(state.requests || []),
      ...(state.permissionRequests || []),
      ...(state.permissions || []),
      ...(state.employeePermissions || [])
    ];

  const dedupedById = new Map();
  for (const r of rawReqs) {
    if (!r) continue;
    const key = r.id ? String(r.id) : `${r.employeeId || ''}_${r.date || ''}_${r.startTime || ''}`;
    const prev = dedupedById.get(key);
    if (!prev) {
      dedupedById.set(key, r);
    } else {
      const pRev = Number(prev.decisionRevision) || 0;
      const cRev = Number(r.decisionRevision) || 0;
      if (cRev > pRev) {
        dedupedById.set(key, { ...prev, ...r });
      } else if (cRev === pRev) {
        const pTime = new Date(prev.decisionUpdatedAt || prev.reactivatedAt || prev.cancelledAt || prev.updatedAt || prev.approvedAt || 0).getTime() || 0;
        const cTime = new Date(r.decisionUpdatedAt || r.reactivatedAt || r.cancelledAt || r.updatedAt || r.approvedAt || 0).getTime() || 0;
        if (cTime > pTime || (cTime === pTime && (r.isCancelled || r.status === 'cancelled'))) {
          dedupedById.set(key, { ...prev, ...r });
        }
      }
    }
  }
  const allReqs = Array.from(dedupedById.values());

  return allReqs.find((r) => {
    if (!r) return false;
    const rEmpId = String(r.employeeId || r.empId || '');
    if (rEmpId !== empIdStr && (!empCodeStr || rEmpId !== empCodeStr)) return false;

    const rDate = String(r.date || r.startDate || r.effectiveDate || r.reqDate || (r.createdAt ? r.createdAt.slice(0, 10) : '')).slice(0, 10);
    if (rDate !== targetDate) return false;

    const t = String(r.type || r.requestType || r.subType || '').toLowerCase();
    const isPermType =
      t.includes('perm') ||
      t.includes('إذن') ||
      t.includes('اذن') ||
      r.permType === 'late' ||
      r.permType === 'early' ||
      t === 'late_permission' ||
      t === 'early_leave' ||
      t === 'permission';

    if (!isPermType) return false;
    if (r.voidedOnShiftDelete || r.isCancelled || r.status === 'cancelled' || r.status === 'waived' || r.status === 'rejected' || r.isRejected) return false;

    const requiresAdminOnly = Boolean(r.isExceptional || r.targetApproval === 'admin_only');
    return r.status === 'approved' || r.adminApproved === true || (!requiresAdminOnly && (r.branchApproved === true || r.managerApproved));
  }) || null;
}

/**
 * حساب مدة التواجد بالدقائق الصافية بين وقتي الدخول والخروج
 * محمي بالكامل ضد:
 * - البصمات المزدوجة في نفس التوقيت (19:30 ➔ 19:30 تعطي 0 دقيقة وليس 1440 دقيقة).
 * - الانقلاب الزمني عبر منتصف الليل.
 */
export function calcRawDurationMinutes(timeIn, timeOut, options = {}) {
  if (!timeIn || !timeOut || String(timeOut).trim() === '' || String(timeOut).trim() === '—') {
    return 0;
  }

  // 1. إذا توفرت طوابع زمنية دقيقة بالمللي ثانية (Epoch)
  if (options.startEpoch && options.endEpoch && Number(options.endEpoch) >= Number(options.startEpoch)) {
    const epochDiffMins = Math.round((Number(options.endEpoch) - Number(options.startEpoch)) / 60000);
    // حماية البصمة المزدوجة اللحظية (أقل من 60 ثانية)
    if (epochDiffMins <= 0) return 0;
    // حماية الحد الأقصى المنطقي للوردية الواحدة (24 ساعة)
    return Math.min(24 * 60, epochDiffMins);
  }

  // 2. تحليل الساعات والدقائق النصية
  const [inH, inM] = String(timeIn).trim().slice(0, 5).split(':').map(Number);
  const [outH, outM] = String(timeOut).trim().slice(0, 5).split(':').map(Number);

  if (isNaN(inH) || isNaN(outH)) return 0;

  const sMins = inH * 60 + (inM || 0);
  let eMins = outH * 60 + (outM || 0);

  // 🛡️ صمام الأمان الحاسم (Zero-Duration Anti-Bounce Guard):
  // إذا تطابق وقت الدخول والانصراف تماماً في نفس الدقيقة:
  // تعود 0 دقيقة فوراً لتفادي كارثة اعتبارها 24 ساعة عمل
  if (sMins === eMins) {
    return 0;
  }

  // فحص الورديات الليلية العابرة لمنتصف الليل:
  // تحدث الوردية الليلية إذا كان وقت الخروج أقل من الدخول (مثلاً 06:00 < 22:00)
  // أو إذا كان تاريخ الخروج يختلف صراحة عن تاريخ الدخول وتاريخ الخروج لاحق له
  const isDateCrossing = Boolean(
    options.startDate &&
    options.endDate &&
    String(options.endDate) > String(options.startDate)
  );

  const isOvernight = Boolean(
    eMins < sMins ||
    options.isOvernight ||
    isDateCrossing
  );

  if (isOvernight && eMins < sMins) {
    eMins += 24 * 60;
  }

  let durationMinutes = Math.max(0, eMins - sMins);

  // حماية السقف الزمني للوردية (لا يمكن لوردية واحدة أن تتجاوز 24 ساعة)
  if (durationMinutes > 24 * 60) {
    durationMinutes = durationMinutes % (24 * 60);
  }

  return durationMinutes;
}

/**
 * تحديد ساعات الاستراحة المعتمدة للوردية وفق سياسة المنظومة الموحدة
 */
export function resolveEffectiveBreakHours(shift, employee, rawTotalHours) {
  // 1. إذا كان الموظف لديه استراحة مسجلة صراحة في الوردية
  const hasExplicitBreak = shift && shift.breakHours !== undefined &&
    shift.breakHours !== null &&
    String(shift.breakHours).trim() !== '' &&
    String(shift.breakHours).trim() !== '—';

  if (hasExplicitBreak) {
    return Math.max(0, parseFloat(shift.breakHours) || 0);
  }

  // 2. إذا كانت هناك فترات توقف فعلية مسجلة بالمللي ثانية (Kiosk pause)
  if (shift && (shift.accumulatedPauseMs || shift.trackedBreakMs)) {
    const pauseMs = shift.accumulatedPauseMs || shift.trackedBreakMs || 0;
    const trackedBreak = Math.round((pauseMs / 3600000) * 100) / 100;
    if (trackedBreak > 0) return trackedBreak;
  }

  // 3. الاستراحة التلقائية التعاقدية من ملف الموظف:
  // تطبق فقط إذا تجاوزت مدة العمل 4.5 ساعة والموظف ليس ذا جدول مرن (noMonthlySchedule)
  const empBreak = parseFloat(
    employee?.breakHours ||
    employee?.defaultBreakHours ||
    (employee?.branchesDetails && employee.branchesDetails[0]?.breakHours) ||
    0
  );

  if (empBreak > 0 && rawTotalHours >= 4.5 && !employee?.noMonthlySchedule) {
    return Math.min(empBreak, Math.max(0, rawTotalHours - 1));
  }

  return 0;
}

/**
 * المحرك الشامل لحساب وتفصيل ساعات الوردية (الأساسية، الإضافية، المستحقة، البريك)
 * خالي تماماً من أخطاء NaN ومحصن ضد كافة حالات الحافة.
 */
export function calculateShiftMetrics(shift, state) {
  if (!shift) {
    return {
      actualWorkedHours: 0,
      regularHours: 0,
      overtimeHours: 0,
      overtimeStatus: 'none',
      isOvertimeApproved: false,
      payableHours: 0,
      permissionHours: 0,
      displayNetHours: 0,
      breakHours: 0,
      rawElapsedHours: 0,
      isCancelled: false,
      isRejectedPhoto: false,
      scheduledHours: 8,
      auditExplanation: 'لا توجد بيانات وردية'
    };
  }

  const partition = state?._payrollPartition?._isPayrollPartition ? state._payrollPartition : null;
  if (partition && partition.shiftMetricsMemo?.has(shift)) {
    return partition.shiftMetricsMemo.get(shift);
  }

  // 1. فحص حالات الإلغاء والرفض الصريح للبصمة / الوردية بأكملها (وليس مجرد رفض الساعات الإضافية)
  const statusLabelStr = typeof shift.statusLabel === 'string' ? shift.statusLabel : '';
  const isOvertimeOnlyRejection = Boolean(
    shift.rejectedOvertime ||
    shift.overtimeStatus === 'rejected' ||
    statusLabelStr.includes('إضافي مرفوض') ||
    statusLabelStr.includes('إضافي مستبعد')
  );

  const isRejected = Boolean(
    shift.status === 'cancelled' ||
    shift.status === 'rejected_photo' ||
    shift.isRejectedPhoto ||
    shift.isCancelled ||
    shift.attendanceRejected ||
    (shift.status === 'rejected' && !isOvertimeOnlyRejection) ||
    (statusLabelStr && (
      statusLabelStr.includes('ملغي') ||
      statusLabelStr.includes('بصمة مرفوضة') ||
      statusLabelStr.includes('حضور مرفوض') ||
      statusLabelStr.includes('رفض الصورة')
    ) && !statusLabelStr.includes('إضافي مرفوض') && !statusLabelStr.includes('إضافي مستبعد'))
  );

  if (isRejected) {
    return {
      actualWorkedHours: 0,
      regularHours: 0,
      overtimeHours: 0,
      overtimeStatus: 'rejected',
      isOvertimeApproved: false,
      payableHours: 0,
      permissionHours: 0,
      displayNetHours: 0,
      breakHours: parseFloat(shift.breakHours) || 0,
      rawElapsedHours: 0,
      isCancelled: true,
      isRejectedPhoto: Boolean(shift.isRejectedPhoto || shift.status === 'rejected_photo'),
      scheduledHours: 8,
      auditExplanation: 'وردية ملغاة أو مرفوضة (0 ساعة)'
    };
  }

  // 2. البحث عن الموظف
  const emp = partition
    ? (partition.empByKey.get(String(shift.employeeId || '')) || (shift.employeeCode ? partition.empByKey.get(String(shift.employeeCode)) : null))
    : (state?.employees || []).find(
      (e) => e && (String(e.id) === String(shift.employeeId) || (shift.employeeCode && String(e.code) === String(shift.employeeCode)))
    );

  const timeIn = shift.timeIn || shift.checkIn || shift.inTime || shift.startTime;
  const timeOut = shift.timeOut || shift.checkOut || shift.outTime || shift.endTime;

  let rawElapsedHours = 0;
  let effectiveBreak = 0;
  let actualWorkedHours = 0;

  const hasRealTimeOut = Boolean(
    timeOut &&
    String(timeOut).trim() !== '' &&
    String(timeOut).trim() !== '—' &&
    !String(timeOut).includes('قيد العمل') &&
    !String(timeOut).includes('غير مسجل')
  );

  if (timeIn && hasRealTimeOut) {
    const rawMins = calcRawDurationMinutes(timeIn, timeOut, {
      startDate: shift.date,
      endDate: shift.timeOutDate || shift.endDate || shift.date,
      isOvernight: shift.isOvernight,
      startEpoch: shift.startEpoch,
      endEpoch: shift.endEpoch || shift.punchEpoch
    });

    rawElapsedHours = Math.round((rawMins / 60) * 100) / 100;
    effectiveBreak = resolveEffectiveBreakHours(shift, emp, rawElapsedHours);
    actualWorkedHours = Math.max(0, Math.round((rawElapsedHours - effectiveBreak) * 100) / 100);
  } else {
    // الاعتماد على الساعات المحفوظة مسبقاً في حال عدم وجود أوقات نصية صريحة
    const base = parseFloat(
      shift._baseRawHours !== undefined
        ? shift._baseRawHours
        : shift.actualWorkedHours !== undefined
          ? shift.actualWorkedHours
          : shift.netHours !== undefined
            ? shift.netHours
            : shift.hours !== undefined
              ? shift.hours
              : shift.workHours || 0
    ) || 0;

    effectiveBreak = resolveEffectiveBreakHours(shift, emp, base);
    actualWorkedHours = (shift.actualWorkedHours !== undefined || shift.netHours !== undefined)
      ? Math.max(0, base)
      : Math.max(0, Math.round((base - effectiveBreak) * 100) / 100);
    rawElapsedHours = actualWorkedHours + effectiveBreak;
  }

  // 3. فحص ساعات الإذن المعتمد
  let permHours = 0;
  let isUnpaidPerm = Boolean(shift.isUnpaidPermission || shift.compensationType === 'unpaid');
  // فحص ما إذا كانت الوردية يدوية معتمدة من الإدارة (تعتمد ساعات العمل من فرق البصمتين فقط دون دمج أذونات قديمة ما لم يُطلب صراحة)
  const isManualAdminShift = Boolean(
    shift.isManual ||
    shift.manualPunch ||
    shift.editedByAdmin ||
    shift.isAdminCreated ||
    shift.unlinkPriorRequests ||
    shift.decoupledDay
  );
  const shouldDecouplePerm = isManualAdminShift && (shift.ignorePermissions !== false);

  if (!shouldDecouplePerm) {
    try {
      const perm = findApprovedPermission(shift.employeeId, shift.date, state);
      if (perm) {
        isUnpaidPerm = Boolean(perm.compensationType === 'unpaid' || perm.isUnpaid === true || perm.isUnpaidPermission === true);
      }
      if (perm && !perm.decoupledFromPunch && !perm.voidedOnManualPunch) {
        if (!isUnpaidPerm) {
          permHours = parseFloat(perm.hours) || 0;
          if (!permHours && perm.durationMinutes) {
            permHours = Math.round((perm.durationMinutes / 60) * 100) / 100;
          }
          if (!permHours && perm.startTime && perm.endTime) {
            const pMins = calcRawDurationMinutes(perm.startTime, perm.endTime);
            permHours = Math.round((pMins / 60) * 100) / 100;
          }
        }
      } else if (shift.permissionHours && !isUnpaidPerm && shift.hasApprovedPermission !== false) {
        // تحقق احترازي: لا تُحتسب ساعات إذن قديمة مخزنة على البصمة إذا تم إلغاء الإذن المرتبط بها
        const empIdStr = String(shift.employeeId || '');
        const targetDate = String(shift.date || '').slice(0, 10);
        const allReqs = [
          ...(state?.requests || []),
          ...(state?.permissionRequests || []),
          ...(state?.permissions || [])
        ];
        const isLinkedPermCancelled = allReqs.some((r) => {
          if (!r) return false;
          if (shift.permissionId && String(r.id) === String(shift.permissionId)) {
            return r.status === 'cancelled' || r.isCancelled === true || r.status === 'rejected' || r.isRejected === true;
          }
          const rEmp = String(r.employeeId || r.empId || '');
          const rDate = String(r.date || r.startDate || '').slice(0, 10);
          const isPerm = String(r.type || '').toLowerCase().includes('perm') || Boolean(r.permType);
          return isPerm && rEmp === empIdStr && rDate === targetDate && (r.status === 'cancelled' || r.isCancelled === true);
        });
        if (!isLinkedPermCancelled) {
          permHours = parseFloat(shift.permissionHours) || 0;
        }
      }
    } catch {
      permHours = (!isUnpaidPerm && shift.permissionHours) ? parseFloat(shift.permissionHours) || 0 : 0;
    }
  } else if (shift.includePermissionHours && shift.permissionHours && !isUnpaidPerm) {
    permHours = parseFloat(shift.permissionHours) || 0;
  }

  // 4. الساعات المقررة للوردية (Scheduled Hours)
  const isFlexibleSchedule = Boolean(
    emp?.noMonthlySchedule === true ||
    emp?.noMonthlySchedule === 'true' ||
    emp?.noMonthlySchedule === 'yes' ||
    emp?.noMonthlySchedule === 1 ||
    emp?.noMonthlySchedule === '1' ||
    emp?.isVariableHours === true ||
    emp?.isVariableHours === 'true' ||
    emp?.variableHours === true ||
    emp?.hasNoRoster === true ||
    emp?.scheduleType === 'flexible' ||
    emp?.scheduleType === 'variable'
  );

  let branchProfileHours = null;
  if (shift.branchId) {
    const branchPool = [
      ...(Array.isArray(emp?.branchesDetails) ? emp.branchesDetails : []),
      ...(Array.isArray(emp?.archivedBranchesDetails) ? emp.archivedBranchesDetails : [])
    ];
    const shiftBranchObj = (state?.branches || []).find((b) => b && isBranchMatch(shift.branchId, b)) || { id: shift.branchId, branchId: shift.branchId };
    const bd = branchPool.find((b) => b && isBranchMatch(b.branchId || b.id, shiftBranchObj));
    if (bd && bd.workHoursPerDay) branchProfileHours = parseFloat(bd.workHoursPerDay);
  }
  const profileHours = branchProfileHours || parseFloat(emp?.workHoursPerDay || emp?.workHours || (emp?.branchesDetails && emp.branchesDetails[0]?.workHoursPerDay) || 8);

  // فحص ما إذا كان للموظف جدول شهري معتمد رسمي لهذا الفرع وهذا اليوم
  const hasApprovedRoster = !isFlexibleSchedule && hasEmployeeApprovedRoster(shift.employeeId || emp?.id, shift.date, state, shift.branchId);
  const daySchedule = hasApprovedRoster ? getEmployeeDaySchedule(shift.employeeId || emp?.id, shift.date, state, shift.branchId) : null;

  const isOtherBranchDay = Boolean(daySchedule?.isOtherBranchShift);
  const isPreHireScheduleDay = Boolean(daySchedule?.isPreHire);
  const isScheduledNoShiftDay = Boolean(hasApprovedRoster && daySchedule && !isOtherBranchDay && !isPreHireScheduleDay && isNoShiftDayItem(daySchedule));
  // الخيار (أ): عند حضور الموظف بفرع الوردية وكان اليوم غير مجدول بهذا الفرع (راحة أسبوعية به)، يُعامل كعمل في يوم راحة أسبوعية
  const isScheduledOffDay = Boolean(hasApprovedRoster && daySchedule && !isScheduledNoShiftDay && !isPreHireScheduleDay && (isOffDayItem(daySchedule) || daySchedule?.isRestInTargetBranch === true));
  const hasScheduledShiftWindow = Boolean(hasApprovedRoster && !isScheduledOffDay && !isScheduledNoShiftDay && !isOtherBranchDay && !isPreHireScheduleDay && daySchedule && daySchedule.start && daySchedule.end);

  // عندما يكون للموظف جدول شهري معتمد لهذا الفرع، تُستمد مواعيد الشفت الرسمية مباشرة من الجدول المعتمد
  const schedStartStr = (hasApprovedRoster && !isScheduledOffDay && !isScheduledNoShiftDay && !isOtherBranchDay && !isPreHireScheduleDay && (daySchedule?.start || shift.scheduledStart)) || '';
  const schedEndStr = (hasApprovedRoster && !isScheduledOffDay && !isScheduledNoShiftDay && !isOtherBranchDay && !isPreHireScheduleDay && (daySchedule?.end || shift.scheduledEnd)) || '';

  let scheduledHours = profileHours;
  if (isScheduledOffDay || isScheduledNoShiftDay) {
    scheduledHours = 0;
  } else if (isOtherBranchDay) {
    scheduledHours = profileHours;
  } else if (hasApprovedRoster && hasScheduledShiftWindow && schedStartStr && schedEndStr) {
    const [sH, sM] = schedStartStr.split(':').map(Number);
    let [eH, eM] = schedEndStr.split(':').map(Number);
    if (!isNaN(sH) && !isNaN(eH)) {
      let sMins = sH * 60 + (sM || 0);
      let eMins = eH * 60 + (eM || 0);
      if (eMins <= sMins) eMins += 24 * 60;
      scheduledHours = Math.round(((eMins - sMins) / 60) * 100) / 100;
    }
  } else if (hasApprovedRoster && daySchedule && !isOtherBranchDay && !isNaN(parseFloat(daySchedule.hours)) && parseFloat(daySchedule.hours) > 0) {
    scheduledHours = parseFloat(daySchedule.hours);
  } else if (hasApprovedRoster && !isOtherBranchDay && !isFlexibleSchedule && shift.scheduledHours !== undefined) {
    scheduledHours = parseFloat(shift.scheduledHours) || profileHours;
  }

  // 5. الساعات الأساسية والإضافية
  let regularHours = 0;
  let overtimeHours = 0;

  if (actualWorkedHours === 0) {
    regularHours = 0;
    overtimeHours = 0;
  } else {
    // التحقق مما إذا كان هناك إضافي مسجل صراحة أو معتمد على الوردية
    const rawOtHours = parseFloat(shift.overtimeHours) || 0;

    // ── الحالة الأولى: موظف لديه جدول شهري معتمد (Approved Monthly Schedule) ──
    // أ) إذا حضر في يوم راحته الأسبوعية المقررة بالجدول الشهري: كافة الساعات تحتسب إضافي
    if (hasApprovedRoster && isScheduledOffDay) {
      regularHours = 0;
      overtimeHours = actualWorkedHours;
    }
    // أ.1) إذا حضر وبصم في يوم مجدول كـ "ليس له وردية":
    // تُحتسب ساعات حضوره الفعلي كساعات عمل عادية أساسية (regularHours) بسعر الساعة المعتاد + شارة تنبيه للمراجع
    else if (hasApprovedRoster && isScheduledNoShiftDay) {
      regularHours = actualWorkedHours;
      overtimeHours = (!hasRealTimeOut && shift.isManual && rawOtHours > 0) ? rawOtHours : 0;
    }
    // ب) إذا حضر في يوم عمل مجدول:
    // يتم احتساب الساعات الأساسية لتغطية ساعات الوردية المقررة أولاً (مثل 4 أو 8 ساعات)
    // وأي ساعات عمل فعلية إضافية تزيد عن ساعات الوردية المقررة تُحتسب كساعات إضافية
    else if (hasApprovedRoster && !isScheduledOffDay && !isScheduledNoShiftDay && !isOtherBranchDay && scheduledHours > 0) {
      const targetHours = scheduledHours;

      if (actualWorkedHours > targetHours) {
        regularHours = targetHours;
        overtimeHours = Math.round((actualWorkedHours - targetHours) * 100) / 100;
        if (rawOtHours > 0 && !hasRealTimeOut) {
          overtimeHours = Math.max(rawOtHours, overtimeHours);
        }
      } else {
        regularHours = actualWorkedHours;
        overtimeHours = (!hasRealTimeOut && shift.isManual && rawOtHours > 0) ? rawOtHours : 0;
      }
    }
    // ── الحالة الثانية: موظفون ليس لديهم جدول شهري معتمد / دوام حر (No Monthly Schedule) ──
    // يتم احتساب الساعات الإضافية عندما تكون ساعات العمل الفعلية أكبر من ساعات ملف الموظف
    else {
      if (actualWorkedHours > profileHours) {
        regularHours = profileHours;
        overtimeHours = Math.round((actualWorkedHours - profileHours) * 100) / 100;
        if (rawOtHours > 0 && !hasRealTimeOut) {
          overtimeHours = Math.max(rawOtHours, overtimeHours);
        }
      } else {
        regularHours = actualWorkedHours;
        overtimeHours = (!hasRealTimeOut && rawOtHours > 0) ? rawOtHours : 0;
      }
    }

    // 🛡️ صمام أمان رياضي صارم: في حالة وجود بصمتي حضور وانصراف حقيقيتين،
    // لا يمكن إطلاقاً أن يتجاوز مجموع (الأساسي + الإضافي) ساعات العمل الفعلية المجردة للبصمة
    if (hasRealTimeOut) {
      if ((regularHours + overtimeHours) > actualWorkedHours) {
        overtimeHours = Math.max(0, Math.round((actualWorkedHours - regularHours) * 100) / 100);
      }
    }
  }

  // 6. تحديد حالة الوقت الإضافي (Overtime Status) والاعتماد المركزي
  let overtimeStatus = 'none';
  if (overtimeHours > 0) {
    const dateStr = shift.date;
    const sEmpId = String(shift.employeeId || '');
    const sEmpCode = String(shift.employeeCode || emp?.code || '');
    const otSourceReqs = partition
      ? (partition.reqBucketsByEmp.get(emp?.id ? String(emp.id) : sEmpId)?.overtimeReqs ||
        (sEmpCode ? partition.reqBucketsByEmp.get(sEmpCode)?.overtimeReqs : null) ||
        [])
      : (state?.requests || []);
    const linkedOtReq = otSourceReqs.find(r => {
      if (!r) return false;
      const isOtType = r.type === 'overtime' || r.type === 'extra_hours' || r.type === 'طلب اضافي' || r.type === 'إضافي' || (parseFloat(r.overtimeHours) > 0 && String(r.id || '').includes('ot'));
      if (!isOtType) return false;
      if (r.id && (r.id === shift.linkedRequestId || r.id === shift.overtimeRequestId)) return true;
      if (shift.id && r.shiftId === shift.id) return true;
      const rEmpId = String(r.employeeId || r.empId || '');
      const rEmpCode = String(r.employeeCode || '');
      const empMatch = (
        (sEmpId && (rEmpId === sEmpId || rEmpCode === sEmpId)) ||
        (sEmpCode && (rEmpId === sEmpCode || rEmpCode === sEmpCode)) ||
        (emp?.id && (rEmpId === String(emp.id) || rEmpCode === String(emp.id))) ||
        (emp?.code && (rEmpId === String(emp.code) || rEmpCode === String(emp.code)))
      );
      const dateMatch = r.date === dateStr || r.targetDate === dateStr || r.details?.shiftDate === dateStr;
      return empMatch && dateMatch;
    });

    // 🛡️ السيادة المطلقة للتعديل اليدوي للإدارة: إذا كانت الوردية يدوية ومعتمدة من الإدارة
    // يتم فك الارتباط التام بأي طلبات رفض سابقة في مصفوفة الطلبات وتغليب قرار الإدارة
    const isManualAdminShift = Boolean(
      shift.isManual ||
      shift.manualPunch ||
      shift.editedByAdmin ||
      shift.isAdminCreated ||
      shift.unlinkPriorRequests ||
      shift.decoupledDay
    );

    // إذا كانت الوردية يدوية ولم ترفضها الإدارة صراحة على مستوى الوردية نفسها، نتجاهل أي رفض قديم خارجي في linkedOtReq
    const isShiftRejected = isManualAdminShift
      ? Boolean(shift.overtimeStatus === 'rejected' && shift.rejectedOvertime === true)
      : Boolean(shift.overtimeStatus === 'rejected' || shift.rejectedOvertime === true);
    const isReqRejected = !isManualAdminShift && Boolean(linkedOtReq && (linkedOtReq.status === 'rejected' || linkedOtReq.adminRejected === true));

    const isShiftApproved = !isShiftRejected && (
      shift.overtimeStatus === 'approved' ||
      shift.isOvertimeApproved === true ||
      (isManualAdminShift && shift.adminApproved && !isShiftRejected)
    );
    const isReqApproved = !isShiftRejected && !isReqRejected && Boolean(linkedOtReq && (linkedOtReq.status === 'approved' || linkedOtReq.adminApproved === true));

    if (isShiftRejected || isReqRejected) {
      overtimeStatus = 'rejected';
    } else if (isShiftApproved || isReqApproved) {
      overtimeStatus = 'approved';
    } else if (shift.overtimeStatus === 'pending' || (linkedOtReq && (linkedOtReq.status === 'pending' || linkedOtReq.status === 'pending_admin'))) {
      overtimeStatus = 'pending';
    } else {
      overtimeStatus = isManualAdminShift && shift.adminApproved ? 'approved' : 'pending';
    }
  }

  const isOtApproved = (overtimeStatus === 'approved');


  // 7. معالجة طلبات عدم الالتزام بالجدول (Schedule Deviation)
  if (shift.deviationStatus === 'rejected') {
    if (shift.scheduledEnd && timeIn) {
      const devMins = calcRawDurationMinutes(timeIn, shift.scheduledEnd, {
        startDate: shift.date,
        endDate: shift.date
      });
      const devHours = Math.max(0, Math.round((devMins / 60) * 100) / 100);
      actualWorkedHours = Math.max(0, Math.round((devHours - effectiveBreak) * 100) / 100);
      regularHours = actualWorkedHours;
      overtimeHours = 0;
      overtimeStatus = 'rejected';
    } else if (shift.regularHours !== undefined) {
      actualWorkedHours = parseFloat(shift.regularHours) || 0;
      regularHours = actualWorkedHours;
      overtimeHours = 0;
    }
  }

  // 8. الساعات المستحقة للصرف المالي (Payable Hours)
  let payableHours = regularHours;
  if (isOtApproved) {
    payableHours = Math.round((regularHours + overtimeHours) * 100) / 100;
  }
  if (permHours > 0) {
    payableHours = Math.round((payableHours + permHours) * 100) / 100;
  }

  // 9. الساعات الصافية للعرض (Display Hours)
  let displayNetHours = Math.round((actualWorkedHours + permHours) * 100) / 100;
  if (overtimeStatus === 'rejected') {
    displayNetHours = Math.round((regularHours + permHours) * 100) / 100;
  }

  // 10. الشرح الرياضي التوثيقي
  const auditExplanation = `الحضور: ${timeIn || '—'} ➔ الانصراف: ${timeOut || '—'} (إجمالي: ${rawElapsedHours.toFixed(2)} س) - بريك: ${effectiveBreak.toFixed(2)} س + إذن: ${permHours.toFixed(2)} س = الصافي الفعلي: ${actualWorkedHours.toFixed(2)} س (المستحق: ${payableHours.toFixed(2)} س)`;

  const isNoShiftDayWork = Boolean(isScheduledNoShiftDay && actualWorkedHours > 0);
  const metricsRes = {
    actualWorkedHours: Math.max(0, actualWorkedHours),
    regularHours: Math.max(0, regularHours),
    overtimeHours: Math.max(0, overtimeHours),
    overtimeStatus,
    isOvertimeApproved: isOtApproved,
    payableHours: Math.max(0, payableHours),
    permissionHours: Math.max(0, permHours),
    displayNetHours: Math.max(0, displayNetHours),
    breakHours: effectiveBreak,
    rawElapsedHours,
    isCancelled: false,
    isRejectedPhoto: false,
    isNoShiftDayWork,
    scheduledHours,
    auditExplanation: isNoShiftDayWork ? `${auditExplanation} [⚠️ حضور في يوم بدون وردية]` : auditExplanation
  };

  if (partition && partition.shiftMetricsMemo) {
    partition.shiftMetricsMemo.set(shift, metricsRes);
  }
  return metricsRes;
}

/**
 * الدالة المركزية الموحدة لاحتساب الساعات الفعلية المستحقة للوردية
 * استبدال كامل وآمن لـ getEffectiveShiftHours
 */
export function getAuthoritativeShiftHours(shift, state) {
  const metrics = calculateShiftMetrics(shift, state);

  // في حال وجود موظف مرن: تحسب كامل ساعاته الفعلية
  const emp = (state?.employees || []).find(
    (e) => e && (String(e.id) === String(shift?.employeeId) || (shift?.employeeCode && String(e.code) === String(shift?.employeeCode)))
  );
  const isFlex = Boolean(
    emp?.noMonthlySchedule ||
    emp?.isVariableHours ||
    emp?.variableHours ||
    emp?.hasNoRoster ||
    emp?.scheduleType === 'flexible'
  );
  if (isFlex && metrics.overtimeHours === 0) {
    return Math.round((metrics.actualWorkedHours + (metrics.permissionHours || 0)) * 100) / 100;
  }

  // للموظف العادي: ترجع الساعات الأساسية المستحقة (مع إضافة الإذن المعتمد إن وجد)
  // حيث يُحسب الإضافي في عمود الإضافي المستقل لمنع الازدواج
  return Math.round((metrics.regularHours + metrics.permissionHours) * 100) / 100;
}

/**
 * دالة فحص وتدقيق تعارضات الورديات لموظف:
 * 1. تمنع تكرار الوردية في نفس اليوم لنفس الفرع.
 * 2. تمنع التداخل الزمني التام بين أي ورديتين للموظف (سواء في نفس الفرع أو في فرعين مختلفين).
 * 3. تسمح بتسجيل أكثر من وردية في نفس اليوم طالما كانت في فروع مختلفة وبمواعيد غير متداخلة.
 */
export function checkShiftConflicts({
  employeeId,
  employeeCode = '',
  branchId = '',
  branchName = '',
  date,
  timeIn,
  timeOut,
  excludeShiftId = null,
  shifts = [],
  branches = []
}) {
  if (!employeeId || !date || !timeIn || !timeOut) {
    return { hasConflict: false };
  }

  const cleanTime = (t) => String(t || '').trim().slice(0, 5);
  const tIn = cleanTime(timeIn);
  const tOut = cleanTime(timeOut);
  if (!tIn.includes(':') || !tOut.includes(':')) {
    return { hasConflict: false };
  }

  const [candInH, candInM] = tIn.split(':').map(Number);
  const [candOutH, candOutM] = tOut.split(':').map(Number);
  let candInMins = candInH * 60 + (candInM || 0);
  let candOutMins = candOutH * 60 + (candOutM || 0);
  if (candOutMins <= candInMins) {
    candOutMins += 24 * 60; // وردية ليلية عابرة لمنتصف الليل
  }

  const targetDateStr = String(date).slice(0, 10);
  const targetDateEpoch = new Date(`${targetDateStr}T00:00:00Z`).getTime();
  const candStartEpoch = targetDateEpoch + candInMins * 60 * 1000;
  const candEndEpoch = targetDateEpoch + candOutMins * 60 * 1000;

  const targetBranchObj = (branches || []).find(
    (b) => isBranchMatch(branchId, b) || (branchName && isBranchMatch(branchName, b))
  );
  const effectiveBranchName = targetBranchObj?.name || branchName || branchId || 'الفرع المحدد';

  const empIdStr = String(employeeId);
  const empCodeStr = employeeCode ? String(employeeCode) : '';

  const otherShifts = (shifts || []).filter((s) => {
    if (!s) return false;
    if (excludeShiftId && String(s.id) === String(excludeShiftId)) return false;
    if (s.status === 'cancelled' || s.isCancelled) return false;

    const sEmpId = String(s.employeeId || '');
    const sEmpCode = s.employeeCode ? String(s.employeeCode) : '';
    const isEmpMatch = sEmpId === empIdStr || (empCodeStr && (sEmpCode === empCodeStr || sEmpId === empCodeStr));
    return isEmpMatch;
  });

  for (const s of otherShifts) {
    const sDate = String(s.date || '').slice(0, 10);
    if (!sDate) continue;

    const sIn = cleanTime(s.timeIn);
    const sOut = cleanTime(s.timeOut);
    if (!sIn.includes(':') || !sOut.includes(':')) continue;

    const [sInH, sInM] = sIn.split(':').map(Number);
    const [sOutH, sOutM] = sOut.split(':').map(Number);
    let sInMins = sInH * 60 + (sInM || 0);
    let sOutMins = sOutH * 60 + (sOutM || 0);
    if (sOutMins <= sInMins) {
      sOutMins += 24 * 60;
    }

    const sDateEpoch = new Date(`${sDate}T00:00:00Z`).getTime();
    const sStartEpoch = sDateEpoch + sInMins * 60 * 1000;
    const sEndEpoch = sDateEpoch + sOutMins * 60 * 1000;

    const sBranchObj = (branches || []).find(
      (b) => isBranchMatch(s.branchId, b) || (s.branchName && isBranchMatch(s.branchName, b))
    );
    const sBranchName = sBranchObj?.name || s.branchName || s.branchId || 'فرع آخر';

    const isSameBranch = targetBranchObj && sBranchObj
      ? targetBranchObj.id === sBranchObj.id
      : (isBranchMatch(s.branchId, targetBranchObj || { id: branchId }) || String(s.branchId) === String(branchId));

    // ── 1. التحقق الحازم من عدم تكرار الوردية في نفس اليوم وفي نفس الفرع ──
    if (isSameBranch && sDate === targetDateStr) {
      const hasDirectOverlap = candStartEpoch < sEndEpoch && sStartEpoch < candEndEpoch;
      if (hasDirectOverlap || (sIn === tIn && sOut === tOut)) {
        return {
          hasConflict: true,
          conflictType: 'same_branch_duplicate',
          conflictingShift: s,
          message: `الموظف لديه بالفعل وردية مسجلة في هذا الفرع ("${effectiveBranchName}") في نفس اليوم (${targetDateStr}) من ${sIn} إلى ${sOut}. لتعديل مواعيدها يرجى استخدام زر التعديل المخصص ✏️.`
        };
      }
    }

    // ── 2. التحقق من منع التداخل الزمني التام بين الورديات في أي فرع ──
    const hasTimeOverlap = candStartEpoch < sEndEpoch && sStartEpoch < candEndEpoch;
    if (hasTimeOverlap) {
      const isSameBranchOverlap = isSameBranch || (effectiveBranchName && sBranchName && effectiveBranchName.trim() === sBranchName.trim());
      const branchMsg = isSameBranchOverlap
        ? `في نفس الفرع ("${effectiveBranchName}")`
        : `بين فرع "${effectiveBranchName}" وفرع "${sBranchName}". لا يمكن تواجد الموظف في فرعين في نفس التوقيت`;

      const isOvernightFromPrevDay = sDate < targetDateStr && sEndEpoch > targetDateEpoch;
      const message = isOvernightFromPrevDay
        ? `تعذر التسجيل: الموظف لديه بالفعل وردية ليلية بدأت في اليوم السابق (${sDate} الساعة ${sIn}) واستمرت حتى صباح هذا اليوم (${sOut}) ${branchMsg}، وهي تغطي بالفعل ساعات العمل هذه (${tIn} إلى ${tOut}) وساعاتها محسوبة بالفعل برصيد (${s.hours || s.actualWorkedHours || 9} س). لتعديل تاريخ الوردية ليظهر في هذا اليوم بدلاً من الأمس، يرجى الضغط على زر التعديل أدناه ✏️.`
        : `تعذر التسجيل: يوجد تداخل زمني بين موعد هذه الوردية (${tIn} إلى ${tOut}) ${branchMsg} ووردية مسجلة للموظف في تاريخ (${sDate}) من (${sIn} إلى ${sOut}).`;

      return {
        hasConflict: true,
        conflictType: 'time_overlap',
        isSameBranch: isSameBranchOverlap,
        conflictingShift: s,
        message
      };
    }

    // ── 3. صمام الفارق الزمني الإلزامي بين الفروع المختلفة (لا يقل عن 10 دقائق) ──
    if (!isSameBranch) {
      const MIN_TRANSIT_BUFFER_MINUTES = 10;

      // أ. إذا كانت الوردية المراد تسجيلها تبدأ بعد انتهاء وردية الفرع الآخر
      if (candStartEpoch >= sEndEpoch) {
        const gapMins = Math.round((candStartEpoch - sEndEpoch) / 60000);
        if (gapMins < MIN_TRANSIT_BUFFER_MINUTES) {
          return {
            hasConflict: true,
            conflictType: 'transit_buffer_violation',
            conflictingShift: s,
            gapMinutes: gapMins,
            message: `تعذر التسجيل: الفارق الزمني بين انصراف الموظف من فرع "${sBranchName}" (${sOut}) وحضوره في فرع "${effectiveBranchName}" (${tIn}) هو (${gapMins} دقيقة)، وهو أقل من الحد الأدنى الإلزامي للتنقل بين الفروع (${MIN_TRANSIT_BUFFER_MINUTES} دقائق على الأقل).`
          };
        }
      }

      // ب. إذا كانت الوردية المراد تسجيلها تنتهي قبل بدء وردية الفرع الآخر
      if (candEndEpoch <= sStartEpoch) {
        const gapMins = Math.round((sStartEpoch - candEndEpoch) / 60000);
        if (gapMins < MIN_TRANSIT_BUFFER_MINUTES) {
          return {
            hasConflict: true,
            conflictType: 'transit_buffer_violation',
            conflictingShift: s,
            gapMinutes: gapMins,
            message: `تعذر التسجيل: الفارق الزمني بين انصراف الموظف من فرع "${effectiveBranchName}" (${tOut}) وحضوره بفرع "${sBranchName}" (${sIn}) هو (${gapMins} دقيقة)، وهو أقل من الحد الأدنى الإلزامي للتنقل بين الفروع (${MIN_TRANSIT_BUFFER_MINUTES} دقائق على الأقل).`
          };
        }
      }
    }
  }

  return { hasConflict: false };
}

/**
 * 🌟 المحرك المركزي الموحد لبناء السجل الزمني التراكمي الشامل للحضور والانصراف
 * يدمج بصمات الورديات الفعلية مع أيام الإجازات بجميع أنواعها وأيام الراحة الأسبوعية
 * يعتمد مركزياً على buildCycleAttendanceTimeline في periodEngine.js لضمان توحيد الحسابات
 */
export function buildUnifiedAttendanceTimeline(employee, shifts = [], state = {}, options = {}) {
  return buildCycleAttendanceTimeline(employee, shifts, state, options);
}


