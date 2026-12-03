import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../data/models/outstock/outstock_customer_model.dart';
import '../../../data/models/outstock/outstock_order_model.dart';
import '../../../core/services/outstock_offline_sync_service.dart';
import 'pharmacy_orders_provider.dart';

class DraftOrderItem {
  final String medicationName;
  final int quantity;
  final String unitType;
  final double price;
  final bool isPriceEstimated;
  final double? minPrice;
  final double? maxPrice;
  final String? imageBase64;
  final OutstockItemCategory? category; // إلزامي اختياره من الصيدلي قبل الإضافة
  final String notes;

  const DraftOrderItem({
    required this.medicationName,
    required this.quantity,
    this.unitType = 'علبة',
    this.price = 0.0,
    this.isPriceEstimated = false,
    this.minPrice,
    this.maxPrice,
    this.imageBase64,
    required this.category,
    this.notes = '',
  });

  double get effectiveMinPrice =>
      isPriceEstimated ? (minPrice ?? price) : price;

  double get effectiveMaxPrice =>
      isPriceEstimated ? (maxPrice ?? minPrice ?? price) : price;

  Map<String, dynamic> toMap() => {
    'medication_name': medicationName,
    'quantity': quantity,
    'unit_type': unitType,
    'price': price,
    'is_price_estimated': isPriceEstimated,
    if (minPrice != null) 'min_price': minPrice,
    if (maxPrice != null) 'max_price': maxPrice,
    if (minPrice != null) 'price_min': minPrice,
    if (maxPrice != null) 'price_max': maxPrice,
    if (imageBase64 != null) 'image_base64': imageBase64,
    'category': category?.value ?? 'medication',
    'notes': notes,
  };
}

class NewOrderFormState {
  final String customerPhone;
  final String customerName;
  final String? customerAddress;
  final String? selectedZone;
  final String deliveryOption; // 'pickup' | 'delivery'
  final DateTime? expectedDeliveryDate;
  final String expectedDeliveryTimeSlot;
  final String receiverCode;
  final String receiverName;
  final OutstockUrgency urgency;
  final double depositAmount;
  final String paymentMethod; // 'cash' | 'visa' | 'wallet' | 'instapay'
  final bool isSplitPayment;
  final double splitCashAmount;
  final double splitElectronicAmount;
  final double discountAmount;
  final String discountType; // 'fixed' | 'percentage'
  final bool isDiscountAllowed;
  final String notes;
  final List<DraftOrderItem> items;
  final bool isSubmitting;
  final String? errorMessage;
  final OutstockCustomerModel? matchedCustomer;

  const NewOrderFormState({
    this.customerPhone = '',
    this.customerName = '',
    this.customerAddress,
    this.selectedZone,
    this.deliveryOption = 'pickup',
    this.expectedDeliveryDate,
    this.expectedDeliveryTimeSlot = 'بأسرع وقت ⚡',
    this.receiverCode = '',
    this.receiverName = '',
    this.urgency = OutstockUrgency.normal,
    this.depositAmount = 0.0,
    this.paymentMethod = 'cash',
    this.isSplitPayment = false,
    this.splitCashAmount = 0.0,
    this.splitElectronicAmount = 0.0,
    this.discountAmount = 0.0,
    this.discountType = 'fixed',
    this.isDiscountAllowed = true,
    this.notes = '',
    this.items = const [],
    this.isSubmitting = false,
    this.errorMessage,
    this.matchedCustomer,
  });

  bool get hasEstimatedItems => items.any(
    (it) => it.isPriceEstimated || (it.minPrice != null && it.maxPrice != null),
  );

  double get subtotalMin {
    return items.fold(
      0.0,
      (sum, it) => sum + (it.effectiveMinPrice * it.quantity),
    );
  }

  double get subtotalMax {
    return items.fold(
      0.0,
      (sum, it) => sum + (it.effectiveMaxPrice * it.quantity),
    );
  }

