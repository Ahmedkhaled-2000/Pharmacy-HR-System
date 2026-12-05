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
  final String wageMode;
  final String? fixedLogicType;
  final double dailyRate;
  final double monthlySalary;
  final double unpaidLeaveDeduction;
  final double absenceDeduction;
  final double fixedHoursDeficitDeduction;
  final double fixedStrictTimeDeduction;
  final double tieredLateDeduction;
  final int hoursDeficitDaysCount;
  final String? deficitMessage;
  final int accomplishedWorkDaysCount;
  final bool completedCycle;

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
    this.wageMode = 'monthly_hourly',
    this.fixedLogicType,
    this.dailyRate = 0.0,
    this.monthlySalary = 0.0,
    this.unpaidLeaveDeduction = 0.0,
    this.absenceDeduction = 0.0,
    this.fixedHoursDeficitDeduction = 0.0,
    this.fixedStrictTimeDeduction = 0.0,
    this.tieredLateDeduction = 0.0,
    this.hoursDeficitDaysCount = 0,
    this.deficitMessage,
    this.accomplishedWorkDaysCount = 0,
    this.completedCycle = false,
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
    String wageMode = 'monthly_hourly',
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

    if (wageMode == 'fixed_salary') {
      monthlySalary = double.parse(rawSalary.toStringAsFixed(2));
      dailyRate = double.parse((monthlySalary / days).toStringAsFixed(2));
      // الراتب الثابت يعتمد على إجمالي ساعات اليوم المقررة (بدون طرح البريك)
      hourlyRate = double.parse((dailyRate / hours).toStringAsFixed(2));
      return {
        'monthlySalary': monthlySalary,
        'dailyRate': dailyRate,
        'hourlyRate': hourlyRate,
        'minuteRate': hourlyRate / 60.0,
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

  /// 🏛️ ترجمة الملخص السلطوي القادم من الخادم مباشرة إلى CalculatedPayrollResult
  static CalculatedPayrollResult fromAuthoritativeSummary(
    Map<String, dynamic> summary,
    UserModel? user,
  ) {
    double asDouble(dynamic v, [double fallback = 0.0]) =>
        double.tryParse(v?.toString() ?? '') ?? fallback;
    int asInt(dynamic v, [int fallback = 0]) =>
        int.tryParse(v?.toString() ?? '') ?? fallback;

    final wageMode = summary['wageMode']?.toString() ?? user?.wageMode ?? 'monthly_hourly';
    final fixedLogicType = summary['fixedLogicType']?.toString();
    final dailyRate = asDouble(summary['dailyRate']);
    final monthlySalary = asDouble(summary['monthlySalary'] ?? summary['contractualMonthlySalary']);
    final regularHours = asDouble(summary['regularHours'] ?? summary['hours']);
    final approvedOt = asDouble(summary['approvedOvertimeHours'] ?? summary['overtimeHours']);
    final pendingOt = asDouble(summary['pendingOvertimeHours']);
    final payableHours = asDouble(summary['totalHours'], regularHours + approvedOt);
    final baseEarnings = asDouble(summary['baseEarnings']);
    final otEarnings = asDouble(summary['overtimeEarnings']);
    final allowances = asDouble(summary['totalAllowances']);
    final bonuses = asDouble(summary['totalBonus']);
    final loanDed = asDouble(summary['loanDeduction'] ?? summary['loansDeduction']);
    final totalDed = asDouble(summary['totalDeduction']);
    final nonLoanPenalties = double.parse(
      (totalDed - loanDed >= 0 ? (totalDed - loanDed) : 0.0).toStringAsFixed(2),
    );
    final grossSalary = double.parse(
      (baseEarnings + otEarnings + allowances + bonuses).toStringAsFixed(2),
    );
    final netSalary = asDouble(
      summary['netSalary'],
      double.parse((grossSalary - totalDed).toStringAsFixed(2)),
    );

    final List<BranchRateResult> branchResults = [];
    final rawPerBranch = summary['perBranch'];
    if (rawPerBranch is Map) {
      for (final entry in rawPerBranch.entries) {
        if (entry.value is! Map) continue;
        final b = Map<String, dynamic>.from(entry.value as Map);
        final bId = b['branchId']?.toString() ?? entry.key.toString();
        final bName = b['branchName']?.toString() ??
            user?.branches
                .where((x) => x.id == bId)
                .map((x) => x.name)
                .firstOrNull ??
            bId;
        final bHours = asDouble(b['actualWorkedHours'] ?? b['hours']);
        final bApprOt = asDouble(b['approvedOtHours']);
        branchResults.add(
          BranchRateResult(
            branchId: bId,
            branchName: bName,
            monthlySalaryInput: asDouble(b['monthlySalary']),
            workHoursPerDay: asDouble(b['workHoursPerDay'], 8.0),
            workDaysPerMonth: asDouble(b['workDaysPerMonth'], 26.0),
            dailyRate: asDouble(b['dailyRate'], dailyRate),
            hourlyRate: asDouble(b['hourlyRate'] ?? b['rate']),
            calculatedMonthlySalary: asDouble(b['monthlySalary']),
            workedHours: double.parse((bHours + bApprOt).toStringAsFixed(2)),
            regularHours: bHours,
            approvedOvertimeHours: bApprOt,
            pendingOvertimeHours: asDouble(b['pendingOtHours']),
            baseEarnings: asDouble(b['baseEarnings']),
            overtimeEarnings: asDouble(b['otEarnings']),
            shiftsCount: 0,
          ),
        );
      }
    }

    return CalculatedPayrollResult(
      totalRegularHours: regularHours,
      totalApprovedOvertimeHours: approvedOt,
      totalPendingOvertimeHours: pendingOt,
      totalPayableHours: payableHours,
      totalBaseEarnings: baseEarnings,
      totalOvertimeEarnings: otEarnings,
      totalAllowances: allowances,
      totalBonuses: bonuses,
      totalPenalties: nonLoanPenalties,
      totalAdvances: loanDed,
      grossSalary: grossSalary,
      netSalary: netSalary,
      branchRates: branchResults,
      processedRecords: const [],
      rawShiftExtras: const {},
      wageMode: wageMode,
      fixedLogicType: fixedLogicType,
      dailyRate: dailyRate,
      monthlySalary: monthlySalary,
      unpaidLeaveDeduction: asDouble(summary['unpaidLeaveDeduction']),
      absenceDeduction: asDouble(summary['absenceDeduction']),
      fixedHoursDeficitDeduction: asDouble(summary['fixedHoursDeficitDeduction']),
      fixedStrictTimeDeduction: asDouble(summary['fixedStrictTimeDeduction']),
      tieredLateDeduction: asDouble(summary['tieredLateDeduction']),
      hoursDeficitDaysCount: asInt(summary['hoursDeficitDaysCount']),
      deficitMessage: summary['deficitMessage']?.toString(),
      accomplishedWorkDaysCount: asInt(summary['accomplishedWorkDaysCount']),
      completedCycle: summary['completedCycle'] == true,
    );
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

    final isFixedUser = user.wageMode == 'fixed_salary';
    final fixedCfg = user.fixedSalaryConfig ?? const <String, dynamic>{};
    final fixedLogicType = isFixedUser
        ? (fixedCfg['logicType']?.toString() ?? 'fixed_full')
        : null;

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
          'wageMode': user.wageMode,
          'fixedSalaryConfig': user.fixedSalaryConfig,
          'workHours': fixedCfg['workHoursPerDay'] ?? 8,
          'workDays': fixedCfg['workDaysPerMonth'] ?? 26,
        });
      }
    } else {
      branchDefinitions.add({
        'branchId': user.branchId ?? 'main',
        'branchName': user.branchName ?? 'الفرع الرئيسي',
        'salary': user.monthlySalary,
        'wageMode': user.wageMode,
        'fixedSalaryConfig': user.fixedSalaryConfig,
        'workHours': fixedCfg['workHoursPerDay'] ?? 8,
        'workDays': fixedCfg['workDaysPerMonth'] ?? 26,
      });
    }

    // خريطة أسعار الفروع
    final Map<String, Map<String, double>> branchRatesMap = {};
    for (final bd in branchDefinitions) {
      final bId = bd['branchId']?.toString() ?? '';
      final bWageMode = bd['wageMode']?.toString() ?? user.wageMode;
      final bFixedCfg = bd['fixedSalaryConfig'] is Map
          ? Map<String, dynamic>.from(bd['fixedSalaryConfig'] as Map)
          : fixedCfg;
      final cfgSal = double.tryParse(
        bFixedCfg['monthlyBaseSalary']?.toString() ?? '',
      );
      final sal = (bWageMode == 'fixed_salary' && cfgSal != null && cfgSal > 0)
          ? cfgSal
          : (double.tryParse(bd['salary']?.toString() ?? '') ??
              (user.monthlySalary > 0 ? user.monthlySalary : 650.0));
      final hrs = double.tryParse(
            bFixedCfg['workHoursPerDay']?.toString() ??
                bd['workHours']?.toString() ??
                bd['workHoursPerDay']?.toString() ??
                '',
          ) ??
          8.0;
      final dys = double.tryParse(
            bFixedCfg['workDaysPerMonth']?.toString() ??
                bd['workDays']?.toString() ??
                bd['workDaysPerMonth']?.toString() ??
                '',
          ) ??
          26.0;
      final brk = double.tryParse(
            bFixedCfg['breakHoursPerDay']?.toString() ??
                bd['breakHours']?.toString() ??
                '',
          ) ??
          0.0;

      final calc = calculateRatesAndSalaries(
        salaryInput: sal,
        workHoursPerDay: hrs,
        workDaysPerMonth: dys,
        breakHours: brk,
        wageMode: bWageMode,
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
      final bWageMode = bd['wageMode']?.toString() ?? user.wageMode;
      final rates = branchRatesMap[bId] ??
          calculateRatesAndSalaries(
            salaryInput: user.monthlySalary > 0 ? user.monthlySalary : 650.0,
            wageMode: bWageMode,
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
          if (extra['isOvertimeApproved'] == true && fixedLogicType != 'fixed_full') {
            bApprOtH += (extra['overtimeHours'] as double? ?? 0.0);
          } else if (fixedLogicType != 'fixed_full') {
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

      final double bBaseEarn;
      if (bWageMode == 'fixed_salary') {
        if (fixedLogicType == 'fixed_full') {
          bBaseEarn = bCalcMonthly;
        } else {
          final distinctDays = bRecords.map((r) => r.date).toSet().length;
          bBaseEarn = double.parse(
            (distinctDays * bDailyRate)
                .clamp(0.0, bCalcMonthly)
                .toStringAsFixed(2),
          );
        }
      } else {
        bBaseEarn = double.parse((bRegH * bHourlyRate).toStringAsFixed(2));
      }
      final bOtEarn = (bWageMode == 'fixed_salary' && fixedLogicType == 'fixed_full')
          ? 0.0
          : double.parse((bApprOtH * bHourlyRate).toStringAsFixed(2));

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

    final primaryDailyRate = branchResults.isNotEmpty
        ? branchResults.first.dailyRate
        : 0.0;
    final primaryCalcMonthly = branchResults.isNotEmpty
        ? branchResults.first.calculatedMonthlySalary
        : user.monthlySalary;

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
      wageMode: user.wageMode,
      fixedLogicType: fixedLogicType,
      dailyRate: primaryDailyRate,
      monthlySalary: primaryCalcMonthly,
      accomplishedWorkDaysCount:
          isFixedUser ? records.map((r) => r.date).toSet().length : 0,
    );
  }
}

