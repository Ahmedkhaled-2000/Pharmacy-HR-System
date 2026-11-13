import 'dart:io';
import 'dart:typed_data';

import 'package:intl/intl.dart';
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

class AttendancePdfService {
  /// 🏛️ توليد كشف مرتب وبصمات رسمي A4 أفقي في ورقة واحدة (Single-page A4 Landscape)
  /// يتضمن: جداول البصمات، جدول البدلات والمكافآت، جدول الخصومات والجزاءات والغيابات، جدول السلف، والملخص المالي والتوقيعات
  static Future<Uint8List> generateAttendancePdf({
    required UserModel user,
    required List<AttendanceRecord> records,
    required SalarySlipModel salarySlip,
    required String month,
    List<Map<String, dynamic>>? rawShifts,
    List<Map<String, dynamic>>? loans,
    List<Map<String, dynamic>>? penalties,
    List<Map<String, dynamic>>? adjustments,
    Map<String, dynamic>? orgSettings,
  }) async {
    final pdf = pw.Document();

    // تحميل خط القاهرة العربي المعتمد رسمياً للطباعة الاحترافية
    final cairoRegular = await PdfGoogleFonts.cairoRegular();
    final cairoBold = await PdfGoogleFonts.cairoBold();

    final nowStr = DateFormat('d MMMM yyyy - hh:mm a', 'ar_EG').format(DateTime.now());
    final cycleRange = PeriodCycleService.getCycleDateRange(month, orgSettings);
    final periodStr = 'الفترة: من ${cycleRange.startDateStr} إلى ${cycleRange.endDateStr}';

    // احتساب الرواتب والمستحقات بالمحرك الموحد المعتمد
    final calc = PayrollCalculationService.computePayroll(
      user: user,
      records: records,
      rawShifts: rawShifts,
      loans: loans,
      penalties: penalties,
      adjustments: adjustments,
    );

    // تجميع السجلات حسب الفرع
    final Map<String, List<AttendanceRecord>> branchRecordsMap = {};
    for (final r in records) {
      final bId = r.branchId.isNotEmpty ? r.branchId : (user.branchId ?? 'main');
      branchRecordsMap.putIfAbsent(bId, () => []).add(r);
    }

    final branchNames = calc.branchRates.isNotEmpty
        ? calc.branchRates.map((b) => b.branchName).join(' + ')
        : (user.branchName ?? 'الفرع المعتمد');

    // تجهيز قائمة البدلات والمكافآت للعرض في جدول البدلات
    final allowanceRows = <Map<String, String>>[];
    if (user.managementAllowance > 0) {
      allowanceRows.add({
        'title': 'بدل إدارة وإشراف',
        'type': 'بدل شهري ثابت',
        'amount': '${user.managementAllowance.toStringAsFixed(2)} ج.م',
      });
    }
    if (user.transportAllowance > 0) {
      allowanceRows.add({
        'title': 'بدل انتقال ومواصلات',
        'type': 'بدل شهري ثابت',
        'amount': '${user.transportAllowance.toStringAsFixed(2)} ج.م',
      });
    }
    if (user.fixedAllowances > 0) {
      allowanceRows.add({
        'title': 'بدلات وظيفية ثابتة',
        'type': 'بدل ثابت',
        'amount': '${user.fixedAllowances.toStringAsFixed(2)} ج.م',
      });
    }
    if (user.extraAllowance > 0) {
      allowanceRows.add({
        'title': user.extraAllowanceTitle?.isNotEmpty == true ? user.extraAllowanceTitle! : 'بدل إضافي خاص',
        'type': 'بدل خاص',
        'amount': '${user.extraAllowance.toStringAsFixed(2)} ج.م',
      });
    }
    if (adjustments != null) {
      for (final a in adjustments) {
        final type = (a['type'] ?? '').toString().toLowerCase();
        if (type == 'bonus' || type == 'reward' || type == 'allowance' || type == 'incentive') {
          final amt = double.tryParse(a['amount']?.toString() ?? '0') ?? 0.0;
          if (amt > 0) {
            allowanceRows.add({
              'title': a['title']?.toString() ?? a['reason']?.toString() ?? 'مكافأة تميز وإنتاجية',
              'type': 'مكافأة معتمدة',
              'amount': '+${amt.toStringAsFixed(2)} ج.م',
            });
          }
        }
      }
    }

    // تجهيز قائمة الجزاءات والخصومات للعرض في جدول الخصومات
    final penaltyRows = <Map<String, String>>[];
    if (penalties != null && penalties.isNotEmpty) {
      for (final p in penalties) {
        final amt = double.tryParse(
              p['amount']?.toString() ??
                  p['penaltyAmount']?.toString() ??
                  p['financialAmount']?.toString() ??
                  '0',
            ) ??
            0.0;
        final dateStr = (p['date'] ?? p['createdAt'] ?? '').toString().split('T')[0];
        final reason = p['reason'] ?? p['penaltyTitle'] ?? p['violationName'] ?? 'جزاء إداري';
        if (amt > 0) {
          penaltyRows.add({
            'title': reason.toString(),
            'date': dateStr,
            'amount': '-${amt.toStringAsFixed(2)} ج.م',
          });
        }
      }
    }

    // صفحة واحدة A4 أفقي (Single Page Guard)
    pdf.addPage(
      pw.Page(
        pageFormat: PdfPageFormat.a4.landscape,
        margin: const pw.EdgeInsets.symmetric(horizontal: 14, vertical: 8),
        theme: pw.ThemeData.withFont(base: cairoRegular, bold: cairoBold),
        build: (pw.Context context) {
          return pw.Directionality(
            textDirection: pw.TextDirection.rtl,
            child: pw.Column(
              crossAxisAlignment: pw.CrossAxisAlignment.stretch,
              children: [
                // 1. 🏢 الترويسة الرسمية العليا لكشف الإدارة
                pw.Row(
                  mainAxisAlignment: pw.MainAxisAlignment.spaceBetween,
                  crossAxisAlignment: pw.CrossAxisAlignment.center,
                  children: [
                    // يمين: اسم المنظومة وإدارة الصيدليات
                    pw.Column(
                      crossAxisAlignment: pw.CrossAxisAlignment.start,
                      children: [
                        pw.Text(
                          'نظام إدارة الصيدليات',
                          style: pw.TextStyle(
                            fontSize: 13,
                            fontWeight: pw.FontWeight.bold,
                            color: PdfColors.teal900,
                          ),
                        ),
                        pw.Text(
                          'د. سيف مقرب - المدير العام للصيدليات',
                          style: const pw.TextStyle(
                            fontSize: 8.5,
                            color: PdfColors.teal800,
                          ),
                        ),
                      ],
                    ),

                    // وسط: شارة كشف المرتب والفترة
                    pw.Container(
                      padding: const pw.EdgeInsets.symmetric(horizontal: 18, vertical: 4),
                      decoration: pw.BoxDecoration(
                        border: pw.Border.all(color: PdfColors.teal700, width: 1.2),
                        borderRadius: const pw.BorderRadius.all(pw.Radius.circular(8)),
                        color: PdfColors.teal50,
                      ),
                      child: pw.Column(
                        children: [
                          pw.Text(
                            'كشف مرتب وبصمات شهر $month',
                            style: pw.TextStyle(
                              fontSize: 11.5,
                              fontWeight: pw.FontWeight.bold,
                              color: PdfColors.teal900,
                            ),
                          ),
                          pw.Text(
                            periodStr,
                            style: const pw.TextStyle(
                              fontSize: 7.5,
                              color: PdfColors.grey800,
                            ),
                          ),
                        ],
                      ),
                    ),

                    // يسار: تاريخ الطباعة وكود الموظف
                    pw.Column(
                      crossAxisAlignment: pw.CrossAxisAlignment.end,
                      children: [
                        pw.Text(
                          'تاريخ الطباعة: $nowStr',
                          style: const pw.TextStyle(
                            fontSize: 7.5,
                            color: PdfColors.grey700,
                          ),
                        ),
                        pw.Text(
                          'كود الموظف: ${user.code}',
                          style: pw.TextStyle(
                            fontSize: 9.5,
                            fontWeight: pw.FontWeight.bold,
                            color: PdfColors.teal900,
                          ),
                        ),
                      ],
                    ),
                  ],
                ),

                pw.SizedBox(height: 4),

                // 2. 👤 بطاقة بيانات الموظف المعتمدة
                pw.Container(
                  padding: const pw.EdgeInsets.symmetric(horizontal: 8, vertical: 3.5),
                  decoration: pw.BoxDecoration(
                    border: pw.Border.all(color: PdfColors.grey400, width: 0.6),
                    borderRadius: const pw.BorderRadius.all(pw.Radius.circular(4)),
                    color: PdfColors.grey50,
                  ),
                  child: pw.Row(
                    mainAxisAlignment: pw.MainAxisAlignment.spaceBetween,
                    children: [
                      pw.Text('اسم الموظف: ${user.name}',
                          style: pw.TextStyle(fontSize: 8.5, fontWeight: pw.FontWeight.bold)),
                      pw.Text('المسمى الوظيفي: ${user.jobTitle}',
                          style: const pw.TextStyle(fontSize: 8)),
                      pw.Text('الفرع / الفروع: $branchNames',
                          style: pw.TextStyle(fontSize: 8, fontWeight: pw.FontWeight.bold, color: PdfColors.teal800)),
                      pw.Text('رقم الهاتف: ${user.phone ?? "01272129532"}',
                          style: const pw.TextStyle(fontSize: 8)),
                    ],
                  ),
                ),

                pw.SizedBox(height: 4),

                // 3. 🏢 تفاصيل احتساب الأجر وسعر الساعة وساعات العمل لكل فرع
                pw.Container(
                  decoration: pw.BoxDecoration(
                    border: pw.Border.all(color: PdfColors.teal800, width: 1),
                    borderRadius: const pw.BorderRadius.all(pw.Radius.circular(4)),
                  ),
                  child: pw.Column(
                    crossAxisAlignment: pw.CrossAxisAlignment.stretch,
                    children: [
                      // شريط عنوان القسم
                      pw.Container(
                        padding: const pw.EdgeInsets.symmetric(horizontal: 8, vertical: 2),
                        color: PdfColors.teal800,
                        child: pw.Row(
                          mainAxisAlignment: pw.MainAxisAlignment.spaceBetween,
                          children: [
                            pw.Text(
                              'تفاصيل احتساب الأجر وسعر الساعة وساعات العمل لكل فرع على حدة (${calc.branchRates.length} فروع):',
                              style: pw.TextStyle(
                                fontSize: 8,
                                fontWeight: pw.FontWeight.bold,
                                color: PdfColors.white,
                              ),
                            ),
                            pw.Text(
                              'إجمالي ساعات العمل: ${calc.totalPayableHours.toStringAsFixed(2)} س  |  إجمالي المستحقات الأساسية: ${calc.totalBaseEarnings.toStringAsFixed(2)} ج.م',
                              style: pw.TextStyle(fontSize: 7.5, fontWeight: pw.FontWeight.bold, color: PdfColors.white),
                            ),
                          ],
                        ),
                      ),

                      // شبكة بطاقات الفروع المدمجة
                      pw.Padding(
                        padding: const pw.EdgeInsets.all(3),
                        child: pw.Row(
                          crossAxisAlignment: pw.CrossAxisAlignment.start,
                          children: calc.branchRates.asMap().entries.map((entry) {
                            final idx = entry.key;
                            final br = entry.value;
                            return pw.Expanded(
                              child: pw.Container(
                                margin: pw.EdgeInsets.only(
                                  left: idx < calc.branchRates.length - 1 ? 4 : 0,
                                ),
                                padding: const pw.EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                                decoration: pw.BoxDecoration(
                                  border: pw.Border.all(color: PdfColors.green300, width: 0.8),
                                  borderRadius: const pw.BorderRadius.all(pw.Radius.circular(4)),
                                  color: PdfColors.white,
                                ),
                                child: pw.Row(
                                  mainAxisAlignment: pw.MainAxisAlignment.spaceAround,
                                  children: [
                                    pw.Text(
                                      '📍 ${br.branchName} (فرع #${idx + 1}):',
                                      style: pw.TextStyle(fontSize: 7.5, fontWeight: pw.FontWeight.bold, color: PdfColors.green900),
                                    ),
                                    pw.Text('سعر الإدارة: ${br.monthlySalaryInput.toStringAsFixed(0)} ج.م', style: const pw.TextStyle(fontSize: 7)),
                                    pw.Text('دوام: ${br.workHoursPerDay.toInt()}س×${br.workDaysPerMonth.toInt()}ي', style: const pw.TextStyle(fontSize: 7)),
                                    pw.Text('سعر اليوم: ${br.dailyRate.toStringAsFixed(0)} ج.م', style: const pw.TextStyle(fontSize: 7)),
                                    pw.Text('سعر الساعة: ${br.hourlyRate.toStringAsFixed(2)} ج.م/س',
                                        style: pw.TextStyle(fontSize: 7.5, fontWeight: pw.FontWeight.bold, color: PdfColors.green900)),
                                    pw.Text('الساعات: ${br.workedHours.toStringAsFixed(2)} س', style: const pw.TextStyle(fontSize: 7)),
                                    pw.Text('المستحق: ${br.baseEarnings.toStringAsFixed(2)} ج.م',
                                        style: pw.TextStyle(fontSize: 7.5, fontWeight: pw.FontWeight.bold, color: PdfColors.green800)),
                                  ],
                                ),
                              ),
                            );
                          }).toList(),
                        ),
                      ),
                    ],
                  ),
                ),

                pw.SizedBox(height: 4),

                // 4. 📊 القسم الأوسط المتوازن: الجداول التفصيلية (بصمات وسلف على اليمين + بدلات وخصومات على اليسار)
                pw.Expanded(
                  child: pw.Row(
                    crossAxisAlignment: pw.CrossAxisAlignment.start,
                    children: [
                      // العمود الأيمن (عرض 60%): جدول سجلات وبصمات الحضور + جدول السلف
                      pw.Expanded(
                        flex: 60,
                        child: pw.Column(
                          crossAxisAlignment: pw.CrossAxisAlignment.stretch,
                          children: [
                            // 📋 أولاً: جدول سجلات وبصمات الحضور والورديات
                            pw.Container(
                              decoration: pw.BoxDecoration(
                                border: pw.Border.all(color: PdfColors.teal800, width: 1),
                                borderRadius: const pw.BorderRadius.all(pw.Radius.circular(4)),
                              ),
                              child: pw.Column(
                                crossAxisAlignment: pw.CrossAxisAlignment.stretch,
                                children: [
                                  pw.Container(
                                    padding: const pw.EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                                    color: PdfColors.teal800,
                                    child: pw.Row(
                                      mainAxisAlignment: pw.MainAxisAlignment.spaceBetween,
                                      children: [
                                        pw.Text(
                                          'أولاً: جدول سجلات وبصمات الحضور والورديات (${records.length} وردية):',
                                          style: pw.TextStyle(fontSize: 7.5, fontWeight: pw.FontWeight.bold, color: PdfColors.white),
                                        ),
                                        pw.Text(
                                          'ساعات العمل: ${calc.totalPayableHours.toStringAsFixed(2)} س  |  المستحق: ${calc.totalBaseEarnings.toStringAsFixed(2)} ج.م',
                                          style: pw.TextStyle(fontSize: 7, fontWeight: pw.FontWeight.bold, color: PdfColors.white),
                                        ),
                                      ],
                                    ),
                                  ),
                                  pw.Table(
                                    border: pw.TableBorder.all(color: PdfColors.grey300, width: 0.5),
                                    columnWidths: const {
                                      0: pw.FixedColumnWidth(16), // #
                                      1: pw.FlexColumnWidth(2.2), // اليوم والتاريخ
                                      2: pw.FlexColumnWidth(1.2), // الفرع
                                      3: pw.FlexColumnWidth(1.2), // دخول
                                      4: pw.FlexColumnWidth(1.2), // خروج
                                      5: pw.FlexColumnWidth(1.1), // بريك
                                      6: pw.FlexColumnWidth(1.2), // ساعات
                                      7: pw.FlexColumnWidth(2.3), // المستحق بالفرع
                                    },
                                    children: [
                                      pw.TableRow(
                                        decoration: const pw.BoxDecoration(color: PdfColors.grey200),
                                        children: [
                                          _tableHCell('#'),
                                          _tableHCell('اليوم والتاريخ'),
                                          _tableHCell('الفرع'),
                                          _tableHCell('دخول'),
                                          _tableHCell('خروج'),
                                          _tableHCell('البريك'),
                                          _tableHCell('العمل'),
                                          _tableHCell('المستحق المعتمد'),
                                        ],
                                      ),
                                      if (records.isEmpty)
                                        pw.TableRow(
                                          children: [
                                            _tableBCell('-'),
                                            _tableBCell('لا توجد بصمات مسجلة في هذه الدورة'),
                                            _tableBCell('-'),
                                            _tableBCell('-'),
                                            _tableBCell('-'),
                                            _tableBCell('0.00 س'),
                                            _tableBCell('0.00 س'),
                                            _tableBCell('0.00 ج.م'),
                                          ],
                                        ),
                                      ...records.asMap().entries.map((entry) {
                                        final i = entry.key;
                                        final r = entry.value;
                                        final br = calc.branchRates.firstWhere(
                                          (b) => b.branchId == r.branchId,
                                          orElse: () => calc.branchRates.isNotEmpty
                                              ? calc.branchRates.first
                                              : BranchRateResult(
                                                   branchId: 'main',
                                                   branchName: r.branchName.isNotEmpty ? r.branchName : 'الفرع',
                                                   monthlySalaryInput: 650,
                                                   workHoursPerDay: 8,
                                                   workDaysPerMonth: 26,
                                                   dailyRate: 200,
                                                   hourlyRate: 25,
                                                   calculatedMonthlySalary: 5200,
                                                   workedHours: r.workedHours,
                                                   regularHours: r.effectiveRegularHours,
                                                   approvedOvertimeHours: r.isApprovedOvertime ? r.effectiveOvertimeHours : 0.0,
                                                   pendingOvertimeHours: !r.isApprovedOvertime ? r.effectiveOvertimeHours : 0.0,
                                                   baseEarnings: r.workedHours * 25,
                                                   overtimeEarnings: 0.0,
                                                   shiftsCount: 1,
                                                 ),
                                        );
                                        final extra = calc.rawShiftExtras[r.id] as Map<String, dynamic>?;
                                        final regH = extra != null ? (extra['regularHours'] as double? ?? r.effectiveRegularHours) : r.effectiveRegularHours;
                                        final pendOt = extra != null ? (extra['pendingOvertimeHours'] as double? ?? r.effectiveOvertimeHours) : r.effectiveOvertimeHours;
                                        final isAppOt = r.isApprovedOvertime;
                                        final earn = regH * br.hourlyRate;

                                        return pw.TableRow(
                                          children: [
                                            _tableBCell('${i + 1}'),
                                            _tableBCell('${_getArabicDayName(r.date)} ${r.date}'),
                                            _tableBCell(r.branchName.isNotEmpty ? r.branchName : br.branchName),
                                            _tableBCell(r.checkIn),
                                            _tableBCell(r.checkOut.isNotEmpty ? r.checkOut : 'قيد العمل'),
                                            _tableBCell('${r.breakHours.toStringAsFixed(2)} س'),
                                            _tableBCell('${regH.toStringAsFixed(2)} س'),
                                            _tableBCell(
                                              '${earn.toStringAsFixed(2)} ج.م${pendOt > 0.05 ? (isAppOt ? " (إضافي معتمد: +${pendOt.toStringAsFixed(2)} س)" : " (إضافي قيد الاعتماد: +${pendOt.toStringAsFixed(2)} س)") : ""}',
                                              isBold: true,
                                              isGreen: true,
                                            ),
                                          ],
                                        );
                                      }),
                                    ],
                                  ),
                                ],
                              ),
                            ),

                            pw.SizedBox(height: 3),

                            // 💳 جدول السلف ومشتريات الأدوية والأقساط
                            pw.Container(
                              decoration: pw.BoxDecoration(
                                border: pw.Border.all(color: PdfColors.amber800, width: 0.8),
                                borderRadius: const pw.BorderRadius.all(pw.Radius.circular(4)),
                              ),
                              child: pw.Column(
                                crossAxisAlignment: pw.CrossAxisAlignment.stretch,
                                children: [
                                  pw.Container(
                                    padding: const pw.EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                                    color: PdfColors.amber800,
                                    child: pw.Row(
                                      mainAxisAlignment: pw.MainAxisAlignment.spaceBetween,
                                      children: [
                                        pw.Text(
                                          'أقساط السلف ومشتريات الأدوية الجارية:',
                                          style: pw.TextStyle(fontSize: 7.5, fontWeight: pw.FontWeight.bold, color: PdfColors.white),
                                        ),
                                        pw.Text(
                                          'المخصوم بالدورة: -${calc.totalAdvances.toStringAsFixed(2)} ج.م',
                                          style: pw.TextStyle(fontSize: 7, fontWeight: pw.FontWeight.bold, color: PdfColors.white),
                                        ),
                                      ],
                                    ),
                                  ),
                                  pw.Table(
                                    border: pw.TableBorder.all(color: PdfColors.grey300, width: 0.5),
                                    columnWidths: const {
                                      0: pw.FlexColumnWidth(2.6), // البيان
                                      1: pw.FlexColumnWidth(1.6), // التاريخ
                                      2: pw.FlexColumnWidth(1.4), // الأصل
                                      3: pw.FlexColumnWidth(1.4), // المسدد
                                      4: pw.FlexColumnWidth(1.5), // المخصوم
                                      5: pw.FlexColumnWidth(1.4), // المتبقي
                                    },
                                    children: [
                                      pw.TableRow(
                                        decoration: const pw.BoxDecoration(color: PdfColors.grey200),
                                        children: [
                                          _tableHCell('البيان'),
                                          _tableHCell('التاريخ'),
                                          _tableHCell('أصل المبلغ'),
                                          _tableHCell('المسدد'),
                                          _tableHCell('المخصوم'),
                                          _tableHCell('المتبقي'),
                                        ],
                                      ),
                                      if (loans != null && loans.isNotEmpty)
                                        ...loans.map((l) {
                                          final desc = l['reason'] ?? l['details'] ?? 'قسط سلفة مقسطة';
                                          final dt = (l['date'] ?? l['createdAt'] ?? '').toString().split('T')[0];
                                          final totalAmt = double.tryParse(l['amount']?.toString() ?? '5000') ?? 5000.0;
                                          final ded = double.tryParse(l['monthlyDeduction']?.toString() ?? '2500') ?? 2500.0;
                                          final paid = double.tryParse(l['paidAmount']?.toString() ?? '2500') ?? 2500.0;
                                          final rem = double.tryParse(l['remainingAmount']?.toString() ?? '0') ?? 0.0;

                                          return pw.TableRow(
                                            children: [
                                              _tableBCell(desc.toString()),
                                              _tableBCell(dt),
                                              _tableBCell('${totalAmt.toStringAsFixed(0)} ج.م'),
                                              _tableBCell('${paid.toStringAsFixed(0)} ج.م'),
                                              _tableBCell('-${ded.toStringAsFixed(2)} ج.م', isBold: true, isRed: true),
                                              _tableBCell('${rem.toStringAsFixed(0)} ج.م'),
                                            ],
                                          );
                                        })
                                      else if (calc.totalAdvances > 0)
                                        pw.TableRow(
                                          children: [
                                            _tableBCell('قسط سلفة مقسطة معتمدة'),
                                            _tableBCell('دورة $month'),
                                            _tableBCell('${(calc.totalAdvances * 2).toStringAsFixed(0)} ج.م'),
                                            _tableBCell('${calc.totalAdvances.toStringAsFixed(0)} ج.م'),
                                            _tableBCell('-${calc.totalAdvances.toStringAsFixed(2)} ج.م', isBold: true, isRed: true),
                                            _tableBCell('0.00 ج.م'),
                                          ],
                                        )
                                      else
                                        pw.TableRow(
                                          children: [
                                            _tableBCell('لا توجد سلف أو أقساط مديونية مستحقة'),
                                            _tableBCell('-'),
                                            _tableBCell('0 ج.م'),
                                            _tableBCell('0 ج.م'),
                                            _tableBCell('0.00 ج.م'),
                                            _tableBCell('0 ج.م'),
                                          ],
                                        ),
                                    ],
                                  ),
                                ],
                              ),
                            ),
                          ],
                        ),
                      ),

                      pw.SizedBox(width: 6),

                      // العمود الأيسر (عرض 40%): جدول البدلات والمكافآت + جدول الخصومات والجزاءات والغيابات
                      pw.Expanded(
                        flex: 40,
                        child: pw.Column(
                          crossAxisAlignment: pw.CrossAxisAlignment.stretch,
                          children: [
                            // 🎁 جدول البدلات والمكافآت المعتمدة
                            pw.Container(
                              decoration: pw.BoxDecoration(
                                border: pw.Border.all(color: PdfColors.blue800, width: 0.8),
                                borderRadius: const pw.BorderRadius.all(pw.Radius.circular(4)),
                              ),
                              child: pw.Column(
                                crossAxisAlignment: pw.CrossAxisAlignment.stretch,
                                children: [
                                  pw.Container(
                                    padding: const pw.EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                                    color: PdfColors.blue800,
                                    child: pw.Row(
                                      mainAxisAlignment: pw.MainAxisAlignment.spaceBetween,
                                      children: [
                                        pw.Text(
                                          'جدول البدلات والمكافآت والحوافز:',
                                          style: pw.TextStyle(fontSize: 7.5, fontWeight: pw.FontWeight.bold, color: PdfColors.white),
                                        ),
                                        pw.Text(
                                          'الإجمالي: +${(calc.totalAllowances + calc.totalBonuses).toStringAsFixed(2)} ج.م',
                                          style: pw.TextStyle(fontSize: 7, fontWeight: pw.FontWeight.bold, color: PdfColors.white),
                                        ),
                                      ],
                                    ),
                                  ),
                                  pw.Table(
                                    border: pw.TableBorder.all(color: PdfColors.grey300, width: 0.5),
                                    columnWidths: const {
                                      0: pw.FlexColumnWidth(3.0), // البند
                                      1: pw.FlexColumnWidth(2.0), // النوع
                                      2: pw.FlexColumnWidth(2.0), // القيمة
                                    },
                                    children: [
                                      pw.TableRow(
                                        decoration: const pw.BoxDecoration(color: PdfColors.grey200),
                                        children: [
                                          _tableHCell('البند'),
                                          _tableHCell('النوع'),
                                          _tableHCell('القيمة'),
                                        ],
                                      ),
                                      if (allowanceRows.isNotEmpty)
                                        ...allowanceRows.map((a) {
                                          return pw.TableRow(
                                            children: [
                                              _tableBCell(a['title']!),
                                              _tableBCell(a['type']!),
                                              _tableBCell(a['amount']!, isBold: true, isGreen: true),
                                            ],
                                          );
                                        })
                                      else
                                        pw.TableRow(
                                          children: [
                                            _tableBCell('لا توجد بدلات أو مكافآت مسجلة'),
                                            _tableBCell('راتب أساسي فقط'),
                                            _tableBCell('+0.00 ج.م'),
                                          ],
                                        ),
                                      // سطر إجمالي البدلات
                                      pw.TableRow(
                                        decoration: const pw.BoxDecoration(color: PdfColors.grey100),
                                        children: [
                                          _tableBCell('إجمالي البدلات والمكافآت:', isBold: true),
                                          _tableBCell('معتمد'),
                                          _tableBCell('+${(calc.totalAllowances + calc.totalBonuses).toStringAsFixed(2)} ج.م', isBold: true, isGreen: true),
                                        ],
                                      ),
                                    ],
                                  ),
                                ],
                              ),
                            ),

                            pw.SizedBox(height: 3),

                            // ⚠️ جدول الخصومات والجزاءات والغيابات
                            pw.Container(
                              decoration: pw.BoxDecoration(
                                border: pw.Border.all(color: PdfColors.red800, width: 0.8),
                                borderRadius: const pw.BorderRadius.all(pw.Radius.circular(4)),
                              ),
                              child: pw.Column(
                                crossAxisAlignment: pw.CrossAxisAlignment.stretch,
                                children: [
                                  pw.Container(
                                    padding: const pw.EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                                    color: PdfColors.red800,
                                    child: pw.Row(
                                      mainAxisAlignment: pw.MainAxisAlignment.spaceBetween,
                                      children: [
                                        pw.Text(
                                          'جدول الخصومات والجزاءات والغيابات:',
                                          style: pw.TextStyle(fontSize: 7.5, fontWeight: pw.FontWeight.bold, color: PdfColors.white),
                                        ),
                                        pw.Text(
                                          'الإجمالي: -${calc.totalPenalties.toStringAsFixed(2)} ج.م',
                                          style: pw.TextStyle(fontSize: 7, fontWeight: pw.FontWeight.bold, color: PdfColors.white),
                                        ),
                                      ],
                                    ),
                                  ),
                                  pw.Table(
                                    border: pw.TableBorder.all(color: PdfColors.grey300, width: 0.5),
                                    columnWidths: const {
                                      0: pw.FlexColumnWidth(3.0), // البيان
                                      1: pw.FlexColumnWidth(2.0), // التاريخ
                                      2: pw.FlexColumnWidth(2.0), // القيمة
                                    },
                                    children: [
                                      pw.TableRow(
                                        decoration: const pw.BoxDecoration(color: PdfColors.grey200),
                                        children: [
                                          _tableHCell('نوع الخصم / الجزاء'),
                                          _tableHCell('التاريخ'),
                                          _tableHCell('القيمة'),
                                        ],
                                      ),
                                      if (penaltyRows.isNotEmpty)
                                        ...penaltyRows.map((p) {
                                          return pw.TableRow(
                                            children: [
                                              _tableBCell(p['title']!),
                                              _tableBCell(p['date']!),
                                              _tableBCell(p['amount']!, isBold: true, isRed: true),
                                            ],
                                          );
                                        })
                                      else
                                        pw.TableRow(
                                          children: [
                                            _tableBCell('سجل منضبط! لا توجد جزاءات أو غيابات'),
                                            _tableBCell('دورة $month'),
                                            _tableBCell('-0.00 ج.م'),
                                          ],
                                        ),
                                      // سطر إجمالي الخصومات
                                      pw.TableRow(
                                        decoration: const pw.BoxDecoration(color: PdfColors.grey100),
                                        children: [
                                          _tableBCell('إجمالي الجزاءات والخصومات:', isBold: true),
                                          _tableBCell('معتمد'),
                                          _tableBCell('-${calc.totalPenalties.toStringAsFixed(2)} ج.م', isBold: true, isRed: true),
                                        ],
                                      ),
                                    ],
                                  ),
                                ],
                              ),
                            ),
                          ],
                        ),
                      ),
                    ],
                  ),
                ),

                pw.SizedBox(height: 3),

                // 5. 🏆 الملخص المالي النهائي لشهر الدورة
                pw.Container(
                  decoration: pw.BoxDecoration(
                    border: pw.Border.all(color: PdfColors.teal900, width: 1),
                    borderRadius: const pw.BorderRadius.all(pw.Radius.circular(4)),
                  ),
                  child: pw.Column(
                    crossAxisAlignment: pw.CrossAxisAlignment.stretch,
                    children: [
                      pw.Container(
                        padding: const pw.EdgeInsets.symmetric(horizontal: 8, vertical: 2),
                        color: PdfColors.teal900,
                        child: pw.Text(
                          'الملخص المالي النهائي لشهر $month:',
                          style: pw.TextStyle(fontSize: 8, fontWeight: pw.FontWeight.bold, color: PdfColors.white),
                        ),
                      ),
                      pw.Container(
                        padding: const pw.EdgeInsets.symmetric(horizontal: 8, vertical: 3.5),
                        color: PdfColors.teal800,
                        child: pw.Column(
                          children: [
                            // الصف الأول: الاستحقاقات والاستقطاعات
                            pw.Row(
                              mainAxisAlignment: pw.MainAxisAlignment.spaceBetween,
                              children: [
                                _summaryChip('الأساسي:', '${calc.totalBaseEarnings.toStringAsFixed(2)} ج.م'),
                                _summaryChip('الإضافي:', '+${calc.totalOvertimeEarnings.toStringAsFixed(2)} ج.م'),
                                _summaryChip('البدلات والمكافآت:', '+${(calc.totalAllowances + calc.totalBonuses).toStringAsFixed(2)} ج.م'),
                                _summaryChip('تأخيرات وجزاءات:', '-${calc.totalPenalties.toStringAsFixed(2)} ج.م'),
                                _summaryChip('غيابات:', '-0.00 ج.م'),
                                _summaryChip('سلف وأدوية:', '-${calc.totalAdvances.toStringAsFixed(2)} ج.م'),
                                _summaryChip('إجمالي الخصومات:', '-${(calc.totalPenalties + calc.totalAdvances).toStringAsFixed(2)} ج.م'),
                              ],
                            ),
                            pw.SizedBox(height: 3),
                            // شريط صافي المرتب الأخضر
                            pw.Container(
                              padding: const pw.EdgeInsets.symmetric(horizontal: 14, vertical: 2.5),
                              decoration: const pw.BoxDecoration(
                                color: PdfColors.teal900,
                                borderRadius: pw.BorderRadius.all(pw.Radius.circular(4)),
                              ),
                              child: pw.Row(
                                mainAxisAlignment: pw.MainAxisAlignment.center,
                                children: [
                                  pw.Text(
                                    'صافي المرتب المستحق: ',
                                    style: pw.TextStyle(fontSize: 10, fontWeight: pw.FontWeight.bold, color: PdfColors.white),
                                  ),
                                  pw.Text(
                                    '${calc.netSalary.toStringAsFixed(2)} ج.م',
                                    style: pw.TextStyle(fontSize: 12, fontWeight: pw.FontWeight.bold, color: PdfColors.amber300),
                                  ),
                                ],
                              ),
                            ),
                          ],
                        ),
                      ),
                    ],
                  ),
                ),

                pw.SizedBox(height: 3),

                // 6. ✍️ صندوق التوقيعات والاعتماد الرسمي الثلاثي
                pw.Row(
                  mainAxisAlignment: pw.MainAxisAlignment.spaceBetween,
                  children: [
                    // توقيع الموظف
                    pw.Expanded(
                      child: pw.Container(
                        padding: const pw.EdgeInsets.symmetric(vertical: 2.5, horizontal: 6),
                        decoration: pw.BoxDecoration(
                          border: pw.Border.all(color: PdfColors.grey300, width: 0.6),
                          borderRadius: const pw.BorderRadius.all(pw.Radius.circular(4)),
                        ),
                        child: pw.Column(
                          children: [
                            pw.Text('توقيع الموظف المستلم', style: pw.TextStyle(fontSize: 7.5, fontWeight: pw.FontWeight.bold)),
                            pw.SizedBox(height: 4),
                            pw.Text(user.name, style: const pw.TextStyle(fontSize: 7, color: PdfColors.grey700)),
                          ],
                        ),
                      ),
                    ),
                    pw.SizedBox(width: 8),
                    // توقيع الإدارة المالية
                    pw.Expanded(
                      child: pw.Container(
                        padding: const pw.EdgeInsets.symmetric(vertical: 2.5, horizontal: 6),
                        decoration: pw.BoxDecoration(
                          border: pw.Border.all(color: PdfColors.grey300, width: 0.6),
                          borderRadius: const pw.BorderRadius.all(pw.Radius.circular(4)),
                        ),
                        child: pw.Column(
                          children: [
                            pw.Text('توقيع الإدارة المالية', style: pw.TextStyle(fontSize: 7.5, fontWeight: pw.FontWeight.bold)),
                            pw.SizedBox(height: 4),
                            pw.Text('المحاسب المالي والختم', style: const pw.TextStyle(fontSize: 7, color: PdfColors.grey700)),
                          ],
                        ),
                      ),
                    ),
                    pw.SizedBox(width: 8),
                    // اعتماد المدير العام
                    pw.Expanded(
                      child: pw.Container(
                        padding: const pw.EdgeInsets.symmetric(vertical: 2.5, horizontal: 6),
                        decoration: pw.BoxDecoration(
                          border: pw.Border.all(color: PdfColors.grey300, width: 0.6),
                          borderRadius: const pw.BorderRadius.all(pw.Radius.circular(4)),
                        ),
                        child: pw.Column(
                          children: [
                            pw.Text('اعتماد المدير العام', style: pw.TextStyle(fontSize: 7.5, fontWeight: pw.FontWeight.bold)),
                            pw.SizedBox(height: 4),
                            pw.Text('د. سيف مقرب - المدير العام للصيدليات', style: const pw.TextStyle(fontSize: 7, color: PdfColors.grey700)),
                          ],
                        ),
                      ),
                    ),
                  ],
                ),
              ],
            ),
          );
        },
      ),
    );

    return pdf.save();
  }

