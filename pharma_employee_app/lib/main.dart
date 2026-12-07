import 'dart:async';
import 'dart:ui';

import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:hive_flutter/hive_flutter.dart';

import 'core/constants/app_colors.dart';
import 'core/services/app_notification_service.dart';
import 'core/services/device_provisioning_service.dart';
import 'core/services/network_connectivity_service.dart';
import 'core/services/offline_sync_engine.dart';
import 'core/services/outstock_offline_sync_service.dart';
import 'core/services/outstock_realtime_service.dart';
import 'core/services/security_service.dart';
import 'core/services/shift_persistence_service.dart';
import 'core/theme/app_theme.dart';
import 'core/theme/theme_provider.dart';
import 'presentation/providers/auth_provider.dart';
import 'presentation/providers/outstock/outstock_workspace_provider.dart';
import 'presentation/screens/auth/device_provisioning_screen.dart';
import 'presentation/screens/auth/login_screen.dart';
import 'presentation/screens/dashboard_screen.dart';
import 'presentation/screens/outstock/pharmacy/pharmacy_orders_hub_screen.dart';
import 'presentation/screens/outstock/procurement/procurement_manager_hub_screen.dart';
import 'presentation/screens/workspace/workspace_selection_screen.dart';
import 'presentation/widgets/video_splash_screen.dart';

