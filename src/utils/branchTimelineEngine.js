/**
 * ⏱️ Branch Attendance Timeline & Overlap Engine
 * 
 * المحرك الحسابي المتقدم للمخطط الزمني للبصمات وتداخل الورديات (Overlap)
 * وكشف الساعات الإضافية المتزامنة، ودعم timeIn / timeOut والورديات الحية النشطة،
 * ومطابقة ساعات عمل الفروع (24h مقابل ساعات محددة).
 */

import { isBranchMatch } from './branchMatcher.js';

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
 * حساب كثافة وتداخل الموظفين لكل ساعة من ساعات اليوم الـ 24 (Staff Overlap)
 */
export function calcHourlyStaffDensity(shifts = [], targetDate, branch = null, employees = [], liveMinute = null) {
  const opHours = getBranchOperatingHours(branch);
  const empMap = new Map();
  for (const emp of employees) {
    if (emp && emp.id) empMap.set(String(emp.id), emp);
    if (emp && emp.code) empMap.set(String(emp.code), emp);
  }

  const dateStr = String(targetDate || '').slice(0, 10);
  const targetBranchObj = branch ? { id: branch.id } : null;

  // تصفية الورديات المتوافقة
  const activeDayShifts = shifts.filter((s) => {
    if (!s || s.status === 'cancelled' || s.isCancelled) return false;
    const sDate = String(s.date || '').slice(0, 10);
    if (sDate !== dateStr) return false;

    if (targetBranchObj) {
      return isBranchMatch(s.branchId, targetBranchObj);
    }
    return true;
  });

  // تحليل فترات كل شفت
  const intervalsWithEmp = [];
  for (const s of activeDayShifts) {
    const interval = extractShiftInterval(s, liveMinute);
    if (!interval) continue;

    const empId = s.employeeId ? String(s.employeeId) : (s.empId ? String(s.empId) : null);
    const empCode = s.employeeCode ? String(s.employeeCode) : null;
    const emp = (empId && empMap.get(empId)) || (empCode && empMap.get(empCode)) || null;

    intervalsWithEmp.push({
      shift: s,
      interval,
      employee: emp || { id: empId || empCode, name: s.employeeName || 'موظف', role: 'موظف' }
    });
  }

  // تقييم كل ساعة من الـ 24 ساعة
  const hourlyData = [];
  for (let h = 0; h < 24; h++) {
    const sampleMinute = h * 60 + 30;
    const presentStaff = [];

    for (const item of intervalsWithEmp) {
      if (isEmployeePresentAtMinute(item.interval, sampleMinute)) {
        if (!presentStaff.some((p) => String(p.id) === String(item.employee.id))) {
          presentStaff.push(item.employee);
        }
      }
    }

    const count = presentStaff.length;
    const isInBranchHours = opHours.isHourInOperatingWindow(h);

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
      employees: presentStaff,
      isInBranchHours,
      status
    });
  }

  return hourlyData;
}

/**
 * 🌟 كشف الساعات الإضافية المتزامنة للموظف في وجود زملاء آخرين بالفرع
 * مع دعم فترة سماح تسليم وتسلم الوردية (Handover Grace Period) لمنع الاحتساب الزائف
 * @param {Array} shifts مصفوفة الورديات
 * @param {Array} rosters مصفوفة الروستر
 * @param {Array} employees مصفوفة الموظفين
 * @param {string} targetDate التاريخ المختار
 * @param {object} branch الفرع المختار
 * @param {number|null} liveMinute الدقيقة الحالية
 * @param {number} graceMinutes فترة سماح تسليم وتسلم الوردية بالدقائق (افتراضياً 30 دقيقة)
 */
