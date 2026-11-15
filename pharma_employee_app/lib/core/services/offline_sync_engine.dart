import 'dart:async';
import 'dart:convert';
import 'package:crypto/crypto.dart';
import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:hive_flutter/hive_flutter.dart';
import '../network/api_client.dart';
import 'security_service.dart';

/// 📦 موديل عنصر طابور الأوفلاين الذري غير المتصل
class OfflineQueueItem {
  final String id;
  final String type; // 'punch' | 'request' | 'face'
  final String actionType; // 'start_shift', 'stop_shift', 'break_start', 'break_end', 'leave', etc.
  final String endpoint; // '/punches/record' or '/requests/submit'
  final Map<String, dynamic> payload;
  final int createdAtEpoch;
  final String dateStr;
  final String timeStr;
  final String title;
  final String idempotencyKey;
  int retryCount;
  String status; // 'pending' | 'syncing' | 'synced' | 'failed'
  String? lastError;

  OfflineQueueItem({
    required this.id,
    required this.type,
    required this.actionType,
    required this.endpoint,
    required this.payload,
    required this.createdAtEpoch,
    required this.dateStr,
    required this.timeStr,
    required this.title,
    required this.idempotencyKey,
    this.retryCount = 0,
    this.status = 'pending',
    this.lastError,
  });

  Map<String, dynamic> toMap() {
    return {
      'id': id,
      'type': type,
      'actionType': actionType,
      'endpoint': endpoint,
      'payload': payload,
      'createdAtEpoch': createdAtEpoch,
      'dateStr': dateStr,
      'timeStr': timeStr,
      'title': title,
      'idempotencyKey': idempotencyKey,
      'retryCount': retryCount,
      'status': status,
      'lastError': lastError,
    };
  }

  factory OfflineQueueItem.fromMap(Map<dynamic, dynamic> map) {
    return OfflineQueueItem(
      id: map['id']?.toString() ?? '',
      type: map['type']?.toString() ?? 'punch',
      actionType: map['actionType']?.toString() ?? '',
      endpoint: map['endpoint']?.toString() ?? '/punches/record',
      payload: Map<String, dynamic>.from(map['payload'] as Map? ?? {}),
      createdAtEpoch: (map['createdAtEpoch'] as num?)?.toInt() ?? DateTime.now().millisecondsSinceEpoch,
      dateStr: map['dateStr']?.toString() ?? '',
      timeStr: map['timeStr']?.toString() ?? '',
      title: map['title']?.toString() ?? 'إجراء غير متصل',
      idempotencyKey: map['idempotencyKey']?.toString() ?? '',
      retryCount: (map['retryCount'] as num?)?.toInt() ?? 0,
      status: map['status']?.toString() ?? 'pending',
      lastError: map['lastError']?.toString(),
    );
  }
}

/// ⚙️ محرك الطابور والمزامنة غير المتصلة بالإنترنت (Enterprise Offline Sync Engine)
class OfflineSyncEngine {
  OfflineSyncEngine._();
  static final OfflineSyncEngine instance = OfflineSyncEngine._();

  static const String boxName = 'offline_outbox_box';
  Box<Map>? _box;
  bool _isInitialized = false;
  bool _isSyncing = false;

  final ValueNotifier<int> pendingCountNotifier = ValueNotifier<int>(0);
  final ValueNotifier<bool> isSyncingNotifier = ValueNotifier<bool>(false);
  final StreamController<OfflineQueueItem> _syncedItemController = StreamController<OfflineQueueItem>.broadcast();
  Stream<OfflineQueueItem> get onSyncedItem => _syncedItemController.stream;

  /// تهيئة المحرك وفتح صندوق Hive المشفر
  Future<void> initialize() async {
    if (_isInitialized && _box != null && _box!.isOpen) return;

    try {
      final cipherKey = await SecurityService.instance.getOrCreateMasterCipherKey();
      _box = await Hive.openBox<Map>(
        boxName,
        encryptionCipher: HiveAesCipher(cipherKey),
      );
    } catch (e) {
      debugPrint('🛡️ [OfflineSyncEngine] Fallback to unencrypted Hive box due to: $e');
      _box = await Hive.openBox<Map>(boxName);
    }

    _isInitialized = true;
    _updatePendingCount();
    debugPrint('🚀 [OfflineSyncEngine] تم تهيئة محرك الأوفلاين بنجاح. العناصر المعلقة: ${_box?.length ?? 0}');
  }

