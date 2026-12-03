# خطة التنفيذ الهندسية: التسريع اللحظي لمحرك التقارير المالية ومسير رواتب الإدارة العليا
**Plan ID:** `PS-PLAN-2026-11-19-FIN-PAYROLL-ACCEL`  
**Spec Reference:** `docs/superpowers/specs/2026-11-19-executive-payroll-and-financial-reports-instant-acceleration-design.md`  
**Execution Mode:** Direct Inline Execution with Evidence Verification  

---

## المهام المجدولة (Tasks Breakdown)

### المهمة 1: الفهرسة المسبقة وتقليص الحسابات الميداني في محرك التقارير المالية
- **الملف المعني:** `src/utils/financialReportsEngine.js`
- **التعديلات:**
  1. قبل حلقة الفروع في `computeComprehensiveFinancialReport`، تجميع مبيعات ومصروفات الفروع بفهارس سريعة.
  2. بناء فهرس الموظفين المعينين لكل فرع `branchAssignedEmpMap` وفهرس الموظفين الذين لديهم نشاط فعلي (ورديات، بصمات، انتداب) بالفرع `branchActivityEmpSetMap`.
  3. حصر استدعاء `computeEmpSummary` حصرياً على موظفي الفرع الفعليين والمنتدبين إليه، متجاهلين 90% من الموظفين غير المعنيين.

### المهمة 2: عزل تبعيات التقرير المالي في الواجهة
- **الملف المعني:** `src/components/finance/FinancialReportsModule.jsx`
- **التعديلات:**
  1. فك ارتباط `useMemo` بكائن `state` العام واستبداله بمصفوفات التبعية الدقيقة.
  2. تثبيت دوال ومراجع التصدير والطباعة.

### المهمة 3: تفعيل الاستبقاء والتجميد في الذاكرة (Keep-Alive)
- **الملف المعني:** `src/routes/AppRoutes.jsx`
- **التعديلات:**
  1. إدراج `financial-reports` ضمن `isTabVisited` و `<KeepAliveFrozenPane>`.
  2. ضمان بقاء الشاشة محتفظة ببياناتها المحسوبة دون إعادة تفكيك الـ DOM عند التنقل.

### المهمة 4: تسريع صفوف مسير الرواتب وفهرسة الانتدابات
- **الملف المعني:** `src/components/payroll/PayrollModule.jsx`
- **التعديلات:**
  1. إنشاء `activeSecondmentsMap` مسبقاً بهيكل $O(1)$.
  2. استخراج صف الموظف إلى `PayrollEmployeeRow = React.memo(...)`.

### المهمة 5: الاختبارات المعيارية والتحقق البرمجي
- إنشاء سكربت اختبار الأداء ومقارنة عدد الاستدعاءات وسرعة التنفيذ.
- فحص الجودة الشامل عبر `oxlint` (صفر أخطاء).
- بناء حزمة الإنتاج `npm run build`.

### المهمة 6: النشر والتحقق على خادم الإنتاج VPS
- رفع الحزم عبر سكريبت النشر وإعادة تشغيل الحاويات.
- فحص صحة واستجابة الخادم عبر المسارات الحية.
