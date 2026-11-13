/**
 * posEngine.js
 * المحرك المركزي الموحد لنظام نقاط البيع الصيدلانية (PharmaOS Core Engine)
 * المرجع الأول والمصدر الموثوق (Single Source of Truth) لكافة قواعد:
 * 1. وحدات التجزئة والتسعير الكسري (علبة / شريط / قرص / أمبول / كيس / بخاخة).
 * 2. إدارة التشغيلات والصلاحيات بنظام FEFO (الأقرب انتهاءً أولاً) ومنع بيع المنتهي.
 * 3. رادار التفاعلات الدوائية الخطيرة (Drug-Drug Clinical Interaction Radar).
 * 4. محرك البدائل الذكية المرتبة بهامش الربحية والأقرب للصلاحية.
 * 5. أتمتة حسابات جرعات الأمراض المزمنة ورسائل الواتساب.
 * 6. احتساب حوافز وعمولات الكاشير اللحظية (Gamified Spiffs).
 */

// ── 1. قاموس التفاعلات الدوائية السريرية الحرجة (Clinical Interactions Database) ──
export const CRITICAL_DRUG_INTERACTIONS = [
  {
    pair: ['sildenafil', 'nitroglycerin'],
    pairAr: ['سيلدينافيل (فياجرا)', 'نيتروجلسرين (نيتروماك/مونوماك)'],
    severity: 'fatal',
    severityAr: 'خطير وقاتل ⛔',
    message: 'تعارض مميت يؤدي إلى هبوط حاد وفوري وضغط دم لا يمكن السيطرة عليه.'
  },
  {
    pair: ['tadalafil', 'isosorbide'],
    pairAr: ['تادالافيل (سيالس)', 'إيزوسوربيد دينترات/مونونيترات'],
    severity: 'fatal',
    severityAr: 'خطير وقاتل ⛔',
    message: 'هبوط حاد وقاتل في الدورة الدموية.'
  },
  {
    pair: ['warfarin', 'aspirin'],
    pairAr: ['وارفارين (ماريفان)', 'أسبرين'],
    severity: 'high',
    severityAr: 'عالي الخطورة ⚠️',
    message: 'مضاعفة سيولة الدم وزيادة هائلة في احتمالية النزيف الداخلي الحاد.'
  },
  {
    pair: ['warfarin', 'ibuprofen'],
    pairAr: ['وارفارين (ماريفان)', 'إيبوبروفين (بروفين)'],
    severity: 'high',
    severityAr: 'عالي الخطورة ⚠️',
    message: 'تثبيط وظائف الصفائح الدموية ومخاطر تقرح ونزيف في المعدة.'
  },
  {
    pair: ['methotrexate', 'ibuprofen'],
    pairAr: ['ميثوتريكسات', 'مضادات الالتهاب غير الستيرويدية (بروفين/كتافلام)'],
    severity: 'high',
    severityAr: 'عالي الخطورة ⚠️',
    message: 'تسمم ميثوتريكسات حاد نتيجة تقليل إخراجه عن طريق الكلى.'
  },
  {
    pair: ['tramadol', 'escitalopram'],
    pairAr: ['ترامادول', 'إسيتالوبرام (سيبرالكس)'],
    severity: 'high',
    severityAr: 'عالي الخطورة ⚠️',
    message: 'خطر حدوث متلازمة السيروتونين الخطيرة (Serotonin Syndrome) ونوبات صرع.'
  },
  {
    pair: ['clarithromycin', 'simvastatin'],
    pairAr: ['كلاريثروميسين (كلاسيد)', 'سيمفاستاتين (زوكس)'],
    severity: 'high',
    severityAr: 'عالي الخطورة ⚠️',
    message: 'ارتفاع سمية الستاتين وتدمير العضلات وانحلال الربيدات (Rhabdomyolysis).'
  },
  {
    pair: ['ciprofloxacin', 'theophylline'],
    pairAr: ['سيبروفلوكساسين (سيبروباي)', 'ثيوفيللين (كيوبرون)'],
    severity: 'medium',
    severityAr: 'متوسط الخطورة ⚠️',
    message: 'ارتفاع حاد في تركيز الثيوفيللين في الدم مما يسبب تشنجات وتسارع ضربات القلب.'
  },
  {
    pair: ['metformin', 'contrast'],
    pairAr: ['ميتفورمين (سيدوفاج/جلوكوفاج)', 'صبغات الأشعة الميودنة'],
    severity: 'high',
    severityAr: 'عالي الخطورة ⚠️',
    message: 'خطر حدوث الحماض اللاكتيكي (Lactic Acidosis) والفشل الكلوي الحاد.'
  },
  {
    pair: ['spironolactone', 'lisinopril'],
    pairAr: ['سبيرونولاكتون (ألداكتون)', 'ليزينوبريل (زيستريل)'],
    severity: 'medium',
    severityAr: 'متوسط الخطورة ⚠️',
    message: 'خطر ارتفاع نسبة البوتاسيوم في الدم (Hyperkalemia) واضطراب كهربية القلب.'
  }
];