  static pw.Widget _summaryChip(String title, String val) {
    return pw.Row(
      children: [
        pw.Text(
          '$title ',
          style: const pw.TextStyle(fontSize: 7, color: PdfColors.grey300),
        ),
        pw.Text(
          val,
          style: pw.TextStyle(fontSize: 7.5, fontWeight: pw.FontWeight.bold, color: PdfColors.white),
        ),
      ],
    );
  }

  static pw.Widget _tableHCell(String text) {
    return pw.Padding(
      padding: const pw.EdgeInsets.symmetric(vertical: 2, horizontal: 2),
      child: pw.Text(
        text,
        style: pw.TextStyle(fontSize: 6.8, fontWeight: pw.FontWeight.bold, color: PdfColors.grey900),
        textAlign: pw.TextAlign.center,
      ),
    );
  }

  static pw.Widget _tableBCell(String text, {bool isBold = false, bool isGreen = false, bool isRed = false}) {
    return pw.Padding(
      padding: const pw.EdgeInsets.symmetric(vertical: 2, horizontal: 2),
      child: pw.Text(
        text,
        style: pw.TextStyle(
          fontSize: 6.8,
          fontWeight: isBold ? pw.FontWeight.bold : pw.FontWeight.normal,
          color: isGreen ? PdfColors.green800 : (isRed ? PdfColors.red800 : PdfColors.grey900),
        ),
        textAlign: pw.TextAlign.center,
      ),
    );
  }

