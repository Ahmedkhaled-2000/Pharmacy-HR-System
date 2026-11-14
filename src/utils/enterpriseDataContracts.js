/**
 * enterpriseDataContracts.js
 * 🏛️ درع التحقق من العقود وسلامة البيانات المؤسسية (Enterprise Data Contracts & Validation Shield)
 * 
 * المرجع المركزي لتدقيق وتطهير البيانات المتداولة بين الواجهات والخلفية:
 * 1. تطهير مدخلات الموظفين ومنع الرواتب السالبة والقيم غير الرقمية.
 * 2. التحقق من صيغ الورديات وتوقيتات البصمات ومنع التداخل غير المنطقي.
 * 3. تطهير طلبات الإجازات وحساب الأيام الشاملة حتمياً.
 * 4. تدريع كائن الحالة العام (State Sanitization) وضمان عدم وجود مصفوفات null أو undefined.
 */

import { calculateInclusiveLeaveDays } from './universalCalculationKernel.js';

/**
 * نتيجة فحص العقد
 * @typedef {Object} ValidationResult
 * @property {boolean} isValid - هل الكائن صالح للاستخدام
 * @property {string[]} errors - قائمة الأخطاء المكتشفة
 * @property {Object} sanitized - الكائن المطهر الجاهز للحفظ والاستخدام
 */

/**
 * 👤 تطهير وتدقيق كائن الموظف (Employee Contract)
 * @param {Object} employee 
 * @returns {ValidationResult}
 */
export function validateEmployeePayload(employee) {
  const errors = [];
  if (!employee || typeof employee !== 'object') {
    return { isValid: false, errors: ['كائن الموظف فارغ أو غير معرف'], sanitized: null };
  }

  const sanitized = { ...employee };

  // 1. المعرف والاسم
  sanitized.id = String(sanitized.id || sanitized._id || sanitized.code || '').trim();
  if (!sanitized.id) {
    errors.push('معرف الموظف (ID) إلزامي ولا يمكن أن يكون فارغاً');
  }

  sanitized.name = String(sanitized.name || '').trim();
  if (!sanitized.name) {
    errors.push('اسم الموظف إلزامي');
  }

  // 2. الراتب والأجور
  sanitized.baseSalary = Math.max(0, Number(sanitized.baseSalary || sanitized.salary || 0));
  if (isNaN(sanitized.baseSalary)) sanitized.baseSalary = 0;

  sanitized.hourlyRate = Math.max(0, Number(sanitized.hourlyRate || sanitized.hourlyWage || 0));
  if (isNaN(sanitized.hourlyRate)) sanitized.hourlyRate = 0;

  sanitized.dailyAllowance = Math.max(0, Number(sanitized.dailyAllowance || sanitized.attendanceAllowance || 0));
  if (isNaN(sanitized.dailyAllowance)) sanitized.dailyAllowance = 0;

  // 3. الفرع والوظيفة
  sanitized.branchId = sanitized.branchId != null ? String(sanitized.branchId).trim() : '';
  sanitized.jobTitle = String(sanitized.jobTitle || sanitized.role || 'موظف').trim();
  sanitized.status = sanitized.status || 'active';

  return {
    isValid: errors.length === 0,
    errors,
    sanitized
  };
}

/**
 * ⏱️ تطهير وتدقيق كائن الوردية (Shift Contract)
 * @param {Object} shift 
 * @returns {ValidationResult}
 */
export function validateShiftPayload(shift) {
  const errors = [];
  if (!shift || typeof shift !== 'object') {
    return { isValid: false, errors: ['كائن الوردية فارغ أو غير معرف'], sanitized: null };
  }

  const sanitized = { ...shift };

  // 1. المعرف والموظف
  sanitized.employeeId = String(sanitized.employeeId || sanitized.empId || sanitized.employee_id || '').trim();
  if (!sanitized.employeeId) {
    errors.push('معرف الموظف المرتبط بالوردية مفقود');
  }

  // 2. التاريخ
  sanitized.date = String(sanitized.date || sanitized.shiftDate || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(sanitized.date)) {
    errors.push('تاريخ الوردية غير صالح (الصيغة المطلوبة: YYYY-MM-DD)');
  }

  // 3. أوقات الدخول والخروج
  const timeRegex = /^([01]\d|2[0-3]):[0-5]\d$/;
  if (sanitized.startTime && !timeRegex.test(sanitized.startTime.slice(0, 5))) {
    errors.push('توقيت الدخول غير صالح (الصيغة المطلوبة: HH:MM)');
  }
  if (sanitized.endTime && !timeRegex.test(sanitized.endTime.slice(0, 5))) {
    errors.push('توقيت الخروج غير صالح (الصيغة المطلوبة: HH:MM)');
  }

  sanitized.branchId = sanitized.branchId != null ? String(sanitized.branchId).trim() : '';
  sanitized.breakHours = Math.max(0, Number(sanitized.breakHours || 0));
  if (isNaN(sanitized.breakHours)) sanitized.breakHours = 0;

  return {
    isValid: errors.length === 0,
    errors,
    sanitized
  };
}

