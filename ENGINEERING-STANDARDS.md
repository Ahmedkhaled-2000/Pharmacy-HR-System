# المعايير الهندسية وجودة الكود (Engineering Standards & Best Practices)

**وثيقة رقم:** `PS-STD-2026-001`  
**تاريخ الإعداد:** 15 نوفمبر 2026  
**النطاق:** معايير التطوير البرمجي لـ PharmaSystem Windows Desktop Suite  
**الحالة:** معتمد رسمياً (Approved)  

---

## 1. المبادئ الهندسية الأساسية (Core Principles)

1. **SOLID Principles:**
   - **S (Single Responsibility):** كل فئة ومكون له مسؤولية واحدة ومحددة بدقة.
   - **O (Open/Closed):** المكونات مفتوحة للتوسع، مغلقة أمام التعديل المباشر.
   - **L (Liskov Substitution):** المشتقات يمكن استخدامها مكان الواجهات دون كسر السلوك.
   - **I (Interface Segregation):** واجهات صغيرة ومتخصصة بدلاً من واجهات ضخمة عامة.
   - **D (Dependency Inversion):** الاعتماد على التجريدات (Interfaces) وليس التطبيقات الملموسة، باستخدام `Microsoft.Extensions.DependencyInjection`.
2. **Clean Architecture & Separation of Concerns:**
   - عزل منطق الأعمال (Domain Logic) تماماً عن طبقة العرض (XAML Views) وعن آليات التخزين والشبكة (Infrastructure).
3. **نمط MVVM الصارم (Strict MVVM with CommunityToolkit.Mvvm):**
   - استخدام `ObservableObject`، `[ObservableProperty]`، و `[RelayCommand]`.
   - كود الواجهة الخلفي (Code-behind `*.xaml.cs`) خالٍ تماماً من منطق الأعمال؛ يُقتصر دوره فقط على تهيئة المكون أو التعامل مع أحداث النظام الخاصة بالنافذة.
4. **نمط معالجة الأخطاء الصريح (Result<T> Pattern):**
   - حظر استخدام الاستثناءات (Exceptions) للتحكم في تدفق العمل الطبيعي. كافة العمليات ترجع كائن `Result<T>` صريح يوضح النجاح أو الفشل مع رمز الخطأ والرسالة.
5. **إدارة الذاكرة والموارد (Resource Disposal & Zero-Leak):**
   - استخدام `IDisposable` و `IAsyncDisposable` مع كافة اشتراكات الأحداث، اتصالات المقابس (Sockets)، وقنوات الكاميرا.

---

## 2. معايير التسمية والتنسيق (Naming & Formatting Conventions)

- **أسماء الفئات والواجهات والخصائص:** PascalCase (`EmployeeDirectoryViewModel`, `IOutboxService`, `TradeName`).
- **المتغيرات الخاصة:** camelCase مسبوقة بـ شرطة سفلية (`_apiClient`, `_localDbContext`).
- **الثوابت:** PascalCase أو UPPER_SNAKE_CASE للثوابت العامة.
- **ملفات XAML:** مطابقة لاسم فئة العرض (`ExecutiveDashboardView.xaml`).
- **الملفات والمسارات:** استخدام بنية واضحة تعكس النطاق والمسؤولية.
