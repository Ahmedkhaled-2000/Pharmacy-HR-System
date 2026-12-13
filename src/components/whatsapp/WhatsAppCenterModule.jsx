import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { getEmpDisplayName, isEmployeeActive, fmt, getEmpWhatsAppPhone } from '../../utils/formatters';
import {
  WHATSAPP_TEMPLATE_CATEGORIES,
  READY_WHATSAPP_TEMPLATES,
  populateWhatsAppTemplate,
  generateSalaryIncreaseCertificateHtml,
  sendEmployeeRequestDecisionWhatsApp,
  generateSampleDecisionMessage
} from '../../utils/whatsappTemplates';
import { buildOfficialPayslipDocumentHTML } from '../../utils/printHelper';
import { createDatePredicate } from '../../utils/periodEngine';
import {
  Send, FileText, CheckCircle2, AlertCircle, RefreshCw, Sparkles, Filter, Users, UserCheck,
  LogOut, Globe, Network, Copy, Check, ExternalLink, Smartphone, Wifi, ShieldCheck, QrCode,
  Download, Bell, Activity, Clock, Phone, Plus, Trash2, Crown, Sliders, CheckSquare, MessageSquare, Layers, Inbox, Eye, RotateCcw
} from 'lucide-react';
import QRCode from 'qrcode';
import { useUI } from '../../context/UIContext';
import DailySummarySection from './DailySummarySection';
import RequestsWhatsAppSection from './RequestsWhatsAppSection';
import WhatsAppOutboxRecoverySection from './WhatsAppOutboxRecoverySection';
import WhatsAppPairingBox from './WhatsAppPairingBox';
import { requestSessionPairingCode, isWhatsAppPendingPairingStatus } from '../../utils/whatsappPairingClient';
import { getSocket } from '../../utils/socketClient';

const BIOMETRIC_TEMPLATE_DEFINITIONS = [
  { key: 'admin_check_in', label: '🟢 حضور (للإدارة العليا)', target: 'admin', action: 'check_in' },
  { key: 'admin_check_out', label: '🔴 انصراف (للإدارة العليا)', target: 'admin', action: 'check_out' },
  { key: 'admin_break_start', label: '☕ بدء استراحة كشك (للإدارة)', target: 'admin', action: 'break_start' },
  { key: 'admin_break_end', label: '⚡ عودة استراحة كشك (للإدارة)', target: 'admin', action: 'break_end' },
  { key: 'employee_check_in', label: '👋 ترحيب الحضور (للموظف)', target: 'employee', action: 'check_in' },
  { key: 'employee_check_out', label: '🌟 شكر الانصراف (للموظف)', target: 'employee', action: 'check_out' },
  { key: 'employee_break_start', label: '🌿 بدء استراحة (للموظف)', target: 'employee', action: 'break_start' },
  { key: 'employee_break_end', label: '💪 العودة للعمل (للموظف)', target: 'employee', action: 'break_end' },
  { key: 'open_shift_15h_warning', label: '⏰ تحذير وردية +15 ساعة', target: 'admin', action: 'check_out' }
];

const DEFAULT_BIOMETRIC_TEMPLATES = {
  admin_check_in: `🔔 *إشعار تسجيل حضور لحظي* 🟢
━━━━━━━━━━━━━━━━━━━━━━
👤 *الموظف:* {employee_name} *(كود: {employee_code})*
🏢 *الفرع:* {branch_name}
🕒 *الوقت:* {time} | {date}
📌 *الحركة:* {action_icon} {action}
🧬 *وسيلة التحقق:* {verify_type}
📟 *الجهاز / المصدر:* {device_name}
━━━━━━━━━━━━━━━━━━━━━━
🏛️ _{company_name}_`,
  employee_check_in: `👋 *مرحباً بك يا د/ {employee_name}* *(كود: {employee_code})* 🌟
━━━━━━━━━━━━━━━━━━━━━━
✅ *تم تسجيل حضورك بنجاح* 🟢
🏢 *الفرع:* {branch_name}
🕒 *الوقت:* {time} | {date}
🧬 *طريقة التبصيم:* {verify_type}
━━━━━━━━━━━━━━━━━━━━━━
✨ نتمنى لك يوماً موفقاً ومثمراً مليئاً بالإنجاز والعطاء!
🏛️ _{company_name}_`,
  admin_check_out: `🔔 *إشعار تسجيل انصراف لحظي* 🔴
━━━━━━━━━━━━━━━━━━━━━━
👤 *الموظف:* {employee_name} *(كود: {employee_code})*
🏢 *الفرع:* {branch_name}
🕒 *الوقت:* {time} | {date}
📌 *الحركة:* {action_icon} {action}
⏱️ *ساعات العمل:* {shift_hours}
🧬 *وسيلة التحقق:* {verify_type}
📟 *الجهاز / المصدر:* {device_name}
━━━━━━━━━━━━━━━━━━━━━━
🏛️ _{company_name}_`,
  employee_check_out: `👋 *شكراً لك يا د/ {employee_name}* *(كود: {employee_code})* 🌟
━━━━━━━━━━━━━━━━━━━━━━
✅ *تم تسجيل انصرافك بنجاح* 🔴
🏢 *الفرع:* {branch_name}
🕒 *الوقت:* {time} | {date}
⏱️ *إجمالي ساعات العمل:* {shift_hours}
━━━━━━━━━━━━━━━━━━━━━━
🌟 شكراً جزيلاً لجهودك وعطائك المتميز اليوم، ودمت بخير وسعادة!
🏛️ _{company_name}_`,
  admin_break_start: `☕ *إشعار بدء استراحة (Break Start)* 🟡
━━━━━━━━━━━━━━━━━━━━━━
👤 *الموظف:* {employee_name} *(كود: {employee_code})*
🏢 *الفرع:* {branch_name}
🕒 *وقت البدء:* {time} | {date}
📌 *الحركة:* {action_icon} {action}
📱 *المصدر:* كشك البصمة الإلكترونية الذكي
━━━━━━━━━━━━━━━━━━━━━━
🏛️ _{company_name}_`,
  employee_break_start: `☕ *استراحة هنيئة يا د/ {employee_name}* *(كود: {employee_code})* 🌿
━━━━━━━━━━━━━━━━━━━━━━
⏸️ *تم تسجيل بدء استراحتك بنجاح*
🏢 *الفرع:* {branch_name}
🕒 *وقت الخروج للراحة:* {time}
━━━━━━━━━━━━━━━━━━━━━━
🌿 نرجو لك وقتاً طيباً لتجديد طاقتك والعودة بهمة ونشاط!
🏛️ _{company_name}_`,
  admin_break_end: `⚡ *إشعار انتهاء الاستراحة والعودة للعمل* 🟢
━━━━━━━━━━━━━━━━━━━━━━
👤 *الموظف:* {employee_name} *(كود: {employee_code})*
🏢 *الفرع:* {branch_name}
🕒 *وقت العودة:* {time} | {date}
⏱️ *مدة الاستراحة:* {break_duration}
📌 *الحركة:* {action_icon} {action}
📱 *المصدر:* كشك البصمة الإلكترونية الذكي
━━━━━━━━━━━━━━━━━━━━━━
🏛️ _{company_name}_`,
  employee_break_end: `👋 *أهلاً بك مجدداً يا د/ {employee_name}* *(كود: {employee_code})* ⚡
━━━━━━━━━━━━━━━━━━━━━━
▶️ *تم تسجيل العودة واستئناف العمل بنجاح*
🏢 *الفرع:* {branch_name}
🕒 *وقت استئناف العمل:* {time}
⏱️ *مدة الاستراحة:* {break_duration}
━━━━━━━━━━━━━━━━━━━━━━
💪 طاقة متجددة وعمل موفق ومتميز بإذن الله!
🏛️ _{company_name}_`,
  open_shift_15h_warning: `⏰ *تنبيه أمان: وردية عمل مفتوحة تجاوزت 15 ساعة دون انصراف* ⚠️
━━━━━━━━━━━━━━━━━━━━━━
👤 *الموظف:* {employee_name} *(كود: {employee_code})*
🏢 *الفرع:* {branch_name}
🕒 *وقت وتاريخ الدخول:* {start_time} | {start_date}
⏳ *ساعات العمل المنقضية:* {elapsed_hours}
━━━━━━━━━━━━━━━━━━━━━━
⚠️ نرجو التكرم بالتأكد من تسجيل بصمة الانصراف أو إغلاق الوردية يدوياً منعاً للإغلاق التلقائي بصمام الأمان بعد 20 ساعة.
🏛️ _{company_name}_`
};

const BIOMETRIC_TEMPLATE_VARIABLES = [
  { token: '{employee_code}', label: 'كود الموظف' },
  { token: '{employee_name}', label: 'اسم الموظف' },
  { token: '{branch_name}', label: 'الفرع' },
  { token: '{time}', label: 'الوقت' },
  { token: '{date}', label: 'التاريخ' },
  { token: '{action}', label: 'نوع الحركة' },
  { token: '{action_icon}', label: 'أيقونة الحركة' },
  { token: '{verify_type}', label: 'وسيلة التحقق' },
  { token: '{device_name}', label: 'الجهاز / الكشك' },
  { token: '{shift_hours}', label: 'ساعات العمل' },
  { token: '{break_duration}', label: 'مدة الاستراحة' },
  { token: '{company_name}', label: 'اسم المؤسسة' },
  { token: '{كود_الموظف}', label: 'كود الموظف (عربي)' },
  { token: '{اسم_الموظف}', label: 'اسم الموظف (عربي)' }
];

const VALID_BIOMETRIC_PLACEHOLDER_SET = new Set([
  'employee_code', 'employee_name', 'branch_name', 'time', 'date', 'action', 'action_icon',
  'verify_type', 'device_name', 'shift_hours', 'break_duration', 'company_name',
  'start_time', 'start_date', 'elapsed_hours',
  'كود_الموظف', 'اسم_الموظف', 'الفرع', 'الوقت', 'التاريخ', 'الحركة', 'وسيلة_التحقق',
  'الجهاز', 'ساعات_العمل', 'مدة_الاستراحة', 'اسم_المؤسسة'
]);

