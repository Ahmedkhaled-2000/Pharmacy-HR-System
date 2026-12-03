import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:url_launcher/url_launcher.dart';
import 'package:pharma_employee_app/core/constants/app_colors.dart';
import 'package:pharma_employee_app/presentation/providers/auth_provider.dart';
import 'package:pharma_employee_app/presentation/providers/outstock/outstock_workspace_provider.dart';
import 'package:pharma_employee_app/presentation/providers/outstock/pharmacy_orders_provider.dart';
import '../new_customer_order_sheet.dart';

class RestockedItemsSection extends ConsumerStatefulWidget {
  const RestockedItemsSection({super.key});

  @override
  ConsumerState<RestockedItemsSection> createState() =>
      _RestockedItemsSectionState();
}

class _RestockedItemsSectionState extends ConsumerState<RestockedItemsSection> {
  final _searchController = TextEditingController();
  String _activeTab = 'all'; // 'all' | 'pending' | 'contacted' | 'ordered'
  bool _isLoading = false;
  List<Map<String, dynamic>> _items = [];

  @override
  void initState() {
    super.initState();
    _loadRestockedItems();
  }

  @override
  void dispose() {
    _searchController.dispose();
    super.dispose();
  }

  Future<void> _loadRestockedItems() async {
    setState(() => _isLoading = true);
    final user = ref.read(authProvider).user;
    final currentWs = ref.read(outstockWorkspaceProvider).currentWorkspace;
    final branchId = currentWs?.assignedBranchId ?? user?.assignedOutstockBranchId ?? user?.branchId;
    try {
      final repo = ref.read(outstockRepositoryProvider);
      final list = await repo.getRestockedItems(
        branchId: branchId,
        search: _searchController.text.trim(),
        status: _activeTab == 'all' ? null : _activeTab,
      );
      if (mounted) setState(() => _items = list);
    } catch (_) {
    } finally {
      if (mounted) setState(() => _isLoading = false);
    }
  }

