import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hive_flutter/hive_flutter.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:pharma_employee_app/core/services/device_provisioning_service.dart';
import 'package:pharma_employee_app/core/services/security_service.dart';
import 'package:pharma_employee_app/presentation/providers/auth_provider.dart';
import 'package:pharma_employee_app/presentation/screens/auth/login_screen.dart';

class _SpyAuthNotifier extends AuthNotifier {
  String? lastUsername;
  String? lastPassword;
  int loginCalls = 0;

  @override
  AuthState build() => const AuthState(
        isAuthenticated: false,
        isCheckingSession: false,
      );

  @override
  Future<bool> login(String code, String password) async {
    loginCalls++;
    lastUsername = code;
    lastPassword = password;
    return false;
  }
}

void main() {
  late Directory tempDir;

  setUpAll(() async {
    TestWidgetsFlutterBinding.ensureInitialized();
    tempDir = await Directory.systemTemp.createTemp('unified_login_test_');
    Hive.init(tempDir.path);
    FlutterSecureStorage.setMockInitialValues({});
    SharedPreferences.setMockInitialValues({});
    SecurityService.instance.setFallbackActiveForTesting(true);
  });

  tearDownAll(() async {
    try {
      await Hive.close();
      if (tempDir.existsSync()) {
        tempDir.deleteSync(recursive: true);
      }
    } catch (_) {}
  });

  group('Task 3: Unified Login Screen Parity Tests (Image 2)', () {
    testWidgets(
      'LoginScreen renders Image 2 unified UI without HR/OutStock mode toggle and zero 320dp overflow',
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

        try {
          final spyAuth = _SpyAuthNotifier();
          await tester.pumpWidget(
            ProviderScope(
              overrides: [
                authProvider.overrideWith(() => spyAuth),
              ],
              child: MaterialApp(
                theme: ThemeData(splashFactory: NoSplash.splashFactory),
                home: const Directionality(
                  textDirection: TextDirection.rtl,
                  child: LoginScreen(
                    initialProvisionedCompany: ProvisionedCompanyInfo(
                      id: 'comp_main',
                      code: 'MAIN-001',
                      name: 'منظومة صيدليات مداواة الطبية المتكاملة الممتدة',
                    ),
                  ),
                ),
              ),
            ),
          );
          await tester.pump(const Duration(milliseconds: 500));
          await tester.pump(const Duration(seconds: 2));
        } finally {
          FlutterError.onError = prevOnError;
        }

        expect(find.text('نظام إدارة الصيدليات الموحد'), findsOneWidget);
        expect(find.text('بوابة الموظف الذكية • الدخول المعتمد'), findsOneWidget);
        expect(find.text('MAIN-001'), findsOneWidget);
        expect(
          find.text('كود الموظف / يوزر الصيدلية / إدارة المشتريات'),
          findsOneWidget,
        );
        expect(
          find.text('كود الموظف، هاتف، أو يوزر الصيدلية المباشر'),
          findsOneWidget,
        );
        expect(find.text('كلمة المرور'), findsOneWidget);
        expect(find.text('تسجيل الدخول'), findsOneWidget);
        expect(
          find.text('🔒 اتصال آمن وموثق مع سيرفر إدارة الصيدليات المعتمد'),
          findsOneWidget,
        );
        expect(find.text('إلغاء ربط الجهاز أو تغيير المؤسسة'), findsOneWidget);

        // Must NOT have manual HR / OutStock mode toggle
        expect(find.text('دخول الموظفين (HR)'), findsNothing);
        expect(find.text('صيدلية OutStock'), findsNothing);

        // Must have zero RenderFlex overflow even on tight 320dp @1.3x
        expect(
          flutterErrors.map((e) => e.exceptionAsString()).join('\n'),
          isEmpty,
        );
      },
    );

    testWidgets(
      'LoginScreen normalizes Arabic/Persian digits and submits unified role auto',
      (tester) async {
        final spyAuth = _SpyAuthNotifier();
        await tester.pumpWidget(
          ProviderScope(
            overrides: [
              authProvider.overrideWith(() => spyAuth),
            ],
            child: MaterialApp(
              theme: ThemeData(splashFactory: NoSplash.splashFactory),
              home: const Directionality(
                textDirection: TextDirection.rtl,
                child: LoginScreen(),
              ),
            ),
          ),
        );
        await tester.pump(const Duration(milliseconds: 300));

        // Empty submission shows validation error without invoking provider
        await tester.tap(find.text('تسجيل الدخول'));
        await tester.pump();
        expect(find.text('يرجى كتابة كود الموظف وكلمة المرور'), findsOneWidget);
        expect(spyAuth.loginCalls, equals(0));

        // Enter Arabic digits + password and submit
        final textFields = find.byType(TextField);
        await tester.enterText(textFields.at(0), '١٠٥');
        await tester.enterText(textFields.at(1), 'secret١٢');
        await tester.tap(find.text('تسجيل الدخول'));
        await tester.pump();

        expect(spyAuth.loginCalls, equals(1));
        expect(spyAuth.lastUsername, equals('105'));
        expect(spyAuth.lastPassword, equals('secret12'));

        // Verify disposing LoginScreen cancels scoped timers without leaks
        await tester.pumpWidget(const SizedBox.shrink());
        await tester.pump();
      },
    );
  });
}
