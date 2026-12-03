/**
 * payroll-loans-daemon.js
 * شيطان السيرفر الآلي للخصم والتسوية المحاسبية التلقائية للسلف والأقساط عند انتهاء دورة الرواتب
 * يعمل في الخلفية على مدار الساعة (24/7) دون الحاجة لفتح المتصفح أو أي تدخل بشري
 */

import { getEgyptDate, getEgyptParts } from './egypt-time.js';
import falconSentinel from './error-sentinel.js';
import { createLoansEngine, getMonthDiff } from './loans-settlement-core.js';

export { getMonthDiff };

export function getDaysInMonth(year, month) {
  const y = parseInt(year, 10);
  const m = parseInt(month, 10);
  if (isNaN(y) || isNaN(m) || m < 1 || m > 12) return 30;
  return new Date(y, m, 0).getDate();
}

export function clampDayToMonth(year, month, targetDay) {
  const maxDays = getDaysInMonth(year, month);
  const day = parseInt(targetDay, 10) || 1;
  return Math.min(Math.max(1, day), maxDays);
}

export function extractPayrollSettings(orgSettings = {}) {
  const sDay = orgSettings?.payrollPayoutStartDay !== undefined ? parseInt(orgSettings.payrollPayoutStartDay, 10) : 21;
  const rawEnd = orgSettings?.payrollPayoutEndDay !== undefined
    ? parseInt(orgSettings.payrollPayoutEndDay, 10)
    : (orgSettings?.payrollPayoutDay !== undefined ? parseInt(orgSettings.payrollPayoutDay, 10) : 20);

  const startDay = isNaN(sDay) ? 21 : sDay;
  let endDay = isNaN(rawEnd) ? 20 : rawEnd;

  if (startDay > 1 && endDay === startDay) {
    endDay = startDay - 1;
  }

  const sTime = orgSettings?.payrollPayoutStartTime || '00:00';
  const eTime = orgSettings?.payrollPayoutEndTime || '23:59';
  const pType = orgSettings?.payrollPeriodType || 'cycle';

  return {
    startDay,
    endDay,
    startTime: sTime,
    endTime: eTime,
    periodType: pType,
    customFrom: orgSettings?.payrollCustomFrom || '',
    customTo: orgSettings?.payrollCustomTo || ''
  };
}

export function getCycleDateRange(monthStr, orgSettings = {}) {
  const settings = extractPayrollSettings(orgSettings);

  if (settings.periodType === 'custom' && settings.customFrom && settings.customTo) {
    const from = settings.customFrom <= settings.customTo ? settings.customFrom : settings.customTo;
    const to = settings.customFrom <= settings.customTo ? settings.customTo : settings.customFrom;
    return {
      startDate: from,
      endDate: to,
      month: from.slice(0, 7),
      isCustom: true
    };
  }

  let targetMonth = monthStr;
  if (!targetMonth || typeof targetMonth !== 'string' || targetMonth.length < 7) {
    targetMonth = getActivePayrollMonth(orgSettings);
  }

  const [yStr, mStr] = targetMonth.split('-');
  const y = parseInt(yStr, 10);
  const m = parseInt(mStr, 10);
  const { startDay, endDay } = settings;

  const isCrossMonth = startDay > endDay || (startDay > 1 && (endDay - startDay) < 20);
  let startDate = '';
  let endDate = '';

  if (isCrossMonth) {
    let prevY = y;
    let prevM = m - 1;
    if (prevM < 1) {
      prevM = 12;
      prevY = y - 1;
    }
    const clampedStart = clampDayToMonth(prevY, prevM, startDay);
    const clampedEnd = clampDayToMonth(y, m, endDay);
    startDate = `${prevY}-${String(prevM).padStart(2, '0')}-${String(clampedStart).padStart(2, '0')}`;
    endDate = `${y}-${String(m).padStart(2, '0')}-${String(clampedEnd).padStart(2, '0')}`;
  } else {
    const clampedStart = clampDayToMonth(y, m, startDay);
    const clampedEnd = clampDayToMonth(y, m, endDay);
    startDate = `${y}-${String(m).padStart(2, '0')}-${String(clampedStart).padStart(2, '0')}`;
    endDate = `${y}-${String(m).padStart(2, '0')}-${String(clampedEnd).padStart(2, '0')}`;
  }

  return {
    startDate,
    endDate,
    month: targetMonth,
    startDay,
    endDay,
    isCustom: false
  };
}

export function getActivePayrollMonth(orgSettings = {}, refDate = new Date()) {
  const settings = extractPayrollSettings(orgSettings);
  if (settings.periodType === 'custom' && settings.customFrom) {
    return settings.customFrom.slice(0, 7);
  }

  const cairo = getEgyptParts(refDate instanceof Date ? refDate : new Date(refDate));
  const y = cairo.year;
  const m = cairo.month;
  const day = cairo.day;
  const timeStr = cairo.time;

  const { startDay, endDay, endTime } = settings;
  const effectiveEndTime = (!endTime || endTime === '00:00' || endTime === '0:00') ? '23:59' : endTime;
  const isCrossMonth = startDay > endDay || (startDay > 1 && (endDay - startDay) < 20);

  const isPastCutoff = day > endDay || (day === endDay && timeStr >= effectiveEndTime);

  if (isCrossMonth) {
    if (isPastCutoff) {
      let nextY = y;
      let nextM = m + 1;
      if (nextM > 12) {
        nextM = 1;
        nextY = y + 1;
      }
      return `${nextY}-${String(nextM).padStart(2, '0')}`;
    } else {
      return `${y}-${String(m).padStart(2, '0')}`;
    }
  } else {
    if (isPastCutoff) {
      let nextY = y;
      let nextM = m + 1;
      if (nextM > 12) {
        nextM = 1;
        nextY = y + 1;
      }
      return `${nextY}-${String(nextM).padStart(2, '0')}`;
    } else {
      return `${y}-${String(m).padStart(2, '0')}`;
    }
  }
}

