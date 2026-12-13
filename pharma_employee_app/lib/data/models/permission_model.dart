class PermissionModel {
  // 💵 الرواتب والماليات
  final bool canViewSalary;
  final bool canViewAdjustments;
  final bool canAddAdjustment;
  final bool canExportExcel;
  final bool canApplyLoan;

  // 📋 الطلبات والخدمات
  final bool canAccessRequestsHub;
  final bool canApplyLeave;
  final bool canApplyPermission;
  final bool canApplySwap;
  final bool canApplyResignation;

  // ⏱️ الحضور والانصراف والجدول
  final bool canViewDashboard;
  final bool canViewShifts;
  final bool canViewRoster;
  final bool canStartEnd;        // تسجيل الحضور المباشر بلمسة واحدة من الصفحة
  final bool canLivePunch;       // البصمة الحية (الوجه / الكاميرا)
  final bool canEnrollBiometric; // تسجيل وتحديث البصمة الذاتية
  final bool canManualShift;     // تسجيل وردية يدوية
  final bool canEditShift;       // تعديل وتصحيح ساعات الورديات

  // ⚖️ اللائحة والتقييمات
  final bool canViewBylaws;
  final bool canViewPenalties;
  final bool canViewEvaluations;
  final bool canSubmitComplaint;

  // 🪪 الملف الشخصي والتوصيل والإعدادات
  final bool canViewProfile;
  final bool canEditPersonalProfile;
  final bool canViewBranchAddresses;
  final bool canViewAddresses;
  final bool canAccessKiosk;
  final bool canViewSettings;

  const PermissionModel({
    this.canViewDashboard = true,
    this.canViewSalary = true,
    this.canViewAdjustments = true,
    this.canAddAdjustment = false,
    this.canExportExcel = true,
    this.canApplyLoan = true,
    this.canAccessRequestsHub = true,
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
    this.canViewPenalties = true,
    this.canViewEvaluations = true,
    this.canSubmitComplaint = true,
    this.canViewProfile = true,
    this.canEditPersonalProfile = false,
    this.canViewBranchAddresses = true,
    this.canViewAddresses = true,
    this.canAccessKiosk = true,
    this.canViewSettings = true,
  });

  const PermissionModel.restrictedFallback()
      : canViewDashboard = true,
        canViewSalary = false,
        canViewAdjustments = false,
        canAddAdjustment = false,
        canExportExcel = false,
        canApplyLoan = false,
        canAccessRequestsHub = false,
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
        canViewPenalties = false,
        canViewEvaluations = false,
        canSubmitComplaint = false,
        canViewProfile = true,
        canEditPersonalProfile = false,
        canViewBranchAddresses = false,
        canViewAddresses = false,
        canAccessKiosk = false,
        canViewSettings = true;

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
      canViewDashboard: resolve('canViewDashboard', true),
      canViewSalary: resolve('canViewSalary', true),
      canViewAdjustments: resolve('canViewAdjustments', true),
      canAddAdjustment: resolve('canAddAdjustment', false),
      canExportExcel: resolve('canExportExcel', true),
      canApplyLoan: resolve('canApplyLoan', true),
      canAccessRequestsHub: resolve('canAccessRequestsHub', true),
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
      canViewPenalties: resolve('canViewPenalties', true),
      canViewEvaluations: resolve('canViewEvaluations', true),
      canSubmitComplaint: resolve('canSubmitComplaint', true),
      canViewProfile: resolve('canViewProfile', true),
      canEditPersonalProfile: resolve('canEditPersonalProfile', false),
      canViewBranchAddresses: addr,
      canViewAddresses: addr,
      canAccessKiosk: resolve('canAccessKiosk', true),
      canViewSettings: resolve('canViewSettings', true),
    );
  }

  static const Map<String, String> _legacyAliasMap = {
    'dashboard': 'canViewDashboard',
    'kiosk': 'canAccessKiosk',
    'biometrics': 'canLivePunch',
    'missedPunches': 'canManualShift',
    'salary': 'canViewSalary',
    'adjustments': 'canViewAdjustments',
    'loans': 'canApplyLoan',
    'shifts': 'canViewShifts',
    'roster': 'canViewRoster',
    'requests': 'canAccessRequestsHub',
    'leaves': 'canApplyLeave',
    'permissions': 'canApplyPermission',
    'swaps': 'canApplySwap',
    'resignations': 'canApplyResignation',
    'bylaws': 'canViewBylaws',
    'penalties': 'canViewPenalties',
    'evaluations': 'canViewEvaluations',
    'profile': 'canViewProfile',
    'editProfile': 'canEditPersonalProfile',
    'editPersonalProfile': 'canEditPersonalProfile',
    'branches': 'canViewBranchAddresses',
    'settings': 'canViewSettings',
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

    // 2.5 المنح الزمنية النشطة الفردية للموظف (Timed Employee Grants)
    final grantsStore = mobCfg['timedEmployeeGrants'] is Map
        ? Map<String, dynamic>.from(mobCfg['timedEmployeeGrants'] as Map)
        : <String, dynamic>{};
    final nowDt = DateTime.now();
    final cleanCode = empCode.replaceFirst('emp_', '');
    final cleanId = empId.replaceFirst('emp_', '');
    for (final candidateKey in <String>[
      if (empCode.isNotEmpty) empCode,
      if (empId.isNotEmpty) empId,
      if (cleanCode.isNotEmpty) cleanCode,
      if (cleanId.isNotEmpty) cleanId,
    ]) {
      final empGrants = grantsStore[candidateKey];
      if (empGrants is! Map) continue;
      for (final entry in empGrants.entries) {
        final g = entry.value;
        if (g is! Map || g['granted'] == false) continue;
        final startsStr = g['startsAt']?.toString();
        final startDt = startsStr != null ? DateTime.tryParse(startsStr) : null;
        if (startDt != null && startDt.isAfter(nowDt)) continue;
        final isPermanent = g['permanent'] == true || g['expiresAt'] == null;
        final expStr = g['expiresAt']?.toString();
        final expDt = expStr != null ? DateTime.tryParse(expStr) : null;
        if (!isPermanent && (expDt == null || !expDt.isAfter(nowDt))) continue;
        mergeLayer(<String, dynamic>{entry.key.toString(): true});
      }
    }

    final rawActiveGrants = empJson?['activeTimedGrants'];
    if (rawActiveGrants is List) {
      for (final g in rawActiveGrants) {
        if (g is! Map || g['granted'] == false) continue;
        final permKey = g['permKey']?.toString() ?? g['permissionKey']?.toString() ?? '';
        if (permKey.isEmpty) continue;
        final startsStr = g['startsAt']?.toString();
        final startDt = startsStr != null ? DateTime.tryParse(startsStr) : null;
        if (startDt != null && startDt.isAfter(nowDt)) continue;
        final isPermanent = g['permanent'] == true || g['expiresAt'] == null;
        final expStr = g['expiresAt']?.toString();
        final expDt = expStr != null ? DateTime.tryParse(expStr) : null;
        if (!isPermanent && (expDt == null || !expDt.isAfter(nowDt))) continue;
        mergeLayer(<String, dynamic>{permKey: true});
      }
    }

    // 3. استجابة الخادم المحسوبة مسبقاً تملك الأولوية النهائية القاطعة
    mergeLayer(effectivePermissionsOverride);
    mergeLayer(empJson?['effectivePermissions']);

    return PermissionModel.fromMap(merged);
  }

  /// استخراج قائمة المنح الزمنية النشطة للموظف من إعدادات المنظومة
  static List<Map<String, dynamic>> extractActiveTimedGrants({
    Map<String, dynamic>? empJson,
    Map<String, dynamic>? orgSettings,
  }) {
    final mobCfg = orgSettings?['mobileAppPermissions'] is Map
        ? Map<String, dynamic>.from(orgSettings!['mobileAppPermissions'] as Map)
        : <String, dynamic>{};
    final grantsStore = mobCfg['timedEmployeeGrants'] is Map
        ? Map<String, dynamic>.from(mobCfg['timedEmployeeGrants'] as Map)
        : <String, dynamic>{};
    final nowDt = DateTime.now();
    final empId = empJson?['id']?.toString().trim() ?? '';
    final empCode = empJson?['code']?.toString().trim() ?? '';
    final cleanCode = empCode.replaceFirst('emp_', '');
    final cleanId = empId.replaceFirst('emp_', '');
    final byPerm = <String, Map<String, dynamic>>{};

    for (final candidateKey in <String>[
      if (empCode.isNotEmpty) empCode,
      if (empId.isNotEmpty) empId,
      if (cleanCode.isNotEmpty) cleanCode,
      if (cleanId.isNotEmpty) cleanId,
    ]) {
      final empGrants = grantsStore[candidateKey];
      if (empGrants is! Map) continue;
      for (final entry in empGrants.entries) {
        final g = entry.value;
        if (g is! Map || g['granted'] == false) continue;
        final canonical = canonicalKeyFor(g['permKey']?.toString() ?? entry.key.toString());
        if (canonical == null) continue;
        final startsStr = g['startsAt']?.toString();
        final startDt = startsStr != null ? DateTime.tryParse(startsStr) : null;
        if (startDt != null && startDt.isAfter(nowDt)) continue;
        final isPermanent = g['permanent'] == true || g['expiresAt'] == null;
        final expStr = g['expiresAt']?.toString();
        final expDt = expStr != null ? DateTime.tryParse(expStr) : null;
        if (!isPermanent && (expDt == null || !expDt.isAfter(nowDt))) continue;
        byPerm[canonical] = Map<String, dynamic>.from(g);
      }
    }
    return byPerm.values.toList();
  }

  /// استخراج خريطة سلوك الحظر الفردي لكل شاشة ('locked' | 'stealth') هرمياً
  static Map<String, String> resolveScreenBlockModes({
    Map<String, dynamic>? empJson,
    Map<String, dynamic>? orgSettings,
    Map<String, dynamic>? serverScreenBlockModes,
  }) {
    final mobCfg = orgSettings?['mobileAppPermissions'] is Map
        ? Map<String, dynamic>.from(orgSettings!['mobileAppPermissions'] as Map)
        : <String, dynamic>{};
    final rawDefaultMode = mobCfg['displayMode']?.toString().trim().toLowerCase();
    final defaultMode = rawDefaultMode == 'locked' ? 'locked' : 'stealth';

    final out = <String, String>{
      for (final k in _canonicalKeys) k: defaultMode,
    };

    void mergeModes(dynamic raw) {
      if (raw is! Map) return;
      for (final entry in raw.entries) {
        final rawK = entry.key.toString();
        final vStr = entry.value?.toString().trim().toLowerCase() ?? '';
        final cleanMode = vStr == 'locked'
            ? 'locked'
            : ((vStr == 'stealth' || vStr == 'hidden') ? 'stealth' : null);
        if (cleanMode == null) continue;
        final canonical = canonicalKeyFor(rawK);
        if (canonical != null) {
          out[canonical] = cleanMode;
          if (canonical == 'canViewBranchAddresses') {
            out['canViewAddresses'] = cleanMode;
          } else if (canonical == 'canViewAddresses') {
            out['canViewBranchAddresses'] = cleanMode;
          }
        }
      }
    }

    mergeModes(mobCfg['globalBlockModes']);
    final bModes = mobCfg['branchesBlockModes'];
    if (bModes is Map) {
      final empBranchId = empJson?['branchId']?.toString().trim() ?? '';
      if (empBranchId.isNotEmpty) mergeModes(bModes[empBranchId]);
      final rawEmpBranches = empJson?['branches'];
      if (rawEmpBranches is List) {
        for (final b in rawEmpBranches) {
          final bId = b is Map
              ? (b['id'] ?? b['branchId'])?.toString().trim() ?? ''
              : b?.toString().trim() ?? '';
          if (bId.isNotEmpty) mergeModes(bModes[bId]);
        }
      }
    }
    final eModes = mobCfg['employeesBlockModes'];
    if (eModes is Map) {
      final empCode = empJson?['code']?.toString().trim() ?? '';
      final empId = empJson?['id']?.toString().trim() ?? '';
      if (empCode.isNotEmpty) mergeModes(eModes[empCode]);
      if (empId.isNotEmpty) mergeModes(eModes[empId]);
    }
    mergeModes(serverScreenBlockModes);
    mergeModes(empJson?['screenBlockModes']);
    return out;
  }

  static String? canonicalKeyFor(String rawKey) {
    final k = rawKey.trim();
    if (k.isEmpty) return null;
    if (_legacyAliasMap.containsKey(k)) return _legacyAliasMap[k];
    final canonical = k.startsWith('can')
        ? k
        : (k.startsWith('allow')
            ? 'can${k.substring(5)}'
            : 'can${k[0].toUpperCase()}${k.substring(1)}');
    if (_canonicalKeys.contains(canonical)) return canonical;
    return null;
  }

  static List<String> get canonicalKeys => _canonicalKeys;

  static const List<String> _canonicalKeys = [
    'canViewDashboard',
    'canViewSalary',
    'canViewAdjustments',
    'canAddAdjustment',
    'canExportExcel',
    'canApplyLoan',
    'canAccessRequestsHub',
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
    'canViewPenalties',
    'canViewEvaluations',
    'canSubmitComplaint',
    'canViewProfile',
    'canEditPersonalProfile',
    'canViewBranchAddresses',
    'canViewAddresses',
    'canAccessKiosk',
    'canViewSettings',
  ];

  Map<String, dynamic> toMap() {
    return {
      'canViewDashboard': canViewDashboard,
      'canViewSalary': canViewSalary,
      'canViewAdjustments': canViewAdjustments,
      'canAddAdjustment': canAddAdjustment,
      'canExportExcel': canExportExcel,
      'canApplyLoan': canApplyLoan,
      'canAccessRequestsHub': canAccessRequestsHub,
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
      'canViewPenalties': canViewPenalties,
      'canViewEvaluations': canViewEvaluations,
      'canSubmitComplaint': canSubmitComplaint,
      'canViewProfile': canViewProfile,
      'canEditPersonalProfile': canEditPersonalProfile,
      'canViewBranchAddresses': canViewBranchAddresses,
      'canViewAddresses': canViewAddresses,
      'canAccessKiosk': canAccessKiosk,
      'canViewSettings': canViewSettings,
    };
  }

  bool get hasAnyRequestAccess =>
      canAccessRequestsHub &&
      (canApplyLeave ||
          canApplyPermission ||
          canApplyLoan ||
          canApplySwap ||
          canApplyResignation ||
          canManualShift);

  bool isPermActive(String key, {bool defaultVal = true}) {
    switch (key) {
      case 'canViewDashboard': return canViewDashboard;
      case 'canAccessKiosk': return canAccessKiosk;
      case 'canViewSalary': return canViewSalary;
      case 'canViewAdjustments': return canViewAdjustments;
      case 'canAddAdjustment': return canAddAdjustment;
      case 'canExportExcel': return canExportExcel;
      case 'canApplyLoan': return canApplyLoan;
      case 'canAccessRequestsHub': return canAccessRequestsHub;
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
      case 'canViewPenalties': return canViewPenalties;
      case 'canViewEvaluations': return canViewEvaluations;
      case 'canSubmitComplaint': return canSubmitComplaint;
      case 'canViewProfile': return canViewProfile;
      case 'canEditPersonalProfile': return canEditPersonalProfile;
      case 'canViewBranchAddresses': return canViewBranchAddresses;
      case 'canViewAddresses': return canViewAddresses;
      case 'canViewSettings': return canViewSettings;
      default: return defaultVal;
    }
  }
}
