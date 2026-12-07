import 'dart:io';
import 'package:flutter_test/flutter_test.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:hive_flutter/hive_flutter.dart';
import 'package:pharma_employee_app/core/services/security_service.dart';
import 'package:pharma_employee_app/data/repositories/employee_repository.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  late Directory tempDir;

  setUpAll(() async {
    tempDir = await Directory.systemTemp.createTemp('pharma_resolution_test_');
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

  group('Session & Biometric Resolution Tests', () {
    test('Dual-tier security vault preserves and retrieves keys seamlessly across storage transitions', () async {
      final sec = SecurityService.instance;
      sec.setFallbackActiveForTesting(false);

      // Write key
      await sec.write('app_user_code', '101');
      await sec.write('app_user_pass', 'pass_secure_123');
      await sec.write('app_face_descriptor_101', '[0.12, 0.45, 0.78]');

      // Read back normally
      final code = await sec.read('app_user_code');
      expect(code, equals('101'));

      final pass = await sec.read('app_user_pass');
      expect(pass, equals('pass_secure_123'));

      final face = await sec.read('app_face_descriptor_101');
      expect(face, equals('[0.12, 0.45, 0.78]'));

      // Simulate hardware storage failure or empty hardware storage on restart
      sec.setFallbackActiveForTesting(true);
      final fallbackCode = await sec.read('app_user_code');
      expect(fallbackCode, equals('101'));

      final fallbackPass = await sec.read('app_user_pass');
      expect(fallbackPass, equals('pass_secure_123'));

      final fallbackFace = await sec.read('app_face_descriptor_101');
      expect(fallbackFace, equals('[0.12, 0.45, 0.78]'));

      sec.setFallbackActiveForTesting(false);
    });

    test('Face descriptor indexing and resolution works across employee id and code', () async {
      const empId = 'emp_101';
      const empCode = '101';
      const dummyDescriptor = '[-0.045, 0.128, 0.991, 0.334]';

      EmployeeRepository.indexFaceDescriptor(empId, empCode, dummyDescriptor);

      final byId = EmployeeRepository.getCachedFaceDescriptor(empId);
      expect(byId, equals(dummyDescriptor));

      final byCode = EmployeeRepository.getCachedFaceDescriptor('', empCode);
      expect(byCode, equals(dummyDescriptor));

      final byCleanId = EmployeeRepository.getCachedFaceDescriptor('101');
      expect(byCleanId, equals(dummyDescriptor));
    });
  });
}
