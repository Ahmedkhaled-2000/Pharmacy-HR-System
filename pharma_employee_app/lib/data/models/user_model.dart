import '../../core/network/api_client.dart';
import 'branch_model.dart';
import 'permission_model.dart';

class UserModel {
  final String id;
  final String code;
  final String name;
  final String jobTitle;
  final String? branchId;
  final String? branchName;
  final String? photoUrl;
  final String? phone;
  final String? nickname;
  final List<Map<String, dynamic>> phones;
  final String? email;
  final String? relativePhone;
  final String? nationalId;
  final String? dob;
  final String? address;
  final String? maritalStatus;
  final String? department;
  final String? hireDate;
  final String? contractType;
  final List<String> weeklyRestDays;
  final String? employmentStatus;
  final List<Map<String, dynamic>> documents;
  final String? driveFolderUrl;
  final bool isMultiBranch;
  final List<BranchModel> branches;
  final int annualLeaveBalance;
  final double hourlyRate;
  final double dayRate;
  final double monthlySalary;
  final double managementAllowance;
  final double transportAllowance;
  final double dailyAttendanceAllowance;
  final double extraAllowance;
  final String? extraAllowanceTitle;
  final double fixedAllowances;
  final PermissionModel permissions;
  final String mobileDisplayMode;
  final Map<String, String> screenBlockModes;
  final List<Map<String, dynamic>> activeTimedGrants;
  final String? permissionsHash;
  final String? explicitRole;
  final bool? isAdminFlag;
  final bool? isSuperAdminFlag;
  final bool hasFaceDescriptor;
  final String? preferredBiometric;
  final String? outstockRole;
  final Map<String, dynamic>? unifiedAccess;
  final bool isOwner;
  final String wageMode;
  final Map<String, dynamic>? fixedSalaryConfig;
  final List<Map<String, dynamic>> wageHistory;
  final List<Map<String, dynamic>> rawBranchesDetails;

  bool get isAdmin {
    final r = (explicitRole ?? '').trim().toLowerCase();
    return isOwner ||
        isAdminFlag == true ||
        code == '00' ||
        code == '0' ||
        code.toLowerCase() == 'saif' ||
        r == 'admin' ||
        r == 'owner' ||
        r == 'superadmin' ||
        jobTitle.contains('مالك') ||
        jobTitle.toLowerCase().contains('admin');
  }

  bool get isSuperAdmin {
    final r = (explicitRole ?? '').trim().toLowerCase();
    return isOwner ||
        isSuperAdminFlag == true ||
        code == '00' ||
        code == '0' ||
        code.toLowerCase() == 'saif' ||
        r == 'owner' ||
        r == 'superadmin' ||
        jobTitle.contains('مالك');
  }

  bool get isUnifiedAccessEnabled {
    if (unifiedAccess == null) return false;
    final enabled = unifiedAccess!['isEnabled'];
    return enabled == true || enabled == 'true' || enabled == 1;
  }

  // 🛡️ فحص صلاحية إدارة المشتريات بدقة صارمة وفق مصفوفة صلاحيات المالك الموحدة
  bool get isProcurementManager {
    if (isOwner ||
        code.toLowerCase() == 'saif' ||
        id == 'owner_master' ||
        id == 'stock_manager_2806') {
      return true;
    }
    final u = unifiedAccess;
    if (u != null) {
      if (u['isEnabled'] == false || u['isEnabled']?.toString() == 'false') {
        return false; // معطل صراحة من المالك
      }
      final p = u['permissions'] is Map
          ? u['permissions']['outstockHandling']
          : null;
      if (p != null) {
        final enabled = p['enabled'];
        final isEnabled =
            enabled == true || enabled?.toString() == 'true' || enabled == 1;
        if (!isEnabled) return false; // غير مفعل من المالك
        final r = p['role']?.toString();
        if (r == 'procurement_manager' || r == 'procurement_team') return true;
      }
      return false;
    }
    // إذا لم يكن هناك unifiedAccess مصرح به صراحة من المالك، لا يُمنح الدور
    return false;
  }

  bool get isProcurementTeamMember => isProcurementManager;

  bool _hasOutstockCustomPerm(String permKey) {
    if (isOwner ||
        code.toLowerCase() == 'saif' ||
        id == 'owner_master' ||
        id == 'stock_manager_2806') {
      return true;
    }
    if (isCosmeticsOfficer) return false;
    final u = unifiedAccess;
    if (u != null && u['permissions'] is Map) {
      final outPerm = u['permissions']['outstockHandling'];
      if (outPerm is Map) {
        final role = outPerm['role']?.toString();
        if (role == 'procurement_manager') return true;
        final custom = outPerm['permissions'] ?? outPerm['customPermissions'];
        if (custom is Map && custom[permKey] != null) {
          final v = custom[permKey];
          return v == true || v?.toString() == 'true' || v == 1;
        }
      }
    }
    return false;
  }

