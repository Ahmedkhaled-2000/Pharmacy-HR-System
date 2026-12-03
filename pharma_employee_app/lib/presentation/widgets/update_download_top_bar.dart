import 'package:flutter/material.dart';
import '../../core/services/app_download_service.dart';
import '../../core/services/app_update_service.dart';
import '../widgets/dialogs/app_update_dialog.dart';

/// شريط تقدم نحيف ودائم يظهر في أعلى الشاشة عند تنزيل التحديث في الخلفية
class UpdateDownloadTopBar extends StatelessWidget {
  const UpdateDownloadTopBar({super.key});

  @override
  Widget build(BuildContext context) {
    return ValueListenableBuilder<DownloadProgressData>(
      valueListenable: AppDownloadService.instance.state,
      builder: (context, data, _) {
        if (!data.isDownloading || !data.isBackground) {
          return const SizedBox.shrink();
        }

        final percent = (data.progress * 100).toStringAsFixed(0);
        final recStr = data.receivedMb.toStringAsFixed(1);
        final totStr = data.totalMb.toStringAsFixed(1);
        final speedStr = data.speedMbPerSec.toStringAsFixed(1);

        return Material(
          color: Colors.transparent,
          child: InkWell(
            onTap: () {
              AppDownloadService.instance.restoreToForeground();
              final manifest = AppUpdateService.instance.lastManifest;
              if (manifest != null) {
                AppUpdateDialog.show(context, manifest);
              }
            },
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
              decoration: BoxDecoration(
                gradient: const LinearGradient(
                  colors: [Color(0xFF0F766E), Color(0xFF0D9488)],
                ),
                boxShadow: [
                  BoxShadow(
                    color: Colors.black.withValues(alpha: 0.15),
                    blurRadius: 8,
                    offset: const Offset(0, 3),
                  ),
                ],
              ),
              child: SafeArea(
                bottom: false,
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Row(
                      children: [
                        const SizedBox(
                          width: 14,
                          height: 14,
                          child: CircularProgressIndicator(
                            strokeWidth: 2,
                            valueColor: AlwaysStoppedAnimation<Color>(Colors.white),
                          ),
                        ),
                        const SizedBox(width: 10),
                        Expanded(
                          child: Text(
                            'جاري تنزيل التحديث بالخلفية ($percent%) · $recStr / $totStr م.ب ($speedStr م.ب/ث)',
                            style: const TextStyle(
                              color: Colors.white,
                              fontSize: 11.5,
                              fontWeight: FontWeight.bold,
                            ),
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                          ),
                        ),
                        Container(
                          padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
                          decoration: BoxDecoration(
                            color: Colors.white.withValues(alpha: 0.2),
                            borderRadius: BorderRadius.circular(10),
                          ),
                          child: const Row(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              Text(
                                'عرض ↗',
                                style: TextStyle(
                                  color: Colors.white,
                                  fontSize: 10.5,
                                  fontWeight: FontWeight.bold,
                                ),
                              ),
                            ],
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 5),
                    ClipRRect(
                      borderRadius: BorderRadius.circular(4),
                      child: LinearProgressIndicator(
                        value: data.progress > 0 ? data.progress : null,
                        backgroundColor: Colors.white24,
                        valueColor: const AlwaysStoppedAnimation<Color>(Colors.white),
                        minHeight: 4,
                      ),
                    ),
                  ],
                ),
              ),
            ),
          ),
        );
      },
    );
  }
}
