import { isManagementJob, isBranchWithoutManager, getJobsList, shouldRouteDirectToAdmin, isDualApprovalRequest, isEmployeeBranchManager, isUpperManagementEmp } from './jobsHelper.js';
import { getActivePayrollMonth, reconcileCycleTerminatedBranches } from './periodEngine.js';
export { getRealDate, getRealTodayStr, getRealNowTimeStr } from './timeEngine.js';
import { getRealDate, getRealTodayStr } from './timeEngine.js';

export const AR_MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
export const AR_WEEKDAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];

export function arabicMonthLabel(monthStr) {
  if (!monthStr) return '';
  const [y, m] = monthStr.split('-');
  const idx = parseInt(m, 10) - 1;
  return `${AR_MONTHS[idx]} ${y} (الشهر ${m})`;
}

export function arabicWeekday(dateInput) {
  if (!dateInput) return '';
  let d;
  if (dateInput instanceof Date) {
    d = dateInput;
  } else if (typeof dateInput === 'string') {
    const cleanStr = dateInput.trim().split('T')[0];
    d = new Date(cleanStr + 'T00:00:00');
  } else {
    d = new Date(dateInput);
  }
  if (isNaN(d.getTime())) return '';
  return AR_WEEKDAYS[d.getDay()] || '';
}
export const getArabicWeekday = arabicWeekday;

export function todayStr() {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

export function nowTimeStr() {
  const d = new Date();
  return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0') + ':' + String(d.getSeconds()).padStart(2, '0');
}

/**
 * دالة استخراج دورة الشهر المالية النشطة تلقائياً وفقاً لتاريخ ووقت تقفيل الرواتب
 */
export function getActivePayrollCycleMonth(orgSettings, refDate = getRealDate()) {
  return getActivePayrollMonth(orgSettings, refDate);
}

export function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

export function parseArabicFloat(val) {
  if (val === undefined || val === null || val === '') return 0;
  const str = String(val)
    .replace(/[٠١٢٣٤٥٦٧٨٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d))
    .replace(/[۰۱۲۳۴۵۶۷۸۹]/g, (d) => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d))
    .replace(/,/g, '.');
  return parseFloat(str) || 0;
}

/**
 * دالة قياسية لمعالجة وتحديد رصيد الإجازات السنوية للموظف.
 * تدعم الأرقام الصفرية (0)، والكسور العشرية (مثل 15.5)، والأرقام العربية والإنجليزية.
 * لا تعود للقيمة الافتراضية 21 إلا إذا كانت القيمة غير معرفة أو نصاً فارغاً تماماً.
 */
export function parseAnnualLeaveBalance(val, fallback = 21) {
  if (val === undefined || val === null || String(val).trim() === '') {
    return fallback;
  }
  const str = String(val)
    .replace(/[٠١٢٣٤٥٦٧٨٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d))
    .replace(/[۰۱۲۳۴۵۶۷۸۹]/g, (d) => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d))
    .replace(/,/g, '.')
    .trim();
  const num = parseFloat(str);
  return !isNaN(num) ? Math.max(0, num) : fallback;
}


export function normalizeDigits(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/[٠١٢٣٤٥٦٧٨٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d))
    .replace(/[۰۱۲۳۴۵۶۷۸۹]/g, (d) => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d))
    .trim();
}

export function fmt(n) {
  const num = parseArabicFloat(n);
  return (Math.round(num * 100) / 100).toFixed(2);
}

/**
 * الحصول على اسم العرض للموظف في شاشات وجداول النظام
 * إذا تم إدخال "اسم الشهرة" (nickname) يتم عرضه، وإلا يتم عرض الاسم الكامل (name)
 */
export function getEmpDisplayName(emp) {
  if (!emp) return '';
  if (typeof emp === 'string') return emp;
  const nickname = emp.nickname?.trim();
  if (nickname) return nickname;
  return emp.name?.trim() || emp.fullName?.trim() || '—';
}

/**
 * الحصول على الاسم الرسمي الكامل للموظف (لمسير الرواتب ومفردات المرتب الرسمية)
 */
export function getEmpOfficialName(emp) {
  if (!emp) return '';
  if (typeof emp === 'string') return emp;
  return emp.name?.trim() || emp.fullName?.trim() || emp.nickname?.trim() || '—';
}

/**
 * استخراج رقم واتساب الموظف المناسب لإرسال رسائل الواتساب
 * الأولوية:
 *   1. أول رقم من نوع 'whatsapp' في مصفوفة phones
 *   2. أول رقم صالح (≥ 10 أرقام) في مصفوفة phones
 *   3. الحقل التقليدي emp.phone
 * يُرجع الرقم بالأرقام فقط (بدون مسافات أو رموز)
 */
export function getEmpWhatsAppPhone(emp) {
  if (!emp) return '';

  const normalize = (num) => String(num || '').replace(/\D/g, '').trim();

  // 1. البحث في مصفوفة phones عن رقم مخصص للواتساب
  if (Array.isArray(emp.phones) && emp.phones.length > 0) {
    // أولاً: رقم من نوع whatsapp
    const waPhone = emp.phones.find(p => {
      const type = (typeof p === 'object' ? p?.type : '') || '';
      const num = normalize(typeof p === 'string' ? p : p?.number);
      return type === 'whatsapp' && num.length >= 10;
    });
    if (waPhone) {
      return normalize(typeof waPhone === 'string' ? waPhone : waPhone?.number);
    }

    // ثانياً: أول رقم صالح في القائمة (محمول أو أي نوع آخر)
    const firstValid = emp.phones.find(p => {
      const num = normalize(typeof p === 'string' ? p : p?.number);
      return num.length >= 10;
    });
    if (firstValid) {
      return normalize(typeof firstValid === 'string' ? firstValid : firstValid?.number);
    }
  }

  // 3. الحقل التقليدي phone
  return normalize(emp.phone);
}

export function toSafeArray(val) {
  if (Array.isArray(val)) {
    return val.filter((item) => item !== null && item !== undefined);
  }
  if (val && typeof val === 'object') {
    return Object.values(val).filter((item) => item !== null && item !== undefined);
  }
  return [];
}

/**
 * فحص وتوحيد ودمج الموظفين المكررين لمنع التكرار وحماية المعرفات والسجلات التابعة
 */
export function deduplicateAndConsolidateEmployees(rawEmployees = [], stateObj = {}) {
  const groups = new Map();
  const idRemap = new Map();

  const safeList = toSafeArray(rawEmployees).filter((e) => e && typeof e === 'object' && (e.id || e.code));

  for (const emp of safeList) {
    const cleanCode = emp.code ? String(emp.code).trim().toLowerCase() : null;
    const cleanNid = emp.nationalId ? String(emp.nationalId).replace(/\D/g, '') : null;
    const cleanRec = emp.recruitmentApplicationId ? String(emp.recruitmentApplicationId) : null;
    const empId = emp.id ? String(emp.id) : null;

    let groupKey = null;
    if (cleanCode) groupKey = `code:${cleanCode}`;
    else if (cleanNid) groupKey = `nid:${cleanNid}`;
    else if (cleanRec) groupKey = `rec:${cleanRec}`;
    else if (empId) groupKey = `id:${empId}`;
    else groupKey = `rand:${Math.random()}`;

    let matchedKey = null;
    for (const [key, empsInGroup] of groups.entries()) {
      const match = empsInGroup.some((e) => {
        if (empId && e.id && String(e.id) === empId) return true;
        if (cleanCode && e.code && String(e.code).trim().toLowerCase() === cleanCode) return true;
        if (cleanNid && e.nationalId && String(e.nationalId).replace(/\D/g, '') === cleanNid) return true;
        if (cleanRec && e.recruitmentApplicationId && String(e.recruitmentApplicationId) === cleanRec) return true;
        return false;
      });
      if (match) {
        matchedKey = key;
        break;
      }
    }

    const targetKey = matchedKey || groupKey;
    if (!groups.has(targetKey)) {
      groups.set(targetKey, []);
    }
    groups.get(targetKey).push(emp);
  }

  // المعرفات المسجلة بالفعل في الشفتات والطلبات للحفاظ عليها كمعرف أساسي
  const referencedIds = new Set();
  toSafeArray(stateObj.shifts).forEach(s => s?.employeeId && referencedIds.add(String(s.employeeId)));
  toSafeArray(stateObj.requests).forEach(r => r?.employeeId && referencedIds.add(String(r.employeeId)));
  if (stateObj.activeShifts && typeof stateObj.activeShifts === 'object' && !Array.isArray(stateObj.activeShifts)) {
    Object.keys(stateObj.activeShifts).forEach(id => referencedIds.add(String(id)));
  }

  const result = [];
  const getEmpTime = (e) => {
    const t = e.updatedAt || e.updated_at || e.createdAt || e.created_at;
    if (!t) return 0;
    const ms = new Date(t).getTime();
    return isNaN(ms) ? 0 : ms;
  };

  for (const [key, group] of groups.entries()) {
    if (group.length === 1) {
      result.push(group[0]);
      continue;
    }

    // فرز حسب الأحدث تعديلاً
    group.sort((a, b) => getEmpTime(b) - getEmpTime(a));
    const latestEmp = group[0];

    // تحديد المعرف الأساسي: الأفضلية للمعرف المرتبط بشفتات أو طلبات مسبقاً
    let canonicalId = group.find(e => e.id && referencedIds.has(String(e.id)))?.id;
    if (!canonicalId) {
      const byCreation = [...group].sort((a, b) => {
        const ta = a.createdAt ? new Date(a.createdAt).getTime() : 0;
        const tb = b.createdAt ? new Date(b.createdAt).getTime() : 0;
        return ta - tb;
      });
      canonicalId = byCreation[0]?.id || latestEmp.id;
    }

    // دمج السجل بذكاء: الأولوية المطلقة لآخر نسخة قام المستخدم بتعديلها أو حفظها
    const mergedEmp = {
      ...latestEmp,
      id: canonicalId,
      updatedAt: latestEmp.updatedAt || (Math.max(...group.map(getEmpTime), 0) > 0 ? new Date(Math.max(...group.map(getEmpTime))).toISOString() : new Date().toISOString())
    };

    // حماية البصمات الحيوية من الفقدان العرضي ما لم يتم طلب تصفيرها صراحة
    const faceReset = mergedEmp.biometricFaceResetAt || mergedEmp.biometricResetAt;
    const withFace = group.find(e => e.has_face_descriptor && e.face_descriptor);
    if (withFace && !mergedEmp.face_descriptor && !faceReset) {
      mergedEmp.has_face_descriptor = true;
      mergedEmp.face_descriptor = withFace.face_descriptor;
    }
    const handReset = mergedEmp.biometricHandResetAt || mergedEmp.biometricResetAt;
    const withHand = group.find(e => e.has_hand_descriptor && e.hand_descriptor);
    if (withHand && !mergedEmp.hand_descriptor && !handReset) {
      mergedEmp.has_hand_descriptor = true;
      mergedEmp.hand_descriptor = withHand.hand_descriptor;
    }

    // تسجيل إعادة توجيه المعرفات المكررة للمعرف الأساسي
    for (const e of group) {
      if (e.id && String(e.id) !== String(canonicalId)) {
        idRemap.set(String(e.id), String(canonicalId));
      }
    }

    result.push(mergedEmp);
  }

  return { deduplicatedEmployees: result, idRemap };
}

