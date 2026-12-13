import 'package:flutter_test/flutter_test.dart';
import 'package:pharma_employee_app/core/network/api_client.dart';

void main() {
  group('ApiClient Path & URL Resolution Tests', () {
    test('sanitizePath handles all variants correctly', () {
      expect(ApiClient.sanitizePath('/punches/record'), equals('punches/record'));
      expect(ApiClient.sanitizePath('punches/record'), equals('punches/record'));
      expect(ApiClient.sanitizePath('/api/punches/record'), equals('punches/record'));
      expect(ApiClient.sanitizePath('api/punches/record'), equals('punches/record'));
      expect(ApiClient.sanitizePath('///api///punches/record'), equals('punches/record'));
      expect(ApiClient.sanitizePath('/settings'), equals('settings'));
      expect(ApiClient.sanitizePath('/auth/login'), equals('auth/login'));
      expect(ApiClient.sanitizePath('https://custom.com/api/test'), equals('https://custom.com/api/test'));
    });

    test('ApiClient defaultBaseUrl has trailing slash and resolves accurately', () {
      expect(ApiClient().dio.options.baseUrl.endsWith('/'), isTrue);
      
      final resolvedPunch = Uri.parse(ApiClient.baseUrl).resolve(ApiClient.sanitizePath('/punches/record'));
      expect(resolvedPunch.toString(), equals('https://pharmasystem.net/api/punches/record'));
      
      final resolvedSettings = Uri.parse(ApiClient.baseUrl).resolve(ApiClient.sanitizePath('/settings'));
      expect(resolvedSettings.toString(), equals('https://pharmasystem.net/api/settings'));
      
      final resolvedAuth = Uri.parse(ApiClient.baseUrl).resolve(ApiClient.sanitizePath('/auth/login'));
      expect(resolvedAuth.toString(), equals('https://pharmasystem.net/api/auth/login'));
    });

    test('updateBaseUrl guarantees trailing slash whether provided with or without it', () {
      ApiClient.updateBaseUrl('https://example.com/api');
      expect(ApiClient.baseUrl, equals('https://example.com/api/'));

      ApiClient.updateBaseUrl('https://example.com/api/');
      expect(ApiClient.baseUrl, equals('https://example.com/api/'));

      ApiClient.updateBaseUrl('https://example.com');
      expect(ApiClient.baseUrl, equals('https://example.com/api/'));

      // Restore default
      ApiClient.updateBaseUrl('https://pharmasystem.net');
      expect(ApiClient.baseUrl, equals('https://pharmasystem.net/api/'));
    });

    test('migrateLegacyOrigin silently upgrades sslip.io, raw IP, and pharmacore.site', () {
      expect(
        ApiClient.migrateLegacyOrigin('https://169-58-214-20.sslip.io/api'),
        equals('https://pharmasystem.net/api'),
      );
      expect(
        ApiClient.migrateLegacyOrigin('http://169.58.214.20:5000/api/'),
        equals('https://pharmasystem.net/api/'),
      );
      expect(
        ApiClient.migrateLegacyOrigin('https://pharmacore.site/api'),
        equals('https://pharmasystem.net/api'),
      );
      expect(
        ApiClient.migrateLegacyOrigin('https://alamal.pharmacore.site/api'),
        equals('https://alamal.pharmasystem.net/api'),
      );
      expect(
        ApiClient.migrateLegacyOrigin('https://pharmasystem.net/api/'),
        equals('https://pharmasystem.net/api/'),
      );
    });
  });
}
