enum RequestStatus {
  pending,
  approved,
  rejected,
  cancelled;

  String get labelAr {
    switch (this) {
      case RequestStatus.pending:
        return 'قيد المراجعة ⏳';
      case RequestStatus.approved:
        return 'معتمد ✅';
      case RequestStatus.rejected:
        return 'مرفوض ❌';
      case RequestStatus.cancelled:
        return 'ملغي 🚫';
    }
  }
}

enum LeaveType {
  annual,
  sick,
  casual,
  unpaid,
  paternity,
  bereavement,
  compOff,
  weeklyRest;

  String get labelAr {
    switch (this) {
      case LeaveType.annual:
        return 'إجازة سنوية اعتيادية';
      case LeaveType.sick:
        return 'إجازة مرضية (بتقرير طبي)';
      case LeaveType.casual:
        return 'إجازة عارضة';
      case LeaveType.unpaid:
        return 'إجازة بدون راتب';
      case LeaveType.paternity:
        return 'إجازة رعاية / أبوة';
      case LeaveType.bereavement:
        return 'إجازة وفاة / حداد';
      case LeaveType.compOff:
        return 'بدل راحة (تعويض)';
      case LeaveType.weeklyRest:
        return 'راحة أسبوعية';
    }
  }
}

class LeaveRequest {
  final String id;
  final String employeeId;
  final String? branchId;
  final String? branchName;
  final LeaveType type;
  final DateTime startDate;
  final DateTime endDate;
  final int daysCount;
  final String reason;
  final RequestStatus status;
  final String? adminNote;
  final DateTime createdAt;

  const LeaveRequest({
    required this.id,
    required this.employeeId,
    this.branchId,
    this.branchName,
    required this.type,
    required this.startDate,
    required this.endDate,
    required this.daysCount,
    required this.reason,
    this.status = RequestStatus.pending,
    this.adminNote,
    required this.createdAt,
  });

  Map<String, dynamic> toJson() => {
    'id': id,
    'employeeId': employeeId,
    'branchId': branchId,
    'branchName': branchName,
    'type': 'leave',
    'leaveType': type.name,
    'subType': type.name,
    'startDate': startDate.toIso8601String().split('T')[0],
    'endDate': endDate.toIso8601String().split('T')[0],
    'daysCount': daysCount,
    'reason': reason,
    'status': status.name,
    'adminNote': adminNote,
    'createdAt': createdAt.toIso8601String(),
  };

  factory LeaveRequest.fromJson(Map<String, dynamic> json) => LeaveRequest(
    id: json['id'] as String,
    employeeId: json['employeeId'] as String? ?? '',
    branchId: json['branchId'] as String?,
    branchName: json['branchName'] as String?,
    type: LeaveType.values.firstWhere(
      (e) =>
          e.name == json['leaveType'] ||
          e.name == json['type'] ||
          e.name == json['subType'],
      orElse: () => LeaveType.annual,
    ),
    startDate: DateTime.parse(json['startDate'] as String),
    endDate: DateTime.parse(json['endDate'] as String),
    daysCount: (json['daysCount'] as num).toInt(),
    reason: json['reason'] as String? ?? '',
    status: RequestStatus.values.firstWhere(
      (e) => e.name == json['status'],
      orElse: () => RequestStatus.pending,
    ),
    adminNote: json['adminNote'] as String?,
    createdAt: DateTime.parse(json['createdAt'] as String),
  );
}

class PermissionRequest {
  final String id;
  final String employeeId;
  final String? branchId;
  final String? branchName;
  final DateTime date;
  final String exitTime;
  final String returnTime;
  final double hours;
  final bool isDeducted;
  final bool isExceptional;
  final String? permType;
  final String? compensationType;
  final String reason;
  final RequestStatus status;
  final String? adminNote;
  final String? cancellationReason;
  final String? cancellationMode;
  final int decisionRevision;
  final DateTime? updatedAt;
  final DateTime? cancelledAt;
  final DateTime createdAt;