export function normalizeState(parsed) {
  if (!parsed || typeof parsed !== 'object') {
    return parsed;
  }

  // ── دمج وتوحيد الموظفين المكررين تلقائياً وحماية المعرفات ──
  const { deduplicatedEmployees, idRemap } = deduplicateAndConsolidateEmployees(parsed.employees, parsed);

  let rawEmployees = deduplicatedEmployees.filter((e) => e && typeof e === 'object' && (e.id || e.code));
  let employees = rawEmployees.map((e) => ({
    ...e,
    id: e.id || e.code || uid(),
    nickname: e.nickname || '',
    phone: e.phone || '',
    username: e.username || e.code || '',
    annualLeaveBalance: parseAnnualLeaveBalance(e.annualLeaveBalance, 21)
  }));

  // Ensure existing employees have devices array and normalized permissions
  const empPermOverrides = parsed.orgSettings?.empPermissions || {};
  employees = employees.map(emp => {
    if (!emp) return emp;
    const customPerms = empPermOverrides[String(emp.id)] || empPermOverrides[String(emp.code)] || emp.permissions;
    let normalizedPerms = undefined;
    if (customPerms && typeof customPerms === 'object') {
      normalizedPerms = { ...customPerms };
      Object.entries(customPerms).forEach(([k, v]) => {
        let action = k;
        if (k.startsWith('can')) action = k.slice(3);
        else if (k.startsWith('allow')) action = k.slice(5);
        normalizedPerms['can' + action] = Boolean(v);
        normalizedPerms['allow' + action] = Boolean(v);
      });
    }
    return {
      ...emp,
      permissions: normalizedPerms || emp.permissions,
      devices: toSafeArray(emp.devices)
    };
  });

  // ── 1. تصفية الموظفين المحذوفين وفق شواهد القبور (_deletedIds) مع حصانة الموظفين النشطين الصريحين ──
  const rawDeletedIds = toSafeArray(parsed._deletedIds || []);
  const deletedSet = new Set(rawDeletedIds.map((d) => String(d).trim().toLowerCase()));

  // فك الحظر عن أي موظف نشط موجود صراحة في مصفوفة الموظفين الحالية لمنع حذفه بشواهد قبور قديمة
  for (const emp of employees) {
    if (emp && emp.is_active !== false && emp.status !== 'تم الاستقالة' && emp.status !== 'resigned') {
      if (emp.id) {
        const idLower = String(emp.id).trim().toLowerCase();
        deletedSet.delete(idLower);
        deletedSet.delete(`emp_${idLower}`);
        deletedSet.delete(`emp_del_${idLower}`);
      }
      if (emp.code) {
        const codeLower = String(emp.code).trim().toLowerCase();
        deletedSet.delete(codeLower);
        deletedSet.delete(`emp_${codeLower}`);
        deletedSet.delete(`emp_code_${codeLower}`);
        deletedSet.delete(`code_${codeLower}`);
      }
      if (emp.username) {
        const userLower = String(emp.username).trim().toLowerCase();
        deletedSet.delete(userLower);
        deletedSet.delete(`emp_${userLower}`);
        deletedSet.delete(`emp_user_${userLower}`);
        deletedSet.delete(`user_${userLower}`);
      }
      if (emp.nationalId) {
        const nid = String(emp.nationalId).replace(/\D/g, '');
        if (nid) {
          deletedSet.delete(`emp_nid_${nid}`);
          deletedSet.delete(`nid_${nid}`);
        }
      }
    }
  }

  if (deletedSet.size > 0) {
    employees = employees.filter((emp) => {
      if (!emp) return false;
      const idStr = String(emp.id || '').trim().toLowerCase();
      const codeStr = String(emp.code || '').trim().toLowerCase();
      const userStr = String(emp.username || '').trim().toLowerCase();
      const nidStr = String(emp.nationalId || '').replace(/\D/g, '');

      if (idStr) {
        if ((idStr.startsWith('emp_') || /[a-z_-]/i.test(idStr)) && (deletedSet.has(idStr) || deletedSet.has(`emp_${idStr}`))) return false;
        if (deletedSet.has(`emp_${idStr}`) || deletedSet.has(`emp_del_${idStr}`)) return false;
      }
      if (codeStr && (deletedSet.has(`emp_${codeStr}`) || deletedSet.has(`emp_code_${codeStr}`))) return false;
      if (userStr && (deletedSet.has(`emp_${userStr}`) || deletedSet.has(`user_${userStr}`))) return false;
      if (nidStr && (deletedSet.has(`emp_nid_${nidStr}`) || deletedSet.has(`nid_${nidStr}`))) return false;
      return true;
    });
  }

  // ── 2. تطهير معرفات الفروع المحذوفة وتسكين موظفيها على المركز الرئيسي تلقائياً ──
  const validBranchIds = new Set(toSafeArray(parsed.branches || []).map((b) => String(b.id)));
  employees = employees.map((emp) => {
    if (!emp) return emp;
    const bId = emp.branchId ? String(emp.branchId) : '';
    const isBranchValid = bId && validBranchIds.has(bId);
    return {
      ...emp,
      branchId: isBranchValid ? bId : ''
    };
  });

  // ── 3. الترحيل التلقائي الذاتي للفروع المنتهية عند انقضاء دورتها الشهرية (Auto-Rollover) ──
  try {
    const { updatedEmployees: rolledOverEmployees } = reconcileCycleTerminatedBranches(employees, parsed.orgSettings || {});
    employees = rolledOverEmployees;
  } catch (err) {
    console.warn('reconcileCycleTerminatedBranches in normalizeState:', err);
  }

  const remapEmpId = (id) => {
    if (!id || !idRemap || idRemap.size === 0) return id;
    const str = String(id);
    return idRemap.has(str) ? idRemap.get(str) : id;
  };

  const savedStartDay = (() => {
    try {
      const v = localStorage.getItem('payroll_payout_start_day');
      if (v !== null && v !== '') return parseInt(v, 10);
    } catch {}
    return null;
  })();

  const savedEndDay = (() => {
    try {
      const v = localStorage.getItem('payroll_payout_end_day');
      if (v !== null && v !== '') return parseInt(v, 10);
    } catch {}
    return null;
  })();

  const savedPeriodType = (() => {
    try {
      const v = localStorage.getItem('payroll_period_type');
      if (v) return v;
    } catch {}
    return null;
  })();

  const savedCustomFrom = (() => {
    try {
      const v = localStorage.getItem('payroll_custom_from');
      if (v) return v;
    } catch {}
    return null;
  })();

  const savedCustomTo = (() => {
    try {
      const v = localStorage.getItem('payroll_custom_to');
      if (v) return v;
    } catch {}
    return null;
  })();

  const savedOwnerLocks = (() => {
    try {
      const v = localStorage.getItem('pharmacy-owner-locks');
      if (v) return JSON.parse(v);
    } catch {}
    return null;
  })();

  const effectiveOwnerLocks = {
    ...(savedOwnerLocks || {}),
    ...(parsed.orgSettings?.ownerModificationLocks || {})
  };

  const effectiveStartDay = (parsed.orgSettings?.payrollPayoutStartDay !== undefined)
    ? parseInt(parsed.orgSettings.payrollPayoutStartDay, 10)
    : (savedStartDay !== null && savedStartDay !== undefined ? savedStartDay : 21);

  let rawEndDay = (parsed.orgSettings?.payrollPayoutEndDay !== undefined)
    ? parseInt(parsed.orgSettings.payrollPayoutEndDay, 10)
    : (parsed.orgSettings?.payrollPayoutDay !== undefined
        ? parseInt(parsed.orgSettings.payrollPayoutDay, 10)
        : (savedEndDay !== null && savedEndDay !== undefined ? savedEndDay : 20));

  if (effectiveStartDay > 1 && (rawEndDay === effectiveStartDay || isNaN(rawEndDay))) {
    rawEndDay = effectiveStartDay - 1;
  }
  const effectiveEndDay = rawEndDay;

  const effectivePeriodType = savedPeriodType || parsed.orgSettings?.payrollPeriodType || 'cycle';
  const effectiveCustomFrom = (savedCustomFrom !== null && savedCustomFrom !== undefined) ? savedCustomFrom : (parsed.orgSettings?.payrollCustomFrom || '');
  const effectiveCustomTo = (savedCustomTo !== null && savedCustomTo !== undefined) ? savedCustomTo : (parsed.orgSettings?.payrollCustomTo || '');

  const savedGmailConfig = (() => {
    try {
      const v = localStorage.getItem('pharmacy_gmail_config');
      if (v) return JSON.parse(v);
    } catch {}
    return null;
  })();

  const rawParsedGmail = parsed.orgSettings?.gmailConfig || {};
  const effectiveGmailConfig = {
    ...(savedGmailConfig || {}),
    ...(rawParsedGmail || {}),
    enabled: rawParsedGmail.enabled !== undefined ? Boolean(rawParsedGmail.enabled) : (savedGmailConfig?.enabled ?? true),
    userEmail: rawParsedGmail.userEmail || savedGmailConfig?.userEmail || '',
    appPassword: rawParsedGmail.appPassword || savedGmailConfig?.appPassword || '',
    targetAdminEmail: rawParsedGmail.targetAdminEmail || savedGmailConfig?.targetAdminEmail || '',
    targetAdminEmails: (Array.isArray(rawParsedGmail.targetAdminEmails) && rawParsedGmail.targetAdminEmails.length > 0)
      ? rawParsedGmail.targetAdminEmails
      : (Array.isArray(savedGmailConfig?.targetAdminEmails) && savedGmailConfig.targetAdminEmails.length > 0)
      ? savedGmailConfig.targetAdminEmails
      : [],
    serviceUrl: rawParsedGmail.serviceUrl || savedGmailConfig?.serviceUrl || '',
    systemUrl: rawParsedGmail.systemUrl || savedGmailConfig?.systemUrl || '',
    dailyDigestTime: rawParsedGmail.dailyDigestTime !== undefined && rawParsedGmail.dailyDigestTime !== null && String(rawParsedGmail.dailyDigestTime).trim()
      ? String(rawParsedGmail.dailyDigestTime).trim()
      : (savedGmailConfig?.dailyDigestTime || ''),
    sendOnRequest: rawParsedGmail.sendOnRequest !== undefined ? Boolean(rawParsedGmail.sendOnRequest) : (savedGmailConfig?.sendOnRequest ?? true),
    sendOnDecision: rawParsedGmail.sendOnDecision !== undefined ? Boolean(rawParsedGmail.sendOnDecision) : (savedGmailConfig?.sendOnDecision ?? true),
    sendOnLateness: rawParsedGmail.sendOnLateness !== undefined ? Boolean(rawParsedGmail.sendOnLateness) : (savedGmailConfig?.sendOnLateness ?? true),
    sendOnPenalty: rawParsedGmail.sendOnPenalty !== undefined ? Boolean(rawParsedGmail.sendOnPenalty) : (savedGmailConfig?.sendOnPenalty ?? true),
    sendOnOvertime: rawParsedGmail.sendOnOvertime !== undefined ? Boolean(rawParsedGmail.sendOnOvertime) : (savedGmailConfig?.sendOnOvertime ?? true),
    sendOnBranchNoShow: rawParsedGmail.sendOnBranchNoShow !== undefined ? Boolean(rawParsedGmail.sendOnBranchNoShow) : (savedGmailConfig?.sendOnBranchNoShow ?? true),
    branchNoShowGraceMinutes: (savedGmailConfig?.branchNoShowGraceMinutes !== undefined && savedGmailConfig?.branchNoShowGraceMinutes !== '' && !isNaN(parseInt(savedGmailConfig.branchNoShowGraceMinutes, 10)))
      ? parseInt(savedGmailConfig.branchNoShowGraceMinutes, 10)
      : (rawParsedGmail.branchNoShowGraceMinutes !== undefined && rawParsedGmail.branchNoShowGraceMinutes !== '' && !isNaN(parseInt(rawParsedGmail.branchNoShowGraceMinutes, 10))
        ? parseInt(rawParsedGmail.branchNoShowGraceMinutes, 10)
        : (savedGmailConfig?.branchNoShowGraceMinutes !== undefined ? savedGmailConfig.branchNoShowGraceMinutes : '')),
    sendOnEarlyDepartureBeforeClosing: rawParsedGmail.sendOnEarlyDepartureBeforeClosing !== undefined ? Boolean(rawParsedGmail.sendOnEarlyDepartureBeforeClosing) : (savedGmailConfig?.sendOnEarlyDepartureBeforeClosing ?? true),
    earlyDepartureBeforeClosingGraceMinutes: (savedGmailConfig?.earlyDepartureBeforeClosingGraceMinutes !== undefined && savedGmailConfig?.earlyDepartureBeforeClosingGraceMinutes !== '' && !isNaN(parseInt(savedGmailConfig.earlyDepartureBeforeClosingGraceMinutes, 10)))
      ? parseInt(savedGmailConfig.earlyDepartureBeforeClosingGraceMinutes, 10)
      : (rawParsedGmail.earlyDepartureBeforeClosingGraceMinutes !== undefined && rawParsedGmail.earlyDepartureBeforeClosingGraceMinutes !== '' && !isNaN(parseInt(rawParsedGmail.earlyDepartureBeforeClosingGraceMinutes, 10))
        ? parseInt(rawParsedGmail.earlyDepartureBeforeClosingGraceMinutes, 10)
        : (savedGmailConfig?.earlyDepartureBeforeClosingGraceMinutes !== undefined ? savedGmailConfig.earlyDepartureBeforeClosingGraceMinutes : '')),
    sendDailyDigest: rawParsedGmail.sendDailyDigest !== undefined ? Boolean(rawParsedGmail.sendDailyDigest) : (savedGmailConfig?.sendDailyDigest ?? true)
  };

  const savedOwnerUser = (() => {
    try {
      if (typeof localStorage !== 'undefined') {
        return localStorage.getItem('pharmacy_owner_username') || '';
      }
    } catch {}
    return '';
  })();
  const savedOwnerPass = (() => {
    try {
      if (typeof localStorage !== 'undefined') {
        return localStorage.getItem('pharmacy_owner_password') || '';
      }
    } catch {}
    return '';
  })();

  const effectiveOwnerUser = 'saif';
  const effectiveOwnerPass = parsed.orgSettings?.ownerPassword || savedOwnerPass || '181013';
  const rawOrg = parsed.orgSettings?.orgName;
  const isCorruptedOrg = !rawOrg || rawOrg.includes('?') || rawOrg.includes('الموارد البشرية');
  const effectiveOrgName = isCorruptedOrg ? 'نظام إدارة الصيدليات' : rawOrg;

  const orgSettings = {
    orgName: 'نظام إدارة الصيدليات',
    logoUrl: '',
    waServerUrl: '',
    adminUsername: 'admin',
    adminPassword: '123',
    permissions: {},
    empPermissions: {},
    ...(parsed.orgSettings || {}),
    orgName: effectiveOrgName,
    ownerUsername: effectiveOwnerUser,
    ownerPassword: effectiveOwnerPass,
    gmailConfig: effectiveGmailConfig,
    ownerModificationLocks: effectiveOwnerLocks,
    payrollPeriodType: effectivePeriodType,
    rosterNotificationDay: parsed.orgSettings?.rosterNotificationDay !== undefined ? parseInt(parsed.orgSettings.rosterNotificationDay, 10) : 25,
    rosterNotificationAutoSend: parsed.orgSettings?.rosterNotificationAutoSend !== undefined ? Boolean(parsed.orgSettings.rosterNotificationAutoSend) : true,
    rosterNotificationMessage: (parsed.orgSettings?.rosterNotificationMessage && !parsed.orgSettings.rosterNotificationMessage.includes('تم اعتماد وإصدار الجدول الشهري'))
      ? parsed.orgSettings.rosterNotificationMessage
      : 'يرجى التكرم بالدخول على بوابة الموظف لإعداد وتحديد جدول شفتاتك ومناوبات العمل للشهر الجديد، وإرسال الجدول لمدير الفرع والإدارة للاعتماد.',
    rosterNotificationTarget: (parsed.orgSettings?.rosterNotificationTarget && parsed.orgSettings.rosterNotificationTarget === 'all')
      ? 'all'
      : 'unsubmitted',
    rosterNotificationLastSentMonth: parsed.orgSettings?.rosterNotificationLastSentMonth || '',
    rosterNotificationLastSentDate: parsed.orgSettings?.rosterNotificationLastSentDate || '',
    rosterNotificationLastSentCount: parsed.orgSettings?.rosterNotificationLastSentCount || 0,
    payrollPayoutStartDay: effectiveStartDay,
    payrollPayoutEndDay: effectiveEndDay,
    payrollPayoutDay: effectiveEndDay,
    payrollCustomFrom: effectiveCustomFrom,
    payrollCustomTo: effectiveCustomTo
  };

  try {
    if (typeof localStorage !== 'undefined') {
      const setIfChanged = (key, val) => {
        try {
          if (val === undefined || val === null) return;
          const str = String(val);
          if (localStorage.getItem(key) !== str) {
            localStorage.setItem(key, str);
          }
        } catch {}
      };

      if (Object.keys(effectiveOwnerLocks).length > 0) {
        const jsonLocks = JSON.stringify(effectiveOwnerLocks);
        setIfChanged('pharmacy-owner-locks', jsonLocks);
      }
      if (effectiveGmailConfig && (effectiveGmailConfig.userEmail || effectiveGmailConfig.targetAdminEmail || effectiveGmailConfig.dailyDigestTime)) {
        const jsonGmail = JSON.stringify(effectiveGmailConfig);
        setIfChanged('pharmacy_gmail_config', jsonGmail);
      }
      if (effectiveOwnerUser) {
        setIfChanged('pharmacy_owner_username', effectiveOwnerUser);
      }
      if (effectiveOwnerPass) {
        setIfChanged('pharmacy_owner_password', effectiveOwnerPass);
      }
      if (orgSettings.payrollPayoutStartDay !== undefined) {
        setIfChanged('payroll_payout_start_day', String(orgSettings.payrollPayoutStartDay));
      }
      if (orgSettings.payrollPayoutEndDay !== undefined) {
        setIfChanged('payroll_payout_end_day', String(orgSettings.payrollPayoutEndDay));
      }
      if (orgSettings.payrollPeriodType) {
        setIfChanged('payroll_period_type', orgSettings.payrollPeriodType);
      }
      if (orgSettings.payrollCustomFrom) {
        setIfChanged('payroll_custom_from', orgSettings.payrollCustomFrom);
      }
      if (orgSettings.payrollCustomTo) {
        setIfChanged('payroll_custom_to', orgSettings.payrollCustomTo);
      }
    }
  } catch {}

  let rawShifts = toSafeArray(parsed.shifts)
    .filter((s) => s && typeof s === 'object')
    .map((s) => ({
      ...s,
      employeeId: remapEmpId(s.employeeId || s.jobId || (employees[0] ? employees[0].id : ''))
    }));

  // 0. فك الحظر عن أي وردية معتمدة أو يدوية أو نشطة أو ذات ساعات حقيقية موجودة صراحة في shifts لمنع حظرها بشواهد قبور سابقة
  for (const s of rawShifts) {
    if (s && s.id) {
      const sIdLower = String(s.id).trim().toLowerCase();
      if (s.isManual || s.manualPunch || s.adminApproved || s.editedByAdmin || s.isLiveActive || (s.timeIn && s.timeOut && s.timeOut !== '—')) {
        deletedSet.delete(sIdLower);
        deletedSet.delete(`shift_${sIdLower}`);
        deletedSet.delete(`punch_${sIdLower}`);
        if (s.date && s.timeIn) {
          deletedSet.delete(`shift_${s.employeeId}_${s.date}_${s.timeIn}`);
          deletedSet.delete(`${s.employeeId}_${s.date}_${s.timeIn}`);
        }
      }
    }
  }

  // 1. فلترة الورديات المحذوفة وفق شواهد القبور (_deletedIds) مع حصانة الورديات المستعادة والمعتمدة يدوياً
  rawShifts = rawShifts.filter((s) => {
    if (!s) return false;
    if (s.isRestored || String(s.id || '').startsWith('shift_restored_')) return true;
    if (s.isManual || s.manualPunch || s.adminApproved || s.editedByAdmin) return true; // حصانة للورديات المعتمدة يدوياً
    const sId = String(s.id || '').trim().toLowerCase();
    if (deletedSet.has(sId) || deletedSet.has(`shift_${sId}`)) return false;
    return true;
  });

  // 2. معالجة وتصحيح بصمات الحضور المبكر قبل منتصف الليل (Overnight Early Arrival Shift Alignment):
  // إذا حضر الموظف بين 23:20 و 23:59 وامتدت الوردية لصباح الغد، وكان للموظف بالفعل وردية أخرى نهارية في نفس التاريخ
  // فإن هذه الوردية الليلية تنسب حتماً لتاريخ الغد (operationalDate = nextDate)
  rawShifts = rawShifts.map((s) => {
    if (!s || !s.date || !s.timeIn) return s;
    const tIn = String(s.timeIn).slice(0, 5);
    const [inH, inM] = tIn.split(':').map(Number);
    const tOut = String(s.timeOut || '').slice(0, 5);
    const [outH] = tOut.split(':').map(Number);
    // حضور بين 23:20 و 23:59 وانصراف صباحي في الغد (بين 06:00 و 14:00)
    const isLateNightArrivalCrossingMidnight = (inH === 23 && inM >= 20) && (outH >= 6 && outH <= 14);
    if (isLateNightArrivalCrossingMidnight) {
      // فحص هل يوجد بالفعل وردية أخرى للموظف في نفس التاريخ s.date؟
      const otherDayShift = rawShifts.find(os =>
        os && os.id !== s.id &&
        String(os.employeeId) === String(s.employeeId) &&
        os.date === s.date &&
        (String(os.timeIn).slice(0, 2) !== '23')
      );
      if (otherDayShift) {
        // ننسب هذه الوردية للغد
        const curDate = new Date(s.date);
        curDate.setDate(curDate.getDate() + 1);
        const y = curDate.getFullYear();
        const m = String(curDate.getMonth() + 1).padStart(2, '0');
        const d = String(curDate.getDate()).padStart(2, '0');
        const nextDateStr = `${y}-${m}-${d}`;
        return {
          ...s,
          date: nextDateStr,
          actualPunchDate: s.date,
          isEarlyOvernightIn: true,
          isOvernight: true
        };
      }
    }
    return s;
  });

  // 3. الاستشفاء الذاتي ومنع تكرار البصمات الذكي (Smart Shift Deduplication Guard):
  // 🛡️ دعم كامل واحترافي لتعدد الفروع والورديات المنفصلة للموظف في نفس اليوم (سواء في فروع مختلفة أو ورديات منفصلة في نفس الفرع).
  // يتم دمج السجلات وتنقيتها فقط إذا كانت لنفس الموظف، في نفس اليوم، وفي نفس الفرع، وبتوقيت متطابق أو متداخل مباشرة (مثل تسجيل بيومتري خام وتعديل يدوي للإدارة).
  const getBranchKey = (shift) => {
    if (!shift) return 'default';
    const bId = shift.branchId || shift.actualBranchId;
    if (bId) return String(bId).trim().toLowerCase();
    if (shift.branchName) return String(shift.branchName).trim().toLowerCase();
    return 'default';
  };

  const getShiftTimeInMins = (t) => {
    if (!t) return null;
    const [h, m] = String(t).slice(0, 5).split(':').map(Number);
    if (isNaN(h)) return null;
    return h * 60 + (m || 0);
  };

  // تجميع الورديات بدقة حسب الموظف + التاريخ + الفرع (فصل فروع الموظف تماماً في نفس اليوم)
  const shiftsByEmpDateBranch = new Map();
  rawShifts.forEach((s) => {
    if (!s || !s.employeeId || !s.date) return;
    const bKey = getBranchKey(s);
    const groupKey = `${s.employeeId}_${s.date}_${bKey}`;
    if (!shiftsByEmpDateBranch.has(groupKey)) {
      shiftsByEmpDateBranch.set(groupKey, []);
    }
    shiftsByEmpDateBranch.get(groupKey).push(s);
  });

  const validShiftIds = new Set();
  shiftsByEmpDateBranch.forEach((branchGroup) => {
    if (branchGroup.length === 1) {
      if (branchGroup[0].id) validShiftIds.add(String(branchGroup[0].id));
      return;
    }

    // داخل نفس الفرع في نفس اليوم: فحص هل هي ورديات منفصلة زمنياً (مثل وردية صباحية ووردية مسائية) أم نفس الوردية مسجلة مرتين
    const timeClusters = [];
    branchGroup.forEach((shift) => {
      const sInMins = getShiftTimeInMins(shift.timeIn);

      // البحث عن كلاستر مطابق أو متقارب في وقت الحضور (أقل من 20 دقيقة فارق حضور لنفس الوردية في نفس الفرع)
      let foundCluster = false;
      for (const cluster of timeClusters) {
        const rep = cluster[0];
        const repInMins = getShiftTimeInMins(rep.timeIn);

        const isTimeMatch = (sInMins !== null && repInMins !== null)
          ? Math.abs(sInMins - repInMins) <= 20
          : (!shift.timeIn || !rep.timeIn || shift.timeIn === rep.timeIn);

        if (isTimeMatch) {
          cluster.push(shift);
          foundCluster = true;
          break;
        }
      }

      if (!foundCluster) {
        timeClusters.push([shift]);
      }
    });

    // لكل كلاستر مكرر في نفس التوقيت في نفس الفرع: اختيار الوردية الأصح واليدوية المعتمدة
    timeClusters.forEach((cluster) => {
      if (cluster.length === 1) {
        if (cluster[0].id) validShiftIds.add(String(cluster[0].id));
        return;
      }

      const sortedCluster = [...cluster].sort((a, b) => {
        // أ. الوردية اليدوية / المعتمدة من الإدارة تفوز على البيومترية التلقائية
        const aManual = Boolean(a.isManual || a.manualPunch || a.adminApproved || a.editedByAdmin);
        const bManual = Boolean(b.isManual || b.manualPunch || b.adminApproved || b.editedByAdmin);
        if (aManual && !bManual) return -1;
        if (!aManual && bManual) return 1;

        // ب. الوردية ذات وقت الانصراف المكتمل والساعات الحقيقية تفوز
        const aHasOut = Boolean(a.timeOut && a.timeOut !== '—' && a.timeOut !== '' && a.timeOut !== 'غير مسجل' && a.timeOut !== 'قيد العمل الآن');
        const bHasOut = Boolean(b.timeOut && b.timeOut !== '—' && b.timeOut !== '' && b.timeOut !== 'غير مسجل' && b.timeOut !== 'قيد العمل الآن');
        if (aHasOut && !bHasOut) return -1;
        if (!aHasOut && bHasOut) return 1;

        const aHrs = parseFloat(a.actualWorkedHours || a.hours || 0);
        const bHrs = parseFloat(b.actualWorkedHours || b.hours || 0);
        if (aHrs > 0 && bHrs === 0) return -1;
        if (aHrs === 0 && bHrs > 0) return 1;

        // ج. تفضيل الساعات الأكبر المعقولة
        if (Math.abs(aHrs - bHrs) > 0.1) return bHrs - aHrs;

        // د. الأحدث تعديلاً أو إنشاءً
        const aTime = new Date(a.updatedAt || a.createdAt || 0).getTime();
        const bTime = new Date(b.updatedAt || b.createdAt || 0).getTime();
        return bTime - aTime;
      });

      const canonicalShift = sortedCluster[0];
      if (canonicalShift && canonicalShift.id) {
        validShiftIds.add(String(canonicalShift.id));
      }
      // حماية صارمة: لا نضيف السجلات البديلة إلى deletedSet حتى لا نحظرها كشواهد قبور في قاعدة البيانات
    });
  });

  const shifts = rawShifts.filter((s) => !s.id || validShiftIds.has(String(s.id)));

  const adjustments = toSafeArray(parsed.adjustments)
    .filter((a) => a && typeof a === 'object')
    .map((a) => ({
      ...a,
      employeeId: a.employeeId === 'all' ? 'all' : remapEmpId(a.employeeId || a.jobId || 'all')
    }));

  const branches = toSafeArray(parsed.branches).filter((b) => b && typeof b === 'object' && b.id);
  let requests = toSafeArray(parsed.requests)
    .filter((r) => r && typeof r === 'object')
    .map((r) => ({
      ...r,
      employeeId: remapEmpId(r.employeeId)
    }));
  const resignationRequests = toSafeArray(parsed.resignationRequests)
    .filter((r) => r && typeof r === 'object')
    .map((r) => ({
      ...r,
      employeeId: remapEmpId(r.employeeId)
    }));
  const leaveRequests = toSafeArray(parsed.leaveRequests)
    .filter((r) => r && typeof r === 'object')
    .map((r) => ({
      ...r,
      employeeId: remapEmpId(r.employeeId)
    }));
  const permissionRequests = toSafeArray(parsed.permissionRequests)
    .filter((r) => r && typeof r === 'object')
    .map((r) => ({
      ...r,
      employeeId: remapEmpId(r.employeeId)
    }));
  const shiftSwaps = toSafeArray(parsed.shiftSwaps)
    .filter((s) => s && typeof s === 'object')
    .map((s) => ({
      ...s,
      fromEmployeeId: remapEmpId(s.fromEmployeeId),
      toEmployeeId: remapEmpId(s.toEmployeeId)
    }));
  let loans = toSafeArray(parsed.loans)
    .filter((l) => l && typeof l === 'object')
    .map((l) => ({
      ...l,
      employeeId: remapEmpId(l.employeeId)
    }));
  const evaluations = toSafeArray(parsed.evaluations)
    .filter((e) => e && typeof e === 'object')
    .map((e) => ({
      ...e,
      employeeId: remapEmpId(e.employeeId)
    }));
  // ── Remove old automated cycle reminder spam, deleted notifications, and cleared notifications ──
  const notifClearedAtTime = parsed._notificationsClearedAt ? new Date(parsed._notificationsClearedAt).getTime() : 0;
  const notifications = toSafeArray(parsed.notifications).filter((n) => {
    if (!n) return false;
    const nIdStr = String(n.id || '').trim().toLowerCase();
    if (deletedSet.has(nIdStr)) return false;
    if (n.requestId && (deletedSet.has(String(n.requestId).trim().toLowerCase()) || deletedSet.has(`notif_${String(n.requestId).trim().toLowerCase()}`))) return false;
    if (notifClearedAtTime > 0) {
      const nTime = new Date(n.createdAt || n.timestamp || n.date || 0).getTime();
      if (!isNaN(nTime) && nTime <= notifClearedAtTime) return false;
    }
    const isOldAutoReminder = (
      n.title?.includes('تذكير دورة الرواتب') ||
      n.message?.includes('اقتربت/انتهت دورة العمل الحالية')
    ) && n.createdBy !== 'admin';
    return !isOldAutoReminder;
  });
  const employeeNotes = toSafeArray(parsed.employeeNotes)
    .filter((n) => n && typeof n === 'object')
    .map((n) => ({
      ...n,
      employeeId: remapEmpId(n.employeeId)
    }));
  const authorizedDevices = toSafeArray(parsed.authorizedDevices).filter((d) => d && typeof d === 'object');
  const logs = toSafeArray(parsed.logs).filter((l) => l && typeof l === 'object');
  const approvalRules = toSafeArray(parsed.approvalRules).filter((r) => r && typeof r === 'object');
  const rosters = toSafeArray(parsed.rosters)
    .filter((r) => r && typeof r === 'object')
    .map((r) => ({
      ...r,
      employeeId: remapEmpId(r.employeeId)
    }));
  const secondments = toSafeArray(parsed.secondments)
    .filter((s) => s && typeof s === 'object' && s.id && !deletedSet.has(String(s.id).trim().toLowerCase()) && s.status !== 'CANCELLED')
    .map((s) => ({
      ...s,
      employeeId: remapEmpId(s.employeeId),
      hourlyRate: parseFloat(s.hourlyRate) || 0,
      secondmentAllowance: parseFloat(s.secondmentAllowance) || 0,
      status: s.status || 'ACTIVE'
    }));
  let lateIncidents = toSafeArray(parsed.lateIncidents)
    .filter((i) => i && typeof i === 'object')
    .map((i) => ({
      ...i,
      employeeId: remapEmpId(i.employeeId)
    }));
  let cleanAdjustments = adjustments;

  // ── Auto-synchronize loans and credit medicine requests ──
  // If a loan exists in loans and is approved, paid, partial, or has payment deductions:
  // ensure the corresponding request in requests is also marked approved / paid and not pending!
  if (loans.length > 0) {
    requests = requests.map((r) => {
      if (!r) return r;
      const isLoanType = r.type === 'loan' || r.type === 'meds' || r.type === 'credit_medicine' || r.type === 'advance';
      if (!isLoanType) return r;

      const rIdStr = String(r.id || '');
      const rAmt = parseFloat(r.amount || r.totalAmount) || 0;
      const matchingLoan = loans.find((l) => {
        if (!l) return false;
        if (String(l.id) === rIdStr || String(l.requestId) === rIdStr || String(r.requestId) === String(l.id)) return true;
        if (String(l.employeeId) === String(r.employeeId)) {
          const lAmt = parseFloat(l.amount || l.totalAmount) || 0;
          if (rAmt > 0 && lAmt > 0 && Math.abs(rAmt - lAmt) < 0.01) {
            const rDate = String(r.date || r.createdAt || '').slice(0, 7);
            const lDate = String(l.date || l.createdAt || '').slice(0, 7);
            if (!rDate || !lDate || rDate === lDate) return true;
          }
        }
        return false;
      });

      if (matchingLoan) {
        const isApprovedOrPaid = matchingLoan.status === 'approved' ||
                                 matchingLoan.status === 'paid' ||
                                 matchingLoan.status === 'partial' ||
                                 matchingLoan.adminApproved === true ||
                                 (parseFloat(matchingLoan.paidAmount) > 0) ||
                                 (Array.isArray(matchingLoan.paymentsHistory) && matchingLoan.paymentsHistory.length > 0);

        if (isApprovedOrPaid) {
          const mPaid = Math.max(parseFloat(matchingLoan.paidAmount) || 0, parseFloat(r.paidAmount) || 0);
          const totalAmt = parseFloat(matchingLoan.amount || r.amount || rAmt) || 0;
          const status = mPaid >= totalAmt && totalAmt > 0 ? 'paid' : (mPaid > 0 ? 'partial' : (matchingLoan.status || 'approved'));
          const history = (Array.isArray(matchingLoan.paymentsHistory) && matchingLoan.paymentsHistory.length > 0)
            ? matchingLoan.paymentsHistory
            : (Array.isArray(r.paymentsHistory) ? r.paymentsHistory : []);

          return {
            ...r,
            status,
            adminApproved: true,
            paidAmount: mPaid,
            paymentsHistory: history,
            approvedAt: r.approvedAt || matchingLoan.approvedAt || matchingLoan.createdAt || r.createdAt || new Date().toISOString()
          };
        }
      }
      return r;
    });
  }

  // ── Auto-sanitize approved penalty objections ──
  const approvedObjections = requests.filter(
    (r) =>
      (r.type === 'penalty_objection' || r.type === 'objection') &&
      (r.status === 'approved' || r.adminApproved === true || r.objection?.status === 'approved')
  );

  if (approvedObjections.length > 0) {
    approvedObjections.forEach((objReq) => {
      const penId = objReq.penaltyId || String(objReq.id).replace(/^obj_(inc|adj|req)_/, '');
      const cleanPenId = String(penId).replace(/^req_/, '');

      requests = requests.map((r) => {
        const rIdStr = String(r.id);
        const isTarget =
          rIdStr === String(penId) ||
          rIdStr === `req_${cleanPenId}` ||
          rIdStr === cleanPenId ||
          r.penaltyId === penId ||
          r.penaltyId === cleanPenId ||
          (String(r.employeeId) === String(objReq.employeeId) && r.date === objReq.date && (r.subType === 'lateness' || r.type === 'penalty'));

        if (isTarget && r.id !== objReq.id) {
          return {
            ...r,
            status: 'cancelled',
            isCancelled: true,
            amount: 0,
            deductionMinutes: 0,
            cancellationReason: r.cancellationReason || 'تم قبول تظلم الموظف وإلغاء الجزاء التأديبي',
            objection: {
              ...(r.objection || {}),
              status: 'approved',
              resolvedAt: r.objection?.resolvedAt || objReq.approvedAt || new Date().toISOString()
            }
          };
        }
        return r;
      });

      lateIncidents = lateIncidents.map((inc) => {
        const incIdStr = String(inc.id);
        const isTarget =
          incIdStr === String(penId) ||
          incIdStr === cleanPenId ||
          incIdStr === `late_inc_${cleanPenId}` ||
          (String(inc.employeeId) === String(objReq.employeeId) && inc.date === objReq.date);

        if (isTarget) {
          return {
            ...inc,
            status: 'cancelled',
            isCancelled: true,
            actionType: 'grace',
            actionLabel: 'سماح (تم قبول التظلم وإلغاء الخصم)',
            deductionMinutes: 0,
            deductionHours: 0,
            penaltyAmount: 0,
            cancellationReason: inc.cancellationReason || 'تم قبول تظلم الموظف وإلغاء الجزاء التأديبي',
            objection: {
              ...(inc.objection || {}),
              status: 'approved',
              resolvedAt: inc.objection?.resolvedAt || objReq.approvedAt || new Date().toISOString()
            }
          };
        }
        return inc;
      });

      cleanAdjustments = cleanAdjustments.filter((a) => {
        const aIdStr = String(a.id);
        if (
          aIdStr === String(penId) ||
          aIdStr === cleanPenId ||
          aIdStr === `adj_${penId}` ||
          aIdStr === `adj_disc_${penId}` ||
          aIdStr === `adj_disc_${cleanPenId}` ||
          a.requestId === penId ||
          a.requestId === cleanPenId
        ) return false;
        if (
          String(a.employeeId) === String(objReq.employeeId) &&
          a.date === objReq.date &&
          (a.type === 'penalty' || a.type === 'deduction')
        ) return false;
        return true;
      });
    });
  }

  // ── Auto-sanitize approved permissions against late penalties ──
  const approvedPermissions = requests.filter(
    (r) =>
      (r.type === 'permission' || r.type === 'إذن' || r.type === 'late_permission' || r.type === 'early_leave' || r.permType === 'late' || r.permType === 'early') &&
      (r.status === 'approved' || r.adminApproved === true || (r.branchApproved && r.status !== 'rejected')) &&
      r.status !== 'rejected' &&
      r.status !== 'cancelled'
  );

  if (approvedPermissions.length > 0) {
    approvedPermissions.forEach((permReq) => {
      const pEmpId = String(permReq.employeeId || '');
      const pDate = String(permReq.date || permReq.startDate || (permReq.createdAt ? permReq.createdAt.slice(0, 10) : '')).slice(0, 10);
      if (!pEmpId || !pDate) return;

      requests = requests.map((r) => {
        if (
          String(r.employeeId) === pEmpId &&
          (r.date === pDate || (r.createdAt && r.createdAt.slice(0, 10) === pDate)) &&
          (r.subType === 'lateness' || r.type === 'late_penalty' || String(r.id).startsWith('req_late_inc_'))
        ) {
          return {
            ...r,
            status: 'approved_permission_exempt',
            isCancelled: true,
            amount: 0,
            deductionMinutes: 0,
            actionType: 'grace',
            cancellationReason: `تم إلغاء الجزاء تلقائياً لوجود إذن معتمد بتاريخ ${pDate}`
          };
        }
        return r;
      });

      lateIncidents = lateIncidents.map((inc) => {
        if (String(inc.employeeId) === pEmpId && inc.date === pDate) {
          return {
            ...inc,
            status: 'approved_permission_exempt',
            isCancelled: true,
            actionType: 'grace',
            actionLabel: `سماح (${permReq.permType === 'early' ? 'إذن خروج مبكر معتمد' : 'إذن تأخير معتمد'})`,
            deductionMinutes: 0,
            deductionHours: 0,
            penaltyAmount: 0,
            cancellationReason: `تم إلغاء الجزاء تلقائياً لوجود إذن معتمد بتاريخ ${pDate}`
          };
        }
        return inc;
      });

      cleanAdjustments = cleanAdjustments.filter((a) => {
        if (
          String(a.employeeId) === pEmpId &&
          a.date === pDate &&
          (a.type === 'penalty' || a.type === 'deduction' || String(a.id).startsWith('adj_pen_') || String(a.id).startsWith('adj_disc_'))
        ) {
          return false;
        }
        return true;
      });
    });
  }

  // ── الاستشفاء الذاتي وتنظيف وقائع التأخير (Self-Healing & Deduplication for Late Incidents) ──
  // 1. إعفاء وحذف أي وقائع أو طلبات تأخير لموظفي الدوام المرن (ليس له جدول شهري)
  const variableScheduleEmpIds = new Set(
    employees.filter(e => e && (e.scheduleType === 'variable' || e.schedule_type === 'variable')).map(e => String(e.id))
  );

  if (variableScheduleEmpIds.size > 0) {
    lateIncidents = lateIncidents.filter((inc) => {
      if (variableScheduleEmpIds.has(String(inc.employeeId))) {
        if (inc.id) {
          deletedSet.add(String(inc.id).toLowerCase());
          deletedSet.add(`req_${String(inc.id).toLowerCase()}`);
        }
        return false;
      }
      return true;
    });

    requests = requests.map((r) => {
      if (variableScheduleEmpIds.has(String(r.employeeId)) && (r.subType === 'lateness' || r.type === 'late_penalty' || String(r.id).startsWith('req_late_inc_'))) {
        return {
          ...r,
          status: 'cancelled',
          isCancelled: true,
          amount: 0,
          deductionMinutes: 0,
          cancellationReason: 'معفى تماماً من لائحة التأخيرات (ليس له جدول شهري - مواعيد متغيرة)'
        };
      }
      return r;
    });
  }

  // 2. فحص وإزالة الوقائع المكررة لنفس الموظف في نفس اليوم (مثل حالة الموظف 9 في 2026-09-26)
  // حيث يتم الإبقاء فقط على الواقعة المتطابقة مع البصمة الفعلية الحالية في shifts وحذف الزوائد
  const incByEmpAndDate = new Map();
  lateIncidents.forEach((inc) => {
    if (!inc || !inc.employeeId || !inc.date) return;
    const groupKey = `${inc.employeeId}_${inc.date}`;
    if (!incByEmpAndDate.has(groupKey)) {
      incByEmpAndDate.set(groupKey, []);
    }
    incByEmpAndDate.get(groupKey).push(inc);
  });

  const validIncIds = new Set();
  incByEmpAndDate.forEach((group, groupKey) => {
    if (group.length === 1) {
      validIncIds.add(group[0].id);
      return;
    }
    // أكثر من واقعة لنفس اليوم! نحدد الوردية الفعلية للموظف في هذا اليوم
    const [empId, dateStr] = groupKey.split('_');
    const matchingShift = (shifts || []).find(s => String(s.employeeId) === empId && s.date === dateStr);
    
    // إذا وُجدت وردية، نبحث عن الواقعة التي تطابق timeIn الخاص بها
    let bestMatch = null;
    if (matchingShift && matchingShift.timeIn) {
      bestMatch = group.find(inc => inc.actualPunchInTime === matchingShift.timeIn);
    }
    // إذا لم تتطابق بالأوقات، نختار الواقعة الأحدث تعديلاً
    if (!bestMatch) {
      bestMatch = [...group].sort((a, b) => new Date(b.updatedAt || b.createdAt || 0) - new Date(a.updatedAt || a.createdAt || 0))[0];
    }

    if (bestMatch && bestMatch.id) {
      validIncIds.add(bestMatch.id);
    }

    // إدراج كل المعرفات الأخرى المكررة في شواهد القبور المحذوفة
    group.forEach(inc => {
      if (!bestMatch || inc.id !== bestMatch.id) {
        if (inc.id) {
          deletedSet.add(String(inc.id).toLowerCase());
          deletedSet.add(`req_${String(inc.id).toLowerCase()}`);
          deletedSet.add(`adj_${String(inc.id).toLowerCase()}`);
        }
      }
    });
  });

  lateIncidents = lateIncidents.filter(inc => !inc.id || validIncIds.has(inc.id));

  let rawActiveShifts = {};
  if (parsed.activeShifts) {
    if (Array.isArray(parsed.activeShifts)) {
      parsed.activeShifts.forEach(item => {
        if (item && typeof item === 'object') {
          const key = String(item.employeeId || item.id || '');
          if (key) rawActiveShifts[key] = item;
        }
      });
    } else if (typeof parsed.activeShifts === 'object') {
      rawActiveShifts = { ...parsed.activeShifts };
    }
  }

  // ── الاسترداد الذاتي الوقائي للورديات الحية (Self-Healing from Open Shifts) ──
  // إذا فُقدت الوردية النشطة من الذاكرة المؤقتة، يتم ترميمها واستعادتها فوراً من أي وردية مفتوحة لليوم أو وردية ليلية مستمرة
  const currentTodayStr = typeof getRealTodayStr === 'function' ? getRealTodayStr() : todayStr();
  const endedEmpIdsSet = new Set(Array.isArray(parsed._endedShiftEmpIds) ? parsed._endedShiftEmpIds.map(String) : []);
  if (Array.isArray(shifts)) {
    shifts.forEach(s => {
      if (!s) return;
      const hasTimeOut = Boolean(s.timeOut && s.timeOut !== '—' && s.timeOut !== '-' && s.timeOut !== '' && s.timeOut !== 'قيد العمل الآن');
      const isShiftOpen = !hasTimeOut && s.isLiveActive !== false && s.status !== 'completed';
      const shiftEpoch = s.startEpoch || (s.createdAt ? new Date(s.createdAt).getTime() : (s.date && s.timeIn ? new Date(`${s.date}T${s.timeIn.slice(0, 5)}:00`).getTime() : 0));
      const isRecent = shiftEpoch ? (Date.now() - shiftEpoch < 36 * 3600 * 1000) : (s.date === currentTodayStr);

      if (
        (s.date === currentTodayStr || isRecent) &&
        s.timeIn &&
        s.timeIn !== '—' &&
        isShiftOpen &&
        s.status !== 'cancelled' &&
        s.status !== 'completed' &&
        !s.isCancelled
      ) {
        const empIdKey = String(s.employeeId || '');
        const empCodeKey = String(s.employeeCode || '');
        if (endedEmpIdsSet.has(empIdKey) || (empCodeKey && endedEmpIdsSet.has(empCodeKey))) {
          // فك الحظر عن الموظف إذا بدأ وردية حية جديدة بدون انصراف
          endedEmpIdsSet.delete(empIdKey);
          if (empCodeKey) endedEmpIdsSet.delete(empCodeKey);
        }
        if (empIdKey && !rawActiveShifts[empIdKey] && (!empCodeKey || !rawActiveShifts[empCodeKey])) {
          rawActiveShifts[empIdKey] = {
            shiftId: s.id,
            branchId: s.branchId || '',
            branchName: s.branchName || '',
            date: s.date,
            timeIn: s.timeIn,
            startEpoch: shiftEpoch || (s.createdAt ? new Date(s.createdAt).getTime() : Date.now()),
            isPaused: Boolean(s.isPaused),
            isOnBreak: Boolean(s.isOnBreak),
            breakStartTime: s.breakStartTime || null,
            pauseStartEpoch: s.pauseStartEpoch || null,
            accumulatedPauseMs: s.accumulatedPauseMs || 0,
            updatedAt: Date.now()
          };
        }
      }
    });
  }

  let activeShifts = rawActiveShifts;
  if (idRemap && idRemap.size > 0) {
    activeShifts = {};
    for (const [k, v] of Object.entries(rawActiveShifts)) {
      const targetKey = remapEmpId(k);
      activeShifts[targetKey] = v;
    }
  }
  // ── Normalize IP Restrictions & Router Configuration ──
  let rawAllowedIps = parsed.ipRestrictions?.allowedIps;
  if (!Array.isArray(rawAllowedIps) || rawAllowedIps.length === 0) {
    if (Array.isArray(parsed.orgSettings?.approvedRouters) && parsed.orgSettings.approvedRouters.length > 0) {
      rawAllowedIps = parsed.orgSettings.approvedRouters;
    } else if (Array.isArray(parsed.orgSettings?.approvedIPs) && parsed.orgSettings.approvedIPs.length > 0) {
      rawAllowedIps = parsed.orgSettings.approvedIPs;
    } else {
      rawAllowedIps = [];
    }
  }

  const normalizedAllowedIps = (Array.isArray(rawAllowedIps) ? rawAllowedIps : [])
    .filter(item => Boolean(item && (typeof item === 'string' ? item.trim() : item.ip?.trim())))
    .map((item, idx) => {
      const ip = (typeof item === 'string' ? item : item.ip || '').trim();
      const label = (typeof item === 'string' ? `راوتر ${idx + 1}` : (item.label || `راوتر ${idx + 1}`)).trim();
      return { ip, label };
    });

  const ipRestrictions = {
    enabled: Boolean(parsed.ipRestrictions?.enabled ?? parsed.orgSettings?.ipRestrictionsEnabled ?? false),
    allowedIps: normalizedAllowedIps,
    ...(parsed.ipRestrictions?._updatedAt ? { _updatedAt: parsed.ipRestrictions._updatedAt } : {})
  };

  // Keep orgSettings.approvedRouters and approvedIPs synchronized
  if (normalizedAllowedIps.length > 0) {
    if (!Array.isArray(orgSettings.approvedRouters) || orgSettings.approvedRouters.length === 0) {
      orgSettings.approvedRouters = normalizedAllowedIps;
    }
    if (!Array.isArray(orgSettings.approvedIPs) || orgSettings.approvedIPs.length === 0) {
      orgSettings.approvedIPs = normalizedAllowedIps.map(x => x.ip);
    }
  }
  const bylaws = parsed.bylaws || {
    gracePeriodMinutes: 15,
    resetPeriodDays: 30,
    latePenalties: [],
    earlyExitPenalties: [],
    deductionOptions: []
  };

  // ── Auto-sync approved profile_update requests to employee data ──
  const approvedProfileUpdates = requests.filter(
    (r) =>
      (r.type === 'profile_update' || r.type === 'profile_edit' || r.type === 'profile_update_request' || String(r.type || '').includes('profile')) &&
      (r.status === 'approved' || r.adminApproved === true)
  );

  if (approvedProfileUpdates.length > 0) {
    approvedProfileUpdates.sort((a, b) => new Date(a.approvedAt || a.submittedAt || a.createdAt || 0) - new Date(b.approvedAt || b.submittedAt || b.createdAt || 0));
    approvedProfileUpdates.forEach((req) => {
      const proposed = req.proposedChanges || req.proposed || {};
      const newPhoto = proposed.photoUrl || req.photoUrl;
      const newPhones = proposed.phones || (proposed.phone ? [proposed.phone] : (req.phones || []));
      const newAddress = proposed.address !== undefined ? proposed.address : req.address;
      const newMaritalStatus = proposed.maritalStatus || req.maritalStatus;

      employees = employees.map((emp) => {
        const isMatch = String(emp.id) === String(req.employeeId) || (req.employeeCode && String(emp.code) === String(req.employeeCode));
        if (isMatch) {
          const cleanPhones = Array.isArray(newPhones) && newPhones.length > 0
            ? newPhones.map(p => (typeof p === 'object' && p ? (p.number || '') : String(p))).filter(Boolean)
            : emp.phones;

          return {
            ...emp,
            ...(newPhoto ? { photoUrl: newPhoto, photo: newPhoto } : {}),
            ...(cleanPhones && cleanPhones.length > 0 ? { phones: cleanPhones, phone: cleanPhones[0] } : {}),
            ...(newAddress !== undefined && newAddress !== '' ? { address: newAddress } : {}),
            ...(newMaritalStatus ? { maritalStatus: newMaritalStatus } : {})
          };
        }
        return emp;
      });
    });
  }

  return {
    ...parsed,
    orgSettings,
    employees,
    branches,
    shifts,
    activeShifts,
    adjustments: cleanAdjustments,
    requests,
    lateIncidents,
    resignationRequests,
    leaveRequests,
    permissionRequests,
    leaveHistory: toSafeArray(parsed.leaveHistory),
    shiftSwaps,
    loans,
    evaluations,
    notifications,
    employeeNotes,
    authorizedDevices,
    logs,
    approvalRules,
    rosters,
    secondments,
    ipRestrictions,
    bylaws,
    recruitmentApplications: toSafeArray(parsed.recruitmentApplications),
    jobVacancies: toSafeArray(parsed.jobVacancies),
    branchSales: toSafeArray(parsed.branchSales),
    branchSalesTargets: (parsed.branchSalesTargets && typeof parsed.branchSalesTargets === 'object' && !Array.isArray(parsed.branchSalesTargets)) ? parsed.branchSalesTargets : {},
    branchSalesSettings: {
      allowBranchManagersEntry: false,
      topN: 3,
      ...(parsed.branchSalesSettings && typeof parsed.branchSalesSettings === 'object' ? parsed.branchSalesSettings : {})
    },
    branchDirectives: toSafeArray(parsed.branchDirectives),
    adminDirectives: toSafeArray(parsed.adminDirectives),
    _approvalRulesUpdatedAt: parsed._approvalRulesUpdatedAt || null,
    _ipRestrictionsUpdatedAt: parsed._ipRestrictionsUpdatedAt || null,
    _bylawsUpdatedAt: parsed._bylawsUpdatedAt || null,
    _notificationsClearedAt: parsed._notificationsClearedAt || null,
    _endedShiftEmpIds: Array.from(endedEmpIdsSet).slice(-1000),
    _deletedIds: Array.from(deletedSet).slice(-3000)
  };
}

