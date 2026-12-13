import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:mobile_scanner/mobile_scanner.dart';

import '../../../core/constants/app_colors.dart';
import '../../../core/services/cashier_print_bridge_service.dart';
import '../../providers/auth_provider.dart';

class PrintBridgeSettingsScreen extends ConsumerStatefulWidget {
  const PrintBridgeSettingsScreen({super.key});

  @override
  ConsumerState<PrintBridgeSettingsScreen> createState() =>
      _PrintBridgeSettingsScreenState();
}

class _PrintBridgeSettingsScreenState
    extends ConsumerState<PrintBridgeSettingsScreen> {
  PrintBridgeConfig _config = const PrintBridgeConfig();
  bool _loading = true;
  bool _scanningNetwork = false;
  String? _testingPrinterId;
  String? _refreshingPrinterId;
  List<DiscoveredPrintBridge> _discovered = [];

  @override
  void initState() {
    super.initState();
    _init();
  }

  Future<void> _init() async {
    final cfg = await CashierPrintBridgeService.instance.loadConfig();
    if (mounted) {
      setState(() {
        _config = cfg;
        _loading = false;
      });
    }
  }

  void _showSnack(String msg, {bool isError = false}) {
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Text(msg),
        backgroundColor:
            isError ? AppColors.danger : const Color(0xFF0D9488),
      ),
    );
  }

  Future<void> _openQrScanner() async {
    final controller = MobileScannerController(
      detectionSpeed: DetectionSpeed.noDuplicates,
      returnImage: false,
    );

    bool handled = false;
    await showModalBottomSheet(
      context: context,
      isScrollControlled: true,
      backgroundColor: const Color(0xFF0F172A),
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(22)),
      ),
      builder: (sheetCtx) {
        return SizedBox(
          height: MediaQuery.of(context).size.height * 0.72,
          child: Column(
            children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 14, 16, 10),
                child: Row(
                  mainAxisAlignment: MainAxisAlignment.spaceBetween,
                  children: [
                    const Text(
                      'وجّه الكاميرا إلى كود QR على كمبيوتر الكاشير',
                      style: TextStyle(
                        color: Colors.white,
                        fontWeight: FontWeight.bold,
                        fontSize: 13.5,
                      ),
                    ),
                    IconButton(
                      onPressed: () => Navigator.of(sheetCtx).pop(),
                      icon: const Icon(Icons.close, color: Colors.white70),
                    ),
                  ],
                ),
              ),
              Expanded(
                child: ClipRRect(
                  borderRadius: BorderRadius.circular(16),
                  child: Stack(
                    alignment: Alignment.center,
                    children: [
                      MobileScanner(
                        controller: controller,
                        onDetect: (capture) async {
                          if (handled) return;
                          final raw = capture.barcodes.firstOrNull?.rawValue;
                          if (raw == null || raw.isEmpty) return;
                          handled = true;
                          try {
                            final saved = await CashierPrintBridgeService
                                .instance
                                .pairFromQrPayload(raw);
                            if (sheetCtx.mounted) Navigator.of(sheetCtx).pop();
                            if (mounted) {
                              setState(() => _config = saved);
                              _showSnack(
                                '✅ تمت إضافة وتفعيل "${saved.activePrinter?.displayTitle ?? ''}"',
                              );
                            }
                          } catch (e) {
                            handled = false;
                            _showSnack('⚠️ كود غير صالح: $e', isError: true);
                          }
                        },
                      ),
                      Container(
                        width: 230,
                        height: 230,
                        decoration: BoxDecoration(
                          border: Border.all(
                            color: const Color(0xFF38BDF8),
                            width: 2.5,
                          ),
                          borderRadius: BorderRadius.circular(18),
                        ),
                      ),
                    ],
                  ),
                ),
              ),
              const SizedBox(height: 16),
            ],
          ),
        );
      },
    );
    await controller.dispose();
  }

  Future<void> _discoverDevices() async {
    setState(() => _scanningNetwork = true);
    final user = ref.read(authProvider).user;
    final branchId = user?.assignedOutstockBranchId ?? user?.branchId;

    final results = await Future.wait([
      CashierPrintBridgeService.instance.discoverLanBridges(),
      CashierPrintBridgeService.instance.fetchCloudBridges(branchId: branchId),
    ]);

    final combined = <String, DiscoveredPrintBridge>{};
    for (final b in results[1]) {
      combined[b.bridgeId] = b;
    }
    for (final b in results[0]) {
      combined[b.bridgeId] = b;
    }

    if (mounted) {
      setState(() {
        _discovered = combined.values.toList();
        _scanningNetwork = false;
      });
      if (_discovered.isEmpty) {
        _showSnack(
          'لم يتم العثور على أجهزة تلقائياً — تأكد من تشغيل Pharma Print Bridge على نفس الواي فاي أو امسح كود QR.',
          isError: true,
        );
      }
    }
  }

  Future<void> _promptPinAndPair(DiscoveredPrintBridge bridge) async {
    final pinCtrl = TextEditingController();
    final aliasCtrl = TextEditingController(text: bridge.deviceName);
    String selectedTargetPrinter = bridge.printerName;

    final ok = await showDialog<bool>(
      context: context,
      builder: (dlgCtx) => StatefulBuilder(
        builder: (dlgCtx, setDlgState) => AlertDialog(
          title: Text('إضافة ماكينة: ${bridge.deviceName}'),
          content: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  'أدخل رمز الاقتران (6 أرقام) الظاهر على شاشة أداة الطباعة (${bridge.ip}:${bridge.port}):',
                  style: const TextStyle(fontSize: 12.5),
                ),
                const SizedBox(height: 10),
                TextField(
                  controller: pinCtrl,
                  keyboardType: TextInputType.number,
                  maxLength: 6,
                  textAlign: TextAlign.center,
                  style: const TextStyle(
                    fontSize: 22,
                    fontWeight: FontWeight.bold,
                    letterSpacing: 6,
                  ),
                  decoration: const InputDecoration(
                    hintText: '------',
                    border: OutlineInputBorder(),
                  ),
                ),
                const SizedBox(height: 8),
                TextField(
                  controller: aliasCtrl,
                  decoration: const InputDecoration(
                    labelText: 'اسم مميز للطابعة (مثلاً: كاشير ١ - الباب)',
                    border: OutlineInputBorder(),
                  ),
                ),
                if (bridge.printers.isNotEmpty) ...[
                  const SizedBox(height: 12),
                  DropdownButtonFormField<String>(
                    initialValue: bridge.printers.contains(selectedTargetPrinter)
                        ? selectedTargetPrinter
                        : '',
                    isExpanded: true,
                    decoration: const InputDecoration(
                      labelText: 'الطابعة المستهدفة على هذا الكمبيوتر',
                      border: OutlineInputBorder(),
                    ),
                    items: [
                      const DropdownMenuItem(
                        value: '',
                        child: Text('الطابعة النشطة على الكمبيوتر'),
                      ),
                      ...bridge.printers.map(
                        (p) => DropdownMenuItem(value: p, child: Text(p)),
                      ),
                    ],
                    onChanged: (v) =>
                        setDlgState(() => selectedTargetPrinter = v ?? ''),
                  ),
                ],
              ],
            ),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.of(dlgCtx).pop(false),
              child: const Text('إلغاء'),
            ),
            ElevatedButton(
              onPressed: () => Navigator.of(dlgCtx).pop(true),
              child: const Text('إضافة وتفعيل'),
            ),
          ],
        ),
      ),
    );

    if (ok == true && pinCtrl.text.trim().length >= 4) {
      try {
        final saved = await CashierPrintBridgeService.instance.pairWithPin(
          ip: bridge.ip,
          port: bridge.port,
          pin: pinCtrl.text.trim(),
          customAlias: aliasCtrl.text.trim(),
          targetPrinterName: selectedTargetPrinter,
        );
        if (mounted) {
          setState(() => _config = saved);
          _showSnack('✅ تمت إضافة طابعة الكاشير وتفعيلها بنجاح');
        }
      } catch (e) {
        _showSnack('❌ فشل الربط: $e', isError: true);
      }
    }
    pinCtrl.dispose();
    aliasCtrl.dispose();
  }

  Future<void> _editPrinterProfile(CashierPrinterProfile profile) async {
    final aliasCtrl = TextEditingController(text: profile.alias);
    String selectedTarget = profile.targetPrinterName;
    List<String> avail = List<String>.from(profile.availablePrinters);

    final ok = await showDialog<bool>(
      context: context,
      builder: (dlgCtx) => StatefulBuilder(
        builder: (dlgCtx, setDlgState) => AlertDialog(
          title: const Text('تعديل بيانات ماكينة الكاشير'),
          content: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              TextField(
                controller: aliasCtrl,
                decoration: const InputDecoration(
                  labelText: 'الاسم المميز للطابعة',
                  border: OutlineInputBorder(),
                ),
              ),
              const SizedBox(height: 12),
              Row(
                children: [
                  Expanded(
                    child: DropdownButtonFormField<String>(
                      initialValue: avail.contains(selectedTarget)
                          ? selectedTarget
                          : '',
                      isExpanded: true,
                      decoration: const InputDecoration(
                        labelText: 'الطابعة على الكمبيوتر',
                        border: OutlineInputBorder(),
                      ),
                      items: [
                        const DropdownMenuItem(
                          value: '',
                          child: Text('الافتراضية على الكمبيوتر'),
                        ),
                        ...avail.map(
                          (p) => DropdownMenuItem(value: p, child: Text(p)),
                        ),
                      ],
                      onChanged: (v) =>
                          setDlgState(() => selectedTarget = v ?? ''),
                    ),
                  ),
                  IconButton(
                    tooltip: 'تحديث الطابعات من الكمبيوتر',
                    icon: const Icon(Icons.refresh_rounded),
                    onPressed: () async {
                      final fresh = await CashierPrintBridgeService.instance
                          .fetchBridgePrinters(profile);
                      setDlgState(() => avail = fresh);
                    },
                  ),
                ],
              ),
            ],
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.of(dlgCtx).pop(false),
              child: const Text('إلغاء'),
            ),
            ElevatedButton(
              onPressed: () => Navigator.of(dlgCtx).pop(true),
              child: const Text('حفظ'),
            ),
          ],
        ),
      ),
    );

    if (ok == true) {
      final updated = profile.copyWith(
        alias: aliasCtrl.text.trim().isNotEmpty
            ? aliasCtrl.text.trim()
            : profile.alias,
        targetPrinterName: selectedTarget,
        availablePrinters: avail,
      );
      final saved = await CashierPrintBridgeService.instance
          .updatePrinterProfile(updated);
      if (mounted) {
        setState(() => _config = saved);
        _showSnack('✅ تم تحديث بيانات الطابعة');
      }
    }
    aliasCtrl.dispose();
  }

  Future<void> _refreshPrintersOnCard(CashierPrinterProfile profile) async {
    setState(() => _refreshingPrinterId = profile.id);
    final fresh = await CashierPrintBridgeService.instance
        .fetchBridgePrinters(profile);
    final reloaded = await CashierPrintBridgeService.instance.loadConfig();
    if (mounted) {
      setState(() {
        _config = reloaded;
        _refreshingPrinterId = null;
      });
      _showSnack(
        fresh.isNotEmpty
            ? '🔄 تم جلب ${fresh.length} طابعة من ${profile.deviceName}'
            : 'لم يتم العثور على طابعات إضافية على هذا الجهاز',
      );
    }
  }

  Future<void> _runTestPrint([CashierPrinterProfile? target]) async {
    final chosen = target ?? _config.activePrinter;
    if (chosen == null) return;
    setState(() => _testingPrinterId = chosen.id);
    final res = await CashierPrintBridgeService.instance.sendTestPrint(
      targetPrinter: chosen,
    );
    if (mounted) {
      setState(() => _testingPrinterId = null);
      _showSnack(res.message, isError: !res.success);
    }
  }

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final printers = _config.savedPrinters;

    return Scaffold(
      appBar: AppBar(
        title: const Text(
          'إعدادات طابعات الكاشير (LAN + السيرفر)',
          style: TextStyle(fontSize: 15.5, fontWeight: FontWeight.bold),
        ),
      ),
      body: _loading
          ? const Center(child: CircularProgressIndicator())
          : SingleChildScrollView(
              padding: const EdgeInsets.all(16),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  // ملخص الحالة الحالية
                  Container(
                    padding: const EdgeInsets.all(15),
                    decoration: BoxDecoration(
                      color: _config.isPaired
                          ? const Color(0xFF0D9488).withValues(alpha: 0.12)
                          : (isDark
                                ? AppColors.darkSurface
                                : Colors.orange.shade50),
                      borderRadius: BorderRadius.circular(16),
                      border: Border.all(
                        color: _config.isPaired
                            ? const Color(0xFF0D9488)
                            : Colors.orange.shade300,
                      ),
                    ),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Row(
                          children: [
                            Icon(
                              _config.isPaired
                                  ? Icons.print_rounded
                                  : Icons.print_disabled_rounded,
                              color: _config.isPaired
                                  ? const Color(0xFF0D9488)
                                  : Colors.orange.shade700,
                            ),
                            const SizedBox(width: 8),
                            Expanded(
                              child: Text(
                                _config.isPaired
                                    ? 'الطابعة النشطة: ${_config.activePrinter!.displayTitle}'
                                    : 'لم يتم إضافة أي طابعة كاشير بعد',
                                style: const TextStyle(
                                  fontWeight: FontWeight.bold,
                                  fontSize: 14,
                                ),
                              ),
                            ),
                            if (printers.isNotEmpty)
                              Text(
                                '${printers.length} ماكينة',
                                style: const TextStyle(
                                  fontSize: 11.5,
                                  fontWeight: FontWeight.bold,
                                  color: Color(0xFF0D9488),
                                ),
                              ),
                          ],
                        ),
                        const SizedBox(height: 6),
                        Text(
                          _config.isPaired
                              ? _config.activePrinter!.displaySubtitle
                              : 'امسح كود QR من برنامج Pharma Print Bridge على كمبيوتر الكاشير أو ابحث في الشبكة لإضافة ماكينة أو أكثر.',
                          style: TextStyle(
                            fontSize: 12,
                            color: isDark
                                ? Colors.grey.shade300
                                : Colors.grey.shade700,
                          ),
                        ),
                      ],
                    ),
                  ),
                  const SizedBox(height: 14),

                  // أزرار إضافة ماكينة طابعة جديدة
                  Row(
                    children: [
                      Expanded(
                        child: ElevatedButton.icon(
                          onPressed: _openQrScanner,
                          style: ElevatedButton.styleFrom(
                            backgroundColor: AppColors.primary,
                            foregroundColor: Colors.white,
                            padding: const EdgeInsets.symmetric(vertical: 13),
                            shape: RoundedRectangleBorder(
                              borderRadius: BorderRadius.circular(12),
                            ),
                          ),
                          icon: const Icon(Icons.qr_code_scanner_rounded),
                          label: const Text(
                            'إضافة عبر QR',
                            style: TextStyle(fontWeight: FontWeight.bold),
                          ),
                        ),
                      ),
                      const SizedBox(width: 10),
                      Expanded(
                        child: OutlinedButton.icon(
                          onPressed: _scanningNetwork ? null : _discoverDevices,
                          style: OutlinedButton.styleFrom(
                            padding: const EdgeInsets.symmetric(vertical: 13),
                            shape: RoundedRectangleBorder(
                              borderRadius: BorderRadius.circular(12),
                            ),
                          ),
                          icon: _scanningNetwork
                              ? const SizedBox(
                                  width: 16,
                                  height: 16,
                                  child: CircularProgressIndicator(
                                    strokeWidth: 2,
                                  ),
                                )
                              : const Icon(Icons.wifi_find_rounded),
                          label: const Text(
                            'بحث بالشبكة',
                            style: TextStyle(fontWeight: FontWeight.bold),
                          ),
                        ),
                      ),
                    ],
                  ),

                  // قائمة الأجهزة المكتشفة للربط
                  if (_discovered.isNotEmpty) ...[
                    const SizedBox(height: 16),
                    const Text(
                      'أجهزة الكاشير المكتشفة (اضغط إضافة للربط):',
                      style: TextStyle(
                        fontWeight: FontWeight.bold,
                        fontSize: 13,
                      ),
                    ),
                    const SizedBox(height: 8),
                    ..._discovered.map(
                      (b) => Card(
                        margin: const EdgeInsets.only(bottom: 8),
                        child: ListTile(
                          leading: Icon(
                            b.source == 'udp'
                                ? Icons.wifi_rounded
                                : Icons.cloud_done_rounded,
                            color: b.source == 'udp'
                                ? const Color(0xFF0D9488)
                                : Colors.blue,
                          ),
                          title: Text(
                            '${b.deviceName} (${b.branchName.isNotEmpty ? b.branchName : b.branchId})',
                            style: const TextStyle(
                              fontWeight: FontWeight.bold,
                              fontSize: 13,
                            ),
                          ),
                          subtitle: Text(
                            '${b.ip}:${b.port} • ${b.printerName.isNotEmpty ? b.printerName : 'طابعة افتراضية'}',
                            style: const TextStyle(fontSize: 11.5),
                          ),
                          trailing: ElevatedButton(
                            onPressed: () => _promptPinAndPair(b),
                            child: const Text('إضافة'),
                          ),
                        ),
                      ),
                    ),
                  ],

                  // قائمة ماكينات الطابعات المحفوظة وتحديد الطابعة النشطة
                  if (printers.isNotEmpty) ...[
                    const SizedBox(height: 18),
                    Row(
                      mainAxisAlignment: MainAxisAlignment.spaceBetween,
                      children: [
                        const Text(
                          'ماكينات طابعات الكاشير المحفوظة:',
                          style: TextStyle(
                            fontWeight: FontWeight.bold,
                            fontSize: 13.5,
                          ),
                        ),
                        TextButton(
                          onPressed: () async {
                            await CashierPrintBridgeService.instance
                                .clearPairing();
                            await _init();
                            _showSnack('تم مسح كافة الطابعات المحفوظة');
                          },
                          child: const Text(
                            'مسح الكل',
                            style: TextStyle(color: Colors.red, fontSize: 12),
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 6),
                    ...printers.map((p) {
                      final isActive = p.id == _config.activePrinterId;
                      final isTesting = _testingPrinterId == p.id;
                      final isRefreshing = _refreshingPrinterId == p.id;

                      return Container(
                        margin: const EdgeInsets.only(bottom: 10),
                        decoration: BoxDecoration(
                          color: isActive
                              ? const Color(0xFF0284C7).withValues(alpha: 0.08)
                              : (isDark ? AppColors.darkSurface : Colors.white),
                          borderRadius: BorderRadius.circular(14),
                          border: Border.all(
                            color: isActive
                                ? const Color(0xFF0284C7)
                                : (isDark
                                      ? AppColors.darkBorder
                                      : const Color(0xFFE2E8F0)),
                            width: isActive ? 1.8 : 1,
                          ),
                        ),
                        child: Padding(
                          padding: const EdgeInsets.all(12),
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              InkWell(
                                onTap: () async {
                                  final next = await CashierPrintBridgeService
                                      .instance
                                      .setActivePrinter(p.id);
                                  if (mounted) {
                                    setState(() => _config = next);
                                    _showSnack(
                                      '✅ تم تحديد "${p.displayTitle}" للطباعة عليها',
                                    );
                                  }
                                },
                                child: Row(
                                  children: [
                                    Icon(
                                      isActive
                                          ? Icons.radio_button_checked_rounded
                                          : Icons.radio_button_off_rounded,
                                      color: isActive
                                          ? const Color(0xFF0284C7)
                                          : Colors.grey,
                                    ),
                                    const SizedBox(width: 10),
                                    Expanded(
                                      child: Column(
                                        crossAxisAlignment:
                                            CrossAxisAlignment.start,
                                        children: [
                                          Row(
                                            children: [
                                              Expanded(
                                                child: Text(
                                                  p.displayTitle,
                                                  style: const TextStyle(
                                                    fontWeight: FontWeight.bold,
                                                    fontSize: 13.5,
                                                  ),
                                                ),
                                              ),
                                              if (isActive)
                                                Container(
                                                  padding: const EdgeInsets
                                                      .symmetric(
                                                    horizontal: 8,
                                                    vertical: 2,
                                                  ),
                                                  decoration: BoxDecoration(
                                                    color: const Color(
                                                      0xFF0284C7,
                                                    ),
                                                    borderRadius:
                                                        BorderRadius.circular(
                                                          8,
                                                        ),
                                                  ),
                                                  child: const Text(
                                                    'محددة للطباعة',
                                                    style: TextStyle(
                                                      color: Colors.white,
                                                      fontSize: 10,
                                                      fontWeight:
                                                          FontWeight.bold,
                                                    ),
                                                  ),
                                                ),
                                            ],
                                          ),
                                          const SizedBox(height: 3),
                                          Text(
                                            p.displaySubtitle,
                                            style: TextStyle(
                                              fontSize: 11.5,
                                              color: isDark
                                                  ? Colors.grey.shade400
                                                  : Colors.grey.shade700,
                                            ),
                                          ),
                                        ],
                                      ),
                                    ),
                                  ],
                                ),
                              ),
                              if (p.availablePrinters.isNotEmpty) ...[
                                const SizedBox(height: 10),
                                DropdownButtonFormField<String>(
                                  initialValue: p.availablePrinters.contains(
                                        p.targetPrinterName,
                                      )
                                      ? p.targetPrinterName
                                      : '',
                                  isExpanded: true,
                                  decoration: const InputDecoration(
                                    labelText:
                                        'الطابعة المستهدفة على هذا الكمبيوتر',
                                    isDense: true,
                                    border: OutlineInputBorder(),
                                  ),
                                  items: [
                                    const DropdownMenuItem(
                                      value: '',
                                      child: Text(
                                        'الافتراضية النشطة على الكمبيوتر',
                                      ),
                                    ),
                                    ...p.availablePrinters.map(
                                      (name) => DropdownMenuItem(
                                        value: name,
                                        child: Text(name),
                                      ),
                                    ),
                                  ],
                                  onChanged: (val) async {
                                    final next = await CashierPrintBridgeService
                                        .instance
                                        .updatePrinterProfile(
                                          p.copyWith(
                                            targetPrinterName: val ?? '',
                                          ),
                                        );
                                    if (mounted) {
                                      setState(() => _config = next);
                                      _showSnack(
                                        '✅ تم تعيين الطابعة المستهدفة بنجاح',
                                      );
                                    }
                                  },
                                ),
                              ],
                              const SizedBox(height: 8),
                              Wrap(
                                spacing: 8,
                                runSpacing: 6,
                                children: [
                                  OutlinedButton.icon(
                                    onPressed: isTesting
                                        ? null
                                        : () => _runTestPrint(p),
                                    icon: isTesting
                                        ? const SizedBox(
                                            width: 14,
                                            height: 14,
                                            child: CircularProgressIndicator(
                                              strokeWidth: 2,
                                            ),
                                          )
                                        : const Icon(
                                            Icons.print_rounded,
                                            size: 15,
                                          ),
                                    label: const Text(
                                      'اختبار',
                                      style: TextStyle(fontSize: 11.5),
                                    ),
                                  ),
                                  OutlinedButton.icon(
                                    onPressed: isRefreshing
                                        ? null
                                        : () => _refreshPrintersOnCard(p),
                                    icon: isRefreshing
                                        ? const SizedBox(
                                            width: 14,
                                            height: 14,
                                            child: CircularProgressIndicator(
                                              strokeWidth: 2,
                                            ),
                                          )
                                        : const Icon(
                                            Icons.sync_rounded,
                                            size: 15,
                                          ),
                                    label: const Text(
                                      'جلب الطابعات',
                                      style: TextStyle(fontSize: 11.5),
                                    ),
                                  ),
                                  OutlinedButton.icon(
                                    onPressed: () => _editPrinterProfile(p),
                                    icon: const Icon(
                                      Icons.edit_rounded,
                                      size: 15,
                                    ),
                                    label: const Text(
                                      'تعديل',
                                      style: TextStyle(fontSize: 11.5),
                                    ),
                                  ),
                                  TextButton.icon(
                                    onPressed: () async {
                                      final next =
                                          await CashierPrintBridgeService
                                              .instance
                                              .removePrinter(p.id);
                                      if (mounted) {
                                        setState(() => _config = next);
                                        _showSnack('تم حذف الطابعة');
                                      }
                                    },
                                    icon: const Icon(
                                      Icons.delete_outline_rounded,
                                      size: 16,
                                      color: Colors.red,
                                    ),
                                    label: const Text(
                                      'حذف',
                                      style: TextStyle(
                                        color: Colors.red,
                                        fontSize: 11.5,
                                      ),
                                    ),
                                  ),
                                ],
                              ),
                            ],
                          ),
                        ),
                      );
                    }),
                  ],

                  if (printers.length > 1)
                    SwitchListTile(
                      contentPadding: EdgeInsets.zero,
                      title: const Text(
                        'السماح باختيار الطابعة عند كل طباعة',
                        style: TextStyle(
                          fontSize: 13,
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                      subtitle: const Text(
                        'عند تفعيله سيظهر لك اختيار سريع لماكينة الكاشير قبل إرسال الفاتورة.',
                        style: TextStyle(fontSize: 11),
                      ),
                      value: _config.askBeforePrinting,
                      onChanged: (val) async {
                        final next = _config.copyWith(askBeforePrinting: val);
                        await CashierPrintBridgeService.instance
                            .saveConfig(next);
                        setState(() => _config = next);
                      },
                    ),

                  const SizedBox(height: 14),
                  const Text(
                    'مسار الطباعة المفضل:',
                    style: TextStyle(fontWeight: FontWeight.bold, fontSize: 13.5),
                  ),
                  const SizedBox(height: 6),
                  ...PrintBridgeMode.values.map(
                    (m) => RadioListTile<PrintBridgeMode>(
                      value: m,
                      groupValue: _config.mode,
                      contentPadding: EdgeInsets.zero,
                      title: Text(
                        m.labelAr,
                        style: const TextStyle(fontSize: 13),
                      ),
                      onChanged: (val) async {
                        if (val == null) return;
                        final next = _config.copyWith(mode: val);
                        await CashierPrintBridgeService.instance
                            .saveConfig(next);
                        setState(() => _config = next);
                      },
                    ),
                  ),

                  SwitchListTile(
                    contentPadding: EdgeInsets.zero,
                    title: const Text(
                      'طباعة نسخة مزدوجة (العميل + الصيدلية)',
                      style: TextStyle(fontSize: 13),
                    ),
                    value: _config.dualCopy,
                    onChanged: (val) async {
                      final next = _config.copyWith(dualCopy: val);
                      await CashierPrintBridgeService.instance.saveConfig(next);
                      setState(() => _config = next);
                    },
                  ),

                  const SizedBox(height: 14),
                  ElevatedButton.icon(
                    onPressed: (_testingPrinterId != null || !_config.isPaired)
                        ? null
                        : () => _runTestPrint(),
                    style: ElevatedButton.styleFrom(
                      backgroundColor: const Color(0xFF0284C7),
                      foregroundColor: Colors.white,
                      padding: const EdgeInsets.symmetric(vertical: 14),
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(12),
                      ),
                    ),
                    icon: _testingPrinterId != null
                        ? const SizedBox(
                            width: 18,
                            height: 18,
                            child: CircularProgressIndicator(
                              color: Colors.white,
                              strokeWidth: 2,
                            ),
                          )
                        : const Icon(Icons.print_rounded),
                    label: const Text(
                      '🧪 طباعة فاتورة اختبار على الطابعة المحددة',
                      style: TextStyle(fontWeight: FontWeight.bold),
                    ),
                  ),
                ],
              ),
            ),
    );
  }
}
