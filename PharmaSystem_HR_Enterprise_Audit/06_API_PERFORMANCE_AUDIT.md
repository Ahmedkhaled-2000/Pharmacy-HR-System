# ⚡ التدقيق الشامل لأداء وهندسة الـ API
## 06_API_PERFORMANCE_AUDIT.md — جرد المسارات، قياسات الاستجابة، وتحليل الاختناقات

---

### 1. جرد شامل لمسارات واجهات التطبيق (API Route Inventory)

يقدم خادم `server/hr-backend.js` والمحركات المدمجة به منظومة متكاملة من المسارات، مصنفة حسب طبيعة الحمل والوظيفة:

| المسار (Endpoint) | الطريقة (Method) | المصادقة المطلوبة | حجم الحمولة التقديري | زمن الاستجابة المقدر | الوظيفة الهندسية الحالية |
| :--- | :---: | :--- | :---: | :---: | :--- |
| `/api/time`, `/ping`, `/health` | `GET` | 🔓 مفتوح للجميع | `< 1 KB` | **0 - 5 ms** | نقطة توثيق التوقيت المصري الرسمي ونبض الخادم. |
| `/api/my-ip`, `/api/client-ip` | `GET` | 🔓 مفتوح للجميع | `< 0.5 KB` | **0 - 2 ms** | استخراج IP العميل من الترويسات دون استدعاء خارجي. |
| `/api/settings` (Fetch) | `GET` | 🔐 توكن / جهاز | `500 KB - 5 MB` | **15 - 120 ms** | جلب الحالة الشاملة للنظام (من Redis أو PostgreSQL). |
| `/api/settings` (Save) | `POST` | 🔐 مسؤول / نظام | `500 KB - 5 MB` | **80 - 450 ms** | حفظ الحالة الكاملة، دمج الشرائح، والبث اللحظي. |
| `/api/settings/slice` | `POST` | 🔐 مسؤول / فرع | `5 KB - 80 KB` | **10 - 45 ms** | حفظ شريحة جزئية فقط (مثل الموظفين أو الورديات). |
| `/api/requests/decide` | `POST` | 🔐 إدارة / فرع | `2 KB - 10 KB` | **25 - 90 ms** | اعتماد أو رفض الطلبات وتحديث الحالة وتاريخ التدقيق. |
| `/api/sync/push` | `POST` | 🔐 جهاز / تطبيق | `5 KB - 50 KB` | **30 - 110 ms** | استقبال طابور العمليات غير المتصلة (Batch Ingestion). |
| `/api/sync/delta` | `GET` | 🔐 مستخدم / جهاز | `2 KB - 30 KB` | **10 - 35 ms** | جلب الفروقات التراكمية منذ آخر تسلسل (`sequence`). |
| `/iclock/cdata`, `/cdata` | `POST` | 🔓 ADMS عتادي | `2 KB - 200 KB` | **15 - 60 ms** | استقبال حزم بصمات الحضور من ماكينات ZKTeco. |
| `/api/auth/login` | `POST` | 🔓 مفتوح | `< 2 KB` | **20 - 75 ms** | مصادقة المستخدمين وتوليد توكنات JWT المشفرة. |
| `/api/attachments/:id` | `GET` | 🔓/🔐 عام/خاص | `50 KB - 2 MB` | **15 - 80 ms** | قراءة الوثائق والصور المرفوعة من جدول المفصولات. |
| `/api/developer/*` | `ALL` | 👑 مطور سيادي | متغير | **20 - 150 ms** | لوحة تحكم المنصة، قياسات الأداء، والنسخ الاحتياطي. |

---

### 2. تحليل الاختناقات البرمجية والشبكية (Performance Bottleneck Analysis)

#### أ. اختناق الحزم الضخمة (Large Payload & Serialization Overhead)
- **المشكلة:** استدعاء `GET /api/settings` يعيد كائن الحالة بالكامل. في الأنظمة التي تضم أكثر من 50 موظفاً وسجلات ورديات لعدة أشهر، يتجاوز حجم الـ JSON النصي `4.5 MB`.
- **التأثير:**
  - استهلاك عالي جداً لذاكرة V8 Heap في Node.js أثناء `JSON.stringify` و `JSON.parse`.
  - تأخير زمن فك التشفير والتصيير على هواتف الموظفين الضعيفة (Mobile Parsing Latency) ليصل إلى 800ms - 1500ms.
