import 'package:flutter/foundation.dart';

import '../../../core/network/api_client.dart';
import '../../../core/services/outstock_offline_sync_service.dart';
import '../../models/outstock/outstock_customer_model.dart';
import '../../models/outstock/outstock_medication_model.dart';
import '../../models/outstock/outstock_order_model.dart';

class OutstockRepository {
  final ApiClient _apiClient;

  OutstockRepository({ApiClient? apiClient})
    : _apiClient = apiClient ?? ApiClient.instance;

  /// جلب طلبات الفرع مع الفلاتر والبحث والترقيم
  Future<List<OutstockOrderModel>> getOrders({
    String? status,
    String? orderType,
    String? branchId,
    String? search,
    String? fromDate,
    String? toDate,
    int limit = 50,
    int offset = 0,
  }) async {
    try {
      final queryParams = <String, dynamic>{'limit': limit, 'offset': offset};
      if (status != null && status.isNotEmpty && status != 'all') {
        queryParams['status'] = status;
      }
      if (orderType != null && orderType.isNotEmpty && orderType != 'all') {
        queryParams['order_type'] = orderType;
      }
      if (branchId != null && branchId.isNotEmpty && branchId != 'all') {
        queryParams['branch_id'] = branchId;
      }
      if (search != null && search.trim().isNotEmpty) {
        queryParams['search'] = search.trim();
      }
      if (fromDate != null && fromDate.isNotEmpty) {
        queryParams['from_date'] = fromDate;
      }
      if (toDate != null && toDate.isNotEmpty) queryParams['to_date'] = toDate;

      final res = await _apiClient.get(
        'outstock/orders',
        queryParameters: queryParams,
      );
      if (res.statusCode == 200 && res.data != null) {
        final data = res.data;
        final rawOrders = data['orders'] ?? (data is List ? data : []);
        final List<OutstockOrderModel> result = [];
        if (rawOrders is List) {
          for (final o in rawOrders) {
            if (o is Map<String, dynamic>) {
              result.add(OutstockOrderModel.fromMap(o));
            } else if (o is Map) {
              result.add(
                OutstockOrderModel.fromMap(Map<String, dynamic>.from(o)),
              );
            }
          }
        }
        // 💾 حفظ كاش الطلبات الحديثة للقراءة أوفلاين
        OutstockOfflineSyncService.instance.saveOrdersCache(result);
        return result;
      }
      return await OutstockOfflineSyncService.instance.getCachedOrders();
    } catch (e) {
      debugPrint('⚠️ [OutstockRepo] Error fetching orders: $e, using local cache');
      return await OutstockOfflineSyncService.instance.getCachedOrders();
    }
  }

  /// إنشاء طلب عميل جديد
  Future<OutstockOrderModel?> createCustomerOrder({
    required String branchId,
    required String customerName,
    required String customerPhone,
    String? customerAddress,
    required String deliveryZone,
    String deliveryOption = 'pickup',
    required String orderReceiverCode,
    required String orderReceiverName,
    required OutstockUrgency urgency,
    required double depositAmount,
    required String paymentMethod,
    String notes = '',
    required List<Map<String, dynamic>> items,
    String? prescriptionImageBase64,
  }) async {
    final payload = {
      'order_type': 'customer',
      'branch_id': branchId,
      'customer_name': customerName.trim(),
      'customer_phone': customerPhone.trim(),
      'customer_address': customerAddress?.trim(),
      'delivery_zone': deliveryZone,
      'zone': deliveryZone,
      'delivery_option': deliveryOption,
      'order_receiver_code': orderReceiverCode.trim(),
      'order_receiver_name': orderReceiverName.trim(),
      'urgency': urgency.value,
      'is_urgent': urgency != OutstockUrgency.normal,
      'deposit_amount': depositAmount,
      'payment_method': paymentMethod,
      'notes': notes.trim(),
      'items': items,
      'image_data': ?prescriptionImageBase64,
    };

    try {
      final res = await _apiClient.post('outstock/orders', data: payload);
      if (res.statusCode == 200 || res.statusCode == 201) {
        final data = res.data;
        if (data != null && data['success'] == true && data['order'] is Map) {
          return OutstockOrderModel.fromMap(
            Map<String, dynamic>.from(data['order']),
          );
        }
      }
      return null;
    } catch (e) {
      debugPrint('⚠️ [OutstockRepo] Error creating customer order: $e - attempting offline outbox');
      try {
        final offOrder = await OutstockOfflineSyncService.instance.queueOrderOffline(payload);
        if (offOrder != null) return offOrder;
      } catch (offErr) {
        debugPrint('⚠️ [OutstockRepo] Offline queue failed: $offErr');
      }
      rethrow;
    }
  }

