/**
 * server/outstock-whatsapp-templates.js
 * ══════════════════════════════════════════════════════════════════════════════
 * الكتالوج الموحد ومحرك التصيير (Template Rendering Engine) لجميع قوالب الواتساب
 * الخاصة بنظام إدارة النواقص والمشتريات (OutStock Handling System).
 * يدعم:
 * - كافة رسائل العملاء والفواتير والمحفظة والمرتجعات
 * - توجيه الطلبات لإدارة المشتريات ومسؤول التجميل
 * - ردود المشتريات وإشعارات إعادة التوفير للفروع
 * - تصعيد الشكاوى والمرتجعات للمالك
 * - قوالب البث الإداري والترويجي والتقرير الشامل لمراقبة النظام
 * ══════════════════════════════════════════════════════════════════════════════
 */

export const OUTSTOCK_TEMPLATE_GROUPS = [
  {
    id: 'customers',
    title: 'العملاء والفواتير والاستعلامات',
    icon: '👥',
    description: 'قوالب التواصل مع العملاء لتأكيد الحجز، جاهزية الدواء، الفواتير، البدائل، والاستعلامات'
  },
  {
    id: 'wallet_returns',
    title: 'محفظة العميل واسترداد المرتجعات',
    icon: '💳',
    description: 'إشعارات شحن وسحب المحفظة، أكواد الأمان OTP و QR، وإشعارات استرداد العربون'
  },
  {
    id: 'routing_alerts',
    title: 'توجيه الطلبات للمشتريات والتجميل',
    icon: '🎯',
    description: 'الإشعارات الآلية الصادرة فور تسجيل طلب جديد أو تعديل صنف بالصيدلية'
  },
  {
    id: 'procurement_to_branch',
    title: 'ردود المشتريات وإعادة التوفير للفروع',
    icon: '📦',
    description: 'قرارات المشتريات المجمعة، إعادة توفر النواقص، الشحنات، والرد على الاستعلامات'
  },
  {
    id: 'owner_escalations',
    title: 'الشكاوى والتصعيد والمرتجعات الإدارية',
    icon: '🚨',
    description: 'التنبيهات السيادية للمالك وإخطارات المرتجعات بين الفروع والمشتريات'
  },
  {
    id: 'broadcast_monitoring',
    title: 'البث الإداري والتسويق ومراقبة النظام',
    icon: '📊',
    description: 'تعميمات المالك للفروع، حملات مستحضرات التجميل، وقالب التقرير الشامل لمراقبة النظام'
  }
];

