import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/constants/app_colors.dart';
import '../../../core/services/period_cycle_service.dart';
import '../../../core/services/attendance_pdf_service.dart';
import '../../../core/services/payroll_calculation_service.dart';
import '../../../data/models/attendance_model.dart';
import '../../../data/models/salary_slip_model.dart';
import '../../../data/models/request_models.dart';
import '../../../data/models/user_model.dart';
import '../../../data/repositories/employee_repository.dart';
import '../../providers/auth_provider.dart';
import '../../providers/employee_data_provider.dart';
import '../../widgets/permission_gate.dart';
import 'payslip_pdf_preview_screen.dart';

class SalaryLedgerScreen extends ConsumerStatefulWidget {
  const SalaryLedgerScreen({super.key});

  @override
  ConsumerState<SalaryLedgerScreen> createState() => _SalaryLedgerScreenState();
}

class _SalaryLedgerScreenState extends ConsumerState<SalaryLedgerScreen> {
  String _selectedMonth = '';
  bool _hasManualMonthSelection = false;
  final Map<String, Map<String, dynamic>> _cycleSummaryCache = {};
  final Set<String> _attemptedCycleSummaryMonths = {};
  bool _isFetchingCycleSummary = false;

  @override
  void initState() {
    super.initState();
    _selectedMonth = '';
  }

  Future<void> _loadCycleSummaryIfNeeded(String month, UserModel? user, EmployeeDataSnapshot? snapshot) async {
    if (month.trim().isEmpty || user == null || user.code.trim().isEmpty) return;
    final snapMonth = snapshot?.authoritativePayrollMonth ??
        snapshot?.authoritativePayrollSummary?['month']?.toString();
    if (snapshot?.authoritativePayrollSummary != null && snapMonth == month) {
      return;
    }
    if (_cycleSummaryCache.containsKey(month)) return;
    if (_isFetchingCycleSummary) return;

    _attemptedCycleSummaryMonths.add(month);
    setState(() => _isFetchingCycleSummary = true);
    try {
      final res = await ref
          .read(employeeRepositoryProvider)
          .fetchEmployeePayrollSummary(user.code, month);
      if (mounted && res != null && res['authoritativePayrollSummary'] is Map) {
        setState(() {
          _cycleSummaryCache[month] = Map<String, dynamic>.from(
            res['authoritativePayrollSummary'] as Map,
          );
        });
      }
    } finally {
      if (mounted) {
        setState(() => _isFetchingCycleSummary = false);
      }
    }
  }

  String _fixedLogicBadgeLabel(String wageMode, String? logicType) {
    if (wageMode == 'mixed') return 'نظام مختلط (راتب ثابت + نظام الساعة)';
    switch (logicType) {
      case 'fixed_punch_day':
        return 'راتب ثابت — المنطق 2 (أجر اليوم بالبصمة)';
      case 'fixed_actual_strict':
        return 'راتب ثابت — المنطق 3 (الساعات الفعلية والسماح)';
      case 'fixed_full':
      default:
        return 'راتب ثابت — المنطق 1 (شامل بدون بصمة)';
    }
  }

  void _showOfficialPayslipSheet({
    required SalarySlipModel slip,
    required UserModel? user,
    required List<AttendanceRecord> records,
    List<Map<String, dynamic>>? loans,
    List<Map<String, dynamic>>? penalties,
    List<Map<String, dynamic>>? adjustments,
    Map<String, dynamic>? orgSettings,
  }) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final employeeName = user?.name ?? 'الموظف';
    final employeeCode = user?.code ?? '';
    final jobTitle = user?.jobTitle ?? '';

