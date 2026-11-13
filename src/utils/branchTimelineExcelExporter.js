/**
 * ⏱️ branchTimelineExcelExporter.js
 * مُصدر تقارير إكسل الذكي والمتكامل لمتابعة بصمات الفرع وتداخل الورديات (Branch Timeline & Overlap Exporter)
 * مبني باستخدام مكتبة ExcelJS مع دعم التنسيق العربي الكامل (RTL)، والمخطط الزمني البصري الملون (24H Visual Gantt)،
 * وتحليل تداخل الورديات والتسليم والتسلم، ومؤشرات التغطية الساعية.
 */

import ExcelJS from 'exceljs';
import { minutesToTime } from './branchTimelineEngine.js';

const THEME = {
  headerBg: '0F766E',       // زمردي داكن للترويسة الرئيسية
  subHeaderBg: '134E4A',    // زمردي أعمق
  tableHead: '1E293B',      // كحلي داكن لرؤوس الأعمدة
  white: 'FFFFFF',
  textDark: '0F172A',
  mutedText: '475569',
  borderGray: 'CBD5E1',
  altRowBg: 'F8FAFC',
  
  // ألوان شريط الحضور البصري في الإكسل
  regularShift: '10B981',   // أخضر زمردي
  activeShift: '0284C7',    // أزرق سماوي
  overnightShift: 'D97706', // كهرماني
  overlapShift: 'EA580C',   // برتقالي فاقع للتداخل
  lateShift: 'E11D48',      // وردي داكن
  closedHourBg: 'F1F5F9',   // رمادي فاتح لساعات الإغلاق
  
  // ألوان كروت الـ KPI
  kpiGreenBg: 'DCFCE7',
  kpiGreenText: '14532D',
  kpiRedBg: 'FEE2E2',
  kpiRedText: '991B1B',
  kpiBlueBg: 'E0F2FE',
  kpiBlueText: '075985',
  kpiAmberBg: 'FEF3C7',
  kpiAmberText: '92400E'
};

const THIN_BORDER = {
  top: { style: 'thin', color: { argb: THEME.borderGray } },
  left: { style: 'thin', color: { argb: THEME.borderGray } },
  bottom: { style: 'thin', color: { argb: THEME.borderGray } },
  right: { style: 'thin', color: { argb: THEME.borderGray } }
};

/**
 * دالة تصدير ملف الإكسل الكامل للمخطط الزمني للبصمات وتداخل الورديات
 */
