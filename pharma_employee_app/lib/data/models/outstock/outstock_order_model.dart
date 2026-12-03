import 'package:flutter/material.dart';

/// تصنيف الصنف - إلزامي الاختيار من قبل الصيدلي (دواء أو مستلزمات طبية أو ورقيات أو مستحضرات تجميل)
enum OutstockItemCategory {
  medication('دواء', 'medication'),
  medicalSupplies('مستلزمات طبية', 'medical_supplies'),
  paperwork('ورقيات', 'paperwork'),
  cosmetics('مستحضر تجميل', 'cosmetics');

  final String label;
  final String value;
  const OutstockItemCategory(this.label, this.value);

  static OutstockItemCategory fromString(String? val) {
    final clean = (val ?? '').toLowerCase().trim();
    if (clean == 'cosmetics' || clean == 'cosmetic' || clean.contains('تجميل')) {
      return OutstockItemCategory.cosmetics;
    }
    if (clean == 'medical_supplies' ||
        clean == 'medical_supply' ||
        clean == 'supplies' ||
        clean.contains('مستلزم')) {
      return OutstockItemCategory.medicalSupplies;
    }
    if (clean == 'paperwork' ||
        clean == 'stationery' ||
        clean == 'paper' ||
        clean == 'papers' ||
        clean.contains('ورقي') ||
        clean.contains('مطبوع')) {
      return OutstockItemCategory.paperwork;
    }
    return OutstockItemCategory.medication;
  }
}

/// حالة الصنف في دورة المشتريات
enum OutstockItemStatus {
  pending('بانتظار المشتريات', 'pending'),
  inPreparation('قيد التجهيز 🚚', 'in_preparation'),
  available('متوفر للتسليم ✅', 'available'),
  unavailable('غير متوفر بالسوق ❌', 'unavailable'),
  delivered('تم التسليم 🛍️', 'delivered');

  final String label;
  final String value;
  const OutstockItemStatus(this.label, this.value);

  static const availableByProcurement = OutstockItemStatus.available;
  static const unavailableInMarket = OutstockItemStatus.unavailable;

  Color get color {
    switch (this) {
      case OutstockItemStatus.available:
        return const Color(0xFF16A34A);
      case OutstockItemStatus.inPreparation:
        return const Color(0xFFD97706);
      case OutstockItemStatus.unavailable:
        return const Color(0xFFDC2626);
      case OutstockItemStatus.delivered:
        return const Color(0xFF2563EB);
      case OutstockItemStatus.pending:
      default:
        return const Color(0xFF64748B);
    }
  }

  static OutstockItemStatus fromString(String? val) {
    final clean = (val ?? '').toLowerCase().trim();
    if (clean == 'available' || clean == 'available_by_procurement') {
      return OutstockItemStatus.available;
    }
    if (clean == 'in_preparation') return OutstockItemStatus.inPreparation;
    if (clean == 'unavailable' ||
        clean == 'unavailable_in_market' ||
        clean == 'cancelled') {
      return OutstockItemStatus.unavailable;
    }
    if (clean == 'delivered') return OutstockItemStatus.delivered;
    return OutstockItemStatus.pending;
  }
}

/// درجة استعجال الطلب
enum OutstockUrgency {
  normal('عادي', 'normal'),
  urgent('عاجل جداً ⚡', 'urgent'),
  critical('حرج لمريض 🚨', 'critical');

  final String label;
  final String value;
  const OutstockUrgency(this.label, this.value);

  static OutstockUrgency fromString(String? val) {
    final clean = (val ?? '').toLowerCase().trim();
    if (clean == 'critical' || clean == 'حرج') return OutstockUrgency.critical;
    if (clean == 'urgent' || clean == 'عاجل' || clean == 'عاجل جدا') {
      return OutstockUrgency.urgent;
    }
    return OutstockUrgency.normal;
  }
}

/// نوع الطلب: طلب عميل أو طلب لمخزون الفرع
enum OutstockOrderType {
  customer('طلب عميل', 'customer'),
  branch('نواقص مخزون فرع', 'branch');

