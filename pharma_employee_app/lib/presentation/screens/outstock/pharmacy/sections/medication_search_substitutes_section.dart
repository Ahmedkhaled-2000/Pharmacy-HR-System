import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../../../../core/constants/app_colors.dart';
import '../../../../../data/models/outstock/outstock_medication_model.dart';
import '../../../../../data/models/outstock/outstock_order_model.dart';
import '../../../../providers/outstock/pharmacy_orders_provider.dart';
import '../new_branch_stock_order_sheet.dart';
import '../new_customer_order_sheet.dart';

/// 🔍💊 صفحة البحث عن الأصناف والبدائل الدوائية (AI Drug Eye & Catalog)
class MedicationSearchSubstitutesSection extends ConsumerStatefulWidget {
  const MedicationSearchSubstitutesSection({super.key});

  @override
  ConsumerState<MedicationSearchSubstitutesSection> createState() =>
      _MedicationSearchSubstitutesSectionState();
}

class _MedicationSearchSubstitutesSectionState
    extends ConsumerState<MedicationSearchSubstitutesSection> {
  final _searchController = TextEditingController();
  final ScrollController _suggestionsScrollController = ScrollController();

  bool _isSearching = false;
  bool _isLoadingSubstitutes = false;
  Timer? _debounce;
  List<OutstockMedicationModel> _suggestions = [];

  Map<String, dynamic>? _selectedMedData;
  List<Map<String, dynamic>> _substitutesList = [];
  String? _genericName;
  String? _errorMessage;

  @override
  void dispose() {
    _debounce?.cancel();
    _searchController.dispose();
    _suggestionsScrollController.dispose();
    super.dispose();
  }

  void _onSearchChanged(String val) {
    _debounce?.cancel();
    final q = val.trim();
    if (q.length < 2) {
      setState(() {
        _suggestions = [];
        _isSearching = false;
      });
      return;
    }

    _debounce = Timer(const Duration(milliseconds: 250), () async {
      setState(() => _isSearching = true);
      try {
        final repo = ref.read(outstockRepositoryProvider);
        final list = await repo.searchMedications(q);
        if (mounted) {
          setState(() {
            _suggestions = list;
            _isSearching = false;
          });
        }
      } catch (_) {
        if (mounted) setState(() => _isSearching = false);
      }
    });
  }

  Future<void> _fetchSubstitutes(String medName, {String? medId}) async {
    setState(() {
      _isLoadingSubstitutes = true;
      _errorMessage = null;
      _suggestions = [];
    });
    FocusScope.of(context).unfocus();

    try {
      final repo = ref.read(outstockRepositoryProvider);
      final res = await repo.getMedicationSubstitutes(
        name: medName,
        medId: medId,
      );
      if (!mounted) return;

      if (res != null && res['success'] == true) {
        final rawSubs = res['substitutes'];
        final List<Map<String, dynamic>> subs = [];
        if (rawSubs is List) {
          for (final s in rawSubs) {
            if (s is Map) subs.add(Map<String, dynamic>.from(s));
          }
        }

        setState(() {
          _selectedMedData = res['medication'] is Map
              ? Map<String, dynamic>.from(res['medication'])
              : null;
          _genericName =
              res['genericName']?.toString() ??
              _selectedMedData?['generic_name']?.toString();
          _substitutesList = subs;
          _isLoadingSubstitutes = false;
        });
      } else {
        setState(() {
          _errorMessage =
              res?['error']?.toString() ??
              'لم يتم العثور على بدائل مسجلة لهذا الصنف';
          _isLoadingSubstitutes = false;
        });
      }
    } catch (e) {
      if (mounted) {
        setState(() {
          _errorMessage = 'تعذر الاتصال بكتالوج الأدوية: $e';
          _isLoadingSubstitutes = false;
        });
      }
    }
  }

  void _openCreateCustomerOrder(
    String medName,
    double price,
    OutstockItemCategory category,
  ) {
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
            prefilledData: {
              'medicationName': medName,
              'price': price,
              'category': category == OutstockItemCategory.cosmetics
                  ? 'cosmetics'
                  : 'medication',
            },
          ),
        ),
      ),
    );
  }

  void _openCreateBranchStockOrder(
    String medName,
    double price,
    OutstockItemCategory category,
  ) {
    showModalBottomSheet(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.transparent,
      builder: (_) => Padding(
        padding: EdgeInsets.only(
          bottom: MediaQuery.of(context).viewInsets.bottom,
        ),
        child: FractionallySizedBox(
          heightFactor: 0.85,
          child: NewBranchStockOrderSheet(
            prefilledData: {
              'medicationName': medName,
              'price': price,
              'category': category == OutstockItemCategory.cosmetics
                  ? 'cosmetics'
                  : 'medication',
            },
          ),
        ),
      ),
    );
  }

  Future<void> _shareOnWhatsApp(
    String medName,
    List<Map<String, dynamic>> subs,
  ) async {
    final buffer = StringBuffer();
    buffer.writeln('مرحباً بكم من صيدلية مداواة 🌿');
    buffer.writeln('بخصوص استفساركم عن الصنف ($medName):');
    if (subs.isNotEmpty) {
      buffer.writeln('\nالبدائل والمثائل المتوفرة بنفس المادة والفعالية:');
      for (final s in subs.take(4)) {
        final name = s['trade_name_ar'] ?? s['trade_name_en'] ?? '';
        final price = s['public_price'] ?? s['price'] ?? 0;
        buffer.writeln('• $name - السعر: $price ج.م');
      }
    }
    buffer.writeln('\nيسعدنا خدمتكم وتأكيد طلبكم في أي وقت!');

    final uri = Uri.parse(
      'https://wa.me/?text=${Uri.encodeComponent(buffer.toString())}',
    );
    if (await canLaunchUrl(uri)) {
      await launchUrl(uri, mode: LaunchMode.externalApplication);
    }
  }

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;

    return Column(
      children: [
        // 1. شريط البحث التفاعلي والباركود
        Container(
          padding: const EdgeInsets.fromLTRB(16, 12, 16, 8),
          color: isDark ? const Color(0xFF1E293B) : Colors.white,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              TextField(
                controller: _searchController,
                decoration: InputDecoration(
                  labelText: 'ابحث عن اسم الدواء أو المادة الفعالة 🔍',
                  hintText: 'مثال: Panadol, أوجمنتين, باراسيتامول...',
                  prefixIcon: const Icon(
                    Icons.medication_liquid_rounded,
                    color: AppColors.primary,
                  ),
                  suffixIcon: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      if (_isSearching)
                        const Padding(
                          padding: EdgeInsets.all(12),
                          child: SizedBox(
                            width: 16,
                            height: 16,
                            child: CircularProgressIndicator(strokeWidth: 2),
                          ),
                        )
                      else if (_searchController.text.isNotEmpty)
                        IconButton(
                          icon: const Icon(Icons.clear_rounded, size: 18),
                          onPressed: () {
                            _searchController.clear();
                            setState(() {
                              _suggestions = [];
                              _selectedMedData = null;
                              _substitutesList = [];
                              _errorMessage = null;
                            });
                          },
                        ),
                      IconButton(
                        tooltip: 'بحث فوري',
                        icon: const Icon(
                          Icons.search_rounded,
                          color: AppColors.primary,
                        ),
                        onPressed: () {
                          if (_searchController.text.trim().isNotEmpty) {
                            _fetchSubstitutes(_searchController.text.trim());
                          }
                        },
                      ),
                    ],
                  ),
                  border: OutlineInputBorder(
                    borderRadius: BorderRadius.circular(14),
                  ),
                  filled: true,
                  fillColor: isDark
                      ? const Color(0xFF0F172A)
                      : const Color(0xFFF8FAFC),
                ),
                onChanged: _onSearchChanged,
                onSubmitted: (val) {
                  if (val.trim().isNotEmpty) _fetchSubstitutes(val.trim());
                },
              ),

              // اقتراحات البحث السريعة
              if (_suggestions.isNotEmpty)
                Container(
                  margin: const EdgeInsets.only(top: 6),
                  constraints: const BoxConstraints(maxHeight: 220),
                  decoration: BoxDecoration(
                    color: isDark ? const Color(0xFF0F172A) : Colors.white,
                    borderRadius: BorderRadius.circular(14),
                    border: Border.all(
                      color: AppColors.primary.withValues(alpha: 0.3),
                    ),
                    boxShadow: [
                      BoxShadow(
                        color: Colors.black.withValues(alpha: 0.08),
                        blurRadius: 10,
                        offset: const Offset(0, 4),
                      ),
                    ],
                  ),
                  child: ListView.separated(
                    controller: _suggestionsScrollController,
                    shrinkWrap: true,
                    itemCount: _suggestions.length,
                    separatorBuilder: (_, _) => Divider(
                      height: 1,
                      color: isDark ? Colors.white10 : const Color(0xFFF1F5F9),
                    ),
                    itemBuilder: (ctx, idx) {
                      final m = _suggestions[idx];
                      return ListTile(
                        dense: true,
                        leading: Container(
                          padding: const EdgeInsets.all(6),
                          decoration: BoxDecoration(
                            color: m.category == OutstockItemCategory.cosmetics
                                ? Colors.pinkAccent.withValues(alpha: 0.12)
                                : const Color(0xFF0284C7)
                                      .withValues(alpha: 0.12),
                            borderRadius: BorderRadius.circular(8),
                          ),
                          child: Icon(
                            m.category == OutstockItemCategory.cosmetics
                                ? Icons.brush_rounded
                                : Icons.medication_rounded,
                            color: m.category == OutstockItemCategory.cosmetics
                                ? Colors.pinkAccent
                                : const Color(0xFF0284C7),
                            size: 18,
                          ),
                        ),
                        title: Text(
                          m.name,
                          style: const TextStyle(
                            fontWeight: FontWeight.bold,
                            fontSize: 13,
                          ),
                        ),
                        subtitle:
                            m.activeIngredient != null &&
                                m.activeIngredient!.isNotEmpty
                            ? Text(
                                m.activeIngredient!,
                                style: const TextStyle(
                                  fontSize: 10.5,
                                  color: Colors.grey,
                                ),
                              )
                            : null,
                        trailing: m.price > 0
                            ? Text(
                                '${m.price.toStringAsFixed(1)} ج.م',
                                style: const TextStyle(
                                  color: Colors.green,
                                  fontWeight: FontWeight.bold,
                                  fontSize: 12,
                                ),
                              )
                            : null,
                        onTap: () {
                          _searchController.text = m.name;
                          _fetchSubstitutes(
                            m.name,
                            medId: m.id.isNotEmpty ? m.id : null,
                          );
                        },
                      );
                    },
                  ),
                ),
            ],
          ),
        ),

        // 2. محتوى النتائج والبدائل
        Expanded(
          child: _isLoadingSubstitutes
              ? const Center(
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      CircularProgressIndicator(),
                      SizedBox(height: 12),
                      Text(
                        'جارٍ فحص كتالوج الأدوية واستخراج المثائل والبدائل...',
                        style: TextStyle(fontSize: 12, color: Colors.grey),
                      ),
                    ],
                  ),
                )
              : _errorMessage != null
              ? Center(
                  child: Padding(
                    padding: const EdgeInsets.all(24),
                    child: Column(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        const Icon(
                          Icons.info_outline_rounded,
                          color: Colors.amber,
                          size: 48,
                        ),
                        const SizedBox(height: 12),
                        Text(
                          _errorMessage!,
                          textAlign: TextAlign.center,
                          style: const TextStyle(
                            fontSize: 13,
                            fontWeight: FontWeight.bold,
                          ),
                        ),
                      ],
                    ),
                  ),
                )
              : _selectedMedData == null && _substitutesList.isEmpty
              ? _buildEmptyState(isDark)
              : _buildResultsView(isDark),
        ),
      ],
    );
  }

  Widget _buildEmptyState(bool isDark) {
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(30),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Container(
              padding: const EdgeInsets.all(18),
              decoration: BoxDecoration(
                color: AppColors.primary.withValues(alpha: 0.1),
                shape: BoxShape.circle,
              ),
              child: const Icon(
                Icons.find_replace_rounded,
                size: 48,
                color: AppColors.primary,
              ),
            ),
            const SizedBox(height: 16),
            const Text(
              'محرك البحث الدوائي الذكي (Drug Eye)',
              style: TextStyle(fontSize: 15, fontWeight: FontWeight.bold),
            ),
            const SizedBox(height: 6),
            Text(
              'اكتب اسم الدواء التجاري أو العلمي لعرض السعر المعتمد، المادة الفعالة، والبدائل المتطابقة والعلاجية المتوفرة بالسوق.',
              textAlign: TextAlign.center,
              style: TextStyle(
                fontSize: 12,
                color: isDark ? Colors.white60 : const Color(0xFF64748B),
                height: 1.4,
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildResultsView(bool isDark) {
    final med = _selectedMedData;
    final medName =
        med?['trade_name_ar'] ??
        med?['trade_name_en'] ??
        _searchController.text.trim();
    final price =
        double.tryParse(med?['public_price']?.toString() ?? '0') ?? 0.0;
    final dosage = med?['dosage_form']?.toString() ?? '';
    final company = med?['manufacturer']?.toString() ?? '';

    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        // بطاقة الدواء المستعلم عنه
        Container(
          padding: const EdgeInsets.all(16),
          decoration: BoxDecoration(
            color: isDark ? const Color(0xFF1E293B) : Colors.white,
            borderRadius: BorderRadius.circular(16),
            border: Border.all(
              color: AppColors.primary.withValues(alpha: 0.3),
              width: 1.5,
            ),
            boxShadow: [
              BoxShadow(
                color: Colors.black.withValues(alpha: 0.04),
                blurRadius: 10,
                offset: const Offset(0, 4),
              ),
            ],
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  Container(
                    padding: const EdgeInsets.all(8),
                    decoration: BoxDecoration(
                      color: AppColors.primary.withValues(alpha: 0.12),
                      borderRadius: BorderRadius.circular(10),
                    ),
                    child: const Icon(
                      Icons.medication_rounded,
                      color: AppColors.primary,
                      size: 24,
                    ),
                  ),
                  const SizedBox(width: 12),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          medName,
                          style: const TextStyle(
                            fontSize: 15,
                            fontWeight: FontWeight.bold,
                          ),
                        ),
                        if (_genericName != null && _genericName!.isNotEmpty)
                          Text(
                            'المادة الفعالة: $_genericName',
                            style: const TextStyle(
                              fontSize: 11,
                              color: Colors.grey,
                            ),
                          ),
                      ],
                    ),
                  ),
                  if (price > 0)
                    Container(
                      padding: const EdgeInsets.symmetric(
                        horizontal: 10,
                        vertical: 4,
                      ),
                      decoration: BoxDecoration(
                        color: Colors.green.withValues(alpha: 0.12),
                        borderRadius: BorderRadius.circular(8),
                      ),
                      child: Text(
                        '${price.toStringAsFixed(1)} ج.م',
                        style: const TextStyle(
                          fontSize: 13,
                          fontWeight: FontWeight.bold,
                          color: Colors.green,
                        ),
                      ),
                    ),
                ],
              ),
              if (dosage.isNotEmpty || company.isNotEmpty) ...[
                const SizedBox(height: 10),
                Wrap(
                  spacing: 6,
                  children: [
                    if (dosage.isNotEmpty)
                      Chip(
                        label: Text(
                          dosage,
                          style: const TextStyle(fontSize: 10),
                        ),
                        padding: EdgeInsets.zero,
                        materialTapTargetSize: MaterialTapTargetSize.shrinkWrap,
                      ),
                    if (company.isNotEmpty)
                      Chip(
                        label: Text(
                          company,
                          style: const TextStyle(fontSize: 10),
                        ),
                        padding: EdgeInsets.zero,
                        materialTapTargetSize: MaterialTapTargetSize.shrinkWrap,
                      ),
                  ],
                ),
              ],
              const SizedBox(height: 12),
              // أزرار الإجراء السريع للصنف المستعلم عنه
              Row(
                children: [
                  Expanded(
                    child: ElevatedButton.icon(
                      style: ElevatedButton.styleFrom(
                        backgroundColor: AppColors.primary,
                        foregroundColor: Colors.white,
                        shape: RoundedRectangleBorder(
                          borderRadius: BorderRadius.circular(10),
                        ),
                        padding: const EdgeInsets.symmetric(vertical: 8),
                      ),
                      icon: const Icon(Icons.shopping_cart_outlined, size: 15),
                      label: const Text(
                        'طلب عميل 🛒',
                        style: TextStyle(
                          fontSize: 11.5,
                          fontWeight: FontWeight.bold,
                        ),
                      ),
                      onPressed: () => _openCreateCustomerOrder(
                        medName,
                        price,
                        OutstockItemCategory.medication,
                      ),
                    ),
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: OutlinedButton.icon(
                      style: OutlinedButton.styleFrom(
                        shape: RoundedRectangleBorder(
                          borderRadius: BorderRadius.circular(10),
                        ),
                        padding: const EdgeInsets.symmetric(vertical: 8),
                      ),
                      icon: const Icon(Icons.inventory_2_outlined, size: 15),
                      label: const Text(
                        'طلب مخزون 🏢',
                        style: TextStyle(
                          fontSize: 11.5,
                          fontWeight: FontWeight.bold,
                        ),
                      ),
                      onPressed: () => _openCreateBranchStockOrder(
                        medName,
                        price,
                        OutstockItemCategory.medication,
                      ),
                    ),
                  ),
                ],
              ),
            ],
          ),
        ),

        const SizedBox(height: 20),

        // عنوان قسم البدائل
        Row(
          mainAxisAlignment: MainAxisAlignment.spaceBetween,
          children: [
            Row(
              children: [
                const Icon(
                  Icons.auto_awesome_rounded,
                  color: Colors.amber,
                  size: 18,
                ),
                const SizedBox(width: 6),
                Text(
                  'المثائل والبدائل المعتمدة (${_substitutesList.length})',
                  style: const TextStyle(
                    fontSize: 13,
                    fontWeight: FontWeight.bold,
                  ),
                ),
              ],
            ),
            if (_substitutesList.isNotEmpty)
              TextButton.icon(
                icon: const Icon(
                  Icons.share_rounded,
                  size: 14,
                  color: Colors.green,
                ),
                label: const Text(
                  'واتساب 💬',
                  style: TextStyle(
                    fontSize: 11,
                    color: Colors.green,
                    fontWeight: FontWeight.bold,
                  ),
                ),
                onPressed: () => _shareOnWhatsApp(medName, _substitutesList),
              ),
          ],
        ),
        const SizedBox(height: 8),

        if (_substitutesList.isEmpty)
          Container(
            padding: const EdgeInsets.all(16),
            decoration: BoxDecoration(
              color: isDark ? const Color(0xFF1E293B) : const Color(0xFFF8FAFC),
              borderRadius: BorderRadius.circular(12),
            ),
            child: const Center(
              child: Text(
                'لا توجد مثائل تجارية مسجلة بنفس المادة الفعالة في الكتالوج الحالي',
                style: TextStyle(fontSize: 12, color: Colors.grey),
              ),
            ),
          )
        else
          ..._substitutesList.map((s) {
            final sName = s['trade_name_ar'] ?? s['trade_name_en'] ?? '';
            final sPrice =
                double.tryParse(
                  s['public_price']?.toString() ??
                      s['price']?.toString() ??
                      '0',
                ) ??
                0.0;
            final sCompany = s['manufacturer'] ?? s['company'] ?? '';
            final sDosage = s['dosage_form'] ?? '';
            final isExact = s['isExactGeneric'] == true;

            final priceDiff = sPrice - price;

            return Container(
              margin: const EdgeInsets.only(bottom: 10),
              padding: const EdgeInsets.all(12),
              decoration: BoxDecoration(
                color: isDark ? const Color(0xFF1E293B) : Colors.white,
                borderRadius: BorderRadius.circular(14),
                border: Border.all(
                  color: isExact
                      ? Colors.green.withValues(alpha: 0.3)
                      : (isDark ? Colors.white12 : const Color(0xFFE2E8F0)),
                ),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    children: [
                      Container(
                        padding: const EdgeInsets.symmetric(
                          horizontal: 6,
                          vertical: 2,
                        ),
                        decoration: BoxDecoration(
                          color: isExact
                              ? Colors.green.withValues(alpha: 0.12)
                              : Colors.blue.withValues(alpha: 0.12),
                          borderRadius: BorderRadius.circular(6),
                        ),
                        child: Text(
                          isExact ? '✨ مثيل متطابق' : 'بديل علاجي',
                          style: TextStyle(
                            fontSize: 10,
                            fontWeight: FontWeight.bold,
                            color: isExact ? Colors.green : Colors.blue,
                          ),
                        ),
                      ),
                      const SizedBox(width: 8),
                      Expanded(
                        child: Text(
                          sName,
                          style: const TextStyle(
                            fontSize: 13,
                            fontWeight: FontWeight.bold,
                          ),
                        ),
                      ),
                      if (sPrice > 0)
                        Text(
                          '${sPrice.toStringAsFixed(1)} ج.م',
                          style: const TextStyle(
                            fontSize: 13,
                            fontWeight: FontWeight.bold,
                            color: Colors.green,
                          ),
                        ),
                    ],
                  ),
                  const SizedBox(height: 6),
                  Row(
                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                    children: [
                      Text(
                        '$sCompany ${sDosage.isNotEmpty ? "· $sDosage" : ""}',
                        style: const TextStyle(
                          fontSize: 10.5,
                          color: Colors.grey,
                        ),
                      ),
                      if (price > 0 && sPrice > 0 && priceDiff != 0)
                        Text(
                          priceDiff < 0
                              ? 'وفر ${(-priceDiff).toStringAsFixed(1)} ج.م 📉'
                              : '+${priceDiff.toStringAsFixed(1)} ج.م 📈',
                          style: TextStyle(
                            fontSize: 10,
                            fontWeight: FontWeight.bold,
                            color: priceDiff < 0 ? Colors.green : Colors.orange,
                          ),
                        ),
                    ],
                  ),
                  const SizedBox(height: 8),
                  Row(
                    mainAxisAlignment: MainAxisAlignment.end,
                    children: [
                      TextButton.icon(
                        style: TextButton.styleFrom(
                          padding: const EdgeInsets.symmetric(
                            horizontal: 8,
                            vertical: 4,
                          ),
                          tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                        ),
                        icon: const Icon(
                          Icons.add_shopping_cart_rounded,
                          size: 14,
                        ),
                        label: const Text(
                          'طلب هذا البديل للعميل 🛒',
                          style: TextStyle(
                            fontSize: 11,
                            fontWeight: FontWeight.bold,
                          ),
                        ),
                        onPressed: () => _openCreateCustomerOrder(
                          sName,
                          sPrice,
                          OutstockItemCategory.medication,
                        ),
                      ),
                    ],
                  ),
                ],
              ),
            );
          }),
      ],
    );
  }
}
