# وثيقة التصميم الهندسي: نظام الراتب الثابت الأساسي بثلاثة أنماط احتساب (Fixed Base Salary Modes)

**تاريخ الإعداد:** 2026-12-03  
**النطاق:** نظام الموارد البشرية والرواتب — واجهة الويب (React/Vite)، الخادم (Node.js/PostgreSQL)، تصدير الإكسل والطباعة، وتطبيق الموبايل (Flutter)  
**الحالة:** مكتملة بعد المراجعة الهندسية — جاهزة للاعتماد النهائي (`/writing-plans`)  

---

## 1. الهدف والدافع (Intent & Why)

يعمل محرك الرواتب الحالي في PharmaSystem ([branchMatcher.js](file:///i:/Project/HR%20last/HR%20New/src/utils/branchMatcher.js)، [unifiedPayrollEngine.js](file:///i:/Project/HR%20last/HR%20New/src/utils/unifiedPayrollEngine.js)، [payrollSummaryEngine.js](file:///i:/Project/HR%20last/HR%20New/src/utils/payrollSummaryEngine.js)) بنظام واحد فعلي هو **نظام الساعة الشهرية (`monthly_hourly`)**، حيث يكتسب الموظف أجره بجمع `(ساعات العمل الفعلية + ساعات الإجازة المدفوعة) × أجر الساعة` مع الاعتماد على تخمين رقمي لنمط الراتب (`< 150` / `150..2000` / `>= 2000`). المطلوب إضافة وضع صريح مستقل لكل موظف ولكل فرع لـ **نظام الراتب الثابت الأساسي (`fixed_salary`)** مع ثلاث منطقيات احتساب إدارية، وتطبيق قواعد الدورة المنجزة حتى اليوم، وإدراج نوع طلب اعتماد ساعات اليوم الجديد للإدارة العليا، وتوحيد الحسابات عبر الويب والخادم والإكسل والطباعة وتطبيق الموبايل.

---

## 2. الأهداف وغير الأهداف والمحظورات (Goals, Non-Goals, Anti-Goals)

### الأهداف (Goals)
1. إتاحة التبديل الصريح **لكل موظف ولكل فرع على حدة** داخل ملف الموظف بين `monthly_hourly` (نظام الساعة الشهرية الحالي) و`fixed_salary` (نظام الراتب الثابت الأساسي).
2. اعتماد معادلة الأسعار الصريحة لنظام الراتب الثابت:
   - `dailyRate = round2(monthlyBaseSalary / workDaysPerMonth)`
   - `hourlyRate = round2(dailyRate / workHoursPerDay)` (القسمة على عدد ساعات اليوم المدخلة في ملف الموظف بدون طرح البريك)
   - `minuteRate = hourlyRate / 60`
3. تنفيذ المنطقيات الثلاثة لنظام الراتب الثابت:
   - **المنطق الأول (`fixed_full`)**: نزول الراتب بغض النظر عن البصمة، مع خصم أجر اليوم عن كل يوم إجازة بدون أجر، وبدون تطبيق الأجر الإضافي أو لائحة التأخير.
   - **المنطق الثاني (`fixed_punch_day`)**: احتساب أجر اليوم كاملاً ببصمة الدخول والخروج بغض النظر عن المدة، مع خصم الغياب والإجازة بدون أجر؛ وخيار إضافي للحد الأدنى (نسبة مئوية من الجدول أو عدد ساعات ثابت يُقاس **بعد خصم ساعة البريك**) يُرسل عند عدم استيفائه طلب اعتماد جديد للإدارة العليا (`admin_only`)، وعند الرفض يُخصم أجر اليوم وتظهر عبارة **`"لم يتم قضاء عدد الساعات المعتمدة لك"`**؛ مع دعم الأجر الإضافي بالطلب، وإمكانية تفعيل/إيقاف لائحة التأخير اختيارياً.
   - **المنطق الثالث (`fixed_actual_strict`)**: احتساب أجر اليوم بالانضباط الفعلي مع فترة سماح:
     - الحضور خلال فترة السماح ➔ أجر اليوم كامل.
     - الحضور بعد فترة السماح ➔ خصم الوقت **من بداية الشيفت المجدول حتى البصمة الفعلية** بسعر الدقيقة، مع ظهور التفاصيل في الكشف.
     - الانصراف قبل نهاية الشيفت المجدول ➔ خصم الوقت **من بصمة الخروج حتى نهاية الشيفت المجدول** بسعر الدقيقة.
     - عند اعتماد **إذن تأخير أو خروج مبكر مدفوع (`paid`)** ➔ إعفاء كامل عن خصم الدقائق وعن لائحة الجزاءات لنفس الجانب (دخول/خروج).
     - عند اعتماد **إذن تأخير أو خروج مبكر غير مدفوع (`unpaid`)** ➔ **خصم دقائق/ساعات الإذن بسعر الدقيقة/الساعة مع الإعفاء من لائحة جزاءات التأخير فقط**؛ وفي حالة **إلغاء الإذن** يُطبّق النظام الحالي للإلغاء (عودة التقييم واللائحة والخصم تلقائياً).
     - إمكانية تفعيل/إيقاف لائحة التأخير اختيارياً، وعند تفعيلها **يتم الجمع بين لائحة التأخير ودقائق الخصم الفعلي**.
     - الغياب أو الإجازة بدون أجر ➔ خصم أجر اليوم.
     - تطبيق الأجر الإضافي بالطلب.
4. احتساب **الأيام المنجزة فقط حتى تاريخ اليوم** في الدورة الجارية، ومن **أول تاريخ التعيين حتى اليوم** في حالة التعيين الجديد خلال الدورة، ومع تثبيت الراتب الأساسي الشهري كاملاً في **الدورة المكتملة** مع احترام دورة الشهر المعتمدة (`periodEngine.js`).
5. تحديث كشف الرواتب، الخط الزمني، الطباعة، الإكسل، وتطبيق الموبايل (`pharma_employee_app`) ليعكس المنطق المختار وتفاصيله بدقة 100%.

### غير الأهداف و المحظورات (Non-Goals & Anti-Goals)
- **غير الأهداف:** لا تغيير في معادلات الموظفين الباقين على `monthly_hourly`؛ ولا مساس بوحدات الـ POS أو المخزون أو تطبيق `src-windows` في هذه المرحلة.
- **المحظورات:** يُمنع تدمير أو تغيير أرصدة الدورات المغلقة السابقة بأثر رجعي، ويُمنع التخمين الرقمي لوضع الراتب متى حُدد `wageMode`، ويُمنع تصعيد صلاحية اعتماد طلب الساعات عن `admin_only`.

---

## 3. القيود التقنية (Constraints)
- **التخزين الخادمي الآمن:** الحفظ الذري عبر شرائح `public.app_settings` ([targeted-storage.js](file:///i:/Project/HR%20last/HR%20New/server/targeted-storage.js)) وإسقاط `public.shift_entries` و`public.requests` دون كسر الجداول القائمة.
- **حوكمة الدورات المجمدة و`decisionRevision`:** احترام حظر التعديل في الدورات المجمدة (`CYCLE_FROZEN`) في [requests-decide-handler.js](file:///i:/Project/HR%20last/HR%20New/server/requests-decide-handler.js).
- **توحيد الحساب (SSOT):** تطابق حسابي تام بين الويب، الخادم، الإكسل، الطباعة، وتطبيق Flutter.

---

## 4. البدائل الهندسية والنهج المختار (Approaches)

- **البديل أ (المرفوض):** حشو شروط `if/else` داخل `calculateRatesAndSalaries` و`payrollSummaryEngine.js` (1670 سطر) مباشرةً. يؤدي لتشابك نظام الساعات مع نظام الأيام الثابتة وارتفاع خطر الأعطال.
- **البديل ب (المختار):** إنشاء محرك نقي معزول `src/utils/fixedSalaryEngine.js` + طبقة سياسة مؤرخة بالدورة (`resolveEffectiveWagePolicy` مع `wageHistory`) لكل موظف ولكل فرع في `branchesDetails`، يستدعيها `payrollSummaryEngine.js` و`unifiedPayrollEngine.js` و`payrollTimelineHelper.js` و`grandPayrollExcelExporter.js` والخادم عند `wageMode === 'fixed_salary'`.

---

## 5. نموذج البيانات وتخزين قواعد البيانات (Data Model & Schema)

### 5.1 سياسة الأجر على مستوى الموظف وكل فرع (`branchesDetails[i]` و`emp`)
```js
wageMode: 'monthly_hourly' | 'fixed_salary', // الافتراضي للبيانات القديمة: 'monthly_hourly'
fixedSalaryConfig: {
  monthlyBaseSalary: Number,
  workDaysPerMonth: Number,              // افتراضي: 26
  workHoursPerDay: Number,               // ساعات الشيفت في الملف (افتراضي: 8)
  breakHoursPerDay: Number,              // ساعات البريك (افتراضي: 0)
  logicType: 'fixed_full' | 'fixed_punch_day' | 'fixed_actual_strict',
  enableLatePenaltyPolicy: Boolean,      // اختياري في المنطق 2 و 3 فقط (غير مفعّل في المنطق 1)
  // إعدادات المنطق 2:
  requireMinHoursThreshold: Boolean,
  thresholdMode: 'percentage' | 'fixed_hours',
  thresholdValue: Number,                // مثال: 75% أو 6 ساعات
  // إعدادات المنطق 3:
  graceMinutes: Number,                  // مدة السماح بالدقائق (مثال: 15)
  effectiveFromCycle: 'YYYY-MM'
},
wageHistory: [
  {
    effectiveFromCycle: 'YYYY-MM',
    wageMode: 'monthly_hourly' | 'fixed_salary',
    salary: String,
    workHoursPerDay: String,
    workDaysPerMonth: String,
    breakHours: String,
    fixedSalaryConfig: Object,
    updatedAt: ISOString
  }
]
```

### 5.2 حقول الشيفت (`shift` و`public.shift_entries.payload`) وقاعدة بيانات الطلبات
- في `shift` و`public.shift_entries.payload`:
  - `fixedHoursApprovalStatus`: `'none' | 'pending' | 'approved' | 'rejected'`
  - `fixedHoursApprovalRequestId`: `String | null`
  - `fixedHoursDeficitReason`: `String | null` (يحمل `"لم يتم قضاء عدد الساعات المعتمدة لك"` عند الرفض)
  - `fixedStrictLateMinutes`: `Number`
  - `fixedStrictEarlyMinutes`: `Number`
- في `public.requests` و`app_settings.requests`:
  - **`type`: `'fixed_day_hours_approval'`** (`targetApproval: 'admin_only'`).
  - معرف حتمي على مستوى اليوم/الشيفت لمنع التكرار: `req_fdh_${empId}_${cleanDate}` (أو `req_fdh_${shiftId}` مع فهرسة اليوم لتجميع الورديات المجزأة).
  - الحقول: `employeeId`, `employeeCode`, `branchId`, `shiftId`, `shiftIds`, `date`, `scheduledHours`, `requiredHours`, `actualWorkedHours`, `thresholdMode`, `thresholdValue`, `dailyRateSnapshot`, `status`, `decisionRevision`.

---

## 6. المواصفات الحسابية الدقيقة (Payroll Math & Accounting Contract)

### 6.1 معادلة الأسعار لوضع `fixed_salary` (وتطبيقها على المحركات الثانوية)
```text
dailyRate  = round2(monthlyBaseSalary / workDaysPerMonth)
hourlyRate = round2(dailyRate / workHoursPerDay) // على ساعات الشيفت بالملف بدون طرح البريك
minuteRate = hourlyRate / 60
```
- جميع المحركات الثانوية (`getAuthoritativeEmployeeRates`, `adjustmentCalculationEngine.js`, `server/adjustment-helpers.js`, `computeLatenessFinancialAmount`, وجزاءات الأيام التأديبية) تستخدم هذه المعدلات عند `wageMode === 'fixed_salary'` وتتجاوز التخمين الرقمي (`<150 / >=2000`).

### 6.2 المحاسبة التنازلية (Top-Down) ومعالجة الدورات المكتملة والجارية
- **قرار محاسبي (Call A):** في نظام `fixed_salary`، يمثل `baseEarnings` **الاستحقاق الأساسي الإجمالي للفترة المحتسبة (Accrued Gross Base)**، وتظهر جميع الاستقطاعات (`absenceDeduction`, `unpaidLeaveDeduction`, `fixedHoursDeficitDeduction`, `fixedStrictTimeDeduction`, `lateDeduction`) كخصومات صريحة داخل `totalDeduction` بحيث:
  `netSalary = baseEarnings + overtimeEarnings + totalBonus + totalAllowances - totalDeduction`.
  هذا يمنع أي خصم مزدوج ويجعل كشف الرواتب والإكسل متطابقين 100%.
- **نافذة الدورة المنجزة (`[effectiveStart .. effectiveEnd]`):**
  - `effectiveStart = max(cycleStart, emp.hireDate || cycleStart)`
  - `effectiveEnd = min(cycleEnd, todayStr, emp.terminationDate || cycleEnd)`
  - **الدورة المكتملة الكاملة** (`todayStr >= cycleEnd && effectiveStart === cycleStart && effectiveEnd === cycleEnd`):
    يُثبّت الاستحقاق الأساسي الإجمالي (`baseEarnings`) في جميع المنطقيات الثلاثة (1 و2 و3) على **`monthlyBaseSalary` كاملاً** بغض النظر عن كون الدورة 28 أو 30 أو 31 يوماً (باحترام نطاق الدورة في `periodEngine.js`)، ثم تُخصم منه أيام الغياب وأيام الإجازة بدون أجر وأيام رفض الساعات وخصومات الدقائق.
  - **الدورة الجارية أو التعيين/الاستقالة في منتصف الدورة** (`effectiveStart > cycleStart || todayStr < cycleEnd`):
    تُحتسب **الأيام المنجزة حتى اليوم** (`accomplishedCalendarWorkDays`: عدد الأيام المجدولة كأيام عمل — دون الراحات الأسبوعية ودون `no_shift` — داخل `[effectiveStart .. effectiveEnd]`، مع استثناء اليوم الحالي إن لم يبدأ/ينتهِ بعد في المنطق 2/3 إذا لم يبصم بعد)، ويكون الاستحقاق الإجمالي الأساسي:
    `baseEarnings = min(monthlyBaseSalary, accomplishedCalendarWorkDays * dailyRate)`.
- **الموظف بدون جدول شهري معتمد والعمل في يوم الراحة (Call B):**
  - إذا لم يكن للموظف الثابت جدول شهري معتمد، يُرجع إلى `workHoursPerDay` وأيام الراحة الأسبوعية `emp.weeklyRestDays` (بدلاً من تحويل كل أيامه إلى `no_shift` = 0 ج.م).
  - الحضور في يوم الراحة الأسبوعية (`isScheduledOff`): لا يُحسب في المنطق 1 (`0` إضافي)؛ وفي المنطق 2 و3 يُحتسب كساعات إضافية خاضعة لطلب الموافقة (`approvedOtHours * hourlyRate`) دون إضافة `dailyRate` فوق سقف `monthlyBaseSalary`.

### 6.3 قواعد المنطقيات الثلاثة على مستوى اليوم
1. **المنطق الأول (`fixed_full`):**
   - كل يوم عمل في `[effectiveStart .. effectiveEnd]` مستحق بالكامل بغض النظر عن البصمة.
   - كل يوم **إجازة بدون أجر** في النطاق ➔ `unpaidLeaveDeduction += dailyRate`.
   - `overtimeEarnings = 0`، `lateDeduction = 0`.
2. **المنطق الثاني (`fixed_punch_day`):**
   - **الغياب** (يوم عمل ماضٍ `< todayStr` بلا بصمة مكتملة وبلا إجازة) ➔ `absenceDeduction += dailyRate`.
   - **الإجازة بدون أجر** ➔ `unpaidLeaveDeduction += dailyRate`.
   - **يوم به بصمة دخول وخروج (تُجمع ساعات الورديات المجزأة لنفس اليوم — Call D):**
     - إذا `requireMinHoursThreshold === false` ➔ لا خصم (`dayEarned = dailyRate`).
     - إذا `requireMinHoursThreshold === true`:
       - يُقاس تحقق الحد الأدنى على **صافي ساعات العمل الفعلية بعد خصم البريك (`actualWorkedHours` من `workHoursEngine.js`)** مقابل `requiredHours` (`scheduledDayHours * pct/100` أو `fixedHours`).
       - إذا `actualWorkedHours >= requiredHours` أو تم اعتماد `fixed_day_hours_approval` ➔ لا خصم.
       - إذا `actualWorkedHours < requiredHours` وحالة الطلب `rejected` ➔ `fixedHoursDeficitDeduction += dailyRate` ويُعرض في السطر والكشف: **`"لم يتم قضاء عدد الساعات المعتمدة لك"`**.
       - إذا حالة الطلب `pending` ➔ يُحجز `dailyRate` كمستحق معلق (`fixedHoursDeficitDeduction += dailyRate` أو `pendingDailyAmount`) مع شارة واضحة `⏳ بانتظار موافقة الإدارة العليا`.
   - **الأجر الإضافي:** يُطبق بالطلب (`approvedOtHours * hourlyRate`).
   - **لائحة التأخير:** تُطبق **فقط** عند تفعيل `enableLatePenaltyPolicy === true`.
3. **المنطق الثالث (`fixed_actual_strict`):**
   - **الغياب** أو **الإجازة بدون أجر** ➔ خصم `dailyRate`.
   - **يوم به بصمة دخول وخروج مكتملة (بسقف خصم يومي `<= dailyRate` للورديات المتعددة لنفس اليوم):**
     - **تقييم التأخير:** `lateMinutes = max(0, actualIn - scheduledStart)`.
       - إذا `lateMinutes <= graceMinutes` ➔ `arrivalDeduction = 0`.
       - إذا `lateMinutes > graceMinutes`:
         - إذن تأخير معتمد **مدفوع (`paid`)** ➔ `arrivalDeduction = 0` وإعفاء من اللائحة.
         - إذن تأخير معتمد **غير مدفوع (`unpaid`)** ➔ `arrivalDeduction = round2(min(lateMinutes, permissionMinutesOrFull) * minuteRate)` — بتطبيق خصم دقائق/ساعات الإذن كاملةً `lateMinutes * minuteRate` مع **الإعفاء من لائحة جزاءات التأخير**؛ وإذا أُلغي الإذن (`cancelled`) يعود النظام الحالي في الإلغاء تلقائياً.
         - بدون إذن ➔ خصم كامل الوقت من بداية الشيفت المجدول حتى البصمة الفعلية: `arrivalDeduction = round2(lateMinutes * minuteRate)`.
     - **تقييم الخروج المبكر:** `earlyMinutes = max(0, scheduledEnd - actualOut)` (مع دعم عبور منتصف الليل).
       - إذن خروج مبكر معتمد **مدفوع (`paid`)** ➔ `earlyDeduction = 0`.
       - إذن خروج مبكر معتمد **غير مدفوع (`unpaid`)** ➔ `earlyDeduction = round2(earlyMinutes * minuteRate)` مع الإعفاء من جزاءات اللائحة؛ وعند الإلغاء يعود الخصم والنظام الحالي.
       - بدون إذن ➔ `earlyDeduction = round2(earlyMinutes * minuteRate)`.
     - `dayTimeDeduction = min(dailyRate, round2(arrivalDeduction + earlyDeduction))`.
   - **لائحة التأخير والأجر الإضافي:**
     - عند تفعيل `enableLatePenaltyPolicy === true` **يتم الجمع بين لائحة التأخير التراكمية ودقائق الخصم الفعلي** (`totalLateAndStrictDeduction = strictTimeDeduction + tieredLateDeduction`).
     - يُطبق الأجر الإضافي بالطلب (`approvedOtHours * hourlyRate`).

---

## 7. الخادم، الإكسل، وتطبيق الموبايل (Backend, Excel & Mobile Calls)

1. **توليد ومعالجة طلبات الساعات (Call D):**
   - وحدة `server/fixed-salary-helpers.js` تُستدعى في `biometric-manager.js` و`shifts-mutate-handler.js` عند إغلاق/تعديل الشيفت: تولد طلب `fixed_day_hours_approval` (`admin_only`) عند نقص الساعات في المنطق 2 (باستثناء الإدخال/الاعتماد الإداري المباشر من المالك/الأدمن لتفادي الاعتماد المزدوج لنفس الشخص).
   - إذا عُدلت البصمة لاحقاً وأصبحت الساعات كافية (`actualWorkedHours >= requiredHours`)، يتم تلقائياً مسح حالة العجز/الرفض وإلغاء الطلب المعلق.
   - في `server/request-decision-executor.js` عند إلغاء إذن (`cancelled`) لموظف بالمنطق 3، يُستدعى مسار إعادة التقييم الحالي فيُفعّل خصم الدقائق ولائحة التأخير تلقائياً.
2. **عقد الإكسل ذو الـ 23 عموداً (`grandPayrollExcelExporter.js` — Call A):**
   - في صفوف `fixed_salary`: لا يُكتب `ROUND(G*I, 2)` في العمود `J`؛ بل تُوضع صيغة/قيمة الاستحقاق الأساسي الصحيح (`baseEarnings` المحسوب من الأيام المنجزة/الراتب الثابت)، وتوضع خصومات التأخير/الخروج المبكر + اللائحة في عمود خصم التأخير `Q`، وخصم الغياب + الإجازة بدون أجر + أيام نقص الساعات المرفوضة في عمود خصم الغياب `R`، فتظل معادلات `U = SUM(Q:T)` و`V = P - U` وورقة `ملخص تكاليف الفروع` متطابقة 100% دون أي تعديل كاسر لأرقام الأعمدة.
3. **تعدد الفروع وتطبيق الموبايل (`pharma_employee_app` — Call C):**
   - تقييم كل فرع وفق `wageMode` و`fixedSalaryConfig` الخاصة به مع منع احتساب نفس اليوم غياباً في فرع إذا كان الموظف مجدولاً أو بصم في فرع آخر باليوم ذاته؛ وتوريث معدل الانتداب إذا لم يُحدد أجر ساعة انتداب خاص.
   - في الموبايل: تحديث `/api/employee/dashboard-snapshot` (أو مسار ملخص الراتب الخادمي) ليعيد الملخص المحسوب بالمحرك الخادمي المعتمد (لتفادي بتر الـ 45 يوماً وغياب `lateIncidents` و`adjustments` في الدفعة الحالية) بالتوازي مع تحديث `UserModel` و`PayrollCalculationService` في Dart لدعم الوضع الثابت محلياً.

---

## 8. تغييرات الواجهات والتحقق (UI/UX & Verification)

1. **ملف الموظف ([EmployeeFileModal.jsx](file:///i:/Project/HR%20last/HR%20New/src/components/employees/EmployeeFileModal.jsx), [EmployeeModal.jsx](file:///i:/Project/HR%20last/HR%20New/src/components/employees/EmployeeModal.jsx), [EmployeeSalaryDetailsModal.jsx](file:///i:/Project/HR%20last/HR%20New/src/components/employees/EmployeeSalaryDetailsModal.jsx)):**
   - مفتاح تبديل `نظام الساعة الشهرية` ⇄ `نظام الراتب الثابت الأساسي` داخل كل بطاقة فرع في `branchesDetails`.
   - بطاقات اختيار المنطق (1 / 2 / 3) مع الحقول الشرطية (حد أدنى `%` أو `ساعات` للمنطق 2، فترة السماح للمنطق 3، ومفتاح تفعيل/إيقاف لائحة التأخير للمنطق 2 و3) + معاينة حية لأجر اليوم والساعة والدقيقة + زر محاكاة الأثر المالي.
2. **كشف الرواتب والطباعة والطلبات ([PayrollModule.jsx](file:///i:/Project/HR%20last/HR%20New/src/components/payroll/PayrollModule.jsx), [PayslipPrintModal.jsx](file:///i:/Project/HR%20last/HR%20New/src/components/payroll/PayslipPrintModal.jsx), [payrollTimelineHelper.js](file:///i:/Project/HR%20last/HR%20New/src/utils/payrollTimelineHelper.js), [RequestsModule.jsx](file:///i:/Project/HR%20last/HR%20New/src/components/requests/RequestsModule.jsx)):**
   - تكييف عرض كشف الراتب والجدول اليومي والطباعة حسب المنطق المختار، مع إظهار تفاصيل التأخير من بداية الشيفت والخروج المبكر وقيمة كل دقيقة/يوم ورسالة `"لم يتم قضاء عدد الساعات المعتمدة لك"` عند رفض الطلب.
3. **التحقق:** اختبارات `node --test` شاملة لجميع المنطقيات وحالات الحافة (28/31 يوماً، تعيين منتصف الشهر، بريك المنطق 2، إذن مدفوع/غير مدفوع/ملغى في المنطق 3، الجمع مع اللائحة، الإضافي في 2 و3 فقط، الإكسل، تعدد الفروع) + `npx oxlint --quiet src` + `npm run build` + فحص الواجهات عبر `playwright-cli`.