  /// ✏️ تعديل طلب عميل قائم (متاح ما دام بانتظار المشتريات)
  Future<OutstockOrderModel?> updateCustomerOrder({
    required String orderId,
    required String branchId,
    required String customerName,
    required String customerPhone,
    String? customerAddress,
    required String deliveryZone,
    String deliveryOption = 'pickup',
    required String orderReceiverCode,
    required String orderReceiverName,
    required OutstockUrgency urgency,
    required double depositAmount,
    required String paymentMethod,
    String notes = '',
    required List<Map<String, dynamic>> items,
    String? prescriptionImageBase64,
  }) async {
    try {
      final payload = {
        'order_type': 'customer',
        'branch_id': branchId,
        'customer_name': customerName.trim(),
        'customer_phone': customerPhone.trim(),
        'customer_address': customerAddress?.trim(),
        'delivery_zone': deliveryZone,
        'zone': deliveryZone,
        'delivery_option': deliveryOption,
        'order_receiver_code': orderReceiverCode.trim(),
        'order_receiver_name': orderReceiverName.trim(),
        'urgency': urgency.value,
        'is_urgent': urgency != OutstockUrgency.normal,
        'deposit_amount': depositAmount,
        'payment_method': paymentMethod,
        'notes': notes.trim(),
        'items': items,
        'image_data': ?prescriptionImageBase64,
      };

      final res = await _apiClient.put('outstock/orders/$orderId', data: payload);
      if (res.statusCode == 200) {
        final data = res.data;
        if (data != null && data['success'] == true && data['order'] is Map) {
          return OutstockOrderModel.fromMap(
            Map<String, dynamic>.from(data['order']),
          );
        }
      }
      return null;
    } catch (e) {
      debugPrint('⚠️ [OutstockRepo] Error updating customer order: $e');
      rethrow;
    }
  }

  /// إنشاء طلب نواقص لمخزون الفرع مباشرة بدون عميل وبدون أسعار
  Future<OutstockOrderModel?> createBranchStockOrder({
    required String branchId,
    required String branchName,
    required String orderReceiverCode,
    required String orderReceiverName,
    required OutstockUrgency urgency,
    String notes = '',
    required List<Map<String, dynamic>> items,
  }) async {
    final payload = {
      'order_type': 'branch',
      'branch_id': branchId,
      'branch_name': branchName,
      'order_receiver_code': orderReceiverCode.trim(),
      'order_receiver_name': orderReceiverName.trim(),
      'urgency': urgency.value,
      'is_urgent': urgency != OutstockUrgency.normal,
      'notes': notes.trim(),
      'items': items,
    };

    try {
      final res = await _apiClient.post('outstock/orders', data: payload);
      if (res.statusCode == 200 || res.statusCode == 201) {
        final data = res.data;
        if (data != null && data['success'] == true && data['order'] is Map) {
          return OutstockOrderModel.fromMap(
            Map<String, dynamic>.from(data['order']),
          );
        }
      }
      return null;
    } catch (e) {
      debugPrint('⚠️ [OutstockRepo] Error creating branch stock order: $e - attempting offline outbox');
      try {
        final offOrder = await OutstockOfflineSyncService.instance.queueOrderOffline(payload);
        if (offOrder != null) return offOrder;
      } catch (offErr) {
        debugPrint('⚠️ [OutstockRepo] Offline branch queue failed: $offErr');
      }
      rethrow;
    }
  }

