import 'package:flutter/material.dart';
import '../../../core/constants/app_colors.dart';
import '../../../core/services/app_download_service.dart';
import '../../../core/services/app_update_service.dart';

class AppUpdateDialog extends StatefulWidget {
  final AppUpdateManifest manifest;

  const AppUpdateDialog({super.key, required this.manifest});

  static Future<void> show(
    BuildContext context,
    AppUpdateManifest manifest,
  ) async {
    await showDialog(
      context: context,
      barrierDismissible: true, // تفعيل إمكانية الإغلاق والمتابعة في الخلفية
      builder: (_) => AppUpdateDialog(manifest: manifest),
    );
  }

  @override
  State<AppUpdateDialog> createState() => _AppUpdateDialogState();
}

class _AppUpdateDialogState extends State<AppUpdateDialog> {
  bool _isDownloading = false;
  double _progress = 0.0;
  String _receivedMb = '0.0';
  String _totalMb = '0.0';
  String _speedMb = '0.0';
  String? _errorMessage;
  bool _hasCachedApk = false;
  String? _cachedApkPath;

  @override
  void initState() {
    super.initState();
    // مزامنة الحالة اللحظية مع خدمة التنزيل بالخلفية
    final currentDownload = AppDownloadService.instance.state.value;
    if (currentDownload.isDownloading) {
      _isDownloading = true;
      _progress = currentDownload.progress;
      _receivedMb = currentDownload.receivedMb.toStringAsFixed(1);
      _totalMb = currentDownload.totalMb.toStringAsFixed(1);
      _speedMb = currentDownload.speedMbPerSec.toStringAsFixed(1);
    }

    AppDownloadService.instance.state.addListener(_onDownloadStateChanged);
    _checkCachedApk();
  }

  Future<void> _checkCachedApk() async {
    final cached = await AppUpdateService.instance.getCachedApkFile(
      targetVersionCode: widget.manifest.latestVersionCode,
      expectedSize: widget.manifest.fileSize,
    );
    if (mounted && cached != null) {
      setState(() {
        _hasCachedApk = true;
        _cachedApkPath = cached.path;
      });
    }
  }

  Future<void> _installCachedApk() async {
    if (_cachedApkPath == null) return;
    final ok = await AppUpdateService.instance.installApk(_cachedApkPath!);
    if (!ok && mounted) {
      setState(() {
        _errorMessage =
            'يرجى التأكد من تفعيل إذن تثبيت التطبيقات من مصادر غير معروفة لهذا التطبيق.';
      });
    }
  }

  @override
  void dispose() {
    AppDownloadService.instance.state.removeListener(_onDownloadStateChanged);
    super.dispose();
  }

  void _onDownloadStateChanged() {
    if (!mounted) return;
    final state = AppDownloadService.instance.state.value;
    setState(() {
      _isDownloading = state.isDownloading;
      _progress = state.progress;
      _receivedMb = state.receivedMb.toStringAsFixed(1);
      _totalMb = state.totalMb.toStringAsFixed(1);
      _speedMb = state.speedMbPerSec.toStringAsFixed(1);
      if (state.errorMessage != null) {
        _errorMessage = state.errorMessage;
      }
    });
  }

