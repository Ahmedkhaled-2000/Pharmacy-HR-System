import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../../core/constants/app_colors.dart';
import '../../../core/services/payroll_calculation_service.dart';
import '../../../core/services/period_cycle_service.dart';
import '../../providers/employee_data_provider.dart';
import '../../widgets/permission_gate.dart';

class EmployeeAdjustmentsScreen extends ConsumerStatefulWidget {
  const EmployeeAdjustmentsScreen({super.key});

  @override
  ConsumerState<EmployeeAdjustmentsScreen> createState() =>
      _EmployeeAdjustmentsScreenState();
}

class _EmployeeAdjustmentsScreenState
    extends ConsumerState<EmployeeAdjustmentsScreen> {
  String _selectedFilter = 'all'; // 'all', 'bonus', 'deduction'

  @override
  Widget build(BuildContext context) {
    if (!resolveLivePermissions(ref).canViewAdjustments) {
      return const AccessDeniedScaffold(screenTitle: 'سجل المكافآت والخصومات');
    }
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final snapshot = ref.watch(employeeDataProvider).snapshot;

    final activeCycle = snapshot?.activePayrollCycle ??
        PeriodCycleService.getCycleDateRange(null, snapshot?.orgSettings);

    final rawAdjustments = PayrollCalculationService.deduplicateAdjustments(
      snapshot?.adjustments ?? const [],
    );

    // تصفية السجلات التابعة لدورة الشهر المحاسبية المعتمدة
    final cycleAdjustments = rawAdjustments.where((adj) {
      final dateStr = adj['date']?.toString() ?? adj['createdAt']?.toString() ?? '';
      if (dateStr.isEmpty) return true;
      return activeCycle.containsDateStr(dateStr);
    }).toList();

    // فرز وتصفية السجلات حسب التبويب المختار
    final filteredAdjustments = cycleAdjustments.where((adj) {
      final type = adj['type']?.toString().toLowerCase() ?? '';
      final subType = adj['subType']?.toString().toLowerCase() ?? '';
      final isBonus = type == 'bonus' || subType == 'bonus' || type == 'incentive';

      if (_selectedFilter == 'bonus') return isBonus;
      if (_selectedFilter == 'deduction') return !isBonus;
      return true;
    }).toList();

    // حساب الإجماليات المالية
    double totalBonuses = 0.0;
    double totalDeductions = 0.0;

    for (final adj in cycleAdjustments) {
      final amount = double.tryParse(adj['amount']?.toString() ?? '0') ?? 0.0;
      final type = adj['type']?.toString().toLowerCase() ?? '';
      final subType = adj['subType']?.toString().toLowerCase() ?? '';
      final isBonus = type == 'bonus' || subType == 'bonus' || type == 'incentive';

      if (isBonus) {
        totalBonuses += amount;
      } else {
        totalDeductions += amount;
      }
    }

    final netBalance = totalBonuses - totalDeductions;

    return Scaffold(
      backgroundColor: isDark ? AppColors.darkBackground : const Color(0xFFF8FAFC),
      appBar: AppBar(
        title: Text(
          'سجل المكافآت والخصومات',
          style: TextStyle(
            fontWeight: FontWeight.bold,
            fontSize: 16,
            color: isDark ? Colors.white : const Color(0xFF0F172A),
          ),
        ),
      ),
      body: RefreshIndicator(
        onRefresh: () async {
          await ref.read(employeeDataProvider.notifier).loadAllData();
        },
        child: ListView(
          padding: const EdgeInsets.all(16),
          children: [
            // شارة دورة الشهر المعتمدة
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
              decoration: BoxDecoration(
                color: isDark ? const Color(0xFF1E293B) : const Color(0xFFF1F5F9),
                borderRadius: BorderRadius.circular(14),
                border: Border.all(
                  color: AppColors.primary.withValues(alpha: 0.25),
                ),
              ),
              child: Row(
                children: [
                  const Icon(
                    Icons.date_range_rounded,
                    size: 18,
                    color: AppColors.primary,
                  ),
                  const SizedBox(width: 10),
                  Expanded(
                    child: Text(
                      'الدورة المعتمدة: ${activeCycle.label}',
                      style: const TextStyle(
                        fontSize: 12.5,
                        fontWeight: FontWeight.bold,
                        color: AppColors.primary,
                      ),
                    ),
                  ),
                ],
              ),
            ),
            const SizedBox(height: 16),

            // بطاقات الإحصاءات والملخص المالي الثلاثي
            Row(
              children: [
                Expanded(
                  child: _buildMetricCard(
                    title: 'إجمالي المكافآت',
                    amount: totalBonuses,
                    color: AppColors.primary,
                    icon: Icons.trending_up_rounded,
                    isDark: isDark,
                  ),
                ),
                const SizedBox(width: 10),
                Expanded(
                  child: _buildMetricCard(
                    title: 'إجمالي الخصومات',
                    amount: totalDeductions,
                    color: AppColors.danger,
                    icon: Icons.trending_down_rounded,
                    isDark: isDark,
                  ),
                ),
                const SizedBox(width: 10),
                Expanded(
                  child: _buildMetricCard(
                    title: 'صافي التسويات',
                    amount: netBalance,
                    color: netBalance >= 0 ? AppColors.primary : AppColors.danger,
                    icon: Icons.account_balance_wallet_rounded,
                    isDark: isDark,
                  ),
                ),
              ],
            ),
            const SizedBox(height: 20),

            // أزرار الفلترة والتصنيف
            SingleChildScrollView(
              scrollDirection: Axis.horizontal,
              child: Row(
                children: [
                  _buildFilterChip('all', 'الكل (${cycleAdjustments.length})'),
                  const SizedBox(width: 8),
                  _buildFilterChip('bonus', 'المكافآت والحوافز'),
                  const SizedBox(width: 8),
                  _buildFilterChip('deduction', 'الخصومات والجزاءات'),
                ],
              ),
            ),
            const SizedBox(height: 16),

            // قائمة السجلات أو الحالة الفارغة
            if (filteredAdjustments.isEmpty)
              _buildEmptyState(context, isDark)
            else
              ...filteredAdjustments.map((adj) => _buildAdjustmentCard(context, adj, isDark)),

            const SizedBox(height: 24),
          ],
        ),
      ),
    );
  }

  Widget _buildMetricCard({
    required String title,
    required double amount,
    required Color color,
    required IconData icon,
    required bool isDark,
  }) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 12),
      decoration: BoxDecoration(
        color: color.withValues(alpha: isDark ? 0.15 : 0.08),
        borderRadius: BorderRadius.circular(16),
        border: Border.all(color: color.withValues(alpha: 0.25)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Icon(icon, size: 14, color: color),
              const SizedBox(width: 4),
              Expanded(
                child: Text(
                  title,
                  style: TextStyle(
                    fontSize: 10.5,
                    fontWeight: FontWeight.bold,
                    color: isDark ? Colors.white70 : const Color(0xFF64748B),
                  ),
                  overflow: TextOverflow.ellipsis,
                ),
              ),
            ],
          ),
          const SizedBox(height: 8),
          Text(
            '${amount.toStringAsFixed(0)} ج.م',
            style: TextStyle(
              fontSize: 13,
              fontWeight: FontWeight.w900,
              color: color,
            ),
          ),
        ],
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
      onSelected: (_) => setState(() => _selectedFilter = key),
      selectedColor: AppColors.primary,
      backgroundColor: Colors.transparent,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(20),
        side: BorderSide(
          color: isSelected ? AppColors.primary : const Color(0xFFCBD5E1),
        ),
      ),
    );
  }

  Widget _buildAdjustmentCard(
    BuildContext context,
    Map<String, dynamic> adj,
    bool isDark,
  ) {
    final type = adj['type']?.toString().toLowerCase() ?? '';
    final subType = adj['subType']?.toString().toLowerCase() ?? '';
    final isBonus = type == 'bonus' || subType == 'bonus' || type == 'incentive';

    final amount = double.tryParse(adj['amount']?.toString() ?? '0') ?? 0.0;
    final reason = adj['reason']?.toString() ??
        adj['notes']?.toString() ??
        adj['title']?.toString() ??
        (isBonus ? 'حافز ومكافأة تميز' : 'خصم إداري');
    final date = adj['date']?.toString() ?? adj['createdAt']?.toString() ?? '—';
    final branchName = adj['branchName']?.toString();

    final badgeColor = isBonus ? AppColors.primary : AppColors.danger;

    return Container(
      margin: const EdgeInsets.only(bottom: 12),
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: isDark ? AppColors.darkSurface : Colors.white,
        borderRadius: BorderRadius.circular(18),
        border: Border.all(
          color: isDark ? AppColors.darkBorder : const Color(0xFFE2E8F0),
        ),
        boxShadow: [
          BoxShadow(
            color: Colors.black.withValues(alpha: 0.02),
            blurRadius: 8,
            offset: const Offset(0, 3),
          ),
        ],
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
                decoration: BoxDecoration(
                  color: badgeColor.withValues(alpha: 0.12),
                  borderRadius: BorderRadius.circular(8),
                  border: Border.all(color: badgeColor.withValues(alpha: 0.3)),
                ),
                child: Text(
                  isBonus ? 'مكافأة معتمدة 🌟' : 'خصم معتمد 🔻',
                  style: TextStyle(
                    fontSize: 11,
                    fontWeight: FontWeight.bold,
                    color: badgeColor,
                  ),
                ),
              ),
              Text(
                '${isBonus ? '+' : '-'}${amount.toStringAsFixed(1)} ج.م',
                style: TextStyle(
                  fontSize: 15,
                  fontWeight: FontWeight.w900,
                  color: badgeColor,
                ),
              ),
            ],
          ),
          const SizedBox(height: 10),
          Text(
            reason,
            style: TextStyle(
              fontSize: 13,
              fontWeight: FontWeight.bold,
              color: isDark ? Colors.white : const Color(0xFF0F172A),
              height: 1.4,
            ),
          ),
          const SizedBox(height: 10),
          Row(
            children: [
              Icon(
                Icons.calendar_today_rounded,
                size: 13,
                color: isDark ? Colors.grey : const Color(0xFF64748B),
              ),
              const SizedBox(width: 6),
              Text(
                date,
                style: TextStyle(
                  fontSize: 11.5,
                  color: isDark ? Colors.grey : const Color(0xFF64748B),
                ),
              ),
              if (branchName != null && branchName.isNotEmpty) ...[
                const SizedBox(width: 14),
                Icon(
                  Icons.location_on_rounded,
                  size: 13,
                  color: isDark ? Colors.grey : const Color(0xFF64748B),
                ),
                const SizedBox(width: 4),
                Text(
                  branchName,
                  style: TextStyle(
                    fontSize: 11.5,
                    color: isDark ? Colors.grey : const Color(0xFF64748B),
                  ),
                ),
              ],
            ],
          ),
        ],
      ),
    );
  }

  Widget _buildEmptyState(BuildContext context, bool isDark) {
    return Container(
      padding: const EdgeInsets.symmetric(vertical: 40, horizontal: 20),
      alignment: Alignment.center,
      child: Column(
        children: [
          Container(
            width: 64,
            height: 64,
            decoration: BoxDecoration(
              color: AppColors.primary.withValues(alpha: 0.1),
              shape: BoxShape.circle,
            ),
            child: const Icon(
              Icons.receipt_long_rounded,
              size: 32,
              color: AppColors.primary,
            ),
          ),
          const SizedBox(height: 16),
          Text(
            'سجل المكافآت والخصومات ناصع!',
            style: TextStyle(
              fontSize: 15,
              fontWeight: FontWeight.bold,
              color: isDark ? Colors.white : const Color(0xFF0F172A),
            ),
          ),
          const SizedBox(height: 6),
          Text(
            'لا توجد مكافآت أو خصومات مسجلة في دورة هذا الشهر حتى الآن.',
            textAlign: TextAlign.center,
            style: TextStyle(
              fontSize: 12,
              color: isDark ? Colors.grey : const Color(0xFF64748B),
              height: 1.4,
            ),
          ),
        ],
      ),
    );
  }
}

