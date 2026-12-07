import 'dart:async';

import 'package:flutter/material.dart';
import 'package:video_player/video_player.dart';

import '../../core/constants/app_colors.dart';

/// مجرد واجهة قابلة للاختبار لمشغّل فيديو البداية حتى يمكن فحص السلوك بدقة دون كسر المنصة
abstract class SplashVideoDriver {
  Future<void> initialize();
  Future<void> setVolume(double volume);
  Future<void> setLooping(bool looping);
  Future<void> play();
  Future<void> dispose();
  void addListener(VoidCallback listener);
  void removeListener(VoidCallback listener);
  bool get isInitialized;
  bool get hasError;
  bool get isPlaying;
  Duration get duration;
  Duration get position;
  Size get size;
  Widget buildView();
}

class _AssetSplashVideoDriver implements SplashVideoDriver {
  final VideoPlayerController _controller;

  _AssetSplashVideoDriver()
      : _controller = VideoPlayerController.asset('assets/videos/splash_intro.mp4');

  @override
  Future<void> initialize() => _controller.initialize();

  @override
  Future<void> setVolume(double volume) => _controller.setVolume(volume);

  @override
  Future<void> setLooping(bool looping) => _controller.setLooping(looping);

  @override
  Future<void> play() => _controller.play();

  @override
  Future<void> dispose() => _controller.dispose();

  @override
  void addListener(VoidCallback listener) => _controller.addListener(listener);

  @override
  void removeListener(VoidCallback listener) =>
      _controller.removeListener(listener);

  @override
  bool get isInitialized => _controller.value.isInitialized;

  @override
  bool get hasError => _controller.value.hasError;

  @override
  bool get isPlaying => _controller.value.isPlaying;

  @override
  Duration get duration => _controller.value.duration;

  @override
  Duration get position => _controller.value.position;

  @override
  Size get size => _controller.value.size;

  @override
  Widget buildView() {
    final s = _controller.value.size;
    return SizedBox.expand(
      child: FittedBox(
        fit: BoxFit.cover,
        child: SizedBox(
          width: s.width > 0 ? s.width : 720,
          height: s.height > 0 ? s.height : 1280,
          child: VideoPlayer(_controller),
        ),
      ),
    );
  }
}

/// مؤشر نقاط احترافي متحرك بموشن انسيابي بديلاً عن شريط التحميل السفلي
class SplashMotionDots extends StatefulWidget {
  const SplashMotionDots({super.key});

  @override
  State<SplashMotionDots> createState() => _SplashMotionDotsState();
}

class _SplashMotionDotsState extends State<SplashMotionDots>
    with SingleTickerProviderStateMixin {
  late final AnimationController _controller;

  static const _dotColors = <Color>[
    AppColors.primary,
    Color(0xFF0D9488),
    Color(0xFF10B981),
    Color(0xFF14B8A6),
  ];

  @override
  void initState() {
    super.initState();
    _controller = AnimationController(
      vsync: this,
      duration: const Duration(milliseconds: 1100),
    )..repeat();
  }

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return RepaintBoundary(
      child: AnimatedBuilder(
        animation: _controller,
        builder: (context, _) {
          return Row(
            mainAxisSize: MainAxisSize.min,
            mainAxisAlignment: MainAxisAlignment.center,
            children: List.generate(_dotColors.length, (i) {
              // إزاحة طور متتابعة بين النقاط لإنشاء موجة ناعمة احترافية
              final phase = (_controller.value - i * 0.16) % 1.0;
              final wave = phase < 0.5
                  ? Curves.easeOut.transform(phase * 2)
                  : Curves.easeIn.transform((1.0 - phase) * 2);
              final scale = 0.72 + (wave * 0.53);
              final dy = -wave * 6.0;
              final opacity = 0.35 + (wave * 0.65);

              return Transform.translate(
                offset: Offset(0, dy),
                child: Transform.scale(
                  scale: scale,
                  child: Container(
                    width: 10,
                    height: 10,
                    margin: const EdgeInsets.symmetric(horizontal: 5),
                    decoration: BoxDecoration(
                      color: _dotColors[i].withValues(alpha: opacity),
                      shape: BoxShape.circle,
                      boxShadow: [
                        BoxShadow(
                          color: _dotColors[i].withValues(alpha: opacity * 0.45),
                          blurRadius: 8 * wave + 2,
                          spreadRadius: wave * 0.8,
                        ),
                      ],
                    ),
                  ),
                ),
              );
            }),
          );
        },
      ),
    );
  }
}