export const OUTSTOCK_TEMPLATE_CATALOG = [
  // ── 1. العملاء والفواتير والاستعلامات ────────────────────────────────────────
  {
    key: 'order_confirmation',
    group: 'customers',
    channel: 'branch_to_customer',
    title: '📦 تأكيد حجز طلب دواء وعربون',
    description: 'يُستخدم في مركز واتساب الصيدلية لتأكيد تسجيل طلب العميل ومبلغ العربون وموعد التوفر.',
    variables: ['customer_name', 'order_number', 'branch_name', 'remaining_amount', 'paid_amount', 'total_amount', 'expected_pickup_date'],
    sampleData: {
      customer_name: 'أحمد محمود',
      order_number: 'ORD-2045',
      branch_name: 'فرع المعادي',
      remaining_amount: '150.00',
      paid_amount: '100.00',
      total_amount: '250.00',
      expected_pickup_date: 'اليوم 08:00 م'
    },
    defaultText: `السلام عليكم ورحمة الله وبركاته،

أهلاً بك أستاذ/ة *{customer_name}* 🌸
نود تأكيد استلام طلب حجز وتوفير الأدوية رقم (*#{order_number}*) لدى *{branch_name}*.

المتبقي عند الاستلام: *{remaining_amount} ج.م*
موعد التوفر المتوقع: *{expected_pickup_date}*

سوف نقوم بإشعاركم فور وصول الدواء للفرع مباشرة. نشكر ثقتكم بنا 💊`
  },
  {
    key: 'order_arrived',
    group: 'customers',
    channel: 'branch_to_customer',
    title: '🎉 إشعار توفر الدواء وجاهزيته بالفرع',
    description: 'يُرسل للعميل لإبلاغه بوصول كامل أصناف طلبه وجاهزيتها للاستلام من الفرع.',
    variables: ['customer_name', 'order_number', 'branch_name', 'remaining_amount', 'status_details'],
    sampleData: {
      customer_name: 'أحمد محمود',
      order_number: 'ORD-2045',
      branch_name: 'فرع المعادي',
      remaining_amount: '150.00',
      status_details: 'نود إبلاغك بتوفر كامل أصناف طلبك الدوائي وجاهزيته للاستلام الآن.'
    },
    defaultText: `السلام عليكم ورحمة الله وبركاته،

بشرى سارة أستاذ/ة *{customer_name}* ✨
يسعدنا إبلاغك بأن طلبك الدوائي رقم (*#{order_number}*) أصبح متوفراً الآن لدى *{branch_name}* وجاهز للاستلام في أي وقت!

المبلغ المتبقي للتحصيل: *{remaining_amount} ج.م*
يرجى إبراز هذا الإيصال عند الحضور.

دمتم بصحة وعافية دائماً 🌿`
  },
  {
    key: 'order_status_manual_followup',
    group: 'customers',
    channel: 'branch_to_customer',
    title: '📲 متابعة حالة طلب العميل (زر الواتساب السريع)',
    description: 'يُستخدم من جدول الطلبات أو متابعة المشتريات بالفرع لإخطار العميل بحالة الأصناف المتوفرة أو الناقصة.',
    variables: ['customer_name', 'order_number', 'branch_name', 'remaining_amount', 'status_details'],
    sampleData: {
      customer_name: 'سارة علي',
      order_number: 'ORD-2048',
      branch_name: 'فرع مدينة نصر',
      remaining_amount: '85.00',
      status_details: 'نود إبلاغك بتوفر أصناف من طلبك الدوائي لدى فرع مدينة نصر وجاهزة للاستلام.'
    },
    defaultText: `السلام عليكم ورحمة الله وبركاته،

أهلاً بك أ/ {customer_name}
{status_details}

رقم الطلب: #{order_number}
المتبقي عند الاستلام: {remaining_amount} ج.م

نسعد دائماً بخدمتكم وتوفير كافة احتياجاتكم الطبية.`
  },
  {
    key: 'order_partial_delivery',
    group: 'customers',
    channel: 'branch_to_customer',
    title: '📦 إشعار التسليم الجزئي والأصناف المتبقية',
    description: 'يُرسل للعميل عند تسليم جزء من الطلب مع بقاء أصناف أخرى قيد المتابعة لدى المشتريات.',
    variables: ['customer_name', 'order_number', 'branch_name', 'remaining_items_list', 'reserved_deposit', 'remaining_amount'],
    sampleData: {
      customer_name: 'منى إبراهيم',
      order_number: 'ORD-2051',
      branch_name: 'فرع الدقي',
      remaining_items_list: '  1. *Ozempic 1mg Pen* (1 علبة)',
      reserved_deposit: '200.00',
      remaining_amount: '1450.00'
    },
    defaultText: `أهلاً بك أ/ *{customer_name}* 🌸
من *{branch_name}*:
نحيطكم علماً بأنه تم تسليم الأصناف المتوفرة من طلبكم #{order_number} بنجاح.

📦 *الأصناف المتبقية قيد المتابعة مع إدارة المشتريات:*
{remaining_items_list}

💰 *العربون المحجوز للصنف المتبقي:* {reserved_deposit} ج.م
💵 *المبلغ المتبقي المتوقع عند الاستلام:* {remaining_amount} ج.م

🔔 سيتم إشعاركم فور ورود الصنف المتبقي للصيدلية مباشرة.`
  },
  {
    key: 'invoice_pdf_caption',
    group: 'customers',
    channel: 'branch_to_customer',
    title: '🧾 نص مرفق الفاتورة الرسمية (PDF)',
    description: 'النص المرافق لملف الفاتورة الرسمي المرسل بصيغة PDF عبر الواتساب للعميل.',
    variables: ['customer_name', 'order_number', 'branch_name', 'remaining_text', 'pickup_date_line'],
    sampleData: {
      customer_name: 'أحمد محمود',
      order_number: 'ORD-2045',
      branch_name: 'فرع المعادي',
      remaining_text: '150.00 ج.م',
      pickup_date_line: '\n📅 موعد الاستلام المتوقع: *2026-11-28*'
    },
    defaultText: `السلام عليكم ورحمة الله وبركاته،
أهلاً بك أ/ *{customer_name}* 🌸

مرفق لسيادتكم الفاتورة الرسمية / إيصال حجز وتوفير الدواء الخاص بكم من *{branch_name}* كملف PDF معتمد.

📋 رقم الإيصال: *#{order_number}*
💵 المبلغ المتبقي عند الاستلام: *{remaining_text}*{pickup_date_line}

نسعد دائماً بخدمتكم وتوفير كافة احتياجاتكم الطبية ✨`
  },
  {
    key: 'substitute_suggestion',
    group: 'customers',
    channel: 'branch_to_customer',
    title: '💡 اقتراح مثائل وبدائل مسجلة (Drug Eye)',
    description: 'رسالة اقتراح بديل رسمي بنفس المادة الفعالة عند نقص الصنف الأصلي بالسوق.',
    variables: ['customer_name', 'order_number', 'branch_name', 'medication_name', 'substitute_name', 'substitute_price', 'substitute_unit_price', 'substitute_company'],
    sampleData: {
      customer_name: 'خالد حسن',
      order_number: 'ORD-2059',
      branch_name: 'فرع الزمالك',
      medication_name: 'Augmentin 1g Tab',
      substitute_name: 'Hibiotic 1g 16 Tab',
      substitute_price: '118.00',
      substitute_unit_price: '59.00',
      substitute_company: 'آمون للأدوية'
    },
    defaultText: `السلام عليكم ورحمة الله وبركاته،

أهلاً بك أستاذ/ة *{customer_name}*،
بخصوص طلبكم رقم (*#{order_number}*) لصنف *{medication_name}*، نظراً لنقص الصنف الأصلي حالياً لدى الوكلاء والموزعين، نود إحاطتكم بتوفر البديل الرسمي المعتمد من هيئة الدواء بنفس المادة الفعالة والتركيز في *{branch_name}*:

⭐ *البديل المعتمد:* {substitute_name}
💵 *السعر الرسمي:* {substitute_price} ج.م
🏢 *الشركة المصنعة:* {substitute_company}

يسعدنا تواصلكم معنا لتأكيد حجز البديل الأنسب لكم 🏥`
  },
  {
    key: 'chronic_reminder',
    group: 'customers',
    channel: 'branch_to_customer',
    title: '⏰ تذكير شهري بأدوية الأمراض المزمنة',
    description: 'يُرسل للعملاء أصحاب الأدوية الشهرية المستمرة لتجهيز حصتهم مسبقاً.',
    variables: ['customer_name', 'branch_name'],
    sampleData: {
      customer_name: 'د. محمد فؤاد',
      branch_name: 'فرع المهندسين'
    },
    defaultText: `السلام عليكم ورحمة الله وبركاته،

عزيزنا أستاذ/ة *{customer_name}*،
حرصاً من *{branch_name}* على استمرار خطتكم العلاجية وصحتكم الغالية، نود تذكيركم بقرب موعد تجديد جرعتكم الشهرية من علاجكم الدائم.

تم تجهيز حصتكم مسبقاً في الفرع لتفادي أي نقص في السوق، ويسعدنا زيارتكم أو طلب التوصيل في أي وقت 🩺`
  },
  {
    key: 'inquiry_customer_notify',
    group: 'customers',
    channel: 'branch_to_customer',
    title: '🔔 إشعار استعلام وتوفير صنف للعميل',
    description: 'يُرسل من الخادم عند إبلاغ العميل بنتيجة الاستعلام عن دواء أو سعره بعد رد المشتريات.',
    variables: ['customer_name', 'branch_name', 'medication_name', 'quantity', 'unit', 'reply_status', 'reply_section', 'deposit_section', 'date'],
    sampleData: {
      customer_name: 'نهى كريم',
      branch_name: 'فرع المعادي',
      medication_name: 'Concor 5mg Tab',
      quantity: '2',
      unit: 'علبة',
      reply_status: 'متوفر للتوفير ✅',
      reply_section: '💵 *السعر المعتمد:* 72.00 ج.م\n📋 *إفادة إدارة المشتريات:*\n"متوفر بالمخزن وسيصل الفرع غداً"\n━━━━━━━━━━━━━━━━━━━━━━━━━━\n',
      deposit_section: '',
      date: '27/11/2026'
    },
    defaultText: `🔔 *إشعار استعلام وتوفير صنف*
🏢 *{branch_name}*
━━━━━━━━━━━━━━━━━━━━━━━━━━
مرحباً بك أستاذ/ة *{customer_name}* 🌹
بخصوص استفساركم عن الصنف:
💊 *الصنف:* *{medication_name}*
📦 *الكمية:* {quantity} {unit}
📊 *الحالة:* {reply_status}
━━━━━━━━━━━━━━━━━━━━━━━━━━
{reply_section}{deposit_section}💬 *لتأكيد حجز الصنف أو لأي استفسار آخر، يسعدنا تواصلكم أو زيارة الصيدلية.*
📅 {date} - نسعد دائماً بخدمتكم! ✨`
  },

  // ── 2. محفظة العميل واسترداد المرتجعات ─────────────────────────────────────
  {
    key: 'wallet_adjust_notice',
    group: 'wallet_returns',
    channel: 'branch_to_customer',
    title: '🧾 إشعار حركة محفظة العميل (شحن / سحب)',
    description: 'يُرسل تلقائياً للعميل عند إيداع أو خصم مبلغ من محفظته الدوائية.',
    variables: ['branch_name', 'customer_name', 'action_text', 'amount', 'payment_method', 'previous_balance', 'new_balance', 'receipt_number', 'employee_name'],
    sampleData: {
      branch_name: 'فرع المعادي',
      customer_name: 'أحمد محمود',
      action_text: 'تم إيداع مبلغ',
      amount: '150.00',
      payment_method: 'نقدي',
      previous_balance: '50.00',
      new_balance: '200.00',
      receipt_number: 'RCP-WAL-102938',
      employee_name: 'د. كريم عادل'
    },
    defaultText: `🧾 *إشعار محفظة العميل - {branch_name}*

أهلاً بك أ/ {customer_name}
{action_text}: *{amount} ج.م*
وسيلة المعاملة: *{payment_method}*
الرصيد السابق: {previous_balance} ج.م
الرصيد الحالي بالمحفظة: *{new_balance} ج.م*
رقم الإيصال: {receipt_number}
الموظف المسؤول: {employee_name}

نسعد دائماً بخدمتكم وتوفير كافة احتياجاتكم!`
  },
  {
    key: 'wallet_otp_code',
    group: 'wallet_returns',
    channel: 'branch_to_customer',
    title: '🔐 رمز التحقق OTP للسحب من المحفظة',
    description: 'رسالة إرسال كود OTP المكون من 4 أرقام لتوثيق السحب من رصيد العميل.',
    variables: ['customer_name', 'amount_line', 'otp_code'],
    sampleData: {
      customer_name: 'أحمد محمود',
      amount_line: 'المبلغ المطلوب سحبه: *100.00 ج.م*\n',
      otp_code: '4829'
    },
    defaultText: `🔐 *كود الأمان للتحقق من عملية السحب من محفظتك الدوائية:*

أهلاً بك أ/ {customer_name}
{amount_line}كود الـ OTP الخاص بك: *{otp_code}*

يرجى تزويد الصيدلي بهذا الكود لتأكيد عملية السحب بأمان.
⏱️ هذا الرمز صالح لمدة 10 دقائق فقط.`
  },
  {
    key: 'wallet_qr_code',
    group: 'wallet_returns',
    channel: 'branch_to_customer',
    title: '🔐 رمز QR المشفر للسحب من المحفظة',
    description: 'رسالة مرافقة لصورة QR Code للسحب الآمن من محفظة العميل بالفرع.',
    variables: ['customer_name', 'amount_line', 'qr_token'],
    sampleData: {
      customer_name: 'أحمد محمود',
      amount_line: 'المبلغ المطلوب سحبه: *100.00 ج.م*\n',
      qr_token: 'SEC-QR-2026-A91F'
    },
    defaultText: `🔐 *رمز QR المعتمد للسحب من محفظتك الدوائية:*

أهلاً بك أ/ {customer_name}
{amount_line}كود الرمز المباشر: *{qr_token}*

يرجى إبراز رمز الـ QR للصيدلي لمسحه بجهاز الباركود بالفرع لتأكيد صرف الرصيد بأمان.
⏱️ هذا الرمز صالح لمدة 10 دقائق فقط.`
  },
  {
    key: 'return_wallet_refund',
    group: 'wallet_returns',
    channel: 'branch_to_customer',
    title: '↩️ إشعار استرداد عربون المرتجع للمحفظة',
    description: 'يُرسل للعميل فور إرجاع عربونه إلى محفظته نتيجة تسجيل طلب مرتجع.',
    variables: ['branch_name', 'customer_name', 'refund_amount', 'order_number', 'return_reason', 'previous_balance', 'new_balance', 'receipt_number', 'employee_name'],
    sampleData: {
      branch_name: 'فرع الدقي',
      customer_name: 'منى إبراهيم',
      refund_amount: '120.00',
      order_number: 'ORD-2031',
      return_reason: 'تغيير الخطة العلاجية من الطبيب',
      previous_balance: '0.00',
      new_balance: '120.00',
      receipt_number: 'RCP-RET-551209',
      employee_name: 'د. سلمى'
    },
    defaultText: `🧾 *إشعار استرداد مالي لمحفظتك الدوائية - {branch_name}*

أهلاً بك أ/ {customer_name}
تمت إضافة مبلغ العربون المسترد: *{refund_amount} ج.م* إلى محفظتك الإلكترونية بنجاح.
بناءً على طلب مرتجع للطلب رقم: *#{order_number}*
سبب الإرجاع: {return_reason}
الرصيد السابق: {previous_balance} ج.م
الرصيد الحالي بالمحفظة: *{new_balance} ج.م*
رقم الإيصال: {receipt_number}
الموظف المسؤول: {employee_name}

نسعد دائماً بخدمتكم وتوفير كافة احتياجاتكم!`
  },

  // ── 3. توجيه الطلبات للمشتريات والتجميل ──────────────────────────────────────
  {
    key: 'new_med_order_to_procurement',
    group: 'routing_alerts',
    channel: 'branch_to_procurement',
    title: '💊 إشعار طلب نواقص أدوية جديد لإدارة المشتريات',
    description: 'يُرسل تلقائياً لرقم مدير المشتريات عند تسجيل طلب أدوية/مستلزمات بالفرع (مع سرية بيانات العميل).',
    variables: ['branch_name', 'order_number', 'pharmacist_name', 'items_list', 'paid_amount', 'remaining_amount', 'total_amount', 'notes_line', 'time'],
    sampleData: {
      branch_name: 'فرع المعادي',
      order_number: 'ORD-2060',
      pharmacist_name: 'د. يوسف طارق',
      items_list: '  1. Panadol Extra 24 Tab (2 علبة)',
      paid_amount: '50.00',
      remaining_amount: '90.00',
      total_amount: '140.00',
      notes_line: '📝 *ملاحظات الطلب:* عميل مستعجل اليوم\n',
      time: '02:15 م'
    },
    defaultText: `💊 *طلب نواقص أدوية جديد وارد لإدارة المشتريات!*
🏢 *الفرع:* {branch_name}
📋 *رقم الطلب:* #{order_number}
👤 *الصيدلي المسجل:* {pharmacist_name}
📦 *الأصناف المطلوبة:*
{items_list}
💰 *العربون المدفوع:* {paid_amount} ج.م
💵 *المبلغ المتبقي:* {remaining_amount} ج.م
🏷️ *إجمالي الطلب:* {total_amount} ج.م
{notes_line}⏰ *التوقيت:* {time}`,
    partDefinitions: [
      { key: 'showBranchInfo', label: 'بيانات الفرع ورقم الطلب', defaultValue: true },
      { key: 'showPharmacist', label: 'اسم الصيدلي المسجل', defaultValue: true },
      { key: 'showShortCode', label: 'أكواد الرد السريع [Pxxx]', defaultValue: true },
      { key: 'showFinancials', label: 'تفاصيل العربون والمتبقي والإجمالي', defaultValue: true },
      { key: 'showNotes', label: 'ملاحظات الطلب', defaultValue: true },
      { key: 'showPortalLink', label: 'رابط بطاقة القرار السريع', defaultValue: true }
    ]
  },
  {
    key: 'new_cosmetics_order_to_officer',
    group: 'routing_alerts',
    channel: 'branch_to_cosmetics',
    title: '💄 إشعار طلب مستحضرات تجميل لمسؤول التجميل',
    description: 'يُرسل حصرياً لرقم مسؤول مستحضرات التجميل عند وجود أصناف تجميل بالطلب.',
    variables: ['branch_name', 'order_number', 'pharmacist_name', 'items_list', 'paid_amount', 'remaining_amount', 'total_amount', 'notes_line', 'time'],
    sampleData: {
      branch_name: 'فرع الزمالك',
      order_number: 'ORD-2061',
      pharmacist_name: 'د. ندى محمود',
      items_list: '  1. La Roche-Posay Anthelios SPF50+ (1 علبة) [مستحضر تجميل]',
      paid_amount: '200.00',
      remaining_amount: '650.00',
      total_amount: '850.00',
      notes_line: '',
      time: '02:30 م'
    },
    defaultText: `💄 *طلب نواقص مستحضرات تجميل جديد وارد!*
🏢 *الفرع:* {branch_name}
📋 *رقم الطلب:* #{order_number}
👤 *الصيدلي المسجل:* {pharmacist_name}
📦 *الأصناف المطلوبة:*
{items_list}
💰 *العربون المدفوع:* {paid_amount} ج.م
💵 *المبلغ المتبقي:* {remaining_amount} ج.م
🏷️ *إجمالي الطلب:* {total_amount} ج.م
{notes_line}⏰ *التوقيت:* {time}`,
    partDefinitions: [
      { key: 'showBranchInfo', label: 'بيانات الفرع ورقم الطلب', defaultValue: true },
      { key: 'showPharmacist', label: 'اسم الصيدلي المسجل', defaultValue: true },
      { key: 'showShortCode', label: 'أكواد الرد السريع [Pxxx]', defaultValue: true },
      { key: 'showFinancials', label: 'تفاصيل العربون والمتبقي والإجمالي', defaultValue: true },
      { key: 'showNotes', label: 'ملاحظات الطلب', defaultValue: true },
      { key: 'showPortalLink', label: 'رابط بطاقة القرار السريع', defaultValue: true }
    ]
  },
  {
    key: 'order_item_modified_procurement',
    group: 'routing_alerts',
    channel: 'branch_to_procurement',
    title: '🔄 تنبيه تعديل صنف دوائي بالطلب (للمشتريات)',
    description: 'يُرسل تلقائياً لمدير المشتريات عند قيام الصيدلية بتعديل أو استبدال صنف دوائي في طلب عميل.',
    variables: ['branch_name', 'order_number', 'pharmacist_name', 'time', 'date', 'pickup_branch_line', 'modified_details', 'current_items_list', 'paid_amount', 'remaining_amount', 'total_amount', 'notes_line'],
    sampleData: {
      branch_name: 'فرع مدينة نصر',
      order_number: 'ORD-2040',
      pharmacist_name: 'د. عمر حسن',
      time: '03:10 م',
      date: '27/11/2026',
      pickup_branch_line: '',
      modified_details: '  1. *الصنف الجديد المعدل:* Concor 5mg\n     📦 الكمية المطلوبة: 2 علبة\n     ↩️ الصنف السابق قبل التعديل: ~Concor 10mg~',
      current_items_list: '  1. Concor 5mg (2 علبة)',
      paid_amount: '50.00',
      remaining_amount: '94.00',
      total_amount: '144.00',
      notes_line: ''
    },
    defaultText: `🔄 *تنبيه: تم تعديل صنف دوائي في طلب نواقص عميل من قِبل الصيدلية!*
━━━━━━━━━━━━━━━━━━━
🏢 *الفرع:* {branch_name}
📋 *رقم الطلب:* #{order_number}
👤 *الصيدلي المسؤول:* {pharmacist_name}
⏰ *وقت التعديل:* {time} ({date})
{pickup_branch_line}━━━━━━━━━━━━━━━━━━━
✏️ *بيانات الصنف الذي تم تغييره / تعديله:*
{modified_details}
━━━━━━━━━━━━━━━━━━━
📦 *قائمة أصناف الأدوية بالطلب:*
{current_items_list}
💰 *العربون:* {paid_amount} ج.م | *المتبقي:* {remaining_amount} ج.م | *الإجمالي:* {total_amount} ج.م
{notes_line}━━━━━━━━━━━━━━━━━━━
⚠️ *تنبيه لإدارة المشتريات:* تم تعديل صنف في هذا الطلب وإعادة إرساله من قِبل الصيدلية، يرجى اعتماده وتوفيره بناءً على الصنف الجديد المعدل.`
  },
  {
    key: 'order_item_modified_cosmetics',
    group: 'routing_alerts',
    channel: 'branch_to_cosmetics',
    title: '💄 تنبيه تعديل صنف تجميل بالطلب (لمسؤول التجميل)',
    description: 'يُرسل حصرياً لمسؤول التجميل عند تعديل صنف تجميل في طلب العميل.',
    variables: ['branch_name', 'order_number', 'pharmacist_name', 'time', 'date', 'pickup_branch_line', 'modified_details', 'current_items_list', 'paid_amount', 'remaining_amount', 'total_amount', 'notes_line'],
    sampleData: {
      branch_name: 'فرع الزمالك',
      order_number: 'ORD-2061',
      pharmacist_name: 'د. ندى محمود',
      time: '03:20 م',
      date: '27/11/2026',
      pickup_branch_line: '',
      modified_details: '  1. *الصنف الجديد المعدل:* Bioderma Sensibio 500ml [مستحضر تجميل]\n     📦 الكمية المطلوبة: 1 علبة',
      current_items_list: '  1. Bioderma Sensibio 500ml (1 علبة)',
      paid_amount: '200.00',
      remaining_amount: '450.00',
      total_amount: '650.00',
      notes_line: ''
    },
    defaultText: `💄 *تنبيه: تم تعديل صنف مستحضرات تجميل في طلب العميل!*
━━━━━━━━━━━━━━━━━━━
🏢 *الفرع:* {branch_name}
📋 *رقم الطلب:* #{order_number}
👤 *الصيدلي المسؤول:* {pharmacist_name}
⏰ *وقت التعديل:* {time} ({date})
{pickup_branch_line}━━━━━━━━━━━━━━━━━━━
✏️ *بيانات الصنف الذي تم تغييره / تعديله:*
{modified_details}
━━━━━━━━━━━━━━━━━━━
📦 *قائمة أصناف مستحضرات التجميل بالطلب:*
{current_items_list}
💰 *العربون:* {paid_amount} ج.م | *المتبقي:* {remaining_amount} ج.م | *الإجمالي:* {total_amount} ج.م
{notes_line}━━━━━━━━━━━━━━━━━━━
⚠️ *تنبيه لمسؤول مستحضرات التجميل:* تم تعديل صنف تجميل في هذا الطلب من قِبل الصيدلية، يرجى اعتماده وتوفيره.`
  },

  // ── 4. ردود المشتريات وإعادة التوفير للفروع ──────────────────────────────────
  {
    key: 'procurement_decision_report',
    group: 'procurement_to_branch',
    channel: 'procurement_to_branch',
    title: '📋 إشعار قرارات إدارة المشتريات المجمع للفرع',
    description: 'التقرير الآلي الذي يصل لواتساب الفرع فور بت المشتريات في الأصناف (متوفر، معدل الكمية، غير متوفر + بدائل).',
    variables: ['branch_name', 'replier_name', 'date', 'time', 'decisions_sections', 'pending_notice'],
    sampleData: {
      branch_name: 'فرع المعادي',
      replier_name: 'أ. محمود المشتريات',
      date: '27/11/2026',
      time: '04:00 م',
      decisions_sections: '✅ *أولاً: الأصناف التي تم توفيرها (مشحونة لرصيد الفرع):*\n  1. *Panadol Extra* - الكمية: (2 علبة) [طلب #ORD-2060]\n',
      pending_notice: ''
    },
    defaultText: `📋 *إشعار قرارات إدارة المشتريات والتوريدات*
🏢 *صيدلية:* {branch_name}
👤 *المسؤول:* {replier_name}
📅 {date} - ⏰ {time}
━━━━━━━━━━━━━━━━━━━━━━━━━━
تحية طيبة زملاءنا الأفاضل،
نفيدكم بنتائج فحص واعتماد طلبات النواقص المحولة لإدارة المشتريات:

{decisions_sections}{pending_notice}━━━━━━━━━━━━━━━━━━━━━━━━━━
يرجى فتح شاشة الطلبات والنواقص بالمنظومة لمطابقة الأرصدة وتحديث بيانات المرضى.
مع تحيات إدارة المشتريات والتوريدات 🌸`
  },
  {
    key: 'restocked_item_branch_alert',
    group: 'procurement_to_branch',
    channel: 'procurement_to_branch',
    title: '🔔 إشعار إعادة توفير صنف ناقص للفرع',
    description: 'يُرسل تلقائياً للفرع عند إعلان المشتريات إعادة توفر صنف كان عجزاً سوقياً وله عملاء منتظرون.',
    variables: ['branch_name', 'medication_name', 'unit_name', 'replier_name', 'date', 'time', 'waiting_customers_line'],
    sampleData: {
      branch_name: 'فرع المعادي',
      medication_name: 'Eltroxin 50mcg 100 Tab',
      unit_name: 'علبة',
      replier_name: 'أ. محمود المشتريات',
      date: '27/11/2026',
      time: '04:30 م',
      waiting_customers_line: '👥 يوجد (3) عميل مسجل بانتظار هذا الصنف بفرعكم.\n'
    },
    defaultText: `🔔 *إشعار إعادة توفير صنف ناقص من إدارة المشتريات*
🏢 *صيدلية:* {branch_name}
💊 *الصنف:* {medication_name}
📦 *الوحدة:* ({unit_name})
👤 *المسؤول:* {replier_name}
📅 {date} - ⏰ {time}
━━━━━━━━━━━━━━━━━━━━━━━━━━
تحية طيبة زملاءنا الأعزاء،
نفيدكم بأنه قد تم إعادة توفير الصنف المذكور أعلاه في المستودعات والأسواق بعد أن كان مسجلاً كـ "غير متوفر" في طلبات فرعكم سابقاً.
{waiting_customers_line}يرجى فتح شاشة الأصناف المعاد توفيرها بالمنظومة لمراجعة القائمة والتواصل مع العملاء لحجز وصرف طلباتهم.
مع تحيات إدارة المشتريات والتوريدات 🌸`
  },
  {
    key: 'medication_request_reply',
    group: 'procurement_to_branch',
    channel: 'procurement_to_branch',
    title: '💬 رد المشتريات على استفسار / تصحيح صنف للفرع',
    description: 'يُرسل لواتساب الفرع عند رد إدارة المشتريات على طلب استعلام أو تصحيح سعر صنف.',
    variables: ['branch_name', 'medication_name', 'request_type_label', 'replier_name', 'date', 'time', 'items_summary', 'reply_notes'],
    sampleData: {
      branch_name: 'فرع الدقي',
      medication_name: 'Clexane 40mg',
      request_type_label: 'استفسار وتصحيح صنف',
      replier_name: 'أ. محمود المشتريات',
      date: '27/11/2026',
      time: '05:00 م',
      items_summary: '📦 *الأصناف والأسعار المعتمدة:*\n  1. *Clexane 40mg* (2 علبة) - 210.00 ج.م [متاح للتوفير 🟢]\n━━━━━━━━━━━━━━━━━━━━━━━━━━\n',
      reply_notes: 'السعر المعتمد 210 ج.م ومتوفر للطلب الآن.'
    },
    defaultText: `💬 *إشعار رد إدارة المشتريات على استفسار/طلب صنف*
🏢 *صيدلية:* {branch_name}
💊 *الصنف:* *{medication_name}*
📋 *نوع المعاملة:* {request_type_label}
👤 *مسؤول المشتريات:* {replier_name}
📅 {date} - ⏰ {time}
━━━━━━━━━━━━━━━━━━━━━━━━━━
{items_summary}📝 *رد المشتريات وتفاصيل التوجيه:*
"{reply_notes}"
━━━━━━━━━━━━━━━━━━━━━━━━━━
يرجى مراجعة تبويب استعلامات وتصحيح الأصناف بالمنظومة لمزيد من التفاصيل.`
  },
  {
    key: 'new_item_approved_branch',
    group: 'procurement_to_branch',
    channel: 'procurement_to_branch',
    title: '⭐ اعتماد صنف جديد وإدراجه بالكتالوج الرسمي',
    description: 'يُرسل للفرع عند موافقة المشتريات على إدراج صنف جديد في قاعدة بيانات الأدوية.',
    variables: ['branch_name', 'medication_name', 'approved_price', 'replier_name', 'date', 'time'],
    sampleData: {
      branch_name: 'فرع المعادي',
      medication_name: 'Jardiance 10mg 30 Tab',
      approved_price: '795.00',
      replier_name: 'د. هاني المشتريات',
      date: '27/11/2026',
      time: '05:15 م'
    },
    defaultText: `⭐ *إشعار اعتماد صنف وإدراجه بالكتالوج الرسمي*
🏢 *صيدلية:* {branch_name}
💊 *اسم الصنف المعتمد:* *{medication_name}*
💵 *السعر المعتمد:* {approved_price} ج.م
👤 *المعتمد:* {replier_name}
📅 {date} - ⏰ {time}
━━━━━━━━━━━━━━━━━━━━━━━━━━
✅ تم إدراج الصنف بنجاح في قاعدة بيانات الأدوية الرسمية، وأصبح متاحاً للطلب بالاسم التجاري والسعر المعتمد.`
  },
  {
    key: 'proc_shipment_dispatched',
    group: 'procurement_to_branch',
    channel: 'procurement_to_branch',
    title: '🚚 إشعار خروج شحنة توريد للفرع (مركز المشتريات)',
    description: 'قالب جاهز في مركز واتساب المشتريات لإبلاغ الفرع بخروج شحنة الأدوية مع المندوب.',
    variables: ['branch_name', 'receipt_no', 'driver_name', 'driver_phone_line', 'arrival_estimate', 'medications_summary_block', 'date', 'time'],
    sampleData: {
      branch_name: 'فرع المعادي',
      receipt_no: 'DISP-4412',
      driver_name: 'أ. إبراهيم',
      driver_phone_line: '• هاتف المندوب: 01012345678\n',
      arrival_estimate: 'خلال ساعتين',
      medications_summary_block: '\n📦 *أبرز الأصناف المحملة:*\n- Panadol Extra (10 علب)\n',
      date: '27/11/2026',
      time: '05:30 م'
    },
    defaultText: `🚚 *إشعار شحن وتوريد نواقص أدوية إلى {branch_name}*
━━━━━━━━━━━━━━━━━━━━━━━━━━
تحية طيبة زملاءنا الأفاضل بصيدلية *{branch_name}*،
نفيدكم بخروج شحنة توريد النواقص المطلوبة لفرعكم وجاري التوصيل الآن.

📋 *بيانات الشحنة:*
• رقم إذن التوريد: *{receipt_no}*
• مندوب التوصيل: *{driver_name}*
{driver_phone_line}• وقت الوصول المتوقع: *{arrival_estimate}*
{medications_summary_block}
يرجى مطابقة الأصناف مع إذن الاستلام وتأكيد الاستلام فور وصول الشحنة.

مع تحيات إدارة المشتريات والتوريدات 🌸
📅 {date} - ⏰ {time}`
  },
  {
    key: 'proc_items_available',
    group: 'procurement_to_branch',
    channel: 'procurement_to_branch',
    title: '📦 إشعار توفير وتجهيز نواقص (مركز المشتريات)',
    description: 'قالب جاهز في مركز واتساب المشتريات لإبلاغ الفرع بتجهيز أصناف العملاء.',
    variables: ['branch_name', 'medications_summary_block'],
    sampleData: {
      branch_name: 'فرع الدقي',
      medications_summary_block: '💊 *الأصناف التي تم توفيرها:*\n- Concor 5mg (4 علب)\n\n'
    },
    defaultText: `📦 *إشعار توفير وتجهيز نواقص مطلوبة - صيدلية {branch_name}*
━━━━━━━━━━━━━━━━━━━━━━━━━━
الزملاء الصيادلة بفرع *{branch_name}*،
نود إبلاغكم بنجاح توفير أصناف النواقص التي تم تسجيلها لعملاء فرعكم عبر المنظومة.

{medications_summary_block}جاري إدراجها ضمن خطة الشحن والتوزيع للفرع.
يرجى مراجعة شاشة النواقص لتحديث حالة الطلبات.

إدارة المشتريات 🌸`
  },
  {
    key: 'proc_market_shortage',
    group: 'procurement_to_branch',
    channel: 'procurement_to_branch',
    title: '⚠️ تنبيه نقص صنف دوائي حرج في السوق',
    description: 'قالب مركز المشتريات لتحذير الفروع من نقص صنف عام من الشركة المصنعة مع اقتراح بديل.',
    variables: ['branch_name', 'medication_name', 'shortage_reason', 'expected_restock_date', 'suggested_substitute_block'],
    sampleData: {
      branch_name: 'فرع المعادي',
      medication_name: 'Insulatard Vial',
      shortage_reason: 'نقص عام من الشركة المستوردة',
      expected_restock_date: 'الأسبوع القادم',
      suggested_substitute_block: '💡 *البديل الموصى به طبياً (Drug Eye):*\nMixtard 30 Vial\n\n'
    },
    defaultText: `⚠️ *تنبيه بنقص صنف دوائي حرج في السوق المصري*
━━━━━━━━━━━━━━━━━━━━━━━━━━
عناية السادة الصيادلة بفرع *{branch_name}*،
نحيطكم علماً بوجود نقص عام من الشركة الموردة في الصنف:
👉 *{medication_name}*
• سبب النقص: {shortage_reason}
• موعد التوريد المتوقع: {expected_restock_date}

{suggested_substitute_block}⚠️ يُرجى عدم إعطاء مواعيد قريبة للعملاء لحين التأكيد الرسمي من المشتريات.

إدارة المشتريات والتوريدات 🩺`
  },
  {
    key: 'proc_substitute_advice',
    group: 'procurement_to_branch',
    channel: 'procurement_to_branch',
    title: '💡 تعميم بدائل ومثائل معتمدة بالمخزن الرئيسي',
    description: 'قالب مركز المشتريات لإبلاغ الفروع بتوفر بدائل معتمدة في المخزن الرئيسي.',
    variables: ['branch_name', 'medication_name', 'suggested_substitute'],
    sampleData: {
      branch_name: 'فرع مدينة نصر',
      medication_name: 'Augmentin 1g',
      suggested_substitute: 'Hibiotic 1g Tab'
    },
    defaultText: `💡 *تعميم بدائل ومثائل معتمدة متاحة بالمخزن الرئيسي*
━━━━━━━━━━━━━━━━━━━━━━━━━━
الزملاء الأعزاء بفرع *{branch_name}*،
نظراً لنقص بعض الأصناف، نود إعلامكم بتوفر البدائل والمثائل المعتمدة التالية في المخزن الرئيسي وجاهزة للصرف:

• الصنف الناقص: *{medication_name}*
• البديل المتاح: *{suggested_substitute}*

يمكنكم عرض البديل المعتمد على المرضى لتلبية احتياجاتهم الطبية فوراً.

إدارة المشتريات والتوريدات ✨`
  },
  {
    key: 'proc_general_announcement',
    group: 'procurement_to_branch',
    channel: 'procurement_to_branch',
    title: '📢 تعميم إداري من إدارة المشتريات',
    description: 'قالب عام من مركز المشتريات لمراسلة الفروع أو بث التوجيهات.',
    variables: ['branch_name', 'officer_name'],
    sampleData: {
      branch_name: 'فرع الزمالك',
      officer_name: 'أ. محمود المشتريات'
    },
    defaultText: `📢 *تعميم إداري من إدارة المشتريات*
━━━━━━━━━━━━━━━━━━━━━━━━━━
إلى صيدلية *{branch_name}*،

نرجو من حضراتكم التكرم بمراجعة رصيد النواقص وتأكيد الطلبيات المعلقة قبل موعد التوريد.

شاكرين ومقدرين حسن تعاونكم الدائم.
إدارة المشتريات والتوريدات - {officer_name}`
  },

  // ── 5. الشكاوى والتصعيد والمرتجعات الإدارية ──────────────────────────────────
  {
    key: 'complaint_to_owner',
    group: 'owner_escalations',
    channel: 'system_to_owner',
    title: '🚨 تنبيه شكوى عاجلة مصعدة للمالك',
    description: 'يُرسل فوراً لأرقام المالك عند تصعيد شكوى تأخر رد أو عدم توفر صنف من أحد الفروع.',
    variables: ['branch_name', 'order_number', 'reporter_name', 'complaint_type_label', 'items_list', 'paid_amount', 'remaining_amount', 'notes'],
    sampleData: {
      branch_name: 'فرع المعادي',
      order_number: 'ORD-2011',
      reporter_name: 'د. أحمد فؤاد',
      complaint_type_label: 'تأخر رد المشتريات على طلب العميل',
      items_list: '  1. Janumet 50/1000 (1 علبة)',
      paid_amount: '150.00',
      remaining_amount: '350.00',
      notes: 'العميل ينتظر منذ يومين دون إفادة'
    },
    defaultText: `🚨 *تنبيه شكوى عاجلة مصعدة من فرع ({branch_name})*
📋 *رقم الطلب:* #{order_number}
👤 *الصيدلي محرر الشكوى:* {reporter_name}
⚠️ *نوع الشكوى:* {complaint_type_label}
💊 *الأصناف المطلوبة بالطلب:*
{items_list}
💰 *العربون المدفوع:* {paid_amount} ج.م
💵 *المبلغ المتبقي:* {remaining_amount} ج.م
📝 *ملاحظات وتفاصيل الشكوى:* {notes}
⏳ *الحالة:* بانتظار رد وتوضيح مسؤول المشتريات وتوجيهاتكم بالمنظومة.`
  },
  {
    key: 'complaint_proc_reply_to_owner',
    group: 'owner_escalations',
    channel: 'procurement_to_owner',
    title: '💬 رد وتوضيح المشتريات على شكوى الفرع (للمالك)',
    description: 'يُرسل لأرقام المالك فور قيام مدير المشتريات بكتابة رده وتوضيحه على الشكوى المصعدة.',
    variables: ['branch_name', 'order_number', 'responder_name', 'items_block', 'procurement_reply'],
    sampleData: {
      branch_name: 'فرع المعادي',
      order_number: 'ORD-2011',
      responder_name: 'أ. محمود المشتريات',
      items_block: '💊 *الأصناف المطلوبة:*\n  1. Janumet 50/1000 (1 علبة)\n',
      procurement_reply: 'تم التواصل مع الموزع وسيتم التوريد خلال شحنة المساء.'
    },
    defaultText: `💬 *رد وتوضيح إدارة المشتريات على شكوى الفرع*
🏢 *الفرع المصعد:* {branch_name}
📋 *رقم الطلب:* #{order_number}
👤 *مسؤول المشتريات المجيب:* {responder_name}
{items_block}📝 *رد وتوضيح المشتريات:*
"{procurement_reply}"
⚖️ *الحالة الآن:* الشكوى بانتظار قراركم النهائي كمالك للمنظومة.`
  },
  {
    key: 'branch_order_complaint_to_owner',
    group: 'owner_escalations',
    channel: 'system_to_owner',
    title: '🚨 شكوى طلب فرع مصعدة للمالك والمشتريات',
    description: 'يُرسل فوراً لأرقام المالك عند تصعيد شكوى بخصوص طلب بضاعة فرع مرسل لإدارة المشتريات.',
    variables: ['branch_name', 'order_number', 'reporter_name', 'branch_request_reason', 'complaint_type_label', 'items_list', 'notes'],
    sampleData: {
      branch_name: 'فرع المعادي',
      order_number: 'BRN-MAIN-20261208-1042',
      reporter_name: 'د. أحمد فؤاد',
      branch_request_reason: 'نواقص مخزون الصيدلية (عجز رفوف)',
      complaint_type_label: 'تأخر رد المشتريات على طلب الفرع',
      items_list: '  1. Augmentin 1gm (5 علبة)',
      notes: 'الرفوف فارغة منذ صباح أمس ولم يتم توفير الصنف'
    },
    defaultText: `🚨 *شكوى عاجلة على طلب بضاعة فرع ({branch_name})*
🏢 *نوع الطلب:* طلب رصيد فرع داخلي
📋 *رقم الطلب:* #{order_number}
📌 *سبب الطلب:* {branch_request_reason}
👤 *الصيدلي محرر الشكوى:* {reporter_name}
⚠️ *سبب الشكوى:* {complaint_type_label}
💊 *الأصناف المعنية بالشكوى:*
{items_list}
📝 *تفاصيل الشكوى:* {notes}
⏳ *الحالة:* تم إرسالها للمالك وإدارة المشتريات للمتابعة والرد الفوري.`
  },
  {
    key: 'complaint_owner_reply_to_procurement',
    group: 'owner_escalations',
    channel: 'owner_to_procurement',
    title: '👑 توجيه ورد المالك على شكوى فرع (لإدارة المشتريات)',
    description: 'يُرسل فوراً لإدارة المشتريات عند قيام المالك بالرد أو إصدار توجيه على شكوى طلب فرع أو عميل.',
    variables: ['branch_name', 'order_number', 'order_type_label', 'owner_name', 'owner_reply', 'status_label'],
    sampleData: {
      branch_name: 'فرع المعادي',
      order_number: 'BRN-MAIN-20261208-1042',
      order_type_label: 'طلب فرع',
      owner_name: 'المالك',
      owner_reply: 'يرجى توفير الصنف فوراً من المورد الرئيسي أو تحويله من أقرب فرع وإفادتنا اليوم.',
      status_label: 'مفتوحة بانتظار تنفيذ التوجيه'
    },
    defaultText: `👑 *رد وتوجيه عاجل من المالك على شكوى ({order_type_label})*
🏢 *الفرع:* {branch_name}
📋 *رقم الطلب:* #{order_number}
👤 *بواسطة:* {owner_name}
📌 *الحالة:* {status_label}
━━━━━━━━━━━━━━━━━━
💬 *توجيه وقرار المالك:*
"{owner_reply}"
━━━━━━━━━━━━━━━━━━
يرجى الاطلاع داخل تبويب "شكاوى الفروع" بمنظومة OutStock وإضافة رد المتابعة.`
  },
  {
    key: 'inquiry_complaint_to_owner',
    group: 'owner_escalations',
    channel: 'system_to_owner',
    title: '🚨 تصعيد شكوى تأخر رد على استعلام صنف (للمالك)',
    description: 'يُرسل للمالك عند تصعيد تأخر رد المشتريات على استفسار صنف أو سعر.',
    variables: ['branch_name', 'medication_name', 'pharmacist_name', 'created_at', 'date', 'time', 'notes'],
    sampleData: {
      branch_name: 'فرع الدقي',
      medication_name: 'Ozempic 1mg',
      pharmacist_name: 'د. سارة',
      created_at: '26/11/2026 11:00 ص',
      date: '27/11/2026',
      time: '02:00 م',
      notes: 'تأخر غير مبرر في مراجعة وتوفير الصنف من قبل المشتريات'
    },
    defaultText: `🚨 *تنبيه سيادي - تصعيد شكوى تأخر رد المشتريات*
🏢 *الفرع المُصعّد:* {branch_name}
💊 *اسم الصنف المستعلم عنه:* *{medication_name}*
👤 *الصيدلي محرر الشكوى:* {pharmacist_name}
📅 *تاريخ إنشاء الاستعلام الأصلي:* {created_at}
⏰ *وقت التصعيد:* {date} - {time}
📝 *تفاصيل وملاحظات الصيدلي:*
"{notes}"
━━━━━━━━━━━━━━━━━━━━━━━━━━
يرجى التوجيه العاجل لإدارة المشتريات لحسم الاستعلام بالمنظومة.`
  },
  {
    key: 'return_created_to_procurement',
    group: 'owner_escalations',
    channel: 'branch_to_procurement',
    title: '🚨 إخطار المشتريات بطلب مرتجع عميل جديد',
    description: 'يُرسل لفريق المشتريات فور تسجيل طلب مرتجع بالفرع لاعتماده ومراجعته.',
    variables: ['branch_name', 'order_number', 'employee_name', 'employee_code', 'items_list', 'refund_amount', 'refund_destination', 'return_reason', 'datetime'],
    sampleData: {
      branch_name: 'فرع المعادي',
      order_number: 'ORD-2019',
      employee_name: 'د. عمر',
      employee_code: '104',
      items_list: '1. Plavix 75mg (1 علبة) - السبب: خطأ في الجرعة',
      refund_amount: '240.00',
      refund_destination: 'محفظة العميل',
      return_reason: 'تغيير وصفة الطبيب',
      datetime: '27/11/2026 04:20 م'
    },
    defaultText: `🚨 *طلب مرتجع جديد قيد الاعتماد من الفرع*

🏢 *الفرع:* {branch_name}
📋 *رقم الطلب:* #{order_number}
👤 *الصيدلي المسجل:* {employee_name} (كود: {employee_code})
📦 *الأصناف المرتجعة:*
{items_list}

💰 *إجمالي قيمة المرتجع:* {refund_amount} ج.م
🔄 *طريقة الاسترداد:* {refund_destination}
📝 *السبب العام للمرتجع:* {return_reason}
⏰ *التاريخ والتوقيت:* {datetime}

يرجى مراجعة تفاصيل المرتجع واعتماده أو رفضه في لوحة تحكم المشتريات.`
  },
  {
    key: 'return_approved_to_branch',
    group: 'owner_escalations',
    channel: 'procurement_to_branch',
    title: '↩️ إشعار الفرع باعتماد مرتجع عميل',
    description: 'يُرسل للفرع عند موافقة المشتريات على طلب المرتجع وتسوية العهدة.',
    variables: ['branch_name', 'order_number', 'customer_name', 'refund_amount', 'wallet_line', 'responder_name', 'date', 'time', 'items_list'],
    sampleData: {
      branch_name: 'فرع المعادي',
      order_number: 'ORD-2019',
      customer_name: 'أ. طارق',
      refund_amount: '240.00',
      wallet_line: '💳 *تسوية العربون:* تم إيداع (100.00 ج.م) بمحفظة العميل بنجاح\n',
      responder_name: 'أ. محمود المشتريات',
      date: '27/11/2026',
      time: '05:00 م',
      items_list: '  1. *Plavix 75mg* (1 علبة)\n'
    },
    defaultText: `↩️ *إشعار اعتماد مرتجع طلب عميل*
🏢 *صيدلية:* {branch_name}
📦 *رقم الطلب:* #{order_number}
👤 *العميل:* {customer_name}
💰 *المبلغ المسترد:* {refund_amount} ج.م
{wallet_line}👨‍💼 *المعتمد:* {responder_name}
📅 {date} - ⏰ {time}
━━━━━━━━━━━━━━━━━━━━━━━━━━
📋 *الأصناف المرتجعة:*
{items_list}━━━━━━━━━━━━━━━━━━━━━━━━━━
تم اعتماد المرتجع وتعديل العهدة والحسابات رسمياً بالمنظومة.`
  },
  {
    key: 'return_rejected_to_owner',
    group: 'owner_escalations',
    channel: 'system_to_owner',
    title: '🚨 تنبيه سيادي للمالك برفض طلب مرتجع عميل',
    description: 'يُرسل فوراً للمالك عند قيام المشتريات برفض طلب مرتجع مسجل من فرع.',
    variables: ['order_number', 'branch_name', 'refund_amount', 'responder_name', 'rejection_reason'],
    sampleData: {
      order_number: 'ORD-2019',
      branch_name: 'فرع المعادي',
      refund_amount: '240.00',
      responder_name: 'أ. محمود المشتريات',
      rejection_reason: 'تم فتح العلبة وانتهاء المهلة المسموحة'
    },
    defaultText: `🚨 *تنبيه سيادي - رفض طلب مرتجع عميل*

الطلب: *#{order_number}*
الفرع: *{branch_name}*
المبلغ المرتجع: {refund_amount} ج.م
المسؤول القائم بالرفض: *{responder_name}*

*سبب الرفض المدون:*
"{rejection_reason}"`
  },

  // ── 6. البث الإداري والتسويق ومراقبة النظام ─────────────────────────────────
  {
    key: 'owner_admin_memo',
    group: 'broadcast_monitoring',
    channel: 'owner_to_branches',
    title: '📢 تعميم إداري عاجل للفروع (المالك)',
    description: 'قالب المالك لإرسال تعميم إداري موحد لفرع واحد أو كافة الفروع.',
    variables: ['branch_name'],
    sampleData: { branch_name: 'فرع المعادي' },
    defaultText: `السادة صيادلة وإدارة فرع {branch_name} المحترمين،

نحيطكم علماً بالتعليمات الإدارية التالية:
يرجى مراجعة وتدقيق النواقص المحجوزة وتحديث أرصدة الأصناف أولاً بأول والتأكيد على التواصل مع العملاء فور التوريد.

شاكرين حرصكم والتزامكم الدائم 🏛️
إدارة مجموعة الصيدليات`
  },
  {
    key: 'owner_inventory_notice',
    group: 'broadcast_monitoring',
    channel: 'owner_to_branches',
    title: '📝 تعليمات الجرد الدوري للنواقص والأرصدة',
    description: 'قالب المالك لتوجيه الفروع بجرد ومراجعة النواقص المعلقة.',
    variables: ['branch_name'],
    sampleData: { branch_name: 'فرع الدقي' },
    defaultText: `السادة الزملاء في فرع {branch_name}،

نظراً لبدء أعمال الجرد الدوري ومطابقة النواقص، يرجى التكرم بحصر جميع الأصناف غير المتوفرة والطلبات المعلقة وتحديث حالتها في النظام قبل نهاية اليوم.

شاكرين حسن تعاونكم ✨
الإدارة العامة`
  },
  {
    key: 'owner_supply_delivery',
    group: 'broadcast_monitoring',
    channel: 'owner_to_branches',
    title: '📦 إشعار توريد دفعات نواقص جديدة للفروع',
    description: 'قالب المالك لإبلاغ الفروع بوصول شحنات نواقص جديدة وضرورة إبلاغ العملاء.',
    variables: ['branch_name'],
    sampleData: { branch_name: 'فرع مدينة نصر' },
    defaultText: `الزملاء الأعزاء في فرع {branch_name}،

تم الانتهاء من تجهيز وتوريد شحنة جديدة من الأدوية والنواقص المسجلة لفرعكم. يرجى استلام الشحنة ومطابقتها فور وصولها والتواصل المباشر مع المرضى المحجوزة لهم الأدوية.

إدارة المشتريات والتوريدات 🚚`
  },
  {
    key: 'owner_urgent_alert',
    group: 'broadcast_monitoring',
    channel: 'owner_to_branches',
    title: '⚠️ تنبيه إداري عاجل ومهم (توثيق كود الموظف)',
    description: 'قالب المالك للتأكيد على الالتزام بتسجيل كود الموظف ومتابعة الأداء.',
    variables: ['branch_name'],
    sampleData: { branch_name: 'فرع الزمالك' },
    defaultText: `تنبيه عاجل لإدارة فرع {branch_name}:

يرجى الالتزام الصارم بتحديث سجلات تسليم الأدوية في النظام وتسجيل كود الموظف المحرر والمستلم بدقة لضمان احتساب حوافز النواقص ومتابعة مؤشرات الأداء.

إدارة التفتيش والمتابعة المركزية 📋`
  },
  {
    key: 'cosmetics_promo_default',
    group: 'broadcast_monitoring',
    channel: 'cosmetics_to_customers',
    title: '💄 الحملة الترويجية لعملاء مستحضرات التجميل',
    description: 'النص الافتراضي لحملات التسويق الجماعي لعملاء مستحضرات التجميل والعناية.',
    variables: ['customer_name', 'customer_code'],
    sampleData: { customer_name: 'سارة أحمد', customer_code: 'CUST-102' },
    defaultText: `أهلاً بك يا {customer_name} 🌸 يسعدنا إعلامك بوصول تشكيلة حصرية وعروض مميزة على مستحضرات التجميل والعناية بصيدليتنا! تفضل بزيارتنا أو اطلب مباشرة عبر الواتساب ✨`
  },
  {
    key: 'monitoring_comprehensive_digest',
    group: 'broadcast_monitoring',
    channel: 'monitoring_to_owner',
    title: '📊 التقرير الشامل لمراقبة نظام OutStock (رسالة الواتساب)',
    description: 'هيكل رسالة التقرير التنفيذي الشامل المرسل لأرقام المالك مع ملف الـ PDF الاحترافي.',
    variables: [
      'org_name', 'period_label', 'branch_scope_label', 'health_score', 'health_badge',
      'financial_summary', 'branches_summary', 'procurement_kpi_summary',
      'procurement_replies_summary', 'customers_summary', 'deficiencies_summary',
      'complaints_suppliers_summary', 'urgent_actions_block', 'generated_at'
    ],
    sampleData: {
      org_name: 'مجموعة الصيدليات',
      period_label: 'اليوم (2026-11-27)',
      branch_scope_label: 'كافة الفروع (5 فروع)',
      health_score: '91',
      health_badge: '🟢 ممتاز',
      financial_summary: '• المبيعات المسلمة: *24,850 ج.م* (18 طلب)\n• العربونات المحصلة: *5,200 ج.م* | المتبقي: *7,150 ج.م*',
      branches_summary: '• إجمالي طلبات الفروع: *32 طلب* | معلق: *6* | جاهز للاستلام: *8*',
      procurement_kpi_summary: '• نسبة التلبية: *88%* | متوسط سرعة الرد: *38 دقيقة*',
      procurement_replies_summary: '• موفر: *29* | معدل كمية: *3* | قيد التجهيز: *4* | عجز سوقي: *4*',
      customers_summary: '• طلبات العملاء النشطة: *14* | المتأخرة: *1* | المرتجعات: *1*',
      deficiencies_summary: '• نواقص السوق النشطة: *11 صنف* | أُعيد توفيره: *4* (2 بانتظار إبلاغ العميل)',
      complaints_suppliers_summary: '• شكاوى بانتظار المالك: *1* | فواتير الموردين: *3* بقيمة *42,000 ج.م*',
      urgent_actions_block: '🚨 *تنبيهات تتطلب تدخلك:*\n• شكوى #ORD-2011 بانتظار قرار المالك\n• 2 صنف أُعيد توفره ولم يتم إبلاغ العميل بعد\n',
      generated_at: '2026-11-27 10:00 م'
    },
    defaultText: `🏛️ *التقرير الشامل لمراقبة نظام OutStock — {org_name}*
📅 *الفترة:* {period_label}
🏢 *النطاق:* {branch_scope_label}
🩺 *مؤشر صحة المنظومة:* *{health_score}%* ({health_badge})
━━━━━━━━━━━━━━━━━━━━━━━━━━

💰 *1. الأداء المالي والمبيعات:*
{financial_summary}

🏢 *2. طلبات الفروع والأرصدة:*
{branches_summary}

⚡ *3. تقرير مدير المشتريات والفريق (KPI & SLA):*
{procurement_kpi_summary}

📋 *4. تفاصيل ردود المشتريات والاستعلامات:*
{procurement_replies_summary}

👥 *5. طلبات العملاء والمحافظ والمرتجعات:*
{customers_summary}

💊 *6. نواقص الأدوية والعجز السوقي:*
{deficiencies_summary}

🛡️ *7. الشكاوى والموردين:*
{complaints_suppliers_summary}

{urgent_actions_block}━━━━━━━━━━━━━━━━━━━━━━━━━━
📎 *مرفق طيه ملف PDF التنفيذي المفصل بكافة الجداول والرسوم البيانية.*
⏰ _تم التوليد في: {generated_at}_`
  },
  {
    key: 'proc_branch_orders_report_header',
    group: 'procurement_to_branch',
    channel: 'system_to_procurement',
    title: '📋 تقرير طلبات الفروع لمدير وفريق المشتريات',
    description: 'رسالة تقرير طلبات الفروع المرسلة لمدير وفريق المشتريات مع رابط القرار السريع وأكواد الأصناف.',
    variables: ['batch_code', 'branch_scope', 'category_scope', 'items_count', 'items_block', 'portal_link_block', 'generated_at'],
    sampleData: {
      batch_code: 'B204',
      branch_scope: 'كافة الفروع',
      category_scope: 'أدوية ومستلزمات',
      items_count: '8',
      items_block: '1. [P101] كونكور 5 مجم (3 علبة) - فرع المعادي',
      portal_link_block: '🔗 لوحة القرار السريع: https://example.com/wa/B204',
      generated_at: '2026-11-28 12:30 م'
    },
    defaultText: `📦 *تقرير طلبات الفروع لإدارة المشتريات* (دفعة #{batch_code})
🏢 *الفروع:* {branch_scope} | 🏷️ *التصنيف:* {category_scope}
🔢 *عدد البنود:* *{items_count}*
━━━━━━━━━━━━━━━━━━━━━━━━━━
{items_block}
━━━━━━━━━━━━━━━━━━━━━━━━━━
{portal_link_block}
💡 للرد السريع: أرسل \`متوفر P101\` أو \`كمية 3 P101\` أو \`تجهيز P101\` أو \`غير متوفر P101 السبب\` — أو أرسل \`اوامر المشتريات\` لعرض كل الأوامر.
⏰ _{generated_at}_`,
    partDefinitions: [
      { key: 'showHeader', label: 'ترويسة التقرير وكود الدفعة', defaultValue: true },
      { key: 'showScope', label: 'نطاق الفروع والتصنيف', defaultValue: true },
      { key: 'showCount', label: 'عداد إجمالي البنود', defaultValue: true },
      { key: 'showShortCode', label: 'كود الرد السريع [Pxxx]', defaultValue: true },
      { key: 'showPriority', label: 'شارة الأولوية والعربون 🔴', defaultValue: true },
      { key: 'showSupplier', label: 'أفضل مورد ونسبة الخصم', defaultValue: true },
      { key: 'showNotes', label: 'ملاحظات الصيدلي / المشتريات', defaultValue: true },
      { key: 'showPortalLink', label: 'رابط لوحة القرار السريع', defaultValue: true },
      { key: 'showQuickReplyHint', label: 'تلميح أوامر الرد السريع', defaultValue: true },
      { key: 'showGeneratedAt', label: 'تاريخ ووقت التوليد', defaultValue: true }
    ]
  },
  {
    key: 'proc_individual_branch_items_report',
    group: 'procurement_to_branch',
    channel: 'system_to_procurement',
    title: '📋 تقرير الأصناف المنفصلة للفروع (عدم التجميع)',
    description: 'رسالة نصية تعرض كل طلب فرع في سطر مستقل دون دمج أو جمع الأصناف المتكررة لنفس الفرع.',
    variables: ['batch_code', 'branch_scope', 'category_scope', 'items_count', 'branches_count', 'items_block', 'portal_link_block', 'generated_at'],
    sampleData: {
      batch_code: 'B205',
      branch_scope: 'كافة الفروع',
      category_scope: 'كافة التصنيفات',
      items_count: '4',
      branches_count: '2',
      items_block: '🏥 *فرع المعادي (2 طلب):*\n  1. [\`P101\`] *كونكور 5 مجم* (2 علبة) — #ORD-2041 | ⏰ 01:15 م | د. أحمد\n  2. [\`P102\`] *كونكور 5 مجم* (1 علبة) — #ORD-2044 | ⏰ 02:40 م | د. سارة',
      portal_link_block: '🔗 لوحة القرار السريع: https://example.com/wa/B205',
      generated_at: '2026-11-28 03:00 م'
    },
    defaultText: `📋 *كشف الأصناف المنفصلة للفروع (دون تجميع)* (دفعة #{batch_code})
🏢 *النطاق:* {branch_scope} | 🏷️ *التصنيف:* {category_scope}
🔢 *إجمالي البنود المنفصلة:* *{items_count}* عبر *{branches_count}* فروع
━━━━━━━━━━━━━━━━━━━━━━━━━━
{items_block}
━━━━━━━━━━━━━━━━━━━━━━━━━━
{portal_link_block}
💡 _ملاحظة: كل سطر يمثل طلباً مستقلاً بذاته دون جمع الكميات المتكررة داخل الفرع._
⏰ _{generated_at}_`,
    partDefinitions: [
      { key: 'showHeader', label: 'ترويسة الكشف المنفصل', defaultValue: true },
      { key: 'showScope', label: 'نطاق الفروع والتصنيف', defaultValue: true },
      { key: 'showCount', label: 'عداد البنود والفروع', defaultValue: true },
      { key: 'showShortCode', label: 'كود الرد السريع [Pxxx]', defaultValue: true },
      { key: 'showOrderNumber', label: 'رقم الطلب (#ORD)', defaultValue: true },
      { key: 'showTimestamp', label: 'التاريخ والوقت الدقيق للطلب', defaultValue: true },
      { key: 'showPharmacist', label: 'اسم الصيدلي المسجل', defaultValue: true },
      { key: 'showPriority', label: 'شارة الأولوية والعربون 🔴', defaultValue: true },
      { key: 'showSupplier', label: 'أفضل مورد ونسبة الخصم', defaultValue: true },
      { key: 'showNotes', label: 'ملاحظات الصيدلي / المشتريات', defaultValue: true },
      { key: 'showPortalLink', label: 'رابط لوحة القرار السريع', defaultValue: true },
      { key: 'showQuickReplyHint', label: 'ملاحظة عدم التجميع وتلميح الرد', defaultValue: true },
      { key: 'showGeneratedAt', label: 'تاريخ ووقت التوليد', defaultValue: true }
    ]
  },
  {
    key: 'proc_deficiencies_report',
    group: 'procurement_to_branch',
    channel: 'system_to_procurement',
    title: '⚠️ تقرير الأدوية المتناقصة والنواقص الحرجة للمشتريات',
    description: 'تقرير مفصل بالأدوية المتناقصة وغير المتوفرة بالسوق وعدد العملاء المنتظرين.',
    variables: ['branch_scope', 'deficiencies_count', 'deficiencies_block', 'generated_at'],
    sampleData: {
      branch_scope: 'كافة الفروع',
      deficiencies_count: '5',
      deficiencies_block: '1. كليكسان 40 مجم — مطلوب: 6 علبة — فرع المعادي | 👥 3 عميل',
      generated_at: '2026-11-28 12:30 م'
    },
    defaultText: `⚠️ *كشف الأدوية المتناقصة والنواقص الحرجة بالسوق*
🏢 *النطاق:* {branch_scope} | 📌 *إجمالي النواقص:* *{deficiencies_count}*
━━━━━━━━━━━━━━━━━━━━━━━━━━
{deficiencies_block}
━━━━━━━━━━━━━━━━━━━━━━━━━━
⏰ _{generated_at}_`,
    partDefinitions: [
      { key: 'showHeader', label: 'ترويسة كشف النواقص المتناقصة', defaultValue: true },
      { key: 'showScope', label: 'نطاق الفروع وإجمالي النواقص', defaultValue: true },
      { key: 'showBranchName', label: 'اسم الفرع أمام كل صنف', defaultValue: true },
      { key: 'showWaitingCustomers', label: 'عدد العملاء المنتظرين', defaultValue: true },
      { key: 'showGeneratedAt', label: 'تاريخ ووقت التوليد', defaultValue: true }
    ]
  },
  {
    key: 'proc_status_separated_report',
    group: 'procurement_to_branch',
    channel: 'system_to_procurement',
    title: '🗂️ كشف طلبات المشتريات لحالة مستقلة',
    description: 'قالب رسالة مستقلة لحالة محددة (بانتظار القرار / قيد التجهيز / متوفر / غير متوفر / مسلم).',
    variables: ['status_badge', 'branch_scope', 'items_count', 'items_block', 'portal_link_block'],
    sampleData: {
      status_badge: '🚚 قيد التجهيز',
      branch_scope: 'فرع مدينة نصر',
      items_count: '4',
      items_block: '1. [P108] أوجمنتين 1 جم (4 علبة)',
      portal_link_block: ''
    },
    defaultText: `{status_badge} — *نطاق:* {branch_scope} (*{items_count}* بند)
━━━━━━━━━━━━━━━━━━━━━━━━━━
{items_block}
{portal_link_block}`,
    partDefinitions: [
      { key: 'showHeader', label: 'عنوان الحالة والنطاق والعدد', defaultValue: true },
      { key: 'showShortCode', label: 'كود الرد السريع [Pxxx]', defaultValue: true },
      { key: 'showPriority', label: 'شارة الأولوية والعربون 🔴', defaultValue: true },
      { key: 'showSupplier', label: 'أفضل مورد ونسبة الخصم', defaultValue: true },
      { key: 'showNotes', label: 'ملاحظات الصيدلي / المشتريات', defaultValue: true },
      { key: 'showPortalLink', label: 'رابط لوحة القرار السريع', defaultValue: true }
    ]
  },
  {
    key: 'proc_excel_caption',
    group: 'procurement_to_branch',
    channel: 'system_to_procurement',
    title: '📊 رسالة مرفق شيت الإكسل لمدير المشتريات',
    description: 'النص المرافق لملف Excel المرسل لمدير وفريق المشتريات عبر الواتساب.',
    variables: ['batch_code', 'branch_scope', 'category_scope', 'items_count', 'sheets_count', 'portal_link_block'],
    sampleData: {
      batch_code: 'B205',
      branch_scope: 'كافة الفروع',
      category_scope: 'كافة التصنيفات',
      items_count: '18',
      sheets_count: '7',
      portal_link_block: '🔗 لوحة القرار السريع:\nhttps://example.com/wa/B205'
    },
    defaultText: `📊 *تقرير طلبات الفروع لإدارة المشتريات (Excel)* — دفعة #{batch_code}
🏢 *الفروع:* {branch_scope} | 🏷️ *التصنيف:* {category_scope}
📦 *إجمالي البنود:* {items_count} | 📑 *عدد الأوراق:* {sheets_count} (شامل الأصناف المنفصلة والمجمعة)
{portal_link_block}`,
    partDefinitions: [
      { key: 'showBatchCode', label: 'رقم الدفعة', defaultValue: true },
      { key: 'showScope', label: 'نطاق الفروع والتصنيف', defaultValue: true },
      { key: 'showCount', label: 'عدد البنود وعدد أوراق الإكسل', defaultValue: true },
      { key: 'showPortalLink', label: 'رابط لوحة القرار السريع', defaultValue: true }
    ]
  },
  {
    key: 'proc_whatsapp_commands_help',
    group: 'procurement_to_branch',
    channel: 'system_to_procurement',
    title: '🧭 دليل أوامر الواتساب لمدير وفريق المشتريات',
    description: 'رسالة الرد التلقائي عند إرسال أمر (اوامر المشتريات) لعرض كافة الأوامر المتاحة.',
    variables: ['recipient_label', 'role_label', 'commands_sections'],
    sampleData: {
      recipient_label: 'د. أحمد',
      role_label: 'مدير المشتريات',
      commands_sections: '• تقرير المشتريات\n• متوفر P101'
    },
    defaultText: `🧭 *دليل أوامر واتساب إدارة المشتريات*
👤 *مرحباً {recipient_label}* ({role_label})
━━━━━━━━━━━━━━━━━━━━━━━━━━
{commands_sections}
━━━━━━━━━━━━━━━━━━━━━━━━━━
✨ _يمكنك نسخ أي أمر وتعديله وإرساله مباشرة في هذه المحادثة._`,
    partDefinitions: [
      { key: 'showGreeting', label: 'التحية والصفة الوظيفية', defaultValue: true },
      { key: 'showReportCommands', label: 'قسم أوامر سحب التقارير والنواقص', defaultValue: true },
      { key: 'showDecisionCommands', label: 'قسم أوامر الرد السريع على الأصناف', defaultValue: true },
      { key: 'showBatchCommands', label: 'قسم أوامر الرد الجماعي والمتعدد', defaultValue: true },
      { key: 'showControlCommands', label: 'قسم أوامر التحكم وتفعيل/إيقاف البوت', defaultValue: true }
    ]
  }
];

