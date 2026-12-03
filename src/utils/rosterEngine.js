import { arabicWeekday, isEmployeeActive } from './formatters.js';
export { arabicWeekday };
import { getRealTodayStr } from './timeEngine.js';
import { getActivePayrollMonth, getCycleDateRange, extractPayrollSettings } from './periodEngine.js';
import { getActiveSecondment, isDateOrPeriodCovered, isEmployeeInBranchWithSecondment } from './secondmentEngine.js';

export const AR_WEEKDAYS_MAP = {
  0: ['sunday', ' الأحد', 'الأحد', 'الاحد'],
  1: ['monday', 'الاثنين', 'الإثنين', ' الاثنين'],
  2: ['tuesday', 'الثلاثاء', ' الثلاثاء'],
  3: ['wednesday', 'الأربعاء', 'الاربعاء', ' الأربعاء'],
  4: ['thursday', 'الخميس', ' الخميس'],
  5: ['friday', 'الجمعة', ' الجمعة'],
  6: ['saturday', 'السبت', ' السبت']
};

export const DEFAULT_WEEKLY_SCHEDULE = {
  'السبت': { type: 'no_shift', isOff: false, isNoShift: true, start: '', end: '', hours: 0 },
  'الأحد': { type: 'no_shift', isOff: false, isNoShift: true, start: '', end: '', hours: 0 },
  'الاثنين': { type: 'no_shift', isOff: false, isNoShift: true, start: '', end: '', hours: 0 },
  'الثلاثاء': { type: 'no_shift', isOff: false, isNoShift: true, start: '', end: '', hours: 0 },
  'الأربعاء': { type: 'no_shift', isOff: false, isNoShift: true, start: '', end: '', hours: 0 },
  'الخميس': { type: 'no_shift', isOff: false, isNoShift: true, start: '', end: '', hours: 0 },
  'الجمعة': { type: 'no_shift', isOff: false, isNoShift: true, start: '', end: '', hours: 0 }
};

export const ROSTER_DAY_TYPES = Object.freeze({
  SHIFT: 'shift',
  OFF: 'off',
  NO_SHIFT: 'no_shift'
});

/**
 * فحص ما إذا كان اليوم مصنفاً كـ "ليس له وردية" (بدون ساعات مدفوعة وبدون غياب)
 */
export function isNoShiftDayItem(item) {
  if (!item || typeof item !== 'object') return false;
  const t = String(item.type || '').trim();
  return t === 'no_shift' || t === 'ليس له وردية' || item.isNoShift === true;
}

/**
 * فحص ما إذا كان اليوم راحة أسبوعية مجدولة (وليس "ليس له وردية")
 */
export function isOffDayItem(item) {
  if (!item || typeof item !== 'object') return false;
  if (isNoShiftDayItem(item)) return false;
  const t = String(item.type || '').trim();
  return t === 'off' || t === 'راحة' || item.isOff === true;
}

/**
 * تحديد التصنيف المعياري لليوم ('shift' | 'off' | 'no_shift')
 */
export function resolveDayItemType(item) {
  if (isNoShiftDayItem(item)) return ROSTER_DAY_TYPES.NO_SHIFT;
  if (isOffDayItem(item)) return ROSTER_DAY_TYPES.OFF;
  return ROSTER_DAY_TYPES.SHIFT;
}

/**
 * بناء كائن معياري ليوم غير عامل (راحة أسبوعية أو ليس له وردية)
 */
export function buildNonWorkingDayItem(dayType, baseMeta = {}) {
  const isNoShift = dayType === ROSTER_DAY_TYPES.NO_SHIFT;
  return {
    ...baseMeta,
    type: isNoShift ? ROSTER_DAY_TYPES.NO_SHIFT : ROSTER_DAY_TYPES.OFF,
    isOff: !isNoShift,
    isNoShift,
    start: '',
    end: '',
    hours: 0,
    shifts: [],
    hasSecondShift: false,
    secondShift: null,
    label: isNoShift ? 'ليس له وردية' : (baseMeta.label || 'راحة أسبوعية')
  };
}

export function normalizeDateStr(d) {
  if (!d) return '';
  const s = String(d).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  if (s.includes('/')) {
    const parts = s.split('/');
    if (parts.length === 3) {
      if (parts[0].length === 4) {
        return `${parts[0]}-${parts[1].padStart(2, '0')}-${parts[2].padStart(2, '0')}`;
      }
      const year = parts[2];
      if (parseInt(parts[0], 10) > 12) {
        return `${year}-${parts[1].padStart(2, '0')}-${parts[0].padStart(2, '0')}`;
      } else if (parseInt(parts[1], 10) > 12) {
        return `${year}-${parts[0].padStart(2, '0')}-${parts[1].padStart(2, '0')}`;
      } else {
        return `${year}-${parts[1].padStart(2, '0')}-${parts[0].padStart(2, '0')}`;
      }
    }
  }
  return s.slice(0, 10);
}

/**
 * دالة استخراج جدول يوم محدد من خريطة الجدول (سواء كانت بالتواريخ أو أيام الأسبوع بالعربي أو الإنجليزي)
 * تعيد null في حال عدم وجود جدول معتمد لهذا اليوم، منعاً لفرض مواعيد عمل افتراضية تلقائية
 */
export function getDayScheduleFromMap(schedule, jsDayIndex, dateStr = null) {
  if (!schedule || typeof schedule !== 'object' || Object.keys(schedule).length === 0) {
    return null;
  }

  // 1. فحص التاريخ الدقيق أولاً (للتبديلات أو التعديلات المخصصة ليوم بعينه)
  if (dateStr && schedule[dateStr]) {
    const item = schedule[dateStr];
    return normalizeScheduleItem(item, jsDayIndex);
  }

  // 2. فحص مفاتيح أيام الأسبوع
  const keys = AR_WEEKDAYS_MAP[jsDayIndex] || [];
  for (const k of keys) {
    if (schedule[k]) {
      return normalizeScheduleItem(schedule[k], jsDayIndex);
    }
  }

  // 3. فحص المفاتيح المرقمة (0..6)
  if (schedule[String(jsDayIndex)]) {
    return normalizeScheduleItem(schedule[String(jsDayIndex)], jsDayIndex);
  }

  // 4. مطابقة تقريبية باللغة العربية
  const dayNames = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
  const targetAr = dayNames[jsDayIndex] || '';
  const normTarget = targetAr.replace(/[\u0625\u0623\u0622]/g, 'ا');
  for (const [k, v] of Object.entries(schedule)) {
    if (k.replace(/[\u0625\u0623\u0622]/g, 'ا') === normTarget) {
      return normalizeScheduleItem(v, jsDayIndex);
    }
  }

  return null;
}

/**
 * حساب دقيق وصارم لساعات الوردية بين موعدي البدء والانتهاء (Authoritative Shift Duration)
 * يستوعب الورديات الليلية العابرة لمنتصف الليل ويحمي ضد البصمات الصفرية والتضخم
 */
export function calcShiftDurationHours(start, end) {
  if (!start || !end) return 0;
  const sStr = String(start).trim().slice(0, 5);
  const eStr = String(end).trim().slice(0, 5);
  const [sH, sM] = sStr.split(':').map(Number);
  const [eH, eM] = eStr.split(':').map(Number);
  if (isNaN(sH) || isNaN(eH)) return 0;
  const sMins = sH * 60 + (sM || 0);
  const eMins = eH * 60 + (eM || 0);
  if (sMins === eMins) return 0;
  let diff = eMins - sMins;
  if (diff < 0) diff += 24 * 60;
  return Math.round((diff / 60) * 10) / 10;
}

export function getDayShiftsList(item, defaultBranchId = null) {
  if (!item || typeof item !== 'object') return [];

  const fallbackBId = String(item.branchId || defaultBranchId || '').trim();

  // إذا كان اليوم مصنفاً كـ "ليس له وردية" فلا توجد به أي ورديات أو تكليفات
  if (isNoShiftDayItem(item)) {
    return [];
  }

  // إذا كان اليوم راحة أسبوعية أو مؤشراً كراحة بسبب جدولته في فرع آخر
  if (isOffDayItem(item)) {
    if (Array.isArray(item.otherBranchShifts) && item.otherBranchShifts.length > 0) {
      return item.otherBranchShifts
        .filter(s => s && typeof s === 'object' && !isOffDayItem(s) && !isNoShiftDayItem(s) && s.start && s.end)
        .map((s, idx) => ({
          id: s.id || `shift_other_${idx + 1}`,
          shiftIndex: idx + 1,
          branchId: String(s.branchId || fallbackBId).trim(),
          branchName: s.branchName || item.branchName || '',
          start: s.start || '08:00',
          end: s.end || '16:00',
          hours: calcShiftDurationHours(s.start, s.end) || (s.hours !== undefined ? Number(s.hours) : 8),
          type: s.type || 'shift',
          isOff: false,
          isOtherBranchShift: true
        }));
    }
    return [];
  }

  let rawShifts = [];
  if (Array.isArray(item.shifts) && item.shifts.length > 0) {
    rawShifts = item.shifts
      .filter(s => s && typeof s === 'object' && !isOffDayItem(s) && !isNoShiftDayItem(s) && s.start && s.end)
      .map((s, idx) => ({
        id: s.id || `shift_${idx + 1}`,
        shiftIndex: idx + 1,
        branchId: String(s.branchId || fallbackBId).trim(),
        branchName: s.branchName || item.branchName || '',
        start: s.start || '08:00',
        end: s.end || '16:00',
        hours: calcShiftDurationHours(s.start, s.end) || (s.hours !== undefined ? Number(s.hours) : 8),
        type: s.type || 'shift',
        isOff: false
      }));
  } else {
    if (item.start && item.end && !isOffDayItem(item) && !isNoShiftDayItem(item)) {
      rawShifts.push({
        id: 'shift_1',
        shiftIndex: 1,
        branchId: fallbackBId,
        branchName: item.branchName || '',
        start: item.start,
        end: item.end,
        hours: calcShiftDurationHours(item.start, item.end) || (item.hours !== undefined ? Number(item.hours) : 8),
        type: item.type || 'shift',
        isOff: false
      });
    }

    if (item.hasSecondShift && item.secondShift && item.secondShift.start && item.secondShift.end && !item.secondShift.isOff && item.secondShift.type !== 'off') {
      rawShifts.push({
        id: 'shift_2',
        shiftIndex: 2,
        branchId: String(item.secondShift.branchId || fallbackBId).trim(),
        branchName: item.secondShift.branchName || item.branchName || '',
        start: item.secondShift.start,
        end: item.secondShift.end,
        hours: calcShiftDurationHours(item.secondShift.start, item.secondShift.end) || (item.secondShift.hours !== undefined ? Number(item.secondShift.hours) : 6),
        type: item.secondShift.type || 'shift',
        isOff: false
      });
    }
  }

  // تضمين أي ورديات لفروع أخرى إن وجدت لضمان اكتمال جدول اليوم الشامل
  if (Array.isArray(item.otherBranchShifts) && item.otherBranchShifts.length > 0) {
    item.otherBranchShifts.forEach((obs) => {
      if (obs && typeof obs === 'object' && !obs.isOff && obs.type !== 'off' && obs.start && obs.end) {
        if (obs.isResigned || obs.resigned || obs.status === 'resigned') return;
        const exists = rawShifts.some(rs =>
          rs.start === obs.start &&
          rs.end === obs.end &&
          String(rs.branchId || '').trim() === String(obs.branchId || '').trim()
        );
        if (!exists) {
          rawShifts.push({
            id: obs.id || `shift_${rawShifts.length + 1}`,
            shiftIndex: rawShifts.length + 1,
            branchId: String(obs.branchId || '').trim(),
            branchName: obs.branchName || '',
            start: obs.start,
            end: obs.end,
            hours: calcShiftDurationHours(obs.start, obs.end) || (obs.hours !== undefined ? Number(obs.hours) : 8),
            type: obs.type || 'shift',
            isOff: false,
            isOtherBranchShift: true
          });
        }
      }
    });
  }

  // دعم الوردية الثانية للفرع الآخر (الموظف متعدد الفروع)
  if (item.otherBranchSecondShift && typeof item.otherBranchSecondShift === 'object' && !item.otherBranchSecondShift.isOff && item.otherBranchSecondShift.type !== 'off' && item.otherBranchSecondShift.start && item.otherBranchSecondShift.end) {
    const obs = item.otherBranchSecondShift;
    if (!obs.isResigned && !obs.resigned && obs.status !== 'resigned') {
      const exists = rawShifts.some(rs =>
        rs.start === obs.start &&
        rs.end === obs.end &&
        String(rs.branchId || '').trim() === String(obs.branchId || '').trim()
      );
      if (!exists) {
        rawShifts.push({
          id: obs.id || `shift_${rawShifts.length + 1}`,
          shiftIndex: rawShifts.length + 1,
          branchId: String(obs.branchId || '').trim(),
          branchName: obs.branchName || obs.otherBranchName || '',
          start: obs.start,
          end: obs.end,
          hours: calcShiftDurationHours(obs.start, obs.end) || (obs.hours !== undefined ? Number(obs.hours) : 6),
          type: obs.type || 'shift',
          isOff: false,
          isOtherBranchShift: true
        });
      }
    }
  }

  // دعم الوردية الأولى للفرع الآخر (الموظف متعدد الفروع)
  if (item.otherBranchFirstShift && typeof item.otherBranchFirstShift === 'object' && !item.otherBranchFirstShift.isOff && item.otherBranchFirstShift.type !== 'off' && item.otherBranchFirstShift.start && item.otherBranchFirstShift.end) {
    const obs = item.otherBranchFirstShift;
    const exists = rawShifts.some(rs =>
      rs.start === obs.start &&
      rs.end === obs.end &&
      String(rs.branchId || '').trim() === String(obs.branchId || '').trim()
    );
    if (!exists) {
      rawShifts.push({
        id: obs.id || `shift_${rawShifts.length + 1}`,
        shiftIndex: rawShifts.length + 1,
        branchId: String(obs.branchId || '').trim(),
        branchName: obs.branchName || obs.otherBranchName || '',
        start: obs.start,
        end: obs.end,
        hours: calcShiftDurationHours(obs.start, obs.end) || (obs.hours !== undefined ? Number(obs.hours) : 6),
        type: obs.type || 'shift',
        isOff: false,
        isOtherBranchShift: true
      });
    }
  }

  return rawShifts;
}

