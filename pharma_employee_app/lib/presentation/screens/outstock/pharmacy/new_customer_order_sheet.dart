import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:image_picker/image_picker.dart';
import 'package:intl/intl.dart';
import 'package:pharma_employee_app/core/constants/app_colors.dart';
import 'package:pharma_employee_app/data/models/outstock/outstock_medication_model.dart';
import 'package:pharma_employee_app/data/models/outstock/outstock_order_model.dart';
import 'package:pharma_employee_app/presentation/providers/auth_provider.dart';
import 'package:pharma_employee_app/presentation/providers/outstock/new_order_form_provider.dart';
import 'package:pharma_employee_app/presentation/providers/outstock/outstock_workspace_provider.dart';
import 'package:pharma_employee_app/presentation/providers/outstock/pharmacy_orders_provider.dart';
import 'package:pharma_employee_app/core/services/delivery_zones_service.dart';
import 'package:pharma_employee_app/core/services/thermal_bluetooth_print_service.dart';
import 'package:pharma_employee_app/presentation/widgets/dialogs/employee_code_auth_sheet.dart';

class NewCustomerOrderSheet extends ConsumerStatefulWidget {
  final OutstockOrderModel? orderToEdit;
  final Map<String, dynamic>? prefilledData;

  const NewCustomerOrderSheet({
    super.key,
    this.orderToEdit,
    this.prefilledData,
  });

  @override
  ConsumerState<NewCustomerOrderSheet> createState() =>
      _NewCustomerOrderSheetState();
}

class _NewCustomerOrderSheetState extends ConsumerState<NewCustomerOrderSheet> {
  final _phoneController = TextEditingController();
  final _nameController = TextEditingController();
  final _addressController = TextEditingController();
  final _medNameController = TextEditingController();
  final _qtyController = TextEditingController(text: '1');
  final _priceController = TextEditingController(text: '0');
  final _minPriceController = TextEditingController();
  final _maxPriceController = TextEditingController();
  final _depositController = TextEditingController(text: '0');
  final _splitCashController = TextEditingController(text: '0');
  final _splitElecController = TextEditingController(text: '0');
  final _discountController = TextEditingController(text: '0');
  final _receiverCodeController = TextEditingController();
  final _notesController = TextEditingController();
  final ScrollController _medSuggestionsScrollController = ScrollController();

  // ⚠️ تحديد نوع الصنف إلزامي من الصيدلي (لا يوجد افتراضي)
  OutstockItemCategory? _selectedCategory;

  bool _showPriceRange = false;
  String? _selectedZone;
  List<String> _zones = DeliveryZonesService.defaultZones;
  bool _isDiscountAllowed = true;

  bool _isSearchingMed = false;
  List<OutstockMedicationModel> _medSuggestions = [];
  bool _isScanningPrescription = false;
  String? _itemImageBase64;

  bool _isSearchingCustomer = false;
  String? _matchedCustomerInfo;
  String? _authenticatedPharmacistName;
  String? _authenticatedPharmacistCode;
  Timer? _phoneDebounce;

  String _toStdDigits(String input) {
    const arabic = '٠١٢٣٤٥٦٧٨٩';
    const english = '0123456789';
    var res = input;
    for (int i = 0; i < arabic.length; i++) {
      res = res.replaceAll(arabic[i], english[i]);
    }
    return res.replaceAll(RegExp(r'\D'), '').trim();
  }

  void _onPhoneChanged(String val) {
    final cleanPhone = _toStdDigits(val);
    ref.read(newOrderFormProvider.notifier).setCustomerPhone(cleanPhone);

    _phoneDebounce?.cancel();
    if (cleanPhone.length >= 10) {
      _phoneDebounce = Timer(const Duration(milliseconds: 300), () async {
        setState(() => _isSearchingCustomer = true);
        try {
          final customers = await ref
              .read(outstockRepositoryProvider)
              .getCustomers(search: cleanPhone, phone: cleanPhone);
          if (!mounted) return;
          if (customers.isNotEmpty) {
            final c = customers.first;
            _nameController.text = c.name;
            ref.read(newOrderFormProvider.notifier).setCustomerName(c.name);
            if (c.address != null && c.address!.isNotEmpty) {
              _addressController.text = c.address!;
              ref
                  .read(newOrderFormProvider.notifier)
                  .setCustomerAddress(c.address!);
            }
            if (c.zone != null && c.zone!.isNotEmpty) {
              setState(() => _selectedZone = c.zone);
              ref.read(newOrderFormProvider.notifier).setSelectedZone(c.zone!);
            }
            ref.read(newOrderFormProvider.notifier).setMatchedCustomer(c);
            setState(() {
              _matchedCustomerInfo = '${c.name} (${c.totalOrders} طلبات)';
            });
          } else {
            setState(() => _matchedCustomerInfo = null);
          }
        } catch (_) {
          // ignore
        } finally {
          if (mounted) setState(() => _isSearchingCustomer = false);
        }
      });
    } else {
      setState(() => _matchedCustomerInfo = null);
    }
  }

  Future<void> _changePharmacist() async {
    final emp = await EmployeeCodeAuthSheet.show(
      context,
      prompt: 'يرجى إدخال كود الموظف المسجل بنظام الموارد البشرية لتوثيق طلب العميل:',
      initialCode: _authenticatedPharmacistCode ?? _receiverCodeController.text,
    );
    if (emp != null && mounted) {
      final code = emp['code']?.toString() ?? '';
      final name = emp['name']?.toString() ?? '';
      setState(() {
        _authenticatedPharmacistCode = code;
        _authenticatedPharmacistName = name;
        _receiverCodeController.text = code;
      });
      ref.read(newOrderFormProvider.notifier).setReceiverCode(code, name);
    }
  }

  Future<void> _loadDeliveryZones() async {
    try {
      final list = await DeliveryZonesService.instance.getDeliveryZones();
      if (mounted && list.isNotEmpty) {
        setState(() {
          _zones = list;
          if (_selectedZone != null && !_zones.contains(_selectedZone)) {
            _zones.add(_selectedZone!);
          }
        });
      }
    } catch (_) {}
  }

  Future<void> _checkBranchDiscountPermissions() async {
    try {
      final user = ref.read(authProvider).user;
      final currentWs = ref.read(outstockWorkspaceProvider).currentWorkspace;
      final branchId =
          currentWs?.assignedBranchId ??
          user?.assignedOutstockBranchId ??
          user?.branchId ??
          'main';
      final repo = ref.read(outstockRepositoryProvider);
      final perms = await repo.getBranchPermissions();
      if (perms != null && mounted) {
        final bp = perms['branchPermissions'] as Map<String, dynamic>?;
        final generalLock = perms['generalDisableDiscounts'] == true;
        bool isAllowed = true;
        if (generalLock) {
          isAllowed = false;
        } else if (bp != null && bp.containsKey(branchId)) {
          final bConf = bp[branchId];
          if (bConf is Map && bConf['allowCustomerDiscount'] == false) {
            isAllowed = false;
          }
        }
        setState(() {
          _isDiscountAllowed = isAllowed;
        });
        ref.read(newOrderFormProvider.notifier).setDiscountAllowed(isAllowed);
      }
    } catch (_) {}
  }

