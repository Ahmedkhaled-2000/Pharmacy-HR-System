class OutstockCustomerModel {
  final String id;
  final String name;
  final String phone;
  final String? landline;
  final String? address;
  final String? permanentNotes;
  final String? zone;
  final String? branchName;
  final String? primaryBranchId;
  final double walletBalance;
  final int totalOrders;
  final DateTime? createdAt;

  const OutstockCustomerModel({
    required this.id,
    required this.name,
    required this.phone,
    this.landline,
    this.address,
    this.permanentNotes,
    this.zone,
    this.branchName,
    this.primaryBranchId,
    this.walletBalance = 0.0,
    this.totalOrders = 0,
    this.createdAt,
  });

  factory OutstockCustomerModel.fromMap(Map<String, dynamic> map) {
    DateTime? dt;
    final rawDt = map['created_at'] ?? map['createdAt'];
    if (rawDt != null) dt = DateTime.tryParse(rawDt.toString());

    final resolvedName =
        map['full_name']?.toString() ??
        map['name']?.toString() ??
        map['customer_name']?.toString() ??
        '';

    final resolvedPhone =
        map['whatsapp_phone']?.toString() ??
        map['phone']?.toString() ??
        map['customer_phone']?.toString() ??
        '';

    final resolvedLandline =
        map['landline_phone']?.toString() ??
        map['landline']?.toString() ??
        map['customer_landline']?.toString();

    final resolvedTotalOrders =
        int.tryParse(
          (map['real_orders_count'] ??
                  map['total_orders_count'] ??
                  map['total_orders'] ??
                  map['totalOrders'] ??
                  '0')
              .toString(),
        ) ??
        0;

    return OutstockCustomerModel(
      id: map['id']?.toString() ?? '',
      name: resolvedName,
      phone: resolvedPhone,
      landline: resolvedLandline,
      address:
          map['address']?.toString() ?? map['customer_address']?.toString(),
      permanentNotes:
          map['permanent_notes']?.toString() ??
          map['notes']?.toString() ??
          map['customer_permanent_notes']?.toString(),
      zone: map['zone']?.toString() ?? map['delivery_zone']?.toString(),
      branchName: map['branch_name']?.toString(),
      primaryBranchId: map['primary_branch_id']?.toString(),
      walletBalance:
          double.tryParse(
            map['wallet_balance']?.toString() ??
                map['walletBalance']?.toString() ??
                '0',
          ) ??
          0.0,
      totalOrders: resolvedTotalOrders,
      createdAt: dt,
    );
  }

  Map<String, dynamic> toMap() => {
    'id': id,
    'name': name,
    'phone': phone,
    'landline': landline,
    'address': address,
    'permanent_notes': permanentNotes,
    'zone': zone,
    'branch_name': branchName,
    'primary_branch_id': primaryBranchId,
    'wallet_balance': walletBalance,
    'total_orders': totalOrders,
    'created_at': createdAt?.toIso8601String(),
  };
}
