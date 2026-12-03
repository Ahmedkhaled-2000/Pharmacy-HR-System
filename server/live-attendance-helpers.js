/**
 * server/live-attendance-helpers.js
 * دوال مساعدة نقية ومشتركة لحماية الورديات الحية وتوليد لقطة الحضور اللحظي الخفيفة
 */

export function isShiftTrulyClosedServer(s) {
  if (!s || typeof s !== 'object') return false;
  if (s.status === 'completed' || s.status === 'cancelled' || s.isCancelled) return true;
  return Boolean(
    s.timeOut &&
    s.timeOut !== '' &&
    s.timeOut !== '—' &&
    s.timeOut !== '-' &&
    s.timeOut !== 'قيد العمل الآن' &&
    s.timeOut !== 'قيد العمل' &&
    !s.isLiveActive
  );
}

export function buildEnrichedActiveShiftEntry({
  shiftData = null,
  shiftId = '',
  employeeId = '',
  empObj = null,
  branchId = '',
  branchName = '',
  date = '',
  time = '',
  nowEpoch = Date.now()
}) {
  const empActualId = empObj?.id || employeeId;
  const empCode = empObj?.code || '';
  const empName = empObj?.name || '';

  if (shiftData && typeof shiftData === 'object') {
    return {
      ...shiftData,
      shiftId: shiftData.shiftId || shiftId || `shift_${empActualId}_${nowEpoch}`,
      employeeId: shiftData.employeeId || empActualId,
      employeeCode: shiftData.employeeCode || empCode,
      employeeName: shiftData.employeeName || empName,
      branchId: shiftData.branchId || branchId || '',
      branchName: shiftData.branchName || branchName || '',
      date: shiftData.date || date,
      actualPunchDate: shiftData.actualPunchDate || shiftData.date || date,
      timeIn: shiftData.timeIn || time,
      startEpoch: shiftData.startEpoch || nowEpoch,
      isPaused: Boolean(shiftData.isPaused),
      isOnBreak: Boolean(shiftData.isOnBreak),
      updatedAt: nowEpoch
    };
  }

  return {
    shiftId: shiftId || `shift_${empActualId}_${nowEpoch}`,
    employeeId: empActualId,
    employeeCode: empCode,
    employeeName: empName,
    branchId: branchId || '',
    branchName: branchName || '',
    date,
    actualPunchDate: date,
    timeIn: time,
    startEpoch: nowEpoch,
    isPaused: false,
    isOnBreak: false,
    updatedAt: nowEpoch
  };
}

function getActiveShiftEpochMs(shift) {
  if (!shift || typeof shift !== 'object') return 0;
  const raw = shift.updatedAt || shift.startEpoch || shift.timestamp || 0;
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  const parsed = new Date(raw).getTime();
  return Number.isNaN(parsed) ? 0 : parsed;
}

/**
 * دمج ذري آمن للورديات النشطة عند حفظ شريحة عبر /api/settings/slice
 * يمنع مسح بصمات الحاضرين الحية من كاش جهاز قديم دون إعاقة الإغلاق الصريح للورديات
 */
