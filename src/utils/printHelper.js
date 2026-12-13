import { registerPlugin } from '@capacitor/core';
import { getRealTodayStr } from '../utils/timeEngine.js';
import { fmt, arabicWeekday, AR_MONTHS, getEmployeeApprovedLeaves } from './formatters.js';
import { getEmployeeDaySchedule } from './rosterEngine.js';
import { isCancelledOrRejectedShift, deduplicateShiftClusters } from './payrollSummaryEngine.js';
import { getEffectiveShiftHours, isApprovedPermissionForDate, getShiftHoursMetrics } from './latePenaltyEngine.js';
import { getCycleDateRange } from './periodEngine.js';
import { computeEmployeeLoanDeductionsForPeriod } from './loansEngine.js';
import { buildEmployeeMonthTimeline } from './payrollTimelineHelper.js';
import { generateSvgBarcode } from './whatsappTemplates.js';
import {
  calculateRatesAndSalaries,
  isBranchMatch,
  resolveEffectiveBranchSalary,
  findBranchSummaryEntry
} from './branchMatcher.js';
import {
  FIXED_HOURS_DEFICIT_REJECTION_TEXT,
  getWageModeDisplayMeta,
  buildFixedPayslipDisplayData,
  buildSalaryPreviewCardsModel,
  resolveTieredLateDisplayTotals,
  resolveMultiBranchFixedShiftDisplay
} from './fixedPayslipViewModel.js';
import { resolveEffectiveBranchHireDate } from './wagePolicyHelper.js';

export const NativePrint = registerPlugin('NativePrint');

/**
 * printHelper.js
 * مُحرك طباعة احترافي معزول ومستقل بنسبة 100% يمنع تماماً أي ظهور لصفحات بيضاء أو مشاكل في الـ CSS
 */

export function triggerDirectPrint(htmlContent, documentTitle = 'طباعة كشف المرتب', pageOrientation = 'portrait') {
  const isLandscape = pageOrientation === 'landscape' || (typeof htmlContent === 'string' && (htmlContent.includes('landscape') || htmlContent.includes('A4 landscape') || htmlContent.includes('size: A4 landscape')));
  const pageSizeRule = isLandscape ? 'landscape' : 'portrait';

  const fullDocumentHTML = `
    <!DOCTYPE html>
    <html dir="rtl" lang="ar">
    <head>
      <meta charset="utf-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1.0" />
      <title>${documentTitle}</title>
      <link rel="preconnect" href="https://fonts.googleapis.com">
      <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
      <link href="https://fonts.googleapis.com/css2?family=Cairo:wght@400;600;700;800;900&family=Tajawal:wght@400;500;700;800&display=swap" rel="stylesheet">
      <style>
        @page {
          size: ${pageSizeRule};
          margin: 4mm 5mm;
        }
        * {
          box-sizing: border-box;
          -webkit-print-color-adjust: exact !important;
          print-color-adjust: exact !important;
        }
        html, body {
          margin: 0;
          padding: 0;
          background: #ffffff !important;
          color: #0f172a !important;
          font-family: 'Cairo', 'Tajawal', sans-serif;
          direction: rtl;
          font-size: 11px;
          line-height: 1.4;
          width: 100%;
        }
        @media screen {
          body {
            background: #f8fafc !important;
            padding: 8px !important;
          }
        }
        @media print {
          body {
            background: #ffffff !important;
            padding: 0 !important;
          }
        }
        table {
          width: 100%;
          border-collapse: collapse;
          page-break-inside: avoid;
        }
        th, td {
          border: 1px solid #cbd5e1;
          padding: 3px 5px;
        }
        .header-box {
          border-bottom: 3px double #0f766e;
          padding-bottom: 8px;
          margin-bottom: 10px;
          display: flex;
          justify-content: space-between;
          align-items: center;
        }
        .badge {
          display: inline-block;
          padding: 2px 8px;
          border-radius: 6px;
          font-weight: bold;
          font-size: 11px;
        }
        .no-print {
          display: none !important;
        }
        @media print {
          body {
            padding: 0 !important;
          }
          .no-print {
            display: none !important;
          }
        }
      </style>
    </head>
    <body>
      ${htmlContent}
      <script>
        window.onload = function() {
          if (document.fonts && document.fonts.ready) {
            document.fonts.ready.then(function() {
              setTimeout(function() {
                try {
                  window.focus();
                  window.print();
                } catch(e) {
                  console.error(e);
                }
              }, 200);
            });
          } else {
            setTimeout(function() {
              try {
                window.focus();
                window.print();
              } catch(e) {
                console.error(e);
              }
            }, 300);
          }
        };
      </script>
    </body>
    </html>
  `;

  // 0. On Android Native (Capacitor), trigger Android's native PrintManager (PDF export & WiFi printing)
  if (typeof window !== 'undefined' && window.Capacitor?.isNativePlatform && window.Capacitor.isNativePlatform() && window.Capacitor.getPlatform() === 'android') {
    try {
      NativePrint.printHtml({ html: fullDocumentHTML, title: documentTitle });
      return;
    } catch (err) {
      console.warn('[triggerDirectPrint] NativePrint failed, falling back to web print:', err);
    }
  }

  // 1. Try opening a clean popup window first (most reliable on desktop browsers & prevents any clipping)
  try {
    const printWin = window.open('', '_blank', 'width=950,height=800,top=40,left=40,menubar=no,toolbar=no,location=no,status=no');
    if (printWin && !printWin.closed) {
      printWin.document.open();
      printWin.document.write(fullDocumentHTML);
      printWin.document.close();
      printWin.focus();
      return;
    }
  } catch (e) {
    console.warn('Popup print blocked, falling back to off-screen iframe:', e);
  }

  // 2. Fallback: Full-size offscreen iframe with standard A4 viewport dimensions
  const existingIframe = document.getElementById('isolated-print-frame');
  if (existingIframe) {
    existingIframe.remove();
  }

  const iframe = document.createElement('iframe');
  iframe.id = 'isolated-print-frame';
  iframe.style.position = 'fixed';
  iframe.style.top = '-10000px';
  iframe.style.left = '-10000px';
  iframe.style.width = isLandscape ? '280mm' : '210mm';
  iframe.style.height = isLandscape ? '200mm' : '280mm';
  iframe.style.border = 'none';
  iframe.style.zIndex = '-9999';
  document.body.appendChild(iframe);

  const doc = iframe.contentWindow.document;
  doc.open();
  doc.write(fullDocumentHTML);
  doc.close();
}

/**
 * دالة لتوليد HTML كامل ومفصل لنموذج إخلاء الطرف والمخالصة المالية الشاملة
 */
