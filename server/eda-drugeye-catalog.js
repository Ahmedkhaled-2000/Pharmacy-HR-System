/**
 * eda-drugeye-catalog.js
 * قاعدة بيانات ومحرك البحث الدوائي المصري المعتمد (EDA & Drug Eye Catalog Engine)
 * يتضمن:
 * 1. كتالوج شامل لأشهر الأدوية المصرية المتداولة مع الأسعار الرسمية وأحجام العلب وعدد الشرائط.
 * 2. خوارزمية تطبيع نصي متقدمة للغة العربية والإنجليزية (Phonetic Arabic & Fuzzy Match).
 * 3. حاسبة الأسعار التلقائية (علبة / شريط / أمبول / كيس فوار).
 * 4. محرك استرجاع المثائل والبدائل (Generic Equivalents & Substitutes).
 * 5. دعم المزامنة الدورية وقوائم التسعير الجبري الصادرة عن هيئة الدواء المصرية.
 */

// ── 1. خوارزمية تطبيع النصوص للبحث الذكي ─────────────────────────────────────
export function normalizeDrugSearchText(str) {
  if (!str) return '';
  return String(str)
    .trim()
    .toLowerCase()
    // إزالة علامات التشكيل العربية
    .replace(/[\u064B-\u065F\u0670]/g, '')
    // تطبيع الألف بأنواعها
    .replace(/[أإآٱ]/g, 'ا')
    // تطبيع الياء والألف اللينة
    .replace(/[ىي]/g, 'ي')
    // تطبيع التاء المربوطة والهاء
    .replace(/[ة]/g, 'ه')
    // إزالة المسافات الزائدة والرموز الخاصة
    .replace(/[-_./\\(),+]/g, ' ')
    .replace(/\s+/g, ' ');
}

/**
 * توحيد تصنيف الصنف المعتمد في منظومة النواقص والكتالوج
 * القيم القياسية: 'medication' | 'medical_supplies' | 'paperwork' | 'cosmetics'
 */
export function normalizeOutstockItemType(rawType, category = '', department = '') {
  const clean = String(rawType || '').trim().toLowerCase();
  if (clean === 'cosmetics' || clean === 'cosmetic' || clean.includes('تجميل')) {
    return 'cosmetics';
  }
  if (
    clean === 'medical_supplies' ||
    clean === 'medical_supply' ||
    clean === 'supplies' ||
    clean.includes('مستلزم')
  ) {
    return 'medical_supplies';
  }
  if (
    clean === 'paperwork' ||
    clean === 'stationery' ||
    clean === 'paper' ||
    clean === 'papers' ||
    clean.includes('ورقي') ||
    clean.includes('مطبوع')
  ) {
    return 'paperwork';
  }
  if (clean === 'medication' || clean === 'medicine' || clean === 'drug' || clean.includes('دواء') || clean.includes('دوائ')) {
    return 'medication';
  }
  const catDept = `${String(category || '')} ${String(department || '')}`.toLowerCase();
  if (catDept.includes('تجميل') || catDept.includes('cosmetic')) return 'cosmetics';
  if (catDept.includes('مستلزم') || catDept.includes('medical suppl')) return 'medical_supplies';
  if (catDept.includes('ورقي') || catDept.includes('مطبوع') || catDept.includes('stationery') || catDept.includes('paperwork')) return 'paperwork';
  return 'medication';
}