export function mergeAuthoritativeActiveShiftsForSlice({
  existingActiveShifts = {},
  incomingActiveShifts = {},
  mergedShifts = [],
  endedEmpIds = [],
  employeesList = [],
  isExplicitShiftEndOperation = false,
  today = '',
  nowTime = '',
  calculateMinutesDiff = null
}) {
  const existingMap = (existingActiveShifts && typeof existingActiveShifts === 'object' && !Array.isArray(existingActiveShifts))
    ? existingActiveShifts
    : {};
  const incomingMap = (incomingActiveShifts && typeof incomingActiveShifts === 'object' && !Array.isArray(incomingActiveShifts))
    ? incomingActiveShifts
    : {};

  if (isExplicitShiftEndOperation) {
    return { activeShifts: { ...incomingMap }, preservedCount: 0 };
  }

  const endedSet = endedEmpIds instanceof Set
    ? new Set(Array.from(endedEmpIds).map(String))
    : new Set((Array.isArray(endedEmpIds) ? endedEmpIds : []).map(String));

  const shiftsArr = Array.isArray(mergedShifts) ? mergedShifts : [];
  const empsArr = Array.isArray(employeesList) ? employeesList : [];

  const result = {};
  let preservedCount = 0;

  const isClosedInShifts = (empKey, shiftObj) => {
    const sEmpIdStr = String(empKey);
    const empObj = empsArr.find(e => e && (String(e.id) === sEmpIdStr || (e.code && String(e.code) === sEmpIdStr)));
    const empActualId = empObj?.id ? String(empObj.id) : sEmpIdStr;
    const empCode = empObj?.code ? String(empObj.code) : '';

    if (endedSet.has(sEmpIdStr) || endedSet.has(empActualId) || (empCode && endedSet.has(empCode))) {
      return true;
    }

    return shiftsArr.some(s => {
      if (!s || !isShiftTrulyClosedServer(s)) return false;
      const matchesEmp = (
        String(s.employeeId) === sEmpIdStr ||
        String(s.employeeId) === empActualId ||
        (empCode && (String(s.employeeId) === empCode || String(s.employeeCode) === empCode)) ||
        (shiftObj?.shiftId && (s.id === shiftObj.shiftId || s.shiftId === shiftObj.shiftId))
      );
      if (!matchesEmp) return false;
      if (shiftObj?.shiftId && (s.id === shiftObj.shiftId || s.shiftId === shiftObj.shiftId)) return true;
      const sameBranch = (!shiftObj?.branchId || !s.branchId || String(shiftObj.branchId).trim() === String(s.branchId).trim());
      const sameDate = !shiftObj?.date || !s.date || String(shiftObj.date).slice(0, 10) === String(s.date).slice(0, 10);
      const sameTimeIn = !shiftObj?.timeIn || !s.timeIn || String(s.timeIn).slice(0, 5) === String(shiftObj.timeIn).slice(0, 5);
      return sameBranch && sameDate && sameTimeIn;
    });
  };

  // 1. قبول الشفتات النشطة الواردة غير المغلقة
  for (const [k, v] of Object.entries(incomingMap)) {
    if (!v || typeof v !== 'object') continue;
    if (isClosedInShifts(k, v)) continue;
    result[String(k)] = v;
  }

  // 2. حماية كل وردية حية قائمة على السيرفر لم تُغلق صراحةً
  for (const [empKey, existingShift] of Object.entries(existingMap)) {
    if (!existingShift || typeof existingShift !== 'object') continue;
    if (isClosedInShifts(empKey, existingShift)) continue;

    const sDate = existingShift.actualPunchDate || existingShift.date || today;
    const sTime = (existingShift.timeIn || '09:00').slice(0, 5);
    let isWithinSafetyHours = !today || sDate === today;
    if (!isWithinSafetyHours && typeof calculateMinutesDiff === 'function' && today && nowTime) {
      const diffHours = calculateMinutesDiff(sDate, sTime, today, nowTime) / 60;
      isWithinSafetyHours = (sDate === today && diffHours >= -2) || (diffHours >= -0.5 && diffHours < 20);
    } else if (!isWithinSafetyHours && Number(existingShift.startEpoch) > 1000000000000) {
      const epochAgeHours = (Date.now() - Number(existingShift.startEpoch)) / 3600000;
      isWithinSafetyHours = epochAgeHours >= -0.5 && epochAgeHours < 20;
    }

    const hasCheckIn = Boolean(existingShift.timeIn && existingShift.timeIn !== '');
    const noCheckOut = !existingShift.timeOut || existingShift.timeOut === '' || existingShift.timeOut === '—' || existingShift.timeOut === '-';
    const isNotCompleted = existingShift.status !== 'completed' && existingShift.isLiveActive !== false;

    if (!(isWithinSafetyHours && hasCheckIn && noCheckOut && isNotCompleted)) continue;

    const keyStr = String(empKey);
    const inc = result[keyStr];
    if (!inc || !inc.timeIn) {
      result[keyStr] = existingShift;
      preservedCount++;
    } else {
      const exTime = getActiveShiftEpochMs(existingShift);
      const incTime = getActiveShiftEpochMs(inc);
      if (exTime > incTime) {
        result[keyStr] = existingShift;
        preservedCount++;
      } else if ((existingShift.isPaused || existingShift.isOnBreak) && !inc.isPaused) {
        result[keyStr] = {
          ...inc,
          isPaused: true,
          isOnBreak: true,
          pauseStartEpoch: existingShift.pauseStartEpoch,
          breakStartTime: existingShift.breakStartTime
        };
      }
    }
  }

  return { activeShifts: result, preservedCount };
}

/**
 * استخراج لقطة الحضور الحي الخفيفة لليوم المحدد (< 25KB بدلاً من 11.8MB)
 */
