import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../../data/models/outstock/outstock_order_model.dart';
import '../network/api_client.dart';
import 'app_realtime_socket_service.dart';

enum PrintBridgeMode {
  auto('auto', 'تلقائي (كمبيوتر الكاشير + احتياطي السيرفر)'),
  lanOnly('lan_only', 'الشبكة المحلية فقط (Wi-Fi)'),
  cloudOnly('cloud_only', 'السيرفر السحابي فقط (4G / بيانات)'),
  androidPdf('android_pdf', 'طباعة الهاتف العادية (PDF)');

  final String value;
  final String labelAr;
  const PrintBridgeMode(this.value, this.labelAr);

  static PrintBridgeMode fromString(String? raw) {
    for (final m in PrintBridgeMode.values) {
      if (m.value == raw) return m;
    }
    return PrintBridgeMode.auto;
  }
}

enum PrintDispatchChannel { lan, cloud, localPdf, failed }

/// 🖨️ ملف تعريف ماكينة طابعة كاشير محفوظة (تدعم تعدد الماكينات والطابعات)
class CashierPrinterProfile {
  final String id;
  final String alias;
  final String bridgeId;
  final String bridgeSecret;
  final String localIp;
  final int localPort;
  final String branchId;
  final String branchName;
  final String deviceName;
  final String targetPrinterName;
  final List<String> availablePrinters;

  const CashierPrinterProfile({
    required this.id,
    required this.alias,
    this.bridgeId = '',
    this.bridgeSecret = '',
    this.localIp = '',
    this.localPort = 9191,
    this.branchId = '',
    this.branchName = '',
    this.deviceName = '',
    this.targetPrinterName = '',
    this.availablePrinters = const [],
  });

  bool get hasLanCredentials => localIp.isNotEmpty && bridgeSecret.isNotEmpty;
  bool get isValid =>
      hasLanCredentials || (bridgeId.isNotEmpty && branchId.isNotEmpty);

  String get displayTitle {
    if (alias.trim().isNotEmpty) return alias.trim();
    if (targetPrinterName.trim().isNotEmpty) return targetPrinterName.trim();
    if (deviceName.trim().isNotEmpty) return deviceName.trim();
    return localIp.isNotEmpty ? localIp : 'طابعة كاشير';
  }

  String get displaySubtitle {
    final parts = <String>[];
    if (targetPrinterName.trim().isNotEmpty) {
      parts.add('الطابعة: $targetPrinterName');
    }
    if (deviceName.trim().isNotEmpty) {
      parts.add('الجهاز: $deviceName');
    }
    if (localIp.isNotEmpty) {
      parts.add('$localIp:$localPort');
    }
    if (branchName.trim().isNotEmpty) {
      parts.add(branchName.trim());
    }
    return parts.join(' • ');
  }

  CashierPrinterProfile copyWith({
    String? id,
    String? alias,
    String? bridgeId,
    String? bridgeSecret,
    String? localIp,
    int? localPort,
    String? branchId,
    String? branchName,
    String? deviceName,
    String? targetPrinterName,
    List<String>? availablePrinters,
  }) {
    return CashierPrinterProfile(
      id: id ?? this.id,
      alias: alias ?? this.alias,
      bridgeId: bridgeId ?? this.bridgeId,
      bridgeSecret: bridgeSecret ?? this.bridgeSecret,
      localIp: localIp ?? this.localIp,
      localPort: localPort ?? this.localPort,
      branchId: branchId ?? this.branchId,
      branchName: branchName ?? this.branchName,
      deviceName: deviceName ?? this.deviceName,
      targetPrinterName: targetPrinterName ?? this.targetPrinterName,
      availablePrinters: availablePrinters ?? this.availablePrinters,
    );
  }

  Map<String, dynamic> toMap() => {
    'id': id,
    'alias': alias,
    'bridgeId': bridgeId,
    'bridgeSecret': bridgeSecret,
    'localIp': localIp,
    'localPort': localPort,
    'branchId': branchId,
    'branchName': branchName,
    'deviceName': deviceName,
    'targetPrinterName': targetPrinterName,
    'availablePrinters': availablePrinters,
  };

  factory CashierPrinterProfile.fromMap(Map<String, dynamic> m) {
    final rawAvail = m['availablePrinters'];
    final avail = rawAvail is List
        ? rawAvail.map((e) => e.toString()).where((e) => e.isNotEmpty).toList()
        : <String>[];
    return CashierPrinterProfile(
      id:
          m['id']?.toString() ??
          'cp_${m['bridgeId'] ?? DateTime.now().millisecondsSinceEpoch}',
      alias: m['alias']?.toString() ?? '',
      bridgeId: m['bridgeId']?.toString() ?? '',
      bridgeSecret: m['bridgeSecret']?.toString() ?? '',
      localIp: m['localIp']?.toString() ?? '',
      localPort: int.tryParse(m['localPort']?.toString() ?? '9191') ?? 9191,
      branchId: m['branchId']?.toString() ?? '',
      branchName: m['branchName']?.toString() ?? '',
      deviceName: m['deviceName']?.toString() ?? '',
      targetPrinterName: m['targetPrinterName']?.toString() ?? '',
      availablePrinters: avail,
    );
  }
}