// ── 2. قاعدة بيانات الأدوية المصرية المبدئية (EDA & Drug Eye Seed Dataset) ────
export const SEED_EDA_DRUG_EYE_MEDICATIONS = [
  // ── المضادات الحيوية (Antibiotics) ──
  {
    eda_reg_no: 'EDA-ANT-001',
    trade_name_en: 'Augmentin 1g Tablets',
    trade_name_ar: 'أوجمنتين 1 جم أقراص',
    generic_name: 'Amoxicillin + Clavulanic Acid',
    dosage_form: 'أقراص مغلفة',
    strength: '1000 mg',
    pack_size: 2, // 2 شريط (14 قرص)
    unit_name: 'شريط',
    public_price: 130.00,
    manufacturer: 'GlaxoSmithKline (GSK)',
    category: 'مضاد حيوي واسع المجال',
    is_table_drug: false,
    is_refrigerated: false,
    gtin_barcode: '6221001001011'
  },
  {
    eda_reg_no: 'EDA-ANT-002',
    trade_name_en: 'Augmentin 625mg Tablets',
    trade_name_ar: 'أوجمنتين 625 مجم أقراص',
    generic_name: 'Amoxicillin + Clavulanic Acid',
    dosage_form: 'أقراص مغلفة',
    strength: '625 mg',
    pack_size: 2, // 2 شريط (10 أقراص)
    unit_name: 'شريط',
    public_price: 95.00,
    manufacturer: 'GlaxoSmithKline (GSK)',
    category: 'مضاد حيوي واسع المجال',
    is_table_drug: false,
    is_refrigerated: false,
    gtin_barcode: '6221001001028'
  },
  {
    eda_reg_no: 'EDA-ANT-003',
    trade_name_en: 'Augmentin 457mg Suspension',
    trade_name_ar: 'أوجمنتين 457 مجم معلق للشرب',
    generic_name: 'Amoxicillin + Clavulanic Acid',
    dosage_form: 'معلق للشرب',
    strength: '457 mg / 5ml',
    pack_size: 1, // زجاجة غير قابلة للتجزئة
    unit_name: 'زجاجة',
    public_price: 75.00,
    manufacturer: 'GlaxoSmithKline (GSK)',
    category: 'مضاد حيوي واسع المجال للأطفال',
    is_table_drug: false,
    is_refrigerated: false,
    gtin_barcode: '6221001001035'
  },
  {
    eda_reg_no: 'EDA-ANT-004',
    trade_name_en: 'Curam 1g Tablets',
    trade_name_ar: 'كيورام 1 جم أقراص',
    generic_name: 'Amoxicillin + Clavulanic Acid',
    dosage_form: 'أقراص مغلفة',
    strength: '1000 mg',
    pack_size: 2, // 2 شريط
    unit_name: 'شريط',
    public_price: 115.00,
    manufacturer: 'Sandoz',
    category: 'مضاد حيوي واسع المجال',
    is_table_drug: false,
    is_refrigerated: false,
    gtin_barcode: '6221001001042'
  },
  {
    eda_reg_no: 'EDA-ANT-005',
    trade_name_en: 'Curam 625mg Tablets',
    trade_name_ar: 'كيورام 625 مجم أقراص',
    generic_name: 'Amoxicillin + Clavulanic Acid',
    dosage_form: 'أقراص مغلفة',
    strength: '625 mg',
    pack_size: 2,
    unit_name: 'شريط',
    public_price: 90.00,
    manufacturer: 'Sandoz',
    category: 'مضاد حيوي واسع المجال',
    is_table_drug: false,
    is_refrigerated: false,
    gtin_barcode: '6221001001059'
  },
  {
    eda_reg_no: 'EDA-ANT-006',
    trade_name_en: 'Megamox 1g Tablets',
    trade_name_ar: 'ميجاموكس 1 جم أقراص',
    generic_name: 'Amoxicillin + Clavulanic Acid',
    dosage_form: 'أقراص مغلفة',
    strength: '1000 mg',
    pack_size: 2,
    unit_name: 'شريط',
    public_price: 105.00,
    manufacturer: 'Hikma Pharma',
    category: 'مضاد حيوي واسع المجال',
    is_table_drug: false,
    is_refrigerated: false,
    gtin_barcode: '6221001001066'
  },
  {
    eda_reg_no: 'EDA-ANT-007',
    trade_name_en: 'Hibiotic 1g Tablets',
    trade_name_ar: 'هاي بيوتك 1 جم أقراص',
    generic_name: 'Amoxicillin + Clavulanic Acid',
    dosage_form: 'أقراص مغلفة',
    strength: '1000 mg',
    pack_size: 2, // 16 قرص (2 شريط)
    unit_name: 'شريط',
    public_price: 100.00,
    manufacturer: 'Amoun Pharmaceuticals',
    category: 'مضاد حيوي واسع المجال',
    is_table_drug: false,
    is_refrigerated: false,
    gtin_barcode: '6221001001073'
  },
  {
    eda_reg_no: 'EDA-ANT-008',
    trade_name_en: 'E-Moxclav 1g Tablets',
    trade_name_ar: 'إي-موكسكلاف 1 جم أقراص',
    generic_name: 'Amoxicillin + Clavulanic Acid',
    dosage_form: 'أقراص مغلفة',
    strength: '1000 mg',
    pack_size: 2,
    unit_name: 'شريط',
    public_price: 98.00,
    manufacturer: 'EIPICO',
    category: 'مضاد حيوي واسع المجال',
    is_table_drug: false,
    is_refrigerated: false,
    gtin_barcode: '6221001001080'
  },
  {
    eda_reg_no: 'EDA-ANT-009',
    trade_name_en: 'Zithromax 500mg Capsules',
    trade_name_ar: 'زيثروماكس 500 مجم كبسولات',
    generic_name: 'Azithromycin',
    dosage_form: 'كبسولات',
    strength: '500 mg',
    pack_size: 1, // شريط واحد 3 كبسولات
    unit_name: 'شريط',
    public_price: 85.00,
    manufacturer: 'Pfizer',
    category: 'مضاد حيوي ماكروليد',
    is_table_drug: false,
    is_refrigerated: false,
    gtin_barcode: '6221001001097'
  },
  {
    eda_reg_no: 'EDA-ANT-010',
    trade_name_en: 'Xithrone 500mg Tablets',
    trade_name_ar: 'زيثرون 500 مجم أقراص',
    generic_name: 'Azithromycin',
    dosage_form: 'أقراص',
    strength: '500 mg',
    pack_size: 1, // شريط واحد 3 أقراص
    unit_name: 'شريط',
    public_price: 45.00,
    manufacturer: 'Amoun',
    category: 'مضاد حيوي ماكروليد',
    is_table_drug: false,
    is_refrigerated: false,
    gtin_barcode: '6221001001103'
  },
  {
    eda_reg_no: 'EDA-ANT-011',
    trade_name_en: 'Ciprofar 500mg Tablets',
    trade_name_ar: 'سيبروفار 500 مجم أقراص',
    generic_name: 'Ciprofloxacin',
    dosage_form: 'أقراص',
    strength: '500 mg',
    pack_size: 1, // 10 أقراص في شريط
    unit_name: 'شريط',
    public_price: 42.00,
    manufacturer: 'Pharco',
    category: 'مضاد حيوي فلوروكينولون',
    is_table_drug: false,
    is_refrigerated: false,
    gtin_barcode: '6221001001110'
  },
  {
    eda_reg_no: 'EDA-ANT-012',
    trade_name_en: 'Cefaxone 1g IV/IM Vial',
    trade_name_ar: 'سيفاكسون 1 جم حقن',
    generic_name: 'Ceftriaxone',
    dosage_form: 'حقن (فيال + مذيب)',
    strength: '1000 mg',
    pack_size: 1,
    unit_name: 'حقنة',
    public_price: 45.00,
    manufacturer: 'Novartis',
    category: 'مضاد حيوي سيفالوسبورين',
    is_table_drug: false,
    is_refrigerated: false,
    gtin_barcode: '6221001001127'
  },
  {
    eda_reg_no: 'EDA-ANT-013',
    trade_name_en: 'Cefotax 1g Vial',
    trade_name_ar: 'سيفوتاكس 1 جم حقن',
    generic_name: 'Cefotaxime',
    dosage_form: 'حقن (فيال + مذيب)',
    strength: '1000 mg',
    pack_size: 1,
    unit_name: 'حقنة',
    public_price: 35.00,
    manufacturer: 'EIPICO',
    category: 'مضاد حيوي سيفالوسبورين',
    is_table_drug: false,
    is_refrigerated: false,
    gtin_barcode: '6221001001134'
  },
  {
    eda_reg_no: 'EDA-ANT-014',
    trade_name_en: 'Flagyl 500mg Tablets',
    trade_name_ar: 'فلاجيل 500 مجم أقراص',
    generic_name: 'Metronidazole',
    dosage_form: 'أقراص',
    strength: '500 mg',
    pack_size: 2, // 2 شريط (20 قرص)
    unit_name: 'شريط',
    public_price: 30.00,
    manufacturer: 'Sanofi',
    category: 'مضاد للطفيليات والبكتيريا اللاهوائية',
    is_table_drug: false,
    is_refrigerated: false,
    gtin_barcode: '6221001001141'
  },
  {
    eda_reg_no: 'EDA-ANT-015',
    trade_name_en: 'Antinal 200mg Capsules',
    trade_name_ar: 'أنتينال 200 مجم كبسولات',
    generic_name: 'Nifuroxazide',
    dosage_form: 'كبسولات',
    strength: '200 mg',
    pack_size: 2, // 24 كبسولة (2 شريط)
    unit_name: 'شريط',
    public_price: 42.00,
    manufacturer: 'Amoun',
    category: 'مطهر معوي ومضاد للإسهال',
    is_table_drug: false,
    is_refrigerated: false,
    gtin_barcode: '6221001001158'
  },
  {
    eda_reg_no: 'EDA-ANT-016',
    trade_name_en: 'Drotazide Capsules',
    trade_name_ar: 'دروتازيد كبسولات',
    generic_name: 'Nifuroxazide + Drotaverine',
    dosage_form: 'كبسولات',
    strength: '200 mg / 40 mg',
    pack_size: 2,
    unit_name: 'شريط',
    public_price: 35.00,
    manufacturer: 'SEDICO',
    category: 'مطهر معوي ومسكن للمغص',
    is_table_drug: false,
    is_refrigerated: false,
    gtin_barcode: '6221001001165'
  },

  // ── المسكنات وخافضات الحرارة (Analgesics & NSAIDs) ──
  {
    eda_reg_no: 'EDA-ANAL-001',
    trade_name_en: 'Panadol Advance 500mg',
    trade_name_ar: 'بنادول أدفانس أزرق 500 مجم',
    generic_name: 'Paracetamol',
    dosage_form: 'أقراص سريعة المفعول',
    strength: '500 mg',
    pack_size: 2, // 24 قرص (2 شريط × 12)
    unit_name: 'شريط',
    public_price: 45.00,
    manufacturer: 'Haleon / GSK',
    category: 'مسكن وخافض للحرارة آمن',
    is_table_drug: false,
    is_refrigerated: false,
    gtin_barcode: '6221002001010'
  },
  {
    eda_reg_no: 'EDA-ANAL-002',
    trade_name_en: 'Panadol Extra',
    trade_name_ar: 'بنادول إكسترا أحمر',
    generic_name: 'Paracetamol + Caffeine',
    dosage_form: 'أقراص',
    strength: '500 mg / 65 mg',
    pack_size: 2, // 24 قرص (2 شريط)
    unit_name: 'شريط',
    public_price: 55.00,
    manufacturer: 'Haleon / GSK',
    category: 'مسكن قوي للصداع والآلام',
    is_table_drug: false,
    is_refrigerated: false,
    gtin_barcode: '6221002001027'
  },
  {
    eda_reg_no: 'EDA-ANAL-003',
    trade_name_en: 'Panadol Cold & Flu All in One',
    trade_name_ar: 'بنادول كولد أند فلو البرتقالي',
    generic_name: 'Paracetamol + Phenylephrine + Guaifenesin',
    dosage_form: 'أقراص',
    strength: '500 mg / 6.1 mg',
    pack_size: 2,
    unit_name: 'شريط',
    public_price: 60.00,
    manufacturer: 'Haleon / GSK',
    category: 'علاج نزلات البرد والاحتقان',
    is_table_drug: false,
    is_refrigerated: false,
    gtin_barcode: '6221002001034'
  },
  {
    eda_reg_no: 'EDA-ANAL-004',
    trade_name_en: 'Panadol Joint 665mg',
    trade_name_ar: 'بنادول جوينت للمفاصل 665 مجم',
    generic_name: 'Paracetamol Extended Release',
    dosage_form: 'أقراص ممتدة المفعول',
    strength: '665 mg',
    pack_size: 3, // 18 قرص (3 شرائط × 6)
    unit_name: 'شريط',
    public_price: 75.00,
    manufacturer: 'Haleon / GSK',
    category: 'مسكن ممتد لآلام المفاصل',
    is_table_drug: false,
    is_refrigerated: false,
    gtin_barcode: '6221002001041'
  },
  {
    eda_reg_no: 'EDA-ANAL-005',
    trade_name_en: 'Cetal 500mg Tablets',
    trade_name_ar: 'سيتال 500 مجم أقراص',
    generic_name: 'Paracetamol',
    dosage_form: 'أقراص',
    strength: '500 mg',
    pack_size: 2, // 20 قرص (2 شريط)
    unit_name: 'شريط',
    public_price: 22.00,
    manufacturer: 'EIPICO',
    category: 'مسكن وخافض للحرارة',
    is_table_drug: false,
    is_refrigerated: false,
    gtin_barcode: '6221002001058'
  },
  {
    eda_reg_no: 'EDA-ANAL-006',
    trade_name_en: 'Cetal Syrup 120ml',
    trade_name_ar: 'سيتال شراب خافض حرارة للأطفال',
    generic_name: 'Paracetamol',
    dosage_form: 'شراب',
    strength: '250 mg / 5ml',
    pack_size: 1,
    unit_name: 'زجاجة',
    public_price: 18.00,
    manufacturer: 'EIPICO',
    category: 'خافض حرارة للأطفال',
    is_table_drug: false,
    is_refrigerated: false,
    gtin_barcode: '6221002001065'
  },
  {
    eda_reg_no: 'EDA-ANAL-007',
    trade_name_en: 'Cataflam 50mg Tablets',
    trade_name_ar: 'كتافلام 50 مجم أقراص',
    generic_name: 'Diclofenac Potassium',
    dosage_form: 'أقراص سريعة الامتصاص',
    strength: '50 mg',
    pack_size: 2, // 20 قرص (2 شريط × 10)
    unit_name: 'شريط',
    public_price: 58.00,
    manufacturer: 'Novartis',
    category: 'مضاد للالتهاب ومسكن قوي وسريع',
    is_table_drug: false,
    is_refrigerated: false,
    gtin_barcode: '6221002001072'
  },
  {
    eda_reg_no: 'EDA-ANAL-008',
    trade_name_en: 'Voltaren 100mg SR Tablets',
    trade_name_ar: 'فولتارين 100 مجم أقراص ممتدة المفعول',
    generic_name: 'Diclofenac Sodium',
    dosage_form: 'أقراص ممتدة المفعول',
    strength: '100 mg',
    pack_size: 2, // 20 قرص (2 شريط × 10)
    unit_name: 'شريط',
    public_price: 75.00,
    manufacturer: 'Novartis',
    category: 'مضاد للالتهاب ومسكن للعظام والروماتيزم',
    is_table_drug: false,
    is_refrigerated: false,
    gtin_barcode: '6221002001089'
  },
  {
    eda_reg_no: 'EDA-ANAL-009',
    trade_name_en: 'Voltaren 75mg/3ml Ampoules',
    trade_name_ar: 'فولتارين 75 مجم حقن عضل',
    generic_name: 'Diclofenac Sodium',
    dosage_form: 'أمبولات حقن',
    strength: '75 mg / 3ml',
    pack_size: 6, // علبة بها 6 أمبولات
    unit_name: 'أمبول',
    public_price: 60.00,
    manufacturer: 'Novartis',
    category: 'مسكن فوري قوي للحقن',
    is_table_drug: false,
    is_refrigerated: false,
    gtin_barcode: '6221002001096'
  },
  {
    eda_reg_no: 'EDA-ANAL-010',
    trade_name_en: 'Brufen 400mg Tablets',
    trade_name_ar: 'بروفين 400 مجم أقراص',
    generic_name: 'Ibuprofen',
    dosage_form: 'أقراص مغلفة',
    strength: '400 mg',
    pack_size: 3, // 30 قرص (3 شرائط × 10)
    unit_name: 'شريط',
    public_price: 48.00,
    manufacturer: 'Abbott',
    category: 'مسكن للآلام وخافض للحرارة',
    is_table_drug: false,
    is_refrigerated: false,
    gtin_barcode: '6221002001102'
  },
  {
    eda_reg_no: 'EDA-ANAL-011',
    trade_name_en: 'Brufen 600mg Tablets',
    trade_name_ar: 'بروفين 600 مجم أقراص',
    generic_name: 'Ibuprofen',
    dosage_form: 'أقراص مغلفة',
    strength: '600 mg',
    pack_size: 3, // 30 قرص (3 شرائط)
    unit_name: 'شريط',
    public_price: 58.00,
    manufacturer: 'Abbott',
    category: 'مسكن قوي لآلام الأسنان والعظام',
    is_table_drug: false,
    is_refrigerated: false,
    gtin_barcode: '6221002001119'
  },
  {
    eda_reg_no: 'EDA-ANAL-012',
    trade_name_en: 'Ketofan 50mg Capsules',
    trade_name_ar: 'كيتوفان 50 مجم كبسولات',
    generic_name: 'Ketoprofen',
    dosage_form: 'كبسولات',
    strength: '50 mg',
    pack_size: 2, // 20 كبسولة (2 شريط)
    unit_name: 'شريط',
    public_price: 35.00,
    manufacturer: 'Amoun',
    category: 'مسكن ومضاد للالتهاب',
    is_table_drug: false,
    is_refrigerated: false,
    gtin_barcode: '6221002001126'
  },
  {
    eda_reg_no: 'EDA-ANAL-013',
    trade_name_en: 'Ketolac Ampoules',
    trade_name_ar: 'كيتولاك حقن مسكنة للآلام الشديدة',
    generic_name: 'Ketorolac Tromethamine',
    dosage_form: 'أمبولات حقن',
    strength: '30 mg / 2ml',
    pack_size: 5, // 5 أمبولات
    unit_name: 'أمبول',
    public_price: 45.00,
    manufacturer: 'Amoun',
    category: 'مسكن قوي لآلام المغص والعمليات',
    is_table_drug: false,
    is_refrigerated: false,
    gtin_barcode: '6221002001133'
  },

  // ── أدوية الضغط والقلب والسيولة (Cardiovascular & Anticoagulants) ──
  {
    eda_reg_no: 'EDA-CARD-001',
    trade_name_en: 'Concor 5mg Tablets',
    trade_name_ar: 'كونكور 5 مجم أقراص',
    generic_name: 'Bisoprolol Fumarate',
    dosage_form: 'أقراص مغلفة',
    strength: '5 mg',
    pack_size: 3, // 30 قرص (3 شرائط × 10)
    unit_name: 'شريط',
    public_price: 75.00,
    manufacturer: 'Merck Healthcare',
    category: 'علاج ضغط الدم وتنظيم ضربات القلب',
    is_table_drug: false,
    is_refrigerated: false,
    gtin_barcode: '6221003001019'
  },
  {
    eda_reg_no: 'EDA-CARD-002',
    trade_name_en: 'Concor 2.5mg Tablets',
    trade_name_ar: 'كونكور 2.5 مجم أقراص (كور)',
    generic_name: 'Bisoprolol Fumarate',
    dosage_form: 'أقراص مغلفة',
    strength: '2.5 mg',
    pack_size: 3,
    unit_name: 'شريط',
    public_price: 60.00,
    manufacturer: 'Merck Healthcare',
    category: 'علاج قصور عضلة القلب وضغط الدم',
    is_table_drug: false,
    is_refrigerated: false,
    gtin_barcode: '6221003001026'
  },
  {
    eda_reg_no: 'EDA-CARD-003',
    trade_name_en: 'Concor 10mg Tablets',
    trade_name_ar: 'كونكور 10 مجم أقراص',
    generic_name: 'Bisoprolol Fumarate',
    dosage_form: 'أقراص مغلفة',
    strength: '10 mg',
    pack_size: 3,
    unit_name: 'شريط',
    public_price: 95.00,
    manufacturer: 'Merck Healthcare',
    category: 'علاج ارتفاع ضغط الدم',
    is_table_drug: false,
    is_refrigerated: false,
    gtin_barcode: '6221003001033'
  },
  {
    eda_reg_no: 'EDA-CARD-004',
    trade_name_en: 'Concor Plus 5/12.5mg',
    trade_name_ar: 'كونكور بلس 5/12.5 مجم أقراص',
    generic_name: 'Bisoprolol + Hydrochlorothiazide',
    dosage_form: 'أقراص',
    strength: '5 mg / 12.5 mg',
    pack_size: 3,
    unit_name: 'شريط',
    public_price: 85.00,
    manufacturer: 'Merck Healthcare',
    category: 'مخفض ضغط الدم مع مدر للبول',
    is_table_drug: false,
    is_refrigerated: false,
    gtin_barcode: '6221003001040'
  },
  {
    eda_reg_no: 'EDA-CARD-005',
    trade_name_en: 'Bisocard 5mg Tablets',
    trade_name_ar: 'بيسوكارد 5 مجم أقراص',
    generic_name: 'Bisoprolol Fumarate',
    dosage_form: 'أقراص',
    strength: '5 mg',
    pack_size: 3,
    unit_name: 'شريط',
    public_price: 45.00,
    manufacturer: 'Global Napi',
    category: 'بديل كونكور لضغط الدم والقلب',
    is_table_drug: false,
    is_refrigerated: false,
    gtin_barcode: '6221003001057'
  },
  {
    eda_reg_no: 'EDA-CARD-006',
    trade_name_en: 'Norvasc 5mg Tablets',
    trade_name_ar: 'نورفاسك 5 مجم أقراص',
    generic_name: 'Amlodipine',
    dosage_form: 'أقراص',
    strength: '5 mg',
    pack_size: 3, // 30 قرص (3 شرائط)
    unit_name: 'شريط',
    public_price: 110.00,
    manufacturer: 'Pfizer',
    category: 'علاج ارتفاع ضغط الدم والذبحة الصدرية',
    is_table_drug: false,
    is_refrigerated: false,
    gtin_barcode: '6221003001064'
  },
  {
    eda_reg_no: 'EDA-CARD-007',
    trade_name_en: 'Exforge 5/160mg Tablets',
    trade_name_ar: 'إكسفوردج 5/160 مجم أقراص',
    generic_name: 'Amlodipine + Valsartan',
    dosage_form: 'أقراص مغلفة',
    strength: '5 mg / 160 mg',
    pack_size: 2, // 28 قرص (شريطين × 14)
    unit_name: 'شريط',
    public_price: 210.00,
    manufacturer: 'Novartis',
    category: 'علاج مركب لضغط الدم المرتفع',
    is_table_drug: false,
    is_refrigerated: false,
    gtin_barcode: '6221003001071'
  },
  {
    eda_reg_no: 'EDA-CARD-008',
    trade_name_en: 'Ator 20mg Tablets',
    trade_name_ar: 'أتور 20 مجم أقراص كوليسترول',
    generic_name: 'Atorvastatin',
    dosage_form: 'أقراص مغلفة',
    strength: '20 mg',
    pack_size: 3, // 21 قرص (3 شرائط × 7)
    unit_name: 'شريط',
    public_price: 65.00,
    manufacturer: 'EIPICO',
    category: 'تخفيض الكوليسترول والدهون الثلاثية',
    is_table_drug: false,
    is_refrigerated: false,
    gtin_barcode: '6221003001088'
  },
  {
    eda_reg_no: 'EDA-CARD-009',
    trade_name_en: 'Lipitor 20mg Tablets',
    trade_name_ar: 'ليبيتور 20 مجم أقراص كوليسترول',
    generic_name: 'Atorvastatin',
    dosage_form: 'أقراص مغلفة',
    strength: '20 mg',
    pack_size: 4, // 28 قرص (4 شرائط × 7)
    unit_name: 'شريط',
    public_price: 185.00,
    manufacturer: 'Pfizer',
    category: 'تخفيض الكوليسترول والوقاية من الجلطات',
    is_table_drug: false,
    is_refrigerated: false,
    gtin_barcode: '6221003001095'
  },
  {
    eda_reg_no: 'EDA-CARD-010',
    trade_name_en: 'Crestor 10mg Tablets',
    trade_name_ar: 'كريستور 10 مجم أقراص كوليسترول',
    generic_name: 'Rosuvastatin',
    dosage_form: 'أقراص مغلفة',
    strength: '10 mg',
    pack_size: 2, // 28 قرص (شريطين × 14)
    unit_name: 'شريط',
    public_price: 195.00,
    manufacturer: 'AstraZeneca',
    category: 'مخفض كوليسترول قوي وفعال',
    is_table_drug: false,
    is_refrigerated: false,
    gtin_barcode: '6221003001101'
  },
  {
    eda_reg_no: 'EDA-CARD-011',
    trade_name_en: 'Aspocid 75mg Chewable',
    trade_name_ar: 'أسبوسيد أطفال 75 مجم للمضغ',
    generic_name: 'Acetylsalicylic Acid (Aspirin)',
    dosage_form: 'أقراص للمضغ',
    strength: '75 mg',
    pack_size: 3, // 30 قرص (3 شرائط)
    unit_name: 'شريط',
    public_price: 18.00,
    manufacturer: 'CID',
    category: 'سيولة الدم والوقاية من الجلطات',
    is_table_drug: false,
    is_refrigerated: false,
    gtin_barcode: '6221003001118'
  },
  {
    eda_reg_no: 'EDA-CARD-012',
    trade_name_en: 'Plavix 75mg Tablets',
    trade_name_ar: 'بلافيكس 75 مجم أقراص سيولة',
    generic_name: 'Clopidogrel',
    dosage_form: 'أقراص مغلفة',
    strength: '75 mg',
    pack_size: 2, // 28 قرص (شريطين)
    unit_name: 'شريط',
    public_price: 240.00,
    manufacturer: 'Sanofi',
    category: 'مانع لتجلط الصفائح الدموية',
    is_table_drug: false,
    is_refrigerated: false,
    gtin_barcode: '6221003001125'
  },
  {
    eda_reg_no: 'EDA-CARD-013',
    trade_name_en: 'Clexane 40mg (0.4ml) Syringes',
    trade_name_ar: 'كليكسان 40 مجم حقن تحت الجلد',
    generic_name: 'Enoxaparin Sodium',
    dosage_form: 'حقن جاهزة تحت الجلد',
    strength: '40 mg / 0.4 ml',
    pack_size: 2, // علبة بها سرنجتان جاهزتان
    unit_name: 'سرنجة',
    public_price: 145.00,
    manufacturer: 'Sanofi',
    category: 'هيبارين منخفض الوزن الجزيئي للسيولة',
    is_table_drug: false,
    is_refrigerated: false,
    gtin_barcode: '6221003001132'
  },
  {
    eda_reg_no: 'EDA-CARD-014',
    trade_name_en: 'Clexane 60mg (0.6ml) Syringes',
    trade_name_ar: 'كليكسان 60 مجم حقن تحت الجلد',
    generic_name: 'Enoxaparin Sodium',
    dosage_form: 'حقن جاهزة تحت الجلد',
    strength: '60 mg / 0.6 ml',
    pack_size: 2,
    unit_name: 'سرنجة',
    public_price: 195.00,
    manufacturer: 'Sanofi',
    category: 'سيولة عالية للحوامل وحالات التجلط',
    is_table_drug: false,
    is_refrigerated: false,
    gtin_barcode: '6221003001149'
  },

  // ── أدوية السكري (Diabetes) ──
  {
    eda_reg_no: 'EDA-DIAB-001',
    trade_name_en: 'Glucophage 1000mg Tablets',
    trade_name_ar: 'جلوكوفاج 1000 مجم أقراص',
    generic_name: 'Metformin Hydrochloride',
    dosage_form: 'أقراص مغلفة',
    strength: '1000 mg',
    pack_size: 3, // 30 قرص (3 شرائط)
    unit_name: 'شريط',
    public_price: 65.00,
    manufacturer: 'Merck Healthcare',
    category: 'منظم السكر بالدم وضبط حساسية الإنسولين',
    is_table_drug: false,
    is_refrigerated: false,
    gtin_barcode: '6221004001018'
  },
  {
    eda_reg_no: 'EDA-DIAB-002',
    trade_name_en: 'Glucophage 500mg Tablets',
    trade_name_ar: 'جلوكوفاج 500 مجم أقراص',
    generic_name: 'Metformin Hydrochloride',
    dosage_form: 'أقراص مغلفة',
    strength: '500 mg',
    pack_size: 5, // 50 قرص (5 شرائط × 10)
    unit_name: 'شريط',
    public_price: 45.00,
    manufacturer: 'Merck Healthcare',
    category: 'منظم السكر وتكيس المبايض',
    is_table_drug: false,
    is_refrigerated: false,
    gtin_barcode: '6221004001025'
  },
  {
    eda_reg_no: 'EDA-DIAB-003',
    trade_name_en: 'Amaryl 2mg Tablets',
    trade_name_ar: 'أماريل 2 مجم أقراص سكر',
    generic_name: 'Glimepiride',
    dosage_form: 'أقراص',
    strength: '2 mg',
    pack_size: 3, // 30 قرص (3 شرائط)
    unit_name: 'شريط',
    public_price: 65.00,
    manufacturer: 'Sanofi',
    category: 'محفز إفراز الإنسولين لمرضى السكري',
    is_table_drug: false,
    is_refrigerated: false,
    gtin_barcode: '6221004001032'
  },
  {
    eda_reg_no: 'EDA-DIAB-004',
    trade_name_en: 'Amaryl 3mg Tablets',
    trade_name_ar: 'أماريل 3 مجم أقراص سكر',
    generic_name: 'Glimepiride',
    dosage_form: 'أقراص',
    strength: '3 mg',
    pack_size: 3,
    unit_name: 'شريط',
    public_price: 75.00,
    manufacturer: 'Sanofi',
    category: 'علاج السكري من النوع الثاني',
    is_table_drug: false,
    is_refrigerated: false,
    gtin_barcode: '6221004001049'
  },
  {
    eda_reg_no: 'EDA-DIAB-005',
    trade_name_en: 'Janumet 50/1000mg Tablets',
    trade_name_ar: 'جانوميت 50/1000 مجم أقراص',
    generic_name: 'Sitagliptin + Metformin',
    dosage_form: 'أقراص مغلفة',
    strength: '50 mg / 1000 mg',
    pack_size: 4, // 56 قرص (4 شرائط × 14)
    unit_name: 'شريط',
    public_price: 340.00,
    manufacturer: 'MSD (Merck Sharp & Dohme)',
    category: 'علاج سكر حديث ثنائي الفعالية',
    is_table_drug: false,
    is_refrigerated: false,
    gtin_barcode: '6221004001056'
  },
  {
    eda_reg_no: 'EDA-DIAB-006',
    trade_name_en: 'Jardiance 10mg Tablets',
    trade_name_ar: 'جارديانس 10 مجم أقراص سكر وحماية القلب',
    generic_name: 'Empagliflozin',
    dosage_form: 'أقراص مغلفة',
    strength: '10 mg',
    pack_size: 3, // 30 قرص (3 شرائط)
    unit_name: 'شريط',
    public_price: 450.00,
    manufacturer: 'Boehringer Ingelheim',
    category: 'مدر للسكر عبر الكلى وحامي للقلب والكلى',
    is_table_drug: false,
    is_refrigerated: false,
    gtin_barcode: '6221004001063'
  },
  {
    eda_reg_no: 'EDA-DIAB-007',
    trade_name_en: 'Lantus SoloStar 100 IU/ml Pens',
    trade_name_ar: 'لانتوس سولوستار أقلام إنسولين طويل المفعول',
    generic_name: 'Insulin Glargine',
    dosage_form: 'أقلام إنسولين جاهزة',
    strength: '100 IU / ml',
    pack_size: 5, // 5 أقلام بالعلبة
    unit_name: 'قلم',
    public_price: 720.00,
    manufacturer: 'Sanofi',
    category: 'إنسولين قاعدي ممتد المفعول 24 ساعة',
    is_table_drug: false,
    is_refrigerated: true,
    gtin_barcode: '6221004001070'
  },

  // ── أدوية الجهاز الهضمي والمعدة (Gastrointestinal & Ulcer) ──
  {
    eda_reg_no: 'EDA-GIT-001',
    trade_name_en: 'Nexium 40mg Tablets',
    trade_name_ar: 'نيكسيوم 40 مجم أقراص حموضة',
    generic_name: 'Esomeprazole',
    dosage_form: 'أقراص مقاومة لإفراز حمض المعدة',
    strength: '40 mg',
    pack_size: 2, // 14 قرص (شريطين × 7)
    unit_name: 'شريط',
    public_price: 160.00,
    manufacturer: 'AstraZeneca',
    category: 'مثبط مضخة البروتون لقرحة المعدة والارتجاع',
    is_table_drug: false,
    is_refrigerated: false,
    gtin_barcode: '6221005001017'
  },
  {
    eda_reg_no: 'EDA-GIT-002',
    trade_name_en: 'Nexium 20mg Tablets',
    trade_name_ar: 'نيكسيوم 20 مجم أقراص حموضة',
    generic_name: 'Esomeprazole',
    dosage_form: 'أقراص',
    strength: '20 mg',
    pack_size: 2,
    unit_name: 'شريط',
    public_price: 115.00,
    manufacturer: 'AstraZeneca',
    category: 'علاج ارتجاع المريء والوقاية من القرحة',
    is_table_drug: false,
    is_refrigerated: false,
    gtin_barcode: '6221005001024'
  },
  {
    eda_reg_no: 'EDA-GIT-003',
    trade_name_en: 'Controloc 40mg Tablets',
    trade_name_ar: 'كونترولوك 40 مجم أقراص',
    generic_name: 'Pantoprazole',
    dosage_form: 'أقراص مغلفة معوياً',
    strength: '40 mg',
    pack_size: 2, // 14 قرص (شريطين × 7)
    unit_name: 'شريط',
    public_price: 110.00,
    manufacturer: 'Takeda',
    category: 'علاج التهابات وقرح المعدة والمريء',
    is_table_drug: false,
    is_refrigerated: false,
    gtin_barcode: '6221005001031'
  },
  {
    eda_reg_no: 'EDA-GIT-004',
    trade_name_en: 'Zurcal 40mg Tablets',
    trade_name_ar: 'زوركال 40 مجم أقراص معدة',
    generic_name: 'Pantoprazole',
    dosage_form: 'أقراص معوية',
    strength: '40 mg',
    pack_size: 2,
    unit_name: 'شريط',
    public_price: 68.00,
    manufacturer: 'Multi-Apex',
    category: 'بديل اقتصادي فعال لكونترولوك',
    is_table_drug: false,
    is_refrigerated: false,
    gtin_barcode: '6221005001048'
  },
  {
    eda_reg_no: 'EDA-GIT-005',
    trade_name_en: 'Antodine 40mg Tablets',
    trade_name_ar: 'أنتودين 40 مجم أقراص',
    generic_name: 'Famotidine',
    dosage_form: 'أقراص مغلفة',
    strength: '40 mg',
    pack_size: 3, // 30 قرص (3 شرائط × 10)
    unit_name: 'شريط',
    public_price: 65.00,
    manufacturer: 'Amoun',
    category: 'مضاد لمستقبلات الهيستامين H2 للحموضة',
    is_table_drug: false,
    is_refrigerated: false,
    gtin_barcode: '6221005001055'
  },
  {
    eda_reg_no: 'EDA-GIT-006',
    trade_name_en: 'Spasmo-Digestin Tablets',
    trade_name_ar: 'سبازمو ديجستين أقراص هضم وتقلصات',
    generic_name: 'Papain + Sanzyme + Dicyclomine + Simethicone',
    dosage_form: 'أقراص مغلفة',
    strength: 'مركب هاضم ومضاد للتقلصات',
    pack_size: 3, // 30 قرص (3 شرائط × 10)
    unit_name: 'شريط',
    public_price: 45.00,
    manufacturer: 'Pharco',
    category: 'مهضم وملين للغازات والانتفاخ',
    is_table_drug: false,
    is_refrigerated: false,
    gtin_barcode: '6221005001062'
  },
  {
    eda_reg_no: 'EDA-GIT-007',
    trade_name_en: 'Duspatalin Retard 200mg',
    trade_name_ar: 'دسباتالين ريتارد 200 مجم كبسول للقولون',
    generic_name: 'Mebeverine Hydrochloride',
    dosage_form: 'كبسولات ممتدة المفعول',
    strength: '200 mg',
    pack_size: 3, // 30 كبسولة (3 شرائط)
    unit_name: 'شريط',
    public_price: 95.00,
    manufacturer: 'Abbott',
    category: 'مهدئ ومضاد لتشنجات القولون العصبي',
    is_table_drug: false,
    is_refrigerated: false,
    gtin_barcode: '6221005001079'
  },
  {
    eda_reg_no: 'EDA-GIT-008',
    trade_name_en: 'Coloverin A Tablets',
    trade_name_ar: 'كولوفيرين أ أقراص للقولون العصبي التوتري',
    generic_name: 'Mebeverine + Chlordiazepoxide',
    dosage_form: 'أقراص مغلفة',
    strength: '135 mg / 5 mg',
    pack_size: 3, // 30 قرص (3 شرائط)
    unit_name: 'شريط',
    public_price: 55.00,
    manufacturer: 'Chemipharm',
    category: 'علاج تقلصات القولون العصبي المصحوبة بالقلق',
    is_table_drug: true, // صنف جدول ومؤثرات عقلية لاحتوائه على كلورديازيبوكسيد
    is_refrigerated: false,
    gtin_barcode: '6221005001086'
  },
  {
    eda_reg_no: 'EDA-GIT-009',
    trade_name_en: 'Coloverin D Tablets',
    trade_name_ar: 'كولوفيرين د أقراص للقولون والغازات',
    generic_name: 'Mebeverine + Dimethicone',
    dosage_form: 'أقراص مغلفة',
    strength: '135 mg / 40 mg',
    pack_size: 3,
    unit_name: 'شريط',
    public_price: 52.00,
    manufacturer: 'Chemipharm',
    category: 'علاج القولون والانتفاخ بدون جدول',
    is_table_drug: false,
    is_refrigerated: false,
    gtin_barcode: '6221005001093'
  },
  {
    eda_reg_no: 'EDA-GIT-010',
    trade_name_en: 'Visceralgine Ampoules',
    trade_name_ar: 'فيسرالجين حقن للمغص الشديد',
    generic_name: 'Tiemonium Methylsulfate',
    dosage_form: 'أمبولات حقن',
    strength: '5 mg / 2ml',
    pack_size: 6, // 6 أمبولات
    unit_name: 'أمبول',
    public_price: 38.00,
    manufacturer: 'SEDICO',
    category: 'مضاد فوري لتقلصات البطن والمغص الكلوي',
    is_table_drug: false,
    is_refrigerated: false,
    gtin_barcode: '6221005001109'
  },

  // ── الحساسية والجهاز التنفسي (Allergy & Respiratory) ──
  {
    eda_reg_no: 'EDA-RESP-001',
    trade_name_en: 'Aerius 5mg Tablets',
    trade_name_ar: 'إيريوس 5 مجم أقراص حساسية',
    generic_name: 'Desloratadine',
    dosage_form: 'أقراص مغلفة',
    strength: '5 mg',
    pack_size: 2, // 20 قرص (شريطين)
    unit_name: 'شريط',
    public_price: 85.00,
    manufacturer: 'Bayer',
    category: 'مضاد للحساسية لا يسبب النعاس',
    is_table_drug: false,
    is_refrigerated: false,
    gtin_barcode: '6221006001016'
  },
  {
    eda_reg_no: 'EDA-RESP-002',
    trade_name_en: 'Telfast 120mg Tablets',
    trade_name_ar: 'تلفاست 120 مجم أقراص حساسية',
    generic_name: 'Fexofenadine Hydrochloride',
    dosage_form: 'أقراص مغلفة',
    strength: '120 mg',
    pack_size: 2, // 20 قرص (شريطين)
    unit_name: 'شريط',
    public_price: 90.00,
    manufacturer: 'Sanofi',
    category: 'مضاد حساسية الجيوب الأنفية والجلدية',
    is_table_drug: false,
    is_refrigerated: false,
    gtin_barcode: '6221006001023'
  },
  {
    eda_reg_no: 'EDA-RESP-003',
    trade_name_en: 'Telfast 180mg Tablets',
    trade_name_ar: 'تلفاست 180 مجم أقراص أرتيكاريا',
    generic_name: 'Fexofenadine Hydrochloride',
    dosage_form: 'أقراص مغلفة',
    strength: '180 mg',
    pack_size: 2,
    unit_name: 'شريط',
    public_price: 110.00,
    manufacturer: 'Sanofi',
    category: 'مضاد قوي لحساسية الجلد والأرتيكاريا',
    is_table_drug: false,
    is_refrigerated: false,
    gtin_barcode: '6221006001030'
  },
  {
    eda_reg_no: 'EDA-RESP-004',
    trade_name_en: 'Ventolin Inhaler 100mcg',
    trade_name_ar: 'فنتولين بخاخ صدر 100 ميكروجرام',
    generic_name: 'Salbutamol',
    dosage_form: 'بخاخ استنشاق فموي',
    strength: '100 mcg / dose (200 doses)',
    pack_size: 1,
    unit_name: 'بخاخة',
    public_price: 55.00,
    manufacturer: 'GlaxoSmithKline (GSK)',
    category: 'موسع للشعب الهوائية لأزمات الربو',
    is_table_drug: false,
    is_refrigerated: false,
    gtin_barcode: '6221006001047'
  },
  {
    eda_reg_no: 'EDA-RESP-005',
    trade_name_en: 'Otrivin 0.1% Adult Nasal Drops',
    trade_name_ar: 'أوتريفين نقط أنف للكبار 0.1%',
    generic_name: 'Xylometazoline',
    dosage_form: 'نقط للأنف',
    strength: '0.1%',
    pack_size: 1,
    unit_name: 'زجاجة',
    public_price: 22.00,
    manufacturer: 'GlaxoSmithKline (GSK)',
    category: 'مزيل لاحتقان وانسداد الأنف',
    is_table_drug: false,
    is_refrigerated: false,
    gtin_barcode: '6221006001054'
  },

  // ── الفيتامينات والمعادن وأدوية الأعصاب (Vitamins & Neurological / Table Drugs) ──
  {
    eda_reg_no: 'EDA-VIT-001',
    trade_name_en: 'Neurovit Tablets',
    trade_name_ar: 'نيوروفيت أقراص للأعصاب والأنيميا',
    generic_name: 'Vitamin B1 + B6 + B12',
    dosage_form: 'أقراص مغلفة',
    strength: 'فيتامين ب المركب المقوي للأعصاب',
    pack_size: 3, // 30 قرص (3 شرائط × 10)
    unit_name: 'شريط',
    public_price: 52.00,
    manufacturer: 'Amoun',
    category: 'مقوي للأعصاب الطرفية لمرضى السكري',
    is_table_drug: false,
    is_refrigerated: false,
    gtin_barcode: '6221007001015'
  },
  {
    eda_reg_no: 'EDA-VIT-002',
    trade_name_en: 'Neurobion Ampoules',
    trade_name_ar: 'نيوروبيون حقن أعصاب ب المركب',
    generic_name: 'Vitamin B1 + B6 + B12',
    dosage_form: 'أمبولات حقن عضل',
    strength: 'فيتامين ب عالي التركيز',
    pack_size: 6, // 6 أمبولات
    unit_name: 'أمبول',
    public_price: 48.00,
    manufacturer: 'Merck Healthcare',
    category: 'علاج التهابات الأعصاب الشديدة',
    is_table_drug: false,
    is_refrigerated: false,
    gtin_barcode: '6221007001022'
  },
  {
    eda_reg_no: 'EDA-VIT-003',
    trade_name_en: 'Feroglobin B12 Capsules',
    trade_name_ar: 'فيروجلوبين ب12 كبسولات حديد ولعلاج الأنيميا',
    generic_name: 'Iron + Zinc + Copper + Folic Acid + B12',
    dosage_form: 'كبسولات لطيفة على المعدة',
    strength: 'حديد متطور متعدد الفيتامينات',
    pack_size: 3, // 30 كبسولة (3 شرائط)
    unit_name: 'شريط',
    public_price: 95.00,
    manufacturer: 'Vitabiotics',
    category: 'علاج فقر الدم والأنيميا والإرهاق',
    is_table_drug: false,
    is_refrigerated: false,
    gtin_barcode: '6221007001039'
  },
  {
    eda_reg_no: 'EDA-TAB-001',
    trade_name_en: 'Neurontin 300mg Capsules',
    trade_name_ar: 'نيورونتين 300 مجم كبسولات (صنف جدول)',
    generic_name: 'Gabapentin',
    dosage_form: 'كبسولات',
    strength: '300 mg',
    pack_size: 5, // 50 كبسولة (5 شرائط × 10)
    unit_name: 'شريط',
    public_price: 195.00,
    manufacturer: 'Pfizer',
    category: 'علاج آلام الأعصاب والصرع (مؤثر عقلي)',
    is_table_drug: true, // صنف جدول ومؤثر عقلي يخضع للرقابة
    is_refrigerated: false,
    gtin_barcode: '6221008001014'
  },
  {
    eda_reg_no: 'EDA-TAB-002',
    trade_name_en: 'Lyrica 75mg Capsules',
    trade_name_ar: 'ليريكا 75 مجم كبسولات (صنف جدول أول)',
    generic_name: 'Pregabalin',
    dosage_form: 'كبسولات',
    strength: '75 mg',
    pack_size: 1, // 14 كبسولة في شريط
    unit_name: 'شريط',
    public_price: 185.00,
    manufacturer: 'Pfizer',
    category: 'مهدئ للآلام العصبية الشديدة (صنف جدول رسمي)',
    is_table_drug: true, // صنف جدول صارم
    is_refrigerated: false,
    gtin_barcode: '6221008001021'
  },
  {
    eda_reg_no: 'EDA-TAB-003',
    trade_name_en: 'Tegretol 200mg CR Tablets',
    trade_name_ar: 'تجريتول 200 مجم سي آر أقراص (صنف جدول)',
    generic_name: 'Carbamazepine',
    dosage_form: 'أقراص ممتدة المفعول',
    strength: '200 mg',
    pack_size: 5, // 50 قرص (5 شرائط)
    unit_name: 'شريط',
    public_price: 65.00,
    manufacturer: 'Novartis',
    category: 'علاج الصرع والعصب الخامس (صنف جدول)',
    is_table_drug: true,
    is_refrigerated: false,
    gtin_barcode: '6221008001038'
  }
];

