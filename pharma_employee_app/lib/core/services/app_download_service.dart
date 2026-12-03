import 'package:flutter/foundation.dart';

class DownloadProgressData {
  final bool isDownloading;
  final bool isBackground;
  final double progress; // 0.0 to 1.0
  final double receivedMb;
  final double totalMb;
  final double speedMbPerSec;
  final String? downloadedFilePath;
  final String? errorMessage;

  const DownloadProgressData({
    this.isDownloading = false,
    this.isBackground = false,
    this.progress = 0.0,
    this.receivedMb = 0.0,
    this.totalMb = 0.0,
    this.speedMbPerSec = 0.0,
    this.downloadedFilePath,
    this.errorMessage,
  });

  DownloadProgressData copyWith({
    bool? isDownloading,
    bool? isBackground,
    double? progress,
    double? receivedMb,
    double? totalMb,
    double? speedMbPerSec,
    String? downloadedFilePath,
    String? errorMessage,
  }) {
    return DownloadProgressData(
      isDownloading: isDownloading ?? this.isDownloading,
      isBackground: isBackground ?? this.isBackground,
      progress: progress ?? this.progress,
      receivedMb: receivedMb ?? this.receivedMb,
      totalMb: totalMb ?? this.totalMb,
      speedMbPerSec: speedMbPerSec ?? this.speedMbPerSec,
      downloadedFilePath: downloadedFilePath ?? this.downloadedFilePath,
      errorMessage: errorMessage ?? this.errorMessage,
    );
  }
}

/// خدمة إدارة وتنسيق تنزيل التحديثات في الخلفية مع قياس السرعة اللحظية
class AppDownloadService {
  AppDownloadService._();
  static final AppDownloadService instance = AppDownloadService._();

  final ValueNotifier<DownloadProgressData> state =
      ValueNotifier<DownloadProgressData>(const DownloadProgressData());

  DateTime? _lastSpeedSampleTime;
  int _lastReceivedBytes = 0;

  void startDownload({required double totalMb}) {
    _lastSpeedSampleTime = DateTime.now();
    _lastReceivedBytes = 0;
    state.value = DownloadProgressData(
      isDownloading: true,
      isBackground: false,
      progress: 0.0,
      receivedMb: 0.0,
      totalMb: totalMb,
      speedMbPerSec: 0.0,
      errorMessage: null,
    );
  }

  void updateProgress({
    required int receivedBytes,
    required int totalBytes,
  }) {
    final now = DateTime.now();
    double speed = state.value.speedMbPerSec;

    if (_lastSpeedSampleTime != null) {
      final elapsedMs = now.difference(_lastSpeedSampleTime!).inMilliseconds;
      if (elapsedMs >= 400) {
        final diffBytes = receivedBytes - _lastReceivedBytes;
        if (diffBytes > 0 && elapsedMs > 0) {
          // bytes per ms * 1000 / (1024 * 1024) = MB/s
          speed = (diffBytes / elapsedMs) * 1000 / (1024 * 1024);
          _lastReceivedBytes = receivedBytes;
          _lastSpeedSampleTime = now;
        }
      }
    } else {
      _lastSpeedSampleTime = now;
      _lastReceivedBytes = receivedBytes;
    }

    final double progress = totalBytes > 0 ? (receivedBytes / totalBytes) : 0.0;
    final double recMb = receivedBytes / (1024 * 1024);
    final double totMb = totalBytes / (1024 * 1024);

    state.value = state.value.copyWith(
      progress: progress.clamp(0.0, 1.0),
      receivedMb: recMb,
      totalMb: totMb > 0 ? totMb : state.value.totalMb,
      speedMbPerSec: speed,
    );
  }

  void hideToBackground() {
    state.value = state.value.copyWith(isBackground: true);
  }

  void restoreToForeground() {
    state.value = state.value.copyWith(isBackground: false);
  }

  void completeDownload(String filePath) {
    state.value = state.value.copyWith(
      isDownloading: false,
      isBackground: false,
      progress: 1.0,
      downloadedFilePath: filePath,
    );
  }

  void failDownload(String error) {
    state.value = state.value.copyWith(
      isDownloading: false,
      isBackground: false,
      errorMessage: error,
    );
  }

  void reset() {
    state.value = const DownloadProgressData();
  }
}
