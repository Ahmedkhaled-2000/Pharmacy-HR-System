import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharma_employee_app/presentation/widgets/pharma_brand_mark.dart';

void main() {
  group('Task 7: Unified Android & Flutter App Icon Tests', () {
    test('All Android Adaptive, Monochrome, Legacy & Round launcher icon resources exist', () {
      const resRoot = 'android/app/src/main/res';
      final requiredFiles = <String>[
        '$resRoot/values/colors.xml',
        '$resRoot/drawable/ic_stat_pharma.xml',
        '$resRoot/mipmap-anydpi-v26/ic_launcher.xml',
        '$resRoot/mipmap-anydpi-v26/ic_launcher_round.xml',
        '$resRoot/mipmap-anydpi-v33/ic_launcher.xml',
        '$resRoot/mipmap-anydpi-v33/ic_launcher_round.xml',
        '$resRoot/raw/keep.xml',
        for (final density in ['mdpi', 'hdpi', 'xhdpi', 'xxhdpi', 'xxxhdpi']) ...[
          '$resRoot/drawable-$density/ic_launcher_foreground.png',
          '$resRoot/mipmap-$density/ic_launcher.png',
          '$resRoot/mipmap-$density/ic_launcher_round.png',
        ],
      ];

      for (final path in requiredFiles) {
        final file = File(path);
        expect(file.existsSync(), isTrue, reason: 'Missing resource: $path');
        expect(file.lengthSync(), greaterThan(0), reason: 'Empty resource: $path');
      }

      // Ensure <monochrome> is scoped to v33+ only so Android 8-12 PackageParser never chokes on v26
      final v26Icon = File('$resRoot/mipmap-anydpi-v26/ic_launcher.xml').readAsStringSync();
      expect(v26Icon, isNot(contains('<monochrome')));
      final v33Icon = File('$resRoot/mipmap-anydpi-v33/ic_launcher.xml').readAsStringSync();
      expect(v33Icon, contains('<monochrome'));

      final manifest = File('android/app/src/main/AndroidManifest.xml').readAsStringSync();
      expect(manifest, contains('android:icon="@mipmap/ic_launcher"'));
      expect(manifest, contains('android:roundIcon="@mipmap/ic_launcher_round"'));
      expect(manifest, contains('android:resource="@drawable/ic_stat_pharma"'));

      final kotlinUpdater = File(
        'android/app/src/main/kotlin/com/pharma/employee/pharma_employee_app/ApkUpdateDownloadService.kt',
      ).readAsStringSync();
      expect(kotlinUpdater, contains('R.drawable.ic_stat_pharma'));
      expect(kotlinUpdater, isNot(contains('R.mipmap.ic_launcher')));

      final appNotif = File('lib/core/services/app_notification_service.dart').readAsStringSync();
      expect(appNotif, contains("'@drawable/ic_stat_pharma'"));
      expect(appNotif, isNot(contains("'@mipmap/ic_launcher'")));

      final outstockNotif = File('lib/core/services/outstock_realtime_service.dart').readAsStringSync();
      expect(outstockNotif, contains("'@drawable/ic_stat_pharma'"));
      expect(outstockNotif, isNot(contains("'@mipmap/ic_launcher'")));
    });

    testWidgets('PharmaBrandMark renders circle and rounded mark with safe fallback', (tester) async {
      await tester.pumpWidget(
        const MaterialApp(
          home: Scaffold(
            body: Column(
              children: [
                PharmaBrandMark(size: 96, isCircle: true),
                PharmaBrandMark(size: 40, borderRadius: 10),
              ],
            ),
          ),
        ),
      );
      await tester.pump(const Duration(milliseconds: 50));

      expect(find.byType(PharmaBrandMark), findsNWidgets(2));
      expect(find.byType(Image), findsNWidgets(2));
      expect(tester.takeException(), isNull);
    });
  });
}
