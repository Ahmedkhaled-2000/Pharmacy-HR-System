import 'dart:convert';

import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:image/image.dart' as img;
import 'package:image_picker/image_picker.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../../core/constants/app_colors.dart';
import '../../../core/network/api_client.dart';
import '../../../core/services/mobile_permission_service.dart';
import '../../../data/models/user_model.dart';
import '../../../data/repositories/employee_repository.dart';
import '../../providers/auth_provider.dart';
import '../../providers/employee_data_provider.dart';
import '../../widgets/dialogs/access_denied_dialog.dart';
import '../../widgets/permission_gate.dart';

class ProfileScreen extends ConsumerStatefulWidget {
  final UserModel user;

  const ProfileScreen({super.key, required this.user});

  @override
  ConsumerState<ProfileScreen> createState() => _ProfileScreenState();
}

class _ProfileScreenState extends ConsumerState<ProfileScreen> {
  static const MethodChannel _docPickerChannel = MethodChannel(
    'com.pharma.employee/document_picker',
  );

  static const List<String> _presetDocTypes = [
    'الرقم القومي (وجه وظهر)',
    'فيش وتشبيه جنائي',
    'شهادة التخرج / المؤهل',
    'كارنيه النقابة / مزاولة المهنة',
    'الموقف من التجنيد',
    'الشهادة الصحية',
    'عقد العمل الموقع',
    'شهادة ميلاد مميكنة',
  ];

  bool _isUploadingPhoto = false;
  bool _isUploadingDoc = false;

  String _resolveDocUrl(String? rawUrl) {
    if (rawUrl == null || rawUrl.trim().isEmpty) return '';
    final t = rawUrl.trim();
    if (t.startsWith('http://') ||
        t.startsWith('https://') ||
        t.startsWith('data:')) {
      return t;
    }
    if (t.startsWith('/')) return '${ApiClient.origin}$t';
    return '${ApiClient.origin}/$t';
  }

  String _formatPhonesDisplay(UserModel user) {
    final nums = <String>[];
    for (final p in user.phones) {
      final n = p['number']?.toString().trim() ?? '';
      if (n.isNotEmpty && !nums.contains(n)) {
        final t = p['type']?.toString() ?? 'mobile';
        nums.add(t == 'whatsapp' ? '$n (واتساب)' : n);
      }
    }
    if (nums.isEmpty && (user.phone?.trim().isNotEmpty ?? false)) {
      nums.add(user.phone!.trim());
    }
    return nums.isEmpty ? 'غير مسجل' : nums.join('  •  ');
  }

  String _valOrDash(String? v, [String fallback = 'غير مسجل']) {
    if (v == null || v.trim().isEmpty || v.trim() == 'null') return fallback;
    return v.trim();
  }

  Future<void> _pickAndUploadPhoto(
    ImageSource source, {
    required bool canEditPersonal,
    required String editBlockMode,
  }) async {
    Navigator.pop(context); // Close bottom sheet
    if (!canEditPersonal) {
      if (editBlockMode == 'locked') {
        await AccessDeniedDialog.show(
          context,
          screenKey: 'canEditPersonalProfile',
        );
      }
      return;
    }
    try {
      final picker = ImagePicker();
      final pickedFile = await picker.pickImage(
        source: source,
        maxWidth: 800,
        maxHeight: 800,
        imageQuality: 85,
      );

      if (pickedFile == null) return;

      setState(() => _isUploadingPhoto = true);

      final rawBytes = await pickedFile.readAsBytes();
      Uint8List finalBytes = rawBytes;
      try {
        final decoded = img.decodeImage(rawBytes);
        if (decoded != null) {
          final resized = img.copyResize(
            decoded,
            width: 400,
            height: 400,
            interpolation: img.Interpolation.linear,
          );
          finalBytes = Uint8List.fromList(img.encodeJpg(resized, quality: 85));
        }
      } catch (err) {
        debugPrint('[ProfilePhoto] Image processing error: $err');
      }

      final repo = ref.read(employeeRepositoryProvider);
      final currentUser = ref.read(authProvider).user ?? widget.user;

      // رفع الصورة كمرفق أولاً ثم إرسال طلب تغيير الصورة للإدارة العليا (لا يُعدل الملف قبل الاعتماد)
      final newUrl = await repo.uploadProfilePhoto(
        user: currentUser,
        imageBytes: finalBytes,
        mimeType: 'image/jpeg',
      );

      if (newUrl == null) {
        if (!mounted) return;
        setState(() => _isUploadingPhoto = false);
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text('⚠️ تعذر تجهيز الصورة، يرجى المحاولة لاحقاً'),
            backgroundColor: AppColors.danger,
          ),
        );
        return;
      }

      final sent = await repo.submitProfileChangeRequest(
        user: currentUser,
        currentData: {'photoUrl': currentUser.photoUrl ?? ''},
        proposedChanges: {'photoUrl': newUrl},
        reason: 'طلب تحديث الصورة الشخصية من تطبيق الأندرويد',
      );