  double get subtotalAmount => subtotalMin;

  double get calculatedDiscountMin {
    if (!isDiscountAllowed) return 0.0;
    if (discountType == 'percentage') {
      return (subtotalMin * (discountAmount / 100.0)).clamp(0.0, subtotalMin);
    }
    return discountAmount.clamp(0.0, subtotalMin);
  }

  double get calculatedDiscountMax {
    if (!isDiscountAllowed) return 0.0;
    if (discountType == 'percentage') {
      return (subtotalMax * (discountAmount / 100.0)).clamp(0.0, subtotalMax);
    }
    return discountAmount.clamp(0.0, subtotalMax);
  }

  double get calculatedDiscount => calculatedDiscountMin;

  double get netMin {
    final val = subtotalMin - calculatedDiscountMin;
    return val > 0 ? val : 0.0;
  }

  double get netMax {
    final val = subtotalMax - calculatedDiscountMax;
    return val > 0 ? val : 0.0;
  }

  double get netAmount => netMin;
  double get depositPaid => effectiveDeposit;

  double get totalEstimatedAmount => netMin;

  double get effectiveDeposit {
    if (isSplitPayment) {
      return splitCashAmount + splitElectronicAmount;
    }
    return depositAmount;
  }

  double get remainingMin {
    final diff = netMin - effectiveDeposit;
    return diff > 0 ? diff : 0.0;
  }

  double get remainingMax {
    final diff = netMax - effectiveDeposit;
    return diff > 0 ? diff : 0.0;
  }

  double get remainingAmount => remainingMin;

  NewOrderFormState copyWith({
    String? customerPhone,
    String? customerName,
    String? customerAddress,
    String? selectedZone,
    String? deliveryOption,
    DateTime? expectedDeliveryDate,
    String? expectedDeliveryTimeSlot,
    String? receiverCode,
    String? receiverName,
    OutstockUrgency? urgency,
    double? depositAmount,
    String? paymentMethod,
    bool? isSplitPayment,
    double? splitCashAmount,
    double? splitElectronicAmount,
    double? discountAmount,
    String? discountType,
    bool? isDiscountAllowed,
    String? notes,
    List<DraftOrderItem>? items,
    bool? isSubmitting,
    String? errorMessage,
    OutstockCustomerModel? matchedCustomer,
  }) {
    return NewOrderFormState(
      customerPhone: customerPhone ?? this.customerPhone,
      customerName: customerName ?? this.customerName,
      customerAddress: customerAddress ?? this.customerAddress,
      selectedZone: selectedZone ?? this.selectedZone,
      deliveryOption: deliveryOption ?? this.deliveryOption,
      expectedDeliveryDate: expectedDeliveryDate ?? this.expectedDeliveryDate,
      expectedDeliveryTimeSlot:
          expectedDeliveryTimeSlot ?? this.expectedDeliveryTimeSlot,
      receiverCode: receiverCode ?? this.receiverCode,
      receiverName: receiverName ?? this.receiverName,
      urgency: urgency ?? this.urgency,
      depositAmount: depositAmount ?? this.depositAmount,
      paymentMethod: paymentMethod ?? this.paymentMethod,
      isSplitPayment: isSplitPayment ?? this.isSplitPayment,
      splitCashAmount: splitCashAmount ?? this.splitCashAmount,
      splitElectronicAmount:
          splitElectronicAmount ?? this.splitElectronicAmount,
      discountAmount: discountAmount ?? this.discountAmount,
      discountType: discountType ?? this.discountType,
      isDiscountAllowed: isDiscountAllowed ?? this.isDiscountAllowed,
      notes: notes ?? this.notes,
      items: items ?? this.items,
      isSubmitting: isSubmitting ?? this.isSubmitting,
      errorMessage: errorMessage,
      matchedCustomer: matchedCustomer ?? this.matchedCustomer,
    );
  }
}

