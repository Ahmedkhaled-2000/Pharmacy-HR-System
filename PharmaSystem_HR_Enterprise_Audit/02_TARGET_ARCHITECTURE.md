# 🏛️ المعمارية المؤسسية المستهدفة لمنظومة PharmaSystem HR
## 02_TARGET_ARCHITECTURE.md — معمارية الأنظمة المؤسسية عالية الاعتمادية والتوسع

---

### 1. الرؤية الهندسية والمبادئ التوجيهية (Architectural Vision & Principles)

لتحويل منظومة **PharmaSystem HR** إلى نظام مؤسسي فائق الاعتمادية والأداء (Enterprise-Grade Software) قادر على خدمة مئات الفروع وعشرات الآلاف من الموظفين دون تدهور أو تضارب في البيانات، ترتكز المعمارية المستهدفة على 7 مبادئ صارمة:

1. **السيادة المطلقة لقاعدة البيانات المركزية (Server Authoritative Truth):**
   قاعدة البيانات العلائقية (PostgreSQL 16) هي المصدر الوحيد والنهائي للحقيقة. واجهات المستخدم وذاكرة الكاش وأجهزة الهاتف هي نوافذ عرض وتفاعل فقط، وليست مصدراً للحقيقة.
2. **الذرية الصارمة لكافة المعاملات (Strict ACID Atomicity):**
   تحريم التحديثات الجزئية. كل عملية عمل (Business Transaction) يجب أن تتم داخل كتلة `BEGIN ... COMMIT` ذرية، مع التراجع التام `ROLLBACK` عند أي خلل.
3. **نمط صندوق الإرسال للمعاملات (Transactional Outbox Pattern):**
   فصل تنفيذ المعاملة الحساسة في قاعدة البيانات عن الآثار الجانبية (إرسال رسائل الواتساب، إشعارات الموبايل، وبث Socket.IO). يتم تسجيل الحدث كسطر في جدول `outbox` داخل نفس المعاملة، ويتولى عامل خلفي مستقل تسليمه دون تأخير المعاملة أو تعريضها للفشل.
4. **التحكم بالتزامن والتفاؤل (Optimistic Concurrency Control - OCC):**
   كل سجل يخضع للتحكم بإصدار رقمي رتيب (`version`). أي تعديل يرسل الإصدار المتوقع، ويرفض السيرفر الطلب برمز `409 Conflict` إذا سبق طرف آخر بتعديله، مانعاً مسح التعديلات الأحدث (Lost Updates).
5. **معالجة متباينة القوة وغير مكررة (Idempotent Ingestion):**
   توليد مفتاح عدم تكرار (`Idempotency-Key: UUIDv4`) لكل طلب أو بصمة أو حركة مالية من العميل، وضمان عدم تكرار تنفيذ العملية حتى في حال ضغط المستخدم المتكرر أو إعادة إرسال الطابور بعد عودة الإنترنت.
6. **التحول التدريجي من الـ JSONB إلى الجداول العلائقية النقية (Normalized Relational Entities):**
   تفكيك مصفوفات `shifts` و `requests` و `leaveRequests` و `loans` من حقل `app_settings.value_data`، وتحويلها إلى استعلامات علائقية مفهرسة ومقيدة بالـ Foreign Keys، مع الإبقاء على JSONB للإعدادات المرنة والتفضيلات فقط.
7. **المراقبة والاستباقية في صفحة المطور (Zero-Blindspot Observability):**
   تجهيز لوحة تحكم حية مدمجة في صفحة المطور تكشف اختناقات الـ API، الاستعلامات البطيئة، صحة الحاويات، استهلاك الذاكرة، وطوابير المزامنة اللحظية.

---

### 2. المخطط المعماري المستهدف (Target Enterprise Architecture Diagram)