// ── 2. الكتالوج الدوائي المصري المعتمد والموسع (EDA Seed Catalog) ──
export const INITIAL_PHARMA_PRODUCTS = [];

// ── 3. دوال التطبيع والتطابق النصي ──
export function normalizePosSearchText(str) {
  if (!str) return '';
  return String(str)
    .trim()
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670]/g, '') // تشكيل
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/[ىي]/g, 'ي')
    .replace(/[ة]/g, 'ه')
    .replace(/[-_./\\(),+]/g, ' ')
    .replace(/\s+/g, ' ');
}

export const INVOICE_TYPES = {
  otc: { id: 'otc', label: 'OTC', icon: '🟢', color: '#10b981', badgeClass: 'pos-badge-otc', desc: 'أدوية ومستلزمات البيع المباشر' },
  rx: { id: 'rx', label: 'روشتة', icon: '💊', color: '#0ea5e9', badgeClass: 'pos-badge-rx', desc: 'صرف وصفة وتذكرة طبية معتمدة' },
  customer_order: { id: 'customer_order', label: 'طلب عميل', icon: '📋', color: '#f59e0b', badgeClass: 'pos-badge-order', desc: 'توفير طلب ونواقص مخصوصة لعميل' },
  delivery: { id: 'delivery', label: 'توصيل', icon: '🛵', color: '#8b5cf6', badgeClass: 'pos-badge-delivery', desc: 'فاتورة مرسلة مع طيار التوصيل' }
};

