# خطة تنفيذ: حوكمة دورات الانتداب وعزل الفترات ودعم عبور الدورة الشهرية (Implementation Plan)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** عزل الانتداب ليعمل بنطاق دورة الرواتب المالية للمؤسسة بدقة تامة، بحيث لا يظهر الانتداب إلا في دورة الشهر الخاصة به أو في حالة عبور دورة الشهر، وتنقية كشف المرتب الرسمي وسجل البصمات، مع دعم الاحتساب التناسبي لبدل الانتداب.

**Architecture:** ربط محرك الانتدابات بنطاق دورة الأجور الفعلي (`getCycleDateRange`) بدلاً من الشهر التقويمي، وإلزام فحص تواريخ الانتداب لكافة الحالات حتى النشطة منها (`ACTIVE`)، وتحديث محرك الأجور (`computeEmpSummary`) وسجل البصمات (`AttendancePunchesModal`) وكشف المرتب (`printHelper`) لمنع تسريب فروع الانتداب خارج دوراتها، مع دعم الاحتساب التناسبي لبدل الانتداب عند عبور الدورات.

**Tech Stack:** React 18, JavaScript (ES6+), Node.js Test Runner, Vite.

**Spec:** [docs/superpowers/specs/2026-11-21-secondment-payroll-cycle-isolation-design.md](file:///i:/Project/HR%20last/HR%20New/docs/superpowers/specs/2026-11-21-secondment-payroll-cycle-isolation-design.md)

## Global Constraints

- الالتزام بنطاق الدورة الشهرية لإعدادات المؤسسة (`payrollPayoutStartDay = 21` كإعداد افتراضي قياسي).
- عدم المساس بسجلات الانتداب السابقة أو تغيير هيكل بياناتها بقواعد البيانات.
- الحفاظ التام على البصمات والورديات الفعلية في كلا الفرعين (الأصلي والانتداب).
- التحقق بالأدلة (Evidence Before Assertions): تمرير الاختبارات بنسبة 100% وإتمام بناء الإنتاج بدون أخطاء.

## Review Focus

1. الموظفة روان (كود 103) لا يظهر لها فرع انتداب في كشف مرتب شهر نوفمبر 2026 (دورة 21-10 إلى 20-11).
2. غياب زر فرع الانتداب `المدينة الجامعية (0)` من شريط تصفية سجل حضور دورة شهر نوفمبر 2026.
3. ظهور فرع الانتداب بوردياته في دورة شهر ديسمبر 2026 (دورة 21-11 إلى 20-12).
4. الانتداب الممتد عبر دورتين (Cross-Cycle) يظهر في كل دورة بحصتها وتوزع بدلاته تناسبياً.
5. استمرار عمل الانتدابات العادية اليومية والمفتوحة دون أي تراجع (Zero Regression).

---

### Task 1: حوكمة نطاق الدورة المحاسبية في محرك الانتدابات (`secondmentEngine.js`)

**Files:**
- Modify: `src/utils/secondmentEngine.js:35-125`
- Test: `tests/secondment_cycle_isolation_test.mjs`

**Interfaces:**
- Consumes: `isDateOrPeriodCovered(sec, targetDateOrPeriod, options)`, `getActiveSecondment(employeeId, dateStr, state, options)`
- Produces: تحقق زمني سليم يقارن تاريخ الانتداب بنطاق الدورة الحقيقي وليس التقويمي.

- [ ] **Step 1: كتابة الاختبار الأولي للتحقق من فحص الدورة المحاسبية والانتداب العابر**
  - كتابة اختبار يتحقق من أن انتداباً يبدأ في `2026-11-21` يرجع `false` لدورة `2026-11` (التي تنتهي في `20-11`) ويرجع `true` لدورة `2026-12`.

- [ ] **Step 2: تشغيل الاختبار والتحقق من الفشل الأولي**
  - تشغيل: `node tests/secondment_cycle_isolation_test.mjs`
  - النتيجة المتوقعة: FAIL لأن المحرك القديم يفحص من 1 إلى 30 نوفمبر.

- [ ] **Step 3: تحديث `isDateOrPeriodCovered` في `secondmentEngine.js`**
  - دعم قراءة نطاق دورة الشهر بواسطة `getCycleDateRange(str, options.orgSettings || {})` عندما يكون المُدخل شهراً بصيغة `YYYY-MM`.
  - مقارنة تواريخ الانتداب الفعلية مع `cycleStart` و `cycleEnd`.
  - إضافة دالة `calculateApportionedSecondmentAllowance(sec, cycleStart, cycleEnd)`.

- [ ] **Step 4: تشغيل الاختبار والتحقق من النجاح**
  - تشغيل: `node tests/secondment_cycle_isolation_test.mjs`
  - النتيجة المتوقعة: PASS لمهمة محرك الفترات.

---

### Task 2: حصر الانتداب في محرك الرواتب (`DataContext.jsx: computeEmpSummary`)

**Files:**
- Modify: `src/context/DataContext.jsx:1930-1970`
- Modify: `src/context/DataContext.jsx:2020-2055`

**Interfaces:**
- Consumes: `computeEmpSummary(empId, filterFn, monthStr, targetBranchId)`
- Produces: عدم إدراج أي فرع انتداب خارج نطاق دورة الشهر المعروض.

- [ ] **Step 1: تعديل فحص الانتداب للفرع المستهدف في `computeEmpSummary`**
  - إزالة `if (sec.status === 'ACTIVE') return true;` غير المشروطة.
  - إلزام التحقق من تداخل تواريخ الانتداب مع الدورة لجميع الحالات:
    ```javascript
    const sDate = sec.startDate ? String(sec.startDate).slice(0, 10) : '';
    const effEnd = sec.endDate || (sec.recalledAt ? String(sec.recalledAt).slice(0, 10) : '9999-12-31');
    const overlaps = (!cycleCutoffRange?.startDate || effEnd >= cycleCutoffRange.startDate) &&
                     (!cycleCutoffRange?.endDate || sDate <= cycleCutoffRange.endDate);
    if (!overlaps) return false;
    ```

- [ ] **Step 2: تعديل حصر فروع الانتداب في الحساب الشامل لكافة الفروع**
  - تطبيق نفس شرط التقاطع الزمني في حلقة `empSecondmentsPool.forEach` ومنع إضافة فرع الانتداب إذا لم يكن يغطي أياماً بالدورة.
  - تطبيق الاحتساب التناسبي لبدل الانتداب في حال عبور الدورة.

- [ ] **Step 3: تشغيل الاختبارات للتأكد من عدم إدراج المدينة الجامعية في راتب نوفمبر لروان**

---

### Task 3: تصحيح أزرار تصفية الفروع في سجل البصمات (`AttendancePunchesModal.jsx`)

**Files:**
- Modify: `src/components/attendance/AttendancePunchesModal.jsx:850-875`
- Modify: `src/components/attendance/AttendancePunchesModal.jsx:2980-3000`

**Interfaces:**
- Consumes: `employeeBranchesList` in `AttendancePunchesModal`
- Produces: ظهور زر فرع الانتداب فقط إذا كان الانتداب نشطاً بالدورة المعروضة، مع شارة ذكية بنطاق التغطية.

- [ ] **Step 1: تحديث `employeeBranchesList` في `AttendancePunchesModal.jsx`**
  - تطبيق فحص `overlaps` على كافة الانتدابات بما فيها `ACTIVE`.
  - إذا كان الانتداب يبدأ بعد نهاية الدورة المعروضة أو ينتهي قبل بدايتها، يتم استبعاده تماماً.

- [ ] **Step 2: إضافة شارة التغطية الذكية على الزر**
  - إذا كان الانتداب يعبر جزءاً من الدورة، إظهار الشارة الذكية لتوضيح الفترة بدقة.

---

### Task 4: تنقية كشف المرتب الرسمي المطبوع A4 (`printHelper.js` & `PayslipPrintModal.jsx`)

**Files:**
- Modify: `src/utils/printHelper.js:500-530`
- Modify: `src/components/payroll/PayslipPrintModal.jsx:1120-1150`

**Interfaces:**
- Consumes: `assignedBranches`, `showPerBranchBreakdown`
- Produces: عدم تقسيم كشف المرتب إلى بطاقتي فرعين إذا كان فرع الانتداب 0 ساعة ولا يغطي هذه الدورة.

- [ ] **Step 1: تحديث بناء `assignedBranches` في `printHelper.js`**
  - تنقية الفروع المستخرجة من `summary.perBranch`: استبعاد أي فرع لا يمتلك ساعات عمل مسجلة (`hours > 0`) ولا ينتمي للفروع الأساسية للموظف، ما لم يكن انتداباً يغطي أياماً بتلك الدورة.

- [ ] **Step 2: تحديث `PayslipPrintModal.jsx` لمطابقة نفس المنطق**

---

### Task 5: جناح الاختبارات الشاملة وبناء الإنتاج

**Files:**
- Create: `tests/secondment_cycle_isolation_test.mjs`

- [ ] **Step 1: تشغيل جناح اختبارات حوكمة الانتدابات وعزل الدورات**
  - تشغيل: `node tests/secondment_cycle_isolation_test.mjs`
  - التأكد من اجتياز 100% من الاختبارات.

- [ ] **Step 2: تشغيل الاختبارات السابقة لضمان عدم حدوث أي تراجع**
  - تشغيل: `node tests/employee_termination_lifecycle_test.mjs`
  - تشغيل: `node tests/tier_recurrence_and_waivers_test.mjs`

- [ ] **Step 3: بناء نسخة الإنتاج الرسمية**
  - تشغيل: `npm run build`
  - التأكد من خلو البناء من أي أخطاء.
