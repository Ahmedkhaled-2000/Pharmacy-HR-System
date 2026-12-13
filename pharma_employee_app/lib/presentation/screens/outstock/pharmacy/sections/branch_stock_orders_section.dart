import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';
import 'package:pharma_employee_app/core/network/api_client.dart';
import 'package:pharma_employee_app/data/models/outstock/outstock_order_model.dart';
import 'package:pharma_employee_app/presentation/providers/auth_provider.dart';
import 'package:pharma_employee_app/presentation/providers/outstock/pharmacy_orders_provider.dart';

import '../new_branch_stock_order_sheet.dart';

class BranchStockOrdersSection extends ConsumerStatefulWidget {
  const BranchStockOrdersSection({super.key});

  @override
  ConsumerState<BranchStockOrdersSection> createState() =>
      _BranchStockOrdersSectionState();
}

class _BranchStockOrdersSectionState
    extends ConsumerState<BranchStockOrdersSection> {
  final _searchController = TextEditingController();
  String _statusFilter = 'all'; // 'all' | 'pending' | 'ready' | 'delivered'
  bool _isActionLoading = false;

  @override
  void dispose() {
    _searchController.dispose();
    super.dispose();
  }

  void _openNewBranchOrder() {
    showModalBottomSheet(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.transparent,
      builder: (_) => Padding(
        padding: EdgeInsets.only(
          bottom: MediaQuery.of(context).viewInsets.bottom,
        ),
        child: const FractionallySizedBox(
          heightFactor: 0.90,
          child: NewBranchStockOrderSheet(),
        ),
      ),
    );
  }

  Future<void> _showBranchComplaintDialog(OutstockOrderModel ord) async {
    final notesController = TextEditingController();
    String selectedType = 'delayed_response';
    final user = ref.read(authProvider).user;

    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setDialogState) => AlertDialog(
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(18)),
          title: const Row(
            children: [
              Icon(Icons.report_problem_rounded, color: Color(0xFFDC2626), size: 22),
              SizedBox(width: 8),
              Expanded(
                child: Text(
                  'شكوى طلب فرع للمالك والمشتريات 🚨',
                  style: TextStyle(fontSize: 14, fontWeight: FontWeight.bold),
                ),
              ),
            ],
          ),
          content: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  'طلب فرع #${ord.orderNumber} (${ord.items.length} صنف)',
                  style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 12.5),
                ),
                const SizedBox(height: 10),
                const Text(
                  'سبب الشكوى:',
                  style: TextStyle(fontSize: 11.5, fontWeight: FontWeight.bold),
                ),
                const SizedBox(height: 6),
                Wrap(
                  spacing: 6,
                  runSpacing: 6,
                  children: [
                    ChoiceChip(
                      label: const Text('⏱️ تأخر الرد', style: TextStyle(fontSize: 11)),
                      selected: selectedType == 'delayed_response',
                      onSelected: (_) => setDialogState(() => selectedType = 'delayed_response'),
                    ),
                    ChoiceChip(
                      label: const Text('🚚 لم يصل رغم التأكيد', style: TextStyle(fontSize: 11)),
                      selected: selectedType == 'available_but_not_arrived',
                      onSelected: (_) => setDialogState(() => selectedType = 'available_but_not_arrived'),
                    ),
                    ChoiceChip(
                      label: const Text('📦 نقص بالكمية', style: TextStyle(fontSize: 11)),
                      selected: selectedType == 'wrong_quantity',
                      onSelected: (_) => setDialogState(() => selectedType = 'wrong_quantity'),
                    ),
                    ChoiceChip(
                      label: const Text('🚨 احتياج عاجل', style: TextStyle(fontSize: 11)),
                      selected: selectedType == 'urgent_branch_need',
                      onSelected: (_) => setDialogState(() => selectedType = 'urgent_branch_need'),
                    ),
                  ],
                ),
                const SizedBox(height: 10),
                TextField(
                  controller: notesController,
                  maxLines: 3,
                  decoration: InputDecoration(
                    labelText: 'تفاصيل الشكوى للمالك وإدارة المشتريات *',
                    hintText: 'اكتب سبب التصعيد أو الأصناف المتأخرة بالتفصيل...',
                    border: OutlineInputBorder(borderRadius: BorderRadius.circular(12)),
                  ),
                ),
              ],
            ),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(ctx, false),
              child: const Text('إلغاء'),
            ),
            ElevatedButton(
              onPressed: () {
                if (notesController.text.trim().isEmpty) return;
                Navigator.pop(ctx, true);
              },
              style: ElevatedButton.styleFrom(
                backgroundColor: const Color(0xFFDC2626),
                foregroundColor: Colors.white,
              ),
              child: const Text('إرسال للمالك والمشتريات 🚨'),
            ),
          ],
        ),
      ),
    );

    if (confirmed == true && notesController.text.trim().isNotEmpty) {
      try {
        await ApiClient.instance.post(
          'outstock/orders/${ord.id}/complaint',
          data: {
            'complaintType': selectedType,
            'notes': notesController.text.trim(),
            'pharmacistName': user?.name ?? 'صيدلي الفرع',
          },
        );
        if (mounted) {
          ref.read(pharmacyOrdersProvider.notifier).loadOrders(silent: true);
          ScaffoldMessenger.of(context).showSnackBar(
            const SnackBar(
              content: Text('🚨 تم إرسال شكوى طلب الفرع للمالك وإدارة المشتريات بنجاح'),
              backgroundColor: Color(0xFFDC2626),
            ),
          );
        }
      } catch (e) {
        if (mounted) {
          ScaffoldMessenger.of(context).showSnackBar(
            SnackBar(content: Text('تعذر إرسال الشكوى: $e'), backgroundColor: Colors.red),
          );
        }
      }
    }
  }

  Future<void> _receiveOrderAtBranch(OutstockOrderModel order) async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
        title: const Row(
          children: [
            Icon(Icons.inventory_2_rounded, color: Color(0xFF0284C7)),
            SizedBox(width: 8),
            Text(
              'تأكيد استلام بضاعة الفرع',
              style: TextStyle(fontSize: 15, fontWeight: FontWeight.bold),
            ),
          ],
        ),
        content: Text(
          'هل تم استلام كامل أصناف طلب الفرع #${order.orderNumber} وإيداعها بالمخزون الداخلي؟',
          style: const TextStyle(fontSize: 12.5),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx, false),
            child: const Text('إلغاء'),
          ),
          ElevatedButton(
            onPressed: () => Navigator.pop(ctx, true),
            style: ElevatedButton.styleFrom(
              backgroundColor: const Color(0xFF0284C7),
              foregroundColor: Colors.white,
            ),
            child: const Text('تأكيد الاستلام 📦'),
          ),
        ],
      ),
    );

    if (confirmed == true) {
      setState(() => _isActionLoading = true);
      try {
        final repo = ref.read(outstockRepositoryProvider);
        final ok = await repo.receiveBranchStockOrder(order.id);
        if (ok && mounted) {
          ref.read(pharmacyOrdersProvider.notifier).loadOrders(silent: true);
          ScaffoldMessenger.of(context).showSnackBar(
            SnackBar(
              backgroundColor: Colors.green,
              content: Text(
                '✅ تم تأكيد استلام طلب الفرع #${order.orderNumber} بنجاح',
              ),
            ),
          );
        }
      } catch (e) {
        if (mounted) {
          ScaffoldMessenger.of(context)
              .showSnackBar(SnackBar(content: Text('تعذر الاستلام: $e')));
        }
      } finally {
        if (mounted) setState(() => _isActionLoading = false);
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final ordersState = ref.watch(pharmacyOrdersProvider);
    final user = ref.watch(authProvider).user;

    // تصفية طلبات الفرع فقط (order_type == branch)
    final branchOrders = ordersState.allOrders.where((ord) {
      if (ord.orderType != OutstockOrderType.branch) return false;

      // فلتر الحالة
      if (_statusFilter == 'pending' && !ord.isWaitingProcurement) return false;
      if (_statusFilter == 'ready' &&
          !ord.hasAvailableItems &&
          !ord.hasInPreparationItems) {
        return false;
      }
      if (_statusFilter == 'delivered' && !ord.isDelivered) return false;

      // فلتر البحث
      if (_searchController.text.trim().isNotEmpty) {
        final q = _searchController.text.trim().toLowerCase();
        final matchNum = ord.orderNumber.toLowerCase().contains(q);
        final matchItems = ord.items.any(
          (i) => i.medicationName.toLowerCase().contains(q),
        );
        if (!matchNum && !matchItems) return false;
      }
      return true;
    }).toList();

    return Column(
      children: [
        // شريط الأزرار العلوية والإحصائيات
        Container(
          padding: const EdgeInsets.fromLTRB(16, 12, 16, 8),
          color: isDark ? const Color(0xFF1E293B) : Colors.white,
          child: Column(
            children: [
              Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: [
                  Row(
                    children: [
                      Container(
                        padding: const EdgeInsets.all(8),
                        decoration: BoxDecoration(
                          color: const Color(0xFF0284C7)
                              .withValues(alpha: 0.12),
                          borderRadius: BorderRadius.circular(10),
                        ),
                        child: const Icon(
                          Icons.inventory_2_rounded,
                          color: Color(0xFF0284C7),
                          size: 20,
                        ),
                      ),
                      const SizedBox(width: 8),
                      Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          const Text(
                            'طلبات مخزون الفرع (عجز رفوف)',
                            style: TextStyle(
                              fontSize: 14,
                              fontWeight: FontWeight.bold,
                            ),
                          ),
                          Text(
                            'فرع: ${user?.branchName ?? 'الفرع المعتمد'} (${branchOrders.length} طلب)',
                            style: TextStyle(
                              fontSize: 10.5,
                              color: isDark
                                  ? Colors.white54
                                  : const Color(0xFF64748B),
                            ),
                          ),
                        ],
                      ),
                    ],
                  ),
                  ElevatedButton.icon(
                    onPressed: _openNewBranchOrder,
                    style: ElevatedButton.styleFrom(
                      backgroundColor: const Color(0xFF0284C7),
                      foregroundColor: Colors.white,
                      padding: const EdgeInsets.symmetric(
                        horizontal: 12,
                        vertical: 8,
                      ),
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(10),
                      ),
                    ),
                    icon: const Icon(Icons.add_rounded, size: 18),
                    label: const Text(
                      '+ طلب بضاعة للفرع',
                      style: TextStyle(
                        fontSize: 12,
                        fontWeight: FontWeight.bold,
                      ),
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 10),

              // حقل البحث
              TextField(
                controller: _searchController,
                decoration: InputDecoration(
                  hintText: 'بحث باسم الصنف أو رقم الطلب...',
                  hintStyle: const TextStyle(fontSize: 11.5),
                  prefixIcon: const Icon(Icons.search_rounded, size: 18),
                  suffixIcon: _searchController.text.isNotEmpty
                      ? IconButton(
                          icon: const Icon(Icons.clear_rounded, size: 16),
                          onPressed: () {
                            _searchController.clear();
                            setState(() {});
                          },
                        )
                      : null,
                  contentPadding: const EdgeInsets.symmetric(vertical: 6),
                  border: OutlineInputBorder(
                    borderRadius: BorderRadius.circular(10),
                  ),
                  filled: true,
                  fillColor: isDark
                      ? const Color(0xFF0F172A)
                      : const Color(0xFFF8FAFC),
                ),
                onChanged: (_) => setState(() {}),
              ),
              const SizedBox(height: 8),

              // شرائح الفلاتر
              SingleChildScrollView(
                scrollDirection: Axis.horizontal,
                child: Row(
                  children: [
                    _buildFilterChip(
                      'الكل (${ordersState.allOrders.where((o) => o.orderType == OutstockOrderType.branch).length})',
                      'all',
                    ),
                    const SizedBox(width: 6),
                    _buildFilterChip('بانتظار الرد ⏳', 'pending'),
                    const SizedBox(width: 6),
                    _buildFilterChip('قيد التجهيز / جاهز 🚚', 'ready'),
                    const SizedBox(width: 6),
                    _buildFilterChip('تم الاستلام بالفرع ✅', 'delivered'),
                  ],
                ),
              ),
            ],
          ),
        ),

        // قائمة الطلبات
        Expanded(
          child: ordersState.isLoading
              ? const Center(child: CircularProgressIndicator())
              : branchOrders.isEmpty
              ? Center(
                  child: Column(
                    mainAxisAlignment: MainAxisAlignment.center,
                    children: [
                      Icon(
                        Icons.inventory_2_outlined,
                        size: 54,
                        color: Colors.grey.withValues(alpha: 0.4),
                      ),
                      const SizedBox(height: 10),
                      const Text(
                        'لا توجد طلبات بضاعة للفرع حالياً',
                        style: TextStyle(
                          fontSize: 13,
                          color: Colors.grey,
                          fontWeight: FontWeight.bold,
                        ),
                      ),
                      const SizedBox(height: 12),
                      OutlinedButton.icon(
                        onPressed: _openNewBranchOrder,
                        icon: const Icon(Icons.add_rounded, size: 16),
                        label: const Text('تسجيل طلب بضاعة للفرع الآن'),
                      ),
                    ],
                  ),
                )
              : RefreshIndicator(
                  onRefresh: () =>
                      ref.read(pharmacyOrdersProvider.notifier).loadOrders(),
                  child: ListView.separated(
                    padding: const EdgeInsets.all(14),
                    itemCount: branchOrders.length,
                    separatorBuilder: (_, _) => const SizedBox(height: 10),
                    itemBuilder: (context, index) {
                      final ord = branchOrders[index];
                      return _buildBranchOrderCard(context, ord, isDark);
                    },
                  ),
                ),
        ),
      ],
    );
  }

  Widget _buildFilterChip(String label, String value) {
    final isSelected = _statusFilter == value;
    return ChoiceChip(
      label: Text(
        label,
        style: TextStyle(
          fontSize: 11,
          fontWeight: isSelected ? FontWeight.bold : FontWeight.normal,
        ),
      ),
      selected: isSelected,
      selectedColor: const Color(0xFF0284C7).withValues(alpha: 0.2),
      onSelected: (_) => setState(() => _statusFilter = value),
    );
  }

  Widget _buildBranchOrderCard(
    BuildContext context,
    OutstockOrderModel ord,
    bool isDark,
  ) {
    // حساب حالة طلب الفرع المجمعة بدقة
    String branchOrderStatusLabel;
    Color branchOrderStatusColor;
    if (ord.isDelivered) {
      branchOrderStatusLabel = 'تم الاستلام بالفرع ✅';
      branchOrderStatusColor = const Color(0xFF16A34A);
    } else if (ord.items.isNotEmpty &&
        ord.items.every((i) => i.status == OutstockItemStatus.available)) {
      branchOrderStatusLabel = 'تم التوفير بالكامل ✅';
      branchOrderStatusColor = const Color(0xFF16A34A);
    } else if (ord.items.any((i) => i.status == OutstockItemStatus.available)) {
      branchOrderStatusLabel = 'تم التوفير جزئياً 📦';
      branchOrderStatusColor = const Color(0xFF22C55E);
    } else if (ord.items.any(
      (i) => i.status == OutstockItemStatus.inPreparation,
    )) {
      branchOrderStatusLabel = 'قيد التجهيز والتوريد 🚚';
      branchOrderStatusColor = const Color(0xFFD97706);
    } else if (ord.items.isNotEmpty &&
        ord.items.every((i) => i.status == OutstockItemStatus.unavailable)) {
      branchOrderStatusLabel = 'غير متوفر بالسوق ❌';
      branchOrderStatusColor = const Color(0xFFDC2626);
    } else {
      branchOrderStatusLabel = 'بانتظار رد المشتريات ⏳';
      branchOrderStatusColor = const Color(0xFF64748B);
    }

    final isReadyOrAvailable =
        ord.hasAvailableItems ||
        ord.hasInPreparationItems ||
        ord.items.any((i) => i.status == OutstockItemStatus.available);

    return Container(
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: isDark ? const Color(0xFF1E293B) : Colors.white,
        borderRadius: BorderRadius.circular(16),
        border: Border.all(
          color: isReadyOrAvailable
              ? Colors.green.withValues(alpha: 0.4)
              : (isDark ? Colors.white12 : const Color(0xFFE2E8F0)),
        ),
        boxShadow: [
          BoxShadow(
            color: Colors.black.withValues(alpha: 0.04),
            blurRadius: 6,
            offset: const Offset(0, 2),
          ),
        ],
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          // الهيدر ورقم الطلب
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Row(
                children: [
                  Container(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 8,
                      vertical: 3,
                    ),
                    decoration: BoxDecoration(
                      color: const Color(0xFF0284C7).withValues(alpha: 0.12),
                      borderRadius: BorderRadius.circular(6),
                    ),
                    child: Text(
                      '#${ord.orderNumber}',
                      style: const TextStyle(
                        fontWeight: FontWeight.bold,
                        fontSize: 11.5,
                        color: Color(0xFF0284C7),
                      ),
                    ),
                  ),
                  if (ord.urgency == OutstockUrgency.urgent) ...[
                    const SizedBox(width: 6),
                    Container(
                      padding: const EdgeInsets.symmetric(
                        horizontal: 6,
                        vertical: 2,
                      ),
                      decoration: BoxDecoration(
                        color: Colors.amber.withValues(alpha: 0.2),
                        borderRadius: BorderRadius.circular(6),
                      ),
                      child: const Text(
                        '⚡ عاجل جداً',
                        style: TextStyle(
                          fontSize: 10,
                          fontWeight: FontWeight.bold,
                          color: Colors.orange,
                        ),
                      ),
                    ),
                  ],
                ],
              ),
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                decoration: BoxDecoration(
                  color: branchOrderStatusColor.withValues(alpha: 0.12),
                  borderRadius: BorderRadius.circular(8),
                ),
                child: Text(
                  branchOrderStatusLabel,
                  style: TextStyle(
                    color: branchOrderStatusColor,
                    fontSize: 11,
                    fontWeight: FontWeight.bold,
                  ),
                ),
              ),
            ],
          ),
          const SizedBox(height: 8),

          // الأصناف
          const Text(
            'الأصناف المطلوبة لمخزون الفرع:',
            style: TextStyle(
              fontSize: 11,
              color: Colors.grey,
              fontWeight: FontWeight.bold,
            ),
          ),
          const SizedBox(height: 4),
          ...ord.items.map(
            (itm) => Padding(
              padding: const EdgeInsets.symmetric(vertical: 2),
              child: Row(
                children: [
                  Text(
                    itm.category == OutstockItemCategory.cosmetics
                        ? '💄'
                        : '💊',
                    style: const TextStyle(fontSize: 13),
                  ),
                  const SizedBox(width: 6),
                  Expanded(
                    child: Text(
                      '${itm.medicationName} (${itm.quantity} علبة)',
                      style: const TextStyle(
                        fontSize: 12.5,
                        fontWeight: FontWeight.bold,
                      ),
                    ),
                  ),
                  Container(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 6,
                      vertical: 1,
                    ),
                    decoration: BoxDecoration(
                      color: itm.itemStatus.color.withValues(alpha: 0.1),
                      borderRadius: BorderRadius.circular(4),
                    ),
                    child: Text(
                      itm.itemStatus.label,
                      style: TextStyle(
                        fontSize: 9.5,
                        color: itm.itemStatus.color,
                        fontWeight: FontWeight.bold,
                      ),
                    ),
                  ),
                ],
              ),
            ),
          ),

          if (ord.notes.isNotEmpty) ...[
            const SizedBox(height: 6),
            Text(
              'ملاحظات: ${ord.notes}',
              style: const TextStyle(fontSize: 11, color: Colors.grey),
            ),
          ],

          const Divider(height: 16),

          // بيانات التوقيت والرد من إدارة المشتريات
          Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  const Icon(
                    Icons.access_time_rounded,
                    size: 13,
                    color: Colors.grey,
                  ),
                  const SizedBox(width: 4),
                  Text(
                    'وقت وتاريخ الطلب: ${DateFormat('yyyy/MM/dd hh:mm a').format(ord.createdAt)}',
                    style: const TextStyle(
                      fontSize: 10.5,
                      color: Color(0xFF64748B),
                      fontWeight: FontWeight.w500,
                    ),
                  ),
                ],
              ),
              if (ord.procurementRepliedAt != null) ...[
                const SizedBox(height: 4),
                Row(
                  children: [
                    const Icon(
                      Icons.check_circle_outline_rounded,
                      size: 13,
                      color: Color(0xFF0284C7),
                    ),
                    const SizedBox(width: 4),
                    Text(
                      'رد المشتريات: ${ord.procurementRepliedBy ?? 'إدارة المشتريات'} (${DateFormat('yyyy/MM/dd hh:mm a').format(ord.procurementRepliedAt!)})',
                      style: const TextStyle(
                        fontSize: 10.5,
                        color: Color(0xFF0284C7),
                        fontWeight: FontWeight.bold,
                      ),
                    ),
                  ],
                ),
              ],
              const SizedBox(height: 10),
              Wrap(
                spacing: 8,
                runSpacing: 6,
                alignment: WrapAlignment.spaceBetween,
                children: [
                  if (!ord.isDelivered &&
                      ord.items.any(
                        (i) => i.status == OutstockItemStatus.available,
                      ))
                    ElevatedButton.icon(
                      onPressed: _isActionLoading
                          ? null
                          : () => _receiveOrderAtBranch(ord),
                      style: ElevatedButton.styleFrom(
                        backgroundColor: const Color(0xFF16A34A),
                        foregroundColor: Colors.white,
                        padding: const EdgeInsets.symmetric(
                          horizontal: 10,
                          vertical: 6,
                        ),
                        shape: RoundedRectangleBorder(
                          borderRadius: BorderRadius.circular(8),
                        ),
                      ),
                      icon: const Icon(Icons.inventory_rounded, size: 14),
                      label: const Text(
                        'تأكيد استلام الفرع 📦',
                        style: TextStyle(fontSize: 11, fontWeight: FontWeight.bold),
                      ),
                    ),
                  OutlinedButton.icon(
                    onPressed: () => _showBranchComplaintDialog(ord),
                    style: OutlinedButton.styleFrom(
                      foregroundColor: const Color(0xFFBE123C),
                      side: const BorderSide(color: Color(0xFFFDA4AF)),
                      backgroundColor: const Color(0xFFFFF1F2),
                      padding: const EdgeInsets.symmetric(
                        horizontal: 10,
                        vertical: 6,
                      ),
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(8),
                      ),
                    ),
                    icon: const Icon(Icons.report_problem_rounded, size: 14),
                    label: const Text(
                      'رفع شكوى للمالك والمشتريات 🚨',
                      style: TextStyle(
                        fontSize: 11,
                        fontWeight: FontWeight.bold,
                      ),
                    ),
                  ),
                ],
              ),
            ],
          ),
        ],
      ),
    );
  }
}
