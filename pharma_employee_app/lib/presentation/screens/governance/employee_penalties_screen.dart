import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../../core/constants/app_colors.dart';
import '../../../core/services/payroll_calculation_service.dart';
import '../../../core/services/period_cycle_service.dart';
import '../../providers/employee_data_provider.dart';
import '../../widgets/permission_gate.dart';
import 'bylaws_screen.dart';

class EmployeePenaltiesScreen extends ConsumerStatefulWidget {
  const EmployeePenaltiesScreen({super.key});

  @override
  ConsumerState<EmployeePenaltiesScreen> createState() => _EmployeePenaltiesScreenState();
}

class _EmployeePenaltiesScreenState extends ConsumerState<EmployeePenaltiesScreen> {
  String _selectedFilter = 'all'; // 'all', 'admin', 'lateness'
  String _selectedCycle = ''; // '' defaults to active cycle, 'all' means all cycles

  @override
  Widget build(BuildContext context) {
    if (!resolveLivePermissions(ref).canViewPenalties) {
      return const AccessDeniedScaffold(screenTitle: 'سجل الجزاءات والمخالفات');
    }
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final snapshot = ref.watch(employeeDataProvider).snapshot;
    final orgSettings = snapshot?.orgSettings;
    final activePayrollMonth = PeriodCycleService.getActivePayrollMonth(orgSettings);
    final availableCycles = PeriodCycleService.getAvailableCycles(orgSettings);

    final currentCycle = _selectedCycle.isEmpty ? activePayrollMonth : _selectedCycle;
    final cycleRange = currentCycle != 'all'
        ? PeriodCycleService.getCycleDateRange(currentCycle, orgSettings)
        : null;

    final penalties = PayrollCalculationService.deduplicateAndNormalizePenalties(
      snapshot?.penalties ?? const [],
      financialOnly: false,
      includeGraceAndWaived: true,
    );

    // تصفية الجزاءات حسب دورة الشهر المحددة
    final cyclePenalties = currentCycle == 'all'
        ? penalties
        : penalties.where((p) {
            final dateStr = p['date']?.toString() ?? p['createdAt']?.toString() ?? p['timestamp']?.toString() ?? '';
            return cycleRange != null && cycleRange.containsDateStr(dateStr);
          }).toList();

    bool isPenaltyGraceOrWaived(Map<String, dynamic> p) {
      final st = p['status']?.toString().trim().toLowerCase() ?? '';
      return p['isGraceAllowed'] == true ||
          p['isWaived'] == true ||
          p['waived'] == true ||
          p['isCancelled'] == true ||
          p['isExempted'] == true ||
          p['actionType']?.toString().toLowerCase() == 'grace' ||
          st == 'waived' ||
          st == 'cancelled' ||
          st == 'exempted' ||
          st == 'permission_exempt' ||
          st == 'approved_permission_exempt';
    }

    // تصنيف الجزاءات: قرارات إدارية مقابل جزاءات التأخير التلقائية مقابل السماح والإعفاء
    final adminPenalties = cyclePenalties.where((p) {
      final cat = p['categoryType']?.toString().toLowerCase();
      final type = p['type']?.toString().toLowerCase();
      final id = p['id']?.toString() ?? '';
      return cat == 'admin' || (cat != 'lateness' && type != 'lateness' && !id.startsWith('req_late_'));
    }).toList();

    final latenessPenalties = cyclePenalties.where((p) {
      final cat = p['categoryType']?.toString().toLowerCase();
      final type = p['type']?.toString().toLowerCase();
      final id = p['id']?.toString() ?? '';
      return cat == 'lateness' || type == 'lateness' || id.startsWith('req_late_');
    }).toList();

    final graceAndWaivedPenalties = cyclePenalties.where(isPenaltyGraceOrWaived).toList();

    // تصفية السجلات حسب التبويب النشط
    final filteredPenalties = _selectedFilter == 'admin'
        ? adminPenalties
        : (_selectedFilter == 'lateness'
            ? latenessPenalties
            : (_selectedFilter == 'exempt_grace'
                ? graceAndWaivedPenalties
                : cyclePenalties));

    // حساب إجمالي الخصم المالي الفعلي (دون احتساب حالات السماح الآلي أو الإعفاء الإداري)
    double totalDeductionAmount = 0.0;
    int totalDeductionDays = 0;
    for (final p in cyclePenalties) {
      if (isPenaltyGraceOrWaived(p)) continue;
      final amount = double.tryParse(p['financialAmount']?.toString() ?? p['penaltyAmount']?.toString() ?? p['amount']?.toString() ?? '0') ?? 0.0;
      final days = int.tryParse(p['deductionDays']?.toString() ?? p['days']?.toString() ?? '0') ?? 0;
      totalDeductionAmount += amount;
      totalDeductionDays += days;
    }

    return Scaffold(
      backgroundColor: isDark ? AppColors.darkBackground : const Color(0xFFF8FAFC),
      appBar: AppBar(
        title: Text(
          'سجل الجزاءات والمخالفات',
          style: TextStyle(
            fontWeight: FontWeight.bold,
            fontSize: 16,
            color: isDark ? Colors.white : const Color(0xFF0F172A),
          ),
        ),
        actions: [
          IconButton(
            tooltip: 'لائحة الجزاءات والعمل',
            icon: const Icon(Icons.menu_book_rounded, color: AppColors.primary),
            onPressed: () {
              Navigator.push(context, MaterialPageRoute(builder: (_) => const BylawsScreen()));
            },
          ),
        ],
      ),
      body: RefreshIndicator(
        onRefresh: () async {
          await ref.read(employeeDataProvider.notifier).loadAllData();
        },
        child: ListView(
          padding: const EdgeInsets.all(16),
          children: [
            // محدد دورة الشهر والفلترة الزمنية
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
              decoration: BoxDecoration(
                color: Theme.of(context).cardTheme.color ?? (isDark ? AppColors.darkSurface : Colors.white),
                borderRadius: BorderRadius.circular(16),
                border: Border.all(
                  color: isDark ? AppColors.darkBorder : const Color(0xFFE2E8F0),
                  width: 1.2,
                ),
              ),
              child: Row(
                children: [
                  const Icon(Icons.calendar_month_rounded, color: AppColors.primary, size: 20),
                  const SizedBox(width: 8),
                  Text(
                    'دورة الشهر:',
                    style: TextStyle(
                      fontSize: 12.5,
                      fontWeight: FontWeight.bold,
                      color: isDark ? Colors.white : const Color(0xFF0F172A),
                    ),
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: DropdownButton<String>(
                      value: currentCycle,
                      isExpanded: true,
                      dropdownColor: isDark ? AppColors.darkSurface : Colors.white,
                      underline: const SizedBox(),
                      items: [
                        const DropdownMenuItem(
                          value: 'all',
                          child: Text(
                            '🌐 كافة الدورات والفترات (سجل شامل)',
                            style: TextStyle(fontSize: 12, fontWeight: FontWeight.bold),
                            overflow: TextOverflow.ellipsis,
                          ),
                        ),
                        ...availableCycles.map((c) {
                          final isCur = c.cycleMonth == activePayrollMonth;
                          return DropdownMenuItem(
                            value: c.cycleMonth,
                            child: Text(
                              '${c.label} ${isCur ? "★ (الحالية)" : ""}',
                              style: TextStyle(
                                fontSize: 12,
                                fontWeight: isCur ? FontWeight.bold : FontWeight.normal,
                                color: isCur ? AppColors.primary : (isDark ? Colors.white : const Color(0xFF0F172A)),
                              ),
                              overflow: TextOverflow.ellipsis,
                            ),
                          );
                        }),
                      ],
                      onChanged: (val) {
                        if (val != null) setState(() => _selectedCycle = val);
                      },
                    ),
                  ),
                ],
              ),
            ),
            const SizedBox(height: 10),

            if (cycleRange != null) ...[
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                decoration: BoxDecoration(
                  color: AppColors.primary.withValues(alpha: isDark ? 0.15 : 0.08),
                  borderRadius: BorderRadius.circular(12),
                  border: Border.all(color: AppColors.primary.withValues(alpha: 0.2)),
                ),
                child: Row(
                  children: [
                    const Icon(Icons.info_outline_rounded, size: 16, color: AppColors.primary),
                    const SizedBox(width: 8),
                    Expanded(
                      child: Text(
                        'عرض الجزاءات الواقعة بين ${cycleRange.startDate} و ${cycleRange.endDate} فقط',
                        style: const TextStyle(fontSize: 11, fontWeight: FontWeight.bold, color: AppColors.primary),
                      ),
                    ),
                  ],
                ),
              ),
              const SizedBox(height: 12),
            ],

            // بطاقة الملخص الإحصائي الشامل
            _buildStatsHeader(
              context,
              totalCount: cyclePenalties.length,
              adminCount: adminPenalties.length,
              latenessCount: latenessPenalties.length,
              totalFinancial: totalDeductionAmount,
              totalDays: totalDeductionDays,
              isDark: isDark,
            ),
            const SizedBox(height: 16),

            // أزرار الفلترة والتصنيف
            SingleChildScrollView(
              scrollDirection: Axis.horizontal,
              child: Row(
                children: [
                  _buildFilterChip('all', 'الكل (${cyclePenalties.length})'),
                  const SizedBox(width: 8),
                  _buildFilterChip('admin', '⚖️ قرارات وجزاءات الإدارة (${adminPenalties.length})'),
                  const SizedBox(width: 8),
                  _buildFilterChip('lateness', '⏱️ وقائع التأخير (${latenessPenalties.length})'),
                  const SizedBox(width: 8),
                  _buildFilterChip('exempt_grace', '🛡️ سماح وإعفاء (${graceAndWaivedPenalties.length})'),
                ],
              ),
            ),
            const SizedBox(height: 16),

            // قائمة الجزاءات أو الحالة الفارغة
            if (filteredPenalties.isEmpty)
              _buildEmptyState(context, isDark)
            else
              ...filteredPenalties.map((pen) => _buildPenaltyCard(context, pen, isDark, orgSettings)),

            const SizedBox(height: 24),
          ],
        ),
      ),
    );
  }

  Widget _buildFilterChip(String key, String label) {
    final isSelected = _selectedFilter == key;
    return ChoiceChip(
      label: Text(
        label,
        style: TextStyle(
          fontSize: 12,
          fontWeight: isSelected ? FontWeight.bold : FontWeight.w500,
          color: isSelected ? Colors.white : const Color(0xFF475569),
        ),
      ),
      selected: isSelected,
      selectedColor: AppColors.primary,
      backgroundColor: Colors.white,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(20),
        side: BorderSide(
          color: isSelected ? AppColors.primary : const Color(0xFFE2E8F0),
        ),
      ),
      onSelected: (_) {
        setState(() => _selectedFilter = key);
      },
    );
  }

  Widget _buildStatsHeader(
    BuildContext context, {
    required int totalCount,
    required int adminCount,
    required int latenessCount,
    required double totalFinancial,
    required int totalDays,
    required bool isDark,
  }) {
    return Container(
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: isDark ? AppColors.darkSurface : Colors.white,
        borderRadius: BorderRadius.circular(20),
        border: Border.all(
          color: isDark ? AppColors.darkBorder : const Color(0xFFE2E8F0),
          width: 1.2,
        ),
        boxShadow: isDark
            ? null
            : [
                BoxShadow(
                  color: const Color(0xFF0F172A).withValues(alpha: 0.04),
                  blurRadius: 10,
                  offset: const Offset(0, 3),
                ),
              ],
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Container(
                padding: const EdgeInsets.all(8),
                decoration: BoxDecoration(
                  color: AppColors.danger.withValues(alpha: 0.12),
                  borderRadius: BorderRadius.circular(10),
                ),
                child: const Icon(Icons.gavel_rounded, color: AppColors.danger, size: 22),
              ),
              const SizedBox(width: 10),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      'سجل الانضباط والقرارات والخصومات',
                      style: TextStyle(
                        fontWeight: FontWeight.bold,
                        fontSize: 14,
                        color: isDark ? Colors.white : const Color(0xFF0F172A),
                      ),
                    ),
                    Text(
                      'يشمل قرارات الإدارة العليا وتأخيرات المنظومة المعتمدة',
                      style: TextStyle(
                        fontSize: 11,
                        color: isDark ? Colors.grey : const Color(0xFF64748B),
                      ),
                    ),
                  ],
                ),
              ),
            ],
          ),
          const SizedBox(height: 16),
          Row(
            children: [
              Expanded(
                child: _buildMiniStat(
                  'إجمالي الجزاءات',
                  '$totalCount',
                  AppColors.primary,
                  isDark,
                ),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: _buildMiniStat(
                  'قرارات الإدارة',
                  '$adminCount',
                  const Color(0xFF6366F1),
                  isDark,
                ),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: _buildMiniStat(
                  'مخالفات التأخير',
                  '$latenessCount',
                  AppColors.warning,
                  isDark,
                ),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: _buildMiniStat(
                  'إجمالي الخصم',
                  totalFinancial > 0
                      ? '${totalFinancial.toStringAsFixed(0)} ج.م'
                      : (totalDays > 0 ? '$totalDays يوم' : '0 ج.م'),
                  AppColors.danger,
                  isDark,
                ),
              ),
            ],
          ),
        ],
      ),
    );
  }

  Widget _buildMiniStat(String label, String value, Color color, bool isDark) {
    return Container(
      padding: const EdgeInsets.symmetric(vertical: 8, horizontal: 4),
      decoration: BoxDecoration(
        color: color.withValues(alpha: isDark ? 0.15 : 0.08),
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: color.withValues(alpha: 0.2)),
      ),
      child: Column(
        children: [
          Text(
            value,
            style: TextStyle(
              fontSize: 13,
              fontWeight: FontWeight.bold,
              color: color,
            ),
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
          ),
          const SizedBox(height: 2),
          Text(
            label,
            style: TextStyle(
              fontSize: 9,
              fontWeight: FontWeight.w600,
              color: isDark ? Colors.grey.shade400 : const Color(0xFF64748B),
            ),
            textAlign: TextAlign.center,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
          ),
        ],
      ),
    );
  }

  Widget _buildEmptyState(BuildContext context, bool isDark) {
    return Container(
      margin: const EdgeInsets.only(top: 24),
      padding: const EdgeInsets.symmetric(vertical: 40, horizontal: 20),
      decoration: BoxDecoration(
        color: isDark ? AppColors.darkSurface : Colors.white,
        borderRadius: BorderRadius.circular(20),
        border: Border.all(
          color: isDark ? AppColors.darkBorder : const Color(0xFFE2E8F0),
        ),
      ),
      child: Column(
        children: [
          Container(
            padding: const EdgeInsets.all(16),
            decoration: BoxDecoration(
              color: AppColors.morningShift.withValues(alpha: 0.12),
              shape: BoxShape.circle,
            ),
            child: const Icon(Icons.verified_user_rounded, color: AppColors.morningShift, size: 48),
          ),
          const SizedBox(height: 16),
          Text(
            'سجل وظيفي ناصع ومنضبط! 🌟',
            style: TextStyle(
              fontSize: 15,
              fontWeight: FontWeight.bold,
              color: isDark ? Colors.white : const Color(0xFF0F172A),
            ),
          ),
          const SizedBox(height: 8),
          Text(
            'لا توجد أي مخالفات أو جزاءات مسجلة بحقك في هذا القسم.\nاستمر في أدائك المتميز والالتزام بلائحة العمل ومواعيد الورديات.',
            textAlign: TextAlign.center,
            style: TextStyle(
              fontSize: 12,
              height: 1.5,
              color: isDark ? Colors.grey : const Color(0xFF64748B),
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildPenaltyCard(BuildContext context, Map<String, dynamic> pen, bool isDark, [Map<String, dynamic>? orgSettings]) {
    final cat = pen['categoryType']?.toString().toLowerCase();
    final type = pen['type']?.toString().toLowerCase();
    final id = pen['id']?.toString() ?? '';
    final isLateness = cat == 'lateness' || type == 'lateness' || id.startsWith('req_late_');

    final title = pen['ruleTitle']?.toString() ??
        pen['title']?.toString() ??
        pen['violationName']?.toString() ??
        pen['reason']?.toString() ??
        (isLateness ? 'تأخير عن موعد الوردية' : 'مخالفة إدارية');
    final action = pen['actionTitle']?.toString() ??
        pen['penaltyAction']?.toString() ??
        pen['action']?.toString() ??
        (isLateness ? 'خصم دقائق تأخير' : 'إجراء تأديبي');
    final date = pen['date']?.toString().split('T').first ??
        pen['createdAt']?.toString().split('T').first ??
        pen['timestamp']?.toString().split('T').first ??
        '—';
    final penaltyMonth = date != '—' ? PeriodCycleService.getPayrollMonthForDate(date, orgSettings) : '';
    final amount = double.tryParse(pen['financialAmount']?.toString() ??
            pen['penaltyAmount']?.toString() ??
            pen['amount']?.toString() ??
            '0') ??
        0.0;
    final days = double.tryParse(pen['deductionDays']?.toString() ?? pen['days']?.toString() ?? '0') ?? 0.0;
    final occurrence = pen['occurrence']?.toString() ?? pen['tierIndex']?.toString() ?? '1';
    final status = pen['status']?.toString() ?? 'approved';
    final notes = pen['notes']?.toString() ??
        pen['adminNotes']?.toString() ??
        pen['details']?.toString() ??
        pen['comment']?.toString() ??
        '';
    final branchName = pen['branchName']?.toString() ?? '';
    final lateMinutes = pen['lateMinutes']?.toString() ?? pen['delayMinutes']?.toString() ?? '';
    final dedMinutes = pen['deductionMinutes']?.toString() ?? '';

    final isGraceAllowed = pen['isGraceAllowed'] == true ||
        pen['actionType']?.toString().toLowerCase() == 'grace';
    final statusLower = status.toLowerCase();
    final isWaivedPenalty = pen['isWaived'] == true ||
        pen['waived'] == true ||
        pen['isCancelled'] == true ||
        pen['isExempted'] == true ||
        statusLower == 'waived' ||
        statusLower == 'cancelled' ||
        statusLower == 'exempted' ||
        statusLower == 'permission_exempt' ||
        statusLower == 'approved_permission_exempt';
    final isFinancial = !isWaivedPenalty && !isGraceAllowed && (amount > 0 || days > 0);
    final waiverReason = pen['cancellationReason']?.toString() ??
        pen['waiveReason']?.toString() ??
        pen['reason']?.toString() ??
        '';

    return Container(
      margin: const EdgeInsets.only(bottom: 12),
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: isDark ? AppColors.darkSurface : Colors.white,
        borderRadius: BorderRadius.circular(16),
        border: Border.all(
          color: isWaivedPenalty
              ? const Color(0xFF10B981).withValues(alpha: 0.4)
              : isGraceAllowed
                  ? const Color(0xFF0D9488).withValues(alpha: 0.35)
                  : isLateness
                      ? AppColors.warning.withValues(alpha: isDark ? 0.35 : 0.25)
                      : (isFinancial
                          ? AppColors.danger.withValues(alpha: isDark ? 0.35 : 0.25)
                          : (isDark ? AppColors.darkBorder : const Color(0xFFE2E8F0))),
          width: 1.2,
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
          Row(
            children: [
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                decoration: BoxDecoration(
                  color: (isWaivedPenalty
                          ? const Color(0xFF10B981)
                          : isGraceAllowed
                              ? const Color(0xFF0D9488)
                              : (isLateness
                                  ? AppColors.warning
                                  : (isFinancial ? AppColors.danger : const Color(0xFF6366F1))))
                      .withValues(alpha: 0.12),
                  borderRadius: BorderRadius.circular(8),
                ),
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Icon(
                      isWaivedPenalty
                          ? Icons.verified_user_rounded
                          : isGraceAllowed
                              ? Icons.check_circle_outline_rounded
                              : isLateness
                                  ? Icons.timer_outlined
                                  : (isFinancial ? Icons.monetization_on_outlined : Icons.gavel_rounded),
                      size: 13,
                      color: isWaivedPenalty
                          ? const Color(0xFF047857)
                          : isGraceAllowed
                              ? const Color(0xFF0F766E)
                              : (isLateness ? AppColors.warning : (isFinancial ? AppColors.danger : const Color(0xFF6366F1))),
                    ),
                    const SizedBox(width: 4),
                    Text(
                      isWaivedPenalty
                          ? 'إعفاء إداري / إذن معتمد 🛡️'
                          : isGraceAllowed
                              ? 'سماح آلي من النظام ✅'
                              : (isLateness
                                  ? 'تأخير دوام ⏱️'
                                  : (isFinancial ? 'قرار إداري مالي ⚖️' : 'إنذار وتنبيه ⚠️')),
                      style: TextStyle(
                        fontSize: 10.5,
                        fontWeight: FontWeight.bold,
                        color: isWaivedPenalty
                            ? const Color(0xFF047857)
                            : isGraceAllowed
                                ? const Color(0xFF0F766E)
                                : (isLateness ? AppColors.warning : (isFinancial ? AppColors.danger : const Color(0xFF6366F1))),
                      ),
                    ),
                  ],
                ),
              ),
              if (branchName.isNotEmpty) ...[
                const SizedBox(width: 6),
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 3),
                  decoration: BoxDecoration(
                    color: AppColors.primary.withValues(alpha: 0.1),
                    borderRadius: BorderRadius.circular(6),
                  ),
                  child: Text(
                    branchName,
                    style: const TextStyle(fontSize: 10, fontWeight: FontWeight.bold, color: AppColors.primary),
                  ),
                ),
              ],
              const Spacer(),
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                decoration: BoxDecoration(
                  color: const Color(0xFFF1F5F9),
                  borderRadius: BorderRadius.circular(6),
                ),
                child: Text(
                  isLateness && lateMinutes.isNotEmpty
                      ? 'تأخير: $lateMinutes دقيقة'
                      : 'التكرار: المرة $occurrence',
                  style: const TextStyle(fontSize: 10, color: Color(0xFF475569), fontWeight: FontWeight.w600),
                ),
              ),
            ],
          ),
          const SizedBox(height: 10),
          Text(
            title,
            style: TextStyle(
              fontSize: 13.5,
              fontWeight: FontWeight.bold,
              color: isDark ? Colors.white : const Color(0xFF0F172A),
            ),
          ),
          const SizedBox(height: 6),
          Row(
            children: [
              const Icon(Icons.calendar_today_rounded, size: 12, color: Color(0xFF94A3B8)),
              const SizedBox(width: 4),
              Text(
                'تاريخ الواقعة: $date',
                style: const TextStyle(fontSize: 11, color: Color(0xFF64748B)),
              ),
              if (penaltyMonth.isNotEmpty) ...[
                const SizedBox(width: 8),
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                  decoration: BoxDecoration(
                    color: AppColors.primary.withValues(alpha: 0.1),
                    borderRadius: BorderRadius.circular(6),
                  ),
                  child: Text(
                    'دورة: $penaltyMonth',
                    style: const TextStyle(fontSize: 10, fontWeight: FontWeight.bold, color: AppColors.primary),
                  ),
                ),
              ],
              if (isLateness) ...[
                const SizedBox(width: 12),
                const Icon(Icons.bolt_rounded, size: 13, color: AppColors.warning),
                const SizedBox(width: 2),
                const Text(
                  'رصد إلكتروني تلقائي',
                  style: TextStyle(fontSize: 10.5, color: AppColors.warning, fontWeight: FontWeight.w600),
                ),
              ],
            ],
          ),
          const SizedBox(height: 10),
          Container(
            padding: const EdgeInsets.all(10),
            decoration: BoxDecoration(
              color: isDark ? Colors.black.withValues(alpha: 0.2) : const Color(0xFFF8FAFC),
              borderRadius: BorderRadius.circular(10),
              border: Border.all(color: const Color(0xFFE2E8F0)),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  mainAxisAlignment: MainAxisAlignment.spaceBetween,
                  children: [
                    Expanded(
                      child: Text(
                        'الإجراء المطبق: $action',
                        style: TextStyle(
                          fontSize: 11.5,
                          fontWeight: FontWeight.bold,
                          color: isFinancial ? AppColors.danger : const Color(0xFF334155),
                        ),
                      ),
                    ),
                    if (isWaivedPenalty || isGraceAllowed)
                      Container(
                        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                        decoration: BoxDecoration(
                          color: const Color(0xFFECFDF5),
                          borderRadius: BorderRadius.circular(6),
                        ),
                        child: Text(
                          isWaivedPenalty ? '0 ج.م (معفى)' : '0 ج.م (سماح)',
                          style: const TextStyle(
                            fontSize: 11,
                            fontWeight: FontWeight.w900,
                            color: Color(0xFF047857),
                          ),
                        ),
                      )
                    else if (isFinancial)
                      Text(
                        amount > 0 ? '-${amount.toStringAsFixed(2)} ج.م' : '-$days يوم',
                        style: const TextStyle(
                          fontSize: 12,
                          fontWeight: FontWeight.w900,
                          color: AppColors.danger,
                        ),
                      )
                    else if (dedMinutes.isNotEmpty && dedMinutes != '0')
                      Text(
                        '-$dedMinutes دقيقة',
                        style: const TextStyle(
                          fontSize: 12,
                          fontWeight: FontWeight.w900,
                          color: AppColors.warning,
                        ),
                      ),
                  ],
                ),
                if (isWaivedPenalty && waiverReason.isNotEmpty) ...[
                  const SizedBox(height: 6),
                  Text(
                    'سبب الإعفاء: $waiverReason',
                    style: const TextStyle(
                      fontSize: 11,
                      fontWeight: FontWeight.w700,
                      color: Color(0xFF047857),
                    ),
                  ),
                ],
                if (isGraceAllowed) ...[
                  const SizedBox(height: 6),
                  const Text(
                    'تم السماح تلقائياً من النظام ضمن حد مرات السماح الشهرية بدون خصم مالي.',
                    style: TextStyle(
                      fontSize: 11,
                      fontWeight: FontWeight.w700,
                      color: Color(0xFF0F766E),
                    ),
                  ),
                ],
                if (notes.isNotEmpty) ...[
                  const SizedBox(height: 6),
                  Text(
                    'تفاصيل / ملاحظات: $notes',
                    style: TextStyle(
                      fontSize: 11,
                      height: 1.4,
                      color: isDark ? Colors.grey.shade400 : const Color(0xFF64748B),
                    ),
                  ),
                ],
              ],
            ),
          ),
          const SizedBox(height: 8),
          Row(
            mainAxisAlignment: MainAxisAlignment.end,
            children: [
              Icon(
                status == 'approved' ? Icons.check_circle_rounded : Icons.pending_rounded,
                size: 13,
                color: status == 'approved' ? AppColors.morningShift : AppColors.warning,
              ),
              const SizedBox(width: 4),
              Text(
                status == 'approved' ? 'معتمد ومطبق في الحسابات' : 'قيد المراجعة الإدارية',
                style: TextStyle(
                  fontSize: 10.5,
                  fontWeight: FontWeight.bold,
                  color: status == 'approved' ? AppColors.morningShift : AppColors.warning,
                ),
              ),
            ],
          ),
        ],
      ),
    );
  }
}