export { applyShiftSwapToRosters, getDayScheduleFromMap, getEmployeeDaySchedule, findEmployeeRoster, getEmployeeBaseDaySchedule } from './rosterEngine.js';


/**
 * Determines whether a request should be visible to and require approval from the Branch Manager,
 * adhering strictly to the Double Approval Rules configured by Higher Management (state.approvalRules).
 * Loans, advances, credit medicines, and complaints are strictly administrative and NEVER shown to branch managers.
 * Requests requiring Dual Approval (e.g. roster edits, leaves <= 3 days, swaps, permissions) MUST be shown to the Branch Manager.
 */
export function shouldShowRequestToBranch(req, state) {
  if (!req) return false;

  // 1. Loans, Advances, Credit Medicines are strictly Higher Management only
  const isLoanOrCredit = ['loan', 'advance', 'credit_medicine', 'meds'].includes(req.type);
  if (isLoanOrCredit) return false;

  // 2. Profile update requests are strictly Higher Management only
  if (['profile_update', 'profile_edit', 'profile_update_request'].includes(req.type) || String(req.type || '').includes('profile')) {
    return false;
  }

  // 3. Evaluations, complaints, and biometric account resets are direct to upper management
  if (['eval_edit_request', 'complaint', 'penalty_objection', 'objection', 'biometric_registration', 'biometric_reset'].includes(req.type)) {
    return false;
  }

  // 4. Check if requesting employee is Upper Management or the Branch Manager of this branch
  const emp = (state?.employees || []).find(
    (e) => String(e.id) === String(req.employeeId) || (req.employeeCode && String(e.code) === String(req.employeeCode))
  );
  if (emp && isEmployeeBranchManager(emp, req.branchId, state)) {
    return false;
  }
  if (emp && isUpperManagementEmp(emp)) {
    return false;
  }

  // 5. Dual Approval requests (roster_edit/update, leave <= 3 days, swap, permission, bonus, overtime, biometric_verification)
  // MUST ALWAYS be shown to the Branch Manager regardless of legacy flags.
  if (isDualApprovalRequest(req, state)) {
    return true;
  }

  // 6. Direct-to-admin flags (only for non-dual requests)
  if (req.targetApproval === 'admin_only' || req.targetApproval === 'admin' || req.branchNotRequired || req.isDirectToAdmin) {
    return false;
  }

  return true;
}

