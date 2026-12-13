import '../../data/models/permission_model.dart';
import '../../data/models/user_model.dart';

/// 🛡️ خدمة التحقق والتحكم في صلاحيات صفحات وميزات تطبيق الأندرويد للهواتف الذكية
/// تطبق الخوارزمية الهرمية المعتمدة:
/// 1. المالك / SuperAdmin (استثناء كامل دائم)
/// 2. استثناء الموظف الفردي (Employee Override - الأولوية القصوى)
/// 3. استثناء الفرع (Branch Override - الأولوية الثانية)
/// 4. التعميم العام للمنظومة (Global Default - الأساس)
/// 5. القيمة الافتراضية للنظام (System Default: true)
class MobilePermissionService {
  MobilePermissionService._();

  /// التحقق مما إذا كان المستخدم مصرحاً له بدخول الشاشة أو الميزة
  /// تطبق الخوارزمية الهرمية المعتمدة (Cascading RBAC):
  /// 1. استثناء الموظف الفردي المحدد صراحة (Employee Override - الأولوية القصوى المطلقة)
  /// 2. المالك السيادي أو المدير العام (SuperAdmin Bypass - في حال عدم وجود تقييد فردي صريح)
  /// 3. استثناء الفرع (Branch Override - الأولوية الثانية)
  /// 4. التعميم العام للمنظومة (Global Default - الأساس)
  /// 5. القيمة الافتراضية للنظام (System Default: true)
  static const Map<String, String> _screenToCanonicalKey = {
    'dashboard': 'canViewDashboard',
    'kiosk': 'canAccessKiosk',
    'biometrics': 'canLivePunch',
    'shifts': 'canViewShifts',
    'roster': 'canViewRoster',
    'salary': 'canViewSalary',
    'adjustments': 'canViewAdjustments',
    'loans': 'canApplyLoan',
    'requests': 'canAccessRequestsHub',
    'leaves': 'canApplyLeave',
    'permissions': 'canApplyPermission',
    'missedPunches': 'canManualShift',
    'swaps': 'canApplySwap',
    'resignations': 'canApplyResignation',
    'bylaws': 'canViewBylaws',
    'penalties': 'canViewPenalties',
    'evaluations': 'canViewEvaluations',
    'branches': 'canViewBranchAddresses',
    'profile': 'canViewProfile',
    'editProfile': 'canEditPersonalProfile',
    'settings': 'canViewSettings',
  };

  static bool? _lookupFlag(Map<String, dynamic>? scopeMap, String normalizedKey, String rawKey) {
    if (scopeMap == null) return null;
    if (scopeMap.containsKey(normalizedKey) && scopeMap[normalizedKey] is bool) {
      return scopeMap[normalizedKey] as bool;
    }
    final canonical = _screenToCanonicalKey[normalizedKey];
    if (canonical != null && scopeMap.containsKey(canonical) && scopeMap[canonical] is bool) {
      return scopeMap[canonical] as bool;
    }
    if (scopeMap.containsKey(rawKey) && scopeMap[rawKey] is bool) {
      return scopeMap[rawKey] as bool;
    }
    if (normalizedKey == 'branches' && scopeMap['canViewAddresses'] is bool) {
      return scopeMap['canViewAddresses'] as bool;
    }
    return null;
  }