  const PermissionRequest({
    required this.id,
    required this.employeeId,
    this.branchId,
    this.branchName,
    required this.date,
    required this.exitTime,
    required this.returnTime,
    required this.hours,
    this.isDeducted = false,
    this.isExceptional = false,
    this.permType,
    this.compensationType,
    required this.reason,
    this.status = RequestStatus.pending,
    this.adminNote,
    this.cancellationReason,
    this.cancellationMode,
    this.decisionRevision = 0,
    this.updatedAt,
    this.cancelledAt,
    required this.createdAt,
  });

  Map<String, dynamic> toJson() {
    final cleanDate = date.toIso8601String().split('T')[0];
    return {
      'id': id,
      'employeeId': employeeId,
      'branchId': branchId,
      'branchName': branchName,
      'type': 'permission',
      if (permType != null) 'permType': permType,
      if (compensationType != null) 'compensationType': compensationType,
      'date': cleanDate,
      'exitTime': exitTime,
      'returnTime': returnTime,
      'startTime': exitTime,
      'endTime': returnTime,
      'hours': hours,
      'isDeducted': isDeducted,
      'isExceptional': isExceptional,
      'reason': reason,
      'status': status.name,
      'adminNote': adminNote,
      if (cancellationReason != null) 'cancellationReason': cancellationReason,
      if (cancellationMode != null) 'cancellationMode': cancellationMode,
      if (decisionRevision > 0) 'decisionRevision': decisionRevision,
      if (updatedAt != null) 'updatedAt': updatedAt!.toIso8601String(),
      if (cancelledAt != null) 'cancelledAt': cancelledAt!.toIso8601String(),
      'createdAt': createdAt.toIso8601String(),
    };
  }

  factory PermissionRequest.fromJson(Map<String, dynamic> json) =>
      PermissionRequest(
        id: json['id'] as String? ?? '',
        employeeId: json['employeeId'] as String? ?? '',
        branchId: json['branchId'] as String?,
        branchName: json['branchName'] as String?,
        date: DateTime.tryParse(json['date']?.toString() ?? '') ?? DateTime.now(),
        exitTime: json['exitTime']?.toString() ?? json['startTime']?.toString() ?? '00:00',
        returnTime: json['returnTime']?.toString() ?? json['endTime']?.toString() ?? '00:00',
        hours: (json['hours'] as num?)?.toDouble() ?? 1.0,
        isDeducted: json['isDeducted'] as bool? ?? false,
        isExceptional: json['isExceptional'] as bool? ?? false,
        permType: json['permType']?.toString(),
        compensationType: json['compensationType']?.toString(),
        reason: json['reason'] as String? ?? '',
        status: (json['isCancelled'] == true || json['status'] == 'cancelled' || json['status'] == 'waived')
            ? RequestStatus.cancelled
            : RequestStatus.values.firstWhere(
                (e) => e.name == json['status'],
                orElse: () => RequestStatus.pending,
              ),
        adminNote: json['adminNote'] as String?,
        cancellationReason: json['cancellationReason']?.toString(),
        cancellationMode: json['cancellationMode']?.toString(),
        decisionRevision: (json['decisionRevision'] as num?)?.toInt() ?? 0,
        updatedAt: DateTime.tryParse((json['decisionUpdatedAt'] ?? json['updatedAt'] ?? '').toString()),
        cancelledAt: DateTime.tryParse((json['cancelledAt'] ?? '').toString()),
        createdAt: DateTime.tryParse(json['createdAt']?.toString() ?? '') ?? DateTime.now(),
      );
}

enum LoanType {
  cash,
  medicine;

  String get labelAr =>
      this == LoanType.cash ? 'سلفة نقدية' : 'مشتريات علاج / أدوية آجل';
}

class LoanRequest {
  final String id;
  final String employeeId;
  final String? branchId;
  final String? branchName;
  final double amount;
  final LoanType loanType;
  final String rawType; // 'loan' | 'meds'
  final bool isInstallment;
  final int installmentsCount;
  final double monthlyDeduction;
  final double paidAmount;
  final double remainingAmount;
  final String? startMonth;
  final String reason;
  final RequestStatus status;
  final String? adminNote;
  final bool isPaid;
  final List<Map<String, dynamic>> paymentsHistory;
  final List<Map<String, dynamic>> deferralsLog;
  final DateTime createdAt;

