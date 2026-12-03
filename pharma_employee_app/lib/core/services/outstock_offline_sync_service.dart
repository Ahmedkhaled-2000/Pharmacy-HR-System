import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:hive_flutter/hive_flutter.dart';
import 'package:intl/intl.dart';

import '../../data/models/outstock/outstock_medication_model.dart';
import '../../data/models/outstock/outstock_order_model.dart';
import '../network/api_client.dart';
import 'app_notification_service.dart';
import 'network_connectivity_service.dart';

/// 📴 محرك حفظ الطلبات أوفلاين والمزامنة التلقائية الدقيقة (Offline-First Outbox Engine)
class OutstockOfflineSyncService {
  OutstockOfflineSyncService._();
  static final OutstockOfflineSyncService instance =
      OutstockOfflineSyncService._();

  static const String outboxBoxName = 'outstock_orders_outbox';
  static const String ordersCacheBoxName = 'outstock_orders_cache';
  static const String medsCacheBoxName = 'outstock_medications_cache';

  Box? _outboxBox;
  Box? _ordersCacheBox;
  Box? _medsCacheBox;
  bool _isSyncing = false;

  final ValueNotifier<int> pendingCountNotifier = ValueNotifier<int>(0);
  final ValueNotifier<bool> isSyncingNotifier = ValueNotifier<bool>(false);

  Future<void> initialize() async {
    try {
      if (!Hive.isBoxOpen(outboxBoxName)) {
        _outboxBox = await Hive.openBox(outboxBoxName);
      } else {
        _outboxBox = Hive.box(outboxBoxName);
      }

      if (!Hive.isBoxOpen(ordersCacheBoxName)) {
        _ordersCacheBox = await Hive.openBox(ordersCacheBoxName);
      } else {
        _ordersCacheBox = Hive.box(ordersCacheBoxName);
      }

      if (!Hive.isBoxOpen(medsCacheBoxName)) {
        _medsCacheBox = await Hive.openBox(medsCacheBoxName);
      } else {
        _medsCacheBox = Hive.box(medsCacheBoxName);
      }

      _updatePendingCount();

      // الاستماع المباشر لعودة الاتصال بالإنترنت
      NetworkConnectivityService.instance.onConnectivityChanged.listen((
        isOnline,
      ) {
        if (isOnline) {
          syncPendingOrders();
        }
      });
    } catch (e) {
      debugPrint('⚠️ [OutstockOfflineSync] Init notice: $e');
    }
  }

  void _updatePendingCount() {
    pendingCountNotifier.value = _outboxBox?.length ?? 0;
  }

  int get pendingOrdersCount => pendingCountNotifier.value;
  bool get isSyncing => isSyncingNotifier.value;

  /// 💾 حفظ كاش الطلبات الحديثة للقراءة أوفلاين
  Future<void> saveOrdersCache(List<OutstockOrderModel> orders) async {
    try {
      if (_ordersCacheBox == null) await initialize();
      final list = orders.map((o) => o.toMap()).toList();
      await _ordersCacheBox?.put('recent_orders', jsonEncode(list));
    } catch (e) {
      debugPrint('⚠️ [OutstockOfflineSync] Error saving orders cache: $e');
    }
  }

  /// 📖 استرجاع الطلبات من الكاش عند انقطاع الاتصال (دمج الكاش مع المعلقات أوفلاين)
  Future<List<OutstockOrderModel>> getCachedOrders() async {
    final List<OutstockOrderModel> result = [];
    try {
      if (_ordersCacheBox == null) await initialize();
      final raw = _ordersCacheBox?.get('recent_orders');
      if (raw != null) {
        final decoded = jsonDecode(raw.toString());
        if (decoded is List) {
          for (final item in decoded) {
            if (item is Map) {
              result.add(
                OutstockOrderModel.fromMap(Map<String, dynamic>.from(item)),
              );
            }
          }
        }
      }
    } catch (e) {
      debugPrint('⚠️ [OutstockOfflineSync] Error reading orders cache: $e');
    }

    // إضافة أي طلبات معلقة بالطابور لم يتم رفعها بعد
    final outboxOrders = getQueuedProvisionalOrders();
    for (final offOrd in outboxOrders) {
      if (!result.any((r) => r.id == offOrd.id)) {
        result.insert(0, offOrd);
      }
    }

    return result;
  }

  /// 💾 حفظ كاش كتالوج الأدوية للبحث أوفلاين
  Future<void> saveMedicationsCache(List<OutstockMedicationModel> meds) async {
    try {
      if (_medsCacheBox == null) await initialize();
      for (final m in meds) {
        if (m.name.isNotEmpty) {
          await _medsCacheBox?.put(
            m.name.toLowerCase().trim(),
            jsonEncode(m.toMap()),
          );
        }
      }
    } catch (_) {}
  }

