import 'dart:convert';
import 'package:flutter/foundation.dart';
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

  /// الحد الأقصى لعمر الإشعار باليوم لإظهاره في شريط هاتف الأندرويد (تجاوز الإشعارات القديمة والسابقة)
  static const int maxSystemNotificationHorizonDays = 7;

  /// تهيئة وتحميل الإشعارات المقروءة والمدفوعة والمحذوفة من Android Keystore
  Future<void> init(String empCode) async {
    if (_isLoaded && _currentEmpCode == empCode) return;
    _currentEmpCode = empCode;
    _readIds.clear();
    _pushedSystemIds.clear();
    _deletedIds.clear();

    try {
      final readStr = await SecurityService.instance.read('read_notifs_$empCode');
      if (readStr != null && readStr.isNotEmpty) {
        final List<dynamic> list = jsonDecode(readStr);
        _readIds.addAll(list.map((e) => e.toString()));
      }

      final pushedStr = await SecurityService.instance.read('pushed_sys_notifs_$empCode');
      if (pushedStr != null && pushedStr.isNotEmpty) {
        final List<dynamic> list = jsonDecode(pushedStr);
        _pushedSystemIds.addAll(list.map((e) => e.toString()));
      }

      final deletedStr = await SecurityService.instance.read('deleted_notifs_$empCode');
      if (deletedStr != null && deletedStr.isNotEmpty) {
        final List<dynamic> list = jsonDecode(deletedStr);
        _deletedIds.addAll(list.map((e) => e.toString()));
      }

      _isLoaded = true;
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

  /// 🗑️ حذف إشعار فردي نهائياً ومنع ظهوره للأبد
  Future<void> deleteNotification(String notifId) async {
    _deletedIds.add(notifId);
    _readIds.add(notifId);
    await _persist();
    debugPrint('🗑️ [NotificationService] تم حذف الإشعار $notifId نهائياً.');
  }

  /// 🗑️ حذف قائمة إشعارات أو جميع الإشعارات نهائياً
  Future<void> deleteAllNotifications(Iterable<String> notifIds) async {
    _deletedIds.addAll(notifIds);
    _readIds.addAll(notifIds);
    await _persist();
    debugPrint('🗑️ [NotificationService] تم حذف ${notifIds.length} إشعار نهائياً.');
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
    if (isRead || isDeleted(notifId)) return false;
    if (_pushedSystemIds.contains(notifId)) return false;

    // فحص التاريخ: إذا كان الإشعار أقدم من الأفق المعتمد، لا يزعج الموظف في شريط الهاتف
    final now = DateTime.now();
    final ageDifference = now.difference(timestamp);
    if (ageDifference.inDays > maxSystemNotificationHorizonDays) {
      // إضافته للمدفوعات الصامتة حتى لا يعود نهائياً
      _pushedSystemIds.add(notifId);
      return false;
    }

    return true;
  }

  Future<void> _persist() async {
    if (_currentEmpCode == null) return;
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

