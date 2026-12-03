import { loadExcelJS } from './excelExport';
import { calcRawDurationMinutes } from './workHoursEngine';

const STYLES = {
  headerBg: 'FF0F766E',       // Deep Royal Emerald / Teal
  headerText: 'FFFFFFFF',     // White
  subHeaderBg: 'FF115E59',    // Dark Teal
  cardBg: 'FFF0FDFA',         // Soft Mint Card
  cardBorder: 'FF14B8A6',     // Teal Border
  tableHeadBg: 'FF134E4A',    // Dark Table Header
  tableHeadText: 'FFFFFFFF',
  altRowBg: 'FFF8FAFC',       // Subtle zebra row
  checkInGreenBg: 'FFDCFCE7', // Soft green for check in
  checkInGreenText: 'FF166534',
  checkOutRedBg: 'FFFEE2E2',  // Soft red for check out
  checkOutRedText: 'FF991B1B',
  overtimeBg: 'FFFEF3C7',     // Soft amber for overtime
  overtimeText: 'FF92400E',
  deficitBg: 'FFFFE4E6',      // Soft rose for undertime / deficit
  deficitText: 'FF9F1239',
  borderGray: 'FFCBD5E1',
  textDark: 'FF1E293B',
  textMuted: 'FF64748B',
  summaryBg: 'FFE6FFFA',
  totalHeadBg: 'FF0D9488',
  statusGreenBg: 'FFDCFCE7',
  statusGreenText: 'FF166534',
  statusAmberBg: 'FFFEF3C7',
  statusAmberText: 'FF92400E',
  statusRedBg: 'FFFEE2E2',
  statusRedText: 'FF991B1B'
};

const THIN_BORDER = { style: 'thin', color: { argb: STYLES.borderGray } };
const CELL_BORDER = { top: THIN_BORDER, left: THIN_BORDER, bottom: THIN_BORDER, right: THIN_BORDER };
const DOUBLE_BOTTOM_BORDER = {
  top: THIN_BORDER,
  left: THIN_BORDER,
  bottom: { style: 'double', color: { argb: 'FF0F766E' } },
  right: THIN_BORDER
};

