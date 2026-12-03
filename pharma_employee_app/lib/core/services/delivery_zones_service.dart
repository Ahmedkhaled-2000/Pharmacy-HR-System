import 'package:flutter/foundation.dart';
import '../network/api_client.dart';

class DeliveryZonesService {
  DeliveryZonesService._();
  static final DeliveryZonesService instance = DeliveryZonesService._();

  static const List<String> defaultZones = [
    'المعادي',
    'المعادي الجديدة',
    'زهراء المعادي',
    'مدينة نصر',
    'مصر الجديدة',
    'التجمع الأول',
    'التجمع الخامس',
    'الدقي',
    'المهندسين',
    'وسط البلد',
    'شبرا',
    'الهرم',
    'فيصل',
    'المقطم',
    'حلوان',
    'الحضره',
    'الإبراهيمية',
    'سيدي جابر',
    'سموحة',
    'قناة السويس',
    'العصافرة',
    'ميامي',
    'أخرى / خارج النطاق',
  ];

  List<String> _cachedZones = [];
  bool _isFetching = false;

  List<String> get zones => _cachedZones.isNotEmpty ? _cachedZones : defaultZones;

  Future<List<String>> getDeliveryZones() => fetchDeliveryZones();

  Future<List<String>> fetchDeliveryZones() async {
    if (_isFetching && _cachedZones.isNotEmpty) return _cachedZones;
    _isFetching = true;
    try {
      final res = await ApiClient.instance.get('outstock/settings');
      if (res.statusCode == 200 && res.data != null && res.data['success'] == true) {
        final settings = res.data['settings'];
        if (settings is Map && settings['deliveryZones'] is List) {
          final list = (settings['deliveryZones'] as List)
              .map((z) => z is Map ? z['name']?.toString() : z?.toString())
              .where((z) => z != null && z.trim().isNotEmpty)
              .cast<String>()
              .toList();
          if (list.isNotEmpty) {
            _cachedZones = list;
            debugPrint('📍 [DeliveryZonesService] تم جلب ${list.length} منطقة توصيل معتمدة من السيرفر');
            _isFetching = false;
            return _cachedZones;
          }
        }
      }
    } catch (e) {
      debugPrint('⚠️ [DeliveryZonesService] تعذر جلب المناطق من السيرفر، استخدام الافتراضي: $e');
    }
    _isFetching = false;
    return zones;
  }
}
