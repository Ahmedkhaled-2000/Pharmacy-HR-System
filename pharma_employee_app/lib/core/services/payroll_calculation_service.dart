import '../../data/models/attendance_model.dart';
import '../../data/models/user_model.dart';

/// 🏛️ مقاييس احتساب الأجر وسعر الساعة لفرع محدد
class BranchRateResult {
  final String branchId;
  final String branchName;
  final double monthlySalaryInput; // الراتب أو سعر الساعة الشهري المدخل (مثل 650 ج.م)
  final double workHoursPerDay;
  final double workDaysPerMonth;
  final double dailyRate;
  final double hourlyRate;
  final double calculatedMonthlySalary;
  final double workedHours;
  final double regularHours;
  final double approvedOvertimeHours;
  final double pendingOvertimeHours;
  final double baseEarnings;
  final double overtimeEarnings;
  final int shiftsCount;

  const BranchRateResult({
    required this.branchId,
    required this.branchName,
    required this.monthlySalaryInput,
    required this.workHoursPerDay,
    required this.workDaysPerMonth,
    required this.dailyRate,
    required this.hourlyRate,
    required this.calculatedMonthlySalary,
    required this.workedHours,
    required this.regularHours,
    required this.approvedOvertimeHours,
    required this.pendingOvertimeHours,
    required this.baseEarnings,
    required this.overtimeEarnings,
    required this.shiftsCount,
  });

  double get totalEarnings => baseEarnings + overtimeEarnings;
}

/// 🏛️ نتيجة التدقيق المالي ومسير الراتب النهائي للموظف
class CalculatedPayrollResult {
  final double totalRegularHours;
  final double totalApprovedOvertimeHours;
  final double totalPendingOvertimeHours;
  final double totalPayableHours;
  final double totalBaseEarnings;
  final double totalOvertimeEarnings;
  final double totalAllowances;
  final double totalBonuses;
  final double totalPenalties;
  final double totalAdvances;
  final double grossSalary;
  final double netSalary;
  final List<BranchRateResult> branchRates;
  final List<AttendanceRecord> processedRecords;
  final Map<String, dynamic> rawShiftExtras;

  const CalculatedPayrollResult({
    required this.totalRegularHours,
    required this.totalApprovedOvertimeHours,
    required this.totalPendingOvertimeHours,
    required this.totalPayableHours,
    required this.totalBaseEarnings,
    required this.totalOvertimeEarnings,
    required this.totalAllowances,
    required this.totalBonuses,
    required this.totalPenalties,
    required this.totalAdvances,
    required this.grossSalary,
    required this.netSalary,
    required this.branchRates,
    required this.processedRecords,
    required this.rawShiftExtras,
  });
}

/// 🏛️ محرك احتساب الأجور والرواتب الصيدلاني المعتمد (Pharmacy Payroll SSOT)
/// يضمن تطابقاً حسابياً 100% مع الويب و unifiedPayrollEngine.js
class PayrollCalculationService {
  PayrollCalculationService._();

  /// 📐 معادلة الصيدليات القياسية المعتمدة لحساب أسعار الساعة واليوم
  /// تحاكي بدقة calculateRatesAndSalaries في branchMatcher.js
  static Map<String, double> calculateRatesAndSalaries({
    required double salaryInput,
    double workHoursPerDay = 8.0,
    double workDaysPerMonth = 26.0,
    double breakHours = 0.0,
  }) {
    final rawSalary = salaryInput;
    final hours = workHoursPerDay > 0 ? workHoursPerDay : 8.0;
    final days = workDaysPerMonth > 0 ? workDaysPerMonth : 26.0;
    final netHours = (hours - breakHours) > 1.0 ? (hours - breakHours) : 1.0;

    double monthlySalary = 0.0;
    double dailyRate = 0.0;
    double hourlyRate = 0.0;

    if (rawSalary <= 0 || days <= 0 || hours <= 0) {
      return {
        'monthlySalary': 0.0,
        'dailyRate': 0.0,
        'hourlyRate': 0.0,
        'netHours': netHours,
        'workHoursPerDay': hours,
        'workDaysPerMonth': days,
      };
    }

    if (rawSalary >= 2000.0) {
      // النمط 1: إدخال الراتب الشهري الكلي الصريح (مثل 6000 أو 16400 ج.م)
      monthlySalary = rawSalary;
      dailyRate = double.parse((monthlySalary / days).toStringAsFixed(2));
      hourlyRate = double.parse((dailyRate / netHours).toStringAsFixed(2));
    } else if (rawSalary >= 150.0) {
      // النمط 2: المعيار المعتمد بنظام الصيدليات (سعر الساعة الشهري، مثل 600 أو 650 ج.م)
      // الراتب الأساسي الشهري = سعر الساعة الشهري × ساعات العمل اليومية
      monthlySalary = double.parse((rawSalary * hours).toStringAsFixed(2));
      // سعر اليوم المعتمد = الراتب الأساسي الشهري / أيام العمل
      dailyRate = double.parse((monthlySalary / days).toStringAsFixed(2));
      // سعر الساعة اليومي الصافي = سعر اليوم / صافي ساعات العمل
      hourlyRate = double.parse((dailyRate / netHours).toStringAsFixed(2));
    } else {
      // النمط 3: إدخال سعر الساعة المباشر (أقل من 150، مثل 25 ج.م / س)
      hourlyRate = rawSalary;
      dailyRate = double.parse((hourlyRate * netHours).toStringAsFixed(2));
      monthlySalary = double.parse((dailyRate * days).toStringAsFixed(2));
    }

    return {
      'monthlySalary': monthlySalary,
      'dailyRate': dailyRate,
      'hourlyRate': hourlyRate,
      'netHours': netHours,
      'workHoursPerDay': hours,
      'workDaysPerMonth': days,
    };
  }

