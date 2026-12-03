/**
 * secondmentEngine.js
 * محرك إدارة الانتدابات والنقل بين الفروع في نظام الـ HR
 * 
 * الميزات:
 * 1. استعلام الانتدابات النشطة والمحددة زمنياً أو المفتوحة
 * 2. التحقق من انتماء الموظف للفرع المنتدب إليه خلال فترة الانتداب
 * 3. استخراج جداول الانتداب أو تعيين نظام المواعيد المتغيرة
 * 4. حساب ساعات العمل المنجزة في الفرع المنتدب إليه والأجر المستحق وبدل الانتداب
 */

import { fmt, getRealTodayStr, arabicWeekday } from './formatters.js';
import { calculateRatesAndSalaries } from './branchMatcher.js';
import { getCycleDateRange } from './periodEngine.js';

/**
 * فحص ما إذا كان الانتداب منتهي الصلاحية تاريخياً أو إدارياً
 */
export function isSecondmentExpired(sec, todayStr = null) {
  if (!sec) return true;
  if (['EXPIRED', 'RECALLED', 'CANCELLED'].includes(sec.status)) return true;
  // 🛡️ النقل الدائم ليس انتداباً ويعتبر منتهياً بالنسبة لدوال فحص الانتداب
  if (sec.assignmentType === 'permanent_transfer' || sec.status === 'TRANSFERRED') return true;
  if (sec.assignmentType === 'open_ended' || !sec.endDate) return false;
  const today = todayStr || (typeof getRealTodayStr === 'function' ? getRealTodayStr() : new Date().toISOString().slice(0, 10));
  const end = String(sec.endDate).slice(0, 10);
  return end < today;
}

/**
 * فحص ما إذا كان قرار الانتداب يغطي تاريخاً معيناً أو شهراً كاملاً
 * يدعم:
 * 1. يوم محدد: 'YYYY-MM-DD'
 * 2. شهر كامل: 'YYYY-MM' (تداخل في أي يوم من أيام الشهر)
 * 3. القيمة الافتراضية (null): تاريخ اليوم
 * 4. خيارات إضافية: { currentActiveOnly: true } لاستبعاد أي انتداب انتهى في الماضي
 */
export function isDateOrPeriodCovered(sec, targetDateOrPeriod = null, options = {}) {
  if (!sec) return false;
  if (['CANCELLED'].includes(sec.status)) return false;

  const today = typeof getRealTodayStr === 'function' ? getRealTodayStr() : new Date().toISOString().slice(0, 10);
  const start = sec.startDate ? String(sec.startDate).slice(0, 10) : null;
  const end = sec.endDate ? String(sec.endDate).slice(0, 10) : null;

  // إذا تم استدعاء أو إلغاء الانتداب مبكراً
  const recallDate = sec.recalledAt ? String(sec.recalledAt).slice(0, 10) : null;
  const effectiveEnd = recallDate && end ? (recallDate < end ? recallDate : end) : (recallDate || end);

  // 1. إذا لم يُمرر تاريخ أو فترة، يُفحص بالنسبة لتاريخ اليوم الحالي
  if (!targetDateOrPeriod) {
    if (sec.status === 'RECALLED' || sec.status === 'EXPIRED') return false;
    if (start && start > today) return false;
    if (effectiveEnd && effectiveEnd < today) return false;
    return true;
  }

  const str = String(targetDateOrPeriod).trim();

  // 2. إذا كان الفحص لشهر كامل (مثل: '2026-11' أو '2026-9')
  if (/^\d{4}-\d{1,2}$/.test(str)) {
    const orgSettings = options.orgSettings || options.state?.orgSettings || {};
    const cycleRange = getCycleDateRange(str, orgSettings);

    const cycleStart = cycleRange?.startDate || `${str}-01`;
    const cycleEnd = cycleRange?.endDate || `${str}-31`;

    // شرط التداخل مع دورة الرواتب الفعلية:
    // يبدأ قبل نهاية الدورة، وينتهي بعد بداية الدورة (أو مستمر/مفتوح)
    if (start && start > cycleEnd) return false;
    if (effectiveEnd && effectiveEnd < cycleStart) return false;

    // 🛡️ صمام الأمان الفوري: إذا كان المطلوب الكادر النشط فقط وكان الانتداب قد انتهى قبل اليوم
    if (options.currentActiveOnly) {
      if (effectiveEnd && effectiveEnd < today) return false;
      if (sec.status === 'EXPIRED' || sec.status === 'RECALLED') return false;
    }

    return true;
  }

  // 3. إذا كان الفحص لتاريخ يوم محدد (مثل: '2026-11-11')
  const targetDate = str.slice(0, 10);
  if (start && start > targetDate) return false;
  if (effectiveEnd && effectiveEnd < targetDate) return false;
  if (sec.status === 'RECALLED' && recallDate && targetDate >= recallDate) return false;

  return true;
}

