import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';
import 'package:url_launcher/url_launcher.dart';
import 'package:pharma_employee_app/core/services/thermal_bluetooth_print_service.dart';
import 'package:pharma_employee_app/presentation/providers/auth_provider.dart';
import 'package:pharma_employee_app/presentation/providers/outstock/outstock_workspace_provider.dart';
import 'package:pharma_employee_app/presentation/providers/outstock/pharmacy_orders_provider.dart';

class CustomerReturnsSection extends ConsumerStatefulWidget {
  const CustomerReturnsSection({super.key});

  @override
  ConsumerState<CustomerReturnsSection> createState() =>
      _CustomerReturnsSectionState();
}

class _CustomerReturnsSectionState
    extends ConsumerState<CustomerReturnsSection> {
  final _searchController = TextEditingController();
  String _statusFilter = 'all'; // 'all' | 'pending' | 'approved' | 'rejected'
  bool _isLoading = false;
  List<Map<String, dynamic>> _returns = [];

  @override
  void initState() {
    super.initState();
    _loadReturns();
  }

  @override
  void dispose() {
    _searchController.dispose();
    super.dispose();
  }

  Future<void> _loadReturns() async {
    setState(() => _isLoading = true);
    final user = ref.read(authProvider).user;
    final currentWs = ref.read(outstockWorkspaceProvider).currentWorkspace;
    final branchId =
        currentWs?.assignedBranchId ??
        user?.assignedOutstockBranchId ??
        user?.branchId;
    try {
      final repo = ref.read(outstockRepositoryProvider);
      final list = await repo.getOrderReturns(
        branchId: branchId,
        status: _statusFilter == 'all' ? null : _statusFilter,
        search: _searchController.text.trim(),
      );
      if (mounted) setState(() => _returns = list);
    } catch (_) {
    } finally {
      if (mounted) setState(() => _isLoading = false);
    }
  }

  String _formatDateTime(dynamic raw) {
    if (raw == null) return '';
    try {
      final dt = DateTime.parse(raw.toString()).toLocal();
      return DateFormat('yyyy/MM/dd hh:mm a').format(dt);
    } catch (_) {
      return raw.toString().substring(0, 16);
    }
  }

  void _sendCustomerWhatsApp(Map<String, dynamic> ret) async {
    final phone = ret['customer_phone']?.toString() ?? '';
    final cleanPhone = phone.replaceAll(RegExp(r'\D'), '');
    if (cleanPhone.isEmpty) return;
    final orderNum = ret['order_number'] ?? '---';
    final refund =
        ret['total_refund_amount'] ?? ret['down_payment_refund'] ?? '0';
    final msg = Uri.encodeComponent(
      'مرحباً بك عميلنا العزيز من صيدليات مداواة،\nبخصوص طلب المرتجع الخاص بطلبكم رقم (#$orderNum): تم قيد وتسوية المبلغ المسترد بقيمة ($refund ج.م).\nيسعدنا خدمتكم وتواصلكم معنا دائماً!',
    );
    final url = Uri.parse('https://wa.me/2$cleanPhone?text=$msg');
    if (await canLaunchUrl(url)) {
      await launchUrl(url, mode: LaunchMode.externalApplication);
    }
  }

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;

    final totalCount = _returns.length;
    final pendingCount = _returns
        .where(
          (r) =>
              r['status'] == 'pending' || r['status'] == 'pending_procurement',
        )
        .length;
    final approvedCount = _returns
        .where((r) => r['status'] == 'approved')
        .length;

    return Column(
      children: [
        Container(
          padding: const EdgeInsets.fromLTRB(16, 12, 16, 8),
          color: isDark ? const Color(0xFF1E293B) : Colors.white,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: [
                  Row(
                    children: [
                      Container(
                        padding: const EdgeInsets.all(7),
                        decoration: BoxDecoration(
                          color: Colors.redAccent.withValues(alpha: 0.12),
                          borderRadius: BorderRadius.circular(10),
                        ),
                        child: const Icon(
                          Icons.assignment_return_rounded,
                          color: Colors.redAccent,
                          size: 20,
                        ),
                      ),
                      const SizedBox(width: 8),
                      Text(
                        'مرتجعات طلبات العملاء ($totalCount حركة)',
                        style: const TextStyle(
                          fontSize: 13.5,
                          fontWeight: FontWeight.bold,
                        ),
                      ),
                    ],
                  ),
                  IconButton(
                    icon: const Icon(Icons.refresh_rounded, size: 20),
                    onPressed: _loadReturns,
                  ),
                ],
              ),
              const SizedBox(height: 8),

              // شريط المهلة القانونية
              Container(
                padding: const EdgeInsets.symmetric(
                  horizontal: 10,
                  vertical: 6,
                ),
                decoration: BoxDecoration(
                  color: Colors.amber.withValues(alpha: 0.1),
                  borderRadius: BorderRadius.circular(8),
                  border: Border.all(
                    color: Colors.amber.withValues(alpha: 0.3),
                  ),
                ),
                child: const Row(
                  children: [
                    Icon(
                      Icons.info_outline_rounded,
                      color: Colors.amber,
                      size: 16,
                    ),
                    SizedBox(width: 6),
                    Expanded(
                      child: Text(
                        'مهلة قبول المرتجع: 14 يوماً من تاريخ توفير الصنف أو استلامه بالفرع.',
                        style: TextStyle(
                          fontSize: 10.5,
                          fontWeight: FontWeight.bold,
                          color: Colors.brown,
                        ),
                      ),
                    ),
                  ],
                ),
              ),
              const SizedBox(height: 8),

              // حقل البحث
              TextField(
                controller: _searchController,
                decoration: InputDecoration(
                  hintText: 'بحث برقم الطلب، اسم الصنف، أو العميل...',
                  hintStyle: const TextStyle(fontSize: 11),
                  prefixIcon: const Icon(Icons.search_rounded, size: 18),
                  contentPadding: const EdgeInsets.symmetric(vertical: 6),
                  border: OutlineInputBorder(
                    borderRadius: BorderRadius.circular(10),
                  ),
                  filled: true,
                  fillColor: isDark
                      ? const Color(0xFF0F172A)
                      : const Color(0xFFF8FAFC),
                ),
                onChanged: (_) => _loadReturns(),
              ),
              const SizedBox(height: 8),

              SingleChildScrollView(
                scrollDirection: Axis.horizontal,
                child: Row(
                  children: [
                    _buildFilterChip('الكل ($totalCount)', 'all'),
                    const SizedBox(width: 6),
                    _buildFilterChip(
                      'قيد المراجعة ($pendingCount) ⏳',
                      'pending',
                    ),
                    const SizedBox(width: 6),
                    _buildFilterChip('معتمدة ($approvedCount) ✅', 'approved'),
                  ],
                ),
              ),
            ],
          ),
        ),

        Expanded(
          child: _isLoading
              ? const Center(child: CircularProgressIndicator())
              : _returns.isEmpty
              ? Center(
                  child: Column(
                    mainAxisAlignment: MainAxisAlignment.center,
                    children: [
                      Icon(
                        Icons.assignment_return_outlined,
                        size: 48,
                        color: Colors.grey.withValues(alpha: 0.3),
                      ),
                      const SizedBox(height: 8),
                      const Text(
                        'لا توجد حركات مرتجعات مسجلة حالياً',
                        style: TextStyle(fontSize: 12, color: Colors.grey),
                      ),
                    ],
                  ),
                )
              : RefreshIndicator(
                  onRefresh: _loadReturns,
                  child: ListView.separated(
                    padding: const EdgeInsets.all(12),
                    itemCount: _returns.length,
                    separatorBuilder: (_, _) => const SizedBox(height: 10),
                    itemBuilder: (context, index) {
                      final ret = _returns[index];
                      return _buildReturnCard(context, ret, isDark);
                    },
                  ),
                ),
        ),
      ],
    );
  }

  Widget _buildFilterChip(String label, String value) {
    final isSelected = _statusFilter == value;
    return ChoiceChip(
      label: Text(
        label,
        style: TextStyle(
          fontSize: 11,
          fontWeight: isSelected ? FontWeight.bold : FontWeight.normal,
        ),
      ),
      selected: isSelected,
      selectedColor: Colors.redAccent.withValues(alpha: 0.2),
      onSelected: (_) {
        setState(() => _statusFilter = value);
        _loadReturns();
      },
    );
  }

  Widget _buildReturnCard(
    BuildContext context,
    Map<String, dynamic> ret,
    bool isDark,
  ) {
    final status = ret['status']?.toString() ?? 'pending';
    final isApproved = status == 'approved';
    final isRejected = status == 'rejected';

    final orderNumber = ret['order_number'] ?? ret['orderNumber'] ?? '---';
    final customerName = ret['customer_name'] ?? 'عميل صيدلية';
    final customerPhone = ret['customer_phone'] ?? '';
    final reason =
        ret['general_return_reason'] ?? ret['reason'] ?? 'بدون سبب مدون';
    final refundAmount =
        ret['total_refund_amount'] ??
        ret['down_payment_refund'] ??
        ret['refund_amount'] ??
        '0.00';
    final pharmacistName =
        ret['created_by_name'] ?? ret['pharmacist_name'] ?? 'صيدلي الفرع';
    final employeeCode = ret['created_by_code'] ?? ret['employee_code'] ?? '00';

    final rawItems = ret['items'];
    List<dynamic> itemsList = [];
    if (rawItems is List) {
      itemsList = rawItems;
    }

    final hasProcurementReply =
        ret['procurement_replied_at'] != null ||
        isApproved ||
        (ret['procurement_rejection_reason'] != null &&
            ret['procurement_rejection_reason'].toString().isNotEmpty);

    return Container(
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: isDark ? const Color(0xFF1E293B) : Colors.white,
        borderRadius: BorderRadius.circular(16),
        border: Border.all(
          color: isApproved
              ? Colors.green.withValues(alpha: 0.35)
              : (isRejected
                    ? Colors.red.withValues(alpha: 0.35)
                    : (isDark ? Colors.white12 : const Color(0xFFE2E8F0))),
        ),
        boxShadow: [
          BoxShadow(
            color: Colors.black.withValues(alpha: 0.04),
            blurRadius: 6,
            offset: const Offset(0, 2),
          ),
        ],
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          // Header: رقم الطلب والحالة
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Row(
                children: [
                  Container(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 8,
                      vertical: 3,
                    ),
                    decoration: BoxDecoration(
                      color: const Color(0xFF0284C7).withValues(alpha: 0.12),
                      borderRadius: BorderRadius.circular(6),
                    ),
                    child: Text(
                      'طلب #$orderNumber',
                      style: const TextStyle(
                        fontWeight: FontWeight.bold,
                        fontSize: 12,
                        color: Color(0xFF0284C7),
                      ),
                    ),
                  ),
                  const SizedBox(width: 6),
                  Container(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 6,
                      vertical: 2,
                    ),
                    decoration: BoxDecoration(
                      color: Colors.red.withValues(alpha: 0.1),
                      borderRadius: BorderRadius.circular(6),
                    ),
                    child: const Text(
                      'مرتجع عميل',
                      style: TextStyle(
                        fontSize: 10,
                        fontWeight: FontWeight.bold,
                        color: Colors.red,
                      ),
                    ),
                  ),
                ],
              ),
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                decoration: BoxDecoration(
                  color:
                      (isApproved
                              ? Colors.green
                              : (isRejected ? Colors.red : Colors.orange))
                          .withValues(alpha: 0.12),
                  borderRadius: BorderRadius.circular(6),
                ),
                child: Text(
                  isApproved
                      ? 'معتمد وتسوية مالية بالفرع ✅'
                      : (isRejected ? 'مرفوض ❌' : 'قيد مراجعة المشتريات ⏳'),
                  style: TextStyle(
                    fontSize: 10.5,
                    fontWeight: FontWeight.bold,
                    color: isApproved
                        ? Colors.green
                        : (isRejected ? Colors.red : Colors.orange),
                  ),
                ),
              ),
            ],
          ),
          const SizedBox(height: 8),

          // العميل والموثق
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Text(
                'العميل: $customerName ${customerPhone.isNotEmpty ? "($customerPhone)" : ""}',
                style: const TextStyle(
                  fontSize: 11.5,
                  fontWeight: FontWeight.bold,
                  color: Color(0xFF334155),
                ),
              ),
              Text(
                'الموثق: $pharmacistName ($employeeCode)',
                style: const TextStyle(fontSize: 10.5, color: Colors.grey),
              ),
            ],
          ),
          const SizedBox(height: 4),

          // سبب الإرجاع والمبلغ
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Expanded(
                child: Text(
                  'سبب الإرجاع: $reason',
                  style: const TextStyle(
                    fontSize: 11.5,
                    color: Colors.blueGrey,
                  ),
                ),
              ),
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                decoration: BoxDecoration(
                  color: Colors.green.withValues(alpha: 0.1),
                  borderRadius: BorderRadius.circular(6),
                ),
                child: Text(
                  'قيمة الرد: $refundAmount ج.م',
                  style: const TextStyle(
                    fontSize: 11,
                    fontWeight: FontWeight.bold,
                    color: Colors.green,
                  ),
                ),
              ),
            ],
          ),

          // قائمة الأصناف المرتجعة
          if (itemsList.isNotEmpty) ...[
            const SizedBox(height: 8),
            Container(
              padding: const EdgeInsets.all(8),
              decoration: BoxDecoration(
                color: isDark
                    ? const Color(0xFF0F172A)
                    : const Color(0xFFF8FAFC),
                borderRadius: BorderRadius.circular(8),
                border: Border.all(color: Colors.grey.withValues(alpha: 0.2)),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const Text(
                    'الأصناف المرتجعة:',
                    style: TextStyle(
                      fontSize: 10.5,
                      fontWeight: FontWeight.bold,
                      color: Colors.grey,
                    ),
                  ),
                  const SizedBox(height: 4),
                  ...itemsList.map(
                    (itm) => Padding(
                      padding: const EdgeInsets.symmetric(vertical: 1.5),
                      child: Row(
                        children: [
                          const Text('💊', style: TextStyle(fontSize: 11)),
                          const SizedBox(width: 4),
                          Expanded(
                            child: Text(
                              '${itm['medicationName'] ?? itm['medication_name']} (${itm['quantity']} علبة)',
                              style: const TextStyle(
                                fontSize: 11,
                                fontWeight: FontWeight.bold,
                              ),
                            ),
                          ),
                          if (itm['unitPrice'] != null)
                            Text(
                              '${itm['unitPrice']} ج.م',
                              style: const TextStyle(
                                fontSize: 10.5,
                                color: Colors.blueGrey,
                              ),
                            ),
                        ],
                      ),
                    ),
                  ),
                ],
              ),
            ),
          ],

          // رد وملاحظات إدارة المشتريات
          if (hasProcurementReply) ...[
            const SizedBox(height: 8),
            Container(
              padding: const EdgeInsets.all(8),
              decoration: BoxDecoration(
                color: (isApproved ? Colors.green : Colors.blue).withValues(
                  alpha: 0.08,
                ),
                borderRadius: BorderRadius.circular(8),
                border: Border.all(
                  color: (isApproved ? Colors.green : Colors.blue).withValues(
                    alpha: 0.25,
                  ),
                ),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                    children: [
                      Text(
                        'رد وتسوية المشتريات (${ret['procurement_replied_by'] ?? "إدارة المشتريات"}):',
                        style: TextStyle(
                          fontSize: 10.5,
                          fontWeight: FontWeight.bold,
                          color: isApproved ? Colors.green : Colors.blue,
                        ),
                      ),
                      if (ret['procurement_replied_at'] != null)
                        Text(
                          _formatDateTime(ret['procurement_replied_at']),
                          style: const TextStyle(
                            fontSize: 9.5,
                            color: Colors.grey,
                          ),
                        ),
                    ],
                  ),
                  const SizedBox(height: 3),
                  Text(
                    ret['procurement_rejection_reason'] ??
                        (isApproved
                            ? 'تمت الموافقة واعتماد تسوية المرتجع ورد المبلغ لحساب العميل/المحفظة بالفرع'
                            : 'قيد المراجعة والمطابقة'),
                    style: const TextStyle(
                      fontSize: 11,
                      fontWeight: FontWeight.w500,
                      color: Color(0xFF0F172A),
                    ),
                  ),
                ],
              ),
            ),
          ],

          const Divider(height: 16),

          // توقيت الإرسال وأزرار الإجراء
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Text(
                'تاريخ الطلب: ${_formatDateTime(ret['created_at'])}',
                style: const TextStyle(fontSize: 10, color: Colors.grey),
              ),
              Row(
                children: [
                  OutlinedButton.icon(
                    onPressed: () {
                      final user = ref.read(authProvider).user;
                      ThermalBluetoothPrintService.instance.printInquiryReceipt(
                        branchName: user?.branchName ?? 'صيدليات مداواة',
                        pharmacistName: pharmacistName,
                        customerName: customerName,
                        customerPhone: customerPhone,
                        medicationName: 'مرتجع طلب #$orderNumber ($reason)',
                        depositAmount:
                            double.tryParse(refundAmount.toString()) ?? 0.0,
                      );
                    },
                    style: OutlinedButton.styleFrom(
                      foregroundColor: Colors.blueGrey,
                      side: const BorderSide(color: Colors.blueGrey),
                      padding: const EdgeInsets.symmetric(
                        horizontal: 8,
                        vertical: 4,
                      ),
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(8),
                      ),
                    ),
                    icon: const Icon(Icons.print_rounded, size: 14),
                    label: const Text(
                      'طباعة إيصال مرتجع 🖨️',
                      style: TextStyle(fontSize: 10.5),
                    ),
                  ),
                  if (customerPhone.isNotEmpty) ...[
                    const SizedBox(width: 6),
                    ElevatedButton.icon(
                      onPressed: () => _sendCustomerWhatsApp(ret),
                      style: ElevatedButton.styleFrom(
                        backgroundColor: const Color(0xFF25D366),
                        foregroundColor: Colors.white,
                        padding: const EdgeInsets.symmetric(
                          horizontal: 8,
                          vertical: 4,
                        ),
                        shape: RoundedRectangleBorder(
                          borderRadius: BorderRadius.circular(8),
                        ),
                      ),
                      icon: const Icon(Icons.chat_rounded, size: 14),
                      label: const Text(
                        'واتساب 📱',
                        style: TextStyle(
                          fontSize: 10.5,
                          fontWeight: FontWeight.bold,
                        ),
                      ),
                    ),
                  ],
                ],
              ),
            ],
          ),
        ],
      ),
    );
  }
}
