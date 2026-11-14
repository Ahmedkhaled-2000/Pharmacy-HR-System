/**
 * disciplinaryPenaltyEngine.js
 * محرك لائحة الجزاءات التأديبية ونظام عداد تكرار المخالفات المستقل
 * 
 * المبادئ الأساسية:
 * 1. عداد مستقل تمامًا لكل نوع/فئة مخالفة لكل موظف.
 * 2. استبعاد مخالفات الحضور والانصراف والتأخير (تدار عبر محرك التأخير المستقل).
 * 3. تطبيق فوري لقرارات الإدارة العليا، وتطبيق معلق لقرارات مدير الفرع لحين اعتماد الإدارة العليا.
 * 4. احتساب الخصم المالي وفق معادلة أجر اليوم المعتمدة في النظام.
 * 5. دعم فترة تصفير العداد (Reset Period) من تاريخ آخر مخالفة لنفس النوع.
 * 6. الاحتفاظ بالسجل التاريخي ثابتاً وموثقاً في سجل التدقيق (Audit Log) ودعم الإلغاء المسبب.
 */

import { getActivePayrollMonth } from './periodEngine.js';
import { calculateRatesAndSalaries } from './branchMatcher.js';

// ── الفئات القياسية المعتمدة للمخالفات التأديبية ──
export const DEFAULT_DISCIPLINARY_CATEGORIES = [
  {
    id: 'cat_admin_simple',
    code: 'A',
    name: 'الفئة A — المخالفات الإدارية البسيطة',
    description: 'عدم ترتيب مكان العمل، عدم تنظيم الملفات، ترك مكان العمل مؤقتاً دون إخطار المسؤول دون غياب.',
    color: '#0284c7', // أزرق سماوي
    resetMonths: 12,
    rules: [
      { id: 'rule_a_1', title: 'عدم ترتيب وتنظيم مكان العمل أو الملفات', categoryId: 'cat_admin_simple' },
      { id: 'rule_a_2', title: 'عدم الالتزام بالإجراءات الإدارية البسيطة', categoryId: 'cat_admin_simple' },
      { id: 'rule_a_3', title: 'ترك مكان العمل دون إخطار المسؤول (لا يشكل غياباً)', categoryId: 'cat_admin_simple' },
      { id: 'rule_a_4', title: 'عدم تنفيذ تعليمات تنظيمية غير جوهرية', categoryId: 'cat_admin_simple' }
    ],
    escalation: [
      { occurrence: 1, action: 'تنبيه موثق', type: 'alert', deductionDays: 0, note: 'تنبيه إداري موثق في السجل' },
      { occurrence: 2, action: 'إنذار كتابي', type: 'warning', deductionDays: 0, note: 'إنذار كتابي أول' },
      { occurrence: 3, action: 'إنذار نهائي', type: 'final_warning', deductionDays: 0, note: 'إنذار كتابي نهائي' },
      { occurrence: 4, action: 'خصم يوم من الأجر الأساسي', type: 'deduction', deductionDays: 1.0, note: 'خصم أجر يوم كامل' },
      { occurrence: 5, action: 'خصم يومين من الأجر الأساسي', type: 'deduction', deductionDays: 2.0, note: 'خصم أجر يومين' },
      { occurrence: 6, action: 'إحالة للتحقيق واتخاذ الإجراء المناسب', type: 'investigation', deductionDays: 0, note: 'إحالة للشئون الإدارية/التحقيق', isDefaultBeyond: true }
    ]
  },
  {
    id: 'cat_instructions',
    code: 'B',
    name: 'الفئة B — عدم الالتزام بالتعليمات والتشغيل',
    description: 'عدم تنفيذ تعليمات المسؤول المباشر، تجاهل إجراءات العمل المعتمدة، تكرار مخالفة التعليمات.',
    color: '#8b5cf6', // بنفسجي
    resetMonths: 12,
    rules: [
      { id: 'rule_b_1', title: 'عدم تنفيذ تعليمات المسؤول المباشر', categoryId: 'cat_instructions' },
      { id: 'rule_b_2', title: 'تجاهل إجراءات العمل والتشغيل المعتمدة بالصيدلية', categoryId: 'cat_instructions' },
      { id: 'rule_b_3', title: 'تكرار مخالفة تعليمات إدارية بعد التنبيه', categoryId: 'cat_instructions' }
    ],
    escalation: [
      { occurrence: 1, action: 'تنبيه موثق', type: 'alert', deductionDays: 0, note: 'تنبيه موثق' },
      { occurrence: 2, action: 'إنذار كتابي', type: 'warning', deductionDays: 0, note: 'إنذار كتابي' },
      { occurrence: 3, action: 'خصم يوم من الأجر الأساسي', type: 'deduction', deductionDays: 1.0, note: 'خصم يوم' },
      { occurrence: 4, action: 'خصم يومين من الأجر الأساسي', type: 'deduction', deductionDays: 2.0, note: 'خصم يومين' },
      { occurrence: 5, action: 'خصم ثلاثة أيام من الأجر الأساسي', type: 'deduction', deductionDays: 3.0, note: 'خصم 3 أيام' },
      { occurrence: 6, action: 'إحالة للتحقيق واتخاذ الإجراء المناسب', type: 'investigation', deductionDays: 0, note: 'إحالة للتحقيق', isDefaultBeyond: true }
    ]
  },
  {
    id: 'cat_phone_devices',
    code: 'C',
    name: 'الفئة C — استخدام الهاتف والأجهزة الشخصية بشكل غير مصرح',
    description: 'الانشغال بالهاتف أو الأجهزة الشخصية أثناء أوقات العمل في غير الأغراض المهنية المصرح بها.',
    color: '#ec4899', // وردي
    resetMonths: 12,
    rules: [
      { id: 'rule_c_1', title: 'استخدام الهاتف الشخصي أثناء العمل بشكل غير مصرح', categoryId: 'cat_phone_devices' },
      { id: 'rule_c_2', title: 'الانشغال بالأجهزة الإلكترونية وتعطيل خدمة العملاء', categoryId: 'cat_phone_devices' }
    ],
    escalation: [
      { occurrence: 1, action: 'تنبيه موثق', type: 'alert', deductionDays: 0, note: 'تنبيه موثق' },
      { occurrence: 2, action: 'إنذار كتابي', type: 'warning', deductionDays: 0, note: 'إنذار كتابي' },
      { occurrence: 3, action: 'إنذار نهائي', type: 'final_warning', deductionDays: 0, note: 'إنذار نهائي' },
      { occurrence: 4, action: 'خصم يوم من الأجر الأساسي', type: 'deduction', deductionDays: 1.0, note: 'خصم يوم' },
      { occurrence: 5, action: 'خصم يومين من الأجر الأساسي', type: 'deduction', deductionDays: 2.0, note: 'خصم يومين' },
      { occurrence: 6, action: 'إحالة للتحقيق واتخاذ الإجراء المناسب', type: 'investigation', deductionDays: 0, note: 'إحالة للتحقيق', isDefaultBeyond: true }
    ]
  },
  {
    id: 'cat_negligence',
    code: 'D',
    name: 'الفئة D — الإهمال والتقصير في أداء العمل',
    description: 'عدم تنفيذ المهام المكلف بها، إهمال المتابعة، تكرار الأخطاء الإجرائية، عدم المحافظة على الأدوات.',
    color: '#f59e0b', // برتقالي
    resetMonths: 12,
    rules: [
      { id: 'rule_d_1', title: 'عدم تنفيذ المهمة المكلف بها دون مبرر مقبول', categoryId: 'cat_negligence' },
      { id: 'rule_d_2', title: 'إهمال متابعة المهام الوظيفية والمسؤوليات', categoryId: 'cat_negligence' },
      { id: 'rule_d_3', title: 'تكرار الأخطاء الناتجة عن عدم اتباع إجراءات العمل', categoryId: 'cat_negligence' },
      { id: 'rule_d_4', title: 'عدم المحافظة على الأدوات أو المستندات المسلمة للموظف', categoryId: 'cat_negligence' }
    ],
    escalation: [
      { occurrence: 1, action: 'تنبيه + توجيه وتصحيح', type: 'alert', deductionDays: 0, note: 'تنبيه وتوجيه مهني' },
      { occurrence: 2, action: 'إنذار كتابي', type: 'warning', deductionDays: 0, note: 'إنذار كتابي' },
      { occurrence: 3, action: 'إنذار نهائي', type: 'final_warning', deductionDays: 0, note: 'إنذار نهائي' },
      { occurrence: 4, action: 'خصم يوم من الأجر الأساسي', type: 'deduction', deductionDays: 1.0, note: 'خصم يوم' },
      { occurrence: 5, action: 'خصم يومين من الأجر الأساسي', type: 'deduction', deductionDays: 2.0, note: 'خصم يومين' },
      { occurrence: 6, action: 'خصم ثلاثة أيام من الأجر الأساسي', type: 'deduction', deductionDays: 3.0, note: 'خصم 3 أيام' },
      { occurrence: 7, action: 'إحالة للتحقيق والمساءلة', type: 'investigation', deductionDays: 0, note: 'إحالة للتحقيق', isDefaultBeyond: true }
    ]
  },
  {
    id: 'cat_safety_security',
    code: 'E',
    name: 'الفئة E — مخالفة تعليمات السلامة والأمن والصحة المهنية',
    description: 'عدم الالتزام بتعليمات السلامة، عدم استخدام وسائل الوقاية، تعريض المكان أو الأشخاص للخطر.',
    color: '#ea580c', // أحمر برتقالي
    resetMonths: 12,
    rules: [
      { id: 'rule_e_1', title: 'عدم الالتزام بتعليمات السلامة والصحة المهنية', categoryId: 'cat_safety_security' },
      { id: 'rule_e_2', title: 'عدم استخدام وسائل الوقاية المطلوبة داخل الصيدلية', categoryId: 'cat_safety_security' },
      { id: 'rule_e_3', title: 'مخالفة إجراءات الأمن الداخلي والحفاظ على المنشأة', categoryId: 'cat_safety_security' },
      { id: 'rule_e_4', title: 'تعريض الزملاء أو العملاء أو الممتلكات للخطر', categoryId: 'cat_safety_security' }
    ],
    escalation: [
      { occurrence: 1, action: 'إنذار كتابي + توعية', type: 'warning', deductionDays: 0, note: 'إنذار كتابي وتوعية بالسلامة' },
      { occurrence: 2, action: 'إنذار نهائي', type: 'final_warning', deductionDays: 0, note: 'إنذار نهائي' },
      { occurrence: 3, action: 'خصم يوم من الأجر الأساسي', type: 'deduction', deductionDays: 1.0, note: 'خصم يوم' },
      { occurrence: 4, action: 'خصم يومين من الأجر الأساسي', type: 'deduction', deductionDays: 2.0, note: 'خصم يومين' },
      { occurrence: 5, action: 'خصم ثلاثة أيام من الأجر الأساسي', type: 'deduction', deductionDays: 3.0, note: 'خصم 3 أيام' },
      { occurrence: 6, action: 'إحالة فورية للتحقيق واتخاذ الإجراء اللازم', type: 'investigation', deductionDays: 0, note: 'إحالة للتحقيق', isDefaultBeyond: true }
    ]
  },
  {
    id: 'cat_unprofessional_behavior',
    code: 'F',
    name: 'الفئة F — السلوك غير المهني وبيئة العمل',
    description: 'التعامل غير اللائق مع الزملاء، رفع الصوت، افتعال المشكلات، عدم احترام التسلسل الإداري.',
    color: '#6366f1', // نيلي
    resetMonths: 12,
    rules: [
      { id: 'rule_f_1', title: 'التعامل غير اللائق أو المشادات مع الزملاء', categoryId: 'cat_unprofessional_behavior' },
      { id: 'rule_f_2', title: 'رفع الصوت أو استخدام ألفاظ غير مهنية', categoryId: 'cat_unprofessional_behavior' },
      { id: 'rule_f_3', title: 'افتعال المشكلات داخل بيئة العمل أو إثارة النزاعات', categoryId: 'cat_unprofessional_behavior' },
      { id: 'rule_f_4', title: 'عدم احترام التسلسل الإداري وقواعد العمل المشترك', categoryId: 'cat_unprofessional_behavior' }
    ],
    escalation: [
      { occurrence: 1, action: 'تنبيه موثق', type: 'alert', deductionDays: 0, note: 'تنبيه موثق' },
      { occurrence: 2, action: 'إنذار كتابي', type: 'warning', deductionDays: 0, note: 'إنذار كتابي' },
      { occurrence: 3, action: 'إنذار نهائي', type: 'final_warning', deductionDays: 0, note: 'إنذار نهائي' },
      { occurrence: 4, action: 'خصم يوم من الأجر الأساسي', type: 'deduction', deductionDays: 1.0, note: 'خصم يوم' },
      { occurrence: 5, action: 'خصم يومين من الأجر الأساسي', type: 'deduction', deductionDays: 2.0, note: 'خصم يومين' },
      { occurrence: 6, action: 'إحالة للتحقيق واتخاذ الإجراء التأديبي', type: 'investigation', deductionDays: 0, note: 'إحالة للتحقيق', isDefaultBeyond: true }
    ]
  },
  {
    id: 'cat_customer_service',
    code: 'G',
    name: 'الفئة G — مخالفة معايير خدمة العملاء والمرضى',
    description: 'سوء التعامل مع العميل، تجاهل طلب المريض، تقديم معلومات غير دقيقة، الإضرار بصورة المنشأة.',
    color: '#0d9488', // تركواز
    resetMonths: 12,
    rules: [
      { id: 'rule_g_1', title: 'سوء التعامل مع العميل أو مريض الصيدلية', categoryId: 'cat_customer_service' },
      { id: 'rule_g_2', title: 'عدم الالتزام ببروتوكول وأسلوب خدمة العملاء', categoryId: 'cat_customer_service' },
      { id: 'rule_g_3', title: 'تجاهل طلب العميل أو تركه دون سبب مبرر', categoryId: 'cat_customer_service' },
      { id: 'rule_g_4', title: 'تقديم معلومات غير دقيقة بسبب الإهمال أو التسرع', categoryId: 'cat_customer_service' }
    ],
    escalation: [
      { occurrence: 1, action: 'تنبيه + توجيه وتدريب', type: 'alert', deductionDays: 0, note: 'تنبيه وتدريب' },
      { occurrence: 2, action: 'إنذار كتابي', type: 'warning', deductionDays: 0, note: 'إنذار كتابي' },
      { occurrence: 3, action: 'إنذار نهائي', type: 'final_warning', deductionDays: 0, note: 'إنذار نهائي' },
      { occurrence: 4, action: 'خصم يوم من الأجر الأساسي', type: 'deduction', deductionDays: 1.0, note: 'خصم يوم' },
      { occurrence: 5, action: 'خصم يومين من الأجر الأساسي', type: 'deduction', deductionDays: 2.0, note: 'خصم يومين' },
      { occurrence: 6, action: 'إحالة للتحقيق واتخاذ الإجراء المناسب', type: 'investigation', deductionDays: 0, note: 'إحالة للتحقيق', isDefaultBeyond: true }
    ]
  },
  {
    id: 'cat_confidentiality',
    code: 'H',
    name: 'الفئة H — إفشاء المعلومات وسرية العمل',
    description: 'إفشاء معلومات داخلية، مشاركة بيانات العملاء أو الموظفين، تصوير مستندات، مشاركة كلمات المرور.',
    color: '#7c3aed', // بنفسجي داكن
    resetMonths: 12,
    rules: [
      { id: 'rule_h_1', title: 'إفشاء معلومات داخلية عن العمل دون تصريح', categoryId: 'cat_confidentiality' },
      { id: 'rule_h_2', title: 'مشاركة بيانات الموظفين أو المرضى أو العملاء دون صلاحية', categoryId: 'cat_confidentiality' },
      { id: 'rule_h_3', title: 'تصوير أو نسخ مستندات أو سجلات الصيدلية دون إذن', categoryId: 'cat_confidentiality' },
      { id: 'rule_h_4', title: 'مشاركة كلمات المرور أو حسابات النظام مع الغير', categoryId: 'cat_confidentiality' }
    ],
    escalation: [
      { occurrence: 1, action: 'إنذار كتابي + تحقيق إداري', type: 'warning', deductionDays: 0, note: 'إنذار وتحقيق' },
      { occurrence: 2, action: 'خصم يومين + إحالة للتحقيق', type: 'deduction', deductionDays: 2.0, note: 'خصم وتحقيق' },
      { occurrence: 3, action: 'خصم 3 أيام + تحقيق موسع', type: 'deduction', deductionDays: 3.0, note: 'خصم وتحقيق' },
      { occurrence: 4, action: 'إحالة فورية للتحقيق واتخاذ الإجراء القانوني', type: 'investigation', deductionDays: 0, note: 'إجراء قانوني حاسم', isDefaultBeyond: true }
    ]
  },
  {
    id: 'cat_financial_custody',
    code: 'I',
    name: 'الفئة I — المخالفات المالية والعهد والأمانات',
    description: 'عدم المحافظة على العهدة، التأخر في تسليم المستندات المالية، أخطاء مالية ناتجة عن إهمال.',
    color: '#b45309', // بني ذهبي
    resetMonths: 12,
    rules: [
      { id: 'rule_i_1', title: 'عدم المحافظة على العهدة المسلمة للموظف', categoryId: 'cat_financial_custody' },
      { id: 'rule_i_2', title: 'التأخر في تسليم الفواتير أو المستندات المالية في الموعد', categoryId: 'cat_financial_custody' },
      { id: 'rule_i_3', title: 'أخطاء مالية أو محاسبية ناتجة عن الإهمال والتسرع', categoryId: 'cat_financial_custody' },
      { id: 'rule_i_4', title: 'عدم الالتزام بإجراءات استلام وتسليم النقدية والخزينة', categoryId: 'cat_financial_custody' }
    ],
    escalation: [
      { occurrence: 1, action: 'تنبيه موثق + تصحيح', type: 'alert', deductionDays: 0, note: 'تنبيه وتصحيح' },
      { occurrence: 2, action: 'إنذار كتابي', type: 'warning', deductionDays: 0, note: 'إنذار كتابي' },
      { occurrence: 3, action: 'إنذار نهائي + خصم يوم', type: 'deduction', deductionDays: 1.0, note: 'إنذار نهائي وخصم يوم' },
      { occurrence: 4, action: 'إحالة للتحقيق المالي وتحديد المسؤولية', type: 'investigation', deductionDays: 0, note: 'تحقيق مالي مستقل', isDefaultBeyond: true }
    ]
  },
  {
    id: 'cat_severe_gross',
    code: 'J',
    name: 'الفئة J — المخالفات الجسيمة والانتهاكات الكبرى',
    description: 'الاعتداء، التهديد، السرقة، التزوير، العبث بالسجلات، الإتلاف العمدي لممتلكات المنشأة (تحقيق فوري).',
    color: '#dc2626', // أحمر داكن
    resetMonths: 0, // لا تصفير
    rules: [
      { id: 'rule_j_1', title: 'الاعتداء البدني أو التهديد أو التحرش داخل العمل', categoryId: 'cat_severe_gross' },
      { id: 'rule_j_2', title: 'السرقة أو الاختلاس أو الاستيلاء على أموال أو أدوية', categoryId: 'cat_severe_gross' },
      { id: 'rule_j_3', title: 'التزوير في الفواتير أو المستندات أو العبث بسجلات البصمة والنظام', categoryId: 'cat_severe_gross' },
      { id: 'rule_j_4', title: 'تعمد إتلاف الأجهزة أو ممتلكات الصيدلية', categoryId: 'cat_severe_gross' },
      { id: 'rule_j_5', title: 'مخالفة جسيمة أدت إلى ضرر صحي أو مالي بالغ', categoryId: 'cat_severe_gross' }
    ],
    escalation: [
      { occurrence: 1, action: 'إحالة فورية للشئون القانونية والتحقيق الجنائي/التأديبي', type: 'investigation', deductionDays: 0, note: 'تحقيق قانوني فوري وإيقاف مؤقت إذا لزم' },
      { occurrence: 2, action: 'فصل تأديبي / اتخاذ الإجراءات القانونية الحاسمة', type: 'investigation', deductionDays: 0, note: 'إجراء قانوني حاسم', isDefaultBeyond: true }
    ]
  }
];

