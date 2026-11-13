const fs = require('fs');
const path = require('path');

const repoPath = path.resolve('pharma_employee_app/lib/data/repositories/employee_repository.dart');
const kioskPath = path.resolve('pharma_employee_app/lib/presentation/screens/kiosk/biometric_kiosk_screen.dart');

console.log('Patching employee_repository.dart...');
let repoCode = fs.readFileSync(repoPath, 'utf8');

// 1. Add import intl if not present
if (!repoCode.includes("import 'package:intl/intl.dart';")) {
  repoCode = repoCode.replace(
    "import '../../core/network/api_client.dart';",
    "import 'package:intl/intl.dart';\nimport '../../core/network/api_client.dart';"
  );
}

// 2. Add allActiveShifts and allShifts to EmployeeDataSnapshot
const targetFields = `  final Map<String, dynamic> ipRestrictions;
  final PayrollCycleRange? activePayrollCycle;`;

const replacementFields = `  final Map<String, dynamic> ipRestrictions;
  final PayrollCycleRange? activePayrollCycle;
  final Map<String, dynamic> allActiveShifts;
  final List<dynamic> allShifts;`;

if (!repoCode.includes('final Map<String, dynamic> allActiveShifts;')) {
  repoCode = repoCode.replace(targetFields, replacementFields);
}

// 3. Add to copyWith
const targetCopyWithParams = `    Map<String, dynamic>? ipRestrictions,
    PayrollCycleRange? activePayrollCycle,
  }) {`;

const replacementCopyWithParams = `    Map<String, dynamic>? ipRestrictions,
    PayrollCycleRange? activePayrollCycle,
    Map<String, dynamic>? allActiveShifts,
    List<dynamic>? allShifts,
  }) {`;

if (!repoCode.includes('Map<String, dynamic>? allActiveShifts,')) {
  repoCode = repoCode.replace(targetCopyWithParams, replacementCopyWithParams);
}

const targetCopyWithReturn = `      ipRestrictions: ipRestrictions ?? this.ipRestrictions,
      activePayrollCycle: activePayrollCycle ?? this.activePayrollCycle,
    );`;

const replacementCopyWithReturn = `      ipRestrictions: ipRestrictions ?? this.ipRestrictions,
      activePayrollCycle: activePayrollCycle ?? this.activePayrollCycle,
      allActiveShifts: allActiveShifts ?? this.allActiveShifts,
      allShifts: allShifts ?? this.allShifts,
    );`;

if (!repoCode.includes('allActiveShifts: allActiveShifts ?? this.allActiveShifts,')) {
  repoCode = repoCode.replace(targetCopyWithReturn, replacementCopyWithReturn);
}

// 4. Add to constructor
const targetConstructor = `    this.ipRestrictions = const {},
    this.activePayrollCycle,
  });`;

const replacementConstructor = `    this.ipRestrictions = const {},
    this.activePayrollCycle,
    this.allActiveShifts = const {},
    this.allShifts = const [],
  });`;

if (!repoCode.includes('this.allActiveShifts = const {},')) {
  repoCode = repoCode.replace(targetConstructor, replacementConstructor);
}