/**
 * حساب بدل الانتداب النسبي (Pro-Rata) للدورات المتقاطعة (Cross-Cycle)
 * عندما يمتد الانتداب عبر أكثر من دورة رواتب (أو يبدأ/ينتهي في منتصف الدورة)
 * يُحسب البدل المستحق للدورة بناءً على نسبة الأيام الواقعة داخل حدود دورة الصرف
 * 
 * @param {Object} sec - كائن الانتداب
 * @param {string} cycleStartDate - بداية دورة الرواتب (YYYY-MM-DD)
 * @param {string} cycleEndDate - نهاية دورة الرواتب (YYYY-MM-DD)
 * @returns {Object} { daysInCycle, totalDays, apportionedAllowance }
 */
export function calculateApportionedSecondmentAllowance(sec, cycleStartDate, cycleEndDate) {
  if (!sec) return { daysInCycle: 0, totalDays: 0, apportionedAllowance: 0 };
  const allowance = parseFloat(sec.secondmentAllowance || sec.allowance || 0) || 0;
  if (allowance <= 0) return { daysInCycle: 0, totalDays: 0, apportionedAllowance: 0 };

  const start = sec.startDate ? String(sec.startDate).slice(0, 10) : null;
  const rawEnd = sec.endDate ? String(sec.endDate).slice(0, 10) : null;
  const recallDate = sec.recalledAt ? String(sec.recalledAt).slice(0, 10) : null;
  const effectiveEnd = recallDate && rawEnd ? (recallDate < rawEnd ? recallDate : rawEnd) : (recallDate || rawEnd);

  // إذا لم يكن هناك تاريخ بداية، لا يمكن حساب الأيام بدقة
  if (!start) {
    return { daysInCycle: 0, totalDays: 0, apportionedAllowance: allowance };
  }

  // إذا كان الانتداب مفتوحاً ولم يُحدد تاريخ نهاية:
  if (!effectiveEnd) {
    // إذا كان يبدأ بعد نهاية دورة الصرف
    if (cycleEndDate && start > cycleEndDate) {
      return { daysInCycle: 0, totalDays: 0, apportionedAllowance: 0 };
    }
    return { daysInCycle: 30, totalDays: 30, apportionedAllowance: allowance };
  }

  // حساب إجمالي أيام الانتداب الفعلية (شاملة البداية والنهاية)
  const dStart = new Date(start + 'T00:00:00Z');
  const dEnd = new Date(effectiveEnd + 'T00:00:00Z');
  const totalDays = Math.max(1, Math.round((dEnd - dStart) / (1000 * 60 * 60 * 24)) + 1);

  // حساب التقاطع مع دورة الصرف
  const cStart = cycleStartDate ? String(cycleStartDate).slice(0, 10) : start;
  const cEnd = cycleEndDate ? String(cycleEndDate).slice(0, 10) : effectiveEnd;

  const overlapStart = start > cStart ? start : cStart;
  const overlapEnd = effectiveEnd < cEnd ? effectiveEnd : cEnd;

  if (overlapStart > overlapEnd) {
    return { daysInCycle: 0, totalDays, apportionedAllowance: 0 };
  }

  const dOverlapStart = new Date(overlapStart + 'T00:00:00Z');
  const dOverlapEnd = new Date(overlapEnd + 'T00:00:00Z');
  const daysInCycle = Math.round((dOverlapEnd - dOverlapStart) / (1000 * 60 * 60 * 24)) + 1;

  const apportionedAllowance = Math.round((allowance * daysInCycle / totalDays) * 100) / 100;

  return {
    daysInCycle,
    totalDays,
    apportionedAllowance
  };
}

/**
 * جلب وثيقة الانتداب النشطة لموظف في تاريخ معين أو شهر معين (أو اليوم)
 */
