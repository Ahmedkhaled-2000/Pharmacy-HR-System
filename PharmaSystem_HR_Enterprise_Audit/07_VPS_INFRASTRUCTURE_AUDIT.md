# 🖥️ التدقيق الشامل للبنية التحتية والخادم السحابي VPS
## 07_VPS_INFRASTRUCTURE_AUDIT.md — تدقيق إعدادات السيرفر، الحاويات، والوكيل العكسي Nginx

---

### 1. بطاقة مواصفات البنية التحتية الحالية (VPS Infrastructure Profile)

بناءً على ملفات التكوين الفعلية (`scripts/nginx-pharma-new.conf`, `scripts/docker-compose.new-vps.yml`, `scripts/setup_new_vps.sh`):

| العنصر | المواصفات والتكوين المكتشف | الملاحظات الهندسية |
| :--- | :--- | :--- |
| **عنوان الخادم والنطاقات** | `169.58.214.20` / `169-58-214-20.sslip.io` / `pharmacore.site` | خادم سحابي مستقل VPS بنظام Linux (Ubuntu 22.04 LTS). |
| **الوكيل العكسي وموزع الأحمال** | **Nginx 1.24+** مثبت مباشرة على المضيف (Host Level). | يدعم HTTP/2 و WebSocket Proxying وضغط Gzip. |
| **شهادات التشفير والأمان** | **Let's Encrypt SSL/TLS** (بروتوكولات TLSv1.2 و TLSv1.3 فقط). | شهادة سارية تلقائية التجديد مع تشفير عالي الكفاءة (`HIGH:!aNULL:!MD5`). |
| **حاويات الخدمات (Docker Stack)** | Docker Compose v2 تدير 4 خدمات رئيسية بحاويات معزولة. | شبكة داخلية آمنة لا تكشف قواعد البيانات للإنترنت العام. |
| **قاعدة بيانات المضيف** | حاوية `hr-postgres` (`postgres:16-alpine`). | محددة بذاكرة 3.5GB مع إعدادات تخزين مؤقت احترافية. |
| **الذاكرة العشوائية السريعة** | حاوية `hr-redis` (`redis:7-alpine`). | محددة بذاكرة 600MB مع سياسة `allkeys-lru` وحفظ دوري كل دقيقتين. |
| **خادم التطبيق** | حاوية `hr-backend-server` (`Node.js v20+`). | معطى كوتة ذاكرة `NODE_OPTIONS="--max-old-space-size=2048"`. |
| **بوابة الواتساب** | حاوية `hr-whatsapp-server` على المنفذ `3100`. | معزولة في حاوية مستقلة لتفادي تأثير استهلاك متصفح Chrome/Puppeteer. |

---

### 2. تدقيق إعدادات الوكيل العكسي Nginx (Nginx Configuration Audit)

#### أ. تدقيق استثناء أجهزة البصمة الحيوية (ADMS Bypass Architecture)
- **ميزة هندسية بالغة الأهمية مكتشفة:**
  أجهزة البصمة القديمة (مثل ZKTeco MB20) لا تدعم تشفير SSL/TLS، كما أنها تفشل فوراً وتتوقف عن إرسال البصمات إذا تلقت إعادة توجيه `301 Moved Permanently` من المنفذ 80 إلى 443!
- **الحل المطبق في Nginx (`scripts/nginx-pharma-new.conf:20-29`):**
  تم إنشاء كتلة استثناء صريحة في خادم Port 80 لمسارات البصمة:
  ```nginx
  location ~* ^/(iclock|cdata|getrequest|devicecmd|fdata|ping|querydata) {
      proxy_pass http://127.0.0.1:5000;
      proxy_http_version 1.1;
      proxy_set_header Host $host;
      proxy_read_timeout 120s;
  }
  ```
  بينما يتم إعادة توجيه كافة المسارات الأخرى إلى HTTPS (`return 301 https://$host$request_uri;`). هذا التصميم ممتاز ويضمن استقرار ماكينات الصيدليات القديمة بنسبة 100%.

#### ب. تدقيق ترقية بروتوكول الـ WebSockets (Socket.IO Tunneling)
- تم تكوين خريطة الترقية بنجاح في أعلى الملف:
  ```nginx
  map $http_upgrade $connection_upgrade {
      default upgrade;
      '' close;
  }
  ```
  ويتم تمرير ترويسات `Upgrade` و `Connection` في مسارات `/socket.io/`، مما يوفر اتصال WebSocket دائم ومستقر دون انقطاع.

---

### 3. تدقيق حاويات Docker واستهلاك الموارد (Docker Resources & Memory Limits)

```yaml
# مقتطف من docker-compose.new-vps.yml
services:
  postgres:
    image: postgres:16-alpine
    command: >
      postgres -c shared_buffers=2048MB
               -c effective_cache_size=5120MB
               -c work_mem=16MB
               -c maintenance_work_mem=256MB
               -c max_connections=150
               -c wal_buffers=16MB
               -c random_page_cost=1.1
    deploy:
      resources:
        limits:
          memory: 3500M
```
- **نقاط القوة:**
  1. ضبط `shared_buffers` على 2048MB يسمح لـ PostgreSQL بالاحتفاظ بالجداول الساخنة في ذاكرة RAM السريعة.
  2. ضبط `random_page_cost=1.1` مثالي لأقراص NVMe SSD السريعة على الـ VPS.
  3. حظر المنافذ 5432 و 6379 وجعلها مرتبطة حصراً بـ `127.0.0.1` يمنع أي محاولة اتصال خارجي مباشر بقاعدة البيانات.

---

### 4. المخاطر التشغيلية المكتشفة على مستوى الـ VPS (Operational Risks)

#### أ. خطر امتلاء مساحة القرص بسبب سجلات Docker (Docker Logs Disk Exhaustion)
- **الملاحظة:** حاويات Docker لا تحتوي حالياً في ملف `docker-compose` على إعدادات `logging options` المحددة لحجم الملفات.
- **الخطر:** مع كثرة بصمات الحضور وطلبات الـ API، ينمو ملف `container-id-json.log` بشكل مستمر حتى يستهلك كامل مساحة الـ VPS، مما يتسبب في توقف قاعدة بيانات PostgreSQL فجأة بسبب خطأ `No space left on device`.
- **التوصية الإلزامية:** إضافة محدد السجلات الآتي لكل خدمة في Docker Compose:
  ```yaml
  logging:
    driver: "json-file"
    options:
      max-size: "50m"
      max-file: "5"
  ```

#### ب. غياب النشر المنعدم للتوقف (Lack of Zero-Downtime Deployment)
- حالياً عند تشغيل سكربت التحديث `scripts/deploy_backend.cjs`، يتم إيقاف الحاوية الحالية وإعادة تشغيلها، مما يتسبب في انقطاع خدمة الـ WebSockets لمدة تتراوح بين 5 إلى 15 ثانية وتوقف تسجيل البصمات للحظات.
- **التوصية:** اعتماد نمط النشر التدريجي (Rolling Deployment) عبر تشغيل حاويتين متوازيتين خلف Nginx وتمرير الحركة بالتبادل (Blue/Green Deployment).
