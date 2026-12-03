import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:pharma_employee_app/core/constants/app_colors.dart';
import 'package:pharma_employee_app/presentation/providers/outstock/procurement_orders_provider.dart';

class ProcurementItemDecisionSheet extends ConsumerStatefulWidget {
  final String branchId;
  final String branchName;
  final String medicationName;
  final int requestedQuantity;
  final String unitType;
  final List<String> itemIds;

  const ProcurementItemDecisionSheet({
    super.key,
    required this.branchId,
    required this.branchName,
    required this.medicationName,
    required this.requestedQuantity,
    this.unitType = 'علبة',
    this.itemIds = const [],
  });

  @override
  ConsumerState<ProcurementItemDecisionSheet> createState() =>
      _ProcurementItemDecisionSheetState();
}

class _ProcurementItemDecisionSheetState
    extends ConsumerState<ProcurementItemDecisionSheet> {
  final _qtyController = TextEditingController();
  final _notesController = TextEditingController();
  final _substituteController = TextEditingController();
  final List<Map<String, dynamic>> _substitutes = [];

  String _selectedAction = 'available'; // 'available' | 'in_preparation' | 'unavailable'
  String _unavailableReason = 'نقص عام من الشركة المنتجة';
  bool _isSubmitting = false;

  final List<String> _commonUnavailableReasons = [
    'نقص عام من الشركة المنتجة',
    'نقص مستورد وموقوف جمارك',
    'تعديل تسعيرة ومسحوب من السوق',
    'نقص مؤقت ومتوقع توفيره خلال أيام',
    'غير متوفر لدى الموزعين المعتمدين',
  ];

  @override
  void initState() {
    super.initState();
    _qtyController.text = '${widget.requestedQuantity}';
  }

  @override
  void dispose() {
    _qtyController.dispose();
    _notesController.dispose();
    _substituteController.dispose();
    super.dispose();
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
                Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      'قرار المشتريات والتوريد',
                      style: TextStyle(
                        fontSize: 16,
                        fontWeight: FontWeight.bold,
                        color: isDark ? Colors.white : const Color(0xFF0F172A),
                      ),
                    ),
                    Text(
                      '${widget.branchName} · ${widget.medicationName}',
                      style: TextStyle(
                        fontSize: 11,
                        color: isDark ? Colors.white54 : const Color(0xFF64748B),
                      ),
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
                // مصفوفة الاختيار الثلاثية
                Row(
                  children: [
                    Expanded(
                      child: _buildDecisionOption(
                        title: 'متوفر ✅',
                        action: 'available',
                        color: Colors.green,
                      ),
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: _buildDecisionOption(
                        title: 'قيد التجهيز 🚚',
                        action: 'in_preparation',
                        color: Colors.indigo,
                      ),
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: _buildDecisionOption(
                        title: 'غير متوفر ❌',
                        action: 'unavailable',
                        color: Colors.red,
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 20),

                if (_selectedAction == 'available') ...[
                  TextField(
                    controller: _qtyController,
                    keyboardType: TextInputType.number,
                    decoration: InputDecoration(
                      labelText: 'الكمية التي تم توفيرها (علبة) *',
                      prefixIcon: const Icon(Icons.check_circle_outline_rounded, color: Colors.green),
                      border: OutlineInputBorder(borderRadius: BorderRadius.circular(14)),
                    ),
                  ),
                  const SizedBox(height: 12),
                  TextField(
                    controller: _notesController,
                    decoration: InputDecoration(
                      labelText: 'ملاحظات التوريد والتسليم للفرع',
                      prefixIcon: const Icon(Icons.notes_rounded),
                      border: OutlineInputBorder(borderRadius: BorderRadius.circular(14)),
                    ),
                  ),
                ] else if (_selectedAction == 'in_preparation') ...[
                  Container(
                    padding: const EdgeInsets.all(14),
                    decoration: BoxDecoration(
                      color: Colors.indigo.withValues(alpha: 0.08),
                      borderRadius: BorderRadius.circular(14),
                      border: Border.all(color: Colors.indigo.withValues(alpha: 0.2)),
                    ),
                    child: const Text(
                      '🚚 عند اختيار "قيد التجهيز"، يتم إبلاغ الفرع بأن الصنف محجوز لدى الموزع وجارٍ نقله مع الشحنة القادمة، مع قفل زر التسليم مؤقتاً.',
                      style: TextStyle(fontSize: 12, height: 1.4),
                    ),
                  ),
                  const SizedBox(height: 12),
                  TextField(
                    controller: _notesController,
                    decoration: InputDecoration(
                      labelText: 'ملاحظات الشحن وموعد التوريد المتوقع',
                      prefixIcon: const Icon(Icons.local_shipping_outlined),
                      border: OutlineInputBorder(borderRadius: BorderRadius.circular(14)),
                    ),
                  ),
                ] else ...[
                  // غير متوفر بالسوق
                  DropdownButtonFormField<String>(
                    initialValue: _unavailableReason,
                    decoration: InputDecoration(
                      labelText: 'سبب عدم التوفر بالسوق *',
                      border: OutlineInputBorder(borderRadius: BorderRadius.circular(14)),
                    ),
                    items: _commonUnavailableReasons
                        .map((r) => DropdownMenuItem(value: r, child: Text(r, style: const TextStyle(fontSize: 12.5))))
                        .toList(),
                    onChanged: (val) {
                      if (val != null) setState(() => _unavailableReason = val);
                    },
                  ),
                  const SizedBox(height: 16),

                  // اقتراح بديل دوائي
                  Row(
                    children: [
                      Expanded(
                        child: TextField(
                          controller: _substituteController,
                          decoration: InputDecoration(
                            labelText: 'اقتراح بديل أو مثيل دوائي',
                            hintText: 'اسم البديل المتاح بنفس المادة الفعالة',
                            prefixIcon: const Icon(Icons.alt_route_rounded, color: Colors.amber),
                            border: OutlineInputBorder(borderRadius: BorderRadius.circular(14)),
                          ),
                        ),
                      ),
                      const SizedBox(width: 8),
                      IconButton(
                        icon: const Icon(Icons.add_circle_rounded, color: AppColors.primary, size: 28),
                        onPressed: () {
                          final sub = _substituteController.text.trim();
                          if (sub.isNotEmpty) {
                            setState(() {
                              _substitutes.add({'name': sub});
                              _substituteController.clear();
                            });
                          }
                        },
                      ),
                    ],
                  ),
                  if (_substitutes.isNotEmpty) ...[
                    const SizedBox(height: 8),
                    Wrap(
                      spacing: 6,
                      children: _substitutes.map((s) => Chip(
                        label: Text(s['name'] ?? '', style: const TextStyle(fontSize: 11)),
                        deleteIcon: const Icon(Icons.close, size: 14),
                        onDeleted: () => setState(() => _substitutes.remove(s)),
                      )).toList(),
                    ),
                  ],
                ],
                const SizedBox(height: 28),

                ElevatedButton.icon(
                  onPressed: _isSubmitting
                      ? null
                      : () async {
                          setState(() => _isSubmitting = true);

                          final suppliedQty = int.tryParse(_qtyController.text.trim());
                          final notes = _selectedAction == 'unavailable'
                              ? '$_unavailableReason - ${_notesController.text.trim()}'
                              : _notesController.text.trim();

                          final success = await ref
                              .read(procurementOrdersProvider.notifier)
                              .takeItemAction(
                                branchId: widget.branchId,
                                medicationName: widget.medicationName,
                                action: _selectedAction,
                                unitType: widget.unitType,
                                notes: notes,
                                itemIds: widget.itemIds,
                                modifiedQuantity: suppliedQty,
                                substitutes: _substitutes,
                              );

                          if (mounted) {
                            setState(() => _isSubmitting = false);
                            if (success) {
                              Navigator.of(context).pop();
                              ScaffoldMessenger.of(context).showSnackBar(
                                const SnackBar(content: Text('✅ تم حفظ قرار المشتريات وإرساله للفرع لحظياً')),
                              );
                            }
                          }
                        },
                  style: ElevatedButton.styleFrom(
                    backgroundColor: _selectedAction == 'available'
                        ? Colors.green
                        : (_selectedAction == 'in_preparation' ? Colors.indigo : Colors.red),
                    foregroundColor: Colors.white,
                    padding: const EdgeInsets.symmetric(vertical: 14),
                    shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
                  ),
                  icon: _isSubmitting
                      ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(color: Colors.white, strokeWidth: 2))
                      : const Icon(Icons.send_rounded),
                  label: Text('تأكيد قرار المشتريات 🚀', style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 15)),
                ),
                const SizedBox(height: 30),
              ],
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildDecisionOption({
    required String title,
    required String action,
    required Color color,
  }) {
    final isSelected = _selectedAction == action;
    return InkWell(
      onTap: () => setState(() => _selectedAction = action),
      borderRadius: BorderRadius.circular(14),
      child: Container(
        padding: const EdgeInsets.symmetric(vertical: 12),
        decoration: BoxDecoration(
          color: isSelected ? color.withValues(alpha: 0.15) : Colors.transparent,
          borderRadius: BorderRadius.circular(14),
          border: Border.all(
            color: isSelected ? color : Colors.grey.withValues(alpha: 0.3),
            width: isSelected ? 2.0 : 1.0,
          ),
        ),
        child: Center(
          child: Text(
            title,
            style: TextStyle(
              fontSize: 12,
              fontWeight: FontWeight.bold,
              color: isSelected ? color : Colors.grey,
            ),
          ),
        ),
      ),
    );
  }
}