  /// صلاحية ظهور أصناف المستلزمات الطبية لفريق المشتريات (معلقة افتراضياً وتفعل من مدير المشتريات)
  bool get canViewMedicalSupplies =>
      _hasOutstockCustomPerm('can_view_medical_supplies');

  /// صلاحية ظهور أصناف الورقيات لفريق المشتريات (معلقة افتراضياً وتفعل من مدير المشتريات)
  bool get canViewPaperwork => _hasOutstockCustomPerm('can_view_paperwork');

  // 🛡️ فحص صلاحية مسؤول التجميل بدقة صارمة وفق مصفوفة صلاحيات المالك الموحدة
  bool get isCosmeticsOfficer {
    if (isOwner || code.toLowerCase() == 'saif' || id == 'owner_master') {
      return true;
    }
    final u = unifiedAccess;
    if (u != null) {
      if (u['isEnabled'] == false || u['isEnabled']?.toString() == 'false') {
        return false;
      }
      final p = u['permissions'] is Map
          ? u['permissions']['outstockHandling']
          : null;
      if (p != null) {
        final enabled = p['enabled'];
        final isEnabled =
            enabled == true || enabled?.toString() == 'true' || enabled == 1;
        if (!isEnabled) return false;
        final r = p['role']?.toString();
        if (r == 'cosmetics' || r == 'cosmetics_officer') return true;
      }
      return false;
    }
    // إذا لم يكن هناك unifiedAccess مصرح به صراحة من المالك، لا يُمنح الدور
    return false;
  }

  // 🛡️ فحص صلاحية صيدلية الفرع من مصفوفة المالك أو يوزر الفرع المباشر
  bool get isPharmacyOutstockAuthorized {
    if (isOutstockBranch) return true;
    if (isOwner || code.toLowerCase() == 'saif' || id == 'owner_master') {
      return true;
    }
    final u = unifiedAccess;
    if (u != null &&
        u['isEnabled'] != false &&
        u['isEnabled']?.toString() != 'false') {
      final assignedRole = u['assignedRole']?.toString();
      if (assignedRole == 'branch' || assignedRole == 'pharmacy') return true;

      final p = u['permissions'] is Map
          ? u['permissions']['outstockHandling']
          : null;
      if (p != null) {
        if (p['enabled'] == true ||
            p['enabled']?.toString() == 'true' ||
            p['enabled'] == 1 ||
            p['canViewOrders'] == true ||
            p['canCreateOrders'] == true) {
          final r = p['role']?.toString();
          if (r == 'branch' ||
              r == 'pharmacy' ||
              r == 'pharmacy_hub' ||
              r == null) {
            return true;
          }
        }
      }
    }
    return outstockRole == 'branch' ||
        outstockRole == 'pharmacy' ||
        outstockRole == 'outstock_branch';
  }

  // 🛡️ فحص صلاحية مدير الفرع من مصفوفة المالك
  bool get isBranchManagerAuthorized {
    if (isOwner || code.toLowerCase() == 'saif' || id == 'owner_master') {
      return true;
    }
    final u = unifiedAccess;
    if (u != null &&
        u['isEnabled'] != false &&
        u['isEnabled']?.toString() != 'false') {
      final p = u['permissions'] is Map
          ? u['permissions']['branchManager']
          : null;
      if (p != null &&
          (p['enabled'] == true ||
              p['enabled']?.toString() == 'true' ||
              p['enabled'] == 1)) {
        return true;
      }
    }
    return false;
  }

  /// فحص هل المستخدم هو موظف بشري حقيقي في نظام الـ HR
  bool get isHumanEmployee {
    if (isOwner || code.toLowerCase() == 'saif' || id == 'owner_master') {
      return false;
    }
    // 1. المعرفات التي تبدأ بمعرفات الموظفين الرسمية
    if (id.startsWith('emp_') || id.startsWith('hr_emp_')) {
      return true;
    }
    // 2. إذا كان المعرف يبدأ صراحة بمعرفات الفروع ونقاط البيع المستقلة
    if (id.startsWith('branch_') ||
        id.startsWith('branch_user_') ||
        id.startsWith('outstock_branch_') ||
        id.startsWith('pos_') ||
        code.startsWith('br_') ||
        code == '0' ||
        code == '00') {
      return false;
    }
    // 3. أي حساب موظف لديه كود وظيفي مسجل
    if (code.isNotEmpty && code != '0' && code != '00') {
      return true;
    }
    return false;
  }

