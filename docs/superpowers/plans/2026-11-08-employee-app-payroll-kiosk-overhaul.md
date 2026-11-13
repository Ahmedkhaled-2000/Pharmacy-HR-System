# خطة الإصلاح والمعمارية الفنية لتطبيق الموظف (PharmaOS Employee App Overhaul)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** إصلاح وتوحيد معادلة احتساب الراتب ومسير الأجور في تطبيق Flutter مع الويب بنسبة 100%، استخراج كشف رواتب PDF أفقي مطابق تماماً لكشف الإدارة، ضبط كشك البصمة للتعرف الفوري على الوجه بدلاً من التسجيل، فرض حظر البصمة من فروع غير مصرح بها، إظهار كافة البصمات فورياً، وإبراز وقت البريك في سجل البصمات.

**Architecture:** محاكاة محرك الأجور الموحد (`unifiedPayrollEngine` & `calculateRatesAndSalaries`) داخل Dart في خدمة موحدة (`PayrollCalculationService`)، وإعادة هندسة `AttendancePdfService` لإنتاج مستند A4 أفقي مطابق لـ `PayslipPrintModal.jsx`، وتحويل وضع كاميرا كشك البصمة إلى التعرف الأحادي الفوري (`verify`/`identify`) مع حارس نطاق الفروع (`BranchContainmentGuard`).

**Tech Stack:** Flutter 3.47 / Dart 3.13, Riverpod, PDF/Printing (A4 Landscape, GoogleFonts Cairo), Socket.io Client, Android KeyStore, TensorFlow Lite / ArcFace 512D.

## القيود العامة (Global Constraints)
- الحفاظ التام على سلامة التدقيق المحاسبي بنسبة 100% لكافة موظفي الصيدليات الـ 31 (`node scripts/verify_all_screens_complete.mjs`).
- خلو كود Flutter من أي أخطاء أو تحذيرات (`flutter analyze` = 0 issues).
- مطابقة تامة لتصميم كشف الإدارة المرفق في الصورة (A4 أفقي، 6 بنود لحساب الأجر لكل فرع، جدول البصمات مع البريك، جدول السلف، والملخص المالي والتوقيعات الثلاثة).

---

## المهام التنفيذية (Task Breakdown)

### Task 1: بناء محرك احتساب الأجور الصيدلاني الموحد في Dart (`PayrollCalculationService.dart`)
**Files:**
- Create: `i:/Project/HR last/HR New/pharma_employee_app/lib/core/services/payroll_calculation_service.dart`
- Modify: `i:/Project/HR last/HR New/pharma_employee_app/lib/presentation/screens/ledger/salary_ledger_screen.dart`
- Modify: `i:/Project/HR last/HR New/pharma_employee_app/lib/data/models/salary_slip_model.dart`

- [ ] بناء دالة `calculateRatesAndSalaries` في Dart مطابقة للأصلية في `src/utils/branchMatcher.js`:
  - إذا كان الراتب المدخل >= 150 وأقل من 2000 (سعر الساعة الشهري مثل 650 ج.م):
    - الراتب الأساسي الشهري = سعر الساعة الشهري × ساعات العمل اليومية (650 × 8 = 5200 ج.م).
    - أجر اليوم المعتمد = الراتب الأساسي الشهري ÷ أيام العمل (5200 ÷ 26 = 200 ج.م).
    - سعر الساعة المعتمد = أجر اليوم ÷ ساعات العمل (200 ÷ 8 = 25 ج.م/س).
- [ ] دعم الموظفين متعددي الفروع واستخراج أسعار كل فرع من `branchesDetails` بدقة.
- [ ] فصل الساعات العادية المعتمدة عن الساعات الإضافية المعلقة قيد الاعتماد لمنع تضخيم الساعات والمستحقات.
- [ ] ربط `SalaryLedgerScreen` بالمحرك الجديد لتعرض فوراً: الأساسي 202.50 ج.م، السلف -2500 ج.م، صافي الصرف -2297.50 ج.م للموظف (00) بالتطابق مع الويب.

### Task 2: إعادة هندسة كشف الرواتب PDF ليطابق كشف الإدارة 100% (`AttendancePdfService.dart`)
**Files:**
- Modify: `i:/Project/HR last/HR New/pharma_employee_app/lib/core/services/attendance_pdf_service.dart`

- [ ] تحويل اتجاه الصفحة إلى A4 أفقي (`PdfPageFormat.a4.landscape`).
- [ ] رسم الترويسة الرسمية للإدارة: شعار المنظومة، اسم الإدارة العامة (د. سيف مقرب)، وشارة الفترة المحاسبية المعتمدة وتاريخ الطباعة وكود الموظف.
- [ ] بناء بطاقة تفاصيل احتساب الأجر وسعر الساعة وساعات العمل لكل فرع على حدة (بنود 1 إلى 6 لكل فرع، مع شريط إجمالي ساعات ومستحقات الفروع).
- [ ] بناء جدول البصمات التفصيلي مجمعاً حسب الفرع مع أعمدة: `# | اليوم والتاريخ | وقت الدخول | وقت الخروج | البريك | ساعات العمل | المستحق بالفرع` وإظهار شارة `[إضافي قيد الاعتماد (+X.XX س)]`.
- [ ] بناء جدول أقساط وسلف الموظف (البيان، التاريخ، أصل المبلغ، المسدد سابقاً، المخصوم بهذا الشهر، المتبقي).
- [ ] بناء الملخص المالي النهائي الملون وشريط صافي المرتب الأخضر العريض.
- [ ] بناء قسم التوقيعات الثلاثي المعتمد: توقيع الموظف المستلم | توقيع الإدارة المالية | اعتماد المدير العام.