  /// تسليم الأصناف وتسوية العربون والمحفظة (تسليم كلي أو جزئي)
  Future<bool> deliverOrder({
    required String orderId,
    required String deliveredByCode,
    required String deliveredByName,
    required List<String> deliveredItemIds,
    double? depositDeducted,
    double? walletAdded,
    String? deliveryNotes,
  }) async {
    try {
      final payload = {
        'delivered_by_code': deliveredByCode,
        'delivered_by_name': deliveredByName,
        'delivered_item_ids': deliveredItemIds,
        'deposit_deducted': depositDeducted ?? 0.0,
        'wallet_added': walletAdded ?? 0.0,
        'notes': deliveryNotes ?? '',
      };

      final res = await _apiClient.post(
        'outstock/orders/$orderId/deliver',
        data: payload,
      );
      return res.statusCode == 200 && res.data?['success'] == true;
    } catch (e) {
      debugPrint('⚠️ [OutstockRepo] Error delivering order: $e');
      return false;
    }
  }

  /// تحديث عربون الطلب
  Future<bool> updateOrderDeposit({
    required String orderId,
    required double newDepositAmount,
    required String paymentMethod,
    String? notes,
  }) async {
    try {
      final payload = {
        'deposit_amount': newDepositAmount,
        'payment_method': paymentMethod,
        'notes': notes ?? '',
      };
      final res = await _apiClient.put(
        'outstock/orders/$orderId/deposit',
        data: payload,
      );
      return res.statusCode == 200 && res.data?['success'] == true;
    } catch (e) {
      debugPrint('⚠️ [OutstockRepo] Error updating deposit: $e');
      return false;
    }
  }

  /// إلغاء / حذف الطلب
  Future<bool> cancelOrder(String orderId, {String? reason}) async {
    try {
      final res = await _apiClient.delete(
        'outstock/orders/$orderId',
        data: {'reason': reason ?? 'إلغاء من قبل الصيدلية'},
      );
      return res.statusCode == 200 && res.data?['success'] == true;
    } catch (e) {
      debugPrint('⚠️ [OutstockRepo] Error cancelling order: $e');
      return false;
    }
  }

  final Map<String, List<OutstockMedicationModel>> _medSearchCache = {};

  /// البحث التفاعلي في الكتالوج الدوائي مع كاش فوري ذكي
  Future<List<OutstockMedicationModel>> searchMedications(String query) async {
    final cleanQ = query.trim().toLowerCase();
    if (cleanQ.isEmpty) return [];

    // فحص الكاش الفوري (0ms Instant Cache)
    if (_medSearchCache.containsKey(cleanQ)) {
      return _medSearchCache[cleanQ]!;
    }

    try {
      final res = await _apiClient.get(
        'outstock/medications/search',
        queryParameters: {'q': query.trim()},
      );
      if (res.statusCode == 200 && res.data != null) {
        final raw =
            res.data['medications'] ?? (res.data is List ? res.data : []);
        final List<OutstockMedicationModel> list = [];
        if (raw is List) {
          for (final it in raw) {
            if (it is Map<String, dynamic>) {
              list.add(OutstockMedicationModel.fromMap(it));
            } else if (it is Map) {
              list.add(
                OutstockMedicationModel.fromMap(Map<String, dynamic>.from(it)),
              );
            }
          }
        }
        if (_medSearchCache.length > 100) _medSearchCache.clear();
        _medSearchCache[cleanQ] = list;
        // 💾 حفظ في كاش الأدوية أوفلاين
        OutstockOfflineSyncService.instance.saveMedicationsCache(list);
        return list;
      }
      return OutstockOfflineSyncService.instance.searchCachedMedications(query);
    } catch (e) {
      debugPrint('⚠️ [OutstockRepo] Error searching medications: $e - using offline catalog cache');
      return OutstockOfflineSyncService.instance.searchCachedMedications(query);
    }
  }