  final String label;
  final String value;
  const OutstockOrderType(this.label, this.value);

  static OutstockOrderType fromString(String? val) {
    final clean = (val ?? '').toLowerCase().trim();
    if (clean == 'branch' || clean == 'فرع' || clean == 'مخزون') {
      return OutstockOrderType.branch;
    }
    return OutstockOrderType.customer;
  }
}

/// موديل بديل دوائي مقترح
class OutstockSubstituteModel {
  final String name;
  final double? price;
  final String? activeIngredient;
  final String? manufacturer;
  final bool isAvailableInBranches;

  const OutstockSubstituteModel({
    required this.name,
    this.price,
    this.activeIngredient,
    this.manufacturer,
    this.isAvailableInBranches = false,
  });

  factory OutstockSubstituteModel.fromMap(Map<String, dynamic> map) {
    return OutstockSubstituteModel(
      name: map['name']?.toString() ?? map['medication_name']?.toString() ?? '',
      price: double.tryParse(map['price']?.toString() ?? ''),
      activeIngredient:
          map['active_ingredient']?.toString() ??
          map['activeIngredient']?.toString(),
      manufacturer:
          map['company']?.toString() ?? map['manufacturer']?.toString(),
      isAvailableInBranches:
          map['is_available'] == true || map['available'] == true,
    );
  }

  Map<String, dynamic> toMap() => {
    'name': name,
    'price': price,
    'active_ingredient': activeIngredient,
    'company': manufacturer,
    'is_available': isAvailableInBranches,
  };
}

/// موديل صنف الطلب الفردي
class OutstockOrderItemModel {
  final String id;
  final String orderId;
  final String medicationName;
  final int quantity;
  final String unitType;
  final double price;
  final double? costPrice;
  final OutstockItemCategory category; // إلزامي
  final OutstockItemStatus status;
  final String? procurementNotes;
  final int? suppliedQuantity;
  final String? unavailableReason;
  final List<OutstockSubstituteModel> substitutes;
  final String? repliedBy;
  final DateTime? repliedAt;
  final bool isPrunedFromBill;
  final String? itemImageUrl;
  final bool isPriceEstimated;
  final double? minPrice;
  final double? maxPrice;
  String get notes => procurementNotes ?? '';
  OutstockItemStatus get itemStatus => status;
  double get unitPrice => price;
  double get priceMin => minPrice ?? price;
  double get priceMax => maxPrice ?? price;

  const OutstockOrderItemModel({
    required this.id,
    required this.orderId,
    required this.medicationName,
    required this.quantity,
    this.unitType = 'علبة',
    this.price = 0.0,
    this.costPrice,
    required this.category,
    this.status = OutstockItemStatus.pending,
    this.procurementNotes,
    this.suppliedQuantity,
    this.unavailableReason,
    this.substitutes = const [],
    this.repliedBy,
    this.repliedAt,
    this.isPrunedFromBill = false,
    this.itemImageUrl,
    this.isPriceEstimated = false,
    this.minPrice,
    this.maxPrice,
  });

