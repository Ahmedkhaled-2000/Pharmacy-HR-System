# خطة التنفيذ المتكاملة (4 مراحل): مركز تقارير وتحكم واتساب إدارة المشتريات (OutStock Procurement WhatsApp & Excel Control Suite)

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:subagent-driven-development` (recommended) or `superpowers:executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** تمكين مركز واتساب إدارة المشتريات من إرسال طلبات الفروع والنواقص وتقارير كافة الحالات على حدة (نصاً وملفات Excel احترافية) إلى عدة أرقام لمدير وفريق المشتريات (مع صلاحية مدير المشتريات لإضافة وإدارة أرقامه وأرقام فريقه)، وتوفير تحكم عكسي كامل بالرد على صنف محدد أو كل الأصناف عبر روابط ويب تفاعلية أو أوامر واتساب مباشرة، مع أمر مساعدة تفاعلي يعرض كافة الأوامر المتاحة عبر الواتساب.

**Architecture:** بناء محرك تقارير وملفات إكسل خادمي (`server/outstock-procurement-reports.js`) ومحرك ردود وروابط موقّعة (`server/outstock-procurement-wa-control.js`) مرتبطَين بـ 4 جداول معيارية في PostgreSQL، مع ترقية `server/whatsapp-server.js` لدعم إرسال مستندات `.xlsx` وتمرير أوامر المشتريات والمساعدة، وإعادة هيكلة `ProcurementWhatsAppCenterTab.jsx` بـ 3 تبويبات احترافية متكاملة.

**Tech Stack:** Node.js (Express), PostgreSQL (`pg`), Baileys WhatsApp (`server/whatsapp-server.js`), ExcelJS (`^4.4.0`), Socket.io, React 18, Lucide Icons.

**Spec:** مبنية على متطلبات المستخدم المعتمدة في هذه الجلسة والفحص المباشر للكود القائم (`ProcurementWhatsAppCenterTab.jsx`, `outstock-manager.js`, `whatsapp-server.js`, `request-whatsapp-notifier.js`, `outstockExcelExporter.js`).

---

## Global Constraints

- **حفظ البيانات الحالية ومنع كسر السكيما:** يمنع حذف أو تعديل أعمدة الجداول القائمة بشكل مدمر؛ أي توسعة تتم بجداول جديدة أو `ADD COLUMN IF NOT EXISTS`.
- **خصوصية العملاء الصارمة:** في تقارير المشتريات المرسلة للفريق أو بصيغة Excel، يُمنع إظهار رقم هاتف العميل أو بياناته الحساسة؛ يُعرض فقط نوع الطلب (`طلب عميل نقدي` أو `طلب رصيد للفرع`) واسم الفرع والصيدلي.
- **عزل تصنيفات الصلاحيات:** مستلمو `cosmetics_officer` لا يتلقون ولا يطّلعون إلا على أصناف `cosmetics`، بينما يُطبق `allowed_branches` على مسؤولي المشتريات المقيدين بفروع محددة.
- **حماية الروابط السريعة من معاينة الواتساب:** مسار `GET` لفتح بطاقة القرار السريع للرابط لا ينفذ أي تغيير حالة أبداً؛ التنفيذ يتم حصراً عبر `POST` ذري بعد تحقق التوكن.
- **توافق الإنتاج (Docker/VPS):** نقل `exceljs` من `devDependencies` إلى `dependencies` في `package.json` ليعمل توليد الإكسل في بيئة الخادم.
- **صلاحيات إدارة الأرقام:** منح **مدير المشتريات** (`procurement_manager`) والمالك (`owner`) صلاحية إضافة وتعديل وحذف أرقام مدير المشتريات وأرقام فريق المشتريات، مع تسجيل كل تعديل في `outstock_audit_logs` وحفظ نسخة `configRevision` لمنع ارتداد الأرقام المحذوفة.
- **التحقق بالأدلة:** كل مهمة تنتهي باختبار فعلي وتشغيل حزمة الاختبارات المخصصة + `oxlint --quiet src` + `npm run build` قبل الإغلاق.

---

## Review Focus

