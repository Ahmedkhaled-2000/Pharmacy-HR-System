enum AttendanceStatus {
  present,
  late,
  absent,
  leave,
  dayOff;

  String get labelAr {
    switch (this) {
      case AttendanceStatus.present:
        return 'حاضر 🟢';
      case AttendanceStatus.late:
        return 'تأخير 🟡';
      case AttendanceStatus.absent:
        return 'غياب 🔴';
      case AttendanceStatus.leave:
        return 'إجازة 🔵';
      case AttendanceStatus.dayOff:
        return 'راحة 🏖️';
    }
  }
}

class AttendanceRecord {
  final String id;
  final String employeeId;
  final String date;
  final String checkIn;
  final String checkOut;
  final String? breakStart;
  final String? breakEnd;
  final double breakHours;
  final double workedHours;
  final double requiredHours;
  final double regularHours;
  final double overtimeHours;
  final bool isOvertimeApproved;
  final String overtimeStatus;
  final int delayMinutes;
  final int overtimeMinutes;
  final AttendanceStatus status;
  final String branchId;
  final String branchName;
  final String? note;

  const AttendanceRecord({
    required this.id,
    required this.employeeId,
    required this.date,
    required this.checkIn,
    required this.checkOut,
    this.breakStart,
    this.breakEnd,
    this.breakHours = 0.0,
    required this.workedHours,
    required this.requiredHours,
    this.regularHours = 0.0,
    this.overtimeHours = 0.0,
    this.isOvertimeApproved = false,
    this.overtimeStatus = 'none',
    required this.delayMinutes,
    required this.overtimeMinutes,
    required this.status,
    required this.branchId,
    required this.branchName,
    this.note,
  });

  String get timeIn => checkIn;
  String get timeOut => checkOut;

  String get breakDurationLabel {
    if (breakHours <= 0) return '0.00 س';
    return '${breakHours.toStringAsFixed(2)} س';
  }

  double get effectiveRegularHours {
    if (regularHours > 0) return regularHours;
    final sched = requiredHours > 0 ? requiredHours : 8.0;
    return workedHours <= sched ? workedHours : sched;
  }

  double get effectiveOvertimeHours {
    if (overtimeHours > 0) return overtimeHours;
    final sched = requiredHours > 0 ? requiredHours : 8.0;
    return workedHours > sched ? (workedHours - sched) : 0.0;
  }

  bool get isApprovedOvertime =>
      isOvertimeApproved || overtimeStatus.toLowerCase() == 'approved';

  bool get isPendingOvertime =>
      !isApprovedOvertime &&
      effectiveOvertimeHours > 0.05 &&
      overtimeStatus.toLowerCase() != 'rejected';

  bool get isRejectedOvertime => overtimeStatus.toLowerCase() == 'rejected';

  String get overtimeStatusBadge {
    if (effectiveOvertimeHours <= 0.05) return 'بدون إضافي';
    if (isApprovedOvertime) {
      return 'إضافي معتمد ✅ (+${effectiveOvertimeHours.toStringAsFixed(2)} س)';
    }
    if (isRejectedOvertime) {
      return 'إضافي مرفوض ❌ (+${effectiveOvertimeHours.toStringAsFixed(2)} س)';
    }
    return 'إضافي قيد الاعتماد ⏳ (+${effectiveOvertimeHours.toStringAsFixed(2)} س)';
  }

  Map<String, dynamic> toJson() => {
    'id': id,
    'employeeId': employeeId,
    'date': date,
    'checkIn': checkIn,
    'checkOut': checkOut,
    'breakStart': breakStart,
    'breakEnd': breakEnd,
    'breakHours': breakHours,
    'workedHours': workedHours,
    'requiredHours': requiredHours,
    'regularHours': regularHours,
    'overtimeHours': overtimeHours,
    'isOvertimeApproved': isOvertimeApproved,
    'overtimeStatus': overtimeStatus,
    'delayMinutes': delayMinutes,
    'overtimeMinutes': overtimeMinutes,
    'status': status.name,
    'branchId': branchId,
    'branchName': branchName,
    'note': note,
  };

