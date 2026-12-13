class BranchPhoneModel {
  final String? id;
  final String number;
  final String type; // 'landline', 'mobile', 'whatsapp'
  final String? label;

  const BranchPhoneModel({
    this.id,
    required this.number,
    this.type = 'landline',
    this.label,
  });

  factory BranchPhoneModel.fromDynamic(dynamic item) {
    if (item is Map) {
      final numStr = (item['number'] ?? item['phone'] ?? '').toString().trim();
      final typeStr = (item['type'] ?? 'landline').toString().toLowerCase();
      return BranchPhoneModel(
        id: item['id']?.toString(),
        number: numStr,
        type: typeStr.contains('what') ? 'whatsapp' : (typeStr.contains('mob') ? 'mobile' : 'landline'),
        label: item['label']?.toString() ?? item['name']?.toString(),
      );
    }
    final raw = item?.toString().trim() ?? '';
    final isMobile = raw.startsWith('01') || raw.startsWith('+201');
    return BranchPhoneModel(
      number: raw,
      type: isMobile ? 'mobile' : 'landline',
    );
  }
}

class BranchAllowedIp {
  final String? id;
  final String ip;
  final String? label;

  const BranchAllowedIp({
    this.id,
    required this.ip,
    this.label,
  });

  factory BranchAllowedIp.fromDynamic(dynamic item) {
    if (item is Map) {
      return BranchAllowedIp(
        id: item['id']?.toString(),
        ip: (item['ip'] ?? '').toString().trim(),
        label: item['label']?.toString(),
      );
    }
    return BranchAllowedIp(
      ip: item?.toString().trim() ?? '',
    );
  }
}

class BranchModel {
  final String id;
  final String name;
  final String? code;
  final String? address;
  final String? phone;
  final List<BranchPhoneModel> phones;
  final double? latitude;
  final double? longitude;
  final double geofenceRadiusMeters;
  final bool ipRestrictionEnabled;
  final List<BranchAllowedIp> allowedIps;

  const BranchModel({
    required this.id,
    required this.name,
    this.code,
    this.address,
    this.phone,
    this.phones = const [],
    this.latitude,
    this.longitude,
    this.geofenceRadiusMeters = 50.0,
    this.ipRestrictionEnabled = false,
    this.allowedIps = const [],
  });

  factory BranchModel.fromMap(Map<String, dynamic> map) {
    final rawIps = map['allowedIps'] ?? map['routerIPs'] ?? [];
    final List<BranchAllowedIp> parsedIps = [];
    if (rawIps is List) {
      for (final item in rawIps) {
        if (item != null) {
          final ipObj = BranchAllowedIp.fromDynamic(item);
          if (ipObj.ip.isNotEmpty) {
            parsedIps.add(ipObj);
          }
        }
      }
    }

    final rawPhones = map['phones'];
    final List<BranchPhoneModel> parsedPhones = [];
    if (rawPhones is List) {
      for (final p in rawPhones) {
        if (p != null) {
          final pObj = BranchPhoneModel.fromDynamic(p);
          if (pObj.number.isNotEmpty) {
            parsedPhones.add(pObj);
          }
        }
      }
    }

    final rawSinglePhone = map['phone']?.toString().trim();
    if (rawSinglePhone != null && rawSinglePhone.isNotEmpty && rawSinglePhone != 'null') {
      if (!parsedPhones.any((p) => p.number == rawSinglePhone)) {
        parsedPhones.insert(0, BranchPhoneModel(number: rawSinglePhone, type: 'landline', label: 'الرقم الرئيسي'));
      }
    }

    final rawWa = map['whatsappPhone']?.toString().trim() ?? map['whatsapp_phone']?.toString().trim();
    if (rawWa != null && rawWa.isNotEmpty && rawWa != 'null') {
      if (!parsedPhones.any((p) => p.number == rawWa)) {
        parsedPhones.add(BranchPhoneModel(number: rawWa, type: 'whatsapp', label: 'واتساب الفرع'));
      }
    }

    final rawRestricted = map['ipRestrictionEnabled'];
    final bool isRestricted = rawRestricted != null
        ? (rawRestricted == true || rawRestricted.toString() == 'true')
        : (parsedIps.isNotEmpty);

    return BranchModel(
      id: String.fromCharCode(0) != map['id'] ? map['id'].toString() : '',
      name: map['name'] ?? map['branchName'] ?? 'الفرع',
      code: map['code']?.toString() ?? map['branchCode']?.toString(),
      address: map['address']?.toString(),
      phone: parsedPhones.isNotEmpty ? parsedPhones.first.number : (rawSinglePhone ?? ''),
      phones: parsedPhones,
      latitude: map['latitude'] != null ? double.tryParse(map['latitude'].toString()) : null,
      longitude: map['longitude'] != null ? double.tryParse(map['longitude'].toString()) : null,
      geofenceRadiusMeters: map['geofenceRadiusMeters'] != null 
          ? double.tryParse(map['geofenceRadiusMeters'].toString()) ?? 50.0 
          : 50.0,
      ipRestrictionEnabled: isRestricted,
      allowedIps: parsedIps,
    );
  }

  Map<String, dynamic> toMap() => {
    'id': id,
    'branchId': id,
    'name': name,
    'branchName': name,
    'code': code,
    'address': address,
    'phone': phone,
    'phones': phones
        .map((p) => {'number': p.number, 'type': p.type, 'label': p.label})
        .toList(),
    'whatsappPhone': phones
        .where((p) => p.type == 'whatsapp')
        .map((p) => p.number)
        .firstOrNull ?? '',
    'latitude': latitude,
    'longitude': longitude,
    'geofenceRadiusMeters': geofenceRadiusMeters,
    'ipRestrictionEnabled': ipRestrictionEnabled,
  };
}
