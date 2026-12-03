import 'package:flutter/foundation.dart';
import '../../../core/network/api_client.dart';
import '../../models/outstock/outstock_order_model.dart';
import '../../models/outstock/outstock_procurement_item_model.dart';

class ProcurementAggregatedResult {
  final List<OutstockProcurementItemModel> aggregatedItems;
  final List<OutstockOrderModel> individualOrders;

  const ProcurementAggregatedResult({
    this.aggregatedItems = const [],
    this.individualOrders = const [],
  });
}

class ProcurementRepository {
  final ApiClient _apiClient;

  ProcurementRepository({ApiClient? apiClient})
      : _apiClient = apiClient ?? ApiClient.instance;

  /// جلب الطلبات المجمعة والفردية لإدارة المشتريات
  Future<ProcurementAggregatedResult> getProcurementAggregated({
    String? category, // 'medication' | 'medical_supplies' | 'medication_and_supplies' | 'cosmetics' | 'all'
    String? status, // 'all_active' | 'pending' | 'in_preparation'
    String? cutoffTime,
    bool forceRefresh = false,
  }) async {
    try {
      final queryParams = <String, dynamic>{};
      if (category != null && category.isNotEmpty) queryParams['category'] = category;
      if (status != null && status.isNotEmpty) queryParams['status'] = status;
      if (cutoffTime != null && cutoffTime.isNotEmpty) queryParams['cutoff_time'] = cutoffTime;
      if (forceRefresh) queryParams['force'] = '1';

      final res = await _apiClient.get(
        'outstock/procurement/aggregated',
        queryParameters: queryParams,
      );

      if (res.statusCode == 200 && res.data != null) {
        final data = res.data;
        final rawAggregated = data['aggregated'] ?? [];
        final rawIndividual = data['individualOrders'] ?? data['orders'] ?? [];

        final List<OutstockProcurementItemModel> aggList = [];
        if (rawAggregated is List) {
          for (final a in rawAggregated) {
            if (a is Map<String, dynamic>) {
              aggList.add(OutstockProcurementItemModel.fromMap(a));
            } else if (a is Map) {
              aggList.add(OutstockProcurementItemModel.fromMap(Map<String, dynamic>.from(a)));
            }
          }
        }

        final List<OutstockOrderModel> indList = [];
        if (rawIndividual is List) {
          for (final o in rawIndividual) {
            if (o is Map<String, dynamic>) {
              indList.add(OutstockOrderModel.fromMap(o));
            } else if (o is Map) {
              indList.add(OutstockOrderModel.fromMap(Map<String, dynamic>.from(o)));
            }
          }
        }

        return ProcurementAggregatedResult(
          aggregatedItems: aggList,
          individualOrders: indList,
        );
      }
      return const ProcurementAggregatedResult();
    } catch (e) {
      debugPrint('⚠️ [ProcurementRepo] Error fetching aggregated orders: $e');
      return const ProcurementAggregatedResult();
    }
  }

  /// اتخاذ إجراء وقرار على صنف معين (متوفر / قيد التجهيز / غير متوفر)
  Future<bool> takeItemAction({
    required String branchId,
    required String medicationName,
    required String action, // 'available' | 'in_preparation' | 'unavailable'
    String unitType = 'علبة',
    String notes = '',
    List<String>? itemIds,
    int? modifiedQuantity,
    List<Map<String, dynamic>>? substitutes,
  }) async {
    try {
      final payload = {
        'branchId': branchId,
        'medicationName': medicationName,
        'unitType': unitType,
        'action': action,
        'notes': notes,
        if (itemIds != null && itemIds.isNotEmpty) 'itemIds': itemIds,
        'modifiedQuantity': ?modifiedQuantity,
        if (substitutes != null && substitutes.isNotEmpty) 'substitutes': substitutes,
      };

      final res = await _apiClient.post(
        'outstock/procurement/item-action',
        data: payload,
      );

      return res.statusCode == 200 && res.data?['success'] == true;
    } catch (e) {
      debugPrint('⚠️ [ProcurementRepo] Error taking item action: $e');
      return false;
    }
  }

  /// اتخاذ إجراءات جماعية على عدة بنود دفعة واحدة
  Future<bool> takeBatchItemActions({
    required String branchId,
    required List<Map<String, dynamic>> actions,
    String notes = '',
  }) async {
    try {
      final payload = {
        'branchId': branchId,
        'actions': actions,
        'notes': notes,
      };

      final res = await _apiClient.post(
        'outstock/procurement/batch-item-actions',
        data: payload,
      );

      return res.statusCode == 200 && res.data?['success'] == true;
    } catch (e) {
      debugPrint('⚠️ [ProcurementRepo] Error taking batch actions: $e');
      return false;
    }
  }

  /// جلب إعدادات دورات الشراء والقطع الزمني (Morning & Evening Cutoff)
  Future<Map<String, dynamic>> getCyclesConfig() async {
    try {
      final res = await _apiClient.get('outstock/procurement/cycles-config');
      if (res.statusCode == 200 && res.data?['config'] is Map) {
        return Map<String, dynamic>.from(res.data['config']);
      }
      return {'morningCutoff': '14:00', 'eveningCutoff': '22:00'};
    } catch (e) {
      debugPrint('⚠️ [ProcurementRepo] Error fetching cycles: $e');
      return {'morningCutoff': '14:00', 'eveningCutoff': '22:00'};
    }
  }

  /// جلب سجل نواقص السوق
  Future<List<Map<String, dynamic>>> getUnavailableItems({
    String? categoryScope,
  }) async {
    try {
      final queryParams = <String, dynamic>{};
      if (categoryScope != null && categoryScope.isNotEmpty) {
        queryParams['category_scope'] = categoryScope;
      }
      final res = await _apiClient.get(
        'outstock/procurement/unavailable-items',
        queryParameters: queryParams.isNotEmpty ? queryParams : null,
      );
      if (res.statusCode == 200 && res.data != null) {
        final raw = res.data['unavailableItems'] ?? res.data['items'];
        if (raw is List) {
          return raw
              .whereType<Map>()
              .map((e) => Map<String, dynamic>.from(e))
              .toList();
        }
      }
      return [];
    } catch (e) {
      debugPrint('⚠️ [ProcurementRepo] Error fetching unavailable items: $e');
      return [];
    }
  }

  /// إرسال إشعار لكافة الفروع بإعادة توافر صنف شحيح
  Future<bool> notifyRestocked({
    required String medicationName,
    String? notes,
  }) async {
    try {
      final payload = {
        'medication_name': medicationName,
        'notes': notes ?? '',
      };
      final res = await _apiClient.post(
        'outstock/procurement/notify-restocked',
        data: payload,
      );
      return res.statusCode == 200 && res.data?['success'] == true;
    } catch (e) {
      debugPrint('⚠️ [ProcurementRepo] Error notifying restocked: $e');
      return false;
    }
  }
}