/**
 * حل وتحديد الفئة التأديبية القياسية (A إلى J) لأي مخالفة أو واقعة تأخير أو جزاء إداري
 */
export function resolveDisciplinaryCategory(pen, disciplinaryPolicy = DEFAULT_DISCIPLINARY_CATEGORIES) {
  const policy = (disciplinaryPolicy && disciplinaryPolicy.length > 0) ? disciplinaryPolicy : DEFAULT_DISCIPLINARY_CATEGORIES;
  const defaultCat = policy[0] || DEFAULT_DISCIPLINARY_CATEGORIES[0];
  if (!pen) return defaultCat;

  // Verify that pen is an actual disciplinary record / violation
  const isDisc = pen.type === 'disciplinary_penalty' ||
    pen.type === 'penalty' ||
    pen.type === 'violation' ||
    pen.subType === 'disciplinary_penalty' ||
    pen.sourceType === 'adjustment' ||
    String(pen.id || '').startsWith('disc_') ||
    Boolean(pen.categoryId || pen.categoryCode || pen.ruleTitle || pen.actionTitle || pen.penaltyAction);

  if (!isDisc) return defaultCat;

  // 1. فحص الكود أو المعرف المباشر
  const rawCatId = String(pen.categoryId || pen.categoryCode || pen.tierId || pen.tierKey || '').trim();
  if (rawCatId) {
    const directMatch = policy.find(
      (c) =>
        c.id === rawCatId ||
        c.code === rawCatId ||
        c.code === rawCatId.replace('CAT_', '') ||
        c.id === `cat_${rawCatId}` ||
        c.id === `cat_${rawCatId.toLowerCase()}`
    );
    if (directMatch) return directMatch;
  }

  // 2. تحليل الكلمات الدلالية من نص المخالفة والسبب
  const text = `${pen.ruleTitle || ''} ${pen.violationTitle || ''} ${pen.reason || ''} ${pen.details || ''} ${pen.actionTitle || ''} ${pen.penaltyAction || ''} ${pen.categoryName || ''} ${pen.category || ''}`.toLowerCase();

  // ط. الأمانة والمخالفات الجسيمة -> الفئة J
  if (text.includes('أمانة') || text.includes('امانة') || text.includes('سرقة') || text.includes('سرقه') || text.includes('تزوير') || text.includes('مشاجرة') || text.includes('مشاجره') || text.includes('جسيمة') || text.includes('اختلاس')) {
    return policy.find((c) => c.code === 'J' || c.id === 'cat_grave_misconduct') || policy[9] || policy[0];
  }

  // ز. التسعير والصرف الدوائي والروشتات -> الفئة I
  if (text.includes('تسعير') || text.includes('صرف') || text.includes('دواء') || text.includes('أدوية') || text.includes('ادوية') || text.includes('روشتة') || text.includes('روشته') || text.includes('صلاحية') || text.includes('اكسباير')) {
    return policy.find((c) => c.code === 'I' || c.id === 'cat_pricing_dispensing') || policy[8] || policy[0];
  }

  // و. التعامل مع العملاء والمرضى -> الفئة H
  if (text.includes('عملاء') || text.includes('جمهور') || text.includes('مرضى') || text.includes('زبائن') || text.includes('شكوى') || text.includes('معاملة الجمهور')) {
    return policy.find((c) => c.code === 'H' || c.id === 'cat_customers_treatment') || policy[7] || policy[0];
  }

  // ب. نظافة الفرع وترتيب مكان العمل -> الفئة F
  if (text.includes('نظافة') || text.includes('نظافه') || text.includes('ترتيب') || text.includes('تنظيم') || text.includes('مكان العمل') || text.includes('ملفات')) {
    return policy.find((c) => c.code === 'F' || c.id === 'cat_workplace_cleanliness') || policy[5] || policy[0];
  }

  // ج. المظهر العام والزي الرسمي -> الفئة E
  if (text.includes('مظهر') || text.includes('زي') || text.includes('يونيفورم') || text.includes('لائق') || text.includes('هندام') || text.includes('كارت التعريف')) {
    return policy.find((c) => c.code === 'E' || c.id === 'cat_appearance') || policy[4] || policy[0];
  }

  // هـ. العهدة والخزينة والكاشير والجرد والإهمال -> الفئة D
  if (text.includes('خزينة') || text.includes('خزينه') || text.includes('كاشير') || text.includes('جرد') || text.includes('عهدة') || text.includes('عهده') || text.includes('إهمال') || text.includes('تقصير') || text.includes('عجز')) {
    return policy.find((c) => c.code === 'D' || c.id === 'cat_negligence') || policy[3] || policy[0];
  }

  // ح. الهاتف والأجهزة الشخصية -> الفئة C
  if (text.includes('هاتف') || text.includes('موبايل') || text.includes('أجهزة') || text.includes('جوال') || text.includes('سوشيال') || text.includes('انشغال بالهاتف')) {
    return policy.find((c) => c.code === 'C' || c.id === 'cat_phone_devices') || policy[2] || policy[0];
  }

  // د. التعليمات والأوامر الإدارية -> الفئة B
  if (text.includes('تعليمات') || text.includes('أوامر') || text.includes('اوامر') || text.includes('مسؤول') || text.includes('إجراءات') || text.includes('إخطار')) {
    return policy.find((c) => c.code === 'B' || c.id === 'cat_instructions') || policy[1] || policy[0];
  }

  // أ. المخالفات الإدارية البسيطة ومواعيد العمل -> الفئة A
  if (
    rawCatId.startsWith('late_') ||
    text.includes('مخالفة إدارية') ||
    text.includes('مخالفات إدارية') ||
    text.includes('تأخير عن العمل') ||
    text.includes('ترك مكان العمل') ||
    text.includes('انصراف مبكر بدون إذن') ||
    text.includes('تأخير')
  ) {
    return policy.find((c) => c.code === 'A' || c.id === 'cat_admin_simple') || policy[0];
  }

  // إذا كانت مخالفة تأديبية صريحة بدون فئة محددة، نعتبرها الفئة A
  if (pen.type === 'disciplinary_penalty' || pen.type === 'violation' || String(pen.id || '').startsWith('disc_')) {
    return policy[0] || DEFAULT_DISCIPLINARY_CATEGORIES[0];
  }

  return defaultCat;
}

