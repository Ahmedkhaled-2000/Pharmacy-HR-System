class PermissionModel {
  // 💵 الرواتب والماليات
  final bool canViewSalary;
  final bool canViewAdjustments;
  final bool canAddAdjustment;
  final bool canExportExcel;
  final bool canApplyLoan;

  // 📋 الطلبات والخدمات
  final bool canApplyLeave;
  final bool canApplyPermission;
  final bool canApplySwap;
  final bool canApplyResignation;

  // ⏱️ الحضور والانصراف والجدول
  final bool canViewShifts;
  final bool canViewRoster;
  final bool canStartEnd;        // تسجيل الحضور المباشر بلمسة واحدة من الصفحة
  final bool canLivePunch;       // البصمة الحية (الوجه / الكاميرا)
  final bool canEnrollBiometric; // تسجيل وتحديث البصمة الذاتية
  final bool canManualShift;     // تسجيل وردية يدوية
  final bool canEditShift;       // تعديل وتصحيح ساعات الورديات

  // ⚖️ اللائحة والتقييمات
  final bool canViewBylaws;
  final bool canViewEvaluations;
  final bool canSubmitComplaint;

  // 🪪 الملف الشخصي والتوصيل
  final bool canViewProfile;
  final bool canViewBranchAddresses;
  final bool canViewAddresses;
  final bool canAccessKiosk;

  const PermissionModel({
    this.canViewSalary = true,
    this.canViewAdjustments = true,
    this.canAddAdjustment = false,
    this.canExportExcel = true,
    this.canApplyLoan = true,
    this.canApplyLeave = true,
    this.canApplyPermission = true,
    this.canApplySwap = true,
    this.canApplyResignation = true,
    this.canViewShifts = true,
    this.canViewRoster = true,
    this.canStartEnd = true,
    this.canLivePunch = true,
    this.canEnrollBiometric = true,
    this.canManualShift = false,
    this.canEditShift = false,
    this.canViewBylaws = true,
    this.canViewEvaluations = true,
    this.canSubmitComplaint = true,
    this.canViewProfile = true,
    this.canViewBranchAddresses = true,
    this.canViewAddresses = true,
    this.canAccessKiosk = true,
  });

  const PermissionModel.restrictedFallback()
      : canViewSalary = false,
        canViewAdjustments = false,
        canAddAdjustment = false,
        canExportExcel = false,
        canApplyLoan = false,
        canApplyLeave = false,
        canApplyPermission = false,
        canApplySwap = false,
        canApplyResignation = false,
        canViewShifts = false,
        canViewRoster = false,
        canStartEnd = false,
        canLivePunch = false,
        canEnrollBiometric = false,
        canManualShift = false,
        canEditShift = false,
        canViewBylaws = false,
        canViewEvaluations = false,
        canSubmitComplaint = false,
        canViewProfile = true,
        canViewBranchAddresses = false,
        canViewAddresses = false,
        canAccessKiosk = false;

  factory PermissionModel.fromMap(Map<String, dynamic>? map) {
    if (map == null) return const PermissionModel();

    bool? readExplicit(String key) {
      if (map.containsKey(key) && map[key] is bool) return map[key] as bool;
      if (key == 'canAccessKiosk' && map['kiosk'] is bool) {
        return map['kiosk'] as bool;
      }
      final action = key.startsWith('can') ? key.substring(3) : key;
      if (map.containsKey(action) && map[action] is bool) {
        return map[action] as bool;
      }
      if (map.containsKey('allow$action') && map['allow$action'] is bool) {
        return map['allow$action'] as bool;
      }
      return null;
    }

    bool resolve(String key, bool defaultVal) => readExplicit(key) ?? defaultVal;

    final addr = readExplicit('canViewBranchAddresses') ??
        readExplicit('canViewAddresses') ??
        true;

    return PermissionModel(
      canViewSalary: resolve('canViewSalary', true),
      canViewAdjustments: resolve('canViewAdjustments', true),
      canAddAdjustment: resolve('canAddAdjustment', false),
      canExportExcel: resolve('canExportExcel', true),
      canApplyLoan: resolve('canApplyLoan', true),
      canApplyLeave: resolve('canApplyLeave', true),
      canApplyPermission: resolve('canApplyPermission', true),
      canApplySwap: resolve('canApplySwap', true),
      canApplyResignation: resolve('canApplyResignation', true),
      canViewShifts: resolve('canViewShifts', true),
      canViewRoster: resolve('canViewRoster', true),
      canStartEnd: resolve('canStartEnd', true),
      canLivePunch: resolve('canLivePunch', true),
      canEnrollBiometric: resolve('canEnrollBiometric', true),
      canManualShift: resolve('canManualShift', false),
      canEditShift: resolve('canEditShift', false),
      canViewBylaws: resolve('canViewBylaws', true),
      canViewEvaluations: resolve('canViewEvaluations', true),
      canSubmitComplaint: resolve('canSubmitComplaint', true),
      canViewProfile: resolve('canViewProfile', true),
      canViewBranchAddresses: addr,
      canViewAddresses: addr,
      canAccessKiosk: resolve('canAccessKiosk', true),
    );
  }

  static const Map<String, String> _legacyAliasMap = {
    'kiosk': 'canAccessKiosk',
    'biometrics': 'canLivePunch',
    'missedPunches': 'canManualShift',
    'salary': 'canViewSalary',
    'adjustments': 'canViewAdjustments',
    'loans': 'canApplyLoan',
    'shifts': 'canViewShifts',
    'roster': 'canViewRoster',
    'leaves': 'canApplyLeave',
    'permissions': 'canApplyPermission',
    'swaps': 'canApplySwap',
    'resignations': 'canApplyResignation',
    'bylaws': 'canViewBylaws',
    'evaluations': 'canViewEvaluations',
    'profile': 'canViewProfile',
    'branches': 'canViewBranchAddresses',
  };

  /// دمج هرمي صارم متطابق 1:1 مع الخادم (طبقة الموظف التاريخية ← حوكمة الموبايل العام ← الفرع ← الموظف ← استجابة الخادم)
  static PermissionModel resolveHierarchical({
    Map<String, dynamic>? empJson,
    Map<String, dynamic>? orgSettings,
    Map<String, dynamic>? effectivePermissionsOverride,
  }) {
    final merged = <String, dynamic>{};

    void mergeLayer(dynamic raw) {
      if (raw is! Map) return;
      final normalized = <String, bool>{};
      void applyEntry(String rawKey, bool val) {
        if (_legacyAliasMap.containsKey(rawKey)) {
          final target = _legacyAliasMap[rawKey]!;
          normalized[target] = val;
          if (target == 'canViewBranchAddresses') {
            normalized['canViewAddresses'] = val;
          }
          return;
        }
        final canonical = rawKey.startsWith('can')
            ? rawKey
            : (rawKey.startsWith('allow')
                ? 'can${rawKey.substring(5)}'
                : 'can${rawKey[0].toUpperCase()}${rawKey.substring(1)}');
        if (_canonicalKeys.contains(canonical)) {
          normalized[canonical] = val;
          if (canonical == 'canViewBranchAddresses') {
            normalized['canViewAddresses'] = val;
          }
        }
      }

      for (final entry in raw.entries) {
        final k = entry.key.toString();
        final v = entry.value;
        if (v is bool && !k.startsWith('can')) applyEntry(k, v);
      }
      for (final entry in raw.entries) {
        final k = entry.key.toString();
        final v = entry.value;
        if (v is bool && k.startsWith('can')) applyEntry(k, v);
      }
      merged.addAll(normalized);
    }

    final empId = empJson?['id']?.toString().trim() ?? '';
    final empCode = empJson?['code']?.toString().trim() ?? '';

    // 1. الطبقة التاريخية الأدنى (لا تتجاوز إغلاق حوكمة الأندرويد العام أو الفرع)
    mergeLayer(orgSettings?['permissions']);
    mergeLayer(empJson?['permissions']);
    final orgEmpPerms = orgSettings?['empPermissions'] is Map
        ? Map<String, dynamic>.from(orgSettings!['empPermissions'] as Map)
        : <String, dynamic>{};
    if (empCode.isNotEmpty && orgEmpPerms[empCode] is Map) {
      mergeLayer(orgEmpPerms[empCode]);
    }
    if (empId.isNotEmpty && orgEmpPerms[empId] is Map) {
      mergeLayer(orgEmpPerms[empId]);
    }
    if (empJson != null) {
      for (final key in _canonicalKeys) {
        if (empJson[key] is bool) {
          merged[key] = empJson[key];
        }
      }
    }

    // 2. حوكمة تطبيق الأندرويد الرسمية (العام → الفرع → الموظف)
    final mobCfg = orgSettings?['mobileAppPermissions'] is Map
        ? Map<String, dynamic>.from(orgSettings!['mobileAppPermissions'] as Map)
        : <String, dynamic>{};
    mergeLayer(mobCfg['global']);

    final branchOverrides = mobCfg['branches'] is Map
        ? Map<String, dynamic>.from(mobCfg['branches'] as Map)
        : <String, dynamic>{};
    final empBranchId = empJson?['branchId']?.toString().trim() ?? '';
    if (empBranchId.isNotEmpty && branchOverrides[empBranchId] is Map) {
      mergeLayer(branchOverrides[empBranchId]);
    }
    final rawEmpBranches = empJson?['branches'];
    if (rawEmpBranches is List) {
      for (final b in rawEmpBranches) {
        final bId = b is Map
            ? (b['id'] ?? b['branchId'])?.toString().trim() ?? ''
            : b?.toString().trim() ?? '';
        if (bId.isNotEmpty && branchOverrides[bId] is Map) {
          mergeLayer(branchOverrides[bId]);
        }
      }
    }

    final mobEmpPerms = mobCfg['employees'] is Map
        ? Map<String, dynamic>.from(mobCfg['employees'] as Map)
        : <String, dynamic>{};
    if (empCode.isNotEmpty && mobEmpPerms[empCode] is Map) {
      mergeLayer(mobEmpPerms[empCode]);
    }
    if (empId.isNotEmpty && mobEmpPerms[empId] is Map) {
      mergeLayer(mobEmpPerms[empId]);
    }

    // 3. استجابة الخادم المحسوبة مسبقاً تملك الأولوية النهائية القاطعة
    mergeLayer(effectivePermissionsOverride);
    mergeLayer(empJson?['effectivePermissions']);

    return PermissionModel.fromMap(merged);
  }

  static const List<String> _canonicalKeys = [
    'canViewSalary',
    'canViewAdjustments',
    'canAddAdjustment',
    'canExportExcel',
    'canApplyLoan',
    'canApplyLeave',
    'canApplyPermission',
    'canApplySwap',
    'canApplyResignation',
    'canViewShifts',
    'canViewRoster',
    'canStartEnd',
    'canLivePunch',
    'canEnrollBiometric',
    'canManualShift',
    'canEditShift',
    'canViewBylaws',
    'canViewEvaluations',
    'canSubmitComplaint',
    'canViewProfile',
    'canViewBranchAddresses',
    'canViewAddresses',
    'canAccessKiosk',
  ];

  Map<String, dynamic> toMap() {
    return {
      'canViewSalary': canViewSalary,
      'canViewAdjustments': canViewAdjustments,
      'canAddAdjustment': canAddAdjustment,
      'canExportExcel': canExportExcel,
      'canApplyLoan': canApplyLoan,
      'canApplyLeave': canApplyLeave,
      'canApplyPermission': canApplyPermission,
      'canApplySwap': canApplySwap,
      'canApplyResignation': canApplyResignation,
      'canViewShifts': canViewShifts,
      'canViewRoster': canViewRoster,
      'canStartEnd': canStartEnd,
      'canLivePunch': canLivePunch,
      'canEnrollBiometric': canEnrollBiometric,
      'canManualShift': canManualShift,
      'canEditShift': canEditShift,
      'canViewBylaws': canViewBylaws,
      'canViewEvaluations': canViewEvaluations,
      'canSubmitComplaint': canSubmitComplaint,
      'canViewProfile': canViewProfile,
      'canViewBranchAddresses': canViewBranchAddresses,
      'canViewAddresses': canViewAddresses,
      'canAccessKiosk': canAccessKiosk,
    };
  }

  bool get hasAnyRequestAccess =>
      canApplyLeave ||
      canApplyPermission ||
      canApplyLoan ||
      canApplySwap ||
      canApplyResignation ||
      canManualShift;

  bool isPermActive(String key, {bool defaultVal = true}) {
    switch (key) {
      case 'canAccessKiosk': return canAccessKiosk;
      case 'canViewSalary': return canViewSalary;
      case 'canViewAdjustments': return canViewAdjustments;
      case 'canAddAdjustment': return canAddAdjustment;
      case 'canExportExcel': return canExportExcel;
      case 'canApplyLoan': return canApplyLoan;
      case 'canApplyLeave': return canApplyLeave;
      case 'canApplyPermission': return canApplyPermission;
      case 'canApplySwap': return canApplySwap;
      case 'canApplyResignation': return canApplyResignation;
      case 'canViewShifts': return canViewShifts;
      case 'canViewRoster': return canViewRoster;
      case 'canStartEnd': return canStartEnd;
      case 'canLivePunch': return canLivePunch;
      case 'canEnrollBiometric': return canEnrollBiometric;
      case 'canManualShift': return canManualShift;
      case 'canEditShift': return canEditShift;
      case 'canViewBylaws': return canViewBylaws;
      case 'canViewEvaluations': return canViewEvaluations;
      case 'canSubmitComplaint': return canSubmitComplaint;
      case 'canViewProfile': return canViewProfile;
      case 'canViewBranchAddresses': return canViewBranchAddresses;
      case 'canViewAddresses': return canViewAddresses;
      default: return defaultVal;
    }
  }
}