  void _updatePendingCount() {
    if (_box == null || !_box!.isOpen) {
      pendingCountNotifier.value = 0;
      return;
    }
    final pending = _box!.values.where((item) {
      final st = item['status']?.toString();
      return st == 'pending' || st == 'failed' || st == 'syncing';
    }).length;
    pendingCountNotifier.value = pending;
  }

  /// توليد مفتاح بصمة عدم التكرار (Idempotency Key)
  static String generateIdempotencyKey({
    required String employeeId,
    required String actionType,
    required String dateStr,
    required String timeStr,
    required int epoch,
  }) {
    final raw = '$employeeId-$actionType-$dateStr-$timeStr-$epoch';
    return sha256.convert(utf8.encode(raw)).toString();
  }

  /// ➕ إدراج بصمة دوام في طابور الأوفلاين
  Future<OfflineQueueItem> enqueuePunch({
    required String employeeId,
    required String employeeCode,
    required String employeeName,
    required String branchId,
    required String? branchName,
    required String actionType,
    required String timeStr,
    required String dateStr,
    String? punchType,
    String? photoUrl,
    String? requestId,
    Map<String, dynamic>? extraFields,
  }) async {
    await initialize();
    final now = DateTime.now();
    final epoch = now.millisecondsSinceEpoch;
    final id = 'punch_offline_${epoch}_${now.microsecond}';
    final idempotencyKey = generateIdempotencyKey(
      employeeId: employeeId,
      actionType: actionType,
      dateStr: dateStr,
      timeStr: timeStr,
      epoch: epoch,
    );

    String actionArabicTitle;
    switch (actionType) {
      case 'start_shift':
        actionArabicTitle = 'تسجيل حضور وبدء الوردية';
        break;
      case 'stop_shift':
        actionArabicTitle = 'تسجيل انصراف وإنهاء الوردية';
        break;
      case 'break_start':
        actionArabicTitle = 'بدء استراحة (بريك)';
        break;
      case 'break_end':
        actionArabicTitle = 'استئناف العمل وإنهاء البريك';
        break;
      default:
        actionArabicTitle = 'حركة بصمة دوام';
    }

    final payload = {
      'employeeId': employeeId,
      'employeeCode': employeeCode,
      'employeeName': employeeName,
      'branchId': branchId,
      'branchName': branchName,
      'actionType': actionType,
      'time': timeStr,
      'date': dateStr,
      'source': 'kiosk',
      'verifyType': punchType == 'biometric_face' ? 'KIOSK_FACE' : 'KIOSK_OFFLINE_SYNC',
      'deviceLocalEpoch': epoch,
      'idempotencyKey': idempotencyKey,
      'isOfflineSync': true,
      'punchType': ?punchType,
      'photoUrl': ?photoUrl,
      'requestId': ?requestId,
      ...?extraFields,
    };

    final item = OfflineQueueItem(
      id: id,
      type: 'punch',
      actionType: actionType,
      endpoint: 'punches/record',
      payload: payload,
      createdAtEpoch: epoch,
      dateStr: dateStr,
      timeStr: timeStr,
      title: '$actionArabicTitle - فرع ${branchName ?? branchId}',
      idempotencyKey: idempotencyKey,
    );

    await _box!.put(id, item.toMap());
    _updatePendingCount();
    debugPrint('📥 [OfflineSyncEngine] تم حفظ البصمة في طابور الأوفلاين: ${item.title} (ID: $id)');
    return item;
  }