// قاموس الأعراض والمؤشرات الدوائية واللهجة المصرية للبحث الذكي السريري
const INDICATION_KEYWORDS = {
  'صداع': ['paracetamol', 'ibuprofen', 'aspirin', 'بانادول', 'كتافلام', 'بروفين', 'بنادول', 'أدول', 'سيتال'],
  'شقيقة': ['triptan', 'ergotamine', 'ميجريكتيك', 'سيرفام'],
  'مسكن': ['paracetamol', 'ibuprofen', 'ketoprofen', 'diclofenac', 'بروفين', 'كتافلام', 'بانادول', 'فولتارين', 'باي الكوفان'],
  'ألم': ['paracetamol', 'ibuprofen', 'diclofenac', 'فولتارين', 'كتافلام', 'بروفين'],
  'وجع': ['paracetamol', 'ibuprofen', 'diclofenac', 'بروفين', 'كتافلام'],
  'سخونية': ['paracetamol', 'ibuprofen', 'بانادول', 'بروفين', 'سيتال', 'كونترافيفر'],
  'حرارة': ['paracetamol', 'ibuprofen', 'بانادول', 'بروفين', 'سيتال'],
  'حمى': ['paracetamol', 'ibuprofen', 'سيتال'],
  'كحة': ['cough', 'bronchicum', 'ophiocordyceps', 'برونكوتك', 'بلسم', 'توسكان', 'سيلجون', 'أوبلكس', 'كوديلار'],
  'سعال': ['cough', 'bronchicum', 'توسكان', 'سيلجون', 'أوبلكس'],
  'بلغم': ['mucolytic', 'acetylcysteine', 'ambroxol', 'bromhexine', 'فلوموسيل', 'استيل سستايين', 'ميوكوسول', 'ميوكوفللين'],
  'برد': ['flurest', 'congestion', 'كومتركس', 'كونجستال', 'فلورست', '123', 'بنادول كولد اند فلو'],
  'زكام': ['flurest', 'congestion', 'كونجستال', 'كومتركس', 'أوتريفين'],
  'رشح': ['flurest', 'cetirizine', 'pseudoephedrine', 'كونجستال', 'تلفاست', 'زيرتك'],
  'احتقان': ['otrivin', 'decongestant', 'أوتريفين', 'زايلومتامولين', 'ديكوزال'],
  'مغص': ['antispasmodic', 'drotaverine', 'hyoscine', 'بسكوبان', 'سبازموبيرالجين', 'كولونا', 'فيسرالجين'],
  'تقلصات': ['antispasmodic', 'drotaverine', 'hyoscine', 'بسكوبان', 'سبازموبيرالجين'],
  'حموضة': ['omeprazole', 'pantoprazole', 'esomeprazole', 'antacid', 'كونترولوك', 'نيكسيوم', 'انتودين', 'مالوكس', 'جافيسكون'],
  'حرقان': ['omeprazole', 'pantoprazole', 'antacid', 'كونترولوك', 'نيكسيوم', 'جافيسكون'],
  'ارتجاع': ['esomeprazole', 'omeprazole', 'نيكسيوم', 'كونترولوك', 'جافيسكون'],
  'قولون': ['mebeverine', 'spasmocanulase', 'colona', 'كولونا', 'دوسباتالين', 'سبازموكانيوليز', 'كولوفيرين'],
  'انتفاخ': ['simethicone', 'disflatyl', 'دوفلاك', 'ديسفلاتيل', 'اوكاربون'],
  'غازات': ['simethicone', 'charcoal', 'ديسفلاتيل', 'اوكاربون'],
  'إسهال': ['antinal', 'streptoquin', 'loperamide', 'أنتينال', 'ستربتوكين', 'إيموديوم', 'دياكس'],
  'اسهال': ['antinal', 'streptoquin', 'أنتينال', 'ستربتوكين', 'إيموديوم'],
  'إمساك': ['laxative', 'lactulose', 'bisacodyl', 'دوفلاك', 'لاكتيلوز', 'بيكولاكس', 'مينالاكس'],
  'امساك': ['laxative', 'lactulose', 'دوفلاك', 'لاكتيلوز', 'بيكولاكس'],
  'ترجيع': ['domperidone', 'ondansetron', 'motilium', 'موتيليوم', 'دانست', 'زوران', 'برمبران'],
  'قيء': ['domperidone', 'metoclopramide', 'موتيليوم', 'برمبران'],
  'غثيان': ['domperidone', 'ondansetron', 'موتيليوم', 'فوماتوب'],
  'دوخة': ['betahistine', 'cinnarizine', 'بيتاسيرك', 'ستوجيرون', 'فيرسيرك'],
  'دوار': ['betahistine', 'بيتاسيرك', 'ستوجيرون'],
  'ضغط': ['bisoprolol', 'amlodipine', 'valsartan', 'كونكور', 'بيسوكارد', 'إكسفورج', 'نورفاسك', 'كابوتين'],
  'سكر': ['metformin', 'glimepiride', 'سيدوفاج', 'جلوكوفاج', 'اماريل', 'جانوفيا', 'دياميكرون'],
  'سيولة': ['aspirin', 'warfarin', 'clopidogrel', 'أسبرين بروتكت', 'جوسبرين', 'بلافيكس', 'ماريفان'],
  'مضاد': ['amoxicillin', 'clavulanic', 'ceftriaxone', 'أوجمنتين', 'كيورام', 'هاي بيوتك', 'سيفوتاكس', 'يوناسين', 'زيثروكان'],
  'حيوي': ['amoxicillin', 'clavulanic', 'ceftriaxone', 'أوجمنتين', 'كيورام', 'هاي بيوتك'],
  'حساسية': ['cetirizine', 'loratadine', 'fexofenadine', 'تلفاست', 'زيرتك', 'كلاريتين', 'فنستيل'],
  'هرش': ['cetirizine', 'hydrocortisone', 'زيرتك', 'تلفاست', 'كورتيديرم'],
  'حكة': ['cetirizine', 'calamine', 'تلفاست', 'كلامين'],
  'معدة': ['omeprazole', 'pantoprazole', 'esomeprazole', 'كونترولوك', 'نيكسيوم', 'انتودين'],
  'عظام': ['nsaid', 'meloxicam', 'celecoxib', 'موفيكس', 'سيليبركس', 'كتافلام', 'فولتارين'],
  'مفاصل': ['glucosamine', 'celecoxib', 'جينوفيل', 'سيليبركس', 'دوروفين'],
  'خشونة': ['glucosamine', 'chondroitin', 'جينوفيل', 'دوروفين', 'سي اتش الفا'],
  'شد': ['muscle relaxant', 'chlorzoxazone', 'ديمرا', 'ميولجين', 'مارك فاست'],
  'باسط': ['muscle relaxant', 'chlorzoxazone', 'ديمرا', 'ميولجين'],
  'أعصاب': ['vitamin b', 'mecobalamin', 'ميلجا', 'نيوروتون', 'نيوروفيت', 'بيفيت'],
  'تنميل': ['vitamin b', 'ميلجا', 'نيوروتون'],
  'عين': ['tears', 'carboxymethylcellulose', 'تيرز جارد', 'سيستان', 'هاي فريش'],
  'أذن': ['wax', 'ear drops', 'اوتوكالم', 'ريموفاكس'],
  'حروق': ['silver sulfadiazine', 'mebo', 'ميبو', 'ديرمازين'],
  'جروح': ['betadine', 'bivacyn', 'بيتادين', 'بيفاثين', 'فيوسيدين'],
  'مرهم': ['fucidic', 'bepanthen', 'فيوسيدين', 'كيناكومب', 'بيبانثين'],
  'كريم': ['fucidic', 'panthenol', 'فيوسيدين', 'بانثينول'],
  'فيتامين': ['multivitamin', 'zinc', 'iron', 'سنترم', 'ليميتلس', 'زنكترون', 'فيروجلوبين'],
  'حديد': ['ferrous', 'ferroglobin', 'فيروجلوبين', 'فيروترون'],
  'أنيميا': ['iron', 'folic', 'فيروجلوبين', 'فيروترون'],
  'أرق': ['melatonin', 'night', 'نايت كالم', 'ميلاتونين'],
  'مهدئ': ['calm', 'relax', 'نايت كالم']
};

