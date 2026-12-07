import 'package:flutter/material.dart';

import '../../../core/constants/app_colors.dart';
import '../../../data/models/notification_model.dart';

class NotificationSheet extends StatefulWidget {
  final List<InAppNotificationModel> notifications;
  final ValueChanged<InAppNotificationModel>? onNotificationTap;
  final ValueChanged<String>? onNotificationDelete;
  final VoidCallback? onMarkAllRead;
  final VoidCallback? onClearAll;

  const NotificationSheet({
    super.key,
    required this.notifications,
    this.onNotificationTap,
    this.onNotificationDelete,
    this.onMarkAllRead,
    this.onClearAll,
  });

  @override
  State<NotificationSheet> createState() => _NotificationSheetState();
}

class _NotificationSheetState extends State<NotificationSheet> {
  String filter = 'all'; // 'all' | 'unread' | 'decisions'

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;

    final filteredList = widget.notifications.where((n) {
      if (filter == 'unread') return !n.isRead;
      if (filter == 'decisions') {
        return n.type == NotificationType.penalty ||
            n.type == NotificationType.salary ||
            n.id.startsWith('ann_') ||
            n.id.startsWith('srv_');
      }
      return true;
    }).toList();

    final unreadCount = widget.notifications.where((n) => !n.isRead).length;

