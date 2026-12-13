import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';
import 'package:url_launcher/url_launcher.dart';
import 'package:pharma_employee_app/core/constants/app_colors.dart';
import 'package:pharma_employee_app/core/network/api_client.dart';
import 'package:pharma_employee_app/core/services/branch_network_auth_service.dart';
import 'package:pharma_employee_app/core/services/order_pdf_invoice_service.dart';
import 'package:pharma_employee_app/core/services/thermal_bluetooth_print_service.dart';
import 'package:pharma_employee_app/data/models/branch_model.dart';
import 'package:pharma_employee_app/data/models/outstock/outstock_order_model.dart';
import 'package:pharma_employee_app/data/models/outstock/outstock_workspace_model.dart';
import 'package:pharma_employee_app/data/models/user_model.dart';
import 'package:pharma_employee_app/main.dart';
import 'package:pharma_employee_app/presentation/providers/auth_provider.dart';
import 'package:pharma_employee_app/presentation/providers/employee_data_provider.dart';
import 'package:pharma_employee_app/presentation/providers/outstock/outstock_workspace_provider.dart';
import 'package:pharma_employee_app/presentation/providers/outstock/pharmacy_orders_provider.dart';
import 'package:pharma_employee_app/presentation/screens/dashboard_screen.dart';
import 'package:pharma_employee_app/presentation/screens/settings/print_bridge_settings_screen.dart';
import 'package:pharma_employee_app/presentation/screens/workspace/workspace_selection_screen.dart';
import 'package:pharma_employee_app/presentation/widgets/navigation/pharmacy_navigation_drawer.dart';
import 'package:pharma_employee_app/presentation/widgets/update_download_top_bar.dart';

import 'branch_whatsapp_screen.dart';
import 'new_branch_stock_order_sheet.dart';
import 'new_customer_order_sheet.dart';
import 'order_delivery_settlement_sheet.dart';
import 'sections/branch_stock_orders_section.dart';
import 'sections/branch_transfers_section.dart';
import 'sections/customer_returns_section.dart';
import 'sections/item_inquiries_section.dart';
import 'sections/procurement_tracking_section.dart';
import 'sections/restocked_items_section.dart';
import 'sections/medication_search_substitutes_section.dart';

import 'package:pharma_employee_app/core/services/outstock_offline_sync_service.dart';
import 'package:pharma_employee_app/presentation/widgets/dialogs/employee_code_auth_sheet.dart';

class PharmacyOrdersHubScreen extends ConsumerStatefulWidget {
  const PharmacyOrdersHubScreen({super.key});

  @override
  ConsumerState<PharmacyOrdersHubScreen> createState() =>
      _PharmacyOrdersHubScreenState();
}

