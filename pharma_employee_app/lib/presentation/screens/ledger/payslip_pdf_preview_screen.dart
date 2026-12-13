import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:pdf/pdf.dart';
import 'package:printing/printing.dart';

import '../../../core/constants/app_colors.dart';
import '../../../core/services/attendance_pdf_service.dart';
import '../../../data/models/attendance_model.dart';
import '../../../data/models/salary_slip_model.dart';
import '../../../data/models/user_model.dart';
import '../../widgets/permission_gate.dart';

/// 📄 شاشة معاينة وطباعة كشف المرتب الرسمي (A4 عمودي مطابق للإدارة العليا)
class PayslipPdfPreviewScreen extends ConsumerWidget {
  final UserModel user;
  final List<AttendanceRecord> records;
  final SalarySlipModel salarySlip;
  final String month;
  final List<Map<String, dynamic>>? rawShifts;
  final List<Map<String, dynamic>>? loans;
  final List<Map<String, dynamic>>? penalties;
  final List<Map<String, dynamic>>? adjustments;
  final List<Map<String, dynamic>>? secondments;
  final List<Map<String, dynamic>>? absenceRecords;
  final Map<String, dynamic>? orgSettings;
  final Map<String, dynamic>? authoritativeSummary;
  final String? selectedBranchId;
  final String? selectedBranchName;

  const PayslipPdfPreviewScreen({
    super.key,
    required this.user,
    required this.records,
    required this.salarySlip,
    required this.month,
    this.rawShifts,
    this.loans,
    this.penalties,
    this.adjustments,
    this.secondments,
    this.absenceRecords,
    this.orgSettings,
    this.authoritativeSummary,
    this.selectedBranchId,
    this.selectedBranchName,
  });

  Future<Uint8List> _buildPdf(PdfPageFormat _) {
    return AttendancePdfService.generateOfficialPayslipPdf(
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

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final perms = resolveLivePermissions(ref, fallbackUser: user);
    if (!perms.canViewSalary) {
      return AccessDeniedScaffold(screenTitle: 'معاينة كشف الراتب ($month)');
    }
    return Scaffold(
      appBar: AppBar(
        title: Text(
          'معاينة كشف الراتب ($month)',
          overflow: TextOverflow.ellipsis,
        ),
        actions: [
          if (perms.canExportExcel)
            IconButton(
            icon: const Icon(Icons.download_for_offline_rounded),
            tooltip: 'حفظ في مجلد التنزيلات',
            onPressed: () async {
              final path = await AttendancePdfService.savePdfToStorage(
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
              if (context.mounted && path != null) {
                ScaffoldMessenger.of(context).showSnackBar(
                  SnackBar(
                    content: Text('✅ تم حفظ الكشف الرسمي PDF في:\n$path'),
                    backgroundColor: AppColors.primary,
                  ),
                );
              }
            },
          ),
        ],
      ),
      body: PdfPreview(
        build: _buildPdf,
        initialPageFormat: PdfPageFormat.a4,
        canChangeOrientation: false,
        canChangePageFormat: false,
        allowPrinting: perms.canExportExcel,
        allowSharing: perms.canExportExcel,
        pdfFileName: 'كشف_مرتب_وبصمات_${user.code}_$month.pdf',
        loadingWidget: const Center(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              CircularProgressIndicator(color: AppColors.primary),
              SizedBox(height: 12),
              Text('جاري تجهيز كشف المرتب الرسمي A4...'),
            ],
          ),
        ),
      ),
    );
  }
}