/**
 * 4. البحث الدوائي الفوري بالباركود أو الاسم العربي أو الإنجليزي أو المادة الفعالة أو العرض الطبي
 */
/**
 * دالة حساب مسافة التعديل (Levenshtein Distance) للتسامح مع الأخطاء الإملائية
 */
function calculateLevenshtein(a, b) {
  if (!a || !b) return (a || '').length + (b || '').length;
  const s1 = a.toLowerCase();
  const s2 = b.toLowerCase();
  if (s1 === s2) return 0;
  if (s1.length > 30 || s2.length > 30) return 99; // حماية الأداء للكلمات الطويلة جداً

  const row = [];
  for (let j = 0; j <= s2.length; j++) row[j] = j;

  for (let i = 1; i <= s1.length; i++) {
    let prev = i;
    for (let j = 1; j <= s2.length; j++) {
      let val;
      if (s1.charAt(i - 1) === s2.charAt(j - 1)) {
        val = row[j - 1];
      } else {
        val = Math.min(row[j - 1] + 1, prev + 1, row[j] + 1);
      }
      row[j - 1] = prev;
      prev = val;
    }
    row[s2.length] = prev;
  }
  return row[s2.length];
}

/**
 * 4. البحث الدوائي الفوري الذكي بالباركود أو الاسم أو المادة الفعالة مع التسامح الإملائي وترتيب أصناف الفرع أولاً
 */
