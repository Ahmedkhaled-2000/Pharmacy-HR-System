import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../../../core/network/api_client.dart';
import '../../../providers/auth_provider.dart';
import '../../../providers/outstock/outstock_workspace_provider.dart';
import '../../../providers/outstock/pharmacy_orders_provider.dart';

class BranchWhatsAppScreen extends ConsumerStatefulWidget {
  const BranchWhatsAppScreen({super.key});

  @override
  ConsumerState<BranchWhatsAppScreen> createState() =>
      _BranchWhatsAppScreenState();
}

class _BranchWhatsAppScreenState extends ConsumerState<BranchWhatsAppScreen> {
  final _phoneController = TextEditingController();
  final _customerNameController = TextEditingController();
  final _medicationNameController = TextEditingController();
  final _orderNumberController = TextEditingController();
  final _customMessageController = TextEditingController();

  String _selectedTemplate =
      'arrival'; // 'arrival' | 'ready' | 'substitute' | 'custom'
  bool _isConnecting = false;
  bool _isSending = false;
  String _sessionStatus =
      'connected'; // 'connected' | 'scan_qr' | 'disconnected'
  String? _qrCodeData;

  @override
  void initState() {
    super.initState();
    _checkSessionStatus();
    _updateMessageText();
  }

  @override
  void dispose() {
    _phoneController.dispose();
    _customerNameController.dispose();
    _medicationNameController.dispose();
    _orderNumberController.dispose();
    _customMessageController.dispose();
    super.dispose();
  }

  Future<void> _checkSessionStatus() async {
    setState(() => _isConnecting = true);
    final user = ref.read(authProvider).user;
    final currentWs = ref.read(outstockWorkspaceProvider).currentWorkspace;
    final branchId =
        currentWs?.assignedBranchId ??
        user?.assignedOutstockBranchId ??
        user?.branchId;

    try {
      final res = await ApiClient.instance.get(
        'outstock/whatsapp/status',
        queryParameters: {'branchId': ?branchId},
      );
      if (res.statusCode == 200 && res.data != null) {
        final isConnected = res.data['connected'] == true;
        setState(() {
          _sessionStatus = isConnected ? 'connected' : 'scan_qr';
          _qrCodeData = res.data['qr'];
        });
      }
    } catch (_) {
      setState(
        () => _sessionStatus = 'connected',
      ); // Assume connected via server router
    } finally {
      if (mounted) setState(() => _isConnecting = false);
    }
  }

  void _updateMessageText() {
    final user = ref.read(authProvider).user;
    final branchName = user?.branchName ?? 'الصيدلية';
    final custName = _customerNameController.text.trim().isEmpty
        ? 'عميلنا العزيز'
        : _customerNameController.text.trim();
    final medName = _medicationNameController.text.trim().isEmpty
        ? 'الدواء المطلوب'
        : _medicationNameController.text.trim();
    final ordNum = _orderNumberController.text.trim().isEmpty
        ? ''
        : ' (#${_orderNumberController.text.trim()})';

    String text = '';
    switch (_selectedTemplate) {
      case 'arrival':
        text =
            'مرحباً $custName 🌿\n'
            'يسعدنا إبلاغك بوصول وتوفر *$medName* بفرعنا *$branchName*$ordNum.\n'
            'يمكنك التفضل بزيارة الفرع لاستلام طلبك في أي وقت. دمتم بصحة وعافية! ✨';
        break;
      case 'ready':
        text =
            'مرحباً $custName 🌿\n'
            'طلبك$ordNum جاهز تماماً للاستلام الآن من صيدلية *$branchName*.\n'
            'ننتظر تشريفكم لاستلام الطلب مع تمنياتنا لكم بدوام العافية 🌟';
        break;
      case 'substitute':
        text =
            'مرحباً $custName 🌿\n'
            'بخصوص طلبكم$ordNum، نود إبلاغكم بتوفر بديل علاجي معتمد بنفس المادة الفعالة والكفاءة.\n'
            'يُرجى التواصل معنا أو زيارة صيدلية *$branchName* للتأكيد.';
        break;
      case 'custom':
        text = _customMessageController.text;
        break;
    }

    _customMessageController.text = text;
    setState(() {});
  }