  factory OutstockOrderItemModel.fromMap(
    Map<String, dynamic> map, {
    String defaultOrderId = '',
  }) {
    final rawSubs = map['substitutes'] ?? map['alternatives'];
    final List<OutstockSubstituteModel> parsedSubs = [];
    if (rawSubs is List) {
      for (final s in rawSubs) {
        if (s is Map<String, dynamic>) {
          parsedSubs.add(OutstockSubstituteModel.fromMap(s));
        } else if (s is String && s.trim().isNotEmpty) {
          parsedSubs.add(OutstockSubstituteModel(name: s.trim()));
        }
      }
    }

    DateTime? repAt;
    final rawRepAt =
        map['procurement_replied_at'] ?? map['replied_at'] ?? map['repliedAt'];
    if (rawRepAt != null) {
      repAt = DateTime.tryParse(rawRepAt.toString());
    }

    return OutstockOrderItemModel(
      id: map['id']?.toString() ?? '',
      orderId: map['order_id']?.toString() ?? defaultOrderId,
      medicationName:
          map['medication_name']?.toString() ?? map['name']?.toString() ?? '',
      quantity: int.tryParse(map['quantity']?.toString() ?? '1') ?? 1,
      unitType:
          map['unit_type']?.toString() ?? map['unit']?.toString() ?? 'علبة',
      price: double.tryParse(map['price']?.toString() ?? '0') ?? 0.0,
      costPrice: double.tryParse(map['cost_price']?.toString() ?? ''),
      category: OutstockItemCategory.fromString(map['category']?.toString()),
      status: OutstockItemStatus.fromString(
        map['item_status']?.toString() ?? map['status']?.toString(),
      ),
      procurementNotes:
          map['procurement_notes']?.toString() ?? map['notes']?.toString(),
      suppliedQuantity: int.tryParse(
        map['supplied_quantity']?.toString() ?? '',
      ),
      unavailableReason: map['unavailable_reason']?.toString(),
      substitutes: parsedSubs,
      repliedBy:
          map['procurement_replied_by']?.toString() ??
          map['replied_by']?.toString(),
      repliedAt: repAt,
      isPrunedFromBill:
          map['pruned_from_bill'] == true || map['prunedFromBill'] == true,
      itemImageUrl: map['image_url']?.toString() ?? map['imageUrl']?.toString(),
      isPriceEstimated:
          map['is_price_estimated'] == true || map['isPriceEstimated'] == true,
      minPrice: double.tryParse(
        map['price_min']?.toString() ??
            map['minPrice']?.toString() ??
            map['min_price']?.toString() ??
            '',
      ),
      maxPrice: double.tryParse(
        map['price_max']?.toString() ??
            map['maxPrice']?.toString() ??
            map['max_price']?.toString() ??
            '',
      ),
    );
  }

  Map<String, dynamic> toMap() => {
    'id': id,
    'order_id': orderId,
    'medication_name': medicationName,
    'quantity': quantity,
    'unit_type': unitType,
    'price': price,
    'cost_price': costPrice,
    'category': category.value,
    'item_status': status.value,
    'procurement_notes': procurementNotes,
    'supplied_quantity': suppliedQuantity,
    'unavailable_reason': unavailableReason,
    'substitutes': substitutes.map((s) => s.toMap()).toList(),
    'procurement_replied_by': repliedBy,
    'procurement_replied_at': repliedAt?.toIso8601String(),
    'pruned_from_bill': isPrunedFromBill,
    'image_url': itemImageUrl,
    'is_price_estimated': isPriceEstimated,
    'price_min': minPrice,
    'price_max': maxPrice,
  };
}

/// الموديل الرئيسي لطلب العميل أو الفرع
class OutstockOrderModel {
  final String id;
  final String orderNumber;
  final OutstockOrderType orderType;
  final String branchId;
  final String branchName;
  final String customerName;
  final String customerPhone;
  final String? customerAddress;
  final String? deliveryZone;
  final String deliveryOption; // 'pickup' | 'delivery'
  final String orderReceiverCode;
  final String orderReceiverName;
  String get createdByPharmacistName => orderReceiverName;
  final OutstockUrgency urgency;
  final String status; // 'pending' | 'in_preparation' | 'available' | 'partially_delivered' | 'delivered' | 'cancelled'
  final String notes;
  final double depositAmount;
  final double totalAmount;
  final double remainingAmount;
  final double discountAmount;
  final String discountType;
  final double netAmount;
  final bool isSplitPayment;
  final double splitCashAmount;
  final double splitElectronicAmount;
  final String paymentMethod;
  final DateTime createdAt;
  final DateTime? sentToProcurementAt;
  final DateTime? procurementRepliedAt;
  final String? procurementRepliedBy;
  final DateTime? deliveredAt;
  final String? deliveredByCode;
  final String? deliveredByName;
  final List<OutstockOrderItemModel> items;
  final String? prescriptionImageUrl;