export function searchProducts(catalog, query) {
  if (!query || !query.trim()) return [];
  const cleanQ = normalizePosSearchText(query);
  const rawQ = query.trim().toLowerCase();
  const qPrefix3 = cleanQ.length >= 3 ? cleanQ.slice(0, 3) : null;
  const rawPrefix3 = rawQ.length >= 3 ? rawQ.slice(0, 3) : null;

  // فحص الكلمات الدلالية للأعراض (صداع، مسكن، ضغط...)
  const matchingIndicationTerms = Object.entries(INDICATION_KEYWORDS)
    .filter(([key]) => cleanQ.includes(key));

  const mergedCatalog = Array.isArray(catalog) ? catalog.filter(Boolean) : [];
  const scoredResults = [];

  for (const prod of mergedCatalog) {
    if (!prod) continue;

    // حساب الرصيد الفعلي المتوفر في الفرع الحالي
    const branchStockCount = (prod.batches || []).reduce((sum, b) => sum + (parseFloat(b.qtyBase) || 0), 0) +
      (parseFloat(prod.stock) || 0) + (parseFloat(prod.branchStock) || 0);
    const hasBranchStock = branchStockCount > 0;

    let score = 0;
    let matchFound = false;

    // 1. تطابق الباركود المباشر الدقيق (الأولوية القصوى المطلقة)
    if (prod.barcode === rawQ || (prod.barcodes && prod.barcodes.includes(rawQ))) {
      score += 2000;
      matchFound = true;
    } else if (prod.barcode && rawQ.length > 7 && (rawQ.includes(prod.barcode) || prod.barcode.includes(rawQ))) {
      score += 1500;
      matchFound = true;
    }

    const normAr = normalizePosSearchText(prod.tradeNameAr);
    const normEn = (prod.tradeNameEn || '').toLowerCase();
    const normGen = normalizePosSearchText(prod.genericName);
    const rawGen = (prod.genericName || '').toLowerCase();

    // 2. تطابق مباشر بالاسم العربي أو الإنجليزي
    if (normAr === cleanQ || normEn === rawQ) {
      score += 1000;
      matchFound = true;
    } else if (normAr.startsWith(cleanQ) || normEn.startsWith(rawQ)) {
      score += 600;
      matchFound = true;
    } else if (normAr.includes(cleanQ) || normEn.includes(rawQ)) {
      score += 400;
      matchFound = true;
    }

    // 3. تطابق المادة الفعالة
    if (normGen.includes(cleanQ) || rawGen.includes(rawQ)) {
      score += 300;
      matchFound = true;
    }

    // 4. تطابق بادئة أول 3 حروف (3-Letter Prefix Trigger)
    if (!matchFound && qPrefix3) {
      const arTokens = normAr.split(/\s+/);
      const enTokens = normEn.split(/\s+/);
      const genTokens = rawGen.split(/\s+/);

      if (
        arTokens.some((t) => t.startsWith(qPrefix3)) ||
        enTokens.some((t) => t.startsWith(rawPrefix3)) ||
        genTokens.some((t) => t.startsWith(rawPrefix3))
      ) {
        score += 200;
        matchFound = true;
      }
    }

    // 5. التسامح الإملائي الفائق (Typo Tolerance & Fuzzy Search) للكلمات من 3 حروف فأكثر
    if (!matchFound && cleanQ.length >= 3) {
      const arTokens = normAr.split(/\s+/);
      const enTokens = normEn.split(/\s+/);

      // فحص قرب المسافة لأي كلمة من كلمات اسم الدواء
      const maxAllowedDist = cleanQ.length <= 4 ? 1 : 2;
      const fuzzyMatchAr = arTokens.some((tok) => Math.abs(tok.length - cleanQ.length) <= 2 && calculateLevenshtein(tok, cleanQ) <= maxAllowedDist);
      const fuzzyMatchEn = enTokens.some((tok) => Math.abs(tok.length - rawQ.length) <= 2 && calculateLevenshtein(tok, rawQ) <= maxAllowedDist);

      if (fuzzyMatchAr || fuzzyMatchEn) {
        score += 150;
        matchFound = true;
      }
    }

    // 6. تطابق الأعراض والمؤشرات الدلالية
    if (matchingIndicationTerms.length > 0) {
      const pCombined = `${prod.tradeNameAr} ${prod.tradeNameEn} ${prod.genericName}`.toLowerCase();
      if (matchingIndicationTerms.some(([key, terms]) => terms.some((t) => pCombined.includes(t.toLowerCase())))) {
        score += 120;
        matchFound = true;
      }
    }

    // 7. مضاعفة النقاط للأصناف المتوفرة بالفرع (Branch Inventory Prioritization)
    // هذا يضمن صعود الأصناف الموجودة على رفوف الفرع الحالي إلى مقدمة نتائج البحث
    if (hasBranchStock) {
      score += 800; // أسبقية ساحقة للأصناف المتوفرة برصيد فعلي بالفرع
    }

    if (matchFound) {
      scoredResults.push({
        ...prod,
        branchStockCount,
        hasBranchStock,
        searchScore: score
      });
    }
  }

  // ترتيب النتائج تنازلياً حسب درجة المطابقة وأسبقية مخزون الفرع
  scoredResults.sort((a, b) => b.searchScore - a.searchScore);

  return scoredResults;
}

