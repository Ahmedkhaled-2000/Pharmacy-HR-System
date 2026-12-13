import 'dart:io';

import 'package:flutter/services.dart';
import 'package:path_provider/path_provider.dart';
import 'package:pdf/pdf.dart';
import 'package:pdf/widgets.dart' as pw;
import 'package:printing/printing.dart';

import '../../data/models/attendance_model.dart';
import '../../data/models/salary_slip_model.dart';
import '../../data/models/user_model.dart';
import 'app_notification_service.dart';
import 'payroll_calculation_service.dart';
import 'period_cycle_service.dart';

class _CairoPdfFonts {
  final pw.Font regular;
  final pw.Font bold;
  const _CairoPdfFonts(this.regular, this.bold);
}

class AttendancePdfService {
  static _CairoPdfFonts? _cachedFonts;

  static bool lastUsedBundledCairo = false;

  static Future<_CairoPdfFonts> _loadBundledCairoFonts() async {
    if (_cachedFonts != null) return _cachedFonts!;
    try {
      final regData = await rootBundle.load('assets/fonts/Cairo-Regular.ttf');
      final boldData = await rootBundle.load('assets/fonts/Cairo-Bold.ttf');
      final regFont = pw.Font.ttf(regData);
      final boldFont = pw.Font.ttf(boldData);
      _cachedFonts = _CairoPdfFonts(regFont, boldFont);
      lastUsedBundledCairo = true;
      return _cachedFonts!;
    } catch (_) {
      try {
        final regFile = File('assets/fonts/Cairo-Regular.ttf');
        final boldFile = File('assets/fonts/Cairo-Bold.ttf');
        if (await regFile.exists() && await boldFile.exists()) {
          final regBytes = await regFile.readAsBytes();
          final boldBytes = await boldFile.readAsBytes();
          final regFont = pw.Font.ttf(ByteData.sublistView(regBytes));
          final boldFont = pw.Font.ttf(ByteData.sublistView(boldBytes));
          _cachedFonts = _CairoPdfFonts(regFont, boldFont);
          lastUsedBundledCairo = true;
          return _cachedFonts!;
        }
      } catch (_) {}
      lastUsedBundledCairo = false;
      return _CairoPdfFonts(pw.Font.helvetica(), pw.Font.helveticaBold());
    }
  }

  static const PdfColor _tealPrimary = PdfColor.fromInt(0xFF0F766E);
  static const PdfColor _tealDark = PdfColor.fromInt(0xFF0D5B54);
  static const PdfColor _tealLight = PdfColor.fromInt(0xFFF0FDFA);
  static const PdfColor _tealBorder = PdfColor.fromInt(0xFF99F6E4);
  static const PdfColor _slateText = PdfColor.fromInt(0xFF0F172A);
  static const PdfColor _mutedText = PdfColor.fromInt(0xFF475569);
  static const PdfColor _borderLight = PdfColor.fromInt(0xFFCBD5E1);
  static const PdfColor _surfaceLight = PdfColor.fromInt(0xFFF8FAFC);
  static const PdfColor _redAccent = PdfColor.fromInt(0xFFDC2626);
  static const PdfColor _redBg = PdfColor.fromInt(0xFFFEF2F2);
  static const PdfColor _amberAccent = PdfColor.fromInt(0xFFD97706);
  static const PdfColor _amberBg = PdfColor.fromInt(0xFFFFFBEB);

  static String _fmtDateTime(DateTime dt) {
    final y = dt.year.toString().padLeft(4, '0');
    final m = dt.month.toString().padLeft(2, '0');
    final d = dt.day.toString().padLeft(2, '0');
    final h24 = dt.hour;
    final period = h24 >= 12 ? 'م' : 'ص';
    final h12 = (h24 % 12 == 0 ? 12 : h24 % 12).toString().padLeft(2, '0');
    final min = dt.minute.toString().padLeft(2, '0');
    return '$d-$m-$y  $h12:$min $period';
  }

  static String _weekdayAr(String dateStr) {
    final dt = DateTime.tryParse(dateStr.split('T').first);
    if (dt == null) return dateStr;
    const names = [
      'الاثنين',
      'الثلاثاء',
      'الأربعاء',
      'الخميس',
      'الجمعة',
      'السبت',
      'الأحد',
    ];
    return '${names[dt.weekday - 1]} $dateStr';
  }