export const PROCUREMENT_CONTROLLED_TEMPLATE_KEYS = [
  'proc_branch_orders_report_header',
  'proc_individual_branch_items_report',
  'proc_status_separated_report',
  'proc_deficiencies_report',
  'proc_excel_caption',
  'proc_whatsapp_commands_help',
  'new_med_order_to_procurement'
];

export function getDefaultPartsForTemplate(def) {
  if (!def || !Array.isArray(def.partDefinitions)) return {};
  const map = {};
  def.partDefinitions.forEach((p) => {
    map[p.key] = p.defaultValue !== false;
  });
  return map;
}

export const OUTSTOCK_TEMPLATE_MAP = new Map(OUTSTOCK_TEMPLATE_CATALOG.map((t) => [t.key, t]));

/**
 * استرجاع القوالب المدمجة (الافتراضي + التعديلات المحفوظة + أجزاء الرسالة المفعلة) مع توحيد البنية ومنع التلف
 */
export function normalizeOutstockTemplatesConfig(rawConfig = {}) {
  const safeRaw = rawConfig && typeof rawConfig === 'object' ? rawConfig : {};
  const savedTemplates = safeRaw.templates && typeof safeRaw.templates === 'object' ? safeRaw.templates : {};
  const normalizedTemplates = {};

  for (const def of OUTSTOCK_TEMPLATE_CATALOG) {
    const custom = savedTemplates[def.key];
    const customText = typeof custom === 'string'
      ? custom
      : (custom && typeof custom.text === 'string' ? custom.text : null);
    const enabled = custom && typeof custom === 'object' && custom.enabled === false ? false : true;
    const updatedAt = (custom && typeof custom === 'object' && custom.updatedAt) ? custom.updatedAt : null;

    const defaultParts = getDefaultPartsForTemplate(def);
    const savedParts = (custom && typeof custom === 'object' && custom.parts && typeof custom.parts === 'object') ? custom.parts : {};
    const mergedParts = {};
    let partsCustomized = false;
    for (const [pk, dv] of Object.entries(defaultParts)) {
      const val = Object.prototype.hasOwnProperty.call(savedParts, pk) ? Boolean(savedParts[pk]) : dv;
      mergedParts[pk] = val;
      if (val !== dv) partsCustomized = true;
    }

    const textCustomized = Boolean(customText !== null && customText.trim() !== '' && customText.trim() !== def.defaultText.trim());

    normalizedTemplates[def.key] = {
      key: def.key,
      text: (customText !== null && customText.trim() !== '') ? customText : def.defaultText,
      isCustomized: textCustomized || partsCustomized,
      enabled,
      parts: mergedParts,
      updatedAt
    };
  }

  return {
    configRevision: Number(safeRaw.configRevision || 0),
    updatedAt: safeRaw.updatedAt || null,
    updatedBy: safeRaw.updatedBy || null,
    templates: normalizedTemplates
  };
}