  /// فحص هل الحساب هو حساب جهاز طرفي مباشر أو حساب فرع بنظام النواقص والمبيعات (Dedicated POS / OutStock Branch)
  bool get isDirectBranchTerminal {
    // 🛡️ الموظف البشري في نظام HR لا يمكن أبداً أن يكون جهازاً طرفياً محجوباً عن بوابته الشخصية
    if (isHumanEmployee) {
      return false;
    }

    final oRole = (outstockRole ?? '').toLowerCase().trim();
    final job = jobTitle.toLowerCase().trim();
    final isBranchRole =
        oRole == 'outstock_branch' ||
        oRole == 'branch' ||
        oRole == 'pharmacy' ||
        oRole == 'outstock_pharmacy' ||
        job == 'outstock_branch' ||
        job == 'branch' ||
        job == 'pharmacy' ||
        job == 'outstock_pharmacy';
    final hasTerminalPrefix =
        id.startsWith('branch_') ||
        id.startsWith('branch_user_') ||
        code.startsWith('br_') ||
        id.startsWith('outstock_branch_') ||
        id.startsWith('pos_') ||
        code == '0' ||
        code == '00';

    return isBranchRole || hasTerminalPrefix;
  }

  bool get isOutstockBranch => isDirectBranchTerminal;
  bool get canSwitchWorkspace => !isDirectBranchTerminal;
  String get role => explicitRole ?? outstockRole ?? jobTitle;

  /// الحصول على معرف فرع الصيدلية المحدد للموظف من مصفوفة الصلاحيات الموحدة بدقة
  String? get assignedOutstockBranchId {
    final u = unifiedAccess;
    if (u != null &&
        u['permissions'] is Map &&
        u['permissions']['outstockHandling'] is Map) {
      final p = u['permissions']['outstockHandling'];
      final bId = p['assignedBranchId']?.toString();
      if (bId != null && bId.trim().isNotEmpty && bId != 'null') {
        return bId.trim();
      }
      if (p['assignedBranchIds'] is List &&
          (p['assignedBranchIds'] as List).isNotEmpty) {
        return (p['assignedBranchIds'] as List).first.toString().trim();
      }
    }
    return branchId;
  }

  Map<String, dynamic> get procurementPermissions {
    if (unifiedAccess != null) {
      if (unifiedAccess!['permissions'] is Map &&
          unifiedAccess!['permissions']['outstockHandling'] is Map) {
        final oh = unifiedAccess!['permissions']['outstockHandling'] as Map;
        if (oh['customPermissions'] is Map) {
          return Map<String, dynamic>.from(oh['customPermissions']);
        }
        if (oh['permissions'] is Map) {
          return Map<String, dynamic>.from(oh['permissions']);
        }
      }
      if (unifiedAccess!['outstockHandling'] is Map) {
        final oh = unifiedAccess!['outstockHandling'] as Map;
        if (oh['customPermissions'] is Map) {
          return Map<String, dynamic>.from(oh['customPermissions']);
        }
        if (oh['permissions'] is Map) {
          return Map<String, dynamic>.from(oh['permissions']);
        }
      }
      if (unifiedAccess!['procurement_permissions'] is Map) {
        return Map<String, dynamic>.from(
          unifiedAccess!['procurement_permissions'],
        );
      }
    }
    return {};
  }

  bool canAccessProcurementFeature(String key) {
    if (isOwner || code.toLowerCase() == 'saif' || id == 'owner_master') {
      return true;
    }
    final perms = procurementPermissions;
    if (perms.isEmpty) {
      return true; // السماح بالافتراضي في حال عدم وجود تقييد صريح
    }
    switch (key) {
      case 'demands':
        return perms['can_view_orders'] != false;
      case 'returns':
        return perms['can_access_order_returns'] == true;
      case 'inquiries':
        return perms['can_edit_items'] == true ||
            perms['can_access_medications_catalog'] == true;
      case 'tracking':
        return perms['can_delivery_tracking'] != false;
      case 'market_shortages':
      case 'resolved_archive':
      case 'restocked':
        return perms['can_unavailable_items'] != false;
      case 'suppliers':
        return perms['can_access_suppliers'] == true;
      case 'whatsapp':
        return perms['can_access_procurement_whatsapp'] != false;
      case 'complaints':
        return perms['can_access_complaints'] != false;
      case 'team_permissions':
        return perms['can_manage_team'] == true;
      default:
        return true;
    }
  }