/**
 * حساب سعر اليوم الأساسي للموظف وفق معادلة النظام الحالية
 */
export function getEmployeeDailyRate(employee, branchId = null) {
  if (!employee) return 0;
  let targetBranchDetails = null;

  if (branchId && employee.branchesDetails && Array.isArray(employee.branchesDetails)) {
    targetBranchDetails = employee.branchesDetails.find((b) => String(b.branchId) === String(branchId));
  } else if (employee.branchesDetails && employee.branchesDetails.length > 0) {
    targetBranchDetails = employee.branchesDetails[0];
  }

  const salary = targetBranchDetails ? (parseFloat(targetBranchDetails.salary) || 0) : (parseFloat(employee.salary) || 0);
  const workHours = targetBranchDetails ? (parseFloat(targetBranchDetails.workHoursPerDay) || 8) : (parseFloat(employee.workHoursPerDay) || 8);
  const workDays = targetBranchDetails ? (parseFloat(targetBranchDetails.workDaysPerMonth) || 26) : (parseFloat(employee.workDaysPerMonth) || 26);
  const breakHours = targetBranchDetails ? (parseFloat(targetBranchDetails.breakHours) || 0) : (parseFloat(employee.breakHours || employee.defaultBreakHours) || 0);

  // المعادلة المعتمدة في النظام وفق المعيار المالي الموحد لحساب الأجور
  const calc = calculateRatesAndSalaries({
    salaryInput: salary,
    workHoursPerDay: workHours,
    workDaysPerMonth: workDays,
    breakHours
  });

  return calc.dailyRate;
}

