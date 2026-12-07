import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hive_flutter/hive_flutter.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:pharma_employee_app/core/services/app_realtime_socket_service.dart';
import 'package:pharma_employee_app/core/services/security_service.dart';
import 'package:pharma_employee_app/main.dart';
import 'package:pharma_employee_app/presentation/providers/auth_provider.dart';
import 'package:pharma_employee_app/presentation/screens/auth/login_screen.dart';
import 'package:pharma_employee_app/presentation/widgets/video_splash_screen.dart';

class _FakeSplashVideoDriver implements SplashVideoDriver {
  final Duration videoDuration;
  final bool failInit;
  bool _initialized = false;
  bool _hasError = false;
  bool _playing = false;
  Duration _position = Duration.zero;
  final List<VoidCallback> _listeners = [];
  bool disposed = false;

  _FakeSplashVideoDriver({
    this.videoDuration = const Duration(seconds: 6),
    this.failInit = false,
  });

  @override
  Future<void> initialize() async {
    if (failInit) {
      _hasError = true;
      throw Exception('Codec unavailable in test');
    }
    _initialized = true;
  }

  @override
  Future<void> setVolume(double volume) async {}

  @override
  Future<void> setLooping(bool looping) async {}

  @override
  Future<void> play() async {
    _playing = true;
    notifyListeners();
  }

  @override
  Future<void> dispose() async {
    disposed = true;
    _listeners.clear();
  }

  @override
  void addListener(VoidCallback listener) => _listeners.add(listener);

  @override
  void removeListener(VoidCallback listener) => _listeners.remove(listener);

  void notifyListeners() {
    for (final l in List<VoidCallback>.from(_listeners)) {
      l();
    }
  }

  void advancePosition(Duration pos, {bool? playing}) {
    _position = pos;
    if (playing != null) _playing = playing;
    notifyListeners();
  }

  @override
  bool get isInitialized => _initialized;

  @override
  bool get hasError => _hasError;

  @override
  bool get isPlaying => _playing;

  @override
  Duration get duration => videoDuration;

  @override
  Duration get position => _position;

  @override
  Size get size => const Size(720, 1280);

  @override
  Widget buildView() => Container(
        key: const Key('fake_video_surface'),
        color: Colors.white,
      );
}

class _UnauthAuthNotifier extends AuthNotifier {
  @override
  AuthState build() => const AuthState(
        isAuthenticated: false,
        isCheckingSession: false,
      );
}