export function generateClearanceSlipHTML({
  emp,
  state,
  terminationDate,
  effectiveReason,
  clearanceNotes,
  settlement,
  handoverChecklist = [],
  targetBranchId = null
}) {
  const orgSettings = state.orgSettings || {};
  const orgName = orgSettings.orgName || 'مجموعة الصيدليات الطبية';
  const gmName = orgSettings.generalManagerName || 'المدير العام';
  const issueDate = new Date().toLocaleDateString('ar-EG', { year: 'numeric', month: 'long', day: 'numeric' });
  const serialNo = `CLR-${emp.code || emp.id}-${(terminationDate || '').replace(/-/g, '')}`;

  const effBranchId = targetBranchId || settlement?.targetBranchId;
  const isBranchScoped = Boolean(effBranchId && (emp.branchesDetails?.length > 1 || settlement?.isSingleBranchTermination));
  const targetBranchObj = (state.branches || []).find(b => String(b.id) === String(effBranchId));
  const targetBranchName = targetBranchObj ? targetBranchObj.name : (settlement?.targetBranchName || (effBranchId ? `فرع ${effBranchId}` : 'الفرع المحدد'));

  // Branches string
  const branchNames = isBranchScoped
    ? `${targetBranchName} (إنهاء خدمة من هذا الفرع فقط مع استمرار العمل بالفروع الأخرى)`
    : ((emp.branchesDetails && emp.branchesDetails.length > 0)
      ? emp.branchesDetails.map(bd => {
        const br = (state.branches || []).find(b => String(b.id) === String(bd.branchId));
        return br ? br.name : `فرع ${bd.branchId}`;
      }).join(' + ')
      : ((state.branches || []).find(b => String(b.id) === String(emp.branchId))?.name || emp.branchName || 'المركز الرئيسي'));

  // Lifetime Shifts count & hours (filtered if branch-scoped)
  const empShifts = (state.shifts || []).filter(s =>
    (String(s.employeeId) === String(emp.id) || (emp.code && String(s.employeeId) === String(emp.code))) &&
    (!isBranchScoped || String(s.branchId) === String(effBranchId))
  );
  const totalShiftsCount = empShifts.length;

  return `
    <div style="width: 100%; max-width: 800px; margin: 0 auto; background: #fff;">
      <!-- Header -->
      <div style="border-bottom: 3px double #0f766e; padding-bottom: 12px; margin-bottom: 12px; display: flex; justify-content: space-between; align-items: center;">
        <div style="text-align: right; display: flex; align-items: center; gap: 10px;">
          ${orgSettings.logoUrl ? `<img src="${orgSettings.logoUrl}" alt="Logo" style="max-height: 52px; max-width: 120px; object-fit: contain;" />` : `<span style="font-size: 24px;">🏥</span>`}
          <div>
            <h2 style="margin: 0; color: #0f766e; font-size: 18px; font-weight: 800;">${orgName}</h2>
            <span style="font-size: 12px; color: #475569; font-weight: 600;">إدارة الموارد البشرية والشؤون الإدارية والمالية</span>
          </div>
        </div>
        <div style="text-align: center;">
          <div style="background: #f0fdf4; border: 2px solid #0f766e; padding: 4px 16px; border-radius: 8px;">
            <h3 style="margin: 0; color: #0f766e; font-size: 15px; font-weight: 800;">
              ${isBranchScoped ? `نموذج إخلاء طرف ومخالصة مالية — خاص بـ (${targetBranchName})` : 'نموذج إخلاء طرف ومخالصة مالية نهائية'}
            </h3>
          </div>
          <span style="font-size: 11px; color: #64748b; margin-top: 4px; display: block;">رقم المستند: <strong>${serialNo}</strong></span>
        </div>
        <div style="text-align: left; font-size: 11.5px; color: #475569;">
          <div>تاريخ الإصدار: <strong>${issueDate}</strong></div>
          <div>المدير العام: <strong>${gmName}</strong></div>
        </div>
      </div>

      <!-- Employee Profile Box -->
      <div style="background: #f8fafc; border: 1px solid #cbd5e1; border-radius: 8px; padding: 10px 14px; margin-bottom: 12px;">
        <div style="font-weight: 800; color: #0f766e; font-size: 13px; margin-bottom: 6px; border-bottom: 1px dashed #cbd5e1; padding-bottom: 4px; display: flex; justify-content: space-between; align-items: center;">
          <span>👤 أولاً: بيانات الموظف والسجل الوظيفي والتعاقدي</span>
          <span style="font-size: 11px; color: #0f766e; background: #e6fffa; border: 1px solid #99f6e4; padding: 2px 8px; borderRadius: 6px;">
            📅 فترة التصفية: <strong>${settlement?.payrollCycle?.startDate || '—'}</strong> إلى <strong>${settlement?.payrollCycle?.endDate || terminationDate}</strong>
          </span>
        </div>
        <div style="display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; font-size: 12px;">
          <div>اسم الموظف: <strong style="color: #0f172a;">${emp.name}</strong></div>
          <div>كود الموظف: <strong>${emp.code || '—'}</strong></div>
          <div>الرقم القومي: <strong>${settlement?.nationalId || emp.nationalId || emp.national_id || '—'}</strong></div>
          <div>المسمى الوظيفي: <strong>${emp.jobTitle || '—'}</strong></div>
          <div>القسم التابع له: <strong>${emp.department || 'الصيدلية'}</strong></div>
          <div>رقم الهاتف: <strong>${emp.phone || '—'}</strong></div>
          <div>الفرع / الفروع: <strong>${branchNames}</strong></div>
          <div>تاريخ التعيين: <strong>${settlement?.hireDate || emp.hireDate || '—'}</strong></div>
          <div>تاريخ إنهاء الخدمة: <strong style="color: #991b1b;">${terminationDate}</strong></div>
          <div>إجمالي الورديات التاريخية: <strong>${totalShiftsCount} وردية</strong></div>
          <div style="grid-column: span 2;">سبب إنهاء الخدمة: <strong style="color: #991b1b;">${effectiveReason || 'استقالة معتمدة'}</strong></div>
        </div>
      </div>

      <!-- Financial Calculation Tables -->
      <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin-bottom: 10px;">
        <!-- Earnings -->
        <table style="font-size: 11.5px;">
          <thead>
            <tr style="background: #f0fdf4; color: #166534;">
              <th colspan="2" style="text-align: center; padding: 5px; font-weight: 800;">➕ ثانياً: المستحقات المالية المكتسبة (عن دورة التصفية)</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>أجر الساعات الأساسية (${settlement?.totalRegularHours || 0} س)</td>
              <td style="font-weight: bold; text-align: center; width: 35%;">${fmt(settlement?.totalBaseEarnings || 0)} ج.م</td>
            </tr>
            <tr>
              <td>أجر الوقت الإضافي المعتمد (${settlement?.totalApprovedOvertimeHours || 0} س)</td>
              <td style="font-weight: bold; text-align: center;">+${fmt(settlement?.totalOvertimeEarnings || 0)} ج.م</td>
            </tr>
            <tr>
              <td>إجمالي البدلات الثابتة</td>
              <td style="font-weight: bold; text-align: center;">+${fmt(settlement?.totalAllowances || 0)} ج.م</td>
            </tr>
            <tr>
              <td>المكافآت والحوافز المعتمدة</td>
              <td style="font-weight: bold; text-align: center;">+${fmt(settlement?.totalBonus || 0)} ج.م</td>
            </tr>
            <tr style="background: #dcfce7; font-weight: 800;">
              <td>إجمالي الاستحقاقات المكتسبة</td>
              <td style="color: #166534; text-align: center;">${fmt(settlement?.totalEarnings || 0)} ج.م</td>
            </tr>
          </tbody>
        </table>

        <!-- Deductions -->
        <table style="font-size: 11.5px;">
          <thead>
            <tr style="background: #fef2f2; color: #991b1b;">
              <th colspan="2" style="text-align: center; padding: 5px; font-weight: 800;">➖ ثالثاً: الاستقطاعات والالتزامات والديون</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>كامل رصيد السلف والأدوية المتبقي</td>
              <td style="font-weight: bold; text-align: center; color: #b91c1c; width: 35%;">-${fmt(settlement?.totalRemainingLoansDebt || 0)} ج.م</td>
            </tr>
            <tr>
              <td>خصومات التأخير اللائحي (${settlement?.lateDeductionMinutes || 0} دقيقة)</td>
              <td style="font-weight: bold; text-align: center;">-${fmt(settlement?.lateDeduction || 0)} ج.م</td>
            </tr>
            <tr>
              <td>الجزاءات والخصومات الإدارية</td>
              <td style="font-weight: bold; text-align: center;">-${fmt(settlement?.manualDeduction || 0)} ج.م</td>
            </tr>
            <tr style="background: #fee2e2; font-weight: 800;">
              <td>إجمالي الاستقطاعات والديون</td>
              <td style="color: #991b1b; text-align: center;">-${fmt(settlement?.totalDeductions || 0)} ج.م</td>
            </tr>
          </tbody>
        </table>
      </div>

      <!-- Outstanding Loans Table if exists -->
      ${(settlement?.activeLoans && settlement.activeLoans.length > 0) ? `
        <div style="margin-bottom: 10px; background: #fff; border: 1px solid #fca5a5; border-radius: 6px; padding: 6px 10px;">
          <span style="font-size: 11px; font-weight: bold; color: #991b1b; display: block; margin-bottom: 4px;">
            💳 بيان تفصيلي بمديونيات السلف ومشتريات الأدوية التي تمت تصفيتها بالكامل:
          </span>
          <table style="font-size: 10.5px; text-align: center;">
            <thead>
              <tr style="background: #fee2e2; color: #991b1b;">
                <th style="padding: 3px;">البيان</th>
                <th style="padding: 3px;">التاريخ</th>
                <th style="padding: 3px;">أصل المبلغ</th>
                <th style="padding: 3px;">المسدد مسبقاً</th>
                <th style="padding: 3px;">المتبقي المخصوم بالتصفية</th>
              </tr>
            </thead>
            <tbody>
              ${settlement.activeLoans.map(l => `
                <tr>
                  <td style="padding: 3px;">${l.type}</td>
                  <td style="padding: 3px;">${l.date}</td>
                  <td style="padding: 3px;">${fmt(l.originalAmount)} ج.م</td>
                  <td style="padding: 3px; color: #16a34a;">${fmt(l.paidAmount)} ج.م</td>
                  <td style="padding: 3px; font-weight: bold; color: #b91c1c;">${fmt(l.remainingBalance)} ج.م</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      ` : ''}

      <!-- Detailed Punches & Shifts Table -->
      <div style="margin-bottom: 10px; background: #fff; border: 1px solid #cbd5e1; border-radius: 8px; padding: 8px 10px;">
        <div style="font-weight: 800; color: #0f766e; font-size: 12px; margin-bottom: 6px; display: flex; justify-content: space-between; align-items: center;">
          <span>⏱️ رابعاً: سجل البصمات والحضور والانصراف لدورة التصفية (${settlement?.cycleShiftsDetails?.length || 0} وردية):</span>
          <span style="font-size: 10.5px; color: #64748b; font-weight: 600;">
            فترة الاحتساب: من ${settlement?.payrollCycle?.startDate || '—'} إلى ${settlement?.payrollCycle?.endDate || terminationDate}
          </span>
        </div>
        ${(settlement?.cycleShiftsDetails && settlement.cycleShiftsDetails.length > 0) ? `
          <table style="font-size: 10.5px; text-align: center; width: 100%;">
            <thead>
              <tr style="background: #f1f5f9; color: #334155; font-weight: 800;">
                <th style="padding: 4px; width: 5%;">#</th>
                <th style="padding: 4px; width: 22%;">اليوم والتاريخ</th>
                <th style="padding: 4px; width: 20%;">الفرع</th>
                <th style="padding: 4px; width: 11%;">حضور</th>
                <th style="padding: 4px; width: 11%;">انصراف</th>
                <th style="padding: 4px; width: 11%;">الساعات</th>
                <th style="padding: 4px; width: 10%;">إضافي</th>
                <th style="padding: 4px; width: 10%;">تأخير</th>
              </tr>
            </thead>
            <tbody>
              ${settlement.cycleShiftsDetails.map((sh, idx) => `
                <tr style="background: ${idx % 2 === 0 ? '#ffffff' : '#f8fafc'};">
                  <td style="padding: 3px;">${idx + 1}</td>
                  <td style="padding: 3px; font-weight: bold;">${sh.dayName} ${sh.date}</td>
                  <td style="padding: 3px;">${sh.branchName}</td>
                  <td style="padding: 3px; color: #0f766e; font-weight: bold;">${sh.checkIn}</td>
                  <td style="padding: 3px; color: #0f766e; font-weight: bold;">${sh.checkOut}</td>
                  <td style="padding: 3px; font-weight: bold;">${sh.regularHours} س</td>
                  <td style="padding: 3px; color: ${sh.overtimeHours > 0 ? '#16a34a' : '#64748b'};">${sh.overtimeHours > 0 ? `+${sh.overtimeHours} س` : '—'}</td>
                  <td style="padding: 3px; color: ${sh.delayMinutes > 0 ? '#dc2626' : '#64748b'};">${sh.delayMinutes > 0 ? `${sh.delayMinutes} د` : '—'}</td>
                </tr>
              `).join('')}
            </tbody>
            <tfoot>
              <tr style="background: #e2e8f0; font-weight: 800; font-size: 11px;">
                <td colspan="5" style="text-align: right; padding: 4px 8px;">إجمالي ساعات وحضور دورة التصفية:</td>
                <td style="padding: 4px; color: #0f766e;">${settlement?.totalRegularHours || 0} س</td>
                <td style="padding: 4px; color: #16a34a;">+${settlement?.totalApprovedOvertimeHours || 0} س</td>
                <td style="padding: 4px; color: #dc2626;">${settlement?.lateDeductionMinutes || 0} د</td>
              </tr>
            </tfoot>
          </table>
        ` : `
          <div style="text-align: center; color: #64748b; padding: 8px; font-size: 11px; background: #f8fafc; border-radius: 6px;">
            لا توجد بصمات أو ورديات مسجلة للموظف خلال فترة هذه الدورة المالية.
          </div>
        `}
      </div>

      <!-- Net Settlement Box -->
      <div style="background: #f8fafc; border: 2px solid ${settlement?.isPayableToEmployee !== false ? '#059669' : '#dc2626'}; border-radius: 8px; padding: 8px 14px; display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px;">
        <div>
          <span style="font-size: 12px; color: #475569; font-weight: bold;">خامساً: النتيجة المالية الصافية للتصفية والمخالصة النهائية:</span>
          <div style="font-size: 13.5px; font-weight: 800; color: ${settlement?.isPayableToEmployee !== false ? '#15803d' : '#b91c1c'}; margin-top: 2px;">
            ${settlement?.settlementStatusLabel || 'صافي المستحقات'}
          </div>
        </div>
        <div style="font-size: 20px; font-weight: 900; color: ${settlement?.isPayableToEmployee !== false ? '#15803d' : '#b91c1c'}; font-family: 'Cairo';">
          ${fmt(Math.abs(settlement?.netSettlement || 0))} ج.م
        </div>
      </div>

      <!-- Administrative Clearance Checklist & Notes -->
      <div style="background: #fff; border: 1px solid #cbd5e1; border-radius: 8px; padding: 8px 12px; margin-bottom: 10px; font-size: 11.5px;">
        <div style="font-weight: 800; color: #0f766e; margin-bottom: 4px;">
          📋 سادساً: إخلاء العهد والتسليمات الإدارية:
        </div>
        <div style="display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px; margin-bottom: 6px;">
          <div>☑️ تسليم العهد والأجهزة</div>
          <div>☑️ تسليم المفاتيح والبطاقات</div>
          <div>☑️ إخلاء حسابات النظام والبريد</div>
          <div>☑️ تسليم المهام والملفات</div>
        </div>
        ${clearanceNotes ? `
          <div style="border-top: 1px dashed #cbd5e1; padding-top: 4px; color: #334155;">
            <strong>ملاحظات الإخلاء الإداري والتسليمات:</strong> ${clearanceNotes}
          </div>
        ` : ''}
      </div>

      <!-- Legal Declaration -->
      <div style="font-size: 11px; line-height: 1.5; color: #1e293b; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 6px; padding: 6px 10px; margin-bottom: 16px;">
        <strong>إقرار المخالصة وإبراء الذمة:</strong> ${isBranchScoped
      ? `أقر أنا الموظف الموقع أدناه بأنني قد راجعت واستلمت كافة مستحقاتي المالية عن فترة عملي بـ (${targetBranchName}) حتى تاريخ هذا المستند، وتم إخلاء طرفي المالي والإداري من هذا الفرع فقط مع استمرار سريان تعييني بالشركة في باقي الفروع المعتمدة.`
      : 'أقر أنا الموظف الموقع أدناه بأنني قد راجعت واستلمت كافة مستحقاتي المالية عن فترة عملي بالصيدلية/الشركة حتى تاريخ هذا المستند، وسددت كافة التزاماتي وسلفياتي، وأبرأت ذمة الإدارة إبراءً شاملاً ومانعاً لأي مطالبة حالية أو مستقبلية، وتم إخلاء طرفي بالكامل.'
    }
      </div>

      <!-- Signatures -->
      <div style="display: grid; grid-template-columns: repeat(3, 1fr); gap: 14px; text-align: center; font-size: 12px;">
        <div style="border: 1px solid #cbd5e1; border-radius: 8px; padding: 8px;">
          <div style="font-weight: 800; color: #0f172a; margin-bottom: 25px;">توقيع الموظف (المقر بما فيه)</div>
          <div style="border-top: 1px dotted #94a3b8; padding-top: 3px; font-size: 11px;">الاسم: ${emp.name}</div>
        </div>
        <div style="border: 1px solid #cbd5e1; border-radius: 8px; padding: 8px;">
          <div style="font-weight: 800; color: #0f172a; margin-bottom: 25px;">توقيع الإدارة المالية والمحاسب</div>
          <div style="border-top: 1px dotted #94a3b8; padding-top: 3px; font-size: 11px;">الختم والتوقيع المالي</div>
        </div>
        <div style="border: 1px solid #cbd5e1; border-radius: 8px; padding: 8px;">
          <div style="font-weight: 800; color: #0f172a; margin-bottom: 25px;">اعتماد الموارد البشرية والمدير العام</div>
          <div style="border-top: 1px dotted #94a3b8; padding-top: 3px; font-size: 11px;">${gmName}</div>
        </div>
      </div>
    </div>
  `;
}

/**
 * دالة لتوليد HTML احترافي لكشف المرتب والبصمات الرسمي المتوافق مع معايير A4
 */
export function generateOfficialPayslipHTML({
  emp,
  month,
  shifts = [],
  adjustments = [],
  branches = [],
  orgSettings = {},
  summary = {},
  startCutoff = '',
  endCutoff = '',
  fullMonthLabel = '',
  selectedBranchId = null,
  state = {},
  printFitMode = 'single_page'
}) {
  const effectiveCycle = (!startCutoff || !endCutoff) && month
    ? getCycleDateRange(month, orgSettings || state?.orgSettings)
    : null;
  const effectiveStartCutoff = startCutoff || effectiveCycle?.startDate || '';
  const effectiveEndCutoff = endCutoff || effectiveCycle?.endDate || '';

  const orgName = orgSettings.orgName || 'مجموعة الصيدليات الطبية';
  const gmName = orgSettings.generalManagerName || 'د. أحمد خالد - المدير العام للصيدليات';
  const printDate = new Date().toLocaleDateString('ar-EG', { year: 'numeric', month: 'long', day: 'numeric' });

  const branchIdsWithData = Object.keys(summary.perBranch || {}).filter(bId => {
    const bData = summary.perBranch[bId];
    if (!bData) return false;
    // إذا كان الموظف لديه ساعات عمل أو إضافي أو ورديات مسجلة في هذا الفرع
    if ((bData.hours && bData.hours > 0) || (bData.approvedOtHours && bData.approvedOtHours > 0) || (bData.approvedOvertimeHours && bData.approvedOvertimeHours > 0) || (bData.otEarnings && bData.otEarnings > 0) || (bData.shiftsCount && bData.shiftsCount > 0) || (bData.baseEarnings && bData.baseEarnings > 0)) {
      return true;
    }
    // أو إذا كان هذا الفرع معيناً رسمياً للموظف في عقده الأساسي (branchesDetails)
    if (emp?.branchesDetails && emp.branchesDetails.some(bd => String(bd.branchId) === String(bId))) {
      return true;
    }
    if (emp?.branchId && String(emp.branchId) === String(bId)) {
      return true;
    }
    return false;
  });
  const rawAssigned = (emp?.branchesDetails && emp.branchesDetails.length > 0)
    ? emp.branchesDetails
    : (emp?.branchId ? [{ branchId: emp.branchId, salary: emp.salary, workHoursPerDay: emp.workHoursPerDay, workDaysPerMonth: emp.workDaysPerMonth }] : []);

  const assignedBranches = [...rawAssigned];
  const seenBIds = new Set(assignedBranches.map(b => String(b.branchId)));
  branchIdsWithData.forEach(bId => {
    if (!seenBIds.has(String(bId))) {
      seenBIds.add(String(bId));
      const archivedMatch = Array.isArray(emp?.archivedBranchesDetails)
        ? emp.archivedBranchesDetails.find((ad) => ad && isBranchMatch(ad.branchId, { id: bId }))
        : null;
      assignedBranches.push({
        branchId: bId,
        salary: archivedMatch?.salary ?? emp?.salary,
        workHoursPerDay: archivedMatch?.workHoursPerDay || archivedMatch?.workHours || emp?.workHoursPerDay || 8,
        workDaysPerMonth: archivedMatch?.workDaysPerMonth || archivedMatch?.workDays || emp?.workDaysPerMonth || 26,
        breakHours: archivedMatch?.breakHours ?? emp?.breakHours ?? 0
      });
    }
  });

  const isMultiBranch = Boolean(
    assignedBranches.length > 1 ||
    (emp?.branchesDetails && emp.branchesDetails.length > 1) ||
    emp?.isFloatingStaff ||
    (emp?.branches && emp.branches.length > 1) ||
    branchIdsWithData.length > 1
  );
  const showPerBranchBreakdown = isMultiBranch && !selectedBranchId;

  const targetBranchDetails = selectedBranchId
    ? (emp.branchesDetails?.find((b) => isBranchMatch(b.branchId, { id: selectedBranchId })) || assignedBranches.find((b) => isBranchMatch(b.branchId, { id: selectedBranchId })))
    : (emp.branchesDetails?.[0] || assignedBranches[0] || null);

  const { salary: baseSalary, inheritedPrimarySalary: isTargetInheritedSalary } = resolveEffectiveBranchSalary(targetBranchDetails, emp);
  const workHoursPerDay = targetBranchDetails ? (parseFloat(targetBranchDetails.workHoursPerDay || targetBranchDetails.workHours) || 8) : (parseFloat(emp?.workHoursPerDay) || 8);
  const workDaysPerMonth = targetBranchDetails ? (parseFloat(targetBranchDetails.workDaysPerMonth || targetBranchDetails.workDays) || 26) : (parseFloat(emp?.workDaysPerMonth) || 26);

  const getBranchName = (bId) => {
    if (!bId || bId === 'undefined' || bId === 'null') return emp?.branchName || 'الفرع الرئيسي';
    const b = (branches || orgSettings.branches || state?.branches || []).find((br) => String(br.id) === String(bId));
    return b ? b.name : (String(bId) === String(emp?.branchId) ? (emp?.branchName || 'الفرع الرئيسي') : `فرع ${bId}`);
  };

  const branchNames = selectedBranchId
    ? getBranchName(selectedBranchId)
    : (isMultiBranch
      ? assignedBranches.map(bd => getBranchName(bd.branchId)).join(' + ')
      : (emp?.branchName || 'المركز الرئيسي'));

  const totalHours = summary.hours || 0;
  const totalBreakHours = Math.round((shifts || []).reduce((acc, s) => acc + (parseFloat(s.breakHours) || 0), 0) * 100) / 100;
  const hourlyRate = summary.rate || (parseFloat(baseSalary) || 0);
  const dailyRate = summary.dailyRate || (hourlyRate * workHoursPerDay);
  const baseEarnings = summary.baseEarnings || 0;
  const totalBonus = summary.totalBonus || 0;
  const totalDeduction = summary.totalDeduction || 0;
  const netSalary = summary.netSalary || 0;

  const mgmtAllowance = summary.managementAllowance !== undefined ? summary.managementAllowance : (parseFloat(emp?.managementAllowance) || 0);
  const transAllowance = summary.transportAllowance !== undefined ? summary.transportAllowance : (parseFloat(emp?.transportAllowance) || 0);
  const extAllowance = summary.extraAllowance !== undefined ? summary.extraAllowance : (parseFloat(emp?.extraAllowance) || 0);
  const extTitle = summary.extraAllowanceTitle || emp?.extraAllowanceTitle || 'أجر إضافي';

  const dailyAllowanceAmount = summary.dailyAllowanceAmount !== undefined ? summary.dailyAllowanceAmount : (parseFloat(emp?.dailyAllowanceAmount) || 0);
  const dailyAllowanceTitle = summary.dailyAllowanceTitle || emp?.dailyAllowanceTitle || 'بدل يومي';
  const attendedDaysCount = summary.attendedDaysCount !== undefined ? summary.attendedDaysCount : 0;
  const dailyAllowanceTotal = summary.dailyAllowanceTotal !== undefined ? summary.dailyAllowanceTotal : (attendedDaysCount * dailyAllowanceAmount);
  const dailyAllowancesBreakdown = summary.dailyAllowancesBreakdown || [];

  const totalAllowances = summary.totalAllowances !== undefined ? summary.totalAllowances : (mgmtAllowance + transAllowance + extAllowance + dailyAllowanceTotal);

  // 1. Allowances breakdown
  const allowanceItems = [];
  if (mgmtAllowance > 0) {
    allowanceItems.push({
      id: 'allowance_mgmt',
      date: `${month} (شهري)`,
      typeLabel: '👔 بدل إدارة شهري',
      amount: mgmtAllowance,
      isPositive: true,
      details: `بدل إدارة معتمد لشغل وظيفة (${emp?.jobTitle || 'موظف'})`,
      color: '#15803d'
    });
  }
  if (transAllowance > 0) {
    allowanceItems.push({
      id: 'allowance_trans',
      date: `${month} (شهري)`,
      typeLabel: '🚗 بدل مواصلات شهري',
      amount: transAllowance,
      isPositive: true,
      details: 'بدل انتقال ومواصلات شهري ثابت',
      color: '#15803d'
    });
  }
  const extraAllowancesList = summary.extraAllowances || emp?.extraAllowances || [];
  if (Array.isArray(extraAllowancesList) && extraAllowancesList.length > 0) {
    extraAllowancesList.forEach((ea, idx) => {
      if ((parseFloat(ea.amount) || 0) > 0) {
        const branchTag = ea.branchName ? ` (فرع: ${ea.branchName})` : '';
        allowanceItems.push({
          id: `allowance_extra_${ea.id || idx}`,
          date: `${month} (شهري)`,
          typeLabel: `🏷️ ${ea.title || 'أجر إضافي'}${branchTag}`,
          amount: parseFloat(ea.amount) || 0,
          isPositive: true,
          details: `أجر وبدل إضافي مخصص من قبل الإدارة${branchTag}`,
          color: '#15803d'
        });
      }
    });
  } else if (extAllowance > 0) {
    allowanceItems.push({
      id: 'allowance_extra',
      date: `${month} (شهري)`,
      typeLabel: `🏷️ ${extTitle}`,
      amount: extAllowance,
      isPositive: true,
      details: 'أجر وبدل إضافي مخصص من قبل الإدارة',
      color: '#15803d'
    });
  }

  // Daily attendance allowance items (بدل الحضور اليومي المرتبط ببصمة الدخول)
  if (Array.isArray(dailyAllowancesBreakdown) && dailyAllowancesBreakdown.length > 0) {
    dailyAllowancesBreakdown.forEach((da, idx) => {
      if (da.totalAmount > 0 || (da.dailyRate > 0 && attendedDaysCount > 0)) {
        const branchTag = da.branchName ? ` (${da.branchName})` : '';
        allowanceItems.push({
          id: `allowance_daily_${da.id || idx}`,
          date: `${da.attendedDaysCount ?? attendedDaysCount} يوم حضور`,
          typeLabel: `📅 ${da.title || 'بدل يومي'}${branchTag}`,
          amount: da.totalAmount,
          isPositive: true,
          details: `احتساب بالحضور الفعلي${branchTag}: (${da.attendedDaysCount} يوم حضور بالبصمة × ${da.dailyRate} ج.م)`,
          color: '#059669'
        });
      }
    });
  } else if (dailyAllowanceTotal > 0 || (dailyAllowanceAmount > 0 && attendedDaysCount > 0)) {
    allowanceItems.push({
      id: 'allowance_daily_default',
      date: `${attendedDaysCount} يوم حضور`,
      typeLabel: `📅 ${dailyAllowanceTitle}`,
      amount: dailyAllowanceTotal,
      isPositive: true,
      details: `احتساب بالحضور الفعلي: (${attendedDaysCount} يوم حضور بالبصمة × ${dailyAllowanceAmount} ج.م)`,
      color: '#059669'
    });
  }

  // 🔀 بدل الانتداب التشغيلي المعتمد لفرع الانتداب
  const secAllowanceAmt = summary.totalSecondmentAllowance || summary.secondmentAllowance || 0;
  if (secAllowanceAmt > 0) {
    allowanceItems.push({
      id: 'allowance_secondment',
      date: `${month} (فترة انتداب)`,
      typeLabel: '🔄 بدل انتداب تشغيلي',
      amount: secAllowanceAmt,
      isPositive: true,
      details: 'بدل انتداب وتكليف بالعمل بفرع مستضيف',
      color: '#0284c7'
    });
  }

  // 2. Adjustments (Bonuses and Penalties)
  const manualItems = (adjustments || [])
    .filter((a) => !String(a.id).startsWith('adj_loan_') && !String(a.description || a.notes || a.reason || '').includes('خصم سلفة'))
    .map((a) => ({
      id: a.id,
      date: a.date || month,
      typeLabel: a.type === 'bonus' ? '➕ مكافأة / حافز تميز' : '➖ خصم / جزاء إداري',
      amount: parseFloat(a.amount) || 0,
      isPositive: a.type === 'bonus',
      details: a.reason || a.details || a.description || '—',
      color: a.type === 'bonus' ? '#16a34a' : '#dc2626'
    }));

  // 3. Late Incidents (التأخيرات)
  const isFlexibleEmp = Boolean(emp?.noMonthlySchedule);
  const isIncidentEliminated = (inc) => {
    if (!inc) return true;
    if (inc.waived === true || inc.isCancelled === true || inc.status === 'cancelled') return true;
    if (inc.actionType === 'grace' || inc.status === 'approved_permission_exempt') return true;
    if (inc.objection?.status === 'approved') return true;
    if (parseFloat(inc.deductionMinutes) <= 0 && parseFloat(inc.penaltyAmount) <= 0) return true;
    const hasApprovedObjection = (state?.requests || []).some(
      (r) =>
        (r.type === 'penalty_objection' || r.type === 'objection') &&
        (r.status === 'approved' || r.adminApproved) &&
        (r.penaltyId === inc.id || r.id === `obj_inc_${inc.id}` || (String(r.employeeId) === String(emp?.id) && r.date === inc.date))
    );
    if (hasApprovedObjection) return true;
    return false;
  };

  const empLateIncidents = isFlexibleEmp ? [] : (Array.isArray(summary?.lateIncidentsList)
    ? summary.lateIncidentsList.filter(
      (inc) =>
        inc &&
        !isIncidentEliminated(inc) &&
        (!selectedBranchId || String(inc.branchId) === String(selectedBranchId))
    )
    : (state?.lateIncidents || []).filter(
      (inc) =>
        inc &&
        String(inc.employeeId) === String(emp?.id) &&
        !isIncidentEliminated(inc) &&
        (!selectedBranchId || String(inc.branchId) === String(selectedBranchId)) &&
        (effectiveStartCutoff && effectiveEndCutoff ? (inc.date >= effectiveStartCutoff && inc.date <= effectiveEndCutoff) : inc.date?.startsWith(month))
    ));

  const latePenaltyItems = empLateIncidents.map((inc) => {
    const penaltyVal = (parseFloat(inc.penaltyAmount) || 0) > 0 ? parseFloat(inc.penaltyAmount) : ((parseFloat(inc.deductionMinutes) || 0) * (dailyRate / (workHoursPerDay * 60)));
    return {
      id: inc.id,
      date: inc.date,
      scheduledStartTime: inc.scheduledStartTime || '—',
      actualPunchInTime: inc.actualPunchInTime || '—',
      lateMinutes: inc.lateMinutes || 0,
      tierName: inc.tierName || 'فئة عامة',
      occurrenceNumber: inc.occurrenceNumber || 1,
      actionLabel: inc.actionLabel || 'خصم لائحي',
      deductionMinutes: inc.deductionMinutes || 0,
      amount: Math.round(penaltyVal * 100) / 100
    };
  });

  // 4. Loans & Credit Medicine (السلف ومشتريات الأدوية عبر المحرك المركزي الموحد)
  const loansCalc = computeEmployeeLoanDeductionsForPeriod(
    emp?.id,
    month,
    state,
    selectedBranchId || null
  );
  const empLoans = summary.loansBreakdown || loansCalc.items || [];
  const deferredLoans = summary.deferredLoansBreakdown || loansCalc.deferredItems || [];

  const isVariableSchedule = Boolean(emp?.noMonthlySchedule);
  const isFixedSalaryMode = summary?.wageMode === 'fixed_salary' || summary?.wageMode === 'mixed';

  // 5. Absence deductions (الغياب)
  const absenceDaysCount = (isVariableSchedule && !isFixedSalaryMode) ? 0 : (summary.absenceDaysCount || 0);
  const absenceDeductionTotal = (isVariableSchedule && !isFixedSalaryMode) ? 0 : (summary.absenceDeduction || 0);
  const absenceItem = (!(isVariableSchedule && !isFixedSalaryMode) && absenceDaysCount > 0) ? [{
    id: 'absence_summary',
    date: `${month} (غيابات الشهر)`,
    typeLabel: '🚫 غياب بدون إذن رسمي',
    amount: absenceDeductionTotal,
    isPositive: false,
    details: absenceDeductionTotal > 0
      ? `خصم عدد (${absenceDaysCount}) يوم غياب بدون إذن عن الورديات بسعر اليوم (${fmt(dailyRate)} ج.م)`
      : `عدد (${absenceDaysCount}) يوم غياب بدون إذن عن الورديات (غير مدفوع - 0 س)`,
    color: '#b91c1c'
  }] : [];

  // 6. Leaves and Rest Days (سجل أيام الإجازات والراحات المأخوذة بالشهر) - تجريد دقيق يمنع التكرار
  const cycleFilterFn = (d) => {
    if (!d) return false;
    const dStr = String(d).slice(0, 10);
    if (effectiveStartCutoff && effectiveEndCutoff) {
      return dStr >= effectiveStartCutoff && dStr <= effectiveEndCutoff;
    }
    return dStr.startsWith(month);
  };

  const doesLeaveApplyToBranch = (l, targetBId) => {
    if (!l) return false;
    if (targetBId && Array.isArray(l.cancelledBranchIds) && l.cancelledBranchIds.some((cb) => isBranchMatch(cb, { id: targetBId, branchId: targetBId }))) {
      return false;
    }
    if (!targetBId) return true;
    const isExplicitAll = !l.isSingleBranchOnly && l.leaveScope !== 'branch_only' && (!l.branchId || l.branchId === 'all' || l.leaveScope === 'all_branches');
    if (isExplicitAll) return true;
    return isBranchMatch(l.branchId, { id: targetBId, branchId: targetBId, name: l.branchName });
  };
  const rawEmpApprovedLeaves = getEmployeeApprovedLeaves(emp, state, cycleFilterFn);
  const empApprovedLeaves = selectedBranchId
    ? rawEmpApprovedLeaves.filter((l) => doesLeaveApplyToBranch(l, selectedBranchId))
    : rawEmpApprovedLeaves;

  // Generate date list for cycle
  const cycleDates = [];
  if (effectiveStartCutoff && effectiveEndCutoff) {
    let cur = new Date(effectiveStartCutoff);
    const endD = new Date(effectiveEndCutoff);
    if (!isNaN(cur) && !isNaN(endD) && cur <= endD) {
      while (cur <= endD) {
        const cy = cur.getFullYear();
        const cm = cur.getMonth() + 1;
        const cd = cur.getDate();
        cycleDates.push(`${cy}-${String(cm).padStart(2, '0')}-${String(cd).padStart(2, '0')}`);
        cur.setDate(cur.getDate() + 1);
      }
    }
  }

  // 1. Build unified chronological rows & rest-day tracking from the central timeline engine
  const shiftDatesSet = new Set((shifts || []).map(s => s.date));
  const leaveDatesSet = new Set();
  const allBranchLeaveDatesSet = new Set();
  const leaveRecordsByDate = new Map();

  empApprovedLeaves.forEach(l => {
    const lStart = l.startDate || l.date;
    const lEnd = l.endDate || l.date || lStart;
    if (lStart && lEnd) {
      const isExplicitAll = !l.isSingleBranchOnly && l.leaveScope !== 'branch_only' && (!l.branchId || l.branchId === 'all' || l.leaveScope === 'all_branches');
      let cur = new Date(lStart);
      const endD = new Date(lEnd);
      while (cur <= endD) {
        const cy = cur.getFullYear();
        const cm = cur.getMonth() + 1;
        const cd = cur.getDate();
        const ds = `${cy}-${String(cm).padStart(2, '0')}-${String(cd).padStart(2, '0')}`;
        leaveDatesSet.add(ds);
        if (isExplicitAll) allBranchLeaveDatesSet.add(ds);
        if (!leaveRecordsByDate.has(ds)) leaveRecordsByDate.set(ds, []);
        leaveRecordsByDate.get(ds).push(l);
        cur.setDate(cur.getDate() + 1);
      }
    }
  });

  const timelineResult = buildEmployeeMonthTimeline({
    emp,
    month,
    state,
    startCutoff,
    endCutoff,
    selectedBranchId: (selectedBranchId === 'all' || !selectedBranchId) ? null : selectedBranchId,
    hourlyRate,
    dailyRate
  });

  const restTimelineRows = [];
  const noShiftTimelineRows = [];
  const restWorkDatesSet = new Set();
  const noShiftWorkDatesSet = new Set();

  const unifiedTableRows = timelineResult.rows.map((row) => {
    if (row.type === 'rest') {
      restTimelineRows.push(row);
    } else if (row.type === 'no_shift') {
      noShiftTimelineRows.push(row);
    } else if (row.type === 'shift' && row.date) {
      if (row.isRestDayWork) restWorkDatesSet.add(row.date);
      if (row.isNoShiftDayWork) noShiftWorkDatesSet.add(row.date);
    }

    let otBadgeHtml = '';
    if (row.isOtApproved && row.otHours > 0) {
      otBadgeHtml = `<span style="background: #f0fdf4; color: #16a34a; border: 1px solid #86efac; padding: 1px 5px; border-radius: 4px; font-weight: bold; font-size: 8px; display: inline-block; margin-top: 2px;">✅ إضافي معتمد (+${row.otHours.toFixed(2)} س)</span>`;
    } else if (row.otStatus === 'rejected') {
      otBadgeHtml = `<span style="background: #fef2f2; color: #dc2626; border: 1px solid #fca5a5; padding: 1px 5px; border-radius: 4px; font-weight: bold; font-size: 8px; display: inline-block; margin-top: 2px;">❌ إضافي مرفوض ${row.rejectedOtHours > 0 ? `(${row.rejectedOtHours.toFixed(2)} س)` : ''}</span>`;
    } else if (row.otStatus === 'pending' && row.otHours > 0) {
      otBadgeHtml = `<span style="background: #fffbeb; color: #b45309; border: 1px solid #fde68a; padding: 1px 5px; border-radius: 4px; font-weight: bold; font-size: 8px; display: inline-block; margin-top: 2px;">⏳ إضافي قيد الاعتماد (+${row.otHours.toFixed(2)} س)</span>`;
    }

    let restWorkBadgeHtml = '';
    if (row.isRestDayWork) {
      restWorkBadgeHtml = `<span style="background: #e0f2fe; color: #0369a1; border: 1px solid #bae6fd; padding: 1px 5px; border-radius: 4px; font-weight: bold; font-size: 8px; display: inline-block; margin-top: 2px;">🛋️ عمل في يوم راحة أسبوعية</span>`;
    }

    let noShiftWorkBadgeHtml = '';
    if (row.isNoShiftDayWork) {
      noShiftWorkBadgeHtml = `<span style="background: #fef3c7; color: #b45309; border: 1px solid #fcd34d; padding: 1px 5px; border-radius: 4px; font-weight: bold; font-size: 8px; display: inline-block; margin-top: 2px;">⚠️ حضور في يوم بدون وردية</span>`;
    }

    let badge = '';
    if (row.type === 'shift') {
      if (row.isRejectedPhoto) {
        badge = '<span style="background: #fee2e2; color: #dc2626; border: 1px solid #fca5a5; padding: 2px 6px; border-radius: 4px; font-weight: bold; font-size: 8.5px; display: inline-block;">❌ تم رفض بصمة هذا اليوم بسبب رفض الصورة</span>';
      } else if (row.isSwapped) {
        badge = `<span style="background: #fef3c7; color: #b45309; padding: 2px 6px; border-radius: 4px; font-weight: bold; font-size: 8.5px; display: inline-block;">🔄 وردية متبدلة ${row.swappedWithName ? `(بديل عن ${row.swappedWithName})` : ''}</span>`;
      }
      if (row.isSecondment) {
        const secBadge = `<span style="background: #eff6ff; color: #1d4ed8; border: 1px solid #bfdbfe; padding: 2px 6px; border-radius: 4px; font-weight: bold; font-size: 8.5px; display: inline-block;">🔄 وردية انتداب (${row.targetBranchName || row.branchName || 'فرع الانتداب'})</span>`;
        badge = badge ? `${badge}<br/>${secBadge}` : secBadge;
      }
      if (row.hoursDeficitStatus === 'rejected') {
        const defRejBadge = `<span style="background: #fef2f2; color: #dc2626; border: 1px solid #fca5a5; padding: 2px 6px; border-radius: 4px; font-weight: bold; font-size: 8px; display: inline-block; margin-top: 2px;">⚠️ ${FIXED_HOURS_DEFICIT_REJECTION_TEXT}</span>`;
        badge = badge ? `${badge}<br/>${defRejBadge}` : defRejBadge;
      } else if (row.hoursDeficitStatus === 'pending') {
        const defPendBadge = `<span style="background: #fffbeb; color: #b45309; border: 1px solid #fde68a; padding: 2px 6px; border-radius: 4px; font-weight: bold; font-size: 8px; display: inline-block; margin-top: 2px;">⏳ ${row.hoursDeficitReason || 'بانتظار موافقة الإدارة العليا على ساعات اليوم'}</span>`;
        badge = badge ? `${badge}<br/>${defPendBadge}` : defPendBadge;
      } else if (row.hoursDeficitStatus === 'approved') {
        const defAppBadge = `<span style="background: #f0fdf4; color: #15803d; border: 1px solid #86efac; padding: 2px 6px; border-radius: 4px; font-weight: bold; font-size: 8px; display: inline-block; margin-top: 2px;">✅ حضور معتمد (تجاوز نقص الساعات)</span>`;
        badge = badge ? `${badge}<br/>${defAppBadge}` : defAppBadge;
      }
      if (restWorkBadgeHtml) {
        badge = badge ? `${badge}<br/>${restWorkBadgeHtml}` : restWorkBadgeHtml;
      }
      if (noShiftWorkBadgeHtml) {
        badge = badge ? `${badge}<br/>${noShiftWorkBadgeHtml}` : noShiftWorkBadgeHtml;
      }
      if (otBadgeHtml) {
        badge = badge ? `${badge}<br/>${otBadgeHtml}` : otBadgeHtml;
      }
    } else if (row.type === 'full_salary_day') {
      badge = `<span style="background: #dcfce7; color: #15803d; border: 1px solid #86efac; padding: 2px 6px; border-radius: 4px; font-weight: bold; font-size: 8.5px;">✅ يوم محسوب بالراتب الثابت الكامل</span>`;
    } else if (row.type === 'out_of_contract') {
      badge = `<span style="background: #f1f5f9; color: #64748b; border: 1px solid #cbd5e1; padding: 2px 6px; border-radius: 4px; font-weight: bold; font-size: 8.5px;">🔒 خارج التعاقد</span>`;
    } else if (row.type === 'no_shift') {
      badge = `<span style="background: #f1f5f9; color: #334155; border: 1px solid #cbd5e1; padding: 2px 6px; border-radius: 4px; font-weight: bold; font-size: 8.5px;">⏸️ ليس له وردية</span>`;
    } else if (row.type === 'rest') {
      badge = row.isSwapped
        ? `<span style="background: #fef3c7; color: #b45309; padding: 2px 6px; border-radius: 4px; font-weight: bold; font-size: 8.5px;">🔄 راحة متبدلة مع ${row.swappedWithName || 'الزميل'}</span>`
        : `<span style="background: #e0f2fe; color: #0369a1; padding: 2px 6px; border-radius: 4px; font-weight: bold; font-size: 8.5px;">🛋️ راحة أسبوعية</span>`;
    } else if (row.type === 'leave') {
      badge = row.isUnpaid
        ? '<span style="background: #f1f5f9; color: #475569; border: 1px solid #cbd5e1; padding: 2px 6px; border-radius: 4px; font-weight: bold; font-size: 8.5px;">⚪ إجازة بدون أجر</span>'
        : (row.leaveType === 'sick'
          ? `<span style="background: #fef3c7; color: #92400e; padding: 2px 6px; border-radius: 4px; font-weight: bold; font-size: 8.5px;">🤒 إجازة مرضية</span>`
          : (row.leaveType === 'weekly_rest'
            ? `<span style="background: #e0f2fe; color: #0369a1; padding: 2px 6px; border-radius: 4px; font-weight: bold; font-size: 8.5px;">🛋️ راحة أسبوعية معتمدة</span>`
            : `<span style="background: #dcfce7; color: #15803d; padding: 2px 6px; border-radius: 4px; font-weight: bold; font-size: 8.5px;">🌴 إجازة سنوية</span>`));
    } else if (row.type === 'pre_hire') {
      badge = `<span style="background: #f1f5f9; color: #64748b; border: 1px solid #cbd5e1; padding: 2px 6px; border-radius: 4px; font-weight: bold; font-size: 8.5px;">🔒 خارج العمل</span>`;
    } else if (row.type === 'other_branch') {
      badge = `<span style="background: #fef3c7; color: #92400e; border: 1px solid #fde68a; padding: 2px 6px; border-radius: 4px; font-weight: bold; font-size: 8.5px;">🏢 مجدول بفرع آخر</span>`;
    } else if (row.type === 'absence') {
      badge = `<span style="background: #fee2e2; color: #991b1b; border: 1px solid #fca5a5; padding: 2px 6px; border-radius: 4px; font-weight: bold; font-size: 8.5px;">🚫 غياب بدون إذن</span>`;
    } else {
      badge = `<span style="background: #f8fafc; color: #64748b; border: 1px solid #e2e8f0; padding: 2px 6px; border-radius: 4px; font-size: 8.5px;">⏳ يوم متبقي بالدورة</span>`;
    }

    return {
      ...row,
      badge
    };
  });

  // 3. Absence days (أيام الغياب غير المبرر عن الورديات المجدولة - للأيام المنقضية فقط)
  // لا تنطبق على الموظفين ذوي طبيعة العمل المتغيرة أو المنطق الأول للراتب الثابت أو أيام الفروع الثابتة
  const absenceDayItems = [];
  if (!isVariableSchedule || isFixedSalaryMode) {
    const today = getRealTodayStr();
    const hireDate = selectedBranchId
      ? resolveEffectiveBranchHireDate(emp, selectedBranchId)
      : (emp?.hireDate || emp?.hiring_date || emp?.contractStartDate);
    const isPureFixedMode = summary?.wageMode === 'fixed_salary';
    const fixedBranchIdsSet = new Set(
      Object.values(summary?.perBranch || {})
        .filter((pb) => pb && pb.wageMode === 'fixed_salary')
        .map((pb) => String(pb.branchId))
    );
    const hourlyBranchIdsSet = new Set(
      Object.values(summary?.perBranch || {})
        .filter((pb) => pb && pb.wageMode !== 'fixed_salary')
        .map((pb) => String(pb.branchId))
    );
    cycleDates.forEach(dateStr => {
      if (dateStr >= today) return; // لا تحتسب الأيام الحالية أو المستقبلية كغياب
      if (hireDate && dateStr < hireDate) return; // 🛡️ حصانة مطلقة: لا غياب إطلاقاً قبل تاريخ التعيين الرسمي
      if (shiftDatesSet.has(dateStr)) return;
      if (selectedBranchId && leaveDatesSet.has(dateStr)) return;
      if (!selectedBranchId && allBranchLeaveDatesSet.has(dateStr)) return;
      const fixedAbsRow = isFixedSalaryMode ? summary?.fixedDailyBreakdown?.[dateStr] : null;
      const daySched = getEmployeeDaySchedule(emp.id, dateStr, state, selectedBranchId);
      if (daySched?.isPreHire) return;
      const effDayBranchHire = !selectedBranchId && daySched?.branchId
        ? resolveEffectiveBranchHireDate(emp, daySched.branchId)
        : '';
      if (effDayBranchHire && dateStr < effDayBranchHire) return;
      const daySchedBranchId = String(daySched?.branchId || '').trim();
      const schedBranchIds = Array.isArray(daySched?.shifts) && daySched.shifts.length > 0
        ? daySched.shifts.map((s) => String(s?.branchId || '').trim()).filter(Boolean)
        : (daySchedBranchId ? [daySchedBranchId] : []);
      const dateLeaves = leaveRecordsByDate.get(dateStr) || [];
      const isDateLeaveExcusedForBranch = (bId) => dateLeaves.some((l) => doesLeaveApplyToBranch(l, bId));
      if (!selectedBranchId && schedBranchIds.length > 0 && schedBranchIds.every((bId) => isDateLeaveExcusedForBranch(bId)) && !fixedAbsRow) return;
      const hasHourlyScheduledShift = schedBranchIds.some((bId) => hourlyBranchIdsSet.has(bId) && !isDateLeaveExcusedForBranch(bId));
      const hasOnlyFixedScheduledShifts = schedBranchIds.length > 0 && schedBranchIds.every((bId) => fixedBranchIdsSet.has(bId));
      const isFixedBranchDay = Boolean(isPureFixedMode || (hasOnlyFixedScheduledShifts && !hasHourlyScheduledShift));
      const isFixedAbsent = Boolean(fixedAbsRow && (fixedAbsRow.status === 'absent' || fixedAbsRow.absenceDeduction > 0));
      const isRegularAbsent = Boolean(
        !isVariableSchedule &&
        !isFixedBranchDay &&
        daySched &&
        daySched.type !== 'off' &&
        !daySched.isOff &&
        daySched.type !== 'no_shift' &&
        !daySched.isNoShift &&
        !daySched.isOtherBranchShift
      );
      if (isFixedAbsent || isRegularAbsent) {
        const shiftBranch = daySched?.branchId ? getBranchName(daySched.branchId) : '';
        const shiftTime = (daySched?.start && daySched?.end) ? `${daySched.start} - ${daySched.end}` : 'وردية كاملة';
        const isDayFixedAbs = Boolean(isFixedAbsent || summary?.wageMode === 'fixed_salary');
        const rowDed = isDayFixedAbs ? (fixedAbsRow?.absenceDeduction || dailyRate) : (summary?.wageMode === 'mixed' ? 0 : dailyRate);
        absenceDayItems.push({
          id: `abs_${dateStr}`,
          date: dateStr,
          dateRangeLabel: `${arabicWeekday(dateStr)} ${dateStr}`,
          dayName: arabicWeekday(dateStr),
          scheduledShift: `${shiftTime}${daySched?.isSwapped ? ` (بديل عن ${daySched.swappedWithName || 'الزميل'})` : ''}${shiftBranch ? ` (${shiftBranch})` : ''}`,
          deductionAmt: rowDed,
          effectLabel: rowDed > 0 ? `🔴 مخصوم (-${fmt(rowDed)} ج.م)` : 'غير مدفوع (0 س / 0.00 ج.م)',
          effectColor: '#dc2626',
          reason: daySched?.isSwapped ? `غياب عن وردية متبدلة معتمدة لتغطية ${daySched.swappedWithName || 'الزميل'}` : 'غياب بدون إذن رسمي / عدم تسجيل بصمة حضور أو تقديم طلب إجازة'
        });
      }
    });
  }

  const totalAbsenceDaysCount = (isVariableSchedule && !isFixedSalaryMode) ? 0 : (summary.absenceDaysCount !== undefined ? summary.absenceDaysCount : absenceDayItems.length);
  const totalAbsenceDeductionAmt = (isVariableSchedule && !isFixedSalaryMode) ? 0 : (summary.absenceDeduction !== undefined ? summary.absenceDeduction : Math.round(totalAbsenceDaysCount * dailyRate * 100) / 100);

  if ((!isVariableSchedule || isFixedSalaryMode) && absenceDayItems.length === 0 && totalAbsenceDaysCount > 0) {
    for (let i = 0; i < totalAbsenceDaysCount; i++) {
      const perDayDed = totalAbsenceDeductionAmt > 0 && totalAbsenceDaysCount > 0
        ? Math.round((totalAbsenceDeductionAmt / totalAbsenceDaysCount) * 100) / 100
        : dailyRate;
      absenceDayItems.push({
        id: `abs_sum_${i + 1}`,
        date: `${month}`,
        dateRangeLabel: `يوم غياب مسجل بالشهر (#${i + 1})`,
        dayName: 'غياب',
        scheduledShift: 'وردية عمل مجدولة',
        deductionAmt: perDayDed,
        effectLabel: `🔴 مخصوم (-${fmt(perDayDed)} ج.م)`,
        effectColor: '#dc2626',
        reason: 'غياب بدون إذن رسمي مسجل في نظام المرتبات'
      });
    }
  }

  const fixedDisplay = buildFixedPayslipDisplayData(summary, { rows: unifiedTableRows }, emp);
  const salaryCardsModel = buildSalaryPreviewCardsModel(summary, emp, branches, month);
  const wageMeta = fixedDisplay.wageMeta;
  const tieredLateDisplay = resolveTieredLateDisplayTotals(summary, latePenaltyItems);

  // Request 24: Remove loans and unpaid leaves from generalFinancialItems (except explicit fixed_salary deductions)
  const generalFinancialItems = [...allowanceItems, ...manualItems, ...absenceItem, ...fixedDisplay.fixedDeductionItems];
  const isCompact = printFitMode === 'single_page';

  return `
    <div style="width: 100%; max-width: 800px; margin: 0 auto; background: #fff; font-family: 'Cairo', 'Tajawal', sans-serif; line-height: 1.4; color: #0f172a; font-size: ${isCompact ? '10.5px' : '11.5px'};">
      
      <!-- Header -->
      <div style="border-bottom: 2.5px double #0f766e; padding-bottom: 6px; margin-bottom: 8px; display: flex; justify-content: space-between; align-items: center;">
        <div style="text-align: right; display: flex; align-items: center; gap: 8px;">
          ${orgSettings.logoUrl ? `<img src="${orgSettings.logoUrl}" alt="Logo" style="max-height: 44px; max-width: 110px; object-fit: contain;" />` : `<span style="font-size: 22px;">🏥</span>`}
          <div>
            <h2 style="margin: 0; color: #0f766e; font-size: 16px; font-weight: 800;">${orgName}</h2>
            <span style="font-size: 11px; color: #475569; font-weight: 600;">${gmName}</span>
          </div>
        </div>
        <div style="text-align: center;">
          <div style="background: #f0fdf4; border: 2px solid #0f766e; padding: 3px 14px; border-radius: 6px;">
            <h3 style="margin: 0; color: #0f766e; font-size: 13.5px; font-weight: 800;">كشف مرتب وبصمات شهر ${fullMonthLabel}</h3>
          </div>
          <span style="font-size: 10px; color: #0f766e; font-weight: bold; margin-top: 2px; display: block;">
            الفترة: من ${startCutoff} إلى ${endCutoff}
          </span>
        </div>
        <div style="text-align: left; font-size: 10px; color: #475569;">
          <div>تاريخ الطباعة: <strong>${printDate}</strong></div>
          <div>كود الموظف: <strong>${emp?.code || '—'}</strong></div>
        </div>
      </div>

      <!-- Employee Info Box -->
      <div style="background: #f8fafc; border: 1px solid #cbd5e1; border-radius: 6px; padding: 6px 12px; margin-bottom: 8px;">
        <div style="display: grid; grid-template-columns: repeat(4, 1fr); gap: 4px; font-size: 10.5px;">
          <div>اسم الموظف: <strong style="color: #0f766e; font-size: 11.5px;">${emp?.name}</strong></div>
          <div>المسمى الوظيفي: <strong>${emp?.jobTitle || '—'}</strong></div>
          <div>الفرع / الفروع: <strong>${branchNames}</strong></div>
          <div>رقم الهاتف: <strong>${emp?.phone || '—'}</strong></div>
          <div style="grid-column: 1 / -1; margin-top: 2px; display: flex; align-items: center; gap: 5px; flex-wrap: wrap;">
            <span>نظام الأجر المعتمد:</span> <span style="background: ${wageMeta.bg}; color: ${wageMeta.text}; border: 1px solid ${wageMeta.border}; padding: 1px 7px; border-radius: 5px; font-weight: 800; font-size: 10px;">${wageMeta.label}</span>
            ${salaryCardsModel.fixedBranches.map((fb) => `<span style="background: ${fb.wageMeta.bg}; color: ${fb.wageMeta.text}; border: 1px solid ${fb.wageMeta.border}; padding: 1px 7px; border-radius: 5px; font-weight: 700; font-size: 9.5px;">💼 ${fb.branchName}: ${fmt(fb.contractualMonthlySalary)} ج.م (${fb.wageMeta.shortLabel})</span>`).join('')}
          </div>
        </div>
      </div>

      <!-- Calculation & Earnings Section (Single Branch or Multi-Branch Breakdown) -->
      ${showPerBranchBreakdown ? `
        <!-- Multi-Branch Full Breakdown -->
        <div style="margin-bottom: 8px; page-break-inside: avoid; break-inside: avoid;">
          <div style="background: #0f766e; color: #fff; padding: 4px 10px; border-radius: 6px 6px 0 0; font-weight: 800; font-size: 11px; display: flex; justify-content: space-between; align-items: center;">
            <span>🏢 تفاصيل احتساب الأجر وسعر الساعة وساعات العمل لكل فرع على حدة (${assignedBranches.length} فروع):</span>
            <span style="font-size: 9.5px; background: rgba(255,255,255,0.2); padding: 1px 6px; border-radius: 4px;">موظف متعدد الفروع</span>
          </div>
          
          <div style="border: 1.5px solid #0f766e; border-top: none; padding: 6px; background: #f8fafc; display: grid; grid-template-columns: repeat(${assignedBranches.length > 2 ? '3' : '2'}, 1fr); gap: 6px;">
            ${assignedBranches.map((bd, idx) => {
    const bId = bd.branchId;
    const bName = getBranchName(bId);
    const bSum = findBranchSummaryEntry(summary.perBranch, bId) || {};
    const { salary: bSalary, inheritedPrimarySalary: bInherited } = resolveEffectiveBranchSalary(bd, emp);
    const bWorkHours = parseFloat(bd.workHours || bd.workHoursPerDay) || (parseFloat(emp?.workHoursPerDay) || 8);
    const bWorkDays = parseFloat(bd.workDays || bd.workDaysPerMonth) || (parseFloat(emp?.workDaysPerMonth) || 26);
    const fallbackRates = calculateRatesAndSalaries({
      salaryInput: bSalary,
      workHoursPerDay: bWorkHours,
      workDaysPerMonth: bWorkDays,
      breakHours: bd.breakHours || 0
    });
    const bDailyRate = bSum.dailyRate || fallbackRates.dailyRate || (bWorkDays > 0 ? (bSalary * bWorkHours) / bWorkDays : 0);
    const bHourlyRate = bSum.rate || bSum.hourlyRate || fallbackRates.hourlyRate || (bWorkHours > 0 ? bDailyRate / bWorkHours : bSalary);
    const bHours = bSum.hours || 0;
    const bWorkedHours = bSum.actualWorkedHours !== undefined ? bSum.actualWorkedHours : Math.max(0, bHours - (bSum.paidLeaveHours || 0));
    const bPaidLeaveDays = bSum.paidLeaveDaysCount || 0;
    const bPaidLeaveHours = bSum.paidLeaveHours || 0;
    const bPaidLeaveEarn = bSum.paidLeaveEarnings || 0;
    const bUnpaidLeaveDays = bSum.unpaidLeaveDaysCount || 0;
    const bUnpaidLeaveDed = bSum.unpaidLeaveDeduction || 0;
    const bBaseEarn = bSum.baseEarnings !== undefined ? bSum.baseEarnings : (bHours * bHourlyRate);
    const bNetBaseEarn = bSum.netBaseEarnings !== undefined ? bSum.netBaseEarnings : Math.max(0, bBaseEarn - bUnpaidLeaveDed);
    const bPaidWorkDays = bSum.paidWorkDaysCount ?? bSum.accomplishedWorkDaysCount ?? 0;
    const bOtHours = bSum.approvedOtHours ?? bSum.approvedOvertimeHours ?? 0;
    const bOtEarn = bSum.otEarnings ?? bSum.overtimeEarnings ?? 0;
    const bWageMeta = getWageModeDisplayMeta(bSum?.wageMode ? bSum : null, bd);
    const bHireDate = bSum.hireDate || bd.hireDate || '';

    return `
                <div style="border: 1.5px solid #bbf7d0; border-radius: 6px; overflow: hidden; background: #ffffff; box-shadow: 0 1px 2px rgba(0,0,0,0.02);">
                  <div style="background: #f0fdf4; padding: 4px 8px; color: #047857; font-weight: 800; font-size: 10.5px; border-bottom: 1.5px solid #bbf7d0; display: flex; justify-content: space-between; align-items: center; gap: 4px;">
                    <span>📍 ${bName}</span>
                    <span style="font-size: 8px; background: ${bWageMeta.bg}; color: ${bWageMeta.text}; border: 1px solid ${bWageMeta.border}; padding: 1px 5px; border-radius: 4px;">${bWageMeta.shortLabel}</span>
                  </div>
                  <div style="padding: 5px 8px; display: flex; flex-direction: column; gap: 3px; font-size: 9.5px;">
                    ${bHireDate ? `<div style="display: flex; justify-content: space-between; background: #eff6ff; color: #1d4ed8; padding: 1px 4px; border-radius: 3px; font-size: 8.5px; font-weight: 700;"><span>📅 تاريخ التعيين بالفرع:</span><strong>${bHireDate}</strong></div>` : ''}
                    <div style="display: flex; justify-content: space-between; border-bottom: 1px dotted #cbd5e1; padding-bottom: 2px;">
                      <span>${bWageMeta.isFixed ? '1. الراتب الشهري الثابت:' : '1. سعر الساعة (الإدارة):'}</span>
                      <strong style="direction: ltr;">${fmt(bWageMeta.isFixed ? (bSum.effectiveSalary || bSum.monthlySalary || bSalary) : bSalary)} ج.م ${(bInherited || bSum.inheritedPrimarySalary) ? '<span style="font-size:8px;color:#0284c7;">(موروث)</span>' : ''}</strong>
                    </div>
                    <div style="display: flex; justify-content: space-between; border-bottom: 1px dotted #cbd5e1; padding-bottom: 2px;">
                      <span>2. ساعات اليوم / أيام الشهر:</span>
                      <strong>${bWorkHours} س · ${bWorkDays} يوم</strong>
                    </div>
                    <div style="display: flex; justify-content: space-between; border-bottom: 1px dotted #cbd5e1; padding-bottom: 2px;">
                      <span>${bWageMeta.isFixed ? '3. أجر اليوم المعتمد:' : '3. سعر اليوم:'}</span>
                      <strong style="color: #047857;">${fmt(bDailyRate)} ج.م/يوم</strong>
                    </div>
                    <div style="display: flex; justify-content: space-between; border-bottom: 1px dotted #cbd5e1; padding-bottom: 2px; color: #047857; font-weight: bold;">
                      <span>${bWageMeta.isFixed ? '✅ 4. أجر الساعة الإضافي:' : '✅ 4. سعر الساعة المعتمد:'}</span>
                      <span>${fmt(bHourlyRate)} ج.م/س</span>
                    </div>
                    <div style="display: flex; justify-content: space-between; border-bottom: 1px dotted #cbd5e1; padding-bottom: 2px; color: #1e293b;">
                      <span>${bWageMeta.isFixed ? '5. الأيام / الساعات المسجلة:' : '5. الساعات المسجلة بالفرع:'}</span>
                      <strong style="font-size: 10px;">${bWageMeta.isFixed ? `${bPaidWorkDays}${bSum.accomplishedWorkDaysCount > 0 ? ` يوم من ${bSum.accomplishedWorkDaysCount}` : ' يوم'}${bWageMeta.fixedLogicType === 'fixed_full' && !bSum.completedCycle && bSum.cycleTotalDaysCount ? ` (الدورة: ${bSum.cycleTotalDaysCount})` : ''} (${fmt(bHours)} س)` : `${fmt(bHours)} س`}${bPaidLeaveDays > 0 ? ` <span style="font-size:8px;color:#15803d;">(عمل: ${fmt(bWorkedHours)} + إجازة: ${fmt(bPaidLeaveHours)})</span>` : ''}</strong>
                    </div>
                    ${bPaidLeaveDays > 0 || bUnpaidLeaveDays > 0 ? `
                      <div style="display: flex; justify-content: space-between; border-bottom: 1px dotted #cbd5e1; padding-bottom: 2px; color: ${bUnpaidLeaveDed > 0 ? '#b91c1c' : '#15803d'}; background: ${bUnpaidLeaveDed > 0 ? '#fef2f2' : '#f0fdf4'}; padding: 1px 4px; border-radius: 3px; font-weight: bold;">
                        <span>🌴 إجازات بالفرع:</span>
                        <span>${bPaidLeaveDays > 0 ? `${bPaidLeaveDays} مدفوع (+${fmt(bPaidLeaveEarn)} ج.م)` : ''}${bUnpaidLeaveDays > 0 ? `${bPaidLeaveDays > 0 ? ' · ' : ''}${bUnpaidLeaveDays} بدون أجر${bUnpaidLeaveDed > 0 ? ` (-${fmt(bUnpaidLeaveDed)} ج.م)` : ''}` : ''}</span>
                      </div>
                    ` : ''}
                    <div style="display: flex; justify-content: space-between; color: #047857; font-weight: 800; font-size: 10px; ${bOtHours > 0 ? 'border-bottom: 1px dotted #cbd5e1; padding-bottom: 2px;' : ''}">
                      <span>${bUnpaidLeaveDed > 0 ? '6. صافي مستحق الفرع:' : '6. المستحقات بالفرع:'}</span>
                      <span>${fmt(bUnpaidLeaveDed > 0 ? bNetBaseEarn : bBaseEarn)} ج.م</span>
                    </div>
                    ${bOtHours > 0 ? `
                      <div style="display: flex; justify-content: space-between; color: #166534; font-weight: 800; font-size: 9.5px;">
                        <span>⭐ إضافي الفرع (${fmt(bOtHours)} س):</span>
                        <span>+${fmt(bOtEarn)} ج.م</span>
                      </div>
                    ` : ''}
                  </div>
                </div>
              `;
  }).join('')}
          </div>

          <!-- Overall Multi-branch Summary Strip -->
          <div style="background: #f0fdf4; border: 1.5px solid #0f766e; border-top: none; padding: 4px 10px; border-radius: 0 0 6px 6px; display: flex; justify-content: space-between; align-items: center; font-size: 10px; font-weight: 800; color: #047857; flex-wrap: wrap; gap: 6px;">
            <span>إجمالي ساعات العمل بكافة الفروع: <strong style="color: #0f172a;">${fmt(totalHours)} ساعة</strong>${(summary.paidLeaveDaysCount || 0) > 0 ? ` <span style="color:#15803d;font-size:9px;">(منها ${summary.paidLeaveDaysCount} يوم إجازة مدفوعة = ${fmt(summary.paidLeaveHours)} س)</span>` : ''}</span>
            <span>إجمالي المستحقات الأساسية: <strong style="color: #0f172a;">${fmt(baseEarnings)} ج.م</strong></span>
            ${summary.approvedOvertimeHours > 0 ? `<span>إجمالي الإضافي: <strong>+${fmt(summary.overtimeEarnings)} ج.م</strong></span>` : ''}
          </div>
        </div>
      ` : `
        <!-- Single Branch Standard Calculation Boxes -->
        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin-bottom: 8px; direction: rtl;">
          <!-- Right Box: احتساب سعر الساعة وأجر اليوم -->
          <div style="border: 1.5px solid #bbf7d0; border-radius: 8px; overflow: hidden; background: #ffffff; box-shadow: 0 1px 2px rgba(0,0,0,0.02);">
            <div style="background: #f0fdf4; padding: 6px 12px; color: #047857; font-weight: 800; font-size: 11.5px; border-bottom: 1.5px solid #bbf7d0; display: flex; align-items: center; gap: 6px; font-family: 'Cairo', sans-serif;">
              <span>⚙️</span>
              <span>${fixedDisplay.isFixedSalary ? 'معدلات الراتب الثابت الأساسي' : 'احتساب سعر الساعة وأجر اليوم وفق المعادلة المعتمدة'}</span>
            </div>
            <div style="padding: 8px 12px; display: flex; flex-direction: column; gap: 5px; font-size: 10.5px;">
              <div style="display: flex; justify-content: space-between; align-items: center; border-bottom: 1px dotted #cbd5e1; padding-bottom: 4px;">
                <span style="color: #334155;">${fixedDisplay.isFixedSalary ? '1. الراتب الشهري التعاقدي (ثابت)' : '1. سعر الساعة الشهري (المدخل من الإدارة)'}</span>
                <strong style="color: #0f172a; direction: ltr;">${fmt(fixedDisplay.isFixedSalary ? (summary.monthlySalary || baseSalary) : baseSalary)} ج.م ${isTargetInheritedSalary ? '<span style="font-size:8.5px;color:#0284c7;">(موروث)</span>' : ''}</strong>
              </div>
              <div style="display: flex; justify-content: space-between; align-items: center; border-bottom: 1px dotted #cbd5e1; padding-bottom: 4px;">
                <span style="color: #334155;">2. ساعات العمل اليومية المدخلة</span>
                <strong style="color: #0f172a;">${workHoursPerDay} س / يوم</strong>
              </div>
              <div style="display: flex; justify-content: space-between; align-items: center; border-bottom: 1px dotted #cbd5e1; padding-bottom: 4px;">
                <span style="color: #334155;">3. أيام العمل الشهرية المدخلة</span>
                <strong style="color: #0f172a;">${workDaysPerMonth} يوم / شهر</strong>
              </div>
              <div style="display: flex; justify-content: space-between; align-items: center; border-bottom: 1px dotted #cbd5e1; padding-bottom: 4px;">
                <span style="color: #334155;">${fixedDisplay.isFixedSalary ? `4. أجر اليوم = ${fmt(summary.monthlySalary || baseSalary)} ÷ ${workDaysPerMonth}` : `4. سعر اليوم = (${fmt(baseSalary)} × ${workHoursPerDay}) ÷ ${workDaysPerMonth}`}</span>
                <strong style="color: #047857;">${fmt(dailyRate)} ج.م / يوم</strong>
              </div>
              <div style="display: flex; justify-content: space-between; align-items: center; color: #047857; font-weight: 800; font-size: 11px; padding-top: 2px;">
                <span>${fixedDisplay.isFixedSalary ? `✅ 5. أجر الساعة الإضافي = ${fmt(dailyRate)} ÷ ${workHoursPerDay}` : `✅ 5. سعر الساعة اليومي = ${fmt(dailyRate)} ÷ ${workHoursPerDay}`}</span>
                <span>${fmt(hourlyRate)} ج.م / ساعة</span>
              </div>
            </div>
          </div>

          <!-- Left Box: ساعات العمل وأجر اليوم / المستحقات -->
          <div style="border: 1.5px solid #bbf7d0; border-radius: 8px; overflow: hidden; background: #ffffff; display: flex; flex-direction: column; justify-content: space-between; box-shadow: 0 1px 2px rgba(0,0,0,0.02);">
            <div style="background: #f0fdf4; padding: 6px 12px; color: #047857; font-weight: 800; font-size: 11.5px; border-bottom: 1.5px solid #bbf7d0; display: flex; align-items: center; gap: 6px; font-family: 'Cairo', sans-serif;">
              <span>⏱️</span>
              <span>${fixedDisplay.isFixedSalary ? 'أيام الاستحقاق الأساسي والمستحقات' : 'ساعات العمل وأجر اليوم / المستحقات'}</span>
            </div>
            <div style="padding: 10px 12px; display: flex; flex-direction: column; gap: 8px; font-size: 10.5px; flex: 1; justify-content: center;">
              ${fixedDisplay.isFixedSalary ? `
                <div style="display: flex; justify-content: space-between; align-items: center; border-bottom: 1px dotted #cbd5e1; padding-bottom: 6px;">
                  <span style="color: #334155; font-weight: 600;">الأيام المحتسبة بالدورة (${summary.completedCycle ? 'مكتملة' : 'حتى تاريخه'})</span>
                  <strong style="color: #0f172a; font-size: 11px;">${summary.paidWorkDaysCount ?? summary.accomplishedWorkDaysCount ?? 0}${(summary.accomplishedWorkDaysCount || 0) > 0 ? ` يوم من ${summary.accomplishedWorkDaysCount}` : ' يوم'}${summary.fixedLogicType === 'fixed_full' && !summary.completedCycle && (summary.cycleTotalDaysCount || salaryCardsModel?.cycleTotalDaysCount) ? ` (الدورة: ${summary.cycleTotalDaysCount || salaryCardsModel?.cycleTotalDaysCount})` : ''} (${fmt(totalHours)} س)</strong>
                </div>
                <div style="display: flex; justify-content: space-between; align-items: center; color: #047857; font-weight: 800; font-size: 11px; ${summary.approvedOvertimeHours > 0 ? 'border-bottom: 1px dotted #cbd5e1; padding-bottom: 6px;' : ''}">
                  <span>المستحقات الأساسية (${summary.completedCycle ? 'راتب كامل' : (summary.fixedLogicType === 'fixed_full' ? `تناسب تقويمي: ${summary.accomplishedWorkDaysCount || 0} ÷ ${summary.cycleTotalDaysCount || salaryCardsModel?.cycleTotalDaysCount || 30}` : `${summary.accomplishedWorkDaysCount || 0} يوم × ${fmt(dailyRate)}`)})</span>
                  <span style="font-size: 11.5px;">${fmt(baseEarnings)} ج.م</span>
                </div>
              ` : `
                <div style="display: flex; justify-content: space-between; align-items: center; border-bottom: 1px dotted #cbd5e1; padding-bottom: 6px;">
                  <span style="color: #334155; font-weight: 600;">عدد ساعات العمل الأساسية المسجلة</span>
                  <strong style="color: #0f172a; font-size: 11px;">${fmt(totalHours)} ساعة</strong>
                </div>
                <div style="display: flex; justify-content: space-between; align-items: center; color: #047857; font-weight: 800; font-size: 11px; ${summary.approvedOvertimeHours > 0 ? 'border-bottom: 1px dotted #cbd5e1; padding-bottom: 6px;' : ''}">
                  <span>المستحقات الأساسية (${fmt(totalHours)} س × ${fmt(hourlyRate)} ج.م)</span>
                  <span style="font-size: 11.5px;">${fmt(baseEarnings)} ج.م</span>
                </div>
              `}
              ${summary.approvedOvertimeHours > 0 ? `
                <div style="display: flex; justify-content: space-between; align-items: center; color: #166534; font-weight: 800; font-size: 11px;">
                  <span>⭐ أجر الوقت الإضافي (${fmt(summary.approvedOvertimeHours)} س × ${fmt(hourlyRate)} ج.م)</span>
                  <span>+${fmt(summary.overtimeEarnings)} ج.م</span>
                </div>
              ` : ''}
            </div>
          </div>
        </div>
      `}

      <!-- Punches & Shifts Section (Separate Table for Each Branch if Multi-Branch) -->
      ${(showPerBranchBreakdown) ? `
        <!-- Separate Punch Table for Each Branch Individually -->
        <div style="margin-bottom: 8px;">
          <div style="font-weight: 800; color: #0f766e; font-size: 11px; margin-bottom: 4px; display: flex; justify-content: space-between; align-items: center;">
            <span>📋 أولاً: سجلات وبصمات الحضور والإجازات والراحات مفصلة لكل فرع على حدة (${(shifts || []).length} وردية${empApprovedLeaves.length > 0 ? ` + ${empApprovedLeaves.length} إجازة` : ''}${restTimelineRows.length > 0 ? ` + ${restTimelineRows.length} راحة أسبوعية` : ''}${noShiftTimelineRows.length > 0 ? ` + ${noShiftTimelineRows.length} بدون وردية` : ''}):</span>
            <span style="font-size: 9.5px; color: #0f766e; font-weight: bold;">إجمالي كافة الفروع: ${fmt(totalHours)} س | ${fmt(baseEarnings)} ج.م</span>
          </div>

          ${(() => {
        const branchMap = {};
        const primaryBranchKey = String(emp?.branchId || assignedBranches[0]?.branchId || 'default');
        (assignedBranches || []).forEach(bd => {
          branchMap[String(bd.branchId)] = [];
        });

        const resolveBucketKey = (rawId) => {
          if (!rawId || rawId === 'all') return primaryBranchKey;
          const m = (assignedBranches || []).find(bd => isBranchMatch(bd.branchId, { id: rawId }));
          return m ? String(m.branchId) : String(rawId);
        };

        const allWorkedDatesSet = new Set();
        const branchWorkedDatesSet = new Set();

        (shifts || []).forEach(s => {
          const bKey = resolveBucketKey(s.branchId || primaryBranchKey);
          if (!branchMap[bKey]) branchMap[bKey] = [];
          branchMap[bKey].push({ ...s, type: 'shift' });
          const cleanD = String(s.date || '').slice(0, 10);
          const isRej = Boolean(s.isRejectedPhoto || s.status === 'rejected_photo' || (typeof s.statusLabel === 'string' && s.statusLabel.includes('رفض الصورة')));
          if (cleanD && !isRej) {
            allWorkedDatesSet.add(cleanD);
            branchWorkedDatesSet.add(`${cleanD}__${bKey}`);
          }
        });

        const leaveFinancialPolicies = state?.orgSettings?.leaveFinancialPolicies || {};
        const sortedApprovedLeaves = [...empApprovedLeaves].sort((a, b2) => {
          const aAdmin = Boolean(a.grantedByAdmin || a.adminApproved);
          const bAdmin = Boolean(b2.grantedByAdmin || b2.adminApproved);
          if (aAdmin !== bAdmin) return aAdmin ? -1 : 1;
          return new Date(b2.createdAt || b2.startDate || 0).getTime() - new Date(a.createdAt || a.startDate || 0).getTime();
        });

        const seenLeaveKeys = new Set();
        // إدراج الإجازات المعتمدة التابعة لكل فرع بدقة وتناسق تام مع حساب الرواتب
        sortedApprovedLeaves.forEach(l => {
          const lTypeClean = String(l.leaveType || l.type || 'annual').trim().toLowerCase();
          const isWeeklyRest = lTypeClean === 'weekly_rest';
          const isUnpaid = !isWeeklyRest && (lTypeClean === 'unpaid' || l.type === 'unpaid_leave' || l.isUnpaid === true || leaveFinancialPolicies[lTypeClean] === 'unpaid');
          const isSick = !isWeeklyRest && (lTypeClean === 'sick' || l.type === 'sick_leave');

          const isGlobalLeave = !l.isSingleBranchOnly && l.leaveScope !== 'branch_only' && (!l.branchId || l.branchId === 'all' || l.leaveScope === 'all_branches');
          const lBranchKey = isGlobalLeave ? primaryBranchKey : resolveBucketKey(l.branchId);
          if (Array.isArray(l.cancelledBranchIds) && l.cancelledBranchIds.some(cb => String(cb) === lBranchKey)) {
            return;
          }

          const lStartRaw = l.startDate || l.date;
          const lEndRaw = l.endDate || l.date || lStartRaw;
          const lStart = lStartRaw ? String(lStartRaw).trim().slice(0, 10) : '';
          const lEnd = lEndRaw ? String(lEndRaw).trim().slice(0, 10) : lStart;
          if (!lStart) return;

          let cur = new Date(lStart + 'T12:00:00');
          const endD = new Date((lEnd || lStart) + 'T12:00:00');
          if (isNaN(cur.getTime()) || isNaN(endD.getTime())) {
            cur = new Date(lStart);
          }

          while (cur <= endD) {
            const cy = cur.getFullYear();
            const cm = String(cur.getMonth() + 1).padStart(2, '0');
            const cd = String(cur.getDate()).padStart(2, '0');
            const dateStr = `${cy}-${cm}-${cd}`;

            if (cycleFilterFn(dateStr)) {
              const bKey = lBranchKey;
              const dedupKey = `${dateStr}__${bKey}`;
              const hasShiftSameBranch = branchWorkedDatesSet.has(dedupKey);
              const skipByWork = hasShiftSameBranch || (isGlobalLeave && allWorkedDatesSet.has(dateStr));
              if (!skipByWork && !seenLeaveKeys.has(dedupKey)) {
                seenLeaveKeys.add(dedupKey);
                if (!branchMap[bKey]) branchMap[bKey] = [];

                const bTargetDetails = emp?.branchesDetails?.find(b => isBranchMatch(b.branchId, { id: bKey })) || assignedBranches.find(b => isBranchMatch(b.branchId, { id: bKey }));
                const bWorkHours = bTargetDetails ? (parseFloat(bTargetDetails.workHoursPerDay || bTargetDetails.workHours) || 8) : workHoursPerDay;
                const dayHours = isUnpaid ? 0 : bWorkHours;

                let categoryBadge = '<span style="background: #dcfce7; color: #15803d; padding: 2px 5px; border-radius: 4px; font-weight: bold; font-size: 8px;">🌴 إجازة سنوية</span>';
                let typeLabel = 'إجازة سنوية اعتيادية';
                if (isWeeklyRest) {
                  categoryBadge = '<span style="background: #e0f2fe; color: #0369a1; padding: 2px 5px; border-radius: 4px; font-weight: bold; font-size: 8px;">🛋️ راحة أسبوعية</span>';
                  typeLabel = 'راحة أسبوعية مدفوعة';
                } else if (isUnpaid) {
                  categoryBadge = '<span style="background: #fee2e2; color: #991b1b; padding: 2px 5px; border-radius: 4px; font-weight: bold; font-size: 8px;">💸 إجازة بدون أجر</span>';
                  typeLabel = 'إجازة بدون أجر';
                } else if (isSick) {
                  categoryBadge = '<span style="background: #fef3c7; color: #92400e; padding: 2px 5px; border-radius: 4px; font-weight: bold; font-size: 8px;">🤒 إجازة مرضية</span>';
                  typeLabel = 'إجازة مرضية معتمدة';
                }

                branchMap[bKey].push({
                  id: `leave_${l.id}_${dateStr}_${bKey}`,
                  date: dateStr,
                  dayName: arabicWeekday(dateStr),
                  type: 'leave',
                  leaveType: isUnpaid ? 'unpaid' : (isSick ? 'sick' : (isWeeklyRest ? 'weekly_rest' : 'annual')),
                  isUnpaid,
                  timeIn: '—',
                  timeOut: '—',
                  breakHours: 0,
                  hours: dayHours,
                  regularHours: dayHours,
                  overtimeHours: 0,
                  badge: categoryBadge,
                  statusLabel: typeLabel,
                  reason: l.reason || l.details || l.title || typeLabel,
                  branchId: bKey
                });
              }
            }
            cur.setDate(cur.getDate() + 1);
          }
        });

        return Object.entries(branchMap).map(([bId, rawBShifts]) => {
          if (!rawBShifts || rawBShifts.length === 0) return '';
          const bShifts = [...rawBShifts].sort((a, b) => {
            const dComp = String(a.date || '').localeCompare(String(b.date || ''));
            if (dComp !== 0) return dComp;
            return String(a.timeIn || '').localeCompare(String(b.timeIn || ''));
          });
          const bName = getBranchName(bId);
          const bSum = findBranchSummaryEntry(summary.perBranch, bId) || {};
          const bdObj = assignedBranches.find(b => isBranchMatch(b.branchId, { id: bId }));
          const { salary: bdEffSalary } = resolveEffectiveBranchSalary(bdObj, emp);
          const bdRates = calculateRatesAndSalaries({
            salaryInput: bdEffSalary,
            workHoursPerDay: parseFloat(bdObj?.workHoursPerDay || bdObj?.workHours) || workHoursPerDay,
            workDaysPerMonth: parseFloat(bdObj?.workDaysPerMonth || bdObj?.workDays) || workDaysPerMonth,
            breakHours: parseFloat(bdObj?.breakHours) || 0
          });
          const bRate = bSum.rate || bSum.hourlyRate || bdRates.hourlyRate || hourlyRate || 0;
          const bDailyRate = bSum.dailyRate || bdRates.dailyRate || (bRate * (parseFloat(bdObj?.workHoursPerDay) || workHoursPerDay));
          const bOtHours = bSum.approvedOtHours ?? bSum.approvedOvertimeHours ?? bShifts.reduce((acc, s) => {
            if (s.type === 'leave') return acc;
            const isRej = Boolean(s.isRejectedPhoto || s.status === 'rejected_photo' || (typeof s.statusLabel === 'string' && s.statusLabel.includes('رفض الصورة')));
            if (isRej) return acc;
            const m = getShiftHoursMetrics(s, state);
            return acc + (m.isOvertimeApproved ? m.overtimeHours : 0);
          }, 0);
          const bBaseHours = bSum.hours !== undefined ? bSum.hours : bShifts.reduce((acc, s) => {
            if (s.type === 'leave') return acc + (s.isUnpaid ? 0 : (parseFloat(s.hours || s.regularHours) || 0));
            const isRej = Boolean(s.isRejectedPhoto || s.status === 'rejected_photo' || (typeof s.statusLabel === 'string' && s.statusLabel.includes('رفض الصورة')));
            if (isRej) return acc;
            return acc + getShiftHoursMetrics(s, state).regularHours;
          }, 0);
          const bTotalHours = bSum.hours !== undefined ? Math.round((bSum.hours + bOtHours) * 100) / 100 : bShifts.reduce((acc, s) => {
            if (s.type === 'leave') return acc + (s.isUnpaid ? 0 : (parseFloat(s.hours || s.regularHours) || 0));
            const isRej = Boolean(s.isRejectedPhoto || s.status === 'rejected_photo' || (typeof s.statusLabel === 'string' && s.statusLabel.includes('رفض الصورة')));
            if (isRej) return acc;
            const regH = parseFloat(s.hours || s.regularHours) || 0;
            const otH = (s.overtimeStatus === 'approved' || (parseFloat(s.overtimeHours) > 0 && (s.adminApproved || s.isAdminCreated))) ? (parseFloat(s.overtimeHours) || 0) : 0;
            return acc + regH + otH;
          }, 0);
          const bTotalBreak = bShifts.filter(x => x.type !== 'leave').reduce((acc, s) => acc + (parseFloat(s.breakHours) || 0), 0);
          const bOtEarn = bSum.otEarnings ?? bSum.overtimeEarnings ?? 0;
          const bTotalEarn = (bSum.baseEarnings !== undefined)
            ? (bSum.baseEarnings + bOtEarn)
            : bShifts.reduce((acc, s) => {
              if (s.type === 'leave') return acc + (s.isUnpaid ? 0 : (bDailyRate > 0 ? bDailyRate : ((parseFloat(s.hours || s.regularHours) || 0) * bRate)));
              const isRej = Boolean(s.isRejectedPhoto || s.status === 'rejected_photo' || (typeof s.statusLabel === 'string' && s.statusLabel.includes('رفض الصورة')));
              if (isRej) return acc;
              const regH = parseFloat(s.hours || s.regularHours) || 0;
              const otH = (s.overtimeStatus === 'approved' || (parseFloat(s.overtimeHours) > 0 && (s.adminApproved || s.isAdminCreated))) ? (parseFloat(s.overtimeHours) || 0) : 0;
              return acc + ((regH + otH) * bRate);
            }, 0);

          const shiftCount = bShifts.filter(x => x.type !== 'leave').length;
          const leaveCount = bShifts.filter(x => x.type === 'leave').length;

          return `
                <div style="margin-bottom: 6px; page-break-inside: avoid; break-inside: avoid; border: 1.5px solid #0f766e; border-radius: 6px; overflow: hidden; background: #fff;">
                  <div style="background: #f0fdf4; padding: 4px 8px; border-bottom: 1.5px solid #0f766e; display: flex; justify-content: space-between; align-items: center;">
                    <span style="font-weight: 800; color: #0f766e; font-size: 10.5px;">
                      🏢 جدول بصمات وسجلات: <strong>${bName}</strong> (${shiftCount} وردية${leaveCount > 0 ? ` + ${leaveCount} إجازة` : ''})
                    </span>
                    <span style="font-size: 9.5px; color: #166534; font-weight: bold;">
                      سعر الساعة بالفرع: ${fmt(bRate)} ج.م/س
                    </span>
                  </div>
                  <table style="width: 100%; border-collapse: collapse; font-size: 9.5px; text-align: center;">
                    <thead>
                      <tr style="background: #f1f5f9; color: #334155; font-weight: 800;">
                        <th style="padding: 2px; width: 5%;">#</th>
                        <th style="padding: 2px; width: 25%;">اليوم والتاريخ</th>
                        <th style="padding: 2px; width: 15%;">وقت الدخول</th>
                        <th style="padding: 2px; width: 15%;">وقت الخروج</th>
                        <th style="padding: 2px; width: 12%;">البريك</th>
                        <th style="padding: 2px; width: 13%;">ساعات العمل</th>
                        <th style="padding: 2px; width: 15%;">المستحق بالفرع</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${(() => {
            const seenFixedDatesInBranch = new Set();
            return bShifts.map((s, idx) => {
              if (s.type === 'leave') {
                return `
                            <tr style="background: ${s.isUnpaid ? '#f8fafc' : '#f0fdf4'};">
                              <td style="padding: 2px;">${idx + 1}</td>
                              <td style="padding: 2px; font-weight: bold;">
                                ${s.dayName || ''} ${s.date}
                                <div style="margin-top: 1px;">${s.badge}</div>
                                ${s.reason ? `<div style="font-size: 8px; color: ${s.isUnpaid ? '#64748b' : '#166534'}; font-weight: normal; margin-top: 1px;">السبب: ${s.reason}</div>` : ''}
                              </td>
                              <td style="padding: 2px; color: #64748b;">—</td>
                              <td style="padding: 2px; color: #64748b;">—</td>
                              <td style="padding: 2px;">0.00 س</td>
                              <td style="padding: 2px; font-weight: bold; color: ${s.isUnpaid ? '#64748b' : '#15803d'};">
                                ${s.isUnpaid ? '0 س (غير مدفوعة)' : `${fmt(s.hours)} س`}
                              </td>
                              <td style="padding: 2px; font-weight: bold; color: ${s.isUnpaid ? '#64748b' : '#0d9488'};">
                                ${s.isUnpaid ? '0.00 ج.م' : `+${fmt(bDailyRate > 0 ? bDailyRate : (s.hours * bRate))} ج.م`}
                              </td>
                            </tr>
                          `;
              }

              const isRej = Boolean(s.isRejectedPhoto || s.status === 'rejected_photo' || (typeof s.statusLabel === 'string' && s.statusLabel.includes('رفض الصورة')));
              const hasPerm = s.hasPermission || false;
              const shiftMetrics = getShiftHoursMetrics(s, state);
              const cleanShiftDate = String(s.date || '').slice(0, 10);
              const isFirstFixedShiftOnDate = !isRej && cleanShiftDate ? !seenFixedDatesInBranch.has(cleanShiftDate) : false;
              if (isFirstFixedShiftOnDate) seenFixedDatesInBranch.add(cleanShiftDate);

              const fixedRowMeta = resolveMultiBranchFixedShiftDisplay({
                shift: s,
                branchSummary: bSum,
                fallbackDailyBreakdown: fixedDisplay.dailyRowByDate,
                isFirstShiftOnDate: isFirstFixedShiftOnDate,
                isRejectedPhoto: isRej,
                isOtApproved: shiftMetrics.isOvertimeApproved,
                otHours: shiftMetrics.overtimeHours,
                otStatus: shiftMetrics.overtimeStatus,
                branchHourlyRate: bRate,
                branchDailyRate: bDailyRate
              });

              const isOtApproved = fixedRowMeta.isFixedBranch ? fixedRowMeta.isOtApproved : shiftMetrics.isOvertimeApproved;
              const otHours = fixedRowMeta.isFixedBranch ? fixedRowMeta.otHours : shiftMetrics.overtimeHours;
              const otStatus = fixedRowMeta.isFixedBranch ? fixedRowMeta.otStatus : shiftMetrics.overtimeStatus;
              const effHours = isRej ? 0 : shiftMetrics.regularHours;
              const totalShiftHours = isRej ? 0 : (fixedRowMeta.isFixedBranch ? (isOtApproved ? Math.round((effHours + otHours) * 100) / 100 : effHours) : shiftMetrics.payableHours);
              const rejOtHours = parseFloat(s.rejectedOvertimeHours || 0) || 0;
              const rowEarningsAmt = fixedRowMeta.isFixedBranch ? fixedRowMeta.shiftEarnings : (totalShiftHours * bRate);

              let otBadgeHtml = '';
              if (isOtApproved && otHours > 0) {
                otBadgeHtml = `<span style="background: #f0fdf4; color: #16a34a; border: 1px solid #86efac; padding: 1px 4px; border-radius: 4px; font-weight: bold; font-size: 7.5px; display: inline-block; margin-top: 1px;">✅ إضافي معتمد (+${otHours.toFixed(2)} س)</span>`;
              } else if (otStatus === 'rejected') {
                otBadgeHtml = `<span style="background: #fef2f2; color: #dc2626; border: 1px solid #fca5a5; padding: 1px 4px; border-radius: 4px; font-weight: bold; font-size: 7.5px; display: inline-block; margin-top: 1px;">❌ إضافي مرفوض ${rejOtHours > 0 ? `(${rejOtHours.toFixed(2)} س)` : ''}</span>`;
              } else if (otStatus === 'pending' && otHours > 0) {
                otBadgeHtml = `<span style="background: #fffbeb; color: #b45309; border: 1px solid #fde68a; padding: 1px 4px; border-radius: 4px; font-weight: bold; font-size: 7.5px; display: inline-block; margin-top: 1px;">⏳ إضافي قيد الاعتماد (+${otHours.toFixed(2)} س)</span>`;
              }

              let fixedBadgeHtml = '';
              if (fixedRowMeta.hoursDeficitStatus === 'rejected') {
                fixedBadgeHtml = `<div style="margin-top: 1px;"><span style="background: #fef2f2; color: #dc2626; border: 1px solid #fca5a5; padding: 1px 4px; border-radius: 4px; font-weight: bold; font-size: 7.5px; display: inline-block;">⚠️ ${FIXED_HOURS_DEFICIT_REJECTION_TEXT}</span></div>`;
              } else if (fixedRowMeta.hoursDeficitStatus === 'pending') {
                fixedBadgeHtml = `<div style="margin-top: 1px;"><span style="background: #fffbeb; color: #b45309; border: 1px solid #fde68a; padding: 1px 4px; border-radius: 4px; font-weight: bold; font-size: 7.5px; display: inline-block;">⏳ ${fixedRowMeta.hoursDeficitReason || 'بانتظار موافقة الإدارة العليا على ساعات اليوم'}</span></div>`;
              } else if (fixedRowMeta.hoursDeficitStatus === 'approved') {
                fixedBadgeHtml = `<div style="margin-top: 1px;"><span style="background: #f0fdf4; color: #15803d; border: 1px solid #86efac; padding: 1px 4px; border-radius: 4px; font-weight: bold; font-size: 7.5px; display: inline-block;">✅ حضور معتمد (تجاوز نقص الساعات)</span></div>`;
              }

              let strictBadgeHtml = '';
              if (fixedRowMeta.strictTimeDeduction > 0 || fixedRowMeta.tieredLateDeduction > 0) {
                const strictParts = [];
                if (fixedRowMeta.strictLateMinutes > 0) strictParts.push(`تأخير ${fixedRowMeta.strictLateMinutes} د`);
                if (fixedRowMeta.strictEarlyMinutes > 0) strictParts.push(`خروج مبكر ${fixedRowMeta.strictEarlyMinutes} د`);
                if (fixedRowMeta.strictTimeDeduction > 0) strictParts.push(`(-${fmt(fixedRowMeta.strictTimeDeduction)} ج.م)`);
                if (fixedRowMeta.tieredLateDeduction > 0) strictParts.push(`+ لائحة (-${fmt(fixedRowMeta.tieredLateDeduction)} ج.م)`);
                strictBadgeHtml = `<div style="margin-top: 1px;"><span style="background: #fff7ed; color: #9a3412; border: 1px solid #fed7aa; padding: 1px 4px; border-radius: 4px; font-weight: bold; font-size: 7.5px; display: inline-block;">${strictParts.join(' ')}</span></div>`;
              }

              const isRestDayWork = Boolean(s.isRestDayWork || (s.date && restWorkDatesSet.has(String(s.date).slice(0, 10))));
              const isNoShiftDayWork = Boolean(shiftMetrics.isNoShiftDayWork || s.isNoShiftDayWork || (s.date && noShiftWorkDatesSet.has(String(s.date).slice(0, 10))));
              const rowBgColor = (isRej || fixedRowMeta.hoursDeficitStatus === 'rejected')
                ? '#fef2f2'
                : (fixedRowMeta.hoursDeficitStatus === 'pending' || isNoShiftDayWork)
                  ? '#fffbeb'
                  : (hasPerm ? '#fefce8' : (isRestDayWork ? '#f0f9ff' : (idx % 2 === 0 ? '#fff' : '#f8fafc')));

              return `
                          <tr style="background: ${rowBgColor};">
                            <td style="padding: 2px;">${idx + 1}</td>
                            <td style="padding: 2px; font-weight: bold;">
                              ${s.dayName || ''} ${s.date}
                              ${isRej ? '<span style="display: block; color: #dc2626; font-size: 8px; font-weight: 800; margin-top: 2px;">❌ تم رفض بصمة هذا اليوم بسبب رفض الصورة</span>' : ''}
                              ${fixedBadgeHtml}
                              ${strictBadgeHtml}
                              ${isRestDayWork ? '<div style="margin-top: 1px;"><span style="background: #e0f2fe; color: #0369a1; border: 1px solid #bae6fd; padding: 1px 4px; border-radius: 4px; font-weight: bold; font-size: 7.5px; display: inline-block;">🛋️ عمل في يوم راحة أسبوعية</span></div>' : ''}
                              ${isNoShiftDayWork ? '<div style="margin-top: 1px;"><span style="background: #fef3c7; color: #b45309; border: 1px solid #fcd34d; padding: 1px 4px; border-radius: 4px; font-weight: bold; font-size: 7.5px; display: inline-block;">⚠️ حضور في يوم بدون وردية</span></div>' : ''}
                              ${otBadgeHtml ? `<div style="margin-top: 1px;">${otBadgeHtml}</div>` : ''}
                            </td>
                            <td style="padding: 2px; color: ${isRej ? '#94a3b8; text-decoration: line-through;' : '#16a34a;'}">${s.timeIn || '—'}</td>
                            <td style="padding: 2px; color: ${isRej ? '#94a3b8; text-decoration: line-through;' : '#dc2626;'}">${s.timeOut || '—'}</td>
                            <td style="padding: 2px;">${fmt(s.breakHours)} س</td>
                            <td style="padding: 2px; font-weight: bold; color: ${isRej ? '#dc2626;' : 'inherit;'}">${isRej ? '0 س (غير محتسبة)' : (
                (isOtApproved && otHours > 0) ? `${fmt(effHours + otHours)} س<div style="font-size: 7.5px; color: #16a34a;">(أساسي: ${fmt(effHours)} + إضافي: ${fmt(otHours)})</div>` : `${fmt(effHours)} س`
              )}</td>
                            <td style="padding: 2px; font-weight: bold; color: ${isRej ? '#dc2626;' : '#0d9488;'}">${isRej ? '0.00 ج.م' : `${fmt(rowEarningsAmt)} ج.م${fixedRowMeta.hoursDeficitDeduction > 0 ? `<div style="font-size:7.5px;color:#dc2626;">-${fmt(fixedRowMeta.hoursDeficitDeduction)} ج.م (نقص ساعات)</div>` : ''}${fixedRowMeta.strictTimeDeduction > 0 ? `<div style="font-size:7.5px;color:#b45309;">-${fmt(fixedRowMeta.strictTimeDeduction)} ج.م (التزام صارم)</div>` : ''}`}</td>
                          </tr>
                        `;
            }).join('');
          })()}
                    </tbody>
                    <tfoot>
                      <tr style="background: #e2e8f0; font-weight: 800; font-size: 9.5px;">
                        <td colspan="4" style="padding: 2px 6px; text-align: right; color: #0f766e;">
                          إجمالي فرع (${bName}):
                          ${leaveCount > 0 ? `<span style="font-size:8.5px;color:#15803d;font-weight:normal;"> (يشمل ${leaveCount} إجازة)</span>` : ''}
                        </td>
                        <td style="padding: 2px;">${fmt(bTotalBreak)} س</td>
                        <td style="padding: 2px; color: #0f766e;">
                          <div>${fmt(bTotalHours)} س</div>
                          ${bOtHours > 0 ? `<div style="font-size: 7.5px; color: #15803d; font-weight: normal;">(${fmt(bBaseHours)} أساسي + ${fmt(bOtHours)} إضافي)</div>` : ''}
                        </td>
                        <td style="padding: 2px; color: #0d9488;">${fmt(bTotalEarn)} ج.م</td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
              `;
        }).join('');
      })()}

          ${restTimelineRows.length > 0 ? `
            <!-- Dedicated Multi-Branch Weekly Rest Days Section (Prevents Per-Branch Duplication) -->
            <div style="margin-bottom: 6px; page-break-inside: avoid; break-inside: avoid; border: 1.5px solid #0284c7; border-radius: 6px; overflow: hidden; background: #ffffff;">
              <div style="background: #e0f2fe; padding: 3.5px 8px; border-bottom: 1.5px solid #0284c7; display: flex; justify-content: space-between; align-items: center;">
                <span style="font-weight: 800; color: #0369a1; font-size: 10px;">
                  🛋️ سجل أيام الراحة الأسبوعية والراحات المتبدلة المعتمدة بالدورة — كافة الفروع (${restTimelineRows.length} يوم)
                </span>
                <span style="font-size: 8.5px; color: #0369a1; font-weight: bold; background: #ffffff; border: 1px solid #bae6fd; padding: 1px 6px; border-radius: 4px;">
                  مدفوعة ضمن الراتب الأساسي
                </span>
              </div>
              <table style="width: 100%; border-collapse: collapse; font-size: 9px; text-align: center;">
                <thead>
                  <tr style="background: #f0f9ff; color: #0369a1; font-weight: 800;">
                    <th style="padding: 2px; border: 1px solid #bae6fd; width: 5%;">#</th>
                    <th style="padding: 2px; border: 1px solid #bae6fd; width: 25%;">اليوم والتاريخ</th>
                    <th style="padding: 2px; border: 1px solid #bae6fd; width: 24%;">التصنيف / النوع</th>
                    <th style="padding: 2px; border: 1px solid #bae6fd; width: 21%;">الأثر المالي</th>
                    <th style="padding: 2px; border: 1px solid #bae6fd; width: 25%;">البيان والملاحظات</th>
                  </tr>
                </thead>
                <tbody>
                  ${restTimelineRows.map((r, rIdx) => `
                    <tr style="background: ${rIdx % 2 === 0 ? '#f8fcff' : '#ffffff'};">
                      <td style="padding: 2px; border: 1px solid #bae6fd;">${rIdx + 1}</td>
                      <td style="padding: 2px; border: 1px solid #bae6fd; font-weight: bold; color: #0369a1;">${r.dayName || ''} ${r.date}</td>
                      <td style="padding: 2px; border: 1px solid #bae6fd;">
                        ${r.isSwapped
          ? `<span style="background: #fef3c7; color: #b45309; padding: 1px 5px; border-radius: 4px; font-weight: bold; font-size: 8px;">🔄 راحة متبدلة مع ${r.swappedWithName || 'الزميل'}</span>`
          : `<span style="background: #e0f2fe; color: #0369a1; padding: 1px 5px; border-radius: 4px; font-weight: bold; font-size: 8px;">🛋️ راحة أسبوعية</span>`}
                      </td>
                      <td style="padding: 2px; border: 1px solid #bae6fd; font-weight: bold; color: ${r.effectColor || '#0284c7'};">${r.effectLabel || 'مدفوعة (ضمن الراتب الأساسي)'}</td>
                      <td style="padding: 2px; border: 1px solid #bae6fd; color: #475569; text-align: right; padding-right: 4px;">${r.reason || 'يوم راحة أسبوعية مجدولة بالجدول الشهري'}</td>
                    </tr>
                  `).join('')}
                </tbody>
              </table>
            </div>
          ` : ''}

          ${noShiftTimelineRows.length > 0 ? `
            <!-- Dedicated Multi-Branch "No Shift" Days Section -->
            <div style="margin-bottom: 6px; page-break-inside: avoid; break-inside: avoid; border: 1.5px solid #64748b; border-radius: 6px; overflow: hidden; background: #ffffff;">
              <div style="background: #f1f5f9; padding: 3.5px 8px; border-bottom: 1.5px solid #64748b; display: flex; justify-content: space-between; align-items: center;">
                <span style="font-weight: 800; color: #334155; font-size: 10px;">
                  ⏸️ سجل أيام «ليس له وردية» المعتمدة بالدورة — كافة الفروع (${noShiftTimelineRows.length} يوم)
                </span>
                <span style="font-size: 8.5px; color: #475569; font-weight: bold; background: #ffffff; border: 1px solid #cbd5e1; padding: 1px 6px; border-radius: 4px;">
                  لا ساعات مدفوعة ولا غياب (0 س / 0.00 ج.م)
                </span>
              </div>
              <table style="width: 100%; border-collapse: collapse; font-size: 9px; text-align: center;">
                <thead>
                  <tr style="background: #f8fafc; color: #334155; font-weight: 800;">
                    <th style="padding: 2px; border: 1px solid #cbd5e1; width: 5%;">#</th>
                    <th style="padding: 2px; border: 1px solid #cbd5e1; width: 25%;">اليوم والتاريخ</th>
                    <th style="padding: 2px; border: 1px solid #cbd5e1; width: 24%;">التصنيف / النوع</th>
                    <th style="padding: 2px; border: 1px solid #cbd5e1; width: 21%;">الأثر المالي</th>
                    <th style="padding: 2px; border: 1px solid #cbd5e1; width: 25%;">البيان والملاحظات</th>
                  </tr>
                </thead>
                <tbody>
                  ${noShiftTimelineRows.map((nr, nrIdx) => `
                    <tr style="background: ${nrIdx % 2 === 0 ? '#f8fafc' : '#ffffff'};">
                      <td style="padding: 2px; border: 1px solid #cbd5e1;">${nrIdx + 1}</td>
                      <td style="padding: 2px; border: 1px solid #cbd5e1; font-weight: bold; color: #334155;">${nr.dayName || ''} ${nr.date}</td>
                      <td style="padding: 2px; border: 1px solid #cbd5e1;">
                        <span style="background: #f1f5f9; color: #334155; border: 1px solid #cbd5e1; padding: 1px 5px; border-radius: 4px; font-weight: bold; font-size: 8px;">⏸️ ليس له وردية</span>
                      </td>
                      <td style="padding: 2px; border: 1px solid #cbd5e1; font-weight: bold; color: #475569;">${nr.effectLabel || '0 س / 0.00 ج.م (لا غياب)'}</td>
                      <td style="padding: 2px; border: 1px solid #cbd5e1; color: #475569; text-align: right; padding-right: 4px;">${nr.reason || 'يوم مسجل بالجدول الشهري كـ (ليس له وردية)'}</td>
                    </tr>
                  `).join('')}
                </tbody>
              </table>
            </div>
          ` : ''}

          <!-- Multi-Branch Grand Total Summary Bar -->
          <div style="background: #0f766e; color: #ffffff; padding: 4px 10px; border-radius: 6px; display: flex; justify-content: space-between; align-items: center; font-weight: 800; font-size: 10px; margin-top: 4px;">
            <span>📊 إجمالي البصمات والإجازات والراحات بكافة الفروع (${(shifts || []).length} وردية${(summary.paidLeaveDaysCount || 0) > 0 ? ` + ${summary.paidLeaveDaysCount} إجازة مدفوعة` : ''}${restTimelineRows.length > 0 ? ` + ${restTimelineRows.length} راحة أسبوعية` : ''}${noShiftTimelineRows.length > 0 ? ` + ${noShiftTimelineRows.length} بدون وردية` : ''}):</span>
            <span>
              إجمالي الساعات: ${fmt(summary.totalHours || (totalHours + (summary.approvedOvertimeHours || 0)))} س${summary.approvedOvertimeHours > 0 ? ` (${fmt(totalHours)} أساسي + ${fmt(summary.approvedOvertimeHours)} إضافي)` : ''} | إجمالي المستحق: ${fmt(baseEarnings + (summary.overtimeEarnings || 0))} ج.م${summary.approvedOvertimeHours > 0 ? ` (${fmt(baseEarnings)} أساسي + ${fmt(summary.overtimeEarnings)} إضافي)` : ''}
            </span>
          </div>
        </div>
      ` : `
        <!-- Single Branch Unified Table -->
        <div style="margin-bottom: 8px;">
          <div style="font-weight: 800; color: #0f766e; font-size: 11px; margin-bottom: 3px; display: flex; justify-content: space-between; align-items: center;">
            <span>📋 أولاً: تفاصيل سجل الحضور والورديات والإجازات والراحات (${unifiedTableRows.length} يوم/وردية):</span>
            <span style="font-size: 9.5px; color: #64748b;">إجمالي الساعات الفعلية: ${fmt(totalHours)} س</span>
          </div>
          <table style="width: 100%; border-collapse: collapse; font-size: 9.5px; text-align: center;">
            <thead>
              <tr style="background: #f1f5f9; color: #334155; font-weight: 800;">
                <th style="padding: 2.5px; width: 5%;">#</th>
                <th style="padding: 2.5px; width: 22%;">اليوم والتاريخ</th>
                <th style="padding: 2.5px; width: 12%;">وقت الدخول</th>
                <th style="padding: 2.5px; width: 12%;">وقت الخروج</th>
                <th style="padding: 2.5px; width: 10%;">البريك</th>
                <th style="padding: 2.5px; width: 18%;">ساعات العمل / نوع اليوم</th>
                <th style="padding: 2.5px; width: 21%;">الأجر المستحق / الأثر المالي</th>
              </tr>
            </thead>
            <tbody>
              ${(unifiedTableRows && unifiedTableRows.length > 0) ? unifiedTableRows.map((item, idx) => {
            if (item.type === 'shift') {
              const isRej = item.isRejectedPhoto;
              return `
                    <tr style="background: ${isRej ? '#fef2f2' : (item.hasPerm ? '#fefce8' : (idx % 2 === 0 ? '#fff' : '#f8fafc'))};">
                      <td style="padding: 2px;">${idx + 1}</td>
                      <td style="padding: 2px; font-weight: bold;">
                        ${item.dayName || ''} ${item.date}
                        ${item.hasPerm ? '<span style="display: block; color: #b45309; font-size: 8.5px;">⏰ إذن معتمد</span>' : ''}
                        ${item.badge ? `<span style="display: block; margin-top: 1px;">${item.badge}</span>` : ''}
                      </td>
                      <td style="padding: 2px; color: ${isRej ? '#94a3b8; text-decoration: line-through;' : '#16a34a;'}">${item.timeIn || '—'}</td>
                      <td style="padding: 2px; color: ${isRej ? '#94a3b8; text-decoration: line-through;' : '#dc2626;'}">${item.timeOut || '—'}</td>
                      <td style="padding: 2px;">${fmt(item.breakHours)} س</td>
                      <td style="padding: 2px; font-weight: bold; color: ${isRej ? '#dc2626;' : 'inherit;'}">${isRej ? '0 س (غير محتسبة)' : (
                  item.isOtApproved ? `${fmt(item.totalShiftHours)} س<div style="font-size: 7.5px; color: #16a34a;">(أساسي: ${fmt(item.effHours)} + إضافي: ${fmt(item.otHours)})</div>` : `${fmt(item.effHours)} س`
                )}</td>
                      <td style="padding: 2px; font-weight: bold; color: ${isRej ? '#dc2626;' : '#0d9488;'}">${isRej ? '0.00 ج.م' : `${fmt(item.earnings)} ج.م${item.hoursDeficitDeduction > 0 ? `<div style="font-size:7.5px;color:#dc2626;">-${fmt(item.hoursDeficitDeduction)} ج.م (نقص ساعات)</div>` : ''}${item.strictTimeDeduction > 0 ? `<div style="font-size:7.5px;color:#b45309;">-${fmt(item.strictTimeDeduction)} ج.م (التزام صارم)</div>` : ''}`}</td>
                    </tr>
                  `;
            } else if (item.type === 'full_salary_day' || item.type === 'out_of_contract') {
              return `
                    <tr style="background: ${item.type === 'full_salary_day' ? '#f0fdf4' : '#f8fafc'};">
                      <td style="padding: 2px; border: 1px solid #cbd5e1; color: #475569;">${idx + 1}</td>
                      <td style="padding: 2px; border: 1px solid #cbd5e1; font-weight: bold; color: ${item.type === 'full_salary_day' ? '#15803d' : '#64748b'};">
                        ${item.dayName} ${item.date}
                        ${item.reason ? `<div style="font-size: 8px; color: #475569; font-weight: normal; margin-top: 1px;">${item.reason}</div>` : ''}
                      </td>
                      <td style="padding: 2px; border: 1px solid #cbd5e1; color: #64748b;">—</td>
                      <td style="padding: 2px; border: 1px solid #cbd5e1; color: #64748b;">—</td>
                      <td style="padding: 2px; border: 1px solid #cbd5e1; color: #64748b;">—</td>
                      <td style="padding: 2px; border: 1px solid #cbd5e1;">${item.badge || item.statusLabel}</td>
                      <td style="padding: 2px; border: 1px solid #cbd5e1; font-weight: bold; color: ${item.effectColor || '#15803d'};">
                        ${item.effectLabel}
                      </td>
                    </tr>
                  `;
            } else if (item.type === 'pre_hire') {
              return `
                    <tr style="background: #f8fafc;">
                      <td style="padding: 2px; border: 1px solid #cbd5e1; color: #94a3b8;">${idx + 1}</td>
                      <td style="padding: 2px; border: 1px solid #cbd5e1; font-weight: bold; color: #64748b;">
                        ${item.dayName} ${item.date}
                        ${item.reason ? `<div style="font-size: 8px; color: #64748b; font-weight: normal; margin-top: 1px;">${item.reason}</div>` : ''}
                      </td>
                      <td style="padding: 2px; border: 1px solid #cbd5e1; color: #94a3b8;">—</td>
                      <td style="padding: 2px; border: 1px solid #cbd5e1; color: #94a3b8;">—</td>
                      <td style="padding: 2px; border: 1px solid #cbd5e1; color: #94a3b8;">—</td>
                      <td style="padding: 2px; border: 1px solid #cbd5e1;">${item.badge || item.statusLabel}</td>
                      <td style="padding: 2px; border: 1px solid #cbd5e1; font-weight: bold; color: ${item.effectColor || '#64748b'};">
                        ${item.effectLabel}
                      </td>
                    </tr>
                  `;
            } else if (item.type === 'no_shift') {
              return `
                    <tr style="background: #f8fafc;">
                      <td style="padding: 2px; border: 1px solid #cbd5e1; color: #475569;">${idx + 1}</td>
                      <td style="padding: 2px; border: 1px solid #cbd5e1; font-weight: bold; color: #334155;">
                        ${item.dayName} ${item.date}
                        ${item.reason ? `<div style="font-size: 8px; color: #475569; font-weight: normal; margin-top: 1px;">${item.reason}</div>` : ''}
                      </td>
                      <td style="padding: 2px; border: 1px solid #cbd5e1; color: #64748b;">—</td>
                      <td style="padding: 2px; border: 1px solid #cbd5e1; color: #64748b;">—</td>
                      <td style="padding: 2px; border: 1px solid #cbd5e1; color: #64748b;">—</td>
                      <td style="padding: 2px; border: 1px solid #cbd5e1;">${item.badge || item.statusLabel}</td>
                      <td style="padding: 2px; border: 1px solid #cbd5e1; font-weight: bold; color: ${item.effectColor || '#475569'};">
                        ${item.effectLabel || '0 س / 0.00 ج.م (لا غياب)'}
                      </td>
                    </tr>
                  `;
            } else if (item.type === 'rest') {
              return `
                    <tr style="background: #f0f9ff;">
                      <td style="padding: 2px; border: 1px solid #bae6fd;">${idx + 1}</td>
                      <td style="padding: 2px; border: 1px solid #bae6fd; font-weight: bold; color: #0369a1;">
                        ${item.dayName} ${item.date}
                        ${item.reason ? `<div style="font-size: 8px; color: #0284c7; font-weight: normal; margin-top: 1px;">${item.reason}</div>` : ''}
                      </td>
                      <td style="padding: 2px; border: 1px solid #bae6fd; color: #64748b;">—</td>
                      <td style="padding: 2px; border: 1px solid #bae6fd; color: #64748b;">—</td>
                      <td style="padding: 2px; border: 1px solid #bae6fd; color: #64748b;">—</td>
                      <td style="padding: 2px; border: 1px solid #bae6fd;">${item.badge || item.statusLabel}</td>
                      <td style="padding: 2px; border: 1px solid #bae6fd; font-weight: bold; color: ${item.effectColor || '#0284c7'};">
                        ${item.effectLabel}
                      </td>
                    </tr>
                  `;
            } else if (item.type === 'leave') {
              return `
                    <tr style="background: ${item.isUnpaid ? '#f8fafc' : (item.earnings < 0 ? '#fef2f2' : '#f0fdf4')};">
                      <td style="padding: 2px; border: 1px solid #cbd5e1;">${idx + 1}</td>
                      <td style="padding: 2px; border: 1px solid #cbd5e1; font-weight: bold;">
                        ${item.dayName} ${item.date}
                        ${item.reason ? `<div style="font-size: 8px; color: ${item.isUnpaid ? '#64748b' : '#166534'}; font-weight: normal; margin-top: 1px;">السبب: ${item.reason}</div>` : ''}
                      </td>
                      <td style="padding: 2px; border: 1px solid #cbd5e1; color: #64748b;">—</td>
                      <td style="padding: 2px; border: 1px solid #cbd5e1; color: #64748b;">—</td>
                      <td style="padding: 2px; border: 1px solid #cbd5e1; color: #64748b;">—</td>
                      <td style="padding: 2px; border: 1px solid #cbd5e1;">${item.badge || item.statusLabel}</td>
                      <td style="padding: 2px; border: 1px solid #cbd5e1; font-weight: bold; color: ${item.effectColor || '#15803d'};">
                        ${item.effectLabel}
                      </td>
                    </tr>
                  `;
            } else if (item.type === 'absence') {
              return `
                    <tr style="background: #fff1f2;">
                      <td style="padding: 2px; border: 1px solid #fecdd3; color: #991b1b;">${idx + 1}</td>
                      <td style="padding: 2px; border: 1px solid #fecdd3; font-weight: bold; color: #991b1b;">
                        ${item.dayName} ${item.date}
                        ${item.reason ? `<div style="font-size: 8px; color: #b91c1c; font-weight: normal; margin-top: 1px;">${item.reason}</div>` : ''}
                      </td>
                      <td style="padding: 2px; border: 1px solid #fecdd3; color: #991b1b;">—</td>
                      <td style="padding: 2px; border: 1px solid #fecdd3; color: #991b1b;">—</td>
                      <td style="padding: 2px; border: 1px solid #fecdd3; color: #991b1b;">—</td>
                      <td style="padding: 2px; border: 1px solid #fecdd3;">${item.badge || item.statusLabel}</td>
                      <td style="padding: 2px; border: 1px solid #fecdd3; font-weight: bold; color: ${item.effectColor || '#dc2626'};">
                        ${item.effectLabel}
                      </td>
                    </tr>
                  `;
            } else if (item.type === 'other_branch') {
              return `
                    <tr style="background: #fffbeb;">
                      <td style="padding: 2px; border: 1px solid #fde68a; color: #92400e;">${idx + 1}</td>
                      <td style="padding: 2px; border: 1px solid #fde68a; font-weight: bold; color: #92400e;">
                        ${item.dayName} ${item.date}
                        ${item.reason ? `<div style="font-size: 8px; color: #b45309; font-weight: normal; margin-top: 1px;">${item.reason}</div>` : ''}
                      </td>
                      <td style="padding: 2px; border: 1px solid #fde68a; color: #94a3b8;">—</td>
                      <td style="padding: 2px; border: 1px solid #fde68a; color: #94a3b8;">—</td>
                      <td style="padding: 2px; border: 1px solid #fde68a; color: #94a3b8;">—</td>
                      <td style="padding: 2px; border: 1px solid #fde68a;">${item.badge || item.statusLabel}</td>
                      <td style="padding: 2px; border: 1px solid #fde68a; font-weight: bold; color: ${item.effectColor || '#b45309'};">
                        ${item.effectLabel}
                      </td>
                    </tr>
                  `;
            } else {
              return `
                    <tr style="background: #f8fafc;">
                      <td style="padding: 2px; border: 1px solid #e2e8f0; color: #94a3b8;">${idx + 1}</td>
                      <td style="padding: 2px; border: 1px solid #e2e8f0; font-weight: bold; color: #64748b;">
                        ${item.dayName} ${item.date}
                        ${item.reason ? `<div style="font-size: 8px; color: #64748b; font-weight: normal; margin-top: 1px;">${item.reason}</div>` : ''}
                      </td>
                      <td style="padding: 2px; border: 1px solid #e2e8f0; color: #94a3b8;">—</td>
                      <td style="padding: 2px; border: 1px solid #e2e8f0; color: #94a3b8;">—</td>
                      <td style="padding: 2px; border: 1px solid #e2e8f0; color: #94a3b8;">—</td>
                      <td style="padding: 2px; border: 1px solid #e2e8f0;">${item.badge || item.statusLabel}</td>
                      <td style="padding: 2px; border: 1px solid #e2e8f0; font-weight: bold; color: ${item.effectColor || '#64748b'};">
                        ${item.effectLabel}
                      </td>
                    </tr>
                  `;
            }
          }).join('') : `
                <tr>
                  <td colspan="7" style="padding: 6px; color: #94a3b8;">لا توجد سجلات حضور أو ورديات مسجلة للموظف عن هذا الشهر</td>
                </tr>
              `}
            </tbody>
            ${(unifiedTableRows && unifiedTableRows.length > 0) ? `
              <tfoot>
                <tr style="background: #e2e8f0; font-weight: 800; font-size: 10px;">
                  <td colspan="4" style="padding: 2.5px 6px; text-align: right;">الإجمالي:</td>
                  <td style="padding: 2.5px;">${fmt(totalBreakHours)} س</td>
                  <td style="padding: 2.5px; color: #0f766e;">
                    ${summary.approvedOvertimeHours > 0 ? `
                      ${fmt(summary.totalHours || (totalHours + summary.approvedOvertimeHours))} س
                      <div style="font-size: 7.5px; color: #16a34a; font-weight: normal;">(${fmt(totalHours)} س أساسي + ${fmt(summary.approvedOvertimeHours)} س إضافي)</div>
                    ` : `${fmt(totalHours)} س`}
                  </td>
                  <td style="padding: 2.5px; color: #0d9488;">
                    ${summary.approvedOvertimeHours > 0 ? `
                      ${fmt(baseEarnings + (summary.overtimeEarnings || 0))} ج.م
                      <div style="font-size: 7.5px; color: #16a34a; font-weight: normal;">(${fmt(baseEarnings)} أساسي + ${fmt(summary.overtimeEarnings)} إضافي)</div>
                    ` : `${fmt(baseEarnings)} ج.م`}
                  </td>
                </tr>
              </tfoot>
            ` : ''}
          </table>
        </div>
      `}

      <!-- Secondment Dues & Allowances Official Section (If employee had secondment shifts or allowance) -->
      ${(() => {
      const secRows = (unifiedTableRows || []).filter(r => r.type === 'shift' && r.isSecondment && !r.isRejectedPhoto);
      const totalSecH = Math.round(secRows.reduce((sum, r) => sum + (parseFloat(r.totalHours || r.totalShiftHours) || 0), 0) * 100) / 100;
      const totalSecEarn = Math.round(secRows.reduce((sum, r) => sum + (parseFloat(r.earnings) || 0), 0) * 100) / 100;
      const targetBName = secRows[0]?.targetBranchName || secRows[0]?.branchName || 'فرع الانتداب';
      const secRate = secRows[0]?.secondmentHourlyRate || secRows[0]?.shiftRate || secRows[0]?.hourlyRate || 0;

      if (totalSecH <= 0 && secAllowanceAmt <= 0) return '';

      return `
          <div style="margin-bottom: 8px; page-break-inside: avoid; border: 1.5px solid #2563eb; border-radius: 6px; overflow: hidden; background: #fff;">
            <div style="background: #eff6ff; padding: 4px 8px; border-bottom: 1.5px solid #2563eb; display: flex; justify-content: space-between; align-items: center;">
              <span style="font-weight: 800; color: #1d4ed8; font-size: 10px;">
                🔄 بيان مستحقات وبدلات فترة الانتداب الرسمية: <strong>${targetBName}</strong>
              </span>
              <span style="font-size: 8.5px; color: #1e40af; font-weight: bold; background: #dbeafe; padding: 1px 6px; border-radius: 4px;">
                معيار أجور الصيدليات المعتمد (/26)
              </span>
            </div>
            <table style="width: 100%; border-collapse: collapse; font-size: 9px; text-align: center;">
              <thead>
                <tr style="background: #f8fafc; color: #334155; font-weight: 800;">
                  <th style="padding: 2.5px; width: 40%;">البند المحاسبي المعتمد</th>
                  <th style="padding: 2.5px; width: 22%;">ساعات العمل / التفاصيل</th>
                  <th style="padding: 2.5px; width: 18%;">سعر الساعة المعتمد</th>
                  <th style="padding: 2.5px; width: 20%;">إجمالي الاستحقاق</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td style="padding: 2.5px; border: 1px solid #e2e8f0; font-weight: bold; text-align: right; padding-right: 6px;">
                    مستحقات فترة الانتداب بفرع (${targetBName})
                  </td>
                  <td style="padding: 2.5px; border: 1px solid #e2e8f0; font-weight: bold; color: #1d4ed8;">
                    ${fmt(totalSecH)} ساعة (${secRows.length} وردية)
                  </td>
                  <td style="padding: 2.5px; border: 1px solid #e2e8f0; font-weight: bold;">
                    ${fmt(secRate)} ج.م/س
                  </td>
                  <td style="padding: 2.5px; border: 1px solid #e2e8f0; font-weight: bold; color: #15803d;">
                    ${fmt(totalSecEarn)} ج.م
                  </td>
                </tr>
                ${secAllowanceAmt > 0 ? `
                  <tr style="background: #f0fdf4;">
                    <td style="padding: 2.5px; border: 1px solid #e2e8f0; font-weight: bold; text-align: right; padding-right: 6px;">
                      بدل انتداب إضافي مقرر (تكليف تشغيلي)
                    </td>
                    <td style="padding: 2.5px; border: 1px solid #e2e8f0; color: #64748b;">
                      مقرر الدورة
                    </td>
                    <td style="padding: 2.5px; border: 1px solid #e2e8f0; color: #64748b;">
                      مبلغ مقطوع
                    </td>
                    <td style="padding: 2.5px; border: 1px solid #e2e8f0; font-weight: bold; color: #047857;">
                      +${fmt(secAllowanceAmt)} ج.م
                    </td>
                  </tr>
                ` : ''}
              </tbody>
              <tfoot>
                <tr style="background: #f1f5f9; font-weight: 800;">
                  <td colspan="3" style="padding: 2.5px 6px; text-align: right; color: #1e40af;">
                    إجمالي مستحقات وبدلات فترة الانتداب:
                  </td>
                  <td style="padding: 2.5px; color: #1d4ed8; font-size: 9.5px;">
                    ${fmt(totalSecEarn + secAllowanceAmt)} ج.م
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        `;
    })()}

      <!-- Fixed Salary Logic 2 Deficit Days & Logic 3 Strict Attendance Tables -->
      ${fixedDisplay.logic2DeficitRows.length > 0 ? `
        <div style="margin-bottom: 8px; page-break-inside: avoid;">
          <div style="font-weight: 800; color: #991b1b; font-size: 11px; margin-bottom: 3px; display: flex; justify-content: space-between; align-items: center;">
            <span>⏳ أيام نقص الساعات المعتمدة (المنطق 2 — ${fixedDisplay.logic2DeficitRows.length} يوم):</span>
            <span style="font-size: 9.5px; color: #991b1b; font-weight: bold;">إجمالي الخصم: -${fmt(summary.fixedHoursDeficitDeduction || 0)} ج.م</span>
          </div>
          <table style="width: 100%; border-collapse: collapse; font-size: 9.5px; text-align: center;">
            <thead>
              <tr style="background: #fee2e2; color: #991b1b; font-weight: 800;">
                <th style="padding: 2.5px;">اليوم والتاريخ</th>
                <th style="padding: 2.5px;">الحد الأدنى</th>
                <th style="padding: 2.5px;">الصافي الفعلي</th>
                <th style="padding: 2.5px;">الحالة والسبب</th>
                <th style="padding: 2.5px;">الخصم</th>
              </tr>
            </thead>
            <tbody>
              ${fixedDisplay.logic2DeficitRows.map((dRow) => `
                <tr style="background: ${dRow.hoursDeficitStatus === 'rejected' ? '#fff5f5' : '#fffbeb'};">
                  <td style="padding: 2px; border: 1px solid #fca5a5; font-weight: bold;">${dRow.dayName} ${dRow.date}</td>
                  <td style="padding: 2px; border: 1px solid #fca5a5;">${dRow.requiredHours} س</td>
                  <td style="padding: 2px; border: 1px solid #fca5a5; font-weight: bold;">${dRow.actualWorkedHours} س</td>
                  <td style="padding: 2px; border: 1px solid #fca5a5; font-weight: bold; color: ${dRow.hoursDeficitStatus === 'rejected' ? '#dc2626' : '#d97706'};">
                    ${dRow.hoursDeficitStatus === 'rejected' ? FIXED_HOURS_DEFICIT_REJECTION_TEXT : dRow.reason}
                  </td>
                  <td style="padding: 2px; border: 1px solid #fca5a5; font-weight: bold; color: #dc2626;">-${fmt(dRow.deductionAmount)} ج.م</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      ` : ''}

      ${fixedDisplay.logic3StrictRows.length > 0 ? `
        <div style="margin-bottom: 8px; page-break-inside: avoid;">
          <div style="font-weight: 800; color: #92400e; font-size: 11px; margin-bottom: 3px; display: flex; justify-content: space-between; align-items: center;">
            <span>⏱️ تفاصيل الالتزام الصارم بدقائق التأخير والخروج المبكر (المنطق 3):</span>
            <span style="font-size: 9.5px; color: #92400e; font-weight: bold;">خصم الدقائق: -${fmt(summary.fixedStrictTimeDeduction || 0)} ج.م${summary.tieredLateDeduction > 0 ? ` + لائحة: -${fmt(summary.tieredLateDeduction)} ج.م` : ''}</span>
          </div>
          <table style="width: 100%; border-collapse: collapse; font-size: 9px; text-align: center;">
            <thead>
              <tr style="background: #fefce8; color: #854d0e; font-weight: 800;">
                <th style="padding: 2.5px;">التاريخ</th>
                <th style="padding: 2.5px;">بداية الشيفت</th>
                <th style="padding: 2.5px;">بصمة الدخول</th>
                <th style="padding: 2.5px;">دقائق التأخير وخصمها</th>
                <th style="padding: 2.5px;">نهاية الشيفت</th>
                <th style="padding: 2.5px;">بصمة الخروج</th>
                <th style="padding: 2.5px;">دقائق الخروج المبكر وخصمها</th>
                ${fixedDisplay.enableLatePenaltyPolicy ? '<th style="padding: 2.5px;">لائحة التأخير</th>' : ''}
              </tr>
            </thead>
            <tbody>
              ${fixedDisplay.logic3StrictRows.map((sRow) => `
                <tr>
                  <td style="padding: 2px; border: 1px solid #fde68a; font-weight: bold;">${sRow.date}</td>
                  <td style="padding: 2px; border: 1px solid #fde68a; color: #2563eb;">${sRow.scheduledStart}</td>
                  <td style="padding: 2px; border: 1px solid #fde68a; font-weight: bold;">${sRow.timeIn}</td>
                  <td style="padding: 2px; border: 1px solid #fde68a; color: ${sRow.strictLateMinutes > 0 ? '#dc2626' : '#64748b'}; font-weight: bold;">
                    ${sRow.strictLateMinutes > 0 ? `${sRow.strictLateMinutes} د (-${fmt(sRow.lateDeductionAmount)} ج.م)` : '—'}
                  </td>
                  <td style="padding: 2px; border: 1px solid #fde68a; color: #2563eb;">${sRow.scheduledEnd}</td>
                  <td style="padding: 2px; border: 1px solid #fde68a; font-weight: bold;">${sRow.timeOut}</td>
                  <td style="padding: 2px; border: 1px solid #fde68a; color: ${sRow.strictEarlyMinutes > 0 ? '#dc2626' : '#64748b'}; font-weight: bold;">
                    ${sRow.strictEarlyMinutes > 0 ? `${sRow.strictEarlyMinutes} د (-${fmt(sRow.earlyDeductionAmount)} ج.م)` : '—'}
                  </td>
                  ${fixedDisplay.enableLatePenaltyPolicy ? `
                    <td style="padding: 2px; border: 1px solid #fde68a; color: ${sRow.tieredLateDeduction > 0 ? '#c2410c' : '#64748b'}; font-weight: bold;">
                      ${sRow.tieredLateDeduction > 0 ? `-${fmt(sRow.tieredLateDeduction)} ج.م` : '—'}
                    </td>
                  ` : ''}
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      ` : ''}

      <!-- Late Penalties Table (If exists) -->
      ${latePenaltyItems.length > 0 ? `
        <div style="margin-bottom: 8px; page-break-inside: avoid;">
          <div style="font-weight: 800; color: #c2410c; font-size: 11px; margin-bottom: 3px; display: flex; justify-content: space-between; align-items: center;">
            <span>⏱️ ثانياً: وقائع وجزاءات التأخير اللائحي (${latePenaltyItems.length} واقعة):</span>
            <span style="font-size: 9.5px; color: #c2410c; font-weight: bold;">إجمالي الخصم اللائحي: -${fmt(tieredLateDisplay.amount)} ج.م (${tieredLateDisplay.minutes} دقيقة)</span>
          </div>
          <table style="width: 100%; border-collapse: collapse; font-size: 9.5px; text-align: center;">
            <thead>
              <tr style="background: #ffedd5; color: #9a3412; font-weight: 800;">
                <th style="padding: 2.5px;">التاريخ</th>
                <th style="padding: 2.5px;">الشيفت</th>
                <th style="padding: 2.5px;">الحضور</th>
                <th style="padding: 2.5px;">التأخير</th>
                <th style="padding: 2.5px;">الفئة</th>
                <th style="padding: 2.5px;">الجزاء اللائحي</th>
                <th style="padding: 2.5px;">دقائق الخصم</th>
                <th style="padding: 2.5px;">مبلغ الخصم</th>
              </tr>
            </thead>
            <tbody>
              ${latePenaltyItems.map((inc) => `
                <tr>
                  <td style="padding: 2px; border: 1px solid #fed7aa; font-weight: bold;">${inc.date}</td>
                  <td style="padding: 2px; border: 1px solid #fed7aa; color: #2563eb;">${inc.scheduledStartTime}</td>
                  <td style="padding: 2px; border: 1px solid #fed7aa; font-weight: bold;">${inc.actualPunchInTime}</td>
                  <td style="padding: 2px; border: 1px solid #fed7aa; color: #ea580c; font-weight: bold;">${inc.lateMinutes} د</td>
                  <td style="padding: 2px; border: 1px solid #fed7aa;">${inc.tierName} (#${inc.occurrenceNumber})</td>
                  <td style="padding: 2px; border: 1px solid #fed7aa; color: ${inc.deductionMinutes > 0 ? '#dc2626' : '#16a34a'}; font-weight: bold;">${inc.actionLabel}</td>
                  <td style="padding: 2px; border: 1px solid #fed7aa;">${inc.deductionMinutes > 0 ? `${inc.deductionMinutes} د` : '—'}</td>
                  <td style="padding: 2px; border: 1px solid #fed7aa; font-weight: bold; color: #dc2626;">-${fmt(inc.amount)} ج.م</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      ` : ''}

      <!-- Loans and Credit Meds Table (If exists or deferred) -->
      ${(empLoans.length > 0 || deferredLoans.length > 0) ? `
        <div style="margin-bottom: 8px; page-break-inside: avoid;">
          <div style="font-weight: 800; color: #991b1b; font-size: 11px; margin-bottom: 3px; display: flex; justify-content: space-between; align-items: center;">
            <span>💳 ثالثاً: السلف ومشتريات الأدوية والأقساط (${empLoans.length} مخصوم${deferredLoans.length > 0 ? ` + ${deferredLoans.length} مؤجل` : ''}):</span>
            <span style="font-size: 9.5px; color: #991b1b; font-weight: bold;">إجمالي المخصوم بالشهر: -${fmt(summary.loansDeduction || 0)} ج.م</span>
          </div>
          <table style="width: 100%; border-collapse: collapse; font-size: 9.5px; text-align: center;">
            <thead>
              <tr style="background: #fee2e2; color: #991b1b; font-weight: 800;">
                <th style="padding: 2.5px;">البيان</th>
                <th style="padding: 2.5px;">التاريخ</th>
                <th style="padding: 2.5px;">أصل المبلغ</th>
                <th style="padding: 2.5px;">المسدد سابقاً</th>
                <th style="padding: 2.5px;">المخصوم بهذا الشهر</th>
                <th style="padding: 2.5px;">المتبقي بعد الخصم</th>
              </tr>
            </thead>
            <tbody>
              ${empLoans.map((l) => `
                <tr>
                  <td style="padding: 2px; border: 1px solid #fca5a5; font-weight: bold;">${l.typeLabel}</td>
                  <td style="padding: 2px; border: 1px solid #fca5a5;">${l.date}</td>
                  <td style="padding: 2px; border: 1px solid #fca5a5;">${fmt(l.totalAmount)} ج.م</td>
                  <td style="padding: 2px; border: 1px solid #fca5a5; color: #16a34a;">${fmt(l.paidAmount)} ج.م</td>
                  <td style="padding: 2px; border: 1px solid #fca5a5; font-weight: bold; color: #dc2626;">-${fmt(l.deductedThisMonth)} ج.م</td>
                  <td style="padding: 2px; border: 1px solid #fca5a5; font-weight: bold; color: #b91c1c;">${fmt(l.remainingBalance)} ج.م</td>
                </tr>
              `).join('')}
              ${deferredLoans.map((dl) => `
                <tr style="background: #fffbeb;">
                  <td style="padding: 2px; border: 1px solid #fcd34d; font-weight: bold; color: #92400e;">${dl.typeLabel} — ⏸️ تم التأجيل إلى شهر ${dl.deferredTo}</td>
                  <td style="padding: 2px; border: 1px solid #fcd34d;">${dl.date}</td>
                  <td style="padding: 2px; border: 1px solid #fcd34d;">${fmt(dl.totalAmount)} ج.م</td>
                  <td style="padding: 2px; border: 1px solid #fcd34d; color: #16a34a;">${fmt(dl.paidAmount)} ج.م</td>
                  <td style="padding: 2px; border: 1px solid #fcd34d; font-weight: bold; color: #b45309;">0.00 ج.م (مؤجلة)</td>
                  <td style="padding: 2px; border: 1px solid #fcd34d; font-weight: bold; color: #92400e;">${fmt(dl.remainingBalance)} ج.م</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      ` : ''}

      <!-- Absences Record Table (If exists) -->
      ${(!isVariableSchedule || isFixedSalaryMode) && absenceDayItems.length > 0 ? `
        <div style="margin-bottom: 8px; page-break-inside: avoid;">
          <div style="font-weight: 800; color: #b91c1c; font-size: 11px; margin-bottom: 3px; display: flex; justify-content: space-between; align-items: center;">
            <span>🚫 رابعاً: سجل أيام الغياب غير المبرر عن العمل (${absenceDayItems.length} يوم):</span>
            <span style="font-size: 9px; color: #b91c1c; font-weight: bold; background: #fee2e2; padding: 2px 8px; border-radius: 4px;">
              إجمالي خصم الغياب: -${fmt(totalAbsenceDeductionAmt)} ج.م (${totalAbsenceDaysCount} يوم)
            </span>
          </div>
          <table style="width: 100%; border-collapse: collapse; font-size: 9.5px; text-align: center;">
            <thead>
              <tr style="background: #fee2e2; color: #991b1b; font-weight: 800;">
                <th style="padding: 2.5px; width: 5%;">#</th>
                <th style="padding: 2.5px; width: 25%;">اليوم والتاريخ</th>
                <th style="padding: 2.5px; width: 22%;">الوردية المجدولة</th>
                <th style="padding: 2.5px; width: 18%;">قيمة الخصم</th>
                <th style="padding: 2.5px; width: 30%;">البيان / السبب</th>
              </tr>
            </thead>
            <tbody>
              ${absenceDayItems.map((item, idx) => `
                <tr style="background: #fff5f5;">
                  <td style="padding: 2px; border: 1px solid #fca5a5;">${idx + 1}</td>
                  <td style="padding: 2px; border: 1px solid #fca5a5; font-weight: bold; color: #b91c1c;">${item.dateRangeLabel || `${item.dayName} ${item.date}`}</td>
                  <td style="padding: 2px; border: 1px solid #fca5a5;">${item.scheduledShift}</td>
                  <td style="padding: 2px; border: 1px solid #fca5a5; font-weight: bold; color: ${item.effectColor};">${item.effectLabel}</td>
                  <td style="padding: 2px; border: 1px solid #fca5a5; font-size: 9px; text-align: right; padding-right: 4px; color: #7f1d1d;">${item.reason}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      ` : ''}

      <!-- Allowances, Bonuses, & Deductions Table (If exists) -->
      ${generalFinancialItems.length > 0 ? `
        <div style="margin-bottom: 8px; page-break-inside: avoid;">
          <div style="font-weight: 800; color: #0f766e; font-size: 11px; margin-bottom: 3px;">
            📝 خامساً: بيان البدلات الثابتة والمكافآت والجزاءات الإدارية والغياب (${generalFinancialItems.length} بند):
          </div>
          <table style="width: 100%; border-collapse: collapse; font-size: 9.5px; text-align: center;">
            <thead>
              <tr style="background: #f1f5f9; color: #334155; font-weight: 800;">
                <th style="padding: 2.5px; width: 22%;">نوع البند</th>
                <th style="padding: 2.5px; width: 18%;">الفترة / التاريخ</th>
                <th style="padding: 2.5px; width: 18%;">المبلغ</th>
                <th style="padding: 2.5px; width: 42%;">البيان والتفاصيل</th>
              </tr>
            </thead>
            <tbody>
              ${generalFinancialItems.map((item) => `
                <tr>
                  <td style="padding: 2px; border: 1px solid #cbd5e1; font-weight: bold; color: ${item.color};">${item.typeLabel}</td>
                  <td style="padding: 2px; border: 1px solid #cbd5e1;">${item.date}</td>
                  <td style="padding: 2px; border: 1px solid #cbd5e1; font-weight: bold; color: ${item.isPositive ? '#16a34a' : '#dc2626'};">
                    ${item.isPositive ? '+' : '-'}${fmt(item.amount)} ج.م
                  </td>
                  <td style="padding: 2px; border: 1px solid #cbd5e1; text-align: right; padding-right: 6px;">${item.details}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      ` : ''}

      <!-- Financial Final Summary Box -->
      <div style="background: #0f766e; color: #fff; border-radius: 6px; padding: 6px 12px; margin-bottom: 8px; page-break-inside: avoid;">
        <div style="display: flex; justify-content: space-between; align-items: center; border-bottom: 1px solid rgba(255,255,255,0.25); padding-bottom: 3px; margin-bottom: 3px;">
          <span style="font-size: 11.5px; font-weight: 800;">🏆 الملخص المالي النهائي لشهر ${fullMonthLabel}:</span>
          <span style="font-size: 13.5px; font-weight: 900; background: rgba(255,255,255,0.2); padding: 2px 10px; border-radius: 4px;">
            صافي المرتب المستحق: ${fmt(netSalary)} ج.م
          </span>
        </div>
        <div style="display: grid; grid-template-columns: repeat(4, 1fr); gap: 3px; font-size: 10px;">
          <div>الأساسي: <strong>${fmt(baseEarnings)} ج.م</strong></div>
          <div>الإضافي: <strong>+${fmt(summary.overtimeEarnings || 0)} ج.م</strong></div>
          <div>البدلات: <strong>+${fmt(totalAllowances)} ج.م</strong></div>
          <div>المكافآت: <strong>+${fmt(totalBonus)} ج.م</strong></div>
          ${fixedDisplay.isFixedSalary && summary.fixedStrictTimeDeduction > 0 ? `
            <div>التزام صارم: <strong>-${fmt(summary.fixedStrictTimeDeduction)} ج.م</strong></div>
            ${tieredLateDisplay.amount > 0 ? `<div>تأخيرات لائحية: <strong>-${fmt(tieredLateDisplay.amount)} ج.م</strong></div>` : ''}
          ` : `<div>تأخيرات: <strong>-${fmt(summary.lateDeduction || 0)} ج.م</strong></div>`}
          <div>غيابات: <strong>-${fmt(summary.absenceDeduction || 0)} ج.م</strong></div>
          ${summary.unpaidLeaveDeduction > 0 ? `<div>بدون أجر: <strong>-${fmt(summary.unpaidLeaveDeduction)} ج.م</strong></div>` : ''}
          ${summary.fixedHoursDeficitDeduction > 0 ? `<div>عجز ساعات: <strong>-${fmt(summary.fixedHoursDeficitDeduction)} ج.م</strong></div>` : ''}
          <div>سلف وأدوية: <strong>-${fmt(summary.loansDeduction || summary.loanDeduction || 0)} ج.م</strong></div>
          ${summary.manualDeduction > 0 ? `<div>جزاءات/عجز: <strong>-${fmt(summary.manualDeduction)} ج.م</strong></div>` : ''}
          <div>إجمالي الخصومات: <strong>-${fmt(totalDeduction)} ج.م</strong></div>
        </div>
      </div>

      <!-- Signatures Block -->
      <div style="display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; text-align: center; font-size: 10.5px; margin-top: 6px; page-break-inside: avoid;">
        <div style="border: 1px solid #cbd5e1; border-radius: 6px; padding: 5px;">
          <div style="font-weight: 800; color: #0f172a; margin-bottom: 18px;">توقيع الموظف المستلم</div>
          <div style="border-top: 1px dotted #94a3b8; padding-top: 2px; font-size: 10px;">${emp?.name}</div>
        </div>
        <div style="border: 1px solid #cbd5e1; border-radius: 6px; padding: 5px;">
          <div style="font-weight: 800; color: #0f172a; margin-bottom: 18px;">توقيع الإدارة المالية</div>
          <div style="border-top: 1px dotted #94a3b8; padding-top: 2px; font-size: 10px;">المحاسب المالي والختم</div>
        </div>
        <div style="border: 1px solid #cbd5e1; border-radius: 6px; padding: 5px;">
          <div style="font-weight: 800; color: #0f172a; margin-bottom: 18px;">اعتماد المدير العام</div>
          <div style="border-top: 1px dotted #94a3b8; padding-top: 2px; font-size: 10px;">${gmName}</div>
        </div>
      </div>

    </div>
  `;
}

function prepareOfficialPayslipBodyHTML({
  emp,
  month,
  shifts = [],
  adjustments = [],
  branches = [],
  orgSettings = {},
  summary = null,
  computeEmpSummary = null,
  selectedBranchId = null,
  state = {},
  printFitMode = 'single_page',
  forHeadlessPdf = false
}) {
  const targetMonth = month || new Date().toISOString().slice(0, 7);
  const [y, m] = targetMonth.split('-');
  const monthName = AR_MONTHS[parseInt(m, 10) - 1] || m;
  const fullMonthLabel = `${monthName} ${y}`;

  // Cutoff dates calculation via Period Engine
  const effectiveOrgSettings = Object.keys(orgSettings).length > 0 ? orgSettings : (state.orgSettings || {});
  const cycleRange = getCycleDateRange(targetMonth, effectiveOrgSettings);
  const startCutoff = cycleRange.startDate;
  const endCutoff = cycleRange.endDate;

  // Filter & deduplicate shifts strictly matching payrollSummaryEngine
  const allShifts = shifts.length > 0 ? shifts : (state.shifts || []);
  const rawEmpShifts = allShifts.filter((s) =>
    !isCancelledOrRejectedShift(s) &&
    (String(s.employeeId) === String(emp.id) || (emp.code && (String(s.employeeId) === String(emp.code) || String(s.employeeCode) === String(emp.code)))) &&
    s.date >= startCutoff &&
    s.date <= endCutoff &&
    (!selectedBranchId || isBranchMatch(s.branchId, { id: selectedBranchId }))
  );
  const empShifts = deduplicateShiftClusters(rawEmpShifts, { windowMinutes: 60, groupByBranch: true })
    .sort((a, b) => {
      const dComp = String(a.date || '').localeCompare(String(b.date || ''));
      if (dComp !== 0) return dComp;
      return String(a.timeIn || '').localeCompare(String(b.timeIn || ''));
    });

  const allAdjs = adjustments.length > 0 ? adjustments : (state.adjustments || []);
  const empAdjs = allAdjs.filter((a) =>
    (String(a.employeeId) === String(emp.id) || a.employeeId === 'all') &&
    a.date >= startCutoff &&
    a.date <= endCutoff
  );

  // Compute summary if not provided
  let calculatedSummary = summary;
  const cycleFilterFn = (d) => {
    if (!d) return false;
    const dStr = String(d).slice(0, 10);
    return dStr >= startCutoff && dStr <= endCutoff;
  };
  if (!calculatedSummary && typeof computeEmpSummary === 'function') {
    calculatedSummary = computeEmpSummary(emp.id, cycleFilterFn, targetMonth, selectedBranchId);
  } else if (!calculatedSummary && typeof state.computeEmpSummary === 'function') {
    calculatedSummary = state.computeEmpSummary(emp.id, cycleFilterFn, targetMonth, selectedBranchId);
  }

  if (!calculatedSummary) {
    calculatedSummary = { hours: 0, dailyRate: 0, rate: 0, baseEarnings: 0, totalBonus: 0, totalDeduction: 0, absenceDeduction: 0, netSalary: 0, perBranch: {} };
  }

  const mappedShiftsForPrint = empShifts.map((s) => {
    const effHours = getEffectiveShiftHours(s, state);
    const hasPerm = isApprovedPermissionForDate(emp.id, s.date, state);
    return {
      ...s,
      dayName: arabicWeekday(s.date),
      hours: effHours,
      regularHours: effHours,
      hasPermission: hasPerm
    };
  });

  // في وضع التوليد الصامت للـ PDF نتجنب الروابط النسبية التي قد تعطل Chromium
  const safeOrgSettings = forHeadlessPdf && effectiveOrgSettings.logoUrl && !/^(data:image\/|https?:\/\/)/i.test(effectiveOrgSettings.logoUrl)
    ? { ...effectiveOrgSettings, logoUrl: '' }
    : effectiveOrgSettings;

  const bodyHtml = generateOfficialPayslipHTML({
    emp,
    month: targetMonth,
    shifts: mappedShiftsForPrint,
    adjustments: empAdjs,
    branches: branches.length > 0 ? branches : (state.branches || []),
    orgSettings: safeOrgSettings,
    summary: calculatedSummary,
    startCutoff,
    endCutoff,
    fullMonthLabel,
    selectedBranchId,
    state,
    printFitMode
  });

  return { bodyHtml, fullMonthLabel };
}

/**
 * دالة موحدة لتجهيز وبناء وثيقة HTML الكاملة لكشف المرتب والبصمات الرسمي (A4)
 * صالحة للطباعة المباشرة وللتحويل إلى PDF عبر Electron أو خادم الواتساب
 */
export function buildOfficialPayslipDocumentHTML(params) {
  if (!params?.emp) return '';
  const { bodyHtml, fullMonthLabel } = prepareOfficialPayslipBodyHTML(params);
  const documentTitle = `كشف مرتب - ${params.emp.name} - ${fullMonthLabel}`;
  const fontLinks = params.forHeadlessPdf
    ? ''
    : `<link rel="preconnect" href="https://fonts.googleapis.com">
      <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
      <link href="https://fonts.googleapis.com/css2?family=Cairo:wght@400;600;700;800;900&family=Tajawal:wght@400;500;700;800&display=swap" rel="stylesheet">`;

  return `<!DOCTYPE html>
<html dir="rtl" lang="ar">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${documentTitle}</title>
  ${fontLinks}
  <style>
    @page {
      size: A4 portrait;
      margin: 4mm 5mm;
    }
    * {
      box-sizing: border-box;
      -webkit-print-color-adjust: exact !important;
      print-color-adjust: exact !important;
    }
    html, body {
      margin: 0;
      padding: 0;
      background: #ffffff !important;
      color: #0f172a !important;
      font-family: 'Cairo', 'Noto Sans Arabic', 'Noto Kufi Arabic', 'Tajawal', 'Segoe UI', Tahoma, sans-serif !important;
      direction: rtl;
      text-align: right;
      font-size: 11px;
      line-height: 1.4;
      width: 100%;
      -webkit-font-smoothing: antialiased;
      text-rendering: optimizeLegibility;
    }
    table {
      width: 100%;
      border-collapse: collapse;
    }
    th, td {
      border: 1px solid #cbd5e1;
      padding: 3px 5px;
    }
    .no-print {
      display: none !important;
    }
  </style>
</head>
<body>
  ${bodyHtml}
</body>
</html>`;
}

/**
 * دالة الطباعة المباشرة لكشف مفردات المرتب والبصمات في نافذة منعزلة نظيفة تماماً
 * مطابقة لنظام طباعة عقد العمل الفردي الموحد بنسبة 100%
 */
export function printEmployeePayslipDirect(params) {
  if (!params?.emp) return;
  const { bodyHtml, fullMonthLabel } = prepareOfficialPayslipBodyHTML({ ...params, forHeadlessPdf: false });
  triggerDirectPrint(bodyHtml, `كشف مرتب - ${params.emp.name} - ${fullMonthLabel}`);
}

/**
 * توليد كود HTML ملكي ورسمي بالهوية المؤسسية الكاملة لقرار الانتداب أو النقل بين الفروع
 * يدعم الترويسة الديناميكية من إعدادات المؤسسة، رمز QR/Barcode المشفر، جدول الورديات المعتمد، والأختام الرسمية
 */
export function generateSecondmentDecisionHTML({
  secondment,
  employee = null,
  state = {},
  options = {}
}) {
  if (!secondment) return '';

  const orgSettings = state?.orgSettings || state?.settings || options?.orgSettings || {};
  const companyName = options?.companyName || orgSettings?.companyName || orgSettings?.orgName || state?.companyName || 'مجموعة الصيدليات الطبية';
  const logoUrl = orgSettings?.logoUrl || orgSettings?.logo || options?.logoUrl || '';
  const hrManagerName = orgSettings?.hrManagerName || orgSettings?.hrManager || 'إدارة الموارد البشرية';

  const emp = employee || (state?.employees || []).find(e => String(e.id) === String(secondment.employeeId)) || {};
  const empName = emp.displayName || emp.name || secondment.employeeName || 'عضو الكادر المهني';
  const empCode = emp.code || secondment.employeeCode || '—';
  const empNationalId = emp.nationalId || emp.national_id || '—';
  const empJobTitle = emp.jobTitle || 'صيدلي';
  const empPhone = emp.phone || emp.phoneNumber || emp.mobile || '—';

  const homeBranchName = secondment.homeBranchName || (state?.branches || []).find(b => String(b.id) === String(secondment.homeBranchId || emp.branchId))?.name || emp.branchName || 'الفرع الأساسي';
  const targetBranchName = secondment.targetBranchName || (state?.branches || []).find(b => String(b.id) === String(secondment.targetBranchId))?.name || 'الفرع المستضيف';

  const isPermanent = secondment.assignmentType === 'permanent_transfer' || secondment.status === 'TRANSFERRED';
  const isOpenEnded = secondment.assignmentType === 'open_ended';

  const decisionTypeLabel = isPermanent
    ? 'قرار إداري بنقل دائم وتعديل مقر العمل'
    : (isOpenEnded ? 'قرار إداري بانتداب مفتوح المدة' : 'قرار إداري بانتداب محدد المدة');

  const cleanSerial = (() => {
    const raw = String(secondment.decisionNumber || secondment.id || '1');
    const digits = raw.replace(/[^0-9]/g, '');
    const num = digits ? digits.slice(-5) : '00125';
    return num.padStart(5, '0');
  })();
  const issueYear = secondment.startDate ? String(secondment.startDate).slice(0, 4) : new Date().getFullYear();
  const decisionNumber = (options.decisionNumber && !options.decisionNumber.includes('emp') && !options.decisionNumber.includes('sec_') && !options.decisionNumber.includes('ADM-17'))
    ? options.decisionNumber
    : (isPermanent ? `ADM-TRF-${issueYear}-${cleanSerial}` : `ADM-SEC-${issueYear}-${cleanSerial}`);
  const issueDateFormatted = new Date().toLocaleDateString('ar-EG', { year: 'numeric', month: 'long', day: 'numeric' });

  // حساب معدلات الأجور
  const rawHourlyRate = parseFloat(secondment.hourlyRate) || 0;
  const rawMonthlyRate = parseFloat(secondment.monthlyHourlyRate) || (rawHourlyRate >= 150 ? rawHourlyRate : 0);
  const workHours = parseFloat(emp.workHoursPerDay || emp.workHours) || 8;
  const isMonthlyRateStandard = rawMonthlyRate >= 150 || rawHourlyRate >= 150;
  const effectiveMonthlyHourlyRate = isMonthlyRateStandard ? (rawMonthlyRate || rawHourlyRate) : 0;
  const effectiveDailyRate = effectiveMonthlyHourlyRate > 0 ? (effectiveMonthlyHourlyRate * workHours) / 26 : 0;
  const effectiveHourlyRate = effectiveMonthlyHourlyRate > 0 ? effectiveMonthlyHourlyRate / 26 : rawHourlyRate;

  const allowance = parseFloat(secondment.secondmentAllowance) || 0;
  const allowanceType = secondment.allowanceType === 'daily' ? 'يومياً' : (secondment.allowanceType === 'lump_sum' ? 'مقطوع' : 'شهرياً');

  const barcodeSvg = generateSvgBarcode(decisionNumber);
  const qrDataUrl = options.qrDataUrl || '';

  // جدول الورديات الأسبوعي
  const schedule = secondment.schedule || {};
  const isFixed = secondment.scheduleType === 'fixed' && typeof schedule === 'object';
  const weekdaysList = ['السبت', 'الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة'];

  return `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="UTF-8">
  <title>${decisionTypeLabel} - ${empName}</title>
  <style>
    @page {
      size: A4 portrait;
      margin: 8mm 10mm;
    }
    * {
      box-sizing: border-box;
      margin: 0;
      padding: 0;
      -webkit-print-color-adjust: exact !important;
      print-color-adjust: exact !important;
    }
    body {
      font-family: 'Cairo', 'Segoe UI', Tahoma, sans-serif;
      background: #ffffff;
      color: #0f172a;
      line-height: 1.5;
      padding: 10px;
      direction: rtl;
    }
    .decision-container {
      border: 2px solid #0f766e;
      border-radius: 12px;
      padding: 20px 24px;
      background: #ffffff;
      position: relative;
      box-shadow: 0 4px 12px rgba(15, 118, 110, 0.06);
    }
    .header-bar {
      display: flex;
      justify-content: space-between;
      align-items: center;
      border-bottom: 2px solid #0f766e;
      padding-bottom: 14px;
      margin-bottom: 16px;
    }
    .company-info {
      display: flex;
      align-items: center;
      gap: 12px;
    }
    .company-logo {
      max-height: 54px;
      max-width: 120px;
      object-fit: contain;
    }
    .company-title {
      font-size: 19px;
      font-weight: 900;
      color: #0f766e;
      margin: 0;
    }
    .company-subtitle {
      font-size: 11.5px;
      color: #475569;
      font-weight: 600;
    }
    .meta-box {
      text-align: left;
      font-size: 11.5px;
      color: #334155;
      line-height: 1.6;
    }
    .title-banner {
      text-align: center;
      background: linear-gradient(135deg, #f0fdf4 0%, #ecfdf5 100%);
      border: 1.5px solid #a7f3d0;
      border-radius: 8px;
      padding: 10px 14px;
      margin-bottom: 16px;
    }
    .title-banner h2 {
      font-size: 17px;
      font-weight: 900;
      color: #065f46;
      margin: 0;
    }
    .title-banner p {
      font-size: 12px;
      color: #047857;
      margin-top: 4px;
      font-weight: 700;
    }
    .grid-two {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 12px;
      margin-bottom: 14px;
    }
    .card-box {
      background: #f8fafc;
      border: 1px solid #cbd5e1;
      border-radius: 8px;
      padding: 12px 14px;
      font-size: 12px;
    }
    .card-box h3 {
      font-size: 12.5px;
      font-weight: 800;
      color: #0f766e;
      border-bottom: 1px dashed #cbd5e1;
      padding-bottom: 5px;
      margin-bottom: 8px;
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .field-row {
      display: flex;
      justify-content: space-between;
      margin-bottom: 6px;
    }
    .field-label {
      color: #64748b;
      font-weight: 600;
    }
    .field-val {
      color: #0f172a;
      font-weight: 700;
    }
    .badge {
      display: inline-block;
      padding: 2px 7px;
      border-radius: 4px;
      font-size: 10.5px;
      font-weight: 700;
    }
    .badge-primary { background: #e0f2fe; color: #0369a1; border: 1px solid #bae6fd; }
    .badge-success { background: #dcfce7; color: #15803d; border: 1px solid #bbf7d0; }
    .badge-purple { background: #f3e8ff; color: #7e22ce; border: 1px solid #e9d5ff; }
    .table-section {
      margin-bottom: 14px;
    }
    .table-section h3 {
      font-size: 12.5px;
      font-weight: 800;
      color: #0f766e;
      margin-bottom: 6px;
    }
    table.schedule-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 11px;
      text-align: center;
    }
    table.schedule-table th {
      background: #f1f5f9;
      color: #334155;
      font-weight: 800;
      padding: 5px;
      border: 1px solid #cbd5e1;
    }
    table.schedule-table td {
      padding: 5px;
      border: 1px solid #cbd5e1;
      font-weight: 600;
    }
    .articles-section {
      background: #fafaf9;
      border: 1px solid #e7e5e4;
      border-radius: 8px;
      padding: 12px 14px;
      margin-bottom: 14px;
      font-size: 11.5px;
      line-height: 1.6;
    }
    .articles-section h3 {
      font-size: 12px;
      font-weight: 800;
      color: #44403c;
      margin-bottom: 6px;
    }
    .article-item {
      margin-bottom: 5px;
      color: #1c1917;
    }
    .article-item strong {
      color: #0f766e;
    }
    .signatures-grid {
      display: grid;
      grid-template-columns: repeat(3, 1fr) 140px;
      gap: 8px;
      align-items: center;
      margin-top: 14px;
      padding-top: 10px;
      border-top: 1.5px dashed #cbd5e1;
    }
    .sig-box {
      text-align: center;
      font-size: 11.5px;
      color: #334155;
    }
    .sig-role {
      font-weight: 800;
      margin-bottom: 4px;
      color: #0f766e;
    }
    .sig-name {
      font-size: 11px;
      color: #64748b;
      margin-bottom: 18px;
    }
    .sig-line {
      border-bottom: 1px solid #94a3b8;
      width: 80%;
      margin: 0 auto;
    }
    .official-seal {
      width: 110px;
      height: 110px;
      border: 3px double #0f766e;
      border-radius: 50%;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      text-align: center;
      padding: 6px;
      margin: 0 auto;
      color: #0f766e;
      transform: rotate(-5deg);
      opacity: 0.88;
    }
    .official-seal .seal-corp {
      font-size: 8.5px;
      font-weight: 900;
      line-height: 1.2;
    }
    .official-seal .seal-star {
      font-size: 12px;
      margin: 2px 0;
    }
    .official-seal .seal-status {
      font-size: 9.5px;
      font-weight: 800;
      background: #f0fdf4;
      padding: 1px 4px;
      border-radius: 3px;
    }
    .no-print {
      display: none !important;
    }
    @media print {
      body { padding: 0 !important; }
      .no-print { display: none !important; }
    }
  </style>
</head>
<body>
  <div class="decision-container">
    <!-- Header -->
    <div class="header-bar">
      <div class="company-info">
        ${logoUrl ? `<img src="${logoUrl}" class="company-logo" alt="Logo" />` : `<div style="width: 48px; height: 48px; border-radius: 10px; background: #ccfbf1; display: flex; align-items: center; justify-content: center; font-size: 24px;">🏥</div>`}
        <div>
          <h1 class="company-title">${companyName}</h1>
          <div class="company-subtitle">قطاع العمليات والتشغيل الصيدلي | إدارة الموارد البشرية وشؤون العاملين</div>
        </div>
      </div>
      <div class="meta-box">
        <div>رقم القرار: <strong style="color: #0f766e;">${decisionNumber}</strong></div>
        <div>تاريخ الإصدار: <strong>${issueDateFormatted}</strong></div>
        <div>كود الأمان: <strong>${secondment.id ? String(secondment.id).slice(-8) : 'SEC-AUTH'}</strong></div>
      </div>
    </div>

    <!-- Title Banner -->
    <div class="title-banner">
      <h2>${decisionTypeLabel}</h2>
      <p>صادر عن الإدارة العامة استناداً لمصلحة العمل ومتطلبات التغطية التشغيلية الدقيقة للفروع</p>
    </div>

    <!-- Grid Two Columns -->
    <div class="grid-two">
      <!-- Employee Profile -->
      <div class="card-box">
        <h3><span>👤</span> ${isPermanent ? '📋 بيانات قرار النقل الوظيفي والموظف المنقول' : '👤 بيانات الموظف المنتدب / المكلف'}</h3>
        <div class="field-row"><span class="field-label">الاسم رباعي:</span><span class="field-val">${empName}</span></div>
        <div class="field-row"><span class="field-label">كود الموظف:</span><span class="field-val">${empCode}</span></div>
        <div class="field-row"><span class="field-label">المسمى الوظيفي:</span><span class="field-val">${empJobTitle}</span></div>
        <div class="field-row"><span class="field-label">الرقم القومي:</span><span class="field-val">${empNationalId}</span></div>
        <div class="field-row"><span class="field-label">رقم الهاتف:</span><span class="field-val">${empPhone}</span></div>
      </div>

      <!-- Secondment Details -->
      <div class="card-box">
        <h3><span>🏢</span> ${isPermanent ? 'بيانات فرعي النقل وتاريخ سريان العمل' : 'بيانات الفرعين وفترة التكليف'}</h3>
        <div class="field-row"><span class="field-label">${isPermanent ? 'فرع العمل السابق:' : 'الفرع الأساسي (المُعير):'}</span><span class="field-val">${homeBranchName}</span></div>
        <div class="field-row"><span class="field-label">${isPermanent ? 'الفرع المنقول إليه (المقر الجديد):' : 'الفرع المُستضيف (المُكلف إليه):'}</span><span class="field-val" style="color: #0f766e;">${targetBranchName}</span></div>
        <div class="field-row"><span class="field-label">نوع القرار الإداري:</span>
          <span class="badge ${isPermanent ? 'badge-purple' : (isOpenEnded ? 'badge-primary' : 'badge-success')}">
            ${isPermanent ? 'نقل دائم ونهائي' : (isOpenEnded ? 'انتداب مفتوح المدة' : 'انتداب مؤقت محدد')}
          </span>
        </div>
        <div class="field-row"><span class="field-label">${isPermanent ? 'تاريخ سريان النقل الدائم والنهائي:' : 'تاريخ السريان:'}</span><span class="field-val">${secondment.startDate || '—'}</span></div>
        ${!isPermanent && secondment.endDate ? `<div class="field-row"><span class="field-label">تاريخ الانتهاء المقرر:</span><span class="field-val">${secondment.endDate}</span></div>` : ''}
        <div class="field-row"><span class="field-label">سبب التكليف:</span><span class="field-val">${secondment.reason || (isPermanent ? 'إعادة هيكلة وتوزيع الكوادر التشغيلية' : 'مصلحة العمل وحاجة التشغيل')}</span></div>
      </div>
    </div>

    <!-- Financial & Wages Policy (Pharmacy Standard) -->
    <div class="card-box" style="margin-bottom: 14px; background: #f0fdfa; border-color: #99f6e4;">
      <h3><span>💰</span> ${isPermanent ? 'المعاملة المالية والأجور المعتمدة بمقر العمل الجديد' : 'المعاملة المالية والأجور بالفرع المُستضيف (المعيار الصيدلي المعتمد)'}</h3>
      <div style="display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; margin-top: 6px;">
        <div>
          <span class="field-label" style="display:block; font-size:11px;">سعر الساعة الشهري المعتمد:</span>
          <span class="field-val" style="color: #0f766e; font-size: 13px;">${effectiveMonthlyHourlyRate > 0 ? `${effectiveMonthlyHourlyRate} ج.م` : 'الأجر الأساسي بالفرع'}</span>
        </div>
        <div>
          <span class="field-label" style="display:block; font-size:11px;">أجر اليوم المقابل (26 يوم):</span>
          <span class="field-val" style="color: #0f172a; font-size: 13px;">${effectiveDailyRate > 0 ? `${fmt(effectiveDailyRate)} ج.م` : 'وفق المسير الأساسي'}</span>
        </div>
        <div>
          <span class="field-label" style="display:block; font-size:11px;">أجر الساعة الفعلي المعتمد بالمسير:</span>
          <span class="field-val" style="color: #059669; font-size: 13px;">${effectiveHourlyRate > 0 ? `${fmt(effectiveHourlyRate)} ج.م / ساعة` : 'وفق الفرع'}</span>
        </div>
      </div>
      ${allowance > 0 ? `
        <div style="margin-top: 8px; padding-top: 6px; border-top: 1px dashed #99f6e4; font-size: 11.5px; color: #047857;">
          🎁 <strong>بدل انتداب إضافي مقرر:</strong> يُصرف للسيد المذكور مبلغ قدره <strong>(${allowance} ج.م)</strong> ${allowanceType} تقديراً للمسافة ومرونة التغطية التشغيلية.
        </div>
      ` : ''}
    </div>

    <!-- Work Schedule Section -->
    <div class="table-section">
      <h3><span>⏱️</span> جدول الورديات ومواعيد العمل المعتمدة بالفرع المُستضيف:</h3>
      ${isFixed ? `
        <table class="schedule-table">
          <thead>
            <tr>
              ${weekdaysList.map(d => `<th>${d}</th>`).join('')}
            </tr>
          </thead>
          <tbody>
            <tr>
              ${weekdaysList.map(d => {
    const conf = schedule[d] || {};
    const isOff = conf.isOff || conf.type === 'off';
    if (isOff) return `<td style="background: #f8fafc; color: #94a3b8;">راحة أسبوعية</td>`;
    const s = conf.start || '09:00';
    const e = conf.end || '17:00';
    const h = conf.hours || 8;
    return `<td style="background: #ffffff; color: #0f172a;">
                  <div>${s} - ${e}</div>
                  <div style="font-size: 10px; color: #0f766e; font-weight: 700;">(${h} س)</div>
                </td>`;
  }).join('')}
            </tr>
          </tbody>
        </table>
      ` : `
        <div style="background: #eff6ff; border: 1px solid #bfdbfe; border-radius: 6px; padding: 8px 12px; font-size: 12px; color: #1e40af;">
          ⏱️ <strong>نظام الدوام المتغير (Flex Roaming):</strong> يتم احتساب ساعات العمل الفعلي بناءً على البصمة الإلكترونية لماكينة الفرع المُستضيف، بما يلبي تغطية العجوزات والورديات الطارئة.
        </div>
      `}
    </div>

    <!-- Articles Section -->
    <div class="articles-section">
      <h3>⚖️ المواد والبنود الإدارية الإلزامية النافذة:</h3>
      <div class="article-item">
        <strong>المادة الأولى:</strong> ${isPermanent
      ? `يُنقل السيد المذكور أعلاه نهائياً من فرع (${homeBranchName}) إلى فرع (${targetBranchName}) اعتباراً من تاريخ (${secondment.startDate})، ويُعد الفرع المنقول إليه هو مقره الإداري والتشغيلي المعتمد لسجلاته وبصماته ومستحقاته، وتُلغى تبعيته التشغيلية للفرع السابق.`
      : `يُنتدب السيد المذكور أعلاه للعمل بفرع (${targetBranchName}) اعتباراً من (${secondment.startDate})${secondment.endDate ? ` وحتى تاريخ (${secondment.endDate})` : ' لفترة مفتوحة'}، ويخضع لإشراف إدارة الفرع المستضيف مع إتاحة الدوام التبادلي بالفرع الأصلي.`
    }
      </div>
      <div class="article-item">
        <strong>المادة الثانية:</strong> ${isPermanent
      ? `يتم نقل وتسجيل بصمة الموظف بجهاز بصمة الفرع الجديد (${targetBranchName})، وإلغاء صلاحياته بجهاز الفرع السابق مع الاحتفاظ التام بسجلاته التاريخية وحصر ساعات الحضور والانصراف بدقة واحتساب مستحقاته في مسير الرواتب الموحد.`
      : `يتم إدراج بيانات وبصمة الموظف في ماكينة البصمة البيومترية بالفرع المستضيف فور صدور القرار، وتُحصر ساعات حضوره وانصرافه بدقة ومطابقتها آلياً مع جداول التشغيل.`
    }
      </div>
      <div class="article-item">
        <strong>المادة الثالثة:</strong> ${isPermanent
      ? `تُصرف مستحقات الموظف في مسير الرواتب الموحد بأسعار فرعه السابق للفترة السابقة للنقل، وبأسعار مقره الجديد بدءاً من تاريخ سريان النقل، دون أي مساس بأقدميته أو حقوقه المكتسبة.`
      : `تُصرف مستحقات الموظف في مسير الرواتب الموحد مع مراعاة كافة المعاملات المالية المحددة أعلاه، ولا يترتب على هذا التكليف أي مساس بحقوقه في الأقدمية أو مستحقاته السابقة.`
    }
      </div>
      <div class="article-item">
        <strong>المادة الرابعة:</strong> يُعمل بهذا القرار من تاريخ صدوره، وعلى كافة الإدارات والجهات المعنية ومديري الفروع تنفيذه كلٌ فيما يخصه، وتُحفظ صورة منه بالملف الوظيفي للموظف.
      </div>
    </div>

    <!-- Signatures Grid -->
    <div class="signatures-grid">
      <div class="sig-box">
        <div class="sig-role">${isPermanent ? 'مدير فرع العمل السابق' : 'مدير الفرع الأساسي (المُعير)'}</div>
        <div class="sig-name">${homeBranchName}</div>
        <div class="sig-line"></div>
      </div>
      <div class="sig-box">
        <div class="sig-role">${isPermanent ? 'مدير مقر العمل الجديد' : 'مدير الفرع المُستضيف'}</div>
        <div class="sig-name">${targetBranchName}</div>
        <div class="sig-line"></div>
      </div>
      <div class="sig-box">
        <div class="sig-role">مدير عام الموارد البشرية</div>
        <div class="sig-name">${hrManagerName}</div>
        <div class="sig-line"></div>
      </div>
      <div>
        <div class="official-seal">
          <div class="seal-corp">${companyName}</div>
          <div class="seal-star">★ ★ ★</div>
          <div class="seal-status">معتمد رسمياً</div>
          <div style="font-size: 8px; margin-top: 2px;">HR & OPS</div>
        </div>
      </div>
    </div>

    <!-- Verification Barcode & Footer -->
    <div style="display: flex; justify-content: space-between; align-items: center; margin-top: 14px; padding-top: 8px; border-top: 1px solid #e2e8f0; font-size: 10px; color: #94a3b8;">
      <div>وثيقة رسمية مشفرة صادرة آلياً من المنظومة الإدارية — أي كشط أو تعديل يدوي يُبطل العمل بهذا القرار</div>
      <div style="display: flex; align-items: center; gap: 8px;">
        ${qrDataUrl ? `<img src="${qrDataUrl}" style="width: 44px; height: 44px; object-fit: contain;" alt="QR" />` : ''}
        <div>${barcodeSvg}</div>
      </div>
    </div>
  </div>
</body>
</html>`;
}