class PrintBridgeConfig {
  final List<CashierPrinterProfile> savedPrinters;
  final String activePrinterId;
  final bool askBeforePrinting;
  final PrintBridgeMode mode;
  final bool dualCopy;

  const PrintBridgeConfig({
    this.savedPrinters = const [],
    this.activePrinterId = '',
    this.askBeforePrinting = false,
    this.mode = PrintBridgeMode.auto,
    this.dualCopy = true,
  });

  CashierPrinterProfile? get activePrinter {
    if (savedPrinters.isEmpty) return null;
    for (final p in savedPrinters) {
      if (p.id == activePrinterId) return p;
    }
    return savedPrinters.first;
  }

  String get bridgeId => activePrinter?.bridgeId ?? '';
  String get bridgeSecret => activePrinter?.bridgeSecret ?? '';
  String get localIp => activePrinter?.localIp ?? '';
  int get localPort => activePrinter?.localPort ?? 9191;
  String get branchId => activePrinter?.branchId ?? '';
  String get branchName => activePrinter?.branchName ?? '';
  String get deviceName => activePrinter?.deviceName ?? '';
  String get targetPrinterName => activePrinter?.targetPrinterName ?? '';

  bool get isPaired => activePrinter?.isValid == true;
  bool get hasLanCredentials => activePrinter?.hasLanCredentials == true;

  PrintBridgeConfig copyWith({
    List<CashierPrinterProfile>? savedPrinters,
    String? activePrinterId,
    bool? askBeforePrinting,
    PrintBridgeMode? mode,
    bool? dualCopy,
  }) {
    return PrintBridgeConfig(
      savedPrinters: savedPrinters ?? this.savedPrinters,
      activePrinterId: activePrinterId ?? this.activePrinterId,
      askBeforePrinting: askBeforePrinting ?? this.askBeforePrinting,
      mode: mode ?? this.mode,
      dualCopy: dualCopy ?? this.dualCopy,
    );
  }
}

class DiscoveredPrintBridge {
  final String bridgeId;
  final String branchId;
  final String branchName;
  final String deviceName;
  final String ip;
  final int port;
  final String printerName;
  final String printMode;
  final List<String> printers;
  final bool isOnline;
  final String source; // 'udp' | 'cloud'

  const DiscoveredPrintBridge({
    required this.bridgeId,
    required this.branchId,
    required this.branchName,
    required this.deviceName,
    required this.ip,
    required this.port,
    this.printerName = '',
    this.printMode = 'windows_silent',
    this.printers = const [],
    this.isOnline = true,
    this.source = 'udp',
  });
}

class CashierPrintResult {
  final bool success;
  final PrintDispatchChannel channel;
  final String message;
  final bool shouldFallbackToLocalPdf;
  final String? jobId;
  final String? printerAlias;

  const CashierPrintResult({
    required this.success,
    required this.channel,
    required this.message,
    this.shouldFallbackToLocalPdf = false,
    this.jobId,
    this.printerAlias,
  });
}

/// 🖨️ خدمة الربط المباشر مع أداة جسر طابعة الكاشير (LAN + Cloud Relay Fallback + تعدد الماكينات)
class CashierPrintBridgeService {
  CashierPrintBridgeService._();
  static final CashierPrintBridgeService instance =
      CashierPrintBridgeService._();

  static const _kSavedPrinters = 'pb_saved_printers_json';
  static const _kActivePrinterId = 'pb_active_printer_id';
  static const _kAskBeforePrint = 'pb_ask_before_print';
  static const _kMode = 'pb_mode';
  static const _kDualCopy = 'pb_dual_copy';

  // مفاتيح التوافق مع الإصدار السابق (للهجرة التلقائية)
  static const _kLegacyBridgeId = 'pb_bridge_id';
  static const _kLegacyBridgeSecret = 'pb_bridge_secret';
  static const _kLegacyLocalIp = 'pb_local_ip';
  static const _kLegacyLocalPort = 'pb_local_port';
  static const _kLegacyBranchId = 'pb_branch_id';
  static const _kLegacyBranchName = 'pb_branch_name';
  static const _kLegacyDeviceName = 'pb_device_name';

  final Dio _lanDio = Dio(
    BaseOptions(
      connectTimeout: const Duration(milliseconds: 2200),
      sendTimeout: const Duration(milliseconds: 3000),
      receiveTimeout: const Duration(milliseconds: 8000),
      headers: {'Content-Type': 'application/json'},
    ),
  );

  final ValueNotifier<PrintBridgeConfig> configNotifier =
      ValueNotifier<PrintBridgeConfig>(const PrintBridgeConfig());
  final ValueNotifier<CashierPrintResult?> lastResultNotifier =
      ValueNotifier<CashierPrintResult?>(null);

  bool _loaded = false;

