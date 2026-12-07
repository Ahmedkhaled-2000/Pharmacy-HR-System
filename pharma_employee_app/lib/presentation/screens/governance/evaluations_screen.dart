import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/constants/app_colors.dart';
import '../../providers/auth_provider.dart';
import '../../providers/employee_data_provider.dart';
import '../../../data/repositories/employee_repository.dart';
import '../../widgets/permission_gate.dart';

class EvaluationsScreen extends ConsumerStatefulWidget {
  const EvaluationsScreen({super.key});

  @override
  ConsumerState<EvaluationsScreen> createState() => _EvaluationsScreenState();
}

class _EvaluationsScreenState extends ConsumerState<EvaluationsScreen>
    with SingleTickerProviderStateMixin {
  late TabController _tabController;
  late String _selectedMonth;
  final TextEditingController _commentController = TextEditingController();
  bool _isSubmitting = false;

  @override
  void initState() {
    super.initState();
    _tabController = TabController(length: 2, vsync: this);
    final now = DateTime.now();
    _selectedMonth = '${now.year}-${now.month.toString().padLeft(2, '0')}';
  }

  @override
  void dispose() {
    _tabController.dispose();
    _commentController.dispose();
    super.dispose();
  }

  void _changeMonth(int delta) {
    final parts = _selectedMonth.split('-');
    int y = int.tryParse(parts[0]) ?? DateTime.now().year;
    int m = int.tryParse(parts[1]) ?? DateTime.now().month;
    m += delta;
    if (m > 12) {
      m = 1;
      y++;
    } else if (m < 1) {
      m = 12;
      y--;
    }
    setState(() {
      _selectedMonth = '$y-${m.toString().padLeft(2, '0')}';
    });
  }

  String _getMonthLabel(String monthStr) {
    final parts = monthStr.split('-');
    final monthNames = [
      'يناير',
      'فبراير',
      'مارس',
      'أبريل',
      'مايو',
      'يونيو',
      'يوليو',
      'أغسطس',
      'سبتمبر',
      'أكتوبر',
      'نوفمبر',
      'ديسمبر',
    ];
    final mIdx = (int.tryParse(parts.length > 1 ? parts[1] : '1') ?? 1) - 1;
    final y = parts[0];
    final name = (mIdx >= 0 && mIdx < 12) ? monthNames[mIdx] : monthStr;
    return '$name $y';
  }

  @override
  Widget build(BuildContext context) {
    final perms = resolveLivePermissions(ref);
    if (!perms.canViewEvaluations && !perms.canSubmitComplaint) {
      return const AccessDeniedScaffold(screenTitle: 'تقييمات الأداء والشكاوى');
    }
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final snapshot = ref.watch(employeeDataProvider).snapshot;
    final allEvaluations = snapshot?.evaluations ?? [];
    final allComplaints = snapshot?.complaints ?? [];

    return Scaffold(
      backgroundColor: isDark
          ? AppColors.darkBackground
          : const Color(0xFFF8FAFC),
      appBar: AppBar(
        title: Text(
          'تقييمات الأداء والشكاوى',
          style: TextStyle(
            fontWeight: FontWeight.bold,
            fontSize: 16,
            color: isDark ? Colors.white : const Color(0xFF0F172A),
          ),
        ),
        bottom: TabBar(
          controller: _tabController,
          labelColor: AppColors.primary,
          unselectedLabelColor: isDark ? Colors.grey : const Color(0xFF64748B),
          indicatorColor: AppColors.primary,
          indicatorWeight: 3,
          labelStyle: const TextStyle(
            fontWeight: FontWeight.bold,
            fontSize: 13,
          ),
          tabs: [
            Tab(
              icon: const Icon(Icons.star_half_rounded, size: 20),
              text: 'تقييم الأداء الشهري (${allEvaluations.length})',
            ),
            Tab(
              icon: const Icon(Icons.lock_person_rounded, size: 20),
              text: 'الشكاوى والمقترحات (${allComplaints.length})',
            ),
          ],
        ),
      ),
      body: TabBarView(
        controller: _tabController,
        children: [
          // تبويب التقييمات الشهرية الفعلية
          _buildEvaluationsTab(allEvaluations, isDark),

          // تبويب الشكاوى والمقترحات السرية
          _buildComplaintsTab(allComplaints, isDark),
        ],
      ),
      floatingActionButton: FloatingActionButton.extended(
        onPressed: () => _showAddComplaintDialog(context),
        backgroundColor: AppColors.primary,
        icon: const Icon(Icons.send_rounded, color: Colors.white, size: 18),
        label: const Text(
          'إرسال شكوى / مقترح سري',
          style: TextStyle(
            color: Colors.white,
            fontWeight: FontWeight.bold,
            fontSize: 12.5,
          ),
        ),
      ),
    );
  }

  Widget _buildEvaluationsTab(List<Map<String, dynamic>> evals, bool isDark) {
    // تصفية التقييمات حسب الشهر المختار
    final monthEvals = evals.where((e) {
      final m =
          e['month']?.toString() ??
          e['evaluationMonth']?.toString() ??
          e['date']?.toString().substring(0, 7) ??
          '';
      return m == _selectedMonth || m.startsWith(_selectedMonth);
    }).toList();

    return RefreshIndicator(
      onRefresh: () async => ref.read(employeeDataProvider.notifier).refresh(),
      child: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          // شريط اختيار وتصفح الأشهر
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
            decoration: BoxDecoration(
              color: isDark ? AppColors.darkSurface : Colors.white,
              borderRadius: BorderRadius.circular(16),
              border: Border.all(
                color: isDark ? AppColors.darkBorder : const Color(0xFFE2E8F0),
              ),
            ),
            child: Row(
              mainAxisAlignment: MainAxisAlignment.spaceBetween,
              children: [
                IconButton(
                  icon: const Icon(Icons.arrow_forward_ios_rounded, size: 16),
                  onPressed: () => _changeMonth(1),
                  tooltip: 'الشهر القادم',
                ),
                Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    const Icon(
                      Icons.calendar_month_rounded,
                      size: 18,
                      color: AppColors.primary,
                    ),
                    const SizedBox(width: 8),
                    Text(
                      _getMonthLabel(_selectedMonth),
                      style: TextStyle(
                        fontWeight: FontWeight.bold,
                        fontSize: 14,
                        color: isDark ? Colors.white : const Color(0xFF0F172A),
                      ),
                    ),
                  ],
                ),
                IconButton(
                  icon: const Icon(Icons.arrow_back_ios_rounded, size: 16),
                  onPressed: () => _changeMonth(-1),
                  tooltip: 'الشهر السابق',
                ),
              ],
            ),
          ),
          const SizedBox(height: 16),

          if (monthEvals.isEmpty)
            _buildEmptyEvaluationsState(isDark)
          else
            ...monthEvals.map((ev) => _buildEvaluationCard(ev, isDark)),

          const SizedBox(height: 80),
        ],
      ),
    );
  }

  Widget _buildEmptyEvaluationsState(bool isDark) {
    return Container(
      margin: const EdgeInsets.only(top: 20),
      padding: const EdgeInsets.all(32),
      decoration: BoxDecoration(
        color: isDark ? AppColors.darkSurface : Colors.white,
        borderRadius: BorderRadius.circular(20),
        border: Border.all(
          color: isDark ? AppColors.darkBorder : const Color(0xFFE2E8F0),
        ),
      ),
      child: Column(
        children: [
          Container(
            padding: const EdgeInsets.all(16),
            decoration: BoxDecoration(
              color: AppColors.primary.withValues(alpha: 0.1),
              shape: BoxShape.circle,
            ),
            child: const Icon(
              Icons.assignment_turned_in_outlined,
              size: 48,
              color: AppColors.primary,
            ),
          ),
          const SizedBox(height: 16),
          Text(
            'لم يصدر تقييم لشهر ${_getMonthLabel(_selectedMonth)}',
            style: TextStyle(
              fontSize: 15,
              fontWeight: FontWeight.bold,
              color: isDark ? Colors.white : const Color(0xFF0F172A),
            ),
          ),
          const SizedBox(height: 8),
          Text(
            'يقوم مدير الفرع برفع تقييمات الأداء الشهرية ومراجعتها واعتمادها بالتنسيق مع الإدارة العليا.',
            textAlign: TextAlign.center,
            style: TextStyle(
              fontSize: 12,
              height: 1.5,
              color: isDark ? Colors.grey : const Color(0xFF64748B),
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildEvaluationCard(Map<String, dynamic> ev, bool isDark) {
    final evaluatorName =
        ev['evaluatorName']?.toString() ??
        ev['managerName']?.toString() ??
        'مدير الفرع';
    final branchName = ev['branchName']?.toString() ?? 'الفرع';
    final score =
        double.tryParse(
          ev['totalScore']?.toString() ?? ev['score']?.toString() ?? '0',
        ) ??
        0.0;
    final rating =
        ev['rating']?.toString() ??
        ev['grade']?.toString() ??
        (score >= 90 ? 'ممتاز' : (score >= 80 ? 'جيد جداً' : 'جيد'));
    final notes =
        ev['notes']?.toString() ??
        ev['managerNotes']?.toString() ??
        ev['comment']?.toString() ??
        '';
    final strengths = ev['strengths']?.toString() ?? '';
    final improvements = ev['improvements']?.toString() ?? '';
    final employeeStatus = ev['employeeStatus']?.toString();
    final employeeComment = ev['employeeComment']?.toString() ?? '';
    final evalId = ev['id']?.toString() ?? '';

    Color gradeColor = AppColors.morningShift;
    if (score < 75) gradeColor = AppColors.warning;
    if (score < 60) gradeColor = AppColors.danger;

    return Container(
      margin: const EdgeInsets.only(bottom: 16),
      padding: const EdgeInsets.all(18),
      decoration: BoxDecoration(
        color: isDark ? AppColors.darkSurface : Colors.white,
        borderRadius: BorderRadius.circular(20),
        border: Border.all(
          color: isDark ? AppColors.darkBorder : const Color(0xFFE2E8F0),
          width: 1.2,
        ),
        boxShadow: isDark
            ? null
            : [
                BoxShadow(
                  color: const Color(0xFF0F172A).withValues(alpha: 0.04),
                  blurRadius: 10,
                  offset: const Offset(0, 3),
                ),
              ],
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          // رأس بطاقة التقييم
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      'تقييم أداء: ${_getMonthLabel(_selectedMonth)}',
                      style: TextStyle(
                        fontWeight: FontWeight.bold,
                        fontSize: 15,
                        color: isDark ? Colors.white : const Color(0xFF0F172A),
                      ),
                    ),
                    const SizedBox(height: 2),
                    Text(
                      'المقيّم: $evaluatorName ($branchName)',
                      style: TextStyle(
                        fontSize: 11.5,
                        color: isDark ? Colors.grey : const Color(0xFF64748B),
                      ),
                    ),
                  ],
                ),
              ),
              Container(
                padding: const EdgeInsets.symmetric(
                  horizontal: 10,
                  vertical: 6,
                ),
                decoration: BoxDecoration(
                  color: gradeColor.withValues(alpha: 0.12),
                  borderRadius: BorderRadius.circular(12),
                  border: Border.all(color: gradeColor.withValues(alpha: 0.3)),
                ),
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Icon(Icons.star_rounded, size: 16, color: gradeColor),
                    const SizedBox(width: 4),
                    Text(
                      score > 0
                          ? '${score.toStringAsFixed(0)}% • $rating'
                          : rating,
                      style: TextStyle(
                        fontWeight: FontWeight.w900,
                        fontSize: 12,
                        color: gradeColor,
                      ),
                    ),
                  ],
                ),
              ),
            ],
          ),

          const SizedBox(height: 14),

          // ملاحظات مدير الفرع
          if (notes.isNotEmpty) ...[
            Container(
              padding: const EdgeInsets.all(12),
              decoration: BoxDecoration(
                color: isDark ? Colors.black26 : const Color(0xFFF8FAFC),
                borderRadius: BorderRadius.circular(12),
                border: Border.all(color: const Color(0xFFE2E8F0)),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const Row(
                    children: [
                      Icon(
                        Icons.rate_review_rounded,
                        size: 14,
                        color: AppColors.primary,
                      ),
                      SizedBox(width: 6),
                      Text(
                        'ملاحظات مدير الفرع وإشادة الأداء:',
                        style: TextStyle(
                          fontSize: 11.5,
                          fontWeight: FontWeight.bold,
                          color: AppColors.primary,
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 6),
                  Text(
                    notes,
                    style: TextStyle(
                      fontSize: 12,
                      height: 1.4,
                      color: isDark
                          ? Colors.grey.shade300
                          : const Color(0xFF334155),
                    ),
                  ),
                ],
              ),
            ),
            const SizedBox(height: 12),
          ],

          // نقاط القوة
          if (strengths.isNotEmpty) ...[
            Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const Icon(
                  Icons.thumb_up_alt_rounded,
                  size: 15,
                  color: AppColors.morningShift,
                ),
                const SizedBox(width: 6),
                Expanded(
                  child: Text(
                    'نقاط القوة: $strengths',
                    style: TextStyle(
                      fontSize: 11.5,
                      height: 1.35,
                      color: isDark
                          ? Colors.grey.shade300
                          : const Color(0xFF334155),
                    ),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 8),
          ],

          // فرص التحسين
          if (improvements.isNotEmpty) ...[
            Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const Icon(
                  Icons.trending_up_rounded,
                  size: 15,
                  color: AppColors.warning,
                ),
                const SizedBox(width: 6),
                Expanded(
                  child: Text(
                    'فرص التحسين والتطوير: $improvements',
                    style: TextStyle(
                      fontSize: 11.5,
                      height: 1.35,
                      color: isDark
                          ? Colors.grey.shade300
                          : const Color(0xFF334155),
                    ),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 12),
          ],

          const Divider(height: 20),

          // حالة رد الموظف على التقييم
          if (employeeStatus != null && employeeStatus.isNotEmpty) ...[
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
              decoration: BoxDecoration(
                color:
                    (employeeStatus == 'approved'
                            ? AppColors.morningShift
                            : AppColors.warning)
                        .withValues(alpha: 0.1),
                borderRadius: BorderRadius.circular(10),
              ),
              child: Row(
                children: [
                  Icon(
                    employeeStatus == 'approved'
                        ? Icons.check_circle_rounded
                        : Icons.info_outline_rounded,
                    size: 16,
                    color: employeeStatus == 'approved'
                        ? AppColors.morningShift
                        : AppColors.warning,
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Text(
                      employeeStatus == 'approved'
                          ? 'قمت بالموافقة والاعتماد على التقييم ✅'
                          : 'قمت بالرد مع التحفظ والاعتراض ⚠️',
                      style: TextStyle(
                        fontSize: 11.5,
                        fontWeight: FontWeight.bold,
                        color: employeeStatus == 'approved'
                            ? AppColors.morningShift
                            : AppColors.warning,
                      ),
                    ),
                  ),
                ],
              ),
            ),
            if (employeeComment.isNotEmpty) ...[
              const SizedBox(height: 6),
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: 4),
                child: Text(
                  'تعليقك المسجل: "$employeeComment"',
                  style: TextStyle(
                    fontSize: 11,
                    fontStyle: FontStyle.italic,
                    color: isDark ? Colors.grey : const Color(0xFF64748B),
                  ),
                ),
              ),
            ],
          ] else ...[
            // أزرار الرد على التقييم
            Row(
              children: [
                Expanded(
                  child: ElevatedButton.icon(
                    onPressed: _isSubmitting
                        ? null
                        : () => _respondToEvaluation(evalId, 'approved'),
                    icon: const Icon(
                      Icons.check_rounded,
                      size: 16,
                      color: Colors.white,
                    ),
                    label: const Text(
                      'موافق على التقييم',
                      style: TextStyle(
                        fontSize: 11.5,
                        fontWeight: FontWeight.bold,
                        color: Colors.white,
                      ),
                    ),
                    style: ElevatedButton.styleFrom(
                      backgroundColor: AppColors.morningShift,
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(10),
                      ),
                      padding: const EdgeInsets.symmetric(vertical: 10),
                    ),
                  ),
                ),
                const SizedBox(width: 10),
                Expanded(
                  child: OutlinedButton.icon(
                    onPressed: _isSubmitting
                        ? null
                        : () => _showRejectCommentDialog(evalId),
                    icon: const Icon(
                      Icons.edit_note_rounded,
                      size: 16,
                      color: AppColors.warning,
                    ),
                    label: const Text(
                      'اعتراض / تحفظ',
                      style: TextStyle(
                        fontSize: 11.5,
                        fontWeight: FontWeight.bold,
                        color: AppColors.warning,
                      ),
                    ),
                    style: OutlinedButton.styleFrom(
                      side: const BorderSide(color: AppColors.warning),
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(10),
                      ),
                      padding: const EdgeInsets.symmetric(vertical: 10),
                    ),
                  ),
                ),
              ],
            ),
          ],
        ],
      ),
    );
  }

  Widget _buildComplaintsTab(
    List<Map<String, dynamic>> complaints,
    bool isDark,
  ) {
    return RefreshIndicator(
      onRefresh: () async => ref.read(employeeDataProvider.notifier).refresh(),
      child: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          // بطاقة الأمان والسرية
          Container(
            padding: const EdgeInsets.all(16),
            decoration: BoxDecoration(
              color: isDark ? AppColors.darkSurface : Colors.white,
              borderRadius: BorderRadius.circular(18),
              border: Border.all(
                color: isDark ? AppColors.darkBorder : const Color(0xFFE2E8F0),
              ),
            ),
            child: Row(
              children: [
                Container(
                  padding: const EdgeInsets.all(10),
                  decoration: BoxDecoration(
                    color: AppColors.warning.withValues(alpha: 0.12),
                    borderRadius: BorderRadius.circular(12),
                  ),
                  child: const Icon(
                    Icons.security_rounded,
                    color: AppColors.warning,
                    size: 24,
                  ),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        'صندوق الشكاوى والمقترحات المباشر',
                        style: TextStyle(
                          fontWeight: FontWeight.bold,
                          fontSize: 13.5,
                          color: isDark
                              ? Colors.white
                              : const Color(0xFF0F172A),
                        ),
                      ),
                      const SizedBox(height: 3),
                      Text(
                        'رسالتك تصل مباشرة للمالك والإدارة العليا بسرية تامة دون اطلاع مدير الفرع.',
                        style: TextStyle(
                          fontSize: 11,
                          color: isDark ? Colors.grey : const Color(0xFF64748B),
                        ),
                      ),
                    ],
                  ),
                ),
              ],
            ),
          ),
          const SizedBox(height: 16),

          if (complaints.isEmpty)
            Container(
              margin: const EdgeInsets.only(top: 20),
              padding: const EdgeInsets.all(32),
              decoration: BoxDecoration(
                color: isDark ? AppColors.darkSurface : Colors.white,
                borderRadius: BorderRadius.circular(20),
                border: Border.all(
                  color: isDark
                      ? AppColors.darkBorder
                      : const Color(0xFFE2E8F0),
                ),
              ),
              child: Column(
                children: [
                  const Icon(
                    Icons.mark_email_read_outlined,
                    size: 48,
                    color: Colors.grey,
                  ),
                  const SizedBox(height: 16),
                  Text(
                    'لا توجد شكاوى أو مقترحات مسجلة',
                    style: TextStyle(
                      fontSize: 14.5,
                      fontWeight: FontWeight.bold,
                      color: isDark ? Colors.white : const Color(0xFF0F172A),
                    ),
                  ),
                  const SizedBox(height: 8),
                  Text(
                    'يمكنك تقديم أي شكوى أو مقترح عبر الزر أدناه وسيتم التعامل معها بأعلى درجات السرية والاهتمام.',
                    textAlign: TextAlign.center,
                    style: TextStyle(
                      fontSize: 11.5,
                      height: 1.4,
                      color: isDark ? Colors.grey : const Color(0xFF64748B),
                    ),
                  ),
                ],
              ),
            )
          else
            ...complaints.map((c) => _buildComplaintCard(c, isDark)),

          const SizedBox(height: 80),
        ],
      ),
    );
  }

  Widget _buildComplaintCard(Map<String, dynamic> c, bool isDark) {
    final subject =
        c['subject']?.toString() ??
        c['title']?.toString() ??
        c['reason']?.toString() ??
        'شكوى إدارية';
    final category = c['category']?.toString() ?? 'عام';
    final details = c['details']?.toString() ?? '';
    final date =
        c['createdAt']?.toString().split('T').first ??
        c['date']?.toString().split('T').first ??
        '—';
    final status = c['status']?.toString() ?? 'pending';
    final adminNotes =
        c['adminNotes']?.toString() ?? c['reply']?.toString() ?? '';

    final isResolved = status == 'approved' || status == 'resolved';

    return Container(
      margin: const EdgeInsets.only(bottom: 12),
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: isDark ? AppColors.darkSurface : Colors.white,
        borderRadius: BorderRadius.circular(16),
        border: Border.all(
          color: isResolved
              ? AppColors.morningShift.withValues(alpha: 0.3)
              : (isDark ? AppColors.darkBorder : const Color(0xFFE2E8F0)),
          width: 1.2,
        ),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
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
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                decoration: BoxDecoration(
                  color:
                      (isResolved ? AppColors.morningShift : AppColors.warning)
                          .withValues(alpha: 0.12),
                  borderRadius: BorderRadius.circular(8),
                ),
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Icon(
                      isResolved
                          ? Icons.check_circle_rounded
                          : Icons.pending_rounded,
                      size: 13,
                      color: isResolved
                          ? AppColors.morningShift
                          : AppColors.warning,
                    ),
                    const SizedBox(width: 4),
                    Text(
                      isResolved
                          ? 'تمت المعالجة والرد ✅'
                          : 'قيد النظر لدى الإدارة ⏳',
                      style: TextStyle(
                        fontSize: 10.5,
                        fontWeight: FontWeight.bold,
                        color: isResolved
                            ? AppColors.morningShift
                            : AppColors.warning,
                      ),
                    ),
                  ],
                ),
              ),
            ],
          ),
          const SizedBox(height: 10),
          Text(
            subject,
            style: TextStyle(
              fontSize: 13.5,
              fontWeight: FontWeight.bold,
              color: isDark ? Colors.white : const Color(0xFF0F172A),
            ),
          ),
          if (details.isNotEmpty) ...[
            const SizedBox(height: 6),
            Text(
              details,
              style: TextStyle(
                fontSize: 11.5,
                height: 1.4,
                color: isDark ? Colors.grey.shade300 : const Color(0xFF475569),
              ),
            ),
          ],
          const SizedBox(height: 8),
          Row(
            children: [
              const Icon(
                Icons.access_time_rounded,
                size: 12,
                color: Color(0xFF94A3B8),
              ),
              const SizedBox(width: 4),
              Text(
                'تاريخ التقديم: $date',
                style: const TextStyle(
                  fontSize: 10.5,
                  color: Color(0xFF94A3B8),
                ),
              ),
            ],
          ),
          if (adminNotes.isNotEmpty) ...[
            const SizedBox(height: 10),
            Container(
              padding: const EdgeInsets.all(10),
              decoration: BoxDecoration(
                color: AppColors.primary.withValues(alpha: 0.08),
                borderRadius: BorderRadius.circular(10),
                border: Border.all(
                  color: AppColors.primary.withValues(alpha: 0.2),
                ),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const Text(
                    'رد الإدارة العليا:',
                    style: TextStyle(
                      fontSize: 11,
                      fontWeight: FontWeight.bold,
                      color: AppColors.primary,
                    ),
                  ),
                  const SizedBox(height: 4),
                  Text(
                    adminNotes,
                    style: TextStyle(
                      fontSize: 11.5,
                      height: 1.35,
                      color: isDark ? Colors.white70 : const Color(0xFF1E293B),
                    ),
                  ),
                ],
              ),
            ),
          ],
        ],
      ),
    );
  }

  Future<void> _respondToEvaluation(
    String evalId,
    String status, [
    String comment = '',
  ]) async {
    final user = ref.read(authProvider).user;
    if (user == null) return;
    setState(() => _isSubmitting = true);

    try {
      final repo = ref.read(employeeRepositoryProvider);
      await repo.submitRequestToServer(
        user: user,
        requestType: 'evaluation_response',
        reqId: 'eval_resp_${DateTime.now().millisecondsSinceEpoch}',
        reason: status == 'approved'
            ? 'موافقة على تقييم الأداء الشهري'
            : 'تحفظ واعتراض على التقييم الشهري',
        details: comment.isNotEmpty ? comment : 'تم اعتماد الرد من قِبل الموظف',
        extraPayload: {
          'evaluationId': evalId,
          'employeeStatus': status,
          'employeeComment': comment,
          'respondedAt': DateTime.now().toIso8601String(),
        },
      );

      await ref.read(employeeDataProvider.notifier).refresh();

      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text(
              '✅ تم تسجيل وإرسال ردك على التقييم للإدارة العليا بنجاح',
            ),
            backgroundColor: AppColors.primary,
          ),
        );
      }
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text('تعذر إرسال الرد: $e'),
            backgroundColor: AppColors.danger,
          ),
        );
      }
    } finally {
      if (mounted) setState(() => _isSubmitting = false);
    }
  }

  void _showRejectCommentDialog(String evalId) {
    _commentController.clear();
    showDialog(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text(
          'إبداء ملاحظات أو تحفظ على التقييم',
          style: TextStyle(fontSize: 14.5, fontWeight: FontWeight.bold),
        ),
        content: TextField(
          controller: _commentController,
          maxLines: 4,
          decoration: const InputDecoration(
            hintText: 'اكتب أسباب الاعتراض أو النقاط التي ترغب في توضيحها للإدارة العليا...',
            hintStyle: TextStyle(fontSize: 12),
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx),
            child: const Text('إلغاء'),
          ),
          FilledButton(
            onPressed: () {
              final comment = _commentController.text.trim();
              if (comment.isEmpty) {
                ScaffoldMessenger.of(context).showSnackBar(
                  const SnackBar(
                    content: Text('يرجى كتابة سبب التحفظ أو الملاحظات'),
                  ),
                );
                return;
              }
              Navigator.pop(ctx);
              _respondToEvaluation(evalId, 'rejected', comment);
            },
            child: const Text('إرسال التحفظ'),
          ),
        ],
      ),
    );
  }

  void _showAddComplaintDialog(BuildContext context) {
    final subjectCtrl = TextEditingController();
    final detailsCtrl = TextEditingController();
    String category = 'رواتب واستحقاقات';
    final categories = [
      'رواتب واستحقاقات',
      'بيئة العمل والورديات',
      'تعامل الزملاء والفرع',
      'مقترحات تطويرية',
      'أخرى',
    ];

    showDialog(
      context: context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setDialogState) => AlertDialog(
          title: const Row(
            children: [
              Icon(Icons.lock_rounded, color: AppColors.warning, size: 20),
              SizedBox(width: 8),
              Text(
                'تقديم شكوى / مقترح سري',
                style: TextStyle(fontSize: 14.5, fontWeight: FontWeight.bold),
              ),
            ],
          ),
          content: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const Text(
                  'تصنيف الرسالة:',
                  style: TextStyle(fontSize: 11.5, fontWeight: FontWeight.bold),
                ),
                const SizedBox(height: 6),
                DropdownButtonFormField<String>(
                  initialValue: category,
                  items: categories
                      .map(
                        (c) => DropdownMenuItem(
                          value: c,
                          child: Text(
                            c,
                            style: const TextStyle(fontSize: 12.5),
                          ),
                        ),
                      )
                      .toList(),
                  onChanged: (val) {
                    if (val != null) setDialogState(() => category = val);
                  },
                  decoration: InputDecoration(
                    contentPadding: const EdgeInsets.symmetric(
                      horizontal: 12,
                      vertical: 8,
                    ),
                    border: OutlineInputBorder(
                      borderRadius: BorderRadius.circular(10),
                    ),
                  ),
                ),
                const SizedBox(height: 12),
                const Text(
                  'موضوع الشكوى / المقترح:',
                  style: TextStyle(fontSize: 11.5, fontWeight: FontWeight.bold),
                ),
                const SizedBox(height: 6),
                TextField(
                  controller: subjectCtrl,
                  decoration: InputDecoration(
                    hintText: 'مثال: خطأ في احتساب ساعات عمل فرع...',
                    hintStyle: const TextStyle(fontSize: 12),
                    contentPadding: const EdgeInsets.symmetric(
                      horizontal: 12,
                      vertical: 8,
                    ),
                    border: OutlineInputBorder(
                      borderRadius: BorderRadius.circular(10),
                    ),
                  ),
                ),
                const SizedBox(height: 12),
                const Text(
                  'تفاصيل الرسالة السرية:',
                  style: TextStyle(fontSize: 11.5, fontWeight: FontWeight.bold),
                ),
                const SizedBox(height: 6),
                TextField(
                  controller: detailsCtrl,
                  maxLines: 4,
                  decoration: InputDecoration(
                    hintText: 'اكتب كافة التفاصيل هنا...',
                    hintStyle: const TextStyle(fontSize: 12),
                    contentPadding: const EdgeInsets.all(12),
                    border: OutlineInputBorder(
                      borderRadius: BorderRadius.circular(10),
                    ),
                  ),
                ),
              ],
            ),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(ctx),
              child: const Text('إلغاء'),
            ),
            FilledButton(
              onPressed: () async {
                final subj = subjectCtrl.text.trim();
                final det = detailsCtrl.text.trim();
                if (subj.isEmpty || det.isEmpty) {
                  ScaffoldMessenger.of(context).showSnackBar(
                    const SnackBar(
                      content: Text('يرجى ملء الموضوع وتفاصيل الرسالة'),
                    ),
                  );
                  return;
                }
                Navigator.pop(ctx);

                final user = ref.read(authProvider).user;
                if (user == null) return;

                try {
                  final repo = ref.read(employeeRepositoryProvider);
                  await repo.submitRequestToServer(
                    user: user,
                    requestType: 'complaint',
                    reqId: 'complaint_${DateTime.now().millisecondsSinceEpoch}',
                    reason: subj,
                    details: det,
                    extraPayload: {
                      'category': category,
                      'subject': subj,
                      'isConfidential': true,
                    },
                  );

                  await ref.read(employeeDataProvider.notifier).refresh();

                  if (context.mounted) {
                    ScaffoldMessenger.of(context).showSnackBar(
                      const SnackBar(
                        content: Text(
                          '✅ تم إرسال رسالتك السرية إلى المالك والإدارة العليا بنجاح',
                        ),
                        backgroundColor: AppColors.primary,
                      ),
                    );
                  }
                } catch (e) {
                  if (context.mounted) {
                    ScaffoldMessenger.of(context).showSnackBar(
                      SnackBar(
                        content: Text('تعذر الإرسال: $e'),
                        backgroundColor: AppColors.danger,
                      ),
                    );
                  }
                }
              },
              child: const Text('إرسال الآن'),
            ),
          ],
        ),
      ),
    );
  }
}