      if (!mounted) return;
      setState(() => _isUploadingPhoto = false);
      ref.read(employeeDataProvider.notifier).refresh(force: true);

      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            sent
                ? '📨 تم إرسال الصورة الجديدة للإدارة العليا للمراجعة والاعتماد قبل تطبيقها على ملفك.'
                : '⚠️ تعذر إرسال الطلب، تم حفظه في طابور المزامنة.',
          ),
          backgroundColor: AppColors.primary,
          duration: const Duration(seconds: 4),
        ),
      );
    } catch (e) {
      if (mounted) {
        setState(() => _isUploadingPhoto = false);
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text('خطأ أثناء اختيار الصورة: $e'),
            backgroundColor: AppColors.danger,
          ),
        );
      }
    }
  }

  void _showPhotoOptions({
    required bool canEditPersonal,
    required String editBlockMode,
  }) {
    if (!canEditPersonal) {
      if (editBlockMode == 'locked') {
        AccessDeniedDialog.show(context, screenKey: 'canEditPersonalProfile');
      } else {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text(
              '⛔ تعديل البيانات الشخصية والصور غير مفعل لحسابك حالياً',
            ),
          ),
        );
      }
      return;
    }

    final isDark = Theme.of(context).brightness == Brightness.dark;
    showModalBottomSheet(
      context: context,
      backgroundColor: isDark ? AppColors.darkSurface : Colors.white,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(24)),
      ),
      builder: (ctx) {
        return SafeArea(
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 20),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                Container(
                  width: 40,
                  height: 4,
                  decoration: BoxDecoration(
                    color: Colors.grey.withValues(alpha: 0.3),
                    borderRadius: BorderRadius.circular(4),
                  ),
                ),
                const SizedBox(height: 16),
                const Text(
                  'طلب تغيير الصورة الشخصية',
                  style: TextStyle(fontWeight: FontWeight.bold, fontSize: 16),
                ),
                const SizedBox(height: 6),
                const Text(
                  'سيتم إرسال الصورة الجديدة للإدارة العليا لاعتمادها وتطبيقها على ملفك الوظيفي',
                  style: TextStyle(fontSize: 12, color: Colors.grey),
                  textAlign: TextAlign.center,
                ),
                const SizedBox(height: 20),
                Row(
                  children: [
                    Expanded(
                      child: InkWell(
                        onTap: () => _pickAndUploadPhoto(
                          ImageSource.camera,
                          canEditPersonal: canEditPersonal,
                          editBlockMode: editBlockMode,
                        ),
                        borderRadius: BorderRadius.circular(16),
                        child: Container(
                          padding: const EdgeInsets.symmetric(vertical: 18),
                          decoration: BoxDecoration(
                            color: AppColors.primary.withValues(alpha: 0.1),
                            borderRadius: BorderRadius.circular(16),
                            border: Border.all(
                              color: AppColors.primary.withValues(alpha: 0.3),
                            ),
                          ),
                          child: const Column(
                            children: [
                              Icon(
                                Icons.camera_alt_rounded,
                                color: AppColors.primary,
                                size: 30,
                              ),
                              SizedBox(height: 8),
                              Text(
                                'التقاط بالكاميرا',
                                style: TextStyle(
                                  fontWeight: FontWeight.bold,
                                  fontSize: 13,
                                  color: AppColors.primary,
                                ),
                              ),
                            ],
                          ),
                        ),
                      ),
                    ),
                    const SizedBox(width: 14),
                    Expanded(
                      child: InkWell(
                        onTap: () => _pickAndUploadPhoto(
                          ImageSource.gallery,
                          canEditPersonal: canEditPersonal,
                          editBlockMode: editBlockMode,
                        ),
                        borderRadius: BorderRadius.circular(16),
                        child: Container(
                          padding: const EdgeInsets.symmetric(vertical: 18),
                          decoration: BoxDecoration(
                            color: AppColors.accentCyan.withValues(alpha: 0.1),
                            borderRadius: BorderRadius.circular(16),
                            border: Border.all(
                              color: AppColors.accentCyan.withValues(
                                alpha: 0.3,
                              ),
                            ),
                          ),
                          child: const Column(
                            children: [
                              Icon(
                                Icons.photo_library_rounded,
                                color: AppColors.accentCyan,
                                size: 30,
                              ),
                              SizedBox(height: 8),
                              Text(
                                'اختيار من المعرض',
                                style: TextStyle(
                                  fontWeight: FontWeight.bold,
                                  fontSize: 13,
                                  color: AppColors.accentCyan,
                                ),
                              ),
                            ],
                          ),
                        ),
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 10),
              ],
            ),
          ),
        );
      },
    );
  }

  /// 📝 نافذة تعديل البيانات الشخصية (ترسل طلباً للموافقة من الإدارة العليا ولا تعدل الملف مباشرة)
  Future<void> _openEditPersonalDataSheet(UserModel currentUser) async {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final nameCtrl = TextEditingController(text: currentUser.name);
    final nickCtrl = TextEditingController(text: currentUser.nickname ?? '');
    final firstPhone = currentUser.phones.isNotEmpty
        ? (currentUser.phones.first['number']?.toString() ?? '')
        : (currentUser.phone ?? '');
    final secondPhone = currentUser.phones.length > 1
        ? (currentUser.phones[1]['number']?.toString() ?? '')
        : '';
    final phoneCtrl = TextEditingController(text: firstPhone);
    final phone2Ctrl = TextEditingController(text: secondPhone);
    final emailCtrl = TextEditingController(text: currentUser.email ?? '');
    final relPhoneCtrl = TextEditingController(
      text: currentUser.relativePhone ?? '',
    );
    final natIdCtrl = TextEditingController(text: currentUser.nationalId ?? '');
    final dobCtrl = TextEditingController(text: currentUser.dob ?? '');
    final addrCtrl = TextEditingController(text: currentUser.address ?? '');
    final reasonCtrl = TextEditingController();
    String marital = (currentUser.maritalStatus?.trim().isNotEmpty == true)
        ? currentUser.maritalStatus!.trim()
        : 'أعزب';
    const maritalOptions = ['أعزب', 'متزوج', 'مطلق', 'أرمل'];
    if (!maritalOptions.contains(marital)) marital = 'أعزب';

    bool isSubmitting = false;

    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.transparent,
      builder: (ctx) {
        return StatefulBuilder(
          builder: (ctx, setModalState) {
            return Container(
              constraints: BoxConstraints(
                maxHeight: MediaQuery.of(ctx).size.height * 0.9,
              ),
              padding: EdgeInsets.only(
                left: 16,
                right: 16,
                top: 16,
                bottom: MediaQuery.of(ctx).viewInsets.bottom + 16,
              ),
              decoration: BoxDecoration(
                color: isDark ? AppColors.darkSurface : Colors.white,
                borderRadius: const BorderRadius.vertical(
                  top: Radius.circular(24),
                ),
              ),
              child: SingleChildScrollView(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Center(
                      child: Container(
                        width: 42,
                        height: 4,
                        decoration: BoxDecoration(
                          color: Colors.grey.withValues(alpha: 0.35),
                          borderRadius: BorderRadius.circular(4),
                        ),
                      ),
                    ),
                    const SizedBox(height: 12),
                    const Row(
                      children: [
                        Icon(
                          Icons.edit_note_rounded,
                          color: AppColors.primary,
                          size: 24,
                        ),
                        SizedBox(width: 8),
                        Expanded(
                          child: Text(
                            'تعديل البيانات الشخصية',
                            style: TextStyle(
                              fontSize: 16,
                              fontWeight: FontWeight.bold,
                            ),
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 6),
                    Container(
                      padding: const EdgeInsets.all(10),
                      decoration: BoxDecoration(
                        color: AppColors.primary.withValues(alpha: 0.08),
                        borderRadius: BorderRadius.circular(10),
                        border: Border.all(
                          color: AppColors.primary.withValues(alpha: 0.25),
                        ),
                      ),
                      child: const Text(
                        '🛡️ لحماية بياناتك الوظيفية: سيتم إرسال طلب "تغيير بيانات شخصية" إلى الإدارة العليا للمقارنة والاعتماد، ولن تتغير بيانات الملف إلا بعد موافقة الإدارة العليا.',
                        style: TextStyle(
                          fontSize: 11.5,
                          height: 1.4,
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                    ),
                    const SizedBox(height: 14),
                    _editField(nameCtrl, 'الاسم الكامل', Icons.person_outline),
                    _editField(
                      nickCtrl,
                      'اللقب / اسم الشهرة',
                      Icons.badge_outlined,
                    ),
                    _editField(
                      phoneCtrl,
                      'رقم الهاتف الأساسي',
                      Icons.phone_android_rounded,
                      keyboardType: TextInputType.phone,
                    ),
                    _editField(
                      phone2Ctrl,
                      'رقم هاتف إضافي / واتساب (اختياري)',
                      Icons.chat_outlined,
                      keyboardType: TextInputType.phone,
                    ),
                    _editField(
                      emailCtrl,
                      'البريد الإلكتروني',
                      Icons.email_outlined,
                      keyboardType: TextInputType.emailAddress,
                    ),
                    _editField(
                      relPhoneCtrl,
                      'هاتف قريب / الطوارئ',
                      Icons.contact_phone_outlined,
                      keyboardType: TextInputType.phone,
                    ),
                    _editField(
                      natIdCtrl,
                      'الرقم القومي (14 رقماً)',
                      Icons.credit_card_rounded,
                      keyboardType: TextInputType.number,
                    ),
                    Padding(
                      padding: const EdgeInsets.only(bottom: 10),
                      child: TextField(
                        controller: dobCtrl,
                        readOnly: true,
                        decoration: InputDecoration(
                          labelText: 'تاريخ الميلاد',
                          prefixIcon: const Icon(Icons.cake_outlined, size: 19),
                          suffixIcon: const Icon(
                            Icons.calendar_month_rounded,
                            size: 19,
                          ),
                          border: OutlineInputBorder(
                            borderRadius: BorderRadius.circular(12),
                          ),
                          isDense: true,
                        ),
                        onTap: () async {
                          final initial =
                              DateTime.tryParse(dobCtrl.text.trim()) ??
                              DateTime(1995, 1, 1);
                          final picked = await showDatePicker(
                            context: ctx,
                            initialDate: initial,
                            firstDate: DateTime(1950),
                            lastDate: DateTime.now(),
                          );
                          if (picked != null) {
                            dobCtrl.text = picked
                                .toIso8601String()
                                .split('T')
                                .first;
                          }
                        },
                      ),
                    ),
                    _editField(
                      addrCtrl,
                      'محل الإقامة / العنوان التفصيلي',
                      Icons.location_on_outlined,
                      maxLines: 2,
                    ),
                    Padding(
                      padding: const EdgeInsets.only(bottom: 10),
                      child: DropdownButtonFormField<String>(
                        initialValue: marital,
                        decoration: InputDecoration(
                          labelText: 'الحالة الاجتماعية',
                          prefixIcon: const Icon(
                            Icons.family_restroom_outlined,
                            size: 19,
                          ),
                          border: OutlineInputBorder(
                            borderRadius: BorderRadius.circular(12),
                          ),
                          isDense: true,
                        ),
                        items: maritalOptions
                            .map(
                              (m) => DropdownMenuItem(value: m, child: Text(m)),
                            )
                            .toList(),
                        onChanged: (v) {
                          if (v != null) setModalState(() => marital = v);
                        },
                      ),
                    ),
                    _editField(
                      reasonCtrl,
                      'سبب التعديل / ملاحظة للإدارة (اختياري)',
                      Icons.notes_rounded,
                      maxLines: 2,
                    ),
                    const SizedBox(height: 8),
                    SizedBox(
                      height: 48,
                      child: ElevatedButton.icon(
                        style: ElevatedButton.styleFrom(
                          backgroundColor: AppColors.primary,
                          foregroundColor: Colors.white,
                          shape: RoundedRectangleBorder(
                            borderRadius: BorderRadius.circular(14),
                          ),
                        ),
                        onPressed: isSubmitting
                            ? null
                            : () async {
                                final natClean = natIdCtrl.text.replaceAll(
                                  RegExp(r'\D'),
                                  '',
                                );
                                if (natClean.isNotEmpty &&
                                    natClean.length != 14) {
                                  ScaffoldMessenger.of(ctx).showSnackBar(
                                    const SnackBar(
                                      content: Text(
                                        '⚠️ الرقم القومي يجب أن يتكون من 14 رقماً صحيحاً',
                                      ),
                                      backgroundColor: AppColors.danger,
                                    ),
                                  );
                                  return;
                                }
                                final p1 = phoneCtrl.text.replaceAll(
                                  RegExp(r'\D'),
                                  '',
                                );
                                final p2 = phone2Ctrl.text.replaceAll(
                                  RegExp(r'\D'),
                                  '',
                                );
                                final newPhonesList = <Map<String, dynamic>>[
                                  if (p1.isNotEmpty)
                                    {'id': '1', 'number': p1, 'type': 'mobile'},
                                  if (p2.isNotEmpty)
                                    {
                                      'id': '2',
                                      'number': p2,
                                      'type': 'whatsapp',
                                    },
                                ];

                                final currentData = <String, dynamic>{
                                  'name': currentUser.name,
                                  'nickname': currentUser.nickname ?? '',
                                  'phone': currentUser.phone ?? '',
                                  'phones': currentUser.phones,
                                  'email': currentUser.email ?? '',
                                  'relativePhone':
                                      currentUser.relativePhone ?? '',
                                  'nationalId': currentUser.nationalId ?? '',
                                  'dob': currentUser.dob ?? '',
                                  'address': currentUser.address ?? '',
                                  'maritalStatus':
                                      currentUser.maritalStatus ?? 'أعزب',
                                  'photoUrl': currentUser.photoUrl ?? '',
                                };

                                final proposed = <String, dynamic>{};
                                if (nameCtrl.text.trim().isNotEmpty &&
                                    nameCtrl.text.trim() != currentUser.name) {
                                  proposed['name'] = nameCtrl.text.trim();
                                }
                                if (nickCtrl.text.trim() !=
                                    (currentUser.nickname ?? '').trim()) {
                                  proposed['nickname'] = nickCtrl.text.trim();
                                }
                                if (p1 !=
                                    (currentUser.phone ?? '').replaceAll(
                                      RegExp(r'\D'),
                                      '',
                                    )) {
                                  proposed['phone'] = p1;
                                }
                                final oldPhoneNums = currentUser.phones
                                    .map((p) => p['number']?.toString() ?? '')
                                    .where((s) => s.isNotEmpty)
                                    .toList();
                                final newPhoneNums = newPhonesList
                                    .map((p) => p['number'].toString())
                                    .toList();
                                if (jsonEncode(oldPhoneNums) !=
                                        jsonEncode(newPhoneNums) &&
                                    newPhonesList.isNotEmpty) {
                                  proposed['phones'] = newPhonesList;
                                  proposed['phone'] =
                                      newPhonesList.first['number'];
                                }
                                if (emailCtrl.text.trim() !=
                                    (currentUser.email ?? '').trim()) {
                                  proposed['email'] = emailCtrl.text.trim();
                                }
                                final relClean = relPhoneCtrl.text.replaceAll(
                                  RegExp(r'\D'),
                                  '',
                                );
                                if (relClean !=
                                    (currentUser.relativePhone ?? '')
                                        .replaceAll(RegExp(r'\D'), '')) {
                                  proposed['relativePhone'] = relClean;
                                }
                                if (natClean !=
                                    (currentUser.nationalId ?? '').replaceAll(
                                      RegExp(r'\D'),
                                      '',
                                    )) {
                                  proposed['nationalId'] = natClean;
                                }
                                if (dobCtrl.text.trim() !=
                                    (currentUser.dob ?? '').trim()) {
                                  proposed['dob'] = dobCtrl.text.trim();
                                }
                                if (addrCtrl.text.trim() !=
                                    (currentUser.address ?? '').trim()) {
                                  proposed['address'] = addrCtrl.text.trim();
                                }
                                if (marital !=
                                    (currentUser.maritalStatus ?? 'أعزب')
                                        .trim()) {
                                  proposed['maritalStatus'] = marital;
                                }

                                if (proposed.isEmpty) {
                                  ScaffoldMessenger.of(ctx).showSnackBar(
                                    const SnackBar(
                                      content: Text(
                                        'لم تقم بتعديل أي بيانات عن المسجل حالياً',
                                      ),
                                    ),
                                  );
                                  return;
                                }

                                setModalState(() => isSubmitting = true);
                                try {
                                  final repo = ref.read(
                                    employeeRepositoryProvider,
                                  );
                                  final ok = await repo
                                      .submitProfileChangeRequest(
                                        user: currentUser,
                                        currentData: currentData,
                                        proposedChanges: proposed,
                                        reason:
                                            reasonCtrl.text.trim().isNotEmpty
                                            ? reasonCtrl.text.trim()
                                            : 'طلب تغيير البيانات الشخصية للمراجعة والاعتماد',
                                      );
                                  if (!ctx.mounted) return;
                                  Navigator.pop(ctx);
                                  ref
                                      .read(employeeDataProvider.notifier)
                                      .refresh(force: true);
                                  ScaffoldMessenger.of(context).showSnackBar(
                                    SnackBar(
                                      content: Text(
                                        ok
                                            ? '✅ تم إرسال طلب تغيير البيانات الشخصية للإدارة العليا للمعاينة والاعتماد.'
                                            : '⚠️ تعذر الإرسال أونلاين، تم حفظ الطلب في طابور المزامنة.',
                                      ),
                                      backgroundColor: AppColors.primary,
                                      duration: const Duration(seconds: 4),
                                    ),
                                  );
                                } catch (e) {
                                  setModalState(() => isSubmitting = false);
                                  if (ctx.mounted) {
                                    ScaffoldMessenger.of(ctx).showSnackBar(
                                      SnackBar(
                                        content: Text('⛔ $e'),
                                        backgroundColor: AppColors.danger,
                                      ),
                                    );
                                  }
                                }
                              },
                        icon: isSubmitting
                            ? const SizedBox(
                                width: 18,
                                height: 18,
                                child: CircularProgressIndicator(
                                  strokeWidth: 2,
                                  color: Colors.white,
                                ),
                              )
                            : const Icon(Icons.send_rounded, size: 18),
                        label: Text(
                          isSubmitting
                              ? 'جاري إرسال الطلب...'
                              : 'إرسال طلب التغيير للإدارة العليا',
                          style: const TextStyle(
                            fontWeight: FontWeight.bold,
                            fontSize: 13.5,
                          ),
                        ),
                      ),
                    ),
                  ],
                ),
              ),
            );
          },
        );
      },
    );
  }

  Widget _editField(
    TextEditingController ctrl,
    String label,
    IconData icon, {
    TextInputType? keyboardType,
    int maxLines = 1,
  }) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 10),
      child: TextField(
        controller: ctrl,
        keyboardType: keyboardType,
        maxLines: maxLines,
        decoration: InputDecoration(
          labelText: label,
          prefixIcon: Icon(icon, size: 19),
          border: OutlineInputBorder(borderRadius: BorderRadius.circular(12)),
          isDense: true,
        ),
      ),
    );
  }

  /// 📁 نافذة رفع ملف/مستند للموظف (يُحفظ بملفه بالنظام + يُرفع إلى Google Drive)
  Future<void> _openUploadDocumentSheet(
    UserModel currentUser, {
    String? presetTitle,
    String? docId,
  }) async {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final titleCtrl = TextEditingController(
      text: presetTitle ?? _presetDocTypes.first,
    );
    final expiryCtrl = TextEditingController();
    String selectedPreset = presetTitle ?? _presetDocTypes.first;
    String? pickedFileName;
    String? pickedMimeType;
    Uint8List? pickedBytes;
    bool isSending = false;

    Future<Uint8List> optimizeImageBytes(Uint8List raw) async {
      try {
        final decoded = img.decodeImage(raw);
        if (decoded == null) return raw;
        final resized = (decoded.width > 1400 || decoded.height > 1400)
            ? img.copyResize(
                decoded,
                width: decoded.width >= decoded.height ? 1400 : null,
                height: decoded.height > decoded.width ? 1400 : null,
              )
            : decoded;
        return Uint8List.fromList(img.encodeJpg(resized, quality: 82));
      } catch (_) {
        return raw;
      }
    }

    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.transparent,
      builder: (ctx) {
        return StatefulBuilder(
          builder: (ctx, setModalState) {
            return Container(
              constraints: BoxConstraints(
                maxHeight: MediaQuery.of(ctx).size.height * 0.88,
              ),
              padding: EdgeInsets.only(
                left: 16,
                right: 16,
                top: 16,
                bottom: MediaQuery.of(ctx).viewInsets.bottom + 16,
              ),
              decoration: BoxDecoration(
                color: isDark ? AppColors.darkSurface : Colors.white,
                borderRadius: const BorderRadius.vertical(
                  top: Radius.circular(24),
                ),
              ),
              child: SingleChildScrollView(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Center(
                      child: Container(
                        width: 42,
                        height: 4,
                        decoration: BoxDecoration(
                          color: Colors.grey.withValues(alpha: 0.35),
                          borderRadius: BorderRadius.circular(4),
                        ),
                      ),
                    ),
                    const SizedBox(height: 12),
                    const Row(
                      children: [
                        Icon(
                          Icons.folder_copy_rounded,
                          color: AppColors.primary,
                          size: 22,
                        ),
                        SizedBox(width: 8),
                        Expanded(
                          child: Text(
                            'رفع مستند رسمي للموظف',
                            style: TextStyle(
                              fontSize: 16,
                              fontWeight: FontWeight.bold,
                            ),
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 6),
                    Text(
                      'يُحفظ المستند مباشرة في ملفك الشخصي بالمنظومة ويُزامن تلقائياً مع مجلدك على Google Drive ☁️.',
                      style: TextStyle(
                        fontSize: 11.5,
                        color: isDark
                            ? Colors.white70
                            : const Color(0xFF475569),
                      ),
                    ),
                    const SizedBox(height: 14),
                    DropdownButtonFormField<String>(
                      initialValue: _presetDocTypes.contains(selectedPreset)
                          ? selectedPreset
                          : null,
                      decoration: InputDecoration(
                        labelText: 'نوع المستند الشائع',
                        prefixIcon: const Icon(
                          Icons.category_outlined,
                          size: 19,
                        ),
                        border: OutlineInputBorder(
                          borderRadius: BorderRadius.circular(12),
                        ),
                        isDense: true,
                      ),
                      items: [
                        ..._presetDocTypes.map(
                          (d) => DropdownMenuItem(value: d, child: Text(d)),
                        ),
                        const DropdownMenuItem(
                          value: '__custom__',
                          child: Text('مستند آخر (تسمية مخصصة)'),
                        ),
                      ],
                      onChanged: (v) {
                        if (v == null) return;
                        setModalState(() {
                          selectedPreset = v;
                          if (v != '__custom__') {
                            titleCtrl.text = v;
                          } else {
                            titleCtrl.clear();
                          }
                        });
                      },
                    ),
                    const SizedBox(height: 10),
                    _editField(
                      titleCtrl,
                      'اسم المستند في الملف',
                      Icons.description_outlined,
                    ),
                    Padding(
                      padding: const EdgeInsets.only(bottom: 10),
                      child: TextField(
                        controller: expiryCtrl,
                        readOnly: true,
                        decoration: InputDecoration(
                          labelText: 'تاريخ انتهاء الصلاحية (اختياري للتنبيه)',
                          prefixIcon: const Icon(
                            Icons.event_available_outlined,
                            size: 19,
                          ),
                          suffixIcon: expiryCtrl.text.isNotEmpty
                              ? IconButton(
                                  icon: const Icon(Icons.clear, size: 18),
                                  onPressed: () =>
                                      setModalState(() => expiryCtrl.clear()),
                                )
                              : const Icon(
                                  Icons.calendar_today_rounded,
                                  size: 18,
                                ),
                          border: OutlineInputBorder(
                            borderRadius: BorderRadius.circular(12),
                          ),
                          isDense: true,
                        ),
                        onTap: () async {
                          final picked = await showDatePicker(
                            context: ctx,
                            initialDate: DateTime.now().add(
                              const Duration(days: 365),
                            ),
                            firstDate: DateTime(2020),
                            lastDate: DateTime(2050),
                          );
                          if (picked != null) {
                            setModalState(() {
                              expiryCtrl.text = picked
                                  .toIso8601String()
                                  .split('T')
                                  .first;
                            });
                          }
                        },
                      ),
                    ),
                    const SizedBox(height: 4),
                    Row(
                      children: [
                        Expanded(
                          child: OutlinedButton.icon(
                            style: OutlinedButton.styleFrom(
                              padding: const EdgeInsets.symmetric(vertical: 12),
                              shape: RoundedRectangleBorder(
                                borderRadius: BorderRadius.circular(12),
                              ),
                            ),
                            icon: const Icon(
                              Icons.picture_as_pdf_rounded,
                              size: 18,
                              color: AppColors.primary,
                            ),
                            label: const Text(
                              'ملف PDF / صورة',
                              style: TextStyle(
                                fontSize: 12,
                                fontWeight: FontWeight.bold,
                              ),
                            ),
                            onPressed: isSending
                                ? null
                                : () async {
                                    try {
                                      final picked = await _docPickerChannel
                                          .invokeMapMethod<String, dynamic>(
                                            'pickDocument',
                                          );
                                      if (picked == null) return;
                                      final b64 =
                                          picked['base64']?.toString() ?? '';
                                      if (b64.isEmpty) return;
                                      Uint8List raw = base64Decode(b64);
                                      final mime =
                                          picked['mimeType']?.toString() ??
                                          'application/pdf';
                                      if (mime.startsWith('image/')) {
                                        raw = await optimizeImageBytes(raw);
                                      }
                                      setModalState(() {
                                        pickedFileName =
                                            picked['fileName']?.toString() ??
                                            'document';
                                        pickedMimeType =
                                            mime.startsWith('image/')
                                            ? 'image/jpeg'
                                            : mime;
                                        pickedBytes = raw;
                                      });
                                    } catch (e) {
                                      if (ctx.mounted) {
                                        ScaffoldMessenger.of(ctx).showSnackBar(
                                          SnackBar(
                                            content: Text(
                                              '⚠️ تعذر اختيار الملف: $e',
                                            ),
                                            backgroundColor: AppColors.danger,
                                          ),
                                        );
                                      }
                                    }
                                  },
                          ),
                        ),
                        const SizedBox(width: 10),
                        Expanded(
                          child: OutlinedButton.icon(
                            style: OutlinedButton.styleFrom(
                              padding: const EdgeInsets.symmetric(vertical: 12),
                              shape: RoundedRectangleBorder(
                                borderRadius: BorderRadius.circular(12),
                              ),
                            ),
                            icon: const Icon(
                              Icons.camera_alt_rounded,
                              size: 18,
                              color: AppColors.accentCyan,
                            ),
                            label: const Text(
                              'تصوير بالكاميرا',
                              style: TextStyle(
                                fontSize: 12,
                                fontWeight: FontWeight.bold,
                              ),
                            ),
                            onPressed: isSending
                                ? null
                                : () async {
                                    final picker = ImagePicker();
                                    final imgFile = await picker.pickImage(
                                      source: ImageSource.camera,
                                      imageQuality: 85,
                                    );
                                    if (imgFile == null) return;
                                    final raw = await imgFile.readAsBytes();
                                    final opt = await optimizeImageBytes(raw);
                                    setModalState(() {
                                      pickedFileName = imgFile.name;
                                      pickedMimeType = 'image/jpeg';
                                      pickedBytes = opt;
                                    });
                                  },
                          ),
                        ),
                      ],
                    ),
                    if (pickedBytes != null) ...[
                      const SizedBox(height: 10),
                      Container(
                        padding: const EdgeInsets.all(10),
                        decoration: BoxDecoration(
                          color: AppColors.primary.withValues(alpha: 0.08),
                          borderRadius: BorderRadius.circular(10),
                          border: Border.all(
                            color: AppColors.primary.withValues(alpha: 0.3),
                          ),
                        ),
                        child: Row(
                          children: [
                            Icon(
                              pickedMimeType?.contains('pdf') == true
                                  ? Icons.picture_as_pdf_rounded
                                  : Icons.image_rounded,
                              color: AppColors.primary,
                              size: 20,
                            ),
                            const SizedBox(width: 8),
                            Expanded(
                              child: Text(
                                '$pickedFileName (${(pickedBytes!.lengthInBytes / 1024).toStringAsFixed(0)} KB)',
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: const TextStyle(
                                  fontSize: 11.5,
                                  fontWeight: FontWeight.bold,
                                ),
                              ),
                            ),
                          ],
                        ),
                      ),
                    ],
                    const SizedBox(height: 14),
                    SizedBox(
                      height: 48,
                      child: ElevatedButton.icon(
                        style: ElevatedButton.styleFrom(
                          backgroundColor: AppColors.primary,
                          foregroundColor: Colors.white,
                          shape: RoundedRectangleBorder(
                            borderRadius: BorderRadius.circular(14),
                          ),
                        ),
                        onPressed:
                            (isSending ||
                                pickedBytes == null ||
                                titleCtrl.text.trim().isEmpty)
                            ? null
                            : () async {
                                setModalState(() => isSending = true);
                                setState(() => _isUploadingDoc = true);
                                try {
                                  final repo = ref.read(
                                    employeeRepositoryProvider,
                                  );
                                  final res = await repo.uploadEmployeeDocument(
                                    user: currentUser,
                                    docId: docId,
                                    title: titleCtrl.text.trim(),
                                    fileName:
                                        pickedFileName ??
                                        '${titleCtrl.text.trim()}.jpg',
                                    mimeType: pickedMimeType ?? 'image/jpeg',
                                    bytes: pickedBytes!,
                                    expiryDate: expiryCtrl.text.trim(),
                                  );
                                  if (!ctx.mounted) return;
                                  Navigator.pop(ctx);
                                  await ref
                                      .read(employeeDataProvider.notifier)
                                      .refresh(force: true);
                                  final driveOk = res['driveUploaded'] == true;
                                  if (!mounted) return;
                                  ScaffoldMessenger.of(context).showSnackBar(
                                    SnackBar(
                                      content: Text(
                                        driveOk
                                            ? '✅ تم رفع المستند وحفظه في ملفك الشخصي ومزامنته على Google Drive ☁️ بنجاح'
                                            : '✅ تم حفظ المستند في ملفك الشخصي بالنظام (سيُرفع لـ Google Drive عند توفر الربط).',
                                      ),
                                      backgroundColor: AppColors.primary,
                                      duration: const Duration(seconds: 4),
                                    ),
                                  );
                                } catch (e) {
                                  setModalState(() => isSending = false);
                                  if (ctx.mounted) {
                                    ScaffoldMessenger.of(ctx).showSnackBar(
                                      SnackBar(
                                        content: Text('⛔ $e'),
                                        backgroundColor: AppColors.danger,
                                      ),
                                    );
                                  }
                                } finally {
                                  if (mounted) {
                                    setState(() => _isUploadingDoc = false);
                                  }
                                }
                              },
                        icon: isSending
                            ? const SizedBox(
                                width: 18,
                                height: 18,
                                child: CircularProgressIndicator(
                                  strokeWidth: 2,
                                  color: Colors.white,
                                ),
                              )
                            : const Icon(Icons.cloud_upload_rounded, size: 19),
                        label: Text(
                          isSending
                              ? 'جاري الرفع والحفظ في Drive...'
                              : 'رفع وحفظ المستند',
                          style: const TextStyle(
                            fontWeight: FontWeight.bold,
                            fontSize: 13.5,
                          ),
                        ),
                      ),
                    ),
                  ],
                ),
              ),
            );
          },
        );
      },
    );
  }

  void _previewDocument(Map<String, dynamic> doc) {
    final driveLink = doc['driveViewLink']?.toString().trim() ?? '';
    final fileUrl = _resolveDocUrl(doc['fileUrl']?.toString());
    final isPdf =
        (doc['fileType']?.toString().toLowerCase().contains('pdf') ?? false) ||
        (doc['mimeType']?.toString().toLowerCase().contains('pdf') ?? false) ||
        (doc['fileName']?.toString().toLowerCase().endsWith('.pdf') ?? false);
    final title = doc['title']?.toString() ?? 'مستند';

    if (isPdf || fileUrl.isEmpty) {
      final target = driveLink.isNotEmpty ? driveLink : fileUrl;
      if (target.isNotEmpty) {
        launchUrl(Uri.parse(target), mode: LaunchMode.externalApplication);
      }
      return;
    }

    showDialog<void>(
      context: context,
      builder: (ctx) => Dialog(
        insetPadding: const EdgeInsets.all(16),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(18)),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(14, 12, 14, 8),
              child: Row(
                children: [
                  Expanded(
                    child: Text(
                      title,
                      style: const TextStyle(
                        fontWeight: FontWeight.bold,
                        fontSize: 14,
                      ),
                    ),
                  ),
                  if (driveLink.isNotEmpty)
                    IconButton(
                      icon: const Icon(
                        Icons.open_in_new_rounded,
                        color: AppColors.primary,
                      ),
                      tooltip: 'فتح في Google Drive',
                      onPressed: () => launchUrl(
                        Uri.parse(driveLink),
                        mode: LaunchMode.externalApplication,
                      ),
                    ),
                  IconButton(
                    icon: const Icon(Icons.close_rounded),
                    onPressed: () => Navigator.pop(ctx),
                  ),
                ],
              ),
            ),
            Flexible(
              child: InteractiveViewer(
                child: CachedNetworkImage(
                  imageUrl: fileUrl,
                  fit: BoxFit.contain,
                  placeholder: (_, _) => const Padding(
                    padding: EdgeInsets.all(32),
                    child: CircularProgressIndicator(),
                  ),
                  errorWidget: (_, _, _) => const Padding(
                    padding: EdgeInsets.all(32),
                    child: Icon(Icons.broken_image_outlined, size: 48),
                  ),
                ),
              ),
            ),
            const SizedBox(height: 12),
          ],
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final empData = ref.watch(employeeDataProvider);
    final currentUser =
        empData.snapshot?.user ?? ref.watch(authProvider).user ?? widget.user;
    final perms = resolveLivePermissions(ref, fallbackUser: currentUser);
    if (!perms.canViewProfile) {
      return const AccessDeniedScaffold(
        screenTitle: 'الملف الشخصي وبيانات التعاقد',
      );
    }

    final bool canEditPersonal = perms.canEditPersonalProfile;
    final String editBlockMode =
        currentUser.screenBlockModes['canEditPersonalProfile'] ??
        MobilePermissionService.blockModeFor(
          'canEditPersonalProfile',
          user: currentUser,
          orgSettings: empData.snapshot?.orgSettings,
        );
    final pendingProfReq = empData.snapshot?.pendingProfileUpdate;

    final isDark = Theme.of(context).brightness == Brightness.dark;
    final photoUrl = currentUser.fullPhotoUrl;
    final docs = currentUser.documents;

    // رادار انتهاء صلاحية المستندات خلال 30 يوماً
    final expiringDocs = docs.where((d) {
      final expStr = d['expiryDate']?.toString().trim() ?? '';
      if (expStr.isEmpty) return false;
      final dt = DateTime.tryParse(expStr);
      if (dt == null) return false;
      return dt.difference(DateTime.now()).inDays <= 30;
    }).toList();

    return Scaffold(
      appBar: AppBar(
        title: Text(
          'الملف الشخصي وبيانات التعاقد',
          style: TextStyle(
            fontWeight: FontWeight.bold,
            fontSize: 16,
            color: isDark ? Colors.white : const Color(0xFF0F172A),
          ),
        ),
        actions: [
          if (canEditPersonal)
            IconButton(
              icon: const Icon(
                Icons.edit_note_rounded,
                color: AppColors.primary,
              ),
              tooltip: 'طلب تعديل البيانات الشخصية',
              onPressed: () => _openEditPersonalDataSheet(currentUser),
            )
          else if (editBlockMode == 'locked')
            IconButton(
              icon: const Icon(
                Icons.lock_outline_rounded,
                color: AppColors.warning,
              ),
              tooltip: 'طلب إتاحة تعديل البيانات الشخصية',
              onPressed: () => AccessDeniedDialog.show(
                context,
                screenKey: 'canEditPersonalProfile',
              ),
            ),
        ],
      ),
      body: SingleChildScrollView(
        padding: const EdgeInsets.all(16),
        child: Column(
          children: [
            // 1. بطاقة الهوية الكبرى
            Container(
              padding: const EdgeInsets.all(20),
              decoration: BoxDecoration(
                gradient: LinearGradient(
                  colors: [
                    AppColors.primary.withValues(alpha: isDark ? 0.2 : 0.12),
                    isDark ? AppColors.darkSurface : Colors.white,
                  ],
                  begin: Alignment.topRight,
                  end: Alignment.bottomLeft,
                ),
                borderRadius: BorderRadius.circular(22),
                border: Border.all(
                  color: isDark
                      ? AppColors.primary.withValues(alpha: 0.3)
                      : const Color(0xFFE2E8F0),
                  width: 1.2,
                ),
                boxShadow: isDark
                    ? null
                    : [
                        BoxShadow(
                          color: const Color(0xFF0F172A)
                              .withValues(alpha: 0.04),
                          blurRadius: 12,
                          offset: const Offset(0, 4),
                        ),
                      ],
              ),
              child: Column(
                children: [
                  Stack(
                    children: [
                      Container(
                        width: 86,
                        height: 86,
                        decoration: BoxDecoration(
                          shape: BoxShape.circle,
                          border: Border.all(
                            color: AppColors.primary,
                            width: 2.5,
                          ),
                          boxShadow: [
                            BoxShadow(
                              color: AppColors.primary.withValues(alpha: 0.25),
                              blurRadius: 10,
                              offset: const Offset(0, 3),
                            ),
                          ],
                        ),
                        child: ClipOval(
                          child: _isUploadingPhoto
                              ? const Center(
                                  child: CircularProgressIndicator(
                                    strokeWidth: 2.5,
                                  ),
                                )
                              : (photoUrl != null && photoUrl.isNotEmpty)
                              ? CachedNetworkImage(
                                  imageUrl: photoUrl,
                                  fit: BoxFit.cover,
                                  placeholder: (_, _) => CircleAvatar(
                                    backgroundColor: AppColors.primary,
                                    child: Text(
                                      currentUser.name.isNotEmpty
                                          ? currentUser.name[0]
                                          : 'أ',
                                      style: const TextStyle(
                                        fontSize: 28,
                                        fontWeight: FontWeight.bold,
                                        color: Colors.white,
                                      ),
                                    ),
                                  ),
                                  errorWidget: (_, _, _) => CircleAvatar(
                                    backgroundColor: AppColors.primary,
                                    child: Text(
                                      currentUser.name.isNotEmpty
                                          ? currentUser.name[0]
                                          : 'أ',
                                      style: const TextStyle(
                                        fontSize: 28,
                                        fontWeight: FontWeight.bold,
                                        color: Colors.white,
                                      ),
                                    ),
                                  ),
                                )
                              : CircleAvatar(
                                  backgroundColor: AppColors.primary,
                                  child: Text(
                                    currentUser.name.isNotEmpty
                                        ? currentUser.name[0]
                                        : 'أ',
                                    style: const TextStyle(
                                      fontSize: 28,
                                      fontWeight: FontWeight.bold,
                                      color: Colors.white,
                                    ),
                                  ),
                                ),
                        ),
                      ),
                      if (canEditPersonal || editBlockMode == 'locked')
                        Positioned(
                          bottom: 0,
                          right: 0,
                          child: GestureDetector(
                            onTap: _isUploadingPhoto
                                ? null
                                : () => _showPhotoOptions(
                                    canEditPersonal: canEditPersonal,
                                    editBlockMode: editBlockMode,
                                  ),
                            child: Container(
                              width: 30,
                              height: 30,
                              decoration: BoxDecoration(
                                color: canEditPersonal
                                    ? AppColors.primary
                                    : AppColors.warning,
                                shape: BoxShape.circle,
                                border: Border.all(
                                  color: Colors.white,
                                  width: 2,
                                ),
                              ),
                              child: Icon(
                                canEditPersonal
                                    ? Icons.camera_alt_rounded
                                    : Icons.lock_rounded,
                                size: 15,
                                color: Colors.white,
                              ),
                            ),
                          ),
                        ),
                    ],
                  ),
                  const SizedBox(height: 12),
                  Text(
                    currentUser.name,
                    textAlign: TextAlign.center,
                    style: TextStyle(
                      fontSize: 18,
                      fontWeight: FontWeight.bold,
                      color: isDark ? Colors.white : const Color(0xFF0F172A),
                    ),
                  ),
                  if (currentUser.nickname != null &&
                      currentUser.nickname!.trim().isNotEmpty) ...[
                    const SizedBox(height: 2),
                    Text(
                      '(${currentUser.nickname!.trim()})',
                      style: const TextStyle(
                        fontSize: 12,
                        color: AppColors.primary,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                  ],
                  const SizedBox(height: 4),
                  Text(
                    '${currentUser.jobTitle} • كود: ${currentUser.code}',
                    textAlign: TextAlign.center,
                    style: TextStyle(
                      fontSize: 12.5,
                      color: isDark
                          ? Colors.grey.shade400
                          : const Color(0xFF64748B),
                    ),
                  ),
                  const SizedBox(height: 16),
                  Wrap(
                    alignment: WrapAlignment.center,
                    spacing: 12,
                    runSpacing: 8,
                    children: [
                      _buildMiniBadge(
                        context,
                        'الرصيد السنوي',
                        '${currentUser.annualLeaveBalance} يوم',
                        AppColors.primary,
                      ),
                      _buildMiniBadge(
                        context,
                        'حالة الحساب',
                        currentUser.employmentStatus?.contains('استقال') == true
                            ? 'منتهي الخدمة'
                            : 'نشط ومفعل ✅',
                        AppColors.accentCyan,
                      ),
                    ],
                  ),
                ],
              ),
            ),

            if (pendingProfReq != null) ...[
              const SizedBox(height: 14),
              Container(
                width: double.infinity,
                padding: const EdgeInsets.all(12),
                decoration: BoxDecoration(
                  color: AppColors.warning.withValues(
                    alpha: isDark ? 0.16 : 0.08,
                  ),
                  borderRadius: BorderRadius.circular(14),
                  border: Border.all(
                    color: AppColors.warning.withValues(alpha: 0.4),
                  ),
                ),
                child: Row(
                  children: [
                    const Icon(
                      Icons.hourglass_top_rounded,
                      color: AppColors.warning,
                      size: 20,
                    ),
                    const SizedBox(width: 10),
                    Expanded(
                      child: Text(
                        '⏳ لديك طلب تغيير بيانات شخصية قيد المراجعة لدى الإدارة العليا. سيتم تحديث ملفك فور الموافقة عليه.',
                        style: TextStyle(
                          fontSize: 11.5,
                          fontWeight: FontWeight.w600,
                          color: isDark
                              ? Colors.white70
                              : const Color(0xFF78350F),
                        ),
                      ),
                    ),
                  ],
                ),
              ),
            ],
            const SizedBox(height: 16),

            // 2. البيانات الشخصية والتواصل الكاملة + زر طلب التعديل
            _buildSection(
              context,
              title: 'البيانات الشخصية وبيانات التواصل',
              icon: Icons.person_pin_outlined,
              trailing: canEditPersonal
                  ? TextButton.icon(
                      onPressed: () => _openEditPersonalDataSheet(currentUser),
                      icon: const Icon(Icons.edit_rounded, size: 16),
                      label: const Text(
                        'تعديل بياناتي',
                        style: TextStyle(
                          fontSize: 11.5,
                          fontWeight: FontWeight.bold,
                        ),
                      ),
                    )
                  : (editBlockMode == 'locked'
                        ? TextButton.icon(
                            onPressed: () => AccessDeniedDialog.show(
                              context,
                              screenKey: 'canEditPersonalProfile',
                            ),
                            icon: const Icon(
                              Icons.lock_outline_rounded,
                              size: 15,
                              color: AppColors.warning,
                            ),
                            label: const Text(
                              'طلب إتاحة',
                              style: TextStyle(
                                fontSize: 11,
                                color: AppColors.warning,
                                fontWeight: FontWeight.bold,
                              ),
                            ),
                          )
                        : null),
              items: [
                {
                  'label': 'الاسم الكامل',
                  'value': _valOrDash(currentUser.name),
                },
                {
                  'label': 'اللقب / اسم الشهرة',
                  'value': _valOrDash(currentUser.nickname),
                },
                {
                  'label': 'أرقام الهاتف',
                  'value': _formatPhonesDisplay(currentUser),
                },
                {
                  'label': 'البريد الإلكتروني',
                  'value': _valOrDash(currentUser.email),
                },
                {
                  'label': 'هاتف قريب / طوارئ',
                  'value': _valOrDash(currentUser.relativePhone),
                },
                {
                  'label': 'الرقم القومي',
                  'value': _valOrDash(currentUser.nationalId),
                },
                {
                  'label': 'تاريخ الميلاد',
                  'value': _valOrDash(currentUser.dob),
                },
                {
                  'label': 'محل الإقامة / العنوان',
                  'value': _valOrDash(currentUser.address),
                },
                {
                  'label': 'الحالة الاجتماعية',
                  'value': _valOrDash(currentUser.maritalStatus, 'أعزب'),
                },
              ],
            ),
            const SizedBox(height: 16),

            // 3. تفاصيل التعاقد والوظيفة
            _buildSection(
              context,
              title: 'تفاصيل التعاقد والوظيفة',
              icon: Icons.work_outline_rounded,
              items: [
                {'label': 'المسمى الوظيفي', 'value': currentUser.jobTitle},
                {
                  'label': 'القسم / الإدارة',
                  'value': _valOrDash(currentUser.department, 'الصيدلية'),
                },
                {'label': 'كود الموظف الرسمي', 'value': currentUser.code},
                {
                  'label': 'تاريخ التعيين',
                  'value': _valOrDash(currentUser.hireDate),
                },
                {
                  'label': 'نوع التعاقد',
                  'value': _valOrDash(currentUser.contractType, 'دوام كامل'),
                },
                {
                  'label': 'الفرع الأساسي',
                  'value': currentUser.branchName ?? 'الفرع الرئيسي',
                },
                {
                  'label': 'الموظفون متعددو الفروع',
                  'value': currentUser.isMultiBranch
                      ? 'مفعل (يعمل بأكثر من فرع)'
                      : 'فرع واحد',
                },
                {
                  'label': 'نوع احتساب الأجر',
                  'value': currentUser.wageMode == 'fixed_salary'
                      ? 'راتب شهري ثابت'
                      : 'دوام مرن بالساعات الفعلية',
                },
                if (currentUser.weeklyRestDays.isNotEmpty)
                  {
                    'label': 'أيام الراحة الأسبوعية',
                    'value': currentUser.weeklyRestDays.join('، '),
                  },
              ],
            ),
            const SizedBox(height: 16),

            // 4. الفروع المصرح بالعمل بها
            _buildSection(
              context,
              title: 'الفروع المصرح بالعمل بها',
              icon: Icons.storefront_outlined,
              items: currentUser.branches
                  .map((b) => {'label': b.code ?? 'BR', 'value': b.name})
                  .toList(),
            ),
            const SizedBox(height: 16),

            // 5. ملفات ومستندات الموظف (مربوطة بملف الموظف + Google Drive)
            _buildDocumentsSection(
              context,
              currentUser: currentUser,
              docs: docs,
              expiringDocs: expiringDocs,
              canEditPersonal: canEditPersonal,
              editBlockMode: editBlockMode,
              isDark: isDark,
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildDocumentsSection(
    BuildContext context, {
    required UserModel currentUser,
    required List<Map<String, dynamic>> docs,
    required List<Map<String, dynamic>> expiringDocs,
    required bool canEditPersonal,
    required String editBlockMode,
    required bool isDark,
  }) {
    return Container(
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color:
            Theme.of(context).cardTheme.color ??
            (isDark ? AppColors.darkSurface : Colors.white),
        borderRadius: BorderRadius.circular(18),
        border: Border.all(
          color: isDark ? AppColors.darkBorder : const Color(0xFFE2E8F0),
          width: 1.2,
        ),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              const Icon(
                Icons.folder_shared_outlined,
                color: AppColors.primary,
                size: 20,
              ),
              const SizedBox(width: 8),
              Expanded(
                child: Text(
                  'ملفات الموظف (${docs.length})',
                  style: TextStyle(
                    fontWeight: FontWeight.bold,
                    fontSize: 13.5,
                    color: isDark ? Colors.white : const Color(0xFF0F172A),
                  ),
                ),
              ),
              if (canEditPersonal)
                ElevatedButton.icon(
                  style: ElevatedButton.styleFrom(
                    backgroundColor: AppColors.primary,
                    foregroundColor: Colors.white,
                    padding: const EdgeInsets.symmetric(
                      horizontal: 10,
                      vertical: 6,
                    ),
                    shape: RoundedRectangleBorder(
                      borderRadius: BorderRadius.circular(10),
                    ),
                    minimumSize: Size.zero,
                    tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                  ),
                  onPressed: _isUploadingDoc
                      ? null
                      : () => _openUploadDocumentSheet(currentUser),
                  icon: const Icon(Icons.cloud_upload_outlined, size: 15),
                  label: const Text(
                    'رفع ملف',
                    style: TextStyle(
                      fontSize: 11.5,
                      fontWeight: FontWeight.bold,
                    ),
                  ),
                )
              else if (editBlockMode == 'locked')
                TextButton.icon(
                  onPressed: () => AccessDeniedDialog.show(
                    context,
                    screenKey: 'canEditPersonalProfile',
                  ),
                  icon: const Icon(
                    Icons.lock_outline_rounded,
                    size: 15,
                    color: AppColors.warning,
                  ),
                  label: const Text(
                    'طلب إتاحة الرفع',
                    style: TextStyle(
                      fontSize: 11,
                      color: AppColors.warning,
                      fontWeight: FontWeight.bold,
                    ),
                  ),
                ),
            ],
          ),
          if (currentUser.driveFolderUrl != null &&
              currentUser.driveFolderUrl!.isNotEmpty) ...[
            const SizedBox(height: 6),
            InkWell(
              onTap: () => launchUrl(
                Uri.parse(currentUser.driveFolderUrl!),
                mode: LaunchMode.externalApplication,
              ),
              child: const Row(
                children: [
                  Icon(
                    Icons.cloud_done_outlined,
                    size: 14,
                    color: Color(0xFF15803D),
                  ),
                  SizedBox(width: 6),
                  Expanded(
                    child: Text(
                      '☁️ مجلد الأرشفة مربوط بحساب Google Drive (اضغط للفتح)',
                      style: TextStyle(
                        fontSize: 11,
                        color: Color(0xFF15803D),
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                  ),
                ],
              ),
            ),
          ],
          if (expiringDocs.isNotEmpty) ...[
            const SizedBox(height: 8),
            Container(
              width: double.infinity,
              padding: const EdgeInsets.all(10),
              decoration: BoxDecoration(
                color: AppColors.danger.withValues(alpha: isDark ? 0.16 : 0.08),
                borderRadius: BorderRadius.circular(10),
                border: Border.all(
                  color: AppColors.danger.withValues(alpha: 0.35),
                ),
              ),
              child: Text(
                '⚠️ تنبيه صلاحية المستندات: يوجد (${expiringDocs.length}) مستند منتهي أو قريب الانتهاء (${expiringDocs.map((e) => e['title']).join('، ')}).',
                style: const TextStyle(
                  fontSize: 11,
                  fontWeight: FontWeight.bold,
                  color: AppColors.danger,
                ),
              ),
            ),
          ],
          Divider(
            height: 20,
            color: isDark ? AppColors.darkBorder : const Color(0xFFE2E8F0),
          ),
          if (docs.isEmpty)
            Text(
              canEditPersonal
                  ? 'لا توجد ملفات أو مستندات مرفوعة حتى الآن. اضغط على "رفع ملف" لإضافة مستنداتك الرسمية ومزامنتها مع Google Drive.'
                  : 'لا توجد مستندات مرفوعة في ملفك حالياً.',
              style: TextStyle(
                fontSize: 11.5,
                color: isDark ? Colors.grey : const Color(0xFF64748B),
              ),
            )
          else
            ...docs.map((doc) {
              final title = doc['title']?.toString() ?? 'مستند';
              final fileName = doc['fileName']?.toString() ?? '';
              final hasDrive =
                  (doc['driveViewLink']?.toString().trim().isNotEmpty ??
                      false) ||
                  (doc['driveFileId']?.toString().trim().isNotEmpty ?? false);
              final exp = doc['expiryDate']?.toString().trim() ?? '';
              final isPdf =
                  (doc['fileType']?.toString().contains('pdf') ?? false) ||
                  (doc['mimeType']?.toString().contains('pdf') ?? false);
              return Container(
                margin: const EdgeInsets.only(bottom: 8),
                padding: const EdgeInsets.all(10),
                decoration: BoxDecoration(
                  color: isDark
                      ? Colors.black.withValues(alpha: 0.2)
                      : const Color(0xFFF8FAFC),
                  borderRadius: BorderRadius.circular(12),
                  border: Border.all(
                    color: isDark
                        ? AppColors.darkBorder
                        : const Color(0xFFE2E8F0),
                  ),
                ),
                child: Row(
                  children: [
                    Icon(
                      isPdf
                          ? Icons.picture_as_pdf_rounded
                          : Icons.description_rounded,
                      color: AppColors.primary,
                      size: 20,
                    ),
                    const SizedBox(width: 10),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            title,
                            style: TextStyle(
                              fontSize: 12,
                              fontWeight: FontWeight.bold,
                              color: isDark
                                  ? Colors.white
                                  : const Color(0xFF0F172A),
                            ),
                          ),
                          if (fileName.isNotEmpty)
                            Text(
                              fileName,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: TextStyle(
                                fontSize: 10,
                                color: isDark
                                    ? Colors.grey
                                    : const Color(0xFF64748B),
                              ),
                            ),
                          const SizedBox(height: 4),
                          Wrap(
                            spacing: 6,
                            runSpacing: 4,
                            children: [
                              _docTag('✅ محفوظ بالملف', AppColors.primary),
                              if (hasDrive)
                                _docTag(
                                  '☁️ Google Drive',
                                  const Color(0xFF15803D),
                                )
                              else
                                _docTag(
                                  '⏳ بانتظار مزامنة Drive',
                                  AppColors.warning,
                                ),
                              if (exp.isNotEmpty)
                                _docTag('ينتهي: $exp', const Color(0xFF0284C7)),
                            ],
                          ),
                        ],
                      ),
                    ),
                    IconButton(
                      icon: const Icon(
                        Icons.visibility_outlined,
                        size: 19,
                        color: AppColors.primary,
                      ),
                      tooltip: 'معاينة',
                      onPressed: () => _previewDocument(doc),
                    ),
                    if (canEditPersonal)
                      IconButton(
                        icon: const Icon(
                          Icons.sync_rounded,
                          size: 18,
                          color: AppColors.accentCyan,
                        ),
                        tooltip: 'استبدال',
                        onPressed: () => _openUploadDocumentSheet(
                          currentUser,
                          presetTitle: title,
                          docId: doc['id']?.toString(),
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

  Widget _docTag(String label, Color color) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
      decoration: BoxDecoration(
        color: color.withValues(alpha: 0.12),
        borderRadius: BorderRadius.circular(6),
      ),
      child: Text(
        label,
        style: TextStyle(
          fontSize: 9.5,
          fontWeight: FontWeight.bold,
          color: color,
        ),
      ),
    );
  }

  Widget _buildSection(
    BuildContext context, {
    required String title,
    required IconData icon,
    required List<Map<String, String>> items,
    Widget? trailing,
  }) {
    final isDark = Theme.of(context).brightness == Brightness.dark;

    return Container(
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color:
            Theme.of(context).cardTheme.color ??
            (isDark ? AppColors.darkSurface : Colors.white),
        borderRadius: BorderRadius.circular(18),
        border: Border.all(
          color: isDark ? AppColors.darkBorder : const Color(0xFFE2E8F0),
          width: 1.2,
        ),
        boxShadow: isDark
            ? null
            : [
                BoxShadow(
                  color: const Color(0xFF0F172A).withValues(alpha: 0.03),
                  blurRadius: 8,
                  offset: const Offset(0, 3),
                ),
              ],
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Icon(icon, color: AppColors.primary, size: 20),
              const SizedBox(width: 8),
              Expanded(
                child: Text(
                  title,
                  style: TextStyle(
                    fontWeight: FontWeight.bold,
                    fontSize: 13.5,
                    color: isDark ? Colors.white : const Color(0xFF0F172A),
                  ),
                ),
              ),
              ?trailing,
            ],
          ),
          Divider(
            height: 20,
            color: isDark ? AppColors.darkBorder : const Color(0xFFE2E8F0),
          ),
          ...items.map((item) {
            return Padding(
              padding: const EdgeInsets.symmetric(vertical: 6),
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Flexible(
                    child: Text(
                      item['label']!,
                      style: TextStyle(
                        fontSize: 12,
                        color: isDark ? Colors.grey : const Color(0xFF64748B),
                      ),
                    ),
                  ),
                  const SizedBox(width: 10),
                  Expanded(
                    child: Text(
                      item['value']!,
                      textAlign: TextAlign.end,
                      style: TextStyle(
                        fontSize: 12,
                        fontWeight: FontWeight.bold,
                        color: isDark ? Colors.white : const Color(0xFF0F172A),
                      ),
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

  Widget _buildMiniBadge(
    BuildContext context,
    String title,
    String val,
    Color color,
  ) {
    final isDark = Theme.of(context).brightness == Brightness.dark;

    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
      decoration: BoxDecoration(
        color: color.withValues(alpha: isDark ? 0.15 : 0.1),
        borderRadius: BorderRadius.circular(10),
        border: Border.all(color: color.withValues(alpha: 0.3)),
      ),
      child: Text.rich(
        TextSpan(
          children: [
            TextSpan(
              text: '$title: ',
              style: TextStyle(
                fontSize: 11,
                color: isDark ? Colors.grey.shade400 : const Color(0xFF64748B),
              ),
            ),
            TextSpan(
              text: val,
              style: TextStyle(
                fontSize: 11.5,
                fontWeight: FontWeight.bold,
                color: color,
              ),
            ),
          ],
        ),
        textAlign: TextAlign.center,
      ),
    );
  }
}
