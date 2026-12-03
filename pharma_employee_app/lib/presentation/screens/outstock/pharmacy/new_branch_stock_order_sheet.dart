import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:image_picker/image_picker.dart';
import 'package:pharma_employee_app/core/constants/app_colors.dart';
import 'package:pharma_employee_app/data/models/outstock/outstock_medication_model.dart';
import 'package:pharma_employee_app/data/models/outstock/outstock_order_model.dart';
import 'package:pharma_employee_app/presentation/providers/auth_provider.dart';
import 'package:pharma_employee_app/presentation/providers/outstock/outstock_workspace_provider.dart';
import 'package:pharma_employee_app/presentation/providers/outstock/pharmacy_orders_provider.dart';
import 'package:pharma_employee_app/presentation/widgets/dialogs/employee_code_auth_sheet.dart';

class NewBranchStockOrderSheet extends ConsumerStatefulWidget {
  final Map<String, dynamic>? prefilledData;

  const NewBranchStockOrderSheet({super.key, this.prefilledData});

  @override
  ConsumerState<NewBranchStockOrderSheet> createState() =>
      _NewBranchStockOrderSheetState();
}

class _NewBranchStockOrderSheetState
    extends ConsumerState<NewBranchStockOrderSheet> {
  final _medNameController = TextEditingController();
  final _qtyController = TextEditingController(text: '1');
  final _itemNoteController = TextEditingController();
  final _generalNotesController = TextEditingController();

  OutstockItemCategory? _selectedCategory;
  OutstockUrgency _urgency = OutstockUrgency.normal;
  String _orderReason = 'نواقص مخزون الصيدلية (عجز رفوف)';

  final List<Map<String, dynamic>> _items = [];
  bool _isSubmitting = false;
  String? _errorMessage;

  bool _isSearchingMed = false;
  List<OutstockMedicationModel> _medSuggestions = [];
  final ScrollController _medSuggestionsScrollController = ScrollController();

  String? _authenticatedEmployeeCode;
  String? _authenticatedEmployeeName;
  String? _itemImageBase64;

  @override
  void initState() {
    super.initState();
    final user = ref.read(authProvider).user;
    if (user != null) {
      _authenticatedEmployeeCode = user.code;
      _authenticatedEmployeeName = user.name;
    }

    final pref = widget.prefilledData;
    if (pref != null) {
      if (pref['medicationName'] != null) {
        _medNameController.text = pref['medicationName'].toString();
      }
      final cat = pref['category']?.toString();
      if (cat == 'cosmetics') {
        _selectedCategory = OutstockItemCategory.cosmetics;
      } else {
        _selectedCategory = OutstockItemCategory.medication;
      }
    }

    // إذا كان الحساب فرعاً مباشراً، نطلب التحقق من كود الموظف
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (user != null &&
          (user.isOutstockBranch || user.code == '00' || user.code.isEmpty)) {
        _promptEmployeeCode();
      }
    });
  }

  Future<void> _promptEmployeeCode() async {
    final emp = await EmployeeCodeAuthSheet.show(
      context,
      prompt: 'يرجى إدخال كود الموظف المسجل بنظام الموارد البشرية لتوثيق إرسال طلب بضاعة للفرع:',
      initialCode: _authenticatedEmployeeCode,
    );
    if (emp != null && mounted) {
      setState(() {
        _authenticatedEmployeeCode = emp['code']?.toString();
        _authenticatedEmployeeName = emp['name']?.toString();
      });
    }
  }

  @override
  void dispose() {
    _medNameController.dispose();
    _qtyController.dispose();
    _itemNoteController.dispose();
    _generalNotesController.dispose();
    _medSuggestionsScrollController.dispose();
    super.dispose();
  }

  Future<void> _searchMedications(String q) async {
    if (q.trim().length < 2) {
      setState(() => _medSuggestions = []);
      return;
    }
    setState(() => _isSearchingMed = true);
    final repo = ref.read(outstockRepositoryProvider);
    final meds = await repo.searchMedications(q);
    if (mounted) {
      setState(() {
        _isSearchingMed = false;
        _medSuggestions = meds;
      });
    }
  }

  Future<void> _pickItemImage({ImageSource source = ImageSource.camera}) async {
    try {
      final picker = ImagePicker();
      final picked = await picker.pickImage(
        source: source,
        imageQuality: 65,
        maxWidth: 1024,
        maxHeight: 1024,
      );
      if (picked != null) {
        final bytes = await File(picked.path).readAsBytes();
        setState(() {
          _itemImageBase64 = base64Encode(bytes);
        });
      }
    } catch (e) {
      debugPrint('⚠️ [BranchStock] Error picking image: $e');
    }
  }

  void _showImageSourcePicker({Function(String?)? onCustomSelected}) {
    showModalBottomSheet(
      context: context,
      backgroundColor: Colors.transparent,
      builder: (ctx) => Container(
        padding: const EdgeInsets.all(20),
        decoration: BoxDecoration(
          color: Theme.of(ctx).cardTheme.color ?? Colors.white,
          borderRadius: const BorderRadius.vertical(top: Radius.circular(20)),
        ),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            const Text(
              'إرفاق صورة للصنف 📷',
              style: TextStyle(fontWeight: FontWeight.bold, fontSize: 15),
            ),
            const SizedBox(height: 16),
            Row(
              mainAxisAlignment: MainAxisAlignment.spaceEvenly,
              children: [
                ElevatedButton.icon(
                  onPressed: () async {
                    Navigator.pop(ctx);
                    if (onCustomSelected != null) {
                      final picker = ImagePicker();
                      final p = await picker.pickImage(source: ImageSource.camera, imageQuality: 65);
                      if (p != null) {
                        final b = await File(p.path).readAsBytes();
                        onCustomSelected(base64Encode(b));
                      }
                    } else {
                      _pickItemImage(source: ImageSource.camera);
                    }
                  },
                  icon: const Icon(Icons.camera_alt_rounded),
                  label: const Text('الكاميرا'),
                ),
                OutlinedButton.icon(
                  onPressed: () async {
                    Navigator.pop(ctx);
                    if (onCustomSelected != null) {
                      final picker = ImagePicker();
                      final p = await picker.pickImage(source: ImageSource.gallery, imageQuality: 65);
                      if (p != null) {
                        final b = await File(p.path).readAsBytes();
                        onCustomSelected(base64Encode(b));
                      }
                    } else {
                      _pickItemImage(source: ImageSource.gallery);
                    }
                  },
                  icon: const Icon(Icons.photo_library_rounded),
                  label: const Text('المعرض'),
                ),
                if ((onCustomSelected != null) || _itemImageBase64 != null)
                  TextButton.icon(
                    onPressed: () {
                      Navigator.pop(ctx);
                      if (onCustomSelected != null) {
                        onCustomSelected(null);
                      } else {
                        setState(() => _itemImageBase64 = null);
                      }
                    },
                    icon: const Icon(Icons.delete_rounded, color: Colors.red),
                    label: const Text('حذف', style: TextStyle(color: Colors.red)),
                  ),
              ],
            ),
          ],
        ),
      ),
    );
  }

  void _addItemToList() {
    final name = _medNameController.text.trim();
    final qty = int.tryParse(_qtyController.text.trim()) ?? 1;

    if (name.isEmpty) {
      setState(() => _errorMessage = 'يرجى إدخال اسم الصنف أو الدواء');
      return;
    }
    if (_selectedCategory == null) {
      setState(
        () => _errorMessage =
            '⚠️ تحديد نوع الصنف إلزامي: اختر هل هو دواء أم مستحضر تجميل',
      );
      return;
    }

    setState(() {
      _items.add({
        'medication_name': name,
        'quantity': qty,
        'unit_type': 'علبة',
        'category': _selectedCategory!.value,
        'notes': _itemNoteController.text.trim(),
        if (_itemImageBase64 != null) 'image_base64': _itemImageBase64,
        if (_itemImageBase64 != null) 'imageUrl': _itemImageBase64,
      });
      _medNameController.clear();
      _qtyController.text = '1';
      _itemNoteController.clear();
      _selectedCategory = null;
      _itemImageBase64 = null;
      _errorMessage = null;
      _medSuggestions = [];
    });
  }

  void _showEditItemSheet(int index) {
    if (index < 0 || index >= _items.length) return;
    final itm = _items[index];
    final nameCtrl = TextEditingController(text: itm['medication_name']?.toString() ?? '');
    final qtyCtrl = TextEditingController(text: (itm['quantity'] ?? 1).toString());
    final noteCtrl = TextEditingController(text: itm['notes']?.toString() ?? '');
    var editCategory = itm['category'] == 'cosmetics'
        ? OutstockItemCategory.cosmetics
        : OutstockItemCategory.medication;
    String? itemImg = itm['image_base64'] ?? itm['imageUrl'];

    showModalBottomSheet(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.transparent,
      builder: (ctx) {
        final isDark = Theme.of(ctx).brightness == Brightness.dark;
        return StatefulBuilder(
          builder: (ctx, setModalState) {
            return Container(
              padding: EdgeInsets.only(
                top: 20,
                left: 20,
                right: 20,
                bottom: MediaQuery.of(ctx).viewInsets.bottom + 20,
              ),
              decoration: BoxDecoration(
                color: isDark ? const Color(0xFF0F172A) : Colors.white,
                borderRadius: const BorderRadius.vertical(top: Radius.circular(24)),
              ),
              child: SingleChildScrollView(
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Row(
                      mainAxisAlignment: MainAxisAlignment.spaceBetween,
                      children: [
                        const Text(
                          'تعديل الصنف في الطلب ✏️',
                          style: TextStyle(
                            fontSize: 16,
                            fontWeight: FontWeight.bold,
                          ),
                        ),
                        IconButton(
                          icon: const Icon(Icons.close_rounded),
                          onPressed: () => Navigator.pop(ctx),
                        ),
                      ],
                    ),
                    const Divider(),
                    const SizedBox(height: 10),
                    Row(
                      children: [
                        Expanded(
                          child: ChoiceChip(
                            label: const Center(child: Text('💊 دواء علاج')),
                            selected: editCategory == OutstockItemCategory.medication,
                            selectedColor: const Color(0xFF0284C7).withValues(alpha: 0.2),
                            onSelected: (val) {
                              if (val) setModalState(() => editCategory = OutstockItemCategory.medication);
                            },
                          ),
                        ),
                        const SizedBox(width: 8),
                        Expanded(
                          child: ChoiceChip(
                            label: const Center(child: Text('💄 مستحضرات')),
                            selected: editCategory == OutstockItemCategory.cosmetics,
                            selectedColor: Colors.pinkAccent.withValues(alpha: 0.2),
                            onSelected: (val) {
                              if (val) setModalState(() => editCategory = OutstockItemCategory.cosmetics);
                            },
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 12),

                    // إرفاق وتعديل صورة الصنف
                    Row(
                      children: [
                        if (itemImg != null) ...[
                          ClipRRect(
                            borderRadius: BorderRadius.circular(8),
                            child: Image.memory(
                              base64Decode(itemImg!),
                              width: 44,
                              height: 44,
                              fit: BoxFit.cover,
                            ),
                          ),
                          const SizedBox(width: 10),
                        ],
                        Expanded(
                          child: OutlinedButton.icon(
                            onPressed: () {
                              _showImageSourcePicker(
                                onCustomSelected: (b64) {
                                  setModalState(() => itemImg = b64);
                                },
                              );
                            },
                            icon: const Icon(Icons.camera_alt_outlined, size: 16),
                            label: Text(itemImg != null ? 'تغيير صورة الصنف 📷' : 'إرفاق صورة للصنف 📷'),
                          ),
                        ),
                        if (itemImg != null)
                          IconButton(
                            tooltip: 'حذف الصورة',
                            icon: const Icon(Icons.delete_outline, color: Colors.red),
                            onPressed: () => setModalState(() => itemImg = null),
                          ),
                      ],
                    ),
                    const SizedBox(height: 12),

                    TextField(
                      controller: nameCtrl,
                      decoration: InputDecoration(
                        labelText: 'اسم الصنف / الدواء',
                        border: OutlineInputBorder(borderRadius: BorderRadius.circular(10)),
                      ),
                    ),
                    const SizedBox(height: 12),
                    TextField(
                      controller: qtyCtrl,
                      keyboardType: TextInputType.number,
                      decoration: InputDecoration(
                        labelText: 'الكمية المطلوبة (علب)',
                        border: OutlineInputBorder(borderRadius: BorderRadius.circular(10)),
                      ),
                    ),
                    const SizedBox(height: 12),
                    TextField(
                      controller: noteCtrl,
                      decoration: InputDecoration(
                        labelText: 'ملاحظة الصنف (اختياري)',
                        border: OutlineInputBorder(borderRadius: BorderRadius.circular(10)),
                      ),
                    ),
                    const SizedBox(height: 16),
                    ElevatedButton.icon(
                      style: ElevatedButton.styleFrom(
                        backgroundColor: const Color(0xFF0284C7),
                        foregroundColor: Colors.white,
                        padding: const EdgeInsets.symmetric(vertical: 12),
                        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
                      ),
                      icon: const Icon(Icons.check_circle_rounded),
                      label: const Text(
                        'حفظ التعديلات',
                        style: TextStyle(fontWeight: FontWeight.bold, fontSize: 14),
                      ),
                      onPressed: () {
                        final newName = nameCtrl.text.trim();
                        final newQty = int.tryParse(qtyCtrl.text.trim()) ?? 1;
                        if (newName.isEmpty) return;
                        setState(() {
                          _items[index] = {
                            'medication_name': newName,
                            'quantity': newQty,
                            'unit_type': 'علبة',
                            'category': editCategory.value,
                            'notes': noteCtrl.text.trim(),
                            'image_base64': ?itemImg,
                            'imageUrl': ?itemImg,
                          };
                        });
                        Navigator.pop(ctx);
                      },
                    ),
                  ],
                ),
              ),
            );
          },
        );
      },
    );
  }

  Future<void> _submitOrder() async {
    if (_items.isEmpty) {
      setState(() => _errorMessage = 'يرجى إضافة صنف واحد على الأقل للطلب');
      return;
    }

    if (_authenticatedEmployeeCode == null ||
        _authenticatedEmployeeCode!.isEmpty) {
      await _promptEmployeeCode();
      if (_authenticatedEmployeeCode == null ||
          _authenticatedEmployeeCode!.isEmpty) {
        setState(
          () => _errorMessage = '⚠️ يلزم التحقق من كود الموظف لإرسال الطلب',
        );
        return;
      }
    }

    setState(() {
      _isSubmitting = true;
      _errorMessage = null;
    });

    final user = ref.read(authProvider).user;
    final currentWs = ref.read(outstockWorkspaceProvider).currentWorkspace;
    final bId = currentWs?.assignedBranchId ?? user?.assignedOutstockBranchId ?? user?.branchId ?? 'main';
    final bName = currentWs?.assignedBranchName ?? user?.branchName ?? 'الفرع المعتمد';

    final repo = ref.read(outstockRepositoryProvider);
    final order = await repo.createBranchStockOrder(
      branchId: bId,
      branchName: bName,
      orderReceiverCode: _authenticatedEmployeeCode!,
      orderReceiverName: _authenticatedEmployeeName ?? user?.name ?? '',
      urgency: _urgency,
      items: _items,
    );

    if (mounted) {
      setState(() => _isSubmitting = false);
      if (order != null) {
        ref.read(pharmacyOrdersProvider.notifier).loadOrders(silent: true);
        Navigator.of(context).pop();
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            backgroundColor: const Color(0xFF0284C7),
            content: Text(
              '✅ تم إرسال طلب نواقص الفرع #${order.orderNumber} لإدارة المشتريات بنجاح',
            ),
          ),
        );
      } else {
        setState(() => _errorMessage = 'تعذر إرسال الطلب، يرجى المحاولة ثانية');
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final user = ref.watch(authProvider).user;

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

          // Header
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
                        color: const Color(0xFF0284C7).withValues(alpha: 0.12),
                        borderRadius: BorderRadius.circular(12),
                      ),
                      child: const Icon(
                        Icons.inventory_2_rounded,
                        color: Color(0xFF0284C7),
                        size: 22,
                      ),
                    ),
                    const SizedBox(width: 10),
                    Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Row(
                          children: [
                            Text(
                              'طلب بضاعة / نواقص خاصة بالفرع',
                              style: TextStyle(
                                fontSize: 15,
                                fontWeight: FontWeight.bold,
                                color: isDark
                                    ? Colors.white
                                    : const Color(0xFF0F172A),
                              ),
                            ),
                            const SizedBox(width: 6),
                            Container(
                              padding: const EdgeInsets.symmetric(
                                horizontal: 6,
                                vertical: 2,
                              ),
                              decoration: BoxDecoration(
                                color: const Color(0xFF0284C7)
                                    .withValues(alpha: 0.15),
                                borderRadius: BorderRadius.circular(6),
                              ),
                              child: const Text(
                                'مخزون الفرع الداخلي 🏢',
                                style: TextStyle(
                                  fontSize: 9.5,
                                  fontWeight: FontWeight.bold,
                                  color: Color(0xFF0284C7),
                                ),
                              ),
                            ),
                          ],
                        ),
                        Text(
                          'طلب أدوية ومستحضرات لسد عجز الفرع - يتم الإرسال للمشتريات مباشرة',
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
                IconButton(
                  icon: const Icon(Icons.close_rounded),
                  onPressed: () => Navigator.of(context).pop(),
                ),
              ],
            ),
          ),
          const Divider(height: 20),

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
                      border: Border.all(
                        color: Colors.red.withValues(alpha: 0.3),
                      ),
                    ),
                    child: Row(
                      children: [
                        const Icon(
                          Icons.error_outline_rounded,
                          color: Colors.red,
                          size: 16,
                        ),
                        const SizedBox(width: 8),
                        Expanded(
                          child: Text(
                            _errorMessage!,
                            style: const TextStyle(
                              color: Colors.red,
                              fontSize: 11.5,
                              fontWeight: FontWeight.bold,
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),

                // شريط بيانات الفرع والموظف الموثق
                Container(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 14,
                    vertical: 10,
                  ),
                  decoration: BoxDecoration(
                    color: const Color(0xFF0284C7).withValues(alpha: 0.08),
                    borderRadius: BorderRadius.circular(14),
                    border: Border.all(
                      color: const Color(0xFF0284C7).withValues(alpha: 0.25),
                    ),
                  ),
                  child: Row(
                    children: [
                      const Icon(
                        Icons.storefront_rounded,
                        color: Color(0xFF0284C7),
                        size: 18,
                      ),
                      const SizedBox(width: 6),
                      Text(
                        'الفرع الطالب: ${user?.branchName ?? 'الفرع الرئيسي'}',
                        style: const TextStyle(
                          fontSize: 12,
                          fontWeight: FontWeight.bold,
                          color: Color(0xFF0284C7),
                        ),
                      ),
                      const Spacer(),
                      const Icon(
                        Icons.verified_user_rounded,
                        color: Colors.green,
                        size: 16,
                      ),
                      const SizedBox(width: 4),
                      Text(
                        'الموظف: ${_authenticatedEmployeeName ?? user?.name ?? '---'} (كود: ${_authenticatedEmployeeCode ?? '00'})',
                        style: const TextStyle(
                          fontSize: 11.5,
                          fontWeight: FontWeight.bold,
                        ),
                      ),
                      const SizedBox(width: 8),
                      InkWell(
                        onTap: _promptEmployeeCode,
                        child: Container(
                          padding: const EdgeInsets.symmetric(
                            horizontal: 8,
                            vertical: 3,
                          ),
                          decoration: BoxDecoration(
                            color: const Color(0xFF0284C7)
                                .withValues(alpha: 0.15),
                            borderRadius: BorderRadius.circular(6),
                          ),
                          child: const Text(
                            'تغيير 🔄',
                            style: TextStyle(
                              fontSize: 11,
                              fontWeight: FontWeight.bold,
                              color: Color(0xFF0284C7),
                            ),
                          ),
                        ),
                      ),
                    ],
                  ),
                ),
                const SizedBox(height: 14),

                // سبب الطلب ومستوى الاستعجال
                Row(
                  children: [
                    Expanded(
                      flex: 6,
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          const Text(
                            'سبب / غرض الطلب:',
                            style: TextStyle(
                              fontSize: 11.5,
                              fontWeight: FontWeight.bold,
                            ),
                          ),
                          const SizedBox(height: 4),
                          DropdownButtonFormField<String>(
                            initialValue: _orderReason,
                            decoration: InputDecoration(
                              contentPadding: const EdgeInsets.symmetric(
                                horizontal: 10,
                                vertical: 8,
                              ),
                              border: OutlineInputBorder(
                                borderRadius: BorderRadius.circular(10),
                              ),
                            ),
                            items: const [
                              DropdownMenuItem(
                                value: 'نواقص مخزون الصيدلية (عجز رفوف)',
                                child: Text(
                                  'نواقص مخزون الصيدلية (عجز رفوف)',
                                  style: TextStyle(fontSize: 11.5),
                                ),
                              ),
                              DropdownMenuItem(
                                value: 'طلب مستعجل لتلبية طلبات عملاء',
                                child: Text(
                                  'طلب مستعجل لتلبية طلبات عملاء',
                                  style: TextStyle(fontSize: 11.5),
                                ),
                              ),
                              DropdownMenuItem(
                                value: 'تغذية دورية للمخزون الاستراتيجي',
                                child: Text(
                                  'تغذية دورية للمخزون الاستراتيجي',
                                  style: TextStyle(fontSize: 11.5),
                                ),
                              ),
                            ],
                            onChanged: (val) {
                              if (val != null) {
                                setState(() => _orderReason = val);
                              }
                            },
                          ),
                        ],
                      ),
                    ),
                    const SizedBox(width: 10),
                    Expanded(
                      flex: 4,
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          const Text(
                            'مستوى الاستعجال:',
                            style: TextStyle(
                              fontSize: 11.5,
                              fontWeight: FontWeight.bold,
                            ),
                          ),
                          const SizedBox(height: 4),
                          Row(
                            children: [
                              ChoiceChip(
                                label: const Text(
                                  'عادي 📦',
                                  style: TextStyle(fontSize: 11),
                                ),
                                selected: _urgency == OutstockUrgency.normal,
                                onSelected: (_) => setState(
                                  () => _urgency = OutstockUrgency.normal,
                                ),
                              ),
                              const SizedBox(width: 4),
                              ChoiceChip(
                                label: const Text(
                                  'عاجل ⚡',
                                  style: TextStyle(fontSize: 11),
                                ),
                                selected: _urgency == OutstockUrgency.urgent,
                                selectedColor: Colors.amber.withValues(
                                  alpha: 0.3,
                                ),
                                onSelected: (_) => setState(
                                  () => _urgency = OutstockUrgency.urgent,
                                ),
                              ),
                            ],
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 16),

                // بطاقة إدخال الصنف
                Container(
                  padding: const EdgeInsets.all(14),
                  decoration: BoxDecoration(
                    color: isDark
                        ? const Color(0xFF1E293B)
                        : const Color(0xFFF8FAFC),
                    borderRadius: BorderRadius.circular(16),
                    border: Border.all(
                      color: isDark ? Colors.white12 : const Color(0xFFE2E8F0),
                    ),
                  ),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      Row(
                        mainAxisAlignment: MainAxisAlignment.spaceBetween,
                        children: [
                          Row(
                            children: [
                              const Icon(
                                Icons.edit_note_rounded,
                                color: Color(0xFF0284C7),
                                size: 18,
                              ),
                              const SizedBox(width: 6),
                              Text(
                                'الأصناف المطلوبة للفرع (${_items.length})',
                                style: const TextStyle(
                                  fontSize: 13,
                                  fontWeight: FontWeight.bold,
                                ),
                              ),
                            ],
                          ),
                          Container(
                            padding: const EdgeInsets.symmetric(
                              horizontal: 8,
                              vertical: 2,
                            ),
                            decoration: BoxDecoration(
                              color: const Color(0xFF0284C7)
                                  .withValues(alpha: 0.1),
                              borderRadius: BorderRadius.circular(6),
                            ),
                            child: const Text(
                              'الطلب بالعلبة الكاملة 📦',
                              style: TextStyle(
                                fontSize: 10.5,
                                color: Color(0xFF0284C7),
                                fontWeight: FontWeight.bold,
                              ),
                            ),
                          ),
                        ],
                      ),
                      const SizedBox(height: 12),

                      // نوع الصنف إلزامي
                      Row(
                        children: [
                          const Text(
                            'نوع الصنف: *',
                            style: TextStyle(
                              fontSize: 11.5,
                              fontWeight: FontWeight.bold,
                            ),
                          ),
                          const SizedBox(width: 8),
                          Expanded(
                            child: ChoiceChip(
                              label: const Center(child: Text('💊 دواء')),
                              selected:
                                  _selectedCategory ==
                                  OutstockItemCategory.medication,
                              selectedColor: const Color(0xFF0284C7)
                                  .withValues(alpha: 0.2),
                              labelStyle: TextStyle(
                                fontSize: 11.5,
                                fontWeight: FontWeight.bold,
                                color:
                                    _selectedCategory ==
                                        OutstockItemCategory.medication
                                    ? const Color(0xFF0284C7)
                                    : Colors.grey,
                              ),
                              onSelected: (val) {
                                setState(
                                  () => _selectedCategory = val
                                      ? OutstockItemCategory.medication
                                      : null,
                                );
                              },
                            ),
                          ),
                          const SizedBox(width: 8),
                          Expanded(
                            child: ChoiceChip(
                              label: const Center(child: Text('💄 مستحضرات')),
                              selected:
                                  _selectedCategory ==
                                  OutstockItemCategory.cosmetics,
                              selectedColor: Colors.pinkAccent.withValues(
                                alpha: 0.2,
                              ),
                              labelStyle: TextStyle(
                                fontSize: 11.5,
                                fontWeight: FontWeight.bold,
                                color:
                                    _selectedCategory ==
                                        OutstockItemCategory.cosmetics
                                    ? Colors.pinkAccent
                                    : Colors.grey,
                              ),
                              onSelected: (val) {
                                setState(
                                  () => _selectedCategory = val
                                      ? OutstockItemCategory.cosmetics
                                      : null,
                                );
                              },
                            ),
                          ),
                        ],
                      ),
                      const SizedBox(height: 10),

                      // اسم الصنف مع Autocomplete
                      TextField(
                        controller: _medNameController,
                        decoration: InputDecoration(
                          labelText: 'اسم الصنف / المستحضر *',
                          hintText: 'ابحث باسم الدواء، المادة الفعالة، أو الباركود...',
                          hintStyle: const TextStyle(fontSize: 11),
                          prefixIcon: const Icon(
                            Icons.search_rounded,
                            size: 20,
                          ),
                          suffixIcon: Row(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              if (_isSearchingMed)
                                const SizedBox(
                                  width: 16,
                                  height: 16,
                                  child: Padding(
                                    padding: EdgeInsets.all(12),
                                    child: CircularProgressIndicator(
                                      strokeWidth: 2,
                                    ),
                                  ),
                                ),
                              IconButton(
                                icon: Icon(
                                  _itemImageBase64 != null
                                      ? Icons.check_circle_rounded
                                      : Icons.camera_alt_outlined,
                                  color: _itemImageBase64 != null
                                      ? Colors.green
                                      : const Color(0xFF0284C7),
                                  size: 22,
                                ),
                                tooltip: 'إرفاق صورة للصنف 📷',
                                onPressed: _showImageSourcePicker,
                              ),
                            ],
                          ),
                          border: OutlineInputBorder(
                            borderRadius: BorderRadius.circular(12),
                          ),
                          filled: true,
                          fillColor: isDark
                              ? const Color(0xFF0F172A)
                              : Colors.white,
                        ),
                        onChanged: _searchMedications,
                      ),
                      if (_itemImageBase64 != null)
                        Container(
                          margin: const EdgeInsets.only(top: 8),
                          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
                          decoration: BoxDecoration(
                            color: Colors.green.withValues(alpha: 0.08),
                            borderRadius: BorderRadius.circular(10),
                            border: Border.all(color: Colors.green.withValues(alpha: 0.3)),
                          ),
                          child: Row(
                            children: [
                              ClipRRect(
                                borderRadius: BorderRadius.circular(8),
                                child: Image.memory(
                                  base64Decode(_itemImageBase64!),
                                  width: 44,
                                  height: 44,
                                  fit: BoxFit.cover,
                                ),
                              ),
                              const SizedBox(width: 10),
                              const Expanded(
                                child: Text(
                                  'تم إرفاق صورة العلبة / الصنف 📷',
                                  style: TextStyle(
                                    color: Colors.green,
                                    fontSize: 11.5,
                                    fontWeight: FontWeight.bold,
                                  ),
                                ),
                              ),
                              IconButton(
                                icon: const Icon(Icons.close_rounded, color: Colors.red, size: 20),
                                tooltip: 'حذف الصورة',
                                onPressed: () => setState(() => _itemImageBase64 = null),
                              ),
                            ],
                          ),
                        ),
                      if (_medSuggestions.isNotEmpty)
                        Container(
                          margin: const EdgeInsets.only(top: 6),
                          constraints: const BoxConstraints(maxHeight: 260),
                          decoration: BoxDecoration(
                            color: isDark
                                ? const Color(0xFF0F172A)
                                : Colors.white,
                            borderRadius: BorderRadius.circular(12),
                            border: Border.all(
                              color: AppColors.primary.withValues(alpha: 0.35),
                              width: 1.2,
                            ),
                            boxShadow: [
                              BoxShadow(
                                color: Colors.black.withValues(alpha: 0.1),
                                blurRadius: 10,
                                offset: const Offset(0, 4),
                              ),
                            ],
                          ),
                          child: RawScrollbar(
                            controller: _medSuggestionsScrollController,
                            thumbVisibility: true,
                            thickness: 4.5,
                            radius: const Radius.circular(8),
                            thumbColor: AppColors.primary.withValues(alpha: 0.6),
                            child: ListView.separated(
                              controller: _medSuggestionsScrollController,
                              shrinkWrap: true,
                              padding: const EdgeInsets.symmetric(vertical: 4),
                              physics: const AlwaysScrollableScrollPhysics(),
                              itemCount: _medSuggestions.length,
                              separatorBuilder: (_, _) => Divider(
                                height: 1,
                                thickness: 0.6,
                                color: isDark ? Colors.white10 : const Color(0xFFF1F5F9),
                              ),
                              itemBuilder: (context, idx) {
                                final s = _medSuggestions[idx];
                                return ListTile(
                                  dense: true,
                                  leading: Icon(
                                    s.category == OutstockItemCategory.cosmetics
                                        ? Icons.brush_rounded
                                        : Icons.medication_rounded,
                                    color: s.category == OutstockItemCategory.cosmetics
                                        ? Colors.pinkAccent
                                        : const Color(0xFF0284C7),
                                    size: 18,
                                  ),
                                  title: Text(
                                    s.name,
                                    style: const TextStyle(
                                      fontSize: 12,
                                      fontWeight: FontWeight.bold,
                                    ),
                                  ),
                                  subtitle: s.activeIngredient != null && s.activeIngredient!.isNotEmpty
                                      ? Text(
                                          s.activeIngredient!,
                                          style: const TextStyle(
                                            fontSize: 10,
                                            color: Colors.grey,
                                          ),
                                          maxLines: 1,
                                        )
                                      : null,
                                  trailing: s.price > 0
                                      ? Text(
                                          '${s.price.toStringAsFixed(1)} ج.م',
                                          style: const TextStyle(
                                            fontSize: 11,
                                            fontWeight: FontWeight.bold,
                                            color: Colors.green,
                                          ),
                                        )
                                      : null,
                                  onTap: () {
                                    _medNameController.text = s.name;
                                    setState(() {
                                      _selectedCategory = s.category;
                                      _medSuggestions = [];
                                    });
                                  },
                                );
                              },
                            ),
                          ),
                        ),
                      const SizedBox(height: 10),

                      // الكمية والملاحظة
                      Row(
                        children: [
                          Expanded(
                            flex: 4,
                            child: TextField(
                              controller: _qtyController,
                              keyboardType: TextInputType.number,
                              decoration: InputDecoration(
                                labelText: 'الكمية المطلوبة *',
                                suffixText: 'علبة كاملة',
                                border: OutlineInputBorder(
                                  borderRadius: BorderRadius.circular(12),
                                ),
                                filled: true,
                                fillColor: isDark
                                    ? const Color(0xFF0F172A)
                                    : Colors.white,
                              ),
                            ),
                          ),
                          const SizedBox(width: 10),
                          Expanded(
                            flex: 6,
                            child: TextField(
                              controller: _itemNoteController,
                              decoration: InputDecoration(
                                labelText: 'ملاحظة للصنف (اختياري)',
                                hintText: 'تشغيلة حديثة / شركة محددة...',
                                hintStyle: const TextStyle(fontSize: 10.5),
                                border: OutlineInputBorder(
                                  borderRadius: BorderRadius.circular(12),
                                ),
                                filled: true,
                                fillColor: isDark
                                    ? const Color(0xFF0F172A)
                                    : Colors.white,
                              ),
                            ),
                          ),
                        ],
                      ),
                      const SizedBox(height: 12),

                      ElevatedButton.icon(
                        onPressed: _addItemToList,
                        style: ElevatedButton.styleFrom(
                          backgroundColor: const Color(0xFF0284C7),
                          foregroundColor: Colors.white,
                          padding: const EdgeInsets.symmetric(vertical: 10),
                          shape: RoundedRectangleBorder(
                            borderRadius: BorderRadius.circular(10),
                          ),
                        ),
                        icon: const Icon(Icons.add_rounded, size: 18),
                        label: const Text(
                          '+ إضافة صنف آخر للقائمة',
                          style: TextStyle(
                            fontWeight: FontWeight.bold,
                            fontSize: 12.5,
                          ),
                        ),
                      ),
                    ],
                  ),
                ),
                const SizedBox(height: 14),

                // قائمة الأصناف المضافة
                if (_items.isNotEmpty) ...[
                  ..._items.asMap().entries.map((entry) {
                    final idx = entry.key;
                    final itm = entry.value;
                    return Container(
                      margin: const EdgeInsets.only(bottom: 6),
                      padding: const EdgeInsets.symmetric(
                        horizontal: 12,
                        vertical: 8,
                      ),
                      decoration: BoxDecoration(
                        color: isDark ? const Color(0xFF1E293B) : Colors.white,
                        borderRadius: BorderRadius.circular(12),
                        border: Border.all(
                          color: isDark
                              ? Colors.white12
                              : const Color(0xFFE2E8F0),
                        ),
                      ),
                      child: Row(
                        children: [
                          if (itm['image_base64'] != null && itm['image_base64'].toString().isNotEmpty)
                            ClipRRect(
                              borderRadius: BorderRadius.circular(6),
                              child: Image.memory(
                                base64Decode(itm['image_base64']),
                                width: 38,
                                height: 38,
                                fit: BoxFit.cover,
                              ),
                            )
                          else
                            Text(
                              itm['category'] == 'cosmetics' ? '💄' : '💊',
                              style: const TextStyle(fontSize: 16),
                            ),
                          const SizedBox(width: 8),
                          Expanded(
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text(
                                  '${itm['medication_name']} (${itm['quantity']} علبة)',
                                  style: const TextStyle(
                                    fontWeight: FontWeight.bold,
                                    fontSize: 12.5,
                                  ),
                                ),
                                if (itm['notes'] != null &&
                                    itm['notes'].toString().isNotEmpty)
                                  Text(
                                    itm['notes'],
                                    style: const TextStyle(
                                      fontSize: 10,
                                      color: Colors.grey,
                                    ),
                                  ),
                              ],
                            ),
                          ),
                          IconButton(
                            tooltip: 'تعديل الصنف ✏️',
                            icon: const Icon(
                              Icons.edit_outlined,
                              color: Color(0xFF0284C7),
                              size: 18,
                            ),
                            onPressed: () => _showEditItemSheet(idx),
                          ),
                          IconButton(
                            tooltip: 'حذف الصنف 🗑️',
                            icon: const Icon(
                              Icons.delete_outline_rounded,
                              color: Colors.red,
                              size: 18,
                            ),
                            onPressed: () =>
                                setState(() => _items.removeAt(idx)),
                          ),
                        ],
                      ),
                    );
                  }),
                  const SizedBox(height: 12),
                ],

                // ملاحظات عامة للمشتريات
                TextField(
                  controller: _generalNotesController,
                  maxLines: 2,
                  decoration: InputDecoration(
                    labelText: 'ملاحظات عامة لقسم المشتريات:',
                    hintText: 'أي تفاصيل أو توجيهات تود إبلاغ إدارة المشتريات بها بخصوص هذا الطلب...',
                    hintStyle: const TextStyle(fontSize: 11),
                    border: OutlineInputBorder(
                      borderRadius: BorderRadius.circular(12),
                    ),
                    filled: true,
                    fillColor: isDark ? const Color(0xFF1E293B) : Colors.white,
                  ),
                ),
                const SizedBox(height: 16),

                // زر الإرسال النهائي
                ElevatedButton.icon(
                  onPressed: _isSubmitting ? null : _submitOrder,
                  style: ElevatedButton.styleFrom(
                    backgroundColor: const Color(0xFF0284C7),
                    foregroundColor: Colors.white,
                    padding: const EdgeInsets.symmetric(vertical: 14),
                    shape: RoundedRectangleBorder(
                      borderRadius: BorderRadius.circular(14),
                    ),
                  ),
                  icon: _isSubmitting
                      ? const SizedBox(
                          width: 18,
                          height: 18,
                          child: CircularProgressIndicator(
                            color: Colors.white,
                            strokeWidth: 2,
                          ),
                        )
                      : const Icon(Icons.send_rounded),
                  label: const Text(
                    'إرسال طلب الفرع للمشتريات 🚀',
                    style: TextStyle(fontWeight: FontWeight.bold, fontSize: 14),
                  ),
                ),
                const SizedBox(height: 8),
                const Center(
                  child: Text(
                    '✅ سيتم توجيه الأصناف فورياً لمسؤولي الأدوية ومستحضرات التجميل بالمشتريات',
                    style: TextStyle(
                      fontSize: 10,
                      color: Colors.green,
                      fontWeight: FontWeight.bold,
                    ),
                  ),
                ),
                const SizedBox(height: 24),
              ],
            ),
          ),
        ],
      ),
    );
  }
}