  Future<void> _markContacted(String id) async {
    try {
      final repo = ref.read(outstockRepositoryProvider);
      final ok = await repo.markRestockedContacted(id);
      if (ok && mounted) {
        _loadRestockedItems();
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(backgroundColor: Colors.green, content: Text('✅ تم تسجيل التواصل مع العميل بنجاح')),
        );
      }
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('خطأ: $e')));
      }
    }
  }

  void _callCustomer(String phone) async {
    final cleanPhone = phone.replaceAll(RegExp(r'\D'), '');
    final url = Uri.parse('tel:$cleanPhone');
    if (await canLaunchUrl(url)) {
      await launchUrl(url);
    }
  }

  void _whatsappCustomer(String phone, String medName) async {
    final cleanPhone = phone.replaceAll(RegExp(r'\D'), '');
    final user = ref.read(authProvider).user;
    final bName = user?.branchName ?? 'صيدليات مداواة';
    final msg = Uri.encodeComponent(
      'مرحباً بك عميلنا العزيز من $bName،\nيسعدنا إبلاغك بأن صنف ($medName) الذي سبق لك السؤال عنه قد توفر مجدداً في الصيدلية الآن! يمكنك حجزه أو الاستلام مباشرة. أهلاً بك!',
    );
    final url = Uri.parse('https://wa.me/2$cleanPhone?text=$msg');
    if (await canLaunchUrl(url)) {
      await launchUrl(url, mode: LaunchMode.externalApplication);
    }
  }

  void _openNewCustomerOrder([Map<String, dynamic>? item]) {
    showModalBottomSheet(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.transparent,
      builder: (_) => Padding(
        padding: EdgeInsets.only(
          bottom: MediaQuery.of(context).viewInsets.bottom,
        ),
        child: FractionallySizedBox(
          heightFactor: 0.94,
          child: NewCustomerOrderSheet(
            prefilledData: item != null
                ? {
                    'phone': item['customer_phone'] ?? item['customerPhone'],
                    'name': item['customer_name'] ?? item['customerName'],
                    'medicationName':
                        item['medication_name'] ?? item['medicationName'],
                    'price': item['price'] ?? item['public_price'],
                    'notes': 'طلب صنف بعد إشعار إعادة التوفر ☀️',
                  }
                : null,
          ),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;

    final totalCount = _items.length;
    final contactedCount = _items.where((i) => i['is_contacted'] == true || i['isContacted'] == true).length;
    final pendingCount = totalCount - contactedCount;
    final rate = totalCount > 0 ? ((contactedCount / totalCount) * 100).toStringAsFixed(0) : '0';

    return Column(
      children: [
        // كروت المؤشرات الحيوية الإحصائية
        Container(
          padding: const EdgeInsets.fromLTRB(16, 12, 16, 10),
          color: isDark ? const Color(0xFF1E293B) : Colors.white,
          child: Column(
            children: [
              Row(
                children: [
                  _buildKpiCard('الأصناف المتاحة', '$totalCount', const Color(0xFF0284C7), Icons.inventory_2_rounded),
                  const SizedBox(width: 8),
                  _buildKpiCard('تم التواصل', '$contactedCount', Colors.green, Icons.check_circle_rounded),
                  const SizedBox(width: 8),
                  _buildKpiCard('بانتظار التواصل', '$pendingCount', Colors.orange, Icons.phone_callback_rounded),
                  const SizedBox(width: 8),
                  _buildKpiCard('نسبة النجاح', '$rate%', Colors.purple, Icons.trending_up_rounded),
                ],
              ),
              const SizedBox(height: 10),

              // حقل البحث
              TextField(
                controller: _searchController,
                decoration: InputDecoration(
                  hintText: 'بحث باسم الصنف، العميل، أو رقم الهاتف...',
                  hintStyle: const TextStyle(fontSize: 11),
                  prefixIcon: const Icon(Icons.search_rounded, size: 18),
                  suffixIcon: _searchController.text.isNotEmpty
                      ? IconButton(
                          icon: const Icon(Icons.clear_rounded, size: 16),
                          onPressed: () {
                            _searchController.clear();
                            _loadRestockedItems();
                          },
                        )
                      : null,
                  contentPadding: const EdgeInsets.symmetric(vertical: 6),
                  border: OutlineInputBorder(borderRadius: BorderRadius.circular(10)),
                  filled: true,
                  fillColor: isDark ? const Color(0xFF0F172A) : const Color(0xFFF8FAFC),
                ),
                onChanged: (_) => _loadRestockedItems(),
              ),
              const SizedBox(height: 8),

              // تبويبات الفلاتر
              SingleChildScrollView(
                scrollDirection: Axis.horizontal,
                child: Row(
                  children: [
                    _buildFilterTab('الكل ($totalCount)', 'all'),
                    const SizedBox(width: 6),
                    _buildFilterTab('بانتظار التواصل ($pendingCount) ⏳', 'pending'),
                    const SizedBox(width: 6),
                    _buildFilterTab('تم التواصل ($contactedCount) ✅', 'contacted'),
                  ],
                ),
              ),
            ],
          ),
        ),

        // قائمة البطاقات
        Expanded(
          child: _isLoading
              ? const Center(child: CircularProgressIndicator())
              : _items.isEmpty
                  ? Center(
                      child: Column(
                        mainAxisAlignment: MainAxisAlignment.center,
                        children: [
                          Icon(Icons.published_with_changes_rounded, size: 50, color: Colors.grey.withValues(alpha: 0.3)),
                          const SizedBox(height: 10),
                          const Text('لا توجد أصناف أعيد توافرها حالياً', style: TextStyle(fontSize: 12.5, color: Colors.grey)),
                        ],
                      ),
                    )
                  : RefreshIndicator(
                      onRefresh: _loadRestockedItems,
                      child: ListView.separated(
                        padding: const EdgeInsets.all(12),
                        itemCount: _items.length,
                        separatorBuilder: (_, _) => const SizedBox(height: 8),
                        itemBuilder: (context, index) {
                          final itm = _items[index];
                          return _buildRestockedCard(context, itm, isDark);
                        },
                      ),
                    ),
        ),
      ],
    );
  }

  Widget _buildKpiCard(String title, String value, Color color, IconData icon) {
    return Expanded(
      child: Container(
        padding: const EdgeInsets.symmetric(vertical: 8, horizontal: 6),
        decoration: BoxDecoration(
          color: color.withValues(alpha: 0.08),
          borderRadius: BorderRadius.circular(10),
          border: Border.all(color: color.withValues(alpha: 0.2)),
        ),
        child: Column(
          children: [
            Icon(icon, size: 16, color: color),
            const SizedBox(height: 2),
            Text(value, style: TextStyle(fontSize: 13, fontWeight: FontWeight.bold, color: color)),
            Text(title, style: const TextStyle(fontSize: 9.5, color: Colors.grey), maxLines: 1),
          ],
        ),
      ),
    );
  }

  Widget _buildFilterTab(String label, String value) {
    final isSelected = _activeTab == value;
    return ChoiceChip(
      label: Text(label, style: TextStyle(fontSize: 11, fontWeight: isSelected ? FontWeight.bold : FontWeight.normal)),
      selected: isSelected,
      selectedColor: const Color(0xFF14B8A6).withValues(alpha: 0.2),
      onSelected: (_) {
        setState(() => _activeTab = value);
        _loadRestockedItems();
      },
    );
  }

  Widget _buildRestockedCard(BuildContext context, Map<String, dynamic> itm, bool isDark) {
    final medName = itm['medication_name'] ?? itm['medicationName'] ?? 'صنف متوفر';
    final custName = itm['customer_name'] ?? itm['customerName'] ?? 'عميل مهتم';
    final custPhone = itm['customer_phone'] ?? itm['customerPhone'] ?? '';
    final isContacted = itm['is_contacted'] == true || itm['isContacted'] == true;
    final id = itm['id']?.toString() ?? '';

    return Container(
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: isDark ? const Color(0xFF1E293B) : Colors.white,
        borderRadius: BorderRadius.circular(14),
        border: Border.all(
          color: isContacted ? Colors.green.withValues(alpha: 0.3) : const Color(0xFF14B8A6).withValues(alpha: 0.3),
        ),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Text(medName, style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 13)),
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
                decoration: BoxDecoration(
                  color: (isContacted ? Colors.green : Colors.teal).withValues(alpha: 0.12),
                  borderRadius: BorderRadius.circular(6),
                ),
                child: Text(
                  isContacted ? 'تم التواصل ✅' : 'متوفر للتواصل 🌟',
                  style: TextStyle(
                    fontSize: 10.5,
                    fontWeight: FontWeight.bold,
                    color: isContacted ? Colors.green : Colors.teal,
                  ),
                ),
              ),
            ],
          ),
          const SizedBox(height: 6),

          Text('العميل: $custName ($custPhone)', style: const TextStyle(fontSize: 11.5, color: Colors.blueGrey)),
          if (itm['procurement_notes'] != null || itm['notes'] != null) ...[
            const SizedBox(height: 4),
            Text(
              'ملاحظات المشتريات: ${itm['procurement_notes'] ?? itm['notes']}',
              style: const TextStyle(fontSize: 11, color: Colors.grey),
            ),
          ],
          const Divider(height: 14),

          // إجراءات التواصل
          Row(
            children: [
              if (custPhone.isNotEmpty) ...[
                IconButton.filledTonal(
                  tooltip: 'واتساب العميل',
                  style: IconButton.styleFrom(backgroundColor: const Color(0xFF25D366).withValues(alpha: 0.15)),
                  icon: const Icon(Icons.chat_rounded, color: Color(0xFF25D366), size: 18),
                  onPressed: () => _whatsappCustomer(custPhone, medName),
                ),
                const SizedBox(width: 6),
                IconButton.filledTonal(
                  tooltip: 'اتصال هاتفي',
                  style: IconButton.styleFrom(backgroundColor: Colors.blue.withValues(alpha: 0.15)),
                  icon: const Icon(Icons.phone_rounded, color: Colors.blue, size: 18),
                  onPressed: () => _callCustomer(custPhone),
                ),
                const SizedBox(width: 8),
              ],
              if (!isContacted)
                OutlinedButton.icon(
                  onPressed: () => _markContacted(id),
                  icon: const Icon(Icons.check_rounded, size: 14),
                  label: const Text('تم التواصل', style: TextStyle(fontSize: 11)),
                ),
              const Spacer(),
              ElevatedButton.icon(
                onPressed: () => _openNewCustomerOrder(itm),
                style: ElevatedButton.styleFrom(
                  backgroundColor: AppColors.primary,
                  foregroundColor: Colors.white,
                  padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
                  shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
                ),
                icon: const Icon(Icons.add_shopping_cart_rounded, size: 15),
                label: const Text('طلب جديد +', style: TextStyle(fontSize: 11.5, fontWeight: FontWeight.bold)),
              ),
            ],
          ),
        ],
      ),
    );
  }
}
