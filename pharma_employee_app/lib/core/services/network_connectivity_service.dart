import 'dart:async';
import 'dart:io';
import 'package:connectivity_plus/connectivity_plus.dart';
import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../network/api_client.dart';
import 'offline_sync_engine.dart';

/// 🌐 حالة الاتصال بالشبكة
enum NetworkStatus {
  online,
  offline,
  syncing,
}

/// 🛰️ خدمة مراقبة الشبكة والاستماع التفاعلي لعودة الإنترنت مع فحص حقيقي (Real Internet Reachability)
class NetworkConnectivityService {
  NetworkConnectivityService._();
  static final NetworkConnectivityService instance = NetworkConnectivityService._();

  final Connectivity _connectivity = Connectivity();
  StreamSubscription<List<ConnectivityResult>>? _subscription;
  Timer? _heartbeatTimer;

  bool _isOnline = true;
  bool _isChecking = false;

  final ValueNotifier<bool> isOnlineNotifier = ValueNotifier<bool>(true);
  final StreamController<bool> _connectivityController = StreamController<bool>.broadcast();
  Stream<bool> get onConnectivityChanged => _connectivityController.stream;

  bool get isOnline => _isOnline;

  /// تهيئة وبدء الاستماع التفاعلي لتغيرات الشبكة بدون حظر إقلاع التطبيق
  Future<void> initialize({VoidCallback? onInternetRestored}) async {
    // 1. فحص واجهة الشبكة المحلية فورياً ثم فحص الخادم بالخلفية بدون حظر
    try {
      final results = await _connectivity
          .checkConnectivity()
          .timeout(const Duration(milliseconds: 500));
      final hasInterface = results.any((r) => r != ConnectivityResult.none);
      _setOnlineStatus(hasInterface);
    } catch (_) {}

    unawaited(checkConnectivity(triggerSyncIfOnline: false));

    // 2. الاستماع لتغيرات واجهة الشبكة (Wi-Fi, Mobile Data, None)
    _subscription?.cancel();
    _subscription = _connectivity.onConnectivityChanged.listen((results) async {
      final hasInterface = results.any((r) => r != ConnectivityResult.none);
      debugPrint('📡 [NetworkWatcher] تغيرت واجهة الشبكة: $results | HasInterface: $hasInterface');

      if (!hasInterface) {
        _setOnlineStatus(false);
      } else {
        // فحص حقيقي لوصول الإنترنت
        await checkConnectivity(triggerSyncIfOnline: true, onInternetRestored: onInternetRestored);
      }
    });

    // 3. نبض دوري كل 25 ثانية لضمان دقة الحالة في حال انقطاع النت في الخلفية
    _heartbeatTimer?.cancel();
    _heartbeatTimer = Timer.periodic(const Duration(seconds: 25), (_) {
      checkConnectivity(triggerSyncIfOnline: true, onInternetRestored: onInternetRestored);
    });

    debugPrint('🚀 [NetworkWatcher] تم تفعيل مراقب الشبكة اللحظي بنجاح.');
  }

  /// فحص حقيقي لوصول الإنترنت إلى خادم الصيدليات أو خوادم موثوقة
  Future<bool> checkConnectivity({
    bool triggerSyncIfOnline = true,
    VoidCallback? onInternetRestored,
  }) async {
    if (_isChecking) return _isOnline;
    _isChecking = true;

    bool reached = false;
    try {
      // فحص سريع ومباشر على سيرفر الصيدليات /api/system/time-check
      final dio = Dio(
        BaseOptions(
          connectTimeout: const Duration(milliseconds: 2500),
          receiveTimeout: const Duration(milliseconds: 2500),
        ),
      );

      final pingUrl = '${ApiClient.origin}/api/system/time-check';
      final res = await dio.get(pingUrl).catchError((_) {
        return Response(requestOptions: RequestOptions(path: pingUrl), statusCode: 500);
      });

      if (res.statusCode == 200) {
        reached = true;
      } else {
        // فحص بديل عبر Google DNS لمعرفة هل هناك اتصال خارجي عام
        final lookup = await InternetAddress.lookup('google.com')
            .timeout(const Duration(milliseconds: 2000))
            .catchError((_) => <InternetAddress>[]);
        reached = lookup.isNotEmpty && lookup[0].rawAddress.isNotEmpty;
      }
    } catch (_) {
      reached = false;
    } finally {
      _isChecking = false;
    }

    final bool wasOffline = !_isOnline;
    _setOnlineStatus(reached);

    // ⚡ إذا كان التطبيق مقطوعاً وعاد الإنترنت الآن: أطلق المزامنة التلقائية فوراً!
    if (wasOffline && reached) {
      debugPrint('🎉 [NetworkWatcher] تم استعادة الاتصال بالإنترنت! جاري إطلاق المزامنة التلقائية...');
      if (triggerSyncIfOnline) {
        // إطلاق مزامنة طابور الأوفلاين فورياً
        OfflineSyncEngine.instance.syncAll().then((syncedCount) {
          if (syncedCount > 0) {
            debugPrint('🎯 [NetworkWatcher] تمت مزامنة $syncedCount حركة معلقة بنجاح عند عودة الإنترنت.');
          }
          if (onInternetRestored != null) {
            onInternetRestored();
          }
        });
      }
    }

    return reached;
  }

  void _setOnlineStatus(bool online) {
    if (_isOnline != online) {
      _isOnline = online;
      isOnlineNotifier.value = online;
      _connectivityController.add(online);
      debugPrint('📶 [NetworkWatcher] تحولت حالة الاتصال إلى: ${online ? "متصل بالإنترنت 🟢" : "غير متصل (أوفلاين) 🔴"}');
    }
  }

  void dispose() {
    _subscription?.cancel();
    _heartbeatTimer?.cancel();
    _connectivityController.close();
  }
}

/// 🧠 Riverpod Provider لحالة الاتصال الحية
final networkStatusProvider = StreamProvider<bool>((ref) {
  final service = NetworkConnectivityService.instance;
  return service.onConnectivityChanged;
});

final isOnlineProvider = Provider<bool>((ref) {
  // يستمع لمزود الـ Stream ويستخدم القيمة المباشرة الافتراضية
  final status = ref.watch(networkStatusProvider);
  return status.value ?? NetworkConnectivityService.instance.isOnline;
});