  const LoanRequest({
    required this.id,
    required this.employeeId,
    this.branchId,
    this.branchName,
    required this.amount,
    required this.loanType,
    this.rawType = 'loan',
    bool? isInstallment,
    required this.installmentsCount,
    required this.monthlyDeduction,
    this.paidAmount = 0.0,
    double? remainingAmount,
    this.startMonth,
    required this.reason,
    this.status = RequestStatus.pending,
    this.adminNote,
    this.isPaid = false,
    this.paymentsHistory = const [],
    this.deferralsLog = const [],
    required this.createdAt,
  }) : remainingAmount = remainingAmount ?? (amount - paidAmount),
       isInstallment = isInstallment ?? (installmentsCount > 1);

  Map<String, dynamic> toJson() => {
    'id': id,
    'employeeId': employeeId,
    'branchId': branchId,
    'branchName': branchName,
    'type': loanType == LoanType.medicine ? 'meds' : (rawType.isNotEmpty ? rawType : 'loan'),
    'date': createdAt.toIso8601String().split('T')[0],
    'amount': amount,
    'totalAmount': amount,
    'loanType': isInstallment ? 'installment' : 'monthly',
    'isMedicine': loanType == LoanType.medicine,
    'isInstallment': isInstallment,
    'installmentsCount': installmentsCount,
    'monthsCount': installmentsCount,
    'monthlyDeduction': monthlyDeduction,
    'paidAmount': paidAmount,
    'remainingAmount': remainingAmount,
    'startMonth': startMonth,
    'dueMonth': startMonth,
    'reason': reason,
    'notes': reason,
    'status': status.name,
    'isPaid': isPaid,
    if (paymentsHistory.isNotEmpty) 'paymentsHistory': paymentsHistory,
    if (deferralsLog.isNotEmpty) 'deferralsLog': deferralsLog,
    'adminNote': adminNote,
    'createdAt': createdAt.toIso8601String(),
  };

  factory LoanRequest.fromJson(Map<String, dynamic> json) {
    final amt = (json['amount'] as num?)?.toDouble() ??
        (json['totalAmount'] as num?)?.toDouble() ??
        0.0;
    final paid = (json['paidAmount'] as num?)?.toDouble() ?? 0.0;
    final rem = (json['remainingAmount'] as num?)?.toDouble() ?? (amt - paid);
    final months = (json['monthsCount'] as num?)?.toInt() ??
        (json['installmentsCount'] as num?)?.toInt() ??
        1;
    final rawType = (json['type'] ?? json['requestType'] ?? 'loan').toString().toLowerCase();
    final rawLt = (json['loanType'] ?? '').toString().toLowerCase();
    final isMed = json['isMedicine'] == true ||
        rawType == 'meds' ||
        rawType == 'credit_medicine' ||
        rawType == 'medication' ||
        rawLt == 'medicine' ||
        rawLt == 'meds';
    final isInst = json['isInstallment'] == true ||
        rawLt == 'installment' ||
        rawLt == 'installments' ||
        months > 1;

    return LoanRequest(
      id: json['id'] as String? ?? '',
      employeeId: json['employeeId'] as String? ?? '',
      branchId: json['branchId'] as String?,
      branchName: json['branchName'] as String?,
      amount: amt,
      loanType: isMed ? LoanType.medicine : LoanType.cash,
      rawType: isMed ? 'meds' : 'loan',
      isInstallment: isInst,
      installmentsCount: months,
      monthlyDeduction: (json['monthlyDeduction'] as num?)?.toDouble() ?? amt,
      paidAmount: paid,
      remainingAmount: rem,
      startMonth: (json['dueMonth'] ?? json['firstInstallmentMonth'] ?? json['startMonth']) as String?,
      reason: (json['reason'] ?? json['notes'] ?? '') as String,
      status: RequestStatus.values.firstWhere(
        (e) => e.name == json['status'],
        orElse: () => RequestStatus.pending,
      ),
      adminNote: json['adminNote'] as String?,
      isPaid: json['isPaid'] == true || json['status']?.toString().toLowerCase() == 'paid',
      paymentsHistory: (json['paymentsHistory'] is List)
          ? (json['paymentsHistory'] as List)
              .whereType<Map>()
              .map((e) => Map<String, dynamic>.from(e))
              .toList()
          : const [],
      deferralsLog: (json['deferralsLog'] is List)
          ? (json['deferralsLog'] as List)
              .whereType<Map>()
              .map((e) => Map<String, dynamic>.from(e))
              .toList()
          : const [],
      createdAt: json['createdAt'] != null
          ? DateTime.tryParse(json['createdAt'].toString()) ?? DateTime.now()
          : DateTime.now(),
    );
  }
}

