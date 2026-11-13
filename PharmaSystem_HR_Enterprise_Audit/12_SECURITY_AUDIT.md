# 🛡️ التدقيق الأمني السيبراني الشامل
## 12_SECURITY_AUDIT.md — تدقيق الحماية، الصلاحيات، وثغرات OWASP Top 10

---

### 1. ملخص التدقيق الأمني السيبراني (Executive Security Summary)

تم فحص الكود البرمجي وإعدادات الخادم والواجهات وفق معايير **OWASP Top 10 (2025)** و **OWASP API Security Top 10 (2023)**:

```
┌────────────────────────────────────────────────────────────────────────┐
│                   مصفوفة تقييم التهديدات الأمنية للمنظومة               │
├───────────────────────────────────┬─────────┬──────────────────────────┤
│ التصنيف الأمني                     │ التقييم │ الحالة والخطورة          │
├───────────────────────────────────┼─────────┼──────────────────────────┤
│ 1. حقن الأوامر (SQL Injection)     │ 9.5/10  │ 🟢 محمي تماماً (Parameterized)│
│ 2. الصلاحيات والمصادقة (Auth & RBAC)│ 5.5/10  │ 🔴 ثغرات في تخزين الباسوردات│
│ 3. انتحال الهوية والشبكة (IP Spoof)│ 6.0/10  │ 🟠 تساهل في ترويسات الوكيل│
│ 4. هجمات XSS و CSRF               │ 8.5/10  │ 🟢 محمي عبر React 19       │
│ 5. تسريب الأسرار (Secrets Leakage)│ 6.5/10  │ 🟠 مفاتيح افتراضية احتياطية│
│ 6. عزل المؤسسات (Tenant Isolation)│ 8.0/10  │ 🟢 عزل محكم عبر StorageKeys│
│ 7. أمان المرفقات والملفات         │ 8.5/10  │ 🟢 معزولة في قاعدة البيانات│
└───────────────────────────────────┴─────────┴──────────────────────────┘
```

---

### 2. تدقيق ثغرات حقن الاستعلامات (SQL Injection Audit)

- **النتيجة: اجتياز تام بنسبة 100% (Pass).**
- **الدليل البرمجي:**
  كافة الاستعلامات المنفذة في `server/hr-backend.js`, `biometric-manager.js`, `stock-manager.js`, `outstock-manager.js` تستخدم الاستعلامات ذات المعاملات المقيدة (Parameterized Queries) الموجهة عبر عميل PostgreSQL (`pg`):
  ```javascript
  // مثال من الكود الفعلي:
  await db.query(
    'SELECT id, status FROM public.requests WHERE id = $1 AND branch_id = $2',
    [reqId, branchId]
  );
  ```
  لا يوجد أي دمج نصوص عشوائي (String Concatenation) لمدخلات المستخدم داخل استعلامات SQL، مما يوفر حصانة تامة ضد هجمات SQL Injection الكلاسيكية.

---

### 3. الثغرات الأمنية المكتشفة التي تتطلب معالجة عاجلة

#### أ. تخزين كلمات المرور كنص صريح في المتصفح (Plaintext Password Snapshot in LocalStorage)
- **الملاحظة الحرجة:**
  في ملف `src/utils/apiClient.js:154-170` و `244-257`:
  ```javascript
  if (role === 'owner') {
    password = localStorage.getItem('app_owner_password_snapshot') || ownerObj.password || '181013';
  } else if (role === 'admin') {
    password = localStorage.getItem('app_admin_password_snapshot') || '123';
  }
  ```
  يتم تخزين لقطة من كلمة مرور المالك والمسؤول داخل `localStorage` لتجديد التوكن الصامت!
- **الخطر الأمني:**
  إذا قام أي شخص بفتح أدوات المطور (DevTools) على متصفح الصيدلية، يستطيع قراءة كلمة مرور الإدارة والمالك كـ Plaintext فوراً!
- **الحل الجذري:**
  إلغاء تخزين كلمات المرور في المتصفح تماماً. يجب الاعتماد حصراً على **Refresh Tokens** مخزنة داخل `HttpOnly SameSite=Strict Cookies`، وتجديد جلسة الـ JWT دون الحاجة لمعرفة كلمة المرور مجدداً.

#### ب. التساهل في فحص طلبات الخادم المحلية عبر `x-forwarded-for` (IP Spoofing Vulnerability)
- **الملاحظة:**
  في `server/hr-backend.js:150-153`:
  ```javascript
  const clientIp = req.headers['x-forwarded-for']?.split(',')[0]?.trim() || req.socket?.remoteAddress || '';
  if (clientIp.includes('127.0.0.1') || clientIp === 'localhost' || clientIp.startsWith('172.') || clientIp.startsWith('10.')) {
    return { isAuthorized: true, source: 'internal' };
  }
  ```
- **الخطر الأمني:**
  إذا لم يقم خادم Nginx بمسح ترويسة `X-Forwarded-For` الواردة من العميل الخارجي قبل إضافة عنوان IP الحقيقي، يمكن لأي مهاجم إرسال ترويسة `X-Forwarded-For: 127.0.0.1` وتجاوز المصادقة بالكامل واعتباره طلباً داخلياً موثوقاً!
- **الحل:**
  1. الاعتماد حصراً على `req.socket.remoteAddress` للتحقق من الاتصالات المحلية الحقيقية.
  2. في Nginx، ضبط الترويسة بصرامة:
     `proxy_set_header X-Forwarded-For $remote_addr;` بدلاً من `$proxy_add_x_forwarded_for`.

#### ج. وجود مفاتيح سرية افتراضية احتياطية (Hardcoded Fallback JWT Secrets)
- **الملاحظة:**
  في `server/hr-backend.js:50`:
  `const JWT_SECRET = process.env.JWT_SECRET || 'pharmacy_jwt_secret_key_2026_super_secure';`
- **التوصية:**
  إلغاء المفاتيح الافتراضية؛ إذا لم يتوفر متغير البيئة `JWT_SECRET` في ملف `.env`، يجب أن يرفض الخادم الإقلاع فوراً (`process.exit(1)`) لضمان عدم تشغيل بيئة إنتاجية بمفاتيح معروفة.

---

### 4. تدقيق سياسة CORS وعزل المرفقات

- **سياسة CORS:** مضبوطة حالياً على `origin: '*'` لتسهيل اتصال تطبيقات الموبايل وسطح المكتب.
- **التوصية للإنتاج:** تقييد `Access-Control-Allow-Origin` على النطاقات المعتمدة فقط (`pharmacore.site`, `*.sslip.io`)، والسماح بالتطبيقات المدمجة عبر فحص الترويسة المخصصة `X-App-Version`.
- **أمان المرفقات (`public.app_attachments`):**
  - يتم فحص نوع الملف (MIME Type) وتخزين البيانات كـ Base64 نقي داخل قاعدة البيانات.
  - منع تنفيذ أي ملفات قابلة للتشغيل (`.php`, `.exe`, `.sh`) على الخادم، مما يوفر حماية ممتازة ضد هجمات File Upload RCE.