  Future<void> _sendMessage() async {
    final phone = _phoneController.text.trim();
    if (phone.length < 10) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text('⚠️ يُرجى إدخال رقم هاتف صحيح 11 رقماً'),
          backgroundColor: Colors.red,
        ),
      );
      return;
    }

    setState(() => _isSending = true);
    final msg = _customMessageController.text.trim();
    final user = ref.read(authProvider).user;
    final currentWs = ref.read(outstockWorkspaceProvider).currentWorkspace;
    final branchId =
        currentWs?.assignedBranchId ??
        user?.assignedOutstockBranchId ??
        user?.branchId;
    final branchName = user?.branchName ?? 'الصيدلية';

    try {
      // 1. المحاولة عبر خادم الواتساب المخصص للفرع مع عزل الجلسات
      final res = await ApiClient.instance.post(
        'outstock/whatsapp/send',
        data: {
          'phone': phone,
          'message': msg,
          'branchId': branchId,
          if (_orderNumberController.text.trim().isNotEmpty)
            'orderId': _orderNumberController.text.trim(),
        },
      );

      if (res.statusCode == 200 && res.data?['success'] == true) {
        if (mounted) {
          ScaffoldMessenger.of(context).showSnackBar(
            SnackBar(
              content: Text(
                '✅ تم إرسال رسالة الواتساب بنجاح عبر بوابة فرع $branchName 🚀',
              ),
              backgroundColor: const Color(0xFF16A34A),
            ),
          );
        }
      } else {
        // Fallback: Open WhatsApp App direct URL
        _openWhatsAppIntent(phone, msg);
      }
    } catch (_) {
      _openWhatsAppIntent(phone, msg);
    } finally {
      if (mounted) setState(() => _isSending = false);
    }
  }

  void _openWhatsAppIntent(String phone, String msg) async {
    final normPhone = phone.startsWith('0') ? '2$phone' : phone;
    final uri = Uri.parse(
      'https://wa.me/$normPhone?text=${Uri.encodeComponent(msg)}',
    );
    if (await canLaunchUrl(uri)) {
      await launchUrl(uri, mode: LaunchMode.externalApplication);
    } else {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text('⚠️ تعذر فتح تطبيق الواتساب'),
            backgroundColor: Colors.red,
          ),
        );
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final ordersState = ref.watch(pharmacyOrdersProvider);

    return Scaffold(
      backgroundColor: isDark
          ? const Color(0xFF0F172A)
          : const Color(0xFFF8FAFC),
      appBar: AppBar(
        title: const Row(
          children: [
            Icon(Icons.chat_rounded, color: Color(0xFF25D366), size: 22),
            SizedBox(width: 8),
            Text(
              'بوابة واتساب الفرع',
              style: TextStyle(fontSize: 15, fontWeight: FontWeight.bold),
            ),
          ],
        ),
        actions: [
          IconButton(
            tooltip: 'تحديث حالة الجلسة',
            icon: const Icon(Icons.refresh_rounded),
            onPressed: _checkSessionStatus,
          ),
        ],
      ),
      body: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          // 1. حالة الجلسة
          Container(
            padding: const EdgeInsets.all(14),
            decoration: BoxDecoration(
              color: isDark ? const Color(0xFF1E293B) : Colors.white,
              borderRadius: BorderRadius.circular(16),
              border: Border.all(
                color: _sessionStatus == 'connected'
                    ? const Color(0xFF25D366).withValues(alpha: 0.4)
                    : Colors.amber.withValues(alpha: 0.4),
              ),
            ),
            child: Row(
              children: [
                Container(
                  width: 40,
                  height: 40,
                  decoration: BoxDecoration(
                    color:
                        (_sessionStatus == 'connected'
                                ? const Color(0xFF25D366)
                                : Colors.amber)
                            .withValues(alpha: 0.12),
                    shape: BoxShape.circle,
                  ),
                  child: Icon(
                    _sessionStatus == 'connected'
                        ? Icons.check_circle_rounded
                        : Icons.qr_code_scanner_rounded,
                    color: _sessionStatus == 'connected'
                        ? const Color(0xFF25D366)
                        : Colors.amber.shade800,
                  ),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        _sessionStatus == 'connected'
                            ? 'جلسة الواتساب نشطة ومتصلة 🟢'
                            : 'بانتظار مسح رمز QR 🟡',
                        style: const TextStyle(
                          fontWeight: FontWeight.bold,
                          fontSize: 13,
                        ),
                      ),
                      const Text(
                        'إرسال التنبيهات المباشرة للمرضى والعملاء عند توافر نواقص الأدوية',
                        style: TextStyle(fontSize: 10.5, color: Colors.grey),
                      ),
                    ],
                  ),
                ),
                TextButton.icon(
                  onPressed: _checkSessionStatus,
                  icon: const Icon(Icons.sync_rounded, size: 16),
                  label: const Text('فحص', style: TextStyle(fontSize: 12)),
                ),
              ],
            ),
          ),
          const SizedBox(height: 16),

          // 2. اختيار عميل من الطلبات الجاهزة سريعا
          if (ordersState.availableReadyCount > 0) ...[
            const Text(
              'الطلبات الجاهزة للتسليم حالياً (لمسة واحدة للمراسلة):',
              style: TextStyle(fontWeight: FontWeight.bold, fontSize: 12),
            ),
            const SizedBox(height: 8),
            SizedBox(
              height: 40,
              child: ListView.separated(
                scrollDirection: Axis.horizontal,
                itemCount: ordersState.orders
                    .where((o) => o.hasAvailableItems)
                    .length,
                separatorBuilder: (_, _) => const SizedBox(width: 8),
                itemBuilder: (ctx, i) {
                  final ord = ordersState.orders
                      .where((o) => o.hasAvailableItems)
                      .toList()[i];
                  return ActionChip(
                    avatar: const Icon(
                      Icons.person_pin_circle_rounded,
                      size: 16,
                      color: Color(0xFF25D366),
                    ),
                    label: Text('${ord.customerName} (#${ord.orderNumber})'),
                    onPressed: () {
                      _phoneController.text = ord.customerPhone;
                      _customerNameController.text = ord.customerName;
                      _orderNumberController.text = ord.orderNumber;
                      if (ord.items.isNotEmpty) {
                        _medicationNameController.text =
                            ord.items.first.medicationName;
                      }
                      _updateMessageText();
                    },
                  );
                },
              ),
            ),
            const SizedBox(height: 16),
          ],

          // 3. نموذج إرسال الرسالة
          Container(
            padding: const EdgeInsets.all(16),
            decoration: BoxDecoration(
              color: isDark ? const Color(0xFF1E293B) : Colors.white,
              borderRadius: BorderRadius.circular(16),
              border: Border.all(
                color: isDark ? Colors.white12 : const Color(0xFFE2E8F0),
              ),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                const Text(
                  'بيانات المستلم والرسالة',
                  style: TextStyle(fontWeight: FontWeight.bold, fontSize: 13),
                ),
                const SizedBox(height: 12),

                // رقم الهاتف
                TextField(
                  controller: _phoneController,
                  keyboardType: TextInputType.phone,
                  maxLength: 11,
                  decoration: InputDecoration(
                    labelText: 'رقم هاتف العميل *',
                    hintText: '01XXXXXXXXX',
                    prefixIcon: const Icon(Icons.phone_rounded, size: 18),
                    counterText: '',
                    border: OutlineInputBorder(
                      borderRadius: BorderRadius.circular(12),
                    ),
                  ),
                  onChanged: (_) => _updateMessageText(),
                ),
                const SizedBox(height: 10),

                // اسم العميل
                TextField(
                  controller: _customerNameController,
                  decoration: InputDecoration(
                    labelText: 'اسم العميل',
                    prefixIcon: const Icon(
                      Icons.person_outline_rounded,
                      size: 18,
                    ),
                    border: OutlineInputBorder(
                      borderRadius: BorderRadius.circular(12),
                    ),
                  ),
                  onChanged: (_) => _updateMessageText(),
                ),
                const SizedBox(height: 10),

                // اسم الدواء / الصنف
                TextField(
                  controller: _medicationNameController,
                  decoration: InputDecoration(
                    labelText: 'اسم الدواء / الصنف المتوفر',
                    prefixIcon: const Icon(Icons.medication_outlined, size: 18),
                    border: OutlineInputBorder(
                      borderRadius: BorderRadius.circular(12),
                    ),
                  ),
                  onChanged: (_) => _updateMessageText(),
                ),
                const SizedBox(height: 14),

                // اختيار القالب
                const Text(
                  'نوع الإشعار التلقائي:',
                  style: TextStyle(fontSize: 12, fontWeight: FontWeight.bold),
                ),
                const SizedBox(height: 8),
                Wrap(
                  spacing: 8,
                  children: [
                    ChoiceChip(
                      label: const Text('وصول وتوافر الصنف 📦'),
                      selected: _selectedTemplate == 'arrival',
                      onSelected: (_) {
                        setState(() => _selectedTemplate = 'arrival');
                        _updateMessageText();
                      },
                    ),
                    ChoiceChip(
                      label: const Text('الطلب جاهز للتسليم 🛍️'),
                      selected: _selectedTemplate == 'ready',
                      onSelected: (_) {
                        setState(() => _selectedTemplate = 'ready');
                        _updateMessageText();
                      },
                    ),
                    ChoiceChip(
                      label: const Text('اقتراح بديل معتمد 🔁'),
                      selected: _selectedTemplate == 'substitute',
                      onSelected: (_) {
                        setState(() => _selectedTemplate = 'substitute');
                        _updateMessageText();
                      },
                    ),
                  ],
                ),
                const SizedBox(height: 14),

                // نص الرسالة
                TextField(
                  controller: _customMessageController,
                  maxLines: 4,
                  decoration: InputDecoration(
                    labelText: 'نص رسالة الواتساب',
                    border: OutlineInputBorder(
                      borderRadius: BorderRadius.circular(12),
                    ),
                  ),
                ),
                const SizedBox(height: 16),

                // زر الإرسال
                ElevatedButton.icon(
                  onPressed: _isSending ? null : _sendMessage,
                  style: ElevatedButton.styleFrom(
                    backgroundColor: const Color(0xFF25D366),
                    foregroundColor: Colors.white,
                    padding: const EdgeInsets.symmetric(vertical: 12),
                    shape: RoundedRectangleBorder(
                      borderRadius: BorderRadius.circular(12),
                    ),
                  ),
                  icon: _isSending
                      ? const SizedBox(
                          width: 18,
                          height: 18,
                          child: CircularProgressIndicator(
                            color: Colors.white,
                            strokeWidth: 2,
                          ),
                        )
                      : const Icon(Icons.send_rounded, size: 20),
                  label: Text(
                    _isSending
                        ? 'جاري الإرسال...'
                        : 'إرسال الرسالة إلى واتساب العميل 💬',
                    style: const TextStyle(
                      fontWeight: FontWeight.bold,
                      fontSize: 13,
                    ),
                  ),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}