function normalizeScheduleItem(item, jsDayIndex) {
  if (!item) {
    return null;
  }
  const dayType = resolveDayItemType(item);
  const isNoShift = dayType === ROSTER_DAY_TYPES.NO_SHIFT;
  const isOff = dayType === ROSTER_DAY_TYPES.OFF;
  if (isNoShift) {
    return buildNonWorkingDayItem(ROSTER_DAY_TYPES.NO_SHIFT, {
      ...item,
      branchId: item.branchId || null,
      branchName: item.branchName || null
    });
  }
  const shifts = isOff ? [] : getDayShiftsList(item);
  const primaryShift = shifts[0] || null;
  const start = isOff ? '' : (primaryShift ? primaryShift.start : (item.start || ''));
  const end = isOff ? '' : (primaryShift ? primaryShift.end : (item.end || ''));

  let computedHours = 0;
  if (!isOff) {
    if (shifts.length > 0) {
      computedHours = Math.round(shifts.reduce((acc, s) => acc + (s.hours !== undefined ? Number(s.hours) : calcShiftDurationHours(s.start, s.end)), 0) * 10) / 10;
    } else if (start && end) {
      computedHours = calcShiftDurationHours(start, end);
    } else {
      computedHours = item.hours !== undefined ? Number(item.hours) : 8;
    }
  }

  const hasSecondShift = Boolean(shifts.length > 1 || (item.hasSecondShift && item.secondShift));
  const secondShift = shifts.length > 1 ? {
    ...shifts[1],
    type: shifts[1].type || 'shift',
    isOff: false,
    isNoShift: false,
    branchId: shifts[1].branchId || null,
    branchName: shifts[1].branchName || null
  } : (hasSecondShift && item.secondShift ? {
    ...item.secondShift,
    type: item.secondShift.type || 'shift',
    isOff: item.secondShift.isOff || false,
    isNoShift: false,
    start: item.secondShift.start || '',
    end: item.secondShift.end || '',
    hours: (item.secondShift.start && item.secondShift.end) ? calcShiftDurationHours(item.secondShift.start, item.secondShift.end) : (item.secondShift.hours !== undefined ? Number(item.secondShift.hours) : 0),
    branchId: item.secondShift.branchId || null,
    branchName: item.secondShift.branchName || null
  } : null);

  return {
    ...item,
    type: isOff ? 'off' : (item.type || 'shift'),
    isOff,
    isNoShift: false,
    start,
    end,
    hours: computedHours,
    branchId: primaryShift ? primaryShift.branchId : (item.branchId || null),
    branchName: primaryShift ? primaryShift.branchName : (item.branchName || null),
    hasSecondShift,
    secondShift,
    shifts
  };
}

/**
 * البحث عن جدول الموظف المعتمد لشهر أو فترة محددة
 */
export function findEmployeeRoster(empId, monthOrDate, state, targetBranchId = null) {
  if (!empId || !state) return null;
  const safeStr = (typeof monthOrDate === 'string' || typeof monthOrDate === 'number') ? String(monthOrDate).trim() : '';
  const dateStr = safeStr.length >= 10 ? safeStr.slice(0, 10) : null;
  let cycleMonth = safeStr.length >= 7 ? safeStr.slice(0, 7) : null;

  if (dateStr) {
    try {
      cycleMonth = getActivePayrollMonth(state.orgSettings || {}, new Date(dateStr + 'T00:00:00'));
    } catch {
      cycleMonth = safeStr.slice(0, 7);
    }
  }

  // 🌟 توحيد المصدر: استخدام getResolvedEmployeeRoster كمرجع أعلى وأوحد في كافة الشاشات
  const resolved = getResolvedEmployeeRoster(empId, targetBranchId, dateStr || cycleMonth, state);
  if (resolved && resolved.schedule) {
    return resolved;
  }

  return null;
}

/**
 * استخراج جدول الموظف الأساسي ليوم محدد بدون حساب التبديلات
 */
export function getEmployeeBaseDaySchedule(empId, dateStr, state, targetBranchId = null) {
  const empIdStr = String(empId);
  const partition = state?._payrollPartition?._isPayrollPartition ? state._payrollPartition : null;
  const emp = partition
    ? partition.empByKey.get(empIdStr)
    : (state?.employees || []).find(e => e && (String(e.id) === empIdStr || (e.code && String(e.code) === empIdStr)));

  // 🛡️ القاعدة الذهبية المركزية: الحصانة المطلقة لما قبل تاريخ التعيين الرسمي للموظف
  const rawHireDate = emp?.hireDate || emp?.hiring_date || emp?.contractStartDate;
  const hireDate = rawHireDate ? normalizeDateStr(rawHireDate) : '';
  if (hireDate && dateStr && dateStr < hireDate) {
    return {
      type: 'off',
      isOff: true,
      isPreHire: true,
      hireDate,
      hours: 0,
      start: '',
      end: '',
      label: `خارج نطاق التعاقد (تاريخ التعيين: ${hireDate})`,
      disabled: true
    };
  }

  // 🔀 فحص الانتداب النشط للموظف في هذا التاريخ
  const activeSecBase = (state && state.secondments) ? getActiveSecondment(empId, dateStr, state) : null;
  if (activeSecBase) {
    const secTargetBId = String(activeSecBase.targetBranchId || '').trim();
    const queryBId = targetBranchId ? String(targetBranchId).trim() : null;

    if (queryBId && queryBId !== secTargetBId) {
      return {
        type: 'off',
        isOff: true,
        hours: 0,
        start: '',
        end: '',
        branchId: targetBranchId,
        isSecondedAway: true,
        label: `منتدب إلى ${activeSecBase.targetBranchName || 'فرع آخر'}`,
        secondmentId: activeSecBase.id
      };
    }

    if (activeSecBase.scheduleType === 'variable') {
      return {
        type: 'shift',
        isOff: false,
        hours: parseFloat(activeSecBase.dailyHours || 8),
        start: '',
        end: '',
        variable: true,
        isVariable: true,
        branchId: activeSecBase.targetBranchId,
        branchName: activeSecBase.targetBranchName,
        label: `دوام حر بالساعات (انتداب ${activeSecBase.targetBranchName || ''})`,
        isSecondment: true,
        secondmentId: activeSecBase.id
      };
    }

    if (activeSecBase.scheduleType === 'fixed' && activeSecBase.schedule) {
      const jsDay = new Date(dateStr + 'T00:00:00').getDay();
      const secItem = activeSecBase.schedule[dateStr] || getDayScheduleFromMap(activeSecBase.schedule, jsDay, dateStr) || getDayScheduleFromMap(activeSecBase.schedule, jsDay, null);
      if (secItem) {
        const secType = resolveDayItemType(secItem);
        if (secType === ROSTER_DAY_TYPES.NO_SHIFT) {
          return buildNonWorkingDayItem(ROSTER_DAY_TYPES.NO_SHIFT, {
            ...secItem,
            branchId: activeSecBase.targetBranchId,
            branchName: activeSecBase.targetBranchName,
            isSecondment: true,
            secondmentId: activeSecBase.id,
            label: 'ليس له وردية (انتداب)'
          });
        }
        const isOff = secType === ROSTER_DAY_TYPES.OFF;
        return {
          ...secItem,
          type: isOff ? 'off' : 'shift',
          isOff,
          isNoShift: false,
          start: isOff ? '' : (secItem.start || '08:00'),
          end: isOff ? '' : (secItem.end || '16:00'),
          hours: isOff ? 0 : (secItem.hours !== undefined ? secItem.hours : 8),
          branchId: activeSecBase.targetBranchId,
          branchName: activeSecBase.targetBranchName,
          isSecondment: true,
          secondmentId: activeSecBase.id,
          label: isOff ? 'راحة أسبوعية (انتداب)' : (secItem.label || 'وردية عمل (انتداب)')
        };
      }
    }
  }

  if (emp?.noMonthlySchedule || emp?.isVariableHours || emp?.variableHours || emp?.hasNoRoster) {
    const arDay = arabicWeekday(dateStr);
    const restDays = Array.isArray(emp.weeklyRestDays) && emp.weeklyRestDays.length > 0 ? emp.weeklyRestDays : ['الجمعة'];
    const isRest = restDays.some(d => String(d).trim().replace(/[إأآ]/g, 'ا') === arDay.replace(/[إأآ]/g, 'ا'));
    if (isRest) {
      return { type: 'off', isOff: true, hours: 0, start: '', end: '', label: 'راحة أسبوعية' };
    }
    return { type: 'shift', isOff: false, hours: parseFloat(emp.workHoursPerDay || emp.workHours) || 8, start: '', end: '', variable: true, label: 'دوام حر بالساعات' };
  }

  const roster = findEmployeeRoster(empId, dateStr, state, targetBranchId);
  if (!roster || !roster.schedule) {
    return null;
  }
  const jsDay = new Date(dateStr + 'T00:00:00').getDay();
  const defaultBranch = roster.branchId || emp?.branchId || null;
  const defaultBranchIdStr = String(defaultBranch || '').trim();
  const sched = getDayScheduleFromMap(roster.schedule, jsDay, dateStr) || getDayScheduleFromMap(roster.schedule, jsDay, null);
  if (!sched) return null;

  // إذا تم طلب جدول لفرع محدد وكان في هذا اليوم ورديات متعددة عبر الفروع
  if (targetBranchId) {
    const tgtBId = String(targetBranchId).trim();
    const allShifts = getDayShiftsList(sched, defaultBranch);
    const branchShifts = allShifts.filter(s => {
      const sBId = String(s.branchId || defaultBranchIdStr).trim();
      return sBId === tgtBId || (!sBId && (!defaultBranchIdStr || defaultBranchIdStr === tgtBId));
    });

    if (branchShifts.length > 0) {
      const prim = branchShifts[0];
      const otherShifts = allShifts.filter(s => !branchShifts.includes(s));
      return {
        ...sched,
        ...prim,
        branchId: targetBranchId,
        branchName: prim.branchName || sched.branchName || null,
        isBranchSpecificShift: true,
        shifts: branchShifts,
        otherBranchShifts: otherShifts
      };
    } else if (allShifts.length > 0 && allShifts.some(s => s.branchId && String(s.branchId).trim() !== tgtBId)) {
      // 🌟 حماية حاسمة: الموظف لديه وردية في هذا اليوم ولكن في فرع آخر صريح!
      // إذن في الفرع المستهدف targetBranchId هذا اليوم هو راحة (غير مجدول به اليوم)
      const otherNames = allShifts.map(s => s.branchName || `فرع ${s.branchId}`).filter(Boolean).join(' و ');
      return {
        ...sched,
        type: 'off',
        isOff: true,
        hours: 0,
        start: '',
        end: '',
        branchId: targetBranchId,
        isOtherBranchShift: true,
        otherBranchShifts: allShifts,
        label: `مجدول بـ ${otherNames || 'فرع آخر'} (${allShifts.map(s => `${s.start || '—'} إلى ${s.end || '—'}`).join('، ')})`
      };
    }
  }

  return {
    ...sched,
    branchId: sched.branchId || defaultBranch,
    branchName: sched.branchName || roster.branchName || null
  };
}

/**
 * المحرك المركزي لاستخراج جدول الموظف ليوم محدد مع الأخذ بعين الاعتبار:
 * 1. طلبات تبديل الشيفتات المعتمدة (Shift Swaps) سواء كانت في نفس اليوم أو أيام مختلفة
 * 2. تبديل الراحات (Off Days) إذا كان أحد الطرفين في إجازة/راحة
 * 3. الجداول الشهرية المعتمدة
 */
