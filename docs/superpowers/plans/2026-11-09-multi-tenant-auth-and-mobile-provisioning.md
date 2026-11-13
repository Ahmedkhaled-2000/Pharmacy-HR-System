# خطة المعمارية العبقرية لإدارة وتوجيه الشركات وتطبيق الأندرويد (Hybrid Multi-Tenant & Fleet Provisioning Engine)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** بناء وتفعيل منظومة المصادقة السحابية الهجينة متعددة المؤسسات (Hybrid Multi-Tenant Routing Engine) مع تخصيص الدومينات الفرعية، ولوحة تحكم شاملة لأسطول تطبيقات الأندرويد (Android Fleet Control) في صفحة المطور، وتدفق التهيئة الذكي لمرة واحدة (One-Time Provisioning via QR / Short Code / Magic Link).

**Architecture:** محرك توجيه خادم ذكي (Smart Tenant Resolver Middleware) في Node.js Express يفحص الترويسات والدومين الفرعي ورقم الهاتف وكود الشركة ديناميكياً مع عزل بيانات كل مستأجر بنسبة 100%، مقترناً بلوحة تحكم للمطور للتحكم في سياسات الأندرويد وتخصيص الدومينات وتوليد أكواد التهيئة السريعة، مع ترقية تطبيق Flutter ليعتمد التهيئة لمرة واحدة وحفظها في `Android KeyStore / FlutterSecureStorage`.

**Tech Stack:** 
- **Backend:** Node.js (Express), PostgreSQL (Supabase), Redis, Socket.io, Crypto (AES-256-GCM / SHA-256).
- **Web Frontend:** React 18, Vite, Tailwind CSS, Lucide Icons, Canvas QR Generator.
- **Mobile App:** Flutter 3.47 / Dart 3.13, FlutterSecureStorage, Mobile Scanner / QR, App Links / Deep Linking, Riverpod.

---

## القيود العامة ومعايير الجودة (Global Constraints)
1. الحفاظ على سلامة التدقيق المحاسبي الموحد بنسبة 100% لكافة الصيدليات الـ 31 (`node scripts/verify_all_screens_complete.mjs`).
2. الحفاظ التام على خلو كود Flutter من أي أخطاء أو تحذيرات (`flutter analyze` = 0 issues).
3. الفحص النحوي لكود الويب والسيرفر خالي من أي أخطاء (`npx oxlint` = 0 errors).
4. عدم كسر أي عميل قائم حالياً (Backward Compatibility)؛ الحساب الافتراضي الرئيسي يعمل كالمعتاد بدون أي انقطاع.
5. الأمان المطلق: عدم تسريب أي بيانات بين شركتين تحت أي ظرف حتى في حالات تطابق الأكواد وأرقام المرور.

---

## قائمة المهام التنفيذية (Task Breakdown)

### Task 1: ترقية قاعدة البيانات وهندسة جداول التوجيه وسجلات التهيئة السحابية
**Files:**
- Modify: `server/saas-manager.js`
- Modify: `server/hr-backend.js`

- [ ] إنشاء جدول إعدادات المصادقة السيادية `public.system_auth_settings`:
  - `company_code_mode` ('smart' | 'required' | 'hidden')
  - `enable_phone_global_login` (boolean)
  - `enable_workspace_switcher` (boolean)
  - `enable_subdomain_routing` (boolean)
  - `enable_mobile_tenant_binding` (boolean)
  - `root_domain` (default: 'pharmacore.site')
- [ ] إضافة أعمدة جديدة لجدول الشركات `public.system_companies`:
  - `subdomain` (VARCHAR(100) UNIQUE NULL)
  - `custom_cname` (VARCHAR(150) UNIQUE NULL)
  - `pairing_short_code` (VARCHAR(20) UNIQUE NULL)
  - `android_fleet_policies` (JSONB NOT NULL DEFAULT: `{ "force_kiosk": false, "enforce_geofence": false, "geofence_radius_meters": 150, "allow_offline_punches": true, "session_timeout_hours": 720, "min_app_version": "2.5.0", "block_rooted_devices": true, "wipe_on_tamper": false }`)
  - `primary_brand_color` (VARCHAR(20) DEFAULT '#0d9488')
- [ ] إنشاء جدول أجهزة الأندرويد المسجلة بالمنظومة `public.system_mobile_devices`:
  - `id` (VARCHAR(100) PRIMARY KEY)
  - `company_id` (VARCHAR(50) NOT NULL REFERENCES system_companies(id))
  - `device_fingerprint` (VARCHAR(255) NOT NULL)
  - `device_model` (VARCHAR(150))
  - `app_version` (VARCHAR(50))
  - `branch_id` (VARCHAR(50) NULL)
  - `status` ('active' | 'blocked' | 'wiped')
  - `last_seen_at` (TIMESTAMPTZ)
  - `paired_at` (TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP)
  - `pairing_method` ('qr' | 'short_code' | 'deep_link')

---

