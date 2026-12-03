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
  static bool canAccess(
    String screenKey, {
    required UserModel? user,
    required Map<String, dynamic>? orgSettings,
  }) {
    final mobilePerms = orgSettings?['mobileAppPermissions'] as Map<String, dynamic>?;
    final String normalizedKey = _normalizeKey(screenKey);

    // 1. فحص استثناء الموظف الفردي الصريح (Employee Specific Override) - الأولوية القصوى
    // إذا قامت الإدارة العليا بتخصيص استثنائي لموظف محدد (سواء كان مديراً أو موظفاً)، فإن قراره الصريح يلزم التطبيق فورياً
    if (user != null && mobilePerms != null) {
      final empMap = mobilePerms['employees'] as Map<String, dynamic>?;
      if (empMap != null) {
        Map<String, dynamic>? userOverrides;

        // مطابقة بالـ id أولاً ثم بالـ code
        if (empMap.containsKey(user.id)) {
          userOverrides = empMap[user.id] as Map<String, dynamic>?;
        } else if (empMap.containsKey(user.code)) {
          userOverrides = empMap[user.code] as Map<String, dynamic>?;
        } else {
          // مطابقة مرنة مع إزالة المسافات وتجاهل حالة الأحرف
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

        if (userOverrides != null && userOverrides.containsKey(normalizedKey)) {
          return userOverrides[normalizedKey] == true;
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
        if (bOverrides != null && bOverrides.containsKey(normalizedKey)) {
          return bOverrides[normalizedKey] == true;
        }
      }
    }

    // 4. فحص التعميم العام لكافة الموظفين (Global Default)
    final globalPerms = mobilePerms['global'] as Map<String, dynamic>?;
    if (globalPerms != null && globalPerms.containsKey(normalizedKey)) {
      return globalPerms[normalizedKey] == true;
    }

    // 5. الافتراضي للنظام هو السماح
    return true;
  }

  /// هل تم ضبط وضع الحظر على "الإخفاء التام" (Stealth Mode)؟
  static bool isStealthMode(Map<String, dynamic>? orgSettings) {
    final mobilePerms = orgSettings?['mobileAppPermissions'] as Map<String, dynamic>?;
    return mobilePerms?['displayMode']?.toString() == 'stealth';
  }

  /// توحيد مسميات المفاتيح لتجنب أي اختلاف بين الرموز
  static String _normalizeKey(String key) {
    switch (key.trim()) {
      case 'dashboard':
      case 'home':
        return 'dashboard';
      case 'shifts':
      case 'attendance':
        return 'shifts';
      case 'roster':
      case 'schedule':
        return 'roster';
      case 'requests':
      case 'orders':
        return 'requests';
      case 'leaves':
      case 'leave':
        return 'leaves';
      case 'permissions':
      case 'permission':
        return 'permissions';
      case 'loans':
      case 'loan':
        return 'loans';
      case 'swaps':
      case 'swap':
        return 'swaps';
      case 'missedPunches':
      case 'shift-adjustment':
      case 'manualPunch':
        return 'missedPunches';
      case 'resignations':
      case 'resignation':
        return 'resignations';
      case 'kiosk':
        return 'kiosk';
      case 'biometrics':
      case 'biometric':
        return 'biometrics';
      case 'salary':
      case 'salaries':
      case 'payroll':
        return 'salary';
      case 'adjustments':
      case 'adjustment':
        return 'adjustments';
      case 'penalties':
      case 'penalty':
        return 'penalties';
      case 'bylaws':
      case 'bylaw':
        return 'bylaws';
      case 'evaluations':
      case 'evaluation':
        return 'evaluations';
      case 'branches':
      case 'addresses':
        return 'branches';
      case 'profile':
        return 'profile';
      case 'settings':
        return 'settings';
      default:
        return key;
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
      case 'settings':
        return '⚙️';
      default:
        return '🔒';
    }
  }
}