  /// جلب صلاحيات الفروع والخصومات المعتمدة من إدارة المشتريات
  Future<Map<String, dynamic>?> getBranchPermissions() async {
    try {
      final res = await _apiClient.get('outstock/settings/branch-permissions');
      if (res.statusCode == 200 && res.data is Map) {
        if (res.data['permissions'] is Map) {
          return Map<String, dynamic>.from(res.data['permissions']);
        }
        return Map<String, dynamic>.from(res.data);
      }
    } catch (e) {
      debugPrint('⚠️ [OutstockRepo] Error fetching branch permissions: $e');
    }
    return null;
  }

  /// البحث عن الدواء بالباركود
  Future<OutstockMedicationModel?> getMedicationByBarcode(
    String barcode,
  ) async {
    try {
      final res = await _apiClient.get('outstock/medications/barcode/$barcode');
      if (res.statusCode == 200 &&
          res.data != null &&
          res.data['medication'] is Map) {
        return OutstockMedicationModel.fromMap(
          Map<String, dynamic>.from(res.data['medication']),
        );
      }
      return null;
    } catch (e) {
      debugPrint('⚠️ [OutstockRepo] Error fetching barcode medication: $e');
      return null;
    }
  }

  /// 🔄 جلب بدائل ومثائل الدواء الذكية (Smart Substitutes & AI Drug Eye)
  Future<Map<String, dynamic>?> getMedicationSubstitutes({
    String? name,
    String? medId,
  }) async {
    try {
      final res = await _apiClient.get(
        'outstock/medications/substitutes',
        queryParameters: {
          if (name != null && name.trim().isNotEmpty) 'name': name.trim(),
          if (medId != null && medId.trim().isNotEmpty) 'medId': medId.trim(),
        },
      );
      if (res.statusCode == 200 && res.data is Map) {
        return Map<String, dynamic>.from(res.data);
      }
    } catch (e) {
      debugPrint('⚠️ [OutstockRepo] Error fetching medication substitutes: $e');
    }
    return null;
  }

  /// جلب العملاء مع دعم البحث برقم الهاتف والاسم
  Future<List<OutstockCustomerModel>> getCustomers({
    String? search,
    String? phone,
  }) async {
    try {
      final queryParams = <String, dynamic>{};
      if (search != null && search.trim().isNotEmpty) {
        queryParams['search'] = search.trim();
      }
      if (phone != null && phone.trim().isNotEmpty) {
        queryParams['phone'] = phone.trim();
      }
      final res = await _apiClient.get(
        'outstock/customers',
        queryParameters: queryParams,
      );
      if (res.statusCode == 200 && res.data != null) {
        final raw = res.data['customers'] ?? (res.data is List ? res.data : []);
        final List<OutstockCustomerModel> list = [];
        if (raw is List) {
          for (final c in raw) {
            if (c is Map<String, dynamic>) {
              list.add(OutstockCustomerModel.fromMap(c));
            } else if (c is Map) {
              list.add(
                OutstockCustomerModel.fromMap(Map<String, dynamic>.from(c)),
              );
            }
          }
        }
        return list;
      }
      return [];
    } catch (e) {
      debugPrint('⚠️ [OutstockRepo] Error fetching customers: $e');
      return [];
    }
  }

  /// 🔒 التحقق من كود الموظف السري ضد نظام الموارد البشرية
  Future<Map<String, dynamic>?> verifyEmployeeCode(String code) async {
    try {
      final res = await _apiClient.post(
        'outstock/verify-employee-code',
        data: {'code': code.trim()},
      );
      if (res.statusCode == 200 &&
          res.data != null &&
          res.data['success'] == true) {
        return {'token': res.data['token'], 'employee': res.data['employee']};
      }
      return null;
    } catch (e) {
      debugPrint('⚠️ [OutstockRepo] Error verifying employee code: $e');
      return null;
    }
  }

