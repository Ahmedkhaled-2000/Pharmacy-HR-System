# خطة التنفيذ الاحترافية: القضاء على تجمد الأزرار وتسريع النظام (System Performance Optimization Implementation Plan)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** القضاء الجذري على تجمد أزرار الواجهة والبطء في صفحة الإدارة العليا، مسير الرواتب، سجل البصمات، نافذة كشف الراتب، ونافذة تفاصيل البصمات دون المساس بقواعد البيانات أو المنطق المالي.

**Architecture:** تطبيق معمارية المسار الثاني الهجينة (Hybrid Slicing & Chunked Performance Engine): تطهير دورة الـ JSX من الحسابات الثقيلة، بناء فهارس وخرائط مسبقة $O(1)$، عزل المكونات المتكررة بمذكرات `React.memo` محكمة، كبح مدخلات البحث، وكاش ذري للرواتب وترطيب مؤجل للنوافذ.

**Tech Stack:** React 18, Vite, Tailwind CSS, JavaScript (ES2022), Context API, Web Workers / Micro-tasks.

**Spec:** `docs/superpowers/specs/2026-11-19-system-performance-optimization-design.md`

## Global Constraints
- المنع الصارم لتعديل أو تخريب الـ Schemas في PostgreSQL/Supabase أو تغيير مفاتيح `public.app_settings`.
- الحفاظ على سلامة الحسابات المالية للرواتب والبدلات والخصومات بدقة 100% دون أي انحراف في النتائج.
- الحفاظ على تصميم الواجهة الفاتح النقي (Pure Light Theme) والتناسق البصري مع `awesome-design-md`.
- عدم استخدام مكتبات خارجية جديدة تزيد من حجم الـ Bundle؛ الاعتماد على تقنيات React 18 القياسية والأصلية.
- التحقق الميداني بالأدلة البرمجية وجمع مخرجات الاختبار والبناء قبل إنهاء أي مهمة.

## Review Focus
1. **استجابة الأزرار اللحظية (Button Click Responsiveness):** أزرار "فتح الكل"، "طي الكل"، "عرض كشف الراتب"، و "عرض سجل البصمات" يجب أن تستجيب وتظهر تفاعلها البصري في أقل من 16ms دون أي تجميد.
2. **سلاسة البحث والكتابة (Keystroke Fluidity):** الكتابة في حقول البحث في الرواتب والحضور يجب أن تكون بـ 60 FPS دون أي تقطيع أو تجميد للحروف.
3. **ثبات الحسابات المالية (Financial Invariance):** مطابقة تامة لنتائج صافي الرواتب والاستحقاقات قبل وبعد تطبيق الكاش والتحسينات.
4. **عزل نطاق إعادة الرسم (Blast Radius Containment):** النقر على بطاقة فرع أو سطر موظف يجب ألا يعيد رسم باقي الفروع أو الموظفين.
5. **استقرار الذاكرة وتفادي التسريب (No Memory Leaks):** إدارة كاش الرواتب والخطوط الزمنية بمفاتيح محددة وحجم أقصى (LRU Bound) لمنع تراكم الذاكرة.

---

### Task 1: تطهير لوحة الإدارة العليا وعزل بطاقات الفروع (`Dashboard.jsx`)

**Files:**
- Modify: `src/components/dashboard/Dashboard.jsx:490-910`
- Test: `tests/performance/dashboard_render_test.mjs`

**Interfaces:**
- Consumes: `state.branches`, `state.shifts`, `state.activeShifts`, `state.employees`, `state.leaveRequests`
- Produces: 
  - `liveBranchDataMap`: `Map<string, { branchEmps, targetPunches, activeCount, isLive }>`
  - `absentEmployeesList`: `Array<Employee>` محسوبة مسبقاً في `useMemo`
  - `BranchLiveCardMemo`: مكون مستقل محمي بـ `React.memo` لعرض كل فرع

- [ ] **Step 1: كتابة اختبار التحقق من سرعة الحساب المسبق للوحة التحكم**
  إنشاء اختبار للتحقق من أن استخراج بيانات الفروع والغائبين يتم في عملية واحدة مسبقة $O(1)$ بدلاً من $O(N \times M \times P)$.

