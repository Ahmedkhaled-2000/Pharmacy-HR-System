# تصميم نظام جدولة وتأجيل استحقاق السلف والأدوية الآجل (Loan Due-Month Control & Deferral Engine)

**التاريخ:** 2026-12-02  
**الحالة:** وثيقة تصميم مكتملة جاهزة للاعتماد (Ready for User Approval)  
**النطاق:** مشروع متكامل (قاعدة البيانات JSONB، المحرك المشترك `server/loans-settlement-core.js`، الخادم والشيطان الآلي، شاشات الإدارة والطلبات والرواتب والمطبوعات وبوابة الموظف)

---

## 1. الهدف والسياق (Intent & Why)

تمكين الإدارة العليا ومسؤولي المحاسبة والموارد البشرية من التحكم الكامل والدقيق في **مواعيد استحقاق السلف والأدوية الآجل** (سواء **الشهرية دفعة واحدة** أو **المقسطة على عدة شهور**)، وإتاحة **تأجيل استحقاق السلفة أو القسط** من شهر معين إلى شهر آخر مع ترحيل الأقساط المتبقية، وإدارة **السداد النقدي المبكر/الزائد** بخيارات المحاسب، مع الحفاظ على الشفافية المحاسبية الكاملة داخل كشوف المرتبات وسجل الموظف حتى في حال التعامل مع دورة منتهية لم تُجمَّد بعد.

---

## 2. الأهداف وغير الأهداف والقيود (Goals, Non-Goals, Anti-Goals & Constraints)

