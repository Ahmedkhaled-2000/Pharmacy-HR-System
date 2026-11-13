import 'dart:async';
import 'package:flutter/material.dart';
import '../../core/services/network_connectivity_service.dart';
import '../../core/services/offline_sync_engine.dart';
import 'offline_outbox_sheet.dart';

/// 🌐 شريط إشعار حالة الاتصال والمزامنة التفاعلي داخل التطبيق (In-App Connectivity Banner)
class InAppConnectivityBanner extends StatefulWidget {
  const InAppConnectivityBanner({super.key});

  @override
  State<InAppConnectivityBanner> createState() => _InAppConnectivityBannerState();
}

class _InAppConnectivityBannerState extends State<InAppConnectivityBanner> {
  bool _showSyncedSuccess = false;
  Timer? _dismissTimer;
  bool _wasOffline = false;

  @override
  void initState() {
    super.initState();
    _wasOffline = !NetworkConnectivityService.instance.isOnline;

    // الاستماع لعودة الإنترنت
    NetworkConnectivityService.instance.onConnectivityChanged.listen((isOnline) {
      if (isOnline && _wasOffline) {
        _triggerSuccessPill();
      }
      _wasOffline = !isOnline;
      if (mounted) setState(() {});
    });

    OfflineSyncEngine.instance.pendingCountNotifier.addListener(_onPendingCountChanged);
    OfflineSyncEngine.instance.isSyncingNotifier.addListener(_onSyncingChanged);
  }

  void _onPendingCountChanged() {
    if (mounted) setState(() {});
  }

  void _onSyncingChanged() {
    if (mounted) setState(() {});
  }

  void _triggerSuccessPill() {
    _dismissTimer?.cancel();
    setState(() => _showSyncedSuccess = true);
    _dismissTimer = Timer(const Duration(seconds: 4), () {
      if (mounted) {
        setState(() => _showSyncedSuccess = false);
      }
    });
  }

  @override
  void dispose() {
    _dismissTimer?.cancel();
    OfflineSyncEngine.instance.pendingCountNotifier.removeListener(_onPendingCountChanged);
    OfflineSyncEngine.instance.isSyncingNotifier.removeListener(_onSyncingChanged);
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final isOnline = NetworkConnectivityService.instance.isOnline;
    final pendingCount = OfflineSyncEngine.instance.pendingCountNotifier.value;
    final isSyncing = OfflineSyncEngine.instance.isSyncingNotifier.value;

    // إذا كان متصلاً ولا توجد عمليات معلقة ولا نجاح مؤقت، لا يظهر شيء
    if (isOnline && pendingCount == 0 && !isSyncing && !_showSyncedSuccess) {
      return const SizedBox.shrink();
    }

    // 1. حالة اكتمال المزامنة وعودة النت (نجاح أخضر لمدة 4 ثوانٍ)
    if (_showSyncedSuccess && isOnline && pendingCount == 0) {
      return Container(
        margin: const EdgeInsets.symmetric(horizontal: 16, vertical: 6),
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
        decoration: BoxDecoration(
          color: const Color(0xFFECFDF5),
          borderRadius: BorderRadius.circular(14),
          border: Border.all(color: const Color(0xFFA7F3D0)),
          boxShadow: [
            BoxShadow(
              color: const Color(0xFF10B981).withValues(alpha: 0.12),
              blurRadius: 10,
              offset: const Offset(0, 3),
            ),
          ],
        ),
        child: Row(
          children: [
            const Icon(Icons.cloud_done_rounded, color: Color(0xFF059669), size: 20),
            const SizedBox(width: 10),
            const Expanded(
              child: Text(
                '✅ تم استعادة الاتصال — كافة حركاتك مزامنة مع الخادم بنجاح',
                style: TextStyle(
                  fontSize: 12,
                  fontWeight: FontWeight.bold,
                  color: Color(0xFF065F46),
                ),
              ),
            ),
            IconButton(
              icon: const Icon(Icons.close_rounded, size: 16, color: Color(0xFF065F46)),
              padding: EdgeInsets.zero,
              constraints: const BoxConstraints(),
              onPressed: () {
                _dismissTimer?.cancel();
                setState(() => _showSyncedSuccess = false);
              },
            ),
          ],
        ),
      );
    }

    // 2. حالة جارية للمزامنة
    if (isSyncing) {
      return Container(
        margin: const EdgeInsets.symmetric(horizontal: 16, vertical: 6),
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 9),
        decoration: BoxDecoration(
          color: const Color(0xFFEFF6FF),
          borderRadius: BorderRadius.circular(14),
          border: Border.all(color: const Color(0xFFBFDBFE)),
          boxShadow: [
            BoxShadow(
              color: const Color(0xFF3B82F6).withValues(alpha: 0.1),
              blurRadius: 8,
              offset: const Offset(0, 2),
            ),
          ],
        ),
        child: Row(
          children: [
            const SizedBox(
              width: 16,
              height: 16,
              child: CircularProgressIndicator(
                strokeWidth: 2,
                color: Color(0xFF2563EB),
              ),
            ),
            const SizedBox(width: 10),
            Expanded(
              child: Text(
                '🔄 جارٍ مزامنة الحركات المعلقة تلقائياً مع السيرفر ($pendingCount في الطابور)...',
                style: const TextStyle(
                  fontSize: 11.5,
                  fontWeight: FontWeight.bold,
                  color: Color(0xFF1E40AF),
                ),
              ),
            ),
          ],
        ),
      );
    }

