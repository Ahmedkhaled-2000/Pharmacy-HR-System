import 'package:flutter/services.dart';

/// 📳 خدمة الاهتزاز التفاعلي الذكي (Haptic Feedback) لمنح التطبيق إحساساً فخماً وأصلياً (Native Feel)
class AppHapticService {
  AppHapticService._();

  /// نقرة لمسية خفيفة جداً عند التنقل أو اختيار عنصر من قائمة أو تبديل تبويب
  static void lightImpact() {
    try {
      HapticFeedback.lightImpact();
    } catch (_) {}
  }

  /// نقرة لمسية متوسطة عند الضغط على زر أساسي (تسجيل الدخول، إرسال طلب)
  static void mediumImpact() {
    try {
      HapticFeedback.mediumImpact();
    } catch (_) {}
  }

  /// اهتزاز تأكيد نجاح العملية (تسجيل بصمة، اعتماد رد، حفظ طلب)
  static void success() {
    try {
      HapticFeedback.mediumImpact();
    } catch (_) {}
  }

  /// اهتزاز تحذيري عند وجود خطأ في الإدخال
  static void warning() {
    try {
      HapticFeedback.heavyImpact();
    } catch (_) {}
  }

  /// نقرة اختيار رقيقة (Selection Click) عند تبديل الفروع أو التواريخ
  static void selectionClick() {
    try {
      HapticFeedback.selectionClick();
    } catch (_) {}
  }
}
