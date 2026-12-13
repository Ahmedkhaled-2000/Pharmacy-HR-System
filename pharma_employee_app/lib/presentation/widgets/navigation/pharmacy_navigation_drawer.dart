import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/constants/app_colors.dart';
import '../../../core/services/cashier_print_bridge_service.dart';
import '../../../main.dart';
import '../../providers/auth_provider.dart';
import '../../providers/outstock/outstock_workspace_provider.dart';
import '../../screens/workspace/workspace_selection_screen.dart';
import '../pharma_brand_mark.dart';

class PharmacyNavigationDrawer extends ConsumerWidget {
  final String activeSection;
  final ValueChanged<String> onSectionSelected;

  const PharmacyNavigationDrawer({
    super.key,
    required this.activeSection,
    required this.onSectionSelected,
  });

  Future<void> _handleLogout(BuildContext context, WidgetRef ref) async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(20)),
        title: const Row(
          children: [
            Icon(Icons.logout_rounded, color: Colors.redAccent, size: 22),
            SizedBox(width: 8),
            Text(
              'تسجيل الخروج',
              style: TextStyle(fontWeight: FontWeight.bold, fontSize: 16),
            ),
          ],
        ),
        content: const Text(
          'هل أنت متأكد من تسجيل الخروج من منظومة الصيدلية؟ سيتم العودة لبوابة الدخول.',
          style: TextStyle(fontSize: 13, height: 1.4),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx, false),
            child: const Text('إلغاء', style: TextStyle(color: Colors.grey)),
          ),
          ElevatedButton(
            onPressed: () => Navigator.pop(ctx, true),
            style: ElevatedButton.styleFrom(
              backgroundColor: Colors.redAccent,
              foregroundColor: Colors.white,
              shape: RoundedRectangleBorder(
                borderRadius: BorderRadius.circular(10),
              ),
            ),
            child: const Text('تأكيد الخروج'),
          ),
        ],
      ),
    );

    if (confirmed == true) {
      Navigator.of(context).pop(); // إغلاق الدرج أولاً
      ref.read(outstockWorkspaceProvider.notifier).reset();
      await ref.read(authProvider.notifier).logout();
      if (context.mounted) {
        Navigator.of(context, rootNavigator: true).pushAndRemoveUntil(
          MaterialPageRoute(builder: (_) => AppAuthGate()),
          (route) => false,
        );
      }
    }
  }

  void _switchWorkspace(BuildContext context, WidgetRef ref) {
    Navigator.of(context).pop(); // Close drawer
    ref.read(outstockWorkspaceProvider.notifier).requestWorkspaceSelection();
    Navigator.of(context).push(
      MaterialPageRoute(
        builder: (_) => const WorkspaceSelectionScreen(isStandaloneModal: true),
      ),
    );
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final user = ref.watch(authProvider).user;
    final workspaceState = ref.watch(outstockWorkspaceProvider);

    final canShowWorkspaceSwitcher =
        (workspaceState.hasMultipleWorkspaces || user?.isHumanEmployee == true) &&
        user?.isDirectBranchTerminal != true;

    CashierPrintBridgeService.instance.loadConfig();

    return Drawer(
      backgroundColor: isDark ? const Color(0xFF0F172A) : Colors.white,
      child: SafeArea(
        child: Column(
          children: [
            // Drawer Header
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 16),
              decoration: BoxDecoration(
                gradient: const LinearGradient(
                  colors: [Color(0xFF0284C7), Color(0xFF0369A1)],
                  begin: Alignment.topLeft,
                  end: Alignment.bottomRight,
                ),
                boxShadow: [
                  BoxShadow(
                    color: Colors.blue.withValues(alpha: 0.15),
                    blurRadius: 10,
                    offset: const Offset(0, 4),
                  ),
                ],
              ),
              child: Row(
                children: [
                  const PharmaBrandMark(
                    size: 48,
                    borderRadius: 14,
                    padding: 5,
                    showBorder: false,
                  ),
                  const SizedBox(width: 14),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        const Text(
                          'بوابة الصيدلية وطلبات النواقص',
                          style: TextStyle(
                            color: Colors.white,
                            fontSize: 13,
                            fontWeight: FontWeight.bold,
                          ),
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                        ),
                        const SizedBox(height: 3),
                        Text(
                          user?.name ?? 'صيدلي الفرع',
                          style: const TextStyle(
                            color: Colors.white70,
                            fontSize: 11.5,
                          ),
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                        ),
                        const SizedBox(height: 4),
                        Container(
                          padding: const EdgeInsets.symmetric(
                            horizontal: 8,
                            vertical: 2,
                          ),
                          decoration: BoxDecoration(
                            color: Colors.white.withValues(alpha: 0.2),
                            borderRadius: BorderRadius.circular(8),
                          ),
                          child: Text(
                            user?.branchName ?? 'الفرع المعتمد 🏢',
                            style: const TextStyle(
                              color: Colors.white,
                              fontSize: 10,
                              fontWeight: FontWeight.bold,
                            ),
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                          ),
                        ),
                      ],
                    ),
                  ),
                ],
              ),
            ),

            // Navigation Items
            Expanded(
              child: ListView(
                padding: const EdgeInsets.symmetric(
                  vertical: 8,
                  horizontal: 10,
                ),
                children: [
                  // 1. إدارة طلبات وتوريدات الصيدلية
                  _buildSectionHeader('إدارة طلبات وتوريدات الصيدلية', isDark),
                  _buildDrawerItem(
                    key: 'customer_orders',
                    title: 'طلبات العملاء',
                    subtitle:
                        'تسجيل ومتابعة طلبات العملاء، الأسعار، والإيصالات',
                    icon: Icons.people_alt_rounded,
                    color: const Color(0xFF0D9488),
                    isDark: isDark,
                  ),
                  _buildDrawerItem(
                    key: 'branch_stock',
                    title: 'طلبات الفرع (نواقص ومخزون)',
                    subtitle: 'طلب أدوية ومستحضرات لمخزون الفرع مباشرة',
                    icon: Icons.inventory_2_rounded,
                    color: const Color(0xFF0284C7),
                    isDark: isDark,
                  ),
                  _buildDrawerItem(
                    key: 'transfers',
                    title: 'طلبات محولة من وإلى',
                    subtitle: 'متابعة الطلبات والأصناف المحولة بين الفروع',
                    icon: Icons.swap_horiz_rounded,
                    color: const Color(0xFF6366F1),
                    isDark: isDark,
                  ),
                  _buildDrawerItem(
                    key: 'returns',
                    title: 'مرتجعات طلبات العملاء',
                    subtitle:
                        'إدارة ومتابعة طلبات المرتجعات المرفوعة للمشتريات',
                    icon: Icons.assignment_return_rounded,
                    color: const Color(0xFFE11D48),
                    isDark: isDark,
                  ),
                  _buildDrawerItem(
                    key: 'procurement_tracking',
                    title: 'متابعة طلبات المشتريات',
                    subtitle: 'متابعة الأصناف الموردة وجاهزية الاستلام والتوريد بالفرع',
                    icon: Icons.local_shipping_rounded,
                    color: const Color(0xFF10B981),
                    isDark: isDark,
                  ),
                  _buildDrawerItem(
                    key: 'drug_substitutes',
                    title: 'البحث عن الأصناف والبدائل 🔍💊',
                    subtitle: 'محرك Drug Eye لفحص أسعار ومثائل وبدائل الأدوية',
                    icon: Icons.find_replace_rounded,
                    color: const Color(0xFF0284C7),
                    isDark: isDark,
                  ),
                  _buildDrawerItem(
                    key: 'inquiries',
                    title: 'الاستعلام وتصحيح الأصناف',
                    subtitle: 'الاستعلام عن أسعار وتصحيح بيانات الأصناف واعتماد الأدوية',
                    icon: Icons.help_outline_rounded,
                    color: const Color(0xFF8B5CF6),
                    isDark: isDark,
                  ),
                  _buildDrawerItem(
                    key: 'restocked',
                    title: 'أصناف أعيد توافرها',
                    subtitle: 'الأصناف التي كانت ناقصة وتم توفيرها من المشتريات للتواصل مع العملاء',
                    icon: Icons.published_with_changes_rounded,
                    color: const Color(0xFF14B8A6),
                    isDark: isDark,
                  ),

                  const Divider(height: 18),

                  // 2. التواصل السريع
                  _buildSectionHeader('التواصل السريع والخدمات', isDark),
                  _buildDrawerItem(
                    key: 'whatsapp',
                    title: 'بوابة واتساب الفرع',
                    subtitle:
                        'ربط جلسة واتساب الفرع وإرسال إشعارات جاهزية الأدوية',
                    icon: Icons.chat_rounded,
                    color: const Color(0xFF25D366),
                    isDark: isDark,
                  ),
                  ValueListenableBuilder<PrintBridgeConfig>(
                    valueListenable:
                        CashierPrintBridgeService.instance.configNotifier,
                    builder: (context, printCfg, _) {
                      final activePrinter = printCfg.activePrinter;
                      final count = printCfg.savedPrinters.length;
                      final subtitle = activePrinter != null
                          ? 'المحددة: ${activePrinter.displayTitle}${count > 1 ? ' ($count ماكينات)' : ''}'
                          : 'ربط وتحديد ماكينات طابعات الكاشير (LAN + السيرفر)';
                      return _buildDrawerItem(
                        key: 'print_bridge',
                        title: 'إعدادات طابعة الكاشير 🖨️',
                        subtitle: subtitle,
                        icon: Icons.print_rounded,
                        color: const Color(0xFF0284C7),
                        isDark: isDark,
                      );
                    },
                  ),

                  if (canShowWorkspaceSwitcher) ...[
                    const Divider(height: 18),
                    _buildSectionHeader('بوابة الموظف الذكية', isDark),
                    _buildDrawerItem(
                      key: 'hr_portal_switch',
                      title: 'العودة إلى بوابتي الشخصية (HR Portal)',
                      subtitle:
                          'سجل الحضور والانصراف، الورديات، وطلبات الإجازات والسلف',
                      icon: Icons.badge_rounded,
                      color: const Color(0xFF0D9488),
                      isDark: isDark,
                    ),
                  ],
                ],
              ),
            ),

            // Footer Actions (Switch Workspace & Logout)
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
              decoration: BoxDecoration(
                color: isDark
                    ? const Color(0xFF1E293B)
                    : const Color(0xFFF8FAFC),
                border: Border(
                  top: BorderSide(
                    color: isDark ? Colors.white12 : const Color(0xFFE2E8F0),
                  ),
                ),
              ),
              child: Column(
                children: [
                  if (canShowWorkspaceSwitcher)
                    InkWell(
                      onTap: () => _switchWorkspace(context, ref),
                      borderRadius: BorderRadius.circular(12),
                      child: Container(
                        padding: const EdgeInsets.symmetric(
                          horizontal: 12,
                          vertical: 10,
                        ),
                        margin: const EdgeInsets.only(bottom: 8),
                        decoration: BoxDecoration(
                          color: AppColors.primary.withValues(alpha: 0.1),
                          borderRadius: BorderRadius.circular(12),
                          border: Border.all(
                            color: AppColors.primary.withValues(alpha: 0.3),
                          ),
                        ),
                        child: const Row(
                          mainAxisAlignment: MainAxisAlignment.center,
                          children: [
                            Icon(
                              Icons.layers_rounded,
                              color: AppColors.primary,
                              size: 18,
                            ),
                            SizedBox(width: 8),
                            Flexible(
                              child: Text(
                                'تبديل مسار العمل (بوابة الأنظمة) 🔄',
                                style: TextStyle(
                                  fontSize: 12,
                                  fontWeight: FontWeight.bold,
                                  color: AppColors.primary,
                                ),
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                              ),
                            ),
                          ],
                        ),
                      ),
                    ),
                  InkWell(
                    onTap: () => _handleLogout(context, ref),
                    borderRadius: BorderRadius.circular(12),
                    child: Container(
                      padding: const EdgeInsets.symmetric(
                        horizontal: 12,
                        vertical: 10,
                      ),
                      decoration: BoxDecoration(
                        color: Colors.red.withValues(alpha: 0.08),
                        borderRadius: BorderRadius.circular(12),
                        border: Border.all(
                          color: Colors.red.withValues(alpha: 0.2),
                        ),
                      ),
                      child: const Row(
                        mainAxisAlignment: MainAxisAlignment.center,
                        children: [
                          Icon(
                            Icons.logout_rounded,
                            color: Colors.redAccent,
                            size: 18,
                          ),
                          SizedBox(width: 8),
                          Flexible(
                            child: Text(
                              'تسجيل الخروج من المنظومة',
                              style: TextStyle(
                                fontSize: 12,
                                fontWeight: FontWeight.bold,
                                color: Colors.redAccent,
                              ),
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                            ),
                          ),
                        ],
                      ),
                    ),
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildSectionHeader(String title, bool isDark) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(8, 12, 8, 6),
      child: Text(
        title,
        style: TextStyle(
          fontSize: 11,
          fontWeight: FontWeight.bold,
          color: isDark ? Colors.white38 : const Color(0xFF94A3B8),
          letterSpacing: 0.5,
        ),
      ),
    );
  }

  Widget _buildDrawerItem({
    required String key,
    required String title,
    required String subtitle,
    required IconData icon,
    required Color color,
    required bool isDark,
  }) {
    final isSelected = activeSection == key;

    return Padding(
      padding: const EdgeInsets.only(bottom: 4),
      child: Material(
        color: isSelected
            ? color.withValues(alpha: isDark ? 0.25 : 0.12)
            : Colors.transparent,
        borderRadius: BorderRadius.circular(12),
        child: InkWell(
          onTap: () => onSectionSelected(key),
          borderRadius: BorderRadius.circular(12),
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
            child: Row(
              children: [
                Container(
                  width: 36,
                  height: 36,
                  decoration: BoxDecoration(
                    color: isSelected ? color : color.withValues(alpha: 0.12),
                    borderRadius: BorderRadius.circular(10),
                  ),
                  child: Icon(
                    icon,
                    size: 18,
                    color: isSelected ? Colors.white : color,
                  ),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        title,
                        style: TextStyle(
                          fontSize: 12.5,
                          fontWeight: isSelected
                              ? FontWeight.bold
                              : FontWeight.w600,
                          color: isSelected
                              ? color
                              : (isDark
                                    ? Colors.white
                                    : const Color(0xFF1E293B)),
                        ),
                      ),
                      Text(
                        subtitle,
                        style: TextStyle(
                          fontSize: 10,
                          color: isDark
                              ? Colors.white54
                              : const Color(0xFF64748B),
                        ),
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                      ),
                    ],
                  ),
                ),
                if (isSelected)
                  Container(
                    width: 6,
                    height: 24,
                    decoration: BoxDecoration(
                      color: color,
                      borderRadius: BorderRadius.circular(3),
                    ),
                  ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