export function getActiveSecondment(employeeId, dateStr = null, state = null, options = {}) {
  if (!employeeId || !state || !state.secondments) return null;
  const empIdStr = String(employeeId).trim();
  const today = typeof getRealTodayStr === 'function' ? getRealTodayStr() : new Date().toISOString().slice(0, 10);
  const partition = state?._payrollPartition?._isPayrollPartition ? state._payrollPartition : null;
  const sourceList = partition ? (partition.secondmentsByEmp.get(empIdStr) || []) : (state.secondments || []);

  return sourceList.find((sec) => {
    if (!sec || sec.status === 'CANCELLED') return false;

    // 🛡️ صمام الأمان الفوري: النقل النهائي ليس انتداباً ولا يُعامل ككائن انتداب نهائياً
    if (sec.assignmentType === 'permanent_transfer' || sec.status === 'TRANSFERRED' || sec.status === 'SCHEDULED') {
      return false;
    }

    // إذا لم يُمرر تاريخ محدد وكان الانتداب منتهياً صراحة
    if (!dateStr && isSecondmentExpired(sec, today)) return false;

    const matchEmp =
      (empIdStr && String(sec.employeeId).trim() === empIdStr) ||
      (sec.employeeCode && String(sec.employeeCode).trim() === empIdStr) ||
      (sec.employeeId && String(sec.employeeId).trim() === empIdStr);
    if (!matchEmp) return false;

    return isDateOrPeriodCovered(sec, dateStr, options);
  }) || null;
}

/**
 * فحص ما إذا كان الموظف في حالة انتداب نشطة حالياً
 */
export function isEmployeeSeconded(employeeId, dateStr = null, state = null, options = {}) {
  return Boolean(getActiveSecondment(employeeId, dateStr, state, options));
}

/**
 * جلب جميع الموظفين المنتدبين حالياً لفرع معين (يدعم اليوم المحدد أو الشهر الكامل)
 */
export function getSecondedEmployeesForBranch(branchId, dateStr = null, state = null, options = {}) {
  if (!branchId || !state || !state.secondments) return [];
  const bIdStr = String(branchId).trim();
  const today = typeof getRealTodayStr === 'function' ? getRealTodayStr() : new Date().toISOString().slice(0, 10);

  const activeSecs = (state.secondments || []).filter((sec) => {
    if (!sec || sec.status === 'CANCELLED') return false;
    // 🛡️ استبعاد النقل الدائم والمجدول من قائمة المنتدبين للفرع
    if (sec.assignmentType === 'permanent_transfer' || sec.status === 'TRANSFERRED' || sec.status === 'SCHEDULED') {
      return false;
    }
    if (String(sec.targetBranchId).trim() !== bIdStr) return false;

    // استبعاد الانتدابات المنتهية تاريخياً إذا كان الفحص للكادر الحالي
    if (options.currentActiveOnly && isSecondmentExpired(sec, today)) return false;

    return isDateOrPeriodCovered(sec, dateStr, options);
  });

  const employees = state.employees || [];
  return activeSecs.map((sec) => {
    const emp = employees.find((e) => e && (
      String(e.id).trim() === String(sec.employeeId).trim() ||
      (sec.employeeCode && String(e.code).trim() === String(sec.employeeCode).trim()) ||
      (sec.employeeId && e.code && String(sec.employeeId).trim() === String(e.code).trim())
    ));
    if (!emp) return null;
    return {
      ...emp,
      secondment: sec,
      secondmentInfo: sec,
      isSeconded: true,
      isSecondedToThisBranch: true,
      secondedToBranchId: sec.targetBranchId,
      secondedToBranchName: sec.targetBranchName,
      secondmentStartDate: sec.startDate,
      secondmentEndDate: sec.endDate,
      secondmentScheduleType: sec.scheduleType || 'variable',
      secondmentSchedule: sec.schedule || null
    };
  }).filter(Boolean);
}

/**
 * فحص شامل لما إذا كان الموظف ينتمي للفرع (أساسي، متعدد، أو منتدب)
 * يدعم التواريخ المفردة والشهور الكاملة
 */
