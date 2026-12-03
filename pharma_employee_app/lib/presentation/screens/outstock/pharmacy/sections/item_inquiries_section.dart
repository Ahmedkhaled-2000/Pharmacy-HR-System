import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';
import 'package:url_launcher/url_launcher.dart';
import 'package:pharma_employee_app/core/constants/app_colors.dart';
import 'package:pharma_employee_app/core/services/app_haptic_service.dart';
import 'package:pharma_employee_app/core/services/delivery_zones_service.dart';
import 'package:pharma_employee_app/core/services/thermal_bluetooth_print_service.dart';
import 'package:pharma_employee_app/presentation/widgets/section_error_boundary.dart';
import 'package:pharma_employee_app/data/models/outstock/outstock_medication_model.dart';
import 'package:pharma_employee_app/presentation/providers/auth_provider.dart';
import 'package:pharma_employee_app/presentation/providers/outstock/outstock_workspace_provider.dart';
import 'package:pharma_employee_app/presentation/providers/outstock/pharmacy_orders_provider.dart';
import 'package:pharma_employee_app/presentation/widgets/dialogs/employee_code_auth_sheet.dart';

import '../new_customer_order_sheet.dart';

class ItemInquiriesSection extends ConsumerStatefulWidget {
  const ItemInquiriesSection({super.key});

  @override
  ConsumerState<ItemInquiriesSection> createState() =>
      _ItemInquiriesSectionState();
}

class _ItemInquiriesSectionState extends ConsumerState<ItemInquiriesSection> {
  final _searchController = TextEditingController();
  String _activeTab = 'all'; // 'all' | 'inquiry' | 'correction' | 'new_item'
  final String _statusFilter = 'all'; // 'all' | 'pending' | 'replied'
  bool _isLoading = false;
  List<Map<String, dynamic>> _inquiries = [];

  @override
  void initState() {
    super.initState();
    _loadInquiries();
  }

  @override
  void dispose() {
    _searchController.dispose();
    super.dispose();
  }

  Future<void> _loadInquiries() async {
    setState(() => _isLoading = true);
    final user = ref.read(authProvider).user;
    final currentWs = ref.read(outstockWorkspaceProvider).currentWorkspace;
    final branchId =
        currentWs?.assignedBranchId ??
        user?.assignedOutstockBranchId ??
        user?.branchId;
    try {
      final repo = ref.read(outstockRepositoryProvider);
      final list = await repo.getMedicationRequests(
        branchId: branchId,
        requestType: _activeTab == 'all' ? null : _activeTab,
      );
      if (mounted) setState(() => _inquiries = list);
    } catch (_) {
    } finally {
      if (mounted) setState(() => _isLoading = false);
    }
  }

  void _openNewInquirySheet() {
    showModalBottomSheet(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.transparent,
      builder: (_) => FractionallySizedBox(
        heightFactor: 0.94,
        child: NewInquirySheet(onSuccess: () => _loadInquiries()),
      ),
    );
  }

  String _formatDateTime(dynamic raw) {
    if (raw == null) return '';
    try {
      final dt = DateTime.parse(raw.toString()).toLocal();
      return DateFormat('yyyy/MM/dd hh:mm a').format(dt);
    } catch (_) {
      final str = raw.toString();
      return str.length >= 16 ? str.substring(0, 16) : str;
    }
  }

  Map<String, dynamic> _buildPrefilledOrderData(Map<String, dynamic> item) {
    final medName =
        item['medication_name']?.toString() ??
        item['medicationName']?.toString() ??
        'صنف غير مسمى';
    final custName =
        item['customer_name']?.toString() ??
        item['customerName']?.toString() ??
        '';
    final custPhone =
        item['customer_phone']?.toString() ??
        item['customerPhone']?.toString() ??
        '';
    final custAddress =
        item['customer_address']?.toString() ??
        item['customerAddress']?.toString() ??
        '';
    final custZone =
        item['customer_zone']?.toString() ??
        item['customerZone']?.toString() ??
        '';

    final procReply =
        item['procurement_reply'] ??
        item['procurementReply'] ??
        item['admin_reply'];
    String replyText = '';
    String? approvedPriceStr;
    if (procReply is Map) {
      replyText =
          procReply['notes']?.toString() ??
          procReply['responseNotes']?.toString() ??
          procReply['message']?.toString() ??
          '';
      if (procReply['approvedPrice'] != null) {
        approvedPriceStr = procReply['approvedPrice'].toString();
      } else if (procReply['price'] != null) {
        approvedPriceStr = procReply['price'].toString();
      }
    } else if (procReply is String && procReply.trim().isNotEmpty) {
      replyText = procReply.trim();
    }

    final price =
        approvedPriceStr ??
        item['public_price']?.toString() ??
        item['publicPrice']?.toString() ??
        item['expected_price']?.toString() ??
        '';

    final isReplied = item['status'] == 'replied';
    final noteSuffix = replyText.isNotEmpty
        ? 'بناءً على إفادة المشتريات: $replyText'
        : (isReplied
              ? 'طلب من مركز الاستعلامات معتمد السعر'
              : 'طلب من مركز الاستعلامات (#${item['id']?.toString().substring(0, 8) ?? ""})');

    return {
      'phone': custPhone,
      'name': custName,
      'address': custAddress,
      'zone': custZone,
      'medicationName': medName,
      'quantity': item['quantity'] ?? 1,
      'price': price,
      'category':
          item['category_scope']?.toString() ??
          item['category']?.toString() ??
          'medication',
      'deposit': item['deposit_amount'] ?? 0.0,
      'notes': noteSuffix,
    };
  }

