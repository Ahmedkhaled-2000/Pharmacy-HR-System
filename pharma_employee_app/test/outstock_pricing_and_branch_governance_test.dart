import 'package:flutter_test/flutter_test.dart';
import 'package:pharma_employee_app/data/models/outstock/outstock_order_model.dart';
import 'package:pharma_employee_app/data/models/user_model.dart';
import 'package:pharma_employee_app/presentation/providers/outstock/new_order_form_provider.dart';

void main() {
  group('1. Branch Governance & Workspace Switching Tests', () {
    test('Dedicated branch terminal vs regular employee with outstock permissions', () {
      // 1. حساب صيدلية مباشر كجهاز كشك مبيعات
      final branchTerminal = UserModel.fromMap({
        'id': 'branch_user_1',
        'name': 'كشك صيدلية فرع الرئيسي',
        'code': 'br_main',
        'role': 'branch',
        'branch_id': 'branch_main',
        'branch_name': 'المركز الرئيسي',
      });

      expect(branchTerminal.isDirectBranchTerminal, isTrue);
      expect(branchTerminal.canSwitchWorkspace, isFalse);

      // 2. موظف كادر بشري تم منحه صلاحية فرع صيدلية بنظام outstock
      final authorizedEmp = UserModel.fromMap({
        'id': 'emp_11',
        'name': 'د. أحمد خالد',
        'code': '11',
        'role': 'pharmacist',
        'branch_id': 'branch_1',
        'branch_name': 'صيدلية النصر',
        'unifiedAccess': {
          'role': 'pharmacist',
          'assignedRole': 'branch',
          'permissions': {
            'outstockHandling': {
              'canViewOrders': true,
              'canCreateOrders': true,
              'assignedBranchId': 'branch_specific_42',
            },
          },
        },
      });

      expect(authorizedEmp.isDirectBranchTerminal, isFalse);
      expect(authorizedEmp.isPharmacyOutstockAuthorized, isTrue);
      expect(authorizedEmp.canSwitchWorkspace, isTrue);
      expect(authorizedEmp.assignedOutstockBranchId, equals('branch_specific_42'));
    });
  });

  group('2. Approximate Price Range & Financial Calculations Tests', () {
    test('DraftOrderItem calculates effective min and max prices correctly', () {
      // صنف بسعر محدد
      final exactItem = DraftOrderItem(
        medicationName: 'بانادول أقراص',
        quantity: 2,
        category: OutstockItemCategory.medication,
        price: 50.0,
      );
      expect(exactItem.effectiveMinPrice, equals(50.0));
      expect(exactItem.effectiveMaxPrice, equals(50.0));

      // صنف بنطاق سعري تقريبي (من 100 إلى 200)
      final estimatedItem = DraftOrderItem(
        medicationName: 'سيروم فيتامين سي',
        quantity: 1,
        category: OutstockItemCategory.cosmetics,
        price: 150.0,
        isPriceEstimated: true,
        minPrice: 100.0,
        maxPrice: 200.0,
      );
      expect(estimatedItem.effectiveMinPrice, equals(100.0));
      expect(estimatedItem.effectiveMaxPrice, equals(200.0));
    });

    test('NewOrderFormState calculates 4 summary cards correctly with price range', () {
      final item1 = DraftOrderItem(
        medicationName: 'دواء أ',
        quantity: 2,
        category: OutstockItemCategory.medication,
        price: 50.0, // 100 ج.م
      );

      final item2 = DraftOrderItem(
        medicationName: 'مستحضر ب',
        quantity: 1,
        category: OutstockItemCategory.cosmetics,
        price: 150.0,
        isPriceEstimated: true,
        minPrice: 100.0,
        maxPrice: 200.0,
      );

      final state = NewOrderFormState(
        items: [item1, item2],
        depositAmount: 50.0,
        discountAmount: 10.0,
        discountType: 'fixed',
      );

      expect(state.hasEstimatedItems, isTrue);
      // إجمالي الأصناف: min = (2*50 + 1*100) = 200 | max = (2*50 + 1*200) = 300
      expect(state.subtotalMin, equals(200.0));
      expect(state.subtotalMax, equals(300.0));

      // الصافي بعد خصم 10 ج.م: min = 190 | max = 290
      expect(state.netMin, equals(190.0));
      expect(state.netMax, equals(290.0));

      // المتبقي بعد عربون 50 ج.م: min = 140 | max = 240
      expect(state.remainingMin, equals(140.0));
      expect(state.remainingMax, equals(240.0));
    });

    test('Discount lockdown enforces 0 discount when procurement locks it', () {
      final stateLocked = NewOrderFormState(
        isDiscountAllowed: false,
        discountAmount: 20.0, // should not affect calculations
        items: [
          DraftOrderItem(
            medicationName: 'كونجستال',
            quantity: 1,
            category: OutstockItemCategory.medication,
            price: 60.0,
          ),
        ],
      );

      expect(stateLocked.isDiscountAllowed, isFalse);
      expect(stateLocked.calculatedDiscount, equals(0.0));
      expect(stateLocked.netAmount, equals(60.0));
    });
  });

  group('3. OutstockOrderModel Serialization Tests', () {
    test('Serializes and deserializes price range and financial fields correctly', () {
      final itemMap = {
        'id': 'itm_1',
        'medication_name': 'أوجمنتين 1 جم',
        'quantity': 2,
        'unit_type': 'علبة',
        'price': 120.0,
        'is_price_estimated': true,
        'price_min': 110.0,
        'price_max': 130.0,
        'category': 'medication',
      };

      final item = OutstockOrderItemModel.fromMap(itemMap);
      expect(item.isPriceEstimated, isTrue);
      expect(item.priceMin, equals(110.0));
      expect(item.priceMax, equals(130.0));

      final serializedItem = item.toMap();
      expect(serializedItem['is_price_estimated'], isTrue);
      expect(serializedItem['price_min'], equals(110.0));
      expect(serializedItem['price_max'], equals(130.0));

      final orderMap = {
        'id': 'ord_1',
        'order_number': 'ORD-1001',
        'total_amount': 240.0,
        'deposit_amount': 40.0,
        'remaining_amount': 200.0,
        'discount_amount': 15.0,
        'discount_type': 'fixed',
        'net_amount': 225.0,
        'is_split_payment': true,
        'split_cash_amount': 20.0,
        'split_electronic_amount': 20.0,
        'items': [itemMap],
      };

      final order = OutstockOrderModel.fromMap(orderMap);
      expect(order.discountAmount, equals(15.0));
      expect(order.netAmount, equals(225.0));
      expect(order.isSplitPayment, isTrue);
      expect(order.splitCashAmount, equals(20.0));
      expect(order.splitElectronicAmount, equals(20.0));
      expect(order.items.first.isPriceEstimated, isTrue);
    });
  });
}