  /// 🔍 البحث في كاش الأدوية المحلي عند غياب الإنترنت
  List<OutstockMedicationModel> searchCachedMedications(String query) {
    if (_medsCacheBox == null || query.trim().length < 2) return [];
    final q = query.trim().toLowerCase();
    final List<OutstockMedicationModel> list = [];
    try {
      for (final key in _medsCacheBox!.keys) {
        final raw = _medsCacheBox!.get(key);
        if (raw == null) continue;
        final map = jsonDecode(raw.toString());
        if (map is Map) {
          final med = OutstockMedicationModel.fromMap(
            Map<String, dynamic>.from(map),
          );
          if (med.name.toLowerCase().contains(q) ||
              (med.activeIngredient != null &&
                  med.activeIngredient!.toLowerCase().contains(q))) {
            list.add(med);
            if (list.length >= 20) break;
          }
        }
      }
    } catch (_) {}
    return list;
  }

  /// 📴 حفظ طلب محلياً في الطابور عند انقطاع الإنترنت وتوليد طلب مؤقت صالح للطباعة
  Future<OutstockOrderModel?> queueOrderOffline(
    Map<String, dynamic> orderPayload,
  ) async {
    try {
      if (_outboxBox == null) await initialize();
      final now = DateTime.now();
      final localId = 'offline_${now.millisecondsSinceEpoch}';
      final provisionalOrderNumber =
          'OFF-BRAN-${DateFormat('yyyyMMdd').format(now)}-${(now.millisecondsSinceEpoch % 10000).toString().padLeft(4, '0')}';

      orderPayload['local_id'] = localId;
      orderPayload['provisional_order_number'] = provisionalOrderNumber;
      orderPayload['queued_at'] = now.toIso8601String();

      await _outboxBox?.put(localId, jsonEncode(orderPayload));
      _updatePendingCount();

      debugPrint(
        '📴 [OutstockOfflineSync] Queued order locally: $localId (#$provisionalOrderNumber)',
      );

      // بناء موديل طلب مؤقت لتمكين الواجهة والطباعة من الاستمرار بسلاسة
      final rawItems = orderPayload['items'];
      final List<OutstockOrderItemModel> itemsList = [];
      if (rawItems is List) {
        for (var i = 0; i < rawItems.length; i++) {
          final it = rawItems[i];
          if (it is Map) {
            final m = Map<String, dynamic>.from(it);
            itemsList.add(
              OutstockOrderItemModel(
                id: 'off_item_${now.millisecondsSinceEpoch}_$i',
                orderId: localId,
                medicationName: m['medication_name']?.toString() ?? '',
                quantity: int.tryParse(m['quantity']?.toString() ?? '1') ?? 1,
                unitType: m['unit_type']?.toString() ?? 'علبة',
                price: double.tryParse(m['price']?.toString() ?? '0') ?? 0.0,
                category: OutstockItemCategory.fromString(
                  m['category']?.toString(),
                ),
                status: OutstockItemStatus.pending,
                isPriceEstimated: m['is_price_estimated'] == true,
                minPrice: double.tryParse(m['min_price']?.toString() ?? ''),
                maxPrice: double.tryParse(m['max_price']?.toString() ?? ''),
                procurementNotes:
                    m['notes']?.toString() ??
                    m['procurement_notes']?.toString() ??
                    '',
              ),
            );
          }
        }
      }

      final double dep =
          double.tryParse(orderPayload['deposit_amount']?.toString() ?? '0') ??
          0.0;
      final double tot = itemsList.fold(
        0.0,
        (sum, i) => sum + (i.price * i.quantity),
      );
      final double rem = tot > dep ? tot - dep : 0.0;

      final provisionalOrder = OutstockOrderModel(
        id: localId,
        orderNumber: provisionalOrderNumber,
        orderType: orderPayload['order_type'] == 'branch'
            ? OutstockOrderType.branch
            : OutstockOrderType.customer,
        branchId: orderPayload['branch_id']?.toString() ?? 'offline',
        branchName: 'الفرع المحلي 📴',
        customerName: orderPayload['customer_name']?.toString() ?? '',
        customerPhone: orderPayload['customer_phone']?.toString() ?? '',
        customerAddress: orderPayload['customer_address']?.toString(),
        deliveryZone: orderPayload['delivery_zone']?.toString(),
        deliveryOption: orderPayload['delivery_option']?.toString() ?? 'pickup',
        orderReceiverCode:
            orderPayload['order_receiver_code']?.toString() ?? '',
        orderReceiverName:
            orderPayload['order_receiver_name']?.toString() ?? 'الموظف',
        urgency: OutstockUrgency.fromString(
          orderPayload['urgency']?.toString() ?? 'normal',
        ),
        status: 'pending',
        notes: '[📴 طلب مسجل أوفلاين] ${orderPayload['notes'] ?? ''}',
        depositAmount: dep,
        totalAmount: tot,
        remainingAmount: rem,
        netAmount: tot,
        paymentMethod: orderPayload['payment_method']?.toString() ?? 'cash',
        createdAt: now,
        items: itemsList,
      );

      // حفظ الطلب المؤقت في كاش القراءة المحلي لكي يظهر فوراً في القوائم
      final currentCached = await getCachedOrders();
      currentCached.insert(0, provisionalOrder);
      await saveOrdersCache(currentCached);

      return provisionalOrder;
    } catch (e) {
      debugPrint('⚠️ [OutstockOfflineSync] Error queueing order: $e');
      return null;
    }
  }

