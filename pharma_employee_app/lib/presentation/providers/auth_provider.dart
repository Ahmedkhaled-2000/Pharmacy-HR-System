import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/services/app_notification_service.dart';
import '../../core/services/app_realtime_socket_service.dart';
import '../../core/services/notification_persistence_service.dart';
import '../../core/services/security_service.dart';
import '../../core/services/shift_persistence_service.dart';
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
    ref.onDispose(currentScope.cancel);
    Future.microtask(() => _initSession(currentScope));
    return const AuthState(isCheckingSession: true);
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
    state = state.copyWith(user: updatedUser);
    _repository.saveCachedUser(updatedUser);
  }

  Future<void> logout() async {
    AppRealtimeSocketService.instance.disconnect(clearSession: true);
    await NotificationPersistenceService.instance.reset();
    await AppNotificationService.cancelAllNotifications();
    await ShiftPersistenceService.instance.clearSessionCacheOnLogout();
    await _repository.logout();
    ref.read(employeeDataProvider.notifier).clearState();
    ref.read(requestsProvider.notifier).clearState();
    state = const AuthState(
      isAuthenticated: false,
      isCheckingSession: false,
      user: null,
      isLoading: false,
    );
  }
}

final authRepositoryProvider = Provider<AuthRepository>(
  (ref) => AuthRepository(),
);

final authProvider = NotifierProvider<AuthNotifier, AuthState>(
  AuthNotifier.new,
);