void main() async {
  WidgetsFlutterBinding.ensureInitialized();

  // 🧠 تقنين استهلاك ذاكرة الصور في الذاكرة العشوائية (LRU Memory Cap) لمنع التسريب والـ OOM
  PaintingBinding.instance.imageCache.maximumSize = 100;
  PaintingBinding.instance.imageCache.maximumSizeBytes =
      50 * 1024 * 1024; // 50 MB Max

  // 🛡️ حماية متقدمة ضد أخطاء المنصة غير المعالجة
  PlatformDispatcher.instance.onError = (error, stack) {
    debugPrint('🛡️ [GlobalErrorCatcher] تم استيعاب استثناء المنصة: $error');
    return true; // منع انهيار التطبيق
  };

  FlutterError.onError = (FlutterErrorDetails details) {
    debugPrint('🛡️ [FlutterError] ${details.exceptionAsString()}');
    FlutterError.presentError(details);
  };

  // 🛡️ شاشة استعادة تفاعلية ذكية ضد الشاشات الرمادية والبيضاء (Interactive Error Boundary)
  ErrorWidget.builder = (FlutterErrorDetails details) {
    return MaterialApp(
      debugShowCheckedModeBanner: false,
      home: Scaffold(
        backgroundColor: const Color(0xFFF8FAFC),
        body: SafeArea(
          child: Center(
            child: SingleChildScrollView(
              padding: const EdgeInsets.all(24.0),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Container(
                    width: 72,
                    height: 72,
                    decoration: BoxDecoration(
                      color: const Color(0xFFFEE2E2),
                      borderRadius: BorderRadius.circular(22),
                      boxShadow: [
                        BoxShadow(
                          color: const Color(0xFFEF4444).withValues(alpha: 0.2),
                          blurRadius: 16,
                          offset: const Offset(0, 6),
                        ),
                      ],
                    ),
                    child: const Icon(
                      Icons.refresh_rounded,
                      color: Color(0xFFEF4444),
                      size: 38,
                    ),
                  ),
                  const SizedBox(height: 20),
                  const Text(
                    'جارٍ استعادة واجهة النظام...',
                    style: TextStyle(
                      fontSize: 17,
                      fontWeight: FontWeight.bold,
                      color: Color(0xFF0F172A),
                    ),
                  ),
                  const SizedBox(height: 8),
                  Text(
                    'تم استيعاب استثناء الواجهة بأمان لمنع إغلاق التطبيق.\nيمكنك العودة للرئيسية بنقرة واحدة.',
                    textAlign: TextAlign.center,
                    style: TextStyle(
                      fontSize: 13,
                      color: Colors.grey.shade600,
                      height: 1.4,
                    ),
                  ),
                  const SizedBox(height: 24),
                  ElevatedButton.icon(
                    onPressed: () {
                      runApp(const ProviderScope(child: PharmaEmployeeApp()));
                    },
                    style: ElevatedButton.styleFrom(
                      backgroundColor: AppColors.primary,
                      foregroundColor: Colors.white,
                      padding: const EdgeInsets.symmetric(
                        horizontal: 24,
                        vertical: 12,
                      ),
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(14),
                      ),
                      elevation: 2,
                    ),
                    icon: const Icon(Icons.home_rounded, size: 20),
                    label: const Text(
                      'العودة للواجهة الرئيسية',
                      style: TextStyle(
                        fontWeight: FontWeight.bold,
                        fontSize: 14,
                      ),
                    ),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  };

  // ⚡ تهيئة الخدمات الأساسية ومحركات التخزين الآمن قبل انطلاق الواجهة لضمان استعادة الجلسة والبيانات بلا أي Race Condition
  await _initializeCoreServices();

  // 🚀 إطلاق التطبيق ببيانات موثوقة ومحركات جاهزة
  runApp(const ProviderScope(child: PharmaEmployeeApp()));
}

Future<void> _initializeCoreServices() async {
  try {
    await Hive.initFlutter();
    await Future.wait([
      ShiftPersistenceService.instance.initialize(),
      OfflineSyncEngine.instance.initialize(),
      OutstockOfflineSyncService.instance.initialize(),
    ]);
  } catch (e) {
    debugPrint('💾 [Main] Storage init notice: $e');
  }

  // ⚡ إطلاق الخدمات الشبكية والثانوية في الخلفية دون تعطيل الإطار الأول للتطبيق
  unawaited(_initializeSecondaryServices());
}

Future<void> _initializeSecondaryServices() async {
  try {
    await AppNotificationService.initialize();
  } catch (e) {
    debugPrint('🔔 [Main] Notification init notice: $e');
  }

  try {
    await NetworkConnectivityService.instance.initialize();
  } catch (_) {}

  try {
    await OutstockRealtimeService.instance.initialize();
  } catch (_) {}

  // ⏱️ استعادة فورية للإشعار الدائم للوردية النشطة في شريط إشعارات الهاتف
  try {
    final activeShift = ShiftPersistenceService.instance.getShiftStateSync(
      '',
      '',
    );
    if (activeShift.isShiftActive) {
      final startTime =
          (activeShift.startEpoch != null && activeShift.startEpoch! > 0)
          ? DateTime.fromMillisecondsSinceEpoch(activeShift.startEpoch!)
          : DateTime.now();
      AppNotificationService.showOngoingShiftNotification(
        branchName: activeShift.branchName ?? 'الفرع المعتمد',
        startTime: startTime,
        isOnBreak: activeShift.isOnBreak,
      );
    }
  } catch (_) {}
}

class PharmaEmployeeApp extends ConsumerWidget {
  const PharmaEmployeeApp({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final themeSettings = ref.watch(themeSettingsProvider);

    return MaterialApp(
      title: 'بوابة الموظف - إدارة الصيدليات',
      debugShowCheckedModeBanner: false,
      themeMode: themeSettings.themeMode, // الافتراضي هو ThemeMode.light
      theme: AppTheme.lightTheme,
      darkTheme: AppTheme.darkTheme,
      localizationsDelegates: const [
        GlobalMaterialLocalizations.delegate,
        GlobalWidgetsLocalizations.delegate,
        GlobalCupertinoLocalizations.delegate,
      ],
      supportedLocales: const [Locale('ar', 'EG')],
      locale: const Locale('ar', 'EG'),
      home: const AppAuthGate(),
    );
  }
}

class AppAuthGate extends ConsumerStatefulWidget {
  final bool? initialProvisioned;
  final bool? showSplash;
  final SplashVideoDriver Function()? splashDriverFactory;

  const AppAuthGate({
    super.key,
    this.initialProvisioned,
    this.showSplash,
    this.splashDriverFactory,
  });

  @override
  ConsumerState<AppAuthGate> createState() => _AppAuthGateState();
}

class _AppAuthGateState extends ConsumerState<AppAuthGate> {
  final SecurityTimeoutScope _provScope = SecurityTimeoutScope();
  late bool _isCheckingProvisioning;
  late bool _isProvisioned;
  late bool _splashDone;

  @override
  void initState() {
    super.initState();
    _splashDone = !(widget.showSplash ?? (widget.initialProvisioned == null));
    if (widget.initialProvisioned != null) {
      _isProvisioned = widget.initialProvisioned!;
      _isCheckingProvisioning = false;
    } else {
      _isProvisioned = false;
      _isCheckingProvisioning = true;
      _checkProvisioningStatus();
    }
  }

  @override
  void dispose() {
    _provScope.cancel();
    super.dispose();
  }

  Future<void> _checkProvisioningStatus() async {
    final isProv = await DeviceProvisioningService.instance.isProvisioned(
      scope: _provScope,
    );
    if (mounted && !_provScope.isCancelled) {
      setState(() {
        _isProvisioned = isProv;
        _isCheckingProvisioning = false;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final authState = ref.watch(authProvider);
    final isBootReady = !_isCheckingProvisioning && !authState.isCheckingSession;

    if (!_splashDone) {
      return AnimatedSwitcher(
        duration: const Duration(milliseconds: 380),
        switchInCurve: Curves.easeOutCubic,
        switchOutCurve: Curves.easeIn,
        child: VideoSplashScreen(
          key: const ValueKey('video_splash'),
          isBootReady: isBootReady,
          driverFactory: widget.splashDriverFactory,
          onCompletedOrSkipped: () {
            if (mounted) {
              setState(() => _splashDone = true);
            }
          },
        ),
      );
    }

    late final Widget targetScreen;
    if (!isBootReady) {
      final isDark = Theme.of(context).brightness == Brightness.dark;
      targetScreen = Scaffold(
        backgroundColor: isDark
            ? AppColors.darkBackground
            : const Color(0xFFF8FAFC),
        body: Center(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Container(
                width: 80,
                height: 80,
                decoration: BoxDecoration(
                  color: Colors.white,
                  borderRadius: BorderRadius.circular(22),
                  border: Border.all(
                    color: isDark
                        ? AppColors.darkBorder
                        : const Color(0xFFE2E8F0),
                    width: 1.5,
                  ),
                  boxShadow: [
                    BoxShadow(
                      color: AppColors.primary.withValues(alpha: 0.18),
                      blurRadius: 20,
                      offset: const Offset(0, 8),
                    ),
                  ],
                ),
                padding: const EdgeInsets.all(8),
                child: ClipRRect(
                  borderRadius: BorderRadius.circular(16),
                  child: Image.asset(
                    'assets/images/app_logo.png',
                    fit: BoxFit.contain,
                    errorBuilder: (_, _, _) => const Icon(
                      Icons.local_pharmacy_rounded,
                      color: AppColors.primary,
                      size: 38,
                    ),
                  ),
                ),
              ),
              const SizedBox(height: 24),
              const SplashMotionDots(),
            ],
          ),
        ),
      );
    } else if (!_isProvisioned) {
      // 📱 إذا لم يتم تهيئة وربط الجهاز بالمؤسسة، يظهر فحص QR أو كود الربط لمرة واحدة فقط
      targetScreen = DeviceProvisioningScreen(
        onProvisioned: () {
          setState(() {
            _isProvisioned = true;
          });
        },
      );
    } else if (authState.isAuthenticated && authState.user != null) {
      final user = authState.user!;
      final workspaceState = ref.watch(outstockWorkspaceProvider);

      // 1. الدخول المباشر فقط لحسابات فروع الصيدليات بنظام OutStock وأجهزة POS Terminals الحصرية (غير الموظفين)
      if (user.isDirectBranchTerminal) {
        targetScreen = const PharmacyOrdersHubScreen();
      } else if (workspaceState.hasMultipleWorkspaces &&
          !workspaceState.hasUserExplicitlyChosenWorkspace) {
        // 2. إذا كان لدى المستخدم مساحات عمل متعددة ولم يختر بعد، نعرض بوابة الاختيار
        targetScreen = const WorkspaceSelectionScreen();
      } else {
        // 3. التوجيه لمساحة العمل النشطة بعد الاختيار أو عند وجود مسار عمل فردي
        final activeWsId = workspaceState.currentWorkspace?.id;
        if (activeWsId == 'procurement_hub' || activeWsId == 'cosmetics_hub') {
          targetScreen = const ProcurementManagerHubScreen();
        } else if (activeWsId == 'pharmacy_hub') {
          targetScreen = const PharmacyOrdersHubScreen();
        } else {
          // 4. التوجيه الافتراضي لبوابة الموظف الشخصية
          targetScreen = DashboardScreen(user: user);
        }
      }
    } else {
      // الدخول مباشرة لشاشة تسجيل الدخول عند فتح التطبيق أول مرة أو عدم وجود جلسة
      targetScreen = const LoginScreen();
    }

    return AnimatedSwitcher(
      duration: const Duration(milliseconds: 380),
      switchInCurve: Curves.easeOutCubic,
      switchOutCurve: Curves.easeIn,
      child: KeyedSubtree(
        key: const ValueKey('app_gate_content'),
        child: targetScreen,
      ),
    );
  }
}
