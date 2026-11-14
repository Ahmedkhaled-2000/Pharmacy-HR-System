import fs from 'fs';

let content = fs.readFileSync('GEMINI.md', 'utf8');

const target = '* **آخر الالتزامات والتحديثات البرمجية:**\n';
const targetCRLF = '* **آخر الالتزامات والتحديثات البرمجية:**\r\n';

const newEntry = `  - \`Fix(HR-Payroll-UI-FullSuite/RosterSSOTSovereignty-ShiftStatusImmunity-ZeroAbsenceDeduction-ModalPortalElevation-AutoHeuristicDecommission-RequestsPagination): Complete 6-Point HR, Attendance, Payroll, Modal Stacking, and UI Performance Master Fixes with 100% Screen Parity and Live Production VPS Deployment:\`
    - **1. سيادة الجدول الشهري كمرجع وحيد للراحات (Roster SSOT Sovereignty - Employee 103):**
      - معالجة تضارب يوم الراحة الأسبوعية للموظفة روان محمد (كود 103): في [src/utils/periodEngine.js](file:///i:/Project/HR%20last/HR%20New/src/utils/periodEngine.js), [src/utils/payrollTimelineHelper.js](file:///i:/Project/HR%20last/HR%20New/src/utils/payrollTimelineHelper.js), و [src/context/DataContext.jsx](file:///i:/Project/HR%20last/HR%20New/src/context/DataContext.jsx): قصر الرجوع لأيام الراحة الأسبوعية الافتراضية ببروفايل الموظف (\`weeklyRestDays\`) على الأيام التي ليس لها شفت معتمد بالجدول أو شفتات بديلة (\`isFallback\`).
      - القضاء على وسم يوم الجمعة المجدول كراحة كاذبة واستبعاد علامة \`عمل في يوم راحة مجدول\` ليوم العمل الحقيقي.
    - **2. حصانة حالة الوردية عند رفض الإضافي فقط (Shift Status Immunity - Employee 121):**
      - معالجة احتساب غياب وهمي (يومان بدون إذن بخصم \`-523.08 ج.م\`) للموظف شريف أشرف (كود 121): كان الشرط \`s.statusLabel.includes('مرفوض')\` يطابق خطأً وسم \`حضور معتمد (إضافي مرفوض)\` فيعتبر الوردية مرفوضة بالكامل.
      - تدريع فحص الرفض عبر إدخال \`isOvertimeOnlyRejection\` في [DataContext.jsx](file:///i:/Project/HR%20last/HR%20New/src/context/DataContext.jsx)، [AttendancePunchesModal.jsx](file:///i:/Project/HR%20last/HR%20New/src/components/attendance/AttendancePunchesModal.jsx)، و [EmployeePortalView.jsx](file:///i:/Project/HR%20last/HR%20New/src/components/employee-portal/EmployeePortalView.jsx) وتأكيد الاعتراف بساعات العمل الأساسية (9 ساعات لكل وردية) واحتساب 0 يوم غياب.
    - **3. سياسة الغياب بدون إذن (0 ساعة مدفوعة و 0 خصم مالي):**
      - توحيد احتساب الغياب بدون إذن في [payrollTimelineHelper.js](file:///i:/Project/HR%20last/HR%20New/src/utils/payrollTimelineHelper.js)، [DataContext.jsx](file:///i:/Project/HR%20last/HR%20New/src/context/DataContext.jsx)، [PayrollModule.jsx](file:///i:/Project/HR%20last/HR%20New/src/components/payroll/PayrollModule.jsx)، و [PayslipPrintModal.jsx](file:///i:/Project/HR%20last/HR%20New/src/components/payroll/PayslipPrintModal.jsx): تسجيل اليوم 0 ساعة عمل مدفوعة، وضبط خصم الغياب بدون إذن المالي على \`0.00 ج.م\`، مع إبراز حالة اليوم كـ \`غياب غير مدفوع (0 س / 0.00 ج.م)\`.
    - **4. ترقية النوافذ المنبثقة وتأكيد الاعتماد بأعلى طبقة (Modal Portal Elevation & Top Z-Index):**
      - استخدام \`createPortal(modalMarkup, document.body)\` في كل من [ConfirmDialogModal.jsx](file:///i:/Project/HR%20last/HR%20New/src/components/common/ConfirmDialogModal.jsx) و [OwnerOverrideModal.jsx](file:///i:/Project/HR%20last/HR%20New/src/components/common/OwnerOverrideModal.jsx) مع إضافة فئات \`.supreme-confirm-modal\` و \`.supreme-override-modal\` بـ \`z-index: 10000005 !important\` في [src/index.css](file:///i:/Project/HR%20last/HR%20New/src/index.css).
      - ربط دالة زر \`⭐ اعتماد الساعات الإضافية المعلقة\` في [AttendancePunchesModal.jsx](file:///i:/Project/HR%20last/HR%20New/src/components/attendance/AttendancePunchesModal.jsx) عبر تسلسل آمن يفتح نافذة التأكيد ونافذة المالك في أعلى الواجهة فوق سجل البصمات مباشرة.
    - **5. إزالة نوع الطلب تعديل بصمة جهاز البصمة (Decommission Auto-Heuristic Punch Requests):**
      - إيقاف توليد طلبات \`req_dev_punch_...\` تلقائياً في [server/biometric-manager.js](file:///i:/Project/HR%20last/HR%20New/server/biometric-manager.js) سواء في التدفق اللحظي للبصمات أو فاحص البصمات غير المربوطة.
      - إزالة خيار \`device_punch_mapping\` من قوائم الفرز واستبعادها تماماً من جدول الطلبات في [RequestsModule.jsx](file:///i:/Project/HR%20last/HR%20New/src/components/requests/RequestsModule.jsx).
      - تطهير كافة طلبات الكشف الذكي الـ 6 القديمة من قاعدة البيانات وحالة النظام.
    - **6. القضاء على تجمد الواجهة وتسريع التصفح (Anti-Freeze Performance Shield & Pagination):**
      - إضافة التصفح المقسم لصفحات (Pagination: 50 طلب لكل صفحة) في [RequestsModule.jsx](file:///i:/Project/HR%20last/HR%20New/src/components/requests/RequestsModule.jsx) وتقليص عناصر الـ DOM بأكثر من 94% وتسريع تحميل الصفحة والتمرير فورياً.
      - تقييد الاستطلاع الاحتياطي في [useRealtimeSync.js](file:///i:/Project/HR%20last/HR%20New/src/hooks/useRealtimeSync.js) من 3.5 ثوانٍ إلى 15 ثانية، وترقية خوارزمية دمج الكاش السحابي \`preserveRecentEntities\` للعمل بـ Map بحثية سريعة O(1) بدلاً من O(N^2).
    - **7. التحقق والسيادة بنسبة 100% والنشر الحي على VPS:**
      - اجتياز اختبارات الرصانة الحسابية الـ 41 كاملة: \`scripts/test_calculation_engines_rigor.mjs\` (41 / 41 PASSED).
      - اجتياز اختبار مطابقة الشاشات الأربعة لجميع الـ 31 موظفاً بنسبة 100%: \`scripts/verify_all_screens_complete.mjs\` (31 / 31 EMPLOYEES HAVE 100% PARITY ACROSS ALL 4 SCREENS!).
      - بناء حزمة الإنتاج Vite بنجاح (\`dist/assets/index-BV432-Kl.js\`).
      - تحديث شجرة المعرفة المعمارية \`graphify update .\` (30,738 عقدة، 62,346 رابطاً، 1,326 مجتمعاً).
      - النشر الحي الشامل لواجهة الويب والـ Backend على خادم VPS الرئيسي (\`admin@169.58.214.20\`) وتأكيد صحة واستقرار النظام telemetry بنسبة 100%.
`;

if (content.includes(targetCRLF)) {
  content = content.replace(targetCRLF, targetCRLF + newEntry);
  fs.writeFileSync('GEMINI.md', content, 'utf8');
  console.log('GEMINI.md updated successfully with CRLF');
} else if (content.includes(target)) {
  content = content.replace(target, target + newEntry);
  fs.writeFileSync('GEMINI.md', content, 'utf8');
  console.log('GEMINI.md updated successfully with LF');
} else {
  console.error('Target not found in GEMINI.md');
}