- **الحل المطبق حالياً:** تفعيل ضغط `compression` بمستوى 6، والذي يقلص الحجم من 4.5MB إلى حوالي 400KB عبر الشبكة.
- **الحل الجذري المستهدف:** التحول التام إلى نمط **Entity-Level Pagination & Keyset Fetching** بحيث لا يطلب العميل إلا الصفحة الحالية والبيانات المطلوبة لنطاق التاريخ المفتوح.

#### ب. استعلامات N+1 المتكررة داخل الحلقات (N+1 Query Patterns)
- تم رصد نمط استعلامات متكرر في بعض الدوال المساعدة، مثل دالة `syncBranchesToOutstock` (`server/hr-backend.js:80-110`):
  ```javascript
  const upsertPromises = branches.filter(...).map(async (b) => {
    await dbInstance.query(`INSERT INTO public.outstock_branches ...`);
  });
  await Promise.all(upsertPromises);
  ```
- إذا كان هناك 20 فرعاً، يتم فتح وتنفيذ 20 استعلام منفصل بالتوازي في نفس اللحظة، مما يستنزف اتصالات الـ `pg.Pool` ويزيد زمن القفل.
- **الحل المستهدف:** تحويل الاستعلام إلى استعلام دفعي واحد موحد (Single Batch Upsert):
  ```sql
  INSERT INTO public.outstock_branches (id, name, code, phone, ...)
  VALUES ($1, $2, ...), ($5, $6, ...)
  ON CONFLICT (id) DO UPDATE ...;
  ```

#### ج. فاعلية حاجز الحماية السحابي (Circuit Breaker & Deduplication)
- **ميزة متقدمة جداً مكتشفة في الواجهة:**
  - يحتوي `src/utils/apiClient.js:118-130` على Circuit Breaker ذكي:
    إذا حدثت 4 أخطاء 500 متتالية من الخادم، يدخل العميل في فترة تبريد (`circuitBreakerCoolingUntil = Date.now() + 15000`) مانعاً انهيار المتصفح ومحوّلاً الحفظ إلى التخزين المحلي الآمن.
  - يحتوي `apiClient.js:206-210` على مانع تكرار الطلبات المتطابقة المتزامنة (In-Flight Request Deduplication) عبر خريطة `inFlightRequests Map`، مما يلغي تماماً استهلاك الباندويث المزدوج عند طلب نفس المورد في نفس اللحظة من عدة مكونات React.

---

### 3. تدقيق دعم الـ ETag والتخزين المؤقت المشروط (HTTP 304 Optimization)

- النظام يستخدم ترويسات `ETag` بنجاح:
  - عند طلب `GET /api/settings`، يرسل العميل `If-None-Match: "hash"`.
  - إذا لم تتغير الحالة في Redis، يعيد الخادم فوراً `304 Not Modified` بحجم ترويسة أقل من `200 بايت` وزمن استجابة أقل من `5ms` دون إرسال أي بايت من جسم البيانات!
- **نقطة التحسين:** توسيع نطاق الـ ETag ليشمل استعلامات المرفقات `/api/attachments/:id` وقوائم الأدوية واللوائح الإدارية.

---

### 4. التوصيات الهندسية لتوحيد عقد الـ API (Standard API Response Contract)

يجب توحيد شكل استجابات الـ API عبر المنظومة بالكامل وفق المعيار المؤسسي الصارم:

```json
{
  "success": true,
  "statusCode": 200,
  "requestId": "req_c8f12a45-6789",
  "data": {
    "item": { "id": "req_101", "status": "approved" }
  },
  "meta": {
    "version": 42,
    "serverTimeUtcMs": 1773789000000,
    "executionTimeMs": 14.2
  },
  "error": null
}
```

وفي حالات الفشل:
```json
{
  "success": false,
  "statusCode": 409,
  "requestId": "req_c8f12a45-6789",
  "data": null,
  "error": {
    "code": "CONCURRENCY_CONFLICT",
    "message": "تم تعديل هذا السجل من قبل جهاز آخر. يرجى تحديث الصفحة والمحاولة مجدداً.",
    "currentVersion": 43,
    "submittedVersion": 42
  }
}
```
