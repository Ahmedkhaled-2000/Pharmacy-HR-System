import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../widgets/skeletons/branch_directory_skeleton.dart';
import '../../../core/constants/app_colors.dart';
import '../../../data/models/branch_model.dart';
import '../../providers/auth_provider.dart';
import '../../providers/employee_data_provider.dart';
import '../../widgets/permission_gate.dart';

class BranchDirectoryScreen extends ConsumerStatefulWidget {
  const BranchDirectoryScreen({super.key});

  @override
  ConsumerState<BranchDirectoryScreen> createState() =>
      _BranchDirectoryScreenState();
}

class _BranchDirectoryScreenState extends ConsumerState<BranchDirectoryScreen> {
  final TextEditingController _searchController = TextEditingController();
  String _searchQuery = '';

  @override
  void initState() {
    super.initState();
    // جلب ومزامنة الفروع الحقيقية فور فتح الشاشة لضمان ظهور أي فرع جديد أو تعديل فورياً
    WidgetsBinding.instance.addPostFrameCallback((_) {
      ref.read(employeeDataProvider.notifier).refresh();
    });
  }

  @override
  void dispose() {
    _searchController.dispose();
    super.dispose();
  }

  Future<void> _openMapDirections(BranchModel b) async {
    final hasGps =
        b.latitude != null && b.longitude != null && b.latitude != 0.0;
    Uri uri;

    if (hasGps) {
      uri = Uri.parse(
        'https://www.google.com/maps/dir/?api=1&destination=${b.latitude},${b.longitude}',
      );
    } else {
      final query = Uri.encodeComponent('${b.name} ${b.address ?? ""}');
      uri = Uri.parse('https://www.google.com/maps/search/?api=1&query=$query');
    }

    try {
      final launched = await launchUrl(
        uri,
        mode: LaunchMode.externalApplication,
      );
      if (!launched) {
        await launchUrl(uri, mode: LaunchMode.platformDefault);
      }
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text('تعذر فتح تطبيق الخرائط: $e'),
            backgroundColor: AppColors.danger,
          ),
        );
      }
    }
  }

  Future<void> _makePhoneCall(String phoneNumber) async {
    final cleanNumber = phoneNumber.replaceAll(RegExp(r'\s+'), '');
    final uri = Uri.parse('tel:$cleanNumber');
    try {
      final launched = await launchUrl(
        uri,
        mode: LaunchMode.externalApplication,
      );
      if (!launched) {
        await launchUrl(uri, mode: LaunchMode.platformDefault);
      }
    } catch (e) {
      if (mounted) {
        Clipboard.setData(ClipboardData(text: phoneNumber));
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text('📋 تم نسخ رقم الهاتف لتعذر فتح الاتصال المباشر'),
          ),
        );
      }
    }
  }

  Future<void> _openWhatsApp(String phoneNumber) async {
    String cleanNumber = phoneNumber.replaceAll(RegExp(r'\D'), '');
    if (cleanNumber.startsWith('01')) {
      cleanNumber = '2$cleanNumber';
    }
    final uri = Uri.parse('https://wa.me/$cleanNumber');
    try {
      final launched = await launchUrl(
        uri,
        mode: LaunchMode.externalApplication,
      );
      if (!launched) {
        await launchUrl(uri, mode: LaunchMode.platformDefault);
      }
    } catch (e) {
      if (mounted) {
        Clipboard.setData(ClipboardData(text: phoneNumber));
        ScaffoldMessenger.of(
          context,
        ).showSnackBar(const SnackBar(content: Text('📋 تم نسخ رقم الواتساب')));
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final user = ref.watch(authProvider).user;
    if (!resolveLivePermissions(ref, fallbackUser: user).canViewBranchAddresses) {
      return const AccessDeniedScaffold(screenTitle: 'دليل الفروع وعناوين GPS');
    }
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final empData = ref.watch(employeeDataProvider);
    final snapshot = empData.snapshot;

    final List<BranchModel> rawBranches =
        (snapshot?.allBranches != null && snapshot!.allBranches.isNotEmpty)
        ? snapshot.allBranches
        : (user?.branches ?? []);

    final branches = rawBranches.where((b) {
      if (_searchQuery.isEmpty) return true;
      final q = _searchQuery.toLowerCase();
      final name = b.name.toLowerCase();
      final code = (b.code ?? '').toLowerCase();
      final addr = (b.address ?? '').toLowerCase();
      final phone = (b.phone ?? '').toLowerCase();
      return name.contains(q) ||
          code.contains(q) ||
          addr.contains(q) ||
          phone.contains(q);
    }).toList();

    return Scaffold(
      backgroundColor: isDark
          ? AppColors.darkBackground
          : const Color(0xFFF8FAFC),
      appBar: AppBar(
        title: Text(
          'دليل الفروع وعناوين GPS',
          style: TextStyle(
            fontWeight: FontWeight.bold,
            fontSize: 16,
            color: isDark ? Colors.white : const Color(0xFF0F172A),
          ),
        ),
        actions: [
          IconButton(
            icon: const Icon(Icons.refresh_rounded),
            tooltip: 'تحديث فوري لقائمة الفروع',
            onPressed: () => ref.read(employeeDataProvider.notifier).refresh(),
          ),
        ],
      ),
      body: empData.isLoading && rawBranches.isEmpty
          ? const BranchDirectorySkeleton()
          : Column(
              children: [
                // شريط البحث السريع
                Padding(
                  padding: const EdgeInsets.fromLTRB(16, 12, 16, 8),
                  child: TextField(
                    controller: _searchController,
                    onChanged: (val) =>
                        setState(() => _searchQuery = val.trim()),
                    decoration: InputDecoration(
                      hintText: 'ابحث عن فرع بالاسم، الكود، أو العنوان...',
                      hintStyle: TextStyle(
                        fontSize: 12.5,
                        color: isDark ? Colors.grey : const Color(0xFF94A3B8),
                      ),
                      prefixIcon: const Icon(
                        Icons.search_rounded,
                        size: 20,
                        color: AppColors.primary,
                      ),
                      suffixIcon: _searchQuery.isNotEmpty
                          ? IconButton(
                              icon: const Icon(Icons.clear_rounded, size: 18),
                              onPressed: () {
                                _searchController.clear();
                                setState(() => _searchQuery = '');
                              },
                            )
                          : null,
                      filled: true,
                      fillColor: isDark ? AppColors.darkSurface : Colors.white,
                      contentPadding: const EdgeInsets.symmetric(
                        horizontal: 16,
                        vertical: 12,
                      ),
                      border: OutlineInputBorder(
                        borderRadius: BorderRadius.circular(16),
                        borderSide: BorderSide(
                          color: isDark
                              ? AppColors.darkBorder
                              : const Color(0xFFE2E8F0),
                        ),
                      ),
                      enabledBorder: OutlineInputBorder(
                        borderRadius: BorderRadius.circular(16),
                        borderSide: BorderSide(
                          color: isDark
                              ? AppColors.darkBorder
                              : const Color(0xFFE2E8F0),
                        ),
                      ),
                    ),
                  ),
                ),

                // إحصائية الفروع المتاحة
                Padding(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 20,
                    vertical: 4,
                  ),
                  child: Row(
                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                    children: [
                      Text(
                        'الفروع المعتمدة (${branches.length})',
                        style: TextStyle(
                          fontSize: 12,
                          fontWeight: FontWeight.bold,
                          color: isDark
                              ? Colors.grey.shade400
                              : const Color(0xFF64748B),
                        ),
                      ),
                      if (user?.branchName != null)
                        Text(
                          'فرعك الأساسي: ${user!.branchName}',
                          style: const TextStyle(
                            fontSize: 11,
                            fontWeight: FontWeight.bold,
                            color: AppColors.primary,
                          ),
                        ),
                    ],
                  ),
                ),

                const SizedBox(height: 6),

                // قائمة الفروع الحقيقية
                Expanded(
                  child: branches.isEmpty
                      ? Center(
                          child: Column(
                            mainAxisAlignment: MainAxisAlignment.center,
                            children: [
                              Icon(
                                Icons.storefront_outlined,
                                size: 54,
                                color: Colors.grey.shade400,
                              ),
                              const SizedBox(height: 12),
                              Text(
                                _searchQuery.isNotEmpty
                                    ? 'لا توجد فروع تطابق بحثك "$_searchQuery"'
                                    : 'لا توجد فروع مسجلة بالنظام حالياً',
                                style: const TextStyle(
                                  fontSize: 13,
                                  color: Colors.grey,
                                ),
                              ),
                            ],
                          ),
                        )
                      : RefreshIndicator(
                          onRefresh: () async =>
                              ref.read(employeeDataProvider.notifier).refresh(),
                          color: AppColors.primary,
                          child: ListView.separated(
                            padding: const EdgeInsets.all(16),
                            itemCount: branches.length,
                            separatorBuilder: (_, _) =>
                                const SizedBox(height: 12),
                            itemBuilder: (context, index) {
                              final b = branches[index];
                              final isMain =
                                  (b.id == user?.branchId) ||
                                  (user?.branches.isNotEmpty == true &&
                                      user!.branches.first.id == b.id);
                              final hasGps =
                                  b.latitude != null &&
                                  b.longitude != null &&
                                  b.latitude != 0.0;
                              final hasPhone =
                                  b.phones.isNotEmpty ||
                                  (b.phone != null &&
                                      b.phone!.trim().isNotEmpty);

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
                                    color: isMain
                                        ? AppColors.primary.withValues(
                                            alpha: 0.5,
                                          )
                                        : (isDark
                                              ? AppColors.darkBorder
                                              : const Color(0xFFE2E8F0)),
                                    width: isMain ? 1.5 : 1.1,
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
                                    // رأس بطاقة الفرع
                                    Row(
                                      mainAxisAlignment:
                                          MainAxisAlignment.spaceBetween,
                                      children: [
                                        Expanded(
                                          child: Row(
                                            children: [
                                              Container(
                                                padding: const EdgeInsets.all(
                                                  8,
                                                ),
                                                decoration: BoxDecoration(
                                                  color: AppColors.primary
                                                      .withValues(
                                                        alpha: isDark
                                                            ? 0.2
                                                            : 0.1,
                                                      ),
                                                  borderRadius:
                                                      BorderRadius.circular(10),
                                                ),
                                                child: const Icon(
                                                  Icons.storefront_rounded,
                                                  color: AppColors.primary,
                                                  size: 20,
                                                ),
                                              ),
                                              const SizedBox(width: 10),
                                              Expanded(
                                                child: Column(
                                                  crossAxisAlignment:
                                                      CrossAxisAlignment.start,
                                                  children: [
                                                    Text(
                                                      b.name,
                                                      style: TextStyle(
                                                        fontWeight:
                                                            FontWeight.bold,
                                                        fontSize: 14.5,
                                                        color: isDark
                                                            ? Colors.white
                                                            : const Color(
                                                                0xFF0F172A,
                                                              ),
                                                      ),
                                                      maxLines: 1,
                                                      overflow:
                                                          TextOverflow.ellipsis,
                                                    ),
                                                    if (b.code != null &&
                                                        b.code!.isNotEmpty)
                                                      Text(
                                                        'كود الفرع: ${b.code}',
                                                        style: const TextStyle(
                                                          fontSize: 11,
                                                          color: Colors.grey,
                                                        ),
                                                      ),
                                                  ],
                                                ),
                                              ),
                                            ],
                                          ),
                                        ),
                                        if (isMain)
                                          Container(
                                            padding: const EdgeInsets.symmetric(
                                              horizontal: 10,
                                              vertical: 4,
                                            ),
                                            decoration: BoxDecoration(
                                              color: AppColors.primary
                                                  .withValues(
                                                    alpha: isDark ? 0.25 : 0.15,
                                                  ),
                                              borderRadius:
                                                  BorderRadius.circular(10),
                                              border: Border.all(
                                                color: AppColors.primary
                                                    .withValues(alpha: 0.4),
                                              ),
                                            ),
                                            child: const Row(
                                              mainAxisSize: MainAxisSize.min,
                                              children: [
                                                Icon(
                                                  Icons.star_rounded,
                                                  size: 14,
                                                  color: AppColors.primary,
                                                ),
                                                SizedBox(width: 4),
                                                Text(
                                                  'فرعك الأساسي',
                                                  style: TextStyle(
                                                    fontSize: 10.5,
                                                    color: AppColors.primary,
                                                    fontWeight: FontWeight.bold,
                                                  ),
                                                ),
                                              ],
                                            ),
                                          ),
                                      ],
                                    ),

                                    const SizedBox(height: 12),

                                    // العنوان الحقيقي
                                    Row(
                                      crossAxisAlignment:
                                          CrossAxisAlignment.start,
                                      children: [
                                        const Icon(
                                          Icons.location_on_rounded,
                                          size: 16,
                                          color: AppColors.primary,
                                        ),
                                        const SizedBox(width: 8),
                                        Expanded(
                                          child: Text(
                                            (b.address != null &&
                                                    b.address!
                                                        .trim()
                                                        .isNotEmpty)
                                                ? b.address!
                                                : 'العنوان مسجل بالنظام لدى إدارة العمليات',
                                            style: TextStyle(
                                              fontSize: 12,
                                              height: 1.4,
                                              color: isDark
                                                  ? Colors.grey.shade300
                                                  : const Color(0xFF334155),
                                            ),
                                          ),
                                        ),
                                        if (b.address != null &&
                                            b.address!.trim().isNotEmpty)
                                          InkWell(
                                            onTap: () {
                                              Clipboard.setData(
                                                ClipboardData(text: b.address!),
                                              );
                                              ScaffoldMessenger.of(context)
                                                  .showSnackBar(
                                                    const SnackBar(
                                                      content: Text(
                                                        '📋 تم نسخ عنوان الفرع',
                                                      ),
                                                    ),
                                                  );
                                            },
                                            child: const Padding(
                                              padding: EdgeInsets.symmetric(
                                                horizontal: 4,
                                              ),
                                              child: Icon(
                                                Icons.copy_rounded,
                                                size: 15,
                                                color: Colors.grey,
                                              ),
                                            ),
                                          ),
                                      ],
                                    ),

                                    // أرقام هواتف الفرع المعتمدة (أرضي، محمول، واتساب)
                                    if (b.phones.isNotEmpty) ...[
                                      const SizedBox(height: 10),
                                      ...b.phones.map((p) {
                                        final isWa = p.type == 'whatsapp';
                                        final isMob = p.type == 'mobile';
                                        final phoneIcon = isWa
                                            ? Icons.chat_bubble_rounded
                                            : (isMob
                                                  ? Icons.phone_android_rounded
                                                  : Icons.phone_rounded);
                                        final iconColor = isWa
                                            ? const Color(0xFF25D366)
                                            : (isMob
                                                  ? AppColors.accentCyan
                                                  : AppColors.primary);
                                        final labelText =
                                            p.label ??
                                            (isWa
                                                ? 'واتساب'
                                                : (isMob ? 'محمول' : 'أرضي'));

                                        return Padding(
                                          padding: const EdgeInsets.only(
                                            bottom: 6,
                                          ),
                                          child: Container(
                                            padding: const EdgeInsets.symmetric(
                                              horizontal: 10,
                                              vertical: 6,
                                            ),
                                            decoration: BoxDecoration(
                                              color: isDark
                                                  ? Colors.black26
                                                  : const Color(0xFFF1F5F9),
                                              borderRadius:
                                                  BorderRadius.circular(10),
                                              border: Border.all(
                                                color: isDark
                                                    ? AppColors.darkBorder
                                                    : const Color(0xFFE2E8F0),
                                              ),
                                            ),
                                            child: Row(
                                              children: [
                                                Icon(
                                                  phoneIcon,
                                                  size: 16,
                                                  color: iconColor,
                                                ),
                                                const SizedBox(width: 8),
                                                Text(
                                                  labelText,
                                                  style: TextStyle(
                                                    fontSize: 11,
                                                    fontWeight: FontWeight.bold,
                                                    color: iconColor,
                                                  ),
                                                ),
                                                const SizedBox(width: 8),
                                                Expanded(
                                                  child: Text(
                                                    p.number,
                                                    style: TextStyle(
                                                      fontSize: 12.5,
                                                      fontWeight:
                                                          FontWeight.bold,
                                                      letterSpacing: 0.5,
                                                      color: isDark
                                                          ? Colors.white
                                                          : const Color(
                                                              0xFF0F172A,
                                                            ),
                                                    ),
                                                  ),
                                                ),
                                                InkWell(
                                                  onTap: () {
                                                    Clipboard.setData(
                                                      ClipboardData(
                                                        text: p.number,
                                                      ),
                                                    );
                                                    ScaffoldMessenger.of(
                                                      context,
                                                    ).showSnackBar(
                                                      SnackBar(
                                                        content: Text(
                                                          '📋 تم نسخ $labelText (${p.number})',
                                                        ),
                                                      ),
                                                    );
                                                  },
                                                  child: const Padding(
                                                    padding:
                                                        EdgeInsets.symmetric(
                                                          horizontal: 4,
                                                        ),
                                                    child: Icon(
                                                      Icons.copy_rounded,
                                                      size: 14,
                                                      color: Colors.grey,
                                                    ),
                                                  ),
                                                ),
                                                if (isWa || isMob) ...[
                                                  const SizedBox(width: 4),
                                                  InkWell(
                                                    onTap: () =>
                                                        _openWhatsApp(p.number),
                                                    child: const Padding(
                                                      padding:
                                                          EdgeInsets.symmetric(
                                                            horizontal: 4,
                                                          ),
                                                      child: Icon(
                                                        Icons.chat_rounded,
                                                        size: 16,
                                                        color: Color(
                                                          0xFF25D366,
                                                        ),
                                                      ),
                                                    ),
                                                  ),
                                                ],
                                                const SizedBox(width: 4),
                                                InkWell(
                                                  onTap: () =>
                                                      _makePhoneCall(p.number),
                                                  child: const Padding(
                                                    padding:
                                                        EdgeInsets.symmetric(
                                                          horizontal: 4,
                                                        ),
                                                    child: Icon(
                                                      Icons.call_rounded,
                                                      size: 16,
                                                      color: AppColors.primary,
                                                    ),
                                                  ),
                                                ),
                                              ],
                                            ),
                                          ),
                                        );
                                      }),
                                    ] else if (hasPhone) ...[
                                      const SizedBox(height: 8),
                                      Row(
                                        children: [
                                          const Icon(
                                            Icons.phone_rounded,
                                            size: 16,
                                            color: AppColors.accentCyan,
                                          ),
                                          const SizedBox(width: 8),
                                          Text(
                                            b.phone!,
                                            style: TextStyle(
                                              fontSize: 12.5,
                                              fontWeight: FontWeight.bold,
                                              color: isDark
                                                  ? Colors.white
                                                  : const Color(0xFF0F172A),
                                            ),
                                          ),
                                          const Spacer(),
                                          InkWell(
                                            onTap: () {
                                              Clipboard.setData(
                                                ClipboardData(text: b.phone!),
                                              );
                                              ScaffoldMessenger.of(
                                                context,
                                              ).showSnackBar(
                                                const SnackBar(
                                                  content: Text(
                                                    '📋 تم نسخ رقم هاتف الفرع',
                                                  ),
                                                ),
                                              );
                                            },
                                            child: const Icon(
                                              Icons.copy_rounded,
                                              size: 15,
                                              color: Colors.grey,
                                            ),
                                          ),
                                        ],
                                      ),
                                    ],

                                    // إحداثيات GPS الحقيقية ونطاق البصمة
                                    if (hasGps) ...[
                                      const SizedBox(height: 8),
                                      Container(
                                        padding: const EdgeInsets.symmetric(
                                          horizontal: 10,
                                          vertical: 4,
                                        ),
                                        decoration: BoxDecoration(
                                          color: isDark
                                              ? Colors.black26
                                              : const Color(0xFFF8FAFC),
                                          borderRadius: BorderRadius.circular(
                                            8,
                                          ),
                                          border: Border.all(
                                            color: isDark
                                                ? AppColors.darkBorder
                                                : const Color(0xFFE2E8F0),
                                          ),
                                        ),
                                        child: Row(
                                          mainAxisSize: MainAxisSize.min,
                                          children: [
                                            const Icon(
                                              Icons.my_location_rounded,
                                              size: 12,
                                              color: AppColors.primary,
                                            ),
                                            const SizedBox(width: 6),
                                            Text(
                                              'GPS: ${b.latitude!.toStringAsFixed(4)}, ${b.longitude!.toStringAsFixed(4)} (نطاق ${b.geofenceRadiusMeters.toInt()}م)',
                                              style: TextStyle(
                                                fontSize: 10.5,
                                                color: isDark
                                                    ? Colors.grey.shade400
                                                    : const Color(0xFF64748B),
                                              ),
                                            ),
                                          ],
                                        ),
                                      ),
                                    ],

                                    const SizedBox(height: 12),

                                    // أزرار العمليات التفاعلية (خرائط الهاتف والاتصال المباشر)
                                    Row(
                                      children: [
                                        Expanded(
                                          child: FilledButton.icon(
                                            onPressed: () =>
                                                _openMapDirections(b),
                                            style: FilledButton.styleFrom(
                                              backgroundColor:
                                                  AppColors.primary,
                                              shape: RoundedRectangleBorder(
                                                borderRadius:
                                                    BorderRadius.circular(10),
                                              ),
                                              padding:
                                                  const EdgeInsets.symmetric(
                                                    vertical: 10,
                                                  ),
                                            ),
                                            icon: const Icon(
                                              Icons.directions_rounded,
                                              size: 16,
                                              color: Colors.white,
                                            ),
                                            label: const Text(
                                              'الاتجاهات عبر الخريطة',
                                              style: TextStyle(
                                                fontSize: 11.5,
                                                color: Colors.white,
                                                fontWeight: FontWeight.bold,
                                              ),
                                            ),
                                          ),
                                        ),
                                        if (hasPhone) ...[
                                          const SizedBox(width: 10),
                                          OutlinedButton.icon(
                                            onPressed: () =>
                                                _makePhoneCall(b.phone!),
                                            style: OutlinedButton.styleFrom(
                                              shape: RoundedRectangleBorder(
                                                borderRadius:
                                                    BorderRadius.circular(10),
                                              ),
                                              side: BorderSide(
                                                color: isDark
                                                    ? AppColors.darkBorder
                                                    : const Color(0xFFCBD5E1),
                                              ),
                                              padding:
                                                  const EdgeInsets.symmetric(
                                                    vertical: 10,
                                                    horizontal: 12,
                                                  ),
                                            ),
                                            icon: const Icon(
                                              Icons.call_rounded,
                                              size: 16,
                                              color: AppColors.accentCyan,
                                            ),
                                            label: const Text(
                                              'اتصال',
                                              style: TextStyle(
                                                fontSize: 11.5,
                                                color: AppColors.accentCyan,
                                                fontWeight: FontWeight.bold,
                                              ),
                                            ),
                                          ),
                                        ],
                                      ],
                                    ),
                                  ],
                                ),
                              );
                            },
                          ),
                        ),
                ),
              ],
            ),
    );
  }
}