  /// ➕ إدراج طلب إداري في طابور الأوفلاين
  Future<OfflineQueueItem> enqueueRequest({
    required String requestType,
    required String reqId,
    required Map<String, dynamic> requestPayload,
    required String title,
  }) async {
    await initialize();
    final now = DateTime.now();
    final epoch = now.millisecondsSinceEpoch;
    final id = 'req_offline_${epoch}_${now.microsecond}';
    final dateStr = '${now.year}-${now.month.toString().padLeft(2, '0')}-${now.day.toString().padLeft(2, '0')}';
    final timeStr = '${now.hour.toString().padLeft(2, '0')}:${now.minute.toString().padLeft(2, '0')}';

    final idempotencyKey = sha256.convert(utf8.encode('req-$reqId-$epoch')).toString();
    final payloadWithKey = Map<String, dynamic>.from(requestPayload);
    if (payloadWithKey['request'] is Map) {
      payloadWithKey['request']['idempotencyKey'] = idempotencyKey;
      payloadWithKey['request']['isOfflineSync'] = true;
      payloadWithKey['request']['offlineCreatedAtEpoch'] = epoch;
    }

    final item = OfflineQueueItem(
      id: id,
      type: 'request',
      actionType: requestType,
      endpoint: 'requests/submit',
      payload: payloadWithKey,
      createdAtEpoch: epoch,
      dateStr: dateStr,
      timeStr: timeStr,
      title: title,
      idempotencyKey: idempotencyKey,
    );

    await _box!.put(id, item.toMap());
    _updatePendingCount();
    debugPrint('📥 [OfflineSyncEngine] تم حفظ الطلب في طابور الأوفلاين: $title (ID: $id)');
    return item;
  }

  /// جلب كافة العناصر المعلقة في الطابور بترتيب زمني صارم (FIFO)
  List<OfflineQueueItem> getPendingItems() {
    if (_box == null || !_box!.isOpen) return [];
    final items = _box!.values
        .map((map) => OfflineQueueItem.fromMap(map))
        .where((item) => item.status == 'pending' || item.status == 'failed' || item.status == 'syncing')
        .toList();
    // ترتيب تسلسلي زمني دقيق: أقدم عنصر أولاً (FIFO)
    items.sort((a, b) => a.createdAtEpoch.compareTo(b.createdAtEpoch));
    return items;
  }

  /// جلب كافة العناصر المعروضة في شاشة التشخيص
  List<OfflineQueueItem> getAllItems() {
    if (_box == null || !_box!.isOpen) return [];
    final items = _box!.values.map((map) => OfflineQueueItem.fromMap(map)).toList();
    items.sort((a, b) => b.createdAtEpoch.compareTo(a.createdAtEpoch)); // الأحدث أولاً للعرض
    return items;
  }