/**
 * 📅 تطهير وتدقيق كائن طلب الإجازة (Leave Request Contract)
 * @param {Object} request 
 * @returns {ValidationResult}
 */
export function validateLeaveRequestPayload(request) {
  const errors = [];
  if (!request || typeof request !== 'object') {
    return { isValid: false, errors: ['طلب الإجازة فارغ أو غير معرف'], sanitized: null };
  }

  const sanitized = { ...request };

  sanitized.employeeId = String(sanitized.employeeId || sanitized.empId || '').trim();
  if (!sanitized.employeeId) {
    errors.push('معرف الموظف إلزامي لطلب الإجازة');
  }

  sanitized.startDate = String(sanitized.startDate || sanitized.start_date || sanitized.date || '').slice(0, 10);
  sanitized.endDate = String(sanitized.endDate || sanitized.end_date || sanitized.startDate || '').slice(0, 10);

  if (!/^\d{4}-\d{2}-\d{2}$/.test(sanitized.startDate)) {
    errors.push('تاريخ بدء الإجازة غير صالح (الصيغة: YYYY-MM-DD)');
  }

  // الحساب الشامل الحتمي للأيام (من 5 إلى 6 = يومان)
  sanitized.daysCount = calculateInclusiveLeaveDays(sanitized.startDate, sanitized.endDate);

  sanitized.leaveType = sanitized.leaveType || sanitized.type || 'regular';
  sanitized.status = sanitized.status || 'pending';

  return {
    isValid: errors.length === 0,
    errors,
    sanitized
  };
}

/**
 * 💵 تطهير وتدقيق كائن السلفة (Loan Contract)
 * @param {Object} loan 
 * @returns {ValidationResult}
 */
export function validateLoanPayload(loan) {
  const errors = [];
  if (!loan || typeof loan !== 'object') {
    return { isValid: false, errors: ['كائن السلفة فارغ أو غير معرف'], sanitized: null };
  }

  const sanitized = { ...loan };

  sanitized.employeeId = String(sanitized.employeeId || sanitized.empId || '').trim();
  if (!sanitized.employeeId) {
    errors.push('معرف الموظف المرتبط بالسلفة مفقود');
  }

  sanitized.amount = Math.max(0, Number(sanitized.amount || sanitized.totalAmount || 0));
  if (sanitized.amount <= 0) {
    errors.push('قيمة السلفة يجب أن تكون أكبر من الصفر');
  }

  sanitized.monthlyInstallment = Math.max(0, Number(sanitized.monthlyInstallment || sanitized.installment || sanitized.amount));
  sanitized.status = sanitized.status || 'active';

  return {
    isValid: errors.length === 0,
    errors,
    sanitized
  };
}

/**
 * 🛡️ تطهير شجرة الحالة الكاملة للمنظومة (Monolithic State Sanitizer)
 * يضمن وجود المصفوفات الحيوية دائماً ويمنع انهيار الشاشات عند استدعاء .filter أو .map على قيم null
 * 
 * @param {Object} state 
 * @returns {Object} الحالة المطهرة والمحصنة
 */
export function sanitizeStatePayload(state) {
  if (!state || typeof state !== 'object') {
    state = {};
  }

  const arrayFields = [
    'employees', 'shifts', 'requests', 'branches', 'loans', 'advances',
    'permissions', 'employeePermissions', 'secondments', 'penalties',
    'bylaws', 'deductions', 'adjustments', 'evaluations', 'notifications'
  ];

  const sanitizedState = { ...state };

  for (const field of arrayFields) {
    if (!Array.isArray(sanitizedState[field])) {
      sanitizedState[field] = [];
    }
  }

  if (!sanitizedState.orgSettings || typeof sanitizedState.orgSettings !== 'object') {
    sanitizedState.orgSettings = {};
  }

  return sanitizedState;
}

export const EnterpriseDataContracts = {
  validateEmployeePayload,
  validateShiftPayload,
  validateLeaveRequestPayload,
  validateLoanPayload,
  sanitizeStatePayload
};

export default EnterpriseDataContracts;