export function getEmployeeDaySchedule(empId, dateStr, state, targetBranchId = null) {
  if (!empId || !dateStr) {
    return null;
  }

  const empIdStr = String(empId);
  const partition = state?._payrollPartition?._isPayrollPartition ? state._payrollPartition : null;
  const memoKey = partition ? `${empIdStr}|${dateStr}|${targetBranchId || ''}` : '';
  if (partition && partition.dayScheduleMemo?.has(memoKey)) {
    return partition.dayScheduleMemo.get(memoKey);
  }
  const cacheAndReturn = (res) => {
    if (partition && partition.dayScheduleMemo) {
      partition.dayScheduleMemo.set(memoKey, res);
    }
    return res;
  };

  const emp = partition
    ? partition.empByKey.get(empIdStr)
    : (state?.employees || []).find(e => e && (String(e.id) === empIdStr || (e.code && String(e.code) === empIdStr)));
  const empCodeStr = emp?.code ? String(emp.code) : '';

  // 🛡️ القاعدة الذهبية المركزية: الحصانة المطلقة لما قبل تاريخ التعيين الرسمي للموظف
  const rawHireDate = emp?.hireDate || emp?.hiring_date || emp?.contractStartDate;
  const hireDate = rawHireDate ? normalizeDateStr(rawHireDate) : '';
  if (hireDate && dateStr && dateStr < hireDate) {
    return cacheAndReturn({
      type: 'off',
      isOff: true,
      isPreHire: true,
      hireDate,
      hours: 0,
      start: '',
      end: '',
      label: `خارج نطاق التعاقد (تاريخ التعيين: ${hireDate})`,
      disabled: true
    });
  }

  // 🔀 فحص الانتداب النشط للموظف في هذا التاريخ
  const activeSecDay = (state && state.secondments) ? getActiveSecondment(empId, dateStr, state) : null;
  if (activeSecDay) {
    const secTargetBId = String(activeSecDay.targetBranchId || '').trim();
    const queryBId = targetBranchId ? String(targetBranchId).trim() : null;

    if (queryBId && queryBId !== secTargetBId) {
      return cacheAndReturn({
        type: 'off',
        isOff: true,
        hours: 0,
        start: '',
        end: '',
        branchId: targetBranchId,
        isSecondedAway: true,
        label: `منتدب إلى ${activeSecDay.targetBranchName || 'فرع آخر'}`,
        secondmentId: activeSecDay.id
      });
    }

    if (activeSecDay.scheduleType === 'variable') {
      return cacheAndReturn({
        type: 'shift',
        isOff: false,
        hours: parseFloat(activeSecDay.dailyHours || 8),
        start: '',
        end: '',
        variable: true,
        isVariable: true,
        branchId: activeSecDay.targetBranchId,
        branchName: activeSecDay.targetBranchName,
        label: `دوام حر بالساعات (انتداب ${activeSecDay.targetBranchName || ''})`,
        isSecondment: true,
        secondmentId: activeSecDay.id
      });
    }

    if (activeSecDay.scheduleType === 'fixed' && activeSecDay.schedule) {
      const jsDay = new Date(dateStr + 'T00:00:00').getDay();
      const secItem = activeSecDay.schedule[dateStr] || getDayScheduleFromMap(activeSecDay.schedule, jsDay, dateStr) || getDayScheduleFromMap(activeSecDay.schedule, jsDay, null);
      if (secItem) {
        const secType = resolveDayItemType(secItem);
        if (secType === ROSTER_DAY_TYPES.NO_SHIFT) {
          return cacheAndReturn(buildNonWorkingDayItem(ROSTER_DAY_TYPES.NO_SHIFT, {
            ...secItem,
            branchId: activeSecDay.targetBranchId,
            branchName: activeSecDay.targetBranchName,
            isSecondment: true,
            secondmentId: activeSecDay.id,
            label: 'ليس له وردية (انتداب)'
          }));
        }
        const isOff = secType === ROSTER_DAY_TYPES.OFF;
        return cacheAndReturn({
          ...secItem,
          type: isOff ? 'off' : 'shift',
          isOff,
          isNoShift: false,
          start: isOff ? '' : (secItem.start || '08:00'),
          end: isOff ? '' : (secItem.end || '16:00'),
          hours: isOff ? 0 : (secItem.hours !== undefined ? secItem.hours : 8),
          branchId: activeSecDay.targetBranchId,
          branchName: activeSecDay.targetBranchName,
          isSecondment: true,
          secondmentId: activeSecDay.id,
          label: isOff ? 'راحة أسبوعية (انتداب)' : (secItem.label || 'وردية عمل (انتداب)')
        });
      }
    }
  }

  // الموظف الذي ليس له جدول شهري (مواعيد متغيرة): يعتمد على أيام الراحة المحددة له
  if (emp?.noMonthlySchedule || emp?.isVariableHours || emp?.variableHours || emp?.hasNoRoster) {
    const arDay = arabicWeekday(dateStr);
    const restDays = Array.isArray(emp.weeklyRestDays) && emp.weeklyRestDays.length > 0 ? emp.weeklyRestDays : ['الجمعة'];
    const isRest = restDays.some(d => String(d).trim().replace(/[إأآ]/g, 'ا') === arDay.replace(/[إأآ]/g, 'ا'));
    if (isRest) {
      return cacheAndReturn({ type: 'off', isOff: true, hours: 0, start: '', end: '', label: 'راحة أسبوعية' });
    }
    return cacheAndReturn({ type: 'shift', isOff: false, hours: parseFloat(emp.workHoursPerDay || emp.workHours) || 8, start: '', end: '', variable: true, label: 'دوام حر بالساعات' });
  }

  // 0. فحص طلبات تعديل الشيفت أو الجداول الشهرية المعتمدة لهذا الموظف والتاريخ
  const activeRosterForAdj = findEmployeeRoster(empId, dateStr, state, targetBranchId);
  const rosterTimeForAdj = activeRosterForAdj ? new Date(activeRosterForAdj.approvedAt || activeRosterForAdj.updatedAt || activeRosterForAdj.createdAt || 0).getTime() : 0;
  const hasExplicitDateInRoster = Boolean(activeRosterForAdj && activeRosterForAdj.schedule && activeRosterForAdj.schedule[dateStr]);

  const empBucket = partition ? (partition.reqBucketsByEmp.get(emp?.id ? String(emp.id) : empIdStr) || (empCodeStr ? partition.reqBucketsByEmp.get(empCodeStr) : null)) : null;
  const adjRequestsSource = partition ? (empBucket?.shiftAdj || []) : (state?.requests || []);

  const approvedShiftAdj = adjRequestsSource.find(r => {
    if (!r) return false;
    // 🛡️ استبعاد أي طلب تم إلغاؤه أو تجاوزه إدارياً (Superseded) أو رفضه
    if (r.supersededByAdmin || r.status === 'superseded' || r.status === 'cancelled' || r.status === 'rejected') return false;

    const isAdj = r.type === 'shift_adjustment' || r.type === 'roster_edit' || r.type === 'roster_update' || r.type === 'roster_edit_request' || r.type === 'schedule_edit';
    if (!isAdj) return false;
    const isApproved = r.status === 'approved' || r.adminApproved === true || (r.branchApproved && r.isDirectToAdmin);
    if (!isApproved) return false;
    const isEmpMatch = String(r.employeeId) === empIdStr || (empCodeStr && String(r.employeeCode) === empCodeStr);
    if (!isEmpMatch) return false;

    // 🛡️ فحص الفرع الحاسم: إذا كان الطلب ينتمي لفرع مختلف عن الفرع المطلوب أو المعين به الموظف، نتجاهله
    const effectiveBId = targetBranchId || emp?.branchId;
    if (r.branchId && effectiveBId && String(r.branchId).trim() !== String(effectiveBId).trim()) {
      return false;
    }

    // 🛡️ مقترحات الجداول الشهرية الشاملة القديمة لا تلغي الجدول المعتمد الرسمي المحفوظ في rosters
    const isWholeRosterProposal = r.type === 'roster_update' || r.type === 'roster_edit' || r.type === 'roster_edit_request';
    if (isWholeRosterProposal && activeRosterForAdj && (activeRosterForAdj.status === 'approved' || activeRosterForAdj.adminApproved)) {
      return false;
    }

    if (r.date === dateStr) return true;
    if (Array.isArray(r.dates) && r.dates.includes(dateStr)) return true;
    if (r.schedule && r.schedule[dateStr]) return true;
    if (r.newSchedule && r.newSchedule[dateStr]) return true;
    if (r.replacementRestDate === dateStr) return true;
    return false;
  });

  if (approvedShiftAdj) {
    const adjTime = new Date(approvedShiftAdj.approvedAt || approvedShiftAdj.updatedAt || approvedShiftAdj.createdAt || 0).getTime();
    // 🛡️ إذا كان الروستر المعتمد أحدث من طلب تعديل الشيفت وله إعداد مخصص لهذا اليوم، فالروستر الأحدث يفوز
    if (rosterTimeForAdj > adjTime && hasExplicitDateInRoster) {
      // الروستر الأحدث المعتمد يلغي الطلب القديم
    } else {
      const schedItem = (approvedShiftAdj.schedule && approvedShiftAdj.schedule[dateStr]) ||
        (approvedShiftAdj.newSchedule && approvedShiftAdj.newSchedule[dateStr]);
      if (schedItem) {
        const adjType = resolveDayItemType(schedItem);
        if (adjType === ROSTER_DAY_TYPES.NO_SHIFT) {
          return cacheAndReturn(buildNonWorkingDayItem(ROSTER_DAY_TYPES.NO_SHIFT, {
            ...schedItem,
            isAdjusted: true,
            adjustmentRequestId: approvedShiftAdj.id,
            adjustmentLabel: '⏸️ يوم بدون وردية معتمد بطلب رسمي'
          }));
        }
        const isOff = adjType === ROSTER_DAY_TYPES.OFF;
        const adjStart = isOff ? '' : (schedItem.start || '08:00');
        const adjEnd = isOff ? '' : (schedItem.end || '16:00');
        const adjHours = isOff ? 0 : (calcShiftDurationHours(adjStart, adjEnd) || (schedItem.hours !== undefined ? Number(schedItem.hours) : 8));
        return cacheAndReturn({
          ...schedItem,
          type: isOff ? 'off' : 'shift',
          isOff,
          isNoShift: false,
          start: adjStart,
          end: adjEnd,
          hours: adjHours,
          isAdjusted: true,
          adjustmentRequestId: approvedShiftAdj.id,
          adjustmentLabel: isOff ? '🛋️ راحة معتمدة بطلب رسمي' : '🔄 وردية معتمدة بطلب رسمي'
        });
      }

      if (approvedShiftAdj.actionType === 'set_no_shift') {
        return cacheAndReturn(buildNonWorkingDayItem(ROSTER_DAY_TYPES.NO_SHIFT, {
          isAdjusted: true,
          adjustmentRequestId: approvedShiftAdj.id,
          adjustmentLabel: '⏸️ يوم بدون وردية معتمد بطلب تعديل شيفت'
        }));
      }

      if (approvedShiftAdj.actionType === 'set_rest_day' || approvedShiftAdj.replacementRestDate === dateStr) {
        return cacheAndReturn({
          type: 'off',
          isOff: true,
          hours: 0,
          start: '',
          end: '',
          isAdjusted: true,
          adjustmentRequestId: approvedShiftAdj.id,
          adjustmentLabel: '🛋️ راحة معتمدة بطلب تعديل شيفت'
        });
      }

      if (approvedShiftAdj.newStartTime && approvedShiftAdj.newEndTime) {
        const adjHours = calcShiftDurationHours(approvedShiftAdj.newStartTime, approvedShiftAdj.newEndTime) || 8;
        return cacheAndReturn({
          type: 'shift',
          isOff: false,
          start: approvedShiftAdj.newStartTime,
          end: approvedShiftAdj.newEndTime,
          hours: adjHours,
          isAdjusted: true,
          adjustmentRequestId: approvedShiftAdj.id,
          adjustmentLabel: '🔄 شيفت معدل بطلب رسمي'
        });
      }
    }
  }

  // 1. فحص طلبات تبديل الشيفت المعتمدة التي يكون هذا الموظف طرفاً فيها وتخص هذا التاريخ
  const allSwapRequests = partition
    ? (empBucket?.swaps || [])
    : [
      ...(state?.requests || []),
      ...(state?.shiftSwaps || [])
    ];

  const approvedSwap = allSwapRequests.find(r => {
    if (!r) return false;
    const isSwapType = r.type === 'shift_swap' || r.type === 'swap';
    if (!isSwapType) return false;
    const isApproved = r.status === 'approved' || r.adminApproved === true || (r.branchApproved && r.isDirectToAdmin);
    if (!isApproved) return false;

    const isRequester = String(r.requesterEmpId || r.employeeId) === empIdStr || (empCodeStr && String(r.employeeCode || r.requesterEmpCode) === empCodeStr);
    const isTarget = String(r.targetEmpId || r.targetEmployeeId || r.peerEmployeeId) === empIdStr || (empCodeStr && String(r.targetEmpCode) === empCodeStr);

    const reqDate = r.requesterDate || r.date || r.startDate;
    const tgtDate = r.targetDate || r.targetSwapDate || reqDate;

    if (isRequester && (reqDate === dateStr || (reqDate !== tgtDate && tgtDate === dateStr))) {
      return true;
    }
    if (isTarget && (tgtDate === dateStr || (reqDate !== tgtDate && reqDate === dateStr))) {
      return true;
    }
    return false;
  });

  if (approvedSwap) {
    const swapTime = new Date(approvedSwap.approvedAt || approvedSwap.createdAt || 0).getTime();
    const activeRoster = findEmployeeRoster(empId, dateStr, state, targetBranchId);
    const rosterTime = activeRoster ? new Date(activeRoster.approvedAt || activeRoster.updatedAt || activeRoster.createdAt || 0).getTime() : 0;
    const hasExplicitDateInRoster = Boolean(activeRoster && activeRoster.schedule && activeRoster.schedule[dateStr]);

    // إذا كان الروستر المعتمد أحدث من التبديل وله إعداد مخصص لهذا التاريخ، نعتمد الروستر الأحدث ونتخطى التبديل السابق
    if (rosterTime > swapTime && hasExplicitDateInRoster) {
      // تم إلغاء/تجاوز التبديل القديم بواسطة الجدول المعتمد الأحدث
    } else {
      const reqEmpId = approvedSwap.requesterEmpId || approvedSwap.employeeId;
      const tgtEmpId = approvedSwap.targetEmpId || approvedSwap.targetEmployeeId || approvedSwap.peerEmployeeId;
      const reqDate = approvedSwap.requesterDate || approvedSwap.date || approvedSwap.startDate;
      const tgtDate = approvedSwap.targetDate || approvedSwap.targetSwapDate || reqDate;

      const isRequester = String(reqEmpId) === empIdStr || (empCodeStr && String(approvedSwap.employeeCode) === empCodeStr);
      const otherEmpId = isRequester ? tgtEmpId : reqEmpId;
      const otherEmp = partition
        ? partition.empByKey.get(String(otherEmpId))
        : (state?.employees || []).find(e => e && (String(e.id) === String(otherEmpId) || (e.code && String(e.code) === String(otherEmpId))));
      const otherEmpName = otherEmp?.name || (isRequester ? approvedSwap.targetEmpName : approvedSwap.requesterEmpName) || 'الزميل';

      // استخراج جدول كل طرف الأصلي في هذا التاريخ dateStr مع مراعاة الفرع المستهدف
      const myBaseSched = getEmployeeBaseDaySchedule(empIdStr, dateStr, state, targetBranchId);
      const otherBaseSched = getEmployeeBaseDaySchedule(otherEmpId, dateStr, state);

      const otherType = otherBaseSched ? resolveDayItemType(otherBaseSched) : ROSTER_DAY_TYPES.OFF;
      const myType = myBaseSched ? resolveDayItemType(myBaseSched) : ROSTER_DAY_TYPES.OFF;
      const isOtherNonWork = otherType !== ROSTER_DAY_TYPES.SHIFT;
      const isMyNonWork = myType !== ROSTER_DAY_TYPES.SHIFT;

      const prevStart = myBaseSched?.start || '';
      const prevEnd = myBaseSched?.end || '';
      const prevHours = isMyNonWork ? 0 : (myBaseSched?.hours !== undefined ? myBaseSched.hours : 8);
      const prevType = myType;

      const newStart = isOtherNonWork ? '' : (otherBaseSched?.start || '08:00');
      const newEnd = isOtherNonWork ? '' : (otherBaseSched?.end || '16:00');
      const newHours = isOtherNonWork ? 0 : (otherBaseSched?.hours !== undefined ? otherBaseSched.hours : 8);

      const swapNote = otherType === ROSTER_DAY_TYPES.NO_SHIFT
        ? `⏸️ بدون وردية متبدل مع ${otherEmpName}${!isMyNonWork && prevStart ? ` (سابقاً وردية: ${prevStart} – ${prevEnd})` : ''}`
        : isOtherNonWork
          ? `🛋️ راحة متبدلة مع ${otherEmpName}${!isMyNonWork && prevStart ? ` (سابقاً وردية: ${prevStart} – ${prevEnd})` : ''}`
          : `🔄 وردية متبدلة (${newStart} – ${newEnd}) مع ${otherEmpName}${myType === ROSTER_DAY_TYPES.OFF ? ' (سابقاً: راحة أسبوعية)' : myType === ROSTER_DAY_TYPES.NO_SHIFT ? ' (سابقاً: بدون وردية)' : ` (سابقاً: ${prevStart} – ${prevEnd})`}`;

      return cacheAndReturn({
        type: otherType,
        isOff: otherType === ROSTER_DAY_TYPES.OFF,
        isNoShift: otherType === ROSTER_DAY_TYPES.NO_SHIFT,
        start: newStart,
        end: newEnd,
        hours: newHours,
        isSwapped: true,
        swapRequestId: approvedSwap.id,
        swappedWithId: otherEmpId,
        swappedWithName: otherEmpName,
        swapDate: dateStr,
        prevType,
        prevStart,
        prevEnd,
        prevHours,
        swapNote
      });
    }
  }

  // 2. في حال عدم وجود تبديل معتمد، استخراج الجدول الطبيعي للموظف
  return cacheAndReturn(getEmployeeBaseDaySchedule(empId, dateStr, state, targetBranchId));
}