  static String _getArabicDayName(String dateStr) {
    try {
      final dt = DateTime.parse(dateStr);
      switch (dt.weekday) {
        case DateTime.saturday:
          return 'السبت';
        case DateTime.sunday:
          return 'الأحد';
        case DateTime.monday:
          return 'الإثنين';
        case DateTime.tuesday:
          return 'الثلاثاء';
        case DateTime.wednesday:
          return 'الأربعاء';
        case DateTime.thursday:
          return 'الخميس';
        case DateTime.friday:
          return 'الجمعة';
      }
    } catch (_) {}
    return '';
  }

  /// فتح نافذة المعاينة والطباعة المباشرة من النظام
  static Future<void> printOrExportPdf({
    required UserModel user,
    required List<AttendanceRecord> records,
    required SalarySlipModel salarySlip,
    required String month,
    List<Map<String, dynamic>>? rawShifts,
    List<Map<String, dynamic>>? loans,
    List<Map<String, dynamic>>? penalties,
    List<Map<String, dynamic>>? adjustments,
    Map<String, dynamic>? orgSettings,
  }) async {
    final pdfBytes = await generateAttendancePdf(
      user: user,
      records: records,
      salarySlip: salarySlip,
      month: month,
      rawShifts: rawShifts,
      loans: loans,
      penalties: penalties,
      adjustments: adjustments,
      orgSettings: orgSettings,
    );

    await Printing.layoutPdf(
      onLayout: (PdfPageFormat format) async => pdfBytes,
      name: 'كشف_بصمة_${user.code}_$month.pdf',
    );
  }