/**
 * حساب عدد أيام الإجازة الشاملة لطرفي المدة بدقة حتمية (اليوم الأول واليوم الأخير)
 * مثال: من 2026-11-05 إلى 2026-11-06 = يومان كاملان
 */
export function calculateInclusiveLeaveDays(startDate, endDate) {
  if (!startDate) return 1;
  const effectiveEnd = endDate || startDate;
  if (effectiveEnd < startDate) return 1;
  const [y1, m1, d1] = String(startDate).split('-').map(Number);
  const [y2, m2, d2] = String(effectiveEnd).split('-').map(Number);
  if (isNaN(y1) || isNaN(m1) || isNaN(d1) || isNaN(y2) || isNaN(m2) || isNaN(d2)) return 1;
  return Math.max(1, Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / (1000 * 60 * 60 * 24)) + 1);
}

/**
 * Returns all approved leaves for an employee from all historical and active sources
 * Strictly deduplicates duplicate entries created across state.leaveRequests, state.requests, and state.leaveHistory
 */
export function getEmployeeApprovedLeaves(emp, state, periodFilterFn = null) {
  if (!emp) return [];
  const empIdStr = String(emp.id || '').trim();
  const empCodeStr = String(emp.code || '').trim();

  // تجميع قائمة بالمعرفات والتوقيعات المحذوفة أو الملغاة لمنع انبعاثها مجدداً
  const cancelledIds = new Set();
  const cancelledSignatures = new Set();
  const allReqs = [...(state?.requests || []), ...(state?.leaveRequests || [])];
  allReqs.forEach(req => {
    if (!req) return;
    const isReqCancelled = req.isCancelled === true || req.status === 'cancelled' || req.status === 'rejected' || req.isRejected === true;
    if (isReqCancelled) {
      if (req.id) {
        const idStr = String(req.id);
        const rawId = idStr.replace(/^(req_|leave_|swap_|res_|loan_|medreq_|perm_|lhist_|obj_inc_|obj_adj_|obj_|notif_)/, '');
        cancelledIds.add(idStr);
        if (rawId) cancelledIds.add(rawId);
      }
      const s = req.startDate || req.date;
      const e = req.endDate || req.date || s;
      const rEmpId = String(req.employeeId || '');
      const rEmpCode = String(req.employeeCode || '');
      if (s && (rEmpId === empIdStr || (empCodeStr && rEmpCode === empCodeStr))) {
        cancelledSignatures.add(`${s}_${e}`);
      }
    }
  });

  if (Array.isArray(state?._deletedIds)) {
    state._deletedIds.forEach(id => {
      if (id) {
        const idStr = String(id);
        const rawId = idStr.replace(/^(req_|leave_|swap_|res_|loan_|medreq_|perm_|lhist_|obj_inc_|obj_adj_|obj_|notif_)/, '');
        cancelledIds.add(idStr);
        if (rawId) cancelledIds.add(rawId);
      }
    });
  }

  const fromRequests = (state?.requests || []).filter(
    (r) =>
      (String(r.employeeId) === empIdStr || (empCodeStr && String(r.employeeCode) === empCodeStr)) &&
      (r.type === 'leave' || r.type === 'leave_request' || r.type === 'annual_leave' || r.type === 'unpaid_leave' || r.type === 'sick_leave' || r.leaveType)
  );

  const fromLeaveRequests = (state?.leaveRequests || []).filter(
    (r) =>
      String(r.employeeId) === empIdStr || (empCodeStr && String(r.employeeCode) === empCodeStr)
  );

  const fromLeaveHistory = (state?.leaveHistory || []).filter(
    (r) =>
      String(r.employeeId) === empIdStr || (empCodeStr && String(r.employeeCode) === empCodeStr)
  );

  const fromEmpHistory = Array.isArray(emp?.leaveHistory) ? emp.leaveHistory : [];
  const fromEmpLeaves = Array.isArray(emp?.approvedLeaves) ? emp.approvedLeaves : [];

  const candidateList = [...fromLeaveHistory, ...fromEmpHistory, ...fromEmpLeaves, ...fromLeaveRequests, ...fromRequests];
  const uniqueMap = new Map();
  const seenDateKeySet = new Set();

  candidateList.forEach((r) => {
    if (!r) return;
    const rId = String(r.id || '');
    const rawId = rId.replace(/^(req_|leave_|swap_|res_|loan_|medreq_|perm_|lhist_|obj_inc_|obj_adj_|obj_|notif_)/, '');
    if (rId && cancelledIds.has(rId)) return;
    if (rawId && cancelledIds.has(rawId)) return;
    if (r.originalRequestId && (cancelledIds.has(String(r.originalRequestId)) || cancelledIds.has(String(r.originalRequestId).replace(/^(req_|leave_|swap_|res_|loan_|medreq_|perm_|lhist_|obj_inc_|obj_adj_|obj_|notif_)/, '')))) return;

    if (r.isCancelled === true || r.status === 'cancelled' || r.status === 'rejected' || r.isRejected === true) return;

    const sDate = r.startDate || r.date || (r.createdAt ? r.createdAt.slice(0, 10) : '');
    const eDate = r.endDate || r.date || sDate;
    if (sDate && cancelledSignatures.has(`${sDate}_${eDate}`)) return;

    const isApproved = (r.status === 'approved' || r.adminApproved === true || (!r.status && !r.isCancelled)) && !r.isCancelled && r.status !== 'cancelled' && r.status !== 'rejected';
    if (!isApproved) return;

    if (periodFilterFn && sDate) {
      const startMatches = periodFilterFn(sDate);
      const endMatches = eDate ? periodFilterFn(eDate) : false;
      let hasOverlap = startMatches || endMatches;
      if (!hasOverlap && eDate && eDate > sDate) {
        let cur = new Date(sDate + 'T12:00:00');
        const endD = new Date(eDate + 'T12:00:00');
        if (!isNaN(cur.getTime()) && !isNaN(endD.getTime())) {
          let step = 0;
          while (cur <= endD && step < 90) {
            const cy = cur.getFullYear();
            const cm = String(cur.getMonth() + 1).padStart(2, '0');
            const cd = String(cur.getDate()).padStart(2, '0');
            const dStr = `${cy}-${cm}-${cd}`;
            if (periodFilterFn(dStr)) {
              hasOverlap = true;
              break;
            }
            cur.setDate(cur.getDate() + 1);
            step++;
          }
        }
      }
      if (!hasOverlap) {
        return;
      }
    }

    let cleanLeaveType = r.leaveType || r.type || 'annual';
    if (r.leaveType === 'unpaid' || r.type === 'unpaid_leave' || r.isUnpaid) {
      cleanLeaveType = 'unpaid';
    } else if (r.leaveType === 'sick' || r.type === 'sick_leave') {
      cleanLeaveType = 'sick';
    } else if (r.leaveType === 'comp_off' || r.type === 'comp_off' || r.type === 'leave_comp_off') {
      cleanLeaveType = 'comp_off';
    } else if (r.leaveType === 'casual' || r.type === 'casual_leave') {
      cleanLeaveType = 'casual';
    } else if (r.leaveType === 'marriage') {
      cleanLeaveType = 'marriage';
    } else if (r.leaveType === 'maternity') {
      cleanLeaveType = 'maternity';
    } else if (r.leaveType === 'bereavement') {
      cleanLeaveType = 'bereavement';
    } else if (r.leaveType === 'official' || r.type === 'official_holiday') {
      cleanLeaveType = 'official';
    } else if (cleanLeaveType === 'leave' || cleanLeaveType === 'leave_request' || cleanLeaveType === 'annual_leave') {
      cleanLeaveType = 'annual';
    }

    // Deduplication signature key by employee + start date + end date + leave type
    const sigKey = `${empIdStr || empCodeStr}_${sDate}_${eDate}_${cleanLeaveType}`;
    if (sDate && seenDateKeySet.has(sigKey)) return;
    if (sDate) seenDateKeySet.add(sigKey);

    let bId = r.branchId;
    if (!bId) {
      const matchReq = (state?.requests || []).find(req => req.id === r.id || req.id === r.originalRequestId);
      if (matchReq && matchReq.branchId) bId = matchReq.branchId;
    }
    if (!bId) {
      const matchLeaveReq = (state?.leaveRequests || []).find(lr => lr.id === r.id || lr.id === r.originalRequestId);
      if (matchLeaveReq && matchLeaveReq.branchId) bId = matchLeaveReq.branchId;
    }
    if (!bId) {
      bId = emp.branchId || (emp.branchesDetails && emp.branchesDetails[0]?.branchId) || '';
    }

    let resolvedDays = (sDate && eDate)
      ? calculateInclusiveLeaveDays(sDate, eDate)
      : (parseFloat(r.daysCount || r.days || 1) || 1);
    if (resolvedDays <= 0) resolvedDays = 1;

    const rIdResolved = String(r.id || sigKey);
    uniqueMap.set(rIdResolved, {
      ...r,
      id: r.id || sigKey,
      branchId: bId,
      branchName: r.branchName || (state?.branches || []).find(b => String(b.id) === String(bId))?.name || '',
      leaveType: cleanLeaveType,
      startDate: sDate,
      endDate: eDate,
      date: sDate,
      daysCount: resolvedDays,
      days: resolvedDays,
      status: 'approved'
    });
  });

  return Array.from(uniqueMap.values()).sort((a, b) => {
    const getT = (r) => {
      if (!r) return 0;
      if (r.createdAt) { const t = new Date(r.createdAt).getTime(); if (!isNaN(t) && t > 0) return t; }
      if (r.startDate) { const t = new Date(r.startDate).getTime(); if (!isNaN(t) && t > 0) return t; }
      return 0;
    };
    return getT(b) - getT(a);
  });
}