    return Container(
      height: MediaQuery.of(context).size.height * 0.82,
      decoration: BoxDecoration(
        color: Theme.of(context).cardTheme.color ??
            (isDark ? AppColors.darkSurface : Colors.white),
        borderRadius: const BorderRadius.vertical(top: Radius.circular(28)),
      ),
      child: Column(
        children: [
          // مقبض النافذة
          Center(
            child: Container(
              margin: const EdgeInsets.only(top: 10, bottom: 6),
              width: 44,
              height: 4,
              decoration: BoxDecoration(
                color: isDark ? Colors.white24 : Colors.grey.shade300,
                borderRadius: BorderRadius.circular(2),
              ),
            ),
          ),

          // رأس الإشعارات
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 12),
            child: Row(
              children: [
                Expanded(
                  child: Row(
                    children: [
                      Container(
                        padding: const EdgeInsets.all(8),
                        decoration: BoxDecoration(
                          color: AppColors.primary.withValues(alpha: 0.12),
                          borderRadius: BorderRadius.circular(12),
                        ),
                        child: const Icon(
                          Icons.notifications_active_rounded,
                          color: AppColors.primary,
                          size: 20,
                        ),
                      ),
                      const SizedBox(width: 10),
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              'مركز الإشعارات والتنبيهات',
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: TextStyle(
                                fontWeight: FontWeight.bold,
                                fontSize: 15,
                                color: isDark ? Colors.white : const Color(0xFF0F172A),
                              ),
                            ),
                            if (unreadCount > 0)
                              Text(
                                '$unreadCount إشعار جديد غير مقروء',
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: const TextStyle(
                                  fontSize: 11,
                                  color: AppColors.primary,
                                  fontWeight: FontWeight.w600,
                                ),
                              ),
                          ],
                        ),
                      ),
                    ],
                  ),
                ),
                Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    if (unreadCount > 0 && widget.onMarkAllRead != null)
                      TextButton.icon(
                        onPressed: widget.onMarkAllRead,
                        icon: const Icon(Icons.done_all_rounded, size: 15),
                        label: const Text(
                          'قراءة الكل',
                          style: TextStyle(fontSize: 11.5, fontWeight: FontWeight.bold),
                        ),
                        style: TextButton.styleFrom(
                          padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 4),
                        ),
                      ),
                    if (widget.notifications.isNotEmpty && widget.onClearAll != null)
                      IconButton(
                        tooltip: 'مسح جميع الإشعارات',
                        onPressed: () => confirmClearAll(context),
                        icon: Icon(
                          Icons.delete_sweep_outlined,
                          size: 20,
                          color: isDark ? Colors.grey.shade400 : const Color(0xFF64748B),
                        ),
                      ),
                  ],
                ),
              ],
            ),
          ),

          // شرائح التصفية (Filters)
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 4),
            child: SingleChildScrollView(
              scrollDirection: Axis.horizontal,
              child: Row(
                children: [
                  buildFilterChip('الكل (${widget.notifications.length})', 'all', isDark),
                  const SizedBox(width: 8),
                  buildFilterChip('غير مقروءة ($unreadCount)', 'unread', isDark),
                  const SizedBox(width: 8),
                  buildFilterChip('قرارات هامة', 'decisions', isDark),
                ],
              ),
            ),
          ),

          const SizedBox(height: 6),
          Divider(
            height: 1,
            color: isDark ? AppColors.darkBorder : const Color(0xFFE2E8F0),
          ),

          // قائمة الإشعارات
          Expanded(
            child: filteredList.isEmpty
                ? Center(
                    child: Column(
                      mainAxisAlignment: MainAxisAlignment.center,
                      children: [
                        Icon(
                          Icons.mark_email_read_outlined,
                          size: 52,
                          color: isDark ? Colors.white24 : Colors.grey.shade300,
                        ),
                        const SizedBox(height: 12),
                        Text(
                          filter == 'unread'
                              ? 'رائع! لا توجد إشعارات غير مقروءة'
                              : 'لا توجد إشعارات في هذا القسم حالياً',
                          style: TextStyle(
                            color: isDark ? Colors.grey : const Color(0xFF64748B),
                            fontSize: 13,
                          ),
                        ),
                      ],
                    ),
                  )
                : ListView.separated(
                    padding: const EdgeInsets.all(12),
                    itemCount: filteredList.length,
                    separatorBuilder: (_, _) => const SizedBox(height: 8),
                    itemBuilder: (context, index) {
                      final n = filteredList[index];
                      return Dismissible(
                        key: Key(n.id),
                        direction: DismissDirection.endToStart,
                        background: Container(
                          alignment: Alignment.centerLeft,
                          padding: const EdgeInsets.only(left: 20),
                          decoration: BoxDecoration(
                            color: AppColors.danger.withValues(alpha: 0.85),
                            borderRadius: BorderRadius.circular(16),
                          ),
                          child: const Row(
                            children: [
                              Icon(Icons.delete_outline_rounded, color: Colors.white, size: 22),
                              SizedBox(width: 8),
                              Text(
                                'حذف',
                                style: TextStyle(
                                  color: Colors.white,
                                  fontWeight: FontWeight.bold,
                                  fontSize: 12,
                                ),
                              ),
                            ],
                          ),
                        ),
                        onDismissed: (_) {
                          widget.onNotificationDelete?.call(n.id);
                        },
                        child: Material(
                          color: Colors.transparent,
                          child: InkWell(
                            borderRadius: BorderRadius.circular(16),
                            onTap: () => widget.onNotificationTap?.call(n),
                            child: Container(
                              padding: const EdgeInsets.all(12),
                              decoration: BoxDecoration(
                                color: n.isRead
                                    ? Colors.transparent
                                    : AppColors.primary.withValues(
                                        alpha: isDark ? 0.08 : 0.05,
                                      ),
                                borderRadius: BorderRadius.circular(16),
                                border: Border.all(
                                  color: n.isRead
                                      ? (isDark
                                          ? AppColors.darkBorder
                                          : const Color(0xFFE2E8F0))
                                      : AppColors.primary.withValues(alpha: 0.3),
                                  width: 1.1,
                                ),
                              ),
                              child: Row(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Container(
                                    padding: const EdgeInsets.all(8),
                                    decoration: BoxDecoration(
                                      color: _getColorForType(n.type)
                                          .withValues(alpha: 0.15),
                                      shape: BoxShape.circle,
                                    ),
                                    child: Icon(
                                      _getIconForType(n.type),
                                      color: _getColorForType(n.type),
                                      size: 18,
                                    ),
                                  ),
                                  const SizedBox(width: 12),
                                  Expanded(
                                    child: Column(
                                      crossAxisAlignment: CrossAxisAlignment.start,
                                      children: [
                                        Row(
                                          children: [
                                            Expanded(
                                              child: Text(
                                                n.title,
                                                style: TextStyle(
                                                  fontWeight: n.isRead
                                                      ? FontWeight.w600
                                                      : FontWeight.bold,
                                                  fontSize: 13,
                                                  color: isDark
                                                      ? Colors.white
                                                      : const Color(0xFF0F172A),
                                                ),
                                              ),
                                            ),
                                            if (!n.isRead)
                                              Container(
                                                width: 7,
                                                height: 7,
                                                decoration: const BoxDecoration(
                                                  color: AppColors.primary,
                                                  shape: BoxShape.circle,
                                                ),
                                              ),
                                          ],
                                        ),
                                        const SizedBox(height: 4),
                                        Text(
                                          n.body,
                                          style: TextStyle(
                                            fontSize: 11.5,
                                            color: isDark
                                                ? Colors.grey.shade400
                                                : const Color(0xFF64748B),
                                          ),
                                        ),
                                        const SizedBox(height: 6),
                                        Text(
                                          _formatTimestamp(n.timestamp),
                                          style: TextStyle(
                                            fontSize: 10,
                                            color: isDark
                                                ? Colors.white30
                                                : const Color(0xFF94A3B8),
                                          ),
                                        ),
                                      ],
                                    ),
                                  ),
                                  // زر حذف الإشعار الفردي
                                  IconButton(
                                    icon: Icon(
                                      Icons.close_rounded,
                                      size: 16,
                                      color: isDark
                                          ? Colors.white38
                                          : Colors.grey.shade400,
                                    ),
                                    tooltip: 'حذف الإشعار',
                                    onPressed: () {
                                      widget.onNotificationDelete?.call(n.id);
                                    },
                                  ),
                                  if (n.targetTab != null) ...[
                                    Icon(
                                      Icons.arrow_forward_ios_rounded,
                                      size: 12,
                                      color: isDark
                                          ? Colors.white38
                                          : Colors.grey.shade400,
                                    ),
                                  ],
                                ],
                              ),
                            ),
                          ),
                        ),
                      );
                    },
                  ),
          ),
        ],
      ),
    );
  }

  Widget buildFilterChip(String label, String key, bool isDark) {
    final isSelected = filter == key;
    return GestureDetector(
      onTap: () => setState(() => filter = key),
      child: AnimatedContainer(
        duration: const Duration(milliseconds: 200),
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
        decoration: BoxDecoration(
          color: isSelected
              ? AppColors.primary
              : (isDark ? AppColors.darkSurface : const Color(0xFFF1F5F9)),
          borderRadius: BorderRadius.circular(12),
          border: Border.all(
            color: isSelected
                ? AppColors.primary
                : (isDark ? AppColors.darkBorder : const Color(0xFFE2E8F0)),
          ),
        ),
        child: Text(
          label,
          style: TextStyle(
            fontSize: 11.5,
            fontWeight: isSelected ? FontWeight.bold : FontWeight.normal,
            color: isSelected
                ? Colors.white
                : (isDark ? Colors.grey.shade300 : const Color(0xFF475569)),
          ),
        ),
      ),
    );
  }

  void confirmClearAll(BuildContext context) {
    showDialog(
      context: context,
      builder: (ctx) => AlertDialog(
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(20)),
        title: const Row(
          children: [
            Icon(Icons.delete_sweep_rounded, color: AppColors.danger, size: 22),
            SizedBox(width: 8),
            Text('مسح جميع الإشعارات', style: TextStyle(fontSize: 16, fontWeight: FontWeight.bold)),
          ],
        ),
        content: const Text('هل أنت متأكد من مسح جميع الإشعارات نهائياً؟ لا يمكن التراجع عن هذا الإجراء.'),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx),
            child: const Text('إلغاء'),
          ),
          ElevatedButton(
            onPressed: () {
              Navigator.pop(ctx);
              widget.onClearAll?.call();
            },
            style: ElevatedButton.styleFrom(
              backgroundColor: AppColors.danger,
              foregroundColor: Colors.white,
              shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
            ),
            child: const Text('مسح الكل'),
          ),
        ],
      ),
    );
  }

  String _formatTimestamp(DateTime dt) {
    final now = DateTime.now();
    final diff = now.difference(dt);
    if (diff.inMinutes < 1) return 'الآن';
    if (diff.inMinutes < 60) return 'منذ ${diff.inMinutes} دقيقة';
    if (diff.inHours < 24) return 'منذ ${diff.inHours} ساعة';
    if (diff.inDays < 7) return 'منذ ${diff.inDays} يوم';
    return '${dt.year}-${dt.month.toString().padLeft(2, '0')}-${dt.day.toString().padLeft(2, '0')}';
  }

  Color _getColorForType(NotificationType type) {
    switch (type) {
      case NotificationType.approval:
        return AppColors.primary;
      case NotificationType.shift:
        return AppColors.accentCyan;
      case NotificationType.salary:
        return AppColors.warning;
      case NotificationType.penalty:
        return AppColors.danger;
      case NotificationType.general:
        return AppColors.eveningShift;
    }
  }

  IconData _getIconForType(NotificationType type) {
    switch (type) {
      case NotificationType.approval:
        return Icons.check_circle_rounded;
      case NotificationType.shift:
        return Icons.calendar_month_rounded;
      case NotificationType.salary:
        return Icons.payments_rounded;
      case NotificationType.penalty:
        return Icons.warning_rounded;
      case NotificationType.general:
        return Icons.notifications_rounded;
    }
  }
}