/**
 * تطبيق التبديل في كائنات الجداول (Rosters) في الذاكرة لتخزين تواريخ التبديل بدقة
 * دون الإخلال بأسماء أيام الأسبوع المتكررة
 */
export function applyShiftSwapToRosters(targetReq, currentRosters = [], employees = []) {
  if (!targetReq || (targetReq.type !== 'swap' && targetReq.type !== 'shift_swap' && targetReq.type !== 'shift_edit')) {
    return currentRosters;
  }

  const empAId = String(targetReq.requesterEmpId || targetReq.employeeId || '');
  const empBId = String(targetReq.targetEmpId || targetReq.targetEmployeeId || targetReq.peerEmployeeId || '');
  const dateA = targetReq.requesterDate || targetReq.date || targetReq.startDate || getRealTodayStr();
  const dateB = targetReq.targetDate || targetReq.targetSwapDate || dateA;

  const monthKeyA = dateA.slice(0, 7);
  const monthKeyB = dateB.slice(0, 7);

  let updatedRosters = [...currentRosters];

  const ensureRoster = (empId, monthKey, targetDate = null) => {
    let ros = findEmployeeRoster(empId, targetDate || monthKey, { rosters: updatedRosters, employees });
    if (!ros) {
      ros = updatedRosters.find((r) => String(r.employeeId) === String(empId) && (r.month === monthKey || !r.month) && r.status === 'approved');
    }
    if (!ros) {
      ros = updatedRosters.find((r) => String(r.employeeId) === String(empId) && (r.month === monthKey || !r.month));
    }
    if (!ros) {
      const empObj = (employees || []).find((e) => e && (String(e.id) === String(empId) || (e.code && String(e.code) === String(empId))));
      ros = {
        id: `ros_${empId}_${monthKey}_${Date.now()}`,
        employeeId: empId,
        branchId: empObj?.branchId || null,
        month: monthKey,
        schedule: { ...DEFAULT_WEEKLY_SCHEDULE },
        status: 'approved',
        approvedAt: new Date().toISOString()
      };
      updatedRosters.push(ros);
    }
    return ros;
  };

  if (targetReq.type === 'shift_edit') {
    const ros = ensureRoster(empAId, monthKeyA, dateA);
    const newSchedule = { ...(ros.schedule || {}) };
    const nextType = targetReq.newDayType || (targetReq.isNoShift ? 'no_shift' : (targetReq.isOff ? 'off' : 'shift'));
    const isOffNext = nextType === 'off';
    const isNoShiftNext = nextType === 'no_shift';
    const updatedDayItem = {
      type: nextType,
      start: (isOffNext || isNoShiftNext) ? '' : (targetReq.newStart || '08:00'),
      end: (isOffNext || isNoShiftNext) ? '' : (targetReq.newEnd || '16:00'),
      hours: (isOffNext || isNoShiftNext) ? 0 : (targetReq.newHours || 8),
      isOff: isOffNext,
      isNoShift: isNoShiftNext
    };
    newSchedule[dateA] = updatedDayItem;

    updatedRosters = updatedRosters.map((r) => r.id === ros.id ? { ...r, schedule: newSchedule, status: 'approved' } : r);
    return updatedRosters;
  }

  if (empAId && empBId) {
    const empAObj = (employees || []).find((e) => e && (String(e.id) === empAId || (e.code && String(e.code) === empAId)));
    const empBObj = (employees || []).find((e) => e && (String(e.id) === empBId || (e.code && String(e.code) === empBId)));
    const empAName = empAObj?.name || targetReq.requesterEmpName || 'الموظف الأول';
    const empBName = empBObj?.name || targetReq.targetEmpName || 'الموظف الثاني';

    const rosA = ensureRoster(empAId, monthKeyA, dateA);
    const rosB = ensureRoster(empBId, monthKeyB, dateB);

    const schedA = { ...(rosA.schedule || {}) };
    const schedB = { ...(rosB.schedule || {}) };

    const jsDayA = new Date(dateA + 'T00:00:00').getDay();
    const jsDayB = new Date(dateB + 'T00:00:00').getDay();

    const getBase = (sched, jsDay, dStr) => {
      if (sched[dStr] && sched[dStr].prevType) {
        const prevType = sched[dStr].prevType;
        if (prevType === 'no_shift') {
          return buildNonWorkingDayItem(ROSTER_DAY_TYPES.NO_SHIFT);
        }
        const isOffPrev = prevType === 'off';
        return {
          type: isOffPrev ? 'off' : 'shift',
          isOff: isOffPrev,
          isNoShift: false,
          start: isOffPrev ? '' : (sched[dStr].prevStart || '08:00'),
          end: isOffPrev ? '' : (sched[dStr].prevEnd || '16:00'),
          hours: isOffPrev ? 0 : (sched[dStr].prevHours || 8)
        };
      }
      return getDayScheduleFromMap(sched, jsDay, null) || { type: 'shift', isOff: false, isNoShift: false, start: '08:00', end: '16:00', hours: 8 };
    };

    const buildSwappedDay = (taken, prev, peerId, peerName) => {
      const takenType = resolveDayItemType(taken);
      const prevType = resolveDayItemType(prev);
      const isNonWork = takenType !== ROSTER_DAY_TYPES.SHIFT;
      return {
        type: takenType,
        isOff: takenType === ROSTER_DAY_TYPES.OFF,
        isNoShift: takenType === ROSTER_DAY_TYPES.NO_SHIFT,
        start: isNonWork ? '' : (taken.start || '08:00'),
        end: isNonWork ? '' : (taken.end || '16:00'),
        hours: isNonWork ? 0 : (taken.hours !== undefined ? taken.hours : 8),
        isSwapped: true,
        swappedWith: peerId,
        swappedWithName: peerName,
        swapRequestId: targetReq.id,
        prevType,
        prevStart: prev.start || '',
        prevEnd: prev.end || '',
        prevHours: prev.hours || 0
      };
    };

    const origA_on_dateA = getBase(schedA, jsDayA, dateA);
    const origB_on_dateA = getBase(schedB, jsDayA, dateA);
    schedA[dateA] = buildSwappedDay(origB_on_dateA, origA_on_dateA, empBId, empBName);
    schedB[dateA] = buildSwappedDay(origA_on_dateA, origB_on_dateA, empAId, empAName);

    if (dateA !== dateB) {
      const origA_on_dateB = getBase(schedA, jsDayB, dateB);
      const origB_on_dateB = getBase(schedB, jsDayB, dateB);
      schedA[dateB] = buildSwappedDay(origB_on_dateB, origA_on_dateB, empBId, empBName);
      schedB[dateB] = buildSwappedDay(origA_on_dateB, origB_on_dateB, empAId, empAName);
    }

    updatedRosters = updatedRosters.map((r) => {
      if (r.id === rosA.id) return { ...r, schedule: schedA, status: 'approved' };
      if (r.id === rosB.id) return { ...r, schedule: schedB, status: 'approved' };
      return r;
    });
  }

  return updatedRosters;
}

/**
 * فحص اقتراب/انتهاء الدورة الشهرية وتوليد إشعار رسمي للموظف بوجوب إرسال جدوله الشهري
 * @param {object} state - حالة المنظومة
 * @param {object} emp - بيانات الموظف
 * @returns {object|null} - إشعار جديد إذا وجب الإرسال، أو null إذا كان مرسلاً بالفعل أو الموظف لديه جدول
 */
export function checkAndTriggerCycleEndRosterReminder(state, emp) {
  if (!emp || !state) return null;
  if (emp.noMonthlySchedule) return null;
  const empIdStr = String(emp.id || emp.code || '');
  if (!empIdStr) return null;

  const todayStr = getRealTodayStr();
  const orgSettings = state.orgSettings || {};
  const currentActiveMonth = getActivePayrollMonth(orgSettings);
  const currentCycle = getCycleDateRange(currentActiveMonth, orgSettings);

  // حساب موعد نهاية الدورة الحالية:
  // إذا كنا في آخر 5 أيام من الدورة الحالية أو بعدها، الهدف هو الدورة التالية أو الحالية إن لم يكن لها جدول
  const today = new Date(todayStr + 'T00:00:00');
  const cycleEnd = new Date(currentCycle.endDate + 'T00:00:00');
  const diffDays = Math.round((cycleEnd.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));

  // تحديد الشهر المستهدف للجدول
  let targetMonth = currentActiveMonth;
  if (diffDays <= 5) {
    const [y, m] = currentActiveMonth.split('-').map(Number);
    const nextM = m === 12 ? 1 : m + 1;
    const nextY = m === 12 ? y + 1 : y;
    targetMonth = `${nextY}-${String(nextM).padStart(2, '0')}`;
  }

  const targetCycle = getCycleDateRange(targetMonth, orgSettings);

  // 1. فحص هل للموظف جدول معتمد لهذا الشهر المستهدف
  const targetBranch = emp.branchId || (emp.branchesDetails?.[0]?.branchId) || null;
  const approvedRoster = findEmployeeRoster(emp.id, targetCycle.startDate, state, targetBranch);
  if (approvedRoster && approvedRoster.schedule && Object.keys(approvedRoster.schedule).length > 0) {
    return null; // لديه جدول معتمد بالفعل
  }

  // 2. فحص هل الموظف لديه طلب تعديل/إنشاء جدول قيد المراجعة بالفعل لهذا الشهر
  const hasPendingReq = (state.requests || []).some(
    (r) =>
      (String(r.employeeId) === empIdStr || (emp.code && String(r.employeeCode) === String(emp.code))) &&
      (r.type === 'roster_update' || r.type === 'roster_edit' || r.type === 'roster_edit_request') &&
      (r.month === targetMonth || (r.fromDate && r.fromDate <= targetCycle.endDate && r.toDate >= targetCycle.startDate)) &&
      (r.status === 'pending' || r.status === 'pending_admin' || r.status === 'pending_branch')
  );
  if (hasPendingReq) {
    return null; // الموظف أرسل طلبه وهو قيد المراجعة
  }

  // 3. فحص هل تم إرسال إشعار تذكير لهذا الموظف لنفس الدورة الشهرية مسبقاً (لمنع التكرار المزعج)
  const alreadyNotified = (state.notifications || []).some(
    (n) =>
      n.type === 'roster_reminder' &&
      (String(n.targetEmployeeId) === empIdStr || String(n.employeeId) === empIdStr) &&
      n.targetMonth === targetMonth
  );
  if (alreadyNotified) {
    return null; // تم إشعاره بالفعل لهذه الدورة
  }

  // 4. إنشاء إشعار تذكير رسمي للموظف
  const notifId = `notif_roster_reminder_${targetMonth}_${empIdStr}_${Date.now()}`;
  const newNotification = {
    id: notifId,
    type: 'roster_reminder',
    typeLabel: 'تذكير الجدول الشهري',
    icon: '📅',
    title: `📅 تذكير دورة الرواتب: مطلوب إرسال الجدول الشهري لشهر (${targetMonth})`,
    message: `اقتربت/انتهت دورة العمل الحالية، يرجى إعداد وإرسال جدول الشيفتات الشهري للدورة الجديدة (${targetCycle.shortLabel}) لمدير الفرع والإدارة العليا للاعتماد.`,
    targetEmployeeId: String(emp.id || emp.code),
    employeeId: String(emp.id || emp.code),
    targetRole: 'employee',
    targetMonth,
    linkTab: 'roster',
    autoOpenModal: true,
    actionRequired: true,
    read: false,
    date: todayStr,
    timestamp: new Date().toISOString()
  };

  return newNotification;
}