  const UserModel({
    required this.id,
    required this.code,
    required this.name,
    this.jobTitle = 'صيدلي',
    this.branchId,
    this.branchName,
    this.photoUrl,
    this.phone,
    this.nickname,
    this.phones = const [],
    this.email,
    this.relativePhone,
    this.nationalId,
    this.dob,
    this.address,
    this.maritalStatus,
    this.department,
    this.hireDate,
    this.contractType,
    this.weeklyRestDays = const [],
    this.employmentStatus,
    this.documents = const [],
    this.driveFolderUrl,
    this.isMultiBranch = false,
    this.branches = const [],
    this.annualLeaveBalance = 21,
    this.hourlyRate = 25.0,
    this.dayRate = 200.0,
    this.monthlySalary = 5200.0,
    this.managementAllowance = 0.0,
    this.transportAllowance = 0.0,
    this.dailyAttendanceAllowance = 0.0,
    this.extraAllowance = 0.0,
    this.extraAllowanceTitle,
    this.fixedAllowances = 0.0,
    this.permissions = const PermissionModel(),
    this.mobileDisplayMode = 'hidden',
    this.screenBlockModes = const {},
    this.activeTimedGrants = const [],
    this.permissionsHash,
    String? role,
    String? explicitRole,
    this.isAdminFlag,
    this.isSuperAdminFlag,
    this.hasFaceDescriptor = false,
    this.preferredBiometric,
    this.outstockRole,
    this.unifiedAccess,
    this.isOwner = false,
    this.wageMode = 'monthly_hourly',
    this.fixedSalaryConfig,
    this.wageHistory = const [],
    this.rawBranchesDetails = const [],
  }) : explicitRole = explicitRole ?? role;