// ── 3. دوال تهيئة قاعدة البيانات وغرس الأدوية (Database Init & Seeding) ─────────
export async function initEdaMedicationTables(db) {
  try {
    const ddl = `
      -- 1. جدول كتالوج الأدوية المصرية (EDA & Drug Eye Central Index)
      CREATE TABLE IF NOT EXISTS public.outstock_medications (
          id VARCHAR(36) PRIMARY KEY DEFAULT gen_random_uuid(),
          eda_reg_no VARCHAR(100) NULL,
          trade_name_en VARCHAR(255) NOT NULL,
          trade_name_ar VARCHAR(255) NOT NULL,
          generic_name VARCHAR(255) NOT NULL,
          dosage_form VARCHAR(100) NOT NULL,
          strength VARCHAR(100) NULL,
          pack_size INTEGER NOT NULL DEFAULT 1,
          unit_name VARCHAR(50) NOT NULL DEFAULT 'شريط',
          public_price NUMERIC(10, 2) NOT NULL DEFAULT 0.00,
          unit_price NUMERIC(10, 2) NOT NULL DEFAULT 0.00,
          manufacturer VARCHAR(150) NULL,
          category VARCHAR(150) NULL,
          is_table_drug BOOLEAN NOT NULL DEFAULT false,
          is_refrigerated BOOLEAN NOT NULL DEFAULT false,
          gtin_barcode VARCHAR(50) NULL,
          item_type VARCHAR(50) NOT NULL DEFAULT 'medication',
          market_status VARCHAR(50) NOT NULL DEFAULT 'available',
          search_normalized TEXT NULL,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );

      ALTER TABLE public.outstock_medications ADD COLUMN IF NOT EXISTS item_type VARCHAR(50) DEFAULT 'medication';
      CREATE INDEX IF NOT EXISTS idx_outstock_med_ar ON public.outstock_medications (trade_name_ar);
      CREATE INDEX IF NOT EXISTS idx_outstock_med_en ON public.outstock_medications (trade_name_en);
      CREATE INDEX IF NOT EXISTS idx_outstock_med_generic ON public.outstock_medications (generic_name);
      CREATE INDEX IF NOT EXISTS idx_outstock_med_search ON public.outstock_medications (search_normalized);
      CREATE INDEX IF NOT EXISTS idx_outstock_med_barcode ON public.outstock_medications (gtin_barcode);
      CREATE INDEX IF NOT EXISTS idx_outstock_med_item_type ON public.outstock_medications (item_type);

      -- 2. جدول سجل تغيرات الأسعار الرسمية (EDA Price Revision History)
      CREATE TABLE IF NOT EXISTS public.outstock_price_audit_logs (
          id BIGSERIAL PRIMARY KEY,
          medication_id VARCHAR(36) NOT NULL,
          trade_name VARCHAR(255) NOT NULL,
          old_public_price NUMERIC(10, 2) NOT NULL,
          new_public_price NUMERIC(10, 2) NOT NULL,
          old_unit_price NUMERIC(10, 2) NOT NULL,
          new_unit_price NUMERIC(10, 2) NOT NULL,
          revision_source VARCHAR(100) NOT NULL DEFAULT 'EDA Official Decree',
          decree_number VARCHAR(100) NULL,
          changed_by VARCHAR(100) NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_outstock_price_audit_med ON public.outstock_price_audit_logs (medication_id);
    `;

    await db.query(ddl);

    // التحقق من أعمدة الاسم المعروض بالفاتورة وقائمة المواد الفعالة وكافة بيانات ERP الصيدلية الشاملة
    try {
      await db.query(`
        ALTER TABLE public.outstock_medications ADD COLUMN IF NOT EXISTS invoice_display_name VARCHAR(255) NULL;
        ALTER TABLE public.outstock_medications ADD COLUMN IF NOT EXISTS active_ingredients_list JSONB NULL;
        ALTER TABLE public.outstock_medications ADD COLUMN IF NOT EXISTS detailed_name VARCHAR(255) NULL;
        ALTER TABLE public.outstock_medications ADD COLUMN IF NOT EXISTS supplier_name VARCHAR(150) NULL;
        ALTER TABLE public.outstock_medications ADD COLUMN IF NOT EXISTS discount_percent NUMERIC(5, 2) DEFAULT 0.00;
        ALTER TABLE public.outstock_medications ADD COLUMN IF NOT EXISTS extra_discount_percent NUMERIC(5, 2) DEFAULT 0.00;
        ALTER TABLE public.outstock_medications ADD COLUMN IF NOT EXISTS apply_vat BOOLEAN DEFAULT false;
        ALTER TABLE public.outstock_medications ADD COLUMN IF NOT EXISTS department VARCHAR(100) DEFAULT 'أدوية';
        ALTER TABLE public.outstock_medications ADD COLUMN IF NOT EXISTS is_cost_calculated BOOLEAN DEFAULT true;
        ALTER TABLE public.outstock_medications ADD COLUMN IF NOT EXISTS last_cost_price NUMERIC(10, 2) DEFAULT 0.00;
        ALTER TABLE public.outstock_medications ADD COLUMN IF NOT EXISTS max_sale_discount NUMERIC(5, 2) DEFAULT 0.00;
        ALTER TABLE public.outstock_medications ADD COLUMN IF NOT EXISTS current_stock NUMERIC(10, 2) DEFAULT 0.00;
        ALTER TABLE public.outstock_medications ADD COLUMN IF NOT EXISTS avg_cost_price NUMERIC(10, 2) DEFAULT 0.00;
        ALTER TABLE public.outstock_medications ADD COLUMN IF NOT EXISTS profit_margin_percent NUMERIC(5, 2) DEFAULT 0.00;
        ALTER TABLE public.outstock_medications ADD COLUMN IF NOT EXISTS apply_expiry_date BOOLEAN DEFAULT true;
        ALTER TABLE public.outstock_medications ADD COLUMN IF NOT EXISTS print_stickers BOOLEAN DEFAULT true;
        ALTER TABLE public.outstock_medications ADD COLUMN IF NOT EXISTS is_imported BOOLEAN DEFAULT false;
        ALTER TABLE public.outstock_medications ADD COLUMN IF NOT EXISTS image_url TEXT NULL;
        ALTER TABLE public.outstock_medications ADD COLUMN IF NOT EXISTS brand VARCHAR(150) NULL;
        ALTER TABLE public.outstock_medications ADD COLUMN IF NOT EXISTS target_skin_type VARCHAR(100) NULL;
        ALTER TABLE public.outstock_medications ADD COLUMN IF NOT EXISTS usage_instructions TEXT NULL;
        ALTER TABLE public.outstock_medications ADD COLUMN IF NOT EXISTS estimated_cost_price NUMERIC(10, 2) NULL;
        ALTER TABLE public.outstock_medications ADD COLUMN IF NOT EXISTS supply_category VARCHAR(100) NULL;
        ALTER TABLE public.outstock_medications ADD COLUMN IF NOT EXISTS size_gauge VARCHAR(100) NULL;
        ALTER TABLE public.outstock_medications ADD COLUMN IF NOT EXISTS is_sterile BOOLEAN DEFAULT false;
        ALTER TABLE public.outstock_medications ADD COLUMN IF NOT EXISTS warranty_period VARCHAR(100) NULL;
        ALTER TABLE public.outstock_medications ADD COLUMN IF NOT EXISTS paper_category VARCHAR(100) NULL;
        ALTER TABLE public.outstock_medications ADD COLUMN IF NOT EXISTS dimensions_size VARCHAR(100) NULL;
        ALTER TABLE public.outstock_medications ADD COLUMN IF NOT EXISTS material_weight VARCHAR(100) NULL;
        ALTER TABLE public.outstock_medications ADD COLUMN IF NOT EXISTS sheets_per_pack VARCHAR(80) NULL;
      `);
    } catch (colErr) {
      console.warn('⚠️ [EDA Alter Column Warning]:', colErr.message);
    }

    // التحقق من وجود بيانات وغرس الأدوية التأسيسية إن كانت فارغة
    const countRes = await db.query('SELECT COUNT(*) FROM public.outstock_medications');
    const count = parseInt(countRes.rows[0]?.count || 0, 10);

    if (count === 0) {
      console.log('🌱 [EDA/DrugEye Engine] جاري غرس الأدوية المصرية الأساسية وأسعارها الرسمية...');
      await seedEdaMedications(db, SEED_EDA_DRUG_EYE_MEDICATIONS);
      console.log(`✅ [EDA/DrugEye Engine] تم بنجاح غرس ${SEED_EDA_DRUG_EYE_MEDICATIONS.length} صنفاً دوائياً متداولاً في السوق المصري.`);
    } else {
      console.log(`💊 [EDA/DrugEye Engine] كتالوج الأدوية جاهز ونشط ويحتوي على ${count} صنف دوائي مسجل.`);
    }
  } catch (err) {
    console.error('❌ [EDA/DrugEye Engine Init Error]:', err.message);
  }
}

// ── 4. غرس وتحديث الأدوية (Bulk Upsert Helper) ───────────────────────────────
export async function seedEdaMedications(db, medsList) {
  for (const med of medsList) {
    const packSize = Math.max(1, parseInt(med.pack_size || 1, 10));
    const publicPrice = parseFloat(med.public_price || 0);
    // حساب سعر الوحدة (الشريط أو الأمبول أو الكيس) بدقة:
    const calculatedUnitPrice = parseFloat((publicPrice / packSize).toFixed(2));

    const normalized = normalizeDrugSearchText(
      `${med.trade_name_en} ${med.trade_name_ar} ${med.generic_name} ${med.manufacturer || ''}`
    );

    await db.query(`
      INSERT INTO public.outstock_medications (
        eda_reg_no, trade_name_en, trade_name_ar, generic_name, dosage_form,
        strength, pack_size, unit_name, public_price, unit_price, manufacturer,
        category, is_table_drug, is_refrigerated, gtin_barcode, market_status,
        search_normalized, updated_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, CURRENT_TIMESTAMP)
      ON CONFLICT DO NOTHING
    `, [
      med.eda_reg_no || null,
      med.trade_name_en,
      med.trade_name_ar,
      med.generic_name,
      med.dosage_form,
      med.strength || null,
      packSize,
      med.unit_name || 'شريط',
      publicPrice,
      calculatedUnitPrice,
      med.manufacturer || null,
      med.category || null,
      Boolean(med.is_table_drug),
      Boolean(med.is_refrigerated),
      med.gtin_barcode || null,
      med.market_status || 'available',
      normalized
    ]);
  }
}

// ── 5. البحث اللحظي السريع في كتالوج الأدوية (Fast Realtime Autocomplete) ──────
export async function searchEdaMedications(db, queryTerm, limit = 15, itemType = null) {
  const buildItemTypeClause = (prefix = 'AND') => {
    if (itemType === 'cosmetics') {
      return ` ${prefix} (item_type = 'cosmetics' OR item_type = 'cosmetic') `;
    }
    if (itemType === 'medical_supplies') {
      return ` ${prefix} item_type = 'medical_supplies' `;
    }
    if (itemType === 'paperwork' || itemType === 'stationery') {
      return ` ${prefix} item_type = 'paperwork' `;
    }
    if (itemType === 'medication_supplies_paperwork') {
      return ` ${prefix} (item_type IS NULL OR item_type = '' OR item_type IN ('medication', 'medical_supplies', 'paperwork')) `;
    }
    if (itemType === 'medication_and_supplies') {
      return ` ${prefix} (item_type IS NULL OR item_type = '' OR item_type IN ('medication', 'medical_supplies')) `;
    }
    if (itemType === 'medication') {
      return ` ${prefix} (item_type IS NULL OR item_type = '' OR item_type = 'medication') `;
    }
    return '';
  };

  const clean = String(queryTerm || '').trim();
  if (!clean) {
    const fetchLimit = Math.min(100, Math.max(1, limit || 40));
    let sqlEmpty = `
      SELECT
        id, eda_reg_no, trade_name_en, trade_name_ar, generic_name,
        dosage_form, strength, pack_size, unit_name, public_price,
        unit_price, manufacturer, category, is_table_drug, is_refrigerated,
        gtin_barcode, market_status, updated_at, created_at,
        invoice_display_name, active_ingredients_list,
        COALESCE(item_type, 'medication') as item_type, image_url, brand, target_skin_type, usage_instructions, estimated_cost_price,
        supply_category, size_gauge, is_sterile, warranty_period,
        paper_category, dimensions_size, material_weight, sheets_per_pack,
        detailed_name, supplier_name, discount_percent, extra_discount_percent,
        apply_vat, department, is_cost_calculated, last_cost_price, max_sale_discount,
        current_stock, avg_cost_price, profit_margin_percent, apply_expiry_date,
        print_stickers, is_imported
      FROM public.outstock_medications
    `;
    const paramsEmpty = [fetchLimit];
    sqlEmpty += buildItemTypeClause('WHERE');
    sqlEmpty += ` ORDER BY trade_name_en ASC LIMIT $1 `;

    const res = await db.query(sqlEmpty, paramsEmpty);

    return res.rows.map(r => ({
      ...r,
      public_price: parseFloat(r.public_price || 0),
      unit_price: parseFloat(r.unit_price || 0),
      pack_size: parseInt(r.pack_size || 1, 10),
      displayName: `${r.trade_name_ar} (${r.trade_name_en})`,
      invoice_display_name: r.invoice_display_name || '',
      active_ingredients_list: r.active_ingredients_list || [],
      has_recent_update: r.updated_at && r.created_at && (new Date(r.updated_at).getTime() - new Date(r.created_at).getTime() > 1000)
    }));
  }

  const normalized = normalizeDrugSearchText(clean);
  const pattern = `%${normalized}%`;
  const rawPattern = `%${clean.toLowerCase()}%`;
  const barcodePrefix = `${clean}%`;

  // توليد بدائل صوتية للبحث مثل ألفانترن / الفنترن
  let phoneticPattern = pattern;
  if (normalized.includes('فانترن')) {
    phoneticPattern = '%فنترن%';
  } else if (normalized.includes('فنترن')) {
    phoneticPattern = '%فانترن%';
  }

  const itemTypeClause = buildItemTypeClause('AND');

  const sql = `
    SELECT
      id, eda_reg_no, trade_name_en, trade_name_ar, generic_name,
      dosage_form, strength, pack_size, unit_name, public_price,
      unit_price, manufacturer, category, is_table_drug, is_refrigerated,
      gtin_barcode, market_status, updated_at, created_at,
      invoice_display_name, active_ingredients_list,
      COALESCE(item_type, 'medication') as item_type, image_url, brand, target_skin_type, usage_instructions, estimated_cost_price,
      supply_category, size_gauge, is_sterile, warranty_period,
      paper_category, dimensions_size, material_weight, sheets_per_pack,
      detailed_name, supplier_name, discount_percent, extra_discount_percent,
      apply_vat, department, is_cost_calculated, last_cost_price, max_sale_discount,
      current_stock, avg_cost_price, profit_margin_percent, apply_expiry_date,
      print_stickers, is_imported
    FROM public.outstock_medications
    WHERE
      (search_normalized LIKE $1
      OR search_normalized LIKE $8
      OR LOWER(trade_name_en) LIKE $2
      OR LOWER(trade_name_ar) LIKE $2
      OR LOWER(generic_name) LIKE $2
      OR LOWER(COALESCE(invoice_display_name, '')) LIKE $2
      OR gtin_barcode = $3
      OR gtin_barcode LIKE $9)
      ${itemTypeClause}
    ORDER BY
      CASE
        WHEN gtin_barcode = $3 THEN 0
        WHEN LOWER(trade_name_en) = LOWER($4) OR LOWER(trade_name_ar) = LOWER($4) THEN 1
        WHEN LOWER(trade_name_en) LIKE $5 OR LOWER(trade_name_ar) LIKE $5 THEN 2
        WHEN search_normalized LIKE $6 THEN 3
        ELSE 4
      END,
      trade_name_en ASC
    LIMIT $7
  `;

  const values = [
    pattern,
    rawPattern,
    clean,
    clean.toLowerCase(),
    `${clean.toLowerCase()}%`,
    `${normalized}%`,
    Math.min(50, Math.max(1, limit)),
    phoneticPattern,
    barcodePrefix
  ];

  const res = await db.query(sql, values);
  return res.rows.map(r => ({
    ...r,
    public_price: parseFloat(r.public_price || 0),
    unit_price: parseFloat(r.unit_price || 0),
    pack_size: parseInt(r.pack_size || 1, 10),
    displayName: `${r.trade_name_ar} (${r.trade_name_en})`,
    has_recent_update: r.updated_at && r.created_at && (new Date(r.updated_at).getTime() - new Date(r.created_at).getTime() > 1000)
  }));
}

// ── 6. محرك استرجاع المثائل والبدائل الدوائية (Drug Eye Substitutes Engine) ────
export async function getDrugEyeSubstitutes(db, genericName, excludeId = null) {
  if (!genericName || String(genericName).trim().length < 3) return [];

  const cleanGeneric = String(genericName).trim();
  const res = await db.query(`
    SELECT
      id, trade_name_en, trade_name_ar, generic_name, dosage_form,
      strength, pack_size, unit_name, public_price, unit_price,
      manufacturer, is_table_drug, market_status
    FROM public.outstock_medications
    WHERE LOWER(generic_name) = LOWER($1)
      ${excludeId ? 'AND id <> $2' : ''}
    ORDER BY public_price ASC
    LIMIT 10
  `, excludeId ? [cleanGeneric, excludeId] : [cleanGeneric]);

  return res.rows.map(r => ({
    ...r,
    public_price: parseFloat(r.public_price || 0),
    unit_price: parseFloat(r.unit_price || 0),
    pack_size: parseInt(r.pack_size || 1, 10)
  }));
}