  /// 🏛️ كشف المرتب والبصمات الرسمي (A4 عمودي مطابق 100% لكشف الإدارة العليا بالموقع)
  static Future<Uint8List> generateOfficialPayslipPdf({
    required UserModel user,
    required List<AttendanceRecord> records,
    required SalarySlipModel salarySlip,
    required String month,
    List<Map<String, dynamic>>? rawShifts,
    List<Map<String, dynamic>>? loans,
    List<Map<String, dynamic>>? penalties,
    List<Map<String, dynamic>>? adjustments,
    List<Map<String, dynamic>>? secondments,
    List<Map<String, dynamic>>? absenceRecords,
    Map<String, dynamic>? orgSettings,
    Map<String, dynamic>? authoritativeSummary,
    String? selectedBranchId,
    String? selectedBranchName,
  }) async {
    final fonts = await _loadBundledCairoFonts();
    final pdf = pw.Document();

    final cycleRange = PeriodCycleService.getCycleDateRange(month, orgSettings);
    final nowStr = _fmtDateTime(DateTime.now());

    final bool isBranchFiltered = selectedBranchId != null &&
        selectedBranchId.trim().isNotEmpty &&
        selectedBranchId.trim() != 'all';
    final List<AttendanceRecord> effectiveRecords = isBranchFiltered
        ? records.where((r) => r.branchId == selectedBranchId).toList()
        : records;

    final CalculatedPayrollResult calc;
    if (!isBranchFiltered && authoritativeSummary != null) {
      calc = PayrollCalculationService.fromAuthoritativeSummary(
        authoritativeSummary,
        user,
      );
    } else {
      final UserModel calcUser = isBranchFiltered
          ? user.copyWith(
              branches: user.branches.where((b) => b.id == selectedBranchId).toList(),
              rawBranchesDetails: user.rawBranchesDetails
                  .where((bd) => (bd['branchId'] ?? bd['id'])?.toString() == selectedBranchId)
                  .toList(),
            )
          : user;
      calc = PayrollCalculationService.computePayroll(
        user: calcUser,
        records: effectiveRecords,
        rawShifts: rawShifts,
        loans: isBranchFiltered ? const [] : loans,
        penalties: penalties,
        adjustments: isBranchFiltered ? const [] : adjustments,
        targetMonth: month,
        orgSettings: orgSettings,
        absenceRecords: absenceRecords,
      );
    }

    final Map<String, List<AttendanceRecord>> branchRecordsMap = {};
    for (final r in effectiveRecords) {
      final bId = r.branchId.isNotEmpty ? r.branchId : (user.branchId ?? 'main');
      branchRecordsMap.putIfAbsent(bId, () => []).add(r);
    }

    final branchNames = isBranchFiltered
        ? (selectedBranchName ?? selectedBranchId)
        : (calc.branchRates.isNotEmpty
            ? calc.branchRates.map((b) => b.branchName).join(' + ')
            : (user.branchName ?? 'الفرع المعتمد'));

    final normalizedPenalties = penalties != null
        ? PayrollCalculationService.deduplicateAndNormalizePenalties(
            penalties,
            financialOnly: true,
          )
        : const <Map<String, dynamic>>[];
    final cleanAdjustments = adjustments != null
        ? PayrollCalculationService.deduplicateAdjustments(adjustments)
        : const <Map<String, dynamic>>[];

    final lateIncidentsList = <Map<String, dynamic>>[];
    final adminPenaltiesList = <Map<String, dynamic>>[];
    for (final p in normalizedPenalties) {
      final cat = p['categoryType']?.toString().toLowerCase() ?? '';
      if (cat == 'lateness' ||
          p['lateMinutes'] != null ||
          p['deductionMinutes'] != null) {
        lateIncidentsList.add(p);
      } else {
        adminPenaltiesList.add(p);
      }
    }
    if (lateIncidentsList.isEmpty && calc.lateIncidents.isNotEmpty) {
      lateIncidentsList.addAll(calc.lateIncidents);
    }
    if (adminPenaltiesList.isEmpty && calc.manualDeductions.isNotEmpty) {
      adminPenaltiesList.addAll(calc.manualDeductions);
    }
    final totalLateDedMins = lateIncidentsList.fold<int>(
      0,
      (sum, li) =>
          sum +
          (int.tryParse(li['deductionMinutes']?.toString() ?? '0') ?? 0),
    );

    final restDayRecords =
        effectiveRecords.where((r) => r.status == AttendanceStatus.dayOff).toList();
    final workRecordsByBranch = <String, List<AttendanceRecord>>{};
    for (final entry in branchRecordsMap.entries) {
      workRecordsByBranch[entry.key] =
          entry.value.where((r) => r.status != AttendanceStatus.dayOff).toList();
    }

    final double effectiveBase = (!isBranchFiltered && authoritativeSummary != null)
        ? calc.totalBaseEarnings
        : (calc.totalBaseEarnings > 0 ? calc.totalBaseEarnings : salarySlip.baseSalary);
    final double effectiveOvertime = (!isBranchFiltered && authoritativeSummary != null)
        ? calc.totalOvertimeEarnings
        : (calc.totalOvertimeEarnings > 0
            ? calc.totalOvertimeEarnings
            : salarySlip.overtimeEarnings);
    final double effectiveAllowances = isBranchFiltered
        ? calc.totalAllowances
        : ((!isBranchFiltered && authoritativeSummary != null)
            ? (calc.totalAllowances + calc.totalBonuses)
            : ((calc.totalAllowances + calc.totalBonuses) > 0
                ? (calc.totalAllowances + calc.totalBonuses)
                : salarySlip.allowances));
    final double effectivePenalties = (!isBranchFiltered && authoritativeSummary != null)
        ? calc.totalPenalties
        : (calc.totalPenalties > 0 ? calc.totalPenalties : salarySlip.penalties);
    final double effectiveAdvances = isBranchFiltered
        ? 0.0
        : ((!isBranchFiltered && authoritativeSummary != null)
            ? calc.totalAdvances
            : calc.totalAdvances);
    final double effectiveGross = double.parse(
      (effectiveBase + effectiveOvertime + effectiveAllowances).toStringAsFixed(2),
    );
    final double effectiveNet = (!isBranchFiltered && authoritativeSummary != null)
        ? calc.netSalary
        : ((salarySlip.netSalary != 0 && effectiveRecords.isEmpty && !isBranchFiltered)
            ? salarySlip.netSalary
            : double.parse(
                (effectiveGross - effectivePenalties - effectiveAdvances)
                    .toStringAsFixed(2),
              ));

    pw.TextStyle tReg(double size, {PdfColor color = _slateText}) =>
        pw.TextStyle(font: fonts.regular, fontSize: size, color: color);
    pw.TextStyle tBold(double size, {PdfColor color = _slateText}) =>
        pw.TextStyle(font: fonts.bold, fontSize: size, color: color);

    pw.Widget cellText(
      String text, {
      double size = 7.8,
      bool bold = false,
      PdfColor color = _slateText,
      pw.TextAlign align = pw.TextAlign.center,
    }) {
      return pw.Padding(
        padding: const pw.EdgeInsets.symmetric(horizontal: 4, vertical: 3.5),
        child: pw.Text(
          text,
          textAlign: align,
          style: bold
              ? pw.TextStyle(font: fonts.bold, fontSize: size, color: color)
              : pw.TextStyle(font: fonts.regular, fontSize: size, color: color),
        ),
      );
    }

    pdf.addPage(
      pw.MultiPage(
        pageFormat: PdfPageFormat.a4,
        margin: const pw.EdgeInsets.symmetric(horizontal: 18, vertical: 18),
        theme: pw.ThemeData.withFont(base: fonts.regular, bold: fonts.bold),
        header: (context) => context.pageNumber == 1
            ? pw.SizedBox()
            : pw.Padding(
                padding: const pw.EdgeInsets.only(bottom: 6),
                child: pw.Directionality(
                  textDirection: pw.TextDirection.rtl,
                  child: pw.Row(
                    mainAxisAlignment: pw.MainAxisAlignment.spaceBetween,
                    children: [
                      pw.Text(
                        'تابع كشف مرتب وبصمات: ${user.name} (${user.code})',
                        style: tBold(8, color: _tealPrimary),
                      ),
                      pw.Text(
                        'صفحة ${context.pageNumber} من ${context.pagesCount}',
                        style: tReg(7.5, color: _mutedText),
                      ),
                    ],
                  ),
                ),
              ),
        build: (context) => [
          pw.Directionality(
            textDirection: pw.TextDirection.rtl,
            child: pw.Column(
              crossAxisAlignment: pw.CrossAxisAlignment.stretch,
              children: [
                // 1. الترويسة الرسمية المطابقة للإدارة العليا
                pw.Container(
                  padding: const pw.EdgeInsets.only(bottom: 8),
                  decoration: const pw.BoxDecoration(
                    border: pw.Border(
                      bottom: pw.BorderSide(color: _tealPrimary, width: 2.2),
                    ),
                  ),
                  child: pw.Row(
                    mainAxisAlignment: pw.MainAxisAlignment.spaceBetween,
                    crossAxisAlignment: pw.CrossAxisAlignment.center,
                    children: [
                      pw.Column(
                        crossAxisAlignment: pw.CrossAxisAlignment.start,
                        children: [
                          pw.Text('نظام إدارة الصيدليات', style: tBold(14, color: _tealPrimary)),
                          pw.SizedBox(height: 2),
                          pw.Text(
                            'كشف مفردات المرتب والبصمات الرسمي (A4)',
                            style: tReg(8.5, color: _mutedText),
                          ),
                        ],
                      ),
                      pw.Column(
                        crossAxisAlignment: pw.CrossAxisAlignment.end,
                        children: [
                          pw.Container(
                            padding: const pw.EdgeInsets.symmetric(horizontal: 10, vertical: 4),
                            decoration: pw.BoxDecoration(
                              color: _tealPrimary,
                              borderRadius: pw.BorderRadius.circular(5),
                            ),
                            child: pw.Text(
                              'كشف مرتب شهر $month',
                              style: tBold(9.5, color: PdfColors.white),
                            ),
                          ),
                          pw.SizedBox(height: 3),
                          pw.Text(
                            'الفترة: من ${cycleRange.startDateStr} إلى ${cycleRange.endDateStr}',
                            style: tBold(7.8, color: _slateText),
                          ),
                          pw.Text(
                            'تاريخ الطباعة: $nowStr',
                            style: tReg(7, color: _mutedText),
                          ),
                        ],
                      ),
                    ],
                  ),
                ),
                pw.SizedBox(height: 8),

                // 2. بطاقة بيانات الموظف
                pw.Container(
                  padding: const pw.EdgeInsets.all(8),
                  decoration: pw.BoxDecoration(
                    color: _surfaceLight,
                    borderRadius: pw.BorderRadius.circular(6),
                    border: pw.Border.all(color: _borderLight, width: 0.7),
                  ),
                  child: pw.Column(
                    children: [
                      pw.Row(
                        children: [
                          pw.Expanded(
                            child: pw.Text('الموظف: ${user.name}', style: tBold(8.5)),
                          ),
                          pw.Expanded(
                            child: pw.Text('كود الموظف: ${user.code}', style: tReg(8)),
                          ),
                          pw.Expanded(
                            child: pw.Text('المسمى الوظيفي: ${user.jobTitle}', style: tReg(8)),
                          ),
                        ],
                      ),
                      pw.SizedBox(height: 4),
                      pw.Row(
                        children: [
                          pw.Expanded(
                            flex: 2,
                            child: pw.Text('الفرع / الفروع: $branchNames', style: tReg(8)),
                          ),
                          pw.Expanded(
                            child: pw.Text(
                              'نظام الأجر: ${user.monthlySalary >= 2000 ? "راتب شهري" : "ساعة شهرية"}',
                              style: tBold(8, color: _tealPrimary),
                            ),
                          ),
                        ],
                      ),
                    ],
                  ),
                ),
                pw.SizedBox(height: 8),

                // 3. بطاقة تفاصيل احتساب الأجر وسعر الساعة وساعات العمل لكل فرع
                pw.Container(
                  decoration: pw.BoxDecoration(
                    color: _tealLight,
                    borderRadius: pw.BorderRadius.circular(6),
                    border: pw.Border.all(color: _tealBorder, width: 0.8),
                  ),
                  child: pw.Column(
                    crossAxisAlignment: pw.CrossAxisAlignment.stretch,
                    children: [
                      pw.Container(
                        padding: const pw.EdgeInsets.symmetric(horizontal: 8, vertical: 4.5),
                        decoration: const pw.BoxDecoration(
                          color: _tealPrimary,
                          borderRadius: pw.BorderRadius.vertical(top: pw.Radius.circular(5)),
                        ),
                        child: pw.Row(
                          mainAxisAlignment: pw.MainAxisAlignment.spaceBetween,
                          children: [
                            pw.Text(
                              'تفاصيل احتساب الأجر وسعر الساعة وساعات العمل لكل فرع (${calc.branchRates.length} فرع)',
                              style: tBold(8.2, color: PdfColors.white),
                            ),
                            if (user.isMultiBranch)
                              pw.Text('موظف متعدد الفروع', style: tBold(7.5, color: PdfColors.white)),
                          ],
                        ),
                      ),
                      pw.Padding(
                        padding: const pw.EdgeInsets.all(6),
                        child: pw.Wrap(
                          spacing: 6,
                          runSpacing: 6,
                          children: calc.branchRates.map((br) {
                            final cardW = calc.branchRates.length > 1 ? 260.0 : 540.0;
                            return pw.Container(
                              width: cardW,
                              padding: const pw.EdgeInsets.all(6),
                              decoration: pw.BoxDecoration(
                                color: PdfColors.white,
                                borderRadius: pw.BorderRadius.circular(4),
                                border: pw.Border.all(color: _tealBorder, width: 0.6),
                              ),
                              child: pw.Column(
                                crossAxisAlignment: pw.CrossAxisAlignment.stretch,
                                children: [
                                  pw.Text(br.branchName, style: tBold(8.2, color: _tealPrimary)),
                                  pw.Divider(color: _tealBorder, height: 6),
                                  _rateRow(fonts, '1. الراتب / المدخل:', '${br.monthlySalaryInput.toStringAsFixed(2)} ج.م'),
                                  _rateRow(fonts, '2. ساعات اليوم / أيام الشهر:', '${br.workHoursPerDay.toStringAsFixed(0)} س / ${br.workDaysPerMonth.toStringAsFixed(0)} يوم'),
                                  _rateRow(fonts, '3. سعر اليوم:', '${br.dailyRate.toStringAsFixed(2)} ج.م/يوم'),
                                  _rateRow(fonts, '4. سعر الساعة المعتمد:', '${br.hourlyRate.toStringAsFixed(2)} ج.م/س', highlight: true),
                                  _rateRow(fonts, '5. الساعات المسجلة بالفرع:', '${br.workedHours.toStringAsFixed(2)} ساعة'),
                                  _rateRow(fonts, '6. المستحقات بالفرع:', '${br.baseEarnings.toStringAsFixed(2)} ج.م', highlight: true),
                                  if (br.approvedOvertimeHours > 0)
                                    _rateRow(fonts, 'إضافي الفرع (${br.approvedOvertimeHours.toStringAsFixed(2)} س):', '+${br.overtimeEarnings.toStringAsFixed(2)} ج.م'),
                                ],
                              ),
                            );
                          }).toList(),
                        ),
                      ),
                      pw.Container(
                        padding: const pw.EdgeInsets.symmetric(horizontal: 8, vertical: 5),
                        decoration: const pw.BoxDecoration(
                          color: PdfColors.white,
                          borderRadius: pw.BorderRadius.vertical(bottom: pw.Radius.circular(5)),
                        ),
                        child: pw.Row(
                          mainAxisAlignment: pw.MainAxisAlignment.spaceBetween,
                          children: [
                            pw.Text('إجمالي ساعات العمل: ${(calc.totalPayableHours > 0 ? calc.totalPayableHours : salarySlip.workedHours).toStringAsFixed(2)} ساعة', style: tBold(8)),
                            pw.Text('المستحقات الأساسية: ${effectiveBase.toStringAsFixed(2)} ج.م', style: tBold(8, color: _tealPrimary)),
                            pw.Text('إجمالي الإضافي: +${effectiveOvertime.toStringAsFixed(2)} ج.م', style: tBold(8, color: _tealPrimary)),
                          ],
                        ),
                      ),
                    ],
                  ),
                ),
                pw.SizedBox(height: 10),

                // 4. أولاً: سجلات وبصمات الحضور والإجازات والراحات المفصلة لكل فرع
                pw.Text(
                  'أولاً: سجلات وبصمات الحضور والإجازات والراحات (${effectiveRecords.length} سجل)',
                  style: tBold(9.5, color: _tealPrimary),
                ),
                pw.SizedBox(height: 4),
                if (effectiveRecords.isEmpty)
                  pw.Container(
                    padding: const pw.EdgeInsets.all(8),
                    decoration: pw.BoxDecoration(
                      color: _surfaceLight,
                      border: pw.Border.all(color: _borderLight, width: 0.6),
                    ),
                    child: pw.Text(
                      'لا توجد سجلات بصمة أو حضور مسجلة ضمن نطاق هذه الدورة.',
                      style: tReg(8, color: _mutedText),
                      textAlign: pw.TextAlign.center,
                    ),
                  )
                else
                  ...workRecordsByBranch.entries.map((entry) {
                    final branchRows = entry.value;
                    if (branchRows.isEmpty) return pw.SizedBox();
                    final brInfo = calc.branchRates.firstWhere(
                      (b) => b.branchId == entry.key || b.branchName == branchRows.first.branchName,
                      orElse: () => calc.branchRates.first,
                    );
                    return pw.Padding(
                      padding: const pw.EdgeInsets.only(bottom: 8),
                      child: pw.Column(
                        crossAxisAlignment: pw.CrossAxisAlignment.stretch,
                        children: [
                          pw.Container(
                            padding: const pw.EdgeInsets.symmetric(horizontal: 6, vertical: 3),
                            color: _surfaceLight,
                            child: pw.Row(
                              mainAxisAlignment: pw.MainAxisAlignment.spaceBetween,
                              children: [
                                pw.Text('${brInfo.branchName} (${branchRows.length} وردية)', style: tBold(8, color: _slateText)),
                                pw.Text('سعر الساعة: ${brInfo.hourlyRate.toStringAsFixed(2)} ج.م', style: tBold(7.8, color: _tealPrimary)),
                              ],
                            ),
                          ),
                          pw.Table(
                            border: pw.TableBorder.all(color: _borderLight, width: 0.5),
                            columnWidths: const {
                              0: pw.FixedColumnWidth(20),
                              1: pw.FlexColumnWidth(2.4),
                              2: pw.FlexColumnWidth(1.0),
                              3: pw.FlexColumnWidth(1.0),
                              4: pw.FlexColumnWidth(0.9),
                              5: pw.FlexColumnWidth(2.0),
                              6: pw.FlexColumnWidth(1.2),
                            },
                            children: [
                              pw.TableRow(
                                decoration: const pw.BoxDecoration(color: _tealLight),
                                children: [
                                  cellText('#', bold: true),
                                  cellText('اليوم والتاريخ / البيان', bold: true),
                                  cellText('الدخول', bold: true),
                                  cellText('الخروج', bold: true),
                                  cellText('البريك', bold: true),
                                  cellText('الصافي / الإضافي', bold: true),
                                  cellText('المستحق', bold: true),
                                ],
                              ),
                              ...branchRows.asMap().entries.map((rowEntry) {
                                final idx = rowEntry.key + 1;
                                final rec = rowEntry.value;
                                final regH = rec.effectiveRegularHours;
                                final otH = rec.effectiveOvertimeHours;
                                final earn = (regH + (rec.isApprovedOvertime ? otH : 0.0)) * brInfo.hourlyRate;
                                final netLabel = otH > 0
                                    ? '${rec.workedHours.toStringAsFixed(2)} س (أساسي ${regH.toStringAsFixed(2)} + إضافي ${otH.toStringAsFixed(2)} ${rec.isApprovedOvertime ? "معتمد" : "غير معتمد"})'
                                    : '${rec.workedHours.toStringAsFixed(2)} س';
                                return pw.TableRow(
                                  children: [
                                    cellText('$idx'),
                                    cellText(_weekdayAr(rec.date), align: pw.TextAlign.right),
                                    cellText(rec.checkIn.isNotEmpty ? rec.checkIn : '--:--'),
                                    cellText(rec.checkOut.isNotEmpty ? rec.checkOut : '--:--'),
                                    cellText('${rec.breakHours.toStringAsFixed(2)} س'),
                                    cellText(netLabel),
                                    cellText('${earn.toStringAsFixed(2)} ج.م', bold: true, color: _tealPrimary),
                                  ],
                                );
                              }),
                            ],
                          ),
                        ],
                      ),
                    );
                  }),

                // جدول الراحات الأسبوعية إذا وجد
                if (restDayRecords.isNotEmpty) ...[
                  pw.Text('سجل أيام الراحة الأسبوعية (${restDayRecords.length} يوم)', style: tBold(8.5, color: _tealPrimary)),
                  pw.SizedBox(height: 3),
                  pw.Table(
                    border: pw.TableBorder.all(color: _borderLight, width: 0.5),
                    children: [
                      pw.TableRow(
                        decoration: const pw.BoxDecoration(color: _tealLight),
                        children: [
                          cellText('اليوم والتاريخ', bold: true),
                          cellText('التصنيف', bold: true),
                          cellText('الأثر المالي', bold: true),
                        ],
                      ),
                      ...restDayRecords.map((r) => pw.TableRow(
                            children: [
                              cellText(_weekdayAr(r.date)),
                              cellText('راحة أسبوعية'),
                              cellText('مشمولة ضمن الراتب الأساسي'),
                            ],
                          )),
                    ],
                  ),
                  pw.SizedBox(height: 8),
                ],

                // شريط الإجمالي المجمع للورديات
                pw.Container(
                  padding: const pw.EdgeInsets.symmetric(horizontal: 10, vertical: 6),
                  decoration: pw.BoxDecoration(
                    color: _tealDark,
                    borderRadius: pw.BorderRadius.circular(5),
                  ),
                  child: pw.Row(
                    mainAxisAlignment: pw.MainAxisAlignment.spaceBetween,
                    children: [
                      pw.Text(
                        'إجمالي البصمات والراحات: ${effectiveRecords.length} سجل | ساعات أساسية: ${calc.totalRegularHours.toStringAsFixed(2)} س | إضافي معتمد: ${calc.totalApprovedOvertimeHours.toStringAsFixed(2)} س',
                        style: tBold(7.8, color: PdfColors.white),
                      ),
                      pw.Text(
                        '${(effectiveBase + effectiveOvertime).toStringAsFixed(2)} ج.م',
                        style: tBold(8.5, color: PdfColors.white),
                      ),
                    ],
                  ),
                ),
                pw.SizedBox(height: 8),

                // الانتدابات إن وجدت
                if (secondments != null && secondments.isNotEmpty) ...[
                  pw.Text('سجل الانتدابات بين الفروع (${secondments.length})', style: tBold(8.5, color: _tealPrimary)),
                  pw.SizedBox(height: 3),
                  pw.Table(
                    border: pw.TableBorder.all(color: _borderLight, width: 0.5),
                    children: [
                      pw.TableRow(
                        decoration: const pw.BoxDecoration(color: _tealLight),
                        children: [
                          cellText('الفرع المستهدف', bold: true),
                          cellText('من تاريخ', bold: true),
                          cellText('إلى تاريخ', bold: true),
                          cellText('البدل / النوع', bold: true),
                        ],
                      ),
                      ...secondments.map((s) => pw.TableRow(
                            children: [
                              cellText(s['targetBranchName']?.toString() ?? 'فرع'),
                              cellText(s['startDate']?.toString() ?? ''),
                              cellText(s['endDate']?.toString() ?? ''),
                              cellText(s['assignmentType'] == 'permanent_transfer' ? 'نقل دائم' : 'انتداب'),
                            ],
                          )),
                    ],
                  ),
                  pw.SizedBox(height: 8),
                ],

                // 5. ثانياً: وقائع وجزاءات التأخير اللائحي (مطابقة كاملة لجدول الإدارة العليا بـ 8 أعمدة)
                pw.Text(
                  'ثانياً: وقائع وجزاءات التأخير اللائحي (${lateIncidentsList.length} واقعة) — إجمالي الخصم اللائحي: -${calc.totalLatenessDeductions.toStringAsFixed(2)} ج.م [$totalLateDedMins دقيقة]',
                  style: tBold(8.8, color: _redAccent),
                ),
                pw.SizedBox(height: 3),
                if (lateIncidentsList.isEmpty)
                  pw.Container(
                    padding: const pw.EdgeInsets.all(6),
                    decoration: pw.BoxDecoration(color: _surfaceLight, border: pw.Border.all(color: _borderLight, width: 0.5)),
                    child: pw.Text('لا توجد وقائع تأخير لائحي خلال هذه الدورة.', style: tReg(7.8, color: _mutedText)),
                  )
                else
                  pw.Table(
                    border: pw.TableBorder.all(color: _borderLight, width: 0.5),
                    children: [
                      pw.TableRow(
                        decoration: const pw.BoxDecoration(color: _redBg),
                        children: [
                          cellText('التاريخ', size: 7.2, bold: true),
                          cellText('الشفت', size: 7.2, bold: true),
                          cellText('الحضور', size: 7.2, bold: true),
                          cellText('التأخير', size: 7.2, bold: true),
                          cellText('الفئة (المرة X)', size: 7.2, bold: true),
                          cellText('الجزاء اللائحي', size: 7.2, bold: true),
                          cellText('دقائق الخصم', size: 7.2, bold: true),
                          cellText('مبلغ الخصم', size: 7.2, bold: true),
                        ],
                      ),
                      ...lateIncidentsList.map((li) {
                        final amt = double.tryParse(
                              li['penaltyAmount']?.toString() ??
                                  li['amount']?.toString() ??
                                  li['financialAmount']?.toString() ??
                                  '0',
                            ) ??
                            0.0;
                        final lateMins = (double.tryParse(
                                  (li['lateMinutes'] ?? li['delayMinutes'] ?? '0').toString(),
                                ) ??
                                0)
                            .round();
                        final dedMins = (double.tryParse(
                                  (li['deductionMinutes'] ?? '0').toString(),
                                ) ??
                                0)
                            .round();
                        final occ = li['occurrenceNumber'] ?? li['occurrence'] ?? 1;
                        final tierName = (li['tierName'] ?? li['tierLabel'] ?? '').toString().trim();
                        final tierCell = tierName.isNotEmpty
                            ? '$tierName (المرة $occ)'
                            : (li['ruleTitle']?.toString().trim().isNotEmpty == true
                                ? li['ruleTitle'].toString()
                                : 'المرة $occ');
                        final shiftStart = (li['scheduledStartTime'] ??
                                li['shiftStart'] ??
                                li['startTime'] ??
                                '--:--')
                            .toString();
                        final punchIn = (li['actualPunchInTime'] ??
                                li['checkIn'] ??
                                li['timeIn'] ??
                                '--:--')
                            .toString();
                        final actionLabel = (li['actionLabel'] ??
                                li['actionTitle'] ??
                                'خصم $dedMins دقيقة')
                            .toString();
                        return pw.TableRow(
                          children: [
                            cellText(li['date']?.toString().split('T').first ?? '', size: 7.0),
                            cellText(shiftStart, size: 7.0),
                            cellText(punchIn, size: 7.0),
                            cellText('$lateMins د', size: 7.0),
                            cellText(tierCell, size: 7.0),
                            cellText(actionLabel, size: 7.0),
                            cellText('$dedMins د', size: 7.0),
                            cellText('-${amt.toStringAsFixed(2)} ج.م', size: 7.0, bold: true, color: _redAccent),
                          ],
                        );
                      }),
                    ],
                  ),
                pw.SizedBox(height: 8),

                // 6. ثالثاً: السلف الشهرية والمقسطة والأدوية الآجل (مفصلة لـ 3 فئات مستقلة)
                pw.Text(
                  isBranchFiltered
                      ? 'ثالثاً: السلف الشهرية، السلف المقسطة، والأدوية الآجل (تُخصم على المسير الموحد)'
                      : 'ثالثاً: السلف الشهرية، السلف المقسطة، والأدوية الآجل — الإجمالي المخصوم: -${effectiveAdvances.toStringAsFixed(2)} ج.م',
                  style: tBold(8.8, color: _amberAccent),
                ),
                pw.SizedBox(height: 3),
                if (!isBranchFiltered && calc.loanBreakdown.isNotEmpty) ...[
                  pw.Container(
                    padding: const pw.EdgeInsets.symmetric(horizontal: 8, vertical: 5),
                    margin: const pw.EdgeInsets.only(bottom: 4),
                    decoration: pw.BoxDecoration(
                      color: _amberBg,
                      borderRadius: pw.BorderRadius.circular(4),
                      border: pw.Border.all(color: _amberAccent, width: 0.5),
                    ),
                    child: pw.Row(
                      mainAxisAlignment: pw.MainAxisAlignment.spaceBetween,
                      children: [
                        pw.Text(
                          'السلف الشهرية: -${calc.loanBreakdown.monthlyCashTotal.toStringAsFixed(2)} ج.م',
                          style: tBold(7.5, color: _slateText),
                        ),
                        pw.Text(
                          'السلف المقسطة: -${calc.loanBreakdown.installmentCashTotal.toStringAsFixed(2)} ج.م',
                          style: tBold(7.5, color: _slateText),
                        ),
                        pw.Text(
                          'الأدوية الآجل: -${calc.loanBreakdown.creditMedicineTotal.toStringAsFixed(2)} ج.م',
                          style: tBold(7.5, color: _slateText),
                        ),
                      ],
                    ),
                  ),
                ],
                if (isBranchFiltered)
                  pw.Container(
                    padding: const pw.EdgeInsets.all(6),
                    decoration: pw.BoxDecoration(color: _surfaceLight, border: pw.Border.all(color: _borderLight, width: 0.5)),
                    child: pw.Text('ملاحظة: كشف فرع محدد يعرض ساعات ومستحقات هذا الفرع فقط؛ السلف والأدوية الآجل تُحتسب في الكشف الموحد لجميع الفروع.', style: tReg(7.6, color: _mutedText)),
                  )
                else if (calc.loanBreakdown.allItems.isEmpty)
                  pw.Container(
                    padding: const pw.EdgeInsets.all(6),
                    decoration: pw.BoxDecoration(color: _surfaceLight, border: pw.Border.all(color: _borderLight, width: 0.5)),
                    child: pw.Text('لا توجد سلف أو أدوية آجل مستحقة للخصم في هذه الدورة.', style: tReg(7.8, color: _mutedText)),
                  )
                else
                  ...[
                    if (calc.loanBreakdown.monthlyCashItems.isNotEmpty) ...[
                      pw.Padding(
                        padding: const pw.EdgeInsets.only(top: 3, bottom: 2),
                        child: pw.Text(
                          '1) السلف الشهرية النقدية (خصم دورة واحدة) — الإجمالي: -${calc.loanBreakdown.monthlyCashTotal.toStringAsFixed(2)} ج.م',
                          style: tBold(7.8, color: _amberAccent),
                        ),
                      ),
                      _buildLoansCategoryPdfTable(fonts, calc.loanBreakdown.monthlyCashItems, 'سلفة شهرية', cellText),
                    ],
                    if (calc.loanBreakdown.installmentCashItems.isNotEmpty) ...[
                      pw.Padding(
                        padding: const pw.EdgeInsets.only(top: 4, bottom: 2),
                        child: pw.Text(
                          '2) السلف المقسطة وتفاصيل الأقساط — الإجمالي: -${calc.loanBreakdown.installmentCashTotal.toStringAsFixed(2)} ج.م',
                          style: tBold(7.8, color: _amberAccent),
                        ),
                      ),
                      _buildLoansCategoryPdfTable(fonts, calc.loanBreakdown.installmentCashItems, 'سلفة مقسطة', cellText),
                    ],
                    if (calc.loanBreakdown.creditMedicineItems.isNotEmpty) ...[
                      pw.Padding(
                        padding: const pw.EdgeInsets.only(top: 4, bottom: 2),
                        child: pw.Text(
                          '3) الأدوية الآجل — الإجمالي: -${calc.loanBreakdown.creditMedicineTotal.toStringAsFixed(2)} ج.م',
                          style: tBold(7.8, color: _amberAccent),
                        ),
                      ),
                      _buildLoansCategoryPdfTable(fonts, calc.loanBreakdown.creditMedicineItems, 'أدوية آجل', cellText),
                    ],
                  ],
                if (!isBranchFiltered && calc.deferredLoans.isNotEmpty) ...[
                  pw.SizedBox(height: 4),
                  pw.Container(
                    padding: const pw.EdgeInsets.all(6),
                    decoration: pw.BoxDecoration(
                      color: _surfaceLight,
                      borderRadius: pw.BorderRadius.circular(4),
                      border: pw.Border.all(color: _borderLight, width: 0.5),
                    ),
                    child: pw.Column(
                      crossAxisAlignment: pw.CrossAxisAlignment.start,
                      children: [
                        pw.Text('أقساط / سلف مؤجلة خارج هذه الدورة (غير مخصومة هذا الشهر):', style: tBold(7.5, color: _slateText)),
                        ...calc.deferredLoans.map(
                          (d) => pw.Text(
                            '• ${d.typeLabel} (${d.reason}) — مؤجلة من ${d.deferredFrom} إلى ${d.deferredTo}',
                            style: tReg(7.2, color: _mutedText),
                          ),
                        ),
                      ],
                    ),
                  ),
                ],
                pw.SizedBox(height: 8),

                // 7. رابعاً: أيام الغياب غير المبرر
                pw.Text(
                  'رابعاً: سجل أيام الغياب غير المبرر (${absenceRecords?.length ?? 0} يوم)',
                  style: tBold(8.8, color: _redAccent),
                ),
                pw.SizedBox(height: 3),
                if (absenceRecords == null || absenceRecords.isEmpty)
                  pw.Container(
                    padding: const pw.EdgeInsets.all(6),
                    decoration: pw.BoxDecoration(color: _surfaceLight, border: pw.Border.all(color: _borderLight, width: 0.5)),
                    child: pw.Text('لا توجد أيام غياب غير مبرر مسجلة خلال الدورة.', style: tReg(7.8, color: _mutedText)),
                  )
                else
                  pw.Table(
                    border: pw.TableBorder.all(color: _borderLight, width: 0.5),
                    children: [
                      pw.TableRow(
                        decoration: const pw.BoxDecoration(color: _redBg),
                        children: [
                          cellText('اليوم والتاريخ', bold: true),
                          cellText('البيان / السبب', bold: true),
                        ],
                      ),
                      ...absenceRecords.map((ab) => pw.TableRow(
                            children: [
                              cellText(_weekdayAr(ab['date']?.toString() ?? '')),
                              cellText(ab['reason']?.toString() ?? 'غياب بدون إذن مسبق'),
                            ],
                          )),
                    ],
                  ),
                pw.SizedBox(height: 8),

                // 8. خامساً: البدلات الثابتة والمكافآت والجزاءات الإدارية
                pw.Text(
                  'خامساً: البدلات الثابتة والمكافآت والجزاءات الإدارية',
                  style: tBold(8.8, color: _tealPrimary),
                ),
                pw.SizedBox(height: 3),
                pw.Table(
                  border: pw.TableBorder.all(color: _borderLight, width: 0.5),
                  children: [
                    pw.TableRow(
                      decoration: const pw.BoxDecoration(color: _tealLight),
                      children: [
                        cellText('البند', bold: true),
                        cellText('النوع', bold: true),
                        cellText('المبلغ', bold: true),
                      ],
                    ),
                    if (user.managementAllowance > 0)
                      pw.TableRow(children: [cellText('بدل إدارة شهري'), cellText('بدل ثابت'), cellText('+${user.managementAllowance.toStringAsFixed(2)} ج.م', color: _tealPrimary)]),
                    if (user.transportAllowance > 0)
                      pw.TableRow(children: [cellText('بدل انتقال ومواصلات'), cellText('بدل ثابت'), cellText('+${user.transportAllowance.toStringAsFixed(2)} ج.م', color: _tealPrimary)]),
                    if (calc.dailyAttendanceAllowanceTotal > 0)
                      pw.TableRow(children: [cellText('بدل حضور يومي (${user.dailyAttendanceAllowance.toStringAsFixed(0)} × أيام الحضور)'), cellText('بدل حضور'), cellText('+${calc.dailyAttendanceAllowanceTotal.toStringAsFixed(2)} ج.م', color: _tealPrimary)]),
                    if (user.extraAllowance > 0)
                      pw.TableRow(children: [cellText(user.extraAllowanceTitle ?? 'بدل إضافي'), cellText('بدل ثابت'), cellText('+${user.extraAllowance.toStringAsFixed(2)} ج.م', color: _tealPrimary)]),
                    ...cleanAdjustments.map((a) {
                      final amt = double.tryParse(a['amount']?.toString() ?? '0') ?? 0;
                      return pw.TableRow(children: [
                        cellText(a['title']?.toString() ?? a['reason']?.toString() ?? 'مكافأة / تسوية'),
                        cellText('حافز / مكافأة'),
                        cellText('+${amt.toStringAsFixed(2)} ج.م', color: _tealPrimary),
                      ]);
                    }),
                    ...adminPenaltiesList.map((p) {
                      final amt = double.tryParse(p['penaltyAmount']?.toString() ?? p['amount']?.toString() ?? '0') ?? 0;
                      return pw.TableRow(children: [
                        cellText(p['reason']?.toString() ?? p['ruleTitle']?.toString() ?? 'جزاء إداري'),
                        cellText('جزاء إداري'),
                        cellText('-${amt.toStringAsFixed(2)} ج.م', color: _redAccent),
                      ]);
                    }),
                  ],
                ),
                pw.SizedBox(height: 10),

                // 9. الملخص المالي النهائي وصافي الصرف المعتمد + التوقيعات الثلاثية
                pw.Container(
                  padding: const pw.EdgeInsets.all(10),
                  decoration: pw.BoxDecoration(
                    color: _tealDark,
                    borderRadius: pw.BorderRadius.circular(6),
                  ),
                  child: pw.Row(
                    mainAxisAlignment: pw.MainAxisAlignment.spaceBetween,
                    children: [
                      pw.Column(
                        crossAxisAlignment: pw.CrossAxisAlignment.start,
                        children: [
                          pw.Text('إجمالي الاستحقاقات: ${effectiveGross.toStringAsFixed(2)} ج.م', style: tReg(8.5, color: PdfColors.white)),
                          pw.Text('إجمالي الخصومات والسلف والجزاءات: -${(effectivePenalties + effectiveAdvances).toStringAsFixed(2)} ج.م', style: tReg(8.5, color: PdfColors.white)),
                        ],
                      ),
                      pw.Column(
                        crossAxisAlignment: pw.CrossAxisAlignment.end,
                        children: [
                          pw.Text('صافي الراتب المستحق للصرف', style: tBold(8.5, color: PdfColors.white)),
                          pw.Text('${effectiveNet.toStringAsFixed(2)} ج.م', style: tBold(14, color: PdfColors.white)),
                        ],
                      ),
                    ],
                  ),
                ),
                pw.SizedBox(height: 14),
                pw.Row(
                  mainAxisAlignment: pw.MainAxisAlignment.spaceBetween,
                  children: [
                    _sigCard(fonts, 'إعداد شئون العاملين'),
                    _sigCard(fonts, 'اعتماد المدير العام'),
                    _sigCard(fonts, 'توقيع الموظف بالاستلام'),
                  ],
                ),
              ],
            ),
          ),
        ],
      ),
    );

    return pdf.save();
  }

