class BranchSalaryShare {
  final String branchId;
  final String branchName;
  final double workedHours;
  final double shareAmount;

  const BranchSalaryShare({
    required this.branchId,
    required this.branchName,
    required this.workedHours,
    required this.shareAmount,
  });

  Map<String, dynamic> toJson() => {
    'branchId': branchId,
    'branchName': branchName,
    'workedHours': workedHours,
    'shareAmount': shareAmount,
  };

  factory BranchSalaryShare.fromJson(Map<String, dynamic> json) => BranchSalaryShare(
    branchId: json['branchId'] as String? ?? '',
    branchName: json['branchName'] as String? ?? '',
    workedHours: (json['workedHours'] as num?)?.toDouble() ?? 0.0,
    shareAmount: (json['shareAmount'] as num?)?.toDouble() ?? 0.0,
  );
}

class SalarySlipModel {
  final String id;
  final String employeeId;
  final String month; // '2026-11'
  final double baseSalary;
  final double hourlyRate;
  final double workedHours;
  final double targetHours;
  final double allowances;
  final double bonuses;
  final double penalties;
  final double advances;
  final double netSalary;
  final bool isPaid;
  final String? payoutDate;
  final List<BranchSalaryShare> branchShares;
  final double overtimeEarnings;
  final double approvedOvertimeHours;
  final double pendingOvertimeHours;
  final double rejectedOvertimeHours;
  final double monthlyCashLoans;
  final double installmentCashLoans;
  final double creditMedicineLoans;
  final double latenessDeductions;
  final double adminPenalties;
  final int absenceDays;
  final String wageMode;
  final String? fixedLogicType;
  final double dailyRate;
  final double unpaidLeaveDeduction;
  final double absenceDeduction;
  final double fixedHoursDeficitDeduction;
  final double fixedStrictTimeDeduction;
  final double tieredLateDeduction;
  final int hoursDeficitDaysCount;
  final String? deficitMessage;
  final int accomplishedWorkDaysCount;

  const SalarySlipModel({
    required this.id,
    required this.employeeId,
    required this.month,
    required this.baseSalary,
    required this.hourlyRate,
    required this.workedHours,
    required this.targetHours,
    this.allowances = 0.0,
    this.bonuses = 0.0,
    this.penalties = 0.0,
    this.advances = 0.0,
    required this.netSalary,
    this.isPaid = false,
    this.payoutDate,
    this.branchShares = const [],
    this.overtimeEarnings = 0.0,
    this.approvedOvertimeHours = 0.0,
    this.pendingOvertimeHours = 0.0,
    this.rejectedOvertimeHours = 0.0,
    this.monthlyCashLoans = 0.0,
    this.installmentCashLoans = 0.0,
    this.creditMedicineLoans = 0.0,
    this.latenessDeductions = 0.0,
    this.adminPenalties = 0.0,
    this.absenceDays = 0,
    this.wageMode = 'monthly_hourly',
    this.fixedLogicType,
    this.dailyRate = 0.0,
    this.unpaidLeaveDeduction = 0.0,
    this.absenceDeduction = 0.0,
    this.fixedHoursDeficitDeduction = 0.0,
    this.fixedStrictTimeDeduction = 0.0,
    this.tieredLateDeduction = 0.0,
    this.hoursDeficitDaysCount = 0,
    this.deficitMessage,
    this.accomplishedWorkDaysCount = 0,
  });

  Map<String, dynamic> toJson() => {
    'id': id,
    'employeeId': employeeId,
    'month': month,
    'baseSalary': baseSalary,
    'hourlyRate': hourlyRate,
    'workedHours': workedHours,
    'targetHours': targetHours,
    'allowances': allowances,
    'bonuses': bonuses,
    'penalties': penalties,
    'advances': advances,
    'netSalary': netSalary,
    'isPaid': isPaid,
    'payoutDate': payoutDate,
    'branchShares': branchShares.map((s) => s.toJson()).toList(),
    'overtimeEarnings': overtimeEarnings,
    'approvedOvertimeHours': approvedOvertimeHours,
    'pendingOvertimeHours': pendingOvertimeHours,
    'rejectedOvertimeHours': rejectedOvertimeHours,
    'monthlyCashLoans': monthlyCashLoans,
    'installmentCashLoans': installmentCashLoans,
    'creditMedicineLoans': creditMedicineLoans,
    'latenessDeductions': latenessDeductions,
    'adminPenalties': adminPenalties,
    'absenceDays': absenceDays,
    'wageMode': wageMode,
    'fixedLogicType': fixedLogicType,
    'dailyRate': dailyRate,
    'unpaidLeaveDeduction': unpaidLeaveDeduction,
    'absenceDeduction': absenceDeduction,
    'fixedHoursDeficitDeduction': fixedHoursDeficitDeduction,
    'fixedStrictTimeDeduction': fixedStrictTimeDeduction,
    'tieredLateDeduction': tieredLateDeduction,
    'hoursDeficitDaysCount': hoursDeficitDaysCount,
    'deficitMessage': deficitMessage,
    'accomplishedWorkDaysCount': accomplishedWorkDaysCount,
  };

