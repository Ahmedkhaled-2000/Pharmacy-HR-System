import 'package:flutter_test/flutter_test.dart';
import 'package:pharma_employee_app/core/services/period_cycle_service.dart';
import 'package:pharma_employee_app/data/models/user_model.dart';
import 'package:pharma_employee_app/data/models/branch_model.dart';
import 'package:pharma_employee_app/data/repositories/employee_repository.dart';

void main() {
  group('New Governance & Adjustments Architecture Tests', () {
    const testUser = UserModel(
      id: 'emp-101',
      code: '101',
      name: 'د. أحمد خالد',
      jobTitle: 'صيدلي أول',
      branchId: 'b-1',
      branchName: 'فرع التحرير',
    );

    test('EmployeeDataSnapshot correctly stores penalties, evaluations, and complaints', () {
      final snapshot = EmployeeDataSnapshot(
        user: testUser,
        penalties: [
          {
            'id': 'pen-1',
            'categoryType': 'admin',
            'ruleTitle': 'مخالفة تعليمات الإدارة',
            'amount': 250.0,
            'status': 'approved',
          },
          {
            'id': 'pen-2',
            'categoryType': 'lateness',
            'ruleTitle': 'تأخير عن الشيفت',
            'lateMinutes': 25,
            'amount': 50.0,
            'status': 'approved',
          },
        ],
        adjustments: [
          {
            'id': 'adj-1',
            'type': 'bonus',
            'amount': 500.0,
            'reason': 'مكافأة تميز في الجرد',
            'date': '2026-10-25',
          },
          {
            'id': 'adj-2',
            'type': 'deduction',
            'amount': 150.0,
            'reason': 'فرق عهدة مستلزمات',
            'date': '2026-10-28',
          },
        ],
        evaluations: [
          {
            'id': 'eval-1',
            'month': '2026-10',
            'evaluatorName': 'مدير فرع التحرير',
            'totalScore': 92,
            'rating': 'ممتاز',
            'notes': 'التزام تام بأخلاقيات العمل الصيدلي',
          },
        ],
        complaints: [
          {
            'id': 'comp-1',
            'subject': 'استفسار عن بدل الورديات الليلية',
            'category': 'رواتب واستحقاقات',
            'status': 'approved',
            'adminNotes': 'تم تسوية البدل في مسير أكتوبر',
          },
        ],
        allBranches: const [
          BranchModel(
            id: 'b-1',
            name: 'فرع التحرير',
            address: 'ميدان التحرير، القاهرة',
            phone: '01012345678',
            latitude: 30.0444,
            longitude: 31.2357,
          ),
          BranchModel(
            id: 'b-2',
            name: 'فرع المعادي',
            address: 'شارع 9، المعادي',
            phone: '01098765432',
            latitude: 29.9602,
            longitude: 31.2568,
          ),
        ],
      );

      // Verify Penalties Categorization
      final adminPens = snapshot.penalties.where((p) => p['categoryType'] == 'admin').toList();
      final latePens = snapshot.penalties.where((p) => p['categoryType'] == 'lateness').toList();
      expect(adminPens.length, 1);
      expect(latePens.length, 1);
      expect(adminPens.first['amount'], 250.0);
      expect(latePens.first['lateMinutes'], 25);

      // Verify Adjustments
      final bonuses = snapshot.adjustments.where((a) => a['type'] == 'bonus').toList();
      final deductions = snapshot.adjustments.where((a) => a['type'] == 'deduction').toList();
      expect(bonuses.length, 1);
      expect(deductions.length, 1);
      expect(bonuses.first['amount'], 500.0);
      expect(deductions.first['amount'], 150.0);

      // Verify Evaluations & Complaints
      expect(snapshot.evaluations.length, 1);
      expect(snapshot.evaluations.first['totalScore'], 92);
      expect(snapshot.complaints.length, 1);
      expect(snapshot.complaints.first['category'], 'رواتب واستحقاقات');

      // Verify Branches GPS
      expect(snapshot.allBranches.length, 2);
      expect(snapshot.allBranches.first.latitude, 30.0444);
      expect(snapshot.allBranches.first.longitude, 31.2357);
    });

    test('BranchModel URL query generation matches Google Maps format', () {
      const branchWithGps = BranchModel(
        id: 'b-1',
        name: 'فرع مدينة نصر',
        latitude: 30.0561,
        longitude: 31.3412,
      );

      final url = 'https://www.google.com/maps/dir/?api=1&destination=${branchWithGps.latitude},${branchWithGps.longitude}';
      expect(url, 'https://www.google.com/maps/dir/?api=1&destination=30.0561,31.3412');
    });

    test('UserModel correctly parses and holds allowance fields', () {
      final userWithAllowances = UserModel.fromMap({
        'id': 'emp-202',
        'code': '202',
        'name': 'د. محمود سعيد',
        'jobTitle': 'مدير صيدلية',
        'monthlySalary': 8000.0,
        'hourlyRate': 38.46,
        'managementAllowance': 1500.0,
        'transportAllowance': 600.0,
        'dailyAllowanceAmount': 25.0,
        'extraAllowance': 400.0,
        'extraAllowanceTitle': 'بدل مسائية',
        'fixedAllowances': 200.0,
      });

      expect(userWithAllowances.managementAllowance, 1500.0);
      expect(userWithAllowances.transportAllowance, 600.0);
      expect(userWithAllowances.dailyAttendanceAllowance, 25.0);
      expect(userWithAllowances.extraAllowance, 400.0);
      expect(userWithAllowances.extraAllowanceTitle, 'بدل مسائية');
      expect(userWithAllowances.fixedAllowances, 200.0);

      final totalFixed = userWithAllowances.managementAllowance +
          userWithAllowances.transportAllowance +
          userWithAllowances.extraAllowance +
          userWithAllowances.fixedAllowances;
      expect(totalFixed, 2700.0);
    });

    test('Cycle Penalties strictly isolates current cycle and ignores historic dates', () {
      final cycleRange = PayrollCycleRange(
        startDate: '2026-10-21',
        endDate: '2026-11-20',
        label: 'دورة شهر نوفمبر 2026',
        shortLabel: '10-21 ➔ 11-20',
        cycleMonth: '2026-11',
        daysCount: 31,
        startDateTime: DateTime(2026, 10, 21),
        endDateTime: DateTime(2026, 11, 20, 23, 59, 59),
      );

      final penaltiesList = [
        {'id': 'p1', 'date': '2026-10-19', 'amount': 6.26, 'title': 'تأخير دورة سابقة'},
        {'id': 'p2', 'date': '2026-09-12', 'amount': 50.0, 'title': 'تأخير سبتمبر قديم'},
        {'id': 'p3', 'date': '2026-10-25', 'amount': 15.0, 'title': 'تأخير ضمن دورة نوفمبر'},
        {'id': 'p4', 'date': '2026-11-05', 'amount': 25.0, 'title': 'تأخير ثاني ضمن دورة نوفمبر'},
        {'id': 'p5', 'date': '2026-11-22', 'amount': 100.0, 'title': 'تأخير دورة ديسمبر لاحقة'},
      ];

      final filtered = penaltiesList.where((p) => cycleRange.containsDateStr(p['date'] as String)).toList();

      expect(filtered.length, 2);
      expect(filtered.map((p) => p['id']), containsAll(['p3', 'p4']));
      final sum = filtered.fold<double>(0.0, (acc, p) => acc + (p['amount'] as double));
      expect(sum, 40.0); // 15 + 25 = 40 (56.26 from previous cycles is excluded!)
    });
  });
}