final newOrderFormProvider =
    NotifierProvider<NewOrderFormNotifier, NewOrderFormState>(
      NewOrderFormNotifier.new,
    );

class NewOrderFormNotifier extends Notifier<NewOrderFormState> {
  @override
  NewOrderFormState build() {
    return const NewOrderFormState();
  }

  void setCustomerPhone(String phone) {
    state = state.copyWith(customerPhone: phone);
  }

  void setMatchedCustomer(OutstockCustomerModel? customer) {
    if (customer != null) {
      state = state.copyWith(
        matchedCustomer: customer,
        customerName: customer.name,
        customerAddress: customer.address,
        selectedZone: customer.zone ?? state.selectedZone,
      );
    } else {
      state = state.copyWith(matchedCustomer: null);
    }
  }

  void setCustomerName(String name) =>
      state = state.copyWith(customerName: name);
  void setCustomerAddress(String address) =>
      state = state.copyWith(customerAddress: address);
  void setSelectedZone(String zone) =>
      state = state.copyWith(selectedZone: zone);
  void setDeliveryOption(String opt) =>
      state = state.copyWith(deliveryOption: opt);
  void setExpectedDeliveryDate(DateTime? dt) =>
      state = state.copyWith(expectedDeliveryDate: dt);
  void setExpectedDeliveryTimeSlot(String slot) =>
      state = state.copyWith(expectedDeliveryTimeSlot: slot);
  void setReceiverCode(String code, String name) =>
      state = state.copyWith(receiverCode: code, receiverName: name);
  void setUrgency(OutstockUrgency u) => state = state.copyWith(urgency: u);
  void setDepositAmount(double amount) =>
      state = state.copyWith(depositAmount: amount);
  void setDepositPaid(double val) => setDepositAmount(val);
  void setPaymentMethod(String method) =>
      state = state.copyWith(paymentMethod: method);
  void setSplitPayment(bool enabled) =>
      state = state.copyWith(isSplitPayment: enabled);
  void setSplitCashAmount(double amt) =>
      state = state.copyWith(splitCashAmount: amt);
  void setSplitElectronicAmount(double amt) =>
      state = state.copyWith(splitElectronicAmount: amt);
  void setDiscount(double amt, String type) =>
      state = state.copyWith(discountAmount: amt, discountType: type);
  void setDiscountAllowed(bool allowed) {
    if (!allowed) {
      state = state.copyWith(isDiscountAllowed: false, discountAmount: 0.0);
    } else {
      state = state.copyWith(isDiscountAllowed: true);
    }
  }

  void setNotes(String n) => state = state.copyWith(notes: n);

  /// إضافة صنف للسلة مع التحقق الإلزامي والصارم من تحديد الصيدلي لنوع الصنف (دواء أم تجميل)
  bool addItem({
    required String medicationName,
    required int quantity,
    required OutstockItemCategory? category, // إلزامي
    double price = 0.0,
    bool isPriceEstimated = false,
    double? minPrice,
    double? maxPrice,
    String? imageBase64,
    String unitType = 'علبة',
    String notes = '',
  }) {
    if (medicationName.trim().isEmpty) {
      state = state.copyWith(errorMessage: 'يرجى إدخال اسم الصنف');
      return false;
    }
    if (category == null) {
      state = state.copyWith(
        errorMessage: '⚠️ تحديد نوع الصنف إلزامي: يرجى تحديد هل الصنف (دواء) أم (مستحضر تجميل)',
      );
      return false;
    }
    if (quantity <= 0) {
      state = state.copyWith(errorMessage: 'الكمية يجب أن تكون 1 على الأقل');
      return false;
    }

    final newItem = DraftOrderItem(
      medicationName: medicationName.trim(),
      quantity: quantity,
      category: category,
      price: price,
      isPriceEstimated: isPriceEstimated,
      minPrice: minPrice,
      maxPrice: maxPrice,
      imageBase64: imageBase64,
      unitType: unitType,
      notes: notes.trim(),
    );

    state = state.copyWith(
      items: [...state.items, newItem],
      errorMessage: null,
    );
    return true;
  }

