// ─────────────────────────────────────────
//  Gmail & HTML Email Notification Service
// ─────────────────────────────────────────

import { fmt, getRealTodayStr } from './formatters.js';
import { getPublicSystemOrigin } from './systemUrlHelper.js';

/**
 * دالة استخراج إعدادات الجيميل الموثقة بأعلى أولوية (LocalStorage أولاً ثم State)
 */
export function getAuthoritativeGmailConfig(state) {
  let localConfig = null;
  try {
    const raw = localStorage.getItem('pharmacy_gmail_config');
    if (raw) localConfig = JSON.parse(raw);
  } catch {}

  const stateConfig = state?.orgSettings?.gmailConfig || {};

  return {
    enabled: localConfig?.enabled !== undefined ? Boolean(localConfig.enabled) : (stateConfig.enabled ?? true),
    userEmail: (localConfig?.userEmail || stateConfig.userEmail || '').trim(),
    appPassword: (localConfig?.appPassword || stateConfig.appPassword || '').trim(),
    targetAdminEmail: (localConfig?.targetAdminEmail || stateConfig.targetAdminEmail || '').trim(),
    targetAdminEmails: (Array.isArray(localConfig?.targetAdminEmails) && localConfig.targetAdminEmails.length > 0)
      ? localConfig.targetAdminEmails
      : (Array.isArray(stateConfig.targetAdminEmails) && stateConfig.targetAdminEmails.length > 0)
      ? stateConfig.targetAdminEmails
      : [],
    serviceUrl: (localConfig?.serviceUrl || stateConfig.serviceUrl || '').trim(),
    dailyDigestTime: localConfig?.dailyDigestTime || stateConfig.dailyDigestTime || '',
    systemUrl: (localConfig?.systemUrl || stateConfig.systemUrl || '').trim(),
    sendOnRequest: localConfig?.sendOnRequest !== undefined ? Boolean(localConfig.sendOnRequest) : (stateConfig.sendOnRequest ?? true),
    sendOnDecision: localConfig?.sendOnDecision !== undefined ? Boolean(localConfig.sendOnDecision) : (stateConfig.sendOnDecision ?? true),
    sendOnLateness: localConfig?.sendOnLateness !== undefined ? Boolean(localConfig.sendOnLateness) : (stateConfig.sendOnLateness ?? true),
    sendOnPenalty: localConfig?.sendOnPenalty !== undefined ? Boolean(localConfig.sendOnPenalty) : (stateConfig.sendOnPenalty ?? true),
    sendOnOvertime: localConfig?.sendOnOvertime !== undefined ? Boolean(localConfig.sendOnOvertime) : (stateConfig.sendOnOvertime ?? true),
    sendOnBranchNoShow: localConfig?.sendOnBranchNoShow !== undefined ? Boolean(localConfig.sendOnBranchNoShow) : (stateConfig.sendOnBranchNoShow ?? true),
    branchNoShowGraceMinutes: (localConfig?.branchNoShowGraceMinutes !== undefined && localConfig?.branchNoShowGraceMinutes !== '' && !isNaN(parseInt(localConfig.branchNoShowGraceMinutes, 10)))
      ? parseInt(localConfig.branchNoShowGraceMinutes, 10)
      : (stateConfig?.branchNoShowGraceMinutes !== undefined && stateConfig?.branchNoShowGraceMinutes !== '' && !isNaN(parseInt(stateConfig.branchNoShowGraceMinutes, 10)))
      ? parseInt(stateConfig.branchNoShowGraceMinutes, 10)
      : '',
    sendOnEarlyDepartureBeforeClosing: localConfig?.sendOnEarlyDepartureBeforeClosing !== undefined ? Boolean(localConfig.sendOnEarlyDepartureBeforeClosing) : (stateConfig.sendOnEarlyDepartureBeforeClosing ?? true),
    earlyDepartureBeforeClosingGraceMinutes: (localConfig?.earlyDepartureBeforeClosingGraceMinutes !== undefined && localConfig?.earlyDepartureBeforeClosingGraceMinutes !== '' && !isNaN(parseInt(localConfig.earlyDepartureBeforeClosingGraceMinutes, 10)))
      ? parseInt(localConfig.earlyDepartureBeforeClosingGraceMinutes, 10)
      : (stateConfig?.earlyDepartureBeforeClosingGraceMinutes !== undefined && stateConfig?.earlyDepartureBeforeClosingGraceMinutes !== '' && !isNaN(parseInt(stateConfig.earlyDepartureBeforeClosingGraceMinutes, 10)))
      ? parseInt(stateConfig.earlyDepartureBeforeClosingGraceMinutes, 10)
      : '',
    sendDailyDigest: localConfig?.sendDailyDigest !== undefined ? Boolean(localConfig.sendDailyDigest) : (stateConfig.sendDailyDigest ?? true),
    updatedAt: localConfig?.updatedAt || stateConfig.updatedAt || new Date().toISOString()
  };
}

/**
 * استخراج الرابط المعتمد للمنظومة (ديناميكي وفقاً للدومين الفعلي أو الإعدادات)
 */
export function getSystemAppUrl(stateOrConfig) {
  return getPublicSystemOrigin(stateOrConfig);
}

/**
 * استخراج قائمة المستلمين المعتمدين للإدارة (يدعم تعدد الإيميلات)
 */
export function resolveAdminRecipients(config) {
  const recipients = new Set();

  if (Array.isArray(config?.targetAdminEmails)) {
    config.targetAdminEmails.forEach((e) => {
      const trimmed = String(e || '').trim();
      if (trimmed && trimmed.includes('@')) recipients.add(trimmed);
    });
  }

  if (config?.targetAdminEmail) {
    String(config.targetAdminEmail)
      .split(/[,;\n]+/)
      .forEach((e) => {
        const trimmed = e.trim();
        if (trimmed && trimmed.includes('@')) recipients.add(trimmed);
      });
  }

  if (recipients.size === 0) {
    if (config?.adminEmail && String(config.adminEmail).includes('@')) {
      recipients.add(String(config.adminEmail).trim());
    } else if (config?.userEmail && String(config.userEmail).includes('@')) {
      recipients.add(String(config.userEmail).trim());
    }
  }

  return Array.from(recipients);
}

/**
 * Construct responsive HTML layout for emails
 */
export function buildEmailTemplate({ title, subtitle, badgeText, badgeColor = '#0d9488', bodyContent, footerText, logoUrl, orgName }) {
  return `
<!DOCTYPE html>
<html dir="rtl" lang="ar">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${title}</title>
  <style>
    body { font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; background-color: #f1f5f9; margin: 0; padding: 20px; color: #1e293b; text-align: right; }
    .container { max-width: 640px; margin: 0 auto; background: #ffffff; border-radius: 16px; overflow: hidden; box-shadow: 0 10px 25px rgba(0,0,0,0.08); border: 1px solid #e2e8f0; }
    .header { background: linear-gradient(135deg, #0d9488, #0f766e); padding: 28px 24px; color: #ffffff; text-align: center; }
    .header h1 { margin: 0 0 6px; font-size: 22px; font-weight: 800; }
    .header p { margin: 0; opacity: 0.9; font-size: 14px; }
    .badge { display: inline-block; padding: 4px 12px; border-radius: 20px; background: ${badgeColor}; color: #ffffff; font-size: 12px; font-weight: bold; margin-top: 10px; }
    .content { padding: 24px; font-size: 14.5px; line-height: 1.6; }
    .card { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 12px; padding: 16px; margin: 16px 0; }
    .table { width: 100%; border-collapse: collapse; margin: 16px 0; }
    .table th { background: #0d9488; color: #ffffff; padding: 10px; font-size: 13px; text-align: right; }
    .table td { padding: 10px; border-bottom: 1px solid #e2e8f0; font-size: 13px; text-align: right; }
    .footer { background: #f1f5f9; padding: 16px; text-align: center; font-size: 12px; color: #64748b; border-top: 1px solid #e2e8f0; }
    .btn { display: inline-block; background: #0d9488; color: #ffffff !important; text-decoration: none; padding: 10px 20px; border-radius: 8px; font-weight: bold; margin-top: 14px; }
  </style>
</head>
<body>
  <div class="container">
    <div class="header">
      ${logoUrl && !logoUrl.startsWith('data:') ? `<img src="${logoUrl}" alt="Logo" style="max-height: 52px; max-width: 160px; background: #ffffff; padding: 4px 10px; border-radius: 10px; margin-bottom: 10px; object-fit: contain; display: inline-block;" /><br/>` : ''}
      <h1>${orgName ? `🏥 ${orgName}` : '🏥 مجموعة الصيدليات الطبية'}</h1>
      <p>${subtitle || 'نظام إدارة الموارد البشرية والحضور والرواتب'}</p>
      ${badgeText ? `<span class="badge">${badgeText}</span>` : ''}
    </div>
    <div class="content">
      <h2 style="color: #0f766e; margin-top: 0; font-size: 18px;">${title}</h2>
      ${bodyContent}
    </div>
    <div class="footer">
      <p style="margin: 0;">${footerText || 'هذه الرسالة مولدة تلقائياً بواسطة نظام إدارة الصيدليات والموارد البشرية'}</p>
      <p style="margin: 4px 0 0; opacity: 0.8;">تاريخ التوثيق: ${new Date().toLocaleString('ar-EG')}</p>
    </div>
  </div>
</body>
</html>
  `;
}

/**
 * Send Gmail Email using standard fetch Webhook or Direct Apps Script Service
 */
export async function sendGmailEmail({ gmailConfig, recipientEmail, subject, htmlContent, textContent }) {
  const effectiveConfig = gmailConfig || getAuthoritativeGmailConfig();
  if (!effectiveConfig || !effectiveConfig.enabled) {
    return { success: false, reason: 'الخدمة غير مفعلة' };
  }

  let targets = [];
  if (recipientEmail) {
    if (Array.isArray(recipientEmail)) {
      targets = recipientEmail.map((e) => String(e).trim()).filter((e) => e && e.includes('@'));
    } else {
      targets = String(recipientEmail)
        .split(/[,;\n]+/)
        .map((e) => e.trim())
        .filter((e) => e && e.includes('@'));
    }
  } else {
    targets = resolveAdminRecipients(effectiveConfig);
  }

  if (targets.length === 0) {
    return { success: false, reason: 'لم يتم تحديد بريد المستلم' };
  }

  const serviceUrl = String(effectiveConfig.serviceUrl || '').trim();
  if (!serviceUrl) {
    return { success: false, reason: 'لم يتم إدخال رابط Webhook الخدمة (Apps Script URL)' };
  }

  // إذا كان الرابط هو المعرف التجريبي الافتراضي المنتهي الصلاحية
  if (serviceUrl.includes('AKfycbzAHjkD2l2MvE5G6XLLj3jNM3k3B5e4SJ_kXdJtD2L-rUVUnh9BWlDSC0wCIqAk5syO')) {
    return {
      success: false,
      reason: 'رابط الخدمة الحالي هو رابط تجريبي افتراضي غير منشور. يرجى نشر كود السكربت من زر (طريقة التفعيل في دقيقة) بحسابك ولصق الرابط الجديد.'
    };
  }

  const recipientString = targets.join(', ');

  try {
    const payload = JSON.stringify({
      sender: effectiveConfig.userEmail || '',
      recipient: recipientString,
      to: recipientString,
      subject,
      htmlBody: htmlContent,
      textBody: textContent || subject
    });

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 18000);

    let delivered = false;
    let serverErr = '';

    // 1. محاولة الإرسال القياسي لقراءة استجابة السكربت
    try {
      const resp = await fetch(serviceUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: payload,
        signal: controller.signal
      });
      clearTimeout(timeoutId);

      if (resp.ok) {
        try {
          const resJson = await resp.json();
          if (resJson && resJson.success) {
            delivered = true;
          } else if (resJson && resJson.error) {
            serverErr = resJson.error;
          }
        } catch {}
      }
    } catch (stdErr) {
      clearTimeout(timeoutId);
      if (stdErr.name === 'AbortError') {
        return { success: false, reason: 'استغرقت عملية الإرسال وقتاً طويلاً (Timeout)، يرجى التحقق من اتصال الإنترنت أو رابط الخدمة' };
      }
    }

    // 2. إذا لم نتلق تأكيداً بسبب قيود CORS في المتصفح، نحاول الإرسال عبر no-cors
    if (!delivered && !serverErr) {
      try {
        const noCorsController = new AbortController();
        const noCorsTimeoutId = setTimeout(() => noCorsController.abort(), 15000);

        await fetch(serviceUrl, {
          method: 'POST',
          mode: 'no-cors',
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: payload,
          signal: noCorsController.signal
        });
        clearTimeout(noCorsTimeoutId);
        delivered = true;
      } catch (ncErr) {
        if (ncErr.name === 'AbortError') {
          return { success: false, reason: 'مهلة الاتصال انتهت (Timeout)' };
        }
        console.warn('[GmailService] no-cors dispatch failed:', ncErr);
      }
    }

    if (serverErr) {
      return { success: false, reason: serverErr };
    }

    console.info(`✉️ [GmailService] Dispatched email to [${recipientString}]: ${subject}`);
    return { success: true, targets, target: recipientString };
  } catch (err) {
    console.error('Gmail Email Dispatch Error:', err);
    return { success: false, error: err.message || 'فشل الاتصال بخدمة البريد' };
  }
}

/**
 * Send Email Notification to Admin when a Resignation or Retraction request is forwarded after Branch Manager review
 */