  /// نافذة تفاصيل الاستعلام أو الرد المعتمد مع الإجراءات التفاعلية (Bottom Sheet آمنة مانعة للانهيار)
  void _showInquiryDetailsSheet(Map<String, dynamic> item) {
    AppHapticService.lightImpact();
    final isReplied = item['status'] == 'replied';
    final medName =
        item['medication_name']?.toString() ??
        item['medicationName']?.toString() ??
        'صنف غير مسمى';
    final custName =
        item['customer_name']?.toString() ??
        item['customerName']?.toString() ??
        '';
    final custPhone =
        item['customer_phone']?.toString() ??
        item['customerPhone']?.toString() ??
        '';
    final custAddress =
        item['customer_address']?.toString() ??
        item['customerAddress']?.toString() ??
        '';

    final procReply =
        item['procurement_reply'] ??
        item['procurementReply'] ??
        item['admin_reply'];
    String replyText = '';
    String? approvedPriceStr;
    if (procReply is Map) {
      replyText =
          procReply['notes']?.toString() ??
          procReply['responseNotes']?.toString() ??
          procReply['message']?.toString() ??
          '';
      if (procReply['approvedPrice'] != null) {
        approvedPriceStr = procReply['approvedPrice'].toString();
      } else if (procReply['price'] != null) {
        approvedPriceStr = procReply['price'].toString();
      }
    } else if (procReply is String && procReply.trim().isNotEmpty) {
      replyText = procReply.trim();
    }
    if (replyText.isEmpty) {
      replyText = isReplied
          ? 'تم تدقيق الطلب واحتسابه من إدارة المشتريات'
          : 'الطلب قيد المراجعة والمتابعة في إدارة المشتريات المركزية ⏳';
    }

    final price =
        approvedPriceStr ??
        item['public_price']?.toString() ??
        item['publicPrice']?.toString() ??
        item['expected_price']?.toString() ??
        '';

    final responderName =
        item['replied_by_name']?.toString() ??
        item['repliedByName']?.toString() ??
        item['replied_by']?.toString() ??
        'إدارة المشتريات';
    final reqType =
        item['request_type']?.toString() ??
        item['requestType']?.toString() ??
        'inquiry';
    final user = ref.read(authProvider).user;
    final isDark = Theme.of(context).brightness == Brightness.dark;

    showModalBottomSheet(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.transparent,
      builder: (sheetCtx) => Container(
        padding: const EdgeInsets.fromLTRB(20, 12, 20, 24),
        decoration: BoxDecoration(
          color: isDark ? const Color(0xFF1E293B) : Colors.white,
          borderRadius: const BorderRadius.vertical(top: Radius.circular(24)),
          boxShadow: [
            BoxShadow(
              color: Colors.black.withValues(alpha: 0.15),
              blurRadius: 20,
              offset: const Offset(0, -4),
            ),
          ],
        ),
        child: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              // Drag Handle
              Center(
                child: Container(
                  width: 40,
                  height: 4,
                  decoration: BoxDecoration(
                    color: Colors.grey.withValues(alpha: 0.3),
                    borderRadius: BorderRadius.circular(2),
                  ),
                ),
              ),
              const SizedBox(height: 14),

              // الهيدر وشارة الحالة
              Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: [
                  Expanded(
                    child: Row(
                      children: [
                        Container(
                          padding: const EdgeInsets.all(7),
                          decoration: BoxDecoration(
                            color: isReplied
                                ? Colors.green.withValues(alpha: 0.12)
                                : const Color(0xFF0284C7)
                                      .withValues(alpha: 0.12),
                            borderRadius: BorderRadius.circular(10),
                          ),
                          child: Icon(
                            isReplied
                                ? Icons.verified_rounded
                                : Icons.help_outline_rounded,
                            color: isReplied
                                ? Colors.green
                                : const Color(0xFF0284C7),
                            size: 20,
                          ),
                        ),
                        const SizedBox(width: 10),
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(
                                isReplied
                                    ? 'رد وقرار المشتريات المعتمد'
                                    : 'تفاصيل استعلام الصنف',
                                style: const TextStyle(
                                  fontSize: 14.5,
                                  fontWeight: FontWeight.bold,
                                ),
                              ),
                              Text(
                                medName,
                                style: TextStyle(
                                  fontSize: 12,
                                  color: isDark
                                      ? Colors.white70
                                      : Colors.grey.shade700,
                                  fontWeight: FontWeight.w600,
                                ),
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                              ),
                            ],
                          ),
                        ),
                      ],
                    ),
                  ),
                  Container(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 10,
                      vertical: 4,
                    ),
                    decoration: BoxDecoration(
                      color: (isReplied ? Colors.green : Colors.amber)
                          .withValues(alpha: 0.12),
                      borderRadius: BorderRadius.circular(8),
                      border: Border.all(
                        color: (isReplied ? Colors.green : Colors.amber)
                            .withValues(alpha: 0.3),
                      ),
                    ),
                    child: Text(
                      isReplied ? 'تم الرد بنجاح 🟢' : 'بانتظار الرد ⏳',
                      style: TextStyle(
                        fontSize: 11,
                        fontWeight: FontWeight.bold,
                        color: isReplied ? Colors.green : Colors.amber.shade800,
                      ),
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 16),

              // بطاقة القرار والرد أو المتابعة
              Container(
                width: double.infinity,
                padding: const EdgeInsets.all(14),
                decoration: BoxDecoration(
                  color: (isReplied ? Colors.green : Colors.blue).withValues(
                    alpha: 0.08,
                  ),
                  borderRadius: BorderRadius.circular(14),
                  border: Border.all(
                    color: (isReplied ? Colors.green : Colors.blue).withValues(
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
                          isReplied
                              ? 'إفادة إدارة المشتريات المعتمدة ✅'
                              : 'حالة المتابعة لدى المشتريات ⏱️',
                          style: TextStyle(
                            fontSize: 12.5,
                            fontWeight: FontWeight.bold,
                            color: isReplied
                                ? Colors.green.shade700
                                : const Color(0xFF0284C7),
                          ),
                        ),
                        if (price.isNotEmpty)
                          Container(
                            padding: const EdgeInsets.symmetric(
                              horizontal: 8,
                              vertical: 2,
                            ),
                            decoration: BoxDecoration(
                              color: Colors.green.withValues(alpha: 0.15),
                              borderRadius: BorderRadius.circular(6),
                            ),
                            child: Text(
                              '$price ج.م',
                              style: const TextStyle(
                                fontSize: 13,
                                fontWeight: FontWeight.bold,
                                color: Colors.green,
                              ),
                            ),
                          ),
                      ],
                    ),
                    const SizedBox(height: 8),
                    Text(
                      replyText,
                      style: TextStyle(
                        fontSize: 12.5,
                        fontWeight: FontWeight.w600,
                        color: isDark ? Colors.white : const Color(0xFF0F172A),
                        height: 1.4,
                      ),
                    ),
                    const SizedBox(height: 8),
                    Text(
                      'المسؤول: $responderName (${_formatDateTime(item['replied_at'] ?? item['updated_at'] ?? item['created_at'])})',
                      style: const TextStyle(
                        fontSize: 10.5,
                        color: Colors.grey,
                      ),
                    ),
                  ],
                ),
              ),
              const SizedBox(height: 14),

              // بيانات العميل والتفاصيل
              Container(
                padding: const EdgeInsets.all(12),
                decoration: BoxDecoration(
                  color: isDark
                      ? const Color(0xFF0F172A)
                      : const Color(0xFFF8FAFC),
                  borderRadius: BorderRadius.circular(12),
                  border: Border.all(
                    color: isDark ? Colors.white12 : const Color(0xFFE2E8F0),
                  ),
                ),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    if (custName.isNotEmpty || custPhone.isNotEmpty) ...[
                      Row(
                        children: [
                          const Icon(
                            Icons.person_rounded,
                            size: 15,
                            color: Color(0xFF0284C7),
                          ),
                          const SizedBox(width: 6),
                          Expanded(
                            child: Text(
                              'العميل: $custName ${custPhone.isNotEmpty ? "($custPhone)" : ""}',
                              style: const TextStyle(
                                fontSize: 12,
                                fontWeight: FontWeight.bold,
                                color: Color(0xFF0284C7),
                              ),
                            ),
                          ),
                        ],
                      ),
                      if (custAddress.isNotEmpty) ...[
                        const SizedBox(height: 4),
                        Row(
                          children: [
                            const Icon(
                              Icons.location_on_outlined,
                              size: 14,
                              color: Colors.grey,
                            ),
                            const SizedBox(width: 6),
                            Expanded(
                              child: Text(
                                custAddress,
                                style: const TextStyle(
                                  fontSize: 11,
                                  color: Colors.grey,
                                ),
                              ),
                            ),
                          ],
                        ),
                      ],
                      const Divider(height: 14),
                    ],

                    Row(
                      mainAxisAlignment: MainAxisAlignment.spaceBetween,
                      children: [
                        Text(
                          'نوع المعاملة: ${reqType == "correction" ? "طلب تصحيح صنف" : (reqType == "new_item" ? "اعتماد صنف جديد" : "استعلام سعر وتوفر")}',
                          style: const TextStyle(
                            fontSize: 11,
                            color: Colors.blueGrey,
                            fontWeight: FontWeight.w600,
                          ),
                        ),
                        if (item['created_at'] != null)
                          Text(
                            _formatDateTime(item['created_at']),
                            style: const TextStyle(
                              fontSize: 10.5,
                              color: Colors.grey,
                            ),
                          ),
                      ],
                    ),

                    if (item['notes'] != null &&
                        item['notes'].toString().trim().isNotEmpty) ...[
                      const SizedBox(height: 6),
                      Text(
                        'ملاحظات الصيدلي: ${item['notes']}',
                        style: const TextStyle(
                          fontSize: 11.5,
                          color: Colors.blueGrey,
                          height: 1.3,
                        ),
                      ),
                    ],
                  ],
                ),
              ),
              const SizedBox(height: 18),

              // حزمة الأزرار التفاعلية الآمنة (Full-Width Responsive Buttons)
              Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  // 1. إنشاء طلب العميل الفوري
                  ElevatedButton.icon(
                    onPressed: () {
                      AppHapticService.mediumImpact();
                      Navigator.pop(sheetCtx);
                      showModalBottomSheet(
                        context: context,
                        isScrollControlled: true,
                        backgroundColor: Colors.transparent,
                        builder: (bottomCtx) => FractionallySizedBox(
                          heightFactor: 0.94,
                          child: NewCustomerOrderSheet(
                            prefilledData: _buildPrefilledOrderData(item),
                          ),
                        ),
                      );
                    },
                    style: ElevatedButton.styleFrom(
                      backgroundColor: const Color(0xFF16A34A),
                      foregroundColor: Colors.white,
                      padding: const EdgeInsets.symmetric(vertical: 12),
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(12),
                      ),
                    ),
                    icon: const Icon(Icons.shopping_bag_rounded, size: 18),
                    label: const Text(
                      'إنشاء طلب العميل الفوري بالصنف 🛍️',
                      style: TextStyle(
                        fontSize: 13,
                        fontWeight: FontWeight.bold,
                      ),
                    ),
                  ),
                  const SizedBox(height: 8),

                  Row(
                    children: [
                      // 2. نسخ الرد
                      Expanded(
                        child: OutlinedButton.icon(
                          onPressed: () {
                            AppHapticService.lightImpact();
                            final textToCopy =
                                'صنف: $medName\nحالة الطلب: ${isReplied ? "معتمد" : "قيد المتابعة"}\nإفادة المشتريات: $replyText\nالسعر: ${price.isNotEmpty ? "$price ج.م" : "غير محدد"}';
                            Clipboard.setData(ClipboardData(text: textToCopy));
                            ScaffoldMessenger.of(context).showSnackBar(
                              const SnackBar(
                                content: Text(
                                  '📋 تم نسخ بيانات الاستعلام بنجاح',
                                ),
                                duration: Duration(seconds: 2),
                              ),
                            );
                          },
                          icon: const Icon(Icons.copy_rounded, size: 16),
                          label: const Text(
                            'نسخ البيانات',
                            style: TextStyle(fontSize: 11.5),
                          ),
                          style: OutlinedButton.styleFrom(
                            padding: const EdgeInsets.symmetric(vertical: 10),
                            shape: RoundedRectangleBorder(
                              borderRadius: BorderRadius.circular(10),
                            ),
                          ),
                        ),
                      ),
                      const SizedBox(width: 8),

                      // 3. طباعة إيصال إن وجد
                      if (isReplied) ...[
                        Expanded(
                          child: OutlinedButton.icon(
                            onPressed: () {
                              AppHapticService.lightImpact();
                              ThermalBluetoothPrintService.instance
                                  .printInquiryReceipt(
                                    branchName:
                                        user?.branchName ?? 'صيدليات مداواة',
                                    pharmacistName: user?.name ?? 'صيدلي الفرع',
                                    customerName: custName.isNotEmpty
                                        ? custName
                                        : 'عميل الصيدلية',
                                    customerPhone: custPhone,
                                    medicationName: '$medName - $replyText',
                                    depositAmount:
                                        double.tryParse(
                                          item['deposit_amount']?.toString() ??
                                              '0',
                                        ) ??
                                        0.0,
                                  );
                            },
                            icon: const Icon(Icons.print_rounded, size: 16),
                            label: const Text(
                              'طباعة إيصال 🖨️',
                              style: TextStyle(fontSize: 11.5),
                            ),
                            style: OutlinedButton.styleFrom(
                              padding: const EdgeInsets.symmetric(vertical: 10),
                              shape: RoundedRectangleBorder(
                                borderRadius: BorderRadius.circular(10),
                              ),
                            ),
                          ),
                        ),
                        const SizedBox(width: 8),
                      ],

                      // 4. واتساب العميل إن وجد هاتف
                      if (custPhone.isNotEmpty)
                        Expanded(
                          child: ElevatedButton.icon(
                            onPressed: () {
                              AppHapticService.lightImpact();
                              _sendCustomerWhatsApp(item);
                            },
                            style: ElevatedButton.styleFrom(
                              backgroundColor: const Color(0xFF25D366),
                              foregroundColor: Colors.white,
                              padding: const EdgeInsets.symmetric(vertical: 10),
                              shape: RoundedRectangleBorder(
                                borderRadius: BorderRadius.circular(10),
                              ),
                            ),
                            icon: const Icon(Icons.chat_rounded, size: 16),
                            label: const Text(
                              'واتساب 📱',
                              style: TextStyle(
                                fontSize: 11.5,
                                fontWeight: FontWeight.bold,
                              ),
                            ),
                          ),
                        ),
                    ],
                  ),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }

  void _sendCustomerWhatsApp(Map<String, dynamic> item) async {
    final phone = item['customer_phone'] ?? item['customerPhone'] ?? '';
    final medName = item['medication_name'] ?? item['medicationName'] ?? '';
    final cleanPhone = phone.toString().replaceAll(RegExp(r'\D'), '');
    final price =
        item['public_price'] ??
        item['publicPrice'] ??
        item['expected_price'] ??
        '';
    final reply =
        item['procurement_reply'] ??
        item['procurementReply'] ??
        item['admin_reply'] ??
        '';
    final user = ref.read(authProvider).user;
    final branchTitle = user?.branchName ?? 'صيدليات مداواة';

    final msg = Uri.encodeComponent(
      'مرحباً بك عميلنا العزيز من $branchTitle،\nبخصوص استفساركم عن صنف ($medName):\nتمت الإفادة من إدارة المشتريات: $reply${price != '' ? "، السعر المعتمد: $price ج.م" : ""}.\nيسعدنا خدمتكم وتوفير احتياجاتكم دائماً!',
    );
    final url = Uri.parse('https://wa.me/2$cleanPhone?text=$msg');
    if (await canLaunchUrl(url)) {
      await launchUrl(url, mode: LaunchMode.externalApplication);
    }
  }

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;

    final filtered = _inquiries.where((req) {
      if (_statusFilter == 'pending' && req['status'] != 'pending') {
        return false;
      }
      if (_statusFilter == 'replied' && req['status'] != 'replied') {
        return false;
      }

      if (_searchController.text.trim().isNotEmpty) {
        final q = _searchController.text.trim().toLowerCase();
        final name = (req['medication_name'] ?? req['medicationName'] ?? '')
            .toString()
            .toLowerCase();
        final cust = (req['customer_name'] ?? req['customerName'] ?? '')
            .toString()
            .toLowerCase();
        if (!name.contains(q) && !cust.contains(q)) return false;
      }
      return true;
    }).toList();

    return Column(
      children: [
        // الهيدر والأزرار العلوية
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
                          color: const Color(0xFF8B5CF6)
                              .withValues(alpha: 0.12),
                          borderRadius: BorderRadius.circular(10),
                        ),
                        child: const Icon(
                          Icons.help_center_rounded,
                          color: Color(0xFF8B5CF6),
                          size: 20,
                        ),
                      ),
                      const SizedBox(width: 8),
                      const Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            'مركز الاستعلامات وتصحيح الأصناف',
                            style: TextStyle(
                              fontSize: 13.5,
                              fontWeight: FontWeight.bold,
                            ),
                          ),
                          Text(
                            'قناة تواصل فورية مع إدارة المشتريات',
                            style: TextStyle(fontSize: 10, color: Colors.grey),
                          ),
                        ],
                      ),
                    ],
                  ),
                  Row(
                    children: [
                      IconButton(
                        icon: const Icon(Icons.refresh_rounded, size: 20),
                        onPressed: _loadInquiries,
                      ),
                      IconButton(
                        tooltip: 'تحديث البيانات 🔄',
                        icon: const Icon(Icons.refresh_rounded, size: 20),
                        onPressed: _loadInquiries,
                      ),
                      const SizedBox(width: 4),
                      ElevatedButton.icon(
                        onPressed: _openNewInquirySheet,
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
                        icon: const Icon(Icons.add_rounded, size: 16),
                        label: const Text(
                          '+ إرسال استفسار',
                          style: TextStyle(
                            fontSize: 11.5,
                            fontWeight: FontWeight.bold,
                          ),
                        ),
                      ),
                    ],
                  ),
                ],
              ),
              const SizedBox(height: 10),

              // التبويبات الفرعية
              SingleChildScrollView(
                scrollDirection: Axis.horizontal,
                child: Row(
                  children: [
                    _buildSubTabChip('كافة المعاملات', 'all'),
                    const SizedBox(width: 6),
                    _buildSubTabChip('استعلامات الأسعار والتوفر 🔍', 'inquiry'),
                    const SizedBox(width: 6),
                    _buildSubTabChip('طلبات تصحيح بيانات صنف 📝', 'correction'),
                    const SizedBox(width: 6),
                    _buildSubTabChip('طلبات اعتماد صنف جديد 🌟', 'new_item'),
                  ],
                ),
              ),
              const SizedBox(height: 8),

              // حقل البحث
              TextField(
                controller: _searchController,
                decoration: InputDecoration(
                  hintText: 'ابحث باسم الصنف، العميل، أو الصيدلي المسؤول...',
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
                onChanged: (_) => setState(() {}),
              ),
            ],
          ),
        ),

        // قائمة الاستعلامات
        Expanded(
          child: _isLoading
              ? const Center(child: CircularProgressIndicator())
              : filtered.isEmpty
              ? Center(
                  child: Column(
                    mainAxisAlignment: MainAxisAlignment.center,
                    children: [
                      Icon(
                        Icons.help_outline_rounded,
                        size: 48,
                        color: Colors.grey.withValues(alpha: 0.3),
                      ),
                      const SizedBox(height: 10),
                      const Text(
                        'لا توجد استعلامات أو طلبات تصحيح حالياً',
                        style: TextStyle(fontSize: 12.5, color: Colors.grey),
                      ),
                      const SizedBox(height: 12),
                      OutlinedButton.icon(
                        onPressed: _openNewInquirySheet,
                        icon: const Icon(Icons.add_rounded, size: 16),
                        label: const Text('تسجيل استعلام جديد الآن'),
                      ),
                    ],
                  ),
                )
              : RefreshIndicator(
                  onRefresh: _loadInquiries,
                  child: ListView.separated(
                    padding: const EdgeInsets.all(12),
                    itemCount: filtered.length,
                    separatorBuilder: (_, _) => const SizedBox(height: 8),
                    itemBuilder: (context, index) {
                      final item = filtered[index];
                      return SectionErrorBoundary(
                        sectionName: 'بطاقة الاستعلام',
                        child: _buildInquiryCard(context, item, isDark),
                      );
                    },
                  ),
                ),
        ),
      ],
    );
  }

  Widget _buildSubTabChip(String label, String value) {
    final isSelected = _activeTab == value;
    return ChoiceChip(
      label: Text(
        label,
        style: TextStyle(
          fontSize: 11,
          fontWeight: isSelected ? FontWeight.bold : FontWeight.normal,
        ),
      ),
      selected: isSelected,
      selectedColor: const Color(0xFF8B5CF6).withValues(alpha: 0.2),
      onSelected: (_) {
        setState(() => _activeTab = value);
        _loadInquiries();
      },
    );
  }

  Widget _buildInquiryCard(
    BuildContext context,
    Map<String, dynamic> item,
    bool isDark,
  ) {
    final isReplied = item['status'] == 'replied';
    final medName =
        item['medication_name'] ?? item['medicationName'] ?? 'صنف غير مسمى';
    final custName = item['customer_name'] ?? item['customerName'];
    final custPhone = item['customer_phone'] ?? item['customerPhone'];
    final reqType = item['request_type'] ?? item['requestType'] ?? 'inquiry';

    return Container(
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: isDark ? const Color(0xFF1E293B) : Colors.white,
        borderRadius: BorderRadius.circular(14),
        border: Border.all(
          color: isReplied
              ? Colors.green.withValues(alpha: 0.3)
              : (isDark ? Colors.white12 : const Color(0xFFE2E8F0)),
        ),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Expanded(
                child: Row(
                  children: [
                    Container(
                      padding: const EdgeInsets.symmetric(
                        horizontal: 7,
                        vertical: 3,
                      ),
                      decoration: BoxDecoration(
                        color: const Color(0xFF8B5CF6).withValues(alpha: 0.12),
                        borderRadius: BorderRadius.circular(6),
                      ),
                      child: Text(
                        reqType == 'correction'
                            ? 'تصحيح بيانات 📝'
                            : (reqType == 'new_item'
                                  ? 'صنف جديد 🌟'
                                  : 'استعلام سعر/توفر 🔍'),
                        style: const TextStyle(
                          fontSize: 10.5,
                          fontWeight: FontWeight.bold,
                          color: Color(0xFF8B5CF6),
                        ),
                      ),
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: Text(
                        medName,
                        style: const TextStyle(
                          fontWeight: FontWeight.bold,
                          fontSize: 13.5,
                        ),
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                      ),
                    ),
                  ],
                ),
              ),
              const SizedBox(width: 6),
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                decoration: BoxDecoration(
                  color: (isReplied ? Colors.green : Colors.amber).withValues(
                    alpha: 0.12,
                  ),
                  borderRadius: BorderRadius.circular(6),
                ),
                child: Text(
                  isReplied ? 'تم الرد بنجاح 🟢' : 'بانتظار الرد ⏳',
                  style: TextStyle(
                    fontSize: 10.5,
                    fontWeight: FontWeight.bold,
                    color: isReplied ? Colors.green : Colors.amber.shade800,
                  ),
                ),
              ),
            ],
          ),
          const SizedBox(height: 6),

          // توثيق التاريخ والوقت والصيدلي المسؤول
          Row(
            children: [
              if (item['created_at'] != null) ...[
                const Icon(
                  Icons.access_time_rounded,
                  size: 12,
                  color: Colors.grey,
                ),
                const SizedBox(width: 4),
                Text(
                  _formatDateTime(item['created_at']),
                  style: const TextStyle(fontSize: 10.5, color: Colors.grey),
                ),
                const SizedBox(width: 10),
              ],
              if (item['responsible_pharmacist'] != null ||
                  item['pharmacist_name'] != null ||
                  item['created_by_name'] != null) ...[
                const Icon(
                  Icons.person_outline_rounded,
                  size: 12,
                  color: Colors.grey,
                ),
                const SizedBox(width: 4),
                Text(
                  'الصيدلي: ${item['responsible_pharmacist'] ?? item['pharmacist_name'] ?? item['created_by_name']}',
                  style: const TextStyle(fontSize: 10.5, color: Colors.grey),
                ),
              ],
            ],
          ),
          const SizedBox(height: 6),

          if (custName != null && custName.toString().isNotEmpty) ...[
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
              decoration: BoxDecoration(
                color: const Color(0xFF0284C7).withValues(alpha: 0.08),
                borderRadius: BorderRadius.circular(6),
              ),
              child: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  const Icon(
                    Icons.person_rounded,
                    size: 13,
                    color: Color(0xFF0284C7),
                  ),
                  const SizedBox(width: 4),
                  Text(
                    'العميل: $custName ${custPhone != null && custPhone.toString().isNotEmpty ? "($custPhone)" : ""}',
                    style: const TextStyle(
                      fontSize: 11,
                      fontWeight: FontWeight.bold,
                      color: Color(0xFF0284C7),
                    ),
                  ),
                ],
              ),
            ),
            const SizedBox(height: 6),
          ],

          if (item['expected_price'] != null &&
              item['expected_price'].toString().isNotEmpty) ...[
            Text(
              'السعر التقديري المسجل: ${item['expected_price']} ج.م',
              style: const TextStyle(
                fontSize: 11,
                fontWeight: FontWeight.bold,
                color: Colors.green,
              ),
            ),
            const SizedBox(height: 4),
          ],

          if (item['notes'] != null && item['notes'].toString().isNotEmpty) ...[
            Text(
              'تفاصيل الاستفسار: ${item['notes']}',
              style: const TextStyle(
                fontSize: 11,
                color: Colors.blueGrey,
                height: 1.3,
              ),
            ),
            const SizedBox(height: 4),
          ],

          if (isReplied) ...[
            const SizedBox(height: 6),
            Container(
              padding: const EdgeInsets.all(8),
              decoration: BoxDecoration(
                color: Colors.green.withValues(alpha: 0.08),
                borderRadius: BorderRadius.circular(8),
                border: Border.all(color: Colors.green.withValues(alpha: 0.2)),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    children: [
                      const Icon(
                        Icons.check_circle_outline_rounded,
                        color: Colors.green,
                        size: 14,
                      ),
                      const SizedBox(width: 4),
                      Text(
                        'رد وقرار المشتريات (${item['replied_by_name'] ?? item['repliedByName'] ?? 'إدارة المشتريات'}):',
                        style: const TextStyle(
                          fontSize: 11,
                          fontWeight: FontWeight.bold,
                          color: Colors.green,
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 4),
                  Text(
                    '${item['procurement_reply'] ?? item['procurementReply'] ?? item['admin_reply'] ?? 'تم حفظ القرار والرد بنجاح'}',
                    style: const TextStyle(
                      fontSize: 11.5,
                      color: Color(0xFF14532D),
                    ),
                  ),
                ],
              ),
            ),
          ],

          const Divider(height: 14),

          Wrap(
            alignment: WrapAlignment.end,
            spacing: 6,
            runSpacing: 6,
            children: [
              // زر إنشاء طلب عميل فوري بالصنف
              ElevatedButton.icon(
                onPressed: () {
                  showModalBottomSheet(
                    context: context,
                    isScrollControlled: true,
                    backgroundColor: Colors.transparent,
                    builder: (bottomCtx) => FractionallySizedBox(
                      heightFactor: 0.94,
                      child: NewCustomerOrderSheet(
                        prefilledData: _buildPrefilledOrderData(item),
                      ),
                    ),
                  );
                },
                style: ElevatedButton.styleFrom(
                  backgroundColor: AppColors.primary,
                  foregroundColor: Colors.white,
                  padding: const EdgeInsets.symmetric(
                    horizontal: 10,
                    vertical: 5,
                  ),
                  shape: RoundedRectangleBorder(
                    borderRadius: BorderRadius.circular(8),
                  ),
                ),
                icon: const Icon(Icons.add_shopping_cart_rounded, size: 14),
                label: const Text(
                  'طلب عميل بالصنف 🛒',
                  style: TextStyle(fontSize: 11, fontWeight: FontWeight.bold),
                ),
              ),

              if (isReplied) ...[
                OutlinedButton.icon(
                  onPressed: () => _showInquiryDetailsSheet(item),
                  icon: const Icon(Icons.remove_red_eye_rounded, size: 14),
                  label: const Text(
                    'معاينة الرد والإجراءات',
                    style: TextStyle(fontSize: 11),
                  ),
                ),
                if (custPhone != null && custPhone.toString().isNotEmpty)
                  ElevatedButton.icon(
                    onPressed: () => _sendCustomerWhatsApp(item),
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
                      'واتساب للعميل',
                      style: TextStyle(
                        fontSize: 11,
                        fontWeight: FontWeight.bold,
                      ),
                    ),
                  ),
              ] else ...[
                OutlinedButton.icon(
                  onPressed: () => _showInquiryDetailsSheet(item),
                  icon: const Icon(Icons.info_outline_rounded, size: 14),
                  label: const Text(
                    'تفاصيل الاستعلام ℹ️',
                    style: TextStyle(fontSize: 11),
                  ),
                ),
              ],
            ],
          ),
        ],
      ),
    );
  }
}