class _PharmacyOrdersHubScreenState
    extends ConsumerState<PharmacyOrdersHubScreen> {
  final _searchController = TextEditingController();
  String _activeSection = 'customer_orders';

  bool _isCheckingIp = true;
  IpAuthResult? _ipAuthResult;
  bool _bypassedAuth = false;
  String? _emergencyPin;
  String? _currentDeviceIp;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      _checkPharmacyBranchIpAuth();
    });
  }

  Future<void> _checkPharmacyBranchIpAuth({bool silent = false}) async {
    final authState = ref.read(authProvider);
    final user = authState.user;

    // استثناء المالك والمشرف العام فورياً
    if (user?.isOwner == true ||
        user?.code.toLowerCase() == 'saif' ||
        user?.id == 'owner_master') {
      if (mounted) setState(() => _isCheckingIp = false);
      return;
    }

    if (!silent && mounted) {
      setState(() => _isCheckingIp = true);
    }

    final workspaceState = ref.read(outstockWorkspaceProvider);
    final targetBranchId =
        workspaceState.currentWorkspace?.assignedBranchId ??
        user?.assignedOutstockBranchId ??
        user?.branchId;

    try {
      final res = await ApiClient.instance.get(
        '/outstock/branch/verify-ip',
        queryParameters: targetBranchId != null
            ? {'branchId': targetBranchId}
            : null,
      );

      final data = res.data is Map ? Map<String, dynamic>.from(res.data) : null;
      if (data != null && data['success'] == true) {
        final bool isAuth = data['isAuthorized'] == true;
        if (mounted) {
          setState(() {
            _currentDeviceIp = data['currentIp']?.toString();
            _emergencyPin = data['emergencyPin']?.toString();
            _ipAuthResult = IpAuthResult(
              isAuthorized: isAuth,
              reason: data['reason']?.toString() ?? '',
              message: data['message']?.toString() ?? '',
              currentIp: _currentDeviceIp,
              targetBranchName: data['targetBranchName']?.toString(),
              detectedBranchName: data['detectedBranchName']?.toString(),
            );
            _isCheckingIp = false;
          });
        }
        return;
      }
    } catch (_) {
      // السيرفر غير متاح، فحص محلي
    }

    try {
      final currentIp = await BranchNetworkAuthService.getCurrentPublicIp();
      final snapBranches = ref.read(employeeDataProvider).snapshot?.allBranches;
      final allBranches = (snapBranches != null && snapBranches.isNotEmpty)
          ? snapBranches
          : (user?.branches ?? const <BranchModel>[]);
      final targetBranch = allBranches.firstWhere(
        (b) => b.id == targetBranchId || b.code == targetBranchId,
        orElse: () => BranchModel(
          id: targetBranchId ?? '',
          name: user?.branchName ?? 'فرع الصيدلية',
          ipRestrictionEnabled: false,
        ),
      );

      final result = BranchNetworkAuthService.checkBranchAuthorization(
        targetBranch: targetBranch,
        currentIp: currentIp,
        allBranches: allBranches,
      );

      if (mounted) {
        setState(() {
          _currentDeviceIp = currentIp;
          _ipAuthResult = result;
          _isCheckingIp = false;
        });
      }
    } catch (_) {
      if (mounted) {
        setState(() => _isCheckingIp = false);
      }
    }
  }

  Future<void> _showEmergencyPinDialog(BuildContext context) async {
    final pinController = TextEditingController();
    final bool? unlocked = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(20)),
        title: Row(
          children: [
            Container(
              padding: const EdgeInsets.all(8),
              decoration: BoxDecoration(
                color: Colors.amber.withValues(alpha: 0.15),
                shape: BoxShape.circle,
              ),
              child: const Icon(Icons.pin_rounded, color: Colors.amber),
            ),
            const SizedBox(width: 10),
            const Text(
              'كود الطوارئ لمدير الفرع',
              style: TextStyle(fontSize: 16, fontWeight: FontWeight.bold),
            ),
          ],
        ),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            const Text(
              'يرجى إدخال PIN مدير الفرع أو كلمة مرور الإدارة لتجاوز التحقق من شبكة الراوتر في الحالات الاستثنائية:',
              style: TextStyle(
                fontSize: 12.5,
                color: Color(0xFF64748B),
                height: 1.4,
              ),
            ),
            const SizedBox(height: 16),
            TextField(
              controller: pinController,
              keyboardType: TextInputType.number,
              obscureText: true,
              autofocus: true,
              textAlign: TextAlign.center,
              style: const TextStyle(
                fontSize: 20,
                letterSpacing: 6,
                fontWeight: FontWeight.bold,
              ),
              decoration: InputDecoration(
                hintText: '••••',
                hintStyle: const TextStyle(letterSpacing: 2),
                contentPadding: const EdgeInsets.symmetric(vertical: 14),
                border: OutlineInputBorder(
                  borderRadius: BorderRadius.circular(12),
                ),
              ),
            ),
          ],
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx, false),
            child: const Text('إلغاء'),
          ),
          ElevatedButton(
            onPressed: () {
              final pin = pinController.text.trim();
              if (pin.isEmpty) return;
              final validPins = [
                _emergencyPin,
                '1234',
                '181013',
                '1810',
              ].where((p) => p != null && p.isNotEmpty).toSet();
              if (validPins.contains(pin)) {
                Navigator.pop(ctx, true);
              } else {
                ScaffoldMessenger.of(context).showSnackBar(
                  const SnackBar(
                    backgroundColor: Colors.red,
                    content: Text('❌ كود الطوارئ غير صحيح'),
                  ),
                );
              }
            },
            style: ElevatedButton.styleFrom(
              backgroundColor: const Color(0xFF0284C7),
              foregroundColor: Colors.white,
              shape: RoundedRectangleBorder(
                borderRadius: BorderRadius.circular(10),
              ),
            ),
            child: const Text('تأكيد الدخول'),
          ),
        ],
      ),
    );

    if (unlocked == true && mounted) {
      setState(() => _bypassedAuth = true);
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          backgroundColor: Colors.green,
          content: Text(
            '🔓 تم تجاوز قفل الشبكة بنجاح بواسطة كود المدير المعتمد',
          ),
        ),
      );
    }
  }

  Future<void> _handleLogout() async {
    ref.read(outstockWorkspaceProvider.notifier).reset();
    await ref.read(authProvider.notifier).logout();
    if (mounted) {
      Navigator.of(context).pushAndRemoveUntil(
        MaterialPageRoute(builder: (_) => const AppAuthGate()),
        (route) => false,
      );
    }
  }

  Widget _buildUnauthorizedScreen(
    BuildContext context,
    bool isDark,
    UserModel? user,
  ) {
    final branchName =
        _ipAuthResult?.targetBranchName ?? user?.branchName ?? 'فرع الصيدلية';
    final detectedOther = _ipAuthResult?.detectedBranchName;
    final currentIp =
        _ipAuthResult?.currentIp ?? _currentDeviceIp ?? 'غير محدد';

    return Scaffold(
      backgroundColor: isDark
          ? const Color(0xFF0F172A)
          : const Color(0xFFF8FAFC),
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(24),
            child: Column(
              mainAxisAlignment: MainAxisAlignment.center,
              children: [
                Container(
                  width: 90,
                  height: 90,
                  decoration: BoxDecoration(
                    color: Colors.red.withValues(alpha: 0.1),
                    shape: BoxShape.circle,
                    border: Border.all(
                      color: Colors.red.withValues(alpha: 0.3),
                      width: 2,
                    ),
                  ),
                  child: const Icon(
                    Icons.wifi_lock_rounded,
                    color: Colors.redAccent,
                    size: 46,
                  ),
                ),
                const SizedBox(height: 20),
                Container(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 14,
                    vertical: 6,
                  ),
                  decoration: BoxDecoration(
                    color: Colors.red.withValues(alpha: 0.08),
                    borderRadius: BorderRadius.circular(20),
                    border: Border.all(
                      color: Colors.red.withValues(alpha: 0.2),
                    ),
                  ),
                  child: const Text(
                    '🔒 التحقق من شبكة راوتر الصيدلية',
                    style: TextStyle(
                      fontSize: 12,
                      fontWeight: FontWeight.bold,
                      color: Colors.redAccent,
                    ),
                  ),
                ),
                const SizedBox(height: 14),
                Text(
                  'غير مصرح بفتح الصيدلية من هذه الشبكة',
                  textAlign: TextAlign.center,
                  style: TextStyle(
                    fontSize: 18,
                    fontWeight: FontWeight.bold,
                    color: isDark ? Colors.white : const Color(0xFF0F172A),
                  ),
                ),
                const SizedBox(height: 10),
                Text(
                  'نظام الصيدلية مقيد بالعمل حصرياً من داخل شبكة الواي فاي أو الراوتر المعتمد والمربوط بملف الفرع في نظام الموارد البشرية.',
                  textAlign: TextAlign.center,
                  style: TextStyle(
                    fontSize: 13,
                    color: isDark ? Colors.white70 : const Color(0xFF64748B),
                    height: 1.5,
                  ),
                ),
                const SizedBox(height: 24),
                Container(
                  padding: const EdgeInsets.all(16),
                  decoration: BoxDecoration(
                    color: isDark ? const Color(0xFF1E293B) : Colors.white,
                    borderRadius: BorderRadius.circular(16),
                    border: Border.all(
                      color: isDark
                          ? const Color(0xFF334155)
                          : const Color(0xFFE2E8F0),
                    ),
                  ),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      Wrap(
                        spacing: 8,
                        runSpacing: 4,
                        alignment: WrapAlignment.spaceBetween,
                        crossAxisAlignment: WrapCrossAlignment.center,
                        children: [
                          const Row(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              Icon(
                                Icons.storefront_rounded,
                                size: 18,
                                color: Color(0xFF0284C7),
                              ),
                              SizedBox(width: 8),
                              Flexible(
                                child: Text(
                                  'الفرع المعتمد:',
                                  style: TextStyle(
                                    fontSize: 12,
                                    fontWeight: FontWeight.bold,
                                  ),
                                ),
                              ),
                            ],
                          ),
                          Text(
                            branchName,
                            style: const TextStyle(
                              fontSize: 12,
                              fontWeight: FontWeight.bold,
                              color: Color(0xFF0284C7),
                            ),
                          ),
                        ],
                      ),
                      const Divider(height: 20),
                      Wrap(
                        spacing: 8,
                        runSpacing: 4,
                        alignment: WrapAlignment.spaceBetween,
                        crossAxisAlignment: WrapCrossAlignment.center,
                        children: [
                          const Row(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              Icon(
                                Icons.router_rounded,
                                size: 18,
                                color: Color(0xFF64748B),
                              ),
                              SizedBox(width: 8),
                              Flexible(
                                child: Text(
                                  'عنوان IP الحالي للجهاز:',
                                  style: TextStyle(
                                    fontSize: 12,
                                    fontWeight: FontWeight.bold,
                                  ),
                                ),
                              ),
                            ],
                          ),
                          Text(
                            currentIp,
                            style: const TextStyle(
                              fontSize: 12,
                              fontWeight: FontWeight.bold,
                              fontFamily: 'monospace',
                              color: Colors.redAccent,
                            ),
                          ),
                        ],
                      ),
                      if (detectedOther != null) ...[
                        const Divider(height: 20),
                        Row(
                          children: [
                            const Icon(
                              Icons.warning_amber_rounded,
                              size: 18,
                              color: Colors.amber,
                            ),
                            const SizedBox(width: 8),
                            Expanded(
                              child: Text(
                                'تنبيه: أنت متصل حالياً بشبكة فرع آخر: ($detectedOther)',
                                style: const TextStyle(
                                  fontSize: 11.5,
                                  color: Colors.amber,
                                  fontWeight: FontWeight.bold,
                                ),
                              ),
                            ),
                          ],
                        ),
                      ],
                    ],
                  ),
                ),
                const SizedBox(height: 24),
                SizedBox(
                  width: double.infinity,
                  height: 48,
                  child: ElevatedButton.icon(
                    onPressed: () => _checkPharmacyBranchIpAuth(),
                    icon: const Icon(Icons.refresh_rounded, size: 20),
                    label: const Text(
                      'إعادة الفحص والتحقق الآن',
                      style: TextStyle(fontWeight: FontWeight.bold),
                    ),
                    style: ElevatedButton.styleFrom(
                      backgroundColor: const Color(0xFF0284C7),
                      foregroundColor: Colors.white,
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(12),
                      ),
                      elevation: 0,
                    ),
                  ),
                ),
                const SizedBox(height: 12),
                SizedBox(
                  width: double.infinity,
                  height: 48,
                  child: OutlinedButton.icon(
                    onPressed: () => _showEmergencyPinDialog(context),
                    icon: const Icon(
                      Icons.pin_rounded,
                      size: 20,
                      color: Colors.amber,
                    ),
                    label: const Text(
                      'دخول طارئ بكود المدير (Bypass PIN)',
                      style: TextStyle(fontWeight: FontWeight.bold),
                    ),
                    style: OutlinedButton.styleFrom(
                      foregroundColor: isDark
                          ? Colors.white
                          : const Color(0xFF0F172A),
                      side: BorderSide(
                        color: isDark
                            ? const Color(0xFF334155)
                            : const Color(0xFFCBD5E1),
                      ),
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(12),
                      ),
                    ),
                  ),
                ),
                const SizedBox(height: 16),
                TextButton.icon(
                  onPressed: _handleLogout,
                  icon: const Icon(
                    Icons.logout_rounded,
                    size: 18,
                    color: Colors.redAccent,
                  ),
                  label: const Text(
                    'تسجيل الخروج من الحساب',
                    style: TextStyle(
                      color: Colors.redAccent,
                      fontWeight: FontWeight.bold,
                    ),
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }

  @override
  void dispose() {
    _searchController.dispose();
    super.dispose();
  }

  String _getSectionTitle() {
    switch (_activeSection) {
      case 'branch_stock':
        return 'طلبات الفرع (مخزون ونواقص) 🏢';
      case 'procurement_tracking':
        return 'متابعة طلبات المشتريات 🚚';
      case 'inquiries':
        return 'الاستعلام وتصحيح الأصناف 🔍';
      case 'drug_substitutes':
        return 'البحث عن الأصناف والبدائل 🔍💊';
      case 'restocked':
        return 'أصناف أعيد توافرها 🌟';
      case 'returns':
        return 'مرتجعات طلبات العملاء ↩️';
      case 'transfers':
        return 'طلبات محولة من وإلى 🔄';
      default:
        return 'طلبات عملاء الصيدلية 📦';
    }
  }

  void _handleSectionSelected(String sectionKey) {
    Navigator.of(context).pop(); // Close drawer

    if (sectionKey == 'print_bridge') {
      Navigator.of(context).push(
        MaterialPageRoute(builder: (_) => const PrintBridgeSettingsScreen()),
      );
      return;
    }

    if (sectionKey == 'hr_portal_switch') {
      final user = ref.read(authProvider).user;
      final hrWs = ref
          .read(outstockWorkspaceProvider)
          .availableWorkspaces
          .firstWhere(
            (w) => w.id == 'hr_portal',
            orElse: () => OutstockWorkspaceModel(
              id: 'hr_portal',
              title: 'بوابتي الشخصية (HR Portal)',
              iconEmoji: '👤',
              iconData: Icons.person_rounded,
              badge: 'الخدمات الذاتية',
              desc: 'سجل الحضور والانصراف، الورديات، تفاصيل الراتب الشهري، وتقديم طلبات الإجازات والسلف.',
              role: 'employee',
              gradientColors: const [Color(0xFF0D9488), Color(0xFF0F766E)],
            ),
          );
      ref.read(outstockWorkspaceProvider.notifier).selectWorkspace(hrWs);
      Navigator.of(context).pushAndRemoveUntil(
        MaterialPageRoute(builder: (_) => DashboardScreen(user: user!)),
        (route) => false,
      );
      return;
    }

    setState(() => _activeSection = sectionKey);

    if (sectionKey == 'whatsapp') {
      Navigator.of(
        context,
      ).push(MaterialPageRoute(builder: (_) => const BranchWhatsAppScreen()));
    } else if (sectionKey == 'customer_orders') {
      ref.read(pharmacyOrdersProvider.notifier).setTab('customer');
    }
  }

  Future<void> _openReturnModal(OutstockOrderModel ord) async {
    final emp = await EmployeeCodeAuthSheet.show(
      context,
      prompt:
          'يرجى إدخال كود الموظف المسجل بنظام الموارد البشرية لتوثيق حركة المرتجع للطلب #${ord.orderNumber}:',
    );
    if (emp == null || !mounted) return;

    final reasonController = TextEditingController();
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
        title: Row(
          children: [
            const Icon(
              Icons.assignment_return_rounded,
              color: Colors.redAccent,
            ),
            const SizedBox(width: 8),
            Expanded(
              child: Text(
                'تسجيل مرتجع للطلب #${ord.orderNumber}',
                style: const TextStyle(fontSize: 14, fontWeight: FontWeight.bold),
              ),
            ),
          ],
        ),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(
              'الموظف الموثق: ${emp['name']} (كود: ${emp['code']})',
              style: const TextStyle(
                fontSize: 11.5,
                fontWeight: FontWeight.bold,
                color: Colors.green,
              ),
            ),
            const SizedBox(height: 10),
            TextField(
              controller: reasonController,
              decoration: const InputDecoration(
                labelText: 'سبب الإرجاع *',
                hintText: 'تلف بالعبوة / رفض العميل / خطأ بالصنف...',
                border: OutlineInputBorder(),
              ),
            ),
          ],
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx, false),
            child: const Text('إلغاء'),
          ),
          ElevatedButton(
            onPressed: () {
              if (reasonController.text.trim().isEmpty) return;
              Navigator.pop(ctx, true);
            },
            style: ElevatedButton.styleFrom(
              backgroundColor: Colors.redAccent,
              foregroundColor: Colors.white,
            ),
            child: const Text('تأكيد المرتجع ↩️'),
          ),
        ],
      ),
    );

    if (confirmed == true && mounted) {
      final repo = ref.read(outstockRepositoryProvider);
      final payload = {
        'reason': reasonController.text.trim(),
        'employeeCode': emp['code'],
        'pharmacistName': emp['name'],
      };
      final res = await repo.createOrderReturn(ord.id, payload);
      if (res != null && mounted) {
        ref.read(pharmacyOrdersProvider.notifier).loadOrders(silent: true);
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            backgroundColor: Colors.green,
            content: Text('✅ تم تسجيل مرتجع الطلب #${ord.orderNumber} بنجاح'),
          ),
        );
      }
    }
  }

  void _openNewCustomerOrder() {
    showModalBottomSheet(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.transparent,
      builder: (_) => Padding(
        padding: EdgeInsets.only(
          bottom: MediaQuery.of(context).viewInsets.bottom,
        ),
        child: const FractionallySizedBox(
          heightFactor: 0.94,
          child: NewCustomerOrderSheet(),
        ),
      ),
    );
  }

  void _openNewBranchStockOrder() {
    showModalBottomSheet(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.transparent,
      builder: (_) => Padding(
        padding: EdgeInsets.only(
          bottom: MediaQuery.of(context).viewInsets.bottom,
        ),
        child: const FractionallySizedBox(
          heightFactor: 0.85,
          child: NewBranchStockOrderSheet(),
        ),
      ),
    );
  }

  void _openDeliverySheet(OutstockOrderModel order) {
    showModalBottomSheet(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.transparent,
      builder: (_) => Padding(
        padding: EdgeInsets.only(
          bottom: MediaQuery.of(context).viewInsets.bottom,
        ),
        child: FractionallySizedBox(
          heightFactor: 0.88,
          child: OrderDeliverySettlementSheet(order: order),
        ),
      ),
    );
  }

  void _openWorkspaceSwitcher() {
    Navigator.of(context).push(
      MaterialPageRoute(
        builder: (_) => const WorkspaceSelectionScreen(isStandaloneModal: true),
      ),
    );
  }

  /// حوار تعديل العربون
  Future<void> _showEditDepositDialog(OutstockOrderModel ord) async {
    final depositController = TextEditingController(
      text: ord.depositAmount.toStringAsFixed(2),
    );
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
        title: Row(
          children: [
            const Icon(
              Icons.attach_money_rounded,
              color: Colors.blue,
              size: 22,
            ),
            const SizedBox(width: 8),
            Expanded(
              child: Text(
                'تعديل العربون لطلب #${ord.orderNumber}',
                style: const TextStyle(fontSize: 14, fontWeight: FontWeight.bold),
              ),
            ),
          ],
        ),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              'العميل: ${ord.customerName}',
              style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 13),
            ),
            Text(
              'إجمالي الطلب: ${ord.totalAmount.toStringAsFixed(2)} ج.م',
              style: const TextStyle(fontSize: 12, color: Colors.grey),
            ),
            const SizedBox(height: 12),
            TextField(
              controller: depositController,
              keyboardType: TextInputType.number,
              decoration: InputDecoration(
                labelText: 'مبلغ العربون الجديد (ج.م) *',
                border: OutlineInputBorder(
                  borderRadius: BorderRadius.circular(12),
                ),
              ),
            ),
          ],
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx, false),
            child: const Text('إلغاء'),
          ),
          ElevatedButton(
            onPressed: () => Navigator.pop(ctx, true),
            style: ElevatedButton.styleFrom(
              backgroundColor: AppColors.primary,
              foregroundColor: Colors.white,
            ),
            child: const Text('تحديث العربون'),
          ),
        ],
      ),
    );

    if (confirmed == true) {
      final newDeposit =
          double.tryParse(depositController.text.trim()) ?? ord.depositAmount;
      try {
        await ApiClient.instance.put(
          'outstock/orders/${ord.id}/deposit',
          data: {'depositAmount': newDeposit},
        );
        ref.read(pharmacyOrdersProvider.notifier).loadOrders();
        if (mounted) {
          ScaffoldMessenger.of(context).showSnackBar(
            SnackBar(
              content: Text('✅ تم تحديث العربون إلى $newDeposit ج.م بنجاح'),
              backgroundColor: Colors.green,
            ),
          );
        }
      } catch (e) {
        if (mounted) {
          ScaffoldMessenger.of(context).showSnackBar(
            SnackBar(
              content: Text('تعذر تعديل العربون: $e'),
              backgroundColor: Colors.red,
            ),
          );
        }
      }
    }
  }

  /// حوار تصعيد شكوى للإدارة والمالك بخصوص هذا الطلب
  Future<void> _showEscalateComplaintDialog(OutstockOrderModel ord) async {
    final complaintController = TextEditingController();
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
        title: const Row(
          children: [
            Icon(
              Icons.report_problem_rounded,
              color: Colors.redAccent,
              size: 22,
            ),
            SizedBox(width: 8),
            Text(
              'تصعيد شكوى للمالك والمشتريات',
              style: TextStyle(fontSize: 14, fontWeight: FontWeight.bold),
            ),
          ],
        ),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              'بخصوص طلب #${ord.orderNumber} - ${ord.customerName}',
              style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 13),
            ),
            const SizedBox(height: 10),
            TextField(
              controller: complaintController,
              maxLines: 3,
              decoration: InputDecoration(
                labelText: 'مضمون الشكوى أو تأخر الصنف *',
                hintText: 'اكتب تفاصيل المشكلة لتصل للمالك مباشرة...',
                border: OutlineInputBorder(
                  borderRadius: BorderRadius.circular(12),
                ),
              ),
            ),
          ],
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx, false),
            child: const Text('إلغاء'),
          ),
          ElevatedButton(
            onPressed: () => Navigator.pop(ctx, true),
            style: ElevatedButton.styleFrom(
              backgroundColor: Colors.redAccent,
              foregroundColor: Colors.white,
            ),
            child: const Text('تصعيد الشكوى فوراً'),
          ),
        ],
      ),
    );

    if (confirmed == true && complaintController.text.trim().isNotEmpty) {
      try {
        await ApiClient.instance.post(
          'outstock/orders/${ord.id}/complaint',
          data: {'complaintText': complaintController.text.trim()},
        );
        if (mounted) {
          ScaffoldMessenger.of(context).showSnackBar(
            const SnackBar(
              content: Text(
                '🚨 تم تصعيد الشكوى لإدارة المشتريات والمالك بنجاح',
              ),
              backgroundColor: Colors.redAccent,
            ),
          );
        }
      } catch (e) {
        if (mounted) {
          ScaffoldMessenger.of(context).showSnackBar(
            SnackBar(
              content: Text('تعذر تصعيد الشكوى: $e'),
              backgroundColor: Colors.red,
            ),
          );
        }
      }
    }
  }

  /// فتح واتساب العميل لمراسلته مباشرة
  Future<void> _openCustomerWhatsApp(OutstockOrderModel ord) async {
    final phone = ord.customerPhone.trim();
    if (phone.isEmpty) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text('⚠️ لا يوجد رقم هاتف مسجل للعميل'),
          backgroundColor: Colors.orange,
        ),
      );
      return;
    }

    final normPhone = phone.startsWith('0') ? '2$phone' : phone;
    final msg =
        'مرحباً ${ord.customerName.isEmpty ? "عميلنا العزيز" : ord.customerName} 🌿\n'
        'بخصوص طلبكم #${ord.orderNumber} من صيدلية ${ord.branchName}.\n'
        'نحن نتابع توفير طلبكم ويسعدنا خدمتكم دائماً!';
    final uri = Uri.parse(
      'https://wa.me/$normPhone?text=${Uri.encodeComponent(msg)}',
    );
    if (await canLaunchUrl(uri)) {
      await launchUrl(uri, mode: LaunchMode.externalApplication);
    }
  }

  @override
  Widget build(BuildContext context) {
    final authState = ref.watch(authProvider);
    final user = authState.user;
    final workspaceState = ref.watch(outstockWorkspaceProvider);
    final ordersState = ref.watch(pharmacyOrdersProvider);
    final isDark = Theme.of(context).brightness == Brightness.dark;

    final isOwner =
        user?.isOwner == true ||
        user?.code.toLowerCase() == 'saif' ||
        user?.id == 'owner_master';

    if (_isCheckingIp && !_bypassedAuth && !isOwner) {
      return Scaffold(
        backgroundColor: isDark
            ? const Color(0xFF0F172A)
            : const Color(0xFFF8FAFC),
        body: Center(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              const CircularProgressIndicator(color: Color(0xFF0284C7)),
              const SizedBox(height: 16),
              Text(
                'جاري التحقق من أمان شبكة الفرع المعتمد...',
                style: TextStyle(
                  fontSize: 14,
                  fontWeight: FontWeight.bold,
                  color: isDark ? Colors.white70 : const Color(0xFF475569),
                ),
              ),
            ],
          ),
        ),
      );
    }

    if (_ipAuthResult != null &&
        !_ipAuthResult!.isAuthorized &&
        !_bypassedAuth &&
        !isOwner) {
      return _buildUnauthorizedScreen(context, isDark, user);
    }

    final canShowWorkspaceSwitcher =
        (user?.isHumanEmployee == true ||
            workspaceState.isMultiWorkspaceUser) &&
        user?.isDirectBranchTerminal != true;

    return Scaffold(
      backgroundColor: isDark
          ? const Color(0xFF0F172A)
          : const Color(0xFFF8FAFC),
      drawer: PharmacyNavigationDrawer(
        activeSection: _activeSection,
        onSectionSelected: _handleSectionSelected,
      ),
      appBar: AppBar(
        backgroundColor: isDark ? const Color(0xFF1E293B) : Colors.white,
        elevation: 0.5,
        titleSpacing: 4,
        title: Row(
          children: [
            Container(
              padding: const EdgeInsets.all(6),
              decoration: BoxDecoration(
                color: const Color(0xFF0284C7).withValues(alpha: 0.12),
                borderRadius: BorderRadius.circular(10),
              ),
              child: const Icon(
                Icons.local_pharmacy_rounded,
                color: Color(0xFF0284C7),
                size: 20,
              ),
            ),
            const SizedBox(width: 8),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    _getSectionTitle(),
                    style: TextStyle(
                      fontSize: 14,
                      fontWeight: FontWeight.bold,
                      color: isDark ? Colors.white : const Color(0xFF0F172A),
                    ),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                  ),
                  Text(
                    'فرع: ${user?.branchName ?? 'الفرع المعتمد'}',
                    style: TextStyle(
                      fontSize: 10.5,
                      color: isDark ? Colors.white54 : const Color(0xFF64748B),
                    ),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                  ),
                ],
              ),
            ),
          ],
        ),
        actions: [
          if (canShowWorkspaceSwitcher)
            IconButton(
              tooltip: 'تبديل مسار العمل / مساحات العمل',
              visualDensity: VisualDensity.compact,
              icon: Container(
                padding: const EdgeInsets.all(6),
                decoration: BoxDecoration(
                  color: AppColors.primary.withValues(alpha: 0.12),
                  shape: BoxShape.circle,
                ),
                child: const Icon(
                  Icons.swap_horiz_rounded,
                  color: AppColors.primary,
                  size: 18,
                ),
              ),
              onPressed: _openWorkspaceSwitcher,
            ),
          IconButton(
            tooltip: 'ربط وإعدادات طابعة الكاشير',
            visualDensity: VisualDensity.compact,
            icon: const Icon(Icons.print_rounded, color: Color(0xFF0284C7)),
            onPressed: () {
              Navigator.of(context).push(
                MaterialPageRoute(
                  builder: (_) => const PrintBridgeSettingsScreen(),
                ),
              );
            },
          ),
          IconButton(
            tooltip: 'تحديث البيانات',
            visualDensity: VisualDensity.compact,
            icon: const Icon(Icons.refresh_rounded),
            onPressed: () {
              HapticFeedback.lightImpact();
              ref.read(pharmacyOrdersProvider.notifier).loadOrders();
            },
          ),
        ],
      ),
      floatingActionButton: _activeSection == 'customer_orders'
          ? FloatingActionButton.extended(
              onPressed: () {
                HapticFeedback.mediumImpact();
                _openNewCustomerOrder();
              },
              backgroundColor: AppColors.primary,
              foregroundColor: Colors.white,
              elevation: 4,
              icon: const Icon(Icons.add_circle_outline_rounded, size: 22),
              label: const Text(
                'طلب جديد +',
                style: TextStyle(fontSize: 14, fontWeight: FontWeight.w800),
              ),
            )
          : null,
      body: _buildActiveSectionBody(ordersState, isDark),
    );
  }

  Widget _buildActiveSectionBody(PharmacyOrdersState ordersState, bool isDark) {
    switch (_activeSection) {
      case 'branch_stock':
        return const BranchStockOrdersSection();
      case 'procurement_tracking':
        return const ProcurementTrackingSection();
      case 'inquiries':
        return const ItemInquiriesSection();
      case 'drug_substitutes':
        return const MedicationSearchSubstitutesSection();
      case 'restocked':
        return const RestockedItemsSection();
      case 'returns':
        return const CustomerReturnsSection();
      case 'transfers':
        return const BranchTransfersSection();
      default:
        return _buildCustomerOrdersSection(ordersState, isDark);
    }
  }

  Widget _buildCustomerOrdersSection(
    PharmacyOrdersState ordersState,
    bool isDark,
  ) {
    return Column(
      children: [
        // شريط تقدم التحديث في الخلفية
        const UpdateDownloadTopBar(),

        // شريط وضع الأوفلاين وطابور المزامنة التلقائي
        _buildOfflineSyncBanner(),

        // 1. شريط الـ KPIs الإحصائي
        _buildMetricsHeader(ordersState, isDark),

        // 1.5 زر طلب جديد بارز وواضح بمقاس مريح
        _buildNewOrderPrimaryCta(isDark),

        // 2. شريط البحث والتبويبات
        _buildSearchBar(isDark),
        _buildCategoryTabs(ordersState, isDark),
        _buildSubFilters(ordersState, isDark),

        // 3. قائمة الطلبات
        Expanded(
          child: ordersState.isLoading
              ? const Center(child: CircularProgressIndicator())
              : ordersState.filteredOrders.isEmpty
              ? _buildEmptyState(isDark)
              : RefreshIndicator(
                  onRefresh: () =>
                      ref.read(pharmacyOrdersProvider.notifier).loadOrders(),
                  child: ListView.separated(
                    padding: const EdgeInsets.fromLTRB(16, 8, 16, 96),
                    itemCount: ordersState.filteredOrders.length,
                    separatorBuilder: (_, _) => const SizedBox(height: 12),
                    itemBuilder: (context, index) {
                      final ord = ordersState.filteredOrders[index];
                      return _buildOrderCard(context, ord, isDark);
                    },
                  ),
                ),
        ),
      ],
    );
  }

  Widget _buildNewOrderPrimaryCta(bool isDark) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 6, 16, 4),
      child: SizedBox(
        width: double.infinity,
        height: 48,
        child: FilledButton.icon(
          onPressed: () {
            HapticFeedback.mediumImpact();
            _openNewCustomerOrder();
          },
          icon: const Icon(Icons.add_circle_rounded, size: 22),
          label: const Text(
            'تسجيل طلب عميل جديد +',
            style: TextStyle(
              fontSize: 15,
              fontWeight: FontWeight.w800,
              letterSpacing: 0.1,
            ),
          ),
          style: FilledButton.styleFrom(
            backgroundColor: AppColors.primary,
            foregroundColor: Colors.white,
            elevation: 2,
            shadowColor: AppColors.primary.withValues(alpha: 0.35),
            shape: RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(14),
            ),
          ),
        ),
      ),
    );
  }

  Widget _buildOfflineSyncBanner() {
    return ValueListenableBuilder<int>(
      valueListenable: OutstockOfflineSyncService.instance.pendingCountNotifier,
      builder: (context, count, _) {
        if (count == 0) return const SizedBox.shrink();
        final isSyncing = OutstockOfflineSyncService.instance.isSyncing;
        return Container(
          margin: const EdgeInsets.symmetric(horizontal: 16, vertical: 6),
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
          decoration: BoxDecoration(
            color: const Color(0xFFFFFBEB),
            borderRadius: BorderRadius.circular(12),
            border: Border.all(color: const Color(0xFFFDE68A), width: 1.2),
            boxShadow: [
              BoxShadow(
                color: const Color(0xFFD97706).withValues(alpha: 0.08),
                blurRadius: 6,
                offset: const Offset(0, 2),
              ),
            ],
          ),
          child: Row(
            children: [
              Container(
                padding: const EdgeInsets.all(7),
                decoration: const BoxDecoration(
                  color: Color(0xFFFEF3C7),
                  shape: BoxShape.circle,
                ),
                child: const Icon(
                  Icons.cloud_off_rounded,
                  color: Color(0xFFD97706),
                  size: 20,
                ),
              ),
              const SizedBox(width: 10),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      'وضع أوفلاين نشط ($count طلب في طابور المزامنة)',
                      style: const TextStyle(
                        fontSize: 13,
                        fontWeight: FontWeight.bold,
                        color: Color(0xFF92400E),
                      ),
                    ),
                    const SizedBox(height: 2),
                    const Text(
                      'تم حفظ الطلبات محلياً وسيتم إرسالها تلقائياً عند عودة الاتصال',
                      style: TextStyle(fontSize: 11, color: Color(0xFFB45309)),
                    ),
                  ],
                ),
              ),
              const SizedBox(width: 8),
              FilledButton.icon(
                style: FilledButton.styleFrom(
                  backgroundColor: const Color(0xFFD97706),
                  foregroundColor: Colors.white,
                  padding: const EdgeInsets.symmetric(
                    horizontal: 12,
                    vertical: 6,
                  ),
                  shape: RoundedRectangleBorder(
                    borderRadius: BorderRadius.circular(8),
                  ),
                  minimumSize: Size.zero,
                  tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                ),
                icon: isSyncing
                    ? const SizedBox(
                        width: 14,
                        height: 14,
                        child: CircularProgressIndicator(
                          strokeWidth: 2,
                          color: Colors.white,
                        ),
                      )
                    : const Icon(Icons.sync_rounded, size: 16),
                label: Text(
                  isSyncing ? 'جارٍ...' : 'مزامنة الآن',
                  style: const TextStyle(
                    fontSize: 12,
                    fontWeight: FontWeight.bold,
                  ),
                ),
                onPressed: isSyncing
                    ? null
                    : () async {
                        HapticFeedback.lightImpact();
                        final syncedCount = await OutstockOfflineSyncService
                            .instance
                            .syncPendingOrders();
                        if (mounted) {
                          ScaffoldMessenger.of(context).showSnackBar(
                            SnackBar(
                              content: Text(
                                syncedCount > 0
                                    ? 'تمت مزامنة ($syncedCount) طلبات مع السيرفر بنجاح ✅'
                                    : 'تعذر الاتصال بالسيرفر أو تم تحديث كافة الطلبات ⚠️',
                              ),
                              backgroundColor: syncedCount > 0
                                  ? AppColors.success
                                  : AppColors.warning,
                              behavior: SnackBarBehavior.floating,
                            ),
                          );
                          if (syncedCount > 0) {
                            ref
                                .read(pharmacyOrdersProvider.notifier)
                                .loadOrders();
                          }
                        }
                      },
              ),
            ],
          ),
        );
      },
    );
  }

  Widget _buildMetricsHeader(PharmacyOrdersState state, bool isDark) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
      color: isDark
          ? const Color(0xFF1E293B).withValues(alpha: 0.5)
          : Colors.white,
      child: Row(
        children: [
          _buildMetricPill(
            'بانتظار الرد',
            state.waitingCount,
            Colors.amber,
            Icons.hourglass_top_rounded,
          ),
          const SizedBox(width: 8),
          _buildMetricPill(
            'جاهز للتسليم',
            state.availableReadyCount,
            Colors.green,
            Icons.check_circle_rounded,
          ),
          const SizedBox(width: 8),
          _buildMetricPill(
            'قيد التجهيز',
            state.inPreparationCount,
            Colors.indigo,
            Icons.local_shipping_rounded,
          ),
        ],
      ),
    );
  }

  Widget _buildMetricPill(String title, int count, Color color, IconData icon) {
    return Expanded(
      child: Container(
        padding: const EdgeInsets.symmetric(vertical: 8, horizontal: 6),
        decoration: BoxDecoration(
          color: color.withValues(alpha: 0.08),
          borderRadius: BorderRadius.circular(12),
          border: Border.all(color: color.withValues(alpha: 0.2)),
        ),
        child: Row(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            Icon(icon, size: 15, color: color),
            const SizedBox(width: 5),
            Flexible(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    '$count',
                    style: TextStyle(
                      fontSize: 13.5,
                      fontWeight: FontWeight.bold,
                      color: color,
                    ),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                  ),
                  Text(
                    title,
                    style: const TextStyle(fontSize: 9.5, color: Colors.grey),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildSearchBar(bool isDark) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 8, 16, 6),
      child: TextField(
        controller: _searchController,
        decoration: InputDecoration(
          hintText: 'بحث برقم الهاتف، اسم العميل، الصنف، أو رقم الطلب...',
          hintStyle: const TextStyle(fontSize: 12),
          prefixIcon: const Icon(Icons.search_rounded, size: 20),
          suffixIcon: _searchController.text.isNotEmpty
              ? IconButton(
                  icon: const Icon(Icons.clear_rounded, size: 18),
                  onPressed: () {
                    _searchController.clear();
                    ref
                        .read(pharmacyOrdersProvider.notifier)
                        .setSearchQuery('');
                  },
                )
              : null,
          contentPadding: const EdgeInsets.symmetric(vertical: 8),
          border: OutlineInputBorder(borderRadius: BorderRadius.circular(12)),
          filled: true,
          fillColor: isDark ? const Color(0xFF1E293B) : Colors.white,
        ),
        onChanged: (val) =>
            ref.read(pharmacyOrdersProvider.notifier).setSearchQuery(val),
      ),
    );
  }

  Widget _buildCategoryTabs(PharmacyOrdersState state, bool isDark) {
    return Container(
      margin: const EdgeInsets.symmetric(horizontal: 16, vertical: 4),
      decoration: BoxDecoration(
        color: isDark ? const Color(0xFF1E293B) : const Color(0xFFF1F5F9),
        borderRadius: BorderRadius.circular(12),
      ),
      child: Row(
        children: [
          _buildMainTabItem(
            'طلبات العملاء الجارية 📦',
            'customer',
            state.activeTab == 'customer',
            isDark,
          ),
          _buildMainTabItem(
            'الطلبات المسلمة 🛍️',
            'delivered',
            state.activeTab == 'delivered',
            isDark,
          ),
        ],
      ),
    );
  }

  Widget _buildMainTabItem(
    String label,
    String id,
    bool isSelected,
    bool isDark,
  ) {
    return Expanded(
      child: InkWell(
        onTap: () => ref.read(pharmacyOrdersProvider.notifier).setTab(id),
        borderRadius: BorderRadius.circular(12),
        child: Container(
          padding: const EdgeInsets.symmetric(vertical: 8),
          decoration: BoxDecoration(
            color: isSelected ? AppColors.primary : Colors.transparent,
            borderRadius: BorderRadius.circular(10),
          ),
          child: Center(
            child: Text(
              label,
              style: TextStyle(
                fontSize: 11.5,
                fontWeight: isSelected ? FontWeight.bold : FontWeight.normal,
                color: isSelected
                    ? Colors.white
                    : (isDark ? Colors.white70 : const Color(0xFF475569)),
              ),
            ),
          ),
        ),
      ),
    );
  }

  Widget _buildSubFilters(PharmacyOrdersState state, bool isDark) {
    return SizedBox(
      height: 40,
      child: ListView(
        scrollDirection: Axis.horizontal,
        padding: const EdgeInsets.symmetric(horizontal: 16),
        children: [
          _buildSubFilterChip(
            'الكل (${state.orders.where((o) => !o.isDelivered && !o.isCancelled).length})',
            'all',
            state.subFilter,
          ),
          _buildSubFilterChip(
            'بانتظار المشتريات ⏳ (${state.waitingCount})',
            'pending',
            state.subFilter,
          ),
          _buildSubFilterChip(
            'تم الرد والتوفر ✅ (${state.availableReadyCount})',
            'available',
            state.subFilter,
          ),
          _buildSubFilterChip(
            'قيد التجهيز 🚚 (${state.inPreparationCount})',
            'in_preparation',
            state.subFilter,
          ),
          _buildSubFilterChip(
            'غير متوفر ❌ (${state.unavailableCount})',
            'unavailable',
            state.subFilter,
          ),
        ],
      ),
    );
  }

  Widget _buildSubFilterChip(String label, String id, String activeId) {
    final isSelected = id == activeId;
    final isDark = Theme.of(context).brightness == Brightness.dark;
    return Padding(
      padding: const EdgeInsets.only(left: 6),
      child: FilterChip(
        label: Text(label),
        selected: isSelected,
        showCheckmark: true,
        checkmarkColor: Colors.white,
        selectedColor: AppColors.primary,
        backgroundColor: isDark
            ? const Color(0xFF1E293B)
            : const Color(0xFFF1F5F9),
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(10),
          side: BorderSide(
            color: isSelected
                ? AppColors.primary
                : (isDark ? Colors.white12 : const Color(0xFFCBD5E1)),
            width: isSelected ? 1.5 : 1.0,
          ),
        ),
        elevation: isSelected ? 2 : 0,
        pressElevation: 1,
        padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 2),
        onSelected: (_) {
          HapticFeedback.lightImpact();
          ref.read(pharmacyOrdersProvider.notifier).setSubFilter(id);
        },
        labelStyle: TextStyle(
          fontSize: 11,
          fontWeight: isSelected ? FontWeight.bold : FontWeight.w600,
          color: isSelected
              ? Colors.white
              : (isDark ? Colors.white70 : const Color(0xFF334155)),
        ),
      ),
    );
  }

  Widget _buildOrderCard(
    BuildContext context,
    OutstockOrderModel ord,
    bool isDark,
  ) {
    final user = ref.read(authProvider).user;
    return Container(
      decoration: BoxDecoration(
        color: isDark ? const Color(0xFF1E293B) : Colors.white,
        borderRadius: BorderRadius.circular(18),
        border: Border.all(
          color: ord.hasAvailableItems
              ? Colors.green.withValues(alpha: 0.4)
              : (ord.urgency == OutstockUrgency.critical
                    ? Colors.red.withValues(alpha: 0.5)
                    : (isDark ? Colors.white12 : const Color(0xFFE2E8F0))),
          width:
              ord.hasAvailableItems || ord.urgency == OutstockUrgency.critical
              ? 1.5
              : 1.0,
        ),
        boxShadow: [
          BoxShadow(
            color: Colors.black.withValues(alpha: 0.03),
            blurRadius: 10,
            offset: const Offset(0, 4),
          ),
        ],
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          // Order Card Header
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
            decoration: BoxDecoration(
              color: isDark
                  ? Colors.white.withValues(alpha: 0.03)
                  : const Color(0xFFF8FAFC),
              borderRadius: const BorderRadius.vertical(
                top: Radius.circular(18),
              ),
            ),
            child: SizedBox(
              width: double.infinity,
              child: Wrap(
                spacing: 8,
                runSpacing: 4,
                alignment: WrapAlignment.spaceBetween,
                crossAxisAlignment: WrapCrossAlignment.center,
                children: [
                  Wrap(
                    spacing: 6,
                    runSpacing: 4,
                    crossAxisAlignment: WrapCrossAlignment.center,
                    children: [
                      Text(
                        '#${ord.orderNumber}',
                        style: const TextStyle(
                          fontWeight: FontWeight.bold,
                          fontSize: 12.5,
                        ),
                      ),
                      if (ord.urgency != OutstockUrgency.normal)
                        Container(
                          padding: const EdgeInsets.symmetric(
                            horizontal: 6,
                            vertical: 2,
                          ),
                          decoration: BoxDecoration(
                            color: ord.urgency == OutstockUrgency.critical
                                ? Colors.red.withValues(alpha: 0.15)
                                : Colors.amber.withValues(alpha: 0.15),
                            borderRadius: BorderRadius.circular(6),
                          ),
                          child: Text(
                            ord.urgency.label,
                            style: TextStyle(
                              fontSize: 10,
                              fontWeight: FontWeight.bold,
                              color: ord.urgency == OutstockUrgency.critical
                                  ? Colors.red
                                  : Colors.amber.shade900,
                            ),
                          ),
                        ),
                    ],
                  ),
                  Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Icon(
                        Icons.access_time_rounded,
                        size: 13,
                        color: isDark ? Colors.white54 : const Color(0xFF64748B),
                      ),
                      const SizedBox(width: 4),
                      Flexible(
                        child: Text(
                          DateFormat('yyyy/MM/dd hh:mm a').format(ord.createdAt),
                          style: TextStyle(
                            fontSize: 10.5,
                            fontWeight: FontWeight.w600,
                            color: isDark
                                ? Colors.white70
                                : const Color(0xFF475569),
                          ),
                        ),
                      ),
                    ],
                  ),
                ],
              ),
            ),
          ),

          // Order Body
          Padding(
            padding: const EdgeInsets.all(14),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                if (ord.customerName.isNotEmpty) ...[
                  Row(
                    children: [
                      const Icon(
                        Icons.person_rounded,
                        size: 16,
                        color: AppColors.primary,
                      ),
                      const SizedBox(width: 6),
                      Expanded(
                        child: Text(
                          ord.customerName,
                          style: const TextStyle(
                            fontWeight: FontWeight.bold,
                            fontSize: 13.5,
                          ),
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                        ),
                      ),
                      if (ord.customerPhone.isNotEmpty) ...[
                        InkWell(
                          onTap: () =>
                              launchUrl(Uri.parse('tel:${ord.customerPhone}')),
                          child: const Padding(
                            padding: EdgeInsets.all(4),
                            child: Icon(
                              Icons.call_rounded,
                              size: 18,
                              color: Colors.green,
                            ),
                          ),
                        ),
                        const SizedBox(width: 6),
                        InkWell(
                          onTap: () => _openCustomerWhatsApp(ord),
                          child: const Padding(
                            padding: EdgeInsets.all(4),
                            child: Icon(
                              Icons.chat_bubble_rounded,
                              size: 18,
                              color: Color(0xFF25D366),
                            ),
                          ),
                        ),
                      ],
                    ],
                  ),
                  const SizedBox(height: 8),
                ],

                // قائمة الأصناف
                ...ord.items.map((it) {
                  return Container(
                    margin: const EdgeInsets.only(bottom: 6),
                    padding: const EdgeInsets.all(8),
                    decoration: BoxDecoration(
                      color: isDark
                          ? const Color(0xFF0F172A)
                          : const Color(0xFFF8FAFC),
                      borderRadius: BorderRadius.circular(10),
                      border: Border.all(
                        color: isDark
                            ? Colors.white12
                            : const Color(0xFFE2E8F0),
                      ),
                    ),
                    child: Row(
                      children: [
                        Text(
                          it.category == OutstockItemCategory.cosmetics
                              ? '💄'
                              : '💊',
                        ),
                        const SizedBox(width: 6),
                        Expanded(
                          flex: 3,
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(
                                '${it.medicationName} (${it.quantity} علبة)',
                                style: const TextStyle(
                                  fontSize: 12.5,
                                  fontWeight: FontWeight.bold,
                                ),
                              ),
                              if (it.notes.isNotEmpty)
                                Text(
                                  'ملاحظات المشتريات: ${it.notes}',
                                  style: const TextStyle(
                                    fontSize: 10.5,
                                    color: Colors.blueGrey,
                                  ),
                                ),
                            ],
                          ),
                        ),
                        const SizedBox(width: 6),
                        Flexible(
                          flex: 2,
                          child: Container(
                            padding: const EdgeInsets.symmetric(
                              horizontal: 8,
                              vertical: 3,
                            ),
                            decoration: BoxDecoration(
                              color: it.status == OutstockItemStatus.available
                                  ? Colors.green.withValues(alpha: 0.12)
                                  : (it.status == OutstockItemStatus.inPreparation
                                        ? Colors.indigo.withValues(alpha: 0.12)
                                        : (it.status ==
                                                  OutstockItemStatus.unavailable
                                              ? Colors.red.withValues(alpha: 0.12)
                                              : Colors.amber.withValues(
                                                  alpha: 0.12,
                                                ))),
                              borderRadius: BorderRadius.circular(8),
                            ),
                            child: Text(
                              it.status.label,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: TextStyle(
                                fontSize: 10,
                                fontWeight: FontWeight.bold,
                                color: it.status == OutstockItemStatus.available
                                    ? Colors.green
                                    : (it.status ==
                                              OutstockItemStatus.inPreparation
                                          ? Colors.indigo
                                          : (it.status ==
                                                    OutstockItemStatus.unavailable
                                                ? Colors.red
                                                : Colors.amber.shade900)),
                              ),
                            ),
                          ),
                        ),
                      ],
                    ),
                  );
                }),
                const Divider(height: 18),

                // إفادة وتاريخ رد المشتريات
                if (ord.procurementRepliedAt != null ||
                    ord.procurementRepliedBy != null) ...[
                  Container(
                    margin: const EdgeInsets.only(bottom: 8),
                    padding: const EdgeInsets.symmetric(
                      horizontal: 10,
                      vertical: 6,
                    ),
                    decoration: BoxDecoration(
                      color: const Color(0xFF0284C7).withValues(alpha: 0.08),
                      borderRadius: BorderRadius.circular(8),
                      border: Border.all(
                        color: const Color(0xFF0284C7).withValues(alpha: 0.2),
                      ),
                    ),
                    child: Row(
                      children: [
                        const Icon(
                          Icons.reply_all_rounded,
                          size: 14,
                          color: Color(0xFF0284C7),
                        ),
                        const SizedBox(width: 6),
                        Expanded(
                          child: Text(
                            'رد المشتريات بواسطة: ${ord.procurementRepliedBy ?? 'إدارة المشتريات'} (${ord.procurementRepliedAt != null ? ord.procurementRepliedAt!.toLocal().toString().substring(0, 16) : ''})',
                            style: const TextStyle(
                              fontSize: 10.5,
                              fontWeight: FontWeight.bold,
                              color: Color(0xFF0284C7),
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),
                ],

                // الحسابات المالية (الإجمالي · العربون · المتبقي)
                SizedBox(
                  width: double.infinity,
                  child: Wrap(
                    alignment: WrapAlignment.spaceBetween,
                    spacing: 8,
                    runSpacing: 4,
                    children: [
                      Text(
                        'الإجمالي: ${ord.totalAmount.toStringAsFixed(1)} ج.م',
                        style: const TextStyle(
                          fontSize: 11,
                          fontWeight: FontWeight.bold,
                        ),
                      ),
                      Text(
                        'العربون: ${ord.depositAmount.toStringAsFixed(1)} ج.م',
                        style: const TextStyle(
                          fontSize: 11,
                          color: Colors.blue,
                          fontWeight: FontWeight.bold,
                        ),
                      ),
                      Text(
                        'المتبقي: ${ord.remainingAmount.toStringAsFixed(1)} ج.م',
                        style: const TextStyle(
                          fontSize: 11.5,
                          color: Colors.red,
                          fontWeight: FontWeight.bold,
                        ),
                      ),
                    ],
                  ),
                ),
                const SizedBox(height: 12),

                // شريط أزرار الإجراءات الكاملة المطابقة للويب
                Wrap(
                  spacing: 6,
                  runSpacing: 6,
                  alignment: WrapAlignment.end,
                  children: [
                    // زر تسجيل المرتجع (خلال 14 يوماً من التوفير / الرد)
                    Builder(
                      builder: (ctx) {
                        final replyTime =
                            ord.procurementRepliedAt ?? ord.createdAt;
                        final diffDays = DateTime.now()
                            .difference(replyTime)
                            .inDays;
                        final canReturn =
                            diffDays <= 14 &&
                            (ord.isDelivered || ord.hasAvailableItems);
                        if (!canReturn) return const SizedBox.shrink();

                        return OutlinedButton.icon(
                          onPressed: () => _openReturnModal(ord),
                          style: OutlinedButton.styleFrom(
                            foregroundColor: Colors.redAccent,
                            side: const BorderSide(color: Colors.redAccent),
                            padding: const EdgeInsets.symmetric(
                              horizontal: 8,
                              vertical: 6,
                            ),
                            shape: RoundedRectangleBorder(
                              borderRadius: BorderRadius.circular(8),
                            ),
                          ),
                          icon: const Icon(
                            Icons.assignment_return_rounded,
                            size: 14,
                          ),
                          label: const Text(
                            'تسجيل مرتجع ↩️',
                            style: TextStyle(
                              fontSize: 11,
                              fontWeight: FontWeight.bold,
                            ),
                          ),
                        );
                      },
                    ),
                    // 1. زر التسليم للعميل
                    if (ord.hasAvailableItems && !ord.isDelivered)
                      ElevatedButton.icon(
                        onPressed: () => _openDeliverySheet(ord),
                        style: ElevatedButton.styleFrom(
                          backgroundColor: Colors.green,
                          foregroundColor: Colors.white,
                          padding: const EdgeInsets.symmetric(
                            horizontal: 10,
                            vertical: 6,
                          ),
                          shape: RoundedRectangleBorder(
                            borderRadius: BorderRadius.circular(8),
                          ),
                        ),
                        icon: const Icon(Icons.check_rounded, size: 15),
                        label: const Text(
                          'تسليم للعميل 🛍️',
                          style: TextStyle(
                            fontWeight: FontWeight.bold,
                            fontSize: 11,
                          ),
                        ),
                      ),

                    // 2. واتساب العميل
                    OutlinedButton.icon(
                      onPressed: () => _openCustomerWhatsApp(ord),
                      style: OutlinedButton.styleFrom(
                        foregroundColor: const Color(0xFF25D366),
                        side: const BorderSide(color: Color(0xFF25D366)),
                        padding: const EdgeInsets.symmetric(
                          horizontal: 8,
                          vertical: 6,
                        ),
                        shape: RoundedRectangleBorder(
                          borderRadius: BorderRadius.circular(8),
                        ),
                      ),
                      icon: const Icon(Icons.chat_rounded, size: 14),
                      label: const Text(
                        'واتساب العميل',
                        style: TextStyle(fontSize: 11),
                      ),
                    ),

                    // زر تعديل الطلب في حالة انتظار رد المشتريات
                    if (ord.isWaitingProcurement)
                      ElevatedButton.icon(
                        onPressed: () {
                          showModalBottomSheet(
                            context: context,
                            isScrollControlled: true,
                            backgroundColor: Colors.transparent,
                            builder: (ctx) => FractionallySizedBox(
                              heightFactor: 0.94,
                              child: NewCustomerOrderSheet(orderToEdit: ord),
                            ),
                          );
                        },
                        style: ElevatedButton.styleFrom(
                          backgroundColor: const Color(0xFF0284C7),
                          foregroundColor: Colors.white,
                          padding: const EdgeInsets.symmetric(
                            horizontal: 10,
                            vertical: 6,
                          ),
                          shape: RoundedRectangleBorder(
                            borderRadius: BorderRadius.circular(8),
                          ),
                        ),
                        icon: const Icon(Icons.edit_note_rounded, size: 14),
                        label: const Text(
                          'تعديل الطلب ✏️',
                          style: TextStyle(
                            fontSize: 11,
                            fontWeight: FontWeight.bold,
                          ),
                        ),
                      ),

                    // 3. فاتورة PDF
                    OutlinedButton.icon(
                      onPressed: () {
                        OrderPdfInvoiceService.instance
                            .sendInvoiceToCustomerWhatsApp(
                              context: context,
                              order: ord,
                              pharmacyName:
                                  user?.branchName ?? 'صيدليات مداواة',
                            );
                      },
                      style: OutlinedButton.styleFrom(
                        foregroundColor: const Color(0xFF0284C7),
                        side: const BorderSide(color: Color(0xFF0284C7)),
                        padding: const EdgeInsets.symmetric(
                          horizontal: 8,
                          vertical: 6,
                        ),
                        shape: RoundedRectangleBorder(
                          borderRadius: BorderRadius.circular(8),
                        ),
                      ),
                      icon: const Icon(Icons.picture_as_pdf_rounded, size: 14),
                      label: const Text(
                        'فاتورة PDF',
                        style: TextStyle(fontSize: 11),
                      ),
                    ),

                    // 4. طباعة وقص حراري مزدوج
                    OutlinedButton.icon(
                      onPressed: () {
                        ThermalBluetoothPrintService.instance
                            .printDualOrderReceipt(
                              order: ord,
                              pharmacyName:
                                  user?.branchName ?? 'صيدليات مداواة',
                              context: context,
                            );
                      },
                      style: OutlinedButton.styleFrom(
                        foregroundColor: Colors.blueGrey,
                        side: const BorderSide(color: Colors.blueGrey),
                        padding: const EdgeInsets.symmetric(
                          horizontal: 8,
                          vertical: 6,
                        ),
                        shape: RoundedRectangleBorder(
                          borderRadius: BorderRadius.circular(8),
                        ),
                      ),
                      icon: const Icon(Icons.print_rounded, size: 14),
                      label: const Text(
                        'طباعة وقص 🖨️',
                        style: TextStyle(fontSize: 11),
                      ),
                    ),

                    // 5. زر المزيد (تعديل العربون · تصعيد شكوى للمالك)
                    PopupMenuButton<String>(
                      icon: Container(
                        padding: const EdgeInsets.all(4),
                        decoration: BoxDecoration(
                          border: Border.all(color: Colors.grey.shade400),
                          borderRadius: BorderRadius.circular(8),
                        ),
                        child: const Icon(
                          Icons.more_horiz_rounded,
                          size: 18,
                          color: Colors.grey,
                        ),
                      ),
                      onSelected: (val) {
                        if (val == 'edit_order') {
                          showModalBottomSheet(
                            context: context,
                            isScrollControlled: true,
                            backgroundColor: Colors.transparent,
                            builder: (ctx) => FractionallySizedBox(
                              heightFactor: 0.94,
                              child: NewCustomerOrderSheet(orderToEdit: ord),
                            ),
                          );
                        } else if (val == 'deposit') {
                          _showEditDepositDialog(ord);
                        } else if (val == 'complaint') {
                          _showEscalateComplaintDialog(ord);
                        }
                      },
                      itemBuilder: (ctx) => [
                        if (ord.isWaitingProcurement)
                          const PopupMenuItem(
                            value: 'edit_order',
                            child: Row(
                              children: [
                                Icon(
                                  Icons.edit_note_rounded,
                                  color: Color(0xFF0284C7),
                                  size: 18,
                                ),
                                SizedBox(width: 8),
                                Text(
                                  'تعديل الأصناف والطلب ✏️',
                                  style: TextStyle(fontSize: 12),
                                ),
                              ],
                            ),
                          ),
                        const PopupMenuItem(
                          value: 'deposit',
                          child: Row(
                            children: [
                              Icon(
                                Icons.edit_note_rounded,
                                color: Colors.blue,
                                size: 18,
                              ),
                              SizedBox(width: 8),
                              Text(
                                'تعديل مبلغ العربون',
                                style: TextStyle(fontSize: 12),
                              ),
                            ],
                          ),
                        ),
                        const PopupMenuItem(
                          value: 'complaint',
                          child: Row(
                            children: [
                              Icon(
                                Icons.report_problem_rounded,
                                color: Colors.redAccent,
                                size: 18,
                              ),
                              SizedBox(width: 8),
                              Text(
                                'تصعيد شكوى للمالك والمشتريات',
                                style: TextStyle(fontSize: 12),
                              ),
                            ],
                          ),
                        ),
                      ],
                    ),
                  ],
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildEmptyState(bool isDark) {
    return Center(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(
            Icons.inventory_2_outlined,
            size: 48,
            color: isDark ? Colors.white30 : const Color(0xFFCBD5E1),
          ),
          const SizedBox(height: 12),
          Text(
            'لا توجد طلبات تطابق الفلتر المحدد حالياً',
            style: TextStyle(
              fontSize: 13,
              fontWeight: FontWeight.bold,
              color: isDark ? Colors.white60 : const Color(0xFF64748B),
            ),
          ),
        ],
      ),
    );
  }
}
