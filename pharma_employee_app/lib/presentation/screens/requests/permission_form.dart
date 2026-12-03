import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';

import '../../../core/constants/app_colors.dart';
import '../../../core/services/app_haptic_service.dart';
import '../../../core/services/period_cycle_service.dart';
import '../../../data/models/request_models.dart';
import '../../providers/auth_provider.dart';
import '../../providers/employee_data_provider.dart';
import '../../providers/requests_provider.dart';
import '../../providers/active_branch_provider.dart';

class PermissionFormModal extends ConsumerStatefulWidget {
  final VoidCallback? onSubmitted;

  const PermissionFormModal({super.key, this.onSubmitted});

  @override
  ConsumerState<PermissionFormModal> createState() =>
      _PermissionFormModalState();
}

class _PermissionFormModalState extends ConsumerState<PermissionFormModal> {
  DateTime _date = DateTime.now();
  String _permType = 'early'; // 'late' (تأخير صباحي) | 'early' (انصراف مبكر)
  final _reasonController = TextEditingController();
  String? _error;
  bool _isSubmitting = false;
  String? _selectedBranchId;
  String? _selectedBranchName;

  @override
  void initState() {
    super.initState();
    final activeBranch = ref.read(activeBranchFilterProvider);
    final user = ref.read(authProvider).user;
    if (!activeBranch.isAllBranches &&
        activeBranch.selectedBranchId.isNotEmpty) {
      _selectedBranchId = activeBranch.selectedBranchId;
      _selectedBranchName = activeBranch.selectedBranchName;
    } else if (user != null) {
      if (user.branches.isNotEmpty) {
        _selectedBranchId = (user.branchId != null && user.branchId!.isNotEmpty)
            ? user.branchId
            : user.branches.first.id;
        _selectedBranchName =
            (user.branchName != null && user.branchName!.isNotEmpty)
            ? user.branchName
            : user.branches.first.name;
      } else {
        _selectedBranchId = user.branchId;
        _selectedBranchName = user.branchName;
      }
    }
  }

  Future<void> _pickDate(PayrollCycleRange cycleRange) async {
    final first = DateTime(
      cycleRange.startDateTime.year,
      cycleRange.startDateTime.month,
      cycleRange.startDateTime.day,
    );
    final last = DateTime(
      cycleRange.endDateTime.year,
      cycleRange.endDateTime.month,
      cycleRange.endDateTime.day,
    );
    DateTime init = DateTime(_date.year, _date.month, _date.day);
    if (init.isBefore(first)) init = first;
    if (init.isAfter(last)) init = last;

    final picked = await showDatePicker(
      context: context,
      initialDate: init,
      firstDate: first,
      lastDate: last,
    );
    if (picked != null) {
      setState(() => _date = picked);
    }
  }

