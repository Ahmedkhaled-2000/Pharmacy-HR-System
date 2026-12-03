import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../../core/services/app_realtime_socket_service.dart';
import '../../../data/models/outstock/outstock_order_model.dart';
import '../../../data/models/outstock/outstock_procurement_item_model.dart';
import '../../../data/repositories/outstock/procurement_repository.dart';
import '../auth_provider.dart';
import 'outstock_workspace_provider.dart';

final procurementRepositoryProvider = Provider<ProcurementRepository>((ref) {
  return ProcurementRepository();
});

class ProcurementOrdersState {
  final List<OutstockProcurementItemModel> aggregatedItems;
  final List<OutstockOrderModel> individualOrders;
  final String viewMode; // 'individual' | 'aggregated'
  final String categoryFilter; // 'medication_supplies_paperwork' | 'medication' | 'medical_supplies' | 'paperwork' | 'cosmetics' | 'all'
  final String statusFilter; // 'all_active' | 'pending' | 'in_preparation'
  final String cutoffTime;
  final String searchQuery;
  final bool isLoading;
  final String? errorMessage;

  const ProcurementOrdersState({
    this.aggregatedItems = const [],
    this.individualOrders = const [],
    this.viewMode = 'individual',
    this.categoryFilter = 'medication_supplies_paperwork',
    this.statusFilter = 'all_active',
    this.cutoffTime = '',
    this.searchQuery = '',
    this.isLoading = false,
    this.errorMessage,
  });

  ProcurementOrdersState copyWith({
    List<OutstockProcurementItemModel>? aggregatedItems,
    List<OutstockOrderModel>? individualOrders,
    String? viewMode,
    String? categoryFilter,
    String? statusFilter,
    String? cutoffTime,
    String? searchQuery,
    bool? isLoading,
    String? errorMessage,
  }) {
    return ProcurementOrdersState(
      aggregatedItems: aggregatedItems ?? this.aggregatedItems,
      individualOrders: individualOrders ?? this.individualOrders,
      viewMode: viewMode ?? this.viewMode,
      categoryFilter: categoryFilter ?? this.categoryFilter,
      statusFilter: statusFilter ?? this.statusFilter,
      cutoffTime: cutoffTime ?? this.cutoffTime,
      searchQuery: searchQuery ?? this.searchQuery,
      isLoading: isLoading ?? this.isLoading,
      errorMessage: errorMessage,
    );
  }

  /// تطبيع النصوص للبحث الذكي متعدد اللغات (عربي / إنجليزي / متشابهات)
  static String normalizeText(String input) {
    return input
        .toLowerCase()
        .replaceAll(RegExp(r'[أإآ]'), 'ا')
        .replaceAll('ة', 'ه')
        .replaceAll('ى', 'ي')
        .replaceAll(RegExp(r'[\u064B-\u065F\u0670]'), '') // إزالة التشكيل
        .trim();
  }

  /// تصفية الطلبات الفردية وفق الفلاتر والبحث الذكي
  List<OutstockOrderModel> get filteredIndividualOrders {
    return individualOrders.where((ord) {
      if (categoryFilter == 'cosmetics') {
        if (!ord.items.any((i) => i.category == OutstockItemCategory.cosmetics)) return false;
      } else if (categoryFilter == 'medication') {
        if (!ord.items.any((i) => i.category == OutstockItemCategory.medication)) return false;
      } else if (categoryFilter == 'medical_supplies') {
        if (!ord.items.any((i) => i.category == OutstockItemCategory.medicalSupplies)) return false;
      } else if (categoryFilter == 'paperwork') {
        if (!ord.items.any((i) => i.category == OutstockItemCategory.paperwork)) return false;
      } else if (categoryFilter == 'medication_supplies_paperwork' ||
          categoryFilter == 'medication_and_supplies') {
        if (!ord.items.any((i) =>
            i.category == OutstockItemCategory.medication ||
            i.category == OutstockItemCategory.medicalSupplies ||
            i.category == OutstockItemCategory.paperwork)) {
          return false;
        }
      }

      if (statusFilter == 'pending' && !ord.isWaitingProcurement) return false;
      if (statusFilter == 'in_preparation' && !ord.hasInPreparationItems) return false;

      if (searchQuery.trim().isNotEmpty) {
        final q = normalizeText(searchQuery);
        final matchesOrderNum = normalizeText(ord.orderNumber).contains(q);
        final matchesBranch = normalizeText(ord.branchName).contains(q);
        final matchesCustomer = normalizeText(ord.customerName).contains(q);
        final matchesPhone = ord.customerPhone.contains(q);
        final matchesPharmacist = normalizeText(ord.createdByPharmacistName).contains(q);
        final matchesItems = ord.items.any((it) => normalizeText(it.medicationName).contains(q));

        if (!matchesOrderNum && !matchesBranch && !matchesCustomer && !matchesPhone && !matchesPharmacist && !matchesItems) {
          return false;
        }
      }

      return true;
    }).toList();
  }