export const getUniqueApprovedLeavesForEmployee = getEmployeeApprovedLeaves;

/**
 * Returns the exact start epoch (timestamp ms) of any shift or punch record
 */
export function getShiftStartEpoch(s) {
  if (!s) return 0;
  if (s.startEpoch && Number(s.startEpoch) > 0) return Number(s.startEpoch);
  if (s.createdAt) {
    const t = new Date(s.createdAt).getTime();
    if (!isNaN(t) && t > 0) return t;
  }
  if (s.date && s.timeIn && s.timeIn !== '—') {
    const timeClean = s.timeIn.length === 5 ? `${s.timeIn}:00` : s.timeIn;
    const t = new Date(`${s.date}T${timeClean}`).getTime();
    if (!isNaN(t) && t > 0) return t;
  }
  return 0;
}

/**
 * Checks whether an employee is on approved leave on a given date (YYYY-MM-DD)
 */
export function isEmployeeOnApprovedLeave(emp, dateStr, state) {
  if (!emp || !dateStr) return false;
  const leaves = getEmployeeApprovedLeaves(emp, state);
  return leaves.some((l) => {
    const s = l.startDate;
    const e = l.endDate || s;
    return s && dateStr >= s && dateStr <= e;
  });
}

/**
 * Returns the active approved leave object for an employee on a given date, if any
 */