1. **مشكلة معرفات `@lid` في واتساب:** قد يرسل مدير المشتريات أمر واتساب أو `اوامر المشتريات` من حساب مرتبط بـ `@lid` وليس `@s.whatsapp.net`؛ يجب أن يحل الخادم `senderLid` إلى رقم الهاتف الحقيقي عبر `resolveLidToPhone` وأن يحفظ `whatsapp_lid` تلقائياً في `outstock_procurement_whatsapp_recipients` حتى لا يُرفض المرسل المصرح له.
2. **تضارب القرار المتزامن من رقمين (Race Condition):** إذا فتح عضوان من فريق المشتريات نفس رابط القرار أو ردا على نفس الكود القصير `P101` في نفس اللحظة، يجب أن يقفل التنفيذ الصفوف بـ `SELECT ... FOR UPDATE` ويُرجع للثاني رسالة واضحة بأن الصنف حُسم مسبقاً ومن قام بحسمه بدلاً من الكتابة فوق قراره.
3. **تجاوز حد أحرف رسائل الواتساب في التقارير الكبيرة:** إذا احتوى التقرير النصي على 80+ صنفاً أو طُلبت كافة الحالات على حدة، يجب أن يقسم المحرك الرسالة إلى أجزاء (`replies[]` بحد أقصى ~3500 حرف للجزء) ويرسلها متتابعة بنفس آلية `whatsapp-server.js` مع ربط `wa_message_id` بكل جزء.
4. **رسالة "إزالة/حماية" حالة `in_preparation` عند تعديل الكمية أو التوفير:** عند نقل بند من `pending` إلى `in_preparation` ثم لاحقاً إلى `available` بكمية معدلة، يجب أن يحتفظ `original_quantity` بالكمية الأولى الأصلية وأن يتم تحديث إجماليات الفاتورة وإشعار الفرع بشكل صحيح.
5. **أمر المساعدة (`اوامر المشتريات`) لمرسل غير مصرح له أو بمستوى صلاحية مقيدة:** إذا أرسل رقم غير مسجل أمر `اوامر المشتريات` يجب تجاهله بصمت أمني (أو رفضه دون كشف أسرار)، وإذا أرسله مسؤول تجميل مقيد يجب أن يعرض الأمر الأوامر المسموحة لنطاقه فقط (بدون أوامر تعديل أو سحب تقارير الأدوية).

---

## File Structure (خريطة الملفات الجديدة والمعدّلة)

| الملف | الإجراء | المسؤولية الواضحة |
| :--- | :--- | :--- |
| `package.json` | Modify | نقل `exceljs` إلى `dependencies` |
| `server/whatsapp-server.js` | Modify | دعم `documentBase64` + `documentMimeType` في `/send` و`/api/send-media` و`/send-bulk`، وتوجيه أوامر المشتريات والردود وأمر `اوامر المشتريات` إلى الباك إند مع دعم إرجاع ملف Excel أو أجزاء نصية متعددة |
| `server/outstock-procurement-excel.js` | Create | توليد شيت ExcelJS الفاخر على الخادم (ترويسة KPI، كشف مجمع للموزعين مع أفضل مورد/خصم، تبويب لكل حالة على حدة، تبويب النواقص، عمود `HYPERLINK` للقرار السريع، وأعمدة جاهزة للـ Round-Trip Excel) |
| `server/outstock-procurement-reports.js` | Create | محرك استعلامات وتجميع تقارير المشتريات (فلترة الفروع، التصنيفات الأربعة، الحالات، تقسيم كل حالة على حدة، التقسيم النصي الذكي `3500` حرف، وحفظ سجل `dispatches` وأكواد `tokens`) |
| `server/outstock-procurement-wa-control.js` | Create | محرك إدارة أرقام فريق ومديري المشتريات، محلل أوامر الواتساب الفردية والجماعية والمتعددة الأسطر، أمر المساعدة `اوامر المشتريات`، مولّد وصفحات الروابط التفاعلية (`/api/outstock/wa-action/...`)، وتنفيذ القرارات مع قفل التزامن |
| `server/outstock-whatsapp-templates.js` | Modify | إضافة القوالب الرسمية الجديدة في الكتالوج: تقرير طلبات الفروع للمشتريات، تقرير النواقص، تقرير الحالة المستقلة، وقالب قائمة أوامر الواتساب |
| `server/outstock-manager.js` | Modify | إضافة الجداول الـ 4 في التهيئة، ربط مسارات `/api/outstock/procurement/whatsapp/*`، ترقية إشعار الطلب الجديد `POST /api/outstock/orders` ليُرسل لجميع أرقام المشتريات المطابقة للنطاق، وتفعيل شيطان الجدولة المدمج |
| `src/utils/outstockApiClient.js` | Modify | إضافة دوال العميل لـ APIs التقارير والأرقام المتعددة والجدولة وإرسال الإكسل والاختبار |
| `src/components/outstock/procurement/ProcurementWhatsAppCenterTab.jsx` | Modify | إعادة هيكلة الصفحة إلى 3 تبويبات: (1) مراسلة الفروع، (2) إرسال تقارير الطلبات والنواقص للمشتريات (نص + إكسل + رابط)، (3) إدارة أرقام مدير وفريق المشتريات والجدولة التلقائية |
| `src/components/outstock/procurement/ProcurementReportsDispatchPanel.jsx` | Create | مكون تبويب إرسال التقارير للمشتريات (الفلاتر، المعاينة الحية، الإرسال النصي والإكسل والباقة الكاملة) |
| `src/components/outstock/procurement/ProcurementTeamNumbersPanel.jsx` | Create | مكون تبويب إدارة أرقام مدير وفريق المشتريات والجدولة التلقائية (CRUD الأرقام + الصلاحيات + اختبار إرسال أمر المساعدة) |
| `tests/procurement_whatsapp_reports_control_test.mjs` | Create | اختبارات شاملة لوحدات التقارير والإكسل والأوامر والروابط وتعدد الأرقام والصلاحيات |

---

## المرحلة 1: البنية التحتية، قاعدة البيانات، ودعم Excel في خادم الواتساب

### Task 1: تهيئة `package.json` وإنشاء الجداول الـ 4 في PostgreSQL