// ── 7. استيراد وتحديث التسعيرة وقوائم هيئة الدواء (EDA Sync & Price Revisions) ──
export async function syncOrUpdateMedications(db, medicationsList, revisionSource = 'تحديث التسعيرة الجبرية الرسمية') {
  if (!Array.isArray(medicationsList) || medicationsList.length === 0) {
    return { success: false, error: 'قائمة الأدوية فارغة' };
  }

  let updatedCount = 0;
  let insertedCount = 0;
  let priceChangesCount = 0;

  for (const med of medicationsList) {
    if (!med.trade_name_en && !med.trade_name_ar) continue;

    const packSize = Math.max(1, parseInt(med.pack_size || 1, 10));
    const newPublicPrice = parseFloat(med.public_price || 0);
    const newUnitPrice = parseFloat((newPublicPrice / packSize).toFixed(2));

    const normalized = normalizeDrugSearchText(
      `${med.trade_name_en || ''} ${med.trade_name_ar || ''} ${med.generic_name || ''} ${med.manufacturer || ''}`
    );

    // البحث عن الدواء إذا كان مسجلاً مسبقاً لمقارنة السعر ومنع تكرار الأصناف
    const existingRes = await db.query(`
      SELECT id, public_price, unit_price, trade_name_ar
      FROM public.outstock_medications
      WHERE (eda_reg_no IS NOT NULL AND eda_reg_no = $1)
         OR (gtin_barcode IS NOT NULL AND gtin_barcode != '' AND gtin_barcode = $4)
         OR (LOWER(trade_name_en) = LOWER($2) AND (dosage_form = $3 OR $3 IS NULL OR $3 = ''))
         OR (LOWER(trade_name_ar) = LOWER($5) AND (dosage_form = $3 OR $3 IS NULL OR $3 = ''))
      LIMIT 1
    `, [
      med.eda_reg_no || '__none__',
      med.trade_name_en || '',
      med.dosage_form || '',
      med.gtin_barcode || '__none__',
      med.trade_name_ar || ''
    ]);

    if (existingRes.rows.length > 0) {
      const existing = existingRes.rows[0];
      const oldPublic = parseFloat(existing.public_price || 0);
      const oldUnit = parseFloat(existing.unit_price || 0);

      // إذا حدث تغير في السعر الرسمي لهيئة الدواء
      if (Math.abs(oldPublic - newPublicPrice) > 0.05) {
        priceChangesCount++;
        await db.query(`
          INSERT INTO public.outstock_price_audit_logs (
            medication_id, trade_name, old_public_price, new_public_price,
            old_unit_price, new_unit_price, revision_source, decree_number
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        `, [
          existing.id,
          existing.trade_name_ar || med.trade_name_ar,
          oldPublic,
          newPublicPrice,
          oldUnit,
          newUnitPrice,
          revisionSource,
          med.decree_number || null
        ]);
      }

      await db.query(`
        UPDATE public.outstock_medications
        SET
          trade_name_ar = COALESCE($1, trade_name_ar),
          generic_name = COALESCE($2, generic_name),
          strength = COALESCE($3, strength),
          pack_size = $4,
          unit_name = COALESCE($5, unit_name),
          public_price = $6,
          unit_price = $7,
          manufacturer = COALESCE($8, manufacturer),
          category = COALESCE($9, category),
          is_table_drug = COALESCE($10, is_table_drug),
          is_refrigerated = COALESCE($11, is_refrigerated),
          market_status = COALESCE($12, market_status),
          search_normalized = $13,
          updated_at = CURRENT_TIMESTAMP
        WHERE id = $14
      `, [
        med.trade_name_ar,
        med.generic_name,
        med.strength,
        packSize,
        med.unit_name || 'شريط',
        newPublicPrice,
        newUnitPrice,
        med.manufacturer,
        med.category,
        med.is_table_drug !== undefined ? Boolean(med.is_table_drug) : null,
        med.is_refrigerated !== undefined ? Boolean(med.is_refrigerated) : null,
        med.market_status,
        normalized,
        existing.id
      ]);

      updatedCount++;
    } else {
      // إدراج دواء جديد في الكتالوج
      await db.query(`
        INSERT INTO public.outstock_medications (
          eda_reg_no, trade_name_en, trade_name_ar, generic_name, dosage_form,
          strength, pack_size, unit_name, public_price, unit_price, manufacturer,
          category, is_table_drug, is_refrigerated, gtin_barcode, market_status,
          search_normalized, updated_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, CURRENT_TIMESTAMP)
      `, [
        med.eda_reg_no || null,
        med.trade_name_en,
        med.trade_name_ar,
        med.generic_name,
        med.dosage_form,
        med.strength || null,
        packSize,
        med.unit_name || 'شريط',
        newPublicPrice,
        newUnitPrice,
        med.manufacturer || null,
        med.category || null,
        Boolean(med.is_table_drug),
        Boolean(med.is_refrigerated),
        med.gtin_barcode || null,
        med.market_status || 'available',
        normalized
      ]);
      insertedCount++;
    }
  }

  return {
    success: true,
    insertedCount,
    updatedCount,
    priceChangesCount,
    totalProcessed: medicationsList.length
  };
}

// ── 8. تحديث سعر دواء محدد مع توثيق الرقابة (Individual Price Re-pricing) ───────
export async function updateMedicationPrice(db, {
  medicationId,
  newPublicPrice,
  packSize = null,
  reason = 'تعديل السعر الرسمي للصنف',
  changedBy = 'إدارة الصيدلية',
  decreeNumber = null
}) {
  if (!medicationId) {
    throw new Error('معرف الدواء مطلوب لتحديث السعر');
  }

  const parsedPrice = parseFloat(newPublicPrice);
  if (isNaN(parsedPrice) || parsedPrice < 0) {
    throw new Error('السعر الجديد غير صالح');
  }

  const medRes = await db.query(`
    SELECT id, trade_name_ar, trade_name_en, public_price, unit_price, pack_size, unit_name
    FROM public.outstock_medications
    WHERE id = $1
    LIMIT 1
  `, [medicationId]);

  if (medRes.rows.length === 0) {
    throw new Error('الدواء غير موجود في الكتالوج');
  }

  const med = medRes.rows[0];
  const oldPublic = parseFloat(med.public_price || 0);
  const oldUnit = parseFloat(med.unit_price || 0);
  const actualPackSize = Math.max(1, parseInt(packSize || med.pack_size || 1, 10));
  const newUnitPrice = parseFloat((parsedPrice / actualPackSize).toFixed(2));

  // تسجيل التدقيق الرقابي للأسعار
  const auditRes = await db.query(`
    INSERT INTO public.outstock_price_audit_logs (
      medication_id, trade_name, old_public_price, new_public_price,
      old_unit_price, new_unit_price, revision_source, decree_number,
      changed_by, created_at
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, CURRENT_TIMESTAMP)
    RETURNING id, created_at
  `, [
    med.id,
    `${med.trade_name_ar} (${med.trade_name_en})`,
    oldPublic,
    parsedPrice,
    oldUnit,
    newUnitPrice,
    reason,
    decreeNumber,
    changedBy
  ]);

  // تحديث السعر في قاعدة البيانات
  await db.query(`
    UPDATE public.outstock_medications
    SET
      public_price = $1,
      unit_price = $2,
      pack_size = $3,
      updated_at = CURRENT_TIMESTAMP
    WHERE id = $4
  `, [parsedPrice, newUnitPrice, actualPackSize, med.id]);

  return {
    success: true,
    medicationId: med.id,
    trade_name_ar: med.trade_name_ar,
    trade_name_en: med.trade_name_en,
    old_public_price: oldPublic,
    new_public_price: parsedPrice,
    old_unit_price: oldUnit,
    new_unit_price: newUnitPrice,
    audit_id: auditRes.rows[0]?.id,
    updated_at: auditRes.rows[0]?.created_at
  };
}

// ── 9. تحديث واستيراد جماعي للأصناف والأسعار من ملفات الإكسل (Bulk Medication Re-Pricer & Importer) ─
export async function bulkUpdateMedicationPrices(db, {
  items,
  source = 'استيراد وتحديث من ملف إكسل رسمي',
  decreeNumber = null,
  changedBy = 'إدارة المشتريات'
}) {
  if (!Array.isArray(items) || items.length === 0) {
    return { success: false, error: 'قائمة التحديث فارغة' };
  }

  let updatedCount = 0;
  let insertedCount = 0;
  let priceIncreasesCount = 0;
  let notFoundCount = 0;

  for (const item of items) {
    const rawPrice = item.newPublicPrice ?? item.public_price ?? item.price ?? item.sale_price ?? 0;
    const newPrice = parseFloat(rawPrice || 0);

    const barcode = (item.gtin_barcode || item.barcode) ? String(item.gtin_barcode || item.barcode).trim() : null;
    const tradeNameAr = (item.trade_name_ar || item.tradeNameAr || item.arabicName || item.nameAr || item.tradeName || item.name)
      ? String(item.trade_name_ar || item.tradeNameAr || item.arabicName || item.nameAr || item.tradeName || item.name).trim()
      : null;
    const tradeNameEn = (item.trade_name_en || item.tradeNameEn || item.nameEn)
      ? String(item.trade_name_en || item.tradeNameEn || item.nameEn).trim()
      : (tradeNameAr || '');
    const medId = item.id ? String(item.id).trim() : null;

    if (!tradeNameAr && !tradeNameEn && !barcode && !medId) {
      notFoundCount++;
      continue;
    }

    let matchSql = '';
    let matchParams = [];

    if (medId) {
      matchSql = 'WHERE id = $1';
      matchParams = [medId];
    } else if (barcode) {
      matchSql = 'WHERE gtin_barcode = $1';
      matchParams = [barcode];
    } else if (tradeNameAr && tradeNameEn && tradeNameEn !== tradeNameAr) {
      matchSql = 'WHERE LOWER(trade_name_en) = LOWER($1) OR trade_name_ar = $2';
      matchParams = [tradeNameEn, tradeNameAr];
    } else if (tradeNameAr) {
      matchSql = 'WHERE trade_name_ar = $1 OR LOWER(trade_name_en) = LOWER($1)';
      matchParams = [tradeNameAr];
    } else {
      matchSql = 'WHERE LOWER(trade_name_en) = LOWER($1)';
      matchParams = [tradeNameEn];
    }

    const checkRes = await db.query(`
      SELECT id, trade_name_ar, trade_name_en, public_price, unit_price, pack_size
      FROM public.outstock_medications
      ${matchSql}
      LIMIT 1
    `, matchParams);

    const packSize = (item.pack_size ?? item.packSize ?? item.parts ?? item.units_count) !== undefined
      ? Math.max(1, parseInt(item.pack_size || item.packSize || item.parts || item.units_count || 1, 10))
      : null;
    const newUnitPrice = newPrice > 0 ? parseFloat((newPrice / (packSize || 1)).toFixed(2)) : 0;
    const detailedName = String(item.detailed_name || item.detailedName || item.invoice_display_name || item.invoiceDisplayName || '').trim() || null;
    const supplierName = String(item.supplier_name || item.supplier || item.vendor || '').trim() || null;
    const hasDisc = (item.discount_percent ?? item.discount) !== undefined && (item.discount_percent ?? item.discount) !== '';
    const discountPercent = hasDisc ? parseFloat(item.discount_percent ?? item.discount ?? 0) : null;
    const hasExtraDisc = (item.extra_discount_percent ?? item.extra_discount) !== undefined && (item.extra_discount_percent ?? item.extra_discount) !== '';
    const extraDiscountPercent = hasExtraDisc ? parseFloat(item.extra_discount_percent ?? item.extra_discount ?? 0) : null;
    const applyVat = item.apply_vat !== undefined ? Boolean(item.apply_vat) : null;
    const department = (item.department || item.section) ? String(item.department || item.section).trim() : null;
    const category = (item.category || item.classification) ? String(item.category || item.classification).trim() : null;
    const isCostCalculated = item.is_cost_calculated !== undefined ? Boolean(item.is_cost_calculated) : null;
    const hasLastCost = (item.last_cost_price ?? item.lastCostPrice) !== undefined && (item.last_cost_price ?? item.lastCostPrice) !== '';
    const lastCostPrice = hasLastCost ? parseFloat(item.last_cost_price ?? item.lastCostPrice ?? 0) : null;
    const hasMaxSaleDisc = (item.max_sale_discount ?? item.maxSaleDiscount) !== undefined && (item.max_sale_discount ?? item.maxSaleDiscount) !== '';
    const maxSaleDiscount = hasMaxSaleDisc ? parseFloat(item.max_sale_discount ?? item.maxSaleDiscount ?? 0) : null;
    const hasCurStock = (item.current_stock ?? item.currentStock) !== undefined && (item.current_stock ?? item.currentStock) !== '';
    const currentStock = hasCurStock ? parseFloat(item.current_stock ?? item.currentStock ?? 0) : null;
    const hasAvgCost = (item.avg_cost_price ?? item.avgCostPrice) !== undefined && (item.avg_cost_price ?? item.avgCostPrice) !== '';
    const avgCostPrice = hasAvgCost ? parseFloat(item.avg_cost_price ?? item.avgCostPrice ?? 0) : (lastCostPrice !== null ? lastCostPrice : null);
    const hasMargin = (item.profit_margin_percent ?? item.profitMarginPercent) !== undefined && (item.profit_margin_percent ?? item.profitMarginPercent) !== '';
    const profitMarginPercent = hasMargin
      ? parseFloat(item.profit_margin_percent ?? item.profitMarginPercent ?? 0)
      : (lastCostPrice && lastCostPrice > 0 && newPrice > 0 ? parseFloat((((newPrice - lastCostPrice) / lastCostPrice) * 100).toFixed(1)) : null);
    const applyExpiryDate = item.apply_expiry_date !== undefined ? Boolean(item.apply_expiry_date) : null;
    const printStickers = item.print_stickers !== undefined ? Boolean(item.print_stickers) : null;
    const isImported = item.is_imported !== undefined ? Boolean(item.is_imported) : null;
    const dosageForm = String(item.dosage_form || item.dosageForm || 'أقراص').trim();
    const effPackSize = packSize || 1;
    const unitName = String(item.unit_name || item.unitName || (effPackSize > 1 ? 'شريط' : 'عبوة')).trim();
    const manufacturer = String(item.manufacturer || item.company || supplierName || '').trim();
    const isTableDrug = item.is_table_drug !== undefined || item.isTableDrug !== undefined ? Boolean(item.is_table_drug ?? item.isTableDrug) : null;
    const isRefrigerated = item.is_refrigerated !== undefined || item.isRefrigerated !== undefined ? Boolean(item.is_refrigerated ?? item.isRefrigerated) : null;
    const itemType = normalizeOutstockItemType(item.item_type || item.itemType, category || 'أدوية علاجية', department || 'أدوية');

    // إذا لم يكن الصنف موجوداً -> إضافته كصنف جديد كلياً
    if (checkRes.rows.length === 0) {
      const newId = medId || `eg-excel-${Date.now()}-${Math.floor(1000 + Math.random() * 9000)}`;
      const edaRegNo = item.eda_reg_no || `EDA-IMP-${Date.now().toString().slice(-6)}`;
      const normalized = normalizeDrugSearchText(
        `${tradeNameEn} ${tradeNameAr} ${detailedName || ''} ${category || ''} ${manufacturer} ${barcode || ''} ${dosageForm}`
      );

      await db.query(`
        INSERT INTO public.outstock_medications (
          id, eda_reg_no, trade_name_en, trade_name_ar, detailed_name, generic_name, dosage_form,
          strength, pack_size, unit_name, public_price, unit_price, supplier_name,
          discount_percent, extra_discount_percent, apply_vat, department, category,
          is_cost_calculated, last_cost_price, max_sale_discount, current_stock,
          avg_cost_price, profit_margin_percent, apply_expiry_date, print_stickers,
          is_imported, manufacturer, is_table_drug, is_refrigerated, gtin_barcode,
          item_type, market_status, search_normalized, invoice_display_name,
          updated_at, created_at
        ) VALUES (
          $1, $2, $3, $4, $5, $6, $7,
          $8, $9, $10, $11, $12, $13,
          $14, $15, $16, $17, $18,
          $19, $20, $21, $22,
          $23, $24, $25, $26,
          $27, $28, $29, $30, $31,
          $32, 'available', $33, $34,
          CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
        )
      `, [
        newId, edaRegNo, tradeNameEn || tradeNameAr, tradeNameAr || tradeNameEn, detailedName, item.generic_name || tradeNameAr, dosageForm,
        item.strength || '', effPackSize, unitName, newPrice, newUnitPrice, supplierName,
        discountPercent ?? 0, extraDiscountPercent ?? 0, applyVat ?? false, department || 'أدوية', category || 'أدوية علاجية',
        isCostCalculated ?? true, lastCostPrice ?? 0, maxSaleDiscount ?? 0, currentStock ?? 0,
        avgCostPrice ?? 0, profitMarginPercent ?? 0, applyExpiryDate ?? true, printStickers ?? true,
        isImported ?? false, manufacturer, isTableDrug ?? false, isRefrigerated ?? false, barcode,
        itemType, normalized, detailedName
      ]);

      insertedCount++;
      continue;
    }

    // إذا كان الصنف مسجلاً مسبقاً -> تحديث أسعاره وكافة بياناته مع الحفاظ على القيم غير المرسلة
    const existing = checkRes.rows[0];
    const oldPublic = parseFloat(existing.public_price || 0);
    const oldUnit = parseFloat(existing.unit_price || 0);
    const effectivePackForExisting = packSize || Math.max(1, parseInt(existing.pack_size || 1, 10));
    const effectiveNewUnit = newPrice > 0 ? parseFloat((newPrice / effectivePackForExisting).toFixed(2)) : 0;

    if (Math.abs(oldPublic - newPrice) > 0.05 && newPrice > 0) {
      priceIncreasesCount++;
      await db.query(`
        INSERT INTO public.outstock_price_audit_logs (
          medication_id, trade_name, old_public_price, new_public_price,
          old_unit_price, new_unit_price, revision_source, decree_number,
          changed_by, created_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, CURRENT_TIMESTAMP)
      `, [
        existing.id,
        `${existing.trade_name_ar} (${existing.trade_name_en})`,
        oldPublic,
        newPrice,
        oldUnit,
        effectiveNewUnit,
        source,
        decreeNumber,
        changedBy
      ]);
    }

    await db.query(`
      UPDATE public.outstock_medications
      SET
        public_price = CASE WHEN $1 > 0 THEN $1 ELSE public_price END,
        unit_price = CASE WHEN $1 > 0 THEN $2 ELSE unit_price END,
        pack_size = COALESCE($3, pack_size),
        detailed_name = COALESCE($4, detailed_name),
        supplier_name = COALESCE($5, supplier_name),
        discount_percent = COALESCE($6, discount_percent),
        extra_discount_percent = COALESCE($7, extra_discount_percent),
        apply_vat = COALESCE($8, apply_vat),
        department = COALESCE($9, department),
        category = COALESCE($10, category),
        is_cost_calculated = COALESCE($11, is_cost_calculated),
        last_cost_price = COALESCE($12, last_cost_price),
        max_sale_discount = COALESCE($13, max_sale_discount),
        current_stock = COALESCE($14, current_stock),
        avg_cost_price = COALESCE($15, avg_cost_price),
        profit_margin_percent = COALESCE($16, profit_margin_percent),
        apply_expiry_date = COALESCE($17, apply_expiry_date),
        print_stickers = COALESCE($18, print_stickers),
        is_imported = COALESCE($19, is_imported),
        gtin_barcode = COALESCE($20, gtin_barcode),
        updated_at = CURRENT_TIMESTAMP
      WHERE id = $21
    `, [
      newPrice, effectiveNewUnit, packSize,
      detailedName,
      supplierName,
      discountPercent,
      extraDiscountPercent,
      applyVat,
      department,
      category,
      isCostCalculated,
      lastCostPrice,
      maxSaleDiscount,
      currentStock,
      avgCostPrice,
      profitMarginPercent,
      applyExpiryDate,
      printStickers,
      isImported,
      barcode,
      existing.id
    ]);

    updatedCount++;
  }

  return {
    success: true,
    totalProcessed: items.length,
    updatedCount,
    insertedCount,
    priceIncreasesCount,
    notFoundCount
  };
}

// ── 9.6 دوال استنتاج وتدقيق العبوات والشرائط التلقائية (Packaging Deduction Engine) ─
function cleanNameForMatching(n) {
  return String(n || '')
    .toLowerCase()
    .replace(/\s*\((?:n\/a|cancelled|illegal import|imported)[^)]*\)/g, '')
    .replace(/[^a-z0-9]/g, '');
}

