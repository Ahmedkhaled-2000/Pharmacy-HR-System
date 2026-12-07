import 'dart:convert';
import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter_local_notifications/flutter_local_notifications.dart';
import 'package:flutter_tts/flutter_tts.dart';
import 'app_realtime_socket_service.dart';

/// ⚡ محرك التنبيهات اللحظية والإشعارات لنظام النواقص والمشتريات (Outstock Realtime Service)
class OutstockRealtimeService {
  OutstockRealtimeService._();
  static final OutstockRealtimeService instance = OutstockRealtimeService._();

  static const String outstockChannelId = 'pharma_outstock_channel';
  static const String outstockChannelName = 'إشعارات نواقص الأدوية والمشتريات';
  static const String outstockChannelDesc =
      'تنبيهات لحظية عند إرسال طلبات الفروع واستقبال قرارات إدارة المشتريات';

  final FlutterLocalNotificationsPlugin _notificationsPlugin =
      FlutterLocalNotificationsPlugin();

  FlutterTts? _tts;
  bool _isInitialized = false;

  /// تهيئة القنوات الصوتية والإشعارات اللحظية
  Future<void> initialize() async {
    if (_isInitialized) return;

    try {
      final androidImplementation = _notificationsPlugin
          .resolvePlatformSpecificImplementation<
              AndroidFlutterLocalNotificationsPlugin>();

      if (androidImplementation != null) {
        final androidChannel = AndroidNotificationChannel(
          outstockChannelId,
          outstockChannelName,
          description: outstockChannelDesc,
          importance: Importance.max,
          playSound: true,
          enableVibration: true,
          vibrationPattern: Int64List.fromList([0, 250, 150, 250, 150, 400]),
        );
        await androidImplementation.createNotificationChannel(androidChannel);
      }

      // تهيئة المحرك الصوتي لتنبيهات الطوارئ والطلبات العاجلة في الخلفية
      Future.microtask(() async {
        try {
          _tts = FlutterTts();
          await _tts?.setLanguage('ar');
          await _tts?.setSpeechRate(0.5);
          await _tts?.setVolume(1.0);
          await _tts?.setPitch(1.0);
        } catch (ttsErr) {
          debugPrint('⚠️ [OutstockRealtime] TTS Notice: $ttsErr');
        }
      });

      // ربط الاستماع بأحداث الـ Socket
      AppRealtimeSocketService.instance.addListener(_handleSocketEvent);

      _isInitialized = true;
      debugPrint('⚡ [OutstockRealtime] Initialized & listening to socket events');
    } catch (e) {
      debugPrint('⚠️ [OutstockRealtime] Initialization error: $e');
    }
  }

  /// معالجة أحداث السوكيت الواردة
  void _handleSocketEvent(String eventName, dynamic data) {
    try {
      Map<String, dynamic> payload = {};
      if (data is Map<String, dynamic>) {
        payload = data;
      } else if (data is Map) {
        payload = Map<String, dynamic>.from(data);
      } else if (data is String) {
        try {
          payload = Map<String, dynamic>.from(jsonDecode(data));
        } catch (_) {}
      }

      switch (eventName) {
        case 'outstock:order_created':
          _onOrderCreated(payload);
          break;
        case 'outstock:item_status_updated':
        case 'outstock:items_status_updated':
        case 'outstock:branch_order_replied':
          _onItemStatusUpdated(payload);
          break;
        case 'outstock:urgent_order':
          _onUrgentOrder(payload);
          break;
        default:
          break;
      }
    } catch (e) {
      debugPrint('⚠️ [OutstockRealtime] Error handling event $eventName: $e');
    }
  }

  /// 1. إشعار وصول طلب جديد لإدارة المشتريات / مسؤول مستحضرات التجميل
  Future<void> _onOrderCreated(Map<String, dynamic> data) async {
    final branchName = data['branch_name'] ?? data['branchName'] ?? 'صيدلية الفرع';
    final customerName = data['customer_name'] ?? data['customerName'] ?? '';
    final isUrgent = data['is_urgent'] == true || data['urgency'] == 'urgent' || data['urgency'] == 'critical';
    final itemsCount = data['items_count'] ?? data['itemsCount'] ?? (data['items'] is List ? (data['items'] as List).length : 1);
    final isCosmetics = data['category'] == 'cosmetics' || data['category_scope'] == 'cosmetics';

    final title = isUrgent
        ? '🚨 طلب عاجل جداً وارد من $branchName!'
        : (isCosmetics
            ? '💄 طلب مستحضرات تجميل جديد من $branchName'
            : '📦 طلب نواقص جديد وارد من $branchName');

    final body = customerName.isNotEmpty
        ? 'طلب للعميل ($customerName) يتضمن ($itemsCount أصناف). انقر للرد الفوري.'
        : 'طلب لمخزون الفرع يتضمن ($itemsCount أصناف). انقر للرد الفوري.';

    await showOutstockNotification(
      id: DateTime.now().millisecondsSinceEpoch % 100000,
      title: title,
      body: body,
      isUrgent: isUrgent,
      payload: 'outstock:procurement_orders',
    );

    if (isUrgent) {
      await playUrgentChime();
    }
  }

