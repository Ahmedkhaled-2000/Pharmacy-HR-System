import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:pharma_employee_app/core/constants/app_colors.dart';
import 'package:pharma_employee_app/data/models/outstock/outstock_order_model.dart';
import 'package:pharma_employee_app/presentation/providers/auth_provider.dart';
import 'package:pharma_employee_app/presentation/providers/outstock/outstock_workspace_provider.dart';
import 'package:pharma_employee_app/presentation/providers/outstock/procurement_orders_provider.dart';
import 'package:pharma_employee_app/presentation/screens/workspace/workspace_selection_screen.dart';
import 'package:pharma_employee_app/presentation/widgets/navigation/procurement_navigation_drawer.dart';
import 'package:pharma_employee_app/presentation/widgets/update_download_top_bar.dart';

import 'procurement_archive_screen.dart';
import 'procurement_branch_complaints_screen.dart';
import 'procurement_item_decision_sheet.dart';
import 'procurement_market_shortages_screen.dart';
import 'procurement_suppliers_screen.dart';
import 'procurement_whatsapp_screen.dart';

class ProcurementManagerHubScreen extends ConsumerStatefulWidget {
  const ProcurementManagerHubScreen({super.key});

  @override
  ConsumerState<ProcurementManagerHubScreen> createState() =>
      _ProcurementManagerHubScreenState();
}

