# 🗺️ خريطة المعمارية الحالية لمنظومة PharmaSystem HR
## 01_CURRENT_ARCHITECTURE_MAP.md — التوثيق الطبوغرافي الشامل للواقع الفعلي

---

### 1. نظرة عامة على المعمارية الحالية (Current Architectural Topology)

يعتمد نظام **PharmaSystem HR** حالياً على معمارية هجينة متعددة الأطراف (Hybrid Multi-Tier / Distributed Monolith)، تجمع بين:
1. **واجهات مستخدم متنوعة:** تطبيق ويب أحادي الصفحة (React 19 SPA)، تطبيق مكتبي للأجهزة الطرفية (Electron Windows EXE)، وتطبيق هاتف ذكي أصيل للموظفين (Flutter Mobile App).
2. **بوابة وصول وعكس سحابية (Edge / Reverse Proxy):** خادم **Nginx 1.24** على نظام تشغيل Linux VPS مستقل، يقوم بإدارة التشفير، توجيه حركة المرور، واستقبال حزم أجهزة البصمة غير المشفرة.
3. **طبقة الخدمات الخلفية (Backend Services):** خادم **Node.js (Express v5.2.1)** مركزي يعمل على المنفذ `5000`، مقسم داخلياً عبر ملفات استيراد كبرى إلى محركات فرعية (SaaS, Biometric, Stock, Outstock, Backups)، بالإضافة إلى خادم واتساب مستقل على المنفذ `3100`.
4. **طبقة إدارة البيانات والذاكرة:** حاويات Docker تدير **PostgreSQL 16** (مع الربط الاختياري بـ **Supabase PostgreSQL** عبر Pooler 6543) و **Redis 7** للكاش اللحظي، مع بقاء ملفات PHP إرثية (`api/`) في بعض الاستدعاءات السحابية.

---

### 2. الرسم التخطيطي لمعمارية النظام الحالية (Mermaid Architecture Diagram)

```mermaid
flowchart TD
    subgraph Clients["💻 طبقة العملاء والأجهزة الطرفية (Client Tier)"]
        WebAdmin["🌐 متصفح الإدارة والـ HR<br/>(React 19 + Vite SPA)"]
        DesktopApp["🖥️ تطبيق سطح المكتب<br/>(Electron + Barcode + POS)"]
        MobileApp["📱 تطبيق هاتف الموظفين<br/>(Flutter + Hive + Clean Arch)"]
        ZKDevices["⏰ أجهزة البصمة الحيوية<br/>(ZKTeco MB20 / ADMS Push)"]
    end

    subgraph Edge["🛡️ طبقة الحافة والشبكة (Edge & Reverse Proxy)"]
        Nginx["🌐 Nginx 1.24 Reverse Proxy<br/>(169.58.214.20 / pharmacore.site)"]
        CertBot["🔒 Let's Encrypt SSL/TLS<br/>(Port 443 HTTPS / Port 80 HTTP)"]
    end

    subgraph Backend["⚙️ خوادم التطبيق (Application Tier - Port 5000 & 3100)"]
        ExpressCore["🚀 hr-backend.js (Express 5.2.1)<br/>• Central Router & Middleware<br/>• State Ingestion & JSONB Merging"]
        SocketServer["⚡ Socket.IO Server (v4.8.3)<br/>• Rooms, Delta Sync, Pub/Sub"]
        BiometricMgr["⏰ biometric-manager.js<br/>• ADMS Parser & Punch Collector<br/>• Raw Punches & Device Heartbeats"]
        StockMgr["📦 stock-manager.js & outstock-manager.js<br/>• Inventory, Transfers, Orders"]
        SaasMgr["🏢 saas-manager.js<br/>• Tenants, Subscriptions, Devices"]
        BackupEng["💾 backup-engine.js<br/>• Modular Scopes & Drive Sync"]
        WAServer["💬 whatsapp-server.js (Port 3100)<br/>• Baileys v7.0 Bot Engine"]
    end

    subgraph Storage["🗄️ طبقة البيانات والذاكرة (Storage Tier)"]
        Redis["⚡ Redis 7-Alpine (Port 6379)<br/>• Fast-Ack State Cache (< 1ms)<br/>• Versioning (hr:version:*)"]
        PostgresLocal["🐘 PostgreSQL 16 (Local Docker 5432)<br/>• 79 Relational Tables<br/>• app_settings (JSONB State Store)"]
        SupabasePG["☁️ Supabase PostgreSQL (Remote Pooler 6543)<br/>• Cloud Backup & Off-site Sync"]
    end

    %% Flow connections
    WebAdmin -->|HTTPS / Port 443| Nginx
    DesktopApp -->|HTTPS / Port 443| Nginx
    MobileApp -->|HTTPS / Port 443| Nginx
    ZKDevices -->|HTTP ADMS / Port 80| Nginx

    Nginx -->|/api/* & /socket.io/* -> 127.0.0.1:5000| ExpressCore
    Nginx -->|/iclock/* -> 127.0.0.1:5000| BiometricMgr
    Nginx -->|/whatsapp/* -> 127.0.0.1:3100| WAServer

    ExpressCore <--> SocketServer
    ExpressCore --> BiometricMgr
    ExpressCore --> StockMgr
    ExpressCore --> SaasMgr
    ExpressCore --> BackupEng
    ExpressCore -.->|Alert Triggers| WAServer

    ExpressCore <-->|ioredis| Redis
    ExpressCore <-->|pg.Pool (max 30)| PostgresLocal
    ExpressCore -.->|Secondary Fallback| SupabasePG
```