/// شاشة الفيديو الافتتاحية الكاملة: تعزف فيديو البداية حتى نهايته الطبيعية ثم تدخل مباشرة مع نقاط موشن أنيقة
class VideoSplashScreen extends StatefulWidget {
  final bool isBootReady;
  final VoidCallback onCompletedOrSkipped;
  final SplashVideoDriver Function()? driverFactory;
  final Duration initTimeout;
  final Duration stallGrace;
  final Duration fallbackDuration;

  const VideoSplashScreen({
    super.key,
    required this.onCompletedOrSkipped,
    this.isBootReady = false,
    this.driverFactory,
    this.initTimeout = const Duration(milliseconds: 1800),
    this.stallGrace = const Duration(seconds: 2),
    this.fallbackDuration = const Duration(milliseconds: 900),
  });

  @override
  State<VideoSplashScreen> createState() => _VideoSplashScreenState();
}

class _VideoSplashScreenState extends State<VideoSplashScreen> {
  SplashVideoDriver? _driver;
  bool _videoInitialized = false;
  bool _videoFinished = false;
  bool _videoFailed = false;
  bool _fallbackReady = false;
  bool _stallTimedOut = false;
  bool _hasNotifiedCompletion = false;
  bool _disposed = false;

  Timer? _initSafetyTimer;
  Timer? _stallSafetyTimer;
  Timer? _fallbackTimer;

  @override
  void initState() {
    super.initState();
    // مؤقت أمان لمرحلة التهيئة فقط لمنع تجمد التطبيق لو تعذر مشغل النظام نهائياً
    _initSafetyTimer = Timer(
      widget.initTimeout + widget.fallbackDuration,
      _handleInitTimeout,
    );
    unawaited(_initSplashVideo());
  }

