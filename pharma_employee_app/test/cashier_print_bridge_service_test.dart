import 'package:flutter_test/flutter_test.dart';
import 'package:pharma_employee_app/core/services/cashier_print_bridge_service.dart';
import 'package:pharma_employee_app/data/models/outstock/outstock_order_model.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  setUp(() {
    SharedPreferences.setMockInitialValues({});
  });

  test('parses PC QR pairing payload and persists settings', () async {
    final service = CashierPrintBridgeService.instance;
    await service.clearPairing();

    const qrJson =
        '{"v":1,"type":"pharma_print_bridge","bridgeId":"pb_abc123","branchId":"br_nasr","branchName":"فرع مدينة نصر","deviceName":"CASHIER-PC-01","ip":"192.168.1.44","port":9191,"secret":"sec_xyz_999","printerName":"XP-80C","printers":["XP-80C","Epson-TM20"]}';

    final cfg = await service.pairFromQrPayload(qrJson);
    expect(cfg.isPaired, isTrue);
    expect(cfg.hasLanCredentials, isTrue);
    expect(cfg.bridgeId, 'pb_abc123');
    expect(cfg.localIp, '192.168.1.44');
    expect(cfg.localPort, 9191);
    expect(cfg.branchId, 'br_nasr');
    expect(cfg.branchName, 'فرع مدينة نصر');
    expect(cfg.bridgeSecret, 'sec_xyz_999');
    expect(cfg.targetPrinterName, 'XP-80C');
    expect(cfg.activePrinter?.availablePrinters, ['XP-80C', 'Epson-TM20']);
  });

  test('supports multiple cashier printers and switching active printer', () async {
    final service = CashierPrintBridgeService.instance;
    await service.clearPairing();

    const qr1 =
        '{"v":1,"type":"pharma_print_bridge","bridgeId":"pb_pc1","branchId":"br_1","branchName":"الرئيسي","deviceName":"CASHIER-1","ip":"192.168.1.10","port":9191,"secret":"sec_1","printerName":"XP-80C"}';
    const qr2 =
        '{"v":1,"type":"pharma_print_bridge","bridgeId":"pb_pc2","branchId":"br_1","branchName":"الرئيسي","deviceName":"CASHIER-2","ip":"192.168.1.11","port":9191,"secret":"sec_2","printerName":"Epson-TM20"}';

    await service.pairFromQrPayload(qr1, customAlias: 'كاشير ١ - المدخل');
    final cfg2 = await service.pairFromQrPayload(
      qr2,
      customAlias: 'كاشير ٢ - الداخلي',
    );

    expect(cfg2.savedPrinters.length, 2);
    expect(cfg2.activePrinter?.alias, 'كاشير ٢ - الداخلي');
    expect(cfg2.localIp, '192.168.1.11');

    final firstId = cfg2.savedPrinters.first.id;
    final switched = await service.setActivePrinter(firstId);
    expect(switched.activePrinter?.alias, 'كاشير ١ - المدخل');
    expect(switched.localIp, '192.168.1.10');

    final afterDelete = await service.removePrinter(firstId);
    expect(afterDelete.savedPrinters.length, 1);
    expect(afterDelete.activePrinter?.alias, 'كاشير ٢ - الداخلي');
  });

  test('rejects invalid QR payload', () async {
    final service = CashierPrintBridgeService.instance;
    expect(
      () => service.pairFromQrPayload('{"type":"other_qr"}'),
      throwsFormatException,
    );
  });

  test('serializes OutstockOrderModel cleanly for PC bridge receipt', () {
    final order = OutstockOrderModel(
      id: 'ord_1',
      orderNumber: 'ORD-550',
      orderType: OutstockOrderType.customer,
      branchId: 'br_1',
      branchName: 'قناة السويس',
      customerName: 'محمد علي',
      customerPhone: '01099887766',
      orderReceiverCode: '102',
      orderReceiverName: 'د. أحمد',
      depositAmount: 40,
      totalAmount: 120,
      remainingAmount: 80,
      createdAt: DateTime(2026, 12, 10, 23, 0),
      items: const [
        OutstockOrderItemModel(
          id: 'it_1',
          orderId: 'ord_1',
          medicationName: 'Augmentin 1g',
          quantity: 1,
          price: 120,
          category: OutstockItemCategory.medication,
        ),
      ],
    );

    final serialized = CashierPrintBridgeService.instance.serializeOrderForBridge(
      order: order,
      pharmacyName: 'صيدليات مداواة',
      dualCopy: true,
    );

    expect(serialized['pharmacyName'], 'صيدليات مداواة');
    expect(serialized['dualCopy'], isTrue);
    final ordMap = serialized['order'] as Map<String, dynamic>;
    expect(ordMap['orderNumber'], 'ORD-550');
    expect(ordMap['customerName'], 'محمد علي');
    expect((ordMap['items'] as List).length, 1);
  });

  test('falls back to local PDF when bridge is not paired', () async {
    final service = CashierPrintBridgeService.instance;
    await service.clearPairing();

    final res = await service.dispatchPrintJob(
      jobId: 'job_unpaired_1',
      jobType: 'test_print',
      payload: {'branchName': 'الفرع'},
    );

    expect(res.success, isFalse);
    expect(res.shouldFallbackToLocalPdf, isTrue);
    expect(res.channel, PrintDispatchChannel.localPdf);
  });
}
