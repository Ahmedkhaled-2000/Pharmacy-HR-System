# وثيقة التصميم الهندسي: التسريع اللحظي (0ms) لصفحة التقارير المالية ومسير رواتب الإدارة العليا
**Document ID:** `PS-SPEC-2026-11-19-FIN-PAYROLL-ACCEL`  
**Date:** 19 نوفمبر 2026  
**Status:** معتمد للتنفيذ (Approved for Execution)  
**Engineering Domain:** Web Performance Engineering, Data Architecture, Financial Engine Optimization  

---

## 1. 📌 خلفية المشكلة والتشخيص الجذري (Root Cause Analysis)

### 1.1 حلقة الضرب التربيعي في محرك التقارير المالية (`src/utils/financialReportsEngine.js`)
في دالة `computeComprehensiveFinancialReport`:
- المحرك يدور على كافة الفروع ($B \approx 15$)، وداخل كل فرع يدور على كافة موظفي الشركة ($E \approx 50$) ويستدعي:
  ```javascript
  sum = computeEmpSummary(emp.id, dateFilterFn, targetMonthStr, b.id);
  ```
- هذا يؤدي إلى **750 استدعاء تزامني ثقيل** لخوارزميات الورديات والبصمات والخصومات والسلف داخل خيط الواجهة الأساسي (Main Thread).
- بعد الحساب، يقوم السطر 461 بالتحقق: `if (!isAssigned && !hasActualWork) return;`، مما يعني أن **85% إلى 90% من هذه الحسابات تُجرى لموظفين ليس لديهم أي علاقة بالفرع** ولا يملكون دقيقة عمل واحدة فيه!

### 1.2 غياب التجميد والاستبقاء في الذاكرة (`src/routes/AppRoutes.jsx`)
- بينما تحظى شاشات النظام الرئيسية (اللوحة، الحضور، مسير الرواتب، الطلبات) بتغليف `<KeepAliveFrozenPane>` و `isTabVisited`، فإن تبويب `financial-reports` يُفكك من شجرة الـ DOM بالكامل بمجرد مغادرته.
- عند العودة إليه، يُعاد بناء الواجهة وإعادة تشغيل الـ 750 استدعاء من جديد.

### 1.3 التبعية الأحادية على كائن الحالة العام (`src/components/finance/FinancialReportsModule.jsx`)
- يعتمد خطاف `useMemo` على كائن `state` الأحادي العام (`[state, filterBranchId, ...]`).
- أي رسالة مقابس (WebSocket) تخص تنبيهات واتساب، نبضات كشك الحضور، أو تحديثات جانبية تقوم بتغيير مرجع `state`، مما يفرغ الكاش ويجبر المحرك على إعادة حساب التقرير المالي كاملاً كل بضع ثوانٍ.

### 1.4 التحميل المتزامن لجميع صفوف مسير الرواتب (`src/components/payroll/PayrollModule.jsx`)
- استدعاء `getActiveSecondment(emp.id, null, state)` تزامناً داخل جسم الـ JSX لكل صف، وغياب ميزة `React.memo` على مستوى صف الموظف مما يؤدي لإعادة تصيير كل الصفوف عند أي تغيير بسيط في الحالة.

---

## 2. 🏛️ المعمارية المستهدفة والابتكارات الهندسية (Target Architecture)

```mermaid
flowchart TD
    subgraph NavigationLayer [طبقة الملاحة والتوجيه AppRoutes.jsx]
        V[isTabVisited('financial-reports')] --> K[KeepAliveFrozenPane key='tab-financial-reports']
        K --> FRM[FinancialReportsModule - كاش حي 0ms عند التنقل]
    end

    subgraph DataSlicing [عزل التبعيات الدقيق Fine-Grained Memoization]
        ST[State Object] --> SL[استخلاص المصفوفات المعنية فقط: branches, employees, branchSales, finances, attendance, shifts, secondments]
        SL --> FM[useMemo التقرير المالي بدون تفريغ عشوائي]
    end

    subgraph FinancialEngine [محرك التقارير المالية الذري financialReportsEngine.js]
        FM --> PI[الفهرسة المسبقة الميدانية Pre-Indexing O(1)]
        PI --> BA[فهرس الموظفين المعينين بالفرع branchAssignedMap]
        PI --> ACT[فهرس الموظفين ذوي النشاط بالفرع branchActivityEmpIds]
        BA & ACT --> PR[Branch Pruning: تقليص الحسابات من 750 إلى 50 استدعاء فقط]
        PR --> CES[computeEmpSummary الموجه للموظفين المعنيين فقط]
    end

    subgraph PayrollEngine [مسير رواتب الإدارة العليا PayrollModule.jsx]
        CES2[employeesSummariesMap Fast LRU Cache] --> PRM[PayrollEmployeeRow = React.memo]
        ASM[activeSecondmentsMap O(1) Pre-Indexed] --> PRM
    end
```