export const ARABIC_DAYS = ['الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];

/**
 * دالة هندسية محصنة لتحليل التاريخ والتوقيت واليوم بدون أي تشويه من فروق التوقيت أو المتصفح
 * (Timezone-Immune Punch DateTime Parser)
 */
export function parsePunchDateTime(p) {
  if (!p) return { dateStr: '', timeStr: '', dayName: '-', epoch: 0 };

  let dateStr = '';
  let timeStr = '';

  // 1. إذا كان السجل يحتوي على الحقول الصريحة المهيأة مباشرة من السيرفر
  if (p.punch_date && p.punch_time_str) {
    dateStr = String(p.punch_date).trim();
    timeStr = String(p.punch_time_str).trim().slice(0, 8);
  } else if (p.punch_time_formatted) {
    const parts = String(p.punch_time_formatted).trim().split(/\s+/);
    dateStr = parts[0] || '';
    timeStr = (parts[1] || '').slice(0, 8);
  } else {
    // 2. تحليل حقل punch_time أو date/time كنص مجرد دون تحويلات UTC التلقائية
    const raw = String(p.punch_time || `${p.date || ''} ${p.time || ''}`).trim();
    const match = raw.match(/(\d{4}-\d{2}-\d{2})[T\s](\d{2}:\d{2}(?::\d{2})?)/);
    if (match) {
      dateStr = match[1];
      timeStr = match[2].length === 5 ? `${match[2]}:00` : match[2];
    } else if (p.date) {
      dateStr = String(p.date).trim();
      timeStr = p.time ? String(p.time).trim().slice(0, 8) : '00:00:00';
    }
  }

  // 3. استخراج اليوم العربي بشكل محايد للمنطقة الزمنية (استخدام ظهر اليوم لتفادي إزاحات منتصف الليل)
  let dayName = '-';
  let epoch = 0;

  if (dateStr) {
    const [y, m, d] = dateStr.split('-').map(Number);
    if (y && m && d) {
      const noonDate = new Date(y, m - 1, d, 12, 0, 0);
      dayName = ARABIC_DAYS[noonDate.getDay()] || '-';

      const [hh = 0, mm = 0, ss = 0] = timeStr ? timeStr.split(':').map(Number) : [0, 0, 0];
      epoch = new Date(y, m - 1, d, hh, mm, ss).getTime();
    }
  }

  return { dateStr, timeStr, dayName, epoch };
}

/**
 * دالة ذكية لتنقية وفلترة البصمات المكررة (Punch Deduplication Algorithm)
 */
export function deduplicatePunches(punches, windowMinutes = 5) {
  if (!Array.isArray(punches) || punches.length === 0) return [];

  const parsed = punches.map(p => {
    const dt = parsePunchDateTime(p);
    const action = p.action_type || p.actionType || (p.raw_punch_state === 1 ? 'check_out' : 'check_in');
    return {
      ...p,
      _cleanedDate: dt.dateStr,
      _cleanedTime: dt.timeStr,
      _dayName: dt.dayName,
      _epoch: dt.epoch,
      _normalizedAction: action
    };
  });

  const sorted = [...parsed].sort((a, b) => a._epoch - b._epoch);

  const windowMs = windowMinutes * 60 * 1000;
  const filtered = [];
  const lastPunchByEmp = new Map();

  for (const p of sorted) {
    const empId = p.employee_id || p.employeeId || p.device_user_pin || p.pin;
    const action = p._normalizedAction;

    const last = lastPunchByEmp.get(empId);

    if (last && (p._epoch - last.epoch) < windowMs && last.action === action) {
      continue;
    }

    lastPunchByEmp.set(empId, { epoch: p._epoch, action });
    filtered.push(p);
  }

  return filtered.reverse();
}

/**
 * محرك تصدير إكسيل الاحترافي المتطور لسجل البصمات وساعات العمل والوقت الإضافي
 * يحتوي على كامل الدوال الرياضية التفاعلية والمعادلات الحية (Live Excel Calculation Kernel):
 * 1. ورقة الملخص التنفيذي الشامل لكافة الكوادر مع بطاقات المؤشرات الإدارية وروابط التنقل التفاعلية.
 * 2. ورقة سجل البصمات الخام والتدقيق الأمني لكافة الحركات مع مؤشرات الشذوذ.
 * 3. ورقة عمل تفصيلية لكل موظف بمعادلات حساب الساعات الفعلية (MOD Time Difference)،
 *    والإضافي (Overtime IF)، والعجز (Deficit IF)، وصافي الساعات المعتمدة، والإجماليات (SUM, AVERAGEIF, COUNTIF).
 */
export async function exportBiometricPunchesExcel({
  punches = [],
  companyName = 'مجموعة صيدليات المروة والدكتور سيف',
  title = 'سجل البصمات وساعات العمل والوقت الإضافي',
  dateRangeStr = '',
  branchName = 'كافة الفروع',
  filterEmployeeName = 'كافة الكوادر',
  filterEmployeeId = 'ALL',
  deviceSerial = 'ALL',
  employees = [],
  branches = [],
  devices = [],
  showToast = null,
  enableDeduplication = true,
  dedupMinutes = 5,
  enablePerEmployeeSheets = true
}) {
  try {
    const ExcelJS = await loadExcelJS(showToast);
    if (!ExcelJS) throw new Error('فشل تحميل محرك ExcelJS');

    // 1. فلترة البيانات الأساسية
    let candidatePunches = [...punches];

    // فلترة بالجهاز المحدد
    if (deviceSerial && deviceSerial !== 'ALL') {
      candidatePunches = candidatePunches.filter(p =>
        String(p.device_serial || p.deviceSerial || '') === String(deviceSerial)
      );
    }

    // فلترة بالموظف المحدد مع المطابقة الذكية للـ PIN والكود والاسم
    if (filterEmployeeId && filterEmployeeId !== 'ALL') {
      const targetEmp = (employees || []).find(e =>
        String(e.id) === String(filterEmployeeId) ||
        String(e.code) === String(filterEmployeeId)
      );
      const targetCode = targetEmp?.code ? String(targetEmp.code).trim() : null;
      const targetPin = targetEmp?.biometricPin ? String(targetEmp.biometricPin).trim() : null;
      const targetName = (targetEmp?.name || filterEmployeeName || '').trim();

      candidatePunches = candidatePunches.filter(p => {
        const pEmpId = String(p.employee_id || p.employeeId || '').trim();
        const pPin = String(p.device_user_pin || p.pin || p.employee_code || '').trim();
        const pName = String(p.employee_name || p.employeeName || '').trim();

        if (pEmpId && pEmpId === String(filterEmployeeId)) return true;
        if (targetEmp && pEmpId === String(targetEmp.id)) return true;
        if (targetCode && pPin === targetCode) return true;
        if (targetPin && pPin === targetPin) return true;
        if (targetName && targetName !== 'كافة الكوادر' && pName && pName === targetName) return true;

        return false;
      });

      // إثراء الحركات المطابقة إذا كانت تفتقد للمعرف أو الاسم
      if (targetEmp) {
        candidatePunches = candidatePunches.map(p => ({
          ...p,
          employee_id: p.employee_id || targetEmp.id,
          employee_name: (!p.employee_name || p.employee_name === 'موظف غير معرف') ? targetEmp.name : p.employee_name,
          employee_code: p.employee_code || targetEmp.code || p.device_user_pin || ''
        }));
      }
    }

    // تطبيق خوارزمية منع التكرار
    const finalPunches = enableDeduplication
      ? deduplicatePunches(candidatePunches, dedupMinutes)
      : candidatePunches;

    const deduplicatedCount = candidatePunches.length - finalPunches.length;

    // 2. تجميع وتزاوج حركات كل موظف لاحتساب الجلسات والورديات
    const punchesByEmp = new Map();
    for (const p of finalPunches) {
      const empId = String(p.employee_id || p.employeeId || p.device_user_pin || p.pin || 'unknown');
      const list = punchesByEmp.get(empId) || [];
      list.push(p);
      punchesByEmp.set(empId, list);
    }

    // اسم الجهاز المختار للعرض
    const selectedDevObj = devices.find(d => String(d.serial_number) === String(deviceSerial));
    const deviceLabel = deviceSerial === 'ALL'
      ? 'كافة أجهزة البصمة'
      : `${selectedDevObj?.device_name || 'جهاز'} (${deviceSerial})`;

    // إنشاء مصنف الإكسيل
    const wb = new ExcelJS.Workbook();
    wb.creator = 'Pharma HR Cloud Biometrics Enterprise';
    wb.lastModifiedBy = 'Pharma HR System';
    wb.created = new Date();
    wb.modified = new Date();

    // 3. تجهيز أوراق العمل الفردية للموظفين وجلسات العمل
    const employeeDataRegistry = [];
    const createdSheetNames = new Set();
    createdSheetNames.add('ملخص الحضور والرواتب');
    createdSheetNames.add('سجل البصمات العام والتدقيق');

    for (const [empIdKey, empPunches] of punchesByEmp.entries()) {
      const empObj = employees.find(e =>
        String(e.id) === String(empIdKey) ||
        String(e.code) === String(empIdKey) ||
        empPunches.some(p => String(p.device_user_pin) === String(e.code) || String(p.device_user_pin) === String(e.id))
      );

      const firstPunch = empPunches[0] || {};
      const empName = empObj?.name || firstPunch.employee_name || firstPunch.employeeName || `موظف ${empIdKey}`;
      const empPin = firstPunch.device_user_pin || firstPunch.pin || empObj?.code || empIdKey;
      const branchObj = branches.find(b => String(b.id) === String(empObj?.branchId || firstPunch.branch_id));
      const empBranchName = branchObj?.name || firstPunch.branch_name || 'الإدارة العامة';
      const jobTitle = empObj?.jobTitle || empObj?.role || 'كادر صيدلي / إداري';
      const officialHours = parseFloat(empObj?.workHoursPerDay || empObj?.workHours) || 8.0;

      // توليد اسم الورقة (بحد أقصى 24 حرف وتطهير الرموز الممنوعة)
      let cleanTabName = empName.replace(/[\/\\?*\[\]:']/g, '-').trim().slice(0, 24);
      if (!cleanTabName) cleanTabName = `موظف ${empPin}`;
      let sheetName = cleanTabName;
      let suffix = 2;
      while (createdSheetNames.has(sheetName)) {
        sheetName = `${cleanTabName}_${suffix}`;
        suffix++;
      }
      createdSheetNames.add(sheetName);

      // محرك التزاوج الزمني الذكي للورديات (Intelligent Punch Pairing Engine)
      const parsedPunches = (empPunches || []).map(p => {
        const dt = parsePunchDateTime(p);
        const dateStr = dt.dateStr || p._cleanedDate || p.date || '';
        const timeFull = dt.timeStr || p._cleanedTime || p.time || '';
        const timeStr = timeFull.slice(0, 5);
        const dayName = dt.dayName || p._dayName || '-';
        const epoch = dt.epoch || p._epoch || 0;

        const action = p._normalizedAction || p.action_type || p.actionType;
        let isCheckIn;
        if (action === 'check_in' || action === 'shift_start') {
          isCheckIn = true;
        } else if (action === 'check_out' || action === 'shift_end') {
          isCheckIn = false;
        } else if (p.raw_punch_state === 1) {
          isCheckIn = false;
        } else if (p.raw_punch_state === 0) {
          isCheckIn = true;
        } else {
          isCheckIn = true;
        }

        return {
          ...p,
          dateStr,
          timeStr,
          dayName,
          epoch,
          isCheckIn,
          device: p.device_serial || p.deviceSerial || 'MB20'
        };
      }).filter(p => p.dateStr && p.timeStr).sort((a, b) => a.epoch - b.epoch);

      const pairedSessions = [];
      let pendingIn = null;

      parsedPunches.forEach(p => {
        if (p.isCheckIn) {
          if (pendingIn) {
            const diffMin = (p.epoch - pendingIn.epoch) / 60000;
            if (diffMin <= 1) return; // تجاهل البصمات المزدوجة اللحظية
            pairedSessions.push({
              dateStr: pendingIn.dateStr,
              dayName: pendingIn.dayName,
              firstIn: pendingIn.timeStr,
              lastOut: null,
              actualHours: 0,
              isOrphan: true,
              device: pendingIn.device,
              note: 'دخول بدون انصراف'
            });
          }
          pendingIn = p;
        } else {
          if (pendingIn) {
            const rawMins = calcRawDurationMinutes(pendingIn.timeStr, p.timeStr, {
              startDate: pendingIn.dateStr,
              endDate: p.dateStr,
              startEpoch: pendingIn.epoch,
              endEpoch: p.epoch
            });
            const actH = Math.round((rawMins / 60) * 100) / 100;
            const isOvernight = pendingIn.dateStr !== p.dateStr;

            pairedSessions.push({
              dateStr: pendingIn.dateStr,
              dayName: pendingIn.dayName,
              firstIn: pendingIn.timeStr,
              lastOut: isOvernight ? `${p.timeStr} (+1)` : p.timeStr,
              actualHours: actH,
              isOvernight,
              device: p.device || pendingIn.device,
              note: isOvernight ? 'وردية ليلية (+1)' : (rawMins === 0 ? 'بصمة مكررة (0 س)' : '')
            });
            pendingIn = null;
          } else {
            pairedSessions.push({
              dateStr: p.dateStr,
              dayName: p.dayName,
              firstIn: null,
              lastOut: p.timeStr,
              actualHours: 0,
              isOrphan: true,
              device: p.device,
              note: 'انصراف بدون دخول'
            });
          }
        }
      });

      if (pendingIn) {
        pairedSessions.push({
          dateStr: pendingIn.dateStr,
          dayName: pendingIn.dayName,
          firstIn: pendingIn.timeStr,
          lastOut: null,
          actualHours: 0,
          isOrphan: true,
          device: pendingIn.device,
          note: 'دخول بدون انصراف'
        });
      }

      const sortedSessions = pairedSessions.sort((a, b) => a.dateStr.localeCompare(b.dateStr));

      // حساب القيم الإحصائية المسبقة لهذا الموظف
      let totActual = 0;
      let totOfficial = 0;
      let totOvertime = 0;
      let totDeficit = 0;
      let attendedDays = 0;
      let otDays = 0;
      let defDays = 0;

      sortedSessions.forEach(s => {
        const act = parseFloat(s.actualHours) || 0;
        totActual += act;
        totOfficial += officialHours;
        if (act > 0) {
          attendedDays++;
          if (act > officialHours) {
            totOvertime += (act - officialHours);
            otDays++;
          } else if (act < officialHours) {
            totDeficit += (officialHours - act);
            defDays++;
          }
        }
      });

      totActual = Math.round(totActual * 100) / 100;
      totOfficial = Math.round(totOfficial * 100) / 100;
      totOvertime = Math.round(totOvertime * 100) / 100;
      totDeficit = Math.round(totDeficit * 100) / 100;
      const totNet = totActual; // صافي الساعات المعتمدة
      const absentDays = Math.max(0, sortedSessions.length - attendedDays);
      const avgDailyHours = attendedDays > 0 ? Math.round((totActual / attendedDays) * 100) / 100 : 0;
      const commitmentRate = totOfficial > 0 ? Math.round((totActual / totOfficial) * 1000) / 10 : 0;

      employeeDataRegistry.push({
        empId: empIdKey,
        empName,
        empPin,
        empBranchName,
        jobTitle,
        officialHours,
        sheetName,
        sortedSessions,
        stats: {
          totActual,
          totOfficial,
          totOvertime,
          totDeficit,
          totNet,
          attendedDays,
          absentDays,
          otDays,
          defDays,
          avgDailyHours,
          commitmentRate
        }
      });
    }

    // ════════════════════════════════════════════════════════════════════════════
    // ورقة العمل 1: 📊 ملخص الحضور والرواتب الشامل (Executive Attendance & Payroll Master Summary)
    // ════════════════════════════════════════════════════════════════════════════
    const wsExec = wb.addWorksheet('ملخص الحضور والرواتب', {
      views: [{ rightToLeft: true }],
      pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1 }
    });

    let exRow = 1;

    // ترويسة الصفحة التنفيذية
    wsExec.mergeCells(`A${exRow}:N${exRow}`);
    const exHeaderCell = wsExec.getCell(`A${exRow}`);
    exHeaderCell.value = `🏛️ ${companyName} - ملخص الحضور وساعات العمل والوقت الإضافي`;
    exHeaderCell.font = { name: 'Arial', bold: true, size: 16, color: { argb: STYLES.headerText } };
    exHeaderCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: STYLES.headerBg } };
    exHeaderCell.alignment = { horizontal: 'center', vertical: 'middle' };
    wsExec.getRow(exRow).height = 36;
    exRow++;

    wsExec.mergeCells(`A${exRow}:N${exRow}`);
    const exSubCell = wsExec.getCell(`A${exRow}`);
    exSubCell.value = `كشف الإدارة التنفيذي العام | الجهاز: ${deviceLabel} | الفرع: ${branchName} | الفترة: ${dateRangeStr || 'كافة السجلات'}`;
    exSubCell.font = { name: 'Arial', bold: true, size: 11, color: { argb: 'FFE2E8F0' } };
    exSubCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: STYLES.subHeaderBg } };
    exSubCell.alignment = { horizontal: 'center', vertical: 'middle' };
    wsExec.getRow(exRow).height = 24;
    exRow++;

    // سطر فاصل
    exRow++;

    // صف بطاقات المؤشرات الإدارية العامة KPI
    const exKpiRow = exRow;
    wsExec.getRow(exKpiRow).height = 32;

    // حساب الإجماليات الشاملة لكافة الكوادر
    let grandTotActual = 0;
    let grandTotOfficial = 0;
    let grandTotOvertime = 0;
    let grandTotDeficit = 0;
    let grandTotNet = 0;
    let grandAttendedDays = 0;

    employeeDataRegistry.forEach(item => {
      grandTotActual += item.stats.totActual;
      grandTotOfficial += item.stats.totOfficial;
      grandTotOvertime += item.stats.totOvertime;
      grandTotDeficit += item.stats.totDeficit;
      grandTotNet += item.stats.totNet;
      grandAttendedDays += item.stats.attendedDays;
    });

    grandTotActual = Math.round(grandTotActual * 100) / 100;
    grandTotOfficial = Math.round(grandTotOfficial * 100) / 100;
    grandTotOvertime = Math.round(grandTotOvertime * 100) / 100;
    grandTotDeficit = Math.round(grandTotDeficit * 100) / 100;
    grandTotNet = Math.round(grandTotNet * 100) / 100;
    const grandCommitment = grandTotOfficial > 0 ? Math.round((grandTotActual / grandTotOfficial) * 1000) / 10 : 0;

    // كارت 1: الساعات الفعلية
    wsExec.mergeCells(`A${exKpiRow}:B${exKpiRow}`);
    const kpi1 = wsExec.getCell(`A${exKpiRow}`);
    kpi1.value = `⏱️ الساعات الفعلية: ${grandTotActual} س`;
    kpi1.font = { name: 'Arial', bold: true, size: 11, color: { argb: 'FF0F766E' } };
    kpi1.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: STYLES.cardBg } };
    kpi1.alignment = { horizontal: 'center', vertical: 'middle' };
    kpi1.border = CELL_BORDER;

    // كارت 2: الساعات الرسمية
    wsExec.mergeCells(`C${exKpiRow}:D${exKpiRow}`);
    const kpi2 = wsExec.getCell(`C${exKpiRow}`);
    kpi2.value = `📋 الساعات المطلوبة: ${grandTotOfficial} س`;
    kpi2.font = { name: 'Arial', bold: true, size: 11, color: { argb: STYLES.textDark } };
    kpi2.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: STYLES.cardBg } };
    kpi2.alignment = { horizontal: 'center', vertical: 'middle' };
    kpi2.border = CELL_BORDER;

    // كارت 3: الإضافي
    wsExec.mergeCells(`E${exKpiRow}:G${exKpiRow}`);
    const kpi3 = wsExec.getCell(`E${exKpiRow}`);
    kpi3.value = `⭐ إجمالي الإضافي (+): ${grandTotOvertime} س`;
    kpi3.font = { name: 'Arial', bold: true, size: 11, color: { argb: STYLES.overtimeText } };
    kpi3.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: STYLES.overtimeBg } };
    kpi3.alignment = { horizontal: 'center', vertical: 'middle' };
    kpi3.border = CELL_BORDER;

    // كارت 4: العجز / النقص
    wsExec.mergeCells(`H${exKpiRow}:I${exKpiRow}`);
    const kpi4 = wsExec.getCell(`H${exKpiRow}`);
    kpi4.value = `⚠️ إجمالي العجز (-): ${grandTotDeficit} س`;
    kpi4.font = { name: 'Arial', bold: true, size: 11, color: { argb: STYLES.deficitText } };
    kpi4.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: STYLES.deficitBg } };
    kpi4.alignment = { horizontal: 'center', vertical: 'middle' };
    kpi4.border = CELL_BORDER;

    // كارت 5: صافي الساعات المعتمدة
    wsExec.mergeCells(`J${exKpiRow}:L${exKpiRow}`);
    const kpi5 = wsExec.getCell(`J${exKpiRow}`);
    kpi5.value = `💰 صافي المستحق: ${grandTotNet} س`;
    kpi5.font = { name: 'Arial', bold: true, size: 12, color: { argb: 'FF047857' } };
    kpi5.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD1FAE5' } };
    kpi5.alignment = { horizontal: 'center', vertical: 'middle' };
    kpi5.border = CELL_BORDER;

    // كارت 6: نسبة الالتزام
    wsExec.mergeCells(`M${exKpiRow}:N${exKpiRow}`);
    const kpi6 = wsExec.getCell(`M${exKpiRow}`);
    kpi6.value = `📈 معدل الالتزام: ${grandCommitment}%`;
    kpi6.font = { name: 'Arial', bold: true, size: 11, color: { argb: 'FF1D4ED8' } };
    kpi6.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEFF6FF' } };
    kpi6.alignment = { horizontal: 'center', vertical: 'middle' };
    kpi6.border = CELL_BORDER;

    exRow += 2;

    // أعمدة جدول الملخص التنفيذي
    const execHeaders = [
      { text: '#', width: 6 },
      { text: 'كود البصمة (PIN)', width: 16 },
      { text: 'اسم الموظف', width: 26 },
      { text: 'المسمى الوظيفي', width: 22 },
      { text: 'الفرع التابع له', width: 22 },
      { text: 'الساعات التعاقدية (يومياً)', width: 20 },
      { text: 'أيام الحضور', width: 14 },
      { text: 'ساعات العمل الفعلية', width: 20 },
      { text: 'الساعات المطلوبة', width: 18 },
      { text: 'ساعات الإضافي (+)', width: 18 },
      { text: 'ساعات العجز (-)', width: 18 },
      { text: 'صافي الساعات المستحقة', width: 22 },
      { text: 'نسبة الالتزام %', width: 16 },
      { text: 'كشف الموظف التفصيلي', width: 22 }
    ];

    const exHeadRow = wsExec.getRow(exRow);
    exHeadRow.height = 28;
    execHeaders.forEach((h, idx) => {
      const colLetter = String.fromCharCode(65 + idx);
      const cell = wsExec.getCell(`${colLetter}${exRow}`);
      cell.value = h.text;
      cell.font = { name: 'Arial', bold: true, size: 10, color: { argb: STYLES.tableHeadText } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: STYLES.tableHeadBg } };
      cell.alignment = { horizontal: 'center', vertical: 'middle' };
      cell.border = CELL_BORDER;
      wsExec.getColumn(idx + 1).width = h.width;
    });
    exRow++;

    const execStartRow = exRow;

    // تعبئة صفوف الملخص التنفيذي بمعادلات إكسيل الحية
    employeeDataRegistry.forEach((empData, idx) => {
      const curRow = wsExec.getRow(exRow);
      curRow.height = 24;
      const isAlt = idx % 2 === 1;
      const rowBg = isAlt ? STYLES.altRowBg : 'FFFFFFFF';

      // 1. #
      const c1 = wsExec.getCell(`A${exRow}`);
      c1.value = idx + 1;
      c1.alignment = { horizontal: 'center', vertical: 'middle' };
      c1.border = CELL_BORDER;
      c1.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: rowBg } };

      // 2. PIN
      const c2 = wsExec.getCell(`B${exRow}`);
      c2.value = empData.empPin;
      c2.alignment = { horizontal: 'center', vertical: 'middle' };
      c2.border = CELL_BORDER;
      c2.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: rowBg } };

      // 3. اسم الموظف
      const c3 = wsExec.getCell(`C${exRow}`);
      c3.value = empData.empName;
      c3.font = { name: 'Arial', bold: true, color: { argb: STYLES.textDark } };
      c3.alignment = { horizontal: 'right', vertical: 'middle' };
      c3.border = CELL_BORDER;
      c3.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: rowBg } };

      // 4. المسمى الوظيفي
      const c4 = wsExec.getCell(`D${exRow}`);
      c4.value = empData.jobTitle;
      c4.alignment = { horizontal: 'right', vertical: 'middle' };
      c4.border = CELL_BORDER;
      c4.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: rowBg } };

      // 5. الفرع
      const c5 = wsExec.getCell(`E${exRow}`);
      c5.value = empData.empBranchName;
      c5.alignment = { horizontal: 'right', vertical: 'middle' };
      c5.border = CELL_BORDER;
      c5.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: rowBg } };

      // 6. الساعات التعاقدية
      const c6 = wsExec.getCell(`F${exRow}`);
      c6.value = empData.officialHours;
      c6.numFmt = '0.00';
      c6.alignment = { horizontal: 'center', vertical: 'middle' };
      c6.border = CELL_BORDER;
      c6.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: rowBg } };

      // 7. أيام الحضور
      const c7 = wsExec.getCell(`G${exRow}`);
      c7.value = {
        formula: `COUNTIF('${empData.sheetName}'!F6:F${empData.sortedSessions.length + 5}, ">0")`,
        result: empData.stats.attendedDays
      };
      c7.numFmt = '#,##0';
      c7.alignment = { horizontal: 'center', vertical: 'middle' };
      c7.border = CELL_BORDER;
      c7.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: rowBg } };

      // 8. ساعات العمل الفعلية (رابط حي لخلية الإجمالي في ورقة الموظف)
      const empTotalRowIndex = empData.sortedSessions.length + 6;
      const c8 = wsExec.getCell(`H${exRow}`);
      c8.value = {
        formula: `'${empData.sheetName}'!F${empTotalRowIndex}`,
        result: empData.stats.totActual
      };
      c8.numFmt = '0.00';
      c8.font = { name: 'Arial', bold: true, color: { argb: 'FF0F766E' } };
      c8.alignment = { horizontal: 'center', vertical: 'middle' };
      c8.border = CELL_BORDER;
      c8.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: rowBg } };

      // 9. الساعات المطلوبة
      const c9 = wsExec.getCell(`I${exRow}`);
      c9.value = {
        formula: `'${empData.sheetName}'!G${empTotalRowIndex}`,
        result: empData.stats.totOfficial
      };
      c9.numFmt = '0.00';
      c9.alignment = { horizontal: 'center', vertical: 'middle' };
      c9.border = CELL_BORDER;
      c9.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: rowBg } };

      // 10. ساعات الوقت الإضافي (+)
      const c10 = wsExec.getCell(`J${exRow}`);
      c10.value = {
        formula: `'${empData.sheetName}'!H${empTotalRowIndex}`,
        result: empData.stats.totOvertime
      };
      c10.numFmt = '0.00';
      c10.font = { name: 'Arial', bold: true, color: { argb: STYLES.overtimeText } };
      c10.alignment = { horizontal: 'center', vertical: 'middle' };
      c10.border = CELL_BORDER;
      c10.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: STYLES.overtimeBg } };

      // 11. ساعات العجز (-)
      const c11 = wsExec.getCell(`K${exRow}`);
      c11.value = {
        formula: `'${empData.sheetName}'!I${empTotalRowIndex}`,
        result: empData.stats.totDeficit
      };
      c11.numFmt = '0.00';
      c11.font = { name: 'Arial', bold: true, color: { argb: STYLES.deficitText } };
      c11.alignment = { horizontal: 'center', vertical: 'middle' };
      c11.border = CELL_BORDER;
      c11.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: STYLES.deficitBg } };

      // 12. صافي الساعات المستحقة للراتب
      const c12 = wsExec.getCell(`L${exRow}`);
      c12.value = {
        formula: `'${empData.sheetName}'!K${empTotalRowIndex}`,
        result: empData.stats.totNet
      };
      c12.numFmt = '0.00';
      c12.font = { name: 'Arial', bold: true, size: 11, color: { argb: 'FF047857' } };
      c12.alignment = { horizontal: 'center', vertical: 'middle' };
      c12.border = CELL_BORDER;
      c12.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD1FAE5' } };

      // 13. نسبة الالتزام % (معادلة حية: الفعلية / المطلوبة)
      const c13 = wsExec.getCell(`M${exRow}`);
      c13.value = {
        formula: `IF(I${exRow}>0, ROUND((H${exRow}/I${exRow})*100, 1), 0)`,
        result: empData.stats.commitmentRate
      };
      c13.numFmt = '0.0"%"';
      c13.alignment = { horizontal: 'center', vertical: 'middle' };
      c13.border = CELL_BORDER;
      c13.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: rowBg } };

      // 14. رابط الانتقال لورقة الموظف التفصيلية
      const c14 = wsExec.getCell(`N${exRow}`);
      c14.value = {
        text: '🔍 عرض الكشف التفصيلي',
        hyperlink: `#'${empData.sheetName}'!A1`,
        tooltip: `انتقال لكشف حضور ${empData.empName}`
      };
      c14.font = { name: 'Arial', bold: true, color: { argb: 'FF0284C7' }, underline: true };
      c14.alignment = { horizontal: 'center', vertical: 'middle' };
      c14.border = CELL_BORDER;
      c14.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: rowBg } };

      exRow++;
    });

    const execEndRow = exRow - 1;

    // صف الإجمالي العام النهائي للملخص التنفيذي
    if (execEndRow >= execStartRow) {
      const exTotRow = wsExec.getRow(exRow);
      exTotRow.height = 30;

      wsExec.mergeCells(`A${exRow}:F${exRow}`);
      const exTotLabel = wsExec.getCell(`A${exRow}`);
      exTotLabel.value = '🏆 الإجمالي العام لكافة الكوادر:';
      exTotLabel.font = { name: 'Arial', bold: true, size: 11, color: { argb: '#FFFFFF' } };
      exTotLabel.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: STYLES.totalHeadBg } };
      exTotLabel.alignment = { horizontal: 'center', vertical: 'middle' };
      exTotLabel.border = DOUBLE_BOTTOM_BORDER;

      // مجموع أيام الحضور
      const cTotDays = wsExec.getCell(`G${exRow}`);
      cTotDays.value = {
        formula: `SUM(G${execStartRow}:G${execEndRow})`,
        result: grandAttendedDays
      };
      cTotDays.numFmt = '#,##0';
      cTotDays.font = { name: 'Arial', bold: true, size: 11, color: { argb: STYLES.textDark } };
      cTotDays.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: STYLES.summaryBg } };
      cTotDays.alignment = { horizontal: 'center', vertical: 'middle' };
      cTotDays.border = DOUBLE_BOTTOM_BORDER;

      // مجموع الساعات الفعلية
      const cTotAct = wsExec.getCell(`H${exRow}`);
      cTotAct.value = {
        formula: `ROUND(SUM(H${execStartRow}:H${execEndRow}), 2)`,
        result: grandTotActual
      };
      cTotAct.numFmt = '0.00';
      cTotAct.font = { name: 'Arial', bold: true, size: 12, color: { argb: 'FF0F766E' } };
      cTotAct.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: STYLES.summaryBg } };
      cTotAct.alignment = { horizontal: 'center', vertical: 'middle' };
      cTotAct.border = DOUBLE_BOTTOM_BORDER;

      // مجموع الساعات الرسمية
      const cTotReq = wsExec.getCell(`I${exRow}`);
      cTotReq.value = {
        formula: `ROUND(SUM(I${execStartRow}:I${execEndRow}), 2)`,
        result: grandTotOfficial
      };
      cTotReq.numFmt = '0.00';
      cTotReq.font = { name: 'Arial', bold: true, size: 11, color: { argb: STYLES.textDark } };
      cTotReq.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: STYLES.summaryBg } };
      cTotReq.alignment = { horizontal: 'center', vertical: 'middle' };
      cTotReq.border = DOUBLE_BOTTOM_BORDER;

      // مجموع الإضافي
      const cTotOt = wsExec.getCell(`J${exRow}`);
      cTotOt.value = {
        formula: `ROUND(SUM(J${execStartRow}:J${execEndRow}), 2)`,
        result: grandTotOvertime
      };
      cTotOt.numFmt = '0.00';
      cTotOt.font = { name: 'Arial', bold: true, size: 12, color: { argb: STYLES.overtimeText } };
      cTotOt.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: STYLES.overtimeBg } };
      cTotOt.alignment = { horizontal: 'center', vertical: 'middle' };
      cTotOt.border = DOUBLE_BOTTOM_BORDER;

      // مجموع العجز
      const cTotDef = wsExec.getCell(`K${exRow}`);
      cTotDef.value = {
        formula: `ROUND(SUM(K${execStartRow}:K${execEndRow}), 2)`,
        result: grandTotDeficit
      };
      cTotDef.numFmt = '0.00';
      cTotDef.font = { name: 'Arial', bold: true, size: 12, color: { argb: STYLES.deficitText } };
      cTotDef.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: STYLES.deficitBg } };
      cTotDef.alignment = { horizontal: 'center', vertical: 'middle' };
      cTotDef.border = DOUBLE_BOTTOM_BORDER;

      // مجموع صافي الساعات
      const cTotNet = wsExec.getCell(`L${exRow}`);
      cTotNet.value = {
        formula: `ROUND(SUM(L${execStartRow}:L${execEndRow}), 2)`,
        result: grandTotNet
      };
      cTotNet.numFmt = '0.00';
      cTotNet.font = { name: 'Arial', bold: true, size: 13, color: { argb: 'FF047857' } };
      cTotNet.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD1FAE5' } };
      cTotNet.alignment = { horizontal: 'center', vertical: 'middle' };
      cTotNet.border = DOUBLE_BOTTOM_BORDER;

      // متوسط نسبة الالتزام الشامل
      const cTotCommit = wsExec.getCell(`M${exRow}`);
      cTotCommit.value = {
        formula: `IF(SUM(I${execStartRow}:I${execEndRow})>0, ROUND((SUM(H${execStartRow}:H${execEndRow})/SUM(I${execStartRow}:I${execEndRow}))*100, 1), 0)`,
        result: grandCommitment
      };
      cTotCommit.numFmt = '0.0"%"';
      cTotCommit.font = { name: 'Arial', bold: true, size: 11, color: { argb: 'FF1D4ED8' } };
      cTotCommit.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEFF6FF' } };
      cTotCommit.alignment = { horizontal: 'center', vertical: 'middle' };
      cTotCommit.border = DOUBLE_BOTTOM_BORDER;

      // ملاحظة ختامية
      const cTotNote = wsExec.getCell(`N${exRow}`);
      cTotNote.value = 'معادلات تفاعلية حية ⚡';
      cTotNote.font = { name: 'Arial', bold: true, italic: true, size: 9, color: { argb: STYLES.textMuted } };
      cTotNote.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: STYLES.summaryBg } };
      cTotNote.alignment = { horizontal: 'center', vertical: 'middle' };
      cTotNote.border = DOUBLE_BOTTOM_BORDER;

      exRow++;
    }

    // ════════════════════════════════════════════════════════════════════════════
    // ورقة العمل 2: 📋 سجل البصمات العام والتدقيق الأمني (Master Biometric Audit Ledger)
    // ════════════════════════════════════════════════════════════════════════════
    const wsMaster = wb.addWorksheet('سجل البصمات العام والتدقيق', {
      views: [{ rightToLeft: true }],
      pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1 }
    });

    let mRow = 1;

    // الترويسة الرئيسية
    wsMaster.mergeCells(`A${mRow}:J${mRow}`);
    const mTitleCell = wsMaster.getCell(`A${mRow}`);
    mTitleCell.value = `🏛️ ${companyName}`;
    mTitleCell.font = { name: 'Arial', bold: true, size: 16, color: { argb: STYLES.headerText } };
    mTitleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: STYLES.headerBg } };
    mTitleCell.alignment = { horizontal: 'center', vertical: 'middle' };
    wsMaster.getRow(mRow).height = 36;
    mRow++;

    wsMaster.mergeCells(`A${mRow}:J${mRow}`);
    const mSubCell = wsMaster.getCell(`A${mRow}`);
    mSubCell.value = `${title} | الجهاز: ${deviceLabel} | الفرع: ${branchName} | الفترة: ${dateRangeStr || 'كافة السجلات'}`;
    mSubCell.font = { name: 'Arial', bold: true, size: 11, color: { argb: 'FFE2E8F0' } };
    mSubCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: STYLES.subHeaderBg } };
    mSubCell.alignment = { horizontal: 'center', vertical: 'middle' };
    wsMaster.getRow(mRow).height = 24;
    mRow++;

    // بطاقات المؤشرات الإدارية KPI
    mRow++;
    const kpiRow = mRow;

    wsMaster.mergeCells(`A${kpiRow}:B${kpiRow}`);
    const k1 = wsMaster.getCell(`A${kpiRow}`);
    k1.value = `إجمالي الحركات: ${finalPunches.length}`;
    k1.font = { name: 'Arial', bold: true, size: 11, color: { argb: 'FF0D9488' } };
    k1.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: STYLES.cardBg } };
    k1.alignment = { horizontal: 'center', vertical: 'middle' };
    k1.border = CELL_BORDER;

    const uniqueEmpsCount = new Set(finalPunches.map(p => p.employee_id || p.employeeId || p.device_user_pin)).size;
    wsMaster.mergeCells(`C${kpiRow}:D${kpiRow}`);
    const k2 = wsMaster.getCell(`C${kpiRow}`);
    k2.value = `عدد الموظفين: ${uniqueEmpsCount}`;
    k2.font = { name: 'Arial', bold: true, size: 11, color: { argb: 'FF1E293B' } };
    k2.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: STYLES.cardBg } };
    k2.alignment = { horizontal: 'center', vertical: 'middle' };
    k2.border = CELL_BORDER;

    const anomaliesCount = finalPunches.filter(p => p.is_anomaly).length;
    wsMaster.mergeCells(`E${kpiRow}:G${kpiRow}`);
    const k3 = wsMaster.getCell(`E${kpiRow}`);
    k3.value = anomaliesCount > 0
      ? `المستبعد: ${deduplicatedCount} | ⚠️ شذوذ: ${anomaliesCount}`
      : `البصمات المكررة المستبعدة: ${deduplicatedCount} حركة`;
    k3.font = { name: 'Arial', bold: true, size: 11, color: { argb: anomaliesCount > 0 ? 'FFB45309' : 'FF92400E' } };
    k3.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFBEB' } };
    k3.alignment = { horizontal: 'center', vertical: 'middle' };
    k3.border = CELL_BORDER;

    wsMaster.mergeCells(`H${kpiRow}:J${kpiRow}`);
    const k4 = wsMaster.getCell(`H${kpiRow}`);
    k4.value = `الموظف المختار: ${filterEmployeeName}`;
    k4.font = { name: 'Arial', bold: false, size: 10, color: { argb: STYLES.textMuted } };
    k4.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: STYLES.cardBg } };
    k4.alignment = { horizontal: 'center', vertical: 'middle' };
    k4.border = CELL_BORDER;
    wsMaster.getRow(kpiRow).height = 28;

    mRow += 2;

    // أعمدة الجدول العام
    const masterHeaders = [
      { text: '#', width: 6 },
      { text: 'التاريخ', width: 14 },
      { text: 'اليوم', width: 12 },
      { text: 'الوقت', width: 12 },
      { text: 'كود الموظف (PIN)', width: 18 },
      { text: 'اسم الموظف', width: 28 },
      { text: 'الفرع التابع له', width: 20 },
      { text: 'نوع الحركة', width: 16 },
      { text: 'وسيلة البصمة', width: 18 },
      { text: 'سيريال الماكينة / ملاحظات', width: 26 }
    ];

    const masterHeadRow = wsMaster.getRow(mRow);
    masterHeadRow.height = 26;
    masterHeaders.forEach((h, idx) => {
      const colLetter = String.fromCharCode(65 + idx);
      const cell = wsMaster.getCell(`${colLetter}${mRow}`);
      cell.value = h.text;
      cell.font = { name: 'Arial', bold: true, size: 11, color: { argb: STYLES.tableHeadText } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: STYLES.tableHeadBg } };
      cell.alignment = { horizontal: 'center', vertical: 'middle' };
      cell.border = CELL_BORDER;
      wsMaster.getColumn(idx + 1).width = h.width;
    });
    mRow++;

    // صفوف الجدول العام
    finalPunches.forEach((p, idx) => {
      const pRow = wsMaster.getRow(mRow);
      pRow.height = 22;
      const isAlt = idx % 2 === 1;
      const rowBg = isAlt ? STYLES.altRowBg : 'FFFFFFFF';

      const dt = parsePunchDateTime(p);
      const dateStr = dt.dateStr || p._cleanedDate || p.date || '';
      const timeStr = dt.timeStr || p._cleanedTime || p.time || '';
      const dayName = dt.dayName || p._dayName || '-';

      const pin = p.device_user_pin || p.pin || p.employee_code || p.employeeCode || '-';
      const empName = p.employee_name || p.employeeName || 'موظف غير معرف';
      const bName = p.branch_name || p.branchName || (p.branch_id ? `فرع (${p.branch_id})` : 'الإدارة العامة');
      const action = p._normalizedAction || p.action_type || p.actionType;
      let isCheckIn;
      if (action === 'check_in' || action === 'shift_start') {
        isCheckIn = true;
      } else if (action === 'check_out' || action === 'shift_end') {
        isCheckIn = false;
      } else if (p.raw_punch_state === 1) {
        isCheckIn = false;
      } else if (p.raw_punch_state === 0) {
        isCheckIn = true;
      } else {
        isCheckIn = true;
      }
      const actionLabel = isCheckIn ? 'حضور (Check-In)' : 'انصراف (Check-Out)';

      let verifyLabel = '👆 بصمة الإصبع';
      const vt = String(p.verify_type || p.verifyType || '').toUpperCase();
      if (vt === 'FACE' || vt === 'FACE_KIOSK' || p.raw_verify_type === 15) {
        verifyLabel = '👤 بصمة الوجه';
      } else if (vt === 'PASSWORD' || vt === 'PASS') {
        verifyLabel = '🔑 كلمة مرور';
      } else if (vt === 'CARD' || vt === 'RFID') {
        verifyLabel = '💳 كارت ذكي';
      }

      let notes = p.anomaly_reason || p.process_notes || p.device_serial || p.deviceSerial || 'MB20 - ADMS';
      if (p.is_anomaly && !notes.includes('⚠️')) {
        notes = `⚠️ ${notes}`;
      }

      const rowValues = [
        idx + 1,
        dateStr,
        dayName,
        timeStr,
        pin,
        empName,
        bName,
        actionLabel,
        verifyLabel,
        notes
      ];

      rowValues.forEach((val, cIdx) => {
        const colLetter = String.fromCharCode(65 + cIdx);
        const cell = wsMaster.getCell(`${colLetter}${mRow}`);
        cell.value = val;
        cell.font = { name: 'Arial', size: 10, color: { argb: STYLES.textDark } };
        cell.alignment = { horizontal: cIdx === 5 ? 'right' : 'center', vertical: 'middle' };
        cell.border = CELL_BORDER;

        if (cIdx === 7) {
          cell.fill = {
            type: 'pattern',
            pattern: 'solid',
            fgColor: { argb: isCheckIn ? STYLES.checkInGreenBg : STYLES.checkOutRedBg }
          };
          cell.font = {
            name: 'Arial',
            bold: true,
            size: 10,
            color: { argb: isCheckIn ? STYLES.checkInGreenText : STYLES.checkOutRedText }
          };
        } else if (cIdx === 9 && p.is_anomaly) {
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFEDD5' } };
          cell.font = { name: 'Arial', bold: true, size: 9, color: { argb: 'FFC2410C' } };
        } else {
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: rowBg } };
        }
      });

      mRow++;
    });

    // ════════════════════════════════════════════════════════════════════════════
    // أوراق العمل 3..N: 👤 ورقة عمل تفصيلية لكل موظف بمعادلات وحسابات إكسيل الحية
    // ════════════════════════════════════════════════════════════════════════════
    if (enablePerEmployeeSheets) {
      for (const empData of employeeDataRegistry) {
        const wsEmp = wb.addWorksheet(empData.sheetName, {
          views: [{ rightToLeft: true }],
          pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1 }
        });

        let eRow = 1;

        // 1. ترويسة صفحة الموظف
        wsEmp.mergeCells(`A${eRow}:M${eRow}`);
        const empHeaderCell = wsEmp.getCell(`A${eRow}`);
        empHeaderCell.value = `🏛️ ${companyName} - كشف حضور وساعات عمل الموظف التفصيلي`;
        empHeaderCell.font = { name: 'Arial', bold: true, size: 15, color: { argb: STYLES.headerText } };
        empHeaderCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: STYLES.headerBg } };
        empHeaderCell.alignment = { horizontal: 'center', vertical: 'middle' };
        wsEmp.getRow(eRow).height = 34;
        eRow++;

        // 2. بطاقة بيانات الموظف الأساسية
        wsEmp.mergeCells(`A${eRow}:D${eRow}`);
        const info1 = wsEmp.getCell(`A${eRow}`);
        info1.value = `👤 الموظف: ${empData.empName} (PIN: ${empData.empPin})`;
        info1.font = { name: 'Arial', bold: true, size: 11, color: { argb: 'FF0F766E' } };
        info1.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: STYLES.cardBg } };
        info1.alignment = { horizontal: 'right', vertical: 'middle' };
        info1.border = CELL_BORDER;

        wsEmp.mergeCells(`E${eRow}:G${eRow}`);
        const info2 = wsEmp.getCell(`E${eRow}`);
        info2.value = `💼 الوظيفة: ${empData.jobTitle}`;
        info2.font = { name: 'Arial', bold: true, size: 11, color: { argb: STYLES.textDark } };
        info2.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: STYLES.cardBg } };
        info2.alignment = { horizontal: 'center', vertical: 'middle' };
        info2.border = CELL_BORDER;

        wsEmp.mergeCells(`H${eRow}:J${eRow}`);
        const info3 = wsEmp.getCell(`H${eRow}`);
        info3.value = `🏥 الفرع: ${empData.empBranchName}`;
        info3.font = { name: 'Arial', bold: true, size: 11, color: { argb: STYLES.textDark } };
        info3.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: STYLES.cardBg } };
        info3.alignment = { horizontal: 'center', vertical: 'middle' };
        info3.border = CELL_BORDER;

        wsEmp.mergeCells(`K${eRow}:M${eRow}`);
        const info4 = wsEmp.getCell(`K${eRow}`);
        info4.value = `⏱️ الساعات التعاقدية: ${empData.officialHours.toFixed(1)} س/يوم`;
        info4.font = { name: 'Arial', bold: true, size: 11, color: { argb: 'FF166534' } };
        info4.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: STYLES.cardBg } };
        info4.alignment = { horizontal: 'center', vertical: 'middle' };
        info4.border = CELL_BORDER;
        wsEmp.getRow(eRow).height = 28;
        eRow++;

        // سطر فاصل
        eRow++;

        // 3. أعمدة جدول الموظف التفصيلي مع كافة العمليات الحسابية
        const empHeaders = [
          { text: '#', width: 6 },
          { text: 'التاريخ', width: 14 },
          { text: 'اليوم', width: 12 },
          { text: 'بصمة الدخول (حضور)', width: 18 },
          { text: 'بصمة الخروج (انصراف)', width: 18 },
          { text: 'ساعات العمل الفعلية', width: 20 },
          { text: 'الساعات الرسمية', width: 18 },
          { text: 'الوقت الإضافي (+)', width: 18 },
          { text: 'ساعات العجز (-)', width: 18 },
          { text: 'خصم الراحة', width: 14 },
          { text: 'صافي الساعات المعتمدة', width: 22 },
          { text: 'حالة الوردية', width: 20 },
          { text: 'الجهاز / ملاحظات', width: 24 }
        ];

        const empHeadRow = wsEmp.getRow(eRow);
        empHeadRow.height = 28;
        empHeaders.forEach((h, idx) => {
          const colLetter = String.fromCharCode(65 + idx);
          const cell = wsEmp.getCell(`${colLetter}${eRow}`);
          cell.value = h.text;
          cell.font = { name: 'Arial', bold: true, size: 10, color: { argb: STYLES.tableHeadText } };
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: STYLES.tableHeadBg } };
          cell.alignment = { horizontal: 'center', vertical: 'middle' };
          cell.border = CELL_BORDER;
          wsEmp.getColumn(idx + 1).width = h.width;
        });
        eRow++;

        const startDataRow = eRow;

        empData.sortedSessions.forEach((day, idx) => {
          const rowNum = eRow;
          const curRow = wsEmp.getRow(rowNum);
          curRow.height = 22;
          const isAlt = idx % 2 === 1;
          const rowBg = isAlt ? STYLES.altRowBg : 'FFFFFFFF';

          const inTime = day.firstIn || '';
          const outTime = day.lastOut || '';
          const actH = parseFloat(day.actualHours || 0);
          const offH = empData.officialHours;
          const otH = actH > offH ? Math.round((actH - offH) * 100) / 100 : 0;
          const defH = (actH > 0 && actH < offH) ? Math.round((offH - actH) * 100) / 100 : 0;
          const netH = actH;

          let statusText = '❌ بصمة غير مكتملة';
          if (actH > 0) {
            if (otH > 0) statusText = '⭐ حضور + إضافي';
            else if (defH > 0) statusText = '⚠️ حضور بعجز';
            else statusText = '✅ حضور منتظم';
          }

          // A: #
          const cA = wsEmp.getCell(`A${rowNum}`);
          cA.value = idx + 1;
          cA.alignment = { horizontal: 'center', vertical: 'middle' };
          cA.border = CELL_BORDER;
          cA.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: rowBg } };

          // B: التاريخ
          const cB = wsEmp.getCell(`B${rowNum}`);
          cB.value = day.dateStr;
          cB.alignment = { horizontal: 'center', vertical: 'middle' };
          cB.border = CELL_BORDER;
          cB.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: rowBg } };

          // C: اليوم
          const cC = wsEmp.getCell(`C${rowNum}`);
          cC.value = day.dayName;
          cC.alignment = { horizontal: 'center', vertical: 'middle' };
          cC.border = CELL_BORDER;
          cC.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: rowBg } };

          // D: وقت الحضور
          const cD = wsEmp.getCell(`D${rowNum}`);
          cD.value = inTime || '—';
          cD.alignment = { horizontal: 'center', vertical: 'middle' };
          cD.border = CELL_BORDER;
          cD.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: inTime ? STYLES.checkInGreenBg : rowBg } };
          cD.font = { name: 'Arial', bold: !!inTime, color: { argb: inTime ? STYLES.checkInGreenText : STYLES.textMuted } };

          // E: وقت الانصراف
          const cE = wsEmp.getCell(`E${rowNum}`);
          cE.value = outTime || '—';
          cE.alignment = { horizontal: 'center', vertical: 'middle' };
          cE.border = CELL_BORDER;
          cE.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: outTime ? STYLES.checkOutRedBg : rowBg } };
          cE.font = { name: 'Arial', bold: !!outTime, color: { argb: outTime ? STYLES.checkOutRedText : STYLES.textMuted } };

          // F: ساعات العمل الفعلية (معادلة إكسيل التفاعلية لحساب الفرق الزمني عبر منتصف الليل)
          const cF = wsEmp.getCell(`F${rowNum}`);
          cF.value = {
            formula: `IF(OR(D${rowNum}="—",E${rowNum}="—",D${rowNum}="",E${rowNum}=""),0,ROUND(MOD(IF(ISNUMBER(E${rowNum}),E${rowNum},TIMEVALUE(LEFT(E${rowNum},5)))-IF(ISNUMBER(D${rowNum}),D${rowNum},TIMEVALUE(LEFT(D${rowNum},5))),1)*24,2))`,
            result: actH
          };
          cF.numFmt = '0.00';
          cF.alignment = { horizontal: 'center', vertical: 'middle' };
          cF.border = CELL_BORDER;
          cF.font = { name: 'Arial', bold: true, color: { argb: 'FF0F766E' } };
          cF.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: rowBg } };

          // G: الساعات الرسمية المطلوبة
          const cG = wsEmp.getCell(`G${rowNum}`);
          cG.value = offH;
          cG.numFmt = '0.00';
          cG.alignment = { horizontal: 'center', vertical: 'middle' };
          cG.border = CELL_BORDER;
          cG.font = { name: 'Arial', color: { argb: STYLES.textDark } };
          cG.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: rowBg } };

          // H: الوقت الإضافي (+) (معادلة إكسيل: إذا كان الفعلي > الرسمي -> الفرق)
          const cH = wsEmp.getCell(`H${rowNum}`);
          cH.value = {
            formula: `ROUND(IF(F${rowNum}>G${rowNum},F${rowNum}-G${rowNum},0),2)`,
            result: otH
          };
          cH.numFmt = '0.00';
          cH.alignment = { horizontal: 'center', vertical: 'middle' };
          cH.border = CELL_BORDER;
          cH.font = { name: 'Arial', bold: true, color: { argb: STYLES.overtimeText } };
          cH.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: otH > 0 ? STYLES.overtimeBg : rowBg } };

          // I: ساعات العجز / النقص (-) (معادلة إكسيل: إذا كان الفعلي > 0 وأقل من الرسمي -> الفرق)
          const cI = wsEmp.getCell(`I${rowNum}`);
          cI.value = {
            formula: `ROUND(IF(AND(F${rowNum}>0,F${rowNum}<G${rowNum}),G${rowNum}-F${rowNum},0),2)`,
            result: defH
          };
          cI.numFmt = '0.00';
          cI.alignment = { horizontal: 'center', vertical: 'middle' };
          cI.border = CELL_BORDER;
          cI.font = { name: 'Arial', bold: true, color: { argb: STYLES.deficitText } };
          cI.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: defH > 0 ? STYLES.deficitBg : rowBg } };

          // J: خصم الراحة التعاقدية (معادلة إكسيل)
          const cJ = wsEmp.getCell(`J${rowNum}`);
          cJ.value = {
            formula: `IF(F${rowNum}>=8,0,0)`,
            result: 0
          };
          cJ.numFmt = '0.00';
          cJ.alignment = { horizontal: 'center', vertical: 'middle' };
          cJ.border = CELL_BORDER;
          cJ.font = { name: 'Arial', color: { argb: STYLES.textMuted } };
          cJ.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: rowBg } };

          // K: صافي الساعات المعتمدة للراتب (معادلة إكسيل: الفعلي - خصم الراحة)
          const cK = wsEmp.getCell(`K${rowNum}`);
          cK.value = {
            formula: `ROUND(F${rowNum}-J${rowNum},2)`,
            result: netH
          };
          cK.numFmt = '0.00';
          cK.alignment = { horizontal: 'center', vertical: 'middle' };
          cK.border = CELL_BORDER;
          cK.font = { name: 'Arial', bold: true, size: 11, color: { argb: 'FF047857' } };
          cK.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: actH > 0 ? 'FFD1FAE5' : rowBg } };

          // L: حالة الوردية (معادلة منطقية ديناميكية في إكسيل)
          const cL = wsEmp.getCell(`L${rowNum}`);
          cL.value = {
            formula: `IF(F${rowNum}=0,"❌ بصمة غير مكتملة",IF(H${rowNum}>0,"⭐ حضور + إضافي",IF(I${rowNum}>0,"⚠️ حضور بعجز","✅ حضور منتظم")))`,
            result: statusText
          };
          cL.alignment = { horizontal: 'center', vertical: 'middle' };
          cL.border = CELL_BORDER;
          cL.font = { name: 'Arial', bold: true, size: 9, color: { argb: STYLES.textDark } };
          cL.fill = {
            type: 'pattern',
            pattern: 'solid',
            fgColor: {
              argb: actH === 0 ? STYLES.statusRedBg : (otH > 0 ? STYLES.statusAmberBg : (defH > 0 ? 'FFFFF1F2' : STYLES.statusGreenBg))
            }
          };

          // M: الماكينة / الفرع / ملاحظات
          const cM = wsEmp.getCell(`M${rowNum}`);
          cM.value = day.note ? `${day.device || 'MB20'} (${day.note})` : (day.device || 'MB20');
          cM.alignment = { horizontal: 'center', vertical: 'middle' };
          cM.border = CELL_BORDER;
          cM.font = { name: 'Arial', size: 9, color: { argb: STYLES.textMuted } };
          cM.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: rowBg } };

          eRow++;
        });

        const endDataRow = eRow - 1;

        // 4. صف الإجمالي العام النهائي لكل موظف بمعادلات SUM التلقائية
        if (endDataRow >= startDataRow) {
          const totalRow = wsEmp.getRow(eRow);
          totalRow.height = 30;

          wsEmp.mergeCells(`A${eRow}:E${eRow}`);
          const cTotalLabel = wsEmp.getCell(`A${eRow}`);
          cTotalLabel.value = '🏆 إجمالي ساعات الشهر / الفترة:';
          cTotalLabel.font = { name: 'Arial', bold: true, size: 11, color: { argb: '#FFFFFF' } };
          cTotalLabel.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: STYLES.totalHeadBg } };
          cTotalLabel.alignment = { horizontal: 'center', vertical: 'middle' };
          cTotalLabel.border = DOUBLE_BOTTOM_BORDER;

          // مجموع الساعات الفعلية
          const cTotWorked = wsEmp.getCell(`F${eRow}`);
          cTotWorked.value = {
            formula: `ROUND(SUM(F${startDataRow}:F${endDataRow}),2)`,
            result: empData.stats.totActual
          };
          cTotWorked.numFmt = '0.00';
          cTotWorked.font = { name: 'Arial', bold: true, size: 12, color: { argb: 'FF0F766E' } };
          cTotWorked.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: STYLES.summaryBg } };
          cTotWorked.alignment = { horizontal: 'center', vertical: 'middle' };
          cTotWorked.border = DOUBLE_BOTTOM_BORDER;

          // مجموع الساعات الرسمية
          const cTotOfficial = wsEmp.getCell(`G${eRow}`);
          cTotOfficial.value = {
            formula: `ROUND(SUM(G${startDataRow}:G${endDataRow}),2)`,
            result: empData.stats.totOfficial
          };
          cTotOfficial.numFmt = '0.00';
          cTotOfficial.font = { name: 'Arial', bold: true, size: 11, color: { argb: STYLES.textDark } };
          cTotOfficial.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: STYLES.summaryBg } };
          cTotOfficial.alignment = { horizontal: 'center', vertical: 'middle' };
          cTotOfficial.border = DOUBLE_BOTTOM_BORDER;

          // مجموع الساعات الإضافية
          const cTotOvertime = wsEmp.getCell(`H${eRow}`);
          cTotOvertime.value = {
            formula: `ROUND(SUM(H${startDataRow}:H${endDataRow}),2)`,
            result: empData.stats.totOvertime
          };
          cTotOvertime.numFmt = '0.00';
          cTotOvertime.font = { name: 'Arial', bold: true, size: 12, color: { argb: STYLES.overtimeText } };
          cTotOvertime.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: STYLES.overtimeBg } };
          cTotOvertime.alignment = { horizontal: 'center', vertical: 'middle' };
          cTotOvertime.border = DOUBLE_BOTTOM_BORDER;

          // مجموع ساعات العجز
          const cTotDeficit = wsEmp.getCell(`I${eRow}`);
          cTotDeficit.value = {
            formula: `ROUND(SUM(I${startDataRow}:I${endDataRow}),2)`,
            result: empData.stats.totDeficit
          };
          cTotDeficit.numFmt = '0.00';
          cTotDeficit.font = { name: 'Arial', bold: true, size: 12, color: { argb: STYLES.deficitText } };
          cTotDeficit.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: STYLES.deficitBg } };
          cTotDeficit.alignment = { horizontal: 'center', vertical: 'middle' };
          cTotDeficit.border = DOUBLE_BOTTOM_BORDER;

          // مجموع خصومات الراحة
          const cTotBreak = wsEmp.getCell(`J${eRow}`);
          cTotBreak.value = {
            formula: `ROUND(SUM(J${startDataRow}:J${endDataRow}),2)`,
            result: 0
          };
          cTotBreak.numFmt = '0.00';
          cTotBreak.font = { name: 'Arial', bold: true, size: 11, color: { argb: STYLES.textMuted } };
          cTotBreak.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: STYLES.summaryBg } };
          cTotBreak.alignment = { horizontal: 'center', vertical: 'middle' };
          cTotBreak.border = DOUBLE_BOTTOM_BORDER;

          // مجموع صافي الساعات المعتمدة للراتب
          const cTotNet = wsEmp.getCell(`K${eRow}`);
          cTotNet.value = {
            formula: `ROUND(SUM(K${startDataRow}:K${endDataRow}),2)`,
            result: empData.stats.totNet
          };
          cTotNet.numFmt = '0.00';
          cTotNet.font = { name: 'Arial', bold: true, size: 13, color: { argb: 'FF047857' } };
          cTotNet.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD1FAE5' } };
          cTotNet.alignment = { horizontal: 'center', vertical: 'middle' };
          cTotNet.border = DOUBLE_BOTTOM_BORDER;

          // ملاحظات التذييل
          wsEmp.mergeCells(`L${eRow}:M${eRow}`);
          const cTotNote = wsEmp.getCell(`L${eRow}`);
          cTotNote.value = 'معادلات تفاعلية حية ⚡';
          cTotNote.font = { name: 'Arial', bold: true, italic: true, size: 9, color: { argb: STYLES.textMuted } };
          cTotNote.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: STYLES.summaryBg } };
          cTotNote.alignment = { horizontal: 'center', vertical: 'middle' };
          cTotNote.border = DOUBLE_BOTTOM_BORDER;

          eRow += 2;

          // 5. شبكة إحصائيات الأداء ومعدلات الحضور التفصيلية للموظف (Performance Statistics Grid)
          const statRow1 = eRow;
          wsEmp.getRow(statRow1).height = 24;

          wsEmp.mergeCells(`A${statRow1}:C${statRow1}`);
          const sLabel1 = wsEmp.getCell(`A${statRow1}`);
          sLabel1.value = '📊 إحصائيات الأداء والحضور:';
          sLabel1.font = { name: 'Arial', bold: true, size: 10, color: { argb: 'FF0F766E' } };
          sLabel1.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: STYLES.cardBg } };
          sLabel1.alignment = { horizontal: 'center', vertical: 'middle' };
          sLabel1.border = CELL_BORDER;

          wsEmp.mergeCells(`D${statRow1}:E${statRow1}`);
          const sAttDaysLabel = wsEmp.getCell(`D${statRow1}`);
          sAttDaysLabel.value = 'أيام الحضور الفعلي:';
          sAttDaysLabel.font = { name: 'Arial', bold: true, size: 10, color: { argb: STYLES.textDark } };
          sAttDaysLabel.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: STYLES.cardBg } };
          sAttDaysLabel.alignment = { horizontal: 'right', vertical: 'middle' };
          sAttDaysLabel.border = CELL_BORDER;

          const sAttDaysVal = wsEmp.getCell(`F${statRow1}`);
          sAttDaysVal.value = {
            formula: `COUNTIF(F${startDataRow}:F${endDataRow}, ">0")`,
            result: empData.stats.attendedDays
          };
          sAttDaysVal.numFmt = '#,##0';
          sAttDaysVal.font = { name: 'Arial', bold: true, size: 11, color: { argb: 'FF0D9488' } };
          sAttDaysVal.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: STYLES.summaryBg } };
          sAttDaysVal.alignment = { horizontal: 'center', vertical: 'middle' };
          sAttDaysVal.border = CELL_BORDER;

          wsEmp.mergeCells(`G${statRow1}:H${statRow1}`);
          const sAbsDaysLabel = wsEmp.getCell(`G${statRow1}`);
          sAbsDaysLabel.value = 'أيام الغياب / حركات غير مكتملة:';
          sAbsDaysLabel.font = { name: 'Arial', bold: true, size: 10, color: { argb: STYLES.textDark } };
          sAbsDaysLabel.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: STYLES.cardBg } };
          sAbsDaysLabel.alignment = { horizontal: 'right', vertical: 'middle' };
          sAbsDaysLabel.border = CELL_BORDER;

          const sAbsDaysVal = wsEmp.getCell(`I${statRow1}`);
          sAbsDaysVal.value = {
            formula: `COUNTIF(F${startDataRow}:F${endDataRow}, "=0")`,
            result: empData.stats.absentDays
          };
          sAbsDaysVal.numFmt = '#,##0';
          sAbsDaysVal.font = { name: 'Arial', bold: true, size: 11, color: { argb: empData.stats.absentDays > 0 ? STYLES.deficitText : STYLES.textMuted } };
          sAbsDaysVal.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: empData.stats.absentDays > 0 ? STYLES.deficitBg : STYLES.cardBg } };
          sAbsDaysVal.alignment = { horizontal: 'center', vertical: 'middle' };
          sAbsDaysVal.border = CELL_BORDER;

          wsEmp.mergeCells(`J${statRow1}:M${statRow1}`);
          const sBackLink = wsEmp.getCell(`J${statRow1}`);
          sBackLink.value = {
            text: '⬅️ العودة لجدول ملخص الحضور والرواتب التنفيذي',
            hyperlink: `#'ملخص الحضور والرواتب'!A1`,
            tooltip: 'العودة لصفحة الملخص العام'
          };
          sBackLink.font = { name: 'Arial', bold: true, color: { argb: 'FF0284C7' }, underline: true };
          sBackLink.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEFF6FF' } };
          sBackLink.alignment = { horizontal: 'center', vertical: 'middle' };
          sBackLink.border = CELL_BORDER;
          eRow++;

          const statRow2 = eRow;
          wsEmp.getRow(statRow2).height = 24;

          wsEmp.mergeCells(`A${statRow2}:C${statRow2}`);
          const sLabel2 = wsEmp.getCell(`A${statRow2}`);
          sLabel2.value = '⏱️ المعدلات والنسب:';
          sLabel2.font = { name: 'Arial', bold: true, size: 10, color: { argb: 'FF0F766E' } };
          sLabel2.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: STYLES.cardBg } };
          sLabel2.alignment = { horizontal: 'center', vertical: 'middle' };
          sLabel2.border = CELL_BORDER;

          wsEmp.mergeCells(`D${statRow2}:E${statRow2}`);
          const sAvgDaysLabel = wsEmp.getCell(`D${statRow2}`);
          sAvgDaysLabel.value = 'متوسط ساعات العمل اليومية:';
          sAvgDaysLabel.font = { name: 'Arial', bold: true, size: 10, color: { argb: STYLES.textDark } };
          sAvgDaysLabel.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: STYLES.cardBg } };
          sAvgDaysLabel.alignment = { horizontal: 'right', vertical: 'middle' };
          sAvgDaysLabel.border = CELL_BORDER;

          const sAvgDaysVal = wsEmp.getCell(`F${statRow2}`);
          sAvgDaysVal.value = {
            formula: `IF(COUNTIF(F${startDataRow}:F${endDataRow}, ">0")>0, ROUND(AVERAGEIF(F${startDataRow}:F${endDataRow}, ">0"), 2), 0)`,
            result: empData.stats.avgDailyHours
          };
          sAvgDaysVal.numFmt = '0.00';
          sAvgDaysVal.font = { name: 'Arial', bold: true, size: 11, color: { argb: 'FF0D9488' } };
          sAvgDaysVal.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: STYLES.summaryBg } };
          sAvgDaysVal.alignment = { horizontal: 'center', vertical: 'middle' };
          sAvgDaysVal.border = CELL_BORDER;

          wsEmp.mergeCells(`G${statRow2}:H${statRow2}`);
          const sCommitLabel = wsEmp.getCell(`G${statRow2}`);
          sCommitLabel.value = 'نسبة الالتزام بساعات العمل:';
          sCommitLabel.font = { name: 'Arial', bold: true, size: 10, color: { argb: STYLES.textDark } };
          sCommitLabel.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: STYLES.cardBg } };
          sCommitLabel.alignment = { horizontal: 'right', vertical: 'middle' };
          sCommitLabel.border = CELL_BORDER;

          const sCommitVal = wsEmp.getCell(`I${statRow2}`);
          sCommitVal.value = {
            formula: `IF(SUM(G${startDataRow}:G${endDataRow})>0, ROUND((SUM(F${startDataRow}:F${endDataRow})/SUM(G${startDataRow}:G${endDataRow}))*100, 1), 0)`,
            result: empData.stats.commitmentRate
          };
          sCommitVal.numFmt = '0.0"%"';
          sCommitVal.font = { name: 'Arial', bold: true, size: 11, color: { argb: 'FF1D4ED8' } };
          sCommitVal.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEFF6FF' } };
          sCommitVal.alignment = { horizontal: 'center', vertical: 'middle' };
          sCommitVal.border = CELL_BORDER;

          wsEmp.mergeCells(`J${statRow2}:K${statRow2}`);
          const sOtDaysLabel = wsEmp.getCell(`J${statRow2}`);
          sOtDaysLabel.value = 'أيام العمل بإضافي (+):';
          sOtDaysLabel.font = { name: 'Arial', bold: true, size: 10, color: { argb: STYLES.overtimeText } };
          sOtDaysLabel.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: STYLES.overtimeBg } };
          sOtDaysLabel.alignment = { horizontal: 'right', vertical: 'middle' };
          sOtDaysLabel.border = CELL_BORDER;

          const sOtDaysVal = wsEmp.getCell(`L${statRow2}`);
          sOtDaysVal.value = {
            formula: `COUNTIF(H${startDataRow}:H${endDataRow}, ">0")`,
            result: empData.stats.otDays
          };
          sOtDaysVal.numFmt = '#,##0';
          sOtDaysVal.font = { name: 'Arial', bold: true, size: 11, color: { argb: STYLES.overtimeText } };
          sOtDaysVal.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: STYLES.overtimeBg } };
          sOtDaysVal.alignment = { horizontal: 'center', vertical: 'middle' };
          sOtDaysVal.border = CELL_BORDER;

          const sDefDaysVal = wsEmp.getCell(`M${statRow2}`);
          sDefDaysVal.value = {
            formula: `COUNTIF(I${startDataRow}:I${endDataRow}, ">0")`,
            result: empData.stats.defDays
          };
          sDefDaysVal.numFmt = '#,##0';
          sDefDaysVal.font = { name: 'Arial', bold: true, size: 11, color: { argb: STYLES.deficitText } };
          sDefDaysVal.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: STYLES.deficitBg } };
          sDefDaysVal.alignment = { horizontal: 'center', vertical: 'middle' };
          sDefDaysVal.border = CELL_BORDER;
          eRow++;
        }
      }
    }

    // 4. كتابة ملف الإكسيل وتنزيله في المتصفح
    const buffer = await wb.xlsx.writeBuffer();
    const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const cleanFileName = `كشف_البصمات_وساعات_العمل_الشامل_${new Date().toISOString().slice(0, 10)}.xlsx`;
    a.download = cleanFileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.URL.revokeObjectURL(url);

    showToast?.(`✅ تم تصدير شيت الإكسيل التفاعلي بنجاح (${finalPunches.length} حركة - بالمعادلات الحية وكافة العمليات الحسابية)`);
    return true;
  } catch (err) {
    console.error('[Biometric Excel Export Error]:', err);
    showToast?.(`❌ فشل تصدير الإكسيل: ${err.message}`);
    throw err;
  }
}