/**
 * حساب السجل السابق والعداد الجديد للموظف لنوع مخالفة معين
 * مع تطبيق قاعدة فترة تصفير العداد (Reset Period)
 */
export function calculateViolationCounter({
  employeeId,
  categoryId,
  ruleId = null,
  allRequests = [],
  disciplinaryPolicy = DEFAULT_DISCIPLINARY_CATEGORIES,
  resetPeriodMonths = 12,
  orgSettings = null,
  targetDate = null
}) {
  if (!employeeId || !categoryId) {
    return {
      previousCount: 0,
      newCount: 1,
      lastViolationDate: null,
      isResetApplied: false,
      category: null,
      rule: null,
      matchedEscalation: null,
      suggestedAction: 'تنبيه موثق',
      deductionDays: 0,
      historyList: []
    };
  }

  const category = (disciplinaryPolicy || DEFAULT_DISCIPLINARY_CATEGORIES).find((c) => c.id === categoryId || c.code === categoryId || c.id === `cat_${categoryId}`) || DEFAULT_DISCIPLINARY_CATEGORIES[0];
  const rule = ruleId ? (category.rules || []).find((r) => r.id === ruleId) : null;

  // استخراج كافة المخالفات السابقة المعتمدة لنفس الموظف ونفس الفئة
  const empCategoryHistory = (allRequests || []).filter((r) => {
    if (String(r.employeeId) !== String(employeeId)) return false;
    if (r.status === 'cancelled' || r.status === 'rejected' || r.isCancelled) return false;
    
    // حل الفئة التأديبية بدقة
    const resolvedCat = resolveDisciplinaryCategory(r, disciplinaryPolicy);
    return resolvedCat && (resolvedCat.id === category.id || resolvedCat.code === category.code);
  });

  // الترتيب زمنيًا من الأقدم للأحدث
  empCategoryHistory.sort((a, b) => (a.createdAt || a.date || '').localeCompare(a.createdAt || b.date || ''));

  // تحديد نمط التصفير: دورة شهرية (cycle) أو بدون تصفير (none) أو بعدد شهور محدد (months)
  const isCycleReset = category.resetType === 'cycle' || category.resetMonths === 'cycle' || category.resetMonths === -1;
  const isNoReset = category.resetType === 'none' || category.resetMonths === 0 || category.resetMonths === '0';
  const customMonths = parseInt(category.resetMonths !== undefined ? category.resetMonths : resetPeriodMonths, 10) || 12;

  let activeHistory = [];
  let isResetApplied = false;

  if (isCycleReset && empCategoryHistory.length > 0) {
    // تصفير حسب الدورة الشهرية (دورة الرواتب المحددة)
    const lastViolation = empCategoryHistory[empCategoryHistory.length - 1];
    const lastDateStr = (lastViolation.date || lastViolation.createdAt || '').slice(0, 10);
    const currentDateStr = (targetDate || new Date().toISOString()).slice(0, 10);

    const lastCycleMonth = getActivePayrollMonth(orgSettings || {}, new Date(lastDateStr + 'T00:00:00'));
    const currentCycleMonth = getActivePayrollMonth(orgSettings || {}, new Date(currentDateStr + 'T00:00:00'));

    if (lastCycleMonth && currentCycleMonth && lastCycleMonth !== currentCycleMonth) {
      // المخالفة السابقة تقع في دورة شهرية سابقة -> يتم تصفير العداد والبدء من 1
      isResetApplied = true;
      activeHistory = [];
    } else {
      activeHistory = empCategoryHistory;
    }
  } else if (!isNoReset && customMonths > 0 && empCategoryHistory.length > 0) {
    // تصفير بعد مرور عدد الشهور المحددة من تاريخ آخر مخالفة
    const now = new Date(targetDate || new Date());
    const lastViolation = empCategoryHistory[empCategoryHistory.length - 1];
    const lastDate = new Date(lastViolation.createdAt || lastViolation.date || now);

    const diffMonths = (now.getFullYear() - lastDate.getFullYear()) * 12 + (now.getMonth() - lastDate.getMonth());

    if (diffMonths >= customMonths) {
      // مرّت فترة التصفير دون تكرار -> تصفير العداد والبدء من 1
      isResetApplied = true;
      activeHistory = [];
    } else {
      activeHistory = empCategoryHistory;
    }
  } else {
    // بدون تصفير (تراكمي دائم)
    activeHistory = empCategoryHistory;
  }

  const previousCount = activeHistory.length;
  const newCount = previousCount + 1;
  const lastViolationDate = empCategoryHistory.length > 0 ? (empCategoryHistory[empCategoryHistory.length - 1].date || empCategoryHistory[empCategoryHistory.length - 1].createdAt) : null;

  // استخراج درجة التصعيد المقابلة للعداد الجديد
  const escalations = category.escalation || [];
  let matchedEscalation = escalations.find((e) => e.occurrence === newCount);

  if (!matchedEscalation) {
    // إذا تجاوز السلم، نأخذ آخر مستوى محدد أو الافتراضي لما بعد ذلك
    matchedEscalation = escalations.find((e) => e.isDefaultBeyond) || escalations[escalations.length - 1] || {
      occurrence: newCount,
      action: 'إحالة للتحقيق واتخاذ الإجراء المناسب',
      type: 'investigation',
      deductionDays: 0,
      note: 'تجاوز سلم التكرار المعتاد'
    };
  }

  return {
    previousCount,
    newCount,
    lastViolationDate,
    isResetApplied,
    category,
    rule,
    matchedEscalation,
    suggestedAction: matchedEscalation.action,
    deductionDays: matchedEscalation.deductionDays || 0,
    historyList: empCategoryHistory
  };
}

