import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:pharma_employee_app/data/models/outstock/outstock_order_model.dart';
import 'package:pharma_employee_app/presentation/providers/auth_provider.dart';
import 'package:pharma_employee_app/presentation/providers/outstock/pharmacy_orders_provider.dart';
import 'package:pharma_employee_app/core/services/thermal_bluetooth_print_service.dart';

class OrderDeliverySettlementSheet extends ConsumerStatefulWidget {
  final OutstockOrderModel order;

  const OrderDeliverySettlementSheet({
    super.key,
    required this.order,
  });

  @override
  ConsumerState<OrderDeliverySettlementSheet> createState() =>
      _OrderDeliverySettlementSheetState();
}

class _OrderDeliverySettlementSheetState
    extends ConsumerState<OrderDeliverySettlementSheet> {
  final _delivererCodeController = TextEditingController();
  final Set<String> _selectedItemIds = {};
  double _depositToDeduct = 0.0;
  bool _isDelivering = false;
  String? _errorMessage;

  @override
  void initState() {
    super.initState();
    final user = ref.read(authProvider).user;
    if (user != null) {
      _delivererCodeController.text = user.code;
    }

    // افتراضياً تحديد كافة الأصناف المتوفرة الجاهزة للتسليم
    for (final it in widget.order.items) {
      if (it.status == OutstockItemStatus.available) {
        _selectedItemIds.add(it.id);
      }
    }
    _depositToDeduct = widget.order.depositAmount;
  }

  @override
  void dispose() {
    _delivererCodeController.dispose();
    super.dispose();
  }

  double get _deliveredTotal {
    double sum = 0.0;
    for (final it in widget.order.items) {
      if (_selectedItemIds.contains(it.id)) {
        sum += (it.price * it.quantity);
      }
    }
    return sum;
  }

  double get _customerMustPayNow {
    final diff = _deliveredTotal - _depositToDeduct;
    return diff > 0 ? diff : 0.0;
  }

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;

    return Container(
      decoration: BoxDecoration(
        color: isDark ? const Color(0xFF0F172A) : Colors.white,
        borderRadius: const BorderRadius.vertical(top: Radius.circular(28)),
      ),
      child: Column(
        children: [
          const SizedBox(height: 12),
          Container(
            width: 44,
            height: 4,
            decoration: BoxDecoration(
              color: isDark ? Colors.white24 : const Color(0xFFCBD5E1),
              borderRadius: BorderRadius.circular(2),
            ),
          ),
          const SizedBox(height: 12),

          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 20),
            child: Row(
              mainAxisAlignment: MainAxisAlignment.spaceBetween,
              children: [
                Row(
                  children: [
                    Container(
                      padding: const EdgeInsets.all(8),
                      decoration: BoxDecoration(
                        color: Colors.green.withValues(alpha: 0.12),
                        borderRadius: BorderRadius.circular(12),
                      ),
                      child: const Icon(Icons.check_circle_outline_rounded,
                          color: Colors.green, size: 22),
                    ),
                    const SizedBox(width: 10),
                    Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          'تسليم الطلب #${widget.order.orderNumber}',
                          style: TextStyle(
                            fontSize: 16,
                            fontWeight: FontWeight.bold,
                            color: isDark ? Colors.white : const Color(0xFF0F172A),
                          ),
                        ),
                        Text(
                          'العميل: ${widget.order.customerName}',
                          style: TextStyle(
                            fontSize: 11,
                            color: isDark ? Colors.white54 : const Color(0xFF64748B),
                          ),
                        ),
                      ],
                    ),
                  ],
                ),
                IconButton(
                  icon: const Icon(Icons.close_rounded),
                  onPressed: () => Navigator.of(context).pop(),
                ),
              ],
            ),
          ),
          const Divider(height: 24),

          Expanded(
            child: ListView(
              padding: const EdgeInsets.symmetric(horizontal: 20),
              children: [
                if (_errorMessage != null)
                  Container(
                    margin: const EdgeInsets.only(bottom: 12),
                    padding: const EdgeInsets.all(10),
                    decoration: BoxDecoration(
                      color: Colors.red.withValues(alpha: 0.1),
                      borderRadius: BorderRadius.circular(10),
                    ),
                    child: Text(_errorMessage!,
                        style: const TextStyle(
                            color: Colors.red,
                            fontSize: 12,
                            fontWeight: FontWeight.bold)),
                  ),

                const Text(
                  'حدد الأصناف المراد تسليمها للعميل الآن:',
                  style: TextStyle(fontWeight: FontWeight.bold, fontSize: 13),
                ),
                const SizedBox(height: 10),

                ...widget.order.items.map((it) {
                  final isAvailable = it.status == OutstockItemStatus.available;
                  final isSelected = _selectedItemIds.contains(it.id);

                  return CheckboxListTile(
                    value: isSelected,
                    enabled: isAvailable,
                    activeColor: Colors.green,
                    shape: RoundedRectangleBorder(
                      borderRadius: BorderRadius.circular(12),
                      side: BorderSide(
                        color: isDark ? Colors.white12 : const Color(0xFFE2E8F0),
                      ),
                    ),
                    title: Row(
                      children: [
                        Text(it.category == OutstockItemCategory.cosmetics ? '💄' : '💊'),
                        const SizedBox(width: 6),
                        Expanded(
                          child: Text(
                            it.medicationName,
                            style: TextStyle(
                              fontWeight: FontWeight.bold,
                              fontSize: 13,
                              color: isAvailable ? null : Colors.grey,
                            ),
                          ),
                        ),
                        Container(
                          padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                          decoration: BoxDecoration(
                            color: isAvailable
                                ? Colors.green.withValues(alpha: 0.1)
                                : Colors.amber.withValues(alpha: 0.1),
                            borderRadius: BorderRadius.circular(6),
                          ),
                          child: Text(
                            it.status.label,
                            style: TextStyle(
                              fontSize: 10,
                              fontWeight: FontWeight.bold,
                              color: isAvailable ? Colors.green : Colors.amber.shade800,
                            ),
                          ),
                        ),
                      ],
                    ),
                    subtitle: Text(
                      'الكمية: ${it.quantity} علبة · السعر: ${(it.price * it.quantity).toStringAsFixed(1)} ج.م',
                      style: const TextStyle(fontSize: 11),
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
                  );
                }),
                const SizedBox(height: 20),

                // تسوية العربون والماليات
                Container(
                  padding: const EdgeInsets.all(16),
                  decoration: BoxDecoration(
                    color: isDark ? const Color(0xFF1E293B) : const Color(0xFFF1F5F9),
                    borderRadius: BorderRadius.circular(16),
                    border: Border.all(
                      color: isDark ? Colors.white12 : const Color(0xFFCBD5E1),
                    ),
                  ),
                  child: Column(
                    children: [
                      Row(
                        mainAxisAlignment: MainAxisAlignment.spaceBetween,
                        children: [
                          const Text('إجمالي الأصناف المسلمة:'),
                          Text(
                            '${_deliveredTotal.toStringAsFixed(2)} ج.م',
                            style: const TextStyle(fontWeight: FontWeight.bold),
                          ),
                        ],
                      ),
                      const SizedBox(height: 6),
                      Row(
                        mainAxisAlignment: MainAxisAlignment.spaceBetween,
                        children: [
                          const Text('العربون المخصوم:'),
                          Text(
                            '${_depositToDeduct.toStringAsFixed(2)} ج.م',
                            style: const TextStyle(fontWeight: FontWeight.bold, color: Colors.blue),
                          ),
                        ],
                      ),
                      const Divider(height: 16),
                      Row(
                        mainAxisAlignment: MainAxisAlignment.spaceBetween,
                        children: [
                          const Text(
                            'المطلوب تحصيله من العميل الآن:',
                            style: TextStyle(fontWeight: FontWeight.bold, fontSize: 13),
                          ),
                          Text(
                            '${_customerMustPayNow.toStringAsFixed(2)} ج.م',
                            style: const TextStyle(
                              fontWeight: FontWeight.bold,
                              fontSize: 16,
                              color: Colors.green,
                            ),
                          ),
                        ],
                      ),
                    ],
                  ),
                ),
                const SizedBox(height: 16),

                // كود الصيدلي المسلّم مستور كباسورد 🔒
                TextField(
                  controller: _delivererCodeController,
                  obscureText: true,
                  decoration: InputDecoration(
                    labelText: 'كود الصيدلي المسلّم (مستور كباسورد) 🔒 *',
                    prefixIcon: const Icon(Icons.lock_outline_rounded, size: 20),
                    border: OutlineInputBorder(borderRadius: BorderRadius.circular(14)),
                  ),
                ),
                const SizedBox(height: 24),

                ElevatedButton.icon(
                  onPressed: _isDelivering
                      ? null
                      : () async {
                          if (_selectedItemIds.isEmpty) {
                            setState(() => _errorMessage = 'يرجى اختيار صنف واحد على الأقل للتسليم');
                            return;
                          }
                          if (_delivererCodeController.text.trim().isEmpty) {
                            setState(() => _errorMessage = 'يرجى إدخال كود الصيدلي المسلّم');
                            return;
                          }

                          setState(() => _isDelivering = true);
                          final user = ref.read(authProvider).user;

                          final success = await ref
                              .read(pharmacyOrdersProvider.notifier)
                              .deliverOrder(
                                orderId: widget.order.id,
                                deliveredByCode: _delivererCodeController.text.trim(),
                                deliveredByName: user?.name ?? '',
                                deliveredItemIds: _selectedItemIds.toList(),
                                depositDeducted: _depositToDeduct,
                              );

                          if (mounted) {
                            setState(() => _isDelivering = false);
                            if (success) {
                              final messenger = ScaffoldMessenger.maybeOf(context);
                              Navigator.of(context).pop();
                              messenger?.showSnackBar(
                                const SnackBar(content: Text('✅ تم تسليم الأصناف وتسوية الحساب بنجاح')),
                              );

                              // طباعة إيصال التسليم الحراري
                              final currentUser = ref.read(authProvider).user;
                              ThermalBluetoothPrintService.instance.printDualOrderReceipt(
                                order: widget.order,
                                pharmacyName: currentUser?.branchName ?? 'صيدليات مداواة',
                                messenger: messenger,
                              );
                            }
                          }
                        },
                  style: ElevatedButton.styleFrom(
                    backgroundColor: Colors.green,
                    foregroundColor: Colors.white,
                    padding: const EdgeInsets.symmetric(vertical: 14),
                    shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
                  ),
                  icon: _isDelivering
                      ? const SizedBox(
                          width: 18,
                          height: 18,
                          child: CircularProgressIndicator(color: Colors.white, strokeWidth: 2),
                        )
                      : const Icon(Icons.check_circle_rounded),
                  label: const Text(
                    'تأكيد التسليم وطباعة إيصال الكاشير 🖨️',
                    style: TextStyle(fontWeight: FontWeight.bold, fontSize: 15),
                  ),
                ),
                const SizedBox(height: 30),
              ],
            ),
          ),
        ],
      ),
    );
  }
}