  void removeItem(int index) {
    if (index >= 0 && index < state.items.length) {
      final updated = List<DraftOrderItem>.from(state.items)..removeAt(index);
      state = state.copyWith(items: updated);
    }
  }

  /// ✏️ تعديل صنف مضاف مسبقاً بالسلة
  bool updateItem({
    required int index,
    required String medicationName,
    required int quantity,
    required OutstockItemCategory? category,
    double price = 0.0,
    bool isPriceEstimated = false,
    double? minPrice,
    double? maxPrice,
    String? imageBase64,
    String unitType = 'علبة',
    String notes = '',
  }) {
    if (index < 0 || index >= state.items.length) return false;
    if (medicationName.trim().isEmpty) {
      state = state.copyWith(errorMessage: 'يرجى إدخال اسم الصنف');
      return false;
    }
    if (category == null) {
      state = state.copyWith(
        errorMessage: '⚠️ تحديد نوع الصنف إلزامي: يرجى تحديد هل الصنف (دواء) أم (مستحضر تجميل)',
      );
      return false;
    }
    if (quantity <= 0) {
      state = state.copyWith(errorMessage: 'الكمية يجب أن تكون 1 على الأقل');
      return false;
    }

    final updated = DraftOrderItem(
      medicationName: medicationName.trim(),
      quantity: quantity,
      category: category,
      price: price,
      isPriceEstimated: isPriceEstimated,
      minPrice: minPrice,
      maxPrice: maxPrice,
      imageBase64: imageBase64 ?? state.items[index].imageBase64,
      unitType: unitType,
      notes: notes.trim(),
    );

    final newItems = List<DraftOrderItem>.from(state.items);
    newItems[index] = updated;
    state = state.copyWith(items: newItems, errorMessage: null);
    return true;
  }

  void resetForm() {
    state = const NewOrderFormState();
  }

  /// 📥 تعبئة النموذج مسبقاً ببيانات طلب قائم لتعديله
  void loadFromOrder(OutstockOrderModel ord) {
    state = NewOrderFormState(
      customerPhone: ord.customerPhone,
      customerName: ord.customerName,
      customerAddress: ord.customerAddress ?? '',
      selectedZone: ord.customerZone,
      depositAmount: ord.depositAmount,
      urgency: ord.urgency,
      notes: ord.notes ?? '',
      items: ord.items
          .map(
            (i) => DraftOrderItem(
              medicationName: i.medicationName,
              quantity: i.quantity,
              price: i.unitPrice,
              isPriceEstimated: i.isPriceEstimated,
              minPrice: i.priceMin,
              maxPrice: i.priceMax,
              category: i.category,
              notes: i.notes ?? '',
              unitType: i.unitType,
            ),
          )
          .toList(),
    );
  }