/// نافذة تسجيل استعلام أو تصحيح صنف جديد (نماذج ديناميكية منفصلة بالكامل للثلاثة أنواع)
class NewInquirySheet extends ConsumerStatefulWidget {
  final VoidCallback onSuccess;

  const NewInquirySheet({super.key, required this.onSuccess});

  @override
  ConsumerState<NewInquirySheet> createState() => _NewInquirySheetState();
}

class _NewInquirySheetState extends ConsumerState<NewInquirySheet> {
  // الحقول المشتركة
  final _medNameController = TextEditingController();
  final _qtyController = TextEditingController(text: '1');
  final _customerPhoneController = TextEditingController();
  final _customerNameController = TextEditingController();
  final _addressController = TextEditingController();
  final _depositController = TextEditingController(text: '0.00');
  final _notesController = TextEditingController();

  // حقول تصحيح الصنف والاعتماد الجديد
  final _correctTradeNameController = TextEditingController();
  final _correctGenericNameController = TextEditingController();
  final _correctPublicPriceController = TextEditingController();
  final _correctPackSizeController = TextEditingController();
  final _barcodeController = TextEditingController();
  final _dosageFormController = TextEditingController();
  final _manufacturerController = TextEditingController();

  String _requestType = 'inquiry'; // 'inquiry' | 'correction' | 'new_item'
  String _targetDepartment = 'medication'; // 'medication' | 'cosmetics'
  String _paymentMethod = 'نقدي (كاش)';
  String? _selectedZone;
  List<String> _zones = DeliveryZonesService.defaultZones;
  bool _printReceipt = true;