export function isEmployeeInBranchWithSecondment(employee, branchId, dateStr = null, state = null, options = {}) {
  if (!employee || !branchId) return false;
  const bIdStr = String(branchId).trim();
  const today = typeof getRealTodayStr === 'function' ? getRealTodayStr() : new Date().toISOString().slice(0, 10);

  // 1. فرع أساسي
  if (String(employee.branchId).trim() === bIdStr) return true;

  // 2. فروع إضافية
  if (employee.branchesDetails && employee.branchesDetails.some((bd) => {
    if (!bd || bd.isResigned || bd.resigned || bd.status === 'resigned' || bd.status === 'cycle_terminated' || bd.isTerminatedInCycle) return false;
    return String(bd.branchId).trim() === bIdStr;
  })) {
    return true;
  }

  // 3. انتداب نشط (يغطي هذا اليوم أو هذا الشهر)
  if (state && Array.isArray(state.secondments)) {
    const empId = String(employee.id || '').trim();
    const empCode = String(employee.code || '').trim();
    const hasSec = (state.secondments || []).some((sec) => {
      if (!sec || sec.status === 'CANCELLED') return false;
      // 🛡️ استبعاد النقل الدائم والمجدول
      if (sec.assignmentType === 'permanent_transfer' || sec.status === 'TRANSFERRED' || sec.status === 'SCHEDULED') {
        return false;
      }
      if (String(sec.targetBranchId).trim() !== bIdStr) return false;
      if (options.currentActiveOnly && isSecondmentExpired(sec, today)) return false;

      const matchEmp = (empId && String(sec.employeeId).trim() === empId) ||
        (empCode && String(sec.employeeCode).trim() === empCode) ||
        (empCode && String(sec.employeeId).trim() === empCode) ||
        (empId && String(sec.employeeCode).trim() === empId);
      if (!matchEmp) return false;
      return isDateOrPeriodCovered(sec, dateStr, options);
    });
    if (hasSec) return true;
  }

  return false;
}

/**
 * جلب سجل النقل الدائم للموظف إن وجد
 */
export function getActivePermanentTransfer(employeeId, state = null) {
  if (!employeeId || !state || !state.secondments) return null;
  const empIdStr = String(employeeId).trim();
  return (state.secondments || []).find((s) => {
    if (!s || s.status === 'CANCELLED') return false;
    if (s.assignmentType !== 'permanent_transfer' && s.status !== 'TRANSFERRED') return false;
    const matchEmp = (empIdStr && String(s.employeeId).trim() === empIdStr) ||
      (s.employeeCode && String(s.employeeCode).trim() === empIdStr);
    return Boolean(matchEmp);
  }) || null;
}

/**
 * استخراج جدول الانتداب لتاريخ معين إن وجد
 */
export function getSecondmentScheduleForDate(employeeId, dateStr, state) {
  const sec = getActiveSecondment(employeeId, dateStr, state);
  if (!sec) return null;

  // إذا كان الانتداب بمواعيد متغيرة (بدون جدول)
  if (sec.scheduleType === 'variable') {
    return {
      type: 'variable',
      isVariable: true,
      isOff: false,
      isSecondment: true,
      branchId: sec.targetBranchId,
      branchName: sec.targetBranchName,
      hourlyRate: parseFloat(sec.hourlyRate) || null,
      label: `دوام متغير (انتداب - ${sec.targetBranchName || 'الفرع المستضيف'})`,
      secondmentId: sec.id
    };
  }

  // إذا كان بجدول محدد
  if (sec.schedule && typeof sec.schedule === 'object') {
    const targetDate = String(dateStr).slice(0, 10);
    let daySch = sec.schedule[targetDate];
    if (!daySch && typeof arabicWeekday === 'function') {
      const dayName = arabicWeekday(targetDate);
      if (dayName && sec.schedule[dayName]) daySch = sec.schedule[dayName];
    }
    if (daySch) {
      const isOff = daySch.type === 'off' || daySch.isOff === true;
      return {
        ...daySch,
        isOff,
        type: isOff ? 'off' : 'shift',
        isSecondment: true,
        branchId: sec.targetBranchId,
        branchName: sec.targetBranchName,
        hourlyRate: parseFloat(sec.hourlyRate) || null,
        label: daySch.label || (isOff ? 'راحة (انتداب)' : `وردية انتداب (${sec.targetBranchName || 'الفرع المستضيف'})`),
        secondmentId: sec.id
      };
    }
  }

  return null;
}

