import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';
import 'package:url_launcher/url_launcher.dart';
import 'package:pharma_employee_app/data/models/outstock/outstock_order_model.dart';
import 'package:pharma_employee_app/presentation/providers/auth_provider.dart';
import 'package:pharma_employee_app/presentation/providers/outstock/pharmacy_orders_provider.dart';

class ProcurementTrackingSection extends ConsumerStatefulWidget {
  const ProcurementTrackingSection({super.key});

  @override
  ConsumerState<ProcurementTrackingSection> createState() =>
      _ProcurementTrackingSectionState();
}

class _ProcurementTrackingSectionState
    extends ConsumerState<ProcurementTrackingSection> {
  final _searchController = TextEditingController();
  String _activeFilter =
      'available'; // 'all' | 'available' | 'pending' | 'unavailable'
  bool _isReceiving = false;

  @override
  void dispose() {
    _searchController.dispose();
    super.dispose();
  }

  Future<void> _receiveItem(String orderId, String? itemId) async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
        title: const Row(
          children: [
            Icon(Icons.inventory_2_rounded, color: Color(0xFF0284C7)),
            SizedBox(width: 8),
            Text(
              'تأكيد استلام الصنف بالفرع',
              style: TextStyle(fontSize: 15, fontWeight: FontWeight.bold),
            ),
          ],
        ),
        content: const Text(
          'هل تم استلام هذا الصنف المورد بالصيدلية وجاهز للصرف أو الحفظ بالمخزون؟',
          style: TextStyle(fontSize: 12.5),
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
      setState(() => _isReceiving = true);
      try {
        final repo = ref.read(outstockRepositoryProvider);
        final ok = await repo.receiveBranchStockOrder(orderId, itemId: itemId);
        if (ok && mounted) {
          ref.read(pharmacyOrdersProvider.notifier).loadOrders(silent: true);
          ScaffoldMessenger.of(context).showSnackBar(
            const SnackBar(
              backgroundColor: Colors.green,
              content: Text('✅ تم تأكيد استلام الصنف بالفرع بنجاح'),
            ),
          );
        }
      } catch (e) {
        if (mounted) {
          ScaffoldMessenger.of(context)
              .showSnackBar(SnackBar(content: Text('خطأ: $e')));
        }
      } finally {
        if (mounted) setState(() => _isReceiving = false);
      }
    }
  }

  void _sendCustomerWhatsApp(
    String phone,
    String medName,
    String orderNumber,
  ) async {
    final cleanPhone = phone.replaceAll(RegExp(r'\D'), '');
    final user = ref.read(authProvider).user;
    final bName = user?.branchName ?? 'صيدليات مداواة';
    final msg = Uri.encodeComponent(
      'مرحباً بك عميلنا العزيز من $bName،\nيسعدنا إبلاغك بتوفر صنفك المطلوب ($medName) في الفرع للطلب #$orderNumber. يمكنك التفضل بالاستلام في أي وقت. أهلاً بك!',
    );
    final url = Uri.parse('https://wa.me/2$cleanPhone?text=$msg');
    if (await canLaunchUrl(url)) {
      await launchUrl(url, mode: LaunchMode.externalApplication);
    }
  }

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final ordersState = ref.watch(pharmacyOrdersProvider);

    // تجميع كافة بنود الأصناف الفردية من الطلبات (Flatten Items)
    final List<Map<String, dynamic>> flatItems = [];
    for (final order in ordersState.allOrders) {
      for (final item in order.items) {
        flatItems.add({
          'orderId': order.id,
          'orderNumber': order.orderNumber,
          'orderType': order.orderType,
          'customerName': order.orderType == 'branch'
              ? 'بضاعة للفرع'
              : (order.customerName.isNotEmpty
                    ? order.customerName
                    : 'عميل نقدي'),
          'customerPhone': order.customerPhone,
          'createdAt': order.createdAt,
          'item': item,
          'medicationName': item.medicationName,
          'quantity': item.quantity,
          'unitType': item.unitType,
          'itemStatus': item.itemStatus,
          'notes': item.notes ?? order.notes,
          'procurementNotes':
              item.notes ?? 'تم التوقيع والمتابعة من إدارة المشتريات',
        });
      }
    }

    // العدادات
    int totalCount = flatItems.length;
    int availableCount = 0;
    int pendingCount = 0;
    int unavailableCount = 0;

    for (final itm in flatItems) {
      final st = itm['itemStatus'] as OutstockItemStatus;
      if (st == OutstockItemStatus.availableByProcurement ||
          st == OutstockItemStatus.delivered) {
        availableCount++;
      } else if (st == OutstockItemStatus.unavailableInMarket) {
        unavailableCount++;
      } else {
        pendingCount++;
      }
    }

    // الفرز والتصفية
    final filtered = flatItems.where((itm) {
      final st = itm['itemStatus'] as OutstockItemStatus;
      if (_activeFilter == 'available' &&
          st != OutstockItemStatus.availableByProcurement &&
          st != OutstockItemStatus.delivered) {
        return false;
      }
      if (_activeFilter == 'pending' &&
          (st == OutstockItemStatus.availableByProcurement ||
              st == OutstockItemStatus.delivered ||
              st == OutstockItemStatus.unavailableInMarket)) {
        return false;
      }
      if (_activeFilter == 'unavailable' &&
          st != OutstockItemStatus.unavailableInMarket) {
        return false;
      }

      if (_searchController.text.trim().isNotEmpty) {
        final q = _searchController.text.trim().toLowerCase();
        final matchMed = itm['medicationName']
            .toString()
            .toLowerCase()
            .contains(q);
        final matchCust = itm['customerName'].toString().toLowerCase().contains(
          q,
        );
        final matchNum = itm['orderNumber'].toString().toLowerCase().contains(
          q,
        );
        if (!matchMed && !matchCust && !matchNum) return false;
      }
      return true;
    }).toList();

    return Column(
      children: [
        // الهيدر والبحث
        Container(
          padding: const EdgeInsets.fromLTRB(16, 12, 16, 8),
          color: isDark ? const Color(0xFF1E293B) : Colors.white,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: [
                  Row(
                    children: [
                      Container(
                        padding: const EdgeInsets.all(7),
                        decoration: BoxDecoration(
                          color: const Color(0xFF10B981)
                              .withValues(alpha: 0.12),
                          borderRadius: BorderRadius.circular(10),
                        ),
                        child: const Icon(
                          Icons.local_shipping_rounded,
                          color: Color(0xFF10B981),
                          size: 20,
                        ),
                      ),
                      const SizedBox(width: 8),
                      Text(
                        'متابعة حالة أصناف الأدوية المرسلة لإدارة المشتريات (${filtered.length} صنف)',
                        style: const TextStyle(
                          fontSize: 13,
                          fontWeight: FontWeight.bold,
                        ),
                      ),
                    ],
                  ),
                  IconButton(
                    icon: const Icon(Icons.refresh_rounded, size: 20),
                    tooltip: 'تحديث الحالات',
                    onPressed: () =>
                        ref.read(pharmacyOrdersProvider.notifier).loadOrders(),
                  ),
                ],
              ),
              const SizedBox(height: 8),

              // حقل البحث
              TextField(
                controller: _searchController,
                decoration: InputDecoration(
                  hintText: 'ابحث باسم الدواء، العميل، أو رقم الطلب...',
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

              // شرائح الإحصاء والفلاتر (مطابقة للشاشات)
              SingleChildScrollView(
                scrollDirection: Axis.horizontal,
                child: Row(
                  children: [
                    _buildFilterPill(
                      'الكل ($totalCount)',
                      'all',
                      Colors.blueGrey,
                    ),
                    const SizedBox(width: 6),
                    _buildFilterPill(
                      'تم التوفير ($availableCount) ✅',
                      'available',
                      Colors.green,
                    ),
                    const SizedBox(width: 6),
                    _buildFilterPill(
                      'قيد الطلب ($pendingCount) ⏳',
                      'pending',
                      Colors.amber,
                    ),
                    const SizedBox(width: 6),
                    _buildFilterPill(
                      'غير متوفر بالسوق ($unavailableCount) ❌',
                      'unavailable',
                      Colors.redAccent,
                    ),
                  ],
                ),
              ),
            ],
          ),
        ),

        // قائمة بنود المتابعة
        Expanded(
          child: ordersState.isLoading
              ? const Center(child: CircularProgressIndicator())
              : filtered.isEmpty
              ? Center(
                  child: Column(
                    mainAxisAlignment: MainAxisAlignment.center,
                    children: [
                      Icon(
                        Icons.inventory_rounded,
                        size: 50,
                        color: Colors.grey.withValues(alpha: 0.3),
                      ),
                      const SizedBox(height: 10),
                      const Text(
                        'لا توجد أصناف تطابق الفلتر المحدد حالياً',
                        style: TextStyle(
                          fontSize: 12.5,
                          color: Colors.grey,
                          fontWeight: FontWeight.bold,
                        ),
                      ),
                    ],
                  ),
                )
              : RefreshIndicator(
                  onRefresh: () =>
                      ref.read(pharmacyOrdersProvider.notifier).loadOrders(),
                  child: ListView.separated(
                    padding: const EdgeInsets.all(12),
                    itemCount: filtered.length,
                    separatorBuilder: (_, _) => const SizedBox(height: 8),
                    itemBuilder: (context, index) {
                      final itm = filtered[index];
                      return _buildTrackingCard(context, itm, isDark);
                    },
                  ),
                ),
        ),
      ],
    );
  }

  Widget _buildFilterPill(String label, String value, Color color) {
    final isSelected = _activeFilter == value;
    return InkWell(
      onTap: () => setState(() => _activeFilter = value),
      borderRadius: BorderRadius.circular(8),
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
        decoration: BoxDecoration(
          color: isSelected ? color : color.withValues(alpha: 0.1),
          borderRadius: BorderRadius.circular(8),
          border: Border.all(
            color: color.withValues(alpha: isSelected ? 1.0 : 0.25),
          ),
        ),
        child: Text(
          label,
          style: TextStyle(
            fontSize: 11,
            fontWeight: FontWeight.bold,
            color: isSelected ? Colors.white : color,
          ),
        ),
      ),
    );
  }

  Widget _buildTrackingCard(
    BuildContext context,
    Map<String, dynamic> itm,
    bool isDark,
  ) {
    final st = itm['itemStatus'] as OutstockItemStatus;
    final isBranch = itm['orderType'] == 'branch';
    final hasPhone =
        (itm['customerPhone'] != null &&
        itm['customerPhone'].toString().isNotEmpty);

    return Container(
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: isDark ? const Color(0xFF1E293B) : Colors.white,
        borderRadius: BorderRadius.circular(14),
        border: Border.all(
          color: st == OutstockItemStatus.availableByProcurement
              ? Colors.green.withValues(alpha: 0.3)
              : (isDark ? Colors.white12 : const Color(0xFFE2E8F0)),
        ),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Expanded(
                child: Text(
                  itm['medicationName'],
                  style: const TextStyle(
                    fontWeight: FontWeight.bold,
                    fontSize: 13,
                  ),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                ),
              ),
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
                decoration: BoxDecoration(
                  color: st.color.withValues(alpha: 0.12),
                  borderRadius: BorderRadius.circular(6),
                ),
                child: Text(
                  st.label,
                  style: TextStyle(
                    color: st.color,
                    fontSize: 10.5,
                    fontWeight: FontWeight.bold,
                  ),
                ),
              ),
            ],
          ),
          const SizedBox(height: 6),

          Row(
            children: [
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                decoration: BoxDecoration(
                  color: isBranch
                      ? Colors.blue.withValues(alpha: 0.1)
                      : Colors.purple.withValues(alpha: 0.1),
                  borderRadius: BorderRadius.circular(4),
                ),
                child: Text(
                  isBranch ? 'بضاعة للفرع 🏢' : 'عميل: ${itm['customerName']}',
                  style: TextStyle(
                    fontSize: 10.5,
                    fontWeight: FontWeight.bold,
                    color: isBranch ? Colors.blue : Colors.purple,
                  ),
                ),
              ),
              const SizedBox(width: 8),
              Text(
                'الكمية: ${itm['quantity']} ${itm['unitType']}',
                style: const TextStyle(fontSize: 11, color: Colors.grey),
              ),
              const Spacer(),
              Text(
                '#${itm['orderNumber']}',
                style: const TextStyle(fontSize: 10.5, color: Colors.grey),
              ),
            ],
          ),
          const SizedBox(height: 6),

          Text(
            'ملاحظات المشتريات: ${itm['procurementNotes']}',
            style: const TextStyle(fontSize: 10.5, color: Colors.blueGrey),
          ),
          const Divider(height: 14),

          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Text(
                'تاريخ الطلب: ${DateFormat('yyyy/MM/dd hh:mm a').format(itm['createdAt'] as DateTime)}',
                style: const TextStyle(fontSize: 10, color: Colors.grey),
              ),
              Row(
                children: [
                  if (isBranch && st != OutstockItemStatus.delivered)
                    ElevatedButton.icon(
                      onPressed: _isReceiving
                          ? null
                          : () => _receiveItem(
                              itm['orderId'],
                              (itm['item'] as OutstockOrderItemModel).id,
                            ),
                      style: ElevatedButton.styleFrom(
                        backgroundColor: const Color(0xFF0284C7),
                        foregroundColor: Colors.white,
                        padding: const EdgeInsets.symmetric(
                          horizontal: 8,
                          vertical: 4,
                        ),
                        shape: RoundedRectangleBorder(
                          borderRadius: BorderRadius.circular(8),
                        ),
                      ),
                      icon: const Icon(
                        Icons.check_circle_outline_rounded,
                        size: 14,
                      ),
                      label: const Text(
                        'استلام بالفرع 📦',
                        style: TextStyle(
                          fontSize: 11,
                          fontWeight: FontWeight.bold,
                        ),
                      ),
                    ),
                  if (!isBranch && hasPhone) ...[
                    const SizedBox(width: 6),
                    ElevatedButton.icon(
                      onPressed: () => _sendCustomerWhatsApp(
                        itm['customerPhone'],
                        itm['medicationName'],
                        itm['orderNumber'],
                      ),
                      style: ElevatedButton.styleFrom(
                        backgroundColor: const Color(0xFF25D366),
                        foregroundColor: Colors.white,
                        padding: const EdgeInsets.symmetric(
                          horizontal: 8,
                          vertical: 4,
                        ),
                        shape: RoundedRectangleBorder(
                          borderRadius: BorderRadius.circular(8),
                        ),
                      ),
                      icon: const Icon(Icons.chat_rounded, size: 14),
                      label: const Text(
                        'مراسلة العميل 💬',
                        style: TextStyle(
                          fontSize: 11,
                          fontWeight: FontWeight.bold,
                        ),
                      ),
                    ),
                  ],
                ],
              ),
            ],
          ),
        ],
      ),
    );
  }
}
