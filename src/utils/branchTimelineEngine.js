/**
 * ⏱️ Branch Attendance Timeline & Overlap Engine
 *
 * المحرك الحسابي المتقدم للمخطط الزمني للبصمات وتداخل الورديات (Overlap)
 * وكشف الساعات الإضافية المتزامنة وفق الوظيفة الواحدة والجدول الشهري (Monthly Roster)،
 * مع استثناء مدير الفرع، ودعم امتداد الورديات الليلية من اليوم السابق (Carry-over)،
 * ومطابقة ساعات عمل الفروع (24h مقابل ساعات محددة).
 */

import { isBranchMatch } from './branchMatcher.js';
import { getEmployeeDaySchedule, isNoShiftDayItem, isOffDayItem } from './rosterEngine.js';

/**
 * تحويل نص وقت (HH:mm أو ISO) إلى دقائق منذ بداية اليوم (0 - 1440)
 */
export function timeToMinutes(timeStr) {
  if (!timeStr) return null;
  const str = String(timeStr).trim();
  if (!str || str === '—' || str === '-' || str === 'null' || str === 'undefined') return null;

  let cleanTime = str;
  if (str.includes('T')) {
    cleanTime = str.split('T')[1].slice(0, 5);
  } else if (str.includes(' ')) {
    cleanTime = str.split(' ')[1].slice(0, 5);
  } else {
    cleanTime = str.slice(0, 5);
  }

  const [hours, minutes] = cleanTime.split(':').map(Number);
  if (isNaN(hours) || isNaN(minutes)) return null;
  return hours * 60 + minutes;
}

/**
 * تحويل الدقائق (0 - 1440) إلى نص توقيت بصيغة HH:mm
 */
export function minutesToTime(totalMinutes) {
  if (totalMinutes === null || totalMinutes === undefined || isNaN(totalMinutes)) return '--:--';
  const normalized = Math.max(0, Math.floor(totalMinutes));
  const hours = Math.floor(normalized / 60) % 24;
  const minutes = normalized % 60;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}

/**
 * توحيد وتطبيع النصوص العربية للمسميات الوظيفية
 */
function normalizeArabicJobTitle(str) {
  if (!str) return '';
  return String(str)
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي');
}

/**
 * حساب تاريخ مجاور بصيغة YYYY-MM-DD (بالتوقيت UTC لتجنب انحرافات المناطق الزمنية)
 */
function getAdjacentDateStr(dateStr, offsetDays = -1) {
  const clean = String(dateStr || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) return '';
  const [y, m, d] = clean.split('-').map(Number);
  if (!y || !m || !d) return '';
  const dt = new Date(Date.UTC(y, m - 1, d + offsetDays));
  return dt.toISOString().slice(0, 10);
}

/**
 * فحص استثناء مدير الفرع من حسابات التداخل (لا يُسبب تداخلاً ولا يُحتسب عليه)
 */
export function isBranchManagerExempt(employee) {
  if (!employee || typeof employee !== 'object') return false;
  const fields = [employee.jobTitle, employee.role];

  for (const val of fields) {
    if (!val) continue;
    const norm = normalizeArabicJobTitle(val)
      .replace(/[_-]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!norm) continue;

    // حماية صريحة ضد التطابق الخاطئ مع صيدلي أول أو مساعد صيدلي
    if (norm.includes('صيدلي اول') || norm.includes('مساعد صيدلي')) {
      continue;
    }

    if (
      norm.includes('مدير فرع') ||
      norm.includes('مدير الفرع') ||
      norm.includes('branch manager') ||
      norm.includes('مدير صيدليه')
    ) {
      return true;
    }
  }

  return false;
}

/**
 * تصنيف الموظف في مجموعته الوظيفية الحاكمة لقياس التداخل ضمن نفس الوظيفة فقط
 */
export function resolveRoleOverlapGroup(employee, orgSettings = {}) {
  if (isBranchManagerExempt(employee)) {
    return {
      groupKey: 'branch_manager',
      groupLabel: 'مدير فرع (مستثنى)',
      isExempt: true
    };
  }

  const rawTitle = String(employee?.jobTitle || employee?.role || '').trim();
  const norm = normalizeArabicJobTitle(rawTitle);

  if (orgSettings && Array.isArray(orgSettings.exemptRoleGroups) && orgSettings.exemptRoleGroups.includes(norm)) {
    return {
      groupKey: norm || 'exempt_role',
      groupLabel: rawTitle || 'مستثنى',
      isExempt: true
    };
  }

  if (norm.includes('مساعد صيدلي') || norm.includes('assistant pharmacist')) {
    return { groupKey: 'assistant_pharmacist', groupLabel: 'مساعد صيدلي', isExempt: false };
  }

  if (norm.includes('صيدلي') || norm.includes('pharmacist')) {
    return { groupKey: 'pharmacist', groupLabel: 'صيدلي', isExempt: false };
  }

  if (norm.includes('دليفري') || norm.includes('توصيل') || norm.includes('delivery')) {
    return { groupKey: 'delivery', groupLabel: 'خدمة توصيل (دليفري)', isExempt: false };
  }

  if (norm.includes('كاشير') || norm.includes('cashier')) {
    return { groupKey: 'cashier', groupLabel: 'كاشير', isExempt: false };
  }

  if (norm.includes('مدخل بيانات') || norm.includes('data entry')) {
    return { groupKey: 'data_entry', groupLabel: 'مدخل بيانات', isExempt: false };
  }

  if (
    norm.includes('مسؤول مخزن') ||
    norm.includes('مسئول مخزن') ||
    norm.includes('امين مخزن') ||
    norm.includes('warehouse')
  ) {
    return { groupKey: 'warehouse', groupLabel: 'مسؤول مخزن', isExempt: false };
  }

  return {
    groupKey: norm || 'staff',
    groupLabel: rawTitle || 'موظف',
    isExempt: false
  };
}

/**
 * دوال مساعدة لرياضيات الفترات الزمنية (دقائق ضمن اليوم [0, 1440])
 */
function mergeIntervals(intervals = []) {
  if (!Array.isArray(intervals) || intervals.length === 0) return [];
  const sorted = intervals
    .filter((inv) => Array.isArray(inv) && inv.length >= 2 && inv[1] > inv[0])
    .map(([s, e]) => [s, e])
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);

  if (sorted.length === 0) return [];
  const merged = [[sorted[0][0], sorted[0][1]]];
  for (let i = 1; i < sorted.length; i++) {
    const last = merged[merged.length - 1];
    const [s, e] = sorted[i];
    if (s <= last[1]) {
      last[1] = Math.max(last[1], e);
    } else {
      merged.push([s, e]);
    }
  }
  return merged;
}

function subtractIntervals(sources = [], subtracts = []) {
  const cleanSrc = mergeIntervals(sources);
  const cleanSub = mergeIntervals(subtracts);
  if (cleanSrc.length === 0) return [];
  if (cleanSub.length === 0) return cleanSrc;

  let current = cleanSrc;
  for (const [subS, subE] of cleanSub) {
    const next = [];
    for (const [s, e] of current) {
      if (subE <= s || subS >= e) {
        next.push([s, e]);
      } else {
        if (subS > s) next.push([s, subS]);
        if (subE < e) next.push([subE, e]);
      }
    }
    current = next;
    if (current.length === 0) break;
  }
  return current;
}