**Files:**
- Modify: `package.json:29-59`
- Modify: `server/outstock-manager.js:780-810`
- Test: `tests/procurement_whatsapp_reports_control_test.mjs`

**Interfaces:**
- Produces: PostgreSQL tables `public.outstock_procurement_whatsapp_recipients`, `public.outstock_procurement_wa_dispatches`, `public.outstock_procurement_wa_tokens`, `public.outstock_procurement_wa_schedules`.

- [ ] **Step 1: كتابة اختبار التحقق من وجود الجداول الـ 4 والقيود والفهارس**

إنشاء ملف `tests/procurement_whatsapp_reports_control_test.mjs` باختبار أولي يتحقق من وجود الجداول الأربعة وعمود `whatsapp_lid` وفهارس `token_hash` و`wa_message_id` واستيراد `exceljs` من `dependencies`.

- [ ] **Step 2: تشغيل الاختبار للتأكد من فشله قبل التطبيق**

Run: `node tests/procurement_whatsapp_reports_control_test.mjs`
Expected: FAIL because the 4 tables and module exports do not exist yet.

- [ ] **Step 3: نقل `exceljs` إلى `dependencies` وإضافة SQL الجداول الـ 4 في `server/outstock-manager.js`**

في `package.json` نقل `"exceljs": "^4.4.0"` إلى `dependencies`.
في `server/outstock-manager.js` داخل `schemaSql`:
1. `outstock_procurement_whatsapp_recipients` (`id`, `user_id`, `label`, `phone` UNIQUE, `whatsapp_lid`, `role`, `is_active`, `allowed_branches` JSONB, `allowed_categories` JSONB, `can_receive_realtime_orders`, `can_receive_scheduled_reports`, `can_receive_deficiencies`, `can_decide_via_whatsapp`, `can_modify_quantity`, `can_request_reports`, `pin_code_hash`, `created_by`, `created_at`, `updated_at`).
2. `outstock_procurement_wa_dispatches` (`id`, `batch_code` UNIQUE, `wa_message_id`, `recipient_id`, `recipient_phone`, `dispatch_source`, `filters_json`, `item_ids_snapshot`, `items_count`, `has_excel`, `created_by`, `created_at`).
3. `outstock_procurement_wa_tokens` (`id`, `dispatch_id`, `short_code`, `token_hash` UNIQUE, `scope_type`, `target_item_ids`, `branch_id`, `medication_name`, `recipient_phone`, `status`, `decided_at`, `decided_by`, `decided_via`, `expires_at`, `created_at`).
4. `outstock_procurement_wa_schedules` (`id`, `name`, `cron_expression`, `is_enabled`, `filters_json`, `output_format`, `recipient_ids`, `last_run_at`, `last_status`, `created_by`, `created_at`, `updated_at`).
5. **ترحيل تلقائي غير مدمر (Auto-Seed):** عند التشغيل لأول مرة، إذا كان جدول المستلمين فارغاً وكان في `general_settings` رقم `procurementWhatsappPhone` أو `cosmeticsWhatsappPhone`، يُدرجا تلقائياً كصفوف ابتدائية في الجدول الجديد.

- [ ] **Step 4: التحقق من التمرير**

Run: `node --check server/outstock-manager.js && node tests/procurement_whatsapp_reports_control_test.mjs`
Expected: Syntax OK + Schema test PASS.

- [ ] **Step 5: Commit**

```bash
git add package.json server/outstock-manager.js tests/procurement_whatsapp_reports_control_test.mjs
git commit -m "feat(db): add procurement whatsapp recipients, dispatches, tokens & schedules tables"
```

---

### Task 2: ترقية `server/whatsapp-server.js` لدعم إرسال `.xlsx` وتمرير أوامر المشتريات وأمر المساعدة

**Files:**
- Modify: `server/whatsapp-server.js:471-608`, `server/whatsapp-server.js:1064-1215`, `server/whatsapp-server.js:1222-1315`
- Test: `tests/procurement_whatsapp_reports_control_test.mjs`

**Interfaces:**
- Consumes: `POST /api/outstock/whatsapp/inbound-decision` (من Task 5/6)
- Produces: دعم `documentBase64` + `documentMimeType` في `/send`, `/api/send-media`, `/send-bulk`، وإرسال `replies[]` أو `documentBase64` الراجعة من الباك إند.

- [ ] **Step 1: كتابة اختبار وحدة لمطابقة الأوامر الواردة وتجهيز payload إرسال الإكسل**

اختبار دالة مساعدة مُصدّرة مثل `shouldRouteToProcurementBot(text, hasQuotedMsg)` تتحقق من مطابقة:
- `اوامر المشتريات` / `أوامر المشتريات` / `مساعدة المشتريات` / `!اوامر`
- `تقرير المشتريات` / `طلبات الفروع` / `النواقص` / `تقرير فرع ...`
- `متوفر P101` / `غير متوفر P101` / `كمية 3 P101` / `تجهيز P101` / `الكل متوفر` / ردود متعددة الأسطر تبدأ بأكواد `P\d+`
- وألا تتصادم مع أوامر شؤون العاملين (`!طلبات` أو أكواد HR مثل `RQ...`) أو أوامر المطور (`dev_master`).

