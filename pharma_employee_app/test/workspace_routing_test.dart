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
import 'package:pharma_employee_app/data/models/user_model.dart';
import 'package:pharma_employee_app/data/repositories/employee_repository.dart';
import 'package:pharma_employee_app/main.dart';
import 'package:pharma_employee_app/presentation/providers/auth_provider.dart';
import 'package:pharma_employee_app/presentation/providers/employee_data_provider.dart';
import 'package:pharma_employee_app/presentation/providers/outstock/outstock_workspace_provider.dart';
import 'package:pharma_employee_app/presentation/providers/requests_provider.dart';
import 'package:pharma_employee_app/presentation/screens/dashboard_screen.dart';
import 'package:pharma_employee_app/presentation/screens/outstock/pharmacy/pharmacy_orders_hub_screen.dart';
import 'package:pharma_employee_app/presentation/screens/outstock/procurement/procurement_manager_hub_screen.dart';
import 'package:pharma_employee_app/presentation/screens/workspace/workspace_selection_screen.dart';
import 'package:pharma_employee_app/presentation/widgets/navigation/enterprise_drawer.dart';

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

class _IdleEmployeeDataNotifier extends EmployeeDataNotifier {
  final UserModel fixedUser;
  _IdleEmployeeDataNotifier(this.fixedUser);

  @override
  EmployeeDataState build() => EmployeeDataState(
        snapshot: EmployeeDataSnapshot(user: fixedUser),
      );

  @override
  Future<void> loadData([String? employeeCode]) async {}

  @override
  Future<void> refresh({bool force = false}) async {}
}

class _IdleRequestsNotifier extends RequestsNotifier {
  @override
  RequestsState build() => const RequestsState();

  @override
  Future<void> loadServerRequests([String? employeeCode]) async {}
}