export async function notifyAdminOnResignationRequest({ state, emp, branchName, requestType, reason, managerStatus, managerComment, dateStr }) {
  const gmailConfig = getAuthoritativeGmailConfig(state);
  if (!gmailConfig || !gmailConfig.enabled) return { success: false, reason: 'خدمة البريد غير مفعلة' };

  const targetRecipients = resolveAdminRecipients(gmailConfig);
  if (targetRecipients.length === 0) return { success: false, reason: 'لم يتم تحديد بريد الإدارة' };

  const empName = emp?.name || 'موظف';
  const resolvedBranch = branchName || emp?.branchName || 'الفرع الرئيسي';
  const typeLabel = requestType === 'resignation' ? 'استقالة' : 'تراجع عن استقالة';

  const systemUrl = getSystemAppUrl(state);

  const content = `
    <p>تم إحالة طلب <strong>${typeLabel}</strong> الخاص بالموظف <strong>${empName}</strong> إلى الإدارة العليا بعد مراجعة مدير الفرع:</p>
    
    <div style="background: #f8fafc; border: 1px solid #cbd5e1; border-radius: 12px; padding: 16px; margin: 16px 0;">
      <h3 style="margin: 0 0 10px; color: #334155; font-size: 16px;">📝 تفاصيل الطلب:</h3>
      <table style="width: 100%; border-collapse: collapse; font-size: 13.5px;">
        <tr><td style="padding: 6px 0; font-weight: bold; width: 140px;">👤 الموظف:</td><td>${empName} (كود: ${emp?.code || '—'})</td></tr>
        <tr><td style="padding: 6px 0; font-weight: bold;">🏢 الفرع:</td><td>${resolvedBranch}</td></tr>
        <tr><td style="padding: 6px 0; font-weight: bold;">📅 تاريخ التقديم:</td><td>${dateStr || getRealTodayStr()}</td></tr>
        <tr><td style="padding: 6px 0; font-weight: bold;">نوع الطلب:</td><td><strong>${typeLabel}</strong></td></tr>
        ${managerStatus ? `<tr><td style="padding: 6px 0; font-weight: bold;">👔 رأي مدير الفرع:</td><td><strong style="color: ${managerStatus === 'approved' ? '#16a34a' : '#dc2626'}">${managerStatus === 'approved' ? 'موافق' : 'مرفوض'}</strong></td></tr>` : ''}
        ${managerComment ? `<tr><td style="padding: 6px 0; font-weight: bold;">📌 تعليق مدير الفرع:</td><td>${managerComment}</td></tr>` : ''}
      </table>
      <div style="margin-top: 15px; background: #ffffff; padding: 10px; border-radius: 8px; border: 1px dashed #94a3b8;">
        <strong style="display: block; margin-bottom: 5px; color: #475569;">سبب الطلب المقدم من الموظف:</strong>
        <p style="margin: 0; color: #0f172a; line-height: 1.5;">${reason}</p>
      </div>
    </div>

    <p style="text-align: center; margin-top: 20px;">
      <a href="${systemUrl}/?tab=resignation" style="display: inline-block; background: #0f766e; color: #ffffff; text-decoration: none; padding: 10px 20px; border-radius: 8px; font-weight: bold;">
        🔗 الدخول لمراجعة الطلب والبت النهائي من صفحة الاستقالات
      </a>
    </p>
  `;

  const html = buildEmailTemplate({
    title: `🚪 طلب ${typeLabel}: ${empName}`,
    subtitle: `تمت مراجعة الطلب بواسطة مدير الفرع وبانتظار قرار الإدارة العليا`,
    badgeText: `طلب ${typeLabel}`,
    badgeColor: requestType === 'resignation' ? '#dc2626' : '#2563eb',
    bodyContent: content,
    footerText: 'برجاء الدخول للنظام لتحديد الشروط وفترة الإشعار أو الاعتماد المباشر'
  });

  return sendGmailEmail({
    gmailConfig,
    recipientEmail: targetRecipients,
    subject: `🚪 طلب ${typeLabel} محال للإدارة العليا: ${empName} — فرع ${resolvedBranch}`,
    htmlContent: html
  });
}

/**
 * Generate End-of-Day Daily Digest Email (Executive Dashboard Summary)
 * يدعم كائن compileDailyDigestData الشامل أو المعاملات الفردية التوافقية
 */