  @override
  void initState() {
    super.initState();
    final user = ref.read(authProvider).user;
    if (user != null) {
      _authenticatedPharmacistCode = user.code;
      _authenticatedPharmacistName = user.name;
      _receiverCodeController.text = user.code;
      ref
          .read(newOrderFormProvider.notifier)
          .setReceiverCode(user.code, user.name);
    }

    _loadDeliveryZones();
    _checkBranchDiscountPermissions();

    if (widget.orderToEdit != null) {
      final ord = widget.orderToEdit!;
      WidgetsBinding.instance.addPostFrameCallback((_) {
        ref.read(newOrderFormProvider.notifier).loadFromOrder(ord);
        _phoneController.text = ord.customerPhone;
        _nameController.text = ord.customerName;
        _addressController.text = ord.customerAddress ?? '';
        _notesController.text = ord.notes ?? '';
        _depositController.text = ord.depositPaid.toString();
        setState(() {
          _selectedZone = ord.zone;
          if (_selectedZone != null && !_zones.contains(_selectedZone)) {
            _zones.add(_selectedZone!);
          }
        });
      });
    } else if (widget.prefilledData != null) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        final p = widget.prefilledData!;
        if (p['phone'] != null) {
          final ph = p['phone'].toString();
          _phoneController.text = ph;
          ref.read(newOrderFormProvider.notifier).setCustomerPhone(ph);
        }
        if (p['name'] != null) {
          final nm = p['name'].toString();
          _nameController.text = nm;
          ref.read(newOrderFormProvider.notifier).setCustomerName(nm);
        }
        if (p['address'] != null) {
          final ad = p['address'].toString();
          _addressController.text = ad;
          ref.read(newOrderFormProvider.notifier).setCustomerAddress(ad);
        }
        if (p['zone'] != null) {
          final zn = p['zone'].toString();
          setState(() {
            _selectedZone = zn;
            if (!_zones.contains(zn)) _zones.add(zn);
          });
          ref.read(newOrderFormProvider.notifier).setSelectedZone(zn);
        }
        if (p['medicationName'] != null) {
          final medName = p['medicationName'].toString().trim();
          _medNameController.text = medName;
          final q = int.tryParse(p['quantity']?.toString() ?? '1') ?? 1;
          _qtyController.text = q.toString();
          final catStr = p['category']?.toString();
          final cat = (catStr != null && catStr.trim().isNotEmpty)
              ? OutstockItemCategory.fromString(catStr)
              : null;
          setState(() => _selectedCategory = cat);
          double parsedPrice = 0.0;
          if (p['price'] != null) {
            final pr = double.tryParse(p['price'].toString()) ?? 0.0;
            if (pr > 0) {
              parsedPrice = pr;
              _priceController.text = pr.toStringAsFixed(2);
            }
          }

          // 🛍️ إضافة الصنف فورياً لجدول أصناف الطلب مع السعر المعتمد من المشتريات
          if (medName.isNotEmpty) {
            ref
                .read(newOrderFormProvider.notifier)
                .addItem(
                  medicationName: medName,
                  quantity: q,
                  category: cat,
                  price: parsedPrice,
                  isPriceEstimated: parsedPrice <= 0,
                  notes: p['notes']?.toString() ?? '',
                );
          }
        }
        if (p['deposit'] != null) {
          final dep = double.tryParse(p['deposit'].toString()) ?? 0.0;
          _depositController.text = dep.toString();
          ref.read(newOrderFormProvider.notifier).setDepositPaid(dep);
        }
        if (p['notes'] != null) {
          _notesController.text = p['notes'].toString();
          ref
              .read(newOrderFormProvider.notifier)
              .setNotes(p['notes'].toString());
        }
      });
    }
  }

  @override
  void dispose() {
    _phoneDebounce?.cancel();
    _phoneController.dispose();
    _nameController.dispose();
    _addressController.dispose();
    _medNameController.dispose();
    _qtyController.dispose();
    _priceController.dispose();
    _minPriceController.dispose();
    _maxPriceController.dispose();
    _depositController.dispose();
    _splitCashController.dispose();
    _splitElecController.dispose();
    _discountController.dispose();
    _receiverCodeController.dispose();
    _notesController.dispose();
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

  Future<void> _pickItemImage() async {
    final picker = ImagePicker();
    final picked = await picker.pickImage(
      source: ImageSource.camera,
      imageQuality: 60,
    );
    if (picked != null) {
      final bytes = await File(picked.path).readAsBytes();
      setState(() {
        _itemImageBase64 = base64Encode(bytes);
      });
    }
  }

  Future<void> _scanPrescriptionCamera() async {
    final picker = ImagePicker();
    final picked = await picker.pickImage(
      source: ImageSource.camera,
      imageQuality: 75,
    );
    if (picked == null) return;

    setState(() => _isScanningPrescription = true);
    try {
      final bytes = await File(picked.path).readAsBytes();
      final base64Image = base64Encode(bytes);
      final repo = ref.read(outstockRepositoryProvider);
      final aiItems = await repo.scanPrescriptionAI(base64Image);

      if (aiItems.isNotEmpty) {
        for (final item in aiItems) {
          final name = item['name']?.toString() ?? '';
          final qty = int.tryParse(item['quantity']?.toString() ?? '1') ?? 1;
          if (name.isNotEmpty) {
            ref
                .read(newOrderFormProvider.notifier)
                .addItem(
                  medicationName: name,
                  quantity: qty,
                  category: OutstockItemCategory.medication,
                );
          }
        }
        if (mounted) {
          ScaffoldMessenger.of(context).showSnackBar(
            SnackBar(
              content: Text(
                '✅ تم استخراج (${aiItems.length}) أصناف من الروشتة بواسطة AI',
              ),
            ),
          );
        }
      }
    } catch (_) {}
    if (mounted) setState(() => _isScanningPrescription = false);
  }

  /// ✏️ نافذة تعديل بيانات الصنف بعد إضافته للسلة
  void _showEditItemSheet(int index, DraftOrderItem item) {
    final editNameController = TextEditingController(text: item.medicationName);
    final editQtyController = TextEditingController(
      text: item.quantity.toString(),
    );
    final editPriceController = TextEditingController(
      text: item.price > 0 ? item.price.toStringAsFixed(2) : '0',
    );
    final editMinPriceController = TextEditingController(
      text: item.minPrice != null ? item.minPrice.toString() : '',
    );
    final editMaxPriceController = TextEditingController(
      text: item.maxPrice != null ? item.maxPrice.toString() : '',
    );
    final editNotesController = TextEditingController(text: item.notes);
    OutstockItemCategory? editCategory = item.category;
    bool editShowPriceRange =
        item.isPriceEstimated ||
        (item.minPrice != null && item.maxPrice != null);
    String editUnitType = item.unitType;

    showModalBottomSheet(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.transparent,
      builder: (ctx) => StatefulBuilder(
        builder: (modalCtx, setModalState) {
          final isDark = Theme.of(ctx).brightness == Brightness.dark;
          return Padding(
            padding: EdgeInsets.only(
              bottom: MediaQuery.of(ctx).viewInsets.bottom,
            ),
            child: Container(
              decoration: BoxDecoration(
                color: isDark ? const Color(0xFF1E293B) : Colors.white,
                borderRadius: const BorderRadius.vertical(
                  top: Radius.circular(24),
                ),
              ),
              padding: const EdgeInsets.fromLTRB(20, 16, 20, 24),
              child: SingleChildScrollView(
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Center(
                      child: Container(
                        width: 40,
                        height: 4,
                        decoration: BoxDecoration(
                          color: Colors.grey.withValues(alpha: 0.3),
                          borderRadius: BorderRadius.circular(2),
                        ),
                      ),
                    ),
                    const SizedBox(height: 14),
                    Row(
                      children: [
                        Container(
                          padding: const EdgeInsets.all(8),
                          decoration: BoxDecoration(
                            color: AppColors.primary.withValues(alpha: 0.12),
                            borderRadius: BorderRadius.circular(10),
                          ),
                          child: const Icon(
                            Icons.edit_note_rounded,
                            color: AppColors.primary,
                            size: 22,
                          ),
                        ),
                        const SizedBox(width: 10),
                        const Expanded(
                          child: Text(
                            'تعديل بيانات الصنف بالسلة ✏️',
                            style: TextStyle(
                              fontSize: 15,
                              fontWeight: FontWeight.bold,
                            ),
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 16),
                    TextField(
                      controller: editNameController,
                      decoration: InputDecoration(
                        labelText: 'اسم الصنف *',
                        prefixIcon: const Icon(
                          Icons.medication_rounded,
                          size: 20,
                        ),
                        border: OutlineInputBorder(
                          borderRadius: BorderRadius.circular(12),
                        ),
                      ),
                    ),
                    const SizedBox(height: 12),
                    Wrap(
                      spacing: 6,
                      runSpacing: 6,
                      children: [
                        ChoiceChip(
                          label: const Text('💊 دواء بشري', style: TextStyle(fontSize: 11.5)),
                          selected:
                              editCategory == OutstockItemCategory.medication,
                          selectedColor: const Color(0xFF059669)
                              .withValues(alpha: 0.2),
                          onSelected: (val) {
                            setModalState(
                              () => editCategory = val
                                  ? OutstockItemCategory.medication
                                  : null,
                            );
                          },
                        ),
                        ChoiceChip(
                          label: const Text('🩺 مستلزمات', style: TextStyle(fontSize: 11.5)),
                          selected:
                              editCategory == OutstockItemCategory.medicalSupplies,
                          selectedColor: const Color(0xFF0284C7)
                              .withValues(alpha: 0.2),
                          onSelected: (val) {
                            setModalState(
                              () => editCategory = val
                                  ? OutstockItemCategory.medicalSupplies
                                  : null,
                            );
                          },
                        ),
                        ChoiceChip(
                          label: const Text('📄 ورقيات', style: TextStyle(fontSize: 11.5)),
                          selected:
                              editCategory == OutstockItemCategory.paperwork,
                          selectedColor: const Color(0xFFD97706)
                              .withValues(alpha: 0.2),
                          onSelected: (val) {
                            setModalState(
                              () => editCategory = val
                                  ? OutstockItemCategory.paperwork
                                  : null,
                            );
                          },
                        ),
                        ChoiceChip(
                          label: const Text('💄 مستحضر تجميل', style: TextStyle(fontSize: 11.5)),
                          selected:
                              editCategory == OutstockItemCategory.cosmetics,
                          selectedColor: const Color(0xFF9333EA)
                              .withValues(alpha: 0.2),
                          onSelected: (val) {
                            setModalState(
                              () => editCategory = val
                                  ? OutstockItemCategory.cosmetics
                                  : null,
                            );
                          },
                        ),
                      ],
                    ),
                    const SizedBox(height: 12),
                    if (!editShowPriceRange)
                      Row(
                        children: [
                          Expanded(
                            child: TextField(
                              controller: editQtyController,
                              keyboardType: TextInputType.number,
                              decoration: InputDecoration(
                                labelText: 'الكمية ($editUnitType)',
                                border: OutlineInputBorder(
                                  borderRadius: BorderRadius.circular(12),
                                ),
                              ),
                            ),
                          ),
                          const SizedBox(width: 8),
                          Expanded(
                            child: TextField(
                              controller: editPriceController,
                              keyboardType: TextInputType.number,
                              decoration: InputDecoration(
                                labelText: 'السعر للوحدة (ج.م)',
                                border: OutlineInputBorder(
                                  borderRadius: BorderRadius.circular(12),
                                ),
                              ),
                            ),
                          ),
                        ],
                      )
                    else
                      TextField(
                        controller: editQtyController,
                        keyboardType: TextInputType.number,
                        decoration: InputDecoration(
                          labelText: 'الكمية ($editUnitType)',
                          prefixIcon: const Icon(
                            Icons.inventory_2_outlined,
                            size: 20,
                          ),
                          border: OutlineInputBorder(
                            borderRadius: BorderRadius.circular(12),
                          ),
                        ),
                      ),
                    const SizedBox(height: 8),
                    SwitchListTile.adaptive(
                      contentPadding: EdgeInsets.zero,
                      title: const Text(
                        'تحديد نطاق سعر تقريبي (من - إلى)',
                        style: TextStyle(
                          fontSize: 12.5,
                          fontWeight: FontWeight.bold,
                        ),
                      ),
                      value: editShowPriceRange,
                      onChanged: (val) {
                        setModalState(() {
                          editShowPriceRange = val;
                          if (val) {
                            editPriceController.text = '0';
                          } else {
                            editMinPriceController.clear();
                            editMaxPriceController.clear();
                          }
                        });
                      },
                    ),
                    if (editShowPriceRange) ...[
                      Row(
                        children: [
                          Expanded(
                            child: TextField(
                              controller: editMinPriceController,
                              keyboardType: TextInputType.number,
                              decoration: InputDecoration(
                                labelText: 'سعر تقريبي (من ج.م) *',
                                border: OutlineInputBorder(
                                  borderRadius: BorderRadius.circular(12),
                                ),
                              ),
                            ),
                          ),
                          const SizedBox(width: 8),
                          Expanded(
                            child: TextField(
                              controller: editMaxPriceController,
                              keyboardType: TextInputType.number,
                              decoration: InputDecoration(
                                labelText: 'سعر تقريبي (إلى ج.م) *',
                                border: OutlineInputBorder(
                                  borderRadius: BorderRadius.circular(12),
                                ),
                              ),
                            ),
                          ),
                        ],
                      ),
                      const SizedBox(height: 10),
                    ],
                    TextField(
                      controller: editNotesController,
                      decoration: InputDecoration(
                        labelText: 'ملاحظات الصنف (اختياري)',
                        prefixIcon: const Icon(
                          Icons.note_alt_outlined,
                          size: 20,
                        ),
                        border: OutlineInputBorder(
                          borderRadius: BorderRadius.circular(12),
                        ),
                      ),
                    ),
                    const SizedBox(height: 18),
                    ElevatedButton(
                      style: ElevatedButton.styleFrom(
                        backgroundColor: AppColors.primary,
                        foregroundColor: Colors.white,
                        padding: const EdgeInsets.symmetric(vertical: 12),
                        shape: RoundedRectangleBorder(
                          borderRadius: BorderRadius.circular(12),
                        ),
                      ),
                      onPressed: () {
                        final ok = ref
                            .read(newOrderFormProvider.notifier)
                            .updateItem(
                              index: index,
                              medicationName: editNameController.text.trim(),
                              quantity:
                                  int.tryParse(editQtyController.text.trim()) ??
                                  1,
                              category: editCategory,
                              price: editShowPriceRange
                                  ? 0.0
                                  : (double.tryParse(
                                          editPriceController.text.trim(),
                                        ) ??
                                        0.0),
                              isPriceEstimated: editShowPriceRange,
                              minPrice: editShowPriceRange
                                  ? double.tryParse(
                                      editMinPriceController.text.trim(),
                                    )
                                  : null,
                              maxPrice: editShowPriceRange
                                  ? double.tryParse(
                                      editMaxPriceController.text.trim(),
                                    )
                                  : null,
                              unitType: editUnitType,
                              notes: editNotesController.text.trim(),
                            );
                        if (ok) {
                          HapticFeedback.lightImpact();
                          Navigator.pop(ctx);
                          ScaffoldMessenger.of(context).showSnackBar(
                            const SnackBar(
                              content: Text('✅ تم تحديث بيانات الصنف بنجاح'),
                              backgroundColor: Colors.green,
                              duration: Duration(seconds: 2),
                            ),
                          );
                        } else {
                          final err = ref
                              .read(newOrderFormProvider)
                              .errorMessage;
                          if (err != null) {
                            ScaffoldMessenger.of(context).showSnackBar(
                              SnackBar(
                                content: Text(err),
                                backgroundColor: Colors.red,
                              ),
                            );
                          }
                        }
                      },
                      child: const Text(
                        'حفظ التعديلات ✅',
                        style: TextStyle(
                          fontWeight: FontWeight.bold,
                          fontSize: 13,
                        ),
                      ),
                    ),
                  ],
                ),
              ),
            ),
          );
        },
      ),
    );
  }

  Future<void> _selectDeliveryDate() async {
    final now = DateTime.now();
    final picked = await showDatePicker(
      context: context,
      initialDate: now,
      firstDate: now,
      lastDate: now.add(const Duration(days: 30)),
    );
    if (picked != null) {
      ref.read(newOrderFormProvider.notifier).setExpectedDeliveryDate(picked);
    }
  }

  @override
  Widget build(BuildContext context) {
    final formState = ref.watch(newOrderFormProvider);
    final isDark = Theme.of(context).brightness == Brightness.dark;

    return Container(
      decoration: BoxDecoration(
        color: isDark ? const Color(0xFF0F172A) : Colors.white,
        borderRadius: const BorderRadius.vertical(top: Radius.circular(28)),
      ),
      child: Column(
        children: [
          // Drag Handle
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
                        color: AppColors.primary.withValues(alpha: 0.12),
                        borderRadius: BorderRadius.circular(12),
                      ),
                      child: const Icon(
                        Icons.person_add_alt_1_rounded,
                        color: AppColors.primary,
                        size: 22,
                      ),
                    ),
                    const SizedBox(width: 10),
                    Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          widget.orderToEdit != null
                              ? 'تعديل طلب العميل #${widget.orderToEdit!.orderNumber}'
                              : 'تسجيل طلب عميل جديد',
                          style: TextStyle(
                            fontSize: 16,
                            fontWeight: FontWeight.bold,
                            color: isDark
                                ? Colors.white
                                : const Color(0xFF0F172A),
                          ),
                        ),
                        Text(
                          'نظام النواقص ومتابعة التوريد',
                          style: TextStyle(
                            fontSize: 11,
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
          const Divider(height: 24),

          // Content Scroll
          Expanded(
            child: ListView(
              padding: const EdgeInsets.symmetric(horizontal: 20),
              children: [
                if (formState.errorMessage != null)
                  Container(
                    margin: const EdgeInsets.only(bottom: 14),
                    padding: const EdgeInsets.all(12),
                    decoration: BoxDecoration(
                      color: Colors.red.withValues(alpha: 0.1),
                      borderRadius: BorderRadius.circular(12),
                      border: Border.all(
                        color: Colors.red.withValues(alpha: 0.3),
                      ),
                    ),
                    child: Row(
                      children: [
                        const Icon(
                          Icons.error_outline_rounded,
                          color: Colors.red,
                          size: 18,
                        ),
                        const SizedBox(width: 8),
                        Expanded(
                          child: Text(
                            formState.errorMessage!,
                            style: const TextStyle(
                              color: Colors.red,
                              fontSize: 12,
                              fontWeight: FontWeight.bold,
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),

                // شريط توثيق كود الموظف
                Container(
                  margin: const EdgeInsets.only(bottom: 12),
                  padding: const EdgeInsets.symmetric(
                    horizontal: 14,
                    vertical: 10,
                  ),
                  decoration: BoxDecoration(
                    color: const Color(0xFF0284C7).withValues(alpha: 0.08),
                    borderRadius: BorderRadius.circular(12),
                    border: Border.all(
                      color: const Color(0xFF0284C7).withValues(alpha: 0.25),
                    ),
                  ),
                  child: Row(
                    children: [
                      const Icon(
                        Icons.verified_user_rounded,
                        color: Color(0xFF0284C7),
                        size: 18,
                      ),
                      const SizedBox(width: 8),
                      Expanded(
                        child: Text(
                          'الموظف مرسل الطلب: ${_authenticatedPharmacistName ?? 'صيدلي الفرع'} (كود: ${_authenticatedPharmacistCode ?? _receiverCodeController.text})',
                          style: const TextStyle(
                            fontSize: 12,
                            fontWeight: FontWeight.bold,
                            color: Color(0xFF0284C7),
                          ),
                        ),
                      ),
                      InkWell(
                        onTap: _changePharmacist,
                        child: Container(
                          padding: const EdgeInsets.symmetric(
                            horizontal: 8,
                            vertical: 4,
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

                // 1. بيانات العميل والتسليم
                _buildSectionHeader(
                  '1. بيانات العميل والتسليم',
                  Icons.location_on_outlined,
                ),
                const SizedBox(height: 10),
                TextField(
                  controller: _phoneController,
                  keyboardType: TextInputType.phone,
                  maxLength: 11,
                  decoration: InputDecoration(
                    labelText: 'رقم هاتف العميل (11 رقماً حصراً) *',
                    hintText: '01XXXXXXXXX',
                    prefixIcon: const Icon(Icons.phone_rounded, size: 20),
                    suffixIcon: _isSearchingCustomer
                        ? const SizedBox(
                            width: 16,
                            height: 16,
                            child: Padding(
                              padding: EdgeInsets.all(12),
                              child: CircularProgressIndicator(strokeWidth: 2),
                            ),
                          )
                        : (_matchedCustomerInfo != null
                              ? const Icon(
                                  Icons.check_circle_rounded,
                                  color: Colors.green,
                                  size: 20,
                                )
                              : null),
                    counterText: '',
                    border: OutlineInputBorder(
                      borderRadius: BorderRadius.circular(14),
                    ),
                  ),
                  onChanged: _onPhoneChanged,
                ),
                if (_matchedCustomerInfo != null) ...[
                  const SizedBox(height: 6),
                  Container(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 10,
                      vertical: 6,
                    ),
                    decoration: BoxDecoration(
                      color: Colors.green.withValues(alpha: 0.1),
                      borderRadius: BorderRadius.circular(8),
                      border: Border.all(
                        color: Colors.green.withValues(alpha: 0.25),
                      ),
                    ),
                    child: Row(
                      children: [
                        const Icon(
                          Icons.person_pin_rounded,
                          color: Colors.green,
                          size: 16,
                        ),
                        const SizedBox(width: 6),
                        Expanded(
                          child: Text(
                            'تم التعرف على العميل المركزي: $_matchedCustomerInfo',
                            style: const TextStyle(
                              fontSize: 11,
                              fontWeight: FontWeight.bold,
                              color: Colors.green,
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),
                ],
                const SizedBox(height: 10),
                TextField(
                  controller: _nameController,
                  decoration: InputDecoration(
                    labelText: 'اسم العميل ثلاثي *',
                    prefixIcon: const Icon(Icons.person_rounded, size: 20),
                    border: OutlineInputBorder(
                      borderRadius: BorderRadius.circular(14),
                    ),
                  ),
                  onChanged: (val) => ref
                      .read(newOrderFormProvider.notifier)
                      .setCustomerName(val),
                ),
                const SizedBox(height: 10),

                // اختيار طريقة الاستلام (فرع vs توصيل)
                Row(
                  children: [
                    const Text(
                      'طريقة الاستلام: ',
                      style: TextStyle(
                        fontWeight: FontWeight.bold,
                        fontSize: 12.5,
                      ),
                    ),
                    const Spacer(),
                    ChoiceChip(
                      label: const Text('استلام بالفرع 🏢'),
                      selected: formState.deliveryOption == 'pickup',
                      onSelected: (_) => ref
                          .read(newOrderFormProvider.notifier)
                          .setDeliveryOption('pickup'),
                    ),
                    const SizedBox(width: 8),
                    ChoiceChip(
                      label: const Text('توصيل للمنزل 🛵'),
                      selected: formState.deliveryOption == 'delivery',
                      onSelected: (_) => ref
                          .read(newOrderFormProvider.notifier)
                          .setDeliveryOption('delivery'),
                    ),
                  ],
                ),
                const SizedBox(height: 10),

                // المنطقة والعنوان
                DropdownButtonFormField<String>(
                  initialValue: _selectedZone,
                  decoration: InputDecoration(
                    labelText: 'المنطقة / الحي المعتمد للتسليم *',
                    prefixIcon: const Icon(Icons.map_rounded, size: 20),
                    border: OutlineInputBorder(
                      borderRadius: BorderRadius.circular(14),
                    ),
                  ),
                  items: _zones
                      .map(
                        (z) => DropdownMenuItem(
                          value: z,
                          child: Text(
                            z,
                            style: const TextStyle(fontSize: 12.5),
                          ),
                        ),
                      )
                      .toList(),
                  onChanged: (val) {
                    setState(() => _selectedZone = val);
                    if (val != null) {
                      ref
                          .read(newOrderFormProvider.notifier)
                          .setSelectedZone(val);
                    }
                  },
                ),
                const SizedBox(height: 10),
                TextField(
                  controller: _addressController,
                  decoration: InputDecoration(
                    labelText: 'العنوان التفصيلي / الشارع / رقم العقار والشقة',
                    prefixIcon: const Icon(Icons.home_work_outlined, size: 20),
                    border: OutlineInputBorder(
                      borderRadius: BorderRadius.circular(14),
                    ),
                  ),
                  onChanged: (val) => ref
                      .read(newOrderFormProvider.notifier)
                      .setCustomerAddress(val),
                ),
                const SizedBox(height: 10),

                // تاريخ وفترة الاستلام المتوقعة
                Row(
                  children: [
                    Expanded(
                      child: OutlinedButton.icon(
                        onPressed: _selectDeliveryDate,
                        style: OutlinedButton.styleFrom(
                          padding: const EdgeInsets.symmetric(vertical: 12),
                          shape: RoundedRectangleBorder(
                            borderRadius: BorderRadius.circular(12),
                          ),
                        ),
                        icon: const Icon(
                          Icons.calendar_today_rounded,
                          size: 16,
                        ),
                        label: Text(
                          formState.expectedDeliveryDate != null
                              ? DateFormat('yyyy/MM/dd')
                                    .format(formState.expectedDeliveryDate!)
                              : 'تاريخ الاستلام 📅',
                          style: const TextStyle(fontSize: 11),
                        ),
                      ),
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: DropdownButtonFormField<String>(
                        initialValue: formState.expectedDeliveryTimeSlot,
                        decoration: InputDecoration(
                          labelText: 'وقت الاستلام',
                          contentPadding: const EdgeInsets.symmetric(
                            horizontal: 10,
                            vertical: 10,
                          ),
                          border: OutlineInputBorder(
                            borderRadius: BorderRadius.circular(12),
                          ),
                        ),
                        items: const [
                          DropdownMenuItem(
                            value: 'بأسرع وقت ⚡',
                            child: Text(
                              'بأسرع وقت ⚡',
                              style: TextStyle(fontSize: 11),
                            ),
                          ),
                          DropdownMenuItem(
                            value: 'دورة الصباح (10-14)',
                            child: Text(
                              'صباحاً ☀️',
                              style: TextStyle(fontSize: 11),
                            ),
                          ),
                          DropdownMenuItem(
                            value: 'دورة المساء (18-22)',
                            child: Text(
                              'مساءً 🌙',
                              style: TextStyle(fontSize: 11),
                            ),
                          ),
                        ],
                        onChanged: (val) {
                          if (val != null) {
                            ref
                                .read(newOrderFormProvider.notifier)
                                .setExpectedDeliveryTimeSlot(val);
                          }
                        },
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 20),

                // 2. الأصناف المطلوبة
                Row(
                  mainAxisAlignment: MainAxisAlignment.spaceBetween,
                  children: [
                    _buildSectionHeader(
                      '2. الأصناف المطلوبة',
                      Icons.medication_rounded,
                    ),
                    ElevatedButton.icon(
                      onPressed: _isScanningPrescription
                          ? null
                          : _scanPrescriptionCamera,
                      style: ElevatedButton.styleFrom(
                        backgroundColor: const Color(0xFF6366F1),
                        foregroundColor: Colors.white,
                        padding: const EdgeInsets.symmetric(
                          horizontal: 10,
                          vertical: 6,
                        ),
                        shape: RoundedRectangleBorder(
                          borderRadius: BorderRadius.circular(12),
                        ),
                      ),
                      icon: _isScanningPrescription
                          ? const SizedBox(
                              width: 14,
                              height: 14,
                              child: CircularProgressIndicator(
                                strokeWidth: 2,
                                color: Colors.white,
                              ),
                            )
                          : const Icon(Icons.camera_alt_rounded, size: 16),
                      label: const Text(
                        'مسح الروشتة AI',
                        style: TextStyle(
                          fontSize: 11,
                          fontWeight: FontWeight.bold,
                        ),
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 10),

                // بطاقة إضافة صنف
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
                      TextField(
                        controller: _medNameController,
                        decoration: InputDecoration(
                          labelText: 'اسم الدواء أو المستحضر *',
                          prefixIcon: const Icon(
                            Icons.search_rounded,
                            size: 20,
                          ),
                          suffixIcon: _isSearchingMed
                              ? const SizedBox(
                                  width: 16,
                                  height: 16,
                                  child: Padding(
                                    padding: EdgeInsets.all(10),
                                    child: CircularProgressIndicator(
                                      strokeWidth: 2,
                                    ),
                                  ),
                                )
                              : null,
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
                            thumbColor: AppColors.primary.withValues(
                              alpha: 0.6,
                            ),
                            child: ListView.separated(
                              controller: _medSuggestionsScrollController,
                              shrinkWrap: true,
                              padding: const EdgeInsets.symmetric(vertical: 4),
                              physics: const AlwaysScrollableScrollPhysics(),
                              itemCount: _medSuggestions.length,
                              separatorBuilder: (_, _) => Divider(
                                height: 1,
                                thickness: 0.6,
                                color: isDark
                                    ? Colors.white10
                                    : const Color(0xFFF1F5F9),
                              ),
                              itemBuilder: (context, idx) {
                                final s = _medSuggestions[idx];
                                return ListTile(
                                  dense: true,
                                  leading: Icon(
                                    s.category == OutstockItemCategory.cosmetics
                                        ? Icons.brush_rounded
                                        : Icons.medication_rounded,
                                    color:
                                        s.category ==
                                            OutstockItemCategory.cosmetics
                                        ? Colors.pinkAccent
                                        : const Color(0xFF0284C7),
                                    size: 18,
                                  ),
                                  title: Text(
                                    s.name,
                                    style: const TextStyle(
                                      fontSize: 12.5,
                                      fontWeight: FontWeight.bold,
                                    ),
                                  ),
                                  subtitle:
                                      s.activeIngredient != null &&
                                          s.activeIngredient!.isNotEmpty
                                      ? Text(
                                          s.activeIngredient!,
                                          style: const TextStyle(
                                            fontSize: 10,
                                            color: Colors.grey,
                                          ),
                                          maxLines: 1,
                                          overflow: TextOverflow.ellipsis,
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
                                    if (s.price > 0) {
                                      _priceController.text = s.price
                                          .toStringAsFixed(2);
                                    }
                                    setState(() {
                                      // عدم تحديد نوع الصنف تلقائياً — يختار الصيدلي النوع يدوياً
                                      _medSuggestions = [];
                                    });
                                  },
                                );
                              },
                            ),
                          ),
                        ),
                      const SizedBox(height: 12),

                      // ⚠️ نوع الصنف إلزامي من الصيدلي
                      const Text(
                        'نوع الصنف (تحديد إلزامي من الصيدلي) *',
                        style: TextStyle(
                          fontSize: 12,
                          fontWeight: FontWeight.bold,
                        ),
                      ),
                      const SizedBox(height: 6),
                      Wrap(
                        spacing: 6,
                        runSpacing: 6,
                        children: [
                          ChoiceChip(
                            label: const Text('💊 دواء بشري', style: TextStyle(fontSize: 11.5)),
                            selected:
                                _selectedCategory ==
                                OutstockItemCategory.medication,
                            selectedColor: const Color(0xFF059669)
                                .withValues(alpha: 0.2),
                            labelStyle: TextStyle(
                              fontWeight: FontWeight.bold,
                              color:
                                  _selectedCategory ==
                                      OutstockItemCategory.medication
                                  ? const Color(0xFF059669)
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
                          ChoiceChip(
                            label: const Text('🩺 مستلزمات', style: TextStyle(fontSize: 11.5)),
                            selected:
                                _selectedCategory ==
                                OutstockItemCategory.medicalSupplies,
                            selectedColor: const Color(0xFF0284C7)
                                .withValues(alpha: 0.2),
                            labelStyle: TextStyle(
                              fontWeight: FontWeight.bold,
                              color:
                                  _selectedCategory ==
                                      OutstockItemCategory.medicalSupplies
                                  ? const Color(0xFF0284C7)
                                  : Colors.grey,
                            ),
                            onSelected: (val) {
                              setState(
                                () => _selectedCategory = val
                                    ? OutstockItemCategory.medicalSupplies
                                    : null,
                              );
                            },
                          ),
                          ChoiceChip(
                            label: const Text('📄 ورقيات', style: TextStyle(fontSize: 11.5)),
                            selected:
                                _selectedCategory ==
                                OutstockItemCategory.paperwork,
                            selectedColor: const Color(0xFFD97706)
                                .withValues(alpha: 0.2),
                            labelStyle: TextStyle(
                              fontWeight: FontWeight.bold,
                              color:
                                  _selectedCategory ==
                                      OutstockItemCategory.paperwork
                                  ? const Color(0xFFD97706)
                                  : Colors.grey,
                            ),
                            onSelected: (val) {
                              setState(
                                () => _selectedCategory = val
                                    ? OutstockItemCategory.paperwork
                                    : null,
                              );
                            },
                          ),
                          ChoiceChip(
                            label: const Text('💄 مستحضر تجميل', style: TextStyle(fontSize: 11.5)),
                            selected:
                                _selectedCategory ==
                                OutstockItemCategory.cosmetics,
                            selectedColor: const Color(0xFF9333EA)
                                .withValues(alpha: 0.2),
                            labelStyle: TextStyle(
                              fontWeight: FontWeight.bold,
                              color:
                                  _selectedCategory ==
                                      OutstockItemCategory.cosmetics
                                  ? const Color(0xFF9333EA)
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
                        ],
                      ),
                      const SizedBox(height: 12),

                      // الكمية والسعر (يُلغى حقل السعر المفرد تلقائياً عند تفعيل السعر من - إلى)
                      if (!_showPriceRange)
                        Row(
                          children: [
                            Expanded(
                              child: TextField(
                                controller: _qtyController,
                                keyboardType: TextInputType.number,
                                decoration: InputDecoration(
                                  labelText: 'الكمية (علبة)',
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
                            const SizedBox(width: 8),
                            Expanded(
                              child: TextField(
                                controller: _priceController,
                                keyboardType: TextInputType.number,
                                decoration: InputDecoration(
                                  labelText: 'السعر للعلبة (ج.م)',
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
                        )
                      else
                        TextField(
                          controller: _qtyController,
                          keyboardType: TextInputType.number,
                          decoration: InputDecoration(
                            labelText: 'الكمية المطلوبة (علبة)',
                            prefixIcon: const Icon(
                              Icons.inventory_2_outlined,
                              size: 20,
                            ),
                            border: OutlineInputBorder(
                              borderRadius: BorderRadius.circular(12),
                            ),
                            filled: true,
                            fillColor: isDark
                                ? const Color(0xFF0F172A)
                                : Colors.white,
                          ),
                        ),
                      const SizedBox(height: 8),

                      // تفعيل وتحديد السعر التقريبي (من - إلى)
                      InkWell(
                        onTap: () {
                          setState(() {
                            _showPriceRange = !_showPriceRange;
                            if (_showPriceRange) {
                              _priceController.text = '0';
                            } else {
                              _minPriceController.clear();
                              _maxPriceController.clear();
                            }
                          });
                        },
                        borderRadius: BorderRadius.circular(10),
                        child: Padding(
                          padding: const EdgeInsets.symmetric(
                            vertical: 4,
                            horizontal: 2,
                          ),
                          child: Row(
                            children: [
                              Switch.adaptive(
                                value: _showPriceRange,
                                activeColor: AppColors.primary,
                                onChanged: (val) {
                                  setState(() {
                                    _showPriceRange = val;
                                    if (val) {
                                      _priceController.text = '0';
                                    } else {
                                      _minPriceController.clear();
                                      _maxPriceController.clear();
                                    }
                                  });
                                },
                              ),
                              const SizedBox(width: 4),
                              Text(
                                'تحديد نطاق سعر تقريبي (من - إلى)',
                                style: TextStyle(
                                  fontSize: 12.5,
                                  fontWeight: FontWeight.w600,
                                  color: isDark
                                      ? Colors.white70
                                      : const Color(0xFF334155),
                                ),
                              ),
                              const Spacer(),
                              // زر التقاط صورة للصنف
                              IconButton(
                                tooltip: 'التقاط صورة للعلبة 📷',
                                icon: Icon(
                                  _itemImageBase64 != null
                                      ? Icons.check_circle_rounded
                                      : Icons.camera_alt_outlined,
                                  color: _itemImageBase64 != null
                                      ? Colors.green
                                      : Colors.blueGrey,
                                ),
                                onPressed: _pickItemImage,
                              ),
                            ],
                          ),
                        ),
                      ),
                      if (_showPriceRange) ...[
                        const SizedBox(height: 6),
                        Row(
                          children: [
                            Expanded(
                              child: TextField(
                                controller: _minPriceController,
                                keyboardType: TextInputType.number,
                                decoration: InputDecoration(
                                  labelText: 'سعر تقريبي (من ج.م) *',
                                  hintText: 'مثال: 50',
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
                            const SizedBox(width: 8),
                            Expanded(
                              child: TextField(
                                controller: _maxPriceController,
                                keyboardType: TextInputType.number,
                                decoration: InputDecoration(
                                  labelText: 'سعر تقريبي (إلى ج.م) *',
                                  hintText: 'مثال: 70',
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
                      ],
                      const SizedBox(height: 12),

                      ElevatedButton.icon(
                        onPressed: () {
                          final name = _medNameController.text.trim();
                          final qty =
                              int.tryParse(_qtyController.text.trim()) ?? 1;
                          final price = _showPriceRange
                              ? 0.0
                              : (double.tryParse(
                                      _priceController.text.trim(),
                                    ) ??
                                    0.0);
                          final minP = _showPriceRange
                              ? double.tryParse(_minPriceController.text.trim())
                              : null;
                          final maxP = _showPriceRange
                              ? double.tryParse(_maxPriceController.text.trim())
                              : null;

                          if (_showPriceRange && (minP == null || minP <= 0)) {
                            ScaffoldMessenger.of(context).showSnackBar(
                              const SnackBar(
                                content: Text(
                                  'يرجى إدخال السعر التقريبي (من وإلى) بشكل صحيح',
                                ),
                                backgroundColor: Colors.orange,
                              ),
                            );
                            return;
                          }

                          final ok = ref
                              .read(newOrderFormProvider.notifier)
                              .addItem(
                                medicationName: name,
                                quantity: qty,
                                category: _selectedCategory, // إلزامي
                                price: price,
                                isPriceEstimated: _showPriceRange,
                                minPrice: minP,
                                maxPrice: maxP ?? minP,
                                imageBase64: _itemImageBase64,
                              );

                          if (ok) {
                            _medNameController.clear();
                            _qtyController.text = '1';
                            _priceController.text = '0';
                            _minPriceController.clear();
                            _maxPriceController.clear();
                            setState(() {
                              _selectedCategory = null;
                              _itemImageBase64 = null;
                              _showPriceRange = false;
                            });
                          }
                        },
                        style: ElevatedButton.styleFrom(
                          backgroundColor: AppColors.primary,
                          foregroundColor: Colors.white,
                          shape: RoundedRectangleBorder(
                            borderRadius: BorderRadius.circular(12),
                          ),
                        ),
                        icon: const Icon(
                          Icons.add_shopping_cart_rounded,
                          size: 18,
                        ),
                        label: const Text(
                          'إضافة الصنف للسلة',
                          style: TextStyle(fontWeight: FontWeight.bold),
                        ),
                      ),
                    ],
                  ),
                ),
                const SizedBox(height: 12),

                // سلة الأصناف
                if (formState.items.isNotEmpty) ...[
                  ...formState.items.asMap().entries.map((entry) {
                    final idx = entry.key;
                    final itm = entry.value;
                    return Container(
                      margin: const EdgeInsets.only(bottom: 8),
                      padding: const EdgeInsets.symmetric(
                        horizontal: 14,
                        vertical: 10,
                      ),
                      decoration: BoxDecoration(
                        color: isDark ? const Color(0xFF1E293B) : Colors.white,
                        borderRadius: BorderRadius.circular(14),
                        border: Border.all(
                          color: isDark
                              ? Colors.white12
                              : const Color(0xFFE2E8F0),
                        ),
                      ),
                      child: Row(
                        children: [
                          Container(
                            padding: const EdgeInsets.all(6),
                            decoration: BoxDecoration(
                              color:
                                  itm.category == OutstockItemCategory.cosmetics
                                  ? const Color(0xFF9333EA)
                                        .withValues(alpha: 0.1)
                                  : const Color(0xFF0284C7)
                                        .withValues(alpha: 0.1),
                              borderRadius: BorderRadius.circular(8),
                            ),
                            child: Text(
                              itm.category == OutstockItemCategory.cosmetics
                                  ? '💄'
                                  : (itm.category == OutstockItemCategory.medicalSupplies
                                      ? '🩺'
                                      : (itm.category == OutstockItemCategory.paperwork
                                          ? '📄'
                                          : '💊')),
                              style: const TextStyle(fontSize: 16),
                            ),
                          ),
                          const SizedBox(width: 10),
                          Expanded(
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text(
                                  itm.medicationName,
                                  style: const TextStyle(
                                    fontWeight: FontWeight.bold,
                                    fontSize: 13,
                                  ),
                                ),
                                if (itm.isPriceEstimated ||
                                    (itm.minPrice != null &&
                                        itm.maxPrice != null)) ...[
                                  const SizedBox(height: 3),
                                  Container(
                                    padding: const EdgeInsets.symmetric(
                                      horizontal: 6,
                                      vertical: 2,
                                    ),
                                    decoration: BoxDecoration(
                                      color: Colors.amber.withValues(
                                        alpha: 0.15,
                                      ),
                                      borderRadius: BorderRadius.circular(6),
                                      border: Border.all(
                                        color: Colors.amber.withValues(
                                          alpha: 0.3,
                                        ),
                                      ),
                                    ),
                                    child: Row(
                                      mainAxisSize: MainAxisSize.min,
                                      children: [
                                        const Text(
                                          '⭐ ',
                                          style: TextStyle(fontSize: 10),
                                        ),
                                        Text(
                                          'سعر تقريبي: من ${(itm.effectiveMinPrice * itm.quantity).toStringAsFixed(1)} إلى ${(itm.effectiveMaxPrice * itm.quantity).toStringAsFixed(1)} ج.م',
                                          style: const TextStyle(
                                            fontSize: 10.5,
                                            fontWeight: FontWeight.bold,
                                            color: Color(0xFFB45309),
                                          ),
                                        ),
                                      ],
                                    ),
                                  ),
                                ] else
                                  Text(
                                    'الكمية: ${itm.quantity} علبة · السعر: ${(itm.price * itm.quantity).toStringAsFixed(1)} ج.م',
                                    style: TextStyle(
                                      color: isDark
                                          ? Colors.white60
                                          : const Color(0xFF64748B),
                                      fontSize: 11,
                                    ),
                                  ),
                              ],
                            ),
                          ),
                          Row(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              IconButton(
                                icon: const Icon(
                                  Icons.edit_outlined,
                                  color: Color(0xFF0284C7),
                                  size: 20,
                                ),
                                tooltip: 'تعديل الصنف ✏️',
                                onPressed: () {
                                  HapticFeedback.lightImpact();
                                  _showEditItemSheet(idx, itm);
                                },
                              ),
                              IconButton(
                                icon: const Icon(
                                  Icons.delete_outline_rounded,
                                  color: Colors.red,
                                  size: 20,
                                ),
                                tooltip: 'حذف الصنف 🗑️',
                                onPressed: () {
                                  HapticFeedback.lightImpact();
                                  ref
                                      .read(newOrderFormProvider.notifier)
                                      .removeItem(idx);
                                },
                              ),
                            ],
                          ),
                        ],
                      ),
                    );
                  }),
                ],
                const SizedBox(height: 20),

                // 3. الحساب المالي والدفع المقسم
                _buildSectionHeader(
                  '3. الحساب المالي وطرق الدفع',
                  Icons.payment_rounded,
                ),
                const SizedBox(height: 10),

                // الخصم
                if (!_isDiscountAllowed || !formState.isDiscountAllowed)
                  Container(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 12,
                      vertical: 8,
                    ),
                    margin: const EdgeInsets.only(bottom: 10),
                    decoration: BoxDecoration(
                      color: Colors.red.withValues(alpha: 0.08),
                      borderRadius: BorderRadius.circular(10),
                      border: Border.all(
                        color: Colors.red.withValues(alpha: 0.25),
                      ),
                    ),
                    child: Row(
                      children: [
                        const Icon(
                          Icons.lock_rounded,
                          size: 16,
                          color: Colors.red,
                        ),
                        const SizedBox(width: 6),
                        const Expanded(
                          child: Text(
                            'إمكانية الخصم مقفلة لهذا الفرع من إدارة المشتريات',
                            style: TextStyle(
                              color: Colors.red,
                              fontWeight: FontWeight.bold,
                              fontSize: 12,
                            ),
                          ),
                        ),
                        Container(
                          padding: const EdgeInsets.symmetric(
                            horizontal: 8,
                            vertical: 3,
                          ),
                          decoration: BoxDecoration(
                            color: Colors.red.withValues(alpha: 0.15),
                            borderRadius: BorderRadius.circular(6),
                          ),
                          child: const Text(
                            '🔒 مقفل للفرع',
                            style: TextStyle(
                              color: Colors.red,
                              fontWeight: FontWeight.bold,
                              fontSize: 11,
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),
                Row(
                  children: [
                    Expanded(
                      child: TextField(
                        controller: _discountController,
                        enabled:
                            _isDiscountAllowed && formState.isDiscountAllowed,
                        keyboardType: TextInputType.number,
                        decoration: InputDecoration(
                          labelText:
                              (_isDiscountAllowed &&
                                  formState.isDiscountAllowed)
                              ? 'قيمة الخصم'
                              : 'الخصم مقفل للفرع 🔒',
                          border: OutlineInputBorder(
                            borderRadius: BorderRadius.circular(12),
                          ),
                        ),
                        onChanged: (val) {
                          if (_isDiscountAllowed &&
                              formState.isDiscountAllowed) {
                            ref
                                .read(newOrderFormProvider.notifier)
                                .setDiscount(
                                  double.tryParse(val) ?? 0.0,
                                  formState.discountType,
                                );
                          }
                        },
                      ),
                    ),
                    const SizedBox(width: 8),
                    ChoiceChip(
                      label: const Text('ج.م'),
                      selected: formState.discountType == 'fixed',
                      onSelected:
                          (_isDiscountAllowed && formState.isDiscountAllowed)
                          ? (_) => ref
                                .read(newOrderFormProvider.notifier)
                                .setDiscount(formState.discountAmount, 'fixed')
                          : null,
                    ),
                    const SizedBox(width: 4),
                    ChoiceChip(
                      label: const Text('%'),
                      selected: formState.discountType == 'percentage',
                      onSelected:
                          (_isDiscountAllowed && formState.isDiscountAllowed)
                          ? (_) => ref
                                .read(newOrderFormProvider.notifier)
                                .setDiscount(
                                  formState.discountAmount,
                                  'percentage',
                                )
                          : null,
                    ),
                  ],
                ),
                const SizedBox(height: 10),

                // تفعيل الدفع المقسم (Multi-tender)
                SwitchListTile(
                  title: const Text(
                    'تفعيل الدفع المقسم (Multi-tender)',
                    style: TextStyle(fontWeight: FontWeight.bold, fontSize: 13),
                  ),
                  subtitle: const Text(
                    'سداد العربون جزء نقدي وجزء إلكتروني (فيزا / محفظة)',
                  ),
                  value: formState.isSplitPayment,
                  onChanged: (val) => ref
                      .read(newOrderFormProvider.notifier)
                      .setSplitPayment(val),
                ),

                if (formState.isSplitPayment) ...[
                  Row(
                    children: [
                      Expanded(
                        child: TextField(
                          controller: _splitCashController,
                          keyboardType: TextInputType.number,
                          decoration: InputDecoration(
                            labelText: 'كاش 💵 (ج.م)',
                            border: OutlineInputBorder(
                              borderRadius: BorderRadius.circular(12),
                            ),
                          ),
                          onChanged: (val) => ref
                              .read(newOrderFormProvider.notifier)
                              .setSplitCashAmount(double.tryParse(val) ?? 0.0),
                        ),
                      ),
                      const SizedBox(width: 8),
                      Expanded(
                        child: TextField(
                          controller: _splitElecController,
                          keyboardType: TextInputType.number,
                          decoration: InputDecoration(
                            labelText: 'إلكتروني / فيزا 💳 (ج.م)',
                            border: OutlineInputBorder(
                              borderRadius: BorderRadius.circular(12),
                            ),
                          ),
                          onChanged: (val) => ref
                              .read(newOrderFormProvider.notifier)
                              .setSplitElectronicAmount(
                                double.tryParse(val) ?? 0.0,
                              ),
                        ),
                      ),
                    ],
                  ),
                ] else ...[
                  Row(
                    children: [
                      Expanded(
                        child: TextField(
                          controller: _depositController,
                          keyboardType: TextInputType.number,
                          decoration: InputDecoration(
                            labelText: 'العربون المدفوع (ج.م) *',
                            prefixIcon: const Icon(
                              Icons.monetization_on_outlined,
                              size: 20,
                            ),
                            border: OutlineInputBorder(
                              borderRadius: BorderRadius.circular(14),
                            ),
                          ),
                          onChanged: (val) {
                            ref
                                .read(newOrderFormProvider.notifier)
                                .setDepositAmount(double.tryParse(val) ?? 0.0);
                          },
                        ),
                      ),
                      const SizedBox(width: 10),
                      Expanded(
                        child: DropdownButtonFormField<String>(
                          initialValue: formState.paymentMethod,
                          decoration: InputDecoration(
                            labelText: 'طريقة الدفع',
                            border: OutlineInputBorder(
                              borderRadius: BorderRadius.circular(14),
                            ),
                          ),
                          items: const [
                            DropdownMenuItem(
                              value: 'cash',
                              child: Text('كاش 💵'),
                            ),
                            DropdownMenuItem(
                              value: 'visa',
                              child: Text('فيزا / POS 💳'),
                            ),
                            DropdownMenuItem(
                              value: 'instapay',
                              child: Text('إنستاباي / محفظة 📱'),
                            ),
                          ],
                          onChanged: (val) {
                            if (val != null) {
                              ref
                                  .read(newOrderFormProvider.notifier)
                                  .setPaymentMethod(val);
                            }
                          },
                        ),
                      ),
                    ],
                  ),
                ],
                const SizedBox(height: 12),

                // كود الموظف المستلم مستور مثل الباسورد 🔒
                TextField(
                  controller: _receiverCodeController,
                  obscureText: true,
                  decoration: InputDecoration(
                    labelText:
                        'كود الموظف المستلم للطلب (مستور ككلمة مرور) 🔒 *',
                    prefixIcon: const Icon(
                      Icons.lock_outline_rounded,
                      size: 20,
                    ),
                    border: OutlineInputBorder(
                      borderRadius: BorderRadius.circular(14),
                    ),
                  ),
                  onChanged: (val) {
                    final user = ref.read(authProvider).user;
                    ref
                        .read(newOrderFormProvider.notifier)
                        .setReceiverCode(val, user?.name ?? val);
                  },
                ),
                const SizedBox(height: 10),

                // ملاحظات العميل أو الطلب
                TextField(
                  controller: _notesController,
                  maxLines: 2,
                  decoration: InputDecoration(
                    labelText: 'ملاحظات العميل أو تفاصيل خاصة بالطلب',
                    prefixIcon: const Icon(Icons.note_alt_outlined, size: 20),
                    border: OutlineInputBorder(
                      borderRadius: BorderRadius.circular(14),
                    ),
                  ),
                  onChanged: (val) =>
                      ref.read(newOrderFormProvider.notifier).setNotes(val),
                ),
                const SizedBox(height: 12),

                // درجة الاستعجال
                Row(
                  children: [
                    const Text(
                      'درجة الاستعجال: ',
                      style: TextStyle(
                        fontWeight: FontWeight.bold,
                        fontSize: 13,
                      ),
                    ),
                    const Spacer(),
                    ChoiceChip(
                      label: const Text('عادي'),
                      selected: formState.urgency == OutstockUrgency.normal,
                      onSelected: (_) => ref
                          .read(newOrderFormProvider.notifier)
                          .setUrgency(OutstockUrgency.normal),
                    ),
                    const SizedBox(width: 8),
                    ChoiceChip(
                      label: const Text('عاجل جداً ⚡'),
                      selectedColor: Colors.amber.withValues(alpha: 0.2),
                      selected: formState.urgency == OutstockUrgency.urgent,
                      onSelected: (_) => ref
                          .read(newOrderFormProvider.notifier)
                          .setUrgency(OutstockUrgency.urgent),
                    ),
                    const SizedBox(width: 8),
                    ChoiceChip(
                      label: const Text('حرج 🚨'),
                      selectedColor: Colors.red.withValues(alpha: 0.2),
                      selected: formState.urgency == OutstockUrgency.critical,
                      onSelected: (_) => ref
                          .read(newOrderFormProvider.notifier)
                          .setUrgency(OutstockUrgency.critical),
                    ),
                  ],
                ),
                const SizedBox(height: 16),

                // 4 بطاقات للملخص المالي متوافقة 100% مع نظام الويب
                Column(
                  children: [
                    Row(
                      children: [
                        // البطاقة 1: إجمالي الأصناف
                        Expanded(
                          child: Container(
                            padding: const EdgeInsets.symmetric(
                              horizontal: 10,
                              vertical: 10,
                            ),
                            decoration: BoxDecoration(
                              color: isDark
                                  ? const Color(0xFF1E293B)
                                  : const Color(0xFFF8FAFC),
                              borderRadius: BorderRadius.circular(12),
                              border: Border.all(
                                color: isDark
                                    ? Colors.white12
                                    : const Color(0xFFE2E8F0),
                              ),
                            ),
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.center,
                              children: [
                                Text(
                                  'إجمالي الأصناف',
                                  style: TextStyle(
                                    fontSize: 11,
                                    color: isDark
                                        ? Colors.white70
                                        : const Color(0xFF64748B),
                                    fontWeight: FontWeight.w600,
                                  ),
                                ),
                                const SizedBox(height: 4),
                                Text(
                                  (formState.hasEstimatedItems ||
                                          _showPriceRange)
                                      ? 'من ${formState.subtotalMin.toStringAsFixed(1)} إلى ${formState.subtotalMax.toStringAsFixed(1)}'
                                      : formState.subtotalAmount
                                            .toStringAsFixed(2),
                                  textAlign: TextAlign.center,
                                  style: TextStyle(
                                    fontWeight: FontWeight.bold,
                                    fontSize:
                                        (formState.hasEstimatedItems ||
                                            _showPriceRange)
                                        ? 11.5
                                        : 14,
                                    color:
                                        (formState.hasEstimatedItems ||
                                            _showPriceRange)
                                        ? const Color(0xFFB45309)
                                        : (isDark
                                              ? Colors.white
                                              : const Color(0xFF0F172A)),
                                  ),
                                ),
                                Text(
                                  'ج.م',
                                  style: TextStyle(
                                    fontSize: 10,
                                    color: isDark
                                        ? Colors.white54
                                        : const Color(0xFF94A3B8),
                                  ),
                                ),
                              ],
                            ),
                          ),
                        ),
                        const SizedBox(width: 8),
                        // البطاقة 2: الصافي بعد الخصم
                        Expanded(
                          child: Container(
                            padding: const EdgeInsets.symmetric(
                              horizontal: 10,
                              vertical: 10,
                            ),
                            decoration: BoxDecoration(
                              color: isDark
                                  ? const Color(0xFF0F2942)
                                  : const Color(0xFFF0F9FF),
                              borderRadius: BorderRadius.circular(12),
                              border: Border.all(
                                color: isDark
                                    ? const Color(0xFF0284C7)
                                          .withValues(alpha: 0.3)
                                    : const Color(0xFFBAE6FD),
                              ),
                            ),
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.center,
                              children: [
                                Text(
                                  'الصافي بعد الخصم',
                                  style: TextStyle(
                                    fontSize: 11,
                                    color: isDark
                                        ? const Color(0xFF38BDF8)
                                        : const Color(0xFF0369A1),
                                    fontWeight: FontWeight.w600,
                                  ),
                                ),
                                const SizedBox(height: 4),
                                Text(
                                  (formState.hasEstimatedItems ||
                                          _showPriceRange)
                                      ? 'من ${formState.netMin.toStringAsFixed(1)} إلى ${formState.netMax.toStringAsFixed(1)}'
                                      : formState.netAmount.toStringAsFixed(2),
                                  textAlign: TextAlign.center,
                                  style: TextStyle(
                                    fontWeight: FontWeight.bold,
                                    fontSize:
                                        (formState.hasEstimatedItems ||
                                            _showPriceRange)
                                        ? 11.5
                                        : 14,
                                    color: isDark
                                        ? const Color(0xFF38BDF8)
                                        : const Color(0xFF0284C7),
                                  ),
                                ),
                                Text(
                                  'ج.م',
                                  style: TextStyle(
                                    fontSize: 10,
                                    color: isDark
                                        ? const Color(0xFF38BDF8)
                                              .withValues(alpha: 0.7)
                                        : const Color(0xFF0284C7)
                                              .withValues(alpha: 0.7),
                                  ),
                                ),
                              ],
                            ),
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 8),
                    Row(
                      children: [
                        // البطاقة 3: المدفوع (عربون)
                        Expanded(
                          child: Container(
                            padding: const EdgeInsets.symmetric(
                              horizontal: 10,
                              vertical: 10,
                            ),
                            decoration: BoxDecoration(
                              color: isDark
                                  ? const Color(0xFF063321)
                                  : const Color(0xFFF0FDF4),
                              borderRadius: BorderRadius.circular(12),
                              border: Border.all(
                                color: isDark
                                    ? const Color(0xFF16A34A)
                                          .withValues(alpha: 0.3)
                                    : const Color(0xFFBBF7D0),
                              ),
                            ),
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.center,
                              children: [
                                Text(
                                  'المدفوع (عربون)',
                                  style: TextStyle(
                                    fontSize: 11,
                                    color: isDark
                                        ? const Color(0xFF4ADE80)
                                        : const Color(0xFF15803D),
                                    fontWeight: FontWeight.w600,
                                  ),
                                ),
                                const SizedBox(height: 4),
                                Text(
                                  formState.depositPaid.toStringAsFixed(2),
                                  textAlign: TextAlign.center,
                                  style: TextStyle(
                                    fontWeight: FontWeight.bold,
                                    fontSize: 14,
                                    color: isDark
                                        ? const Color(0xFF4ADE80)
                                        : const Color(0xFF16A34A),
                                  ),
                                ),
                                Text(
                                  'ج.م',
                                  style: TextStyle(
                                    fontSize: 10,
                                    color: isDark
                                        ? const Color(0xFF4ADE80)
                                              .withValues(alpha: 0.7)
                                        : const Color(0xFF16A34A)
                                              .withValues(alpha: 0.7),
                                  ),
                                ),
                              ],
                            ),
                          ),
                        ),
                        const SizedBox(width: 8),
                        // البطاقة 4: المتبقي عند الاستلام
                        Expanded(
                          child: Container(
                            padding: const EdgeInsets.symmetric(
                              horizontal: 10,
                              vertical: 10,
                            ),
                            decoration: BoxDecoration(
                              color: isDark
                                  ? const Color(0xFF3B1219)
                                  : const Color(0xFFFFF1F2),
                              borderRadius: BorderRadius.circular(12),
                              border: Border.all(
                                color: isDark
                                    ? const Color(0xFFE11D48)
                                          .withValues(alpha: 0.3)
                                    : const Color(0xFFFECDD3),
                              ),
                            ),
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.center,
                              children: [
                                Text(
                                  'المتبقي عند الاستلام',
                                  style: TextStyle(
                                    fontSize: 11,
                                    color: isDark
                                        ? const Color(0xFFFB7185)
                                        : const Color(0xFFBE123C),
                                    fontWeight: FontWeight.w600,
                                  ),
                                ),
                                const SizedBox(height: 4),
                                Text(
                                  (formState.hasEstimatedItems ||
                                          _showPriceRange)
                                      ? 'من ${formState.remainingMin.toStringAsFixed(1)} إلى ${formState.remainingMax.toStringAsFixed(1)}'
                                      : formState.remainingAmount
                                            .toStringAsFixed(2),
                                  textAlign: TextAlign.center,
                                  style: TextStyle(
                                    fontWeight: FontWeight.bold,
                                    fontSize:
                                        (formState.hasEstimatedItems ||
                                            _showPriceRange)
                                        ? 11.5
                                        : 14,
                                    color: isDark
                                        ? const Color(0xFFFB7185)
                                        : const Color(0xFFE11D48),
                                  ),
                                ),
                                Text(
                                  'ج.م',
                                  style: TextStyle(
                                    fontSize: 10,
                                    color: isDark
                                        ? const Color(0xFFFB7185)
                                              .withValues(alpha: 0.7)
                                        : const Color(0xFFE11D48)
                                              .withValues(alpha: 0.7),
                                  ),
                                ),
                              ],
                            ),
                          ),
                        ),
                      ],
                    ),
                  ],
                ),
                const SizedBox(height: 24),

                // زر الإرسال والحفظ والطباعة
                ElevatedButton.icon(
                  onPressed: formState.isSubmitting
                      ? null
                      : () async {
                          final user = ref.read(authProvider).user;
                          final currentWs = ref
                              .read(outstockWorkspaceProvider)
                              .currentWorkspace;
                          final bId =
                              currentWs?.assignedBranchId ??
                              user?.assignedOutstockBranchId ??
                              user?.branchId ??
                              'main';
                          final order = await ref
                              .read(newOrderFormProvider.notifier)
                              .submitOrder(
                                branchId: bId,
                                orderIdToEdit: widget.orderToEdit?.id,
                              );

                          if (order != null && mounted) {
                            final messenger = ScaffoldMessenger.maybeOf(context);
                            Navigator.of(context).pop();
                            messenger?.showSnackBar(
                              SnackBar(
                                content: Text(
                                  widget.orderToEdit != null
                                      ? '✅ تم تحديث الطلب #${order.orderNumber} بنجاح'
                                      : '✅ تم إنشاء الطلب #${order.orderNumber} بنجاح',
                                ),
                              ),
                            );

                            // طباعة إيصال الكاشير المزدوج
                            ThermalBluetoothPrintService.instance
                                .printDualOrderReceipt(
                                  order: order,
                                  pharmacyName:
                                      user?.branchName ?? 'صيدليات مداواة',
                                  messenger: messenger,
                                );
                          }
                        },
                  style: ElevatedButton.styleFrom(
                    backgroundColor: AppColors.primary,
                    foregroundColor: Colors.white,
                    padding: const EdgeInsets.symmetric(vertical: 14),
                    shape: RoundedRectangleBorder(
                      borderRadius: BorderRadius.circular(16),
                    ),
                  ),
                  icon: formState.isSubmitting
                      ? const SizedBox(
                          width: 18,
                          height: 18,
                          child: CircularProgressIndicator(
                            color: Colors.white,
                            strokeWidth: 2,
                          ),
                        )
                      : const Icon(Icons.print_rounded),
                  label: Text(
                    widget.orderToEdit != null
                        ? 'حفظ التعديلات على الطلب ✏️'
                        : 'تأكيد الطلب وطباعة الإيصال 🖨️',
                    style: const TextStyle(
                      fontWeight: FontWeight.bold,
                      fontSize: 15,
                    ),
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

  Widget _buildSectionHeader(String title, IconData icon) {
    return Row(
      children: [
        Icon(icon, size: 18, color: AppColors.primary),
        const SizedBox(width: 8),
        Text(
          title,
          style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 14),
        ),
      ],
    );
  }
}