function intersectIntervalSets(setA = [], setB = []) {
  const a = mergeIntervals(setA);
  const b = mergeIntervals(setB);
  const out = [];
  for (const [as, ae] of a) {
    for (const [bs, be] of b) {
      const s = Math.max(as, bs);
      const e = Math.min(ae, be);
      if (e > s) out.push([s, e]);
    }
  }
  return mergeIntervals(out);
}

/**
 * تطبيع قيمة يوم واحد من تنسيق r.shifts[dayNum]
 */
function normalizeRosterDayEntry(dayVal) {
  if (!dayVal) return null;
  if (typeof dayVal === 'string') {
    const clean = dayVal.trim().toLowerCase();
    if (clean === 'off' || clean === 'راحة') {
      return { type: 'off', isOff: true };
    }
    if (clean === 'no_shift' || clean === 'ليس له وردية') {
      return { type: 'no_shift', isNoShift: true };
    }
    if (clean.includes('-')) {
      const parts = clean.split('-').map((p) => p.trim());
      if (parts.length >= 2 && parts[0] && parts[1]) {
        return { type: 'shift', start: parts[0], end: parts[1] };
      }
    }
    return null;
  }
  if (typeof dayVal === 'object') {
    return dayVal;
  }
  return null;
}

/**
 * تحويل كائن يوم الجدول (من rosterEngine أو r.shifts) إلى فترات دقائق معيارية
 */
function buildRosterResultFromDaySched(daySched, branch = null) {
  if (!daySched) {
    return { status: 'unscheduled', intervals: [] };
  }
  if (isNoShiftDayItem(daySched)) {
    return { status: 'no_shift', intervals: [] };
  }
  if (isOffDayItem(daySched)) {
    return { status: 'off', intervals: [] };
  }

  const rawPairs = [];
  if (Array.isArray(daySched.shifts) && daySched.shifts.length > 0) {
    for (const sh of daySched.shifts) {
      if (!sh || isOffDayItem(sh) || isNoShiftDayItem(sh)) continue;
      if (branch && sh.branchId && !isBranchMatch(sh.branchId, branch)) continue;
      if (sh.start && sh.end) {
        rawPairs.push({ start: sh.start, end: sh.end });
      }
    }
  } else {
    if (daySched.start && daySched.end) {
      rawPairs.push({ start: daySched.start, end: daySched.end });
    }
    if (
      daySched.hasSecondShift &&
      daySched.secondShift &&
      !isOffDayItem(daySched.secondShift) &&
      !isNoShiftDayItem(daySched.secondShift) &&
      daySched.secondShift.start &&
      daySched.secondShift.end
    ) {
      if (!branch || !daySched.secondShift.branchId || isBranchMatch(daySched.secondShift.branchId, branch)) {
        rawPairs.push({ start: daySched.secondShift.start, end: daySched.secondShift.end });
      }
    }
  }

  const intervals = [];
  for (const pair of rawPairs) {
    const startMin = timeToMinutes(pair.start);
    const rawEndMin = timeToMinutes(pair.end);
    if (startMin === null || rawEndMin === null) continue;
    const isOvernight = rawEndMin < startMin;
    intervals.push({
      startMin,
      endMin: rawEndMin,
      isOvernight,
      spansNextDay: isOvernight
    });
  }

  return {
    status: 'shift',
    intervals,
    isVariable: Boolean(daySched.variable || daySched.isVariable)
  };
}

/**
 * استخراج فترات الجدول الشهري المعتمدة للموظف في تاريخ محدد
 * يعتمد على getEmployeeDaySchedule (Single Source of Truth) ويدعم أيضاً تنسيق r.shifts[dayNum]
 */
export function resolveEmployeeDayRosterIntervals(employee, rosters = [], targetDate, branch = null, state = null) {
  const dateStr = String(targetDate || '').slice(0, 10);
  if (!employee || (!employee.id && !employee.code) || !dateStr) {
    return { status: 'unscheduled', intervals: [] };
  }

  const empIdStr = employee.id !== undefined && employee.id !== null ? String(employee.id).trim() : '';
  const empCodeStr = employee.code !== undefined && employee.code !== null ? String(employee.code).trim() : '';
  const dayNum = parseInt(dateStr.slice(8, 10), 10);
  const monthStr = dateStr.slice(0, 7);

  const rawRosters = Array.isArray(rosters) && rosters.length > 0 ? rosters : (state?.rosters || []);
  const effEmployees = Array.isArray(state?.employees) && state.employees.length > 0 ? state.employees : [employee];
  const effBranches = Array.isArray(state?.branches) && state.branches.length > 0 ? state.branches : (branch ? [branch] : []);

  // تحويل مؤقت لسجلات r.shifts (المفهرسة برقم اليوم 1..31) حتى لا تتداخل مع فهرسة أيام الأسبوع (0..6) داخل rosterEngine
  const sanitizedRosters = rawRosters.map((r) => {
    if (!r || typeof r !== 'object') return r;
    if (r.schedule || !r.shifts || typeof r.shifts !== 'object') return r;
    if (r.month && String(r.month).slice(0, 7) !== monthStr) {
      const copy = { ...r, schedule: {} };
      delete copy.shifts;
      return copy;
    }
    const rawDay = r.shifts[dateStr] ?? r.shifts[dayNum] ?? r.shifts[String(dayNum)];
    const normDay = normalizeRosterDayEntry(rawDay);
    const copy = { ...r, schedule: normDay ? { [dateStr]: normDay } : {} };
    delete copy.shifts;
    return copy;
  });

  const effState = {
    ...(state || {}),
    rosters: sanitizedRosters,
    employees: effEmployees,
    branches: effBranches
  };

  const daySched = getEmployeeDaySchedule(employee.id || employee.code, dateStr, effState, branch?.id || null);
  if (daySched) {
    return buildRosterResultFromDaySched(daySched, branch);
  }

  // Fallback مباشر لقراءة r.shifts[dayNum] أو r.schedule[dateStr] في حال تباين شهر دورة الرواتب أو صيغة معرف الفرع
  for (const r of rawRosters) {
    if (!r || r.isDeleted || r.status === 'rejected' || r.status === 'draft' || r.isFallback) continue;

    const rEmpId = String(r.employeeId || r.empId || '').trim();
    const rEmpCode = String(r.employeeCode || r.empCode || '').trim();
    const isEmpMatch =
      (empIdStr && rEmpId === empIdStr) ||
      (empCodeStr && rEmpCode === empCodeStr) ||
      (empIdStr && rEmpCode === empIdStr) ||
      (empCodeStr && rEmpId === empCodeStr);
    if (!isEmpMatch) continue;

    if (branch && (r.branchId || r.branchCode || r.branchName)) {
      if (!isBranchMatch(r.branchId || r.branchCode || r.branchName, branch)) continue;
    }

    if (r.month && String(r.month).slice(0, 7) !== monthStr) continue;

    if (r.schedule && typeof r.schedule === 'object' && r.schedule[dateStr]) {
      const norm = normalizeRosterDayEntry(r.schedule[dateStr]);
      if (norm) return buildRosterResultFromDaySched(norm, branch);
    }

    if (r.shifts && typeof r.shifts === 'object') {
      const rawDay = r.shifts[dateStr] ?? r.shifts[dayNum] ?? r.shifts[String(dayNum)];
      const norm = normalizeRosterDayEntry(rawDay);
      if (norm) return buildRosterResultFromDaySched(norm, branch);
    }
  }

  return { status: 'unscheduled', intervals: [] };
}

