import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:intl/intl.dart';
import 'package:pdf/pdf.dart';
import 'package:pdf/widgets.dart' as pw;
import 'package:printing/printing.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../data/models/outstock/outstock_order_model.dart';

/// 📄 خدمة توليد فواتير الـ PDF ومشاركتها عبر الواتساب والطباعة
class OrderPdfInvoiceService {
  OrderPdfInvoiceService._();
  static final OrderPdfInvoiceService instance = OrderPdfInvoiceService._();

  /// توليد مستند PDF احترافي كامل للطلب
  Future<Uint8List> generateInvoicePdf({
    required OutstockOrderModel order,
    String pharmacyName = 'صيدليات مداواة',
    String? branchPhone,
    String? branchAddress,
  }) async {
    final doc = pw.Document();
    final fontCairo = await PdfGoogleFonts.cairoRegular();
    final fontCairoBold = await PdfGoogleFonts.cairoBold();

    final dateFormat = DateFormat('yyyy/MM/dd - hh:mm a');
    final orderDateStr = dateFormat.format(order.createdAt);

    final hasEstimated = order.items.any(
      (it) =>
          it.isPriceEstimated || (it.minPrice != null && it.maxPrice != null),
    );
    double totalMin = 0.0;
    double totalMax = 0.0;
    for (final it in order.items) {
      if (it.isPriceEstimated || (it.minPrice != null && it.maxPrice != null)) {
        totalMin += it.priceMin * it.quantity;
        totalMax += it.priceMax * it.quantity;
      } else {
        totalMin += it.price * it.quantity;
        totalMax += it.price * it.quantity;
      }
    }
    if (!hasEstimated && order.totalAmount > 0) {
      totalMin = order.totalAmount;
      totalMax = order.totalAmount;
    }
    final disc = order.discountAmount;
    final isPercent = order.discountType == 'percentage';
    final double discMin = isPercent ? (totalMin * disc / 100) : disc;
    final double discMax = isPercent ? (totalMax * disc / 100) : disc;
    final double netMin = (totalMin - discMin).clamp(0.0, double.infinity);
    final double netMax = (totalMax - discMax).clamp(0.0, double.infinity);
    final double paid = order.depositAmount;
    final double remMin = (netMin - paid).clamp(0.0, double.infinity);
    final double remMax = (netMax - paid).clamp(0.0, double.infinity);

    doc.addPage(
      pw.Page(
        pageFormat: PdfPageFormat.a4,
        margin: const pw.EdgeInsets.all(32),
        build: (pw.Context ctx) {
          return pw.Column(
            crossAxisAlignment: pw.CrossAxisAlignment.stretch,
            children: [
              // 1. ترويسة الفاتورة
              pw.Container(
                padding: const pw.EdgeInsets.all(16),
                decoration: pw.BoxDecoration(
                  color: PdfColors.blueGrey50,
                  borderRadius: pw.BorderRadius.circular(12),
                  border: pw.Border.all(color: PdfColors.blueGrey200),
                ),
                child: pw.Row(
                  mainAxisAlignment: pw.MainAxisAlignment.spaceBetween,
                  children: [
                    pw.Column(
                      crossAxisAlignment: pw.CrossAxisAlignment.start,
                      children: [
                        pw.Text(
                          'فاتورة طلب أدوية ونواقص',
                          textDirection: pw.TextDirection.rtl,
                          style: pw.TextStyle(
                            font: fontCairoBold,
                            fontSize: 18,
                            color: PdfColors.blue800,
                          ),
                        ),
                        pw.SizedBox(height: 4),
                        pw.Text(
                          'رقم الطلب: #${order.orderNumber}',
                          textDirection: pw.TextDirection.rtl,
                          style: pw.TextStyle(
                            font: fontCairoBold,
                            fontSize: 12,
                          ),
                        ),
                        pw.Text(
                          'التاريخ: $orderDateStr',
                          textDirection: pw.TextDirection.rtl,
                          style: pw.TextStyle(
                            font: fontCairo,
                            fontSize: 10,
                            color: PdfColors.grey700,
                          ),
                        ),
                      ],
                    ),
                    pw.Column(
                      crossAxisAlignment: pw.CrossAxisAlignment.end,
                      children: [
                        pw.Text(
                          pharmacyName,
                          textDirection: pw.TextDirection.rtl,
                          style: pw.TextStyle(
                            font: fontCairoBold,
                            fontSize: 16,
                          ),
                        ),
                        if (order.branchName.isNotEmpty)
                          pw.Text(
                            'فرع: ${order.branchName}',
                            textDirection: pw.TextDirection.rtl,
                            style: pw.TextStyle(font: fontCairo, fontSize: 11),
                          ),
                        if (branchAddress != null && branchAddress.isNotEmpty)
                          pw.Text(
                            branchAddress,
                            textDirection: pw.TextDirection.rtl,
                            style: pw.TextStyle(
                              font: fontCairo,
                              fontSize: 10,
                              color: PdfColors.grey700,
                            ),
                          ),
                        if (branchPhone != null && branchPhone.isNotEmpty)
                          pw.Text(
                            'هاتف: $branchPhone',
                            textDirection: pw.TextDirection.rtl,
                            style: pw.TextStyle(
                              font: fontCairo,
                              fontSize: 10,
                              color: PdfColors.grey700,
                            ),
                          ),
                      ],
                    ),
                  ],
                ),
              ),
              pw.SizedBox(height: 20),

              // 2. بيانات العميل والصيدلي
              pw.Container(
                padding: const pw.EdgeInsets.all(12),
                decoration: pw.BoxDecoration(
                  border: pw.Border.all(color: PdfColors.grey300),
                  borderRadius: pw.BorderRadius.circular(8),
                ),
                child: pw.Row(
                  mainAxisAlignment: pw.MainAxisAlignment.spaceBetween,
                  children: [
                    pw.Column(
                      crossAxisAlignment: pw.CrossAxisAlignment.start,
                      children: [
                        pw.Text(
                          'بيانات العميل المستلم:',
                          textDirection: pw.TextDirection.rtl,
                          style: pw.TextStyle(
                            font: fontCairoBold,
                            fontSize: 11,
                            color: PdfColors.grey800,
                          ),
                        ),
                        pw.SizedBox(height: 2),
                        pw.Text(
                          'الاسم: ${order.customerName.isEmpty ? "عميل صيدلية" : order.customerName}',
                          textDirection: pw.TextDirection.rtl,
                          style: pw.TextStyle(
                            font: fontCairoBold,
                            fontSize: 11,
                          ),
                        ),
                        if (order.customerPhone.isNotEmpty)
                          pw.Text(
                            'الهاتف: ${order.customerPhone}',
                            textDirection: pw.TextDirection.ltr,
                            style: pw.TextStyle(font: fontCairo, fontSize: 10),
                          ),
                        if (order.customerAddress != null &&
                            order.customerAddress!.isNotEmpty)
                          pw.Text(
                            'العنوان / الحي: ${order.customerAddress}',
                            textDirection: pw.TextDirection.rtl,
                            style: pw.TextStyle(font: fontCairo, fontSize: 10),
                          ),
                      ],
                    ),
                    pw.Column(
                      crossAxisAlignment: pw.CrossAxisAlignment.end,
                      children: [
                        pw.Text(
                          'الصيدلي المستلم للطلب:',
                          textDirection: pw.TextDirection.rtl,
                          style: pw.TextStyle(
                            font: fontCairoBold,
                            fontSize: 11,
                            color: PdfColors.grey800,
                          ),
                        ),
                        pw.SizedBox(height: 2),
                        pw.Text(
                          order.orderReceiverName.isEmpty
                              ? 'صيدلي الفرع'
                              : order.orderReceiverName,
                          textDirection: pw.TextDirection.rtl,
                          style: pw.TextStyle(font: fontCairo, fontSize: 10),
                        ),
                        pw.Text(
                          'كود الصيدلي: ${order.orderReceiverCode}',
                          textDirection: pw.TextDirection.rtl,
                          style: pw.TextStyle(
                            font: fontCairo,
                            fontSize: 10,
                            color: PdfColors.grey600,
                          ),
                        ),
                      ],
                    ),
                  ],
                ),
              ),
              pw.SizedBox(height: 20),

              // 3. جدول الأصناف والكميات
              pw.Text(
                'بيانات الأصناف المطلوبة:',
                textDirection: pw.TextDirection.rtl,
                style: pw.TextStyle(font: fontCairoBold, fontSize: 12),
              ),
              pw.SizedBox(height: 8),
              pw.Table(
                border: pw.TableBorder.all(
                  color: PdfColors.grey300,
                  width: 0.5,
                ),
                columnWidths: {
                  0: const pw.FlexColumnWidth(1.5), // الإجمالي
                  1: const pw.FlexColumnWidth(1.2), // السعر
                  2: const pw.FlexColumnWidth(1.0), // الكمية
                  3: const pw.FlexColumnWidth(1.2), // التصنيف
                  4: const pw.FlexColumnWidth(3.0), // الصنف
                  5: const pw.FixedColumnWidth(30), // #
                },
                children: [
                  pw.TableRow(
                    decoration: const pw.BoxDecoration(
                      color: PdfColors.blueGrey100,
                    ),
                    children: [
                      pw.Padding(
                        padding: const pw.EdgeInsets.all(6),
                        child: pw.Text(
                          'الإجمالي',
                          textDirection: pw.TextDirection.rtl,
                          textAlign: pw.TextAlign.center,
                          style: pw.TextStyle(font: fontCairoBold, fontSize: 9),
                        ),
                      ),
                      pw.Padding(
                        padding: const pw.EdgeInsets.all(6),
                        child: pw.Text(
                          'سعر الوحدة',
                          textDirection: pw.TextDirection.rtl,
                          textAlign: pw.TextAlign.center,
                          style: pw.TextStyle(font: fontCairoBold, fontSize: 9),
                        ),
                      ),
                      pw.Padding(
                        padding: const pw.EdgeInsets.all(6),
                        child: pw.Text(
                          'الكمية',
                          textDirection: pw.TextDirection.rtl,
                          textAlign: pw.TextAlign.center,
                          style: pw.TextStyle(font: fontCairoBold, fontSize: 9),
                        ),
                      ),
                      pw.Padding(
                        padding: const pw.EdgeInsets.all(6),
                        child: pw.Text(
                          'النوع',
                          textDirection: pw.TextDirection.rtl,
                          textAlign: pw.TextAlign.center,
                          style: pw.TextStyle(font: fontCairoBold, fontSize: 9),
                        ),
                      ),
                      pw.Padding(
                        padding: const pw.EdgeInsets.all(6),
                        child: pw.Text(
                          'اسم المستحضر / الدواء',
                          textDirection: pw.TextDirection.rtl,
                          textAlign: pw.TextAlign.right,
                          style: pw.TextStyle(font: fontCairoBold, fontSize: 9),
                        ),
                      ),
                      pw.Padding(
                        padding: const pw.EdgeInsets.all(6),
                        child: pw.Text(
                          '#',
                          textAlign: pw.TextAlign.center,
                          style: pw.TextStyle(font: fontCairoBold, fontSize: 9),
                        ),
                      ),
                    ],
                  ),
                  ...order.items.asMap().entries.map((entry) {
                    final idx = entry.key + 1;
                    final it = entry.value;
                    final isEst =
                        it.isPriceEstimated ||
                        (it.minPrice != null && it.maxPrice != null);
                    final lineTotalStr = isEst
                        ? '${(it.priceMin * it.quantity).toStringAsFixed(1)} - ${(it.priceMax * it.quantity).toStringAsFixed(1)}'
                        : (it.price * it.quantity).toStringAsFixed(2);
                    final unitPriceStr = isEst
                        ? '${it.priceMin.toStringAsFixed(1)} - ${it.priceMax.toStringAsFixed(1)}'
                        : it.price.toStringAsFixed(2);
                    return pw.TableRow(
                      children: [
                        pw.Padding(
                          padding: const pw.EdgeInsets.all(6),
                          child: pw.Text(
                            '$lineTotalStr ج.م',
                            textAlign: pw.TextAlign.center,
                            style: pw.TextStyle(
                              font: fontCairoBold,
                              fontSize: isEst ? 7.5 : 9,
                            ),
                          ),
                        ),
                        pw.Padding(
                          padding: const pw.EdgeInsets.all(6),
                          child: pw.Text(
                            unitPriceStr,
                            textAlign: pw.TextAlign.center,
                            style: pw.TextStyle(
                              font: fontCairo,
                              fontSize: isEst ? 7 : 8.5,
                            ),
                          ),
                        ),
                        pw.Padding(
                          padding: const pw.EdgeInsets.all(6),
                          child: pw.Text(
                            '${it.quantity} ${it.unitType}',
                            textDirection: pw.TextDirection.rtl,
                            textAlign: pw.TextAlign.center,
                            style: pw.TextStyle(font: fontCairo, fontSize: 8.5),
                          ),
                        ),
                        pw.Padding(
                          padding: const pw.EdgeInsets.all(6),
                          child: pw.Text(
                            it.category == OutstockItemCategory.cosmetics
                                ? 'مستحضر تجميل'
                                : 'دواء بشري',
                            textDirection: pw.TextDirection.rtl,
                            textAlign: pw.TextAlign.center,
                            style: pw.TextStyle(font: fontCairo, fontSize: 8),
                          ),
                        ),
                        pw.Padding(
                          padding: const pw.EdgeInsets.all(6),
                          child: pw.Text(
                            isEst
                                ? '${it.medicationName} (سعر تقديري ⭐)'
                                : it.medicationName,
                            textDirection: pw.TextDirection.rtl,
                            style: pw.TextStyle(
                              font: fontCairoBold,
                              fontSize: 9,
                            ),
                          ),
                        ),
                        pw.Padding(
                          padding: const pw.EdgeInsets.all(6),
                          child: pw.Text(
                            '$idx',
                            textAlign: pw.TextAlign.center,
                            style: pw.TextStyle(font: fontCairo, fontSize: 8.5),
                          ),
                        ),
                      ],
                    );
                  }),
                ],
              ),
              pw.SizedBox(height: 16),

              // 4. الحساب المالي الإجمالي والعربون
              pw.Align(
                alignment: pw.Alignment.centerLeft,
                child: pw.Container(
                  width: 270,
                  padding: const pw.EdgeInsets.all(10),
                  decoration: pw.BoxDecoration(
                    border: pw.Border.all(color: PdfColors.grey400),
                    borderRadius: pw.BorderRadius.circular(8),
                    color: PdfColors.grey50,
                  ),
                  child: pw.Column(
                    children: [
                      pw.Row(
                        mainAxisAlignment: pw.MainAxisAlignment.spaceBetween,
                        children: [
                          pw.Text(
                            hasEstimated
                                ? 'من ${totalMin.toStringAsFixed(1)} إلى ${totalMax.toStringAsFixed(1)} ج.م'
                                : '${order.totalAmount.toStringAsFixed(2)} ج.م',
                            style: pw.TextStyle(
                              font: fontCairoBold,
                              fontSize: hasEstimated ? 9.5 : 11,
                            ),
                          ),
                          pw.Text(
                            'الإجمالي:',
                            textDirection: pw.TextDirection.rtl,
                            style: pw.TextStyle(font: fontCairo, fontSize: 11),
                          ),
                        ],
                      ),
                      if (disc > 0) ...[
                        pw.SizedBox(height: 4),
                        pw.Row(
                          mainAxisAlignment: pw.MainAxisAlignment.spaceBetween,
                          children: [
                            pw.Text(
                              '${disc.toStringAsFixed(1)} ${isPercent ? '%' : 'ج.م'}',
                              style: pw.TextStyle(
                                font: fontCairo,
                                fontSize: 10,
                              ),
                            ),
                            pw.Text(
                              'الخصم:',
                              textDirection: pw.TextDirection.rtl,
                              style: pw.TextStyle(
                                font: fontCairo,
                                fontSize: 10,
                              ),
                            ),
                          ],
                        ),
                        pw.SizedBox(height: 4),
                        pw.Row(
                          mainAxisAlignment: pw.MainAxisAlignment.spaceBetween,
                          children: [
                            pw.Text(
                              hasEstimated
                                  ? 'من ${netMin.toStringAsFixed(1)} إلى ${netMax.toStringAsFixed(1)} ج.م'
                                  : '${(order.netAmount > 0 ? order.netAmount : (order.totalAmount - discMin)).toStringAsFixed(2)} ج.م',
                              style: pw.TextStyle(
                                font: fontCairoBold,
                                fontSize: hasEstimated ? 9.5 : 10.5,
                              ),
                            ),
                            pw.Text(
                              'الصافي المطلوب:',
                              textDirection: pw.TextDirection.rtl,
                              style: pw.TextStyle(
                                font: fontCairo,
                                fontSize: 10.5,
                              ),
                            ),
                          ],
                        ),
                      ],
                      pw.SizedBox(height: 4),
                      pw.Row(
                        mainAxisAlignment: pw.MainAxisAlignment.spaceBetween,
                        children: [
                          pw.Text(
                            '${paid.toStringAsFixed(2)} ج.م',
                            style: pw.TextStyle(
                              font: fontCairoBold,
                              fontSize: 11,
                              color: PdfColors.blue800,
                            ),
                          ),
                          pw.Text(
                            'العربون المدفوع (${order.paymentMethod}):',
                            textDirection: pw.TextDirection.rtl,
                            style: pw.TextStyle(font: fontCairo, fontSize: 10),
                          ),
                        ],
                      ),
                      pw.Divider(thickness: 0.5),
                      pw.Row(
                        mainAxisAlignment: pw.MainAxisAlignment.spaceBetween,
                        children: [
                          pw.Text(
                            hasEstimated
                                ? 'من ${remMin.toStringAsFixed(1)} إلى ${remMax.toStringAsFixed(1)} ج.م'
                                : '${order.remainingAmount.toStringAsFixed(2)} ج.م',
                            style: pw.TextStyle(
                              font: fontCairoBold,
                              fontSize: hasEstimated ? 10.5 : 12,
                              color: PdfColors.red800,
                            ),
                          ),
                          pw.Text(
                            'المتبقي عند الاستلام:',
                            textDirection: pw.TextDirection.rtl,
                            style: pw.TextStyle(
                              font: fontCairoBold,
                              fontSize: 11,
                            ),
                          ),
                        ],
                      ),
                    ],
                  ),
                ),
              ),

              pw.Spacer(),

              // 5. التذييل والملاحظات
              pw.Divider(thickness: 0.5),
              pw.Row(
                mainAxisAlignment: pw.MainAxisAlignment.spaceBetween,
                children: [
                  pw.Text(
                    'تم إصدار الفاتورة إلكترونياً عبر منظومة إدارة الصيدليات الموحدة PharmaSystem',
                    textDirection: pw.TextDirection.rtl,
                    style: pw.TextStyle(
                      font: fontCairo,
                      fontSize: 8,
                      color: PdfColors.grey600,
                    ),
                  ),
                  pw.Text(
                    'نتمنى لكم دوام الصحة والعافية 🌿',
                    textDirection: pw.TextDirection.rtl,
                    style: pw.TextStyle(
                      font: fontCairo,
                      fontSize: 8,
                      color: PdfColors.grey600,
                    ),
                  ),
                ],
              ),
            ],
          );
        },
      ),
    );

    return doc.save();
  }

