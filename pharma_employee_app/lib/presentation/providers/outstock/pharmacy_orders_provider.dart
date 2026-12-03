import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../../core/services/app_realtime_socket_service.dart';
import '../../../data/models/outstock/outstock_order_model.dart';
import '../../../data/repositories/outstock/outstock_repository.dart';
import '../auth_provider.dart';
import 'outstock_workspace_provider.dart';

final outstockRepositoryProvider = Provider<OutstockRepository>((ref) {
  return OutstockRepository();
});

class PharmacyOrdersState {
  final List<OutstockOrderModel> orders;
  final bool isLoading;
  final String activeTab; // 'orders' | 'branch_orders' | 'transferred' | 'delivered'
  final String subFilter; // 'all' | 'waiting' | 'replied' | 'in_preparation' | 'unavailable'
  final String searchQuery;
  final String? errorMessage;

  const PharmacyOrdersState({
    this.orders = const [],
    this.isLoading = false,
    this.activeTab = 'orders',
    this.subFilter = 'all',
    this.searchQuery = '',
    this.errorMessage,
  });

  PharmacyOrdersState copyWith({
    List<OutstockOrderModel>? orders,
    bool? isLoading,
    String? activeTab,
    String? subFilter,
    String? searchQuery,
    String? errorMessage,
  }) {
    return PharmacyOrdersState(
      orders: orders ?? this.orders,
      isLoading: isLoading ?? this.isLoading,
      activeTab: activeTab ?? this.activeTab,
      subFilter: subFilter ?? this.subFilter,
      searchQuery: searchQuery ?? this.searchQuery,
      errorMessage: errorMessage,
    );
  }

  List<OutstockOrderModel> get allOrders => orders;

  /// تصفية الطلبات المعروضة وفق التبويب والفلتر والبحث
  List<OutstockOrderModel> get filteredOrders {
    return orders.where((ord) {
      // 1. تصفية التبويب الرئيسي
      if (activeTab == 'delivered') {
        if (!ord.isDelivered) return false;
      } else {
        if (ord.isDelivered) return false; // إخفاء المسلم من التبويبات النشطة
      }

      if ((activeTab == 'orders' || activeTab == 'customer') && ord.orderType != OutstockOrderType.customer) {
        return false;
      }
      if ((activeTab == 'branch_orders' || activeTab == 'branch_stock') && ord.orderType != OutstockOrderType.branch) {
        return false;
      }

      // 2. الفلتر الفرعي
      if ((subFilter == 'waiting' || subFilter == 'pending') && !ord.isWaitingProcurement) return false;
      if ((subFilter == 'replied' || subFilter == 'available') && !ord.hasAvailableItems) return false;
      if (subFilter == 'in_preparation' && !ord.hasInPreparationItems) return false;
      if (subFilter == 'unavailable' && !ord.hasUnavailableItems) return false;

      // 3. البحث
      if (searchQuery.trim().isNotEmpty) {
        final q = searchQuery.trim().toLowerCase();
        final matchesNum = ord.orderNumber.toLowerCase().contains(q);
        final matchesCustomer = ord.customerName.toLowerCase().contains(q);
        final matchesPhone = ord.customerPhone.contains(q);
        final matchesItems = ord.items.any((it) => it.medicationName.toLowerCase().contains(q));
        if (!matchesNum && !matchesCustomer && !matchesPhone && !matchesItems) {
          return false;
        }
      }

      return true;
    }).toList();
  }

  // عدادات سريعة متطابقة مع الويب
  int get waitingCount => orders.where((o) => !o.isDelivered && !o.isCancelled && o.isWaitingProcurement).length;
  int get availableReadyCount => orders.where((o) => !o.isDelivered && !o.isCancelled && o.hasAvailableItems).length;
  int get inPreparationCount => orders.where((o) => !o.isDelivered && !o.isCancelled && o.hasInPreparationItems).length;
  int get unavailableCount => orders.where((o) => !o.isDelivered && !o.isCancelled && o.hasUnavailableItems).length;
}

final pharmacyOrdersProvider =
    NotifierProvider<PharmacyOrdersNotifier, PharmacyOrdersState>(
  PharmacyOrdersNotifier.new,
);

class PharmacyOrdersNotifier extends Notifier<PharmacyOrdersState> {
  OutstockRepository get _repo => ref.read(outstockRepositoryProvider);

  @override
  PharmacyOrdersState build() {
    _initSocketListeners();
    Future.microtask(() => loadOrders());
    return const PharmacyOrdersState(isLoading: true);
  }

  void _initSocketListeners() {
    AppRealtimeSocketService.instance.addListener((event, data) {
      if (event == 'outstock:item_status_updated' ||
          event == 'outstock:items_status_updated' ||
          event == 'outstock:branch_order_replied' ||
          event == 'outstock:order_created') {
        loadOrders(silent: true);
      }
    });
  }

  Future<void> loadOrders({bool silent = false}) async {
    if (!silent) state = state.copyWith(isLoading: true, errorMessage: null);

    try {
      final user = ref.read(authProvider).user;
      final currentWs = ref.read(outstockWorkspaceProvider).currentWorkspace;
      final branchId = currentWs?.assignedBranchId ??
          user?.assignedOutstockBranchId ??
          user?.branchId ??
          '';

      final list = await _repo.getOrders(
        branchId: branchId.isNotEmpty ? branchId : null,
      );

      state = state.copyWith(
        orders: list,
        isLoading: false,
      );
    } catch (e) {
      state = state.copyWith(
        isLoading: false,
        errorMessage: 'تعذر جلب الطلبات: $e',
      );
    }
  }

  void setActiveTab(String tab) {
    state = state.copyWith(activeTab: tab);
  }

  void setTab(String tab) => setActiveTab(tab);

  void setSubFilter(String filter) {
    state = state.copyWith(subFilter: filter);
  }

  void setSearchQuery(String query) {
    state = state.copyWith(searchQuery: query);
  }

  Future<bool> deliverOrder({
    required String orderId,
    required String deliveredByCode,
    required String deliveredByName,
    required List<String> deliveredItemIds,
    double? depositDeducted,
    double? walletAdded,
  }) async {
    final success = await _repo.deliverOrder(
      orderId: orderId,
      deliveredByCode: deliveredByCode,
      deliveredByName: deliveredByName,
      deliveredItemIds: deliveredItemIds,
      depositDeducted: depositDeducted,
      walletAdded: walletAdded,
    );
    if (success) {
      await loadOrders(silent: true);
    }
    return success;
  }

  Future<bool> cancelOrder(String orderId) async {
    final success = await _repo.cancelOrder(orderId);
    if (success) {
      await loadOrders(silent: true);
    }
    return success;
  }
}
