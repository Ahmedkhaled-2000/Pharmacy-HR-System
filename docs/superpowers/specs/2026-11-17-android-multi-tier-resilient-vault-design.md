# وثيقة التصميم الفني: معمارية التخزين الآمن متعددة الطبقات لتطبيق أندرويد
## Multi-Tier Resilient Secure Storage Vault for Pharma Employee App

- **رقم الوثيقة:** `SPEC-FLUTTER-SEC-2026-001`
- **تاريخ الإعداد:** 17 نوفمبر 2026
- **النظام المستهدف:** تطبيق هواتف الموظفين `pharma_employee_app` (Flutter / Android)
- **الحالة:** معتمد للنقاش والتنفيذ (Approved for Planning)

---

## 1. سياق المشكلة والدافع الهندسي (Intent & The Why)

عند تشغيل تطبيق هواتف الموظفين `pharma_employee_app` ومحاولة تهيئة وربط الجهاز بالصيدلية (`DeviceProvisioningScreen`)، واجه المستخدمون على هواتف أندرويد حقيقية (خاصة شاومي وسامسونج والمعالجات ذات الذاكرة الآمنة المحدودة) خطأ فادحاً يوقف عملية الربط بالكامل:
```
PlatformException(Exception encountered, Failed to generate key pair., java.security.ProviderFailed to generate key pair ...
Caused by: android.security.KeyStoreException: Memory allocation failed (internal Keystore code: -41 message: In .generate_key: Error::Km(ErrorCode(-41))))
```

### التحليل الجذري:
1. خدمة الأمان الحالية `SecurityService.dart` تستخدم `flutter_secure_storage` مع إعدادات صريحة لتوليد مفاتيح RSA 2048-bit عتادية داخل Android KeyStore بدون تفعيل `encryptedSharedPreferences`.
2. على العديد من أجهزة أندرويد، يعجز معالج البيئة الآمنة (TEE / KeyMint) عن توفير ذاكرة آمنة كافية لتوليد زوج مفاتيح RSA فيرمي الرمز `KM_ERROR_MEMORY_ALLOCATION_FAILED (-41)`.
3. تستدعي الخدمات الحساسة مثل `DeviceProvisioningService` و `ApiClient` كائن التخزين الخام مباشرة دون وجود وسيط عازل أو طبقة استعادة ذاتية (Self-Healing Fallback)، مما يؤدي لتسريب الخطأ التقني الخام إلى واجهة المستخدم وتعطيل ربط هاتف الموظف.

---

## 2. الأهداف ونطاق العمل (Goals, Non-Goals & Anti-Goals)

### الأهداف الأساسية (Goals):
- **الاستقرار الشامل 100%:** ضمان عمل التخزين الآمن وربط الأجهزة على 100% من أجهزة أندرويد بغض النظر عن حالة الـ TEE أو قيود الـ KeyStore.
- **معمارية متعددة الطبقات (Multi-Tier Resilient Vault):**
  - **المستوى الأول (Hardware-Backed):** استخدام تشفير AES-256-GCM عبر Android Jetpack `EncryptedSharedPreferences` لمنع توليد مفاتيح RSA التالفة عتادياً.
  - **المستوى الثاني (Fallback Software Vault):** في حال حدوث أي استثناء عتادي من الـ KeyStore، يتم التحويل اللحظي والصامت لمخزن محلي مشفر بـ AES-256 عبر صندوق `Hive` المشفر.
- **توحيد واجهات الأمان:** عزل مكتبة التخزين داخل `SecurityService` واستبدال أي وصول مباشر لكائن `FlutterSecureStorage` في `DeviceProvisioningService` و `ApiClient` و `AuthRepository`.
- **تنقية واجهات المستخدم:** إخفاء أي تفاصيل تقنية لـ Stack Traces عن المستخدمين وإظهار رسائل عربية واضحة وموجهة في شاشة الربط.

### ما يخرج عن النطاق (Non-Goals):
- تعديل واجهات الخادم السحابي أو الـ VPS API (`/provision/pair`).
- تغيير منطق توليد أكواد الربط أو مسح الـ QR.

### المحاذير (Anti-Goals):
- يُمنع تخزين التوكنز أو بيانات الربط في SharedPreferences غير مشفرة (Plaintext).
- يُمنع الاعتماد على حلول Native إضافية تكسر التوافق المشترك مع iOS.

---