/**
 * تطبيق إعدادات إظهار/إخفاء أجزاء القالب على النص المصيّر بمرونة تامة
 */
export function applyTemplatePartsToRenderedText(rawRendered, parts = {}, templateKey = '') {
  if (!rawRendered || !parts || typeof parts !== 'object') return rawRendered || '';
  const lines = String(rawRendered).split('\n');
  const filtered = lines.filter((line, idx) => {
    const t = line.trim();
    if (parts.showHeader === false && idx === 0) return false;
    if (parts.showScope === false && (t.includes('🏢') && (t.includes('الفروع:') || t.includes('النطاق:')))) return false;
    if (parts.showBatchCode === false && t.includes('دفعة #') && templateKey === 'proc_excel_caption') {
      return true; // keep line, strip batch tag below
    }
    if (parts.showCount === false && (t.includes('🔢') || t.includes('إجمالي البنود') || t.includes('إجمالي النواقص'))) return false;
    if (parts.showQuickReplyHint === false && (t.startsWith('💡') || t.includes('للرد السريع:'))) return false;
    if (parts.showGeneratedAt === false && (t.startsWith('⏰') || t === '⏰ __')) return false;
    if (parts.showBranchInfo === false && (t.startsWith('🏢 *الفرع:*') || t.startsWith('📋 *رقم الطلب:*'))) return false;
    if (parts.showPharmacist === false && (t.startsWith('👤 *الصيدلي') || t.startsWith('👤 *الصيدلي المسجل:*'))) return false;
    if (parts.showFinancials === false && (t.startsWith('💰') || t.startsWith('💵') || t.startsWith('🏷️ *إجمالي الطلب:*'))) return false;
    if (parts.showNotes === false && t.startsWith('📝 *ملاحظات')) return false;
    return true;
  });

  let out = filtered.join('\n');
  if (parts.showBatchCode === false) {
    out = out.replace(/\s*\(?دفعة\s*#[^\s\n)]+\)?/g, '');
  }
  out = out.replace(/\n{3,}/g, '\n\n').trim();
  return out;
}

/**
 * تصيير قالب محدد بالمتغيرات الفعلية مع دعم المتغيرات العربية والإنجليزية
 */
export function renderOutstockTemplate(templateKey, variables = {}, templatesConfig = null) {
  const def = OUTSTOCK_TEMPLATE_MAP.get(templateKey);
  const normalized = templatesConfig?.templates ? templatesConfig : normalizeOutstockTemplatesConfig(templatesConfig || {});
  const entry = normalized.templates[templateKey];

  if (entry && entry.enabled === false) {
    return null; // تم تعطيل الإرسال الآلي لهذا القالب بواسطة المالك
  }

  const rawText = (entry && entry.text) || def?.defaultText || '';
  if (!rawText) return '';

  const safeVars = variables && typeof variables === 'object' ? variables : {};

  // دعم أسماء عربية بديلة تلقائياً للمتغيرات الشائعة
  const aliasMap = {
    اسم_العميل: safeVars.customer_name ?? safeVars.اسم_العميل,
    كود_العميل: safeVars.customer_code ?? safeVars.كود_العميل,
    الفرع: safeVars.branch_name ?? safeVars.الفرع,
    رقم_الطلب: safeVars.order_number ?? safeVars.رقم_الطلب,
    المتبقي: safeVars.remaining_amount ?? safeVars.المتبقي,
    العربون: safeVars.paid_amount ?? safeVars.العربون,
    الإجمالي: safeVars.total_amount ?? safeVars.الإجمالي,
    الصنف: safeVars.medication_name ?? safeVars.الصنف,
    الكمية: safeVars.quantity ?? safeVars.الكمية,
    التاريخ: safeVars.date ?? safeVars.التاريخ,
    الوقت: safeVars.time ?? safeVars.الوقت,
    الصيدلي: safeVars.pharmacist_name ?? safeVars.الصيدلي,
    المسؤول: safeVars.replier_name ?? safeVars.المسؤول
  };

  const mergedVars = { ...aliasMap, ...safeVars };

  const rendered = rawText.replace(/\{([a-zA-Z0-9_\u0600-\u06FF]+)\}/g, (match, token) => {
    if (Object.prototype.hasOwnProperty.call(mergedVars, token) && mergedVars[token] !== undefined && mergedVars[token] !== null) {
      return String(mergedVars[token]);
    }
    return '';
  });

  return applyTemplatePartsToRenderedText(rendered, entry?.parts || {}, templateKey);
}

/**
 * قراءة إعدادات القوالب من PostgreSQL مع كاش ذاكرة خفيف (10 ثوانٍ) وإلغاء فوري عند التعديل
 */
let templatesCache = { data: null, loadedAt: 0 };

export function invalidateOutstockTemplatesCache() {
  templatesCache = { data: null, loadedAt: 0 };
}

export async function getOutstockTemplatesConfigFromDb(db, forceRefresh = false) {
  if (!forceRefresh && templatesCache.data && (Date.now() - templatesCache.loadedAt) < 10000) {
    return templatesCache.data;
  }
  if (!db) {
    return normalizeOutstockTemplatesConfig({});
  }
  try {
    const res = await db.query(
      "SELECT setting_value FROM public.outstock_settings WHERE setting_key = 'outstock_whatsapp_templates' LIMIT 1"
    );
    const raw = res.rows[0]?.setting_value || {};
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    const normalized = normalizeOutstockTemplatesConfig(parsed);
    templatesCache = { data: normalized, loadedAt: Date.now() };
    return normalized;
  } catch (err) {
    console.warn('[Outstock Templates DB Read Warn]:', err.message);
    return normalizeOutstockTemplatesConfig({});
  }
}

/**
 * توحيد جلب جميع أرقام واتساب المالك المسجلة من كافة مصادر الإعدادات لمنع أي فجوة
 */
export async function resolveOwnerWhatsappPhones(db, getSettingsFromStorage = null) {
  const phoneSet = new Set();
  const addPhone = (val) => {
    if (!val) return;
    if (Array.isArray(val)) {
      val.forEach(addPhone);
      return;
    }
    String(val)
      .split(/[,;\n|]+/)
      .map((p) => String(p || '').replace(/\D/g, '').trim())
      .filter((p) => p.length >= 10)
      .forEach((p) => phoneSet.add(p));
  };

  if (db) {
    try {
      const genRes = await db.query(
        "SELECT setting_value FROM public.outstock_settings WHERE setting_key = 'general_settings' LIMIT 1"
      );
      const gen = genRes.rows[0]?.setting_value || {};
      addPhone(gen.ownerWhatsappPhones);
      addPhone(gen.ownerWhatsappPhone);
    } catch { }

    try {
      const legRes = await db.query(
        "SELECT setting_value FROM public.outstock_settings WHERE setting_key = 'owner_whatsapp_phone' LIMIT 1"
      );
      if (legRes.rows[0]?.setting_value) addPhone(legRes.rows[0].setting_value);
    } catch { }

    try {
      const monRes = await db.query(
        "SELECT setting_value FROM public.outstock_settings WHERE setting_key = 'outstock_monitoring_config' LIMIT 1"
      );
      const mon = monRes.rows[0]?.setting_value || {};
      if (Array.isArray(mon.recipientPhones)) {
        mon.recipientPhones.forEach((item) => {
          if (typeof item === 'string') addPhone(item);
          else if (item && item.active !== false && item.phone) addPhone(item.phone);
        });
      }
    } catch { }
  }

  try {
    let hrState = null;
    if (typeof getSettingsFromStorage === 'function') {
      hrState = await getSettingsFromStorage('pharmacy-tracker-data');
    } else if (db) {
      const appRes = await db.query("SELECT value_data FROM public.app_settings WHERE key_name = 'pharmacy-tracker-data' LIMIT 1");
      hrState = appRes.rows[0]?.value_data || null;
    }
    if (hrState && typeof hrState === 'object') {
      const org = hrState.orgSettings || {};
      addPhone(org.biometricWhatsAppAlerts?.ownerWhatsAppNumber);
      addPhone(org.ownerPhone);
    }
  } catch { }

  return Array.from(phoneSet);
}