  factory UserModel.fromMap(Map<String, dynamic> map) {
    final String parsedWageMode =
        map['wageMode']?.toString().trim() == 'fixed_salary'
            ? 'fixed_salary'
            : 'monthly_hourly';
    final Map<String, dynamic>? parsedFixedSalaryConfig =
        map['fixedSalaryConfig'] is Map
            ? Map<String, dynamic>.from(map['fixedSalaryConfig'] as Map)
            : null;
    final List<Map<String, dynamic>> parsedWageHistory = [];
    if (map['wageHistory'] is List) {
      for (final item in (map['wageHistory'] as List)) {
        if (item is Map) {
          parsedWageHistory.add(Map<String, dynamic>.from(item));
        }
      }
    }

    final rawBranches = map['branchesDetails'] ?? map['branches'];
    final List<BranchModel> parsedBranches = [];
    final List<Map<String, dynamic>> parsedBranchesDetails = [];
    double multiBranchSalarySum = 0.0;

    void processBranchItem(dynamic b) {
      if (b is Map) {
        final m = Map<String, dynamic>.from(b);
        parsedBranchesDetails.add(m);
        final bm = BranchModel.fromMap(m);
        if (bm.id.isNotEmpty && !parsedBranches.any((x) => x.id == bm.id)) {
          parsedBranches.add(bm);
        }
        final bWageMode = m['wageMode']?.toString().trim() ?? parsedWageMode;
        final bFixedCfg = m['fixedSalaryConfig'] is Map
            ? Map<String, dynamic>.from(m['fixedSalaryConfig'] as Map)
            : null;
        final bCfgSal = bFixedCfg != null
            ? double.tryParse(bFixedCfg['monthlyBaseSalary']?.toString() ?? '')
            : null;
        final rawB = (bWageMode == 'fixed_salary' && bCfgSal != null && bCfgSal > 0)
            ? bCfgSal
            : (double.tryParse(m['salary']?.toString() ?? '0') ?? 0.0);
        final h = double.tryParse(
              bFixedCfg?['workHoursPerDay']?.toString() ??
                  m['workHoursPerDay']?.toString() ??
                  m['workHours']?.toString() ??
                  '8',
            ) ??
            8.0;
        final monthlyB = bWageMode == 'fixed_salary'
            ? rawB
            : ((rawB >= 150.0 && rawB < 2000.0) ? (rawB * h) : rawB);
        multiBranchSalarySum += monthlyB;
      } else if (b is String && b.trim().isNotEmpty) {
        final cleanId = b.trim();
        if (!parsedBranches.any((x) => x.id == cleanId)) {
          parsedBranches.add(BranchModel(id: cleanId, name: cleanId));
        }
      }
    }

    if (rawBranches is List) {
      for (final item in rawBranches) {
        processBranchItem(item);
      }
    } else if (rawBranches is Map) {
      if (rawBranches.containsKey('id') ||
          rawBranches.containsKey('branchId')) {
        processBranchItem(rawBranches);
      } else {
        for (final entry in rawBranches.entries) {
          if (entry.value is Map) {
            final valMap = Map<String, dynamic>.from(entry.value as Map);
            valMap['id'] ??= entry.key.toString();
            processBranchItem(valMap);
          } else if (entry.value is String) {
            processBranchItem({
              'id': entry.key.toString(),
              'name': entry.value.toString(),
            });
          }
        }
      }
    }

    double finalMonthlySalary = multiBranchSalarySum > 0
        ? multiBranchSalarySum
        : 0.0;
    if (finalMonthlySalary == 0.0) {
      final cfgSal = parsedFixedSalaryConfig != null
          ? double.tryParse(
              parsedFixedSalaryConfig['monthlyBaseSalary']?.toString() ?? '',
            )
          : null;
      final rawS = (parsedWageMode == 'fixed_salary' && cfgSal != null && cfgSal > 0)
          ? cfgSal
          : (double.tryParse(
                map['monthlySalary']?.toString() ??
                    map['salary']?.toString() ??
                    map['basicSalary']?.toString() ??
                    map['baseSalary']?.toString() ??
                    '0',
              ) ??
              0.0);
      final h = double.tryParse(
            parsedFixedSalaryConfig?['workHoursPerDay']?.toString() ??
                map['workHoursPerDay']?.toString() ??
                '8',
          ) ??
          8.0;
      finalMonthlySalary = parsedWageMode == 'fixed_salary'
          ? rawS
          : ((rawS >= 150.0 && rawS < 2000.0) ? (rawS * h) : rawS);
    }
    if (finalMonthlySalary == 0.0 && parsedWageMode != 'fixed_salary') {
      finalMonthlySalary = 5200.0;
    }

    final String? explicitBranchId =
        map['branchId']?.toString() ??
        (map['branchData'] is Map ? map['branchData']['id']?.toString() : null);
    String? resolvedBranchName = map['branchName']?.toString();

    // 🏢 استخراج اسم الفرع من كائن branchData أو من اسم حساب الصيدلية المباشر
    if (resolvedBranchName == null ||
        resolvedBranchName.trim().isEmpty ||
        resolvedBranchName == 'null') {
      if (map['branchData'] is Map &&
          map['branchData']['name'] != null &&
          map['branchData']['name'].toString().trim().isNotEmpty) {
        resolvedBranchName = map['branchData']['name'].toString().trim();
      }
    }

    if (resolvedBranchName == null ||
        resolvedBranchName.trim().isEmpty ||
        resolvedBranchName == 'null') {
      final isBranchRole =
          map['role'] == 'outstock_branch' ||
          (map['id']?.toString().startsWith('branch_user_') ?? false) ||
          (map['code']?.toString().startsWith('br_') ?? false);
      if (isBranchRole) {
        if (map['name'] != null && map['name'].toString().trim().isNotEmpty) {
          resolvedBranchName = map['name'].toString().trim();
        } else if (map['fullName'] != null &&
            map['fullName'].toString().trim().isNotEmpty) {
          resolvedBranchName = map['fullName'].toString().trim();
        }
      }
    }

    if (resolvedBranchName == null ||
        resolvedBranchName.trim().isEmpty ||
        resolvedBranchName == 'null') {
      if (explicitBranchId != null && explicitBranchId.isNotEmpty) {
        final matchedBranch = parsedBranches.firstWhere(
          (b) => b.id == explicitBranchId || b.code == explicitBranchId,
          orElse: () => const BranchModel(id: '', name: ''),
        );
        if (matchedBranch.name.isNotEmpty &&
            matchedBranch.name != matchedBranch.id) {
          resolvedBranchName = matchedBranch.name;
        }
      }
      if (resolvedBranchName == null || resolvedBranchName.isEmpty) {
        if (parsedBranches.isNotEmpty &&
            parsedBranches.first.name.isNotEmpty &&
            parsedBranches.first.name != parsedBranches.first.id) {
          resolvedBranchName = parsedBranches.first.name;
        } else {
          resolvedBranchName = map['name']?.toString() ?? 'فرع الصيدلية';
        }
      }
    }

    return UserModel(
      id: map['id']?.toString() ?? '',
      code: map['code']?.toString() ?? '00',
      name: map['name'] ?? map['fullName'] ?? 'موظف',
      jobTitle: map['jobTitle'] ?? map['job'] ?? map['role'] ?? 'صيدلي أول',
      branchId: explicitBranchId,
      branchName: resolvedBranchName,
      photoUrl:
          map['photoUrl']?.toString() ??
          map['photo']?.toString() ??
          map['avatar']?.toString() ??
          map['image']?.toString(),
      phone:
          map['phone']?.toString() ??
          map['phoneNumber']?.toString() ??
          map['mobile']?.toString(),
      nickname: map['nickname']?.toString(),
      phones: map['phones'] is List
          ? (map['phones'] as List)
              .map((p) {
                if (p is Map) return Map<String, dynamic>.from(p);
                return <String, dynamic>{'id': p.toString(), 'number': p.toString(), 'type': 'mobile'};
              })
              .where((p) => (p['number']?.toString().trim() ?? '').isNotEmpty)
              .toList()
          : const [],
      email: map['email']?.toString(),
      relativePhone: (map['relativePhone'] ?? map['emergencyPhone'])?.toString(),
      nationalId: map['nationalId']?.toString(),
      dob: map['dob']?.toString(),
      address: map['address']?.toString(),
      maritalStatus: map['maritalStatus']?.toString(),
      department: map['department']?.toString(),
      hireDate: map['hireDate']?.toString(),
      contractType: map['contractType']?.toString(),
      weeklyRestDays: map['weeklyRestDays'] is List
          ? (map['weeklyRestDays'] as List).map((e) => e.toString()).toList()
          : const [],
      employmentStatus: map['status']?.toString(),
      documents: map['documents'] is List
          ? (map['documents'] as List)
              .whereType<Map>()
              .map((d) => Map<String, dynamic>.from(d))
              .toList()
          : const [],
      driveFolderUrl: map['driveFolderUrl']?.toString(),
      isMultiBranch: map['isMultiBranch'] == true || parsedBranches.length > 1,
      branches: parsedBranches,
      annualLeaveBalance: map['annualLeaveBalance'] != null
          ? int.tryParse(map['annualLeaveBalance'].toString()) ?? 21
          : 21,
      hourlyRate: map['hourlyRate'] != null
          ? double.tryParse(map['hourlyRate'].toString()) ?? 25.0
          : 25.0,
      dayRate: map['dayRate'] != null
          ? double.tryParse(map['dayRate'].toString()) ?? 200.0
          : 200.0,
      monthlySalary: finalMonthlySalary,
      managementAllowance:
          double.tryParse(
            map['managementAllowance']?.toString() ??
                map['managementBonus']?.toString() ??
                '0',
          ) ??
          0.0,
      transportAllowance:
          double.tryParse(map['transportAllowance']?.toString() ?? '0') ?? 0.0,
      dailyAttendanceAllowance:
          double.tryParse(
            map['dailyAttendanceAllowance']?.toString() ??
                map['dailyAllowanceAmount']?.toString() ??
                '0',
          ) ??
          0.0,
      extraAllowance:
          double.tryParse(map['extraAllowance']?.toString() ?? '0') ?? 0.0,
      extraAllowanceTitle: map['extraAllowanceTitle']?.toString(),
      fixedAllowances:
          double.tryParse(map['fixedAllowances']?.toString() ?? '0') ?? 0.0,
      permissions: PermissionModel.resolveHierarchical(
        empJson: map,
        effectivePermissionsOverride: map['permissions'] is Map
            ? Map<String, dynamic>.from(map['permissions'] as Map)
            : null,
      ),
      mobileDisplayMode: map['mobileDisplayMode']?.toString() ?? 'hidden',
      screenBlockModes: map['screenBlockModes'] is Map
          ? (map['screenBlockModes'] as Map).map(
              (k, v) => MapEntry(k.toString(), v?.toString() ?? 'stealth'),
            )
          : const {},
      activeTimedGrants: map['activeTimedGrants'] is List
          ? (map['activeTimedGrants'] as List)
              .whereType<Map>()
              .map((g) => Map<String, dynamic>.from(g))
              .toList()
          : const [],
      permissionsHash: map['permissionsHash']?.toString(),
      explicitRole: map['role']?.toString(),
      isAdminFlag: map['isAdmin'] is bool ? map['isAdmin'] as bool : null,
      isSuperAdminFlag: map['isSuperAdmin'] is bool ? map['isSuperAdmin'] as bool : null,
      hasFaceDescriptor:
          map['hasFaceDescriptor'] == true ||
          map['has_face_descriptor'] == true ||
          (map['face_descriptor'] != null &&
              map['face_descriptor'].toString().trim().isNotEmpty &&
              map['face_descriptor'].toString() != 'null' &&
              map['face_descriptor'].toString() != '[]'),
      preferredBiometric:
          map['preferred_biometric']?.toString() ??
          map['preferredBiometric']?.toString(),
      outstockRole:
          map['outstockRole']?.toString() ??
          map['outstock_role']?.toString() ??
          (map['role']?.toString().contains('branch') == true ||
                  map['role']?.toString().startsWith('outstock_') == true
              ? map['role'].toString()
              : map['originalRole']?.toString()),
      unifiedAccess: map['unifiedAccess'] is Map
          ? Map<String, dynamic>.from(map['unifiedAccess'])
          : (map['unified_access'] is Map
                ? Map<String, dynamic>.from(map['unified_access'])
                : null),
      isOwner:
          map['isOwner'] == true ||
          map['is_owner'] == true ||
          map['role'] == 'owner' ||
          map['username'] == 'saif' ||
          map['code'] == 'saif',
      wageMode: parsedWageMode,
      fixedSalaryConfig: parsedFixedSalaryConfig,
      wageHistory: parsedWageHistory,
      rawBranchesDetails: parsedBranchesDetails,
    );
  }