  static pw.Widget _rateRow(
    _CairoPdfFonts fonts,
    String label,
    String value, {
    bool highlight = false,
  }) {
    return pw.Padding(
      padding: const pw.EdgeInsets.symmetric(vertical: 1.5),
      child: pw.Row(
        mainAxisAlignment: pw.MainAxisAlignment.spaceBetween,
        children: [
          pw.Text(label, style: pw.TextStyle(font: fonts.regular, fontSize: 7.4, color: _mutedText)),
          pw.Text(
            value,
            style: pw.TextStyle(
              font: highlight ? fonts.bold : fonts.regular,
              fontSize: 7.6,
              color: highlight ? _tealPrimary : _slateText,
            ),
          ),
        ],
      ),
    );
  }

  static pw.Widget _buildLoansCategoryPdfTable(
    _CairoPdfFonts fonts,
    List<LoanLineItem> items,
    String fallbackCatLabel,
    pw.Widget Function(String text, {double size, bool bold, PdfColor color, pw.TextAlign align}) cellText,
  ) {
    return pw.Table(
      border: pw.TableBorder.all(color: _borderLight, width: 0.5),
      children: [
        pw.TableRow(
          decoration: const pw.BoxDecoration(color: _amberBg),
          children: [
            cellText('النوع', size: 7.2, bold: true),
            cellText('البيان / السبب', size: 7.2, bold: true),
            cellText('تفاصيل القسط', size: 7.2, bold: true),
            cellText('الأصل', size: 7.2, bold: true),
            cellText('المسدد سابقاً', size: 7.2, bold: true),
            cellText('مخصوم الدورة', size: 7.2, bold: true),
            cellText('المتبقي', size: 7.2, bold: true),
          ],
        ),
        ...items.map((item) {
          final catAr = item.category == 'monthly_cash'
              ? 'سلفة شهرية'
              : item.category == 'installment_cash'
                  ? 'سلفة مقسطة'
                  : item.category == 'monthly_meds'
                      ? 'أدوية آجل'
                      : (item.category == 'installment_meds' ? 'أدوية مقسطة' : fallbackCatLabel);
          return pw.TableRow(
            children: [
              cellText(catAr, size: 7.0, bold: true),
              cellText(item.reason, size: 7.0, align: pw.TextAlign.right),
              cellText(item.installmentLabel, size: 7.0),
              cellText('${item.totalAmount.toStringAsFixed(0)} ج.م', size: 7.0),
              cellText('${item.paidAmount.toStringAsFixed(0)} ج.م', size: 7.0),
              cellText('-${item.deductedThisMonth.toStringAsFixed(2)} ج.م', size: 7.0, bold: true, color: _amberAccent),
              cellText('${item.remainingBalance.toStringAsFixed(2)} ج.م', size: 7.0),
            ],
          );
        }),
      ],
    );
  }