  const OutstockOrderModel({
    required this.id,
    required this.orderNumber,
    required this.orderType,
    required this.branchId,
    this.branchName = '',
    this.customerName = '',
    this.customerPhone = '',
    this.customerAddress,
    this.deliveryZone,
    this.deliveryOption = 'pickup',
    required this.orderReceiverCode,
    this.orderReceiverName = '',
    this.urgency = OutstockUrgency.normal,
    this.status = 'pending',
    this.notes = '',
    this.depositAmount = 0.0,
    this.totalAmount = 0.0,
    this.remainingAmount = 0.0,
    this.discountAmount = 0.0,
    this.discountType = 'fixed',
    this.netAmount = 0.0,
    this.isSplitPayment = false,
    this.splitCashAmount = 0.0,
    this.splitElectronicAmount = 0.0,
    this.paymentMethod = 'cash',
    required this.createdAt,
    this.sentToProcurementAt,
    this.procurementRepliedAt,
    this.procurementRepliedBy,
    this.deliveredAt,
    this.deliveredByCode,
    this.deliveredByName,
    this.items = const [],
    this.prescriptionImageUrl,
  });

  bool get isDelivered => status == 'delivered';
  bool get isPartiallyDelivered => status == 'partially_delivered';
  bool get isCancelled => status == 'cancelled';
  String? get zone => deliveryZone;
  String? get customerZone => deliveryZone;
  double get depositPaid => depositAmount;

  /// فحص هل الطلب تم الرد عليه من إدارة المشتريات (كلياً أو جزئياً)
  bool get isOrderReplied {
    if (procurementRepliedAt != null) return true;
    final st = status.toLowerCase();
    if ([
      'replied',
      'partially_available',
      'all_available',
      'all_unavailable',
      'ready_for_pickup',
      'completed',
      'delivered',
    ].contains(st)) {
      return true;
    }
    if (items.isNotEmpty) {
      return items.any(
        (i) =>
            i.repliedAt != null ||
            i.isPrunedFromBill ||
            i.status == OutstockItemStatus.available ||
            i.status == OutstockItemStatus.unavailable,
      );
    }
    return false;
  }

  /// فحص هل الطلب لا يزال بانتظار رد المشتريات (يحتوي على أصناف معلقة لم يُرد عليها)
  bool get isWaitingProcurement {
    if (isDelivered || isCancelled) return false;
    // إذا كان الطلب يحتوي على أصناف، ننظر لحالة الأصناف: إذا لم يتبقَ أي صنف pending فهو غير معلق
    if (items.isNotEmpty) {
      final hasPendingItems = items.any(
        (i) => !i.isPrunedFromBill && i.status == OutstockItemStatus.pending,
      );
      return hasPendingItems;
    }
    return status == 'pending' || status == 'waiting_procurement';
  }

  /// هل كافة بنود الطلب غير متوفرة بالسوق
  bool get isAllUnavailable {
    if (status == 'all_unavailable') return true;
    if (items.isEmpty) return false;
    return items.every(
      (i) => i.isPrunedFromBill || i.status == OutstockItemStatus.unavailable,
    );
  }

  /// هل يحتوي على أصناف متوفرة وجاهزة للاستلام
  bool get hasAvailableItems =>
      status == 'available' ||
      status == 'ready' ||
      items.any(
        (i) => i.status == OutstockItemStatus.available && !i.isPrunedFromBill,
      );

  /// هل يحتوي على أصناف قيد التجهيز من المشتريات
  bool get hasInPreparationItems =>
      status == 'in_preparation' ||
      items.any(
        (i) =>
            i.status == OutstockItemStatus.inPreparation && !i.isPrunedFromBill,
      );

  /// هل يحتوي على أصناف غير متوفرة بالسوق
  bool get hasUnavailableItems =>
      status == 'unavailable' ||
      status == 'all_unavailable' ||
      items.any(
        (i) => i.status == OutstockItemStatus.unavailable || i.isPrunedFromBill,
      );

  String get statusLabel {
    switch (status) {
      case 'delivered':
        return 'تم الاستلام بالفرع ✅';
      case 'available':
        return 'جاهز للتسليم 📦';
      case 'in_preparation':
        return 'قيد التجهيز 🚚';
      case 'cancelled':
        return 'ملغي ❌';
      case 'pending':
      default:
        return 'بانتظار المشتريات ⏳';
    }
  }