/**
 * استخراج وتحليل ساعات عمل الفرع من ملف الفرع بدقة
 */
export function getBranchOperatingHours(branch) {
  if (!branch) {
    return {
      is24h: true,
      label: '24 ساعة متواصلة',
      openingTime: '00:00',
      closingTime: '23:59',
      openMinutes: 0,
      closeMinutes: 1440,
      expectedOperatingHours: 24,
      isHourInOperatingWindow: () => true
    };
  }

  const openingTime = (branch.openingTime || branch.openTime || '').trim();
  const closingTime = (branch.closingTime || branch.closeTime || '').trim();
  const isExplicit24h = Boolean(
    branch.is24Hours === true ||
    branch.is24h === true ||
    branch.is_24h === true ||
    branch.operatingType === '24h' ||
    branch.operatingType === '24_hours'
  );

  if (isExplicit24h || (!openingTime && !closingTime) || (openingTime === '00:00' && (closingTime === '23:59' || closingTime === '00:00'))) {
    return {
      is24h: true,
      label: '24 ساعة متواصلة',
      openingTime: openingTime || '00:00',
      closingTime: closingTime || '23:59',
      openMinutes: 0,
      closeMinutes: 1440,
      expectedOperatingHours: 24,
      isHourInOperatingWindow: () => true
    };
  }

  const openMinutes = timeToMinutes(openingTime) ?? 480;
  const closeMinutes = timeToMinutes(closingTime) ?? 120;

  let totalOperatingMinutes = 0;
  const crossesMidnight = closeMinutes <= openMinutes;

  if (crossesMidnight) {
    totalOperatingMinutes = (1440 - openMinutes) + closeMinutes;
  } else {
    totalOperatingMinutes = closeMinutes - openMinutes;
  }

  const expectedHours = Math.round((totalOperatingMinutes / 60) * 10) / 10;

  return {
    is24h: false,
    label: `${openingTime} - ${closingTime} (${expectedHours} ساعة)`,
    openingTime,
    closingTime,
    openMinutes,
    closeMinutes,
    crossesMidnight,
    expectedOperatingHours: expectedHours,
    isHourInOperatingWindow: (hour) => {
      const hMin = hour * 60;
      if (crossesMidnight) {
        return hMin >= openMinutes || hMin < closeMinutes;
      }
      return hMin >= openMinutes && hMin < closeMinutes;
    }
  };
}

/**
 * استخراج أوقات بداية ونهاية الشفت بالدقائق مع كشف الورديات الحية والممتدة لليوم التالي
 * يدعم timeIn / timeOut / checkIn / checkOut / inTime / outTime / startTime / endTime
 */
export function extractShiftInterval(shift, liveMinute = null) {
  if (!shift) return null;

  // فحص وقت الحضور
  const inStr = shift.timeIn || shift.checkIn || shift.inTime || shift.startTime || (shift.punches && shift.punches[0]?.time);
  if (!inStr) return null;

  const startMin = timeToMinutes(inStr);
  if (startMin === null) return null;

  // فحص وقت الانصراف
  const outStr = shift.timeOut || shift.checkOut || shift.outTime || shift.endTime || (shift.punches && shift.punches.length > 1 ? shift.punches[shift.punches.length - 1]?.time : null);
  const hasTimeOut = Boolean(outStr && outStr !== '—' && outStr !== '-' && outStr !== '' && outStr !== 'قيد العمل الآن' && outStr !== 'جاري الآن');

  let endMin = null;
  let isOvernight = false;
  let nextDayExitTime = '';
  let isActive = false;

  if (hasTimeOut) {
    endMin = timeToMinutes(outStr);
    if (endMin !== null) {
      if (endMin < startMin) {
        isOvernight = true;
        nextDayExitTime = minutesToTime(endMin);
      }
    }
  }

  // إذا لم يتم تسجيل انصراف بعد (شفت جاري أو حي)
  if (endMin === null) {
    isActive = true;
    if (liveMinute !== null && liveMinute > startMin) {
      endMin = Math.min(1440, liveMinute);
    } else if (shift.scheduledHours) {
      endMin = Math.min(1440, startMin + Math.round(Number(shift.scheduledHours) * 60));
    } else {
      endMin = Math.min(1440, startMin + 480); // افتراضي 8 ساعات
    }
  }

  // حساب إجمالي الدقائق الفعلية
  let totalWorkedMinutes = 0;
  if (isOvernight) {
    totalWorkedMinutes = (1440 - startMin) + endMin;
  } else {
    totalWorkedMinutes = Math.max(1, endMin - startMin);
  }

  const hours = Math.floor(totalWorkedMinutes / 60);
  const mins = totalWorkedMinutes % 60;
  const durationFormatted = `${hours}:${String(mins).padStart(2, '0')}`;

  // 🌟 تجهيز المقاطع الزمنية للتمثيل البصري الكامل لنظام الالتفاف (Cyclic Wrap-Around)
  const segments = [];
  if (isOvernight) {
    // 1. مقطع المساء: من وقت الحضور حتى نهاية اليوم (23:59 / 1440 دقيقة)
    segments.push({
      segmentId: `${shift.id || 's'}_evening`,
      type: 'overnight_evening',
      startMin: startMin,
      endMin: 1440,
      firstPunch: minutesToTime(startMin),
      lastPunch: '23:59',
      displayLastPunch: `${minutesToTime(endMin)} ▶`,
      label: `${minutesToTime(startMin)} ➔ 23:59 (غداً ${minutesToTime(endMin)})`,
      isOvernight: true,
      nextDayExitTime: minutesToTime(endMin),
      totalShiftWorkedMinutes: totalWorkedMinutes
    });

    // 2. مقطع الصباح من الناحية الأخرى: من بداية اليوم (00:00) حتى وقت الانصراف الفعلي
    if (endMin > 0) {
      segments.push({
        segmentId: `${shift.id || 's'}_morning`,
        type: 'overnight_morning',
        startMin: 0,
        endMin: endMin,
        firstPunch: '00:00',
        lastPunch: minutesToTime(endMin),
        displayFirstPunch: `◀ الأمس (${minutesToTime(startMin)})`,
        label: `◀ استمرار الوردية حتى ${minutesToTime(endMin)}`,
        isOvernight: true,
        isCarryOverFromPrevDay: true,
        prevDayStartTime: minutesToTime(startMin),
        totalShiftWorkedMinutes: totalWorkedMinutes
      });
    }
  } else {
    segments.push({
      segmentId: `${shift.id || 's'}_normal`,
      type: 'normal',
      startMin: startMin,
      endMin: endMin,
      firstPunch: minutesToTime(startMin),
      lastPunch: isActive ? 'جاري الآن 🟢' : minutesToTime(endMin),
      displayFirstPunch: minutesToTime(startMin),
      displayLastPunch: isActive ? 'جاري الآن 🟢' : minutesToTime(endMin),
      label: `${minutesToTime(startMin)} - ${isActive ? 'جاري الآن' : minutesToTime(endMin)}`,
      isOvernight: false,
      isActive,
      totalShiftWorkedMinutes: totalWorkedMinutes
    });
  }

  return {
    shiftId: shift.id,
    startMin,
    endMin,
    isOvernight,
    isActive,
    nextDayExitTime,
    firstPunch: minutesToTime(startMin),
    lastPunch: isActive ? 'جاري الآن 🟢' : (isOvernight ? `${minutesToTime(endMin)} ▶` : minutesToTime(endMin)),
    totalWorkedMinutes,
    durationFormatted,
    segments,
    rawIn: inStr,
    rawOut: hasTimeOut ? outStr : '',
    source: shift.source || shift.punchSource || 'جهاز بصمة / تطبيق',
    device: shift.biometricDeviceName || shift.punchDeviceName || ''
  };
}