export function getEmployeeCurrentApprovedLeave(emp, dateStr, state) {
  if (!emp || !dateStr) return null;
  const leaves = getEmployeeApprovedLeaves(emp, state);
  return (
    leaves.find((l) => {
      const s = l.startDate;
      const e = l.endDate || s;
      return s && dateStr >= s && dateStr <= e;
    }) || null
  );
}

/**
 * Calculates annual leave total, taken days, and remaining balance for an employee
 */
export function calculateEmployeeLeaveStats(emp, state, targetYear = '') {
  if (!emp) return { annualTotal: 21, takenAnnualDays: 0, remainingAnnualDays: 21, approvedLeaves: [] };
  const year = targetYear || todayStr().slice(0, 4);
  const annualTotal = parseAnnualLeaveBalance(emp.annualLeaveBalance, 21);
  const allLeaves = getEmployeeApprovedLeaves(emp, state);

  const approvedAnnualLeaves = allLeaves.filter((r) => {
    const lType = r.leaveType || r.type || 'annual';
    const isAnnual = lType === 'annual' || lType === 'casual' || r.type === 'annual_leave' || r.type === 'casual_leave' || (r.type === 'leave' && (!r.leaveType || r.leaveType === 'annual' || r.leaveType === 'casual'));
    const isAppr = r.status === 'approved' || r.adminApproved;
    const start = String(r.startDate || r.date || '');
    const inYear = !year || start.startsWith(year);
    return isAnnual && isAppr && inYear;
  });

  const leavesSum = approvedAnnualLeaves.reduce((acc, r) => acc + (parseFloat(r.daysCount || r.days || 1) || 0), 0);
  const manualTaken = parseFloat(emp.manualTakenAnnualDays || emp.takenAnnualLeaves || emp.usedAnnualDays || 0) || 0;
  const takenAnnualDays = Math.round((leavesSum + manualTaken) * 10) / 10;
  const remainingAnnualDays = Math.max(0, Math.round((annualTotal - takenAnnualDays) * 10) / 10);

  return {
    annualTotal,
    takenAnnualDays,
    remainingAnnualDays,
    approvedLeaves: allLeaves
  };
}

