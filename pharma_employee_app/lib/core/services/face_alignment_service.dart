import 'dart:math' as math;

import 'package:flutter/foundation.dart';
import 'package:image/image.dart' as img;

/// خدمة محاذاة الوجه هندسياً باستخدام التحويل التآلفي الصلب لمركزي العينين (2-Eye Rigid Similarity Transform)
/// متطابقة 100% مع خوارزمية faceAlignment.js في كشك الويب ومبنية على قالب ArcFace المعياري (112x112)
class FaceAlignmentService {
  FaceAlignmentService._();
  static final FaceAlignmentService instance = FaceAlignmentService._();

  static const int outputSize = 112;

  // إحداثيات مركزي العينين المعياريين في قالب ArcFace 112x112 (InsightFace standard)
  // Left Eye: [38.2946, 51.6963], Right Eye: [73.5318, 51.5014]
  static const double dstCenterX = 55.9132;
  static const double dstCenterY = 51.59885;
  static const double dstEyeDistance = 35.2372;

  /// محاذاة وقص الوجه هندسياً بالاعتماد المباشر على مركزي العينين (2-Eye Rigid Similarity Transform)
  /// [sourceImage]: الصورة الأصلية الموجهة رأسياً
  /// [leftEye]: موضع العين اليسرى بصرياً على الصورة (X الأصغر)
  /// [rightEye]: موضع العين اليمنى بصرياً على الصورة (X الأكبر)
  img.Image? alignFaceFromEyes({
    required img.Image sourceImage,
    required math.Point<double> leftEye,
    required math.Point<double> rightEye,
  }) {
    try {
      final eyeL = leftEye.x <= rightEye.x ? leftEye : rightEye;
      final eyeR = leftEye.x <= rightEye.x ? rightEye : leftEye;

      final dx = eyeR.x - eyeL.x;
      final dy = eyeR.y - eyeL.y;
      final srcDist = math.sqrt(dx * dx + dy * dy);

      // التأكد من وجود مسافة معقولة بين العينين
      if (srcDist < 8.0) {
        debugPrint('[FaceAlignment] مسافة العينين صغيرة جداً: $srcDist');
        return null;
      }

      final angle = math.atan2(dy, dx);
      final scale = dstEyeDistance / srcDist;
      final invScale = 1.0 / scale;

      final srcCenterX = (eyeL.x + eyeR.x) * 0.5;
      final srcCenterY = (eyeL.y + eyeR.y) * 0.5;

      final cosA = math.cos(angle);
      final sinA = math.sin(angle);

      final aligned = img.Image(
        width: outputSize,
        height: outputSize,
        numChannels: 3,
      );

      final srcW = sourceImage.width;
      final srcH = sourceImage.height;

      // تطبيق التحويل العكسي المباشر بدقة استيفاء خطي ثنائي (Bilinear Interpolation)
      for (int dstY = 0; dstY < outputSize; dstY++) {
        final deltaY = dstY.toDouble() - dstCenterY;
        for (int dstX = 0; dstX < outputSize; dstX++) {
          final deltaX = dstX.toDouble() - dstCenterX;

          // دوران وتكبير عكسي نحو فضاء الصورة المصدرية
          final x2 = (deltaX * cosA - deltaY * sinA) * invScale;
          final y2 = (deltaX * sinA + deltaY * cosA) * invScale;

          final srcX = x2 + srcCenterX;
          final srcY = y2 + srcCenterY;

          // معالجة الحواف الآمنة (Edge Clamping)
          if (srcX < 0 || srcX >= srcW - 1 || srcY < 0 || srcY >= srcH - 1) {
            // تثبيت الحافة بدلاً من السواد لمنع تشويه حدود الوجه
            final clampedX = srcX.clamp(0.0, (srcW - 1).toDouble());
            final clampedY = srcY.clamp(0.0, (srcH - 1).toDouble());
            final p = sourceImage.getPixel(clampedX.round(), clampedY.round());
            aligned.setPixelRgb(
              dstX,
              dstY,
              p.r.round(),
              p.g.round(),
              p.b.round(),
            );
            continue;
          }

          final x0 = srcX.floor();
          final y0 = srcY.floor();
          final x1 = x0 + 1;
          final y1 = y0 + 1;

          final fx = srcX - x0;
          final fy = srcY - y0;

          final p00 = sourceImage.getPixel(x0, y0);
          final p10 = sourceImage.getPixel(x1, y0);
          final p01 = sourceImage.getPixel(x0, y1);
          final p11 = sourceImage.getPixel(x1, y1);

          final r = _bilerp(p00.r, p10.r, p01.r, p11.r, fx, fy);
          final g = _bilerp(p00.g, p10.g, p01.g, p11.g, fx, fy);
          final bCol = _bilerp(p00.b, p10.b, p01.b, p11.b, fx, fy);

          aligned.setPixelRgb(dstX, dstY, r.round(), g.round(), bCol.round());
        }
      }

      return aligned;
    } catch (e) {
      debugPrint('[FaceAlignment] خطأ في محاذاة الوجه: $e');
      return null;
    }
  }

  /// محاذاة وقص الوجه هندسياً من مصفوفة معالم الوجه
  /// [srcPoints]: تدعم تمرير نقطتين (العينين) أو 5 نقاط [eyeLeft, eyeRight, nose, mouthLeft, mouthRight]
  img.Image? alignFace({
    required img.Image sourceImage,
    required List<math.Point<double>> srcPoints,
  }) {
    if (srcPoints.length < 2) return null;

    final eyeL = srcPoints[0];
    final eyeR = srcPoints[1];

    return alignFaceFromEyes(
      sourceImage: sourceImage,
      leftEye: eyeL,
      rightEye: eyeR,
    );
  }

  static double _bilerp(
    num v00,
    num v10,
    num v01,
    num v11,
    double fx,
    double fy,
  ) {
    final top = v00 * (1.0 - fx) + v10 * fx;
    final bottom = v01 * (1.0 - fx) + v11 * fx;
    return top * (1.0 - fy) + bottom * fy;
  }
}