/**
 * استخراج المقاطع الزمنية النشطة على targetDate بما فيها امتداد الورديات الليلية من targetDate - 1
 */
export function extractTargetDateSegments(shifts = [], targetDate, branch = null, liveMinute = null) {
  const dateStr = String(targetDate || '').slice(0, 10);
  if (!dateStr) return [];
  const prevDateStr = getAdjacentDateStr(dateStr, -1);
  const segments = [];

  for (const s of shifts) {
    if (!s || s.status === 'cancelled' || s.isCancelled) continue;
    if (branch && !isBranchMatch(s.branchId || s.actualBranchId || s.branchCode || s.branchName, branch)) continue;

    const sDate = String(s.date || '').slice(0, 10);
    if (sDate === dateStr) {
      const interval = extractShiftInterval(s, liveMinute);
      if (!interval) continue;
      const segEndMin = interval.isOvernight ? 1440 : interval.endMin;
      const fullEndMin = interval.isOvernight ? (1440 + interval.endMin) : interval.endMin;
      segments.push({
        shift: s,
        interval,
        shiftDate: sDate,
        startMin: interval.startMin,
        endMin: segEndMin,
        fullEndMin,
        isOvernight: interval.isOvernight,
        isActive: interval.isActive,
        isCarryOverFromPrevDay: false
      });
    } else if (prevDateStr && sDate === prevDateStr) {
      const interval = extractShiftInterval(s, null);
      if (!interval || interval.isOvernight !== true || !(interval.endMin > 0)) continue;
      segments.push({
        shift: s,
        interval,
        shiftDate: sDate,
        startMin: 0,
        endMin: interval.endMin,
        fullEndMin: interval.endMin,
        isOvernight: true,
        isActive: false,
        isCarryOverFromPrevDay: true
      });
    }
  }

  return segments;
}

/**
 * فحص ما إذا كان الموظف متواجداً في الفرع في دقيقة محددة
 */
export function isEmployeePresentAtMinute(shiftInterval, minute) {
  if (!shiftInterval) return false;
  const { startMin, endMin, isOvernight } = shiftInterval;

  if (isOvernight) {
    return minute >= startMin || minute <= endMin;
  }

  return minute >= startMin && minute <= endMin;
}

/**
 * فحص تواجد مقطع زمني ضمن ساعة محددة [h*60, (h+1)*60)
 */
function isSegmentActiveInHour(seg, h) {
  const hourStart = h * 60;
  const hourEnd = (h + 1) * 60;
  const sampleMinute = hourStart + 30;
  if (sampleMinute >= seg.startMin && sampleMinute <= seg.endMin) {
    return true;
  }
  const overlapMin = Math.min(seg.endMin, hourEnd) - Math.max(seg.startMin, hourStart);
  return overlapMin >= 15;
}

/**
 * حل بيانات الموظف ومجموعته الوظيفية انطلاقاً من الخريطة أو بيانات الشفت
 */
function resolveShiftEmployeeEntry(shift, empMap) {
  const empId = shift.employeeId ? String(shift.employeeId) : (shift.empId ? String(shift.empId) : null);
  const empCode = shift.employeeCode ? String(shift.employeeCode) : null;
  const matched = (empId && empMap.get(empId)) || (empCode && empMap.get(empCode)) || null;
  const employee = matched || {
    id: empId || empCode,
    code: empCode,
    name: shift.employeeName || 'موظف',
    jobTitle: shift.employeeJobTitle || shift.jobTitle || '',
    role: shift.employeeRole || shift.role || 'موظف'
  };
  const canonicalId = String(employee.id || employee.code || empId || empCode || '');
  return {
    empId: canonicalId,
    employee,
    roleGroup: resolveRoleOverlapGroup(employee)
  };
}

function buildEmployeesLookupMap(employees = [], stateEmployees = []) {
  const empMap = new Map();
  for (const emp of [...(stateEmployees || []), ...(employees || [])]) {
    if (emp && emp.id) empMap.set(String(emp.id), emp);
    if (emp && emp.code) empMap.set(String(emp.code), emp);
  }
  return empMap;
}

/**
 * حساب كثافة وتداخل الموظفين لكل ساعة من ساعات اليوم الـ 24 (Staff Overlap)
 * يدعم التصفية الوظيفية (roleFilter)، استثناء مدير الفرع، وتفصيل الأدوار وامتداد اليوم السابق
 */
export function calcHourlyStaffDensity(
  shifts = [],
  targetDate,
  branch = null,
  employees = [],
  liveMinute = null,
  roleFilter = 'all'
) {
  const opHours = getBranchOperatingHours(branch);
  const empMap = buildEmployeesLookupMap(employees);
  const targetSegments = extractTargetDateSegments(shifts, targetDate, branch, liveMinute);

  const segmentsWithMeta = targetSegments.map((seg) => ({
    seg,
    ...resolveShiftEmployeeEntry(seg.shift, empMap)
  }));

  const hourlyData = [];
  for (let h = 0; h < 24; h++) {
    const presentAll = new Map();

    for (const item of segmentsWithMeta) {
      if (!isSegmentActiveInHour(item.seg, h)) continue;
      if (!presentAll.has(item.empId)) {
        presentAll.set(item.empId, item);
      }
    }

    const roleBreakdown = {};
    let nonManagerCount = 0;
    let isBranchManagerPresent = false;

    for (const item of presentAll.values()) {
      const { groupKey, groupLabel, isExempt } = item.roleGroup;
      if (isExempt) {
        isBranchManagerPresent = true;
      } else {
        nonManagerCount++;
      }

      if (!roleBreakdown[groupKey]) {
        roleBreakdown[groupKey] = {
          groupKey,
          groupLabel,
          count: 0,
          employees: []
        };
      }
      roleBreakdown[groupKey].count++;
      roleBreakdown[groupKey].employees.push(item.employee);
    }

    const totalCount = presentAll.size;
    const pharmacistCount = roleBreakdown.pharmacist?.count || 0;
    const isInBranchHours = opHours.isHourInOperatingWindow(h);
    const isPharmacistGap = isInBranchHours && pharmacistCount === 0;

    let filteredEmployees;
    if (!roleFilter || roleFilter === 'all') {
      filteredEmployees = Array.from(presentAll.values()).map((item) => item.employee);
    } else if (roleFilter === 'non_manager') {
      filteredEmployees = Array.from(presentAll.values())
        .filter((item) => !item.roleGroup.isExempt)
        .map((item) => item.employee);
    } else {
      filteredEmployees = roleBreakdown[roleFilter]?.employees ? [...roleBreakdown[roleFilter].employees] : [];
    }

    const count = filteredEmployees.length;

    let status = 'optimal';
    if (count === 0) {
      status = isInBranchHours ? 'empty_gap' : 'closed_empty';
    } else if (count === 1) {
      status = 'solo';
    } else if (count >= 4) {
      status = 'peak';
    }

    hourlyData.push({
      hour: h,
      hourLabel: `${String(h).padStart(2, '0')}:00`,
      count,
      totalCount,
      nonManagerCount,
      pharmacistCount,
      roleBreakdown,
      isPharmacistGap,
      isBranchManagerPresent,
      employees: filteredEmployees,
      isInBranchHours,
      status
    });
  }

  return hourlyData;
}

