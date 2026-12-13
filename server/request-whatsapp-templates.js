/**
 * server/request-whatsapp-templates.js
 * وحدة القوالب والتصنيفات المشتركة لطلبات الموظفين على الخادم (Self-contained for Docker)
 */

export const SERVER_REQUEST_TYPE_GROUPS = [
  {
    id: 'leaves',
    title: 'الإجازات والراحات',
    types: ['leave', 'annual_leave', 'sick_leave', 'emergency_leave', 'unpaid_leave', 'long_leave', 'weekly_rest', 'leave_comp_off', 'comp_off_grant', 'marriage', 'maternity', 'paternity', 'bereavement']
  },
  {
    id: 'permissions',
    title: 'الأذونات والخروج',
    types: ['permission', 'early_exit']
  },
  {
    id: 'financial_loans',
    title: 'السلف والأدوية الآجل',
    types: ['loan', 'meds']
  },
  {
    id: 'shifts_roster',
    title: 'الورديات والجدول الشهري',
    types: ['swap', 'shift_adjustment', 'schedule_deviation', 'roster_edit']
  },
  {
    id: 'attendance_biometrics',
    title: 'البصمة والحضور والإضافي',
    types: ['manual_punch', 'missed_punch', 'punch_correction', 'forgotten_break', 'overtime', 'fixed_day_hours_approval', 'biometric_verification', 'biometric_registration', 'biometric_reset', 'device_punch_mapping']
  },
  {
    id: 'penalties_rewards',
    title: 'الجزاءات والتظلمات والمكافآت',
    types: ['penalty_objection', 'disciplinary_penalty', 'late_penalty', 'bonus', 'adjustment']
  },
  {
    id: 'resignations',
    title: 'الاستقالات وإنهاء الخدمة',
    types: ['resignation', 'withdraw']
  },
  {
    id: 'admin_operations',
    title: 'الإدارة والطوارئ والمالية والتوظيف',
    types: ['emergency_cover', 'secondment', 'branch_transfer', 'recruitment_need', 'recruitment', 'expense', 'income', 'profile_update', 'eval_edit_request', 'evaluation_response', 'mobile_permission_unlock', 'complaint', 'general']
  }
];

export const SERVER_ALL_REQUEST_TYPE_KEYS = SERVER_REQUEST_TYPE_GROUPS.flatMap((g) => g.types);

export const SERVER_TYPE_LABELS = {
  leave: '🏖️ طلب إجازة',
  annual_leave: '☀️ طلب إجازة سنوية اعتيادية',
  sick_leave: '🩺 طلب إجازة مرضية',
  emergency_leave: '⚠️ طلب إجازة عارضة / طارئة',
  unpaid_leave: '⏳ طلب إجازة بدون راتب',
  long_leave: '🗓️ طلب إجازة طويلة / ممتدة',
  weekly_rest: '🛋️ طلب راحة أسبوعية',
  leave_comp_off: '🔄 طلب إجازة بدل راحة',
  comp_off_grant: '➕ احتساب رصيد بدل راحة',
  marriage: '💍 إجازة زواج',
  maternity: '👶 إجازة وضع / رعاية',
  paternity: '🍼 إجازة أبوة / رعاية مولود',
  bereavement: '🖤 إجازة وفاة',
  permission: '⏰ طلب إذن / استئذان',
  early_exit: '🚪 طلب إذن خروج مبكر',
  loan: '💳 طلب سلفة مالية نقدية',
  meds: '💊 طلب مشتريات أدوية آجل',
  swap: '🔄 طلب تبديل وردية',
  shift_adjustment: '🕒 طلب تعديل موعد شيفت',
  schedule_deviation: '⚠️ طلب اعتماد عدم الالتزام بالجدول',
  roster_edit: '📅 طلب تعديل الجدول الشهري',
  manual_punch: '🖐️ طلب تسجيل بصمة يدوية',
  missed_punch: '🕒 طلب توثيق بصمة منسية',
  punch_correction: '✏️ طلب تعديل / تصحيح بصمة',
  forgotten_break: '☕ طلب تأكيد نسيان بصمة بريك',
  overtime: '⭐ طلب اعتماد ساعات إضافية',
  fixed_day_hours_approval: '⏳ اعتماد نقص ساعات يوم (راتب ثابت)',
  biometric_verification: '📸 طلب اعتماد بصمة بالصورة',
  biometric_registration: '🧬 طلب تسجيل بصمة ذكية جديدة',
  biometric_reset: '🔁 طلب إعادة ضبط ومسح البصمة',
  device_punch_mapping: '📟 طلب ربط وتعديل بصمة جهاز البصمة',
  penalty_objection: '✋ تظلم واعتراض على جزاء',
  disciplinary_penalty: '⚖️ مقترح جزاء / مخالفة تأديبية',
  late_penalty: '⚠️ جزاء لائحي / تأخير وخروج مبكر',
  bonus: '🎁 طلب إضافة مكافأة مالية',
  adjustment: '📝 تعديل إداري / مالي',
  resignation: '🚪 طلب استقالة',
  withdraw: '↩️ طلب تراجع عن استقالة',
  emergency_cover: '🚨 طلب تغطية طوارئ للفرع',
  secondment: '✈️ طلب انتداب / تغطية مؤقتة',
  branch_transfer: '🔁 طلب نقل بين الفروع',
  recruitment_need: '👥 طلب احتياج توظيف للفرع',
  recruitment: '💼 طلب توظيف متقدم جديد',
  expense: '📑 اعتماد فاتورة / مصروف فرع',
  income: '💵 اعتماد إيراد مالي',
  profile_update: '👤 طلب تحديث بيانات شخصية',
  eval_edit_request: '⭐ طلب مراجعة تقييم الأداء',
  evaluation_response: '📊 رد / تحفظ الموظف على التقييم',
  mobile_permission_unlock: '🔑 طلب إتاحة صلاحية تطبيق الأندرويد',
  complaint: '📋 شكوى / مقترح للإدارة',
  general: '📌 طلب إداري عام'
};