  Future<void> _submit(
    double policyAllowedHours,
    int maxAllowedCount,
    int usedCount,
    PayrollCycleRange cycleRange,
    List<PermissionRequest> mergedPerms,
  ) async {
    final user = ref.read(authProvider).user;
    if (user != null &&
        user.branches.length > 1 &&
        (_selectedBranchId == null || _selectedBranchId!.isEmpty)) {
      setState(
        () => _error = '⚠️ يرجى تحديد الفرع التابع له هذا الطلب حتى يتلقاه مدير الفرع للاعتماد',
      );
      return;
    }

    if (!cycleRange.containsDate(_date)) {
      setState(
        () => _error =
            '⚠️ تاريخ الإذن يقع خارج نطاق الدورة السارية (${cycleRange.startDate} إلى ${cycleRange.endDate}).',
      );
      return;
    }

    final reason = _reasonController.text.trim();
    if (reason.isEmpty) {
      setState(() => _error = 'يرجى كتابة سبب الإذن وتفاصيل الخروج');
      return;
    }

    if (usedCount >= maxAllowedCount) {
      setState(
        () => _error =
            '⛔ لقد استنفدت الحد الأقصى المسموح به للأذونات ($maxAllowedCount إذن) في هذه الدورة. لإصدار إذن استثنائي يرجى الرجوع إلى مدير الفرع أو الإدارة العليا.',
      );
      return;
    }

    final hasSameDayActive = mergedPerms.any(
      (p) =>
          !p.isExceptional &&
          p.status != RequestStatus.rejected &&
          p.status != RequestStatus.cancelled &&
          p.date.year == _date.year &&
          p.date.month == _date.month &&
          p.date.day == _date.day,
    );
    if (hasSameDayActive) {
      setState(
        () => _error = '⚠️ يوجد بالفعل إذن نشط مسجل لك في هذا التاريخ. لا يمكن إرسال أكثر من إذن في نفس اليوم.',
      );
      return;
    }

    setState(() {
      _error = null;
      _isSubmitting = true;
    });

    final empId = user?.id ?? '';

    // حساب توقيت متطابق مع سياسة الساعات المعتمدة (بما في ذلك الكسور مثل 1.5 ساعة)
    final startTotalMins = (_permType == 'late' ? 8 : 14) * 60;
    final durMins = (policyAllowedHours * 60).round().clamp(30, 480);
    final endTotalMins = (startTotalMins + durMins) % (24 * 60);
    final exitTimeStr =
        '${(startTotalMins ~/ 60).toString().padLeft(2, '0')}:${(startTotalMins % 60).toString().padLeft(2, '0')}';
    final returnTimeStr =
        '${(endTotalMins ~/ 60).toString().padLeft(2, '0')}:${(endTotalMins % 60).toString().padLeft(2, '0')}';

    final newReq = PermissionRequest(
      id: 'req_perm_${DateTime.now().millisecondsSinceEpoch}',
      employeeId: empId,
      branchId: _selectedBranchId ?? user?.branchId,
      branchName: _selectedBranchName ?? user?.branchName,
      date: _date,
      exitTime: exitTimeStr,
      returnTime: returnTimeStr,
      hours: policyAllowedHours,
      isDeducted: false,
      isExceptional: false,
      permType: _permType,
      reason: reason,
      status: RequestStatus.pending,
      createdAt: DateTime.now(),
    );

    try {
      await ref
          .read(requestsProvider.notifier)
          .addPermission(newReq, user: user);
      widget.onSubmitted?.call();

      if (mounted) {
        Navigator.pop(context);
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text(
              '✅ تم إرسال طلب إذن الخروج إلى مدير الفرع والإدارة بنجاح وفق شروط اللائحة',
            ),
            backgroundColor: AppColors.primary,
          ),
        );
      }
    } catch (err) {
      if (mounted) {
        setState(() {
          _error = err.toString().replaceFirst('Exception: ', '');
          _isSubmitting = false;
        });
      }
    }
  }

  @override
  void dispose() {
    _reasonController.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final user = ref.watch(authProvider).user;
    final activeBranch = ref.watch(activeBranchFilterProvider);
    final isLockedBranch =
        !activeBranch.isAllBranches && activeBranch.selectedBranchId.isNotEmpty;
    final empData = ref.watch(employeeDataProvider);
    final reqPerms = ref.watch(requestsProvider).permissions;
    final orgSettings = empData.snapshot?.orgSettings ?? {};
    final permPolicy = orgSettings['permissionPolicy'] is Map
        ? Map<String, dynamic>.from(orgSettings['permissionPolicy'] as Map)
        : {};

    // قراءة الشروط الموضوعة من قبل الإدارة ديناميكياً وتطبيق دورة الشهر الفعلية
    final policyAllowedHours =
        double.tryParse(
          permPolicy['maxHoursPerPermission']?.toString() ?? '2',
        ) ??
        2.0;
    final maxAllowedCount =
        int.tryParse(permPolicy['maxPermissionsPerMonth']?.toString() ?? '2') ??
        2;

    final effectiveCycleOrgSettings = Map<String, dynamic>.from(orgSettings);
    if (permPolicy['cycleStartDay'] != null) {
      effectiveCycleOrgSettings['payrollPayoutStartDay'] =
          permPolicy['cycleStartDay'];
    }
    if (permPolicy['cycleEndDay'] != null) {
      effectiveCycleOrgSettings['payrollPayoutEndDay'] =
          permPolicy['cycleEndDay'];
    }
    final cycleRange = PeriodCycleService.getCycleDateRange(
      PeriodCycleService.getActivePayrollMonth(effectiveCycleOrgSettings),
      effectiveCycleOrgSettings,
    );

    // دمج أذونات الخادم مع الأذونات المحلية لمنع أي إرسال مكرر قبل مزامنة اللقطة
    final mergedMap = <String, PermissionRequest>{};
    for (final p in reqPerms) {
      mergedMap[p.id] = p;
    }
    for (final p
        in (empData.snapshot?.permissions ?? const <PermissionRequest>[])) {
      mergedMap[p.id] = p;
    }
    final mergedPerms = mergedMap.values.toList();

    // حساب كافة الأذونات العادية النشطة (المعتمدة + قيد الانتظار) داخل الدورة الحالية
    final usedCount = mergedPerms
        .where(
          (p) =>
              !p.isExceptional &&
              p.status != RequestStatus.rejected &&
              p.status != RequestStatus.cancelled &&
              cycleRange.containsDate(p.date),
        )
        .length;
    final remainingCount = (maxAllowedCount - usedCount).clamp(
      0,
      maxAllowedCount,
    );

    return Container(
      padding: EdgeInsets.only(
        top: 20,
        left: 20,
        right: 20,
        bottom: MediaQuery.of(context).viewInsets.bottom + 20,
      ),
      decoration: BoxDecoration(
        color:
            Theme.of(context).cardTheme.color ??
            (isDark ? AppColors.darkSurface : Colors.white),
        borderRadius: const BorderRadius.vertical(top: Radius.circular(24)),
      ),
      child: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              mainAxisAlignment: MainAxisAlignment.spaceBetween,
              children: [
                Row(
                  children: [
                    const Icon(
                      Icons.timer_outlined,
                      color: AppColors.warning,
                      size: 22,
                    ),
                    const SizedBox(width: 8),
                    Text(
                      'طلب إذن خروج / استئذان مؤقت',
                      style: TextStyle(
                        fontWeight: FontWeight.bold,
                        fontSize: 16,
                        color: isDark ? Colors.white : const Color(0xFF0F172A),
                      ),
                    ),
                  ],
                ),
                Container(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 8,
                    vertical: 3,
                  ),
                  decoration: BoxDecoration(
                    color: AppColors.warning.withValues(
                      alpha: isDark ? 0.2 : 0.1,
                    ),
                    borderRadius: BorderRadius.circular(8),
                    border: Border.all(
                      color: AppColors.warning.withValues(alpha: 0.3),
                    ),
                  ),
                  child: Text(
                    'المستهلك: $usedCount من $maxAllowedCount إذن',
                    style: const TextStyle(
                      fontSize: 11,
                      fontWeight: FontWeight.bold,
                      color: AppColors.warning,
                    ),
                  ),
                ),
              ],
            ),
            Divider(
              height: 20,
              color: isDark ? AppColors.darkBorder : const Color(0xFFE2E8F0),
            ),

            if (_error != null) ...[
              Container(
                padding: const EdgeInsets.all(10),
                margin: const EdgeInsets.only(bottom: 14),
                decoration: BoxDecoration(
                  color: AppColors.danger.withValues(alpha: 0.15),
                  borderRadius: BorderRadius.circular(10),
                ),
                child: Text(
                  _error!,
                  style: const TextStyle(
                    color: AppColors.danger,
                    fontSize: 12,
                    fontWeight: FontWeight.bold,
                  ),
                ),
              ),
            ],

            if (user != null &&
                (isLockedBranch ||
                    user.isMultiBranch ||
                    user.branches.length > 1)) ...[
              Text(
                'الفرع التابع له الطلب (مدير الفرع المعني) *',
                style: TextStyle(
                  fontSize: 12,
                  fontWeight: FontWeight.bold,
                  color: isDark ? Colors.white70 : const Color(0xFF334155),
                ),
              ),
              const SizedBox(height: 6),
              if (isLockedBranch)
                Container(
                  width: double.infinity,
                  padding: const EdgeInsets.symmetric(
                    horizontal: 14,
                    vertical: 12,
                  ),
                  decoration: BoxDecoration(
                    color: isDark
                        ? AppColors.darkSurface
                        : const Color(0xFFF1F5F9),
                    borderRadius: BorderRadius.circular(10),
                    border: Border.all(
                      color: AppColors.primary.withValues(alpha: 0.35),
                    ),
                  ),
                  child: Row(
                    children: [
                      const Icon(
                        Icons.lock_outline_rounded,
                        size: 18,
                        color: AppColors.primary,
                      ),
                      const SizedBox(width: 8),
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              '📍 فرع: ${_selectedBranchName ?? activeBranch.selectedBranchName}',
                              style: TextStyle(
                                fontWeight: FontWeight.bold,
                                fontSize: 13,
                                color: isDark
                                    ? Colors.white
                                    : const Color(0xFF0F172A),
                              ),
                            ),
                            const SizedBox(height: 2),
                            Text(
                              '🔒 مثبت تلقائياً بناءً على الفرع المختار بالواجهة (لا يمكن التبديل إلا في وضع كافة الفروع)',
                              style: TextStyle(
                                fontSize: 10.5,
                                color: isDark
                                    ? Colors.white60
                                    : const Color(0xFF64748B),
                              ),
                            ),
                          ],
                        ),
                      ),
                    ],
                  ),
                )
              else
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 12),
                  decoration: BoxDecoration(
                    color: isDark
                        ? AppColors.darkSurface
                        : const Color(0xFFF8FAFC),
                    borderRadius: BorderRadius.circular(10),
                    border: Border.all(
                      color: isDark
                          ? AppColors.darkBorder
                          : const Color(0xFFE2E8F0),
                    ),
                  ),
                  child: DropdownButtonHideUnderline(
                    child: DropdownButton<String>(
                      isExpanded: true,
                      value:
                          (_selectedBranchId != null &&
                              user.branches.any(
                                (b) => b.id == _selectedBranchId,
                              ))
                          ? _selectedBranchId
                          : (user.branches.isNotEmpty
                                ? user.branches.first.id
                                : null),
                      items: user.branches
                          .map(
                            (b) => DropdownMenuItem<String>(
                              value: b.id,
                              child: Text(
                                '📍 فرع: ${b.name}',
                                style: const TextStyle(
                                  fontWeight: FontWeight.bold,
                                  fontSize: 13,
                                ),
                              ),
                            ),
                          )
                          .toList(),
                      onChanged: (val) {
                        if (val != null) {
                          AppHapticService.selectionClick();
                          setState(() {
                            _selectedBranchId = val;
                            final match = user.branches.where(
                              (b) => b.id == val,
                            );
                            if (match.isNotEmpty) {
                              _selectedBranchName = match.first.name;
                            }
                          });
                        }
                      },
                    ),
                  ),
                ),
              const SizedBox(height: 14),
            ],

            // 🔒 بطاقة سياسة الإدارة الديناميكية المعتمدة (تمنع التعديل اليدوي على الساعات وتتغير بتغير إعدادات السيرفر)
            Container(
              padding: const EdgeInsets.all(12),
              decoration: BoxDecoration(
                color: isDark
                    ? AppColors.primary.withValues(alpha: 0.15)
                    : const Color(0xFFEFF6FF),
                borderRadius: BorderRadius.circular(14),
                border: Border.all(
                  color: isDark
                      ? AppColors.primary.withValues(alpha: 0.3)
                      : const Color(0xFFBFDBFE),
                ),
              ),
              child: Row(
                children: [
                  const Icon(
                    Icons.verified_user_rounded,
                    color: AppColors.primary,
                    size: 20,
                  ),
                  const SizedBox(width: 10),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          'مدة الإذن محددة نظامياً وفق لائحة الإدارة',
                          style: TextStyle(
                            fontSize: 12,
                            fontWeight: FontWeight.bold,
                            color: isDark
                                ? Colors.white
                                : const Color(0xFF1E3A8A),
                          ),
                        ),
                        const SizedBox(height: 2),
                        Text(
                          'المدة المعتمدة: ${policyAllowedHours.toStringAsFixed(1)} ساعة • المتبقي: $remainingCount من $maxAllowedCount إذن\nالدورة: ${cycleRange.startDate} ➔ ${cycleRange.endDate}',
                          style: TextStyle(
                            fontSize: 11,
                            color: isDark
                                ? Colors.grey.shade300
                                : const Color(0xFF3B82F6),
                          ),
                        ),
                      ],
                    ),
                  ),
                ],
              ),
            ),
            const SizedBox(height: 16),

            // نوع الإذن
            Text(
              'نوع الإذن المطلوب',
              style: TextStyle(
                fontSize: 12,
                fontWeight: FontWeight.bold,
                color: isDark ? Colors.white70 : const Color(0xFF334155),
              ),
            ),
            const SizedBox(height: 8),
            Row(
              children: [
                Expanded(
                  child: InkWell(
                    onTap: () => setState(() => _permType = 'early'),
                    borderRadius: BorderRadius.circular(12),
                    child: Container(
                      padding: const EdgeInsets.symmetric(vertical: 10),
                      decoration: BoxDecoration(
                        color: _permType == 'early'
                            ? AppColors.warning.withValues(
                                alpha: isDark ? 0.3 : 0.15,
                              )
                            : (isDark
                                  ? Colors.black.withValues(alpha: 0.25)
                                  : const Color(0xFFF1F5F9)),
                        borderRadius: BorderRadius.circular(12),
                        border: Border.all(
                          color: _permType == 'early'
                              ? AppColors.warning
                              : (isDark
                                    ? AppColors.darkBorder
                                    : const Color(0xFFE2E8F0)),
                          width: _permType == 'early' ? 1.5 : 1.0,
                        ),
                      ),
                      child: Center(
                        child: Text(
                          '🚪 خروج وانصراف مبكر',
                          style: TextStyle(
                            fontSize: 12,
                            fontWeight: FontWeight.bold,
                            color: _permType == 'early'
                                ? AppColors.warning
                                : (isDark
                                      ? Colors.white70
                                      : const Color(0xFF475569)),
                          ),
                        ),
                      ),
                    ),
                  ),
                ),
                const SizedBox(width: 10),
                Expanded(
                  child: InkWell(
                    onTap: () => setState(() => _permType = 'late'),
                    borderRadius: BorderRadius.circular(12),
                    child: Container(
                      padding: const EdgeInsets.symmetric(vertical: 10),
                      decoration: BoxDecoration(
                        color: _permType == 'late'
                            ? AppColors.warning.withValues(
                                alpha: isDark ? 0.3 : 0.15,
                              )
                            : (isDark
                                  ? Colors.black.withValues(alpha: 0.25)
                                  : const Color(0xFFF1F5F9)),
                        borderRadius: BorderRadius.circular(12),
                        border: Border.all(
                          color: _permType == 'late'
                              ? AppColors.warning
                              : (isDark
                                    ? AppColors.darkBorder
                                    : const Color(0xFFE2E8F0)),
                          width: _permType == 'late' ? 1.5 : 1.0,
                        ),
                      ),
                      child: Center(
                        child: Text(
                          '⏳ تأخير حضور صباحي',
                          style: TextStyle(
                            fontSize: 12,
                            fontWeight: FontWeight.bold,
                            color: _permType == 'late'
                                ? AppColors.warning
                                : (isDark
                                      ? Colors.white70
                                      : const Color(0xFF475569)),
                          ),
                        ),
                      ),
                    ),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 16),

            // تاريخ الإذن
            ListTile(
              tileColor: isDark
                  ? Colors.black.withValues(alpha: 0.25)
                  : const Color(0xFFF1F5F9),
              shape: RoundedRectangleBorder(
                borderRadius: BorderRadius.circular(12),
                side: BorderSide(
                  color: isDark
                      ? AppColors.darkBorder
                      : const Color(0xFFE2E8F0),
                ),
              ),
              leading: const Icon(
                Icons.calendar_today,
                size: 20,
                color: AppColors.warning,
              ),
              title: Text(
                'تاريخ الإذن المطلوب',
                style: TextStyle(
                  fontSize: 11,
                  color: isDark ? Colors.grey : const Color(0xFF64748B),
                ),
              ),
              subtitle: Text(
                DateFormat('yyyy/MM/dd').format(_date),
                style: TextStyle(
                  fontWeight: FontWeight.bold,
                  fontSize: 13.5,
                  color: isDark ? Colors.white : const Color(0xFF0F172A),
                ),
              ),
              trailing: const Icon(Icons.arrow_forward_ios, size: 14),
              onTap: () => _pickDate(cycleRange),
            ),
            const SizedBox(height: 16),

            // سبب الاستئذان
            Text(
              'سبب الاستئذان',
              style: TextStyle(
                fontSize: 12,
                fontWeight: FontWeight.bold,
                color: isDark ? Colors.white70 : const Color(0xFF334155),
              ),
            ),
            const SizedBox(height: 8),
            TextField(
              controller: _reasonController,
              maxLines: 2,
              decoration: InputDecoration(
                hintText: 'مثال: ظرف عائلي طارئ أو مراجعة بنكية أو طبية...',
                filled: true,
                fillColor: isDark
                    ? Colors.black.withValues(alpha: 0.25)
                    : const Color(0xFFF8FAFC),
                border: OutlineInputBorder(
                  borderRadius: BorderRadius.circular(12),
                  borderSide: BorderSide(
                    color: isDark
                        ? AppColors.darkBorder
                        : const Color(0xFFE2E8F0),
                  ),
                ),
              ),
            ),
            const SizedBox(height: 20),

            // زر الإرسال
            SizedBox(
              width: double.infinity,
              height: 48,
              child: ElevatedButton.icon(
                onPressed: (_isSubmitting || remainingCount <= 0)
                    ? null
                    : () => _submit(
                        policyAllowedHours,
                        maxAllowedCount,
                        usedCount,
                        cycleRange,
                        mergedPerms,
                      ),
                style: ElevatedButton.styleFrom(
                  backgroundColor: remainingCount <= 0
                      ? Colors.grey
                      : AppColors.warning,
                  foregroundColor: Colors.white,
                  shape: RoundedRectangleBorder(
                    borderRadius: BorderRadius.circular(12),
                  ),
                ),
                icon: _isSubmitting
                    ? const SizedBox(
                        width: 18,
                        height: 18,
                        child: CircularProgressIndicator(
                          strokeWidth: 2,
                          color: Colors.white,
                        ),
                      )
                    : Icon(
                        remainingCount <= 0
                            ? Icons.lock_outline
                            : Icons.send_rounded,
                        size: 18,
                      ),
                label: Text(
                  remainingCount <= 0
                      ? 'استنفدت رصيد الدورة (الإذن الاستثنائي عبر المدير فقط)'
                      : 'إرسال طلب الإذن لمدير الفرع',
                  style: const TextStyle(
                    fontSize: 13.5,
                    fontWeight: FontWeight.bold,
                  ),
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}
