/**
 * src/utils/whatsappRequestTemplates.js
 * كتالوج أنواع الطلبات الشامل، القوالب الاحترافية، محرك المعاينة الحية، والإعدادات الافتراضية
 * لتبويب «الطلبات» في مركز الواتساب بالإدارة العليا.
 */

import { fmt, getEmpDisplayName } from './formatters.js';

export const REQUEST_TYPE_GROUPS = [
  {
    id: 'leaves',
    title: 'الإجازات والراحات',
    icon: '🏖️',
    description: 'جميع أنواع الإجازات الاعتيادية والمرضية والعارضة وبدل الراحة',
    types: [
      { key: 'leave', label: 'طلب إجازة (عام)', icon: '🏖️' },
      { key: 'annual_leave', label: 'إجازة سنوية اعتيادية', icon: '☀️' },
      { key: 'sick_leave', label: 'إجازة مرضية', icon: '🩺' },
      { key: 'emergency_leave', label: 'إجازة عارضة / طارئة', icon: '⚠️' },
      { key: 'unpaid_leave', label: 'إجازة بدون راتب', icon: '⏳' },
      { key: 'long_leave', label: 'إجازة طويلة / ممتدة', icon: '🗓️' },
      { key: 'weekly_rest', label: 'راحة أسبوعية', icon: '🛋️' },
      { key: 'leave_comp_off', label: 'إجازة بدل راحة', icon: '🔄' },
      { key: 'comp_off_grant', label: 'احتساب رصيد بدل راحة', icon: '➕' },
      { key: 'marriage', label: 'إجازة زواج', icon: '💍' },
      { key: 'maternity', label: 'إجازة وضع / رعاية', icon: '👶' },
      { key: 'paternity', label: 'إجازة أبوة / رعاية مولود', icon: '🍼' },
      { key: 'bereavement', label: 'إجازة وفاة', icon: '🖤' }
    ]
  },
  {
    id: 'permissions',
    title: 'الأذونات والخروج',
    icon: '⏰',
    description: 'أذونات التأخير والاستئذان الشخصي والخروج المبكر',
    types: [
      { key: 'permission', label: 'طلب إذن / استئذان', icon: '⏰' },
      { key: 'early_exit', label: 'إذن خروج مبكر', icon: '🚪' }
    ]
  },
  {
    id: 'financial_loans',
    title: 'السلف والأدوية الآجل',
    icon: '💳',
    description: 'طلبات السلف النقدية ومشتريات الأدوية بالآجل من الفروع',
    types: [
      { key: 'loan', label: 'طلب سلفة مالية نقدية', icon: '💳' },
      { key: 'meds', label: 'طلب مشتريات أدوية آجل', icon: '💊' }
    ]
  },
  {
    id: 'shifts_roster',
    title: 'الورديات والجدول الشهري',
    icon: '🔄',
    description: 'تبديل الورديات، تعديل الشيفتات، عدم الالتزام، والجدول الشهري',
    types: [
      { key: 'swap', label: 'طلب تبديل وردية', icon: '🔄' },
      { key: 'shift_adjustment', label: 'طلب تعديل موعد شيفت', icon: '🕒' },
      { key: 'schedule_deviation', label: 'عدم الالتزام بموعد الجدول', icon: '⚠️' },
      { key: 'roster_edit', label: 'طلب تعديل الجدول الشهري', icon: '📅' }
    ]
  },
  {
    id: 'attendance_biometrics',
    title: 'البصمة والحضور والإضافي',
    icon: '📸',
    description: 'البصمات اليدوية، نسيان البريك، الإضافي، واعتماد بصمة الوجه/اليد',
    types: [
      { key: 'manual_punch', label: 'تسجيل بصمة يدوية', icon: '🖐️' },
      { key: 'missed_punch', label: 'توثيق بصمة منسية (تطبيق الموظف)', icon: '🕒' },
      { key: 'punch_correction', label: 'تعديل / تصحيح بصمة مسجلة', icon: '✏️' },
      { key: 'forgotten_break', label: 'تأكيد نسيان بصمة بريك', icon: '☕' },
      { key: 'overtime', label: 'اعتماد ساعات عمل إضافية', icon: '⭐' },
      { key: 'biometric_verification', label: 'اعتماد حضور/انصراف بالصورة', icon: '📸' },
      { key: 'biometric_registration', label: 'تسجيل بصمة ذكية جديدة', icon: '🧬' },
      { key: 'biometric_reset', label: 'إعادة ضبط ومسح البصمة', icon: '🔁' },
      { key: 'device_punch_mapping', label: 'تعديل وربط بصمة جهاز البصمة', icon: '📟' }
    ]
  },
  {
    id: 'penalties_rewards',
    title: 'الجزاءات والتظلمات والمكافآت',
    icon: '⚖️',
    description: 'تظلمات التأخير، مقترحات الجزاءات التأديبية، المخالفات اللائحية، والمكافآت',
    types: [
      { key: 'penalty_objection', label: 'تظلم واعتراض على جزاء', icon: '✋' },
      { key: 'disciplinary_penalty', label: 'مقترح جزاء / مخالفة تأديبية', icon: '⚖️' },
      { key: 'late_penalty', label: 'جزاء لائحي / تأخير وخروج مبكر', icon: '⚠️' },
      { key: 'bonus', label: 'طلب إضافة مكافأة مالية', icon: '🎁' },
      { key: 'adjustment', label: 'تعديل إداري / مالي', icon: '📝' }
    ]
  },
  {
    id: 'resignations',
    title: 'الاستقالات وإنهاء الخدمة',
    icon: '🚪',
    description: 'طلبات الاستقالة الرسمية وطلبات التراجع عن الاستقالة',
    types: [
      { key: 'resignation', label: 'طلب استقالة', icon: '🚪' },
      { key: 'withdraw', label: 'طلب تراجع عن استقالة', icon: '↩️' }
    ]
  },
  {
    id: 'admin_operations',
    title: 'الإدارة والطوارئ والمالية والتوظيف',
    icon: '🏢',
    description: 'تغطية الطوارئ، الانتداب والنقل، احتياجات التوظيف، فواتير الفروع، والتقييمات والشكاوى',
    types: [
      { key: 'emergency_cover', label: 'طلب تغطية طوارئ لفرع', icon: '🚨' },
      { key: 'secondment', label: 'طلب انتداب / تغطية مؤقتة', icon: '✈️' },
      { key: 'branch_transfer', label: 'طلب نقل بين الفروع', icon: '🔁' },
      { key: 'recruitment_need', label: 'طلب احتياج توظيف للفرع', icon: '👥' },
      { key: 'recruitment', label: 'طلب توظيف متقدم جديد', icon: '💼' },
      { key: 'expense', label: 'اعتماد فاتورة / مصروف فرع', icon: '📑' },
      { key: 'income', label: 'اعتماد إيراد مالي', icon: '💵' },
      { key: 'profile_update', label: 'طلب تحديث بيانات شخصية', icon: '👤' },
      { key: 'eval_edit_request', label: 'طلب مراجعة تقييم الأداء', icon: '⭐' },
      { key: 'evaluation_response', label: 'رد / تحفظ الموظف على التقييم', icon: '📊' },
      { key: 'complaint', label: 'شكوى / مقترح للإدارة', icon: '📋' },
      { key: 'general', label: 'طلبات إدارية عامة أخرى', icon: '📌' }
    ]
  }
];