  static bool canAccess(
    String screenKey, {
    required UserModel? user,
    required Map<String, dynamic>? orgSettings,
  }) {
    final mobilePerms = orgSettings?['mobileAppPermissions'] as Map<String, dynamic>?;
    final String normalizedKey = _normalizeKey(screenKey);
    final String? canonical = _screenToCanonicalKey[normalizedKey] ??
        PermissionModel.canonicalKeyFor(screenKey);

    // 0. المنح الزمنية المؤقتة/الدائمة للموظف (Timed Grants أعلى أولوية خلال السريان)
    if (user != null && canonical != null && user.activeTimedGrants.isNotEmpty) {
      final nowDt = DateTime.now();
      for (final grant in user.activeTimedGrants) {
        final gKey = PermissionModel.canonicalKeyFor(grant['permKey']?.toString() ?? '');
        if (gKey != canonical &&
            !(canonical == 'canViewAddresses' && gKey == 'canViewBranchAddresses') &&
            !(canonical == 'canViewBranchAddresses' && gKey == 'canViewAddresses')) {
          continue;
        }
        if (grant['granted'] == false) continue;
        final startsStr = grant['startsAt']?.toString();
        final startDt = startsStr != null ? DateTime.tryParse(startsStr) : null;
        if (startDt != null && startDt.isAfter(nowDt)) continue;
        final isPerm = grant['permanent'] == true || grant['expiresAt'] == null;
        final expStr = grant['expiresAt']?.toString();
        final expDt = expStr != null ? DateTime.tryParse(expStr) : null;
        if (isPerm || (expDt != null && expDt.isAfter(nowDt))) {
          return true;
        }
      }
    }

    // 1. فحص استثناء الموظف الفردي الصريح (Employee Specific Override) - الأولوية القصوى
    if (user != null && mobilePerms != null) {
      final empMap = mobilePerms['employees'] as Map<String, dynamic>?;
      if (empMap != null) {
        Map<String, dynamic>? userOverrides;

        if (empMap.containsKey(user.id)) {
          userOverrides = empMap[user.id] as Map<String, dynamic>?;
        } else if (empMap.containsKey(user.code)) {
          userOverrides = empMap[user.code] as Map<String, dynamic>?;
        } else {
          final cleanId = user.id.trim().toLowerCase();
          final cleanCode = user.code.trim().toLowerCase();
          for (final entry in empMap.entries) {
            final k = entry.key.trim().toLowerCase();
            if (k == cleanId || k == cleanCode) {
              userOverrides = entry.value as Map<String, dynamic>?;
              break;
            }
          }
        }

        final empVal = _lookupFlag(userOverrides, normalizedKey, screenKey);
        if (empVal != null) {
          return empVal;
        }
      }
    }

    // 2. المالك السيادي أو المدير العام يتجاوز كافة القيود العامة وفروع المنظومة في حال عدم وجود تقييد فردي صريح
    if (user != null && (user.isSuperAdmin || user.code == '00' || user.code == '0')) {
      return true;
    }

    if (mobilePerms == null) {
      return true; // في حال عدم تهيئة السياسات، الافتراضي هو السماح
    }

    // 3. فحص استثناء الفرع (Branch Override)
    if (user != null && user.branchId != null && user.branchId!.isNotEmpty) {
      final branchMap = mobilePerms['branches'] as Map<String, dynamic>?;
      if (branchMap != null) {
        final bOverrides = (branchMap[user.branchId] ?? branchMap[user.branchId!.trim()]) as Map<String, dynamic>?;
        final bVal = _lookupFlag(bOverrides, normalizedKey, screenKey);
        if (bVal != null) {
          return bVal;
        }
      }
    }

    // 4. فحص التعميم العام لكافة الموظفين (Global Default)
    final globalPerms = mobilePerms['global'] as Map<String, dynamic>?;
    final gVal = _lookupFlag(globalPerms, normalizedKey, screenKey);
    if (gVal != null) {
      return gVal;
    }

    // 5. الافتراضي للنظام هو السماح (باستثناء الصلاحيات المقيدة افتراضياً مثل تعديل الملف الشخصي)
    if (canonical == 'canEditPersonalProfile' || canonical == 'canManualShift' || canonical == 'canEditShift' || canonical == 'canAddAdjustment') {
      return false;
    }
    return true;
  }

  /// هل تم ضبط وضع الحظر على "الإخفاء التام" (Stealth / Hidden Mode)؟
  static bool isStealthModeValue(String? mode) {
    final m = mode?.trim().toLowerCase();
    return m == 'stealth' || m == 'hidden';
  }

  static bool isStealthMode(Map<String, dynamic>? orgSettings) {
    final mobilePerms = orgSettings?['mobileAppPermissions'] as Map<String, dynamic>?;
    return isStealthModeValue(mobilePerms?['displayMode']?.toString());
  }

  static String? canonicalKey(String rawKey) {
    final norm = _normalizeKey(rawKey);
    return _screenToCanonicalKey[norm] ?? PermissionModel.canonicalKeyFor(rawKey);
  }