  Color get statusColor {
    switch (status) {
      case 'delivered':
        return const Color(0xFF16A34A);
      case 'available':
        return const Color(0xFF22C55E);
      case 'in_preparation':
        return const Color(0xFFD97706);
      case 'cancelled':
        return const Color(0xFFDC2626);
      case 'pending':
      default:
        return const Color(0xFF64748B);
    }
  }

  /// حساب عدد الدقائق المنقضية منذ إرسال الطلب للمشتريات لحساب الـ SLA
  int get elapsedMinutesSinceSent {
    final start = sentToProcurementAt ?? createdAt;
    return DateTime.now().difference(start).inMinutes;
  }

  factory OutstockOrderModel.fromMap(Map<String, dynamic> map) {
    final rawItems = map['items'] ?? [];
    final List<OutstockOrderItemModel> parsedItems = [];
    final orderId = map['id']?.toString() ?? '';

    if (rawItems is List) {
      for (final it in rawItems) {
        if (it is Map<String, dynamic>) {
          parsedItems.add(
            OutstockOrderItemModel.fromMap(it, defaultOrderId: orderId),
          );
        } else if (it is Map) {
          parsedItems.add(
            OutstockOrderItemModel.fromMap(
              Map<String, dynamic>.from(it),
              defaultOrderId: orderId,
            ),
          );
        }
      }
    }

    DateTime parsedCreated = DateTime.now();
    final rawCreated = map['created_at'] ?? map['createdAt'];
    if (rawCreated != null) {
      parsedCreated =
          DateTime.tryParse(rawCreated.toString()) ?? DateTime.now();
    }

    DateTime? parsedSent;
    final rawSent = map['sent_to_procurement_at'] ?? map['sentToProcurementAt'];
    if (rawSent != null) {
      parsedSent = DateTime.tryParse(rawSent.toString());
    }

    DateTime? parsedReplied;
    final rawReplied =
        map['procurement_replied_at'] ?? map['procurementRepliedAt'];
    if (rawReplied != null) {
      parsedReplied = DateTime.tryParse(rawReplied.toString());
    }

    DateTime? parsedDelivered;
    final rawDelivered = map['delivered_at'] ?? map['deliveredAt'];
    if (rawDelivered != null) {
      parsedDelivered = DateTime.tryParse(rawDelivered.toString());
    }

    final total =
        double.tryParse(
          map['total_amount']?.toString() ??
              map['totalAmount']?.toString() ??
              '0',
        ) ??
        0.0;
    final deposit =
        double.tryParse(
          map['deposit_amount']?.toString() ??
              map['depositAmount']?.toString() ??
              '0',
        ) ??
        0.0;
    final remaining =
        double.tryParse(
          map['remaining_amount']?.toString() ??
              map['remainingAmount']?.toString() ??
              '${total - deposit}',
        ) ??
        (total - deposit);
    final disc =
        double.tryParse(
          map['discount_amount']?.toString() ??
              map['discountAmount']?.toString() ??
              map['discount_value']?.toString() ??
              map['discountValue']?.toString() ??
              '0',
        ) ??
        0.0;
    final discType =
        map['discount_type']?.toString() ??
        map['discountType']?.toString() ??
        'fixed';
    final net =
        double.tryParse(
          map['net_amount']?.toString() ??
              map['netAmount']?.toString() ??
              '${total - disc}',
        ) ??
        (total - disc);
    final isSplit =
        map['is_split_payment'] == true || map['isSplitPayment'] == true;
    final sCash =
        double.tryParse(
          map['split_cash_amount']?.toString() ??
              map['splitCashAmount']?.toString() ??
              '0',
        ) ??
        0.0;
    final sElec =
        double.tryParse(
          map['split_electronic_amount']?.toString() ??
              map['splitElectronicAmount']?.toString() ??
              '0',
        ) ??
        0.0;

    return OutstockOrderModel(
      id: orderId,
      orderNumber:
          map['order_number']?.toString() ??
          map['orderNumber']?.toString() ??
          orderId,
      orderType: OutstockOrderType.fromString(
        map['order_type']?.toString() ?? map['orderType']?.toString(),
      ),
      branchId:
          map['branch_id']?.toString() ?? map['branchId']?.toString() ?? '',
      branchName:
          map['branch_name']?.toString() ?? map['branchName']?.toString() ?? '',
      customerName:
          map['customer_name']?.toString() ??
          map['customerName']?.toString() ??
          '',
      customerPhone:
          map['customer_phone']?.toString() ??
          map['customerPhone']?.toString() ??
          '',
      customerAddress:
          map['customer_address']?.toString() ??
          map['customerAddress']?.toString(),
      deliveryZone: map['delivery_zone']?.toString() ?? map['zone']?.toString(),
      deliveryOption:
          map['delivery_option']?.toString() ??
          map['deliveryOption']?.toString() ??
          'pickup',
      orderReceiverCode:
          map['order_receiver_code']?.toString() ??
          map['orderReceiverCode']?.toString() ??
          '',
      orderReceiverName:
          map['order_receiver_name']?.toString() ??
          map['orderReceiverName']?.toString() ??
          '',
      urgency: OutstockUrgency.fromString(
        map['urgency']?.toString() ??
            (map['is_urgent'] == true ? 'urgent' : 'normal'),
      ),
      status: map['status']?.toString() ?? 'pending',
      notes: map['notes']?.toString() ?? '',
      depositAmount: deposit,
      totalAmount: total,
      remainingAmount: remaining > 0 ? remaining : 0.0,
      discountAmount: disc,
      discountType: discType,
      netAmount: net,
      isSplitPayment: isSplit,
      splitCashAmount: sCash,
      splitElectronicAmount: sElec,
      paymentMethod:
          map['payment_method']?.toString() ??
          map['paymentMethod']?.toString() ??
          'cash',
      createdAt: parsedCreated,
      sentToProcurementAt: parsedSent,
      procurementRepliedAt: parsedReplied,
      procurementRepliedBy:
          map['procurement_replied_by']?.toString() ??
          map['procurementRepliedBy']?.toString() ??
          (parsedItems.isNotEmpty ? parsedItems.first.repliedBy : null),
      deliveredAt: parsedDelivered,
      deliveredByCode:
          map['delivered_by_code']?.toString() ??
          map['deliveredByCode']?.toString(),
      deliveredByName:
          map['delivered_by_name']?.toString() ??
          map['deliveredByName']?.toString(),
      items: parsedItems,
      prescriptionImageUrl:
          map['prescription_image_url']?.toString() ??
          map['prescriptionImageUrl']?.toString() ??
          map['image_url']?.toString(),
    );
  }