  bool _isSearchingMed = false;
  List<OutstockMedicationModel> _medSuggestions = [];
  bool _isSubmitting = false;
  String? _errorMessage;

  String? _authenticatedEmployeeCode;
  String? _authenticatedEmployeeName;
  Timer? _phoneDebounce;

  @override
  void initState() {
    super.initState();
    final user = ref.read(authProvider).user;
    if (user != null) {
      _authenticatedEmployeeCode = user.code;
      _authenticatedEmployeeName = user.name;
    }
    _loadDeliveryZones();
  }

  Future<void> _loadDeliveryZones() async {
    try {
      final z = await DeliveryZonesService.instance.getDeliveryZones();
      if (mounted && z.isNotEmpty) {
        setState(() => _zones = z);
      }
    } catch (_) {}
  }

  void _onCustomerPhoneChanged(String val) {
    const arabic = '٠١٢٣٤٥٦٧٨٩';
    const english = '0123456789';
    var cleanPhone = val;
    for (int i = 0; i < arabic.length; i++) {
      cleanPhone = cleanPhone.replaceAll(arabic[i], english[i]);
    }
    cleanPhone = cleanPhone.replaceAll(RegExp(r'\D'), '').trim();

    _phoneDebounce?.cancel();
    if (cleanPhone.length >= 10) {
      _phoneDebounce = Timer(const Duration(milliseconds: 300), () async {
        try {
          final customers = await ref
              .read(outstockRepositoryProvider)
              .getCustomers(search: cleanPhone, phone: cleanPhone);
          if (!mounted) return;
          if (customers.isNotEmpty) {
            final c = customers.first;
            _customerNameController.text = c.name;
            if (c.address != null && c.address!.isNotEmpty) {
              _addressController.text = c.address!;
            }
            if (c.zone != null && c.zone!.isNotEmpty) {
              setState(() {
                _selectedZone = c.zone;
                if (!_zones.contains(c.zone!)) _zones.add(c.zone!);
              });
            }
            ScaffoldMessenger.of(context).showSnackBar(
              SnackBar(
                content: Text('🟢 تم جلب بيانات العميل المسجل: ${c.name}'),
                duration: const Duration(seconds: 2),
              ),
            );
          }
        } catch (_) {}
      });
    }
  }