/**
 * 5. فحص التفاعلات الدوائية الخطيرة بالسلة (Drug-Drug Interaction Radar)
 */
export function detectCartDrugInteractions(cartItems = []) {
  if (!cartItems || cartItems.length < 2) return [];

  const foundInteractions = [];
  const activeList = cartItems
    .map((item) => {
      const g = (item.genericName || '').toLowerCase();
      const name = item.tradeNameAr || item.tradeNameEn;
      return { id: item.id, name, generic: g };
    })
    .filter((i) => i.generic);

  CRITICAL_DRUG_INTERACTIONS.forEach((rule) => {
    const [d1, d2] = rule.pair;
    const match1 = activeList.find((i) => i.generic.includes(d1));
    const match2 = activeList.find((i) => i.generic.includes(d2) && i.id !== match1?.id);

    if (match1 && match2) {
      foundInteractions.push({
        ...rule,
        item1: match1.name,
        item2: match2.name,
        timestamp: Date.now()
      });
    }
  });

  return foundInteractions;
}

/**
 * 6. محرك استرجاع وترتيب البدائل الذكية (Smart Substitutes & Profit Engine)
 * يرتب حسب: (هامش الربحية للصيدلية * 0.6) + (أقرب صلاحية بالمخزن * 0.4)
 */
export function findSmartSubstitutes(targetProduct, allProducts = []) {
  if (!targetProduct || !targetProduct.genericName) return [];

  const targetGeneric = normalizePosSearchText(targetProduct.genericName);

  // إيجاد كافة الأدوية التي تشترك في نفس المادة الفعالة (أو جزء منها)
  const matches = (allProducts || []).filter((p) => {
    if (p.id === targetProduct.id) return false;
    const pGeneric = normalizePosSearchText(p.genericName);
    return pGeneric === targetGeneric || pGeneric.includes(targetGeneric) || targetGeneric.includes(pGeneric);
  });

  // حساب درجة الأولوية الذكية لكل بديل
  const scored = matches.map((item) => {
    // هامش الربح النقدي
    const profitMargin = Math.max(0, (item.publicPrice || 0) - (item.costPrice || 0));
    const profitPct = item.publicPrice > 0 ? (profitMargin / item.publicPrice) * 100 : 0;

    // أقرب تاريخ صلاحية متاح بالمخزن
    const batches = item.batches || [];
    let nearestExpiryDays = 9999;
    let totalStock = 0;

    batches.forEach((b) => {
      totalStock += parseFloat(b.qtyBase) || 0;
      if (b.expiryDate) {
        const diff = Math.ceil((new Date(b.expiryDate).getTime() - Date.now()) / (1000 * 60 * 60 * 24));
        if (diff > 0 && diff < nearestExpiryDays) {
          nearestExpiryDays = diff;
        }
      }
    });

    // كلما كانت الصلاحية أقرب (مع عدم انتهائها)، تزيد أولوية البيع للتخلص منها ومنع الخسارة
    const expiryUrgencyScore = nearestExpiryDays <= 120 ? 100 : nearestExpiryDays <= 240 ? 70 : 30;

    // المؤشر المركب النهائي
    const compositeScore = (profitPct * 0.6) + (expiryUrgencyScore * 0.4);

    return {
      ...item,
      profitMargin,
      profitPct: profitPct.toFixed(1),
      totalStock,
      nearestExpiryDays,
      compositeScore
    };
  });

  // فرز تنازلي حسب الدرجة المركبة
  return scored.sort((a, b) => b.compositeScore - a.compositeScore);
}