  static pw.Widget _sigCard(_CairoPdfFonts fonts, String title) {
    return pw.Container(
      width: 155,
      padding: const pw.EdgeInsets.symmetric(vertical: 10, horizontal: 8),
      decoration: pw.BoxDecoration(
        color: _surfaceLight,
        borderRadius: pw.BorderRadius.circular(5),
        border: pw.Border.all(color: _borderLight, width: 0.6),
      ),
      child: pw.Column(
        children: [
          pw.Text(title, style: pw.TextStyle(font: fonts.bold, fontSize: 8, color: _slateText)),
          pw.SizedBox(height: 18),
          pw.Divider(color: _borderLight),
        ],
      ),
    );
  }

  /// التوافق العكسي مع الاستدعاءات القائمة بتمريرها مباشرة للمولد الرسمي Portrait A4
  static Future<Uint8List> generateAttendancePdf({
    required UserModel user,
    required List<AttendanceRecord> records,
    required SalarySlipModel salarySlip,
    required String month,
    List<Map<String, dynamic>>? rawShifts,
    List<Map<String, dynamic>>? loans,
    List<Map<String, dynamic>>? penalties,
    List<Map<String, dynamic>>? adjustments,
    List<Map<String, dynamic>>? secondments,
    List<Map<String, dynamic>>? absenceRecords,
    Map<String, dynamic>? orgSettings,
    Map<String, dynamic>? authoritativeSummary,
    String? selectedBranchId,
    String? selectedBranchName,
  }) {
    return generateOfficialPayslipPdf(
      user: user,
      records: records,
      salarySlip: salarySlip,
      month: month,
      rawShifts: rawShifts,
      loans: loans,
      penalties: penalties,
      adjustments: adjustments,
      secondments: secondments,
      absenceRecords: absenceRecords,
      orgSettings: orgSettings,
      authoritativeSummary: authoritativeSummary,
      selectedBranchId: selectedBranchId,
      selectedBranchName: selectedBranchName,
    );
  }

