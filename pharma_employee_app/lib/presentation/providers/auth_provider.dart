import 'dart:async';

import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/network/api_client.dart';
import '../../core/services/app_notification_service.dart';
import '../../core/services/app_realtime_socket_service.dart';
import '../../core/services/mobile_permission_service.dart';
import '../../core/services/notification_persistence_service.dart';
import '../../core/services/security_service.dart';
import '../../core/services/shift_persistence_service.dart';
import '../../data/models/permission_model.dart';
import '../../data/models/user_model.dart';
import '../../data/repositories/auth_repository.dart';
import '../../data/repositories/employee_repository.dart';
import 'employee_data_provider.dart';
import 'requests_provider.dart';

class AuthState {
  final bool isAuthenticated;
  final bool isLoading;
  final bool isCheckingSession;
  final UserModel? user;
  final String? errorMessage;

  const AuthState({
    this.isAuthenticated = false,
    this.isLoading = false,
    this.isCheckingSession = true,
    this.user,
    this.errorMessage,
  });

  AuthState copyWith({
    bool? isAuthenticated,
    bool? isLoading,
    bool? isCheckingSession,
    UserModel? user,
    String? errorMessage,
  }) {
    return AuthState(
      isAuthenticated: isAuthenticated ?? this.isAuthenticated,
      isLoading: isLoading ?? this.isLoading,
      isCheckingSession: isCheckingSession ?? this.isCheckingSession,
      user: user ?? this.user,
      errorMessage: errorMessage,
    );
  }
}

class AuthNotifier extends Notifier<AuthState> {
  AuthRepository get _repository => ref.read(authRepositoryProvider);
  SecurityTimeoutScope _scope = SecurityTimeoutScope();

  @override
  AuthState build() {
    ref.watch(authRepositoryProvider);
    _scope.cancel();
    _scope = SecurityTimeoutScope();
    final currentScope = _scope;

    void onHashChanged() {
      final srvHash = ApiClient.serverPermissionsHashNotifier.value;
      final currentUser = state.user;
      if (!state.isAuthenticated ||
          currentUser == null ||
          srvHash == null ||
          srvHash.isEmpty ||
          currentUser.permissionsHash == srvHash ||
          currentScope.isCancelled) {
        return;
      }
      unawaited(refreshLivePermissionsFromServer());
    }

    void onSocketPermEvent(String eventName, dynamic data) {
      if (currentScope.isCancelled || !state.isAuthenticated || state.user == null) {
        return;
      }
      if (eventName == 'mobile_permissions:updated') {
        if (data is Map &&
            (data.containsKey('global') ||
                data.containsKey('branches') ||
                data.containsKey('employees') ||
                data.containsKey('displayMode'))) {
          applyMobilePermissionsConfigInstant(Map<String, dynamic>.from(data));
        } else {
          unawaited(refreshLivePermissionsFromServer());
        }
      } else if (eventName == 'permissions:employee_access_updated' ||
          eventName == 'socket:connected') {
        unawaited(refreshLivePermissionsFromServer());
      }
    }

    ApiClient.serverPermissionsHashNotifier.addListener(onHashChanged);
    AppRealtimeSocketService.instance.addListener(onSocketPermEvent);

    final lifecycleListener = AppLifecycleListener(
      onResume: () {
        if (!currentScope.isCancelled &&
            state.isAuthenticated &&
            state.user != null) {
          unawaited(refreshLivePermissionsFromServer());
        }
      },
    );

    ref.onDispose(() {
      currentScope.cancel();
      ApiClient.serverPermissionsHashNotifier.removeListener(onHashChanged);
      AppRealtimeSocketService.instance.removeListener(onSocketPermEvent);
      lifecycleListener.dispose();
    });

    Future.microtask(() => _initSession(currentScope));
    return const AuthState(isCheckingSession: true);
  }

  Future<void> _connectSocketForUser(UserModel user) async {
    try {
      final token =
          ApiClient.cachedHeaderValue('jwt_token') ??
          await SecurityService.instance.read('jwt_token') ??
          '';
      if (user.id.isNotEmpty) {
        AppRealtimeSocketService.instance.connect(user: user, token: token);
      }
    } catch (_) {}
  }

  void applyMobilePermissionsConfigInstant(Map<String, dynamic> mobCfg) {
    final currentUser = state.user;
    if (!state.isAuthenticated || currentUser == null) return;
    final currentSnapOrg = ref.read(employeeDataProvider).snapshot?.orgSettings;
    final mergedOrg = Map<String, dynamic>.from(currentSnapOrg ?? {});
    mergedOrg['mobileAppPermissions'] = mobCfg;

    final resolvedMode =
        mobCfg['displayMode']?.toString() ?? currentUser.mobileDisplayMode;
    final resolvedPerms = PermissionModel.resolveHierarchical(
      empJson: {
        ...currentUser.toMap(),
        'isSuperAdmin': currentUser.isSuperAdmin,
        'isOwner': currentUser.isOwner,
      },
      orgSettings: mergedOrg,
    );
    final resolvedBlockModes = PermissionModel.resolveScreenBlockModes(
      empJson: currentUser.toMap(),
      orgSettings: mergedOrg,
    );
    final resolvedGrants = PermissionModel.extractActiveTimedGrants(
      empJson: currentUser.toMap(),
      orgSettings: mergedOrg,
    );
    final updatedUser = currentUser.copyWith(
      permissions: resolvedPerms,
      mobileDisplayMode: MobilePermissionService.isStealthModeValue(resolvedMode)
          ? resolvedMode
          : 'locked',
      screenBlockModes: resolvedBlockModes,
      activeTimedGrants: resolvedGrants,
    );
    if (state.user?.id == updatedUser.id) {
      updateUser(updatedUser);
    }
  }

