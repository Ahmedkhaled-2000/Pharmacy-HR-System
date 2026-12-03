# خطة تنفيذ: دورة حياة إنهاء خدمة الموظفين وعزل الفروع وحصانة الأجور (Implementation Plan)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** عزل الموظف المنتهية خدمته فورياً من جدول الفرع الشهري ولوحة تحكم الإدارة العليا اللحظية وكافة صفحات الفرع، مع توفير حصانة مالية تمنع خصم الغياب بعد الاستقالة، والاحتفاظ بسجل بصماته وراتبه بالفرع المستقيل منه في كشف الرواتب ونظام الأجور حتى انتهاء دورة الشهر.

**Architecture:** الفصل المعماري الذري بين الفروع النشطة والأرشيف المالي (Approach A): نقل الفرع المنتهي فوراً من `emp.branchesDetails` إلى `emp.archivedBranchesDetails` مع وسم `payrollGraceCycle` و `terminationDate`، مع معالجة البيانات السابقة (Auto-Healing)، وتحديث محرك الأجور لمنع احتساب الغياب بعد تاريخ الاستقالة، وتمكين كشف الرواتب من قراءة الأرشيف المالي لدورة شهر الاستقالة فقط.

**Tech Stack:** React 18, JavaScript (ES6+), Vitest/Node Test Runner, Vite.