/**
 * حساب ساعات العمل والرواتب للفرع المنتدب إليه
 */
export function calculateSecondmentBranchEarnings({
  employee,
  secondment,
  shifts = [],
  fromDate = null,
  toDate = null
}) {
  if (!employee || !secondment) {
    return { totalHours: 0, shiftsCount: 0, baseEarnings: 0, allowance: 0, netSecondmentPay: 0 };
  }

  const bIdStr = String(secondment.targetBranchId);
  const empIdStr = String(employee.id);
  const empCodeStr = employee.code ? String(employee.code) : '';

  // فلترة الشفتات المنفذة في الفرع المنتدب إليه ضمن نطاق التاريخ وفترة الانتداب
  const targetShifts = shifts.filter((s) => {
    if (!s || !s.date) return false;
    const matchEmp = String(s.employeeId) === empIdStr || (empCodeStr && String(s.employeeCode) === empCodeStr);
    if (!matchEmp) return false;

    // الفرع
    const matchBranch = String(s.branchId) === bIdStr;
    if (!matchBranch) return false;

    // فترة الانتداب
    if (secondment.startDate && s.date < secondment.startDate) return false;
    if (secondment.endDate && s.date > secondment.endDate) return false;

    // نطاق الفحص
    if (fromDate && s.date < fromDate) return false;
    if (toDate && s.date > toDate) return false;

    return true;
  });

  // حساب إجمالي الساعات
  const totalHours = targetShifts.reduce((acc, s) => {
    const h = parseFloat(s.hours || s.actualWorkedHours || s.regularHours) || 0;
    return acc + h;
  }, 0);

  // تحديد أجر الساعة وفق المعادلة القياسية لنظام الأجور بالصيدليات
  let hourlyRate = parseFloat(secondment.hourlyRate) || 0;
  const monthlyRate = parseFloat(secondment.monthlyHourlyRate) || 0;
  const workHoursPerDay = parseFloat(employee.workHoursPerDay || employee.workHours) || 8;
  const workDaysPerMonth = parseFloat(employee.workDaysPerMonth || employee.workDays) || 26;

  if (monthlyRate >= 150 || hourlyRate >= 150) {
    // تطبيق النمط 2 القياسي بالصيدليات: سعر الساعة الشهري (مثلاً 600 ج.م)
    const inputRate = monthlyRate >= 150 ? monthlyRate : hourlyRate;
    const calc = calculateRatesAndSalaries({
      salaryInput: inputRate,
      workHoursPerDay,
      workDaysPerMonth
    });
    hourlyRate = calc.hourlyRate;
  } else if (!hourlyRate) {
    // استنتاج سعر الساعة من الراتب الأساسي
    const baseSal = parseFloat(employee.salary) || 0;
    const calc = calculateRatesAndSalaries({
      salaryInput: baseSal,
      workHoursPerDay,
      workDaysPerMonth
    });
    hourlyRate = calc.hourlyRate;
  }

  const baseEarnings = Math.round(totalHours * hourlyRate * 100) / 100;
  const allowance = parseFloat(secondment.secondmentAllowance) || 0;
  const netSecondmentPay = Math.round((baseEarnings + allowance) * 100) / 100;

  return {
    totalHours: Math.round(totalHours * 100) / 100,
    shiftsCount: targetShifts.length,
    hourlyRate: Math.round(hourlyRate * 100) / 100,
    baseEarnings,
    allowance,
    netSecondmentPay
  };
}

/**
 * حساب أجر الساعة الأساسي التقديري للموظف من راتبه وساعات عمله
 */
export function calculateEmployeeBaseHourlyRate(employee) {
  if (!employee) return 0;
  const baseSal = parseFloat(employee.salary) || 0;
  const workDays = parseFloat(employee.workDaysPerMonth || employee.workDays) || 26;
  const workHours = parseFloat(employee.workHoursPerDay || employee.workHours) || 8;
  const calc = calculateRatesAndSalaries({
    salaryInput: baseSal,
    workHoursPerDay: workHours,
    workDaysPerMonth: workDays
  });
  return calc.hourlyRate || 0;
}

/**
 * تنسيق فترة الانتداب لعرضها في الشارات والجداول
 */