export const SERVER_DEFAULT_MASTER_TEMPLATE = `📩 *طلب جديد بانتظار قرار الإدارة العليا*
🔖 كود المرجع السريع: *#{كود_الطلب}*
━━━━━━━━━━━━━━━━━━━━━
🏷️ *نوع الطلب:* {نوع_الطلب}
👤 *الموظف:* {اسم_الموظف} (كود: {كود_الموظف})
💼 *الوظيفة:* {المسمى_الوظيفي}
🏢 *الفرع:* {الفرع}
🕒 *وقت التقديم:* {تاريخ_التقديم}
{رأي_مدير_الفرع}
━━━━━━━━━━━━━━━━━━━━━
📋 *التفاصيل الكاملة للطلب:*
{تفاصيل_الطلب}
{السبب}
{السياق_الذكي}
━━━━━━━━━━━━━━━━━━━━━
{أزرار_القرار}
🏢 *{اسم_المؤسسة}*`;

export function normalizeServerRequestTypeKey(reqOrType) {
  const obj = typeof reqOrType === 'object' && reqOrType !== null ? reqOrType : null;
  const rawType = String(obj ? (obj.type || obj.requestType || '') : (reqOrType || '')).trim().toLowerCase();
  const leaveType = String(obj?.leaveType || '').trim().toLowerCase();

  if (['leave', 'leave_request'].includes(rawType)) {
    if (leaveType === 'annual') return 'annual_leave';
    if (leaveType === 'sick') return 'sick_leave';
    if (leaveType === 'casual' || leaveType === 'emergency') return 'emergency_leave';
    if (leaveType === 'unpaid') return 'unpaid_leave';
    if (leaveType === 'comp_off' || leaveType === 'compoff') return 'leave_comp_off';
    if (leaveType === 'weekly_rest' || leaveType === 'weeklyrest') return 'weekly_rest';
    if (['marriage', 'maternity', 'paternity', 'bereavement'].includes(leaveType)) return leaveType;
    return 'leave';
  }
  if (rawType === 'annual' || rawType === 'annual_leave') return 'annual_leave';
  if (rawType === 'sick' || rawType === 'sick_leave') return 'sick_leave';
  if (rawType === 'casual' || rawType === 'casual_leave' || rawType === 'emergency_leave') return 'emergency_leave';
  if (rawType === 'unpaid' || rawType === 'unpaid_leave') return 'unpaid_leave';
  if (rawType === 'comp_off' || rawType === 'compoff' || rawType === 'leave_comp_off') return 'leave_comp_off';
  if (rawType === 'weekly_rest' || rawType === 'weeklyrest') return 'weekly_rest';
  if (rawType === 'paternity') return 'paternity';
  if (['permission', 'permission_request', 'late_permission', 'إذن'].includes(rawType)) return 'permission';
  if (['early_leave', 'early_exit'].includes(rawType)) return 'early_exit';
  if (['loan', 'advance', 'سلفة'].includes(rawType)) {
    const lType = String(obj?.loanType || '').trim().toLowerCase();
    return lType === 'medicine' ? 'meds' : 'loan';
  }
  if (['meds', 'credit_medicine', 'أدوية'].includes(rawType)) return 'meds';
  if (['swap', 'shift_swap', 'shift_edit', 'تبديل'].includes(rawType)) return 'swap';
  if (['shift_adjustment', 'تعديل شيفت'].includes(rawType)) return 'shift_adjustment';
  if (['schedule_deviation', 'deviation', 'عدم الالتزام بالجدول'].includes(rawType)) return 'schedule_deviation';
  if (['roster', 'roster_update', 'roster_edit', 'roster_edit_request', 'schedule_edit', 'assign_roster'].includes(rawType)) return 'roster_edit';
  if (['manual_punch', 'branch_punch_edit'].includes(rawType)) return 'manual_punch';
  if (['missed_punch', 'punch_edit'].includes(rawType)) return 'missed_punch';
  if (rawType === 'punch_correction') return 'punch_correction';
  if (['forgotten_break', 'break_forgotten', 'break_confirmation', 'نسيان بصمة بريك'].includes(rawType)) return 'forgotten_break';
  if (['overtime', 'overtime_request', 'extra_hours', 'طلب اضافي', 'إضافي'].includes(rawType)) return 'overtime';
  if (['fixed_day_hours_approval', 'fixed_day_hours', 'fixed_hours_approval', 'اعتماد نقص ساعات يوم'].includes(rawType)) return 'fixed_day_hours_approval';
  if (['biometric_verification', 'attendance_punch', 'تأكيد بصمة الوجه', 'تأكيد بصمة اليد'].includes(rawType)) return 'biometric_verification';
  if (['biometric_registration', 'biometric_self_registration'].includes(rawType)) return 'biometric_registration';
  if (rawType === 'biometric_reset') return 'biometric_reset';
  if (['device_punch_mapping', 'تعديل بصمه جهاز البصمه', 'تعديل بصمة جهاز البصمة', 'device_punch_edit'].includes(rawType)) return 'device_punch_mapping';
  if (['penalty_objection', 'objection', 'penalty_appeal', 'تظلم'].includes(rawType)) return 'penalty_objection';
  if (['late_penalty', 'penalty', 'early_exit_penalty', 'absence_penalty'].includes(rawType)) return 'late_penalty';
  if (['disciplinary_penalty', 'violation'].includes(rawType) || rawType.startsWith('disc_')) return 'disciplinary_penalty';
  if (['bonus', 'reward', 'مكافأة'].includes(rawType)) return 'bonus';
  if (['resignation', 'resignation_request', 'استقالة'].includes(rawType)) return 'resignation';
  if (['withdraw', 'resignation_withdraw', 'تراجع'].includes(rawType)) return 'withdraw';
  if (['emergency_cover', 'طلب تغطية طوارئ'].includes(rawType)) return 'emergency_cover';
  if (['secondment', 'انتداب'].includes(rawType)) return 'secondment';
  if (['branch_transfer', 'transfer', 'نقل'].includes(rawType)) return 'branch_transfer';
  if (['recruitment_need', 'staff_recruitment_request', 'طلب احتياج توظيف'].includes(rawType)) return 'recruitment_need';
  if (['recruitment', 'recruitment_application', 'job_application'].includes(rawType)) return 'recruitment';
  if (['expense', 'financial_expense', 'invoice', 'financial', 'financial_alert'].includes(rawType)) return 'expense';
  if (['income', 'financial_income'].includes(rawType)) return 'income';
  if (['profile_update', 'profile_edit', 'profile_update_request'].includes(rawType) || rawType.includes('profile')) return 'profile_update';
  if (['evaluation_response', 'eval_response'].includes(rawType)) return 'evaluation_response';
  if (['eval_edit_request', 'evaluation', 'emp_evaluation', 'manager_eval'].includes(rawType)) return 'eval_edit_request';
  if (['mobile_permission_unlock', 'permission_unlock', 'mobile_unlock', 'unlock_permission', 'طلب إتاحة صلاحية'].includes(rawType)) return 'mobile_permission_unlock';
  if (['complaint', 'grievance', 'شكوى'].includes(rawType)) return 'complaint';

  return SERVER_TYPE_LABELS[rawType] ? rawType : 'general';
}

