/**
 * outstockSlaEngine.js
 * محرك احتساب ساعات ودقائق العمل الفعلية لسرعة رد إدارة المشتريات (Procurement Business Hours SLA Engine)
 * - يستثني أيام العطلات الأسبوعية المحددة (مثل يوم الجمعة أو السبت)
 * - يستثني الساعات غير التشغيلية خارج نطاق الدوام الرسمي
 * - يوفر صيغ عرض دقيقة باللغة العربية
 */

export const DEFAULT_SLA_WORKING_HOURS_CONFIG = {
  excludedDays: [5], // 5 = الجمعة (0: الأحد، 1: الإثنين، 2: الثلاثاء، 3: الأربعاء، 4: الخميس، 5: الجمعة، 6: السبت)
  workStartHour: 9,
  workStartMinute: 0,
  workEndHour: 18,
  workEndMinute: 0,
  useWorkingHoursOnly: true
};

export const WEEK_DAYS_NAMES_AR = [
  { id: 0, name: 'الأحد' },
  { id: 1, name: 'الإثنين' },
  { id: 2, name: 'الثلاثاء' },
  { id: 3, name: 'الأربعاء' },
  { id: 4, name: 'الخميس' },
  { id: 5, name: 'الجمعة' },
  { id: 6, name: 'السبت' }
];

function toCairoWallClockDate(dateInput) {
  const dt = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (isNaN(dt.getTime())) return new Date(NaN);
  try {
    const fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Africa/Cairo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false
    });
    const parts = {};
    fmt.formatToParts(dt).forEach((p) => { parts[p.type] = p.value; });
    const h = Number(parts.hour) === 24 ? 0 : Number(parts.hour);
    return new Date(Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), h, Number(parts.minute), Number(parts.second)));
  } catch {
    return dt;
  }
}

/**
 * حساب صافي دقائق العمل الفعلية بين تاريخين بتوقيت القاهرة (Africa/Cairo) مستبعداً العطلات الأسبوعية وخارج أوقات العمل
 * @param {Date|string|number} startDate - تاريخ رفع الطلب للمشتريات
 * @param {Date|string|number} endDate - تاريخ رد المشتريات (أو اللحظة الحالية للطلب المعلق)
 * @param {object} customConfig - إعدادات ساعات العمل والعطلات
 * @returns {number} صافي دقائق العمل
 */
export function calculateNetBusinessMinutes(startDate, endDate, customConfig = {}) {
  const config = { ...DEFAULT_SLA_WORKING_HOURS_CONFIG, ...customConfig };

  const rawStart = new Date(startDate);
  const rawEnd = endDate ? new Date(endDate) : new Date();

  if (isNaN(rawStart.getTime()) || isNaN(rawEnd.getTime()) || rawStart >= rawEnd) {
    return 0;
  }

  // إذا لم يتم تفعيل حصر ساعات العمل، يتم الحساب التقويمي المطلق
  if (!config.useWorkingHoursOnly) {
    const totalMs = rawEnd.getTime() - rawStart.getTime();
    return Math.max(1, Math.round(totalMs / 60000));
  }

  const excludedDays = Array.isArray(config.excludedDays) ? config.excludedDays : [5];
  const startMinuteOfDay = (config.workStartHour ?? 9) * 60 + (config.workStartMinute ?? 0);
  const endMinuteOfDay = (config.workEndHour ?? 18) * 60 + (config.workEndMinute ?? 0);

  // إذا كانت ساعات البداية والنهاية متطابقة أو غير منطقية، نفترض دوام كامل اليوم ما عدا العطلات
  const isFullDayWork = endMinuteOfDay <= startMinuteOfDay;

  let current = toCairoWallClockDate(rawStart);
  const end = toCairoWallClockDate(rawEnd);
  let totalNetMinutes = 0;
  let guard = 0;

  while (current < end && guard < 4000) {
    guard++;
    const dayOfWeek = current.getUTCDay();
    const isExcluded = excludedDays.includes(dayOfWeek);

    if (isExcluded) {
      const nextDay = new Date(current);
      nextDay.setUTCDate(nextDay.getUTCDate() + 1);
      nextDay.setUTCHours(0, 0, 0, 0);
      current = nextDay < end ? nextDay : new Date(end);
      continue;
    }

    if (isFullDayWork) {
      const nextDay = new Date(current);
      nextDay.setUTCDate(nextDay.getUTCDate() + 1);
      nextDay.setUTCHours(0, 0, 0, 0);
      const stepEnd = nextDay < end ? nextDay : end;
      const ms = stepEnd.getTime() - current.getTime();
      totalNetMinutes += Math.round(ms / 60000);
      current = stepEnd;
      continue;
    }

    const curHour = current.getUTCHours();
    const curMin = current.getUTCMinutes();
    const curMinuteOfDay = curHour * 60 + curMin;

    if (curMinuteOfDay < startMinuteOfDay) {
      current.setUTCHours(config.workStartHour ?? 9, config.workStartMinute ?? 0, 0, 0);
      if (current >= end) break;
    } else if (curMinuteOfDay >= endMinuteOfDay) {
      const nextDay = new Date(current);
      nextDay.setUTCDate(nextDay.getUTCDate() + 1);
      nextDay.setUTCHours(config.workStartHour ?? 9, config.workStartMinute ?? 0, 0, 0);
      current = nextDay < end ? nextDay : new Date(end);
    } else {
      const endOfTodayWork = new Date(current);
      endOfTodayWork.setUTCHours(config.workEndHour ?? 18, config.workEndMinute ?? 0, 0, 0);

      const stepEnd = endOfTodayWork < end ? endOfTodayWork : end;
      const ms = stepEnd.getTime() - current.getTime();
      totalNetMinutes += Math.round(ms / 60000);

      current = stepEnd;
      if (current.getTime() === endOfTodayWork.getTime()) {
        current.setUTCDate(current.getUTCDate() + 1);
        current.setUTCHours(config.workStartHour ?? 9, config.workStartMinute ?? 0, 0, 0);
      }
    }
  }

  return Math.max(1, totalNetMinutes);
}

/**
 * تنسيق الدقائق إلى صيغة واضحة باللغة العربية (ساعات ودقائق وأيام)
 * @param {number} totalMinutes 
 * @returns {string} النص المنسق
 */
export function formatSlaDuration(totalMinutes) {
  if (!totalMinutes || totalMinutes < 1) return 'أقل من دقيقة';
  const mins = Math.round(totalMinutes);
  if (mins < 60) {
    return `${mins} دقيقة`;
  }
  const hours = Math.floor(mins / 60);
  const remainingMins = mins % 60;
  if (hours < 24) {
    return remainingMins > 0 ? `${hours} س و ${remainingMins} د` : `${hours} ساعة`;
  }
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours > 0 ? `${days} يوم و ${remHours} س` : `${days} يوم`;
}