  Future<PrintBridgeConfig> loadConfig() async {
    if (_loaded) return configNotifier.value;
    final prefs = await SharedPreferences.getInstance();

    final rawList = prefs.getString(_kSavedPrinters);
    List<CashierPrinterProfile> printers = [];
    if (rawList != null && rawList.trim().isNotEmpty) {
      try {
        final decoded = jsonDecode(rawList);
        if (decoded is List) {
          printers = decoded
              .whereType<Map>()
              .map(
                (m) =>
                    CashierPrinterProfile.fromMap(Map<String, dynamic>.from(m)),
              )
              .toList();
        }
      } catch (_) {}
    } else {
      // هجرة تلقائية من الإعداد الأحادي القديم إن وجد
      final legId = prefs.getString(_kLegacyBridgeId) ?? '';
      final legSecret = prefs.getString(_kLegacyBridgeSecret) ?? '';
      final legIp = prefs.getString(_kLegacyLocalIp) ?? '';
      final legBranch = prefs.getString(_kLegacyBranchId) ?? '';
      if ((legIp.isNotEmpty && legSecret.isNotEmpty) ||
          (legId.isNotEmpty && legBranch.isNotEmpty)) {
        final migrated = CashierPrinterProfile(
          id: 'cp_${legId.isNotEmpty ? legId : 'default'}',
          alias:
              prefs.getString(_kLegacyDeviceName) ?? 'طابعة الكاشير الرئيسية',
          bridgeId: legId,
          bridgeSecret: legSecret,
          localIp: legIp,
          localPort: prefs.getInt(_kLegacyLocalPort) ?? 9191,
          branchId: legBranch,
          branchName: prefs.getString(_kLegacyBranchName) ?? '',
          deviceName: prefs.getString(_kLegacyDeviceName) ?? '',
        );
        printers = [migrated];
      }
    }

    var activeId = prefs.getString(_kActivePrinterId) ?? '';
    if (activeId.isEmpty && printers.isNotEmpty) {
      activeId = printers.first.id;
    }

    final cfg = PrintBridgeConfig(
      savedPrinters: printers,
      activePrinterId: activeId,
      askBeforePrinting: prefs.getBool(_kAskBeforePrint) ?? false,
      mode: PrintBridgeMode.fromString(prefs.getString(_kMode)),
      dualCopy: prefs.getBool(_kDualCopy) ?? true,
    );
    configNotifier.value = cfg;
    _loaded = true;
    return cfg;
  }

  Future<void> saveConfig(PrintBridgeConfig cfg) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(
      _kSavedPrinters,
      jsonEncode(cfg.savedPrinters.map((p) => p.toMap()).toList()),
    );
    await prefs.setString(_kActivePrinterId, cfg.activePrinterId);
    await prefs.setBool(_kAskBeforePrint, cfg.askBeforePrinting);
    await prefs.setString(_kMode, cfg.mode.value);
    await prefs.setBool(_kDualCopy, cfg.dualCopy);

    // مزامنة المفاتيح المرجعية للطابعة النشطة
    final active = cfg.activePrinter;
    if (active != null) {
      await prefs.setString(_kLegacyBridgeId, active.bridgeId);
      await prefs.setString(_kLegacyBridgeSecret, active.bridgeSecret);
      await prefs.setString(_kLegacyLocalIp, active.localIp);
      await prefs.setInt(_kLegacyLocalPort, active.localPort);
      await prefs.setString(_kLegacyBranchId, active.branchId);
      await prefs.setString(_kLegacyBranchName, active.branchName);
      await prefs.setString(_kLegacyDeviceName, active.deviceName);
    }

