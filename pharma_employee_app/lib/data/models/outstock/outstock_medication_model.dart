import 'outstock_order_model.dart';

class OutstockMedicationModel {
  final String id;
  final String name;
  final String? tradeNameEn;
  final String? tradeNameAr;
  final double price;
  final double? unitPrice;
  final double? costPrice;
  final String? barcode;
  final String? activeIngredient;
  final String? dosageForm;
  final String? manufacturer;
  final int packSize;
  final OutstockItemCategory category;
  final String unitType;
  final bool isAvailable;
  final int stockQuantity;

  const OutstockMedicationModel({
    required this.id,
    required this.name,
    this.tradeNameEn,
    this.tradeNameAr,
    this.price = 0.0,
    this.unitPrice,
    this.costPrice,
    this.barcode,
    this.activeIngredient,
    this.dosageForm,
    this.manufacturer,
    this.packSize = 1,
    this.category = OutstockItemCategory.medication,
    this.unitType = 'علبة',
    this.isAvailable = true,
    this.stockQuantity = 0,
  });

  factory OutstockMedicationModel.fromMap(Map<String, dynamic> map) {
    // 🧬 استخلاص الاسم التجاري الكامل والأصيل بمطابقة دقيقة لقاعدة بيانات الأدوية
    final displayName = map['displayName']?.toString();
    final tradeNameEn = map['trade_name_en']?.toString();
    final tradeNameAr = map['trade_name_ar']?.toString();
    final fallbackName =
        map['name']?.toString() ?? map['medication_name']?.toString() ?? '';

    String resolvedName = '';
    if (displayName != null && displayName.trim().isNotEmpty) {
      resolvedName = displayName.trim();
    } else if (tradeNameAr != null &&
        tradeNameAr.trim().isNotEmpty &&
        tradeNameEn != null &&
        tradeNameEn.trim().isNotEmpty) {
      resolvedName = '$tradeNameAr ($tradeNameEn)';
    } else if (tradeNameEn != null && tradeNameEn.trim().isNotEmpty) {
      resolvedName = tradeNameEn.trim();
    } else if (tradeNameAr != null && tradeNameAr.trim().isNotEmpty) {
      resolvedName = tradeNameAr.trim();
    } else {
      resolvedName = fallbackName.trim();
    }

    final priceVal =
        double.tryParse(
          (map['public_price'] ?? map['price'] ?? '0').toString(),
        ) ??
        0.0;
    final unitPriceVal = double.tryParse((map['unit_price'] ?? '0').toString());
    final activeIng =
        map['generic_name']?.toString() ??
        map['active_ingredient']?.toString() ??
        map['activeIngredient']?.toString();
    final dosage =
        map['dosage_form']?.toString() ?? map['dosageForm']?.toString();
    final mfg = map['manufacturer']?.toString() ?? map['company']?.toString();
    final pSize =
        int.tryParse(
          (map['pack_size'] ?? map['packSize'] ?? '1').toString(),
        ) ??
        1;

    final catStr = map['category']?.toString() ?? map['item_type']?.toString();

    return OutstockMedicationModel(
      id: map['id']?.toString() ?? map['eda_reg_no']?.toString() ?? '',
      name: resolvedName,
      tradeNameEn: tradeNameEn,
      tradeNameAr: tradeNameAr,
      price: priceVal,
      unitPrice: unitPriceVal,
      costPrice: double.tryParse(map['cost_price']?.toString() ?? ''),
      barcode: map['gtin_barcode']?.toString() ?? map['barcode']?.toString(),
      activeIngredient: activeIng,
      dosageForm: dosage,
      manufacturer: mfg,
      packSize: pSize,
      category: OutstockItemCategory.fromString(catStr),
      unitType:
          map['unit_name']?.toString() ??
          map['unit_type']?.toString() ??
          map['unit']?.toString() ??
          'علبة',
      isAvailable:
          map['market_status'] == 'available' ||
          map['is_available'] == true ||
          map['available'] == true,
      stockQuantity:
          int.tryParse(
            map['stock_quantity']?.toString() ??
                map['stock']?.toString() ??
                '0',
          ) ??
          0,
    );
  }

  Map<String, dynamic> toMap() => {
    'id': id,
    'name': name,
    'trade_name_en': tradeNameEn,
    'trade_name_ar': tradeNameAr,
    'price': price,
    'unit_price': unitPrice,
    'cost_price': costPrice,
    'barcode': barcode,
    'active_ingredient': activeIngredient,
    'dosage_form': dosageForm,
    'manufacturer': manufacturer,
    'pack_size': packSize,
    'category': category.value,
    'unit_type': unitType,
    'is_available': isAvailable,
    'stock_quantity': stockQuantity,
  };
}
