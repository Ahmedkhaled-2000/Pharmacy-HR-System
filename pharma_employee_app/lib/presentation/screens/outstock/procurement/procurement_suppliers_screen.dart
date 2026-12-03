import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../../../core/network/api_client.dart';

class ProcurementSuppliersScreen extends ConsumerStatefulWidget {
  const ProcurementSuppliersScreen({super.key});

  @override
  ConsumerState<ProcurementSuppliersScreen> createState() =>
      _ProcurementSuppliersScreenState();
}

class _ProcurementSuppliersScreenState
    extends ConsumerState<ProcurementSuppliersScreen> {
  bool _isLoading = true;
  List<Map<String, dynamic>> _suppliers = [];
  String _searchQuery = '';

  @override
  void initState() {
    super.initState();
    _loadSuppliers();
  }

  Future<void> _loadSuppliers() async {
    setState(() => _isLoading = true);
    try {
      final res = await ApiClient.instance.get('outstock/suppliers');
      if (res.statusCode == 200 && res.data != null) {
        final list = res.data['suppliers'] ?? res.data;
        if (mounted && list is List) {
          setState(() {
            _suppliers = List<Map<String, dynamic>>.from(list);
            _isLoading = false;
          });
          return;
        }
      }
    } catch (_) {}
    if (mounted) setState(() => _isLoading = false);
  }

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final filtered = _suppliers.where((s) {
      final name = (s['name'] ?? s['supplier_name'] ?? '')
          .toString()
          .toLowerCase();
      final phone = (s['phone'] ?? '').toString();
      final q = _searchQuery.toLowerCase();
      return name.contains(q) || phone.contains(q);
    }).toList();

    return Scaffold(
      backgroundColor: isDark
          ? const Color(0xFF0F172A)
          : const Color(0xFFF8FAFC),
      appBar: AppBar(
        title: const Row(
          children: [
            Icon(Icons.business_rounded, color: Color(0xFF0284C7), size: 22),
            SizedBox(width: 8),
            Text(
              'سجل الموردين وفواتير الشراء',
              style: TextStyle(fontSize: 15, fontWeight: FontWeight.bold),
            ),
          ],
        ),
        actions: [
          IconButton(
            tooltip: 'تحديث',
            icon: const Icon(Icons.refresh_rounded),
            onPressed: _loadSuppliers,
          ),
        ],
      ),
      body: Column(
        children: [
          // Search Bar
          Padding(
            padding: const EdgeInsets.all(16),
            child: TextField(
              decoration: InputDecoration(
                hintText: 'بحث باسم المورد، الشركة، أو رقم الهاتف...',
                prefixIcon: const Icon(Icons.search_rounded, size: 20),
                contentPadding: const EdgeInsets.symmetric(vertical: 8),
                border: OutlineInputBorder(
                  borderRadius: BorderRadius.circular(12),
                ),
                filled: true,
                fillColor: isDark ? const Color(0xFF1E293B) : Colors.white,
              ),
              onChanged: (val) => setState(() => _searchQuery = val),
            ),
          ),

          // Suppliers List
          Expanded(
            child: _isLoading
                ? const Center(child: CircularProgressIndicator())
                : filtered.isEmpty
                ? Center(
                    child: Text(
                      'لا يوجد موردون مسجلون يطابقون البحث',
                      style: TextStyle(
                        color: isDark ? Colors.white60 : Colors.grey,
                      ),
                    ),
                  )
                : RefreshIndicator(
                    onRefresh: _loadSuppliers,
                    child: ListView.separated(
                      padding: const EdgeInsets.fromLTRB(16, 0, 16, 16),
                      itemCount: filtered.length,
                      separatorBuilder: (_, _) => const SizedBox(height: 10),
                      itemBuilder: (ctx, i) {
                        final s = filtered[i];
                        final name =
                            s['name'] ?? s['supplier_name'] ?? 'مورد أدوية';
                        final phone = (s['phone'] ?? '').toString();
                        final discount = s['default_discount'] ?? 0;
                        final balance = s['current_balance'] ?? 0;

                        return Container(
                          padding: const EdgeInsets.all(14),
                          decoration: BoxDecoration(
                            color: isDark
                                ? const Color(0xFF1E293B)
                                : Colors.white,
                            borderRadius: BorderRadius.circular(16),
                            border: Border.all(
                              color: isDark
                                  ? Colors.white12
                                  : const Color(0xFFE2E8F0),
                            ),
                          ),
                          child: Row(
                            children: [
                              Container(
                                width: 44,
                                height: 44,
                                decoration: BoxDecoration(
                                  color: const Color(0xFF0284C7)
                                      .withValues(alpha: 0.12),
                                  borderRadius: BorderRadius.circular(12),
                                ),
                                child: const Center(
                                  child: Text(
                                    '🏢',
                                    style: TextStyle(fontSize: 20),
                                  ),
                                ),
                              ),
                              const SizedBox(width: 12),
                              Expanded(
                                child: Column(
                                  crossAxisAlignment: CrossAxisAlignment.start,
                                  children: [
                                    Text(
                                      name,
                                      style: const TextStyle(
                                        fontWeight: FontWeight.bold,
                                        fontSize: 13.5,
                                      ),
                                    ),
                                    const SizedBox(height: 3),
                                    Text(
                                      phone.isNotEmpty
                                          ? 'هاتف: $phone'
                                          : 'لا يوجد هاتف مسجل',
                                      style: const TextStyle(
                                        fontSize: 11,
                                        color: Colors.grey,
                                      ),
                                    ),
                                    if (discount > 0)
                                      Text(
                                        'نسبة الخصم المعتمدة: $discount%',
                                        style: const TextStyle(
                                          fontSize: 11,
                                          color: Color(0xFF10B981),
                                          fontWeight: FontWeight.bold,
                                        ),
                                      ),
                                  ],
                                ),
                              ),
                              if (phone.isNotEmpty) ...[
                                IconButton(
                                  icon: const Icon(
                                    Icons.call_rounded,
                                    color: Colors.green,
                                    size: 20,
                                  ),
                                  onPressed: () =>
                                      launchUrl(Uri.parse('tel:$phone')),
                                ),
                                IconButton(
                                  icon: const Icon(
                                    Icons.chat_rounded,
                                    color: Color(0xFF25D366),
                                    size: 20,
                                  ),
                                  onPressed: () => launchUrl(
                                    Uri.parse('https://wa.me/2$phone'),
                                  ),
                                ),
                              ],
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