class _ProcurementManagerHubScreenState
    extends ConsumerState<ProcurementManagerHubScreen> {
  final _searchController = TextEditingController();
  final Set<String> _selectedItemIds = {};
  String _activeSection = 'demands';

  @override
  void dispose() {
    _searchController.dispose();
    super.dispose();
  }

  void _handleSectionSelected(String sectionKey) {
    Navigator.of(context).pop(); // Close drawer
    setState(() => _activeSection = sectionKey);

    switch (sectionKey) {
      case 'demands':
        // Stay on demands view
        break;
      case 'shortages':
        Navigator.of(context).push(
          MaterialPageRoute(
            builder: (_) => const ProcurementMarketShortagesScreen(),
          ),
        );
        break;
      case 'whatsapp':
        Navigator.of(context).push(
          MaterialPageRoute(builder: (_) => const ProcurementWhatsAppScreen()),
        );
        break;
      case 'complaints':
        Navigator.of(context).push(
          MaterialPageRoute(
            builder: (_) => const ProcurementBranchComplaintsScreen(),
          ),
        );
        break;
      case 'suppliers':
        Navigator.of(context).push(
          MaterialPageRoute(builder: (_) => const ProcurementSuppliersScreen()),
        );
        break;
      case 'archive':
        Navigator.of(context).push(
          MaterialPageRoute(builder: (_) => const ProcurementArchiveScreen()),
        );
        break;
      default:
        ScaffoldMessenger.of(
          context,
        ).showSnackBar(SnackBar(content: Text('الانتقال لقسم: $sectionKey')));
        break;
    }
  }

  void _openDecisionSheet({
    required String branchId,
    required String branchName,
    required String medicationName,
    required int requestedQuantity,
    String unitType = 'علبة',
    List<String> itemIds = const [],
  }) {
    showModalBottomSheet(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.transparent,
      builder: (_) => Padding(
        padding: EdgeInsets.only(
          bottom: MediaQuery.of(context).viewInsets.bottom,
        ),
        child: FractionallySizedBox(
          heightFactor: 0.85,
          child: ProcurementItemDecisionSheet(
            branchId: branchId,
            branchName: branchName,
            medicationName: medicationName,
            requestedQuantity: requestedQuantity,
            unitType: unitType,
            itemIds: itemIds,
          ),
        ),
      ),
    );
  }

  void _openWorkspaceSwitcher() {
    Navigator.of(context).push(
      MaterialPageRoute(
        builder: (_) => const WorkspaceSelectionScreen(isStandaloneModal: true),
      ),
    );
  }

  /// حوار تعديل الكمية المعتمدة
  Future<void> _showEditQuantityDialog(
    OutstockOrderModel ord,
    OutstockOrderItemModel it,
  ) async {
    final qtyController = TextEditingController(text: it.quantity.toString());
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
        title: Row(
          children: [
            const Icon(
              Icons.edit_note_rounded,
              color: AppColors.primary,
              size: 22,
            ),
            const SizedBox(width: 8),
            Expanded(
              child: Text(
                'تعديل كمية ${it.medicationName}',
                style: const TextStyle(fontSize: 14, fontWeight: FontWeight.bold),
              ),
            ),
          ],
        ),
        content: TextField(
          controller: qtyController,
          keyboardType: TextInputType.number,
          decoration: InputDecoration(
            labelText: 'الكمية الجديدة بالعلبة',
            border: OutlineInputBorder(borderRadius: BorderRadius.circular(12)),
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx, false),
            child: const Text('إلغاء'),
          ),
          ElevatedButton(
            onPressed: () => Navigator.pop(ctx, true),
            style: ElevatedButton.styleFrom(
              backgroundColor: AppColors.primary,
              foregroundColor: Colors.white,
            ),
            child: const Text('حفظ الكمية'),
          ),
        ],
      ),
    );

    if (confirmed == true) {
      final newQty = int.tryParse(qtyController.text.trim()) ?? it.quantity;
      await ref
          .read(procurementOrdersProvider.notifier)
          .takeItemAction(
            branchId: ord.branchId,
            medicationName: it.medicationName,
            action: 'in_preparation',
            modifiedQuantity: newQty,
            itemIds: [it.id],
          );
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text('✅ تم تعديل الكمية إلى $newQty علبة بنجاح'),
            backgroundColor: Colors.green,
          ),
        );
      }
    }
  }

  /// حوار اقتراح وتحديد البدائل الدوائية
  Future<void> _showSubstitutesDialog(
    OutstockOrderModel ord,
    OutstockOrderItemModel it,
  ) async {
    final subController = TextEditingController();
    final priceController = TextEditingController();
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
        title: const Row(
          children: [
            Icon(
              Icons.published_with_changes_rounded,
              color: Color(0xFF0D9488),
              size: 22,
            ),
            SizedBox(width: 8),
            Text(
              'اقتراح بديل علاجي معتمد',
              style: TextStyle(fontSize: 14, fontWeight: FontWeight.bold),
            ),
          ],
        ),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(
              'الدواء المطلوب: ${it.medicationName}',
              style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 13),
            ),
            const SizedBox(height: 12),
            TextField(
              controller: subController,
              decoration: InputDecoration(
                labelText: 'اسم الدواء البديل *',
                hintText: 'مثال: كونكور 5 مجم بديل بيسولوك',
                border: OutlineInputBorder(
                  borderRadius: BorderRadius.circular(12),
                ),
              ),
            ),
            const SizedBox(height: 10),
            TextField(
              controller: priceController,
              keyboardType: TextInputType.number,
              decoration: InputDecoration(
                labelText: 'سعر البديل التقديري (ج.م)',
                border: OutlineInputBorder(
                  borderRadius: BorderRadius.circular(12),
                ),
              ),
            ),
          ],
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx, false),
            child: const Text('إلغاء'),
          ),
          ElevatedButton(
            onPressed: () => Navigator.pop(ctx, true),
            style: ElevatedButton.styleFrom(
              backgroundColor: const Color(0xFF0D9488),
              foregroundColor: Colors.white,
            ),
            child: const Text('اعتماد وإرسال البديل'),
          ),
        ],
      ),
    );

    if (confirmed == true && subController.text.trim().isNotEmpty) {
      final subName = subController.text.trim();
      final subPrice = double.tryParse(priceController.text.trim()) ?? 0.0;
      await ref
          .read(procurementOrdersProvider.notifier)
          .takeItemAction(
            branchId: ord.branchId,
            medicationName: it.medicationName,
            action: 'unavailable',
            notes: 'تم اقتراح بديل: $subName',
            itemIds: [it.id],
            substitutes: [
              {'name': subName, 'price': subPrice},
            ],
          );
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text('✅ تم إرسال البديل ($subName) للفرع والعميل'),
            backgroundColor: Colors.teal,
          ),
        );
      }
    }
  }

  /// تنفيذ قرار جماعي على البنود المحددة
  Future<void> _executeBatchDecision(String action) async {
    if (_selectedItemIds.isEmpty) return;

    final actionLabel = action == 'available'
        ? 'متوفر بالكامل 🟢'
        : (action == 'in_preparation'
              ? 'قيد التجهيز والتوريد 🟡'
              : 'عجز سوقي / غير متوفر 🔴');

    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
        title: Row(
          children: [
            const Icon(Icons.flash_on_rounded, color: Colors.amber, size: 22),
            const SizedBox(width: 8),
            const Text(
              'تأكيد القرار الجماعي',
              style: TextStyle(fontWeight: FontWeight.bold, fontSize: 15),
            ),
          ],
        ),
        content: Text(
          'هل تريد تطبيق قرار [$actionLabel] على (${_selectedItemIds.length}) صنف تم تحديدهم دفعة واحدة؟',
          style: const TextStyle(fontSize: 13, height: 1.4),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx, false),
            child: const Text('إلغاء'),
          ),
          ElevatedButton(
            onPressed: () => Navigator.pop(ctx, true),
            style: ElevatedButton.styleFrom(
              backgroundColor: AppColors.primary,
              foregroundColor: Colors.white,
            ),
            child: const Text('تأكيد التنفيذ'),
          ),
        ],
      ),
    );

    if (confirmed == true) {
      final ids = _selectedItemIds.toList();
      final success = await ref
          .read(procurementOrdersProvider.notifier)
          .takeBatchActions(
            branchId: 'all',
            actions: ids.map((id) => {'itemId': id, 'action': action}).toList(),
          );

      if (mounted) {
        setState(() => _selectedItemIds.clear());
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(
              success
                  ? '✅ تم تنفيذ القرار الجماعي بنجاح'
                  : '⚠️ تم إرسال بعض القرارات، يُرجى التحديث',
            ),
            backgroundColor: success ? Colors.green : Colors.orange,
          ),
        );
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final authState = ref.watch(authProvider);
    final user = authState.user;
    final procState = ref.watch(procurementOrdersProvider);
    final ws = ref.watch(outstockWorkspaceProvider).currentWorkspace;
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final isCosmeticsScope = ws?.categoryScope == 'cosmetics';

    return Scaffold(
      backgroundColor: isDark
          ? const Color(0xFF0F172A)
          : const Color(0xFFF8FAFC),
      drawer: ProcurementNavigationDrawer(
        activeSection: _activeSection,
        onSectionSelected: _handleSectionSelected,
      ),
      appBar: AppBar(
        backgroundColor: isDark ? const Color(0xFF1E293B) : Colors.white,
        elevation: 0.5,
        title: Row(
          children: [
            Container(
              padding: const EdgeInsets.all(6),
              decoration: BoxDecoration(
                color:
                    (isCosmeticsScope
                            ? const Color(0xFF9333EA)
                            : const Color(0xFFE11D48))
                        .withValues(alpha: 0.12),
                borderRadius: BorderRadius.circular(10),
              ),
              child: Icon(
                isCosmeticsScope
                    ? Icons.spa_rounded
                    : Icons.inventory_2_rounded,
                color: isCosmeticsScope
                    ? const Color(0xFF9333EA)
                    : const Color(0xFFE11D48),
                size: 20,
              ),
            ),
            const SizedBox(width: 10),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    isCosmeticsScope
                        ? 'مسؤول مستحضرات التجميل'
                        : 'إدارة المشتريات المركزية',
                    style: TextStyle(
                      fontSize: 14.5,
                      fontWeight: FontWeight.bold,
                      color: isDark ? Colors.white : const Color(0xFF0F172A),
                    ),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                  ),
                  Text(
                    isCosmeticsScope
                        ? 'قسم العناية والتجميل 💄'
                        : 'كافة الفروع والموزعين 🌐',
                    style: TextStyle(
                      fontSize: 10.5,
                      color: isDark ? Colors.white54 : const Color(0xFF64748B),
                    ),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                  ),
                ],
              ),
            ),
          ],
        ),
        actions: [
          IconButton(
            tooltip: 'تبديل مسار العمل / مساحات العمل',
            icon: Container(
              padding: const EdgeInsets.all(6),
              decoration: BoxDecoration(
                color: AppColors.primary.withValues(alpha: 0.12),
                shape: BoxShape.circle,
              ),
              child: const Icon(
                Icons.swap_horiz_rounded,
                color: AppColors.primary,
                size: 20,
              ),
            ),
            onPressed: _openWorkspaceSwitcher,
          ),
          IconButton(
            tooltip: 'تحديث البيانات',
            icon: const Icon(Icons.refresh_rounded),
            onPressed: () => ref
                .read(procurementOrdersProvider.notifier)
                .loadOrders(forceRefresh: true),
          ),
        ],
      ),
      body: Stack(
        children: [
          Column(
            children: [
              // شريط تقدم التحديث في الخلفية
              const UpdateDownloadTopBar(),

              // 1. نمط العرض (فردي vs مجمع)
              _buildViewModeToggle(procState, isDark),

              // 2. فلاتر التصنيف ودورات الشراء
              if (!isCosmeticsScope)
                _buildCategoryFilter(
                  procState,
                  isDark,
                  canViewSupplies: user?.canViewMedicalSupplies ?? false,
                  canViewPaper: user?.canViewPaperwork ?? false,
                ),
              _buildCyclesFilter(procState, isDark),

              // 3. شريط البحث
              _buildSearchBar(isDark),

              // 4. القائمة الرئيسية
              Expanded(
                child: procState.isLoading
                    ? const Center(child: CircularProgressIndicator())
                    : RefreshIndicator(
                        onRefresh: () => ref
                            .read(procurementOrdersProvider.notifier)
                            .loadOrders(forceRefresh: true),
                        child: procState.viewMode == 'individual'
                            ? _buildIndividualOrdersList(procState, isDark)
                            : _buildAggregatedItemsList(procState, isDark),
                      ),
              ),
            ],
          ),

          // 5. شريط تنفيذ القرارات المجمعة العائم (Floating Batch Action Bar)
          if (_selectedItemIds.isNotEmpty)
            Positioned(
              left: 16,
              right: 16,
              bottom: 20,
              child: Material(
                elevation: 8,
                borderRadius: BorderRadius.circular(18),
                color: isDark ? const Color(0xFF1E293B) : Colors.white,
                child: Container(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 14,
                    vertical: 10,
                  ),
                  decoration: BoxDecoration(
                    borderRadius: BorderRadius.circular(18),
                    border: Border.all(color: AppColors.primary, width: 1.5),
                  ),
                  child: Row(
                    children: [
                      Container(
                        padding: const EdgeInsets.symmetric(
                          horizontal: 8,
                          vertical: 4,
                        ),
                        decoration: BoxDecoration(
                          color: AppColors.primary.withValues(alpha: 0.12),
                          borderRadius: BorderRadius.circular(8),
                        ),
                        child: Text(
                          '${_selectedItemIds.length} محدد',
                          style: const TextStyle(
                            fontWeight: FontWeight.bold,
                            fontSize: 11,
                            color: AppColors.primary,
                          ),
                        ),
                      ),
                      const SizedBox(width: 6),
                      Expanded(
                        child: Row(
                          children: [
                            Expanded(
                              child: ElevatedButton(
                                onPressed: () =>
                                    _executeBatchDecision('available'),
                                style: ElevatedButton.styleFrom(
                                  backgroundColor: Colors.green,
                                  foregroundColor: Colors.white,
                                  padding: const EdgeInsets.symmetric(
                                    horizontal: 4,
                                    vertical: 8,
                                  ),
                                  shape: RoundedRectangleBorder(
                                    borderRadius: BorderRadius.circular(8),
                                  ),
                                ),
                                child: const FittedBox(
                                  fit: BoxFit.scaleDown,
                                  child: Text(
                                    'متوفر 🟢',
                                    style: TextStyle(
                                      fontSize: 10,
                                      fontWeight: FontWeight.bold,
                                    ),
                                  ),
                                ),
                              ),
                            ),
                            const SizedBox(width: 4),
                            Expanded(
                              child: ElevatedButton(
                                onPressed: () =>
                                    _executeBatchDecision('in_preparation'),
                                style: ElevatedButton.styleFrom(
                                  backgroundColor: Colors.indigo,
                                  foregroundColor: Colors.white,
                                  padding: const EdgeInsets.symmetric(
                                    horizontal: 4,
                                    vertical: 8,
                                  ),
                                  shape: RoundedRectangleBorder(
                                    borderRadius: BorderRadius.circular(8),
                                  ),
                                ),
                                child: const FittedBox(
                                  fit: BoxFit.scaleDown,
                                  child: Text(
                                    'تجهيز 🟡',
                                    style: TextStyle(
                                      fontSize: 10,
                                      fontWeight: FontWeight.bold,
                                    ),
                                  ),
                                ),
                              ),
                            ),
                            const SizedBox(width: 4),
                            Expanded(
                              child: ElevatedButton(
                                onPressed: () =>
                                    _executeBatchDecision('unavailable'),
                                style: ElevatedButton.styleFrom(
                                  backgroundColor: Colors.red,
                                  foregroundColor: Colors.white,
                                  padding: const EdgeInsets.symmetric(
                                    horizontal: 4,
                                    vertical: 8,
                                  ),
                                  shape: RoundedRectangleBorder(
                                    borderRadius: BorderRadius.circular(8),
                                  ),
                                ),
                                child: const FittedBox(
                                  fit: BoxFit.scaleDown,
                                  child: Text(
                                    'عجز 🔴',
                                    style: TextStyle(
                                      fontSize: 10,
                                      fontWeight: FontWeight.bold,
                                    ),
                                  ),
                                ),
                              ),
                            ),
                          ],
                        ),
                      ),
                      const SizedBox(width: 4),
                      IconButton(
                        tooltip: 'إلغاء التحديد',
                        padding: EdgeInsets.zero,
                        constraints: const BoxConstraints(
                          minWidth: 32,
                          minHeight: 32,
                        ),
                        icon: const Icon(
                          Icons.close_rounded,
                          size: 18,
                          color: Colors.grey,
                        ),
                        onPressed: () =>
                            setState(() => _selectedItemIds.clear()),
                      ),
                    ],
                  ),
                ),
              ),
            ),
        ],
      ),
    );
  }

  Widget _buildViewModeToggle(ProcurementOrdersState state, bool isDark) {
    return Container(
      margin: const EdgeInsets.fromLTRB(16, 10, 16, 4),
      padding: const EdgeInsets.all(4),
      decoration: BoxDecoration(
        color: isDark ? const Color(0xFF1E293B) : const Color(0xFFE2E8F0),
        borderRadius: BorderRadius.circular(14),
      ),
      child: Row(
        children: [
          Expanded(
            child: InkWell(
              onTap: () => ref
                  .read(procurementOrdersProvider.notifier)
                  .setViewMode('individual'),
              borderRadius: BorderRadius.circular(10),
              child: Container(
                padding: const EdgeInsets.symmetric(vertical: 8),
                decoration: BoxDecoration(
                  color: state.viewMode == 'individual'
                      ? (isDark ? const Color(0xFF0F172A) : Colors.white)
                      : Colors.transparent,
                  borderRadius: BorderRadius.circular(10),
                  boxShadow: state.viewMode == 'individual'
                      ? [
                          BoxShadow(
                            color: Colors.black.withValues(alpha: 0.05),
                            blurRadius: 4,
                          ),
                        ]
                      : null,
                ),
                child: Center(
                  child: Text(
                    'طلبات الفروع الفردية 🏢',
                    style: TextStyle(
                      fontSize: 12,
                      fontWeight: state.viewMode == 'individual'
                          ? FontWeight.bold
                          : FontWeight.normal,
                      color: state.viewMode == 'individual'
                          ? AppColors.primary
                          : null,
                    ),
                  ),
                ),
              ),
            ),
          ),
          Expanded(
            child: InkWell(
              onTap: () => ref
                  .read(procurementOrdersProvider.notifier)
                  .setViewMode('aggregated'),
              borderRadius: BorderRadius.circular(10),
              child: Container(
                padding: const EdgeInsets.symmetric(vertical: 8),
                decoration: BoxDecoration(
                  color: state.viewMode == 'aggregated'
                      ? (isDark ? const Color(0xFF0F172A) : Colors.white)
                      : Colors.transparent,
                  borderRadius: BorderRadius.circular(10),
                  boxShadow: state.viewMode == 'aggregated'
                      ? [
                          BoxShadow(
                            color: Colors.black.withValues(alpha: 0.05),
                            blurRadius: 4,
                          ),
                        ]
                      : null,
                ),
                child: Center(
                  child: Text(
                    'الاحتياج المجمع للأصناف 📊',
                    style: TextStyle(
                      fontSize: 12,
                      fontWeight: state.viewMode == 'aggregated'
                          ? FontWeight.bold
                          : FontWeight.normal,
                      color: state.viewMode == 'aggregated'
                          ? AppColors.primary
                          : null,
                    ),
                  ),
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildCategoryFilter(
    ProcurementOrdersState state,
    bool isDark, {
    bool canViewSupplies = false,
    bool canViewPaper = false,
  }) {
    return SizedBox(
      height: 38,
      child: ListView(
        scrollDirection: Axis.horizontal,
        padding: const EdgeInsets.symmetric(horizontal: 16),
        children: [
          if (canViewSupplies || canViewPaper)
            _buildCatChip(
              'أدوية ومستلزمات وورقيات 💊🩺📄',
              'medication_supplies_paperwork',
              state.categoryFilter,
            ),
          _buildCatChip('أدوية بشرية 💊', 'medication', state.categoryFilter),
          if (canViewSupplies)
            _buildCatChip(
              'مستلزمات طبية 🩺',
              'medical_supplies',
              state.categoryFilter,
            ),
          if (canViewPaper)
            _buildCatChip('ورقيات 📄', 'paperwork', state.categoryFilter),
          _buildCatChip('مستحضرات تجميل 💄', 'cosmetics', state.categoryFilter),
          _buildCatChip('كافة الأقسام 🌐', 'all', state.categoryFilter),
        ],
      ),
    );
  }

  Widget _buildCatChip(String label, String id, String activeId) {
    final isSelected = id == activeId;
    return Padding(
      padding: const EdgeInsets.only(left: 6),
      child: ChoiceChip(
        label: Text(label),
        selected: isSelected,
        selectedColor: AppColors.primary,
        labelStyle: TextStyle(
          fontSize: 11,
          fontWeight: isSelected ? FontWeight.bold : FontWeight.normal,
          color: isSelected ? Colors.white : null,
        ),
        onSelected: (_) =>
            ref.read(procurementOrdersProvider.notifier).setCategoryFilter(id),
      ),
    );
  }

  Widget _buildCyclesFilter(ProcurementOrdersState state, bool isDark) {
    return SizedBox(
      height: 36,
      child: ListView(
        scrollDirection: Axis.horizontal,
        padding: const EdgeInsets.symmetric(horizontal: 16),
        children: [
          _buildCycleChip('كافة المواعيد 🕒', '', state.cutoffTime),
          _buildCycleChip(
            'دورة الصباح ☀️ (حتى 14:00)',
            '14:00',
            state.cutoffTime,
          ),
          _buildCycleChip(
            'دورة المساء 🌙 (حتى 22:00)',
            '22:00',
            state.cutoffTime,
          ),
        ],
      ),
    );
  }

  Widget _buildCycleChip(String label, String time, String activeTime) {
    final isSelected = time == activeTime;
    return Padding(
      padding: const EdgeInsets.only(left: 6),
      child: FilterChip(
        label: Text(label),
        selected: isSelected,
        onSelected: (_) =>
            ref.read(procurementOrdersProvider.notifier).setCutoffTime(time),
        labelStyle: TextStyle(
          fontSize: 10.5,
          fontWeight: isSelected ? FontWeight.bold : FontWeight.normal,
          color: isSelected ? AppColors.primary : null,
        ),
      ),
    );
  }

  Widget _buildSearchBar(bool isDark) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 6, 16, 6),
      child: TextField(
        controller: _searchController,
        decoration: InputDecoration(
          hintText: 'بحث باسم الدواء، الصنف، أو الفرع الطالب...',
          hintStyle: const TextStyle(fontSize: 12),
          prefixIcon: const Icon(Icons.search_rounded, size: 20),
          suffixIcon: _searchController.text.isNotEmpty
              ? IconButton(
                  icon: const Icon(Icons.clear_rounded, size: 18),
                  onPressed: () {
                    _searchController.clear();
                    ref
                        .read(procurementOrdersProvider.notifier)
                        .setSearchQuery('');
                  },
                )
              : null,
          contentPadding: const EdgeInsets.symmetric(vertical: 8),
          border: OutlineInputBorder(borderRadius: BorderRadius.circular(12)),
          filled: true,
          fillColor: isDark ? const Color(0xFF1E293B) : Colors.white,
        ),
        onChanged: (val) =>
            ref.read(procurementOrdersProvider.notifier).setSearchQuery(val),
      ),
    );
  }

  Widget _buildIndividualOrdersList(ProcurementOrdersState state, bool isDark) {
    final orders = state.filteredIndividualOrders;
    if (orders.isEmpty) {
      return Center(
        child: Text(
          'لا توجد طلبات فروع تطابق الفلتر المحدد حالياً',
          style: TextStyle(
            color: isDark ? Colors.white60 : const Color(0xFF64748B),
          ),
        ),
      );
    }

    return ListView.separated(
      padding: const EdgeInsets.fromLTRB(16, 6, 16, 80),
      itemCount: orders.length,
      separatorBuilder: (_, _) => const SizedBox(height: 12),
      itemBuilder: (context, index) {
        final ord = orders[index];
        return _buildIndividualOrderCard(context, ord, isDark);
      },
    );
  }

  Widget _buildIndividualOrderCard(
    BuildContext context,
    OutstockOrderModel ord,
    bool isDark,
  ) {
    return Container(
      decoration: BoxDecoration(
        color: isDark ? const Color(0xFF1E293B) : Colors.white,
        borderRadius: BorderRadius.circular(16),
        border: Border.all(
          color: ord.urgency == OutstockUrgency.critical
              ? Colors.red.withValues(alpha: 0.5)
              : (isDark ? Colors.white12 : const Color(0xFFE2E8F0)),
          width: ord.urgency == OutstockUrgency.critical ? 1.5 : 1.0,
        ),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          // Header
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
            decoration: BoxDecoration(
              color: isDark
                  ? Colors.white.withValues(alpha: 0.03)
                  : const Color(0xFFF8FAFC),
              borderRadius: const BorderRadius.vertical(
                top: Radius.circular(16),
              ),
            ),
            child: Row(
              children: [
                const Icon(
                  Icons.storefront_rounded,
                  size: 16,
                  color: Color(0xFF0284C7),
                ),
                const SizedBox(width: 6),
                Expanded(
                  child: Wrap(
                    spacing: 6,
                    runSpacing: 4,
                    crossAxisAlignment: WrapCrossAlignment.center,
                    children: [
                      Text(
                        ord.branchName,
                        style: const TextStyle(
                          fontWeight: FontWeight.bold,
                          fontSize: 13,
                        ),
                      ),
                      if (ord.urgency != OutstockUrgency.normal)
                        Container(
                          padding: const EdgeInsets.symmetric(
                            horizontal: 6,
                            vertical: 2,
                          ),
                          decoration: BoxDecoration(
                            color: Colors.red.withValues(alpha: 0.15),
                            borderRadius: BorderRadius.circular(6),
                          ),
                          child: Text(
                            ord.urgency.label,
                            style: const TextStyle(
                              fontSize: 10,
                              fontWeight: FontWeight.bold,
                              color: Colors.red,
                            ),
                          ),
                        ),
                    ],
                  ),
                ),
                const SizedBox(width: 6),
                Text(
                  '${ord.elapsedMinutesSinceSent} دقيقة ⏱️',
                  style: TextStyle(
                    fontSize: 11,
                    color: isDark ? Colors.white54 : const Color(0xFF64748B),
                  ),
                ),
              ],
            ),
          ),

          // Items with One-Tap Decision Buttons, Checkboxes, and Tools
          Padding(
            padding: const EdgeInsets.all(12),
            child: Column(
              children: ord.items.map((it) {
                final isChecked = _selectedItemIds.contains(it.id);

                return Container(
                  margin: const EdgeInsets.only(bottom: 8),
                  padding: const EdgeInsets.all(10),
                  decoration: BoxDecoration(
                    color: isDark
                        ? const Color(0xFF0F172A)
                        : const Color(0xFFF8FAFC),
                    borderRadius: BorderRadius.circular(12),
                    border: Border.all(
                      color: isChecked
                          ? AppColors.primary
                          : (isDark ? Colors.white12 : const Color(0xFFE2E8F0)),
                      width: isChecked ? 1.5 : 1.0,
                    ),
                  ),
                  child: Column(
                    children: [
                      Row(
                        children: [
                          // Checkbox for batch actions
                          Checkbox(
                            value: isChecked,
                            activeColor: AppColors.primary,
                            visualDensity: VisualDensity.compact,
                            materialTapTargetSize:
                                MaterialTapTargetSize.shrinkWrap,
                            shape: RoundedRectangleBorder(
                              borderRadius: BorderRadius.circular(4),
                            ),
                            onChanged: (val) {
                              setState(() {
                                if (val == true) {
                                  _selectedItemIds.add(it.id);
                                } else {
                                  _selectedItemIds.remove(it.id);
                                }
                              });
                            },
                          ),
                          Text(
                            it.category == OutstockItemCategory.cosmetics
                                ? '💄'
                                : (it.category ==
                                          OutstockItemCategory.medicalSupplies
                                      ? '🩺'
                                      : (it.category ==
                                                OutstockItemCategory.paperwork
                                            ? '📄'
                                            : '💊')),
                          ),
                          const SizedBox(width: 4),
                          Expanded(
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text(
                                  it.medicationName,
                                  style: const TextStyle(
                                    fontWeight: FontWeight.bold,
                                    fontSize: 13,
                                  ),
                                ),
                                const SizedBox(height: 2),
                                Wrap(
                                  spacing: 8,
                                  runSpacing: 2,
                                  crossAxisAlignment: WrapCrossAlignment.center,
                                  children: [
                                    Text(
                                      'الكمية: ${it.quantity} علبة',
                                      style: const TextStyle(
                                        fontWeight: FontWeight.bold,
                                        fontSize: 11.5,
                                        color: AppColors.primary,
                                      ),
                                    ),
                                    if (ord.customerName.isNotEmpty)
                                      Text(
                                        'طلب عميل: ${ord.customerName} (#${ord.orderNumber})',
                                        style: const TextStyle(
                                          fontSize: 10,
                                          color: Colors.grey,
                                        ),
                                      ),
                                  ],
                                ),
                              ],
                            ),
                          ),
                          // تعديل الكمية
                          IconButton(
                            tooltip: 'تعديل الكمية',
                            padding: EdgeInsets.zero,
                            constraints: const BoxConstraints(
                              minWidth: 32,
                              minHeight: 32,
                            ),
                            icon: const Icon(
                              Icons.edit_outlined,
                              size: 16,
                              color: Colors.blueGrey,
                            ),
                            onPressed: () => _showEditQuantityDialog(ord, it),
                          ),
                          // اقتراح بديل
                          IconButton(
                            tooltip: 'اقتراح بديل معتمد',
                            padding: EdgeInsets.zero,
                            constraints: const BoxConstraints(
                              minWidth: 32,
                              minHeight: 32,
                            ),
                            icon: const Icon(
                              Icons.published_with_changes_rounded,
                              size: 16,
                              color: Color(0xFF0D9488),
                            ),
                            onPressed: () => _showSubstitutesDialog(ord, it),
                          ),
                        ],
                      ),
                      const SizedBox(height: 6),

                      // أزرار اتخاذ القرار الفوري
                      Row(
                        children: [
                          Expanded(
                            child: OutlinedButton(
                              onPressed: () {
                                _openDecisionSheet(
                                  branchId: ord.branchId,
                                  branchName: ord.branchName,
                                  medicationName: it.medicationName,
                                  requestedQuantity: it.quantity,
                                  itemIds: [it.id],
                                );
                              },
                              style: OutlinedButton.styleFrom(
                                foregroundColor: Colors.green,
                                side: const BorderSide(color: Colors.green),
                                padding: const EdgeInsets.symmetric(
                                  horizontal: 4,
                                  vertical: 6,
                                ),
                                shape: RoundedRectangleBorder(
                                  borderRadius: BorderRadius.circular(8),
                                ),
                              ),
                              child: const FittedBox(
                                fit: BoxFit.scaleDown,
                                child: Row(
                                  mainAxisSize: MainAxisSize.min,
                                  children: [
                                    Icon(Icons.check_rounded, size: 14),
                                    SizedBox(width: 3),
                                    Text(
                                      'متوفر 🟢',
                                      style: TextStyle(
                                        fontSize: 11,
                                        fontWeight: FontWeight.bold,
                                      ),
                                    ),
                                  ],
                                ),
                              ),
                            ),
                          ),
                          const SizedBox(width: 4),
                          Expanded(
                            child: OutlinedButton(
                              onPressed: () {
                                ref
                                    .read(procurementOrdersProvider.notifier)
                                    .takeItemAction(
                                      branchId: ord.branchId,
                                      medicationName: it.medicationName,
                                      action: 'in_preparation',
                                      itemIds: [it.id],
                                    );
                              },
                              style: OutlinedButton.styleFrom(
                                foregroundColor: Colors.indigo,
                                side: const BorderSide(color: Colors.indigo),
                                padding: const EdgeInsets.symmetric(
                                  horizontal: 4,
                                  vertical: 6,
                                ),
                                shape: RoundedRectangleBorder(
                                  borderRadius: BorderRadius.circular(8),
                                ),
                              ),
                              child: const FittedBox(
                                fit: BoxFit.scaleDown,
                                child: Row(
                                  mainAxisSize: MainAxisSize.min,
                                  children: [
                                    Icon(Icons.local_shipping_outlined, size: 14),
                                    SizedBox(width: 3),
                                    Text(
                                      'قيد التجهيز 🟡',
                                      style: TextStyle(
                                        fontSize: 11,
                                        fontWeight: FontWeight.bold,
                                      ),
                                    ),
                                  ],
                                ),
                              ),
                            ),
                          ),
                          const SizedBox(width: 4),
                          Expanded(
                            child: OutlinedButton(
                              onPressed: () {
                                _openDecisionSheet(
                                  branchId: ord.branchId,
                                  branchName: ord.branchName,
                                  medicationName: it.medicationName,
                                  requestedQuantity: it.quantity,
                                  itemIds: [it.id],
                                );
                              },
                              style: OutlinedButton.styleFrom(
                                foregroundColor: Colors.red,
                                side: const BorderSide(color: Colors.red),
                                padding: const EdgeInsets.symmetric(
                                  horizontal: 4,
                                  vertical: 6,
                                ),
                                shape: RoundedRectangleBorder(
                                  borderRadius: BorderRadius.circular(8),
                                ),
                              ),
                              child: const FittedBox(
                                fit: BoxFit.scaleDown,
                                child: Row(
                                  mainAxisSize: MainAxisSize.min,
                                  children: [
                                    Icon(Icons.close_rounded, size: 14),
                                    SizedBox(width: 3),
                                    Text(
                                      'غير متوفر 🔴',
                                      style: TextStyle(
                                        fontSize: 11,
                                        fontWeight: FontWeight.bold,
                                      ),
                                    ),
                                  ],
                                ),
                              ),
                            ),
                          ),
                        ],
                      ),
                    ],
                  ),
                );
              }).toList(),
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildAggregatedItemsList(ProcurementOrdersState state, bool isDark) {
    final items = state.filteredAggregatedItems;
    if (items.isEmpty) {
      return Center(
        child: Text(
          'لا توجد أصناف مجمعة حالياً',
          style: TextStyle(
            color: isDark ? Colors.white60 : const Color(0xFF64748B),
          ),
        ),
      );
    }

    return ListView.separated(
      padding: const EdgeInsets.fromLTRB(16, 6, 16, 80),
      itemCount: items.length,
      separatorBuilder: (_, _) => const SizedBox(height: 10),
      itemBuilder: (context, index) {
        final agg = items[index];
        final allSelected =
            agg.itemIds.isNotEmpty &&
            agg.itemIds.every((id) => _selectedItemIds.contains(id));

        return Container(
          padding: const EdgeInsets.all(14),
          decoration: BoxDecoration(
            color: isDark ? const Color(0xFF1E293B) : Colors.white,
            borderRadius: BorderRadius.circular(16),
            border: Border.all(
              color: allSelected
                  ? AppColors.primary
                  : (isDark ? Colors.white12 : const Color(0xFFE2E8F0)),
              width: allSelected ? 1.5 : 1.0,
            ),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  Checkbox(
                    value: allSelected,
                    activeColor: AppColors.primary,
                    shape: RoundedRectangleBorder(
                      borderRadius: BorderRadius.circular(4),
                    ),
                    onChanged: (val) {
                      setState(() {
                        if (val == true) {
                          _selectedItemIds.addAll(agg.itemIds);
                        } else {
                          _selectedItemIds.removeAll(agg.itemIds);
                        }
                      });
                    },
                  ),
                  Text(
                    agg.category == OutstockItemCategory.cosmetics
                        ? '💄'
                        : (agg.category == OutstockItemCategory.medicalSupplies
                              ? '🩺'
                              : (agg.category == OutstockItemCategory.paperwork
                                    ? '📄'
                                    : '💊')),
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Text(
                      agg.medicationName,
                      style: const TextStyle(
                        fontWeight: FontWeight.bold,
                        fontSize: 14,
                      ),
                    ),
                  ),
                  Container(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 10,
                      vertical: 4,
                    ),
                    decoration: BoxDecoration(
                      color: AppColors.primary.withValues(alpha: 0.12),
                      borderRadius: BorderRadius.circular(12),
                    ),
                    child: Text(
                      'إجمالي: ${agg.totalQuantity} علبة',
                      style: const TextStyle(
                        fontSize: 12,
                        fontWeight: FontWeight.bold,
                        color: AppColors.primary,
                      ),
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 8),
              Text(
                'مطلوب في (${agg.branchesCount}) فروع: ${agg.branches.map((b) => "${b.branchName} (${b.quantity})").join(" · ")}',
                style: TextStyle(
                  fontSize: 11.5,
                  color: isDark ? Colors.white60 : const Color(0xFF64748B),
                ),
              ),
              const SizedBox(height: 10),

              // زر اتخاذ قرار مجمع
              ElevatedButton.icon(
                onPressed: () {
                  _openDecisionSheet(
                    branchId: 'all',
                    branchName: 'كافة الفروع المجمعة',
                    medicationName: agg.medicationName,
                    requestedQuantity: agg.totalQuantity,
                    itemIds: agg.itemIds,
                  );
                },
                style: ElevatedButton.styleFrom(
                  backgroundColor: AppColors.primary,
                  foregroundColor: Colors.white,
                  minimumSize: const Size(double.infinity, 38),
                  shape: RoundedRectangleBorder(
                    borderRadius: BorderRadius.circular(10),
                  ),
                ),
                icon: const Icon(Icons.assignment_turned_in_rounded, size: 16),
                label: const Text(
                  'اتخاذ قرار مجمع للتوريد 📋',
                  style: TextStyle(fontWeight: FontWeight.bold, fontSize: 12),
                ),
              ),
            ],
          ),
        );
      },
    );
  }
}