- [ ] **Step 2: تشغيل الاختبار للتأكد من فشله**

Run: `node tests/procurement_whatsapp_reports_control_test.mjs`
Expected: FAIL because `shouldRouteToProcurementBot` does not exist.

- [ ] **Step 3: تعديل `server/whatsapp-server.js`**

1. في `app.post(['/send', '/api/send', '/send-message', '/api/send-message', '/send-media', '/api/send-media'])` وفي `/send-bulk`:
   - قراءة `documentBase64`, `documentMimeType` من `req.body`.
   - التحقق في شرط الإدخال بقبول `documentBase64`.
   - عند وجود `documentBase64`: إرسال `{ document: Buffer.from(documentBase64, 'base64'), mimetype: documentMimeType || 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', fileName: fileName || 'Procurement_Report.xlsx', caption: message || '' }`.
   - تسجيل `hasDocument: Boolean(documentBase64)` في `activeSession.logs`.
2. في معالج الرسائل الواردة `messages.upsert`:
   - إضافة دالة `shouldRouteToProcurementBot(trimmed, Boolean(quotedMessageId))` وتصديرها للاختبار.
   - توجيه الرسالة أولاً (بعد `isOutstockBotCmd` للمالك إذا طابقت أمر المراقبة العام، أو مع دمجه بذكاء) إلى `POST /api/outstock/whatsapp/inbound-decision` مع `{ sessionId: this.sessionId, senderPhone, senderLid, senderJid, quotedMessageId, message: trimmed }`.
   - إذا عاد الباك إند بـ `handled: true`:
     - إرسال `documentBase64` (سواء Excel أو PDF) إن وُجد مع `caption: data.reply || ''`.
     - إرسال كل الرسائل النصية في `data.replies[]` متتابعة بفاصل `250ms`، مع اقتباس الرسالة الأصلية في الجزء الأول فقط، وتخزين `sentMsg.key.id` إن لزم للربط اللاحق.

- [ ] **Step 4: التحقق من التمرير**

Run: `node --check server/whatsapp-server.js && node tests/procurement_whatsapp_reports_control_test.mjs`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add server/whatsapp-server.js tests/procurement_whatsapp_reports_control_test.mjs
git commit -m "feat(wa): support xlsx document dispatch & procurement inbound bot routing"
```

---

## المرحلة 2: محرك تقارير المشتريات وتوليد شيت الإكسل الفاخر

### Task 3: بناء مولد الإكسل الخادمي الفاخر (`server/outstock-procurement-excel.js`)

**Files:**
- Create: `server/outstock-procurement-excel.js`
- Test: `tests/procurement_whatsapp_reports_control_test.mjs`

**Interfaces:**
- Consumes: مخرجات محرك التقارير (`reportData`: `summary`, `aggregatedItems`, `itemsByStatus`, `deficiencies`, `actionLinksMap`).
- Produces: `buildProcurementReportExcelBuffer(reportData, options) => Promise<{ buffer: Buffer, fileName: string, sheetsCount: number }>`.

- [ ] **Step 1: كتابة اختبار توليد Workbook متعدد الأوراق والتحقق من محتواه بـ `ExcelJS`**

اختبار يتأكد من:
1. الورقة الأولى `الملخص التنفيذي` موجودة باتجاه `rightToLeft: true` وتحتوي أرقام KPIs دقيقة.
2. الورقة الثانية `كشف المشتريات المجمع` تحتوي معادلات `SUM` و`D*G` وعمود `أفضل مورد وأعلى خصم`.
3. عند تمرير `splitByStatus: true` مع بيانات تغطي الـ 5 حالات، يتم إنشاء تبويبات مستقلة لكل حالة: `بانتظار القرار`، `قيد التجهيز`، `النواقص الحرجة`، `متوفر بالمشتريات`، `المسلمة`.
4. عمود `إجراء سريع` يحتوي على `HYPERLINK` صحيح لبطاقة القرار، ولا يظهر رقم هاتف العميل في أي خلية بالملف.
5. وجود عمود `_item_ids_key` المخفي وبيانات التحقق (Data Validation dropdown) لدعم الـ Round-Trip Excel لاحقاً.

- [ ] **Step 2: تشغيل الاختبار للتأكد من فشله**

Run: `node tests/procurement_whatsapp_reports_control_test.mjs`
Expected: FAIL because `server/outstock-procurement-excel.js` does not exist.

- [ ] **Step 3: تنفيذ `server/outstock-procurement-excel.js`**

- استخدام نفس نظام الألوان والخطوط والحدود الملكية في `src/utils/outstockExcelExporter.js` (`THEME`, `THIN_BORDER`, `views: [{ rightToLeft: true, showGridLines: true, state: 'frozen' }]`).
- تفعيل `autoFilter` على صف العناوين في كل ورقة تفاصيل.
- تمييز سطور الطلبات ذات العربون المدفوع (`paidAmount > 0`) أو الموسومة بعاجل بشارة `🔴 أولوية وعربون`.
- ضبط عرض الأعمدة تلقائياً وارتفاع الصفوف مع `wrapText: true`.

- [ ] **Step 4: التحقق من التمرير**

Run: `node --check server/outstock-procurement-excel.js && node tests/procurement_whatsapp_reports_control_test.mjs`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add server/outstock-procurement-excel.js tests/procurement_whatsapp_reports_control_test.mjs
git commit -m "feat(excel): add luxury multi-sheet server ExcelJS generator for procurement reports"
```