export async function exportBranchTimelineExcel({
  timelineRows = [],
  currentBranch = null,
  selectedDate = '',
  branchOperatingHours = null,
  hourlyDensity = [],
  coverageMetrics = null,
  simultaneousOvertimeList = [],
  orgSettings = null,
  showToast = () => {}
}) {
  if (timelineRows.length === 0) {
    showToast('لا توجد بيانات موظفين لتصديرها لهذا اليوم', 'warning');
    return;
  }

  showToast('جاري إنشاء مصنف الإكسل البصري وتحليل التداخلات...', 'info');

  const wb = new ExcelJS.Workbook();
  wb.creator = orgSettings?.name || 'منظومة إدارة الصيدليات الموحدة';
  wb.lastModifiedBy = 'نظام الموارد البشرية وبصمات الفروع';
  wb.created = new Date();
  wb.modified = new Date();

  const branchName = currentBranch?.name || 'الفرع';
  const operatingLabel = branchOperatingHours?.label || '24 ساعة';
  const exportDateStr = new Date().toLocaleDateString('ar-EG', {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric'
  });
  const exportTimeStr = new Date().toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' });

  // ══════════════════════════════════════════════════════════════════════════════
  // الورقة الأولى: ⏱️ المخطط الزمني للبصمات (24-Hour Visual Gantt Sheet)
  // ══════════════════════════════════════════════════════════════════════════════
  const wsGantt = wb.addWorksheet('المخطط الزمني للبصمات', {
    views: [{ rightToLeft: true, showGridLines: true, state: 'frozen', ySplit: 6 }]
  });

  // 1. الترويسة الرئيسية للمصنف
  wsGantt.mergeCells('A1:AF1');
  const titleCell = wsGantt.getCell('A1');
  titleCell.value = `⏱️ تقرير متابعة بصمات الفرع وتداخل الورديات (24H Attendance & Overlap Matrix) — ${orgSettings?.name || 'صيدليات النخبة'}`;
  titleCell.font = { name: 'Arial', bold: true, size: 14, color: { argb: THEME.white } };
  titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.headerBg } };
  titleCell.alignment = { horizontal: 'center', vertical: 'middle' };
  wsGantt.getRow(1).height = 36;

  // 2. سطر الميتاداتا وساعات العمل
  wsGantt.mergeCells('A2:AF2');
  const metaCell = wsGantt.getCell('A2');
  metaCell.value = `الفرع: [ ${branchName} ]  |  التاريخ: [ ${selectedDate} (${exportDateStr}) ]  |  ساعات عمل الفرع المعتمدة: [ ${operatingLabel} ]  |  توقيت التصدير: ${exportTimeStr}`;
  metaCell.font = { name: 'Arial', bold: true, size: 10.5, color: { argb: THEME.white } };
  metaCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.subHeaderBg } };
  metaCell.alignment = { horizontal: 'center', vertical: 'middle' };
  wsGantt.getRow(2).height = 24;

  // 3. شريط بطاقات المؤشرات الإحصائية (KPI Cards)
  const covPct = coverageMetrics?.coveragePercent ?? 0;
  const gapCount = coverageMetrics?.gapHoursCount ?? 0;
  const peakCount = coverageMetrics?.peakStaffCount ?? 0;
  const simCount = coverageMetrics?.simultaneousOvertimeCount ?? 0;
  const presentEmployeesCount = timelineRows.filter(r => r.hasAttendance).length;

  wsGantt.mergeCells('A3:G3');
  const kpi1 = wsGantt.getCell('A3');
  kpi1.value = `⚡ نسبة التغطية الفعلية: ${covPct}%  (حضور ${presentEmployeesCount} من ${timelineRows.length} موظف)`;
  kpi1.font = { name: 'Arial', bold: true, size: 10, color: { argb: THEME.kpiGreenText } };
  kpi1.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.kpiGreenBg } };
  kpi1.alignment = { horizontal: 'center', vertical: 'middle' };
  kpi1.border = THIN_BORDER;

  wsGantt.mergeCells('H3:N3');
  const kpi2 = wsGantt.getCell('H3');
  kpi2.value = `🚨 ساعات العجز والخلو: ${gapCount} ساعة بدون صيدلي`;
  kpi2.font = { name: 'Arial', bold: true, size: 10, color: { argb: gapCount > 0 ? THEME.kpiRedText : THEME.kpiGreenText } };
  kpi2.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: gapCount > 0 ? THEME.kpiRedBg : THEME.kpiGreenBg } };
  kpi2.alignment = { horizontal: 'center', vertical: 'middle' };
  kpi2.border = THIN_BORDER;

  wsGantt.mergeCells('O3:U3');
  const kpi3 = wsGantt.getCell('O3');
  kpi3.value = `👥 أعلى ذروة تواجد (Overlap): ${peakCount} موظفين متزامنين`;
  kpi3.font = { name: 'Arial', bold: true, size: 10, color: { argb: THEME.kpiBlueText } };
  kpi3.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.kpiBlueBg } };
  kpi3.alignment = { horizontal: 'center', vertical: 'middle' };
  kpi3.border = THIN_BORDER;

  wsGantt.mergeCells('V3:AF3');
  const kpi4 = wsGantt.getCell('V3');
  kpi4.value = `⏱️ حالات التواجد الإضافي المتزامن: ${simCount} حالة تسليم وتداخل`;
  kpi4.font = { name: 'Arial', bold: true, size: 10, color: { argb: THEME.kpiAmberText } };
  kpi4.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.kpiAmberBg } };
  kpi4.alignment = { horizontal: 'center', vertical: 'middle' };
  kpi4.border = THIN_BORDER;
  wsGantt.getRow(3).height = 24;

  // 4. دليل الألوان البصري (Legend Row)
  wsGantt.mergeCells('A4:AF4');
  const legendCell = wsGantt.getCell('A4');
  legendCell.value = '🟩 شفت عمل اعتيادي   |   🟦 وردية جارية الآن (حي)   |   🟧 تداخل ورديات / إضافي متزامن   |   🟨 وردية ليلية   |   ⬜ خارج فترة عمل الفرع';
  legendCell.font = { name: 'Arial', bold: true, size: 9, color: { argb: THEME.mutedText } };
  legendCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'F8FAFC' } };
  legendCell.alignment = { horizontal: 'center', vertical: 'middle' };
  wsGantt.getRow(4).height = 18;

  // سطر فاصل فارغ
  wsGantt.getRow(5).height = 6;

  // 5. رؤوس أعمدة الجدول الرئيسي (Main Gantt Headers)
  // الأعمدة الثابتة A إلى H
  const fixedHeaders = [
    { key: 'index', title: '#', width: 5 },
    { key: 'name', title: 'اسم الموظف', width: 25 },
    { key: 'code', title: 'الكود', width: 10 },
    { key: 'role', title: 'الوظيفة', width: 16 },
    { key: 'firstPunch', title: 'أول بصمة', width: 11 },
    { key: 'lastPunch', title: 'آخر بصمة', width: 11 },
    { key: 'totalHours', title: 'الساعات', width: 10 },
    { key: 'status', title: 'حالة اليوم', width: 17 }
  ];

  fixedHeaders.forEach((fh, i) => {
    const colNumber = i + 1;
    const cell = wsGantt.getCell(6, colNumber);
    cell.value = fh.title;
    cell.font = { name: 'Arial', bold: true, size: 10.5, color: { argb: THEME.white } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.tableHead } };
    cell.alignment = { horizontal: 'center', vertical: 'middle' };
    cell.border = THIN_BORDER;
    wsGantt.getColumn(colNumber).width = fh.width;
  });

  // 24 عموداً لساعات اليوم (00:00 -> 23:00) تبدأ من اليمين (العمود I إلى AF)
  for (let h = 0; h < 24; h++) {
    const colNumber = 9 + h; // Col I = 9
    const cell = wsGantt.getCell(6, colNumber);
    cell.value = `${String(h).padStart(2, '0')}:00`;
    cell.font = { name: 'Arial', bold: true, size: 9, color: { argb: THEME.white } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: '334155' } };
    cell.alignment = { horizontal: 'center', vertical: 'middle' };
    cell.border = THIN_BORDER;
    wsGantt.getColumn(colNumber).width = 5.2;
  }
  wsGantt.getRow(6).height = 26;

  // 6. تعبئة سطور الموظفين والمخطط الزمني البصري
  let currentRow = 7;

  timelineRows.forEach((row, idx) => {
    const emp = row.employee || {};
    const intervals = row.intervals || (row.interval ? [row.interval] : []);
    const hasAttendance = row.hasAttendance;
    const simOt = row.simultaneousOvertime;

    // الخلية A: الرقم
    const cIdx = wsGantt.getCell(currentRow, 1);
    cIdx.value = idx + 1;
    cIdx.font = { name: 'Arial', bold: true, size: 10, color: { argb: THEME.textDark } };
    cIdx.alignment = { horizontal: 'center', vertical: 'middle' };
    cIdx.border = THIN_BORDER;

    // الخلية B: اسم الموظف
    const cName = wsGantt.getCell(currentRow, 2);
    cName.value = emp.name || 'موظف';
    cName.font = { name: 'Arial', bold: true, size: 10.5, color: { argb: THEME.textDark } };
    cName.alignment = { horizontal: 'right', vertical: 'middle' };
    cName.border = THIN_BORDER;

    // الخلية C: كود الموظف
    const cCode = wsGantt.getCell(currentRow, 3);
    cCode.value = emp.code || emp.id || '';
    cCode.font = { name: 'Arial', size: 9.5, color: { argb: THEME.mutedText } };
    cCode.alignment = { horizontal: 'center', vertical: 'middle' };
    cCode.border = THIN_BORDER;

    // الخلية D: الوظيفة
    const cRole = wsGantt.getCell(currentRow, 4);
    cRole.value = emp.jobTitle || emp.role || 'صيدلي';
    cRole.font = { name: 'Arial', size: 9.5, color: { argb: THEME.mutedText } };
    cRole.alignment = { horizontal: 'right', vertical: 'middle' };
    cRole.border = THIN_BORDER;

    // الخلية E: أول بصمة
    const cFirst = wsGantt.getCell(currentRow, 5);
    cFirst.value = row.firstPunch || '--:--';
    cFirst.font = { name: 'Arial', bold: true, size: 9.5, color: hasAttendance ? { argb: THEME.textDark } : { argb: THEME.mutedText } };
    cFirst.alignment = { horizontal: 'center', vertical: 'middle' };
    cFirst.border = THIN_BORDER;

    // الخلية F: آخر بصمة
    const cLast = wsGantt.getCell(currentRow, 6);
    cLast.value = row.lastPunch || '--:--';
    cLast.font = { name: 'Arial', bold: true, size: 9.5, color: hasAttendance ? { argb: THEME.textDark } : { argb: THEME.mutedText } };
    cLast.alignment = { horizontal: 'center', vertical: 'middle' };
    cLast.border = THIN_BORDER;

    // الخلية G: إجمالي الساعات
    const cHours = wsGantt.getCell(currentRow, 7);
    cHours.value = row.totalHoursFormatted ? `${row.totalHoursFormatted} س` : '--:--';
    cHours.font = { name: 'Arial', bold: true, size: 9.5, color: { argb: '0284C7' } };
    cHours.alignment = { horizontal: 'center', vertical: 'middle' };
    cHours.border = THIN_BORDER;

    // الخلية H: حالة اليوم
    const cStatus = wsGantt.getCell(currentRow, 8);
    cStatus.value = row.statusLabel || 'غائب';
    cStatus.font = { name: 'Arial', bold: true, size: 9, color: { argb: hasAttendance ? '15803D' : THEME.mutedText } };
    cStatus.alignment = { horizontal: 'center', vertical: 'middle' };
    cStatus.border = THIN_BORDER;

    // ── رسم خلايا الـ 24 ساعة بيانيا داخل الإكسل (24 Hourly Gantt Cells) ──
    for (let h = 0; h < 24; h++) {
      const colNumber = 9 + h;
      const cell = wsGantt.getCell(currentRow, colNumber);
      const sampleMinute = h * 60 + 30; // فحص منتصف كل ساعة
      const isInBranchHours = branchOperatingHours
        ? branchOperatingHours.isHourInOperatingWindow(h)
        : true;

      // فحص تواجد الموظف في هذه الساعة
      let isPresent = false;
      let matchedInterval = null;

      if (hasAttendance && intervals.length > 0) {
        for (const inv of intervals) {
          const sMin = inv.startMin;
          const eMin = inv.endMin;
          if (inv.isOvernight) {
            if (sampleMinute >= sMin || sampleMinute <= eMin) {
              isPresent = true;
              matchedInterval = inv;
              break;
            }
          } else {
            if (sampleMinute >= sMin && sampleMinute <= eMin) {
              isPresent = true;
              matchedInterval = inv;
              break;
            }
          }
        }
      }

      cell.border = THIN_BORDER;

      if (isPresent && matchedInterval) {
        if (matchedInterval.isActive) {
          cell.value = 'جاري';
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.activeShift } };
        } else if (simOt) {
          cell.value = 'تداخل';
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.overlapShift } };
        } else if (matchedInterval.isOvernight) {
          cell.value = 'ليلي';
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.overnightShift } };
        } else {
          cell.value = '✓';
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.regularShift } };
        }
        cell.font = { name: 'Arial', bold: true, size: 7.5, color: { argb: THEME.white } };
        cell.alignment = { horizontal: 'center', vertical: 'middle' };
      } else {
        cell.value = '';
        if (!isInBranchHours) {
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.closedHourBg } };
        } else {
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: idx % 2 === 0 ? 'FFFFFF' : THEME.altRowBg } };
        }
      }
    }

    wsGantt.getRow(currentRow).height = 22;
    currentRow++;
  });

  // 7. أسطر ملخص الكثافة والتداخل أسفل الجدول (Hourly Density Rows)
  // سطر كثافة الموظفين
  wsGantt.mergeCells(`A${currentRow}:H${currentRow}`);
  const densLabel = wsGantt.getCell(`A${currentRow}`);
  densLabel.value = '👥 إجمالي عدد الموظفين المتواجدين بالساعة (Hourly Staff Count)';
  densLabel.font = { name: 'Arial', bold: true, size: 10, color: { argb: THEME.white } };
  densLabel.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.tableHead } };
  densLabel.alignment = { horizontal: 'right', vertical: 'middle' };
  densLabel.border = THIN_BORDER;

  for (let h = 0; h < 24; h++) {
    const colNumber = 9 + h;
    const cell = wsGantt.getCell(currentRow, colNumber);
    const densityItem = hourlyDensity.find(d => d.hour === h);
    const count = densityItem ? densityItem.count : 0;
    const isInBranchHours = branchOperatingHours ? branchOperatingHours.isHourInOperatingWindow(h) : true;

    cell.value = count;
    cell.font = { name: 'Arial', bold: true, size: 10, color: { argb: count > 0 ? THEME.white : THEME.mutedText } };
    cell.alignment = { horizontal: 'center', vertical: 'middle' };
    cell.border = THIN_BORDER;

    if (!isInBranchHours) {
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: '94A3B8' } };
    } else if (count === 0) {
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'EF4444' } }; // أحمر لعجز التغطية
      cell.font = { name: 'Arial', bold: true, size: 10, color: { argb: THEME.white } };
    } else if (count === 1) {
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'F59E0B' } }; // كهرماني لصيدلي منفرد
    } else if (count >= 2 && count <= 3) {
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: '10B981' } }; // أخضر للتغطية المثالية
    } else {
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: '6366F1' } }; // بنفسجي للذروة
    }
  }
  wsGantt.getRow(currentRow).height = 24;
  currentRow++;

  // سطر مؤشر تداخل الورديات
  wsGantt.mergeCells(`A${currentRow}:H${currentRow}`);
  const ovLabel = wsGantt.getCell(`A${currentRow}`);
  ovLabel.value = '⚠️ مؤشر التداخل والذروة (Overlap Alert Status)';
  ovLabel.font = { name: 'Arial', bold: true, size: 10, color: { argb: THEME.textDark } };
  ovLabel.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'E2E8F0' } };
  ovLabel.alignment = { horizontal: 'right', vertical: 'middle' };
  ovLabel.border = THIN_BORDER;

  for (let h = 0; h < 24; h++) {
    const colNumber = 9 + h;
    const cell = wsGantt.getCell(currentRow, colNumber);
    const densityItem = hourlyDensity.find(d => d.hour === h);
    const count = densityItem ? densityItem.count : 0;
    const isInBranchHours = branchOperatingHours ? branchOperatingHours.isHourInOperatingWindow(h) : true;

    cell.font = { name: 'Arial', bold: true, size: 8, color: { argb: THEME.textDark } };
    cell.alignment = { horizontal: 'center', vertical: 'middle' };
    cell.border = THIN_BORDER;

    if (!isInBranchHours) {
      cell.value = 'مغلق';
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'F1F5F9' } };
    } else if (count === 0) {
      cell.value = 'عجز ⚠️';
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FEE2E2' } };
      cell.font = { name: 'Arial', bold: true, size: 7.5, color: { argb: '991B1B' } };
    } else if (count >= 2) {
      cell.value = 'تداخل';
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEDD5' } };
      cell.font = { name: 'Arial', bold: true, size: 7.5, color: { argb: 'C2410C' } };
    } else {
      cell.value = 'منتظم';
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'DCFCE7' } };
      cell.font = { name: 'Arial', bold: true, size: 7.5, color: { argb: '166534' } };
    }
  }
  wsGantt.getRow(currentRow).height = 20;

  // ══════════════════════════════════════════════════════════════════════════════
  // الورقة الثانية: 🔀 تفاصيل وتحليل تداخل الورديات (Shift Overlap Analysis)
  // ══════════════════════════════════════════════════════════════════════════════
  const wsOverlap = wb.addWorksheet('تحليل تداخل الورديات', {
    views: [{ rightToLeft: true, showGridLines: true, state: 'frozen', ySplit: 4 }]
  });

  // ترويسة الورقة الثانية
  wsOverlap.mergeCells('A1:J1');
  const ovTitle = wsOverlap.getCell('A1');
  ovTitle.value = `🔀 سجل تحليل تداخل وتسليم الورديات (Shift Overlap & Handover Log) — ${branchName}`;
  ovTitle.font = { name: 'Arial', bold: true, size: 13, color: { argb: THEME.white } };
  ovTitle.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.headerBg } };
  ovTitle.alignment = { horizontal: 'center', vertical: 'middle' };
  wsOverlap.getRow(1).height = 34;

  wsOverlap.mergeCells('A2:J2');
  const ovMeta = wsOverlap.getCell('A2');
  ovMeta.value = `التاريخ: ${selectedDate}  |  فترة سماح التسليم والتسلم المعتمدة: 30 دقيقة  |  أي تداخل يتجاوز 30 دقيقة يُحتسب كتواجد إضافي متزامن`;
  ovMeta.font = { name: 'Arial', bold: true, size: 10, color: { argb: THEME.white } };
  ovMeta.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.subHeaderBg } };
  ovMeta.alignment = { horizontal: 'center', vertical: 'middle' };
  wsOverlap.getRow(2).height = 22;

  // سطر فارغ
  wsOverlap.getRow(3).height = 6;

  // رؤوس جدول التداخلات
  const overlapHeaders = [
    { title: '#', width: 6 },
    { title: 'الموظف الأول', width: 22 },
    { title: 'وظيفة الأول', width: 16 },
    { title: 'الموظف الثاني', width: 22 },
    { title: 'وظيفة الثاني', width: 16 },
    { title: 'بداية التداخل', width: 13 },
    { title: 'نهاية التداخل', width: 13 },
    { title: 'مدة التداخل', width: 14 },
    { title: 'تصنيف التداخل', width: 22 },
    { title: 'الملاحظات التشغيلية', width: 28 }
  ];

  overlapHeaders.forEach((h, i) => {
    const cell = wsOverlap.getCell(4, i + 1);
    cell.value = h.title;
    cell.font = { name: 'Arial', bold: true, size: 10.5, color: { argb: THEME.white } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.tableHead } };
    cell.alignment = { horizontal: 'center', vertical: 'middle' };
    cell.border = THIN_BORDER;
    wsOverlap.getColumn(i + 1).width = h.width;
  });
  wsOverlap.getRow(4).height = 25;

  // استخراج أزواج التداخل الفعلية بين الموظفين
  let overlapRowIdx = 5;
  let overlapPairsCount = 0;

  for (let i = 0; i < timelineRows.length; i++) {
    for (let j = i + 1; j < timelineRows.length; j++) {
      const rowA = timelineRows[i];
      const rowB = timelineRows[j];

      if (!rowA.hasAttendance || !rowB.hasAttendance) continue;

      const invsA = rowA.intervals || (rowA.interval ? [rowA.interval] : []);
      const invsB = rowB.intervals || (rowB.interval ? [rowB.interval] : []);

      for (const invA of invsA) {
        for (const invB of invsB) {
          const overlapStart = Math.max(invA.startMin, invB.startMin);
          const overlapEnd = Math.min(invA.endMin, invB.endMin);

          if (overlapEnd > overlapStart) {
            overlapPairsCount++;
            const durationMin = overlapEnd - overlapStart;
            const durationHours = Math.round((durationMin / 60) * 10) / 10;
            const isGraceHandover = durationMin <= 30;

            const rowData = [
              overlapPairsCount,
              rowA.employee?.name || 'موظف',
              rowA.employee?.jobTitle || rowA.employee?.role || 'صيدلي',
              rowB.employee?.name || 'موظف',
              rowB.employee?.jobTitle || rowB.employee?.role || 'صيدلي',
              minutesToTime(overlapStart),
              minutesToTime(overlapEnd),
              `${durationMin} دقيقة (${durationHours} س)`,
              isGraceHandover ? '🤝 تسليم وتسلم معتمد (≤ 30 د)' : '⚠️ تواجد إضافي متزامن (> 30 د)',
              isGraceHandover ? 'فترة تسليم وردية طبيعية' : 'تداخل في ساعات العمل يتطلب التحقق من حاجة الفرع'
            ];

            rowData.forEach((val, colIdx) => {
              const cell = wsOverlap.getCell(overlapRowIdx, colIdx + 1);
              cell.value = val;
              cell.font = { name: 'Arial', size: 9.5, color: { argb: THEME.textDark } };
              cell.alignment = { horizontal: colIdx === 1 || colIdx === 3 ? 'right' : 'center', vertical: 'middle' };
              cell.border = THIN_BORDER;

              if (colIdx === 8) {
                cell.font = { name: 'Arial', bold: true, size: 9.5, color: { argb: isGraceHandover ? '15803D' : 'C2410C' } };
                cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: isGraceHandover ? 'DCFCE7' : 'FFEDD5' } };
              }
            });

            wsOverlap.getRow(overlapRowIdx).height = 22;
            overlapRowIdx++;
          }
        }
      }
    }
  }

  if (overlapPairsCount === 0) {
    wsOverlap.mergeCells(`A5:J5`);
    const noOv = wsOverlap.getCell('A5');
    noOv.value = 'لا يوجد أي تداخل مسجل بين الموظفين في هذا التاريخ.';
    noOv.font = { name: 'Arial', bold: true, size: 11, color: { argb: THEME.mutedText } };
    noOv.alignment = { horizontal: 'center', vertical: 'middle' };
    wsOverlap.getRow(5).height = 35;
  }

  // ══════════════════════════════════════════════════════════════════════════════
  // الورقة الثالثة: 📊 إحصائيات التغطية وساعات اليوم (Coverage Analytics)
  // ══════════════════════════════════════════════════════════════════════════════
  const wsCoverage = wb.addWorksheet('إحصائيات التغطية اليومية', {
    views: [{ rightToLeft: true, showGridLines: true, state: 'frozen', ySplit: 4 }]
  });

  wsCoverage.mergeCells('A1:F1');
  const covTitle = wsCoverage.getCell('A1');
  covTitle.value = `📊 تحليل تغطية ساعات اليوم الـ 24 للفرع — ${branchName}`;
  covTitle.font = { name: 'Arial', bold: true, size: 13, color: { argb: THEME.white } };
  covTitle.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.headerBg } };
  covTitle.alignment = { horizontal: 'center', vertical: 'middle' };
  wsCoverage.getRow(1).height = 34;

  wsCoverage.mergeCells('A2:F2');
  const covMeta = wsCoverage.getCell('A2');
  covMeta.value = `التاريخ: ${selectedDate}  |  ساعات عمل الفرع: ${operatingLabel}`;
  covMeta.font = { name: 'Arial', bold: true, size: 10, color: { argb: THEME.white } };
  covMeta.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.subHeaderBg } };
  covMeta.alignment = { horizontal: 'center', vertical: 'middle' };
  wsCoverage.getRow(2).height = 22;

  wsCoverage.getRow(3).height = 6;

  const covHeaders = [
    { title: 'الساعة', width: 14 },
    { title: 'ساعات الفرع الرسمية', width: 20 },
    { title: 'عدد الحاضرين', width: 15 },
    { title: 'حالة التغطية', width: 22 },
    { title: 'مؤشر الكفاءة', width: 18 },
    { title: 'أسماء الموظفين المتواجدين', width: 45 }
  ];

  covHeaders.forEach((h, i) => {
    const cell = wsCoverage.getCell(4, i + 1);
    cell.value = h.title;
    cell.font = { name: 'Arial', bold: true, size: 10.5, color: { argb: THEME.white } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.tableHead } };
    cell.alignment = { horizontal: 'center', vertical: 'middle' };
    cell.border = THIN_BORDER;
    wsCoverage.getColumn(i + 1).width = h.width;
  });
  wsCoverage.getRow(4).height = 25;

  hourlyDensity.forEach((d, idx) => {
    const rIdx = 5 + idx;
    const hourLabel = `${String(d.hour).padStart(2, '0')}:00 - ${String((d.hour + 1) % 24).padStart(2, '0')}:00`;
    const isOpen = branchOperatingHours ? branchOperatingHours.isHourInOperatingWindow(d.hour) : true;
    const count = d.count || 0;
    const staffNames = d.employees ? d.employees.map(e => e.name).join('، ') : '';

    let covStatus = 'مغطى بانتظام';
    let efficiency = 'ممتاز (تغطية كافية)';
    let statusColor = '15803D';
    let statusBg = 'DCFCE7';

    if (!isOpen) {
      covStatus = 'خارج ساعات العمل';
      efficiency = 'الفرع مغلق';
      statusColor = '64748B';
      statusBg = 'F1F5F9';
    } else if (count === 0) {
      covStatus = 'عجز وخلو تام ⚠️';
      efficiency = 'خطر (بدون أي صيدلي)';
      statusColor = '991B1B';
      statusBg = 'FEE2E2';
    } else if (count === 1) {
      covStatus = 'صيدلي منفرد';
      efficiency = 'مقبول (حد أدنى)';
      statusColor = '92400E';
      statusBg = 'FEF3C7';
    } else if (count >= 4) {
      covStatus = 'ذروة تداخل عالية';
      efficiency = 'تداخل كثيف';
      statusColor = '3730A3';
      statusBg = 'E0E7FF';
    }

    const rowData = [
      hourLabel,
      isOpen ? 'ضمن ساعات العمل' : 'الفرع مغلق رسمياً',
      `${count} موظف`,
      covStatus,
      efficiency,
      staffNames || '—'
    ];

    rowData.forEach((val, cIdx) => {
      const cell = wsCoverage.getCell(rIdx, cIdx + 1);
      cell.value = val;
      cell.font = { name: 'Arial', size: 9.5, color: { argb: THEME.textDark } };
      cell.alignment = { horizontal: cIdx === 5 ? 'right' : 'center', vertical: 'middle' };
      cell.border = THIN_BORDER;

      if (cIdx === 3) {
        cell.font = { name: 'Arial', bold: true, size: 9.5, color: { argb: statusColor } };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: statusBg } };
      }
    });

    wsCoverage.getRow(rIdx).height = 21;
  });

  // ══════════════════════════════════════════════════════════════════════════════
  // تنزيل الملف وحفظه محلياً للمستخدم
  // ══════════════════════════════════════════════════════════════════════════════
  const buffer = await wb.xlsx.writeBuffer();
  const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `مخطط_بصمات_${branchName.replace(/\s+/g, '_')}_${selectedDate}.xlsx`;
  link.click();
  URL.revokeObjectURL(url);

  showToast('تم تصدير مصنف الإكسل البصري بنجاح', 'success');
}

