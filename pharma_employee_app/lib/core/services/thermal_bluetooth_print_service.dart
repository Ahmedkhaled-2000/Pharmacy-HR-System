import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:intl/intl.dart';
import 'package:pdf/pdf.dart';
import 'package:pdf/widgets.dart' as pw;
import 'package:printing/printing.dart';

import '../../data/models/outstock/outstock_order_model.dart';
import 'cashier_print_bridge_service.dart';

/// 🖨️ خدمة طباعة إيصال الكاشير الحراري المزدوج (Thermal Cashier Receipt Engine)
class ThermalBluetoothPrintService {
  ThermalBluetoothPrintService._();
  static final ThermalBluetoothPrintService instance =
      ThermalBluetoothPrintService._();

  void _showResultSnack(
    BuildContext? context,
    CashierPrintResult result, {
    ScaffoldMessengerState? messenger,
  }) {
    final targetMessenger =
        messenger ??
        (context != null && context.mounted
            ? ScaffoldMessenger.maybeOf(context)
            : null);
    if (targetMessenger == null) return;
    targetMessenger.showSnackBar(
      SnackBar(
        content: Text(result.message),
        backgroundColor:
            result.success ? const Color(0xFF0D9488) : const Color(0xFFDC2626),
        duration: const Duration(seconds: 3),
      ),
    );
  }