// 5. Add getActiveShiftForEmployee helper method
const helperMethod = `
  /// 🔍 استرجاع ذري وموثوق للوردية النشطة أو المفتوحة لأي موظف بالمنظومة
  Map<String, dynamic>? getActiveShiftForEmployee(String empId, [String? empCode]) {
    final cleanId = empId.replaceAll('emp_', '').trim();
    final cleanCode = (empCode ?? '').replaceAll('emp_', '').trim();
    if (cleanId.isEmpty && cleanCode.isEmpty) return null;

    final candidateKeys = <String>{
      empId.trim(),
      'emp_$cleanId',
      cleanId,
      if (empCode != null && empCode.trim().isNotEmpty) ...[
        empCode.trim(),
        'emp_$cleanCode',
        cleanCode,
      ],
    };

    // 1. فحص خريطة الورديات النشطة بالذاكرة السريعة (allActiveShifts)
    for (final k in candidateKeys) {
      if (allActiveShifts.containsKey(k) && allActiveShifts[k] is Map) {
        final act = Map<String, dynamic>.from(allActiveShifts[k] as Map);
        final startEpoch = act['startEpoch'] ?? act['startTime'];
        final num? sEpoch = startEpoch is num ? startEpoch : num.tryParse(startEpoch?.toString() ?? '');
        if (sEpoch != null && sEpoch > 0) {
          final elapsedHours = (DateTime.now().millisecondsSinceEpoch - sEpoch) / (3600 * 1000);
          if (elapsedHours > 36) continue; // وردية مهجورة متجاوزة 36 ساعة
        }
        return act;
      }
    }

    // فحص إضافي في قيم allActiveShifts
    for (final entry in allActiveShifts.values) {
      if (entry is Map) {
        final eId = entry['employeeId']?.toString().replaceAll('emp_', '').trim();
        final eCode = entry['employeeCode']?.toString().replaceAll('emp_', '').trim();
        final isMatch = (cleanId.isNotEmpty && (eId == cleanId || eCode == cleanId)) ||
            (cleanCode.isNotEmpty && (eId == cleanCode || eCode == cleanCode));
        if (isMatch) {
          final act = Map<String, dynamic>.from(entry);
          final startEpoch = act['startEpoch'] ?? act['startTime'];
          final num? sEpoch = startEpoch is num ? startEpoch : num.tryParse(startEpoch?.toString() ?? '');
          if (sEpoch != null && sEpoch > 0) {
            final elapsedHours = (DateTime.now().millisecondsSinceEpoch - sEpoch) / (3600 * 1000);
            if (elapsedHours > 36) continue;
          }
          return act;
        }
      }
    }

    // 2. فحص سجلات الورديات العامة (allShifts) لمعرفة ما إذا كانت هناك وردية مفتوحة بدون انصراف
    for (final s in allShifts) {
      if (s is Map) {
        final sEmpId = s['employeeId']?.toString().replaceAll('emp_', '').trim() ?? '';
        final sEmpCode = s['employeeCode']?.toString().replaceAll('emp_', '').trim() ?? '';

        final isMatch = (cleanId.isNotEmpty && (sEmpId == cleanId || sEmpCode == cleanId)) ||
            (cleanCode.isNotEmpty && (sEmpId == cleanCode || sEmpCode == cleanCode));

        if (isMatch) {
          final tOut = s['timeOut'] ?? s['checkOut'] ?? '';
          final tIn = s['timeIn'] ?? s['checkIn'] ?? '';
          final isOpen = tIn.toString().isNotEmpty &&
              (tOut == null ||
                  tOut.toString().trim().isEmpty ||
                  tOut.toString().trim() == '--:--' ||
                  tOut.toString().trim() == '—' ||
                  tOut.toString().trim() == '-' ||
                  tOut.toString().trim() == 'قيد العمل الآن' ||
                  s['isLiveActive'] == true);

          if (isOpen) {
            return Map<String, dynamic>.from(s);
          }
        }
      }
    }

    return null;
  }
`;

if (!repoCode.includes('Map<String, dynamic>? getActiveShiftForEmployee(')) {
  repoCode = repoCode.replace(
    '  const EmployeeDataSnapshot({',
    helperMethod + '\n  const EmployeeDataSnapshot({'
  );
}

// 6. Pass allActiveShifts and allShifts in EmployeeDataSnapshot return in getEmployeeData
const targetSnapshotReturn = `      ipRestrictions: ipRestrictions,
      activePayrollCycle: cycleRange,
    );`;

const replacementSnapshotReturn = `      ipRestrictions: ipRestrictions,
      activePayrollCycle: cycleRange,
      allActiveShifts: rawActiveShifts,
      allShifts: rawShifts,
    );`;

if (!repoCode.includes('allActiveShifts: rawActiveShifts,')) {
  repoCode = repoCode.replace(targetSnapshotReturn, replacementSnapshotReturn);
}

// 7. Update recordPunch to pass source: 'kiosk', verifyType, etc.
const oldRecordPunch = `    try {
      final res = await _apiClient.post(
        '/punches/record',
        data: {
          'employeeId': user.id,
          'employeeCode': user.code,
          'branchId': branchId,
          'branchName': branchName ?? user.branchName,
          'actionType': actionType,
          'time': timeStr,
          'date': dateStr,
          'key': _storageKey,
          'punchType': ?punchType,
          'photoUrl': ?photoUrl,
          'requestId': ?requestId,
        },
      );`;