export function getGroupIdForRequestType(typeKey) {
  const norm = normalizeServerRequestTypeKey(typeKey);
  const found = SERVER_REQUEST_TYPE_GROUPS.find((g) => g.types.includes(norm));
  return found ? found.id : 'admin_operations';
}

export function sanitizePhoneEgypt(raw) {
  if (!raw) return '';
  let c = String(raw).replace(/\D/g, '');
  if (c.startsWith('00')) c = c.replace(/^00+/, '');
  if (c.startsWith('01') && c.length === 11) c = '2' + c;
  else if (c.startsWith('1') && c.length === 10) c = '20' + c;
  return c;
}

export function getDefaultServerWhatsAppRequestsConfig() {
  const enabledTypes = {};
  for (const k of SERVER_ALL_REQUEST_TYPE_KEYS) enabledTypes[k] = true;

  return {
    enabled: false,
    waitForBranchManagerOnDualApproval: true,
    sendImmediatelyIfBranchHasNoManager: true,
    deferSwapUntilPeerApproved: true,
    recipients: [],
    typeSelectionMode: 'all',
    enabledTypes,
    quietHours: {
      enabled: false,
      start: '01:00',
      end: '08:00',
      urgentBypassTypes: ['emergency_cover', 'resignation', 'biometric_verification', 'disciplinary_penalty']
    },
    interactiveControl: {
      enabled: true,
      enableQuoteAndCodeReply: true,
      enableMagicActionLinks: true,
      enablePollWidget: false,
      requirePinOnMagicLink: false,
      pinHighRiskThreshold: 2000,
      magicLinkPin: '',
      tokenTtlHours: 72,
      notifyOtherRecipientsOnDecision: true,
      autoConfirmToApprover: true
    },
    templates: {
      default: SERVER_DEFAULT_MASTER_TEMPLATE,
      byType: {}
    },
    configRevision: 1,
    updatedAt: new Date(0).toISOString()
  };
}

