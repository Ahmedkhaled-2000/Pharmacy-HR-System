import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:pharma_employee_app/core/services/attendance_pdf_service.dart';
import 'package:pharma_employee_app/core/services/payroll_calculation_service.dart';
import 'package:pharma_employee_app/data/models/attendance_model.dart';
import 'package:pharma_employee_app/data/models/branch_model.dart';
import 'package:pharma_employee_app/data/models/salary_slip_model.dart';
import 'package:pharma_employee_app/data/models/user_model.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  const testUser = UserModel(
    id: 'emp_102',
    code: '102',
    name: 'صبري إبراهيم خليل',
    jobTitle: 'مساعد صيدلي',
    branchId: 'b_1',
    branchName: 'صيدلية سعيد بكري - قناة السويس',
    isMultiBranch: true,
    branches: [
      BranchModel(
        id: 'b_1',
        name: 'صيدلية سعيد بكري - قناة السويس',
        code: 'B1',
      ),
    ],
    monthlySalary: 7000.0,
    managementAllowance: 300.0,
    transportAllowance: 200.0,
    dailyAttendanceAllowance: 20.0,
  );

  group('Task 4: Full Payroll Classification & Official Portrait A4 PDF Parity', () {
    test('PayrollCalculationService.classifyLoans handles monthly, installment, and credit medicine loans accurately', () {
      final loans = <Map<String, dynamic>>[
        {
          'id': 'loan_monthly_1',
          'type': 'loan',
          'amount': 400.0,
          'monthsCount': 1,
          'startMonth': '2026-12',
          'status': 'approved',
          'reason': 'سلفة شهرية نقدية',
        },
        {
          'id': 'loan_inst_1',
          'type': 'loan',
          'loanType': 'installment',
          'amount': 1500.0,
          'monthsCount': 3,
          'monthlyDeduction': 500.0,
          'paidAmount': 500.0,
          'startMonth': '2026-11',
          'status': 'partial',
          'reason': 'سلفة مقسطة',
        },
        {
          'id': 'meds_1',
          'type': 'credit_medicine',
          'amount': 250.0,
          'monthsCount': 1,
          'startMonth': '2026-12',
          'status': 'approved',
          'reason': 'أدوية آجل من الصيدلية',
        },
        {
          'id': 'loan_expired_monthly',
          'type': 'loan',
          'amount': 300.0,
          'monthsCount': 1,
          'startMonth': '2026-10',
          'status': 'approved',
        },
      ];

      final breakdown = PayrollCalculationService.classifyLoans(
        loans: loans,
        targetMonth: '2026-12',
      );

      expect(breakdown.monthlyCashTotal, equals(400.0));
      expect(breakdown.installmentCashTotal, equals(500.0));
      expect(breakdown.creditMedicineTotal, equals(250.0));
      expect(breakdown.totalDeduction, equals(1150.0));
      expect(breakdown.installmentCashItems.first.installmentLabel, contains('2'));
      expect(breakdown.installmentCashItems.first.installmentLabel, contains('3'));
    });

    test('PayrollCalculationService.computePayroll aggregates overtime states, late incidents, absences, and loan totals', () {
      final records = <AttendanceRecord>[
        AttendanceRecord(
          id: 's1',
          employeeId: 'emp_102',
          date: '2026-11-25',
          checkIn: '08:00',
          checkOut: '17:00',
          branchId: 'b_1',
          branchName: 'صيدلية سعيد بكري - قناة السويس',
          workedHours: 9.0,
          requiredHours: 8.0,
          regularHours: 8.0,
          overtimeHours: 1.0,
          isOvertimeApproved: true,
          overtimeStatus: 'approved',
          delayMinutes: 0,
          overtimeMinutes: 60,
          status: AttendanceStatus.present,
        ),
        AttendanceRecord(
          id: 's2',
          employeeId: 'emp_102',
          date: '2026-11-26',
          checkIn: '08:00',
          checkOut: '17:30',
          branchId: 'b_1',
          branchName: 'صيدلية سعيد بكري - قناة السويس',
          workedHours: 9.5,
          requiredHours: 8.0,
          regularHours: 8.0,
          overtimeHours: 1.5,
          overtimeStatus: 'pending',
          delayMinutes: 0,
          overtimeMinutes: 90,
          status: AttendanceStatus.present,
        ),
        AttendanceRecord(
          id: 's3',
          employeeId: 'emp_102',
          date: '2026-11-27',
          checkIn: '08:00',
          checkOut: '16:45',
          branchId: 'b_1',
          branchName: 'صيدلية سعيد بكري - قناة السويس',
          workedHours: 8.75,
          requiredHours: 8.0,
          regularHours: 8.0,
          overtimeHours: 0.75,
          overtimeStatus: 'rejected',
          delayMinutes: 25,
          overtimeMinutes: 45,
          status: AttendanceStatus.late,
        ),
      ];

      final penalties = <Map<String, dynamic>>[
        {
          'id': 'late_1',
          'categoryType': 'lateness',
          'date': '2026-11-27',
          'lateMinutes': 25,
          'deductionMinutes': 30,
          'penaltyAmount': 16.83,
        },
        {
          'id': 'pen_1',
          'categoryType': 'admin',
          'date': '2026-11-28',
          'penaltyAmount': 50.0,
          'reason': 'مخالفة إدارية',
        },
      ];

      final calc = PayrollCalculationService.computePayroll(
        user: testUser,
        records: records,
        targetMonth: '2026-12',
        penalties: penalties,
        absenceRecords: const [
          {'date': '2026-11-28', 'reason': 'غياب بدون إذن'}
        ],
      );

      expect(calc.totalRegularHours, equals(24.0));
      expect(calc.totalApprovedOvertimeHours, equals(1.0));
      expect(calc.totalPendingOvertimeHours, equals(1.5));
      expect(calc.totalRejectedOvertimeHours, equals(0.75));
      expect(calc.totalLatenessDeductions, closeTo(16.83, 0.01));
      expect(calc.totalAdminPenalties, closeTo(50.0, 0.01));
      expect(calc.totalAbsenceDays, equals(1));
      expect(calc.dailyAttendanceAllowanceTotal, closeTo(60.0, 0.01));
    });

    test('AttendancePdfService.generateOfficialPayslipPdf produces valid Portrait A4 PDF offline using bundled Cairo fonts', () async {
      final Uint8List pdfBytes = await AttendancePdfService.generateOfficialPayslipPdf(
        user: testUser,
        records: const [],
        salarySlip: const SalarySlipModel(
          id: 'sal-2026-12',
          employeeId: 'emp_102',
          month: '2026-12',
          baseSalary: 2781.51,
          hourlyRate: 33.65,
          workedHours: 82.66,
          targetHours: 208.0,
          allowances: 500.0,
          bonuses: 0.0,
          penalties: 16.83,
          advances: 400.0,
          netSalary: 2864.68,
        ),
        month: '2026-12',
      );

      expect(pdfBytes.length, greaterThan(1500));
      expect(AttendancePdfService.lastUsedBundledCairo, isTrue);
      final header = latin1.decode(pdfBytes.sublist(0, 5));
      expect(header, equals('%PDF-'));
    });
  });
}