---

### Task 4: بناء محرك استعلام التقارير وصياغة الرسائل النصية الذكية (`server/outstock-procurement-reports.js`) + القوالب

**Files:**
- Create: `server/outstock-procurement-reports.js`
- Modify: `server/outstock-whatsapp-templates.js`
- Test: `tests/procurement_whatsapp_reports_control_test.mjs`

**Interfaces:**
- Consumes: `buildProcurementReportExcelBuffer` من Task 3، وجداول `outstock_orders`, `outstock_order_items`, `outstock_deficiencies`, `outstock_supplier_invoice_items`.
- Produces:
  - `compileProcurementBranchOrdersReport(db, filters, actorScope)`
  - `formatProcurementReportWhatsAppChunks(reportData, options) => string[]`
  - `dispatchProcurementReportToRecipients(db, { filters, format, recipientIds, source, actorName, baseUrl })`

- [ ] **Step 1: كتابة اختبار لمحرك التقارير وتقسيم الحالات والفروع والتصنيفات**

اختبار يغطي:
1. فلترة فرع محدد مقابل `all` الفروع.
2. فلترة تصنيف محدد (`medication`, `medical_supplies`, `paperwork`, `cosmetics`, `medication_supplies_paperwork`) مقابل `all`.
3. عزل `cosmetics_officer` (يرى `cosmetics` فقط) وعزل `allowed_branches` للمسؤول المساعد.
4. وضع `splitByStatus: true` يُرجع مصفوفة `replies[]` بحيث تكون كل حالة (`pending`, `in_preparation`, `unavailable_in_market`, `available_by_procurement`, `delivered`) + قسم `deficiencies` في رسالة مستقلة لا تتجاوز `3600` حرف للرسالة الواحدة.
5. إخفاء أرقام هواتف العملاء تماماً من كل الرسائل.

- [ ] **Step 2: تشغيل الاختبار للتأكد من فشله**

Run: `node tests/procurement_whatsapp_reports_control_test.mjs`
Expected: FAIL.

- [ ] **Step 3: تنفيذ `server/outstock-procurement-reports.js` وإضافة القوالب في `server/outstock-whatsapp-templates.js`**

- إضافة 4 قوالب جديدة في `OUTSTOCK_TEMPLATE_CATALOG` (داخل مجموعة `procurement_to_branch` أو مجموعة جديدة `procurement_reports`):
  1. `proc_branch_orders_report_header` (ترويسة تقرير طلبات الفروع للمشتريات)
  2. `proc_deficiencies_report` (تقرير أدوية النواقص الحرجة للمشتريات)
  3. `proc_status_separated_report` (كشف حالة محددة مستقلة)
  4. `proc_whatsapp_commands_help` (دليل أوامر الواتساب لإدارة المشتريات)
- توليد أكواد قصيرة متتابعة (`P101`, `P102`...) ورمز دفعة (`B204`) وتخزينها في `outstock_procurement_wa_tokens` و`outstock_procurement_wa_dispatches` عند الإرسال.
- دعم الإرسال لكل مستلم مطابق لنطاقه (إن لم يكن المستلم يملك صلاحية `cosmetics` مثلاً، لا تصله أصناف التجميل في تقريره المرسل!).

- [ ] **Step 4: التحقق من التمرير**

