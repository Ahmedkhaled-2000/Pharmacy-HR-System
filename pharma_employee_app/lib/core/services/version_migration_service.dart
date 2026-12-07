import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:hive_flutter/hive_flutter.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// 🧹 خدمة تطهير الكاش القديم عند ترقية التطبيق لإزالة مخلفات النسخة السابقة نهائياً
/// مع الحفاظ المطلق 100% على بيانات ربط المؤسسة وطابور الأوفلاين غير المتزامن.
class VersionMigrationService {
  VersionMigrationService._();

  static const String _versionPrefKey = 'installed_version_code';

  /// فحص وتطهير كاش النسخة القديمة تلقائياً إذا ارتفع رقم بناء التطبيق
  static Future<bool> purgeOldCachesIfUpgraded({
    required int currentVersionCode,
    List<Directory> extraTempDirs = const [],
  }) async {
    try {
      final prefs = await SharedPreferences.getInstance();
      final storedVersionCode = prefs.getInt(_versionPrefKey) ?? 0;
      if (storedVersionCode >= currentVersionCode) {
        return false;
      }

      await _purgeEphemeralBoxesAndFiles(
        currentVersionCode: currentVersionCode,
        extraTempDirs: extraTempDirs,
      );

      await prefs.setInt(_versionPrefKey, currentVersionCode);
      debugPrint(
        '🧹 [VersionMigration] تم تطهير كاش الإصدار ($storedVersionCode -> $currentVersionCode) بنجاح مع حفظ ربط الصيدلية.',
      );
      return true;
    } catch (e) {
      debugPrint('⚠️ [VersionMigration] Error during migration purge: $e');
      return false;
    }
  }

  /// تطهير استباقي فوري للكاش القديم قبيل تثبيت التحديث الجديد مباشرة
  static Future<void> purgeBeforeInstallingUpdate({
    int? nextVersionCode,
    List<Directory> extraTempDirs = const [],
  }) async {
    try {
      await _purgeEphemeralBoxesAndFiles(
        currentVersionCode: nextVersionCode ?? 0,
        extraTempDirs: extraTempDirs,
        preserveApkVersion: nextVersionCode,
      );
      if (nextVersionCode != null && nextVersionCode > 0) {
        final prefs = await SharedPreferences.getInstance();
        // نسجل أن النسخة السابقة تنتقل للترقية
        await prefs.setInt('pending_upgrade_version_code', nextVersionCode);
      }
    } catch (e) {
      debugPrint('⚠️ [VersionMigration] Pre-install purge error: $e');
    }
  }

  static Future<void> _purgeEphemeralBoxesAndFiles({
    required int currentVersionCode,
    List<Directory> extraTempDirs = const [],
    int? preserveApkVersion,
  }) async {
    // 1. مسح صناديق الكاش المؤقتة وحالة الورديات القديمة فقط (يستثنى offline_outbox_box وoutstock_offline_outbox_box دائماً!)
    try {
      final cacheBox = await Hive.openBox<String>('employee_cache_box');
      await cacheBox.clear();
    } catch (_) {}

    try {
      final shiftBox = await Hive.openBox<Map>('shift_state_box');
      await shiftBox.clear();
    } catch (_) {}

    // 2. حذف ملفات الـ APK القديمة أو المؤقتة غير المطلوبة من مجلدات الكاش
    final keepName = preserveApkVersion != null
        ? 'update_v$preserveApkVersion.apk'
        : null;
    for (final dir in extraTempDirs) {
      if (!dir.existsSync()) continue;
      for (final entity in dir.listSync()) {
        if (entity is File) {
          final name = entity.uri.pathSegments.last;
          if (keepName != null && name == keepName) continue;
          if (name.endsWith('.apk') ||
              name.endsWith('.part') ||
              name.startsWith('old_')) {
            try {
              entity.deleteSync();
            } catch (_) {}
          }
        }
      }
    }
  }
}
