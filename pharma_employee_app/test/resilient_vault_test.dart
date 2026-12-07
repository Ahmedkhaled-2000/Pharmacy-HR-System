import 'dart:io';
import 'package:flutter_test/flutter_test.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:hive_flutter/hive_flutter.dart';
import 'package:pharma_employee_app/core/services/security_service.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  late Directory tempDir;

  setUpAll(() async {
    tempDir = await Directory.systemTemp.createTemp('pharma_vault_test_');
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

  group('Multi-Tier Resilient Secure Storage Tests', () {
    test('Tier 1: Writes and reads securely when hardware storage is normal', () async {
      final sec = SecurityService.instance;
      sec.setFallbackActiveForTesting(false);

      await sec.write('test_company_code', 'PH-100');
      final val = await sec.read('test_company_code');
      expect(val, equals('PH-100'));

      await sec.delete('test_company_code');
      final deletedVal = await sec.read('test_company_code');
      expect(deletedVal, isNull);
    });

    test('Tier 2: Transparent fallback stores and retrieves encrypted data when fallback is active', () async {
      final sec = SecurityService.instance;
      sec.setFallbackActiveForTesting(true);
      expect(sec.isFallbackActive, isTrue);

      await sec.write('resilient_secret_token', 'TOKEN_XYZ_999');
      final readToken = await sec.read('resilient_secret_token');
      expect(readToken, equals('TOKEN_XYZ_999'));

      // Test overwriting
      await sec.write('resilient_secret_token', 'TOKEN_UPDATED_888');
      final updatedToken = await sec.read('resilient_secret_token');
      expect(updatedToken, equals('TOKEN_UPDATED_888'));

      // Test delete
      await sec.delete('resilient_secret_token');
      final deleted = await sec.read('resilient_secret_token');
      expect(deleted, isNull);

      // Reset
      sec.setFallbackActiveForTesting(false);
    });

    test('Master cipher key generation and encryption/decryption roundtrip', () async {
      final sec = SecurityService.instance;
      final key = await sec.getOrCreateMasterCipherKey();
      expect(key.length, equals(32));

      const plainText = 'Sensitive Employee Biometric Template #2026';
      final cipher = await sec.encryptSensitiveData(plainText);
      expect(cipher, isNotNull);
      expect(cipher, isNot(equals(plainText)));

      final decrypted = await sec.decryptSensitiveData(cipher!);
      expect(decrypted, equals(plainText));
    });
  });
}