  Future<void> _startDownloadAndInstall() async {
    setState(() {
      _isDownloading = true;
      _errorMessage = null;
      _progress = 0.0;
    });

    final totalMbEstimate = widget.manifest.fileSize > 0
        ? widget.manifest.fileSize / (1024 * 1024)
        : 147.8;
    AppDownloadService.instance.startDownload(totalMb: totalMbEstimate);

    try {
      final service = AppUpdateService.instance;
      final filePath = await service.downloadApk(
        downloadUrl: widget.manifest.downloadUrl,
        onProgress: (progress, received, total) {
          AppDownloadService.instance.updateProgress(
            receivedBytes: received,
            totalBytes: total,
          );
        },
      );

      AppDownloadService.instance.completeDownload(filePath);

      if (mounted) {
        setState(() {
          _progress = 1.0;
        });
      }

      // إطلاق معالج التثبيت والتطهير الانتقائي
      final ok = await service.installApk(filePath);
      if (!ok && mounted) {
        setState(() {
          _isDownloading = false;
          _errorMessage =
              'يرجى التأكد من تفعيل إذن تثبيت التطبيقات من مصادر غير معروفة لهذا التطبيق.';
        });
        AppDownloadService.instance.failDownload(_errorMessage!);
      }
    } catch (e) {
      if (mounted) {
        setState(() {
          _isDownloading = false;
          _errorMessage = 'تعذر تحميل التحديث: $e';
        });
        AppDownloadService.instance.failDownload('تعذر تحميل التحديث: $e');
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;

    return PopScope(
      canPop: true,
      onPopInvokedWithResult: (didPop, result) {
        if (_isDownloading) {
          AppDownloadService.instance.hideToBackground();
        }
      },
      child: AlertDialog(
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(24)),
        backgroundColor: isDark ? const Color(0xFF0F172A) : Colors.white,
        contentPadding: const EdgeInsets.all(22),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Center(
              child: Container(
                width: 68,
                height: 68,
                decoration: BoxDecoration(
                  color: AppColors.primary.withValues(alpha: 0.12),
                  shape: BoxShape.circle,
                ),
                child: const Icon(
                  Icons.system_update_rounded,
                  color: AppColors.primary,
                  size: 36,
                ),
              ),
            ),
            const SizedBox(height: 16),
            Text(
              'تحديث جديد متاح للمنظومة 🚀',
              textAlign: TextAlign.center,
              style: TextStyle(
                fontWeight: FontWeight.bold,
                fontSize: 17,
                color: isDark ? Colors.white : const Color(0xFF0F172A),
              ),
            ),
            const SizedBox(height: 6),
            Text(
              'الإصدار الجديد: v${widget.manifest.latestVersion} (الحالي: v${AppUpdateService.currentVersionName})',
              textAlign: TextAlign.center,
              style: const TextStyle(
                fontSize: 12,
                color: AppColors.primary,
                fontWeight: FontWeight.bold,
              ),
            ),
            const SizedBox(height: 14),
            Container(
              padding: const EdgeInsets.all(12),
              decoration: BoxDecoration(
                color: isDark ? const Color(0xFF1E293B) : const Color(0xFFF8FAFC),
                borderRadius: BorderRadius.circular(14),
                border: Border.all(
                  color: isDark ? AppColors.darkBorder : const Color(0xFFE2E8F0),
                ),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const Text(
                    'أبرز ما يتضمنه التحديث:',
                    style: TextStyle(
                      fontSize: 12,
                      fontWeight: FontWeight.bold,
                    ),
                  ),
                  const SizedBox(height: 4),
                  Text(
                    widget.manifest.releaseNotes,
                    style: TextStyle(
                      fontSize: 11.5,
                      height: 1.4,
                      color: isDark ? Colors.grey.shade300 : const Color(0xFF475569),
                    ),
                  ),
                ],
              ),
            ),
            if (_errorMessage != null) ...[
              const SizedBox(height: 10),
              Container(
                padding: const EdgeInsets.all(8),
                decoration: BoxDecoration(
                  color: AppColors.danger.withValues(alpha: 0.1),
                  borderRadius: BorderRadius.circular(8),
                ),
                child: Text(
                  _errorMessage!,
                  style: const TextStyle(
                    color: AppColors.danger,
                    fontSize: 11,
                  ),
                  textAlign: TextAlign.center,
                ),
              ),
            ],
            const SizedBox(height: 18),
            if (_hasCachedApk && !_isDownloading) ...[
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                decoration: BoxDecoration(
                  color: Colors.green.withValues(alpha: 0.1),
                  borderRadius: BorderRadius.circular(10),
                  border: Border.all(color: Colors.green.withValues(alpha: 0.3)),
                ),
                child: Row(
                  children: const [
                    Icon(Icons.check_circle_rounded, color: Colors.green, size: 18),
                    SizedBox(width: 8),
                    Expanded(
                      child: Text(
                        'حزمة التحديث محمّلة مسبقاً وجاهزة للتثبيت فوراً دون تحميل.',
                        style: TextStyle(
                          fontSize: 11.5,
                          color: Colors.green,
                          fontWeight: FontWeight.bold,
                        ),
                      ),
                    ),
                  ],
                ),
              ),
              const SizedBox(height: 12),
            ],
            if (_isDownloading) ...[
              Column(
                children: [
                  LinearProgressIndicator(
                    value: _progress > 0 ? _progress : null,
                    backgroundColor: isDark ? Colors.black26 : Colors.grey.shade200,
                    valueColor: const AlwaysStoppedAnimation<Color>(AppColors.primary),
                    minHeight: 8,
                    borderRadius: BorderRadius.circular(6),
                  ),
                  const SizedBox(height: 8),
                  Row(
                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                    children: [
                      Text(
                        '$_receivedMb ميجابايت من $_totalMb ميجابايت',
                        style: const TextStyle(fontSize: 11, color: Colors.grey),
                      ),
                      Text(
                        '${(_progress * 100).toStringAsFixed(0)}% ($_speedMb م.ب/ث)',
                        style: const TextStyle(
                          fontSize: 12,
                          fontWeight: FontWeight.bold,
                          color: AppColors.primary,
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 12),
                  const Text(
                    '⚡ سيتم تطهير الذاكرة وتثبيت التحديث مع الحفاظ على كود المنظومة المعتمد.',
                    textAlign: TextAlign.center,
                    style: TextStyle(fontSize: 10.5, color: Colors.grey),
                  ),
                  const SizedBox(height: 16),
                  SizedBox(
                    width: double.infinity,
                    child: OutlinedButton.icon(
                      onPressed: () {
                        AppDownloadService.instance.hideToBackground();
                        Navigator.of(context).pop();
                      },
                      style: OutlinedButton.styleFrom(
                        padding: const EdgeInsets.symmetric(vertical: 11),
                        side: BorderSide(
                          color: isDark ? Colors.white24 : const Color(0xFFCBD5E1),
                        ),
                        shape: RoundedRectangleBorder(
                          borderRadius: BorderRadius.circular(12),
                        ),
                      ),
                      icon: const Icon(Icons.vertical_align_bottom_rounded, size: 18),
                      label: const Text(
                        'إخفاء والمتابعة في الخلفية ⏬',
                        style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.bold),
                      ),
                    ),
                  ),
                ],
              ),
            ] else if (_hasCachedApk) ...[
              Row(
                children: [
                  Expanded(
                    child: OutlinedButton(
                      onPressed: () => Navigator.pop(context),
                      style: OutlinedButton.styleFrom(
                        padding: const EdgeInsets.symmetric(vertical: 12),
                        shape: RoundedRectangleBorder(
                          borderRadius: BorderRadius.circular(12),
                        ),
                      ),
                      child: const Text('تثبيت لاحقاً ⏳'),
                    ),
                  ),
                  const SizedBox(width: 10),
                  Expanded(
                    flex: 2,
                    child: ElevatedButton.icon(
                      onPressed: _installCachedApk,
                      style: ElevatedButton.styleFrom(
                        backgroundColor: Colors.green,
                        foregroundColor: Colors.white,
                        padding: const EdgeInsets.symmetric(vertical: 12),
                        shape: RoundedRectangleBorder(
                          borderRadius: BorderRadius.circular(12),
                        ),
                      ),
                      icon: const Icon(Icons.install_mobile_rounded, size: 18),
                      label: const Text(
                        'تثبيت النسخة المحمّلة الآن 📦',
                        style: TextStyle(fontWeight: FontWeight.bold),
                      ),
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 8),
              Center(
                child: TextButton.icon(
                  onPressed: _startDownloadAndInstall,
                  icon: const Icon(Icons.refresh_rounded, size: 14),
                  label: const Text(
                    'إعادة التحميل من السيرفر 🔄',
                    style: TextStyle(fontSize: 11, color: Colors.grey),
                  ),
                ),
              ),
            ] else ...[
              Row(
                children: [
                  if (!widget.manifest.mandatoryUpdate)
                    Expanded(
                      child: OutlinedButton(
                        onPressed: () => Navigator.pop(context),
                        style: OutlinedButton.styleFrom(
                          padding: const EdgeInsets.symmetric(vertical: 12),
                          shape: RoundedRectangleBorder(
                            borderRadius: BorderRadius.circular(12),
                          ),
                        ),
                        child: const Text('لاحقاً'),
                      ),
                    ),
                  if (!widget.manifest.mandatoryUpdate) const SizedBox(width: 10),
                  Expanded(
                    flex: 2,
                    child: ElevatedButton.icon(
                      onPressed: _startDownloadAndInstall,
                      style: ElevatedButton.styleFrom(
                        backgroundColor: AppColors.primary,
                        foregroundColor: Colors.white,
                        padding: const EdgeInsets.symmetric(vertical: 12),
                        shape: RoundedRectangleBorder(
                          borderRadius: BorderRadius.circular(12),
                        ),
                      ),
                      icon: const Icon(Icons.download_rounded, size: 18),
                      label: const Text(
                        'تحديث وتثبيت الآن',
                        style: TextStyle(fontWeight: FontWeight.bold),
                      ),
                    ),
                  ),
                ],
              ),
            ],
          ],
        ),
      ),
    );
  }
}