export function normalizeSchedule(rawSchedule, monthOrCycleRange = null, options = {}) {
  if (!rawSchedule || typeof rawSchedule !== 'object' || Object.keys(rawSchedule).length === 0) {
    return null;
  }
  const dayKeyMap = {
    'saturday': 'السبت',
    'sunday': 'الأحد',
    'monday': 'الاثنين',
    'tuesday': 'الثلاثاء',
    'wednesday': 'الأربعاء',
    'thursday': 'الخميس',
    'friday': 'الجمعة',
    'السبت': 'السبت',
    'الأحد': 'الأحد',
    'الاحد': 'الأحد',
    'الإثنين': 'الاثنين',
    'الاثنين': 'الاثنين',
    'الثلاثاء': 'الثلاثاء',
    'الأربعاء': 'الأربعاء',
    'الاربعاء': 'الأربعاء',
    'الخميس': 'الخميس',
    'الجمعة': 'الجمعة',
    '0': 'الأحد',
    '1': 'الاثنين',
    '2': 'الثلاثاء',
    '3': 'الأربعاء',
    '4': 'الخميس',
    '5': 'الجمعة',
    '6': 'السبت',
    'day_0': 'الأحد',
    'day_1': 'الاثنين',
    'day_2': 'الثلاثاء',
    'day_3': 'الأربعاء',
    'day_4': 'الخميس',
    'day_5': 'الجمعة',
    'day_6': 'السبت'
  };

  const normalized = {};
  const isoDates = [];
  const arDayNames = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];

  Object.entries(rawSchedule).forEach(([key, val]) => {
    const rawKey = String(key).trim();
    const cleanKey = rawKey.toLowerCase();
    const mappedDay = dayKeyMap[cleanKey] || dayKeyMap[key];
    const isIso = /^\d{4}-\d{2}-\d{2}$/.test(rawKey);
    const targetKey = mappedDay || (isIso ? rawKey : null);

    if (targetKey && val && typeof val === 'object') {
      const dayType = resolveDayItemType(val);
      const isNoShift = dayType === ROSTER_DAY_TYPES.NO_SHIFT;
      const isOff = dayType === ROSTER_DAY_TYPES.OFF;
      const item = isNoShift
        ? buildNonWorkingDayItem(ROSTER_DAY_TYPES.NO_SHIFT, val)
        : {
          ...val,
          type: isOff ? 'off' : 'shift',
          isOff,
          isNoShift: false,
          start: isOff ? '' : (val.start || val.checkIn || ''),
          end: isOff ? '' : (val.end || val.checkOut || ''),
          hours: val.hours !== undefined ? val.hours : (isOff ? 0 : 8)
        };
      normalized[targetKey] = item;

      if (isIso) {
        isoDates.push({ dateStr: rawKey, item });
      }
    }
  });

  // إذا كانت هناك تواريخ رقمية ISO محددة في الجدول (مثل تقويم شهر كامل):
  // نقوم بمطابقة واستنتاج القالب الأسبوعي القياسي (السبت..الجمعة) من النمط الغالب لتلك التواريخ
  // لضمان التناسق التام بين تقويم الأيام والقالب الأسبوعي
  if (isoDates.length > 0) {
    const weekdayBuckets = {
      'الأحد': [], 'الاثنين': [], 'الثلاثاء': [], 'الأربعاء': [],
      'الخميس': [], 'الجمعة': [], 'السبت': []
    };

    isoDates.forEach(({ dateStr, item }) => {
      try {
        const jsDay = new Date(dateStr + 'T00:00:00').getDay();
        const arDay = arDayNames[jsDay];
        if (arDay) {
          weekdayBuckets[arDay].push(item);
        }
      } catch { }
    });

    Object.entries(weekdayBuckets).forEach(([arDay, items]) => {
      if (items.length > 0) {
        let offCount = 0;
        let noShiftCount = 0;
        let shiftCount = 0;
        let sampleShift = null;

        items.forEach((it) => {
          const itType = resolveDayItemType(it);
          if (itType === ROSTER_DAY_TYPES.NO_SHIFT) {
            noShiftCount++;
          } else if (itType === ROSTER_DAY_TYPES.OFF) {
            offCount++;
          } else {
            shiftCount++;
            if (!sampleShift && it.start && it.end) {
              sampleShift = it;
            }
          }
        });

        // إذا كان هناك إجماع أو أغلبية واضحة للأيام في الشهر
        if (noShiftCount > shiftCount && noShiftCount >= offCount) {
          normalized[arDay] = buildNonWorkingDayItem(ROSTER_DAY_TYPES.NO_SHIFT);
        } else if (offCount > shiftCount) {
          normalized[arDay] = {
            type: 'off',
            isOff: true,
            isNoShift: false,
            start: '',
            end: '',
            hours: 0
          };
        } else if (shiftCount >= (offCount + noShiftCount) && sampleShift) {
          normalized[arDay] = {
            ...sampleShift,
            type: 'shift',
            isOff: false,
            isNoShift: false,
            start: sampleShift.start || '08:00',
            end: sampleShift.end || '16:00',
            hours: sampleShift.hours !== undefined ? sampleShift.hours : 8
          };
        } else if (!normalized[arDay] && items[0]) {
          normalized[arDay] = items[0];
        }
      }
    });
  }

  if (monthOrCycleRange) {
    return projectRosterToMonth(normalized, monthOrCycleRange, options);
  }

  return Object.keys(normalized).length > 0 ? normalized : null;
}

/**
 * 🌟 المحرك الشامل لإسقاط ومزامنة الجدول الأسبوعي على كامل أيام الشهر وتوليد خريطة متكاملة
 * يضمن التزامن التام 100% بين النمط الأسبوعي (السبت..الجمعة) والتواريخ الفعلية (YYYY-MM-DD)
 */
export function projectRosterToMonth(rawSchedule, cycleRangeOrMonth, options = {}) {
  if (!rawSchedule || typeof rawSchedule !== 'object') return null;

  // استخراج النمط الأساسي بدون تشويه
  let baseSchedule = rawSchedule;
  const dayKeyMap = {
    'saturday': 'السبت', 'sunday': 'الأحد', 'monday': 'الاثنين', 'tuesday': 'الثلاثاء',
    'wednesday': 'الأربعاء', 'thursday': 'الخميس', 'friday': 'الجمعة',
    'السبت': 'السبت', 'الأحد': 'الأحد', 'الاحد': 'الأحد', 'الإثنين': 'الاثنين',
    'الاثنين': 'الاثنين', 'الثلاثاء': 'الثلاثاء', 'الأربعاء': 'الأربعاء', 'الاربعاء': 'الأربعاء',
    'الخميس': 'الخميس', 'الجمعة': 'الجمعة'
  };

  const normalized = {};
  Object.entries(rawSchedule).forEach(([k, v]) => {
    if (!v || typeof v !== 'object') return;
    const cleanK = String(k).trim().toLowerCase();
    const mapped = dayKeyMap[cleanK] || dayKeyMap[k];
    const isIso = /^\d{4}-\d{2}-\d{2}$/.test(String(k).trim());
    const targetKey = mapped || (isIso ? String(k).trim() : null);
    if (targetKey) {
      const dayType = resolveDayItemType(v);
      if (dayType === ROSTER_DAY_TYPES.NO_SHIFT) {
        normalized[targetKey] = buildNonWorkingDayItem(ROSTER_DAY_TYPES.NO_SHIFT, v);
      } else {
        const isOff = dayType === ROSTER_DAY_TYPES.OFF;
        normalized[targetKey] = {
          ...v,
          type: isOff ? 'off' : 'shift',
          isOff,
          isNoShift: false,
          start: isOff ? '' : (v.start || v.checkIn || ''),
          end: isOff ? '' : (v.end || v.checkOut || ''),
          hours: v.hours !== undefined ? v.hours : (isOff ? 0 : 8)
        };
      }
    }
  });

  let startDate = null;
  let endDate = null;

  if (cycleRangeOrMonth && typeof cycleRangeOrMonth === 'object' && cycleRangeOrMonth.startDate && cycleRangeOrMonth.endDate) {
    startDate = cycleRangeOrMonth.startDate;
    endDate = cycleRangeOrMonth.endDate;
  } else if (typeof cycleRangeOrMonth === 'string' && cycleRangeOrMonth) {
    const monthStr = cycleRangeOrMonth.slice(0, 7);
    try {
      const cr = getCycleDateRange(monthStr, options.orgSettings || {});
      startDate = cr.startDate;
      endDate = cr.endDate;
    } catch {
      const parts = monthStr.split('-').map(Number);
      if (parts.length >= 2) {
        const y = parts[0];
        const m = parts[1];
        const daysInM = new Date(y, m, 0).getDate();
        startDate = `${monthStr}-01`;
        endDate = `${monthStr}-${String(daysInM).padStart(2, '0')}`;
      }
    }
  }

  if (!startDate || !endDate) {
    return Object.keys(normalized).length > 0 ? normalized : null;
  }

  const projected = { ...normalized };
  const rawHireDate = options.hireDate || options.empHireDate;
  const hireDate = rawHireDate ? normalizeDateStr(rawHireDate) : '';

  try {
    const cur = new Date(startDate + 'T00:00:00');
    const end = new Date(endDate + 'T00:00:00');

    while (cur <= end) {
      const y = cur.getFullYear();
      const m = String(cur.getMonth() + 1).padStart(2, '0');
      const d = String(cur.getDate()).padStart(2, '0');
      const dateStr = `${y}-${m}-${d}`;
      const dayLabel = arabicWeekday(dateStr) || arabicWeekday(cur);

      // حصانة ما قبل التعيين
      if (hireDate && dateStr < hireDate) {
        projected[dateStr] = {
          type: 'off',
          isOff: true,
          isPreHire: true,
          hours: 0,
          start: '',
          end: '',
          label: `خارج نطاق التعاقد (تاريخ التعيين: ${hireDate})`
        };
      } else if (options.overrideAllWithWeekly || !projected[dateStr]) {
        // تطبيق النمط الأسبوعي على هذا التاريخ إذا لم يكن مخصصاً سلفاً أو طُلب فرض النمط
        const weeklyItem = normalized[dayLabel] || DEFAULT_WEEKLY_SCHEDULE[dayLabel];
        if (weeklyItem) {
          projected[dateStr] = {
            ...weeklyItem,
            ...(options.branchId ? { branchId: options.branchId } : {}),
            ...(options.branchName ? { branchName: options.branchName } : {})
          };
        }
      }

      cur.setDate(cur.getDate() + 1);
    }
  } catch (err) {
    console.warn('projectRosterToMonth error:', err);
  }

  // التأكد من وجود مفاتيح الأيام الأسبوعية السبعة
  const weekdays = ['السبت', 'الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة'];
  weekdays.forEach((wd) => {
    if (!projected[wd]) {
      projected[wd] = normalized[wd] || DEFAULT_WEEKLY_SCHEDULE[wd];
    }
  });

  return projected;
}

