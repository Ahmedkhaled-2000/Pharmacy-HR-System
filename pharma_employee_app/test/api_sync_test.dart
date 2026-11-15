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
      expect(resolvedPunch.toString(), equals('https://169-58-214-20.sslip.io/api/punches/record'));
      
      final resolvedSettings = Uri.parse(ApiClient.baseUrl).resolve(ApiClient.sanitizePath('/settings'));
      expect(resolvedSettings.toString(), equals('https://169-58-214-20.sslip.io/api/settings'));
      
      final resolvedAuth = Uri.parse(ApiClient.baseUrl).resolve(ApiClient.sanitizePath('/auth/login'));
      expect(resolvedAuth.toString(), equals('https://169-58-214-20.sslip.io/api/auth/login'));
    });

    test('updateBaseUrl guarantees trailing slash whether provided with or without it', () {
      ApiClient.updateBaseUrl('https://example.com/api');
      expect(ApiClient.baseUrl, equals('https://example.com/api/'));

      ApiClient.updateBaseUrl('https://example.com/api/');
      expect(ApiClient.baseUrl, equals('https://example.com/api/'));

      ApiClient.updateBaseUrl('https://example.com');
      expect(ApiClient.baseUrl, equals('https://example.com/api/'));

      // Restore default
      ApiClient.updateBaseUrl('https://169-58-214-20.sslip.io');
      expect(ApiClient.baseUrl, equals('https://169-58-214-20.sslip.io/api/'));
    });
  });
}