    // 3. حالة انقطاع الإنترنت أو وجود عناصر معلقة في الطابور
    return GestureDetector(
      onTap: () => OfflineOutboxSheet.show(context),
      child: Container(
        margin: const EdgeInsets.symmetric(horizontal: 16, vertical: 6),
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8.5),
        decoration: BoxDecoration(
          gradient: LinearGradient(
            colors: isOnline
                ? [const Color(0xFFFEF3C7), const Color(0xFFFDE68A)]
                : [const Color(0xFFFFF7ED), const Color(0xFFFFEDD5)],
          ),
          borderRadius: BorderRadius.circular(14),
          border: Border.all(
            color: isOnline ? const Color(0xFFF59E0B) : const Color(0xFFF97316),
            width: 1.2,
          ),
          boxShadow: [
            BoxShadow(
              color: const Color(0xFFF97316).withValues(alpha: 0.15),
              blurRadius: 10,
              offset: const Offset(0, 3),
            ),
          ],
        ),
        child: Row(
          children: [
            Icon(
              isOnline ? Icons.sync_problem_rounded : Icons.wifi_off_rounded,
              color: isOnline ? const Color(0xFFD97706) : const Color(0xFFEA580C),
              size: 20,
            ),
            const SizedBox(width: 10),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text(
                    isOnline
                        ? 'تنبيه: توجد حركات في انتظار المزامنة'
                        : '⚠️ وضع عدم الاتصال (أوفلاين)',
                    style: TextStyle(
                      fontSize: 12,
                      fontWeight: FontWeight.bold,
                      color: isOnline ? const Color(0xFF92400E) : const Color(0xFF9A3412),
                    ),
                  ),
                  const SizedBox(height: 1),
                  Text(
                    isOnline
                        ? 'انقر هنا لإعادة محاولة مزامنة الطابور فوراً'
                        : 'بصماتك وطلباتك محفوظة بأمان وستُزامن فور عودة الإنترنت',
                    style: TextStyle(
                      fontSize: 10.5,
                      color: isOnline ? const Color(0xFFB45309) : const Color(0xFFC2410C),
                    ),
                  ),
                ],
              ),
            ),
            if (pendingCount > 0)
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                decoration: BoxDecoration(
                  color: isOnline ? const Color(0xFFD97706) : const Color(0xFFEA580C),
                  borderRadius: BorderRadius.circular(10),
                ),
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    const Icon(Icons.inventory_2_outlined, color: Colors.white, size: 13),
                    const SizedBox(width: 4),
                    Text(
                      '$pendingCount معلق',
                      style: const TextStyle(
                        fontSize: 10.5,
                        fontWeight: FontWeight.bold,
                        color: Colors.white,
                      ),
                    ),
                  ],
                ),
              ),
            const SizedBox(width: 4),
            const Icon(Icons.arrow_forward_ios_rounded, size: 12, color: Colors.black45),
          ],
        ),
      ),
    );
  }
}