  /// استعلام نمط الحظر الفردي لشاشة محددة: 'locked' (قفل + نافذة منبثقة) أو 'stealth' (إخفاء تام)
  static String blockModeFor(
    String screenKey, {
    required UserModel? user,
    required Map<String, dynamic>? orgSettings,
  }) {
    final canonical = canonicalKey(screenKey);
    if (canonical != null && user != null && user.screenBlockModes.isNotEmpty) {
      final uMode = user.screenBlockModes[canonical]?.trim().toLowerCase();
      if (uMode == 'locked') return 'locked';
      if (uMode == 'stealth' || uMode == 'hidden') return 'stealth';
    }
    final resolvedMap = PermissionModel.resolveScreenBlockModes(
      empJson: user?.toMap(),
      orgSettings: orgSettings,
      serverScreenBlockModes: user?.screenBlockModes,
    );
    if (canonical != null && resolvedMap.containsKey(canonical)) {
      return resolvedMap[canonical] == 'locked' ? 'locked' : 'stealth';
    }
    if (user?.mobileDisplayMode == 'locked') return 'locked';
    if (orgSettings != null && isStealthMode(orgSettings)) return 'stealth';
    return user?.mobileDisplayMode == 'locked' ? 'locked' : 'stealth';
  }

  static bool isScreenLocked(
    String screenKey, {
    required UserModel? user,
    required Map<String, dynamic>? orgSettings,
  }) {
    final allowed = canAccess(screenKey, user: user, orgSettings: orgSettings);
    if (allowed) return false;
    return blockModeFor(screenKey, user: user, orgSettings: orgSettings) == 'locked';
  }

  static bool isScreenHidden(
    String screenKey, {
    required UserModel? user,
    required Map<String, dynamic>? orgSettings,
  }) {
    final allowed = canAccess(screenKey, user: user, orgSettings: orgSettings);
    if (allowed) return false;
    return blockModeFor(screenKey, user: user, orgSettings: orgSettings) != 'locked';
  }

  static Map<String, dynamic>? activeGrantFor(
    String screenKey, {
    required UserModel? user,
  }) {
    if (user == null || user.activeTimedGrants.isEmpty) return null;
    final canonical = canonicalKey(screenKey);
    if (canonical == null) return null;
    final nowDt = DateTime.now();
    for (final g in user.activeTimedGrants) {
      final gKey = PermissionModel.canonicalKeyFor(g['permKey']?.toString() ?? '');
      if (gKey != canonical) continue;
      if (g['granted'] == false) continue;
      final isPerm = g['permanent'] == true || g['expiresAt'] == null;
      final expStr = g['expiresAt']?.toString();
      final expDt = expStr != null ? DateTime.tryParse(expStr) : null;
      if (isPerm || (expDt != null && expDt.isAfter(nowDt))) {
        return g;
      }
    }
    return null;
  }

  /// توحيد مسميات المفاتيح لتجنب أي اختلاف بين الرموز
  static String _normalizeKey(String key) {
    switch (key.trim()) {
      case 'dashboard':
      case 'home':
      case 'canViewDashboard':
        return 'dashboard';
      case 'shifts':
      case 'attendance':
      case 'canViewShifts':
        return 'shifts';
      case 'roster':
      case 'schedule':
      case 'canViewRoster':
        return 'roster';
      case 'requests':
      case 'orders':
      case 'canAccessRequestsHub':
        return 'requests';
      case 'leaves':
      case 'leave':
      case 'canApplyLeave':
        return 'leaves';
      case 'permissions':
      case 'permission':
      case 'canApplyPermission':
        return 'permissions';
      case 'loans':
      case 'loan':
      case 'canApplyLoan':
        return 'loans';
      case 'swaps':
      case 'swap':
      case 'canApplySwap':
        return 'swaps';
      case 'missedPunches':
      case 'shift-adjustment':
      case 'manualPunch':
      case 'canManualShift':
        return 'missedPunches';
      case 'resignations':
      case 'resignation':
      case 'canApplyResignation':
        return 'resignations';
      case 'kiosk':
      case 'canAccessKiosk':
        return 'kiosk';
      case 'biometrics':
      case 'biometric':
      case 'canLivePunch':
        return 'biometrics';
      case 'salary':
      case 'salaries':
      case 'payroll':
      case 'canViewSalary':
        return 'salary';
      case 'adjustments':
      case 'adjustment':
      case 'canViewAdjustments':
        return 'adjustments';
      case 'penalties':
      case 'penalty':
      case 'canViewPenalties':
        return 'penalties';
      case 'bylaws':
      case 'bylaw':
      case 'canViewBylaws':
        return 'bylaws';
      case 'evaluations':
      case 'evaluation':
      case 'canViewEvaluations':
        return 'evaluations';
      case 'branches':
      case 'addresses':
      case 'canViewBranchAddresses':
      case 'canViewAddresses':
        return 'branches';
      case 'profile':
      case 'canViewProfile':
        return 'profile';
      case 'editProfile':
      case 'editPersonalProfile':
      case 'canEditPersonalProfile':
        return 'editProfile';
      case 'settings':
      case 'canViewSettings':
        return 'settings';
      default:
        return key.trim();
    }
  }

