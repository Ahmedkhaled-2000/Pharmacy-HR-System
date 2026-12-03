import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../core/services/app_haptic_service.dart';
import 'auth_provider.dart';

/// حالة الفرع النشط المختار للموظف عبر كامل شاشات التطبيق
class ActiveBranchState {
  final String selectedBranchId; // '' or 'all' تعني جميع الفروع
  final String selectedBranchName;

  const ActiveBranchState({
    this.selectedBranchId = '',
    this.selectedBranchName = 'جميع الفروع',
  });

  bool get isAllBranches =>
      selectedBranchId.isEmpty || selectedBranchId == 'all';

  ActiveBranchState copyWith({
    String? selectedBranchId,
    String? selectedBranchName,
  }) {
    return ActiveBranchState(
      selectedBranchId: selectedBranchId ?? this.selectedBranchId,
      selectedBranchName: selectedBranchName ?? this.selectedBranchName,
    );
  }
}

class ActiveBranchNotifier extends Notifier<ActiveBranchState> {
  @override
  ActiveBranchState build() {
    final authState = ref.watch(authProvider);
    final user = authState.user;

    if (user != null) {
      if (user.branches.length == 1) {
        // موظف بفرع واحد: تثبيت فرعه فوراً
        return ActiveBranchState(
          selectedBranchId: user.branches.first.id,
          selectedBranchName: user.branches.first.name,
        );
      } else if (user.branches.length > 1) {
        // موظف متعدد الفروع: إذا كان لديه فرع أساسي نحدده، أو نبدأ بـ "جميع الفروع"
        final pId = user.branchId;
        if (pId != null && pId.isNotEmpty && user.branches.any((b) => b.id == pId)) {
          final match = user.branches.firstWhere((b) => b.id == pId);
          return ActiveBranchState(
            selectedBranchId: match.id,
            selectedBranchName: match.name,
          );
        }
      }
    }

    return const ActiveBranchState(
      selectedBranchId: '',
      selectedBranchName: 'جميع الفروع',
    );
  }

  /// تحديد فرع معين وتحديث كافة شاشات ونماذج التطبيق فورياً (0ms)
  void selectBranch(String branchId, String branchName) {
    AppHapticService.selectionClick();
    state = ActiveBranchState(
      selectedBranchId: branchId,
      selectedBranchName: branchName,
    );
  }

  /// التبديل لوضع "جميع الفروع"
  void selectAllBranches() {
    AppHapticService.selectionClick();
    state = const ActiveBranchState(
      selectedBranchId: '',
      selectedBranchName: 'جميع الفروع',
    );
  }
}

final activeBranchFilterProvider =
    NotifierProvider<ActiveBranchNotifier, ActiveBranchState>(
      ActiveBranchNotifier.new,
    );
