import 'dart:async';
import 'dart:io';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';
import 'package:cached_network_image/cached_network_image.dart';

import '../../../core/constants/app_colors.dart';
import '../../../core/services/branch_network_auth_service.dart';
import '../../../core/services/face_embedding_service.dart';
import '../../../core/services/app_realtime_socket_service.dart';
import '../../../core/services/mobile_permission_service.dart';
import '../../widgets/dialogs/access_denied_dialog.dart';
import '../../../data/models/branch_model.dart';
import '../../../data/models/user_model.dart';
import '../../../data/repositories/employee_repository.dart';
import '../../providers/auth_provider.dart';
import '../../providers/employee_data_provider.dart';
import '../../widgets/biometrics/face_camera_scanner_modal.dart';

class BiometricKioskScreen extends ConsumerStatefulWidget {
  const BiometricKioskScreen({super.key});

  /// فحص صلاحية تبديل الفرع في الكشك (مسموح فقط للموظف متعدد الفروع أو الإدارة العليا)
  static bool canUserSwitchBranch(UserModel? user, {String? userRole}) {
    if (user == null) return false;
    final r = (userRole ?? (user.permissions.canEditShift ? 'admin' : ''))
        .toLowerCase();
    if (r == 'admin' || r == 'owner') {
      return true;
    }
    if (user.isMultiBranch || user.branches.length > 1) {
      return true;
    }
    return false;
  }

  @override
  ConsumerState<BiometricKioskScreen> createState() =>
      _BiometricKioskScreenState();
}

class _BiometricKioskScreenState extends ConsumerState<BiometricKioskScreen> {
  String _inputCode = '';
  Timer? _clockTimer;
  DateTime _currentClock = DateTime.now();
  bool _isPunching = false;
  String _selectedKioskBranchId = '';

  // حالة تقييد وفحص IP راوتر الفرع
  String? _currentDeviceIp;
  bool _isCheckingIp = true;
  IpAuthResult? _ipAuthResult;

  @override
  void initState() {
    super.initState();
    _clockTimer = Timer.periodic(const Duration(seconds: 1), (_) {
      if (mounted) {
        setState(() => _currentClock = DateTime.now());
      }
    });

    final user = ref.read(authProvider).user;
    _selectedKioskBranchId =
        user?.branchId ??
        (user?.branches.isNotEmpty == true ? user!.branches.first.id : '');

    WidgetsBinding.instance.addPostFrameCallback((_) {
      final snap = ref.read(employeeDataProvider).snapshot;
      final curUser = ref.read(authProvider).user;
      if (!MobilePermissionService.canAccess('kiosk', user: curUser, orgSettings: snap?.orgSettings)) {
        if (mounted) {
          Navigator.of(context).maybePop();
          AccessDeniedDialog.show(context, screenKey: 'kiosk');
        }
        return;
      }
      _checkBranchIpAuth();
      _preloadBranchFaceDescriptors();
    });
  }

  /// 🧬 تحميل واستباق بصمات موظفي الفرع في الخلفية لمنع أي تأخير في ماسح الوجه
  Future<void> _preloadBranchFaceDescriptors() async {
    try {
      final repo = ref.read(employeeRepositoryProvider);
      await repo.preloadFaceDescriptors(branchId: _selectedKioskBranchId);
    } catch (e) {
      debugPrint('[Kiosk] Preload branch face descriptors note: $e');
    }
  }

  @override
  void dispose() {
    _clockTimer?.cancel();
    super.dispose();
  }

  /// فحص مطابقة عنوان الـ IP الحالي مع راوتر الفرع المعتمد
  Future<void> _checkBranchIpAuth() async {
    if (!mounted) return;
    setState(() => _isCheckingIp = true);

    final ip = await BranchNetworkAuthService.getCurrentPublicIp(
      forceRefresh: true,
    );
    final snapshot = ref.read(employeeDataProvider).snapshot;
    final allBranches = snapshot?.allBranches ?? [];

    BranchModel? targetBranch;
    for (final b in allBranches) {
      if (b.id == _selectedKioskBranchId) {
        targetBranch = b;
        break;
      }
    }
    targetBranch ??= allBranches.isNotEmpty
        ? allBranches.first
        : BranchModel(id: _selectedKioskBranchId, name: 'الفرع الميداني');

    final res = BranchNetworkAuthService.checkBranchAuthorization(
      targetBranch: targetBranch,
      currentIp: ip,
      allBranches: allBranches,
      globalIpRestrictions: snapshot?.ipRestrictions,
    );

    if (mounted) {
      setState(() {
        _currentDeviceIp = ip;
        _ipAuthResult = res;
        _isCheckingIp = false;
      });
    }
  }

  void _onKeypadTap(String val) {
    if (_inputCode.length >= 6) return;
    setState(() => _inputCode += val);
  }

  void _onBackspace() {
    if (_inputCode.isEmpty) return;
    setState(() => _inputCode = _inputCode.substring(0, _inputCode.length - 1));
  }

  void _onClear() {
    setState(() => _inputCode = '');
  }

  UserModel? _findMatchedEmployee(String code) {
    if (code.trim().isEmpty) return null;
    final allEmployees =
        ref.read(employeeDataProvider).snapshot?.allEmployees ?? [];
    final currentTarget = code.trim();

    final foundMap = allEmployees.firstWhere((e) {
      final c = e['code']?.toString().trim();
      final id = e['id']?.toString().trim();
      return (c == currentTarget || id == currentTarget);
    }, orElse: () => <String, dynamic>{});

    if (foundMap.isNotEmpty) {
      return UserModel.fromMap(foundMap);
    }

    final selfUser = ref.read(authProvider).user;
    if (selfUser != null &&
        (selfUser.code == currentTarget || selfUser.id == currentTarget)) {
      return selfUser;
    }

    return null;
  }

  /// 🛡️ فحص صارم وموثوق لتبعية الموظف للفرع النشط في الكشك (منع البصمة من فرع غير مصرح)
  bool _isEmployeeAuthorizedForBranch(UserModel? user, String targetBranchId) {
    if (user == null || targetBranchId.trim().isEmpty) return false;
    final cleanBranchId = targetBranchId.trim().toLowerCase();

    // 1. فحص الفرع الأساسي للموظف
    if (user.branchId != null &&
        user.branchId!.trim().toLowerCase() == cleanBranchId) {
      return true;
    }

    // 2. فحص قائمة الفروع المعينة للموظف (متعدد الفروع)
    for (final b in user.branches) {
      if (b.id.trim().toLowerCase() == cleanBranchId ||
          b.name.trim().toLowerCase() == cleanBranchId) {
        return true;
      }
    }

    // 3. فحص تفاصيل فروع الموظف من قاعدة البيانات (branchesDetails)
    final allEmployees =
        ref.read(employeeDataProvider).snapshot?.allEmployees ?? [];
    final empMap = allEmployees.firstWhere((e) {
      final c = e['code']?.toString().trim();
      final id = e['id']?.toString().trim();
      return (c == user.code.trim() || id == user.id.trim());
    }, orElse: () => <String, dynamic>{});

    if (empMap.isNotEmpty) {
      final bId = empMap['branchId']?.toString().trim().toLowerCase();
      if (bId == cleanBranchId) return true;

      final bDetails = empMap['branchesDetails'];
      if (bDetails is Map && bDetails.containsKey(targetBranchId)) return true;
      if (bDetails is List) {
        for (final item in bDetails) {
          if (item is Map &&
              item['branchId']?.toString().trim().toLowerCase() ==
                  cleanBranchId) {
            return true;
          }
        }
      }
      final rawBranches = empMap['branches'];
      if (rawBranches is List) {
        for (final item in rawBranches) {
          if (item is Map &&
              item['id']?.toString().trim().toLowerCase() == cleanBranchId) {
            return true;
          }
          if (item is String && item.trim().toLowerCase() == cleanBranchId) {
            return true;
          }
        }
      }
    }

    return false;
  }

  Future<void> _executeKioskPunch({
    required UserModel targetUser,
    required String actionType,
    required String actionTitle,
    required Color color,
    String? punchType,
    String? photoUrl,
    String? requestId,
  }) async {
    if (_isPunching) return;
    setState(() => _isPunching = true);

    final snapshot = ref.read(employeeDataProvider).snapshot;
    final branchName =
        snapshot?.allBranches
            .firstWhere(
              (b) => b.id == _selectedKioskBranchId,
              orElse: () =>
                  BranchModel(id: _selectedKioskBranchId, name: 'فرع الكشك'),
            )
            .name ??
        'فرع الكشك';

    if (!_isEmployeeAuthorizedForBranch(targetUser, _selectedKioskBranchId)) {
      setState(() => _isPunching = false);
      if (mounted) {
        showDialog(
          context: context,
          builder: (ctx) => AlertDialog(
            shape: RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(20),
            ),
            title: const Row(
              children: [
                Icon(Icons.block_rounded, color: AppColors.danger),
                SizedBox(width: 8),
                Text(
                  'عملية البصمة محظورة',
                  style: TextStyle(fontWeight: FontWeight.bold, fontSize: 16),
                ),
              ],
            ),
            content: Text(
              'الموظف (${targetUser.name}) غير مصرح له بالبصمة من فرع ($branchName).\nفرع الموظف المعتمد: (${(targetUser.branchName != null && targetUser.branchName!.isNotEmpty) ? targetUser.branchName! : "فرع آخر"}).',
              style: const TextStyle(fontSize: 13, height: 1.4),
            ),
            actions: [
              TextButton(
                onPressed: () => Navigator.pop(ctx),
                child: const Text('حسناً'),
              ),
            ],
          ),
        );
      }
      return;
    }

    final repo = ref.read(employeeRepositoryProvider);
    final ok = await repo.recordPunch(
      user: targetUser,
      actionType: actionType,
      branchId: _selectedKioskBranchId,
      branchName: branchName,
      punchType: punchType,
      photoUrl: photoUrl,
      requestId: requestId,
    );

    // ⚡ إرسال حدث سوكيت فوري لجميع الأطراف المفتوحة (الويب وتطبيقات الإدارة)
    AppRealtimeSocketService.instance.emit('kiosk:punch', {
      'employeeId': targetUser.id,
      'employeeCode': targetUser.code,
      'employeeName': targetUser.name,
      'branchId': _selectedKioskBranchId,
      'branchName': branchName,
      'actionType': actionType,
      'timestamp': DateTime.now().toIso8601String(),
    });