const newRecordPunch = `    try {
      final res = await _apiClient.post(
        '/punches/record',
        data: {
          'employeeId': user.id,
          'employeeCode': user.code,
          'branchId': branchId,
          'branchName': branchName ?? user.branchName,
          'actionType': actionType,
          'time': timeStr,
          'date': dateStr,
          'key': _storageKey,
          'source': 'kiosk',
          'verifyType': punchType == 'biometric_face' ? 'KIOSK_FACE' : 'KIOSK_PIN',
          'kioskDeviceName': 'كشك بصمة الأندرويد 📱',
          'deviceLocalEpoch': now.millisecondsSinceEpoch,
          if (punchType != null) 'punchType': punchType,
          if (photoUrl != null) 'photoUrl': photoUrl,
          if (requestId != null) 'requestId': requestId,
        },
      );`;

if (repoCode.includes(oldRecordPunch)) {
  repoCode = repoCode.replace(oldRecordPunch, newRecordPunch);
}

// Write back atomically
fs.writeFileSync(repoPath + '.tmp', repoCode, 'utf8');
try {
  fs.unlinkSync(repoPath);
} catch (e) {}
fs.renameSync(repoPath + '.tmp', repoPath);
console.log('✅ employee_repository.dart patched successfully.');

// Now patch biometric_kiosk_screen.dart
console.log('Patching biometric_kiosk_screen.dart...');
let kioskCode = fs.readFileSync(kioskPath, 'utf8');

// 1. Replace _getEmployeeActiveShift implementation
const oldGetShift = `  /// فحص حالة الوردية اللحظية للموظف المتطابق عبر الكشك
  Map<String, dynamic>? _getEmployeeActiveShift(UserModel emp) {
    final snapshot = ref.read(employeeDataProvider).snapshot;
    if (snapshot == null) return null;
    final org = snapshot.orgSettings;
    final rawActive = org['activeShifts'];
    final cleanId = emp.id.replaceAll('emp_', '').trim();
    final cleanCode = emp.code.replaceAll('emp_', '').trim();

    if (rawActive is Map) {
      final keys = [
        emp.id,
        'emp_\${emp.id}',
        emp.code,
        'emp_\${emp.code}',
        cleanId,
        cleanCode,
      ];
      for (final k in keys) {
        if (rawActive.containsKey(k) && rawActive[k] is Map) {
          return Map<String, dynamic>.from(rawActive[k] as Map);
        }
      }
    }

    final todayStr = DateFormat('yyyy-MM-dd').format(DateTime.now());
    final rawShifts = org['shifts'] as List<dynamic>? ?? [];
    for (final s in rawShifts) {
      if (s is Map) {
        final sEmpId =
            s['employeeId']?.toString().replaceAll('emp_', '').trim() ?? '';
        final sEmpCode =
            s['employeeCode']?.toString().replaceAll('emp_', '').trim() ?? '';
        final sDate = s['date']?.toString().trim() ?? '';
        final isEmp =
            (sEmpId.isNotEmpty && (sEmpId == cleanId || sEmpId == cleanCode)) ||
            (sEmpCode.isNotEmpty &&
                (sEmpCode == cleanId || sEmpCode == cleanCode));
        if (isEmp && sDate == todayStr) {
          final tOut = s['timeOut'] ?? s['checkOut'] ?? '';
          final tIn = s['timeIn'] ?? s['checkIn'] ?? '';
          if (tIn.toString().isNotEmpty &&
              (tOut == null ||
                  tOut.toString().isEmpty ||
                  tOut.toString() == '--:--' ||
                  tOut.toString() == '—')) {
            return Map<String, dynamic>.from(s);
          }
        }
      }
    }
    return null;
  }`;

const newGetShift = `  /// فحص حالة الوردية اللحظية للموظف المتطابق عبر الكشك
  Map<String, dynamic>? _getEmployeeActiveShift(UserModel emp) {
    final snapshot = ref.read(employeeDataProvider).snapshot;
    if (snapshot == null) return null;
    return snapshot.getActiveShiftForEmployee(emp.id, emp.code);
  }`;