Run: `node --check server/outstock-procurement-reports.js server/outstock-whatsapp-templates.js && node tests/procurement_whatsapp_reports_control_test.mjs`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add server/outstock-procurement-reports.js server/outstock-whatsapp-templates.js tests/procurement_whatsapp_reports_control_test.mjs
git commit -m "feat(reports): build branch/category/status-separated procurement report & chunking engine"
```

---

## المرحلة 3: محرك التحكم الكامل (الروابط التفاعلية + أوامر الواتساب + أمر المساعدة)

### Task 5: بناء محرك إدارة الأرقام المتعددة وصلاحيات مدير المشتريات والروابط السريعة (`server/outstock-procurement-wa-control.js`)

**Files:**
- Create: `server/outstock-procurement-wa-control.js`
- Modify: `server/outstock-manager.js:15616-15888` (تصدير أو ربط `executeSingleItemProcurementAction` و`sendProcurementDecisionWhatsAppToBranch` مع إمكانية إشعار الفرع اختيارياً عند `in_preparation`)
- Test: `tests/procurement_whatsapp_reports_control_test.mjs`

**Interfaces:**
- Produces:
  - `canManageProcurementRecipients(outstockUser)` — يُرجع `true` لـ `owner` و`procurement_manager` (و`outstock_procurement_manager` / `isProcurementManager`).
  - `listProcurementRecipients(db)`, `upsertProcurementRecipient(db, data, actor)`, `deleteProcurementRecipient(db, id, actor)`
  - `createProcurementMagicTokens(db, { dispatchId, items, recipientPhone, scopeType })`
  - `renderProcurementMagicActionHtml(db, token)` — صفحة Mobile-First متجاوبة لصنف واحد أو لوحة دفعة كاملة مع أزرار (متوفر / تعديل كمية / قيد التجهيز / غير متوفر + سبب + بدائل Drug Eye).
  - `executeProcurementMagicAction(db, io, payload)` — تنفيذ ذري مع `SELECT ... FOR UPDATE` وحرق/تحديث التوكن وبث `Socket.io` وإرسال تقرير واتساب للفرع.

- [ ] **Step 1: كتابة اختبارات إدارة الأرقام والروابط السريعة ومنع التضارب**

اختبارات تغطي:
1. `procurement_manager` يستطيع إضافة رقم جديد لمدير المشتريات وإضافة أرقام فريق المشتريات وتعديلها وحذفها، بينما `procurement_officer` العادي يُرفض بـ `403`.
2. `GET /api/outstock/wa-action/view/:token` لا يغيّر أي حالة في قاعدة البيانات (حماية من link-preview bots).
3. `POST /api/outstock/wa-action/execute` ينفذ القرارات الأربعة (`available`, `available` مع `modifiedQuantity`, `in_preparation`, `unavailable` مع `notes` السبب)، ويمنع التنفيذ المزدوج عند استدعائه مرتين لنفس الصنف بنفس التوكن.
4. لوحة الدفعة (`batch_portal`) تنفذ قراراً جماعياً على "كل الأصناف" أو مجموعة مختارة في طلب واحد.

- [ ] **Step 2: تشغيل الاختبار للتأكد من فشله**

Run: `node tests/procurement_whatsapp_reports_control_test.mjs`
Expected: FAIL.

- [ ] **Step 3: تنفيذ إدارة الأرقام وصفحات الروابط السريعة في `server/outstock-procurement-wa-control.js`**

- تصميم صفحة HTML/JS مدمجة RTL متوافقة تماماً مع شاشات الموبايل، تدعم:
  - البحث والفلترة داخل الدفعة.
  - تحديد الكل / تحديد أصناف معينة + شريط إجراء جماعي ثابت أسفل الشاشة.
  - اختيار أسباب جاهزة لعدم التوفر + كتابة سبب مخصص + عرض أقرب بدائل من `eda-drugeye-catalog` عند توفرها.
  - حفظ `outstock_audit_logs` مع `via: 'wa_magic_link'`.

- [ ] **Step 4: التحقق من التمرير**

Run: `node --check server/outstock-procurement-wa-control.js && node tests/procurement_whatsapp_reports_control_test.mjs`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add server/outstock-procurement-wa-control.js server/outstock-manager.js tests/procurement_whatsapp_reports_control_test.mjs
git commit -m "feat(control): add multi-recipient manager permissions & interactive mobile decision links"
```

---

### Task 6: محلل أوامر الواتساب العكسية + أمر استعراض قائمة الأوامر (`اوامر المشتريات`) + الجدولة

**Files:**
- Modify: `server/outstock-procurement-wa-control.js`
- Modify: `server/outstock-manager.js` (تسجيل المسارات، تحديث إشعار الطلب الجديد `POST /api/outstock/orders` ليشمل كل أرقام المشتريات المطابقة للنطاق، وتشغيل شيطان الجدولة)
- Test: `tests/procurement_whatsapp_reports_control_test.mjs`

**Interfaces:**
- Consumes: `compileProcurementBranchOrdersReport`, `buildProcurementReportExcelBuffer`, `executeSingleItemProcurementAction`.
- Produces:
  - `parseProcurementWhatsAppCommand(text)`
  - `handleIncomingProcurementWhatsAppCommand(db, io, payload)`
  - `buildProcurementCommandsHelpMessage(recipient)` — تبني رسالة شاملة بأوامر الواتساب المتاحة مصنفة بوضوح ومخصصة حسب صلاحيات المرسل!
  - مسارات API في `outstock-manager.js`:
    - `GET/POST/PUT/DELETE /api/outstock/procurement/whatsapp/recipients`
    - `GET/POST /api/outstock/procurement/whatsapp/reports/preview`
    - `POST /api/outstock/procurement/whatsapp/reports/send`
    - `POST /api/outstock/procurement/whatsapp/reports/export-excel`
    - `GET/POST/PUT/DELETE /api/outstock/procurement/whatsapp/schedules`
    - `POST /api/outstock/whatsapp/inbound-decision`
    - `GET /api/outstock/wa-action/view/:token`
    - `POST /api/outstock/wa-action/execute`

- [ ] **Step 1: كتابة اختبارات محلل الأوامر وأمر المساعدة**