/**
 * تنسيق وصف الجدول الشهري للعرض في تقارير التداخل
 */
export function formatRosterScheduledLabel(rosterInfo) {
  if (!rosterInfo || rosterInfo.status === 'unscheduled') return 'بدون جدول شهري';
  if (rosterInfo.status === 'off') return 'راحة أسبوعية مجدولة';
  if (rosterInfo.status === 'no_shift') return 'يوم بدون وردية';
  if (rosterInfo.isVariable && (!rosterInfo.intervals || rosterInfo.intervals.length === 0)) return 'دوام مرن';
  if (!Array.isArray(rosterInfo.intervals) || rosterInfo.intervals.length === 0) return 'بدون وردية';
  return rosterInfo.intervals
    .map((inv) => `${minutesToTime(inv.startMin)} - ${minutesToTime(inv.endMin)}${inv.isOvernight ? ' (ليلي)' : ''}`)
    .join('، ');
}

/**
 * حساب فترات التداخل المجدول في اليوم (بما فيها امتداد ليلة أمس)
 */
function projectRosterIntervalsToTargetDate(todayRoster, prevRoster) {
  const projected = [];
  if (todayRoster && todayRoster.status === 'shift') {
    for (const inv of todayRoster.intervals || []) {
      const end = inv.isOvernight ? 1440 : inv.endMin;
      if (end > inv.startMin) projected.push([inv.startMin, end]);
    }
  }
  if (prevRoster && prevRoster.status === 'shift') {
    for (const inv of prevRoster.intervals || []) {
      if (inv.isOvernight && inv.endMin > 0) {
        projected.push([0, inv.endMin]);
      }
    }
  }
  return mergeIntervals(projected);
}

/**
 * 🌟 كشف الساعات الإضافية والتداخل غير المخطط للموظف مع زملاء نفس الوظيفة
 * - يستثني مدير الفرع تماماً (لا يُحسب عليه ولا يُحسب ضده)
 * - يقارن ضمن نفس الوظيفة فقط (مع توحيد صيدلي وصيدلي أول)
 * - يقيس لكل موظف مقابل جدوله الشهري (Monthly Roster) مع استثناء التداخل المجدول المعتمد
 * - يدعم امتداد الورديات الليلية من اليوم السابق وفترة سماح تسليم الوردية
 */