  /// إرسال الطلب أو تحديثه وحفظه أوفلاين في حال انقطاع الشبكة
  Future<OutstockOrderModel?> submitOrder({
    required String branchId,
    String? orderIdToEdit,
  }) async {
    if (state.customerPhone.trim().length != 11) {
      state = state.copyWith(
        errorMessage: 'رقم هاتف العميل يجب أن يتكون من 11 رقماً بالضبط',
      );
      return null;
    }
    if (state.customerName.trim().isEmpty) {
      state = state.copyWith(errorMessage: 'يرجى إدخال اسم العميل');
      return null;
    }
    if (state.selectedZone == null || state.selectedZone!.trim().isEmpty) {
      state = state.copyWith(
        errorMessage: 'يرجى اختيار المنطقة / الحي إجبارياً',
      );
      return null;
    }
    if (state.receiverCode.trim().isEmpty) {
      state = state.copyWith(errorMessage: 'يرجى إدخال كود الموظف المستلم');
      return null;
    }
    if (state.items.isEmpty) {
      state = state.copyWith(
        errorMessage: 'يرجى إضافة صنف واحد على الأقل للطلب',
      );
      return null;
    }

    state = state.copyWith(isSubmitting: true, errorMessage: null);

    try {
      final repo = ref.read(outstockRepositoryProvider);
      final depositToSubmit = state.isSplitPayment
          ? (state.splitCashAmount + state.splitElectronicAmount)
          : state.depositAmount;
      final fullNotes = [
        if (state.notes.isNotEmpty) state.notes,
        if (state.expectedDeliveryDate != null)
          'تاريخ الاستلام: ${state.expectedDeliveryDate.toString().substring(0, 10)}',
        if (state.expectedDeliveryTimeSlot.isNotEmpty)
          'الفترة: ${state.expectedDeliveryTimeSlot}',
        if (state.isSplitPayment)
          'دفع مقسم (كاش: ${state.splitCashAmount} ج.م + إلكتروني: ${state.splitElectronicAmount} ج.م)',
        if (state.discountAmount > 0)
          'الخصم: ${state.discountAmount} ${state.discountType == "percentage" ? "%" : "ج.م"}',
      ].join(' · ');

      final createdOrder = orderIdToEdit != null
          ? await repo.updateCustomerOrder(
              orderId: orderIdToEdit,
              branchId: branchId,
              customerName: state.customerName,
              customerPhone: state.customerPhone,
              customerAddress: state.customerAddress,
              deliveryZone: state.selectedZone!,
              deliveryOption: state.deliveryOption,
              orderReceiverCode: state.receiverCode,
              orderReceiverName: state.receiverName,
              urgency: state.urgency,
              depositAmount: depositToSubmit,
              paymentMethod: state.isSplitPayment
                  ? 'multi_tender'
                  : state.paymentMethod,
              notes: fullNotes,
              items: state.items.map((it) => it.toMap()).toList(),
            )
          : await repo.createCustomerOrder(
              branchId: branchId,
              customerName: state.customerName,
              customerPhone: state.customerPhone,
              customerAddress: state.customerAddress,
              deliveryZone: state.selectedZone!,
              deliveryOption: state.deliveryOption,
              orderReceiverCode: state.receiverCode,
              orderReceiverName: state.receiverName,
              urgency: state.urgency,
              depositAmount: depositToSubmit,
              paymentMethod: state.isSplitPayment
                  ? 'multi_tender'
                  : state.paymentMethod,
              notes: fullNotes,
              items: state.items.map((it) => it.toMap()).toList(),
            );

      state = state.copyWith(isSubmitting: false);
      if (createdOrder != null) {
        ref.read(pharmacyOrdersProvider.notifier).loadOrders(silent: true);
        resetForm();
      }
      return createdOrder;
    } catch (e) {
      debugPrint(
        '📴 [NewOrderForm] Network failed, saving to offline outbox: $e',
      );
      final depositToSubmit = state.isSplitPayment
          ? (state.splitCashAmount + state.splitElectronicAmount)
          : state.depositAmount;

      await OutstockOfflineSyncService.instance.queueOrderOffline({
        'order_type': 'customer',
        'branch_id': branchId,
        'customer_name': state.customerName,
        'customer_phone': state.customerPhone,
        'customer_address': state.customerAddress,
        'delivery_zone': state.selectedZone,
        'delivery_option': state.deliveryOption,
        'order_receiver_code': state.receiverCode,
        'order_receiver_name': state.receiverName,
        'urgency': state.urgency.value,
        'deposit_amount': depositToSubmit,
        'payment_method': state.isSplitPayment
            ? 'multi_tender'
            : state.paymentMethod,
        'notes': state.notes,
        'items': state.items.map((it) => it.toMap()).toList(),
      });

      state = state.copyWith(isSubmitting: false);
      resetForm();
      return null;
    }
  }
}
