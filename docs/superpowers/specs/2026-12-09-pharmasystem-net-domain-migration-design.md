# وثيقة التصميم المعماري لترحيل النطاق وعزل الـ IP (pharmasystem.net Migration & IP Isolation Design)

**التاريخ:** 2026-12-09  
**الحالة:** مسودة نهائية بانتظار اعتماد المالك للتنفيذ  
**النطاق المستهدف:** `https://pharmasystem.net` (والنطاق الفرعي `www.pharmasystem.net`)  
**النطاق المؤقت الانتقالي:** `https://169-58-214-20.sslip.io`  
**النطاق المُزال نهائياً:** `pharmacore.site` (مع استبداله بـ `pharmasystem.net`)  
**عنوان الخادم (VPS):** `169.58.214.20` (مسموح حصرياً لمسارات أجهزة البصمة ADMS + منفذ SSH 22 للإدارة)

---

## 1. الأهداف والقيود الهندسية (Goals, Non-Goals & Constraints)

### الأهداف
1. تفعيل النطاق الرسمي الجديد `https://pharmasystem.net` بشهادة SSL موثوقة (Let's Encrypt) على كامل المنظومة (الويب، الـ API، Socket.IO، بوابة الواتساب، التحميلات، تطبيق الموبايل Flutter، وتطبيقات سطح المكتب Electron وWinUI 3).
2. إزالة `pharmacore.site` بالكامل من الكود وقواعد البيانات واستبداله بـ `pharmasystem.net` (مع تحديث `pharmacore@instapay` الافتراضي في الكود إلى `pharmasystem@instapay` مع الحفاظ على السجل الحي المخصص في قاعدة البيانات `ahmedka7led@instapay` دون مساس).
3. تشغيل **انتقال ثنائي النطاق بدون أي انقطاع (Zero-Breakage Dual-Domain)**:
   - المتصفح الذي يزور `https://169-58-214-20.sslip.io` (المسارات غير الـ API) يُحوَّل تلقائياً (`302` مؤقتاً أثناء الفترة الانتقالية) إلى `https://pharmasystem.net`.
   - مسارات `/api/`, `/socket.io/`, `/whatsapp/`, `/downloads/` تبقى فعالة على الدومينين معاً مؤقتاً لحين تحديث تطبيقات الأندرويد والويندوز لدى كافة الموظفين والفروع.
4. **منع الدخول عبر الـ IP `169.58.214.20` نهائياً** على المنافذ `80` و`443` و`5000` للويب والـ API والواتساب، مع **إبقاء التعامل بالـ IP حصرياً لأجهزة البصمة الحيوية (ZKTeco ADMS)** على المنفذين `80` و`5000` (لأن الفروع تستخدم مزيجاً من المنفذين)، وإبقاء منفذ SSH `22` للإدارة بالمفتاح `vps-p-spark-1803.pem`.
5. عدم التأثير على سيرفر وجلسات الواتساب (`hr-whatsapp-server`) أو انقطاع البصمات أو بيانات قاعدة البيانات الحية.

### خارج النطاق حالياً (Non-Goals)
- تفعيل Wildcard Subdomains (`*.pharmasystem.net`) في DNS/SSL الآن (مؤجل لمرحلة لاحقة بناءً على قرار المالك باستخدام الجذر حالياً).
- تعديل أو إزالة سجلات الأرشيف التاريخية (`GEMINI.md` changelog القديم، ومجلد `scratch/`، والخطط المؤرشفة).

---

## 2. حالة DNS والبنية الحية المرصودة (Verified Live State)

- **التحقق من DNS (`nslookup`):**
  - `pharmasystem.net` → `169.58.214.20` (`A` TTL `300`)
  - `www.pharmasystem.net` → `pharmasystem.net` (`CNAME` TTL `300`) → `169.58.214.20`
  - لا توجد سجلات `AAAA` متعارضة ولا سجلات `A` مكررة.
- **الحالة الحية على الـ VPS:**
  - الحاويات النشطة: `hr-postgres` (`127.0.0.1:5432`), `hr-redis` (`127.0.0.1:6379`), `hr-whatsapp-server` (`127.0.0.1:3100`), `hr-backend-server` (`0.0.0.0:5000` ← ثغرة تتطلب الإغلاق).
  - جدار الحماية UFW يسمح بـ `22`, `80`, `443`, `5000`.
  - الشهادة الحالية: `169-58-214-20.sslip.io` صالحة في `/etc/letsencrypt/live/169-58-214-20.sslip.io/`.
- **الحالة الحية في PostgreSQL:**
  - `system_auth_settings.root_domain` = `169-58-214-20.sslip.io`
  - `system_companies.vps_server_url` = `https://169-58-214-20.sslip.io` (لشركتي `MAIN-001` و`CO-5877`)
  - `app_settings` (`pharmacy-tracker-data`) يحتوي `systemUrl` و`gmailConfig.systemUrl` على `https://169-58-214-20.sslip.io` و`waServerLanUrl` على `https://63-183-147-199.sslip.io/whatsapp`.
  - `system_invoice_settings` و`system_payment_methods` تحتوي بيانات حية مخصصة (`PharmaSystem SaaS Solutions`, `ahmed.kahled.15.11.2000@gmail.com`, `ahmedka7led@instapay`) — **تُحفظ كما هي دون استبدال**.
  - `app_attachments` لا تحتوي أي روابط `sslip.io` أو `169.58.214.20` (`count = 0`).

---

## 3. المعمارية المعتمدة (Target Architecture & Approaches)

### أ. عزل المنفذ `5000` وحجب الـ IP في Nginx + Docker
تمت المفاضلة بين طريقتين لعزل المنفذ `5000` مع الحفاظ على عمل أجهزة البصمة (`80` و`5000`):
- **البديل 1:** إبقاء Node على `0.0.0.0:5000` مع Middleware في Express لرفض الطلبات غير الـ ADMS. (عيب: يصل الترافيك غير المصرح إلى Node.js نفسها).
- **البديل 2 (المعتمد):** ربط حاوية `hr-backend-server` في Docker على **`127.0.0.1:5001:5000`** (معزول تماماً عن الإنترنت)، وجعل **Nginx** يستمع على:
  1. **المنفذ `5000`:** يسمح فقط لـ `127.0.0.1` بالوصول الكامل (للحفاظ على عمل سكربتات النشر وفحص الصحة المحلي `127.0.0.1:5000/api/health`)، وللعالم الخارجي عبر الـ IP **حصرياً** بمسارات البصمة `^/(iclock|cdata|getrequest|devicecmd|fdata|ping|querydata)`، ويغلق الاتصال فوراً (`return 444;`) على أي مسار آخر (`/api/*`, `/`, إلخ).
  2. **المنفذ `80` (كتلة `default_server` للـ IP وأي Host غير معروف):** تسمح بـ `/.well-known/acme-challenge/` ومسارات البصمة ADMS فقط، وترفض أي طلب آخر بـ `return 444;` (بدون تحويل إلى HTTPS!).
  3. **المنفذ `443` (كتلة `default_server` للـ IP وأي Host غير معرف):** ترفض المصافحة أو الطلب بـ `ssl_reject_handshake on;` / `return 444;`، بحيث لا يُفتح الموقع ولا الـ API ولا الواتساب أبداً عبر `https://169.58.214.20`.
  4. **كتلة `pharmasystem.net` و`www.pharmasystem.net` (80 → 301 HTTPS، 443 → الخدمة الكاملة):** شهادة SSL جديدة من Certbot، ترويسات أمان، وتوجيه `www.pharmasystem.net` → `pharmasystem.net`.
  5. **كتلة `169-58-214-20.sslip.io` المؤقتة (80 → 301 HTTPS، 443 → Zero-Breakage):**
     - مسارات `/api/`, `/socket.io/`, `/whatsapp/`, `/downloads/` + مسارات البصمة تخدم وتعمل طبيعياً مؤقتاً.
     - جميع طلبات صفحات المتصفح الأخرى (`/`, `/employee`, `/admin`, إلخ) تُحوَّل بـ `return 302 https://pharmasystem.net$request_uri;` (استخدام `302` بدل `301` خلال فترة الترحيل يمنع تخزين المتصفح لإعادة التوجيه بشكل دائم قبل انتهاء الاختبار).

### ب. عدم تأثر نظام وسيرفر الواتساب
- الاتصال بين `hr-backend-server` و`hr-whatsapp-server` يتم داخلياً عبر شبكة Docker (`http://hr-whatsapp-server:3100` و`http://127.0.0.1:3100`)، وملفات جلسة Baileys محفوظة في Docker Volume (`whatsapp-auth-data`)، ولن يتم المساس بها.
- ستبقى بوابة `/whatsapp/` في واجهة الإدارة تعمل عبر HTTPS على `pharmasystem.net` (ومؤقتاً على `169-58-214-20.sslip.io`).
- روابط القرار الفوري المرسلة في رسائل الواتساب الجديدة ستصدر تلقائياً بنطاق `https://pharmasystem.net`، بينما روابط الرسائل القديمة المرسلة مسبقاً ستظل تعمل مؤقتاً عبر `169-58-214-20.sslip.io/api/...`.

### ج. الترحيل الصامت للمستخدمين الحاليين (Silent Client Migration)
1. **واجهة الويب (`src/utils/systemUrlHelper.js`, `apiClient.js`, `socketClient.js`):**
   - تحديث `DEFAULT_PRODUCTION_URL` والافتراضيات إلى `https://pharmasystem.net`.
   - تنظيف `localStorage` تلقائياً عند التشغيل من `169-58-214-20.sslip.io`, `169.58.214.20`, `pharmacore.site`, و`63.183.147.199` إلى `https://pharmasystem.net`.
   - في `index.html`: إزالة الإحالة للـ `sslip.io` وتحويل الـ IP الاحتياطي (إن وجد) إلى `https://pharmasystem.net`.
2. **تطبيق الهاتف Flutter (`pharma_employee_app/`):**
   - تحديث `ApiClient.defaultOrigin` إلى `'https://pharmasystem.net'`.
   - إضافة دالة ترحيل صامت في `ApiClient` / `DeviceProvisioningService` عند التهيئة: إذا كانت القيمة المخزنة في `provisioned_api_base_url` داخل `FlutterSecureStorage` تحتوي على `169-58-214-20.sslip.io` أو `169.58.214.20` أو `pharmacore.site`، يتم تحديثها تلقائياً إلى `https://pharmasystem.net` (أو نفس الـ subdomain على `pharmasystem.net`) مع تحديث `baseUrl` وحفظها دون الحاجة لإعادة مسح QR!
   - تحديث رقم الإصدار وبناء وتوقيع APK جديد ونشره لتوزيعه تلقائياً عبر التحديث التلقائي داخل التطبيق.

### د. توحيد تغييرات الأنظمة كافة
- **البيئة والنشر:** `.env`, `docker-compose.yml`, `scripts/docker-compose.new-vps.yml`, `vercel.json`, `scripts/nginx-pharma-new.conf`, وسكربتات الفحص/النشر النشطة.
- **الخادم (`server/`):** `hr-backend.js`, `outstock-procurement-wa-control.js`, `request-whatsapp-notifier.js`, `saas-manager.js`, `code-server-auditor.js`, `error-sentinel.js` (وترك `biometric-manager.js` على الـ IP `169.58.214.20` لأجهزة البصمة مع إزالة `sslip.io` من نصوص ملفات USB).
- **واجهة الويب (`src/`):** كافة المكونات والمرافق المحددة في الفحص، مع إبقاء حقول وإرشادات ماكينة البصمة في `BiometricDevicesCard.jsx` على `169.58.214.20` فقط وإزالة `sslip.io` من `zkhost.cfg` و`adms_config.ini`.
- **تطبيقات الويندوز وحارس البصمة:** `electron/main.cjs` (تحديث رابط الويب/API إلى `https://pharmasystem.net` وإزالة fallback الـ `http://169.58.214.20:5000/api/settings` مع إبقاء proxy البصمة على الـ IP)، و`src-windows/` (`ApiClient.cs`, `MainWindow.xaml.cs`, `InstallerEngine.cs`, `SeederTests.cs`)، و`scripts/biometric_branch_sentinel.mjs` و`tools/biometric-sentinel/`.
- **قاعدة البيانات الحية وRedis:** نسخة احتياطية كاملة أولاً، ثم تحديث `system_auth_settings`, `system_companies`, `app_settings`, وتحديث مفاتيح Redis (`hr:settings:*`).

---

## 4. مصفوفة التحقق (Verification Plan)
1. **اختبارات محلية:** `node --check`، اختبارات `tests/*.mjs`، `npx oxlint --quiet src`، `vite build`، `dart analyze` و`flutter test`، واختبارات C# إن أمكن.
2. **اختبارات السيرفر الحي (`curl` + `playwright-cli`):**
   - `https://pharmasystem.net` و`https://www.pharmasystem.net` (توجيه) + شهادة SSL صالحة + `/api/health` + `/whatsapp/health` + Socket.IO + تحميل APK.
   - `https://169-58-214-20.sslip.io/` يعيد `302` إلى `https://pharmasystem.net/`، بينما `https://169-58-214-20.sslip.io/api/health` يعيد `200 OK`.
   - `http://169.58.214.20/`, `https://169.58.214.20/`, `http://169.58.214.20/api/health`, `http://169.58.214.20:5000/`, `http://169.58.214.20:5000/api/health` **تُرفض جميعها (فشل اتصال / 444)**.
   - `http://169.58.214.20/iclock/cdata?SN=TEST` و`http://169.58.214.20:5000/iclock/cdata?SN=TEST` **تعمل وتستجيب `200 OK`** لأجهزة البصمة.
