import 'outstock_order_model.dart';

class ProcurementBranchDemand {
  final String branchId;
  final String branchName;
  final int quantity;
  final List<String> itemIds;
  final bool isUrgent;

  const ProcurementBranchDemand({
    required this.branchId,
    required this.branchName,
    required this.quantity,
    this.itemIds = const [],
    this.isUrgent = false,
  });

  factory ProcurementBranchDemand.fromMap(Map<String, dynamic> map) {
    final rawIds = map['item_ids'] ?? map['itemIds'] ?? [];
    final List<String> ids = [];
    if (rawIds is List) {
      for (final id in rawIds) {
        if (id != null) ids.add(id.toString());
      }
    }
    return ProcurementBranchDemand(
      branchId: map['branch_id']?.toString() ?? map['branchId']?.toString() ?? '',
      branchName: map['branch_name']?.toString() ?? map['branchName']?.toString() ?? '',
      quantity: int.tryParse(map['quantity']?.toString() ?? '1') ?? 1,
      itemIds: ids,
      isUrgent: map['is_urgent'] == true || map['isUrgent'] == true,
    );
  }

  Map<String, dynamic> toMap() => {
    'branch_id': branchId,
    'branch_name': branchName,
    'quantity': quantity,
    'item_ids': itemIds,
    'is_urgent': isUrgent,
  };
}

class OutstockProcurementItemModel {
  final String medicationName;
  final OutstockItemCategory category;
  final int totalQuantity;
  final String unitType;
  final int ordersCount;
  final int branchesCount;
  final List<ProcurementBranchDemand> branches;
  final List<String> itemIds;
  final DateTime? oldestOrderTime;
  final bool hasUrgentOrder;
  final double? estimatedPrice;

  const OutstockProcurementItemModel({
    required this.medicationName,
    required this.category,
    required this.totalQuantity,
    this.unitType = 'علبة',
    this.ordersCount = 1,
    this.branchesCount = 1,
    this.branches = const [],
    this.itemIds = const [],
    this.oldestOrderTime,
    this.hasUrgentOrder = false,
    this.estimatedPrice,
  });

  factory OutstockProcurementItemModel.fromMap(Map<String, dynamic> map) {
    final rawBranches = map['branches'] ?? [];
    final List<ProcurementBranchDemand> parsedBranches = [];
    if (rawBranches is List) {
      for (final b in rawBranches) {
        if (b is Map<String, dynamic>) {
          parsedBranches.add(ProcurementBranchDemand.fromMap(b));
        } else if (b is Map) {
          parsedBranches.add(ProcurementBranchDemand.fromMap(Map<String, dynamic>.from(b)));
        }
      }
    }

    final rawIds = map['item_ids'] ?? map['itemIds'] ?? [];
    final List<String> ids = [];
    if (rawIds is List) {
      for (final id in rawIds) {
        if (id != null) ids.add(id.toString());
      }
    }

    DateTime? oldest;
    final rawOldest = map['oldest_order_time'] ?? map['oldestOrderTime'];
    if (rawOldest != null) {
      oldest = DateTime.tryParse(rawOldest.toString());
    }

    return OutstockProcurementItemModel(
      medicationName: map['medication_name']?.toString() ?? map['name']?.toString() ?? '',
      category: OutstockItemCategory.fromString(map['category']?.toString()),
      totalQuantity: int.tryParse(map['total_quantity']?.toString() ?? map['quantity']?.toString() ?? '1') ?? 1,
      unitType: map['unit_type']?.toString() ?? map['unit']?.toString() ?? 'علبة',
      ordersCount: int.tryParse(map['orders_count']?.toString() ?? '1') ?? 1,
      branchesCount: int.tryParse(map['branches_count']?.toString() ?? '${parsedBranches.length}') ?? (parsedBranches.isNotEmpty ? parsedBranches.length : 1),
      branches: parsedBranches,
      itemIds: ids,
      oldestOrderTime: oldest,
      hasUrgentOrder: map['has_urgent_order'] == true || map['is_urgent'] == true,
      estimatedPrice: double.tryParse(map['price']?.toString() ?? ''),
    );
  }

  Map<String, dynamic> toMap() => {
    'medication_name': medicationName,
    'category': category.value,
    'total_quantity': totalQuantity,
    'unit_type': unitType,
    'orders_count': ordersCount,
    'branches_count': branchesCount,
    'branches': branches.map((b) => b.toMap()).toList(),
    'item_ids': itemIds,
    'oldest_order_time': oldestOrderTime?.toIso8601String(),
    'has_urgent_order': hasUrgentOrder,
    'price': estimatedPrice,
  };
}