    setState(() => _isPunching = false);
    await ref.read(employeeDataProvider.notifier).refresh();

    if (mounted) {
      _showKioskConfirmationModal(
        user: targetUser,
        actionTitle: actionTitle,
        color: color,
        success: ok,
        branchName: branchName,
        punchType: punchType,
      );
      _onClear();
    }
  }

  void _showKioskConfirmationModal({
    required UserModel user,
    required String actionTitle,
    required Color color,
    required bool success,
    required String branchName,
    String? punchType,
  }) {
    final timeStr = DateFormat('hh:mm:ss a', 'ar_EG').format(DateTime.now());
    final dateStr = DateFormat('yyyy-MM-dd').format(DateTime.now());

    showDialog(
      context: context,
      barrierDismissible: false,
      builder: (ctx) {
        Future.delayed(const Duration(seconds: 4), () {
          if (ctx.mounted) Navigator.pop(ctx);
        });

        return AlertDialog(
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(24),
          ),
          contentPadding: const EdgeInsets.all(24),
          content: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Container(
                width: 76,
                height: 76,
                decoration: BoxDecoration(
                  color: (success ? color : AppColors.danger).withValues(
                    alpha: 0.15,
                  ),
                  shape: BoxShape.circle,
                ),
                child: Icon(
                  success ? Icons.check_circle_rounded : Icons.error_rounded,
                  size: 44,
                  color: success ? color : AppColors.danger,
                ),
              ),
              const SizedBox(height: 16),
              Text(
                success ? actionTitle : 'تعذر تسجيل البصمة',
                style: TextStyle(
                  fontSize: 18,
                  fontWeight: FontWeight.bold,
                  color: success ? const Color(0xFF0F172A) : AppColors.danger,
                ),
                textAlign: TextAlign.center,
              ),
              if (punchType == 'photo_attendance') ...[
                const SizedBox(height: 8),
                Container(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 10,
                    vertical: 4,
                  ),
                  decoration: BoxDecoration(
                    color: AppColors.warning.withValues(alpha: 0.15),
                    borderRadius: BorderRadius.circular(12),
                    border: Border.all(
                      color: AppColors.warning.withValues(alpha: 0.4),
                    ),
                  ),
                  child: const Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Icon(
                        Icons.hourglass_top_rounded,
                        size: 14,
                        color: AppColors.warning,
                      ),
                      SizedBox(width: 4),
                      Text(
                        'توثيق بالصورة (طلب اعتماد قيد المراجعة)',
                        style: TextStyle(
                          color: AppColors.warning,
                          fontSize: 11,
                          fontWeight: FontWeight.bold,
                        ),
                      ),
                    ],
                  ),
                ),
              ],
              const SizedBox(height: 6),
              Text(
                user.name,
                style: const TextStyle(
                  fontSize: 16,
                  fontWeight: FontWeight.bold,
                  color: AppColors.primary,
                ),
                textAlign: TextAlign.center,
              ),
              Text(
                '${user.jobTitle} • كود: ${user.code}',
                style: const TextStyle(fontSize: 12, color: Colors.grey),
              ),
              const SizedBox(height: 16),
              Container(
                padding: const EdgeInsets.symmetric(
                  horizontal: 14,
                  vertical: 10,
                ),
                decoration: BoxDecoration(
                  color: const Color(0xFFF8FAFC),
                  borderRadius: BorderRadius.circular(14),
                  border: Border.all(color: const Color(0xFFE2E8F0)),
                ),
                child: Column(
                  children: [
                    Row(
                      mainAxisAlignment: MainAxisAlignment.spaceBetween,
                      children: [
                        const Text(
                          'الفرع:',
                          style: TextStyle(fontSize: 12, color: Colors.grey),
                        ),
                        Text(
                          branchName,
                          style: const TextStyle(
                            fontSize: 12,
                            fontWeight: FontWeight.bold,
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 4),
                    Row(
                      mainAxisAlignment: MainAxisAlignment.spaceBetween,
                      children: [
                        const Text(
                          'التوقيت:',
                          style: TextStyle(fontSize: 12, color: Colors.grey),
                        ),
                        Text(
                          '$dateStr • $timeStr',
                          style: const TextStyle(
                            fontSize: 12,
                            fontWeight: FontWeight.bold,
                          ),
                        ),
                      ],
                    ),
                  ],
                ),
              ),
              const SizedBox(height: 18),
              SizedBox(
                width: double.infinity,
                child: ElevatedButton(
                  onPressed: () => Navigator.pop(ctx),
                  style: ElevatedButton.styleFrom(
                    backgroundColor: AppColors.primary,
                    foregroundColor: Colors.white,
                    shape: RoundedRectangleBorder(
                      borderRadius: BorderRadius.circular(12),
                    ),
                  ),
                  child: const Text(
                    'موافق (إغلاق)',
                    style: TextStyle(fontWeight: FontWeight.bold),
                  ),
                ),
              ),
            ],
          ),
        );
      },
    );
  }

  /// 🎯 معالجة البصمة بإلزام فتح كاميرا الوجه وفحص الحيوية
  Future<void> _handlePunchWithFaceVerification({
    required UserModel targetUser,
    required String actionType,
    required String actionTitle,
    required Color color,
  }) async {
    final snapshot = ref.read(employeeDataProvider).snapshot;

    if (!_isEmployeeAuthorizedForBranch(targetUser, _selectedKioskBranchId)) {
      if (mounted) {
        final bName =
            snapshot?.allBranches
                .firstWhere(
                  (b) => b.id == _selectedKioskBranchId,
                  orElse: () =>
                      BranchModel(id: _selectedKioskBranchId, name: 'الفرع'),
                )
                .name ??
            'الفرع';
        showDialog(
          context: context,
          builder: (ctx) => AlertDialog(
            shape: RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(20),
            ),
            title: const Row(
              children: [
                Icon(Icons.block_rounded, color: AppColors.danger),
                SizedBox(width: 8),
                Text(
                  'عملية البصمة محظورة',
                  style: TextStyle(fontWeight: FontWeight.bold, fontSize: 16),
                ),
              ],
            ),
            content: Text(
              'الموظف (${targetUser.name}) غير مصرح له بالبصمة من فرع ($bName).\nفرع الموظف المعتمد: (${(targetUser.branchName != null && targetUser.branchName!.isNotEmpty) ? targetUser.branchName! : "فرع آخر"}).',
              style: const TextStyle(fontSize: 13, height: 1.4),
            ),
            actions: [
              TextButton(
                onPressed: () => Navigator.pop(ctx),
                child: const Text('حسناً'),
              ),
            ],
          ),
        );
      }
      return;
    }
    final cleanTId = targetUser.id.replaceAll('emp_', '').trim();
    final cleanTCode = targetUser.code.replaceAll('emp_', '').trim();
    final facesMap = snapshot?.allFaceDescriptors ?? {};
    String? registeredDescriptor =
        facesMap[targetUser.id]?.toString() ??
        facesMap[cleanTId]?.toString() ??
        facesMap['emp_$cleanTId']?.toString() ??
        facesMap[targetUser.code]?.toString() ??
        facesMap[cleanTCode]?.toString() ??
        facesMap['emp_$cleanTCode']?.toString() ??
        (targetUser.id == snapshot?.user.id ? snapshot?.faceDescriptor : null);

    if (registeredDescriptor == null ||
        registeredDescriptor.trim().isEmpty ||
        registeredDescriptor == 'null' ||
        registeredDescriptor == '[]') {
      final allEmps = snapshot?.allEmployees ?? [];
      for (final e in allEmps) {
        final id = e['id']?.toString().replaceAll('emp_', '').trim() ?? '';
        final c = e['code']?.toString().replaceAll('emp_', '').trim() ?? '';
        if (id == cleanTId ||
            id == cleanTCode ||
            c == cleanTId ||
            c == cleanTCode) {
          final desc = e['face_descriptor']?.toString();
          if (desc != null &&
              desc.trim().isNotEmpty &&
              desc != 'null' &&
              desc != '[]') {
            registeredDescriptor = desc;
            break;
          }
        }
      }
    }

    // ⚡ صمام أمان الجلب الفوري عند الطلب (Just-In-Time Biometric Fetch)
    // إذا لم تكن البصمة موجودة في الكاش المحلي، نفحص الكاش ومسار السيرفر حياً قبل إطلاق رسالة الخطأ
    if (registeredDescriptor == null ||
        registeredDescriptor.trim().isEmpty ||
        registeredDescriptor == 'null' ||
        registeredDescriptor == '[]') {
      try {
        final repo = ref.read(employeeRepositoryProvider);
        final jitDesc = await repo.getFaceDescriptorForEmployee(
          targetUser.id,
          targetUser.code,
        );
        if (jitDesc != null &&
            jitDesc.trim().isNotEmpty &&
            jitDesc != 'null' &&
            jitDesc != '[]') {
          registeredDescriptor = jitDesc;
        }
      } catch (jitErr) {
        debugPrint('[Kiosk] JIT Face Descriptor lookup note: $jitErr');
      }
    }

    if (registeredDescriptor == null || registeredDescriptor.trim().isEmpty) {
      if (mounted) {
        _showNoFaceEnrolledFallbackDialog(
          targetUser: targetUser,
          actionType: actionType,
          actionTitle: actionTitle,
          color: color,
        );
      }
      return;
    }

    final result = await Navigator.push<FaceScannerResult>(
      context,
      MaterialPageRoute(
        builder: (_) => FaceCameraScannerModal(
          mode: FaceScannerMode.verify,
          registeredDescriptor: registeredDescriptor,
          employeeName: targetUser.name,
        ),
      ),
    );

    if (result != null) {
      if (result.success) {
        final matchPercent = result.matchPercentage > 0
            ? result.matchPercentage
            : (result.similarity * 100);
        await _executeKioskPunch(
          targetUser: targetUser,
          actionType: actionType,
          actionTitle: '$actionTitle (${matchPercent.toStringAsFixed(1)}%)',
          color: color,
          punchType: 'biometric_face',
        );
      } else {
        if (mounted) {
          _showFaceMatchFailedFallbackDialog(
            targetUser: targetUser,
            actionType: actionType,
            actionTitle: actionTitle,
            color: color,
            failedResult: result,
          );
        }
      }
    }
  }

  void _showNoFaceEnrolledFallbackDialog({
    required UserModel targetUser,
    required String actionType,
    required String actionTitle,
    required Color color,
  }) {
    showDialog(
      context: context,
      builder: (ctx) => AlertDialog(
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(20)),
        title: const Row(
          children: [
            Icon(Icons.face_retouching_off_rounded, color: AppColors.warning),
            SizedBox(width: 8),
            Text(
              'البصمة غير مسجلة',
              style: TextStyle(fontSize: 16, fontWeight: FontWeight.bold),
            ),
          ],
        ),
        content: Text(
          'الموظف [${targetUser.name}] ليس لديه بصمة وجه معتمدة مسجلة بالنظام.\nيمكنك توثيق الحضور بالتقاط صورة حية ورفعها لاعتماد الإدارة فورياً.',
          style: const TextStyle(fontSize: 13, height: 1.4),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx),
            child: const Text('إلغاء'),
          ),
          ElevatedButton.icon(
            onPressed: () {
              Navigator.pop(ctx);
              _capturePhotoAndSubmitPendingAttendance(
                targetUser: targetUser,
                actionType: actionType,
                actionTitle: actionTitle,
                color: color,
              );
            },
            style: ElevatedButton.styleFrom(
              backgroundColor: AppColors.primary,
              foregroundColor: Colors.white,
            ),
            icon: const Icon(Icons.camera_alt_rounded, size: 16),
            label: const Text('التقاط صورة وتوثيق الحضور'),
          ),
        ],
      ),
    );
  }

  void _showFaceMatchFailedFallbackDialog({
    required UserModel targetUser,
    required String actionType,
    required String actionTitle,
    required Color color,
    required FaceScannerResult failedResult,
  }) {
    showDialog(
      context: context,
      builder: (ctx) => AlertDialog(
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(20)),
        title: const Row(
          children: [
            Icon(Icons.warning_amber_rounded, color: AppColors.danger),
            SizedBox(width: 8),
            Text(
              'تعذر مطابقة الوجه',
              style: TextStyle(fontSize: 16, fontWeight: FontWeight.bold),
            ),
          ],
        ),
        content: Text(
          'نسبة التطابق (${failedResult.matchPercentage.toStringAsFixed(1)}%) أقل من الحد المعتمد (70%).\nيمكنك توثيق الحضور بالتقاط صورة حية وإرسال طلب اعتماد فوري للإدارة.',
          style: const TextStyle(fontSize: 13, height: 1.4),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx),
            child: const Text('إلغاء'),
          ),
          ElevatedButton.icon(
            onPressed: () {
              Navigator.pop(ctx);
              _capturePhotoAndSubmitPendingAttendance(
                targetUser: targetUser,
                actionType: actionType,
                actionTitle: actionTitle,
                color: color,
              );
            },
            style: ElevatedButton.styleFrom(
              backgroundColor: AppColors.warning,
              foregroundColor: Colors.white,
            ),
            icon: const Icon(Icons.camera_alt_rounded, size: 16),
            label: const Text('توثيق بالصورة وطلب الاعتماد'),
          ),
        ],
      ),
    );
  }

  Future<void> _capturePhotoAndSubmitPendingAttendance({
    required UserModel targetUser,
    required String actionType,
    required String actionTitle,
    required Color color,
  }) async {
    final result = await Navigator.push<FaceScannerResult>(
      context,
      MaterialPageRoute(
        builder: (_) => FaceCameraScannerModal(
          mode: FaceScannerMode.enroll,
          employeeName: targetUser.name,
        ),
      ),
    );

    if (result == null ||
        (result.capturedImageBytes == null &&
            result.capturedPhotoPath == null)) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text('تم إلغاء التقاط الصورة، لم يتم توثيق الحضور.'),
            backgroundColor: AppColors.warning,
          ),
        );
      }
      return;
    }

    setState(() => _isPunching = true);

    try {
      final repo = ref.read(employeeRepositoryProvider);
      Uint8List? bytes = result.capturedImageBytes;
      if (bytes == null && result.capturedPhotoPath != null) {
        bytes = await File(result.capturedPhotoPath!).readAsBytes();
      }

      String? photoUrl;
      if (bytes != null) {
        photoUrl = await repo.uploadAttendancePhoto(
          user: targetUser,
          imageBytes: bytes,
        );
      }

      final reqId = 'req_photo_punch_${DateTime.now().millisecondsSinceEpoch}';
      final snapshot = ref.read(employeeDataProvider).snapshot;
      final resolvedBranchName = snapshot?.allBranches
              .firstWhere(
                (b) => b.id == _selectedKioskBranchId,
                orElse: () => BranchModel(id: _selectedKioskBranchId, name: ''),
              )
              .name ??
          '';

      await repo.submitRequestToServer(
        user: targetUser,
        requestType: 'biometric_verification',
        reqId: reqId,
        reason: 'توثيق حضور بديل بالصورة من كشك البصمة الذكي',
        details: 'تم توثيق الحضور بالصورة نظراً لتعذر مطابقة الوجه آلياً، بانتظار اعتماد مدير الفرع والإدارة.',
        targetBranchId: _selectedKioskBranchId,
        targetBranchName: resolvedBranchName.isNotEmpty ? resolvedBranchName : null,
        extraPayload: {
          'punchType': 'photo_attendance',
          'photoUrl': photoUrl,
          'actionType': actionType,
          'status': 'pending',
        },
      );

      final ok = await repo.recordPunch(
        user: targetUser,
        actionType: actionType,
        branchId: _selectedKioskBranchId,
        punchType: 'photo_attendance',
        photoUrl: photoUrl,
        requestId: reqId,
      );

      setState(() => _isPunching = false);
      await ref.read(employeeDataProvider.notifier).refresh();

      if (mounted) {
        _showKioskConfirmationModal(
          user: targetUser,
          actionTitle: '$actionTitle (موثق بالصورة)',
          color: AppColors.warning,
          success: ok,
          branchName: _selectedKioskBranchId,
          punchType: 'photo_attendance',
        );
        _onClear();
      }
    } catch (e) {
      setState(() => _isPunching = false);
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text('حدث خطأ أثناء رفع الصورة: $e'),
            backgroundColor: AppColors.danger,
          ),
        );
      }
    }
  }

  /// 🧬 تسجيل البصمة الذكية بالوجه مع التحقق الصارم من نسبة المطابقة 70%
  Future<void> _handleFaceScanPunch() async {
    final snapshot = ref.read(employeeDataProvider).snapshot;
    final matchedEmp = _findMatchedEmployee(_inputCode);

    if (matchedEmp != null) {
      // 1. الموظف محدد بالفعل عبر لوحة الأرقام (PIN): التحقق المباشر من بصمته المسجلة
      final empActiveShift = _getEmployeeActiveShift(matchedEmp);
      final isEmpActive = empActiveShift != null;
      final isEmpOnBreak = empActiveShift != null &&
          (empActiveShift['isOnBreak'] == true ||
           empActiveShift['isPaused'] == true ||
           empActiveShift['status'] == 'break');

      String actionType = isEmpActive ? 'stop_shift' : 'start_shift';
      String actionTitle = isEmpActive ? 'توثيق الانصراف وإنهاء الوردية 🔴' : 'تسجيل حضور وبدء الوردية 🟢';
      Color actionColor = isEmpActive ? AppColors.danger : AppColors.primary;

      if (isEmpOnBreak) {
        actionType = 'break_end';
        actionTitle = 'استئناف الوردية وإنهاء الراحة ☕';
        actionColor = AppColors.warning;
      }

      await _handlePunchWithFaceVerification(
        targetUser: matchedEmp,
        actionType: actionType,
        actionTitle: actionTitle,
        color: actionColor,
      );
    } else {
      // 2. التحقق الذكي عبر ملامح الوجه التلقائية لكافة موظفي الفرع المختار فقط (Zero-Touch Scan)
      final allEmps = snapshot?.allEmployees ?? [];
      final facesMap = snapshot?.allFaceDescriptors ?? {};
      final enrolledEmps = allEmps.where((e) {
        // حصر المطابقة حصراً على موظفي فرع الكشك المختار فقط ومنع أي موظف من فرع آخر
        final empBranchId = e['branchId']?.toString();
        final rawBD = e['branchesDetails'] as List<dynamic>? ?? [];
        final isInBranch =
            empBranchId == _selectedKioskBranchId ||
            rawBD.any(
              (bd) =>
                  bd is Map &&
                  bd['branchId']?.toString() == _selectedKioskBranchId,
            ) ||
            e['isMultiBranch'] == true;
        if (!isInBranch) return false;

        final id = e['id']?.toString() ?? '';
        final code = e['code']?.toString() ?? '';
        final cleanId = id.replaceAll('emp_', '').trim();
        final cleanCode = code.replaceAll('emp_', '').trim();
        final d =
            e['face_descriptor']?.toString() ??
            facesMap[id]?.toString() ??
            facesMap[cleanId]?.toString() ??
            facesMap['emp_$cleanId']?.toString() ??
            facesMap[code]?.toString() ??
            facesMap[cleanCode]?.toString() ??
            facesMap['emp_$cleanCode']?.toString();
        return d != null && d.trim().isNotEmpty && d != 'null' && d != '[]';
      }).toList();

      if (enrolledEmps.isEmpty) {
        showDialog(
          context: context,
          builder: (ctx) => AlertDialog(
            shape: RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(20),
            ),
            title: const Row(
              children: [
                Icon(
                  Icons.face_retouching_off_rounded,
                  color: AppColors.warning,
                ),
                SizedBox(width: 8),
                Text(
                  'لا توجد بصمات مسجلة',
                  style: TextStyle(fontSize: 16, fontWeight: FontWeight.bold),
                ),
              ],
            ),
            content: const Text(
              'لا توجد بصمات وجه معتمدة مسجلة في النظام لموظفي هذا الفرع.\nيرجى استخدام كود الموظف ولوحة الأرقام لتسجيل الحضور.',
              style: TextStyle(fontSize: 13, height: 1.4),
            ),
            actions: [
              TextButton(
                onPressed: () => Navigator.pop(ctx),
                child: const Text('إغلاق'),
              ),
            ],
          ),
        );
        return;
      }

      // التقاط الوجه حياً للتعرف والمطابقة مع الموظفين المسجلين
      final result = await Navigator.push<FaceScannerResult>(
        context,
        MaterialPageRoute(
          builder: (_) => const FaceCameraScannerModal(
            mode: FaceScannerMode.identify,
            employeeName: 'التعرف الذكي التلقائي على الوجه',
          ),
        ),
      );

      if (result != null && result.success && result.descriptor != null) {
        final liveDesc = result.descriptor!;
        UserModel? bestMatchUser;
        UserModel? topCandidateUser;
        double bestMatchPercentage = 0.0;

        for (final empMap in enrolledEmps) {
          final id = empMap['id']?.toString() ?? '';
          final code = empMap['code']?.toString() ?? '';
          final cleanId = id.replaceAll('emp_', '').trim();
          final cleanCode = code.replaceAll('emp_', '').trim();
          final sDesc =
              empMap['face_descriptor']?.toString() ??
              facesMap[id]?.toString() ??
              facesMap[cleanId]?.toString() ??
              facesMap['emp_$cleanId']?.toString() ??
              facesMap[code]?.toString() ??
              facesMap[cleanCode]?.toString() ??
              facesMap['emp_$cleanCode']?.toString() ??
              '';
          if (sDesc.trim().isEmpty || sDesc == 'null' || sDesc == '[]') {
            continue;
          }

          final matchRes = FaceEmbeddingService.compareFaces(
            savedDescriptor: sDesc,
            liveDescriptor: liveDesc,
            threshold: 70.0,
          );

          if (matchRes.matchPercentage > bestMatchPercentage) {
            bestMatchPercentage = matchRes.matchPercentage;
            topCandidateUser = UserModel.fromMap(empMap);
            if (matchRes.isMatch) {
              bestMatchUser = topCandidateUser;
            }
          }
        }

        if (bestMatchUser != null && bestMatchPercentage >= 70.0) {
          final targetMatchedUser = bestMatchUser;
          if (!_isEmployeeAuthorizedForBranch(
            targetMatchedUser,
            _selectedKioskBranchId,
          )) {
            if (mounted) {
              showDialog(
                context: context,
                builder: (ctx) => AlertDialog(
                  shape: RoundedRectangleBorder(
                    borderRadius: BorderRadius.circular(20),
                  ),
                  title: const Row(
                    children: [
                      Icon(Icons.block_rounded, color: AppColors.danger),
                      SizedBox(width: 8),
                      Text(
                        'عملية البصمة محظورة',
                        style: TextStyle(
                          fontWeight: FontWeight.bold,
                          fontSize: 16,
                        ),
                      ),
                    ],
                  ),
                  content: Text(
                    'تم التعرف على الموظف (${targetMatchedUser.name}) بنجاح، ولكنه غير مصرح له بالبصمة من هذا الفرع.\nفرع الموظف المعتمد: (${(targetMatchedUser.branchName != null && targetMatchedUser.branchName!.isNotEmpty) ? targetMatchedUser.branchName! : "فرع آخر"}).',
                    style: const TextStyle(fontSize: 13, height: 1.4),
                  ),
                  actions: [
                    TextButton(
                      onPressed: () => Navigator.pop(ctx),
                      child: const Text('حسناً'),
                    ),
                  ],
                ),
              );
            }
            return;
          }

          if (mounted) {
            _showSmartActionSelectionModal(
              targetUser: targetMatchedUser,
              matchPercentage: bestMatchPercentage,
            );
          }
        } else {
          if (mounted) {
            showDialog(
              context: context,
              builder: (ctx) => AlertDialog(
                shape: RoundedRectangleBorder(
                  borderRadius: BorderRadius.circular(20),
                ),
                title: const Row(
                  children: [
                    Icon(
                      Icons.face_retouching_off_rounded,
                      color: AppColors.danger,
                    ),
                    SizedBox(width: 8),
                    Text(
                      'تعذر التعرف على الوجه',
                      style: TextStyle(
                        fontSize: 16,
                        fontWeight: FontWeight.bold,
                      ),
                    ),
                  ],
                ),
                content: Text(
                  'لم تتطابق ملامح الوجه مع أي موظف مسجل بالفرع بنسبة 70% المعتمدة.\n(أعلى نسبة تطابق مسجلة: ${bestMatchPercentage.toStringAsFixed(1)}%).\n\nيرجى استخدام لوحة الأرقام لإدخال كود الموظف الخاص بك للتحقق المباشر من هويتك وتوثيق الحضور.',
                  style: const TextStyle(fontSize: 13, height: 1.4),
                ),
                actions: [
                  TextButton(
                    onPressed: () => Navigator.pop(ctx),
                    child: const Text('إغلاق'),
                  ),
                ],
              ),
            );
          }
        }
      }
    }
  }

  /// فحص حالة الوردية اللحظية للموظف المتطابق عبر الكشك
  Map<String, dynamic>? _getEmployeeActiveShift(UserModel emp) {
    final snapshot = ref.read(employeeDataProvider).snapshot;
    if (snapshot == null) return null;
    return snapshot.getActiveShiftForEmployee(emp.id, emp.code);
  }

  /// 🌟 نافذة اختيار الإجراء الذكي عند التعرف التلقائي على الوجه
  /// تمنع تكرار نفس الإجراء المأخوذ وتحترم آلة الحالة (State Machine)
  void _showSmartActionSelectionModal({
    required UserModel targetUser,
    required double matchPercentage,
  }) {
    final activeShift = _getEmployeeActiveShift(targetUser);
    final bool isShiftActive = activeShift != null;
    final bool isOnBreak =
        activeShift != null &&
        (activeShift['isOnBreak'] == true || activeShift['status'] == 'break');
    final String? shiftTimeIn = activeShift?['timeIn']?.toString();

    showModalBottomSheet(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.transparent,
      builder: (ctx) {
        final isDark = Theme.of(ctx).brightness == Brightness.dark;
        return StatefulBuilder(
          builder: (modalCtx, setModalState) {
            return Container(
              padding: const EdgeInsets.all(22),
              decoration: BoxDecoration(
                color: isDark ? const Color(0xFF0F172A) : Colors.white,
                borderRadius: const BorderRadius.vertical(
                  top: Radius.circular(28),
                ),
                boxShadow: [
                  BoxShadow(
                    color: Colors.black.withValues(alpha: 0.25),
                    blurRadius: 25,
                    offset: const Offset(0, -5),
                  ),
                ],
              ),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  // شريط السحب العلوي
                  Center(
                    child: Container(
                      width: 44,
                      height: 5,
                      margin: const EdgeInsets.only(bottom: 18),
                      decoration: BoxDecoration(
                        color: Colors.grey.withValues(alpha: 0.35),
                        borderRadius: BorderRadius.circular(10),
                      ),
                    ),
                  ),

                  // بطاقة هوية الموظف ومطابقة الوجه
                  Row(
                    children: [
                      Container(
                        width: 58,
                        height: 58,
                        decoration: BoxDecoration(
                          shape: BoxShape.circle,
                          color: AppColors.primary.withValues(alpha: 0.15),
                          border: Border.all(
                            color: AppColors.primary,
                            width: 2,
                          ),
                        ),
                        child: ClipOval(
                          child: targetUser.fullPhotoUrl != null
                              ? CachedNetworkImage(
                                  imageUrl: targetUser.fullPhotoUrl!,
                                  fit: BoxFit.cover,
                                  placeholder: (_, _) => const Icon(
                                    Icons.person,
                                    color: AppColors.primary,
                                  ),
                                  errorWidget: (_, _, _) => const Icon(
                                    Icons.person,
                                    color: AppColors.primary,
                                  ),
                                )
                              : const Icon(
                                  Icons.person,
                                  color: AppColors.primary,
                                  size: 30,
                                ),
                        ),
                      ),
                      const SizedBox(width: 14),
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              targetUser.name,
                              style: const TextStyle(
                                fontWeight: FontWeight.bold,
                                fontSize: 16,
                              ),
                            ),
                            const SizedBox(height: 3),
                            Text(
                              '${targetUser.jobTitle} • كود: ${targetUser.code}',
                              style: TextStyle(
                                fontSize: 12,
                                color: isDark
                                    ? Colors.grey.shade400
                                    : const Color(0xFF64748B),
                              ),
                            ),
                            const SizedBox(height: 4),
                            Container(
                              padding: const EdgeInsets.symmetric(
                                horizontal: 8,
                                vertical: 2,
                              ),
                              decoration: BoxDecoration(
                                color: AppColors.primary.withValues(
                                  alpha: 0.12,
                                ),
                                borderRadius: BorderRadius.circular(6),
                              ),
                              child: Text(
                                'بصمة وجه معتمدة (مطابقة: ${matchPercentage.toStringAsFixed(1)}%) ✅',
                                style: const TextStyle(
                                  fontSize: 10.5,
                                  fontWeight: FontWeight.bold,
                                  color: AppColors.primary,
                                ),
                              ),
                            ),
                          ],
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 18),

                  // شارة حالة الوردية الحالية للموظف
                  Container(
                    width: double.infinity,
                    padding: const EdgeInsets.symmetric(
                      horizontal: 14,
                      vertical: 10,
                    ),
                    decoration: BoxDecoration(
                      color: isShiftActive
                          ? (isOnBreak
                                ? AppColors.warning.withValues(alpha: 0.12)
                                : AppColors.primary.withValues(alpha: 0.1))
                          : Colors.grey.withValues(alpha: 0.1),
                      borderRadius: BorderRadius.circular(12),
                      border: Border.all(
                        color: isShiftActive
                            ? (isOnBreak
                                  ? AppColors.warning
                                  : AppColors.primary)
                            : Colors.grey.shade400,
                        width: 1,
                      ),
                    ),
                    child: Row(
                      children: [
                        Icon(
                          isShiftActive
                              ? (isOnBreak
                                    ? Icons.coffee_rounded
                                    : Icons.fiber_manual_record)
                              : Icons.schedule,
                          size: 16,
                          color: isShiftActive
                              ? (isOnBreak
                                    ? AppColors.warning
                                    : AppColors.primary)
                              : Colors.grey,
                        ),
                        const SizedBox(width: 8),
                        Expanded(
                          child: Text(
                            !isShiftActive
                                ? 'حالة الوردية: خارج العمل حالياً (لم يتم تسجيل الحضور)'
                                : (isOnBreak
                                      ? 'حالة الوردية: في استراحة بريك مؤقتة ☕'
                                      : 'حالة الوردية: يعمل بالوردية الآن (بدأ: ${shiftTimeIn ?? "--:--"})'),
                            style: TextStyle(
                              fontSize: 12,
                              fontWeight: FontWeight.bold,
                              color: isShiftActive
                                  ? (isOnBreak
                                        ? AppColors.warning
                                        : AppColors.primary)
                                  : (isDark
                                        ? Colors.grey.shade300
                                        : const Color(0xFF475569)),
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),
                  const SizedBox(height: 20),

                  // أزرار آلة الحالة (State Machine) مع منع تكرار نفس الإجراء
                  // 1. زر تسجيل الحضور
                  _buildSmartActionButton(
                    title: 'تسجيل حضور وبدء الوردية 🟢',
                    subtitle: isShiftActive
                        ? 'تم تسجيل الحضور بالفعل لهذه الوردية'
                        : 'توثيق حضور فوري بالكشك',
                    icon: Icons.play_arrow_rounded,
                    color: AppColors.primary,
                    isEnabled: !isShiftActive && !_isPunching,
                    onTap: () async {
                      Navigator.pop(ctx);
                      await _executeKioskPunch(
                        targetUser: targetUser,
                        actionType: 'start_shift',
                        actionTitle: 'تسجيل حضور وبدء الوردية 🟢',
                        color: AppColors.primary,
                        punchType: 'biometric_face',
                      );
                    },
                  ),
                  const SizedBox(height: 10),

                  // 2. زر البريك
                  _buildSmartActionButton(
                    title: isOnBreak
                        ? 'استئناف الوردية وإنهاء الراحة ☕'
                        : 'بدء استراحة البريك ⏸️',
                    subtitle: !isShiftActive
                        ? 'غير متاح - يجب تسجيل الحضور أولاً'
                        : (isOnBreak
                              ? 'العودة للعمل ومتابعة الوردية'
                              : 'إيقاف الوردية مؤقتاً للراحة'),
                    icon: isOnBreak
                        ? Icons.play_arrow_rounded
                        : Icons.coffee_rounded,
                    color: AppColors.warning,
                    isEnabled: isShiftActive && !_isPunching,
                    onTap: () async {
                      Navigator.pop(ctx);
                      await _executeKioskPunch(
                        targetUser: targetUser,
                        actionType: isOnBreak ? 'break_end' : 'break_start',
                        actionTitle: isOnBreak
                            ? 'استئناف الوردية وإنهاء الراحة ☕'
                            : 'بدء استراحة البريك ⏸️',
                        color: AppColors.warning,
                        punchType: 'biometric_face',
                      );
                    },
                  ),
                  const SizedBox(height: 10),

                  // 3. زر الانصراف
                  _buildSmartActionButton(
                    title: 'توثيق الانصراف وإنهاء الوردية 🔴',
                    subtitle: !isShiftActive
                        ? 'غير متاح - الموظف غير مسجل حضور'
                        : 'إغلاق الوردية وحساب الساعات',
                    icon: Icons.stop_rounded,
                    color: AppColors.danger,
                    isEnabled: isShiftActive && !_isPunching,
                    onTap: () async {
                      Navigator.pop(ctx);
                      await _executeKioskPunch(
                        targetUser: targetUser,
                        actionType: 'stop_shift',
                        actionTitle: 'توثيق الانصراف وإنهاء الوردية 🔴',
                        color: AppColors.danger,
                        punchType: 'biometric_face',
                      );
                    },
                  ),
                  const SizedBox(height: 14),
                ],
              ),
            );
          },
        );
      },
    );
  }

  Widget _buildSmartActionButton({
    required String title,
    required String subtitle,
    required IconData icon,
    required Color color,
    required bool isEnabled,
    required VoidCallback onTap,
  }) {
    return Material(
      color: Colors.transparent,
      child: InkWell(
        onTap: isEnabled ? onTap : null,
        borderRadius: BorderRadius.circular(16),
        child: Opacity(
          opacity: isEnabled ? 1.0 : 0.45,
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
            decoration: BoxDecoration(
              color: color.withValues(alpha: isEnabled ? 0.12 : 0.05),
              borderRadius: BorderRadius.circular(16),
              border: Border.all(
                color: isEnabled
                    ? color.withValues(alpha: 0.4)
                    : Colors.grey.withValues(alpha: 0.2),
                width: 1.5,
              ),
            ),
            child: Row(
              children: [
                Container(
                  padding: const EdgeInsets.all(8),
                  decoration: BoxDecoration(
                    color: color.withValues(alpha: isEnabled ? 0.2 : 0.1),
                    shape: BoxShape.circle,
                  ),
                  child: Icon(
                    icon,
                    color: isEnabled ? color : Colors.grey,
                    size: 22,
                  ),
                ),
                const SizedBox(width: 14),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        title,
                        style: TextStyle(
                          fontSize: 14,
                          fontWeight: FontWeight.bold,
                          color: isEnabled ? color : Colors.grey,
                        ),
                      ),
                      const SizedBox(height: 2),
                      Text(
                        subtitle,
                        style: TextStyle(
                          fontSize: 11,
                          color: isEnabled
                              ? Colors.grey.shade600
                              : Colors.grey.shade400,
                        ),
                      ),
                    ],
                  ),
                ),
                if (isEnabled)
                  Icon(Icons.arrow_forward_ios_rounded, size: 14, color: color),
              ],
            ),
          ),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final snapshot = ref.watch(employeeDataProvider).snapshot;
    final allBranches = snapshot?.allBranches ?? [];
    final currentUser = ref.watch(authProvider).user;

    // 🛡️ صمام الأمان الذاتي: التحقق من صلاحية دخول كشك البصمة
    final orgSettings = snapshot?.orgSettings;
    if (!MobilePermissionService.canAccess('kiosk', user: currentUser, orgSettings: orgSettings)) {
      return Scaffold(
        backgroundColor: isDark ? AppColors.darkBackground : const Color(0xFFF8FAFC),
        appBar: AppBar(
          title: const Text('كشك البصمة والدوام الذكي', style: TextStyle(fontWeight: FontWeight.bold, fontSize: 16)),
        ),
        body: SafeArea(
          child: Center(
            child: Padding(
              padding: const EdgeInsets.all(24.0),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Container(
                    width: 88,
                    height: 88,
                    decoration: BoxDecoration(
                      color: AppColors.danger.withValues(alpha: 0.12),
                      shape: BoxShape.circle,
                    ),
                    child: const Icon(Icons.block_rounded, size: 48, color: AppColors.danger),
                  ),
                  const SizedBox(height: 20),
                  const Text(
                    'غير مصرح بالدخول',
                    style: TextStyle(fontSize: 20, fontWeight: FontWeight.bold),
                  ),
                  const SizedBox(height: 10),
                  const Text(
                    'تم إيقاف صلاحية الدخول إلى كشك البصمة والدوام الذكي لحسابك من قِبل الإدارة العليا.',
                    textAlign: TextAlign.center,
                    style: TextStyle(fontSize: 14, color: Colors.grey, height: 1.4),
                  ),
                  const SizedBox(height: 28),
                  ElevatedButton.icon(
                    onPressed: () => Navigator.of(context).maybePop(),
                    icon: const Icon(Icons.arrow_back_rounded),
                    label: const Text('العودة للرئيسية', style: TextStyle(fontWeight: FontWeight.bold)),
                    style: ElevatedButton.styleFrom(
                      backgroundColor: AppColors.primary,
                      foregroundColor: Colors.white,
                      padding: const EdgeInsets.symmetric(horizontal: 24, vertical: 12),
                      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
                    ),
                  ),
                ],
              ),
            ),
          ),
        ),
      );
    }

    // 🔒 حصر الفروع المصرح بها للموظف بدقة لمنع ظهور أي فرع غريب
    List<BranchModel> allowedKioskBranches = [];
    if (currentUser != null) {
      if (currentUser.isMultiBranch && currentUser.branches.isNotEmpty) {
        allowedKioskBranches = currentUser.branches;
      } else if (currentUser.branches.isNotEmpty) {
        allowedKioskBranches = currentUser.branches;
      } else if (currentUser.branchId != null) {
        final bName = currentUser.branchName ?? 'الفرع المعتمد';
        allowedKioskBranches = [
          BranchModel(id: currentUser.branchId!, name: bName),
        ];
      }
    }
    if (allowedKioskBranches.isEmpty && allBranches.isNotEmpty) {
      allowedKioskBranches = allBranches;
    }
    final canSwitchBranch = allowedKioskBranches.length > 1;

    // ── في حال جاري فحص شبكة الـ IP ──
    if (_isCheckingIp) {
      return Scaffold(
        backgroundColor: isDark
            ? AppColors.darkBackground
            : const Color(0xFFF1F5F9),
        appBar: AppBar(
          title: const Text(
            'كشك البصمة والدوام الذكي',
            style: TextStyle(fontWeight: FontWeight.bold, fontSize: 16),
          ),
        ),
        body: const Center(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              CircularProgressIndicator(color: AppColors.primary),
              SizedBox(height: 16),
              Text(
                'جاري فحص الاتصال براوتر وشبكة الفرع المصرح بها...',
                style: TextStyle(fontSize: 13, color: Colors.grey),
              ),
            ],
          ),
        ),
      );
    }

    // ── حاجز الأمان: غير مصرح بدخول كشك البصمة من خارج راوتر الفرع ──
    if (_ipAuthResult != null && !_ipAuthResult!.isAuthorized) {
      return Scaffold(
        backgroundColor: isDark
            ? AppColors.darkBackground
            : const Color(0xFFF8FAFC),
        appBar: AppBar(
          title: const Text(
            'تقييد أمان كشك البصمة',
            style: TextStyle(fontWeight: FontWeight.bold, fontSize: 16),
          ),
          actions: [
            IconButton(
              icon: const Icon(Icons.refresh_rounded),
              tooltip: 'إعادة فحص الاتصال',
              onPressed: _checkBranchIpAuth,
            ),
          ],
        ),
        body: SafeArea(
          child: Center(
            child: SingleChildScrollView(
              padding: const EdgeInsets.all(24),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Container(
                    width: 88,
                    height: 88,
                    decoration: BoxDecoration(
                      color: AppColors.danger.withValues(alpha: 0.12),
                      shape: BoxShape.circle,
                    ),
                    child: const Icon(
                      Icons.gpp_bad_rounded,
                      size: 52,
                      color: AppColors.danger,
                    ),
                  ),
                  const SizedBox(height: 20),
                  const Text(
                    'غير مصرح بفتح كشك البصمة',
                    style: TextStyle(
                      fontSize: 20,
                      fontWeight: FontWeight.bold,
                      color: AppColors.danger,
                    ),
                    textAlign: TextAlign.center,
                  ),
                  const SizedBox(height: 8),
                  Text(
                    'تم تقييد كشك البصمة الإلكترونية بالاتصال المباشر براوتر وشبكة الفرع المصرح بها حصراً.',
                    style: TextStyle(
                      fontSize: 13,
                      color: isDark ? Colors.white70 : const Color(0xFF64748B),
                      height: 1.4,
                    ),
                    textAlign: TextAlign.center,
                  ),
                  const SizedBox(height: 24),

                  // بطاقة تفاصيل التقييد
                  Container(
                    width: double.infinity,
                    padding: const EdgeInsets.all(16),
                    decoration: BoxDecoration(
                      color: isDark ? const Color(0xFF1E293B) : Colors.white,
                      borderRadius: BorderRadius.circular(18),
                      border: Border.all(
                        color: AppColors.danger.withValues(alpha: 0.3),
                      ),
                      boxShadow: [
                        BoxShadow(
                          color: Colors.black.withValues(alpha: 0.04),
                          blurRadius: 10,
                          offset: const Offset(0, 4),
                        ),
                      ],
                    ),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Row(
                          children: [
                            const Icon(
                              Icons.location_on_rounded,
                              size: 18,
                              color: AppColors.primary,
                            ),
                            const SizedBox(width: 8),
                            const Text(
                              'الفرع المطلوب:',
                              style: TextStyle(
                                fontSize: 12,
                                color: Colors.grey,
                              ),
                            ),
                            const Spacer(),
                            Text(
                              _ipAuthResult?.targetBranchName ?? 'الفرع',
                              style: const TextStyle(
                                fontSize: 13,
                                fontWeight: FontWeight.bold,
                              ),
                            ),
                          ],
                        ),
                        const Divider(height: 20),
                        Row(
                          children: [
                            const Icon(
                              Icons.wifi_rounded,
                              size: 18,
                              color: AppColors.warning,
                            ),
                            const SizedBox(width: 8),
                            const Text(
                              'عنوان الـ IP المكتشف:',
                              style: TextStyle(
                                fontSize: 12,
                                color: Colors.grey,
                              ),
                            ),
                            const Spacer(),
                            Container(
                              padding: const EdgeInsets.symmetric(
                                horizontal: 8,
                                vertical: 3,
                              ),
                              decoration: BoxDecoration(
                                color: AppColors.danger.withValues(alpha: 0.1),
                                borderRadius: BorderRadius.circular(8),
                              ),
                              child: Text(
                                _ipAuthResult?.currentIp ?? 'غير معروف',
                                style: const TextStyle(
                                  fontSize: 12,
                                  fontWeight: FontWeight.bold,
                                  color: AppColors.danger,
                                ),
                              ),
                            ),
                          ],
                        ),
                        const Divider(height: 20),
                        Text(
                          _ipAuthResult?.message ?? '',
                          style: const TextStyle(
                            fontSize: 12,
                            color: AppColors.danger,
                            height: 1.5,
                          ),
                        ),
                      ],
                    ),
                  ),

                  const SizedBox(height: 20),

                  // إمكانية تبديل الفرع في حال كان للموظف فرع آخر مصرح به
                  if (allBranches.isNotEmpty) ...[
                    if (canSwitchBranch)
                      Container(
                        padding: const EdgeInsets.symmetric(
                          horizontal: 14,
                          vertical: 4,
                        ),
                        decoration: BoxDecoration(
                          color: isDark
                              ? const Color(0xFF1E293B)
                              : const Color(0xFFF1F5F9),
                          borderRadius: BorderRadius.circular(14),
                          border: Border.all(
                            color: isDark
                                ? AppColors.darkBorder
                                : const Color(0xFFE2E8F0),
                          ),
                        ),
                        child: DropdownButtonHideUnderline(
                          child: DropdownButton<String>(
                            value:
                                _selectedKioskBranchId.isNotEmpty &&
                                    allBranches.any(
                                      (b) => b.id == _selectedKioskBranchId,
                                    )
                                ? _selectedKioskBranchId
                                : allBranches.first.id,
                            isExpanded: true,
                            dropdownColor: isDark
                                ? const Color(0xFF1E293B)
                                : Colors.white,
                            items: allBranches.map((b) {
                              return DropdownMenuItem(
                                value: b.id,
                                child: Text(
                                  'تبديل الفرع: ${b.name}',
                                  style: const TextStyle(
                                    fontSize: 12,
                                    fontWeight: FontWeight.bold,
                                  ),
                                ),
                              );
                            }).toList(),
                            onChanged: (val) {
                              if (val != null) {
                                setState(() => _selectedKioskBranchId = val);
                                _checkBranchIpAuth();
                              }
                            },
                          ),
                        ),
                      )
                    else
                      Container(
                        padding: const EdgeInsets.symmetric(
                          horizontal: 14,
                          vertical: 10,
                        ),
                        decoration: BoxDecoration(
                          color: AppColors.accentCyan.withValues(alpha: 0.1),
                          borderRadius: BorderRadius.circular(14),
                          border: Border.all(
                            color: AppColors.accentCyan.withValues(alpha: 0.3),
                          ),
                        ),
                        child: Row(
                          mainAxisAlignment: MainAxisAlignment.center,
                          children: [
                            const Icon(
                              Icons.lock_rounded,
                              size: 16,
                              color: AppColors.accentCyan,
                            ),
                            const SizedBox(width: 8),
                            Text(
                              'الفرع المعتمد: ${allBranches.firstWhere((b) => b.id == _selectedKioskBranchId, orElse: () => allBranches.first).name}',
                              style: const TextStyle(
                                fontSize: 13,
                                fontWeight: FontWeight.bold,
                                color: AppColors.accentCyan,
                              ),
                            ),
                          ],
                        ),
                      ),
                    const SizedBox(height: 16),
                  ],

                  // أزرار التحكم
                  Row(
                    children: [
                      Expanded(
                        child: OutlinedButton.icon(
                          onPressed: () => Navigator.pop(context),
                          style: OutlinedButton.styleFrom(
                            padding: const EdgeInsets.symmetric(vertical: 13),
                            shape: RoundedRectangleBorder(
                              borderRadius: BorderRadius.circular(14),
                            ),
                          ),
                          icon: const Icon(Icons.arrow_back_rounded, size: 18),
                          label: const Text(
                            'العودة للرئيسية',
                            style: TextStyle(
                              fontWeight: FontWeight.bold,
                              fontSize: 13,
                            ),
                          ),
                        ),
                      ),
                      const SizedBox(width: 12),
                      Expanded(
                        child: ElevatedButton.icon(
                          onPressed: _checkBranchIpAuth,
                          style: ElevatedButton.styleFrom(
                            backgroundColor: AppColors.primary,
                            foregroundColor: Colors.white,
                            padding: const EdgeInsets.symmetric(vertical: 13),
                            shape: RoundedRectangleBorder(
                              borderRadius: BorderRadius.circular(14),
                            ),
                          ),
                          icon: const Icon(Icons.refresh_rounded, size: 18),
                          label: const Text(
                            'إعادة الفحص',
                            style: TextStyle(
                              fontWeight: FontWeight.bold,
                              fontSize: 13,
                            ),
                          ),
                        ),
                      ),
                    ],
                  ),
                ],
              ),
            ),
          ),
        ),
      );
    }

    // ── واجهة الكشك المعتمدة بعد التحقق من راوتر الفرع ──
    final matchedEmp = _findMatchedEmployee(_inputCode);
    final matchedActiveShift = matchedEmp != null ? _getEmployeeActiveShift(matchedEmp) : null;
    final isShiftActive = matchedActiveShift != null;
    final isOnBreak = matchedActiveShift != null &&
        (matchedActiveShift['isOnBreak'] == true ||
         matchedActiveShift['isPaused'] == true ||
         matchedActiveShift['status'] == 'break');

    final clockTimeStr = DateFormat(
      'hh:mm:ss a',
      'ar_EG',
    ).format(_currentClock);
    final clockDateStr = DateFormat(
      'EEEE، d MMMM yyyy',
      'ar_EG',
    ).format(_currentClock);

    return Scaffold(
      backgroundColor: isDark
          ? AppColors.darkBackground
          : const Color(0xFFF1F5F9),
      appBar: AppBar(
        title: const Row(
          children: [
            Icon(
              Icons.desktop_windows_rounded,
              color: AppColors.primary,
              size: 22,
            ),
            SizedBox(width: 8),
            Text(
              'كشك البصمة والدوام الذكي',
              style: TextStyle(fontWeight: FontWeight.bold, fontSize: 16),
            ),
          ],
        ),
        actions: [
          IconButton(
            tooltip: 'تحديث بيانات الكشك',
            icon: const Icon(Icons.refresh_rounded),
            onPressed: () {
              ref.read(employeeDataProvider.notifier).refresh();
              _checkBranchIpAuth();
            },
          ),
        ],
      ),
      body: SafeArea(
        child: SingleChildScrollView(
          padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
          child: Column(
            children: [
              // ⏱️ رأس الكشك مع التوقيت الرقمي الحي والفرع
              Container(
                width: double.infinity,
                padding: const EdgeInsets.all(16),
                decoration: BoxDecoration(
                  gradient: const LinearGradient(
                    colors: [Color(0xFF0F172A), Color(0xFF1E293B)],
                    begin: Alignment.topRight,
                    end: Alignment.bottomLeft,
                  ),
                  borderRadius: BorderRadius.circular(20),
                  boxShadow: [
                    BoxShadow(
                      color: Colors.black.withValues(alpha: 0.15),
                      blurRadius: 10,
                      offset: const Offset(0, 4),
                    ),
                  ],
                ),
                child: Column(
                  children: [
                    Row(
                      mainAxisAlignment: MainAxisAlignment.spaceBetween,
                      children: [
                        Row(
                          children: [
                            Container(
                              width: 38,
                              height: 38,
                              decoration: BoxDecoration(
                                color: Colors.white,
                                borderRadius: BorderRadius.circular(10),
                              ),
                              padding: const EdgeInsets.all(2),
                              child: Image.asset(
                                'assets/images/app_logo.png',
                                fit: BoxFit.contain,
                              ),
                            ),
                            const SizedBox(width: 10),
                            const Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text(
                                  'منظومة إدارة الصيدليات',
                                  style: TextStyle(
                                    color: Colors.white,
                                    fontWeight: FontWeight.bold,
                                    fontSize: 13,
                                  ),
                                ),
                                Text(
                                  'محطة الحضور الميداني (Kiosk Station)',
                                  style: TextStyle(
                                    color: Colors.white70,
                                    fontSize: 10,
                                  ),
                                ),
                              ],
                            ),
                          ],
                        ),
                        // قائمة اختيار أو قفل فرع الكشك المخصص للموظف فقط
                        if (allowedKioskBranches.isNotEmpty) ...[
                          if (canSwitchBranch)
                            DropdownButtonHideUnderline(
                              child: DropdownButton<String>(
                                value:
                                    _selectedKioskBranchId.isNotEmpty &&
                                        allowedKioskBranches.any(
                                          (b) => b.id == _selectedKioskBranchId,
                                        )
                                    ? _selectedKioskBranchId
                                    : allowedKioskBranches.first.id,
                                dropdownColor: const Color(0xFF1E293B),
                                icon: const Icon(
                                  Icons.arrow_drop_down,
                                  color: Colors.white70,
                                ),
                                items: allowedKioskBranches.map((b) {
                                  return DropdownMenuItem(
                                    value: b.id,
                                    child: Text(
                                      b.name,
                                      style: const TextStyle(
                                        color: Colors.white,
                                        fontSize: 11,
                                        fontWeight: FontWeight.bold,
                                      ),
                                    ),
                                  );
                                }).toList(),
                                onChanged: (val) {
                                  if (val != null) {
                                    setState(
                                      () => _selectedKioskBranchId = val,
                                    );
                                    _checkBranchIpAuth();
                                  }
                                },
                              ),
                            )
                          else
                            Container(
                              padding: const EdgeInsets.symmetric(
                                horizontal: 10,
                                vertical: 4,
                              ),
                              decoration: BoxDecoration(
                                color: Colors.white.withValues(alpha: 0.1),
                                borderRadius: BorderRadius.circular(10),
                                border: Border.all(color: Colors.white24),
                              ),
                              child: Row(
                                mainAxisSize: MainAxisSize.min,
                                children: [
                                  const Icon(
                                    Icons.lock_rounded,
                                    size: 12,
                                    color: AppColors.accentCyan,
                                  ),
                                  const SizedBox(width: 4),
                                  Text(
                                    allowedKioskBranches
                                        .firstWhere(
                                          (b) => b.id == _selectedKioskBranchId,
                                          orElse: () =>
                                              allowedKioskBranches.first,
                                        )
                                        .name,
                                    style: const TextStyle(
                                      color: Colors.white,
                                      fontSize: 11,
                                      fontWeight: FontWeight.bold,
                                    ),
                                  ),
                                ],
                              ),
                            ),
                        ],
                      ],
                    ),
                    const SizedBox(height: 14),
                    Text(
                      clockTimeStr,
                      style: const TextStyle(
                        color: AppColors.accentCyan,
                        fontSize: 28,
                        fontWeight: FontWeight.bold,
                        fontFamily: 'monospace',
                        letterSpacing: 2,
                      ),
                    ),
                    const SizedBox(height: 2),
                    Text(
                      clockDateStr,
                      style: const TextStyle(
                        color: Colors.white70,
                        fontSize: 12,
                      ),
                    ),
                    const SizedBox(height: 10),

                    // شارة اعتماد راوتر الفرع النشط
                    Container(
                      padding: const EdgeInsets.symmetric(
                        horizontal: 10,
                        vertical: 4,
                      ),
                      decoration: BoxDecoration(
                        color: AppColors.primary.withValues(alpha: 0.15),
                        borderRadius: BorderRadius.circular(20),
                        border: Border.all(
                          color: AppColors.primary.withValues(alpha: 0.4),
                        ),
                      ),
                      child: Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          const Icon(
                            Icons.verified_user_rounded,
                            color: AppColors.primary,
                            size: 14,
                          ),
                          const SizedBox(width: 6),
                          Text(
                            'شبكة راوتر الفرع معتمدة ومطابقة ✅ (${_currentDeviceIp ?? "IP"})',
                            style: const TextStyle(
                              color: Colors.white,
                              fontSize: 11,
                              fontWeight: FontWeight.bold,
                            ),
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
              ),

              const SizedBox(height: 14),

              // 🪪 بطاقة الموظف المكتشف (Employee Card Preview)
              if (matchedEmp != null) ...[
                Container(
                  width: double.infinity,
                  padding: const EdgeInsets.all(16),
                  decoration: BoxDecoration(
                    color:
                        Theme.of(context).cardTheme.color ??
                        (isDark ? AppColors.darkSurface : Colors.white),
                    borderRadius: BorderRadius.circular(20),
                    border: Border.all(color: AppColors.primary, width: 1.5),
                    boxShadow: [
                      BoxShadow(
                        color: AppColors.primary.withValues(alpha: 0.08),
                        blurRadius: 10,
                        offset: const Offset(0, 4),
                      ),
                    ],
                  ),
                  child: Column(
                    children: [
                      Row(
                        children: [
                          Container(
                            width: 52,
                            height: 52,
                            decoration: BoxDecoration(
                              shape: BoxShape.circle,
                              border: Border.all(
                                color: AppColors.primary,
                                width: 2,
                              ),
                            ),
                            child: ClipOval(
                              child:
                                  (matchedEmp.fullPhotoUrl != null &&
                                      matchedEmp.fullPhotoUrl!.isNotEmpty)
                                  ? CachedNetworkImage(
                                      imageUrl: matchedEmp.fullPhotoUrl!,
                                      fit: BoxFit.cover,
                                      placeholder: (_, _) => CircleAvatar(
                                        backgroundColor: AppColors.primary
                                            .withValues(alpha: 0.15),
                                        child: Text(
                                          matchedEmp.name.isNotEmpty
                                              ? matchedEmp.name[0]
                                              : 'U',
                                          style: const TextStyle(
                                            color: AppColors.primary,
                                            fontWeight: FontWeight.bold,
                                          ),
                                        ),
                                      ),
                                      errorWidget: (_, _, _) => CircleAvatar(
                                        backgroundColor: AppColors.primary
                                            .withValues(alpha: 0.15),
                                        child: Text(
                                          matchedEmp.name.isNotEmpty
                                              ? matchedEmp.name[0]
                                              : 'U',
                                          style: const TextStyle(
                                            color: AppColors.primary,
                                            fontWeight: FontWeight.bold,
                                          ),
                                        ),
                                      ),
                                    )
                                  : CircleAvatar(
                                      backgroundColor: AppColors.primary
                                          .withValues(alpha: 0.15),
                                      child: Text(
                                        matchedEmp.name.isNotEmpty
                                            ? matchedEmp.name[0]
                                            : 'U',
                                        style: const TextStyle(
                                          color: AppColors.primary,
                                          fontWeight: FontWeight.bold,
                                        ),
                                      ),
                                    ),
                            ),
                          ),
                          const SizedBox(width: 12),
                          Expanded(
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text(
                                  matchedEmp.name,
                                  style: const TextStyle(
                                    fontWeight: FontWeight.bold,
                                    fontSize: 16,
                                  ),
                                ),
                                const SizedBox(height: 2),
                                Text(
                                  '${matchedEmp.jobTitle} • كود: ${matchedEmp.code}',
                                  style: const TextStyle(
                                    fontSize: 12,
                                    color: Colors.grey,
                                  ),
                                ),
                              ],
                            ),
                          ),
                          IconButton(
                            icon: const Icon(
                              Icons.close_rounded,
                              color: Colors.grey,
                            ),
                            onPressed: _onClear,
                          ),
                        ],
                      ),
                      const SizedBox(height: 14),

                      // أزرار الحضور والانصراف والبريك (موثقة بالكامل بكاميرا الوجه والذكاء الاصطناعي مع الحماية الصارمة من الفروع الأخرى)
                      Builder(
                        builder: (context) {
                          final isBranchAuthorized =
                              _isEmployeeAuthorizedForBranch(
                                matchedEmp,
                                _selectedKioskBranchId,
                              );

                          if (!isBranchAuthorized) {
                            return Container(
                              width: double.infinity,
                              padding: const EdgeInsets.symmetric(
                                horizontal: 14,
                                vertical: 12,
                              ),
                              decoration: BoxDecoration(
                                color: AppColors.danger.withValues(alpha: 0.1),
                                borderRadius: BorderRadius.circular(14),
                                border: Border.all(
                                  color: AppColors.danger.withValues(
                                    alpha: 0.35,
                                  ),
                                ),
                              ),
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  const Row(
                                    children: [
                                      Icon(
                                        Icons.block_rounded,
                                        color: AppColors.danger,
                                        size: 20,
                                      ),
                                      SizedBox(width: 8),
                                      Text(
                                        '⛔ غير مصرح بالبصمة من هذا الفرع!',
                                        style: TextStyle(
                                          color: AppColors.danger,
                                          fontWeight: FontWeight.bold,
                                          fontSize: 13,
                                        ),
                                      ),
                                    ],
                                  ),
                                  const SizedBox(height: 6),
                                  Text(
                                    'الموظف (${matchedEmp.name}) معين في فرع (${(matchedEmp.branchName != null && matchedEmp.branchName!.isNotEmpty) ? matchedEmp.branchName! : "فرع آخر"}).\nممنوع تماماً من تسجيل الحضور أو الانصراف عبر كشك هذا الفرع.',
                                    style: TextStyle(
                                      color: isDark
                                          ? Colors.red.shade200
                                          : const Color(0xFF991B1B),
                                      fontSize: 11.5,
                                      height: 1.35,
                                    ),
                                  ),
                                  const SizedBox(height: 10),
                                  SizedBox(
                                    width: double.infinity,
                                    child: ElevatedButton.icon(
                                      onPressed: null,
                                      icon: const Icon(
                                        Icons.lock_rounded,
                                        size: 16,
                                      ),
                                      label: const Text(
                                        'البصمة محظورة للموظف من هذا الفرع',
                                        style: TextStyle(
                                          fontWeight: FontWeight.bold,
                                          fontSize: 12,
                                        ),
                                      ),
                                      style: ElevatedButton.styleFrom(
                                        backgroundColor: Colors.grey.shade400,
                                        foregroundColor: Colors.white,
                                        shape: RoundedRectangleBorder(
                                          borderRadius: BorderRadius.circular(
                                            10,
                                          ),
                                        ),
                                      ),
                                    ),
                                  ),
                                ],
                              ),
                            );
                          }

                          return Row(
                            children: [
                              if (!isShiftActive) ...[
                                Expanded(
                                  child: ElevatedButton.icon(
                                    onPressed: _isPunching
                                        ? null
                                        : () =>
                                              _handlePunchWithFaceVerification(
                                                targetUser: matchedEmp,
                                                actionType: 'start_shift',
                                                actionTitle: 'تسجيل حضور وبدء الوردية 🟢',
                                                color: AppColors.primary,
                                              ),
                                    style: ElevatedButton.styleFrom(
                                      backgroundColor: AppColors.primary,
                                      foregroundColor: Colors.white,
                                      shape: RoundedRectangleBorder(
                                        borderRadius: BorderRadius.circular(12),
                                      ),
                                      padding: const EdgeInsets.symmetric(
                                        vertical: 12,
                                      ),
                                    ),
                                    icon: const Icon(
                                      Icons.play_arrow_rounded,
                                      size: 20,
                                    ),
                                    label: const Text(
                                      'تسجيل حضور (بدء)',
                                      style: TextStyle(
                                        fontWeight: FontWeight.bold,
                                        fontSize: 13,
                                      ),
                                    ),
                                  ),
                                ),
                              ] else ...[
                                Expanded(
                                  child: OutlinedButton.icon(
                                    onPressed: _isPunching
                                        ? null
                                        : () =>
                                              _handlePunchWithFaceVerification(
                                                targetUser: matchedEmp,
                                                actionType: isOnBreak
                                                    ? 'break_end'
                                                    : 'break_start',
                                                actionTitle: isOnBreak
                                                    ? 'استئناف الوردية وإنهاء الراحة ☕'
                                                    : 'بدء استراحة البريك ⏸️',
                                                color: AppColors.warning,
                                              ),
                                    style: OutlinedButton.styleFrom(
                                      side: const BorderSide(
                                        color: AppColors.warning,
                                        width: 1.5,
                                      ),
                                      shape: RoundedRectangleBorder(
                                        borderRadius: BorderRadius.circular(12),
                                      ),
                                      padding: const EdgeInsets.symmetric(
                                        vertical: 11,
                                      ),
                                    ),
                                    icon: Icon(
                                      isOnBreak
                                          ? Icons.play_arrow_rounded
                                          : Icons.coffee_rounded,
                                      size: 18,
                                      color: AppColors.warning,
                                    ),
                                    label: Text(
                                      isOnBreak
                                          ? 'استئناف الوردية'
                                          : 'استراحة بريك',
                                      style: const TextStyle(
                                        fontWeight: FontWeight.bold,
                                        fontSize: 12,
                                        color: AppColors.warning,
                                      ),
                                    ),
                                  ),
                                ),
                                const SizedBox(width: 8),
                                Expanded(
                                  child: ElevatedButton.icon(
                                    onPressed: _isPunching
                                        ? null
                                        : () =>
                                              _handlePunchWithFaceVerification(
                                                targetUser: matchedEmp,
                                                actionType: 'stop_shift',
                                                actionTitle: 'توثيق الانصراف وإنهاء الوردية 🔴',
                                                color: AppColors.danger,
                                              ),
                                    style: ElevatedButton.styleFrom(
                                      backgroundColor: AppColors.danger,
                                      foregroundColor: Colors.white,
                                      shape: RoundedRectangleBorder(
                                        borderRadius: BorderRadius.circular(12),
                                      ),
                                      padding: const EdgeInsets.symmetric(
                                        vertical: 11,
                                      ),
                                    ),
                                    icon: const Icon(
                                      Icons.stop_rounded,
                                      size: 18,
                                    ),
                                    label: const Text(
                                      'إنهاء الوردية',
                                      style: TextStyle(
                                        fontWeight: FontWeight.bold,
                                        fontSize: 12,
                                      ),
                                    ),
                                  ),
                                ),
                              ],
                            ],
                          );
                        },
                      ),
                    ],
                  ),
                ),
                const SizedBox(height: 14),
              ],

              // 🔢 لوحة إدخال كود الموظف السريعة (PIN Keypad)
              Container(
                width: double.infinity,
                padding: const EdgeInsets.all(16),
                decoration: BoxDecoration(
                  color:
                      Theme.of(context).cardTheme.color ??
                      (isDark ? AppColors.darkSurface : Colors.white),
                  borderRadius: BorderRadius.circular(20),
                  border: Border.all(
                    color: isDark
                        ? AppColors.darkBorder
                        : const Color(0xFFE2E8F0),
                  ),
                ),
                child: Column(
                  children: [
                    // شاشة عرض الكود
                    Container(
                      width: double.infinity,
                      padding: const EdgeInsets.symmetric(
                        horizontal: 16,
                        vertical: 12,
                      ),
                      decoration: BoxDecoration(
                        color: isDark
                            ? Colors.black26
                            : const Color(0xFFF8FAFC),
                        borderRadius: BorderRadius.circular(14),
                        border: Border.all(
                          color: AppColors.primary.withValues(alpha: 0.3),
                        ),
                      ),
                      child: Row(
                        mainAxisAlignment: MainAxisAlignment.spaceBetween,
                        children: [
                          const Icon(
                            Icons.pin_rounded,
                            color: AppColors.primary,
                            size: 22,
                          ),
                          Text(
                            _inputCode.isEmpty
                                ? 'ادخل كود الموظف...'
                                : _inputCode,
                            style: TextStyle(
                              fontSize: 20,
                              fontWeight: FontWeight.bold,
                              letterSpacing: _inputCode.isEmpty ? 0 : 4,
                              color: _inputCode.isEmpty
                                  ? Colors.grey
                                  : (isDark
                                        ? Colors.white
                                        : const Color(0xFF0F172A)),
                            ),
                          ),
                          if (_inputCode.isNotEmpty)
                            IconButton(
                              icon: const Icon(
                                Icons.close_rounded,
                                size: 18,
                                color: Colors.grey,
                              ),
                              onPressed: _onClear,
                            )
                          else
                            const SizedBox(width: 24),
                        ],
                      ),
                    ),

                    const SizedBox(height: 14),

                    // شبكة الأزرار الرقمية 1-9 و 0
                    GridView.count(
                      shrinkWrap: true,
                      physics: const NeverScrollableScrollPhysics(),
                      crossAxisCount: 3,
                      childAspectRatio: 1.8,
                      mainAxisSpacing: 8,
                      crossAxisSpacing: 8,
                      children: [
                        ...['1', '2', '3', '4', '5', '6', '7', '8', '9'].map(
                          (digit) => _buildKeypadButton(
                            digit,
                            () => _onKeypadTap(digit),
                            isDark,
                          ),
                        ),
                        _buildKeypadActionButton(
                          'مسح',
                          Icons.backspace_rounded,
                          _onBackspace,
                          isDark,
                          color: AppColors.warning,
                        ),
                        _buildKeypadButton(
                          '0',
                          () => _onKeypadTap('0'),
                          isDark,
                        ),
                        _buildKeypadActionButton(
                          'تصفير',
                          Icons.clear_all_rounded,
                          _onClear,
                          isDark,
                          color: AppColors.danger,
                        ),
                      ],
                    ),

                    const SizedBox(height: 16),

                    // زر البصمة الذكية بالوجه
                    SizedBox(
                      width: double.infinity,
                      height: 50,
                      child: OutlinedButton.icon(
                        onPressed: _handleFaceScanPunch,
                        style: OutlinedButton.styleFrom(
                          side: const BorderSide(
                            color: AppColors.primary,
                            width: 1.5,
                          ),
                          shape: RoundedRectangleBorder(
                            borderRadius: BorderRadius.circular(14),
                          ),
                          backgroundColor: AppColors.primary.withValues(
                            alpha: 0.05,
                          ),
                        ),
                        icon: const Icon(
                          Icons.camera_front_rounded,
                          color: AppColors.primary,
                          size: 22,
                        ),
                        label: Text(
                          matchedEmp != null
                              ? 'التحقق ببصمة الوجه للموظف ${matchedEmp.name}'
                              : 'بصمة الوجه الذكية بالكاميرا (Zero-Touch)',
                          style: const TextStyle(
                            fontWeight: FontWeight.bold,
                            fontSize: 13,
                            color: AppColors.primary,
                          ),
                        ),
                      ),
                    ),
                  ],
                ),
              ),

              const SizedBox(height: 16),
            ],
          ),
        ),
      ),
    );
  }

  Widget _buildKeypadButton(String digit, VoidCallback onTap, bool isDark) {
    return Material(
      color: isDark ? const Color(0xFF1E293B) : const Color(0xFFF1F5F9),
      borderRadius: BorderRadius.circular(12),
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(12),
        child: Center(
          child: Text(
            digit,
            style: TextStyle(
              fontSize: 22,
              fontWeight: FontWeight.bold,
              color: isDark ? Colors.white : const Color(0xFF0F172A),
            ),
          ),
        ),
      ),
    );
  }

  Widget _buildKeypadActionButton(
    String label,
    IconData icon,
    VoidCallback onTap,
    bool isDark, {
    required Color color,
  }) {
    return Material(
      color: color.withValues(alpha: isDark ? 0.2 : 0.1),
      borderRadius: BorderRadius.circular(12),
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(12),
        child: Center(child: Icon(icon, color: color, size: 22)),
      ),
    );
  }
}