  Future<void> refreshLivePermissionsFromServer() async {
    final current = state.user;
    if (!state.isAuthenticated || current == null) return;
    try {
      final fresh = await _repository.refreshAuthoritativePermissions(current);
      if (fresh != null && state.isAuthenticated && state.user?.id == fresh.id) {
        state = state.copyWith(user: fresh);
      }
    } catch (_) {}
  }

  Future<void> _initSession(SecurityTimeoutScope scope) async {
    // 🚀 استعادة فورية لحظية خلال مهلة محكومة بدون ترك مؤقتات معلقة عند الإغلاق
    try {
      final fastUser = await _repository.tryRestoreSessionFast(scope: scope);
      if (scope.isCancelled) return;
      if (fastUser != null) {
        state = state.copyWith(
          isAuthenticated: true,
          isCheckingSession: false,
          user: fastUser,
        );
        unawaited(_connectSocketForUser(fastUser));
        unawaited(_silentRefreshProfile(fastUser.code));
        _repository.refreshAuthoritativePermissions(fastUser).then((fresh) {
          if (fresh != null && !scope.isCancelled && state.isAuthenticated) {
            state = state.copyWith(user: fresh);
          }
        });
        return;
      }
    } catch (_) {}
    if (scope.isCancelled) return;

    try {
      final user = await SecurityService.instance.runWithScopeTimeout<UserModel?>(
        action: () => _repository.tryRestoreSession(scope: scope),
        timeout: const Duration(milliseconds: 2200),
        onTimeout: () => null,
        scope: scope,
      );
      if (scope.isCancelled) return;
      if (user != null) {
        state = state.copyWith(
          isAuthenticated: true,
          isCheckingSession: false,
          user: user,
        );
        unawaited(_connectSocketForUser(user));
        _repository.refreshAuthoritativePermissions(user).then((fresh) {
          if (fresh != null && !scope.isCancelled && state.isAuthenticated) {
            state = state.copyWith(user: fresh);
          }
        });
        return;
      }
    } catch (_) {}
    if (scope.isCancelled) return;

    state = const AuthState(
      isAuthenticated: false,
      isCheckingSession: false,
    );
  }

  Future<void> _silentRefreshProfile(String code) async {
    try {
      final repo = ref.read(employeeRepositoryProvider);
      final snap = await repo.fetchEmployeeData(employeeCode: code);
      if (snap.user.id.isNotEmpty && state.isAuthenticated) {
        updateUser(snap.user);
      }
    } catch (_) {}
  }

  Future<bool> login(String code, String password) async {
    state = state.copyWith(isLoading: true, errorMessage: null);
    try {
      final user = await _repository.login(username: code, password: password);
      state = state.copyWith(
        isAuthenticated: true,
        isLoading: false,
        user: user,
      );
      unawaited(_connectSocketForUser(user));
      return true;
    } catch (e) {
      final cleanMsg = e.toString().replaceFirst('Exception: ', '').trim();
      state = state.copyWith(
        isLoading: false,
        errorMessage: cleanMsg.isNotEmpty
            ? cleanMsg
            : 'تعذر تسجيل الدخول: تأكد من صحة الكود وكلمة المرور',
      );
      return false;
    }
  }

  void updateUser(UserModel updatedUser) {
    final prev = state.user;
    if (prev != null &&
        prev.id == updatedUser.id &&
        prev.code == updatedUser.code &&
        prev.permissionsHash != null &&
        prev.permissionsHash == updatedUser.permissionsHash &&
        prev.mobileDisplayMode == updatedUser.mobileDisplayMode &&
        prev.screenBlockModes.length == updatedUser.screenBlockModes.length &&
        prev.activeTimedGrants.length == updatedUser.activeTimedGrants.length &&
        prev.name == updatedUser.name &&
        prev.branchId == updatedUser.branchId &&
        prev.hasFaceDescriptor == updatedUser.hasFaceDescriptor) {
      // تحقق سريع من تطابق خريطة الصلاحيات قبل تجنب التكرار
      final prevMap = prev.permissions.toMap();
      final nextMap = updatedUser.permissions.toMap();
      bool allMatch = true;
      for (final k in nextMap.keys) {
        if (prevMap[k] != nextMap[k] ||
            prev.screenBlockModes[k] != updatedUser.screenBlockModes[k]) {
          allMatch = false;
          break;
        }
      }
      if (allMatch) return;
    }
    state = state.copyWith(user: updatedUser);
    _repository.saveCachedUser(updatedUser);
  }

  Future<void> logout() async {
    _scope.cancel();
    AppRealtimeSocketService.instance.disconnect(clearSession: true);
    await ShiftPersistenceService.instance.setExplicitlyLoggedOut(true);
    state = const AuthState(
      isAuthenticated: false,
      isCheckingSession: false,
      user: null,
      isLoading: false,
    );
    ref.read(employeeDataProvider.notifier).clearState();
    ref.read(requestsProvider.notifier).clearState();
    unawaited(NotificationPersistenceService.instance.reset());
    unawaited(AppNotificationService.cancelAllNotifications());
    await _repository.logout();
  }
}

final authRepositoryProvider = Provider<AuthRepository>(
  (ref) => AuthRepository(),
);

final authProvider = NotifierProvider<AuthNotifier, AuthState>(
  AuthNotifier.new,
);