  /// تفاصيل الفروع بصيغة Map لخدمة محرك الرواتب والطباعة
  List<Map<String, dynamic>> get branchesDetails =>
      rawBranchesDetails.isNotEmpty
          ? rawBranchesDetails
          : branches.map((b) => b.toMap()).toList();

  /// رابط الصورة الكامل والمباشر (مع دعم الروابط النسبية للسيرفر وروابط Base64)
  String? get fullPhotoUrl {
    if (photoUrl == null || photoUrl!.trim().isEmpty) return null;
    final trimmed = photoUrl!.trim();
    if (trimmed.startsWith('http://') ||
        trimmed.startsWith('https://') ||
        trimmed.startsWith('data:image')) {
      return trimmed;
    }
    if (trimmed.startsWith('/')) {
      return '${ApiClient.origin}$trimmed';
    }
    return '${ApiClient.origin}/$trimmed';
  }

  /// إجمالي الحزمة المالية المعتمدة للراتب (الأساسي + البدلات الثابتة والإدارية)
  double get totalPackageSalary {
    final base = wageMode == 'fixed_salary'
        ? monthlySalary
        : ((monthlySalary >= 150.0 && monthlySalary < 2000.0)
            ? (monthlySalary * 8.0)
            : monthlySalary);
    final total =
        base +
        managementAllowance +
        transportAllowance +
        fixedAllowances +
        extraAllowance;
    return total > 0 ? total : (base > 0 ? base : 5200.0);
  }