/**
 * حساب ملخص العدادات لجميع الفئات لموظف معين
 */
export function getEmployeeDisciplinarySummary(employeeId, allRequests = [], disciplinaryPolicy = DEFAULT_DISCIPLINARY_CATEGORIES) {
  const policy = (disciplinaryPolicy && disciplinaryPolicy.length > 0) ? disciplinaryPolicy : DEFAULT_DISCIPLINARY_CATEGORIES;
  const summary = {};

  (policy || []).filter(Boolean).forEach((cat) => {
    if (!cat || !cat.id) return;
    const counterInfo = calculateViolationCounter({
      employeeId,
      categoryId: cat.id,
      allRequests,
      disciplinaryPolicy: policy
    });

    summary[cat.id] = {
      categoryId: cat.id,
      categoryCode: cat.code || '',
      categoryName: cat.name || '',
      color: cat.color || '#64748b',
      activeCount: counterInfo?.previousCount || 0,
      lastViolationDate: counterInfo?.lastViolationDate || null,
      nextEscalationAction: counterInfo?.suggestedAction || 'تنبيه موثق',
      totalRecorded: counterInfo?.historyList?.length || 0
    };
  });

  return summary;
}

/**
 * جمع كافة معرفات الفرع (معرفات رقمية، أكواد، أسماء، أسماء مستخدمين)
 * لضمان مطابقة دقيقة لا تترك ثغرات باختلاف الحقول (id, branchId, code, branchCode, name, username)
 */