  @override
  void dispose() {
    _phoneDebounce?.cancel();
    _medNameController.dispose();
    _qtyController.dispose();
    _customerPhoneController.dispose();
    _customerNameController.dispose();
    _addressController.dispose();
    _depositController.dispose();
    _notesController.dispose();
    _correctTradeNameController.dispose();
    _correctGenericNameController.dispose();
    _correctPublicPriceController.dispose();
    _correctPackSizeController.dispose();
    _barcodeController.dispose();
    _dosageFormController.dispose();
    _manufacturerController.dispose();
    super.dispose();
  }

  Future<void> _promptEmployeeCode() async {
    final emp = await EmployeeCodeAuthSheet.show(
      context,
      prompt: 'يرجى إدخال كود الموظف المسجل بنظام الموارد البشرية لتوثيق الاستعلام:',
      initialCode: _authenticatedEmployeeCode,
    );
    if (emp != null && mounted) {
      setState(() {
        _authenticatedEmployeeCode = emp['code']?.toString();
        _authenticatedEmployeeName = emp['name']?.toString();
      });
    }
  }

  Future<void> _searchMedications(String q) async {
    if (q.trim().length < 2) {
      setState(() => _medSuggestions = []);
      return;
    }
    setState(() => _isSearchingMed = true);
    final repo = ref.read(outstockRepositoryProvider);
    final meds = await repo.searchMedications(q);
    if (mounted) {
      setState(() {
        _isSearchingMed = false;
        _medSuggestions = meds;
      });
    }
  }

