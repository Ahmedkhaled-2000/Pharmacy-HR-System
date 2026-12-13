import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';

import '../../../../core/network/api_client.dart';
import '../../../providers/auth_provider.dart';

class ProcurementBranchComplaintsScreen extends ConsumerStatefulWidget {
  const ProcurementBranchComplaintsScreen({super.key});

  @override
  ConsumerState<ProcurementBranchComplaintsScreen> createState() =>
      _ProcurementBranchComplaintsScreenState();
}

class _ProcurementBranchComplaintsScreenState
    extends ConsumerState<ProcurementBranchComplaintsScreen> {
  bool _isLoading = true;
  List<Map<String, dynamic>> _complaints = [];
  String _statusFilter = 'all'; // 'all' | 'pending' | 'resolved'

  @override
  void initState() {
    super.initState();
    _loadComplaints();
  }

  Future<void> _loadComplaints() async {
    setState(() => _isLoading = true);
    try {
      final res = await ApiClient.instance.get('outstock/owner/complaints');
      if (res.statusCode == 200 && res.data != null) {
        final list = res.data['complaints'] ?? [];
        if (mounted) {
          setState(() {
            _complaints = List<Map<String, dynamic>>.from(list);
            _isLoading = false;
          });
        }
        return;
      }
    } catch (_) {}
    if (mounted) setState(() => _isLoading = false);
  }

  /// رد وتوضيح إدارة المشتريات عبر يوزر المشتريات
  Future<void> _respondAsProcurement(Map<String, dynamic> c) async {
    final responseController = TextEditingController(
      text: c['procurement_reply']?.toString() ?? '',
    );
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(18)),
        title: const Row(
          children: [
            Icon(
              Icons.support_agent_rounded,
              color: Color(0xFF0284C7),
              size: 22,
            ),
            SizedBox(width: 8),
            Text(
              'رد وتوضيح إدارة المشتريات',
              style: TextStyle(fontWeight: FontWeight.bold, fontSize: 15),
            ),
          ],
        ),
        content: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                'الفرع الشاكي: ${c["branch_name"] ?? "الفرع"}',
                style: const TextStyle(
                  fontWeight: FontWeight.bold,
                  fontSize: 13,
                ),
              ),
              if (c['order_number'] != null)
                Text(
                  'طلب رقم: #${c["order_number"]}',
                  style: const TextStyle(
                    fontSize: 12,
                    color: Color(0xFF0284C7),
                  ),
                ),
              const SizedBox(height: 6),
              Text(
                'موضوع الشكوى: ${c["notes"] ?? c["complaint_text"] ?? ""}',
                style: const TextStyle(fontSize: 12, color: Colors.blueGrey),
              ),
              const SizedBox(height: 12),
              TextField(
                controller: responseController,
                maxLines: 4,
                decoration: InputDecoration(
                  labelText: 'توضيح وإجراء إدارة المشتريات *',
                  hintText:
                      'اكتب تفاصيل التوريد، أسباب التأخير، أو خطوات الحل...',
                  border: OutlineInputBorder(
                    borderRadius: BorderRadius.circular(12),
                  ),
                ),
              ),
            ],
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx, false),
            child: const Text('إلغاء'),
          ),
          ElevatedButton(
            onPressed: () => Navigator.pop(ctx, true),
            style: ElevatedButton.styleFrom(
              backgroundColor: const Color(0xFF0284C7),
              foregroundColor: Colors.white,
            ),
            child: const Text('إرسال رد المشتريات 💬'),
          ),
        ],
      ),
    );

    if (confirmed == true && responseController.text.trim().isNotEmpty) {
      try {
        final user = ref.read(authProvider).user;
        await ApiClient.instance.put(
          'outstock/procurement/complaints/${c["id"]}/reply',
          data: {
            'procurementReply': responseController.text.trim(),
            'responderName': user?.name ?? 'مسؤول المشتريات',
          },
        );
        _loadComplaints();
        if (mounted) {
          ScaffoldMessenger.of(context).showSnackBar(
            const SnackBar(
              content: Text('✅ تم تسجيل رد المشتريات وإشعار المالك بنجاح'),
              backgroundColor: Colors.green,
            ),
          );
        }
      } catch (e) {
        if (mounted) {
          ScaffoldMessenger.of(context).showSnackBar(
            SnackBar(
              content: Text('تعذر إرسال رد المشتريات: $e'),
              backgroundColor: Colors.red,
            ),
          );
        }
      }
    }
  }

  /// رد واعتماد المالك الرسمي عبر يوزر المالك
  Future<void> _respondAsOwner(Map<String, dynamic> c) async {
    final responseController = TextEditingController(
      text: c['owner_reply']?.toString() ?? '',
    );
    String decisionStatus = 'resolved';

    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setDialogState) => AlertDialog(
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(18),
          ),
          title: const Row(
            children: [
              Icon(Icons.gavel_rounded, color: Color(0xFFD97706), size: 22),
              SizedBox(width: 8),
              Text(
                'قرار واعتماد المالك الرسمي 👑',
                style: TextStyle(fontWeight: FontWeight.bold, fontSize: 15),
              ),
            ],
          ),
          content: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  'الفرع الشاكي: ${c["branch_name"] ?? "الفرع"}',
                  style: const TextStyle(
                    fontWeight: FontWeight.bold,
                    fontSize: 13,
                  ),
                ),
                if (c['procurement_reply'] != null) ...[
                  const SizedBox(height: 6),
                  Container(
                    padding: const EdgeInsets.all(8),
                    decoration: BoxDecoration(
                      color: Colors.blue.withValues(alpha: 0.08),
                      borderRadius: BorderRadius.circular(8),
                    ),
                    child: Text(
                      'رد المشتريات السابق: ${c["procurement_reply"]}',
                      style: const TextStyle(
                        fontSize: 11,
                        color: Color(0xFF0284C7),
                      ),
                    ),
                  ),
                ],
                const SizedBox(height: 12),
                const Text(
                  'حالة القرار:',
                  style: TextStyle(fontSize: 11.5, fontWeight: FontWeight.bold),
                ),
                const SizedBox(height: 4),
                Row(
                  children: [
                    Expanded(
                      child: ChoiceChip(
                        label: const Center(
                          child: Text(
                            'اعتماد وحل الشكوى ✅',
                            style: TextStyle(fontSize: 11),
                          ),
                        ),
                        selected: decisionStatus == 'resolved',
                        onSelected: (_) =>
                            setDialogState(() => decisionStatus = 'resolved'),
                      ),
                    ),
                    const SizedBox(width: 6),
                    Expanded(
                      child: ChoiceChip(
                        label: const Center(
                          child: Text(
                            'إعادة للمشتريات 🔄',
                            style: TextStyle(fontSize: 11),
                          ),
                        ),
                        selected: decisionStatus == 'pending_procurement',
                        onSelected: (_) => setDialogState(
                          () => decisionStatus = 'pending_procurement',
                        ),
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 12),
                TextField(
                  controller: responseController,
                  maxLines: 4,
                  decoration: InputDecoration(
                    labelText: 'توجيهات وقرار المالك النهائي *',
                    hintText: 'اكتب توجيهات الإدارة العليا وقرار الاعتماد...',
                    border: OutlineInputBorder(
                      borderRadius: BorderRadius.circular(12),
                    ),
                  ),
                ),
              ],
            ),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(ctx, false),
              child: const Text('إلغاء'),
            ),
            ElevatedButton(
              onPressed: () => Navigator.pop(ctx, true),
              style: ElevatedButton.styleFrom(
                backgroundColor: const Color(0xFFD97706),
                foregroundColor: Colors.white,
              ),
              child: const Text('اعتماد وحفظ قرار المالك ⚖️'),
            ),
          ],
        ),
      ),
    );

    if (confirmed == true) {
      try {
        await ApiClient.instance.put(
          'outstock/owner/complaints/${c["id"]}/status',
          data: {
            'status': decisionStatus,
            'ownerReply': responseController.text.trim(),
          },
        );
        _loadComplaints();
        if (mounted) {
          ScaffoldMessenger.of(context).showSnackBar(
            const SnackBar(
              content: Text('✅ تم حفظ قرار واعتماد المالك بنجاح'),
              backgroundColor: Colors.green,
            ),
          );
        }
      } catch (e) {
        if (mounted) {
          ScaffoldMessenger.of(context).showSnackBar(
            SnackBar(
              content: Text('تعذر حفظ قرار المالك: $e'),
              backgroundColor: Colors.red,
            ),
          );
        }
      }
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

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final user = ref.watch(authProvider).user;
    final canProcurementReply =
        user?.isProcurementManager == true ||
        user?.isProcurementTeamMember == true ||
        user?.isOwner == true;
    final canOwnerReply = user?.isOwner == true;

    final filtered = _complaints.where((c) {
      if (_statusFilter == 'pending') return c['status'] != 'resolved';
      if (_statusFilter == 'resolved') return c['status'] == 'resolved';
      return true;
    }).toList();

    return Scaffold(
      backgroundColor: isDark
          ? const Color(0xFF0F172A)
          : const Color(0xFFF8FAFC),
      appBar: AppBar(
        title: const Text('شكاوى الفروع وتصعيد النواقص 🚨'),
        centerTitle: false,
        actions: [
          IconButton(
            icon: const Icon(Icons.refresh_rounded),
            onPressed: _loadComplaints,
          ),
        ],
      ),
      body: Column(
        children: [
          // شريط الفلترة
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
            child: Row(
              children: [
                ChoiceChip(
                  label: Text('الكل (${_complaints.length})'),
                  selected: _statusFilter == 'all',
                  onSelected: (_) => setState(() => _statusFilter = 'all'),
                ),
                const SizedBox(width: 8),
                ChoiceChip(
                  label: Text(
                    'قيد المتابعة (${_complaints.where((c) => c['status'] != 'resolved').length})',
                  ),
                  selected: _statusFilter == 'pending',
                  selectedColor: Colors.red.withValues(alpha: 0.15),
                  onSelected: (_) => setState(() => _statusFilter = 'pending'),
                ),
                const SizedBox(width: 8),
                ChoiceChip(
                  label: Text(
                    'تم الحل (${_complaints.where((c) => c['status'] == 'resolved').length})',
                  ),
                  selected: _statusFilter == 'resolved',
                  selectedColor: Colors.green.withValues(alpha: 0.15),
                  onSelected: (_) => setState(() => _statusFilter = 'resolved'),
                ),
              ],
            ),
          ),

          // قائمة الشكاوى
          Expanded(
            child: _isLoading
                ? const Center(child: CircularProgressIndicator())
                : filtered.isEmpty
                ? Center(
                    child: Column(
                      mainAxisAlignment: MainAxisAlignment.center,
                      children: [
                        Icon(
                          Icons.verified_rounded,
                          size: 48,
                          color: Colors.green.withValues(alpha: 0.4),
                        ),
                        const SizedBox(height: 12),
                        const Text(
                          'لا توجد شكاوى في هذا القسم حالياً',
                          style: TextStyle(fontSize: 13, color: Colors.grey),
                        ),
                      ],
                    ),
                  )
                : RefreshIndicator(
                    onRefresh: _loadComplaints,
                    child: ListView.separated(
                      padding: const EdgeInsets.all(14),
                      itemCount: filtered.length,
                      separatorBuilder: (_, _) => const SizedBox(height: 12),
                      itemBuilder: (ctx, i) {
                        final c = filtered[i];
                        final isResolved = c['status'] == 'resolved';
                        final hasProcurementReply =
                            c['procurement_reply'] != null &&
                            c['procurement_reply'].toString().trim().isNotEmpty;
                        final hasOwnerReply =
                            c['owner_reply'] != null &&
                            c['owner_reply'].toString().trim().isNotEmpty;

                        final rawItems = c['order_items'];
                        List<dynamic> itemsList = [];
                        if (rawItems is List) {
                          itemsList = rawItems;
                        }

                        return Container(
                          padding: const EdgeInsets.all(14),
                          decoration: BoxDecoration(
                            color: isDark
                                ? const Color(0xFF1E293B)
                                : Colors.white,
                            borderRadius: BorderRadius.circular(16),
                            border: Border.all(
                              color: isResolved
                                  ? Colors.green.withValues(alpha: 0.35)
                                  : Colors.red.withValues(alpha: 0.35),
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
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              // هيدر الشكوى: الفرع، الحالة، والتاريخ
                              Row(
                                mainAxisAlignment:
                                    MainAxisAlignment.spaceBetween,
                                children: [
                                  Row(
                                    children: [
                                      Container(
                                        padding: const EdgeInsets.symmetric(
                                          horizontal: 8,
                                          vertical: 3,
                                        ),
                                        decoration: BoxDecoration(
                                          color:
                                              (isResolved
                                                      ? Colors.green
                                                      : Colors.red)
                                                  .withValues(alpha: 0.12),
                                          borderRadius: BorderRadius.circular(
                                            6,
                                          ),
                                        ),
                                        child: Text(
                                          isResolved
                                              ? 'تم الحل والاعتماد ✅'
                                              : (hasProcurementReply
                                                    ? 'بانتظار قرار المالك ⚖️'
                                                    : 'بانتظار الرد ⏳'),
                                          style: TextStyle(
                                            fontSize: 11,
                                            fontWeight: FontWeight.bold,
                                            color: isResolved
                                                ? Colors.green
                                                : Colors.red,
                                          ),
                                        ),
                                      ),
                                      const SizedBox(width: 8),
                                      Text(
                                        c['branch_name'] ?? 'فرع الصيدلية',
                                        style: const TextStyle(
                                          fontWeight: FontWeight.bold,
                                          fontSize: 13,
                                        ),
                                      ),
                                    ],
                                  ),
                                  Text(
                                    _formatDateTime(c['created_at']),
                                    style: const TextStyle(
                                      fontSize: 10,
                                      color: Colors.grey,
                                      fontWeight: FontWeight.w500,
                                    ),
                                  ),
                                ],
                              ),
                              const SizedBox(height: 6),

                              // نوع الشكوى ورقم الطلب
                              Wrap(
                                spacing: 6,
                                runSpacing: 4,
                                crossAxisAlignment: WrapCrossAlignment.center,
                                children: [
                                  Container(
                                    padding: const EdgeInsets.symmetric(
                                      horizontal: 6,
                                      vertical: 2,
                                    ),
                                    decoration: BoxDecoration(
                                      color: c['order_type'] == 'branch'
                                          ? const Color(0xFFE0F2FE)
                                          : const Color(0xFFF1F5F9),
                                      borderRadius: BorderRadius.circular(6),
                                    ),
                                    child: Text(
                                      c['order_type'] == 'branch'
                                          ? '📦 طلب فرع'
                                          : '👤 طلب عميل',
                                      style: TextStyle(
                                        fontSize: 10,
                                        fontWeight: FontWeight.bold,
                                        color: c['order_type'] == 'branch'
                                            ? const Color(0xFF0369A1)
                                            : const Color(0xFF475569),
                                      ),
                                    ),
                                  ),
                                  Container(
                                    padding: const EdgeInsets.symmetric(
                                      horizontal: 6,
                                      vertical: 2,
                                    ),
                                    decoration: BoxDecoration(
                                      color: Colors.orange.withValues(
                                        alpha: 0.15,
                                      ),
                                      borderRadius: BorderRadius.circular(6),
                                    ),
                                    child: Text(
                                      c['complaint_type'] == 'delayed_response'
                                          ? '⏳ تأخر الرد على الطلب'
                                          : c['complaint_type'] == 'wrong_quantity'
                                              ? '📦 نقص أو اختلاف الكمية'
                                              : c['complaint_type'] == 'urgent_branch_need'
                                                  ? '🚨 احتياج عاجل للفرع'
                                                  : '⚠️ الصنف لم يتوفر بعد الموافقة',
                                      style: const TextStyle(
                                        fontSize: 10,
                                        fontWeight: FontWeight.bold,
                                        color: Colors.deepOrange,
                                      ),
                                    ),
                                  ),
                                  if (c['order_number'] != null)
                                    Text(
                                      'طلب #${c['order_number']}',
                                      style: const TextStyle(
                                        fontSize: 11,
                                        fontWeight: FontWeight.bold,
                                        color: Color(0xFF0284C7),
                                      ),
                                    ),
                                  if (hasOwnerReply &&
                                      c['procurement_seen_owner_reply_at'] ==
                                          null)
                                    Container(
                                      padding: const EdgeInsets.symmetric(
                                        horizontal: 6,
                                        vertical: 2,
                                      ),
                                      decoration: BoxDecoration(
                                        color: const Color(0xFF7C3AED),
                                        borderRadius: BorderRadius.circular(6),
                                      ),
                                      child: const Text(
                                        '👑 رد جديد من المالك',
                                        style: TextStyle(
                                          fontSize: 9.5,
                                          fontWeight: FontWeight.bold,
                                          color: Colors.white,
                                        ),
                                      ),
                                    ),
                                  if (c['pharmacist_name'] != null)
                                    Text(
                                      'الصيدلي: ${c['pharmacist_name']}',
                                      style: const TextStyle(
                                        fontSize: 10.5,
                                        color: Colors.blueGrey,
                                      ),
                                    ),
                                ],
                              ),

                              if (c['customer_name'] != null &&
                                  c['customer_name'].toString().isNotEmpty) ...[
                                const SizedBox(height: 6),
                                Text(
                                  'العميل: ${c['customer_name']} (${c['customer_phone'] ?? ""})',
                                  style: const TextStyle(
                                    fontSize: 11,
                                    color: Colors.blueGrey,
                                  ),
                                ),
                              ],

                              // أصناف الطلب الشاكي
                              if (itemsList.isNotEmpty) ...[
                                const SizedBox(height: 8),
                                Container(
                                  padding: const EdgeInsets.all(8),
                                  decoration: BoxDecoration(
                                    color: isDark
                                        ? const Color(0xFF0F172A)
                                        : const Color(0xFFF8FAFC),
                                    borderRadius: BorderRadius.circular(8),
                                    border: Border.all(
                                      color: Colors.grey.withValues(alpha: 0.2),
                                    ),
                                  ),
                                  child: Column(
                                    crossAxisAlignment:
                                        CrossAxisAlignment.start,
                                    children: [
                                      const Text(
                                        'أصناف الطلب المعني بالشكوى:',
                                        style: TextStyle(
                                          fontSize: 10.5,
                                          fontWeight: FontWeight.bold,
                                          color: Colors.grey,
                                        ),
                                      ),
                                      const SizedBox(height: 4),
                                      ...itemsList.map(
                                        (itm) => Padding(
                                          padding: const EdgeInsets.symmetric(
                                            vertical: 2,
                                          ),
                                          child: Row(
                                            children: [
                                              Text(
                                                itm['item_type'] == 'cosmetics'
                                                    ? '💄'
                                                    : '💊',
                                                style: const TextStyle(
                                                  fontSize: 12,
                                                ),
                                              ),
                                              const SizedBox(width: 6),
                                              Expanded(
                                                child: Text(
                                                  '${itm['medication_name']} (${itm['quantity']} ${itm['unit_type'] ?? "علبة"})',
                                                  style: const TextStyle(
                                                    fontSize: 11,
                                                    fontWeight: FontWeight.bold,
                                                  ),
                                                ),
                                              ),
                                              if (itm['item_status'] != null)
                                                Text(
                                                  itm['item_status'].toString(),
                                                  style: const TextStyle(
                                                    fontSize: 10,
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

                              // نص وملاحظات الشكوى
                              const SizedBox(height: 8),
                              Container(
                                width: double.infinity,
                                padding: const EdgeInsets.all(10),
                                decoration: BoxDecoration(
                                  color: Colors.red.withValues(alpha: 0.05),
                                  borderRadius: BorderRadius.circular(8),
                                  border: Border.all(
                                    color: Colors.red.withValues(alpha: 0.15),
                                  ),
                                ),
                                child: Text(
                                  c['notes'] ??
                                      c['complaint_text'] ??
                                      'بدون نص تفصيلي مدون',
                                  style: const TextStyle(
                                    fontSize: 12,
                                    height: 1.4,
                                  ),
                                ),
                              ),

                              // رد وتوضيح إدارة المشتريات
                              if (hasProcurementReply) ...[
                                const SizedBox(height: 8),
                                Container(
                                  width: double.infinity,
                                  padding: const EdgeInsets.all(10),
                                  decoration: BoxDecoration(
                                    color: Colors.blue.withValues(alpha: 0.08),
                                    borderRadius: BorderRadius.circular(10),
                                    border: Border.all(
                                      color: Colors.blue.withValues(
                                        alpha: 0.25,
                                      ),
                                    ),
                                  ),
                                  child: Column(
                                    crossAxisAlignment:
                                        CrossAxisAlignment.start,
                                    children: [
                                      Row(
                                        mainAxisAlignment:
                                            MainAxisAlignment.spaceBetween,
                                        children: [
                                          Row(
                                            children: [
                                              const Icon(
                                                Icons.support_agent_rounded,
                                                color: Colors.blue,
                                                size: 16,
                                              ),
                                              const SizedBox(width: 6),
                                              Text(
                                                'رد المشتريات (${c['procurement_responder_name'] ?? "مدير المشتريات"}):',
                                                style: const TextStyle(
                                                  fontSize: 11,
                                                  fontWeight: FontWeight.bold,
                                                  color: Colors.blue,
                                                ),
                                              ),
                                            ],
                                          ),
                                          Text(
                                            _formatDateTime(
                                              c['procurement_replied_at'],
                                            ),
                                            style: const TextStyle(
                                              fontSize: 9.5,
                                              color: Colors.grey,
                                            ),
                                          ),
                                        ],
                                      ),
                                      const SizedBox(height: 4),
                                      Text(
                                        c['procurement_reply'],
                                        style: const TextStyle(
                                          fontSize: 11.5,
                                          color: Color(0xFF0F172A),
                                          fontWeight: FontWeight.w500,
                                        ),
                                      ),
                                    ],
                                  ),
                                ),
                              ],

                              // قرار واعتماد المالك الرسمي
                              if (hasOwnerReply) ...[
                                const SizedBox(height: 8),
                                Container(
                                  width: double.infinity,
                                  padding: const EdgeInsets.all(10),
                                  decoration: BoxDecoration(
                                    color: Colors.amber.withValues(alpha: 0.08),
                                    borderRadius: BorderRadius.circular(10),
                                    border: Border.all(
                                      color: Colors.amber.withValues(
                                        alpha: 0.3,
                                      ),
                                    ),
                                  ),
                                  child: Column(
                                    crossAxisAlignment:
                                        CrossAxisAlignment.start,
                                    children: [
                                      Row(
                                        mainAxisAlignment:
                                            MainAxisAlignment.spaceBetween,
                                        children: [
                                          const Row(
                                            children: [
                                              Icon(
                                                Icons.gavel_rounded,
                                                color: Color(0xFFD97706),
                                                size: 16,
                                              ),
                                              SizedBox(width: 6),
                                              Text(
                                                'قرار وتوجيهات المالك الرسمي 👑:',
                                                style: TextStyle(
                                                  fontSize: 11,
                                                  fontWeight: FontWeight.bold,
                                                  color: Color(0xFFD97706),
                                                ),
                                              ),
                                            ],
                                          ),
                                          Text(
                                            _formatDateTime(
                                              c['owner_replied_at'],
                                            ),
                                            style: const TextStyle(
                                              fontSize: 9.5,
                                              color: Colors.grey,
                                            ),
                                          ),
                                        ],
                                      ),
                                      const SizedBox(height: 4),
                                      Text(
                                        c['owner_reply'],
                                        style: const TextStyle(
                                          fontSize: 11.5,
                                          color: Color(0xFF0F172A),
                                          fontWeight: FontWeight.w600,
                                        ),
                                      ),
                                      if (c['procurement_seen_owner_reply_at'] ==
                                              null &&
                                          canProcurementReply &&
                                          !canOwnerReply) ...[
                                        const SizedBox(height: 6),
                                        Align(
                                          alignment: Alignment.centerLeft,
                                          child: TextButton.icon(
                                            onPressed: () async {
                                              try {
                                                await ApiClient.instance.post(
                                                  'outstock/procurement/complaints/${c["id"]}/ack-owner-reply',
                                                  data: {},
                                                );
                                                _loadComplaints();
                                              } catch (_) {}
                                            },
                                            icon: const Icon(
                                              Icons.done_all_rounded,
                                              size: 14,
                                              color: Color(0xFF7C3AED),
                                            ),
                                            label: const Text(
                                              'تم الاطلاع على رد المالك ✅',
                                              style: TextStyle(
                                                fontSize: 10.5,
                                                fontWeight: FontWeight.bold,
                                                color: Color(0xFF7C3AED),
                                              ),
                                            ),
                                          ),
                                        ),
                                      ],
                                    ],
                                  ),
                                ),
                              ],

                              // أزرار الإجراء والرد وفق الصلاحيات المحددة
                              const SizedBox(height: 12),
                              Wrap(
                                spacing: 8,
                                runSpacing: 6,
                                children: [
                                  if (canProcurementReply)
                                    ElevatedButton.icon(
                                      onPressed: () => _respondAsProcurement(c),
                                      style: ElevatedButton.styleFrom(
                                        backgroundColor: const Color(
                                          0xFF0284C7,
                                        ),
                                        foregroundColor: Colors.white,
                                        padding: const EdgeInsets.symmetric(
                                          horizontal: 10,
                                          vertical: 5,
                                        ),
                                        shape: RoundedRectangleBorder(
                                          borderRadius: BorderRadius.circular(
                                            8,
                                          ),
                                        ),
                                      ),
                                      icon: const Icon(
                                        Icons.reply_rounded,
                                        size: 14,
                                      ),
                                      label: Text(
                                        hasProcurementReply
                                            ? 'تعديل رد المشتريات 💬'
                                            : 'رد إدارة المشتريات 💬',
                                        style: const TextStyle(fontSize: 11),
                                      ),
                                    ),
                                  if (canOwnerReply)
                                    ElevatedButton.icon(
                                      onPressed: () => _respondAsOwner(c),
                                      style: ElevatedButton.styleFrom(
                                        backgroundColor: const Color(
                                          0xFFD97706,
                                        ),
                                        foregroundColor: Colors.white,
                                        padding: const EdgeInsets.symmetric(
                                          horizontal: 10,
                                          vertical: 5,
                                        ),
                                        shape: RoundedRectangleBorder(
                                          borderRadius: BorderRadius.circular(
                                            8,
                                          ),
                                        ),
                                      ),
                                      icon: const Icon(
                                        Icons.gavel_rounded,
                                        size: 14,
                                      ),
                                      label: Text(
                                        hasOwnerReply
                                            ? 'تعديل قرار المالك ⚖️'
                                            : 'اعتماد وقرار المالك ⚖️',
                                        style: const TextStyle(fontSize: 11),
                                      ),
                                    ),
                                ],
                              ),
                            ],
                          ),
                        );
                      },
                    ),
                  ),
          ),
        ],
      ),
    );
  }
}
