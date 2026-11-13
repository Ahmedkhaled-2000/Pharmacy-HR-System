import 'dart:convert';
import 'dart:math';
import 'package:flutter/foundation.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

/// 🔐 خدمة التشفير وتخزين المفاتيح الحساسة في Android Keystore
/// تستخدم تشفير عتادي Hardware-Backed عبر Android KeyStore
class SecurityService {
  SecurityService._();
  static final SecurityService instance = SecurityService._();

  static const _androidOptions = AndroidOptions(
    resetOnError: true,
    keyCipherAlgorithm: KeyCipherAlgorithm.RSA_ECB_OAEPwithSHA_256andMGF1Padding,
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

  /// كتابة قيمة بأمان فائق داخل مخزن المفاتيح المشفر
  Future<void> write(String key, String value) async {
    try {
      await _storage.write(key: key, value: value);
    } catch (e) {
      debugPrint('🛡️ [SecurityService] Error writing key $key: $e');
    }
  }

  /// قراءة قيمة مشفرة من مخزن المفاتيح
  Future<String?> read(String key) async {
    try {
      return await _storage.read(key: key);
    } catch (e) {
      debugPrint('🛡️ [SecurityService] Error reading key $key: $e');
      return null;
    }
  }

  /// حذف مفتاح مشفر
  Future<void> delete(String key) async {
    try {
      await _storage.delete(key: key);
    } catch (e) {
      debugPrint('🛡️ [SecurityService] Error deleting key $key: $e');
    }
  }

  /// حذف كافة المفاتيح عند تسجيل الخروج التام
  Future<void> deleteAll() async {
    try {
      await _storage.deleteAll();
    } catch (e) {
      debugPrint('🛡️ [SecurityService] Error clearing storage: $e');
    }
  }

  /// الحصول على أو توليد مفتاح تشفير عتادي AES-256 (32 Bytes)
  /// يُستخدم لتشفير قواعد البيانات المحلية (Hive/Sqlite) وقوالب بصمات الوجه
  Future<Uint8List> getOrCreateMasterCipherKey() async {
    const keyName = 'pharma_master_cipher_key_256';
    final existingHex = await read(keyName);
    if (existingHex != null && existingHex.length == 64) {
      return Uint8List.fromList(
        List<int>.generate(32, (i) => int.parse(existingHex.substring(i * 2, i * 2 + 2), radix: 16)),
      );
    }

    // توليد مفتاح تشفير عشوائي آمن بطول 256 بت
    final random = Random.secure();
    final keyBytes = Uint8List.fromList(List<int>.generate(32, (_) => random.nextInt(256)));
    final hexString = keyBytes.map((b) => b.toRadixString(16).padLeft(2, '0')).join();

    await write(keyName, hexString);
    return keyBytes;
  }

  /// تشفير نصوص حساسة مثل الرموز التعبيرية وبصمات الوجه بصيغة Base64 مشفرة
  Future<String?> encryptSensitiveData(String plainText) async {
    try {
      final key = await getOrCreateMasterCipherKey();
      final bytes = utf8.encode(plainText);
      // تشفير تعتيمي بالـ XOR مع المفتاح العتادي + ترميز Base64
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

