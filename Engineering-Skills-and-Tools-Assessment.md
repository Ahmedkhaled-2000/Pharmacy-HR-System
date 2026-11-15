# تقرير تقييم المهارات والأدوات الهندسية (Engineering Skills & Tools Assessment)

**وثيقة رقم:** `PS-ENG-TOOLS-2026-001`  
**تاريخ الإعداد:** 15 نوفمبر 2026  
**النطاق:** مشروع PharmaSystem Windows Native Desktop Enterprise Suite  
**الحالة:** معتمد رسمياً (Approved)  

---

## 1. ملخص تنفيذي (Executive Summary)

تم إجراء مسح وبحث هندسي شامل لبيئة التطوير المتاحة على نظام التشغيل Windows، وتقييم حزم البرمجيات وأدوات التطوير والمكتبات الخارجية المطلوبة لبناء التطبيق المكتبي الأصلي (Windows Native) لنظام PharmaSystem (HR + Out of Stock + POS + Central Inventory + Sovereign Admin)، استناداً إلى أحدث معايير مايكروسوفت لعام 2026 (.NET LTS, WinUI 3, Windows App SDK).

---

## 2. مصفوفة تقييم وتصنيف الأدوات والمكتبات (Evaluation Matrix)

تم تصنيف جميع العناصر وفق المنهجية الهندسية الصارمة إلى:
- **Essential (أساسي وإلزامي):** لا يمكن إتمام المشروع بدونه.
- **Recommended (موصى به بشدة):** يرفع الأداء ويقلل المخاطر البرمجية بشكل كبير.
- **Optional (اختياري):** ميزات إضافية تكميلية.
- **Not Recommended (غير مناسب / مرفوض):** تقنيات تتعارض مع المتطلبات وتسبب مشاكل أداء أو أمان.

| الفئة / الأداة | الإصدار / الحزمة | التصنيف | التوافق الفني (.NET / WinUI 3) | حالة التوفر في البيئة الحالية | المبرر الهندسي والقرار |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **.NET SDK** | .NET 8.0 LTS / .NET 10 | **Essential** | توافق أصلي كامل (x64) | يتوفر الرانتايم x86؛ يتطلب تثبيت SDK 64-bit | المحرك الأساسي لتجميع حلول C# وتشغيل أدوات CLI. |
| **Windows App SDK** | 1.6.x+ | **Essential** | WinUI 3, Modern Windowing | متوفر عبر حزم NuGet | يوفر واجهات WinUI 3 والوصول لميزات Windows 11 الحديثة. |
| **Visual Studio Build Tools** | VS 2026 (18.10.1) | **Essential** | MSBuild, C++ Tools, vswhere | **مثبت بالفعل محلياً** في المسار الرسمي | تجميع المشاريع الأصلية وحزم MSIX دون الحاجة لـ IDE كامل. |
| **CommunityToolkit.Mvvm** | 8.3.x+ | **Essential** | مخصص لـ WinUI 3 و XAML | متاح عبر NuGet | المعيار العالمي لنمط MVVM، يدعم Source Generators و 0ms Overhead. |
| **Microsoft.Data.Sqlite** | 8.x / 9.x | **Essential** | مدمج مع .NET و AOT | متاح عبر NuGet | قاعدة البيانات المحلية للعمل دون إنترنت (Offline-First Store). |
| **Microsoft.ML.OnnxRuntime** | 1.19.x+ | **Essential** | WinUI 3 / x64 C# Runtime | متاح عبر NuGet | تشغيل نموذج التعرف على الوجه واستخراج مصفوفات 512D محلياً بسرعة <200ms. |
| **Polly (Resilience)** | 8.4.x+ (v8 Pipelines) | **Recommended** | متوافق مع .NET Standard / LTS | متاح عبر NuGet | سياسات إعادة المحاولة الذكية (Exponential Backoff + Jitter) لمنع تكرار العمليات. |
| **DirectWrite / GDI+ (winspool.drv)**| Win32 Interop P/Invoke | **Essential** | أصلي بالكامل لنظام Windows | مدمج بنظام التشغيل Windows | تشكيل النصوص العربية نقطياً وطباعة إيصالات حرارية 203 DPI نقية وفورية. |
| **System.Net.Sockets** | مدمج في .NET Base Class | **Essential** | متوافق 100% | مدمج بالـ BCL | الاتصال المباشر عبر الشبكة بأجهزة البصمة المادية (ZKTeco port 4370). |
| **DPAPI / Windows Credential Vault**| `System.Security.Cryptography` | **Essential** | حماية عتادية بمفاتيح الويندوز | مدمج بنظام التشغيل Windows | تشفير توكنات الجلسات وكلمات المرور ومنع تخزينها كنصوص عادية. |
| **LiveCharts2 (WinUI)** | 2.0.0-rc2+ | **Recommended** | رسوم بيانية فائقة السرعة | متاح عبر NuGet | عرض مؤشرات الأداء الحيوية في لوحة الإدارة العليا والتقارير المالية. |
| **Electron / Chromium** | Any version | **Not Recommended** | غير متوافق مع الهدف | متوفر كإصدار قديم | **مرفوض قطعياً:** استهلاك ذاكرة ضخم (500MB+)، بطء إقلاع، وغياب التوافق الأصلي. |
| **WebView2 كواجهة أساسية** | Edge Chromium Wrapper | **Not Recommended** | تقنية هجينة وليست Native | متوفر بنظام التشغيل | **مرفوض:** الواجهة يجب أن تكون XAML Native نقية 100%. |

---

## 3. خطة تهيئة بيئة البناء والتطوير (Toolchain Activation)

1. **الاعتماد على بيئة Visual Studio Build Tools 2026 المثبتة:**
   - المسار المعتمد لأداة MSBuild: `C:\Program Files (x86)\Microsoft Visual Studio\18\BuildTools\MSBuild\Current\Bin\MSBuild.exe`.
2. **تجهيز .NET SDK 64-bit:**
   - ضبط وتشغيل بيئة التجميع عبر أوامر PowerShell الآلية لتحميل اعتمادات NuGet وحزم Windows App SDK الموجهة لمنصة x64.
3. **حزم NuGet المعتمدة للبناء الفوري:**
   ```xml
   <ItemGroup>
     <PackageReference Include="Microsoft.WindowsAppSDK" Version="1.6.241114000" />
     <PackageReference Include="Microsoft.Windows.SDK.BuildTools" Version="10.0.26100.1742" />
     <PackageReference Include="CommunityToolkit.Mvvm" Version="8.3.2" />
     <PackageReference Include="Microsoft.Extensions.DependencyInjection" Version="8.0.1" />
     <PackageReference Include="Microsoft.Data.Sqlite" Version="8.0.10" />
     <PackageReference Include="Microsoft.ML.OnnxRuntime" Version="1.19.2" />
     <PackageReference Include="Polly" Version="8.4.2" />
     <PackageReference Include="System.Text.Json" Version="8.0.5" />
   </ItemGroup>
   ```

---

## 4. القرارات والتوصيات النهائية

- تم استبعاد كافة حلول الويب أو الأطر الهجينة والاعتماد الحصري على **C# + WinUI 3 + XAML**.
- تم اعتماد معمارية **Modular Clean Architecture** لضمان استقلالية كل موديول واختباره بنسبة 100%.
- البيئة المحلية جاهزة للتجميع مع تفعيل مسارات MSBuild و NuGet الرسمية.