void main() {
  late Directory tempDir;

  setUpAll(() async {
    TestWidgetsFlutterBinding.ensureInitialized();
    tempDir = await Directory.systemTemp.createTemp('video_splash_test_');
    Hive.init(tempDir.path);
    FlutterSecureStorage.setMockInitialValues({});
    SharedPreferences.setMockInitialValues({});
    SecurityService.instance.setFallbackActiveForTesting(true);
    await SecurityService.instance.write('__test_init__', '1');
  });

  tearDownAll(() async {
    try {
      await Hive.close().timeout(const Duration(seconds: 2));
    } catch (_) {}
    try {
      if (tempDir.existsSync()) {
        tempDir.deleteSync(recursive: true);
      }
    } catch (_) {}
  });

  group('Task 6: VideoSplashScreen Full Playback & SplashMotionDots Tests', () {
    testWidgets(
      'removes bottom progress bar/%/spinner, renders SplashMotionDots, and plays 6s video fully without 3500ms cutoff',
      (tester) async {
        final driver = _FakeSplashVideoDriver(
          videoDuration: const Duration(seconds: 6),
        );
        bool completed = false;

        tester.view.devicePixelRatio = 1.0;
        tester.view.physicalSize = const Size(320, 640);
        tester.platformDispatcher.textScaleFactorTestValue = 1.3;
        addTearDown(() {
          tester.view.resetPhysicalSize();
          tester.view.resetDevicePixelRatio();
          tester.platformDispatcher.textScaleFactorTestValue = 1.0;
        });

        await tester.pumpWidget(
          MaterialApp(
            home: Directionality(
              textDirection: TextDirection.rtl,
              child: VideoSplashScreen(
                isBootReady: true,
                onCompletedOrSkipped: () => completed = true,
                driverFactory: () => driver,
              ),
            ),
          ),
        );

        await tester.pump(const Duration(milliseconds: 100));

        // 1. Old bottom white progress bar / % / spinner are completely gone
        expect(find.byType(LinearProgressIndicator), findsNothing);
        expect(find.byType(CircularProgressIndicator), findsNothing);
        expect(find.textContaining('%'), findsNothing);
        expect(find.textContaining('تم التجهيز بنجاح'), findsNothing);

        // 2. Professional SplashMotionDots & video surface are present without overflow
        expect(find.byType(SplashMotionDots), findsOneWidget);
        expect(find.byKey(const Key('fake_video_surface')), findsOneWidget);
        expect(tester.takeException(), isNull);

        // 3. Past old 3500ms cutoff: video is still playing and must NOT cut off
        await tester.pump(const Duration(milliseconds: 3600));
        driver.advancePosition(const Duration(milliseconds: 3700), playing: true);
        await tester.pump(const Duration(milliseconds: 50));
        expect(completed, isFalse);

        // 4. Advance to 5800ms: still playing, must NOT complete yet
        driver.advancePosition(const Duration(milliseconds: 5800), playing: true);
        await tester.pump(const Duration(milliseconds: 50));
        expect(completed, isFalse);

        // 5. Complete full 6000ms video -> enters directly
        driver.advancePosition(const Duration(seconds: 6), playing: false);
        await tester.pump(const Duration(milliseconds: 50));
        expect(completed, isTrue);
      },
    );

    testWidgets(
      'waits for isBootReady after video ends, then completes immediately',
      (tester) async {
        final driver = _FakeSplashVideoDriver(
          videoDuration: const Duration(seconds: 4),
        );
        bool completed = false;
        bool bootReady = false;

        await tester.pumpWidget(
          MaterialApp(
            home: VideoSplashScreen(
              isBootReady: bootReady,
              onCompletedOrSkipped: () => completed = true,
              driverFactory: () => driver,
            ),
          ),
        );

        await tester.pump(const Duration(milliseconds: 100));
        driver.advancePosition(const Duration(seconds: 4), playing: false);
        await tester.pump(const Duration(milliseconds: 50));

        // Video finished, but boot not ready yet
        expect(completed, isFalse);

        // Now pass isBootReady = true
        await tester.pumpWidget(
          MaterialApp(
            home: VideoSplashScreen(
              isBootReady: true,
              onCompletedOrSkipped: () => completed = true,
              driverFactory: () => driver,
            ),
          ),
        );
        await tester.pump(const Duration(milliseconds: 20));
        expect(completed, isTrue);
      },
    );

    testWidgets(
      'falls back smoothly to brand visual + SplashMotionDots when video codec fails',
      (tester) async {
        final driver = _FakeSplashVideoDriver(failInit: true);
        bool completed = false;

        await tester.pumpWidget(
          MaterialApp(
            home: VideoSplashScreen(
              isBootReady: true,
              onCompletedOrSkipped: () => completed = true,
              driverFactory: () => driver,
              fallbackDuration: const Duration(milliseconds: 400),
            ),
          ),
        );

        await tester.pump(const Duration(milliseconds: 100));
        expect(find.byType(SplashMotionDots), findsOneWidget);
        expect(completed, isFalse);

        await tester.pump(const Duration(milliseconds: 450));
        expect(completed, isTrue);
      },
    );

    testWidgets(
      'AppAuthGate shows VideoSplashScreen first then transitions smoothly into LoginScreen',
      (tester) async {
        final driver = _FakeSplashVideoDriver(
          videoDuration: const Duration(seconds: 3),
        );

        await tester.pumpWidget(
          ProviderScope(
            overrides: [
              authProvider.overrideWith(() => _UnauthAuthNotifier()),
            ],
            child: MaterialApp(
              theme: ThemeData(splashFactory: NoSplash.splashFactory),
              home: Directionality(
                textDirection: TextDirection.rtl,
                child: AppAuthGate(
                  initialProvisioned: true,
                  showSplash: true,
                  splashDriverFactory: () => driver,
                ),
              ),
            ),
          ),
        );

        await tester.pump(const Duration(milliseconds: 100));
        expect(find.byType(VideoSplashScreen), findsOneWidget);
        expect(find.byType(SplashMotionDots), findsOneWidget);
        expect(find.byType(LoginScreen), findsNothing);

        // Video finishes completely
        driver.advancePosition(const Duration(seconds: 3), playing: false);
        await tester.pump(const Duration(milliseconds: 50));
        await tester.pump(const Duration(milliseconds: 450));

        expect(find.byType(VideoSplashScreen), findsNothing);
        expect(find.byType(LoginScreen), findsOneWidget);

        AppRealtimeSocketService.instance.disconnect();
        await tester.pumpWidget(const SizedBox.shrink());
        for (int i = 0; i < 6; i++) {
          await tester.pump(const Duration(seconds: 5));
        }
      },
    );
  });
}
