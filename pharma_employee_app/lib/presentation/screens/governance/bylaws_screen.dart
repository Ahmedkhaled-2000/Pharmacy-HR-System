import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../../core/constants/app_colors.dart';
import '../../providers/employee_data_provider.dart';
import '../../widgets/permission_gate.dart';
import 'employee_penalties_screen.dart';

class BylawsScreen extends ConsumerStatefulWidget {
  const BylawsScreen({super.key});

  @override
  ConsumerState<BylawsScreen> createState() => _BylawsScreenState();
}

class _BylawsScreenState extends ConsumerState<BylawsScreen>
    with SingleTickerProviderStateMixin {
  late TabController _tabController;
  String _searchQuery = '';

  // 📜 1. بنود لائحة العمل التنظيمية الرسمية المعتمدة من الإدارة العليا
  static const List<Map<String, dynamic>> _defaultSections = [
    {
      'title': '📜 مقدمة اللائحة التنظيمية للعمل داخل الفروع',
      'category': 'عام',
      'points': [
        'حرصاً من إدارة الصيدلية على تنظيم العمل، وضمان أعلى درجات الانضباط، وحماية حقوق الصيدلية وكافة العاملين بها، تم اعتماد هذه اللائحة التنظيمية الرسمية.',
        'تُعتبر هذه اللائحة جزءاً لا يتجزأ ومتمماً لعقد العمل الفردي المبرم مع الموظف، وتسري وتُلزم كافة العاملين بجميع فروع الصيدلية.',
      ],
    },
    {
      'title': 'أولاً: الانضباط العام ومواعيد الحضور والورديات',
      'category': 'دوام وبصمة',
      'points': [
        'الالتزام التام بمواعيد الشيفت المحددة والحضور قبل الموعد بـ (10) دقائق لإتمام الاستلام والتسليم المنضبط.',
        'تسجيل الحضور والانصراف بدقة عبر منظومة البصمة الإلكترونية المعتمدة داخل النطاق الجغرافي للفرع.',
        '❌ يمنع منعاً باتاً مغادرة مكان العمل أو ترك الفرع أثناء الشيفت بدون إذن مسبق وموثق من المشرف أو مدير الفرع.',
        'أي تأخير عن الموعد المحدد أو غياب بدون إذن رسمي مسبق يُعد مخالفة إدارية تستوجب تطبيق الجزاء المالي اللائحي.',
      ],
    },
    {
      'title': 'ثانياً: احترام التسلسل الإداري والتنظيمي',
      'category': 'إداري',
      'points': [
        'أي شكوى أو طلب أو اعتراض يتم تقديمه رسمياً لمدير الفرع المباشر أولاً للبت فيه والتوجيه بشأنه.',
        '❌ يمنع تجاوز التسلسل الإداري أو إثارة أي شكاوى أو خلافات أمام الزملاء أو المترددين على الصيدلية.',
        'أي تواصل مباشر مع الإدارة العليا دون المرور على مدير الفرع يُعد إجراءً غير معترف به ومخالفة إدارية.',
      ],
    },
    {
      'title': 'ثالثاً: الالتزام بتعليمات مدير الفرع والمشرفين',
      'category': 'تشغيل',
      'points': [
        'تعليمات مدير الفرع أو مشرف الشيفت واجبة التنفيذ الفوري أثناء العمل بما يخدم مصلحة وانتظام الصيدلية.',
        'أي ملاحظات أو استفسارات مهنية يتم مناقشتها بالأسلوب الإداري اللائق في الأوقات المخصصة وبعد انتهاء خدمة العملاء.',
        '❌ يمنع الجدال أو الاعتراض العلني أثناء أوقات العمل أو أثناء التواجد في منطقة خدمة العملاء.',
      ],
    },
    {
      'title': 'رابعاً: السلوك المهني والمظهر اللائق داخل الفرع',
      'category': 'سلوك مهني',
      'points': [
        'الالتزام بالسلوك المهني الرفيع والأخلاقيات الصيدلانية في جميع الأوقات داخل الصيدلية ومحيطها.',
        'التحدث مع الزملاء والعملاء بأسلوب محترم ولبق ومهذب وهادئ يعكس الصورة المشرفة للمؤسسة.',
        '❌ يمنع العصبية، أو رفع الصوت، أو المزاح غير اللائق، أو التلفظ بما يخالف الآداب العامة وقيم المهنة.',
      ],
    },
    {
      'title': 'خامساً: خدمة العملاء والرعاية الدوائية للمرضى',
      'category': 'خدمة عملاء',
      'points': [
        'العميل والمريض المتواجد بالصيدلية له الأولوية القصوى والمطلقة في الرعاية وحسن الاستقبال وسرعة الخدمة.',
        'تقديم المشورة والنصح الدوائي والتوضيحات العلاجية بدقة وأمانة علمية ومهنية متكاملة.',
        '❌ يمنع الانشغال بالهاتف أو ترك العميل ينتظر لأي سبب شخصي أو غير متعلق بمهام العمل.',
      ],
    },
    {
      'title': 'سادساً: العهدة المالية والخزينة ومبيعات الكاشير',
      'category': 'مالي ونقدية',
      'points': [
        'المحافظة الدقيقة على العهدة النقدية ومطابقة إيراد الوردية وجرد الكاشير عند نهاية كل شيفت بدقة متناهية.',
        'تسليم العهدة وفواتير البيع والأجل لمسؤول الشيفت اللاحق أو مدير الفرع بموجب إيصال إلكتروني معتمد.',
        '❌ أي عجز غير مبرر في الخزينة أو العهدة الدوائية يتحمله المتسبب ويحال للتحقيق الإداري الفوري.',
      ],
    },
    {
      'title': 'سابعاً: ضوابط سلف الأدوية ومشتريات العاملين بالأجل',
      'category': 'سلف وأجل',
      'points': [
        'يحق للموظف التقدم بطلب مشتريات علاجية أو سلفة مالية وفق المحددات والشروط المعتمدة من الإدارة.',
        'يتم استقطاع أقساط السلف دورياً من مسير الرواتب الشهري وبما لا يتجاوز النسب النظامية المسموح بها.',
        'تجاوز الحد الائتماني دون موافقة الإدارة المالية يستوجب إيقاف السلفة لحين التسوية.',
      ],
    },
  ];

  // ⏱️ 2. جدول شرائح وفئات التأخيرات الخمس المعتمدة رسمياً
  static const List<Map<String, dynamic>> _defaultDelayTiers = [
    {
      'id': 'tier_0_10',
      'name': 'فئة 0 إلى 10 دقائق',
      'range': 'من 1 إلى 10 دقيقة',
      'color': Color(0xFF10B981),
      'description': 'فترة السماح النظامية القصيرة لتسليم الورديات.',
      'escalations': [
        {'occ': 'المرة الأولى', 'action': 'سماح رسمي', 'type': 'grace', 'deduction': 'بدون خصم'},
        {'occ': 'المرة الثانية', 'action': 'سماح رسمي', 'type': 'grace', 'deduction': 'بدون خصم'},
        {'occ': 'المرة الثالثة', 'action': 'سماح وتنبيه', 'type': 'grace', 'deduction': 'بدون خصم'},
        {'occ': 'المرة الرابعة', 'action': 'سماح وتنبيه شفهي', 'type': 'grace', 'deduction': 'بدون خصم'},
        {'occ': 'المرة الخامسة', 'action': 'تسجيل في السجل', 'type': 'grace', 'deduction': 'بدون خصم'},
        {'occ': 'السادسة فأكثر', 'action': 'سماح مع متابعة المشرف', 'type': 'grace', 'deduction': 'بدون خصم'},
      ],
    },
    {
      'id': 'tier_11_15',
      'name': 'فئة 11 إلى 15 دقيقة',
      'range': 'من 11 إلى 15 دقيقة',
      'color': Color(0xFF3B82F6),
      'description': 'تأخير متوسط يستوجب التدرج من السماح إلى الإنذار والخصم.',
      'escalations': [
        {'occ': 'المرة الأولى', 'action': 'سماح وتنبيه', 'type': 'grace', 'deduction': 'بدون خصم'},
        {'occ': 'المرة الثانية', 'action': 'لفت نظر إداري', 'type': 'warning', 'deduction': 'بدون خصم'},
        {'occ': 'المرة الثالثة', 'action': 'خصم ربع يوم (25%)', 'type': 'deduction', 'deduction': 'خصم 0.25 يوم'},
        {'occ': 'المرة الرابعة', 'action': 'خصم نصف يوم (50%)', 'type': 'deduction', 'deduction': 'خصم 0.50 يوم'},
        {'occ': 'المرة الخامسة', 'action': 'خصم يوم كامل', 'type': 'deduction', 'deduction': 'خصم 1.0 يوم'},
        {'occ': 'السادسة فأكثر', 'action': 'خصم يوم ونصف + إنذار', 'type': 'deduction', 'deduction': 'خصم 1.5 يوم'},
      ],
    },
    {
      'id': 'tier_16_30',
      'name': 'فئة 16 إلى 30 دقيقة',
      'range': 'من 16 إلى 30 دقيقة',
      'color': Color(0xFFF59E0B),
      'description': 'تأخير مؤثر على انتظام خدمة الفرع واستلام العهدة.',
      'escalations': [
        {'occ': 'المرة الأولى', 'action': 'إنذار كتابي أول', 'type': 'warning', 'deduction': 'بدون خصم'},
        {'occ': 'المرة الثانية', 'action': 'خصم ربع يوم (25%)', 'type': 'deduction', 'deduction': 'خصم 0.25 يوم'},
        {'occ': 'المرة الثالثة', 'action': 'خصم نصف يوم (50%)', 'type': 'deduction', 'deduction': 'خصم 0.50 يوم'},
        {'occ': 'المرة الرابعة', 'action': 'خصم يوم كامل', 'type': 'deduction', 'deduction': 'خصم 1.0 يوم'},
        {'occ': 'المرة الخامسة', 'action': 'خصم يوم ونصف', 'type': 'deduction', 'deduction': 'خصم 1.5 يوم'},
        {'occ': 'السادسة فأكثر', 'action': 'خصم يومين + إحالة للتحقيق', 'type': 'deduction', 'deduction': 'خصم 2.0 يوم'},
      ],
    },
    {
      'id': 'tier_31_60',
      'name': 'فئة 31 إلى 60 دقيقة',
      'range': 'من 31 إلى 60 دقيقة',
      'color': Color(0xFFEA580C),
      'description': 'تأخير جسيم يسبب فراغاً تشغيلياً داخل الصيدلية.',
      'escalations': [
        {'occ': 'المرة الأولى', 'action': 'خصم نصف يوم', 'type': 'deduction', 'deduction': 'خصم 0.50 يوم'},
        {'occ': 'المرة الثانية', 'action': 'خصم يوم كامل', 'type': 'deduction', 'deduction': 'خصم 1.0 يوم'},
        {'occ': 'المرة الثالثة', 'action': 'خصم يوم ونصف', 'type': 'deduction', 'deduction': 'خصم 1.5 يوم'},
        {'occ': 'المرة الرابعة', 'action': 'خصم يومين', 'type': 'deduction', 'deduction': 'خصم 2.0 يوم'},
        {'occ': 'المرة الخامسة', 'action': 'خصم 3 أيام', 'type': 'deduction', 'deduction': 'خصم 3.0 أيام'},
        {'occ': 'السادسة فأكثر', 'action': 'خصم 3 أيام + إنذار نهائي بالفصل', 'type': 'investigation', 'deduction': 'خصم 3.0 أيام'},
      ],
    },
    {
      'id': 'tier_60_plus',
      'name': 'فئة أكثر من 60 دقيقة',
      'range': 'أكثر من ساعة كاملة',
      'color': Color(0xFFDC2626),
      'description': 'يُعامل معاملة الغياب الجزئي عن الوردية بدون إذن مسبق.',
      'escalations': [
        {'occ': 'المرة الأولى', 'action': 'خصم يوم كامل + إنذار', 'type': 'deduction', 'deduction': 'خصم 1.0 يوم'},
        {'occ': 'المرة الثانية', 'action': 'خصم يوم ونصف', 'type': 'deduction', 'deduction': 'خصم 1.5 يوم'},
        {'occ': 'المرة الثالثة', 'action': 'خصم يومين', 'type': 'deduction', 'deduction': 'خصم 2.0 يوم'},
        {'occ': 'المرة الرابعة', 'action': 'خصم 3 أيام', 'type': 'deduction', 'deduction': 'خصم 3.0 أيام'},
        {'occ': 'المرة الخامسة', 'action': 'خصم 4 أيام + تحقيق رسمي', 'type': 'investigation', 'deduction': 'خصم 4.0 أيام'},
        {'occ': 'السادسة فأكثر', 'action': 'إحالة للشئون القانونية لإنهاء الخدمة', 'type': 'investigation', 'deduction': 'فصل تأديبي'},
      ],
    },
  ];

  // ⚖️ 3. جدول فئات الجزاءات التأديبية الأربعة (A, B, C, D)
  static const List<Map<String, dynamic>> _defaultDisciplinaryCategories = [
    {
      'code': 'A',
      'name': 'الفئة A — المخالفات الإدارية والتنظيمية البسيطة',
      'color': Color(0xFF0284C7),
      'examples': 'عدم تنظيم مكان العمل، ترك الفرع مؤقتاً دون إذن قصير، إهمال السجلات البسيطة.',
      'escalation': [
        {'step': 'المخالفة 1', 'action': 'تنبيه موثق بالسجل', 'days': 0},
        {'step': 'المخالفة 2', 'action': 'إنذار كتابي أول', 'days': 0},
        {'step': 'المخالفة 3', 'action': 'إنذار نهائي', 'days': 0},
        {'step': 'المخالفة 4', 'action': 'خصم يوم من الأجر الأساسي', 'days': 1.0},
        {'step': 'المخالفة 5', 'action': 'خصم يومين من الأجر', 'days': 2.0},
        {'step': 'المخالفة 6+', 'action': 'إحالة للتحقيق الإداري', 'days': 0},
      ],
    },
    {
      'code': 'B',
      'name': 'الفئة B — عدم الالتزام بالتعليمات والتشغيل',
      'color': Color(0xFF8B5CF6),
      'examples': 'تجاهل تعليمات المدير المباشر، عدم اتباع إجراءات صرف الدواء، تكرار مخالفة التعليمات.',
      'escalation': [
        {'step': 'المخالفة 1', 'action': 'تنبيه موثق', 'days': 0},
        {'step': 'المخالفة 2', 'action': 'إنذار كتابي رسمي', 'days': 0},
        {'step': 'المخالفة 3', 'action': 'خصم يوم من الأجر', 'days': 1.0},
        {'step': 'المخالفة 4', 'action': 'خصم يومين من الأجر', 'days': 2.0},
        {'step': 'المخالفة 5', 'action': 'خصم 3 أيام من الأجر', 'days': 3.0},
        {'step': 'المخالفة 6+', 'action': 'إحالة للتحقيق والشئون القانونية', 'days': 0},
      ],
    },
    {
      'code': 'C',
      'name': 'الفئة C — استخدام الهاتف والأجهزة غير المصرح بها',
      'color': Color(0xFFEC4899),
      'examples': 'الانشغال بالهاتف أثناء تواجد عملاء، تصوير مستندات العمل، تعطيل الخدمة.',
      'escalation': [
        {'step': 'المخالفة 1', 'action': 'تنبيه موثق', 'days': 0},
        {'step': 'المخالفة 2', 'action': 'إنذار كتابي', 'days': 0},
        {'step': 'المخالفة 3', 'action': 'إنذار نهائي', 'days': 0},
        {'step': 'المخالفة 4', 'action': 'خصم يوم من الأجر', 'days': 1.0},
        {'step': 'المخالفة 5', 'action': 'خصم يومين من الأجر', 'days': 2.0},
        {'step': 'المخالفة 6+', 'action': 'إحالة للتحقيق الإداري', 'days': 0},
      ],
    },
    {
      'code': 'D',
      'name': 'الفئة D — الإهمال والتقصير الجسيم في العمل',
      'color': Color(0xFFF59E0B),
      'examples': 'عجز بالخزينة أو العهدة، إهمال حفظ الأدوية بالثلاجة، الإساءة للعملاء أو الزملاء.',
      'escalation': [
        {'step': 'المخالفة 1', 'action': 'خصم يوم كامل + إنذار', 'days': 1.0},
        {'step': 'المخالفة 2', 'action': 'خصم يومين من الأجر', 'days': 2.0},
        {'step': 'المخالفة 3', 'action': 'خصم 3 أيام + إنذار نهائي', 'days': 3.0},
        {'step': 'المخالفة 4', 'action': 'خصم 5 أيام + إيقاف مؤقت', 'days': 5.0},
        {'step': 'المخالفة 5+', 'action': 'فصل تأديبي وفق قانون العمل', 'days': 0},
      ],
    },
  ];

  @override
  void initState() {
    super.initState();
    _tabController = TabController(length: 3, vsync: this);
  }

  @override
  void dispose() {
    _tabController.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    if (!resolveLivePermissions(ref).canViewBylaws) {
      return const AccessDeniedScaffold(screenTitle: 'لائحة العمل والسياسات');
    }
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final snapshot = ref.watch(employeeDataProvider).snapshot;

    final rawSections = (snapshot != null && snapshot.bylawsSections.isNotEmpty)
        ? snapshot.bylawsSections
        : _defaultSections;

    final filteredSections = rawSections.where((sec) {
      if (_searchQuery.trim().isEmpty) return true;
      final title = sec['title']?.toString() ?? '';
      final points = (sec['points'] as List<dynamic>? ?? []).map((e) => e.toString()).join(' ');
      return title.contains(_searchQuery) || points.contains(_searchQuery);
    }).toList();

    return Scaffold(
      backgroundColor: isDark ? AppColors.darkBackground : const Color(0xFFF8FAFC),
      appBar: AppBar(
        title: Text(
          'لائحة العمل وجدول الجزاءات',
          style: TextStyle(
            fontWeight: FontWeight.bold,
            fontSize: 16,
            color: isDark ? Colors.white : const Color(0xFF0F172A),
          ),
        ),
        actions: [
          IconButton(
            tooltip: 'سجل جزاءاتي',
            icon: const Icon(Icons.gavel_rounded, color: AppColors.primary),
            onPressed: () {
              Navigator.push(
                context,
                MaterialPageRoute(builder: (_) => const EmployeePenaltiesScreen()),
              );
            },
          ),
        ],
        bottom: TabBar(
          controller: _tabController,
          indicatorColor: AppColors.primary,
          indicatorWeight: 3,
          labelColor: AppColors.primary,
          unselectedLabelColor: isDark ? Colors.white60 : const Color(0xFF64748B),
          labelStyle: const TextStyle(fontWeight: FontWeight.bold, fontSize: 13),
          tabs: const [
            Tab(text: 'لائحة العمل 📜'),
            Tab(text: 'شرائح التأخيرات ⏱️'),
            Tab(text: 'الجزاءات التأديبية ⚖️'),
          ],
        ),
      ),
      body: TabBarView(
        controller: _tabController,
        children: [
          // ── التبويب الأول: لائحة العمل التنظيمية الرسمية ──
          _buildBylawsTab(context, filteredSections, isDark),

          // ── التبويب الثاني: جدول فئات وشرائح التأخيرات ──
          _buildDelayTiersTab(context, isDark),

          // ── التبويب الثالث: جدول الجزاءات التأديبية ──
          _buildDisciplinaryTab(context, isDark),
        ],
      ),
    );
  }

  Widget _buildBylawsTab(
    BuildContext context,
    List<Map<String, dynamic>> sections,
    bool isDark,
  ) {
    return Column(
      children: [
        Container(
          padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
          color: isDark ? AppColors.darkSurface : Colors.white,
          child: TextField(
            onChanged: (val) => setState(() => _searchQuery = val.trim()),
            decoration: InputDecoration(
              hintText: 'ابحث في مواد وبنود اللائحة التنظيمية...',
              hintStyle: TextStyle(
                fontSize: 12,
                color: isDark ? Colors.grey : const Color(0xFF94A3B8),
              ),
              prefixIcon: const Icon(Icons.search_rounded, size: 20, color: AppColors.primary),
              suffixIcon: _searchQuery.isNotEmpty
                  ? IconButton(
                      icon: const Icon(Icons.clear_rounded, size: 18),
                      onPressed: () => setState(() => _searchQuery = ''),
                    )
                  : null,
              filled: true,
              fillColor: isDark ? Colors.black26 : const Color(0xFFF1F5F9),
              contentPadding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
              border: OutlineInputBorder(
                borderRadius: BorderRadius.circular(14),
                borderSide: BorderSide.none,
              ),
            ),
          ),
        ),
        Expanded(
          child: sections.isEmpty
              ? Center(
                  child: Text(
                    'لا توجد مواد مطابقة لبحثك',
                    style: TextStyle(color: isDark ? Colors.grey : const Color(0xFF64748B)),
                  ),
                )
              : ListView.builder(
                  padding: const EdgeInsets.all(16),
                  itemCount: sections.length,
                  itemBuilder: (context, idx) {
                    final sec = sections[idx];
                    final title = sec['title']?.toString() ?? '';
                    final category = sec['category']?.toString() ?? 'إداري';
                    final points = sec['points'] as List<dynamic>? ?? [];

                    return Container(
                      margin: const EdgeInsets.only(bottom: 14),
                      decoration: BoxDecoration(
                        color: isDark ? AppColors.darkSurface : Colors.white,
                        borderRadius: BorderRadius.circular(18),
                        border: Border.all(
                          color: isDark ? AppColors.darkBorder : const Color(0xFFE2E8F0),
                        ),
                        boxShadow: [
                          BoxShadow(
                            color: Colors.black.withValues(alpha: 0.02),
                            blurRadius: 8,
                            offset: const Offset(0, 3),
                          ),
                        ],
                      ),
                      padding: const EdgeInsets.all(16),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Row(
                            mainAxisAlignment: MainAxisAlignment.spaceBetween,
                            children: [
                              Expanded(
                                child: Text(
                                  title,
                                  style: TextStyle(
                                    fontWeight: FontWeight.bold,
                                    fontSize: 13.5,
                                    color: isDark ? Colors.white : const Color(0xFF0F172A),
                                  ),
                                ),
                              ),
                              Container(
                                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                                decoration: BoxDecoration(
                                  color: AppColors.primary.withValues(alpha: 0.1),
                                  borderRadius: BorderRadius.circular(8),
                                ),
                                child: Text(
                                  category,
                                  style: const TextStyle(
                                    fontSize: 10.5,
                                    fontWeight: FontWeight.bold,
                                    color: AppColors.primary,
                                  ),
                                ),
                              ),
                            ],
                          ),
                          const SizedBox(height: 12),
                          ...points.map(
                            (pt) => Padding(
                              padding: const EdgeInsets.only(bottom: 8),
                              child: Row(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  const Text(
                                    '• ',
                                    style: TextStyle(
                                      color: AppColors.primary,
                                      fontWeight: FontWeight.bold,
                                      fontSize: 16,
                                    ),
                                  ),
                                  Expanded(
                                    child: Text(
                                      pt.toString(),
                                      style: TextStyle(
                                        fontSize: 12.5,
                                        height: 1.5,
                                        color: isDark ? Colors.white70 : const Color(0xFF334155),
                                      ),
                                    ),
                                  ),
                                ],
                              ),
                            ),
                          ),
                        ],
                      ),
                    );
                  },
                ),
        ),
      ],
    );
  }

  Widget _buildDelayTiersTab(BuildContext context, bool isDark) {
    return ListView.builder(
      padding: const EdgeInsets.all(16),
      itemCount: _defaultDelayTiers.length,
      itemBuilder: (context, idx) {
        final tier = _defaultDelayTiers[idx];
        final Color color = tier['color'] as Color;
        final escalations = tier['escalations'] as List<dynamic>;

        return Container(
          margin: const EdgeInsets.only(bottom: 16),
          decoration: BoxDecoration(
            color: isDark ? AppColors.darkSurface : Colors.white,
            borderRadius: BorderRadius.circular(18),
            border: Border.all(
              color: color.withValues(alpha: 0.3),
              width: 1.2,
            ),
            boxShadow: [
              BoxShadow(
                color: color.withValues(alpha: 0.05),
                blurRadius: 10,
                offset: const Offset(0, 4),
              ),
            ],
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              // رأس الشريحة
              Container(
                padding: const EdgeInsets.all(14),
                decoration: BoxDecoration(
                  color: color.withValues(alpha: 0.1),
                  borderRadius: const BorderRadius.vertical(top: Radius.circular(16)),
                ),
                child: Row(
                  mainAxisAlignment: MainAxisAlignment.spaceBetween,
                  children: [
                    Row(
                      children: [
                        Icon(Icons.timer_outlined, size: 20, color: color),
                        const SizedBox(width: 8),
                        Text(
                          tier['name'] as String,
                          style: TextStyle(
                            fontWeight: FontWeight.bold,
                            fontSize: 14,
                            color: isDark ? Colors.white : const Color(0xFF0F172A),
                          ),
                        ),
                      ],
                    ),
                    Container(
                      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
                      decoration: BoxDecoration(
                        color: color,
                        borderRadius: BorderRadius.circular(10),
                      ),
                      child: Text(
                        tier['range'] as String,
                        style: const TextStyle(
                          fontSize: 11,
                          fontWeight: FontWeight.bold,
                          color: Colors.white,
                        ),
                      ),
                    ),
                  ],
                ),
              ),

              Padding(
                padding: const EdgeInsets.all(14),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      tier['description'] as String,
                      style: TextStyle(
                        fontSize: 12,
                        color: isDark ? Colors.grey : const Color(0xFF64748B),
                      ),
                    ),
                    const SizedBox(height: 12),
                    const Text(
                      'مصفوفة تصاعد عقوبات التكرار:',
                      style: TextStyle(
                        fontSize: 11.5,
                        fontWeight: FontWeight.bold,
                        color: AppColors.primary,
                      ),
                    ),
                    const SizedBox(height: 8),

                    // جدول التكرار
                    ...escalations.map((esc) {
                      final isGrace = esc['type'] == 'grace';
                      return Container(
                        margin: const EdgeInsets.only(bottom: 6),
                        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                        decoration: BoxDecoration(
                          color: isDark ? Colors.black26 : const Color(0xFFF8FAFC),
                          borderRadius: BorderRadius.circular(10),
                          border: Border.all(
                            color: isDark ? AppColors.darkBorder : const Color(0xFFE2E8F0),
                          ),
                        ),
                        child: Row(
                          mainAxisAlignment: MainAxisAlignment.spaceBetween,
                          children: [
                            Text(
                              esc['occ'] as String,
                              style: TextStyle(
                                fontSize: 12,
                                fontWeight: FontWeight.bold,
                                color: isDark ? Colors.white70 : const Color(0xFF334155),
                              ),
                            ),
                            Row(
                              children: [
                                Text(
                                  esc['action'] as String,
                                  style: TextStyle(
                                    fontSize: 12,
                                    fontWeight: FontWeight.bold,
                                    color: isGrace ? AppColors.primary : AppColors.danger,
                                  ),
                                ),
                                const SizedBox(width: 8),
                                Container(
                                  padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                                  decoration: BoxDecoration(
                                    color: (isGrace ? AppColors.primary : AppColors.danger).withValues(alpha: 0.12),
                                    borderRadius: BorderRadius.circular(6),
                                  ),
                                  child: Text(
                                    esc['deduction'] as String,
                                    style: TextStyle(
                                      fontSize: 10,
                                      fontWeight: FontWeight.bold,
                                      color: isGrace ? AppColors.primary : AppColors.danger,
                                    ),
                                  ),
                                ),
                              ],
                            ),
                          ],
                        ),
                      );
                    }),
                  ],
                ),
              ),
            ],
          ),
        );
      },
    );
  }

  Widget _buildDisciplinaryTab(BuildContext context, bool isDark) {
    return ListView.builder(
      padding: const EdgeInsets.all(16),
      itemCount: _defaultDisciplinaryCategories.length,
      itemBuilder: (context, idx) {
        final cat = _defaultDisciplinaryCategories[idx];
        final Color color = cat['color'] as Color;
        final escalation = cat['escalation'] as List<dynamic>;

        return Container(
          margin: const EdgeInsets.only(bottom: 16),
          decoration: BoxDecoration(
            color: isDark ? AppColors.darkSurface : Colors.white,
            borderRadius: BorderRadius.circular(18),
            border: Border.all(color: color.withValues(alpha: 0.3), width: 1.2),
            boxShadow: [
              BoxShadow(
                color: color.withValues(alpha: 0.05),
                blurRadius: 10,
                offset: const Offset(0, 4),
              ),
            ],
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Container(
                padding: const EdgeInsets.all(14),
                decoration: BoxDecoration(
                  color: color.withValues(alpha: 0.1),
                  borderRadius: const BorderRadius.vertical(top: Radius.circular(16)),
                ),
                child: Row(
                  children: [
                    CircleAvatar(
                      radius: 14,
                      backgroundColor: color,
                      child: Text(
                        cat['code'] as String,
                        style: const TextStyle(
                          color: Colors.white,
                          fontSize: 12,
                          fontWeight: FontWeight.bold,
                        ),
                      ),
                    ),
                    const SizedBox(width: 10),
                    Expanded(
                      child: Text(
                        cat['name'] as String,
                        style: TextStyle(
                          fontWeight: FontWeight.bold,
                          fontSize: 13,
                          color: isDark ? Colors.white : const Color(0xFF0F172A),
                        ),
                      ),
                    ),
                  ],
                ),
              ),
              Padding(
                padding: const EdgeInsets.all(14),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      'أمثلة المخالفات: ${cat['examples']}',
                      style: TextStyle(
                        fontSize: 11.5,
                        color: isDark ? Colors.grey : const Color(0xFF64748B),
                        height: 1.4,
                      ),
                    ),
                    const SizedBox(height: 12),
                    const Text(
                      'جدول التدرج العقابي المعتمد:',
                      style: TextStyle(
                        fontSize: 11.5,
                        fontWeight: FontWeight.bold,
                        color: AppColors.primary,
                      ),
                    ),
                    const SizedBox(height: 8),
                    ...escalation.map((esc) {
                      final days = double.tryParse(esc['days']?.toString() ?? '0') ?? 0.0;
                      return Container(
                        margin: const EdgeInsets.only(bottom: 6),
                        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 7),
                        decoration: BoxDecoration(
                          color: isDark ? Colors.black26 : const Color(0xFFF8FAFC),
                          borderRadius: BorderRadius.circular(10),
                          border: Border.all(
                            color: isDark ? AppColors.darkBorder : const Color(0xFFE2E8F0),
                          ),
                        ),
                        child: Row(
                          mainAxisAlignment: MainAxisAlignment.spaceBetween,
                          children: [
                            Text(
                              esc['step'] as String,
                              style: TextStyle(
                                fontSize: 11.5,
                                fontWeight: FontWeight.bold,
                                color: isDark ? Colors.white70 : const Color(0xFF334155),
                              ),
                            ),
                            Row(
                              children: [
                                Text(
                                  esc['action'] as String,
                                  style: TextStyle(
                                    fontSize: 11.5,
                                    fontWeight: FontWeight.bold,
                                    color: days > 0 ? AppColors.danger : color,
                                  ),
                                ),
                                if (days > 0) ...[
                                  const SizedBox(width: 6),
                                  Container(
                                    padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                                    decoration: BoxDecoration(
                                      color: AppColors.danger.withValues(alpha: 0.12),
                                      borderRadius: BorderRadius.circular(6),
                                    ),
                                    child: Text(
                                      'خصم $days يوم',
                                      style: const TextStyle(
                                        fontSize: 9.5,
                                        fontWeight: FontWeight.bold,
                                        color: AppColors.danger,
                                      ),
                                    ),
                                  ),
                                ],
                              ],
                            ),
                          ],
                        ),
                      );
                    }),
                  ],
                ),
              ),
            ],
          ),
        );
      },
    );
  }
}