  /// الراتب الشهري الأساسي المعتمد بدون بدلات (محسوب من ساعات اليوم)
  double get effectiveBaseMonthlySalary {
    if (wageMode == 'fixed_salary') return monthlySalary;
    if (monthlySalary >= 2000.0) return monthlySalary;
    if (monthlySalary >= 150.0) return monthlySalary * 8.0;
    if (hourlyRate > 0) return hourlyRate * 8.0 * 26.0;
    return monthlySalary > 0 ? monthlySalary : 5200.0;
  }

  UserModel copyWith({
    String? id,
    String? code,
    String? name,
    String? jobTitle,
    String? branchId,
    String? branchName,
    String? photoUrl,
    String? phone,
    String? nickname,
    List<Map<String, dynamic>>? phones,
    String? email,
    String? relativePhone,
    String? nationalId,
    String? dob,
    String? address,
    String? maritalStatus,
    String? department,
    String? hireDate,
    String? contractType,
    List<String>? weeklyRestDays,
    String? employmentStatus,
    List<Map<String, dynamic>>? documents,
    String? driveFolderUrl,
    bool? isMultiBranch,
    List<BranchModel>? branches,
    int? annualLeaveBalance,
    double? hourlyRate,
    double? dayRate,
    double? monthlySalary,
    double? managementAllowance,
    double? transportAllowance,
    double? dailyAttendanceAllowance,
    double? extraAllowance,
    String? extraAllowanceTitle,
    double? fixedAllowances,
    PermissionModel? permissions,
    String? mobileDisplayMode,
    Map<String, String>? screenBlockModes,
    List<Map<String, dynamic>>? activeTimedGrants,
    String? permissionsHash,
    String? explicitRole,
    bool? isAdminFlag,
    bool? isSuperAdminFlag,
    bool? hasFaceDescriptor,
    String? preferredBiometric,
    String? outstockRole,
    Map<String, dynamic>? unifiedAccess,
    bool? isOwner,
    String? wageMode,
    Map<String, dynamic>? fixedSalaryConfig,
    List<Map<String, dynamic>>? wageHistory,
    List<Map<String, dynamic>>? rawBranchesDetails,
  }) {
    return UserModel(
      id: id ?? this.id,
      code: code ?? this.code,
      name: name ?? this.name,
      jobTitle: jobTitle ?? this.jobTitle,
      branchId: branchId ?? this.branchId,
      branchName: branchName ?? this.branchName,
      photoUrl: photoUrl ?? this.photoUrl,
      phone: phone ?? this.phone,
      nickname: nickname ?? this.nickname,
      phones: phones ?? this.phones,
      email: email ?? this.email,
      relativePhone: relativePhone ?? this.relativePhone,
      nationalId: nationalId ?? this.nationalId,
      dob: dob ?? this.dob,
      address: address ?? this.address,
      maritalStatus: maritalStatus ?? this.maritalStatus,
      department: department ?? this.department,
      hireDate: hireDate ?? this.hireDate,
      contractType: contractType ?? this.contractType,
      weeklyRestDays: weeklyRestDays ?? this.weeklyRestDays,
      employmentStatus: employmentStatus ?? this.employmentStatus,
      documents: documents ?? this.documents,
      driveFolderUrl: driveFolderUrl ?? this.driveFolderUrl,
      isMultiBranch: isMultiBranch ?? this.isMultiBranch,
      branches: branches ?? this.branches,
      annualLeaveBalance: annualLeaveBalance ?? this.annualLeaveBalance,
      hourlyRate: hourlyRate ?? this.hourlyRate,
      dayRate: dayRate ?? this.dayRate,
      monthlySalary: monthlySalary ?? this.monthlySalary,
      managementAllowance: managementAllowance ?? this.managementAllowance,
      transportAllowance: transportAllowance ?? this.transportAllowance,
      dailyAttendanceAllowance:
          dailyAttendanceAllowance ?? this.dailyAttendanceAllowance,
      extraAllowance: extraAllowance ?? this.extraAllowance,
      extraAllowanceTitle: extraAllowanceTitle ?? this.extraAllowanceTitle,
      fixedAllowances: fixedAllowances ?? this.fixedAllowances,
      permissions: permissions ?? this.permissions,
      mobileDisplayMode: mobileDisplayMode ?? this.mobileDisplayMode,
      screenBlockModes: screenBlockModes ?? this.screenBlockModes,
      activeTimedGrants: activeTimedGrants ?? this.activeTimedGrants,
      permissionsHash: permissionsHash ?? this.permissionsHash,
      explicitRole: explicitRole ?? this.explicitRole,
      isAdminFlag: isAdminFlag ?? this.isAdminFlag,
      isSuperAdminFlag: isSuperAdminFlag ?? this.isSuperAdminFlag,
      hasFaceDescriptor: hasFaceDescriptor ?? this.hasFaceDescriptor,
      preferredBiometric: preferredBiometric ?? this.preferredBiometric,
      outstockRole: outstockRole ?? this.outstockRole,
      unifiedAccess: unifiedAccess ?? this.unifiedAccess,
      isOwner: isOwner ?? this.isOwner,
      wageMode: wageMode ?? this.wageMode,
      fixedSalaryConfig: fixedSalaryConfig ?? this.fixedSalaryConfig,
      wageHistory: wageHistory ?? this.wageHistory,
      rawBranchesDetails: rawBranchesDetails ?? this.rawBranchesDetails,
    );
  }

