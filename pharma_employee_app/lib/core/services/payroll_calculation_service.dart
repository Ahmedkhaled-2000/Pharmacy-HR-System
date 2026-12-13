import '../../data/models/attendance_model.dart';
import '../../data/models/user_model.dart';
import 'period_cycle_service.dart';

/// 💳 تفصيل بند سلفة أو دواء آجل محسوب للدورة الشهرية وفق loansEngine.js
class LoanLineItem {
  final String id;
  final String category; // monthly_cash | installment_cash | monthly_meds | installment_meds
  final String reason;
  final double totalAmount;
  final double paidAmount;
  final double deductedThisMonth;
  final double remainingBalance;
  final int monthsCount;
  final int currentInstallmentNumber;
  final String installmentLabel;
  final String typeLabel;
  final String date;
  final String startMonth;
  final bool alreadySettled;

  const LoanLineItem({
    required this.id,
    required this.category,
    required this.reason,
    required this.totalAmount,
    required this.paidAmount,
    required this.deductedThisMonth,
    required this.remainingBalance,
    required this.monthsCount,
    required this.currentInstallmentNumber,
    required this.installmentLabel,
    this.typeLabel = '',
    this.date = '',
    this.startMonth = '',
    this.alreadySettled = false,
  });

  bool get isMedicine => category == 'monthly_meds' || category == 'installment_meds';
  bool get isInstallment => category == 'installment_cash' || category == 'installment_meds';
}

/// ⏳ تفصيل سلفة أو قسط مؤجل خارج الدورة الحالية
class DeferredLoanItem {
  final String id;
  final String loanId;
  final String category;
  final String typeLabel;
  final String reason;
  final double totalAmount;
  final double remainingBalance;
  final int currentInstallmentNumber;
  final int monthsCount;
  final String deferredFrom;
  final String deferredTo;
  final String deferralReason;

  const DeferredLoanItem({
    required this.id,
    required this.loanId,
    required this.category,
    required this.typeLabel,
    required this.reason,
    required this.totalAmount,
    required this.remainingBalance,
    this.currentInstallmentNumber = 1,
    this.monthsCount = 1,
    required this.deferredFrom,
    required this.deferredTo,
    this.deferralReason = '',
  });
}

/// 📅 عنصر من جدول الأقساط المستقبلية المتوقعة
class FutureLoanScheduleMonth {
  final String month;
  final double monthlyCashTotal;
  final double installmentCashTotal;
  final double creditMedicineTotal;
  final double totalAmount;
  final List<LoanLineItem> items;

  const FutureLoanScheduleMonth({
    required this.month,
    required this.monthlyCashTotal,
    required this.installmentCashTotal,
    required this.creditMedicineTotal,
    required this.totalAmount,
    required this.items,
  });
}

/// 📊 نتيجة تصنيف كافة السلف الشهرية والمقسطة والأدوية الآجل للدورة
class LoanBreakdownResult {
  final List<LoanLineItem> monthlyCashItems;
  final List<LoanLineItem> installmentCashItems;
  final List<LoanLineItem> monthlyMedicineItems;
  final List<LoanLineItem> installmentMedicineItems;
  final double monthlyCashTotal;
  final double installmentCashTotal;
  final double monthlyMedicineTotal;
  final double installmentMedicineTotal;
  final double totalDeduction;

  const LoanBreakdownResult({
    this.monthlyCashItems = const [],
    this.installmentCashItems = const [],
    this.monthlyMedicineItems = const [],
    this.installmentMedicineItems = const [],
    this.monthlyCashTotal = 0.0,
    this.installmentCashTotal = 0.0,
    this.monthlyMedicineTotal = 0.0,
    this.installmentMedicineTotal = 0.0,
    this.totalDeduction = 0.0,
  });

  double get creditMedicineTotal =>
      double.parse((monthlyMedicineTotal + installmentMedicineTotal).toStringAsFixed(2));

  double get cashLoanTotal =>
      double.parse((monthlyCashTotal + installmentCashTotal).toStringAsFixed(2));

  List<LoanLineItem> get creditMedicineItems => [
        ...monthlyMedicineItems,
        ...installmentMedicineItems,
      ];

  List<LoanLineItem> get allItems => [
        ...monthlyCashItems,
        ...installmentCashItems,
        ...monthlyMedicineItems,
        ...installmentMedicineItems,
      ];