export function getBranchIdentifiers(branchObj, allBranches = []) {
  if (!branchObj) {
    return {
      ids: new Set(),
      codes: new Set(),
      names: new Set(),
      branch: null
    };
  }

  const bIdFromObj = branchObj.id || branchObj.branchId || '';
  const bCodeFromObj = branchObj.branchCode || branchObj.code || '';
  const bNameFromObj = String(branchObj.name || '').trim().toLowerCase();
  const bUserFromObj = String(branchObj.username || '').trim().toLowerCase();

  const matched = (allBranches || []).find((b) => {
    if (!b) return false;
    if (bIdFromObj && String(b.id) === String(bIdFromObj)) return true;
    if (bCodeFromObj && (String(b.branchCode || '') === String(bCodeFromObj) || String(b.code || '') === String(bCodeFromObj))) return true;
    if (bNameFromObj && String(b.name || '').trim().toLowerCase() === bNameFromObj) return true;
    if (bUserFromObj && String(b.username || '').trim().toLowerCase() === bUserFromObj) return true;
    return false;
  });

  const ids = new Set(
    [
      branchObj.id,
      branchObj.branchId,
      matched?.id,
      matched?.branchId
    ]
      .filter(Boolean)
      .map(String)
  );

  const codes = new Set(
    [
      branchObj.branchCode,
      branchObj.code,
      matched?.branchCode,
      matched?.code
    ]
      .filter(Boolean)
      .map(String)
  );

  const names = new Set(
    [
      branchObj.name,
      matched?.name
    ]
      .filter(Boolean)
      .map((s) => String(s).trim().toLowerCase())
  );

  return { ids, codes, names, branch: matched || branchObj };
}

