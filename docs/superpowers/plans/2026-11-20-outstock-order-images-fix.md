# خطة الإصلاح الشامل والجذري لمشكلة عدم ظهور صور طلبات الأوت ستوك (Outstock Order Images Fix)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** القضاء الجذري والنهائي على مشكلة أيقونة الصور المعطلة (Broken Image) في منظومة نواقص الأدوية والطلبات (Outstock)، وتأمين دورة حياة الصور من الإرسال والحفظ والتعديل حتى العرض والمعاينة الفورية بكفاءة وسرعة فائقة وبدون أي فقد للبيانات.

**Architecture:**
- **حماية البيانات عند التعديل (Anti-Overwrite Protection):** منع خوادم النظام من استبدال وتخزين الروابط الوهمية (`/api/outstock/...`) بدلاً من بيانات الصور الأصلية عند تعديل الطلب أو إعادة حفظه.
- **محرك خادم مرن للصور (Universal Image Streamer & Resolver):** دعم جميع صيغ الصور سواء كانت Data URLs (`data:image/...;base64,...`)، أو Base64 خام بدون ترويسة (`/9j/...` القادمة من كاميرا الموبايل وفلاتر)، أو روابط خارجية (`http/https`)، مع القدرة الذاتية على تتبع الروابط المتسلسلة والمجمعة.
- **استجابة بصرية احترافية بديلة (Fallback SVG Streamer):** عند عدم توفر الصورة أو تلفها تاريخياً، إرجاع صورة SVG تفاعلية أنيقة مصممة طبياً بدلاً من 404، مع إضافة معالج أخطاء دفاعي بالواجهة (`onError`) ومؤشر تحميل تفاعلي.

**Tech Stack:** Node.js (Express), PostgreSQL (pg), React 18, Vite, Flutter (Dart).

---

## 1. 🔍 التحليل الجذري الموثق بالأدلة (Root Cause Analysis)

من خلال الفحص الحي لقاعدة البيانات وسيرفر الإنتاج VPS وسورس كود النظام، تم رصد الأسباب الجذرية الدقيقة التالية:

### السبب 1: استبدال وتدمير بيانات الصورة عند تعديل الطلب (Overwritten on Edit)
1. عند استعلام الطلبات من الواجهة (`GET /api/outstock/orders` أو `GET /api/outstock/procurement/aggregated`)، يقوم السيرفر بتحويل مسار الصورة الحقيقي من الـ Base64 إلى مسار خفيف افتراضي:
   ```sql
   CASE 
     WHEN i.image_url LIKE 'http%' THEN i.image_url
     ELSE ('/api/outstock/order-items/' || i.id || '/image')
   END as image_url
   ```
2. عند فتح الطلب لتعديل صنف أو كمية في واجهة الفرع (`NewCustomerOrderModal.jsx`) أو إعادة إرساله عبر مسار `PUT /api/outstock/orders/:id`:
   - ترسل الواجهة قائمة الأصناف وبها الرابط الافتراضي: `imageUrl: '/api/outstock/order-items/item_1794939571152_lqvko0/image'`.
   - يقوم مسار التعديل في `server/outstock-manager.js` بحذف البنود القديمة بالكامل (`DELETE FROM public.outstock_order_items WHERE order_id = $1`).
   - يقوم بإنشاء بنود جديدة بـ IDs جديدة (`item_1794939680101_45g147`)، ويخزن في عمود `image_url` الرابط النصي للبند القديم المحذوف!
   - بذلك فُقدت بيانات الصورة الأصلية، وأصبح عمود `image_url` يشير إلى مسار بند وهمي محذوف من قاعدة البيانات.

### السبب 2: رفض مسارات الـ API في خدمة الصور ورمي خطأ 404
1. مسار خدمة الصور في السيرفر:
   ```javascript
   app.get('/api/outstock/order-items/:id/image', async (req, res) => {
     ...
     if (raw.startsWith('data:image/')) { ... }
     if (raw.startsWith('http://') || raw.startsWith('https://')) { return res.redirect(raw); }
     return res.status(404).send('Invalid Image');
   });
   ```
