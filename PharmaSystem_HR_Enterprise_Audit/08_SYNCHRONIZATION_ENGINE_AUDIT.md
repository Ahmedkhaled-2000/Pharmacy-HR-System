# 🔄 التدقيق الشامل لمحرك المزامنة وإدارة عدم الاتصال
## 08_SYNCHRONIZATION_ENGINE_AUDIT.md — تدقيق المزامنة بين الأجهزة، المتصفحات، وهواتف الموظفين

---

### 1. تقييم معمارية المزامنة الحالية (Current Synchronization Architecture)

تتألف منظومة المزامنة الحالية من 4 قنوات اتصال تفاعلية:

```mermaid
flowchart LR
    subgraph ClientLayer["🖥️ الأجهزة والتبويبات"]
        TabA["تبويب A (المتصفح)"]
        TabB["تبويب B (المتصفح)"]
        Mobile["تطبيق الموبايل (Flutter)"]
        Kiosk["كشك الصيدلية"]
    end

    subgraph InternalSync["🔄 المزامنة الداخلية"]
        BC["BroadcastChannel<br/>(pharmacy-hr-live-sync)"]
        LocalDB["IndexedDB / Hive Boxes<br/>(Encrypted Offline Queue)"]
    end

    subgraph Transport["🌐 قنوات النقل الشبكي"]
        WS["WebSockets (Socket.IO)<br/>(delta:sync / state:updated)"]
        HTTP["REST API Engine<br/>(/api/sync/push & /settings/slice)"]
    end

    subgraph ServerCore["⚙️ خادم المزامنة المركزي"]
        RedisSync["Redis Fast-Ack (< 1ms)"]
        PGSync["PostgreSQL 16 (Authoritative)"]
    end

    TabA <-->|0ms Instant Message| BC
    TabB <-->|0ms Instant Message| BC
    TabA --> LocalDB
    Mobile --> LocalDB
    Kiosk --> LocalDB

    TabA <-->|Realtime Events| WS
    Mobile <-->|Realtime Events| WS
    TabA -->|Batch Push / Slices| HTTP
    Mobile -->|FIFO Outbox Push| HTTP

    WS <--> ServerCore
    HTTP <--> ServerCore
    ServerCore <--> RedisSync
    ServerCore <--> PGSync
```

---

### 2. تدقيق سيناريوهات الإنترنت الضعيف والانقطاع المؤقت (Weak Network & Resilience Matrix)

| السيناريو الواقعي | المعالجة الحالية في الكود | النتيجة الهندسية | الثغرة / الخطر |
| :--- | :--- | :--- | :--- |
| **انقطاع الإنترنت قبل إرسال الطلب** | يتم الاحتفاظ بالطلب في صندوق الـ Outbox المحلي (`addToPendingQueue` في الويب، و `offline_outbox_box` في فلاتر). | 🟢 ممتازة: تظهر شارة برتقالية توضح أن الحركة محفوظة محلياً. | لا يوجد خطر؛ الحركة محفوظة محلياً. |
| **انقطاع الاتصال أثناء الإرسال (فقدان الرد)** | السيرفر ينفذ الطلب، والعميل يفشل في استقبال 200 OK بسبب انقطاع التايم آوت. | 🟡 معالجة متوسطة: يعيد العميل المحاولة بـ Exponential Backoff. | 🔴 خطر: إذا لم يكن هناك `Idempotency-Key` صريح، قد تتكرر السلفة أو الإجازة مرتين! |
| **إغلاق التطبيق أو الصفحة أثناء الوردية** | يتم حفظ حالة الوردية محلياً في Hive / LocalStorage واستعادتها لحظياً (0ms Hydration). | 🟢 ممتازة: العداد مستمر ولا تعود الوردية لحالة "خارج الوردية". | مستقرة جداً بعد التحديثات الأخيرة. |
| **تعديل متزامن من جهازين لنفس الموظف** | يعتمد الخادم على سياسة "من يكتب أخيراً يفوز" (Last-Write-Wins) المبنية على التاريخ. | 🔴 فشل هندسي: السيرفر يقبل التعديل الثاني ويمسح تعديل الجهاز الأول (Lost Update). | لا يوجد OCC أو فحص للإصدار القديم. |
| **عودة الإنترنت بعد انقطاع لساعات** | تطلق دالة `NetworkConnectivityService` مزامنة فورية تلقائية لكافة الحركات المعلقة بالترتيب. | 🟢 ممتازة: ترتيب زمني صارم (FIFO Processing). | احتمال تصادم البيانات إذا تم تعديل نفس السجل على السيرفر أثناء الانقطاع. |

---

### 3. الثغرات المعمارية المكتشفة في محرك المزامنة (Core Synchronization Flaws)

#### أ. عيب سياسة Last-Write-Wins بدون Logical Clocks
- في دالة `smartMergeStates.js`، يتم فض النزاع بين نسختين من مصفوفة معينة عبر مقارنة `updatedAt`:
  ```javascript
  if (new Date(clientItem.updatedAt) > new Date(serverItem.updatedAt)) {
      merged[id] = clientItem;
  }
  ```
- **الكارثة:** إذا كان توقيت ساعة هاتف الموظف متقدماً بـ 15 دقيقة عن التوقيت الحقيقي (بسبب خطأ يدوي في ضبط هاتف المستخدم)، فإن كافة العمليات القديمة الصادرة من هذا الهاتف ستكتسح وتلغي كافة التعديلات الأحدث الصادرة من خادم النظام أو الأجهزة الأخرى!
- **الحل المؤسسي:** إلغاء الاعتماد كلياً على ساعات أجهزة العملاء (Client Wall Clock)، واستبدالها بـ **Server Monotonic Sequence Number** و **Entity Versioning**.

#### ب. استهلاك الباندويث عبر البث الشامل (Thundering Herd WebSocket Broadcast)
- عند حفظ أي شريحة صغيرة عبر `api/settings/slice`، يقوم الخادم ببث الحدث العام `io.emit('state:updated')` أو `io.emit('delta:sync')` لجميع التبويبات المتصلة.
- إذا كان هناك 40 فرعاً متصلاً في نفس الوقت، يتلقى 40 جهازاً كائن الحالة كاملاً، مما يسبب طفرة نقل بيانات لحظية في نفس الثانية (Network Spike) على خط إنترنت الـ VPS.

---

### 4. معمارية المزامنة المستهدفة (Target Sync Blueprint)

#### 1. جدول طابور التغييرات التسلسلي الموحد (Server Change Log Table)
```sql
CREATE TABLE IF NOT EXISTS public.system_change_feed (
    change_sequence BIGSERIAL PRIMARY KEY,
    entity_type VARCHAR(64) NOT NULL,
    entity_id VARCHAR(128) NOT NULL,
    action VARCHAR(20) NOT NULL, -- INSERT, UPDATE, DELETE
    delta_payload JSONB NOT NULL,
    entity_version INT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_change_feed_seq ON public.system_change_feed (change_sequence DESC);
```

#### 2. المزامنة الذكية القائمة على التسلسل (Sequence-Based Delta Sync)
- يحتفظ العميل برقم تسلسلي واحد: `last_known_sequence = 14500`.
- عند المزامنة، يطلب العميل فقط: `GET /api/sync/delta?since=14500`.
- يعيد السيرفر فقط السجلات التي تغيرت بعد هذا الرقم التسلسلي بحجم كيلوبايتات معدودة.
- هذه الآلية تمنع تماماً أي ارتداد للموافقات، وتضمن اتساق البيانات بنسبة 100% بين كافة المتصفحات والهواتف.