/**
 * التحقق الحازم من انتماء الموظف للفرع المحدد
 * يفحص: branchId, branchCode, branch, branchName بالإضافة لقائمة الفروع المتعددة branchesDetails
 */
export function isEmployeeInBranch(emp, branchIdentifiers) {
  if (!emp || !branchIdentifiers) return false;
  const { ids, codes, names } = branchIdentifiers;
  if (ids.size === 0 && codes.size === 0 && names.size === 0) return false;

  // 1. Direct branchId
  if (emp.branchId && ids.has(String(emp.branchId))) return true;

  // 2. Direct branchCode
  if (emp.branchCode && (codes.has(String(emp.branchCode)) || ids.has(String(emp.branchCode)))) return true;
  if (emp.branchId && codes.has(String(emp.branchId))) return true;

  // 3. Direct branch name
  if (emp.branch && names.has(String(emp.branch).trim().toLowerCase())) return true;
  if (emp.branchName && names.has(String(emp.branchName).trim().toLowerCase())) return true;

  // 4. Multi-branch assignments (branchesDetails)
  if (Array.isArray(emp.branchesDetails)) {
    return emp.branchesDetails.some((bd) => {
      if (!bd) return false;
      if (bd.isResigned || bd.resigned || bd.status === 'resigned' || bd.status === 'cycle_terminated' || bd.status === 'terminated' || bd.isTerminatedInCycle) return false;
      if (bd.branchId && ids.has(String(bd.branchId))) return true;
      if (bd.branchCode && (codes.has(String(bd.branchCode)) || ids.has(String(bd.branchCode)))) return true;
      if (bd.branchId && codes.has(String(bd.branchId))) return true;
      if (bd.branchName && names.has(String(bd.branchName).trim().toLowerCase())) return true;
      return false;
    });
  }

  return false;
}

