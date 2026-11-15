# وثيقة واجهات البرمجة الخلفية للتطبيق المكتبي (API Documentation)

**وثيقة رقم:** `PS-API-DOC-2026-001`  
**تاريخ الإعداد:** 15 نوفمبر 2026  
**النطاق:** توثيق نقاط الاتصال (Endpoints) التي يتكامل معها تطبيق الديسكتوب الأصلي  
**الحالة:** معتمد رسمياً (Approved)  

---

## 1. قنوات الاتصال والمصادقة (Authentication & Protocols)

- **البروتوكول الأساسي:** HTTPS / REST API مع ترويسة تفويض قياسية: `Authorization: Bearer <JWT_TOKEN>`.
- **مفتاح منع التكرار:** `X-Idempotency-Key: <UUID_HASH>` إلزامي في جميع عمليات الإرسال الحساسة (POST/PUT).
- **قناة الأحداث اللحظية:** WebSocket عبر Supabase Realtime و Socket.IO لسحب تنبيهات الورديات والطلبيات المحدثة فوراً.

---

## 2. نقاط الاتصال الرئيسية (Core Endpoints)

### 2.1 الهوية والمصادقة الموحدة (Unified Identity & Session)
* **`POST /api/auth/login`**:
  - **طلب:** `{ "username": "...", "password": "...", "clientType": "windows_desktop" }`
  - **استجابة:** `{ "token": "...", "refreshToken": "...", "user": { "id", "role", "branchId", "permissions" } }`
* **`GET /api/auth/me`**: التحقق من صلاحية الجلسة الحالية وتجديد الصلاحيات.
* **`POST /api/notifications/dismiss`**: مزامنة الإشعارات المحذوفة سحابياً لمنع عودتها عند تغيير الجهاز.

### 2.2 الموارد البشرية والرواتب (HR & Payroll Endpoints)
* **`GET /api/employee/dashboard-snapshot`**: مسار فائق السرعة (حجم ~25KB واستجابة <50ms) يجلب ملخص بيانات الموظف والفرع والورديات النشطة.
* **`POST /api/biometric/record-punch`**: تسجيل بصمة حضور/انصراف:
  - **طلب:** `{ "employeeId": "...", "punchType": "in"|"out", "timestamp": "...", "confidence": 0.94, "verificationMethod": "face"|"pin"|"terminal" }`
  - **الرأس:** `X-Idempotency-Key`
* **`GET /api/biometric/descriptors`**: تحميل وتحديث مصفوفات بصمات الوجه (512D) للموظفين المصرح لهم بالفرع لحفظها في SQLite.
* **`POST /api/payroll/approve-overtime`**: اعتماد ساعات العمل الإضافي من قبل الإدارة العليا أو مدير الفرع.
* **`POST /api/payroll/late-waiver`**: تسجيل استثناء إداري وإلغاء خصم التأخير للموظف.

### 2.3 نواقص الأدوية والمشتريات (Out of Stock Endpoints)
* **`GET /api/outstock/orders?branchId=...&status=...`**: استعلام طلبات النواقص مع دعم التصفح والترقيم.
* **`POST /api/outstock/orders`**: إنشاء طلب نقص جديد للعميل مع بنود الأدوية والربط برقم الواتساب.
* **`GET /api/outstock/eda-catalog/search?q=...&barcode=...`**: البحث السريع في كتالوج هيئة الدواء والبدائل.
* **`POST /api/outstock/whatsapp/dispatch`**: توجيه رسائل واتساب للعملاء من خلال خادم الواتساب المدمج.

### 2.4 المزامنة المجمعة للطابور المحلي (Bulk Outbox Sync Endpoint)
* **`POST /api/sync/outbox-batch`**:
  - **طلب:** مصفوفة من العمليات المنتظرة `{ "operations": [ { "operationId", "entityType", "action", "payload", "idempotencyKey" } ] }`
  - **استجابة ذرية:** `{ "processed": 12, "succeeded": [ "id1", "id2" ], "failed": [], "conflicts": [] }`