### Task 2: بناء محرك التوجيه الذكي ومسارات التهيئة في الباك إند
**Files:**
- Modify: `server/hr-backend.js`
- Modify: `server/saas-manager.js`

- [ ] بناء ميدلوير التوجيه الذكي `tenantRoutingMiddleware`:
  - فحص اسم النطاق `req.hostname`: إذا كان ينتهي بـ `.pharmacore.site`، استخراج الـ `subdomain` ومطابقته في `system_companies`.
  - فحص ترويسات `x-company-code` أو `x-company-id` أو `x-pairing-code`.
  - إرفاق كائن `req.tenantContext` لجميع الطلبات لضمان عزل الذاكرة وقاعدة البيانات.
- [ ] ترقية مسار تسجيل الدخول `/api/auth/login` ليدعم المسارات الأربعة:
  - **مسار 1 (بالدومين الفرعي):** استهداف سياق الشركة مباشرة والبحث عن الكود والباسورد محلياً.
  - **مسار 2 (برقم الهاتف الموحد):** إذا كان اسم المستخدم يبدأ بـ `01` ويتكون من 11 رقماً، البحث الفوري في جميع الشركات:
    - إذا وُجد في شركة واحدة: تسجيل الدخول التلقائي في تلك الشركة فوراً.
    - إذا وُجد في شركتين أو أكثر: إرجاع قائمة الشركات المتاحة للمستخدم مع رمز مؤقت (`disambiguation_token`) لإظهار نافذة الاختيار (Workspace Switcher).
  - **مسار 3 (بكود الشركة الصريح):** التحقق من كود الشركة وتوجيه الاستعلام لقاعدتها حصراً.
  - **مسار 4 (الوضع الذكي التلقائي):** إذا كان كود الموظف فريداً عبر المنظومة يدخل مباشرة، وإذا وجد تشابه في الأكواد يطالب النظام الموظف بلطف بتحديد كود شركته أو هاتفه.
- [ ] بناء مسارات إدارة ومصادقة أسطول الأندرويد:
  - `POST /api/provision/pair`: يستقبل كود التهيئة القصير أو رمز الـ QR أو البصمة العتادية، ويعيد ملف تعريف الشركة المشفر (اسم، شعار، ألوان، مفاتيح السيرفر، وسياستها الأمنية).
  - `GET /api/developer/companies/:id/provision-token`: توليد كود قصير متجدد ورابط فوري للربط (`pharmacore://pair?code=...`).
  - `GET /api/developer/mobile-devices`: جلب كافة هواتف وتطبيقات الأندرويد المرتبطة مع حالتها.
  - `POST /api/developer/mobile-devices/:id/action`: طرد أو حظر أو مسح بيانات جهاز أندرويد عن بُعد (Remote Nuke / Wipe).
  - `PUT /api/developer/companies/:id/android-policies`: حفظ سياسات الأندرويد الخاصة بالشركة.
  - `PUT /api/developer/auth-settings`: حفظ الإعدادات المركزية للمصادقة.

---

### Task 3: بناء لوحة تحكم التوجيه وأسطول الأندرويد في صفحة المطور (Developer Portal)
**Files:**
- Modify: `src/components/developer/DeveloperPortalView.jsx`
- Create: `src/components/developer/TenantAuthSettingsModule.jsx`
- Create: `src/components/developer/AndroidFleetControlModal.jsx`
- Modify: `src/styles/developer.css`

- [ ] إضافة تبويب **"إدارة الدخول وتوجيه المؤسسات"** في القائمة الجانبية لصفحة المطور:
  - بطاقات تحكم سريعة للآليات الأربع مع مفاتيح تشغيل/إيقاف أنيقة (Toggles).
  - محاكي فحص التوجيه الحي (Live Routing Sandbox): إدخال كود أو هاتف أو رابط واختبار نتيجة العزل في لحظتها.
- [ ] إضافة قسم **"الدومين الفرعي والهوية"** داخل نافذة إنشاء وتعديل الشركات:
  - حقل إدخال الدومين الفرعي (`subdomain`) مع شارة لايف لمعاينة الرابط الناتج: `https://[subdomain].pharmacore.site`.
  - فاحص فوري لعدم تكرار الدومين أثناء الكتابة مع اقتراحات ذكية.
  - حقل الدومين المخصص CNAME للشركات الكبرى.
- [ ] بناء نافذة **"بطاقة تهيئة وتطبيق الأندرويد للشركة" (Android Provisioning & Fleet Modal)**:
  - عرض **رمز الـ QR الكبير عالي الدقة** المخصص للشركة.
  - عرض **الكود القصير الحصري** (مثل: `AMAL-9421`) مع زر "نسخ الكود".
  - عرض **الرابط السريع المباشر (Magic Link)** لمشاركته عبر واتساب بنقرة واحدة.
  - لوحة تحكم سياسات أجهزة الشركة (تفعيل وضع الكشك الإجباري، تقييد الموقع الجغرافي، إلزام إصدار التطبيق، والتحكم في حفظ البيانات بدون إنترنت).
  - جدول الأجهزة المسجلة التابعة للشركة (موديل الهاتف، الإصدار، وقت آخر اتصال، زر حظر / طرد الجهاز).