export function calcSimultaneousOvertime(
  shifts = [],
  rosters = [],
  employees = [],
  targetDate,
  branch = null,
  liveMinute = null,
  graceMinutes = 30,
  stateOrOptions = null
) {
  const dateStr = String(targetDate || '').slice(0, 10);
  if (!dateStr) return [];
  const prevDateStr = getAdjacentDateStr(dateStr, -1);
  const graceThreshold = Math.max(0, Number(graceMinutes) || 0);

  const effState = stateOrOptions?.state || stateOrOptions || null;
  const orgSettings = stateOrOptions?.orgSettings || effState?.orgSettings || {};
  const empMap = buildEmployeesLookupMap(employees, effState?.employees);

  const rawSegments = extractTargetDateSegments(shifts, dateStr, branch, liveMinute);
  if (rawSegments.length === 0) return [];

  const rosterCache = new Map();
  const getEmpRosterBundle = (emp) => {
    const key = String(emp.id || emp.code || '');
    if (rosterCache.has(key)) return rosterCache.get(key);
    const todayRoster = resolveEmployeeDayRosterIntervals(emp, rosters, dateStr, branch, effState);
    const prevRoster = prevDateStr
      ? resolveEmployeeDayRosterIntervals(emp, rosters, prevDateStr, branch, effState)
      : { status: 'unscheduled', intervals: [] };
    const rosterTargetIntervals = projectRosterIntervalsToTargetDate(todayRoster, prevRoster);
    const bundle = { todayRoster, prevRoster, rosterTargetIntervals };
    rosterCache.set(key, bundle);
    return bundle;
  };

  // تجميع المقاطع وبناء خريطة حضور الموظفين غير المستثنين
  const parsedSegments = [];
  const empPresenceMap = new Map();

  for (const seg of rawSegments) {
    const resolved = resolveShiftEmployeeEntry(seg.shift, empMap);
    const roleGroup = resolveRoleOverlapGroup(resolved.employee, orgSettings);
    const rosterBundle = getEmpRosterBundle(resolved.employee);
    const overtimeHours = Number(seg.shift.overtimeHours || seg.shift.overtime || 0);

    const parsed = {
      ...seg,
      empId: resolved.empId,
      employee: resolved.employee,
      roleGroup,
      overtimeHours,
      ...rosterBundle
    };
    parsedSegments.push(parsed);

    if (roleGroup.isExempt) continue;

    if (!empPresenceMap.has(resolved.empId)) {
      empPresenceMap.set(resolved.empId, {
        empId: resolved.empId,
        employee: resolved.employee,
        roleGroup,
        todayRoster: rosterBundle.todayRoster,
        prevRoster: rosterBundle.prevRoster,
        actualIntervals: [],
        todayOnlyIntervals: [],
        hasTodayShiftSegment: false,
        rosterTargetIntervals: rosterBundle.rosterTargetIntervals
      });
    }
    const empEntry = empPresenceMap.get(resolved.empId);
    empEntry.actualIntervals.push([seg.startMin, seg.endMin]);
    if (!seg.isCarryOverFromPrevDay) {
      empEntry.hasTodayShiftSegment = true;
      empEntry.todayOnlyIntervals.push([seg.startMin, seg.endMin]);
    }
  }

  for (const entry of empPresenceMap.values()) {
    entry.actualIntervals = mergeIntervals(entry.actualIntervals);
    entry.todayOnlyIntervals = mergeIntervals(entry.todayOnlyIntervals);
    entry.isOnlyCarryOverOnOffDay = Boolean(
      !entry.hasTodayShiftSegment &&
      (entry.todayRoster?.status === 'off' || entry.todayRoster?.status === 'no_shift')
    );
  }

  const results = [];

  for (const item of parsedSegments) {
    // 1. استثناء مدير الفرع
    if (item.roleGroup.isExempt) continue;

    // 2. نافذة الإضافي المصرح بها إن وجدت على الشفت
    const otDurationMinutes = Math.round(item.overtimeHours * 60);
    let rawOtStart = null;
    let rawOtEnd = null;
    if (item.overtimeHours > 0 && otDurationMinutes > 0) {
      if (!item.isCarryOverFromPrevDay) {
        rawOtEnd = item.endMin;
        rawOtStart = Math.max(item.startMin, rawOtEnd - otDurationMinutes);
      } else {
        const fullEnd = 1440 + item.endMin;
        const fullOtStart = Math.max(item.interval.startMin, fullEnd - otDurationMinutes);
        rawOtStart = Math.max(0, fullOtStart - 1440);
        rawOtEnd = item.endMin;
      }
    }

    // 3. استخراج الفترات الخارجة عن الجدول الشهري (unscheduledPunchIntervals)
    const activeRosterInfo = item.isCarryOverFromPrevDay && item.prevRoster.status !== 'unscheduled'
      ? item.prevRoster
      : item.todayRoster;
    const isFlexibleVariable = Boolean(
      activeRosterInfo?.isVariable === true &&
      (!Array.isArray(activeRosterInfo.intervals) || activeRosterInfo.intervals.length === 0)
    );
    const hasRosterDecision = !isFlexibleVariable && (
      item.isCarryOverFromPrevDay
        ? (item.prevRoster.status !== 'unscheduled' || item.todayRoster.status !== 'unscheduled')
        : (item.todayRoster.status !== 'unscheduled')
    );

    let unscheduledPunchIntervals = [];
    if (hasRosterDecision) {
      const punchOutside = subtractIntervals([[item.startMin, item.endMin]], item.rosterTargetIntervals);
      if (item.overtimeHours > 0 && rawOtStart !== null && rawOtEnd > rawOtStart) {
        const otOutside = subtractIntervals([[rawOtStart, rawOtEnd]], item.rosterTargetIntervals);
        unscheduledPunchIntervals = mergeIntervals([...punchOutside, ...otOutside]);
      } else {
        unscheduledPunchIntervals = punchOutside;
      }
    } else if (item.overtimeHours > 0 && rawOtStart !== null && rawOtEnd > rawOtStart) {
      // التوافق الرجعي عند عدم وجود جدول شهري أو مع الجداول المرنة (isVariable): تقييم نافذة الساعات الإضافية فقط
      unscheduledPunchIntervals = [[rawOtStart, rawOtEnd]];
    }

    if (unscheduledPunchIntervals.length === 0) continue;

    const colleaguesPresent = new Map();
    let maxColleagueChargeableMinutes = 0;
    let totalExcusedGraceMinutes = 0;

    // 4. المقارنة حصرياً مع زملاء نفس الوظيفة غير المستثنين
    for (const other of empPresenceMap.values()) {
      if (other.empId === item.empId) continue;
      if (other.roleGroup.isExempt) continue;
      if (other.roleGroup.groupKey !== item.roleGroup.groupKey) continue;
      if (item.isCarryOverFromPrevDay && (item.todayRoster?.status === 'off' || item.todayRoster?.status === 'no_shift') && other.isOnlyCarryOverOnOffDay) continue;

      const rawOverlaps = intersectIntervalSets(unscheduledPunchIntervals, other.actualIntervals);
      if (rawOverlaps.length === 0) continue;

      // استثناء أي نافذة مغطاة بالتواجد المخطط لكلا الزميلين في الروستر الشهري
      const plannedBoth = intersectIntervalSets(item.rosterTargetIntervals, other.rosterTargetIntervals);
      const unplannedOverlaps = subtractIntervals(rawOverlaps, plannedBoth);
      if (unplannedOverlaps.length === 0) continue;

      let colleagueRawOverlapMinutes = 0;
      let colleagueChargeableMinutes = 0;
      let colleagueGraceDeducted = 0;

      for (const [oStart, oEnd] of unplannedOverlaps) {
        const dur = oEnd - oStart;
        if (dur <= graceThreshold) {
          totalExcusedGraceMinutes += dur;
        } else {
          colleagueRawOverlapMinutes += dur;
          colleagueChargeableMinutes += (dur - graceThreshold);
          colleagueGraceDeducted += graceThreshold;
        }
      }

      if (colleagueChargeableMinutes <= 0) continue;

      if (colleagueChargeableMinutes > maxColleagueChargeableMinutes) {
        maxColleagueChargeableMinutes = colleagueChargeableMinutes;
      }

      colleaguesPresent.set(other.empId, {
        id: other.empId,
        name: other.employee?.name || 'زميل',
        role: other.employee?.jobTitle || other.employee?.role || 'موظف',
        roleGroupKey: other.roleGroup.groupKey,
        rawOverlapMinutes: colleagueRawOverlapMinutes,
        chargeableMinutes: colleagueChargeableMinutes,
        graceMinutesDeducted: colleagueGraceDeducted,
        overlapHoursFormatted: `${Math.floor(colleagueChargeableMinutes / 60)}:${String(colleagueChargeableMinutes % 60).padStart(2, '0')}`
      });
    }

    if (colleaguesPresent.size > 0) {
      const otStartMin = (rawOtStart !== null && rawOtEnd > rawOtStart)
        ? rawOtStart
        : unscheduledPunchIntervals[0][0];
      const otEndMin = (rawOtStart !== null && rawOtEnd > rawOtStart)
        ? rawOtEnd
        : unscheduledPunchIntervals[unscheduledPunchIntervals.length - 1][1];

      const effectiveChargeableMinutes = item.overtimeHours > 0
        ? Math.min(otDurationMinutes, maxColleagueChargeableMinutes)
        : maxColleagueChargeableMinutes;
      const chargeableHours = Number((effectiveChargeableMinutes / 60).toFixed(2));
      const hourlyRate = Number(item.employee?.hourlyRate) || 45;
      const overlapKind = item.overtimeHours > 0 ? 'simultaneous_overtime' : 'unplanned_roster_deviation';
      const activeRosterForLabel = item.isCarryOverFromPrevDay && item.prevRoster.status !== 'unscheduled'
        ? item.prevRoster
        : item.todayRoster;

      results.push({
        shiftId: item.shift.id,
        employeeId: item.empId,
        employeeName: item.employee?.name || 'موظف',
        employeeRole: item.employee?.jobTitle || item.employee?.role || 'موظف',
        roleGroupKey: item.roleGroup.groupKey,
        roleGroupLabel: item.roleGroup.groupLabel,
        overtimeHours: item.overtimeHours,
        chargeableOvertimeHours: chargeableHours > 0 ? chargeableHours : item.overtimeHours,
        graceMinutesApplied: graceThreshold,
        excusedGraceMinutes: totalExcusedGraceMinutes,
        otStartMin,
        otEndMin,
        otStartTime: minutesToTime(otStartMin),
        otEndTime: minutesToTime(otEndMin),
        simultaneousColleaguesCount: colleaguesPresent.size,
        simultaneousColleagues: Array.from(colleaguesPresent.values()),
        financialCostEstimate: (chargeableHours > 0 ? chargeableHours : item.overtimeHours) * hourlyRate,
        overlapKind,
        rosterScheduledLabel: formatRosterScheduledLabel(activeRosterForLabel),
        isCarryOverFromPrevDay: item.isCarryOverFromPrevDay
      });
    }
  }

  return results;
}

/**
 * تجهيز بيانات صف الموظف للمخطط الزمني الأفقي 24 ساعة (مع دعم الورديات المتعددة وامتداد اليوم السابق)
 */