export function getResolvedEmployeeRoster(employee, targetBranchId, arg3, arg4 = null) {
  if (!employee) return null;

  // 1. Flexible Argument Normalization (handles any parameter order)
  let state = null;
  let selectedMonth = null;
  let targetDateStr = null;
  let explicitBranchId = targetBranchId;

  const isState = (val) => val && typeof val === 'object' && (val.rosters || val.requests || val.employees || val.branches || val.orgSettings !== undefined);
  const isDate = (val) => typeof val === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(val.trim());
  const isMonth = (val) => typeof val === 'string' && /^\d{4}-\d{1,2}$/.test(val.trim());

  if (isState(arg3)) {
    state = arg3;
    if (isDate(arg4)) targetDateStr = arg4.trim();
    else if (isMonth(arg4)) selectedMonth = arg4.trim();
    else if (typeof arg4 === 'string') selectedMonth = arg4.match(/^\d{4}-\d{1,2}/)?.[0] || arg4;
  } else if (isState(arg4)) {
    state = arg4;
    if (isDate(arg3)) targetDateStr = arg3.trim();
    else if (isMonth(arg3)) selectedMonth = arg3.trim();
    else if (typeof arg3 === 'string') selectedMonth = arg3.match(/^\d{4}-\d{1,2}/)?.[0] || arg3;
  } else if (isState(explicitBranchId)) {
    state = explicitBranchId;
    explicitBranchId = null;
    if (isDate(arg3)) targetDateStr = arg3.trim();
    else if (isMonth(arg3)) selectedMonth = arg3.trim();
    else if (typeof arg3 === 'string') selectedMonth = arg3.match(/^\d{4}-\d{1,2}/)?.[0] || arg3;
  } else if (arg3 && typeof arg3 === 'object') {
    state = arg3;
    if (isDate(arg4)) targetDateStr = arg4.trim();
    else if (isMonth(arg4)) selectedMonth = arg4.trim();
    else if (typeof arg4 === 'string') selectedMonth = arg4.match(/^\d{4}-\d{1,2}/)?.[0] || arg4;
  }

  // If explicitBranchId is a date or month:
  if (isDate(explicitBranchId)) {
    targetDateStr = explicitBranchId.trim();
    explicitBranchId = null;
  } else if (isMonth(explicitBranchId)) {
    selectedMonth = explicitBranchId.trim();
    explicitBranchId = null;
  }

  // 🌟 إذا تم تمرير تاريخ يوم محدد (مثل: '2026-10-21')، نحدد دورة الرواتب الصحيحة لذلك اليوم تلقائياً
  if (targetDateStr) {
    try {
      selectedMonth = getActivePayrollMonth(state?.orgSettings || {}, new Date(targetDateStr + 'T00:00:00'));
    } catch {
      selectedMonth = targetDateStr.slice(0, 7);
    }
  }

  if (!state) return null;

  // 2. Resolve Employee Record and Identifiers
  let empObj = null;
  let empIdStr = '';
  let empCodeStr = '';

  if (typeof employee === 'object' && employee !== null) {
    empObj = employee;
    empIdStr = String(employee.id || employee.employeeId || employee.empId || '').trim();
    empCodeStr = String(employee.code || employee.employeeCode || employee.empCode || '').trim();
  } else if (typeof employee === 'string' || typeof employee === 'number') {
    empIdStr = String(employee).trim();
  }

  // Look up in state.employees if empObj is missing or has missing branches
  const partition = state?._payrollPartition?._isPayrollPartition ? state._payrollPartition : null;
  if (!empObj || !empObj.branchesDetails) {
    const found = partition
      ? (partition.empByKey.get(empIdStr) || (empCodeStr ? partition.empByKey.get(empCodeStr) : null))
      : (state.employees || []).find(e => e && (
        (empIdStr && String(e.id).trim() === empIdStr) ||
        (empIdStr && e.code && String(e.code).trim() === empIdStr) ||
        (empCodeStr && String(e.code).trim() === empCodeStr) ||
        (empCodeStr && String(e.id).trim() === empCodeStr)
      ));
    if (found) {
      empObj = { ...found, ...(typeof employee === 'object' ? employee : {}) };
      empIdStr = String(found.id).trim();
      if (found.code) empCodeStr = String(found.code).trim();
    }
  }

  const effectiveEmp = empObj || (typeof employee === 'object' ? employee : { id: empIdStr, code: empCodeStr });

  // إذا كان الموظف بدون جدول شهري (دوام حر / مرن بالساعات)
  if (effectiveEmp && (effectiveEmp.noMonthlySchedule || effectiveEmp.isVariableHours || effectiveEmp.variableHours || effectiveEmp.hasNoRoster || effectiveEmp.scheduleType === 'flexible')) {
    return null;
  }

  const targetBIdStr = explicitBranchId ? String(explicitBranchId).trim() : null;
  const resolvedMemoKey = partition ? `${empIdStr || empCodeStr}|${targetBIdStr || ''}|${selectedMonth ? String(selectedMonth).trim() : ''}` : '';
  if (partition && partition.resolvedRosterMemo?.has(resolvedMemoKey)) {
    return partition.resolvedRosterMemo.get(resolvedMemoKey);
  }
  const cacheRosterRes = (res) => {
    if (partition && partition.resolvedRosterMemo) {
      partition.resolvedRosterMemo.set(resolvedMemoKey, res);
    }
    return res;
  };

  const rosters = partition
    ? ((partition.rostersByEmp.get(empIdStr) || []).concat(empCodeStr && empCodeStr !== empIdStr ? (partition.rostersByEmp.get(empCodeStr) || []) : []))
    : (state.rosters || []);
  const empBucketForRoster = partition
    ? (partition.reqBucketsByEmp.get(empIdStr) || (empCodeStr ? partition.reqBucketsByEmp.get(empCodeStr) : null))
    : null;
  const requests = partition
    ? (empBucketForRoster?.shiftAdj?.length ? empBucketForRoster.shiftAdj : (empBucketForRoster?.all || []))
    : (state.requests || []);

  // Find target branch object in state.branches if available
  const targetBObj = targetBIdStr
    ? (partition?.branchLookup
      ? (partition.branchLookup.exactMap.get(targetBIdStr) || partition.branchLookup.exactMap.get(targetBIdStr.toLowerCase()) || null)
      : (state.branches || []).find(b =>
        b && (
          String(b.id) === targetBIdStr ||
          String(b.branchCode || '') === targetBIdStr ||
          (b.name && String(b.name).trim().toLowerCase() === targetBIdStr.toLowerCase())
        )
      ))
    : null;

  const isMultiBranch = Array.isArray(effectiveEmp?.branchesDetails) && effectiveEmp.branchesDetails.length > 1;

  // Month Normalizer (e.g. '2026-9' -> '2026-09')
  const normalizeMonth = (m) => {
    if (!m) return null;
    const str = String(m).trim();
    const parts = str.split('-');
    if (parts.length === 2) {
      return `${parts[0]}-${parts[1].padStart(2, '0')}`;
    }
    return str;
  };

  const normSelectedMonth = normalizeMonth(selectedMonth);

  // Flexible Employee matching (by id or code in both directions and across aliases)
  const matchesEmployee = (item) => {
    if (!item) return false;
    const itemEmpId = String(item.employeeId || item.empId || item.id || item.employee?.id || '').trim();
    const itemEmpCode = String(item.employeeCode || item.empCode || item.code || item.employee?.code || '').trim();
    return (
      (empIdStr && itemEmpId === empIdStr) ||
      (empCodeStr && itemEmpCode === empCodeStr) ||
      (empCodeStr && itemEmpId === empCodeStr) ||
      (empIdStr && itemEmpCode === empIdStr)
    );
  };

  // Safe Branch String Extractor
  const extractBranchStr = (val) => {
    if (!val) return '';
    if (typeof val === 'object') {
      return String(val.id || val.branchId || val.name || val.branchName || '').trim();
    }
    return String(val).trim();
  };

  // Flexible Branch matching
  const branchMatches = (itemBranchId) => {
    if (!targetBIdStr) return true;
    const itemBStr = extractBranchStr(itemBranchId);

    // If item explicitly has no branch specified, check if employee belongs to targetBranch
    if (!itemBStr || itemBStr === 'all' || itemBStr === 'all_branches') {
      return true;
    }

    // Direct string match (case-insensitive)
    if (itemBStr.toLowerCase() === targetBIdStr.toLowerCase()) return true;

    if (targetBObj) {
      if (itemBStr === String(targetBObj.id) ||
        (targetBObj.branchCode && itemBStr.toLowerCase() === String(targetBObj.branchCode).toLowerCase()) ||
        (targetBObj.name && itemBStr.toLowerCase() === String(targetBObj.name).trim().toLowerCase())) {
        return true;
      }
    }

    // إذا كان للروستر فرع صريح، يجب أن يطابق الفرع المطلوب بدقة
    if (itemBStr && itemBStr !== 'all' && itemBStr !== 'all_branches') {
      const matchesTarget = itemBStr.toLowerCase() === targetBIdStr.toLowerCase() ||
        (targetBObj && (
          itemBStr === String(targetBObj.id) ||
          (targetBObj.branchCode && itemBStr.toLowerCase() === String(targetBObj.branchCode).toLowerCase()) ||
          (targetBObj.name && itemBStr.toLowerCase() === String(targetBObj.name).trim().toLowerCase())
        ));
      return Boolean(matchesTarget);
    }

    // إذا لم يكن للروستر فرع محدد (جدول عام)، نتحقق من أن الموظف يعمل بالفعل في هذا الفرع المستهدف
    const empPrimaryBStr = extractBranchStr(effectiveEmp.branchId);
    if (empPrimaryBStr && (empPrimaryBStr === targetBIdStr || (targetBObj && empPrimaryBStr === String(targetBObj.id)))) {
      return true;
    }

    const isCurrentlyInBranch = Array.isArray(effectiveEmp.branchesDetails) && effectiveEmp.branchesDetails.some(bd => {
      if (!bd || bd.isResigned || bd.resigned || bd.status === 'resigned') return false;
      const bdStr = extractBranchStr(bd.branchId || bd.id);
      return bdStr === targetBIdStr || (targetBObj && bdStr === String(targetBObj.id));
    });

    return Boolean(isCurrentlyInBranch);
  };

  // Determine Cycle Date Range if selectedMonth is provided
  let cycleRange = null;
  if (selectedMonth && typeof selectedMonth === 'string') {
    try {
      cycleRange = getCycleDateRange(selectedMonth, state?.orgSettings || {});
    } catch {
      const parts = selectedMonth.split('-').map(Number);
      if (parts.length >= 2) {
        const y = parts[0];
        const m = parts[1];
        const daysInM = new Date(y, m, 0).getDate();
        cycleRange = {
          startDate: `${selectedMonth}-01`,
          endDate: `${selectedMonth}-${String(daysInM).padStart(2, '0')}`
        };
      }
    }
  }

  // Scoring function to pick the most relevant approved roster
  const getCandidateScore = (item) => {
    let score = 0;
    const rawMonth = item.month || (item.fromDate ? String(item.fromDate).slice(0, 7) : null);
    const itemMonth = normalizeMonth(rawMonth);

    if (normSelectedMonth) {
      // 1. Direct exact month match (dominant priority: 1000 points)
      if (itemMonth === normSelectedMonth) {
        score = 1000;
      }
      // 2. Date range overlaps with this month's payroll cycle
      else if (cycleRange && item.fromDate && item.toDate) {
        if (item.fromDate <= cycleRange.endDate && item.toDate >= cycleRange.startDate) {
          score = 900;
        }
      }
      // 3. fromDate starts within this cycle
      else if (cycleRange && item.fromDate && item.fromDate >= cycleRange.startDate && item.fromDate <= cycleRange.endDate) {
        score = 850;
      }
      // 4. fromDate starts with selectedMonth
      else if (item.fromDate && normalizeMonth(String(item.fromDate).slice(0, 7)) === normSelectedMonth) {
        score = 800;
      }
      // 5. Standing / Recurring schedule (perpetual operational roster without month/date boundaries)
      else if (!item.month && !item.fromDate) {
        score = 500;
      }
      // 6. Most recent approved roster from an earlier month/cycle that carries forward
      else if (itemMonth && itemMonth < normSelectedMonth) {
        score = 200;
      }
      // 7. Approved roster starting earlier
      else if (cycleRange && item.fromDate && item.fromDate < cycleRange.startDate) {
        score = (!item.toDate || item.toDate >= cycleRange.startDate) ? 150 : 100;
      }
      // 8. General approved roster
      else {
        score = 50;
      }
    } else {
      // No selectedMonth filter requested -> prefer standing or newest
      if (!item.month && !item.fromDate) score = 500;
      else score = 200;
    }

    // Give priority to rosters with an actual schedule object and valid days
    const sch = item.schedule || item.shifts || item.workSchedule || item.newSchedule;
    if (sch && typeof sch === 'object' && Object.keys(sch).length > 0) {
      score += 5;
      // أولوية إضافية للجداول التي تحتوي على تواريخ تفصيلية للدورة الكاملة
      if (Object.keys(sch).some(k => /^\d{4}-\d{2}-\d{2}$/.test(k))) {
        score += 20;
      }
      // 🌟 أولوية حاسمة إذا كان الجدول يحتوي على التاريخ المطلوب بالتحديد
      if (targetDateStr && sch[targetDateStr]) {
        score += 50;
      }
    }

    // أولوية مطلقة للسجلات المتطابقة صراحة مع الفرع المستهدف (+200 نقطة)
    if (targetBIdStr && item.branchId) {
      const itemBStr = extractBranchStr(item.branchId);
      if (itemBStr.toLowerCase() === targetBIdStr.toLowerCase() || (targetBObj && itemBStr === String(targetBObj.id))) {
        score += 200;
      }
    }

    // إذا لم يحدد فرع مستهدف وطلبنا جدولاً شاملاً، نمنح أولوية إضافية للجدول الموحد الرئيسي (+50 نقطة كمعيار فرعي)
    if (!targetBIdStr && (item.isUnifiedMaster || item.id?.includes('unified') || (item.isMultiBranch && !String(item.id || '').includes('_b_')))) {
      score += 50;
    }

    return score;
  };

  const isUnifiedMultiBranchRecord = (item) =>
    Boolean(item && (item.isUnifiedMaster || String(item.id || '').includes('unified') || (item.isMultiBranch && !String(item.id || '').includes('_b_'))));

  const candidates = [];

  // 1. Gather all matching approved records from state.rosters
  rosters.forEach((r) => {
    if (!matchesEmployee(r)) return;
    if (r.status === 'rejected' || r.status === 'draft' || r.isFallback) return;

    const rawSch = r.schedule || r.shifts || r.workSchedule || r.newSchedule;
    const hasValidSch = Boolean(rawSch && typeof rawSch === 'object' && Object.keys(rawSch).length > 0);

    const isApproved =
      r.status === 'approved' ||
      r.status === 'active' ||
      r.status === 'معتمد' ||
      r.adminApproved === true ||
      r.branchApproved === true ||
      r.isApproved === true ||
      (!r.status && hasValidSch);

    if (!isApproved) return;
    if (!branchMatches(r.branchId) && !isUnifiedMultiBranchRecord(r)) return;

    const score = getCandidateScore({ ...r, schedule: rawSch });
    candidates.push({
      ...r,
      schedule: rawSch,
      score,
      approvedAt: r.approvedAt || r.adminApprovedAt || r.branchApprovedAt || r.updatedAt || r.createdAt || '2000-01-01',
      source: 'rosters'
    });
  });

  // 2. Gather all matching approved records from state.requests
  requests.forEach((req) => {
    if (!matchesEmployee(req)) return;
    if (req.supersededByAdmin || req.status === 'superseded' || req.status === 'rejected' || req.status === 'cancelled' || req.isCancelled) return;

    const rawSch = req.schedule || req.newSchedule || req.details?.schedule || req.roster?.schedule || req.workSchedule;
    const hasValidSch = Boolean(rawSch && typeof rawSch === 'object' && Object.keys(rawSch).length > 0);
    if (!hasValidSch) return;

    const reqType = String(req.type || '').toLowerCase();
    // استبعاد طلبات تعديل اليوم الواحد أو التبديل من منافسة الجدول الشهري الكامل؛
    // لأنها تُطبَّق على مستوى اليوم المحدد داخل getEmployeeDaySchedule ولا يجوز أن تستبدل جدول الشهر كله.
    if (
      reqType === 'shift_adjustment' ||
      reqType === 'shift_edit' ||
      reqType === 'shift_swap' ||
      reqType === 'swap' ||
      (req.date && !reqType.includes('roster') && Object.keys(rawSch).length <= 2)
    ) {
      return;
    }
    const isRosterType =
      !req.type ||
      reqType.includes('roster') ||
      reqType.includes('schedule') ||
      Boolean(req.schedule || req.newSchedule);

    if (!isRosterType) return;

    const isApproved =
      req.status === 'approved' ||
      req.status === 'active' ||
      req.status === 'معتمد' ||
      req.adminApproved === true ||
      req.isApproved === true;

    if (!isApproved) return;
    if (!branchMatches(req.branchId) && !isUnifiedMultiBranchRecord(req)) return;

    const reqItem = {
      id: req.id,
      employeeId: req.employeeId || employee.id,
      branchId: req.branchId || targetBranchId || employee.branchId,
      month: req.month,
      fromDate: req.fromDate,
      toDate: req.toDate,
      schedule: rawSch,
      status: 'approved',
      approvedAt: req.approvedAt || req.adminApprovedAt || req.branchApprovedAt || req.updatedAt || req.createdAt || '2000-01-01',
      source: 'requests'
    };

    const score = getCandidateScore(reqItem);
    candidates.push({
      ...reqItem,
      score
    });
  });

  // 2.5. Direct Secondment Schedule Integration (state.secondments)
  const secondmentsSourceForRoster = partition
    ? ((partition.secondmentsByEmp.get(empIdStr) || []).concat(empCodeStr && empCodeStr !== empIdStr ? (partition.secondmentsByEmp.get(empCodeStr) || []) : []))
    : (state?.secondments || []);
  if (Array.isArray(secondmentsSourceForRoster) && secondmentsSourceForRoster.length > 0) {
    const activeSecs = secondmentsSourceForRoster.filter(sec => {
      if (!sec || sec.status !== 'ACTIVE') return false;
      const matchEmp =
        (empIdStr && String(sec.employeeId).trim() === empIdStr) ||
        (empCodeStr && String(sec.employeeCode).trim() === empCodeStr) ||
        (empCodeStr && String(sec.employeeId).trim() === empCodeStr) ||
        (empIdStr && String(sec.employeeCode).trim() === empIdStr);
      if (!matchEmp) return false;
      return isDateOrPeriodCovered(sec, targetDateStr || selectedMonth);
    });

    activeSecs.forEach(sec => {
      const isTargetBranchMatch = targetBIdStr && (
        String(sec.targetBranchId).trim().toLowerCase() === targetBIdStr.toLowerCase() ||
        (targetBObj && String(sec.targetBranchId).trim() === String(targetBObj.id)) ||
        (sec.targetBranchName && targetBObj && String(sec.targetBranchName).trim().toLowerCase() === String(targetBObj.name).trim().toLowerCase())
      );

      // If querying specifically for the seconded branch, or if no branch was specified
      if (isTargetBranchMatch || !targetBIdStr) {
        if (sec.scheduleType === 'fixed' && sec.schedule && typeof sec.schedule === 'object' && Object.keys(sec.schedule).length > 0) {
          candidates.push({
            id: `roster_sec_${sec.id}`,
            employeeId: employee.id,
            employeeCode: employee.code,
            employeeName: employee.name,
            branchId: sec.targetBranchId,
            branchName: sec.targetBranchName,
            month: normSelectedMonth || (sec.startDate ? String(sec.startDate).slice(0, 7) : null),
            fromDate: sec.startDate,
            toDate: sec.endDate,
            schedule: sec.schedule,
            status: 'approved',
            adminApproved: true,
            isApproved: true,
            isSecondment: true,
            isSecondmentRoster: true,
            secondmentId: sec.id,
            hourlyRate: sec.hourlyRate,
            secondmentAllowance: sec.secondmentAllowance,
            score: isTargetBranchMatch ? 1200 : 950,
            approvedAt: sec.updatedAt || sec.createdAt || '2000-01-01',
            source: 'employee_secondments'
          });
        } else if (sec.scheduleType === 'variable' && isTargetBranchMatch) {
          candidates.push({
            id: `roster_sec_var_${sec.id}`,
            employeeId: employee.id,
            employeeCode: employee.code,
            employeeName: employee.name,
            branchId: sec.targetBranchId,
            branchName: sec.targetBranchName,
            month: normSelectedMonth || (sec.startDate ? String(sec.startDate).slice(0, 7) : null),
            fromDate: sec.startDate,
            toDate: sec.endDate,
            schedule: {},
            isVariable: true,
            variable: true,
            status: 'approved',
            adminApproved: true,
            isApproved: true,
            isSecondment: true,
            isSecondmentRoster: true,
            secondmentId: sec.id,
            hourlyRate: sec.hourlyRate,
            secondmentAllowance: sec.secondmentAllowance,
            score: 1100,
            approvedAt: sec.updatedAt || sec.createdAt || '2000-01-01',
            source: 'employee_secondments_variable'
          });
        }
      }
    });
  }

  // 3. Fallback: Employee profile branch assignment schedule (employee.branchesDetails)
  if (Array.isArray(employee.branchesDetails)) {
    const bd = employee.branchesDetails.find(b =>
      String(b.branchId) === targetBIdStr ||
      (targetBObj && String(b.branchId) === String(targetBObj.id))
    );
    if (bd && bd.schedule && typeof bd.schedule === 'object' && Object.keys(bd.schedule).length > 0) {
      candidates.push({
        id: `emp_bd_${employee.id}_${bd.branchId}`,
        employeeId: employee.id,
        branchId: bd.branchId,
        schedule: bd.schedule,
        status: 'approved',
        score: 45,
        approvedAt: employee.updatedAt || employee.createdAt || '2000-01-01',
        source: 'employee_branchesDetails'
      });
    }
  }

  // 4. Fallback: Employee profile direct roster (employee.roster or employee.workSchedule or employee.schedule)
  const profileSchedule = employee.roster?.schedule || employee.workSchedule || employee.schedule;
  if (profileSchedule && typeof profileSchedule === 'object' && Object.keys(profileSchedule).length > 0) {
    const isBranchApplicable = !targetBIdStr || !isMultiBranch || branchMatches(employee.branchId);
    if (isBranchApplicable) {
      candidates.push({
        id: `emp_profile_${employee.id}`,
        employeeId: employee.id,
        branchId: employee.branchId || targetBranchId,
        schedule: profileSchedule,
        status: 'approved',
        score: 40,
        approvedAt: employee.roster?.approvedAt || employee.updatedAt || employee.createdAt || '2000-01-01',
        source: 'employee_profile'
      });
    }
  }

  if (candidates.length === 0) {
    // إزالة الجدول الافتراضي الوهمي ومنع تسرب جدول فرع آخر:
    // عندما لا يمتلك الموظف جدولاً شهرياً معتمداً لهذا الفرع، تُرجع الدالة null
    // بحيث تُعامل جميع أيامه كـ "ليس له وردية" حتى يتم إعداد واعتماد جدوله الشهري.
    return cacheRosterRes(null);
  }

  // Sort candidates by score descending, then by approval timestamp descending
  candidates.sort((a, b) => {
    if (b.score !== a.score) {
      return b.score - a.score;
    }
    const timeA = new Date(a.approvedAt || a.updatedAt || a.createdAt || 0).getTime() || 0;
    const timeB = new Date(b.approvedAt || b.updatedAt || b.createdAt || 0).getTime() || 0;
    return timeB - timeA;
  });

  const winner = candidates[0];
  let resolvedSchedule = normalizeSchedule(winner.schedule, normSelectedMonth);

  // 🌟 دمج آمن لجداول الفروع المتعددة عند طلب الجدول الشامل (targetBIdStr === null)
  // في حال كانت بيانات الموظف مخزنة كجداول فرعية منفصلة لكل فرع بدون سجل isUnifiedMaster موحد
  const isWinnerUnified = Boolean(
    winner.isUnifiedMaster ||
    String(winner.id || '').includes('unified') ||
    winner.isSecondmentRoster
  );
  if (!targetBIdStr && isMultiBranch && !isWinnerUnified) {
    const sameTierCandidates = candidates.filter((c) => {
      if (!c || !c.schedule || c.isSecondmentRoster) return false;
      if (winner.source === 'rosters' || winner.source === 'requests') {
        return (c.source === 'rosters' || c.source === 'requests') && Math.abs(c.score - winner.score) <= 260;
      }
      return c.source === winner.source;
    });

    const mergeSources = sameTierCandidates.length > 1 ? sameTierCandidates : [winner];
    const hasSplitArtifacts = mergeSources.length > 1 || Object.values(resolvedSchedule || {}).some(
      (item) => item && typeof item === 'object' && item.isOtherBranchShift && Array.isArray(item.otherBranchShifts) && item.otherBranchShifts.length > 0
    );

    if (hasSplitArtifacts) {
      const normalizedSources = mergeSources.map((c) => ({
        branchId: c.branchId || null,
        schedule: c === winner ? resolvedSchedule : (normalizeSchedule(c.schedule, normSelectedMonth) || c.schedule)
      }));

      const allKeys = new Set();
      normalizedSources.forEach((src) => {
        if (src.schedule && typeof src.schedule === 'object') {
          Object.keys(src.schedule).forEach((k) => allKeys.add(k));
        }
      });

      const mergedSchedule = {};
      allKeys.forEach((key) => {
        const collectedShifts = [];
        const seenShiftSig = new Set();
        let preHireEntry = null;
        let sampleShiftMeta = null;

        normalizedSources.forEach((src) => {
          const item = src.schedule?.[key];
          if (!item || typeof item !== 'object') return;
          if (item.isPreHire && !preHireEntry) {
            preHireEntry = item;
          }
          const dayShifts = getDayShiftsList(item, src.branchId);
          dayShifts.forEach((sh) => {
            if (!sh) return;
            const sBId = String(sh.branchId || src.branchId || '').trim();
            const sig = `${sBId}|${sh.start || ''}|${sh.end || ''}`;
            if (!seenShiftSig.has(sig)) {
              seenShiftSig.add(sig);
              collectedShifts.push({
                ...sh,
                branchId: sBId || sh.branchId || null
              });
              if (!sampleShiftMeta) sampleShiftMeta = item;
            }
          });
        });

        if (collectedShifts.length > 0) {
          const prim = collectedShifts[0];
          const sec = collectedShifts[1] || null;
          const totalHrs = Math.round(collectedShifts.reduce((acc, s) => acc + (parseFloat(s.hours) || 0), 0) * 10) / 10;
          mergedSchedule[key] = {
            ...(sampleShiftMeta || {}),
            type: 'shift',
            isOff: false,
            isOtherBranchShift: false,
            start: prim.start || '08:00',
            end: prim.end || '16:00',
            hours: totalHrs || prim.hours || 8,
            branchId: prim.branchId || null,
            branchName: prim.branchName || sampleShiftMeta?.branchName || null,
            shifts: collectedShifts,
            hasSecondShift: Boolean(sec),
            secondShift: sec ? { ...sec } : null,
            otherBranchShifts: collectedShifts.slice(1)
          };
        } else if (preHireEntry) {
          mergedSchedule[key] = preHireEntry;
        } else {
          const dayItems = normalizedSources.map((src) => src.schedule?.[key]).filter((it) => it && typeof it === 'object');
          const noShiftItem = dayItems.find((it) => isNoShiftDayItem(it));
          const hasExplicitOff = dayItems.some((it) => !it.isPreHire && !it.isOtherBranchShift && isOffDayItem(it));
          const firstItem = dayItems[0];
          if (noShiftItem && !hasExplicitOff) {
            mergedSchedule[key] = buildNonWorkingDayItem(ROSTER_DAY_TYPES.NO_SHIFT, {
              ...noShiftItem,
              isOtherBranchShift: false
            });
          } else {
            mergedSchedule[key] = {
              ...(firstItem || {}),
              type: 'off',
              isOff: true,
              isNoShift: false,
              isOtherBranchShift: false,
              start: '',
              end: '',
              hours: 0,
              shifts: []
            };
          }
        }
      });

      if (Object.keys(mergedSchedule).length > 0) {
        resolvedSchedule = mergedSchedule;
      }
    }
  }

  // 🌟 حماية وتخصيص الموظف متعدد الفروع:
  // إذا تم طلب جدول لفرع محدد وكان الجدول يحتوي على ورديات مخصصة لفرع آخر،
  // يتم استخراج الوردية الخاصة بهذا الفرع فقط، مع تمييز الفترات الأخرى لمنع أي تضارب
  if (isMultiBranch && targetBIdStr && resolvedSchedule && typeof resolvedSchedule === 'object') {
    const customizedSchedule = {};
    Object.entries(resolvedSchedule).forEach(([key, dayItem]) => {
      if (!dayItem || typeof dayItem !== 'object') {
        customizedSchedule[key] = dayItem;
        return;
      }
      if (dayItem.isPreHire) {
        customizedSchedule[key] = dayItem;
        return;
      }

      const allShifts = getDayShiftsList(dayItem);
      if (allShifts.length === 0) {
        customizedSchedule[key] = dayItem;
        return;
      }

      // هل يوجد أي وردية لهذا الفرع المستهدف في هذا اليوم؟
      const primaryBId = String(effectiveEmp?.branchesDetails?.[0]?.branchId || effectiveEmp?.branchId || '').trim();
      const branchShifts = allShifts.filter(s => {
        const sBId = String(s.branchId || '').trim();
        if (!sBId) {
          return targetBIdStr === primaryBId;
        }
        return sBId === targetBIdStr || (targetBObj && (sBId === String(targetBObj.id) || sBId === String(targetBObj.branchCode)));
      });
      const otherShifts = allShifts.filter(s => !branchShifts.includes(s));

      if (branchShifts.length > 0) {
        const prim = branchShifts[0];
        const sec = branchShifts[1] || null;
        customizedSchedule[key] = {
          ...dayItem,
          branchId: targetBIdStr,
          branchName: targetBObj ? targetBObj.name : (prim.branchName || dayItem.branchName || ''),
          type: 'shift',
          isOff: false,
          start: prim.start,
          end: prim.end,
          hours: prim.hours,
          shifts: branchShifts,
          hasSecondShift: Boolean(sec),
          secondShift: sec ? { ...sec } : null,
          otherBranchShifts: otherShifts
        };
      } else {
        const otherNames = otherShifts.map(s => s.branchName || `فرع ${s.branchId}`).filter(Boolean).join(' و ');
        customizedSchedule[key] = {
          ...dayItem,
          branchId: targetBIdStr,
          branchName: targetBObj ? targetBObj.name : (dayItem.branchName || ''),
          isOtherBranchShift: true,
          otherBranchShifts: otherShifts,
          type: 'off',
          isOff: true,
          start: '',
          end: '',
          hours: 0,
          shifts: [],
          hasSecondShift: false,
          secondShift: null,
          label: `مجدول بـ ${otherNames || 'فرع آخر'} (${otherShifts.map(s => `${s.start || '—'} إلى ${s.end || '—'}`).join('، ')})`
        };
      }
    });
    resolvedSchedule = customizedSchedule;
  }

  return cacheRosterRes({
    ...winner,
    status: 'approved',
    schedule: resolvedSchedule
  });
}