  /// 2. إشعار الصيدلية بقرار ورد إدارة المشتريات على الصنف (متوفر / قيد التجهيز / غير متوفر)
  Future<void> _onItemStatusUpdated(Map<String, dynamic> data) async {
    final medName = data['medicationName'] ?? data['medication_name'] ?? data['name'] ?? 'الصنف المطلوب';
    final action = data['action'] ?? data['item_status'] ?? data['status'] ?? 'pending';
    final repliedBy = data['repliedBy'] ?? data['replied_by'] ?? 'إدارة المشتريات';

    String title;
    String body;
    bool isPositive = false;

    if (action == 'available' || action == 'available_by_procurement') {
      title = '✅ تم توفير الصنف: $medName';
      body = 'أفادت $repliedBy بتوفير الصنف وجاهزيته للتسليم للعميل بالفرع.';
      isPositive = true;
    } else if (action == 'in_preparation') {
      title = '🚚 الصنف قيد التجهيز: $medName';
      body = 'تم حجز الصنف من قبل المشتريات وهو قيد التوريد والشحن للفرع.';
    } else if (action == 'unavailable' || action == 'unavailable_in_market') {
      title = '❌ الصنف غير متوفر بالسوق: $medName';
      body = 'تم شطب الصنف لعدم توفره بالسوق. يرجى مراجعة البدائل المقترحة مع العميل.';
    } else {
      title = '🔔 تحديث على طلب: $medName';
      body = 'تم تحديث حالة الصنف من قبل $repliedBy.';
    }

    await showOutstockNotification(
      id: DateTime.now().millisecondsSinceEpoch % 100000,
      title: title,
      body: body,
      isUrgent: false,
      payload: 'outstock:pharmacy_orders',
    );

    // اهتزاز ناعم لتأكيد التحديث
    if (isPositive) {
      HapticFeedback.mediumImpact();
    } else {
      HapticFeedback.lightImpact();
    }
  }

  /// 3. إشعار بنبض واهتزاز مكثف للطلب الحرج جداً لمريض طوارئ
  Future<void> _onUrgentOrder(Map<String, dynamic> data) async {
    final branchName = data['branch_name'] ?? data['branchName'] ?? 'أحد الفروع';
    final medName = data['medication_name'] ?? data['medicationName'] ?? 'دواء حرج';

    await showOutstockNotification(
      id: DateTime.now().millisecondsSinceEpoch % 100000,
      title: '🚨🚨 نداء استعجال فوري من $branchName!',
      body: 'مطلوب توفير دواء حرج لمريض: ($medName) في أسرع وقت.',
      isUrgent: true,
      payload: 'outstock:procurement_orders',
    );

    await playUrgentChime();
  }

  /// إظهار إشعار النظام المخصص لنظام النواقص
  Future<void> showOutstockNotification({
    required int id,
    required String title,
    required String body,
    bool isUrgent = false,
    String? payload,
  }) async {
    try {
      await initialize();

      final androidDetails = AndroidNotificationDetails(
        outstockChannelId,
        outstockChannelName,
        channelDescription: outstockChannelDesc,
        importance: Importance.max,
        priority: Priority.high,
        playSound: true,
        enableVibration: true,
        icon: '@drawable/ic_stat_pharma',
        styleInformation: BigTextStyleInformation(
          body,
          contentTitle: title,
        ),
      );

      final details = NotificationDetails(android: androidDetails);

      await _notificationsPlugin.show(
        id: id,
        title: title,
        body: body,
        notificationDetails: details,
        payload: payload,
      );
    } catch (e) {
      debugPrint('⚠️ [OutstockRealtime] Error showing notification: $e');
    }
  }

  /// نغمة واهتزاز عالي الأهمية للطلبات الحرجة
  Future<void> playUrgentChime() async {
    try {
      HapticFeedback.heavyImpact();
      await Future.delayed(const Duration(milliseconds: 150));
      HapticFeedback.heavyImpact();
      await Future.delayed(const Duration(milliseconds: 150));
      HapticFeedback.heavyImpact();

      // نداء صوتي خفيف إذا كان متاحاً
      await _tts?.speak('طلب دواء عاجل');
    } catch (_) {}
  }
}