---

## 3. 🛠️ خطة التعديلات الهندسية التفصيلية

### 3.1 `src/utils/financialReportsEngine.js`
1. إنشاء فهارس سريعة قبل حلقة الفروع:
   - `branchAssignedEmpMap`: خريطة تربط كل معرّف فرع بقائمة الموظفين المعينين فيه (الفرع الأساسي أو `branchesDetails`).
   - `branchActivityEmpSetMap`: خريطة لكل فرع تسجل الموظفين الذين لديهم نشاط فعلي فيه (ورديات، بصمات، أو انتداب نشط خلال الشهر).
2. تقليص حلقة فحص الموظفين في كل فرع بحيث لا تشمل إلا الموظفين التابعين للفرع أو الذين لديهم نشاط مسجل فيه، وتجاهل البقية فورياً في $O(1)$ دون استدعاء `computeEmpSummary`.
3. تسريع حسابات المبيعات والمصروفات لكل فرع عبر تجميع مسبق (Bucket Aggregation).

### 3.2 `src/components/finance/FinancialReportsModule.jsx`
1. استبدال مصفوفة تبعيات `useMemo` من `[state, ...]` إلى الشرائح المحددة الدقيقة:
   `[state.branches, state.employees, state.branchSales, state.finances, state.transactions, state.adjustments, state.loans, state.shifts, state.attendance, state.secondments, filterBranchId, periodMode, selectedMonth, customFrom, customTo, computeEmpSummary]`.
2. حماية عمليات التصدير والطباعة من إعادة الحساب غير الضرورية.

### 3.3 `src/routes/AppRoutes.jsx`
1. تحويل `activeNavTab === 'financial-reports'` ليعمل بنظام:
   ```jsx
   {isTabVisited('financial-reports') && (
     <KeepAliveFrozenPane key="tab-financial-reports" active={activeNavTab === 'financial-reports'}>
       ...
     </KeepAliveFrozenPane>
   )}
   ```
2. إضافة مصفوفة التبويبات التي تستخدم هذه التقنية لضمان عدم تفكيك الصفحة عند مغادرتها والانتقال السلس اللحظي (0ms).

### 3.4 `src/components/payroll/PayrollModule.jsx`
1. فهرسة الانتدابات النشطة مسبقاً في `activeSecondmentsMap` بهيكل $O(1)$.
2. استخراج صف جدول الموظف إلى مكون مُميز ومحمي بـ `React.memo` باسم `PayrollEmployeeRow`.

---

## 4. 📊 معايير التحقق والاختبار (Verification & Benchmarks)

1. **اختبار خوارزمية الفروع الذكية (Benchmark Test):**
   - قياس زمن تنفيذ `computeComprehensiveFinancialReport` قبل وبعد الفلترة الذكية وإثبات انخفاض الاستدعاءات بنسبة تفوق 85% وتسريع الأداء بما لا يقل عن 8x إلى 12x.
2. **فحص الـ Linter الشامل:**
   - تشغيل `oxlint` للتأكد من عدم وجود أي خطأ أو تضارب في القواعد (0 Errors).
3. **فحص البناء الرسمي (Production Build):**
   - تنفيذ `npm run build` والتأكد من نجاح إنتاج الحزمة دون أي تحذيرات أو أخطاء.
4. **النشر والتحقق الميداني:**
   - رفع التحديثات لخادم الإنتاج VPS والتحقق من صحة واجهات الـ API واستجابة الصفحات.