**Spec:** [docs/superpowers/specs/2026-11-21-employee-termination-branch-lifecycle-design.md](file:///i:/Project/HR%20last/HR%20New/docs/superpowers/specs/2026-11-21-employee-termination-branch-lifecycle-design.md)

## Global Constraints

- الحفاظ التام على البصمات الخام (Punches) وسجلات الورديات الفعلية (Shifts).
- عدم المساس بعمل الموظف في الفروع الأخرى غير المنتهية لموظفي الفروع المتعددة.
- منع أي خصم غياب تعسفي للموظف بعد تاريخ آخر يوم عمل رسمي له.
- عدم كسر أو تعديل الـ Schemas في قواعد البيانات أو الخادم السحابي.
- التحقق بالأدلة (Evidence Before Assertions): تشغيل الاختبارات بنجاح 100% وإتمام بناء الإنتاج بدون أي أخطاء.

## Review Focus

1. الموظف صبري (كود 102) المنتهية خدمته من فرع منار في 2026-11-21 لا يظهر في جدول الفرع لشهر ديسمبر 2026 أو نوفمبر 2026.
2. عداد قوة موظفي فرع منار في جدول الورديات ينخفض فورياً بمقدار 1 موظف (من 9 إلى 8).
3. الموظف لا يظهر في لوحة تحكم الإدارة العليا اللحظية كـ "لم يبصم بهذا الفرع".
4. محرك الرواتب لا يخصم أي غياب في الأيام بعد تاريخ الاستقالة (من 22 إلى 30 نوفمبر).
5. كشف رواتب شهر نوفمبر 2026 يظهر الموظف بكامل ساعاته وبصماته للفرع المنتهي منه مع شارة التصفية، بينما يختفي تماماً في كشف رواتب ديسمبر 2026.

---

### Task 1: محرك البيانات ومعالجة السجلات القديمة (Data Model Decoupling & Auto-Healing)

**Files:**
- Modify: `src/components/employees/EmployeeCardsGrid.jsx:380-455`
- Modify: `src/context/DataContext.jsx:1675-1715`
- Modify: `src/utils/formatters.js:1725-1750`
- Test: `tests/employee_termination_lifecycle_test.mjs`

**Interfaces:**
- Consumes: `emp.branchesDetails`, `emp.archivedBranchesDetails`, `data.terminationDate`, `data.targetBranchId`
- Produces: نقي تماماً من الفرع المنتهي في `emp.branchesDetails`، وسجل محاسبي موسوم في `emp.archivedBranchesDetails` مع `payrollGraceCycle` و `terminationDate`.

- [ ] **Step 1: كتابة اختبار التحقق من الفصل الذري ونقل السجلات للأرشيف**
  - كتابة اختبار يتحقق من أن إنهاء الخدمة من فرع يحذف الفرع من `branchesDetails` ويضيفه إلى `archivedBranchesDetails` مع وسم الدورة، واختبار دالة المعالجة التلقائية للسجلات القديمة (Auto-Healing).

- [ ] **Step 2: تشغيل الاختبار والتحقق من الفشل الأولي**
  - تشغيل: `node tests/employee_termination_lifecycle_test.mjs`
  - النتيجة المتوقعة: FAIL لوجود `cycle_terminated` داخل `branchesDetails`.

- [ ] **Step 3: تعديل دالة إنهاء الخدمة `handleConfirmTermination` في `EmployeeCardsGrid.jsx`**
  - إزالة الفرع المنتهي فورياً من `updatedBranchesDetails`.
  - إضافة سجل الفرع المنتهي إلى `emp.archivedBranchesDetails` مع الحقول:
    `{ branchId, branchName, salary, terminationDate, terminatedCycleMonth, payrollGraceCycle: termCycleMonth, finalSettlement, clearanceNotes, signedClearanceDoc, terminatedAt }`.
  - تحديث الفرع الأساسي للموظف ليكون أحد الفروع النشطة المتبقية.

- [ ] **Step 4: إضافة دالة المعالجة الذاتية (Auto-Healing Hook) في `DataContext.jsx`**
  - عند تحميل الموظفين أو تهيئة الحالة، فحص أي موظف لديه عناصر في `branchesDetails` بحالة `cycle_terminated` أو `isTerminatedInCycle`؛ ونقلها فوراً إلى `archivedBranchesDetails` وحذفها من `branchesDetails` وتثبيت الحالة.

- [ ] **Step 5: تشغيل الاختبار والتحقق من النجاح**
  - تشغيل: `node tests/employee_termination_lifecycle_test.mjs`
  - النتيجة المتوقعة: PASS لمهمة البيانات.

---

### Task 2: تصحيح لوحة تحكم الإدارة العليا اللحظية (Dashboard Live Attendance)

**Files:**
- Modify: `src/components/dashboard/Dashboard.jsx:100-140`
- Modify: `src/components/dashboard/Dashboard.jsx:290-320`

**Interfaces:**
- Consumes: `empBelongsToBranch(emp, branchId, date)`
- Produces: `empBelongsToBranch` يرجع `false` قطعياً لأي فرع تم إنهاء الخدمة منه، أو إذا كان تاريخ اليوم `>= terminationDate`.

- [ ] **Step 1: كتابة اختبار مطابقة لوحة التحكم اللحظية**
  - التحقق من أن موظفاً تم إنهاء خدمته في 2026-11-21 لا يظهر في `branchEmployeesMap` لفرع منار في تاريخ 2026-11-21 أو التواريخ اللاحقة.

- [ ] **Step 2: تحديث `empBelongsToBranch` في `Dashboard.jsx`**
  - فحص `emp.terminationDate`: إذا كان تاريخ العرض `>= emp.terminationDate` للموظف المستقيل كلياً، يرجع `false`.
  - فحص الفرع: التحقق فقط من الفروع النشطة في `emp.branchesDetails` و `emp.branchId`.
  - استبعاد أي فرع موجود في `archivedBranchesDetails` أو موسوم بإنهاء الخدمة.

- [ ] **Step 3: التحقق من نجاح الاختبار**
  - تشغيل اختبارات لوحة التحكم والتأكد من عدم ظهوره كـ "لم يبصم بهذا الفرع".

---

### Task 3: إخفاء الموظف من جدول الفرع الشهري وتحديث عداد القوة العاملة (Monthly Roster Concealment)

**Files:**
- Modify: `src/components/branches/BranchMonthlyRosterModule.jsx:830-895`
- Modify: `src/components/branches/BranchMonthlyRosterModule.jsx:1440-1460`

**Interfaces:**
- Consumes: `branchEmployees` useMemo, `selectedMonth`, `currentBranch`
- Produces: قائمة موظفي الفرع خالية تماماً من الموظف المنتهية خدمته من الفرع، وعداد قوة الفرع محدث بدقة.

- [ ] **Step 1: إضافة فحص استبعاد المنتهية خدمتهم في `BranchMonthlyRosterModule.jsx`**
  - في دالة فلترة `regularEmps`:
    - استبعاد أي موظف تم إنهاء خدمته من هذا الفرع سواء بالإنهاء الكلي أو بإنهاء فرعي.
    - فحص `emp.archivedBranchesDetails`: إذا كان الفرع مؤرشفاً كمنتهي الخدمة وتاريخ الاستقالة يقع في هذا الشهر أو قبله، يُستبعد تماماً.
  - في عداد قوة الفرع (السطر `1451` والبطاقات العلوية):
    - تطبيق نفس الفلتر الصارم لضمان تطابق الرقم المعروض مع عدد الصفوف الفعلية.

- [ ] **Step 2: التحقق من إخفاء السطر واختبار عداد موظفي الفرع**
  - التحقق من أن صبري (102) لا يظهر في جدول شهر ديسمبر 2026 أو نوفمبر 2026 لفرع منار، وأن العداد يُظهر 8 موظفين بدلاً من 9.

---

### Task 4: الحصانة المالية من الغياب وحفظ مستحقات الفرع المؤرشف في محرك الرواتب (`DataContext.jsx`)

**Files:**
- Modify: `src/context/DataContext.jsx:1625-1675` (`getAbsenceDaysCount`)
- Modify: `src/context/DataContext.jsx:1860-1920` (`computeEmpSummary`)

**Interfaces:**
- Consumes: `getAbsenceDaysCount(empId, monthStr)`, `computeEmpSummary(empId, filterFn, monthStr, targetBranchId)`
- Produces: عدم خصم أي يوم غياب بعد تاريخ الاستقالة، واحتساب ساعات وأجر الفرع المستقيل منه عن الشهر الذي عمل به بدقة متناهية.

- [ ] **Step 1: كتابة اختبار الحصانة المالية من الغياب**
  - اختبار أن موظفاً استقال في 2026-11-21 لا يُحسب عليه أي غياب في الأيام 22-30 نوفمبر، وأن `getAbsenceDaysCount` لا ترتفع بعد تاريخ الاستقالة.

- [ ] **Step 2: تحديث `getAbsenceDaysCount` في `DataContext.jsx`**
  - إضافة صمام الأمان:
    `if (emp.terminationDate && dateStr > emp.terminationDate) continue;`
  - فحص الفروع المؤرشفة: إذا كان الموظف لديه فرع مؤرشف بتاريخ إنهاء، لا يُحسب غياب لهذا الفرع بعد تاريخ إنهاء خدمته منه.

- [ ] **Step 3: تحديث `computeEmpSummary` في `DataContext.jsx`**
  - عند بناء قائمة فروع الموظف `branches`:
    - إذا كان هناك فرع في `emp.archivedBranchesDetails` يطابق `targetBranchId` ودورة الحساب `payrollGraceCycle` (أو لديه ورديات فعلية في هذا الفرع خلال فترة الفلترة)، يتم إدراجه في حسابات الراتب للدورة بحصته وساعاته ومعدل أجره.
  - حساب إجمالي الساعات الفعلية والأجر الأساسي للفرع المنتهي منه بناءً على الوردوريات المسجلة حتى تاريخ الاستقالة.

- [ ] **Step 4: تشغيل الاختبار والتحقق من ثبات الحسابات**
  - تشغيل الاختبار والتحقق من حساب راتب شهر نوفمبر بدقة تامة وبدون خصم غياب وهمي.

---

### Task 5: كشف الرواتب ومسير الأجور للشهر المعروض (`PayrollModule.jsx` & `ExportPayrollModal.jsx`)

**Files:**
- Modify: `src/components/payroll/PayrollModule.jsx:350-380`
- Modify: `src/components/payroll/PayrollModule.jsx:25-45`
- Modify: `src/components/payroll/ExportPayrollModal.jsx:60-75`

**Interfaces:**
- Consumes: `filteredEmployees` in `PayrollModule`
- Produces: ظهور الموظف المنتهية خدمته في كشف رواتب شهر الاستقالة فقط مع شارة التصفية، واختفاؤه من الشهور اللاحقة.

- [ ] **Step 1: تحديث فلترة الموظفين في `PayrollModule.jsx`**
  - تعديل شرط الفلترة:
    ```js
    const isTerminatedInThisCycle = (emp.terminationDate && isDateInPayrollCycle(emp.terminationDate, monthPicker)) ||
      (emp.archivedBranchesDetails && emp.archivedBranchesDetails.some(ad => ad.payrollGraceCycle === monthPicker && (!filterBranch || isBranchMatch(ad.branchId, filterBranchObj))));
    if (!isEmployeeActive(emp) && !isTerminatedInThisCycle) return false;
    ```
  - إظهار شارة مميزة بجانب الفرع واسم الموظف:
    `🛑 مستقيل / تصفية نهائية (منتهي في 2026-11-21)`.

- [ ] **Step 2: تحديث `ExportPayrollModal.jsx`**
  - السماح بتصدير كشف الرواتب متضمناً الموظفين المنتهية خدمتهم خلال نفس الدورة الشهرية المختارة.

- [ ] **Step 3: التحقق من نجاح الاختبار**
  - التحقق من ظهور الموظف في مسير شهر نوفمبر 2026 واختفائه من مسير شهر ديسمبر 2026.

---

### Task 6: جناح الاختبارات الشاملة وبناء الإنتاج (Comprehensive Test Suite & Production Build)

**Files:**
- Create: `tests/employee_termination_lifecycle_test.mjs`

- [ ] **Step 1: تشغيل جناح اختبارات دورة حياة إنهاء الخدمة**
  - تشغيل: `node tests/employee_termination_lifecycle_test.mjs`
  - التأكد من اجتياز كافة السيناريوهات بنسبة 100%.

- [ ] **Step 2: تشغيل الاختبارات الإجمالية للمشروع**
  - تشغيل اختبارات الجزاءات والأجور والبروتوكولات للتأكد من عدم حدوث أي تراجع (Regression Testing).

- [ ] **Step 3: بناء نسخة الإنتاج الرسمية**
  - تشغيل: `npm run build`
  - التأكد من نجاح البناء بنسبة 100% بدون أي أخطاء `0 errors`.

---

## خطة التنفيذ الموصى بها

نوصي باعتماد وضع **Native** لتنفيذ الخطة خطوة بخطوة في هذه الجلسة والتحقق بالأدلة التشغيلية المباشرة من كل ملف واختبار.
هل تعتمد هذه الخطة لنبدأ التنفيذ فوراً؟