export function getPayrollMonthForDate(dateStr, orgSettings = {}) {
  if (!dateStr) return getActivePayrollMonth(orgSettings);
  const cleanDate = String(dateStr).slice(0, 10);
  const [yStr, mStr, dStr] = cleanDate.split('-');
  const y = parseInt(yStr, 10);
  const m = parseInt(mStr, 10);
  const day = parseInt(dStr, 10);

  if (isNaN(y) || isNaN(m) || isNaN(day)) return getActivePayrollMonth(orgSettings);

  const settings = extractPayrollSettings(orgSettings);
  const { startDay, endDay } = settings;
  const isCrossMonth = startDay > endDay || (startDay > 1 && (endDay - startDay) < 20);

  if (isCrossMonth) {
    if (day >= startDay) {
      let nextY = y;
      let nextM = m + 1;
      if (nextM > 12) {
        nextM = 1;
        nextY = y + 1;
      }
      return `${nextY}-${String(nextM).padStart(2, '0')}`;
    } else {
      return `${y}-${String(m).padStart(2, '0')}`;
    }
  } else {
    return `${y}-${String(m).padStart(2, '0')}`;
  }
}

const serverLoansEngine = createLoansEngine({
  getCycleDateRange,
  getPayrollMonthForDate,
  getActivePayrollMonth,
  getNowDate: () => new Date(),
  getTodayStr: () => getEgyptDate()
});

export const {
  isCycleFrozen,
  isAutoPayrollPayment,
  isCycleEnded,
  getEmployeeUnifiedLoans,
  normalizeLoanSchedule,
  applyLoanDeferral,
  applyLoanScheduleUpdate,
  previewManualPaymentAllocation,
  applyManualPaymentToSchedule,
  archiveSettledEmployeeLoans,
  archiveSettledLoansAcrossCollections,
  computeEmployeeLoanDeductionsForPeriod,
  inspectLoansSettlementPreview,
  autoSettlePeriodLoans,
  applySelectedLoanSettlements,
  revertPeriodLoanSettlements,
  buildFreezeLoanSettlementState,
  checkAndAutoSettleExpiredPayrollLoans
} = serverLoansEngine;

/**
 * بدء تشغيل خدمة الشيطان الآلي لتسوية السلف والأقساط دورياً في السيرفر
 */
export function startPayrollLoansSettlementDaemon(STORAGE_KEY, getSettingsFromStorage, saveSettingsToStorage, io) {
  const DAEMON_INTERVAL_MS = 15 * 60 * 1000;
  console.log('⏰ [Payroll Loans Daemon] تم تفعيل شيطان فحص وتسوية السلف والأقساط التلقائي 24/7');
  falconSentinel.registerDaemon('payroll-loans-daemon', DAEMON_INTERVAL_MS);

  // نبض حياة دوري كل 45 ثانية لتأكيد حيوية ونشاط الشيطان لحارس المنظومة (Falcon Sentinel)
  setInterval(() => {
    falconSentinel.daemonHeartbeat('payroll-loans-daemon', DAEMON_INTERVAL_MS);
  }, 45000);

  async function runDaemonCheck() {
    try {
      falconSentinel.daemonHeartbeat('payroll-loans-daemon', DAEMON_INTERVAL_MS);
      const state = await getSettingsFromStorage(STORAGE_KEY);
      if (!state || typeof state !== 'object') return;

      const result = checkAndAutoSettleExpiredPayrollLoans(state);
      if (result.shouldUpdate && result.nextState) {
        console.log(`💰 [Payroll Loans Daemon] تم رصد دورة منتهية! جاري الخصم التلقائي لـ ${result.settledCount} سلفة/قسط بإجمالي ${result.totalAmountCollected} ج.م...`);
        await saveSettingsToStorage(STORAGE_KEY, result.nextState, 'payroll-daemon');

        if (io) {
          io.emit('payroll:loans_auto_settled', {
            settledCount: result.settledCount,
            totalAmountCollected: result.totalAmountCollected,
            settledMonths: result.settledMonths || [],
            settledAt: new Date().toISOString()
          });
        }
        console.log('✅ [Payroll Loans Daemon] تم حفظ وتحديث حالة السلف والأقساط وبثها لجميع الأجهزة بنجاح.');
      }
    } catch (err) {
      console.error('❌ [Payroll Loans Daemon Error]:', err.message);
    }
  }

  // 1. تشغيل فحص أولي بعد 8 ثوانٍ من إقلاع السيرفر
  setTimeout(() => {
    runDaemonCheck();
  }, 8000);

  // 2. تكرار الفحص التلقائي كل 15 دقيقة بشكل دائم
  setInterval(() => {
    runDaemonCheck();
  }, DAEMON_INTERVAL_MS);
}