export function generateDailyDigestHTML(digestDataOrParams, orgSettings = {}) {
  // 1. إذا كان المدخل ناتج دالة compileDailyDigestData الشاملة
  if (digestDataOrParams && digestDataOrParams.branchSummaries) {
    const data = digestDataOrParams;
    const dateStr = data.dateStr || getRealTodayStr();
    const timeStr = data.timeGenerated || new Date().toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit', hour12: false });
    const emps = data.employeesCount || 0;
    const present = data.presentCount || 0;
    const active = data.activeShiftsCount || 0;
    const totalHours = data.totalHoursToday || 0;
    const req = data.requestsSummary || {};
    const fin = data.financeSummary || {};

    const attendanceRate = emps > 0 ? Math.round((present / emps) * 100) : 0;

    const systemUrl = getSystemAppUrl(orgSettings);

    // Branches Attendance Cards HTML
    const branchesHtml = (data.branchSummaries || []).map((b) => {
      const presentList = b.presentEmployees || [];
      const absentList = b.absentEmployees || [];
      return `
        <div style="background: #ffffff; border: 1px solid #e2e8f0; border-radius: 12px; padding: 14px; margin-bottom: 14px; box-shadow: 0 2px 5px rgba(0,0,0,0.02);">
          <div style="display: flex; justify-content: space-between; align-items: center; border-bottom: 2px solid #f1f5f9; padding-bottom: 8px; margin-bottom: 10px;">
            <div>
              <strong style="font-size: 15px; color: #0f172a;">🏢 ${b.name}</strong>
              ${b.openingTime && b.closingTime ? `<span style="font-size: 12px; color: #64748b; margin-right: 8px;">(مواعيد العمل: ${b.openingTime} - ${b.closingTime})</span>` : b.openingTime ? `<span style="font-size: 12px; color: #64748b; margin-right: 8px;">(الفتح: ${b.openingTime})</span>` : ''}
            </div>
            <div>
              <span style="background: #dcfce7; color: #166534; font-size: 12px; font-weight: bold; padding: 3px 8px; border-radius: 6px;">حضور: ${b.presentCount} من ${b.totalEmployees}</span>
            </div>
          </div>
          
          ${presentList.length > 0 ? `
            <table style="width: 100%; border-collapse: collapse; font-size: 12px; margin-bottom: 8px;">
              <thead>
                <tr style="background: #f8fafc; color: #475569; text-align: right; border-bottom: 2px solid #e2e8f0;">
                  <th style="padding: 7px 8px;">الموظف والكود</th>
                  <th style="padding: 7px 8px;">الوردية</th>
                  <th style="padding: 7px 8px;">الحضور</th>
                  <th style="padding: 7px 8px;">الانصراف</th>
                  <th style="padding: 7px 8px;">مدة العمل</th>
                  <th style="padding: 7px 8px;">الحالة التشغيلية</th>
                  <th style="padding: 7px 8px;">نوع التسجيل</th>
                </tr>
              </thead>
              <tbody>
                ${presentList.map((p) => {
                  const isCompleted = p.isCompleted || (p.timeOut && p.timeOut !== 'قيد التشغيل ⏳' && p.timeOut !== '—');
                  const statusBg = isCompleted ? '#eff6ff' : '#dcfce7';
                  const statusTextColor = isCompleted ? '#1d4ed8' : '#15803d';
                  const hoursDisplay = p.hours > 0 ? `${fmt(p.hours)} س` : '—';
                  const hoursBadge = isCompleted 
                    ? `<span style="font-weight: 800; color: #1e40af;">${hoursDisplay}</span>`
                    : `<span style="font-weight: 800; color: #0d9488;">${hoursDisplay} (جارية)</span>`;

                  return `
                    <tr style="border-bottom: 1px solid #f1f5f9;">
                      <td style="padding: 7px 8px; font-weight: 700; color: #0f172a;">
                        ${p.name}
                        <div style="color: #64748b; font-size: 10.5px; font-weight: normal;">${p.role} · كود: ${p.code}</div>
                      </td>
                      <td style="padding: 7px 8px; font-weight: 600; color: #334155;">${p.shiftName || 'دوام حر'}</td>
                      <td style="padding: 7px 8px; direction: ltr; text-align: right; font-weight: 600; color: #0f172a;">${p.timeIn || '—'}</td>
                      <td style="padding: 7px 8px; direction: ltr; text-align: right; font-weight: 600; color: #0f172a;">
                        ${isCompleted ? p.timeOut : '<span style="color: #0284c7; font-weight: bold; font-size: 11px;">قيد التشغيل ⏳</span>'}
                      </td>
                      <td style="padding: 7px 8px; text-align: right;">${hoursBadge}</td>
                      <td style="padding: 7px 8px;">
                        <span style="background: ${statusBg}; color: ${statusTextColor}; font-size: 11px; font-weight: 800; padding: 2px 7px; border-radius: 6px; display: inline-block;">
                          ${p.status}
                        </span>
                      </td>
                      <td style="padding: 7px 8px; color: #0f766e; font-size: 11px;">${p.punchType || 'بصمة حية'}</td>
                    </tr>
                  `;
                }).join('')}
              </tbody>
            </table>
          ` : '<p style="color: #94a3b8; font-size: 12.5px; margin: 6px 0;">لم يتم تسجيل أي بصمة حضور بهذا الفرع اليوم.</p>'}

          ${absentList.length > 0 ? `
            <div style="background: #fff1f2; border: 1px solid #ffe4e6; border-radius: 8px; padding: 8px 12px; font-size: 12px; color: #9f1239; margin-top: 6px;">
              <strong>⚠️ الكوادر غير المسجل حضورهم اليوم (${absentList.length}):</strong>
              ${absentList.map((a) => `${a.name} (${a.code || '—'})`).join(' · ')}
            </div>
          ` : ''}
        </div>
      `;
    }).join('');

    // Requests badges
    const reqTypesHtml = Object.entries(req.byType || {}).map(([typeLabel, count]) => `
      <span style="display: inline-block; background: #e0f2fe; color: #0369a1; padding: 4px 10px; border-radius: 20px; font-size: 12px; font-weight: bold; margin: 2px 4px;">
        ${typeLabel}: ${count}
      </span>
    `).join('') || '<span style="color: #64748b; font-size: 12.5px;">لا توجد طلبات جديدة اليوم</span>';

    // Lists of Pending and Approved Requests
    const pendingList = req.pendingAdminRequests || req.recentRequests || [];
    const approvedList = req.approvedTodayRequests || [];

    // Branch Sales Table & Breakdown
    const hasAnySalesToday = (fin.totalSalesToday || 0) > 0;
    const hasAnyMonthSales = (fin.totalMonthSales || 0) > 0;
    const hasAnyBranchSales = (fin.byBranch || []).some(b => b.sales > 0 || b.monthSales > 0 || b.latestRecordedSale);

    const branchSalesRowsHtml = (fin.byBranch || []).map((b) => {
      const electronic = (b.visa || 0) + (b.wallet || 0) + (b.instapay || 0);

      // مبيعات اليوم
      let todaySalesDisplay = '';
      if (b.sales > 0) {
        todaySalesDisplay = `<span style="color: #16a34a; font-weight: 800; font-size: 13.5px;">${fmt(b.sales)} ج.م</span>`;
      } else if (b.latestRecordedSale) {
        todaySalesDisplay = `
          <div style="font-size: 10.5px; color: #64748b;">(لم يُسجل اليوم)</div>
          <div style="font-weight: 700; color: #0284c7; font-size: 12px;">${fmt(b.latestRecordedSale.sales)} ج.م <span style="font-size: 10px; color: #94a3b8;">(${b.latestRecordedSale.date})</span></div>
        `;
      } else {
        todaySalesDisplay = `<span style="color: #94a3b8; font-size: 12px;">—</span>`;
      }

      // تفصيل القنوات
      let channelsDisplay = '';
      if (b.sales > 0) {
        const parts = [];
        if (b.cash > 0) parts.push(`كاش: <strong>${fmt(b.cash)}</strong>`);
        if (electronic > 0) parts.push(`إلكتروني: <strong>${fmt(electronic)}</strong>`);
        if (b.credit > 0) parts.push(`آجل: <strong>${fmt(b.credit)}</strong>`);
        channelsDisplay = parts.length > 0 ? parts.join(' · ') : '—';
      } else if (b.latestRecordedSale) {
        channelsDisplay = `<span style="color: #94a3b8; font-size: 11px;">آخر كاش: ${fmt(b.latestRecordedSale.cash)} · إلكتروني: ${fmt(b.latestRecordedSale.electronic)}</span>`;
      } else {
        channelsDisplay = '<span style="color: #94a3b8;">—</span>';
      }

      // الدليفري والفواتير
      let deliveryReceiptsDisplay = '';
      if (b.sales > 0) {
        const parts = [];
        if (b.delivery > 0) parts.push(`🛵 دليفري: <strong>${fmt(b.delivery)}</strong>`);
        if (b.receiptsCount > 0) parts.push(`🧾 ${b.receiptsCount} فاتورة`);
        deliveryReceiptsDisplay = parts.length > 0 ? parts.join(' | ') : '—';
      } else if (b.latestRecordedSale && b.latestRecordedSale.receipts > 0) {
        deliveryReceiptsDisplay = `<span style="color: #94a3b8; font-size: 11px;">🧾 ${b.latestRecordedSale.receipts} فاتورة</span>`;
      } else {
        deliveryReceiptsDisplay = '<span style="color: #94a3b8;">—</span>';
      }

      // إنجاز الشهر والتارجت
      let targetDisplay = '';
      if (b.monthTarget > 0) {
        const rateColor = b.achievementRate >= 100 ? '#16a34a' : (b.achievementRate >= 70 ? '#0284c7' : '#d97706');
        targetDisplay = `
          <div><strong>${fmt(b.monthSales)}</strong> / ${fmt(b.monthTarget)} ج.م</div>
          <div style="font-size: 11px; font-weight: 800; color: ${rateColor}; margin-top: 2px;">
            ${b.achievementRate}% إنجاز التارجت
          </div>
        `;
      } else if (b.monthSales > 0) {
        targetDisplay = `<div style="font-weight: 700; color: #1e40af;">${fmt(b.monthSales)} ج.م</div><div style="font-size: 10.5px; color: #64748b;">إجمالي الشهر</div>`;
      } else {
        targetDisplay = '<span style="color: #94a3b8;">—</span>';
      }

      return `
        <tr style="border-bottom: 1px solid #f1f5f9; text-align: right;">
          <td style="padding: 9px 8px; font-weight: 700; color: #1e293b;">
            🏢 ${b.name}
            ${b.code ? `<div style="font-size: 10.5px; color: #64748b; font-weight: normal;">كود: ${b.code}</div>` : ''}
          </td>
          <td style="padding: 9px 8px;">${todaySalesDisplay}</td>
          <td style="padding: 9px 8px; font-size: 12px; color: #334155;">${channelsDisplay}</td>
          <td style="padding: 9px 8px; font-size: 12px; color: #475569;">${deliveryReceiptsDisplay}</td>
          <td style="padding: 9px 8px; font-size: 12px;">${targetDisplay}</td>
        </tr>
      `;
    }).join('');

    const bodyContent = `
      <!-- Operational Health & Discipline Banner -->
      <div style="background: ${attendanceRate >= 75 ? '#f0fdf4' : (attendanceRate >= 50 ? '#fffbeb' : '#fef2f2')}; border: 1px solid ${attendanceRate >= 75 ? '#86efac' : (attendanceRate >= 50 ? '#fde68a' : '#fecaca')}; border-radius: 12px; padding: 12px 16px; margin: 0 0 16px 0;">
        <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px;">
          <span style="font-size: 14px; font-weight: 800; color: ${attendanceRate >= 75 ? '#166534' : (attendanceRate >= 50 ? '#92400e' : '#991b1b')};">
            ${attendanceRate >= 75 ? '🟢 الحالة التشغيلية: انتظام عالي ومستقر بالفروع' : (attendanceRate >= 50 ? '🟡 الحالة التشغيلية: تشغيل متوسط — متابعة حضور الكوادر' : '🔴 الحالة التشغيلية: انخفاض ملحوظ في الحضور')}
          </span>
          <span style="font-size: 12px; color: #475569; font-weight: 600;">
            توقيت الرصد: <strong>${timeStr}</strong> · نسبة الحضور: <strong>${attendanceRate}%</strong> (${active} على رأس العمل الآن)
          </span>
        </div>
      </div>

      <p style="font-size: 14px; line-height: 1.6; color: #334155; margin-top: 0;">
        إليك التقرير التنفيذي الشامل والملخص الكامل لأداء وتشغيل الصيدليات ليوم <strong>${dateStr}</strong> حتى توقيت الرصد (<strong>${timeStr}</strong>):
      </p>

      <!-- 4 Top KPI Cards Grid -->
      <table style="width: 100%; border-collapse: separate; border-spacing: 8px; margin: 16px 0;">
        <tr>
          <td style="width: 25%; background: #f0fdf4; border: 1px solid #bbf7d0; border-radius: 12px; padding: 12px; text-align: center;">
            <div style="font-size: 11.5px; color: #166534; font-weight: bold; margin-bottom: 4px;">👥 نسبة الحضور اليومي</div>
            <div style="font-size: 20px; font-weight: 900; color: #15803d;">${present} <span style="font-size: 13px; font-weight: 500; color: #4ade80;">/ ${emps}</span></div>
            <div style="font-size: 11px; color: #166534; margin-top: 3px;">${attendanceRate}% (${active} بالوردية الآن)</div>
          </td>
          <td style="width: 25%; background: #eff6ff; border: 1px solid #bfdbfe; border-radius: 12px; padding: 12px; text-align: center;">
            <div style="font-size: 11.5px; color: #1e40af; font-weight: bold; margin-bottom: 4px;">⏱️ ساعات العمل الفعلية</div>
            <div style="font-size: 20px; font-weight: 900; color: #1d4ed8;">${fmt(totalHours)}</div>
            <div style="font-size: 11px; color: #3b82f6; margin-top: 3px;">ساعة منجزة وجارية اليوم</div>
          </td>
          <td style="width: 25%; background: #fefce8; border: 1px solid #fef08a; border-radius: 12px; padding: 12px; text-align: center;">
            <div style="font-size: 11.5px; color: #854d0e; font-weight: bold; margin-bottom: 4px;">📋 طلبات بانتظار القرار</div>
            <div style="font-size: 20px; font-weight: 900; color: #b45309;">${req.pendingAdminCount ?? req.pendingCount ?? 0}</div>
            <div style="font-size: 11px; color: #d97706; margin-top: 3px;">
              ${(req.approvedTodayCount || 0) > 0 ? `(${req.approvedTodayCount} معتمد اليوم)` : (req.totalToday > 0 ? `${req.totalToday} طلبات اليوم` : 'لا توجد طلبات جديدة اليوم')}
            </div>
          </td>
          <td style="width: 25%; background: #faf5ff; border: 1px solid #e9d5ff; border-radius: 12px; padding: 12px; text-align: center;">
            <div style="font-size: 11.5px; color: #6b21a8; font-weight: bold; margin-bottom: 4px;">💰 مبيعات الفروع اليوم</div>
            <div style="font-size: 19px; font-weight: 900; color: #7e22ce;">${fmt(fin.totalSalesToday || fin.totalSales || 0)}</div>
            <div style="font-size: 11px; color: #9333ea; margin-top: 3px;">
              ${hasAnySalesToday ? `ج.م (${fin.branchesWithSalesCount || 0} من ${fin.totalBranchesCount || 0} فروع)` : (hasAnyMonthSales ? `ج.م اليوم (${fmt(fin.totalMonthSales)} الشهر)` : 'ج.م عبر الفروع')}
            </div>
          </td>
        </tr>
      </table>

      <!-- Section 1: Attendance Details per Branch -->
      <div style="margin: 24px 0;">
        <h3 style="color: #0f766e; margin: 0 0 10px 0; font-size: 16px; border-bottom: 2px solid #ccfbf1; padding-bottom: 6px;">
          🏢 1. متابعة حضور وبصمات الكوادر الطبية بالفروع
        </h3>
        ${branchesHtml || '<p style="color: #64748b; font-size: 13px;">لا توجد فروع مسجلة بالمنظومة.</p>'}
      </div>

      <!-- Section 2: Requests Details -->
      <div style="background: #ffffff; border: 1px solid #e2e8f0; border-radius: 12px; padding: 16px; margin: 20px 0;">
        <div style="display: flex; justify-content: space-between; align-items: center; border-bottom: 2px solid #ccfbf1; padding-bottom: 8px; margin-bottom: 12px; flex-wrap: wrap; gap: 8px;">
          <h3 style="color: #0f766e; margin: 0; font-size: 16px;">
            📋 2. تفاصيل وحركة طلبات الموظفين وقرارات الإدارة
          </h3>
          <span style="background: #fef3c7; color: #92400e; font-size: 12px; font-weight: bold; padding: 3px 10px; border-radius: 12px;">
            ${pendingList.length} بانتظار قرار الإدارة · ${approvedList.length} معتمدة اليوم
          </span>
        </div>

        <div style="margin-bottom: 12px;">
          ${reqTypesHtml}
        </div>

        <!-- 2.1 طلبات بانتظار قرار الإدارة العليا -->
        <div style="margin-top: 14px;">
          <h4 style="margin: 0 0 8px 0; font-size: 13.5px; color: #b45309;">
            ⏳ طلبات بانتظار قرار الإدارة العليا (${pendingList.length}):
          </h4>
          ${pendingList.length > 0 ? `
            <table style="width: 100%; border-collapse: collapse; font-size: 12px; margin-bottom: 14px;">
              <thead>
                <tr style="background: #fffbeb; color: #78350f; text-align: right; border-bottom: 1px solid #fde68a;">
                  <th style="padding: 6px 8px;">الموظف والفرع</th>
                  <th style="padding: 6px 8px;">النوع</th>
                  <th style="padding: 6px 8px;">التفاصيل والمبرر</th>
                  <th style="padding: 6px 8px;">مدة الانتظار</th>
                  <th style="padding: 6px 8px;">الإجراء</th>
                </tr>
              </thead>
              <tbody>
                ${pendingList.map((r) => `
                  <tr style="border-bottom: 1px solid #f1f5f9;">
                    <td style="padding: 6px 8px; font-weight: 700; color: #0f172a;">
                      ${r.empName}
                      <div style="color: #64748b; font-size: 10.5px; font-weight: normal;">🏢 ${r.branchName}</div>
                    </td>
                    <td style="padding: 6px 8px; font-weight: bold; color: #0f766e;">${r.typeLabel}</td>
                    <td style="padding: 6px 8px; color: #334155;">${r.details}</td>
                    <td style="padding: 6px 8px; color: #b45309; font-weight: 600; font-size: 11px;">${r.waitingTime || 'اليوم'}</td>
                    <td style="padding: 6px 8px;">
                      <a href="${systemUrl}/?tab=${r.actionTab || 'requests'}" style="display: inline-block; background: #0f766e; color: #ffffff !important; text-decoration: none; padding: 4px 10px; border-radius: 6px; font-size: 11px; font-weight: bold;">
                        بت في الطلب ↗
                      </a>
                    </td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          ` : `
            <div style="background: #f0fdf4; border: 1px dashed #86efac; border-radius: 8px; padding: 10px; text-align: center; color: #166534; font-size: 12px; margin-bottom: 12px;">
              ✅ ممتاز! لا توجد طلبات معلقة بانتظار قرار الإدارة حالياً.
            </div>
          `}
        </div>

        <!-- 2.2 طلبات تم اعتمادها اليوم فقط -->
        <div style="margin-top: 14px;">
          <h4 style="margin: 0 0 8px 0; font-size: 13.5px; color: #15803d;">
            ✅ طلبات تم اعتمادها اليوم فقط (${approvedList.length}):
          </h4>
          ${approvedList.length > 0 ? `
            <table style="width: 100%; border-collapse: collapse; font-size: 12px;">
              <thead>
                <tr style="background: #f0fdf4; color: #14532d; text-align: right; border-bottom: 1px solid #bbf7d0;">
                  <th style="padding: 6px 8px;">الموظف والفرع</th>
                  <th style="padding: 6px 8px;">النوع</th>
                  <th style="padding: 6px 8px;">التفاصيل المعتمدة</th>
                  <th style="padding: 6px 8px;">جهة الاعتماد</th>
                  <th style="padding: 6px 8px;">الحالة</th>
                </tr>
              </thead>
              <tbody>
                ${approvedList.map((r) => `
                  <tr style="border-bottom: 1px solid #f1f5f9;">
                    <td style="padding: 6px 8px; font-weight: 700; color: #0f172a;">
                      ${r.empName}
                      <div style="color: #64748b; font-size: 10.5px; font-weight: normal;">🏢 ${r.branchName}</div>
                    </td>
                    <td style="padding: 6px 8px; font-weight: bold; color: #0f766e;">${r.typeLabel}</td>
                    <td style="padding: 6px 8px; color: #334155;">${r.details}</td>
                    <td style="padding: 6px 8px; color: #64748b; font-size: 11px;">${r.approvedBy || 'الإدارة العليا'}</td>
                    <td style="padding: 6px 8px;">
                      <span style="background: #dcfce7; color: #15803d; font-size: 11px; font-weight: 800; padding: 2px 7px; border-radius: 6px;">
                        معتمد اليوم ✅
                      </span>
                    </td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          ` : `
            <div style="background: #f8fafc; border: 1px dashed #cbd5e1; border-radius: 8px; padding: 10px; text-align: center; color: #64748b; font-size: 12px;">
              ℹ️ لم يتم اعتماد أي طلبات جديدة خلال تاريخ اليوم حتى الآن.
            </div>
          `}
        </div>
      </div>

      <!-- Section 3: Finance and Branch Sales -->
      <div style="background: #ffffff; border: 1px solid #e2e8f0; border-radius: 12px; padding: 16px; margin: 20px 0;">
        <div style="display: flex; justify-content: space-between; align-items: center; border-bottom: 2px solid #ccfbf1; padding-bottom: 6px; margin-bottom: 12px; flex-wrap: wrap; gap: 8px;">
          <h3 style="color: #0f766e; margin: 0; font-size: 16px;">
            💰 3. بيان مبيعات الفروع وحركة الخزينة والتسويات
          </h3>
          ${hasAnySalesToday ? `
            <span style="background: #ecfdf5; color: #15803d; border: 1px solid #bbf7d0; border-radius: 16px; padding: 3px 10px; font-size: 12px; font-weight: 800;">
              إجمالي مبيعات اليوم: ${fmt(fin.totalSalesToday)} ج.م
            </span>
          ` : ''}
        </div>

        ${hasAnyBranchSales ? `
          <table style="width: 100%; border-collapse: collapse; font-size: 12.5px; margin-bottom: 14px;">
            <thead>
              <tr style="background: #f8fafc; color: #475569; text-align: right;">
                <th style="padding: 8px;">🏢 الفرع</th>
                <th style="padding: 8px;">💵 مبيعات اليوم</th>
                <th style="padding: 8px;">💳 تفصيل القنوات</th>
                <th style="padding: 8px;">🛵 دليفري وفواتير</th>
                <th style="padding: 8px;">🎯 إنجاز الشهر</th>
              </tr>
            </thead>
            <tbody>
              ${branchSalesRowsHtml}
              <tr style="background: #f0fdf4; border-top: 2px solid #86efac; font-weight: bold; text-align: right;">
                <td style="padding: 10px 8px; color: #166534; font-size: 13px;">الإجمالي العام</td>
                <td style="padding: 10px 8px; color: #15803d; font-size: 14px; font-weight: 900;">${fmt(fin.totalSalesToday || 0)} ج.م</td>
                <td style="padding: 10px 8px; font-size: 11.5px; color: #166534;">
                  كاش: ${fmt(fin.totalCashToday || 0)} · إلكتروني: ${fmt(fin.totalElectronicToday || 0)}
                </td>
                <td style="padding: 10px 8px; font-size: 11.5px; color: #166534;">
                  دليفري: ${fmt(fin.totalDeliveryToday || 0)} | ${fin.totalReceiptsToday || 0} فاتورة
                </td>
                <td style="padding: 10px 8px; font-size: 12px; color: #1e40af;">
                  ${fmt(fin.totalMonthSales || 0)} ج.م ${fin.totalMonthTarget > 0 ? `(${fin.overallAchievementRate}% تارجت)` : ''}
                </td>
              </tr>
            </tbody>
          </table>
        ` : `
          <div style="background: #f8fafc; border: 1px dashed #cbd5e1; border-radius: 8px; padding: 14px; text-align: center; color: #64748b; font-size: 13px; margin: 8px 0;">
            ℹ️ لم يتم تسجيل مبيعات للفروع عن تاريخ اليوم حتى الآن. يمكن تسجيل مبيعات الفروع من شاشة (مبيعات الفروع والتارجت) بالمنظومة.
          </div>
        `}

        <!-- Mini Sales Channel Cards -->
        ${hasAnySalesToday ? `
          <table style="width: 100%; border-collapse: separate; border-spacing: 6px; margin: 10px 0;">
            <tr>
              <td style="width: 25%; background: #f0fdf4; border: 1px solid #bbf7d0; border-radius: 8px; padding: 8px; text-align: center;">
                <div style="font-size: 11px; color: #166534;">💵 كاش ونقدي</div>
                <div style="font-size: 15px; font-weight: 800; color: #15803d; margin-top: 2px;">${fmt(fin.totalCashToday || 0)} ج.م</div>
              </td>
              <td style="width: 25%; background: #eff6ff; border: 1px solid #bfdbfe; border-radius: 8px; padding: 8px; text-align: center;">
                <div style="font-size: 11px; color: #1e40af;">💳 فيزا ومحافظ</div>
                <div style="font-size: 15px; font-weight: 800; color: #1d4ed8; margin-top: 2px;">${fmt(fin.totalElectronicToday || 0)} ج.م</div>
              </td>
              <td style="width: 25%; background: #fff7ed; border: 1px solid #fed7aa; border-radius: 8px; padding: 8px; text-align: center;">
                <div style="font-size: 11px; color: #c2410c;">🛵 مبيعات دليفري</div>
                <div style="font-size: 15px; font-weight: 800; color: #ea580c; margin-top: 2px;">${fmt(fin.totalDeliveryToday || 0)} ج.م</div>
              </td>
              <td style="width: 25%; background: #faf5ff; border: 1px solid #e9d5ff; border-radius: 8px; padding: 8px; text-align: center;">
                <div style="font-size: 11px; color: #6b21a8;">🧾 فواتير مسجلة</div>
                <div style="font-size: 15px; font-weight: 800; color: #7e22ce; margin-top: 2px;">${fin.totalReceiptsToday || 0} فاتورة</div>
              </td>
            </tr>
          </table>
        ` : ''}

        <!-- Adjustments (Rewards and Deductions) -->
        <div style="display: flex; gap: 12px; margin-top: 10px;">
          <div style="flex: 1; background: #f0fdf4; border: 1px solid #bbf7d0; border-radius: 8px; padding: 10px; text-align: center;">
            <span style="font-size: 12px; color: #166534; font-weight: bold;">🎁 إجمالي المكافآت اليوم:</span>
            <strong style="color: #16a34a; font-size: 15px; display: block; margin-top: 3px;">+${fmt(fin.bonusTotalToday || 0)} ج.م</strong>
          </div>
          <div style="flex: 1; background: #fef2f2; border: 1px solid #fecaca; border-radius: 8px; padding: 10px; text-align: center;">
            <span style="font-size: 12px; color: #991b1b; font-weight: bold;">⚠️ إجمالي الخصومات والجزاءات اليوم:</span>
            <strong style="color: #dc2626; font-size: 15px; display: block; margin-top: 3px;">-${fmt(fin.deductionTotalToday || 0)} ج.م</strong>
          </div>
        </div>
      </div>

      <!-- Section 4: Action Button -->
      <p style="text-align: center; margin: 26px 0 10px;">
        <a href="${getSystemAppUrl(orgSettings)}/?tab=dashboard" style="display: inline-block; background: linear-gradient(135deg, #0d9488 0%, #0f766e 100%); color: #ffffff !important; text-decoration: none; padding: 12px 28px; border-radius: 10px; font-weight: bold; font-size: 14px; box-shadow: 0 4px 12px rgba(13,148,136,0.3);">
          🔗 فتح لوحة تحكم المنظومة للبت في الطلبات والعمليات ↗
        </a>
      </p>
    `;

    return buildEmailTemplate({
      title: `📊 التقرير اليومي الشامل — ${dateStr}`,
      subtitle: `ملخص حركة المنظومة الحية ${timeStr ? `حتى الساعة ${timeStr}` : ''}`,
      badgeText: `تقرير تنفيذي شامل (${dateStr})`,
      badgeColor: '#0f766e',
      bodyContent,
      footerText: `تم إصدار هذا التقرير التلقائي الموثق بتاريخ ${dateStr} ${timeStr ? `- ${timeStr}` : ''}`,
      logoUrl: orgSettings.logoUrl,
      orgName: orgSettings.orgName
    });
  }

  // 2. معالجة المعاملات الفردية التوافقية (Legacy Parameters)
  const legacy = digestDataOrParams || {};
  const dateStr = legacy.dateStr || getRealTodayStr();
  const content = `
    <p>إليك ملخص الأداء الشامل والنشاط الكامل للصيدليات اليوم <strong>${dateStr}</strong>:</p>
    
    <div style="background: #f0fdf4; border: 1px solid #bbf7d0; border-radius: 12px; padding: 16px; margin: 16px 0;">
      <h3 style="margin: 0 0 10px; color: #166534; font-size: 15px;">👥 ملخص الحضور والتشغيل اليومي</h3>
      <table style="width: 100%; border-collapse: collapse;">
        <tr style="background: #0d9488; color: #fff;">
          <th style="padding: 8px; text-align: right;">إجمالي الموظفين</th>
          <th style="padding: 8px; text-align: right;">الحاضرون</th>
          <th style="padding: 8px; text-align: right;">الغائبون</th>
          <th style="padding: 8px; text-align: right;">إجمالي ساعات اليوم</th>
        </tr>
        <tr>
          <td style="padding: 8px; border-bottom: 1px solid #e2e8f0;"><strong>${legacy.employeesCount || 0} موظف</strong></td>
          <td style="padding: 8px; border-bottom: 1px solid #e2e8f0;"><span style="color: #16a34a; font-weight: bold;">${legacy.presentCount || 0} موظف</span></td>
          <td style="padding: 8px; border-bottom: 1px solid #e2e8f0;"><span style="color: #dc2626; font-weight: bold;">${legacy.absentCount || 0} موظف</span></td>
          <td style="padding: 8px; border-bottom: 1px solid #e2e8f0;"><strong>${fmt(legacy.totalHoursToday || 0)} ساعة</strong></td>
        </tr>
      </table>
    </div>

    <div style="background: #fefce8; border: 1px solid #fef08a; border-radius: 12px; padding: 16px; margin: 16px 0;">
      <h3 style="margin: 0 0 10px; color: #854d0e; font-size: 15px;">📋 ملخص طلبات الموظفين اليوم</h3>
      <p style="margin: 4px 0;">• الطلبات المعلقة في انتظار الاعتماد: <strong style="color: #d97706;">${legacy.pendingRequestsCount || 0} طلبات</strong></p>
      <p style="margin: 4px 0;">• الطلبات المعتمدة اليوم: <strong style="color: #16a34a;">${legacy.approvedRequestsCount || 0} طلبات</strong></p>
    </div>

    <div style="background: #eff6ff; border: 1px solid #bfdbfe; border-radius: 12px; padding: 16px; margin: 16px 0;">
      <h3 style="margin: 0 0 10px; color: #1e40af; font-size: 15px;">💰 ملخص التسويات والخصومات والمكافآت اليوم</h3>
      <table style="width: 100%; border-collapse: collapse;">
        <tr style="background: #0d9488; color: #fff;">
          <th style="padding: 8px; text-align: right;">إجمالي المكافآت اليوم</th>
          <th style="padding: 8px; text-align: right;">إجمالي الخصومات اليوم</th>
        </tr>
        <tr>
          <td style="padding: 8px; border-bottom: 1px solid #e2e8f0;"><strong style="color: #16a34a;">+${fmt(legacy.bonusTotalToday || 0)} ج.م</strong></td>
          <td style="padding: 8px; border-bottom: 1px solid #e2e8f0;"><strong style="color: #dc2626;">-${fmt(legacy.deductionTotalToday || 0)} ج.م</strong></td>
        </tr>
      </table>
    </div>

    <p style="text-align: center; margin: 24px 0 10px;">
      <a href="${getSystemAppUrl(orgSettings)}/?tab=dashboard" style="display: inline-block; background: #0d9488; color: #ffffff !important; text-decoration: none; padding: 10px 24px; border-radius: 8px; font-weight: bold;">
        🔗 فتح لوحة تحكم المنظومة
      </a>
    </p>
  `;

  return buildEmailTemplate({
    title: `📊 التقرير اليومي الشامل — ${dateStr}`,
    subtitle: 'ملخص حركة ونشاط المنظومة اليومي',
    badgeText: 'ملخص نهاية اليوم',
    badgeColor: '#0f766e',
    bodyContent: content,
    footerText: `تم توليد هذا التقرير التوثيقي بتاريخ ${dateStr}`,
    logoUrl: orgSettings.logoUrl,
    orgName: orgSettings.orgName
  });
}

/**
 * إرسال إنذار فوري للإدارة عند عدم فتح الفرع أو عدم تسجيل أي حضور بموعد الفتح
 */
export async function notifyAdminOnBranchNoShow({ state, branch, openingTime, minutesElapsed, graceMinutes }) {
  const gmailConfig = getAuthoritativeGmailConfig(state);
  if (!gmailConfig || !gmailConfig.enabled || gmailConfig.sendOnBranchNoShow === false) return;

  const targetRecipients = resolveAdminRecipients(gmailConfig);
  if (targetRecipients.length === 0) return;

  const branchName = branch?.name || `فرع ${branch?.id || ''}`;
  const todayStr = getRealTodayStr();
  const systemUrl = getSystemAppUrl(state);
  const effectiveGrace = (graceMinutes !== undefined && graceMinutes !== null && graceMinutes !== '')
    ? Number(graceMinutes)
    : (branch?.noShowGraceMinutes !== undefined && branch?.noShowGraceMinutes !== null && branch?.noShowGraceMinutes !== '')
    ? Number(branch.noShowGraceMinutes)
    : (gmailConfig.branchNoShowGraceMinutes !== undefined && gmailConfig.branchNoShowGraceMinutes !== null && gmailConfig.branchNoShowGraceMinutes !== '')
    ? Number(gmailConfig.branchNoShowGraceMinutes)
    : 0;

  const content = `
    <div style="background: #fef2f2; border: 2px solid #ef4444; border-radius: 12px; padding: 18px; margin: 16px 0;">
      <h3 style="margin: 0 0 10px; color: #991b1b; font-size: 17px;">🚨 إنذار إداري عاجل: عدم تسجيل أي حضور في الفرع</h3>
      <p style="margin: 0 0 12px; color: #7f1d1d; font-size: 14px; line-height: 1.6;">
        نحيطكم علماً بأن موعد فتح <strong>${branchName}</strong> هو <strong>${openingTime}</strong>، وقد انقضت مهلة السماح المعتمدة (<strong>${effectiveGrace} دقيقة</strong>) ومضت <strong>${minutesElapsed || effectiveGrace} دقيقة</strong> دون قيام أي موظف من طاقم الفرع بتسجيل بصمة حضور حتى الآن!
      </p>

      <table style="width: 100%; border-collapse: collapse; font-size: 13.5px; background: #ffffff; border-radius: 8px; border: 1px solid #fca5a5;">
        <tr><td style="padding: 8px 12px; font-weight: bold; width: 140px;">🏢 الفرع المستهدف:</td><td><strong>${branchName}</strong></td></tr>
        <tr><td style="padding: 8px 12px; font-weight: bold;">⏰ موعد الفتح المعتمد:</td><td><strong style="color: #b91c1c;">${openingTime}</strong></td></tr>
        <tr><td style="padding: 8px 12px; font-weight: bold;">⏳ مهلة السماح المقررة:</td><td><strong>${effectiveGrace} دقيقة</strong></td></tr>
        <tr><td style="padding: 8px 12px; font-weight: bold;">📅 تاريخ اليوم:</td><td>${todayStr}</td></tr>
        <tr><td style="padding: 8px 12px; font-weight: bold;">⚠️ حالة البصمة الحية:</td><td><span style="color: #dc2626; font-weight: bold;">0 بصمة حضور مسجلة</span></td></tr>
      </table>
    </div>

    <p style="text-align: center; margin-top: 20px;">
      <a href="${systemUrl}/?tab=branches" style="display: inline-block; background: #dc2626; color: #ffffff !important; text-decoration: none; padding: 12px 24px; border-radius: 8px; font-weight: bold;">
        🔗 الدخول الفوري للتحقق من كاميرات وكشك الفرع
      </a>
    </p>
  `;

  const html = buildEmailTemplate({
    title: `🚨 إنذار عدم فتح فرع: ${branchName}`,
    subtitle: `مضت ${minutesElapsed || effectiveGrace} دقيقة على موعد الفتح (مهلة السماح: ${effectiveGrace} دقيقة) دون رصد حضور لطاقم الفرع`,
    badgeText: 'إنذار فوري لعدم فتح الفرع',
    badgeColor: '#dc2626',
    bodyContent: content,
    footerText: 'تم إطلاق هذا الإنذار التلقائي لحماية استمرارية العمل وخدمة الجمهور'
  });

  return sendGmailEmail({
    gmailConfig,
    recipientEmail: targetRecipients,
    subject: `🚨 إنذار فوري: فرع (${branchName}) لم يسجل أي بصمة حضور! (تجاوز مهلة السماح ${effectiveGrace} دقيقة)`,
    htmlContent: html
  });
}

/**
 * إرسال إيميل إنذار للإدارة عند تسجيل بصمة انصراف الموظف قبل موعد إغلاق الفرع بمدة غير مسموح بها
 */
export async function notifyAdminOnEarlyDepartureBeforeClosing({
  state,
  emp,
  branch,
  closingTime,
  punchTime,
  minutesBeforeClosing,
  allowedGraceMinutes,
  dateStr
}) {
  const gmailConfig = getAuthoritativeGmailConfig(state);
  if (!gmailConfig || !gmailConfig.enabled || gmailConfig.sendOnEarlyDepartureBeforeClosing === false) {
    return { success: false, reason: 'الخدمة غير مفعلة' };
  }

  const targetRecipients = resolveAdminRecipients(gmailConfig);
  if (targetRecipients.length === 0) return { success: false, reason: 'لم يتم تحديد بريد الإدارة' };

  const empName = emp?.name || 'موظف';
  const branchName = branch?.name || branch?.branchName || (branch?.id ? `فرع ${branch.id}` : 'الفرع');
  const effectiveGrace = (allowedGraceMinutes !== undefined && allowedGraceMinutes !== null && allowedGraceMinutes !== '')
    ? Number(allowedGraceMinutes)
    : (branch?.earlyDepartureBeforeClosingGraceMinutes !== undefined && branch?.earlyDepartureBeforeClosingGraceMinutes !== null && branch?.earlyDepartureBeforeClosingGraceMinutes !== '')
    ? Number(branch.earlyDepartureBeforeClosingGraceMinutes)
    : (gmailConfig.earlyDepartureBeforeClosingGraceMinutes !== undefined && gmailConfig.earlyDepartureBeforeClosingGraceMinutes !== null && gmailConfig.earlyDepartureBeforeClosingGraceMinutes !== '')
    ? Number(gmailConfig.earlyDepartureBeforeClosingGraceMinutes)
    : 0;
  const systemUrl = getSystemAppUrl(state);
  const todayStr = dateStr || getRealTodayStr();

  const content = `
    <div style="background: #fff7ed; border: 2px solid #f97316; border-radius: 12px; padding: 18px; margin: 16px 0;">
      <h3 style="margin: 0 0 10px; color: #c2410c; font-size: 17px;">⚠️ إنذار إداري: بصمة انصراف قبل موعد إغلاق الفرع بمدة غير مسموح بها</h3>
      <p style="margin: 0 0 12px; color: #9a3412; font-size: 14px; line-height: 1.6;">
        نحيطكم علماً بأن الموظف <strong>${empName}</strong> قام بتسجيل بصمة انصراف في <strong>${branchName}</strong> في تمام الساعة <strong>${punchTime}</strong>، وذلك قبل موعد إغلاق الفرع الرسمي (<strong>${closingTime}</strong>) بمقدار <strong>${minutesBeforeClosing} دقيقة</strong>، متجاوزاً مهلة السماح المقررة (<strong>${effectiveGrace} دقيقة</strong>).
      </p>

      <table style="width: 100%; border-collapse: collapse; font-size: 13.5px; background: #ffffff; border-radius: 8px; border: 1px solid #fdba74;">
        <tr><td style="padding: 8px 12px; font-weight: bold; width: 150px;">👤 الموظف:</td><td><strong>${empName}</strong> (${emp?.code ? `كود: ${emp.code}` : ''} · ${emp?.jobTitle || 'موظف'})</td></tr>
        <tr><td style="padding: 8px 12px; font-weight: bold;">🏢 الفرع:</td><td><strong>${branchName}</strong></td></tr>
        <tr><td style="padding: 8px 12px; font-weight: bold;">🌙 موعد إغلاق الفرع:</td><td><strong style="color: #b91c1c;">${closingTime}</strong></td></tr>
        <tr><td style="padding: 8px 12px; font-weight: bold;">⏱️ وقت تسجيل البصمة:</td><td><strong style="color: #ea580c;">${punchTime}</strong></td></tr>
        <tr><td style="padding: 8px 12px; font-weight: bold;">⏳ الانصراف المبكر:</td><td><strong style="color: #c2410c;">قبل الإغلاق بـ ${minutesBeforeClosing} دقيقة</strong></td></tr>
        <tr><td style="padding: 8px 12px; font-weight: bold;">⌛ المهلة المسموح بها:</td><td><strong>${effectiveGrace} دقيقة</strong></td></tr>
        <tr><td style="padding: 8px 12px; font-weight: bold;">📅 تاريخ التوثيق:</td><td>${todayStr}</td></tr>
      </table>
    </div>

    <p style="text-align: center; margin-top: 20px;">
      <a href="${systemUrl}/?tab=dashboard" style="display: inline-block; background: #ea580c; color: #ffffff !important; text-decoration: none; padding: 12px 24px; border-radius: 8px; font-weight: bold;">
        🔗 فتح لوحة التحكم لمراجعة كاميرات وحضور الفرع
      </a>
    </p>
  `;

  const html = buildEmailTemplate({
    title: `⚠️ بصمة انصراف قبل إغلاق فرع: ${branchName}`,
    subtitle: `انصرف الموظف (${empName}) قبل موعد إغلاق الفرع بـ ${minutesBeforeClosing} دقيقة (المسموح: ${effectiveGrace} دقيقة)`,
    badgeText: 'إنذار انصراف مبكر قبل إغلاق الفرع',
    badgeColor: '#ea580c',
    bodyContent: content,
    footerText: 'تم إطلاق هذا التنبيه التلقائي لمتابعة التزام الكوادر الطبية بمواعيد عمل الفروع'
  });

  return sendGmailEmail({
    gmailConfig,
    recipientEmail: targetRecipients,
    subject: `⚠️ إنذار: الموظف (${empName}) سجل انصراف قبل موعد إغلاق فرع (${branchName}) بـ ${minutesBeforeClosing} دقيقة!`,
    htmlContent: html
  });
}

/**
 * Send New Request Notification Email to Super Admin
 */
export async function notifyAdminOnNewRequest({ state, newRequest, empName, branchName }) {
  const gmailConfig = getAuthoritativeGmailConfig(state);
  if (!gmailConfig || !gmailConfig.enabled || gmailConfig.sendOnRequest === false) {
    return;
  }

  const targetRecipients = resolveAdminRecipients(gmailConfig);
  if (targetRecipients.length === 0) return;

  // Resolve branch name if not explicitly passed
  let resolvedBranchName = branchName;
  if (!resolvedBranchName && state) {
    const empId = newRequest?.employeeId;
    const emp = (state.employees || []).find((e) => String(e.id) === String(empId));
    const targetBId = newRequest?.branchId || emp?.branchId;
    if (targetBId) {
      const bObj = (state.branches || []).find((b) => String(b.id) === String(targetBId));
      resolvedBranchName = bObj ? bObj.name : `فرع ${targetBId}`;
    } else if (emp?.branchName) {
      resolvedBranchName = emp.branchName;
    }
  }

  const reqTypeLabelMap = {
    // إجازات
    leave: 'طلب إجازة 🏖️',
    leave_request: 'طلب إجازة 🏖️',
    annual_leave: 'طلب إجازة سنوية اعتيادية 🏖️',
    annual: 'طلب إجازة سنوية اعتيادية 🏖️',
    sick_leave: 'طلب إجازة مرضية 🩺',
    sick: 'طلب إجازة مرضية 🩺',
    emergency_leave: 'طلب إجازة عارضة ⚠️',
    casual: 'طلب إجازة عارضة ⚠️',
    unpaid_leave: 'طلب إجازة بدون راتب ⏳',
    unpaid: 'طلب إجازة بدون راتب ⏳',
    long_leave: 'طلب إجازة طويلة / ممتدة 🗓️',

    // أذونات
    permission: 'طلب إذن / خروج ⏰',
    permission_request: 'طلب إذن استئذان ⏰',
    early_exit: 'طلب إذن خروج مبكر ⏰',

    // سلف ومشتريات
    loan: 'طلب سلفة مالية نقدية 💳',
    advance: 'طلب سلفة مالية نقدية 💳',
    meds: 'طلب أدوية آجل 💊',
    credit_medicine: 'طلب أدوية آجل 💊',

    // شيفتات وجداول
    swap: 'طلب تبديل وردية 🔄',
    shift_swap: 'طلب تبديل وردية 🔄',
    shift_edit: 'طلب تعديل وردية 🔄',
    roster: 'طلب الجدول الشهري 📅',
    roster_update: 'طلب تعديل جدول شهري 📅',
    roster_edit: 'طلب تعديل جدول شهري 📅',
    roster_edit_request: 'طلب تعديل جدول شهري 📅',

    // استقالات وتراجع
    resignation: 'طلب استقالة 🚪',
    resignation_request: 'طلب استقالة 🚪',
    withdraw: 'طلب تراجع عن استقالة ↩️',

    // تظلمات ومخالفات
    penalty_objection: 'تظلم واعتراض على جزاء لائحى ✋',
    objection: 'تظلم واعتراض على جزاء لائحى ✋',
    penalty_appeal: 'تظلم واعتراض على جزاء ✋',
    disciplinary_penalty: 'مقترح جزاء تأديبي ⚖️',
    violation: 'تسجيل مخالفة تأديبية ⚠️',
    penalty: 'طلب خصم / جزاء ⚠️',
    bonus: 'طلب مكافأة مالية 🎁',

    // بصمة وحضور
    punch_correction: 'طلب تعديل / تصحيح بصمة 📸',
    manual_punch: 'طلب تسجيل بصمة يدوية 📸',
    attendance_punch: 'تأكيد بصمة الحضور 📸',
    biometric_verification: 'طلب اعتماد حضور بالصورة 📸',
    biometric_registration: 'طلب تسجيل بصمة جديدة 🧬',
    biometric_reset: 'طلب إعادة تسجيل ومسح البصمة 🔄',

    // تقييمات وشكاوى وتحديث بيانات
    eval_edit_request: 'طلب تعديل / مراجعة تقييم ⭐️',
    evaluation: 'تقييم أداء وظيفي ⭐️',
    emp_evaluation: 'تقييم أداء وظيفي ⭐️',
    manager_eval: 'تقييم أداء الموظف ⭐️',
    complaint: 'شكوى / ملاحظة للإدارة 📋',
    profile_update: 'طلب تحديث بيانات شخصية 👤',
    profile_update_request: 'طلب تحديث بيانات شخصية 👤',
    overtime: 'طلب ساعات إضافية ⏱️',
    recruitment: 'طلب توظيف جديد 💼',
    recruitment_application: 'طلب توظيف جديد 💼',
    job_application: 'طلب توظيف جديد 💼',
    general: 'طلب عام 📋'
  };

  const reqTypeTitle = reqTypeLabelMap[newRequest.type] || `طلب جديد (${newRequest.type || 'عام'})`;

  const details = [];
  if (newRequest.subject) details.push(`<b>الموضوع:</b> ${newRequest.subject}`);
  if (newRequest.category) details.push(`<b>التصنيف / القسم:</b> ${newRequest.category}`);
  if (newRequest.permType) details.push(`<b>نوع الإذن:</b> ${newRequest.permType}`);
  if (newRequest.leaveType) details.push(`<b>نوع الإجازة:</b> ${newRequest.leaveType}`);
  if (newRequest.month) details.push(`<b>الشهر المستهدف:</b> ${newRequest.month}`);
  if (newRequest.date) details.push(`<b>التاريخ:</b> ${newRequest.date}`);
  if (newRequest.startDate) details.push(`<b>تاريخ البداية:</b> ${newRequest.startDate}`);
  if (newRequest.endDate) details.push(`<b>تاريخ النهاية:</b> ${newRequest.endDate}`);
  if (newRequest.daysCount) details.push(`<b>عدد الأيام:</b> ${newRequest.daysCount} أيام`);
  if (newRequest.amount) details.push(`<b>المبلغ المطلوب:</b> ${fmt(newRequest.amount)} ج.م`);
  if (newRequest.hours) details.push(`<b>عدد الساعات:</b> ${newRequest.hours} ساعة`);
  if (newRequest.durationText) details.push(`<b>المدة:</b> ${newRequest.durationText}`);
  if (newRequest.startTime && newRequest.endTime) details.push(`<b>الفترة:</b> من ${newRequest.startTime} إلى ${newRequest.endTime}`);
  else if (newRequest.time) details.push(`<b>الوقت:</b> ${newRequest.time}`);

  // تفاصيل خاصة بتبديل الشيفتات
  if (newRequest.targetEmpName) details.push(`<b>الزميل المطلوب التبديل معه:</b> ${newRequest.targetEmpName}`);
  if (newRequest.requesterDate) details.push(`<b>تاريخ وردية مقدم الطلب:</b> ${newRequest.requesterDate}`);
  if (newRequest.targetDate) details.push(`<b>تاريخ وردية الزميل:</b> ${newRequest.targetDate}`);
  if (newRequest.peerApproved) details.push(`<b>موافقة الزميل:</b> <span style="color:#16a34a;font-weight:bold;">وافق الزميل وبانتظار الاعتماد النهائي</span>`);

  // تفاصيل خاصة بالاستقالة
  if (newRequest.requestedLastWorkingDate) details.push(`<b>آخر يوم عمل مقترح:</b> ${newRequest.requestedLastWorkingDate}`);
  if (newRequest.noticeDaysProvided !== undefined && newRequest.noticeDaysProvided > 0) {
    details.push(`<b>مهلة الإشعار المقدمة:</b> ${newRequest.noticeDaysProvided} يوم (المطلوب: ${newRequest.requiredNoticeDays || 30} يوم)`);
  }

  // تفاصيل خاصة بالتظلمات والجزاءات
  if (newRequest.violationTitle) details.push(`<b>الواقعة المتظلم عليها:</b> ${newRequest.violationTitle}`);
  if (newRequest.penaltyAmount) details.push(`<b>مبلغ الخصم:</b> ${fmt(newRequest.penaltyAmount)} ج.م`);
  if (newRequest.deductionMinutes) details.push(`<b>دقائق الخصم:</b> ${newRequest.deductionMinutes} دقيقة`);

  // تفاصيل خاصة بتحديث البيانات الشخصية
  if (newRequest.summary) details.push(`<b>ملخص التحديثات:</b> ${newRequest.summary}`);

  // الأسباب والملاحظات
  if (newRequest.reason) details.push(`<b>السبب والبيانات:</b> ${newRequest.reason}`);
  if (newRequest.details && newRequest.details !== newRequest.reason) details.push(`<b>التفاصيل:</b> ${newRequest.details}`);
  if (newRequest.notes && newRequest.notes !== newRequest.reason && newRequest.notes !== newRequest.details) details.push(`<b>ملاحظات:</b> ${newRequest.notes}`);

  const systemUrl = getSystemAppUrl(state);

  const content = `
    <p>تم إرسال طلب جديد إلى المنظومة من قِبل الموظف <strong>${empName || newRequest.employeeName || 'موظف'}</strong>:</p>
    
    <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 12px; padding: 16px; margin: 16px 0;">
      <h3 style="margin: 0 0 10px; color: #0d9488; font-size: 16px;">📋 تفاصيل الطلب الوارد:</h3>
      <p style="margin: 4px 0;">• <strong>الموظف:</strong> ${empName || newRequest.employeeName || ''} ${newRequest.employeeCode ? `(كود: ${newRequest.employeeCode})` : ''}</p>
      <p style="margin: 4px 0;">• <strong>الفرع:</strong> ${resolvedBranchName || 'المركز الرئيسي'}</p>
      <p style="margin: 4px 0;">• <strong>نوع الطلب:</strong> ${reqTypeTitle}</p>
      <p style="margin: 4px 0;">• <strong>تاريخ الإرسال:</strong> ${new Date().toLocaleString('ar-EG')}</p>
      
      ${details.length > 0 ? `
        <hr style="border: 0; border-top: 1px solid #e2e8f0; margin: 12px 0;">
        ${details.map(d => `<p style="margin: 4px 0;">• ${d}</p>`).join('')}
      ` : ''}
    </div>

    <p style="text-align: center; margin-top: 20px;">
      <a href="${systemUrl}/?tab=requests" style="display: inline-block; background: #0d9488; color: #ffffff; text-decoration: none; padding: 12px 24px; border-radius: 8px; font-weight: bold;">
        🔗 الدخول للمنظومة واتخاذ القرار
      </a>
    </p>
  `;

  // For shift swap, check if target peer approved first
  if ((newRequest.type === 'swap' || newRequest.type === 'shift_swap') && newRequest.peerApproved === false) {
    console.log('⏳ Shift swap email deferred until target peer employee approves.');
    return;
  }

  const html = buildEmailTemplate({
    title: `📩 طلب جديد من الموظف: ${empName || newRequest.employeeName || ''}`,
    subtitle: `إشعار فوري برغبة موظف بالاعتماد — فرع: ${resolvedBranchName || 'الرئيسي'}`,
    badgeText: reqTypeTitle,
    badgeColor: '#0d9488',
    bodyContent: content,
    footerText: 'تم توجيه هذا الإشعار الفوري لإدارة المنظومة عند إرسال الطلب'
  });

  return sendGmailEmail({
    gmailConfig,
    recipientEmail: targetRecipients,
    subject: `📩 طلب جديد (${resolvedBranchName || 'فرع'}): ${reqTypeTitle} من الموظف ${empName || newRequest.employeeName || ''}`,
    htmlContent: html
  });
}

/**
 * Send Employee Decision Notification Email (Approval/Rejection)
 */
export async function notifyEmployeeOnDecision({ state, request, status, decisionNotes }) {
  const gmailConfig = state?.orgSettings?.gmailConfig;
  if (!gmailConfig || !gmailConfig.enabled || gmailConfig.sendOnDecision === false) return;

  const emp = (state.employees || []).find((e) => String(e.id) === String(request.employeeId));
  const empEmail = emp?.email || request.employeeEmail;
  if (!empEmail) return;

  const isApproved = status === 'approved';
  const badgeText = isApproved ? '🟢 تم الاعتماد' : '🔴 تم الرفض';
  const badgeColor = isApproved ? '#16a34a' : '#dc2626';

  const content = `
    <p>عزيزي الموظف <strong>${emp.name}</strong>،</p>
    <p>نود إعلامك بأنه تم اتخاذ قرار بشأن طلبك الوارد بتاريخ <strong>${request.createdAt ? request.createdAt.slice(0, 10) : getRealTodayStr()}</strong>:</p>

    <div style="background: ${isApproved ? '#f0fdf4' : '#fef2f2'}; border: 1px solid ${isApproved ? '#bbf7d0' : '#fecaca'}; border-radius: 12px; padding: 16px; margin: 16px 0;">
      <h3 style="margin: 0 0 10px; color: ${isApproved ? '#166534' : '#991b1b'}; font-size: 16px;">
        ${isApproved ? '✅ تفاصيل الاعتماد' : '❌ تفاصيل الرفض'}
      </h3>
      <p style="margin: 4px 0;">• <strong>نوع الطلب:</strong> ${request.typeLabel || request.type}</p>
      <p style="margin: 4px 0;">• <strong>الحالة النهائية:</strong> <span style="font-weight: bold; color: ${isApproved ? '#16a34a' : '#dc2626'};">${badgeText}</span></p>
      ${decisionNotes ? `<p style="margin: 4px 0;">• <strong>ملاحظات الإدارة:</strong> ${decisionNotes}</p>` : ''}
    </div>

    <p style="font-size: 13px; color: #64748b;">يمكنك مراجعة تفاصيل مستحقاتك وسجلك من خلال بوابة الموظف الإلكترونية.</p>
  `;

  const html = buildEmailTemplate({
    title: `📢 تحديث حالة طلبك: ${request.typeLabel || request.type}`,
    subtitle: `إشعار إداري رسمي بحالة الطلب`,
    badgeText,
    badgeColor,
    bodyContent: content
  });

  return sendGmailEmail({
    gmailConfig,
    recipientEmail: empEmail,
    subject: `${badgeText} — قرار بشأن طلبك (${request.typeLabel || request.type})`,
    htmlContent: html
  });
}

/**
 * Send Employee Adjustment Notification Email (Bonus / Penalty)
 */
export async function notifyEmployeeOnAdjustment({ state, adjustment, emp }) {
  const gmailConfig = state?.orgSettings?.gmailConfig;
  if (!gmailConfig || !gmailConfig.enabled || gmailConfig.sendOnPenalty === false) return;

  const empObj = emp || (state.employees || []).find((e) => String(e.id) === String(adjustment.employeeId));
  const empEmail = empObj?.email;
  if (!empEmail) return;

  const isBonus = adjustment.type === 'bonus';
  const badgeText = isBonus ? '🎁 مكافأة وحافز' : '⚠️ خصم / جزاء مالي';
  const badgeColor = isBonus ? '#16a34a' : '#dc2626';

  const content = `
    <p>عزيزي الموظف <strong>${empObj.name}</strong>،</p>
    <p>تم تسجيل معاملة مالية جديدة في سجل أجورك بتاريخ <strong>${adjustment.date || getRealTodayStr()}</strong>:</p>

    <div style="background: ${isBonus ? '#f0fdf4' : '#fef2f2'}; border: 1px solid ${isBonus ? '#bbf7d0' : '#fecaca'}; border-radius: 12px; padding: 16px; margin: 16px 0;">
      <h3 style="margin: 0 0 10px; color: ${isBonus ? '#166534' : '#991b1b'}; font-size: 16px;">
        ${isBonus ? '➕ تفاصيل المكافأة' : '➖ تفاصيل الخصم / الجزاء'}
      </h3>
      <p style="margin: 4px 0;">• <strong>المبلغ:</strong> <strong style="color: ${isBonus ? '#16a34a' : '#dc2626'}; font-size: 16px;">${isBonus ? '+' : '-'}${fmt(adjustment.amount)} ج.م</strong></p>
      <p style="margin: 4px 0;">• <strong>السبب والبيان:</strong> ${adjustment.reason || adjustment.notes || 'معاملة مالية معتمدة'}</p>
      <p style="margin: 4px 0;">• <strong>تاريخ التطبيق:</strong> ${adjustment.date || getRealTodayStr()}</p>
    </div>
  `;

  const html = buildEmailTemplate({
    title: `📝 معاملة مالية جديدة: ${badgeText}`,
    subtitle: `إشعار مالي موثق في نظام الموارد البشرية`,
    badgeText,
    badgeColor,
    bodyContent: content
  });

  return sendGmailEmail({
    gmailConfig,
    recipientEmail: empEmail,
    subject: `📝 ${badgeText}: ${fmt(adjustment.amount)} ج.م — ${empObj.name}`,
    htmlContent: html
  });
}

/**
 * Send Mass Payroll Issuance Email to All Employees
 */
export async function notifyAllEmployeesPayrollIssued({ state, monthStr }) {
  const gmailConfig = state?.orgSettings?.gmailConfig;
  if (!gmailConfig || !gmailConfig.enabled) {
    return { success: false, reason: 'خدمة البريد غير مفعلة في الإعدادات' };
  }

  const employees = (state.employees || []).filter((e) => e.email && e.email.trim() !== '');
  if (employees.length === 0) {
    return { success: false, reason: 'لا يوجد موظفون مضاف لهم بريد إلكتروني في البروفايل' };
  }

  const systemUrl = getSystemAppUrl(state);

  let sentCount = 0;
  for (const emp of employees) {
    const content = `
      <p>مرحباً <strong>${emp.name}</strong>،</p>
      <p>يسرنا إعلامك بأنه تم رسمياً **إصدار واعتماد رواتب ومستحقات شهر ${monthStr || getRealTodayStr().slice(0, 7)}** لجميع موظفي الصيدليات.</p>

      <div style="background: #f0fdf4; border: 1px solid #bbf7d0; border-radius: 12px; padding: 16px; margin: 16px 0;">
        <h3 style="margin: 0 0 8px; color: #166534;">🎉 تم إصدار مسودة الراتب الشهرية</h3>
        <p style="margin: 4px 0;">يمكنك الآن الدخول للبوابة الإلكترونية لمعاينة كشف مفردات الراتب، الساعات المحسوبة، صافي المرتب المستحق، وتفاصيل الخصومات والمكافآت.</p>
      </div>

      <p style="text-align: center; margin-top: 16px;">
        <a href="${systemUrl}/employee" style="display: inline-block; background: #0d9488; color: #ffffff; text-decoration: none; padding: 10px 20px; border-radius: 8px; font-weight: bold;">
          🌐 الدخول للبوابة واستعراض مفردات الراتب
        </a>
      </p>
    `;

    const html = buildEmailTemplate({
      title: `💰 تم إصدار رواتب شهر ${monthStr || getRealTodayStr().slice(0, 7)}`,
      subtitle: `إشعار إداري شامل لجميع الموظفين`,
      badgeText: 'إصدار الرواتب رسمياً',
      badgeColor: '#16a34a',
      bodyContent: content
    });

    const res = await sendGmailEmail({
      gmailConfig,
      recipientEmail: emp.email,
      subject: `💰 تم إصدار رواتب شهر ${monthStr || getRealTodayStr().slice(0, 7)} — مجموعة الصيدليات`,
      htmlContent: html
    });

    if (res.success) sentCount++;
  }

  return { success: true, count: sentCount, total: employees.length };
}

/**
 * Send Immediate Late Check-in Email Alert to Top Management (HQ) and Employee
 */
export async function notifyAdminOnLateness({ state, emp, branchName, latenessMinutes, scheduledStart, timeIn, dateStr, suggestedAction, suggestedAmount }) {
  const gmailConfig = getAuthoritativeGmailConfig(state);
  if (!gmailConfig || !gmailConfig.enabled || gmailConfig.sendOnLateness === false) return { success: false, reason: 'خدمة البريد غير مفعلة' };

  const targetRecipients = resolveAdminRecipients(gmailConfig);
  if (targetRecipients.length === 0 && !emp?.email) return { success: false, reason: 'لم يتم تحديد بريد المستلم' };

  const empName = emp?.name || 'موظف';
  const empCode = emp?.code ? `(كود: ${emp.code})` : '';
  const empJob = emp?.jobTitle || 'موظف';
  const resolvedBranch = branchName || emp?.branchName || 'الفرع الرئيسي';
  const systemUrl = getSystemAppUrl(state);

  const content = `
    <p>نحيطكم علماً بأنه تم تسجيل <strong>بصمة حضور متأخرة</strong> لأحد الموظفين عن موعد ورديته المحدد في الجدول الشهري:</p>
    
    <div style="background: #fef2f2; border: 1px solid #fecaca; border-radius: 12px; padding: 16px; margin: 16px 0;">
      <h3 style="margin: 0 0 10px; color: #991b1b; font-size: 16px;">🚨 تفاصيل التأخير المسجل:</h3>
      <table style="width: 100%; border-collapse: collapse; font-size: 13.5px;">
        <tr><td style="padding: 6px 0; font-weight: bold; width: 140px;">👤 الموظف:</td><td>${empName} ${empCode} - ${empJob}</td></tr>
        <tr><td style="padding: 6px 0; font-weight: bold;">🏢 الفرع:</td><td>${resolvedBranch}</td></tr>
        <tr><td style="padding: 6px 0; font-weight: bold;">📅 تاريخ اليوم:</td><td>${dateStr || getRealTodayStr()}</td></tr>
        <tr><td style="padding: 6px 0; font-weight: bold;">⏰ موعد الوردية المجدول:</td><td><strong style="color: #1e293b;">${scheduledStart}</strong></td></tr>
        <tr><td style="padding: 6px 0; font-weight: bold;">📸 وقت تسجيل البصمة:</td><td><strong style="color: #dc2626;">${timeIn}</strong></td></tr>
        <tr><td style="padding: 6px 0; font-weight: bold;">⏱️ مدة التأخير:</td><td><span style="background: #fee2e2; color: #dc2626; padding: 2px 8px; border-radius: 6px; font-weight: bold;">${latenessMinutes} دقيقة تأخير</span></td></tr>
        ${suggestedAction ? `<tr><td style="padding: 6px 0; font-weight: bold;">📜 الإجراء اللائحي:</td><td><strong style="color: #991b1b;">${suggestedAction} ${suggestedAmount ? `(${suggestedAmount} ج.م)` : ''}</strong></td></tr>` : ''}
      </table>
    </div>

    <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 10px; padding: 12px; margin: 12px 0; font-size: 13px; color: #334155;">
      💡 <strong>إجراء الإدارة العليا:</strong> يمكن الدخول للمنظومة للاطلاع أو التعديل أو قبول العذر أو تثبيت الجزاء اللائحي المطبق تلقائياً.
    </div>

    <p style="text-align: center; margin-top: 20px;">
      <a href="${systemUrl}/?tab=adjustments" style="display: inline-block; background: #0d9488; color: #ffffff; text-decoration: none; padding: 10px 20px; border-radius: 8px; font-weight: bold;">
        🔗 الدخول للمنظومة ومراجعة التأخيرات
      </a>
    </p>
  `;

  const html = buildEmailTemplate({
    title: `🚨 تنبيه تأخير: ${empName}`,
    subtitle: `تأخير عن موعد الوردية المقرر في الجدول الشهري — ${resolvedBranch}`,
    badgeText: `تأخير ${latenessMinutes} دقيقة`,
    badgeColor: '#dc2626',
    bodyContent: content,
    footerText: 'تم توجيه هذا الإشعار التلقائي للإدارة العليا فور رصد التأخير بالبصمة الحية'
  });

  // 1. Dispatch to Admin
  if (targetRecipients.length > 0) {
    sendGmailEmail({
      gmailConfig,
      recipientEmail: targetRecipients,
      subject: `🚨 تنبيه تأخير: ${empName} (${latenessMinutes} دقيقة) — فرع ${resolvedBranch}`,
      htmlContent: html
    }).catch((e) => console.warn('Admin lateness email warning:', e));
  }

  // 2. Dispatch to Employee (if email exists)
  if (emp?.email) {
    const empContent = `
      <p>عزيزي الموظف <strong>${empName}</strong>،</p>
      <p>نحيطك علماً بأنه تم تسجيل <strong>بصمة حضور متأخرة</strong> بتاريخ <strong>${dateStr || getRealTodayStr()}</strong> عن موعد ورديتك المقررة بالجدول الشهري:</p>
      
      <div style="background: #fef2f2; border: 1px solid #fecaca; border-radius: 12px; padding: 16px; margin: 16px 0;">
        <h3 style="margin: 0 0 10px; color: #991b1b; font-size: 16px;">⏱️ تفاصيل التأخير المسجل:</h3>
        <table style="width: 100%; border-collapse: collapse; font-size: 13.5px;">
          <tr><td style="padding: 6px 0; font-weight: bold; width: 140px;">🏢 الفرع:</td><td>${resolvedBranch}</td></tr>
          <tr><td style="padding: 6px 0; font-weight: bold;">⏰ موعد الوردية المجدول:</td><td>${scheduledStart}</td></tr>
          <tr><td style="padding: 6px 0; font-weight: bold;">📸 وقت تسجيل الحضور:</td><td><strong style="color: #dc2626;">${timeIn}</strong></td></tr>
          <tr><td style="padding: 6px 0; font-weight: bold;">⏱️ مدة التأخير:</td><td><span style="background: #fee2e2; color: #dc2626; padding: 2px 8px; border-radius: 6px; font-weight: bold;">${latenessMinutes} دقيقة</span></td></tr>
          ${suggestedAction ? `<tr><td style="padding: 6px 0; font-weight: bold;">📜 الإجراء اللائحي:</td><td><strong style="color: #991b1b;">${suggestedAction} ${suggestedAmount ? `(${suggestedAmount} ج.م)` : ''}</strong></td></tr>` : ''}
        </table>
      </div>

      <p style="font-size: 13px; color: #64748b; line-height: 1.6;">
        يرجى الالتزام التام بمواعيد الحضور الرسمية لضمان انتظام سير العمل بالصيدلية وتفادي تدرج الجزاءات اللائحية المعتمدة. يمكنك متابعة رصيدك وتفاصيل حضورك عبر بوابة الموظف.
      </p>

      <p style="text-align: center; margin-top: 18px;">
        <a href="${systemUrl}/employee" style="display: inline-block; background: #0d9488; color: #ffffff; text-decoration: none; padding: 10px 20px; border-radius: 8px; font-weight: bold;">
          🔗 فتح بوابة الموظف الإلكترونية
        </a>
      </p>
    `;

    const empHtml = buildEmailTemplate({
      title: `⏰ تنبيه تسجيل تأخير: ${latenessMinutes} دقيقة`,
      subtitle: `إشعار إداري بتسجيل تأخير عن موعد الوردية`,
      badgeText: `تأخير ${latenessMinutes} دقيقة`,
      badgeColor: '#dc2626',
      bodyContent: empContent,
      footerText: 'تم توجيه هذا الإشعار تلقائياً من المنظومة فور تسجيل البصمة الحية'
    });

    sendGmailEmail({
      gmailConfig,
      recipientEmail: emp.email,
      subject: `⏰ تنبيه تأخير عن موعد الوردية: ${latenessMinutes} دقيقة — ${dateStr || getRealTodayStr()}`,
      htmlContent: empHtml
    }).catch((e) => console.warn('Employee lateness email warning:', e));
  }

  return { success: true };
}

/**
 * Send Immediate Early Exit Email Alert to Top Management (HQ) and Employee
 */
export async function notifyAdminOnEarlyExit({ state, emp, branchName, earlyMinutes, scheduledEnd, timeOut, dateStr, suggestedAction, suggestedAmount }) {
  const gmailConfig = getAuthoritativeGmailConfig(state);
  if (!gmailConfig || !gmailConfig.enabled) return { success: false, reason: 'خدمة البريد غير مفعلة' };

  const targetRecipients = resolveAdminRecipients(gmailConfig);
  if (targetRecipients.length === 0 && !emp?.email) return { success: false, reason: 'لم يتم تحديد بريد المستلم' };

  const empName = emp?.name || 'موظف';
  const empCode = emp?.code ? `(كود: ${emp.code})` : '';
  const empJob = emp?.jobTitle || 'موظف';
  const resolvedBranch = branchName || emp?.branchName || 'الفرع الرئيسي';
  const systemUrl = getSystemAppUrl(state);

  const content = `
    <p>نحيطكم علماً بأنه تم تسجيل <strong>بصمة انصراف مبكر</strong> لموظف قبل موعد انتهاء ورديته المحدد بالجدول الشهري:</p>
    
    <div style="background: #fffbeb; border: 1px solid #fef3c7; border-radius: 12px; padding: 16px; margin: 16px 0;">
      <h3 style="margin: 0 0 10px; color: #b45309; font-size: 16px;">⚠️ تفاصيل الانصراف المبكر:</h3>
      <table style="width: 100%; border-collapse: collapse; font-size: 13.5px;">
        <tr><td style="padding: 6px 0; font-weight: bold; width: 140px;">👤 الموظف:</td><td>${empName} ${empCode} - ${empJob}</td></tr>
        <tr><td style="padding: 6px 0; font-weight: bold;">🏢 الفرع:</td><td>${resolvedBranch}</td></tr>
        <tr><td style="padding: 6px 0; font-weight: bold;">📅 تاريخ اليوم:</td><td>${dateStr || getRealTodayStr()}</td></tr>
        <tr><td style="padding: 6px 0; font-weight: bold;">⏰ موعد نهاية الوردية:</td><td><strong style="color: #1e293b;">${scheduledEnd}</strong></td></tr>
        <tr><td style="padding: 6px 0; font-weight: bold;">📸 وقت تسجيل الانصراف:</td><td><strong style="color: #d97706;">${timeOut}</strong></td></tr>
        <tr><td style="padding: 6px 0; font-weight: bold;">⏱️ مدة التبكير:</td><td><span style="background: #fef3c7; color: #b45309; padding: 2px 8px; border-radius: 6px; font-weight: bold;">${earlyMinutes} دقيقة مبكراً</span></td></tr>
        ${suggestedAction ? `<tr><td style="padding: 6px 0; font-weight: bold;">📜 الإجراء اللائحي المقترح:</td><td><strong style="color: #b45309;">${suggestedAction} ${suggestedAmount ? `(${suggestedAmount} ج.م)` : ''}</strong></td></tr>` : ''}
      </table>
    </div>

    <p style="text-align: center; margin-top: 20px;">
      <a href="${systemUrl}/?tab=adjustments" style="display: inline-block; background: #0d9488; color: #ffffff; text-decoration: none; padding: 10px 20px; border-radius: 8px; font-weight: bold;">
        🔗 الدخول للمنظومة واتخاذ القرار اللائحي
      </a>
    </p>
  `;

  const html = buildEmailTemplate({
    title: `⚠️ تنبيه انصراف مبكر: ${empName}`,
    subtitle: `انصراف قبل موعد الوردية المقرر في الجدول الشهري — ${resolvedBranch}`,
    badgeText: `انصراف مبكر ${earlyMinutes} دقيقة`,
    badgeColor: '#d97706',
    bodyContent: content,
    footerText: 'تم توجيه هذا الإشعار التلقائي للإدارة فور رصد البصمة'
  });

  if (targetRecipients.length > 0) {
    sendGmailEmail({
      gmailConfig,
      recipientEmail: targetRecipients,
      subject: `⚠️ تنبيه انصراف مبكر: ${empName} (${earlyMinutes} دقيقة) — فرع ${resolvedBranch}`,
      htmlContent: html
    }).catch((e) => console.warn('Admin early exit email warning:', e));
  }

  return { success: true };
}

/**
 * Send Penalty Applied Notification Email (To both Admin and Employee)
 * Triggers whenever the system applies any penalty: lateness penalty, disciplinary penalty, direct financial deduction, or absence penalty.
 */
export async function notifyOnPenaltyApplied({ state, emp, penalty, branchName, source = 'system' }) {
  const gmailConfig = getAuthoritativeGmailConfig(state);
  if (!gmailConfig || !gmailConfig.enabled || gmailConfig.sendOnPenalty === false) {
    return { success: false, reason: 'خدمة بريد الجزاءات غير مفعلة' };
  }

  const targetRecipients = resolveAdminRecipients(gmailConfig);
  const empObj = emp || (state?.employees || []).find((e) => String(e.id) === String(penalty?.employeeId));
  const empName = empObj?.name || penalty?.employeeName || 'موظف';
  const empCode = empObj?.code || penalty?.employeeCode || '';
  const empEmail = empObj?.email || penalty?.employeeEmail;
  const resolvedBranch = branchName || empObj?.branchName || (penalty?.branchId && state?.branches?.find(b => String(b.id) === String(penalty.branchId))?.name) || 'الفرع الرئيسي';
  const systemUrl = getSystemAppUrl(state);

  const penaltyTitle = penalty?.actionTitle || penalty?.penaltyAction || penalty?.ruleTitle || penalty?.violationTitle || penalty?.title || penalty?.action || 'جزاء تأديبي / خصم مالي';
  const penaltyReason = penalty?.reason || penalty?.details || penalty?.notes || penalty?.violationTitle || 'تطبيق سياسة لائحة العمل والجزاءات';
  const penaltyAmount = parseFloat(penalty?.amount || penalty?.penaltyAmount || penalty?.deductionFixedAmount) || 0;
  const deductionDays = parseFloat(penalty?.deductionDays || penalty?.penaltyDays) || 0;
  const deductionMinutes = parseFloat(penalty?.deductionMinutes) || 0;
  const penaltyDate = penalty?.date || penalty?.violationDate || getRealTodayStr();

  const sourceMap = {
    late_penalty: '⏱️ لائحة جزاءات التأخير والانصراف',
    disciplinary: '⚖️ لائحة الجزاءات والمخالفات التأديبية',
    adjustment: '📝 تسوية إدارية / خصم مباشر',
    absence: '🚫 جزاء غياب بدون إذن',
    system: '🏛️ نظام إدارة الموارد البشرية واللوائح'
  };
  const sourceLabel = sourceMap[source] || sourceMap.system;

  let deductionSummary = [];
  if (penaltyAmount > 0) deductionSummary.push(`خصم مالي: <strong>${fmt(penaltyAmount)} ج.م</strong>`);
  if (deductionDays > 0) deductionSummary.push(`خصم مدة: <strong>${deductionDays} يوم</strong>`);
  if (deductionMinutes > 0) deductionSummary.push(`خصم دقائق: <strong>${deductionMinutes} دقيقة</strong>`);
  const deductionText = deductionSummary.length > 0 ? deductionSummary.join(' · ') : 'إجراء إداري / لفت نظر / إنذار رسمي';

  // 1. Content for Admin Notification
  const adminContent = `
    <p>تم رسمياً <strong>تطبيق وتوثيق جزاء لائحي</strong> على أحد الموظفين بالمنظومة وفقاً للوائح المعتمدة:</p>
    
    <div style="background: #fef2f2; border: 1px solid #fecaca; border-radius: 12px; padding: 16px; margin: 16px 0;">
      <h3 style="margin: 0 0 10px; color: #991b1b; font-size: 16px;">⚖️ تفاصيل الجزاء المطبق:</h3>
      <table style="width: 100%; border-collapse: collapse; font-size: 13.5px;">
        <tr><td style="padding: 6px 0; font-weight: bold; width: 140px;">👤 الموظف:</td><td>${empName} ${empCode ? `(كود: ${empCode})` : ''}</td></tr>
        <tr><td style="padding: 6px 0; font-weight: bold;">🏢 الفرع:</td><td>${resolvedBranch}</td></tr>
        <tr><td style="padding: 6px 0; font-weight: bold;">📜 الإجراء والجزاء:</td><td><strong style="color: #dc2626;">${penaltyTitle}</strong></td></tr>
        <tr><td style="padding: 6px 0; font-weight: bold;">💰 الأثر المالي / الزمني:</td><td>${deductionText}</td></tr>
        <tr><td style="padding: 6px 0; font-weight: bold;">📅 تاريخ التطبيق:</td><td>${penaltyDate}</td></tr>
        <tr><td style="padding: 6px 0; font-weight: bold;">🏛️ المرجع واللائحة:</td><td>${sourceLabel}</td></tr>
      </table>
      <div style="margin-top: 12px; background: #ffffff; padding: 10px; border-radius: 8px; border: 1px dashed #fca5a5;">
        <strong style="color: #991b1b; display: block; margin-bottom: 4px;">السبب والمبرر:</strong>
        <p style="margin: 0; color: #1e293b; font-size: 13.5px; line-height: 1.5;">${penaltyReason}</p>
      </div>
    </div>

    <p style="text-align: center; margin-top: 20px;">
      <a href="${systemUrl}/?tab=adjustments" style="display: inline-block; background: #0d9488; color: #ffffff; text-decoration: none; padding: 10px 22px; border-radius: 8px; font-weight: bold;">
        🔗 فتح سجل الجزاءات والتسويات بالمنظومة
      </a>
    </p>
  `;

  const adminHtml = buildEmailTemplate({
    title: `⚖️ إشعار تطبيق جزاء: ${empName}`,
    subtitle: `تم تطبيق جزاء لائحي وتوثيقه في ملف الموظف — فرع: ${resolvedBranch}`,
    badgeText: 'تطبيق جزاء لائحي',
    badgeColor: '#dc2626',
    bodyContent: adminContent,
    footerText: 'تم توجيه هذا الإشعار التلقائي للإدارة العليا عند تطبيق الجزاء من قِبل المنظومة'
  });

  // Dispatch to Admin
  if (targetRecipients.length > 0) {
    sendGmailEmail({
      gmailConfig,
      recipientEmail: targetRecipients,
      subject: `⚖️ إشعار تطبيق جزاء: ${empName} (${penaltyTitle}) — فرع ${resolvedBranch}`,
      htmlContent: adminHtml
    }).catch((e) => console.warn('Admin penalty email dispatch error:', e));
  }

  // Dispatch to Employee (if email exists)
  if (empEmail) {
    const empContent = `
      <p>عزيزي الموظف <strong>${empName}</strong>،</p>
      <p>نحيطك علماً بأنه تم تطبيق <strong>إجراء لائحي / جزاء تأديبي</strong> في سجلك الوظيفي بتاريخ <strong>${penaltyDate}</strong>:</p>

      <div style="background: #fff5f5; border: 1px solid #fed7d7; border-radius: 12px; padding: 16px; margin: 16px 0;">
        <h3 style="margin: 0 0 10px; color: #c53030; font-size: 16px;">📋 تفاصيل الإجراء اللائحي:</h3>
        <table style="width: 100%; border-collapse: collapse; font-size: 13.5px;">
          <tr><td style="padding: 6px 0; font-weight: bold; width: 140px;">📜 الإجراء المطبق:</td><td><strong style="color: #e53e3e;">${penaltyTitle}</strong></td></tr>
          <tr><td style="padding: 6px 0; font-weight: bold;">💰 الأثر المالي / الخصم:</td><td>${deductionText}</td></tr>
          <tr><td style="padding: 6px 0; font-weight: bold;">📅 تاريخ الواقعة:</td><td>${penaltyDate}</td></tr>
          <tr><td style="padding: 6px 0; font-weight: bold;">🏛️ المرجع:</td><td>${sourceLabel}</td></tr>
        </table>
        <div style="margin-top: 12px; background: #ffffff; padding: 10px; border-radius: 8px; border: 1px dashed #feb2b2;">
          <strong style="color: #9b2c2c; display: block; margin-bottom: 4px;">سبب المخالفة:</strong>
          <p style="margin: 0; color: #2d3748; font-size: 13.5px; line-height: 1.5;">${penaltyReason}</p>
        </div>
      </div>

      <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 10px; padding: 12px; margin: 12px 0; font-size: 13px; color: #475569;">
        ✋ <strong>حق التظلم والاعتراض:</strong> يحق لك تقديم تظلم رسمي مسبب عبر بوابة الموظف الإلكترونية خلال المدة المقررة باللائحة للنظر فيه وإعادة الفحص من قِبل الإدارة العليا.
      </div>

      <p style="text-align: center; margin-top: 18px;">
        <a href="${systemUrl}/employee" style="display: inline-block; background: #0d9488; color: #ffffff; text-decoration: none; padding: 10px 20px; border-radius: 8px; font-weight: bold;">
          🔗 الدخول لبوابة الموظف للاطلاع أو تقديم تظلم
        </a>
      </p>
    `;

    const empHtml = buildEmailTemplate({
      title: `⚠️ إشعار إداري بتطبيق جزاء: ${penaltyTitle}`,
      subtitle: `إشعار إداري رسمي موثق في نظام الموارد البشرية`,
      badgeText: 'إشعار جزاء تأديبي',
      badgeColor: '#dc2626',
      bodyContent: empContent,
      footerText: 'تم توليد هذا الإشعار الإداري الرسمي تلقائياً من نظام إدارة الموارد البشرية'
    });

    sendGmailEmail({
      gmailConfig,
      recipientEmail: empEmail,
      subject: `⚠️ إشعار إداري: تطبيق جزاء (${penaltyTitle}) — ${penaltyDate}`,
      htmlContent: empHtml
    }).catch((e) => console.warn('Employee penalty email dispatch error:', e));
  }

  return { success: true };
}

/**
 * Send Early Exit Warning Notice Email to Employee
 */
export async function notifyEmployeeEarlyExitWarning({ state, emp, branchName, earlyMinutes, scheduledEnd, timeOut, dateStr, notes, actionType }) {
  const gmailConfig = state?.orgSettings?.gmailConfig;
  if (!gmailConfig || !gmailConfig.enabled) return { success: false, reason: 'خدمة البريد غير مفعلة' };

  const empEmail = emp?.email;
  if (!empEmail) return { success: false, reason: 'الموظف ليس لديه بريد إلكتروني مسجل' };

  const resolvedBranch = branchName || emp?.branchName || 'الفرع';

  const content = `
    <p>عزيزي الموظف <strong>${emp.name}</strong>،</p>
    <p>نود لفت انتباهكم إلى أنه تم رصد تسجيل بصمة انصراف مبكر عن موعد ورديتكم المقررة بجدول العمل:</p>

    <div style="background: #fffbeb; border: 1px solid #fef3c7; border-radius: 12px; padding: 16px; margin: 16px 0;">
      <h3 style="margin: 0 0 10px; color: #b45309; font-size: 15px;">📋 بيانات الانصراف المسجلة:</h3>
      <p style="margin: 4px 0;">• <strong>تاريخ اليوم:</strong> ${dateStr || getRealTodayStr()}</p>
      <p style="margin: 4px 0;">• <strong>فرع العمل:</strong> ${resolvedBranch}</p>
      <p style="margin: 4px 0;">• <strong>موعد انتهاء الوردية المجدول:</strong> ${scheduledEnd}</p>
      <p style="margin: 4px 0;">• <strong>وقت تسجيل خروجك الفعلي:</strong> ${timeOut}</p>
      <p style="margin: 4px 0;">• <strong>فارق الوقت:</strong> <span style="color: #b45309; font-weight: bold;">${earlyMinutes} دقيقة مبكراً</span></p>
      ${actionType ? `<p style="margin: 4px 0;">• <strong>الإجراء الإداري:</strong> <span style="color: #dc2626; font-weight: bold;">${actionType}</span></p>` : ''}
      ${notes ? `<p style="margin: 4px 0;">• <strong>توجيه الإدارة:</strong> ${notes}</p>` : ''}
    </div>

    <p style="font-size: 13.5px; color: #475569;">نرجو الالتزام بمواعيد العمل الرسمية المحددة في الجدول الشهري لضمان سير العمل وانتظام تقديم الخدمة بالصيدلية.</p>
  `;

  const html = buildEmailTemplate({
    title: `⚠️ تنبيه ولفت نظر بشأن الانصراف المبكر`,
    subtitle: `إشعار إداري للالتزام بمواعيد العمل المقررة بالجدول`,
    badgeText: 'تنبيه إداري رسمي',
    badgeColor: '#d97706',
    bodyContent: content,
    footerText: 'تم إرسال هذا التنبيه من إدارة الموارد البشرية'
  });

  return sendGmailEmail({
    gmailConfig,
    recipientEmail: empEmail,
    subject: `⚠️ تنبيه ولفت نظر: انصراف مبكر عن موعد الوردية — ${emp.name}`,
    htmlContent: html
  });
}

/**
 * Send Overtime Approval Request Email to Super Admin / Branch Manager
 */
export async function notifyAdminOnOvertime({ state, emp, branchName, overtimeHours, regularHours, totalHours, scheduledStart, scheduledEnd, actualIn, actualOut, dateStr }) {
  const gmailConfig = getAuthoritativeGmailConfig(state);
  if (!gmailConfig || !gmailConfig.enabled) return { success: false, reason: 'خدمة البريد غير مفعلة' };

  const targetRecipients = resolveAdminRecipients(gmailConfig);
  if (targetRecipients.length === 0) return { success: false, reason: 'لم يتم تحديد بريد الإدارة' };

  const empName = emp?.name || 'موظف';
  const resolvedBranch = branchName || emp?.branchName || 'الفرع الرئيسي';
  const systemUrl = getSystemAppUrl(state);

  const content = `
    <p>تم رصد عمل <strong>ساعات إضافية</strong> للموظف <strong>${empName}</strong> فوق ساعات العمل المقررة في الجدول الشهري وبانتظار اعتمادكم:</p>
    
    <div style="background: #f0fdf4; border: 1px solid #bbf7d0; border-radius: 12px; padding: 16px; margin: 16px 0;">
      <h3 style="margin: 0 0 10px; color: #166534; font-size: 16px;">⏱️ تفاصيل الساعات الإضافية:</h3>
      <table style="width: 100%; border-collapse: collapse; font-size: 13.5px;">
        <tr><td style="padding: 6px 0; font-weight: bold; width: 140px;">👤 الموظف:</td><td>${empName} (كود: ${emp?.code || '—'})</td></tr>
        <tr><td style="padding: 6px 0; font-weight: bold;">🏢 الفرع:</td><td>${resolvedBranch}</td></tr>
        <tr><td style="padding: 6px 0; font-weight: bold;">📅 التاريخ:</td><td>${dateStr || getRealTodayStr()}</td></tr>
        <tr><td style="padding: 6px 0; font-weight: bold;">🕒 الوردية المجدولة:</td><td>من ${scheduledStart} إلى ${scheduledEnd} (${regularHours} س)</td></tr>
        <tr><td style="padding: 6px 0; font-weight: bold;">📸 البصمة الفعلية:</td><td>من ${actualIn} إلى ${actualOut} (إجمالي: ${totalHours} س)</td></tr>
        <tr><td style="padding: 6px 0; font-weight: bold;">⭐ الساعات الإضافية:</td><td><strong style="color: #15803d; font-size: 15px;">+${overtimeHours} ساعة إضافية</strong></td></tr>
      </table>
    </div>

    <p style="text-align: center; margin-top: 20px;">
      <a href="${systemUrl}/?tab=dashboard" style="display: inline-block; background: #0d9488; color: #ffffff; text-decoration: none; padding: 10px 20px; border-radius: 8px; font-weight: bold;">
        🔗 اعتماد الساعات الإضافية أو رفضها
      </a>
    </p>
  `;

  const html = buildEmailTemplate({
    title: `⏱️ طلب اعتماد ساعات إضافية: ${empName}`,
    subtitle: `ساعات عمل إضافية فوق ساعات الجدول الشهري — ${resolvedBranch}`,
    badgeText: `+${overtimeHours} ساعة إضافية`,
    badgeColor: '#16a34a',
    bodyContent: content,
    footerText: 'في حال الموافقة تُحتسب الساعات في الراتب، وفي حال الرفض تُستبعد'
  });

  return sendGmailEmail({
    gmailConfig,
    recipientEmail: targetRecipients,
    subject: `⏱️ طلب اعتماد ساعات إضافية (+${overtimeHours} س): ${empName} — فرع ${resolvedBranch}`,
    htmlContent: html
  });
}

/**
 * 13. إرسال بريد طلب اعتماد حضور بالصورة بعد تعذر البصمة الحيوية 3 مرات
 */
export async function sendBiometricAttendanceEmail({
  gmailConfig,
  empName,
  empCode,
  branchName,
  actionType,
  timeStr,
  dateStr,
  drivePhotoUrl,
  photoUrl,
  targetEmail: customTargetEmail
}) {
  const cfg = gmailConfig || getAuthoritativeGmailConfig();
  if (!cfg || !cfg.enabled) return { success: false, error: 'خدمة البريد غير مفعلة' };

  const targetRecipients = customTargetEmail ? [customTargetEmail] : resolveAdminRecipients(cfg);
  if (targetRecipients.length === 0) return { success: false, error: 'لم يتم تحديد بريد المستلم' };

  const systemUrl = getSystemAppUrl(cfg);

  const actionMap = {
    shift_start: { label: 'تسجيل دخول (بداية الوردية)', badge: '🟢 بصمة دخول', color: '#059669' },
    shift_end: { label: 'تسجيل خروج (نهاية الوردية)', badge: '🔴 بصمة خروج', color: '#dc2626' },
    break_start: { label: 'بدء استراحة (بريك)', badge: '☕ بدء بريك', color: '#d97706' },
    break_end: { label: 'انتهاء استراحة (بريك)', badge: '⏱️ انتهاء بريك', color: '#2563eb' }
  };
  const actInfo = actionMap[actionType] || { label: actionType || 'تسجيل حضور', badge: '📸 بصمة بالصورة', color: '#0284c7' };

  const content = `
    <div style="background: #f0fdf4; border: 1px solid #bbf7d0; border-radius: 8px; padding: 14px; margin-bottom: 16px;">
      <h3 style="color: #166534; margin: 0 0 8px 0; font-size: 16px;">📸 طلب اعتماد حضور بالصورة الحية (${actInfo.label})</h3>
      <p style="margin: 0; color: #166534; font-size: 14px; line-height: 1.6;">
        تعذر مطابقة البصمة الحيوية للموظف <strong>${empName}</strong> لـ 3 مرات متتالية في كشك الفرع. تم التقاط صورة حية للموظف في تمام <strong>${timeStr}</strong> وإرسال طلب الاعتماد للمدير والإدارة العليا.
      </p>
    </div>

    <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 14px;">
      <table style="width: 100%; border-collapse: collapse; font-size: 14px;">
        <tr><td style="padding: 6px 0; font-weight: bold; width: 140px;">👤 الموظف:</td><td>${empName} (كود: ${empCode || '—'})</td></tr>
        <tr><td style="padding: 6px 0; font-weight: bold;">📍 الفرع:</td><td>${branchName || 'الفرع الرئيسي'}</td></tr>
        <tr><td style="padding: 6px 0; font-weight: bold;">⚡ نوع البصمة المطلوب:</td><td><strong style="color: ${actInfo.color};">${actInfo.badge} — ${actInfo.label}</strong></td></tr>
        <tr><td style="padding: 6px 0; font-weight: bold;">🕒 وقت وتاريخ التوثيق:</td><td>${timeStr} بتاريخ ${dateStr}</td></tr>
        ${drivePhotoUrl ? `
        <tr><td style="padding: 6px 0; font-weight: bold;">☁️ صورة Google Drive:</td><td><a href="${drivePhotoUrl}" target="_blank" style="color: #0284c7; font-weight: bold;">فتح ومعاينة الصورة في الدرايف ↗</a></td></tr>
        ` : ''}
      </table>
    </div>

    <div style="background: #fffbeb; border: 1px solid #fde68a; border-radius: 8px; padding: 12px; margin-top: 14px; color: #92400e; font-size: 13px;">
      ⚠️ <strong>ضابط اللائحة والاعتماد:</strong> لا تُعتمد الوردية في السجلات الرسمية إلا بعد موافقة الإدارة العليا. وعند الموافقة، سيتم بدء/إنهاء الوردية أو البريك في نفس وقت إرسال الطلب (<strong>${timeStr}</strong>).
    </div>

    <p style="text-align: center; margin-top: 20px;">
      <a href="${systemUrl}/?tab=approvals" style="display: inline-block; background: #059669; color: #ffffff; text-decoration: none; padding: 10px 22px; border-radius: 8px; font-weight: bold;">
        🔗 فتح مركز موافقات الإدارة العليا
      </a>
    </p>
  `;

  const html = buildEmailTemplate({
    title: `📸 طلب اعتماد [${actInfo.badge}]: ${empName}`,
    subtitle: `إشعار بالتقاط صورة عند تعذر البصمة الحيوية 3 مرات في الكشك`,
    badgeText: actInfo.badge,
    badgeColor: actInfo.color,
    bodyContent: content,
    footerText: `وقت المحاولة المحفوظ بالنظام: ${timeStr} · التاريخ: ${dateStr}`
  });

  return sendGmailEmail({
    gmailConfig: cfg,
    recipientEmail: targetRecipients,
    subject: `📸 طلب اعتماد [${actInfo.badge}]: ${empName} (كود: ${empCode || '—'}) — ${timeStr}`,
    htmlContent: html
  });
}

/**
 * 14. إرسال بريد طلب اعتماد تسجيل بصمة جديدة ذاتياً من صفحة الموظف
 */
export async function sendBiometricRegistrationRequestEmail({
  gmailConfig,
  empName,
  empCode,
  branchName,
  biometricType = 'face',
  dateStr,
  drivePhotoUrl,
  targetEmail: customTargetEmail
}) {
  const cfg = gmailConfig || getAuthoritativeGmailConfig();
  if (!cfg || !cfg.enabled) return { success: false, error: 'خدمة البريد غير مفعلة' };

  const targetRecipients = customTargetEmail ? [customTargetEmail] : resolveAdminRecipients(cfg);
  if (targetRecipients.length === 0) return { success: false, error: 'بريد الإدارة غير محدد' };

  const systemUrl = getSystemAppUrl(cfg);
  const bioLabel = biometricType === 'hand' ? 'بصمة اليد الذكية' : 'بصمة الوجه الذكية';

  const content = `
    <div style="background: #eff6ff; border: 1px solid #bfdbfe; border-radius: 8px; padding: 14px; margin-bottom: 16px;">
      <h3 style="color: #1e40af; margin: 0 0 8px 0; font-size: 16px;">📸 تسجيل بصمة موظف جديدة (بانتظار الاعتماد)</h3>
      <p style="margin: 0; color: #1e3a8a; font-size: 14px; line-height: 1.6;">
        قام الموظف <strong>${empName}</strong> بالتقاط وتسجيل <strong>${bioLabel}</strong> ذاتياً من صفحته الشخصية، وتنتظر البصمة اعتماد وتفعيل الإدارة العليا.
      </p>
    </div>

    <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 14px;">
      <table style="width: 100%; border-collapse: collapse; font-size: 14px;">
        <tr><td style="padding: 6px 0; font-weight: bold; width: 140px;">👤 الموظف:</td><td>${empName} (كود: ${empCode || '—'})</td></tr>
        <tr><td style="padding: 6px 0; font-weight: bold;">📍 الفرع:</td><td>${branchName || 'الفرع الرئيسي'}</td></tr>
        <tr><td style="padding: 6px 0; font-weight: bold;">🧬 نوع البصمة:</td><td><strong style="color: #0d9488;">${bioLabel} (متعددة الزوايا)</strong></td></tr>
        <tr><td style="padding: 6px 0; font-weight: bold;">📅 تاريخ الإرسال:</td><td>${dateStr || new Date().toISOString().slice(0, 10)}</td></tr>
        ${drivePhotoUrl ? `<tr><td style="padding: 6px 0; font-weight: bold;">📁 صورة التسجيل بدرايف:</td><td><a href="${drivePhotoUrl}" target="_blank" style="color: #0284c7; font-weight: bold;">🔗 فتح صورة البصمة في Google Drive</a></td></tr>` : ''}
      </table>
    </div>

    <p style="text-align: center; margin-top: 20px;">
      <a href="${systemUrl}/?tab=approvals" style="display: inline-block; background: #0d9488; color: #ffffff; text-decoration: none; padding: 10px 22px; border-radius: 8px; font-weight: bold;">
        🔗 الدخول لمراجعة واعتماد البصمة في مركز الموافقات
      </a>
    </p>
  `;

  const html = buildEmailTemplate({
    title: `📸 تسجيل بصمة جديدة: ${empName}`,
    subtitle: `بانتظار موافقة الإدارة العليا لتفعيل البصمة في الكشك — فرع ${branchName || 'العام'}`,
    badgeText: 'تسجيل بصمة جديدة',
    badgeColor: '#0d9488',
    bodyContent: content,
    footerText: 'يتم تفعيل البصمة وحفظها في قاعدة البيانات فور موافقة الإدارة العليا'
  });

  return sendGmailEmail({
    gmailConfig: cfg,
    recipientEmail: targetRecipients,
    subject: `📸 طلب اعتماد بصمة جديدة: ${empName} (كود: ${empCode || '—'}) — فرع ${branchName || 'العام'}`,
    htmlContent: html
  });
}

/**
 * 15. إرسال بريد طلب إعادة تسجيل البصمة ومسح البصمة القديمة
 */
export async function sendBiometricResetRequestEmail({
  gmailConfig,
  empName,
  empCode,
  branchName,
  reason,
  dateStr,
  targetEmail: customTargetEmail
}) {
  const cfg = gmailConfig || getAuthoritativeGmailConfig();
  if (!cfg || !cfg.enabled) return { success: false, error: 'خدمة البريد غير مفعلة' };

  const targetRecipients = customTargetEmail ? [customTargetEmail] : resolveAdminRecipients(cfg);
  if (targetRecipients.length === 0) return { success: false, error: 'بريد الإدارة غير محدد' };

  const systemUrl = getSystemAppUrl(cfg);

  const content = `
    <div style="background: #fffbeb; border: 1px solid #fde68a; border-radius: 8px; padding: 14px; margin-bottom: 16px;">
      <h3 style="color: #b45309; margin: 0 0 8px 0; font-size: 16px;">🔄 طلب إعادة تسجيل بصمة الموظف ومسح القديمة</h3>
      <p style="margin: 0; color: #92400e; font-size: 14px; line-height: 1.6;">
        تقدم الموظف <strong>${empName}</strong> بطلب للإدارة العليا للسماح له بإعادة تسجيل بصمته الإلكترونية ومسح بيانات بصمته الحالية.
      </p>
    </div>

    <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 14px;">
      <table style="width: 100%; border-collapse: collapse; font-size: 14px;">
        <tr><td style="padding: 6px 0; font-weight: bold; width: 140px;">👤 الموظف:</td><td>${empName} (كود: ${empCode || '—'})</td></tr>
        <tr><td style="padding: 6px 0; font-weight: bold;">📍 الفرع:</td><td>${branchName || 'الفرع الرئيسي'}</td></tr>
        <tr><td style="padding: 6px 0; font-weight: bold;">📝 سبب طلب الإعادة:</td><td><strong style="color: #b45309;">${reason || 'غير محدد'}</strong></td></tr>
        <tr><td style="padding: 6px 0; font-weight: bold;">📅 تاريخ الطلب:</td><td>${dateStr || new Date().toISOString().slice(0, 10)}</td></tr>
      </table>
    </div>

    <p style="text-align: center; margin-top: 20px;">
      <a href="${systemUrl}/?tab=approvals" style="display: inline-block; background: #d97706; color: #ffffff; text-decoration: none; padding: 10px 22px; border-radius: 8px; font-weight: bold;">
        🔗 فتح مركز الموافقات لاتخاذ القرار
      </a>
    </p>
  `;

  const html = buildEmailTemplate({
    title: `🔄 طلب إعادة تسجيل بصمة: ${empName}`,
    subtitle: `طلب مسح البصمة القديمة وإتاحة التسجيل لمرة واحدة — فرع ${branchName || 'العام'}`,
    badgeText: 'طلب إعادة تسجيل بصمة',
    badgeColor: '#d97706',
    bodyContent: content,
    footerText: 'عند موافقة الإدارة سيتم مسح البصمة القديمة آلياً وإشعار الموظف لإعادة التسجيل'
  });

  return sendGmailEmail({
    gmailConfig: cfg,
    recipientEmail: targetRecipients,
    subject: `🔄 طلب إعادة تسجيل بصمة: ${empName} (كود: ${empCode || '—'}) — فرع ${branchName || 'العام'}`,
    htmlContent: html
  });
}



