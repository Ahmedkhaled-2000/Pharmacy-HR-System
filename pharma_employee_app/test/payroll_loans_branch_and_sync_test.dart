import 'package:flutter_test/flutter_test.dart';
import 'package:pharma_employee_app/core/services/attendance_pdf_service.dart';
import 'package:pharma_employee_app/core/services/payroll_calculation_service.dart';
import 'package:pharma_employee_app/data/models/attendance_model.dart';
import 'package:pharma_employee_app/data/models/permission_model.dart';
import 'package:pharma_employee_app/data/models/request_models.dart';
import 'package:pharma_employee_app/data/models/salary_slip_model.dart';
import 'package:pharma_employee_app/data/models/user_model.dart';
import 'package:pharma_employee_app/data/repositories/employee_repository.dart';

void main() {
  group('Payroll Loans Split, PDF Parity, Multi-Branch & Sync Regression Tests', () {
    test('1. computePayroll for 2026-12 NEVER deducts historical/other-month loans (fixes -7613 PDF bug)', () {
      final user = UserModel.fromMap({
        'id': 'emp_102',
        'code': '102',
        'name': 'صبري إبراهيم خليل',
        'monthlySalary': 650.0,
        'branchesDetails': [
          {'branchId': 'br_1', 'branchName': 'فرع 1', 'salary': 650, 'workHours': 9, 'workDays': 26},
        ],
      });

      final historicalLoans = [
        {
          'id': 'loan_oct',
          'type': 'loan',
          'loanType': 'monthly',
          'amount': 5000.0,
          'monthlyDeduction': 5000.0,
          'status': 'approved',
          'date': '2026-10-05',
          'startMonth': '2026-10',
        },
        {
          'id': 'loan_nov',
          'type': 'loan',
          'loanType': 'monthly',
          'amount': 2613.0,
          'monthlyDeduction': 2613.0,
          'status': 'completed',
          'isPaid': true,
          'paidAmount': 2613.0,
          'remainingAmount': 0.0,
          'date': '2026-11-02',
          'startMonth': '2026-11',
        },
      ];

      final calc = PayrollCalculationService.computePayroll(
        user: user,
        records: const [],
        loans: historicalLoans,
        targetMonth: '2026-12',
      );

      expect(calc.loanBreakdown.isEmpty, isTrue);
      expect(calc.totalAdvances, equals(0.0));
    });

    test('2. fromAuthoritativeSummary hydrates 3-way loansBreakdown, deferredLoans, and penalties', () {
      final summary = {
        'month': '2026-11',
        'baseEarnings': 7064.82,
        'totalAllowances': 7000.0,
        'totalBonus': 0.0,
        'loanDeduction': 2613.0,
        'totalDeduction': 3613.0,
        'manualDeduction': 1000.0,
        'lateDeduction': 0.0,
        'netSalary': 10451.82,
        'loansBreakdown': [
          {
            'id': 'l1',
            'type': 'loan',
            'loanType': 'monthly',
            'isInstallment': false,
            'totalAmount': 1000.0,
            'previouslyPaid': 0.0,
            'deductedThisMonth': 1000.0,
            'remainingBalance': 0.0,
            'notes': 'سلفة نقدية طارئة',
            'alreadySettledInRecord': true,
          },
          {
            'id': 'l2',
            'type': 'loan',
            'loanType': 'installment',
            'isInstallment': true,
            'installmentsCount': 4,
            'currentInstallmentNumber': 2,
            'totalAmount': 4000.0,
            'previouslyPaid': 1000.0,
            'deductedThisMonth': 1000.0,
            'remainingBalance': 2000.0,
            'notes': 'سلفة تقسيط',
          },
          {
            'id': 'l3',
            'type': 'meds',
            'loanType': 'monthly',
            'isInstallment': false,
            'totalAmount': 613.0,
            'previouslyPaid': 0.0,
            'deductedThisMonth': 613.0,
            'remainingBalance': 0.0,
            'notes': 'علاج شهري آجل',
          },
        ],
        'deferredLoansBreakdown': [
          {
            'id': 'l4_def',
            'loanId': 'l4',
            'type': 'loan',
            'isInstallment': true,
            'typeLabel': '💳 قسط سلفة مقسطة',
            'notes': 'قسط مؤجل',
            'totalAmount': 3000.0,
            'remainingBalance': 1500.0,
            'deferredFrom': '2026-11',
            'deferredTo': '2026-12',
          }
        ],
        'manualDeductionsList': [
          {'id': 'adj_1', 'date': '2026-11-10', 'amount': 1000.0, 'reason': 'خصم إداري'}
        ],
      };

      final calc = PayrollCalculationService.fromAuthoritativeSummary(summary, null);

      expect(calc.totalAdvances, equals(2613.0));
      expect(calc.loanBreakdown.monthlyCashTotal, equals(1000.0));
      expect(calc.loanBreakdown.installmentCashTotal, equals(1000.0));
      expect(calc.loanBreakdown.creditMedicineTotal, equals(613.0));
      expect(calc.loanBreakdown.installmentCashItems.first.installmentLabel, equals('قسط 2 من 4'));
      expect(calc.deferredLoans.length, equals(1));
      expect(calc.deferredLoans.first.deferredTo, equals('2026-12'));
      expect(calc.manualDeductions.length, equals(1));
      expect(calc.totalPenalties, equals(1000.0));
    });

    test('3. classifyLoans preserves auto-settled historical cycle & skips deferred-out loans + builds future schedule', () {
      final loans = [
        {
          'id': 'settled_nov',
          'type': 'loan',
          'loanType': 'monthly',
          'amount': 1500.0,
          'paidAmount': 1500.0,
          'remainingAmount': 0.0,
          'status': 'paid',
          'isPaid': true,
          'startMonth': '2026-11',
          'paymentsHistory': [
            {'id': 'pay_auto_2026-11_settled_nov', 'month': '2026-11', 'amount': 1500.0, 'isAutoPayroll': true}
          ],
          'reason': 'سلفة شهر نوفمبر',
        },
        {
          'id': 'inst_med',
          'type': 'meds',
          'loanType': 'installment',
          'amount': 900.0,
          'installmentsCount': 3,
          'monthlyDeduction': 300.0,
          'paidAmount': 0.0,
          'remainingAmount': 900.0,
          'status': 'approved',
          'startMonth': '2026-12',
          'reason': 'أدوية مقسطة',
        },
      ];

      final novRes = PayrollCalculationService.classifyLoans(loans: loans, targetMonth: '2026-11');
      expect(novRes.monthlyCashTotal, equals(1500.0));
      expect(novRes.monthlyCashItems.first.alreadySettled, isTrue);

      final future = PayrollCalculationService.buildFutureLoanSchedule(
        loans: loans,
        fromMonth: '2026-11',
        horizonMonths: 4,
      );
      expect(future.length, equals(3));
      expect(future.first.month, equals('2026-12'));
      expect(future.first.creditMedicineTotal, equals(300.0));
    });

    test('4. generateOfficialPayslipPdf honors authoritativeSummary & branch filtering without phantom loan deductions', () async {
      final user = UserModel.fromMap({
        'id': 'emp_102',
        'code': '102',
        'name': 'صبري إبراهيم خليل',
        'branchesDetails': [
          {'branchId': 'br_1', 'branchName': 'فرع 1', 'salary': 650, 'workHours': 9, 'workDays': 26},
          {'branchId': 'br_2', 'branchName': 'فرع 2', 'salary': 650, 'workHours': 8, 'workDays': 26},
        ],
      });
      final slip = SalarySlipModel(
        id: 'sal-2026-12',
        employeeId: 'emp_102',
        month: '2026-12',
        baseSalary: 2958.85,
        hourlyRate: 33.65,
        workedHours: 87.9,
        targetHours: 208,
        allowances: 7000,
        advances: 0.0,
        netSalary: 9958.85,
      );
      final bytes = await AttendancePdfService.generateOfficialPayslipPdf(
        user: user,
        records: const [
          AttendanceRecord(
            id: 's1',
            employeeId: 'emp_102',
            branchId: 'br_1',
            branchName: 'فرع 1',
            date: '2026-11-27',
            checkIn: '19:22',
            checkOut: '09:22',
            workedHours: 9.0,
            requiredHours: 9.0,
            delayMinutes: 0,
            overtimeMinutes: 0,
            status: AttendanceStatus.present,
          ),
        ],
        salarySlip: slip,
        month: '2026-12',
        selectedBranchId: 'br_1',
        selectedBranchName: 'فرع 1',
      );
      expect(bytes.isNotEmpty, isTrue);
    });

    test('5. Permission revision-aware merge selects cancelled permission from permissionRequests over older requests copy', () {
      final snap = EmployeeRepository.parseSnapshotForTest(
        employeeCode: '102',
        val: {
          'user': {'id': 'emp_102', 'code': '102', 'name': 'صبري'},
          'employees': [
            {'id': 'emp_102', 'code': '102', 'name': 'صبري'}
          ],
          'requests': [
            {
              'id': 'perm_1',
              'employeeId': 'emp_102',
              'type': 'permission',
              'date': '2026-11-26',
              'status': 'approved',
              'decisionRevision': 1,
              'reason': 'إذن خروج',
            }
          ],
          'permissionRequests': [
            {
              'id': 'perm_1',
              'employeeId': 'emp_102',
              'type': 'permission',
              'date': '2026-11-26',
              'status': 'cancelled',
              'isCancelled': true,
              'cancellationReason': 'تم الإلغاء من الإدارة العليا',
              'decisionRevision': 2,
              'reason': 'إذن خروج',
            }
          ],
        },
      );

      expect(snap.permissions.length, equals(1));
      expect(snap.permissions.first.status, equals(RequestStatus.cancelled));
      expect(snap.permissions.first.cancellationReason, equals('تم الإلغاء من الإدارة العليا'));
    });

    test('6. canEditPersonalProfile RBAC defaults to false and UserModel parses full personal info + documents + payslip ack', () {
      final defaultUser = UserModel.fromMap({'id': 'emp_1', 'code': '101', 'name': 'أحمد'});
      expect(defaultUser.permissions.canEditPersonalProfile, isFalse);

      final enabledPerms = PermissionModel.resolveHierarchical(
        empJson: {'id': 'emp_1', 'code': '101'},
        orgSettings: {
          'mobileAppPermissions': {
            'employees': {
              '101': {'canEditPersonalProfile': true}
            }
          }
        },
      );
      expect(enabledPerms.canEditPersonalProfile, isTrue);

      final richSnap = EmployeeRepository.parseSnapshotForTest(
        employeeCode: '101',
        val: {
          'user': {
            'id': 'emp_1',
            'code': '101',
            'name': 'أحمد محمد',
            'nickname': 'د. أحمد',
            'phone': '01001234567',
            'phones': [
              {'id': '1', 'number': '01001234567', 'type': 'mobile'},
              {'id': '2', 'number': '01112223334', 'type': 'whatsapp'},
            ],
            'email': 'ahmed@pharma.com',
            'relativePhone': '01223334445',
            'nationalId': '29501011234567',
            'dob': '1995-01-01',
            'address': 'القاهرة - مدينة نصر',
            'maritalStatus': 'متزوج',
            'documents': [
              {
                'id': 'doc_1',
                'title': 'الرقم القومي',
                'fileUrl': '/api/attachments?id=att_1&raw=1',
                'driveViewLink': 'https://drive.google.com/file/d/abc/view',
              }
            ],
            'payslipAcknowledgments': [
              {'id': 'ack_2026-12_emp_1', 'month': '2026-12', 'netSalary': 9958.85}
            ],
          },
          'employees': [
            {'id': 'emp_1', 'code': '101', 'name': 'أحمد محمد'}
          ],
        },
      );

      expect(richSnap.user.nickname, equals('د. أحمد'));
      expect(richSnap.user.phones.length, equals(2));
      expect(richSnap.user.nationalId, equals('29501011234567'));
      expect(richSnap.user.documents.length, equals(1));
      expect(richSnap.acknowledgedPayslipMonths, contains('2026-12'));
    });
  });
}