/**
 * 7. محرك حساب بند السلة واختيار وحدة البيع (علبة / شريط / قرص)
 */
export function calculateCartItemLine(product, unitType = 'base', qty = 1, customDiscount = 0, customItemType = null) {
  const packSize = parseInt(product.packSize || 1, 10);
  const piecesPerSubUnit = parseInt(product.piecesPerSubUnit || 1, 10);
  const publicPrice = parseFloat(product.publicPrice || 0);
  const costPrice = parseFloat(product.costPrice || 0);

  let unitPrice = publicPrice;
  let unitCost = costPrice;
  let unitLabel = product.baseUnit || 'علبة';

  if (unitType === 'sub') {
    // بيع بالشريط
    unitPrice = parseFloat(product.subUnitPrice || (publicPrice / packSize).toFixed(2));
    unitCost = parseFloat((costPrice / packSize).toFixed(2));
    unitLabel = product.subUnit || 'شريط';
  } else if (unitType === 'piece') {
    // بيع بالقرص / الأمبول المفرد
    const totalPiecesInBox = packSize * piecesPerSubUnit;
    unitPrice = parseFloat((publicPrice / totalPiecesInBox).toFixed(2));
    unitCost = parseFloat((costPrice / totalPiecesInBox).toFixed(2));
    unitLabel = 'قرص/وحدة';
  }

  const quantity = Math.max(0.1, parseFloat(qty) || 1);
  const discountPct = Math.min(100, Math.max(0, parseFloat(customDiscount) || 0));

  const rawSubtotal = unitPrice * quantity;
  const discountAmount = (rawSubtotal * (discountPct / 100));
  const lineTotal = Math.max(0, rawSubtotal - discountAmount);

  // احتساب العمولة اللحظية (Spiff) للصيدلي
  const commPct = parseFloat(product.commissionPct || 0);
  const instantCommission = (lineTotal * (commPct / 100));

  // تحديد تصنيف البند (OTC أم روشتة أم طلب عميل)
  const itemType = customItemType || (product.itemType ? product.itemType : (product.isTableDrug || product.isChronic ? 'rx' : 'otc'));

  return {
    productId: product.id,
    tradeNameAr: product.tradeNameAr,
    tradeNameEn: product.tradeNameEn,
    genericName: product.genericName,
    barcode: product.barcode,
    category: product.category,
    unitType,
    unitLabel,
    quantity,
    unitPrice,
    unitCost,
    discountPct,
    discountAmount: parseFloat(discountAmount.toFixed(2)),
    lineTotal: parseFloat(lineTotal.toFixed(2)),
    instantCommission: parseFloat(instantCommission.toFixed(2)),
    isChronic: Boolean(product.isChronic),
    chronicDailyDose: product.chronicDailyDose || 1,
    itemType, // 'otc' | 'rx' | 'customer_order'
    selectedBatch: product.selectedBatch || (Array.isArray(product.batches) && product.batches.length === 1 ? product.batches[0] : null),
    batchNumber: product.selectedBatch?.batchNumber || product.batchNumber || (Array.isArray(product.batches) && product.batches.length === 1 ? (product.batches[0].batchNumber || product.batches[0].batchNo) : null),
    expiryDate: product.selectedBatch?.expiryDate || product.expiryDate || (Array.isArray(product.batches) && product.batches.length === 1 ? (product.batches[0].expiryDate || product.batches[0].expiry_date) : null),
    chosenBatchId: product.selectedBatch?.id || product.chosenBatchId || (Array.isArray(product.batches) && product.batches.length === 1 ? product.batches[0].id : null),
    isProvisionalStock: Boolean(product.isProvisionalStock || product.selectedBatch?.isProvisional),
    packSize,
    piecesPerSubUnit
  };
}

