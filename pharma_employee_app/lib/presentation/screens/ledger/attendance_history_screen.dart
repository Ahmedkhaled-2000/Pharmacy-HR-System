import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../widgets/skeletons/attendance_history_skeleton.dart';
import '../../../core/constants/app_colors.dart';
import '../../../core/services/period_cycle_service.dart';
import '../../../data/models/attendance_model.dart';
import '../../providers/employee_data_provider.dart';
import '../../providers/active_branch_provider.dart';
import '../../widgets/permission_gate.dart';

class AttendanceHistoryScreen extends ConsumerStatefulWidget {
  const AttendanceHistoryScreen({super.key});

  @override
  ConsumerState<AttendanceHistoryScreen> createState() =>
      _AttendanceHistoryScreenState();
}

class _AttendanceHistoryScreenState
    extends ConsumerState<AttendanceHistoryScreen> {
  String _selectedCycleMonth = '';
  bool _showAllRecords = false;

  @override
  Widget build(BuildContext context) {
    if (!resolveLivePermissions(ref).canViewShifts) {
      return const AccessDeniedScaffold(screenTitle: 'سجل البصمات وتفاصيل الدوام');
    }
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final empData = ref.watch(employeeDataProvider);
    final snapshot = empData.snapshot;
    final allRecords = snapshot?.attendanceRecords ?? [];
    final orgSettings = snapshot?.orgSettings;

    final availableCycles = PeriodCycleService.getAvailableCycles(orgSettings);
    final activePayrollMonth = PeriodCycleService.getActivePayrollMonth(
      orgSettings,
    );

    if (_selectedCycleMonth.isEmpty && !_showAllRecords) {
      _selectedCycleMonth = activePayrollMonth;
    }

    final currentCycleRange = _showAllRecords
        ? null
        : PeriodCycleService.getCycleDateRange(
            _selectedCycleMonth,
            orgSettings,
          );

    final activeBranchState = ref.watch(activeBranchFilterProvider);
    final userBranches = snapshot?.user.branches ?? [];
    final isMultiBranch = userBranches.length > 1;

    // فلترة السجلات وفق الفرع المختار بدقة 100%
    final branchFilteredRecords = activeBranchState.isAllBranches
        ? allRecords
        : allRecords.where((r) {
            final bId = r.branchId.trim().toLowerCase();
            final bName = r.branchName.trim().toLowerCase();
            final selId = activeBranchState.selectedBranchId.trim().toLowerCase();
            final selName = activeBranchState.selectedBranchName.trim().toLowerCase();
            return (selId.isNotEmpty && bId == selId) ||
                (selName.isNotEmpty && (bName == selName || bName.contains(selName)));
          }).toList();

    // فلترة السجلات وفق الدورة المختارة
    final filteredRecords = _showAllRecords
        ? branchFilteredRecords
        : (currentCycleRange != null
              ? branchFilteredRecords
                    .where((r) => currentCycleRange.containsDateStr(r.date))
                    .toList()
              : branchFilteredRecords);

    // حساب إجمالي الساعات والبريك في الدورة المحددة
    final totalHoursInCycle = filteredRecords.fold<double>(
      0.0,
      (acc, r) => acc + r.workedHours,
    );
    final totalRegularInCycle = filteredRecords.fold<double>(
      0.0,
      (acc, r) => acc + r.effectiveRegularHours,
    );
    final totalOvertimeInCycle = filteredRecords.fold<double>(
      0.0,
      (acc, r) => acc + r.effectiveOvertimeHours,
    );
    final totalBreakInCycle = filteredRecords.fold<double>(
      0.0,
      (acc, r) => acc + r.breakHours,
    );

    return Scaffold(
      appBar: AppBar(
        title: Text(
          'سجل البصمات وتفاصيل الدوام',
          style: TextStyle(
            fontWeight: FontWeight.bold,
            fontSize: 16,
            color: isDark ? Colors.white : const Color(0xFF0F172A),
          ),
        ),
        actions: [
          IconButton(
            icon: const Icon(Icons.refresh_rounded),
            tooltip: 'تحديث البيانات',
            onPressed: () => ref.read(employeeDataProvider.notifier).refresh(),
          ),
        ],
      ),
      body: (empData.isLoading && snapshot == null)
          ? const AttendanceHistorySkeleton()
          : Column(
              children: [
                // 📅 شريط فلتر دورة الشهر المعتمدة والفترات
                Container(
                  width: double.infinity,
                  padding: const EdgeInsets.symmetric(
                    horizontal: 16,
                    vertical: 12,
                  ),
                  decoration: BoxDecoration(
                    color:
                        Theme.of(context).cardTheme.color ??
                        (isDark ? AppColors.darkSurface : Colors.white),
                    border: Border(
                      bottom: BorderSide(
                        color: isDark
                            ? AppColors.darkBorder
                            : const Color(0xFFE2E8F0),
                        width: 1,
                      ),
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
                                const Icon(
                                  Icons.calendar_month_rounded,
                                  color: AppColors.primary,
                                  size: 20,
                                ),
                                const SizedBox(width: 8),
                                Flexible(
                                  child: Text(
                                    'فلتر دورة الشهر المعتمدة:',
                                    style: TextStyle(
                                      fontSize: 12.5,
                                      fontWeight: FontWeight.bold,
                                      color: isDark
                                          ? Colors.white70
                                          : const Color(0xFF334155),
                                    ),
                                    overflow: TextOverflow.ellipsis,
                                  ),
                                ),
                              ],
                            ),
                          ),
                          TextButton(
                            onPressed: () {
                              setState(() {
                                _showAllRecords = !_showAllRecords;
                              });
                            },
                            style: TextButton.styleFrom(
                              padding: const EdgeInsets.symmetric(
                                horizontal: 8,
                                vertical: 2,
                              ),
                              minimumSize: Size.zero,
                              tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                            ),
                            child: Text(
                              _showAllRecords
                                  ? 'عرض الدورة الحالية'
                                  : 'عرض كافة الشهور',
                              style: const TextStyle(
                                fontSize: 11,
                                fontWeight: FontWeight.bold,
                                color: AppColors.primary,
                              ),
                            ),
                          ),
                        ],
                      ),
                      const SizedBox(height: 8),

                      if (!_showAllRecords)
                        Container(
                          padding: const EdgeInsets.symmetric(
                            horizontal: 12,
                            vertical: 2,
                          ),
                          decoration: BoxDecoration(
                            color: isDark
                                ? const Color(0xFF1E293B)
                                : const Color(0xFFF8FAFC),
                            borderRadius: BorderRadius.circular(12),
                            border: Border.all(
                              color: AppColors.primary.withValues(alpha: 0.3),
                            ),
                          ),
                          child: DropdownButtonHideUnderline(
                            child: DropdownButton<String>(
                              value:
                                  availableCycles.any(
                                    (c) => c.cycleMonth == _selectedCycleMonth,
                                  )
                                  ? _selectedCycleMonth
                                  : (availableCycles.isNotEmpty
                                        ? availableCycles.first.cycleMonth
                                        : activePayrollMonth),
                              isExpanded: true,
                              dropdownColor: isDark
                                  ? const Color(0xFF1E293B)
                                  : Colors.white,
                              items: availableCycles.map((c) {
                                final isCur =
                                    c.cycleMonth == activePayrollMonth;
                                return DropdownMenuItem<String>(
                                  value: c.cycleMonth,
                                  child: Text(
                                    '${c.label} ${isCur ? "★ (الحالية)" : ""}',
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
                                    _selectedCycleMonth = val;
                                    _showAllRecords = false;
                                  });
                                }
                              },
                            ),
                          ),
                        )
                      else
                        Container(
                          padding: const EdgeInsets.symmetric(
                            horizontal: 12,
                            vertical: 8,
                          ),
                          decoration: BoxDecoration(
                            color: AppColors.primary.withValues(alpha: 0.08),
                            borderRadius: BorderRadius.circular(10),
                          ),
                          child: const Row(
                            children: [
                              Icon(
                                Icons.all_inclusive_rounded,
                                size: 16,
                                color: AppColors.primary,
                              ),
                              SizedBox(width: 8),
                              Expanded(
                                child: Text(
                                  'يتم عرض كافة سجلات البصمات التاريخية المسجلة',
                                  style: TextStyle(
                                    fontSize: 11.5,
                                    color: AppColors.primary,
                                    fontWeight: FontWeight.bold,
                                  ),
                                  overflow: TextOverflow.ellipsis,
                                ),
                              ),
                            ],
                          ),
                        ),

                      if (isMultiBranch) ...[
                        const SizedBox(height: 8),
                        SingleChildScrollView(
                          scrollDirection: Axis.horizontal,
                          child: Row(
                            children: [
                              ChoiceChip(
                                label: const Text('جميع الفروع 🏢', style: TextStyle(fontSize: 11)),
                                selected: activeBranchState.isAllBranches,
                                selectedColor: AppColors.primary.withValues(alpha: 0.18),
                                onSelected: (_) {
                                  ref.read(activeBranchFilterProvider.notifier).selectAllBranches();
                                },
                              ),
                              const SizedBox(width: 6),
                              ...userBranches.map((b) {
                                final isSel = activeBranchState.selectedBranchId == b.id;
                                return Padding(
                                  padding: const EdgeInsets.only(left: 6),
                                  child: ChoiceChip(
                                    label: Text('فرع: ${b.name}', style: const TextStyle(fontSize: 11)),
                                    selected: isSel,
                                    selectedColor: AppColors.primary.withValues(alpha: 0.18),
                                    onSelected: (_) {
                                      ref.read(activeBranchFilterProvider.notifier).selectBranch(b.id, b.name);
                                    },
                                  ),
                                );
                              }),
                            ],
                          ),
                        ),
                      ],

                      const SizedBox(height: 10),

                      // بطاقة ملخص ساعات الدورة
                      Container(
                        padding: const EdgeInsets.symmetric(
                          horizontal: 14,
                          vertical: 10,
                        ),
                        decoration: BoxDecoration(
                          color: isDark
                              ? Colors.black26
                              : const Color(0xFFF1F5F9),
                          borderRadius: BorderRadius.circular(12),
                        ),
                        child: Row(
                          children: [
                            Expanded(
                              child: _buildSummaryMetric(
                                'الأساسي',
                                '${totalRegularInCycle.toStringAsFixed(1)} س',
                                AppColors.primary,
                                isDark,
                              ),
                            ),
                            Container(
                              width: 1,
                              height: 28,
                              color: Colors.grey.withValues(alpha: 0.3),
                            ),
                            Expanded(
                              child: _buildSummaryMetric(
                                'الإضافي',
                                '${totalOvertimeInCycle.toStringAsFixed(1)} س',
                                AppColors.warning,
                                isDark,
                              ),
                            ),
                            Container(
                              width: 1,
                              height: 28,
                              color: Colors.grey.withValues(alpha: 0.3),
                            ),
                            Expanded(
                              child: _buildSummaryMetric(
                                'إجمالي العمل',
                                '${totalHoursInCycle.toStringAsFixed(1)} س',
                                AppColors.accentCyan,
                                isDark,
                              ),
                            ),
                            Container(
                              width: 1,
                              height: 28,
                              color: Colors.grey.withValues(alpha: 0.3),
                            ),
                            Expanded(
                              child: _buildSummaryMetric(
                                'إجمالي البريك',
                                '${totalBreakInCycle.toStringAsFixed(2)} س',
                                AppColors.eveningShift,
                                isDark,
                              ),
                            ),
                          ],
                        ),
                      ),
                    ],
                  ),
                ),

                // 📋 قائمة بصمات الدورة
                Expanded(
                  child: filteredRecords.isEmpty
                      ? Center(
                          child: Padding(
                            padding: const EdgeInsets.all(24),
                            child: Column(
                              mainAxisSize: MainAxisSize.min,
                              children: [
                                Icon(
                                  Icons.access_time_rounded,
                                  size: 64,
                                  color: isDark
                                      ? Colors.grey.shade700
                                      : const Color(0xFFCBD5E1),
                                ),
                                const SizedBox(height: 16),
                                Text(
                                  'لا توجد بصمات مسجلة في هذه الدورة',
                                  style: TextStyle(
                                    fontSize: 15,
                                    fontWeight: FontWeight.bold,
                                    color: isDark
                                        ? Colors.white70
                                        : const Color(0xFF64748B),
                                  ),
                                ),
                                const SizedBox(height: 6),
                                Text(
                                  currentCycleRange != null
                                      ? 'النطاق المعتمد: من ${currentCycleRange.startDate} إلى ${currentCycleRange.endDate}'
                                      : 'يتم توثيق الحضور والانصراف تلقائياً عند بصمة الجهاز أو الفرع',
                                  textAlign: TextAlign.center,
                                  style: TextStyle(
                                    fontSize: 12,
                                    color: isDark
                                        ? Colors.grey.shade500
                                        : const Color(0xFF94A3B8),
                                  ),
                                ),
                                if (allRecords.isNotEmpty &&
                                    !_showAllRecords) ...[
                                  const SizedBox(height: 14),
                                  ElevatedButton.icon(
                                    onPressed: () =>
                                        setState(() => _showAllRecords = true),
                                    icon: const Icon(
                                      Icons.history_rounded,
                                      size: 18,
                                    ),
                                    label: Text(
                                      'عرض كافة البصمات المسجلة (${allRecords.length} سجل)',
                                    ),
                                    style: ElevatedButton.styleFrom(
                                      backgroundColor: AppColors.primary,
                                      foregroundColor: Colors.white,
                                      shape: RoundedRectangleBorder(
                                        borderRadius: BorderRadius.circular(12),
                                      ),
                                    ),
                                  ),
                                ],
                              ],
                            ),
                          ),
                        )
                      : ListView.separated(
                          padding: const EdgeInsets.all(16),
                          itemCount: filteredRecords.length,
                          separatorBuilder: (_, _) =>
                              const SizedBox(height: 12),
                          itemBuilder: (context, index) {
                            final r = filteredRecords[index];
                            return Container(
                              padding: const EdgeInsets.all(16),
                              decoration: BoxDecoration(
                                color:
                                    Theme.of(context).cardTheme.color ??
                                    (isDark
                                        ? AppColors.darkSurface
                                        : Colors.white),
                                borderRadius: BorderRadius.circular(18),
                                border: Border.all(
                                  color: isDark
                                      ? AppColors.darkBorder
                                      : const Color(0xFFE2E8F0),
                                  width: 1.2,
                                ),
                                boxShadow: isDark
                                    ? null
                                    : [
                                        BoxShadow(
                                          color: const Color(0xFF0F172A)
                                              .withValues(alpha: 0.03),
                                          blurRadius: 8,
                                          offset: const Offset(0, 3),
                                        ),
                                      ],
                              ),
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Row(
                                    crossAxisAlignment: CrossAxisAlignment.start,
                                    children: [
                                      // العمود الأيمن: التاريخ + اسم الفرع أسفل التاريخ مباشرةً دون أي تداخل
                                      Expanded(
                                        child: Column(
                                          crossAxisAlignment: CrossAxisAlignment.start,
                                          children: [
                                            Row(
                                              children: [
                                                const Icon(
                                                  Icons.calendar_today,
                                                  size: 16,
                                                  color: AppColors.primary,
                                                ),
                                                const SizedBox(width: 6),
                                                Flexible(
                                                  child: Text(
                                                    r.date,
                                                    maxLines: 1,
                                                    overflow: TextOverflow.ellipsis,
                                                    style: TextStyle(
                                                      fontWeight: FontWeight.bold,
                                                      fontSize: 13.5,
                                                      color: isDark
                                                          ? Colors.white
                                                          : const Color(0xFF0F172A),
                                                    ),
                                                  ),
                                                ),
                                              ],
                                            ),
                                            const SizedBox(height: 6),
                                            Container(
                                              padding: const EdgeInsets.symmetric(
                                                horizontal: 8,
                                                vertical: 4,
                                              ),
                                              decoration: BoxDecoration(
                                                color: isDark
                                                    ? Colors.black.withValues(alpha: 0.3)
                                                    : const Color(0xFFF1F5F9),
                                                borderRadius: BorderRadius.circular(8),
                                                border: Border.all(
                                                  color: isDark
                                                      ? Colors.transparent
                                                      : const Color(0xFFE2E8F0),
                                                ),
                                              ),
                                              child: Row(
                                                mainAxisSize: MainAxisSize.min,
                                                children: [
                                                  Icon(
                                                    Icons.storefront_outlined,
                                                    size: 13,
                                                    color: isDark
                                                        ? Colors.white70
                                                        : AppColors.primary,
                                                  ),
                                                  const SizedBox(width: 5),
                                                  Flexible(
                                                    child: Text(
                                                      r.branchName.isNotEmpty
                                                          ? r.branchName
                                                          : 'الفرع',
                                                      maxLines: 2,
                                                      overflow: TextOverflow.ellipsis,
                                                      style: TextStyle(
                                                        fontSize: 11,
                                                        fontWeight: FontWeight.bold,
                                                        color: isDark
                                                            ? Colors.white70
                                                            : const Color(0xFF334155),
                                                      ),
                                                    ),
                                                  ),
                                                ],
                                              ),
                                            ),
                                          ],
                                        ),
                                      ),
                                      const SizedBox(width: 8),
                                      // العمود الأيسر: حالة الحضور وشارة الإضافي ضمن Wrap مرن
                                      Flexible(
                                        child: Wrap(
                                          alignment: WrapAlignment.end,
                                          spacing: 6,
                                          runSpacing: 4,
                                          children: [
                                            Text(
                                              (r.checkOut == '--:--' ||
                                                      r.checkOut.isEmpty ||
                                                      r.checkOut == '—' ||
                                                      r.checkOut == 'قيد العمل الآن')
                                                  ? 'قيد العمل الآن 🟢'
                                                  : r.status.labelAr,
                                              style: TextStyle(
                                                fontWeight: FontWeight.bold,
                                                fontSize: 11,
                                                color: (r.checkOut == '--:--' ||
                                                        r.checkOut.isEmpty ||
                                                        r.checkOut == '—' ||
                                                        r.checkOut == 'قيد العمل الآن')
                                                    ? AppColors.primary
                                                    : (r.status == AttendanceStatus.present
                                                        ? AppColors.primary
                                                        : AppColors.warning),
                                              ),
                                            ),
                                            if (r.effectiveOvertimeHours > 0.05)
                                              Container(
                                                padding: const EdgeInsets.symmetric(
                                                  horizontal: 7,
                                                  vertical: 2.5,
                                                ),
                                                decoration: BoxDecoration(
                                                  color: r.isApprovedOvertime
                                                      ? AppColors.primary.withValues(
                                                          alpha: isDark ? 0.25 : 0.12,
                                                        )
                                                      : (r.isRejectedOvertime
                                                          ? AppColors.danger.withValues(
                                                              alpha: isDark ? 0.25 : 0.12,
                                                            )
                                                          : AppColors.warning.withValues(
                                                              alpha: isDark ? 0.25 : 0.12,
                                                            )),
                                                  borderRadius: BorderRadius.circular(6),
                                                  border: Border.all(
                                                    color: r.isApprovedOvertime
                                                        ? AppColors.primary.withValues(alpha: 0.4)
                                                        : (r.isRejectedOvertime
                                                            ? AppColors.danger.withValues(alpha: 0.4)
                                                            : AppColors.warning.withValues(alpha: 0.4)),
                                                  ),
                                                ),
                                                child: Text(
                                                  r.overtimeStatusBadge,
                                                  style: TextStyle(
                                                    fontSize: 9.5,
                                                    fontWeight: FontWeight.bold,
                                                    color: r.isApprovedOvertime
                                                        ? AppColors.primary
                                                        : (r.isRejectedOvertime
                                                            ? AppColors.danger
                                                            : AppColors.warning),
                                                  ),
                                                ),
                                              ),
                                          ],
                                        ),
                                      ),
                                    ],
                                  ),
                                  Divider(
                                    height: 18,
                                    color: isDark
                                        ? AppColors.darkBorder
                                        : const Color(0xFFE2E8F0),
                                  ),
                                  // الصف الأول: أوقات الحضور والانصراف والبريك
                                  Row(
                                    children: [
                                      Expanded(
                                        child: _buildTimeBadge(
                                          'وقت الحضور',
                                          r.checkIn,
                                          AppColors.primary,
                                          isDark,
                                        ),
                                      ),
                                      Expanded(
                                        child: _buildTimeBadge(
                                          'وقت الانصراف',
                                          r.checkOut,
                                          AppColors.eveningShift,
                                          isDark,
                                        ),
                                      ),
                                      Expanded(
                                        child: _buildTimeBadge(
                                          'وقت البريك',
                                          r.breakDurationLabel,
                                          AppColors.warning,
                                          isDark,
                                        ),
                                      ),
                                    ],
                                  ),
                                  const SizedBox(height: 8),
                                  // الصف الثاني: تفصيل الوقت الأساسي والإضافي والفعلية
                                  Row(
                                    children: [
                                      Expanded(
                                        child: _buildTimeBadge(
                                          'الوقت الأساسي',
                                          '${r.effectiveRegularHours.toStringAsFixed(2)} س',
                                          isDark
                                              ? Colors.white70
                                              : const Color(0xFF334155),
                                          isDark,
                                        ),
                                      ),
                                      Expanded(
                                        child: _buildTimeBadge(
                                          'الوقت الإضافي',
                                          '${r.effectiveOvertimeHours.toStringAsFixed(2)} س',
                                          r.effectiveOvertimeHours > 0.05
                                              ? (r.isApprovedOvertime
                                                    ? AppColors.primary
                                                    : AppColors.warning)
                                              : (isDark
                                                    ? Colors.grey
                                                    : const Color(0xFF94A3B8)),
                                          isDark,
                                        ),
                                      ),
                                      Expanded(
                                        child: _buildTimeBadge(
                                          'الساعات الفعلية',
                                          '${r.workedHours.toStringAsFixed(2)} س',
                                          AppColors.accentCyan,
                                          isDark,
                                        ),
                                      ),
                                    ],
                                  ),
                                ],
                              ),
                            );
                          },
                        ),
                ),
              ],
            ),
    );
  }

  Widget _buildSummaryMetric(
    String label,
    String value,
    Color color,
    bool isDark,
  ) {
    return Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        FittedBox(
          fit: BoxFit.scaleDown,
          child: Text(
            label,
            maxLines: 1,
            style: TextStyle(
              fontSize: 10.5,
              color: isDark ? Colors.grey.shade400 : const Color(0xFF64748B),
            ),
          ),
        ),
        const SizedBox(height: 2),
        FittedBox(
          fit: BoxFit.scaleDown,
          child: Text(
            value,
            maxLines: 1,
            style: TextStyle(
              fontSize: 12.5,
              fontWeight: FontWeight.bold,
              color: color,
            ),
          ),
        ),
      ],
    );
  }

  Widget _buildTimeBadge(String title, String val, Color color, bool isDark) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      mainAxisSize: MainAxisSize.min,
      children: [
        FittedBox(
          fit: BoxFit.scaleDown,
          child: Text(
            title,
            maxLines: 1,
            style: TextStyle(
              fontSize: 10.5,
              color: isDark ? Colors.grey.shade400 : const Color(0xFF64748B),
            ),
          ),
        ),
        const SizedBox(height: 2),
        FittedBox(
          fit: BoxFit.scaleDown,
          child: Text(
            val,
            maxLines: 1,
            style: TextStyle(
              fontSize: 12.5,
              fontWeight: FontWeight.bold,
              color: color,
            ),
          ),
        ),
      ],
    );
  }
}