export function deducePackagingAndStrips(nameEn, nameAr, defaultUnits = 1, description = '') {
  const nEn = String(nameEn || '').toLowerCase();
  const nAr = String(nameAr || '');
  const text = (nEn + ' ' + nAr).toLowerCase();

  // 1. السوائل والمستحضرات الموضعية
  if (/\b(syrup|شراب)\b/i.test(text)) return { dosageForm: 'شراب فموي', unitName: 'زجاجة', packSize: 1 };
  if (/\b(susp|suspension|معلق)\b/i.test(text)) return { dosageForm: 'معلق للشرب', unitName: 'زجاجة', packSize: 1 };
  if (/\b(drop|drops|نقط|قطرة|قطره)\b/i.test(text)) return { dosageForm: 'نقط (قطرة)', unitName: 'زجاجة', packSize: 1 };
  if (/\b(cream|كريم)\b/i.test(text)) return { dosageForm: 'كريم موضعي', unitName: 'أنبوبة', packSize: 1 };
  if (/\b(oint|ointment|مرهم)\b/i.test(text)) return { dosageForm: 'مرهم موضعي', unitName: 'أنبوبة', packSize: 1 };
  if (/\b(gel|جل)\b/i.test(text)) return { dosageForm: 'جل موضعي', unitName: 'أنبوبة', packSize: 1 };
  if (/\b(spray|بخاخ|بخاخة)\b/i.test(text)) return { dosageForm: 'بخاخ موضعي', unitName: 'بخاخ', packSize: 1 };
  if (/\b(lotion|لوشن)\b/i.test(text)) return { dosageForm: 'لوشن موضعي', unitName: 'زجاجة', packSize: 1 };
  if (/\b(mouth\s*wash|مضمضة|غسول)\b/i.test(text)) return { dosageForm: 'غسول فم', unitName: 'زجاجة', packSize: 1 };
  if (/\b(shampoo|شامبو)\b/i.test(text)) return { dosageForm: 'شامبو', unitName: 'زجاجة', packSize: 1 };
  if (/\b(solution|محلول)\b/i.test(text) && !/tab|cap|amp|sachet/i.test(text)) return { dosageForm: 'محلول', unitName: 'زجاجة', packSize: 1 };

  // 2. الفيال (حقن فيال)
  if (/\b(vial|vials|فيال)\b/i.test(text)) {
    const m = text.match(/(\d+)\s*(vial|vials|فيال)/i);
    const count = m ? parseInt(m[1], 10) : (defaultUnits > 1 && defaultUnits <= 50 ? defaultUnits : 1);
    return { dosageForm: 'فيال حقن', unitName: 'فيال', packSize: Math.max(1, count) };
  }

  // 3. الأمبولات (حقن أمبولات)
  if (/\b(amp|amps|ampoule|ampoules|امبول|أمبول|أمبولات|امبولات)\b/i.test(text)) {
    const m = text.match(/(\d+)\s*(amp|amps|ampoule|ampoules|امبول|أمبول|أمبولات|امبولات)/i);
    let count = m ? parseInt(m[1], 10) : (defaultUnits > 1 && defaultUnits <= 50 ? defaultUnits : 1);
    return { dosageForm: 'أمبولات حقن', unitName: 'أمبول', packSize: Math.max(1, count) };
  }

  // 4. الفوار والأكياس
  if (/\b(sachet|sachets|efferv|فوار|أكياس|اكياس|كيس)\b/i.test(text) || /eff\.?\s*gr/i.test(text)) {
    const m = text.match(/(\d+)\s*(sachet|sachets|eff|كيس|أكياس|اكياس)/i);
    let count = m ? parseInt(m[1], 10) : (defaultUnits > 1 && defaultUnits <= 100 ? defaultUnits : 1);
    return { dosageForm: 'أكياس فوار', unitName: 'كيس فوار', packSize: Math.max(1, count) };
  }

  // 5. اللبوس (تحاميل)
  if (/\b(supp|supps|suppository|suppositories|لبوس|تحاميل|قمع)\b/i.test(text)) {
    const m = text.match(/(\d+)\s*(supp|supps|suppository|suppositories|لبوس|تحاميل)/i);
    const count = m ? parseInt(m[1], 10) : 5;
    const strips = count >= 10 ? Math.round(count / 5) : 1;
    return { dosageForm: 'لبوس (تحاميل)', unitName: 'شريط', packSize: strips };
  }

  // 6. عدد الشرائط المذكور صراحة
  const stripMatch = text.match(/(\d+)\s*(strip|strips|شريط|شرائط|اشرطة)/i);
  if (stripMatch) {
    const count = parseInt(stripMatch[1], 10);
    return { dosageForm: 'أقراص', unitName: 'شريط', packSize: Math.max(1, count) };
  }
  if (/شريطين|شريطان/.test(text)) {
    return { dosageForm: 'أقراص', unitName: 'شريط', packSize: 2 };
  }

  // 7. النمط المركب (XxY) أو X*Y
  const multMatch = text.match(/(\d+)\s*[*xX]\s*(\d+)\s*(tab|cap|قرص|كبسول)/i);
  if (multMatch) {
    const num1 = parseInt(multMatch[1], 10);
    const num2 = parseInt(multMatch[2], 10);
    const strips = Math.min(num1, num2) <= 10 && Math.max(num1, num2) >= 10 ? Math.min(num1, num2) : num1;
    return { dosageForm: 'أقراص', unitName: 'شريط', packSize: Math.max(1, strips) };
  }

  // 8. الأشكال الصلبة (أقراص وكبسولات ومضغ واستحلاب)
  const isCap = /\b(cap|caps|capsule|capsules|softgel|softgels|s\.g\.cap|veg\.cap|كبسول|كبسولة|كبسولات)\b/i.test(text);
  const isTab = /\b(tab|tabs|tablet|tablets|f\.?c\.?\s*tab|f\.?c\.?\s*tabs|lozenges|chew\.?\s*tab|قرص|أقراص|اقراص)\b/i.test(text);

  if (isCap || isTab) {
    const dosageForm = isCap ? 'كبسولات' : 'أقراص';
    const solidRegex = /(\d+)\s*(?:[a-z().-]+\s*)*(tabs?|tablets?|caps?|capsules?|lozenges|softgels?|أقراص|اقراص|قرص|كبسولات?|كبسول)\b/i;
    const tabMatch = text.match(solidRegex);
    if (tabMatch) {
      const total = parseInt(tabMatch[1], 10);
      let strips = 1;
      if (total >= 90 && total <= 100) strips = 10;
      else if (total === 84) strips = 6;
      else if (total === 60) strips = 6;
      else if (total === 56) strips = 4;
      else if (total === 50) strips = 5;
      else if (total === 48) strips = 4;
      else if (total === 42) strips = 3;
      else if (total === 40) strips = 4;
      else if (total === 36) strips = 3;
      else if (total === 30) strips = 3;
      else if (total === 28) strips = 2;
      else if (total === 24) strips = 2;
      else if (total === 21) strips = 3;
      else if (total === 20) strips = 2;
      else if (total === 16) strips = 2;
      else if (total === 15) strips = 1;
      else if (total === 14) strips = 2;
      else if (total === 12) strips = 2;
      else if (total === 10) strips = 1;
      else if (total <= 8) strips = 1;
      else {
        if (total % 10 === 0 && total <= 100) strips = total / 10;
        else if (defaultUnits && defaultUnits > 0 && defaultUnits <= 10) strips = defaultUnits;
        else strips = 1;
      }
      return { dosageForm, unitName: 'شريط', packSize: Math.max(1, strips) };
    }

    let strips = 1;
    if (defaultUnits && defaultUnits > 1 && defaultUnits <= 10) strips = defaultUnits;
    return { dosageForm, unitName: 'شريط', packSize: strips };
  }

  let packSize = 1;
  if (defaultUnits && defaultUnits > 1 && defaultUnits <= 10) packSize = defaultUnits;
  return {
    dosageForm: description || 'مستحضر دوائي',
    unitName: packSize > 1 ? 'شريط' : 'عبوة',
    packSize
  };
}

// ── 10. المزامنة السحابية الدورية مع أحدث البيانات (High-Performance In-Memory Cloud Sync) ──────────
export async function syncCatalogFromCloud(db, onProgress = null) {
  const startTime = Date.now();
  try {
    const cloudUrl = 'https://raw.githubusercontent.com/karem505/egyptian-drug-database/main/data/egyptian-drugs.json';
    console.log('🌐 [Cloud Sync] بدء جلب أحدث تحديثات الأدوية المصرية الحية:', cloudUrl);

    if (onProgress) onProgress({ stage: 'fetching', message: 'جاري تحميل ملف أدوية هيئة الدواء المصرية من السحابة...' });

    const response = await fetch(cloudUrl, {
      headers: { 'User-Agent': 'Pharma-HR-System-LiveSync/3.0' }
    });

    if (!response.ok) {
      throw new Error(`فشل الاتصال بالسحابة: كود الاستجابة ${response.status}`);
    }

    const drugs = await response.json();
    console.log(`📦 [Cloud Sync] تم تحميل ${drugs.length} صنف سحابي. جاري تجهيز خرائط البحث السريعة في الذاكرة (In-Memory Maps)...`);

    if (onProgress) onProgress({ stage: 'indexing', message: 'جاري تحميل الكتالوج المحلي في الذاكرة السريعة لمطابقة الأسعار...' });

    // 1. تحميل كافة الأدوية النشطة الحالية باستعلام وحيد فائق السرعة
    const exRes = await db.query(`
      SELECT id, LOWER(trade_name_en) as norm_en, public_price, unit_price, pack_size, trade_name_ar, unit_name 
      FROM public.outstock_medications
      WHERE trade_name_en NOT ILIKE '%CANCELLED%'
    `);

    // بناء خرائط بحث O(1) في الذاكرة
    const idMap = new Map();
    const nameMap = new Map();

    for (const row of exRes.rows) {
      idMap.set(row.id, row);
      if (row.norm_en) {
        nameMap.set(row.norm_en.trim(), row);
      }
    }

    console.log(`⚡ [Cloud Sync] تم فهرسة ${idMap.size} صنف محلي في الذاكرة. جاري فحص ومقارنة ${drugs.length} صنف سحابي...`);
    if (onProgress) onProgress({ stage: 'comparing', message: 'جاري فحص ومقارنة فروق الأسعار لكافة الأصناف...' });

    const itemsToUpdate = [];
    const auditLogsToInsert = [];
    let checkedCount = 0;

    for (const d of drugs) {
      const nameEn = String(d.commercial_name_en || d.trade_name_en || '').trim();
      const nameAr = String(d.commercial_name_ar || d.trade_name_ar || nameEn).trim();
      const cleanPrice = parseFloat(String(d.price_egp || d.price || '0').replace(/[^0-9.]/g, '')) || 0;

      // حظر الأصناف الملغاة والصفرية
      if (!nameEn || cleanPrice <= 0) continue;
      const upperName = nameEn.toUpperCase();
      if (upperName.includes('CANCELLED') || upperName.includes('CANCELED')) continue;

      checkedCount++;
      const lowerName = nameEn.toLowerCase();
      const customId = `eg-k-${d.id}`;

      // بحث O(1) فوري بالمعرف أو الاسم
      const ex = idMap.get(customId) || nameMap.get(lowerName);
      if (!ex) continue;

      const oldPrice = parseFloat(ex.public_price || 0);
      if (Math.abs(oldPrice - cleanPrice) > 0.5) {
        const { dosageForm, unitName, packSize } = deducePackagingAndStrips(nameEn, nameAr, 1, d.drug_class || '');
        const unitPrice = parseFloat((cleanPrice / packSize).toFixed(2));

        auditLogsToInsert.push({
          medication_id: ex.id,
          trade_name: ex.trade_name_ar || nameAr,
          old_public_price: oldPrice,
          new_public_price: cleanPrice,
          old_unit_price: parseFloat(ex.unit_price || 0),
          new_unit_price: unitPrice,
          revision_source: 'تحديث دوري سحابي - هيئة الدواء المصرية',
          decree_number: 'EDA-SYNC-' + new Date().toISOString().slice(0, 10),
          changed_by: 'مزامنة سحابية تلقائية فائقة السرعة'
        });

        itemsToUpdate.push({
          id: ex.id,
          public_price: cleanPrice,
          unit_price: unitPrice,
          pack_size: packSize,
          unit_name: unitName
        });

        // تحديث العنصر في الذاكرة أيضاً حتى لا يتكرر
        ex.public_price = cleanPrice;
        ex.unit_price = unitPrice;
      }
    }

    console.log(`📝 [Cloud Sync] اكتملت المقارنة: تم اكتشاف ${itemsToUpdate.length} تعديل سعري. جاري حفظ السجلات وتحديث الأسعار دفعة واحدة...`);
    if (onProgress) onProgress({ stage: 'saving', message: `جاري حفظ وتعميم ${itemsToUpdate.length} تعديل سعري جديد في قاعدة البيانات...` });

    // 2. إدراج سجلات التدقيق دفعياً (Batch Insert in chunks of 100)
    if (auditLogsToInsert.length > 0) {
      for (let i = 0; i < auditLogsToInsert.length; i += 100) {
        const chunk = auditLogsToInsert.slice(i, i + 100);
        const valuePlaceholders = [];
        const params = [];
        let pIdx = 1;

        for (const log of chunk) {
          valuePlaceholders.push(`($${pIdx}, $${pIdx + 1}, $${pIdx + 2}, $${pIdx + 3}, $${pIdx + 4}, $${pIdx + 5}, $${pIdx + 6}, $${pIdx + 7}, $${pIdx + 8}, CURRENT_TIMESTAMP)`);
          params.push(
            log.medication_id, log.trade_name, log.old_public_price, log.new_public_price,
            log.old_unit_price, log.new_unit_price, log.revision_source, log.decree_number,
            log.changed_by
          );
          pIdx += 9;
        }

        await db.query(`
          INSERT INTO public.outstock_price_audit_logs (
            medication_id, trade_name, old_public_price, new_public_price,
            old_unit_price, new_unit_price, revision_source, decree_number,
            changed_by, created_at
          ) VALUES ${valuePlaceholders.join(', ')}
        `, params);
      }
    }

    // 3. تحديث أسعار الأدوية دفعياً (Batch Update in chunks of 100)
    if (itemsToUpdate.length > 0) {
      for (let i = 0; i < itemsToUpdate.length; i += 100) {
        const chunk = itemsToUpdate.slice(i, i + 100);
        const valuePlaceholders = [];
        const params = [];
        let pIdx = 1;

        for (const item of chunk) {
          valuePlaceholders.push(`($${pIdx}::text, $${pIdx + 1}::numeric, $${pIdx + 2}::numeric, $${pIdx + 3}::int, $${pIdx + 4}::text)`);
          params.push(item.id, item.public_price, item.unit_price, item.pack_size, item.unit_name);
          pIdx += 5;
        }

        await db.query(`
          UPDATE public.outstock_medications AS m
          SET public_price = v.public_price,
              unit_price = v.unit_price,
              pack_size = v.pack_size,
              unit_name = v.unit_name,
              updated_at = CURRENT_TIMESTAMP
          FROM (VALUES ${valuePlaceholders.join(', ')}) AS v(id, public_price, unit_price, pack_size, unit_name)
          WHERE m.id = v.id
        `, params);
      }
    }

    // 4. حفظ توقيت آخر مزامنة ناجحة
    await db.query(`
      INSERT INTO public.app_settings (key_name, value_data, updated_at)
      VALUES ('medications_last_cloud_sync', to_jsonb($1::text), CURRENT_TIMESTAMP)
      ON CONFLICT (key_name) DO UPDATE 
      SET value_data = EXCLUDED.value_data, updated_at = CURRENT_TIMESTAMP
    `, [new Date().toISOString()]);

    const durationMs = Date.now() - startTime;
    console.log(`✅ [Cloud Sync Done] تم الانتهاء بنجاح في ${(durationMs / 1000).toFixed(2)} ثانية! فحص ${checkedCount} صنف، وتحديث ${itemsToUpdate.length} تغير سعري.`);

    return {
      success: true,
      totalChecked: checkedCount,
      priceChanges: itemsToUpdate.length,
      durationMs,
      timestamp: new Date().toISOString()
    };
  } catch (err) {
    console.error('❌ [Cloud Sync Error]:', err.message);
    return { success: false, error: err.message, durationMs: Date.now() - startTime };
  }
}

// ── 10.5 البحث الفوري بالباركود الدولي (Barcode GTIN Search) ────────────────────
export async function searchEdaMedicationsByBarcode(db, barcode) {
  const clean = String(barcode || '').trim();
  if (!clean) return null;
  const res = await db.query(
    `SELECT * FROM public.outstock_medications WHERE gtin_barcode = $1 OR eda_reg_no = $1 LIMIT 1`,
    [clean]
  );
  if (res.rows.length === 0) return null;
  const r = res.rows[0];
  return {
    ...r,
    public_price: parseFloat(r.public_price || 0),
    unit_price: parseFloat(r.unit_price || 0),
    pack_size: parseInt(r.pack_size || 1, 10),
    displayName: `${r.trade_name_ar} (${r.trade_name_en})`
  };
}