/**
 * التحقق مما إذا كان الموظف هو مدير الفرع الحالي أو يحمل صفة إدارية
 * لاستبعاده بشكل قاطع من قائمة الموظفين الخاضعين لتوثيق المخالفات بواسطة نفسه
 */
export function isBranchManagerEmployee(emp, branchObj) {
  if (!emp) return false;
  const empIdStr = String(emp.id || '').trim();
  const empCodeStr = String(emp.code || '').trim();
  const empUserStr = String(emp.username || '').trim().toLowerCase();
  const empNameStr = String(emp.name || '').trim().toLowerCase();

  if (branchObj) {
    const mgrIds = [
      branchObj.managerId,
      branchObj.manager_id,
      branchObj.managerEmpId
    ].filter(Boolean).map((v) => String(v).trim());
    if (mgrIds.some((id) => empIdStr === id || empCodeStr === id)) return true;

    const mgrCodes = [
      branchObj.managerCode,
      branchObj.manager_code
    ].filter(Boolean).map((v) => String(v).trim());
    if (mgrCodes.some((code) => empCodeStr === code || empIdStr === code)) return true;

    if (branchObj.manager && typeof branchObj.manager === 'object') {
      const m = branchObj.manager;
      if (m.id && String(m.id).trim() === empIdStr) return true;
      if (m.code && String(m.code).trim() === empCodeStr) return true;
    }

    const mgrName = String(branchObj.managerName || '').trim().toLowerCase();
    if (mgrName && empNameStr === mgrName) return true;

    const bUser = String(branchObj.username || '').trim().toLowerCase();
    if (bUser && (empUserStr === bUser || empCodeStr.toLowerCase() === bUser)) return true;
  }

  if (emp.isBranchManager === true || emp.isManager === true || emp.is_manager === true) return true;
  if (emp.role === 'branch_manager' || emp.role === 'manager' || emp.role === 'branch') return true;

  if (emp.jobTitle) {
    const t = String(emp.jobTitle).trim().toLowerCase();
    if (t.includes('مدير') || t.includes('manager')) return true;
  }

  return false;
}