---

### 3. مسار تدفق البيانات الحساسة (Data Flow Analysis)

#### أ. تدفق حفظ واسترجاع الحالة (State Synchronization Flow)
```mermaid
sequenceDiagram
    autonumber
    actor User as مدير النظام / الفرع
    participant React as React Web App (DataContext)
    participant Nginx as Nginx (Reverse Proxy)
    participant Node as Node.js (hr-backend.js)
    participant Redis as Redis Cache (6379)
    participant Postgres as PostgreSQL (app_settings)
    participant Sockets as Socket.IO Hub
    participant OtherClients as باقي المتصفحات والأجهزة

    User->>React: تعديل بيانات موظف / اعتماد طلب
    React->>React: تطبيق التعديل محلياً (Optimistic UI)
    React->>Nginx: POST /api/settings أو /api/settings/slice
    Nginx->>Node: تمرير الطلب إلى Express 5000
    Node->>Redis: get('hr:settings:pharmacy-tracker-data')
    Redis-->>Node: إرجاع الحالة السابقة المخزنة
    Node->>Node: دمج الشريحة وحماية الورديات النشطة (Guard Logic)
    Node->>Redis: set('hr:settings:*', jsonString) [< 1ms]
    Node->>Postgres: INSERT INTO app_settings ... ON CONFLICT UPDATE
    Postgres-->>Node: تأكيد الكتابة في قاعدة البيانات
    Node->>Sockets: io.emit('state:updated' أو 'delta:sync')
    Sockets-->>OtherClients: بث الحالة المحدثة لجميع التبويبات المتصلة
    Node-->>React: 200 OK { success: true, version: N }
    React->>React: تثبيت الحالة ومسح مؤشر التزامن
```

#### ب. تدفق بصمات الحضور والانصراف من أجهزة ZKTeco ADMS
```mermaid
sequenceDiagram
    autonumber
    participant Machine as ماكينة البصمة (ZKTeco)
    participant Nginx as Nginx (Port 80)
    participant BioMgr as biometric-manager.js
    participant DB as PostgreSQL
    participant WAServer as WhatsApp Server (3100)
    participant Mobile as تطبيق هاتف الموظف

    Machine->>Nginx: POST /cdata?SN=... (حزمة بصمات خام)
    Nginx->>BioMgr: توجيه الحزمة بدون كاش أو إعادة توجيه 301
    BioMgr->>BioMgr: تحليل البصمات ومعالجة التوقيت المصري الرسمي
    BioMgr->>DB: INSERT INTO biometric_raw_punches
    BioMgr->>BioMgr: تسوية الوردية الليلية وتحديد الدخول/الانصراف
    BioMgr->>DB: UPDATE / INSERT INTO shifts
    BioMgr->>DB: تحديث شريحة activeShifts في app_settings
    BioMgr-->>Machine: HTTP 200 "OK: N"
    BioMgr->>WAServer: إرسال تنبيه البصمة الفوري للموظف
    BioMgr->>Mobile: بث إشعار الوردية عبر Socket.IO / FCM
```