export function calcSimultaneousOvertime(
  shifts = [],
  rosters = [],
  employees = [],
  targetDate,
  branch = null,
  liveMinute = null,
  graceMinutes = 30
) {
  const dateStr = String(targetDate || '').slice(0, 10);
  const targetBranchObj = branch ? { id: branch.id } : null;
  const graceThreshold = Math.max(0, Number(graceMinutes) || 0);

  const empMap = new Map();
  for (const emp of employees) {
    if (emp && emp.id) empMap.set(String(emp.id), emp);
    if (emp && emp.code) empMap.set(String(emp.code), emp);
  }

  const activeDayShifts = shifts.filter((s) => {
    if (!s || s.status === 'cancelled' || s.isCancelled) return false;
    const sDate = String(s.date || '').slice(0, 10);
    if (sDate !== dateStr) return false;
    if (targetBranchObj && !isBranchMatch(s.branchId, targetBranchObj)) return false;
    return true;
  });

  const parsedShifts = [];
  for (const s of activeDayShifts) {
    const interval = extractShiftInterval(s, liveMinute);
    if (!interval) continue;
    const empId = s.employeeId ? String(s.employeeId) : (s.empId ? String(s.empId) : null);
    const empCode = s.employeeCode ? String(s.employeeCode) : null;
    const emp = (empId && empMap.get(empId)) || (empCode && empMap.get(empCode)) || null;

    parsedShifts.push({
      shift: s,
      interval,
      empId: empId || empCode,
      employee: emp || { id: empId || empCode, name: s.employeeName || 'موظف' },
      overtimeHours: Number(s.overtimeHours || s.overtime || 0)
    });
  }

  const results = [];

  for (const item of parsedShifts) {
    if (item.overtimeHours <= 0) continue;

    const otDurationMinutes = Math.round(item.overtimeHours * 60);
    const otStartMin = Math.max(item.interval.startMin, (item.interval.isOvernight ? 1440 : item.interval.endMin) - otDurationMinutes);
    const otEndMin = item.interval.isOvernight ? 1440 : item.interval.endMin;

    const colleaguesPresent = new Map();
    let maxColleagueChargeableMinutes = 0;
    let totalExcusedGraceMinutes = 0;

    for (const other of parsedShifts) {
      if (other.empId === item.empId) continue;

      const otherStart = other.interval.startMin;
      const otherEnd = other.interval.isOvernight ? 1440 : other.interval.endMin;

      const overlapStart = Math.max(otStartMin, otherStart);
      const overlapEnd = Math.min(otEndMin, otherEnd);

      if (overlapEnd > overlapStart) {
        const rawOverlapMinutes = overlapEnd - overlapStart;

        // 🛡️ صمام أمان فترة سماح تسليم الوردية (Handover Grace Period):
        // إذا كان التزامن أثناء الإضافي أقل من أو يساوي فترة السماح (مثلاً 30 دقيقة تسليم وتسلم وردية طبيعي)،
        // فإنه يُعتبر إجراءً تشغيلياً مشروعاً ولا يُحسب كهدر إضافي متزامن!
        if (rawOverlapMinutes <= graceThreshold) {
          totalExcusedGraceMinutes += rawOverlapMinutes;
          continue;
        }

        const chargeableMinutes = Math.max(0, rawOverlapMinutes - graceThreshold);
        if (chargeableMinutes > maxColleagueChargeableMinutes) {
          maxColleagueChargeableMinutes = chargeableMinutes;
        }

        colleaguesPresent.set(other.empId, {
          id: other.empId,
          name: other.employee?.name || 'زميل',
          role: other.employee?.role || other.employee?.jobTitle || 'موظف',
          rawOverlapMinutes,
          chargeableMinutes,
          graceMinutesDeducted: graceThreshold,
          overlapHoursFormatted: `${Math.floor(chargeableMinutes / 60)}:${String(chargeableMinutes % 60).padStart(2, '0')}`
        });
      }
    }

    if (colleaguesPresent.size > 0) {
      const chargeableHours = Number((Math.min(otDurationMinutes, maxColleagueChargeableMinutes) / 60).toFixed(2));
      const hourlyRate = Number(item.employee?.hourlyRate) || 45;

      results.push({
        shiftId: item.shift.id,
        employeeId: item.empId,
        employeeName: item.employee?.name || 'موظف',
        employeeRole: item.employee?.role || item.employee?.jobTitle || 'موظف',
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
        financialCostEstimate: (chargeableHours > 0 ? chargeableHours : item.overtimeHours) * hourlyRate
      });
    }
  }

  return results;
}

/**
 * تجهيز بيانات صف الموظف للمخطط الزمني الأفقي 24 ساعة (مع دعم الورديات المتعددة لنفس الموظف)
 */
export function buildEmployeeTimelineData(employee, shifts = [], rosters = [], targetDate, branch = null, simOvertimeList = [], liveMinute = null) {
  if (!employee) return null;
  const dateStr = String(targetDate || '').slice(0, 10);
  const empId = String(employee.id);
  const empCode = employee.code ? String(employee.code) : null;

  // البحث عن كافة ورديات الموظف في هذا اليوم (دعم الورديات المتعددة)
  const dayShifts = shifts.filter((s) => {
    if (!s || s.status === 'cancelled' || s.isCancelled) return false;
    const sDate = String(s.date || '').slice(0, 10);
    if (sDate !== dateStr) return false;

    const sEmpId = s.employeeId ? String(s.employeeId) : (s.empId ? String(s.empId) : null);
    const sEmpCode = s.employeeCode ? String(s.employeeCode) : null;

    return (sEmpId && sEmpId === empId) || (empCode && sEmpCode === empCode);
  });

  const intervals = dayShifts
    .map((s) => extractShiftInterval(s, liveMinute))
    .filter(Boolean);

  const hasAttendance = intervals.length > 0;
  const simOt = simOvertimeList.find((ot) => String(ot.employeeId) === empId || (empCode && String(ot.employeeId) === empCode));

  // تجميع كافة المقاطع الزمنية للتمثيل البصري (بما فيها الورديات الممتدة بنظام الالتفاف)
  const allSegments = [];
  for (const inv of intervals) {
    if (inv.segments && inv.segments.length > 0) {
      allSegments.push(...inv.segments);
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

  // تحديد الحالة والشارة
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
    statusLabel = `إضافي متزامن (${simOt.simultaneousColleaguesCount} زملاء)`;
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

  return {
    employee,
    shifts: dayShifts,
    shift: dayShifts[0] || null,
    hasAttendance,
    intervals,
    interval: intervals[0] || null,
    segments: allSegments,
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
  let maxStaff = 0;
  let peakHours = [];

  for (const item of hourlyDensity) {
    if (item.count > 0) {
      coveredHoursCount++;
    } else if (item.isInBranchHours) {
      gapHoursCount++;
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

  const totalSimOvertimeHours = simOvertimeList.reduce((acc, curr) => acc + (Number(curr.overtimeHours) || 0), 0);
  const totalSimFinancialWaste = simOvertimeList.reduce((acc, curr) => acc + (Number(curr.financialCostEstimate) || 0), 0);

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
    maxStaff,
    peakHoursFormatted: peakHours.length > 0 ? peakHours.join(', ') : 'لا يوجد',
    totalSimOvertimeHours,
    totalSimFinancialWaste,
    balanceScore: Math.round(balanceScore)
  };
}