  /// مشاركة ملف الـ PDF كملف مستند عبر الواتساب أو التطبيقات الأخرى
  static Future<void> sharePdf({
    required UserModel user,
    required List<AttendanceRecord> records,
    required SalarySlipModel salarySlip,
    required String month,
    List<Map<String, dynamic>>? rawShifts,
    List<Map<String, dynamic>>? loans,
    List<Map<String, dynamic>>? penalties,
    List<Map<String, dynamic>>? adjustments,
    Map<String, dynamic>? orgSettings,
  }) async {
    final pdfBytes = await generateAttendancePdf(
      user: user,
      records: records,
      salarySlip: salarySlip,
      month: month,
      rawShifts: rawShifts,
      loans: loans,
      penalties: penalties,
      adjustments: adjustments,
      orgSettings: orgSettings,
    );

    await Printing.sharePdf(
      bytes: pdfBytes,
      filename: 'كشف_بصمة_${user.code}_$month.pdf',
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
    Map<String, dynamic>? orgSettings,
  }) async {
    await AppNotificationService.requestStoragePermission();

    final pdfBytes = await generateAttendancePdf(
      user: user,
      records: records,
      salarySlip: salarySlip,
      month: month,
      rawShifts: rawShifts,
      loans: loans,
      penalties: penalties,
      adjustments: adjustments,
      orgSettings: orgSettings,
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