  /// 🧮 احتساب مسير الرواتب المعتمد للموظف بكافة فروعه وسجلاته
  static CalculatedPayrollResult computePayroll({
    required UserModel? user,
    required List<AttendanceRecord> records,
    List<Map<String, dynamic>>? rawShifts,
    List<Map<String, dynamic>>? loans,
    List<Map<String, dynamic>>? penalties,
    List<Map<String, dynamic>>? adjustments,
  }) {
    if (user == null) {
      return const CalculatedPayrollResult(
        totalRegularHours: 0,
        totalApprovedOvertimeHours: 0,
        totalPendingOvertimeHours: 0,
        totalPayableHours: 0,
        totalBaseEarnings: 0,
        totalOvertimeEarnings: 0,
        totalAllowances: 0,
        totalBonuses: 0,
        totalPenalties: 0,
        totalAdvances: 0,
        grossSalary: 0,
        netSalary: 0,
        branchRates: [],
        processedRecords: [],
        rawShiftExtras: {},
      );
    }

    // 1. تحديد فروع الموظف المصرح بها وحساب أسعار كل فرع
    final List<Map<String, dynamic>> branchDefinitions = [];
    if (user.branchesDetails.isNotEmpty) {
      for (final bd in user.branchesDetails) {
        branchDefinitions.add(Map<String, dynamic>.from(bd));
      }
    } else if (user.branches.isNotEmpty) {
      for (final b in user.branches) {
        branchDefinitions.add({
          'branchId': b.id,
          'branchName': b.name,
          'salary': user.monthlySalary,
          'workHours': 8,
          'workDays': 26,
        });
      }
    } else {
      branchDefinitions.add({
        'branchId': user.branchId ?? 'main',
        'branchName': user.branchName ?? 'الفرع الرئيسي',
        'salary': user.monthlySalary,
        'workHours': 8,
        'workDays': 26,
      });
    }

    // خريطة أسعار الفروع
    final Map<String, Map<String, double>> branchRatesMap = {};
    for (final bd in branchDefinitions) {
      final bId = bd['branchId']?.toString() ?? '';
      final sal = double.tryParse(bd['salary']?.toString() ?? '') ??
          (user.monthlySalary > 0 ? user.monthlySalary : 650.0);
      final hrs = double.tryParse(bd['workHours']?.toString() ??
              bd['workHoursPerDay']?.toString() ??
              '') ??
          8.0;
      final dys = double.tryParse(bd['workDays']?.toString() ??
              bd['workDaysPerMonth']?.toString() ??
              '') ??
          26.0;

      final calc = calculateRatesAndSalaries(
        salaryInput: sal,
        workHoursPerDay: hrs,
        workDaysPerMonth: dys,
      );
      branchRatesMap[bId] = {
        ...calc,
        'rawSalaryInput': sal,
      };
    }

    // 2. تحليل سجلات الحضور وفصل الساعات العادية عن الإضافية
    final Map<String, List<AttendanceRecord>> recordsByBranch = {};
    final Map<String, dynamic> rawShiftExtras = {};

    // معالجة كل وردية وحساب ساعاتها المالية
    final List<AttendanceRecord> processedList = [];

    for (final r in records) {
      final bId = r.branchId.isNotEmpty ? r.branchId : (user.branchId ?? 'main');
      if (!recordsByBranch.containsKey(bId)) {
        recordsByBranch[bId] = [];
      }

      // البحث عن السجل الأصلي في rawShifts لاستخراج حالة الإضافي
      Map<String, dynamic>? rawShift;
      if (rawShifts != null) {
        rawShift = rawShifts.firstWhere(
          (s) =>
              s['id']?.toString() == r.id ||
              (s['date']?.toString() == r.date &&
                  (s['timeIn']?.toString() == r.checkIn ||
                      s['checkIn']?.toString() == r.checkIn)),
          orElse: () => <String, dynamic>{},
        );
      }

      final isOtApproved = rawShift?['isOvertimeApproved'] == true ||
          rawShift?['overtimeApproved'] == true ||
          rawShift?['overtimeStatus'] == 'approved';

      final schedHours = r.requiredHours > 0 ? r.requiredHours : 8.0;
      final actualH = r.workedHours;

      double regularH = actualH > schedHours ? schedHours : actualH;
      double overtimeH = actualH > schedHours ? (actualH - schedHours) : 0.0;

      // تقريب لأقرب منزلتين
      regularH = double.parse(regularH.toStringAsFixed(2));
      overtimeH = double.parse(overtimeH.toStringAsFixed(2));

      rawShiftExtras[r.id] = {
        'regularHours': regularH,
        'overtimeHours': overtimeH,
        'isOvertimeApproved': isOtApproved,
        'pendingOvertimeHours': !isOtApproved ? overtimeH : 0.0,
      };

      processedList.add(r);
      recordsByBranch[bId]!.add(r);
    }

    // 3. احتساب المجاميع لكل فرع
    final List<BranchRateResult> branchResults = [];
    double totalRegularHours = 0.0;
    double totalApprovedOvertimeHours = 0.0;
    double totalPendingOvertimeHours = 0.0;
    double totalBaseEarnings = 0.0;
    double totalOvertimeEarnings = 0.0;

    for (final bd in branchDefinitions) {
      final bId = bd['branchId']?.toString() ?? '';
      final bName = bd['branchName']?.toString() ?? bId;
      final rates = branchRatesMap[bId] ??
          calculateRatesAndSalaries(
            salaryInput: user.monthlySalary > 0 ? user.monthlySalary : 650.0,
          );

      final bHourlyRate = rates['hourlyRate'] ?? 25.0;
      final bDailyRate = rates['dailyRate'] ?? 200.0;
      final bMonthlyInput = rates['rawSalaryInput'] ?? (rates['monthlySalary'] ?? 650.0);
      final bCalcMonthly = rates['monthlySalary'] ?? 5200.0;
      final bWorkHours = rates['workHoursPerDay'] ?? 8.0;
      final bWorkDays = rates['workDaysPerMonth'] ?? 26.0;

      final bRecords = recordsByBranch[bId] ?? [];
      double bWorkedH = 0.0;
      double bRegH = 0.0;
      double bApprOtH = 0.0;
      double bPendOtH = 0.0;

      for (final r in bRecords) {
        bWorkedH += r.workedHours;
        final extra = rawShiftExtras[r.id] as Map<String, dynamic>?;
        if (extra != null) {
          bRegH += (extra['regularHours'] as double? ?? 0.0);
          if (extra['isOvertimeApproved'] == true) {
            bApprOtH += (extra['overtimeHours'] as double? ?? 0.0);
          } else {
            bPendOtH += (extra['pendingOvertimeHours'] as double? ?? 0.0);
          }
        } else {
          bRegH += r.workedHours;
        }
      }

      bWorkedH = double.parse(bWorkedH.toStringAsFixed(2));
      bRegH = double.parse(bRegH.toStringAsFixed(2));
      bApprOtH = double.parse(bApprOtH.toStringAsFixed(2));
      bPendOtH = double.parse(bPendOtH.toStringAsFixed(2));

      final bBaseEarn = double.parse((bRegH * bHourlyRate).toStringAsFixed(2));
      final bOtEarn = double.parse((bApprOtH * bHourlyRate).toStringAsFixed(2));

      totalRegularHours += bRegH;
      totalApprovedOvertimeHours += bApprOtH;
      totalPendingOvertimeHours += bPendOtH;
      totalBaseEarnings += bBaseEarn;
      totalOvertimeEarnings += bOtEarn;

      branchResults.add(
        BranchRateResult(
          branchId: bId,
          branchName: bName,
          monthlySalaryInput: bMonthlyInput,
          workHoursPerDay: bWorkHours,
          workDaysPerMonth: bWorkDays,
          dailyRate: bDailyRate,
          hourlyRate: bHourlyRate,
          calculatedMonthlySalary: bCalcMonthly,
          workedHours: bWorkedH,
          regularHours: bRegH,
          approvedOvertimeHours: bApprOtH,
          pendingOvertimeHours: bPendOtH,
          baseEarnings: bBaseEarn,
          overtimeEarnings: bOtEarn,
          shiftsCount: bRecords.length,
        ),
      );
    }

    totalRegularHours = double.parse(totalRegularHours.toStringAsFixed(2));
    totalApprovedOvertimeHours =
        double.parse(totalApprovedOvertimeHours.toStringAsFixed(2));
    totalPendingOvertimeHours =
        double.parse(totalPendingOvertimeHours.toStringAsFixed(2));
    totalBaseEarnings = double.parse(totalBaseEarnings.toStringAsFixed(2));
    totalOvertimeEarnings =
        double.parse(totalOvertimeEarnings.toStringAsFixed(2));

    final totalPayableHours =
        double.parse((totalRegularHours + totalApprovedOvertimeHours).toStringAsFixed(2));

    // 4. البدلات والمكافآت
    final fixedAllowances = (user.managementAllowance) +
        (user.transportAllowance) +
        (user.dailyAttendanceAllowance);

    double totalAdjustmentsBonus = 0.0;
    double totalAdjustmentsDeduction = 0.0;

    if (adjustments != null) {
      for (final adj in adjustments) {
        final amt = double.tryParse(adj['amount']?.toString() ?? '') ?? 0.0;
        final type = adj['type']?.toString().toLowerCase() ?? '';
        if (type == 'bonus' || type == 'reward' || type == 'allowance') {
          totalAdjustmentsBonus += amt;
        } else if (type == 'deduction' || type == 'penalty') {
          totalAdjustmentsDeduction += amt;
        }
      }
    }

    final totalAllowances = double.parse(fixedAllowances.toStringAsFixed(2));
    final totalBonuses = double.parse(totalAdjustmentsBonus.toStringAsFixed(2));

    // 5. الخصومات والجزاءات
    double totalPenaltyAmount = 0.0;
    if (penalties != null) {
      for (final p in penalties) {
        totalPenaltyAmount +=
            double.tryParse(p['penaltyAmount']?.toString() ??
                    p['amount']?.toString() ??
                    '') ??
                0.0;
      }
    }
    totalPenaltyAmount += totalAdjustmentsDeduction;
    final totalPenalties = double.parse(totalPenaltyAmount.toStringAsFixed(2));

    // 6. السلف وأقساط المديونيات
    double totalLoanDeductions = 0.0;
    if (loans != null) {
      for (final l in loans) {
        final status = l['status']?.toString().toLowerCase() ?? '';
        final isApproved = status == 'approved' || status == 'completed';
        if (isApproved) {
          final ded = double.tryParse(l['monthlyDeduction']?.toString() ??
                  l['deductionAmount']?.toString() ??
                  '') ??
              0.0;
          totalLoanDeductions += ded;
        }
      }
    }
    final totalAdvances = double.parse(totalLoanDeductions.toStringAsFixed(2));

    // 7. الراتب الإجمالي وصافي الصرف
    final grossSalary = double.parse(
      (totalBaseEarnings + totalOvertimeEarnings + totalAllowances + totalBonuses)
          .toStringAsFixed(2),
    );
    final netSalary = double.parse(
      (grossSalary - totalPenalties - totalAdvances).toStringAsFixed(2),
    );

    return CalculatedPayrollResult(
      totalRegularHours: totalRegularHours,
      totalApprovedOvertimeHours: totalApprovedOvertimeHours,
      totalPendingOvertimeHours: totalPendingOvertimeHours,
      totalPayableHours: totalPayableHours,
      totalBaseEarnings: totalBaseEarnings,
      totalOvertimeEarnings: totalOvertimeEarnings,
      totalAllowances: totalAllowances,
      totalBonuses: totalBonuses,
      totalPenalties: totalPenalties,
      totalAdvances: totalAdvances,
      grossSalary: grossSalary,
      netSalary: netSalary,
      branchRates: branchResults,
      processedRecords: processedList,
      rawShiftExtras: rawShiftExtras,
    );
  }
}