اختبارات تتحقق من:
1. إرسال `اوامر المشتريات` أو `أوامر المشتريات` أو `مساعدة المشتريات` أو `!اوامر` يرد بقائمة الأوامر الكاملة مقسمة إلى (أوامر سحب التقارير والإكسل، أوامر الرد على صنف محدد، أوامر الرد الجماعي والمتعدد الأسطر)، مع إخفاء أوامر التعديل عن مستلم `can_decide_via_whatsapp = false`.
2. إرسال `تقرير فرع المعادي دواء اكسل` يستخرج الفلاتر `{ branchQuery: 'المعادي', category: 'medication', format: 'excel' }`.
3. إرسال `تقرير كل الفروع النواقص` يستخرج `{ branchId: 'all', status: 'unavailable_in_market' }`.
4. إرسال `P101 متوفر`، `P102 كمية 4 نقص بالمخزن`، `P103 تجهيز غدا`، `P104 غير متوفر نقص مصنع`، أو `الكل متوفر` (مع `quotedMessageId`)، أو رد متعدد الأسطر يعالجها المحرك وينفذها بدقة ويرد بتقرير مختصر بما تم حسمه.
5. إرسال أمر من رقم غير مصرح به يُرجع `{ handled: false }` ولا ينفذ أي إجراء.

- [ ] **Step 2: تشغيل الاختبار للتأكد من فشله**

Run: `node tests/procurement_whatsapp_reports_control_test.mjs`
Expected: FAIL.

- [ ] **Step 3: تنفيذ محلل الأوامر، أمر المساعدة، ربط `outstock-manager.js` وتعدد المستلمين في `POST /api/outstock/orders`**