  /// تصفية البنود المجمعة وفق الفلاتر والبحث الذكي
  List<OutstockProcurementItemModel> get filteredAggregatedItems {
    return aggregatedItems.where((agg) {
      if (categoryFilter == 'cosmetics' && agg.category != OutstockItemCategory.cosmetics) return false;
      if (categoryFilter == 'medication' && agg.category != OutstockItemCategory.medication) return false;
      if (categoryFilter == 'medical_supplies' && agg.category != OutstockItemCategory.medicalSupplies) return false;
      if (categoryFilter == 'paperwork' && agg.category != OutstockItemCategory.paperwork) return false;
      if ((categoryFilter == 'medication_supplies_paperwork' ||
              categoryFilter == 'medication_and_supplies') &&
          agg.category != OutstockItemCategory.medication &&
          agg.category != OutstockItemCategory.medicalSupplies &&
          agg.category != OutstockItemCategory.paperwork) {
        return false;
      }

      if (searchQuery.trim().isNotEmpty) {
        final q = normalizeText(searchQuery);
        final matchesName = normalizeText(agg.medicationName).contains(q);
        final matchesBranch = agg.branches.any((b) => normalizeText(b.branchName).contains(q));
        if (!matchesName && !matchesBranch) return false;
      }

      return true;
    }).toList();
  }
}

final procurementOrdersProvider =
    NotifierProvider<ProcurementOrdersNotifier, ProcurementOrdersState>(
  ProcurementOrdersNotifier.new,
);

class ProcurementOrdersNotifier extends Notifier<ProcurementOrdersState> {
  ProcurementRepository get _repo => ref.read(procurementRepositoryProvider);

  @override
  ProcurementOrdersState build() {
    _initSocketListeners();
    final user = ref.read(authProvider).user;
    final ws = ref.read(outstockWorkspaceProvider).currentWorkspace;
    final isCosmetics = ws?.categoryScope == 'cosmetics' || (user?.isCosmeticsOfficer ?? false);
    final canViewSupplies = user?.canViewMedicalSupplies ?? false;
    final canViewPaper = user?.canViewPaperwork ?? false;
    final initialCat = isCosmetics
        ? 'cosmetics'
        : ((canViewSupplies || canViewPaper)
            ? 'medication_supplies_paperwork'
            : 'medication');
    Future.microtask(() => loadOrders());
    return ProcurementOrdersState(isLoading: true, categoryFilter: initialCat);
  }

  void _initSocketListeners() {
    AppRealtimeSocketService.instance.addListener((event, data) {
      if (event == 'outstock:order_created' ||
          event == 'outstock:item_status_updated' ||
          event == 'outstock:items_status_updated' ||
          event == 'outstock:branch_order_replied') {
        loadOrders(silent: true);
      }
    });
  }

  Future<void> loadOrders({bool silent = false, bool forceRefresh = false}) async {
    if (!silent) state = state.copyWith(isLoading: true, errorMessage: null);

    try {
      final ws = ref.read(outstockWorkspaceProvider).currentWorkspace;
      final categoryScope = ws?.categoryScope ?? 'all';
      final activeCat = categoryScope != 'all' ? categoryScope : state.categoryFilter;

      final res = await _repo.getProcurementAggregated(
        category: activeCat != 'all' ? activeCat : null,
        status: state.statusFilter,
        cutoffTime: state.cutoffTime.isNotEmpty ? state.cutoffTime : null,
        forceRefresh: forceRefresh,
      );

      state = state.copyWith(
        aggregatedItems: res.aggregatedItems,
        individualOrders: res.individualOrders,
        isLoading: false,
      );
    } catch (e) {
      state = state.copyWith(
        isLoading: false,
        errorMessage: 'تعذر جلب طلبات المشتريات: $e',
      );
    }
  }

  void setViewMode(String mode) {
    state = state.copyWith(viewMode: mode);
  }

  void setCategoryFilter(String cat) {
    state = state.copyWith(categoryFilter: cat);
    loadOrders();
  }

  void setStatusFilter(String status) {
    state = state.copyWith(statusFilter: status);
    loadOrders();
  }

  void setCutoffTime(String time) {
    state = state.copyWith(cutoffTime: time);
    loadOrders();
  }

  void setSearchQuery(String q) {
    state = state.copyWith(searchQuery: q);
  }

  /// اتخاذ قرار على صنف
  Future<bool> takeItemAction({
    required String branchId,
    required String medicationName,
    required String action, // 'available' | 'in_preparation' | 'unavailable'
    String unitType = 'علبة',
    String notes = '',
    List<String>? itemIds,
    int? modifiedQuantity,
    List<Map<String, dynamic>>? substitutes,
  }) async {
    final success = await _repo.takeItemAction(
      branchId: branchId,
      medicationName: medicationName,
      action: action,
      unitType: unitType,
      notes: notes,
      itemIds: itemIds,
      modifiedQuantity: modifiedQuantity,
      substitutes: substitutes,
    );

    if (success) {
      await loadOrders(silent: true, forceRefresh: true);
    }
    return success;
  }

  /// اتخاذ إجراءات وقرارات جماعية
  Future<bool> takeBatchActions({
    required String branchId,
    required List<Map<String, dynamic>> actions,
    String notes = '',
  }) async {
    final success = await _repo.takeBatchItemActions(
      branchId: branchId,
      actions: actions,
      notes: notes,
    );

    if (success) {
      await loadOrders(silent: true, forceRefresh: true);
    }
    return success;
  }
}