```mermaid
flowchart TD
    subgraph ClientsTier["📱 الأجهزة والعملاء (Multi-Client Ingestion Layer)"]
        WebSPA["🌐 React 19 Client<br/>(Normalized Entity Cache)"]
        Desktop["🖥️ Electron POS & HR Client<br/>(Hardware Integrated)"]
        Mobile["📱 Flutter Mobile App<br/>(Encrypted Offline Outbox)"]
        Biometric["⏰ ZKTeco Biometric Fleets<br/>(Native ADMS Push)"]
    end

    subgraph IngressTier["🛡️ طبقة الحافة والأمان (Security & Ingress Gateway)"]
        EdgeProxy["🌐 Nginx Reverse Proxy / Load Balancer<br/>• TLS 1.3 Termination<br/>• Rate Limiting & Gzip/Brotli<br/>• ADMS Bypass & Keep-Alive"]
        AuthShield["🔐 API Gateway & Auth Guard<br/>• JWT Verification & RBAC<br/>• Multi-Tenant Storage Resolver<br/>• Idempotency Deduplicator"]
    end

    subgraph ServiceMesh["⚙️ طبقة الخدمات المنطقية (Modular Enterprise Core)"]
        TxManager["🛡️ Transaction & Concurrency Manager<br/>(Unit of Work & Row Locks)"]
        
        HRService["👥 Core HR & Employee Service"]
        PayrollEngine["💰 Authoritative Payroll & Ledger Service (/26 Standard)"]
        LeaveApprovalEngine["📋 Leave & Approval State Machine"]
        BiometricEngine["⏰ Biometric & Shift Settlement Engine"]
        OutstockService["📦 Stock & Procurement Service"]
        
        OutboxRelay["📬 Transactional Outbox Worker<br/>(Guaranteed At-Least-Once Delivery)"]
        ReconciliationDaemon["🔄 Self-Healing & Data Reconciliation Daemon"]
    end

    subgraph BrokerCache["⚡ وسيط الأحداث والذاكرة السريعة (Event & Cache Tier)"]
        RedisCluster["⚡ Redis 7 Cluster<br/>• Response Caching (Read-Through)<br/>• Socket.IO Redis Adapter (Pub/Sub)<br/>• Distributed Lock (Redlock)"]
        SocketHub["📡 Clustered Socket.IO Realtime Hub<br/>(Lightweight Entity Delta Broadcast)"]
    end

    subgraph PersistenceTier["🗄️ طبقة التخزين العلائقي (Authoritative Storage Tier)"]
        PGPrimary["🐘 PostgreSQL 16 (Primary RDBMS)<br/>• Normalized Relational Tables (79+ Tables)<br/>• Foreign Keys & Strict Check Constraints<br/>• Row-Level Locking (SELECT FOR UPDATE)<br/>• Transactional Outbox Table"]
        PGBiometricPunches[("⏰ Biometric Raw Punches & Audit Log")]
        PGLedger[("📒 Double-Entry Accounting Ledger")]
    end

    subgraph ExternalServices["🌐 الخدمات والاتصالات الخارجية (External Integrations)"]
        WAService["💬 WhatsApp Engine (Baileys v7 / Dedicated Worker)"]
        FCMService["🔔 Firebase Cloud Messaging (Push Notifications)"]
        CloudStorage["☁️ Off-site Backup & Cold Storage (Google Drive)"]
    end

    %% Wiring
    ClientsTier -->|Encrypted HTTPS / WSS / Port 80 ADMS| EdgeProxy
    EdgeProxy --> AuthShield
    AuthShield --> TxManager
    
    TxManager <--> HRService
    TxManager <--> PayrollEngine
    TxManager <--> LeaveApprovalEngine
    TxManager <--> BiometricEngine
    TxManager <--> OutstockService

    TxManager -->|Atomic COMMIT / ROLLBACK| PGPrimary
    PGPrimary <--> PGBiometricPunches
    PGPrimary <--> PGLedger

    PGPrimary -.->|CDC / Polling| OutboxRelay
    OutboxRelay --> WAService
    OutboxRelay --> FCMService
    OutboxRelay --> SocketHub

    HRService & PayrollEngine & BiometricEngine <-->|Read-Through Cache| RedisCluster
    SocketHub <-->|Redis Pub/Sub| RedisCluster
    SocketHub -.->|Targeted Realtime Deltas| ClientsTier

    ReconciliationDaemon -->|Scheduled Verification| PGPrimary
    PGPrimary -.->|Automated Snapshots| CloudStorage
```

---

### 3. آليات التحول الهندسي الجوهري (Key Architectural Transformations)

#### أ. نمط صندوق الإرسال للمعاملات (Transactional Outbox Pattern)
بدلاً من استدعاء إشعارات الواتساب أو بث WebSockets داخل كود معالجة الطلب، يتم إدراج الحدث في جدول `outbox` كجزء لا يتجزأ من المعاملة الذرية:

