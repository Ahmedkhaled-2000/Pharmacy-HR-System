/**
 * loansEngine.js
 * المحرك المركزي الموحد لإدارة واحتساب وتسوية السلف والأقساط الشهرية في الواجهة
 * يعتمد بالكامل على النواة المشتركة (server/loans-settlement-core.js) لضمان تطابق 100% مع السيرفر
 */

import { getCycleDateRange, getPayrollMonthForDate, getActivePayrollMonth } from './periodEngine.js';
import { getRealDate, getRealTodayStr } from './timeEngine.js';
import { createLoansEngine, getMonthDiff, addMonthsToMonthStr } from '../../server/loans-settlement-core.js';

export { getMonthDiff, addMonthsToMonthStr };

const clientLoansEngine = createLoansEngine({
  getCycleDateRange,
  getPayrollMonthForDate,
  getActivePayrollMonth,
  getNowDate: () => getRealDate(),
  getTodayStr: () => getRealTodayStr()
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
} = clientLoansEngine;