## 3. البدائل المعمارية التي تمت دراستها (Approaches Considered)

| المعيار | البديل الأول: Hybrid Resilient Vault (المعتمد) | البديل الثاني: Encrypted File Store | البديل الثالث: Native Android Channel |
| :--- | :--- | :--- | :--- |
| **آلية العمل** | EncryptedSharedPreferences عتادي + كاش Hive مشفر بـ AES-256 | تشفير ملف ثنائي في مسار التطبيق | كود Kotlin خاص عبر MethodChannel |
| **الاعتماديات** | الحزم الحالية (`hive_flutter`, `crypto`) | مكتبات تشفير إضافية | كود أصلي Android Native |
| **الاستقرار** | فائق 100% مع معالجة ذاتية دون توقف | معرض لمشاكل قفل الملفات المتزامنة | يحتاج صيانة منفصلة لكل نظام تشغيل |
| **دعم الأنظمة** | أندرويد و iOS متوافق تماماً | متوافق لكنه أبطأ | أندرويد فقط |
| **القرار** | **تم اعتماده بالإجماع** لمتانته وخلوه من المخاطر | تم استبعاده | تم استبعاده لتعقيده غير المبرر |

---

## 4. التصميم التفصيلي للمكونات (Detailed Component Design)

### 4.1. محرك الأمان متعدد الطبقات (`SecurityService.dart`)
1. **تحديث إعدادات الأندرويد:**
   ```dart
   static const _androidOptions = AndroidOptions(
     encryptedSharedPreferences: true,
     resetOnError: true,
   );
   ```
2. **محرك الفحص والتحويل الذاتي (Probe & Fallback Mechanism):**
   - عند أول محاولة قراءة أو كتابة، يقوم `SecurityService` باختبار سلامة `FlutterSecureStorage`.
   - في حال التقاط `PlatformException` أو أي استثناء متعلق بـ `KeyStore` أو `Memory allocation failed`:
     - تفعيل وضع `_isHardwareKeystoreBroken = true`.
     - فتح صندوق `Hive` مشفر باسم `_resilient_secure_vault`.
     - اشتقاق مفتاح تشفير 256 بت آمن عبر `sha256(deviceFingerprint + appSalt)`.
3. **الواجهات الموحدة:**
   - توفير دوال آمنة تماماً: `Future<void> write(String key, String value)`
   - `Future<String?> read(String key)`
   - `Future<void> delete(String key)`
   - `Future<void> deleteAll()`
   - منع رمي أي استثناء قاتل للأعلى وإرجاع نتائج سليمة دوماً.

### 4.2. عزل استدعاءات الخدمات (`DeviceProvisioningService.dart` & `ApiClient.dart` & `AuthRepository.dart`)
- تحويل كافة عمليات القراءة والكتابة والحذف لتمر عبر دوال `SecurityService.instance` المباشرة بدلاً من كائن `_storage.write` الخام.
- ضمان اكتمال حفظ كود المؤسسة واسمها ورابط السيرفر والـ Token حتى في حال تعطل معالج الأمان بالهاتف.

### 4.3. تحسين واجهة ربط الجهاز (`DeviceProvisioningScreen.dart`)
- فلترة ومعالجة نصوص الأخطاء بحيث لا تظهر شفرات استثناءات الجافا على الشاشة، بل تظهر رسائل إرشادية تفاعلية:
  - أخطاء الشبكة: "تعذر الاتصال بخادم المنظومة. تأكد من اتصال الإنترنت وصحة الرابط."
  - كود الربط الخاطئ: "كود الربط غير صالح أو منتهي الصلاحية."
  - رسائل استرداد ذكية مع إمكانية إعادة المحاولة.

---

## 5. خطة التحقق والاختبار (Verification Strategy)
1. **فحص التحليل الساكن:** تشغيل `flutter analyze` في `pharma_employee_app` للتأكد من خلو المشروع من أي تحذيرات أو أخطاء.
2. **اختبار التراجع التلقائي (Fallback Simulation Test):** إنشاء اختبار وحدة يختبر سلوك `SecurityService` عند محاكاة استثناء في `FlutterSecureStorage`، والتأكد من نجاح الكتابة والقراءة عبر المخزن البديل بنسبة 100%.
3. **اختبار واجهة المستخدم:** التأكد من سلاسة شاشة `DeviceProvisioningScreen` وعدم ظهور أي صناديق أخطاء برمجية حمراء.