  /// جلب الطلبات المعلقة بالطابور كموديلات مؤقتة
  List<OutstockOrderModel> getQueuedProvisionalOrders() {
    if (_outboxBox == null || _outboxBox!.isEmpty) return [];
    final List<OutstockOrderModel> list = [];
    try {
      for (final key in _outboxBox!.keys) {
        final raw = _outboxBox!.get(key);
        if (raw == null) continue;
        final map = jsonDecode(raw.toString());
        if (map is Map) {
          final m = Map<String, dynamic>.from(map);
          final localId = m['local_id'] ?? key.toString();
          final ordNum = m['provisional_order_number'] ?? 'OFF-$localId';
          final rawItems = m['items'];
          final List<OutstockOrderItemModel> itemsList = [];
          if (rawItems is List) {
            for (var i = 0; i < rawItems.length; i++) {
              final it = rawItems[i];
              if (it is Map) {
                final im = Map<String, dynamic>.from(it);
                itemsList.add(
                  OutstockOrderItemModel(
                    id: 'off_item_${localId}_$i',
                    orderId: localId,
                    medicationName: im['medication_name']?.toString() ?? '',
                    quantity:
                        int.tryParse(im['quantity']?.toString() ?? '1') ?? 1,
                    unitType: im['unit_type']?.toString() ?? 'علبة',
                    price:
                        double.tryParse(im['price']?.toString() ?? '0') ?? 0.0,
                    category: OutstockItemCategory.fromString(
                      im['category']?.toString(),
                    ),
                    status: OutstockItemStatus.pending,
                  ),
                );
              }
            }
          }

          list.add(
            OutstockOrderModel(
              id: localId,
              orderNumber: ordNum,
              orderType: m['order_type'] == 'branch'
                  ? OutstockOrderType.branch
                  : OutstockOrderType.customer,
              branchId: m['branch_id']?.toString() ?? '',
              customerName: m['customer_name']?.toString() ?? '',
              customerPhone: m['customer_phone']?.toString() ?? '',
              customerAddress: m['customer_address']?.toString(),
              orderReceiverCode: m['order_receiver_code']?.toString() ?? '',
              orderReceiverName: m['order_receiver_name']?.toString() ?? '',
              status: 'pending',
              notes: '[📴 معلق للمزامنة] ${m['notes'] ?? ''}',
              createdAt:
                  DateTime.tryParse(m['queued_at']?.toString() ?? '') ??
                  DateTime.now(),
              items: itemsList,
            ),
          );
        }
      }
    } catch (_) {}
    return list;
  }

  /// 🔄 مزامنة كافة الطلبات المعلقة مع السيرفر فور توفر الاتصال
  Future<int> syncPendingOrders({VoidCallback? onSyncedSuccess}) async {
    if (_isSyncing || (_outboxBox?.isEmpty ?? true)) return 0;
    if (!NetworkConnectivityService.instance.isOnline) return 0;

    _isSyncing = true;
    isSyncingNotifier.value = true;
    int syncedCount = 0;

    try {
      final keys = List.from(_outboxBox!.keys);
      for (final key in keys) {
        final raw = _outboxBox!.get(key);
        if (raw == null) continue;

        try {
          final payload = Map<String, dynamic>.from(jsonDecode(raw.toString()));
          // تنظيف الحقول المؤقتة قبل الإرسال للسيرفر
          final sendPayload = Map<String, dynamic>.from(payload)
            ..remove('local_id')
            ..remove('provisional_order_number')
            ..remove('queued_at');

          final res = await ApiClient.instance.post(
            'outstock/orders',
            data: sendPayload,
          );
          if (res.statusCode == 200 || res.statusCode == 201) {
            await _outboxBox!.delete(key);
            syncedCount++;
          }
        } catch (e) {
          debugPrint('⚠️ [OutstockOfflineSync] Failed to sync order $key: $e');
        }
      }

      _updatePendingCount();

      if (syncedCount > 0) {
        AppNotificationService.showNotification(
          id: 88812,
          title: '🔄 تمت مزامنة طلبات النواقص',
          body:
              'تم رفع ومزامنة ($syncedCount) طلبات مسجلة أوفلاين مع السيرفر بنجاح.',
        );
        onSyncedSuccess?.call();
      }
    } finally {
      _isSyncing = false;
      isSyncingNotifier.value = false;
    }

    return syncedCount;
  }
}
