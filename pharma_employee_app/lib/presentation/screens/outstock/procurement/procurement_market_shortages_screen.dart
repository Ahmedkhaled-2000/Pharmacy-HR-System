import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../../core/constants/app_colors.dart';
import '../../../providers/auth_provider.dart';
import '../../../providers/outstock/outstock_workspace_provider.dart';
import '../../../providers/outstock/procurement_orders_provider.dart';
import '../../../../data/models/outstock/outstock_order_model.dart';

class ProcurementMarketShortagesScreen extends ConsumerStatefulWidget {
  const ProcurementMarketShortagesScreen({super.key});

  @override
  ConsumerState<ProcurementMarketShortagesScreen> createState() =>
      _ProcurementMarketShortagesScreenState();
}

class _ProcurementMarketShortagesScreenState
    extends ConsumerState<ProcurementMarketShortagesScreen> {
  bool _isLoading = true;
  List<Map<String, dynamic>> _shortages = [];
  String _searchQuery = '';

  @override
  void initState() {
    super.initState();
    _loadShortages();
  }

  Future<void> _loadShortages() async {
    setState(() => _isLoading = true);
    final ws = ref.read(outstockWorkspaceProvider).currentWorkspace;
    final user = ref.read(authProvider).user;
    final isCosmeticsScope =
        ws?.categoryScope == 'cosmetics' || (user?.isCosmeticsOfficer ?? false);
    final repo = ref.read(procurementRepositoryProvider);
    final items = await repo.getUnavailableItems(
      categoryScope: isCosmeticsScope ? 'cosmetics' : null,
    );
    if (mounted) {
      setState(() {
        _shortages = items;
        _isLoading = false;
      });
    }
  }

  Future<void> _notifyRestockedDialog(String medName) async {
    final notesController = TextEditingController();
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(18)),
        title: Row(
          children: [
            const Icon(
              Icons.published_with_changes_rounded,
              color: Color(0xFF10B981),
              size: 22,
            ),
            const SizedBox(width: 8),
            Expanded(
              child: Text(
                'إعادة توافر: $medName',
                style: const TextStyle(
                  fontSize: 15,
                  fontWeight: FontWeight.bold,
                ),
              ),
            ),
          ],
        ),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Text(
              'سيتم بث إشعار فوري لكافة الفروع والصيادلة يفيد بتوافر هذا الصنف الشحيح بالسوق.',
              style: TextStyle(fontSize: 12, height: 1.4),
            ),
            const SizedBox(height: 12),
            TextField(
              controller: notesController,
              decoration: const InputDecoration(
                labelText: 'ملاحظات المشتريات / اسم المورد والكمية',
                border: OutlineInputBorder(),
              ),
            ),
          ],
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx, false),
            child: const Text('إلغاء', style: TextStyle(color: Colors.grey)),
          ),
          ElevatedButton(
            onPressed: () => Navigator.pop(ctx, true),
            style: ElevatedButton.styleFrom(
              backgroundColor: const Color(0xFF10B981),
              foregroundColor: Colors.white,
            ),
            child: const Text('بث الإشعار للفروع 📢'),
          ),
        ],
      ),
    );

    if (confirmed == true) {
      final repo = ref.read(procurementRepositoryProvider);
      final ok = await repo.notifyRestocked(
        medicationName: medName,
        notes: notesController.text.trim(),
      );
      if (mounted) {
        if (ok) {
          ScaffoldMessenger.of(context).showSnackBar(
            const SnackBar(
              content: Text('✅ تم بث إشعار توفر الصنف لجميع الفروع بنجاح'),
              backgroundColor: Color(0xFF10B981),
            ),
          );
          _loadShortages();
        } else {
          ScaffoldMessenger.of(context).showSnackBar(
            const SnackBar(content: Text('⚠️ تعذر إرسال الإشعار')),
          );
        }
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final ws = ref.watch(outstockWorkspaceProvider).currentWorkspace;
    final user = ref.watch(authProvider).user;
    final isCosmeticsScope =
        ws?.categoryScope == 'cosmetics' || (user?.isCosmeticsOfficer ?? false);
    final canViewSupplies = user?.canViewMedicalSupplies ?? false;
    final canViewPaper = user?.canViewPaperwork ?? false;

    final filtered = _shortages.where((it) {
      final itemCat = OutstockItemCategory.fromString(
        it['item_type']?.toString(),
      );
      if (isCosmeticsScope && itemCat != OutstockItemCategory.cosmetics) {
        return false;
      }
      if (!isCosmeticsScope &&
          !canViewSupplies &&
          itemCat == OutstockItemCategory.medicalSupplies) {
        return false;
      }
      if (!isCosmeticsScope &&
          !canViewPaper &&
          itemCat == OutstockItemCategory.paperwork) {
        return false;
      }
      if (_searchQuery.trim().isEmpty) return true;
      final q = _searchQuery.trim().toLowerCase();
      final name = it['medication_name']?.toString().toLowerCase() ?? '';
      final branch = it['branch_name']?.toString().toLowerCase() ?? '';
      return name.contains(q) || branch.contains(q);
    }).toList();

    return Scaffold(
      backgroundColor: isDark
          ? const Color(0xFF0F172A)
          : const Color(0xFFF8FAFC),
      appBar: AppBar(
        title: Text(
          isCosmeticsScope
              ? 'مستحضرات غير متوفرة بالسوق 💄'
              : 'أصناف غير متوفرة بالسوق (نواقص)',
          style: const TextStyle(fontSize: 16, fontWeight: FontWeight.bold),
        ),
        actions: [
          IconButton(
            icon: const Icon(Icons.refresh_rounded),
            onPressed: _loadShortages,
          ),
        ],
      ),
      body: Column(
        children: [
          Padding(
            padding: const EdgeInsets.all(12),
            child: TextField(
              decoration: InputDecoration(
                hintText: 'بحث في الأصناف غير المتوفرة...',
                prefixIcon: const Icon(Icons.search_rounded, size: 20),
                contentPadding: const EdgeInsets.symmetric(vertical: 8),
                border: OutlineInputBorder(
                  borderRadius: BorderRadius.circular(12),
                ),
                filled: true,
                fillColor: isDark ? const Color(0xFF1E293B) : Colors.white,
              ),
              onChanged: (val) => setState(() => _searchQuery = val),
            ),
          ),
          Expanded(
            child: _isLoading
                ? const Center(
                    child: CircularProgressIndicator(color: AppColors.primary),
                  )
                : filtered.isEmpty
                ? Center(
                    child: Text(
                      'لا توجد أصناف مسجلة كنواقص سوق حالياً 🎉',
                      style: TextStyle(
                        color: isDark
                            ? Colors.white60
                            : const Color(0xFF64748B),
                      ),
                    ),
                  )
                : ListView.separated(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 14,
                      vertical: 8,
                    ),
                    itemCount: filtered.length,
                    separatorBuilder: (_, _) => const SizedBox(height: 10),
                    itemBuilder: (context, index) {
                      final item = filtered[index];
                      final medName =
                          item['medication_name']?.toString() ?? 'دواء';
                      final qty =
                          (item['total_wanted_qty'] ?? item['quantity'] ?? '1')
                              .toString();
                      final branchName =
                          item['branch_name']?.toString() ?? 'الفرع';
                      final reason =
                          (item['notes'] ?? item['reason'] ?? 'عجز سوقي عام')
                              .toString();
                      final date = item['created_at']?.toString() ?? '';
                      final itemCat = OutstockItemCategory.fromString(
                        item['item_type']?.toString(),
                      );
                      final badgeText =
                          itemCat == OutstockItemCategory.cosmetics
                          ? '💄 مستحضر'
                          : (itemCat == OutstockItemCategory.medicalSupplies
                                ? '🩺 مستلزمات طبية'
                                : (itemCat == OutstockItemCategory.paperwork
                                      ? '📄 ورقيات'
                                      : '💊 دوائي'));
                      final badgeColor =
                          itemCat == OutstockItemCategory.cosmetics
                          ? const Color(0xFFDB2777)
                          : (itemCat == OutstockItemCategory.medicalSupplies
                                ? const Color(0xFF0284C7)
                                : (itemCat == OutstockItemCategory.paperwork
                                      ? const Color(0xFFD97706)
                                      : const Color(0xFF059669)));

                      return Container(
                        padding: const EdgeInsets.all(14),
                        decoration: BoxDecoration(
                          color: isDark
                              ? const Color(0xFF1E293B)
                              : Colors.white,
                          borderRadius: BorderRadius.circular(16),
                          border: Border.all(
                            color: const Color(0xFFE11D48)
                                .withValues(alpha: 0.3),
                          ),
                          boxShadow: [
                            BoxShadow(
                              color: Colors.black.withValues(alpha: 0.03),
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
                                const Text(
                                  '🔴',
                                  style: TextStyle(fontSize: 16),
                                ),
                                const SizedBox(width: 8),
                                Expanded(
                                  child: Wrap(
                                    spacing: 6,
                                    runSpacing: 4,
                                    crossAxisAlignment:
                                        WrapCrossAlignment.center,
                                    children: [
                                      Text(
                                        medName,
                                        style: const TextStyle(
                                          fontWeight: FontWeight.bold,
                                          fontSize: 14,
                                        ),
                                      ),
                                      Container(
                                        padding: const EdgeInsets.symmetric(
                                          horizontal: 7,
                                          vertical: 2,
                                        ),
                                        decoration: BoxDecoration(
                                          color: badgeColor.withValues(
                                            alpha: 0.12,
                                          ),
                                          borderRadius: BorderRadius.circular(
                                            6,
                                          ),
                                          border: Border.all(
                                            color: badgeColor.withValues(
                                              alpha: 0.35,
                                            ),
                                          ),
                                        ),
                                        child: Text(
                                          badgeText,
                                          style: TextStyle(
                                            color: badgeColor,
                                            fontSize: 10.5,
                                            fontWeight: FontWeight.bold,
                                          ),
                                        ),
                                      ),
                                    ],
                                  ),
                                ),
                                Container(
                                  padding: const EdgeInsets.symmetric(
                                    horizontal: 8,
                                    vertical: 3,
                                  ),
                                  decoration: BoxDecoration(
                                    color: Colors.red.withValues(alpha: 0.1),
                                    borderRadius: BorderRadius.circular(8),
                                  ),
                                  child: Text(
                                    '$qty علبة مطلوبة',
                                    style: const TextStyle(
                                      color: Colors.red,
                                      fontSize: 11,
                                      fontWeight: FontWeight.bold,
                                    ),
                                  ),
                                ),
                              ],
                            ),
                            const SizedBox(height: 8),
                            Row(
                              children: [
                                const Icon(
                                  Icons.storefront_rounded,
                                  size: 14,
                                  color: Colors.grey,
                                ),
                                const SizedBox(width: 4),
                                Text(
                                  branchName,
                                  style: TextStyle(
                                    fontSize: 12,
                                    color: isDark
                                        ? Colors.white70
                                        : const Color(0xFF475569),
                                  ),
                                ),
                                const Spacer(),
                                Text(
                                  date.length > 10
                                      ? date.substring(0, 10)
                                      : date,
                                  style: const TextStyle(
                                    fontSize: 11,
                                    color: Colors.grey,
                                  ),
                                ),
                              ],
                            ),
                            const SizedBox(height: 6),
                            Text(
                              'سبب العجز: $reason',
                              style: TextStyle(
                                fontSize: 11.5,
                                color: isDark
                                    ? Colors.white54
                                    : const Color(0xFF64748B),
                              ),
                            ),
                            const SizedBox(height: 10),
                            SizedBox(
                              width: double.infinity,
                              child: ElevatedButton.icon(
                                onPressed: () =>
                                    _notifyRestockedDialog(medName),
                                style: ElevatedButton.styleFrom(
                                  backgroundColor: const Color(0xFF10B981),
                                  foregroundColor: Colors.white,
                                  padding: const EdgeInsets.symmetric(
                                    vertical: 8,
                                  ),
                                  shape: RoundedRectangleBorder(
                                    borderRadius: BorderRadius.circular(10),
                                  ),
                                ),
                                icon: const Icon(
                                  Icons.published_with_changes_rounded,
                                  size: 16,
                                ),
                                label: const Text(
                                  'إبلاغ الفروع بتوفر الصنف الآن 📢',
                                  style: TextStyle(
                                    fontSize: 12,
                                    fontWeight: FontWeight.bold,
                                  ),
                                ),
                              ),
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
}
