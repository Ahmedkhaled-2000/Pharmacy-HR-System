/**
 * ⏱️ branchTimelineExcelExporter.js
 * مُصدر تقارير إكسل الذكي والمتكامل لمتابعة بصمات الفرع وتداخل الورديات (Branch Timeline & Overlap Exporter)
 * مبني باستخدام مكتبة ExcelJS مع دعم التنسيق العربي الكامل (RTL)، والمخطط الزمني البصري الملون (24H Visual Gantt)،
 * وتحليل تداخل نفس الوظيفة فقط وفق الجدول الشهري مع استثناء مدير الفرع، ومؤشرات تغطية الصيادلة.
 */

import ExcelJS from 'exceljs';
import { formatRosterScheduledLabel } from './branchTimelineEngine.js';

const THEME = {
  headerBg: '0F766E',
  subHeaderBg: '134E4A',
  tableHead: '1E293B',
  white: 'FFFFFF',
  textDark: '0F172A',
  mutedText: '475569',
  borderGray: 'CBD5E1',
  altRowBg: 'F8FAFC',

  // ألوان شريط الحضور البصري في الإكسل
  regularShift: '10B981',
  activeShift: '0284C7',
  overnightShift: 'D97706',
  overlapShift: 'EA580C',
  closedHourBg: 'F1F5F9',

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

function safeNum(val, fallback = 0) {
  const num = Number(val);
  return Number.isFinite(num) ? num : fallback;
}

function safeStr(val, fallback = '—') {
  if (val === null || val === undefined) return fallback;
  const str = String(val).trim();
  if (!str || str === 'undefined' || str === 'NaN' || str === 'null') return fallback;
  return str;
}

function formatRoleBreakdownSummary(roleBreakdown = {}) {
  const entries = Object.values(roleBreakdown || {}).filter((e) => e && e.count > 0);
  if (entries.length === 0) return '—';
  return entries.map((e) => `${safeStr(e.groupLabel, 'موظف')}: ${safeNum(e.count, 0)}`).join(' · ');
}

function findMatchingSegmentForHour(row, hour) {
  const sampleMinute = hour * 60 + 30;
  const hourStart = hour * 60;
  const hourEnd = (hour + 1) * 60;

  const segments = Array.isArray(row.segments) && row.segments.length > 0
    ? row.segments
    : (row.intervals || (row.interval ? [row.interval] : []));

  for (const seg of segments) {
    if (!seg) continue;
    const sMin = safeNum(seg.startMin, -1);
    const eMin = safeNum(seg.endMin, -1);
    if (sMin < 0 || eMin < 0) continue;

    if (seg.isOvernight && !seg.type && !seg.isCarryOverFromPrevDay && !seg.isNextDayWrapAround && eMin < sMin) {
      if (sampleMinute >= sMin || sampleMinute <= eMin) return seg;
    } else if (seg.isCarryOverFromPrevDay || seg.isNextDayWrapAround) {
      const overlap = Math.min(eMin, hourEnd) - Math.max(sMin, hourStart);
      if (overlap > 0 || (sampleMinute >= sMin && sampleMinute <= eMin)) return seg;
    } else if (sampleMinute >= sMin && sampleMinute <= eMin) {
      return seg;
    }
  }
  return null;
}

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
  graceMinutes = 30,
  showToast = () => {},
  skipDownload = false
}) {
  if (!Array.isArray(timelineRows) || timelineRows.length === 0) {
    showToast('لا توجد بيانات موظفين لتصديرها لهذا اليوم', 'warning');
    return null;
  }

  showToast('جاري إنشاء مصنف الإكسل البصري وتحليل التداخلات...', 'info');

  const wb = new ExcelJS.Workbook();
  wb.creator = safeStr(orgSettings?.name, 'منظومة إدارة الصيدليات الموحدة');
  wb.lastModifiedBy = 'نظام الموارد البشرية وبصمات الفروع';
  wb.created = new Date();
  wb.modified = new Date();

  const branchName = safeStr(currentBranch?.name, 'الفرع');
  const cleanDate = safeStr(selectedDate, new Date().toISOString().slice(0, 10));
  const operatingLabel = safeStr(branchOperatingHours?.label, '24 ساعة');
  const parsedDate = new Date(`${cleanDate}T12:00:00Z`);
  const exportDateStr = Number.isNaN(parsedDate.getTime())
    ? cleanDate
    : parsedDate.toLocaleDateString('ar-EG', {
        weekday: 'long',
        year: 'numeric',
        month: 'long',
        day: 'numeric'
      });
  const exportTimeStr = new Date().toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' });
  const graceNum = safeNum(graceMinutes, 30);

  // ══════════════════════════════════════════════════════════════════════════════
  // الورقة الأولى: ⏱️ المخطط الزمني للبصمات (24-Hour Visual Gantt Sheet)
  // ══════════════════════════════════════════════════════════════════════════════
  const wsGantt = wb.addWorksheet('المخطط الزمني للبصمات', {
    views: [{ rightToLeft: true, showGridLines: true, state: 'frozen', ySplit: 6 }]
  });

  // 1. الترويسة الرئيسية للمصنف (33 عموداً: A..AG)
  wsGantt.mergeCells('A1:AG1');
  const titleCell = wsGantt.getCell('A1');
  titleCell.value = `⏱️ تقرير متابعة بصمات الفرع وتداخل الورديات (24H Attendance & Role-Based Overlap) — ${safeStr(orgSettings?.name, 'صيدليات النخبة')}`;
  titleCell.font = { name: 'Arial', bold: true, size: 14, color: { argb: THEME.white } };
  titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.headerBg } };
  titleCell.alignment = { horizontal: 'center', vertical: 'middle' };
  wsGantt.getRow(1).height = 36;

  // 2. سطر الميتاداتا وساعات العمل
  wsGantt.mergeCells('A2:AG2');
  const metaCell = wsGantt.getCell('A2');
  metaCell.value = `الفرع: [ ${branchName} ]  |  التاريخ: [ ${cleanDate} (${exportDateStr}) ]  |  ساعات العمل: [ ${operatingLabel} ]  |  التداخل: نفس الوظيفة وفق الروستر (مدير الفرع مستثنى)  |  توقيت التصدير: ${exportTimeStr}`;
  metaCell.font = { name: 'Arial', bold: true, size: 10, color: { argb: THEME.white } };
  metaCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.subHeaderBg } };
  metaCell.alignment = { horizontal: 'center', vertical: 'middle' };
  wsGantt.getRow(2).height = 24;

  // 3. شريط بطاقات المؤشرات الإحصائية (KPI Cards)
  const covPct = safeNum(coverageMetrics?.coveragePercent, 0);
  const gapCount = safeNum(coverageMetrics?.gapHoursCount, 0);
  const pharmGapCount = safeNum(coverageMetrics?.pharmacistGapHoursCount, 0);
  const peakCount = safeNum(coverageMetrics?.peakStaffCount ?? coverageMetrics?.maxStaff, 0);
  const maxNonManagerStaff = safeNum(coverageMetrics?.maxNonManagerStaff, peakCount);
  const simCount = safeNum(coverageMetrics?.simultaneousOvertimeCount ?? simultaneousOvertimeList.length, 0);
  const presentEmployeesCount = timelineRows.filter((r) => r && r.hasAttendance).length;

  wsGantt.mergeCells('A3:H3');
  const kpi1 = wsGantt.getCell('A3');
  kpi1.value = `⚡ نسبة التغطية الفعلية: ${covPct}%  (حضور ${presentEmployeesCount} من ${timelineRows.length} موظف)`;
  kpi1.font = { name: 'Arial', bold: true, size: 10, color: { argb: THEME.kpiGreenText } };
  kpi1.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.kpiGreenBg } };
  kpi1.alignment = { horizontal: 'center', vertical: 'middle' };
  kpi1.border = THIN_BORDER;

  wsGantt.mergeCells('I3:P3');
  const kpi2 = wsGantt.getCell('I3');
  kpi2.value = `🚨 عجز صيادلة: ${pharmGapCount} ساعة بدون صيدلي  |  خلو تام: ${gapCount} ساعة`;
  kpi2.font = { name: 'Arial', bold: true, size: 10, color: { argb: pharmGapCount > 0 || gapCount > 0 ? THEME.kpiRedText : THEME.kpiGreenText } };
  kpi2.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: pharmGapCount > 0 || gapCount > 0 ? THEME.kpiRedBg : THEME.kpiGreenBg } };
  kpi2.alignment = { horizontal: 'center', vertical: 'middle' };
  kpi2.border = THIN_BORDER;

  wsGantt.mergeCells('Q3:X3');
  const kpi3 = wsGantt.getCell('Q3');
  kpi3.value = `👥 أعلى ذروة تواجد: ${peakCount} موظفين (غير المدير: ${maxNonManagerStaff})`;
  kpi3.font = { name: 'Arial', bold: true, size: 10, color: { argb: THEME.kpiBlueText } };
  kpi3.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.kpiBlueBg } };
  kpi3.alignment = { horizontal: 'center', vertical: 'middle' };
  kpi3.border = THIN_BORDER;

  wsGantt.mergeCells('Y3:AG3');
  const kpi4 = wsGantt.getCell('Y3');
  kpi4.value = `⏱️ تداخل غير مخطط (نفس الوظيفة): ${simCount} حالة — مدير الفرع مستثنى`;
  kpi4.font = { name: 'Arial', bold: true, size: 10, color: { argb: THEME.kpiAmberText } };
  kpi4.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.kpiAmberBg } };
  kpi4.alignment = { horizontal: 'center', vertical: 'middle' };
  kpi4.border = THIN_BORDER;
  wsGantt.getRow(3).height = 24;

  // 4. دليل الألوان البصري (Legend Row)
  wsGantt.mergeCells('A4:AG4');
  const legendCell = wsGantt.getCell('A4');
  legendCell.value = '🟩 شفت عمل اعتيادي   |   🟦 وردية جارية الآن   |   🟧 تداخل غير مخطط (نفس الوظيفة)   |   🟨 وردية ليلية (وممتدة بعد منتصف الليل بنفس اليوم)   |   🛡️ مدير الفرع مستثنى من التداخل';
  legendCell.font = { name: 'Arial', bold: true, size: 9, color: { argb: THEME.mutedText } };
  legendCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'F8FAFC' } };
  legendCell.alignment = { horizontal: 'center', vertical: 'middle' };
  wsGantt.getRow(4).height = 18;

  wsGantt.getRow(5).height = 6;

  // 5. رؤوس أعمدة الجدول الرئيسي (A..I ثابتة + J..AG ساعات)
  const fixedHeaders = [
    { key: 'index', title: '#', width: 5 },
    { key: 'name', title: 'اسم الموظف', width: 24 },
    { key: 'code', title: 'الكود', width: 10 },
    { key: 'role', title: 'الوظيفة', width: 19 },
    { key: 'roster', title: 'الروستر المجدول', width: 21 },
    { key: 'firstPunch', title: 'أول بصمة', width: 11 },
    { key: 'lastPunch', title: 'آخر بصمة', width: 11 },
    { key: 'totalHours', title: 'الساعات', width: 10 },
    { key: 'status', title: 'حالة اليوم', width: 20 }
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

  // 24 عموداً لساعات اليوم (00:00 -> 23:00) من العمود J (10) إلى AG (33)
  for (let h = 0; h < 24; h++) {
    const colNumber = 10 + h;
    const cell = wsGantt.getCell(6, colNumber);
    cell.value = `${String(h).padStart(2, '0')}:00`;
    cell.font = { name: 'Arial', bold: true, size: 9, color: { argb: THEME.white } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: '334155' } };
    cell.alignment = { horizontal: 'center', vertical: 'middle' };
    cell.border = THIN_BORDER;
    wsGantt.getColumn(colNumber).width = 5.4;
  }
  wsGantt.getRow(6).height = 26;

  // 6. تعبئة سطور الموظفين والمخطط الزمني البصري
  let currentRow = 7;

  timelineRows.forEach((row, idx) => {
    const emp = row?.employee || {};
    const hasAttendance = Boolean(row?.hasAttendance);
    const simOt = row?.simultaneousOvertime || null;
    const isExempt = Boolean(row?.isBranchManagerExempt || row?.isExempt);
    const baseRole = safeStr(emp.jobTitle || emp.role, 'موظف');
    const roleDisplay = isExempt ? `${baseRole} (مستثنى)` : baseRole;
    const rosterDisplay = safeStr(
      row?.rosterScheduledLabel || (row?.rosterInfo ? formatRosterScheduledLabel(row.rosterInfo) : ''),
      'بدون جدول شهري'
    );

    const cIdx = wsGantt.getCell(currentRow, 1);
    cIdx.value = idx + 1;
    cIdx.font = { name: 'Arial', bold: true, size: 10, color: { argb: THEME.textDark } };
    cIdx.alignment = { horizontal: 'center', vertical: 'middle' };
    cIdx.border = THIN_BORDER;

    const cName = wsGantt.getCell(currentRow, 2);
    cName.value = safeStr(emp.name, 'موظف');
    cName.font = { name: 'Arial', bold: true, size: 10.5, color: { argb: THEME.textDark } };
    cName.alignment = { horizontal: 'right', vertical: 'middle' };
    cName.border = THIN_BORDER;

    const cCode = wsGantt.getCell(currentRow, 3);
    cCode.value = safeStr(emp.code || emp.id, '—');
    cCode.font = { name: 'Arial', size: 9.5, color: { argb: THEME.mutedText } };
    cCode.alignment = { horizontal: 'center', vertical: 'middle' };
    cCode.border = THIN_BORDER;

    const cRole = wsGantt.getCell(currentRow, 4);
    cRole.value = roleDisplay;
    cRole.font = { name: 'Arial', bold: isExempt, size: 9.5, color: { argb: isExempt ? '0369A1' : THEME.mutedText } };
    cRole.alignment = { horizontal: 'right', vertical: 'middle' };
    cRole.border = THIN_BORDER;

    const cRoster = wsGantt.getCell(currentRow, 5);
    cRoster.value = rosterDisplay;
    cRoster.font = { name: 'Arial', size: 9, color: { argb: THEME.mutedText } };
    cRoster.alignment = { horizontal: 'center', vertical: 'middle' };
    cRoster.border = THIN_BORDER;

    const cFirst = wsGantt.getCell(currentRow, 6);
    cFirst.value = safeStr(row?.firstPunch, '--:--');
    cFirst.font = { name: 'Arial', bold: true, size: 9.5, color: hasAttendance ? { argb: THEME.textDark } : { argb: THEME.mutedText } };
    cFirst.alignment = { horizontal: 'center', vertical: 'middle' };
    cFirst.border = THIN_BORDER;

    const cLast = wsGantt.getCell(currentRow, 7);
    cLast.value = safeStr(row?.lastPunch, '--:--');
    cLast.font = { name: 'Arial', bold: true, size: 9.5, color: hasAttendance ? { argb: THEME.textDark } : { argb: THEME.mutedText } };
    cLast.alignment = { horizontal: 'center', vertical: 'middle' };
    cLast.border = THIN_BORDER;

    const cHours = wsGantt.getCell(currentRow, 8);
    cHours.value = row?.totalHoursFormatted ? `${safeStr(row.totalHoursFormatted, '--:--')} س` : '--:--';
    cHours.font = { name: 'Arial', bold: true, size: 9.5, color: { argb: '0284C7' } };
    cHours.alignment = { horizontal: 'center', vertical: 'middle' };
    cHours.border = THIN_BORDER;

    const cStatus = wsGantt.getCell(currentRow, 9);
    const statusText = isExempt
      ? `${safeStr(row?.statusLabel, 'طبيعي')} · مستثنى`
      : safeStr(row?.statusLabel, 'غائب');
    cStatus.value = statusText;
    cStatus.font = { name: 'Arial', bold: true, size: 9, color: { argb: isExempt ? '0369A1' : (hasAttendance ? '15803D' : THEME.mutedText) } };
    cStatus.alignment = { horizontal: 'center', vertical: 'middle' };
    cStatus.border = THIN_BORDER;

    // ── رسم خلايا الـ 24 ساعة بيانياً داخل الإكسل ──
    for (let h = 0; h < 24; h++) {
      const colNumber = 10 + h;
      const cell = wsGantt.getCell(currentRow, colNumber);
      const isInBranchHours = branchOperatingHours
        ? branchOperatingHours.isHourInOperatingWindow(h)
        : true;

      const matchedSeg = hasAttendance ? findMatchingSegmentForHour(row, h) : null;
      cell.border = THIN_BORDER;

      if (matchedSeg) {
        if (matchedSeg.isActive) {
          cell.value = 'جاري';
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.activeShift } };
        } else if (matchedSeg.isNextDayWrapAround) {
          cell.value = '↪ ليلي';
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.overnightShift } };
        } else if (simOt) {
          cell.value = 'تداخل';
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.overlapShift } };
        } else if (matchedSeg.isCarryOverFromPrevDay) {
          cell.value = '◀ ليلي';
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.overnightShift } };
        } else if (matchedSeg.isOvernight || matchedSeg.type?.startsWith('overnight')) {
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
        cell.fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: isInBranchHours ? (idx % 2 === 0 ? 'FFFFFF' : THEME.altRowBg) : THEME.closedHourBg }
        };
      }
    }

    wsGantt.getRow(currentRow).height = 22;
    currentRow++;
  });

  // 7. أسطر ملخص الكثافة والتغطية أسفل الجدول
  wsGantt.mergeCells(`A${currentRow}:I${currentRow}`);
  const densLabel = wsGantt.getCell(`A${currentRow}`);
  densLabel.value = '👥 إجمالي المتواجدين بالساعة (Hourly Staff Count)';
  densLabel.font = { name: 'Arial', bold: true, size: 10, color: { argb: THEME.white } };
  densLabel.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.tableHead } };
  densLabel.alignment = { horizontal: 'right', vertical: 'middle' };
  densLabel.border = THIN_BORDER;

  for (let h = 0; h < 24; h++) {
    const colNumber = 10 + h;
    const cell = wsGantt.getCell(currentRow, colNumber);
    const densityItem = hourlyDensity.find((d) => d.hour === h);
    const count = safeNum(densityItem?.count, 0);
    const isInBranchHours = branchOperatingHours ? branchOperatingHours.isHourInOperatingWindow(h) : true;
    const isPharmGap = Boolean(densityItem?.isPharmacistGap);

    cell.value = count;
    cell.font = { name: 'Arial', bold: true, size: 10, color: { argb: count > 0 ? THEME.white : THEME.mutedText } };
    cell.alignment = { horizontal: 'center', vertical: 'middle' };
    cell.border = THIN_BORDER;

    if (!isInBranchHours) {
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: '94A3B8' } };
    } else if (count === 0) {
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'EF4444' } };
      cell.font = { name: 'Arial', bold: true, size: 10, color: { argb: THEME.white } };
    } else if (isPharmGap) {
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'EA580C' } };
    } else if (count === 1) {
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'F59E0B' } };
    } else if (count >= 2 && count <= 3) {
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: '10B981' } };
    } else {
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: '6366F1' } };
    }
  }
  wsGantt.getRow(currentRow).height = 24;
  currentRow++;

  // سطر مؤشر عجز الصيادلة والتداخل
  wsGantt.mergeCells(`A${currentRow}:I${currentRow}`);
  const ovLabel = wsGantt.getCell(`A${currentRow}`);
  ovLabel.value = '⚠️ حالة التغطية وعجز الصيادلة بالساعة';
  ovLabel.font = { name: 'Arial', bold: true, size: 10, color: { argb: THEME.textDark } };
  ovLabel.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'E2E8F0' } };
  ovLabel.alignment = { horizontal: 'right', vertical: 'middle' };
  ovLabel.border = THIN_BORDER;

  for (let h = 0; h < 24; h++) {
    const colNumber = 10 + h;
    const cell = wsGantt.getCell(currentRow, colNumber);
    const densityItem = hourlyDensity.find((d) => d.hour === h);
    const count = safeNum(densityItem?.count, 0);
    const isInBranchHours = branchOperatingHours ? branchOperatingHours.isHourInOperatingWindow(h) : true;
    const isPharmGap = Boolean(densityItem?.isPharmacistGap);

    cell.font = { name: 'Arial', bold: true, size: 7.5, color: { argb: THEME.textDark } };
    cell.alignment = { horizontal: 'center', vertical: 'middle' };
    cell.border = THIN_BORDER;

    if (!isInBranchHours) {
      cell.value = 'مغلق';
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'F1F5F9' } };
    } else if (count === 0) {
      cell.value = 'خلو ⚠️';
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FEE2E2' } };
      cell.font = { name: 'Arial', bold: true, size: 7.5, color: { argb: '991B1B' } };
    } else if (isPharmGap) {
      cell.value = '0 صيدلي';
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEDD5' } };
      cell.font = { name: 'Arial', bold: true, size: 7, color: { argb: 'C2410C' } };
    } else if (count >= 2) {
      cell.value = 'متعدد';
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'E0E7FF' } };
      cell.font = { name: 'Arial', bold: true, size: 7.5, color: { argb: '3730A3' } };
    } else {
      cell.value = 'منتظم';
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'DCFCE7' } };
      cell.font = { name: 'Arial', bold: true, size: 7.5, color: { argb: '166534' } };
    }
  }
  wsGantt.getRow(currentRow).height = 20;

  // ══════════════════════════════════════════════════════════════════════════════
  // الورقة الثانية: 🔀 تحليل تداخل نفس الوظيفة والروستر (Role-Based Overlap Analysis)
  // ══════════════════════════════════════════════════════════════════════════════
  const wsOverlap = wb.addWorksheet('تحليل تداخل الورديات', {
    views: [{ rightToLeft: true, showGridLines: true, state: 'frozen', ySplit: 4 }]
  });

  wsOverlap.mergeCells('A1:K1');
  const ovTitle = wsOverlap.getCell('A1');
  ovTitle.value = `🔀 سجل التداخل غير المخطط لنفس الوظيفة فقط (Role-Based & Roster Overlap) — ${branchName}`;
  ovTitle.font = { name: 'Arial', bold: true, size: 13, color: { argb: THEME.white } };
  ovTitle.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.headerBg } };
  ovTitle.alignment = { horizontal: 'center', vertical: 'middle' };
  wsOverlap.getRow(1).height = 34;

  wsOverlap.mergeCells('A2:K2');
  const ovMeta = wsOverlap.getCell('A2');
  ovMeta.value = `التاريخ: ${cleanDate}  |  المقارنة ضمن نفس المجموعة الوظيفية فقط مع استثناء مدير الفرع تماماً  |  سماح التسليم: ${graceNum} دقيقة`;
  ovMeta.font = { name: 'Arial', bold: true, size: 10, color: { argb: THEME.white } };
  ovMeta.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.subHeaderBg } };
  ovMeta.alignment = { horizontal: 'center', vertical: 'middle' };
  wsOverlap.getRow(2).height = 22;

  wsOverlap.getRow(3).height = 6;

  const overlapHeaders = [
    { title: '#', width: 6 },
    { title: 'الموظف', width: 22 },
    { title: 'المجموعة الوظيفية', width: 18 },
    { title: 'الروستر المجدول', width: 22 },
    { title: 'تصنيف التداخل', width: 20 },
    { title: 'بداية التداخل', width: 13 },
    { title: 'نهاية التداخل', width: 13 },
    { title: 'الساعات المحتسبة', width: 15 },
    { title: 'الزملاء المتداخلون (نفس الوظيفة)', width: 32 },
    { title: 'التكلفة التقديرية', width: 16 },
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

  const validOverlapItems = Array.isArray(simultaneousOvertimeList) ? simultaneousOvertimeList : [];

  if (validOverlapItems.length === 0) {
    wsOverlap.mergeCells('A5:K5');
    const noOv = wsOverlap.getCell('A5');
    noOv.value = 'لا يوجد أي تداخل غير مخطط لنفس الوظيفة في هذا التاريخ (التداخل المخطط بالروستر ومدير الفرع مستثنيان).';
    noOv.font = { name: 'Arial', bold: true, size: 11, color: { argb: THEME.mutedText } };
    noOv.alignment = { horizontal: 'center', vertical: 'middle' };
    wsOverlap.getRow(5).height = 35;
  } else {
    validOverlapItems.forEach((item, idx) => {
      const rIdx = 5 + idx;
      const colleaguesText = Array.isArray(item.simultaneousColleagues) && item.simultaneousColleagues.length > 0
        ? item.simultaneousColleagues.map((c) => `${safeStr(c.name, 'زميل')} (${safeStr(c.overlapHoursFormatted, '0:00')} س)`).join('، ')
        : '—';
      const kindLabel = item.overlapKind === 'unplanned_roster_deviation'
        ? 'خارج الروستر المجدول'
        : 'إضافي متزامن';
      const chargeableHrs = safeNum(item.chargeableOvertimeHours ?? item.overtimeHours, 0);
      const estCost = Math.round(safeNum(item.financialCostEstimate, 0));

      const rowData = [
        idx + 1,
        safeStr(item.employeeName, 'موظف'),
        safeStr(item.roleGroupLabel || item.employeeRole, 'موظف'),
        safeStr(item.rosterScheduledLabel, 'بدون جدول شهري'),
        kindLabel,
        safeStr(item.otStartTime, '--:--'),
        safeStr(item.otEndTime, '--:--'),
        `${chargeableHrs} س`,
        colleaguesText,
        `${estCost} ج.م`,
        item.isCarryOverFromPrevDay
          ? 'امتداد وردية ليلية — تداخل نفس الوظيفة'
          : 'تداخل نفس الوظيفة — مدير الفرع مستثنى'
      ];

      rowData.forEach((val, colIdx) => {
        const cell = wsOverlap.getCell(rIdx, colIdx + 1);
        cell.value = val;
        cell.font = { name: 'Arial', size: 9.5, color: { argb: THEME.textDark } };
        cell.alignment = { horizontal: colIdx === 1 || colIdx === 8 ? 'right' : 'center', vertical: 'middle' };
        cell.border = THIN_BORDER;

        if (colIdx === 4) {
          cell.font = { name: 'Arial', bold: true, size: 9.5, color: { argb: 'C2410C' } };
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEDD5' } };
        }
      });

      wsOverlap.getRow(rIdx).height = 23;
    });
  }

  // ══════════════════════════════════════════════════════════════════════════════
  // الورقة الثالثة: 📊 إحصائيات التغطية وساعات اليوم (Coverage Analytics)
  // ══════════════════════════════════════════════════════════════════════════════
  const wsCoverage = wb.addWorksheet('إحصائيات التغطية اليومية', {
    views: [{ rightToLeft: true, showGridLines: true, state: 'frozen', ySplit: 4 }]
  });

  wsCoverage.mergeCells('A1:G1');
  const covTitle = wsCoverage.getCell('A1');
  covTitle.value = `📊 تحليل تغطية ساعات اليوم الـ 24 للفرع وتغطية الصيادلة — ${branchName}`;
  covTitle.font = { name: 'Arial', bold: true, size: 13, color: { argb: THEME.white } };
  covTitle.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.headerBg } };
  covTitle.alignment = { horizontal: 'center', vertical: 'middle' };
  wsCoverage.getRow(1).height = 34;

  wsCoverage.mergeCells('A2:G2');
  const covMeta = wsCoverage.getCell('A2');
  covMeta.value = `التاريخ: ${cleanDate}  |  ساعات عمل الفرع: ${operatingLabel}  |  ساعات عجز الصيادلة: ${pharmGapCount} ساعة`;
  covMeta.font = { name: 'Arial', bold: true, size: 10, color: { argb: THEME.white } };
  covMeta.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.subHeaderBg } };
  covMeta.alignment = { horizontal: 'center', vertical: 'middle' };
  wsCoverage.getRow(2).height = 22;

  wsCoverage.getRow(3).height = 6;

  const covHeaders = [
    { title: 'الساعة', width: 15 },
    { title: 'ساعات الفرع الرسمية', width: 20 },
    { title: 'إجمالي الحاضرين', width: 15 },
    { title: 'حالة التغطية', width: 24 },
    { title: 'عدد الصيادلة', width: 14 },
    { title: 'تفصيل الأدوار', width: 34 },
    { title: 'أسماء الموظفين المتواجدين', width: 42 }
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
    const hr = safeNum(d?.hour, idx);
    const hourLabel = `${String(hr).padStart(2, '0')}:00 - ${String((hr + 1) % 24).padStart(2, '0')}:00`;
    const isOpen = branchOperatingHours ? branchOperatingHours.isHourInOperatingWindow(hr) : true;
    const count = safeNum(d?.totalCount ?? d?.count, 0);
    const pharmCount = safeNum(d?.pharmacistCount, 0);
    const isPharmGap = d?.isPharmacistGap !== undefined
      ? Boolean(d.isPharmacistGap)
      : Boolean(isOpen && pharmCount === 0);
    const staffNames = Array.isArray(d?.employees) && d.employees.length > 0
      ? d.employees.map((e) => safeStr(e?.name, 'موظف')).join('، ')
      : '—';
    const breakdownText = formatRoleBreakdownSummary(d?.roleBreakdown);

    let covStatus = 'مغطى بصيدلي بانتظام';
    let statusColor = '15803D';
    let statusBg = 'DCFCE7';

    if (!isOpen) {
      covStatus = 'خارج ساعات العمل';
      statusColor = '64748B';
      statusBg = 'F1F5F9';
    } else if (count === 0) {
      covStatus = 'عجز وخلو تام (بدون أي صيدلي أو طاقم) ⚠️';
      statusColor = '991B1B';
      statusBg = 'FEE2E2';
    } else if (isPharmGap) {
      covStatus = 'عجز صيدلي ⚠️ (طاقم غير صيدلي فقط)';
      statusColor = 'C2410C';
      statusBg = 'FFEDD5';
    } else if (pharmCount === 1 && count === 1) {
      covStatus = 'صيدلي منفرد';
      statusColor = '92400E';
      statusBg = 'FEF3C7';
    } else if (count >= 4) {
      covStatus = 'ذروة تواجد عالية';
      statusColor = '3730A3';
      statusBg = 'E0E7FF';
    }

    const rowData = [
      hourLabel,
      isOpen ? 'ضمن ساعات العمل' : 'الفرع مغلق رسمياً',
      `${count} موظف`,
      covStatus,
      `${pharmCount} صيدلي`,
      breakdownText,
      staffNames
    ];

    rowData.forEach((val, cIdx) => {
      const cell = wsCoverage.getCell(rIdx, cIdx + 1);
      cell.value = val;
      cell.font = { name: 'Arial', size: 9.5, color: { argb: THEME.textDark } };
      cell.alignment = { horizontal: cIdx >= 5 ? 'right' : 'center', vertical: 'middle' };
      cell.border = THIN_BORDER;

      if (cIdx === 3) {
        cell.font = { name: 'Arial', bold: true, size: 9.5, color: { argb: statusColor } };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: statusBg } };
      }
    });

    wsCoverage.getRow(rIdx).height = 21;
  });

  // ══════════════════════════════════════════════════════════════════════════════
  // إنشاء المخزن المؤقت وتنزيل الملف في المتصفح عند التوفر
  // ══════════════════════════════════════════════════════════════════════════════
  const buffer = await wb.xlsx.writeBuffer();
  const fileName = `مخطط_بصمات_${branchName.replace(/\s+/g, '_')}_${cleanDate}.xlsx`;

  if (!skipDownload && typeof document !== 'undefined' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
    const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    link.click();
    URL.revokeObjectURL(url);
  }

  showToast('تم تصدير مصنف الإكسل البصري بنجاح', 'success');
  return { buffer, fileName };
}
