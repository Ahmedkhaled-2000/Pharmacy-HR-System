import 'dart:io';
import 'package:flutter_test/flutter_test.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:hive_flutter/hive_flutter.dart';
import 'package:pharma_employee_app/data/repositories/auth_repository.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  late Directory tempDir;

  setUpAll(() async {
    tempDir = await Directory.systemTemp.createTemp('auth_repo_test_');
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

  group('AuthRepository Unit Tests', () {
    test('Empty employee code or password throws validation exception', () async {
      final repo = AuthRepository();

      expect(
        () => repo.login(username: '', password: '123'),
        throwsA(isA<Exception>()),
      );

      expect(
        () => repo.login(username: '101', password: ''),
        throwsA(isA<Exception>()),
      );
    });

    test('Invalid credentials or offline without server connection throws authentication or connection error', () async {
      final repo = AuthRepository();

      await expectLater(
        repo.login(username: '00', password: '123'),
        throwsA(predicate((e) =>
            e is Exception &&
            (e.toString().contains('بيانات الدخول') ||
                e.toString().contains('تعذر الاتصال بسيرفر')))),
      );
    });
  });
}
