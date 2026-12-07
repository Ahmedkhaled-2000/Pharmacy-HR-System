import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../../main.dart';
import '../../providers/auth_provider.dart';
import '../../providers/outstock/outstock_workspace_provider.dart';
import '../../screens/workspace/workspace_selection_screen.dart';

class ProcurementNavigationDrawer extends ConsumerWidget {
  final String activeSection;
  final ValueChanged<String> onSectionSelected;

  const ProcurementNavigationDrawer({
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
            Expanded(
              child: Text(
                'تسجيل الخروج',
                style: TextStyle(fontWeight: FontWeight.bold, fontSize: 16),
              ),
            ),
          ],
        ),
        content: const Text(
          'هل أنت متأكد من تسجيل الخروج من منظومة المشتريات؟ سيتم العودة لبوابة الدخول.',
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
              shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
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
                  colors: [Color(0xFFE11D48), Color(0xFFBE123C)],
                  begin: Alignment.topLeft,
                  end: Alignment.bottomRight,
                ),
                boxShadow: [
                  BoxShadow(
                    color: Colors.red.withValues(alpha: 0.15),
                    blurRadius: 10,
                    offset: const Offset(0, 4),
                  ),
                ],
              ),
              child: Row(
                children: [
                  Container(
                    width: 48,
                    height: 48,
                    decoration: BoxDecoration(
                      color: Colors.white,
                      borderRadius: BorderRadius.circular(14),
                      boxShadow: [
                        BoxShadow(
                          color: Colors.black.withValues(alpha: 0.1),
                          blurRadius: 6,
                        ),
                      ],
                    ),
                    child: const Center(
                      child: Text('💊', style: TextStyle(fontSize: 24)),
                    ),
                  ),
                  const SizedBox(width: 14),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        const Text(
                          'إدارة المشتريات والتوريدات المركزية',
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
                          user?.name ?? 'مدير المشتريات',
                          style: const TextStyle(
                            color: Colors.white70,
                            fontSize: 11.5,
                          ),
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                        ),
                        const SizedBox(height: 4),
                        Container(
                          padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
                          decoration: BoxDecoration(
                            color: Colors.white.withValues(alpha: 0.2),
                            borderRadius: BorderRadius.circular(8),
                          ),
                          child: const Text(
                            'كافة الفروع والموزعين 🌐',
                            style: TextStyle(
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
                padding: const EdgeInsets.symmetric(vertical: 8, horizontal: 10),
                children: [
                  // 1. إدارة طلبات واستعلامات الفروع
                  _buildSectionHeader('إدارة طلبات واستعلامات الفروع', isDark),
                  if (user?.canAccessProcurementFeature('demands') != false)
                    _buildDrawerItem(
                      key: 'demands',
                      title: 'طلبات الفروع المجمعة والفردية',
                      subtitle: 'استعراض ومتابعة عجز الأدوية والمستحضرات',
                      icon: Icons.inventory_2_rounded,
                      color: const Color(0xFF0D9488),
                      isDark: isDark,
                    ),
                  if (user?.canAccessProcurementFeature('returns') != false)
                    _buildDrawerItem(
                      key: 'returns',
                      title: 'مرتجعات العملاء والفروع',
                      subtitle: 'مراجعة واعتماد المرتجعات وتسوية المبالغ',
                      icon: Icons.assignment_return_rounded,
                      color: const Color(0xFF0284C7),
                      isDark: isDark,
                    ),
                  if (user?.canAccessProcurementFeature('inquiries') != false)
                    _buildDrawerItem(
                      key: 'inquiries',
                      title: 'الاستعلام وتصحيح الأصناف',
                      subtitle: 'الرد على استفسارات الأسعار والبيانات',
                      icon: Icons.help_outline_rounded,
                      color: const Color(0xFF8B5CF6),
                      isDark: isDark,
                    ),
                  if (user?.canAccessProcurementFeature('tracking') != false)
                    _buildDrawerItem(
                      key: 'tracking',
                      title: 'متابعة تسليم الأصناف والشحن',
                      subtitle: 'تتبع خط سير المندوبين والتسليم الميداني',
                      icon: Icons.local_shipping_rounded,
                      color: const Color(0xFFEA580C),
                      isDark: isDark,
                    ),

                  const Divider(height: 18),

                  // 2. تقارير وحصر النواقص
                  _buildSectionHeader('تقارير وحصر النواقص والبدائل', isDark),
                  if (user?.canAccessProcurementFeature('market_shortages') != false)
                    _buildDrawerItem(
                      key: 'market_shortages',
                      title: 'أصناف غير متوفرة بالسوق (نواقص)',
                      subtitle: 'إدارة نواقص السوق وحصر البدائل العلاجية',
                      icon: Icons.warning_amber_rounded,
                      color: const Color(0xFFE11D48),
                      isDark: isDark,
                    ),
                  if (user?.canAccessProcurementFeature('resolved_archive') != false)
                    _buildDrawerItem(
                      key: 'resolved_archive',
                      title: 'سجل وأرشيف الأصناف المحسومة',
                      subtitle: 'كشف شامل لقرارات التوفير والعجز',
                      icon: Icons.archive_rounded,
                      color: const Color(0xFF64748B),
                      isDark: isDark,
                    ),
                  if (user?.canAccessProcurementFeature('restocked') != false)
                    _buildDrawerItem(
                      key: 'restocked',
                      title: 'أصناف تم إعادة توافرها',
                      subtitle: 'الأدوية التي توفرت بعد عجز سوقي',
                      icon: Icons.published_with_changes_rounded,
                      color: const Color(0xFF10B981),
                      isDark: isDark,
                    ),

                  if (user?.canAccessProcurementFeature('suppliers') != false) ...[
                    const Divider(height: 18),
                    // 3. الموردين وفواتير الشراء
                    _buildSectionHeader('الموردين والتوريدات', isDark),
                    _buildDrawerItem(
                      key: 'suppliers',
                      title: 'الموردين وفواتير الشراء',
                      subtitle: 'دليل الشركات، الفواتير، وسدادات الحسابات',
                      icon: Icons.receipt_long_rounded,
                      color: const Color(0xFF0284C7),
                      isDark: isDark,
                    ),
                  ],

                  // 4. مركز الواتساب
                  _buildSectionHeader('التواصل والإشعارات', isDark),
                  if (user?.canAccessProcurementFeature('whatsapp') != false)
                    _buildDrawerItem(
                      key: 'whatsapp',
                      title: 'مركز واتساب إدارة المشتريات 💬',
                      subtitle: 'إشعارات الشحن التلقائية ودليل هواتف الفروع',
                      icon: Icons.chat_bubble_rounded,
                      color: const Color(0xFF16A34A),
                      isDark: isDark,
                    ),
                  if (user?.canAccessProcurementFeature('complaints') != false)
                    _buildDrawerItem(
                      key: 'complaints',
                      title: 'شكاوى الفروع وتصعيد النواقص',
                      subtitle: 'متابعة شكاوى الصيادلة والرد الإداري',
                      icon: Icons.report_problem_rounded,
                      color: const Color(0xFFD97706),
                      isDark: isDark,
                    ),
                  if (user?.canAccessProcurementFeature('team_permissions') == true || user?.isOwner == true)
                    _buildDrawerItem(
                      key: 'team_permissions',
                      title: 'فريق المشتريات والصلاحيات',
                      subtitle: 'توزيع وتعيين مهام فريق الشراء',
                      icon: Icons.admin_panel_settings_rounded,
                      color: const Color(0xFF4F46E5),
                      isDark: isDark,
                    ),
                ],
              ),
            ),

            // Footer Actions
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
              decoration: BoxDecoration(
                color: isDark ? const Color(0xFF1E293B) : const Color(0xFFF8FAFC),
                border: Border(
                  top: BorderSide(
                    color: isDark ? Colors.white12 : const Color(0xFFE2E8F0),
                  ),
                ),
              ),
              child: Column(
                children: [
                  if (workspaceState.hasMultipleWorkspaces)
                    SizedBox(
                      width: double.infinity,
                      child: ElevatedButton(
                        onPressed: () => _switchWorkspace(context, ref),
                        style: ElevatedButton.styleFrom(
                          backgroundColor: const Color(0xFF0D9488),
                          foregroundColor: Colors.white,
                          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 11),
                          shape: RoundedRectangleBorder(
                            borderRadius: BorderRadius.circular(12),
                          ),
                          elevation: 0,
                        ),
                        child: const Row(
                          mainAxisAlignment: MainAxisAlignment.center,
                          children: [
                            Icon(Icons.sync_alt_rounded, size: 18),
                            SizedBox(width: 8),
                            Flexible(
                              child: Text(
                                'تبديل مسار العمل / مساحات العمل 🔄',
                                style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.bold),
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                              ),
                            ),
                          ],
                        ),
                      ),
                    ),
                  if (workspaceState.hasMultipleWorkspaces) const SizedBox(height: 8),
                  SizedBox(
                    width: double.infinity,
                    child: OutlinedButton(
                      onPressed: () => _handleLogout(context, ref),
                      style: OutlinedButton.styleFrom(
                        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
                        side: BorderSide(color: Colors.redAccent.withValues(alpha: 0.5)),
                        shape: RoundedRectangleBorder(
                          borderRadius: BorderRadius.circular(12),
                        ),
                      ),
                      child: const Row(
                        mainAxisAlignment: MainAxisAlignment.center,
                        children: [
                          Icon(Icons.logout_rounded, size: 18, color: Colors.redAccent),
                          SizedBox(width: 8),
                          Flexible(
                            child: Text(
                              'تسجيل الخروج 🚪',
                              style: TextStyle(
                                color: Colors.redAccent,
                                fontSize: 12.5,
                                fontWeight: FontWeight.bold,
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
      padding: const EdgeInsets.only(top: 8, bottom: 4, right: 8, left: 8),
      child: Text(
        title,
        style: TextStyle(
          fontSize: 11,
          fontWeight: FontWeight.bold,
          color: isDark ? Colors.white54 : const Color(0xFF64748B),
          letterSpacing: 0.3,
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
      padding: const EdgeInsets.symmetric(vertical: 2),
      child: Material(
        color: isSelected
            ? color.withValues(alpha: 0.12)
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
                    color: isSelected ? color : color.withValues(alpha: 0.1),
                    borderRadius: BorderRadius.circular(10),
                  ),
                  child: Icon(
                    icon,
                    size: 19,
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
                          fontSize: 13,
                          fontWeight: isSelected ? FontWeight.bold : FontWeight.w600,
                          color: isSelected
                              ? (isDark ? Colors.white : const Color(0xFF0F172A))
                              : (isDark ? Colors.white70 : const Color(0xFF334155)),
                        ),
                      ),
                      const SizedBox(height: 2),
                      Text(
                        subtitle,
                        style: TextStyle(
                          fontSize: 10.5,
                          color: isDark ? Colors.white38 : const Color(0xFF94A3B8),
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