  /// التوافق العكسي لمشاركة الكشف مباشرة
  static Future<void> sharePdf({
    required UserModel user,
    required List<AttendanceRecord> records,
    required SalarySlipModel salarySlip,
    required String month,
    List<Map<String, dynamic>>? rawShifts,
    List<Map<String, dynamic>>? loans,
    List<Map<String, dynamic>>? penalties,
    List<Map<String, dynamic>>? adjustments,
    List<Map<String, dynamic>>? secondments,
    List<Map<String, dynamic>>? absenceRecords,
    Map<String, dynamic>? orgSettings,
    Map<String, dynamic>? authoritativeSummary,
    String? selectedBranchId,
    String? selectedBranchName,
  }) {
    return printOrExportPdf(
      user: user,
      records: records,
      salarySlip: salarySlip,
      month: month,
      rawShifts: rawShifts,
      loans: loans,
      penalties: penalties,
      adjustments: adjustments,
      secondments: secondments,
      absenceRecords: absenceRecords,
      orgSettings: orgSettings,
      authoritativeSummary: authoritativeSummary,
      selectedBranchId: selectedBranchId,
      selectedBranchName: selectedBranchName,
    );
  }

  /// معاينة وطباعة ومشاركة كشف البصمات والراتب الرسمي
  static Future<void> printOrExportPdf({
    required UserModel user,
    required List<AttendanceRecord> records,
    required SalarySlipModel salarySlip,
    required String month,
    List<Map<String, dynamic>>? rawShifts,
    List<Map<String, dynamic>>? loans,
    List<Map<String, dynamic>>? penalties,
    List<Map<String, dynamic>>? adjustments,
    List<Map<String, dynamic>>? secondments,
    List<Map<String, dynamic>>? absenceRecords,
    Map<String, dynamic>? orgSettings,
    Map<String, dynamic>? authoritativeSummary,
    String? selectedBranchId,
    String? selectedBranchName,
  }) async {
    final pdfBytes = await generateOfficialPayslipPdf(
      user: user,
      records: records,
      salarySlip: salarySlip,
      month: month,
      rawShifts: rawShifts,
      loans: loans,
      penalties: penalties,
      adjustments: adjustments,
      secondments: secondments,
      absenceRecords: absenceRecords,
      orgSettings: orgSettings,
      authoritativeSummary: authoritativeSummary,
      selectedBranchId: selectedBranchId,
      selectedBranchName: selectedBranchName,
    );

    await Printing.sharePdf(
      bytes: pdfBytes,
      filename: 'كشف_مرتب_وبصمات_${user.code}_$month.pdf',
    );
  }