export const ALL_REQUEST_TYPE_KEYS = REQUEST_TYPE_GROUPS.flatMap((g) => g.types.map((t) => t.key));

export const REQUEST_TYPE_META_MAP = REQUEST_TYPE_GROUPS.reduce((acc, group) => {
  for (const t of group.types) {
    acc[t.key] = { ...t, groupId: group.id, groupTitle: group.title };
  }
  return acc;
}, {});

/**
 * توحيد مفتاح نوع الطلب من أي مسمى وارد في المنظومة إلى المفتاح القياسي
 */
export function normalizeWhatsAppRequestTypeKey(reqOrType) {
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
    if (leaveType === 'marriage' || leaveType === 'maternity' || leaveType === 'paternity' || leaveType === 'bereavement') return leaveType;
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
  if (['complaint', 'grievance', 'شكوى'].includes(rawType)) return 'complaint';

  return REQUEST_TYPE_META_MAP[rawType] ? rawType : 'general';
}

export const DEFAULT_MASTER_REQUEST_TEMPLATE = `📩 *طلب جديد بانتظار قرار الإدارة العليا*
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

export const TEMPLATE_VARIABLES = [
  { token: '{كود_الطلب}', label: 'كود المرجع السريع (#1042)' },
  { token: '{نوع_الطلب}', label: 'نوع الطلب بالعربية' },
  { token: '{اسم_الموظف}', label: 'اسم الموظف' },
  { token: '{كود_الموظف}', label: 'كود الموظف' },
  { token: '{المسمى_الوظيفي}', label: 'المسمى الوظيفي' },
  { token: '{الفرع}', label: 'اسم الفرع' },
  { token: '{تاريخ_التقديم}', label: 'تاريخ ووقت التقديم' },
  { token: '{التاريخ}', label: 'تاريخ الطلب / البداية' },
  { token: '{المدة}', label: 'المدة / الأيام / الساعات' },
  { token: '{المبلغ}', label: 'المبلغ (ج.م)' },
  { token: '{تفاصيل_الطلب}', label: 'كتلة التفاصيل الكاملة تلقائياً' },
  { token: '{السبب}', label: 'سبب الطلب / الملاحظات' },
  { token: '{رأي_مدير_الفرع}', label: 'حالة ورأي مدير الفرع' },
  { token: '{السياق_الذكي}', label: 'رصيد الإجازات / السلف القائمة' },
  { token: '{أزرار_القرار}', label: 'تعليمات الرد وروابط القبول/الرفض' },
  { token: '{اسم_المؤسسة}', label: 'اسم المؤسسة' }
];

export function buildDefaultEnabledTypesMap() {
  const map = {};
  for (const key of ALL_REQUEST_TYPE_KEYS) {
    map[key] = true;
  }
  return map;
}

export function getDefaultWhatsAppRequestsConfig() {
  return {
    enabled: false,
    waitForBranchManagerOnDualApproval: true,
    sendImmediatelyIfBranchHasNoManager: true,
    deferSwapUntilPeerApproved: true,
    recipients: [],
    typeSelectionMode: 'all',
    enabledTypes: buildDefaultEnabledTypesMap(),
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
      default: DEFAULT_MASTER_REQUEST_TEMPLATE,
      byType: {}
    },
    configRevision: 1,
    updatedAt: new Date(0).toISOString()
  };
}

/**
 * دمج إعدادات طلبات الواتساب مع الافتراضيات دون المساس بالمصفوفات المعدلة صراحةً
 */
export function mergeWithDefaultWhatsAppRequestsConfig(rawConfig) {
  const def = getDefaultWhatsAppRequestsConfig();
  if (!rawConfig || typeof rawConfig !== 'object') return def;

  return {
    ...def,
    ...rawConfig,
    recipients: Array.isArray(rawConfig.recipients) ? rawConfig.recipients : def.recipients,
    enabledTypes: {
      ...def.enabledTypes,
      ...(rawConfig.enabledTypes && typeof rawConfig.enabledTypes === 'object' ? rawConfig.enabledTypes : {})
    },
    quietHours: {
      ...def.quietHours,
      ...(rawConfig.quietHours && typeof rawConfig.quietHours === 'object' ? rawConfig.quietHours : {}),
      urgentBypassTypes: Array.isArray(rawConfig.quietHours?.urgentBypassTypes)
        ? rawConfig.quietHours.urgentBypassTypes
        : def.quietHours.urgentBypassTypes
    },
    interactiveControl: {
      ...def.interactiveControl,
      ...(rawConfig.interactiveControl && typeof rawConfig.interactiveControl === 'object' ? rawConfig.interactiveControl : {})
    },
    templates: {
      default: rawConfig.templates?.default || def.templates.default,
      byType: {
        ...(rawConfig.templates?.byType && typeof rawConfig.templates.byType === 'object' ? rawConfig.templates.byType : {})
      }
    },
    configRevision: Number(rawConfig.configRevision) || 1
  };
}

/**
 * بناء بيانات طلب نموذجي للمعاينة الحية لأي نوع من أنواع الطلبات
 */
export function buildSampleRequestByType(typeKey, employees = [], branches = [], realRequests = []) {
  const normalizedKey = normalizeWhatsAppRequestTypeKey(typeKey);
  const matchingReal = (realRequests || []).find((r) => r && normalizeWhatsAppRequestTypeKey(r) === normalizedKey);
  if (matchingReal) {
    return { ...matchingReal, _isRealSample: true };
  }

  const emp = employees[0] || { id: 'emp_1', name: 'د. أحمد محمود', code: '105', jobTitle: 'صيدلي أول', branchId: branches[0]?.id || 'BR01' };
  const branch = branches.find((b) => String(b.id) === String(emp.branchId)) || branches[0] || { id: 'BR01', name: 'فرع وسط البلد' };
  const today = new Date().toISOString().slice(0, 10);
  const meta = REQUEST_TYPE_META_MAP[normalizedKey] || { label: 'طلب إداري' };

  const base = {
    id: `sample_${normalizedKey}_1042`,
    shortCode: 1042,
    type: normalizedKey,
    typeLabel: meta.label,
    employeeId: emp.id,
    employeeName: getEmpDisplayName(emp),
    employeeCode: emp.code || '105',
    jobTitle: emp.jobTitle || 'صيدلي',
    branchId: branch.id,
    branchName: branch.name,
    date: today,
    createdAt: new Date().toISOString(),
    branchApproved: true,
    branchApproverName: 'د. محمد علي (مدير الفرع)',
    reason: 'ظرف شخصي طارئ مع توفر زميل للتغطية بالفرع'
  };

  if (normalizedKey.includes('leave') || ['weekly_rest', 'marriage', 'maternity', 'bereavement'].includes(normalizedKey)) {
    return {
      ...base,
      startDate: today,
      endDate: today,
      daysCount: 2,
      leaveType: normalizedKey.replace('_leave', ''),
      reason: 'طلب إجازة اعتيادية بالتنسيق المسبق مع جدول الفرع'
    };
  }
  if (normalizedKey === 'loan' || normalizedKey === 'meds') {
    return {
      ...base,
      amount: normalizedKey === 'meds' ? 450 : 1500,
      loanType: 'installment',
      installmentsCount: 3,
      monthlyDeduction: normalizedKey === 'meds' ? 150 : 500,
      reason: normalizedKey === 'meds' ? 'صرف أدوية عائلية بالآجل' : 'سلفة مالية طارئة تخصم على 3 أقساط'
    };
  }
  if (normalizedKey === 'permission' || normalizedKey === 'early_exit') {
    return {
      ...base,
      permType: normalizedKey === 'early_exit' ? 'انصراف مبكر' : 'تأخير صباحي',
      startTime: '09:00',
      endTime: '11:00',
      durationText: 'ساعتان',
      reason: 'مراجعة أوراق رسمية'
    };
  }
  if (normalizedKey === 'swap') {
    return {
      ...base,
      targetEmpName: 'د. سارة حسن',
      requesterDate: today,
      targetDate: today,
      peerApproved: true,
      reason: 'تبديل الوردية المسائية بالصباحية بالتراضي'
    };
  }
  if (normalizedKey === 'overtime' || normalizedKey === 'forgotten_break' || normalizedKey === 'manual_punch' || normalizedKey === 'punch_correction' || normalizedKey === 'schedule_deviation') {
    return {
      ...base,
      timeIn: '09:00',
      timeOut: '19:30',
      hours: 2.5,
      currentBreakHours: 1,
      actualWorkedHours: 10.5,
      profileHours: 8,
      reason: 'تغطية ضغط العمل وتأخير الزميل المستلم للوردية'
    };
  }
  if (normalizedKey === 'penalty_objection' || normalizedKey === 'disciplinary_penalty') {
    return {
      ...base,
      violationTitle: 'تأخير صباحي 22 دقيقة',
      penaltyAmount: 120,
      deductionMinutes: 30,
      reason: 'عطل مفاجئ في المواصلات وتم إبلاغ مدير الفرع مسبقاً'
    };
  }
  if (normalizedKey === 'resignation' || normalizedKey === 'withdraw') {
    return {
      ...base,
      requestedLastWorkingDate: today,
      noticeDaysProvided: 30,
      requiredNoticeDays: 30,
      branchComment: 'تمت المناقشة مع الموظف ولا مانع من الإحالة للإدارة',
      reason: 'الانتقال للسكن في محافظة أخرى'
    };
  }
  if (normalizedKey === 'expense' || normalizedKey === 'income') {
    return {
      ...base,
      amount: 850,
      subject: 'صيانة جهاز التكييف بالفرع',
      category: 'صيانة وتشغيل',
      reason: 'فاتورة صيانة عاجلة معتمدة من مدير الفرع'
    };
  }

  return base;
}

/**
 * بناء كتلة التفاصيل النصية الغنية للطلب بالمعاينة
 */
export function buildRequestPreviewDetailsLines(req) {
  if (!req) return '• طلب إداري';
  const lines = [];
  if (req.subject) lines.push(`• الموضوع: ${req.subject}`);
  if (req.category) lines.push(`• القسم/التصنيف: ${req.category}`);
  if (req.permType) lines.push(`• نوع الإذن: ${req.permType}`);
  if (req.leaveType) lines.push(`• نوع الإجازة: ${req.leaveType}`);
  if (req.month) lines.push(`• الشهر المستهدف: ${req.month}`);
  if (req.startDate && req.endDate) lines.push(`• الفترة: من ${String(req.startDate).slice(0, 10)} إلى ${String(req.endDate).slice(0, 10)}`);
  else if (req.startDate || req.date || req.punchDate || req.shiftDate) {
    lines.push(`• التاريخ: ${String(req.startDate || req.date || req.punchDate || req.shiftDate).slice(0, 10)}`);
  }
  if (req.daysCount || req.days) lines.push(`• عدد الأيام: ${req.daysCount || req.days} يوم`);
  if (req.amount || req.totalAmount) {
    lines.push(`• المبلغ المطلوب: *${fmt(req.amount || req.totalAmount)} ج.م*`);
  }
  if (req.installmentsCount > 1 || req.monthsCount > 1) {
    lines.push(`• خطة السداد: ${req.installmentsCount || req.monthsCount} أقساط (${fmt(req.monthlyDeduction || 0)} ج.م / شهر)`);
  }
  if (req.hours || req.overtimeHours) lines.push(`• عدد الساعات: ${req.hours || req.overtimeHours} ساعة`);
  if (req.durationText) lines.push(`• المدة: ${req.durationText}`);
  if ((req.startTime && req.endTime) || (req.exitTime && req.returnTime)) {
    lines.push(`• التوقيت: من ${req.startTime || req.exitTime} إلى ${req.endTime || req.returnTime}`);
  } else if (req.timeIn || req.timeOut || req.checkIn || req.checkOut) {
    lines.push(`• البصمة: دخول ${req.timeIn || req.checkIn || '—'} | خروج ${req.timeOut || req.checkOut || '—'}`);
  } else if (req.time) lines.push(`• الوقت: ${req.time}`);

  if (req.targetEmpName || req.targetEmployeeName) {
    lines.push(`• الزميل البديل: ${req.targetEmpName || req.targetEmployeeName}${req.peerApproved ? ' ✅ (موافق)' : ''}`);
  }
  if (req.requestedLastWorkingDate || req.lastWorkingDay) {
    lines.push(`• آخر يوم عمل مقترح: ${String(req.requestedLastWorkingDate || req.lastWorkingDay).slice(0, 10)}`);
  }
  if (req.noticeDaysProvided !== undefined && req.noticeDaysProvided > 0) {
    lines.push(`• مهلة الإشعار: ${req.noticeDaysProvided} يوم (المطلوب ${req.requiredNoticeDays || 30} يوم)`);
  }
  if (req.violationTitle) lines.push(`• الواقعة: ${req.violationTitle}`);
  if (req.penaltyAmount) lines.push(`• قيمة الخصم: ${fmt(req.penaltyAmount)} ج.م`);
  if (req.deductionMinutes) lines.push(`• دقائق الخصم: ${req.deductionMinutes} دقيقة`);
  if (req.summary) lines.push(`• ملخص التعديلات: ${req.summary}`);

  if (lines.length === 0) lines.push('• طلب إداري بانتظار المراجعة والاعتماد');
  return lines.join('\n');
}

/**
 * استخراج معاينة الرسالة الكاملة على المتصفح بناءً على القالب المحدد والإعدادات
 */
export function renderRequestWhatsAppPreview({
  templateText,
  sampleRequest,
  orgSettings,
  interactiveControl = {},
  systemOrigin = ''
}) {
  const req = sampleRequest || {};
  const normKey = normalizeWhatsAppRequestTypeKey(req);
  const meta = REQUEST_TYPE_META_MAP[normKey] || { label: req.typeLabel || 'طلب إداري', icon: '📋' };
  const orgName = (orgSettings?.orgName || orgSettings?.pharmacyName || orgSettings?.name || 'مجموعة الصيدليات').trim();
  const origin = systemOrigin || (typeof window !== 'undefined' ? window.location.origin : 'https://pharmasystem.net');

  const shortCode = req.shortCode || '1042';
  const branchMgrLine = req.branchApproved
    ? `👔 *قرار مدير الفرع:* ✅ موافق (${req.branchApproverName || 'مدير الفرع'})`
    : req.branchRejected
      ? `👔 *قرار مدير الفرع:* ❌ لم يوافق (${req.branchComment || 'محال للإدارة'})`
      : `👔 *الاعتماد:* موجه مباشرة للإدارة العليا`;

  const detailsBlock = buildRequestPreviewDetailsLines(req);
  const reasonText = req.reason || req.details || req.notes || '';
  const reasonBlock = reasonText ? `💬 *السبب والبيان:* ${reasonText}` : '';

  const smartContext = normKey.includes('leave')
    ? '📊 *مؤشر ذكي:* رصيد الإجازات المتبقي 14 يوم · إجازات الشهر الحالي: 0'
    : (normKey === 'loan' || normKey === 'meds')
      ? '📊 *مؤشر ذكي:* سلف قائمة حالياً: 500 ج.م · الراتب التقديري المستحق: 4,200 ج.م'
      : (normKey === 'permission' || normKey === 'early_exit')
        ? '📊 *مؤشر ذكي:* أذونات هذا الشهر: 1 من أصل 3'
        : '📊 *مؤشر ذكي:* سجل الانضباط هذا الشهر ممتاز (0 غياب)';

  const ctrlLines = [];
  if (interactiveControl?.enabled !== false) {
    if (interactiveControl?.enableQuoteAndCodeReply !== false) {
      ctrlLines.push('⚡ *للتنفيذ الفوري من الواتساب:*');
      ctrlLines.push('↩️ اسحب هذه الرسالة للرد واكتب *قبول* أو *رفض [السبب]*');
      if (normKey === 'loan' || normKey === 'meds') {
        ctrlLines.push(`💡 أو للتعديل: \`قبول 1000\` · أو: \`قبول #${shortCode}\` / \`رفض #${shortCode}\``);
      } else {
        ctrlLines.push(`أو أرسل مباشرة: \`قبول #${shortCode}\` / \`رفض #${shortCode}\``);
      }
    }
    if (interactiveControl?.enableMagicActionLinks !== false) {
      if (ctrlLines.length > 0) ctrlLines.push('');
      ctrlLines.push('🔗 *أزرار القرار السريع (بضغطة واحدة):*');
      ctrlLines.push(`✅ قبول واعتماد: ${origin}/api/wa-action/view/a/demo_${shortCode}`);
      ctrlLines.push(`❌ رفض الطلب: ${origin}/api/wa-action/view/r/demo_${shortCode}`);
    }
  }
  const controlsBlock = ctrlLines.join('\n');

  const rawDate = req.date || req.startDate || new Date().toISOString().slice(0, 10);
  const durationVal = req.daysCount ? `${req.daysCount} يوم` : (req.hours ? `${req.hours} ساعة` : (req.durationText || '—'));
  const amountVal = req.amount || req.totalAmount ? `${fmt(req.amount || req.totalAmount)} ج.م` : '—';
  const createdAtDisplay = req.createdAt
    ? new Date(req.createdAt).toLocaleString('ar-EG', { dateStyle: 'medium', timeStyle: 'short' })
    : new Date().toLocaleString('ar-EG', { dateStyle: 'medium', timeStyle: 'short' });

  const tpl = templateText || DEFAULT_MASTER_REQUEST_TEMPLATE;

  return tpl
    .replace(/\{كود_الطلب\}/g, String(shortCode))
    .replace(/\{نوع_الطلب\}/g, `${meta.icon} ${req.typeLabel || meta.label}`)
    .replace(/\{اسم_الموظف\}/g, req.employeeName || 'د. أحمد محمود')
    .replace(/\{كود_الموظف\}/g, String(req.employeeCode || '105'))
    .replace(/\{المسمى_الوظيفي\}/g, req.jobTitle || 'صيدلي')
    .replace(/\{الفرع\}/g, req.branchName || 'الفرع الرئيسي')
    .replace(/\{تاريخ_التقديم\}/g, createdAtDisplay)
    .replace(/\{التاريخ\}/g, rawDate)
    .replace(/\{المدة\}/g, durationVal)
    .replace(/\{المبلغ\}/g, amountVal)
    .replace(/\{تفاصيل_الطلب\}/g, detailsBlock)
    .replace(/\{السبب\}/g, reasonBlock)
    .replace(/\{رأي_مدير_الفرع\}/g, branchMgrLine)
    .replace(/\{السياق_الذكي\}/g, smartContext)
    .replace(/\{أزرار_القرار\}/g, controlsBlock)
    .replace(/\{اسم_المؤسسة\}/g, orgName)
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