  factory SalarySlipModel.fromJson(Map<String, dynamic> json) => SalarySlipModel(
    id: json['id'] as String,
    employeeId: json['employeeId'] as String? ?? '',
    month: json['month'] as String? ?? '',
    baseSalary: (json['baseSalary'] as num?)?.toDouble() ?? 0.0,
    hourlyRate: (json['hourlyRate'] as num?)?.toDouble() ?? 0.0,
    workedHours: (json['workedHours'] as num?)?.toDouble() ?? 0.0,
    targetHours: (json['targetHours'] as num?)?.toDouble() ?? 180.0,
    allowances: (json['allowances'] as num?)?.toDouble() ?? 0.0,
    bonuses: (json['bonuses'] as num?)?.toDouble() ?? 0.0,
    penalties: (json['penalties'] as num?)?.toDouble() ?? 0.0,
    advances: (json['advances'] as num?)?.toDouble() ?? 0.0,
    netSalary: (json['netSalary'] as num?)?.toDouble() ?? 0.0,
    isPaid: json['isPaid'] as bool? ?? false,
    payoutDate: json['payoutDate'] as String?,
    branchShares: (json['branchShares'] as List<dynamic>?)
            ?.map((e) => BranchSalaryShare.fromJson(e as Map<String, dynamic>))
            .toList() ??
        const [],
    overtimeEarnings: (json['overtimeEarnings'] as num?)?.toDouble() ?? 0.0,
    approvedOvertimeHours: (json['approvedOvertimeHours'] as num?)?.toDouble() ?? 0.0,
    pendingOvertimeHours: (json['pendingOvertimeHours'] as num?)?.toDouble() ?? 0.0,
    rejectedOvertimeHours: (json['rejectedOvertimeHours'] as num?)?.toDouble() ?? 0.0,
    monthlyCashLoans: (json['monthlyCashLoans'] as num?)?.toDouble() ?? 0.0,
    installmentCashLoans: (json['installmentCashLoans'] as num?)?.toDouble() ?? 0.0,
    creditMedicineLoans: (json['creditMedicineLoans'] as num?)?.toDouble() ?? 0.0,
    latenessDeductions: (json['latenessDeductions'] as num?)?.toDouble() ?? 0.0,
    adminPenalties: (json['adminPenalties'] as num?)?.toDouble() ?? 0.0,
    absenceDays: (json['absenceDays'] as num?)?.toInt() ?? 0,
    wageMode: json['wageMode'] as String? ?? 'monthly_hourly',
    fixedLogicType: json['fixedLogicType'] as String?,
    dailyRate: (json['dailyRate'] as num?)?.toDouble() ?? 0.0,
    unpaidLeaveDeduction: (json['unpaidLeaveDeduction'] as num?)?.toDouble() ?? 0.0,
    absenceDeduction: (json['absenceDeduction'] as num?)?.toDouble() ?? 0.0,
    fixedHoursDeficitDeduction: (json['fixedHoursDeficitDeduction'] as num?)?.toDouble() ?? 0.0,
    fixedStrictTimeDeduction: (json['fixedStrictTimeDeduction'] as num?)?.toDouble() ?? 0.0,
    tieredLateDeduction: (json['tieredLateDeduction'] as num?)?.toDouble() ?? 0.0,
    hoursDeficitDaysCount: (json['hoursDeficitDaysCount'] as num?)?.toInt() ?? 0,
    deficitMessage: json['deficitMessage'] as String?,
    accomplishedWorkDaysCount: (json['accomplishedWorkDaysCount'] as num?)?.toInt() ?? 0,
  );
}

