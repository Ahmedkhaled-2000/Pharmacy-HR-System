import 'package:flutter/foundation.dart';
import 'package:socket_io_client/socket_io_client.dart' as io;

import '../network/api_client.dart';
import '../../data/models/user_model.dart';

/// نوع دالة استقبال أحداث السوكيت الحية
typedef SocketEventCallback = void Function(String eventName, dynamic data);

/// ⚡ محرك الاتصال اللحظي فائق السرعة عبر Socket.io لتحديث البيانات فوراً بدون إعادة تحميل
class AppRealtimeSocketService {
  AppRealtimeSocketService._();
  static final AppRealtimeSocketService instance = AppRealtimeSocketService._();

  io.Socket? _socket;
  final ValueNotifier<bool> isConnected = ValueNotifier<bool>(false);
  final List<SocketEventCallback> _listeners = [];
  UserModel? _currentUser;
  String? _currentToken;

  String? get currentToken => _currentToken;
  UserModel? get currentUser => _currentUser;

  /// بدء الاتصال بالسيرفر
  void connect({required UserModel user, required String token}) {
    if (_socket != null && _socket!.connected && _currentUser?.id == user.id) {
      return;
    }

    disconnect();

    _currentUser = user;
    _currentToken = token;

    final uri = ApiClient.origin;

    try {
      _socket = io.io(
        uri,
        io.OptionBuilder()
            .setTransports(['websocket', 'polling'])
            .enableAutoConnect()
            .enableReconnection()
            .setReconnectionDelay(1000)
            .setReconnectionDelayMax(5000)
            .setReconnectionAttempts(999)
            .setQuery({
              'userId': user.id,
              'employeeId': user.id,
              'employeeCode': user.code,
              'branchId': user.branchId ?? '',
              'role': 'employee',
            })
            .setAuth({'token': token})
            .build(),
      );

      _socket!.onConnect((_) {
        debugPrint('⚡ [Socket.io] Connected to server: $uri');
        isConnected.value = true;

        // الانضمام لغرفة الموظف وغرفة الفرع بالحدث الرسمي المعتمد بالسيرفر (join_room)
        final normalizedRole = user.isSuperAdmin
            ? 'owner'
            : (user.isAdmin ? 'admin' : 'employee');
        _socket!.emit('join_room', {
          'employeeId': user.id,
          'employeeCode': user.code,
          'branchId': user.branchId ?? '',
          'role': normalizedRole,
        });
        _notifyListeners('socket:connected', {
          'employeeId': user.id,
          'employeeCode': user.code,
        });
      });

      _socket!.onDisconnect((_) {
        debugPrint('🔌 [Socket.io] Disconnected from server');
        isConnected.value = false;
      });

      _socket!.onConnectError((err) {
        debugPrint('⚠️ [Socket.io] Connection error: $err');
        isConnected.value = false;
      });

      // 📥 الاستماع للأحداث الحية الأساسية
      const events = [
        'request:updated',
        'request:created',
        'requests:batch_saved',
        'punch:recorded',
        'entity:changed',
        'face:updated',
        'face:deleted',
        'state:updated',
        'kiosk:punch',
        'mobile_permissions:updated',
        'permissions:employee_access_updated',
        'print_bridge:job_status',
        'print_bridge:status',
      ];

      for (final event in events) {
        _socket!.on(event, (data) {
          debugPrint('⚡ [Socket.io Event] Received: $event');
          _notifyListeners(event, data);
        });
      }
    } catch (e) {
      debugPrint('⚠️ [Socket.io] Error initializing socket: $e');
    }
  }

  /// تسجيل مستمع للأحداث الحية
  void addListener(SocketEventCallback callback) {
    if (!_listeners.contains(callback)) {
      _listeners.add(callback);
    }
  }

  /// إلغاء تسجيل المستمع
  void removeListener(SocketEventCallback callback) {
    _listeners.remove(callback);
  }

  void _notifyListeners(String eventName, dynamic data) {
    for (final listener in List<SocketEventCallback>.from(_listeners)) {
      try {
        listener(eventName, data);
      } catch (e) {
        debugPrint('⚠️ [Socket.io] Error in listener callback for $eventName: $e');
      }
    }
  }

  /// إرسال حدث للسيرفر فورياً (مثل بصمة الكشك اللحظية)
  void emit(String event, dynamic data) {
    if (_socket != null && _socket!.connected) {
      _socket!.emit(event, data);
    }
  }

  /// قطع الاتصال مع خيار المسح الكامل لهوية المستخدم ومستمعي الأحداث عند تسجيل الخروج
  void disconnect({bool clearSession = true}) {
    if (_socket != null) {
      _socket!.disconnect();
      _socket!.dispose();
      _socket = null;
    }
    if (clearSession) {
      _currentUser = null;
      _currentToken = null;
      _listeners.clear();
    }
    isConnected.value = false;
  }
}