void main() {
  late Directory tempDir;

  setUpAll(() async {
    TestWidgetsFlutterBinding.ensureInitialized();
    tempDir = await Directory.systemTemp.createTemp('workspace_routing_test_');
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

  final multiRoleUser = UserModel(
    id: 'emp_nada',
    code: '11',
    name: 'ندى اشرف محمود احمد',
    jobTitle: 'صيدلي ومدير مشتريات',
    branchId: 'br_1',
    branchName: 'الفرع الرئيسي',
    branches: const [BranchModel(id: 'br_1', name: 'الفرع الرئيسي', code: 'B1')],
    unifiedAccess: const {
      'isEnabled': true,
      'permissions': {
        'outstockHandling': {
          'enabled': true,
          'role': 'procurement_manager',
        },
      },
    },
  );

  const singleHrUser = UserModel(
    id: 'emp_solo',
    code: '55',
    name: 'أحمد علي',
    jobTitle: 'صيدلي',
    branchId: 'br_1',
    branchName: 'الفرع الرئيسي',
  );

  const directBranchUser = UserModel(
    id: 'branch_user_test',
    code: 'br_ekhtebar',
    name: 'احمد خالد',
    jobTitle: 'حساب فرع',
    branchId: 'br_ekhtebar',
    branchName: 'اختبار',
    outstockRole: 'branch',
    explicitRole: 'outstock_branch',
  );

  Future<void> drainTimersAndDispose(WidgetTester tester) async {
    AppRealtimeSocketService.instance.disconnect();
    await tester.pumpWidget(const SizedBox.shrink());
    for (int i = 0; i < 6; i++) {
      await tester.pump(const Duration(seconds: 5));
    }
    AppRealtimeSocketService.instance.disconnect();
  }

  group('Task 4: Workspace Selection Hub & Reactive Routing Tests', () {
    testWidgets(
      'Multi-role user lands on Image 1 WorkspaceSelectionScreen with zero 320dp overflow and switches to Procurement Hub',
      (tester) async {
        tester.view.physicalSize = const Size(320 * 1.3, 640 * 1.3);
        tester.view.devicePixelRatio = 1.3;
        addTearDown(() {
          tester.view.resetPhysicalSize();
          tester.view.resetDevicePixelRatio();
        });

        final flutterErrors = <FlutterErrorDetails>[];
        final prevOnError = FlutterError.onError;
        FlutterError.onError = (details) => flutterErrors.add(details);

        late ProviderContainer container;
        try {
          await tester.pumpWidget(
            ProviderScope(
              key: const ValueKey('multi_320'),
              overrides: [
                authProvider.overrideWith(() => _TestAuthNotifier(multiRoleUser)),
                employeeDataProvider.overrideWith(
                  () => _IdleEmployeeDataNotifier(multiRoleUser),
                ),
                requestsProvider.overrideWith(() => _IdleRequestsNotifier()),
              ],
              child: MaterialApp(
                theme: ThemeData(splashFactory: NoSplash.splashFactory),
                home: const Directionality(
                  textDirection: TextDirection.rtl,
                  child: AppAuthGate(initialProvisioned: true),
                ),
              ),
            ),
          );
          await tester.pump(const Duration(milliseconds: 200));
          container = ProviderScope.containerOf(
            tester.element(find.byType(WorkspaceSelectionScreen)),
          );
        } finally {
          FlutterError.onError = prevOnError;
        }

        expect(find.byType(WorkspaceSelectionScreen), findsOneWidget);
        expect(find.text('بوابة مساحات العمل والأنظمة'), findsOneWidget);
        expect(find.text('المستخدم الموحد · Unified Access Hub'), findsOneWidget);
        expect(find.text('مرحباً بك يا ندى اشرف محمود احمد'), findsOneWidget);
        expect(find.text('بوابتي الشخصية (HR Portal)'), findsOneWidget);

        // Scroll ListView on tight 320x640 viewport to bring Procurement card into view
        await tester.scrollUntilVisible(
          find.text('إدارة المشتريات (Procurement Hub)'),
          200,
          scrollable: find.byType(Scrollable).first,
        );
        expect(find.text('إدارة المشتريات (Procurement Hub)'), findsOneWidget);
        expect(
          find.text('تسجيل الخروج من الحساب والمنظومة 🚪'),
          findsOneWidget,
        );
        expect(
          flutterErrors.map((e) => e.exceptionAsString()).join('\n'),
          isEmpty,
        );

        // Reset viewport to normal phone size before testing Procurement Hub & HR Dashboard transitions
        tester.view.resetPhysicalSize();
        tester.view.resetDevicePixelRatio();

        // Tap Procurement Hub -> selects workspace cleanly and routes reactively
        await tester.tap(find.text('إدارة المشتريات (Procurement Hub)'));
        await tester.pump();
        await tester.pump(const Duration(milliseconds: 200));

        expect(
          container.read(outstockWorkspaceProvider).currentWorkspace?.id,
          equals('procurement_hub'),
        );
        expect(find.byType(ProcurementManagerHubScreen), findsOneWidget);

        // Reactive revocation: Owner revokes outstock access -> kicks back to DashboardScreen
        final revokedUser = multiRoleUser.copyWith(
          unifiedAccess: const {'isEnabled': false, 'permissions': {}},
        );
        container.read(authProvider.notifier).updateUser(revokedUser);
        await tester.pump();
        await tester.pump(const Duration(milliseconds: 200));

        expect(
          container.read(outstockWorkspaceProvider).hasMultipleWorkspaces,
          isFalse,
        );
        expect(
          container.read(outstockWorkspaceProvider).currentWorkspace?.id,
          equals('hr_portal'),
        );
        expect(find.byType(DashboardScreen), findsOneWidget);
        expect(find.byType(ProcurementManagerHubScreen), findsNothing);

        await drainTimersAndDispose(tester);
      },
    );

    testWidgets(
      'Single-workspace employee bypasses WorkspaceSelectionScreen straight to DashboardScreen',
      (tester) async {
        await tester.pumpWidget(
          ProviderScope(
            key: const ValueKey('solo_route'),
            overrides: [
              authProvider.overrideWith(() => _TestAuthNotifier(singleHrUser)),
              employeeDataProvider.overrideWith(
                () => _IdleEmployeeDataNotifier(singleHrUser),
              ),
              requestsProvider.overrideWith(() => _IdleRequestsNotifier()),
            ],
            child: MaterialApp(
              theme: ThemeData(splashFactory: NoSplash.splashFactory),
              home: const Directionality(
                textDirection: TextDirection.rtl,
                child: AppAuthGate(initialProvisioned: true),
              ),
            ),
          ),
        );
        await tester.pump(const Duration(milliseconds: 200));

        expect(find.byType(DashboardScreen), findsOneWidget);
        expect(find.byType(WorkspaceSelectionScreen), findsNothing);

        await drainTimersAndDispose(tester);
      },
    );

    testWidgets(
      'Direct branch terminal bypasses HR Portal & WorkspaceSelectionScreen straight to PharmacyOrdersHubScreen',
      (tester) async {
        await tester.pumpWidget(
          ProviderScope(
            key: const ValueKey('branch_route'),
            overrides: [
              authProvider.overrideWith(
                () => _TestAuthNotifier(directBranchUser),
              ),
            ],
            child: MaterialApp(
              theme: ThemeData(splashFactory: NoSplash.splashFactory),
              home: const Directionality(
                textDirection: TextDirection.rtl,
                child: AppAuthGate(initialProvisioned: true),
              ),
            ),
          ),
        );
        await tester.pump(const Duration(milliseconds: 200));

        expect(find.byType(PharmacyOrdersHubScreen), findsOneWidget);
        expect(find.byType(DashboardScreen), findsNothing);
        expect(find.byType(WorkspaceSelectionScreen), findsNothing);

        await drainTimersAndDispose(tester);
      },
    );

    testWidgets(
      'EnterpriseDrawer shows workspace switcher only when user has multiple workspaces',
      (tester) async {
        await tester.pumpWidget(
          ProviderScope(
            key: const ValueKey('drawer_multi'),
            overrides: [
              authProvider.overrideWith(() => _TestAuthNotifier(multiRoleUser)),
            ],
            child: MaterialApp(
              theme: ThemeData(splashFactory: NoSplash.splashFactory),
              home: Scaffold(
                body: EnterpriseDrawer(
                  user: multiRoleUser,
                  activeTab: 'dashboard',
                  onTabSelected: (_) {},
                  onLogout: () {},
                ),
              ),
            ),
          ),
        );
        await tester.pump();
        expect(
          find.text('تبديل مسار العمل / مساحات العمل 🔄'),
          findsOneWidget,
        );

        await tester.pumpWidget(
          ProviderScope(
            key: const ValueKey('drawer_solo'),
            overrides: [
              authProvider.overrideWith(() => _TestAuthNotifier(singleHrUser)),
            ],
            child: MaterialApp(
              theme: ThemeData(splashFactory: NoSplash.splashFactory),
              home: Scaffold(
                body: EnterpriseDrawer(
                  user: singleHrUser,
                  activeTab: 'dashboard',
                  onTabSelected: (_) {},
                  onLogout: () {},
                ),
              ),
            ),
          ),
        );
        await tester.pump();
        expect(
          find.text('تبديل مسار العمل / مساحات العمل 🔄'),
          findsNothing,
        );

        await drainTimersAndDispose(tester);
      },
    );
  });
}
