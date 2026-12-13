import 'package:flutter_test/flutter_test.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:pharma_employee_app/data/models/outstock/outstock_order_model.dart';
import 'package:pharma_employee_app/presentation/providers/outstock/new_order_form_provider.dart';

void main() {
  group('1. Outstock Filter Accuracy Tests (Zero-Leakage of Unavailable Orders)', () {
    test('Order with all items marked unavailable is categorized as unavailable and NOT waiting', () {
      final orderJson = {
        'id': 'ord_1',
        'order_number': 'ORD-BRAN-20261119-3592',
        'branch_id': 'branch_1',
        'branch_name': 'فرع النصر',
        'customer_name': 'Ahmed Khaled',
        'customer_phone': '01000000000',
        'status': 'pending', // Parent order column is still pending in DB
        'urgency': 'normal',
        'created_at': '2026-11-19T17:46:00Z',
        'items': [
          {
            'id': 'item_1',
            'order_id': 'ord_1',
            'medication_name': 'أوجمنتين 1 جم',
            'quantity': 1,
            'unit_type': 'علبة',
            'status': 'unavailable_in_market',
            'notes': 'غير متوفر لدى جميع الوكلاء والموزعين',
          },
        ],
      };

      final order = OutstockOrderModel.fromMap(orderJson);

      // الفحص الدقيق: لا يجوز نهائياً أن يظهر هذا الطلب في قائمة "بانتظار الرد / المشتريات"
      expect(order.isWaitingProcurement, isFalse);
      expect(order.hasUnavailableItems, isTrue);
      expect(order.isAllUnavailable, isTrue);
      expect(order.isOrderReplied, isTrue);
    });

    test('Order with pending item is correctly categorized as waiting procurement', () {
      final orderJson = {
        'id': 'ord_2',
        'order_number': 'ORD-BRAN-20261119-3593',
        'branch_id': 'branch_1',
        'branch_name': 'فرع النصر',
        'customer_name': 'Mohamed Ali',
        'customer_phone': '01111111111',
        'status': 'pending',
        'urgency': 'normal',
        'created_at': '2026-11-19T18:00:00Z',
        'items': [
          {
            'id': 'item_2',
            'order_id': 'ord_2',
            'medication_name': 'كونكور 5 مجم',
            'quantity': 2,
            'unit_type': 'علبة',
            'status': 'pending',
          },
        ],
      };

      final order = OutstockOrderModel.fromMap(orderJson);

      expect(order.isWaitingProcurement, isTrue);
      expect(order.hasUnavailableItems, isFalse);
      expect(order.isAllUnavailable, isFalse);
    });

    test('Order with mixed items (one available and one unavailable) is treated as replied', () {
      final orderJson = {
        'id': 'ord_3',
        'order_number': 'ORD-BRAN-20261119-3594',
        'branch_id': 'branch_1',
        'branch_name': 'فرع النصر',
        'customer_name': 'Sara Ahmed',
        'customer_phone': '01222222222',
        'status': 'pending',
        'urgency': 'urgent',
        'created_at': '2026-11-19T18:30:00Z',
        'items': [
          {
            'id': 'item_3a',
            'order_id': 'ord_3',
            'medication_name': 'أدول أقراص',
            'quantity': 1,
            'unit_type': 'علبة',
            'status': 'available',
            'procurement_purchase_price': 30.0,
          },
          {
            'id': 'item_3b',
            'order_id': 'ord_3',
            'medication_name': 'صنف نادر جداً',
            'quantity': 1,
            'unit_type': 'علبة',
            'status': 'unavailable_in_market',
          },
        ],
      };

      final order = OutstockOrderModel.fromMap(orderJson);

      // لا يوجد بنود معلقة تنتظر المشتريات
      expect(order.isWaitingProcurement, isFalse);
      expect(order.isOrderReplied, isTrue);
      expect(order.hasAvailableItems, isTrue);
      expect(order.hasUnavailableItems, isTrue);
      expect(order.isAllUnavailable, isFalse);
    });
  });

  group('2. Cart Item Editing & Dynamic Price Range Re-calculation Tests', () {
    test('Updating an item in NewOrderFormState recalculates totals and ranges accurately', () {
      final container = ProviderContainer();
      addTearDown(container.dispose);
      final notifier = container.read(newOrderFormProvider.notifier);

      // 1. إضافة صنف أولي بسعر ثابت
      final added = notifier.addItem(
        medicationName: 'بانادول مايجرين',
        quantity: 1,
        category: OutstockItemCategory.medication,
        price: 60.0,
      );
      expect(added, isTrue);

      expect(notifier.state.items.length, equals(1));
      expect(notifier.state.subtotalAmount, equals(60.0));
      expect(notifier.state.hasEstimatedItems, isFalse);

      // 2. تعديل الصنف إلى صنف تجميلي بنطاق سعري تقريبي (من 150 إلى 250) بكمية 2
      final updated = notifier.updateItem(
        index: 0,
        medicationName: 'غسول سيرافي رغوي',
        quantity: 2,
        category: OutstockItemCategory.cosmetics,
        price: 200.0,
        isPriceEstimated: true,
        minPrice: 150.0,
        maxPrice: 250.0,
      );
      expect(updated, isTrue);

      final state = notifier.state;
      expect(state.items.length, equals(1));
      expect(state.items[0].medicationName, equals('غسول سيرافي رغوي'));
      expect(state.items[0].category, equals(OutstockItemCategory.cosmetics));
      expect(state.items[0].quantity, equals(2));
      expect(state.items[0].isPriceEstimated, isTrue);
      expect(state.hasEstimatedItems, isTrue);

      // الكمية 2 × النطاق (150 إلى 250) = 300 إلى 500 ج.م
      expect(state.subtotalMin, equals(300.0));
      expect(state.subtotalMax, equals(500.0));
      expect(state.netMin, equals(300.0));
      expect(state.netMax, equals(500.0));

      // 3. وضع عربون 100 ج.م والتحقق من حساب المتبقي عند الاستلام
      notifier.setDepositAmount(100.0);
      expect(notifier.state.remainingMin, equals(200.0)); // 300 - 100
      expect(notifier.state.remainingMax, equals(400.0)); // 500 - 100
    });
  });
}
