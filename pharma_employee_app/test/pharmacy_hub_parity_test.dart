import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hive_flutter/hive_flutter.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:pharma_employee_app/core/services/app_realtime_socket_service.dart';
import 'package:pharma_employee_app/core/services/security_service.dart';
import 'package:pharma_employee_app/data/models/branch_model.dart';
import 'package:pharma_employee_app/data/models/outstock/outstock_order_model.dart';
import 'package:pharma_employee_app/data/models/outstock/outstock_procurement_item_model.dart';
import 'package:pharma_employee_app/data/models/user_model.dart';
import 'package:pharma_employee_app/presentation/providers/auth_provider.dart';
import 'package:pharma_employee_app/presentation/providers/outstock/pharmacy_orders_provider.dart';
import 'package:pharma_employee_app/presentation/providers/outstock/procurement_orders_provider.dart';
import 'package:pharma_employee_app/presentation/screens/outstock/pharmacy/pharmacy_orders_hub_screen.dart';
import 'package:pharma_employee_app/presentation/screens/outstock/procurement/procurement_manager_hub_screen.dart';

class _TestAuthNotifier extends AuthNotifier {
  final UserModel initialUser;
  _TestAuthNotifier(this.initialUser);

  @override
  AuthState build() => AuthState(
        isAuthenticated: true,
        isCheckingSession: false,
        user: initialUser,
      );
}

class _FakePharmacyOrdersNotifier extends PharmacyOrdersNotifier {
  final List<OutstockOrderModel> fixtureOrders;
  _FakePharmacyOrdersNotifier(this.fixtureOrders);

  @override
  PharmacyOrdersState build() => PharmacyOrdersState(
        orders: fixtureOrders,
        isLoading: false,
        activeTab: 'orders',
        subFilter: 'all',
      );

  @override
  Future<void> loadOrders({bool silent = false}) async {}
}

class _FakeProcurementOrdersNotifier extends ProcurementOrdersNotifier {
  final List<OutstockOrderModel> fixtureOrders;
  _FakeProcurementOrdersNotifier(this.fixtureOrders);

  @override
  ProcurementOrdersState build() => ProcurementOrdersState(
        individualOrders: fixtureOrders,
        aggregatedItems: [
          OutstockProcurementItemModel(
            medicationName: 'Regaine 5% Foam 73ml',
            category: OutstockItemCategory.cosmetics,
            totalQuantity: 2,
            unitType: 'علبة',
            ordersCount: 1,
            branchesCount: 1,
            branches: const [
              ProcurementBranchDemand(
                branchId: 'br_test',
                branchName: 'فرع الاختبار الرئيسي - مدينة نصر',
                quantity: 2,
                itemIds: ['it_proc_1'],
                isUrgent: true,
              ),
            ],
            itemIds: const ['it_proc_1'],
            hasUrgentOrder: true,
          ),
        ],
        viewMode: 'individual',
        categoryFilter: 'all',
        statusFilter: 'all_active',
        isLoading: false,
      );

  @override
  Future<void> loadOrders({
    bool silent = false,
    bool forceRefresh = false,
  }) async {}
}