/**
 * Checks whether an employee is currently active (not terminated / resigned).
 * Ensures terminated/resigned employees do not appear when selecting employees in forms, dropdowns, and modals.
 */
export function isEmployeeActive(emp) {
  if (!emp) return false;
  if (emp.is_active === false) return false;
  if (emp.isTerminated === true || emp.isResigned === true || emp.isArchived === true) return false;
  if (emp.resignationStatus === 'approved') return false;

  const s = String(emp.status || '').trim().toLowerCase();
  if (s === 'تم الاستقالة' || s === 'resigned' || s === 'terminated' || s === 'منتهية خدمته' || s === 'مستقيل' || s === 'inactive') return false;
  if (s.includes('استقال') || s.includes('إنهاء') || s.includes('انهاء') || s.includes('منتهي')) return false;

  const es = String(emp.employmentStatus || '').trim().toLowerCase();
  if (es === 'resigned' || es === 'terminated' || es === 'inactive') return false;

  // فحص تواريخ إنهاء الخدمة أو الاستقالة الصريحة
  if (emp.terminationDate && String(emp.terminationDate).trim().length >= 4) return false;
  if (emp.resignationDate && String(emp.resignationDate).trim().length >= 4) return false;
  if (emp.terminatedAt || emp.resignedAt) return false;

  return true;
}