  /// إرسال ومشاركة الفاتورة إلى واتساب العميل
  Future<void> sendInvoiceToCustomerWhatsApp({
    required BuildContext context,
    required OutstockOrderModel order,
    String pharmacyName = 'صيدليات مداواة',
  }) async {
    try {
      final bytes = await generateInvoicePdf(
        order: order,
        pharmacyName: pharmacyName,
      );

      // حساب التقديرات والأسعار للرسالة
      final hasEstimated = order.items.any(
        (it) =>
            it.isPriceEstimated || (it.minPrice != null && it.maxPrice != null),
      );
      double totalMin = 0.0;
      double totalMax = 0.0;
      for (final it in order.items) {
        if (it.isPriceEstimated ||
            (it.minPrice != null && it.maxPrice != null)) {
          totalMin += it.priceMin * it.quantity;
          totalMax += it.priceMax * it.quantity;
        } else {
          totalMin += it.price * it.quantity;
          totalMax += it.price * it.quantity;
        }
      }
      if (!hasEstimated && order.totalAmount > 0) {
        totalMin = order.totalAmount;
        totalMax = order.totalAmount;
      }
      final disc = order.discountAmount;
      final isPercent = order.discountType == 'percentage';
      final double discMin = isPercent ? (totalMin * disc / 100) : disc;
      final double netMin = (totalMin - discMin).clamp(0.0, double.infinity);
      final double paid = order.depositAmount;
      final double remMin = (netMin - paid).clamp(0.0, double.infinity);
      final double remMax =
          (totalMax - (isPercent ? (totalMax * disc / 100) : disc) - paid)
              .clamp(0.0, double.infinity);

      final totalStr = hasEstimated
          ? 'من ${totalMin.toStringAsFixed(1)} إلى ${totalMax.toStringAsFixed(1)} ج.م'
          : '${order.totalAmount.toStringAsFixed(2)} ج.م';
      final remStr = hasEstimated
          ? 'من ${remMin.toStringAsFixed(1)} إلى ${remMax.toStringAsFixed(1)} ج.م'
          : '${order.remainingAmount.toStringAsFixed(2)} ج.م';

      // صياغة رسالة الواتساب الأنيقة
      final phone = order.customerPhone.trim();
      final normPhone = phone.startsWith('0') ? '2$phone' : phone;
      final message =
          'مرحباً ${order.customerName.isEmpty ? "عميلنا العزيز" : order.customerName} 🌿\n'
          'يسعدنا إبلاغك بتفاصيل طلبك من صيدلية *${order.branchName}*:\n'
          '📄 *رقم الطلب:* #${order.orderNumber}\n'
          '💵 *إجمالي الطلب:* $totalStr\n'
          '💰 *العربون المسجل:* ${paid.toStringAsFixed(2)} ج.م\n'
          '⏳ *المتبقي عند الاستلام:* $remStr\n\n'
          'مرفق لحضرتكم نسخة الفاتورة الرسمية PDF. دمتم بصحة وعافية! ✨';

      // 1. فتح نافذة المشاركة والطباعة للـ PDF
      await Printing.sharePdf(
        bytes: bytes,
        filename: 'Invoice_${order.orderNumber}.pdf',
      );

      // 2. فتح واتساب للمحادثة المباشرة إذا توفر الهاتف
      if (phone.isNotEmpty) {
        final uri = Uri.parse(
          'https://wa.me/$normPhone?text=${Uri.encodeComponent(message)}',
        );
        if (await canLaunchUrl(uri)) {
          await launchUrl(uri, mode: LaunchMode.externalApplication);
        }
      }
    } catch (e) {
      debugPrint('⚠️ Error sharing invoice to WhatsApp: $e');
      if (context.mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text('تعذر تصدير الفاتورة: $e'),
            backgroundColor: Colors.red,
          ),
        );
      }
    }
  }
}