export function formatSecondmentPeriodText(sec) {
  if (!sec) return '';
  if (sec.assignmentType === 'permanent_transfer' || sec.status === 'TRANSFERRED') {
    return `نقل نهائي اعتباراً من ${sec.startDate || '—'}`;
  }
  if (sec.assignmentType === 'open_ended' || !sec.endDate) {
    return `من ${sec.startDate || '—'} (فترة مفتوحة)`;
  }
  return `من ${sec.startDate || '—'} حتى ${sec.endDate || '—'}`;
}

/**
 * كشف تضارب مواعيد العمل بين الفرع الأساسي والفرع المنتدب إليه
 * يفحص التداخل الزمني في نفس اليوم لكل أيام الوردية المحددة
 */
export function detectSecondmentScheduleConflicts({
  employee,
  targetBranchId,
  proposedSchedule,
  state = null
}) {
  if (!employee || !proposedSchedule || typeof proposedSchedule !== 'object') {
    return { hasConflict: false, conflicts: [], conflictCount: 0 };
  }

  const conflicts = [];
  const homeBranchId = String(employee.branchId || '');
  const homeBranchName = employee.branchName || 'الفرع الأساسي';

  // تحويل الوقت إلى دقائق من منتصف الليل للمقارنة
  const toMinutes = (timeStr) => {
    if (!timeStr || typeof timeStr !== 'string') return null;
    const [h, m] = timeStr.trim().slice(0, 5).split(':').map(Number);
    if (isNaN(h)) return null;
    return h * 60 + (m || 0);
  };

  // فحص التداخل بين فترتين زمنيتين مع دعم الورديات الليلية
  const checkIntervalOverlap = (s1Str, e1Str, s2Str, e2Str) => {
    let s1 = toMinutes(s1Str);
    let e1 = toMinutes(e1Str);
    let s2 = toMinutes(s2Str);
    let e2 = toMinutes(e2Str);

    if (s1 === null || e1 === null || s2 === null || e2 === null) return false;

    // معالجة الورديات الليلية العابرة لمنتصف الليل
    if (e1 <= s1) e1 += 24 * 60;
    if (e2 <= s2) e2 += 24 * 60;

    // فحص التداخل الأساسي: max(start) < min(end)
    return Math.max(s1, s2) < Math.min(e1, e2);
  };

  // جلب الروستر المعتمد للفرع الأساسي للموظف
  const homeRoster = (state?.rosters || []).find((r) => {
    if (!r) return false;
    const matchEmp = String(r.employeeId) === String(employee.id) || (employee.code && String(r.employeeCode) === String(employee.code));
    if (!matchEmp) return false;
    const matchBranch = String(r.branchId) === homeBranchId;
    return matchBranch && r.status !== 'rejected';
  });

  const homeSchedule = homeRoster?.schedule || employee.workSchedule || {};

  // فحص الأيام (أيام أسبوعية أو تواريخ محددة)
  const proposedEntries = Object.entries(proposedSchedule);
  proposedEntries.forEach(([dayOrDate, propShift]) => {
    if (!propShift || propShift.isOff || propShift.type === 'off' || !propShift.start || !propShift.end) {
      return;
    }

    // البحث عن وردية الفرع الأساسي لهذا اليوم
    let homeShift = homeSchedule[dayOrDate];
    if (!homeShift && typeof arabicWeekday === 'function' && /^\d{4}-\d{2}-\d{2}$/.test(dayOrDate)) {
      const arDay = arabicWeekday(dayOrDate);
      if (arDay && homeSchedule[arDay]) homeShift = homeSchedule[arDay];
    }

    if (homeShift && !homeShift.isOff && homeShift.type !== 'off' && homeShift.start && homeShift.end) {
      const isOverlap = checkIntervalOverlap(homeShift.start, homeShift.end, propShift.start, propShift.end);
      if (isOverlap) {
        conflicts.push({
          dayOrDate,
          homeBranchName,
          homeShift: { start: homeShift.start, end: homeShift.end, hours: homeShift.hours || 8 },
          targetShift: { start: propShift.start, end: propShift.end, hours: propShift.hours || 8 },
          reason: `تداخل بين دوام الفرع الأساسي (${homeShift.start} - ${homeShift.end}) ودوام الانتداب (${propShift.start} - ${propShift.end})`
        });
      }
    }
  });

  return {
    hasConflict: conflicts.length > 0,
    conflicts,
    conflictCount: conflicts.length
  };
}