  @override
  void didUpdateWidget(covariant VideoSplashScreen oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.isBootReady && !oldWidget.isBootReady) {
      _maybeComplete();
    }
  }

  Future<void> _initSplashVideo() async {
    SplashVideoDriver? driver;
    try {
      driver = widget.driverFactory != null
          ? widget.driverFactory!()
          : _AssetSplashVideoDriver();
      await driver.initialize().timeout(widget.initTimeout);

      if (_disposed) {
        unawaited(driver.dispose().catchError((_) {}));
        return;
      }

      // بمجرد جاهزية الفيديو نلغي مؤقت التهيئة ونضبط سقف الأمان بعد نهاية مدة الفيديو الفعلية بالكامل
      _initSafetyTimer?.cancel();
      final actualDuration = driver.duration > Duration.zero
          ? driver.duration
          : const Duration(seconds: 10);
      _stallSafetyTimer?.cancel();
      _stallSafetyTimer = Timer(
        actualDuration + widget.stallGrace,
        _handleStallTimeout,
      );

      _driver = driver;
      await driver.setVolume(0.0);
      await driver.setLooping(false);
      driver.addListener(_onVideoTick);
      await driver.play();

      if (mounted && !_disposed) {
        setState(() {
          _videoInitialized = true;
        });
      }
    } catch (e) {
      debugPrint('🎬 [VideoSplash] Fallback to animated brand splash: $e');
      if (driver != null) {
        unawaited(driver.dispose().catchError((_) {}));
      }
      _activateFallback();
    }
  }

  void _handleInitTimeout() {
    if (_disposed || _videoInitialized) return;
    _activateFallback();
  }

  void _handleStallTimeout() {
    if (_disposed || _videoFinished) return;
    _stallTimedOut = true;
    _maybeComplete();
  }

  void _activateFallback() {
    if (_disposed || _videoFailed) return;
    _initSafetyTimer?.cancel();
    _stallSafetyTimer?.cancel();
    if (mounted) {
      setState(() {
        _videoFailed = true;
      });
    } else {
      _videoFailed = true;
    }
    _fallbackTimer?.cancel();
    _fallbackTimer = Timer(widget.fallbackDuration, () {
      if (_disposed) return;
      _fallbackReady = true;
      _maybeComplete();
    });
  }

  void _onVideoTick() {
    final d = _driver;
    if (d == null || _disposed) return;

    if (d.hasError) {
      _activateFallback();
      return;
    }

    if (d.isInitialized && d.duration > Duration.zero) {
      final reachedEnd = d.position >= d.duration - const Duration(milliseconds: 60);
      final stoppedNearEnd =
          !d.isPlaying &&
          d.position > Duration.zero &&
          d.position >= d.duration - const Duration(milliseconds: 250);
      if (reachedEnd || stoppedNearEnd) {
        _videoFinished = true;
        _stallSafetyTimer?.cancel();
        _maybeComplete();
      }
    }
  }

  void _maybeComplete() {
    if (_disposed || _hasNotifiedCompletion) return;
    if (!widget.isBootReady) return;
    if (_videoFinished || _fallbackReady || _stallTimedOut) {
      _hasNotifiedCompletion = true;
      widget.onCompletedOrSkipped();
    }
  }

  @override
  void dispose() {
    _disposed = true;
    _initSafetyTimer?.cancel();
    _stallSafetyTimer?.cancel();
    _fallbackTimer?.cancel();
    final d = _driver;
    _driver = null;
    if (d != null) {
      d.removeListener(_onVideoTick);
      unawaited(d.dispose().catchError((_) {}));
    }
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final bgColor = isDark ? const Color(0xFF06121A) : Colors.white;

    return Scaffold(
      backgroundColor: bgColor,
      body: Stack(
        fit: StackFit.expand,
        children: [
          // 1. طبقة الفيديو الكاملة أو الهوية الاحتياطية على خلفية بيضاء متطابقة بدون شاشة سوداء
          if (_videoInitialized && _driver != null && !_videoFailed)
            Container(
              color: bgColor,
              child: _driver!.buildView(),
            )
          else
            _buildFallbackBrandCenter(isDark),

          // 2. نقاط الموشن الاحترافية في الأسفل بديلاً كاملاً عن شريط التحميل والبطاقة البيضاء
          const SafeArea(
            child: Align(
              alignment: Alignment.bottomCenter,
              child: Padding(
                padding: EdgeInsets.only(bottom: 36),
                child: SplashMotionDots(),
              ),
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildFallbackBrandCenter(bool isDark) {
    return Container(
      decoration: BoxDecoration(
        gradient: RadialGradient(
          center: Alignment.center,
          radius: 1.0,
          colors: isDark
              ? const [Color(0xFF0F2634), Color(0xFF06121A)]
              : const [Colors.white, Color(0xFFF0FDF9)],
        ),
      ),
      child: Center(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Container(
              width: 100,
              height: 100,
              decoration: BoxDecoration(
                color: Colors.white,
                borderRadius: BorderRadius.circular(28),
                border: Border.all(
                  color: isDark
                      ? AppColors.darkBorder
                      : const Color(0xFFE2E8F0),
                  width: 1.5,
                ),
                boxShadow: [
                  BoxShadow(
                    color: AppColors.primary.withValues(alpha: 0.18),
                    blurRadius: 26,
                    offset: const Offset(0, 10),
                  ),
                ],
              ),
              padding: const EdgeInsets.all(10),
              child: ClipRRect(
                borderRadius: BorderRadius.circular(18),
                child: Image.asset(
                  'assets/images/app_logo.png',
                  fit: BoxFit.contain,
                  errorBuilder: (_, _, _) => const Icon(
                    Icons.local_pharmacy_rounded,
                    size: 48,
                    color: AppColors.primary,
                  ),
                ),
              ),
            ),
            const SizedBox(height: 18),
            Text(
              'نظام إدارة الصيدليات',
              style: TextStyle(
                fontSize: 18,
                fontWeight: FontWeight.bold,
                color: isDark ? Colors.white : const Color(0xFF0F172A),
              ),
            ),
            const SizedBox(height: 4),
            Text(
              'بوابة الموظف والأنظمة الموحدة',
              style: TextStyle(
                fontSize: 12.5,
                color: isDark ? Colors.white60 : const Color(0xFF64748B),
              ),
            ),
          ],
        ),
      ),
    );
  }
}