export function buildLiveAttendanceSnapshot({
  stateData = {},
  targetDate = '',
  version = 0,
  updatedAt = null
}) {
  const cleanDate = (typeof targetDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(targetDate.trim()))
    ? targetDate.trim()
    : new Date().toISOString().slice(0, 10);

  const shiftsArr = Array.isArray(stateData?.shifts) ? stateData.shifts : [];
  const todayShifts = shiftsArr.filter((s) => {
    if (!s || typeof s !== 'object') return false;
    const sDate = s.date ? String(s.date).slice(0, 10) : '';
    const pDate = s.actualPunchDate ? String(s.actualPunchDate).slice(0, 10) : '';
    const outDate = s.timeOutDate ? String(s.timeOutDate).slice(0, 10) : '';
    return (
      sDate === cleanDate ||
      pDate === cleanDate ||
      outDate === cleanDate ||
      s.isLiveActive === true ||
      s.status === 'active'
    );
  });

  const lateArr = Array.isArray(stateData?.lateIncidents) ? stateData.lateIncidents : [];
  const todayLateIncidents = lateArr.filter((inc) => {
    if (!inc || typeof inc !== 'object') return false;
    const d = String(inc.date || inc.shiftDate || '').slice(0, 10);
    return d === cleanDate;
  });

  return {
    success: true,
    version: Number(version) || 0,
    updated_at: updatedAt || null,
    date: cleanDate,
    activeShifts: (stateData?.activeShifts && typeof stateData.activeShifts === 'object') ? stateData.activeShifts : {},
    todayShifts,
    todayLateIncidents,
    _endedShiftEmpIds: Array.isArray(stateData?._endedShiftEmpIds) ? stateData._endedShiftEmpIds : []
  };
}

/**
 * كشف إعادة إرسال بصمة قديمة أو مكررة من طابور الأوفلاين (Offline Outbox Replay)
 * لمنع إنشاء ورديات شبحية متأخرة أو تلويث activeShifts لليوم الحالي.
 */
export function detectStaleOrDuplicatePunchReplay({
  currentShifts = [],
  possibleKeys = new Set(),
  targetDate = '',
  targetTime = '',
  candidateOpen = null,
  actionType = 'check_in',
  calculateMinutesDiff = null
}) {
  const cleanDate = String(targetDate || '').slice(0, 10);
  const cleanTime = String(targetTime || '').slice(0, 5);
  if (!cleanDate || !cleanTime || typeof calculateMinutesDiff !== 'function') {
    return { isReplay: false, reason: null, existingShift: null };
  }

  const keysSet = possibleKeys instanceof Set
    ? possibleKeys
    : new Set(Array.isArray(possibleKeys) ? possibleKeys.map(String) : []);

  const isCheckIn = actionType === 'check_in' || actionType === 'start_shift';
  const isCheckOut = actionType === 'check_out' || actionType === 'stop_shift';

  // 1. إذا كانت هناك وردية نشطة حالياً أحدث زمنياً من البصمة الواردة (diffMinutes < 0)
  if (candidateOpen && candidateOpen.date && (isCheckIn || isCheckOut)) {
    const openDate = String(candidateOpen.date).slice(0, 10);
    const openTime = String(candidateOpen.timeIn || '00:00').slice(0, 5);
    const diffMinutes = calculateMinutesDiff(openDate, openTime, cleanDate, cleanTime);
    if (Number.isFinite(diffMinutes) && diffMinutes < 0) {
      return {
        isReplay: true,
        reason: 'older_than_active_shift',
        existingShift: candidateOpen,
        diffMinutes
      };
    }
  }

  // 2. التحقق من وجود بصمة حضور أو انصراف مسجلة بالفعل في نفس التاريخ وضمن هامش ±5 دقائق
  const shiftsArr = Array.isArray(currentShifts) ? currentShifts : [];
  for (const s of shiftsArr) {
    if (!s || typeof s !== 'object') continue;
    if (s.isCancelled === true || s.rejected === true || s.status === 'rejected' || s.status === 'cancelled') {
      continue;
    }

    const matchesEmp = keysSet.has(String(s.employeeId || '')) ||
      (s.employeeCode && keysSet.has(String(s.employeeCode)));
    if (!matchesEmp) continue;

    if (isCheckIn) {
      const sDate = String(s.date || '').slice(0, 10);
      const sTimeIn = String(s.timeIn || '').slice(0, 5);
      if (sDate === cleanDate && /^\d{2}:\d{2}$/.test(sTimeIn)) {
        const diff = Math.abs(calculateMinutesDiff(cleanDate, sTimeIn, cleanDate, cleanTime));
        if (Number.isFinite(diff) && diff <= 5) {
          return {
            isReplay: true,
            reason: 'duplicate_historical_punch',
            existingShift: s,
            diffMinutes: diff
          };
        }
      }
    } else if (isCheckOut) {
      const outDate = String(s.timeOutDate || s.date || '').slice(0, 10);
      const sTimeOut = String(s.timeOut || '').slice(0, 5);
      if (outDate === cleanDate && /^\d{2}:\d{2}$/.test(sTimeOut)) {
        const diff = Math.abs(calculateMinutesDiff(cleanDate, sTimeOut, cleanDate, cleanTime));
        if (Number.isFinite(diff) && diff <= 5) {
          return {
            isReplay: true,
            reason: 'duplicate_historical_checkout',
            existingShift: s,
            diffMinutes: diff
          };
        }
      }
    }
  }

  return { isReplay: false, reason: null, existingShift: null };
}
