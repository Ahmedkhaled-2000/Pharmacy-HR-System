# دليل وميثاق وكلاء الذكاء الاصطناعي (AI Coding Agents Protocol)

**وثيقة رقم:** `PS-AGENTS-2026-001`  
**تاريخ الإعداد:** 15 نوفمبر 2026  
**النطاق:** تعليمات وقواعد عمل وكلاء الذكاء الاصطناعي في مشروع PharmaSystem  
**الحالة:** معتمد رسمياً (Approved)  

---

## 1. القواعد الحاكمة غير القابلة للتفاوض (Non-Negotiable Agent Rules)

1. **الالتزام بالوثائق المعتمدة:**
   - مرجع المعمارية الأساسي: `ARCHITECTURE.md` و [2026-11-15-pharmasystem-windows-desktop-design.md](file:///i:/Project/HR%20last/HR%20New/docs/superpowers/specs/2026-11-15-pharmasystem-windows-desktop-design.md).
   - مرجع خطة التنفيذ المعتمدة: [2026-11-15-pharmasystem-windows-desktop-native-suite.md](file:///i:/Project/HR%20last/HR%20New/docs/superpowers/plans/2026-11-15-pharmasystem-windows-desktop-native-suite.md).
2. **المنع الصارم لإعادة بناء الـ Backend أو تغيير الـ Schemas عشوائياً:**
   - الحفاظ على قواعد بيانات Supabase/PostgreSQL والخوادم الحالية دون مساس بالبيانات القديمة.
3. **الاعتماد على التقنيات الأصلية:**
   - C# و WinUI 3 و XAML فقط؛ يمنع منعاً باتاً اقتراح حلول WebView أو Electron للواجهة الأساسية.
4. **التحقق بالأدلة (Evidence Before Assertions):**
   - تشغيل أوامر الاختبار وجمع المخرجات الفعلية قبل إغلاق أي مهمة برمجية.
