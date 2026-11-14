import 'package:flutter_test/flutter_test.dart';
import 'package:pharma_employee_app/core/network/api_client.dart';

void main() {
  test('ApiClient URL resolution test', () {
    final client = ApiClient();
    print('ApiClient defaultBaseUrl: ${ApiClient.defaultBaseUrl}');
    print('ApiClient activeBaseUrl: ${ApiClient.baseUrl}');
    
    // Check what URI Dio will generate for '/punches/record'
    final options = client.dio.options;
    final testUri = Uri.parse(options.baseUrl).resolve('/punches/record');
    print('Resolved /punches/record: $testUri');
    
    final testUri2 = Uri.parse(options.baseUrl.endsWith('/') ? options.baseUrl : '${options.baseUrl}/').resolve('punches/record');
    print('Resolved punches/record with trailing slash baseUrl: $testUri2');
  });
}