  Future<CashierPrinterProfile?> _resolveTargetPrinter(
    BuildContext? context,
  ) async {
    final cfg = await CashierPrintBridgeService.instance.loadConfig();
    if (cfg.mode == PrintBridgeMode.androidPdf ||
        !cfg.askBeforePrinting ||
        cfg.savedPrinters.length <= 1 ||
        context == null ||
        !context.mounted) {
      return cfg.activePrinter;
    }

    return showModalBottomSheet<CashierPrinterProfile>(
      context: context,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(20)),
      ),
      builder: (sheetCtx) {
        return SafeArea(
          child: Padding(
            padding: const EdgeInsets.fromLTRB(16, 14, 16, 16),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                const Row(
                  children: [
                    Icon(Icons.print_rounded, color: Color(0xFF0284C7)),
                    SizedBox(width: 8),
                    Expanded(
                      child: Text(
                        'اختر طابعة الكاشير لإرسال الفاتورة إليها',
                        style: TextStyle(
                          fontWeight: FontWeight.bold,
                          fontSize: 15,
                        ),
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 10),
                ...cfg.savedPrinters.map((p) {
                  final isActive = p.id == cfg.activePrinterId;
                  return Card(
                    margin: const EdgeInsets.only(bottom: 8),
                    child: ListTile(
                      leading: Icon(
                        Icons.print_rounded,
                        color: isActive
                            ? const Color(0xFF0D9488)
                            : const Color(0xFF0284C7),
                      ),
                      title: Text(
                        p.displayTitle,
                        style: const TextStyle(
                          fontWeight: FontWeight.bold,
                          fontSize: 13.5,
                        ),
                      ),
                      subtitle: Text(
                        p.displaySubtitle,
                        style: const TextStyle(fontSize: 11.5),
                      ),
                      trailing: isActive
                          ? const Chip(
                              label: Text(
                                'الافتراضية',
                                style: TextStyle(fontSize: 10.5),
                              ),
                            )
                          : const Icon(Icons.chevron_left_rounded),
                      onTap: () => Navigator.of(sheetCtx).pop(p),
                    ),
                  );
                }),
              ],
            ),
          ),
        );
      },
    );
  }

  /// طباعة الفاتورة الحرارية المزدوجة (جسر طابعة الكاشير أولاً + PDF كخيار احتياطي)
  Future<void> printDualOrderReceipt({
    required OutstockOrderModel order,
    String pharmacyName = 'صيدليات مداواة',
    String? branchPhone,
    String? branchAddress,
    BuildContext? context,
    ScaffoldMessengerState? messenger,
    CashierPrinterProfile? targetPrinter,
  }) async {
    final cfg = await CashierPrintBridgeService.instance.loadConfig();
    CashierPrinterProfile? chosenPrinter = targetPrinter;
    if (chosenPrinter == null &&
        cfg.askBeforePrinting &&
        cfg.savedPrinters.length > 1 &&
        context != null &&
        context.mounted) {
      chosenPrinter = await _resolveTargetPrinter(context);
      if (chosenPrinter == null) return; // ألغى المستخدم الاختيار
    }

    final bridgeRes = await CashierPrintBridgeService.instance.printOrderReceipt(
      order: order,
      pharmacyName: pharmacyName,
      branchPhone: branchPhone,
      branchAddress: branchAddress,
      targetPrinter: chosenPrinter,
    );

    if (!bridgeRes.shouldFallbackToLocalPdf) {
      _showResultSnack(context, bridgeRes, messenger: messenger);
      if (bridgeRes.success) return;
      // في حال فشل الجسر والسيرفر تماماً، نتيح للمستخدم طباعة PDF المحلية كطوارئ
    }

    final pdfBytes = await generateDualReceiptPdf(
      order: order,
      pharmacyName: pharmacyName,
      branchPhone: branchPhone,
      branchAddress: branchAddress,
    );

    await Printing.layoutPdf(
      onLayout: (PdfPageFormat format) async => pdfBytes,
      name: 'Receipt_${order.orderNumber}.pdf',
    );
  }

  /// توليد بايتات الـ PDF المزدوج المتوافق مع الطابعات الحرارية (80mm و 58mm)
  Future<Uint8List> generateDualReceiptPdf({
    required OutstockOrderModel order,
    required String pharmacyName,
    String? branchPhone,
    String? branchAddress,
  }) async {
    final doc = pw.Document();
    final fontCairo = await PdfGoogleFonts.cairoRegular();
    final fontCairoBold = await PdfGoogleFonts.cairoBold();

    final dateFormat = DateFormat('yyyy/MM/dd - hh:mm a');
    final orderDateStr = dateFormat.format(order.createdAt);

    // حساب وتدقيق الإجماليات والأسعار التقريبية إن وجدت
    final activeItems =
        order.items.where((it) => !it.isPrunedFromBill).toList();
    final bool hasEstimated = activeItems.any(
      (it) =>
          it.isPriceEstimated || (it.minPrice != null && it.maxPrice != null),
    );

    double totalMin = 0.0;
    double totalMax = 0.0;
    for (final it in activeItems) {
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
    final double discMax = isPercent ? (totalMax * disc / 100) : disc;
    final double netMin = (totalMin - discMin).clamp(0, double.infinity);
    final double netMax = (totalMax - discMax).clamp(0, double.infinity);
    final double paid = order.depositAmount;
    final double remMin = (netMin - paid).clamp(0, double.infinity);
    final double remMax = (netMax - paid).clamp(0, double.infinity);

    String deliveryText = '🏪 استلام من الفرع';
    if (order.deliveryOption == 'delivery' ||
        (order.customerAddress != null && order.customerAddress!.isNotEmpty)) {
      deliveryText = '🛵 دليفري للعنوان';
      if (order.deliveryZone != null && order.deliveryZone!.isNotEmpty) {
        deliveryText += ' (${order.deliveryZone})';
      }
    } else if (order.deliveryZone != null && order.deliveryZone!.isNotEmpty) {
      deliveryText = '🔄 استلام من فرع: ${order.deliveryZone}';
    }

    // بناء نصف الإيصال الفردي المتطابق 100% مع قوالب الويب الرسمية
    pw.Widget buildReceiptHalf(String copyTitle) {
      return pw.Container(
        padding: const pw.EdgeInsets.symmetric(horizontal: 10, vertical: 8),
        child: pw.Column(
          crossAxisAlignment: pw.CrossAxisAlignment.center,
          children: [
            // ترويسة الصيدلية
            pw.Text(
              'مجموعة صيدليات مداواة',
              textDirection: pw.TextDirection.rtl,
              style: pw.TextStyle(font: fontCairoBold, fontSize: 13),
            ),
            if (order.branchName.isNotEmpty)
              pw.Text(
                'فرع: ${order.branchName}',
                textDirection: pw.TextDirection.rtl,
                style: pw.TextStyle(font: fontCairoBold, fontSize: 10),
              ),
            if (branchAddress != null && branchAddress.isNotEmpty)
              pw.Text(
                '📍 $branchAddress',
                textDirection: pw.TextDirection.rtl,
                style: pw.TextStyle(font: fontCairo, fontSize: 8),
              ),
            if (branchPhone != null && branchPhone.isNotEmpty)
              pw.Text(
                '📞 $branchPhone',
                textDirection: pw.TextDirection.rtl,
                style: pw.TextStyle(font: fontCairo, fontSize: 8.5),
              ),
            pw.SizedBox(height: 4),

            // شارة النسخة
            pw.Container(
              padding: const pw.EdgeInsets.symmetric(
                horizontal: 8,
                vertical: 2,
              ),
              decoration: pw.BoxDecoration(
                border: pw.Border.all(width: 0.8),
                borderRadius: pw.BorderRadius.circular(4),
              ),
              child: pw.Text(
                copyTitle,
                textDirection: pw.TextDirection.rtl,
                style: pw.TextStyle(font: fontCairoBold, fontSize: 9),
              ),
            ),
            pw.SizedBox(height: 5),
            pw.Divider(thickness: 0.7, borderStyle: pw.BorderStyle.dashed),

            // بيانات الطلب الأساسية
            pw.Row(
              mainAxisAlignment: pw.MainAxisAlignment.spaceBetween,
              children: [
                pw.Text(
                  orderDateStr,
                  style: pw.TextStyle(font: fontCairo, fontSize: 7.5),
                ),
                pw.Text(
                  'رقم الطلب: #${order.orderNumber}',
                  textDirection: pw.TextDirection.rtl,
                  style: pw.TextStyle(font: fontCairoBold, fontSize: 8.5),
                ),
              ],
            ),
            if (order.customerName.isNotEmpty)
              pw.Row(
                mainAxisAlignment: pw.MainAxisAlignment.spaceBetween,
                children: [
                  pw.Text(
                    order.customerPhone,
                    style: pw.TextStyle(font: fontCairo, fontSize: 8),
                  ),
                  pw.Text(
                    'العميل: ${order.customerName}',
                    textDirection: pw.TextDirection.rtl,
                    style: pw.TextStyle(font: fontCairoBold, fontSize: 8.5),
                  ),
                ],
              ),
            pw.Row(
              mainAxisAlignment: pw.MainAxisAlignment.spaceBetween,
              children: [
                pw.Text(
                  deliveryText,
                  textDirection: pw.TextDirection.rtl,
                  style: pw.TextStyle(font: fontCairo, fontSize: 7.5),
                ),
                pw.Text(
                  'التسليم:',
                  textDirection: pw.TextDirection.rtl,
                  style: pw.TextStyle(font: fontCairoBold, fontSize: 7.5),
                ),
              ],
            ),
            if (order.orderReceiverName.isNotEmpty)
              pw.Align(
                alignment: pw.Alignment.centerRight,
                child: pw.Text(
                  'الصيدلي: ${order.orderReceiverName} (${order.orderReceiverCode})',
                  textDirection: pw.TextDirection.rtl,
                  style: pw.TextStyle(font: fontCairo, fontSize: 7.5),
                ),
              ),
            pw.Divider(thickness: 0.7, borderStyle: pw.BorderStyle.dashed),

            // جدول الأصناف الثابت (مانع التداخل والقص)
            pw.Table(
              columnWidths: {
                0: const pw.FlexColumnWidth(1.2), // الإجمالي
                1: const pw.FlexColumnWidth(1.1), // السعر
                2: const pw.FlexColumnWidth(0.7), // الكمية
                3: const pw.FlexColumnWidth(0.8), // الوحدة
                4: const pw.FlexColumnWidth(2.2), // الصنف
              },
              children: [
                pw.TableRow(
                  decoration: const pw.BoxDecoration(color: PdfColors.grey200),
                  children: [
                    pw.Padding(
                      padding: const pw.EdgeInsets.all(2),
                      child: pw.Text(
                        'الإجمالي',
                        textDirection: pw.TextDirection.rtl,
                        textAlign: pw.TextAlign.center,
                        style: pw.TextStyle(font: fontCairoBold, fontSize: 7.5),
                      ),
                    ),
                    pw.Padding(
                      padding: const pw.EdgeInsets.all(2),
                      child: pw.Text(
                        'السعر',
                        textDirection: pw.TextDirection.rtl,
                        textAlign: pw.TextAlign.center,
                        style: pw.TextStyle(font: fontCairoBold, fontSize: 7.5),
                      ),
                    ),
                    pw.Padding(
                      padding: const pw.EdgeInsets.all(2),
                      child: pw.Text(
                        'العدد',
                        textDirection: pw.TextDirection.rtl,
                        textAlign: pw.TextAlign.center,
                        style: pw.TextStyle(font: fontCairoBold, fontSize: 7.5),
                      ),
                    ),
                    pw.Padding(
                      padding: const pw.EdgeInsets.all(2),
                      child: pw.Text(
                        'الوحدة',
                        textDirection: pw.TextDirection.rtl,
                        textAlign: pw.TextAlign.center,
                        style: pw.TextStyle(font: fontCairoBold, fontSize: 7.5),
                      ),
                    ),
                    pw.Padding(
                      padding: const pw.EdgeInsets.all(2),
                      child: pw.Text(
                        'الصنف',
                        textDirection: pw.TextDirection.rtl,
                        textAlign: pw.TextAlign.right,
                        style: pw.TextStyle(font: fontCairoBold, fontSize: 7.5),
                      ),
                    ),
                  ],
                ),
                ...activeItems.map((it) {
                  final isEst = it.isPriceEstimated ||
                      (it.minPrice != null && it.maxPrice != null);
                  final priceStr = isEst
                      ? '${it.priceMin.toStringAsFixed(1)}-${it.priceMax.toStringAsFixed(1)}'
                      : it.price.toStringAsFixed(1);
                  final lineTotalStr = isEst
                      ? '${(it.priceMin * it.quantity).toStringAsFixed(1)}-${(it.priceMax * it.quantity).toStringAsFixed(1)}'
                      : (it.price * it.quantity).toStringAsFixed(1);

                  return pw.TableRow(
                    children: [
                      pw.Padding(
                        padding: const pw.EdgeInsets.symmetric(vertical: 2),
                        child: pw.Text(
                          '$lineTotalStr ج.م',
                          textAlign: pw.TextAlign.center,
                          style: pw.TextStyle(
                            font: fontCairoBold,
                            fontSize: isEst ? 6.5 : 7,
                          ),
                        ),
                      ),
                      pw.Padding(
                        padding: const pw.EdgeInsets.symmetric(vertical: 2),
                        child: pw.Text(
                          priceStr,
                          textAlign: pw.TextAlign.center,
                          style: pw.TextStyle(font: fontCairo, fontSize: 6.5),
                        ),
                      ),
                      pw.Padding(
                        padding: const pw.EdgeInsets.symmetric(vertical: 2),
                        child: pw.Text(
                          '${it.quantity}',
                          textDirection: pw.TextDirection.rtl,
                          textAlign: pw.TextAlign.center,
                          style: pw.TextStyle(
                            font: fontCairoBold,
                            fontSize: 7,
                          ),
                        ),
                      ),
                      pw.Padding(
                        padding: const pw.EdgeInsets.symmetric(vertical: 2),
                        child: pw.Text(
                          it.unitType,
                          textDirection: pw.TextDirection.rtl,
                          textAlign: pw.TextAlign.center,
                          style: pw.TextStyle(font: fontCairo, fontSize: 6.5),
                        ),
                      ),
                      pw.Padding(
                        padding: const pw.EdgeInsets.symmetric(vertical: 2),
                        child: pw.Text(
                          isEst
                              ? '${it.medicationName} (سعر تقديري)'
                              : it.medicationName,
                          textDirection: pw.TextDirection.rtl,
                          style: pw.TextStyle(font: fontCairo, fontSize: 7),
                        ),
                      ),
                    ],
                  );
                }),
              ],
            ),
            pw.Divider(thickness: 0.7, borderStyle: pw.BorderStyle.dashed),

            // الحسابات والماليات المتطابقة مع نظام الويب
            pw.Row(
              mainAxisAlignment: pw.MainAxisAlignment.spaceBetween,
              children: [
                pw.Text(
                  hasEstimated
                      ? 'من ${totalMin.toStringAsFixed(1)} إلى ${totalMax.toStringAsFixed(1)} ج.م'
                      : '${order.totalAmount.toStringAsFixed(2)} ج.م',
                  style: pw.TextStyle(font: fontCairoBold, fontSize: 8),
                ),
                pw.Text(
                  'إجمالي الأصناف:',
                  textDirection: pw.TextDirection.rtl,
                  style: pw.TextStyle(font: fontCairoBold, fontSize: 8),
                ),
              ],
            ),
            if (disc > 0)
              pw.Row(
                mainAxisAlignment: pw.MainAxisAlignment.spaceBetween,
                children: [
                  pw.Text(
                    '${disc.toStringAsFixed(1)} ${isPercent ? '%' : 'ج.م'}',
                    style: pw.TextStyle(font: fontCairo, fontSize: 8),
                  ),
                  pw.Text(
                    'الخصم:',
                    textDirection: pw.TextDirection.rtl,
                    style: pw.TextStyle(font: fontCairo, fontSize: 8),
                  ),
                ],
              ),
            pw.Row(
              mainAxisAlignment: pw.MainAxisAlignment.spaceBetween,
              children: [
                pw.Text(
                  hasEstimated
                      ? 'من ${netMin.toStringAsFixed(1)} إلى ${netMax.toStringAsFixed(1)} ج.م'
                      : '${(order.netAmount > 0 ? order.netAmount : (order.totalAmount - discMin)).toStringAsFixed(2)} ج.م',
                  style: pw.TextStyle(font: fontCairoBold, fontSize: 8.5),
                ),
                pw.Text(
                  'الصافي المطلوب:',
                  textDirection: pw.TextDirection.rtl,
                  style: pw.TextStyle(font: fontCairoBold, fontSize: 8.5),
                ),
              ],
            ),
            pw.Row(
              mainAxisAlignment: pw.MainAxisAlignment.spaceBetween,
              children: [
                pw.Text(
                  '${paid.toStringAsFixed(2)} ج.م',
                  style: pw.TextStyle(font: fontCairoBold, fontSize: 8.5),
                ),
                pw.Text(
                  'العربون المدفوع (${order.paymentMethod}):',
                  textDirection: pw.TextDirection.rtl,
                  style: pw.TextStyle(font: fontCairo, fontSize: 8),
                ),
              ],
            ),
            if (order.isSplitPayment)
              pw.Row(
                mainAxisAlignment: pw.MainAxisAlignment.spaceBetween,
                children: [
                  pw.Text(
                    'نقدي: ${order.splitCashAmount.toStringAsFixed(1)} | إلكتروني: ${order.splitElectronicAmount.toStringAsFixed(1)} ج.م',
                    style: pw.TextStyle(font: fontCairo, fontSize: 7),
                  ),
                  pw.Text(
                    'تفصيل الدفع:',
                    textDirection: pw.TextDirection.rtl,
                    style: pw.TextStyle(font: fontCairo, fontSize: 7),
                  ),
                ],
              ),
            pw.SizedBox(height: 3),
            // مربع المتبقي عند الاستلام البارز
            pw.Container(
              padding: const pw.EdgeInsets.symmetric(
                horizontal: 8,
                vertical: 3,
              ),
              decoration: pw.BoxDecoration(
                border: pw.Border.all(width: 1),
                borderRadius: pw.BorderRadius.circular(4),
              ),
              child: pw.Row(
                mainAxisAlignment: pw.MainAxisAlignment.spaceBetween,
                children: [
                  pw.Text(
                    hasEstimated
                        ? 'من ${remMin.toStringAsFixed(1)} إلى ${remMax.toStringAsFixed(1)} ج.م'
                        : '${order.remainingAmount.toStringAsFixed(2)} ج.م',
                    style: pw.TextStyle(
                      font: fontCairoBold,
                      fontSize: 9.5,
                      color: PdfColors.red800,
                    ),
                  ),
                  pw.Text(
                    'المتبقي عند الاستلام:',
                    textDirection: pw.TextDirection.rtl,
                    style: pw.TextStyle(font: fontCairoBold, fontSize: 9.5),
                  ),
                ],
              ),
            ),
            pw.SizedBox(height: 6),
            // باركود الطلب المقروء حرارياً
            pw.Container(
              height: 24,
              width: 110,
              child: pw.BarcodeWidget(
                barcode: pw.Barcode.code128(),
                data: order.orderNumber,
                drawText: false,
              ),
            ),
            pw.SizedBox(height: 2),
            pw.Text(
              '#${order.orderNumber}',
              style: pw.TextStyle(font: fontCairoBold, fontSize: 8),
            ),
            pw.SizedBox(height: 4),
            pw.Text(
              '⚠️ يُرجى الاحتفاظ بهذا الإيصال للاستلام · نتمنى لكم دوام الصحة والعافية',
              textDirection: pw.TextDirection.rtl,
              textAlign: pw.TextAlign.center,
              style: pw.TextStyle(font: fontCairo, fontSize: 6.5),
            ),
          ],
        ),
      );
    }

    doc.addPage(
      pw.Page(
        pageFormat: const PdfPageFormat(
          72 * PdfPageFormat.mm,
          double.infinity,
          marginAll: 2 * PdfPageFormat.mm,
        ),
        build: (pw.Context ctx) {
          return pw.Column(
            children: [
              // 1. نسخة العميل
              buildReceiptHalf('نسخة العميل 👤'),
              pw.SizedBox(height: 12),
              // خط القص المنفصل
              pw.Row(
                children: [
                  pw.Expanded(
                    child: pw.Divider(
                      thickness: 1,
                      borderStyle: pw.BorderStyle.dashed,
                    ),
                  ),
                  pw.Padding(
                    padding: const pw.EdgeInsets.symmetric(horizontal: 4),
                    child: pw.Text(
                      '✂️ خط قص الإيصال',
                      textDirection: pw.TextDirection.rtl,
                      style: pw.TextStyle(font: fontCairo, fontSize: 7),
                    ),
                  ),
                  pw.Expanded(
                    child: pw.Divider(
                      thickness: 1,
                      borderStyle: pw.BorderStyle.dashed,
                    ),
                  ),
                ],
              ),
              pw.SizedBox(height: 12),
              // 2. نسخة الصيدلية
              buildReceiptHalf('نسخة الصيدلية / الإدارة 🏢'),
            ],
          );
        },
      ),
    );

    return doc.save();
  }

  /// طباعة إيصال استلام عربون استفسار / حجز صنف
  Future<void> printInquiryReceipt({
    required String branchName,
    required String pharmacistName,
    required String customerName,
    required String customerPhone,
    required String medicationName,
    required double depositAmount,
    String? branchId,
    BuildContext? context,
    ScaffoldMessengerState? messenger,
  }) async {
    final bridgeRes =
        await CashierPrintBridgeService.instance.printInquiryReceipt(
      branchName: branchName,
      pharmacistName: pharmacistName,
      customerName: customerName,
      customerPhone: customerPhone,
      medicationName: medicationName,
      depositAmount: depositAmount,
      branchId: branchId,
    );

    if (!bridgeRes.shouldFallbackToLocalPdf) {
      _showResultSnack(context, bridgeRes, messenger: messenger);
      if (bridgeRes.success) return;
    }

    final doc = pw.Document();
    final fontCairo = await PdfGoogleFonts.cairoRegular();
    final fontCairoBold = await PdfGoogleFonts.cairoBold();

    final dateFormat = DateFormat('yyyy/MM/dd - hh:mm a');
    final dateStr = dateFormat.format(DateTime.now());

    pw.Widget buildInquiryHalf(String copyTitle) {
      return pw.Container(
        padding: const pw.EdgeInsets.symmetric(horizontal: 10, vertical: 8),
        child: pw.Column(
          crossAxisAlignment: pw.CrossAxisAlignment.center,
          children: [
            pw.Text(
              'مجموعة صيدليات مداواة',
              textDirection: pw.TextDirection.rtl,
              style: pw.TextStyle(font: fontCairoBold, fontSize: 13),
            ),
            pw.Text(
              'فرع: $branchName',
              textDirection: pw.TextDirection.rtl,
              style: pw.TextStyle(font: fontCairo, fontSize: 9.5),
            ),
            pw.SizedBox(height: 4),
            pw.Container(
              padding: const pw.EdgeInsets.symmetric(
                horizontal: 6,
                vertical: 2,
              ),
              decoration: pw.BoxDecoration(border: pw.Border.all(width: 0.8)),
              child: pw.Text(
                'إيصال حجز وعربون استعلام صنف · $copyTitle',
                textDirection: pw.TextDirection.rtl,
                style: pw.TextStyle(font: fontCairoBold, fontSize: 9),
              ),
            ),
            pw.SizedBox(height: 6),
            pw.Text(
              'التاريخ: $dateStr',
              textDirection: pw.TextDirection.rtl,
              style: pw.TextStyle(font: fontCairo, fontSize: 8),
            ),
            pw.Text(
              'الصيدلي المسؤول: $pharmacistName',
              textDirection: pw.TextDirection.rtl,
              style: pw.TextStyle(font: fontCairo, fontSize: 8.5),
            ),
            pw.Divider(thickness: 0.5),
            pw.Text(
              'الصنف المطلوب: $medicationName',
              textDirection: pw.TextDirection.rtl,
              style: pw.TextStyle(font: fontCairoBold, fontSize: 10),
            ),
            if (customerName.isNotEmpty)
              pw.Text(
                'العميل: $customerName',
                textDirection: pw.TextDirection.rtl,
                style: pw.TextStyle(font: fontCairo, fontSize: 9),
              ),
            if (customerPhone.isNotEmpty)
              pw.Text(
                'هاتف: $customerPhone',
                textDirection: pw.TextDirection.rtl,
                style: pw.TextStyle(font: fontCairo, fontSize: 8.5),
              ),
            pw.Divider(thickness: 0.5),
            pw.Text(
              'مبلغ العربون المسلم: ${depositAmount.toStringAsFixed(2)} ج.م',
              textDirection: pw.TextDirection.rtl,
              style: pw.TextStyle(font: fontCairoBold, fontSize: 11),
            ),
            pw.SizedBox(height: 4),
            pw.Text(
              '⚠️ يُرجى الاحتفاظ بهذا الإيصال لتأكيد الاستلام أو التسوية',
              textDirection: pw.TextDirection.rtl,
              style: pw.TextStyle(font: fontCairo, fontSize: 7),
            ),
          ],
        ),
      );
    }

    doc.addPage(
      pw.Page(
        pageFormat: const PdfPageFormat(
          72 * PdfPageFormat.mm,
          double.infinity,
          marginAll: 2 * PdfPageFormat.mm,
        ),
        build: (pw.Context ctx) {
          return pw.Column(
            children: [
              buildInquiryHalf('نسخة العميل 👤'),
              pw.SizedBox(height: 12),
              pw.Row(
                children: [
                  pw.Expanded(
                    child: pw.Divider(
                      thickness: 1,
                      borderStyle: pw.BorderStyle.dashed,
                    ),
                  ),
                  pw.Padding(
                    padding: const pw.EdgeInsets.symmetric(horizontal: 4),
                    child: pw.Text(
                      '✂️ خط قص الإيصال',
                      textDirection: pw.TextDirection.rtl,
                      style: pw.TextStyle(font: fontCairo, fontSize: 7),
                    ),
                  ),
                  pw.Expanded(
                    child: pw.Divider(
                      thickness: 1,
                      borderStyle: pw.BorderStyle.dashed,
                    ),
                  ),
                ],
              ),
              pw.SizedBox(height: 12),
              buildInquiryHalf('نسخة الصيدلية 🏢'),
            ],
          );
        },
      ),
    );

    final bytes = await doc.save();
    await Printing.layoutPdf(
      onLayout: (PdfPageFormat format) async => bytes,
      name: 'Inquiry_Deposit_Receipt.pdf',
    );
  }
}