```sql
-- هيكل جدول صندوق الإرسال الموثوق
CREATE TABLE IF NOT EXISTS public.transactional_outbox (
    id BIGSERIAL PRIMARY KEY,
    event_type VARCHAR(100) NOT NULL,
    aggregate_type VARCHAR(100) NOT NULL,
    aggregate_id VARCHAR(100) NOT NULL,
    payload JSONB NOT NULL,
    status VARCHAR(30) NOT NULL DEFAULT 'PENDING',
    retry_count INT NOT NULL DEFAULT 0,
    max_retries INT NOT NULL DEFAULT 5,
    last_error TEXT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    processed_at TIMESTAMPTZ NULL
);
CREATE INDEX IF NOT EXISTS idx_outbox_pending ON public.transactional_outbox (status, created_at) WHERE status = 'PENDING';
```

```mermaid
sequenceDiagram
    autonumber
    actor Admin as مدير النظام
    participant App as Backend Service
    participant DB as PostgreSQL Transaction
    participant OutboxWorker as Outbox Background Daemon
    participant External as WhatsApp / Sockets / Push

    Admin->>App: اعتماد طلب إجازة (Approve Leave)
    App->>DB: BEGIN TRANSACTION
    App->>DB: UPDATE requests SET status = 'APPROVED', version = version + 1
    App->>DB: INSERT INTO request_status_history (...)
    App->>DB: INSERT INTO transactional_outbox (event_type: 'LEAVE_APPROVED', payload: {...})
    App->>DB: COMMIT TRANSACTION
    DB-->>App: Success Confirmed
    App-->>Admin: 200 OK (الموافقة مؤكدة ونهائية)

    Note over OutboxWorker,External: معالجة غير متزامنة تماماً لا تعطل استجابة العميل
    OutboxWorker->>DB: SELECT * FROM transactional_outbox WHERE status = 'PENDING' FOR UPDATE SKIP LOCKED
    OutboxWorker->>External: إرسال رسالة واتساب + بث Socket.IO
    External-->>OutboxWorker: تم التسليم بنجاح
    OutboxWorker->>DB: UPDATE transactional_outbox SET status = 'PROCESSED', processed_at = NOW()
```

#### ب. آلة الحالات الصارمة للطلبات والموافقات (State Machine Workflow)
منع أي انتقال غير مصرح به أو ارتداد للحالات السابقة:

```mermaid
stateDiagram-v2
    [*] --> DRAFT: إنشاء مسودة
    DRAFT --> PENDING_BRANCH: إرسال الطلب
    
    state PENDING_BRANCH {
        [*] --> BranchUnderReview
        BranchUnderReview --> PENDING_ADMIN: موافقة مدير الفرع
        BranchUnderReview --> REJECTED: رفض مدير الفرع
    }
    
    state PENDING_ADMIN {
        [*] --> AdminUnderReview
        AdminUnderReview --> APPROVED: موافقة الإدارة العليا
        AdminUnderReview --> REJECTED: رفض الإدارة العليا
    }
    
    APPROVED --> EXECUTED: ترحيل للرواتب / تطبيق بالجدول
    APPROVED --> CANCELLED: إلغاء إداري رسمي مسبب
    
    REJECTED --> [*]
    EXECUTED --> [*]
    CANCELLED --> [*]

    note right of APPROVED
        حالة نهائية معتمدة (Terminal Approved)
        يستحيل الرجوع منها إلى PENDING تلقائياً
        تتطلب إلغاءً رسمياً مسبباً بصلاحيات المالك
    end note
```

---

### 4. الفوائد المؤسسية للمعمارية المستهدفة (Business & Technical Benefits)

1. **القضاء التام على ارتداد الحالات وفقدان التعديلات:** بفضل المعاملات الذرية وحارس الإصدارات الرقمية OCC.
2. **تحليق سرعة الـ API والاستجابة:** انخفاض حجم حزم البيانات بنسبة 95% (تحويل الـ Payload من 5MB إلى أقل من 10KB لكل معاملة).
3. **سلامة المزامنة عند انقطاع الإنترنت:** دعم العمل غير المتصل دون خطر تضارب البيانات، بفضل مفاتيح عدم التكرار الذرية (Idempotency Keys).
4. **عزل الأعطال (Fault Tolerance):** في حال تعطل خدمة الواتساب أو شبكة الاتصالات، لا تتأثر حركة العمليات الإدارية أو تسجيل البصمات، بل تنتظر في الـ Outbox بهدوء حتى عودة الخدمة.
5. **قابلية التوسع الرأسي والأفقي (Scalability):** القدرة على تشغيل عدة خوادم Backend خلف الـ Load Balancer ومزامنة الإشعارات عبر Redis Pub/Sub دون أي تضارب.