2. إذا كان الحقل في قاعدة البيانات يحمل مساراً مثل `/api/outstock/order-items/...` (كما حدث في صنف سيرافي بالصورة)، فإن السيرفر يرفضه فوراً ويعيد `404 Invalid Image`.
3. لا توجد آلية تتبع تلقائي (Recursive Resolver) لاستخراج الصورة من البند المشار إليه أو من الطلب الرئيسي أو من الكتالوج.

### السبب 3: حساسية فحص الـ Regex واستبعاد Base64 الخام القادم من الهاتف
1. تطبيق الهاتف (Flutter) يرسل أحياناً صورة الكاميرا كـ Base64 خام نقي (`base64Encode(bytes)`) يبدأ مباشرة بـ `/9j/...` بدون الترويسة `data:image/jpeg;base64,`.
2. الفحص في السيرفر يشترط حصراً `raw.startsWith('data:image/')` مع Regex غير مزود بمعدل `dotAll (/s)`، فإذا احتوت الصورة على أسطر جديدة أو لم تبدأ بـ `data:image/`، تفشل الاستجابة فوراً ويرجع السيرفر 404.

### السبب 4: غياب معالجة الخطأ البصرية في واجهة المشتريات (Missing Fallback UI)
1. في [ProcurementOrdersTab.jsx](file:///i:/Project/HR%20last/HR%20New/src/components/outstock/procurement/ProcurementOrdersTab.jsx#L2478-L2488)، يتم تصيير وسم `<img src={previewOrderImageUrl} alt="صورة طلب العميل" />` بدون أي دالة `onError` أو حالة بديلة (Fallback State).
2. عندما يرجع السيرفر 404، يظهر للمستخدم أيقونة الصورة المكسورة للمتصفح مع نص "صورة طلب العميل" تماماً كما ظهر في لقطة الشاشة.

---

## 2. 🗺️ خطة العمل التنفيذية خطوة بخطوة (Actionable Implementation Plan)

### المهمة 1: تأمين مسارات التعديل والحفظ بالباك إند ومنع تخزين الروابط الوهمية
**الملفات المعنية:**
- تعديل: `server/outstock-manager.js` (في مسارات `POST /api/outstock/orders` و `PUT /api/outstock/orders/:id` ومسارات التعديل الأخرى).

- [ ] **الخطوة 1.1:** إضافة دالة تطهير وفحص ذكية للصور `sanitizeImageForStorage(newImg, existingImg)`:
  - إذا كان `newImg` يبدأ بـ `/api/outstock/`: يتم رفض تخزينه كنص، والاحتفاظ بالقيمة الأصلية المخزنة `existingImg`.
  - إذا كان `newImg` يبدأ بـ Base64 خام بدون ترويسة (`/9j/` أو `iVBOR` أو `UklGR`): يتم تطبيعه تلقائياً وإضافة `data:image/jpeg;base64,` أو `data:image/png;base64,`.
  - إذا كان `newImg` نصاً فارغاً وتم إرسال صورة مسبقة مع عدم طلب الحذف الصريح: الاحتفاظ بالصورة الأصلية للبند.
- [ ] **الخطوة 1.2:** في `PUT /api/outstock/orders/:id`، الاحتفاظ ببيانات الصور للأصناف في خريطة ذاكرة `existingItemsImageMap` قبل تنفيذ أي استعلام حذف أو تعديل، بحيث ترث البنود المعدلة صورها الحقيقية بدلاً من فقدانها.

---

### المهمة 2: تطوير خدمة بث الصور الذكية وحل الروابط التلقائي (Universal Image Resolver)
**الملفات المعنية:**
- تعديل: `server/outstock-manager.js` في المسارين:
  - `GET /api/outstock/orders/:id/image`
  - `GET /api/outstock/order-items/:id/image`

- [ ] **الخطوة 2.1:** فك القيود وتوسيع معالج الـ Base64:
  - دعم جميع أنواع `data:image/...;base64,...` حتى لو احتوت على مسافات أو أسطر جديدة أو بارامترات إضافية (`replace(/\s/g, '')`).
  - دعم Base64 الخام مباشرة دون اشتراط ترويسة.
- [ ] **الخطوة 2.2:** تتبع الروابط المتسلسلة (Self-Referential Resolver):
  - إذا كانت القيمة المخزنة تبدأ بـ `/api/outstock/order-items/:targetId/image` أو `/api/outstock/orders/:orderId/image`، يقوم السيرفر بالبحث عن صورة `targetId` أو صورة الطلب التابع له تلقائياً واستخراجها.
- [ ] **الخطوة 2.3:** استجابة SVG احترافية (Graceful SVG Fallback):
  - في حال تعذر العثور التام على الصورة تاريخياً (كما في الصنف المحذوف)، يتم إرجاع صورة متجهة طبية (SVG) عالية الجودة بدقة `HTTP 200` مع ترويسة `Content-Type: image/svg+xml; charset=utf-8` توضح اسم الصنف وتنبيه: `📷 صورة الروشتة/الصنف غير متوفرة أو تمت أرشفتها` بدلاً من الخطأ 404 والأيقونة المعطلة.

---

### المهمة 3: معالجة البيانات التاريخية المتأثرة بقاعدة البيانات (Data Patching)
**الملفات المعنية:**
- إنشاء: `scripts/heal_outstock_images.cjs`

- [ ] **الخطوة 3.1:** فحص كافة السجلات في جدولي `public.outstock_orders` و `public.outstock_order_items` التي تحتوي على روابط نسبية تبدأ بـ `/api/outstock/`.
- [ ] **الخطوة 3.2:** ربط كل سجل بالصورة الأصلية إن وجدت في الطلب أو بالكتالوج الرئيسي للأدوية ومستحضرات التجميل، وتعيين قيمة سليمة أو بديلة لتنظيف قاعدة البيانات بنسبة 100%.

---

### المهمة 4: تطوير واجهة المعاينة (Lightbox) في شاشات المشتريات
**الملفات المعنية:**
- تعديل: `src/components/outstock/procurement/ProcurementOrdersTab.jsx`
- تعديل: `src/components/outstock/owner/OwnerProcurementRespondedOrdersTab.jsx`

- [ ] **الخطوة 4.1:** تزويد نافذة المعاينة بحالة تحميل (`isLoadingImage`) وحالة خطأ (`imageError`).
- [ ] **الخطوة 4.2:** تزويد وسم `<img />` بمعالج `onError` يعرض كارت بديل أنيق يوضح بيانات الطلب والفرع مع خيار (إعادة المحاولة 🔄) أو (فتح الرابط في نافذة جديدة ↗️).
- [ ] **الخطوة 4.3:** توفير زر نسخ رابط الصورة وزر تنزيل الصورة المباشر.

---

### المهمة 5: التحقق والاختبارات الشاملة والنشر على خادم الإنتاج VPS
- [ ] **الخطوة 5.1:** إنشاء ملف اختبار للتحقق من تدفق الصور `tests/outstock_images_resilience_test.mjs`.
- [ ] **الخطوة 5.2:** فحص الكود الشامل عبر `oxlint` للتأكد من **صفر أخطاء (0 Errors)**.
- [ ] **الخطوة 5.3:** بناء حزمة الإنتاج الرسمية `npm run build`.
- [ ] **الخطوة 5.4:** رفع ونشر التحديثات على سيرفر الإنتاج VPS (`169.58.214.20`) وتأكيد عمل الخدمة.
- [ ] **الخطوة 5.5:** تحديث ملف `GEMINI.md` بسجل التغييرات المعتمد.

---

## 3. 🎯 معايير النجاح والقبول (Acceptance Criteria)
1. اختفاء كامل ومطلق لأيقونة الصورة المعطلة (Broken Image) في نافذة المعاينة لكافة الطلبات.
2. عند تعديل أي طلب من الفروع أو المشتريات، تظل الصور الأصلية محفوظة ومحمية 100% دون أن يتم استبدالها بروابط نصية وهمية.
3. دعم تلقائي للصور المرفوعة من الموبايل أو الويب بكافة التنسيقات (Base64 نقي أو Data URL أو روابط مباشرة).
4. اجتياز جميع اختبارات الفحص والبناء بدون أي تحذيرات أو أخطاء.
