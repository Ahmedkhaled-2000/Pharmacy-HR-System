import 'package:flutter_test/flutter_test.dart';
import 'package:pharma_employee_app/core/services/payroll_calculation_service.dart';
import 'package:pharma_employee_app/data/models/salary_slip_model.dart';
import 'package:pharma_employee_app/data/models/user_model.dart';
import 'package:pharma_employee_app/data/repositories/employee_repository.dart';

void main() {
  group('Task 8: Fixed-Salary Mobile Models, Service & Snapshot Parsing', () {
    test('UserModel.fromMap bypasses <150 / 150..2000 numeric heuristic when wageMode is fixed_salary', () {
      final fixedUserLow = UserModel.fromMap({
        'id': 'emp_f1',
        'code': '101',
        'name': 'أحمد منصور',
        'wageMode': 'fixed_salary',
        'salary': 1800,
        'workHoursPerDay': 8,
        'workDaysPerMonth': 26,
        'fixedSalaryConfig': {
          'monthlyBaseSalary': 1800,
          'logicType': 'fixed_full',
          'workHoursPerDay': 8,
          'workDaysPerMonth': 26,
          'breakHoursPerDay': 1,
        },
        'wageHistory': [
          {
            'effectiveFromCycle': '2026-12',
            'wageMode': 'fixed_salary',
            'salary': 1800,
          },
        ],
        'branchesDetails': [
          {
            'branchId': 'br_1',
            'branchName': 'الفرع الرئيسي',
            'wageMode': 'fixed_salary',
            'salary': 1800,
            'workHoursPerDay': 8,
            'workDaysPerMonth': 26,
          },
        ],
      });

      expect(fixedUserLow.wageMode, equals('fixed_salary'));
      expect(fixedUserLow.monthlySalary, equals(1800.0));
      expect(fixedUserLow.effectiveBaseMonthlySalary, equals(1800.0));
      expect(fixedUserLow.totalPackageSalary, equals(1800.0));
      expect(fixedUserLow.fixedSalaryConfig?['logicType'], equals('fixed_full'));
      expect(fixedUserLow.wageHistory.length, equals(1));
      expect(fixedUserLow.branchesDetails.first['wageMode'], equals('fixed_salary'));

      // Monthly hourly heuristic still works unchanged!
      final monthlyHourlyUser = UserModel.fromMap({
        'id': 'emp_m1',
        'code': '202',
        'name': 'كريم عادل',
        'wageMode': 'monthly_hourly',
        'salary': 650,
        'workHoursPerDay': 8,
      });

      expect(monthlyHourlyUser.wageMode, equals('monthly_hourly'));
      expect(monthlyHourlyUser.monthlySalary, equals(5200.0));
    });

    test('PayrollCalculationService.calculateRatesAndSalaries computes gross hourlyRate without break subtraction for fixed_salary', () {
      final fixedRates = PayrollCalculationService.calculateRatesAndSalaries(
        salaryInput: 5200,
        workHoursPerDay: 8,
        workDaysPerMonth: 26,
        breakHours: 1,
        wageMode: 'fixed_salary',
      );

      expect(fixedRates['monthlySalary'], equals(5200.0));
      expect(fixedRates['dailyRate'], equals(200.0));
      // Gross: 200 / 8 = 25.0 (NOT 200 / 7 = 28.57)
      expect(fixedRates['hourlyRate'], equals(25.0));

      // monthly_hourly still subtracts breakHours (200 / 7 = 28.57)
      final hourlyRates = PayrollCalculationService.calculateRatesAndSalaries(
        salaryInput: 5200,
        workHoursPerDay: 8,
        workDaysPerMonth: 26,
        breakHours: 1,
        wageMode: 'monthly_hourly',
      );

      expect(hourlyRates['monthlySalary'], equals(5200.0));
      expect(hourlyRates['dailyRate'], equals(200.0));
      expect(hourlyRates['hourlyRate'], equals(28.57));
    });

    test('PayrollCalculationService.fromAuthoritativeSummary and SalarySlipModel preserve fixed-salary breakdown & deficitMessage', () {
      final user = UserModel.fromMap({
        'id': 'emp_l2',
        'code': '201',
        'name': 'سارة علي',
        'branchId': 'br_main',
        'branchName': 'الفرع الرئيسي',
        'wageMode': 'fixed_salary',
        'salary': 3600,
        'fixedSalaryConfig': {
          'monthlyBaseSalary': 3600,
          'logicType': 'fixed_punch_day',
          'workHoursPerDay': 8,
          'workDaysPerMonth': 26,
          'breakHoursPerDay': 1,
        },
      });

      final summary = <String, dynamic>{
        'month': '2026-12',
        'wageMode': 'fixed_salary',
        'fixedLogicType': 'fixed_punch_day',
        'monthlySalary': 3600.0,
        'dailyRate': 138.46,
        'hourlyRate': 17.31,
        'accomplishedWorkDaysCount': 25,
        'completedCycle': true,
        'actualWorkedHours': 185.0,
        'regularHours': 185.0,
        'approvedOvertimeHours': 2.0,
        'pendingOvertimeHours': 0.0,
        'baseEarnings': 3600.0,
        'overtimeEarnings': 34.62,
        'totalAllowances': 200.0,
        'totalBonus': 100.0,
        'totalDeduction': 238.46,
        'loanDeduction': 100.0,
        'manualDeduction': 0.0,
        'unpaidLeaveDeduction': 0.0,
        'absenceDeduction': 0.0,
        'fixedHoursDeficitDeduction': 138.46,
        'fixedStrictTimeDeduction': 0.0,
        'tieredLateDeduction': 0.0,
        'hoursDeficitDaysCount': 1,
        'deficitMessage': 'لم يتم قضاء عدد الساعات المعتمدة لك',
        'netSalary': 3696.16,
        'perBranch': {
          'br_main': {
            'wageMode': 'fixed_salary',
            'fixedLogicType': 'fixed_punch_day',
            'monthlySalary': 3600.0,
            'dailyRate': 138.46,
            'hourlyRate': 17.31,
            'actualWorkedHours': 185.0,
            'hours': 185.0,
            'approvedOtHours': 2.0,
            'pendingOtHours': 0.0,
            'baseEarnings': 3600.0,
            'otEarnings': 34.62,
          },
        },
      };

      final calc = PayrollCalculationService.fromAuthoritativeSummary(summary, user);
      expect(calc.wageMode, equals('fixed_salary'));
      expect(calc.fixedLogicType, equals('fixed_punch_day'));
      expect(calc.dailyRate, equals(138.46));
      expect(calc.accomplishedWorkDaysCount, equals(25));
      expect(calc.fixedHoursDeficitDeduction, equals(138.46));
      expect(calc.hoursDeficitDaysCount, equals(1));
      expect(calc.deficitMessage, equals('لم يتم قضاء عدد الساعات المعتمدة لك'));
      expect(calc.totalBaseEarnings, equals(3600.0));
      expect(calc.totalOvertimeEarnings, equals(34.62));
      expect(calc.netSalary, equals(3696.16));
      expect(calc.branchRates.length, equals(1));
      expect(calc.branchRates.first.hourlyRate, equals(17.31));

      final slip = SalarySlipModel(
        id: 'sal-2026-12',
        employeeId: user.id,
        month: '2026-12',
        baseSalary: calc.totalBaseEarnings,
        hourlyRate: 17.31,
        workedHours: calc.totalPayableHours,
        targetHours: 208.0,
        netSalary: calc.netSalary,
        wageMode: calc.wageMode,
        fixedLogicType: calc.fixedLogicType,
        dailyRate: calc.dailyRate,
        fixedHoursDeficitDeduction: calc.fixedHoursDeficitDeduction,
        hoursDeficitDaysCount: calc.hoursDeficitDaysCount,
        deficitMessage: calc.deficitMessage,
        accomplishedWorkDaysCount: calc.accomplishedWorkDaysCount,
      );

      final roundtrip = SalarySlipModel.fromJson(slip.toJson());
      expect(roundtrip.wageMode, equals('fixed_salary'));
      expect(roundtrip.fixedLogicType, equals('fixed_punch_day'));
      expect(roundtrip.dailyRate, equals(138.46));
      expect(roundtrip.fixedHoursDeficitDeduction, equals(138.46));
      expect(roundtrip.hoursDeficitDaysCount, equals(1));
      expect(roundtrip.deficitMessage, equals('لم يتم قضاء عدد الساعات المعتمدة لك'));
      expect(roundtrip.accomplishedWorkDaysCount, equals(25));
    });

    test('EmployeeRepository.parseSnapshotForTest parses authoritativePayrollSummary & authoritativeTimeline', () {
      final snap = EmployeeRepository.parseSnapshotForTest(
        employeeCode: '101',
        val: {
          'user': {
            'id': 'emp_l1',
            'code': '101',
            'name': 'أحمد منصور',
            'branchId': 'br_1',
            'wageMode': 'fixed_salary',
            'salary': 1800,
            'fixedSalaryConfig': {
              'monthlyBaseSalary': 1800,
              'logicType': 'fixed_full',
              'workHoursPerDay': 8,
              'workDaysPerMonth': 26,
            },
          },
          'branches': [
            {'id': 'br_1', 'name': 'الفرع الرئيسي'},
          ],
          'authoritativePayrollMonth': '2026-12',
          'authoritativePayrollSummary': {
            'month': '2026-12',
            'wageMode': 'fixed_salary',
            'fixedLogicType': 'fixed_full',
            'netSalary': 1800.0,
          },
          'authoritativeTimeline': {
            'rows': [
              {'date': '2026-12-01', 'type': 'full_salary_day'},
            ],
          },
        },
      );

      expect(snap.user.wageMode, equals('fixed_salary'));
      expect(snap.user.monthlySalary, equals(1800.0));
      expect(snap.authoritativePayrollMonth, equals('2026-12'));
      expect(snap.authoritativePayrollSummary?['netSalary'], equals(1800.0));
      expect(snap.authoritativeTimeline?['rows'], isA<List>());
    });
  });
}
