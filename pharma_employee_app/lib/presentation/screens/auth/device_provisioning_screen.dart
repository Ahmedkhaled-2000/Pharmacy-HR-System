import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:mobile_scanner/mobile_scanner.dart';

import '../../../core/constants/app_colors.dart';
import '../../../core/services/device_provisioning_service.dart';

class DeviceProvisioningScreen extends StatefulWidget {
  final VoidCallback onProvisioned;

  const DeviceProvisioningScreen({super.key, required this.onProvisioned});

  @override
  State<DeviceProvisioningScreen> createState() =>
      _DeviceProvisioningScreenState();
}

class _DeviceProvisioningScreenState extends State<DeviceProvisioningScreen>
    with SingleTickerProviderStateMixin {
  late TabController _tabController;
  final MobileScannerController _scannerController = MobileScannerController(
    detectionSpeed: DetectionSpeed.noDuplicates,
    returnImage: false,
  );

  final TextEditingController _codeController = TextEditingController();
  final TextEditingController _customUrlController = TextEditingController();
  bool _showAdvancedUrl = true;
  bool _isLoading = false;
  String? _errorMessage;
  bool _isTorchOn = false;
  bool _isFrontCamera = false;

  @override
  void initState() {
    super.initState();
    _tabController = TabController(length: 2, vsync: this);
  }

  @override
  void dispose() {
    _tabController.dispose();
    _scannerController.dispose();
    _codeController.dispose();
    _customUrlController.dispose();
    super.dispose();
  }

  String _sanitizeErrorMessage(dynamic error) {
    final errStr = error.toString().toLowerCase();

    if (errStr.contains('keystore') ||
        errStr.contains('failed to generate key pair') ||
        errStr.contains('-41') ||
        errStr.contains('providerfailed')) {
      return 'تعذر استخدام مفتاح الأمان العتادي بالهاتف. تم تفعيل نظام التخزين المشفر البديل تلقائياً، يرجى إعادة المحاولة الآن.';
    }
    if (errStr.contains('timeout') ||
        errStr.contains('connectionerror') ||
        errStr.contains('network') ||
        errStr.contains('socketexception') ||
        errStr.contains('connection refused')) {
      return 'تعذر الاتصال بخادم المنظومة. يرجى التحقق من اتصال الإنترنت أو عنوان الخادم والمحاولة مرة أخرى.';
    }
    if (errStr.contains('401') ||
        errStr.contains('pairing code') ||
        errStr.contains('غير صالح') ||
        errStr.contains('منتهي') ||
        errStr.contains('not found')) {
      return 'كود الربط أو رمز QR غير صالح أو منتهي الصلاحية. يرجى مراجعة إدارة الصيدلية.';
    }

    var clean = error.toString().replaceFirst('Exception: ', '').trim();
    if (clean.length > 150 ||
        clean.contains('PlatformException') ||
        clean.contains('at android.') ||
        clean.contains('SourceFile')) {
      return 'تعذر إتمام عملية الربط بشكل مؤقت. يرجى المحاولة مرة أخرى أو التأكد من سلامة الرابط.';
    }
    return clean;
  }

  Future<void> _handlePairing(String rawInput) async {
    if (_isLoading) return;

    setState(() {
      _isLoading = true;
      _errorMessage = null;
    });

    try {
      final customUrl = _customUrlController.text.trim().isNotEmpty
          ? _customUrlController.text.trim()
          : null;

      final company = await DeviceProvisioningService.instance.pairDevice(
        rawPairingInput: rawInput,
        customBaseUrl: customUrl,
      );

      // تقديم تغذية راجعة بالاهتزاز
      HapticFeedback.heavyImpact();

      if (!mounted) return;

      // إظهار نافذة النجاح قبل الانتقال
      await showDialog(
        context: context,
        barrierDismissible: false,
        builder: (ctx) => AlertDialog(
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(22),
          ),
          title: Row(
            children: const [
              Icon(
                Icons.check_circle_rounded,
                color: Color(0xFF10B981),
                size: 28,
              ),
              SizedBox(width: 8),
              Text(
                'تم ربط الجهاز بنجاح',
                style: TextStyle(fontWeight: FontWeight.bold, fontSize: 17),
              ),
            ],
          ),
          content: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                'تم ربط هذا الجهاز رسمياً بمنظومة:',
                style: TextStyle(fontSize: 13, color: Colors.grey.shade600),
              ),
              const SizedBox(height: 6),
              Container(
                width: double.infinity,
                padding: const EdgeInsets.all(12),
                decoration: BoxDecoration(
                  color: const Color(0xFFECFDF5),
                  borderRadius: BorderRadius.circular(12),
                  border: Border.all(color: const Color(0xFFA7F3D0)),
                ),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      company.name,
                      style: const TextStyle(
                        fontWeight: FontWeight.w900,
                        fontSize: 16,
                        color: Color(0xFF065F46),
                      ),
                    ),
                    const SizedBox(height: 4),
                    Text(
                      'كود المؤسسة: ${company.code}',
                      style: const TextStyle(
                        fontWeight: FontWeight.bold,
                        fontSize: 12,
                        color: Color(0xFF047857),
                      ),
                    ),
                    if (company.subdomain != null &&
                        company.subdomain!.isNotEmpty)
                      Text(
                        'النطاق: ${company.subdomain}',
                        style: const TextStyle(
                          fontSize: 11,
                          color: Color(0xFF047857),
                        ),
                      ),
                    if (company.apiBaseUrl != null &&
                        company.apiBaseUrl!.isNotEmpty)
                      Padding(
                        padding: const EdgeInsets.only(top: 3.0),
                        child: Text(
                          'الخادم / VPS: ${company.apiBaseUrl}',
                          style: const TextStyle(
                            fontSize: 10.5,
                            color: Color(0xFF065F46),
                            fontWeight: FontWeight.bold,
                          ),
                        ),
                      ),
                  ],
                ),
              ),
              const SizedBox(height: 12),
              const Text(
                'سيتم فتح بوابة تسجيل الدخول المعتمدة الآن، ولن تحتاج لإعادة مسح الرمز مرة أخرى على هذا الجهاز.',
                style: TextStyle(
                  fontSize: 12,
                  color: Color(0xFF4B5563),
                  height: 1.4,
                ),
              ),
            ],
          ),
          actions: [
            ElevatedButton(
              onPressed: () {
                Navigator.of(ctx).pop();
                widget.onProvisioned();
              },
              style: ElevatedButton.styleFrom(
                backgroundColor: const Color(0xFF0D9488),
                foregroundColor: Colors.white,
                shape: RoundedRectangleBorder(
                  borderRadius: BorderRadius.circular(12),
                ),
              ),
              child: const Text(
                'دخول المنظومة الآن',
                style: TextStyle(fontWeight: FontWeight.bold),
              ),
            ),
          ],
        ),
      );
    } catch (e) {
      if (!mounted) return;
      HapticFeedback.vibrate();
      final cleanErr = _sanitizeErrorMessage(e);
      setState(() {
        _errorMessage = cleanErr;
        _isLoading = false;
      });
    }
  }

  void _onDetectBarcode(BarcodeCapture capture) {
    if (_isLoading) return;
    for (final barcode in capture.barcodes) {
      final code = barcode.rawValue;
      if (code != null && code.trim().isNotEmpty) {
        _handlePairing(code);
        break;
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;

    return Scaffold(
      backgroundColor: isDark
          ? AppColors.darkBackground
          : const Color(0xFFF8FAFC),
      appBar: AppBar(
        backgroundColor: Colors.transparent,
        elevation: 0,
        centerTitle: true,
        title: const Text(
          'تهيئة جهاز الموظف • ربط المنظومة',
          style: TextStyle(fontSize: 16, fontWeight: FontWeight.bold),
        ),
        bottom: TabBar(
          controller: _tabController,
          indicatorColor: AppColors.primary,
          labelColor: AppColors.primary,
          unselectedLabelColor: Colors.grey,
          labelStyle: const TextStyle(
            fontWeight: FontWeight.bold,
            fontSize: 13,
          ),
          tabs: const [
            Tab(icon: Icon(Icons.qr_code_scanner_rounded), text: 'مسح رمز QR'),
            Tab(icon: Icon(Icons.pin_rounded), text: 'إدخال كود الربط'),
          ],
        ),
      ),
      body: SafeArea(
        child: Column(
          children: [
            // ترويسة إرشادية أنيقة
            Container(
              margin: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
              padding: const EdgeInsets.all(12),
              decoration: BoxDecoration(
                color: isDark ? AppColors.darkSurface : Colors.white,
                borderRadius: BorderRadius.circular(16),
                border: Border.all(
                  color: isDark
                      ? AppColors.darkBorder
                      : const Color(0xFFE2E8F0),
                ),
              ),
              child: Row(
                children: [
                  Container(
                    width: 40,
                    height: 40,
                    decoration: BoxDecoration(
                      color: AppColors.primary.withValues(alpha: 0.12),
                      borderRadius: BorderRadius.circular(10),
                    ),
                    child: const Icon(
                      Icons.phonelink_setup_rounded,
                      color: AppColors.primary,
                    ),
                  ),
                  const SizedBox(width: 12),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        const Text(
                          'ربط الجهاز بالصيدلية لمرة واحدة فقط',
                          style: TextStyle(
                            fontWeight: FontWeight.bold,
                            fontSize: 13,
                          ),
                        ),
                        Text(
                          'احصل على رمز الـ QR أو الكود المختصر من إدارة الصيدلية أو صفحة المطور.',
                          style: TextStyle(
                            fontSize: 11,
                            color: Colors.grey.shade600,
                          ),
                        ),
                      ],
                    ),
                  ),
                ],
              ),
            ),

            if (_errorMessage != null)
              Container(
                margin: const EdgeInsets.symmetric(horizontal: 16, vertical: 4),
                padding: const EdgeInsets.symmetric(
                  horizontal: 12,
                  vertical: 8,
                ),
                decoration: BoxDecoration(
                  color: const Color(0xFFFEE2E2),
                  borderRadius: BorderRadius.circular(12),
                  border: Border.all(color: const Color(0xFFFCA5A5)),
                ),
                child: Row(
                  children: [
                    const Icon(
                      Icons.error_outline_rounded,
                      color: Color(0xFFDC2626),
                      size: 20,
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: Text(
                        _errorMessage!,
                        style: const TextStyle(
                          color: Color(0xFF991B1B),
                          fontSize: 12,
                          fontWeight: FontWeight.bold,
                        ),
                      ),
                    ),
                    IconButton(
                      icon: const Icon(
                        Icons.close_rounded,
                        size: 18,
                        color: Color(0xFFDC2626),
                      ),
                      padding: EdgeInsets.zero,
                      constraints: const BoxConstraints(),
                      onPressed: () => setState(() => _errorMessage = null),
                    ),
                  ],
                ),
              ),

            // محتوى التبويبات
            Expanded(
              child: TabBarView(
                controller: _tabController,
                children: [
                  // التبويب 1: ماسح الـ QR
                  _buildQrScannerTab(isDark),

                  // التبويب 2: إدخال الكود اليدوي
                  _buildManualCodeTab(isDark),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildQrScannerTab(bool isDark) {
    return Column(
      children: [
        Expanded(
          child: Stack(
            alignment: Alignment.center,
            children: [
              MobileScanner(
                controller: _scannerController,
                onDetect: _onDetectBarcode,
              ),

              // إطار المسح والزوايا المتوهجة
              Container(
                width: 250,
                height: 250,
                decoration: BoxDecoration(
                  borderRadius: BorderRadius.circular(20),
                  border: Border.all(color: AppColors.primary, width: 3),
                  boxShadow: [
                    BoxShadow(
                      color: AppColors.primary.withValues(alpha: 0.3),
                      blurRadius: 16,
                      spreadRadius: 2,
                    ),
                  ],
                ),
              ),

              // مؤشر التحميل في حال فحص الرمز
              if (_isLoading)
                Container(
                  color: Colors.black54,
                  child: const Center(
                    child: Column(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        CircularProgressIndicator(color: AppColors.primary),
                        SizedBox(height: 12),
                        Text(
                          'جارٍ التحقق وربط الجهاز بالمنظومة...',
                          style: TextStyle(
                            color: Colors.white,
                            fontWeight: FontWeight.bold,
                            fontSize: 14,
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
            ],
          ),
        ),

        // أزرار التحكم بالماسح (الفلاش + تبديل الكاميرا)
        Container(
          padding: const EdgeInsets.symmetric(vertical: 12, horizontal: 24),
          color: isDark ? AppColors.darkSurface : Colors.white,
          child: Row(
            mainAxisAlignment: MainAxisAlignment.spaceEvenly,
            children: [
              IconButton(
                onPressed: () {
                  _scannerController.toggleTorch();
                  setState(() => _isTorchOn = !_isTorchOn);
                },
                icon: Icon(
                  _isTorchOn ? Icons.flash_on_rounded : Icons.flash_off_rounded,
                  color: _isTorchOn ? Colors.amber : Colors.grey,
                  size: 26,
                ),
                tooltip: 'تشغيل الفلاش',
              ),
              IconButton(
                onPressed: () {
                  _scannerController.switchCamera();
                  setState(() => _isFrontCamera = !_isFrontCamera);
                },
                icon: Icon(
                  Icons.flip_camera_ios_rounded,
                  color: _isFrontCamera ? AppColors.primary : Colors.grey,
                  size: 26,
                ),
                tooltip: 'تبديل الكاميرا',
              ),
            ],
          ),
        ),
      ],
    );
  }

  Widget _buildManualCodeTab(bool isDark) {
    return SingleChildScrollView(
      padding: const EdgeInsets.all(20),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            'كود الربط المختصر (Pairing PIN):',
            style: TextStyle(
              fontWeight: FontWeight.bold,
              fontSize: 13,
              color: isDark ? Colors.white70 : const Color(0xFF334155),
            ),
          ),
          const SizedBox(height: 8),
          TextField(
            controller: _codeController,
            textCapitalization: TextCapitalization.characters,
            style: const TextStyle(
              fontSize: 17,
              fontWeight: FontWeight.w900,
              fontFamily: 'monospace',
              letterSpacing: 2,
            ),
            decoration: InputDecoration(
              hintText: 'مثال: AMAL-9421 أو رابط الربط',
              hintStyle: const TextStyle(
                fontSize: 13,
                letterSpacing: 0,
                fontFamily: 'sans-serif',
              ),
              prefixIcon: const Icon(
                Icons.key_rounded,
                color: AppColors.primary,
              ),
              suffixIcon: IconButton(
                icon: const Icon(Icons.paste_rounded, size: 20),
                tooltip: 'لصق من الحافظة',
                onPressed: () async {
                  final data = await Clipboard.getData(Clipboard.kTextPlain);
                  if (data?.text != null) {
                    _codeController.text = data!.text!.trim().toUpperCase();
                  }
                },
              ),
              filled: true,
              fillColor: isDark ? Colors.black26 : Colors.white,
              border: OutlineInputBorder(
                borderRadius: BorderRadius.circular(14),
                borderSide: BorderSide(
                  color: isDark
                      ? AppColors.darkBorder
                      : const Color(0xFFCBD5E1),
                ),
              ),
            ),
          ),
          const SizedBox(height: 16),

          // خيار عنوان خادم الـ VPS والـ IP الخاص بالمؤسسة
          GestureDetector(
            onTap: () => setState(() => _showAdvancedUrl = !_showAdvancedUrl),
            child: Row(
              children: [
                Icon(
                  _showAdvancedUrl
                      ? Icons.keyboard_arrow_up_rounded
                      : Icons.keyboard_arrow_down_rounded,
                  size: 18,
                  color: AppColors.primary,
                ),
                const SizedBox(width: 4),
                Text(
                  '🌐 عنوان خادم الـ VPS والـ IP (اختياري - يملأ تلقائياً بالـ QR)',
                  style: TextStyle(
                    fontSize: 12.5,
                    color: isDark ? Colors.tealAccent : const Color(0xFF0D9488),
                    fontWeight: FontWeight.bold,
                  ),
                ),
              ],
            ),
          ),

          if (_showAdvancedUrl) ...[
            const SizedBox(height: 8),
            TextField(
              controller: _customUrlController,
              keyboardType: TextInputType.url,
              style: const TextStyle(
                fontSize: 13,
                fontFamily: 'monospace',
                fontWeight: FontWeight.w600,
              ),
              decoration: InputDecoration(
                hintText: 'مثال: https://169-58-214-20.sslip.io أو عنوان IP',
                hintStyle: const TextStyle(
                  fontSize: 11.5,
                  fontFamily: 'sans-serif',
                ),
                prefixIcon: const Icon(
                  Icons.dns_rounded,
                  size: 20,
                  color: AppColors.primary,
                ),
                suffixIcon: IconButton(
                  icon: const Icon(Icons.paste_rounded, size: 18),
                  tooltip: 'لصق عنوان السيرفر',
                  onPressed: () async {
                    final data = await Clipboard.getData(Clipboard.kTextPlain);
                    if (data?.text != null) {
                      _customUrlController.text = data!.text!.trim();
                    }
                  },
                ),
                filled: true,
                fillColor: isDark ? Colors.black26 : Colors.white,
                helperText: 'اتركه فارغاً للاستخدام على السيرفر الافتراضي، أو اكتب رابط الـ VPS الخاص بالشركة.',
                helperStyle: TextStyle(
                  fontSize: 10.5,
                  color: isDark ? Colors.white54 : const Color(0xFF64748B),
                ),
                border: OutlineInputBorder(
                  borderRadius: BorderRadius.circular(12),
                  borderSide: BorderSide(
                    color: isDark
                        ? AppColors.darkBorder
                        : const Color(0xFFCBD5E1),
                  ),
                ),
              ),
            ),
          ],

          const SizedBox(height: 24),

          SizedBox(
            width: double.infinity,
            height: 50,
            child: ElevatedButton.icon(
              onPressed: _isLoading
                  ? null
                  : () {
                      final input = _codeController.text.trim();
                      if (input.isEmpty) {
                        setState(
                          () => _errorMessage =
                              'يرجى إدخال كود الربط أو لصق الرابط',
                        );
                        return;
                      }
                      _handlePairing(input);
                    },
              style: ElevatedButton.styleFrom(
                backgroundColor: AppColors.primary,
                foregroundColor: Colors.white,
                shape: RoundedRectangleBorder(
                  borderRadius: BorderRadius.circular(14),
                ),
                elevation: 2,
              ),
              icon: _isLoading
                  ? const SizedBox(
                      width: 20,
                      height: 20,
                      child: CircularProgressIndicator(
                        color: Colors.white,
                        strokeWidth: 2.5,
                      ),
                    )
                  : const Icon(Icons.link_rounded),
              label: Text(
                _isLoading
                    ? 'جارٍ التحقق والربط...'
                    : 'تحقق وربط الجهاز بالصيدلية',
                style: const TextStyle(
                  fontWeight: FontWeight.bold,
                  fontSize: 15,
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }
}