    showModalBottomSheet(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.transparent,
      builder: (ctx) {
        return Container(
          padding: const EdgeInsets.all(20),
          decoration: BoxDecoration(
            color:
                Theme.of(context).cardTheme.color ??
                (isDark ? AppColors.darkSurface : Colors.white),
            borderRadius: const BorderRadius.vertical(top: Radius.circular(24)),
          ),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              // رأس المستند الرسمي
              Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: [
                  Row(
                    children: [
                      Container(
                        width: 40,
                        height: 40,
                        padding: const EdgeInsets.all(4),
                        decoration: BoxDecoration(
                          color: Colors.white,
                          borderRadius: BorderRadius.circular(10),
                          border: Border.all(color: const Color(0xFFE2E8F0)),
                        ),
                        child: ClipRRect(
                          borderRadius: BorderRadius.circular(8),
                          child: Image.asset(
                            'assets/images/app_logo.png',
                            fit: BoxFit.contain,
                          ),
                        ),
                      ),
                      const SizedBox(width: 10),
                      Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          const Text(
                            'مجموعة إدارة الصيدليات الموحدة',
                            style: TextStyle(
                              fontWeight: FontWeight.bold,
                              fontSize: 13,
                            ),
                          ),
                          Text(
                            'مسير الرواتب والأجور المعتمد رسمياً',
                            style: TextStyle(
                              fontSize: 10,
                              color: isDark
                                  ? Colors.grey
                                  : const Color(0xFF64748B),
                            ),
                          ),
                        ],
                      ),
                    ],
                  ),
                  Container(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 8,
                      vertical: 4,
                    ),
                    decoration: BoxDecoration(
                      color: AppColors.primary.withValues(alpha: 0.15),
                      borderRadius: BorderRadius.circular(8),
                      border: Border.all(
                        color: AppColors.primary.withValues(alpha: 0.3),
                      ),
                    ),
                    child: const Text(
                      'معتمد إلكترونياً ✅',
                      style: TextStyle(
                        color: AppColors.primary,
                        fontWeight: FontWeight.bold,
                        fontSize: 11,
                      ),
                    ),
                  ),
                ],
              ),
              const Divider(height: 24),

              // بيانات الموظف
              Container(
                padding: const EdgeInsets.all(12),
                decoration: BoxDecoration(
                  color: isDark
                      ? Colors.black.withValues(alpha: 0.25)
                      : const Color(0xFFF8FAFC),
                  borderRadius: BorderRadius.circular(12),
                  border: Border.all(
                    color: isDark
                        ? AppColors.darkBorder
                        : const Color(0xFFE2E8F0),
                  ),
                ),
                child: Row(
                  mainAxisAlignment: MainAxisAlignment.spaceBetween,
                  children: [
                    Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          'اسم الموظف: $employeeName',
                          style: const TextStyle(
                            fontWeight: FontWeight.bold,
                            fontSize: 12,
                          ),
                        ),
                        const SizedBox(height: 4),
                        Text(
                          'الوظيفة: $jobTitle • كود: $employeeCode',
                          style: const TextStyle(
                            fontSize: 11,
                            color: Colors.grey,
                          ),
                        ),
                      ],
                    ),
                    Text(
                      'دورة: ${slip.month}',
                      style: const TextStyle(
                        fontWeight: FontWeight.bold,
                        fontSize: 12,
                        color: AppColors.primary,
                      ),
                    ),
                  ],
                ),
              ),
              const SizedBox(height: 14),

              // جدول الاستحقاقات والاستقطاعات
              Table(
                border: TableBorder.all(
                  color: isDark
                      ? AppColors.darkBorder
                      : const Color(0xFFE2E8F0),
                  width: 1,
                  borderRadius: BorderRadius.circular(8),
                ),
                children: [
                  TableRow(
                    decoration: BoxDecoration(
                      color: isDark
                          ? Colors.black.withValues(alpha: 0.2)
                          : const Color(0xFFF1F5F9),
                    ),
                    children: const [
                      Padding(
                        padding: EdgeInsets.all(8),
                        child: Text(
                          'بند الاستحقاق',
                          style: TextStyle(
                            fontWeight: FontWeight.bold,
                            fontSize: 11,
                          ),
                        ),
                      ),
                      Padding(
                        padding: EdgeInsets.all(8),
                        child: Text(
                          'القيمة (ج.م)',
                          textAlign: TextAlign.center,
                          style: TextStyle(
                            fontWeight: FontWeight.bold,
                            fontSize: 11,
                          ),
                        ),
                      ),
                    ],
                  ),
                  TableRow(
                    children: [
                      Padding(
                        padding: const EdgeInsets.all(8),
                        child: Text(
                          (slip.wageMode == 'fixed_salary' || slip.wageMode == 'mixed')
                              ? 'الراتب الأساسي (${slip.accomplishedWorkDaysCount} يوم × ${slip.dailyRate.toStringAsFixed(1)} ج.م)'
                              : 'أجر الساعات الفعلية (${slip.workedHours} س × ${slip.hourlyRate.toStringAsFixed(1)} ج.م)',
                          style: const TextStyle(fontSize: 11),
                        ),
                      ),
                      Padding(
                        padding: const EdgeInsets.all(8),
                        child: Text(
                          '+${slip.baseSalary.toStringAsFixed(2)} ج.م',
                          textAlign: TextAlign.center,
                          style: const TextStyle(
                            fontWeight: FontWeight.bold,
                            fontSize: 11,
                            color: AppColors.primary,
                          ),
                        ),
                      ),
                    ],
                  ),
                  TableRow(
                    children: [
                      const Padding(
                        padding: EdgeInsets.all(8),
                        child: Text(
                          'البدلات والمكافآت المعتمدة',
                          style: TextStyle(fontSize: 11),
                        ),
                      ),
                      Padding(
                        padding: const EdgeInsets.all(8),
                        child: Text(
                          '+${slip.allowances.toStringAsFixed(2)}',
                          textAlign: TextAlign.center,
                          style: const TextStyle(
                            fontWeight: FontWeight.bold,
                            fontSize: 11,
                            color: AppColors.primary,
                          ),
                        ),
                      ),
                    ],
                  ),
                  TableRow(
                    children: [
                      const Padding(
                        padding: EdgeInsets.all(8),
                        child: Text(
                          'استقطاعات وأقساط السلف',
                          style: TextStyle(fontSize: 11),
                        ),
                      ),
                      Padding(
                        padding: const EdgeInsets.all(8),
                        child: Text(
                          '-${slip.advances.toStringAsFixed(2)}',
                          textAlign: TextAlign.center,
                          style: const TextStyle(
                            fontWeight: FontWeight.bold,
                            fontSize: 11,
                            color: AppColors.danger,
                          ),
                        ),
                      ),
                    ],
                  ),
                  TableRow(
                    children: [
                      const Padding(
                        padding: EdgeInsets.all(8),
                        child: Text(
                          'جزاءات وخصومات الدورة',
                          style: TextStyle(fontSize: 11),
                        ),
                      ),
                      Padding(
                        padding: const EdgeInsets.all(8),
                        child: Text(
                          '-${slip.penalties.toStringAsFixed(2)}',
                          textAlign: TextAlign.center,
                          style: const TextStyle(
                            fontWeight: FontWeight.bold,
                            fontSize: 11,
                            color: AppColors.danger,
                          ),
                        ),
                      ),
                    ],
                  ),
                ],
              ),
              const SizedBox(height: 14),

              // صافي الراتب المستحق
              Container(
                padding: const EdgeInsets.all(12),
                decoration: BoxDecoration(
                  color: AppColors.primary.withValues(
                    alpha: isDark ? 0.2 : 0.1,
                  ),
                  borderRadius: BorderRadius.circular(12),
                  border: Border.all(
                    color: AppColors.primary.withValues(alpha: 0.3),
                  ),
                ),
                child: Row(
                  mainAxisAlignment: MainAxisAlignment.spaceBetween,
                  children: [
                    const Text(
                      'صافي الأجر المستحق النهائي:',
                      style: TextStyle(
                        fontWeight: FontWeight.bold,
                        fontSize: 13,
                        color: AppColors.primary,
                      ),
                    ),
                    Text(
                      '${slip.netSalary.toStringAsFixed(2)} ج.م',
                      style: const TextStyle(
                        fontWeight: FontWeight.w900,
                        fontSize: 18,
                        color: AppColors.primary,
                      ),
                    ),
                  ],
                ),
              ),
              const SizedBox(height: 18),

              // أزرار الحفظ في التخزين والمشاركة والطباعة
              Column(
                children: [
                  SizedBox(
                    width: double.infinity,
                    child: ElevatedButton.icon(
                      style: ElevatedButton.styleFrom(
                        backgroundColor: AppColors.primary,
                        foregroundColor: Colors.white,
                        shape: RoundedRectangleBorder(
                          borderRadius: BorderRadius.circular(12),
                        ),
                        padding: const EdgeInsets.symmetric(vertical: 13),
                      ),
                      icon: const Icon(
                        Icons.download_for_offline_rounded,
                        size: 20,
                      ),
                      label: const Text(
                        'حفظ كشف الراتب في وحدة التخزين (Downloads)',
                        style: TextStyle(
                          fontSize: 13,
                          fontWeight: FontWeight.bold,
                        ),
                      ),
                      onPressed: () async {
                        Navigator.pop(ctx);
                        if (user != null) {
                          final path =
                              await AttendancePdfService.savePdfToStorage(
                                user: user,
                                records: records,
                                salarySlip: slip,
                                month: slip.month,
                                loans: loans,
                                penalties: penalties,
                                adjustments: adjustments,
                                orgSettings: orgSettings,
                              );
                          if (mounted && path != null) {
                            ScaffoldMessenger.of(context).showSnackBar(
                              SnackBar(
                                content: Text(
                                  '✅ تم حفظ كشف الراتب بنجاح وإرسال إشعار للنظام:\n$path',
                                ),
                                backgroundColor: AppColors.primary,
                                duration: const Duration(seconds: 4),
                              ),
                            );
                          }
                        }
                      },
                    ),
                  ),
                  const SizedBox(height: 10),
                  Row(
                    children: [
                      Expanded(
                        child: OutlinedButton.icon(
                          style: OutlinedButton.styleFrom(
                            shape: RoundedRectangleBorder(
                              borderRadius: BorderRadius.circular(12),
                            ),
                            padding: const EdgeInsets.symmetric(vertical: 12),
                          ),
                          icon: const Icon(Icons.share_rounded, size: 18),
                          label: const Text(
                            'مشاركة PDF',
                            style: TextStyle(
                              fontSize: 12,
                              fontWeight: FontWeight.bold,
                            ),
                          ),
                          onPressed: () {
                            Navigator.pop(ctx);
                            if (user != null) {
                              AttendancePdfService.sharePdf(
                                user: user,
                                records: records,
                                salarySlip: slip,
                                month: slip.month,
                                loans: loans,
                                penalties: penalties,
                                adjustments: adjustments,
                                orgSettings: orgSettings,
                              );
                            }
                          },
                        ),
                      ),
                      const SizedBox(width: 10),
                      Expanded(
                        child: OutlinedButton.icon(
                          style: OutlinedButton.styleFrom(
                            shape: RoundedRectangleBorder(
                              borderRadius: BorderRadius.circular(12),
                            ),
                            padding: const EdgeInsets.symmetric(vertical: 12),
                          ),
                          icon: const Icon(Icons.print_rounded, size: 18),
                          label: const Text(
                            'معاينة وطباعة',
                            style: TextStyle(
                              fontSize: 12,
                              fontWeight: FontWeight.bold,
                            ),
                          ),
                          onPressed: () {
                            Navigator.pop(ctx);
                            if (user != null) {
                              AttendancePdfService.printOrExportPdf(
                                user: user,
                                records: records,
                                salarySlip: slip,
                                month: slip.month,
                                loans: loans,
                                penalties: penalties,
                                adjustments: adjustments,
                                orgSettings: orgSettings,
                              );
                            }
                          },
                        ),
                      ),
                    ],
                  ),
                ],
              ),
            ],
          ),
        );
      },
    );
  }

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final empDataState = ref.watch(employeeDataProvider);
    final snapshot = empDataState.snapshot;
    final user = snapshot?.user ?? ref.watch(authProvider).user;
    if (!resolveLivePermissions(ref, fallbackUser: user).canViewSalary) {
      return const AccessDeniedScaffold(screenTitle: 'كشف الراتب ومسير الأجور');
    }
    final orgSettings = snapshot?.orgSettings;

    final availableCycles = PeriodCycleService.getAvailableCycles(orgSettings);
    final activePayrollMonth = PeriodCycleService.getActivePayrollMonth(
      orgSettings,
    );
    final String? snapAuthMonth = snapshot?.authoritativePayrollMonth ??
        snapshot?.authoritativePayrollSummary?['month']?.toString();
    final String defaultPayrollMonth =
        (snapAuthMonth != null && snapAuthMonth.trim().isNotEmpty)
            ? snapAuthMonth.trim()
            : activePayrollMonth;

    if (!_hasManualMonthSelection) {
      if (_selectedMonth.isEmpty ||
          (snapshot != null && _selectedMonth != defaultPayrollMonth)) {
        _selectedMonth = defaultPayrollMonth;
      }
    } else if (_selectedMonth.isEmpty) {
      _selectedMonth = defaultPayrollMonth;
    }

    final cycleRange = PeriodCycleService.getCycleDateRange(
      _selectedMonth,
      orgSettings,
    );

    // 1. حساب الساعات الفعلية من سجلات البصمات الخاصة بالدورة المحاسبية المعتمدة حصراً
    final allAttendanceRecords = snapshot?.attendanceRecords ?? [];
    final monthAttendanceRecords = allAttendanceRecords.where((r) {
      return cycleRange.containsDateStr(r.date);
    }).toList();

    // 2. احتساب البدلات والمكافآت المعتمدة للدورة المحاسبية
    final fixedAllowances =
        (user?.managementAllowance ?? 0.0) +
        (user?.transportAllowance ?? 0.0) +
        (user?.extraAllowance ?? 0.0) +
        (user?.fixedAllowances ?? 0.0);

    final adjustmentsList = PayrollCalculationService.deduplicateAdjustments(
      snapshot?.adjustments ?? const [],
    );
    final cycleAdjustments = adjustmentsList.where((a) {
      final dateStr = a['date']?.toString() ?? a['createdAt']?.toString() ?? '';
      final isCycle =
          cycleRange.containsDateStr(dateStr) || a['month'] == _selectedMonth;
      final type = a['type']?.toString().toLowerCase() ?? '';
      final subType = a['subType']?.toString().toLowerCase() ?? '';
      return isCycle &&
          (type == 'bonus' ||
              subType == 'bonus' ||
              type == 'reward' ||
              type == 'allowance' ||
              type == 'incentive');
    }).toList();
    final cycleBonuses = cycleAdjustments.fold<double>(0.0, (acc, a) {
      final amt = double.tryParse(a['amount']?.toString() ?? '0') ?? 0.0;
      return acc + amt;
    });
    final totalAllowances = fixedAllowances + cycleBonuses;

    // 3. إجمالي الجزاءات الموقعة في نطاق دورة الشهر المختار حصراً (بدون تكرار أو Grace صفري)
    final allPenalties = PayrollCalculationService.deduplicateAndNormalizePenalties(
      snapshot?.penalties ?? const [],
      financialOnly: true,
    );
    final monthPenalties = allPenalties.where((p) {
      final dateStr = p['date']?.toString() ?? p['createdAt']?.toString() ?? '';
      return cycleRange.containsDateStr(dateStr) || dateStr.isEmpty;
    }).toList();
    final totalPenalties = monthPenalties.fold<double>(0.0, (acc, p) {
      final amt =
          double.tryParse(
            p['amount']?.toString() ??
                p['penaltyAmount']?.toString() ??
                p['financialAmount']?.toString() ??
                '0',
          ) ??
          0.0;
      return acc + amt;
    });

    // 4. استقطاعات أقساط السلف النشطة المعتمدة للدورة المحاسبية المختارة
    final allLoans = snapshot?.loans ?? [];
    final activeLoans = allLoans.where((l) {
      if (l.status == RequestStatus.rejected ||
          l.status == RequestStatus.cancelled) {
        return false;
      }
      if (l.remainingAmount <= 0 && l.amount > 0) return false;
      final sMonth =
          l.startMonth ??
          PeriodCycleService.getPayrollMonthForDate(
            l.createdAt.toIso8601String(),
            orgSettings,
          );
      final diff = PeriodCycleService.getMonthDiff(sMonth, _selectedMonth);
      if (l.installmentsCount > 1) {
        return diff >= 0 && diff < l.installmentsCount;
      } else {
        return diff == 0 || sMonth == _selectedMonth;
      }
    }).toList();

    final totalAdvances = activeLoans.fold<double>(0.0, (acc, l) {
      final ded = l.monthlyDeduction > 0
          ? l.monthlyDeduction
          : (l.installmentsCount > 0
                ? l.amount / l.installmentsCount
                : l.amount);
      final actualDed = (l.remainingAmount > 0 && l.remainingAmount < ded)
          ? l.remainingAmount
          : ded;
      return acc + actualDed;
    });

    // 5. 🏛️ تفضيل الملخص السلطوي المعتمد من السيرفر للدورة المختارة مع fallback آمن للمحرك المحلي
    final Map<String, dynamic>? authSummary =
        (snapshot?.authoritativePayrollSummary != null &&
                snapAuthMonth == _selectedMonth)
            ? snapshot!.authoritativePayrollSummary
            : _cycleSummaryCache[_selectedMonth];

    if (authSummary == null &&
        user != null &&
        user.code.trim().isNotEmpty &&
        (snapshot?.isLiveOnline == true || _hasManualMonthSelection) &&
        !empDataState.isLoading &&
        !_isFetchingCycleSummary &&
        !_attemptedCycleSummaryMonths.contains(_selectedMonth)) {
      final targetMonth = _selectedMonth;
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (!mounted) return;
        if (_selectedMonth == targetMonth &&
            !_isFetchingCycleSummary &&
            !_attemptedCycleSummaryMonths.contains(targetMonth)) {
          _loadCycleSummaryIfNeeded(targetMonth, user, snapshot);
        }
      });
    }

    final CalculatedPayrollResult payrollCalc = authSummary != null
        ? PayrollCalculationService.fromAuthoritativeSummary(authSummary, user)
        : PayrollCalculationService.computePayroll(
            user: user,
            records: monthAttendanceRecords,
            penalties: monthPenalties,
            loans: activeLoans.map((l) => l.toJson()).toList(),
            adjustments: cycleAdjustments,
          );

    final bool isFixedMode =
        payrollCalc.wageMode == 'fixed_salary' ||
        payrollCalc.wageMode == 'mixed';
    final totalWorkedHours = payrollCalc.totalPayableHours;
    final baseEarnings = payrollCalc.totalBaseEarnings;
    final effectiveAllowances = authSummary != null
        ? double.parse(
            (payrollCalc.totalAllowances + payrollCalc.totalBonuses)
                .toStringAsFixed(2),
          )
        : totalAllowances;
    final effectiveBonuses = authSummary != null
        ? payrollCalc.totalBonuses
        : cycleBonuses;
    final effectivePenalties = authSummary != null
        ? payrollCalc.totalPenalties
        : totalPenalties;
    final effectiveAdvances = authSummary != null
        ? payrollCalc.totalAdvances
        : totalAdvances;
    final grossSalary = authSummary != null
        ? payrollCalc.grossSalary
        : double.parse(
            (baseEarnings + totalAllowances).toStringAsFixed(2),
          );
    final netSalary = authSummary != null
        ? payrollCalc.netSalary
        : double.parse(
            (grossSalary - totalPenalties - totalAdvances).toStringAsFixed(2),
          );

    // توزيع الساعات والمستحقات حسب الفروع المصرح بها وفق حسابات المحرك المعتمد
    final branchShares = payrollCalc.branchRates.map((br) {
      return BranchSalaryShare(
        branchId: br.branchId,
        branchName: br.branchName,
        workedHours: br.regularHours,
        shareAmount: br.baseEarnings,
      );
    }).toList();

    final primaryHourlyRate = payrollCalc.branchRates.isNotEmpty
        ? payrollCalc.branchRates.first.hourlyRate
        : (authSummary != null
            ? (double.tryParse(authSummary['hourlyRate']?.toString() ?? '') ??
                25.0)
            : 25.0);

    final realSlip = SalarySlipModel(
      id: 'sal-$_selectedMonth',
      employeeId: user?.id ?? '',
      month: _selectedMonth,
      baseSalary: baseEarnings,
      overtimeEarnings: payrollCalc.totalOvertimeEarnings,
      approvedOvertimeHours: payrollCalc.totalApprovedOvertimeHours,
      pendingOvertimeHours: payrollCalc.totalPendingOvertimeHours,
      rejectedOvertimeHours: payrollCalc.totalRejectedOvertimeHours,
      hourlyRate: primaryHourlyRate,
      workedHours: totalWorkedHours,
      targetHours: 208.0,
      allowances: effectiveAllowances,
      bonuses: effectiveBonuses,
      penalties: effectivePenalties,
      advances: effectiveAdvances,
      monthlyCashLoans: payrollCalc.loanBreakdown.monthlyCashTotal,
      installmentCashLoans: payrollCalc.loanBreakdown.installmentCashTotal,
      creditMedicineLoans: payrollCalc.loanBreakdown.creditMedicineTotal,
      latenessDeductions: payrollCalc.totalLatenessDeductions,
      adminPenalties: payrollCalc.totalAdminPenalties,
      absenceDays: payrollCalc.totalAbsenceDays,
      netSalary: netSalary,
      isPaid: false,
      branchShares: branchShares,
      wageMode: payrollCalc.wageMode,
      fixedLogicType: payrollCalc.fixedLogicType,
      dailyRate: payrollCalc.dailyRate,
      unpaidLeaveDeduction: payrollCalc.unpaidLeaveDeduction,
      absenceDeduction: payrollCalc.absenceDeduction,
      fixedHoursDeficitDeduction: payrollCalc.fixedHoursDeficitDeduction,
      fixedStrictTimeDeduction: payrollCalc.fixedStrictTimeDeduction,
      tieredLateDeduction: payrollCalc.tieredLateDeduction,
      hoursDeficitDaysCount: payrollCalc.hoursDeficitDaysCount,
      deficitMessage: payrollCalc.deficitMessage,
      accomplishedWorkDaysCount: payrollCalc.accomplishedWorkDaysCount,
    );

    final rawShiftsMaps = (snapshot?.allShifts ?? [])
        .whereType<Map>()
        .map((e) => Map<String, dynamic>.from(e))
        .toList();
    final allLoansJson = allLoans.map((l) => l.toJson()).toList();
    final cycleSecondments = snapshot?.secondments ?? [];

    void openOfficialPdfPreview() {
      if (user == null) return;
      Navigator.push(
        context,
        MaterialPageRoute(
          builder: (_) => PayslipPdfPreviewScreen(
            user: user,
            records: monthAttendanceRecords,
            salarySlip: realSlip,
            month: _selectedMonth,
            rawShifts: rawShiftsMaps,
            loans: allLoansJson,
            penalties: monthPenalties.map((p) => Map<String, dynamic>.from(p)).toList(),
            adjustments: cycleAdjustments,
            secondments: cycleSecondments,
            orgSettings: orgSettings,
          ),
        ),
      );
    }

    return Scaffold(
      appBar: AppBar(
        title: Text(
          'كشف الراتب ومسير الأجور',
          style: TextStyle(
            fontWeight: FontWeight.bold,
            fontSize: 16,
            color: isDark ? Colors.white : const Color(0xFF0F172A),
          ),
        ),
        actions: [
          if (resolveLivePermissions(ref, fallbackUser: user).canExportExcel)
            IconButton(
              icon: const Icon(Icons.download_for_offline_rounded),
              tooltip: 'حفظ كشف الراتب في التخزين (Downloads)',
              onPressed: () async {
                if (user != null) {
                  final path = await AttendancePdfService.savePdfToStorage(
                    user: user,
                    records: monthAttendanceRecords,
                    salarySlip: realSlip,
                    month: _selectedMonth,
                    rawShifts: rawShiftsMaps,
                    loans: allLoansJson,
                    penalties: monthPenalties.map((p) => Map<String, dynamic>.from(p)).toList(),
                    adjustments: cycleAdjustments,
                    secondments: cycleSecondments,
                    orgSettings: orgSettings,
                  );
                  if (context.mounted && path != null) {
                    ScaffoldMessenger.of(context).showSnackBar(
                      SnackBar(
                        content: Text(
                          '✅ تم حفظ كشف الراتب بنجاح وإرسال إشعار للنظام:\n$path',
                        ),
                        backgroundColor: AppColors.primary,
                        duration: const Duration(seconds: 4),
                      ),
                    );
                  }
                }
              },
            ),
          if (resolveLivePermissions(ref, fallbackUser: user).canExportExcel)
            IconButton(
              icon: const Icon(Icons.picture_as_pdf_rounded),
              tooltip: 'معاينة وطباعة كشف المرتب الرسمي PDF (A4)',
              onPressed: openOfficialPdfPreview,
            ),
          IconButton(
            icon: const Icon(Icons.receipt_long_rounded),
            tooltip: 'معاينة المسير المعتمد',
            onPressed: () {
              _showOfficialPayslipSheet(
                slip: realSlip,
                user: user,
                records: monthAttendanceRecords,
                loans: activeLoans.map((l) => l.toJson()).toList(),
                penalties: monthPenalties.map((p) => Map<String, dynamic>.from(p)).toList(),
                adjustments: cycleAdjustments,
                orgSettings: orgSettings,
              );
            },
          ),
          IconButton(
            icon: const Icon(Icons.refresh_rounded),
            tooltip: 'تحديث البيانات',
            onPressed: () {
              _cycleSummaryCache.clear();
              _attemptedCycleSummaryMonths.clear();
              ref.read(employeeDataProvider.notifier).refresh();
              _loadCycleSummaryIfNeeded(_selectedMonth, user, snapshot);
            },
          ),
        ],
      ),
      body: SingleChildScrollView(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            // محدد فترة الاحتساب
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
              decoration: BoxDecoration(
                color:
                    Theme.of(context).cardTheme.color ??
                    (isDark ? AppColors.darkSurface : Colors.white),
                borderRadius: BorderRadius.circular(16),
                border: Border.all(
                  color: isDark
                      ? AppColors.darkBorder
                      : const Color(0xFFE2E8F0),
                  width: 1.2,
                ),
              ),
              child: Row(
                children: [
                  const Icon(
                    Icons.calendar_today,
                    color: AppColors.primary,
                    size: 20,
                  ),
                  const SizedBox(width: 10),
                  Flexible(
                    child: Text(
                      'الفترة المعتمدة:',
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(
                        fontSize: 12,
                        fontWeight: FontWeight.bold,
                        color: isDark ? Colors.white : const Color(0xFF0F172A),
                      ),
                    ),
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: DropdownButton<String>(
                      value:
                          availableCycles.any(
                            (c) => c.cycleMonth == _selectedMonth,
                          )
                          ? _selectedMonth
                          : (availableCycles.isNotEmpty
                                ? availableCycles.first.cycleMonth
                                : activePayrollMonth),
                      isExpanded: true,
                      dropdownColor: isDark
                          ? AppColors.darkSurface
                          : Colors.white,
                      underline: const SizedBox(),
                      items: availableCycles.map((c) {
                        final isCur = c.cycleMonth == activePayrollMonth;
                        return DropdownMenuItem(
                          value: c.cycleMonth,
                          child: Text(
                            '${c.label} ${isCur ? "★" : ""}',
                            style: TextStyle(
                              fontSize: 12,
                              fontWeight: isCur
                                  ? FontWeight.bold
                                  : FontWeight.normal,
                              color: isCur
                                  ? AppColors.primary
                                  : (isDark
                                        ? Colors.white
                                        : const Color(0xFF0F172A)),
                            ),
                            overflow: TextOverflow.ellipsis,
                          ),
                        );
                      }).toList(),
                      onChanged: (val) {
                        if (val != null) {
                          setState(() {
                            _hasManualMonthSelection = true;
                            _selectedMonth = val;
                            _attemptedCycleSummaryMonths.remove(val);
                          });
                          _loadCycleSummaryIfNeeded(val, user, snapshot);
                        }
                      },
                    ),
                  ),
                ],
              ),
            ),
            const SizedBox(height: 16),
            if (_isFetchingCycleSummary)
              const Padding(
                padding: EdgeInsets.only(bottom: 12),
                child: LinearProgressIndicator(minHeight: 2),
              ),

            // لافتة نظام الاحتساب المعتمد (ثابت أساسي أو بالساعة)
            Container(
              padding: const EdgeInsets.all(14),
              decoration: BoxDecoration(
                color: (isFixedMode ? AppColors.primary : AppColors.eveningShift)
                    .withValues(alpha: isDark ? 0.14 : 0.08),
                borderRadius: BorderRadius.circular(16),
                border: Border.all(
                  color: (isFixedMode ? AppColors.primary : AppColors.eveningShift)
                      .withValues(alpha: 0.35),
                ),
              ),
              child: Row(
                children: [
                  Icon(
                    isFixedMode
                        ? Icons.workspace_premium_rounded
                        : Icons.access_time_filled,
                    color: isFixedMode ? AppColors.primary : AppColors.eveningShift,
                    size: 22,
                  ),
                  const SizedBox(width: 10),
                  Expanded(
                    child: Text(
                      isFixedMode
                          ? '${_fixedLogicBadgeLabel(payrollCalc.wageMode, payrollCalc.fixedLogicType)}\n'
                              'الأيام المحتسبة: ${payrollCalc.accomplishedWorkDaysCount} يوم • '
                              'أجر اليوم: ${payrollCalc.dailyRate.toStringAsFixed(2)} ج.م'
                              '${authSummary != null ? " • معتمد من السيرفر" : ""}'
                          : 'نظام العمل باحتساب ساعات الحضور الفعلية\nيتم احتساب الراتب والمستحقات والخصومات وفقاً لسجلات البصمات ومسيرات السيرفر المعتمدة.',
                      style: TextStyle(
                        fontSize: 11.5,
                        height: 1.45,
                        color: isDark
                            ? Colors.white70
                            : const Color(0xFF334155),
                      ),
                    ),
                  ),
                ],
              ),
            ),
            if (isFixedMode &&
                (payrollCalc.deficitMessage != null ||
                    payrollCalc.hoursDeficitDaysCount > 0)) ...[
              const SizedBox(height: 12),
              Container(
                padding: const EdgeInsets.all(12),
                decoration: BoxDecoration(
                  color: AppColors.danger.withValues(alpha: isDark ? 0.16 : 0.08),
                  borderRadius: BorderRadius.circular(14),
                  border: Border.all(
                    color: AppColors.danger.withValues(alpha: 0.45),
                  ),
                ),
                child: Row(
                  children: [
                    const Icon(
                      Icons.warning_amber_rounded,
                      color: AppColors.danger,
                      size: 22,
                    ),
                    const SizedBox(width: 10),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            payrollCalc.deficitMessage ??
                                'لم يتم قضاء عدد الساعات المعتمدة لك',
                            style: const TextStyle(
                              fontSize: 12.5,
                              fontWeight: FontWeight.bold,
                              color: AppColors.danger,
                            ),
                          ),
                          const SizedBox(height: 2),
                          Text(
                            'عدد الأيام المرفوضة: ${payrollCalc.hoursDeficitDaysCount} يوم • إجمالي الخصم: -${payrollCalc.fixedHoursDeficitDeduction.toStringAsFixed(2)} ج.م',
                            style: TextStyle(
                              fontSize: 11,
                              color: isDark
                                  ? Colors.white70
                                  : const Color(0xFF7F1D1D),
                            ),
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
              ),
            ],
            const SizedBox(height: 16),

            // شبكة ملخص المستحقات والخصومات المعتمدة
            Row(
              children: [
                Expanded(
                  child: _buildMetricTile(
                    context,
                    isFixedMode ? 'الراتب الأساسي المستحق' : 'إجمالي ساعات العمل',
                    isFixedMode
                        ? '${baseEarnings.toStringAsFixed(2)} ج.م'
                        : '${realSlip.workedHours.toStringAsFixed(1)} ساعة',
                    isFixedMode
                        ? '${payrollCalc.accomplishedWorkDaysCount} يوم × ${payrollCalc.dailyRate.toStringAsFixed(2)} ج.م'
                        : 'من أصل 208 ساعة',
                    AppColors.primary,
                  ),
                ),
                const SizedBox(width: 8),
                Expanded(
                  child: _buildMetricTile(
                    context,
                    isFixedMode ? 'أجر الساعة / الإضافي' : 'سعر الساعة التقديري',
                    isFixedMode && payrollCalc.totalOvertimeEarnings > 0
                        ? '+${payrollCalc.totalOvertimeEarnings.toStringAsFixed(2)} ج.م'
                        : '${realSlip.hourlyRate.toStringAsFixed(2)} ج.م/س',
                    isFixedMode && payrollCalc.totalOvertimeEarnings > 0
                        ? '${payrollCalc.totalApprovedOvertimeHours.toStringAsFixed(1)} س × ${realSlip.hourlyRate.toStringAsFixed(2)} ج.م'
                        : 'الراتب الشامل',
                    AppColors.accentCyan,
                  ),
                ),
              ],
            ),
            if (isFixedMode &&
                (payrollCalc.unpaidLeaveDeduction > 0 ||
                    payrollCalc.absenceDeduction > 0 ||
                    payrollCalc.fixedHoursDeficitDeduction > 0 ||
                    payrollCalc.fixedStrictTimeDeduction > 0 ||
                    payrollCalc.tieredLateDeduction > 0)) ...[
              const SizedBox(height: 8),
              Container(
                width: double.infinity,
                padding: const EdgeInsets.all(12),
                decoration: BoxDecoration(
                  color: isDark ? AppColors.darkSurface : const Color(0xFFFEF2F2),
                  borderRadius: BorderRadius.circular(14),
                  border: Border.all(
                    color: AppColors.danger.withValues(alpha: 0.25),
                  ),
                ),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    const Text(
                      'تفاصيل استقطاعات الراتب الثابت',
                      style: TextStyle(
                        fontSize: 12,
                        fontWeight: FontWeight.bold,
                        color: AppColors.danger,
                      ),
                    ),
                    const SizedBox(height: 6),
                    if (payrollCalc.unpaidLeaveDeduction > 0)
                      Text(
                        '• خصم إجازات بدون أجر: -${payrollCalc.unpaidLeaveDeduction.toStringAsFixed(2)} ج.م',
                        style: const TextStyle(fontSize: 11),
                      ),
                    if (payrollCalc.absenceDeduction > 0)
                      Text(
                        '• خصم أيام الغياب: -${payrollCalc.absenceDeduction.toStringAsFixed(2)} ج.م',
                        style: const TextStyle(fontSize: 11),
                      ),
                    if (payrollCalc.fixedHoursDeficitDeduction > 0)
                      Text(
                        '• خصم نقص ساعات اليوم (${payrollCalc.hoursDeficitDaysCount} يوم): -${payrollCalc.fixedHoursDeficitDeduction.toStringAsFixed(2)} ج.م',
                        style: const TextStyle(fontSize: 11),
                      ),
                    if (payrollCalc.fixedStrictTimeDeduction > 0)
                      Text(
                        '• خصم التأخير والخروج المبكر: -${payrollCalc.fixedStrictTimeDeduction.toStringAsFixed(2)} ج.م',
                        style: const TextStyle(fontSize: 11),
                      ),
                    if (payrollCalc.tieredLateDeduction > 0)
                      Text(
                        '• خصم لائحة التأخيرات: -${payrollCalc.tieredLateDeduction.toStringAsFixed(2)} ج.م',
                        style: const TextStyle(fontSize: 11),
                      ),
                  ],
                ),
              ),
            ],
            const SizedBox(height: 8),
            Row(
              children: [
                Expanded(
                  child: _buildMetricTile(
                    context,
                    'إجمالي البدلات والمكافآت',
                    '+${realSlip.allowances.toStringAsFixed(2)} ج.م',
                    'إدارة وانتقال وحوافز',
                    AppColors.primaryDark,
                  ),
                ),
                const SizedBox(width: 8),
                Expanded(
                  child: _buildMetricTile(
                    context,
                    'أقساط السلف الجارية',
                    '-${realSlip.advances.toStringAsFixed(2)} ج.م',
                    activeLoans.isNotEmpty
                        ? '${activeLoans.length} سلفة مستحقة'
                        : 'لا توجد سلف',
                    AppColors.warning,
                  ),
                ),
              ],
            ),
            const SizedBox(height: 8),
            Row(
              children: [
                Expanded(
                  child: _buildMetricTile(
                    context,
                    'جزاءات وخصومات الدورة',
                    '-${realSlip.penalties.toStringAsFixed(2)} ج.م',
                    '${monthPenalties.length} مخالفات مسجلة',
                    AppColors.danger,
                  ),
                ),
                const SizedBox(width: 8),
                Expanded(
                  child: _buildMetricTile(
                    context,
                    'إجمالي الاستحقاق الشامل',
                    '${grossSalary.toStringAsFixed(2)} ج.م',
                    'ساعات عمل + بدلات',
                    AppColors.primary,
                  ),
                ),
              ],
            ),
            const SizedBox(height: 14),

            // بطاقة صافي الصرف الكبرى
            Container(
              padding: const EdgeInsets.all(18),
              decoration: BoxDecoration(
                gradient: LinearGradient(
                  colors: [
                    (realSlip.netSalary >= 0
                            ? AppColors.primary
                            : AppColors.danger)
                        .withValues(alpha: isDark ? 0.2 : 0.1),
                    isDark ? AppColors.darkSurface : Colors.white,
                  ],
                  begin: Alignment.topRight,
                  end: Alignment.bottomLeft,
                ),
                borderRadius: BorderRadius.circular(20),
                border: Border.all(
                  color:
                      (realSlip.netSalary >= 0
                              ? AppColors.primary
                              : AppColors.danger)
                          .withValues(alpha: 0.4),
                  width: 1.2,
                ),
                boxShadow: isDark
                    ? null
                    : [
                        BoxShadow(
                          color:
                              (realSlip.netSalary >= 0
                                      ? AppColors.primary
                                      : AppColors.danger)
                                  .withValues(alpha: 0.05),
                          blurRadius: 10,
                          offset: const Offset(0, 4),
                        ),
                      ],
              ),
              child: Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: [
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          'صافي الصرف الفعلي المعتمد',
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(
                            fontSize: 13,
                            fontWeight: FontWeight.bold,
                            color: isDark
                                ? Colors.white70
                                : const Color(0xFF0F172A),
                          ),
                        ),
                        const SizedBox(height: 4),
                        Text(
                          cycleRange.label,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(
                            fontSize: 11,
                            color: isDark ? Colors.grey : const Color(0xFF64748B),
                          ),
                        ),
                      ],
                    ),
                  ),
                  const SizedBox(width: 8),
                  Flexible(
                    child: FittedBox(
                      fit: BoxFit.scaleDown,
                      alignment: AlignmentDirectional.centerEnd,
                      child: Text(
                        '${realSlip.netSalary.toStringAsFixed(2)} ج.م',
                        maxLines: 1,
                        style: TextStyle(
                          fontSize: 20,
                          fontWeight: FontWeight.w900,
                          color: realSlip.netSalary >= 0
                              ? AppColors.primary
                              : AppColors.danger,
                        ),
                      ),
                    ),
                  ),
                ],
              ),
            ),
            const SizedBox(height: 14),

            // زر إصدار وطباعة كشف البصمة والراتب PDF
            SizedBox(
              width: double.infinity,
              height: 50,
              child: ElevatedButton.icon(
                onPressed: () {
                  if (user != null) {
                    AttendancePdfService.printOrExportPdf(
                      user: user,
                      records: monthAttendanceRecords,
                      salarySlip: realSlip,
                      month: _selectedMonth,
                      loans: activeLoans.map((l) => l.toJson()).toList(),
                      penalties: monthPenalties.map((p) => Map<String, dynamic>.from(p)).toList(),
                      adjustments: cycleAdjustments,
                      orgSettings: orgSettings,
                    );
                  }
                },
                style: ElevatedButton.styleFrom(
                  backgroundColor: AppColors.primary,
                  foregroundColor: Colors.white,
                  shape: RoundedRectangleBorder(
                    borderRadius: BorderRadius.circular(14),
                  ),
                  elevation: 2,
                ),
                icon: const Icon(Icons.picture_as_pdf_rounded, size: 20),
                label: const Text(
                  'إصدار وطباعة كشف البصمة والراتب PDF',
                  style: TextStyle(fontWeight: FontWeight.bold, fontSize: 13.5),
                ),
              ),
            ),
            const SizedBox(height: 20),

            // تفاصيل البدلات والمكافآت المعتمدة للدورة
            _buildAllowancesSection(
              context,
              user: user,
              cycleAdjustments: cycleAdjustments,
              fixedAllowances: fixedAllowances,
              cycleBonuses: cycleBonuses,
              totalAllowances: totalAllowances,
              isDark: isDark,
            ),
            const SizedBox(height: 14),

            // تفاصيل أقساط السلف الجارية
            _buildLoansSection(
              context,
              activeLoans: activeLoans,
              selectedMonth: _selectedMonth,
              totalAdvances: totalAdvances,
              isDark: isDark,
            ),
            const SizedBox(height: 14),

            // تفاصيل جزاءات وخصومات الدورة حصراً
            _buildPenaltiesSection(
              context,
              monthPenalties: monthPenalties,
              totalPenalties: totalPenalties,
              cycleRange: cycleRange,
              isDark: isDark,
            ),
            const SizedBox(height: 16),

            // جدول تفصيل الاستحقاق حسب الفروع
            if (realSlip.branchShares.isNotEmpty) ...[
              Text(
                'توزيع ساعات العمل والمستحقات حسب الفروع المصرح بها',
                style: TextStyle(
                  fontSize: 13,
                  fontWeight: FontWeight.bold,
                  color: isDark ? Colors.white : const Color(0xFF0F172A),
                ),
              ),
              const SizedBox(height: 10),
              ...realSlip.branchShares.map((bs) {
                return Container(
                  margin: const EdgeInsets.only(bottom: 8),
                  padding: const EdgeInsets.all(12),
                  decoration: BoxDecoration(
                    color:
                        Theme.of(context).cardTheme.color ??
                        (isDark ? AppColors.darkSurface : Colors.white),
                    borderRadius: BorderRadius.circular(14),
                    border: Border.all(
                      color: isDark
                          ? AppColors.darkBorder
                          : const Color(0xFFE2E8F0),
                      width: 1.1,
                    ),
                  ),
                  child: Row(
                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                    children: [
                      Expanded(
                        child: Row(
                          children: [
                            const Icon(
                              Icons.storefront,
                              color: AppColors.primary,
                              size: 18,
                            ),
                            const SizedBox(width: 8),
                            Expanded(
                              child: Text(
                                bs.branchName,
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: TextStyle(
                                  fontWeight: FontWeight.bold,
                                  fontSize: 13,
                                  color: isDark
                                      ? Colors.white
                                      : const Color(0xFF0F172A),
                                ),
                              ),
                            ),
                          ],
                        ),
                      ),
                      const SizedBox(width: 8),
                      Flexible(
                        child: FittedBox(
                          fit: BoxFit.scaleDown,
                          child: Text(
                            '${bs.workedHours.toStringAsFixed(1)} س • ${bs.shareAmount.toStringAsFixed(2)} ج.م',
                            maxLines: 1,
                            style: const TextStyle(
                              fontSize: 12,
                              fontWeight: FontWeight.bold,
                              color: AppColors.primary,
                            ),
                          ),
                        ),
                      ),
                    ],
                  ),
                );
              }),
            ],
          ],
        ),
      ),
    );
  }

  Widget _buildAllowancesSection(
    BuildContext context, {
    required UserModel? user,
    required List<Map<String, dynamic>> cycleAdjustments,
    required double fixedAllowances,
    required double cycleBonuses,
    required double totalAllowances,
    required bool isDark,
  }) {
    final items = <Map<String, dynamic>>[];
    if ((user?.managementAllowance ?? 0) > 0) {
      items.add({
        'title': 'بدل إدارة شهري',
        'sub': 'معتمد من الهيكل الوظيفي',
        'amount': user!.managementAllowance,
        'icon': Icons.admin_panel_settings_rounded,
      });
    }
    if ((user?.transportAllowance ?? 0) > 0) {
      items.add({
        'title': 'بدل انتقال ومواصلات',
        'sub': 'معتمد شهرياً',
        'amount': user!.transportAllowance,
        'icon': Icons.directions_bus_rounded,
      });
    }
    if ((user?.dailyAttendanceAllowance ?? 0) > 0) {
      items.add({
        'title': 'بدل حضور يومي',
        'sub': 'معدل الحضور اليومي',
        'amount': user!.dailyAttendanceAllowance,
        'icon': Icons.today_rounded,
      });
    }
    if ((user?.extraAllowance ?? 0) > 0) {
      items.add({
        'title': user?.extraAllowanceTitle?.isNotEmpty == true
            ? user!.extraAllowanceTitle!
            : 'بدل إضافي',
        'sub': 'بدل ثابت',
        'amount': user!.extraAllowance,
        'icon': Icons.stars_rounded,
      });
    }
    if ((user?.fixedAllowances ?? 0) > 0) {
      items.add({
        'title': 'بدلات ثابتة أخرى',
        'sub': 'وفقاً لعقد العمل',
        'amount': user!.fixedAllowances,
        'icon': Icons.card_giftcard_rounded,
      });
    }
    for (final adj in cycleAdjustments) {
      final title =
          adj['title']?.toString() ??
          adj['reason']?.toString() ??
          'مكافأة / حافز إداري';
      final amt = double.tryParse(adj['amount']?.toString() ?? '0') ?? 0.0;
      final date = adj['date']?.toString().split('T').first ?? '';
      items.add({
        'title': title,
        'sub': date.isNotEmpty ? 'تاريخ المنح: $date' : 'حافز دورة الشهر',
        'amount': amt,
        'icon': Icons.workspace_premium_rounded,
      });
    }

    return Container(
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color:
            Theme.of(context).cardTheme.color ??
            (isDark ? AppColors.darkSurface : Colors.white),
        borderRadius: BorderRadius.circular(16),
        border: Border.all(
          color: isDark ? AppColors.darkBorder : const Color(0xFFE2E8F0),
          width: 1.1,
        ),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Expanded(
                child: Row(
                  children: [
                    Container(
                      padding: const EdgeInsets.all(6),
                      decoration: BoxDecoration(
                        color: AppColors.primary.withValues(alpha: 0.12),
                        borderRadius: BorderRadius.circular(8),
                      ),
                      child: const Icon(
                        Icons.add_circle_outline_rounded,
                        color: AppColors.primary,
                        size: 18,
                      ),
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: Text(
                        'تفاصيل البدلات والمكافآت المعتمدة',
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(
                          fontSize: 13,
                          fontWeight: FontWeight.bold,
                          color: isDark ? Colors.white : const Color(0xFF0F172A),
                        ),
                      ),
                    ),
                  ],
                ),
              ),
              const SizedBox(width: 8),
              Text(
                '+${totalAllowances.toStringAsFixed(2)} ج.م',
                style: const TextStyle(
                  fontSize: 13,
                  fontWeight: FontWeight.w900,
                  color: AppColors.primary,
                ),
              ),
            ],
          ),
          const SizedBox(height: 10),
          if (items.isEmpty)
            Text(
              'لا توجد بدلات أو مكافآت إضافية مخصصة لهذا الحساب في هذه الدورة.',
              style: TextStyle(
                fontSize: 11.5,
                color: isDark ? Colors.grey : const Color(0xFF64748B),
              ),
            )
          else
            ...items.map((item) {
              final amt = item['amount'] as double;
              return Container(
                margin: const EdgeInsets.only(bottom: 6),
                padding: const EdgeInsets.symmetric(
                  horizontal: 10,
                  vertical: 8,
                ),
                decoration: BoxDecoration(
                  color: isDark
                      ? Colors.black.withValues(alpha: 0.2)
                      : const Color(0xFFF8FAFC),
                  borderRadius: BorderRadius.circular(10),
                  border: Border.all(
                    color: const Color(0xFFE2E8F0).withValues(alpha: 0.6),
                  ),
                ),
                child: Row(
                  children: [
                    Icon(
                      item['icon'] as IconData,
                      size: 16,
                      color: AppColors.primary,
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            item['title'].toString(),
                            style: TextStyle(
                              fontSize: 11.5,
                              fontWeight: FontWeight.bold,
                              color: isDark
                                  ? Colors.white
                                  : const Color(0xFF1E293B),
                            ),
                          ),
                          Text(
                            item['sub'].toString(),
                            style: TextStyle(
                              fontSize: 10,
                              color: isDark
                                  ? Colors.grey
                                  : const Color(0xFF64748B),
                            ),
                          ),
                        ],
                      ),
                    ),
                    Text(
                      '+${amt.toStringAsFixed(2)} ج.م',
                      style: const TextStyle(
                        fontSize: 12,
                        fontWeight: FontWeight.bold,
                        color: AppColors.primary,
                      ),
                    ),
                  ],
                ),
              );
            }),
        ],
      ),
    );
  }

  Widget _buildLoansSection(
    BuildContext context, {
    required List<LoanRequest> activeLoans,
    required String selectedMonth,
    required double totalAdvances,
    required bool isDark,
  }) {
    return Container(
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color:
            Theme.of(context).cardTheme.color ??
            (isDark ? AppColors.darkSurface : Colors.white),
        borderRadius: BorderRadius.circular(16),
        border: Border.all(
          color: isDark ? AppColors.darkBorder : const Color(0xFFE2E8F0),
          width: 1.1,
        ),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Expanded(
                child: Row(
                  children: [
                    Container(
                      padding: const EdgeInsets.all(6),
                      decoration: BoxDecoration(
                        color: AppColors.warning.withValues(alpha: 0.12),
                        borderRadius: BorderRadius.circular(8),
                      ),
                      child: const Icon(
                        Icons.account_balance_wallet_outlined,
                        color: AppColors.warning,
                        size: 18,
                      ),
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: Text(
                        'أقساط السلف والمديونيات الجارية',
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(
                          fontSize: 13,
                          fontWeight: FontWeight.bold,
                          color: isDark ? Colors.white : const Color(0xFF0F172A),
                        ),
                      ),
                    ),
                  ],
                ),
              ),
              const SizedBox(width: 8),
              Text(
                '-${totalAdvances.toStringAsFixed(2)} ج.م',
                style: const TextStyle(
                  fontSize: 13,
                  fontWeight: FontWeight.w900,
                  color: AppColors.warning,
                ),
              ),
            ],
          ),
          const SizedBox(height: 10),
          if (activeLoans.isEmpty)
            Text(
              'لا توجد أقساط سلف مستحقة الاستقطاع في هذه الدورة الشهرية.',
              style: TextStyle(
                fontSize: 11.5,
                color: isDark ? Colors.grey : const Color(0xFF64748B),
              ),
            )
          else
            ...activeLoans.map((loan) {
              final ded = loan.monthlyDeduction > 0
                  ? loan.monthlyDeduction
                  : (loan.installmentsCount > 0
                        ? loan.amount / loan.installmentsCount
                        : loan.amount);
              final actualDed =
                  (loan.remainingAmount > 0 && loan.remainingAmount < ded)
                  ? loan.remainingAmount
                  : ded;
              final startM = loan.startMonth ?? '';
              final diff = startM.isNotEmpty
                  ? PeriodCycleService.getMonthDiff(startM, selectedMonth)
                  : 0;
              final currentInstallmentNum =
                  (diff >= 0 && diff < loan.installmentsCount) ? diff + 1 : 1;

              return Container(
                margin: const EdgeInsets.only(bottom: 6),
                padding: const EdgeInsets.symmetric(
                  horizontal: 10,
                  vertical: 8,
                ),
                decoration: BoxDecoration(
                  color: isDark
                      ? Colors.black.withValues(alpha: 0.2)
                      : const Color(0xFFF8FAFC),
                  borderRadius: BorderRadius.circular(10),
                  border: Border.all(
                    color: const Color(0xFFE2E8F0).withValues(alpha: 0.6),
                  ),
                ),
                child: Row(
                  children: [
                    const Icon(
                      Icons.receipt_rounded,
                      size: 16,
                      color: AppColors.warning,
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            'سلفة: ${loan.reason.isNotEmpty ? loan.reason : "سلفة معتمدة"}',
                            style: TextStyle(
                              fontSize: 11.5,
                              fontWeight: FontWeight.bold,
                              color: isDark
                                  ? Colors.white
                                  : const Color(0xFF1E293B),
                            ),
                          ),
                          Text(
                            'قسط $currentInstallmentNum من ${loan.installmentsCount} • إجمالي السلفة: ${loan.amount.toStringAsFixed(0)} ج.م • متبقي: ${loan.remainingAmount.toStringAsFixed(0)} ج.م',
                            style: TextStyle(
                              fontSize: 10,
                              color: isDark
                                  ? Colors.grey
                                  : const Color(0xFF64748B),
                            ),
                          ),
                        ],
                      ),
                    ),
                    Text(
                      '-${actualDed.toStringAsFixed(2)} ج.م',
                      style: const TextStyle(
                        fontSize: 12,
                        fontWeight: FontWeight.bold,
                        color: AppColors.warning,
                      ),
                    ),
                  ],
                ),
              );
            }),
        ],
      ),
    );
  }

  Widget _buildPenaltiesSection(
    BuildContext context, {
    required List<Map<String, dynamic>> monthPenalties,
    required double totalPenalties,
    required PayrollCycleRange cycleRange,
    required bool isDark,
  }) {
    return Container(
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color:
            Theme.of(context).cardTheme.color ??
            (isDark ? AppColors.darkSurface : Colors.white),
        borderRadius: BorderRadius.circular(16),
        border: Border.all(
          color: isDark ? AppColors.darkBorder : const Color(0xFFE2E8F0),
          width: 1.1,
        ),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Expanded(
                child: Row(
                  children: [
                    Container(
                      padding: const EdgeInsets.all(6),
                      decoration: BoxDecoration(
                        color: AppColors.danger.withValues(alpha: 0.12),
                        borderRadius: BorderRadius.circular(8),
                      ),
                      child: const Icon(
                        Icons.remove_circle_outline_rounded,
                        color: AppColors.danger,
                        size: 18,
                      ),
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: Text(
                        'جزاءات وخصومات دورة الشهر حصراً',
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(
                          fontSize: 13,
                          fontWeight: FontWeight.bold,
                          color: isDark ? Colors.white : const Color(0xFF0F172A),
                        ),
                      ),
                    ),
                  ],
                ),
              ),
              const SizedBox(width: 8),
              Text(
                '-${totalPenalties.toStringAsFixed(2)} ج.م',
                style: const TextStyle(
                  fontSize: 13,
                  fontWeight: FontWeight.w900,
                  color: AppColors.danger,
                ),
              ),
            ],
          ),
          const SizedBox(height: 6),
          Text(
            'نطاق الدورة المعتمدة: ${cycleRange.startDate} إلى ${cycleRange.endDate} (مستبعد أي جزاءات خارج الدورة)',
            style: TextStyle(
              fontSize: 10,
              color: isDark ? Colors.grey : const Color(0xFF64748B),
            ),
          ),
          const SizedBox(height: 10),
          if (monthPenalties.isEmpty)
            Text(
              'سجل منضبط! لا توجد جزاءات أو خصومات مسجلة في هذه الدورة.',
              style: TextStyle(
                fontSize: 11.5,
                color: isDark ? Colors.grey : const Color(0xFF64748B),
              ),
            )
          else
            ...monthPenalties.map((pen) {
              final title =
                  pen['ruleTitle']?.toString() ??
                  pen['title']?.toString() ??
                  pen['reason']?.toString() ??
                  'جزاء تأخير / مخالفة';
              final amt =
                  double.tryParse(
                    pen['amount']?.toString() ??
                        pen['penaltyAmount']?.toString() ??
                        pen['financialAmount']?.toString() ??
                        '0',
                  ) ??
                  0.0;
              final date = pen['date']?.toString().split('T').first ?? '';

              return Container(
                margin: const EdgeInsets.only(bottom: 6),
                padding: const EdgeInsets.symmetric(
                  horizontal: 10,
                  vertical: 8,
                ),
                decoration: BoxDecoration(
                  color: isDark
                      ? Colors.black.withValues(alpha: 0.2)
                      : const Color(0xFFF8FAFC),
                  borderRadius: BorderRadius.circular(10),
                  border: Border.all(
                    color: const Color(0xFFE2E8F0).withValues(alpha: 0.6),
                  ),
                ),
                child: Row(
                  children: [
                    const Icon(
                      Icons.gavel_rounded,
                      size: 16,
                      color: AppColors.danger,
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            title,
                            style: TextStyle(
                              fontSize: 11.5,
                              fontWeight: FontWeight.bold,
                              color: isDark
                                  ? Colors.white
                                  : const Color(0xFF1E293B),
                            ),
                          ),
                          Text(
                            date.isNotEmpty
                                ? 'تاريخ الواقعة: $date'
                                : 'ضمن الدورة المعتمدة',
                            style: TextStyle(
                              fontSize: 10,
                              color: isDark
                                  ? Colors.grey
                                  : const Color(0xFF64748B),
                            ),
                          ),
                        ],
                      ),
                    ),
                    Text(
                      '-${amt.toStringAsFixed(2)} ج.م',
                      style: const TextStyle(
                        fontSize: 12,
                        fontWeight: FontWeight.bold,
                        color: AppColors.danger,
                      ),
                    ),
                  ],
                ),
              );
            }),
        ],
      ),
    );
  }

  Widget _buildMetricTile(
    BuildContext context,
    String title,
    String val,
    String sub,
    Color color,
  ) {
    final isDark = Theme.of(context).brightness == Brightness.dark;

    return Container(
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color:
            Theme.of(context).cardTheme.color ??
            (isDark ? AppColors.darkSurface : Colors.white),
        borderRadius: BorderRadius.circular(14),
        border: Border.all(
          color: isDark ? AppColors.darkBorder : const Color(0xFFE2E8F0),
          width: 1.1,
        ),
        boxShadow: isDark
            ? null
            : [
                BoxShadow(
                  color: const Color(0xFF0F172A).withValues(alpha: 0.03),
                  blurRadius: 8,
                  offset: const Offset(0, 2),
                ),
              ],
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            title,
            style: TextStyle(
              fontSize: 10.5,
              color: isDark ? Colors.grey.shade400 : const Color(0xFF64748B),
            ),
          ),
          const SizedBox(height: 4),
          Text(
            val,
            style: TextStyle(
              fontSize: 13,
              fontWeight: FontWeight.bold,
              color: color,
            ),
          ),
          const SizedBox(height: 2),
          Text(
            sub,
            style: TextStyle(
              fontSize: 9.5,
              color: isDark ? Colors.grey : const Color(0xFF94A3B8),
            ),
          ),
        ],
      ),
    );
  }
}