  /// حفظ مستند الـ PDF مباشرة في وحدة تخزين الجهاز (Downloads)
  static Future<String?> savePdfToStorage({
    required UserModel user,
    required List<AttendanceRecord> records,
    required SalarySlipModel salarySlip,
    required String month,
    List<Map<String, dynamic>>? rawShifts,
    List<Map<String, dynamic>>? loans,
    List<Map<String, dynamic>>? penalties,
    List<Map<String, dynamic>>? adjustments,
    List<Map<String, dynamic>>? secondments,
    List<Map<String, dynamic>>? absenceRecords,
    Map<String, dynamic>? orgSettings,
    Map<String, dynamic>? authoritativeSummary,
    String? selectedBranchId,
    String? selectedBranchName,
  }) async {
    await AppNotificationService.requestStoragePermission();

    final pdfBytes = await generateOfficialPayslipPdf(
      user: user,
      records: records,
      salarySlip: salarySlip,
      month: month,
      rawShifts: rawShifts,
      loans: loans,
      penalties: penalties,
      adjustments: adjustments,
      secondments: secondments,
      absenceRecords: absenceRecords,
      orgSettings: orgSettings,
      authoritativeSummary: authoritativeSummary,
      selectedBranchId: selectedBranchId,
      selectedBranchName: selectedBranchName,
    );

    Directory? targetDir;
    if (Platform.isAndroid) {
      final downloadDir = Directory('/storage/emulated/0/Download');
      if (await downloadDir.exists()) {
        targetDir = downloadDir;
      } else {
        try {
          targetDir = await getDownloadsDirectory();
        } catch (_) {}
      }
    }

    if (targetDir == null) {
      try {
        targetDir = await getExternalStorageDirectory();
      } catch (_) {}
    }

    targetDir ??= await getApplicationDocumentsDirectory();

    final safeMonth = month.replaceAll('/', '-').replaceAll(' ', '_');
    final fileName = 'كشف_مرتب_وبصمات_${user.code}_$safeMonth.pdf';
    final filePath = '${targetDir.path}/$fileName';

    final file = File(filePath);
    await file.writeAsBytes(pdfBytes, flush: true);

    await AppNotificationService.showPdfSavedNotification(
      fileName: fileName,
      filePath: filePath,
    );

    return filePath;
  }
}