  Map<String, dynamic> toMap() {
    return {
      'id': id,
      'code': code,
      'name': name,
      'jobTitle': jobTitle,
      'branchId': branchId,
      'branchName': branchName,
      'photoUrl': photoUrl,
      'phone': phone,
      'nickname': nickname,
      'phones': phones,
      'email': email,
      'relativePhone': relativePhone,
      'nationalId': nationalId,
      'dob': dob,
      'address': address,
      'maritalStatus': maritalStatus,
      'department': department,
      'hireDate': hireDate,
      'contractType': contractType,
      'weeklyRestDays': weeklyRestDays,
      'status': employmentStatus,
      'documents': documents,
      'driveFolderUrl': driveFolderUrl,
      'role': explicitRole ?? role,
      'isAdmin': isAdminFlag,
      'isSuperAdmin': isSuperAdminFlag,
      'isMultiBranch': isMultiBranch,
      'mobileDisplayMode': mobileDisplayMode,
      'screenBlockModes': screenBlockModes,
      'activeTimedGrants': activeTimedGrants,
      'permissionsHash': permissionsHash,
      'permissions': permissions.toMap(),
      'branches': branches
          .map(
            (b) => {
              'id': b.id,
              'name': b.name,
              'code': b.code,
              'address': b.address,
              'phone': b.phone,
              'latitude': b.latitude,
              'longitude': b.longitude,
            },
          )
          .toList(),
      'branchesDetails': branchesDetails,
      'wageMode': wageMode,
      'fixedSalaryConfig': fixedSalaryConfig,
      'wageHistory': wageHistory,
      'annualLeaveBalance': annualLeaveBalance,
      'hourlyRate': hourlyRate,
      'dayRate': dayRate,
      'monthlySalary': monthlySalary,
      'managementAllowance': managementAllowance,
      'transportAllowance': transportAllowance,
      'dailyAttendanceAllowance': dailyAttendanceAllowance,
      'extraAllowance': extraAllowance,
      'extraAllowanceTitle': extraAllowanceTitle,
      'fixedAllowances': fixedAllowances,
      'hasFaceDescriptor': hasFaceDescriptor,
      'has_face_descriptor': hasFaceDescriptor,
      'preferred_biometric': preferredBiometric,
      'outstockRole': outstockRole,
      'unifiedAccess': unifiedAccess,
      'isOwner': isOwner,
    };
  }
}