  /// الاسم العربي الودود لكل شاشة
  static String getScreenTitle(String key) {
    final norm = _normalizeKey(key);
    switch (norm) {
      case 'dashboard':
        return 'لوحة التحكم والمؤشرات الرئيسية';
      case 'shifts':
        return 'سجل حركات الحضور والورديات';
      case 'roster':
        return 'الجدول الشهري ومناوبات الفروع';
      case 'requests':
        return 'مركز الطلبات والموافقات';
      case 'leaves':
        return 'طلب إجازة اعتيادية / مرضية';
      case 'permissions':
        return 'طلب إذن انصراف / تأخير';
      case 'loans':
        return 'طلب سلفة نقدية';
      case 'swaps':
        return 'طلب تبديل وردية مع زميل';
      case 'missedPunches':
        return 'طلب تسجيل بصمة يدوية';
      case 'resignations':
        return 'طلب استقالة وإخلاء طرف';
      case 'kiosk':
        return 'كشك البصمة الذكية والحضور السريع';
      case 'biometrics':
        return 'البصمة الإلكترونية وتوثيق الملامح';
      case 'salary':
        return 'مسير الرواتب والمفردات الشهرية';
      case 'adjustments':
        return 'كشف المكافآت والخصومات والبدلات';
      case 'penalties':
        return 'سجل الجزاءات والإنذارات التأديبية';
      case 'bylaws':
        return 'لائحة العمل والتعليمات الإدارية';
      case 'evaluations':
        return 'تقييمات الأداء الشهرية والسنوية';
      case 'branches':
        return 'دليل الفروع وأرقام التواصل';
      case 'profile':
        return 'الملف الشخصي والبيانات الوظيفية';
      case 'editProfile':
        return 'تعديل البيانات الشخصية ورفع المستندات';
      case 'settings':
        return 'إعدادات التطبيق والمظهر';
      default:
        return 'هذه الصفحة';
    }
  }

  /// الأيقونة التعبيرية المناسبة لكل شاشة
  static String getScreenIcon(String key) {
    final norm = _normalizeKey(key);
    switch (norm) {
      case 'dashboard':
        return '📊';
      case 'shifts':
        return '⏱️';
      case 'roster':
        return '📅';
      case 'requests':
        return '📋';
      case 'leaves':
        return '🏖️';
      case 'permissions':
        return '🚪';
      case 'loans':
        return '💳';
      case 'swaps':
        return '🔄';
      case 'missedPunches':
        return '✏️';
      case 'resignations':
        return '📄';
      case 'kiosk':
        return '📟';
      case 'biometrics':
        return '📸';
      case 'salary':
        return '💵';
      case 'adjustments':
        return '🎁';
      case 'penalties':
        return '⚠️';
      case 'bylaws':
        return '⚖️';
      case 'evaluations':
        return '🌟';
      case 'branches':
        return '🏢';
      case 'profile':
        return '🪪';
      case 'editProfile':
        return '📝';
      case 'settings':
        return '⚙️';
      default:
        return '🔒';
    }
  }
}