export function buildEmployeeTimelineData(
  employee,
  shifts = [],
  rosters = [],
  targetDate,
  branch = null,
  simOvertimeList = [],
  liveMinute = null,
  state = null
) {
  if (!employee) return null;
  const dateStr = String(targetDate || '').slice(0, 10);
  const empId = String(employee.id);
  const empCode = employee.code ? String(employee.code) : null;

  const roleGroup = resolveRoleOverlapGroup(employee, state?.orgSettings);
  const rosterInfo = resolveEmployeeDayRosterIntervals(employee, rosters, dateStr, branch, state);
  const rosterIntervals = Array.isArray(rosterInfo?.intervals) ? rosterInfo.intervals : [];
  const rosterScheduledLabel = formatRosterScheduledLabel(rosterInfo);

  // البحث عن كافة ورديات الموظف في هذا اليوم (دعم الورديات المتعددة مع قصرها حصرياً على الفرع المختار)
  const dayShifts = shifts.filter((s) => {
    if (!s || s.status === 'cancelled' || s.isCancelled) return false;
    const sDate = String(s.date || '').slice(0, 10);
    if (sDate !== dateStr) return false;

    if (branch && !isBranchMatch(s.branchId || s.actualBranchId || s.branchCode || s.branchName, branch)) {
      return false;
    }

    const sEmpId = s.employeeId ? String(s.employeeId) : (s.empId ? String(s.empId) : null);
    const sEmpCode = s.employeeCode ? String(s.employeeCode) : null;

    return (sEmpId && sEmpId === empId) || (empCode && sEmpCode === empCode);
  });

  const empSimOts = simOvertimeList.filter(
    (ot) => !ot.isCarryOverFromPrevDay && (String(ot.employeeId) === empId || (empCode && String(ot.employeeId) === empCode))
  );
  const simOt = empSimOts[0] || null;
  const findSegmentSimOt = (shiftId) => {
    return empSimOts.find((ot) => {
      if (shiftId && ot.shiftId) return String(ot.shiftId) === String(shiftId);
      return true;
    }) || null;
  };

  // فحص خروج فجري هادئ من وردية الأمس لغرض الإشارة النصية التوضيحية فقط (دون شريط أو ساعات أو إثبات حضور في اليوم التالي)
  const prevDayRawCarryOvers = extractTargetDateSegments(shifts, dateStr, branch, liveMinute)
    .filter((seg) => {
      if (!seg.isCarryOverFromPrevDay) return false;
      const sEmpId = seg.shift.employeeId ? String(seg.shift.employeeId) : (seg.shift.empId ? String(seg.shift.empId) : null);
      const sEmpCode = seg.shift.employeeCode ? String(seg.shift.employeeCode) : null;
      return (sEmpId && sEmpId === empId) || (empCode && sEmpCode === empCode);
    });
  const prevDayCarryOverEndTime = prevDayRawCarryOvers.length > 0
    ? minutesToTime(prevDayRawCarryOvers[prevDayRawCarryOvers.length - 1].endMin)
    : null;
  const carryOverSegments = [];

  const intervals = dayShifts
    .map((s) => extractShiftInterval(s, liveMinute))
    .filter(Boolean);

  // قاعدة ملكية الوردية ليوم بدايتها: الحضور يُحتسب حصراً للورديات التي بدأت في هذا التاريخ
  const hasAttendance = intervals.length > 0;

  // تجميع المقاطع الزمنية للتمثيل البصري في نفس اليوم (مع التفاف ما بعد منتصف الليل إلى جهة 00:00 لنفس الخط)
  const allSegments = [];
  for (const inv of intervals) {
    if (inv.segments && inv.segments.length > 0) {
      const segSimOt = findSegmentSimOt(inv.shiftId);
      if (inv.isOvernight) {
        const eveningSeg = inv.segments.find((s) => s.type === 'overnight_evening');
        if (eveningSeg) {
          allSegments.push({
            ...eveningSeg,
            shiftId: inv.shiftId || null,
            pairGroupId: inv.shiftId || null,
            isCarryOverFromPrevDay: false,
            isNextDayWrapAround: false,
            simultaneousOvertime: segSimOt
          });
        }
        // عرض باقي الخط الزمني لما بعد منتصف الليل في نفس اليوم ولكن على الناحية الأخرى (00:00 ➔ الخروج)
        const wrapMorningSeg = inv.segments.find((s) => s.type === 'overnight_morning');
        if (wrapMorningSeg && wrapMorningSeg.endMin > 0) {
          allSegments.push({
            ...wrapMorningSeg,
            segmentId: `${inv.shiftId || 's'}_same_day_wrap`,
            shiftId: inv.shiftId || null,
            pairGroupId: inv.shiftId || null,
            isCarryOverFromPrevDay: false,
            isNextDayWrapAround: true,
            displayFirstPunch: `00:00 (${inv.firstPunch})`,
            label: `↪ بعد منتصف الليل حتى ${wrapMorningSeg.lastPunch} (بدأت ${inv.firstPunch})`,
            simultaneousOvertime: null
          });
        }
      } else {
        for (const subSeg of inv.segments) {
          allSegments.push({
            ...subSeg,
            shiftId: inv.shiftId || null,
            isCarryOverFromPrevDay: false,
            simultaneousOvertime: segSimOt
          });
        }
      }
    }
  }

  let totalMinutes = 0;
  for (const inv of intervals) {
    totalMinutes += inv.totalWorkedMinutes;
  }

  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  const totalHoursFormatted = `${hours}:${String(mins).padStart(2, '0')}`;

  const firstPunch = intervals.length > 0 ? intervals[0].firstPunch : '--:--';
  const lastPunch = intervals.length > 0 ? intervals[intervals.length - 1].lastPunch : '--:--';
  const isOvernight = intervals.some((inv) => inv.isOvernight);
  const isActive = intervals.some((inv) => inv.isActive);

  let status = 'normal';
  let statusLabel = 'طبيعي';

  if (!hasAttendance) {
    status = 'leave';
    statusLabel = 'إجازة / لم يحضر';
  } else if (isActive) {
    status = 'active';
    statusLabel = 'على رأس العمل (جاري)';
  } else if (simOt) {
    status = 'simultaneous_overtime';
    statusLabel = `تداخل وظيفي (${simOt.simultaneousColleaguesCount} زملاء)`;
  } else if (isOvernight) {
    status = 'overnight';
    statusLabel = 'شفت ممتد لليوم التالي';
  } else {
    const hasLate = dayShifts.some((s) => Number(s.lateMinutes || s.latenessMinutes) > 0);
    const hasEarly = dayShifts.some((s) => Number(s.earlyExitMinutes || s.earlyDepartureMinutes) > 0);
    if (hasLate) {
      status = 'late';
      statusLabel = 'متأخر';
    } else if (hasEarly) {
      status = 'early_exit';
      statusLabel = 'خروج مبكر';
    }
  }

  let rosterComplianceStatus = 'compliant';
  if (roleGroup.isExempt) {
    rosterComplianceStatus = 'exempt';
  } else if (simOt) {
    rosterComplianceStatus = simOt.overlapKind === 'simultaneous_overtime'
      ? 'simultaneous_overtime'
      : 'unplanned_same_role_overlap';
  } else if (!hasAttendance) {
    if (rosterInfo.status === 'off' || rosterInfo.status === 'no_shift') {
      rosterComplianceStatus = 'scheduled_off';
    } else if (rosterInfo.status === 'shift') {
      rosterComplianceStatus = 'absent_scheduled';
    } else {
      rosterComplianceStatus = 'unscheduled';
    }
  } else if (rosterInfo.status === 'off' || rosterInfo.status === 'no_shift') {
    rosterComplianceStatus = 'unplanned_shift_attendance';
  } else if (rosterInfo.status === 'unscheduled') {
    rosterComplianceStatus = 'unscheduled';
  } else if (rosterInfo.isVariable && rosterIntervals.length === 0) {
    rosterComplianceStatus = 'flexible_roster';
  } else {
    const todayRosterIntervals = projectRosterIntervalsToTargetDate(rosterInfo, null);
    const actualTodayIntervals = allSegments
      .filter((seg) => !seg.isCarryOverFromPrevDay && !seg.isNextDayWrapAround)
      .map((seg) => [seg.startMin, seg.endMin]);
    const outside = subtractIntervals(actualTodayIntervals, todayRosterIntervals);
    rosterComplianceStatus = outside.length > 0 ? 'outside_roster_window' : 'compliant';
  }

  return {
    employee,
    roleGroup,
    isExempt: roleGroup.isExempt,
    isBranchManagerExempt: roleGroup.isExempt,
    rosterInfo,
    rosterIntervals,
    rosterScheduledLabel,
    rosterComplianceStatus,
    shifts: dayShifts,
    shift: dayShifts[0] || null,
    hasAttendance,
    intervals,
    interval: intervals[0] || null,
    segments: allSegments,
    carryOverSegments,
    carryOverEndTime: null,
    prevDayCarryOverEndTime,
    firstPunch,
    lastPunch,
    totalMinutes,
    totalHoursFormatted: hasAttendance ? totalHoursFormatted : '--:--',
    isOvernight,
    isActive,
    status,
    statusLabel,
    simultaneousOvertime: simOt || null
  };
}