### Task 3: تصحيح كشك البصمة الذكية (التعرف الفوري بدلاً من التسجيل)
**Files:**
- Modify: `i:/Project/HR last/HR New/pharma_employee_app/lib/presentation/widgets/biometrics/face_camera_scanner_modal.dart`
- Modify: `i:/Project/HR last/HR New/pharma_employee_app/lib/presentation/screens/kiosk/biometric_kiosk_screen.dart`

- [ ] إضافة وضع التعرف السريع `FaceScannerMode.verify` / `singleShotIdentify` في `FaceCameraScannerModal` دون الحاجة للمراحل الثلاث وحركات الالتفات.
- [ ] في `BiometricKioskScreen._handleFaceScanPunch`: استدعاء كاميرا التحقق الفوري (Zero-Touch Scan) والتقاط ملامح الوجه في لقطة واحدة ومطابقتها مع موظفي الفرع المعتمدين فورياً.
- [ ] فور التحقق بنجاح من الموظف بنسبة >= 70%، إظهار نافذة اختيار الإجراء الذكية (حضور، بريك، انصراف) مع منع التكرار.

### Task 4: حظر بصمة الموظف من فرع غير مصرح به على كشك البصمة
**Files:**
- Modify: `i:/Project/HR last/HR New/pharma_employee_app/lib/presentation/screens/kiosk/biometric_kiosk_screen.dart`

- [ ] فحص كود الموظف المدخل عبر لوحة الأرقام (Keypad) ومقارنته مع `_selectedKioskBranchId`:
  - التأكد هل الفرع يطابق `emp.branchId` أو موجود في `branchesDetails` أو الموظف متعدد الفروع ومصرح له بهذا الفرع.
- [ ] إذا لم يكن الموظف مصرحاً له بالعمل في هذا الفرع:
  - حظر ظهور أزرار تسجيل الحضور أو الانصراف أو البريك.
  - إظهار بانر تحذيري أحمر صريح: "⛔ الموظف [اسم الموظف] غير مصرح له بالبصمة من فرع [الفرع الحالي] (فرع الموظف المعتمد: [فرع الموظف])".
  - منع تنفيذ البصمة بأي وسيلة.

### Task 5: ضمان الظهور الفوري لكافة البصمات وتحديث السجل
**Files:**
- Modify: `i:/Project/HR last/HR New/pharma_employee_app/lib/data/repositories/employee_repository.dart`
- Modify: `i:/Project/HR last/HR New/pharma_employee_app/lib/presentation/screens/kiosk/biometric_kiosk_screen.dart`
- Modify: `i:/Project/HR last/HR New/pharma_employee_app/lib/presentation/screens/ledger/attendance_history_screen.dart`

- [ ] ترقية مطابقة معرفات الموظف في `attendanceRecords` لتقبل كافة الصيغ (`emp_XX`, `XX`, أرقام، نصوص).
- [ ] تضمين الورديات المفتوحة الجارية حالياً في سجل البصمات لتظهر فورا للموظف بحالة "حاضر - قيد العمل الآن".
- [ ] فور نجاح بصمة الكشك، تحديث كاش الـ Provider محلياً فورياً وإعادة جلب الحالة لضمان ظهور البصمة خلال أجزاء من الثانية.

### Task 6: إبراز وقت البريك المأخوذ في سجل البصمات
**Files:**
- Modify: `i:/Project/HR last/HR New/pharma_employee_app/lib/data/models/attendance_model.dart`
- Modify: `i:/Project/HR last/HR New/pharma_employee_app/lib/presentation/screens/ledger/attendance_history_screen.dart`

- [ ] إضافة حقل `breakHours` و `breakMinutes` ومولد النص `breakDurationLabel` إلى `AttendanceRecord`.
- [ ] في بطاقة كل وردية بـ `AttendanceHistoryScreen`: إضافة شارة رابعة بجانب وقت الحضور والانصراف والساعات الفعلية تعرض "وقت البريك" (مثال: `0.00 س` أو `30 دقيقة`).

### Task 7: التدقيق، التحليل وبناء حزمة الإنتاج
- [ ] تشغيل الفحص السكوني `flutter analyze` في `pharma_employee_app` والتأكد من خلوه تماماً من أي أخطاء (0 issues).
- [ ] تشغيل التدقيق المحاسبي الشامل `node scripts/verify_all_screens_complete.mjs` للتأكد من تطابق الـ 31 موظفاً بنسبة 100%.
- [ ] بناء حزمة الإنتاج APK عبر `flutter build apk --release` وتوفير المسار النهائي للمستخدم.