/**
 * 8. فحص تاريخ الصلاحية
 */
export function checkBatchExpiryStatus(expiryDateStr) {
  if (!expiryDateStr) return { isExpired: false, isNearExpiry: false, daysLeft: 999 };
  const expDate = new Date(expiryDateStr);
  const now = new Date();
  const diffDays = Math.ceil((expDate.getTime() - now.getTime()) / (1000 * 60 * 60 * 24));

  if (diffDays <= 0) {
    return { isExpired: true, isNearExpiry: false, daysLeft: diffDays, label: 'منتهي الصلاحية ⛔' };
  }
  if (diffDays <= 120) {
    return { isExpired: false, isNearExpiry: true, daysLeft: diffDays, label: `أوشك على الانتهاء (${diffDays} يوم) ⚠️` };
  }
  return { isExpired: false, isNearExpiry: false, daysLeft: diffDays, label: 'صالح ✅' };
}

/**
 * 9. إنشاء نص رسالة الواتساب التلقائية للأمراض المزمنة (Chronic Refill Template)
 */
export function buildChronicWhatsAppRefillMessage({
  customerName = 'عزيزنا العميل',
  medicationName = '',
  branchName = 'مجموعة الصيدليات',
  branchPhone = ''
}) {
  return `السلام عليكم ورحمة الله وبركاته، أهلاً بك أستاذ ${customerName} 🌸

نود إحاطتكم علماً من ${branchName} بأنه وفقاً لجدول العلاج المعتمد، فإن دواء:
💊 *(${medicationName})*
أوشك على الانتهاء خلال أيام قليلة.

حرصاً منا على استقرار حالتكم الصحية وعدم انقطاع الجرعة، يسعدنا تحضير العبوة الجديدة وإرسالها لكم فوراً مع خدمة التوصيل السريع (الدليفري).

للتأكيد والاستلام، تفضل بالرد على هذه الرسالة أو التواصل معنا على: ${branchPhone} 📞
نسأل الله لكم دوام الصحة والعافية! ❤️`;
}

/**
 * 10. قائمة الأصناف السريعة الأكثر مبيعاً والأدوية الشائعة (Fast OTC & Counter Items)
 */
export const FAST_OTC_CATEGORIES = [
  { id: 'all', label: '🌟 الكل', icon: '⚡' },
  { id: 'pain', label: '💊 مسكنات وحرارة', icon: '🌡️' },
  { id: 'cold', label: '🤧 برد وإنفلونزا', icon: '❄️' },
  { id: 'supplies', label: '🩹 مستلزمات وإسعافات', icon: '💉' },
  { id: 'digestive', label: '👶 جهاز هضمي وأطفال', icon: '🫄' }
];

// مصفوفة الأصناف السريعة الافتراضية فارغة 100% منعاً لوجود أي أصناف أو أرصدة وهمية
export const PHARMA_FAST_OTC_ITEMS = [];

/**
 * استخراج الأصناف السريعة ديناميكياً من الكتالوج الفعلي المدخل فقط
 */
export function getFastOtcItems(catalog = []) {
  if (!Array.isArray(catalog)) return [];
  return catalog.filter(
    (p) => Boolean(p.isFastOtc || p.isQuickItem || p.category === 'otc' || p.is_fast_otc || p.group)
  );
}
