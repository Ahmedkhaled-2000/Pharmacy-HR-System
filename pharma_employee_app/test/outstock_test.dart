import 'package:flutter_test/flutter_test.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:pharma_employee_app/data/models/outstock/outstock_order_model.dart';
import 'package:pharma_employee_app/data/models/user_model.dart';
import 'package:pharma_employee_app/presentation/providers/auth_provider.dart';
import 'package:pharma_employee_app/presentation/providers/outstock/new_order_form_provider.dart';
import 'package:pharma_employee_app/presentation/providers/outstock/outstock_workspace_provider.dart';

void main() {
  group('1. Outstock Models & Mandatory Category Selection Tests', () {
    test('OutstockItemCategory correctly parses medication vs cosmetics', () {
      expect(OutstockItemCategory.fromString('medication'), OutstockItemCategory.medication);
      expect(OutstockItemCategory.fromString('دواء'), OutstockItemCategory.medication);
      expect(OutstockItemCategory.fromString('cosmetics'), OutstockItemCategory.cosmetics);
      expect(OutstockItemCategory.fromString('مستحضرات تجميل'), OutstockItemCategory.cosmetics);
      expect(OutstockItemCategory.fromString('تجميل'), OutstockItemCategory.cosmetics);
    });

    test('OutstockOrderItemModel parses correctly with all attributes', () {
      final rawItem = {
        'id': 'itm_101',
        'order_id': 'ord_500',
        'medication_name': 'Panadol Extra 500mg',
        'quantity': 3,
        'unit_type': 'علبة',
        'price': 45.0,
        'category': 'medication',
        'item_status': 'available',
        'procurement_notes': 'تم التوريد من الشركة',
      };

      final item = OutstockOrderItemModel.fromMap(rawItem);
      expect(item.id, 'itm_101');
      expect(item.medicationName, 'Panadol Extra 500mg');
      expect(item.quantity, 3);
      expect(item.price, 45.0);
      expect(item.category, OutstockItemCategory.medication);
      expect(item.status, OutstockItemStatus.available);
      expect(item.procurementNotes, 'تم التوريد من الشركة');
    });

    test('OutstockOrderModel calculates elapsed SLA minutes and financial balance', () {
      final pastTime = DateTime.now().subtract(const Duration(minutes: 42));
      final rawOrder = {
        'id': 'ord_888',
        'order_number': 'ORD-2026-888',
        'order_type': 'customer',
        'branch_id': 'branch_rehab',
        'branch_name': 'فرع الرحاب',
        'customer_name': 'أحمد سعيد',
        'customer_phone': '01012345678',
        'delivery_zone': 'الرحاب - السوق الشرقي',
        'total_amount': 250.0,
        'deposit_amount': 100.0,
        'created_at': pastTime.toIso8601String(),
        'sent_to_procurement_at': pastTime.toIso8601String(),
        'items': [
          {
            'id': 'it_1',
            'medication_name': 'Aspirin Protect',
            'quantity': 2,
            'price': 50.0,
            'category': 'medication',
            'item_status': 'pending',
          },
          {
            'id': 'it_2',
            'medication_name': 'C-Retard 500mg',
            'quantity': 3,
            'price': 50.0,
            'category': 'medication',
            'item_status': 'available',
          }
        ],
      };

      final order = OutstockOrderModel.fromMap(rawOrder);
      expect(order.orderNumber, 'ORD-2026-888');
      expect(order.customerPhone, '01012345678');
      expect(order.totalAmount, 250.0);
      expect(order.depositAmount, 100.0);
      expect(order.remainingAmount, 150.0);
      expect(order.items.length, 2);
      expect(order.isWaitingProcurement, isTrue);
      expect(order.hasAvailableItems, isTrue);
      expect(order.elapsedMinutesSinceSent >= 41, isTrue);
    });
  });

  group('2. NewOrderFormNotifier Mandatory Validation Tests', () {
    test('Adding item fails if category is null (Mandatory Selection)', () {
      final container = ProviderContainer();
      final notifier = container.read(newOrderFormProvider.notifier);

      final result = notifier.addItem(
        medicationName: 'Panadol Extra',
        quantity: 2,
        category: null, // لم يتم تحديده
        price: 30.0,
      );

      expect(result, isFalse);
      expect(container.read(newOrderFormProvider).items.isEmpty, isTrue);
      expect(container.read(newOrderFormProvider).errorMessage, contains('تحديد نوع الصنف إلزامي'));
    });

    test('Adding item succeeds when category is explicitly selected', () {
      final container = ProviderContainer();
      final notifier = container.read(newOrderFormProvider.notifier);

      final result = notifier.addItem(
        medicationName: 'Serum Hyaluronic Acid',
        quantity: 1,
        category: OutstockItemCategory.cosmetics,
        price: 350.0,
      );

      expect(result, isTrue);
      expect(container.read(newOrderFormProvider).items.length, 1);
      expect(container.read(newOrderFormProvider).items.first.category, OutstockItemCategory.cosmetics);
      expect(container.read(newOrderFormProvider).items.first.price, 350.0);
    });

    test('Submitting order validates 11-digit phone and mandatory zone', () async {
      final container = ProviderContainer();
      final notifier = container.read(newOrderFormProvider.notifier);

      // Short phone
      notifier.setCustomerPhone('0101234');
      notifier.setCustomerName('محمد علي');
      final fail1 = await notifier.submitOrder(branchId: 'b_1');
      expect(fail1, isNull);
      expect(container.read(newOrderFormProvider).errorMessage, contains('11 رقماً'));

      // 11 digits but missing zone
      notifier.setCustomerPhone('01012345678');
      final fail2 = await notifier.submitOrder(branchId: 'b_1');
      expect(fail2, isNull);
      expect(container.read(newOrderFormProvider).errorMessage, contains('اختيار المنطقة / الحي إجبارياً'));
    });
  });

  group('3. Unified Workspace Resolution Tests', () {
    test('Standard employee without outstock permissions has only personal HR portal', () {
      final normalEmployee = const UserModel(
        id: 'emp_001',
        code: '101',
        name: 'د. خالد صيدلي',
        jobTitle: 'صيدلي',
      );

      final container = ProviderContainer(
        overrides: [
          authProvider.overrideWith(() => _MockAuthNotifier(normalEmployee)),
        ],
      );

      final wsState = container.read(outstockWorkspaceProvider);
      expect(wsState.availableWorkspaces.any((w) => w.id == 'hr_portal'), isTrue);
      // الصيدلي العادي غير المصرح له من المالك لا تفتح له صيدلية النواقص ولا المشتريات
      expect(wsState.availableWorkspaces.any((w) => w.id == 'pharmacy_hub'), isFalse);
      expect(wsState.availableWorkspaces.any((w) => w.id == 'procurement_hub'), isFalse);
      expect(wsState.hasMultipleWorkspaces, isFalse);
    });

    test('Employee with Unified Procurement Permission has HR Portal and Procurement Hub', () {
      final procEmp = const UserModel(
        id: 'emp_002',
        code: '105',
        name: 'مسؤول المشتريات',
        jobTitle: 'أخصائي مشتريات',
        unifiedAccess: {
          'isEnabled': true,
          'permissions': {
            'outstockHandling': {
              'enabled': true,
              'role': 'procurement_manager',
            }
          }
        },
      );

      final container = ProviderContainer(
        overrides: [
          authProvider.overrideWith(() => _MockAuthNotifier(procEmp)),
        ],
      );

      final wsState = container.read(outstockWorkspaceProvider);
      expect(wsState.hasMultipleWorkspaces, isTrue);
      expect(wsState.availableWorkspaces.any((w) => w.id == 'hr_portal'), isTrue);
      expect(wsState.availableWorkspaces.any((w) => w.id == 'procurement_hub'), isTrue);
    });

    test('Primary System Owner has access to all operational workspaces', () {
      final ownerUser = const UserModel(
        id: 'owner_saif',
        code: 'saif',
        name: 'سيف (المالك المعتمد)',
        jobTitle: 'مالك النظام',
        isOwner: true,
      );

      final container = ProviderContainer(
        overrides: [
          authProvider.overrideWith(() => _MockAuthNotifier(ownerUser)),
        ],
      );

      final wsState = container.read(outstockWorkspaceProvider);
      expect(wsState.hasMultipleWorkspaces, isTrue);
      expect(wsState.availableWorkspaces.any((w) => w.id == 'hr_portal'), isTrue);
      expect(wsState.availableWorkspaces.any((w) => w.id == 'procurement_hub'), isTrue);
      expect(wsState.availableWorkspaces.any((w) => w.id == 'cosmetics_hub'), isTrue);
      expect(wsState.availableWorkspaces.any((w) => w.id == 'pharmacy_hub'), isTrue);
      expect(wsState.availableWorkspaces.any((w) => w.id == 'branch_manager'), isTrue);
    });

    test('Direct Outstock Branch User routes to Pharmacy Hub directly', () {
      final branchUser = const UserModel(
        id: 'branch_user_rehab',
        code: 'br_rehab',
        name: 'فرع الرحاب',
        jobTitle: 'outstock_branch',
        branchId: 'branch_rehab',
        branchName: 'فرع الرحاب',
      );

      expect(branchUser.isOutstockBranch, isTrue);

      final container = ProviderContainer(
        overrides: [
          authProvider.overrideWith(() => _MockAuthNotifier(branchUser)),
        ],
      );

      final wsState = container.read(outstockWorkspaceProvider);
      // الفرع المباشر لا يملك بوابة موظف شخصية بل بوابة الصيدلية
      expect(wsState.availableWorkspaces.any((w) => w.id == 'hr_portal'), isFalse);
      expect(wsState.availableWorkspaces.any((w) => w.id == 'pharmacy_hub'), isTrue);
    });
  });
}

class _MockAuthNotifier extends AuthNotifier {
  final UserModel _mockUser;
  _MockAuthNotifier(this._mockUser);

  @override
  AuthState build() {
    return AuthState(
      isAuthenticated: true,
      isCheckingSession: false,
      user: _mockUser,
    );
  }
}
