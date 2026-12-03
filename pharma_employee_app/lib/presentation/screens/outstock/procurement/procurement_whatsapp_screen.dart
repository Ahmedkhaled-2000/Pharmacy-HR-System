import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:url_launcher/url_launcher.dart';
import '../../../../core/constants/app_colors.dart';
import '../../../../core/network/api_client.dart';

class ProcurementWhatsAppScreen extends ConsumerStatefulWidget {
  const ProcurementWhatsAppScreen({super.key});

  @override
  ConsumerState<ProcurementWhatsAppScreen> createState() =>
      _ProcurementWhatsAppScreenState();
}

class _ProcurementWhatsAppScreenState
    extends ConsumerState<ProcurementWhatsAppScreen> {
  bool _isLoading = true;
  bool _isConnected = false;
  String? _qrCodeBase64;
  String? _sessionStatusText;

  final _courierNameController =
      TextEditingController(text: 'كابتن أحمد محمود');
  final _courierPhoneController = TextEditingController(text: '01000000000');
  final _itemsSummaryController = TextEditingController(
      text: '5 علب كونكور 5 مجم + 3 علب جانوميت 50/1000 + 4 علب أوجمنتين 1 جم');
  final _arrivalTimeController = TextEditingController(text: 'خلال ساعتين');

  String? _selectedBranchPhone;
  String? _selectedBranchName;

  final List<Map<String, String>> _branchDirectory = [
    {
      'code': 'BR-101',
      'name': 'صيدلية سعيد بكري - قناة السويس',
      'phone': '01092005213'
    },
    {
      'code': 'BR-103',
      'name': 'المدينة الجامعية - عزبة سعد',
      'phone': '01272129532'
    },
    {'code': 'BR-104', 'name': 'منار الكومي - الحضرة الجديدة', 'phone': '01556674016'},
    {'code': 'BR-106', 'name': 'الفرع التجاري - سموحة', 'phone': '01012345678'},
    {'code': 'BR-HQ', 'name': 'المستودع الرئيسي - النواقص', 'phone': '01123456789'},
  ];

  @override
  void initState() {
    super.initState();
    if (_branchDirectory.isNotEmpty) {
      _selectedBranchPhone = _branchDirectory.first['phone'];
      _selectedBranchName = _branchDirectory.first['name'];
    }
    _checkWhatsAppSession();
  }

  @override
  void dispose() {
    _courierNameController.dispose();
    _courierPhoneController.dispose();
    _itemsSummaryController.dispose();
    _arrivalTimeController.dispose();
    super.dispose();
  }

  Future<void> _checkWhatsAppSession() async {
    setState(() => _isLoading = true);
    try {
      final client = ApiClient();
      final res = await client.get('/whatsapp/status');
      if (res.statusCode == 200 && res.data is Map) {
        final data = Map<String, dynamic>.from(res.data);
        final status = data['status']?.toString() ?? 'disconnected';
        final connected = status == 'connected' || data['connected'] == true;
        setState(() {
          _isConnected = connected;
          _qrCodeBase64 = data['qrCode']?.toString();
          _sessionStatusText = connected ? 'متصل وجاهز للخدمة 🟢' : 'غير متصل (يتطلب مسح الرمز) 🔴';
          _isLoading = false;
        });
        return;
      }
    } catch (_) {}

    if (mounted) {
      setState(() {
        _isConnected = false;
        _sessionStatusText = 'غير متصل بالخادم';
        _isLoading = false;
      });
    }
  }

  String _generateMessageText() {
    return '''*🚚 إشعار شحن وتوريد نواقص أدوية إلى ${_selectedBranchName ?? "الفرع"}*

تحية طيبة زملاءنا الأفاضل،
نفيدكم بخروج شحنة توريد النواقص المطلوبة لفرعكم وجاري التوصيل الآن.

📦 *بيانات الشحنة:*
• *رقم إذن التوريد:* DISP-${DateTime.now().millisecondsSinceEpoch.toString().substring(7)}
• *مندوب التوصيل:* ${_courierNameController.text.trim()}
• *هاتف المندوب:* ${_courierPhoneController.text.trim()}
• *وقت الوصول المتوقع:* ${_arrivalTimeController.text.trim()}

💊 *ملخص الأصناف:*
${_itemsSummaryController.text.trim()}

يرجى فحص ومطابقة الأصناف فور الاستلام وتأكيد الاستلام عبر النظام.
*إدارة المشتريات والتوريدات المركزية*''';
  }

  Future<void> _sendViaWhatsAppServer() async {
    final phone = _selectedBranchPhone;
    if (phone == null || phone.isEmpty) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('يرجى تحديد هاتف الفرع أولاً')),
      );
      return;
    }

    final msg = _generateMessageText();

    try {
      final client = ApiClient();
      final res = await client.post(
        '/whatsapp/send',
        data: {
          'phone': phone,
          'message': msg,
        },
      );

      if (mounted) {
        if (res.statusCode == 200) {
          ScaffoldMessenger.of(context).showSnackBar(
            const SnackBar(
              content: Text('✅ تم إرسال رسالة الشحن للفرع بنجاح عبر خادم الواتساب'),
              backgroundColor: Color(0xFF16A34A),
            ),
          );
        } else {
          _sendViaWhatsAppDirectUrl(phone, msg);
        }
      }
    } catch (_) {
      if (mounted) {
        _sendViaWhatsAppDirectUrl(phone, msg);
      }
    }
  }

  Future<void> _sendViaWhatsAppDirectUrl(String phone, String text) async {
    String clean = phone.replaceAll(RegExp(r'[^0-9]'), '');
    if (clean.startsWith('0')) {
      clean = '20${clean.substring(1)}';
    }
    final url = Uri.parse('https://wa.me/$clean?text=${Uri.encodeComponent(text)}');
    if (await canLaunchUrl(url)) {
      await launchUrl(url, mode: LaunchMode.externalApplication);
    } else {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('تعذر فتح تطبيق الواتساب')),
        );
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;

    return Scaffold(
      backgroundColor: isDark ? const Color(0xFF0F172A) : const Color(0xFFF8FAFC),
      appBar: AppBar(
        title: const Text(
          'مركز واتساب المشتريات والتوريدات',
          style: TextStyle(fontSize: 16, fontWeight: FontWeight.bold),
        ),
        actions: [
          IconButton(
            icon: const Icon(Icons.refresh_rounded),
            tooltip: 'تحديث حالة الجلسة',
            onPressed: _checkWhatsAppSession,
          ),
        ],
      ),
      body: _isLoading
          ? const Center(child: CircularProgressIndicator(color: AppColors.primary))
          : SingleChildScrollView(
              padding: const EdgeInsets.all(16),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  // Session Status Card
                  Container(
                    padding: const EdgeInsets.all(14),
                    decoration: BoxDecoration(
                      color: _isConnected
                          ? const Color(0xFF16A34A).withValues(alpha: 0.1)
                          : const Color(0xFFE11D48).withValues(alpha: 0.1),
                      borderRadius: BorderRadius.circular(16),
                      border: Border.all(
                        color: _isConnected
                            ? const Color(0xFF16A34A).withValues(alpha: 0.3)
                            : const Color(0xFFE11D48).withValues(alpha: 0.3),
                      ),
                    ),
                    child: Row(
                      children: [
                        Icon(
                          _isConnected
                              ? Icons.check_circle_rounded
                              : Icons.phonelink_erase_rounded,
                          color: _isConnected
                              ? const Color(0xFF16A34A)
                              : const Color(0xFFE11D48),
                          size: 26,
                        ),
                        const SizedBox(width: 12),
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              const Text(
                                'حالة جلسة واتساب المشتريات',
                                style: TextStyle(
                                  fontWeight: FontWeight.bold,
                                  fontSize: 13,
                                ),
                              ),
                              const SizedBox(height: 2),
                              Text(
                                _sessionStatusText ?? '',
                                style: TextStyle(
                                  fontSize: 11.5,
                                  color: _isConnected
                                      ? const Color(0xFF16A34A)
                                      : const Color(0xFFE11D48),
                                  fontWeight: FontWeight.w600,
                                ),
                              ),
                            ],
                          ),
                        ),
                        TextButton.icon(
                          onPressed: _checkWhatsAppSession,
                          icon: const Icon(Icons.sync_rounded, size: 16),
                          label: const Text('فحص'),
                        ),
                      ],
                    ),
                  ),

                  // QR Code if not connected
                  if (!_isConnected && _qrCodeBase64 != null) ...[
                    const SizedBox(height: 16),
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
                        children: [
                          const Text(
                            'امسح الرمز لربط واتساب المشتريات بالخادم',
                            style: TextStyle(fontWeight: FontWeight.bold, fontSize: 13),
                          ),
                          const SizedBox(height: 12),
                          ClipRRect(
                            borderRadius: BorderRadius.circular(12),
                            child: Image.memory(
                              base64Decode(_qrCodeBase64!.split(',').last),
                              width: 180,
                              height: 180,
                              fit: BoxFit.contain,
                            ),
                          ),
                        ],
                      ),
                    ),
                  ],

                  const SizedBox(height: 16),

                  // Dispatch Form Card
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
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        const Row(
                          children: [
                            Icon(Icons.mark_chat_unread_rounded,
                                color: Color(0xFF16A34A), size: 20),
                            SizedBox(width: 8),
                            Text(
                              'صياغة رسالة توريد وشحن النواقص للفروع',
                              style: TextStyle(
                                fontWeight: FontWeight.bold,
                                fontSize: 13.5,
                              ),
                            ),
                          ],
                        ),
                        const SizedBox(height: 14),

                        // Branch Directory Selector
                        const Text('الفرع المستهدف للاستلام:',
                            style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600)),
                        const SizedBox(height: 6),
                        Container(
                          padding: const EdgeInsets.symmetric(horizontal: 12),
                          decoration: BoxDecoration(
                            borderRadius: BorderRadius.circular(10),
                            border: Border.all(
                              color: isDark ? Colors.white24 : const Color(0xFFCBD5E1),
                            ),
                          ),
                          child: DropdownButtonHideUnderline(
                            child: DropdownButton<String>(
                              isExpanded: true,
                              value: _selectedBranchPhone,
                              items: _branchDirectory.map((b) {
                                return DropdownMenuItem(
                                  value: b['phone'],
                                  child: Text('${b['name']} (${b['phone']})',
                                      style: const TextStyle(fontSize: 12.5)),
                                );
                              }).toList(),
                              onChanged: (val) {
                                setState(() {
                                  _selectedBranchPhone = val;
                                  final match = _branchDirectory
                                      .firstWhere((b) => b['phone'] == val);
                                  _selectedBranchName = match['name'];
                                });
                              },
                            ),
                          ),
                        ),

                        const SizedBox(height: 12),
                        Row(
                          children: [
                            Expanded(
                              child: TextField(
                                controller: _courierNameController,
                                decoration: const InputDecoration(
                                  labelText: 'اسم مندوب الشحن',
                                  prefixIcon: Icon(Icons.person_outline_rounded, size: 18),
                                ),
                              ),
                            ),
                            const SizedBox(width: 10),
                            Expanded(
                              child: TextField(
                                controller: _courierPhoneController,
                                keyboardType: TextInputType.phone,
                                decoration: const InputDecoration(
                                  labelText: 'هاتف المندوب',
                                  prefixIcon: Icon(Icons.phone_outlined, size: 18),
                                ),
                              ),
                            ),
                          ],
                        ),

                        const SizedBox(height: 10),
                        TextField(
                          controller: _arrivalTimeController,
                          decoration: const InputDecoration(
                            labelText: 'وقت الوصول المتوقع',
                            prefixIcon: Icon(Icons.access_time_rounded, size: 18),
                          ),
                        ),

                        const SizedBox(height: 10),
                        TextField(
                          controller: _itemsSummaryController,
                          maxLines: 2,
                          decoration: const InputDecoration(
                            labelText: 'ملخص الأصناف المحملة في الشحنة',
                            prefixIcon: Icon(Icons.medication_rounded, size: 18),
                          ),
                        ),

                        const SizedBox(height: 14),

                        // Message Preview Box
                        Container(
                          padding: const EdgeInsets.all(12),
                          decoration: BoxDecoration(
                            color: isDark
                                ? const Color(0xFF0F172A)
                                : const Color(0xFFF1F5F9),
                            borderRadius: BorderRadius.circular(12),
                            border: Border.all(
                              color: isDark ? Colors.white12 : const Color(0xFFE2E8F0),
                            ),
                          ),
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              const Text('معاينة نص الرسالة قبل الإرسال:',
                                  style: TextStyle(
                                      fontSize: 11,
                                      fontWeight: FontWeight.bold,
                                      color: Colors.grey)),
                              const SizedBox(height: 6),
                              Text(
                                _generateMessageText(),
                                style: const TextStyle(fontSize: 11.5, height: 1.4),
                              ),
                            ],
                          ),
                        ),

                        const SizedBox(height: 16),

                        // Send Actions
                        Row(
                          children: [
                            Expanded(
                              flex: 2,
                              child: ElevatedButton.icon(
                                onPressed: _sendViaWhatsAppServer,
                                style: ElevatedButton.styleFrom(
                                  backgroundColor: const Color(0xFF16A34A),
                                  foregroundColor: Colors.white,
                                  padding: const EdgeInsets.symmetric(vertical: 12),
                                  shape: RoundedRectangleBorder(
                                    borderRadius: BorderRadius.circular(12),
                                  ),
                                ),
                                icon: const Icon(Icons.send_rounded, size: 18),
                                label: const Text(
                                  'إرسال للفرع عبر خادم الواتساب ⚡',
                                  style: TextStyle(
                                      fontWeight: FontWeight.bold, fontSize: 12.5),
                                ),
                              ),
                            ),
                            const SizedBox(width: 8),
                            Expanded(
                              child: OutlinedButton.icon(
                                onPressed: () {
                                  if (_selectedBranchPhone != null) {
                                    _sendViaWhatsAppDirectUrl(
                                      _selectedBranchPhone!,
                                      _generateMessageText(),
                                    );
                                  }
                                },
                                style: OutlinedButton.styleFrom(
                                  padding: const EdgeInsets.symmetric(vertical: 12),
                                  shape: RoundedRectangleBorder(
                                    borderRadius: BorderRadius.circular(12),
                                  ),
                                ),
                                icon: const Icon(Icons.open_in_new_rounded, size: 16),
                                label: const Text('تطبيق واتساب',
                                    style: TextStyle(fontSize: 11.5)),
                              ),
                            ),
                          ],
                        ),
                      ],
                    ),
                  ),
                ],
              ),
            ),
    );
  }
}