/**
 * مترجم موحد لكافة أنواع الطلبات في النظام لضمان عدم ظهور أي نصوص إنجليزية
 */
export function getRequestTypeArabicName(type, leaveType) {
  const cleanType = String(type || '').trim().toLowerCase();
  const cleanLeaveType = String(leaveType || '').trim().toLowerCase();

  if (cleanType === 'leave' || cleanType === 'leave_request' || cleanType === 'annual_leave' || cleanType === 'sick_leave' || cleanType === 'unpaid_leave' || cleanType === 'weekly_rest') {
    if (cleanLeaveType === 'weekly_rest' || cleanType === 'weekly_rest') return '🛋️ راحة أسبوعية';
    if (cleanLeaveType === 'annual' || cleanType === 'annual_leave') return '🏖️ إجازة سنوية';
    if (cleanLeaveType === 'unpaid' || cleanType === 'unpaid_leave') return '⏱️ إجازة غير مدفوعة';
    if (cleanLeaveType === 'sick' || cleanType === 'sick_leave') return '🏥 إجازة مرضية';
    if (cleanLeaveType === 'casual') return '🌴 إجازة عارضة';
    if (cleanLeaveType === 'marriage') return '💍 إجازة زواج';
    if (cleanLeaveType === 'maternity') return '👶 إجازة وضع';
    if (cleanLeaveType === 'bereavement') return '🖤 إجازة وفاة';
    return '🏖️ طلب إجازة';
  }

  if (cleanType === 'disciplinary_penalty' || cleanType === 'violation' || cleanType === 'disciplinary') {
    return '⚠️ جزاء تأديبي لائحي';
  }
  if (cleanType === 'penalty' || cleanType === 'deduction' || cleanType === 'late_penalty') {
    return '⚠️ خصم / جزاء مالي';
  }
  if (cleanType === 'early_exit' || cleanType === 'early_leave') {
    return '⚠️ انصراف مبكر';
  }
  if (cleanType === 'late_permission' || cleanType === 'late_excuse') {
    return '⏰ إذن تأخير صباحي';
  }
  if (cleanType === 'permission' || cleanType === 'إذن') {
    return '⏰ إذن خروج / تأخير';
  }
  if (cleanType === 'loan' || cleanType === 'advance' || cleanType === 'سلفة') {
    return '💳 سلفة مالية';
  }
  if (cleanType === 'meds' || cleanType === 'credit_medicine' || cleanType === 'أدوية') {
    return '💊 أدوية آجل';
  }
  if (cleanType === 'swap' || cleanType === 'shift_swap' || cleanType === 'تبديل') {
    return '🔄 تبديل وردية';
  }
  if (cleanType === 'roster_update' || cleanType === 'roster_edit' || cleanType === 'roster_edit_request' || cleanType === 'schedule_edit') {
    return '📅 تعديل جدول شهري';
  }
  if (cleanType === 'bonus' || cleanType === 'reward' || cleanType === 'مكافأة') {
    return '🏆 إضافة مكافأة';
  }
  if (cleanType === 'overtime' || cleanType === 'overtime_request' || cleanType === 'إضافي') {
    return '⭐ ساعات إضافية';
  }
  if (cleanType === 'eval_edit_request' || cleanType === 'complaint' || cleanType === 'شكوى') {
    return '📋 شكوى / ملاحظة';
  }
  if (cleanType === 'resignation' || cleanType === 'resignation_request' || cleanType === 'استقالة') {
    return '🚪 طلب استقالة';
  }
  if (cleanType === 'withdraw' || cleanType === 'resignation_withdraw') {
    return '↩️ تراجع عن استقالة';
  }
  if (cleanType === 'punch_correction' || cleanType === 'manual_punch' || cleanType === 'attendance_punch' || cleanType === 'تأكيد بصمة الوجه') {
    return '📸 تأكيد / تعديل بصمة';
  }
  if (cleanType === 'biometric_registration') {
    return '🔐 تسجيل بصمة جديدة';
  }
  if (cleanType === 'biometric_reset') {
    return '🔄 إعادة ضبط بصمة';
  }
  if (cleanType === 'profile_update' || cleanType === 'profile_edit' || cleanType.includes('profile')) {
    return '👤 تحديث بيانات شخصية';
  }
  if (cleanType === 'adjustment') {
    return '⚖️ تعديل إداري / مالي';
  }

  if (/[a-zA-Z]/.test(type)) {
    return '📋 طلب إداري';
  }
  return type || 'طلب إداري';
}

/**
 * Checks if a shift was registered manually
 */
export function isShiftManualPunch(shift) {
  if (!shift) return false;
  if (shift.isManual || shift.manualPunch || shift.source === 'manual' || shift.source === 'manual_admin') {
    return true;
  }
  const note = String(shift.note || '');
  const statusLabel = String(shift.statusLabel || '');
  if (note.includes('بصمة يدوية') || note.includes('تسجيل يدوي') || note.includes('يدوياً') || note.includes('يدوي')) {
    return true;
  }
  if (statusLabel.includes('يدوي') || statusLabel.includes('بصمة يدوية')) {
    return true;
  }
  return false;
}

/**
 * Calculates total manual punches registered for an employee in the specified monthly cycle / filter
 */
export function getEmployeeManualPunchesCount(empId, state, filterFn) {
  if (!empId || !state) return 0;
  const empIdStr = String(empId);
  const emp = (state.employees || []).find(e => String(e.id) === empIdStr || (e.code && String(e.code) === empIdStr));
  const empCodeStr = emp?.code ? String(emp.code) : '';

  const shifts = (state.shifts || []).filter(s => {
    if (!s || !s.date) return false;
    const matchEmp = String(s.employeeId) === empIdStr || (empCodeStr && String(s.employeeCode || s.employeeId) === empCodeStr);
    if (!matchEmp) return false;
    if (filterFn && typeof filterFn === 'function' && !filterFn(s.date)) return false;
    return isShiftManualPunch(s);
  });

  return shifts.length;
}

/**
 * دالة قياسية ذكية لاستخراج وتحديد طريقة ونوع تسجيل البصمة:
 * (جهاز بصمة الإصبع / كشك البصمة الإلكتروني / تسجيل يدوي إداري / جهاز بصمة الوجه)
 */
export function getPunchMethodDetails(p) {
  if (!p) {
    return {
      label: 'كشك البصمة الإلكتروني',
      shortLabel: 'كشك البصمة',
      subText: 'كشك الفرع الذكي',
      icon: '📱',
      type: 'kiosk',
      bg: '#eff6ff',
      color: '#1d4ed8',
      border: '#bfdbfe'
    };
  }

  const src = String(p.punchSource || p.source || p.checkInSource || p.method || '').toLowerCase();
  const verify = String(p.verifyType || p.verify_type || p.verificationType || '').toUpperCase();
  const devSn = String(p.biometricDeviceSerial || p.deviceSerial || p.device_serial || '').trim();
  const isKioskSource = src === 'kiosk' || src === 'kiosk_offline' || src === 'kiosk_photo' || devSn === 'KIOSK_APP' || verify === 'KIOSK';

  // 1. كشك البصمة الإلكتروني (Electronic Kiosk) - الأسبقية الأولى عند وسم الكشك لمنع التداخل مع أجهزة MB20
  if (isKioskSource) {
    const isFaceKiosk = p.faceVerified || (verify === 'FACE' && src === 'kiosk') || (typeof p.note === 'string' && p.note.includes('وجه'));
    return {
      label: isFaceKiosk ? 'كشك البصمة (بصمة الوجه)' : 'كشك البصمة الإلكتروني',
      shortLabel: 'كشك البصمة',
      subText: p.branchName ? `كشك فرع ${p.branchName}` : 'كشك الفرع الذكي',
      icon: '📱',
      type: 'kiosk',
      bg: '#f0fdfa',
      color: '#0f766e',
      border: '#99f6e4'
    };
  }

  // 2. بصمة ماكينة البصمة الفعلية (Hardware Biometric Device ZKTeco MB20)
  if (
    src === 'biometric_device' ||
    src === 'hardware' ||
    src === 'device' ||
    src === 'zkteco' ||
    (Boolean(devSn) && devSn !== 'KIOSK_APP' && devSn !== 'kiosk') ||
    verify === 'FINGERPRINT' ||
    (verify === 'FACE' && src !== 'kiosk')
  ) {
    if (verify === 'FACE') {
      return {
        label: 'جهاز بصمة الوجه',
        shortLabel: 'جهاز الوجه',
        subText: (devSn && devSn !== 'KIOSK_APP') ? `ماكينة MB20 (${devSn})` : 'ماكينة البصمة',
        icon: '👤',
        type: 'biometric_face',
        bg: '#f0fdf4',
        color: '#166534',
        border: '#86efac'
      };
    }
    return {
      label: 'جهاز بصمة الإصبع',
      shortLabel: 'جهاز البصمة',
      subText: (devSn && devSn !== 'KIOSK_APP') ? `ماكينة MB20 (${devSn})` : 'ماكينة البصمة',
      icon: '👆',
      type: 'biometric_fingerprint',
      bg: '#ecfdf5',
      color: '#065f46',
      border: '#a7f3d0'
    };
  }

  // 2. تسجيل يدوي إداري
  if (
    src === 'manual' ||
    src === 'admin' ||
    p.isManual ||
    p.manualPunch ||
    (typeof p.note === 'string' && (p.note.includes('يدوي') || p.note.includes('يدوياً'))) ||
    (typeof p.notes === 'string' && (p.notes.includes('يدوي') || p.notes.includes('يدوياً'))) ||
    (typeof p.statusLabel === 'string' && p.statusLabel.includes('يدوي'))
  ) {
    return {
      label: 'تسجيل يدوي إداري',
      shortLabel: 'إداري يدوي',
      subText: 'لوحة تحكم الإدارة',
      icon: '🖐️',
      type: 'manual',
      bg: '#fffbeb',
      color: '#b45309',
      border: '#fde68a'
    };
  }

  // 3. كشك البصمة الإلكتروني (Electronic Kiosk)
  const isFaceKiosk = p.faceVerified || (verify === 'FACE' && src === 'kiosk') || (typeof p.note === 'string' && p.note.includes('وجه'));
  return {
    label: isFaceKiosk ? 'كشك البصمة (بصمة الوجه)' : 'كشك البصمة الإلكتروني',
    shortLabel: 'كشك البصمة',
    subText: p.branchName ? `كشك فرع ${p.branchName}` : 'كشك الفرع الذكي',
    icon: '📱',
    type: 'kiosk',
    bg: '#eff6ff',
    color: '#1d4ed8',
    border: '#bfdbfe'
  };
}