// ── 10.6 حالة المزامنة اللحظية الشاملة (Sync Status & Metadata) ─────────────────
export async function getMedicationsSyncStatus(db) {
  try {
    const countRes = await db.query('SELECT COUNT(*) as total FROM public.outstock_medications');
    const logsRes = await db.query('SELECT COUNT(*) as total_logs, MAX(created_at) as last_log_date FROM public.outstock_price_audit_logs');
    
    let lastCloudSync = null;
    try {
      const lastSyncSetting = await db.query('SELECT value_data FROM public.app_settings WHERE key_name = $1 LIMIT 1', ['medications_last_cloud_sync']);
      if (lastSyncSetting.rows.length > 0) {
        lastCloudSync = lastSyncSetting.rows[0].value_data;
      }
    } catch (_) {}
    
    return {
      success: true,
      totalMedications: parseInt(countRes.rows[0]?.total || 0, 10),
      totalPriceRevisions: parseInt(logsRes.rows[0]?.total_logs || 0, 10),
      lastPriceRevisionDate: logsRes.rows[0]?.last_log_date || null,
      lastCloudSync: lastCloudSync || logsRes.rows[0]?.last_log_date || new Date().toISOString(),
      cronInterval: 'Every 24 hours (Automated at 03:00 AM)',
      provider: 'Egyptian Drug Authority & Drug Eye Open Feed 2026'
    };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

// ── 11. استرجاع سجل تدقيق وتاريخ تغيرات الأسعار (Price Audit History) ───────────
export async function getPriceAuditLogs(db, { limit = 50, page = 1, search = '' } = {}) {
  const parsedLimit = Math.min(100, Math.max(1, parseInt(limit || 50, 10)));
  const parsedPage = Math.max(1, parseInt(page || 1, 10));
  const offset = (parsedPage - 1) * parsedLimit;

  let whereClause = '';
  let params = [];

  if (search && String(search).trim().length > 0) {
    whereClause = 'WHERE trade_name ILIKE $1 OR revision_source ILIKE $1 OR changed_by ILIKE $1';
    params.push(`%${String(search).trim()}%`);
  }

  const countSql = `SELECT COUNT(*) as total FROM public.outstock_price_audit_logs ${whereClause}`;
  const countRes = await db.query(countSql, params);
  const total = parseInt(countRes.rows[0]?.total || 0, 10);

  const queryParams = [...params, parsedLimit, offset];
  const limitParamIdx = params.length + 1;
  const offsetParamIdx = params.length + 2;

  const dataSql = `
    SELECT
      id, medication_id, trade_name, old_public_price, new_public_price,
      old_unit_price, new_unit_price, revision_source, decree_number,
      changed_by, created_at
    FROM public.outstock_price_audit_logs
    ${whereClause}
    ORDER BY created_at DESC
    LIMIT $${limitParamIdx} OFFSET $${offsetParamIdx}
  `;

  const dataRes = await db.query(dataSql, queryParams);

  return {
    success: true,
    total,
    page: parsedPage,
    limit: parsedLimit,
    totalPages: Math.ceil(total / parsedLimit),
    logs: dataRes.rows.map(r => ({
      ...r,
      old_public_price: parseFloat(r.old_public_price || 0),
      new_public_price: parseFloat(r.new_public_price || 0),
      old_unit_price: parseFloat(r.old_unit_price || 0),
      new_unit_price: parseFloat(r.new_unit_price || 0),
      price_diff: parseFloat((parseFloat(r.new_public_price || 0) - parseFloat(r.old_public_price || 0)).toFixed(2))
    }))
  };
}

// ── 12. إضافة دواء جديد بالكامل إلى قاعدة البيانات (Add New Medication) ────────
export async function addNewMedication(db, medData, userRole = 'branch', username = 'الصيدلي') {
  const nameEn = String(medData.trade_name_en || medData.tradeNameEn || medData.tradeName || medData.nameEn || '').trim();
  const nameAr = String(medData.trade_name_ar || medData.tradeNameAr || medData.arabicName || medData.nameAr || medData.name || nameEn).trim();
  const finalNameEn = nameEn || nameAr;

  if (!nameEn && !nameAr) {
    throw new Error('مطلوب تحديد اسم الدواء (بالعربية أو الإنجليزية)');
  }

  const publicPrice = parseFloat(medData.public_price ?? medData.publicPrice ?? medData.price ?? medData.sale_price ?? 0);
  if (isNaN(publicPrice) || publicPrice < 0) {
    throw new Error('يرجى إدخال سعر بيع رسمي صالح');
  }

  const packSize = Math.max(1, parseInt(medData.pack_size ?? medData.packSize ?? medData.parts ?? medData.units_count ?? 1, 10));
  const unitPrice = parseFloat((publicPrice / packSize).toFixed(2));
  const unitName = String(medData.unit_name || medData.unitName || (packSize > 1 ? 'شريط' : 'عبوة')).trim();
  const genericName = String(medData.generic_name || medData.genericName || 'مستحضر دوائي').trim();
  const dosageForm = String(medData.dosage_form || medData.dosageForm || 'أقراص').trim();
  const manufacturer = String(medData.manufacturer || medData.company || medData.supplier || 'شركة معتمدة').trim();
  const category = String(medData.category || medData.classification || medData.description || 'أدوية علاجية').trim();
  const barcode = String(medData.gtin_barcode || medData.barcode || '').trim() || null;
  const isTableDrug = Boolean(medData.is_table_drug ?? medData.isTableDrug ?? false);
  const isRefrigerated = Boolean(medData.is_refrigerated ?? medData.isRefrigerated ?? false);

  // منع تكرار الصنف: فحص الباركود أو تطابق الاسم الإنجليزي/العربي والشكل الصيدلي
  if (barcode) {
    const checkBarcode = await db.query('SELECT id, trade_name_ar, trade_name_en FROM public.outstock_medications WHERE gtin_barcode = $1 LIMIT 1', [barcode]);
    if (checkBarcode.rows.length > 0) {
      const existing = checkBarcode.rows[0];
      throw new Error(`الصنف مسجل بالفعل بنفس الباركود: "${existing.trade_name_ar} (${existing.trade_name_en})"`);
    }
  }

  if (nameAr && dosageForm) {
    const checkName = await db.query(
      `SELECT id, trade_name_ar, trade_name_en FROM public.outstock_medications 
       WHERE (LOWER(trade_name_ar) = LOWER($1) OR (trade_name_en IS NOT NULL AND trade_name_en <> '' AND LOWER(trade_name_en) = LOWER($2))) 
         AND dosage_form = $3 LIMIT 1`,
      [nameAr, finalNameEn, dosageForm]
    );
    if (checkName.rows.length > 0) {
      throw new Error(`الصنف مسجل بالفعل بهذا الاسم والشكل الصيدلي: "${checkName.rows[0].trade_name_ar}"`);
    }
  }

  const detailedName = String(medData.detailed_name || medData.detailedName || medData.invoice_display_name || medData.invoiceDisplayName || '').trim() || null;
  const supplierName = String(medData.supplier_name || medData.supplier || medData.vendor || '').trim() || null;
  const discountPercent = parseFloat(medData.discount_percent ?? medData.discount ?? 0) || 0;
  const extraDiscountPercent = parseFloat(medData.extra_discount_percent ?? medData.extra_discount ?? 0) || 0;
  const applyVat = Boolean(medData.apply_vat);
  const department = String(medData.department || medData.section || (category.includes('تجميل') ? 'مستحضرات تجميل' : 'أدوية')).trim();
  const isCostCalculated = medData.is_cost_calculated !== undefined ? Boolean(medData.is_cost_calculated) : true;
  const lastCostPrice = parseFloat(medData.last_cost_price ?? medData.lastCostPrice ?? medData.costPrice ?? 0) || 0;
  const maxSaleDiscount = parseFloat(medData.max_sale_discount ?? medData.maxSaleDiscount ?? 0) || 0;
  const currentStock = parseFloat(medData.current_stock ?? medData.currentStock ?? 0) || 0;
  const avgCostPrice = parseFloat(medData.avg_cost_price ?? medData.avgCostPrice ?? (lastCostPrice || 0)) || 0;
  const profitMarginPercent = parseFloat(medData.profit_margin_percent ?? medData.profitMarginPercent ?? (lastCostPrice > 0 ? (((publicPrice - lastCostPrice) / lastCostPrice) * 100).toFixed(1) : 0)) || 0;
  const applyExpiryDate = medData.apply_expiry_date !== undefined ? Boolean(medData.apply_expiry_date) : true;
  const printStickers = medData.print_stickers !== undefined ? Boolean(medData.print_stickers) : true;
  const isImported = Boolean(medData.is_imported);

  const activeIngredientsList = Array.isArray(medData.active_ingredients_list)
    ? medData.active_ingredients_list
    : (Array.isArray(medData.activeIngredients) ? medData.activeIngredients : null);

  const newId = `eg-add-${Date.now()}-${Math.floor(100 + Math.random() * 900)}`;
  const edaRegNo = medData.eda_reg_no || `EDA-ADD-${Date.now().toString().slice(-6)}`;

  const normalized = normalizeDrugSearchText(
    `${finalNameEn} ${nameAr} ${genericName} ${detailedName || ''} ${manufacturer} ${barcode || ''} ${dosageForm}`
  );

  const itemType = normalizeOutstockItemType(medData.item_type || medData.itemType, category, department);
  const imageUrl = medData.image_url || medData.imageUrl || null;
  const brand = medData.brand || null;
  const targetSkinType = medData.target_skin_type || medData.skinType || null;
  const usageInstructions = medData.usage_instructions || medData.instructions || null;
  const estimatedCostPrice = lastCostPrice || (medData.estimated_cost_price !== undefined ? parseFloat(medData.estimated_cost_price || 0) : null);
  const supplyCategory = medData.supply_category || medData.supplyCategory || null;
  const sizeGauge = medData.size_gauge || medData.sizeGauge || null;
  const isSterile = Boolean(medData.is_sterile ?? medData.isSterile ?? false);
  const warrantyPeriod = medData.warranty_period || medData.warrantyPeriod || null;
  const paperCategory = medData.paper_category || medData.paperCategory || null;
  const dimensionsSize = medData.dimensions_size || medData.dimensionsSize || null;
  const materialWeight = medData.material_weight || medData.materialWeight || null;
  const sheetsPerPack = medData.sheets_per_pack || medData.sheetsPerPack || null;

  await db.query(`
    INSERT INTO public.outstock_medications (
      id, eda_reg_no, trade_name_en, trade_name_ar, detailed_name, generic_name, dosage_form,
      strength, pack_size, unit_name, public_price, unit_price, supplier_name,
      discount_percent, extra_discount_percent, apply_vat, department, category,
      is_cost_calculated, last_cost_price, max_sale_discount, current_stock,
      avg_cost_price, profit_margin_percent, apply_expiry_date, print_stickers,
      is_imported, manufacturer, item_type, is_table_drug, is_refrigerated, gtin_barcode,
      market_status, search_normalized, invoice_display_name, active_ingredients_list,
      image_url, brand, target_skin_type, usage_instructions, estimated_cost_price,
      supply_category, size_gauge, is_sterile, warranty_period,
      paper_category, dimensions_size, material_weight, sheets_per_pack,
      updated_at, created_at
    ) VALUES (
      $1, $2, $3, $4, $5, $6, $7,
      $8, $9, $10, $11, $12, $13,
      $14, $15, $16, $17, $18,
      $19, $20, $21, $22,
      $23, $24, $25, $26,
      $27, $28, $29, $30, $31, $32,
      'available', $33, $34, $35,
      $36, $37, $38, $39, $40,
      $41, $42, $43, $44,
      $45, $46, $47, $48,
      CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
    )
  `, [
    newId, edaRegNo, finalNameEn, nameAr, detailedName, genericName, dosageForm,
    medData.strength || '', packSize, unitName, publicPrice, unitPrice, supplierName,
    discountPercent, extraDiscountPercent, applyVat, department, category,
    isCostCalculated, lastCostPrice, maxSaleDiscount, currentStock,
    avgCostPrice, profitMarginPercent, applyExpiryDate, printStickers,
    isImported, manufacturer, itemType, isTableDrug, isRefrigerated, barcode,
    normalized, detailedName, activeIngredientsList ? JSON.stringify(activeIngredientsList) : null,
    imageUrl, brand, targetSkinType, usageInstructions, estimatedCostPrice,
    supplyCategory, sizeGauge, isSterile, warrantyPeriod,
    paperCategory, dimensionsSize, materialWeight, sheetsPerPack
  ]);

  // توثيق إضافة الصنف في سجل الرقابة
  await db.query(`
    INSERT INTO public.outstock_price_audit_logs (
      medication_id, trade_name, old_public_price, new_public_price,
      old_unit_price, new_unit_price, revision_source, decree_number, changed_by, created_at
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, CURRENT_TIMESTAMP)
  `, [
    newId, `${nameAr} (${finalNameEn})`, 0.00, publicPrice, 0.00, unitPrice,
    `إضافة دواء جديد بواسطة (${userRole === 'owner' ? 'المالك' : userRole === 'procurement_manager' ? 'مدير المشتريات' : 'صيدلي الفرع'})`,
    'NEW-REG', username
  ]);

  return {
    success: true,
    medication: {
      id: newId,
      eda_reg_no: edaRegNo,
      trade_name_en: finalNameEn,
      trade_name_ar: nameAr,
      detailed_name: detailedName,
      generic_name: genericName,
      dosage_form: dosageForm,
      pack_size: packSize,
      unit_name: unitName,
      public_price: publicPrice,
      unit_price: unitPrice,
      supplier_name: supplierName,
      discount_percent: discountPercent,
      extra_discount_percent: extraDiscountPercent,
      apply_vat: applyVat,
      department,
      category,
      is_cost_calculated: isCostCalculated,
      last_cost_price: lastCostPrice,
      max_sale_discount: maxSaleDiscount,
      current_stock: currentStock,
      avg_cost_price: avgCostPrice,
      profit_margin_percent: profitMarginPercent,
      apply_expiry_date: applyExpiryDate,
      print_stickers: printStickers,
      is_imported: isImported,
      manufacturer,
      item_type: itemType,
      image_url: imageUrl,
      brand,
      target_skin_type: targetSkinType,
      usage_instructions: usageInstructions,
      estimated_cost_price: estimatedCostPrice,
      supply_category: supplyCategory,
      size_gauge: sizeGauge,
      is_sterile: isSterile,
      warranty_period: warrantyPeriod,
      paper_category: paperCategory,
      dimensions_size: dimensionsSize,
      material_weight: materialWeight,
      sheets_per_pack: sheetsPerPack,
      is_table_drug: isTableDrug,
      is_refrigerated: isRefrigerated,
      gtin_barcode: barcode,
      invoice_display_name: detailedName,
      active_ingredients_list: activeIngredientsList || [],
      displayName: `${nameAr} (${finalNameEn})`
    }
  };
}

// ── 13. تعديل بيانات الصنف أو السعر مع ضوابط الفرع والمالك (Update Medication) ─
export async function updateMedicationDetails(db, medId, updateData, userRole = 'branch', username = 'المستخدم') {
  if (!medId) {
    throw new Error('معرف الدواء مطلوب');
  }

  const existingRes = await db.query(
    'SELECT * FROM public.outstock_medications WHERE id = $1 LIMIT 1',
    [medId]
  );
  if (existingRes.rows.length === 0) {
    throw new Error('الدواء غير موجود في الكتالوج');
  }

  const current = existingRes.rows[0];
  const oldPublic = parseFloat(current.public_price || 0);
  const oldUnit = parseFloat(current.unit_price || 0);

  const isManagerOrOwner = ['owner', 'procurement_manager', 'procurement', 'cosmetics_officer', 'admin'].includes(userRole) ||
    Boolean(updateData.can_edit_items || updateData.canEditItems);

  // 🛡️ الضابط الحاسم للصيدلي بالفرع (بدون صلاحيات مدير):
  // "لا يمكنه التعديل على أي صنف مع إمكانية تعديل السعر فقط إلى سعر أعلى وليس أقل"
  if (userRole === 'branch' && !isManagerOrOwner) {
    const rawNewPrice = updateData.public_price ?? updateData.newPublicPrice ?? updateData.publicPrice;
    if (rawNewPrice === undefined || rawNewPrice === null) {
      throw new Error('الصيدلي بالفرع مصرح له فقط بتعديل السعر الرسمي عند وصول تشغيلة جديدة بسعر أعلى.');
    }

    const newPublic = parseFloat(rawNewPrice);
    if (isNaN(newPublic) || newPublic <= 0) {
      throw new Error('يرجى إدخال سعر صالح');
    }

    // شرط التحقق الصارم: السعر يجب أن يكون أعلى قطعاً وليس أقل أو مساوي
    if (newPublic <= oldPublic) {
      throw new Error(`عفواً، لا يمكن خفض السعر الرسمي أو إبقاؤه كما هو من شاشة الفرع (السعر الحالي: ${oldPublic} ج.م). مسموح فقط برفع السعر إلى سعر أعلى لمواكبة منشورات التسعير الجبري الجديدة.`);
    }

    const packSize = Math.max(1, parseInt(updateData.pack_size || current.pack_size || 1, 10));
    const newUnitPrice = parseFloat((newPublic / packSize).toFixed(2));

    await db.query(`
      UPDATE public.outstock_medications
      SET public_price = $1, unit_price = $2, pack_size = $3, updated_at = CURRENT_TIMESTAMP
      WHERE id = $4
    `, [newPublic, newUnitPrice, packSize, medId]);

    // توثيق التعديل في سجل الرقابة
    await db.query(`
      INSERT INTO public.outstock_price_audit_logs (
        medication_id, trade_name, old_public_price, new_public_price,
        old_unit_price, new_unit_price, revision_source, decree_number, changed_by, created_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, CURRENT_TIMESTAMP)
    `, [
      medId, `${current.trade_name_ar} (${current.trade_name_en})`,
      oldPublic, newPublic, oldUnit, newUnitPrice,
      updateData.reason || 'تحريك سعر رسمي من الفرع (سعر أعلى)',
      updateData.decreeNumber || null,
      username
    ]);

    return {
      success: true,
      message: `تم رفع وتعميم السعر بنجاح من ${oldPublic} ج.م إلى ${newPublic} ج.م`,
      medicationId: medId,
      old_public_price: oldPublic,
      new_public_price: newPublic,
      new_unit_price: newUnitPrice
    };
  }

  // 👑 صلاحيات المالك / المشرف العام / مدير المشتريات / مسؤول مخول: تعديل كامل الحقول وتعديل السعر بحرية
  const newNameEn = String(updateData.trade_name_en || current.trade_name_en).trim();
  const newNameAr = String(updateData.trade_name_ar || current.trade_name_ar).trim();
  const newPublic = updateData.public_price !== undefined ? parseFloat(updateData.public_price) : oldPublic;
  const newPackSize = Math.max(1, parseInt(updateData.pack_size || current.pack_size || 1, 10));
  const newUnitPrice = parseFloat((newPublic / newPackSize).toFixed(2));
  const newGeneric = String(updateData.generic_name || current.generic_name).trim();
  const newDosage = String(updateData.dosage_form || current.dosage_form).trim();
  const newUnitName = String(updateData.unit_name || current.unit_name).trim();
  const newManufacturer = String(updateData.manufacturer || current.manufacturer || '').trim();
  const newCategory = String(updateData.category || current.category || '').trim();
  const newBarcode = updateData.gtin_barcode !== undefined ? (String(updateData.gtin_barcode).trim() || null) : current.gtin_barcode;
  const isTableDrug = updateData.is_table_drug !== undefined ? Boolean(updateData.is_table_drug) : current.is_table_drug;
  const isRefrigerated = updateData.is_refrigerated !== undefined ? Boolean(updateData.is_refrigerated) : current.is_refrigerated;
  const invoiceDisplayName = updateData.invoice_display_name !== undefined
    ? (String(updateData.invoice_display_name).trim() || null)
    : current.invoice_display_name;
  const activeIngredientsList = updateData.active_ingredients_list !== undefined
    ? updateData.active_ingredients_list
    : current.active_ingredients_list;

  const itemType = normalizeOutstockItemType(updateData.item_type || updateData.itemType || current.item_type || 'medication', newCategory, updateData.department || current.department);
  const imageUrl = updateData.image_url !== undefined ? updateData.image_url : (updateData.imageUrl !== undefined ? updateData.imageUrl : current.image_url);
  const brand = updateData.brand !== undefined ? updateData.brand : current.brand;
  const targetSkinType = updateData.target_skin_type !== undefined ? updateData.target_skin_type : current.target_skin_type;
  const usageInstructions = updateData.usage_instructions !== undefined ? updateData.usage_instructions : current.usage_instructions;
  const estimatedCostPrice = updateData.estimated_cost_price !== undefined ? parseFloat(updateData.estimated_cost_price || 0) : current.estimated_cost_price;
  const supplyCategory = updateData.supply_category !== undefined ? updateData.supply_category : current.supply_category;
  const sizeGauge = updateData.size_gauge !== undefined ? updateData.size_gauge : current.size_gauge;
  const isSterile = updateData.is_sterile !== undefined ? Boolean(updateData.is_sterile) : Boolean(current.is_sterile);
  const warrantyPeriod = updateData.warranty_period !== undefined ? updateData.warranty_period : current.warranty_period;
  const paperCategory = updateData.paper_category !== undefined ? updateData.paper_category : current.paper_category;
  const dimensionsSize = updateData.dimensions_size !== undefined ? updateData.dimensions_size : current.dimensions_size;
  const materialWeight = updateData.material_weight !== undefined ? updateData.material_weight : current.material_weight;
  const sheetsPerPack = updateData.sheets_per_pack !== undefined ? updateData.sheets_per_pack : current.sheets_per_pack;

  const normalized = normalizeDrugSearchText(
    `${newNameEn} ${newNameAr} ${newGeneric} ${invoiceDisplayName || ''} ${newManufacturer} ${newBarcode || ''} ${newDosage} ${brand || ''} ${sizeGauge || ''} ${dimensionsSize || ''}`
  );

  await db.query(`
    UPDATE public.outstock_medications
    SET
      trade_name_en = $1, trade_name_ar = $2, generic_name = $3, dosage_form = $4,
      pack_size = $5, unit_name = $6, public_price = $7, unit_price = $8,
      manufacturer = $9, category = $10, is_table_drug = $11, is_refrigerated = $12,
      gtin_barcode = $13, search_normalized = $14, invoice_display_name = $15,
      active_ingredients_list = $16, item_type = $17, image_url = $18, brand = $19,
      target_skin_type = $20, usage_instructions = $21, estimated_cost_price = $22,
      supply_category = $23, size_gauge = $24, is_sterile = $25, warranty_period = $26,
      paper_category = $27, dimensions_size = $28, material_weight = $29, sheets_per_pack = $30,
      updated_at = CURRENT_TIMESTAMP
    WHERE id = $31
  `, [
    newNameEn, newNameAr, newGeneric, newDosage, newPackSize, newUnitName,
    newPublic, newUnitPrice, newManufacturer, newCategory, isTableDrug, isRefrigerated,
    newBarcode, normalized, invoiceDisplayName,
    activeIngredientsList ? JSON.stringify(activeIngredientsList) : null,
    itemType, imageUrl, brand, targetSkinType, usageInstructions, estimatedCostPrice,
    supplyCategory, sizeGauge, isSterile, warrantyPeriod,
    paperCategory, dimensionsSize, materialWeight, sheetsPerPack,
    medId
  ]);

  if (Math.abs(oldPublic - newPublic) > 0.05) {
    await db.query(`
      INSERT INTO public.outstock_price_audit_logs (
        medication_id, trade_name, old_public_price, new_public_price,
        old_unit_price, new_unit_price, revision_source, decree_number, changed_by, created_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, CURRENT_TIMESTAMP)
    `, [
      medId, `${newNameAr} (${newNameEn})`, oldPublic, newPublic, oldUnit, newUnitPrice,
      updateData.reason || 'تعديل شامل لبيانات الصنف بالكتالوج', updateData.decreeNumber || null, username
    ]);
  }

  return {
    success: true,
    message: 'تم تحديث بيانات الصنف بنجاح',
    medicationId: medId,
    medication: {
      id: medId,
      trade_name_en: newNameEn,
      trade_name_ar: newNameAr,
      generic_name: newGeneric,
      dosage_form: newDosage,
      pack_size: newPackSize,
      unit_name: newUnitName,
      public_price: newPublic,
      unit_price: newUnitPrice,
      manufacturer: newManufacturer,
      category: newCategory,
      is_table_drug: isTableDrug,
      is_refrigerated: isRefrigerated,
      gtin_barcode: newBarcode,
      invoice_display_name: invoiceDisplayName,
      active_ingredients_list: activeIngredientsList || [],
      item_type: itemType,
      image_url: imageUrl,
      brand,
      target_skin_type: targetSkinType,
      usage_instructions: usageInstructions,
      estimated_cost_price: estimatedCostPrice,
      supply_category: supplyCategory,
      size_gauge: sizeGauge,
      is_sterile: isSterile,
      warranty_period: warrantyPeriod,
      paper_category: paperCategory,
      dimensions_size: dimensionsSize,
      material_weight: materialWeight,
      sheets_per_pack: sheetsPerPack
    }
  };
}

// ── 14. محرك البحث عن المواد الفعالة المسجلة (Active Ingredients Autocomplete) ──
export async function searchActiveIngredients(db, queryTerm, limit = 20) {
  const clean = String(queryTerm || '').trim();
  if (!clean || clean.length < 2) return [];

  const res = await db.query(`
    SELECT DISTINCT generic_name
    FROM public.outstock_medications
    WHERE generic_name ILIKE $1
    ORDER BY generic_name ASC
    LIMIT $2
  `, [`%${clean}%`, Math.min(50, Math.max(1, limit))]);

  const list = [];
  res.rows.forEach(r => {
    if (!r.generic_name) return;
    const parts = r.generic_name.split('+').map(p => p.trim());
    parts.forEach(p => {
      if (p.toLowerCase().includes(clean.toLowerCase()) && !list.includes(p)) {
        list.push(p);
      }
    });
    if (!list.includes(r.generic_name.trim())) {
      list.push(r.generic_name.trim());
    }
  });

  return list.slice(0, limit);
}

// ── 15. كارتة الصنف الشاملة والبدائل وسجل الأسعار (Item Master Card) ────────────
export async function getMedicationMasterCard(db, medId) {
  if (!medId) throw new Error('معرف الدواء مطلوب');

  const medRes = await db.query(
    'SELECT * FROM public.outstock_medications WHERE id = $1 LIMIT 1',
    [medId]
  );
  if (medRes.rows.length === 0) {
    throw new Error('الدواء غير موجود');
  }

  const med = medRes.rows[0];

  // جلب سجل تغيرات الأسعار الخاصة بهذا الدواء
  const historyRes = await db.query(`
    SELECT * FROM public.outstock_price_audit_logs
    WHERE medication_id = $1
    ORDER BY created_at DESC
    LIMIT 20
  `, [medId]);

  // جلب المثائل المباشرة (نفس المادة الفعالة)
  const substitutesRes = await db.query(`
    SELECT id, trade_name_ar, trade_name_en, dosage_form, pack_size, unit_name, public_price, unit_price, manufacturer, market_status
    FROM public.outstock_medications
    WHERE LOWER(generic_name) = LOWER($1) AND id <> $2
    ORDER BY public_price ASC
    LIMIT 10
  `, [med.generic_name, medId]);

  return {
    success: true,
    medication: {
      ...med,
      public_price: parseFloat(med.public_price || 0),
      unit_price: parseFloat(med.unit_price || 0),
      pack_size: parseInt(med.pack_size || 1, 10),
      displayName: `${med.trade_name_ar} (${med.trade_name_en})`
    },
    priceHistory: historyRes.rows.map(h => ({
      ...h,
      old_public_price: parseFloat(h.old_public_price || 0),
      new_public_price: parseFloat(h.new_public_price || 0),
      old_unit_price: parseFloat(h.old_unit_price || 0),
      new_unit_price: parseFloat(h.new_unit_price || 0)
    })),
    substitutes: substitutesRes.rows.map(s => ({
      ...s,
      public_price: parseFloat(s.public_price || 0),
      unit_price: parseFloat(s.unit_price || 0),
      pack_size: parseInt(s.pack_size || 1, 10)
    }))
  };
}

// ── 15. استرجاع تحليلات التقارير المالية المركزية للمالك (Executive Financials + Rollup Fast-Path) ──
export async function getFinancialReportsData(db, { branchId = null, fromDate = null, toDate = null, orderType = 'customer' } = {}) {
  const cleanFrom = fromDate ? String(fromDate).slice(0, 10) : null;
  const cleanTo = toDate ? String(toDate).slice(0, 10) : null;
  const normOrderType = ['customer', 'branch', 'all'].includes(String(orderType || '').toLowerCase())
    ? String(orderType).toLowerCase()
    : 'customer';

  const todayCairo = (() => {
    try {
      return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(new Date());
    } catch {
      return new Date().toISOString().slice(0, 10);
    }
  })();

  const orderTypeCondO = normOrderType === 'branch'
    ? ` AND o.order_type = 'branch'`
    : normOrderType === 'customer'
      ? ` AND COALESCE(o.order_type, 'customer') <> 'branch'`
      : '';

  const rollupOrderTypeCond = normOrderType === 'all'
    ? ''
    : ` AND r.order_type = '${normOrderType === 'branch' ? 'branch' : 'customer'}'`;

  const params = [];
  const buildDateFilter = (colExpr) => {
    if (cleanFrom && cleanTo) {
      params.push(cleanFrom, cleanTo);
      return ` AND ${colExpr} >= ($${params.length - 1}::date::timestamp AT TIME ZONE 'Africa/Cairo') AND ${colExpr} < (($${params.length}::date + INTERVAL '1 day')::timestamp AT TIME ZONE 'Africa/Cairo')`;
    } else if (cleanFrom) {
      params.push(cleanFrom);
      return ` AND ${colExpr} >= ($${params.length}::date::timestamp AT TIME ZONE 'Africa/Cairo')`;
    } else if (cleanTo) {
      params.push(cleanTo);
      return ` AND ${colExpr} < (($${params.length}::date + INTERVAL '1 day')::timestamp AT TIME ZONE 'Africa/Cairo')`;
    }
    return '';
  };

  const createdDateFilter = buildDateFilter('o.created_at');
  const deliveredDateFilter = (() => {
    if (cleanFrom && cleanTo) {
      return ` AND COALESCE(o.delivered_at, o.created_at) >= ($1::date::timestamp AT TIME ZONE 'Africa/Cairo') AND COALESCE(o.delivered_at, o.created_at) < (($2::date + INTERVAL '1 day')::timestamp AT TIME ZONE 'Africa/Cairo')`;
    }
    if (cleanFrom) {
      return ` AND COALESCE(o.delivered_at, o.created_at) >= ($1::date::timestamp AT TIME ZONE 'Africa/Cairo')`;
    }
    if (cleanTo) {
      return ` AND COALESCE(o.delivered_at, o.created_at) < (($1::date + INTERVAL '1 day')::timestamp AT TIME ZONE 'Africa/Cairo')`;
    }
    return '';
  })();

  let branchFilter = '';
  if (branchId && branchId !== 'all') {
    params.push(branchId);
    branchFilter = ` AND o.branch_id = $${params.length}`;
  }

  // محاولة القراءة الفائقة السرعة عبر جدول التجميع اليومي المسبق (للأيام السابقة) + دلتا اليوم الحالي
  let rollupSummary = null;
  let rollupBranchRows = null;
  let splitRollupRows = null;
  try {
    const histEnd = cleanTo && cleanTo < todayCairo
      ? cleanTo
      : new Date(Date.parse(`${todayCairo}T00:00:00Z`) - 86400000).toISOString().slice(0, 10);
    const hasHistWindow = !cleanFrom || cleanFrom <= histEnd;
    const includesToday = (!cleanFrom || cleanFrom <= todayCairo) && (!cleanTo || cleanTo >= todayCairo);

    let rollupHasData = false;
    if (hasHistWindow) {
      const checkParams = [];
      let checkCond = `WHERE stat_date <= $1::date`;
      checkParams.push(histEnd);
      if (cleanFrom) {
        checkParams.push(cleanFrom);
        checkCond += ` AND stat_date >= $2::date`;
      }
      const chk = await db.query(`SELECT 1 AS has_rollup FROM public.outstock_daily_rollup ${checkCond} LIMIT 1`, checkParams);
      rollupHasData = Boolean(chk.rows[0]?.has_rollup);
    } else if (includesToday) {
      // نطاق اليوم فقط: مسح مباشر خفيف جداً ليوم واحد
      rollupHasData = true;
    }

    if (rollupHasData) {
      const rParams = [todayCairo];
      let rHistCond = `r.stat_date < $1::date`;
      if (cleanFrom) {
        rParams.push(cleanFrom);
        rHistCond += ` AND r.stat_date >= $${rParams.length}::date`;
      }
      if (cleanTo) {
        rParams.push(cleanTo);
        rHistCond += ` AND r.stat_date <= $${rParams.length}::date`;
      }
      let rBranchCond = '';
      let liveBranchCond = '';
      if (branchId && branchId !== 'all') {
        rParams.push(branchId);
        rBranchCond = ` AND r.branch_id = $${rParams.length}`;
        liveBranchCond = ` AND o.branch_id = $${rParams.length}`;
      }

      const todayLiveCte = includesToday ? `
        today_ord_created AS (
          SELECT
            o.branch_id,
            COALESCE(NULLIF(LOWER(TRIM(o.order_type)), ''), 'customer') AS order_type,
            COUNT(*)::int AS orders_created,
            COUNT(*) FILTER (WHERE o.order_status IN ('pending_procurement', 'in_preparation', 'partially_restocked', 'ready_for_pickup', 'partially_delivered'))::int AS orders_active,
            COALESCE(SUM(o.paid_amount) FILTER (WHERE o.order_status IN ('pending_procurement', 'in_preparation', 'partially_restocked', 'ready_for_pickup', 'partially_delivered')), 0) AS active_deposits,
            COALESCE(SUM(o.remaining_amount) FILTER (WHERE o.order_status IN ('pending_procurement', 'in_preparation', 'partially_restocked', 'ready_for_pickup', 'partially_delivered')), 0) AS pending_remaining,
            COALESCE(SUM(
              CASE
                WHEN o.order_status = 'partially_delivered' THEN GREATEST(COALESCE(o.paid_amount, 0) + COALESCE(o.remaining_amount, 0), 0)
                WHEN o.order_status IN ('pending_procurement', 'in_preparation', 'partially_restocked', 'ready_for_pickup') THEN COALESCE(o.net_amount, 0)
                ELSE 0
              END
            ), 0) AS pending_pipeline
          FROM public.outstock_orders o
          WHERE o.created_at >= ($1::date::timestamp AT TIME ZONE 'Africa/Cairo')
            AND o.created_at < (($1::date + INTERVAL '1 day')::timestamp AT TIME ZONE 'Africa/Cairo')
            ${liveBranchCond}
          GROUP BY 1, 2
        ),
        today_ord_delivered AS (
          SELECT
            o.branch_id,
            COALESCE(NULLIF(LOWER(TRIM(o.order_type)), ''), 'customer') AS order_type,
            COUNT(*)::int AS orders_delivered,
            COALESCE(SUM(COALESCE(o.realized_amount, o.net_amount, 0)), 0) AS delivered_sales,
            COALESCE(SUM(COALESCE(o.discount_value, GREATEST(0, COALESCE(o.total_amount, 0) - COALESCE(o.net_amount, 0)))), 0) AS delivered_discounts,
            COUNT(*) FILTER (WHERE COALESCE(o.realized_amount, o.net_amount, 0) <= 0)::int AS zero_amount_delivered
          FROM public.outstock_orders o
          WHERE o.order_status IN ('delivered', 'partially_delivered')
            AND COALESCE(o.delivered_at, o.created_at) >= ($1::date::timestamp AT TIME ZONE 'Africa/Cairo')
            AND COALESCE(o.delivered_at, o.created_at) < (($1::date + INTERVAL '1 day')::timestamp AT TIME ZONE 'Africa/Cairo')
            ${liveBranchCond}
          GROUP BY 1, 2
        ),
        today_itm_created AS (
          SELECT
            o.branch_id,
            COALESCE(NULLIF(LOWER(TRIM(o.order_type)), ''), 'customer') AS order_type,
            COUNT(i.id) FILTER (WHERE i.item_status <> 'cancelled_by_customer')::int AS items_created,
            COALESCE(SUM(i.total_price) FILTER (WHERE i.item_status IN ('unavailable', 'unavailable_in_market') OR o.order_status = 'cancelled'), 0) AS lost_revenue,
            COUNT(DISTINCT i.id) FILTER (WHERE i.item_status IN ('unavailable', 'unavailable_in_market') OR o.order_status = 'cancelled')::int AS lost_items_count
          FROM public.outstock_order_items i
          JOIN public.outstock_orders o ON i.order_id = o.id
          WHERE o.created_at >= ($1::date::timestamp AT TIME ZONE 'Africa/Cairo')
            AND o.created_at < (($1::date + INTERVAL '1 day')::timestamp AT TIME ZONE 'Africa/Cairo')
            ${liveBranchCond}
          GROUP BY 1, 2
        ),
        today_itm_delivered AS (
          SELECT
            o.branch_id,
            COALESCE(NULLIF(LOWER(TRIM(o.order_type)), ''), 'customer') AS order_type,
            COUNT(i.id)::int AS items_delivered,
            COALESCE(SUM(i.quantity * COALESCE(i.unit_cost_snapshot, 0)), 0) AS delivered_cost,
            COALESCE(SUM(CASE WHEN COALESCE(i.unit_cost_snapshot, 0) > 0 THEN i.total_price ELSE 0 END), 0) AS cost_covered_sales
          FROM public.outstock_order_items i
          JOIN public.outstock_orders o ON i.order_id = o.id
          WHERE o.order_status IN ('delivered', 'partially_delivered')
            AND i.item_status = 'delivered'
            AND COALESCE(o.delivered_at, o.created_at) >= ($1::date::timestamp AT TIME ZONE 'Africa/Cairo')
            AND COALESCE(o.delivered_at, o.created_at) < (($1::date + INTERVAL '1 day')::timestamp AT TIME ZONE 'Africa/Cairo')
            ${liveBranchCond}
          GROUP BY 1, 2
        ),
        today_ret AS (
          SELECT
            rt.branch_id,
            COALESCE(NULLIF(LOWER(TRIM(o.order_type)), ''), 'customer') AS order_type,
            COALESCE(SUM(rt.total_refund_amount), 0) AS approved_returns,
            COUNT(*)::int AS approved_returns_count
          FROM public.outstock_order_returns rt
          LEFT JOIN public.outstock_orders o ON rt.order_id = o.id
          WHERE rt.status = 'approved'
            AND COALESCE(rt.procurement_replied_at, rt.updated_at, rt.created_at) >= ($1::date::timestamp AT TIME ZONE 'Africa/Cairo')
            AND COALESCE(rt.procurement_replied_at, rt.updated_at, rt.created_at) < (($1::date + INTERVAL '1 day')::timestamp AT TIME ZONE 'Africa/Cairo')
            ${branchId && branchId !== 'all' ? ` AND rt.branch_id = $${rParams.length}` : ''}
          GROUP BY 1, 2
        ),
        today_all_keys AS (
          SELECT branch_id, order_type FROM today_ord_created
          UNION SELECT branch_id, order_type FROM today_ord_delivered
          UNION SELECT branch_id, order_type FROM today_itm_created
          UNION SELECT branch_id, order_type FROM today_itm_delivered
          UNION SELECT branch_id, order_type FROM today_ret
        ),
        combined_rows AS (
          SELECT
            r.branch_id, r.order_type,
            r.orders_created, r.orders_delivered, r.orders_active,
            r.items_created, r.items_delivered,
            r.delivered_sales, r.delivered_cost, r.cost_covered_sales, r.delivered_discounts,
            r.active_deposits, r.pending_remaining, r.pending_pipeline,
            r.lost_revenue, r.lost_items_count, r.approved_returns, r.approved_returns_count, r.zero_amount_delivered
          FROM public.outstock_daily_rollup r
          WHERE ${rHistCond} ${rBranchCond}
          UNION ALL
          SELECT
            k.branch_id, k.order_type,
            COALESCE(oc.orders_created, 0), COALESCE(od.orders_delivered, 0), COALESCE(oc.orders_active, 0),
            COALESCE(ic.items_created, 0), COALESCE(id2.items_delivered, 0),
            COALESCE(od.delivered_sales, 0), COALESCE(id2.delivered_cost, 0), COALESCE(id2.cost_covered_sales, 0), COALESCE(od.delivered_discounts, 0),
            COALESCE(oc.active_deposits, 0), COALESCE(oc.pending_remaining, 0), COALESCE(oc.pending_pipeline, 0),
            COALESCE(ic.lost_revenue, 0), COALESCE(ic.lost_items_count, 0), COALESCE(tr.approved_returns, 0), COALESCE(tr.approved_returns_count, 0), COALESCE(od.zero_amount_delivered, 0)
          FROM today_all_keys k
          LEFT JOIN today_ord_created oc ON k.branch_id = oc.branch_id AND k.order_type = oc.order_type
          LEFT JOIN today_ord_delivered od ON k.branch_id = od.branch_id AND k.order_type = od.order_type
          LEFT JOIN today_itm_created ic ON k.branch_id = ic.branch_id AND k.order_type = ic.order_type
          LEFT JOIN today_itm_delivered id2 ON k.branch_id = id2.branch_id AND k.order_type = id2.order_type
          LEFT JOIN today_ret tr ON k.branch_id = tr.branch_id AND k.order_type = tr.order_type
        )
      ` : `
        combined_rows AS (
          SELECT
            r.branch_id, r.order_type,
            r.orders_created, r.orders_delivered, r.orders_active,
            r.items_created, r.items_delivered,
            r.delivered_sales, r.delivered_cost, r.cost_covered_sales, r.delivered_discounts,
            r.active_deposits, r.pending_remaining, r.pending_pipeline,
            r.lost_revenue, r.lost_items_count, r.approved_returns, r.approved_returns_count, r.zero_amount_delivered
          FROM public.outstock_daily_rollup r
          WHERE ${rHistCond} ${rBranchCond}
        )
      `;

      const [splitRes, branchRollRes] = await Promise.all([
        db.query(`
          WITH ${todayLiveCte}
          SELECT
            order_type,
            COALESCE(SUM(orders_created), 0)::int AS total_orders,
            COALESCE(SUM(orders_delivered), 0)::int AS delivered_orders,
            COALESCE(SUM(orders_active), 0)::int AS active_orders,
            COALESCE(SUM(items_created), 0)::int AS total_items,
            COALESCE(SUM(items_delivered), 0)::int AS delivered_items,
            COALESCE(SUM(delivered_sales), 0) AS delivered_sales,
            COALESCE(SUM(delivered_cost), 0) AS delivered_cost,
            COALESCE(SUM(cost_covered_sales), 0) AS cost_covered_sales,
            COALESCE(SUM(delivered_discounts), 0) AS delivered_discounts,
            COALESCE(SUM(active_deposits), 0) AS active_deposits,
            COALESCE(SUM(pending_remaining), 0) AS pending_remaining,
            COALESCE(SUM(pending_pipeline), 0) AS pending_pipeline,
            COALESCE(SUM(lost_revenue), 0) AS lost_revenue,
            COALESCE(SUM(lost_items_count), 0)::int AS lost_items_count,
            COALESCE(SUM(approved_returns), 0) AS approved_returns,
            COALESCE(SUM(approved_returns_count), 0)::int AS approved_returns_count,
            COALESCE(SUM(zero_amount_delivered), 0)::int AS zero_amount_delivered
          FROM combined_rows
          GROUP BY order_type
        `, rParams),
        db.query(`
          WITH ${todayLiveCte},
          scoped AS (
            SELECT * FROM combined_rows
            ${normOrderType === 'all' ? '' : `WHERE order_type = '${normOrderType === 'branch' ? 'branch' : 'customer'}'`}
          ),
          agg AS (
            SELECT
              branch_id,
              COALESCE(SUM(orders_created), 0)::int AS total_orders,
              COALESCE(SUM(orders_delivered), 0)::int AS delivered_orders,
              COALESCE(SUM(items_created), 0)::int AS total_items,
              COALESCE(SUM(items_delivered), 0)::int AS delivered_items,
              COALESCE(SUM(delivered_sales), 0) AS delivered_sales,
              COALESCE(SUM(approved_returns), 0) AS approved_returns,
              COALESCE(SUM(active_deposits), 0) AS active_deposits,
              COALESCE(SUM(pending_remaining), 0) AS pending_amount,
              COALESCE(SUM(lost_revenue), 0) AS lost_revenue
            FROM scoped
            GROUP BY branch_id
          )
          SELECT
            b.id AS branch_id,
            b.name AS branch_name,
            COALESCE(a.total_orders, 0)::int AS total_orders,
            COALESCE(a.delivered_orders, 0)::int AS delivered_orders,
            COALESCE(a.total_items, 0)::int AS total_items,
            COALESCE(a.delivered_items, 0)::int AS delivered_items,
            COALESCE(a.delivered_sales, 0) AS delivered_sales,
            GREATEST(0, COALESCE(a.delivered_sales, 0) - COALESCE(a.approved_returns, 0)) AS net_sales_after_returns,
            COALESCE(a.approved_returns, 0) AS approved_returns,
            COALESCE(a.active_deposits, 0) AS active_deposits,
            COALESCE(a.pending_amount, 0) AS pending_amount,
            COALESCE(a.lost_revenue, 0) AS lost_revenue
          FROM public.outstock_branches b
          LEFT JOIN agg a ON b.id = a.branch_id
          ${branchId && branchId !== 'all' ? `WHERE b.id = $${rParams.length}` : ''}
          ORDER BY delivered_sales DESC, total_orders DESC
        `, rParams)
      ]);

      splitRollupRows = splitRes.rows || [];
      rollupBranchRows = branchRollRes.rows || [];
      const matchingScopeRows = normOrderType === 'all'
        ? splitRollupRows
        : splitRollupRows.filter((rw) => rw.order_type === normOrderType);

      rollupSummary = matchingScopeRows.reduce((acc, rw) => {
        acc.total_orders += parseInt(rw.total_orders || 0, 10);
        acc.delivered_orders += parseInt(rw.delivered_orders || 0, 10);
        acc.active_orders += parseInt(rw.active_orders || 0, 10);
        acc.total_items += parseInt(rw.total_items || 0, 10);
        acc.delivered_items += parseInt(rw.delivered_items || 0, 10);
        acc.delivered_sales += parseFloat(rw.delivered_sales || 0);
        acc.delivered_cost += parseFloat(rw.delivered_cost || 0);
        acc.cost_covered_sales += parseFloat(rw.cost_covered_sales || 0);
        acc.delivered_discounts += parseFloat(rw.delivered_discounts || 0);
        acc.active_deposits += parseFloat(rw.active_deposits || 0);
        acc.pending_remaining += parseFloat(rw.pending_remaining || 0);
        acc.pending_pipeline += parseFloat(rw.pending_pipeline || 0);
        acc.lost_revenue += parseFloat(rw.lost_revenue || 0);
        acc.lost_items_count += parseInt(rw.lost_items_count || 0, 10);
        acc.approved_returns += parseFloat(rw.approved_returns || 0);
        acc.approved_returns_count += parseInt(rw.approved_returns_count || 0, 10);
        acc.zero_amount_delivered += parseInt(rw.zero_amount_delivered || 0, 10);
        return acc;
      }, {
        total_orders: 0, delivered_orders: 0, active_orders: 0,
        total_items: 0, delivered_items: 0,
        delivered_sales: 0, delivered_cost: 0, cost_covered_sales: 0, delivered_discounts: 0,
        active_deposits: 0, pending_remaining: 0, pending_pipeline: 0,
        lost_revenue: 0, lost_items_count: 0, approved_returns: 0, approved_returns_count: 0, zero_amount_delivered: 0
      });
    }
  } catch (rollupErr) {
    console.warn('⚠️ [Financial Rollup Fast-Path Fallback]:', rollupErr.message);
    rollupSummary = null;
  }

  // استعلام ملخص الفصل (طلبات العملاء مقابل طلبات عجز الفروع) في حال عدم توفر الـ Rollup بعد
  const splitFallbackSql = `
    WITH ord_split AS (
      SELECT
        COALESCE(NULLIF(LOWER(TRIM(o.order_type)), ''), 'customer') AS order_type,
        COUNT(o.id)::int AS total_orders,
        COUNT(o.id) FILTER (WHERE o.order_status IN ('delivered', 'partially_delivered'))::int AS delivered_orders,
        COUNT(o.id) FILTER (WHERE o.order_status IN ('pending_procurement', 'in_preparation', 'partially_restocked', 'ready_for_pickup', 'partially_delivered'))::int AS active_orders,
        COALESCE(SUM(COALESCE(o.realized_amount, o.net_amount, 0)) FILTER (WHERE o.order_status IN ('delivered', 'partially_delivered')), 0) AS delivered_sales,
        COALESCE(SUM(o.paid_amount) FILTER (WHERE o.order_status IN ('pending_procurement', 'in_preparation', 'partially_restocked', 'ready_for_pickup', 'partially_delivered')), 0) AS active_deposits,
        COALESCE(SUM(o.remaining_amount) FILTER (WHERE o.order_status IN ('pending_procurement', 'in_preparation', 'partially_restocked', 'ready_for_pickup', 'partially_delivered')), 0) AS pending_remaining
      FROM public.outstock_orders o
      WHERE 1=1 ${createdDateFilter} ${branchFilter}
      GROUP BY 1
    ),
    itm_split AS (
      SELECT
        COALESCE(NULLIF(LOWER(TRIM(o.order_type)), ''), 'customer') AS order_type,
        COUNT(i.id) FILTER (WHERE i.item_status <> 'cancelled_by_customer')::int AS total_items,
        COUNT(i.id) FILTER (WHERE i.item_status = 'delivered')::int AS delivered_items
      FROM public.outstock_order_items i
      JOIN public.outstock_orders o ON i.order_id = o.id
      WHERE 1=1 ${createdDateFilter} ${branchFilter}
      GROUP BY 1
    )
    SELECT
      COALESCE(os.order_type, is2.order_type) AS order_type,
      COALESCE(os.total_orders, 0)::int AS total_orders,
      COALESCE(os.delivered_orders, 0)::int AS delivered_orders,
      COALESCE(os.active_orders, 0)::int AS active_orders,
      COALESCE(is2.total_items, 0)::int AS total_items,
      COALESCE(is2.delivered_items, 0)::int AS delivered_items,
      COALESCE(os.delivered_sales, 0) AS delivered_sales,
      COALESCE(os.active_deposits, 0) AS active_deposits,
      COALESCE(os.pending_remaining, 0) AS pending_remaining
    FROM ord_split os
    FULL OUTER JOIN itm_split is2 ON os.order_type = is2.order_type
  `;

  // المسار الاحتياطي المُحسَّن (Sargable + Single-Pass) في حال عدم جهوزية جدول التجميع بعد
  const deliveredSql = `
    WITH order_realized AS (
      SELECT
        o.id,
        o.branch_id,
        o.order_status,
        o.net_amount,
        o.total_amount,
        o.discount_value,
        COALESCE(
          o.realized_amount,
          CASE
            WHEN o.order_status = 'partially_delivered' THEN
              GREATEST(
                COALESCE((SELECT SUM(i.total_price) FROM public.outstock_order_items i WHERE i.order_id = o.id AND i.item_status = 'delivered' AND COALESCE(i.pruned_from_bill, false) = false), 0),
                COALESCE((SELECT SUM(GREATEST(COALESCE(s.total_order_amount, 0), COALESCE(s.advance_deposit, 0) + COALESCE(s.remaining_collected, 0))) FROM public.outstock_branch_sales s WHERE s.order_id = o.id), 0)
              )
            ELSE
              CASE
                WHEN COALESCE(o.net_amount, 0) > 0 THEN o.net_amount
                ELSE GREATEST(
                  COALESCE((SELECT SUM(i.total_price) FROM public.outstock_order_items i WHERE i.order_id = o.id AND i.item_status = 'delivered' AND COALESCE(i.pruned_from_bill, false) = false), 0),
                  COALESCE((SELECT SUM(GREATEST(COALESCE(s.total_order_amount, 0), COALESCE(s.advance_deposit, 0) + COALESCE(s.remaining_collected, 0))) FROM public.outstock_branch_sales s WHERE s.order_id = o.id), 0)
                )
              END
          END
        ) AS realized_amount,
        COALESCE(o.discount_value, GREATEST(0, COALESCE(o.total_amount, 0) - COALESCE(o.net_amount, 0))) AS discount_amt
      FROM public.outstock_orders o
      WHERE o.order_status IN ('delivered', 'partially_delivered')
        ${orderTypeCondO}
        ${deliveredDateFilter} ${branchFilter}
    )
    SELECT
      COUNT(*)::int AS delivered_count,
      COALESCE(SUM(realized_amount), 0) AS delivered_sales_total,
      COALESCE(SUM(discount_amt), 0) AS delivered_discounts_total,
      COUNT(*) FILTER (WHERE realized_amount <= 0)::int AS zero_amount_delivered_count
    FROM order_realized
  `;

  const returnsParams = [];
  let retCond = `r.status = 'approved'`;
  if (cleanFrom) {
    returnsParams.push(cleanFrom);
    retCond += ` AND COALESCE(r.procurement_replied_at, r.updated_at, r.created_at) >= ($${returnsParams.length}::date::timestamp AT TIME ZONE 'Africa/Cairo')`;
  }
  if (cleanTo) {
    returnsParams.push(cleanTo);
    retCond += ` AND COALESCE(r.procurement_replied_at, r.updated_at, r.created_at) < (($${returnsParams.length}::date + INTERVAL '1 day')::timestamp AT TIME ZONE 'Africa/Cairo')`;
  }
  if (branchId && branchId !== 'all') {
    returnsParams.push(branchId);
    retCond += ` AND r.branch_id = $${returnsParams.length}`;
  }
  if (normOrderType !== 'all') {
    retCond += normOrderType === 'branch'
      ? ` AND o.order_type = 'branch'`
      : ` AND COALESCE(o.order_type, 'customer') <> 'branch'`;
  }

  const costSql = `
    SELECT
      COALESCE(SUM(
        i.quantity * COALESCE(
          NULLIF(i.unit_cost_snapshot, 0),
          (
            SELECT
              CASE
                WHEN COALESCE(m.last_cost_price, 0) > 0 THEN
                  CASE WHEN LOWER(COALESCE(i.unit_type, 'pack')) = 'strip' THEN m.last_cost_price / GREATEST(1, COALESCE(m.pack_size, 1)) ELSE m.last_cost_price END
                WHEN COALESCE(m.avg_cost_price, 0) > 0 THEN
                  CASE WHEN LOWER(COALESCE(i.unit_type, 'pack')) = 'strip' THEN m.avg_cost_price / GREATEST(1, COALESCE(m.pack_size, 1)) ELSE m.avg_cost_price END
                WHEN COALESCE(m.discount_percent, 0) > 0 THEN
                  COALESCE(i.unit_price, 0) * (1 - LEAST(99, m.discount_percent) / 100.0)
                ELSE 0
              END
            FROM public.outstock_medications m
            WHERE (i.medication_id IS NOT NULL AND m.id = i.medication_id)
               OR LOWER(TRIM(m.trade_name_en)) = LOWER(TRIM(i.medication_name))
               OR LOWER(TRIM(m.trade_name_ar)) = LOWER(TRIM(i.medication_name))
            LIMIT 1
          ),
          0
        )
      ), 0) as known_cost_total,
      COALESCE(SUM(CASE WHEN COALESCE(i.unit_cost_snapshot, 0) > 0 THEN i.total_price ELSE 0 END), 0) as cost_covered_sales
    FROM public.outstock_order_items i
    JOIN public.outstock_orders o ON i.order_id = o.id
    WHERE o.order_status IN ('delivered', 'partially_delivered')
      ${orderTypeCondO}
      AND i.item_status = 'delivered'
      ${deliveredDateFilter} ${branchFilter}
  `;

  const depositsSql = `
    SELECT
      COUNT(DISTINCT o.id)::int as active_count,
      COALESCE(SUM(o.paid_amount), 0) as active_deposits_total,
      COALESCE(SUM(
        CASE
          WHEN o.order_status = 'partially_delivered' THEN
            GREATEST(COALESCE(o.paid_amount, 0) + COALESCE(o.remaining_amount, 0), 0)
          ELSE COALESCE(o.net_amount, 0)
        END
      ), 0) as active_pipeline_total,
      COALESCE(SUM(o.remaining_amount), 0) as active_remaining_total
    FROM public.outstock_orders o
    WHERE o.order_status IN ('pending_procurement', 'in_preparation', 'partially_restocked', 'ready_for_pickup', 'partially_delivered')
      ${orderTypeCondO}
      ${createdDateFilter} ${branchFilter}
  `;

  const lostSql = `
    SELECT
      COUNT(DISTINCT i.id)::int as lost_items_count,
      COALESCE(SUM(i.total_price), 0) as lost_revenue_total
    FROM public.outstock_order_items i
    JOIN public.outstock_orders o ON i.order_id = o.id
    WHERE (i.item_status IN ('unavailable', 'unavailable_in_market') OR o.order_status = 'cancelled')
      ${orderTypeCondO}
      ${createdDateFilter} ${branchFilter}
  `;

  const matrixParams = [];
  let matrixCreatedCond = '';
  let matrixDeliveredCond = '';
  let matrixReturnsCond = '';
  if (cleanFrom && cleanTo) {
    matrixParams.push(cleanFrom, cleanTo);
    matrixCreatedCond = ` AND o.created_at >= ($1::date::timestamp AT TIME ZONE 'Africa/Cairo') AND o.created_at < (($2::date + INTERVAL '1 day')::timestamp AT TIME ZONE 'Africa/Cairo')`;
    matrixDeliveredCond = ` AND COALESCE(o.delivered_at, o.created_at) >= ($1::date::timestamp AT TIME ZONE 'Africa/Cairo') AND COALESCE(o.delivered_at, o.created_at) < (($2::date + INTERVAL '1 day')::timestamp AT TIME ZONE 'Africa/Cairo')`;
    matrixReturnsCond = ` AND COALESCE(r.procurement_replied_at, r.updated_at, r.created_at) >= ($1::date::timestamp AT TIME ZONE 'Africa/Cairo') AND COALESCE(r.procurement_replied_at, r.updated_at, r.created_at) < (($2::date + INTERVAL '1 day')::timestamp AT TIME ZONE 'Africa/Cairo')`;
  } else if (cleanFrom) {
    matrixParams.push(cleanFrom);
    matrixCreatedCond = ` AND o.created_at >= ($1::date::timestamp AT TIME ZONE 'Africa/Cairo')`;
    matrixDeliveredCond = ` AND COALESCE(o.delivered_at, o.created_at) >= ($1::date::timestamp AT TIME ZONE 'Africa/Cairo')`;
    matrixReturnsCond = ` AND COALESCE(r.procurement_replied_at, r.updated_at, r.created_at) >= ($1::date::timestamp AT TIME ZONE 'Africa/Cairo')`;
  } else if (cleanTo) {
    matrixParams.push(cleanTo);
    matrixCreatedCond = ` AND o.created_at < (($1::date + INTERVAL '1 day')::timestamp AT TIME ZONE 'Africa/Cairo')`;
    matrixDeliveredCond = ` AND COALESCE(o.delivered_at, o.created_at) < (($1::date + INTERVAL '1 day')::timestamp AT TIME ZONE 'Africa/Cairo')`;
    matrixReturnsCond = ` AND COALESCE(r.procurement_replied_at, r.updated_at, r.created_at) < (($1::date + INTERVAL '1 day')::timestamp AT TIME ZONE 'Africa/Cairo')`;
  }
  let matrixBranchWhere = '';
  if (branchId && branchId !== 'all') {
    matrixParams.push(branchId);
    matrixBranchWhere = `WHERE b.id = $${matrixParams.length}`;
  }

  const branchMatrixSql = `
    WITH ord_created AS (
      SELECT
        o.branch_id,
        COUNT(DISTINCT o.id)::int AS total_orders,
        COALESCE(SUM(o.paid_amount) FILTER (WHERE o.order_status IN ('pending_procurement', 'in_preparation', 'partially_restocked', 'ready_for_pickup', 'partially_delivered')), 0) AS active_deposits,
        COALESCE(SUM(o.remaining_amount) FILTER (WHERE o.order_status IN ('pending_procurement', 'in_preparation', 'partially_restocked', 'ready_for_pickup', 'partially_delivered')), 0) AS pending_amount
      FROM public.outstock_orders o
      WHERE 1=1 ${orderTypeCondO} ${matrixCreatedCond}
      GROUP BY o.branch_id
    ),
    ord_delivered AS (
      SELECT
        o.branch_id,
        COUNT(DISTINCT o.id)::int AS delivered_orders,
        COALESCE(SUM(COALESCE(o.realized_amount, o.net_amount, 0)), 0) AS delivered_sales
      FROM public.outstock_orders o
      WHERE o.order_status IN ('delivered', 'partially_delivered')
        ${orderTypeCondO} ${matrixDeliveredCond}
      GROUP BY o.branch_id
    ),
    lost_agg AS (
      SELECT
        o.branch_id,
        COALESCE(SUM(i.total_price), 0) AS lost_revenue
      FROM public.outstock_order_items i
      JOIN public.outstock_orders o ON i.order_id = o.id
      WHERE (i.item_status IN ('unavailable', 'unavailable_in_market') OR o.order_status = 'cancelled')
        ${orderTypeCondO} ${matrixCreatedCond}
      GROUP BY o.branch_id
    ),
    ret_agg AS (
      SELECT
        r.branch_id,
        COALESCE(SUM(r.total_refund_amount), 0) AS approved_returns
      FROM public.outstock_order_returns r
      LEFT JOIN public.outstock_orders o ON r.order_id = o.id
      WHERE r.status = 'approved'
        ${normOrderType === 'all' ? '' : (normOrderType === 'branch' ? " AND o.order_type = 'branch'" : " AND COALESCE(o.order_type, 'customer') <> 'branch'")}
        ${matrixReturnsCond}
      GROUP BY r.branch_id
    )
    SELECT
      b.id as branch_id,
      b.name as branch_name,
      COALESCE(oc.total_orders, 0) as total_orders,
      COALESCE(od.delivered_orders, 0) as delivered_orders,
      COALESCE(od.delivered_sales, 0) as delivered_sales,
      GREATEST(0, COALESCE(od.delivered_sales, 0) - COALESCE(ra.approved_returns, 0)) as net_sales_after_returns,
      COALESCE(ra.approved_returns, 0) as approved_returns,
      COALESCE(oc.active_deposits, 0) as active_deposits,
      COALESCE(oc.pending_amount, 0) as pending_amount,
      COALESCE(la.lost_revenue, 0) as lost_revenue
    FROM public.outstock_branches b
    LEFT JOIN ord_created oc ON b.id = oc.branch_id
    LEFT JOIN ord_delivered od ON b.id = od.branch_id
    LEFT JOIN lost_agg la ON b.id = la.branch_id
    LEFT JOIN ret_agg ra ON b.id = ra.branch_id
    ${matrixBranchWhere}
    ORDER BY delivered_sales DESC, total_orders DESC
  `;

  // 5. رادار أعلى 10 أصناف تسببت في نزيف الإيرادات (مع توضيح نوع الطلب)
  const topLostSql = `
    SELECT
      MAX(TRIM(i.medication_name)) AS medication_name,
      SUM(i.quantity)::int as total_lost_qty,
      AVG(i.unit_price) as avg_price,
      SUM(i.total_price) as total_lost_amount,
      COUNT(DISTINCT o.branch_id)::int as branches_count,
      COUNT(DISTINCT o.id)::int as orders_count,
      COUNT(DISTINCT o.id) FILTER (WHERE COALESCE(o.order_type, 'customer') <> 'branch')::int as customer_orders_count,
      COUNT(DISTINCT o.id) FILTER (WHERE o.order_type = 'branch')::int as branch_orders_count
    FROM public.outstock_order_items i
    JOIN public.outstock_orders o ON i.order_id = o.id
    WHERE (i.item_status IN ('unavailable', 'unavailable_in_market') OR o.order_status = 'cancelled')
      ${orderTypeCondO}
      ${createdDateFilter} ${branchFilter}
    GROUP BY LOWER(TRIM(i.medication_name))
    ORDER BY total_lost_amount DESC
    LIMIT 10
  `;

  // 6. آخر عمليات التحصيل والتسليم المسجلة بالفروع (مع نوع الطلب)
  const recentParams = [];
  const recentConds = ['1=1'];
  if (branchId && branchId !== 'all') {
    recentParams.push(branchId);
    recentConds.push(`s.branch_id = $${recentParams.length}`);
  }
  if (cleanFrom) {
    recentParams.push(cleanFrom);
    recentConds.push(`s.created_at >= ($${recentParams.length}::date::timestamp AT TIME ZONE 'Africa/Cairo')`);
  }
  if (cleanTo) {
    recentParams.push(cleanTo);
    recentConds.push(`s.created_at < (($${recentParams.length}::date + INTERVAL '1 day')::timestamp AT TIME ZONE 'Africa/Cairo')`);
  }
  if (normOrderType === 'branch') {
    recentConds.push(`o.order_type = 'branch'`);
  } else if (normOrderType === 'customer') {
    recentConds.push(`COALESCE(o.order_type, 'customer') <> 'branch'`);
  }
  const recentSalesSql = `
    SELECT s.*, b.name as branch_name, COALESCE(o.order_type, 'customer') AS order_type, o.order_number
    FROM public.outstock_branch_sales s
    LEFT JOIN public.outstock_branches b ON s.branch_id = b.id
    LEFT JOIN public.outstock_orders o ON s.order_id = o.id
    WHERE ${recentConds.join(' AND ')}
    ORDER BY s.created_at DESC
    LIMIT 25
  `;

  // إذا نجح مسار الـ Rollup المسبق، نُقلّص الاستعلامات الثقيلة من 10 إلى 4 استعلامات خفيفة جداً!
  const useRollup = Boolean(rollupSummary);

  const [
    deliveredRes,
    approvedReturnsRes,
    costRes,
    depositsRes,
    lostRes,
    branchMatrixRes,
    splitResFallback,
    topLostRes,
    recentSalesRes,
    prevCompRes,
    staleRes
  ] = await Promise.all([
    useRollup ? Promise.resolve(null) : db.query(deliveredSql, params),
    useRollup ? Promise.resolve(null) : db.query(`
      SELECT COALESCE(SUM(r.total_refund_amount), 0) as approved_returns_total, COUNT(*)::int as approved_returns_count
      FROM public.outstock_order_returns r
      LEFT JOIN public.outstock_orders o ON r.order_id = o.id
      WHERE ${retCond}
    `, returnsParams).catch(() => ({ rows: [{ approved_returns_total: 0, approved_returns_count: 0 }] })),
    useRollup ? Promise.resolve(null) : db.query(costSql, params).catch(() => ({ rows: [{ known_cost_total: 0, cost_covered_sales: 0 }] })),
    useRollup ? Promise.resolve(null) : db.query(depositsSql, params),
    useRollup ? Promise.resolve(null) : db.query(lostSql, params),
    useRollup ? Promise.resolve(null) : db.query(branchMatrixSql, matrixParams),
    useRollup ? Promise.resolve(null) : db.query(splitFallbackSql, params).catch(() => ({ rows: [] })),
    db.query(topLostSql, params),
    db.query(recentSalesSql, recentParams),
    (async () => {
      if (!fromDate || !String(fromDate).endsWith('-01')) return null;
      try {
        const [yStr, mStr] = String(fromDate).slice(0, 7).split('-');
        const yr = parseInt(yStr, 10);
        const mo = parseInt(mStr, 10);
        if (!(yr > 2000 && mo >= 1 && mo <= 12)) return null;
        const prevDate = new Date(Date.UTC(yr, mo - 2, 1));
        const prevYm = `${prevDate.getUTCFullYear()}-${String(prevDate.getUTCMonth() + 1).padStart(2, '0')}`;
        const lastDayPrev = new Date(Date.UTC(prevDate.getUTCFullYear(), prevDate.getUTCMonth() + 1, 0)).getUTCDate();
        const prevFrom = `${prevYm}-01`;
        const prevTo = `${prevYm}-${String(lastDayPrev).padStart(2, '0')}`;
        if (useRollup) {
          const rp = [prevFrom, prevTo];
          let rb = '';
          if (branchId && branchId !== 'all') {
            rp.push(branchId);
            rb = ` AND r.branch_id = $3`;
          }
          const rr = await db.query(`
            SELECT
              COALESCE(SUM(r.orders_delivered), 0)::int AS prev_delivered_count,
              COALESCE(SUM(r.delivered_sales), 0) AS prev_delivered_sales
            FROM public.outstock_daily_rollup r
            WHERE r.stat_date >= $1::date AND r.stat_date <= $2::date
              ${rollupOrderTypeCond} ${rb}
          `, rp);
          if (parseInt(rr.rows[0]?.prev_delivered_count || 0, 10) > 0 || parseFloat(rr.rows[0]?.prev_delivered_sales || 0) > 0) {
            return { prevYm, row: rr.rows[0] };
          }
        }
        const prevParams = [prevFrom, prevTo];
        let prevBrCond = '';
        if (branchId && branchId !== 'all') {
          prevParams.push(branchId);
          prevBrCond = ` AND o.branch_id = $${prevParams.length}`;
        }
        const prevRes = await db.query(`
          SELECT
            COUNT(*)::int AS prev_delivered_count,
            COALESCE(SUM(COALESCE(o.realized_amount, CASE WHEN COALESCE(o.net_amount, 0) > 0 THEN o.net_amount ELSE 0 END)), 0) AS prev_delivered_sales
          FROM public.outstock_orders o
          WHERE o.order_status IN ('delivered', 'partially_delivered')
            ${orderTypeCondO}
            AND COALESCE(o.delivered_at, o.created_at) >= ($1::date::timestamp AT TIME ZONE 'Africa/Cairo')
            AND COALESCE(o.delivered_at, o.created_at) < (($2::date + INTERVAL '1 day')::timestamp AT TIME ZONE 'Africa/Cairo')
            ${prevBrCond}
        `, prevParams);
        return { prevYm, row: prevRes.rows[0] };
      } catch {
        return null;
      }
    })(),
    (async () => {
      try {
        const staleParams = [];
        let staleBr = '';
        if (branchId && branchId !== 'all') {
          staleParams.push(branchId);
          staleBr = ` AND branch_id = $${staleParams.length}`;
        }
        const sr = await db.query(`
          SELECT COUNT(*)::int AS cnt
          FROM public.outstock_branch_stock
          WHERE available_quantity > 0
            AND COALESCE(last_procured_at, updated_at) < (CURRENT_TIMESTAMP - INTERVAL '7 days')
            ${staleBr}
        `, staleParams);
        return parseInt(sr.rows[0]?.cnt || 0, 10);
      } catch {
        return 0;
      }
    })()
  ]);

  const deliveredSales = useRollup ? rollupSummary.delivered_sales : parseFloat(deliveredRes.rows[0]?.delivered_sales_total || 0);
  const approvedReturnsTotal = useRollup ? rollupSummary.approved_returns : parseFloat(approvedReturnsRes.rows[0]?.approved_returns_total || 0);
  const approvedReturnsCount = useRollup ? rollupSummary.approved_returns_count : parseInt(approvedReturnsRes.rows[0]?.approved_returns_count || 0, 10);
  const netSalesAfterReturns = Math.max(0, deliveredSales - approvedReturnsTotal);
  const knownCostTotal = useRollup ? rollupSummary.delivered_cost : parseFloat(costRes.rows[0]?.known_cost_total || 0);
  const costCoveredSales = useRollup ? rollupSummary.cost_covered_sales : parseFloat(costRes.rows[0]?.cost_covered_sales || 0);
  const grossProfitOnCovered = Math.max(0, costCoveredSales - knownCostTotal);
  const grossMarginPct = costCoveredSales > 0 ? parseFloat(((grossProfitOnCovered / costCoveredSales) * 100).toFixed(1)) : 0;

  let previousPeriodComparison = null;
  if (prevCompRes?.row) {
    const prevSales = parseFloat(prevCompRes.row.prev_delivered_sales || 0);
    const prevCount = parseInt(prevCompRes.row.prev_delivered_count || 0, 10);
    const growthPct = prevSales > 0 ? parseFloat((((deliveredSales - prevSales) / prevSales) * 100).toFixed(1)) : null;
    previousPeriodComparison = {
      prevMonthPeriod: prevCompRes.prevYm,
      prevDeliveredSales: prevSales,
      prevDeliveredCount: prevCount,
      salesGrowthPct: growthPct
    };
  }
  const staleBranchStockCount = staleRes || 0;

  const rawSplitRows = useRollup ? (splitRollupRows || []) : (splitResFallback?.rows || []);
  const splitMap = {
    customer: { totalOrders: 0, deliveredOrders: 0, activeOrders: 0, totalItems: 0, deliveredItems: 0, deliveredSales: 0, activeDeposits: 0, pendingRemaining: 0 },
    branch: { totalOrders: 0, deliveredOrders: 0, activeOrders: 0, totalItems: 0, deliveredItems: 0, deliveredSales: 0, activeDeposits: 0, pendingRemaining: 0 }
  };
  for (const sr of rawSplitRows) {
    const key = sr.order_type === 'branch' ? 'branch' : 'customer';
    splitMap[key].totalOrders += parseInt(sr.total_orders || 0, 10);
    splitMap[key].deliveredOrders += parseInt(sr.delivered_orders || 0, 10);
    splitMap[key].activeOrders += parseInt(sr.active_orders || 0, 10);
    splitMap[key].totalItems += parseInt(sr.total_items || 0, 10);
    splitMap[key].deliveredItems += parseInt(sr.delivered_items || 0, 10);
    splitMap[key].deliveredSales += parseFloat(sr.delivered_sales || 0);
    splitMap[key].activeDeposits += parseFloat(sr.active_deposits || 0);
    splitMap[key].pendingRemaining += parseFloat(sr.pending_remaining || 0);
  }

  const finalBranchRows = useRollup ? (rollupBranchRows || []) : (branchMatrixRes?.rows || []);

  return {
    success: true,
    orderType: normOrderType,
    dataSource: useRollup ? 'daily_rollup_hybrid' : 'live_optimized',
    splitSummary: splitMap,
    kpis: {
      deliveredSales,
      netSalesAfterReturns,
      approvedReturnsTotal,
      approvedReturnsCount,
      knownCostTotal: parseFloat(knownCostTotal.toFixed(2)),
      costCoveredSales: parseFloat(costCoveredSales.toFixed(2)),
      estimatedGrossProfit: parseFloat(grossProfitOnCovered.toFixed(2)),
      grossMarginPct,
      deliveredOrdersCount: useRollup ? rollupSummary.delivered_orders : parseInt(deliveredRes.rows[0]?.delivered_count || 0, 10),
      deliveredDiscounts: useRollup ? rollupSummary.delivered_discounts : parseFloat(deliveredRes.rows[0]?.delivered_discounts_total || 0),
      activeDeposits: useRollup ? rollupSummary.active_deposits : parseFloat(depositsRes.rows[0]?.active_deposits_total || 0),
      pendingPipeline: useRollup ? rollupSummary.pending_pipeline : parseFloat(depositsRes.rows[0]?.active_pipeline_total || 0),
      pendingRemaining: useRollup ? rollupSummary.pending_remaining : parseFloat(depositsRes.rows[0]?.active_remaining_total || 0),
      activeOrdersCount: useRollup ? rollupSummary.active_orders : parseInt(depositsRes.rows[0]?.active_count || 0, 10),
      lostRevenue: useRollup ? rollupSummary.lost_revenue : parseFloat(lostRes.rows[0]?.lost_revenue_total || 0),
      lostItemsCount: useRollup ? rollupSummary.lost_items_count : parseInt(lostRes.rows[0]?.lost_items_count || 0, 10)
    },
    previousPeriodComparison,
    anomalies: {
      zeroAmountDeliveredCount: useRollup ? rollupSummary.zero_amount_delivered : parseInt(deliveredRes.rows[0]?.zero_amount_delivered_count || 0, 10),
      staleBranchStockCount
    },
    branchMatrix: finalBranchRows.map((b) => {
      const ds = parseFloat(b.delivered_sales || 0);
      const pa = parseFloat(b.pending_amount || 0);
      return {
        ...b,
        total_orders: parseInt(b.total_orders || 0, 10),
        delivered_orders: parseInt(b.delivered_orders || 0, 10),
        total_items: parseInt(b.total_items || 0, 10),
        delivered_items: parseInt(b.delivered_items || 0, 10),
        delivered_sales: ds,
        net_sales_after_returns: parseFloat(b.net_sales_after_returns || 0),
        approved_returns: parseFloat(b.approved_returns || 0),
        active_deposits: parseFloat(b.active_deposits || 0),
        pending_amount: pa,
        lost_revenue: parseFloat(b.lost_revenue || 0),
        collection_rate: ds + pa > 0
          ? parseFloat(((ds / (ds + pa)) * 100).toFixed(1))
          : 100
      };
    }),
    topLostItems: topLostRes.rows.map((t) => ({
      ...t,
      total_lost_qty: parseInt(t.total_lost_qty || 0, 10),
      avg_price: parseFloat(t.avg_price || 0),
      total_lost_amount: parseFloat(t.total_lost_amount || 0),
      branches_count: parseInt(t.branches_count || 0, 10),
      orders_count: parseInt(t.orders_count || 0, 10),
      customer_orders_count: parseInt(t.customer_orders_count || 0, 10),
      branch_orders_count: parseInt(t.branch_orders_count || 0, 10)
    })),
    recentSales: recentSalesRes.rows
  };
}