---

### 4. المكونات الرئيسية ومسؤولياتها التفصيلية (Component Breakdown)

| المكون | المسار الفيزيائي | التقنية والنسخة | الوظيفة الهندسية الحالية |
| :--- | :--- | :--- | :--- |
| **Shell & Router** | `src/App.jsx`, `src/routes/AppRoutes.jsx` | React 19, React Router v7 | إدارة الحالة العامة، الحماية بالصلاحيات، تقسيم الصفحات عبر `React.lazy`. |
| **Core State Context** | `src/context/DataContext.jsx` | React Context API | احتواء كائن الحالة الشامل (`state`)، التزامن ثلاثي المستويات، ومراقبة الحركات المعلقة. |
| **Offline Sync Client** | `src/utils/offlineSync.js`, `offlineStorage.js` | Web Storage, BroadcastChannel | كشف جودة الشبكة، طابور الحركات الأوفلاين، ومزامنة التبويبات المتعددة. |
| **Socket Client** | `src/utils/socketClient.js` | Socket.IO Client 4.8.3 | استقبال الأحداث اللحظية (`state:updated`, `delta:sync`, `face:updated`). |
| **Payroll Engine** | `src/utils/unifiedPayrollEngine.js` | JavaScript ES Modules | حساب الرواتب، ساعات العمل، الإضافي، التأخيرات، الانتداب، والسلف وفق معيار `/26`. |
| **Express Backend** | `server/hr-backend.js` | Node.js, Express 5.2.1 | نقطة الدخول الرئيسية، المصادقة، حفظ الحالة، توجيه المسارات، وحراس الذاكرة. |
| **Biometric Hub** | `server/biometric-manager.js` | Node.js TCP/HTTP | محاكي بروتوكول ADMS السحابي لأجهزة الحضور، إدارة القوالب الحيوية، وحل الورديات الليلية. |
| **APM Sentinel** | `server/error-sentinel.js` | Node.js Class | اصطياد الأخطاء، الصندوق الأسود (Breadcrumbs)، مراقبة الاستعلامات البطيئة، والشفاء الذاتي. |
| **Backup Engine** | `server/backup-engine.js` | Node.js Streaming GZIP | أخذ لقطات عزل ذرية لـ 79 جدولاً مقسمة إلى 7 نطاقات، والرفع لـ Google Drive. |
| **Mobile Flutter** | `pharma_employee_app/` | Flutter 3.x, Dart | تطبيق الحضور بالبصمة الجغرافية، إدارة الإجازات والطلبات، والعمل غير المتصل التام. |

---

### 5. نقاط الاختناق ومكامن الضعف الحرجة (Bottlenecks & Single Points of Failure)

1. **اختناق مستند الـ JSONB في `app_settings`:**
   - قراءة وكتابة كائن JSON بحجم 3MB إلى 10MB عند كل عملية يستهلك قدرات معالجة V8 ويسبب Garbage Collection Spikes على الخادم.
2. **غياب عزل المعاملات (No Transaction Isolation):**
   - العمليات المشتركة لا تُنفذ داخل سياق `BEGIN ... COMMIT`، مما يجعل قاعدة البيانات عرضة للحالات الشبحية (Phantom States).
3. **اعتمادية الذاكرة الفردية لخادم Node.js:**
   - يعمل الخادم كعملية Node.js مفردة داخل حاوية Docker. في حال حدوث `uncaughtException` تؤدي لإعادة تشغيل الحاوية، تنقطع اتصالات Socket.IO مؤقتاً لجميع الفروع.
4. **تزاحم حزم أجهزة البصمة (ADMS Concurrency):**
   - أجهزة البصمة في الفروع ترسل آلاف الحركات في أوقات الذروة (نهايات الورديات) في نفس اللحظة عبر مسار `/cdata`، مما يسبب ضغطاً مفاجئاً على حوض اتصالات قاعدة البيانات (`pg.Pool`).
5. **تداخل كاش المتصفح مع كاش Redis:**
   - عند انقطاع الاتصال ثم عودته، قد يرسل المتصفح شريحة مبنية على حالة قديمة مخزنة في IndexedDB، فتطغى على التحديثات الأحدث الموجودة في قاعدة البيانات.
