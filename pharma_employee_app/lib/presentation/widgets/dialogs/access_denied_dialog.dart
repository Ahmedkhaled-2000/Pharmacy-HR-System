import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../../core/constants/app_colors.dart';
import '../../../core/services/mobile_permission_service.dart';
import '../../../data/repositories/employee_repository.dart';
import '../../providers/auth_provider.dart';
import '../../providers/employee_data_provider.dart';

/// ⛔ نافذة منبثقة تفاعلية راقية لإشعار الموظف بعدم وجود صلاحية لدخول الشاشة مع إتاحة إرسال طلب حقيقي للإدارة العليا
class AccessDeniedDialog extends StatelessWidget {
  final String screenKey;
  final String? customTitle;
  final String? customMessage;

  const AccessDeniedDialog({
    super.key,
    required this.screenKey,
    this.customTitle,
    this.customMessage,
  });

  /// دالة مساعدة سريعة لإظهار النافذة بلمسة واحدة
  static Future<void> show(
    BuildContext context, {
    required String screenKey,
    String? customTitle,
    String? customMessage,
  }) async {
    HapticFeedback.mediumImpact();

    return showDialog<void>(
      context: context,
      barrierDismissible: true,
      builder: (_) => AccessDeniedDialog(
        screenKey: screenKey,
        customTitle: customTitle,
        customMessage: customMessage,
      ),
    );
  }

  /// نافذة تفاعلية لرفع طلب إتاحة صلاحية حقيقي للإدارة العليا عبر /requests/submit
  static Future<void> showUnlockRequestSheet(
    BuildContext context, {
    required String screenKey,
    String? customTitle,
  }) async {
    final screenTitle = customTitle ?? MobilePermissionService.getScreenTitle(screenKey);
    final canonicalKey = MobilePermissionService.canonicalKey(screenKey) ?? screenKey;

    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.transparent,
      builder: (sheetCtx) => _PermissionUnlockBottomSheet(
        screenKey: screenKey,
        canonicalKey: canonicalKey,
        screenTitle: screenTitle,
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final screenTitle = customTitle ?? MobilePermissionService.getScreenTitle(screenKey);
    final screenIcon = MobilePermissionService.getScreenIcon(screenKey);

    return Dialog(
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(22)),
      elevation: 12,
      backgroundColor: isDark ? AppColors.darkSurface : Colors.white,
      insetPadding: const EdgeInsets.symmetric(horizontal: 24, vertical: 24),
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 22, vertical: 24),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            // 🛡️ أيقونة الدرع والقفل التفاعلية
            Container(
              width: 72,
              height: 72,
              decoration: BoxDecoration(
                shape: BoxShape.circle,
                gradient: const LinearGradient(
                  colors: [Color(0xFFEF4444), Color(0xFFDC2626)],
                  begin: Alignment.topLeft,
                  end: Alignment.bottomRight,
                ),
                boxShadow: [
                  BoxShadow(
                    color: const Color(0xFFEF4444).withValues(alpha: 0.35),
                    blurRadius: 16,
                    offset: const Offset(0, 6),
                  ),
                ],
              ),
              child: Stack(
                alignment: Alignment.center,
                children: [
                  const Icon(
                    Icons.shield_rounded,
                    color: Colors.white,
                    size: 40,
                  ),
                  Positioned(
                    bottom: 12,
                    right: 12,
                    child: Container(
                      padding: const EdgeInsets.all(3),
                      decoration: const BoxDecoration(
                        color: Colors.white,
                        shape: BoxShape.circle,
                      ),
                      child: const Icon(
                        Icons.lock_rounded,
                        color: Color(0xFFDC2626),
                        size: 16,
                      ),
                    ),
                  ),
                ],
              ),
            ),

            const SizedBox(height: 18),

            // عنوان النافذة الرئيسي
            const Text(
              '⛔ وصول غير مصرح به',
              style: TextStyle(
                fontSize: 18.5,
                fontWeight: FontWeight.w900,
                color: Color(0xFFDC2626),
                letterSpacing: -0.3,
              ),
              textAlign: TextAlign.center,
            ),

            const SizedBox(height: 8),

            // الشارة التوضيحية للشاشة المحظورة
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 6),
              decoration: BoxDecoration(
                color: isDark ? const Color(0xFF262626) : const Color(0xFFF1F5F9),
                borderRadius: BorderRadius.circular(99),
                border: Border.all(
                  color: isDark ? const Color(0xFF404040) : const Color(0xFFCBD5E1),
                ),
              ),
              child: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text(screenIcon, style: const TextStyle(fontSize: 14)),
                  const SizedBox(width: 6),
                  Text(
                    screenTitle,
                    style: TextStyle(
                      fontSize: 13,
                      fontWeight: FontWeight.w800,
                      color: isDark ? Colors.white : const Color(0xFF1E293B),
                    ),
                  ),
                ],
              ),
            ),

            const SizedBox(height: 14),

            // نص التوضيح الودود
            Text(
              customMessage ??
                  'عذراً، تم تعطيل صلاحية الدخول إلى [$screenTitle] لحسابك بواسطة الإدارة العليا.',
              style: TextStyle(
                fontSize: 14,
                fontWeight: FontWeight.w600,
                color: isDark ? const Color(0xFFD1D5DB) : const Color(0xFF475569),
                height: 1.5,
              ),
              textAlign: TextAlign.center,
            ),

            const SizedBox(height: 6),

            Text(
              'إذا كنت بحاجة للوصول إلى هذه الشاشة لإنجاز مهامك، يرجى مراجعة مدير الفرع أو إدارة الموارد البشرية.',
              style: TextStyle(
                fontSize: 12,
                fontWeight: FontWeight.w500,
                color: isDark ? const Color(0xFF9CA3AF) : const Color(0xFF64748B),
                height: 1.4,
              ),
              textAlign: TextAlign.center,
            ),

            const SizedBox(height: 22),

            // أزرار الإجراءات
            Row(
              children: [
                // زر طلب فتح الصلاحية الفعلي المرسل للإدارة العليا
                Expanded(
                  child: OutlinedButton.icon(
                    onPressed: () {
                      final nav = Navigator.of(context);
                      final parentCtx = nav.context;
                      nav.pop();
                      AccessDeniedDialog.showUnlockRequestSheet(
                        parentCtx,
                        screenKey: screenKey,
                        customTitle: customTitle,
                      );
                    },
                    icon: const Icon(Icons.send_rounded, size: 16),
                    label: const Text(
                      'طلب إتاحة',
                      style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w800),
                    ),
                    style: OutlinedButton.styleFrom(
                      foregroundColor: const Color(0xFF059669),
                      side: const BorderSide(color: Color(0xFF059669), width: 1.3),
                      padding: const EdgeInsets.symmetric(vertical: 12),
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(10),
                      ),
                    ),
                  ),
                ),

                const SizedBox(width: 10),

                // زر الإغلاق الأساسي
                Expanded(
                  child: ElevatedButton(
                    onPressed: () => Navigator.of(context).pop(),
                    style: ElevatedButton.styleFrom(
                      backgroundColor: const Color(0xFFDC2626),
                      foregroundColor: Colors.white,
                      elevation: 2,
                      padding: const EdgeInsets.symmetric(vertical: 12),
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(10),
                      ),
                    ),
                    child: const Text(
                      'حسناً، فهمت',
                      style: TextStyle(fontSize: 13.5, fontWeight: FontWeight.w900),
                    ),
                  ),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}