void main() {
  late Directory tempDir;

  setUpAll(() async {
    TestWidgetsFlutterBinding.ensureInitialized();
    tempDir = await Directory.systemTemp.createTemp('pharmacy_hub_parity_test_');
    Hive.init(tempDir.path);
    FlutterSecureStorage.setMockInitialValues({});
    SharedPreferences.setMockInitialValues({});
    SecurityService.instance.setFallbackActiveForTesting(true);
    await SecurityService.instance.write('__test_init__', '1');
  });

  tearDownAll(() async {
    try {
      await Hive.close().timeout(const Duration(seconds: 2));
    } catch (_) {}
    try {
      if (tempDir.existsSync()) {
        tempDir.deleteSync(recursive: true);
      }
    } catch (_) {}
  });

  final multiRolePharmacist = UserModel(
    id: 'emp_test_pharm',
    code: '11',
    name: 'احمد خالد',
    jobTitle: 'صيدلي ومدير مشتريات',
    branchId: 'br_test',
    branchName: 'اختبار',
    branches: const [BranchModel(id: 'br_test', name: 'اختبار', code: 'TST')],
    unifiedAccess: const {
      'isEnabled': true,
      'permissions': {
        'pharmacyOrders': {'allowed': true, 'branchId': 'br_test'},
        'procurement': {'allowed': true, 'scope': 'all'},
      },
    },
  );

  final ownerAuthorizedPharmacist = UserModel(
    id: 'owner_master',
    code: 'saif',
    name: 'احمد خالد',
    jobTitle: 'مدير الصيدلية',
    role: 'owner',
    branchId: 'br_test',
    branchName: 'اختبار',
    branches: const [BranchModel(id: 'br_test', name: 'اختبار', code: 'TST')],
    unifiedAccess: const {
      'isEnabled': true,
      'permissions': {
        'pharmacyOrders': {'allowed': true, 'branchId': 'br_test'},
        'procurement': {'allowed': true, 'scope': 'all'},
      },
    },
  );

  final sampleOrders = [
    OutstockOrderModel.fromMap({
      'id': 'ord_7219',
      'order_number': 'ORD-BRAN-20261206-7219',
      'order_type': 'customer',
      'branch_id': 'br_test',
      'branch_name': 'اختبار',
      'customer_name': 'احمد عصام',
      'customer_phone': '01012345678',
      'total_amount': 610.0,
      'deposit_amount': 0.0,
      'created_at': DateTime(2026, 12, 6, 22, 55).toIso8601String(),
      'sent_to_procurement_at':
          DateTime.now().subtract(const Duration(minutes: 25)).toIso8601String(),
      'urgency': 'urgent',
      'items': [
        {
          'id': 'it_1',
          'medication_name': 'ريجاين 5% فوم 73 مل regaine 5 % topical foam (73 ml)',
          'quantity': 1,
          'price': 610.0,
          'category': 'medication',
          'item_status': 'pending',
        },
      ],
    }),
    OutstockOrderModel.fromMap({
      'id': 'ord_3432',
      'order_number': 'ORD-BRAN-20261206-3432',
      'order_type': 'customer',
      'branch_id': 'br_test',
      'branch_name': 'اختبار',
      'customer_name': 'اسراء سامح عبدالرحمن محمد',
      'customer_phone': '01099887766',
      'total_amount': 0.0,
      'deposit_amount': 0.0,
      'created_at': DateTime(2026, 12, 6, 20, 4).toIso8601String(),
      'sent_to_procurement_at':
          DateTime.now().subtract(const Duration(minutes: 60)).toIso8601String(),
      'items': [
        {
          'id': 'it_2',
          'medication_name': 'DOLLAR EYE CONTOUR CREAM 15GM',
          'quantity': 1,
          'category': 'cosmetics',
          'item_status': 'pending',
        },
        {
          'id': 'it_3',
          'medication_name': 'VIDAILY-CARE ACNE SKIN GEL 50GM',
          'quantity': 1,
          'category': 'cosmetics',
          'item_status': 'available',
        },
      ],
    }),
  ];

  Future<void> teardownWidget(WidgetTester tester) async {
    AppRealtimeSocketService.instance.disconnect();
    await tester.pumpWidget(const SizedBox.shrink());
    for (int i = 0; i < 6; i++) {
      await tester.pump(const Duration(seconds: 5));
    }
    tester.view.resetPhysicalSize();
    tester.view.resetDevicePixelRatio();
    tester.platformDispatcher.textScaleFactorTestValue = 1.0;
  }

  testWidgets('Pharmacy Branch IP Lockout screen has zero overflow at 320x640 @1.3x', (
    tester,
  ) async {
    tester.view.devicePixelRatio = 1.0;
    tester.view.physicalSize = const Size(320, 640);
    tester.platformDispatcher.textScaleFactorTestValue = 1.3;

    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          authProvider.overrideWith(() => _TestAuthNotifier(multiRolePharmacist)),
          pharmacyOrdersProvider.overrideWith(
            () => _FakePharmacyOrdersNotifier(sampleOrders),
          ),
        ],
        child: MaterialApp(
          theme: ThemeData(splashFactory: NoSplash.splashFactory),
          home: const Directionality(
            textDirection: TextDirection.rtl,
            child: PharmacyOrdersHubScreen(),
          ),
        ),
      ),
    );
    await tester.pump(const Duration(milliseconds: 100));
    expect(tester.takeException(), isNull);
    await teardownWidget(tester);
  });

  testWidgets('Image 5 & Image 3 Parity + Zero Overflow at 320x640 @1.3x on PharmacyOrdersHubScreen', (
    tester,
  ) async {
    tester.view.devicePixelRatio = 1.0;
    tester.view.physicalSize = const Size(320, 640);
    tester.platformDispatcher.textScaleFactorTestValue = 1.3;

    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          authProvider.overrideWith(() => _TestAuthNotifier(ownerAuthorizedPharmacist)),
          pharmacyOrdersProvider.overrideWith(
            () => _FakePharmacyOrdersNotifier(sampleOrders),
          ),
        ],
        child: MaterialApp(
          theme: ThemeData(splashFactory: NoSplash.splashFactory),
          home: const Directionality(
            textDirection: TextDirection.rtl,
            child: PharmacyOrdersHubScreen(),
          ),
        ),
      ),
    );
    await tester.pump(const Duration(milliseconds: 100));
    expect(tester.takeException(), isNull);

    // Verify Image 5 header, prominent CTA action button, KPI cards, search & tabs
    expect(find.text('طلبات عملاء الصيدلية 📦'), findsOneWidget);
    expect(find.text('طلب جديد +'), findsOneWidget);
    expect(find.text('تسجيل طلب عميل جديد +'), findsOneWidget);
    final ctaRect = tester.getRect(find.text('تسجيل طلب عميل جديد +'));
    expect(ctaRect.height, greaterThan(15.0));
    expect(find.text('بانتظار الرد'), findsOneWidget);
    expect(find.text('جاهز للتسليم'), findsOneWidget);
    expect(find.text('قيد التجهيز'), findsOneWidget);
    expect(
      find.text('بحث برقم الهاتف، اسم العميل، الصنف، أو رقم الطلب...'),
      findsOneWidget,
    );
    expect(find.text('طلبات العملاء الجارية 📦'), findsOneWidget);
    expect(find.text('الطلبات المسلمة 🛍️'), findsOneWidget);
    expect(find.text('#ORD-BRAN-20261206-7219'), findsOneWidget);
    expect(find.text('احمد عصام'), findsOneWidget);
    expect(find.text('واتساب العميل'), findsWidgets);
    expect(find.text('تعديل الطلب ✏️'), findsWidgets);
    expect(find.text('فاتورة PDF'), findsWidgets);
    expect(find.text('طباعة وقص 🖨️'), findsWidgets);

    // Open Image 3 Pharmacy Navigation Drawer & check all 9 sections + footer
    final scaffoldState = tester.state<ScaffoldState>(find.byType(Scaffold).first);
    scaffoldState.openDrawer();
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 350));
    expect(tester.takeException(), isNull);

    expect(find.text('بوابة الصيدلية وطلبات النواقص'), findsOneWidget);
    expect(find.text('طلبات العملاء'), findsOneWidget);
    expect(find.text('طلبات الفرع (نواقص ومخزون)'), findsOneWidget);
    expect(find.text('طلبات محولة من وإلى'), findsOneWidget);
    expect(find.text('مرتجعات طلبات العملاء'), findsOneWidget);

    // Scroll inside the Drawer ListView to assert remaining Image 3 sections
    final drawerListView = find.descendant(
      of: find.byType(Drawer),
      matching: find.byType(ListView),
    );
    await tester.drag(drawerListView, const Offset(0, -450));
    await tester.pump(const Duration(milliseconds: 100));
    expect(tester.takeException(), isNull);

    expect(find.text('متابعة طلبات المشتريات'), findsOneWidget);
    expect(find.text('البحث عن الأصناف والبدائل 🔍💊'), findsOneWidget);
    expect(find.text('الاستعلام وتصحيح الأصناف'), findsOneWidget);
    expect(find.text('أصناف أعيد توافرها'), findsOneWidget);

    await tester.drag(drawerListView, const Offset(0, -400));
    await tester.pump(const Duration(milliseconds: 100));
    expect(tester.takeException(), isNull);
    expect(find.text('بوابة واتساب الفرع'), findsOneWidget);
    expect(find.text('تسجيل الخروج من المنظومة'), findsOneWidget);

    await teardownWidget(tester);
  });

  testWidgets('ProcurementManagerHubScreen & Batch Bar render without overflow at 320x640 @1.3x', (
    tester,
  ) async {
    tester.view.devicePixelRatio = 1.0;
    tester.view.physicalSize = const Size(320, 640);
    tester.platformDispatcher.textScaleFactorTestValue = 1.3;

    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          authProvider.overrideWith(() => _TestAuthNotifier(multiRolePharmacist)),
          procurementOrdersProvider.overrideWith(
            () => _FakeProcurementOrdersNotifier(sampleOrders),
          ),
        ],
        child: MaterialApp(
          theme: ThemeData(splashFactory: NoSplash.splashFactory),
          home: const Directionality(
            textDirection: TextDirection.rtl,
            child: ProcurementManagerHubScreen(),
          ),
        ),
      ),
    );
    await tester.pump(const Duration(milliseconds: 100));
    expect(tester.takeException(), isNull);
    expect(find.text('إدارة المشتريات المركزية'), findsOneWidget);

    // Scroll first item checkbox into view and tap it to trigger floating batch decision bar
    final checkbox = find.byType(Checkbox).first;
    await tester.ensureVisible(checkbox);
    await tester.pump(const Duration(milliseconds: 50));
    await tester.tap(checkbox);
    await tester.pump(const Duration(milliseconds: 150));
    expect(tester.takeException(), isNull);

    expect(find.text('1 محدد'), findsOneWidget);

    // Open ProcurementNavigationDrawer
    final scaffoldState = tester.state<ScaffoldState>(find.byType(Scaffold).first);
    scaffoldState.openDrawer();
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 350));
    expect(tester.takeException(), isNull);

    expect(find.text('إدارة المشتريات والتوريدات المركزية'), findsOneWidget);
    expect(find.text('طلبات الفروع المجمعة والفردية'), findsOneWidget);

    await teardownWidget(tester);
  });
}
