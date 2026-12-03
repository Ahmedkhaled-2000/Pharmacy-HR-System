import 'dart:io';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hive_flutter/hive_flutter.dart';
import 'package:pharma_employee_app/main.dart';
import 'package:pharma_employee_app/presentation/screens/auth/login_screen.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  late Directory tempDir;

  setUpAll(() async {
    tempDir = await Directory.systemTemp.createTemp('pharma_widget_test_');
    Hive.init(tempDir.path);
    FlutterSecureStorage.setMockInitialValues({});
  });

  tearDownAll(() async {
    try {
      await Hive.close();
      if (tempDir.existsSync()) {
        tempDir.deleteSync(recursive: true);
      }
    } catch (_) {}
  });

  testWidgets(
    'PharmaEmployeeApp launches securely into AppAuthGate and splash screen',
    (WidgetTester tester) async {
      await tester.pumpWidget(const ProviderScope(child: PharmaEmployeeApp()));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 350));

      // Verify that launch renders system gate with employee portal splash
      expect(find.textContaining('بوابة الموظف'), findsOneWidget);
    },
  );

  testWidgets(
    'LoginScreen renders login form elements securely',
    (WidgetTester tester) async {
      await tester.pumpWidget(
        const ProviderScope(
          child: MaterialApp(
            home: LoginScreen(),
          ),
        ),
      );
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 350));

      expect(find.textContaining('تسجيل الدخول'), findsWidgets);
    },
  );
}