  Map<String, dynamic> toMap() => {
    'id': id,
    'order_number': orderNumber,
    'order_type': orderType.value,
    'branch_id': branchId,
    'branch_name': branchName,
    'customer_name': customerName,
    'customer_phone': customerPhone,
    'customer_address': customerAddress,
    'delivery_zone': deliveryZone,
    'delivery_option': deliveryOption,
    'order_receiver_code': orderReceiverCode,
    'order_receiver_name': orderReceiverName,
    'urgency': urgency.value,
    'status': status,
    'notes': notes,
    'deposit_amount': depositAmount,
    'total_amount': totalAmount,
    'remaining_amount': remainingAmount,
    'discount_amount': discountAmount,
    'discount_type': discountType,
    'net_amount': netAmount,
    'is_split_payment': isSplitPayment,
    'split_cash_amount': splitCashAmount,
    'split_electronic_amount': splitElectronicAmount,
    'payment_method': paymentMethod,
    'created_at': createdAt.toIso8601String(),
    'sent_to_procurement_at': sentToProcurementAt?.toIso8601String(),
    'procurement_replied_at': procurementRepliedAt?.toIso8601String(),
    'procurement_replied_by': procurementRepliedBy,
    'delivered_at': deliveredAt?.toIso8601String(),
    'delivered_by_code': deliveredByCode,
    'delivered_by_name': deliveredByName,
    'items': items.map((i) => i.toMap()).toList(),
    'prescription_image_url': prescriptionImageUrl,
  };
}