  /// تأكيد استلام بضاعة الفرع بالصيدلية
  Future<bool> receiveBranchStockOrder(
    String orderId, {
    String? itemId,
    String? itemStatus = 'delivered',
  }) async {
    try {
      final res = await _apiClient.post(
        'outstock/orders/$orderId/receive-branch-stock',
        data: {'itemId': ?itemId, 'itemStatus': itemStatus},
      );
      return res.statusCode == 200 && res.data?['success'] == true;
    } catch (e) {
      debugPrint('⚠️ [OutstockRepo] Error receiving branch stock order: $e');
      return false;
    }
  }

  /// جلب طلبات الاستعلام وتصحيح الأصناف
  Future<List<Map<String, dynamic>>> getMedicationRequests({
    String? branchId,
    String? status,
    String? requestType,
    String? categoryScope,
  }) async {
    try {
      final queryParams = <String, dynamic>{};
      if (branchId != null && branchId.isNotEmpty) {
        queryParams['branchId'] = branchId;
      }
      if (status != null && status.isNotEmpty) queryParams['status'] = status;
      if (requestType != null &&
          requestType.isNotEmpty &&
          requestType != 'all') {
        queryParams['requestType'] = requestType;
      }
      if (categoryScope != null && categoryScope.isNotEmpty) {
        queryParams['categoryScope'] = categoryScope;
      }
      final res = await _apiClient.get(
        'outstock/medication-requests',
        queryParameters: queryParams,
      );
      if (res.statusCode == 200 && res.data != null) {
        final list =
            res.data['requests'] ??
            res.data['data'] ??
            (res.data is List ? res.data : []);
        if (list is List) {
          return list
              .map((item) => Map<String, dynamic>.from(item as Map))
              .toList();
        }
      }
      return [];
    } catch (e) {
      debugPrint('⚠️ [OutstockRepo] Error fetching medication requests: $e');
      return [];
    }
  }

  /// إنشاء طلب استعلام أو تصحيح صنف جديد
  Future<Map<String, dynamic>?> createMedicationRequest(
    Map<String, dynamic> data,
  ) async {
    try {
      final res = await _apiClient.post(
        'outstock/medication-requests',
        data: data,
      );
      if (res.statusCode == 200 &&
          res.data != null &&
          res.data['success'] == true) {
        return Map<String, dynamic>.from(res.data);
      }
      return null;
    } catch (e) {
      debugPrint('⚠️ [OutstockRepo] Error creating medication request: $e');
      return null;
    }
  }

  /// إرسال واتساب للعميل بخصوص الاستعلام
  Future<bool> sendMedicationRequestWhatsApp(
    String id, {
    Map<String, dynamic>? payload,
  }) async {
    try {
      final res = await _apiClient.post(
        'outstock/medication-requests/$id/whatsapp',
        data: payload ?? {},
      );
      return res.statusCode == 200 && res.data?['success'] == true;
    } catch (e) {
      debugPrint('⚠️ [OutstockRepo] Error sending inquiry whatsapp: $e');
      return false;
    }
  }

  /// تحويل الاستعلام لطلب عميل
  Future<Map<String, dynamic>?> convertMedicationRequestToOrder(
    String id, {
    Map<String, dynamic>? payload,
  }) async {
    try {
      final res = await _apiClient.post(
        'outstock/medication-requests/$id/convert-to-order',
        data: payload ?? {},
      );
      if (res.statusCode == 200 &&
          res.data != null &&
          res.data['success'] == true) {
        return Map<String, dynamic>.from(res.data);
      }
      return null;
    } catch (e) {
      debugPrint('⚠️ [OutstockRepo] Error converting inquiry to order: $e');
      return null;
    }
  }

  /// جلب أصناف أعيد توافرها
  Future<List<Map<String, dynamic>>> getRestockedItems({
    String? branchId,
    String? search,
    String? status,
  }) async {
    try {
      final queryParams = <String, dynamic>{};
      if (branchId != null && branchId.isNotEmpty) {
        queryParams['branchId'] = branchId;
      }
      if (search != null && search.isNotEmpty) queryParams['search'] = search;
      if (status != null && status.isNotEmpty) queryParams['status'] = status;
      final res = await _apiClient.get(
        'outstock/pharmacy/restocked-items',
        queryParameters: queryParams,
      );
      if (res.statusCode == 200 && res.data != null) {
        final list =
            res.data['items'] ??
            res.data['restockedItems'] ??
            (res.data is List ? res.data : []);
        if (list is List) {
          return list
              .map((item) => Map<String, dynamic>.from(item as Map))
              .toList();
        }
      }
      return [];
    } catch (e) {
      debugPrint('⚠️ [OutstockRepo] Error fetching restocked items: $e');
      return [];
    }
  }