/**
 * حساب إحصائيات التغطية ومؤشرات الأداء للفرع (Branch Coverage KPIs)
 */
export function calcBranchCoverageMetrics(hourlyDensity = [], shifts = [], branch = null, simOvertimeList = []) {
  const opHours = getBranchOperatingHours(branch);

  let coveredHoursCount = 0;
  let gapHoursCount = 0;
  let pharmacistGapHoursCount = 0;
  let maxStaff = 0;
  let maxNonManagerStaff = 0;
  let peakHours = [];

  for (const item of hourlyDensity) {
    if (item.count > 0) {
      coveredHoursCount++;
    } else if (item.isInBranchHours) {
      gapHoursCount++;
    }

    const isPharmGap = item.isPharmacistGap !== undefined
      ? Boolean(item.isPharmacistGap)
      : Boolean(item.isInBranchHours && (item.pharmacistCount ?? item.count ?? 0) === 0);
    if (isPharmGap) {
      pharmacistGapHoursCount++;
    }

    const nonMgr = item.nonManagerCount !== undefined ? item.nonManagerCount : item.count;
    if (nonMgr > maxNonManagerStaff) {
      maxNonManagerStaff = nonMgr;
    }

    if (item.count > maxStaff) {
      maxStaff = item.count;
      peakHours = [item.hourLabel];
    } else if (item.count === maxStaff && maxStaff > 0) {
      peakHours.push(item.hourLabel);
    }
  }

  const expectedHours = opHours.expectedOperatingHours || 24;
  const coveragePercent = Math.min(100, Math.round((coveredHoursCount / expectedHours) * 100));

  const totalSimOvertimeHours = simOvertimeList.reduce(
    (acc, curr) => acc + (Number(curr.overtimeHours) || Number(curr.chargeableOvertimeHours) || 0),
    0
  );
  const totalSimFinancialWaste = simOvertimeList.reduce(
    (acc, curr) => acc + (Number(curr.financialCostEstimate) || 0),
    0
  );

  let balanceScore = 100;
  if (gapHoursCount > 0) balanceScore -= gapHoursCount * 12;
  if (totalSimOvertimeHours > 0) balanceScore -= Math.min(25, totalSimOvertimeHours * 5);
  balanceScore = Math.max(10, Math.min(100, balanceScore));

  return {
    opHours,
    is24h: opHours.is24h,
    coveredHoursCount,
    expectedHours,
    coveragePercent,
    gapHoursCount,
    pharmacistGapHoursCount,
    maxStaff,
    peakStaffCount: maxStaff,
    maxNonManagerStaff,
    peakHoursFormatted: peakHours.length > 0 ? peakHours.join(', ') : 'لا يوجد',
    simultaneousOvertimeCount: simOvertimeList.length,
    totalSimOvertimeHours,
    totalSimFinancialWaste,
    balanceScore: Math.round(balanceScore)
  };
}

/**
 * توزيع مقاطع الخط الزمني داخل الصف الواحد على مسارات رأسية غير متداخلة (Interval Lane Packing)
 * يمنع تداخل أشرطة الرسم والوسوم الخارجية عند تلاقي ورديات اليوم مع امتداد الأمس أو تكملة ما بعد منتصف الليل
 */
export function packTimelineSegmentsIntoLanes(segments = []) {
  if (!Array.isArray(segments) || segments.length === 0) {
    return { items: [], laneCount: 1 };
  }

  const normalized = segments.map((seg, origIdx) => {
    const startMin = Math.max(0, Number(seg.startMin) || 0);
    const endMin = Math.min(1440, Math.max(startMin, Number(seg.endMin) || 0));
    const durationMin = Math.max(0, endMin - startMin);
    const barPosPercent = (startMin / 1440) * 100;
    const rawWidth = (durationMin / 1440) * 100;
    const minVisualWidth = seg.type === 'overnight_morning' ? 1.4 : 1.8;
    const maxAvailableWidth = Math.max(0.4, 100 - barPosPercent);
    const barWidthPercent = Math.min(maxAvailableWidth, Math.max(minVisualWidth, rawWidth));
    const visualEndPercent = Math.min(100, barPosPercent + barWidthPercent);
    return {
      seg,
      origIdx,
      startMin,
      endMin,
      barPosPercent,
      barWidthPercent,
      visualEndPercent,
      isCarryOverOrder: seg.isCarryOverFromPrevDay ? 0 : (seg.isNextDayWrapAround ? 1 : 2)
    };
  });

  const sorted = [...normalized].sort((a, b) => {
    if (Math.abs(a.barPosPercent - b.barPosPercent) > 0.01) {
      return a.barPosPercent - b.barPosPercent;
    }
    if (a.isCarryOverOrder !== b.isCarryOverOrder) {
      return a.isCarryOverOrder - b.isCarryOverOrder;
    }
    return a.origIdx - b.origIdx;
  });

  const laneEnds = [];
  const LANE_GAP_PERCENT = 0.6;
  const packed = sorted.map((item) => {
    let assignedLane = -1;
    for (let l = 0; l < laneEnds.length; l++) {
      if (item.barPosPercent >= laneEnds[l] + LANE_GAP_PERCENT) {
        assignedLane = l;
        laneEnds[l] = item.visualEndPercent;
        break;
      }
    }
    if (assignedLane === -1) {
      assignedLane = laneEnds.length;
      laneEnds.push(item.visualEndPercent);
    }
    return {
      ...item,
      laneIndex: assignedLane
    };
  });

  const enriched = packed.map((item, idx) => {
    const hasCloseAfter = packed.some(
      (other, oIdx) =>
        oIdx !== idx &&
        other.laneIndex === item.laneIndex &&
        other.startMin >= item.endMin &&
        other.startMin < item.endMin + 145
    );
    const hasCloseBefore = packed.some(
      (other, oIdx) =>
        oIdx !== idx &&
        other.laneIndex === item.laneIndex &&
        other.endMin <= item.startMin &&
        other.endMin > item.startMin - 145
    );
    return {
      ...item,
      hasCloseAfter,
      hasCloseBefore
    };
  });

  return {
    items: enriched,
    laneCount: Math.max(1, laneEnds.length)
  };
}