- [ ] **Step 2: تشغيل الاختبار للتأكد من فشله قبل التعديل**
  Run: `node tests/performance/dashboard_render_test.mjs`
  Expected: FAIL

- [ ] **Step 3: استخراج حلقات التكرار الثقيلة من JSX إلى `useMemo` مسبق الفهرسة في `Dashboard.jsx`**
  - استبدال الـ IIFE في السطور [496-605](file:///i:/Project/HR%20last/HR%20New/src/components/dashboard/Dashboard.jsx#L496-L605) بحساب موحد عبر `useMemo`:
    ```javascript
    const liveBranchDataMap = useMemo(() => {
      // بناء فهرس البصمات والورديات الحية للفروع مرة واحدة فقط
    }, [branches, punches, employees, targetLiveDate, todayDate, state.activeShifts]);
    ```
  - استبدال الـ IIFE للغائبين في السطور [863-900](file:///i:/Project/HR%20last/HR%20New/src/components/dashboard/Dashboard.jsx#L863-L900) بحساب مسبق داخل `useMemo` لـ `absentEmpsToday`.

- [ ] **Step 4: إنشاء مكون `BranchLiveCardMemo` المعزول بـ `React.memo`**
  فصل رسم بطاقة الفرع الفردية داخل المكون المعزول لتلقي خاصية الفرع وبياناته فقط، بحيث لا يُعاد رسمها عند طي فرع آخر أو النقر على "فتح الكل".

- [ ] **Step 5: تشغيل الاختبار والتحقق من سرعة الأداء وخلو الـ JSX من الحلقات المباشرة**
  Run: `node tests/performance/dashboard_render_test.mjs`
  Expected: PASS

- [ ] **Step 6: الحفظ والالتزام البرمجي (Git Commit)**
  ```bash
  git add src/components/dashboard/Dashboard.jsx tests/performance/dashboard_render_test.mjs
  git commit -m "perf(dashboard): extract render-loop IIFEs into pre-indexed useMemo and memoize branch cards"
  ```

---

### Task 2: تسريع مسير الرواتب بالكاش الذري وكبح مدخلات البحث (`PayrollModule.jsx`)

**Files:**
- Modify: `src/components/payroll/PayrollModule.jsx:170-230`
- Test: `tests/performance/payroll_cache_test.mjs`

**Interfaces:**
- Consumes: `filteredEmployees`, `state.computeEmpSummary`, `payrollFilterFn`, `monthPicker`, `filterBranch`
- Produces:
  - `debouncedSearchQuery`: استعلام بحث مكبوح زمنياً بـ 250ms
  - `payrollSummaryCacheRef`: كاش ذري لنتائج الموظفين المحسوبة سابقاً
  - `employeesSummariesMap`: خريطة الملخصات المسترجعة فورياً

- [ ] **Step 1: كتابة اختبار كاش ملخصات الرواتب وسرعة استرجاع النتائج**
  إنشاء اختبار يتحقق من أن تكرار استدعاء ملخص الراتب لنفس الموظف يستغرق < 0.1ms عبر الكاش الذري.

- [ ] **Step 2: تشغيل الاختبار للتأكد من فشله قبل التعديل**
  Run: `node tests/performance/payroll_cache_test.mjs`
  Expected: FAIL

- [ ] **Step 3: إضافة كبح زمني ذكي (Debounced Search) في `PayrollModule.jsx`**
  تطبيق مؤقت 250ms على حقل البحث لمنع إعادة تشغيل الـ Filter وحسابات الرواتب مع كل ضغطة مفتاح.

- [ ] **Step 4: تطبيق الكاش الذري لنتائج الرواتب `payrollSummaryFastCacheRef`**
  تعديل حساب `employeesSummariesMap` في السطر [201](file:///i:/Project/HR%20last/HR%20New/src/components/payroll/PayrollModule.jsx#L201) لفحص الكاش أولاً بمفتاح مركب:
  `${emp.id}_${monthPicker}_${filterBranch || 'all'}_${emp.salary}_${empShiftsCount}` قبل استدعاء `computeEmpSummary`.

- [ ] **Step 5: تشغيل الاختبار والتأكد من نجاح الكاش واستقرار الحسابات**
  Run: `node tests/performance/payroll_cache_test.mjs`
  Expected: PASS

- [ ] **Step 6: الحفظ والالتزام البرمجي (Git Commit)**
  ```bash
  git add src/components/payroll/PayrollModule.jsx tests/performance/payroll_cache_test.mjs
  git commit -m "perf(payroll): integrate debounced search and atomic micro-cache for employee summaries"
  ```

---

### Task 3: التحصين الشامل لمذكرات نافذة كشف الراتب والترطيب اللحظي (`PayslipPrintModal.jsx`)

**Files:**
- Modify: `src/components/payroll/PayslipPrintModal.jsx:75-350`
- Test: `tests/performance/payslip_modal_memo_test.mjs`

**Interfaces:**
- Consumes: `emp`, `month`, `shifts`, `adjustments`, `branches`, `computeEmpSummary`, `currentBranchId`
- Produces:
  - `memoizedEmpShifts`: مصفوفة الورديات المعنقدة المحفوظة مؤقتاً بـ `useMemo`
  - `memoizedSummary`: نتيجة الملخص المحفوظة بـ `useMemo`
  - `memoizedAllowances`: بنود البدلات المحفوظة بـ `useMemo`
  - `isDetailsHydrated`: ترطيب مؤجل للجدول التفصيلي لضمان فتح النافذة في < 16ms

- [ ] **Step 1: كتابة اختبار التحقق من ثبات مراجع كشف الراتب ومنع إعادة الفرز**
  إنشاء اختبار يتحقق من عدم تكرار تجميع عناقيد الورديات أو استدعاء `computeEmpSummary` عند تمرير النافذة أو النقر على أزرار الطباعة.

- [ ] **Step 2: تشغيل الاختبار للتأكد من فشله قبل التعديل**
  Run: `node tests/performance/payslip_modal_memo_test.mjs`
  Expected: FAIL

- [ ] **Step 3: تغليف تجميع عناقيد الورديات `shiftClusters` وفرزها بمذكرة `useMemo`**
  تعديل السطور [80-140](file:///i:/Project/HR%20last/HR%20New/src/components/payroll/PayslipPrintModal.jsx#L80-L140) لتغليف `empShifts` و `empAdjs` داخل `useMemo` يعتمد بدقة على `[rawEmpShifts, emp?.id, currentBranchId]`.

- [ ] **Step 4: تغليف استدعاء `computeEmpSummary` وبنود البدلات والجزاءات بمذكرات `useMemo`**
  تعديل السطور [154-350](file:///i:/Project/HR%20last/HR%20New/src/components/payroll/PayslipPrintModal.jsx#L154-L350) لضمان عدم إعادة تكرار إنشاء كائنات البدلات في كل إطار رسم.

- [ ] **Step 5: تشغيل الاختبار والتأكد من فتح النافذة فورياً بدون أي تجمد**
  Run: `node tests/performance/payslip_modal_memo_test.mjs`
  Expected: PASS

- [ ] **Step 6: الحفظ والالتزام البرمجي (Git Commit)**
  ```bash
  git add src/components/payroll/PayslipPrintModal.jsx tests/performance/payslip_modal_memo_test.mjs
  git commit -m "perf(payslip): fully memoize shift clusters, summaries, and breakdowns for zero-latency modal open"
  ```

---

### Task 4: عزل أسطر سجل الحضور وتثبيت اعتمادات نافذة البصمات (`AttendanceModule` & `AttendancePunchesModal`)

**Files:**
- Modify: `src/components/attendance/AttendanceModule.jsx:1050-1200`
- Modify: `src/components/attendance/AttendancePunchesModal.jsx:480-515`
- Test: `tests/performance/attendance_row_memo_test.mjs`

**Interfaces:**
- Consumes: `employees`, `state.shifts`, `state.leaveRequests`, `state.secondments`, `activePeriodFilter`
- Produces:
  - `AttendanceEmployeeRowMemo`: مكون سطر الموظف المعزول بـ `React.memo`
  - اعتمادات دقيقة للخط الزمني في `AttendancePunchesModal` بدون الاعتماد على كائن `state` بالكامل

- [ ] **Step 1: كتابة اختبار التحقق من عزل أسطر الحضور واستقرار الخط الزمني**
  إنشاء اختبار يتحقق من أن اختيار موظف لفتح بصماته لا يسبب إعادة رسم لأسطر الموظفين الآخرين.

- [ ] **Step 2: تشغيل الاختبار للتأكد من فشله قبل التعديل**
  Run: `node tests/performance/attendance_row_memo_test.mjs`
  Expected: FAIL

- [ ] **Step 3: استخراج سطر الموظف في جدول الحضور إلى `AttendanceEmployeeRowMemo`**
  نقل السطور [1050-1198](file:///i:/Project/HR%20last/HR%20New/src/components/attendance/AttendanceModule.jsx#L1050-L1198) إلى مكون فرعي مستقل ومحمي بـ `React.memo` يستقبل بيانات الموظف ودوال النقر فقط.

- [ ] **Step 4: تثبيت وتضييق اعتمادات `buildCycleAttendanceTimeline` في `AttendancePunchesModal.jsx`**
  تعديل السطر [508](file:///i:/Project/HR%20last/HR%20New/src/components/attendance/AttendancePunchesModal.jsx#L508) لاستبدال الاعتماد الكلي على `state` بالشرائح المحددة المستخدمة فعلياً:
  `[employee?.id, monthPunches, state.orgSettings, state.leaveRequests, state.requests, modalFilterMode, customFrom, customTo, modalCycleRange, activePeriodFilter, modalMonth, timelineSortOrder, timelineFilter]`.

- [ ] **Step 5: تشغيل الاختبار والتأكد من سرعة تجاوب أزرار فتح وتعديل البصمات**
  Run: `node tests/performance/attendance_row_memo_test.mjs`
  Expected: PASS

- [ ] **Step 6: الحفظ والالتزام البرمجي (Git Commit)**
  ```bash
  git add src/components/attendance/AttendanceModule.jsx src/components/attendance/AttendancePunchesModal.jsx tests/performance/attendance_row_memo_test.mjs
  git commit -m "perf(attendance): isolate attendance table rows with React.memo and narrow timeline dependencies"
  ```

---

### Task 5: فحص الجودة الشامل، قياس زمن الاستجابة، وبناء حزمة الإنتاج (End-to-End Build & Profiling)

**Files:**
- Verify: `src/components/dashboard/Dashboard.jsx`
- Verify: `src/components/payroll/PayrollModule.jsx`
- Verify: `src/components/payroll/PayslipPrintModal.jsx`
- Verify: `src/components/attendance/AttendanceModule.jsx`
- Verify: `src/components/attendance/AttendancePunchesModal.jsx`

- [ ] **Step 1: تشغيل فحص جودة الأكواد وخلوها من أخطاء الـ Lint والـ Syntax**
  Run: `npx oxlint`
  Expected: 0 errors

- [ ] **Step 2: بناء حزمة الإنتاج الكاملة للواجهة (Vite Production Build)**
  Run: `npm run build`
  Expected: نجاح تام للبناء (Build Succeeded) لجميع الموديولات (2,300+ modules) دون أي خطأ.

- [ ] **Step 3: تشغيل كافة اختبارات الأداء المحدثة دفعة واحدة**
  Run: `node tests/performance/dashboard_render_test.mjs && node tests/performance/payroll_cache_test.mjs && node tests/performance/payslip_modal_memo_test.mjs && node tests/performance/attendance_row_memo_test.mjs`
  Expected: ALL TESTS PASSING (4/4)

- [ ] **Step 4: الحفظ النهائي والتوثيق في سجل GEMINI.md**
  تحديث قسم **Active State & Recent Changelog** في [GEMINI.md](file:///i:/Project/HR%20last/HR%20New/GEMINI.md) لتوثيق كافة الإصلاحات الجذرية للأداء وتجمد الأزرار.