if (kioskCode.includes(oldGetShift)) {
  kioskCode = kioskCode.replace(oldGetShift, newGetShift);
} else {
  console.log('Note: oldGetShift not matched exactly, trying regex/flexible replace...');
  kioskCode = kioskCode.replace(
    /\/\/\/ فحص حالة الوردية اللحظية للموظف المتطابق عبر الكشك[\s\S]*?return null;\s*\}/,
    newGetShift
  );
}

// 2. Fix the keypad matchedEmp check on lines 1826-1833
const oldKeypadStatus = `    final matchedEmp = _findMatchedEmployee(_inputCode);
    final isShiftActive = (matchedEmp?.id == snapshot?.user.id)
        ? (snapshot?.isShiftActive ?? false)
        : false;
    final isOnBreak = (matchedEmp?.id == snapshot?.user.id)
        ? (snapshot?.isOnBreak ?? false)
        : false;`;

const newKeypadStatus = `    final matchedEmp = _findMatchedEmployee(_inputCode);
    final matchedActiveShift = matchedEmp != null ? _getEmployeeActiveShift(matchedEmp) : null;
    final isShiftActive = matchedActiveShift != null;
    final isOnBreak = matchedActiveShift != null &&
        (matchedActiveShift['isOnBreak'] == true ||
         matchedActiveShift['isPaused'] == true ||
         matchedActiveShift['status'] == 'break');`;

if (kioskCode.includes(oldKeypadStatus)) {
  kioskCode = kioskCode.replace(oldKeypadStatus, newKeypadStatus);
} else {
  console.log('Note: oldKeypadStatus not matched exactly, checking with regex...');
  kioskCode = kioskCode.replace(
    /final matchedEmp = _findMatchedEmployee\(_inputCode\);[\s\S]*?final isOnBreak = \(matchedEmp\?\.id == snapshot\?\.user\.id\)[\s\S]*?: false;/,
    newKeypadStatus
  );
}

// 3. Fix _handleFaceScanPunch to use matchedEmp's active shift status
const oldFacePunch = `      await _handlePunchWithFaceVerification(
        targetUser: matchedEmp,
        actionType: (snapshot?.isShiftActive ?? false)
            ? 'stop_shift'
            : 'start_shift',
        actionTitle: (snapshot?.isShiftActive ?? false)
            ? 'إنهاء الوردية'
            : 'تسجيل حضور',
        color: (snapshot?.isShiftActive ?? false)
            ? AppColors.danger
            : AppColors.primary,
      );`;

const newFacePunch = `      final empActiveShift = _getEmployeeActiveShift(matchedEmp);
      final isEmpActive = empActiveShift != null;
      final isEmpOnBreak = empActiveShift != null &&
          (empActiveShift['isOnBreak'] == true ||
           empActiveShift['isPaused'] == true ||
           empActiveShift['status'] == 'break');

      String actionType = isEmpActive ? 'stop_shift' : 'start_shift';
      String actionTitle = isEmpActive ? 'توثيق الانصراف وإنهاء الوردية 🔴' : 'تسجيل حضور وبدء الوردية 🟢';
      Color actionColor = isEmpActive ? AppColors.danger : AppColors.primary;

      if (isEmpOnBreak) {
        actionType = 'break_end';
        actionTitle = 'استئناف الوردية وإنهاء الراحة ☕';
        actionColor = AppColors.warning;
      }

      await _handlePunchWithFaceVerification(
        targetUser: matchedEmp,
        actionType: actionType,
        actionTitle: actionTitle,
        color: actionColor,
      );`;

if (kioskCode.includes(oldFacePunch)) {
  kioskCode = kioskCode.replace(oldFacePunch, newFacePunch);
} else {
  console.log('Note: oldFacePunch not matched exactly, trying regex...');
  kioskCode = kioskCode.replace(
    /await _handlePunchWithFaceVerification\(\s*targetUser: matchedEmp,\s*actionType: \(snapshot\?\.isShiftActive \?\? false\)[\s\S]*?\);\s*\}/,
    newFacePunch + '\n    }'
  );
}

// Write back atomically
fs.writeFileSync(kioskPath + '.tmp', kioskCode, 'utf8');
try {
  fs.unlinkSync(kioskPath);
} catch (e) {}
fs.renameSync(kioskPath + '.tmp', kioskPath);
console.log('✅ biometric_kiosk_screen.dart patched successfully.');