/**
 * 🌟 محرك تقسيم الجدول الموحد متعدد الفروع إلى جداول فرعية متوافقة لكل فرع على حدة
 * يدعم أي عدد من الفروع (فرعين، 3 فروع، 4 فروع أو أكثر) وورديات متعددة في اليوم الواحد
 */
export function splitUnifiedRosterForBranches(unifiedSchedule, employee, allBranches = [], options = {}) {
  if (!unifiedSchedule || typeof unifiedSchedule !== 'object' || !employee) return [];
  const branchesDetails = Array.isArray(employee.branchesDetails) && employee.branchesDetails.length > 0
    ? employee.branchesDetails
    : (employee.branchId ? [{ branchId: employee.branchId }] : []);

  if (branchesDetails.length <= 1) {
    const bId = branchesDetails[0]?.branchId || employee.branchId || '';
    const bObj = allBranches.find(b => String(b.id) === String(bId));
    return [{
      branchId: bId,
      branchName: bObj ? bObj.name : (employee.branchName || 'الفرع الرئيسي'),
      schedule: unifiedSchedule
    }];
  }

  return branchesDetails.map((bd) => {
    const bId = String(bd.branchId).trim();
    const bObj = allBranches.find(b => String(b.id) === bId || (b.branchCode && String(b.branchCode) === bId));
    const bName = bObj ? bObj.name : (bd.branchName || `فرع ${bId}`);
    const branchSchedule = {};

    Object.entries(unifiedSchedule).forEach(([key, dayItem]) => {
      if (!dayItem || typeof dayItem !== 'object') {
        branchSchedule[key] = dayItem;
        return;
      }
      if (dayItem.isPreHire) {
        branchSchedule[key] = dayItem;
        return;
      }
      if (isNoShiftDayItem(dayItem)) {
        branchSchedule[key] = buildNonWorkingDayItem(ROSTER_DAY_TYPES.NO_SHIFT, {
          ...dayItem,
          branchId: bId,
          branchName: bName
        });
        return;
      }
      if (isOffDayItem(dayItem)) {
        branchSchedule[key] = {
          ...dayItem,
          branchId: bId,
          branchName: bName,
          type: 'off',
          isOff: true,
          isNoShift: false,
          hours: 0,
          shifts: []
        };
        return;
      }

      // استخراج كافة الورديات المجدولة في هذا اليوم عبر كافة الفروع
      const allShifts = getDayShiftsList(dayItem);
      if (allShifts.length === 0) {
        branchSchedule[key] = {
          ...dayItem,
          branchId: bId,
          branchName: bName,
          type: 'off',
          isOff: true,
          isNoShift: false,
          hours: 0,
          shifts: []
        };
        return;
      }

      // الورديات التابعة لهذا الفرع تحديداً
      const primaryBId = String(branchesDetails[0]?.branchId || '').trim();
      const branchShifts = allShifts.filter((s) => {
        const sBId = String(s.branchId || '').trim();
        if (!sBId) {
          // إذا لم يحدد فرع للوردية لموظف متعدد الفروع، تُنسب للفرع الرئيسي فقط وليس لكافة الفروع
          return bId === primaryBId;
        }
        return sBId === bId || (bObj && (sBId === String(bObj.id) || sBId === String(bObj.branchCode)));
      });

      // الورديات التابعة لفروع أخرى في نفس اليوم
      const otherShifts = allShifts.filter((s) => !branchShifts.includes(s));

      if (branchShifts.length > 0) {
        // الموظف لديه وردية أو أكثر في هذا الفرع اليوم
        const prim = branchShifts[0];
        const sec = branchShifts[1] || null;
        let branchHoursSum = 0;
        branchShifts.forEach((s) => {
          branchHoursSum += s.hours !== undefined ? Number(s.hours) : 8;
        });
        branchHoursSum = Math.round(branchHoursSum * 10) / 10;

        branchSchedule[key] = {
          ...dayItem,
          branchId: bId,
          branchName: bName,
          type: 'shift',
          isOff: false,
          start: prim.start,
          end: prim.end,
          hours: prim.hours,
          totalBranchHours: branchHoursSum,
          shifts: branchShifts,
          hasSecondShift: Boolean(sec),
          secondShift: sec ? { ...sec } : null,
          otherBranchShifts: otherShifts,
          isMultiShiftDay: allShifts.length > 1
        };
      } else {
        // الموظف مجدول في فرع آخر في هذا اليوم -> راحة في هذا الفرع مع إيضاح موقعه
        const otherNames = otherShifts.map((s) => s.branchName || `فرع ${s.branchId}`).filter(Boolean).join(' و ');
        branchSchedule[key] = {
          ...dayItem,
          branchId: bId,
          branchName: bName,
          isOtherBranchShift: true,
          otherBranchShifts: otherShifts,
          type: 'off',
          isOff: true,
          start: '',
          end: '',
          hours: 0,
          shifts: [],
          hasSecondShift: false,
          secondShift: null,
          label: `مجدول بـ ${otherNames || 'فرع آخر'} (${otherShifts.map((s) => `${s.start || '—'} إلى ${s.end || '—'}`).join('، ')})`
        };
      }
    });

    return {
      branchId: bId,
      branchName: bName,
      schedule: branchSchedule
    };
  });
}

