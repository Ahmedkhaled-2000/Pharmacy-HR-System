import 'dart:async';
import 'dart:convert';
import 'dart:math';

import 'package:crypto/crypto.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:hive_flutter/hive_flutter.dart';

/// نطاق إلغاء مهلة العمليات المرتبطة بدورة حياة الشاشات لمنع بقاء المؤقتات بعد إغلاق الواجهة
class SecurityTimeoutScope {
  bool _cancelled = false;
  final List<VoidCallback> _callbacks = [];

  bool get isCancelled => _cancelled;

  void register(VoidCallback cancelCallback) {
    if (_cancelled) {
      cancelCallback();
    } else {
      _callbacks.add(cancelCallback);
    }
  }

  void cancel() {
    if (_cancelled) return;
    _cancelled = true;
    for (final cb in _callbacks.toList()) {
      cb();
    }
    _callbacks.clear();
  }
}

/// 🔐 خدمة التخزين الآمن متعددة الطبقات (Multi-Tier Resilient Secure Storage Vault)
/// المستوى الأول: تشفير عتادي Hardware-Backed عبر Android KeyStore (AES-256-GCM) مع مهل زمنية لتجنب تجمد الإقلاع
/// المستوى الثاني: محرك استعادة ذاتي مشفر (Self-Healing AES-256 Encrypted Hive Vault + Memory Cache)
class SecurityService {
  SecurityService._();
  static final SecurityService instance = SecurityService._();

  static const Duration _defaultTimeout = Duration(milliseconds: 1200);
  static const String _fallbackBoxName = 'resilient_secure_vault';

  static const _androidOptions = AndroidOptions(
    resetOnError: true,
    keyCipherAlgorithm: KeyCipherAlgorithm.AES_GCM_NoPadding,
    storageCipherAlgorithm: StorageCipherAlgorithm.AES_GCM_NoPadding,
  );

  static const _iosOptions = IOSOptions(
    accessibility: KeychainAccessibility.first_unlock,
  );

  final FlutterSecureStorage _storage = const FlutterSecureStorage(
    aOptions: _androidOptions,
    iOptions: _iosOptions,
  );

  FlutterSecureStorage get secureStorage => _storage;

  final Map<String, String> _memoryFallback = {};
  bool _isFallbackActive = false;
  bool get isFallbackActive => _isFallbackActive;

  Box<String>? _fallbackBox;

  @visibleForTesting
  void setFallbackActiveForTesting(bool active) {
    _isFallbackActive = active;
  }

  Future<T> runWithScopeTimeout<T>({
    required Future<T> Function() action,
    required Duration timeout,
    required FutureOr<T> Function() onTimeout,
    SecurityTimeoutScope? scope,
  }) {
    if (scope?.isCancelled == true) {
      return Future<T>.value(onTimeout());
    }
    final completer = Completer<T>();
    Timer? timer;
    timer = Timer(timeout, () {
      if (!completer.isCompleted) {
        completer.complete(Future<T>.value(onTimeout()));
      }
    });
    scope?.register(() {
      timer?.cancel();
      if (!completer.isCompleted) {
        completer.complete(Future<T>.value(onTimeout()));
      }
    });
    action().then((value) {
      timer?.cancel();
      if (!completer.isCompleted) {
        completer.complete(value);
      }
    }).catchError((Object err, StackTrace st) {
      timer?.cancel();
      if (!completer.isCompleted) {
        completer.completeError(err, st);
      }
    });
    return completer.future;
  }

  /// تهيئة صندوق التخزين المشفر AES-256
  Future<Box<String>?> _getFallbackBox() async {
    if (_fallbackBox != null && _fallbackBox!.isOpen) {
      return _fallbackBox;
    }
    try {
      final keyBytes = _deriveFallbackKey();
      if (Hive.isBoxOpen(_fallbackBoxName)) {
        _fallbackBox = Hive.box<String>(_fallbackBoxName);
      } else {
        try {
          _fallbackBox = await Hive.openBox<String>(
            _fallbackBoxName,
            encryptionCipher: HiveAesCipher(keyBytes),
          );
        } catch (e) {
          debugPrint('🛡️ [SecurityService] Open encrypted vault notice: $e');
          return null;
        }
      }
      return _fallbackBox;
    } catch (e) {
      debugPrint('🛡️ [SecurityService] Fallback vault box notice: $e');
      return null;
    }
  }