    configNotifier.value = cfg;
    _loaded = true;
  }

  Future<void> clearPairing() async {
    final prefs = await SharedPreferences.getInstance();
    for (final k in [
      _kSavedPrinters,
      _kActivePrinterId,
      _kAskBeforePrint,
      _kLegacyBridgeId,
      _kLegacyBridgeSecret,
      _kLegacyLocalIp,
      _kLegacyLocalPort,
      _kLegacyBranchId,
      _kLegacyBranchName,
      _kLegacyDeviceName,
    ]) {
      await prefs.remove(k);
    }
    configNotifier.value = const PrintBridgeConfig();
    _loaded = true;
  }

  Future<PrintBridgeConfig> addOrUpdatePrinterProfile(
    CashierPrinterProfile profile, {
    bool setAsActive = true,
  }) async {
    final current = await loadConfig();
    final list = List<CashierPrinterProfile>.from(current.savedPrinters);

    // نبحث عن نفس (id) أو نفس (bridgeId + targetPrinterName)
    int idx = list.indexWhere((p) => p.id == profile.id);
    if (idx == -1 && profile.bridgeId.isNotEmpty) {
      idx = list.indexWhere(
        (p) =>
            p.bridgeId == profile.bridgeId &&
            p.targetPrinterName.trim() == profile.targetPrinterName.trim(),
      );
    }

    late CashierPrinterProfile savedProfile;
    if (idx != -1) {
      savedProfile = profile.copyWith(id: list[idx].id);
      list[idx] = savedProfile;
    } else {
      savedProfile = profile;
      list.add(savedProfile);
    }

    final next = current.copyWith(
      savedPrinters: list,
      activePrinterId: setAsActive || current.activePrinterId.isEmpty
          ? savedProfile.id
          : current.activePrinterId,
      mode: current.mode == PrintBridgeMode.androidPdf
          ? PrintBridgeMode.auto
          : current.mode,
    );
    await saveConfig(next);
    return next;
  }

  Future<PrintBridgeConfig> setActivePrinter(String printerId) async {
    final current = await loadConfig();
    if (!current.savedPrinters.any((p) => p.id == printerId)) {
      return current;
    }
    final next = current.copyWith(activePrinterId: printerId);
    await saveConfig(next);
    return next;
  }

  Future<PrintBridgeConfig> updatePrinterProfile(
    CashierPrinterProfile updated,
  ) async {
    final current = await loadConfig();
    final list = current.savedPrinters
        .map((p) => p.id == updated.id ? updated : p)
        .toList();
    final next = current.copyWith(savedPrinters: list);
    await saveConfig(next);
    return next;
  }

  Future<PrintBridgeConfig> removePrinter(String printerId) async {
    final current = await loadConfig();
    final list = current.savedPrinters.where((p) => p.id != printerId).toList();
    final nextActive = current.activePrinterId == printerId
        ? (list.isNotEmpty ? list.first.id : '')
        : current.activePrinterId;
    final next = current.copyWith(
      savedPrinters: list,
      activePrinterId: nextActive,
    );
    await saveConfig(next);
    return next;
  }

  List<String> _parsePrintersList(dynamic raw) {
    if (raw is! List) return const [];
    final out = <String>[];
    for (final item in raw) {
      if (item is String && item.trim().isNotEmpty) {
        out.add(item.trim());
      } else if (item is Map && item['name'] != null) {
        final name = item['name'].toString().trim();
        if (name.isNotEmpty) out.add(name);
      }
    }
    return out.toSet().toList();
  }

  /// فك كود الـ QR القادم من أداة الكمبيوتر وإضافته لقائمة ماكينات الطباعة
  Future<PrintBridgeConfig> pairFromQrPayload(
    String rawQr, {
    String? customAlias,
    String? targetPrinterName,
  }) async {
    final decoded = jsonDecode(rawQr.trim());
    if (decoded is! Map<String, dynamic> ||
        decoded['type'] != 'pharma_print_bridge') {
      throw const FormatException('كود الـ QR لا يخص أداة جسر طابعة الكاشير');
    }

    final bId = decoded['bridgeId']?.toString() ?? '';
    final devName = decoded['deviceName']?.toString() ?? '';
    final ip = decoded['ip']?.toString() ?? '';
    final chosenPrinter =
        targetPrinterName?.trim() ?? decoded['printerName']?.toString() ?? '';
    final avail = _parsePrintersList(decoded['printers']);

    final defaultAlias = customAlias?.trim().isNotEmpty == true
        ? customAlias!.trim()
        : (devName.isNotEmpty
              ? devName
              : (chosenPrinter.isNotEmpty
                    ? chosenPrinter
                    : 'طابعة كاشير ($ip)'));

    final profileId = chosenPrinter.isNotEmpty
        ? 'cp_${bId}_${chosenPrinter.hashCode}'
        : 'cp_${bId.isNotEmpty ? bId : DateTime.now().millisecondsSinceEpoch}';

    final profile = CashierPrinterProfile(
      id: profileId,
      alias: defaultAlias,
      bridgeId: bId,
      bridgeSecret: decoded['secret']?.toString() ?? '',
      localIp: ip,
      localPort: int.tryParse(decoded['port']?.toString() ?? '9191') ?? 9191,
      branchId: decoded['branchId']?.toString() ?? '',
      branchName: decoded['branchName']?.toString() ?? '',
      deviceName: devName,
      targetPrinterName: chosenPrinter,
      availablePrinters: avail,
    );

    return addOrUpdatePrinterProfile(profile, setAsActive: true);
  }

  /// الاقتران باستخدام رمز الـ PIN ذي الـ 6 أرقام عبر الشبكة المحلية
  Future<PrintBridgeConfig> pairWithPin({
    required String ip,
    required int port,
    required String pin,
    String? customAlias,
    String? targetPrinterName,
  }) async {
    final resp = await _lanDio.post(
      'http://$ip:$port/pair',
      data: {'pin': pin.trim(), 'deviceName': 'Pharma Android App'},
    );
    final data = resp.data;
    if (data is Map && data['success'] == true && data['pairing'] is Map) {
      final p = Map<String, dynamic>.from(data['pairing'] as Map);
      final bId = p['bridgeId']?.toString() ?? '';
      final devName = p['deviceName']?.toString() ?? '';
      final chosenPrinter =
          targetPrinterName?.trim() ?? p['printerName']?.toString() ?? '';
      final avail = _parsePrintersList(p['printers']);

      final profile = CashierPrinterProfile(
        id: chosenPrinter.isNotEmpty
            ? 'cp_${bId}_${chosenPrinter.hashCode}'
            : 'cp_${bId.isNotEmpty ? bId : DateTime.now().millisecondsSinceEpoch}',
        alias: customAlias?.trim().isNotEmpty == true
            ? customAlias!.trim()
            : (devName.isNotEmpty ? devName : 'طابعة الكاشير ($ip)'),
        bridgeId: bId,
        bridgeSecret: p['secret']?.toString() ?? '',
        localIp: p['ip']?.toString() ?? ip,
        localPort: int.tryParse(p['port']?.toString() ?? '$port') ?? port,
        branchId: p['branchId']?.toString() ?? '',
        branchName: p['branchName']?.toString() ?? '',
        deviceName: devName,
        targetPrinterName: chosenPrinter,
        availablePrinters: avail,
      );
      return addOrUpdatePrinterProfile(profile, setAsActive: true);
    }
    throw Exception(
      (data is Map ? data['error']?.toString() : null) ??
          'فشل الاقتران برمز الـ PIN',
    );
  }

  /// تحديث قائمة الطابعات المثبتة على كمبيوتر الكاشير مباشرة
  Future<List<String>> fetchBridgePrinters(
    CashierPrinterProfile profile,
  ) async {
    if (profile.hasLanCredentials) {
      try {
        final resp = await _lanDio.get(
          'http://${profile.localIp}:${profile.localPort}/printers',
          options: Options(headers: {'X-Bridge-Token': profile.bridgeSecret}),
        );
        final data = resp.data;
        if (data is Map && data['success'] == true) {
          final parsed = _parsePrintersList(data['printers']);
          if (parsed.isNotEmpty) {
            await updatePrinterProfile(
              profile.copyWith(availablePrinters: parsed),
            );
            return parsed;
          }
        }
      } catch (_) {}
    }

    final cloudList = await fetchCloudBridges(branchId: profile.branchId);
    final match = cloudList
        .where((b) => b.bridgeId == profile.bridgeId)
        .firstOrNull;
    if (match != null && match.printers.isNotEmpty) {
      await updatePrinterProfile(
        profile.copyWith(availablePrinters: match.printers),
      );
      return match.printers;
    }
    return profile.availablePrinters;
  }

  /// البحث التلقائي عن أجهزة جسر الطباعة على نفس شبكة الواي فاي عبر UDP Broadcast
  Future<List<DiscoveredPrintBridge>> discoverLanBridges({
    Duration timeout = const Duration(milliseconds: 1400),
  }) async {
    final found = <String, DiscoveredPrintBridge>{};
    RawDatagramSocket? socket;

    try {
      socket = await RawDatagramSocket.bind(InternetAddress.anyIPv4, 0);
      socket.broadcastEnabled = true;

      final sub = socket.listen((event) {
        if (event == RawSocketEvent.read) {
          final dg = socket?.receive();
          if (dg == null) return;
          try {
            final msg = utf8.decode(dg.data).trim();
            final decoded = jsonDecode(msg);
            if (decoded is Map && decoded['type'] == 'PHARMA_PRINT_BRIDGE') {
              final ip = decoded['ip']?.toString() ?? dg.address.address;
              final bId = decoded['bridgeId']?.toString() ?? ip;
              found[bId] = DiscoveredPrintBridge(
                bridgeId: bId,
                branchId: decoded['branchId']?.toString() ?? '',
                branchName: decoded['branchName']?.toString() ?? '',
                deviceName: decoded['deviceName']?.toString() ?? 'جهاز الكاشير',
                ip: ip,
                port:
                    int.tryParse(decoded['port']?.toString() ?? '9191') ?? 9191,
                printerName: decoded['printerName']?.toString() ?? '',
                printMode: decoded['printMode']?.toString() ?? 'windows_silent',
                printers: _parsePrintersList(decoded['printers']),
                isOnline: true,
                source: 'udp',
              );
            }
          } catch (_) {}
        }
      });

      final probe = utf8.encode('PHARMA_PRINT_DISCOVER');
      socket.send(probe, InternetAddress('255.255.255.255'), 9192);

      try {
        final ifaces = await NetworkInterface.list(
          type: InternetAddressType.IPv4,
        );
        for (final iface in ifaces) {
          for (final addr in iface.addresses) {
            final parts = addr.address.split('.');
            if (parts.length == 4) {
              final bcast = '${parts[0]}.${parts[1]}.${parts[2]}.255';
              socket.send(probe, InternetAddress(bcast), 9192);
            }
          }
        }
      } catch (_) {}

      await Future.delayed(timeout);
      await sub.cancel();
    } catch (e) {
      debugPrint('⚠️ [PrintBridge UDP Discover]: $e');
    } finally {
      socket?.close();
    }

    return found.values.toList();
  }

  /// جلب جسور الطباعة المسجلة للفرع من السيرفر (مفيد عند تغيّر IP الكمبيوتر أو العمل على 4G)
  Future<List<DiscoveredPrintBridge>> fetchCloudBridges({
    String? branchId,
  }) async {
    try {
      final resp = await ApiClient.instance.dio.get(
        'print-bridge/bridges',
        queryParameters: branchId != null && branchId.isNotEmpty
            ? {'branchId': branchId}
            : null,
      );
      final data = resp.data;
      if (data is Map && data['bridges'] is List) {
        return (data['bridges'] as List)
            .whereType<Map>()
            .map(
              (m) => DiscoveredPrintBridge(
                bridgeId: m['bridgeId']?.toString() ?? '',
                branchId: m['branchId']?.toString() ?? '',
                branchName: m['branchName']?.toString() ?? '',
                deviceName: m['deviceName']?.toString() ?? 'جهاز الكاشير',
                ip: m['localIp']?.toString() ?? '',
                port:
                    int.tryParse(m['localPort']?.toString() ?? '9191') ?? 9191,
                printerName: m['printerName']?.toString() ?? '',
                printMode: m['printMode']?.toString() ?? 'windows_silent',
                printers: _parsePrintersList(m['availablePrinters']),
                isOnline: m['isOnline'] == true,
                source: 'cloud',
              ),
            )
            .toList();
      }
    } catch (e) {
      debugPrint('⚠️ [PrintBridge Cloud Bridges]: $e');
    }
    return [];
  }

  Map<String, dynamic> serializeOrderForBridge({
    required OutstockOrderModel order,
    required String pharmacyName,
    String? branchPhone,
    String? branchAddress,
    bool? dualCopy,
  }) {
    return {
      'pharmacyName': pharmacyName,
      'branchName': order.branchName,
      'branchPhone': branchPhone ?? '',
      'branchAddress': branchAddress ?? '',
      'dualCopy': ?dualCopy,
      'order': {
        'id': order.id,
        'orderNumber': order.orderNumber,
        'branchId': order.branchId,
        'branchName': order.branchName,
        'customerName': order.customerName,
        'customerPhone': order.customerPhone,
        'customerAddress': order.customerAddress ?? '',
        'deliveryOption': order.deliveryOption,
        'deliveryZone': order.deliveryZone ?? '',
        'orderReceiverCode': order.orderReceiverCode,
        'orderReceiverName': order.orderReceiverName,
        'notes': order.notes,
        'depositAmount': order.depositAmount,
        'totalAmount': order.totalAmount,
        'remainingAmount': order.remainingAmount,
        'discountAmount': order.discountAmount,
        'discountType': order.discountType,
        'netAmount': order.netAmount,
        'paymentMethod': order.paymentMethod,
        'createdAt': order.createdAt.toIso8601String(),
        'items': order.items.map((it) => it.toMap()).toList(),
      },
    };
  }

  Future<CashierPrintResult> printOrderReceipt({
    required OutstockOrderModel order,
    String pharmacyName = 'مجموعة صيدليات مداواة',
    String? branchPhone,
    String? branchAddress,
    CashierPrinterProfile? targetPrinter,
  }) async {
    final cfg = await loadConfig();
    final payload = serializeOrderForBridge(
      order: order,
      pharmacyName: pharmacyName,
      branchPhone: branchPhone,
      branchAddress: branchAddress,
      dualCopy: cfg.dualCopy,
    );
    final jobId = 'ord_${order.id}_${DateTime.now().millisecondsSinceEpoch}';
    return dispatchPrintJob(
      jobId: jobId,
      jobType: 'order_receipt',
      payload: payload,
      explicitBranchId: order.branchId,
      targetPrinter: targetPrinter,
    );
  }

  Future<CashierPrintResult> printInquiryReceipt({
    required String branchName,
    required String pharmacistName,
    required String customerName,
    required String customerPhone,
    required String medicationName,
    required double depositAmount,
    String? branchId,
    CashierPrinterProfile? targetPrinter,
  }) async {
    final jobId = 'inq_${DateTime.now().millisecondsSinceEpoch}';
    return dispatchPrintJob(
      jobId: jobId,
      jobType: 'inquiry_receipt',
      explicitBranchId: branchId,
      targetPrinter: targetPrinter,
      payload: {
        'branchName': branchName,
        'pharmacistName': pharmacistName,
        'customerName': customerName,
        'customerPhone': customerPhone,
        'medicationName': medicationName,
        'depositAmount': depositAmount,
        'createdAt': DateTime.now().toIso8601String(),
      },
    );
  }

  Future<CashierPrintResult> sendTestPrint({
    CashierPrinterProfile? targetPrinter,
  }) async {
    final cfg = await loadConfig();
    final chosen = targetPrinter ?? cfg.activePrinter;
    final jobId = 'test_${DateTime.now().millisecondsSinceEpoch}';
    return dispatchPrintJob(
      jobId: jobId,
      jobType: 'test_print',
      explicitBranchId: chosen?.branchId ?? cfg.branchId,
      targetPrinter: chosen,
      payload: {
        'deviceName': chosen?.deviceName.isNotEmpty == true
            ? chosen!.deviceName
            : 'جهاز الكاشير',
        'branchName': chosen?.branchName.isNotEmpty == true
            ? chosen!.branchName
            : 'الفرع الرئيسي',
        if (chosen != null && chosen.targetPrinterName.isNotEmpty)
          'printerName': chosen.targetPrinterName,
      },
    );
  }

  /// الإرسال الذكي المزدوج للطابعة المحددة: LAN أولاً ثم السيرفر السحابي كمسار احتياطي
  Future<CashierPrintResult> dispatchPrintJob({
    required String jobId,
    required String jobType,
    required Map<String, dynamic> payload,
    String? explicitBranchId,
    CashierPrinterProfile? targetPrinter,
  }) async {
    final cfg = await loadConfig();

    if (cfg.mode == PrintBridgeMode.androidPdf) {
      const res = CashierPrintResult(
        success: false,
        channel: PrintDispatchChannel.localPdf,
        message: 'تم اختيار طباعة الهاتف العادية (PDF)',
        shouldFallbackToLocalPdf: true,
      );
      lastResultNotifier.value = res;
      return res;
    }

    final active = targetPrinter ?? cfg.activePrinter;
    final currentUser = AppRealtimeSocketService.instance.currentUser;
    final targetBranchId = (explicitBranchId?.trim().isNotEmpty == true)
        ? explicitBranchId!.trim()
        : ((active?.branchId.isNotEmpty == true)
              ? active!.branchId
              : (currentUser?.assignedOutstockBranchId ??
                    currentUser?.branchId ??
                    ''));

    // إذا لم يُربط جسر محلي أو سحابي بعد، نفتح طباعة الهاتف العادية دون تعطيل الموظف
    if ((active == null || !active.isValid) && targetBranchId.isEmpty) {
      const res = CashierPrintResult(
        success: false,
        channel: PrintDispatchChannel.localPdf,
        message: 'لم يتم ربط طابعة الكاشير بعد — جاري فتح طباعة الهاتف',
        shouldFallbackToLocalPdf: true,
      );
      lastResultNotifier.value = res;
      return res;
    }

    final targetPrinterName = active?.targetPrinterName.trim() ?? '';
    final enrichedPayload = <String, dynamic>{
      ...payload,
      if (targetPrinterName.isNotEmpty) 'targetPrinterName': targetPrinterName,
    };

    // 1️⃣ المسار الأساسي: الشبكة المحلية المباشرة (LAN Wi-Fi)
    if (cfg.mode != PrintBridgeMode.cloudOnly &&
        active != null &&
        active.hasLanCredentials) {
      final lanOk = await _tryPrintViaLan(
        profile: active,
        jobId: jobId,
        jobType: jobType,
        payload: enrichedPayload,
        requestedByName: currentUser?.name ?? '',
      );
      if (lanOk != null) {
        lastResultNotifier.value = lanOk;
        return lanOk;
      }

      if (cfg.mode == PrintBridgeMode.auto ||
          cfg.mode == PrintBridgeMode.lanOnly) {
        final refreshed = await _tryRefreshLanIpAndPrint(
          cfg: cfg,
          profile: active,
          jobId: jobId,
          jobType: jobType,
          payload: enrichedPayload,
          requestedByName: currentUser?.name ?? '',
        );
        if (refreshed != null) {
          lastResultNotifier.value = refreshed;
          return refreshed;
        }
      }
    }

    // 2️⃣ المسار الاحتياطي: السيرفر السحابي (Mobile Data 4G / تعذر LAN)
    if (cfg.mode != PrintBridgeMode.lanOnly && targetBranchId.isNotEmpty) {
      final cloudRes = await _tryPrintViaCloudRelay(
        profile: active,
        branchId: targetBranchId,
        jobId: jobId,
        jobType: jobType,
        payload: enrichedPayload,
      );
      lastResultNotifier.value = cloudRes;
      return cloudRes;
    }

    final failRes = CashierPrintResult(
      success: false,
      channel: PrintDispatchChannel.failed,
      message:
          'تعذر الوصول لطابعة الكاشير (${active?.displayTitle ?? ''}) على الشبكة المحلية',
      shouldFallbackToLocalPdf: active == null || !active.isValid,
      jobId: jobId,
      printerAlias: active?.displayTitle,
    );
    lastResultNotifier.value = failRes;
    return failRes;
  }

  Future<CashierPrintResult?> _tryPrintViaLan({
    required CashierPrinterProfile profile,
    required String jobId,
    required String jobType,
    required Map<String, dynamic> payload,
    required String requestedByName,
  }) async {
    try {
      final resp = await _lanDio.post(
        'http://${profile.localIp}:${profile.localPort}/print',
        data: {
          'jobId': jobId,
          'jobType': jobType,
          if (profile.targetPrinterName.trim().isNotEmpty)
            'targetPrinterName': profile.targetPrinterName.trim(),
          'requestedByName': requestedByName,
          'payload': payload,
        },
        options: Options(headers: {'X-Bridge-Token': profile.bridgeSecret}),
      );
      final data = resp.data;
      if (data is Map && data['success'] == true) {
        final modeLabel = data['mode'] == 'raw_escpos' ? 'ESC/POS' : 'Silent';
        return CashierPrintResult(
          success: true,
          channel: PrintDispatchChannel.lan,
          message:
              'تمت الطباعة على "${profile.displayTitle}" عبر الواي فاي ($modeLabel) ✅',
          jobId: jobId,
          printerAlias: profile.displayTitle,
        );
      }
    } catch (e) {
      debugPrint('📡 [PrintBridge LAN miss]: $e');
    }
    return null;
  }

  Future<CashierPrintResult?> _tryRefreshLanIpAndPrint({
    required PrintBridgeConfig cfg,
    required CashierPrinterProfile profile,
    required String jobId,
    required String jobType,
    required Map<String, dynamic> payload,
    required String requestedByName,
  }) async {
    try {
      final lanBridges = await discoverLanBridges(
        timeout: const Duration(milliseconds: 900),
      );
      final match = lanBridges
          .where((b) => b.bridgeId == profile.bridgeId)
          .firstOrNull;
      if (match != null && match.ip.isNotEmpty && match.ip != profile.localIp) {
        final updatedProfile = profile.copyWith(
          localIp: match.ip,
          localPort: match.port,
        );
        await updatePrinterProfile(updatedProfile);
        return _tryPrintViaLan(
          profile: updatedProfile,
          jobId: jobId,
          jobType: jobType,
          payload: payload,
          requestedByName: requestedByName,
        );
      }
    } catch (_) {}
    return null;
  }

  Future<CashierPrintResult> _tryPrintViaCloudRelay({
    required CashierPrinterProfile? profile,
    required String branchId,
    required String jobId,
    required String jobType,
    required Map<String, dynamic> payload,
  }) async {
    try {
      final completer = Completer<Map<String, dynamic>?>();
      void onSocketEvent(String eventName, dynamic data) {
        if (eventName == 'print_bridge:job_status' && data is Map) {
          if (data['jobId']?.toString() == jobId && !completer.isCompleted) {
            completer.complete(Map<String, dynamic>.from(data));
          }
        }
      }

      AppRealtimeSocketService.instance.addListener(onSocketEvent);

      try {
        final resp = await ApiClient.instance.dio.post(
          'print-bridge/jobs',
          data: {
            'jobId': jobId,
            'branchId': branchId,
            if (profile != null && profile.bridgeId.isNotEmpty)
              'targetBridgeId': profile.bridgeId,
            if (profile != null && profile.targetPrinterName.trim().isNotEmpty)
              'targetPrinterName': profile.targetPrinterName.trim(),
            'jobType': jobType,
            'payload': payload,
          },
        );

        final data = resp.data is Map
            ? Map<String, dynamic>.from(resp.data as Map)
            : <String, dynamic>{};

        if (data['success'] != true) {
          return CashierPrintResult(
            success: false,
            channel: PrintDispatchChannel.failed,
            message:
                data['error']?.toString() ?? 'فشل إرسال أمر الطباعة للسيرفر',
            jobId: jobId,
            printerAlias: profile?.displayTitle,
          );
        }

        Map<String, dynamic>? ack;
        try {
          ack = await completer.future.timeout(const Duration(seconds: 3));
        } catch (_) {}

        final label = profile?.displayTitle ?? 'طابعة الكاشير';
        if (ack != null) {
          if (ack['status'] == 'printed') {
            return CashierPrintResult(
              success: true,
              channel: PrintDispatchChannel.cloud,
              message: 'تمت الطباعة على "$label" عبر السيرفر ☁️✅',
              jobId: jobId,
              printerAlias: label,
            );
          }
          if (ack['status'] == 'failed') {
            return CashierPrintResult(
              success: false,
              channel: PrintDispatchChannel.failed,
              message:
                  'فشلت الطباعة على الكمبيوتر: ${ack['errorMessage'] ?? 'تحقق من الطابعة'}',
              jobId: jobId,
              printerAlias: label,
            );
          }
        }

        final bridgeOnline = data['bridgeOnline'] == true;
        return CashierPrintResult(
          success: true,
          channel: PrintDispatchChannel.cloud,
          message: bridgeOnline
              ? 'تم إرسال الفاتورة إلى "$label" عبر السيرفر ☁️'
              : 'تم حفظ الفاتورة بالطابور لـ "$label" — ستُطبع فور الاتصال ⏳',
          jobId: jobId,
          printerAlias: label,
        );
      } finally {
        AppRealtimeSocketService.instance.removeListener(onSocketEvent);
      }
    } catch (e) {
      return CashierPrintResult(
        success: false,
        channel: PrintDispatchChannel.failed,
        message: 'تعذر الإرسال عبر السيرفر السحابي: $e',
        jobId: jobId,
        printerAlias: profile?.displayTitle,
      );
    }
  }
}