  factory AttendanceRecord.fromJson(Map<String, dynamic> json) {
    final rawCheckIn = json['timeIn'] ?? json['checkIn'] ?? json['punchIn'] ?? json['startTime'] ?? '--:--';
    final rawCheckOut = json['timeOut'] ?? json['checkOut'] ?? json['punchOut'] ?? json['endTime'] ?? '--:--';

    final num? rawHours = (json['hours'] ?? json['netHours'] ?? json['actualWorkedHours'] ?? json['workHours'] ?? json['workedHours']) as num?;
    final workedH = rawHours?.toDouble() ?? 0.0;

    final num? rawBreak = (json['breakHours'] ?? json['breakDuration'] ?? json['breakTime'] ?? json['pauseHours']) as num?;
    double bH = rawBreak?.toDouble() ?? 0.0;
    if (bH == 0.0 && json['accumulatedPauseMs'] != null) {
      final ms = num.tryParse(json['accumulatedPauseMs'].toString()) ?? 0;
      if (ms > 0) bH = ms / 3600000.0;
    }
    if (bH == 0.0 && json['breakMinutes'] != null) {
      final mins = num.tryParse(json['breakMinutes'].toString()) ?? 0;
      if (mins > 0) bH = mins / 60.0;
    }

    final num? rawSched = (json['scheduledHours'] ?? json['requiredHours'] ?? 8) as num?;
    final requiredH = rawSched?.toDouble() ?? 8.0;

    final num? rawReg = (json['regularHours'] as num?);
    final num? rawOt = (json['overtimeHours'] as num?);
    final isOtApp = json['isOvertimeApproved'] == true ||
        json['overtimeApproved'] == true ||
        json['overtimeStatus'] == 'approved';
    final otStat = (json['overtimeStatus']?.toString() ??
            (isOtApp ? 'approved' : ((rawOt?.toDouble() ?? 0) > 0 ? 'pending' : 'none')))
        .toLowerCase();

    final sched = requiredH > 0 ? requiredH : 8.0;
    final calcReg = rawReg?.toDouble() ?? (workedH <= sched ? workedH : sched);
    final calcOt = rawOt?.toDouble() ?? (workedH > sched ? (workedH - sched) : 0.0);

    final statusStr = (json['statusLabel'] ?? json['status'] ?? '').toString().toLowerCase();
    AttendanceStatus attStatus = AttendanceStatus.present;
    if (statusStr.contains('تأخير') || statusStr.contains('late')) {
      attStatus = AttendanceStatus.late;
    } else if (statusStr.contains('غياب') || statusStr.contains('absent')) {
      attStatus = AttendanceStatus.absent;
    } else if (statusStr.contains('إجازة') || statusStr.contains('leave')) {
      attStatus = AttendanceStatus.leave;
    } else if (statusStr.contains('راحة') || statusStr.contains('off') || statusStr.contains('dayoff')) {
      attStatus = AttendanceStatus.dayOff;
    }

    return AttendanceRecord(
      id: (json['id'] ?? 'shift_${DateTime.now().millisecondsSinceEpoch}').toString(),
      employeeId: (json['employeeId'] ?? json['employeeCode'] ?? '').toString(),
      date: (json['date'] ?? '').toString(),
      checkIn: rawCheckIn.toString(),
      checkOut: rawCheckOut.toString(),
      breakStart: json['breakStart']?.toString(),
      breakEnd: json['breakEnd']?.toString(),
      breakHours: bH,
      workedHours: workedH,
      requiredHours: requiredH,
      regularHours: calcReg,
      overtimeHours: calcOt,
      isOvertimeApproved: isOtApp,
      overtimeStatus: otStat,
      delayMinutes: (json['delayMinutes'] as num?)?.toInt() ?? (json['latenessMinutes'] as num?)?.toInt() ?? 0,
      overtimeMinutes: (json['overtimeMinutes'] as num?)?.toInt() ?? 0,
      status: attStatus,
      branchId: (json['branchId'] ?? '').toString(),
      branchName: (json['branchName'] ?? json['branch'] ?? '').toString(),
      note: json['note']?.toString() ?? json['notes']?.toString(),
    );
  }
}

