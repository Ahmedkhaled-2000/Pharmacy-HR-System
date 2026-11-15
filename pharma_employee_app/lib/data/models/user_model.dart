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

  bool get isAdmin => code == '00' || code == '0' || jobTitle.contains('مدير') || jobTitle.contains('إدارة') || jobTitle.contains('مالك') || jobTitle.toLowerCase().contains('admin');
  bool get isSuperAdmin => code == '00' || code == '0' || jobTitle.contains('مالك') || jobTitle.contains('المدير العام');

  const UserModel({
    required this.id,
    required this.code,
    required this.name,
    this.jobTitle = 'صيدلي',
    this.branchId,
    this.branchName,
    this.photoUrl,
    this.phone,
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
  });

  factory UserModel.fromMap(Map<String, dynamic> map) {
    final rawBranches = map['branches'] ?? map['branchesDetails'] ?? [];
    List<BranchModel> parsedBranches = [];
    double multiBranchSalarySum = 0.0;
    if (rawBranches is List) {
      for (final b in rawBranches) {
        if (b is Map<String, dynamic>) {
          parsedBranches.add(BranchModel.fromMap(b));
          final rawB = double.tryParse(b['salary']?.toString() ?? '0') ?? 0.0;
          final h =
              double.tryParse(b['workHoursPerDay']?.toString() ?? '8') ?? 8.0;
          // تحويل سعر الساعة الشهري للراتب الشهري الكامل وفق معيار الصيدليات
          final monthlyB = (rawB >= 150.0 && rawB < 2000.0) ? (rawB * h) : rawB;
          multiBranchSalarySum += monthlyB;
        } else if (b is Map) {
          final m = Map<String, dynamic>.from(b);
          parsedBranches.add(BranchModel.fromMap(m));
          final rawB = double.tryParse(m['salary']?.toString() ?? '0') ?? 0.0;
          final h =
              double.tryParse(m['workHoursPerDay']?.toString() ?? '8') ?? 8.0;
          final monthlyB = (rawB >= 150.0 && rawB < 2000.0) ? (rawB * h) : rawB;
          multiBranchSalarySum += monthlyB;
        }
      }
    }

    double finalMonthlySalary = multiBranchSalarySum > 0
        ? multiBranchSalarySum
        : 0.0;
    if (finalMonthlySalary == 0.0) {
      final rawS =
          double.tryParse(
            map['monthlySalary']?.toString() ??
                map['salary']?.toString() ??
                map['basicSalary']?.toString() ??
                map['baseSalary']?.toString() ??
                '0',
          ) ??
          0.0;
      final h =
          double.tryParse(map['workHoursPerDay']?.toString() ?? '8') ?? 8.0;
      finalMonthlySalary = (rawS >= 150.0 && rawS < 2000.0) ? (rawS * h) : rawS;
    }
    if (finalMonthlySalary == 0.0) {
      finalMonthlySalary = 5200.0;
    }

    return UserModel(
      id: map['id']?.toString() ?? '',
      code: map['code']?.toString() ?? '00',
      name: map['name'] ?? map['fullName'] ?? 'موظف',
      jobTitle: map['jobTitle'] ?? map['job'] ?? 'صيدلي أول',
      branchId: map['branchId']?.toString(),
      branchName: map['branchName'] ?? 'الفرع الرئيسي',
      photoUrl:
          map['photoUrl']?.toString() ??
          map['photo']?.toString() ??
          map['avatar']?.toString() ??
          map['image']?.toString(),
      phone:
          map['phone']?.toString() ??
          map['phoneNumber']?.toString() ??
          map['mobile']?.toString(),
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
      permissions: PermissionModel.fromMap(
        map['permissions'] as Map<String, dynamic>?,
      ),
    );
  }

  /// تفاصيل الفروع بصيغة Map لخدمة محرك الرواتب والطباعة
  List<Map<String, dynamic>> get branchesDetails =>
      branches.map((b) => b.toMap()).toList();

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
    final base = (monthlySalary >= 150.0 && monthlySalary < 2000.0)
        ? (monthlySalary * 8.0)
        : monthlySalary;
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
  }) {
    return UserModel(
      id: id ?? this.id,
      code: code ?? this.code,
      name: name ?? this.name,
      jobTitle: jobTitle ?? this.jobTitle,
      branchId: branchId ?? this.branchId,
      branchName: branchName ?? this.branchName,
      photoUrl: photoUrl ?? this.photoUrl,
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
      'isMultiBranch': isMultiBranch,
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
    };
  }
}