  /// تسجيل تم التواصل مع العميل للصنف المتوفر
  Future<bool> markRestockedContacted(
    String deficiencyId, {
    String? notes,
  }) async {
    try {
      final res = await _apiClient.post(
        'outstock/pharmacy/restocked-items/$deficiencyId/contacted',
        data: {'notes': ?notes},
      );
      return res.statusCode == 200 && res.data?['success'] == true;
    } catch (e) {
      debugPrint('⚠️ [OutstockRepo] Error marking restocked contacted: $e');
      return false;
    }
  }

  /// جلب مرتجعات طلبات العملاء
  Future<List<Map<String, dynamic>>> getOrderReturns({
    String? branchId,
    String? status,
    String? search,
  }) async {
    try {
      final queryParams = <String, dynamic>{};
      if (branchId != null && branchId.isNotEmpty) {
        queryParams['branchId'] = branchId;
      }
      if (status != null && status.isNotEmpty) queryParams['status'] = status;
      if (search != null && search.isNotEmpty) queryParams['search'] = search;
      final res = await _apiClient.get(
        'outstock/order-returns',
        queryParameters: queryParams,
      );
      if (res.statusCode == 200 && res.data != null) {
        final list = res.data['returns'] ?? (res.data is List ? res.data : []);
        if (list is List) {
          return list
              .map((item) => Map<String, dynamic>.from(item as Map))
              .toList();
        }
      }
      return [];
    } catch (e) {
      debugPrint('⚠️ [OutstockRepo] Error fetching order returns: $e');
      return [];
    }
  }

  /// إنشاء حركة مرتجع لطلب
  Future<Map<String, dynamic>?> createOrderReturn(
    String orderId,
    Map<String, dynamic> payload,
  ) async {
    try {
      final res = await _apiClient.post(
        'outstock/orders/$orderId/returns',
        data: payload,
      );
      if (res.statusCode == 200 &&
          res.data != null &&
          res.data['success'] == true) {
        return Map<String, dynamic>.from(res.data);
      }
      return null;
    } catch (e) {
      debugPrint('⚠️ [OutstockRepo] Error creating order return: $e');
      return null;
    }
  }

  /// رفع شكوى للمالك بخصوص تأخر الرد أو عدم توفر الصنف
  Future<bool> submitComplaint({
    required String orderId,
    required String itemId,
    required String complaintType,
    required String reason,
    required String createdBy,
  }) async {
    try {
      final payload = {
        'order_id': orderId,
        'item_id': itemId,
        'complaint_type': complaintType,
        'reason': reason,
        'created_by': createdBy,
      };
      final res = await _apiClient.post('outstock/complaints', data: payload);
      return res.statusCode == 200 && res.data?['success'] == true;
    } catch (e) {
      debugPrint('⚠️ [OutstockRepo] Error submitting complaint: $e');
      return false;
    }
  }

  /// مسح الروشتة بالكاميرا وتوليد الأصناف بواسطة الـ AI
  Future<List<Map<String, dynamic>>> scanPrescriptionAI(
    String imageBase64,
  ) async {
    try {
      final res = await _apiClient.post(
        'outstock/ai/scan-prescription',
        data: {'image_base64': imageBase64},
      );
      if (res.statusCode == 200 &&
          res.data != null &&
          res.data['items'] is List) {
        return List<Map<String, dynamic>>.from(res.data['items']);
      }
      return [];
    } catch (e) {
      debugPrint('⚠️ [OutstockRepo] Error scanning prescription AI: $e');
      return [];
    }
  }
}
