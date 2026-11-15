# معايير وقواعد كتابة الكود (Coding Standards & Conventions)

**وثيقة رقم:** `PS-CODE-STD-2026-001`  
**تاريخ الإعداد:** 15 نوفمبر 2026  
**النطاق:** معايير C# و XAML و SQLite لـ PharmaSystem Windows Desktop  
**الحالة:** معتمد رسمياً (Approved)  

---

## 1. قواعد C# (.NET 8/10)
- **Nullability:** تفعيل `<Nullable>enable</Nullable>` في جميع المشاريع لمنع أخطاء `NullReferenceException`.
- **Async/Await:** استخدام `await` مع تمرير `CancellationToken` لكافة العمليات الشبكية والتخزينية دون حجب الـ UI Thread.
- **Dependency Injection:** تسجيل الخدمات بدقة (`AddSingleton`, `AddTransient`, `AddScoped`).
- **Pattern Matching:** استخدام أحدث ميزات C# 12 (Pattern Matching, Switch Expressions, Primary Constructors).
- **String Formatting:** استخدام Interpolated Strings `$"{variable}"` وتجنب الربط النصي العشوائي بالذاكرة.

---

## 2. قواعد XAML و WinUI 3
- **Data Binding:** الاعتماد الحصري على `{x:Bind}` عالية الأداء ذات النوع الثابت (Compiled Bindings) بدلاً من `{Binding}` القديمة.
- **Resource Dictionaries:** تعريف كافة الألوان والأبعاد كـ StaticResources في قواميس `PharmaSystem.UI` لمنع التكرار (DRY).
- **Virtualization:** تفعيل `VirtualizingStackPanel` و `ItemsRepeater` في القوائم والجداول الكبيرة لضمان سلاسة 60/120 إطار في الثانية.
- **Arabic Bidi:** ضبط `FlowDirection="RightToLeft"` على مستوى شل التطبيق الرئيسي مع دعم مرن لعناصر LTR كأرقام الهواتف والباركود.