---

### Task 4: ترقية صفحة الدخول في واجهة الويب (`LoginPage.jsx`)
**Files:**
- Modify: `src/components/auth/LoginPage.jsx`
- Modify: `src/components/auth/UnifiedWorkspaceSwitcherModal.jsx`
- Modify: `src/utils/apiClient.js`

- [ ] إضافة الكشف التلقائي عن الدومين الفرعي عبر `window.location.hostname`.
- [ ] إضافة حقل "كود الشركة / المؤسسة" (يظهر تلقائياً إذا كان مفروضاً من المطور، أو إذا تم كشف تضارب في كود الموظف).
- [ ] ربط نافذة `UnifiedWorkspaceSwitcherModal` للظهور الفوري عندما يسجل الموظف برقم هاتفه ويكون مسجلاً في أكثر من مؤسسة، ليختار الصيدلية التي يريد العمل بها دون أي خلط.
- [ ] حفظ سياق الشركة المختار تلقائياً في `localStorage` لضمان عدم مطالبة الموظف باختياره مجدداً على نفس المتصفح.

---

### Task 5: هندسة تدفق التهيئة لمرة واحدة فقط في تطبيق الأندرويد (`Pharma Employee App`)
**Files:**
- Create: `pharma_employee_app/lib/presentation/screens/auth/device_provisioning_screen.dart`
- Modify: `pharma_employee_app/lib/presentation/screens/auth/login_screen.dart`
- Modify: `pharma_employee_app/lib/data/repositories/auth_repository.dart`
- Modify: `pharma_employee_app/lib/core/network/api_client.dart`
- Modify: `pharma_employee_app/lib/main.dart`

- [ ] فحص حالة التهيئة عند إقلاع التطبيق في `main.dart`:
  - قراءة `await storage.read(key: 'is_device_provisioned')`.
  - إذا كان `true`: الانتقال المباشر لـ `LoginScreen` دون المرور بالتهيئة نهائياً.
  - إذا كان `false`: التوجيه لـ `DeviceProvisioningScreen`.
- [ ] تصميم وبناء شاشة التهيئة الذكية الأولى `DeviceProvisioningScreen`:
  - واجهة ترحيبية راقية بنظام بطاقات تفاعلية أنيقة.
  - **الخيار الأول (مسح الـ QR):** فتح ماسح الكاميرا السريع وقراءة باركود التهيئة لمرة واحدة فقط.
  - **الخيار الثاني (الكود القصير أو الرابط):** حقل إدخال لكتابة الكود القصير (مثل: `AMAL-9421`) أو رابط السيرفر/الدومين مع زر "تأكيد الربط السريع ⚡".
  - دعم استقبال الروابط العميقة (Deep Links / App Links): فتح الرابط من الواتساب يربط التطبيق تلقائياً!
- [ ] تنفيذ الربط وتخزين هوية الشركة:
  - عند نجاح التهيئة، استلام وتخزين: `company_id`, `company_code`, `company_name`, `api_base_url`, `brand_color`.
  - تخزين `is_device_provisioned = 'true'` في `FlutterSecureStorage`.
  - إرسال بصمة عتاد الجهاز للسيرفر لتسجيله في لوحة المطور.
- [ ] ترقية `LoginScreen` في الأندرويد:
  - عرض اسم وشعار الشركة المربوط بها التطبيق بأعلى شاشة الدخول مع شارة الفرع.
  - إرفاق `x-company-id` و `x-device-fingerprint` تلقائياً في كافة الطلبات.
  - إضافة خيار خفي في قائمة الإعدادات: "فك ارتباط الجهاز وإعادة التهيئة" لا يُفتح إلا بكلمة مرور المدير/الأدمن لمنع تلاعب الموظفين.

---

### Task 6: الاختبارات القياسية والتحقق الميداني وبناء حزمة الإنتاج
**Files:**
- Test files & Verification scripts

- [ ] اختبار محاكاة مصادقة موظفين بنفس الكود (105) في شركتين مختلفتين والتحقق من عدم حدوث أي تداخل بنسبة 100%.
- [ ] تشغيل اختبار المطابقة المحاسبية للرواتب لجميع الموظفين الـ 31:
  `node scripts/verify_all_screens_complete.mjs` والتأكد من تطابق النتائج.
- [ ] فحص كود دارت عبر `dart analyze lib` والتأكد من خلوه التام من أي تحذيرات أو أخطاء (0 issues).
- [ ] فحص كود الويب والسيرفر عبر `npx oxlint`.
- [ ] بناء تطبيق الأندرويد النهائي: `flutter build apk --release`.
- [ ] تحديث وثيقة الذاكرة المركزية `GEMINI.md` بسجل التحديثات الشامل.