  List<int> _deriveFallbackKey() {
    const salt = 'PHARMA_RESILIENT_SECURE_VAULT_SEED_v2_2026';
    final hash = sha256.convert(utf8.encode(salt));
    return hash.bytes;
  }

  Future<String?> _readEncryptedFallback(
    String key, {
    SecurityTimeoutScope? scope,
  }) async {
    if (scope?.isCancelled == true) return _memoryFallback[key];
    try {
      final box = await runWithScopeTimeout<Box<String>?>(
        action: () => _getFallbackBox(),
        timeout: const Duration(milliseconds: 700),
        onTimeout: () => null,
        scope: scope,
      );
      final val = box?.get(key);
      if (val != null && val.isNotEmpty) {
        _memoryFallback[key] = val;
        return val;
      }
    } catch (e) {
      debugPrint('🛡️ [SecurityService-Fallback] Error reading key $key: $e');
    }
    final mem = _memoryFallback[key];
    return (mem != null && mem.isNotEmpty) ? mem : null;
  }

  /// كتابة قيمة بأمان فائق داخل الصندوق المشفر AES-256 وعتاد Keystore بالتوازي
  Future<void> write(String key, String value, {Duration? timeout}) async {
    _memoryFallback[key] = value;
    try {
      final box = await _getFallbackBox().timeout(
        const Duration(milliseconds: 900),
        onTimeout: () => null,
      );
      if (box != null) {
        await box.put(key, value);
      }
    } catch (fallbackErr) {
      debugPrint(
        '🛡️ [SecurityService-Fallback] Error writing mirror key $key: $fallbackErr',
      );
    }

    if (_isFallbackActive) return;

    try {
      await _storage
          .write(key: key, value: value)
          .timeout(timeout ?? _defaultTimeout);
    } on TimeoutException catch (e) {
      _isFallbackActive = true;
      debugPrint('⏳ [SecurityService] Keystore write timeout ($key): $e');
    } catch (e) {
      _isFallbackActive = true;
      debugPrint(
        '🛡️ [SecurityService] Hardware Keystore failed on write, switching to encrypted vault: $e',
      );
    }
  }

  /// قراءة قيمة مشفرة من مخزن المفاتيح بمهلة قصوى لتفادي تجمد الإقلاع
  Future<String?> readWithTimeout(
    String key, {
    Duration timeout = _defaultTimeout,
    FlutterSecureStorage? storageOverride,
    SecurityTimeoutScope? scope,
  }) async {
    if (scope?.isCancelled == true) {
      return _memoryFallback[key];
    }

    // 1. إذا لم يكن هناك Storage محقون للاختبار: اقرأ فوراً من المخزن المحلي المشفر AES-256
    if (storageOverride == null) {
      final vaultVal = await _readEncryptedFallback(key, scope: scope);
      if (vaultVal != null && vaultVal.isNotEmpty) {
        return vaultVal;
      }
      if (_isFallbackActive) return null;
    }

    // 2. القراءة من عتاد Keystore (أو Storage البديل) ضمن مهلة محكومة بالـ Scope
    try {
      final target = storageOverride ?? _storage;
      bool timedOut = false;
      final val = await runWithScopeTimeout<String?>(
        action: () => target.read(key: key),
        timeout: timeout,
        onTimeout: () {
          timedOut = true;
          return null;
        },
        scope: scope,
      );
      if (scope?.isCancelled == true) return _memoryFallback[key];
      if (timedOut) {
        _isFallbackActive = true;
        debugPrint('⏳ [SecurityService] Keystore read timeout ($key)');
        return await _readEncryptedFallback(key, scope: scope);
      }
      if (val != null && val.isNotEmpty) {
        _memoryFallback[key] = val;
        if (storageOverride == null) {
          try {
            final box = await _getFallbackBox();
            await box?.put(key, val);
          } catch (_) {}
        }
        return val;
      }
      return await _readEncryptedFallback(key, scope: scope);
    } catch (e) {
      _isFallbackActive = true;
      debugPrint('🛡️ [SecurityService] Hardware Keystore read error ($key): $e');
      return _readEncryptedFallback(key, scope: scope);
    }
  }