  bool get isEmpty => allItems.isEmpty;
  bool get isNotEmpty => allItems.isNotEmpty;
}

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
  final double rejectedOvertimeHours;
  final double breakHours;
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
    this.rejectedOvertimeHours = 0.0,
    this.breakHours = 0.0,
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
  final double totalRejectedOvertimeHours;
  final double totalBreakHours;
  final double totalPayableHours;
  final double totalBaseEarnings;
  final double totalOvertimeEarnings;
  final double totalAllowances;
  final double dailyAttendanceAllowanceTotal;
  final double totalBonuses;
  final double totalPenalties;
  final double totalLatenessDeductions;
  final double totalAdminPenalties;
  final int totalAbsenceDays;
  final double totalAdvances;
  final LoanBreakdownResult loanBreakdown;
  final List<DeferredLoanItem> deferredLoans;
  final List<Map<String, dynamic>> lateIncidents;
  final List<Map<String, dynamic>> manualDeductions;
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
    this.totalRejectedOvertimeHours = 0.0,
    this.totalBreakHours = 0.0,
    required this.totalPayableHours,
    required this.totalBaseEarnings,
    required this.totalOvertimeEarnings,
    required this.totalAllowances,
    this.dailyAttendanceAllowanceTotal = 0.0,
    required this.totalBonuses,
    required this.totalPenalties,
    this.totalLatenessDeductions = 0.0,
    this.totalAdminPenalties = 0.0,
    this.totalAbsenceDays = 0,
    required this.totalAdvances,
    this.loanBreakdown = const LoanBreakdownResult(),
    this.deferredLoans = const [],
    this.lateIncidents = const [],
    this.manualDeductions = const [],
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

    final List<LoanLineItem> authMonthlyCash = [];
    final List<LoanLineItem> authInstCash = [];
    final List<LoanLineItem> authMonthlyMeds = [];
    final List<LoanLineItem> authInstMeds = [];
    double authMonthlyCashSum = 0.0;
    double authInstCashSum = 0.0;
    double authMonthlyMedsSum = 0.0;
    double authInstMedsSum = 0.0;

    final rawLoansBreakdown = summary['loansBreakdown'];
    if (rawLoansBreakdown is List) {
      for (final rawItem in rawLoansBreakdown) {
        if (rawItem is! Map) continue;
        final m = Map<String, dynamic>.from(rawItem);
        final ded = asDouble(m['deductedThisMonth']);
        if (ded <= 0) continue;
        final rawType = (m['type'] ?? '').toString().toLowerCase().trim();
        final rawLt = (m['loanType'] ?? '').toString().toLowerCase().trim();
        final isMeds = rawType == 'meds' ||
            rawType == 'credit_medicine' ||
            rawType == 'medication' ||
            rawLt == 'meds' ||
            rawLt == 'medicine';
        final monthsCount = asInt(
          m['installmentsCount'] ?? m['totalInstallments'] ?? m['monthsCount'],
          1,
        ).clamp(1, 120);
        final isInst = m['isInstallment'] == true ||
            rawLt == 'installment' ||
            rawLt == 'installments' ||
            monthsCount > 1;
        final instNum = asInt(
          m['currentInstallmentNumber'] ?? m['currentInstallmentNum'],
          1,
        ).clamp(1, monthsCount);
        final cat = isMeds
            ? (isInst ? 'installment_meds' : 'monthly_meds')
            : (isInst ? 'installment_cash' : 'monthly_cash');
        final totalAmt = asDouble(m['totalAmount'] ?? m['amount'], ded);
        final paidPrev = asDouble(m['previouslyPaid'] ?? m['paidAmount']);
        final remAfter = asDouble(
          m['remainingBalance'] ?? m['remainingAfterMonth'],
          (totalAmt - paidPrev - ded).clamp(0.0, totalAmt),
        );
        final instLabel = isInst ? 'قسط $instNum من $monthsCount' : 'سداد دورة واحدة';
        final reasonStr = (m['notes'] ?? m['reason'] ?? '').toString().trim();
        final typeLbl = (m['typeLabel'] ?? '').toString().trim();
        final line = LoanLineItem(
          id: (m['id'] ?? m['loanId'] ?? 'loan_${authMonthlyCash.length + authInstCash.length + authMonthlyMeds.length + authInstMeds.length}').toString(),
          category: cat,
          reason: reasonStr.isNotEmpty && reasonStr != '—'
              ? reasonStr
              : (isMeds
                  ? (isInst ? 'أدوية آجل مقسطة' : 'مشتريات أدوية بالآجل')
                  : (isInst ? 'سلفة مقسطة' : 'سلفة نقدية شهرية')),
          totalAmount: double.parse(totalAmt.toStringAsFixed(2)),
          paidAmount: double.parse(paidPrev.toStringAsFixed(2)),
          deductedThisMonth: double.parse(ded.toStringAsFixed(2)),
          remainingBalance: double.parse(remAfter.toStringAsFixed(2)),
          monthsCount: isInst ? monthsCount : 1,
          currentInstallmentNumber: instNum,
          installmentLabel: instLabel,
          typeLabel: typeLbl,
          date: (m['date'] ?? '').toString().split('T').first,
          startMonth: (m['dueMonth'] ?? m['startMonth'] ?? '').toString(),
          alreadySettled: m['alreadySettledInRecord'] == true,
        );
        if (cat == 'monthly_cash') {
          authMonthlyCash.add(line);
          authMonthlyCashSum += ded;
        } else if (cat == 'installment_cash') {
          authInstCash.add(line);
          authInstCashSum += ded;
        } else if (cat == 'monthly_meds') {
          authMonthlyMeds.add(line);
          authMonthlyMedsSum += ded;
        } else {
          authInstMeds.add(line);
          authInstMedsSum += ded;
        }
      }
    }

    final authLoanBreakdown = LoanBreakdownResult(
      monthlyCashItems: authMonthlyCash,
      installmentCashItems: authInstCash,
      monthlyMedicineItems: authMonthlyMeds,
      installmentMedicineItems: authInstMeds,
      monthlyCashTotal: double.parse(authMonthlyCashSum.toStringAsFixed(2)),
      installmentCashTotal: double.parse(authInstCashSum.toStringAsFixed(2)),
      monthlyMedicineTotal: double.parse(authMonthlyMedsSum.toStringAsFixed(2)),
      installmentMedicineTotal: double.parse(authInstMedsSum.toStringAsFixed(2)),
      totalDeduction: double.parse(
        (authMonthlyCashSum + authInstCashSum + authMonthlyMedsSum + authInstMedsSum)
            .toStringAsFixed(2),
      ),
    );

    final List<DeferredLoanItem> authDeferred = [];
    final rawDeferred = summary['deferredLoansBreakdown'];
    if (rawDeferred is List) {
      for (final d in rawDeferred) {
        if (d is! Map) continue;
        final m = Map<String, dynamic>.from(d);
        final rawType = (m['type'] ?? '').toString().toLowerCase();
        final isMeds = rawType == 'meds' || rawType == 'credit_medicine' || rawType == 'medication';
        final isInst = m['isInstallment'] == true;
        authDeferred.add(
          DeferredLoanItem(
            id: (m['id'] ?? '').toString(),
            loanId: (m['loanId'] ?? m['id'] ?? '').toString(),
            category: isMeds
                ? (isInst ? 'installment_meds' : 'monthly_meds')
                : (isInst ? 'installment_cash' : 'monthly_cash'),
            typeLabel: (m['typeLabel'] ?? 'سلفة مؤجلة').toString(),
            reason: (m['notes'] ?? m['reason'] ?? '—').toString(),
            totalAmount: asDouble(m['totalAmount']),
            remainingBalance: asDouble(m['remainingBalance']),
            currentInstallmentNumber: asInt(m['currentInstallmentNumber'], 1),
            monthsCount: asInt(m['installmentsCount'], 1),
            deferredFrom: (m['deferredFrom'] ?? '').toString(),
            deferredTo: (m['deferredTo'] ?? '').toString(),
            deferralReason: (m['deferralReason'] ?? '').toString(),
          ),
        );
      }
    }

    final List<Map<String, dynamic>> authLateIncidents = summary['lateIncidentsList'] is List
        ? (summary['lateIncidentsList'] as List)
            .whereType<Map>()
            .map((e) => Map<String, dynamic>.from(e))
            .toList()
        : const [];
    final List<Map<String, dynamic>> authManualDeds = summary['manualDeductionsList'] is List
        ? (summary['manualDeductionsList'] as List)
            .whereType<Map>()
            .map((e) => Map<String, dynamic>.from(e))
            .toList()
        : const [];
    final authLateSum = asDouble(summary['lateDeduction']);
    final authAdminSum = asDouble(summary['manualDeduction']) +
        asDouble(summary['absenceDeduction']) +
        asDouble(summary['unpaidLeaveDeduction']) +
        asDouble(summary['fixedHoursDeficitDeduction']);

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
      dailyAttendanceAllowanceTotal: asDouble(summary['dailyAllowanceTotal']),
      totalBonuses: bonuses,
      totalPenalties: nonLoanPenalties,
      totalLatenessDeductions: authLateSum,
      totalAdminPenalties: authAdminSum > 0 ? authAdminSum : (nonLoanPenalties - authLateSum).clamp(0.0, nonLoanPenalties),
      totalAbsenceDays: asInt(summary['absenceDaysCount']),
      totalAdvances: loanDed,
      loanBreakdown: authLoanBreakdown,
      deferredLoans: authDeferred,
      lateIncidents: authLateIncidents,
      manualDeductions: authManualDeds,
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
    String? targetMonth,
    Map<String, dynamic>? orgSettings,
    List<Map<String, dynamic>>? absenceRecords,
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
    double totalBreakHours = 0.0;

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

      final otStatus =
          (rawShift?['overtimeStatus']?.toString() ?? r.overtimeStatus)
              .toLowerCase();
      final isOtApproved = r.isApprovedOvertime ||
          rawShift?['isOvertimeApproved'] == true ||
          rawShift?['overtimeApproved'] == true ||
          otStatus == 'approved';
      final isOtRejected =
          rawShift?['overtimeRejected'] == true || otStatus == 'rejected';

      final schedHours = r.requiredHours > 0 ? r.requiredHours : 8.0;
      final regularH = r.regularHours > 0
          ? r.regularHours
          : (r.workedHours > schedHours ? schedHours : r.workedHours);
      final overtimeH = r.overtimeHours > 0
          ? r.overtimeHours
          : (r.workedHours > schedHours ? (r.workedHours - schedHours) : 0.0);

      // تقريب لأقرب منزلتين
      final regClean = double.parse(regularH.toStringAsFixed(2));
      final otClean = double.parse(overtimeH.toStringAsFixed(2));
      totalBreakHours += r.breakHours;

      rawShiftExtras[r.id] = {
        'regularHours': regClean,
        'overtimeHours': otClean,
        'isOvertimeApproved': isOtApproved,
        'isOvertimeRejected': isOtRejected,
        'approvedOvertimeHours': isOtApproved ? otClean : 0.0,
        'rejectedOvertimeHours': isOtRejected ? otClean : 0.0,
        'pendingOvertimeHours': (!isOtApproved && !isOtRejected) ? otClean : 0.0,
      };

      processedList.add(r);
      recordsByBranch[bId]!.add(r);
    }

    // 3. احتساب المجاميع لكل فرع
    final List<BranchRateResult> branchResults = [];
    double totalRegularHours = 0.0;
    double totalApprovedOvertimeHours = 0.0;
    double totalPendingOvertimeHours = 0.0;
    double totalRejectedOvertimeHours = 0.0;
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
      double bRejOtH = 0.0;
      double bBreakH = 0.0;

      for (final r in bRecords) {
        bWorkedH += r.workedHours;
        bBreakH += r.breakHours;
        final extra = rawShiftExtras[r.id] as Map<String, dynamic>?;
        if (extra != null) {
          bRegH += (extra['regularHours'] as double? ?? 0.0);
          if (fixedLogicType != 'fixed_full') {
            bApprOtH += (extra['approvedOvertimeHours'] as double? ?? 0.0);
            bPendOtH += (extra['pendingOvertimeHours'] as double? ?? 0.0);
            bRejOtH += (extra['rejectedOvertimeHours'] as double? ?? 0.0);
          }
        } else {
          bRegH += r.workedHours;
        }
      }

      bWorkedH = double.parse(bWorkedH.toStringAsFixed(2));
      bRegH = double.parse(bRegH.toStringAsFixed(2));
      bApprOtH = double.parse(bApprOtH.toStringAsFixed(2));
      bPendOtH = double.parse(bPendOtH.toStringAsFixed(2));
      bRejOtH = double.parse(bRejOtH.toStringAsFixed(2));
      bBreakH = double.parse(bBreakH.toStringAsFixed(2));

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
      totalRejectedOvertimeHours += bRejOtH;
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
          rejectedOvertimeHours: bRejOtH,
          breakHours: bBreakH,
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
    totalRejectedOvertimeHours =
        double.parse(totalRejectedOvertimeHours.toStringAsFixed(2));
    totalBreakHours = double.parse(totalBreakHours.toStringAsFixed(2));
    totalBaseEarnings = double.parse(totalBaseEarnings.toStringAsFixed(2));
    totalOvertimeEarnings =
        double.parse(totalOvertimeEarnings.toStringAsFixed(2));

    final totalPayableHours =
        double.parse((totalRegularHours + totalApprovedOvertimeHours).toStringAsFixed(2));

    // 4. البدلات والمكافآت (متضمنة بدل الحضور اليومي مضروباً في أيام الحضور + إزالة التكرار 1:1)
    final attendedUniqueDays = records.map((r) => r.date).toSet().length;
    final dailyAttendanceTotal = double.parse(
      (user.dailyAttendanceAllowance * attendedUniqueDays).toStringAsFixed(2),
    );
    final fixedAllowances =
        user.managementAllowance +
        user.transportAllowance +
        user.extraAllowance +
        user.fixedAllowances +
        dailyAttendanceTotal;

    final cleanAdjustments = adjustments != null
        ? deduplicateAdjustments(adjustments)
        : const <Map<String, dynamic>>[];

    double totalAdjustmentsBonus = 0.0;
    double totalAdjustmentsDeduction = 0.0;

    for (final adj in cleanAdjustments) {
      final amt = double.tryParse(adj['amount']?.toString() ?? '') ?? 0.0;
      final type = adj['type']?.toString().toLowerCase() ?? '';
      if (type == 'bonus' ||
          type == 'reward' ||
          type == 'allowance' ||
          type == 'incentive') {
        totalAdjustmentsBonus += amt;
      } else if (type == 'deduction' || type == 'penalty') {
        totalAdjustmentsDeduction += amt;
      }
    }

    final totalAllowances = double.parse(fixedAllowances.toStringAsFixed(2));
    final totalBonuses = double.parse(totalAdjustmentsBonus.toStringAsFixed(2));

    // 5. الخصومات والجزاءات (إزالة التكرار بين lateIncidents وreq_late_inc_* واستبعاد الـ Grace)
    final cleanPenalties = penalties != null
        ? deduplicateAndNormalizePenalties(penalties, financialOnly: true)
        : const <Map<String, dynamic>>[];

    double totalLateness = 0.0;
    double totalAdminPen = totalAdjustmentsDeduction;
    for (final p in cleanPenalties) {
      final amt = double.tryParse(
            p['penaltyAmount']?.toString() ??
                p['amount']?.toString() ??
                p['financialAmount']?.toString() ??
                '',
          ) ??
          0.0;
      final cat = p['categoryType']?.toString().toLowerCase() ?? '';
      final isLate = cat == 'lateness' ||
          p['lateMinutes'] != null ||
          p['deductionMinutes'] != null;
      if (isLate) {
        totalLateness += amt;
      } else {
        totalAdminPen += amt;
      }
    }
    final cleanLateness = double.parse(totalLateness.toStringAsFixed(2));
    final cleanAdminPen = double.parse(totalAdminPen.toStringAsFixed(2));
    final totalPenalties = double.parse((cleanLateness + cleanAdminPen).toStringAsFixed(2));

    // 6. تصنيف السلف الشهرية والمقسطة والأدوية الآجل عبر classifyLoans (بدون أي Fallback عشوائي)
    final resolvedMonth =
        targetMonth ?? PeriodCycleService.getActivePayrollMonth(orgSettings);
    final loanBreakdown = classifyLoans(
      loans: loans ?? const [],
      targetMonth: resolvedMonth,
      orgSettings: orgSettings,
    );
    final totalAdvances = double.parse(loanBreakdown.totalDeduction.toStringAsFixed(2));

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
      totalRejectedOvertimeHours: totalRejectedOvertimeHours,
      totalBreakHours: totalBreakHours,
      totalPayableHours: totalPayableHours,
      totalBaseEarnings: totalBaseEarnings,
      totalOvertimeEarnings: totalOvertimeEarnings,
      totalAllowances: totalAllowances,
      dailyAttendanceAllowanceTotal: dailyAttendanceTotal,
      totalBonuses: totalBonuses,
      totalPenalties: totalPenalties,
      totalLatenessDeductions: cleanLateness,
      totalAdminPenalties: cleanAdminPen,
      totalAbsenceDays: absenceRecords?.length ?? 0,
      totalAdvances: totalAdvances,
      loanBreakdown: loanBreakdown,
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

  /// 💳 تصنيف واحتساب استقطاعات السلف النقدية والمقسطة والأدوية الآجل بدقة loansEngine.js
  static LoanBreakdownResult classifyLoans({
    required List<Map<String, dynamic>> loans,
    required String targetMonth,
    Map<String, dynamic>? orgSettings,
  }) {
    final activeMonth = targetMonth.trim().isNotEmpty
        ? targetMonth.trim()
        : PeriodCycleService.getActivePayrollMonth(orgSettings);
    final List<LoanLineItem> monthlyCash = [];
    final List<LoanLineItem> installmentCash = [];
    final List<LoanLineItem> monthlyMeds = [];
    final List<LoanLineItem> installmentMeds = [];

    double monthlyCashSum = 0.0;
    double installmentCashSum = 0.0;
    double monthlyMedsSum = 0.0;
    double installmentMedsSum = 0.0;

    final seenIds = <String>{};
    for (final raw in loans) {
      final id = raw['id']?.toString() ?? 'loan_${raw.hashCode}';
      if (!seenIds.add(id)) continue;

      final status = raw['status']?.toString().toLowerCase() ?? 'approved';
      if (status == 'rejected' || status == 'cancelled') {
        continue;
      }

      final totalAmount = double.tryParse(
            raw['totalAmount']?.toString() ?? raw['amount']?.toString() ?? '0',
          ) ??
          0.0;
      if (totalAmount <= 0) continue;

      final List<Map<String, dynamic>> paymentsHistory = (raw['paymentsHistory'] is List)
          ? (raw['paymentsHistory'] as List)
              .whereType<Map>()
              .map((e) => Map<String, dynamic>.from(e))
              .toList()
          : const [];

      // التحقق مما إذا كان هناك استقطاع آلي مسجل لهذه الدورة تحديداً (مهم عند استعراض دورات سابقة مسددة!)
      Map<String, dynamic>? autoPayrollRecord;
      for (final p in paymentsHistory) {
        final pId = p['id']?.toString() ?? '';
        final pMonth = p['month']?.toString() ??
            (p['date'] != null
                ? PeriodCycleService.getPayrollMonthForDate(p['date'].toString(), orgSettings)
                : '');
        final isAuto = p['isAutoPayroll'] == true ||
            p['type']?.toString() == 'auto_payroll' ||
            pId.startsWith('pay_auto_');
        if (isAuto && pMonth == activeMonth) {
          autoPayrollRecord = p;
          break;
        }
      }

      // فحص التأجيل من هذه الدورة إلى دورة أخرى
      final List<Map<String, dynamic>> deferralsLog = (raw['deferralsLog'] is List)
          ? (raw['deferralsLog'] as List)
              .whereType<Map>()
              .map((e) => Map<String, dynamic>.from(e))
              .toList()
          : const [];
      final deferredOut = deferralsLog.any(
        (d) =>
            d['fromMonth']?.toString() == activeMonth &&
            (d['toMonth']?.toString().isNotEmpty ?? false) &&
            d['toMonth']?.toString() != activeMonth,
      );
      if (deferredOut && autoPayrollRecord == null) {
        continue;
      }

      final paidAmount = double.tryParse(raw['paidAmount']?.toString() ?? '0') ?? 0.0;
      final remaining = raw['remainingAmount'] != null
          ? (double.tryParse(raw['remainingAmount'].toString()) ?? (totalAmount - paidAmount))
          : (totalAmount - paidAmount);
      final clampedRemaining = remaining < 0 ? 0.0 : remaining;
      if (autoPayrollRecord == null &&
          (status == 'paid' || raw['isPaid'] == true || (clampedRemaining <= 0 && paidAmount > 0))) {
        continue;
      }

      final loanType = raw['loanType']?.toString().toLowerCase() ?? '';
      final rawType = (raw['type'] ?? raw['category'] ?? '').toString().toLowerCase();
      final isMeds = rawType == 'meds' ||
          rawType == 'credit_medicine' ||
          rawType == 'medicine' ||
          rawType == 'medication' ||
          loanType == 'medicine' ||
          loanType == 'meds' ||
          raw['isMedicine'] == true;

      final monthsCount = (int.tryParse(
                raw['monthsCount']?.toString() ??
                    raw['installmentsCount']?.toString() ??
                    '1',
              ) ??
              1)
          .clamp(1, 120);

      final monthlyDedInput = double.tryParse(
            raw['monthlyDeduction']?.toString() ??
                raw['installmentAmount']?.toString() ??
                raw['deductionAmount']?.toString() ??
                '0',
          ) ??
          0.0;

      final isInstallment = raw['isInstallment'] == true ||
          loanType == 'installment' ||
          loanType == 'installments' ||
          monthsCount > 1 ||
          (monthlyDedInput > 0 && monthlyDedInput < totalAmount);

      final installmentAmount = monthlyDedInput > 0
          ? monthlyDedInput
          : (isInstallment ? (totalAmount / monthsCount).ceilToDouble() : totalAmount);

      final dateStr = raw['date']?.toString() ?? raw['createdAt']?.toString() ?? '';
      final startMonth = (raw['dueMonth'] ?? raw['firstInstallmentMonth'] ?? raw['startMonth'])
              ?.toString()
              .trim() ??
          (dateStr.isNotEmpty
              ? PeriodCycleService.getPayrollMonthForDate(dateStr, orgSettings)
              : activeMonth);

      final diff = PeriodCycleService.getMonthDiff(startMonth, activeMonth);
      if (autoPayrollRecord == null) {
        if (diff < 0) continue;
        if (!isInstallment && diff != 0) continue;
        if (isInstallment && diff >= monthsCount) continue;
      }

      final double deductedThisMonth;
      final double prevPaid;
      if (autoPayrollRecord != null) {
        deductedThisMonth = double.tryParse(autoPayrollRecord['amount']?.toString() ?? '0') ?? 0.0;
        prevPaid = paymentsHistory
            .where((p) => p != autoPayrollRecord)
            .where((p) {
              final pm = p['month']?.toString() ??
                  (p['date'] != null
                      ? PeriodCycleService.getPayrollMonthForDate(p['date'].toString(), orgSettings)
                      : '');
              return pm.isNotEmpty && PeriodCycleService.getMonthDiff(pm, activeMonth) > 0;
            })
            .fold<double>(0.0, (s, p) => s + (double.tryParse(p['amount']?.toString() ?? '0') ?? 0.0));
      } else {
        final effectiveRemaining = clampedRemaining > 0 ? clampedRemaining : totalAmount;
        deductedThisMonth = isInstallment
            ? (installmentAmount < effectiveRemaining ? installmentAmount : effectiveRemaining)
            : effectiveRemaining;
        prevPaid = paidAmount;
      }

      if (deductedThisMonth <= 0) continue;

      final instNum = isInstallment ? (diff + 1).clamp(1, monthsCount) : 1;
      final label = isInstallment ? 'قسط $instNum من $monthsCount' : 'سداد دورة واحدة';
      final reason = (raw['reason'] ?? raw['description'] ?? raw['notes'] ?? '')
          .toString()
          .trim();

      final category = isMeds
          ? (isInstallment ? 'installment_meds' : 'monthly_meds')
          : (isInstallment ? 'installment_cash' : 'monthly_cash');

      final remAfter = (totalAmount - prevPaid - deductedThisMonth).clamp(0.0, totalAmount);

      final line = LoanLineItem(
        id: id,
        category: category,
        reason: reason.isNotEmpty
            ? reason
            : (isMeds ? 'أدوية آجل معتمدة' : (isInstallment ? 'سلفة مقسطة' : 'سلفة شهرية')),
        totalAmount: double.parse(totalAmount.toStringAsFixed(2)),
        paidAmount: double.parse(prevPaid.toStringAsFixed(2)),
        deductedThisMonth: double.parse(deductedThisMonth.toStringAsFixed(2)),
        remainingBalance: double.parse(remAfter.toStringAsFixed(2)),
        monthsCount: isInstallment ? monthsCount : 1,
        currentInstallmentNumber: instNum,
        installmentLabel: label,
        typeLabel: raw['typeLabel']?.toString() ?? '',
        date: dateStr.split('T').first,
        startMonth: startMonth,
        alreadySettled: autoPayrollRecord != null,
      );

      if (category == 'monthly_cash') {
        monthlyCash.add(line);
        monthlyCashSum += line.deductedThisMonth;
      } else if (category == 'installment_cash') {
        installmentCash.add(line);
        installmentCashSum += line.deductedThisMonth;
      } else if (category == 'monthly_meds') {
        monthlyMeds.add(line);
        monthlyMedsSum += line.deductedThisMonth;
      } else {
        installmentMeds.add(line);
        installmentMedsSum += line.deductedThisMonth;
      }
    }

    final totalDeduction = double.parse(
      (monthlyCashSum + installmentCashSum + monthlyMedsSum + installmentMedsSum)
          .toStringAsFixed(2),
    );

    return LoanBreakdownResult(
      monthlyCashItems: monthlyCash,
      installmentCashItems: installmentCash,
      monthlyMedicineItems: monthlyMeds,
      installmentMedicineItems: installmentMeds,
      monthlyCashTotal: double.parse(monthlyCashSum.toStringAsFixed(2)),
      installmentCashTotal: double.parse(installmentCashSum.toStringAsFixed(2)),
      monthlyMedicineTotal: double.parse(monthlyMedsSum.toStringAsFixed(2)),
      installmentMedicineTotal: double.parse(installmentMedsSum.toStringAsFixed(2)),
      totalDeduction: totalDeduction,
    );
  }

  /// 📅 بناء جدول الأقساط والمديونيات المستقبلية للـ 6 أشهر القادمة بعد الدورة الحالية
  static List<FutureLoanScheduleMonth> buildFutureLoanSchedule({
    required List<Map<String, dynamic>> loans,
    required String fromMonth,
    Map<String, dynamic>? orgSettings,
    int horizonMonths = 6,
  }) {
    if (loans.isEmpty || fromMonth.trim().length < 7) return const [];
    final parts = fromMonth.trim().substring(0, 7).split('-');
    final baseY = int.tryParse(parts[0]) ?? DateTime.now().year;
    final baseM = int.tryParse(parts[1]) ?? DateTime.now().month;

    final List<FutureLoanScheduleMonth> result = [];
    for (int offset = 1; offset <= horizonMonths; offset++) {
      final totalMonths = baseY * 12 + (baseM - 1) + offset;
      final y = totalMonths ~/ 12;
      final m = (totalMonths % 12) + 1;
      final monthStr = '$y-${m.toString().padLeft(2, '0')}';

      final breakdown = classifyLoans(
        loans: loans,
        targetMonth: monthStr,
        orgSettings: orgSettings,
      );
      if (breakdown.totalDeduction > 0 && breakdown.allItems.isNotEmpty) {
        result.add(
          FutureLoanScheduleMonth(
            month: monthStr,
            monthlyCashTotal: breakdown.monthlyCashTotal,
            installmentCashTotal: breakdown.installmentCashTotal,
            creditMedicineTotal: breakdown.creditMedicineTotal,
            totalAmount: breakdown.totalDeduction,
            items: breakdown.allItems,
          ),
        );
      }
    }
    return result;
  }

  /// إزالة التكرار بالكامل بين جدول التسويات (adjustments) وطلبات المكافآت/الخصومات المعتمدة (requests) 1:1 مع الويب
  static List<Map<String, dynamic>> deduplicateAdjustments(
    List<dynamic> rawAdjustments, {
    List<dynamic>? extraRequests,
  }) {
    final result = <Map<String, dynamic>>[];
    final seenIds = <String>{};
    final seenFingerprints = <String>{};

    bool isDisallowedStatus(dynamic st) {
      final s = st?.toString().trim().toLowerCase() ?? '';
      return s == 'rejected' ||
          s == 'cancelled' ||
          s == 'canceled' ||
          s == 'objected' ||
          s == 'pending' ||
          s == 'declined';
    }

    String buildFp(Map<String, dynamic> item) {
      final type = item['type']?.toString().toLowerCase() ?? '';
      final subType = item['subType']?.toString().toLowerCase() ?? '';
      final isBonus = type == 'bonus' ||
          subType == 'bonus' ||
          type == 'reward' ||
          type == 'allowance' ||
          type == 'incentive';
      final cat = isBonus ? 'bonus' : 'deduction';
      final dateStr = (item['date'] ??
              item['createdAt'] ??
              item['timestamp'] ??
              item['month'] ??
              '')
          .toString()
          .split('T')
          .first
          .trim();
      final amt = double.tryParse(item['amount']?.toString() ?? '0') ?? 0.0;
      final cents = (amt * 100).round();
      final reasonRaw = (item['reason'] ??
              item['title'] ??
              item['description'] ??
              item['notes'] ??
              '')
          .toString()
          .trim()
          .toLowerCase()
          .replaceAll(RegExp(r'\s+'), ' ');
      return '${cat}_${dateStr}_${cents}_$reasonRaw';
    }

    void registerKeys(Map<String, dynamic> item) {
      final rawId = item['id']?.toString().trim() ?? '';
      final reqId = item['requestId']?.toString().trim() ?? '';
      final adjId = item['adjustmentId']?.toString().trim() ?? '';
      for (final candidate in [rawId, reqId, adjId]) {
        if (candidate.isEmpty) continue;
        seenIds.add(candidate);
        seenIds.add('adj_$candidate');
        seenIds.add('adj_bonus_$candidate');
        if (candidate.startsWith('adj_bonus_')) {
          seenIds.add(candidate.substring('adj_bonus_'.length));
        } else if (candidate.startsWith('adj_')) {
          seenIds.add(candidate.substring('adj_'.length));
        }
      }
      seenFingerprints.add(buildFp(item));
    }

    bool alreadySeen(Map<String, dynamic> item, {required bool checkFingerprint}) {
      final rawId = item['id']?.toString().trim() ?? '';
      final reqId = item['requestId']?.toString().trim() ?? '';
      final adjId = item['adjustmentId']?.toString().trim() ?? '';
      for (final candidate in [rawId, reqId, adjId]) {
        if (candidate.isEmpty) continue;
        if (seenIds.contains(candidate) ||
            seenIds.contains('adj_$candidate') ||
            seenIds.contains('adj_bonus_$candidate')) {
          return true;
        }
        if (candidate.startsWith('adj_bonus_') &&
            seenIds.contains(candidate.substring('adj_bonus_'.length))) {
          return true;
        }
        if (candidate.startsWith('adj_') &&
            seenIds.contains(candidate.substring('adj_'.length))) {
          return true;
        }
      }
      if (checkFingerprint && seenFingerprints.contains(buildFp(item))) {
        return true;
      }
      return false;
    }

    for (final raw in rawAdjustments) {
      if (raw == null || raw is! Map) continue;
      final item = Map<String, dynamic>.from(raw);
      if (isDisallowedStatus(item['status'])) continue;
      if (alreadySeen(item, checkFingerprint: true)) continue;
      registerKeys(item);
      result.add(item);
    }

    if (extraRequests != null) {
      for (final raw in extraRequests) {
        if (raw == null || raw is! Map) continue;
        final item = Map<String, dynamic>.from(raw);
        final statusStr = item['status']?.toString().trim().toLowerCase() ?? '';
        if (statusStr.isNotEmpty && statusStr != 'approved') continue;
        if (alreadySeen(item, checkFingerprint: true)) continue;
        registerKeys(item);
        result.add(item);
      }
    }

    return result;
  }

  /// توحيد وإزالة التكرار من وقائع التأخير والجزاءات وإسقاط السجلات المعفاة أو الصفرية (Grace) عند المطابقة المالية
  /// وعند [includeGraceAndWaived] = true يتم الإبقاء على حالات السماح الآلي والإعفاء الإداري لعرضها للموظف بأثر مالي صفري
  static List<Map<String, dynamic>> deduplicateAndNormalizePenalties(
    List<dynamic> rawPenalties, {
    bool financialOnly = false,
    bool includeGraceAndWaived = false,
  }) {
    final normalized = <Map<String, dynamic>>[];
    final indexByKey = <String, int>{};

    bool isWaivedIncident(Map<String, dynamic> p) {
      final st = p['status']?.toString().trim().toLowerCase() ?? '';
      if (st == 'cancelled' ||
          st == 'canceled' ||
          st == 'waived' ||
          st == 'objected' ||
          st == 'exempted' ||
          st == 'permission_exempt' ||
          st == 'approved_permission_exempt' ||
          st == 'excused') {
        return true;
      }
      if (p['isCancelled'] == true ||
          p['isExempted'] == true ||
          p['waived'] == true ||
          p['latePenaltyWaived'] == true ||
          p['latePenaltyExempt'] == true ||
          p['isObjected'] == true ||
          p['hasPermission'] == true) {
        return true;
      }
      return false;
    }

    bool isInactiveIncident(Map<String, dynamic> p) {
      final st = p['status']?.toString().trim().toLowerCase() ?? '';
      if (st == 'rejected') return true;
      return isWaivedIncident(p);
    }

    String stripIncPrefixes(String rawId) {
      var id = rawId.trim();
      for (final pfx in ['req_late_inc_', 'req_late_', 'late_inc_', 'pen_']) {
        if (id.startsWith(pfx)) {
          id = id.substring(pfx.length);
          break;
        }
      }
      return id;
    }

    double parseAmt(Map<String, dynamic> p) {
      return double.tryParse(
            p['penaltyAmount']?.toString() ??
                p['amount']?.toString() ??
                p['financialAmount']?.toString() ??
                '0',
          ) ??
          0.0;
    }

    double parseDedMins(Map<String, dynamic> p) {
      return double.tryParse(p['deductionMinutes']?.toString() ?? '0') ?? 0.0;
    }

    int parseOcc(Map<String, dynamic> p) {
      final raw = p['occurrenceNumber'] ?? p['occurrence'] ?? p['tierIndex'];
      final parsed = int.tryParse(raw?.toString() ?? '');
      if (parsed != null && parsed > 0) return parsed;
      final rule = p['ruleTitle']?.toString() ?? p['title']?.toString() ?? '';
      final match = RegExp(r'المرة\s*(\d+)').firstMatch(rule);
      if (match != null) {
        return int.tryParse(match.group(1) ?? '') ?? 1;
      }
      return 1;
    }

    List<String> keysFor(Map<String, dynamic> p, bool isLateness) {
      final keys = <String>[];
      for (final rawCandidate in [
        p['id'],
        p['incidentId'],
        p['requestId'],
        p['shiftId'],
      ]) {
        final s = rawCandidate?.toString().trim() ?? '';
        if (s.isEmpty) continue;
        keys.add('id:$s');
        final stripped = stripIncPrefixes(s);
        if (stripped.isNotEmpty) {
          keys.add('canon:$stripped');
        }
      }
      final dateStr = (p['date'] ?? p['createdAt'] ?? p['timestamp'] ?? '')
          .toString()
          .split('T')
          .first
          .trim();
      final amtCents = (parseAmt(p) * 100).round();
      if (isLateness && dateStr.isNotEmpty) {
        final lateMins = (double.tryParse(
                  (p['lateMinutes'] ?? p['delayMinutes'] ?? '0').toString(),
                ) ??
                0)
            .round();
        keys.add('late:${dateStr}_${lateMins}_$amtCents');
        if (p['shiftId'] != null && p['shiftId'].toString().trim().isNotEmpty) {
          keys.add('shift:${p['shiftId'].toString().trim()}_$dateStr');
        }
      }
      return keys;
    }

    for (final raw in rawPenalties) {
      if (raw == null || raw is! Map) continue;
      final entry = Map<String, dynamic>.from(raw);
      final bool waivedHit = isWaivedIncident(entry);
      final String stLower = entry['status']?.toString().trim().toLowerCase() ?? '';
      if (stLower == 'rejected') continue;
      if (waivedHit && (!includeGraceAndWaived || financialOnly)) continue;

      final cat = entry['categoryType']?.toString().toLowerCase() ?? '';
      final type = entry['type']?.toString().toLowerCase() ?? '';
      final subType = entry['subType']?.toString().toLowerCase() ?? '';
      final idStr = entry['id']?.toString() ?? '';
      final isLateness = cat == 'lateness' ||
          type == 'lateness' ||
          subType == 'lateness' ||
          idStr.startsWith('req_late_') ||
          idStr.startsWith('late_inc_') ||
          entry['lateMinutes'] != null ||
          entry['delayMinutes'] != null ||
          entry['deductionMinutes'] != null;

      final amt = parseAmt(entry);
      final dedMins = parseDedMins(entry);
      final days = double.tryParse(
            entry['deductionDays']?.toString() ?? entry['days']?.toString() ?? '0',
          ) ??
          0.0;
      final actionType = entry['actionType']?.toString().toLowerCase() ?? '';
      final bool isGraceHit = isLateness &&
          !waivedHit &&
          (actionType == 'grace' || (amt <= 0 && dedMins <= 0 && days <= 0));

      if (financialOnly && isLateness && amt <= 0 && dedMins <= 0 && days <= 0) {
        continue;
      }
      if (financialOnly && !isLateness && amt <= 0 && days <= 0) {
        continue;
      }
      if (isGraceHit && (!includeGraceAndWaived || financialOnly)) {
        continue;
      }
      if (waivedHit) {
        entry['isWaived'] = true;
        entry['financialAmount'] = 0.0;
        entry['penaltyAmount'] = 0.0;
        entry['amount'] = 0.0;
        entry['deductionMinutes'] = 0;
        entry['deductionDays'] = 0;
      }
      if (isGraceHit) {
        entry['isGraceAllowed'] = true;
        entry['financialAmount'] = 0.0;
        entry['penaltyAmount'] = 0.0;
        entry['amount'] = 0.0;
      }

      final occ = parseOcc(entry);
      entry['occurrenceNumber'] ??= occ;
      entry['occurrence'] ??= occ;
      entry['categoryType'] = isLateness ? 'lateness' : (cat.isNotEmpty ? cat : 'admin');
      if (isLateness) {
        final lateM = (double.tryParse(
                  (entry['lateMinutes'] ?? entry['delayMinutes'] ?? '0').toString(),
                ) ??
                0)
            .round();
        final tierName = entry['tierName']?.toString().trim() ??
            entry['tierLabel']?.toString().trim() ??
            '';
        final existingRule = entry['ruleTitle']?.toString().trim() ?? '';
        if (existingRule.isEmpty ||
            existingRule.startsWith('تأخير عن الشيفت')) {
          if (tierName.isNotEmpty) {
            entry['ruleTitle'] =
                'جزاء تأخير: $tierName ($lateM دقيقة - المرة $occ)';
          } else {
            entry['ruleTitle'] =
                'جزاء تأخير ($lateM دقيقة - المرة $occ)';
          }
        }
        entry['actionTitle'] ??= entry['actionLabel']?.toString().trim().isNotEmpty == true
            ? entry['actionLabel']
            : (dedMins > 0
                ? 'خصم ${dedMins.round()} دقيقة (${amt.toStringAsFixed(2)} ج.م)'
                : '${amt.toStringAsFixed(2)} ج.م');
      }

      final keys = keysFor(entry, isLateness);
      int? matchIdx;
      for (final k in keys) {
        if (indexByKey.containsKey(k)) {
          matchIdx = indexByKey[k];
          break;
        }
      }

      if (matchIdx != null) {
        final prev = normalized[matchIdx];
        final merged = Map<String, dynamic>.from(prev);
        for (final kv in entry.entries) {
          final existing = merged[kv.key];
          final existingStr = existing?.toString().trim() ?? '';
          final newStr = kv.value?.toString().trim() ?? '';
          if (existing == null || existingStr.isEmpty) {
            merged[kv.key] = kv.value;
          } else if (kv.key == 'ruleTitle' &&
              existingStr.startsWith('تأخير عن الشيفت') &&
              newStr.isNotEmpty &&
              !newStr.startsWith('تأخير عن الشيفت')) {
            merged['ruleTitle'] = kv.value;
          } else if (kv.key == 'occurrenceNumber' &&
              (int.tryParse(existingStr) ?? 1) <= 1 &&
              (int.tryParse(newStr) ?? 1) > 1) {
            merged['occurrenceNumber'] = kv.value;
            merged['occurrence'] = kv.value;
          }
        }
        normalized[matchIdx] = merged;
        for (final k in keys) {
          indexByKey[k] = matchIdx;
        }
      } else {
        final idx = normalized.length;
        normalized.add(entry);
        for (final k in keys) {
          indexByKey[k] = idx;
        }
      }
    }

    return normalized;
  }
}