### الأهداف (Goals)
1. **إظهار شهر الاستحقاق** بوضوح لكل سلفة/أدوية آجل في نافذة **تفاصيل السلف والأدوية الآجل للموظف** ([LoansMedsModule.jsx](file:///i:/Project/HR%20last/HR%20New/src/components/loans/LoansMedsModule.jsx))، مع بيان حالة التأجيل إن وُجدت (مثل: `مستحق: 2026-12 — مؤجل من 2026-11`).
2. **إضافة ميزة تأجيل استحقاق السلفة** داخل نافذة تفاصيل السلف الخاصة بالموظف:
   - **للسلف المقسطة:** اختيار شهر قسط غير مجمد لتأجيله إلى شهر آخر، مع خيار **ترحيل باقي الشهور التالية** تلقائياً للأمام بنفس الفجوة الزمنية، أو تحريك القسط المحدد فقط، مع إمكانية تغيير ميعاد السداد.
   - **للسلف الشهرية:** إمكانية تغيير ميعاد/شهر السداد وتأجيله من شهر إلى شهر آخر.
   - **قاعدة الدورة المنتهية غير المجمدة (من وإلى):** يُسمح بتأجيل سلفة شهر منتهٍ لم يُجمَّد راتبه بعد (`payrollPeriodFrozen?.[fromMonth]?.frozen !== true`) مع إرجاع مبلغه للموظف، كما يُسمح باختيار شهر سابق منتهٍ غير مجمد (`toMonth`) لنقل الخصم إليه، ويُمنع تماماً اختيار أي شهر مجمد (`frozen === true`).
3. **تطوير السداد النقدي (`💵 سداد / تصفية`) داخل نافذة تفاصيل السلف:**
   - عند فتح نموذج السداد يظهر **الشهر الجاري المستهدف للسداد** مع **ملخص تفاصيل الشهر الذي يليه** (رقم القسط، شهره، قيمته بعد السداد).
   - إذا أدخل المحاسب مبلغ سداد نقدي **أكبر من قيمة قسط الشهر الجاري** (وأقل من كامل المتبقي): تفتح نافذة/لوحة اختيار تمنح المحاسب خيارين وفق الاتفاق مع الموظف:
     1. **ترحيل الفائض للقسط التالي مباشرة (`fifo`):** يسدّد القسط الجاري بالكامل (يُغلق كمدفوع ولا يقبل التأجيل) ويُخفِّض الفائض قيمة القسط الذي يليه مباشرةً وما بعده، مع معاينة فورية لقيمة الشهر القادم.
     2. **خصم الفائض من نهاية السلفة (`tail`):** يسدّد القسط الجاري بالكامل ويحتفظ القسط القادم بقيمته الطبيعية، بينما يُخصم الفائض من القسط الأخير (أو الأقساط الأخيرة).
4. **إظهار السلفة المؤجلة في نظام أجور الموظف وكشف الرواتب** ([PayrollModule.jsx](file:///i:/Project/HR%20last/HR%20New/src/components/payroll/PayrollModule.jsx)، [PayslipPrintModal.jsx](file:///i:/Project/HR%20last/HR%20New/src/components/payroll/PayslipPrintModal.jsx)، [printHelper.js](file:///i:/Project/HR%20last/HR%20New/src/utils/printHelper.js)، [grandPayrollExcelExporter.js](file:///i:/Project/HR%20last/HR%20New/src/utils/grandPayrollExcelExporter.js)، و[EmployeePortalView.jsx](file:///i:/Project/HR%20last/HR%20New/src/components/employee-portal/EmployeePortalView.jsx)):
   - تظهر السلفة أو القسط المؤجَّل داخل كشف الراتب للدورة المؤجَّل منها (`fromMonth`) بوضوح تحت بند السلف بشارة: `⏸️ سلفة/قسط مؤجل إلى شهر YYYY-MM` وبقيمة خصم `0.00 ج.م` في ذلك الشهر دون التأثير على `loansDeduction` أو `netSalary`.
5. **تعديل موعد/شهر الاستحقاق في نافذة معاينة طلب السلفة** ([RequestsModule.jsx](file:///i:/Project/HR%20last/HR%20New/src/components/requests/RequestsModule.jsx)، [useRequestsManager.js](file:///i:/Project/HR%20last/HR%20New/src/hooks/useRequestsManager.js)، [server/request-decision-executor.js](file:///i:/Project/HR%20last/HR%20New/server/request-decision-executor.js)):
   - إظهار وتعديل شهر الاستحقاق لكلٍ من **السلفة الشهرية** (شهر الخصم) و**السلفة المقسطة** (شهر بدء أول قسط) داخل معاينة الطلب، وحفظه عند الاعتماد حتى لو لم يتغير المبلغ.
6. **تغيير شهر الاستحقاق في نافذة تعديل بيانات السلفة للموظف** ([LoansMedsModule.jsx](file:///i:/Project/HR%20last/HR%20New/src/components/loans/LoansMedsModule.jsx)):
   - إتاحة حقل `📅 شهر الاستحقاق (دورة الخصم)` لكلٍ من **السلفة الشهرية** و**السلفة المقسطة** (تحرير السلفة الشهرية من الإجبار على اتباع شهر تاريخ الإنشاء عند تخصيص شهر آخر).

### غير الأهداف (Non-Goals)
- عدم إنشاء جداول SQL علائقية منفصلة للسلف خارج بنية `public.app_settings` و`public.requests` الحالية (التزاماً بـ [AGENTS.md](file:///i:/Project/HR%20last/HR%20New/AGENTS.md) ومنظومة Offline-First).
- عدم إضافة فوائد أو رسوم إدارية على التأجيل.
- عدم تعديل واجهة تطبيق Flutter (`pharma_employee_app`) ضمن هذه المرحلة.

### الممنوعات (Anti-Goals)
- يُمنع أن يعيد شيطان الخادم ([payroll-loans-daemon.js](file:///i:/Project/HR%20last/HR%20New/server/payroll-loans-daemon.js)) خصم شهر تم تأجيله (`deferred`).
- يُمنع أن يؤدي إرسال `SAVE_STATE` من متصفح قديم إلى طمس جدول الأقساط (`installmentSchedule`) أو سجل التأجيلات (`deferralsLog`) أو إعادة إحياء إيصال `payroll_auto` ملغى.
- يُمنع تأجيل سلفة من أو إلى شهر دورته مجمدة فعلياً (`payrollPeriodFrozen?.[month]?.frozen === true`).

### القيود الفنية (Constraints)
- **الحفاظ على Schema قاعدة البيانات:** التخزين يتم داخل JSONB في `public.app_settings` (`data->'loans'` و`data->'requests'`) و`public.requests.payload` مع توافق رجعي كامل (`Backward Compatibility`) لكل السلف القائمة.
- **التطابق التام عبر المحرك المشترك:** توحيد كل منطق الجدولة والتأجيل وتوزيع الدفعات داخل [server/loans-settlement-core.js](file:///i:/Project/HR%20last/HR%20New/server/loans-settlement-core.js) الذي يستعمله كل من [src/utils/loansEngine.js](file:///i:/Project/HR%20last/HR%20New/src/utils/loansEngine.js) و[server/payroll-loans-daemon.js](file:///i:/Project/HR%20last/HR%20New/server/payroll-loans-daemon.js).
- **أمن الصلاحيات والتزامن:** تعديل/تأجيل/سداد السلف محمي بحارس المالك (`lockApproveLoans`) في الواجهة وبـ `withSettingsWriteLock` والتحقق من الصلاحيات على الخادم.

---

## 3. البدائل المدروسة والنهج المختار (Approaches)

1. **النهج الأول (المختار):** مصفوفة جدول أقساط صريح + سجل تأجيلات (`installmentSchedule[]` + `deferralsLog[]`) داخل `loans` و`requests` مع تطبيع كسول (`Lazy Normalization`) ونقطة تأجيل/تعديل ذرية على الخادم.
2. **النهج الثاني (مرفوض):** سجل إزاحات خفيفة فوق `startMonth` فقط — هش عند تداخل السداد المبكر الجزئي مع تعدد التأجيلات.
3. **النهج الثالث (مرفوض):** جداول PostgreSQL علائقية مستقلة — يكسر مزامنة Offline-First و`stateMerger.js` ويتعارض مع قيود `AGENTS.md`.

---

## 4. التصميم التفصيلي وبنية البيانات (Detailed Design)

### 4.1 نموذج بيانات السلفة في JSONB (`loans[]` و`requests[]` و`public.requests.payload`)

```json
{
  "dueMonth": "2026-12",
  "firstInstallmentMonth": "2026-12",
  "startMonth": "2026-12",
  "scheduleUpdatedAt": "2026-12-02T17:30:00.000Z",
  "installmentSchedule": [
    {
      "installmentNumber": 1,
      "originalMonth": "2026-10",
      "dueMonth": "2026-10",
      "amount": 500,
      "paidAmount": 500,
      "manualPaidAmount": 0,
      "status": "paid",
      "paymentId": "pay_auto_2026-10_loan_123"
    },
    {
      "installmentNumber": 2,
      "originalMonth": "2026-11",
      "dueMonth": "2026-12",
      "amount": 500,
      "paidAmount": 200,
      "manualPaidAmount": 200,
      "status": "partial",
      "deferredFrom": "2026-11",
      "deferredAt": "2026-12-02T17:30:00.000Z"
    }
  ],
  "deferralsLog": [
    {
      "id": "def_1796231000_ab12",
      "fromMonth": "2026-11",
      "toMonth": "2026-12",
      "shiftRemaining": true,
      "affectedInstallments": [2, 3],
      "revertedAutoPaymentId": "pay_auto_2026-11_loan_123",
      "reason": "تأجيل بناءً على طلب الموظف وموافقة الإدارة",
      "actorName": "الإدارة العليا",
      "createdAt": "2026-12-02T17:30:00.000Z"
    }
  ]
}
```

#### إضافات سجل السداد النقدي داخل `paymentsHistory[]`
عند تنفيذ سداد يدوي (`manual_settlement`) بمبلغ أكبر من قسط الشهر:
```json
{
  "id": "pay_manual_1796232900",
  "date": "2026-11-20",
  "month": "2026-11",
  "targetMonth": "2026-11",
  "amount": 700,
  "type": "manual_settlement",
  "allocationMode": "fifo",
  "note": "سداد نقدي مبكر للخزينة"
}
```
- **قواعد التوزيع (`applyManualPaymentToSchedule`):**
  - إذا كان المبلغ `<=` المتبقي من قسط `targetMonth`: يُطبَّق على قسط `targetMonth` نفسه؛ فإن اكتمل يصبح `status: 'paid'` (مقفل ضد التأجيل)، وإلا يصبح `'partial'` مع بقاء الباقي للخصم في نفس الشهر.
  - إذا كان المبلغ `>` المتبقي من قسط `targetMonth` (مع وجود متبقي للسلفة):
    - **`allocationMode === 'fifo'`:** يُسدد قسط `targetMonth` بالكامل (`paid`)، ويُوزع الفائض تصاعدياً على الأقساط غير المسددة التالية (`installmentNumber > target`)؛ القسط الذي يُغطى بالكامل يصبح `paid` (غير قابل للتأجيل)، والقسط الذي يُغطى جزئياً يصبح `partial` وتقل قيمة خصمه المتوقعة في شهره.
    - **`allocationMode === 'tail'`:** يُسدد قسط `targetMonth` بالكامل (`paid`)، وتبقى الأقساط المتوسطة التالية كما هي دون تغيير، ويُخصم الفائض تنازلياً من القسط الأخير (فما قبله من الخلف)؛ وإذا غُطي القسط الأخير بالكامل يصبح `paid` (تسوية مبكرة من الذيل).
  - **التوافق الرجعي:** السجلات اليدوية القديمة التي لا تحمل `allocationMode` تُعامل وفق سلوك النظام القديم (`tail`) لضمان عدم تغيير أي أرصدة تاريخية قائمة.

---

### 4.2 قرارات هندسية معتمدة لتوحيد التعديل والتحويل والتأجيل (Engineering Calls)

1. **توحيد تعديل شهر الاستحقاق في «تعديل السلفة» و«تحويل لمقسطة» مع قواعد التأجيل *(قرار هندسي)*:**
   - إذا غيّر المدير شهر الاستحقاق في نافذة **تعديل السلفة** أو حدّد شهر بدء مختلفاً في **تحويل لمقسطة**:
     - يتحقق النظام أولاً من عدم تجميد الشهر القديم ولا الشهر الجديد (`payrollPeriodFrozen`).
     - تُنفَّذ العملية عبر نقطة نهاية ذرية على الخادم (`POST /api/loans/update-schedule`) تتضمن نفس منطق عكس `payroll_auto` للشهر المنقول منه (إذا لم يكن مجمداً)، وتحديث `installmentSchedule`، وإضافة قيد في `deferralsLog` عند ترحيل الشهر، ورفع `decisionRevision` لمنع طمس البيانات.
2. **تسوية النقل إلى دورة سابقة منتهية غير مجمدة *(قرار هندسي)*:**
   - عند تأجيل أو نقل استحقاق سلفة إلى شهر سابق منتهي الدورة ولكنه غير مجمد (`isCycleEnded(toMonth) && !isFrozen(toMonth)`):
     - يُسمح بالاختيار، وتظهر السلفة فوراً ضمن حسابات كشف رواتب `toMonth` في `PayrollModule` و`PayslipPrintModal`.
     - إذا كانت `orgSettings.payrollLoanSettlements?.[toMonth]?.settled === true` (أي سبق للشيطان الآلي إغلاق تلك الدورة قبل نقل السلفة إليها)، تقوم نقطة الخادم بتسجيل قيد `pay_auto_${toMonth}_${loan.id}` فوراً (أو عند التجميد) بمقدار القسط المستحق، أو تحديث `payrollLoanSettlements` بحيث يظل `paidAmount` والخصم متطابقين 100%؛ وبما أن الدورة غير مجمدة في `payrollPeriodFrozen` يظل بالإمكان تعديلها أو عكسها لاحقاً.

---

### 4.3 خوارزمية التأجيل وإعادة الجدولة (`applyLoanDeferral`)

تُنفذ في [server/loans-settlement-core.js](file:///i:/Project/HR%20last/HR%20New/server/loans-settlement-core.js) وتستدعيها الواجهة والخادم:
1. **حراس التحقق:**
   - صحة `fromMonth` و`toMonth` (`YYYY-MM`) و`fromMonth !== toMonth`.
   - `orgSettings?.payrollPeriodFrozen?.[fromMonth]?.frozen !== true` و`orgSettings?.payrollPeriodFrozen?.[toMonth]?.frozen !== true`.
   - البند المستهدف في `fromMonth` غير مسدد نقدياً بالكامل يدوياً (أي قابل للتأجيل بعد عكس أي `payroll_auto` خاص بـ `fromMonth`).
2. **عكس تسوية الدورة المنتهية غير المجمدة:**
   - إزالة إيصال `isAutoPayrollPayment(p, fromMonth)` من `paymentsHistory` إن وُجد، وتسجيل `revertedAutoPaymentId` في `deferralsLog` ومنع استرجاعه في `state-clobber-guard.js` و`stateMerger.js`.
3. **إعادة الجدولة:**
   - **السلفة الشهرية:** تحديث `dueMonth = toMonth` و`startMonth = toMonth` وتحديث البند الوحيد في `installmentSchedule`.
   - **السلفة المقسطة:**
     - `delta = getMonthDiff(fromMonth, toMonth)`.
     - عند `shiftRemaining === true`: إزاحة `dueMonth` للبند الهدف ولكل البنود غير المسددة التالية له بمقدار `delta` مع التحقق من عدم التصادم مع أي بند `paid`.
     - عند `shiftRemaining === false`: نقل البند الهدف وحده إلى `toMonth`.
4. **مخرجات `computeEmployeeLoanDeductionsForPeriod`:**
   - إرجاع `{ totalDeduction, items, deferredItems, hasLoans }`:
     - `items`: البنود المستحقة فعلياً في `activeMonth` (تحسب من `installmentSchedule` حيث `entry.dueMonth === activeMonth` مع دعم وجود أكثر من قسط في نفس الشهر إذا لم يتم الترحيل، مطروحاً منها `paidAmount` المخصص لذلك البند).
     - `deferredItems`: كل حركة في `deferralsLog` حيث `d.fromMonth === activeMonth` (مع عدم وجود خصم نشط لنفس البند في `activeMonth`)، بـ `deductedThisMonth: 0` و`isDeferred: true` و`deferredFrom: d.fromMonth` و`deferredTo: d.toMonth`.
   - تحديث `computeEmployeeDataHash` في [payrollPartitionEngine.js](file:///i:/Project/HR%20last/HR%20New/src/utils/payrollPartitionEngine.js) ليشمل `dueMonth` و`firstInstallmentMonth` و`startMonth` و`scheduleUpdatedAt` وطول `deferralsLog` لتعطيل الكاش فوراً عند أي تعديل.

---

### 4.4 واجهات الخادم وحماية الطمس

1. **`POST /api/loans/defer`** و**`POST /api/loans/update-schedule`** و**`POST /api/loans/record-payment`** في [server/hr-backend.js](file:///i:/Project/HR%20last/HR%20New/server/hr-backend.js):
   - محمية بصلاحيات الإدارة (`resolveVerifiedActorContext`) و`withSettingsWriteLock`.
   - تُحدِّث `settings.loans` و`settings.requests` معاً بذريّة كاملة، وتحذف إيصالات `revertedAutoPaymentId`، وترفع `decisionRevision`، وتُبطل كاش Redis، وتبث `entity:changed` عبر Socket.
2. **تحديث [server/request-decision-executor.js](file:///i:/Project/HR%20last/HR%20New/server/request-decision-executor.js):**
   - نسخ `dueMonth` و`firstInstallmentMonth` و`startMonth` و`installmentSchedule` عند اعتماد طلبات السلف/الأدوية الآجل، وتوليد `installmentSchedule` المبدئي عند الاعتماد.
3. **حماية الطمس ([server/state-clobber-guard.js](file:///i:/Project/HR%20last/HR%20New/server/state-clobber-guard.js) و[src/utils/stateMerger.js](file:///i:/Project/HR%20last/HR%20New/src/utils/stateMerger.js)):**
   - منع أي `SAVE_STATE` قديم من إزالة `deferralsLog` أو استعادة `revertedAutoPaymentId` إلى `paymentsHistory` أو إرجاع `scheduleUpdatedAt` قديم.

---

### 4.5 واجهات المستخدم (UI Specifications)

1. **نافذة تفاصيل السلف والأدوية الآجل للموظف ([LoansMedsModule.jsx](file:///i:/Project/HR%20last/HR%20New/src/components/loans/LoansMedsModule.jsx)):**
   - **عمود التاريخ والاستحقاق:** عرض تاريخ السلفة + شارة واضحة لشهر الاستحقاق (`📅 استحقاق: YYYY-MM` للشهرية، أو `📅 القسط القادم: YYYY-MM (i/N)` للمقسطة) + شارة كهرمانية عند وجود تأجيل (`⏳ مؤجل من MM إلى MM`).
   - **زر `⏳ تأجيل / ترحيل`** (للمتبقي > 0، محمي بـ `lockApproveLoans`):
     - يفتح نافذة التأجيل مع:
       - للسلف المقسطة: اختيار شهر القسط المراد تأجيله (مع إظهار 🔒 للشهور المجمدة أو ✅ للمسددة وتعطيلها).
       - حقل الشهر الجديد `toMonth` (يسمح بالشهور السابقة غير المجمدة والمستقبلية، ويحذّر/يمنع عند اختيار شهر مجمد).
       - خيار تفعيل `☑️ ترحيل باقي الأقساط التالية تلقائياً` (افتراضي مُفعّل للمقسطة).
       - **معاينة حية للجدول (`قبل ← بعد`)** مع تنبيه استرداد الخصم الآلي إن كان `fromMonth` منتهياً غير مجمد.
       - سبب التأجيل.
   - **نموذج السداد النقدي (`💵 سداد / تصفية`):**
     - يعرض بوضوح **الشهر الجاري المُسدَّد عليه** (`targetCycleMonth`) + **بطاقة تفاصيل الشهر الذي يأتي بعده** (رقم القسط القادم، شهره، قيمته قبل/بعد السداد).
     - عند إدخال مبلغ أكبر من قسط الشهر الجاري (وأقل من إجمالي المتبقي)، يفتح قسماً/نافذة لاختيار سياسة الفائض:
       - `🔽 ترحيل الفائض لتخفيض القسط التالي مباشرة (FIFO)`
       - `⏬ خصم الفائض من نهاية السلفة / القسط الأخير (Tail)`
     - مع معاينة لحظية لأرقام القسط القادم والقسط الأخير لكل خيار قبل تأكيد السداد.

2. **نافذة تعديل بيانات السلفة للموظف ([LoansMedsModule.jsx](file:///i:/Project/HR%20last/HR%20New/src/components/loans/LoansMedsModule.jsx)):**
   - إظهار حقل `📅 شهر استحقاق السلفة (دورة الخصم)` دائماً لـ **السلفة الشهرية والمقسطة** مع التحقق من قفل الدورات المجمدة وتوجيه الحفظ لنقطة الخادم الذرية عند تغيير الموعد.

3. **نافذة معاينة طلب السلفة ([RequestsModule.jsx](file:///i:/Project/HR%20last/HR%20New/src/components/requests/RequestsModule.jsx) و[BranchManagerView.jsx](file:///i:/Project/HR%20last/HR%20New/src/components/branch-manager/BranchManagerView.jsx)):**
   - عرض شهر الاستحقاق المتوقع في بطاقة المعاينة، وإتاحة تعديله (`📅 شهر الاستحقاق / أول قسط`) للإدارة العليا لكلا النوعين (`monthly` و`installment`) في لوحة التخصيص، وتمريره ضمن `customLoanData` عند الاعتماد حتى لو لم يتغير المبلغ.

4. **نظام أجور الموظف في كشف الرواتب ومفردات المرتب وبوابة الموظف:**
   - في [PayrollModule.jsx](file:///i:/Project/HR%20last/HR%20New/src/components/payroll/PayrollModule.jsx) و[PayslipPrintModal.jsx](file:///i:/Project/HR%20last/HR%20New/src/components/payroll/PayslipPrintModal.jsx) و[printHelper.js](file:///i:/Project/HR%20last/HR%20New/src/utils/printHelper.js) و[grandPayrollExcelExporter.js](file:///i:/Project/HR%20last/HR%20New/src/utils/grandPayrollExcelExporter.js) و[EmployeePortalView.jsx](file:///i:/Project/HR%20last/HR%20New/src/components/employee-portal/EmployeePortalView.jsx):
     - إظهار السلفة/القسط المؤجَّل في كشف الشهر المؤجل منه بخصم `0.00 ج.م` وبشارة كهرمانية واضحة: `⏸️ توجد سلفة/قسط قائم ولكن تم تأجيله إلى شهر YYYY-MM`.

---

## 5. خطة التحقق (Verification Strategy)

- اختبارات `node:test` تغطي:
  1. تعديل شهر استحقاق سلفة شهرية وتأجيلها وظهور `deferredItems` في كشف الشهر المؤجَّل منه.
  2. تأجيل قسط وسطي من سلفة مقسطة مع ترحيل باقي الشهور، وبدونه.
  3. تأجيل دورة منتهية غير مجمدة (عكس `payroll_auto` وإرجاع الرصيد) ومنع التأجيل للدورات المجمدة.
  4. النقل إلى دورة منتهية سابقة غير مجمدة ومنع النقل لدورة مجمدة.
  5. السداد النقدي بمبلغ أكبر من القسط بكلٍ من وضعي `fifo` و`tail` وتأثيره على الشهر التالي والأخير.
  6. مناعة الطمس عبر `SAVE_STATE`، وإبطال بصمة `computeEmployeeDataHash`، واجتياز `npx oxlint --quiet src` و`npm run build`.

---

## 6. ما يُترك للمنفِّذ (Left to the Builder)

- تنظيم المكونات الفرعية للواجهة (مثل فصل `LoanDeferralModal` أو `OverpaymentAllocationModal` داخل ملفات مساعدة في `src/components/loans/`).
- تفاصيل التنسيق البصري المتسق مع التصميم الفاتح للنظام (`Pure Light Theme`).