export default function WhatsAppCenterModule({
  state,
  setState,
  saveState,
  showToast,
  monthPicker,
  computeEmpSummary,
  arabicMonthLabel
}) {
  const { showConfirm } = useUI();
  const [selectedBranch, setSelectedBranch] = useState('');
  const [targetEmpId, setTargetEmpId] = useState('');

  // فئات وقوالب الرسائل الجاهزة
  const [selectedCategory, setSelectedCategory] = useState('payslips');
  const [selectedTemplateId, setSelectedTemplateId] = useState('payslip_detailed');
  const [editableMessage, setEditableMessage] = useState('');
  const [attachPdfPayslip, setAttachPdfPayslip] = useState(true);

  // حالة خادم الواتساب الحية
  const [waStatus, setWaStatus] = useState('checking'); // 'checking' | 'CONNECTED' | 'CONNECTING' | 'QR_READY' | 'PAIRING_CODE_READY' | 'DISCONNECTED'
  const [waPhone, setWaPhone] = useState('');
  const [waLiveQr, setWaLiveQr] = useState('');
  const [waPairingInfo, setWaPairingInfo] = useState({ pairingCode: '', pairingCodeFormatted: '', pairingPhone: '', pairingExpiresAt: null });
  const [waLastError, setWaLastError] = useState(null);
  const [isRestarting, setIsRestarting] = useState(false);
  const [isChangingNumber, setIsChangingNumber] = useState(false);
  const [isSending, setIsSending] = useState(false);
  const [sendProgressText, setSendProgressText] = useState('');
  const [activeBatchProgress, setActiveBatchProgress] = useState(null);
  const [isRetryingFailedBatch, setIsRetryingFailedBatch] = useState(false);

  // استكشاف ومعلومات الشبكة للأجهزة الأخرى
  const [networkInfo, setNetworkInfo] = useState(null);
  const [showNetworkModal, setShowNetworkModal] = useState(false);
  const [isDiscovering, setIsDiscovering] = useState(false);
  const [customServerUrl, setCustomServerUrl] = useState(state?.orgSettings?.waServerUrl || '');
  const [deviceServerUrl, setDeviceServerUrl] = useState(() => {
    try {
      const v = (localStorage.getItem('PHARMACY_DEVICE_WA_URL') || '').trim();
      // تنظيف العناوين غير المتوافقة مع أمان HTTPS أو العناوين القديمة
      if (
        v.includes('172.20.10.3') ||
        v.includes('apexthunder.com') ||
        (typeof window !== 'undefined' && window.location?.protocol === 'https:' && v.startsWith('http:'))
      ) {
        localStorage.removeItem('PHARMACY_DEVICE_WA_URL');
        return '';
      }
      return v;
    } catch {
      return '';
    }
  });
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [showMobileQrModal, setShowMobileQrModal] = useState(false);
  const [mobileQrDataUrl, setMobileQrDataUrl] = useState('');
  const autoWakeupAttempted = React.useRef(false);

  const isPrivateLanIp = useCallback((hostname) => {
    if (!hostname) return false;
    if (hostname === 'localhost' || hostname === '127.0.0.1') return true;
    // استبعاد عناوين شبكات الدوكر الافتراضية
    if (/^172\.(17|18|19)\./.test(hostname)) return false;
    return /^(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3})$/.test(hostname);
  }, []);

  const isDesktop = typeof window !== 'undefined' && Boolean(window.desktopAPI?.isDesktop);

  // احتساب رابط السيرفر ديناميكياً:
  // - في متصفح الويب والـ VPS: الاتصال التلقائي بسيرفر الـ VPS السحابي عبر /whatsapp لمنع Mixed Content وحظر المتصفح نهائياً
  // - في تطبيق الويندوز: تشغيل مباشر ومحمي على 127.0.0.1:3100
  const serverUrl = useMemo(() => {
    const isHttps = typeof window !== 'undefined' && window.location?.protocol === 'https:';
    const origin = typeof window !== 'undefined' ? (window.location?.origin || '') : '';
    const hostname = typeof window !== 'undefined' ? (window.location?.hostname || '') : '';

    // 1. في بيئة المتصفح السحابية / VPS (أي HTTPS أو نطاق VPS):
    // استخدام نفس المنشأ عبر /whatsapp مباشرة لمنع Mixed Content وحظر المتصفح نهائياً
    if (isHttps || hostname === 'pharmasystem.net' || hostname.endsWith('.pharmasystem.net') || hostname.includes('169-58-214-20') || hostname.includes('sslip.io')) {
      return `${origin}/whatsapp`;
    }

    // 2. تطبيق الويندوز المكتبي (Desktop):
    if (isDesktop) {
      return 'http://127.0.0.1:3100';
    }

    // 3. رابط مخصص مثبت محلياً لهذا الجهاز (مع تصفية أي عناوين دوكر داخلية)
    const localOverride = (deviceServerUrl || '').trim();
    if (localOverride && !localOverride.includes('apexthunder.com') && !localOverride.includes('172.20.10.3') && !localOverride.includes('172.18.') && !localOverride.includes('172.17.')) {
      return localOverride.replace(/\/+$/, '');
    }

    // 4. الشبكة المحلية (Localhost / LAN IP):
    if (hostname === 'localhost' || hostname === '127.0.0.1') {
      return 'http://127.0.0.1:3100';
    }
    if (isPrivateLanIp(hostname) && !hostname.includes('172.20.10.3')) {
      return `http://${hostname}:3100`;
    }

    // 5. الإعدادات المحفوظة بالمنظومة (تجاهل عناوين الدوكر الداخلية)
    const lanUrl = (state?.orgSettings?.waServerLanUrl || '').trim();
    if (lanUrl && !lanUrl.includes('apexthunder.com') && !lanUrl.includes('172.20.10.3') && !lanUrl.includes('172.18.') && !lanUrl.includes('172.17.')) {
      return lanUrl.replace(/\/+$/, '');
    }

    const configured = (state?.orgSettings?.waServerUrl || '').trim();
    if (configured && !configured.includes('apexthunder.com') && !configured.includes('localhost:3001') && !configured.includes('172.20.10.3') && !configured.includes('172.18.') && !configured.includes('172.17.')) {
      return configured.replace(/\/+$/, '');
    }

    return 'https://pharmasystem.net/whatsapp';
  }, [deviceServerUrl, isDesktop, state?.orgSettings?.waServerUrl, state?.orgSettings?.waServerLanUrl, isPrivateLanIp]);

  // احتساب عنوان خادم الواتساب المقترح لربط الهواتف والموبايلات والأجهزة
  const primaryLanUrl = useMemo(() => {
    if (typeof window !== 'undefined' && window.location) {
      const { hostname, origin, protocol } = window.location;
      if (
        protocol === 'https:' ||
        hostname === 'pharmasystem.net' ||
        hostname.endsWith('.pharmasystem.net') ||
        hostname.includes('169-58-214-20') ||
        hostname.includes('sslip.io')
      ) {
        return `${origin}/whatsapp`;
      }
    }
    const savedLan = (state?.orgSettings?.waServerLanUrl || '').trim();
    if (savedLan && !savedLan.includes('172.20.10.3') && !savedLan.includes('apexthunder.com')) {
      return savedLan.replace(/\/+$/, '');
    }
    const configured = (state?.orgSettings?.waServerUrl || '').trim();
    if (configured && !configured.includes('172.20.10.3') && !configured.includes('apexthunder.com') && !configured.includes('localhost:3001')) {
      return configured.replace(/\/+$/, '');
    }
    if (networkInfo?.suggestedLanUrl && !networkInfo.suggestedLanUrl.includes('172.20.10.3')) {
      return networkInfo.suggestedLanUrl.replace(/\/+$/, '');
    }
    return 'https://pharmasystem.net/whatsapp';
  }, [networkInfo, state?.orgSettings?.waServerLanUrl, state?.orgSettings?.waServerUrl]);

  // هل الخادم الحالي هو سيرفر الـ VPS السحابي؟
  const isVpsServer = useMemo(() => {
    const url = primaryLanUrl || serverUrl || '';
    return Boolean(url.includes('pharmasystem.net') || url.includes('169-58-214-20') || url.includes('sslip.io') || url.includes('/whatsapp'));
  }, [primaryLanUrl, serverUrl]);

  // هل خدمة الـ IP معلنة ومفعلة حالياً للهواتف والأجهزة الأخرى؟
  const isLanActive = useMemo(() => {
    const current = (state?.orgSettings?.waServerLanUrl || state?.orgSettings?.waServerUrl || '').trim().replace(/\/+$/, '');
    const cleanPrimary = (primaryLanUrl || '').trim().replace(/\/+$/, '');
    return Boolean(current && cleanPrimary && (current === cleanPrimary || current.includes(cleanPrimary.split('://')[1] || '')));
  }, [state?.orgSettings?.waServerLanUrl, state?.orgSettings?.waServerUrl, primaryLanUrl]);

  // تفعيل وتعميم سيرفر الـ VPS لجميع الهواتف بنقرة واحدة
  const handleActivateMobileIp = async () => {
    if (!primaryLanUrl) return;
    try {
      if (isDesktop && window.desktopAPI?.allowFirewall) {
        window.desktopAPI.allowFirewall().catch(() => { });
      }
    } catch { }
    await handleSaveServerUrl(primaryLanUrl);
    showToast?.(`📱 تم تفعيل وتعميم سيرفر الواتساب (${primaryLanUrl}) لجميع الهواتف والموبايلات بنجاح ليعمل 24 ساعة!`);
  };

  // زر التبديل الفوري لسيرفر الـ VPS السحابي
  const handleSwitchToVpsServer = async () => {
    const vpsUrl = typeof window !== 'undefined' && window.location?.origin
      ? `${window.location.origin}/whatsapp`
      : 'https://pharmasystem.net/whatsapp';
    try {
      localStorage.removeItem('PHARMACY_DEVICE_WA_URL');
      setDeviceServerUrl('');
    } catch { }
    await handleSaveServerUrl(vpsUrl);
    showToast?.('⚡ تم تحويل خادم الواتساب إلى سيرفر الـ VPS السحابي ليعمل على مدار 24 ساعة!');
  };

  // إظهار باركود QR للهواتف لربط الموبايل بنقرة واحدة
  const handleOpenMobileQr = async () => {
    try {
      const origin = typeof window !== 'undefined' && window.location?.origin ? window.location.origin : 'https://pharmasystem.net';
      const connectUrl = `${origin}?wa_url=${encodeURIComponent(primaryLanUrl)}`;
      const qr = await QRCode.toDataURL(connectUrl, { width: 280, margin: 2 });
      setMobileQrDataUrl(qr);
      setShowMobileQrModal(true);
    } catch {
      showToast?.('تعذر توليد رمز الـ QR');
    }
  };

  // التقاط رابط السيرفر تلقائياً عند فتح الرابط من الهاتف عبر الباركود (?wa_url=...)
  useEffect(() => {
    if (typeof window !== 'undefined' && window.location?.search) {
      try {
        const params = new URLSearchParams(window.location.search);
        const waParam = params.get('wa_url');
        if (waParam && waParam.startsWith('http')) {
          const cleanWa = decodeURIComponent(waParam).trim().replace(/\/+$/, '');
          handleSaveDeviceServerUrl(cleanWa);
          showToast?.(`📲 تم التعرف على خادم الصيدلية وضبطه للهاتف تلقائياً: ${cleanWa}`);
        }
      } catch { }
    }
  }, []);

  const orgSettings = state?.orgSettings || {};
  const employees = state.employees || [];
  const branches = state.branches || [];

  const activeMonth = monthPicker || new Date().toISOString().slice(0, 7);
  const monthLabel = typeof arabicMonthLabel === 'function' ? arabicMonthLabel(activeMonth) : activeMonth;

  // قائمة الموظفين المفلترة حسب الفرع النشط
  const filteredEmployees = useMemo(() => {
    return employees.filter((e) => {
      if (!isEmployeeActive(e)) return false;
      if (selectedBranch && e.branchId !== selectedBranch) return false;
      return true;
    });
  }, [employees, selectedBranch]);

  // الموظف النموذجي للمعاينة المباشرة
  const previewEmp = useMemo(() => {
    if (targetEmpId) {
      return employees.find(e => e.id === targetEmpId) || filteredEmployees[0] || employees[0];
    }
    return filteredEmployees[0] || employees[0] || null;
  }, [targetEmpId, filteredEmployees, employees]);

  // ── التبويب النشط الرئيسي في مركز مراسلات الواتساب الذكي ──
  const [activeMainTab, setActiveMainTab] = useState('payslips'); // 'payslips' | 'biometricAlerts' | 'ownerVIP' | 'watchdogAndReconciliation' | 'decisions' | 'serverSetup'

  // ── إعدادات وأرقام إشعارات البصمة والمالك والمراقبة والتسوية الموحدة ──
  const [waAlertsConfig, setWaAlertsConfig] = useState({
    enabled: true,
    notifyBiometricDevices: true,
    notifyKioskPunches: true,
    notifyCheckIn: true,
    notifyCheckOut: true,
    notifyBreakStart: true,
    notifyBreakEnd: true,
    notifyEmployee: true,
    recipientPhones: [],
    ownerWhatsAppNumber: '',
    notifyOwnerOnOutstockComplaints: true,
    watchdogEnabled: true,
    watchdogTimeoutMinutes: 10,
    watchdogRecipientPhones: [],
    reconciliationEnabled: true,
    reconciliationMinBatchSize: 3,
    reconciliationRecipientPhones: [],
    templates: {}
  });

  const [newAttendancePhone, setNewAttendancePhone] = useState('');
  const [newWatchdogPhone, setNewWatchdogPhone] = useState('');
  const [newReconciliationPhone, setNewReconciliationPhone] = useState('');
  const [isSavingAlertsConfig, setIsSavingAlertsConfig] = useState(false);
  const [isTestingAlert, setIsTestingAlert] = useState(false);
  const [testPunchAction, setTestPunchAction] = useState('check_in');
  const [testPunchTarget, setTestPunchTarget] = useState('admin');
  const [selectedBioTemplateKey, setSelectedBioTemplateKey] = useState('admin_check_in');
  const [previewBioEmpId, setPreviewBioEmpId] = useState('');
  const bioTemplateTextareaRef = useRef(null);

  // جلب إعدادات التنبيهات من الخادم
  const fetchWaAlertsConfig = useCallback(async () => {
    try {
      const res = await fetch('/api/biometrics/whatsapp-config', {
        headers: {
          'Authorization': `Bearer ${localStorage.getItem('app_auth_token') || ''}`,
          'X-App-Role': localStorage.getItem('app_auth_role') || 'owner'
        }
      });
      if (res.ok) {
        const data = await res.json();
        if (data.success && data.config) {
          const remoteConfig = data.config;
          setWaAlertsConfig(prev => ({
            ...prev,
            ...remoteConfig,
            ownerWhatsAppNumber: remoteConfig.ownerWhatsAppNumber || (state?.orgSettings?.ownerPhone) || ''
          }));
          // مزامنة فورية مع حالة النظام المركزية لمنع أي ارتداد لاحق
          if (typeof setState === 'function') {
            setState(prev => ({
              ...prev,
              orgSettings: {
                ...(prev.orgSettings || {}),
                ownerPhone: remoteConfig.ownerWhatsAppNumber || prev.orgSettings?.ownerPhone,
                biometricWhatsAppAlerts: {
                  ...(prev.orgSettings?.biometricWhatsAppAlerts || {}),
                  ...remoteConfig
                }
              }
            }));
          }
        }
      }
    } catch (e) {
      console.warn('Failed to fetch WA alerts config:', e);
    }
  }, [state?.orgSettings?.ownerPhone, setState]);

  useEffect(() => {
    fetchWaAlertsConfig();
  }, [fetchWaAlertsConfig]);

  // منسق الأرقام الذكي (يقبل 010... ويحولها دولياً 2010...)
  const normalizeAlertPhone = (raw) => {
    if (!raw) return '';
    let c = String(raw).replace(/\D/g, '');
    if (c.startsWith('01') && c.length === 11) c = '2' + c;
    else if (c.startsWith('1') && c.length === 10) c = '20' + c;
    return c;
  };

  // حفظ التعديلات في السيرفر وتحديث الحالة مع الحفظ الثلاثي الحصين
  const handleSaveAlertsConfig = async (customConfig = null, silent = false) => {
    setIsSavingAlertsConfig(true);
    const baseCfg = customConfig || waAlertsConfig;
    const nextRevision = Math.max(Number(baseCfg?.configRevision) || 0, Number(state?.orgSettings?.biometricWhatsAppAlerts?.configRevision) || 0) + 1;
    const toSave = { ...baseCfg, configRevision: nextRevision, updatedAt: new Date().toISOString() };
    try {
      const res = await fetch('/api/biometrics/whatsapp-config', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${localStorage.getItem('app_auth_token') || ''}`,
          'X-App-Role': localStorage.getItem('app_auth_role') || 'owner'
        },
        body: JSON.stringify({ config: toSave })
      });
      const data = await res.json();
      if (data.success) {
        const finalConfig = data.config || toSave;
        setWaAlertsConfig(prev => ({ ...prev, ...finalConfig }));

        // 🛡️ الحفظ الثلاثي: تحديث الـ React State وحفظ الشريحة في DataContext لمنع الارتداد نهائياً
        if (typeof setState === 'function') {
          const updatedOrg = {
            ...(state?.orgSettings || {}),
            ownerPhone: toSave.ownerWhatsAppNumber || state?.orgSettings?.ownerPhone,
            biometricWhatsAppAlerts: {
              ...(state?.orgSettings?.biometricWhatsAppAlerts || {}),
              ...finalConfig,
              updatedAt: new Date().toISOString()
            }
          };
          const updatedState = {
            ...state,
            orgSettings: updatedOrg
          };
          setState(updatedState);
          if (typeof saveState === 'function') {
            await saveState(updatedState, { entityType: 'orgSettings' });
          }
        }
        if (!silent) {
          showToast?.('💾 تم حفظ كافة إعدادات وأرقام تنبيهات الواتساب وتزامنها مع المنظومة بنجاح!');
        }
      } else {
        if (!silent) showToast?.(`⚠️ ${data.error || 'تعذر حفظ الإعدادات'}`);
      }
    } catch (err) {
      if (!silent) showToast?.('❌ تعذر الحفظ، يرجى التحقق من اتصال الخادم');
    } finally {
      setIsSavingAlertsConfig(false);
    }
  };

  // إضافة رقم هاتف جديد مع التنسيق التلقائي والحفظ الفوري
  const handleAddPhoneChip = async (field, rawValue, clearInputCallback) => {
    const clean = normalizeAlertPhone(rawValue);
    if (!clean || clean.length < 9) {
      showToast?.('⚠️ يرجى إدخال رقم هاتف صحيح (مثال: 01080739315 أو 201080739315)');
      return;
    }
    const currentList = waAlertsConfig[field] || [];
    if (currentList.includes(clean)) {
      showToast?.('⚠️ هذا الرقم مضاف مسبقاً');
      return;
    }
    const nextList = [...currentList, clean];
    const nextConfig = { ...waAlertsConfig, [field]: nextList };
    setWaAlertsConfig(nextConfig);
    if (clearInputCallback) clearInputCallback('');
    await handleSaveAlertsConfig(nextConfig, false);
  };

  // إزالة رقم هاتف مع الحفظ الفوري
  const handleRemovePhoneChip = async (field, phoneToRemove) => {
    const currentList = waAlertsConfig[field] || [];
    const nextList = currentList.filter(p => p !== phoneToRemove);
    const nextConfig = { ...waAlertsConfig, [field]: nextList };
    setWaAlertsConfig(nextConfig);
    await handleSaveAlertsConfig(nextConfig, false);
  };

  // اختبار إرسال إشعار تجريبي فوري (يدعم القالب المخصص قيد التعديل)
  const handleTestAlert = async (testPhone, actionType, target = 'admin', customTemplate = null) => {
    setIsTestingAlert(true);
    try {
      const sampleEmp = (state?.employees || []).find((e) => e && String(e.id) === String(previewBioEmpId)) || (state?.employees || [])[0];
      const res = await fetch('/api/biometrics/whatsapp-test', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${localStorage.getItem('app_auth_token') || ''}`,
          'X-App-Role': localStorage.getItem('app_auth_role') || 'owner'
        },
        body: JSON.stringify({
          testPhone: testPhone ? normalizeAlertPhone(testPhone) : undefined,
          actionType,
          target,
          employeeCode: sampleEmp?.code || '1146',
          ...(customTemplate ? { customTemplate } : {})
        })
      });
      const data = await res.json();
      if (data.success) {
        showToast?.('📲 ' + (data.message || 'تم إرسال الإشعار التجريبي بنجاح عبر الواتساب!'));
      } else {
        showToast?.('⚠️ ' + (data.error || 'تعذر إرسال الإشعار التجريبي'));
      }
    } catch (err) {
      showToast?.('❌ خطأ في الإرسال التجريبي: ' + err.message);
    } finally {
      setIsTestingAlert(false);
    }
  };

  // ── إعدادات إشعارات قرارات الطلبات التلقائية (قبول / رفض) ──
  const isAutoNotifyOnDecision = state?.orgSettings?.whatsappAutoNotifyOnDecision !== false;
  const [isUpdatingAutoNotify, setIsUpdatingAutoNotify] = useState(false);
  const [decisionPreviewStatus, setDecisionPreviewStatus] = useState('approved');
  const [testNotificationEmpId, setTestNotificationEmpId] = useState('');
  const [isSendingTestDecision, setIsSendingTestDecision] = useState(false);

  const handleToggleAutoNotify = async (enable) => {
    setIsUpdatingAutoNotify(true);
    try {
      const updatedOrgSettings = {
        ...(state?.orgSettings || {}),
        whatsappAutoNotifyOnDecision: enable
      };
      const updatedState = {
        ...state,
        orgSettings: updatedOrgSettings
      };
      if (setState) setState(updatedState);
      if (saveState) await saveState(updatedState);
      if (enable) {
        showToast?.('🔔 تم تفعيل إرسال إشعارات الواتساب للموظفين عند قبول أو رفض طلباتهم بنجاح');
      } else {
        showToast?.('⏸️ تم تعطيل إشعارات الواتساب لقرارات الطلبات');
      }
    } catch (err) {
      console.error('Error toggling WhatsApp auto notify:', err);
      showToast?.('تعذر حفظ الإعداد');
    } finally {
      setIsUpdatingAutoNotify(false);
    }
  };

  const handleSendTestDecisionNotification = async () => {
    const targetEmp = employees.find(e => e.id === testNotificationEmpId) || previewEmp;
    if (!targetEmp) {
      showToast?.('يرجى اختيار موظف أولاً');
      return;
    }
    const phone = getEmpWhatsAppPhone(targetEmp) || targetEmp.phone;
    if (!phone) {
      showToast?.(`❌ الموظف (${getEmpDisplayName(targetEmp)}) ليس لديه رقم هاتف مسجل`);
      return;
    }
    setIsSendingTestDecision(true);
    try {
      const dummyReq = {
        id: 'test_req_' + Date.now(),
        employeeId: targetEmp.id,
        type: 'leave',
        typeLabel: 'طلب إجازة اعتيادية (تجريبي)',
        branchName: targetEmp.branchName || 'الفرع الرئيسي',
        days: 3,
        startDate: new Date().toISOString().slice(0, 10),
        reason: 'فحص تجريبي لوصول إشعارات الواتساب التلقائية'
      };
      const ok = await sendEmployeeRequestDecisionWhatsApp({
        state,
        request: dummyReq,
        status: decisionPreviewStatus,
        decisionNotes: decisionPreviewStatus === 'approved' ? 'رسالة تجريبية: تمت الموافقة واعتماد الطلب' : 'رسالة تجريبية: تعذر قبول الطلب نظراً لظروف العمل',
        approverRole: 'admin',
        approverName: state.currentUser?.name || 'مدير النظام'
      });
      if (ok) {
        showToast?.(`📲 تم إرسال رسالة الإشعار التجريبية بنجاح إلى ${getEmpDisplayName(targetEmp)} (+${phone})`);
      } else {
        showToast?.('⚠️ تعذر إرسال الإشعار، تأكد من تشغيل خادم الواتساب');
      }
    } catch {
      showToast?.('حدث خطأ أثناء إرسال الرسالة التجريبية');
    } finally {
      setIsSendingTestDecision(false);
    }
  };

  const sampleDecisionMessageText = useMemo(() => {
    const emp = previewEmp || { name: 'د. أحمد محمود', code: '105' };
    const empName = getEmpDisplayName(emp);
    const branchName = emp.branchName || (branches[0]?.name) || 'الفرع الرئيسي';
    const orgName = (state?.orgSettings?.name || state?.orgSettings?.pharmacyName || 'إدارة الصيدلية').trim();

    return generateSampleDecisionMessage({
      isApproved: decisionPreviewStatus === 'approved',
      empName,
      empCode: emp.code || 'EMP',
      typeLabel: 'طلب إجازة اعتيادية',
      branchName,
      details: 'المدة: 3 أيام | التاريخ: ' + new Date().toISOString().slice(0, 10),
      notes: decisionPreviewStatus === 'approved' ? 'مع أطيب التمنيات بإجازة سعيدة' : 'يرجى مراجعة إدارة الفرع للتنسيق',
      orgName
    });
  }, [previewEmp, branches, state?.orgSettings, decisionPreviewStatus]);

  // حساب ملخص الموظف للمعاينة وفق دورة الرواتب المعتمدة بالمؤسسة
  const getEmpSummaryData = useCallback((empId) => {
    if (typeof computeEmpSummary === 'function') {
      try {
        const cyclePred = createDatePredicate({ filterMode: 'month', selectedMonth: activeMonth, orgSettings });
        return computeEmpSummary(empId, cyclePred, activeMonth);
      } catch {
        return {};
      }
    }
    return {};
  }, [computeEmpSummary, activeMonth, orgSettings]);

  // القوالب المتاحة بالفئة المختارة
  const currentCategoryTemplates = useMemo(() => {
    return READY_WHATSAPP_TEMPLATES.filter(t => t.category === selectedCategory);
  }, [selectedCategory]);

  const selectedTemplate = useMemo(() => {
    return READY_WHATSAPP_TEMPLATES.find(t => t.id === selectedTemplateId) || READY_WHATSAPP_TEMPLATES[0];
  }, [selectedTemplateId]);

  // تحديث نص الرسالة عند تغيير القالب أو الموظف المستهدف
  useEffect(() => {
    if (!selectedTemplate) return;
    const branchObj = previewEmp ? branches.find(b => b.id === previewEmp.branchId) : null;
    const summary = previewEmp ? getEmpSummaryData(previewEmp.id) : {};
    const inc = previewEmp?.lastIncrease || (previewEmp?.salaryIncreases && previewEmp.salaryIncreases[previewEmp.salaryIncreases.length - 1]) || {};
    const promoData = {
      type: inc.type || 'annual',
      typeLabel: inc.type === 'exceptional' ? 'زيادة استثنائية لكفاءة وتميز' : 'زيادة سنوية دورية',
      effectiveDate: inc.effectiveDate || inc.date,
      rateBefore: inc.rateBefore !== undefined ? inc.rateBefore : (previewEmp?.salary || 0),
      rateAfter: inc.rateAfter !== undefined ? inc.rateAfter : (previewEmp?.salary || 0),
      percentage: inc.percentage,
      decisionNumber: inc.decisionNumber,
      appreciationText: inc.notes,
      includePdf: Boolean(selectedTemplate.supportsPdf)
    };

    const populated = populateWhatsAppTemplate(
      selectedTemplate.text,
      previewEmp,
      summary,
      orgSettings,
      monthLabel,
      branchObj?.name,
      promoData
    );
    setEditableMessage(populated);
    setAttachPdfPayslip(Boolean(selectedTemplate.supportsPdf));
  }, [selectedTemplateId, selectedTemplate, previewEmp, orgSettings, monthLabel, branches, getEmpSummaryData]);

  // 1. حفظ رابط خاص بهذا الجهاز فقط (يدعم: كل جهاز بربط واتساب مستقل)
  const handleSaveDeviceServerUrl = (newUrl) => {
    const cleanUrl = (newUrl || '').trim().replace(/\/+$/, '');
    setDeviceServerUrl(cleanUrl);
    try {
      if (cleanUrl) {
        localStorage.setItem('PHARMACY_DEVICE_WA_URL', cleanUrl);
      } else {
        localStorage.removeItem('PHARMACY_DEVICE_WA_URL');
      }
    } catch { }
    setCustomServerUrl(cleanUrl);
    showToast?.(cleanUrl ? `📌 تم تثبيت رابط السيرفر (${cleanUrl}) لهذا الجهاز فقط` : '🔄 تم إلغاء التثبيت المحلي والعودة للاكتشاف التلقائي');
    setTimeout(() => {
      fetchWaStatus(false, cleanUrl);
    }, 400);
  };

  // 2. حفظ وتعميم رابط السيرفر لجميع أجهزة المنظومة (المكتبي، الهواتف، والويب)
  const handleSaveServerUrl = async (newUrl) => {
    const cleanUrl = (newUrl || '').trim().replace(/\/+$/, '');
    if (setState) {
      setState(prev => {
        const nextState = {
          ...prev,
          orgSettings: {
            ...(prev?.orgSettings || {}),
            waServerUrl: cleanUrl,
            waServerLanUrl: cleanUrl
          }
        };
        if (saveState) {
          saveState(nextState);
        }
        return nextState;
      });
    }
    setCustomServerUrl(cleanUrl);
    showToast?.(cleanUrl ? `🌐 تم تعميم وتفعيل رابط السيرفر (${cleanUrl}) للهواتف وجميع الأجهزة بالصيدلية` : '✅ تم ضبط السيرفر على الوضع التلقائي');
    setTimeout(() => {
      fetchWaStatus(false, cleanUrl);
    }, 500);
  };

  const applyStatusSnapshot = useCallback((data) => {
    setWaStatus(data?.status || 'DISCONNECTED');
    setWaPhone(data?.phone || '');
    setWaLiveQr(data?.qrCodeDataUrl || '');
    setWaPairingInfo({
      pairingCode: data?.pairingCode || '',
      pairingCodeFormatted: data?.pairingCodeFormatted || '',
      pairingPhone: data?.pairingPhone || '',
      pairingExpiresAt: data?.pairingExpiresAt || null
    });
    setWaLastError(data?.lastError || null);
  }, []);

  // 3. فحص حالة الخادم الحقيقية
  const fetchWaStatus = useCallback(async (silent = false, overrideUrl = null) => {
    let activeUrl = (overrideUrl || serverUrl || '').trim();

    // حماية قاطعة للمتصفح: منع Mixed Content نهائياً عند العمل على HTTPS
    if (typeof window !== 'undefined' && window.location?.protocol === 'https:' && (activeUrl.startsWith('http:') || !activeUrl)) {
      activeUrl = `${window.location.origin}/whatsapp`;
    }

    let statusFound = false;

    // 1. محاولة الاتصال بالرابط النشط
    try {
      const res = await fetch(`${activeUrl.replace(/\/$/, '')}/api/status?sessionId=hr_main`, {
        headers: { 'bypass-tunnel-reminder': 'true' },
        signal: AbortSignal.timeout(3500)
      });
      if (res.ok) {
        const data = await res.json();
        applyStatusSnapshot(data);
        statusFound = true;
        if (!silent && data.status === 'CONNECTED') {
          showToast?.(`🟢 خادم الواتساب (جلسة الـ HR) متصل ومقترن بنجاح (+${data.phone})`);
        }
      }
    } catch { }

    // 2. Fallback: إذا فشل الرابط النشط وكان التطبيق لا يعمل على HTTPS ولم نكن على 127.0.0.1
    if (!statusFound && typeof window !== 'undefined' && window.location?.protocol !== 'https:' && activeUrl !== 'http://127.0.0.1:3100') {
      try {
        const fallbackRes = await fetch('http://127.0.0.1:3100/api/status', {
          headers: { 'bypass-tunnel-reminder': 'true' },
          signal: AbortSignal.timeout(1500)
        });
        if (fallbackRes.ok) {
          const data = await fallbackRes.json();
          applyStatusSnapshot(data);
          statusFound = true;
        }
      } catch { }
    }

    // 3. إذا كنا داخل تطبيق الويندوز، نقرأ الحالة مباشرة عبر IPC
    if (!statusFound && typeof window !== 'undefined' && window.desktopAPI?.getWhatsAppServerStatus) {
      try {
        const desktopStatus = await window.desktopAPI.getWhatsAppServerStatus();
        if (desktopStatus && desktopStatus.status && desktopStatus.status !== 'DISCONNECTED') {
          applyStatusSnapshot(desktopStatus);
          statusFound = true;
        }
      } catch { }
    }

    if (!statusFound) {
      setWaStatus('DISCONNECTED');
      // محاولة الإيقاظ التلقائي الذكي الصامت لمرة واحدة فقط داخل بيئة سطح المكتب Electron
      if (!autoWakeupAttempted.current) {
        autoWakeupAttempted.current = true;
        try {
          if (isDesktop && window.desktopAPI?.restartWhatsAppServer) {
            window.desktopAPI.restartWhatsAppServer();
            setTimeout(() => {
              fetchWaStatus(true);
            }, 3500);
          }
        } catch { }
      } else if (!silent) {
        showToast?.('⚠️ تعذر الوصول لخادم الواتساب، يرجى التأكد من تشغيله أو الضغط على "استكشاف تلقائي للشبكة".');
      }
    }

    // 4. جلب معلومات الشبكة المحلية عبر IPC المكتبي أولاً إذا كان متاحاً (قراءة فقط بدون تعديل قاعدة البيانات)
    if (typeof window !== 'undefined' && window.desktopAPI?.getNetworkInfo) {
      try {
        const net = await window.desktopAPI.getNetworkInfo();
        if (net && net.localIps?.length > 0) {
          setNetworkInfo(net);
          return;
        }
      } catch { }
    }

    // 5. استكشاف عناوين الشبكة المحلية في الخلفية (لبيئة سطح المكتب أو عند عدم العمل بـ HTTPS)
    const isHttps = typeof window !== 'undefined' && window.location?.protocol === 'https:';
    if (!isHttps || isDesktop) {
      try {
        let netRes = await fetch(`${activeUrl.replace(/\/$/, '')}/api/network-info`, {
          headers: { 'bypass-tunnel-reminder': 'true' },
          signal: AbortSignal.timeout(2000)
        }).catch(() => null);

        if (!netRes || !netRes.ok) {
          if (isDesktop) {
            netRes = await fetch('http://127.0.0.1:3100/api/network-info', {
              signal: AbortSignal.timeout(1500)
            }).catch(() => null);
          }
        }

        if (netRes && netRes.ok) {
          const netData = await netRes.json();
          if (netData?.localIps?.length > 0) {
            setNetworkInfo(netData);
          }
        }
      } catch { }
    }
  }, [serverUrl, showToast, isDesktop]);

  // 4. دالة الاستكشاف التلقائي لشبكة الصيدلية (LAN Auto-Discovery)
  const runLanAutoDiscovery = useCallback(async (showFeedback = true) => {
    if (isDiscovering) return null;
    setIsDiscovering(true);
    if (showFeedback) {
      showToast?.('🔍 جاري فحص واستكشاف خوادم الواتساب المتاحة في الصيدلية...');
    }

    // إذا كنا داخل تطبيق الويندوز، نقرأ عناوين كارت الشبكة مباشرة
    if (typeof window !== 'undefined' && window.desktopAPI?.getNetworkInfo) {
      try {
        const net = await window.desktopAPI.getNetworkInfo();
        if (net && net.localIps?.length > 0) {
          setNetworkInfo(net);
        }
      } catch { }
    }

    const candidateUrls = [];
    const addCandidate = (url) => {
      if (!url || typeof url !== 'string') return;
      const clean = url.trim().replace(/\/+$/, '');
      if (clean && !clean.includes('apexthunder.com') && !candidateUrls.includes(clean)) {
        candidateUrls.push(clean);
      }
    };

    // في بيئة الويندوز: أولوية قصوى للـ Loopback المحلي الداخلي 127.0.0.1
    if (isDesktop) {
      addCandidate('http://127.0.0.1:3100');
      addCandidate('http://localhost:3100');
    }

    // في بيئة الويب وسيرفر الـ VPS: أولوية مباشرة لبوابة الواتساب السحابية
    if (typeof window !== 'undefined' && window.location) {
      const { hostname, origin } = window.location;
      addCandidate(`${origin}/whatsapp`);
      addCandidate(`http://${hostname}:3100`);
      if (hostname === 'pharmasystem.net' || hostname.endsWith('.pharmasystem.net') || hostname.includes('169-58-214-20') || hostname.includes('sslip.io')) {
        addCandidate('https://pharmasystem.net/whatsapp');
      }
    }

    // 1. رابط LAN المعلن من تطبيق الويندوز في إعدادات المنظومة (المفضل فوراً لمتصفح الويب والموبايل)
    if (state?.orgSettings?.waServerLanUrl) {
      addCandidate(state.orgSettings.waServerLanUrl);
    }

    // 2. عناوين IP المحفوظة في قاعدة البيانات (مثل http://192.168.1.2:3100)
    const savedIps = state?.orgSettings?.waServerLanIps;
    if (Array.isArray(savedIps)) {
      savedIps.forEach(ipItem => {
        const ipAddr = typeof ipItem === 'string' ? ipItem : ipItem?.address;
        if (ipAddr) {
          addCandidate(ipAddr.startsWith('http') ? ipAddr : `http://${ipAddr}:3100`);
        }
      });
    }

    // 3. رابط مخصص مثبت يدوياً على هذا المتصفح/الجهاز
    if (deviceServerUrl) {
      addCandidate(deviceServerUrl);
    }

    // 4. الرابط المقترح من كروت الشبكة
    if (networkInfo?.suggestedLanUrl) {
      addCandidate(networkInfo.suggestedLanUrl);
    }
    if (networkInfo?.localIps) {
      networkInfo.localIps.forEach(net => {
        if (net?.address) addCandidate(`http://${net.address}:3100`);
      });
    }

    // 5. إذا كان المتصفح يعمل مباشرة على IP الصيدلية المحلي
    if (typeof window !== 'undefined' && window.location?.hostname) {
      const host = window.location.hostname;
      if (isPrivateLanIp(host) && host !== 'localhost' && host !== '127.0.0.1') {
        addCandidate(`http://${host}:3100`);
      }
    }

    // 6. الرابط المعمم في إعدادات المنظومة
    if (state?.orgSettings?.waServerUrl) {
      addCandidate(state.orgSettings.waServerUrl);
    }

    // 7. عناوين الـ IP الشائعة لراوترات الصيدليات للربط المباشر
    ['192.168.1.2', '192.168.1.10', '192.168.1.15', '192.168.1.100', '192.168.0.100', '192.168.1.5', '192.168.1.20'].forEach(ip => {
      addCandidate(`http://${ip}:3100`);
    });

    // 8. فحص 127.0.0.1 كاحتمال أخير فقط عند العمل محلياً (غير مشفر بـ HTTPS أو في الديسكتوب)
    const isHttps = typeof window !== 'undefined' && window.location?.protocol === 'https:';
    if (!isHttps && isDesktop) {
      addCandidate('http://127.0.0.1:3100');
      addCandidate('http://localhost:3100');
    }

    // دالة فحص اتصال سريعة
    const probeServer = async (cleanUrl) => {
      const res = await fetch(`${cleanUrl}/health`, {
        signal: AbortSignal.timeout(1800)
      });
      if (res.ok) {
        const data = await res.json();
        if (data && (data.status === 'ok' || data.success || data.server)) {
          return cleanUrl;
        }
      }
      throw new Error('Unreachable');
    };

    let foundUrl = null;

    // فحص متزامن وسريع لكافة العناوين المرشحة لاكتشاف السيرفر فوراً في ميلي ثانية
    try {
      foundUrl = await Promise.any(candidateUrls.map(u => probeServer(u)));
    } catch {
      foundUrl = null;
    }

    setIsDiscovering(false);

    if (foundUrl) {
      setDeviceServerUrl(foundUrl);
      try {
        localStorage.setItem('PHARMACY_DEVICE_WA_URL', foundUrl);
      } catch { }
      setCustomServerUrl(foundUrl);
      if (showFeedback) {
        showToast?.(`🟢 تم اكتشاف وربط خادم الواتساب بنجاح: ${foundUrl}`);
      }
      fetchWaStatus(true, foundUrl);
      return foundUrl;
    } else {
      if (showFeedback) {
        showToast?.('⚠️ لم يتم العثور على خادم نشط تلقائياً. تأكد من تشغيل الخادم على جهاز الصيدلية الرئيسي.');
      }
      return null;
    }
  }, [isDiscovering, deviceServerUrl, isDesktop, state?.orgSettings?.waServerUrl, state?.orgSettings?.waServerLanUrl, state?.orgSettings?.waServerLanIps, networkInfo, isPrivateLanIp, showToast, fetchWaStatus]);

  // 5. الإرسال المباشر واليدوي عبر WhatsApp Web (Fallback الذكي عند عدم توفر السيرفر)
  const handleDirectWhatsAppWeb = useCallback((emp, customText = '') => {
    const waPhone = getEmpWhatsAppPhone(emp);
    if (!waPhone || waPhone.length < 10) {
      showToast?.('❌ لا يوجد رقم هاتف صالح مسجل لهذا الموظف.');
      return;
    }

    let cleanPhone = waPhone.replace(/\D/g, '');
    if (cleanPhone.startsWith('01') && cleanPhone.length === 11) {
      cleanPhone = '2' + cleanPhone; // كود مصر
    }

    const branchObj = branches.find(b => b.id === emp.branchId);
    const summary = getEmpSummaryData(emp.id);
    const inc = emp?.lastIncrease || (emp?.salaryIncreases && emp.salaryIncreases[emp.salaryIncreases.length - 1]) || {};
    const isPromotion = selectedTemplate?.category === 'promotions';
    const promoData = {
      type: inc.type || 'annual',
      typeLabel: inc.type === 'exceptional' ? 'زيادة استثنائية لكفاءة وتميز' : 'زيادة سنوية دورية',
      effectiveDate: inc.effectiveDate || inc.date,
      rateBefore: inc.rateBefore !== undefined ? inc.rateBefore : (emp?.salary || 0),
      rateAfter: inc.rateAfter !== undefined ? inc.rateAfter : (emp?.salary || 0),
      percentage: inc.percentage,
      decisionNumber: inc.decisionNumber,
      appreciationText: inc.notes,
      includePdf: attachPdfPayslip
    };

    const msgText = customText || (selectedTemplate
      ? populateWhatsAppTemplate(selectedTemplate.text, emp, summary, orgSettings, monthLabel, branchObj?.name, promoData)
      : editableMessage);

    // إذا كان خيار الـ PDF مفعل، نفتح نافذة الطباعة لتنزيل الكشف أو الشهادة كـ PDF
    if (attachPdfPayslip && selectedTemplate?.supportsPdf) {
      try {
        const html = isPromotion
          ? generateSalaryIncreaseCertificateHtml(emp, promoData, orgSettings, branchObj?.name)
          : buildOfficialPayslipDocumentHTML({
              emp,
              month: activeMonth,
              summary,
              branches,
              orgSettings,
              computeEmpSummary,
              state,
              printFitMode: 'single_page',
              forHeadlessPdf: false
            });
        const printWin = window.open('', '_blank', 'width=850,height=900');
        if (printWin) {
          printWin.document.write(html);
          printWin.document.close();
          setTimeout(() => {
            try {
              printWin.focus();
              printWin.print();
            } catch { }
          }, 400);
        }
      } catch { }
    }

    const waWebUrl = `https://web.whatsapp.com/send?phone=${cleanPhone}&text=${encodeURIComponent(msgText)}`;
    window.open(waWebUrl, '_blank');
    showToast?.(`📲 تم فتح محادثة ${getEmpDisplayName(emp)} على WhatsApp Web بنجاح!`);
  }, [branches, getEmpSummaryData, selectedTemplate, orgSettings, monthLabel, editableMessage, attachPdfPayslip, showToast]);

  // جلب فوري لعناوين كروت الشبكة من نظام التشغيل عند فتح الموديل في تطبيق الويندوز
  useEffect(() => {
    if (typeof window !== 'undefined' && window.desktopAPI?.getNetworkInfo) {
      window.desktopAPI.getNetworkInfo().then(info => {
        if (info && info.localIps?.length > 0) {
          setNetworkInfo(info);
        }
      }).catch(() => { });
    }

    if (typeof window !== 'undefined' && window.desktopAPI?.onWhatsAppNetworkInfo) {
      window.desktopAPI.onWhatsAppNetworkInfo(info => {
        if (info && info.localIps?.length > 0) {
          setNetworkInfo(info);
        }
      });
    }
  }, []);

  // في متصفح الويب المحلي فقط (غير مشفر بـ HTTPS): استكشاف تلقائي لخادم الصيدلية على الشبكة المحلية
  useEffect(() => {
    const isHttps = typeof window !== 'undefined' && window.location?.protocol === 'https:';
    if (!isDesktop && !deviceServerUrl && !isHttps) {
      const timer = setTimeout(() => {
        runLanAutoDiscovery(false);
      }, 1200);
      return () => clearTimeout(timer);
    }
  }, [isDesktop, deviceServerUrl, runLanAutoDiscovery]);

  // استرجاع وترقية روابط الـ HTTP القديمة المخزنة تلقائياً عند الدخول بـ HTTPS لمرة واحدة وبشكل آمن
  useEffect(() => {
    if (typeof window !== 'undefined' && window.location?.protocol === 'https:') {
      const currentWaUrl = (state?.orgSettings?.waServerUrl || '').trim();
      const currentLanUrl = (state?.orgSettings?.waServerLanUrl || '').trim();
      const expectedVpsUrl = `${window.location.origin}/whatsapp`;
      if (
        (currentWaUrl && currentWaUrl.startsWith('http:') && !currentWaUrl.includes('/whatsapp')) ||
        (currentLanUrl && (currentLanUrl.startsWith('http:') || currentLanUrl.includes('172.18.') || currentLanUrl.includes('172.17.')) && !currentLanUrl.includes('/whatsapp'))
      ) {
        handleSaveServerUrl(expectedVpsUrl);
      }
    }
  }, [state?.orgSettings?.waServerUrl, state?.orgSettings?.waServerLanUrl]);

  // فحص دوري متكيف وذكي:
  // - عند انتظار مسح الـ QR: فحص سريع كل 2.5 ثانية للالتقاط اللحظي للاقتران فور مسح الباركود
  // - عند الاتصال: فحص هادئ كل 10 ثوانٍ للتأكد من استمرار الجلسة
  useEffect(() => {
    fetchWaStatus(true);
    const pollTime = isWhatsAppPendingPairingStatus(waStatus) ? 2500 : 10000;
    const interval = setInterval(() => {
      fetchWaStatus(true);
    }, pollTime);
    return () => clearInterval(interval);
  }, [fetchWaStatus, waStatus]);

  // طلب رمز اقتران برقم الهاتف لجلسة الإدارة الرئيسية (hr_main)
  const handleRequestPhonePairing = useCallback(async (phone) => {
    const res = await requestSessionPairingCode({
      serverUrl,
      sessionId: 'hr_main',
      phone,
      useDesktopIpc: isDesktop
    });
    if (res?.success) {
      applyStatusSnapshot(res);
    }
    return res;
  }, [serverUrl, isDesktop, applyStatusSnapshot]);

  // إعادة تشغيل خادم الواتساب
  const handleRestartServer = async () => {
    setIsRestarting(true);
    showToast?.('⚡ جاري إعادة تشغيل وتحديث خادم الواتساب في الخلفية...');
    try {
      if (typeof window !== 'undefined' && window.desktopAPI?.restartWhatsAppServer) {
        const res = await window.desktopAPI.restartWhatsAppServer();
        showToast?.(res?.message || 'تمت إعادة تشغيل الخادم بنجاح');
      } else {
        await fetch(`${serverUrl.replace(/\/$/, '')}/api/restart?sessionId=hr_main`, {
          method: 'POST',
          headers: { 'bypass-tunnel-reminder': 'true' },
          signal: AbortSignal.timeout(3000)
        });
        showToast?.('تم إرسال أمر إعادة تشغيل واتساب الإدارة بنجاح');
      }
    } catch (err) {
      console.warn('Restart trigger warning:', err);
    }

    setTimeout(async () => {
      await fetchWaStatus(true);
      setIsRestarting(false);
    }, 2500);
  };

  // تصفير جلسة الواتساب وتوليد رمز QR جديد فوراً بنقرة واحدة
  const handleForceResetServer = async () => {
    let isConfirmed = false;
    if (showConfirm) {
      isConfirmed = await showConfirm({
        title: 'تصفير جلسة الواتساب وتوليد رمز اقتران جديد',
        message: 'هل أنت متأكد من رغبتك في تصفير مفاتيح الجلسة وإعادة توليد رمز QR جديد فوراً؟\n\nيُستخدم هذا الزر في حال حدوث أي تعليق في الاتصال أو الرغبة في الاقتران من جديد.',
        confirmText: 'نعم، تصفير الجلسة وتوليد QR',
        cancelText: 'إلغاء',
        type: 'danger',
        icon: '⚡'
      });
    } else {
      isConfirmed = window.confirm('هل أنت متأكد من رغبتك في تصفير مفاتيح الجلسة وإعادة توليد رمز QR جديد فوراً؟');
    }
    if (!isConfirmed) return;

    setIsRestarting(true);
    showToast?.('⚡ جاري تصفير الجلسة وتوليد رمز اقتران جديد في الخلفية...');
    try {
      if (typeof window !== 'undefined' && window.desktopAPI?.forceResetWhatsAppServer) {
        const res = await window.desktopAPI.forceResetWhatsAppServer();
        showToast?.(res?.message || 'تم تصفير الجلسة بنجاح');
      } else {
        await fetch(`${serverUrl.replace(/\/$/, '')}/api/force-reset?sessionId=hr_main`, {
          method: 'POST',
          headers: { 'bypass-tunnel-reminder': 'true' },
          signal: AbortSignal.timeout(4000)
        });
        showToast?.('تم إرسال أمر التصفير وإعادة التوليد بنجاح');
      }
      setWaStatus('CONNECTING');
      setWaPhone('');
      setWaLiveQr('');
      setWaPairingInfo({ pairingCode: '', pairingCodeFormatted: '', pairingPhone: '', pairingExpiresAt: null });
    } catch (err) {
      console.warn('Force reset error:', err);
    }

    setTimeout(async () => {
      await fetchWaStatus(true);
      setIsRestarting(false);
    }, 1800);
  };

  // تغيير رقم الواتساب المقترن وفك الارتباط لتوليد رمز QR جديد
  const handleChangeConnectedNumber = async () => {
    const currentPhoneDisplay = waPhone ? `(+${waPhone})` : '';
    let isConfirmed = false;
    if (showConfirm) {
      isConfirmed = await showConfirm({
        title: 'تغيير رقم الواتساب المقترن',
        message: `هل أنت متأكد من رغبتك في تغيير رقم الواتساب المقترن ${currentPhoneDisplay}؟\n\nسيتم إلغاء اقتران الهاتف الحالي وتوليد رمز QR جديد لربط الهاتف الجديد فوراً.`,
        confirmText: 'نعم، فك الارتباط وتغيير الرقم',
        cancelText: 'إلغاء وتراجع',
        type: 'danger',
        icon: '📱'
      });
    } else {
      isConfirmed = window.confirm(
        `هل أنت متأكد من رغبتك في تغيير رقم الواتساب المقترن ${currentPhoneDisplay}؟\n\n` +
        `سيتم إلغاء اقتران الهاتف الحالي وتوليد رمز QR جديد لربط الهاتف الجديد فوراً.`
      );
    }
    if (!isConfirmed) return;

    setIsChangingNumber(true);
    showToast?.('⏳ جاري تسجيل الخروج وفك ارتباط الرقم الحالي...');

    try {
      if (typeof window !== 'undefined' && window.desktopAPI?.logoutWhatsAppServer) {
        await window.desktopAPI.logoutWhatsAppServer();
      } else {
        await fetch(`${serverUrl.replace(/\/$/, '')}/api/logout?sessionId=hr_main`, {
          method: 'POST',
          headers: { 'bypass-tunnel-reminder': 'true' },
          signal: AbortSignal.timeout(4000)
        });
      }

      setWaStatus('DISCONNECTED');
      setWaPhone('');
      setWaLiveQr('');
      setWaPairingInfo({ pairingCode: '', pairingCodeFormatted: '', pairingPhone: '', pairingExpiresAt: null });
      showToast?.('🔄 تم فك الارتباط بنجاح، جاري توليد وتجهيز رمز الـ QR الجديد...');
    } catch (err) {
      console.warn('Logout WhatsApp error:', err);
      showToast?.('⚠️ حدث خطأ أثناء فك الارتباط، جاري التحقق من الخادم...');
    }

    // استطلاع دوري وسريع للحصول على رمز الـ QR الجديد
    let attempts = 0;
    const pollInterval = setInterval(async () => {
      attempts++;
      try {
        const res = await fetch(`${serverUrl.replace(/\/$/, '')}/api/status`, {
          headers: { 'bypass-tunnel-reminder': 'true' },
          signal: AbortSignal.timeout(2500)
        });
        if (res.ok) {
          const data = await res.json();
          applyStatusSnapshot(data);

          if (data.status === 'QR_READY' && data.qrCodeDataUrl) {
            clearInterval(pollInterval);
            setIsChangingNumber(false);
            showToast?.('✨ رمز الـ QR الجديد جاهز الآن! امسح الرمز من هاتفك الجديد.');
            return;
          } else if (data.status === 'CONNECTED') {
            clearInterval(pollInterval);
            setIsChangingNumber(false);
            return;
          }
        }
      } catch { }

      if (attempts >= 12) {
        clearInterval(pollInterval);
        setIsChangingNumber(false);
        fetchWaStatus(true);
      }
    }, 1500);
  };

  // ── تحميل أداة تشغيل خادم الواتساب الاحترافية (تفتح واجهة ويندوز مباشرة بدون أي نوافذ سوداء) ──
  const handleDownloadBackupScript = useCallback(() => {
    try {
      const link = document.createElement('a');
      link.href = '/scripts/تشغيل_خادم_الواتساب_احتياطي.exe';
      link.download = 'تشغيل_خادم_الواتساب_احتياطي.exe';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      showToast?.('📥 تم تنزيل أداة تشغيل خادم الواتساب الاحترافية بنجاح (نافذة رسومية مباشرة بدون أي شاشة سوداء)!');
    } catch (e) {
      showToast?.('تعذر التنزيل: ' + (e?.message || 'خطأ غير معروف'));
    }
  }, [showToast]);

  // توليد PDF Base64 لموظف معين سواء عبر تطبيق الديسكتوب أو خادم الواتساب المحلي مع إعادة المحاولة
  const generateEmpPdfBase64 = async (emp, summary, htmlInput) => {
    if (!attachPdfPayslip) return null;

    const html = htmlInput || buildOfficialPayslipDocumentHTML({
      emp,
      month: activeMonth,
      summary,
      branches,
      orgSettings,
      computeEmpSummary,
      state,
      printFitMode: 'single_page',
      forHeadlessPdf: true
    });

    // 1. أولوية استخدام Electron IPC في تطبيق سطح المكتب (مع إعادة محاولة عند الفشل العابر)
    if (typeof window !== 'undefined' && window.desktopAPI?.generatePdfBase64) {
      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          const res = await window.desktopAPI.generatePdfBase64(html);
          if (res?.success && res.pdfBase64) {
            return res.pdfBase64;
          }
        } catch (err) {
          console.warn(`Desktop PDF generation error (attempt ${attempt}) for emp:`, emp.name, err);
        }
      }
    }

    // 2. التحويل السريع عبر خادم الواتساب المحلي/السحابي (مع إعادة محاولة تلقائية)
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const res = await fetch(`${serverUrl.replace(/\/$/, '')}/api/render-pdf`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'bypass-tunnel-reminder': 'true' },
          body: JSON.stringify({ html })
        });
        if (res.ok) {
          const data = await res.json();
          if (data?.success && data.pdfBase64) {
            return data.pdfBase64;
          }
        }
      } catch (err) {
        console.warn(`Server render-pdf error (attempt ${attempt}) for emp:`, emp.name, err);
      }
      await new Promise((r) => setTimeout(r, 350));
    }

    return null;
  };

  // الاشتراك في التحديث اللحظي لخط أنابيب إرسال كشوف الرواتب PDF عبر Socket.IO
  useEffect(() => {
    const socket = getSocket();
    if (!socket) return;
    const onBatchProgress = (payload) => {
      if (!payload?.batchId) return;
      setActiveBatchProgress((prev) => {
        if (prev && prev.batchId && prev.batchId !== payload.batchId && prev.status === 'RUNNING') {
          return prev;
        }
        return payload;
      });
    };
    socket.on('payroll_wa:batch_progress', onBatchProgress);
    return () => {
      socket.off('payroll_wa:batch_progress', onBatchProgress);
    };
  }, []);

  const handleRetryFailedPayrollBatch = async () => {
    if (!activeBatchProgress?.batchId) return;
    setIsRetryingFailedBatch(true);
    try {
      const resp = await fetch(`/api/payroll/whatsapp-dispatch/${activeBatchProgress.batchId}/retry-failed`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${localStorage.getItem('app_auth_token') || ''}`,
          'X-App-Role': localStorage.getItem('app_auth_role') || 'owner'
        }
      });
      const data = await resp.json().catch(() => ({}));
      if (resp.ok && data.success && data.batchId) {
        showToast?.(`🔄 بدأت إعادة إرسال ${data.totalCount} رسالة فاشلة بالمحرك السريع!`);
      } else {
        showToast?.(`⚠️ تعذر إعادة الإرسال: ${data.error || 'خطأ في الخادم'}`);
      }
    } finally {
      setIsRetryingFailedBatch(false);
    }
  };

  // بدء عملية الإرسال (خط أنابيب الخادم السريع مع Fallback تلقائي لوضع سطح المكتب المحلي)
  const handleSendBroadcast = async (e) => {
    e.preventDefault();

    if (waStatus !== 'CONNECTED') {
      showToast?.('⚠️ خادم الواتساب غير مقترن بالهاتف حالياً. يرجى مسح رمز الـ QR أدناه أولاً لربط واتساب.');
      return;
    }

    const targetList = targetEmpId
      ? filteredEmployees.filter(emp => emp.id === targetEmpId)
      : filteredEmployees;

    const validRecipients = targetList.filter(emp => {
      const waNum = getEmpWhatsAppPhone(emp);
      return waNum && waNum.length >= 10;
    });

    if (validRecipients.length === 0) {
      showToast?.('❌ لا يوجد موظفون محددون يمتلكون أرقام هواتف صالحة مسجلة للواتساب.');
      return;
    }

    setIsSending(true);
    setSendProgressText(`جاري تجهيز بيانات ${validRecipients.length} موظف للإرسال السريع...`);

    try {
      const shouldAttachPdf = Boolean(attachPdfPayslip && selectedTemplate?.supportsPdf);
      const isPromotion = selectedTemplate?.category === 'promotions';
      const stateVer = state?.version || state?.updatedAt || '1';

      const preparedItems = validRecipients.map((emp) => {
        const branchObj = branches.find(b => b.id === emp.branchId);
        const summary = getEmpSummaryData(emp.id);

        const inc = emp?.lastIncrease || (emp?.salaryIncreases && emp.salaryIncreases[emp.salaryIncreases.length - 1]) || {};
        const promoData = {
          type: inc.type || 'annual',
          typeLabel: inc.type === 'exceptional' ? 'زيادة استثنائية لكفاءة وتميز' : 'زيادة سنوية دورية',
          effectiveDate: inc.effectiveDate || inc.date,
          rateBefore: inc.rateBefore !== undefined ? inc.rateBefore : (emp?.salary || 0),
          rateAfter: inc.rateAfter !== undefined ? inc.rateAfter : (emp?.salary || 0),
          percentage: inc.percentage,
          decisionNumber: inc.decisionNumber,
          appreciationText: inc.notes,
          includePdf: attachPdfPayslip
        };

        let msgBody = editableMessage;
        if (selectedTemplate) {
          msgBody = populateWhatsAppTemplate(
            selectedTemplate.text,
            emp,
            summary,
            orgSettings,
            monthLabel,
            branchObj?.name,
            promoData
          );
        }

        let pdfHtml = null;
        if (shouldAttachPdf) {
          pdfHtml = isPromotion
            ? generateSalaryIncreaseCertificateHtml(emp, promoData, orgSettings, branchObj?.name)
            : buildOfficialPayslipDocumentHTML({
                emp,
                month: activeMonth,
                summary,
                branches,
                orgSettings,
                computeEmpSummary,
                state,
                printFitMode: 'single_page',
                forHeadlessPdf: true
              });
        }

        const empWaPhone = getEmpWhatsAppPhone(emp);
        const fileName = isPromotion
          ? `شهادة_زيادة_راتب_${getEmpDisplayName(emp).replace(/\s+/g, '_')}_${(emp.code || 'EMP')}.pdf`
          : `كشف_مرتب_${getEmpDisplayName(emp).replace(/\s+/g, '_')}_${activeMonth}.pdf`;

        return {
          emp,
          summary,
          empId: emp.id,
          empName: getEmpDisplayName(emp),
          phone: empWaPhone,
          message: msgBody,
          pdfHtml,
          requirePdf: shouldAttachPdf,
          fileName,
          cacheKey: `${isPromotion ? 'promo' : 'payslip'}_${activeMonth}_${emp.id}_v${stateVer}`
        };
      });

      // 1. المسار الفائق السرعة عبر الخادم (Warm Chromium Pool + Redis Cache + Pipelined Lookahead + Live Socket Tracker)
      let pipelineDispatched = false;
      const canUseBackendPipeline = !isDesktop || isVpsServer;
      if (canUseBackendPipeline) {
        try {
          setSendProgressText(`جاري تمرير ${preparedItems.length} كشفاً لمحرك الخادم المتوازي...`);
          const pipelineResp = await fetch('/api/payroll/whatsapp-dispatch', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${localStorage.getItem('app_auth_token') || ''}`,
              'X-App-Role': localStorage.getItem('app_auth_role') || 'owner'
            },
            body: JSON.stringify({
              sessionId: 'hr_main',
              cycleMonth: activeMonth,
              templateId: selectedTemplateId,
              items: preparedItems.map(({ emp, summary, ...rest }) => rest)
            })
          });

          if (pipelineResp.ok) {
            const pData = await pipelineResp.json().catch(() => ({}));
            if (pData?.success && pData.batchId) {
              pipelineDispatched = true;
              setActiveBatchProgress({
                batchId: pData.batchId,
                sessionId: 'hr_main',
                cycleMonth: activeMonth,
                totalCount: pData.totalCount || preparedItems.length,
                sentCount: 0,
                failedCount: 0,
                cacheHits: 0,
                avgRenderMs: 0,
                status: 'RUNNING',
                items: preparedItems.map((it, idx) => ({
                  index: idx,
                  empId: it.empId,
                  empName: it.empName,
                  phone: it.phone,
                  status: 'QUEUED'
                }))
              });
              showToast?.(`⚡ بدأت معالجة وإرسال ${pData.totalCount || preparedItems.length} رسالة بالمحرك السريع (توليد متوازٍ + كاش ذكي)!`);
            }
          } else if (pipelineResp.status === 503) {
            const errJson = await pipelineResp.json().catch(() => ({}));
            showToast?.(`⚠️ ${errJson.error || 'خادم الواتساب غير متصل'}`);
            return;
          }
        } catch (pipeErr) {
          console.warn('[Payroll Pipeline Fallback]:', pipeErr.message);
        }
      }

      if (pipelineDispatched) {
        return;
      }

      // 2. Fallback للمحرك المحلي (Electron Offline أو اتصال مباشر بالبوابة 3100)
      const messagesPayload = [];
      for (let i = 0; i < preparedItems.length; i++) {
        const it = preparedItems[i];
        let pdfBase64 = null;
        if (it.requirePdf && it.pdfHtml && typeof window !== 'undefined' && window.desktopAPI?.generatePdfBase64) {
          setSendProgressText(`توليد مستند PDF (${i + 1}/${preparedItems.length}): ${it.empName}...`);
          pdfBase64 = await generateEmpPdfBase64(it.emp, it.summary, it.pdfHtml);
        }
        messagesPayload.push({
          empId: it.empId,
          phone: it.phone,
          message: it.message,
          empName: it.empName,
          pdfBase64,
          pdfHtml: pdfBase64 ? null : it.pdfHtml,
          requirePdf: it.requirePdf,
          fileName: it.fileName
        });
      }

      const BATCH_SIZE = 15;
      let totalAccepted = 0;
      for (let start = 0; start < messagesPayload.length; start += BATCH_SIZE) {
        const batch = messagesPayload.slice(start, start + BATCH_SIZE);
        setSendProgressText(`جاري تمرير الدفعة (${Math.floor(start / BATCH_SIZE) + 1}/${Math.ceil(messagesPayload.length / BATCH_SIZE)}) لخادم الواتساب...`);

        const res = await fetch(`${serverUrl.replace(/\/$/, '')}/api/send-bulk`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'bypass-tunnel-reminder': 'true' },
          body: JSON.stringify({ sessionId: 'hr_main', messages: batch })
        });

        if (res.ok) {
          totalAccepted += batch.length;
        } else {
          const errData = await res.json().catch(() => ({}));
          showToast?.(`❌ فشل بدء الإرسال للدفعة: ${errData.error || 'خطأ في استجابة السيرفر'}`);
        }
      }

      if (totalAccepted > 0) {
        showToast?.(`🚀 بدأ إرسال ${totalAccepted} رسالة بنجاح عبر الواتساب (توليد متدفق على البوابة)!`);
      }
    } catch (err) {
      console.error('Send broadcast error:', err);
      showToast?.('❌ تعذر إتمام الإرسال، تأكد من تشغيل خادم الواتساب.');
    } finally {
      setIsSending(false);
      setSendProgressText('');
    }
  };

  return (
    <div className="bylaws-card" style={{ fontFamily: "system-ui, -apple-system, sans-serif" }}>
      {/* ── الرأس التعريفي ─────────────────────────────────────────────────── */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px', flexWrap: 'wrap', gap: '12px' }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
            <h2 style={{ margin: 0, color: 'var(--text)', fontSize: '22px', fontWeight: 800 }}>
              💬 مركز مراسلات الواتساب الذكي (WhatsApp Center)
            </h2>
            <span style={{
              fontSize: '11px',
              fontWeight: '800',
              padding: '3px 10px',
              borderRadius: '12px',
              background: '#ecfdf5',
              color: '#065f46',
              border: '1px solid #a7f3d0'
            }}>
              🏢 جلسة واتساب الإدارة العامة والرواتب (hr_main)
            </span>
          </div>
          <p style={{ margin: '4px 0 0 0', color: 'var(--muted)', fontSize: '13.5px' }}>
            كشوفات المرتبات التفصيلية مع ملف PDF معتمد، رسائل التهنئة، وإشعارات الدوام التلقائية على مدار 24 ساعة
          </p>
        </div>

        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
          {/* زر الاستكشاف التلقائي لشبكة الصيدلية */}
          <button
            type="button"
            className="btn"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
              fontSize: '13px',
              fontWeight: 700,
              padding: '9px 14px',
              borderRadius: '10px',
              border: '1px solid #10b981',
              background: '#ecfdf5',
              color: '#065f46',
              cursor: isDiscovering ? 'wait' : 'pointer',
              transition: 'all 0.2s ease'
            }}
            onClick={() => runLanAutoDiscovery(true)}
            disabled={isDiscovering}
            title="فحص واكتشاف خوادم الواتساب المتاحة في شبكة الصيدلية تلقائياً والربط معها فوراً"
          >
            <RefreshCw style={{ width: '14px', height: '14px' }} className={isDiscovering ? 'animate-spin' : ''} />
            <span>{isDiscovering ? 'جاري الفحص...' : '🔍 استكشاف تلقائي للشبكة'}</span>
          </button>

          {/* زر إعدادات ربط الأجهزة والموبايلات */}
          <button
            type="button"
            className="btn"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '8px',
              fontSize: '13px',
              fontWeight: 700,
              padding: '9px 16px',
              borderRadius: '10px',
              border: '1px solid var(--border)',
              background: showNetworkModal ? '#2563eb' : 'var(--surface)',
              color: showNetworkModal ? '#fff' : 'var(--text)',
              cursor: 'pointer',
              boxShadow: '0 2px 5px rgba(0,0,0,0.05)',
              transition: 'all 0.2s ease'
            }}
            onClick={() => setShowNetworkModal(!showNetworkModal)}
          >
            <Network style={{ width: '16px', height: '16px', color: showNetworkModal ? '#fff' : '#2563eb' }} />
            <span>🌐 ربط الأجهزة والموبايلات (IP الشبكة)</span>
          </button>
        </div>
      </div>

      {/* ── بطاقة تفعيل وتعميم خدمة الواتساب للهواتف المحمولة (Mobile LAN Gateway) ── */}
      <div style={{
        background: isLanActive
          ? 'linear-gradient(135deg, rgba(16, 185, 129, 0.08) 0%, rgba(5, 150, 105, 0.03) 100%)'
          : 'linear-gradient(135deg, rgba(59, 130, 246, 0.08) 0%, rgba(37, 99, 235, 0.03) 100%)',
        border: `1.5px solid ${isLanActive ? '#10b981' : '#3b82f6'}`,
        borderRadius: '14px',
        padding: '16px 20px',
        marginBottom: '20px',
        boxShadow: '0 4px 15px rgba(0,0,0,0.04)',
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: '14px'
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
          <div style={{
            width: '46px',
            height: '46px',
            borderRadius: '12px',
            background: isLanActive ? 'linear-gradient(135deg, #10b981, #059669)' : 'linear-gradient(135deg, #3b82f6, #2563eb)',
            color: '#fff',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontSize: '22px',
            boxShadow: isLanActive ? '0 4px 12px rgba(16, 185, 129, 0.3)' : '0 4px 12px rgba(59, 130, 246, 0.3)'
          }}>
            <Smartphone style={{ width: '22px', height: '22px' }} />
          </div>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
              <h4 style={{ margin: 0, fontSize: '15.5px', fontWeight: 800, color: 'var(--text)' }}>
                {isVpsServer ? 'بوابة تشغيل الواتساب السحابية (VPS 24/7)' : 'بوابة تشغيل الواتساب على الهواتف والموبايلات (IP الشبكة)'}
              </h4>
              {isVpsServer ? (
                <span style={{ fontSize: '11.5px', background: '#d1fae5', color: '#065f46', padding: '3px 9px', borderRadius: '6px', fontWeight: 800 }}>
                  🟢 خادم سحابي VPS يعمل 24/7 لجميع الأجهزة
                </span>
              ) : isLanActive ? (
                <span style={{ fontSize: '11.5px', background: '#d1fae5', color: '#065f46', padding: '3px 9px', borderRadius: '6px', fontWeight: 800 }}>
                  🟢 مفعل ومعمم للهواتف بالصيدلية
                </span>
              ) : (
                <span style={{ fontSize: '11.5px', background: '#fef3c7', color: '#92400e', padding: '3px 9px', borderRadius: '6px', fontWeight: 800 }}>
                  🟡 بحاجة للتفعيل لربط الموبايلات
                </span>
              )}
            </div>
            <div style={{ fontSize: '12.5px', color: 'var(--muted)', marginTop: '5px', display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
              <span>{isVpsServer ? 'عنوان خادم الـ VPS المخصص للهواتف والأجهزة:' : 'عنوان الخادم المخصص للهواتف:'}</span>
              <code style={{ background: 'rgba(37, 99, 235, 0.08)', color: '#1d4ed8', padding: '2px 8px', borderRadius: '6px', fontWeight: 800, direction: 'ltr', fontSize: '13px' }}>
                {primaryLanUrl}
              </code>
              <span style={{ opacity: 0.8 }}>
                {isVpsServer ? '(يعمل على مدار الساعة لجميع الموبايلات والأجهزة دون الحاجة لتشغيل أي كمبيوتر بالصيدلية)' : '(يتصل به أي موبايل أو جهاز على نفس راوتر الصيدلية)'}
              </span>
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
          <button
            type="button"
            className="btn"
            style={{
              background: isLanActive || isVpsServer ? '#059669' : '#2563eb',
              color: '#ffffff',
              fontWeight: '800',
              fontSize: '13px',
              padding: '8px 16px',
              borderRadius: '8px',
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
              boxShadow: '0 2px 8px rgba(0,0,0,0.12)',
              cursor: 'pointer'
            }}
            onClick={handleActivateMobileIp}
            title="تثبيت وتعميم هذا الخادم لكي تتعرف عليه جميع الهواتف تلقائياً"
          >
            <Wifi style={{ width: '15px', height: '15px' }} />
            <span>{isVpsServer ? '⚡ تعميم سيرفر الـ VPS للهواتف' : isLanActive ? '⚡ تحديث وتعميم IP الهواتف' : '⚡ تفعيل وتعميم هذا الـ IP للهواتف الآن'}</span>
          </button>

          {!isVpsServer && (
            <button
              type="button"
              className="btn"
              style={{
                background: '#7c3aed',
                color: '#ffffff',
                fontWeight: '800',
                fontSize: '13px',
                padding: '8px 14px',
                borderRadius: '8px',
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
                boxShadow: '0 2px 8px rgba(124, 58, 237, 0.25)',
                cursor: 'pointer'
              }}
              onClick={handleSwitchToVpsServer}
              title="التبديل فوراً إلى سيرفر الـ VPS السحابي ليعمل 24 ساعة دون توقف"
            >
              <Smartphone style={{ width: '15px', height: '15px' }} />
              <span>⚡ التبديل لسيرفر VPS (24 ساعة)</span>
            </button>
          )}


          <button
            type="button"
            className="btn"
            style={{
              background: '#0284c7',
              color: '#ffffff',
              fontWeight: 700,
              fontSize: '12.5px',
              padding: '8px 14px',
              borderRadius: '8px',
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
              boxShadow: '0 2px 8px rgba(2, 132, 199, 0.25)',
              cursor: 'pointer'
            }}
            onClick={handleDownloadBackupScript}
            title="تنزيل أداة تشغيل خادم الواتساب احتياطياً لتشغيله بنقرة واحدة على أي جهاز لا يتوفر به تطبيق الويندوز"
          >
            <Download style={{ width: '14px', height: '14px' }} />
            <span>📥 تنزيل أداة تشغيل السيرفر (احتياطي)</span>
          </button>
        </div>
      </div>

      {/* مودال باركود الربط المباشر للهواتف */}
      {showMobileQrModal && (
        <div style={{
          position: 'fixed',
          top: 0, left: 0, right: 0, bottom: 0,
          background: 'rgba(0,0,0,0.6)',
          backdropFilter: 'blur(4px)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 99999,
          padding: '20px'
        }} onClick={() => setShowMobileQrModal(false)}>
          <div style={{
            background: 'var(--surface)',
            borderRadius: '16px',
            padding: '24px',
            maxWidth: '420px',
            width: '100%',
            textAlign: 'center',
            boxShadow: '0 20px 40px rgba(0,0,0,0.3)',
            border: '1px solid var(--border)'
          }} onClick={e => e.stopPropagation()}>
            <h3 style={{ margin: '0 0 8px 0', fontSize: '18px', fontWeight: 800, color: 'var(--text)' }}>
              📱 مسح كود الاتصال بالهاتف
            </h3>
            <p style={{ margin: '0 0 16px 0', fontSize: '13px', color: 'var(--muted)' }}>
              افتح كاميرا الهاتف أو قارئ الباركود وامسح الرمز لفتح المنظومة وربط خادم الواتساب فوراً
            </p>
            {mobileQrDataUrl && (
              <div style={{ background: '#fff', padding: '16px', borderRadius: '12px', display: 'inline-block', marginBottom: '14px', boxShadow: '0 4px 12px rgba(0,0,0,0.08)' }}>
                <img src={mobileQrDataUrl} alt="Mobile Connect QR" style={{ width: '220px', height: '220px', display: 'block' }} />
              </div>
            )}
            <div style={{ fontSize: '12.5px', color: 'var(--muted)', wordBreak: 'break-all', direction: 'ltr', background: 'var(--bg)', padding: '8px 12px', borderRadius: '8px', marginBottom: '16px' }}>
              <code>{primaryLanUrl}</code>
            </div>
            <button
              type="button"
              className="btn btn-primary"
              style={{ width: '100%', padding: '10px', fontSize: '14px', fontWeight: 800, borderRadius: '8px' }}
              onClick={() => setShowMobileQrModal(false)}
            >
              تم، إغلاق
            </button>
          </div>
        </div>
      )}

      {/* ── لوحة معلومات وإعدادات ربط الأجهزة والموبايلات ──────────────────────── */}
      {showNetworkModal && (
        <div style={{
          background: 'var(--surface)',
          border: '1.5px solid #3b82f6',
          borderRadius: '14px',
          padding: '18px 20px',
          marginBottom: '22px',
          boxShadow: '0 8px 24px rgba(59, 130, 246, 0.08)'
        }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '10px', marginBottom: '14px' }}>
            <div>
              <h4 style={{ margin: '0 0 4px 0', fontSize: '16px', fontWeight: 800, color: '#1d4ed8', display: 'flex', alignItems: 'center', gap: '8px' }}>
                <Globe style={{ width: '18px', height: '18px' }} />
                إعدادات الربط وعناوين خادم الواتساب للأجهزة الأخرى
              </h4>
              <p style={{ margin: 0, fontSize: '13px', color: 'var(--muted)' }}>
                لكي تتمكن الهواتف والأجهزة الأخرى داخل الصيدلية من الاتصال بسيرفر الواتساب دون حظر
              </p>
            </div>
            <button
              type="button"
              className="btn btn-ghost"
              style={{ fontSize: '12.5px', padding: '4px 10px' }}
              onClick={() => setShowNetworkModal(false)}
            >
              ✕ إغلاق
            </button>
          </div>

          {/* تنبيه أمان الاتصال المشفر عبر HTTPS */}
          {typeof window !== 'undefined' && window.location?.protocol === 'https:' && (
            <div style={{
              background: 'rgba(16, 185, 129, 0.08)',
              border: '1px solid rgba(16, 185, 129, 0.3)',
              borderRadius: '10px',
              padding: '10px 14px',
              marginBottom: '14px',
              fontSize: '12.5px',
              display: 'flex',
              alignItems: 'center',
              gap: '8px'
            }}>
              <span style={{ color: '#065f46' }}>
                🔒 <strong>اتصال مشفر وآمن (HTTPS):</strong> خادم الواتساب المدمج يعمل عبر نفس النطاق السحابي المشفر (/whatsapp) بدون أي حظر أمني لكافة الهواتف وأجهزة الصيدلية.
              </span>
            </div>
          )}

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '14px', marginBottom: '16px' }}>
            {/* بطاقة الرابط النشط حالياً */}
            <div style={{ background: 'rgba(59, 130, 246, 0.04)', border: '1px solid rgba(59, 130, 246, 0.2)', padding: '12px 14px', borderRadius: '10px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px', flexWrap: 'wrap', gap: '6px' }}>
                <span style={{ fontSize: '12px', fontWeight: 700, color: 'var(--muted)' }}>
                  الرابط النشط حالياً على هذا الجهاز:
                </span>
                {isDesktop ? (
                  <span style={{ fontSize: '11px', background: '#dbeafe', color: '#1e40af', padding: '3px 9px', borderRadius: '6px', fontWeight: 800 }}>
                    🖥️ تطبيق الويندوز (اتصال محلي داخلي 127.0.0.1)
                  </span>
                ) : (
                  <span style={{ fontSize: '11px', background: '#d1fae5', color: '#065f46', padding: '3px 9px', borderRadius: '6px', fontWeight: 800 }}>
                    🌐 متصفح الويب (عبر شبكة الصيدلية LAN)
                  </span>
                )}
              </div>
              <code style={{ fontSize: '14px', fontWeight: 800, color: '#1e40af', direction: 'ltr', display: 'inline-block' }}>
                {serverUrl}
              </code>
            </div>

            {/* بطاقة العناوين المقترحة للشبكة المحلية (دائمة الظهور ولا تختفي أبداً) */}
            {(() => {
              let localIps = [];
              if (networkInfo?.localIps && networkInfo.localIps.length > 0) {
                localIps = networkInfo.localIps;
              } else if (Array.isArray(state?.orgSettings?.waServerLanIps) && state.orgSettings.waServerLanIps.length > 0) {
                localIps = state.orgSettings.waServerLanIps;
              } else if (state?.orgSettings?.waServerLanUrl) {
                localIps = [state.orgSettings.waServerLanUrl];
              }

              if (localIps.length > 0) {
                return (
                  <div style={{ background: 'rgba(16, 185, 129, 0.05)', border: '1px solid rgba(16, 185, 129, 0.25)', padding: '12px 14px', borderRadius: '10px' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
                      <span style={{ fontSize: '12px', fontWeight: 700, color: '#047857' }}>
                        {isDesktop
                          ? 'عناوين IP لهذا الجهاز لربط الموبايل والأجهزة الأخرى (LAN):'
                          : 'عنوان خادم الصيدلية المكتشف على الشبكة المحلية (LAN):'}
                      </span>
                      <button
                        type="button"
                        className="btn btn-ghost"
                        style={{ fontSize: '11px', padding: '2px 6px', color: '#047857' }}
                        onClick={() => runLanAutoDiscovery(true)}
                        title="إعادة فحص وتحديث عناوين الشبكة"
                      >
                        <RefreshCw style={{ width: '12px', height: '12px' }} className={isDiscovering ? 'animate-spin' : ''} />
                        <span>تحديث</span>
                      </button>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                      {localIps.map((net, idx) => {
                        const lanUrl = typeof net === 'string'
                          ? (net.startsWith('http') ? net : `http://${net}:3100`)
                          : (net?.address ? `http://${net.address}:${networkInfo?.port || 3100}` : (net?.url || ''));
                        if (!lanUrl) return null;
                        return (
                          <div key={idx} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
                            <code style={{ fontSize: '13px', fontWeight: 700, color: '#065f46', direction: 'ltr' }}>
                              {lanUrl}
                            </code>
                            <div style={{ display: 'flex', gap: '4px' }}>
                              <button
                                type="button"
                                className="btn btn-ghost"
                                style={{ fontSize: '11px', padding: '3px 8px' }}
                                onClick={() => {
                                  navigator.clipboard?.writeText(lanUrl);
                                  showToast?.('تم نسخ الرابط بنجاح');
                                }}
                                title="نسخ الرابط"
                              >
                                <Copy style={{ width: '12px', height: '12px' }} />
                              </button>
                              <button
                                type="button"
                                className="btn"
                                style={{ background: '#059669', color: '#fff', fontSize: '11px', padding: '3px 8px', fontWeight: 700, borderRadius: '6px' }}
                                onClick={() => handleSaveDeviceServerUrl(lanUrl)}
                                title="تثبيت هذا الرابط لهذا الجهاز فقط"
                              >
                                📌 استخدام
                              </button>
                              <button
                                type="button"
                                className="btn"
                                style={{ background: '#1e40af', color: '#fff', fontSize: '11px', padding: '3px 8px', fontWeight: 700, borderRadius: '6px' }}
                                onClick={() => handleSaveServerUrl(lanUrl)}
                                title="تعميم هذا الرابط على كل أجهزة وموبايلات الصيدلية تلقائياً"
                              >
                                ⚡ تعميم
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              }

              return (
                <div style={{ background: 'rgba(245, 158, 11, 0.05)', border: '1px dashed #f59e0b', padding: '12px 14px', borderRadius: '10px' }}>
                  <span style={{ fontSize: '12px', fontWeight: 700, color: '#b45309', display: 'block', marginBottom: '4px' }}>
                    {isDesktop ? 'عناوين IP الشبكة المحلية (LAN):' : 'خادم الصيدلية على الشبكة المحلية (LAN):'}
                  </span>
                  <p style={{ margin: '0 0 8px', fontSize: '11.5px', color: 'var(--muted)' }}>
                    {isDesktop
                      ? 'لم يتم استكشاف كروت الشبكة تلقائياً بعد.'
                      : 'لم يتم العثور على خادم الصيدلية تلقائياً بعد. تأكد من تشغيل تطبيق الصيدلية على جهاز السيرفر الرئيسي.'}
                  </p>
                  <button
                    type="button"
                    className="btn"
                    style={{ background: '#059669', color: '#fff', fontSize: '11.5px', padding: '5px 10px', fontWeight: 700, borderRadius: '6px' }}
                    onClick={() => runLanAutoDiscovery(true)}
                    disabled={isDiscovering}
                  >
                    <RefreshCw style={{ width: '12px', height: '12px', marginRight: '4px' }} className={isDiscovering ? 'animate-spin' : ''} />
                    <span>{isDiscovering ? 'جاري الفحص...' : '🔍 فحص واستكشاف خادم الصيدلية الآن'}</span>
                  </button>
                </div>
              );
            })()}
          </div>

          {/* حقل تخصيص وحفظ الرابط */}
          <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
            <span style={{ fontSize: '13px', fontWeight: 700 }}>رابط مخصص:</span>
            <input
              type="text"
              value={customServerUrl}
              onChange={(e) => setCustomServerUrl(e.target.value)}
              placeholder="مثال: http://192.168.1.15:3100 أو https://xxxx.loca.lt"
              style={{
                flex: '1 1 240px',
                padding: '8px 12px',
                borderRadius: '8px',
                border: '1px solid var(--border)',
                direction: 'ltr',
                textAlign: 'left',
                fontSize: '13px'
              }}
            />
            <button
              type="button"
              className="btn"
              style={{ padding: '8px 14px', fontSize: '12.5px', fontWeight: 700, background: '#059669', color: '#fff', borderRadius: '8px' }}
              onClick={() => handleSaveDeviceServerUrl(customServerUrl)}
              title="تثبيت هذا الرابط لهذا الجهاز / المتصفح فقط دون التأثير على بقية الأجهزة"
            >
              📌 حفظ لهذا الجهاز فقط
            </button>
            <button
              type="button"
              className="btn btn-primary"
              style={{ padding: '8px 14px', fontSize: '12.5px', fontWeight: 700 }}
              onClick={() => handleSaveServerUrl(customServerUrl)}
              title="تعميم هذا الرابط على جميع أجهزة المنظومة كخادم افتراضي"
            >
              🌐 تعميم لكافة المنظومة
            </button>
            {(Boolean(deviceServerUrl) || Boolean(state?.orgSettings?.waServerUrl)) && (
              <button
                type="button"
                className="btn btn-ghost"
                style={{ padding: '8px 12px', fontSize: '12px', color: '#dc2626' }}
                onClick={() => {
                  handleSaveDeviceServerUrl('');
                  handleSaveServerUrl('');
                }}
              >
                🔄 إلغاء التثبيت والعودة للتلقائي
              </button>
            )}
          </div>

          {/* بطاقة تنزيل أداة التشغيل الاحتياطية للخادم */}
          <div style={{
            background: 'rgba(2, 132, 199, 0.06)',
            border: '1px solid rgba(2, 132, 199, 0.25)',
            borderRadius: '10px',
            padding: '12px 14px',
            marginTop: '14px',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: '10px'
          }}>
            <div>
              <h5 style={{ margin: '0 0 4px 0', fontSize: '13px', fontWeight: 800, color: '#0369a1', display: 'flex', alignItems: 'center', gap: '6px' }}>
                <Download style={{ width: '15px', height: '15px' }} />
                أداة تشغيل خادم الواتساب الاحتياطية (للمتصفح والأجهزة بدون تطبيق الويندوز)
              </h5>
              <p style={{ margin: 0, fontSize: '12px', color: 'var(--muted)' }}>
                ملف تشغيل فوري بصيغة (.bat) يقوم بفتح جدار الحماية للويندوز وإطلاق خادم الواتساب في الخلفية بنقرة واحدة لخدمة هواتف الصيدلية.
              </p>
            </div>
            <button
              type="button"
              className="btn"
              style={{
                background: '#0284c7',
                color: '#fff',
                fontSize: '12px',
                fontWeight: 800,
                padding: '7px 14px',
                borderRadius: '8px',
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
                cursor: 'pointer',
                boxShadow: '0 2px 8px rgba(2, 132, 199, 0.25)'
              }}
              onClick={handleDownloadBackupScript}
            >
              <Download style={{ width: '13px', height: '13px' }} />
              <span>تحميل الأداة الآن (.bat)</span>
            </button>
          </div>
        </div>
      )}

      {/* ── شريط حالة خادم الواتساب الحية وزر إعادة التشغيل ─────────────────── */}
      <div style={{
        background: waStatus === 'CONNECTED'
          ? 'linear-gradient(135deg, #059669 0%, #10b981 100%)'
          : (isWhatsAppPendingPairingStatus(waStatus) || waStatus === 'CONNECTING' || waStatus === 'checking')
            ? 'linear-gradient(135deg, #d97706 0%, #f59e0b 100%)'
            : 'linear-gradient(135deg, #dc2626 0%, #ef4444 100%)',
        color: '#fff',
        padding: '16px 20px',
        borderRadius: '14px',
        marginBottom: '22px',
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: '14px',
        boxShadow: '0 6px 20px rgba(0,0,0,0.1)'
      }}>
        <div>
          <h4 style={{ margin: '0 0 4px 0', fontSize: '15.5px', fontWeight: 800, display: 'flex', alignItems: 'center', gap: '8px' }}>
            {waStatus === 'CONNECTED' && `🟢 خادم الواتساب: متصل ومقترن بنجاح ${waPhone ? `(+${waPhone})` : ''}`}
            {waStatus === 'CONNECTING' && `🟡 خادم الواتساب: جاري استعادة الاتصال والاقتران تلقائياً... ${waPhone ? `(+${waPhone})` : ''}`}
            {waStatus === 'QR_READY' && '🟡 خادم الواتساب: بانتظار مسح رمز QR أو الربط برقم الهاتف'}
            {waStatus === 'PAIRING_CODE_READY' && `🔑 خادم الواتساب: بانتظار إدخال رمز الأمان على الهاتف ${waPairingInfo?.pairingPhone ? `(+${waPairingInfo.pairingPhone})` : ''}`}
            {waStatus === 'DISCONNECTED' && '🔴 خادم الواتساب: غير متصل أو قيد الإطلاق'}
            {waStatus === 'checking' && '⏳ جاري فحص حالة اتصال الخادم...'}
          </h4>
          <span style={{ fontSize: '12.5px', opacity: 0.95, fontWeight: 500 }}>
            {waStatus === 'CONNECTED' && 'الخادم يعمل بالخلفية 24/7 ومستعد لإرسال مفردات المرتبات وملفات الـ PDF فوراً وبأمان تام.'}
            {waStatus === 'CONNECTING' && 'البوابة السحابية تعمل وجاري ربط الجلسة مع خوادم واتساب ويب تلقائياً دون الحاجة لإعادة المسح.'}
            {waStatus === 'QR_READY' && 'امسح رمز الـ QR الظاهر بالأسفل أو اختر "الربط برقم الهاتف" للحصول على رمز أمان من 8 خانات.'}
            {waStatus === 'PAIRING_CODE_READY' && 'أدخل رمز الأمان الظاهر بالأسفل داخل تطبيق واتساب على هاتفك (الأجهزة المرتبطة ➔ الربط برقم الهاتف).'}
            {waStatus === 'DISCONNECTED' && 'اضغط على زر "إعادة تشغيل الخادم" لتشغيله في الخلفية وحل أي تعليق تلقائياً.'}
            {waStatus === 'checking' && 'يتم التحقق من استجابة المقبس الخلفي للواتساب...'}
          </span>
          {waStatus !== 'CONNECTED' && waLastError && (
            <div style={{ marginTop: '8px', padding: '6px 12px', background: 'rgba(0,0,0,0.28)', borderRadius: '6px', fontSize: '12px', display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
              <span>⚠️ السبب المرصود: {waLastError}</span>
            </div>
          )}
          {typeof window !== 'undefined' && waStatus === 'DISCONNECTED' && (
            <div style={{ marginTop: '8px', padding: '6px 12px', background: 'rgba(0,0,0,0.25)', borderRadius: '6px', fontSize: '12px', display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
              <span>💡 اضغط على زر "فحص الاتصال" أو "إعادة تشغيل الخادم" لإيقاظ الخادم والاتصال الفوري دون تأخير.</span>
            </div>
          )}
        </div>

        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
          {/* زر تغيير الرقم المتصل (يظهر عند الاتصال أو وجود رقم مسجل) */}
          {(waStatus === 'CONNECTED' || Boolean(waPhone)) && (
            <button
              type="button"
              className="btn"
              disabled={isChangingNumber || isRestarting}
              title="تسجيل الخروج من الرقم الحالي وتوليد رمز QR جديد لربط رقم مختلف"
              style={{
                background: '#dc2626',
                color: '#ffffff',
                fontWeight: '800',
                fontSize: '12.5px',
                padding: '7px 15px',
                borderRadius: '8px',
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
                border: '1px solid rgba(255, 255, 255, 0.3)',
                boxShadow: '0 2px 8px rgba(0, 0, 0, 0.15)',
                cursor: isChangingNumber ? 'not-allowed' : 'pointer',
                opacity: isChangingNumber ? 0.75 : 1,
                transition: 'all 0.2s ease'
              }}
              onClick={handleChangeConnectedNumber}
            >
              <LogOut style={{ width: '13px', height: '13px' }} className={isChangingNumber ? 'animate-spin' : ''} />
              <span>{isChangingNumber ? 'جاري فك الاقتران...' : '📱 تغيير الرقم المتصل'}</span>
            </button>
          )}

          <button
            type="button"
            className="btn"
            style={{ background: '#ffffff', color: '#0f172a', fontWeight: '800', fontSize: '12.5px', padding: '7px 14px', borderRadius: '8px' }}
            onClick={() => fetchWaStatus(false)}
          >
            📲 فحص الاتصال
          </button>

          {/* زر تصفير الجلسة وتوليد QR جديد فوراً */}
          <button
            type="button"
            className="btn"
            disabled={isRestarting || isChangingNumber}
            title="تصفير الجلسة وتوليد رمز QR جديد فوراً لحل أي تعليق بالاتصال"
            style={{
              background: '#fef08a',
              color: '#854d0e',
              fontWeight: '800',
              fontSize: '12.5px',
              padding: '7px 14px',
              borderRadius: '8px',
              display: 'flex',
              alignItems: 'center',
              gap: '5px',
              border: '1px solid #eab308',
              cursor: (isRestarting || isChangingNumber) ? 'not-allowed' : 'pointer',
              transition: 'all 0.2s ease'
            }}
            onClick={handleForceResetServer}
          >
            <span>⚡ تصفير وتوليد QR</span>
          </button>

          <button
            type="button"
            className="btn"
            disabled={isRestarting || isChangingNumber}
            style={{
              background: '#0f172a',
              color: '#ffffff',
              fontWeight: '800',
              fontSize: '12.5px',
              padding: '7px 16px',
              borderRadius: '8px',
              display: 'flex',
              alignItems: 'center',
              gap: '6px'
            }}
            onClick={handleRestartServer}
          >
            <RefreshCw style={{ width: '13px', height: '13px' }} className={isRestarting ? 'animate-spin' : ''} />
            <span>{isRestarting ? 'جاري الإطلاق...' : 'إعادة تشغيل الخادم'}</span>
          </button>
        </div>
      </div>

      {/* ── بطاقة الاقتران الموحدة (QR Code أو رقم الهاتف) عند الحاجة ────────── */}
      {((waStatus === 'QR_READY' && waLiveQr) || waStatus === 'PAIRING_CODE_READY' || Boolean(waPairingInfo?.pairingCode)) && (
        <WhatsAppPairingBox
          status={waStatus}
          qrCodeDataUrl={waLiveQr}
          pairingCode={waPairingInfo.pairingCode}
          pairingCodeFormatted={waPairingInfo.pairingCodeFormatted}
          pairingPhone={waPairingInfo.pairingPhone}
          pairingExpiresAt={waPairingInfo.pairingExpiresAt}
          onRequestPairingCode={handleRequestPhonePairing}
          onRefreshQr={handleRestartServer}
          isActionLoading={isRestarting}
          title="امسح رمز الـ QR أو اربط برقم الهاتف"
          theme="amber"
          showToast={showToast}
        />
      )}

      {/* ── شريط التبويبات الرئيسي الموحد لمركز مراسلات الواتساب الذكي ── */}
      <div style={{
        display: 'flex',
        alignItems: 'center',
        gap: '8px',
        flexWrap: 'wrap',
        marginBottom: '22px',
        background: 'var(--surface)',
        padding: '10px 14px',
        borderRadius: '16px',
        border: '1.5px solid var(--border)',
        boxShadow: '0 4px 16px rgba(0,0,0,0.03)'
      }}>
        {[
          {
            id: 'payslips',
            label: 'كشوفات المرتبات والمراسلات العامة',
            icon: MessageSquare,
            badge: null
          },
          {
            id: 'biometricAlerts',
            label: 'إشعارات حركات البصمة والدوام',
            icon: Activity,
            badge: (waAlertsConfig.recipientPhones || []).length > 0 ? `${(waAlertsConfig.recipientPhones || []).length} رقم` : 'غير مسجل'
          },
          {
            id: 'ownerVIP',
            label: 'هاتف المالك وشكاوى النواقص',
            icon: Crown,
            badge: waAlertsConfig.ownerWhatsAppNumber ? 'VIP مسجل' : 'غير مسجل',
            highlight: true
          },
          {
            id: 'watchdogAndReconciliation',
            label: 'مراقبة الأجهزة والتسوية',
            icon: Wifi,
            badge: ((waAlertsConfig.watchdogRecipientPhones || []).length + (waAlertsConfig.reconciliationRecipientPhones || []).length) > 0
              ? `${(waAlertsConfig.watchdogRecipientPhones || []).length + (waAlertsConfig.reconciliationRecipientPhones || []).length} رقم`
              : null
          },
          {
            id: 'decisions',
            label: 'إشعارات القرارات الإدارية',
            icon: Bell,
            badge: isAutoNotifyOnDecision ? 'مفعل تلقائياً' : 'معطل'
          },
          {
            id: 'requestsAlerts',
            label: 'الطلبات',
            icon: Inbox,
            badge: state?.orgSettings?.whatsappRequestsConfig?.enabled
              ? `مفعل · ${(state?.orgSettings?.whatsappRequestsConfig?.recipients || []).length} رقم`
              : 'جديد'
          },
          {
            id: 'dailySummary',
            label: 'الملخص الشامل اليومي',
            icon: Layers,
            badge: state?.orgSettings?.dailySummaryConfig?.enabled !== false
              ? `مجدول ${state?.orgSettings?.dailySummaryConfig?.dispatchTime || '03:00'}`
              : 'معطل'
          },
          {
            id: 'outboxRecovery',
            label: 'صندوق الفاشلة والطوارئ',
            icon: RotateCcw,
            badge: 'حارس 24/7',
            highlight: true
          }
        ].map((tab) => {
          const isActive = activeMainTab === tab.id;
          const TabIcon = tab.icon;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveMainTab(tab.id)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '8px',
                padding: '10px 16px',
                borderRadius: '12px',
                fontSize: '13.5px',
                fontWeight: isActive ? 800 : 700,
                cursor: 'pointer',
                transition: 'all 0.2s cubic-bezier(0.4, 0, 0.2, 1)',
                border: isActive
                  ? (tab.highlight ? '1.5px solid #d97706' : '1.5px solid #10b981')
                  : '1px solid transparent',
                background: isActive
                  ? (tab.highlight
                    ? 'linear-gradient(135deg, #f59e0b, #d97706)'
                    : 'linear-gradient(135deg, #059669, #10b981)')
                  : 'var(--surface-variant, rgba(0,0,0,0.02))',
                color: isActive ? '#ffffff' : 'var(--text)',
                boxShadow: isActive
                  ? (tab.highlight
                    ? '0 4px 14px rgba(217, 119, 6, 0.35)'
                    : '0 4px 14px rgba(16, 185, 129, 0.35)')
                  : 'none'
              }}
            >
              <TabIcon style={{ width: '16px', height: '16px' }} />
              <span>{tab.label}</span>
              {tab.badge && (
                <span style={{
                  fontSize: '11px',
                  padding: '2px 7px',
                  borderRadius: '20px',
                  fontWeight: 800,
                  background: isActive ? 'rgba(255,255,255,0.25)' : 'var(--border)',
                  color: isActive ? '#ffffff' : 'var(--text-secondary, #64748b)'
                }}>
                  {tab.badge}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* ── تبويب: الطلبات (إرسال طلبات الموظفين للمالك والتحكم الفوري) ── */}
      {activeMainTab === 'requestsAlerts' && (
        <RequestsWhatsAppSection
          state={state}
          setState={setState}
          saveState={saveState}
          showToast={showToast}
          ownerWhatsAppFallback={waAlertsConfig.ownerWhatsAppNumber}
        />
      )}

      {/* ── تبويب: الملخص الشامل اليومي المجدول والتفاعلي ── */}
      {activeMainTab === 'dailySummary' && (
        <DailySummarySection
          state={state}
          setState={setState}
          saveState={saveState}
          showToast={showToast}
        />
      )}

      {/* ── تبويب: صندوق الرسائل الفاشلة وحارس الجلسات ── */}
      {activeMainTab === 'outboxRecovery' && (
        <WhatsAppOutboxRecoverySection
          branches={branches}
          showToast={showToast}
          onOpenPairingTab={() => setActiveMainTab('payslips')}
        />
      )}

      {/* ── تبويب 2: إشعارات حركات البصمة والدوام اليومية ── */}
      {activeMainTab === 'biometricAlerts' && (
        <div style={{
          background: 'var(--surface)',
          border: '1.5px solid var(--border)',
          borderRadius: '16px',
          padding: '22px 24px',
          marginBottom: '22px',
          boxShadow: '0 6px 20px rgba(0,0,0,0.04)'
        }}>
          {/* Header & Main Toggle */}
          <div style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: '16px',
            borderBottom: '1px solid var(--border)',
            paddingBottom: '16px',
            marginBottom: '18px'
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
              <div style={{
                width: '46px',
                height: '46px',
                borderRadius: '12px',
                background: waAlertsConfig.enabled !== false
                  ? 'linear-gradient(135deg, #10b981, #059669)'
                  : 'linear-gradient(135deg, #94a3b8, #64748b)',
                color: '#ffffff',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: '22px',
                boxShadow: waAlertsConfig.enabled !== false
                  ? '0 4px 14px rgba(16, 185, 129, 0.35)'
                  : 'none'
              }}>
                <Activity style={{ width: '22px', height: '22px' }} />
              </div>
              <div>
                <h4 style={{ margin: 0, fontSize: '16px', fontWeight: 800, color: 'var(--text)' }}>
                  إشعارات حركات البصمة والدوام اللحظية عبر الواتساب
                </h4>
                <p style={{ margin: '4px 0 0', fontSize: '12.5px', color: 'var(--text-secondary, #64748b)' }}>
                  إرسال رسائل فورية وتنبيهات تلقائية للإدارة العليا وللموظف عند كل حركة تبصيم حضور وانصراف واستراحة
                </p>
              </div>
            </div>

            <label style={{ display: 'inline-flex', alignItems: 'center', gap: '10px', cursor: 'pointer' }}>
              <span style={{ fontSize: '13px', fontWeight: 700, color: 'var(--text)' }}>
                {waAlertsConfig.enabled !== false ? '🟢 التنبيهات مفعلة' : '🔴 التنبيهات متوقفة'}
              </span>
              <input
                type="checkbox"
                checked={waAlertsConfig.enabled !== false}
                onChange={(e) => {
                  const next = { ...waAlertsConfig, enabled: e.target.checked };
                  setWaAlertsConfig(next);
                  handleSaveAlertsConfig(next, false);
                }}
                style={{ width: '22px', height: '22px', accentColor: '#10b981', cursor: 'pointer' }}
              />
            </label>
          </div>

          {/* 1. قنوات التبصيم المعتمدة */}
          <div style={{ marginBottom: '18px' }}>
            <span style={{ fontSize: '13px', fontWeight: 800, color: 'var(--text)', display: 'block', marginBottom: '8px' }}>
              📡 قنوات التبصيم المعتمدة لإرسال الإشعارات:
            </span>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '10px' }}>
              <div style={{
                background: waAlertsConfig.notifyBiometricDevices !== false ? 'rgba(16, 185, 129, 0.08)' : 'var(--surface-variant, #f8fafc)',
                border: `1.5px solid ${waAlertsConfig.notifyBiometricDevices !== false ? '#10b981' : 'var(--border)'}`,
                borderRadius: '12px',
                padding: '12px 14px'
              }}>
                <label style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={waAlertsConfig.notifyBiometricDevices !== false}
                    onChange={(e) => {
                      const next = { ...waAlertsConfig, notifyBiometricDevices: e.target.checked };
                      setWaAlertsConfig(next);
                      handleSaveAlertsConfig(next, true);
                    }}
                    style={{ marginTop: '3px', width: '18px', height: '18px', accentColor: '#10b981' }}
                  />
                  <div>
                    <div style={{ fontSize: '13px', fontWeight: 800, color: 'var(--text)' }}>
                      أجهزة البصمة الحيوية (ZKTeco MB20) 🧬
                    </div>
                    <p style={{ margin: '3px 0 0', fontSize: '11.5px', color: 'var(--text-secondary, #64748b)' }}>
                      إرسال إشعار فوري عند سحب البصمة من أجهزة الحضور والانصراف بالصيدليات.
                    </p>
                  </div>
                </label>
              </div>

              <div style={{
                background: waAlertsConfig.notifyKioskPunches !== false ? 'rgba(59, 130, 246, 0.08)' : 'var(--surface-variant, #f8fafc)',
                border: `1.5px solid ${waAlertsConfig.notifyKioskPunches !== false ? '#3b82f6' : 'var(--border)'}`,
                borderRadius: '12px',
                padding: '12px 14px'
              }}>
                <label style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={waAlertsConfig.notifyKioskPunches !== false}
                    onChange={(e) => {
                      const next = { ...waAlertsConfig, notifyKioskPunches: e.target.checked };
                      setWaAlertsConfig(next);
                      handleSaveAlertsConfig(next, true);
                    }}
                    style={{ marginTop: '3px', width: '18px', height: '18px', accentColor: '#3b82f6' }}
                  />
                  <div>
                    <div style={{ fontSize: '13px', fontWeight: 800, color: 'var(--text)' }}>
                      كشك البصمة السريعة وشاشات التابلت 📱
                    </div>
                    <p style={{ margin: '3px 0 0', fontSize: '11.5px', color: 'var(--text-secondary, #64748b)' }}>
                      إرسال إشعار فوري للبصمات المسجلة عبر شاشات وكشك الفروع.
                    </p>
                  </div>
                </label>
              </div>
            </div>
          </div>

          {/* 2. أنواع الحركات المطلوبة */}
          <div style={{ marginBottom: '18px', background: 'var(--surface-variant, #f8fafc)', border: '1px solid var(--border)', borderRadius: '14px', padding: '14px' }}>
            <span style={{ fontSize: '13px', fontWeight: 800, color: 'var(--text)', display: 'block', marginBottom: '10px' }}>
              📌 الحركات المطلوب إرسال إشعارات لها:
            </span>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '10px' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '13px', fontWeight: 700 }}>
                <input
                  type="checkbox"
                  checked={waAlertsConfig.notifyCheckIn !== false}
                  onChange={(e) => {
                    const next = { ...waAlertsConfig, notifyCheckIn: e.target.checked };
                    setWaAlertsConfig(next);
                    handleSaveAlertsConfig(next, true);
                  }}
                  style={{ width: '16px', height: '16px', accentColor: '#10b981' }}
                />
                <span>🟢 بصمة الحضور (Check-In)</span>
              </label>

              <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '13px', fontWeight: 700 }}>
                <input
                  type="checkbox"
                  checked={waAlertsConfig.notifyCheckOut !== false}
                  onChange={(e) => {
                    const next = { ...waAlertsConfig, notifyCheckOut: e.target.checked };
                    setWaAlertsConfig(next);
                    handleSaveAlertsConfig(next, true);
                  }}
                  style={{ width: '16px', height: '16px', accentColor: '#ef4444' }}
                />
                <span>🔴 بصمة الانصراف (Check-Out)</span>
              </label>

              <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '13px', fontWeight: 700 }}>
                <input
                  type="checkbox"
                  checked={waAlertsConfig.notifyBreakStart !== false}
                  onChange={(e) => {
                    const next = { ...waAlertsConfig, notifyBreakStart: e.target.checked };
                    setWaAlertsConfig(next);
                    handleSaveAlertsConfig(next, true);
                  }}
                  style={{ width: '16px', height: '16px', accentColor: '#f59e0b' }}
                />
                <span>☕ بدء الاستراحة (Break Start)</span>
              </label>

              <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '13px', fontWeight: 700 }}>
                <input
                  type="checkbox"
                  checked={waAlertsConfig.notifyBreakEnd !== false}
                  onChange={(e) => {
                    const next = { ...waAlertsConfig, notifyBreakEnd: e.target.checked };
                    setWaAlertsConfig(next);
                    handleSaveAlertsConfig(next, true);
                  }}
                  style={{ width: '16px', height: '16px', accentColor: '#059669' }}
                />
                <span>⚡ إنهاء الاستراحة والعودة</span>
              </label>
            </div>

            <div style={{ marginTop: '12px', borderTop: '1px dashed var(--border)', paddingTop: '10px' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '13px', fontWeight: 800, color: '#059669' }}>
                <input
                  type="checkbox"
                  checked={waAlertsConfig.notifyEmployee !== false}
                  onChange={(e) => {
                    const next = { ...waAlertsConfig, notifyEmployee: e.target.checked };
                    setWaAlertsConfig(next);
                    handleSaveAlertsConfig(next, true);
                  }}
                  style={{ width: '18px', height: '18px', accentColor: '#059669' }}
                />
                <span>📲 إرسال إشعار فوري إلى هاتف الموظف نفسه (على رقم الواتساب المسجل بملفه)</span>
              </label>
            </div>
          </div>

          {/* 3. أرقام هواتف الإدارة العليا المستلمة لكافة حركات التبصيم اليومية */}
          <div style={{ marginBottom: '18px', background: 'var(--surface-variant, #f8fafc)', border: '1.5px solid var(--border)', borderRadius: '14px', padding: '16px' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px', marginBottom: '6px' }}>
              <label style={{ fontSize: '13.5px', fontWeight: 800, color: 'var(--text)', display: 'flex', alignItems: 'center', gap: '8px' }}>
                <Phone style={{ width: '16px', height: '16px', color: '#0284c7' }} />
                <span>📱 أرقام هواتف الإدارة العليا المستلمة لكافة حركات التبصيم اليومية:</span>
              </label>
              <span style={{ fontSize: '11.5px', color: '#059669', fontWeight: 700 }}>
                ⚡ يتم الحفظ التلقائي الفوري فور الإضافة أو الحذف
              </span>
            </div>
            <p style={{ margin: '0 0 10px', fontSize: '12px', color: 'var(--text-secondary, #64748b)' }}>
              تصل إليها كافة إشعارات الحضور والانصراف اللحظية من كافة فروع الصيدليات. (يقبل الرقم المصري المباشر مثل 01080739315 أو الدولي 201080739315).
            </p>

            <div style={{ display: 'flex', gap: '8px', marginBottom: '10px' }}>
              <input
                type="text"
                value={newAttendancePhone}
                onChange={(e) => setNewAttendancePhone(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleAddPhoneChip('recipientPhones', newAttendancePhone, setNewAttendancePhone);
                  }
                }}
                placeholder="أدخل رقم الهاتف (مثال: 01080739315 أو 201080739315)"
                style={{
                  flex: 1,
                  padding: '9px 12px',
                  borderRadius: '10px',
                  border: '1.5px solid var(--border)',
                  fontSize: '13px',
                  fontFamily: 'monospace',
                  background: 'var(--surface)',
                  color: 'var(--text)'
                }}
              />
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => handleAddPhoneChip('recipientPhones', newAttendancePhone, setNewAttendancePhone)}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  padding: '9px 16px',
                  borderRadius: '10px',
                  fontSize: '13px',
                  fontWeight: 800,
                  cursor: 'pointer'
                }}
              >
                <Plus style={{ width: '15px', height: '15px' }} />
                <span>إضافة وتثبيت فوري</span>
              </button>
            </div>

            {/* Chips List */}
            <div style={{
              display: 'flex',
              flexWrap: 'wrap',
              gap: '8px',
              minHeight: '44px',
              padding: '10px',
              background: 'var(--surface)',
              borderRadius: '10px',
              border: '1px solid var(--border)'
            }}>
              {(waAlertsConfig.recipientPhones || []).length === 0 ? (
                <span style={{ fontSize: '12px', color: 'var(--muted)', display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <AlertCircle style={{ width: '14px', height: '14px' }} />
                  لم تُضف أرقام مخصصة بعد (سيتم استخدام هاتف الإدارة المسجل بإعدادات المنشأة تلقائياً).
                </span>
              ) : (
                waAlertsConfig.recipientPhones.map((ph) => (
                  <span
                    key={ph}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '8px',
                      padding: '4px 12px',
                      borderRadius: '20px',
                      background: 'rgba(16, 185, 129, 0.12)',
                      border: '1px solid #10b981',
                      color: '#065f46',
                      fontSize: '12.5px',
                      fontFamily: 'monospace',
                      fontWeight: 800
                    }}
                  >
                    <span>📱 {ph}</span>
                    <button
                      type="button"
                      onClick={() => handleRemovePhoneChip('recipientPhones', ph)}
                      title="حذف الرقم"
                      style={{
                        background: 'transparent',
                        border: 'none',
                        cursor: 'pointer',
                        color: '#dc2626',
                        fontWeight: 900,
                        fontSize: '14px',
                        padding: '0 2px',
                        display: 'flex',
                        alignItems: 'center'
                      }}
                    >
                      ✕
                    </button>
                  </span>
                ))
              )}
            </div>
          </div>

          {/* 3.5 استوديو تعديل ومعاينة قوالب إشعارات البصمة والحضور والانصراف */}
          {(() => {
            const activeMeta = BIOMETRIC_TEMPLATE_DEFINITIONS.find((d) => d.key === selectedBioTemplateKey) || BIOMETRIC_TEMPLATE_DEFINITIONS[0];
            const currentTemplateText = (waAlertsConfig.templates && waAlertsConfig.templates[selectedBioTemplateKey])
              ? waAlertsConfig.templates[selectedBioTemplateKey]
              : (DEFAULT_BIOMETRIC_TEMPLATES[selectedBioTemplateKey] || '');

            const updateTemplateValue = (nextVal) => {
              setWaAlertsConfig((prev) => ({
                ...prev,
                templates: {
                  ...(prev.templates || {}),
                  [selectedBioTemplateKey]: nextVal
                }
              }));
            };

            const insertTokenAtCursor = (token) => {
              const el = bioTemplateTextareaRef.current;
              if (!el) {
                updateTemplateValue(`${currentTemplateText} ${token}`);
                return;
              }
              const start = el.selectionStart ?? currentTemplateText.length;
              const end = el.selectionEnd ?? currentTemplateText.length;
              const nextVal = currentTemplateText.slice(0, start) + token + currentTemplateText.slice(end);
              updateTemplateValue(nextVal);
              requestAnimationFrame(() => {
                el.focus();
                el.setSelectionRange(start + token.length, start + token.length);
              });
            };

            const rawPlaceholders = Array.from(String(currentTemplateText).matchAll(/\{([^{}\n]+)\}/g)).map((m) => m[1].trim());
            const invalidPlaceholders = rawPlaceholders.filter((p) => !VALID_BIOMETRIC_PLACEHOLDER_SET.has(p));
            const hasEmpCodeToken = rawPlaceholders.includes('employee_code') || rawPlaceholders.includes('كود_الموظف');

            const sampleEmp = (state?.employees || []).find((e) => e && String(e.id) === String(previewBioEmpId))
              || (state?.employees || []).find((e) => e && e.code)
              || null;
            const sampleBranch = (state?.branches || []).find((b) => b && sampleEmp && String(b.id) === String(sampleEmp.branchId))
              || (state?.branches || [])[0]
              || null;

            const actionMeta = {
              check_in: { icon: '🟢', label: 'تسجيل حضور (Check-In)' },
              check_out: { icon: '🔴', label: 'تسجيل انصراف (Check-Out)' },
              break_start: { icon: '🟡', label: 'بدء استراحة (Break-Start)' },
              break_end: { icon: '⚡', label: 'إنهاء استراحة وعودة للعمل (Break-End)' }
            }[activeMeta.action] || { icon: '📌', label: 'بصمة' };

            const previewVars = {
              employee_name: sampleEmp?.name || 'مروان محمود حسن محمد',
              employee_code: String(sampleEmp?.code || '1146'),
              branch_name: sampleBranch?.name || 'عماد القيم - المخزن',
              time: '21:14',
              date: new Date().toISOString().slice(0, 10),
              action: actionMeta.label,
              action_icon: actionMeta.icon,
              verify_type: activeMeta.action.startsWith('break') ? 'كشك البصمة الإلكترونية الذكي 📱' : 'بصمة الإصبع الحيوية (MB20) 🧬',
              device_name: activeMeta.action.startsWith('break') ? 'كشك البصمة الإلكترونية 📱' : 'ZKTeco MB20 🧬',
              shift_hours: '9.35 ساعة',
              break_duration: '30 دقيقة',
              company_name: state?.orgSettings?.companyName || state?.orgSettings?.orgName || 'مجموعة الصيدليات الطبية',
              start_time: '08:00',
              start_date: new Date().toISOString().slice(0, 10),
              elapsed_hours: '15 ساعة و 15 دقيقة'
            };
            const bilingualPreviewMap = {
              ...previewVars,
              كود_الموظف: previewVars.employee_code,
              اسم_الموظف: previewVars.employee_name,
              الفرع: previewVars.branch_name,
              الوقت: previewVars.time,
              التاريخ: previewVars.date,
              الحركة: previewVars.action,
              وسيلة_التحقق: previewVars.verify_type,
              الجهاز: previewVars.device_name,
              ساعات_العمل: previewVars.shift_hours,
              مدة_الاستراحة: previewVars.break_duration,
              اسم_المؤسسة: previewVars.company_name
            };
            let livePreviewText = String(currentTemplateText || '');
            for (const [k, v] of Object.entries(bilingualPreviewMap)) {
              livePreviewText = livePreviewText.replace(new RegExp(`\\{${k}\\}`, 'g'), v);
            }

            return (
              <div style={{
                background: 'var(--bg-card, #ffffff)',
                border: '1.5px solid #c7d2fe',
                borderRadius: '14px',
                padding: '16px',
                marginBottom: '18px'
              }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px', marginBottom: '12px' }}>
                  <div>
                    <h4 style={{ margin: 0, fontSize: '14.5px', fontWeight: 900, color: '#312e81', display: 'flex', alignItems: 'center', gap: '8px' }}>
                      <FileText style={{ width: '16px', height: '16px', color: '#4f46e5' }} />
                      <span>استوديو تخصيص قوالب رسائل حركات البصمة والدوام (شامل كود الموظف)</span>
                    </h4>
                    <p style={{ margin: '3px 0 0', fontSize: '12px', color: '#64748b' }}>
                      عدّل صياغة رسائل الحضور والانصراف والاستراحة للإدارة والموظفين بحرية مع معاينة فورية وإدراج كود الموظف {'{employee_code}'}.
                    </p>
                  </div>
                  <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      onClick={() => updateTemplateValue(DEFAULT_BIOMETRIC_TEMPLATES[selectedBioTemplateKey] || '')}
                      style={{
                        display: 'inline-flex', alignItems: 'center', gap: '5px', padding: '7px 12px',
                        borderRadius: '9px', border: '1px solid #cbd5e1', background: '#f8fafc',
                        color: '#334155', fontSize: '12px', fontWeight: 800, cursor: 'pointer'
                      }}
                    >
                      <RotateCcw style={{ width: '13px', height: '13px' }} />
                      <span>استعادة الافتراضي</span>
                    </button>
                    <button
                      type="button"
                      disabled={isTestingAlert}
                      onClick={() => handleTestAlert(null, activeMeta.action, activeMeta.target, currentTemplateText)}
                      style={{
                        display: 'inline-flex', alignItems: 'center', gap: '5px', padding: '7px 12px',
                        borderRadius: '9px', border: 'none', background: '#4f46e5',
                        color: '#ffffff', fontSize: '12px', fontWeight: 800, cursor: isTestingAlert ? 'wait' : 'pointer'
                      }}
                    >
                      <Send style={{ width: '13px', height: '13px' }} />
                      <span>اختبار هذا القالب الآن</span>
                    </button>
                  </div>
                </div>

                {/* أزرار اختيار القالب */}
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginBottom: '12px' }}>
                  {BIOMETRIC_TEMPLATE_DEFINITIONS.map((def) => {
                    const isActive = def.key === selectedBioTemplateKey;
                    const isCustomized = Boolean(
                      waAlertsConfig.templates?.[def.key] &&
                      waAlertsConfig.templates[def.key].trim() !== (DEFAULT_BIOMETRIC_TEMPLATES[def.key] || '').trim()
                    );
                    return (
                      <button
                        key={def.key}
                        type="button"
                        onClick={() => setSelectedBioTemplateKey(def.key)}
                        style={{
                          padding: '6px 11px',
                          borderRadius: '9px',
                          border: isActive ? '1.5px solid #4f46e5' : '1px solid #cbd5e1',
                          background: isActive ? '#eef2ff' : '#f8fafc',
                          color: isActive ? '#312e81' : '#334155',
                          fontSize: '12px',
                          fontWeight: 800,
                          cursor: 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '5px'
                        }}
                      >
                        <span>{def.label}</span>
                        {isCustomized && <span style={{ color: '#059669', fontSize: '10px' }}>● معدّل</span>}
                      </button>
                    );
                  })}
                </div>

                {/* أزرار إدراج المتغيرات الذكية */}
                <div style={{ background: '#f8fafc', borderRadius: '10px', padding: '10px 12px', border: '1px solid #e2e8f0', marginBottom: '12px' }}>
                  <div style={{ fontSize: '11.5px', fontWeight: 800, color: '#475569', marginBottom: '6px' }}>
                    🧩 اضغط لإدراج متغير داخل النص عند موضع المؤشر:
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                    {BIOMETRIC_TEMPLATE_VARIABLES.map((v) => {
                      const isEmpCodeChip = v.token === '{employee_code}' || v.token === '{كود_الموظف}';
                      return (
                        <button
                          key={v.token}
                          type="button"
                          onClick={() => insertTokenAtCursor(v.token)}
                          style={{
                            padding: '4px 9px',
                            borderRadius: '7px',
                            border: isEmpCodeChip ? '1px solid #10b981' : '1px solid #cbd5e1',
                            background: isEmpCodeChip ? '#ecfdf5' : '#ffffff',
                            color: isEmpCodeChip ? '#065f46' : '#1e293b',
                            fontSize: '11.5px',
                            fontWeight: 700,
                            cursor: 'pointer'
                          }}
                        >
                          <span style={{ fontFamily: 'monospace', direction: 'ltr', unicodeBidi: 'embed' }}>{v.token}</span> · {v.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* تحذيرات التحقق الذكي من المتغيرات */}
                {invalidPlaceholders.length > 0 && (
                  <div style={{
                    background: '#fef2f2', border: '1px solid #fca5a5', color: '#991b1b',
                    borderRadius: '9px', padding: '8px 12px', fontSize: '12px', fontWeight: 700, marginBottom: '10px'
                  }}>
                    ⚠️ متغيرات غير معروفة قد لا تُستبدل عند الإرسال: {invalidPlaceholders.map((p) => `{${p}}`).join(' ، ')}
                  </div>
                )}
                {!hasEmpCodeToken && (
                  <div style={{
                    background: '#fffbeb', border: '1px solid #fcd34d', color: '#92400e',
                    borderRadius: '9px', padding: '8px 12px', fontSize: '12px', fontWeight: 700, marginBottom: '10px',
                    display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap'
                  }}>
                    <span>💡 هذا القالب لا يحتوي حالياً على متغير كود الموظف {'{employee_code}'}.</span>
                    <button
                      type="button"
                      onClick={() => insertTokenAtCursor(' *(كود: {employee_code})*')}
                      style={{ padding: '3px 9px', borderRadius: '6px', border: '1px solid #d97706', background: '#ffffff', color: '#92400e', fontSize: '11px', fontWeight: 800, cursor: 'pointer' }}
                    >
                      + إدراج كود الموظف الآن
                    </button>
                  </div>
                )}

                {/* محرر القالب + المعاينة الحية بفقاعة الواتساب */}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(290px, 1fr))', gap: '14px' }}>
                  <div>
                    <label style={{ display: 'block', fontSize: '12px', fontWeight: 800, color: '#334155', marginBottom: '6px' }}>
                      ✏️ نص القالب المخصص ({activeMeta.label}):
                    </label>
                    <textarea
                      ref={bioTemplateTextareaRef}
                      value={currentTemplateText}
                      onChange={(e) => updateTemplateValue(e.target.value)}
                      rows={11}
                      style={{
                        width: '100%',
                        padding: '10px 12px',
                        borderRadius: '10px',
                        border: '1.5px solid #cbd5e1',
                        fontSize: '12.5px',
                        lineHeight: 1.65,
                        fontFamily: 'inherit',
                        background: '#ffffff',
                        resize: 'vertical'
                      }}
                    />
                  </div>

                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px', gap: '8px' }}>
                      <span style={{ fontSize: '12px', fontWeight: 800, color: '#065f46', display: 'flex', alignItems: 'center', gap: '5px' }}>
                        <Eye style={{ width: '14px', height: '14px' }} />
                        <span>معاينة حية كرسالة واتساب:</span>
                      </span>
                      <select
                        value={previewBioEmpId}
                        onChange={(e) => setPreviewBioEmpId(e.target.value)}
                        style={{ padding: '4px 8px', borderRadius: '7px', border: '1px solid #cbd5e1', fontSize: '11.5px', fontWeight: 700, maxWidth: '175px' }}
                      >
                        <option value="">موظف افتراضي (كود 1146)</option>
                        {(state?.employees || []).slice(0, 60).map((e) => (
                          <option key={e.id} value={e.id}>
                            {e.code ? `[${e.code}] ` : ''}{e.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div style={{
                      background: '#e5ddd5',
                      borderRadius: '12px',
                      padding: '12px',
                      minHeight: '235px',
                      border: '1px solid #cbd5e1'
                    }}>
                      <div style={{
                        background: '#dcf8c6',
                        borderRadius: '10px',
                        padding: '10px 12px',
                        fontSize: '12.5px',
                        lineHeight: 1.6,
                        color: '#0f172a',
                        whiteSpace: 'pre-wrap',
                        wordBreak: 'break-word',
                        boxShadow: '0 1px 3px rgba(0,0,0,0.08)'
                      }}>
                        {livePreviewText}
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            );
          })()}

          {/* 4. أداة الاختبار الميداني اللحظي */}
          <div style={{
            background: 'linear-gradient(135deg, rgba(2, 132, 199, 0.05) 0%, rgba(3, 105, 161, 0.02) 100%)',
            border: '1.5px solid rgba(2, 132, 199, 0.25)',
            borderRadius: '14px',
            padding: '16px',
            marginBottom: '18px'
          }}>
            <span style={{ fontSize: '13px', fontWeight: 800, color: '#0369a1', display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '8px' }}>
              <Sparkles style={{ width: '16px', height: '16px' }} />
              <span>فحص واختبار إشعار بصمة تجريبي فوري:</span>
            </span>
            <p style={{ margin: '0 0 12px', fontSize: '12px', color: 'var(--text-secondary, #64748b)' }}>
              إرسال رسالة تجريبية تحاكي تسجيل بصمة فعلية للتأكد من وصول الإشعارات لهواتف الإدارة دون تأخير.
            </p>
            <div style={{ display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' }}>
              <select
                value={testPunchAction}
                onChange={(e) => setTestPunchAction(e.target.value)}
                style={{ padding: '8px 12px', borderRadius: '10px', border: '1px solid var(--border)', fontSize: '13px', fontWeight: 700 }}
              >
                <option value="check_in">🟢 تجربة إشعار حضور (Check-In)</option>
                <option value="check_out">🔴 تجربة إشعار انصراف (Check-Out)</option>
                <option value="break_start">☕ تجربة بدء استراحة (Break Start)</option>
                <option value="break_end">⚡ تجربة عودة من استراحة (Break End)</option>
              </select>

              <button
                type="button"
                disabled={isTestingAlert}
                onClick={() => handleTestAlert(null, testPunchAction, 'admin')}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  padding: '9px 16px',
                  borderRadius: '10px',
                  background: '#0284c7',
                  color: '#ffffff',
                  border: 'none',
                  fontSize: '13px',
                  fontWeight: 800,
                  cursor: isTestingAlert ? 'wait' : 'pointer',
                  boxShadow: '0 4px 12px rgba(2, 132, 199, 0.3)'
                }}
              >
                <Send style={{ width: '14px', height: '14px' }} className={isTestingAlert ? 'animate-spin' : ''} />
                <span>{isTestingAlert ? 'جاري الإرسال التجريبي...' : 'إرسال إشعار تجريبي فوري للإدارة'}</span>
              </button>
            </div>
          </div>

          {/* Master Save Button */}
          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
            <button
              type="button"
              disabled={isSavingAlertsConfig}
              onClick={() => handleSaveAlertsConfig(waAlertsConfig, false)}
              className="btn btn-primary"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '8px',
                padding: '10px 22px',
                borderRadius: '12px',
                fontSize: '13.5px',
                fontWeight: 800
              }}
            >
              <span>{isSavingAlertsConfig ? 'جاري الحفظ والتزامن...' : '💾 حفظ وتأكيد كافة إعدادات البصمة'}</span>
            </button>
          </div>
        </div>
      )}

      {/* ── تبويب 3: هاتف المالك (سيف) وتنبيهات شكاوى النواقص الفورية ── */}
      {activeMainTab === 'ownerVIP' && (
        <div style={{
          background: 'linear-gradient(135deg, rgba(245, 158, 11, 0.08) 0%, rgba(217, 119, 6, 0.02) 100%)',
          border: '2px solid rgba(245, 158, 11, 0.45)',
          borderRadius: '16px',
          padding: '24px',
          marginBottom: '22px',
          boxShadow: '0 8px 24px rgba(245, 158, 11, 0.09)'
        }}>
          {/* Header */}
          <div style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: '16px',
            borderBottom: '1.5px solid rgba(245, 158, 11, 0.25)',
            paddingBottom: '16px',
            marginBottom: '20px'
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
              <div style={{
                width: '50px',
                height: '50px',
                borderRadius: '14px',
                background: 'linear-gradient(135deg, #f59e0b, #d97706)',
                color: '#ffffff',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: '24px',
                boxShadow: '0 6px 18px rgba(217, 119, 6, 0.35)'
              }}>
                <Crown style={{ width: '26px', height: '26px' }} />
              </div>
              <div>
                <h4 style={{ margin: 0, fontSize: '17px', fontWeight: 900, color: '#92400e' }}>
                  بوابة هاتف المالك (سيف) وتنبيهات شكاوى النواقص الفورية 👑
                </h4>
                <p style={{ margin: '4px 0 0', fontSize: '12.5px', color: '#b45309' }}>
                  قناة واتساب مباشرة وسرية للمالك لمتابعة كافة الشكاوى والطوارئ والأصناف الحرجة بالفروع لحظياً
                </p>
              </div>
            </div>

            <div>
              {waAlertsConfig.ownerWhatsAppNumber ? (
                <span style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  background: '#dcfce7',
                  color: '#166534',
                  padding: '6px 12px',
                  borderRadius: '20px',
                  fontSize: '12.5px',
                  fontWeight: 800,
                  border: '1px solid #86efac'
                }}>
                  <CheckCircle2 style={{ width: '15px', height: '15px' }} />
                  <span>VIP مسجل ومعتمد للمالك</span>
                </span>
              ) : (
                <span style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  background: '#fee2e2',
                  color: '#991b1b',
                  padding: '6px 12px',
                  borderRadius: '20px',
                  fontSize: '12.5px',
                  fontWeight: 800,
                  border: '1px solid #fca5a5'
                }}>
                  <AlertCircle style={{ width: '15px', height: '15px' }} />
                  <span>لم يتم تسجيل رقم المالك بعد</span>
                </span>
              )}
            </div>
          </div>

          {/* Section 1: Phone input */}
          <div style={{
            background: '#ffffff',
            border: '1.5px solid #fef08a',
            borderRadius: '14px',
            padding: '18px',
            marginBottom: '18px',
            boxShadow: '0 4px 14px rgba(0,0,0,0.02)'
          }}>
            <label style={{ display: 'block', fontSize: '14px', fontWeight: 800, color: '#854d0e', marginBottom: '6px' }}>
              📱 رقم هاتف المالك (سيف) الشخصي المعتمد للإشعارات:
            </label>
            <p style={{ margin: '0 0 10px', fontSize: '12.5px', color: '#713f12', lineHeight: '1.5' }}>
              أدخل الرقم بالصيغة المصرية المباشرة (مثل: <strong>01012345678</strong>) أو الدولية (مثل: <strong>201012345678</strong>). يتم حفظ الرقم وتحديثه تلقائياً في منظومة الصلاحيات وقاعدة البيانات.
            </p>

            <div style={{ display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' }}>
              <input
                type="text"
                value={waAlertsConfig.ownerWhatsAppNumber || ''}
                onChange={(e) => {
                  const val = e.target.value.replace(/[^0-9]/g, '');
                  setWaAlertsConfig(prev => ({ ...prev, ownerWhatsAppNumber: val }));
                }}
                placeholder="رقم واتساب المالك (مثال: 01012345678)"
                style={{
                  flex: 1,
                  maxWidth: '360px',
                  padding: '10px 14px',
                  borderRadius: '10px',
                  border: '2px solid #fde047',
                  fontSize: '14px',
                  fontFamily: 'monospace',
                  fontWeight: 800,
                  background: '#fefce8',
                  color: '#0f172a'
                }}
              />

              <button
                type="button"
                disabled={isSavingAlertsConfig}
                onClick={async () => {
                  const clean = normalizeAlertPhone(waAlertsConfig.ownerWhatsAppNumber);
                  if (!clean || clean.length < 9) {
                    showToast?.('⚠️ يرجى إدخال رقم هاتف صحيح للمالك');
                    return;
                  }
                  const next = { ...waAlertsConfig, ownerWhatsAppNumber: clean };
                  setWaAlertsConfig(next);
                  await handleSaveAlertsConfig(next, false);
                }}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  padding: '10px 18px',
                  borderRadius: '10px',
                  background: 'linear-gradient(135deg, #d97706, #b45309)',
                  color: '#ffffff',
                  border: 'none',
                  fontSize: '13px',
                  fontWeight: 800,
                  cursor: 'pointer',
                  boxShadow: '0 4px 12px rgba(217, 119, 6, 0.3)'
                }}
              >
                <span>💾 حفظ وتثبيت رقم المالك فوراً</span>
              </button>
            </div>
          </div>

          {/* Section 2: Outstock complaints toggle */}
          <div style={{
            background: '#ffffff',
            border: '1.5px solid #fde68a',
            borderRadius: '14px',
            padding: '18px',
            marginBottom: '18px',
            boxShadow: '0 4px 14px rgba(0,0,0,0.02)'
          }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '10px', marginBottom: '10px' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: '10px', cursor: 'pointer', margin: 0 }}>
                <input
                  type="checkbox"
                  checked={waAlertsConfig.notifyOwnerOnOutstockComplaints !== false}
                  onChange={(e) => {
                    const next = { ...waAlertsConfig, notifyOwnerOnOutstockComplaints: e.target.checked };
                    setWaAlertsConfig(next);
                    handleSaveAlertsConfig(next, false);
                  }}
                  style={{ width: '20px', height: '20px', accentColor: '#d97706', cursor: 'pointer' }}
                />
                <span style={{ fontSize: '14px', fontWeight: 800, color: '#92400e' }}>
                  تفعيل إرسال إشعار فوري للمالك عند رفع الصيدلية شكوى في نظام النواقص 🚨
                </span>
              </label>
              <span style={{ fontSize: '12px', background: '#fef3c7', color: '#92400e', padding: '3px 10px', borderRadius: '10px', fontWeight: 800 }}>
                {waAlertsConfig.notifyOwnerOnOutstockComplaints !== false ? '🟢 التنبيه التلقائي مفعل' : '🔴 متوقف'}
              </span>
            </div>

            <p style={{ margin: 0, fontSize: '12.5px', color: '#78350f', lineHeight: '1.6' }}>
              فور قيام الصيدلي في أي فرع برفع شكوى نواقص (تأخر الرد على صنف، صنف عاجل غير متوفر، أو مشكلة تسعير)، يتم إرسال تنبيه واتساب مباشر إلى هاتف المالك يحتوي على: كود الطلب، اسم الصيدلي، اسم الفرع، اسم الصنف، ونص الشكوى للتدخل الفوري.
            </p>
          </div>

          {/* Section 3: Live Test Alert to Owner */}
          <div style={{
            background: 'linear-gradient(135deg, rgba(217, 119, 6, 0.06) 0%, rgba(180, 83, 9, 0.02) 100%)',
            border: '1.5px solid rgba(217, 119, 6, 0.3)',
            borderRadius: '14px',
            padding: '16px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: '12px'
          }}>
            <div>
              <span style={{ fontSize: '13.5px', fontWeight: 800, color: '#92400e', display: 'flex', alignItems: 'center', gap: '8px' }}>
                <Sparkles style={{ width: '16px', height: '16px' }} />
                <span>فحص واختبار إشعار شكوى تجريبي لهاتف المالك:</span>
              </span>
              <p style={{ margin: '3px 0 0', fontSize: '12px', color: '#78350f' }}>
                يقوم النظام بإرسال رسالة تجريبية تحاكي شكوى نواقص فعلية للتأكد من ربط هاتف المالك بنجاح.
              </p>
            </div>

            <button
              type="button"
              disabled={isTestingAlert || !waAlertsConfig.ownerWhatsAppNumber}
              onClick={() => handleTestAlert(waAlertsConfig.ownerWhatsAppNumber, 'outstock_complaint', 'owner')}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '8px',
                padding: '10px 20px',
                borderRadius: '10px',
                background: waAlertsConfig.ownerWhatsAppNumber ? 'linear-gradient(135deg, #d97706, #b45309)' : '#cbd5e1',
                color: '#ffffff',
                border: 'none',
                fontSize: '13px',
                fontWeight: 800,
                cursor: (isTestingAlert || !waAlertsConfig.ownerWhatsAppNumber) ? 'not-allowed' : 'pointer',
                boxShadow: waAlertsConfig.ownerWhatsAppNumber ? '0 4px 14px rgba(217, 119, 6, 0.35)' : 'none'
              }}
            >
              <Crown style={{ width: '15px', height: '15px' }} />
              <span>{isTestingAlert ? 'جاري الإرسال التجريبي...' : '👑 إرسال إشعار شكوى تجريبي للمالك الآن'}</span>
            </button>
          </div>
        </div>
      )}

      {/* ── تبويب 4: نظام المراقبة الذكي للأجهزة والتسوية التلقائية ── */}
      {activeMainTab === 'watchdogAndReconciliation' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '20px', marginBottom: '22px' }}>
          {/* 1. نظام المراقبة الذكي للأجهزة (Device Watchdog) */}
          <div style={{
            background: 'var(--surface)',
            border: `1.5px solid ${waAlertsConfig.watchdogEnabled !== false ? '#38bdf8' : 'var(--border)'}`,
            borderRadius: '16px',
            padding: '22px 24px',
            boxShadow: '0 6px 20px rgba(0,0,0,0.04)'
          }}>
            <div style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: '14px',
              borderBottom: '1px solid var(--border)',
              paddingBottom: '16px',
              marginBottom: '16px'
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                <div style={{
                  width: '46px',
                  height: '46px',
                  borderRadius: '12px',
                  background: 'linear-gradient(135deg, #0284c7, #0369a1)',
                  color: '#ffffff',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontSize: '22px'
                }}>
                  <Wifi style={{ width: '22px', height: '22px' }} />
                </div>
                <div>
                  <h4 style={{ margin: 0, fontSize: '16px', fontWeight: 800, color: '#0369a1' }}>
                    نظام المراقبة الذكي للأجهزة (Device Watchdog & WhatsApp Alerts) 🛰️
                  </h4>
                  <p style={{ margin: '3px 0 0', fontSize: '12px', color: 'var(--text-secondary, #64748b)' }}>
                    فحص دوري لنبض ماكينات البصمة بالصيدليات وإرسال تنبيهات فورية عند انقطاع الاتصال وعند استعادته
                  </p>
                </div>
              </div>

              <label style={{ display: 'flex', alignItems: 'center', gap: '10px', cursor: 'pointer' }}>
                <span style={{ fontSize: '13px', fontWeight: 700 }}>
                  {waAlertsConfig.watchdogEnabled !== false ? '🟢 المراقبة مفعلة' : '🔴 المراقبة متوقفة'}
                </span>
                <input
                  type="checkbox"
                  checked={waAlertsConfig.watchdogEnabled !== false}
                  onChange={(e) => {
                    const next = { ...waAlertsConfig, watchdogEnabled: e.target.checked };
                    setWaAlertsConfig(next);
                    handleSaveAlertsConfig(next, false);
                  }}
                  style={{ width: '20px', height: '20px', accentColor: '#0284c7', cursor: 'pointer' }}
                />
              </label>
            </div>

            {waAlertsConfig.watchdogEnabled !== false && (
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '14px', flexWrap: 'wrap' }}>
                  <span style={{ fontSize: '13px', fontWeight: 700, color: 'var(--text)' }}>
                    ⏱️ مهلة اعتبار الجهاز غير متصل (بالدقائق):
                  </span>
                  <input
                    type="number"
                    min="3"
                    max="60"
                    value={waAlertsConfig.watchdogTimeoutMinutes || 10}
                    onChange={(e) => {
                      const val = parseInt(e.target.value, 10) || 10;
                      setWaAlertsConfig(prev => ({ ...prev, watchdogTimeoutMinutes: val }));
                    }}
                    onBlur={() => handleSaveAlertsConfig(null, true)}
                    style={{ width: '75px', padding: '6px 8px', borderRadius: '8px', border: '1.5px solid var(--border)', fontSize: '13px', fontWeight: 800, textAlign: 'center' }}
                  />
                  <span style={{ fontSize: '12px', color: 'var(--text-secondary, #64748b)' }}>
                    (إذا لم يرسل الجهاز نبضاً خلال هذه المدة يتم إرسال تنبيه انقطاع فوري للإدارة)
                  </span>
                </div>

                <label style={{ display: 'block', fontSize: '13px', fontWeight: 800, color: '#0369a1', marginBottom: '6px' }}>
                  📱 أرقام هواتف مخصصة لاستلام تنبيهات انقطاع وعودة الأجهزة:
                </label>
                <div style={{ display: 'flex', gap: '8px', marginBottom: '10px' }}>
                  <input
                    type="text"
                    value={newWatchdogPhone}
                    onChange={(e) => setNewWatchdogPhone(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleAddPhoneChip('watchdogRecipientPhones', newWatchdogPhone, setNewWatchdogPhone);
                      }
                    }}
                    placeholder="مثال: 01080739315 أو 201080739315"
                    style={{ flex: 1, padding: '8px 12px', borderRadius: '8px', border: '1.5px solid var(--border)', fontSize: '13px', fontFamily: 'monospace' }}
                  />
                  <button
                    type="button"
                    onClick={() => handleAddPhoneChip('watchdogRecipientPhones', newWatchdogPhone, setNewWatchdogPhone)}
                    style={{ padding: '8px 16px', borderRadius: '8px', background: '#0284c7', color: '#ffffff', border: 'none', fontWeight: 800, cursor: 'pointer', fontSize: '13px' }}
                  >
                    ➕ إضافة وتثبيت
                  </button>
                </div>

                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', minHeight: '36px', padding: '8px', background: 'var(--surface-variant, #f8fafc)', borderRadius: '10px', border: '1px solid var(--border)', marginBottom: '14px' }}>
                  {(waAlertsConfig.watchdogRecipientPhones || []).length === 0 ? (
                    <span style={{ fontSize: '12px', color: 'var(--muted)' }}>
                      لم تُحدد أرقام خاصة بالمراقبة (سيتم الإرسال تلقائياً لأرقام الإدارة العليا المسجلة).
                    </span>
                  ) : (
                    waAlertsConfig.watchdogRecipientPhones.map(ph => (
                      <span
                        key={ph}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '6px',
                          padding: '3px 10px',
                          borderRadius: '16px',
                          background: '#e0f2fe',
                          border: '1px solid #7dd3fc',
                          color: '#0369a1',
                          fontSize: '12px',
                          fontFamily: 'monospace',
                          fontWeight: 800
                        }}
                      >
                        <span>🛰️ {ph}</span>
                        <button
                          type="button"
                          onClick={() => handleRemovePhoneChip('watchdogRecipientPhones', ph)}
                          style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#dc2626', fontWeight: 800, padding: 0 }}
                        >
                          ✕
                        </button>
                      </span>
                    ))
                  )}
                </div>

                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    disabled={isTestingAlert}
                    onClick={() => handleTestAlert(null, 'device_offline', 'admin')}
                    style={{
                      padding: '7px 14px',
                      borderRadius: '8px',
                      background: '#fef2f2',
                      border: '1px solid #fecaca',
                      color: '#dc2626',
                      fontSize: '12px',
                      fontWeight: 800,
                      cursor: isTestingAlert ? 'wait' : 'pointer'
                    }}
                  >
                    ⚠️ تجربة إشعار انقطاع الاتصال (Offline Test)
                  </button>
                  <button
                    type="button"
                    disabled={isTestingAlert}
                    onClick={() => handleTestAlert(null, 'device_online', 'admin')}
                    style={{
                      padding: '7px 14px',
                      borderRadius: '8px',
                      background: '#f0fdf4',
                      border: '1px solid #bbf7d0',
                      color: '#16a34a',
                      fontSize: '12px',
                      fontWeight: 800,
                      cursor: isTestingAlert ? 'wait' : 'pointer'
                    }}
                  >
                    🟢 تجربة إشعار عودة الاتصال (Online Test)
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* 2. تقرير التسوية التلقائي بعد الاسترداد (Reconciliation) */}
          <div style={{
            background: 'var(--surface)',
            border: `1.5px solid ${waAlertsConfig.reconciliationEnabled !== false ? '#c084fc' : 'var(--border)'}`,
            borderRadius: '16px',
            padding: '22px 24px',
            boxShadow: '0 6px 20px rgba(0,0,0,0.04)'
          }}>
            <div style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: '14px',
              borderBottom: '1px solid var(--border)',
              paddingBottom: '16px',
              marginBottom: '16px'
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                <div style={{
                  width: '46px',
                  height: '46px',
                  borderRadius: '12px',
                  background: 'linear-gradient(135deg, #7e22ce, #6b21a8)',
                  color: '#ffffff',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontSize: '22px'
                }}>
                  <CheckSquare style={{ width: '22px', height: '22px' }} />
                </div>
                <div>
                  <h4 style={{ margin: 0, fontSize: '16px', fontWeight: 800, color: '#7e22ce' }}>
                    تقرير التسوية التلقائي بعد الاسترداد (Post-Recovery Reconciliation) 📊
                  </h4>
                  <p style={{ margin: '3px 0 0', fontSize: '12px', color: 'var(--text-secondary, #64748b)' }}>
                    إرسال تقرير تسوية شامل عبر واتساب فور استلام الحركات المتراكمة بعد عودة الإنترنت للفرع
                  </p>
                </div>
              </div>

              <label style={{ display: 'flex', alignItems: 'center', gap: '10px', cursor: 'pointer' }}>
                <span style={{ fontSize: '13px', fontWeight: 700 }}>
                  {waAlertsConfig.reconciliationEnabled !== false ? '🟢 التسوية مفعلة' : '🔴 التسوية متوقفة'}
                </span>
                <input
                  type="checkbox"
                  checked={waAlertsConfig.reconciliationEnabled !== false}
                  onChange={(e) => {
                    const next = { ...waAlertsConfig, reconciliationEnabled: e.target.checked };
                    setWaAlertsConfig(next);
                    handleSaveAlertsConfig(next, false);
                  }}
                  style={{ width: '20px', height: '20px', accentColor: '#7e22ce', cursor: 'pointer' }}
                />
              </label>
            </div>

            {waAlertsConfig.reconciliationEnabled !== false && (
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '14px', flexWrap: 'wrap' }}>
                  <span style={{ fontSize: '13px', fontWeight: 700, color: 'var(--text)' }}>
                    📥 الحد الأدنى للبصمات المتراكمة لإرسال التقرير:
                  </span>
                  <input
                    type="number"
                    min="1"
                    max="50"
                    value={waAlertsConfig.reconciliationMinBatchSize || 3}
                    onChange={(e) => {
                      const val = parseInt(e.target.value, 10) || 3;
                      setWaAlertsConfig(prev => ({ ...prev, reconciliationMinBatchSize: val }));
                    }}
                    onBlur={() => handleSaveAlertsConfig(null, true)}
                    style={{ width: '70px', padding: '6px 8px', borderRadius: '8px', border: '1.5px solid var(--border)', fontSize: '13px', fontWeight: 800, textAlign: 'center' }}
                  />
                  <span style={{ fontSize: '12px', color: 'var(--text-secondary, #64748b)' }}>
                    (حركات بصمة متراكمة تم رفعها دفعة واحدة بعد عودة الاتصال)
                  </span>
                </div>

                <label style={{ display: 'block', fontSize: '13px', fontWeight: 800, color: '#7e22ce', marginBottom: '6px' }}>
                  📱 أرقام هواتف مخصصة لاستلام تقرير التسوية التلقائي:
                </label>
                <div style={{ display: 'flex', gap: '8px', marginBottom: '10px' }}>
                  <input
                    type="text"
                    value={newReconciliationPhone}
                    onChange={(e) => setNewReconciliationPhone(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleAddPhoneChip('reconciliationRecipientPhones', newReconciliationPhone, setNewReconciliationPhone);
                      }
                    }}
                    placeholder="مثال: 01080739315 أو 201080739315"
                    style={{ flex: 1, padding: '8px 12px', borderRadius: '8px', border: '1.5px solid var(--border)', fontSize: '13px', fontFamily: 'monospace' }}
                  />
                  <button
                    type="button"
                    onClick={() => handleAddPhoneChip('reconciliationRecipientPhones', newReconciliationPhone, setNewReconciliationPhone)}
                    style={{ padding: '8px 16px', borderRadius: '8px', background: '#7e22ce', color: '#ffffff', border: 'none', fontWeight: 800, cursor: 'pointer', fontSize: '13px' }}
                  >
                    ➕ إضافة وتثبيت
                  </button>
                </div>

                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', minHeight: '36px', padding: '8px', background: 'var(--surface-variant, #f8fafc)', borderRadius: '10px', border: '1px solid var(--border)', marginBottom: '14px' }}>
                  {(waAlertsConfig.reconciliationRecipientPhones || []).length === 0 ? (
                    <span style={{ fontSize: '12px', color: 'var(--muted)' }}>
                      لم تُحدد أرقام خاصة بتقرير التسوية (سيتم الإرسال تلقائياً لأرقام الإدارة العليا المسجلة).
                    </span>
                  ) : (
                    waAlertsConfig.reconciliationRecipientPhones.map(ph => (
                      <span
                        key={ph}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '6px',
                          padding: '3px 10px',
                          borderRadius: '16px',
                          background: '#f3e8ff',
                          border: '1px solid #d8b4fe',
                          color: '#7e22ce',
                          fontSize: '12px',
                          fontFamily: 'monospace',
                          fontWeight: 800
                        }}
                      >
                        <span>📊 {ph}</span>
                        <button
                          type="button"
                          onClick={() => handleRemovePhoneChip('reconciliationRecipientPhones', ph)}
                          style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#dc2626', fontWeight: 800, padding: 0 }}
                        >
                          ✕
                        </button>
                      </span>
                    ))
                  )}
                </div>

                <div>
                  <button
                    type="button"
                    disabled={isTestingAlert}
                    onClick={() => handleTestAlert(null, 'reconciliation_report', 'admin')}
                    style={{
                      padding: '7px 14px',
                      borderRadius: '8px',
                      background: '#faf5ff',
                      border: '1px solid #d8b4fe',
                      color: '#7e22ce',
                      fontSize: '12px',
                      fontWeight: 800,
                      cursor: isTestingAlert ? 'wait' : 'pointer'
                    }}
                  >
                    📊 تجربة إرسال تقرير تسوية استرداد تجريبي (Test Report)
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ── تبويب 5: إشعارات القرارات الإدارية (قبول / رفض) ── */}
      {activeMainTab === 'decisions' && (
        <div style={{
          background: isAutoNotifyOnDecision
            ? 'linear-gradient(135deg, rgba(16, 185, 129, 0.06) 0%, rgba(5, 150, 105, 0.02) 100%)'
            : 'linear-gradient(135deg, rgba(239, 68, 68, 0.05) 0%, rgba(185, 28, 28, 0.02) 100%)',
          border: `1.5px solid ${isAutoNotifyOnDecision ? '#10b981' : 'rgba(239, 68, 68, 0.35)'}`,
          borderRadius: '16px',
          padding: '22px 24px',
          marginBottom: '22px',
          boxShadow: isAutoNotifyOnDecision
            ? '0 6px 20px rgba(16, 185, 129, 0.08)'
            : '0 6px 20px rgba(0, 0, 0, 0.04)',
          transition: 'all 0.3s ease'
        }}>
          {/* رأس البطاقة ومفتاح التبديل الذكي */}
          <div style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: '16px',
            borderBottom: '1px solid var(--border)',
            paddingBottom: '16px',
            marginBottom: '18px'
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
              <div style={{
                width: '46px',
                height: '46px',
                borderRadius: '12px',
                background: isAutoNotifyOnDecision
                  ? 'linear-gradient(135deg, #10b981, #059669)'
                  : 'linear-gradient(135deg, #94a3b8, #64748b)',
                color: '#ffffff',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: '22px',
                boxShadow: isAutoNotifyOnDecision
                  ? '0 4px 14px rgba(16, 185, 129, 0.35)'
                  : 'none'
              }}>
                <Bell style={{ width: '22px', height: '22px' }} />
              </div>

              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                  <h4 style={{ margin: 0, fontSize: '16px', fontWeight: 800, color: 'var(--text)' }}>
                    إشعارات قرارات الطلبات التلقائية عبر الواتساب (قبول / رفض)
                  </h4>
                  {isAutoNotifyOnDecision ? (
                    <span style={{
                      fontSize: '11.5px',
                      background: '#d1fae5',
                      color: '#065f46',
                      padding: '3px 10px',
                      borderRadius: '20px',
                      fontWeight: 800,
                      display: 'flex',
                      alignItems: 'center',
                      gap: '4px'
                    }}>
                      <CheckCircle2 style={{ width: '13px', height: '13px' }} />
                      مفعّلة تلقائياً
                    </span>
                  ) : (
                    <span style={{
                      fontSize: '11.5px',
                      background: '#fee2e2',
                      color: '#991b1b',
                      padding: '3px 10px',
                      borderRadius: '20px',
                      fontWeight: 800,
                      display: 'flex',
                      alignItems: 'center',
                      gap: '4px'
                    }}>
                      <AlertCircle style={{ width: '13px', height: '13px' }} />
                      معطّلة حالياً
                    </span>
                  )}
                </div>
                <p style={{ margin: '4px 0 0 0', fontSize: '12.5px', color: 'var(--muted)', maxWidth: '650px', lineHeight: 1.5 }}>
                  عند تفعيل هذا الخيار، سيقوم النظام تلقائياً بإرسال رسالة واتساب رسمية وموثقة إلى هاتف الموظف فور قيام الإدارة باعتماد أو رفض أي طلب (إجازات، أذونات، سلف، تظلمات جزاءات، استقالات، تبديل ورديات، إلخ) دون أي تدخل يدوي.
                </p>
              </div>
            </div>

            {/* مفتاح التبديل (Switch Button) */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
              <span style={{
                fontSize: '13px',
                fontWeight: 700,
                color: isAutoNotifyOnDecision ? '#059669' : 'var(--muted)'
              }}>
                {isAutoNotifyOnDecision ? 'الإشعارات تعمل' : 'الإشعارات متوقفة'}
              </span>
              <button
                type="button"
                disabled={isUpdatingAutoNotify}
                onClick={() => handleToggleAutoNotify(!isAutoNotifyOnDecision)}
                aria-label="تفعيل أو تعطيل إشعارات الواتساب للطلبات"
                style={{
                  width: '56px',
                  height: '30px',
                  borderRadius: '30px',
                  background: isAutoNotifyOnDecision ? '#10b981' : '#cbd5e1',
                  border: 'none',
                  position: 'relative',
                  cursor: isUpdatingAutoNotify ? 'not-allowed' : 'pointer',
                  transition: 'background 0.25s ease',
                  padding: '3px',
                  display: 'flex',
                  alignItems: 'center',
                  boxShadow: isAutoNotifyOnDecision ? '0 2px 8px rgba(16, 185, 129, 0.4)' : 'inset 0 1px 3px rgba(0,0,0,0.1)'
                }}
              >
                <div style={{
                  width: '24px',
                  height: '24px',
                  borderRadius: '50%',
                  background: '#ffffff',
                  boxShadow: '0 2px 4px rgba(0,0,0,0.2)',
                  transform: isAutoNotifyOnDecision ? 'translateX(-26px)' : 'translateX(0)',
                  transition: 'transform 0.25s cubic-bezier(0.4, 0, 0.2, 1)'
                }} />
              </button>
            </div>
          </div>

          {/* أنواع الطلبات المشمولة بالإشعار التلقائي */}
          <div style={{
            display: 'flex',
            gap: '8px',
            flexWrap: 'wrap',
            alignItems: 'center',
            marginBottom: '16px'
          }}>
            <span style={{ fontSize: '12px', fontWeight: 800, color: 'var(--muted)' }}>
              📋 الطلبات المدعومة تلقائياً:
            </span>
            {[
              { label: '🏖️ الإجازات', desc: 'عادية وعارضة ومرضية' },
              { label: '⏰ أذونات الاستئذان', desc: 'تأخير وانصراف مبكر' },
              { label: '💳 السلف والعهد', desc: 'اعتماد الخصم والأقساط' },
              { label: '⚖️ تظلمات الجزاءات', desc: 'قبول أو رفض الاعتراض' },
              { label: '🔄 تبديل الورديات', desc: 'تحديث جداول الدوام' },
              { label: '🚪 طلبات الاستقالة', desc: 'موافقة إنهاء الخدمة' },
              { label: '⏱️ البصمات الذكية', desc: 'اعتماد وتعديل البصمة' }
            ].map((tag, idx) => (
              <span
                key={idx}
                title={tag.desc}
                style={{
                  fontSize: '11.5px',
                  fontWeight: 700,
                  padding: '4px 10px',
                  borderRadius: '8px',
                  background: isAutoNotifyOnDecision ? 'rgba(16, 185, 129, 0.1)' : 'rgba(0,0,0,0.04)',
                  border: isAutoNotifyOnDecision ? '1px solid rgba(16, 185, 129, 0.25)' : '1px solid var(--border)',
                  color: isAutoNotifyOnDecision ? '#065f46' : 'var(--muted)'
                }}
              >
                {tag.label}
              </span>
            ))}
          </div>

          {/* قسم المعاينة الحية واختبار الإرسال التجريبي */}
          <div style={{
            background: 'var(--card-bg, rgba(255,255,255,0.7))',
            border: '1px solid var(--border)',
            borderRadius: '12px',
            padding: '16px'
          }}>
            <div style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: '12px',
              marginBottom: '12px'
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <span style={{ fontSize: '13px', fontWeight: 800 }}>
                  📱 المعاينة الحية لرسالة الواتساب:
                </span>
                <div style={{ display: 'inline-flex', background: 'var(--bg, #f1f5f9)', padding: '2px', borderRadius: '8px', border: '1px solid var(--border)' }}>
                  <button
                    type="button"
                    onClick={() => setDecisionPreviewStatus('approved')}
                    style={{
                      border: 'none',
                      padding: '5px 12px',
                      borderRadius: '6px',
                      fontSize: '12px',
                      fontWeight: 800,
                      cursor: 'pointer',
                      background: decisionPreviewStatus === 'approved' ? '#10b981' : 'transparent',
                      color: decisionPreviewStatus === 'approved' ? '#ffffff' : 'var(--text)'
                    }}
                  >
                    ✅ حالة القبول والاعتماد
                  </button>
                  <button
                    type="button"
                    onClick={() => setDecisionPreviewStatus('rejected')}
                    style={{
                      border: 'none',
                      padding: '5px 12px',
                      borderRadius: '6px',
                      fontSize: '12px',
                      fontWeight: 800,
                      cursor: 'pointer',
                      background: decisionPreviewStatus === 'rejected' ? '#dc2626' : 'transparent',
                      color: decisionPreviewStatus === 'rejected' ? '#ffffff' : 'var(--text)'
                    }}
                  >
                    ❌ حالة الرفض
                  </button>
                </div>
              </div>

              {/* أداة فحص وإرسال إشعار تجريبي */}
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                <select
                  value={testNotificationEmpId}
                  onChange={(e) => setTestNotificationEmpId(e.target.value)}
                  style={{
                    fontSize: '12px',
                    padding: '6px 10px',
                    borderRadius: '8px',
                    border: '1px solid var(--border)',
                    background: 'var(--surface)',
                    color: 'var(--text)'
                  }}
                >
                  <option value="">-- اختر موظف للإرسال التجريبي --</option>
                  {employees.map(e => (
                    <option key={e.id} value={e.id}>
                      {getEmpDisplayName(e)} ({e.code || 'EMP'}) {getEmpWhatsAppPhone(e) ? `📞 +${getEmpWhatsAppPhone(e)}` : '⚠️ بلا هاتف'}
                    </option>
                  ))}
                </select>

                <button
                  type="button"
                  className="btn"
                  disabled={isSendingTestDecision}
                  onClick={handleSendTestDecisionNotification}
                  style={{
                    background: '#0284c7',
                    color: '#ffffff',
                    fontSize: '12px',
                    fontWeight: 800,
                    padding: '6px 14px',
                    borderRadius: '8px',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '6px',
                    cursor: isSendingTestDecision ? 'not-allowed' : 'pointer'
                  }}
                >
                  <Send style={{ width: '13px', height: '13px' }} className={isSendingTestDecision ? 'animate-spin' : ''} />
                  <span>{isSendingTestDecision ? 'جاري الإرسال...' : '🧪 إرسال إشعار تجريبي'}</span>
                </button>
              </div>
            </div>

            {/* فقاعة محاكاة واتساب الواقعية */}
            <div style={{
              background: 'rgba(217, 253, 211, 0.35)',
              border: '1px solid rgba(16, 185, 129, 0.25)',
              borderRadius: '12px',
              padding: '14px 18px',
              fontSize: '12.5px',
              lineHeight: 1.6,
              color: 'var(--text)',
              whiteSpace: 'pre-wrap',
              fontFamily: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
              direction: 'rtl',
              boxShadow: '0 2px 8px rgba(0, 0, 0, 0.03)'
            }}>
              {sampleDecisionMessageText}
            </div>
          </div>
        </div>
      )}

      {/* ── تبويب 1: كشوفات المرتبات والمراسلات العامة ── */}
      {activeMainTab === 'payslips' && (
        <>
          {/* ── قسم اختيار القوالب الجاهزة والتخصيص ─────────────────────────────── */}
          <div style={{
            background: 'var(--surface)',
            border: '1px solid var(--border)',
            borderRadius: '16px',
            padding: '20px',
            marginBottom: '22px'
          }}>
            {/* شريط تبويبات فئات القوالب */}
            <div style={{ marginBottom: '16px' }}>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: 800, marginBottom: '8px', color: 'var(--text)' }}>
                اختر فئة القالب الجاهز:
              </label>
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                {WHATSAPP_TEMPLATE_CATEGORIES.map((cat) => {
                  const active = selectedCategory === cat.id;
                  return (
                    <button
                      key={cat.id}
                      type="button"
                      onClick={() => {
                        setSelectedCategory(cat.id);
                        const firstInCat = READY_WHATSAPP_TEMPLATES.find(t => t.category === cat.id);
                        if (firstInCat) setSelectedTemplateId(firstInCat.id);
                      }}
                      style={{
                        padding: '8px 16px',
                        borderRadius: '10px',
                        fontSize: '13px',
                        fontWeight: 800,
                        cursor: 'pointer',
                        transition: 'all 0.15s ease',
                        border: active ? '1.5px solid #10b981' : '1px solid var(--border)',
                        background: active ? 'linear-gradient(135deg, #059669, #10b981)' : 'var(--card-bg, rgba(255,255,255,0.05))',
                        color: active ? '#ffffff' : 'var(--text)',
                        boxShadow: active ? '0 4px 12px rgba(16, 185, 129, 0.3)' : 'none'
                      }}
                    >
                      {cat.name}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* شبكة القوالب التابعة للفئة */}
            <div style={{ marginBottom: '16px' }}>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: 800, marginBottom: '8px', color: 'var(--text)' }}>
                القوالب المتاحة:
              </label>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '10px' }}>
                {currentCategoryTemplates.map((tpl) => {
                  const isSelected = selectedTemplateId === tpl.id;
                  return (
                    <div
                      key={tpl.id}
                      onClick={() => setSelectedTemplateId(tpl.id)}
                      style={{
                        padding: '12px 14px',
                        borderRadius: '12px',
                        cursor: 'pointer',
                        border: isSelected ? '1.5px solid #10b981' : '1px solid var(--border)',
                        background: isSelected ? 'rgba(16, 185, 129, 0.12)' : 'rgba(0,0,0,0.02)',
                        transition: 'all 0.15s ease',
                        display: 'flex',
                        alignItems: 'center',
                        gap: '10px'
                      }}
                    >
                      <span style={{ fontSize: '20px' }}>{tpl.icon}</span>
                      <div style={{ flexGrow: 1 }}>
                        <div style={{ fontSize: '13px', fontWeight: 800, color: isSelected ? '#059669' : 'var(--text)' }}>
                          {tpl.title}
                        </div>
                        {tpl.supportsPdf && (
                          <span style={{ fontSize: '11px', color: '#059669', fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: '3px' }}>
                            <FileText style={{ width: '11px', height: '11px' }} /> يدعم إرفاق PDF
                          </span>
                        )}
                      </div>
                      {isSelected && <CheckCircle2 style={{ width: '18px', height: '18px', color: '#10b981' }} />}
                    </div>
                  );
                })}
              </div>
            </div>

            {/* فلاتر الاستهداف والفرع */}
            <form onSubmit={handleSendBroadcast}>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '12px', marginBottom: '16px' }}>
                <div className="field">
                  <label style={{ fontSize: '12.5px', fontWeight: 700 }}>تصفية حسب الفرع</label>
                  <select value={selectedBranch} onChange={(e) => setSelectedBranch(e.target.value)}>
                    <option value="">-- جميع فروع الصيدليات ({employees.length} موظف) --</option>
                    {branches.map((b) => (
                      <option key={b.id} value={b.id}>{b.name}</option>
                    ))}
                  </select>
                </div>

                <div className="field">
                  <label style={{ fontSize: '12.5px', fontWeight: 700 }}>تحديد موظف محدد (اختياري)</label>
                  <select value={targetEmpId} onChange={(e) => setTargetEmpId(e.target.value)}>
                    <option value="">-- إرسال جماعي لكافة موظفي الفرع المختار ({filteredEmployees.length} موظف) --</option>
                    {filteredEmployees.map((emp) => (
                      <option key={emp.id} value={emp.id}>{getEmpDisplayName(emp)} ({emp.code})</option>
                    ))}
                  </select>
                </div>
              </div>

              {/* خيار إرفاق ملف الـ PDF المعتمد */}
              {selectedTemplate?.supportsPdf && (
                <div style={{
                  background: 'rgba(16, 185, 129, 0.1)',
                  border: '1.5px solid rgba(16, 185, 129, 0.35)',
                  padding: '12px 16px',
                  borderRadius: '12px',
                  marginBottom: '16px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  gap: '10px'
                }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '10px', cursor: 'pointer', margin: 0 }}>
                    <input
                      type="checkbox"
                      checked={attachPdfPayslip}
                      onChange={(e) => setAttachPdfPayslip(e.target.checked)}
                      style={{ width: '18px', height: '18px', accentColor: '#10b981', cursor: 'pointer' }}
                    />
                    <div>
                      <strong style={{ fontSize: '13.5px', color: 'var(--text)' }}>
                        {selectedTemplate?.category === 'promotions'
                          ? '📜 إرفاق شهادة زيادة الراتب كـ PDF رسمي معتمد مع كل رسالة واتساب'
                          : '📄 إرفاق كشف المرتب كملف PDF معتمد مع كل رسالة واتساب'}
                      </strong>
                      <div style={{ fontSize: '11.5px', color: 'var(--muted)' }}>
                        {selectedTemplate?.category === 'promotions'
                          ? 'يقوم السيرفر بتوليد شهادة زيادة راتب رسمية فاخرة A4 لكل موظف بقرار ونسبة الزيادة وإرسالها فوراً كمستند معتمد.'
                          : 'يقوم محرك التطبيق المكتبي بتوليد ملف PDF عالي الدقة A4 لكل موظف بمفردات مرتبه وإرساله فوراً كمستند معتمد.'}
                      </div>
                    </div>
                  </label>

                  {attachPdfPayslip && (
                    <span style={{ fontSize: '12px', background: '#10b981', color: '#fff', padding: '3px 10px', borderRadius: '12px', fontWeight: 800 }}>
                      ✓ مفعل
                    </span>
                  )}
                </div>
              )}

              {/* محرر ومعاينة نص الرسالة */}
              <div className="field" style={{ marginBottom: '16px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
                  <label style={{ fontSize: '13px', fontWeight: 800, margin: 0 }}>
                    نص الرسالة (المعاينة الحية والتعديل الحر):
                  </label>
                  {previewEmp && (
                    <span style={{ fontSize: '11.5px', color: 'var(--muted)' }}>
                      المعاينة الحية للموظف: <strong>{getEmpDisplayName(previewEmp)}</strong>
                    </span>
                  )}
                </div>
                <textarea
                  rows="9"
                  value={editableMessage}
                  onChange={(e) => setEditableMessage(e.target.value)}
                  placeholder="اكتب أو عدل نص الرسالة هنا..."
                  style={{
                    width: '100%',
                    padding: '14px',
                    borderRadius: '12px',
                    fontSize: '13.5px',
                    lineHeight: '1.6',
                    fontFamily: 'inherit',
                    border: '1px solid var(--border)'
                  }}
                />
              </div>

              {/* شريط أزرار الإرسال والإحصائيات */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
                <div style={{ fontSize: '12.5px', color: 'var(--muted)' }}>
                  🛡️ الإرسال محمي تلقائياً بتقنية الفواصل الزمنية (Anti-Ban) لمنع حظر الرقم من WhatsApp.
                </div>

                <div style={{ display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' }}>
                  {/* زر الإرسال المباشر واليدوي عبر WhatsApp Web (Fallback الذكي عند عدم توفر السيرفر أو للإنترنت الخارجي) */}
                  {previewEmp && (
                    <button
                      type="button"
                      className="btn"
                      style={{
                        padding: '12px 20px',
                        fontSize: '14px',
                        fontWeight: 800,
                        background: '#25D366',
                        color: '#ffffff',
                        border: 'none',
                        borderRadius: '12px',
                        boxShadow: '0 4px 14px rgba(37, 211, 102, 0.3)',
                        cursor: 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '8px',
                        transition: 'all 0.2s ease'
                      }}
                      onClick={() => handleDirectWhatsAppWeb(previewEmp)}
                      title="إرسال فوري ومباشر لهذا الموظف عبر فتح محادثة WhatsApp Web الرسمية (يعمل من أي متصفح دون الحاجة لسيرفر)"
                    >
                      <Smartphone style={{ width: '16px', height: '16px' }} />
                      <span>📲 إرسال مباشر عبر WhatsApp Web</span>
                    </button>
                  )}

                  <button
                    type="submit"
                    disabled={isSending}
                    className="btn btn-start"
                    style={{
                      padding: '12px 28px',
                      fontSize: '15px',
                      fontWeight: 800,
                      background: 'linear-gradient(135deg, #059669, #10b981)',
                      color: '#ffffff',
                      border: 'none',
                      borderRadius: '12px',
                      boxShadow: '0 6px 20px rgba(16, 185, 129, 0.4)',
                      cursor: isSending ? 'wait' : 'pointer',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '8px'
                    }}
                  >
                    <Send style={{ width: '16px', height: '16px' }} />
                    <span>
                      {isSending
                        ? (sendProgressText || 'جاري الإرسال...')
                        : targetEmpId
                          ? `إرسال إلى ${getEmpDisplayName(previewEmp || {})}`
                          : `إرسال إلى كافة موظفي الفرع (${filteredEmployees.length} موظف)`}
                    </span>
                  </button>
                </div>
              </div>
            </form>
          </div>

          {/* ── لوحة المتابعة الحية لإرسال كشوف الرواتب PDF (Live Dispatch Tracker) ── */}
          {activeBatchProgress && (
            <div style={{
              background: 'var(--surface)',
              border: '2px solid #10b981',
              borderRadius: '16px',
              padding: '16px 20px',
              marginBottom: '20px',
              boxShadow: '0 6px 20px rgba(16, 185, 129, 0.12)'
            }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px', marginBottom: '12px' }}>
                <div>
                  <h4 style={{ margin: 0, fontSize: '15px', fontWeight: 800, color: '#065f46' }}>
                    📡 المتابعة الحية لإرسال كشوف المرتبات ({activeBatchProgress.status === 'RUNNING' ? 'جاري التنفيذ...' : 'اكتملت الدفعة'})
                  </h4>
                  <div style={{ fontSize: '12px', color: '#475569', marginTop: '3px' }}>
                    تم الإرسال: <strong style={{ color: '#15803d' }}>{activeBatchProgress.sentCount}</strong> / {activeBatchProgress.totalCount}
                    {activeBatchProgress.failedCount > 0 && (
                      <> · فشل: <strong style={{ color: '#dc2626' }}>{activeBatchProgress.failedCount}</strong></>
                    )}
                    {activeBatchProgress.cacheHits > 0 && (
                      <> · من الكاش الفوري: <strong>{activeBatchProgress.cacheHits}</strong></>
                    )}
                    {activeBatchProgress.avgRenderMs > 0 && (
                      <> · متوسط توليد PDF: <strong>{activeBatchProgress.avgRenderMs}ms</strong></>
                    )}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: '8px' }}>
                  {activeBatchProgress.failedCount > 0 && activeBatchProgress.status !== 'RUNNING' && (
                    <button
                      type="button"
                      disabled={isRetryingFailedBatch}
                      onClick={handleRetryFailedPayrollBatch}
                      style={{ padding: '6px 12px', borderRadius: '8px', border: 'none', background: '#dc2626', color: '#fff', fontWeight: 800, fontSize: '12px', cursor: 'pointer' }}
                    >
                      {isRetryingFailedBatch ? 'جاري الإعادة...' : '🔄 إعادة إرسال الفاشل'}
                    </button>
                  )}
                  {activeBatchProgress.status !== 'RUNNING' && (
                    <button
                      type="button"
                      onClick={() => setActiveBatchProgress(null)}
                      style={{ padding: '6px 10px', borderRadius: '8px', border: '1px solid var(--border)', background: 'transparent', fontSize: '12px', cursor: 'pointer' }}
                    >
                      إخفاء
                    </button>
                  )}
                </div>
              </div>

              <div style={{ height: '8px', background: '#e2e8f0', borderRadius: '99px', overflow: 'hidden', marginBottom: '12px' }}>
                <div style={{
                  height: '100%',
                  width: `${Math.min(100, Math.round((((activeBatchProgress.sentCount || 0) + (activeBatchProgress.failedCount || 0)) / Math.max(1, activeBatchProgress.totalCount || 1)) * 100))}%`,
                  background: activeBatchProgress.failedCount > 0 ? 'linear-gradient(90deg, #10b981, #f59e0b)' : 'linear-gradient(90deg, #059669, #10b981)',
                  transition: 'width 0.3s ease'
                }} />
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(210px, 1fr))', gap: '8px', maxHeight: '200px', overflowY: 'auto' }}>
                {(activeBatchProgress.items || []).map((it) => {
                  const st = it.status;
                  const bg = st === 'SENT' ? '#f0fdf4' : (st === 'FAILED' || st === 'FAILED_PDF_RENDER') ? '#fef2f2' : (st === 'SENDING' || st === 'RENDERING_PDF') ? '#eff6ff' : '#f8fafc';
                  const clr = st === 'SENT' ? '#15803d' : (st === 'FAILED' || st === 'FAILED_PDF_RENDER') ? '#dc2626' : (st === 'SENDING' || st === 'RENDERING_PDF') ? '#1d4ed8' : '#64748b';
                  const lbl = st === 'SENT' ? '✅ تم التسليم' : st === 'SENDING' ? '📤 جاري الإرسال' : st === 'RENDERING_PDF' ? '⚡ توليد PDF' : (st === 'FAILED' || st === 'FAILED_PDF_RENDER') ? `❌ ${it.error || 'فشل'}` : '⏳ بالانتظار';
                  return (
                    <div key={`${it.index}_${it.phone}`} style={{ padding: '7px 10px', borderRadius: '8px', background: bg, border: `1px solid ${clr}33`, fontSize: '11.5px' }}>
                      <div style={{ fontWeight: 800, color: '#0f172a', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{it.empName}</div>
                      <div style={{ color: clr, fontWeight: 700, marginTop: '2px' }}>
                        {lbl}{typeof it.renderMs === 'number' ? ` (${it.renderMs}ms${it.cacheHit ? ' كاش' : ''})` : ''}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* ── جدول الموظفين المستهدفين وحالة أرقام الهواتف ─────────────────────── */}
          <h4 style={{ margin: '0 0 12px 0', fontSize: '16px', fontWeight: 800 }}>
            👥 قائمة الموظفين المستهدفين بالإرسال ({filteredEmployees.length} موظف)
          </h4>
          <div className="table-responsive">
            <table className="bylaws-table">
              <thead>
                <tr>
                  <th>كود الموظف</th>
                  <th>اسم الموظف</th>
                  <th>الفرع</th>
                  <th>المسمى الوظيفي</th>
                  <th>رقم الهاتف</th>
                  <th>حالة الواتساب</th>
                </tr>
              </thead>
              <tbody>
                {filteredEmployees.length === 0 ? (
                  <tr>
                    <td colSpan="6" style={{ textAlign: 'center', color: 'var(--muted)', padding: '24px' }}>
                      لا يوجد موظفين مسجلين بهذا الفرع.
                    </td>
                  </tr>
                ) : (
                  filteredEmployees.map((emp) => {
                    const b = branches.find((br) => br.id === emp.branchId);
                    const empWaNum = getEmpWhatsAppPhone(emp);
                    const hasPhone = empWaNum && empWaNum.length >= 10;
                    // تحديد نوع الرقم: هل هو رقم مخصص للواتساب أم رقم افتراضي
                    const waPhoneObj = Array.isArray(emp.phones)
                      ? emp.phones.find(p => typeof p === 'object' && p?.type === 'whatsapp' && String(p?.number || '').replace(/\D/g, '').length >= 10)
                      : null;
                    const phoneLabel = empWaNum
                      ? (waPhoneObj ? `💬 ${empWaNum}` : `📱 ${empWaNum}`)
                      : '❌ بدون رقم';
                    return (
                      <tr key={emp.id}>
                        <td style={{ fontWeight: '700' }}>{emp.code}</td>
                        <td style={{ fontWeight: '800' }}>{getEmpDisplayName(emp)}</td>
                        <td>{b?.name || 'المركز الرئيسي'}</td>
                        <td>{emp.jobTitle || 'عضو كادر'}</td>
                        <td style={{ direction: 'ltr', textAlign: 'right', fontWeight: 700 }}>
                          {phoneLabel}
                        </td>
                        <td>
                          {hasPhone ? (
                            <span className="badge badge-success">🟢 جاهز للاستلام</span>
                          ) : (
                            <span className="badge badge-danger">🔴 غير مسجل رقم</span>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