export function normalizeServerWhatsAppRequestsConfig(raw) {
  const def = getDefaultServerWhatsAppRequestsConfig();
  if (!raw || typeof raw !== 'object') return def;

  const cleanRecipients = Array.isArray(raw.recipients)
    ? raw.recipients
      .filter((r) => r && typeof r === 'object')
      .map((r, idx) => ({
        id: r.id || `rcp_${idx}_${Date.now()}`,
        phone: sanitizePhoneEgypt(r.phone || ''),
        label: String(r.label || 'مسؤول الإدارة').trim(),
        role: String(r.role || 'owner').trim(),
        canDecide: r.canDecide !== false,
        enabled: r.enabled !== false,
        allowedCategories: Array.isArray(r.allowedCategories) && r.allowedCategories.length > 0 ? r.allowedCategories : ['all']
      }))
      .filter((r) => r.phone.length >= 9)
    : def.recipients;

  // إزالة تكرار الأرقام مع الإبقاء على أحدث تعريف
  const dedupMap = new Map();
  for (const r of cleanRecipients) {
    dedupMap.set(r.phone, r);
  }

  return {
    ...def,
    ...raw,
    recipients: Array.from(dedupMap.values()),
    enabledTypes: {
      ...def.enabledTypes,
      ...(raw.enabledTypes && typeof raw.enabledTypes === 'object' ? raw.enabledTypes : {})
    },
    quietHours: {
      ...def.quietHours,
      ...(raw.quietHours && typeof raw.quietHours === 'object' ? raw.quietHours : {}),
      urgentBypassTypes: Array.isArray(raw.quietHours?.urgentBypassTypes)
        ? raw.quietHours.urgentBypassTypes
        : def.quietHours.urgentBypassTypes
    },
    interactiveControl: {
      ...def.interactiveControl,
      ...(raw.interactiveControl && typeof raw.interactiveControl === 'object' ? raw.interactiveControl : {})
    },
    templates: {
      default: raw.templates?.default || def.templates.default,
      byType: {
        ...(raw.templates?.byType && typeof raw.templates.byType === 'object' ? raw.templates.byType : {})
      }
    },
    configRevision: Number(raw.configRevision) || 1
  };
}