/**
 * دالة ذكية لفحص التداخل الزمني بين أي ورديات متعددة في نفس اليوم
 */
export function checkAnyShiftsOverlap(shifts = []) {
  if (!Array.isArray(shifts) || shifts.length < 2) return false;
  for (let i = 0; i < shifts.length; i++) {
    for (let j = i + 1; j < shifts.length; j++) {
      if (checkShiftsOverlap(shifts[i]?.start, shifts[i]?.end, shifts[j]?.start, shifts[j]?.end)) {
        return true;
      }
    }
  }
  return false;
}

/**
 * دالة ذكية لفحص التداخل الزمني بين ورديتين
 */
export function checkShiftsOverlap(start1, end1, start2, end2) {
  if (!start1 || !end1 || !start2 || !end2) return false;
  try {
    const [s1H, s1M] = String(start1).split(':').map(Number);
    let [e1H, e1M] = String(end1).split(':').map(Number);
    let s1 = s1H * 60 + (s1M || 0);
    let e1 = e1H * 60 + (e1M || 0);
    if (e1 <= s1) e1 += 24 * 60;

    const [s2H, s2M] = String(start2).split(':').map(Number);
    let [e2H, e2M] = String(end2).split(':').map(Number);
    let s2 = s2H * 60 + (s2M || 0);
    let e2 = e2H * 60 + (e2M || 0);
    if (e2 <= s2) e2 += 24 * 60;

    return s1 < e2 && s2 < e1;
  } catch {
    return false;
  }
}

/**
 * فحص ما إذا كان ملف الموظف مسجلاً بنظام المواعيد المتغيرة / بدون جدول شهري ملزم.
 */
export function isVariableScheduleProfile(emp) {
  if (!emp || typeof emp !== 'object') return false;
  const rawFlag = emp.noMonthlySchedule;
  return (
    rawFlag === true ||
    rawFlag === 'true' ||
    rawFlag === 1 ||
    rawFlag === '1' ||
    rawFlag === 'yes' ||
    emp.isVariableHours === true ||
    emp.variableHours === true ||
    emp.hasNoRoster === true ||
    emp.scheduleType === 'flexible' ||
    emp.scheduleType === 'variable'
  );
}

const PENDING_ROSTER_REQUEST_TYPES = new Set([
  'roster_update',
  'roster_edit',
  'roster_edit_request',
  'schedule_edit'
]);

const PENDING_ROSTER_STATUSES = new Set([
  'pending',
  'pending_admin',
  'pending_branch'
]);

/**
 * تصنيف حالة الجدول الشهري لموظف واحد بدقة، مع فصل المواعيد المتغيرة والمنتدبين
 * تماماً عن فئة عدم وجود جدول معتمد.
 */
export function classifyEmployeeRosterStatus(emp, targetBranch = '', selectedMonth = '', state = {}) {
  if (!emp) {
    return {
      key: 'none',
      source: 'missing',
      empRoster: null,
      pendingReq: null,
      secondment: null,
      restDaysList: 'الجمعة'
    };
  }

  const sec = getActiveSecondment(emp.id, selectedMonth, state);
  if (sec) {
    if (targetBranch && String(sec.targetBranchId) !== String(targetBranch)) {
      return {
        key: 'seconded_away',
        source: 'secondment',
        empRoster: null,
        pendingReq: null,
        secondment: sec,
        restDaysList: 'الجمعة'
      };
    }
    if (sec.scheduleType === 'variable') {
      return {
        key: 'no_schedule_variable',
        source: 'secondment_variable',
        empRoster: null,
        pendingReq: null,
        secondment: sec,
        restDaysList: 'الجمعة'
      };
    }
    if (sec.scheduleType === 'fixed' && sec.schedule) {
      const empRoster = getResolvedEmployeeRoster(emp, sec.targetBranchId, state, selectedMonth);
      return {
        key: 'approved',
        source: 'secondment_fixed',
        empRoster,
        pendingReq: null,
        secondment: sec,
        restDaysList: 'الجمعة'
      };
    }
  }

  if (isVariableScheduleProfile(emp)) {
    const restDaysList = Array.isArray(emp.weeklyRestDays) && emp.weeklyRestDays.length > 0
      ? emp.weeklyRestDays.join('، ')
      : 'الجمعة';
    return {
      key: 'no_schedule_variable',
      source: 'profile_variable',
      empRoster: null,
      pendingReq: null,
      secondment: null,
      restDaysList
    };
  }

  const bId = targetBranch || emp.branchId || emp.branchesDetails?.[0]?.branchId;
  const empRoster = getResolvedEmployeeRoster(emp, bId, state, selectedMonth);
  const hasApproved = Boolean(
    empRoster &&
    !empRoster.isFallback &&
    empRoster.status === 'approved' &&
    empRoster.schedule &&
    Object.keys(empRoster.schedule).length > 0
  );

  if (hasApproved) {
    return {
      key: 'approved',
      source: 'roster',
      empRoster,
      pendingReq: null,
      secondment: null,
      restDaysList: 'الجمعة'
    };
  }

  if (empRoster && !empRoster.isFallback && empRoster.status === 'approved') {
    return {
      key: 'approved_empty',
      source: 'roster_empty',
      empRoster,
      pendingReq: null,
      secondment: null,
      restDaysList: 'الجمعة'
    };
  }

  const targetCycleRange = getCycleDateRange(selectedMonth, state?.orgSettings || {});
  const pendingReq = (state?.requests || []).find(
    (req) =>
      (String(req.employeeId) === String(emp.id) || (emp.code && String(req.employeeCode) === String(emp.code))) &&
      PENDING_ROSTER_REQUEST_TYPES.has(req.type) &&
      PENDING_ROSTER_STATUSES.has(req.status) &&
      (!targetBranch || String(req.branchId || '') === String(targetBranch)) &&
      (!req.month || req.month === selectedMonth || (req.fromDate && req.fromDate <= targetCycleRange.endDate && req.toDate >= targetCycleRange.startDate))
  ) || null;

  if (pendingReq) {
    return {
      key: 'pending',
      source: 'request',
      empRoster: null,
      pendingReq,
      secondment: null,
      restDaysList: 'الجمعة'
    };
  }

  return {
    key: 'none',
    source: 'missing',
    empRoster: null,
    pendingReq: null,
    secondment: null,
    restDaysList: 'الجمعة'
  };
}

/**
 * فحص انتماء الموظف النشط لنطاق الفرع المختار (فرع أساسي أو تفاصيل فروع أو انتداب نشط).
 */
export function doesEmployeeMatchRosterBranch(emp, selectedBranch, selectedMonth, state) {
  if (!selectedBranch) return true;
  const targetStr = String(selectedBranch);
  if (String(emp?.branchId || '') === targetStr) return true;
  if (Array.isArray(emp?.branchesDetails) && emp.branchesDetails.some((bd) => String(bd.branchId) === targetStr)) {
    return true;
  }
  return Boolean(isEmployeeInBranchWithSecondment(emp, selectedBranch, selectedMonth, state));
}

/**
 * احتساب إحصائيات حالات الجداول الشهرية للموظفين النشطين مع فصل ذوي المواعيد المتغيرة
 * عن فئة عدم وجود جدول معتمد.
 */
export function computeRosterStatusStats(employees = [], { selectedBranch = '', selectedMonth = '', state = {} } = {}) {
  let activeTotal = 0;
  let approved = 0;
  let pending = 0;
  let none = 0;
  let variableSchedule = 0;
  let secondedAway = 0;

  (employees || []).forEach((emp) => {
    if (!isEmployeeActive(emp)) return;
    if (selectedBranch && !doesEmployeeMatchRosterBranch(emp, selectedBranch, selectedMonth, state)) return;

    activeTotal++;
    const info = classifyEmployeeRosterStatus(emp, selectedBranch, selectedMonth, state);
    if (info.key === 'approved' || info.key === 'approved_empty') {
      approved++;
    } else if (info.key === 'pending') {
      pending++;
    } else if (info.key === 'no_schedule_variable') {
      variableSchedule++;
    } else if (info.key === 'seconded_away') {
      secondedAway++;
    } else {
      none++;
    }
  });

  const requiredRosterTotal = Math.max(0, activeTotal - variableSchedule - secondedAway);
  return {
    activeTotal,
    requiredRosterTotal,
    approved,
    pending,
    none,
    variableSchedule,
    secondedAway
  };
}