class ShiftSwapRequest {
  final String id;
  final String employeeId;
  final String employeeName;
  final DateTime shiftDate;
  final String targetEmployeeId;
  final String targetEmployeeName;
  final String branchId;
  final String branchName;
  final String reason;
  final RequestStatus status;
  final String? adminNote;
  final DateTime createdAt;

  const ShiftSwapRequest({
    required this.id,
    required this.employeeId,
    required this.employeeName,
    required this.shiftDate,
    required this.targetEmployeeId,
    required this.targetEmployeeName,
    required this.branchId,
    required this.branchName,
    required this.reason,
    this.status = RequestStatus.pending,
    this.adminNote,
    required this.createdAt,
  });

  Map<String, dynamic> toJson() {
    final cleanShiftDate = shiftDate.toIso8601String().split('T')[0];
    return {
      'id': id,
      'employeeId': employeeId,
      'employeeName': employeeName,
      'type': 'swap',
      'date': cleanShiftDate,
      'shiftDate': cleanShiftDate,
      'requesterDate': cleanShiftDate,
      'targetEmployeeId': targetEmployeeId,
      'targetEmployeeName': targetEmployeeName,
      'targetEmpId': targetEmployeeId,
      'targetEmpName': targetEmployeeName,
      'branchId': branchId,
      'branchName': branchName,
      'reason': reason,
      'status': status.name,
      'adminNote': adminNote,
      'createdAt': createdAt.toIso8601String(),
    };
  }

  factory ShiftSwapRequest.fromJson(Map<String, dynamic> json) =>
      ShiftSwapRequest(
        id: json['id'] as String,
        employeeId: json['employeeId'] as String? ?? '',
        employeeName: json['employeeName'] as String? ?? '',
        shiftDate: DateTime.tryParse(json['shiftDate']?.toString() ?? json['date']?.toString() ?? json['requesterDate']?.toString() ?? '') ?? DateTime.now(),
        targetEmployeeId: json['targetEmployeeId']?.toString() ?? json['targetEmpId']?.toString() ?? '',
        targetEmployeeName: json['targetEmployeeName']?.toString() ?? json['targetEmpName']?.toString() ?? '',
        branchId: json['branchId'] as String? ?? '',
        branchName: json['branchName'] as String? ?? '',
        reason: json['reason'] as String? ?? '',
        status: RequestStatus.values.firstWhere(
          (e) => e.name == json['status'],
          orElse: () => RequestStatus.pending,
        ),
        adminNote: json['adminNote'] as String?,
        createdAt: DateTime.tryParse(json['createdAt']?.toString() ?? '') ?? DateTime.now(),
      );
}

class MissedPunchRequest {
  final String id;
  final String employeeId;
  final DateTime punchDate;
  final String punchType; // 'in' | 'out' | 'both'
  final String checkIn;
  final String checkOut;
  final String branchId;
  final String? branchName;
  final String reason;
  final RequestStatus status;
  final String? adminNote;
  final DateTime createdAt;

  const MissedPunchRequest({
    required this.id,
    required this.employeeId,
    required this.punchDate,
    this.punchType = 'both',
    required this.checkIn,
    required this.checkOut,
    required this.branchId,
    this.branchName,
    required this.reason,
    this.status = RequestStatus.pending,
    this.adminNote,
    required this.createdAt,
  });