class _PermissionUnlockBottomSheet extends ConsumerStatefulWidget {
  final String screenKey;
  final String canonicalKey;
  final String screenTitle;

  const _PermissionUnlockBottomSheet({
    required this.screenKey,
    required this.canonicalKey,
    required this.screenTitle,
  });

  @override
  ConsumerState<_PermissionUnlockBottomSheet> createState() =>
      _PermissionUnlockBottomSheetState();
}

class _PermissionUnlockBottomSheetState
    extends ConsumerState<_PermissionUnlockBottomSheet> {
  final TextEditingController _reasonCtrl = TextEditingController();
  String _durationMode = 'hours';
  int _durationValue = 2;
  bool _submitting = false;

  @override
  void dispose() {
    _reasonCtrl.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    final user =
        ref.read(employeeDataProvider).snapshot?.user ??
        ref.read(authProvider).user;
    if (user == null) return;
    setState(() => _submitting = true);
    try {
      final repo = ref.read(employeeRepositoryProvider);
      final reasonText = _reasonCtrl.text.trim().isNotEmpty
          ? _reasonCtrl.text.trim()
          : 'أرجو إتاحة صلاحية (${widget.screenTitle}) لإنجاز مهام العمل';
      final reqId = 'req_unlock_${DateTime.now().millisecondsSinceEpoch}';
      final ok = await repo.submitRequestToServer(
        user: user,
        requestType: 'mobile_permission_unlock',
        reqId: reqId,
        reason: reasonText,
        details: 'طلب إتاحة صلاحية: ${widget.screenTitle} • $reasonText',
        extraPayload: {
          'permissionKey': widget.canonicalKey,
          'permissionLabel': widget.screenTitle,
          'screenKey': widget.screenKey,
          'requestedDurationMode': _durationMode,
          'requestedDurationValue': _durationMode == 'permanent' ? null : _durationValue,
          'targetApproval': 'admin_only',
          'isDirectToAdmin': true,
        },
      );
      if (!mounted) return;
      Navigator.of(context).pop();
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            ok
                ? '✅ تم إرسال طلب إتاحة [${widget.screenTitle}] للإدارة العليا بنجاح'
                : '⚠️ تم حفظ الطلب مؤقتاً وسيتم إرساله تلقائياً عند توفر الاتصال',
            style: const TextStyle(fontWeight: FontWeight.bold),
          ),
          backgroundColor: ok ? const Color(0xFF059669) : const Color(0xFFD97706),
          behavior: SnackBarBehavior.floating,
        ),
      );
    } catch (e) {
      if (!mounted) return;
      setState(() => _submitting = false);
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text('تعذر إرسال الطلب: $e'),
          backgroundColor: const Color(0xFFDC2626),
        ),
      );
    }
  }

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final bottomInset = MediaQuery.of(context).viewInsets.bottom;

    return Container(
      padding: EdgeInsets.fromLTRB(20, 16, 20, 20 + bottomInset),
      decoration: BoxDecoration(
        color: isDark ? AppColors.darkSurface : Colors.white,
        borderRadius: const BorderRadius.vertical(top: Radius.circular(24)),
      ),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Center(
            child: Container(
              width: 42,
              height: 4,
              decoration: BoxDecoration(
                color: Colors.grey.shade400,
                borderRadius: BorderRadius.circular(4),
              ),
            ),
          ),
          const SizedBox(height: 14),
          Row(
            children: [
              Container(
                padding: const EdgeInsets.all(8),
                decoration: BoxDecoration(
                  color: const Color(0xFFECFDF5),
                  borderRadius: BorderRadius.circular(10),
                ),
                child: const Icon(Icons.vpn_key_rounded, color: Color(0xFF059669)),
              ),
              const SizedBox(width: 10),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    const Text(
                      'طلب إتاحة صلاحية من الإدارة العليا',
                      style: TextStyle(fontSize: 15, fontWeight: FontWeight.w900),
                    ),
                    Text(
                      widget.screenTitle,
                      style: const TextStyle(
                        fontSize: 12,
                        fontWeight: FontWeight.bold,
                        color: Color(0xFF059669),
                      ),
                    ),
                  ],
                ),
              ),
            ],
          ),
          const SizedBox(height: 14),
          const Text(
            'المدة المقترحة للإتاحة (تُراجع وتُحدد من الإدارة العليا):',
            style: TextStyle(fontSize: 12, fontWeight: FontWeight.bold),
          ),
          const SizedBox(height: 8),
          Wrap(
            spacing: 8,
            runSpacing: 8,
            children: [
              _durChip('30 دقيقة', 'minutes', 30),
              _durChip('ساعتان', 'hours', 2),
              _durChip('يوم كامل (24 س)', 'hours', 24),
              _durChip('3 أيام', 'days', 3),
              _durChip('إتاحة دائمة', 'permanent', 0),
            ],
          ),
          const SizedBox(height: 12),
          TextField(
            controller: _reasonCtrl,
            maxLines: 2,
            decoration: InputDecoration(
              labelText: 'سبب طلب الإتاحة',
              hintText: 'اكتب سبب احتياجك لهذه الصلاحية...',
              border: OutlineInputBorder(borderRadius: BorderRadius.circular(12)),
            ),
          ),
          const SizedBox(height: 16),
          SizedBox(
            width: double.infinity,
            height: 48,
            child: ElevatedButton.icon(
              onPressed: _submitting ? null : _submit,
              icon: _submitting
                  ? const SizedBox(
                      width: 16,
                      height: 16,
                      child: CircularProgressIndicator(
                        strokeWidth: 2,
                        color: Colors.white,
                      ),
                    )
                  : const Icon(Icons.send_rounded, size: 18),
              label: Text(
                _submitting ? 'جاري الإرسال...' : 'إرسال طلب الإتاحة للإدارة العليا',
                style: const TextStyle(fontWeight: FontWeight.w800),
              ),
              style: ElevatedButton.styleFrom(
                backgroundColor: const Color(0xFF059669),
                foregroundColor: Colors.white,
                shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
              ),
            ),
          ),
        ],
      ),
    );
  }

  Widget _durChip(String label, String mode, int val) {
    final selected = _durationMode == mode && _durationValue == val;
    return ChoiceChip(
      label: Text(
        label,
        style: TextStyle(
          fontSize: 11.5,
          fontWeight: selected ? FontWeight.bold : FontWeight.w500,
          color: selected ? Colors.white : const Color(0xFF334155),
        ),
      ),
      selected: selected,
      selectedColor: const Color(0xFF059669),
      onSelected: (_) => setState(() {
        _durationMode = mode;
        _durationValue = val;
      }),
    );
  }
}