  /// ⚡ تنفيذ المزامنة الفورية لكافة العناصر بالترتيب الزمني (FIFO Processing)
  Future<int> syncAll({bool force = false}) async {
    if (_isSyncing) {
      debugPrint('⏳ [OfflineSyncEngine] هناك عملية مزامنة جارية حالياً، تم تجاهل الاستدعاء المتزامن.');
      return 0;
    }

    await initialize();
    final pendingItems = getPendingItems();
    if (pendingItems.isEmpty) {
      _updatePendingCount();
      return 0;
    }

    _isSyncing = true;
    isSyncingNotifier.value = true;
    int syncedSuccessCount = 0;
    debugPrint('🚀 [OfflineSyncEngine] بدء مزامنة ${pendingItems.length} عنصر معلق في الطابور...');

    final apiClient = ApiClient();

    for (final item in pendingItems) {
      try {
        // تحديث حالة العنصر كـ قيد المزامنة
        item.status = 'syncing';
        await _box!.put(item.id, item.toMap());

        final cleanEndpoint = ApiClient.sanitizePath(item.endpoint);
        final res = await apiClient.post(cleanEndpoint, data: item.payload);

        final bool isSuccess = (res.statusCode == 200 || res.statusCode == 201) &&
            (res.data is Map ? (res.data['success'] != false) : true);

        if (isSuccess) {
          debugPrint('✅ [OfflineSyncEngine] تمت مزامنة العنصر بنجاح: ${item.title} (ID: ${item.id})');
          await _box!.delete(item.id);
          syncedSuccessCount++;
          _syncedItemController.add(item);
        } else {
          // خطأ منطقي من السيرفر
          final errMsg = res.data is Map ? (res.data['error']?.toString() ?? 'خطأ في معالجة السيرفر') : 'كود استجابة ${res.statusCode}';
          // إذا كان مكرراً بالفعل أو تم قبوله مسبقاً، نعتبره منجزاً ونحذفه
          if (errMsg.contains('already') || errMsg.contains('موجود مسبقاً') || errMsg.contains('معتمد') || errMsg.contains('مسجل')) {
            debugPrint('⚠️ [OfflineSyncEngine] العنصر مسجل مسبقاً بالسيرفر، إزالته من الطابور: ${item.id}');
            await _box!.delete(item.id);
            syncedSuccessCount++;
          } else {
            item.status = 'failed';
            item.retryCount++;
            item.lastError = errMsg;
            await _box!.put(item.id, item.toMap());
            if (force || item.retryCount >= 5) {
              continue; // تجاوز العنصر لمزامنة باقي الحركات إذا تم الضغط على مزامنة فورية
            } else {
              debugPrint('❌ [OfflineSyncEngine] توقف الـ FIFO بسبب فشل معالجة السيرفر: $errMsg');
              break;
            }
          }
        }
      } catch (err) {
        final statusCode = err is DioException ? err.response?.statusCode : null;
        final responseData = err is DioException ? err.response?.data : null;
        final errText = responseData is Map ? (responseData['error'] ?? responseData['message'])?.toString() : err.toString();

        // 🛡️ معالجة ذكية لحالات التعارض 409 (حضور مكرر أو انصراف لوردية مغلقة بالفعل)
        final isConflictHandled = statusCode == 409 ||
            (responseData is Map && (responseData['alreadyCheckedIn'] == true || responseData['notCheckedIn'] == true)) ||
            (errText != null && (errText.contains('alreadyCheckedIn') || errText.contains('notCheckedIn') || errText.contains('وردية نشطة') || errText.contains('مسجلة مسبقاً')));

        if (isConflictHandled) {
          debugPrint('⚠️ [OfflineSyncEngine] 409 Resolved: الحركة متطابقة أو مسجلة مسبقاً في السيرفر، تم إزالتها بنجاح: ${item.id}');
          await _box!.delete(item.id);
          syncedSuccessCount++;
          _syncedItemController.add(item);
          continue;
        }

        final isNetworkOutage = err is DioException && (
          err.type == DioExceptionType.connectionTimeout ||
          err.type == DioExceptionType.sendTimeout ||
          err.type == DioExceptionType.receiveTimeout ||
          err.type == DioExceptionType.connectionError
        );

        if (isNetworkOutage) {
          debugPrint('🌐 [OfflineSyncEngine] تعذر الاتصال بالسيرفر أثناء مزامنة ${item.id}: $err');
          item.status = 'failed';
          item.retryCount++;
          item.lastError = 'تعذر الاتصال بالسيرفر (تحقق من اتصال الإنترنت)';
          await _box!.put(item.id, item.toMap());
          // توقف المزامنة عند انقطاع الإنترنت الفعلي لحين عودته
          break;
        } else {
          // استجابة خطأ منطقي من السيرفر (4xx أو 5xx)
          String serverErrMsg = 'خطأ في استجابة السيرفر';
          if (responseData is Map && responseData['error'] != null) {
            serverErrMsg = responseData['error'].toString();
          } else if (statusCode != null) {
            serverErrMsg = 'رفض السيرفر (كود $statusCode)';
          } else {
            serverErrMsg = err.toString().split('\n').first;
          }

          debugPrint('❌ [OfflineSyncEngine] رفض السيرفر للعنصر ${item.id}: $serverErrMsg');
          item.status = 'failed';
          item.retryCount++;
          item.lastError = serverErrMsg;
          await _box!.put(item.id, item.toMap());

          // في حالة فرض المزامنة (force) أو أخطاء الصلاحيات والتحقق الدائمة (400, 403, 422)، نتجاوز العنصر لمتابعة باقي الحركات بدلاً من تجميد الطابور
          if (force || statusCode == 400 || statusCode == 403 || statusCode == 404 || statusCode == 422 || item.retryCount >= 5) {
            continue;
          } else {
            break;
          }
        }
      }
    }

    _isSyncing = false;
    isSyncingNotifier.value = false;
    _updatePendingCount();
    debugPrint('🏁 [OfflineSyncEngine] انتهت جولة المزامنة. عدد العناصر المكتملة: $syncedSuccessCount');
    return syncedSuccessCount;
  }

  /// حذف عنصر يدوياً
  Future<void> deleteItem(String id) async {
    await initialize();
    await _box!.delete(id);
    _updatePendingCount();
  }

  /// تصفير الطابور بالكامل
  Future<void> clearAll() async {
    await initialize();
    await _box!.clear();
    _updatePendingCount();
  }
}