  Map<String, dynamic> toJson() {
    final cleanPunchDate = punchDate.toIso8601String().split('T')[0];
    return {
      'id': id,
      'employeeId': employeeId,
      'type': 'missed_punch',
      'date': cleanPunchDate,
      'punchDate': cleanPunchDate,
      'punchType': punchType,
      'checkIn': checkIn,
      'checkOut': checkOut,
      'timeIn': checkIn,
      'timeOut': checkOut,
      'branchId': branchId,
      'branchName': branchName,
      'reason': reason,
      'status': status.name,
      'adminNote': adminNote,
      'createdAt': createdAt.toIso8601String(),
    };
  }

  factory MissedPunchRequest.fromJson(Map<String, dynamic> json) =>
      MissedPunchRequest(
        id: json['id'] as String,
        employeeId: json['employeeId'] as String? ?? '',
        punchDate: DateTime.tryParse(json['punchDate']?.toString() ?? json['date']?.toString() ?? '') ?? DateTime.now(),
        punchType: json['punchType'] as String? ?? 'both',
        checkIn: json['checkIn']?.toString() ?? json['timeIn']?.toString() ?? '',
        checkOut: json['checkOut']?.toString() ?? json['timeOut']?.toString() ?? '',
        branchId: json['branchId'] as String? ?? '',
        branchName: json['branchName'] as String?,
        reason: json['reason'] as String? ?? '',
        status: RequestStatus.values.firstWhere(
          (e) => e.name == json['status'],
          orElse: () => RequestStatus.pending,
        ),
        adminNote: json['adminNote'] as String?,
        createdAt: DateTime.tryParse(json['createdAt']?.toString() ?? '') ?? DateTime.now(),
      );
}

class ResignationRequest {
  final String id;
  final String employeeId;
  final DateTime submissionDate;
  final DateTime? requestDate;
  final DateTime lastWorkingDay;
  final String reason;
  final String handoverNotes;
  final bool noticePeriodServed;
  final RequestStatus status;
  final String? adminNote;
  final DateTime createdAt;

  const ResignationRequest({
    required this.id,
    required this.employeeId,
    DateTime? submissionDate,
    this.requestDate,
    required this.lastWorkingDay,
    required this.reason,
    this.handoverNotes = '',
    this.noticePeriodServed = true,
    this.status = RequestStatus.pending,
    this.adminNote,
    required this.createdAt,
  }) : submissionDate = submissionDate ?? requestDate ?? createdAt;

  Map<String, dynamic> toJson() {
    final cleanSubDate = submissionDate.toIso8601String().split('T')[0];
    final cleanLastDay = lastWorkingDay.toIso8601String().split('T')[0];
    return {
      'id': id,
      'employeeId': employeeId,
      'type': 'resignation',
      'date': cleanSubDate,
      'submissionDate': cleanSubDate,
      'lastWorkingDay': cleanLastDay,
      'requestedLastWorkingDate': cleanLastDay,
      'noticePeriodServed': noticePeriodServed,
      'reason': reason,
      'handoverNotes': handoverNotes,
      'status': status.name,
      'adminNote': adminNote,
      'createdAt': createdAt.toIso8601String(),
    };
  }

  factory ResignationRequest.fromJson(Map<String, dynamic> json) =>
      ResignationRequest(
        id: json['id'] as String,
        employeeId: json['employeeId'] as String? ?? '',
        submissionDate: DateTime.tryParse(json['submissionDate']?.toString() ?? json['date']?.toString() ?? '') ?? DateTime.now(),
        lastWorkingDay: DateTime.tryParse(json['lastWorkingDay']?.toString() ?? json['requestedLastWorkingDate']?.toString() ?? '') ?? DateTime.now().add(const Duration(days: 30)),
        reason: json['reason'] as String? ?? '',
        handoverNotes: json['handoverNotes'] as String? ?? '',
        status: RequestStatus.values.firstWhere(
          (e) => e.name == json['status'],
          orElse: () => RequestStatus.pending,
        ),
        adminNote: json['adminNote'] as String?,
        createdAt: DateTime.tryParse(json['createdAt']?.toString() ?? '') ?? DateTime.now(),
      );
}