  Future<void> _submitInquiry() async {
    final medName = _medNameController.text.trim();
    if (medName.isEmpty) {
      setState(
        () => _errorMessage =
            'يرجى إدخال اسم الصنف المستعلم عنه أو المطلوب اعتماده',
      );
      return;
    }

    if (_authenticatedEmployeeCode == null ||
        _authenticatedEmployeeCode!.isEmpty) {
      await _promptEmployeeCode();
      if (_authenticatedEmployeeCode == null ||
          _authenticatedEmployeeCode!.isEmpty) {
        setState(() => _errorMessage = '⚠️ يلزم التحقق من كود الموظف أولاً');
        return;
      }
    }

    setState(() {
      _isSubmitting = true;
      _errorMessage = null;
    });

    final user = ref.read(authProvider).user;
    final currentWs = ref.read(outstockWorkspaceProvider).currentWorkspace;
    final bId =
        currentWs?.assignedBranchId ??
        user?.assignedOutstockBranchId ??
        user?.branchId ??
        'main';
    final bName =
        currentWs?.assignedBranchName ?? user?.branchName ?? 'صيدليات مداواة';

    final payload = <String, dynamic>{
      'branch_id': bId,
      'branch_name': bName,
      'pharmacist_name':
          _authenticatedEmployeeName ?? user?.name ?? 'صيدلي الفرع',
      'pharmacist_code': _authenticatedEmployeeCode!,
      'medication_name': medName,
      'request_type': _requestType,
      'category_scope': _targetDepartment,
      'quantity': int.tryParse(_qtyController.text.trim()) ?? 1,
      'customer_phone': _customerPhoneController.text.trim(),
      'customer_name': _customerNameController.text.trim(),
      'customer_zone': _selectedZone,
      'customer_address': _addressController.text.trim(),
      'deposit_amount': double.tryParse(_depositController.text.trim()) ?? 0.0,
      'payment_method': _paymentMethod,
      'notes': _notesController.text.trim(),
      // حقول التصحيح والاعتماد الجديد
      'correct_trade_name': _correctTradeNameController.text.trim(),
      'correct_generic_name': _correctGenericNameController.text.trim(),
      'correct_public_price':
          double.tryParse(_correctPublicPriceController.text.trim()) ?? 0.0,
      'correct_pack_size': _correctPackSizeController.text.trim(),
      'barcode': _barcodeController.text.trim(),
      'dosage_form': _dosageFormController.text.trim(),
      'manufacturer': _manufacturerController.text.trim(),
    };

    try {
      final repo = ref.read(outstockRepositoryProvider);
      final res = await repo.createMedicationRequest(payload);

      if (mounted) {
        setState(() => _isSubmitting = false);
        if (res != null) {
          if (_printReceipt &&
              (double.tryParse(_depositController.text.trim()) ?? 0) > 0) {
            ThermalBluetoothPrintService.instance.printInquiryReceipt(
              branchName: bName,
              pharmacistName: _authenticatedEmployeeName ?? user?.name ?? '',
              customerName: _customerNameController.text.trim(),
              customerPhone: _customerPhoneController.text.trim(),
              medicationName: medName,
              depositAmount:
                  double.tryParse(_depositController.text.trim()) ?? 0.0,
            );
          }

          widget.onSuccess();
          Navigator.of(context).pop();
          ScaffoldMessenger.of(context).showSnackBar(
            const SnackBar(
              backgroundColor: Colors.green,
              content: Text('✅ تم إرسال الطلب لإدارة المشتريات بنجاح'),
            ),
          );
        } else {
          setState(
            () => _errorMessage = 'تعذر إرسال الاستعلام، يرجى المحاولة ثانية',
          );
        }
      }
    } catch (e) {
      if (mounted) {
        setState(() {
          _isSubmitting = false;
          _errorMessage = 'خطأ: $e';
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;

    return Container(
      decoration: BoxDecoration(
        color: isDark ? const Color(0xFF0F172A) : Colors.white,
        borderRadius: const BorderRadius.vertical(top: Radius.circular(24)),
      ),
      child: Column(
        children: [
          const SizedBox(height: 12),
          Container(
            width: 40,
            height: 4,
            decoration: BoxDecoration(
              color: Colors.grey.shade300,
              borderRadius: BorderRadius.circular(2),
            ),
          ),
          const SizedBox(height: 10),

          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 16),
            child: Row(
              mainAxisAlignment: MainAxisAlignment.spaceBetween,
              children: [
                Text(
                  _requestType == 'correction'
                      ? 'طلب تصحيح بيانات صنف في الكتالوج 📝'
                      : (_requestType == 'new_item'
                            ? 'طلب اعتماد وإضافة صنف جديد كلياً 🌟'
                            : 'تسجيل استعلام سعر وتوفر دواء / مستحضر 🔍'),
                  style: const TextStyle(
                    fontSize: 14.5,
                    fontWeight: FontWeight.bold,
                  ),
                ),
                IconButton(
                  icon: const Icon(Icons.close_rounded),
                  onPressed: () => Navigator.pop(context),
                ),
              ],
            ),
          ),
          const Divider(height: 16),

          Expanded(
            child: ListView(
              padding: const EdgeInsets.symmetric(horizontal: 16),
              children: [
                if (_errorMessage != null)
                  Container(
                    margin: const EdgeInsets.only(bottom: 10),
                    padding: const EdgeInsets.all(8),
                    decoration: BoxDecoration(
                      color: Colors.red.withValues(alpha: 0.1),
                      borderRadius: BorderRadius.circular(8),
                    ),
                    child: Text(
                      _errorMessage!,
                      style: const TextStyle(
                        color: Colors.red,
                        fontSize: 11,
                        fontWeight: FontWeight.bold,
                      ),
                    ),
                  ),

                // شريط الموظف الموثق
                Container(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 12,
                    vertical: 8,
                  ),
                  decoration: BoxDecoration(
                    color: Colors.green.withValues(alpha: 0.08),
                    borderRadius: BorderRadius.circular(10),
                    border: Border.all(
                      color: Colors.green.withValues(alpha: 0.2),
                    ),
                  ),
                  child: Row(
                    children: [
                      const Icon(
                        Icons.verified_user_rounded,
                        color: Colors.green,
                        size: 16,
                      ),
                      const SizedBox(width: 6),
                      Text(
                        'تم التحقق من هوية مقدم الطلب: ${_authenticatedEmployeeName ?? 'صيدلي'} (كود: ${_authenticatedEmployeeCode ?? '00'})',
                        style: const TextStyle(
                          fontSize: 11.5,
                          fontWeight: FontWeight.bold,
                          color: Colors.green,
                        ),
                      ),
                      const Spacer(),
                      InkWell(
                        onTap: _promptEmployeeCode,
                        child: const Text(
                          'تغيير',
                          style: TextStyle(
                            fontSize: 11,
                            color: Colors.blue,
                            fontWeight: FontWeight.bold,
                          ),
                        ),
                      ),
                    ],
                  ),
                ),
                const SizedBox(height: 12),

                // التبديل بين الأنواع الثلاثة (ديناميكي)
                const Text(
                  'حدد نوع الطلب المطلوب:',
                  style: TextStyle(fontSize: 11.5, fontWeight: FontWeight.bold),
                ),
                const SizedBox(height: 6),
                Row(
                  children: [
                    Expanded(
                      child: ChoiceChip(
                        label: const Center(
                          child: Text(
                            '🔍 استعلام سعر/توفر',
                            style: TextStyle(fontSize: 10.5),
                          ),
                        ),
                        selected: _requestType == 'inquiry',
                        onSelected: (_) =>
                            setState(() => _requestType = 'inquiry'),
                      ),
                    ),
                    const SizedBox(width: 6),
                    Expanded(
                      child: ChoiceChip(
                        label: const Center(
                          child: Text(
                            '📝 تصحيح بيانات',
                            style: TextStyle(fontSize: 10.5),
                          ),
                        ),
                        selected: _requestType == 'correction',
                        onSelected: (_) =>
                            setState(() => _requestType = 'correction'),
                      ),
                    ),
                    const SizedBox(width: 6),
                    Expanded(
                      child: ChoiceChip(
                        label: const Center(
                          child: Text(
                            '🌟 صنف جديد كلياً',
                            style: TextStyle(fontSize: 10.5),
                          ),
                        ),
                        selected: _requestType == 'new_item',
                        onSelected: (_) =>
                            setState(() => _requestType = 'new_item'),
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 12),

                // تصنيف الصنف والجهة المختصة بالرد
                const Text(
                  'تصنيف الصنف والجهة المختصة بالرد:',
                  style: TextStyle(fontSize: 11.5, fontWeight: FontWeight.bold),
                ),
                const SizedBox(height: 6),
                Row(
                  children: [
                    Expanded(
                      child: ChoiceChip(
                        label: const Center(
                          child: Text(
                            '💊 صنف دوائي (المشتريات)',
                            style: TextStyle(fontSize: 11),
                          ),
                        ),
                        selected: _targetDepartment == 'medication',
                        onSelected: (_) =>
                            setState(() => _targetDepartment = 'medication'),
                      ),
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: ChoiceChip(
                        label: const Center(
                          child: Text(
                            '💄 تجميل (مسؤول التجميل)',
                            style: TextStyle(fontSize: 11),
                          ),
                        ),
                        selected: _targetDepartment == 'cosmetics',
                        onSelected: (_) =>
                            setState(() => _targetDepartment = 'cosmetics'),
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 14),

                // ─────────────────────────────────────────────────────────────
                // 1. نموذج نوع: استعلام سعر وتوافر (inquiry)
                // ─────────────────────────────────────────────────────────────
                if (_requestType == 'inquiry') ...[
                  // اسم الصنف مع Autocomplete
                  TextField(
                    controller: _medNameController,
                    decoration: InputDecoration(
                      labelText: 'اسم الصنف المستعلم عنه *',
                      hintText: 'ابحث بالاسم التجاري أو الباركود...',
                      prefixIcon: const Icon(Icons.search_rounded, size: 20),
                      suffixIcon: _isSearchingMed
                          ? const SizedBox(
                              width: 16,
                              height: 16,
                              child: Padding(
                                padding: EdgeInsets.all(12),
                                child: CircularProgressIndicator(
                                  strokeWidth: 2,
                                ),
                              ),
                            )
                          : null,
                      border: OutlineInputBorder(
                        borderRadius: BorderRadius.circular(10),
                      ),
                    ),
                    onChanged: _searchMedications,
                  ),
                  if (_medSuggestions.isNotEmpty)
                    Container(
                      margin: const EdgeInsets.only(top: 4),
                      decoration: BoxDecoration(
                        color: isDark ? const Color(0xFF1E293B) : Colors.white,
                        borderRadius: BorderRadius.circular(8),
                        border: Border.all(
                          color: Colors.blue.withValues(alpha: 0.3),
                        ),
                      ),
                      child: Column(
                        children: _medSuggestions
                            .take(5)
                            .map(
                              (s) => ListTile(
                                dense: true,
                                title: Text(
                                  s.name,
                                  style: const TextStyle(
                                    fontSize: 12,
                                    fontWeight: FontWeight.bold,
                                  ),
                                ),
                                subtitle: s.activeIngredient != null
                                    ? Text(
                                        s.activeIngredient!,
                                        style: const TextStyle(
                                          fontSize: 10,
                                          color: Colors.grey,
                                        ),
                                      )
                                    : null,
                                trailing: s.price > 0
                                    ? Text(
                                        '${s.price.toStringAsFixed(1)} ج.م',
                                        style: const TextStyle(
                                          fontSize: 11,
                                          color: Colors.green,
                                        ),
                                      )
                                    : null,
                                onTap: () {
                                  _medNameController.text = s.name;
                                  setState(() => _medSuggestions = []);
                                },
                              ),
                            )
                            .toList(),
                      ),
                    ),
                  const SizedBox(height: 10),

                  // الكمية
                  TextField(
                    controller: _qtyController,
                    keyboardType: TextInputType.number,
                    decoration: InputDecoration(
                      labelText: 'الكمية المطلوبة',
                      suffixText: 'علبة كاملة',
                      border: OutlineInputBorder(
                        borderRadius: BorderRadius.circular(10),
                      ),
                    ),
                  ),
                  const SizedBox(height: 12),

                  // بيانات العميل لحجز الصنف مع الملء التلقائي الذكي
                  Container(
                    padding: const EdgeInsets.all(12),
                    decoration: BoxDecoration(
                      color: isDark
                          ? const Color(0xFF1E293B)
                          : const Color(0xFFF8FAFC),
                      borderRadius: BorderRadius.circular(12),
                      border: Border.all(
                        color: Colors.grey.withValues(alpha: 0.2),
                      ),
                    ),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        const Text(
                          'بيانات العميل (حجز الصنف وإشعاره بالواتساب تلقائياً):',
                          style: TextStyle(
                            fontSize: 11.5,
                            fontWeight: FontWeight.bold,
                          ),
                        ),
                        const SizedBox(height: 8),
                        TextField(
                          controller: _customerPhoneController,
                          keyboardType: TextInputType.phone,
                          maxLength: 11,
                          decoration: InputDecoration(
                            labelText: 'رقم هاتف العميل (11 رقم) *',
                            hintText: '01XXXXXXXXX',
                            counterText: '',
                            prefixIcon: const Icon(
                              Icons.phone_rounded,
                              size: 18,
                            ),
                            border: OutlineInputBorder(
                              borderRadius: BorderRadius.circular(10),
                            ),
                          ),
                          onChanged: _onCustomerPhoneChanged,
                        ),
                        const SizedBox(height: 8),
                        TextField(
                          controller: _customerNameController,
                          decoration: InputDecoration(
                            labelText: 'اسم العميل',
                            prefixIcon: const Icon(
                              Icons.person_outline_rounded,
                              size: 18,
                            ),
                            border: OutlineInputBorder(
                              borderRadius: BorderRadius.circular(10),
                            ),
                          ),
                        ),
                        const SizedBox(height: 8),
                        DropdownButtonFormField<String>(
                          initialValue: _selectedZone,
                          decoration: InputDecoration(
                            labelText: 'منطقة التسليم المعتمدة',
                            prefixIcon: const Icon(
                              Icons.map_outlined,
                              size: 18,
                            ),
                            border: OutlineInputBorder(
                              borderRadius: BorderRadius.circular(10),
                            ),
                          ),
                          items: _zones
                              .map(
                                (z) => DropdownMenuItem(
                                  value: z,
                                  child: Text(
                                    z,
                                    style: const TextStyle(fontSize: 12),
                                  ),
                                ),
                              )
                              .toList(),
                          onChanged: (val) =>
                              setState(() => _selectedZone = val),
                        ),
                      ],
                    ),
                  ),
                  const SizedBox(height: 12),

                  // مبلغ العربون وطريقة الدفع
                  Container(
                    padding: const EdgeInsets.all(12),
                    decoration: BoxDecoration(
                      color: Colors.green.withValues(alpha: 0.05),
                      borderRadius: BorderRadius.circular(12),
                      border: Border.all(
                        color: Colors.green.withValues(alpha: 0.2),
                      ),
                    ),
                    child: Column(
                      children: [
                        Row(
                          children: [
                            Expanded(
                              child: TextField(
                                controller: _depositController,
                                keyboardType: TextInputType.number,
                                decoration: InputDecoration(
                                  labelText: 'مبلغ العربون المسلم (ج.م)',
                                  border: OutlineInputBorder(
                                    borderRadius: BorderRadius.circular(10),
                                  ),
                                ),
                              ),
                            ),
                            const SizedBox(width: 8),
                            Expanded(
                              child: DropdownButtonFormField<String>(
                                initialValue: _paymentMethod,
                                decoration: InputDecoration(
                                  labelText: 'طريقة الدفع',
                                  border: OutlineInputBorder(
                                    borderRadius: BorderRadius.circular(10),
                                  ),
                                ),
                                items: const [
                                  DropdownMenuItem(
                                    value: 'نقدي (كاش)',
                                    child: Text(
                                      'نقدي (كاش)',
                                      style: TextStyle(fontSize: 11),
                                    ),
                                  ),
                                  DropdownMenuItem(
                                    value: 'فيزا / بطاقة',
                                    child: Text(
                                      'فيزا / بطاقة',
                                      style: TextStyle(fontSize: 11),
                                    ),
                                  ),
                                  DropdownMenuItem(
                                    value: 'محفظة إلكترونية',
                                    child: Text(
                                      'محفظة إلكترونية',
                                      style: TextStyle(fontSize: 11),
                                    ),
                                  ),
                                ],
                                onChanged: (val) {
                                  if (val != null) {
                                    setState(() => _paymentMethod = val);
                                  }
                                },
                              ),
                            ),
                          ],
                        ),
                        const SizedBox(height: 6),
                        CheckboxListTile(
                          value: _printReceipt,
                          dense: true,
                          title: const Text(
                            'طباعة نسختين من الإيصال الحراري فور الإرسال (نسخة للعميل + نسخة للصيدلية) 🖨️',
                            style: TextStyle(fontSize: 11),
                          ),
                          onChanged: (val) =>
                              setState(() => _printReceipt = val ?? true),
                        ),
                      ],
                    ),
                  ),
                ],

                // ─────────────────────────────────────────────────────────────
                // 2. نموذج نوع: تصحيح بيانات صنف في الكتالوج (correction)
                // ─────────────────────────────────────────────────────────────
                if (_requestType == 'correction') ...[
                  // اختيار الصنف الحالي من الكتالوج
                  TextField(
                    controller: _medNameController,
                    decoration: InputDecoration(
                      labelText:
                          'اختر الصنف المراد تصحيح بياناته من الكتالوج *',
                      hintText: 'ابحث بالاسم الحالي...',
                      prefixIcon: const Icon(Icons.edit_note_rounded, size: 20),
                      suffixIcon: _isSearchingMed
                          ? const SizedBox(
                              width: 16,
                              height: 16,
                              child: Padding(
                                padding: EdgeInsets.all(12),
                                child: CircularProgressIndicator(
                                  strokeWidth: 2,
                                ),
                              ),
                            )
                          : null,
                      border: OutlineInputBorder(
                        borderRadius: BorderRadius.circular(10),
                      ),
                    ),
                    onChanged: _searchMedications,
                  ),
                  if (_medSuggestions.isNotEmpty)
                    Container(
                      margin: const EdgeInsets.only(top: 4),
                      decoration: BoxDecoration(
                        color: isDark ? const Color(0xFF1E293B) : Colors.white,
                        borderRadius: BorderRadius.circular(8),
                        border: Border.all(
                          color: Colors.blue.withValues(alpha: 0.3),
                        ),
                      ),
                      child: Column(
                        children: _medSuggestions
                            .take(5)
                            .map(
                              (s) => ListTile(
                                dense: true,
                                title: Text(
                                  s.name,
                                  style: const TextStyle(
                                    fontSize: 12,
                                    fontWeight: FontWeight.bold,
                                  ),
                                ),
                                subtitle: s.activeIngredient != null
                                    ? Text(
                                        s.activeIngredient!,
                                        style: const TextStyle(
                                          fontSize: 10,
                                          color: Colors.grey,
                                        ),
                                      )
                                    : null,
                                trailing: s.price > 0
                                    ? Text(
                                        'السعر الحالي: ${s.price} ج.م',
                                        style: const TextStyle(
                                          fontSize: 10.5,
                                          color: Colors.blueGrey,
                                        ),
                                      )
                                    : null,
                                onTap: () {
                                  _medNameController.text = s.name;
                                  _correctTradeNameController.text = s.name;
                                  if (s.activeIngredient != null) {
                                    _correctGenericNameController.text =
                                        s.activeIngredient!;
                                  }
                                  if (s.price > 0) {
                                    _correctPublicPriceController.text = s.price
                                        .toString();
                                  }
                                  setState(() => _medSuggestions = []);
                                },
                              ),
                            )
                            .toList(),
                      ),
                    ),
                  const SizedBox(height: 12),

                  // حقول البيانات المصححة المطلوبة
                  Container(
                    padding: const EdgeInsets.all(12),
                    decoration: BoxDecoration(
                      color: Colors.purple.withValues(alpha: 0.05),
                      borderRadius: BorderRadius.circular(12),
                      border: Border.all(
                        color: Colors.purple.withValues(alpha: 0.2),
                      ),
                    ),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        const Text(
                          'البيانات المصححة المعتمدة (الجديدة):',
                          style: TextStyle(
                            fontSize: 11.5,
                            fontWeight: FontWeight.bold,
                            color: Colors.purple,
                          ),
                        ),
                        const SizedBox(height: 8),
                        TextField(
                          controller: _correctTradeNameController,
                          decoration: InputDecoration(
                            labelText: 'الاسم التجاري الصحيح (Trade Name)',
                            border: OutlineInputBorder(
                              borderRadius: BorderRadius.circular(10),
                            ),
                          ),
                        ),
                        const SizedBox(height: 8),
                        TextField(
                          controller: _correctGenericNameController,
                          decoration: InputDecoration(
                            labelText:
                                'المادة الفعالة الصحيحة (Active Ingredient)',
                            border: OutlineInputBorder(
                              borderRadius: BorderRadius.circular(10),
                            ),
                          ),
                        ),
                        const SizedBox(height: 8),
                        Row(
                          children: [
                            Expanded(
                              child: TextField(
                                controller: _correctPublicPriceController,
                                keyboardType: TextInputType.number,
                                decoration: InputDecoration(
                                  labelText: 'السعر الرسمي الصحيح (ج.م)',
                                  border: OutlineInputBorder(
                                    borderRadius: BorderRadius.circular(10),
                                  ),
                                ),
                              ),
                            ),
                            const SizedBox(width: 8),
                            Expanded(
                              child: TextField(
                                controller: _correctPackSizeController,
                                decoration: InputDecoration(
                                  labelText: 'حجم العبوة والتركيز',
                                  hintText: 'مثال: 30 قرص',
                                  border: OutlineInputBorder(
                                    borderRadius: BorderRadius.circular(10),
                                  ),
                                ),
                              ),
                            ),
                          ],
                        ),
                        const SizedBox(height: 8),
                        TextField(
                          controller: _barcodeController,
                          decoration: InputDecoration(
                            labelText: 'الباركود الدولي (Barcode)',
                            prefixIcon: const Icon(
                              Icons.qr_code_rounded,
                              size: 18,
                            ),
                            border: OutlineInputBorder(
                              borderRadius: BorderRadius.circular(10),
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),
                ],

                // ─────────────────────────────────────────────────────────────
                // 3. نموذج نوع: اعتماد وإضافة صنف جديد كلياً (new_item)
                // ─────────────────────────────────────────────────────────────
                if (_requestType == 'new_item') ...[
                  Container(
                    padding: const EdgeInsets.all(12),
                    decoration: BoxDecoration(
                      color: Colors.amber.withValues(alpha: 0.05),
                      borderRadius: BorderRadius.circular(12),
                      border: Border.all(
                        color: Colors.amber.withValues(alpha: 0.25),
                      ),
                    ),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        const Text(
                          'بطاقة الصنف الجديد (Master Item Card):',
                          style: TextStyle(
                            fontSize: 11.5,
                            fontWeight: FontWeight.bold,
                            color: Colors.brown,
                          ),
                        ),
                        const SizedBox(height: 8),
                        TextField(
                          controller: _medNameController,
                          decoration: InputDecoration(
                            labelText: 'الاسم التجاري عربي (Trade Name Ar) *',
                            border: OutlineInputBorder(
                              borderRadius: BorderRadius.circular(10),
                            ),
                          ),
                        ),
                        const SizedBox(height: 8),
                        TextField(
                          controller: _correctTradeNameController,
                          decoration: InputDecoration(
                            labelText: 'الاسم التجاري إنجليزي (Trade Name En)',
                            border: OutlineInputBorder(
                              borderRadius: BorderRadius.circular(10),
                            ),
                          ),
                        ),
                        const SizedBox(height: 8),
                        TextField(
                          controller: _correctGenericNameController,
                          decoration: InputDecoration(
                            labelText:
                                'المادة الفعالة والتركيز (Active Ingredient)',
                            border: OutlineInputBorder(
                              borderRadius: BorderRadius.circular(10),
                            ),
                          ),
                        ),
                        const SizedBox(height: 8),
                        Row(
                          children: [
                            Expanded(
                              child: TextField(
                                controller: _dosageFormController,
                                decoration: InputDecoration(
                                  labelText: 'الشكل الصيدلي',
                                  hintText: 'أقراص / شراب / كريم...',
                                  border: OutlineInputBorder(
                                    borderRadius: BorderRadius.circular(10),
                                  ),
                                ),
                              ),
                            ),
                            const SizedBox(width: 8),
                            Expanded(
                              child: TextField(
                                controller: _correctPackSizeController,
                                decoration: InputDecoration(
                                  labelText: 'حجم العبوة والعدد',
                                  hintText: 'مثال: 20 كبسولة',
                                  border: OutlineInputBorder(
                                    borderRadius: BorderRadius.circular(10),
                                  ),
                                ),
                              ),
                            ),
                          ],
                        ),
                        const SizedBox(height: 8),
                        Row(
                          children: [
                            Expanded(
                              child: TextField(
                                controller: _manufacturerController,
                                decoration: InputDecoration(
                                  labelText: 'الشركة المصنعة / الوكيل',
                                  border: OutlineInputBorder(
                                    borderRadius: BorderRadius.circular(10),
                                  ),
                                ),
                              ),
                            ),
                            const SizedBox(width: 8),
                            Expanded(
                              child: TextField(
                                controller: _correctPublicPriceController,
                                keyboardType: TextInputType.number,
                                decoration: InputDecoration(
                                  labelText: 'السعر المتوقع (ج.م)',
                                  border: OutlineInputBorder(
                                    borderRadius: BorderRadius.circular(10),
                                  ),
                                ),
                              ),
                            ),
                          ],
                        ),
                        const SizedBox(height: 8),
                        TextField(
                          controller: _barcodeController,
                          decoration: InputDecoration(
                            labelText: 'الباركود الدولي للصنف الجديد',
                            prefixIcon: const Icon(
                              Icons.qr_code_2_rounded,
                              size: 18,
                            ),
                            border: OutlineInputBorder(
                              borderRadius: BorderRadius.circular(10),
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),
                ],

                const SizedBox(height: 12),

                // ملاحظات وسبب الطلب المشتركة
                TextField(
                  controller: _notesController,
                  maxLines: 2,
                  decoration: InputDecoration(
                    labelText: _requestType == 'correction'
                        ? 'سبب التصحيح والملاحظات *'
                        : (_requestType == 'new_item'
                              ? 'مبررات إضافة الصنف وملاحظات الصيدلي *'
                              : 'ملاحظات أو تفاصيل الاستفسار:'),
                    border: OutlineInputBorder(
                      borderRadius: BorderRadius.circular(10),
                    ),
                  ),
                ),
                const SizedBox(height: 16),

                ElevatedButton.icon(
                  onPressed: _isSubmitting ? null : _submitInquiry,
                  style: ElevatedButton.styleFrom(
                    backgroundColor: const Color(0xFF0284C7),
                    foregroundColor: Colors.white,
                    padding: const EdgeInsets.symmetric(vertical: 12),
                    shape: RoundedRectangleBorder(
                      borderRadius: BorderRadius.circular(10),
                    ),
                  ),
                  icon: _isSubmitting
                      ? const SizedBox(
                          width: 16,
                          height: 16,
                          child: CircularProgressIndicator(
                            color: Colors.white,
                            strokeWidth: 2,
                          ),
                        )
                      : const Icon(Icons.send_rounded),
                  label: Text(
                    _requestType == 'correction'
                        ? 'إرسال طلب تصحيح الصنف 📝'
                        : (_requestType == 'new_item'
                              ? 'إرسال طلب اعتماد الصنف الجديد 🌟'
                              : 'إرسال الاستفسار لإدارة المشتريات 🚀'),
                    style: const TextStyle(fontWeight: FontWeight.bold),
                  ),
                ),
                const SizedBox(height: 24),
              ],
            ),
          ),
        ],
      ),
    );
  }
}
