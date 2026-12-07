import 'dart:convert';
import 'package:flutter/foundation.dart';
import '../network/api_client.dart';
import 'security_service.dart';

/// 🔔 خدمة إدارة واستدامة حالة الإشعارات ومنع تكرار إطلاق الإشعارات القديمة
class NotificationPersistenceService {
  NotificationPersistenceService._();
  static final NotificationPersistenceService instance = NotificationPersistenceService._();

  final Set<String> _readIds = {};
  final Set<String> _pushedSystemIds = {};
  final Set<String> _deletedIds = {};
  String? _currentEmpCode;
  bool _isLoaded = false;

  bool get isLoaded => _isLoaded;

  /// الحد الأقصى لعمر الإشعار باليوم لإظهاره في شريط هاتف الأندرويد (تجاوز الإشعارات القديمة والسابقة)
  static const int maxSystemNotificationHorizonDays = 7;

  /// تهيئة وتحميل الإشعارات المقروءة والمدفوعة والمحذوفة من Android Keystore
  Future<void> init(String empCode) async {
    if (_isLoaded && _currentEmpCode == empCode) return;
    _currentEmpCode = empCode;

    try {
      final tempRead = <String>{};
      final tempPushed = <String>{};
      final tempDeleted = <String>{};

      final readStr = await SecurityService.instance.read('read_notifs_$empCode');
      if (readStr != null && readStr.isNotEmpty) {
        final List<dynamic> list = jsonDecode(readStr);
        tempRead.addAll(list.map((e) => e.toString()));
      }

      final pushedStr = await SecurityService.instance.read('pushed_sys_notifs_$empCode');
      if (pushedStr != null && pushedStr.isNotEmpty) {
        final List<dynamic> list = jsonDecode(pushedStr);
        tempPushed.addAll(list.map((e) => e.toString()));
      }

      final deletedStr = await SecurityService.instance.read('deleted_notifs_$empCode');
      if (deletedStr != null && deletedStr.isNotEmpty) {
        final List<dynamic> list = jsonDecode(deletedStr);
        tempDeleted.addAll(list.map((e) => e.toString()));
      }

      _readIds.clear();
      _readIds.addAll(tempRead);
      _pushedSystemIds.clear();
      _pushedSystemIds.addAll(tempPushed);
      _deletedIds.clear();
      _deletedIds.addAll(tempDeleted);

      _isLoaded = true;
      debugPrint('🔔 [NotificationService] Loaded persisted notifs for $empCode (read: ${_readIds.length}, deleted: ${_deletedIds.length}, pushed: ${_pushedSystemIds.length})');
    } catch (e) {
      debugPrint('🔔 [NotificationService] Error loading persisted notifications: $e');
    }
  }

  /// فحص هل الإشعار محذوف نهائياً من العرض
  bool isDeleted(String notifId) => _deletedIds.contains(notifId);

  /// فحص هل الإشعار مقروء
  bool isRead(String notifId) => _readIds.contains(notifId);

  /// فحص هل تم دفع الإشعار سابقاً لشريط الهاتف
  bool wasPushed(String notifId) => _pushedSystemIds.contains(notifId);

  /// تحديد إشعار فردي كمقروء وحفظه فوراً
  Future<void> markAsRead(String notifId) async {
    _readIds.add(notifId);
    await _persist();
  }

  /// تحديد مجموعة إشعارات أو جميعها كمقروءة وحفظها ذرياً
  Future<void> markAllAsRead(Iterable<String> notifIds) async {
    _readIds.addAll(notifIds);
    await _persist();
  }

  /// 🗑️ حذف إشعار فردي نهائياً ومنع ظهوره للأبد مع مزامنة الحذف بالسيرفر
  Future<void> deleteNotification(String notifId, [String? employeeCode]) async {
    _deletedIds.add(notifId);
    _readIds.add(notifId);
    await _persist();
    debugPrint('🗑️ [NotificationService] تم حذف الإشعار $notifId نهائياً.');

    _syncDismissToServer([notifId], employeeCode);
  }

  /// 🗑️ حذف قائمة إشعارات أو جميع الإشعارات نهائياً مع مزامنة الحذف بالسيرفر
  Future<void> deleteAllNotifications(Iterable<String> notifIds, [String? employeeCode]) async {
    _deletedIds.addAll(notifIds);
    _readIds.addAll(notifIds);
    await _persist();
    debugPrint('🗑️ [NotificationService] تم حذف ${notifIds.length} إشعار نهائياً.');

    _syncDismissToServer(notifIds.toList(), employeeCode, clearAll: true);
  }

  void _syncDismissToServer(List<String> notifIds, String? employeeCode, {bool clearAll = false}) {
    Future.microtask(() async {
      try {
        final client = ApiClient.instance;
        final rawIds = notifIds.map((id) => id.startsWith('srv_') ? id.substring(4) : id).toList();
        await client.post('/notifications/dismiss', data: {
          'notificationIds': rawIds,
          'employeeCode': employeeCode ?? _currentEmpCode,
          'clearAll': clearAll,
        });
      } catch (e) {
        debugPrint('🔔 [NotificationService] Server dismiss sync notice: $e');
      }
    });
  }

  /// تسجيل دفع إشعار لشريط هاتف الأندرويد لمنع تكراره نهائياً
  Future<void> recordPushed(String notifId) async {
    _pushedSystemIds.add(notifId);
    await _persist();
  }

  /// تسجيل دفعة إشعارات مدفوعة
  Future<void> recordBatchPushed(Iterable<String> notifIds) async {
    _pushedSystemIds.addAll(notifIds);
    await _persist();
  }

  /// فحص هل الإشعار مؤهل للظهور في شريط هاتف الأندرويد
  /// يمنع الإشعارات القديمة من الشهور السابقة التي تتجاوز نافذة الأمان
  bool shouldPushToSystemTray({
    required String notifId,
    required DateTime timestamp,
    required bool isRead,
  }) {
    if (!_isLoaded) return false;
    if (isRead || isDeleted(notifId)) return false;
    if (_pushedSystemIds.contains(notifId)) return false;

    // فحص التاريخ: إذا كان الإشعار أقدم من الأفق المعتمد، لا يزعج الموظف في شريط الهاتف
    final now = DateTime.now();
    final ageDifference = now.difference(timestamp);
    if (ageDifference.inDays > maxSystemNotificationHorizonDays) {
      _pushedSystemIds.add(notifId);
      return false;
    }

    return true;
  }

  /// 🧹 تصفير حالة الذاكرة اللحظية بالكامل عند تسجيل الخروج لمنع تسرب أي إشعار للمستخدم التالي
  Future<void> reset() async {
    _readIds.clear();
    _pushedSystemIds.clear();
    _deletedIds.clear();
    _currentEmpCode = null;
    _isLoaded = false;
    debugPrint('🧹 [NotificationService] Session memory reset completed.');
  }

  Future<void> _persist() async {
    if (_currentEmpCode == null || !_isLoaded) return;
    try {
      final code = _currentEmpCode!;
      await SecurityService.instance.write(
        'read_notifs_$code',
        jsonEncode(_readIds.toList()),
      );
      await SecurityService.instance.write(
        'pushed_sys_notifs_$code',
        jsonEncode(_pushedSystemIds.toList()),
      );
      await SecurityService.instance.write(
        'deleted_notifs_$code',
        jsonEncode(_deletedIds.toList()),
      );
    } catch (e) {
      debugPrint('🔔 [NotificationService] Error persisting notifications: $e');
    }
  }
}