- في `POST /api/outstock/orders` ([outstock-manager.js](file:///i:/Project/HR%20last/HR%20New/server/outstock-manager.js#L3949-L4073)):
  - بدلاً من قراءة رقم وحيد فقط من `general_settings`، يجلب كافة المستلمين الفعالين من `outstock_procurement_whatsapp_recipients` حيث `can_receive_realtime_orders = true` ويطابق `allowed_branches` و`allowed_categories`، ويرفق بكل رسالة كوداً قصيراً (`Pxxx`) ورابط القرار السريع (`GET /api/outstock/wa-action/view/...`).
- إضافة شيطان الجدولة `startProcurementReportSchedulerDaemon(db)` في `outstock-manager.js` يعمل كل دقيقة بفحص `outstock_procurement_wa_schedules`.

- [ ] **Step 4: التحقق من التمرير**

Run: `node --check server/outstock-manager.js server/outstock-procurement-wa-control.js && node tests/procurement_whatsapp_reports_control_test.mjs`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add server/outstock-procurement-wa-control.js server/outstock-manager.js tests/procurement_whatsapp_reports_control_test.mjs
git commit -m "feat(bot): implement procurement whatsapp commands, multi-line batch parser & help command"
```

---

## المرحلة 4: واجهة المستخدم الاحترافية (`UI/UX`) والتحقق النهائي الشامل

### Task 7: تطوير دوال العميل والمكونات الجديدة (`ProcurementReportsDispatchPanel.jsx` و`ProcurementTeamNumbersPanel.jsx`) وربط `ProcurementWhatsAppCenterTab.jsx`

**Files:**
- Modify: `src/utils/outstockApiClient.js`
- Create: `src/components/outstock/procurement/ProcurementReportsDispatchPanel.jsx`
- Create: `src/components/outstock/procurement/ProcurementTeamNumbersPanel.jsx`
- Modify: `src/components/outstock/procurement/ProcurementWhatsAppCenterTab.jsx:40-1086`

**Interfaces:**
- Consumes: جميع مسارات `/api/outstock/procurement/whatsapp/*` عبر `outstockApiClient.js`.
- Produces: واجهة بـ 3 تبويبات داخل `ProcurementWhatsAppCenterTab.jsx` مع تمرير `currentUser` من `OutstockSystemView.jsx` لتحديد صلاحيات `owner` و`procurement_manager` داخل الواجهة.

- [ ] **Step 1: التحقق من تمرير `currentUser` لـ `ProcurementWhatsAppCenterTab` في `OutstockSystemView.jsx`**

فحص موضع استدعاء `<ProcurementWhatsAppCenterTab />` في `src/components/outstock/OutstockSystemView.jsx` وتمرير `currentUser={currentUser}` و`userRole={userRole}`.

- [ ] **Step 2: إضافة دوال API في `src/utils/outstockApiClient.js`**

- `outstockGetProcurementWaRecipients()`, `outstockSaveProcurementWaRecipient(payload)`, `outstockDeleteProcurementWaRecipient(id)`
- `outstockPreviewProcurementWaReport(filters)`, `outstockSendProcurementWaReport(payload)`, `outstockDownloadProcurementWaExcel(filters)`
- `outstockGetProcurementWaSchedules()`, `outstockSaveProcurementWaSchedule(payload)`, `outstockDeleteProcurementWaSchedule(id)`

- [ ] **Step 3: إنشاء `ProcurementReportsDispatchPanel.jsx`**

- **شريط المستلمين:** اختيار مستهدفين متعددين من أرقام مدير وفريق المشتريات (أو رقم مخصص سريع).
- **فلاتر متكاملة:**
  - نطاق الفروع: زر `كافة الفروع` + اختيار متعدد أو فرع واحد.
  - تصنيف الأصناف: أزرار بالشارات والأيقونات (`الكل` | `💊 أدوية` | `🩺 مستلزمات` | `📄 ورقيات` | `💄 تجميل`).
  - الحالات: checkboxes متعددة لـ (`بانتظار القرار`، `قيد التجهيز`، `النواقص الحرجة`، `متوفر بالمشتريات`، `المسلمة`) + زر سريع **"إرسال كافة الحالات (كل حالة على حدة)"**.
  - الفترة/الدورة: اليوم / تاريخ مخصص / دورة صباح أو مسار.
- **خيار الصيغة:** `رسالة نصية + رابط تحكم` | `شيت Excel احترافي (.xlsx)` | `الاثنين معاً (الباقة الكاملة)`.
- **معاينة حية ثنائية:** معاينة فقاعة واتساب واقعية + إحصائية فورية لعدد الأصناف والفروع والأوراق + زر `تحميل Excel للمعاينة` + زر `إرسال الآن عبر الواتساب`.

- [ ] **Step 4: إنشاء `ProcurementTeamNumbersPanel.jsx`**

- عرض بطاقات أرقام مدير المشتريات وفريق المشتريات مع شارة الحالة (مرتبط `@lid` أم لا، الفروع المسموحة، التصنيفات المسموحة، الصلاحيات).
- نموذج إضافة/تعديل رقم جديد متاح لكل من **`owner` و`procurement_manager`** مع اختيار الدور (`مدير مشتريات` / `مسؤول مشتريات` / `مسؤول تجميل`)، تحديد الفروع، التصنيفات، ومفاتيح التحكم:
  - استقبال الطلبات الفورية
  - استقبال التقارير المجدولة والإكسل
  - استقبال تنبيهات النواقص
  - صلاحية الرد واتخاذ القرار عبر الواتساب والرابط
  - صلاحية تعديل الكمية
  - صلاحية سحب التقارير بالأوامر
  - رمز PIN اختياري
- قسم **جدولة التقارير الآلية** + زر **"إرسال بطاقة أوامر الواتساب (`اوامر المشتريات`) تجريبياً"** لرقم مختار لتعريف الفريق بكيفية الاستخدام فوراً.

- [ ] **Step 5: دمج التبويبات الـ 3 في `ProcurementWhatsAppCenterTab.jsx`**

- التبويب 1: `🏥 مراسلة الفروع والتعميم` (الوظيفة الحالية محفوظة بالكامل دون كسر).
- التبويب 2: `📊 تقارير الطلبات والنواقص للمشتريات`.
- التبويب 3: `👥 أرقام فريق المشتريات والجدولة`.

- [ ] **Step 6: التحقق الشامل من اللينت والبناء والاختبارات**

Run:
```bash
node --check server/whatsapp-server.js server/outstock-manager.js server/outstock-procurement-excel.js server/outstock-procurement-reports.js server/outstock-procurement-wa-control.js server/outstock-whatsapp-templates.js && node tests/procurement_whatsapp_reports_control_test.mjs && node_modules/.bin/oxlint --quiet src && npm run build
```
Expected: All syntax checks pass, all unit/integration tests pass, `0` lint errors, and Vite production build succeeds cleanly.

- [ ] **Step 7: تحديث `GEMINI.md` و`graphify update .` ثم Commit**

```bash
graphify update .
git add -A
git commit -m "feat(outstock): complete 4-phase procurement whatsapp reports, exceljs, magic links & team numbers"
```

---

## Self-Review Checklist

- **تغطية المتطلبات:**
  - [x] إرسال طلبات الفروع من صفحة واتساب مدير المشتريات إلى رقم/أرقام مدير المشتريات (Tasks 4, 7).
  - [x] إرسال تفاصيل طلبات الفروع + أدوية النواقص + الطلبات بكافة الحالات كلٌّ على حدة (Tasks 3, 4, 7).
  - [x] إرسال التقارير عبر شيت إكسل بتصميم احترافي ExcelJS + دعم `.xlsx` في `whatsapp-server.js` (Tasks 1, 2, 3, 4).
  - [x] الرد على كل الأصناف أو صنف محدد بأي قرار (متوفر / غير متوفر مع السبب / قيد التجهيز / تعديل كمية) عبر رابط ويب وعبر الواتساب (Tasks 5, 6).
  - [x] طلب تقرير فرع معين أو كل الفروع، وتصنيف أصناف معينة أو كل الأصناف (Tasks 4, 6, 7).
  - [x] منح **مدير المشتريات** والمالك صلاحية إضافة أرقامه وأرقام فريق المشتريات والتحكم الكامل بها (Tasks 1, 5, 7).
  - [x] أمر واتساب (`اوامر المشتريات` / `مساعدة المشتريات` / `!اوامر`) يرد بقائمة الأوامر المتاحة في الواتساب مخصصة حسب صلاحيات المرسل (Task 6).
- **الاتساق التقني:** أسماء الدوال والمسارات متطابقة عبر كافة المهام (`compileProcurementBranchOrdersReport`, `buildProcurementReportExcelBuffer`, `canManageProcurementRecipients`, `handleIncomingProcurementWhatsAppCommand`, `buildProcurementCommandsHelpMessage`).