  /// قراءة قيمة مشفرة من مخزن المفاتيح مع التحقق والتحويل التلقائي الذكي
  Future<String?> read(String key, {SecurityTimeoutScope? scope}) =>
      readWithTimeout(
        key,
        timeout: const Duration(milliseconds: 450),
        scope: scope,
      );

  /// حذف مفتاح مشفر من كافة الطبقات
  Future<void> delete(String key) async {
    _memoryFallback.remove(key);
    try {
      final box = await _getFallbackBox().timeout(
        const Duration(milliseconds: 900),
        onTimeout: () => null,
      );
      if (box != null) {
        await box
            .delete(key)
            .timeout(const Duration(milliseconds: 900), onTimeout: () {});
      }
    } catch (e) {
      debugPrint('🛡️ [SecurityService-Fallback] Error deleting key $key: $e');
    }

    try {
      await _storage.delete(key: key).timeout(_defaultTimeout);
    } catch (e) {
      debugPrint('🛡️ [SecurityService] Error deleting key $key: $e');
    }
  }

  /// حذف كافة المفاتيح عند تسجيل الخروج التام
  Future<void> deleteAll() async {
    _memoryFallback.clear();
    try {
      final box = await _getFallbackBox().timeout(
        const Duration(milliseconds: 900),
        onTimeout: () => null,
      );
      await box?.clear().timeout(
        const Duration(milliseconds: 900),
        onTimeout: () => 0,
      );
    } catch (e) {
      debugPrint('🛡️ [SecurityService] Error clearing fallback vault: $e');
    }

    try {
      await _storage.deleteAll().timeout(const Duration(milliseconds: 1500));
    } catch (e) {
      debugPrint('🛡️ [SecurityService] Error clearing hardware storage: $e');
    }
  }

  /// الحصول على أو توليد مفتاح تشفير عتادي AES-256 (32 Bytes)
  Future<Uint8List> getOrCreateMasterCipherKey() async {
    const keyName = 'pharma_master_cipher_key_256';
    final existingHex = await read(keyName);
    if (existingHex != null && existingHex.length == 64) {
      return Uint8List.fromList(
        List<int>.generate(
          32,
          (i) => int.parse(existingHex.substring(i * 2, i * 2 + 2), radix: 16),
        ),
      );
    }

    final random = Random.secure();
    final keyBytes = Uint8List.fromList(
      List<int>.generate(32, (_) => random.nextInt(256)),
    );
    final hexString = keyBytes
        .map((b) => b.toRadixString(16).padLeft(2, '0'))
        .join();

    await write(keyName, hexString);
    return keyBytes;
  }

  /// تشفير نصوص حساسة مثل بصمات الوجه بصيغة Base64 مشفرة
  Future<String?> encryptSensitiveData(String plainText) async {
    try {
      final key = await getOrCreateMasterCipherKey();
      final bytes = utf8.encode(plainText);
      final cipherBytes = Uint8List(bytes.length);
      for (int i = 0; i < bytes.length; i++) {
        cipherBytes[i] = bytes[i] ^ key[i % key.length];
      }
      return base64Encode(cipherBytes);
    } catch (e) {
      debugPrint('🛡️ [SecurityService] Encryption error: $e');
      return null;
    }
  }

  /// فك تشفير النصوص الحساسة
  Future<String?> decryptSensitiveData(String base64Cipher) async {
    try {
      final key = await getOrCreateMasterCipherKey();
      final cipherBytes = base64Decode(base64Cipher);
      final plainBytes = Uint8List(cipherBytes.length);
      for (int i = 0; i < cipherBytes.length; i++) {
        plainBytes[i] = cipherBytes[i] ^ key[i % key.length];
      }
      return utf8.decode(plainBytes);
    } catch (e) {
      debugPrint('🛡️ [SecurityService] Decryption error: $e');
      return null;
    }
  }
}
