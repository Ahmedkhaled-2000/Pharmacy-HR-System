import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { getSocket } from '../../utils/socketClient';
import { exportBiometricPunchesExcel, deduplicatePunches } from '../../utils/biometricExcelExporter';
import { API_BASE_URL } from '../../utils/apiClient';
import LocalBiometricInspectorModal from './LocalBiometricInspectorModal';

const getBioUrl = (path) => {
  if (typeof path === 'string' && path.startsWith('http')) return path;
  const p = typeof path === 'string' ? (path.startsWith('/') ? path : `/${path}`) : '';
  const cleanPath = p.startsWith('/api/') ? p.slice(4) : p;
  return `${API_BASE_URL}${cleanPath}`;
};

const bioFetch = async (url, options = {}) => {
  const targetUrl = getBioUrl(url);
  const token = (typeof localStorage !== 'undefined' && (localStorage.getItem('app_auth_token') || localStorage.getItem('archive_token'))) || '';
  const role = (typeof localStorage !== 'undefined' && localStorage.getItem('app_auth_role')) || 'owner';
  const pass = (typeof localStorage !== 'undefined' && (localStorage.getItem('app_owner_password_snapshot') || localStorage.getItem('app_admin_password_snapshot'))) || 'owner123';

  const tenantKey = (typeof localStorage !== 'undefined' && (localStorage.getItem('app_tenant_storage_key') || localStorage.getItem('company_storage_key'))) || '';
  const companyId = (typeof localStorage !== 'undefined' && (localStorage.getItem('app_current_company_id') || localStorage.getItem('company_id'))) || '';

  const headers = {
    ...(options.headers || {}),
    ...(token ? { 'Authorization': `Bearer ${token}` } : {}),
    'X-App-Role': role,
    'X-App-Password': pass,
    ...(tenantKey ? { 'X-Tenant-Key': tenantKey } : {}),
    ...(companyId ? { 'X-Company-Id': companyId } : {}),
  };
  return fetch(targetUrl, { ...options, headers });
};

export default function BiometricDevicesCard({ state, showToast }) {
  const branches = state?.branches || [];
  const employees = state?.employees || [];

  const [activeSubTab, setActiveSubTab] = useState('devices'); // 'devices' | 'deviceUsers' | 'excelExport' | 'dispatch' | 'multiBranch' | 'hqEnroll' | 'whatsappAlerts' | 'mapping' | 'logs' | 'guide'
  const [devices, setDevices] = useState([]);
  const [logs, setLogs] = useState([]);
  const [profiles, setProfiles] = useState([]);
  const [templates, setTemplates] = useState([]);
  const [dispatchLogs, setDispatchLogs] = useState([]);
  const [isLoading, setIsLoading] = useState(false);
  const [isSimulating, setIsSimulating] = useState(false);

  // مستكشف مستخدمي الأجهزة الفعليين
  const [selectedDeviceSnForUsers, setSelectedDeviceSnForUsers] = useState('');
  const [deviceUsers, setDeviceUsers] = useState([]);
  const [allDeviceUsers, setAllDeviceUsers] = useState([]);
  const [isLoadingDeviceUsers, setIsLoadingDeviceUsers] = useState(false);
  const [editingDeviceUser, setEditingDeviceUser] = useState(null);

  // محرك الإكسيل الذكي المانع للتكرار
  const [excelDeviceSn, setExcelDeviceSn] = useState('ALL');
  const [excelEmpId, setExcelEmpId] = useState('ALL');
  const [excelBranchId, setExcelBranchId] = useState('ALL');
  const [excelDateFrom, setExcelDateFrom] = useState(() => new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10));
  const [excelDateTo, setExcelDateTo] = useState(() => new Date().toISOString().slice(0, 10));
  const [excelPunchType, setExcelPunchType] = useState('ALL'); // 'ALL' | 'check_in' | 'check_out'
  const [excelDedupEnabled, setExcelDedupEnabled] = useState(true);
  const [excelDedupMinutes, setExcelDedupMinutes] = useState(5);
  const [excelLiveMemoryScan, setExcelLiveMemoryScan] = useState(true);
  const [excelPerEmployeeSheets, setExcelPerEmployeeSheets] = useState(true);
  const [excelDetectAnomalies, setExcelDetectAnomalies] = useState(true);
  const [excelExportStatusStep, setExcelExportStatusStep] = useState('');
  const [isExportingExcel, setIsExportingExcel] = useState(false);

  // أكواد الفروع المتعددة للموظف (Multi-Branch Multi-PIN)
  const [branchPins, setBranchPins] = useState([]);
  const [newBranchPinEmpId, setNewBranchPinEmpId] = useState('');
  const [newBranchPinBranchId, setNewBranchPinBranchId] = useState('');
  const [newBranchPinVal, setNewBranchPinVal] = useState('');
  const [newBranchPinAutoDispatch, setNewBranchPinAutoDispatch] = useState(true);
  const [isSavingBranchPin, setIsSavingBranchPin] = useState(false);

  // قائمة الموظفين المفلوترين لصفحة تصدير إكسيل وفق الماكينة والفرع
  const filteredExcelEmployees = useMemo(() => {
    if (excelDeviceSn === 'ALL') {
      if (excelBranchId === 'ALL') return employees;
      return employees.filter(e => String(e.branchId || e.branch_id) === String(excelBranchId));
    }
    const dev = devices.find(d => d.serial_number === excelDeviceSn);
    const targetBranch = dev?.branch_id || branches.find(b => b.name === dev?.branch_name)?.id;

    return employees.filter(e => {
      // 1. يطابق فرع الماكينة
      if (targetBranch && String(e.branchId || e.branch_id) === String(targetBranch)) return true;
      // 2. يمتلك PIN مخصص لهذا الفرع
      if (targetBranch && branchPins.some(bp => String(bp.employee_id) === String(e.id) && String(bp.branch_id) === String(targetBranch))) return true;
      // 3. مسجل على الماكينة أو له قالب بيومتري مصدره هذه الماكينة
      if (templates.some(t => String(t.employee_id) === String(e.id) && t.source_device_sn === excelDeviceSn)) return true;
      return false;
    });
  }, [excelDeviceSn, excelBranchId, employees, devices, branches, branchPins, templates]);


  // القوالب الافتراضية الشاملة لإشعارات واتساب
  const DEFAULT_ATTENDANCE_TEMPLATES = {
    admin_check_in: `🔔 *إشعار تسجيل حضور لحظي* 🟢
━━━━━━━━━━━━━━━━━━━━━━
👤 *الموظف:* {employee_name}
🏢 *الفرع:* {branch_name}
🕒 *الوقت:* {time} | {date}
📌 *الحركة:* {action_icon} {action}
🧬 *وسيلة التحقق:* {verify_type}
📟 *الجهاز / المصدر:* {device_name}
━━━━━━━━━━━━━━━━━━━━━━
🏛️ _{company_name}_`,

    employee_check_in: `👋 *مرحباً بك يا د/ {employee_name}* 🌟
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
👤 *الموظف:* {employee_name}
🏢 *الفرع:* {branch_name}
🕒 *الوقت:* {time} | {date}
📌 *الحركة:* {action_icon} {action}
⏱️ *ساعات العمل:* {shift_hours}
🧬 *وسيلة التحقق:* {verify_type}
📟 *الجهاز / المصدر:* {device_name}
━━━━━━━━━━━━━━━━━━━━━━
🏛️ _{company_name}_`,

    employee_check_out: `👋 *شكراً لك يا د/ {employee_name}* 🌟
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
👤 *الموظف:* {employee_name}
🏢 *الفرع:* {branch_name}
🕒 *وقت البدء:* {time} | {date}
📌 *الحركة:* {action_icon} {action}
📱 *المصدر:* كشك البصمة الإلكترونية الذكي
━━━━━━━━━━━━━━━━━━━━━━
🏛️ _{company_name}_`,

    employee_break_start: `☕ *استراحة هنيئة يا د/ {employee_name}* 🌿
━━━━━━━━━━━━━━━━━━━━━━
⏸️ *تم تسجيل بدء استراحتك بنجاح*
🏢 *الفرع:* {branch_name}
🕒 *وقت الخروج للراحة:* {time}
━━━━━━━━━━━━━━━━━━━━━━
🌿 نرجو لك وقتاً طيباً لتجديد طاقتك والعودة بهمة ونشاط!
🏛️ _{company_name}_`,

    admin_break_end: `⚡ *إشعار انتهاء الاستراحة والعودة للعمل* 🟢
━━━━━━━━━━━━━━━━━━━━━━
👤 *الموظف:* {employee_name}
🏢 *الفرع:* {branch_name}
🕒 *وقت العودة:* {time} | {date}
⏱️ *مدة الاستراحة:* {break_duration}
📌 *الحركة:* {action_icon} {action}
📱 *المصدر:* كشك البصمة الإلكترونية الذكي
━━━━━━━━━━━━━━━━━━━━━━
🏛️ _{company_name}_`,

    employee_break_end: `👋 *أهلاً بك مجدداً يا د/ {employee_name}* ⚡
━━━━━━━━━━━━━━━━━━━━━━
▶️ *تم تسجيل العودة واستئناف العمل بنجاح*
🏢 *الفرع:* {branch_name}
🕒 *وقت استئناف العمل:* {time}
⏱️ *مدة الاستراحة:* {break_duration}
━━━━━━━━━━━━━━━━━━━━━━
💪 طاقة متجددة وعمل موفق ومتميز بإذن الله!
🏛️ _{company_name}_`,

    device_offline: `⚠️ *تحذير: انقطاع اتصال جهاز بصمة (Device Offline)*
━━━━━━━━━━━━━━━━━━━━━━
📟 *الجهاز:* {device_name}
🏢 *الفرع:* {branch_name}
🔢 *الرقم التسلسلي:* {device_serial}
⏱️ *آخر ظهور (Ping):* {last_seen}
⏳ *مدة الانقطاع:* {offline_duration}
━━━━━━━━━━━━━━━━━━━━━━
⚠️ يُرجى فحص راوتر الإنترنت أو كابل الشبكة ومصدر كهرباء الجهاز بالفرع.
🏛️ _{company_name}_`,

    device_online: `🟢 *إشعار: عودة اتصال جهاز البصمة بالإنترنت (Device Online)*
━━━━━━━━━━━━━━━━━━━━━━
📟 *الجهاز:* {device_name}
🏢 *الفرع:* {branch_name}
🔢 *الرقم التسلسلي:* {device_serial}
🕒 *وقت العودة:* {time} | {date}
🌐 *عنوان IP:* {client_ip}
⏱️ *مزامنة التوقيت:* {time_sync_status}
━━━━━━━━━━━━━━━━━━━━━━
✅ تم استعادة الاتصال السحابي بالكامل وتأكيد نبض الماكينة.
🏛️ _{company_name}_`,

    reconciliation_report: `📊 *تقرير التسوية التلقائي بعد الاسترداد (Post-Recovery Reconciliation)*
━━━━━━━━━━━━━━━━━━━━━━
🏢 *الفرع:* {branch_name}
📟 *الجهاز:* {device_name}
🕒 *وقت المزامنة:* {sync_time} | {sync_date}
━━━━━━━━━━━━━━━━━━━━━━
📥 *إجمالي البصمات المستردة:* {total_punches} حركة
⏱️ *نطاق فترة التبصيم:* من {period_from} إلى {period_to}
🟢 *حركات الحضور:* {check_in_count}
🔴 *حركات الانصراف:* {check_out_count}
👥 *ملخص حركات الموظفين:*
{employees_summary}
━━━━━━━━━━━━━━━━━━━━━━
✅ تمت معالجة وتسوية كافة الورديات بنجاح بالترتيب الزمني الدقيق وحساب ساعات العمل تلقائياً دون أي تضارب.
🏛️ _{company_name}_`
  };

  const DEFAULT_WA_ADMIN_TEMPLATE = DEFAULT_ATTENDANCE_TEMPLATES.admin_check_in;

  // إعدادات إشعارات واتساب للإدارة العليا وكشك البصمة
  const [waConfig, setWaConfig] = useState({
    enabled: true,
    notifyBiometricDevices: true, // 🧬 مفتاح مستقل لماكينات البصمة MB20
    notifyKioskPunches: true,     // 📱 مفتاح مستقل لكشك البصمة الإلكترونية
    notifyCheckIn: true,
    notifyCheckOut: true,
    notifyBreakStart: true,       // ☕ خاص بكشك البصمة فقط
    notifyBreakEnd: true,         // ⚡ خاص بكشك البصمة فقط
    notifyEmployee: true,
    recipientPhones: [],
    // 👑 إشعارات المالك وشكاوى النواقص
    ownerWhatsAppNumber: '',
    notifyOwnerOnOutstockComplaints: true,
    // 🛰️ نظام المراقبة الذكي
    watchdogEnabled: true,
    watchdogTimeoutMinutes: 10,
    watchdogRecipientPhones: [],
    // 📊 تقرير التسوية التلقائي
    reconciliationEnabled: true,
    reconciliationMinBatchSize: 3,
    reconciliationRecipientPhones: [],
    // 🛡️ صمامات الأمان
    antiBounceEnabled: true,
    antiBounceSeconds: 90,
    autoTimeSyncOnReconnect: true,
    universalShiftEngine: true,
    shiftMaxHoursSafetyValve: 24,
    minCheckoutMinutes: 15,
    templates: { ...DEFAULT_ATTENDANCE_TEMPLATES },
    adminMessageTemplate: DEFAULT_ATTENDANCE_TEMPLATES.admin_check_in
  });
  const [newWaPhone, setNewWaPhone] = useState('');
  const [newWatchdogPhone, setNewWatchdogPhone] = useState('');
  const [newReconciliationPhone, setNewReconciliationPhone] = useState('');
  const [isSavingWaConfig, setIsSavingWaConfig] = useState(false);
  const [isTestingWa, setIsTestingWa] = useState(false);
  const [activeTemplateAction, setActiveTemplateAction] = useState('check_in'); // 'check_in' | 'check_out' | 'break_start' | 'break_end' | 'device_offline' | 'device_online' | 'reconciliation_report'
  const [activeTemplateTarget, setActiveTemplateTarget] = useState('admin'); // 'admin' | 'employee'

  // حالة مركز الترحيل والتوزيع بين الفروع (Cross-Branch Dispatcher)
  const [selectedDispatchEmps, setSelectedDispatchEmps] = useState([]);
  const [dispatchTargetDevice, setDispatchTargetDevice] = useState('');
  const [dispatchIncludeBiometrics, setDispatchIncludeBiometrics] = useState(true);
  const [dispatchFilterBranch, setDispatchFilterBranch] = useState('ALL');
  const [dispatchSearchTerm, setDispatchSearchTerm] = useState('');
  const [dispatchFilterBioStatus, setDispatchFilterBioStatus] = useState('ALL'); // 'ALL' | 'HAS_TEMPLATE' | 'NO_TEMPLATE'
  const [isDispatching, setIsDispatching] = useState(false);

  // حالة التسجيل المركزي من الإدارة (HQ Enrollment Wizard)
  const [hqEmpId, setHqEmpId] = useState('');
  const [hqDevSerial, setHqDevSerial] = useState('');
  const [hqEnrollType, setHqEnrollType] = useState('both'); // 'fingerprint' | 'face' | 'both'
  const [hqNameMode, setHqNameMode] = useState('english'); // 'english' | 'arabic'
  const [isHqSubmitting, setIsHqSubmitting] = useState(false);
  const [hqEnrollStatus, setHqEnrollStatus] = useState(null);

  // حالة نافذة تهيئة الفلاشة USB Config
  const [showUsbConfigModal, setShowUsbConfigModal] = useState(false);
  const [usbConfigData, setUsbConfigData] = useState(null);
  const [isLoadingUsbConfig, setIsLoadingUsbConfig] = useState(false);

  // حالات الخصائص الجديدة (تسجيل الأصابع المتعددة، النبض، الخلفيات، الاختبارات، مسح السجل)
  const [hqFingerIndex, setHqFingerIndex] = useState(1); // 0-9
  const [isClearingLogs, setIsClearingLogs] = useState(false);
  const [isPingingDevices, setIsPingingDevices] = useState(false);
  const [isPullingTemplates, setIsPullingTemplates] = useState(false);
  const [showWallpaperModal, setShowWallpaperModal] = useState(false);
  const [selectedWallpaperTheme, setSelectedWallpaperTheme] = useState('luxury_pharmacy');
  const [showTestModal, setShowTestModal] = useState(false);
  const [testDeviceSn, setTestDeviceSn] = useState('');
  const [isTestingDevice, setIsTestingDevice] = useState(false);
  const [isRepairingShifts, setIsRepairingShifts] = useState(false);

  // نصوص وأوضاع النوافذ المنبثقة (Modals)
  const [showAddDeviceModal, setShowAddDeviceModal] = useState(false);
  const [newDeviceName, setNewDeviceName] = useState('');
  const [newDeviceSerial, setNewDeviceSerial] = useState('');
  const [newDeviceBranchId, setNewDeviceBranchId] = useState('');
  const [newDeviceType, setNewDeviceType] = useState('MB20');
  const [newDeviceIp, setNewDeviceIp] = useState('');

  const [selectedDeviceForManage, setSelectedDeviceForManage] = useState(null);
  const [editDeviceName, setEditDeviceName] = useState('');
  const [editDeviceBranchId, setEditDeviceBranchId] = useState('');
  const [isPushingUsers, setIsPushingUsers] = useState(false);
  const [pushScope, setPushScope] = useState('branch'); // 'branch' | 'all'

  // حقول محاكي الاختبار
  const [simPin, setSimPin] = useState('107');
  const [simVerifyType, setSimVerifyType] = useState('FINGERPRINT');
  const [simActionType, setSimActionType] = useState('check_in');

  // خزنة القوالب البيومترية وإدارتها
  const [isSyncingVault, setIsSyncingVault] = useState(false);
  const [editingTemplate, setEditingTemplate] = useState(null);
  const [editTplEmpId, setEditTplEmpId] = useState('');
  const [editTplName, setEditTplName] = useState('');
  const [editTplPin, setEditTplPin] = useState('');
  const [isSavingTplEdit, setIsSavingTplEdit] = useState(false);
  const [dispatchModalTpl, setDispatchModalTpl] = useState(null);
  const [dispatchTargetDeviceSn, setDispatchTargetDeviceSn] = useState('');
  const [isDispatchingSingleTpl, setIsDispatchingSingleTpl] = useState(false);

  // إعادة تسجيل البصمة على ماكينة الإدارة
  const [reEnrollModalTpl, setReEnrollModalTpl] = useState(null);
  const [reEnrollTargetDeviceSn, setReEnrollTargetDeviceSn] = useState('');
  const [reEnrollFingerId, setReEnrollFingerId] = useState(0);
  const [isSubmittingReEnroll, setIsSubmittingReEnroll] = useState(false);

  // إلغاء وتفريغ الأوامر المعلقة وفك تعليق الماكينة + إعادة التشغيل عبر الحارس
  const [isClearingCommands, setIsClearingCommands] = useState({});
  const [rebootingDevices, setRebootingDevices] = useState({});

  // حذف بصمات/مستخدم الماكينة بنطاق محدد
  const [deleteUserModalData, setDeleteUserModalData] = useState(null);
  const [deleteScope, setDeleteScope] = useState('full_user'); // 'single_finger' | 'face_only' | 'all_biometrics' | 'full_user'
  const [deleteFingerId, setDeleteFingerId] = useState(0);
  const [deleteFromVaultOnUserDelete, setDeleteFromVaultOnUserDelete] = useState(false);
  const [isDeletingUserScope, setIsDeletingUserScope] = useState(false);

  // وحدة التحكم وطابور الأوامر الحية + مصفوفة التدقيق والتضارب
  const [consoleDeviceSn, setConsoleDeviceSn] = useState('all');
  const [consoleStatusFilter, setConsoleStatusFilter] = useState('ALL');
  const [deviceCommands, setDeviceCommands] = useState([]);
  const [commandSummary, setCommandSummary] = useState({ PENDING: 0, SENT: 0, SUCCESS: 0, FAILED: 0, CANCELLED: 0 });
  const [isLoadingCommands, setIsLoadingCommands] = useState(false);
  const [isCloningDevice, setIsCloningDevice] = useState(false);

  const [syncMatrix, setSyncMatrix] = useState(null);
  const [isLoadingSyncMatrix, setIsLoadingSyncMatrix] = useState(false);
  const [isCleaningOrphans, setIsCleaningOrphans] = useState(false);
  const [bindSelections, setBindSelections] = useState({});

  // الفحص الاستباقي للتسجيل المركزي وربط مستخدم غير مقترن
  const [hqPreflight, setHqPreflight] = useState(null);
  const [isLoadingPreflight, setIsLoadingPreflight] = useState(false);
  const [bindModalUser, setBindModalUser] = useState(null);
  const [bindTargetEmpId, setBindTargetEmpId] = useState('');
  const [bindMigrateCode, setBindMigrateCode] = useState(true);
  const [isBindingUser, setIsBindingUser] = useState(false);

  // ترقيات خزنة القوالب السحابية
  const [vaultFilterType, setVaultFilterType] = useState('ALL'); // 'ALL' | 'FINGERPRINT' | 'FACE'
  const [vaultSearch, setVaultSearch] = useState('');
  const [selectedVaultIds, setSelectedVaultIds] = useState([]);
  const [deleteVaultModalTpl, setDeleteVaultModalTpl] = useState(null);
  const [deleteVaultFromDevices, setDeleteVaultFromDevices] = useState(false);
  const [isDeletingVaultTpl, setIsDeletingVaultTpl] = useState(false);

  // نافذة فحص جهاز البصمة المحلي وخادم الوسيط
  const [showLocalInspectorModal, setShowLocalInspectorModal] = useState(false);

  // حقول البحث والفلترة لربط PIN
  const [pinSearchTerm, setPinSearchTerm] = useState('');
  const [pinBranchFilter, setPinBranchFilter] = useState('ALL');

  // ⏰ منظومة ضبط وتوقيت وجدولة أجهزة البصمة (Device Clocks & Scheduled Sync)
  const [timeStatus, setTimeStatus] = useState(null);
  const [isLoadingTimeStatus, setIsLoadingTimeStatus] = useState(false);
  const [isApplyingTimeMode, setIsApplyingTimeMode] = useState(false);
  const [isTestingTimeWhatsApp, setIsTestingTimeWhatsApp] = useState(false);
  const [isSavingTimeSettings, setIsSavingTimeSettings] = useState(false);
  const [isSyncingAllTime, setIsSyncingAllTime] = useState(false);
  const [customDeviceTimes, setCustomDeviceTimes] = useState({}); // sn -> { date: '', time: '' }
  const [timeWhatsAppPhone, setTimeWhatsAppPhone] = useState('');
  const [timeWhatsAppNotify, setTimeWhatsAppNotify] = useState(true);
  const [timeAutoEgyptDst, setTimeAutoEgyptDst] = useState(true);
  const [timeAutoDriftCorrection, setTimeAutoDriftCorrection] = useState(true);
  const [scheduledEnabled, setScheduledEnabled] = useState(false);
  const [scheduledDatetime, setScheduledDatetime] = useState('');
  const [scheduledMode, setScheduledMode] = useState('winter');
  const [scheduledDeviceSn, setScheduledDeviceSn] = useState('ALL');
  const [liveSecondsTicker, setLiveSecondsTicker] = useState(0);

  // جلب قائمة الأجهزة
  const fetchDevices = useCallback(async () => {
    try {
      const res = await bioFetch('/api/biometrics/devices');
      const data = await res.json();
      if (data.success) {
        setDevices(data.devices || []);
      }
    } catch (e) {
      console.warn('Error fetching biometric devices:', e.message);
    }
  }, []);

  // ⏰ جلب حالة توقيت أجهزة البصمة وإعدادات الجدولة
  const fetchTimeStatus = useCallback(async () => {
    setIsLoadingTimeStatus(true);
    try {
      const res = await bioFetch('/api/biometrics/time/status');
      const data = await res.json();
      if (data.success) {
        setTimeStatus(data);
        const cfg = data.config || {};
        setTimeWhatsAppPhone(cfg.whatsapp_phone || '');
        setTimeWhatsAppNotify(cfg.whatsapp_notify_on_sync !== false);
        setTimeAutoEgyptDst(cfg.auto_egypt_dst !== false);
        setTimeAutoDriftCorrection(cfg.auto_drift_correction !== false);
        setScheduledEnabled(Boolean(cfg.scheduled_enabled));
        if (cfg.scheduled_datetime) {
          const dt = new Date(cfg.scheduled_datetime);
          const y = dt.getFullYear();
          const m = String(dt.getMonth() + 1).padStart(2, '0');
          const d = String(dt.getDate()).padStart(2, '0');
          const hh = String(dt.getHours()).padStart(2, '0');
          const mm = String(dt.getMinutes()).padStart(2, '0');
          setScheduledDatetime(`${y}-${m}-${d}T${hh}:${mm}`);
        }
        setScheduledMode(cfg.scheduled_mode || 'winter');
        setScheduledDeviceSn(cfg.scheduled_device_sn || 'ALL');
      }
    } catch (e) {
      console.warn('Error fetching biometric time status:', e.message);
    } finally {
      setIsLoadingTimeStatus(false);
    }
  }, []);

  // تطبيق التوقيت الصيفي أو الشتوي
  const handleApplyTimeMode = async (mode, targetDevice = 'ALL') => {
    setIsApplyingTimeMode(true);
    try {
      const res = await bioFetch('/api/biometrics/time/apply-mode', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode, targetDevice })
      });
      const data = await res.json();
      if (data.success) {
        showToast?.(data.message || '✅ تم تطبيق نمط التوقيت وإرسال الأوامر بنجاح');
        await fetchTimeStatus();
      } else {
        showToast?.(`❌ ${data.error || 'تعذر تطبيق نمط التوقيت'}`);
      }
    } catch (e) {
      showToast?.('❌ خطأ في الاتصال بالخادم لتطبيق التوقيت');
    } finally {
      setIsApplyingTimeMode(false);
    }
  };

  // إرسال توقيت وتاريخ مخصص لجهاز معين أو لكافة الأجهزة
  const handleSetCustomTime = async (targetDevice = 'ALL', customDateTime) => {
    if (!customDateTime) {
      showToast?.('⚠️ يرجى تحديد التاريخ والوقت أولاً');
      return;
    }
    try {
      const res = await bioFetch('/api/biometrics/time/set-custom', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetDevice, customDateTime })
      });
      const data = await res.json();
      if (data.success) {
        showToast?.(data.message || '✅ تم إرسال أمر الضبط المخصص بنجاح');
        await fetchTimeStatus();
      } else {
        showToast?.(`❌ ${data.error || 'تعذر إرسال التوقيت المخصص'}`);
      }
    } catch {
      showToast?.('❌ تعذر إرسال أمر التوقيت المخصص');
    }
  };

  // المزامنة الذرية الشاملة لكافة الأجهزة
  const handleSyncAllTime = async () => {
    setIsSyncingAllTime(true);
    try {
      const res = await bioFetch('/api/biometrics/time/sync-all', {
        method: 'POST'
      });
      const data = await res.json();
      if (data.success) {
        showToast?.(data.message || '✅ تم إرسال أوامر المزامنة لكافة الأجهزة بنجاح');
        await fetchTimeStatus();
      } else {
        showToast?.(`❌ ${data.error || 'تعذر مزامنة الأجهزة'}`);
      }
    } catch {
      showToast?.('❌ خطأ في إرسال أمر المزامنة الذرية');
    } finally {
      setIsSyncingAllTime(false);
    }
  };

  // حفظ إعدادات الجدولة والتوقيت
  const handleSaveTimeSettings = async () => {
    setIsSavingTimeSettings(true);
    try {
      let formattedScheduled = null;
      if (scheduledEnabled && scheduledDatetime) {
        formattedScheduled = scheduledDatetime.replace('T', ' ') + ':00';
      }
      const res = await bioFetch('/api/biometrics/time/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          whatsappPhone: timeWhatsAppPhone,
          whatsappNotifyOnSync: timeWhatsAppNotify,
          autoEgyptDst: timeAutoEgyptDst,
          autoDriftCorrection: timeAutoDriftCorrection,
          scheduledEnabled,
          scheduledDatetime: formattedScheduled,
          scheduledMode,
          scheduledDeviceSn
        })
      });
      const data = await res.json();
      if (data.success) {
        showToast?.('✅ تم حفظ إعدادات التوقيت والجدولة بنجاح');
        await fetchTimeStatus();
      } else {
        showToast?.(`❌ ${data.error || 'تعذر حفظ الإعدادات'}`);
      }
    } catch {
      showToast?.('❌ تعذر حفظ إعدادات التوقيت');
    } finally {
      setIsSavingTimeSettings(false);
    }
  };

  // اختبار إرسال واتساب للرقم المحدد
  const handleTestTimeWhatsApp = async () => {
    if (!timeWhatsAppPhone || timeWhatsAppPhone.replace(/\D/g, '').length < 9) {
      showToast?.('⚠️ يرجى كتابة رقم واتساب صالح أولاً للاختبار (مثال: 010xxxxxxxx)');
      return;
    }
    setIsTestingTimeWhatsApp(true);
    try {
      const res = await bioFetch('/api/biometrics/time/whatsapp-test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: timeWhatsAppPhone })
      });
      const data = await res.json();
      if (data.success) {
        showToast?.(data.message || '✅ تم إرسال رسالة الاختبار بنجاح');
      } else {
        showToast?.(`❌ ${data.error || 'تعذر إرسال رسالة واتساب التجريبية'}`);
      }
    } catch {
      showToast?.('❌ تعذر الاتصال بخادم واتساب لإرسال التجربة');
    } finally {
      setIsTestingTimeWhatsApp(false);
    }
  };

  // جلب سجلات البصمات الحية
  const fetchLogs = useCallback(async () => {
    try {
      const res = await bioFetch('/api/biometrics/logs?limit=50');
      const data = await res.json();
      if (data.success) {
        setLogs(data.logs || []);
      }
    } catch (e) {
      console.warn('Error fetching biometric logs:', e.message);
    }
  }, []);

  // جلب ملفات ربط الموظفين
  const fetchProfiles = useCallback(async () => {
    try {
      const res = await bioFetch('/api/biometrics/profiles');
      const data = await res.json();
      if (data.success) {
        setProfiles(data.profiles || []);
      }
    } catch (e) {
      console.warn('Error fetching biometric profiles:', e.message);
    }
  }, []);

  // جلب قوالب البصمات الحيوية المحفوظة في الخزنة السحابية
  const fetchTemplates = useCallback(async () => {
    try {
      const res = await bioFetch('/api/biometrics/templates');
      const data = await res.json();
      if (data.success) {
        setTemplates(data.templates || []);
      }
    } catch (e) {
      console.warn('Error fetching biometric templates:', e.message);
    }
  }, []);

  // جلب سجلات الترحيل والتوزيع السابقة
  const fetchDispatchLogs = useCallback(async () => {
    try {
      const res = await bioFetch('/api/biometrics/dispatch-logs?limit=30');
      const data = await res.json();
      if (data.success) {
        setDispatchLogs(data.logs || []);
      }
    } catch (e) {
      console.warn('Error fetching dispatch logs:', e.message);
    }
  }, []);

  // جلب مستخدمي جهاز محدد من الذاكرة
  const fetchDeviceUsers = useCallback(async (sn) => {
    if (!sn) return;
    setIsLoadingDeviceUsers(true);
    try {
      const res = await bioFetch(`/api/biometrics/devices/${sn}/users`);
      const data = await res.json();
      if (data.success) {
        setDeviceUsers(data.users || []);
      }
    } catch (e) {
      console.warn('Error fetching device users:', e.message);
    } finally {
      setIsLoadingDeviceUsers(false);
    }
  }, []);

  // جلب كافة مستخدمي الأجهزة المسجلين عبر كافة الماكينات
  const fetchAllDeviceUsers = useCallback(async () => {
    try {
      const res = await bioFetch('/api/biometrics/device-users');
      const data = await res.json();
      if (data.success) {
        setAllDeviceUsers(data.users || []);
      }
    } catch (e) {
      console.warn('Error fetching all device users:', e.message);
    }
  }, []);

  // جلب أكواد الفروع المتعددة
  const fetchBranchPins = useCallback(async () => {
    try {
      const res = await bioFetch('/api/biometrics/branch-pins');
      const data = await res.json();
      if (data.success) {
        setBranchPins(data.branchPins || []);
      }
    } catch (e) {
      console.warn('Error fetching branch pins:', e.message);
    }
  }, []);

  // جلب إعدادات إشعارات واتساب
  const fetchWaConfig = useCallback(async () => {
    try {
      const res = await bioFetch('/api/biometrics/whatsapp-config');
      const data = await res.json();
      if (data.success && data.config) {
        setWaConfig(prev => ({
          ...prev,
          ...data.config,
          templates: {
            ...DEFAULT_ATTENDANCE_TEMPLATES,
            ...(data.config.templates || {})
          }
        }));
      }
    } catch (e) {
      console.warn('Error fetching WhatsApp config:', e.message);
    }
  }, []);

  // جلب طابور أوامر أجهزة البصمة الحية
  const fetchDeviceCommands = useCallback(async (snOverride = null, statusOverride = null) => {
    const targetSn = snOverride ?? consoleDeviceSn ?? 'all';
    const targetStatus = statusOverride ?? consoleStatusFilter ?? 'ALL';
    setIsLoadingCommands(true);
    try {
      const res = await bioFetch(`/api/biometrics/devices/${encodeURIComponent(targetSn)}/commands?status=${encodeURIComponent(targetStatus)}&limit=80`);
      const data = await res.json();
      if (data.success) {
        setDeviceCommands(data.commands || []);
        if (data.summary) setCommandSummary(data.summary);
      }
    } catch (e) {
      console.warn('Error fetching device commands:', e.message);
    } finally {
      setIsLoadingCommands(false);
    }
  }, [consoleDeviceSn, consoleStatusFilter]);

  // جلب مصفوفة التدقيق والتضارب
  const fetchSyncMatrix = useCallback(async () => {
    setIsLoadingSyncMatrix(true);
    try {
      const res = await bioFetch('/api/biometrics/sync-matrix');
      const data = await res.json();
      if (data.success) {
        setSyncMatrix(data);
      }
    } catch (e) {
      console.warn('Error fetching sync matrix:', e.message);
    } finally {
      setIsLoadingSyncMatrix(false);
    }
  }, []);

  useEffect(() => {
    fetchDevices();
    fetchLogs();
    fetchProfiles();
    fetchTemplates();
    fetchDispatchLogs();
    fetchBranchPins();
    fetchWaConfig();
    fetchAllDeviceUsers();
    fetchTimeStatus();
    fetchSyncMatrix();

    // تشغيل العداد الحي للثواني لتحديث الساعات الرقمية لحظياً
    const tickerInterval = setInterval(() => {
      setLiveSecondsTicker(t => t + 1);
    }, 1000);

    // الاستماع لنبض الجهاز ولحظية البصمات عبر Socket.io
    const socket = getSocket();
    if (socket) {
      const onStatus = (statusPayload) => {
        setDevices(prev => {
          const idx = prev.findIndex(d => d.serial_number === statusPayload.serialNumber);
          if (idx >= 0) {
            const updated = [...prev];
            updated[idx] = {
              ...updated[idx],
              status: 'ONLINE',
              last_heartbeat: statusPayload.lastHeartbeat,
              ip_address: statusPayload.ip || updated[idx].ip_address,
              firmware_version: statusPayload.firmware || updated[idx].firmware_version
            };
            return updated;
          } else {
            const matchingBranch = branches.find(b => b.biometricDeviceSerial === statusPayload.serialNumber || b.biometricSerial === statusPayload.serialNumber || b.name === statusPayload.branch);
            return [{
              id: `dev_${statusPayload.serialNumber.toLowerCase()}`,
              device_name: matchingBranch ? `جهاز بصمة (${matchingBranch.name})` : (statusPayload.name || `جهاز بصمة ZKTeco (${statusPayload.serialNumber})`),
              branch: matchingBranch ? matchingBranch.name : (statusPayload.branch || 'غير محدد'),
              serial_number: statusPayload.serialNumber,
              ip_address: statusPayload.ip || '127.0.0.1',
              status: 'ONLINE',
              last_heartbeat: statusPayload.lastHeartbeat,
              device_type: statusPayload.deviceType || 'MB20',
              protocol: 'ADMS'
            }, ...prev];
          }
        });
      };

      const onPunch = () => {
        fetchLogs();
      };

      const onTemplateVaulted = (data) => {
        showToast?.(`🧬 تم التقاط قالب بصمة حيوية للموظف (${data.employeeName || data.pin}) وحفظه في السحابة بنجاح!`);
        setHqEnrollStatus(prev => {
          if (!prev) return prev;
          const sameDevice = !data.sourceDeviceSn || data.sourceDeviceSn === prev.deviceSerial;
          const samePin = !data.pin || String(data.pin) === String(prev.pin);
          if (sameDevice && samePin) {
            return {
              ...prev,
              stage: 'vaulted',
              message: `🧬 تم التقاط البصمة (${data.templateType || 'FINGERPRINT'}) وحفظها في الخزنة السحابية للموظف (${data.employeeName || prev.employeeName}) بنجاح!`
            };
          }
          return prev;
        });
        fetchTemplates();
        fetchProfiles();
        fetchAllDeviceUsers();
      };

      const onCmdAck = (data) => {
        if (data && data.status) {
          fetchDispatchLogs();
          fetchDeviceCommands();
          const cmdType = String(data.commandType || '');
          if (cmdType === 'REBOOT' && data.serialNumber) {
            setRebootingDevices(prev => ({ ...prev, [data.serialNumber]: false }));
            const viaSentinel = data.cmdName === 'SENTINEL_4370';
            if (data.status === 'SUCCESS') {
              showToast?.(`✅ تم تأكيد إعادة تشغيل جهاز البصمة (${data.serialNumber})${viaSentinel ? ' عبر حارس البصمة (4370)' : ''} بنجاح!`);
            } else {
              showToast?.(`⚠️ تعذر إعادة تشغيل جهاز البصمة (${data.serialNumber}) عبر ${viaSentinel ? 'الحارس' : 'السيرفر'}`);
            }
          }
          const isEnrollAck = cmdType.startsWith('ENROLL_') || cmdType.startsWith('RE_ENROLL_');
          if (isEnrollAck || data.serialNumber === hqDevSerial) {
            setHqEnrollStatus(prev => {
              if (!prev || prev.deviceSerial !== data.serialNumber) return prev;
              if (prev.stage === 'vaulted') return prev;
              const matchesId = Array.isArray(prev.commandIds) && prev.commandIds.includes(data.commandId);
              if (!matchesId && !isEnrollAck) return prev;
              if (data.status === 'FAILED' || (data.returnCode !== undefined && Number(data.returnCode) !== 0)) {
                const rc = Number(data.returnCode);
                const zkReasonMap = {
                  2: 'الإصبع المختار مسجل مسبقاً على الماكينة (كود: 2) — جرّب اختيار إصبع آخر أو إعادة المحاولة.',
                  4: 'فشل التقاط البصمة أو جودة المسح غير كافية (كود: 4) — يرجى وضع الإصبع بشكل مستوٍ وثابت 3 مرات متتالية على الحساس.',
                  5: 'هذه البصمة مسجلة بالفعل لموظف آخر على الماكينة (كود: 5 — بصمة مكررة).',
                  6: 'تم إلغاء التسجيل على الماكينة أو انتهت المهلة (~60 ثانية) قبل وضع الإصبع 3 مرات على الحساس (كود: 6). تأكد من وقوف الموظف أمام الماكينة واضغط إرسال مجدداً.',
                  7: 'الماكينة مشغولة حالياً بقائمة أخرى أو عملية تحقق (كود: 7) — انتظر بضع ثوانٍ وأعد المحاولة.',
                  '-1': 'رفضت الماكينة صيغة الأمر أو معاملاته (كود: -1).',
                  '-2': 'فشل التنفيذ الداخلي على الماكينة (كود: -2).',
                  '-3': 'البيانات المطلوبة غير موجودة في ذاكرة الماكينة (كود: -3).',
                  '-1001': 'خطأ غير متوقع في معالجة الأمر بالماكينة (كود: -1001).',
                  '-1002': 'هذا الأمر غير مدعوم في إصدار سوفتوير الماكينة الحالي (كود: -1002).',
                  '-1003': 'تم إلغاء الأمر أو انقطاع الجلسة على الماكينة (كود: -1003).',
                  '-1005': 'الماكينة مشغولة حالياً ولا يمكنها استقبال أمر جديد (كود: -1005).'
                };
                const reasonText = zkReasonMap[rc] || zkReasonMap[String(rc)] || `رفضت الماكينة تنفيذ الأمر (كود الاستجابة: ${data.returnCode}).`;
                showToast?.(`⚠️ ${reasonText}`);
                return {
                  ...prev,
                  stage: 'failed',
                  message: `⚠️ ${reasonText}`
                };
              }
              if (cmdType === 'ENROLL_FP' || cmdType === 'ENROLL_FACE') {
                return {
                  ...prev,
                  stage: 'success',
                  message: `✅ استلمت الماكينة (${data.serialNumber}) أمر التسجيل وفتحت الحساس بنجاح (Return=0).`
                };
              }
              return {
                ...prev,
                stage: 'sent',
                message: `📡 استلمت الماكينة بيانات الموظف (PIN: ${prev.pin}) وجاري تفعيل حساس البصمة الآن...`
              };
            });
          }
        }
      };

      const onDeviceUsersUpdated = (data) => {
        if (data?.serialNumber) {
          fetchDeviceUsers(data.serialNumber);
          fetchAllDeviceUsers();
          showToast?.(`👥 تم تحديث قائمة مستخدمي الجهاز (${data.serialNumber}) من الذاكرة بنجاح!`);
        }
      };

      const onTimeSynced = (data) => {
        showToast?.(`✅ تم تأكيد استلام وضبط التوقيت في الماكينة (${data.serialNumber}) بنجاح!`);
        fetchTimeStatus();
      };

      const onTimeModeApplied = () => {
        fetchTimeStatus();
      };

      const onScheduledTimeExecuted = (data) => {
        showToast?.(`🚀 تم تنفيذ أمر التوقيت المجدول للماكينات بنجاح (${data.scheduledMode === 'winter' ? 'توقيت شتوي' : 'توقيت صيفي'})`);
        fetchTimeStatus();
      };

      const onTimeSettingsUpdated = () => {
        fetchTimeStatus();
      };

      const onTemplatesUpdated = () => {
        fetchTemplates();
        fetchProfiles();
        setIsSyncingVault(false);
        setIsPullingTemplates(false);
      };

      socket.on('biometric:device_status', onStatus);
      socket.on('punch:recorded', onPunch);
      socket.on('biometric:template_vaulted', onTemplateVaulted);
      socket.on('biometric:templates_updated', onTemplatesUpdated);
      socket.on('biometric:command_ack', onCmdAck);
      socket.on('biometric:device_users_updated', onDeviceUsersUpdated);
      socket.on('biometric:time_synced', onTimeSynced);
      socket.on('biometric:time_mode_applied', onTimeModeApplied);
      socket.on('biometric:scheduled_time_executed', onScheduledTimeExecuted);
      socket.on('biometric:time_settings_updated', onTimeSettingsUpdated);

      return () => {
        clearInterval(tickerInterval);
        socket.off('biometric:device_status', onStatus);
        socket.off('punch:recorded', onPunch);
        socket.off('biometric:template_vaulted', onTemplateVaulted);
        socket.off('biometric:templates_updated', onTemplatesUpdated);
        socket.off('biometric:command_ack', onCmdAck);
        socket.off('biometric:device_users_updated', onDeviceUsersUpdated);
        socket.off('biometric:time_synced', onTimeSynced);
        socket.off('biometric:time_mode_applied', onTimeModeApplied);
        socket.off('biometric:scheduled_time_executed', onScheduledTimeExecuted);
        socket.off('biometric:time_settings_updated', onTimeSettingsUpdated);
      };
    } else {
      return () => {
        clearInterval(tickerInterval);
      };
    }
  }, [fetchDevices, fetchLogs, fetchProfiles, fetchTemplates, fetchDispatchLogs, fetchBranchPins, fetchWaConfig, fetchDeviceUsers, fetchAllDeviceUsers, fetchTimeStatus, fetchDeviceCommands, fetchSyncMatrix, showToast]);

  useEffect(() => {
    if (activeSubTab === 'console') {
      fetchDeviceCommands();
    } else if (activeSubTab === 'auditMatrix') {
      fetchSyncMatrix();
    }
  }, [activeSubTab, fetchDeviceCommands, fetchSyncMatrix]);

  useEffect(() => {
    if (!hqEmpId || !hqDevSerial) {
      setHqPreflight(null);
      return;
    }
    let cancelled = false;
    setIsLoadingPreflight(true);
    bioFetch('/api/biometrics/hq-enroll/preflight', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ employeeId: hqEmpId, hqDeviceSerial: hqDevSerial })
    })
      .then(r => r.json())
      .then(d => {
        if (!cancelled && d.success) setHqPreflight(d);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setIsLoadingPreflight(false);
      });
    return () => { cancelled = true; };
  }, [hqEmpId, hqDevSerial]);

  useEffect(() => {
    if (!selectedDeviceSnForUsers && devices.length > 0) {
      setSelectedDeviceSnForUsers(devices[0].serial_number);
    }
  }, [devices, selectedDeviceSnForUsers]);

  useEffect(() => {
    if (selectedDeviceSnForUsers) {
      fetchDeviceUsers(selectedDeviceSnForUsers);
    }
  }, [selectedDeviceSnForUsers, fetchDeviceUsers]);

  // إضافة جهاز بصمة جديد يدوياً
  const handleAddNewDevice = async (e) => {
    e.preventDefault();
    if (!newDeviceSerial.trim()) {
      showToast?.('⚠️ يرجى إدخال الرقم التسلسلي للجهاز (Serial Number)');
      return;
    }

    try {
      const branchObj = branches.find(b => String(b.id) === String(newDeviceBranchId));
      const res = await bioFetch('/api/biometrics/devices', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          deviceName: newDeviceName.trim() || `جهاز بصمة ZKTeco (${newDeviceSerial.trim()})`,
          serialNumber: newDeviceSerial.trim(),
          branchId: newDeviceBranchId || null,
          branchName: branchObj?.name || null,
          ipAddress: newDeviceIp.trim() || null,
          deviceType: newDeviceType
        })
      });

      const data = await res.json();
      if (data.success) {
        showToast?.('✅ تم تسجيل جهاز البصمة الجديد بنجاح');
        setShowAddDeviceModal(false);
        setNewDeviceName('');
        setNewDeviceSerial('');
        setNewDeviceBranchId('');
        setNewDeviceIp('');
        fetchDevices();
      } else {
        showToast?.(`❌ خطأ: ${data.error || 'تعذر إضافة الجهاز'}`);
      }
    } catch (err) {
      showToast?.(`❌ فشل الاتصال: ${err.message}`);
    }
  };

  // فتح نافذة إدارة وتعديل إعدادات الجهاز
  const openManageModal = (dev) => {
    setSelectedDeviceForManage(dev);
    setEditDeviceName(dev.device_name || '');
    setEditDeviceBranchId(dev.branch_id || '');
  };

  // حفظ تعديلات الجهاز
  const handleSaveDeviceSettings = async () => {
    if (!selectedDeviceForManage) return;
    try {
      const branchObj = branches.find(b => String(b.id) === String(editDeviceBranchId));
      const res = await bioFetch(`/api/biometrics/devices/${encodeURIComponent(selectedDeviceForManage.serial_number)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          deviceName: editDeviceName.trim(),
          branchId: editDeviceBranchId,
          branchName: branchObj?.name || ''
        })
      });
      const data = await res.json();
      if (data.success) {
        showToast?.('✅ تم تحديث بيانات وإعدادات الجهاز بنجاح');
        setSelectedDeviceForManage(null);
        fetchDevices();
      }
    } catch {
      showToast?.('❌ تعذر حفظ إعدادات الجهاز');
    }
  };

  // حذف جهاز
  const handleDeleteDevice = async (serialNumber) => {
    if (!window.confirm(`هل أنت متأكد من رغبتك في حذف جهاز البصمة (${serialNumber})؟`)) return;
    try {
      const res = await bioFetch(`/api/biometrics/devices/${encodeURIComponent(serialNumber)}`, {
        method: 'DELETE'
      });
      const data = await res.json();
      if (data.success) {
        showToast?.('🗑️ تم حذف الجهاز بنجاح');
        setSelectedDeviceForManage(null);
        fetchDevices();
      }
    } catch {
      showToast?.('❌ تعذر حذف الجهاز');
    }
  };

  // ترحيل بيانات وأسماء الموظفين للجهاز
  const handlePushUsersToDevice = async (serialNumber, scope = 'branch') => {
    setIsPushingUsers(true);
    try {
      const res = await bioFetch(`/api/biometrics/devices/${encodeURIComponent(serialNumber)}/push-users`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          allBranchUsers: scope === 'branch'
        })
      });
      const data = await res.json();
      if (data.success) {
        showToast?.(`🎉 ${data.message} (خلال ثوانٍ سيسحبها الجهاز تلقائياً)`);
      } else {
        showToast?.(`⚠️ خطأ: ${data.error || 'تعذر الترحيل'}`);
      }
    } catch (e) {
      showToast?.(`❌ فشل الترحيل: ${e.message}`);
    } finally {
      setIsPushingUsers(false);
    }
  };

  // إرسال أمر مزامنة التوقيت للجهاز
  const handleSyncTime = async (serialNumber) => {
    try {
      const res = await bioFetch(`/api/biometrics/sync-time/${encodeURIComponent(serialNumber)}`, {
        method: 'POST'
      });
      const data = await res.json();
      if (data.success) {
        showToast?.('⏳ تم إرسال أمر مزامنة التوقيت الذري للجهاز بنجاح');
      }
    } catch {
      showToast?.('❌ تعذر إرسال أمر المزامنة');
    }
  };

  // إعادة تشغيل الجهاز عن بُعد عبر حارس البصمة (4370) أو ADMS
  const handleRebootDevice = async (serialNumber) => {
    const devObj = devices.find(d => d.serial_number === serialNumber);
    const channelHint = devObj?.sentinelOnline
      ? 'سيتم التنفيذ فوراً عبر برنامج حارس البصمة المتصل بالفرع (TCP 4370).'
      : 'سيتم إدراج الأمر في الطابور لينفذه حارس البصمة عند الاتصال أو عبر السيرفر.';
    if (!window.confirm(`هل ترغب في إرسال أمر إعادة تشغيل (Reboot) لجهاز البصمة (${serialNumber})؟\n${channelHint}`)) return;

    setRebootingDevices(prev => ({ ...prev, [serialNumber]: true }));
    try {
      const res = await bioFetch(`/api/biometrics/devices/${encodeURIComponent(serialNumber)}/reboot`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ via: 'sentinel' })
      });
      const data = await res.json();
      if (data.success) {
        if (data.sentinelOnline) {
          showToast?.(`🛡️ ${data.message || 'تم إرسال أمر إعادة التشغيل — سينفذه حارس البصمة خلال ثوانٍ...'}`);
        } else {
          showToast?.(`🔄 ${data.message || 'تم إرسال أمر إعادة التشغيل للجهاز'}`);
        }
        setTimeout(() => {
          setRebootingDevices(prev => ({ ...prev, [serialNumber]: false }));
        }, 18000);
      } else {
        setRebootingDevices(prev => ({ ...prev, [serialNumber]: false }));
        showToast?.(`⚠️ ${data.error || 'تعذر إرسال أمر إعادة التشغيل'}`);
      }
    } catch {
      setRebootingDevices(prev => ({ ...prev, [serialNumber]: false }));
      showToast?.('❌ تعذر إرسال أمر إعادة التشغيل');
    }
  };

  // مسح سجلات الحركات القديمة من الجهاز
  const handleClearDeviceLogs = async (serialNumber) => {
    if (!window.confirm(`تنبيه: سيتم مسح سجل الحركات من ذاكرة جهاز البصمة الداخلي. هل تود المتابعة؟`)) return;
    try {
      const res = await bioFetch(`/api/biometrics/devices/${encodeURIComponent(serialNumber)}/clear-log`, {
        method: 'POST'
      });
      const data = await res.json();
      if (data.success) {
        showToast?.('🧹 تم إرسال أمر تفريغ الذاكرة للماكينة');
      }
    } catch {
      showToast?.('❌ تعذر إرسال الأمر');
    }
  };

  // إلغاء وتفريغ الأوامر المعلقة أو العالقة وفك تعليق الماكينة
  const handleClearDeviceCommands = async (serialNumber) => {
    const isAll = !serialNumber || serialNumber.toLowerCase() === 'all';
    const targetKey = isAll ? 'all' : serialNumber;

    if (!window.confirm(
      isAll
        ? 'هل ترغب في إلغاء وتفريغ كافة الأوامر المعلقة والعالقة في جميع أجهزة البصمة وإعادة تهيئة الحساسات؟'
        : `هل ترغب في إلغاء أي أمر معلق أو واجه خطأ في التنفيذ لماكينة البصمة (${serialNumber}) وفك تعليق الحساس؟`
    )) return;

    setIsClearingCommands(prev => ({ ...prev, [targetKey]: true }));
    try {
      showToast?.(`⏳ جاري إلغاء الأوامر المعلقة وإعادة تهيئة الحساس (${isAll ? 'كافة الأجهزة' : serialNumber})...`);
      const endpoint = isAll
        ? '/api/biometrics/devices/all/clear-commands'
        : `/api/biometrics/devices/${encodeURIComponent(serialNumber)}/clear-commands`;

      const res = await bioFetch(endpoint, { method: 'POST' });
      const data = await res.json();
      if (data.success) {
        showToast?.(`✨ ${data.message || 'تم تفريغ الأوامر المعلقة وفك تعليق الجهاز بنجاح'}`);
        fetchDevices();
      } else {
        showToast?.(`⚠️ خطأ: ${data.error || 'تعذر إلغاء الأوامر'}`);
      }
    } catch (e) {
      showToast?.(`❌ فشل الاتصال بالسيرفر: ${e.message}`);
    } finally {
      setIsClearingCommands(prev => ({ ...prev, [targetKey]: false }));
    }
  };

  // سحب قوالب البصمات من الماكينة إلى الخزنة السحابية
  const handlePullTemplates = async (serialNumber, pin = null) => {
    try {
      const url = `/api/biometrics/devices/${encodeURIComponent(serialNumber)}/pull-templates${pin ? `?pin=${encodeURIComponent(pin)}` : ''}`;
      const res = await bioFetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin: pin || undefined })
      });
      const data = await res.json();
      if (data.success) {
        showToast?.(`📥 ${data.message}`);
      } else {
        showToast?.(`⚠️ ${data.error || 'تعذر إرسال الأمر'}`);
      }
    } catch {
      showToast?.('❌ فشل إرسال أمر سحب القوالب');
    }
  };

  // تنزيل ملفات وحزمة تهيئة الفلاشة السريعة للماكينة (USB Quick Config)
  const handleDownloadUsbConfig = async (serialNumber) => {
    try {
      showToast?.(`⏳ جاري إنشاء ملفات التهيئة التلقائية للفلاشة (${serialNumber})...`);
      const res = await bioFetch(`/api/biometrics/devices/${encodeURIComponent(serialNumber)}/usb-config`);
      const data = await res.json();
      if (!data.success || !data.files) {
        throw new Error(data.error || 'تعذر جلب ملفات التهيئة');
      }

      // تنزيل الملفات تباعاً للمستخدم
      Object.entries(data.files).forEach(([filename, content], idx) => {
        setTimeout(() => {
          const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = filename;
          document.body.appendChild(a);
          a.click();
          document.body.removeChild(a);
          URL.revokeObjectURL(url);
        }, idx * 250);
      });

      showToast?.('✨ تم تنزيل ملفات التهيئة (zkhost.cfg, sys.cfg, options.cfg, COMM.CFG). انسخها إلى فلاشة USB وضعها في الماكينة.');
    } catch (err) {
      showToast?.(`⚠️ فشل تحميل ملفات الفلاشة: ${err.message}`);
    }
  };

  // ترحيل وتوزيع الموظفين وقوالب بصماتهم للأجهزة المستهدفة
  const handleDispatchEmployees = async (overrideEmpIds = null, overrideTargetDev = null) => {
    const targetEmps = overrideEmpIds || selectedDispatchEmps;
    const targetDev = overrideTargetDev || dispatchTargetDevice;

    if (!targetEmps || targetEmps.length === 0) {
      showToast?.('⚠️ يرجى تحديد موظف واحد على الأقل للترحيل');
      return;
    }
    if (!targetDev) {
      showToast?.('⚠️ يرجى اختيار جهاز البصمة المستهدف');
      return;
    }

    setIsDispatching(true);
    try {
      const res = await bioFetch('/api/biometrics/dispatch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          employeeIds: targetEmps,
          targetDeviceSerials: [targetDev],
          includeBiometrics: dispatchIncludeBiometrics
        })
      });
      const data = await res.json();
      if (data.success) {
        showToast?.(`🎉 ${data.message}`);
        setSelectedDispatchEmps([]);
        fetchDispatchLogs();
      } else {
        showToast?.(`⚠️ خطأ: ${data.error || 'تعذر الترحيل'}`);
      }
    } catch (e) {
      showToast?.(`❌ فشل الترحيل: ${e.message}`);
    } finally {
      setIsDispatching(false);
    }
  };

  // تسجيل بصمة موظف من الإدارة المركزية
  const handleHqEnroll = async () => {
    if (!hqEmpId) {
      showToast?.('⚠️ يرجى اختيار الموظف أولاً');
      return;
    }
    if (!hqDevSerial) {
      showToast?.('⚠️ يرجى اختيار ماكينة الإدارة');
      return;
    }

    setIsHqSubmitting(true);
    setHqEnrollStatus({
      stage: 'queued',
      deviceSerial: hqDevSerial,
      pin: '',
      employeeName: '',
      message: '⏳ جاري إرسال بيانات الموظف وأمر فتح الحساس إلى الماكينة...'
    });
    try {
      const res = await bioFetch('/api/biometrics/hq-enroll', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          employeeId: hqEmpId,
          hqDeviceSerial: hqDevSerial,
          enrollmentType: hqEnrollType,
          nameMode: hqNameMode,
          fingerIndex: hqFingerIndex
        })
      });
      const data = await res.json();
      if (data.success) {
        showToast?.(`✨ ${data.message}`);
        setHqEnrollStatus({
          stage: 'queued',
          deviceSerial: hqDevSerial,
          pin: data.pin,
          employeeName: data.employeeName,
          deviceOnline: data.deviceOnline,
          shouldAutoPurge: data.shouldAutoPurge,
          commandIds: (data.queuedCommands || []).map(c => c.id).filter(Boolean),
          message: data.message
        });
        fetchProfiles();
        fetchAllDeviceUsers();
      } else {
        setHqEnrollStatus({
          stage: 'failed',
          deviceSerial: hqDevSerial,
          message: `⚠️ خطأ: ${data.error || 'تعذر إرسال الموظف'}`
        });
        showToast?.(`⚠️ خطأ: ${data.error || 'تعذر إرسال الموظف'}`);
      }
    } catch (e) {
      setHqEnrollStatus({
        stage: 'failed',
        deviceSerial: hqDevSerial,
        message: `❌ فشل الإرسال: ${e.message}`
      });
      showToast?.(`❌ فشل الإرسال: ${e.message}`);
    } finally {
      setIsHqSubmitting(false);
    }
  };

  // ربط PIN موظف
  const handleMapPin = async (empId, pinVal) => {
    if (!pinVal) return;
    try {
      const res = await bioFetch('/api/biometrics/map-pin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          employeeId: empId,
          pin: pinVal.trim()
        })
      });
      const data = await res.json();
      if (data.success) {
        showToast?.('✅ تم حفظ رقم البصمة للموظف بنجاح');
        fetchProfiles();
      }
    } catch {
      showToast?.('❌ تعذر حفظ رقم البصمة');
    }
  };

  // تنفيذ محاكاة بصمة
  const handleSimulatePunch = async () => {
    setIsSimulating(true);
    try {
      const res = await bioFetch('/api/biometrics/simulate-punch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pin: simPin,
          actionType: simActionType,
          verifyType: simVerifyType,
          serialNumber: devices[0]?.serial_number || 'EUF7242701836'
        })
      });
      const data = await res.json();
      if (data.success) {
        showToast?.('🎉 تم إرسال بصمة محاكاة ومعالجتها لحظياً بنجاح!');
        fetchLogs();
      } else {
        showToast?.(`⚠️ خطأ: ${data.error || 'تعذر المحاكاة'}`);
      }
    } catch (e) {
      showToast?.(`❌ فشل الاتصال: ${e.message}`);
    } finally {
      setIsSimulating(false);
    }
  };

  // ── وظائف مستكشف مستخدمي الجهاز والتحكم بالذاكرة ─────────────────────────
  const handleSyncDeviceUsers = async () => {
    if (!selectedDeviceSnForUsers) return;
    setIsLoadingDeviceUsers(true);
    try {
      const res = await bioFetch(`/api/biometrics/devices/${selectedDeviceSnForUsers}/users/sync`, { method: 'POST' });
      const data = await res.json();
      if (data.success) {
        showToast?.('🔄 تم إرسال أمر فحص ذاكرة الجهاز بنجاح. جاري قراءة وتحديث قائمة المستخدمين...');
        // فحص تدريجي بعد إرسال الأمر كل 2.5 ثانية لتحديث الجدول تلقائياً فور استجابة الماكينة
        let attempts = 0;
        const intervalId = setInterval(async () => {
          attempts++;
          await fetchDeviceUsers(selectedDeviceSnForUsers);
          if (attempts >= 5) {
            clearInterval(intervalId);
            setIsLoadingDeviceUsers(false);
          }
        }, 2500);
      } else {
        setIsLoadingDeviceUsers(false);
        showToast?.(`⚠️ ${data.error || 'تعذر إرسال أمر الفحص'}`);
      }
    } catch {
      setIsLoadingDeviceUsers(false);
      showToast?.('❌ تعذر إرسال أمر الفحص');
    }
  };

  const handleSaveDeviceUserEdit = async (e) => {
    e.preventDefault();
    if (!editingDeviceUser || !selectedDeviceSnForUsers) return;
    try {
      const res = await bioFetch(`/api/biometrics/devices/${selectedDeviceSnForUsers}/users/update`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(editingDeviceUser)
      });
      const data = await res.json();
      if (data.success) {
        showToast?.(data.message || '✅ تم إرسال أوامر تحديث وترحيل المستخدم للماكينة بنجاح');
        setEditingDeviceUser(null);
        fetchDeviceUsers(selectedDeviceSnForUsers);
        if (typeof fetchTemplates === 'function') fetchTemplates();
        if (typeof fetchProfiles === 'function') fetchProfiles();
      } else {
        showToast?.(`⚠️ ${data.error || 'فشل التحديث'}`);
      }
    } catch (err) {
      showToast?.(`❌ فشل التحديث: ${err.message}`);
    }
  };

  const handleOpenDeleteUserModal = (user) => {
    const userTpls = templates.filter(t => String(t.device_user_pin) === String(user.device_user_pin));
    const fpTpls = userTpls.filter(t => t.template_type !== 'FACE');
    const faceTpls = userTpls.filter(t => t.template_type === 'FACE');
    setDeleteUserModalData({ user, userTpls, fpTpls, faceTpls });
    setDeleteFromVaultOnUserDelete(false);
    if (fpTpls.length > 1) {
      setDeleteScope('single_finger');
      setDeleteFingerId(fpTpls[0].finger_id ?? 0);
    } else if (faceTpls.length > 0 && fpTpls.length === 0) {
      setDeleteScope('face_only');
      setDeleteFingerId(0);
    } else {
      setDeleteScope('full_user');
      setDeleteFingerId(fpTpls[0]?.finger_id ?? 0);
    }
  };

  const handleConfirmDeleteUserScope = async () => {
    if (!deleteUserModalData) return;
    const { user } = deleteUserModalData;
    setIsDeletingUserScope(true);
    try {
      const res = await bioFetch(`/api/biometrics/devices/${selectedDeviceSnForUsers}/users/delete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pin: user.device_user_pin,
          deleteScope,
          fingerId: deleteFingerId,
          deleteFromVault: deleteFromVaultOnUserDelete
        })
      });
      const data = await res.json();
      if (data.success) {
        showToast?.(`🗑️ ${data.message}`);
        setDeleteUserModalData(null);
        fetchDeviceUsers(selectedDeviceSnForUsers);
        if (deleteFromVaultOnUserDelete) fetchTemplates();
        fetchDeviceCommands();
        setTimeout(() => fetchDeviceUsers(selectedDeviceSnForUsers), 5000);
      } else {
        showToast?.(`⚠️ ${data.error || 'تعذر مسح البصمة/المستخدم'}`);
      }
    } catch {
      showToast?.('❌ تعذر مسح البصمة/المستخدم');
    } finally {
      setIsDeletingUserScope(false);
    }
  };

  const handleDeleteDeviceUser = async (pin) => {
    const dummyUser = deviceUsers.find(u => String(u.device_user_pin) === String(pin)) || { device_user_pin: pin };
    handleOpenDeleteUserModal(dummyUser);
  };

  // مسح السجل الحي للحركات بالكامل
  const handleClearLogs = async () => {
    if (!confirm('هل أنت متأكد من رغبتك في مسح وتفريغ السجل الحي للحركات بالكامل؟ لا يمكن التراجع عن هذا الإجراء.')) return;
    setIsClearingLogs(true);
    try {
      const res = await bioFetch('/api/biometrics/logs', { method: 'DELETE' });
      const data = await res.json();
      if (data.success) {
        setLogs([]);
        showToast?.('🗑️ ' + data.message);
      } else {
        showToast?.('❌ ' + (data.error || 'تعذر مسح السجل'));
      }
    } catch (err) {
      showToast?.('❌ خطأ في الاتصال: ' + err.message);
    } finally {
      setIsClearingLogs(false);
    }
  };

  // إرسال نبض فحص الاتصال الفوري للأجهزة المربوطة بالسحابة
  const handlePingAllDevices = async () => {
    setIsPingingDevices(true);
    showToast?.('📡 جاري إرسال نبض فحص الاتصال وتأكيد حالة الأونلاين للماكينات...');
    try {
      const res = await bioFetch('/api/biometrics/devices/ping-all', { method: 'POST' });
      const data = await res.json();
      if (data.success) {
        showToast?.('⚡ ' + data.message);
        setTimeout(fetchDevices, 1500);
      }
    } catch (err) {
      console.warn('Ping error:', err.message);
    } finally {
      setTimeout(() => setIsPingingDevices(false), 2000);
    }
  };

  // سحب كافة القوالب الحيوية من الماكينات للخزنة السحابية
  const handlePullAllTemplates = async () => {
    setIsPullingTemplates(true);
    showToast?.('⏳ جاري إرسال أوامر استيراد كافة قوالب البصمة والوجه من الماكينات للسحابة...');
    try {
      const res = await bioFetch('/api/biometrics/pull-all-templates', { method: 'POST' });
      const data = await res.json();
      if (data.success) {
        showToast?.('📥 ' + data.message);
        setTimeout(() => {
          fetchTemplates();
          if (selectedDeviceSnForUsers) fetchDeviceUsers(selectedDeviceSnForUsers);
        }, 3000);
      } else {
        showToast?.('⚠️ ' + (data.error || 'تعذر سحب القوالب'));
      }
    } catch (err) {
      showToast?.('❌ خطأ في الاتصال: ' + err.message);
    } finally {
      setIsPullingTemplates(false);
    }
  };

  // فحص وترميم الورديات الليلية العابرة لمنتصف الليل تلقائياً
  const handleRepairOvernightShifts = async () => {
    setIsRepairingShifts(true);
    showToast?.('🔍 جاري فحص سجل البصمات وترميم الورديات الليلية المتأثرة بعد منتصف الليل...');
    try {
      const res = await bioFetch('/api/biometrics/repair-overnight-shifts', { method: 'POST' });
      const data = await res.json();
      if (data.success || data.repairedCount !== undefined) {
        if (data.repairedCount > 0 || data.deduplicatedCount > 0) {
          const parts = [];
          if (data.repairedCount > 0) parts.push(`ترميم ${data.repairedCount} وردية ليلية`);
          if (data.deduplicatedCount > 0) parts.push(`تطهير ودمج ${data.deduplicatedCount} وردية مكررة`);
          showToast?.(`✅ تم ${parts.join(' و ')} بنجاح!`);
        } else {
          showToast?.(data.message || 'ℹ️ تم الفحص بنجاح: لا توجد ورديات بحاجة لترميم أو تطهير.');
        }
      } else {
        showToast?.('⚠️ تعذر إتمام الترميم: ' + (data.error || 'خطأ غير معروف'));
      }
    } catch (err) {
      showToast?.('❌ خطأ في الاتصال: ' + err.message);
    } finally {
      setIsRepairingShifts(false);
    }
  };

  // إرسال أمر فحص واختبار تشخيصي للماكينة
  const handleSendTestCommand = async (testType, targetSn) => {
    const sn = targetSn || selectedDeviceSnForUsers || devices[0]?.serial_number;
    if (!sn) {
      showToast?.('⚠️ يرجى اختيار ماكينة أولاً');
      return;
    }
    setIsTestingDevice(true);
    try {
      const res = await bioFetch(`/api/biometrics/devices/${encodeURIComponent(sn)}/test-command`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ testType, pin: '1' })
      });
      const data = await res.json();
      if (data.success) {
        showToast?.('🧪 ' + data.message);
      } else {
        showToast?.('❌ ' + (data.error || 'فشل إرسال أمر الفحص'));
      }
    } catch (err) {
      showToast?.('❌ خطأ في الاتصال: ' + err.message);
    } finally {
      setIsTestingDevice(false);
    }
  };

  // إرسال أمر تعيين خلفية وشعار الماكينة
  const handleSetDeviceWallpaper = async (targetSn, theme) => {
    const sn = targetSn || selectedDeviceSnForUsers || devices[0]?.serial_number;
    if (!sn) {
      showToast?.('⚠️ يرجى اختيار ماكينة أولاً');
      return;
    }
    try {
      const res = await bioFetch(`/api/biometrics/devices/${encodeURIComponent(sn)}/wallpaper`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ wallpaperType: theme || selectedWallpaperTheme })
      });
      const data = await res.json();
      if (data.success) {
        showToast?.('🖼️ ' + data.message);
        setShowWallpaperModal(false);
      } else {
        showToast?.('❌ ' + (data.error || 'تعذر تغيير الخلفية'));
      }
    } catch (err) {
      showToast?.('❌ خطأ: ' + err.message);
    }
  };

  const handleToggleDeviceUserActive = async (pin, currentActive) => {
    const nextActive = !currentActive;
    try {
      const res = await bioFetch(`/api/biometrics/devices/${selectedDeviceSnForUsers}/users/toggle-active`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin, isActive: nextActive })
      });
      const data = await res.json();
      if (data.success) {
        showToast?.(data.message);
        fetchDeviceUsers(selectedDeviceSnForUsers);
      }
    } catch {
      showToast?.('❌ تعذر تغيير حالة البصمة');
    }
  };

  const handleOpenUsbConfig = async () => {
    if (!selectedDeviceSnForUsers) {
      showToast?.('⚠️ يرجى اختيار ماكينة أولاً لتجهيز ملفات الفلاشة لها');
      return;
    }
    setIsLoadingUsbConfig(true);
    setShowUsbConfigModal(true);
    try {
      const res = await bioFetch(`/api/biometrics/devices/${selectedDeviceSnForUsers}/usb-config`);
      const data = await res.json();
      if (data.success) {
        setUsbConfigData(data);
        fetchDevices(); // تحديث الأجهزة لأن الماكينة تم تسجيلها تلقائياً
      }
    } catch (e) {
      console.warn('Error loading USB config:', e.message);
    } finally {
      setIsLoadingUsbConfig(false);
    }
  };

  const handleDownloadUsbFile = (filename, content) => {
    try {
      const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      showToast?.(`✅ تم تنزيل ملف ${filename} بنجاح`);
    } catch (e) {
      showToast?.(`❌ فشل التنزيل: ${e.message}`);
    }
  };

  const handleDownloadAllUsbFiles = () => {
    if (!usbConfigData?.files) return;
    Object.entries(usbConfigData.files).forEach(([fname, content], i) => {
      setTimeout(() => {
        handleDownloadUsbFile(fname, content);
      }, i * 350);
    });
    showToast?.('📦 جاري تنزيل حزمة ملفات الفلاشة بالكامل...');
  };

  // ── وظائف أكواد الفروع المتعددة للموظف ──────────────────────────────────────
  const handleSaveBranchPin = async (e) => {
    e.preventDefault();
    if (!newBranchPinEmpId || !newBranchPinBranchId || !newBranchPinVal.trim()) {
      showToast?.('⚠️ يرجى ملء كافة بيانات كود الفرع');
      return;
    }
    setIsSavingBranchPin(true);
    try {
      const res = await bioFetch('/api/biometrics/branch-pins', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          employeeId: newBranchPinEmpId,
          branchId: newBranchPinBranchId,
          deviceUserPin: newBranchPinVal.trim(),
          autoDispatch: newBranchPinAutoDispatch
        })
      });
      const data = await res.json();
      if (data.success) {
        showToast?.(`🎉 ${data.message}`);
        setNewBranchPinVal('');
        fetchBranchPins();
      } else {
        showToast?.(`⚠️ ${data.error || 'فشل الحفظ'}`);
      }
    } catch (err) {
      showToast?.(`❌ فشل الحفظ: ${err.message}`);
    } finally {
      setIsSavingBranchPin(false);
    }
  };

  const handleDeleteBranchPin = async (id) => {
    if (!confirm('هل أنت متأكد من حذف كود هذا الفرع للموظف؟')) return;
    try {
      const res = await bioFetch(`/api/biometrics/branch-pins/${id}`, { method: 'DELETE' });
      const data = await res.json();
      if (data.success) {
        showToast?.('🗑️ تم حذف كود الفرع بنجاح');
        fetchBranchPins();
      }
    } catch {
      showToast?.('❌ تعذر حذف كود الفرع');
    }
  };

  // ── وظائف إشعارات واتساب للإدارة العليا ─────────────────────────────────────
  const handleSaveWaConfig = async () => {
    setIsSavingWaConfig(true);
    try {
      const res = await bioFetch('/api/biometrics/whatsapp-config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ config: waConfig })
      });
      const data = await res.json();
      if (data.success) {
        showToast?.('✅ تم حفظ إعدادات إشعارات واتساب للإدارة بنجاح');
      }
    } catch {
      showToast?.('❌ تعذر حفظ إعدادات واتساب');
    } finally {
      setIsSavingWaConfig(false);
    }
  };

  const handleTestWaAlert = async (testPhone, actionTypeOverride, targetOverride) => {
    setIsTestingWa(true);
    try {
      const effAction = actionTypeOverride || activeTemplateAction;
      const effTarget = targetOverride || activeTemplateTarget;
      const isBreak = effAction.startsWith('break_');
      const isSystemAlert = effAction === 'device_offline' || effAction === 'device_online' || effAction === 'reconciliation_report';
      const templateKey = isSystemAlert ? effAction : `${effTarget}_${effAction}`;
      const customTemplate = waConfig.templates?.[templateKey] || DEFAULT_ATTENDANCE_TEMPLATES[templateKey];

      let defaultTargetPhone = waConfig.recipientPhones?.[0] || '';
      if (effAction === 'device_offline' || effAction === 'device_online') {
        defaultTargetPhone = waConfig.watchdogRecipientPhones?.[0] || waConfig.recipientPhones?.[0] || '';
      } else if (effAction === 'reconciliation_report') {
        defaultTargetPhone = waConfig.reconciliationRecipientPhones?.[0] || waConfig.recipientPhones?.[0] || '';
      }

      const res = await bioFetch('/api/biometrics/whatsapp-test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          testPhone: testPhone || defaultTargetPhone,
          actionType: effAction,
          target: effTarget,
          source: isBreak ? 'kiosk' : 'biometric_device',
          customTemplate
        })
      });
      const data = await res.json();
      if (data.success) {
        showToast?.('📲 تم إرسال إشعار تجريبي فوري بنجاح، تحقق من تطبيق واتساب!');
      } else {
        showToast?.(`⚠️ ${data.error || 'فشل الإرسال التجريبي'}`);
      }
    } catch (err) {
      showToast?.(`❌ تعذر الإرسال: ${err.message}`);
    } finally {
      setIsTestingWa(false);
    }
  };

  // ── وظائف إدارة الخزنة السحابية وتوزيع البصمات ─────────────────────────────
  const handleSyncVault = async () => {
    setIsSyncingVault(true);
    showToast?.('⏳ جاري إرسال أوامر سحب قوالب الإصبع والوجه ومزامنتها من كافة الأجهزة...');
    try {
      const res = await bioFetch('/api/biometrics/sync-vault', { method: 'POST' });
      const data = await res.json();
      if (data.success) {
        showToast?.('⚡ ' + data.message);
        let tries = 0;
        const timer = setInterval(async () => {
          tries++;
          await fetchTemplates();
          if (tries >= 4) {
            clearInterval(timer);
            setIsSyncingVault(false);
          }
        }, 3500);
      } else {
        showToast?.('⚠️ ' + (data.error || 'تعذر تحديث الخزنة'));
        setIsSyncingVault(false);
      }
    } catch (err) {
      showToast?.('❌ خطأ في الاتصال: ' + err.message);
      setIsSyncingVault(false);
    }
  };

  const handleBroadcastTemplate = async (tpl) => {
    if (!tpl) return;
    const targetSerials = devices.map(d => d.serial_number);
    if (targetSerials.length === 0) {
      showToast?.('⚠️ لا توجد أجهزة مربوطة بالسحابة للتعميم عليها');
      return;
    }
    const emp = employees.find(e => String(e.id) === String(tpl.employee_id) || String(e.code) === String(tpl.device_user_pin));
    const empName = emp?.name || tpl.employee_name || `موظف PIN: ${tpl.device_user_pin}`;

    if (!confirm(`هل ترغب في تعميم قالب بصمة الموظف (${empName}) برقم PIN (${tpl.device_user_pin}) على كافة الأجهزة (${targetSerials.length} جهاز)؟`)) {
      return;
    }

    try {
      showToast?.(`🌐 جاري تعميم البصمة للموظف (${empName}) على كافة الفروع...`);
      const res = await bioFetch(`/api/biometrics/templates/${tpl.id}/dispatch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetDeviceSerials: targetSerials })
      });
      const data = await res.json();
      if (data.success) {
        showToast?.(`🎉 ${data.message}`);
        fetchDispatchLogs();
      } else {
        showToast?.(`⚠️ خطأ: ${data.error || 'تعذر التعميم'}`);
      }
    } catch (e) {
      showToast?.(`❌ فشل التعميم: ${e.message}`);
    }
  };

  const handleOpenDispatchModal = (tpl) => {
    setDispatchModalTpl(tpl);
    const nonSource = devices.find(d => d.serial_number !== tpl.source_device_sn);
    setDispatchTargetDeviceSn(nonSource ? nonSource.serial_number : (devices[0]?.serial_number || ''));
  };

  const handleDispatchTemplateToSingleBranch = async () => {
    if (!dispatchModalTpl || !dispatchTargetDeviceSn) {
      showToast?.('⚠️ يرجى اختيار الجهاز/الفرع المستهدف');
      return;
    }
    setIsDispatchingSingleTpl(true);
    try {
      const res = await bioFetch(`/api/biometrics/templates/${dispatchModalTpl.id}/dispatch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetDeviceSerials: [dispatchTargetDeviceSn] })
      });
      const data = await res.json();
      if (data.success) {
        showToast?.(`✅ ${data.message}`);
        setDispatchModalTpl(null);
        fetchDispatchLogs();
      } else {
        showToast?.(`⚠️ خطأ: ${data.error || 'تعذر الإرسال'}`);
      }
    } catch (e) {
      showToast?.(`❌ فشل الإرسال: ${e.message}`);
    } finally {
      setIsDispatchingSingleTpl(false);
    }
  };

  const handleOpenEditTemplateModal = (tpl) => {
    setEditingTemplate(tpl);
    setEditTplEmpId(tpl.employee_id || '');
    setEditTplName(tpl.employee_name || '');
    setEditTplPin(tpl.device_user_pin || '');
  };

  const handleSaveTemplateEdit = async (e) => {
    e.preventDefault();
    if (!editingTemplate) return;
    setIsSavingTplEdit(true);
    try {
      const res = await bioFetch(`/api/biometrics/templates/${editingTemplate.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          employeeId: editTplEmpId,
          employeeName: editTplName,
          deviceUserPin: editTplPin
        })
      });
      const data = await res.json();
      if (data.success) {
        showToast?.('✅ تم تحديث بيانات القالب البيومتري بنجاح');
        setEditingTemplate(null);
        fetchTemplates();
        fetchProfiles();
      } else {
        showToast?.(`⚠️ خطأ: ${data.error || 'تعذر الحفظ'}`);
      }
    } catch (e) {
      showToast?.(`❌ فشل التعديل: ${e.message}`);
    } finally {
      setIsSavingTplEdit(false);
    }
  };

  const handleDeleteTemplate = (tpl) => {
    if (!tpl) return;
    setDeleteVaultFromDevices(false);
    setDeleteVaultModalTpl(tpl);
  };

  const handleConfirmDeleteVaultTemplate = async () => {
    if (!deleteVaultModalTpl) return;
    setIsDeletingVaultTpl(true);
    try {
      const res = await bioFetch(`/api/biometrics/templates/${deleteVaultModalTpl.id}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ alsoDeleteFromDevices: deleteVaultFromDevices })
      });
      const data = await res.json();
      if (data.success) {
        showToast?.(`🗑️ ${data.message}`);
        setDeleteVaultModalTpl(null);
        fetchTemplates();
        if (deleteVaultFromDevices) fetchDeviceCommands();
      } else {
        showToast?.(`⚠️ خطأ: ${data.error || 'تعذر الحذف'}`);
      }
    } catch (e) {
      showToast?.(`❌ فشل الحذف: ${e.message}`);
    } finally {
      setIsDeletingVaultTpl(false);
    }
  };

  const handleBulkDeleteVaultTemplates = async () => {
    if (selectedVaultIds.length === 0) return;
    if (!confirm(`هل ترغب في حذف (${selectedVaultIds.length}) قالب محدد من الخزنة السحابية؟`)) return;
    try {
      const res = await bioFetch('/api/biometrics/templates/bulk-delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ templateIds: selectedVaultIds, alsoDeleteFromDevices: false })
      });
      const data = await res.json();
      if (data.success) {
        showToast?.(`🗑️ ${data.message}`);
        setSelectedVaultIds([]);
        fetchTemplates();
      } else {
        showToast?.(`⚠️ ${data.error || 'تعذر الحذف الجماعي'}`);
      }
    } catch (e) {
      showToast?.(`❌ خطأ: ${e.message}`);
    }
  };

  // ── وظائف وحدة التحكم في الطابور ومصفوفة التدقيق ─────────────────────────────
  const handleRetryCommand = async (cmdId) => {
    try {
      const res = await bioFetch(`/api/biometrics/commands/${cmdId}/retry`, { method: 'POST' });
      const data = await res.json();
      if (data.success) {
        showToast?.(`🔁 ${data.message}`);
        fetchDeviceCommands();
      } else {
        showToast?.(`⚠️ ${data.error || 'تعذر إعادة الإرسال'}`);
      }
    } catch (e) {
      showToast?.(`❌ خطأ: ${e.message}`);
    }
  };

  const handleCancelCommand = async (cmdId) => {
    try {
      const res = await bioFetch(`/api/biometrics/commands/${cmdId}`, { method: 'DELETE' });
      const data = await res.json();
      if (data.success) {
        showToast?.(`🛑 ${data.message}`);
        fetchDeviceCommands();
      } else {
        showToast?.(`⚠️ ${data.error || 'تعذر الإلغاء'}`);
      }
    } catch (e) {
      showToast?.(`❌ خطأ: ${e.message}`);
    }
  };

  const handleQueryDeviceInfo = async (sn) => {
    const target = sn && sn !== 'all' ? sn : devices[0]?.serial_number;
    if (!target) {
      showToast?.('⚠️ يرجى اختيار جهاز محدد');
      return;
    }
    try {
      const res = await bioFetch(`/api/biometrics/devices/${encodeURIComponent(target)}/query-info`, { method: 'POST' });
      const data = await res.json();
      if (data.success) {
        showToast?.(`📊 ${data.message}`);
        fetchDeviceCommands();
      }
    } catch (e) {
      showToast?.(`❌ خطأ: ${e.message}`);
    }
  };

  const handleCloneFromVault = async (sn, includeAll = false) => {
    const target = sn && sn !== 'all' ? sn : '';
    if (!target) {
      showToast?.('⚠️ يرجى اختيار ماكينة محددة للاستنساخ إليها');
      return;
    }
    if (!confirm(`هل ترغب في استنساخ وتعبئة الماكينة (${target}) بكافة الموظفين النشطين وقوالبهم (إصبع + وجه) من الخزنة السحابية؟`)) return;
    setIsCloningDevice(true);
    try {
      const res = await bioFetch(`/api/biometrics/devices/${encodeURIComponent(target)}/clone-from-vault`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ includeAllActiveEmployees: includeAll })
      });
      const data = await res.json();
      if (data.success) {
        showToast?.(`🧬 ${data.message}`);
        fetchDeviceCommands();
        fetchDeviceUsers(target);
      } else {
        showToast?.(`⚠️ ${data.error || 'تعذر الاستنساخ'}`);
      }
    } catch (e) {
      showToast?.(`❌ خطأ: ${e.message}`);
    } finally {
      setIsCloningDevice(false);
    }
  };

  const handleCleanupOrphans = async () => {
    setIsCleaningOrphans(true);
    try {
      const res = await bioFetch('/api/biometrics/sync-matrix/cleanup-orphans', { method: 'POST' });
      const data = await res.json();
      if (data.success) {
        showToast?.(`🧹 ${data.message}`);
        fetchSyncMatrix();
        fetchProfiles();
        if (hqEmpId && hqDevSerial) {
          bioFetch('/api/biometrics/hq-enroll/preflight', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ employeeId: hqEmpId, hqDeviceSerial: hqDevSerial })
          }).then(r => r.json()).then(d => d.success && setHqPreflight(d)).catch(() => {});
        }
      } else {
        showToast?.(`⚠️ ${data.error || 'تعذر التحرير'}`);
      }
    } catch (e) {
      showToast?.(`❌ خطأ: ${e.message}`);
    } finally {
      setIsCleaningOrphans(false);
    }
  };

  const handleBindDeviceUser = async (serialNumber, pin, employeeId, migrateToEmployeeCode = true) => {
    if (!serialNumber || !pin || !employeeId) {
      showToast?.('⚠️ يرجى اختيار الموظف من HR للربط');
      return;
    }
    setIsBindingUser(true);
    try {
      const res = await bioFetch(`/api/biometrics/devices/${encodeURIComponent(serialNumber)}/users/bind`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin, employeeId, migrateToEmployeeCode })
      });
      const data = await res.json();
      if (data.success) {
        showToast?.(`🔗 ${data.message}`);
        setBindModalUser(null);
        fetchDeviceUsers(serialNumber);
        fetchAllDeviceUsers();
        fetchProfiles();
        fetchTemplates();
        fetchSyncMatrix();
        fetchDeviceCommands();
      } else {
        showToast?.(`⚠️ ${data.error || 'تعذر الربط'}`);
      }
    } catch (e) {
      showToast?.(`❌ خطأ: ${e.message}`);
    } finally {
      setIsBindingUser(false);
    }
  };

  const handleOpenReEnrollModal = (tpl) => {
    if (!tpl) return;
    setReEnrollModalTpl(tpl);
    // Find HQ device if exists, otherwise tpl source device or first device
    const hqDev = devices.find(d =>
      (d.device_name || '').includes('إدارة') ||
      (d.device_name || '').includes('ادارة') ||
      (d.branch_name || '').includes('إدارة') ||
      (d.branch_name || '').includes('ادارة')
    );
    const defaultSn = hqDev?.serial_number || tpl.source_device_sn || devices[0]?.serial_number || '';
    setReEnrollTargetDeviceSn(defaultSn);
    setReEnrollFingerId(tpl.finger_id !== undefined ? tpl.finger_id : 0);
  };

  const handleConfirmReEnroll = async () => {
    if (!reEnrollModalTpl || !reEnrollTargetDeviceSn) {
      showToast?.('⚠️ يرجى اختيار ماكينة البصمة المستهدفة');
      return;
    }
    setIsSubmittingReEnroll(true);
    try {
      showToast?.(`🔄 جاري إرسال أمر فتح حساس البصمة لإعادة التسجيل على الجهاز (${reEnrollTargetDeviceSn})...`);
      const res = await bioFetch(`/api/biometrics/templates/${reEnrollModalTpl.id}/re-enroll`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          targetDeviceSerial: reEnrollTargetDeviceSn,
          fingerId: reEnrollFingerId
        })
      });
      const data = await res.json();
      if (data.success) {
        showToast?.(`✨ ${data.message}`);
        setReEnrollModalTpl(null);
      } else {
        showToast?.(`⚠️ خطأ: ${data.error || 'تعذر إعادة التسجيل'}`);
      }
    } catch (e) {
      showToast?.(`❌ فشل الطلب: ${e.message}`);
    } finally {
      setIsSubmittingReEnroll(false);
    }
  };

  const handleReEnrollTemplate = async (tpl) => {
    handleOpenReEnrollModal(tpl);
  };


  // ── تصدير إكسيل الاحترافي المانع للتكرار مع فحص ذاكرة جهاز البصمة حياً ─────────
  const handleExportExcel = async () => {
    setIsExportingExcel(true);
    setExcelExportStatusStep('📡 جاري الاتصال بأجهزة البصمة وإرسال أمر فحص واستخراج الذاكرة...');
    try {
      // 1. استدعاء السيرفر لفحص ذاكرة الماكينة واستخراج الحركات للفترة المحددة
      const postPayload = {
        deviceSerial: excelDeviceSn,
        startDate: excelDateFrom,
        endDate: excelDateTo,
        branchId: excelBranchId,
        employeeId: excelEmpId,
        punchType: excelPunchType,
        enableLiveMemoryScan: excelLiveMemoryScan,
        waitForDeviceSync: true,
        detectAnomalies: excelDetectAnomalies
      };

      const rawRes = await bioFetch('/api/biometrics/extract-and-export-punches', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(postPayload)
      });
      const res = await rawRes.json().catch(() => null);

      let fetchedPunches = [];
      if (res?.success && Array.isArray(res.punches)) {
        fetchedPunches = res.punches;
        if (res.memoryScanTriggered) {
          const onlineCount = res.syncReport?.onlineDevicesCount || 0;
          if (onlineCount > 0) {
            setExcelExportStatusStep(`⚡ تم استلام حركات الذاكرة من ${onlineCount} جهاز بنجاح. جاري بناء الإكسيل (${fetchedPunches.length} حركة)...`);
          } else {
            setExcelExportStatusStep(`ℹ️ أجهزة البصمة غير متصلة حالياً للرد اللحظي، جاري تصدير الحركات المسجلة سحابياً (${fetchedPunches.length} حركة)...`);
          }
        } else {
          setExcelExportStatusStep(`📊 جاري توليد مصنف الإكسيل الاحترافي بالمعادلات الحية (${fetchedPunches.length} حركة)...`);
        }
      } else {
        // احتياطي في حال حدوث أي خطأ في الاتصال: استخدام السجلات المحلية
        const targetEmpForFilter = employees.find(e => String(e.id) === String(excelEmpId));
        fetchedPunches = (logs || []).filter(p => {
          const pDate = p.punch_date || (p.punch_time ? p.punch_time.slice(0, 10) : (p.date || ''));
          if (excelDateFrom && pDate < excelDateFrom) return false;
          if (excelDateTo && pDate > excelDateTo) return false;
          if (excelEmpId !== 'ALL') {
            const matchesId = String(p.employee_id || p.employeeId) === String(excelEmpId);
            const matchesCodeOrPin = targetEmpForFilter && (
              String(p.device_user_pin || p.pin) === String(targetEmpForFilter.code) ||
              String(p.device_user_pin || p.pin) === String(targetEmpForFilter.biometricPin)
            );
            const matchesName = targetEmpForFilter && String(p.employee_name || p.employeeName) === String(targetEmpForFilter.name);
            if (!matchesId && !matchesCodeOrPin && !matchesName) return false;
          }
          if (excelBranchId !== 'ALL' && String(p.branch_id || p.branchId) !== String(excelBranchId)) return false;
          if (excelDeviceSn !== 'ALL' && String(p.device_serial || p.deviceSerial) !== String(excelDeviceSn)) return false;
          if (excelPunchType !== 'ALL' && String(p.action_type || p.actionType) !== excelPunchType) return false;
          return true;
        });
      }

      const bObj = branches.find(b => String(b.id) === String(excelBranchId));
      const eObj = employees.find(e => String(e.id) === String(excelEmpId));
      const rangeText = (excelDateFrom || excelDateTo)
        ? `من ${excelDateFrom || 'البداية'} إلى ${excelDateTo || 'الآن'}`
        : 'كافة السجلات';

      await exportBiometricPunchesExcel({
        punches: fetchedPunches,
        companyName: state?.orgSettings?.orgName || 'مجموعة صيدليات المروة والدكتور سيف',
        branchName: bObj?.name || 'كافة الفروع',
        filterEmployeeName: eObj?.name || 'كافة الكوادر',
        filterEmployeeId: excelEmpId,
        dateRangeStr: rangeText,
        deviceSerial: excelDeviceSn,
        employees,
        branches,
        devices,
        showToast,
        enableDeduplication: excelDedupEnabled,
        dedupMinutes: excelDedupMinutes,
        enablePerEmployeeSheets: excelPerEmployeeSheets
      });

      if (res?.anomaliesCount > 0) {
        showToast?.(`⚠️ تم تصدير ${fetchedPunches.length} حركة بنجاح مع كشف ${res.anomaliesCount} حركة شاذة (اشتباه انتقال مستحيل)!`);
      } else {
        showToast?.(`✅ تم تصدير ${fetchedPunches.length} حركة بنجاح في شيت إكسيل احترافي!`);
      }
    } catch (err) {
      showToast?.(`❌ تعذر تصدير الإكسيل: ${err.message}`);
    } finally {
      setIsExportingExcel(false);
      setExcelExportStatusStep('');
    }
  };

  return (
    <div
      className="card settings-card"
      style={{
        background: '#ffffff',
        border: '1px solid #e2e8f0',
        borderRadius: '16px',
        padding: '24px',
        marginBottom: '24px',
        boxShadow: '0 4px 16px rgba(15, 23, 42, 0.05)',
        direction: 'rtl'
      }}
    >
      {/* الرأس الرئيسي للبطاقة */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: '16px',
          borderBottom: '1px solid #f1f5f9',
          paddingBottom: '18px',
          marginBottom: '20px'
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
          <div
            style={{
              width: '50px',
              height: '50px',
              borderRadius: '14px',
              background: 'linear-gradient(135deg, #0284c7 0%, #0369a1 100%)',
              color: '#ffffff',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: '26px',
              boxShadow: '0 6px 16px rgba(2, 132, 199, 0.3)',
              flexShrink: 0
            }}
          >
            📟
          </div>
          <div>
            <h3 style={{ margin: '0 0 4px', fontSize: '1.25rem', fontWeight: 800, color: '#0f172a', fontFamily: 'Cairo' }}>
              منظومة أجهزة بصمة الإصبع والوجه الحيوية (ZKTeco ADMS)
            </h3>
            <p style={{ margin: 0, fontSize: '0.88rem', color: '#64748b', fontWeight: 600 }}>
              ربط سحابي لحظي ومباشر للأجهزة الجدارية والمكتبية عبر بروتوكول Push Service
            </p>
          </div>
        </div>

        {/* أزرار التبويبات الداخلية */}
        <div style={{ display: 'flex', gap: '8px', background: '#f8fafc', padding: '6px', borderRadius: '14px', border: '1px solid #e2e8f0', flexWrap: 'wrap' }}>
          <button
            type="button"
            onClick={() => setActiveSubTab('devices')}
            style={{
              padding: '8px 16px',
              borderRadius: '9px',
              border: 'none',
              cursor: 'pointer',
              fontWeight: 700,
              fontSize: '0.88rem',
              fontFamily: 'Cairo',
              background: activeSubTab === 'devices' ? '#ffffff' : 'transparent',
              color: activeSubTab === 'devices' ? '#0284c7' : '#64748b',
              boxShadow: activeSubTab === 'devices' ? '0 2px 6px rgba(0,0,0,0.06)' : 'none'
            }}
          >
            🔌 الأجهزة ({devices.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveSubTab('deviceTime')}
            style={{
              padding: '8px 16px',
              borderRadius: '9px',
              border: 'none',
              cursor: 'pointer',
              fontWeight: 700,
              fontSize: '0.88rem',
              fontFamily: 'Cairo',
              background: activeSubTab === 'deviceTime' ? '#ffffff' : 'transparent',
              color: activeSubTab === 'deviceTime' ? '#0d9488' : '#64748b',
              boxShadow: activeSubTab === 'deviceTime' ? '0 2px 6px rgba(0,0,0,0.06)' : 'none',
              display: 'flex',
              alignItems: 'center',
              gap: '6px'
            }}
          >
            <span>⏰ توقيت ومزامنة الأجهزة</span>
            {timeStatus?.activeMode && (
              <span style={{
                fontSize: '0.72rem',
                padding: '2px 7px',
                borderRadius: '6px',
                background: timeStatus.activeMode === 'winter' ? '#e0f2fe' : '#fef3c7',
                color: timeStatus.activeMode === 'winter' ? '#0369a1' : '#b45309',
                fontWeight: 800
              }}>
                {timeStatus.activeMode === 'winter' ? '❄️ شتوي' : '☀️ صيفي'}
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => setActiveSubTab('deviceUsers')}
            style={{
              padding: '8px 16px',
              borderRadius: '9px',
              border: 'none',
              cursor: 'pointer',
              fontWeight: 700,
              fontSize: '0.88rem',
              fontFamily: 'Cairo',
              background: activeSubTab === 'deviceUsers' ? '#ffffff' : 'transparent',
              color: activeSubTab === 'deviceUsers' ? '#0284c7' : '#64748b',
              boxShadow: activeSubTab === 'deviceUsers' ? '0 2px 6px rgba(0,0,0,0.06)' : 'none'
            }}
          >
            👥 مستخدمو الماكينة والذاكرة ({deviceUsers.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveSubTab('excelExport')}
            style={{
              padding: '8px 16px',
              borderRadius: '9px',
              border: 'none',
              cursor: 'pointer',
              fontWeight: 700,
              fontSize: '0.88rem',
              fontFamily: 'Cairo',
              background: activeSubTab === 'excelExport' ? '#ffffff' : 'transparent',
              color: activeSubTab === 'excelExport' ? '#0d9488' : '#64748b',
              boxShadow: activeSubTab === 'excelExport' ? '0 2px 6px rgba(0,0,0,0.06)' : 'none'
            }}
          >
            📊 تصدير إكسيل الاحترافي
          </button>
          <button
            type="button"
            onClick={() => setActiveSubTab('dispatch')}
            style={{
              padding: '8px 16px',
              borderRadius: '9px',
              border: 'none',
              cursor: 'pointer',
              fontWeight: 700,
              fontSize: '0.88rem',
              fontFamily: 'Cairo',
              background: activeSubTab === 'dispatch' ? '#ffffff' : 'transparent',
              color: activeSubTab === 'dispatch' ? '#0284c7' : '#64748b',
              boxShadow: activeSubTab === 'dispatch' ? '0 2px 6px rgba(0,0,0,0.06)' : 'none'
            }}
          >
            🌐 ترحيل وتوزيع البصمات
          </button>
          <button
            type="button"
            onClick={() => setActiveSubTab('multiBranch')}
            style={{
              padding: '8px 16px',
              borderRadius: '9px',
              border: 'none',
              cursor: 'pointer',
              fontWeight: 700,
              fontSize: '0.88rem',
              fontFamily: 'Cairo',
              background: activeSubTab === 'multiBranch' ? '#ffffff' : 'transparent',
              color: activeSubTab === 'multiBranch' ? '#7c3aed' : '#64748b',
              boxShadow: activeSubTab === 'multiBranch' ? '0 2px 6px rgba(0,0,0,0.06)' : 'none'
            }}
          >
            🏢 أكواد الفروع المتعددة ({branchPins.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveSubTab('hqEnroll')}
            style={{
              padding: '8px 16px',
              borderRadius: '9px',
              border: 'none',
              cursor: 'pointer',
              fontWeight: 700,
              fontSize: '0.88rem',
              fontFamily: 'Cairo',
              background: activeSubTab === 'hqEnroll' ? '#ffffff' : 'transparent',
              color: activeSubTab === 'hqEnroll' ? '#0284c7' : '#64748b',
              boxShadow: activeSubTab === 'hqEnroll' ? '0 2px 6px rgba(0,0,0,0.06)' : 'none'
            }}
          >
            🏢 التسجيل المركزي بالإدارة
          </button>
          <button
            type="button"
            onClick={() => setActiveSubTab('whatsappAlerts')}
            style={{
              padding: '8px 16px',
              borderRadius: '9px',
              border: 'none',
              cursor: 'pointer',
              fontWeight: 700,
              fontSize: '0.88rem',
              fontFamily: 'Cairo',
              background: activeSubTab === 'whatsappAlerts' ? '#ffffff' : 'transparent',
              color: activeSubTab === 'whatsappAlerts' ? '#16a34a' : '#64748b',
              boxShadow: activeSubTab === 'whatsappAlerts' ? '0 2px 6px rgba(0,0,0,0.06)' : 'none'
            }}
          >
            💬 إشعارات واتساب الإدارة
          </button>
          <button
            type="button"
            onClick={() => setActiveSubTab('mapping')}
            style={{
              padding: '8px 16px',
              borderRadius: '9px',
              border: 'none',
              cursor: 'pointer',
              fontWeight: 700,
              fontSize: '0.88rem',
              fontFamily: 'Cairo',
              background: activeSubTab === 'mapping' ? '#ffffff' : 'transparent',
              color: activeSubTab === 'mapping' ? '#0284c7' : '#64748b',
              boxShadow: activeSubTab === 'mapping' ? '0 2px 6px rgba(0,0,0,0.06)' : 'none'
            }}
          >
            👤 ربط أرقام الموظفين (PIN)
          </button>
          <button
            type="button"
            onClick={() => setActiveSubTab('logs')}
            style={{
              padding: '8px 16px',
              borderRadius: '9px',
              border: 'none',
              cursor: 'pointer',
              fontWeight: 700,
              fontSize: '0.88rem',
              fontFamily: 'Cairo',
              background: activeSubTab === 'logs' ? '#ffffff' : 'transparent',
              color: activeSubTab === 'logs' ? '#0284c7' : '#64748b',
              boxShadow: activeSubTab === 'logs' ? '0 2px 6px rgba(0,0,0,0.06)' : 'none'
            }}
          >
            📜 السجل الحي ({logs.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveSubTab('console')}
            style={{
              padding: '8px 16px',
              borderRadius: '9px',
              border: 'none',
              cursor: 'pointer',
              fontWeight: 800,
              fontSize: '0.88rem',
              fontFamily: 'Cairo',
              background: activeSubTab === 'console' ? '#ffffff' : 'transparent',
              color: activeSubTab === 'console' ? '#4f46e5' : '#64748b',
              boxShadow: activeSubTab === 'console' ? '0 2px 6px rgba(0,0,0,0.06)' : 'none'
            }}
          >
            🖥️ وحدة التحكم والأوامر {(commandSummary.PENDING + commandSummary.SENT) > 0 ? `(${commandSummary.PENDING + commandSummary.SENT})` : ''}
          </button>
          <button
            type="button"
            onClick={() => setActiveSubTab('auditMatrix')}
            style={{
              padding: '8px 16px',
              borderRadius: '9px',
              border: 'none',
              cursor: 'pointer',
              fontWeight: 800,
              fontSize: '0.88rem',
              fontFamily: 'Cairo',
              background: activeSubTab === 'auditMatrix' ? '#ffffff' : 'transparent',
              color: activeSubTab === 'auditMatrix' ? '#b45309' : '#64748b',
              boxShadow: activeSubTab === 'auditMatrix' ? '0 2px 6px rgba(0,0,0,0.06)' : 'none'
            }}
          >
            🔍 تدقيق التضارب والأكواد {syncMatrix?.summary && ((syncMatrix.summary.orphanProfilesCount + syncMatrix.summary.duplicateEmployeePinsCount + syncMatrix.summary.unlinkedDeviceUsersCount) > 0) ? `(${syncMatrix.summary.orphanProfilesCount + syncMatrix.summary.duplicateEmployeePinsCount + syncMatrix.summary.unlinkedDeviceUsersCount})` : ''}
          </button>

        </div>
      </div>

      {/* ── التبويب 1: الأجهزة المتصلة ────────────────────────────────────────── */}
      {activeSubTab === 'devices' && (
        <div>
          {/* شريط الإجراءات: إضافة جهاز جديد وتحديث */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', flexWrap: 'wrap', gap: '10px' }}>
            <span style={{ fontWeight: 800, color: '#334155', fontSize: '0.95rem' }}>
              قائمة أجهزة البصمة المربوطة بالسحابة:
            </span>
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
              <button
                type="button"
                onClick={() => setShowAddDeviceModal(true)}
                style={{
                  padding: '9px 16px',
                  borderRadius: '10px',
                  background: 'linear-gradient(135deg, #0284c7 0%, #0369a1 100%)',
                  color: '#ffffff',
                  border: 'none',
                  fontWeight: 800,
                  fontSize: '0.88rem',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px',
                  fontFamily: 'Cairo',
                  boxShadow: '0 2px 8px rgba(2, 132, 199, 0.25)'
                }}
              >
                <span>➕</span> إضافة جهاز بصمة جديد
              </button>

              <button
                type="button"
                onClick={() => setShowLocalInspectorModal(true)}
                style={{
                  padding: '9px 16px',
                  borderRadius: '10px',
                  background: 'linear-gradient(135deg, #0f766e 0%, #0d9488 100%)',
                  color: '#ffffff',
                  border: 'none',
                  fontWeight: 800,
                  fontSize: '0.85rem',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px',
                  fontFamily: 'Cairo',
                  boxShadow: '0 2px 8px rgba(13, 148, 136, 0.25)'
                }}
                title="فحص كابل وجهاز البصمة المحلي، كشف IP على الشبكة وتشغيل خادم الوسيط المحلي port 7005"
              >
                <span>🖥️</span> خادم فحص البصمة المحلي (Inspector & Bridge)
              </button>

              <button
                type="button"
                disabled={isPingingDevices}
                onClick={handlePingAllDevices}
                style={{
                  padding: '9px 16px',
                  borderRadius: '10px',
                  background: isPingingDevices ? '#eff6ff' : '#f8fafc',
                  color: isPingingDevices ? '#2563eb' : '#475569',
                  border: `1px solid ${isPingingDevices ? '#93c5fd' : '#cbd5e1'}`,
                  fontWeight: 800,
                  fontSize: '0.85rem',
                  cursor: isPingingDevices ? 'not-allowed' : 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px',
                  fontFamily: 'Cairo'
                }}
              >
                <span style={{ display: 'inline-block', animation: isPingingDevices ? 'spin 1s linear infinite' : 'none' }}>
                  {isPingingDevices ? '📡' : '🔄'}
                </span>
                {isPingingDevices ? 'جاري إرسال النبض...' : 'تحديث وفحص الاتصال (Ping)'}
              </button>

              <button
                type="button"
                disabled={isRepairingShifts}
                onClick={handleRepairOvernightShifts}
                style={{
                  padding: '9px 16px',
                  borderRadius: '10px',
                  background: isRepairingShifts ? '#fdf4ff' : '#ffffff',
                  color: isRepairingShifts ? '#9333ea' : '#7e22ce',
                  border: `1px solid ${isRepairingShifts ? '#d8b4fe' : '#e9d5ff'}`,
                  fontWeight: 800,
                  fontSize: '0.85rem',
                  cursor: isRepairingShifts ? 'not-allowed' : 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px',
                  fontFamily: 'Cairo',
                  boxShadow: '0 1px 4px rgba(126, 34, 206, 0.08)'
                }}
                title="فحص سجل البصمات الخام وترميم أي وردية ليلية عبرت منتصف الليل ومسحت بالخطأ"
              >
                <span style={{ display: 'inline-block', animation: isRepairingShifts ? 'spin 1s linear infinite' : 'none' }}>
                  {isRepairingShifts ? '⏳' : '🌙'}
                </span>
                {isRepairingShifts ? 'جاري الفحص والترميم...' : 'ترميم الورديات الليلية (Overnight Fix)'}
              </button>

              <button
                type="button"
                disabled={isClearingCommands['all']}
                onClick={() => handleClearDeviceCommands('all')}
                style={{
                  padding: '9px 16px',
                  borderRadius: '10px',
                  background: isClearingCommands['all'] ? '#fff1f2' : '#ffffff',
                  color: '#e11d48',
                  border: '1px solid #fecdd3',
                  fontWeight: 800,
                  fontSize: '0.85rem',
                  cursor: isClearingCommands['all'] ? 'not-allowed' : 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px',
                  fontFamily: 'Cairo',
                  boxShadow: '0 1px 3px rgba(225, 29, 72, 0.08)'
                }}
                title="إلغاء كافة الأوامر المعلقة والعالقة في جميع الماكينات وفك تعليق الحساسات"
              >
                <span>🛑</span>
                {isClearingCommands['all'] ? 'جاري تفريغ كافة الأوامر...' : 'تفريغ الأوامر المعلقة (كافة الأجهزة)'}
              </button>
            </div>
          </div>

          {devices.length === 0 ? (
            <div
              style={{
                textAlign: 'center',
                padding: '40px 20px',
                background: '#f8fafc',
                borderRadius: '14px',
                border: '1px dashed #cbd5e1'
              }}
            >
              <div style={{ fontSize: '42px', marginBottom: '12px' }}>📡</div>
              <h4 style={{ margin: '0 0 6px', color: '#334155', fontWeight: 800 }}>لا توجد أجهزة متصلة مسجلة بعد</h4>
              <p style={{ margin: '0 auto 16px', maxWidth: '520px', color: '#64748b', fontSize: '0.9rem' }}>
                بمجرد تشغيل جهاز ZKTeco MB20 وضبط إعدادات الـ Cloud Server على الدومين الخاص بك، سيتم اكتشاف الجهاز وتسجيله هنا تلقائياً، أو يمكنك إضافته يدوياً بالضغط على زر "إضافة جهاز بصمة جديد".
              </p>
            </div>
          ) : (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(360px, 1fr))', gap: '16px' }}>
              {devices.map((dev) => {
                const devBranch = branches.find(b => String(b.id) === String(dev.branch_id));
                const branchNameDisplay = devBranch?.name || dev.branch_name || 'غير محدد';

                const lastHbTime = dev.last_heartbeat ? new Date(dev.last_heartbeat).getTime() : 0;
                const isDirectOnline = dev.status === 'ONLINE' && (Date.now() - lastHbTime < 150000);
                const isTunnelOnline = !isDirectOnline && Boolean(dev.sentinelOnline && (dev.sentinelLanVerified || dev.bridgeActive));
                const isDevOnline = isDirectOnline || isTunnelOnline;

                return (
                  <div
                    key={dev.serial_number}
                    style={{
                      border: '1px solid #e2e8f0',
                      borderRadius: '14px',
                      padding: '18px',
                      background: '#ffffff',
                      boxShadow: '0 2px 8px rgba(0,0,0,0.03)',
                      display: 'flex',
                      flexDirection: 'column',
                      justifyContent: 'space-between'
                    }}
                  >
                    <div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '12px' }}>
                        <div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                            <span style={{ fontSize: '1.4rem' }}>📟</span>
                            <strong style={{ fontSize: '1.05rem', color: '#0f172a' }}>{dev.device_name || 'ZKTeco MB20'}</strong>
                          </div>
                          <span style={{ fontSize: '0.82rem', color: '#64748b', fontFamily: 'monospace' }}>
                            SN: {dev.serial_number}
                          </span>
                        </div>
                        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '4px' }}>
                          <span
                            style={{
                              padding: '4px 10px',
                              borderRadius: '20px',
                              fontSize: '0.78rem',
                              fontWeight: 800,
                              background: isDirectOnline ? '#ecfdf5' : (isTunnelOnline ? '#e0f2fe' : '#fef2f2'),
                              color: isDirectOnline ? '#059669' : (isTunnelOnline ? '#0369a1' : '#dc2626'),
                              border: `1px solid ${isDirectOnline ? '#a7f3d0' : (isTunnelOnline ? '#7dd3fc' : '#fecaca')}`
                            }}
                          >
                            {isDirectOnline
                              ? '🟢 متصل مباشر (ADMS)'
                              : (isTunnelOnline ? '🛡️🟢 متصل عبر نفق الحارس (4370 ➔ 443)' : '🔴 غير متصل (Offline)')}
                          </span>
                          {dev.sentinelOnline && (
                            <span
                              title={dev.lastSentinelRelayAt ? `آخر اتصال لحارس البصمة: ${new Date(dev.lastSentinelRelayAt).toLocaleTimeString('ar-EG')}` : 'حارس البصمة متصل'}
                              style={{
                                padding: '2px 8px',
                                borderRadius: '14px',
                                fontSize: '0.7rem',
                                fontWeight: 800,
                                background: '#eff6ff',
                                color: '#1d4ed8',
                                border: '1px solid #bfdbfe'
                              }}
                            >
                              🛡️ حارس البصمة متصل{dev.sentinelVersion ? ` (v${dev.sentinelVersion})` : ''}
                            </span>
                          )}
                          {!dev.sentinelOnline && dev.bridgeActive && (
                            <span
                              style={{
                                padding: '2px 8px',
                                borderRadius: '14px',
                                fontSize: '0.7rem',
                                fontWeight: 800,
                                background: '#ecfeff',
                                color: '#0e7490',
                                border: '1px solid #a5f3fc'
                              }}
                            >
                              🌉 جسر 4370 نشط
                            </span>
                          )}
                        </div>
                      </div>

                      <div style={{ fontSize: '0.85rem', color: '#475569', marginBottom: '14px', lineHeight: '1.8', background: '#f8fafc', padding: '10px 12px', borderRadius: '10px' }}>
                        <div>🏥 <strong>الفرع التابع له:</strong> <span style={{ color: '#0284c7', fontWeight: 800 }}>{branchNameDisplay}</span></div>
                        <div>🌐 <strong>عنوان الـ IP:</strong> {dev.ip_address || '127.0.0.1'}</div>
                        <div>📡 <strong>البروتوكول:</strong> {dev.protocol || 'ADMS'} ({dev.device_type || 'MB20'})</div>
                        <div>⏱️ <strong>آخر نبض (Heartbeat):</strong> {dev.last_heartbeat ? new Date(dev.last_heartbeat).toLocaleTimeString('ar-EG') : 'غير متوفر'}</div>

                        {isTunnelOnline && (
                          <div style={{ marginTop: '10px', padding: '10px 12px', borderRadius: '10px', background: '#f0f9ff', border: '1px solid #bae6fd', color: '#0369a1', fontSize: '0.78rem', lineHeight: '1.6' }}>
                            <div>🛡️ <strong>نفق الحارس المشفّر نشط (4370 ➔ HTTPS 443):</strong> مزامنة البصمات والأوامر تعمل تلقائياً بأمان لتجاوز قطع مزود الإنترنت للمنفذين 80 و5000.</div>
                            {Array.isArray(dev.sentinelLocalIps) && dev.sentinelLocalIps[0] && (
                              <div style={{ marginTop: '4px', color: '#0c4a6e' }}>
                                🚇 نفق ADMS المحلي المباشر متاح على كمبيوتر الفرع: <strong dir="ltr">{dev.sentinelLocalIps[0]}:{dev.sentinelProxyPort || 5080}</strong>
                              </div>
                            )}
                          </div>
                        )}

                        {!isDevOnline && (
                          <div style={{ marginTop: '10px', padding: '12px 14px', borderRadius: '10px', background: '#fffbeb', border: '1px solid #fef3c7', color: '#92400e', fontSize: '0.8rem', lineHeight: '1.6' }}>
                            <div style={{ fontWeight: 800, marginBottom: '6px', color: '#b45309', display: 'flex', alignItems: 'center', gap: '6px' }}>
                              <span>⚠️</span> <strong>الماكينة غير متصلة بالسحابة حالياً — خطوات الاستعادة الفورية:</strong>
                            </div>
                            <ol style={{ margin: '0 0 10px 0', paddingRight: '18px', display: 'flex', flexDirection: 'column', gap: '5px', fontSize: '0.78rem' }}>
                              <li><strong>شاشة الماكينة:</strong> تأكد من أيقونة الشبكة بأعلى الشاشة (يجب ظهور شاشة كمبيوتر متصلة بدون علامة X). إذا وُجدت X فالكابل غير متصل بالراوتر.</li>
                              <li><strong>قائمة الإيثرنت (Comm. ➔ Ethernet):</strong> فعّل DHCP أو اكتب البوابة (Gateway: 192.168.1.1) و DNS: 8.8.8.8.</li>
                              <li><strong>خادم السحابة (Cloud Server):</strong> اكتب IP السيرفر الأساسي المعتمد: <strong style={{ color: '#0369a1' }}>169.58.214.20</strong> والمنفذ: <strong style={{ color: '#0369a1' }}>5000</strong> (أو منفذ <strong>80</strong>) مع إغلاق تام لـ <strong>(Domain: OFF)</strong> و <strong>(Proxy: OFF)</strong>.</li>
                              <li><strong>إعادة التشغيل (Reboot):</strong> اطفئ الماكينة وشغّلها من زر الباور لتطبيق الإعدادات في الذاكرة.</li>
                            </ol>
                            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                              <button
                                type="button"
                                onClick={() => handleDownloadUsbConfig(dev.serial_number)}
                                style={{
                                  padding: '6px 12px',
                                  borderRadius: '6px',
                                  background: '#0284c7',
                                  color: '#fff',
                                  border: 'none',
                                  fontWeight: 700,
                                  fontSize: '0.76rem',
                                  cursor: 'pointer',
                                  fontFamily: 'Cairo',
                                  display: 'flex',
                                  alignItems: 'center',
                                  gap: '4px'
                                }}
                              >
                                💾 تحميل ملفات التهيئة لفلاشة USB (تلقائي)
                              </button>
                              <button
                                type="button"
                                onClick={() => fetchDevices()}
                                style={{
                                  padding: '6px 12px',
                                  borderRadius: '6px',
                                  background: '#f1f5f9',
                                  color: '#334155',
                                  border: '1px solid #cbd5e1',
                                  fontWeight: 700,
                                  fontSize: '0.76rem',
                                  cursor: 'pointer',
                                  fontFamily: 'Cairo'
                                }}
                              >
                                🔄 إعادة فحص حالة الاتصال
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    </div>

                    {/* أزرار الإجراءات على بطاقة الجهاز */}
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                      <div style={{ display: 'flex', gap: '8px' }}>
                        <button
                          type="button"
                          disabled={isPushingUsers}
                          onClick={() => handlePushUsersToDevice(dev.serial_number, 'branch')}
                          style={{
                            flex: 1,
                            padding: '8px 10px',
                            borderRadius: '8px',
                            background: 'linear-gradient(135deg, #059669 0%, #10b981 100%)',
                            color: '#ffffff',
                            border: 'none',
                            fontWeight: 800,
                            fontSize: '0.82rem',
                            cursor: isPushingUsers ? 'not-allowed' : 'pointer',
                            fontFamily: 'Cairo',
                            boxShadow: '0 2px 6px rgba(16, 185, 129, 0.25)'
                          }}
                        >
                          📤 ترحيل أسماء موظفي الفرع للجهاز
                        </button>
                        <button
                          type="button"
                          onClick={() => openManageModal(dev)}
                          style={{
                            padding: '8px 12px',
                            borderRadius: '8px',
                            background: '#f8fafc',
                            color: '#334155',
                            border: '1px solid #cbd5e1',
                            fontWeight: 700,
                            fontSize: '0.82rem',
                            cursor: 'pointer',
                            fontFamily: 'Cairo'
                          }}
                        >
                          ⚙️ إعدادات الجهاز
                        </button>
                      </div>

                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
                        <button
                          type="button"
                          onClick={() => handleSyncTime(dev.serial_number)}
                          style={{
                            width: '100%',
                            padding: '7px 8px',
                            borderRadius: '8px',
                            background: '#f0f9ff',
                            color: '#0284c7',
                            border: '1px solid #bae6fd',
                            fontWeight: 700,
                            fontSize: '0.78rem',
                            cursor: 'pointer',
                            fontFamily: 'Cairo'
                          }}
                        >
                          🕒 مزامنة التوقيت الذري
                        </button>

                        <button
                          type="button"
                          disabled={rebootingDevices[dev.serial_number]}
                          onClick={() => handleRebootDevice(dev.serial_number)}
                          style={{
                            width: '100%',
                            padding: '7px 8px',
                            borderRadius: '8px',
                            background: dev.sentinelOnline ? '#fffbeb' : '#f8fafc',
                            color: dev.sentinelOnline ? '#b45309' : '#475569',
                            border: `1px solid ${dev.sentinelOnline ? '#fcd34d' : '#cbd5e1'}`,
                            fontWeight: 800,
                            fontSize: '0.78rem',
                            cursor: rebootingDevices[dev.serial_number] ? 'not-allowed' : 'pointer',
                            fontFamily: 'Cairo'
                          }}
                          title="إرسال أمر إعادة تشغيل لماكينة البصمة عبر برنامج حارس البصمة (4370) أو السيرفر"
                        >
                          {rebootingDevices[dev.serial_number]
                            ? '⏳ جاري الإرسال للحارس...'
                            : (dev.sentinelOnline ? '🔄 إعادة تشغيل عبر الحارس' : '🔄 إعادة تشغيل الجهاز')}
                        </button>
                      </div>

                      <button
                        type="button"
                        disabled={isClearingCommands[dev.serial_number]}
                        onClick={() => handleClearDeviceCommands(dev.serial_number)}
                        style={{
                          width: '100%',
                          padding: '7px 10px',
                          borderRadius: '8px',
                          background: '#fff1f2',
                          color: '#e11d48',
                          border: '1px solid #fecdd3',
                          fontWeight: 800,
                          fontSize: '0.8rem',
                          cursor: isClearingCommands[dev.serial_number] ? 'not-allowed' : 'pointer',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: '6px',
                          fontFamily: 'Cairo',
                          transition: 'all 0.2s',
                          boxShadow: '0 1px 3px rgba(225, 29, 72, 0.08)'
                        }}
                        title="إلغاء أي أمر معلق أو واجه خطأ في التنفيذ وفك تعليق حساس الماكينة فوراً"
                      >
                        <span>🛑</span>
                        {isClearingCommands[dev.serial_number] ? 'جاري فك التعليق والإلغاء...' : 'إلغاء وتفريغ الأوامر المعلقة (Unblock)'}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ── التبويب الجديد 1: مركز ترحيل وتوزيع البصمات عبر الفروع (Enterprise Dispatcher) ── */}
      {activeSubTab === 'dispatch' && (
        <div>
          {/* شريط الإحصائيات السريعة */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '12px', marginBottom: '20px' }}>
            <div style={{ background: '#f8fafc', padding: '14px 18px', borderRadius: '12px', border: '1px solid #e2e8f0', display: 'flex', alignItems: 'center', gap: '12px' }}>
              <span style={{ fontSize: '24px' }}>👥</span>
              <div>
                <div style={{ fontSize: '0.8rem', color: '#64748b', fontWeight: 600 }}>إجمالي الموظفين</div>
                <div style={{ fontSize: '1.25rem', fontWeight: 800, color: '#0f172a' }}>{employees.length}</div>
              </div>
            </div>

            <div style={{ background: '#f0fdf4', padding: '14px 18px', borderRadius: '12px', border: '1px solid #bbf7d0', display: 'flex', alignItems: 'center', gap: '12px' }}>
              <span style={{ fontSize: '24px' }}>🧬</span>
              <div>
                <div style={{ fontSize: '0.8rem', color: '#166534', fontWeight: 600 }}>قوالب بيومترية بالسحابة</div>
                <div style={{ fontSize: '1.25rem', fontWeight: 800, color: '#15803d' }}>{templates.length}</div>
              </div>
            </div>

            <div style={{ background: '#f0f9ff', padding: '14px 18px', borderRadius: '12px', border: '1px solid #bae6fd', display: 'flex', alignItems: 'center', gap: '12px' }}>
              <span style={{ fontSize: '24px' }}>📟</span>
              <div>
                <div style={{ fontSize: '0.8rem', color: '#0369a1', fontWeight: 600 }}>أجهزة البصمة المتاحة</div>
                <div style={{ fontSize: '1.25rem', fontWeight: 800, color: '#0284c7' }}>{devices.length}</div>
              </div>
            </div>

            <div style={{ background: '#faf5ff', padding: '14px 18px', borderRadius: '12px', border: '1px solid #e9d5ff', display: 'flex', alignItems: 'center', gap: '12px' }}>
              <span style={{ fontSize: '24px' }}>🚀</span>
              <div>
                <div style={{ fontSize: '0.8rem', color: '#7e22ce', fontWeight: 600 }}>عمليات الترحيل المنفذة</div>
                <div style={{ fontSize: '1.25rem', fontWeight: 800, color: '#9333ea' }}>{dispatchLogs.length}</div>
              </div>
            </div>
          </div>

          {/* شريط الفلاتر والبحث */}
          <div style={{ display: 'flex', gap: '10px', marginBottom: '16px', flexWrap: 'wrap', alignItems: 'center', background: '#ffffff', padding: '12px', borderRadius: '12px', border: '1px solid #e2e8f0' }}>
            <div style={{ flex: 1, minWidth: '220px' }}>
              <input
                type="text"
                placeholder="🔍 بحث باسم الموظف أو الكود..."
                value={dispatchSearchTerm}
                onChange={(e) => setDispatchSearchTerm(e.target.value)}
                style={{
                  width: '100%',
                  padding: '8px 12px',
                  borderRadius: '8px',
                  border: '1px solid #cbd5e1',
                  fontSize: '0.88rem',
                  fontFamily: 'Cairo'
                }}
              />
            </div>

            <div>
              <select
                value={dispatchFilterBranch}
                onChange={(e) => setDispatchFilterBranch(e.target.value)}
                style={{
                  padding: '8px 12px',
                  borderRadius: '8px',
                  border: '1px solid #cbd5e1',
                  fontSize: '0.88rem',
                  fontFamily: 'Cairo',
                  background: '#f8fafc',
                  color: '#334155'
                }}
              >
                <option value="ALL">🏢 كل الفروع</option>
                {branches.map(b => (
                  <option key={b.id} value={b.id}>{b.name}</option>
                ))}
              </select>
            </div>

            <div>
              <select
                value={dispatchFilterBioStatus}
                onChange={(e) => setDispatchFilterBioStatus(e.target.value)}
                style={{
                  padding: '8px 12px',
                  borderRadius: '8px',
                  border: '1px solid #cbd5e1',
                  fontSize: '0.88rem',
                  fontFamily: 'Cairo',
                  background: '#f8fafc',
                  color: '#334155'
                }}
              >
                <option value="ALL">🧬 كل حالات البصمة</option>
                <option value="HAS_TEMPLATE">🟢 مسجل له قالب بيومتري بالسحابة</option>
                <option value="DEVICE_ONLY">📟 مسجل بذاكرة ماكينة فقط (بحاجة سحب)</option>
                <option value="NO_TEMPLATE">⚪ غير مسجل له قالب بعد</option>
              </select>
            </div>

            <div style={{ marginRight: 'auto' }}>
              <button
                type="button"
                disabled={isPullingTemplates}
                onClick={handlePullAllTemplates}
                style={{
                  padding: '8px 16px',
                  borderRadius: '8px',
                  background: 'linear-gradient(135deg, #0284c7 0%, #0369a1 100%)',
                  color: '#ffffff',
                  border: 'none',
                  fontSize: '0.85rem',
                  fontFamily: 'Cairo',
                  fontWeight: 800,
                  cursor: isPullingTemplates ? 'not-allowed' : 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px',
                  boxShadow: '0 2px 8px rgba(2, 132, 199, 0.2)'
                }}
              >
                <span>📥</span> {isPullingTemplates ? 'جاري سحب القوالب...' : 'سحب ومزامنة كافة القوالب للسحابة'}
              </button>
            </div>
          </div>

          {/* شريط الإجراء الجماعي التفاعلي (Sticky Batch Action Bar) */}
          <div
            style={{
              background: selectedDispatchEmps.length > 0 ? 'linear-gradient(135deg, #0f172a 0%, #1e293b 100%)' : '#f8fafc',
              color: selectedDispatchEmps.length > 0 ? '#ffffff' : '#64748b',
              padding: '14px 18px',
              borderRadius: '14px',
              marginBottom: '16px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: '14px',
              border: '1px solid ' + (selectedDispatchEmps.length > 0 ? '#0f172a' : '#e2e8f0'),
              boxShadow: selectedDispatchEmps.length > 0 ? '0 10px 25px rgba(15, 23, 42, 0.2)' : 'none',
              transition: 'all 0.3s ease'
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
              <span style={{ fontSize: '20px' }}>{selectedDispatchEmps.length > 0 ? '🎯' : '💡'}</span>
              <div>
                <strong>
                  {selectedDispatchEmps.length > 0
                    ? `تم تحديد ${selectedDispatchEmps.length} موظف للترحيل`
                    : 'حدد الموظفين المراد ترحيلهم لأي جهاز فرع آخر'}
                </strong>
                <div style={{ fontSize: '0.78rem', opacity: 0.85 }}>
                  يمكن ترحيل أي موظف إلى ماكينة أي فرع بضغطة زر واحدة مع قالبه البيومتري الكامل
                </div>
              </div>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
              <select
                value={dispatchTargetDevice}
                onChange={(e) => setDispatchTargetDevice(e.target.value)}
                style={{
                  padding: '9px 12px',
                  borderRadius: '8px',
                  border: '1px solid #cbd5e1',
                  fontSize: '0.88rem',
                  fontFamily: 'Cairo',
                  background: '#ffffff',
                  color: '#0f172a',
                  fontWeight: 700
                }}
              >
                <option value="">-- اختر ماكينة البصمة المستهدفة --</option>
                {devices.map(d => (
                  <option key={d.serial_number} value={d.serial_number}>
                    {d.device_name || 'MB20'} ({d.branch_name || 'بدون فرع'}) [{d.serial_number}]
                  </option>
                ))}
              </select>

              <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.82rem', cursor: 'pointer', userSelect: 'none' }}>
                <input
                  type="checkbox"
                  checked={dispatchIncludeBiometrics}
                  onChange={(e) => setDispatchIncludeBiometrics(e.target.checked)}
                />
                <span>🧬 تضمين قوالب البصمة الحيوية (إصبع/وجه)</span>
              </label>

              <button
                type="button"
                disabled={isDispatching || selectedDispatchEmps.length === 0 || !dispatchTargetDevice}
                onClick={() => handleDispatchEmployees()}
                style={{
                  padding: '9px 20px',
                  borderRadius: '8px',
                  background: (selectedDispatchEmps.length === 0 || !dispatchTargetDevice)
                    ? '#94a3b8'
                    : 'linear-gradient(135deg, #059669 0%, #10b981 100%)',
                  color: '#ffffff',
                  border: 'none',
                  fontWeight: 800,
                  fontSize: '0.88rem',
                  cursor: (isDispatching || selectedDispatchEmps.length === 0 || !dispatchTargetDevice) ? 'not-allowed' : 'pointer',
                  fontFamily: 'Cairo',
                  boxShadow: '0 4px 12px rgba(16, 185, 129, 0.3)'
                }}
              >
                {isDispatching ? '⏳ جاري الترحيل...' : '🚀 ترحيل الموظفين المحددين للجهاز'}
              </button>
            </div>
          </div>

          {/* جدول الموظفين وقوالبهم */}
          <div style={{ overflowX: 'auto', background: '#ffffff', borderRadius: '12px', border: '1px solid #e2e8f0' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.88rem' }}>
              <thead>
                <tr style={{ background: '#f8fafc', borderBottom: '2px solid #e2e8f0', color: '#475569', textAlign: 'right' }}>
                  <th style={{ padding: '12px 14px', width: '40px' }}>
                    <input
                      type="checkbox"
                      checked={
                        selectedDispatchEmps.length > 0 &&
                        selectedDispatchEmps.length === employees.length
                      }
                      onChange={(e) => {
                        if (e.target.checked) {
                          setSelectedDispatchEmps(employees.map(emp => emp.id));
                        } else {
                          setSelectedDispatchEmps([]);
                        }
                      }}
                    />
                  </th>
                  <th style={{ padding: '12px' }}>الموظف</th>
                  <th style={{ padding: '12px' }}>الفرع الحالي</th>
                  <th style={{ padding: '12px' }}>رقم PIN</th>
                  <th style={{ padding: '12px' }}>القالب البيومتري السحابي</th>
                  <th style={{ padding: '12px' }}>الإجراء المباشر</th>
                </tr>
              </thead>
              <tbody>
                {employees
                  .filter(emp => {
                    const prof = profiles.find(p => String(p.employee_id) === String(emp.id));
                    const pin = prof?.device_user_pin || emp.code || emp.id || '';
                    const hasTemplate = templates.some(t => String(t.device_user_pin) === String(pin) || String(t.employee_id) === String(emp.id));
                    const enrolledOnDevice = allDeviceUsers.find(u => String(u.device_user_pin) === String(pin) || String(u.employee_id) === String(emp.id));

                    if (dispatchFilterBranch !== 'ALL' && String(emp.branchId) !== String(dispatchFilterBranch)) {
                      return false;
                    }
                    if (dispatchFilterBioStatus === 'HAS_TEMPLATE' && !hasTemplate) return false;
                    if (dispatchFilterBioStatus === 'DEVICE_ONLY' && (!enrolledOnDevice || hasTemplate)) return false;
                    if (dispatchFilterBioStatus === 'NO_TEMPLATE' && (hasTemplate || enrolledOnDevice)) return false;

                    if (dispatchSearchTerm.trim()) {
                      const term = dispatchSearchTerm.toLowerCase();
                      const matchName = (emp.name || '').toLowerCase().includes(term);
                      const matchCode = (emp.code || '').toLowerCase().includes(term);
                      const matchPin = String(pin).includes(term);
                      return matchName || matchCode || matchPin;
                    }
                    return true;
                  })
                  .map(emp => {
                    const prof = profiles.find(p => String(p.employee_id) === String(emp.id));
                    const pin = prof?.device_user_pin || emp.code || emp.id || '';
                    const branchObj = branches.find(b => String(b.id) === String(emp.branchId));
                    const empTemplates = templates.filter(t => String(t.device_user_pin) === String(pin) || String(t.employee_id) === String(emp.id));
                    const enrolledOnDevice = allDeviceUsers.find(u => String(u.device_user_pin) === String(pin) || String(u.employee_id) === String(emp.id));
                    const isSelected = selectedDispatchEmps.includes(emp.id);

                    return (
                      <tr
                        key={emp.id}
                        style={{
                          borderBottom: '1px solid #f1f5f9',
                          background: isSelected ? '#f0fdf4' : 'transparent',
                          transition: 'background 0.2s ease'
                        }}
                      >
                        <td style={{ padding: '12px 14px' }}>
                          <input
                            type="checkbox"
                            checked={isSelected}
                            onChange={(e) => {
                              if (e.target.checked) {
                                setSelectedDispatchEmps(prev => [...prev, emp.id]);
                              } else {
                                setSelectedDispatchEmps(prev => prev.filter(id => id !== emp.id));
                              }
                            }}
                          />
                        </td>
                        <td style={{ padding: '12px' }}>
                          <strong style={{ color: '#0f172a' }}>{emp.name}</strong>
                          <div style={{ fontSize: '0.75rem', color: '#64748b' }}>كود: {emp.code || '—'} {emp.role ? `• ${emp.role}` : ''}</div>
                        </td>
                        <td style={{ padding: '12px', color: '#475569' }}>
                          <span style={{ padding: '3px 8px', borderRadius: '6px', background: '#f1f5f9', fontSize: '0.8rem' }}>
                            {branchObj?.name || 'الفرع الرئيسي'}
                          </span>
                        </td>
                        <td style={{ padding: '12px', fontFamily: 'monospace', fontWeight: 800, color: '#0284c7' }}>
                          {pin}
                        </td>
                        <td style={{ padding: '12px' }}>
                          {empTemplates.length > 0 ? (
                            <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                              {empTemplates.map(t => (
                                <span
                                  key={t.id}
                                  title={`المصدر: ${t.source_branch_name || t.source_device_sn || 'الإدارة'} • ${new Date(t.updated_at).toLocaleDateString('ar-EG')}`}
                                  style={{
                                    padding: '3px 8px',
                                    borderRadius: '12px',
                                    fontSize: '0.75rem',
                                    fontWeight: 700,
                                    background: t.template_type === 'FACE' ? '#faf5ff' : '#ecfdf5',
                                    color: t.template_type === 'FACE' ? '#7e22ce' : '#059669',
                                    border: '1px solid ' + (t.template_type === 'FACE' ? '#e9d5ff' : '#a7f3d0')
                                  }}
                                >
                                  {t.template_type === 'FACE' ? '🟣 بصمة وجه' : `🟢 بصمة إصبع #${t.finger_id || 0}`}
                                </span>
                              ))}
                            </div>
                          ) : enrolledOnDevice ? (
                            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                              <span
                                title={`مسجل على ماكينة: ${enrolledOnDevice.device_name || enrolledOnDevice.device_serial} (${enrolledOnDevice.dev_branch_name || 'الفرع'})`}
                                style={{
                                  padding: '4px 9px',
                                  borderRadius: '8px',
                                  fontSize: '0.75rem',
                                  fontWeight: 700,
                                  background: '#eff6ff',
                                  color: '#1d4ed8',
                                  border: '1px solid #bfdbfe',
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: '4px'
                                }}
                              >
                                📟 مسجل بذاكرة ماكينة ({enrolledOnDevice.device_name || enrolledOnDevice.device_serial})
                              </span>
                              <button
                                type="button"
                                disabled={isPullingTemplates}
                                onClick={async () => {
                                  const targetPin = enrolledOnDevice.device_user_pin || emp.code || emp.id;
                                  await handlePullTemplates(enrolledOnDevice.device_serial, targetPin);
                                  setTimeout(() => {
                                    fetchTemplates();
                                    fetchAllDeviceUsers();
                                  }, 2500);
                                }}
                                title="سحب القالب وحفظه في الخزنة السحابية فوراً ليتاح الترحيل لكافة الفروع"
                                style={{
                                  padding: '4px 10px',
                                  borderRadius: '6px',
                                  background: 'linear-gradient(135deg, #059669 0%, #10b981 100%)',
                                  color: '#ffffff',
                                  border: 'none',
                                  fontSize: '0.72rem',
                                  fontWeight: 800,
                                  cursor: isPullingTemplates ? 'not-allowed' : 'pointer',
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: '4px',
                                  boxShadow: '0 2px 4px rgba(16, 185, 129, 0.2)'
                                }}
                              >
                                📥 سحب القالب للسحابة
                              </button>
                            </div>
                          ) : (
                            <span style={{ fontSize: '0.75rem', color: '#94a3b8' }}>
                              ⚪ لم يُسجل قالب بيومتري بعد
                            </span>
                          )}
                        </td>
                        <td style={{ padding: '12px' }}>
                          <div style={{ display: 'flex', gap: '6px' }}>
                            <button
                              type="button"
                              disabled={isDispatching || !dispatchTargetDevice}
                              onClick={() => handleDispatchEmployees([emp.id])}
                              style={{
                                padding: '5px 10px',
                                borderRadius: '6px',
                                background: '#f0f9ff',
                                color: '#0284c7',
                                border: '1px solid #bae6fd',
                                fontSize: '0.75rem',
                                fontWeight: 700,
                                cursor: (isDispatching || !dispatchTargetDevice) ? 'not-allowed' : 'pointer',
                                fontFamily: 'Cairo'
                              }}
                            >
                              🚀 ترحيل للجهاز المختار
                            </button>
                            {empTemplates.length === 0 && (
                              <button
                                type="button"
                                onClick={() => {
                                  setHqEmpId(emp.id);
                                  setActiveSubTab('hqEnroll');
                                }}
                                style={{
                                  padding: '5px 10px',
                                  borderRadius: '6px',
                                  background: '#faf5ff',
                                  color: '#7e22ce',
                                  border: '1px solid #e9d5ff',
                                  fontSize: '0.75rem',
                                  fontWeight: 700,
                                  cursor: 'pointer',
                                  fontFamily: 'Cairo'
                                }}
                              >
                                🏢 تسجيل بالإدارة
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
              </tbody>
            </table>
          </div>

          {/* سجلات الترحيل والتوزيع السابقة */}
          {dispatchLogs.length > 0 && (
            <div style={{ marginTop: '24px', background: '#f8fafc', padding: '16px', borderRadius: '12px', border: '1px solid #e2e8f0' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }}>
                <strong style={{ fontSize: '0.9rem', color: '#334155' }}>📜 آخر عمليات الترحيل بين الفروع</strong>
                <button
                  type="button"
                  onClick={fetchDispatchLogs}
                  style={{ background: 'none', border: 'none', color: '#0284c7', fontSize: '0.8rem', cursor: 'pointer', fontWeight: 700 }}
                >
                  🔄 تحديث السجل
                </button>
              </div>
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', fontSize: '0.8rem', borderCollapse: 'collapse' }}>
                  <thead>
                    <tr style={{ color: '#64748b', textAlign: 'right', borderBottom: '1px solid #cbd5e1' }}>
                      <th style={{ padding: '6px' }}>الموظف</th>
                      <th style={{ padding: '6px' }}>الجهاز المستهدف</th>
                      <th style={{ padding: '6px' }}>الفرع</th>
                      <th style={{ padding: '6px' }}>القوالب البيومترية</th>
                      <th style={{ padding: '6px' }}>الحالة</th>
                      <th style={{ padding: '6px' }}>الوقت</th>
                    </tr>
                  </thead>
                  <tbody>
                    {dispatchLogs.slice(0, 10).map((log) => (
                      <tr key={log.id} style={{ borderBottom: '1px solid #f1f5f9' }}>
                        <td style={{ padding: '6px', fontWeight: 700 }}>{log.employee_name || log.device_user_pin}</td>
                        <td style={{ padding: '6px', fontFamily: 'monospace' }}>{log.target_device_serial}</td>
                        <td style={{ padding: '6px' }}>{log.target_branch_name || '—'}</td>
                        <td style={{ padding: '6px' }}>{log.included_biometrics ? `🧬 ${log.templates_count || 1} قالب` : '📄 بيانات فقط'}</td>
                        <td style={{ padding: '6px' }}>
                          <span style={{ padding: '2px 6px', borderRadius: '10px', background: '#ecfdf5', color: '#059669', fontWeight: 800 }}>
                            {log.status === 'QUEUED' ? '⏳ في طابور الجهاز' : '✅ تم الإرسال'}
                          </span>
                        </td>
                        <td style={{ padding: '6px', color: '#94a3b8' }}>{new Date(log.created_at).toLocaleTimeString('ar-EG')}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ── التبويب الجديد 2: التسجيل المركزي بالإدارة (HQ Central Enrollment) ──── */}
      {activeSubTab === 'hqEnroll' && (
        <div>
          {/* بانر التعريف والشرح */}
          <div
            style={{
              background: 'linear-gradient(135deg, #4f46e5 0%, #3b82f6 100%)',
              color: '#ffffff',
              padding: '20px 24px',
              borderRadius: '16px',
              marginBottom: '24px',
              boxShadow: '0 8px 24px rgba(79, 70, 229, 0.25)'
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '14px', marginBottom: '8px' }}>
              <span style={{ fontSize: '32px' }}>🏢</span>
              <div>
                <h3 style={{ margin: 0, fontSize: '1.25rem', fontWeight: 800 }}>التسجيل المركزي لبصمات الموظفين من الإدارة</h3>
                <p style={{ margin: '4px 0 0', fontSize: '0.88rem', opacity: 0.9 }}>
                  سجّل بصمة الموظف لمرة واحدة فقط في مقر الإدارة أو أي فرع رئيسي، وسيقوم النظام بالتقاط القالب وحفظه في السحابة تلقائياً لتتمكن من تعميمه على كافة الفروع بنقرة زر واحدة!
                </p>
              </div>
            </div>
          </div>

          <div style={{ maxWidth: '680px', margin: '0 auto' }}>
            {/* قسم إرسال الموظف لماكينة الإدارة */}
            <div style={{ background: '#ffffff', borderRadius: '16px', border: '1px solid #e2e8f0', padding: '22px', boxShadow: '0 4px 16px rgba(0,0,0,0.03)' }}>
              <h4 style={{ margin: '0 0 14px', fontSize: '1.05rem', color: '#0f172a', fontWeight: 800 }}>
                🎯 تحديد الموظف وماكينة الإدارة للتسجيل المركزي:
              </h4>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 700, color: '#475569', marginBottom: '6px' }}>
                    اختر الموظف المراد تسجيل بصمته:
                  </label>
                  <select
                    value={hqEmpId}
                    onChange={(e) => setHqEmpId(e.target.value)}
                    style={{
                      width: '100%',
                      padding: '10px 12px',
                      borderRadius: '8px',
                      border: '1px solid #cbd5e1',
                      fontSize: '0.9rem',
                      fontFamily: 'Cairo'
                    }}
                  >
                    <option value="">-- اختر الموظف --</option>
                    {employees.map(emp => {
                      const branch = branches.find(b => String(b.id) === String(emp.branchId));
                      const prof = profiles.find(p => String(p.employee_id) === String(emp.id));
                      const pin = prof?.device_user_pin || emp.code || emp.id;
                      const hasTpl = templates.some(t => String(t.device_user_pin) === String(pin) || String(t.employee_id) === String(emp.id));

                      return (
                        <option key={emp.id} value={emp.id}>
                          {emp.name} ({branch?.name || 'الرئيسي'}) {hasTpl ? '✅ (بصمته مسجلة بالسحابة)' : '⚪ (جديد بدون بصمة)'}
                        </option>
                      );
                    })}
                  </select>
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 700, color: '#475569', marginBottom: '6px' }}>
                    اختر ماكينة البصمة الموجودة بالإدارة:
                  </label>
                  <select
                    value={hqDevSerial}
                    onChange={(e) => setHqDevSerial(e.target.value)}
                    style={{
                      width: '100%',
                      padding: '10px 12px',
                      borderRadius: '8px',
                      border: '1px solid #cbd5e1',
                      fontSize: '0.9rem',
                      fontFamily: 'Cairo'
                    }}
                  >
                    <option value="">-- اختر ماكينة التسجيل --</option>
                    {devices.map(d => (
                      <option key={d.serial_number} value={d.serial_number}>
                        {d.device_name || 'MB20'} ({d.branch_name || 'الإدارة'}) [{d.serial_number}]
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 700, color: '#475569', marginBottom: '6px' }}>
                    نوع البصمة المراد تسجيلها:
                  </label>
                  <select
                    value={hqEnrollType}
                    onChange={(e) => setHqEnrollType(e.target.value)}
                    style={{
                      width: '100%',
                      padding: '10px 12px',
                      borderRadius: '8px',
                      border: '1px solid #cbd5e1',
                      fontSize: '0.9rem',
                      fontFamily: 'Cairo'
                    }}
                  >
                    <option value="both">👆 + 👤 بصمة وجه وإصبع معاً (هجين - موصى به)</option>
                    <option value="face">👤 بصمة وجه فقط (Face Recognition)</option>
                    <option value="fingerprint">👆 بصمة إصبع فقط (Fingerprint)</option>
                  </select>
                </div>

                {hqEnrollType !== 'face' && (
                  <div>
                    <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 700, color: '#475569', marginBottom: '6px' }}>
                      رقم وتحديد الإصبع المراد تسجيله (يدعم تسجيل عدة أصابع للموظف):
                    </label>
                    <select
                      value={hqFingerIndex}
                      onChange={(e) => setHqFingerIndex(Number(e.target.value))}
                      style={{
                        width: '100%',
                        padding: '10px 12px',
                        borderRadius: '8px',
                        border: '1px solid #cbd5e1',
                        fontSize: '0.9rem',
                        fontFamily: 'Cairo',
                        fontWeight: 700
                      }}
                    >
                      <option value={1}>👉 السبابة اليمنى (Finger 1 - افتراضي أساسي)</option>
                      <option value={0}>👍 الإبهام الأيمن (Finger 0)</option>
                      <option value={2}>🖕 الوسطى اليمنى (Finger 2)</option>
                      <option value={3}>💍 البنصر الأيمن (Finger 3)</option>
                      <option value={4}>🖐️ الخنصر الأيمن (Finger 4)</option>
                      <option value={6}>👈 السبابة اليسرى (Finger 6 - بصمة بديلة احتياطية)</option>
                      <option value={5}>👍 الإبهام الأيسر (Finger 5)</option>
                      <option value={7}>🖕 الوسطى اليسرى (Finger 7)</option>
                      <option value={8}>💍 البنصر الأيسر (Finger 8)</option>
                      <option value={9}>🖐️ الخنصر الأيسر (Finger 9)</option>
                    </select>
                  </div>
                )}

                <div>
                  <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 700, color: '#475569', marginBottom: '6px' }}>
                    طريقة عرض الاسم على شاشة الماكينة:
                  </label>
                  <select
                    value={hqNameMode}
                    onChange={(e) => setHqNameMode(e.target.value)}
                    style={{
                      width: '100%',
                      padding: '10px 12px',
                      borderRadius: '8px',
                      border: '1px solid #cbd5e1',
                      fontSize: '0.9rem',
                      fontFamily: 'Cairo'
                    }}
                  >
                    <option value="english">🌐 إنجليزي معرّب (موصى به - يظهر بوضوح 100% على كافة الماكينات: Ahmed Khaled)</option>
                    <option value="arabic">🔤 عربي أصلي (للأجهزة ذات الروم العربي الكامل: أحمد خالد)</option>
                  </select>
                </div>

                {isLoadingPreflight && (
                  <div style={{ fontSize: '0.8rem', color: '#475569', background: '#f8fafc', padding: '8px 12px', borderRadius: '8px', border: '1px solid #e2e8f0' }}>
                    ⏳ جاري فحص تعارضات الـ PIN وذاكرة الماكينة استباقياً...
                  </div>
                )}

                {hqPreflight && (hqPreflight.hrConflict || hqPreflight.orphanConflict || hqPreflight.devicePinCollision || (hqPreflight.similarUnlinkedOnDevice && hqPreflight.similarUnlinkedOnDevice.length > 0) || hqPreflight.candidatePin) && (
                  <div style={{
                    padding: '10px 14px',
                    borderRadius: '10px',
                    fontSize: '0.82rem',
                    border: hqPreflight.hrConflict ? '1px solid #fecaca' : (hqPreflight.orphanConflict || hqPreflight.devicePinCollision || hqPreflight.similarUnlinkedOnDevice?.length > 0) ? '1px solid #fde68a' : '1px solid #bbf7d0',
                    background: hqPreflight.hrConflict ? '#fef2f2' : (hqPreflight.orphanConflict || hqPreflight.devicePinCollision || hqPreflight.similarUnlinkedOnDevice?.length > 0) ? '#fffbeb' : '#f0fdf4',
                    color: hqPreflight.hrConflict ? '#991b1b' : (hqPreflight.orphanConflict || hqPreflight.devicePinCollision || hqPreflight.similarUnlinkedOnDevice?.length > 0) ? '#92400e' : '#166534'
                  }}>
                    <div style={{ fontWeight: 800, marginBottom: '4px' }}>
                      🔎 الفحص الاستباقي: رقم PIN المرشح على الماكينة هو <code>{hqPreflight.candidatePin || 'تلقائي'}</code>
                    </div>
                    {hqPreflight.hrConflict && (
                      <div style={{ marginTop: '4px' }}>
                        ⛔ <strong>تعارض موظف حالي:</strong> الكود ({hqPreflight.hrConflict.pin}) محجوز للموظف <strong>{hqPreflight.hrConflict.employeeName}</strong>. يرجى تعديل كود أحد الموظفين أولاً.
                      </div>
                    )}
                    {hqPreflight.orphanConflict && (
                      <div style={{ marginTop: '6px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px' }}>
                        <span>⚠️ هذا الكود ({hqPreflight.orphanConflict.pin}) محجوز لسجل موظف قديم غير موجود في HR — سيتم تحريره تلقائياً عند الإرسال أو يمكنك تحريره الآن:</span>
                        <button
                          type="button"
                          onClick={handleCleanupOrphans}
                          style={{ padding: '4px 10px', borderRadius: '6px', background: '#d97706', color: '#fff', border: 'none', fontWeight: 800, cursor: 'pointer', fontSize: '0.78rem', fontFamily: 'Cairo' }}
                        >
                          🧹 تحرير الكود اليتيم الآن
                        </button>
                      </div>
                    )}
                    {hqPreflight.devicePinCollision && (
                      <div style={{ marginTop: '4px' }}>
                        ⚠️ يوجد مستخدم على الماكينة بنفس الـ PIN ({hqPreflight.devicePinCollision.device_user_pin}) باسم <strong>{hqPreflight.devicePinCollision.display_name}</strong> غير مربوط بهذا الموظف.
                      </div>
                    )}
                    {hqPreflight.similarUnlinkedOnDevice?.length > 0 && (
                      <div style={{ marginTop: '6px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px' }}>
                        <span>
                          💡 تنبيه: يوجد على الماكينة مستخدم غير مقترن باسم مشابه (<strong>{hqPreflight.similarUnlinkedOnDevice[0].display_name}</strong> - PIN: {hqPreflight.similarUnlinkedOnDevice[0].device_user_pin}).
                        </span>
                        <button
                          type="button"
                          onClick={() => handleBindDeviceUser(hqDevSerial, hqPreflight.similarUnlinkedOnDevice[0].device_user_pin, hqEmpId, true)}
                          style={{ padding: '4px 10px', borderRadius: '6px', background: '#0284c7', color: '#fff', border: 'none', fontWeight: 800, cursor: 'pointer', fontSize: '0.78rem', fontFamily: 'Cairo' }}
                        >
                          🔗 ربط ودمج مع الموظف
                        </button>
                      </div>
                    )}
                  </div>
                )}

                <button
                  type="button"
                  disabled={isHqSubmitting || !hqEmpId || !hqDevSerial}
                  onClick={handleHqEnroll}
                  style={{
                    padding: '12px',
                    borderRadius: '10px',
                    background: (!hqEmpId || !hqDevSerial)
                      ? '#94a3b8'
                      : 'linear-gradient(135deg, #4f46e5 0%, #3b82f6 100%)',
                    color: '#ffffff',
                    border: 'none',
                    fontWeight: 800,
                    fontSize: '0.95rem',
                    cursor: (isHqSubmitting || !hqEmpId || !hqDevSerial) ? 'not-allowed' : 'pointer',
                    fontFamily: 'Cairo',
                    boxShadow: '0 4px 14px rgba(79, 70, 229, 0.3)',
                    marginTop: '6px'
                  }}
                >
                  {isHqSubmitting ? '⏳ جاري الإرسال للماكينة...' : '⚡ إرسال الموظف للماكينة للتسجيل الآن'}
                </button>

                {hqEnrollStatus && (
                  <div
                    style={{
                      marginTop: '10px',
                      padding: '12px 14px',
                      borderRadius: '10px',
                      fontSize: '0.84rem',
                      lineHeight: 1.6,
                      fontWeight: 600,
                      border: hqEnrollStatus.stage === 'failed'
                        ? '1px solid #fecaca'
                        : hqEnrollStatus.stage === 'vaulted' || hqEnrollStatus.stage === 'success'
                          ? '1px solid #bbf7d0'
                          : '1px solid #bfdbfe',
                      background: hqEnrollStatus.stage === 'failed'
                        ? '#fef2f2'
                        : hqEnrollStatus.stage === 'vaulted' || hqEnrollStatus.stage === 'success'
                          ? '#f0fdf4'
                          : '#eff6ff',
                      color: hqEnrollStatus.stage === 'failed'
                        ? '#991b1b'
                        : hqEnrollStatus.stage === 'vaulted' || hqEnrollStatus.stage === 'success'
                          ? '#166534'
                          : '#1e40af'
                    }}
                  >
                    <div>{hqEnrollStatus.message}</div>
                    {hqEnrollStatus.pin && (
                      <div style={{ marginTop: '4px', fontSize: '0.78rem', opacity: 0.9 }}>
                        PIN المعتمد: <strong>{hqEnrollStatus.pin}</strong> | الماكينة: <strong>{hqEnrollStatus.deviceSerial}</strong>
                        {hqEnrollStatus.shouldAutoPurge === false && ' | 🛡️ وضع ماكينة فرع (يتم الاحتفاظ بالبصمة على الجهاز بعد التسجيل)'}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>


          </div>

          {/* قائمة القوالب البيومترية المحفوظة في السحابة حالياً */}
          <div style={{ marginTop: '24px', background: '#ffffff', borderRadius: '14px', border: '1px solid #e2e8f0', padding: '18px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px', flexWrap: 'wrap', gap: '10px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <span style={{ fontSize: '20px' }}>🧬</span>
                <strong style={{ fontSize: '0.95rem', color: '#0f172a' }}>
                  خزنة القوالب البيومترية السحابية المتاحة للتعميم ({templates.length} قالب — 👆 {templates.filter(t => t.template_type !== 'FACE').length} إصبع | 👤 {templates.filter(t => t.template_type === 'FACE').length} وجه)
                </strong>
              </div>
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
                {selectedVaultIds.length > 0 && (
                  <button
                    type="button"
                    onClick={handleBulkDeleteVaultTemplates}
                    style={{
                      background: '#fef2f2',
                      border: '1px solid #fecaca',
                      color: '#dc2626',
                      fontSize: '0.8rem',
                      cursor: 'pointer',
                      fontWeight: 800,
                      padding: '6px 12px',
                      borderRadius: '8px',
                      fontFamily: 'Cairo'
                    }}
                  >
                    🗑️ حذف المحدد ({selectedVaultIds.length})
                  </button>
                )}
                <button
                  type="button"
                  disabled={isSyncingVault}
                  onClick={handleSyncVault}
                  style={{
                    background: '#f0f9ff',
                    border: '1px solid #bae6fd',
                    color: '#0284c7',
                    fontSize: '0.82rem',
                    cursor: isSyncingVault ? 'not-allowed' : 'pointer',
                    fontWeight: 800,
                    padding: '6px 14px',
                    borderRadius: '8px',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '6px',
                    fontFamily: 'Cairo'
                  }}
                >
                  <span>{isSyncingVault ? '⏳' : '🔄'}</span>
                  {isSyncingVault ? 'جاري سحب قوالب الإصبع والوجه...' : 'سحب وتحديث الخزنة (إصبع + وجه)'}
                </button>
              </div>
            </div>

            {templates.length > 0 && (
              <div style={{ display: 'flex', gap: '10px', marginBottom: '12px', flexWrap: 'wrap', alignItems: 'center' }}>
                <input
                  type="text"
                  value={vaultSearch}
                  onChange={(e) => setVaultSearch(e.target.value)}
                  placeholder="🔍 بحث في الخزنة بالاسم أو PIN..."
                  style={{ flex: '1 1 220px', padding: '7px 12px', borderRadius: '8px', border: '1px solid #cbd5e1', fontSize: '0.84rem', fontFamily: 'Cairo' }}
                />
                <select
                  value={vaultFilterType}
                  onChange={(e) => setVaultFilterType(e.target.value)}
                  style={{ padding: '7px 12px', borderRadius: '8px', border: '1px solid #cbd5e1', fontSize: '0.84rem', fontFamily: 'Cairo', fontWeight: 700, background: '#f8fafc' }}
                >
                  <option value="ALL">🧬 كل القوالب ({templates.length})</option>
                  <option value="FINGERPRINT">👆 بصمات الأصابع ({templates.filter(t => t.template_type !== 'FACE').length})</option>
                  <option value="FACE">👤 بصمات الوجه ({templates.filter(t => t.template_type === 'FACE').length})</option>
                </select>
              </div>
            )}

            {templates.length === 0 ? (
              <div style={{ textAlign: 'center', padding: '30px', color: '#94a3b8', fontSize: '0.9rem' }}>
                لا توجد قوالب بصمات ملتقطة في الخزنة السحابية بعد. عند تسجيل أي موظف على الماكينة أو الضغط على "سحب وتحديث الخزنة (إصبع + وجه)"، ستظهر هنا فوراً.
              </div>
            ) : (() => {
              const filteredVault = templates.filter(tpl => {
                if (vaultFilterType !== 'ALL' && tpl.template_type !== vaultFilterType) return false;
                if (vaultSearch.trim()) {
                  const q = vaultSearch.trim().toLowerCase();
                  const emp = employees.find(e => String(e.id) === String(tpl.employee_id) || String(e.code) === String(tpl.device_user_pin));
                  const name = (emp?.name || tpl.employee_name || '').toLowerCase();
                  const pin = String(tpl.device_user_pin || '').toLowerCase();
                  if (!name.includes(q) && !pin.includes(q)) return false;
                }
                return true;
              });
              return (
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', fontSize: '0.85rem', borderCollapse: 'collapse' }}>
                  <thead>
                    <tr style={{ background: '#f8fafc', color: '#475569', textAlign: 'right', borderBottom: '2px solid #e2e8f0' }}>
                      <th style={{ padding: '10px 8px', width: '32px', textAlign: 'center' }}>
                        <input
                          type="checkbox"
                          checked={filteredVault.length > 0 && filteredVault.every(t => selectedVaultIds.includes(t.id))}
                          onChange={(e) => {
                            if (e.target.checked) setSelectedVaultIds(filteredVault.map(t => t.id));
                            else setSelectedVaultIds([]);
                          }}
                        />
                      </th>
                      <th style={{ padding: '10px 12px' }}>الموظف</th>
                      <th style={{ padding: '10px 12px' }}>رقم PIN</th>
                      <th style={{ padding: '10px 12px' }}>نوع القالب</th>
                      <th style={{ padding: '10px 12px' }}>ماكينة التسجيل المصدر</th>
                      <th style={{ padding: '10px 12px' }}>تاريخ الحفظ</th>
                      <th style={{ padding: '10px 12px', textAlign: 'center' }}>إجراءات التوزيع والتحكم</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredVault.map(tpl => {
                      const emp = employees.find(e => String(e.id) === String(tpl.employee_id) || String(e.code) === String(tpl.device_user_pin));
                      const empName = emp?.name || tpl.employee_name || 'موظف PIN: ' + tpl.device_user_pin;

                      return (
                        <tr key={tpl.id} style={{ borderBottom: '1px solid #f1f5f9' }}>
                          <td style={{ padding: '10px 8px', textAlign: 'center' }}>
                            <input
                              type="checkbox"
                              checked={selectedVaultIds.includes(tpl.id)}
                              onChange={(e) => {
                                if (e.target.checked) setSelectedVaultIds(prev => [...new Set([...prev, tpl.id])]);
                                else setSelectedVaultIds(prev => prev.filter(x => x !== tpl.id));
                              }}
                            />
                          </td>
                          <td style={{ padding: '10px 12px', fontWeight: 700, color: '#0f172a' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                              <span>{empName}</span>
                              <button
                                type="button"
                                onClick={() => handleOpenEditTemplateModal(tpl)}
                                style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: '0.85rem', color: '#64748b', padding: '2px 4px' }}
                                title="تعديل اسم الموظف أو ربطه بكود محدد"
                              >
                                ✏️
                              </button>
                            </div>
                          </td>
                          <td style={{ padding: '10px 12px', fontFamily: 'monospace', color: '#0284c7', fontWeight: 800 }}>{tpl.device_user_pin}</td>
                          <td style={{ padding: '10px 12px' }}>
                            <span style={{ padding: '3px 8px', borderRadius: '12px', background: tpl.template_type === 'FACE' ? '#faf5ff' : '#ecfdf5', color: tpl.template_type === 'FACE' ? '#7e22ce' : '#059669', fontWeight: 700, fontSize: '0.78rem' }}>
                              {tpl.template_type === 'FACE' ? '🟣 بصمة وجه' : `🟢 بصمة إصبع #${tpl.finger_id || 0}`}
                            </span>
                          </td>
                          <td style={{ padding: '10px 12px', color: '#64748b' }}>
                            {tpl.source_device_name || tpl.source_device_sn} ({tpl.source_branch_name || 'الإدارة'})
                          </td>
                          <td style={{ padding: '10px 12px', color: '#94a3b8' }}>
                            {new Date(tpl.updated_at).toLocaleString('ar-EG')}
                          </td>
                          <td style={{ padding: '10px 12px' }}>
                            <div style={{ display: 'flex', gap: '6px', justifyContent: 'center', flexWrap: 'wrap' }}>
                              <button
                                type="button"
                                onClick={() => handleOpenDispatchModal(tpl)}
                                style={{
                                  padding: '5px 10px',
                                  borderRadius: '6px',
                                  background: '#eff6ff',
                                  color: '#1d4ed8',
                                  border: '1px solid #bfdbfe',
                                  fontWeight: 700,
                                  fontSize: '0.78rem',
                                  cursor: 'pointer',
                                  fontFamily: 'Cairo',
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: '4px'
                                }}
                                title="إرسال البصمة إلى فرع أو ماكينة محددة"
                              >
                                🏢 إرسال لفرع
                              </button>
                              <button
                                type="button"
                                onClick={() => handleBroadcastTemplate(tpl)}
                                style={{
                                  padding: '5px 10px',
                                  borderRadius: '6px',
                                  background: '#f0fdf4',
                                  color: '#166534',
                                  border: '1px solid #bbf7d0',
                                  fontWeight: 700,
                                  fontSize: '0.78rem',
                                  cursor: 'pointer',
                                  fontFamily: 'Cairo',
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: '4px'
                                }}
                                title="تعميم البصمة فوراً على كافة ماكينات الفروع"
                              >
                                🌐 تعميم على الفروع
                              </button>
                              <button
                                type="button"
                                onClick={() => handleOpenEditTemplateModal(tpl)}
                                style={{
                                  padding: '5px 8px',
                                  borderRadius: '6px',
                                  background: '#f8fafc',
                                  color: '#475569',
                                  border: '1px solid #cbd5e1',
                                  fontWeight: 700,
                                  fontSize: '0.78rem',
                                  cursor: 'pointer',
                                  fontFamily: 'Cairo'
                                }}
                                title="تعديل التخصيص أو الاسم أو كود PIN"
                              >
                                ✏️ تعديل
                              </button>
                              <button
                                type="button"
                                onClick={() => handleOpenReEnrollModal(tpl)}
                                style={{
                                  padding: '5px 8px',
                                  borderRadius: '6px',
                                  background: '#fffbeb',
                                  color: '#b45309',
                                  border: '1px solid #fde68a',
                                  fontWeight: 700,
                                  fontSize: '0.78rem',
                                  cursor: 'pointer',
                                  fontFamily: 'Cairo'
                                }}
                                title="إعادة فتح حساس البصمة على الماكينة لإعادة التسجيل"
                              >
                                🔄 إعادة تسجيل
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeleteTemplate(tpl)}
                                style={{
                                  padding: '5px 8px',
                                  borderRadius: '6px',
                                  background: '#fef2f2',
                                  color: '#b91c1c',
                                  border: '1px solid #fecaca',
                                  fontWeight: 700,
                                  fontSize: '0.78rem',
                                  cursor: 'pointer',
                                  fontFamily: 'Cairo'
                                }}
                                title="حذف القالب من الخزنة السحابية"
                              >
                                🗑️
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              );
            })()}
          </div>
        </div>
      )}

      {/* ── ⏰ التبويب الجديد: منظومة إدارة وضبط وجدولة توقيت أجهزة البصمة ── */}
      {activeSubTab === 'deviceTime' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>

          {/* 1. البانر الرئيسي: ساعة مصر الرسمية، النمط النشط، وأزرار التحكم الجماعية */}
          <div style={{
            background: 'linear-gradient(135deg, #f0fdfa 0%, #e0f2fe 100%)',
            border: '1px solid #99f6e4',
            borderRadius: '16px',
            padding: '22px',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: '18px',
            boxShadow: '0 4px 15px rgba(13, 148, 136, 0.06)'
          }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                <span style={{ fontSize: '1.25rem', fontWeight: 900, color: '#0f766e', fontFamily: 'Cairo' }}>
                  ⏰ منظومة إدارة وتعديل وجدولة توقيت أجهزة البصمة (ZKTeco Clock Engine)
                </span>
                <span style={{
                  padding: '4px 12px',
                  borderRadius: '20px',
                  fontSize: '0.82rem',
                  fontWeight: 800,
                  background: timeStatus?.activeMode === 'winter' ? '#dbeafe' : '#fef3c7',
                  color: timeStatus?.activeMode === 'winter' ? '#1e40af' : '#92400e',
                  border: `1px solid ${timeStatus?.activeMode === 'winter' ? '#93c5fd' : '#fde68a'}`,
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px'
                }}>
                  {timeStatus?.activeMode === 'winter' ? '❄️ التوقيت الشتوي المعتمد (GMT+2)' : '☀️ التوقيت الصيفي المعتمد (GMT+3)'}
                </span>
              </div>
              <span style={{ fontSize: '0.84rem', color: '#475569' }}>
                تحكم كامل في التوقيت الصيفي والشتوي، المزامنة الذرية لكافة الفروع، وجدولة الأوامر المستقبلية مع إشعارات واتساب الفورية للإدارة
              </span>
            </div>

            {/* ساعة مصر الرقمية الحية (Live Cairo Digital Clock) */}
            <div style={{
              background: '#0f172a',
              border: '2px solid #14b8a6',
              borderRadius: '14px',
              padding: '12px 24px',
              textAlign: 'center',
              boxShadow: '0 6px 18px rgba(15, 23, 42, 0.25)',
              minWidth: '220px'
            }}>
              <div style={{
                fontFamily: 'monospace',
                fontSize: '1.85rem',
                fontWeight: 900,
                color: '#2dd4bf',
                letterSpacing: '2px',
                direction: 'ltr'
              }}>
                {new Date().toLocaleTimeString('en-GB', { timeZone: 'Africa/Cairo', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })}
              </div>
              <div style={{ fontSize: '0.72rem', color: '#94a3b8', fontWeight: 700, marginTop: '2px' }}>
                🕒 التوقيت الرسمي لمصر (Cairo Time)
              </div>
            </div>
          </div>

          {/* أزرار الإجراءات السريعة الشاملة (Master Batch Actions) */}
          <div style={{
            background: '#ffffff',
            border: '1px solid #e2e8f0',
            borderRadius: '14px',
            padding: '16px 20px',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: '12px',
            boxShadow: '0 2px 6px rgba(0,0,0,0.03)'
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span style={{ fontWeight: 800, color: '#0f172a', fontSize: '0.9rem' }}>⚡ التحكم الجماعي الفوري (كافة الأجهزة):</span>
            </div>
            <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
              <button
                type="button"
                disabled={isApplyingTimeMode}
                onClick={() => handleApplyTimeMode('winter', 'ALL')}
                style={{
                  padding: '9px 18px',
                  borderRadius: '10px',
                  border: '1px solid #93c5fd',
                  background: 'linear-gradient(135deg, #eff6ff 0%, #dbeafe 100%)',
                  color: '#1d4ed8',
                  fontWeight: 800,
                  fontSize: '0.86rem',
                  cursor: isApplyingTimeMode ? 'not-allowed' : 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px',
                  boxShadow: '0 2px 6px rgba(29, 78, 216, 0.12)'
                }}
              >
                <span>❄️ تطبيق التوقيت الشتوي على الكل (GMT+2)</span>
              </button>

              <button
                type="button"
                disabled={isApplyingTimeMode}
                onClick={() => handleApplyTimeMode('summer', 'ALL')}
                style={{
                  padding: '9px 18px',
                  borderRadius: '10px',
                  border: '1px solid #fde68a',
                  background: 'linear-gradient(135deg, #fffbeb 0%, #fef3c7 100%)',
                  color: '#b45309',
                  fontWeight: 800,
                  fontSize: '0.86rem',
                  cursor: isApplyingTimeMode ? 'not-allowed' : 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px',
                  boxShadow: '0 2px 6px rgba(180, 83, 9, 0.12)'
                }}
              >
                <span>☀️ تطبيق التوقيت الصيفي على الكل (GMT+3)</span>
              </button>

              <button
                type="button"
                disabled={isSyncingAllTime}
                onClick={handleSyncAllTime}
                style={{
                  padding: '9px 18px',
                  borderRadius: '10px',
                  border: 'none',
                  background: 'linear-gradient(135deg, #0d9488 0%, #059669 100%)',
                  color: '#ffffff',
                  fontWeight: 800,
                  fontSize: '0.86rem',
                  cursor: isSyncingAllTime ? 'not-allowed' : 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px',
                  boxShadow: '0 2px 8px rgba(13, 148, 136, 0.25)'
                }}
              >
                <span>🔄 مزامنة ذرية لكافة الأجهزة (NTP)</span>
              </button>

              <button
                type="button"
                disabled={isLoadingTimeStatus}
                onClick={fetchTimeStatus}
                style={{
                  padding: '9px 14px',
                  borderRadius: '10px',
                  border: '1px solid #cbd5e1',
                  background: '#f8fafc',
                  color: '#475569',
                  fontWeight: 700,
                  fontSize: '0.86rem',
                  cursor: 'pointer'
                }}
                title="تحديث البيانات اللحظية"
              >
                <span>🔄 تحديث</span>
              </button>
            </div>
          </div>

          {/* 2. قسم الجدولة التلقائية + قسم إشعارات واتساب للإدارة (بطاقتان متجاورتان) */}
          <div style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(420px, 1fr))',
            gap: '18px'
          }}>

            {/* البطاقة الأولى: الجدولة التلقائية لتغيير الوقت وإرسال الأوامر */}
            <div style={{
              background: '#ffffff',
              border: '1px solid #e2e8f0',
              borderRadius: '14px',
              padding: '20px',
              display: 'flex',
              flexDirection: 'column',
              gap: '14px',
              boxShadow: '0 2px 8px rgba(0,0,0,0.03)'
            }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <span style={{ fontSize: '1.15rem' }}>🕒</span>
                  <span style={{ fontWeight: 800, color: '#0f172a', fontSize: '0.94rem' }}>
                    الجدولة التلقائية لتغيير التوقيت
                  </span>
                </div>
                {scheduledEnabled && !timeStatus?.config?.scheduled_executed && (
                  <span style={{
                    fontSize: '0.74rem',
                    fontWeight: 800,
                    padding: '3px 8px',
                    borderRadius: '6px',
                    background: '#fef3c7',
                    color: '#b45309',
                    border: '1px solid #fde68a'
                  }}>
                    ⏳ الجدولة نشطة
                  </span>
                )}
                {timeStatus?.config?.scheduled_last_run && !scheduledEnabled && (
                  <span style={{
                    fontSize: '0.74rem',
                    fontWeight: 800,
                    padding: '3px 8px',
                    borderRadius: '6px',
                    background: '#ecfdf5',
                    color: '#059669',
                    border: '1px solid #a7f3d0'
                  }}>
                    ✅ تم التنفيذ الأخير
                  </span>
                )}
              </div>

              <div style={{ fontSize: '0.78rem', color: '#64748b' }}>
                برمجة إرسال أوامر تغيير وقت الماكينات تلقائياً في تاريخ ووقت مستقبلي محدد دون الحاجة لتواجد المدير في منتصف الليل
              </div>

              <label style={{ display: 'flex', alignItems: 'center', gap: '10px', cursor: 'pointer', background: '#f8fafc', padding: '10px 14px', borderRadius: '10px', border: '1px solid #e2e8f0' }}>
                <input
                  type="checkbox"
                  checked={scheduledEnabled}
                  onChange={(e) => setScheduledEnabled(e.target.checked)}
                  style={{ width: '17px', height: '17px', accentColor: '#0d9488', cursor: 'pointer' }}
                />
                <span style={{ fontWeight: 700, fontSize: '0.86rem', color: '#1e293b' }}>
                  تفعيل الإرسال التلقائي في وقت وتاريخ محدد
                </span>
              </label>

              {scheduledEnabled && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', background: '#f8fafc', padding: '14px', borderRadius: '10px', border: '1px solid #e2e8f0' }}>
                  <div>
                    <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: 700, color: '#475569', marginBottom: '4px' }}>
                      📅 موعد وتاريخ الإرسال التلقائي:
                    </label>
                    <input
                      type="datetime-local"
                      value={scheduledDatetime}
                      onChange={(e) => setScheduledDatetime(e.target.value)}
                      style={{
                        width: '100%',
                        padding: '8px 12px',
                        borderRadius: '8px',
                        border: '1px solid #cbd5e1',
                        fontSize: '0.88rem',
                        fontFamily: 'Cairo',
                        background: '#ffffff'
                      }}
                    />
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                    <div>
                      <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: 700, color: '#475569', marginBottom: '4px' }}>
                        🌐 النمط المطلوب تطبيقه:
                      </label>
                      <select
                        value={scheduledMode}
                        onChange={(e) => setScheduledMode(e.target.value)}
                        style={{
                          width: '100%',
                          padding: '8px 10px',
                          borderRadius: '8px',
                          border: '1px solid #cbd5e1',
                          fontSize: '0.82rem',
                          fontFamily: 'Cairo',
                          background: '#ffffff'
                        }}
                      >
                        <option value="winter">❄️ التوقيت الشتوي (GMT+2)</option>
                        <option value="summer">☀️ التوقيت الصيفي (GMT+3)</option>
                      </select>
                    </div>

                    <div>
                      <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: 700, color: '#475569', marginBottom: '4px' }}>
                        📟 الأجهزة المستهدفة:
                      </label>
                      <select
                        value={scheduledDeviceSn}
                        onChange={(e) => setScheduledDeviceSn(e.target.value)}
                        style={{
                          width: '100%',
                          padding: '8px 10px',
                          borderRadius: '8px',
                          border: '1px solid #cbd5e1',
                          fontSize: '0.82rem',
                          fontFamily: 'Cairo',
                          background: '#ffffff'
                        }}
                      >
                        <option value="ALL">🌐 كافة أجهزة البصمة</option>
                        {devices.map(d => (
                          <option key={d.serial_number} value={d.serial_number}>
                            {d.device_name || d.serial_number}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                </div>
              )}

              <label style={{ display: 'flex', alignItems: 'center', gap: '10px', cursor: 'pointer', fontSize: '0.82rem', color: '#334155' }}>
                <input
                  type="checkbox"
                  checked={timeAutoEgyptDst}
                  onChange={(e) => setTimeAutoEgyptDst(e.target.checked)}
                  style={{ width: '16px', height: '16px', accentColor: '#0d9488', cursor: 'pointer' }}
                />
                <span style={{ fontWeight: 600 }}>
                  🇪🇬 التحول السنوي التلقائي لمواعيد التوقيت الصيفي والشتوي في مصر (Auto-Egypt DST Sentinel)
                </span>
              </label>

              <button
                type="button"
                disabled={isSavingTimeSettings}
                onClick={handleSaveTimeSettings}
                style={{
                  marginTop: 'auto',
                  padding: '10px 16px',
                  borderRadius: '10px',
                  border: 'none',
                  background: 'linear-gradient(135deg, #0f766e 0%, #0d9488 100%)',
                  color: '#ffffff',
                  fontWeight: 800,
                  fontSize: '0.88rem',
                  cursor: isSavingTimeSettings ? 'not-allowed' : 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '8px',
                  boxShadow: '0 2px 6px rgba(15, 118, 110, 0.2)'
                }}
              >
                <span>💾 {isSavingTimeSettings ? 'جاري الحفظ...' : 'حفظ إعدادات الجدولة والتوقيت التلقائي'}</span>
              </button>
            </div>

            {/* البطاقة الثانية: إشعارات واتساب للإدارة لتأكيد تحديث الساعة */}
            <div style={{
              background: '#ffffff',
              border: '1px solid #e2e8f0',
              borderRadius: '14px',
              padding: '20px',
              display: 'flex',
              flexDirection: 'column',
              gap: '14px',
              boxShadow: '0 2px 8px rgba(0,0,0,0.03)'
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <span style={{ fontSize: '1.15rem' }}>📱</span>
                <span style={{ fontWeight: 800, color: '#0f172a', fontSize: '0.94rem' }}>
                  إشعارات واتساب لتأكيد تحديث وقت الماكينات
                </span>
              </div>

              <div style={{ fontSize: '0.78rem', color: '#64748b' }}>
                إرسال رسالة واتساب فورية للإدارة فور استلام ماكينة البصمة للأمر وتطبيقه بنجاح على شاشتها (Return Code: 0)
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 700, color: '#334155', marginBottom: '6px' }}>
                  📱 رقم هاتف واتساب المعتمد للإدارة لاستقبال إشعارات التوقيت:
                </label>
                <div style={{ display: 'flex', gap: '8px' }}>
                  <input
                    type="tel"
                    placeholder="مثال: 01012345678 أو 201012345678"
                    value={timeWhatsAppPhone}
                    onChange={(e) => setTimeWhatsAppPhone(e.target.value)}
                    style={{
                      flex: 1,
                      padding: '10px 14px',
                      borderRadius: '10px',
                      border: '1px solid #cbd5e1',
                      fontSize: '0.9rem',
                      fontFamily: 'monospace',
                      direction: 'ltr',
                      textAlign: 'left'
                    }}
                  />
                  <button
                    type="button"
                    disabled={isTestingTimeWhatsApp || !timeWhatsAppPhone}
                    onClick={handleTestTimeWhatsApp}
                    style={{
                      padding: '10px 16px',
                      borderRadius: '10px',
                      border: '1px solid #22c55e',
                      background: '#f0fdf4',
                      color: '#15803d',
                      fontWeight: 800,
                      fontSize: '0.84rem',
                      cursor: (isTestingTimeWhatsApp || !timeWhatsAppPhone) ? 'not-allowed' : 'pointer',
                      display: 'flex',
                      alignItems: 'center',
                      gap: '6px',
                      whiteSpace: 'nowrap'
                    }}
                  >
                    <span>🧪 {isTestingTimeWhatsApp ? 'جاري الاختبار...' : 'اختبار الرقم'}</span>
                  </button>
                </div>
              </div>

              <label style={{ display: 'flex', alignItems: 'center', gap: '10px', cursor: 'pointer', background: '#f8fafc', padding: '10px 14px', borderRadius: '10px', border: '1px solid #e2e8f0' }}>
                <input
                  type="checkbox"
                  checked={timeWhatsAppNotify}
                  onChange={(e) => setTimeWhatsAppNotify(e.target.checked)}
                  style={{ width: '17px', height: '17px', accentColor: '#16a34a', cursor: 'pointer' }}
                />
                <span style={{ fontWeight: 700, fontSize: '0.84rem', color: '#1e293b' }}>
                  إرسال إشعار فوري عند اكتمال ضبط وقت أي ماكينة بنجاح
                </span>
              </label>

              <label style={{ display: 'flex', alignItems: 'center', gap: '10px', cursor: 'pointer', fontSize: '0.82rem', color: '#334155' }}>
                <input
                  type="checkbox"
                  checked={timeAutoDriftCorrection}
                  onChange={(e) => setTimeAutoDriftCorrection(e.target.checked)}
                  style={{ width: '16px', height: '16px', accentColor: '#0d9488', cursor: 'pointer' }}
                />
                <span style={{ fontWeight: 600 }}>
                  🛡️ التصحيح التلقائي الصامت للانزلاق الزمني إذا زاد الفارق عن دقيقتين (Auto-Heal Drift)
                </span>
              </label>

              <button
                type="button"
                disabled={isSavingTimeSettings}
                onClick={handleSaveTimeSettings}
                style={{
                  marginTop: 'auto',
                  padding: '10px 16px',
                  borderRadius: '10px',
                  border: 'none',
                  background: 'linear-gradient(135deg, #16a34a 0%, #15803d 100%)',
                  color: '#ffffff',
                  fontWeight: 800,
                  fontSize: '0.88rem',
                  cursor: isSavingTimeSettings ? 'not-allowed' : 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '8px',
                  boxShadow: '0 2px 6px rgba(22, 163, 74, 0.2)'
                }}
              >
                <span>💾 {isSavingTimeSettings ? 'جاري الحفظ...' : 'حفظ رقم الواتساب والإعدادات'}</span>
              </button>
            </div>
          </div>

          {/* 3. شبكة كروت ساعات أجهزة البصمة الحية بالفروع (Live Device Clocks) */}
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px', flexWrap: 'wrap', gap: '10px' }}>
              <span style={{ fontWeight: 800, color: '#0f172a', fontSize: '0.96rem' }}>
                📟 ساعات أجهزة البصمة الحية بالفروع وتدقيق الانزلاق الزمني (Live Hardware Clocks):
              </span>
              <span style={{ fontSize: '0.82rem', color: '#64748b' }}>
                يتم تحديث وعرض ما تظهره شاشات الماكينات بالثواني في هذا الجزء من الثانية
              </span>
            </div>

            {isLoadingTimeStatus && !timeStatus ? (
              <div style={{ textAlign: 'center', padding: '40px', color: '#64748b' }}>
                جاري استطلاع ساعات الأجهزة وتحليل الانزلاق الزمني...
              </div>
            ) : (
              <div style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(360px, 1fr))',
                gap: '18px'
              }}>
                {(timeStatus?.devices || devices).map((dev) => {
                  const isOnline = dev.status === 'ONLINE';
                  const syncBadge = dev.syncBadge || 'SYNCED';

                  return (
                    <div
                      key={dev.serialNumber || dev.serial_number}
                      style={{
                        background: '#ffffff',
                        border: '1px solid #e2e8f0',
                        borderRadius: '16px',
                        padding: '18px',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '14px',
                        boxShadow: '0 4px 12px rgba(0,0,0,0.03)',
                        position: 'relative'
                      }}
                    >
                      {/* رأس كارت الجهاز */}
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                        <div>
                          <div style={{ fontWeight: 800, fontSize: '0.96rem', color: '#0f172a' }}>
                            {dev.deviceName || dev.device_name || `جهاز ${dev.serialNumber || dev.serial_number}`}
                          </div>
                          <div style={{ fontSize: '0.78rem', color: '#64748b', marginTop: '2px', display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                            <span>🏢 {dev.branchName || dev.branch_name || 'فرع معتمد'}</span>
                            {(dev.company_name || dev.companyName) && (
                              <span style={{
                                padding: '1px 6px',
                                borderRadius: '6px',
                                background: '#eff6ff',
                                color: '#1d4ed8',
                                border: '1px solid #bfdbfe',
                                fontSize: '0.7rem',
                                fontWeight: 700
                              }}>
                                🏛️ {dev.company_name || dev.companyName}
                              </span>
                            )}
                          </div>
                        </div>

                        <span style={{
                          padding: '3px 9px',
                          borderRadius: '12px',
                          fontSize: '0.72rem',
                          fontWeight: 800,
                          background: isOnline ? '#dcfce7' : '#fee2e2',
                          color: isOnline ? '#15803d' : '#b91c1c'
                        }}>
                          {isOnline ? '🟢 متصل حياً' : '🔴 غير متصل'}
                        </span>
                      </div>

                      {/* شاشة الساعة الرقمية للماكينة (Live Machine Screen Simulation) */}
                      <div style={{
                        background: '#0f172a',
                        border: `2px solid ${syncBadge === 'SYNCED' ? '#10b981' : syncBadge === 'SUMMER_AHEAD' ? '#f59e0b' : '#38bdf8'}`,
                        borderRadius: '14px',
                        padding: '14px 16px',
                        textAlign: 'center',
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        justifyContent: 'center',
                        boxShadow: '0 4px 14px rgba(0,0,0,0.2)'
                      }}>
                        <div style={{ fontSize: '0.68rem', color: '#94a3b8', fontWeight: 700, marginBottom: '2px' }}>
                          📟 شاشة الماكينة الآن (Live Hardware Clock)
                        </div>
                        <div style={{
                          fontFamily: 'monospace',
                          fontSize: '1.95rem',
                          fontWeight: 900,
                          color: syncBadge === 'SYNCED' ? '#34d399' : syncBadge === 'SUMMER_AHEAD' ? '#fbbf24' : '#38bdf8',
                          letterSpacing: '2px',
                          direction: 'ltr'
                        }}>
                          {dev.simulatedCurrentTime || new Date().toLocaleTimeString('en-GB', { timeZone: 'Africa/Cairo', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })}
                        </div>
                        <div style={{ fontSize: '0.72rem', color: '#cbd5e1', fontWeight: 600, marginTop: '2px' }}>
                          📅 {dev.simulatedCurrentDate || new Date().toISOString().slice(0, 10)}
                        </div>
                      </div>

                      {/* شارة حالة الانزلاق والتطابق */}
                      <div style={{
                        padding: '8px 12px',
                        borderRadius: '10px',
                        fontSize: '0.78rem',
                        fontWeight: 700,
                        background: syncBadge === 'SYNCED' ? '#f0fdf4' : syncBadge === 'SUMMER_AHEAD' ? '#fffbeb' : '#f8fafc',
                        border: `1px solid ${syncBadge === 'SYNCED' ? '#bbf7d0' : syncBadge === 'SUMMER_AHEAD' ? '#fde68a' : '#e2e8f0'}`,
                        color: syncBadge === 'SYNCED' ? '#166534' : syncBadge === 'SUMMER_AHEAD' ? '#92400e' : '#334155',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center'
                      }}>
                        <span>{dev.syncBadgeLabel || 'متطابق بنسبة 100% ✅'}</span>
                        <span style={{ fontSize: '0.72rem', color: '#64748b', direction: 'ltr' }}>
                          SN: {dev.serialNumber || dev.serial_number}
                        </span>
                      </div>

                      {/* بيانات الاتصال وآخر الحركات */}
                      <div style={{ fontSize: '0.76rem', color: '#64748b', display: 'flex', flexDirection: 'column', gap: '3px', background: '#f8fafc', padding: '10px', borderRadius: '10px' }}>
                        <div>
                          📌 <strong>آخر بصمة مسجلة:</strong> {dev.lastPunch ? `${dev.lastPunch.employee || 'موظف'} (${dev.lastPunch.time})` : 'لا توجد حركات مؤخراً'}
                        </div>
                        <div>
                          📡 <strong>عنوان الـ IP:</strong> {dev.ipAddress || dev.ip_address || '127.0.0.1'} | <strong>البروتوكول:</strong> ADMS MB20
                        </div>
                      </div>

                      {/* أزرار الإجراءات السريعة للجهاز */}
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
                        <button
                          type="button"
                          onClick={() => handleApplyTimeMode('winter', dev.serialNumber || dev.serial_number)}
                          style={{
                            padding: '8px',
                            borderRadius: '8px',
                            border: '1px solid #93c5fd',
                            background: '#eff6ff',
                            color: '#1d4ed8',
                            fontSize: '0.8rem',
                            fontWeight: 700,
                            cursor: 'pointer',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            gap: '4px'
                          }}
                        >
                          <span>❄️ شتوي (-1h)</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => handleApplyTimeMode('summer', dev.serialNumber || dev.serial_number)}
                          style={{
                            padding: '8px',
                            borderRadius: '8px',
                            border: '1px solid #fde68a',
                            background: '#fffbeb',
                            color: '#b45309',
                            fontSize: '0.8rem',
                            fontWeight: 700,
                            cursor: 'pointer',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            gap: '4px'
                          }}
                        >
                          <span>☀️ صيفي (+1h)</span>
                        </button>
                      </div>

                      <button
                        type="button"
                        onClick={() => handleSyncTime(dev.serialNumber || dev.serial_number)}
                        style={{
                          padding: '9px',
                          borderRadius: '8px',
                          border: 'none',
                          background: 'linear-gradient(135deg, #0d9488 0%, #059669 100%)',
                          color: '#ffffff',
                          fontSize: '0.84rem',
                          fontWeight: 800,
                          cursor: 'pointer',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: '6px',
                          boxShadow: '0 2px 6px rgba(13, 148, 136, 0.2)'
                        }}
                      >
                        <span>⚡ مزامنة فورية مع توقيت مصر</span>
                      </button>

                      {/* نموذج ضبط وقت وتاريخ مخصص لهذا الجهاز */}
                      <div style={{
                        background: '#f8fafc',
                        border: '1px solid #e2e8f0',
                        borderRadius: '10px',
                        padding: '10px',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '6px',
                        marginTop: 'auto'
                      }}>
                        <span style={{ fontSize: '0.74rem', fontWeight: 700, color: '#475569' }}>
                          ⚙️ ضبط وقت وتاريخ مخصص لهذا الجهاز:
                        </span>
                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px' }}>
                          <input
                            type="date"
                            value={customDeviceTimes[dev.serialNumber || dev.serial_number]?.date || ''}
                            onChange={(e) => {
                              const sn = dev.serialNumber || dev.serial_number;
                              setCustomDeviceTimes(prev => ({
                                ...prev,
                                [sn]: { ...(prev[sn] || {}), date: e.target.value }
                              }));
                            }}
                            style={{
                              padding: '5px 8px',
                              borderRadius: '6px',
                              border: '1px solid #cbd5e1',
                              fontSize: '0.76rem',
                              fontFamily: 'Cairo'
                            }}
                          />
                          <input
                            type="time"
                            step="1"
                            value={customDeviceTimes[dev.serialNumber || dev.serial_number]?.time || ''}
                            onChange={(e) => {
                              const sn = dev.serialNumber || dev.serial_number;
                              setCustomDeviceTimes(prev => ({
                                ...prev,
                                [sn]: { ...(prev[sn] || {}), time: e.target.value }
                              }));
                            }}
                            style={{
                              padding: '5px 8px',
                              borderRadius: '6px',
                              border: '1px solid #cbd5e1',
                              fontSize: '0.76rem',
                              fontFamily: 'Cairo'
                            }}
                          />
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            const sn = dev.serialNumber || dev.serial_number;
                            const dtObj = customDeviceTimes[sn];
                            if (!dtObj?.date || !dtObj?.time) {
                              showToast?.('يرجى تحديد التاريخ والوقت للجهاز');
                              return;
                            }
                            const fullTime = dtObj.time.length === 5 ? `${dtObj.time}:00` : dtObj.time;
                            handleSetCustomTime(sn, `${dtObj.date} ${fullTime}`);
                          }}
                          style={{
                            padding: '6px 10px',
                            borderRadius: '6px',
                            border: '1px solid #cbd5e1',
                            background: '#ffffff',
                            color: '#334155',
                            fontSize: '0.76rem',
                            fontWeight: 700,
                            cursor: 'pointer'
                          }}
                        >
                          🚀 إرسال التوقيت المخصص للجهاز
                        </button>
                      </div>

                    </div>
                  );
                })}
              </div>
            )}
          </div>

        </div>
      )}

      {/* ── التبويب: استعراض وإدارة مستخدمي الجهاز من الذاكرة ── */}
      {activeSubTab === 'deviceUsers' && (
        <div>
          <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '14px', padding: '16px', marginBottom: '18px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
              <span style={{ fontWeight: 800, color: '#0f172a', fontSize: '0.92rem' }}>📟 اختر الماكينة لمعاينة المسجلين بذاكرتها:</span>
              <select
                value={selectedDeviceSnForUsers}
                onChange={(e) => setSelectedDeviceSnForUsers(e.target.value)}
                style={{
                  padding: '9px 14px',
                  borderRadius: '10px',
                  border: '1px solid #cbd5e1',
                  fontSize: '0.9rem',
                  fontFamily: 'Cairo',
                  fontWeight: 700,
                  background: '#ffffff'
                }}
              >
                {devices.map(d => (
                  <option key={d.serial_number} value={d.serial_number}>
                    {d.device_name || 'جهاز بصمة'} ({d.branch_name || 'بدون فرع'}) [{d.serial_number}]
                  </option>
                ))}
              </select>
            </div>

            <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
              <button
                type="button"
                onClick={handleOpenUsbConfig}
                style={{
                  padding: '9px 16px',
                  borderRadius: '10px',
                  background: 'linear-gradient(135deg, #4f46e5 0%, #3b82f6 100%)',
                  color: '#ffffff',
                  border: 'none',
                  fontWeight: 800,
                  fontSize: '0.85rem',
                  cursor: 'pointer',
                  fontFamily: 'Cairo',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px',
                  boxShadow: '0 2px 8px rgba(79, 70, 229, 0.25)'
                }}
              >
                <span>💾</span> ضبط الفلاشة (USB Config)
              </button>

              <button
                type="button"
                disabled={isLoadingDeviceUsers || !selectedDeviceSnForUsers}
                onClick={handleSyncDeviceUsers}
                style={{
                  padding: '9px 18px',
                  borderRadius: '10px',
                  background: 'linear-gradient(135deg, #0284c7 0%, #0369a1 100%)',
                  color: '#ffffff',
                  border: 'none',
                  fontWeight: 800,
                  fontSize: '0.85rem',
                  cursor: isLoadingDeviceUsers ? 'not-allowed' : 'pointer',
                  fontFamily: 'Cairo',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px'
                }}
              >
                <span>🔄</span> {isLoadingDeviceUsers ? 'جاري الفحص...' : 'فحص ذاكرة الماكينة ومزامنة المستخدمين'}
              </button>
            </div>
          </div>

          <div style={{ background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: '12px', padding: '12px 16px', marginBottom: '16px', color: '#166534', fontSize: '0.88rem' }}>
            💡 <strong>تحكم كامل عن بُعد:</strong> يتم هنا عرض الموظفين المسجلين على ماكينة البصمة الفعلية. يمكنك تعديل الاسم، الصلاحيات (مستخدم عادي / مدير فرع / سوبر أدمن)، أو إيقاف بصمة الموظف فورياً مع الاحتفاظ بها في السحابة، أو مسحها نهائياً.
          </div>

          <div style={{ overflowX: 'auto', background: '#ffffff', borderRadius: '12px', border: '1px solid #e2e8f0' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.88rem' }}>
              <thead>
                <tr style={{ background: '#f8fafc', borderBottom: '2px solid #e2e8f0', color: '#475569', textAlign: 'right' }}>
                  <th style={{ padding: '12px' }}>PIN على الماكينة</th>
                  <th style={{ padding: '12px' }}>الاسم على شاشة الماكينة</th>
                  <th style={{ padding: '12px' }}>الموظف المربوط بالنظام</th>
                  <th style={{ padding: '12px' }}>مستوى الصلاحية</th>
                  <th style={{ padding: '12px' }}>نمط التحقق</th>
                  <th style={{ padding: '12px' }}>حالة البصمة</th>
                  <th style={{ padding: '12px', textAlign: 'center' }}>إجراءات التحكم</th>
                </tr>
              </thead>
              <tbody>
                {deviceUsers.length === 0 ? (
                  <tr>
                    <td colSpan={7} style={{ textAlign: 'center', padding: '36px', color: '#94a3b8' }}>
                      {isLoadingDeviceUsers
                        ? '⏳ جاري قراءة ذاكرة الماكينة...'
                        : 'لم يتم العثور على مستخدمين مسجلين لهذه الماكينة بعد. اضغط "فحص ذاكرة الماكينة ومزامنة المستخدمين" لقراءتها أو قم بترحيل الموظفين إليها.'}
                    </td>
                  </tr>
                ) : (
                  deviceUsers.map(u => {
                    const emp = employees.find(e => String(e.id) === String(u.employee_id));
                    const isNormalUser = Number(u.privilege) === 0;
                    const isManager = Number(u.privilege) === 6;
                    const isSuperAdmin = Number(u.privilege) === 14;

                    return (
                      <tr key={u.id || u.device_user_pin} style={{ borderBottom: '1px solid #f1f5f9' }}>
                        <td style={{ padding: '12px', fontFamily: 'monospace', fontWeight: 800, color: '#0284c7' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                            <span>{u.device_user_pin}</span>
                            {u.sync_status === 'DELETING' && (
                              <span
                                title="بانتظار تأكيد الماكينة لحذف المستخدم"
                                style={{
                                  fontSize: '0.68rem',
                                  padding: '2px 6px',
                                  borderRadius: '8px',
                                  background: '#fee2e2',
                                  color: '#b91c1c',
                                  border: '1px solid #fecaca',
                                  fontWeight: 800
                                }}
                              >
                                🗑️ بانتظار تأكيد الحذف
                              </span>
                            )}
                            {(u.sync_status === 'MIGRATED' || u.sync_status === 'QUEUED') && (
                              <span
                                title="جاري ترحيل وتأكيد الـ PIN مع الماكينة"
                                style={{
                                  fontSize: '0.68rem',
                                  padding: '2px 6px',
                                  borderRadius: '8px',
                                  background: '#fef3c7',
                                  color: '#b45309',
                                  border: '1px solid #fde68a',
                                  fontWeight: 700
                                }}
                              >
                                ⏳ جاري المزامنة
                              </span>
                            )}
                          </div>
                        </td>
                        <td style={{ padding: '12px', fontWeight: 800, color: '#0f172a' }}>
                          <div>{u.display_name || '—'}</div>
                          <div style={{ display: 'flex', gap: '4px', marginTop: '4px', flexWrap: 'wrap' }}>
                            {(Number(u.fpCount || u.fp_count) > 0) && (
                              <span style={{ fontSize: '0.7rem', padding: '1px 6px', borderRadius: '6px', background: '#ecfdf5', color: '#059669', border: '1px solid #a7f3d0', fontWeight: 700 }}>
                                👆 {u.fpCount || u.fp_count} إصبع
                              </span>
                            )}
                            {(Number(u.faceCount || u.face_count) > 0) && (
                              <span style={{ fontSize: '0.7rem', padding: '1px 6px', borderRadius: '6px', background: '#faf5ff', color: '#7e22ce', border: '1px solid #e9d5ff', fontWeight: 700 }}>
                                👤 {u.faceCount || u.face_count} وجه
                              </span>
                            )}
                          </div>
                        </td>
                        <td style={{ padding: '12px', color: '#334155' }}>
                          {emp ? (
                            <span style={{ fontWeight: 700, color: '#059669' }}>
                              ✅ {emp.name} ({emp.code || emp.id})
                            </span>
                          ) : (
                            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                              <span style={{ color: '#94a3b8' }}>غير مقترن بملف HR</span>
                              <button
                                type="button"
                                onClick={() => {
                                  setBindModalUser(u);
                                  setBindTargetEmpId('');
                                  setBindMigrateCode(true);
                                }}
                                style={{
                                  padding: '2px 8px',
                                  borderRadius: '6px',
                                  background: '#eff6ff',
                                  border: '1px solid #bfdbfe',
                                  color: '#1d4ed8',
                                  fontSize: '0.72rem',
                                  fontWeight: 800,
                                  cursor: 'pointer',
                                  fontFamily: 'Cairo'
                                }}
                              >
                                🔗 ربط بـ HR
                              </button>
                            </div>
                          )}
                        </td>
                        <td style={{ padding: '12px' }}>
                          <span
                            style={{
                              padding: '3px 10px',
                              borderRadius: '20px',
                              fontSize: '0.78rem',
                              fontWeight: 800,
                              background: isSuperAdmin ? '#fef2f2' : isManager ? '#fffbeb' : '#f0fdf4',
                              color: isSuperAdmin ? '#dc2626' : isManager ? '#d97706' : '#166534',
                              border: `1px solid ${isSuperAdmin ? '#fecaca' : isManager ? '#fde68a' : '#bbf7d0'}`
                            }}
                          >
                            {isSuperAdmin ? '🛡️ سوبر أدمن (14)' : isManager ? '👔 مدير فرع (6)' : '👤 مستخدم عادي (0)'}
                          </span>
                        </td>
                        <td style={{ padding: '12px', fontSize: '0.82rem', color: '#64748b' }}>
                          {Number(u.verify_mode) === 1 ? '👆 بصمة فقط' :
                            Number(u.verify_mode) === 2 ? '🔢 PIN فقط' :
                              Number(u.verify_mode) === 3 ? '🔑 كلمة مرور فقط' :
                                Number(u.verify_mode) === 4 ? '👆+🔑 بصمة + كلمة مرور' :
                                  Number(u.verify_mode) === 5 ? '👤 وجه فقط' : '⚡ افتراضي / أي وسيلة'}
                        </td>
                        <td style={{ padding: '12px' }}>
                          <span
                            style={{
                              padding: '3px 10px',
                              borderRadius: '20px',
                              fontSize: '0.78rem',
                              fontWeight: 800,
                              background: u.is_active !== false ? '#ecfdf5' : '#f1f5f9',
                              color: u.is_active !== false ? '#059669' : '#64748b',
                              border: `1px solid ${u.is_active !== false ? '#a7f3d0' : '#cbd5e1'}`
                            }}
                          >
                            {u.is_active !== false ? '🟢 نشطة ومفعلة' : '⏸️ موقوفة مؤقتاً'}
                          </span>
                        </td>
                        <td style={{ padding: '12px', textAlign: 'center' }}>
                          <div style={{ display: 'flex', gap: '6px', justifyContent: 'center' }}>
                            <button
                              type="button"
                              onClick={() => setEditingDeviceUser({
                                pin: u.device_user_pin,
                                originalPin: u.device_user_pin,
                                name: u.display_name,
                                privilege: Number(u.privilege) || 0,
                                verifyMode: Number(u.verify_mode) || 0,
                                password: u.device_password || '',
                                cardNumber: u.card_number || '',
                                employeeId: u.employee_id || u.profile_emp_id || '',
                                replicateAllDevices: true
                              })}
                              title="تعديل بيانات وصلاحيات المستخدم على الماكينة"
                              style={{
                                padding: '5px 10px',
                                borderRadius: '7px',
                                background: '#f8fafc',
                                border: '1px solid #cbd5e1',
                                color: '#334155',
                                cursor: 'pointer',
                                fontSize: '0.78rem',
                                fontWeight: 700,
                                fontFamily: 'Cairo'
                              }}
                            >
                              ✏️ تعديل
                            </button>

                            <button
                              type="button"
                              onClick={() => handleToggleDeviceUserActive(u.device_user_pin, u.is_active !== false)}
                              title={u.is_active !== false ? 'إيقاف بصمة الموظف على الماكينة' : 'إعادة تفعيل البصمة على الماكينة'}
                              style={{
                                padding: '5px 10px',
                                borderRadius: '7px',
                                background: u.is_active !== false ? '#fffbeb' : '#ecfdf5',
                                border: `1px solid ${u.is_active !== false ? '#fde68a' : '#a7f3d0'}`,
                                color: u.is_active !== false ? '#d97706' : '#059669',
                                cursor: 'pointer',
                                fontSize: '0.78rem',
                                fontWeight: 700,
                                fontFamily: 'Cairo'
                              }}
                            >
                              {u.is_active !== false ? '⏸️ إيقاف' : '▶️ تفعيل'}
                            </button>

                            <button
                              type="button"
                              onClick={() => handleDeleteDeviceUser(u.device_user_pin)}
                              title="مسح المستخدم وقوالبه من ذاكرة الماكينة"
                              style={{
                                padding: '5px 10px',
                                borderRadius: '7px',
                                background: '#fef2f2',
                                border: '1px solid #fecaca',
                                color: '#dc2626',
                                cursor: 'pointer',
                                fontSize: '0.78rem',
                                fontWeight: 700,
                                fontFamily: 'Cairo'
                              }}
                            >
                              🗑️ مسح
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ── التبويب: محرك تصدير إكسيل الاحترافي المانع للتكرار ── */}
      {activeSubTab === 'excelExport' && (
        <div style={{ maxWidth: '780px', margin: '0 auto' }}>
          <div style={{ background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '18px', padding: '24px', boxShadow: '0 4px 16px rgba(0,0,0,0.03)' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '16px', borderBottom: '1px solid #f1f5f9', paddingBottom: '12px' }}>
              <span style={{ fontSize: '26px' }}>📊</span>
              <div>
                <h4 style={{ margin: 0, color: '#0f172a', fontWeight: 800, fontSize: '1.15rem' }}>
                  تصدير كشف البصمات وساعات العمل والوقت الإضافي (Excel)
                </h4>
                <p style={{ margin: '3px 0 0', fontSize: '0.84rem', color: '#64748b' }}>
                  توليد شيت إكسيل بمعادلات حية لحساب ساعات العمل والإضافي مع صفحة مستقلة لكل موظف
                </p>
              </div>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '14px' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 700, color: '#475569', marginBottom: '6px' }}>
                    تحديد جهاز البصمة (Device Filter):
                  </label>
                  <select
                    value={excelDeviceSn}
                    onChange={(e) => {
                      const sn = e.target.value;
                      setExcelDeviceSn(sn);
                      if (sn !== 'ALL') {
                        const dev = devices.find(d => d.serial_number === sn);
                        const bId = dev?.branch_id || branches.find(b => b.name === dev?.branch_name)?.id || 'ALL';
                        setExcelBranchId(String(bId));
                      }
                      setExcelEmpId('ALL');
                    }}
                    style={{ width: '100%', padding: '10px 12px', borderRadius: '10px', border: '1px solid #cbd5e1', fontSize: '0.9rem', fontFamily: 'Cairo', fontWeight: 700, background: '#ffffff' }}
                  >
                    <option value="ALL">📟 كافة أجهزة البصمة بالسحابة</option>
                    {devices.map(d => (
                      <option key={d.serial_number} value={d.serial_number}>
                        {d.device_name || 'MB20'} ({d.branch_name || 'بدون فرع'}) [{d.serial_number}]
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 700, color: '#475569', marginBottom: '6px' }}>
                    تحديد الموظف داخل الماكينة / الفرع:
                  </label>
                  <select
                    value={excelEmpId}
                    onChange={(e) => setExcelEmpId(e.target.value)}
                    style={{ width: '100%', padding: '10px 12px', borderRadius: '10px', border: '1px solid #cbd5e1', fontSize: '0.9rem', fontFamily: 'Cairo', fontWeight: 700, background: '#ffffff' }}
                  >
                    {filteredExcelEmployees.length === 0 ? (
                      <option value="ALL">⚠️ لا يوجد موظفين مسجلين بهذه الماكينة</option>
                    ) : (
                      <option value="ALL">
                        {excelDeviceSn !== 'ALL'
                          ? `👥 كافة موظفي هذه الماكينة (${filteredExcelEmployees.length} موظف)`
                          : '👥 كافة موظفي وكوادر المؤسسة'}
                      </option>
                    )}
                    {filteredExcelEmployees.map(emp => (
                      <option key={emp.id} value={emp.id}>{emp.name} ({emp.code || emp.id})</option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
                  <label style={{ fontSize: '0.85rem', fontWeight: 700, color: '#475569' }}>
                    الفرع المرتبط بالماكينة:
                  </label>
                  {excelDeviceSn !== 'ALL' && (
                    <span style={{ fontSize: '0.78rem', color: '#0284c7', fontWeight: 800, background: '#f0f9ff', padding: '2px 8px', borderRadius: '6px', border: '1px solid #bae6fd' }}>
                      🔒 تم التحديد التلقائي وقفل الفرع للمحافظة على دقة الكشف
                    </span>
                  )}
                </div>
                <select
                  value={excelBranchId}
                  onChange={(e) => setExcelBranchId(e.target.value)}
                  disabled={excelDeviceSn !== 'ALL'}
                  style={{
                    width: '100%',
                    padding: '10px 12px',
                    borderRadius: '10px',
                    border: '1px solid #cbd5e1',
                    fontSize: '0.9rem',
                    fontFamily: 'Cairo',
                    fontWeight: 700,
                    background: excelDeviceSn !== 'ALL' ? '#f8fafc' : '#ffffff',
                    color: excelDeviceSn !== 'ALL' ? '#64748b' : '#0f172a',
                    cursor: excelDeviceSn !== 'ALL' ? 'not-allowed' : 'default'
                  }}
                >
                  <option value="ALL">🏥 كافة الفروع</option>
                  {branches.map(b => (
                    <option key={b.id} value={b.id}>{b.name}</option>
                  ))}
                </select>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '14px' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 700, color: '#475569', marginBottom: '6px' }}>
                    من تاريخ:
                  </label>
                  <input
                    type="date"
                    value={excelDateFrom}
                    onChange={(e) => setExcelDateFrom(e.target.value)}
                    style={{ width: '100%', padding: '10px 12px', borderRadius: '10px', border: '1px solid #cbd5e1', fontSize: '0.9rem', fontFamily: 'Cairo' }}
                  />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 700, color: '#475569', marginBottom: '6px' }}>
                    إلى تاريخ:
                  </label>
                  <input
                    type="date"
                    value={excelDateTo}
                    onChange={(e) => setExcelDateTo(e.target.value)}
                    style={{ width: '100%', padding: '10px 12px', borderRadius: '10px', border: '1px solid #cbd5e1', fontSize: '0.9rem', fontFamily: 'Cairo' }}
                  />
                </div>
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 700, color: '#475569', marginBottom: '6px' }}>
                  نوع الحركة:
                </label>
                <select
                  value={excelPunchType}
                  onChange={(e) => setExcelPunchType(e.target.value)}
                  style={{ width: '100%', padding: '10px 12px', borderRadius: '10px', border: '1px solid #cbd5e1', fontSize: '0.9rem', fontFamily: 'Cairo', background: '#ffffff' }}
                >
                  <option value="ALL">🔄 كل الحركات (حضور + انصراف)</option>
                  <option value="check_in">🟢 حركات الحضور فقط</option>
                  <option value="check_out">🚪 حركات الانصراف فقط</option>
                </select>
              </div>

              {/* خيارات فحص واستخراج ذاكرة جهاز البصمة حياً */}
              <div style={{ background: '#f0f9ff', border: '1px solid #bae6fd', borderRadius: '12px', padding: '14px' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontWeight: 800, color: '#0369a1', fontSize: '0.9rem', marginBottom: '6px' }}>
                  <input
                    type="checkbox"
                    checked={excelLiveMemoryScan}
                    onChange={(e) => setExcelLiveMemoryScan(e.target.checked)}
                  />
                  <span>📡 فحص واستخراج ذاكرة ماكينة البصمة حياً قبل التصدير (Live Memory Extraction)</span>
                </label>
                <div style={{ fontSize: '0.8rem', color: '#0284c7', lineHeight: '1.5' }}>
                  يقوم النظام بإرسال أمر بروتوكول <code style={{ background: '#e0f2fe', padding: '1px 5px', borderRadius: '4px', fontWeight: 700 }}>DATA QUERY ATTLOG</code> لماكينة البصمة لفحص سجلات الذاكرة الداخلية واستخراج أي حركات لم تُرفع بعد ومزامنتها لحظياً لضمان اكتمال السجلات بنسبة 100%.
                </div>
              </div>

              {/* خيارات منع التكرار الذكي */}
              <div style={{ background: '#ecfdf5', border: '1px solid #a7f3d0', borderRadius: '12px', padding: '14px' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontWeight: 800, color: '#065f46', fontSize: '0.9rem', marginBottom: '8px' }}>
                  <input
                    type="checkbox"
                    checked={excelDedupEnabled}
                    onChange={(e) => setExcelDedupEnabled(e.target.checked)}
                  />
                  <span>🛡️ تفعيل الخوارزمية الذكية لمنع تكرار البصمات (Deduplication)</span>
                </label>
                <div style={{ fontSize: '0.8rem', color: '#047857', marginBottom: '10px', lineHeight: '1.5' }}>
                  عند وضع الموظف إصبعه أكثر من مرة متتالية خلال فترة زمنية قصيرة، يتم احتساب البصمة الأولى فقط واستبعاد البصمات المكررة لضمان دقة ساعات العمل المحسوبة.
                </div>
                {excelDedupEnabled && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                    <span style={{ fontSize: '0.82rem', fontWeight: 700, color: '#065f46' }}>النافذة الزمنية المانعة للتكرار:</span>
                    <input
                      type="number"
                      min={1}
                      max={60}
                      value={excelDedupMinutes}
                      onChange={(e) => setExcelDedupMinutes(Number(e.target.value) || 5)}
                      style={{ width: '70px', padding: '6px 10px', borderRadius: '8px', border: '1px solid #6ee7b7', textAlign: 'center', fontWeight: 800, fontSize: '0.9rem' }}
                    />
                    <span style={{ fontSize: '0.82rem', color: '#065f46' }}>دقائق</span>
                  </div>
                )}
              </div>

              {/* خيارات الأوراق المنفصلة والذكاء الاصطناعي لكشف الشذوذ */}
              <div style={{ background: '#fdf4ff', border: '1px solid #f0abfc', borderRadius: '12px', padding: '14px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontWeight: 800, color: '#86198f', fontSize: '0.9rem' }}>
                  <input
                    type="checkbox"
                    checked={excelPerEmployeeSheets}
                    onChange={(e) => setExcelPerEmployeeSheets(e.target.checked)}
                  />
                  <span>📑 توليد ورقة عمل مستقلة لكل موظف مع معادلات الساعات والإضافي الحية</span>
                </label>

                <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontWeight: 800, color: '#9333ea', fontSize: '0.9rem' }}>
                  <input
                    type="checkbox"
                    checked={excelDetectAnomalies}
                    onChange={(e) => setExcelDetectAnomalies(e.target.checked)}
                  />
                  <span>🧬 كشف الحركات الشاذة والتنقل المستحيل بين الفروع (Impossible Travel Detection)</span>
                </label>
              </div>

              {/* شريط حالة التقدم اللحظي أثناء التصدير */}
              {isExportingExcel && excelExportStatusStep && (
                <div style={{ background: '#f0fdfa', border: '1px solid #5eead4', borderRadius: '12px', padding: '14px', display: 'flex', alignItems: 'center', gap: '12px', boxShadow: '0 2px 8px rgba(13, 148, 136, 0.1)' }}>
                  <span style={{ fontSize: '24px' }}>📡</span>
                  <div style={{ fontSize: '0.88rem', fontWeight: 800, color: '#0f766e', lineHeight: '1.5' }}>
                    {excelExportStatusStep}
                  </div>
                </div>
              )}

              <button
                type="button"
                disabled={isExportingExcel}
                onClick={handleExportExcel}
                style={{
                  width: '100%',
                  padding: '14px',
                  borderRadius: '12px',
                  background: isExportingExcel ? '#94a3b8' : 'linear-gradient(135deg, #0d9488 0%, #059669 100%)',
                  color: '#ffffff',
                  border: 'none',
                  fontWeight: 800,
                  fontSize: '1rem',
                  cursor: isExportingExcel ? 'not-allowed' : 'pointer',
                  fontFamily: 'Cairo',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '8px',
                  boxShadow: '0 4px 14px rgba(13, 148, 136, 0.3)',
                  marginTop: '8px'
                }}
              >
                <span>{isExportingExcel ? '⏳' : '📥'}</span> {isExportingExcel ? (excelExportStatusStep || 'جاري تجهيز الشيت المطور...') : 'فحص ذاكرة الماكينة وتصدير شيت إكسيل احترافي الآن'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── التبويب: أكواد الفروع المتعددة للموظف ── */}
      {activeSubTab === 'multiBranch' && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: '20px' }}>
          {/* نموذج ربط كود جديد لفرع محدد */}
          <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '16px', padding: '20px' }}>
            <h4 style={{ margin: '0 0 14px', color: '#0f172a', fontWeight: 800, fontSize: '1.02rem', display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span>🏢</span> تخصيص كود PIN مستقل لموظف يعمل في فرع محدد
            </h4>

            <p style={{ margin: '0 0 16px', fontSize: '0.85rem', color: '#64748b', lineHeight: '1.6' }}>
              إذا كان الموظف يعمل في أكثر من فرع (أو يغطي مناوبات)، يمكنك هنا تعيين رقم PIN خاص به على ماكينة ذلك الفرع بشكل منفصل، وترحيل بياناته وقوالبه إليها تلقائياً.
            </p>

            <form onSubmit={handleSaveBranchPin} style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
              <div>
                <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 700, color: '#475569', marginBottom: '6px' }}>
                  الموظف <span style={{ color: '#ef4444' }}>*</span>:
                </label>
                <select
                  required
                  value={newBranchPinEmpId}
                  onChange={(e) => setNewBranchPinEmpId(e.target.value)}
                  style={{ width: '100%', padding: '10px 12px', borderRadius: '10px', border: '1px solid #cbd5e1', fontSize: '0.9rem', fontFamily: 'Cairo', fontWeight: 700, background: '#ffffff' }}
                >
                  <option value="">-- اختر الموظف --</option>
                  {employees.map(emp => (
                    <option key={emp.id} value={emp.id}>{emp.name} ({emp.code || emp.id})</option>
                  ))}
                </select>
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 700, color: '#475569', marginBottom: '6px' }}>
                  الفرع المستهدف <span style={{ color: '#ef4444' }}>*</span>:
                </label>
                <select
                  required
                  value={newBranchPinBranchId}
                  onChange={(e) => setNewBranchPinBranchId(e.target.value)}
                  style={{ width: '100%', padding: '10px 12px', borderRadius: '10px', border: '1px solid #cbd5e1', fontSize: '0.9rem', fontFamily: 'Cairo', fontWeight: 700, background: '#ffffff' }}
                >
                  <option value="">-- اختر الفرع --</option>
                  {branches.map(b => (
                    <option key={b.id} value={b.id}>{b.name}</option>
                  ))}
                </select>
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 700, color: '#475569', marginBottom: '6px' }}>
                  رقم PIN على ماكينة هذا الفرع <span style={{ color: '#ef4444' }}>*</span>:
                </label>
                <input
                  type="text"
                  required
                  value={newBranchPinVal}
                  onChange={(e) => setNewBranchPinVal(e.target.value)}
                  placeholder="مثال: 205 أو 1022"
                  style={{ width: '100%', padding: '10px 12px', borderRadius: '10px', border: '1px solid #cbd5e1', fontSize: '0.95rem', fontFamily: 'monospace', fontWeight: 800 }}
                />
              </div>

              <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '0.85rem', color: '#334155', fontWeight: 700, userSelect: 'none' }}>
                <input
                  type="checkbox"
                  checked={newBranchPinAutoDispatch}
                  onChange={(e) => setNewBranchPinAutoDispatch(e.target.checked)}
                />
                <span>🚀 ترحيل فوري للموظف وقوالب بصمته لماكينة هذا الفرع فور الحفظ</span>
              </label>

              <button
                type="submit"
                disabled={isSavingBranchPin}
                style={{
                  width: '100%',
                  padding: '12px',
                  borderRadius: '10px',
                  background: 'linear-gradient(135deg, #7c3aed 0%, #6d28d9 100%)',
                  color: '#ffffff',
                  border: 'none',
                  fontWeight: 800,
                  fontSize: '0.9rem',
                  cursor: isSavingBranchPin ? 'not-allowed' : 'pointer',
                  fontFamily: 'Cairo',
                  boxShadow: '0 4px 12px rgba(124, 58, 237, 0.25)'
                }}
              >
                {isSavingBranchPin ? 'جاري الحفظ والترحيل...' : '💾 حفظ وتعيين كود الفرع'}
              </button>
            </form>
          </div>

          {/* قائمة الأكواد المسجلة */}
          <div style={{ background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '16px', padding: '20px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px' }}>
              <h4 style={{ margin: 0, color: '#0f172a', fontWeight: 800, fontSize: '1.02rem' }}>
                📋 جدول أكواد الفروع المتعددة ({branchPins.length})
              </h4>
              <button
                type="button"
                onClick={fetchBranchPins}
                style={{ padding: '6px 12px', borderRadius: '8px', background: '#f8fafc', border: '1px solid #cbd5e1', cursor: 'pointer', fontSize: '0.78rem', fontWeight: 700, fontFamily: 'Cairo' }}
              >
                🔄 تحديث
              </button>
            </div>

            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.88rem' }}>
                <thead>
                  <tr style={{ background: '#f8fafc', borderBottom: '2px solid #e2e8f0', color: '#475569', textAlign: 'right' }}>
                    <th style={{ padding: '10px' }}>الموظف</th>
                    <th style={{ padding: '10px' }}>الفرع</th>
                    <th style={{ padding: '10px' }}>رقم PIN</th>
                    <th style={{ padding: '10px', textAlign: 'center' }}>إجراء</th>
                  </tr>
                </thead>
                <tbody>
                  {branchPins.length === 0 ? (
                    <tr>
                      <td colSpan={4} style={{ textAlign: 'center', padding: '30px', color: '#94a3b8' }}>
                        لا توجد أكواد فروع متعددة مسجلة بعد. عند تعيين كود مستقل لأي موظف في فرع ثانٍ سيظهر هنا.
                      </td>
                    </tr>
                  ) : (
                    branchPins.map(bp => {
                      const emp = employees.find(e => String(e.id) === String(bp.employee_id));
                      const br = branches.find(b => String(b.id) === String(bp.branch_id));
                      return (
                        <tr key={bp.id} style={{ borderBottom: '1px solid #f1f5f9' }}>
                          <td style={{ padding: '10px', fontWeight: 700, color: '#0f172a' }}>
                            {emp?.name || bp.employee_id}
                          </td>
                          <td style={{ padding: '10px', color: '#0284c7', fontWeight: 700 }}>
                            {br?.name || bp.branch_id}
                          </td>
                          <td style={{ padding: '10px', fontFamily: 'monospace', fontWeight: 800, color: '#7c3aed' }}>
                            {bp.device_user_pin}
                          </td>
                          <td style={{ padding: '10px', textAlign: 'center' }}>
                            <button
                              type="button"
                              onClick={() => handleDeleteBranchPin(bp.id)}
                              style={{ padding: '4px 8px', borderRadius: '6px', background: '#fef2f2', border: '1px solid #fecaca', color: '#dc2626', cursor: 'pointer', fontSize: '0.75rem', fontWeight: 700, fontFamily: 'Cairo' }}
                            >
                              🗑️ حذف
                            </button>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ── التبويب: إشعارات واتساب للإدارة العليا وكشك البصمة ── */}
      {activeSubTab === 'whatsappAlerts' && (() => {
        const isSystemAlert = activeTemplateAction === 'device_offline' || activeTemplateAction === 'device_online' || activeTemplateAction === 'reconciliation_report';
        const templateKey = isSystemAlert ? activeTemplateAction : `${activeTemplateTarget}_${activeTemplateAction}`;
        const currentTemplateText = waConfig.templates?.[templateKey] !== undefined
          ? waConfig.templates[templateKey]
          : (DEFAULT_ATTENDANCE_TEMPLATES[templateKey] || '');

        const isBreakAction = activeTemplateAction === 'break_start' || activeTemplateAction === 'break_end';
        const sampleMethodDesc = isBreakAction
          ? 'كشك البصمة الإلكترونية الذكي 📱'
          : (activeTemplateTarget === 'employee' ? 'بصمة الإصبع الحيوية (MB20) 🧬' : 'بصمة الإصبع (MB20)');
        const sampleDeviceName = isBreakAction ? 'كشك البصمة - الفرع الرئيسي' : 'جهاز بصمة ZKTeco MB20 (فرع المدينة الجامعية)';

        const sampleVars = {
          employee_name: activeTemplateTarget === 'employee' ? 'د. سيف الدين' : 'د. أحمد خالد',
          branch_name: 'فرع المدينة الجامعية',
          time: '09:15 ص',
          date: new Date().toISOString().slice(0, 10),
          action: activeTemplateAction === 'check_in'
            ? 'تسجيل حضور'
            : (activeTemplateAction === 'check_out'
              ? 'تسجيل انصراف'
              : (activeTemplateAction === 'break_start' ? 'بدء استراحة' : 'إنهاء استراحة وعودة للعمل')),
          action_icon: activeTemplateAction === 'check_in'
            ? '🟢'
            : (activeTemplateAction === 'check_out'
              ? '🔴'
              : (activeTemplateAction === 'break_start' ? '☕' : '⚡')),
          verify_type: sampleMethodDesc,
          device_name: sampleDeviceName,
          device_serial: 'EUF7242701836',
          last_seen: 'اليوم 04:30 م',
          offline_duration: '15 دقيقة',
          client_ip: '192.168.1.150',
          time_sync_status: '✅ تم ضبط توقيت الماكينة تلقائياً بدقة',
          sync_time: '04:45 م',
          sync_date: new Date().toISOString().slice(0, 10),
          total_punches: '12 حركة',
          period_from: '09:00 ص',
          period_to: '04:30 م',
          check_in_count: '7 حضور',
          check_out_count: '5 انصراف',
          employees_summary: '• *د. أنس خالد*: حضور 09:00 ص | انصراف 02:00 م\n• *د. شيماء محمد*: حضور 09:15 ص | انصراف 04:30 م\n• *د. سيف الدين*: حضور 10:00 ص',
          company_name: state?.orgSettings?.orgName || state?.orgSettings?.companyName || 'مجموعة صيدليات المروة ود/ سيف',
          shift_hours: '8.5 ساعة',
          break_duration: '35 دقيقة'
        };

        let livePreviewText = currentTemplateText;
        for (const [k, v] of Object.entries(sampleVars)) {
          livePreviewText = livePreviewText.replace(new RegExp(`{${k}}`, 'g'), v);
        }

        const actionTabs = [
          { id: 'check_in', label: '🟢 بصمة الحضور', badge: 'MB20 + الكشك' },
          { id: 'check_out', label: '🔴 بصمة الانصراف', badge: 'MB20 + الكشك' },
          { id: 'break_start', label: '☕ بدء الاستراحة', badge: 'كشك البصمة فقط', isKioskOnly: true },
          { id: 'break_end', label: '⚡ إنهاء الاستراحة والعودة', badge: 'كشك البصمة فقط', isKioskOnly: true },
          { id: 'device_offline', label: '⚠️ انقطاع اتصال الجهاز', badge: 'نظام المراقبة Watchdog', isSystemAlert: true },
          { id: 'device_online', label: '🟢 عودة اتصال الجهاز', badge: 'استعادة الاتصال', isSystemAlert: true },
          { id: 'reconciliation_report', label: '📊 تقرير التسوية التلقائي', badge: 'استرداد الأوفلاين', isSystemAlert: true }
        ];

        return (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', gap: '22px' }}>
            {/* ── البطاقة 1: لوحة التحكم في مفاتيح الإشعارات والمصادر ── */}
            <div style={{ background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '18px', padding: '22px', boxShadow: '0 4px 16px rgba(0,0,0,0.03)' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '14px', flexWrap: 'wrap', gap: '8px' }}>
                <h4 style={{ margin: 0, color: '#0f172a', fontWeight: 800, fontSize: '1.05rem', display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <span>💬</span> منظومة إشعارات واتساب اللحظية للبصمة
                </h4>
                <span style={{ fontSize: '0.78rem', background: '#dcfce7', color: '#15803d', padding: '3px 9px', borderRadius: '20px', fontWeight: 800 }}>
                  🟢 خادم واتساب نشط (hr_main)
                </span>
              </div>

              <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '12px', padding: '12px 14px', marginBottom: '16px', fontSize: '0.84rem', color: '#475569', lineHeight: '1.6' }}>
                ✨ <strong>تنبيهات فورية متعددة القنوات:</strong> يتم إرسال الإشعارات لحظياً للإدارة العليا وهواتف الموظفين عند التبصيم مباشرة، مع مراقبة حية لحالة اتصال الأجهزة وتقارير تسوية تلقائية عند استرداد الاتصال.
              </div>

              {/* 1. المفتاح العام للنظام */}
              <div style={{
                background: waConfig.enabled ? 'linear-gradient(135deg, #f0fdf4 0%, #ecfdf5 100%)' : '#f8fafc',
                border: `1.5px solid ${waConfig.enabled ? '#86efac' : '#cbd5e1'}`,
                borderRadius: '14px',
                padding: '14px 16px',
                marginBottom: '16px',
                transition: 'all 0.2s'
              }}>
                <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                    <span style={{ fontSize: '1.3rem' }}>{waConfig.enabled ? '🔔' : '🔕'}</span>
                    <div>
                      <div style={{ fontSize: '0.95rem', fontWeight: 800, color: waConfig.enabled ? '#166534' : '#64748b' }}>
                        تفعيل نظام إشعارات واتساب اللحظية الشامل
                      </div>
                      <div style={{ fontSize: '0.78rem', color: '#64748b', marginTop: '2px' }}>
                        المفتاح الرئيسي لتشغيل إرسال رسائل الواتساب عند أي حركة تبصيم أو أحداث أمنية
                      </div>
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={waConfig.enabled}
                    onChange={(e) => setWaConfig({ ...waConfig, enabled: e.target.checked })}
                    style={{ width: '22px', height: '22px', accentColor: '#16a34a', cursor: 'pointer' }}
                  />
                </label>
              </div>

              {/* 2. المفاتيح المستقلة لمصادر التبصيم (MB20 مقابل كشك البصمة) */}
              <div style={{ marginBottom: '16px' }}>
                <span style={{ fontSize: '0.82rem', fontWeight: 800, color: '#334155', display: 'block', marginBottom: '8px' }}>
                  ⚙️ مفاتيح التحكم المستقلة بمصادر وأجهزة البصمة:
                </span>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '10px' }}>
                  {/* أ. مفتاح ماكينات البصمة الفعلية MB20 */}
                  <div style={{
                    background: waConfig.notifyBiometricDevices !== false ? '#f0fdf4' : '#f8fafc',
                    border: `1.5px solid ${waConfig.notifyBiometricDevices !== false ? '#86efac' : '#e2e8f0'}`,
                    borderRadius: '12px',
                    padding: '12px 14px',
                    transition: 'all 0.2s'
                  }}>
                    <label style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={waConfig.notifyBiometricDevices !== false}
                        onChange={(e) => setWaConfig({ ...waConfig, notifyBiometricDevices: e.target.checked })}
                        style={{ marginTop: '3px', width: '18px', height: '18px', accentColor: '#16a34a' }}
                      />
                      <div>
                        <div style={{ fontSize: '0.9rem', fontWeight: 800, color: '#0f172a', display: 'flex', alignItems: 'center', gap: '6px' }}>
                          <span>وضع تفعيل إشعارات جهاز البصمة MB20 🧬</span>
                        </div>
                        <p style={{ margin: '3px 0 0', fontSize: '0.76rem', color: '#64748b', lineHeight: '1.4' }}>
                          مفتاح مستقل لماكينات البصمة الفعلية (ZKTeco MB20) عبر خادم ADMS السحابي.
                        </p>
                      </div>
                    </label>
                  </div>

                  {/* ب. مفتاح كشك البصمة الإلكترونية */}
                  <div style={{
                    background: waConfig.notifyKioskPunches !== false ? '#f0f9ff' : '#f8fafc',
                    border: `1.5px solid ${waConfig.notifyKioskPunches !== false ? '#7dd3fc' : '#e2e8f0'}`,
                    borderRadius: '12px',
                    padding: '12px 14px',
                    transition: 'all 0.2s'
                  }}>
                    <label style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={waConfig.notifyKioskPunches !== false}
                        onChange={(e) => setWaConfig({ ...waConfig, notifyKioskPunches: e.target.checked })}
                        style={{ marginTop: '3px', width: '18px', height: '18px', accentColor: '#0284c7' }}
                      />
                      <div>
                        <div style={{ fontSize: '0.9rem', fontWeight: 800, color: '#0f172a', display: 'flex', alignItems: 'center', gap: '6px' }}>
                          <span>تفعيل إشعارات كشك البصمة الإلكترونية 📱</span>
                        </div>
                        <p style={{ margin: '3px 0 0', fontSize: '0.76rem', color: '#64748b', lineHeight: '1.4' }}>
                          مفتاح مستقل للبصمات المسجلة من كشك البصمة الذكي وشاشات التابلت بالفروع.
                        </p>
                      </div>
                    </label>
                  </div>
                </div>
              </div>

              {/* 3. مفاتيح أنواع الحركات (Actions) */}
              <div style={{ marginBottom: '16px', background: '#fafafa', border: '1px solid #f1f5f9', borderRadius: '14px', padding: '12px 14px' }}>
                <span style={{ fontSize: '0.82rem', fontWeight: 800, color: '#334155', display: 'block', marginBottom: '8px' }}>
                  📌 تحديد الحركات المطلوب إرسال إشعارات لها:
                </span>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '8px' }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '0.84rem', fontWeight: 700, color: '#334155' }}>
                    <input
                      type="checkbox"
                      checked={waConfig.notifyCheckIn !== false}
                      onChange={(e) => setWaConfig({ ...waConfig, notifyCheckIn: e.target.checked })}
                    />
                    <span>🟢 بصمة الحضور (Check-In)</span>
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '0.84rem', fontWeight: 700, color: '#334155' }}>
                    <input
                      type="checkbox"
                      checked={waConfig.notifyCheckOut !== false}
                      onChange={(e) => setWaConfig({ ...waConfig, notifyCheckOut: e.target.checked })}
                    />
                    <span>🔴 بصمة الانصراف (Check-Out)</span>
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '0.84rem', fontWeight: 700, color: '#334155' }}>
                    <input
                      type="checkbox"
                      checked={waConfig.notifyBreakStart !== false}
                      onChange={(e) => setWaConfig({ ...waConfig, notifyBreakStart: e.target.checked })}
                    />
                    <span>☕ بدء الاستراحة <span style={{ color: '#d97706', fontSize: '0.72rem', background: '#fef3c7', padding: '1px 5px', borderRadius: '4px' }}>كشك البصمة فقط</span></span>
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '0.84rem', fontWeight: 700, color: '#334155' }}>
                    <input
                      type="checkbox"
                      checked={waConfig.notifyBreakEnd !== false}
                      onChange={(e) => setWaConfig({ ...waConfig, notifyBreakEnd: e.target.checked })}
                    />
                    <span>⚡ إنهاء الاستراحة والعودة <span style={{ color: '#16a34a', fontSize: '0.72rem', background: '#dcfce7', padding: '1px 5px', borderRadius: '4px' }}>كشك البصمة فقط</span></span>
                  </label>
                </div>

                <div style={{ marginTop: '12px', borderTop: '1px dashed #e2e8f0', paddingTop: '10px' }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '0.86rem', fontWeight: 800, color: '#15803d' }}>
                    <input
                      type="checkbox"
                      checked={waConfig.notifyEmployee !== false}
                      onChange={(e) => setWaConfig({ ...waConfig, notifyEmployee: e.target.checked })}
                    />
                    <span>📲 إرسال إشعار فوري إلى هاتف الموظف نفسه (على رقم الواتساب المسجل بملفه)</span>
                  </label>
                </div>
              </div>

              {/* 4. بطاقة التوحيد والانتقال المباشر لمركز مراسلات الواتساب الذكي */}
              <div style={{
                marginBottom: '20px',
                background: 'linear-gradient(135deg, rgba(16, 185, 129, 0.08) 0%, rgba(2, 132, 199, 0.04) 100%)',
                border: '2px solid #10b981',
                borderRadius: '16px',
                padding: '20px 22px',
                boxShadow: '0 8px 24px rgba(16, 185, 129, 0.08)'
              }}>
                <div style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: '14px',
                  borderBottom: '1px solid rgba(16, 185, 129, 0.2)',
                  paddingBottom: '14px',
                  marginBottom: '16px'
                }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
                    <div style={{
                      width: '48px',
                      height: '48px',
                      borderRadius: '14px',
                      background: 'linear-gradient(135deg, #059669, #10b981)',
                      color: '#ffffff',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      fontSize: '24px',
                      boxShadow: '0 4px 14px rgba(16, 185, 129, 0.35)'
                    }}>
                      💬
                    </div>
                    <div>
                      <h4 style={{ margin: 0, fontSize: '16px', fontWeight: 900, color: '#065f46' }}>
                        تم توحيد ونقل إدارة كافة أرقام وإعدادات الواتساب إلى مركز الواتساب الموحد 🚀
                      </h4>
                      <p style={{ margin: '4px 0 0', fontSize: '12.5px', color: '#047857' }}>
                        منعاً لتشتت الإعدادات، تم تخصيص تبويبات مستقلة لأرقام الإدارة، هاتف المالك (سيف)، المراقبة الذكية، والتسوية التلقائية مع الحفظ الفوري
                      </p>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      window.dispatchEvent(new CustomEvent('app:navigate-tab', { detail: 'whatsapp-center' }));
                    }}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '8px',
                      padding: '11px 22px',
                      borderRadius: '12px',
                      background: 'linear-gradient(135deg, #059669, #10b981)',
                      color: '#ffffff',
                      border: 'none',
                      fontSize: '13.5px',
                      fontWeight: 800,
                      cursor: 'pointer',
                      boxShadow: '0 4px 14px rgba(16, 185, 129, 0.4)',
                      transition: 'all 0.2s ease'
                    }}
                  >
                    <span>الانتقال الفوري إلى مركز مراسلات الواتساب 💬</span>
                    <span>➔</span>
                  </button>
                </div>

                {/* كروت المعاينة السريعة للأرقام المعتمدة حالياً */}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '12px' }}>
                  {/* كارت أرقام الإدارة العليا */}
                  <div style={{ background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '12px', padding: '12px 14px' }}>
                    <div style={{ fontSize: '12.5px', fontWeight: 800, color: '#0f172a', marginBottom: '6px' }}>
                      📱 أرقام الإدارة لحركات البصمة:
                    </div>
                    {(waConfig.recipientPhones || []).length > 0 ? (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                        {waConfig.recipientPhones.map(ph => (
                          <span key={ph} style={{ fontSize: '11.5px', padding: '2px 8px', borderRadius: '12px', background: '#ecfdf5', color: '#065f46', fontFamily: 'monospace', fontWeight: 700 }}>
                            {ph}
                          </span>
                        ))}
                      </div>
                    ) : (
                      <span style={{ fontSize: '11.5px', color: '#94a3b8' }}>هاتف الإدارة الافتراضي</span>
                    )}
                  </div>

                  {/* كارت هاتف المالك */}
                  <div style={{ background: '#ffffff', border: '1px solid #fef08a', borderRadius: '12px', padding: '12px 14px' }}>
                    <div style={{ fontSize: '12.5px', fontWeight: 800, color: '#854d0e', marginBottom: '6px' }}>
                      👑 هاتف المالك (سيف) والشكاوى:
                    </div>
                    {waConfig.ownerWhatsAppNumber ? (
                      <span style={{ fontSize: '12px', padding: '2px 8px', borderRadius: '12px', background: '#fefce8', color: '#a16207', fontFamily: 'monospace', fontWeight: 800 }}>
                        {waConfig.ownerWhatsAppNumber}
                      </span>
                    ) : (
                      <span style={{ fontSize: '11.5px', color: '#dc2626' }}>غير مسجل بعد</span>
                    )}
                  </div>

                  {/* كارت المراقبة والتسوية */}
                  <div style={{ background: '#ffffff', border: '1px solid #bae6fd', borderRadius: '12px', padding: '12px 14px' }}>
                    <div style={{ fontSize: '12.5px', fontWeight: 800, color: '#0369a1', marginBottom: '6px' }}>
                      🛰️ المراقبة والتسوية التلقائية:
                    </div>
                    <span style={{ fontSize: '12px', color: '#0369a1', fontWeight: 700 }}>
                      {((waConfig.watchdogRecipientPhones || []).length + (waConfig.reconciliationRecipientPhones || []).length) > 0
                        ? `${(waConfig.watchdogRecipientPhones || []).length + (waConfig.reconciliationRecipientPhones || []).length} أرقام مخصصة`
                        : 'مشتركة مع أرقام الإدارة'}
                    </span>
                  </div>
                </div>
              </div>

              {/* 7. 🛡️ صمامات الأمان والمزامنة الزمنية الذكية (Clock Drift Guard & Anti-Bounce) */}
              <div style={{ marginBottom: '18px', background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '14px', padding: '14px' }}>
                <span style={{ fontSize: '0.84rem', fontWeight: 800, color: '#334155', display: 'block', marginBottom: '8px' }}>
                  🛡️ صمامات الأمان والمزامنة الزمنية الذكية:
                </span>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: '10px' }}>
                  <label style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={waConfig.autoTimeSyncOnReconnect !== false}
                      onChange={(e) => setWaConfig({ ...waConfig, autoTimeSyncOnReconnect: e.target.checked })}
                      style={{ marginTop: '3px', width: '18px', height: '18px', accentColor: '#0284c7' }}
                    />
                    <div>
                      <div style={{ fontSize: '0.86rem', fontWeight: 800, color: '#0f172a' }}>
                        ⏱️ مزامنة توقيت الجهاز تلقائياً مع السيرفر فور عودة الاتصال (Clock Drift Auto-Sync)
                      </div>
                      <p style={{ margin: '2px 0 0', fontSize: '0.75rem', color: '#64748b', lineHeight: '1.4' }}>
                        يقوم الخادم بإرسال أمر ضبط الساعة (SET OPTION DateTime) فوراً للجهاز لمنع أي انزلاق زمني وحماية التوقيت.
                      </p>
                    </div>
                  </label>

                  <label style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={waConfig.antiBounceEnabled !== false}
                      onChange={(e) => setWaConfig({ ...waConfig, antiBounceEnabled: e.target.checked })}
                      style={{ marginTop: '3px', width: '18px', height: '18px', accentColor: '#0284c7' }}
                    />
                    <div>
                      <div style={{ fontSize: '0.86rem', fontWeight: 800, color: '#0f172a' }}>
                        🛡️ تفعيل فلتر مكافحة الارتداد للبصمات السريعة (Anti-Bounce: 90 ثانية)
                      </div>
                      <p style={{ margin: '2px 0 0', fontSize: '0.75rem', color: '#64748b', lineHeight: '1.4' }}>
                        يمنع التبصيم المتكرر غير المقصود خلال 90 ثانية من إحداث تضارب في الورديات مع تسجيلها في السجل للتدقيق.
                      </p>
                    </div>
                  </label>

                  {/* 🌟 محرك الورديات الذكي العابر للزمن */}
                  <label style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', cursor: 'pointer', background: '#f0fdf4', padding: '12px', borderRadius: '10px', border: '1px solid #bbf7d0' }}>
                    <input
                      type="checkbox"
                      checked={waConfig.universalShiftEngine !== false}
                      onChange={(e) => setWaConfig({ ...waConfig, universalShiftEngine: e.target.checked })}
                      style={{ marginTop: '3px', width: '18px', height: '18px', accentColor: '#16a34a' }}
                    />
                    <div>
                      <div style={{ fontSize: '0.86rem', fontWeight: 800, color: '#166534' }}>
                        🌟 محرك الورديات الذكي العابر للزمن والمنتصف (Universal Event-Driven Shift Engine)
                      </div>
                      <p style={{ margin: '2px 0 0', fontSize: '0.75rem', color: '#15803d', lineHeight: '1.4' }}>
                        يجعل الوردية نشطة بشكل ديناميكي من لحظة بصمة الدخول في أي وقت وتظل قيد العمل حتى يتم تسجيل بصمة الانصراف دون أي قيود على ساعات اليوم أو التاريخ، مع حساب الساعات بدقة متناهية ومراعاة صمام الأمان.
                      </p>
                    </div>
                  </label>

                  {/* ⏱️ صمام أمان أقصى مدة للوردية والحد الأدنى الفاصل للانصراف */}
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '12px', background: '#ffffff', padding: '12px', borderRadius: '10px', border: '1px solid #e2e8f0' }}>
                    <div>
                      <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: 800, color: '#334155', marginBottom: '4px' }}>
                        ⏱️ صمام أمان أقصى مدة للوردية (ساعات):
                      </label>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <input
                          type="number"
                          min="12"
                          max="36"
                          step="1"
                          value={waConfig.shiftMaxHoursSafetyValve || 24}
                          onChange={(e) => setWaConfig({ ...waConfig, shiftMaxHoursSafetyValve: parseFloat(e.target.value) || 24 })}
                          style={{ width: '70px', padding: '6px 8px', borderRadius: '8px', border: '1px solid #cbd5e1', fontSize: '0.85rem', fontWeight: 700, textAlign: 'center' }}
                        />
                        <span style={{ fontSize: '0.76rem', color: '#64748b' }}>
                          ساعة (صمام الأمان الذكي الموحد: تُغلق الوردية بعد 24 ساعة وتُسند نهاية الوردية من جدول الموظف)
                        </span>
                      </div>
                    </div>

                    <div>
                      <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: 800, color: '#334155', marginBottom: '4px' }}>
                        ⏳ الحد الأدنى للانصراف بعد الحضور (دقائق):
                      </label>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <input
                          type="number"
                          min="2"
                          max="60"
                          step="1"
                          value={waConfig.minCheckoutMinutes || 15}
                          onChange={(e) => setWaConfig({ ...waConfig, minCheckoutMinutes: parseInt(e.target.value, 10) || 15 })}
                          style={{ width: '70px', padding: '6px 8px', borderRadius: '8px', border: '1px solid #cbd5e1', fontSize: '0.85rem', fontWeight: 700, textAlign: 'center' }}
                        />
                        <span style={{ fontSize: '0.76rem', color: '#64748b' }}>
                          دقيقة (أقل منها يعتبر تأكيد حضور دون إغلاق)
                        </span>
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              {/* أزرار الحفظ العام */}
              <div style={{ display: 'flex', gap: '10px', marginTop: '6px' }}>
                <button
                  type="button"
                  disabled={isSavingWaConfig}
                  onClick={handleSaveWaConfig}
                  style={{
                    flex: 1,
                    padding: '12px',
                    borderRadius: '10px',
                    background: 'linear-gradient(135deg, #16a34a 0%, #15803d 100%)',
                    color: '#ffffff',
                    border: 'none',
                    fontWeight: 800,
                    fontSize: '0.92rem',
                    cursor: isSavingWaConfig ? 'not-allowed' : 'pointer',
                    fontFamily: 'Cairo',
                    boxShadow: '0 4px 12px rgba(22, 163, 74, 0.25)'
                  }}
                >
                  {isSavingWaConfig ? 'جاري الحفظ...' : '💾 حفظ كافة إعدادات وقوالب واتساب'}
                </button>
              </div>
            </div>

            {/* ── البطاقة 2: محرر القوالب المتقدم والمعاينة الحية لشات واتساب ── */}
            <div style={{ background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '18px', padding: '22px', boxShadow: '0 4px 16px rgba(0,0,0,0.03)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px', flexWrap: 'wrap', gap: '8px' }}>
                <h4 style={{ margin: 0, color: '#0f172a', fontWeight: 800, fontSize: '1.05rem', display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <span>✏️</span> تخصيص ومعاينة قوالب رسائل الواتساب
                </h4>
                <button
                  type="button"
                  onClick={() => {
                    setWaConfig({
                      ...waConfig,
                      templates: {
                        ...(waConfig.templates || DEFAULT_ATTENDANCE_TEMPLATES),
                        [templateKey]: DEFAULT_ATTENDANCE_TEMPLATES[templateKey]
                      }
                    });
                    showToast?.('🔄 تم استعادة القالب الافتراضي بنجاح');
                  }}
                  style={{
                    padding: '5px 12px',
                    borderRadius: '8px',
                    background: '#f8fafc',
                    border: '1px solid #cbd5e1',
                    color: '#475569',
                    fontSize: '0.78rem',
                    fontWeight: 700,
                    cursor: 'pointer',
                    fontFamily: 'Cairo'
                  }}
                >
                  🔄 استعادة القالب الافتراضي
                </button>
              </div>

              {/* أزرار اختيار نوع الحركة (Action Tabs) */}
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginBottom: '12px' }}>
                {actionTabs.map(tab => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setActiveTemplateAction(tab.id)}
                    style={{
                      padding: '7px 12px',
                      borderRadius: '10px',
                      border: activeTemplateAction === tab.id ? '2px solid #0284c7' : '1px solid #cbd5e1',
                      background: activeTemplateAction === tab.id ? '#f0f9ff' : '#ffffff',
                      color: activeTemplateAction === tab.id ? '#0284c7' : '#475569',
                      fontWeight: 800,
                      fontSize: '0.8rem',
                      cursor: 'pointer',
                      fontFamily: 'Cairo',
                      display: 'flex',
                      alignItems: 'center',
                      gap: '5px',
                      transition: 'all 0.15s ease'
                    }}
                  >
                    <span>{tab.label}</span>
                    <span style={{
                      fontSize: '0.68rem',
                      padding: '1px 5px',
                      borderRadius: '4px',
                      background: tab.isSystemAlert ? '#ede9fe' : (tab.isKioskOnly ? '#fef3c7' : '#e2e8f0'),
                      color: tab.isSystemAlert ? '#6d28d9' : (tab.isKioskOnly ? '#92400e' : '#475569')
                    }}>
                      {tab.badge}
                    </span>
                  </button>
                ))}
              </div>

              {/* اختيار المستهدف أو تنبيه النظام */}
              {isSystemAlert ? (
                <div style={{ background: '#f5f3ff', border: '1px solid #ddd6fe', borderRadius: '10px', padding: '8px 12px', marginBottom: '12px', fontSize: '0.82rem', color: '#6d28d9', fontWeight: 800, display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <span>🛰️</span>
                  <span>إشعار أمني إداري فوري: يُرسل تلقائياً للأرقام المخصصة لنظام المراقبة والتسوية فور وقوع الحدث.</span>
                </div>
              ) : (
                <div style={{ display: 'flex', gap: '6px', background: '#f1f5f9', padding: '4px', borderRadius: '10px', marginBottom: '12px' }}>
                  <button
                    type="button"
                    onClick={() => setActiveTemplateTarget('admin')}
                    style={{
                      flex: 1,
                      padding: '7px',
                      borderRadius: '8px',
                      border: 'none',
                      background: activeTemplateTarget === 'admin' ? '#ffffff' : 'transparent',
                      color: activeTemplateTarget === 'admin' ? '#0f172a' : '#64748b',
                      fontWeight: 800,
                      fontSize: '0.82rem',
                      cursor: 'pointer',
                      fontFamily: 'Cairo',
                      boxShadow: activeTemplateTarget === 'admin' ? '0 2px 4px rgba(0,0,0,0.06)' : 'none'
                    }}
                  >
                    👑 إشعار الإدارة العليا
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTemplateTarget('employee')}
                    style={{
                      flex: 1,
                      padding: '7px',
                      borderRadius: '8px',
                      border: 'none',
                      background: activeTemplateTarget === 'employee' ? '#ffffff' : 'transparent',
                      color: activeTemplateTarget === 'employee' ? '#0f172a' : '#64748b',
                      fontWeight: 800,
                      fontSize: '0.82rem',
                      cursor: 'pointer',
                      fontFamily: 'Cairo',
                      boxShadow: activeTemplateTarget === 'employee' ? '0 2px 4px rgba(0,0,0,0.06)' : 'none'
                    }}
                  >
                    📱 إشعار هاتف الموظف (توثيق وترحيب)
                  </button>
                </div>
              )}

              {/* تنبيه خاص بحركات الاستراحة */}
              {isBreakAction && (
                <div style={{
                  background: '#fffbeb',
                  border: '1px solid #fde68a',
                  borderRadius: '10px',
                  padding: '10px 12px',
                  marginBottom: '12px',
                  fontSize: '0.8rem',
                  color: '#92400e',
                  lineHeight: '1.5'
                }}>
                  🔒 <strong>شرط حاسم:</strong> قوالب بدء الاستراحة وإنهاء الاستراحة يتم إرسالها حصرياً وفقط إذا كانت البصمة مسجلة من كشك البصمة الإلكترونية، ولا يتم إرسالها من ماكينات البصمة الفعلية MB20.
                </div>
              )}

              {/* أزرار إدراج المتغيرات الذكية */}
              <div style={{ marginBottom: '10px' }}>
                <span style={{ fontSize: '0.78rem', fontWeight: 700, color: '#64748b', display: 'block', marginBottom: '5px' }}>
                  اضغط لإدراج المتغير الذكي في نص القالب:
                </span>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '5px' }}>
                  {(activeTemplateAction === 'device_offline' ? [
                    { tag: '{device_name}', label: '📟 اسم الجهاز' },
                    { tag: '{branch_name}', label: '🏢 الفرع' },
                    { tag: '{device_serial}', label: '🔢 السيريال' },
                    { tag: '{last_seen}', label: '⏱️ آخر ظهور' },
                    { tag: '{offline_duration}', label: '⏳ مدة الانقطاع' },
                    { tag: '{company_name}', label: '🏛️ المنشأة' }
                  ] : activeTemplateAction === 'device_online' ? [
                    { tag: '{device_name}', label: '📟 اسم الجهاز' },
                    { tag: '{branch_name}', label: '🏢 الفرع' },
                    { tag: '{device_serial}', label: '🔢 السيريال' },
                    { tag: '{time}', label: '🕒 الوقت' },
                    { tag: '{date}', label: '📅 التاريخ' },
                    { tag: '{client_ip}', label: '🌐 عنوان IP' },
                    { tag: '{time_sync_status}', label: '⏱️ مزامنة التوقيت' },
                    { tag: '{company_name}', label: '🏛️ المنشأة' }
                  ] : activeTemplateAction === 'reconciliation_report' ? [
                    { tag: '{branch_name}', label: '🏢 الفرع' },
                    { tag: '{device_name}', label: '📟 الجهاز' },
                    { tag: '{sync_time}', label: '🕒 وقت المزامنة' },
                    { tag: '{sync_date}', label: '📅 التاريخ' },
                    { tag: '{total_punches}', label: '📥 إجمالي البصمات' },
                    { tag: '{period_from}', label: '⏱️ بداية الفترة' },
                    { tag: '{period_to}', label: '⏱️ نهاية الفترة' },
                    { tag: '{check_in_count}', label: '🟢 عدد الحضور' },
                    { tag: '{check_out_count}', label: '🔴 عدد الانصراف' },
                    { tag: '{employees_summary}', label: '👥 ملخص الموظفين' },
                    { tag: '{company_name}', label: '🏛️ المنشأة' }
                  ] : [
                    { tag: '{employee_name}', label: '👤 الموظف' },
                    { tag: '{branch_name}', label: '🏢 الفرع' },
                    { tag: '{action}', label: '📌 الحركة' },
                    { tag: '{action_icon}', label: '🟢 الأيقونة' },
                    { tag: '{time}', label: '🕒 الوقت' },
                    { tag: '{date}', label: '📅 التاريخ' },
                    { tag: '{verify_type}', label: '🧬 الطريقة' },
                    { tag: '{device_name}', label: '📟 الجهاز' },
                    { tag: '{company_name}', label: '🏛️ المنشأة' },
                    ...(activeTemplateAction === 'check_out' ? [{ tag: '{shift_hours}', label: '⏱️ ساعات العمل' }] : []),
                    ...(activeTemplateAction === 'break_end' ? [{ tag: '{break_duration}', label: '⏱️ مدة الاستراحة' }] : [])
                  ]).map(item => (
                    <button
                      key={item.tag}
                      type="button"
                      onClick={() => {
                        const cur = currentTemplateText;
                        setWaConfig(prev => ({
                          ...prev,
                          templates: {
                            ...(prev.templates || DEFAULT_ATTENDANCE_TEMPLATES),
                            [templateKey]: (cur ? cur + ' ' : '') + item.tag
                          }
                        }));
                      }}
                      style={{
                        padding: '3px 8px',
                        borderRadius: '12px',
                        background: '#f0fdf4',
                        border: '1px solid #bbf7d0',
                        color: '#15803d',
                        fontSize: '0.74rem',
                        fontWeight: 700,
                        cursor: 'pointer',
                        fontFamily: 'Cairo'
                      }}
                      title={`إدراج ${item.tag}`}
                    >
                      + {item.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* المحرر والمعاينة جنباً إلى جنب */}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '14px', alignItems: 'flex-start' }}>
                {/* محرر النص */}
                <div>
                  <label style={{ display: 'block', fontSize: '0.82rem', fontWeight: 700, color: '#334155', marginBottom: '5px' }}>
                    محرر نص القالب ({templateKey}):
                  </label>
                  <textarea
                    rows={9}
                    value={currentTemplateText}
                    onChange={(e) => {
                      const val = e.target.value;
                      setWaConfig(prev => ({
                        ...prev,
                        templates: {
                          ...(prev.templates || DEFAULT_ATTENDANCE_TEMPLATES),
                          [templateKey]: val
                        }
                      }));
                    }}
                    style={{
                      width: '100%',
                      padding: '10px 12px',
                      borderRadius: '10px',
                      border: '1px solid #cbd5e1',
                      fontSize: '0.84rem',
                      fontFamily: 'Cairo',
                      lineHeight: '1.6',
                      direction: 'rtl',
                      background: '#fafafa',
                      boxSizing: 'border-box'
                    }}
                    placeholder="اكتب قالب رسالة الواتساب هنا..."
                  />
                </div>

                {/* المعاينة الحية بنمط شات واتساب الحقيقي */}
                <div>
                  <label style={{ display: 'block', fontSize: '0.82rem', fontWeight: 700, color: '#334155', marginBottom: '5px' }}>
                    المعاينة الحية لشات واتساب (WhatsApp Live Simulator):
                  </label>
                  <div style={{
                    borderRadius: '14px',
                    overflow: 'hidden',
                    border: '1px solid #cbd5e1',
                    boxShadow: '0 4px 12px rgba(0,0,0,0.06)'
                  }}>
                    {/* رأس شاشة واتساب */}
                    <div style={{
                      background: isSystemAlert ? '#312e81' : '#075e54',
                      color: '#ffffff',
                      padding: '10px 14px',
                      display: 'flex',
                      alignItems: 'center',
                      gap: '10px'
                    }}>
                      <div style={{ width: '32px', height: '32px', borderRadius: '50%', background: isSystemAlert ? '#6366f1' : '#25d366', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 800, fontSize: '0.9rem' }}>
                        {isSystemAlert ? '🛰️' : (activeTemplateTarget === 'employee' ? '👤' : '🏛️')}
                      </div>
                      <div style={{ flex: 1 }}>
                        <div style={{ fontWeight: 800, fontSize: '0.84rem' }}>
                          {isSystemAlert
                            ? (activeTemplateAction === 'reconciliation_report' ? 'نظام التسوية التلقائي بعد الاسترداد' : 'نظام مراقبة أجهزة البصمة (Watchdog)')
                            : (activeTemplateTarget === 'employee' ? 'د. سيف الدين (الموظف)' : 'إدارة الصيدليات الموحدة')}
                        </div>
                        <div style={{ fontSize: '0.7rem', color: isSystemAlert ? '#c7d2fe' : '#bbf7d0' }}>
                          {isSystemAlert ? 'تنبيه مشفر وفوري عبر واتساب' : 'متصل الآن (online)'}
                        </div>
                      </div>
                      <span style={{ fontSize: '1.1rem' }}>💬</span>
                    </div>

                    {/* جسم المحادثة بنمط خلفية واتساب */}
                    <div style={{
                      background: '#efeae2',
                      padding: '14px',
                      minHeight: '180px',
                      display: 'flex',
                      flexDirection: 'column',
                      justifyContent: 'flex-start'
                    }}>
                      <div style={{
                        background: '#ffffff',
                        padding: '12px 14px',
                        borderRadius: '10px',
                        boxShadow: '0 1px 2px rgba(0,0,0,0.15)',
                        maxWidth: '92%',
                        fontSize: '0.82rem',
                        lineHeight: '1.6',
                        color: '#111827',
                        whiteSpace: 'pre-wrap',
                        fontFamily: 'Cairo',
                        wordBreak: 'break-word',
                        position: 'relative',
                        borderTopRightRadius: '0'
                      }}>
                        {livePreviewText}
                        <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: '3px', marginTop: '6px', fontSize: '0.68rem', color: '#64748b' }}>
                          <span>09:15 ص</span>
                          <span style={{ color: '#38bdf8', fontWeight: 900 }}>✓✓</span>
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* زر إرسال تجريبي للقالب الحالي تحديداً */}
                  <div style={{ marginTop: '10px' }}>
                    <button
                      type="button"
                      disabled={isTestingWa}
                      onClick={() => handleTestWaAlert(null, activeTemplateAction, activeTemplateTarget)}
                      style={{
                        width: '100%',
                        padding: '10px',
                        borderRadius: '10px',
                        background: '#f8fafc',
                        color: '#0f172a',
                        border: '1.5px solid #0284c7',
                        fontWeight: 800,
                        fontSize: '0.84rem',
                        cursor: isTestingWa ? 'not-allowed' : 'pointer',
                        fontFamily: 'Cairo',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: '6px'
                      }}
                    >
                      {isTestingWa ? '⏳ جاري إرسال التجربة...' : (
                        isSystemAlert
                          ? `📲 إرسال إشعار تجريبي لهذا القالب (${actionTabs.find(t => t.id === activeTemplateAction)?.label})`
                          : `📲 إرسال إشعار تجريبي لهذا القالب (${activeTemplateTarget === 'admin' ? 'للإدارة' : 'للموظف'})`
                      )}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* ── التبويب 2: ربط أرقام الموظفين PIN ──────────────────────────────────── */}
      {activeSubTab === 'mapping' && (() => {
        const filteredMappingEmps = employees.filter(emp => {
          const prof = profiles.find(p => String(p.employee_id) === String(emp.id));
          const currentPin = prof?.device_user_pin || emp.code || emp.id || '';
          if (pinBranchFilter !== 'ALL' && String(emp.branchId) !== String(pinBranchFilter)) {
            return false;
          }
          if (pinSearchTerm.trim()) {
            const q = pinSearchTerm.trim().toLowerCase();
            const matchName = (emp.name || '').toLowerCase().includes(q);
            const matchCode = String(emp.code || '').toLowerCase().includes(q);
            const matchPin = String(currentPin).toLowerCase().includes(q);
            if (!matchName && !matchCode && !matchPin) return false;
          }
          return true;
        });

        return (
          <div>
            <div style={{ background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: '12px', padding: '14px', marginBottom: '18px', color: '#166534', fontSize: '0.9rem' }}>
              💡 <strong>ملاحظة هامة:</strong> رقم الـ (Device PIN) هو المعرّف الرقمي للموظف على ماكينة البصمة. النظام يربطه تلقائياً بكود الموظف، وبإمكانك هنا تعديله أو تخصيصه لكل موظف بنقرة واحدة، ثم الضغط على زر الترحيل لكي تظهر أسماؤهم على شاشة الماكينة LCD.
            </div>

            {/* شريط البحث والفلترة بالفرع */}
            <div style={{ display: 'flex', gap: '12px', alignItems: 'center', marginBottom: '16px', flexWrap: 'wrap', background: '#f8fafc', padding: '14px', borderRadius: '14px', border: '1px solid #e2e8f0' }}>
              <div style={{ flex: '1 1 260px', position: 'relative' }}>
                <input
                  type="text"
                  value={pinSearchTerm}
                  onChange={(e) => setPinSearchTerm(e.target.value)}
                  placeholder="🔍 بحث باسم الموظف أو الكود أو رقم PIN..."
                  style={{
                    width: '100%',
                    padding: '10px 14px',
                    borderRadius: '10px',
                    border: '1px solid #cbd5e1',
                    fontSize: '0.9rem',
                    fontFamily: 'Cairo'
                  }}
                />
                {pinSearchTerm && (
                  <button
                    type="button"
                    onClick={() => setPinSearchTerm('')}
                    style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)', background: 'none', border: 'none', color: '#94a3b8', cursor: 'pointer', fontWeight: 800, fontSize: '0.95rem' }}
                  >
                    ✕
                  </button>
                )}
              </div>

              <div style={{ flex: '0 1 240px' }}>
                <select
                  value={pinBranchFilter}
                  onChange={(e) => setPinBranchFilter(e.target.value)}
                  style={{
                    width: '100%',
                    padding: '10px 12px',
                    borderRadius: '10px',
                    border: '1px solid #cbd5e1',
                    fontSize: '0.9rem',
                    fontFamily: 'Cairo',
                    fontWeight: 700,
                    background: '#ffffff'
                  }}
                >
                  <option value="ALL">🏥 كافة الفروع ({branches.length})</option>
                  {branches.map(b => (
                    <option key={b.id} value={b.id}>{b.name}</option>
                  ))}
                </select>
              </div>

              <div style={{ padding: '6px 12px', background: '#e2e8f0', borderRadius: '8px', fontSize: '0.82rem', color: '#334155', fontWeight: 700 }}>
                عرض {filteredMappingEmps.length} من {employees.length} موظف
              </div>
            </div>

            <div style={{ overflowX: 'auto', background: '#ffffff', borderRadius: '12px', border: '1px solid #e2e8f0' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.9rem' }}>
                <thead>
                  <tr style={{ background: '#f8fafc', borderBottom: '2px solid #e2e8f0', color: '#475569', textAlign: 'right' }}>
                    <th style={{ padding: '12px' }}>اسم الموظف</th>
                    <th style={{ padding: '12px' }}>كود الموظف بالـ HR</th>
                    <th style={{ padding: '12px' }}>الفرع</th>
                    <th style={{ padding: '12px' }}>رقم PIN على ماكينة البصمة</th>
                    <th style={{ padding: '12px', textAlign: 'center' }}>الإجراء</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredMappingEmps.length === 0 ? (
                    <tr>
                      <td colSpan={5} style={{ textAlign: 'center', padding: '36px', color: '#94a3b8' }}>
                        لم يتم العثور على أي موظف يطابق البحث أو الفرع المختار.
                      </td>
                    </tr>
                  ) : (
                    filteredMappingEmps.map(emp => {
                      const prof = profiles.find(p => String(p.employee_id) === String(emp.id));
                      const currentPin = prof?.device_user_pin || emp.code || emp.id || '';
                      const branchObj = branches.find(b => b.id === emp.branchId);

                      return (
                        <tr key={emp.id} style={{ borderBottom: '1px solid #f1f5f9' }}>
                          <td style={{ padding: '12px', fontWeight: 700, color: '#0f172a' }}>{emp.name}</td>
                          <td style={{ padding: '12px', fontFamily: 'monospace', color: '#0284c7' }}>{emp.code || '—'}</td>
                          <td style={{ padding: '12px', color: '#64748b' }}>{branchObj?.name || 'الفرع الرئيسي'}</td>
                          <td style={{ padding: '12px' }}>
                            <input
                              type="text"
                              defaultValue={currentPin}
                              id={`pin_input_${emp.id}`}
                              style={{
                                padding: '6px 12px',
                                borderRadius: '8px',
                                border: '1px solid #cbd5e1',
                                width: '120px',
                                fontFamily: 'monospace',
                                fontWeight: 800,
                                textAlign: 'center',
                                fontSize: '0.95rem'
                              }}
                            />
                          </td>
                          <td style={{ padding: '12px', textAlign: 'center' }}>
                            <button
                              type="button"
                              onClick={() => {
                                const val = document.getElementById(`pin_input_${emp.id}`)?.value;
                                handleMapPin(emp.id, val);
                              }}
                              style={{
                                padding: '6px 14px',
                                borderRadius: '8px',
                                background: '#0284c7',
                                color: '#fff',
                                border: 'none',
                                fontWeight: 700,
                                cursor: 'pointer',
                                fontSize: '0.82rem',
                                fontFamily: 'Cairo'
                              }}
                            >
                              💾 حفظ PIN
                            </button>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        );
      })()}

      {/* ── التبويب 3: السجل الحي اللحظي ────────────────────────────────────────── */}
      {activeSubTab === 'logs' && (
        <div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px' }}>
            <span style={{ fontWeight: 800, color: '#0f172a', fontSize: '0.95rem' }}>
              🔴 تدفق الحركات اللحظية المباشرة من الأجهزة (Live Event Stream):
            </span>
            <div style={{ display: 'flex', gap: '8px' }}>
              <button
                type="button"
                disabled={isClearingLogs}
                onClick={handleClearLogs}
                style={{
                  padding: '6px 12px',
                  borderRadius: '8px',
                  background: '#fef2f2',
                  border: '1px solid #fecaca',
                  color: '#dc2626',
                  cursor: isClearingLogs ? 'not-allowed' : 'pointer',
                  fontWeight: 700,
                  fontSize: '0.82rem',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '4px'
                }}
              >
                {isClearingLogs ? '⏳ جاري التفريغ...' : '🗑️ مسح وتفريغ السجل الحي'}
              </button>
              <button
                type="button"
                onClick={fetchLogs}
                style={{
                  padding: '6px 12px',
                  borderRadius: '8px',
                  background: '#f8fafc',
                  border: '1px solid #cbd5e1',
                  color: '#475569',
                  cursor: 'pointer',
                  fontWeight: 700,
                  fontSize: '0.82rem'
                }}
              >
                🔄 تحديث السجل
              </button>
            </div>
          </div>

          <div style={{ overflowX: 'auto', maxHeight: '420px', overflowY: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.88rem' }}>
              <thead>
                <tr style={{ background: '#f8fafc', borderBottom: '2px solid #e2e8f0', color: '#475569', textAlign: 'right', position: 'sticky', top: 0 }}>
                  <th style={{ padding: '10px' }}>وقت البصمة</th>
                  <th style={{ padding: '10px' }}>الموظف</th>
                  <th style={{ padding: '10px' }}>رقم PIN</th>
                  <th style={{ padding: '10px' }}>النوع</th>
                  <th style={{ padding: '10px' }}>وسيلة التحقق</th>
                  <th style={{ padding: '10px' }}>سيريال الجهاز</th>
                  <th style={{ padding: '10px' }}>الحالة</th>
                </tr>
              </thead>
              <tbody>
                {logs.length === 0 ? (
                  <tr>
                    <td colSpan={7} style={{ textAlign: 'center', padding: '30px', color: '#94a3b8' }}>
                      لم تُسجل أي حركات حتى الآن. بمجرد وضع الإصبع على الجهاز ستظهر هنا بالثواني!
                    </td>
                  </tr>
                ) : (
                  logs.map((log) => (
                    <tr key={log.id} style={{ borderBottom: '1px solid #f1f5f9' }}>
                      <td style={{ padding: '10px', direction: 'ltr', textAlign: 'right', fontFamily: 'monospace', fontWeight: 700 }}>
                        {new Date(log.punch_time).toLocaleTimeString('ar-EG')} - {new Date(log.punch_time).toLocaleDateString('ar-EG')}
                      </td>
                      <td style={{ padding: '10px', fontWeight: 800, color: '#0f172a' }}>
                        {log.employee_name || 'غير مربوط'}
                      </td>
                      <td style={{ padding: '10px', fontFamily: 'monospace', color: '#0284c7' }}>{log.device_user_pin}</td>
                      <td style={{ padding: '10px' }}>
                        <span
                          style={{
                            padding: '3px 8px',
                            borderRadius: '12px',
                            fontSize: '0.78rem',
                            fontWeight: 800,
                            background: log.action_type === 'check_out' ? '#fef2f2' : '#ecfdf5',
                            color: log.action_type === 'check_out' ? '#dc2626' : '#059669'
                          }}
                        >
                          {log.action_type === 'check_out' ? '🚪 انصراف' : '🟢 حضور'}
                        </span>
                      </td>
                      <td style={{ padding: '10px' }}>
                        {log.verify_type === 'FACE' ? (
                          <span style={{
                            background: '#f0fdf4',
                            color: '#166534',
                            border: '1px solid #86efac',
                            padding: '3px 9px',
                            borderRadius: '8px',
                            fontSize: '0.78rem',
                            fontWeight: 700,
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '4px'
                          }}>
                            👤 جهاز بصمة الوجه (MB20)
                          </span>
                        ) : (
                          <span style={{
                            background: '#ecfdf5',
                            color: '#065f46',
                            border: '1px solid #a7f3d0',
                            padding: '3px 9px',
                            borderRadius: '8px',
                            fontSize: '0.78rem',
                            fontWeight: 700,
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '4px'
                          }}>
                            👆 جهاز بصمة الإصبع (MB20)
                          </span>
                        )}
                      </td>
                      <td style={{ padding: '10px', fontFamily: 'monospace', fontSize: '0.8rem', color: '#64748b' }}>
                        {log.device_serial}
                      </td>
                      <td style={{ padding: '10px' }}>
                        <span
                          style={{
                            padding: '2px 8px',
                            borderRadius: '8px',
                            fontSize: '0.75rem',
                            fontWeight: 700,
                            background: log.process_status === 'PROCESSED' ? '#ecfdf5' : '#fffbeb',
                            color: log.process_status === 'PROCESSED' ? '#059669' : '#d97706'
                          }}
                        >
                          {log.process_status}
                        </span>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}



      {/* ── التبويب: وحدة التحكم الكاملة وطابور الأوامر الحية ────────────────── */}
      {activeSubTab === 'console' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
          <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '14px', padding: '16px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
            <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center' }}>
              <select
                value={consoleDeviceSn}
                onChange={(e) => {
                  setConsoleDeviceSn(e.target.value);
                  fetchDeviceCommands(e.target.value, consoleStatusFilter);
                }}
                style={{ padding: '9px 12px', borderRadius: '10px', border: '1px solid #cbd5e1', fontFamily: 'Cairo', fontWeight: 700, fontSize: '0.88rem', background: '#ffffff' }}
              >
                <option value="all">📟 جميع أجهزة البصمة ({devices.length})</option>
                {devices.map(d => (
                  <option key={d.serial_number} value={d.serial_number}>
                    {d.device_name || d.serial_number} ({d.branch_name || 'بدون فرع'}) [{d.serial_number}]
                  </option>
                ))}
              </select>

              <select
                value={consoleStatusFilter}
                onChange={(e) => {
                  setConsoleStatusFilter(e.target.value);
                  fetchDeviceCommands(consoleDeviceSn, e.target.value);
                }}
                style={{ padding: '9px 12px', borderRadius: '10px', border: '1px solid #cbd5e1', fontFamily: 'Cairo', fontWeight: 700, fontSize: '0.88rem', background: '#ffffff' }}
              >
                <option value="ALL">📋 كل الحالات</option>
                <option value="PENDING">⏳ قيد الانتظار ({commandSummary.PENDING || 0})</option>
                <option value="SENT">📡 مُرسل للماكينة ({commandSummary.SENT || 0})</option>
                <option value="SUCCESS">✅ منفذ بنجاح ({commandSummary.SUCCESS || 0})</option>
                <option value="FAILED">❌ فشل / مهلة ({commandSummary.FAILED || 0})</option>
                <option value="CANCELLED">🛑 ملغي ({commandSummary.CANCELLED || 0})</option>
              </select>

              <button
                type="button"
                onClick={() => fetchDeviceCommands()}
                disabled={isLoadingCommands}
                style={{ padding: '9px 14px', borderRadius: '10px', border: '1px solid #cbd5e1', background: '#ffffff', color: '#334155', fontWeight: 800, fontSize: '0.84rem', cursor: 'pointer', fontFamily: 'Cairo' }}
              >
                {isLoadingCommands ? '⏳ جاري التحديث...' : '🔄 تحديث الطابور'}
              </button>
            </div>

            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
              {consoleDeviceSn !== 'all' && (
                <>
                  <button
                    type="button"
                    onClick={() => handleQueryDeviceInfo(consoleDeviceSn)}
                    style={{ padding: '8px 12px', borderRadius: '9px', border: '1px solid #bae6fd', background: '#f0f9ff', color: '#0369a1', fontWeight: 800, fontSize: '0.8rem', cursor: 'pointer', fontFamily: 'Cairo' }}
                  >
                    📊 فحص سعة الجهاز (INFO)
                  </button>
                  <button
                    type="button"
                    onClick={() => handlePullTemplates(consoleDeviceSn)}
                    style={{ padding: '8px 12px', borderRadius: '9px', border: '1px solid #ddd6fe', background: '#f5f3ff', color: '#6d28d9', fontWeight: 800, fontSize: '0.8rem', cursor: 'pointer', fontFamily: 'Cairo' }}
                  >
                    📥 سحب قوالب (إصبع + وجه)
                  </button>
                  <button
                    type="button"
                    disabled={isCloningDevice}
                    onClick={() => handleCloneFromVault(consoleDeviceSn, false)}
                    style={{ padding: '8px 12px', borderRadius: '9px', border: '1px solid #a7f3d0', background: '#ecfdf5', color: '#047857', fontWeight: 800, fontSize: '0.8rem', cursor: isCloningDevice ? 'not-allowed' : 'pointer', fontFamily: 'Cairo' }}
                  >
                    {isCloningDevice ? '⏳ جاري الاستنساخ...' : '🧬 استنساخ الفرع من الخزنة'}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleRebootDevice(consoleDeviceSn)}
                    style={{ padding: '8px 12px', borderRadius: '9px', border: '1px solid #fde68a', background: '#fffbeb', color: '#b45309', fontWeight: 800, fontSize: '0.8rem', cursor: 'pointer', fontFamily: 'Cairo' }}
                  >
                    🔁 إعادة تشغيل
                  </button>
                </>
              )}
              <button
                type="button"
                disabled={isClearingCommands[consoleDeviceSn]}
                onClick={() => handleClearDeviceCommands(consoleDeviceSn)}
                style={{ padding: '8px 12px', borderRadius: '9px', border: '1px solid #fecdd3', background: '#fff1f2', color: '#be123c', fontWeight: 800, fontSize: '0.8rem', cursor: 'pointer', fontFamily: 'Cairo' }}
              >
                🛑 تفريغ الأوامر المعلقة
              </button>
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '10px' }}>
            <div style={{ background: '#eff6ff', border: '1px solid #bfdbfe', borderRadius: '10px', padding: '12px', textAlign: 'center' }}>
              <div style={{ fontSize: '0.78rem', color: '#1d4ed8', fontWeight: 700 }}>⏳ قيد الانتظار</div>
              <div style={{ fontSize: '1.3rem', fontWeight: 900, color: '#1e3a8a' }}>{commandSummary.PENDING || 0}</div>
            </div>
            <div style={{ background: '#fffbeb', border: '1px solid #fde68a', borderRadius: '10px', padding: '12px', textAlign: 'center' }}>
              <div style={{ fontSize: '0.78rem', color: '#b45309', fontWeight: 700 }}>📡 مُرسل للماكينة</div>
              <div style={{ fontSize: '1.3rem', fontWeight: 900, color: '#92400e' }}>{commandSummary.SENT || 0}</div>
            </div>
            <div style={{ background: '#ecfdf5', border: '1px solid #a7f3d0', borderRadius: '10px', padding: '12px', textAlign: 'center' }}>
              <div style={{ fontSize: '0.78rem', color: '#059669', fontWeight: 700 }}>✅ منفذ بنجاح</div>
              <div style={{ fontSize: '1.3rem', fontWeight: 900, color: '#065f46' }}>{commandSummary.SUCCESS || 0}</div>
            </div>
            <div style={{ background: '#fef2f2', border: '1px solid #fecaca', borderRadius: '10px', padding: '12px', textAlign: 'center' }}>
              <div style={{ fontSize: '0.78rem', color: '#dc2626', fontWeight: 700 }}>❌ فشل / مهلة</div>
              <div style={{ fontSize: '1.3rem', fontWeight: 900, color: '#991b1b' }}>{commandSummary.FAILED || 0}</div>
            </div>
          </div>

          <div style={{ overflowX: 'auto', background: '#ffffff', borderRadius: '12px', border: '1px solid #e2e8f0' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.84rem' }}>
              <thead>
                <tr style={{ background: '#f8fafc', borderBottom: '2px solid #e2e8f0', color: '#475569', textAlign: 'right' }}>
                  <th style={{ padding: '10px' }}>#ID</th>
                  <th style={{ padding: '10px' }}>الماكينة</th>
                  <th style={{ padding: '10px' }}>نوع الأمر</th>
                  <th style={{ padding: '10px' }}>نص الأمر</th>
                  <th style={{ padding: '10px' }}>الحالة</th>
                  <th style={{ padding: '10px' }}>كود الرد</th>
                  <th style={{ padding: '10px' }}>التوقيت</th>
                  <th style={{ padding: '10px', textAlign: 'center' }}>تحكم</th>
                </tr>
              </thead>
              <tbody>
                {deviceCommands.length === 0 ? (
                  <tr>
                    <td colSpan={8} style={{ textAlign: 'center', padding: '30px', color: '#94a3b8' }}>
                      لا توجد أوامر مطابقة في الطابور حالياً.
                    </td>
                  </tr>
                ) : (
                  deviceCommands.map(cmd => {
                    const isOk = cmd.status === 'SUCCESS';
                    const isFail = cmd.status === 'FAILED';
                    const isSent = cmd.status === 'SENT';
                    const isPending = cmd.status === 'PENDING';
                    return (
                      <tr key={cmd.id} style={{ borderBottom: '1px solid #f1f5f9' }}>
                        <td style={{ padding: '10px', fontFamily: 'monospace', fontWeight: 800, color: '#4f46e5' }}>#{cmd.id}</td>
                        <td style={{ padding: '10px', fontFamily: 'monospace', fontSize: '0.78rem' }}>{cmd.device_serial}</td>
                        <td style={{ padding: '10px', fontWeight: 700, color: '#0f172a' }}>{cmd.command_type}</td>
                        <td style={{ padding: '10px', fontFamily: 'monospace', fontSize: '0.76rem', color: '#475569', maxWidth: '280px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', direction: 'ltr' }} title={cmd.command_text}>
                          {String(cmd.command_text || '').slice(0, 80)}
                        </td>
                        <td style={{ padding: '10px' }}>
                          <span style={{
                            padding: '2px 8px',
                            borderRadius: '10px',
                            fontSize: '0.74rem',
                            fontWeight: 800,
                            background: isOk ? '#ecfdf5' : isFail ? '#fef2f2' : isSent ? '#fffbeb' : isPending ? '#eff6ff' : '#f1f5f9',
                            color: isOk ? '#059669' : isFail ? '#dc2626' : isSent ? '#b45309' : isPending ? '#1d4ed8' : '#64748b'
                          }}>
                            {cmd.status}
                          </span>
                        </td>
                        <td style={{ padding: '10px', fontFamily: 'monospace', fontSize: '0.76rem', color: isFail ? '#dc2626' : '#64748b' }} title={cmd.response_payload || ''}>
                          {cmd.response_code !== null && cmd.response_code !== undefined ? `Return=${cmd.response_code}` : '—'}
                        </td>
                        <td style={{ padding: '10px', fontSize: '0.76rem', color: '#64748b' }}>
                          {cmd.acknowledged_at ? new Date(cmd.acknowledged_at).toLocaleTimeString('ar-EG') : (cmd.created_at ? new Date(cmd.created_at).toLocaleTimeString('ar-EG') : '—')}
                        </td>
                        <td style={{ padding: '10px', textAlign: 'center' }}>
                          <div style={{ display: 'flex', gap: '4px', justifyContent: 'center' }}>
                            {(isFail || isSent || cmd.status === 'CANCELLED') && (
                              <button
                                type="button"
                                onClick={() => handleRetryCommand(cmd.id)}
                                style={{ padding: '4px 8px', borderRadius: '6px', border: '1px solid #bfdbfe', background: '#eff6ff', color: '#1d4ed8', fontSize: '0.74rem', fontWeight: 700, cursor: 'pointer', fontFamily: 'Cairo' }}
                              >
                                🔁 إعادة
                              </button>
                            )}
                            {(isPending || isSent) && (
                              <button
                                type="button"
                                onClick={() => handleCancelCommand(cmd.id)}
                                style={{ padding: '4px 8px', borderRadius: '6px', border: '1px solid #fecaca', background: '#fef2f2', color: '#dc2626', fontSize: '0.74rem', fontWeight: 700, cursor: 'pointer', fontFamily: 'Cairo' }}
                              >
                                ✖️ إلغاء
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ── التبويب: مصفوفة التدقيق وكشف التضارب والأكواد ───────────────────── */}
      {activeSubTab === 'auditMatrix' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '18px' }}>
          <div style={{ background: '#fffbeb', border: '1px solid #fde68a', borderRadius: '14px', padding: '16px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
            <div>
              <h4 style={{ margin: 0, color: '#92400e', fontWeight: 800, fontSize: '1rem' }}>
                🔍 مركز كشف ومعالجة تضارب الأكواد ومستخدمي الأجهزة
              </h4>
              <p style={{ margin: '4px 0 0', fontSize: '0.84rem', color: '#78350f' }}>
                يفحص تلقائياً: الأكواد اليتيمة لموظفين محذوفين، الموظفين مكرري الـ PIN على نفس الماكينة، والمستخدمين غير المقترنين بملف HR — مع الحفاظ التام على جميع البصمات والسجلات.
              </p>
            </div>
            <button
              type="button"
              onClick={fetchSyncMatrix}
              disabled={isLoadingSyncMatrix}
              style={{ padding: '9px 16px', borderRadius: '10px', border: '1px solid #f59e0b', background: '#ffffff', color: '#b45309', fontWeight: 800, fontSize: '0.85rem', cursor: 'pointer', fontFamily: 'Cairo' }}
            >
              {isLoadingSyncMatrix ? '⏳ جاري الفحص...' : '🔄 تحديث الفحص الشامل'}
            </button>
          </div>

          {syncMatrix?.summary && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: '10px' }}>
              <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '10px', padding: '12px' }}>
                <div style={{ fontSize: '0.78rem', color: '#64748b', fontWeight: 700 }}>أكواد يتيمة (HR محذوف)</div>
                <div style={{ fontSize: '1.35rem', fontWeight: 900, color: syncMatrix.summary.orphanProfilesCount > 0 ? '#dc2626' : '#059669' }}>
                  {syncMatrix.summary.orphanProfilesCount}
                </div>
              </div>
              <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '10px', padding: '12px' }}>
                <div style={{ fontSize: '0.78rem', color: '#64748b', fontWeight: 700 }}>تكرار PIN لنفس الموظف</div>
                <div style={{ fontSize: '1.35rem', fontWeight: 900, color: syncMatrix.summary.duplicateEmployeePinsCount > 0 ? '#d97706' : '#059669' }}>
                  {syncMatrix.summary.duplicateEmployeePinsCount}
                </div>
              </div>
              <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '10px', padding: '12px' }}>
                <div style={{ fontSize: '0.78rem', color: '#64748b', fontWeight: 700 }}>مستخدمون غير مقترنين</div>
                <div style={{ fontSize: '1.35rem', fontWeight: 900, color: syncMatrix.summary.unlinkedDeviceUsersCount > 0 ? '#0284c7' : '#059669' }}>
                  {syncMatrix.summary.unlinkedDeviceUsersCount}
                </div>
              </div>
              <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '10px', padding: '12px' }}>
                <div style={{ fontSize: '0.78rem', color: '#64748b', fontWeight: 700 }}>قوالب (👆 إصبع | 👤 وجه)</div>
                <div style={{ fontSize: '1.15rem', fontWeight: 900, color: '#0f172a' }}>
                  {syncMatrix.summary.fpTemplates} / {syncMatrix.summary.faceTemplates}
                </div>
              </div>
            </div>
          )}

          {/* 1. الأكواد اليتيمة */}
          {syncMatrix?.orphanProfiles?.length > 0 && (
            <div style={{ background: '#fef2f2', border: '1px solid #fecaca', borderRadius: '14px', padding: '16px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px', flexWrap: 'wrap', gap: '8px' }}>
                <strong style={{ color: '#991b1b', fontSize: '0.94rem' }}>
                  ⚠️ أكواد PIN محجوزة لموظفين غير موجودين في قائمة HR ({syncMatrix.orphanProfiles.length})
                </strong>
                <button
                  type="button"
                  disabled={isCleaningOrphans}
                  onClick={handleCleanupOrphans}
                  style={{ padding: '7px 14px', borderRadius: '8px', background: '#dc2626', color: '#fff', border: 'none', fontWeight: 800, cursor: 'pointer', fontSize: '0.82rem', fontFamily: 'Cairo' }}
                >
                  {isCleaningOrphans ? '⏳ جاري التحرير...' : '🧹 تحرير وأرشفة الأكواد اليتيمة بأمان'}
                </button>
              </div>
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                {syncMatrix.orphanProfiles.map(o => (
                  <span key={o.id} style={{ padding: '4px 10px', borderRadius: '8px', background: '#ffffff', border: '1px solid #fecaca', fontSize: '0.8rem', fontWeight: 700, color: '#991b1b' }}>
                    PIN: {o.device_user_pin} (المعرف السابق: {o.employee_id})
                  </span>
                ))}
              </div>
            </div>
          )}

          {/* 2. تكرار PIN لنفس الموظف */}
          {syncMatrix?.duplicateEmployeePins?.length > 0 && (
            <div style={{ background: '#ffffff', border: '1px solid #fde68a', borderRadius: '14px', padding: '16px' }}>
              <strong style={{ display: 'block', marginBottom: '10px', color: '#b45309', fontSize: '0.94rem' }}>
                🔀 موظفون لديهم أكثر من PIN على نفس الماكينة ({syncMatrix.duplicateEmployeePins.length})
              </strong>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                {syncMatrix.duplicateEmployeePins.map((dup, idx) => (
                  <div key={idx} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px', padding: '10px 12px', borderRadius: '10px', background: '#fffbeb', border: '1px solid #fde68a' }}>
                    <div style={{ fontSize: '0.85rem', color: '#78350f' }}>
                      <strong>{dup.employee_name}</strong> (كود HR: <code>{dup.employee_code || '—'}</code>) على جهاز <strong>{dup.device_name || dup.device_serial}</strong> — الأكواد المسجلة: {dup.pins.map(p => `#${p.pin} (${p.display_name})`).join(' ، ')}
                    </div>
                    {dup.employee_code && (
                      <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                        {dup.pins.filter(p => String(p.pin) !== String(dup.employee_code)).map(oldP => (
                          <button
                            key={oldP.pin}
                            type="button"
                            onClick={() => handleBindDeviceUser(dup.device_serial, oldP.pin, dup.employee_id, true)}
                            style={{ padding: '5px 10px', borderRadius: '7px', background: '#d97706', color: '#fff', border: 'none', fontWeight: 800, fontSize: '0.78rem', cursor: 'pointer', fontFamily: 'Cairo' }}
                          >
                            🔗 دمج PIN {oldP.pin} ➔ {dup.employee_code}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* 3. مستخدمون غير مقترنين على الماكينات */}
          {syncMatrix?.unlinkedDeviceUsers?.length > 0 && (
            <div style={{ background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '14px', padding: '16px' }}>
              <strong style={{ display: 'block', marginBottom: '10px', color: '#0f172a', fontSize: '0.94rem' }}>
                👤 مستخدمو الماكينات غير المقترنين بملف HR ({syncMatrix.unlinkedDeviceUsers.length})
              </strong>
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.84rem' }}>
                  <thead>
                    <tr style={{ background: '#f8fafc', borderBottom: '2px solid #e2e8f0', textAlign: 'right', color: '#475569' }}>
                      <th style={{ padding: '10px' }}>PIN</th>
                      <th style={{ padding: '10px' }}>الاسم على الماكينة</th>
                      <th style={{ padding: '10px' }}>الماكينة / الفرع</th>
                      <th style={{ padding: '10px' }}>ربط بموظف HR</th>
                      <th style={{ padding: '10px', textAlign: 'center' }}>إجراء</th>
                    </tr>
                  </thead>
                  <tbody>
                    {syncMatrix.unlinkedDeviceUsers.map(u => {
                      const rowKey = `${u.device_serial}_${u.device_user_pin}`;
                      const chosenEmp = bindSelections[rowKey] || '';
                      return (
                        <tr key={rowKey} style={{ borderBottom: '1px solid #f1f5f9' }}>
                          <td style={{ padding: '10px', fontFamily: 'monospace', fontWeight: 800, color: '#0284c7' }}>{u.device_user_pin}</td>
                          <td style={{ padding: '10px', fontWeight: 700 }}>{u.display_name}</td>
                          <td style={{ padding: '10px', color: '#64748b' }}>{u.device_name || u.device_serial} ({u.branch_name || '—'})</td>
                          <td style={{ padding: '10px' }}>
                            <select
                              value={chosenEmp}
                              onChange={(e) => setBindSelections(prev => ({ ...prev, [rowKey]: e.target.value }))}
                              style={{ padding: '6px 10px', borderRadius: '8px', border: '1px solid #cbd5e1', fontFamily: 'Cairo', fontSize: '0.82rem', maxWidth: '240px' }}
                            >
                              <option value="">-- اختر الموظف من HR --</option>
                              {employees.map(emp => (
                                <option key={emp.id} value={emp.id}>{emp.name} ({emp.code || emp.id})</option>
                              ))}
                            </select>
                          </td>
                          <td style={{ padding: '10px', textAlign: 'center' }}>
                            <div style={{ display: 'flex', gap: '6px', justifyContent: 'center' }}>
                              <button
                                type="button"
                                disabled={!chosenEmp || isBindingUser}
                                onClick={() => handleBindDeviceUser(u.device_serial, u.device_user_pin, chosenEmp, true)}
                                style={{ padding: '5px 10px', borderRadius: '7px', background: chosenEmp ? '#0284c7' : '#cbd5e1', color: '#fff', border: 'none', fontWeight: 700, fontSize: '0.78rem', cursor: chosenEmp ? 'pointer' : 'not-allowed', fontFamily: 'Cairo' }}
                              >
                                🔗 ربط ودمج
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setSelectedDeviceSnForUsers(u.device_serial);
                                  handleOpenDeleteUserModal(u);
                                }}
                                style={{ padding: '5px 10px', borderRadius: '7px', background: '#fef2f2', color: '#dc2626', border: '1px solid #fecaca', fontWeight: 700, fontSize: '0.78rem', cursor: 'pointer', fontFamily: 'Cairo' }}
                              >
                                🗑️ مسح
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* 4. منتهية خدمتهم ما زالوا نشطين */}
          {syncMatrix?.terminatedOnDevices?.length > 0 && (
            <div style={{ background: '#fff1f2', border: '1px solid #fecdd3', borderRadius: '14px', padding: '16px' }}>
              <strong style={{ display: 'block', marginBottom: '10px', color: '#be123c', fontSize: '0.94rem' }}>
                🚫 موظفون منتهية خدمتهم ما زالوا نشطين على الأجهزة ({syncMatrix.terminatedOnDevices.length})
              </strong>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                {syncMatrix.terminatedOnDevices.map((u, idx) => (
                  <div key={idx} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: '#fff', padding: '8px 12px', borderRadius: '8px', border: '1px solid #fecdd3' }}>
                    <span style={{ fontSize: '0.84rem', fontWeight: 700 }}>
                      {u.display_name} (PIN: {u.device_user_pin}) — {u.device_name || u.device_serial}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedDeviceSnForUsers(u.device_serial);
                        handleOpenDeleteUserModal(u);
                      }}
                      style={{ padding: '5px 10px', borderRadius: '7px', background: '#dc2626', color: '#fff', border: 'none', fontWeight: 700, fontSize: '0.78rem', cursor: 'pointer', fontFamily: 'Cairo' }}
                    >
                      🗑️ مسح من الماكينة
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* ── Modal 0: نافذة تحميل ملفات الفلاشة USB وضبط الجهاز السريع ────────────── */}
      {showUsbConfigModal && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(15, 23, 42, 0.65)',
            backdropFilter: 'blur(5px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 9999,
            padding: '20px'
          }}
        >
          <div
            style={{
              background: '#ffffff',
              borderRadius: '20px',
              padding: '26px',
              width: '100%',
              maxWidth: '640px',
              maxHeight: '90vh',
              overflowY: 'auto',
              boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.25)',
              direction: 'rtl'
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', borderBottom: '1px solid #f1f5f9', paddingBottom: '12px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <span style={{ fontSize: '26px' }}>💾</span>
                <div>
                  <h3 style={{ margin: 0, fontSize: '1.2rem', fontWeight: 800, color: '#0f172a' }}>
                    تهيئة ماكينة البصمة بملف الفلاشة USB أو الضبط السريع
                  </h3>
                  <p style={{ margin: '3px 0 0', fontSize: '0.82rem', color: '#64748b' }}>
                    الماكينة: <strong>{selectedDeviceSnForUsers}</strong> | خادم السحابة المعتمد: <strong>169.58.214.20:5000</strong>
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowUsbConfigModal(false)}
                style={{ background: 'none', border: 'none', fontSize: '20px', cursor: 'pointer', color: '#94a3b8' }}
              >
                ✕
              </button>
            </div>

            {/* الخيار 1: تحميل ملفات الفلاشة مباشرة */}
            <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '14px', padding: '18px', marginBottom: '18px' }}>
              <h4 style={{ margin: '0 0 10px', fontSize: '0.96rem', color: '#1e293b', fontWeight: 800 }}>
                📁 الخيار الأول: تنزيل ملفات الفلاشة الجاهزة (Plug & Play)
              </h4>
              <p style={{ margin: '0 0 14px', fontSize: '0.84rem', color: '#475569', lineHeight: '1.6' }}>
                قم بتنزيل الملفات التالية وضعها في الفلاشة مباشرة (Root Directory)، ثم وصّلها بالماكينة واستورد التهيئة:
              </p>

              <div style={{ background: '#ecfdf5', border: '1px solid #a7f3d0', borderRadius: '10px', padding: '10px 14px', marginBottom: '14px', display: 'flex', alignItems: 'center', gap: '8px' }}>
                <span style={{ fontSize: '18px' }}>✅</span>
                <span style={{ fontSize: '0.85rem', fontWeight: 700, color: '#065f46' }}>
                  تم تسجيل الماكينة تلقائياً في قاعدة بيانات النظام والسحابة بحالة جاهزية للربط (Configured & Registered).
                </span>
              </div>

              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginBottom: '14px' }}>
                <button
                  type="button"
                  onClick={handleDownloadAllUsbFiles}
                  style={{
                    padding: '8px 16px',
                    borderRadius: '8px',
                    background: 'linear-gradient(135deg, #4f46e5 0%, #3b82f6 100%)',
                    color: '#ffffff',
                    border: 'none',
                    fontWeight: 800,
                    fontSize: '0.84rem',
                    cursor: 'pointer',
                    fontFamily: 'Cairo',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '6px',
                    boxShadow: '0 2px 8px rgba(79, 70, 229, 0.3)'
                  }}
                >
                  📦 تنزيل حزمة الملفات بالكامل (5 ملفات دفعة واحدة)
                </button>

                <button
                  type="button"
                  onClick={() => handleDownloadUsbFile('zkhost.cfg', usbConfigData?.files?.['zkhost.cfg'] || `[ADMS_SERVER]\r\nServerURL=http://169.58.214.20:5000\r\nServerIP=169.58.214.20\r\nServerPort=5000\r\nServerPath=/iclock/cdata\r\nPushEnabled=1\r\nDeviceSerial=${selectedDeviceSnForUsers}\r\nHeartbeatInterval=5\r\n`)}
                  style={{
                    padding: '8px 12px',
                    borderRadius: '8px',
                    background: '#0284c7',
                    color: '#ffffff',
                    border: 'none',
                    fontWeight: 700,
                    fontSize: '0.8rem',
                    cursor: 'pointer',
                    fontFamily: 'Cairo'
                  }}
                >
                  📥 zkhost.cfg
                </button>

                <button
                  type="button"
                  onClick={() => handleDownloadUsbFile('sys.cfg', usbConfigData?.files?.['sys.cfg'] || `ServerIP=169.58.214.20\r\nServerPort=5000\r\nDeviceSerial=${selectedDeviceSnForUsers}\r\nPushProtocol=ADMS\r\n`)}
                  style={{
                    padding: '8px 12px',
                    borderRadius: '8px',
                    background: '#059669',
                    color: '#ffffff',
                    border: 'none',
                    fontWeight: 700,
                    fontSize: '0.8rem',
                    cursor: 'pointer',
                    fontFamily: 'Cairo'
                  }}
                >
                  📥 sys.cfg
                </button>

                <button
                  type="button"
                  onClick={() => handleDownloadUsbFile('options.cfg', usbConfigData?.files?.['options.cfg'] || `~DeviceLogo=1\r\nDisplayLogo=1\r\nServerIP=169.58.214.20\r\nServerPort=5000\r\nPushServerIP=169.58.214.20\r\nPushServerPort=5000\r\nPushServerPath=/iclock/cdata\r\nPushProtocol=ADMS\r\n`)}
                  style={{
                    padding: '8px 12px',
                    borderRadius: '8px',
                    background: '#d97706',
                    color: '#ffffff',
                    border: 'none',
                    fontWeight: 700,
                    fontSize: '0.8rem',
                    cursor: 'pointer',
                    fontFamily: 'Cairo'
                  }}
                >
                  📥 options.cfg
                </button>

                <button
                  type="button"
                  onClick={() => handleDownloadUsbFile('adms_config.ini', usbConfigData?.files?.['adms_config.ini'] || `[ADMS_SERVER]\r\nServerURL=http://169.58.214.20:5000\r\nServerIP=169.58.214.20\r\nServerPort=5000\r\nServerPath=/iclock/cdata\r\nPushEnabled=1\r\nDeviceSerial=${selectedDeviceSnForUsers}\r\nHeartbeatInterval=5\r\n`)}
                  style={{
                    padding: '8px 12px',
                    borderRadius: '8px',
                    background: '#7c3aed',
                    color: '#ffffff',
                    border: 'none',
                    fontWeight: 700,
                    fontSize: '0.8rem',
                    cursor: 'pointer',
                    fontFamily: 'Cairo'
                  }}
                >
                  📥 adms_config.ini
                </button>

                <button
                  type="button"
                  onClick={() => handleDownloadUsbFile('COMM.CFG', usbConfigData?.files?.['COMM.CFG'] || `[COMM]\r\nIPAddress=192.168.1.201\r\nNetMask=255.255.255.0\r\nGATEIPAddress=192.168.1.1\r\nServerIP=169.58.214.20\r\nServerPort=5000\r\n`)}
                  style={{
                    padding: '8px 12px',
                    borderRadius: '8px',
                    background: '#475569',
                    color: '#ffffff',
                    border: 'none',
                    fontWeight: 700,
                    fontSize: '0.8rem',
                    cursor: 'pointer',
                    fontFamily: 'Cairo'
                  }}
                >
                  📥 COMM.CFG
                </button>
              </div>

              <div style={{ fontSize: '0.82rem', color: '#64748b', background: '#ffffff', padding: '10px 14px', borderRadius: '8px', border: '1px solid #e2e8f0', lineHeight: '1.6' }}>
                📌 <strong>طريقة التشغيل على الماكينة:</strong><br />
                1. انسخ الملفات لفلاشة مفرمتة <strong>FAT32</strong>.<br />
                2. وصّل الفلاشة بمنفذ USB في ماكينة البصمة ZKTeco.<br />
                3. من قائمة الماكينة (M/OK) ➔ اختر <strong>إدارة USB (USB Mgt)</strong> ➔ <strong>استيراد التهيئة (Upload Data/Config)</strong>.
              </div>
            </div>

            {/* الخيار 2: الضبط اليدوي على الشاشة في 30 ثانية (الأسهل والأسرع) */}
            <div style={{ background: '#eff6ff', border: '1px solid #bfdbfe', borderRadius: '14px', padding: '18px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                <h4 style={{ margin: 0, fontSize: '0.96rem', color: '#1e40af', fontWeight: 800 }}>
                  ⚡ الخيار الثاني: الضبط من شاشة الماكينة في 30 ثانية (موصى به)
                </h4>
              </div>
              <p style={{ margin: '0 0 12px', fontSize: '0.84rem', color: '#1e3a8a', lineHeight: '1.6' }}>
                لا تحتاج لفلاشة! يمكنك إدخال بيانات السحابة مباشرة على شاشة الماكينة بضغطة زر:
              </p>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '10px', marginBottom: '14px' }}>
                <div style={{ background: '#ffffff', padding: '10px 14px', borderRadius: '10px', border: '1px solid #cbd5e1' }}>
                  <div style={{ fontSize: '0.78rem', color: '#64748b', fontWeight: 700 }}>عنوان الخادم (Server IP / Domain)</div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '4px' }}>
                    <code style={{ fontSize: '0.92rem', fontWeight: 800, color: '#0f172a' }}>169.58.214.20</code>
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard.writeText('169.58.214.20');
                        showToast?.('📋 تم نسخ عنوان السيرفر');
                      }}
                      style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: '0.85rem' }}
                      title="نسخ"
                    >
                      📋
                    </button>
                  </div>
                </div>

                <div style={{ background: '#ffffff', padding: '10px 14px', borderRadius: '10px', border: '1px solid #cbd5e1' }}>
                  <div style={{ fontSize: '0.78rem', color: '#64748b', fontWeight: 700 }}>المنفذ (Server Port)</div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '4px' }}>
                    <code style={{ fontSize: '0.92rem', fontWeight: 800, color: '#0f172a' }}>5000</code>
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard.writeText('5000');
                        showToast?.('📋 تم نسخ المنفذ');
                      }}
                      style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: '0.85rem' }}
                      title="نسخ"
                    >
                      📋
                    </button>
                  </div>
                </div>
              </div>

              <div style={{ fontSize: '0.82rem', color: '#1e3a8a', lineHeight: '1.7' }}>
                <strong>الخطوات من أزرار الماكينة:</strong><br />
                1. اضغط <strong>M/OK</strong> ➔ ادخل على <strong>الاتصال (Comm.)</strong> ➔ <strong>خادم السحابة (Cloud Server / ADMS)</strong>.<br />
                2. فعّل خيار <strong>Enable Cloud Server = ON</strong>.<br />
                3. اكتب عنوان الخادم: <strong>169.58.214.20</strong> والمنفذ: <strong>5000</strong> (أو المنفذ <strong>80</strong>).<br />
                4. ارجع للشاشة الرئيسية، ستظهر علامة الكرة الأرضية أو السحابة خضراء 🌐 وتتصل الماكينة فوراً بالنظام!
              </div>
            </div>

            <div style={{ marginTop: '20px', textAlign: 'left' }}>
              <button
                type="button"
                onClick={() => setShowUsbConfigModal(false)}
                style={{
                  padding: '9px 20px',
                  borderRadius: '10px',
                  background: '#f1f5f9',
                  border: '1px solid #cbd5e1',
                  color: '#475569',
                  fontWeight: 700,
                  fontSize: '0.88rem',
                  cursor: 'pointer',
                  fontFamily: 'Cairo'
                }}
              >
                إغلاق
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Modal 1: نافذة إضافة جهاز بصمة جديد يدوياً ───────────────────────── */}
      {showAddDeviceModal && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(15, 23, 42, 0.6)',
            backdropFilter: 'blur(4px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 9999,
            padding: '20px'
          }}
        >
          <div
            style={{
              background: '#ffffff',
              borderRadius: '16px',
              padding: '24px',
              width: '100%',
              maxWidth: '480px',
              boxShadow: '0 20px 40px rgba(0, 0, 0, 0.2)',
              direction: 'rtl'
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', borderBottom: '1px solid #f1f5f9', paddingBottom: '12px' }}>
              <h3 style={{ margin: 0, fontSize: '1.2rem', fontWeight: 800, color: '#0f172a' }}>
                ➕ إضافة جهاز بصمة جديد
              </h3>
              <button
                type="button"
                onClick={() => setShowAddDeviceModal(false)}
                style={{ background: 'none', border: 'none', fontSize: '18px', cursor: 'pointer', color: '#94a3b8' }}
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleAddNewDevice} style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
              <div>
                <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 700, color: '#475569', marginBottom: '6px' }}>
                  اسم الجهاز (توصيف اختياري):
                </label>
                <input
                  type="text"
                  value={newDeviceName}
                  onChange={(e) => setNewDeviceName(e.target.value)}
                  placeholder="مثال: جهاز بصمة فرع المروة"
                  style={{
                    width: '100%',
                    padding: '10px 12px',
                    borderRadius: '10px',
                    border: '1px solid #cbd5e1',
                    fontSize: '0.9rem',
                    fontFamily: 'Cairo'
                  }}
                />
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 700, color: '#475569', marginBottom: '6px' }}>
                  الرقم التسلسلي (Serial Number) <span style={{ color: '#ef4444' }}>*</span>:
                </label>
                <input
                  type="text"
                  required
                  value={newDeviceSerial}
                  onChange={(e) => setNewDeviceSerial(e.target.value)}
                  placeholder="مثال: EUF7242701836"
                  style={{
                    width: '100%',
                    padding: '10px 12px',
                    borderRadius: '10px',
                    border: '1px solid #cbd5e1',
                    fontSize: '0.95rem',
                    fontFamily: 'monospace',
                    fontWeight: 700
                  }}
                />
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 700, color: '#475569', marginBottom: '6px' }}>
                  الفرع التابع له الجهاز:
                </label>
                <select
                  value={newDeviceBranchId}
                  onChange={(e) => setNewDeviceBranchId(e.target.value)}
                  style={{
                    width: '100%',
                    padding: '10px 12px',
                    borderRadius: '10px',
                    border: '1px solid #cbd5e1',
                    fontFamily: 'Cairo',
                    fontWeight: 700,
                    fontSize: '0.9rem'
                  }}
                >
                  <option value="">-- اختر الفرع --</option>
                  {branches.map(b => (
                    <option key={b.id} value={b.id}>{b.name}</option>
                  ))}
                </select>
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 700, color: '#475569', marginBottom: '6px' }}>
                  نوع وطراز الجهاز:
                </label>
                <select
                  value={newDeviceType}
                  onChange={(e) => setNewDeviceType(e.target.value)}
                  style={{
                    width: '100%',
                    padding: '10px 12px',
                    borderRadius: '10px',
                    border: '1px solid #cbd5e1',
                    fontFamily: 'Cairo',
                    fontWeight: 700,
                    fontSize: '0.9rem'
                  }}
                >
                  <option value="MB20">ZKTeco MB20 (إصبع + وجه)</option>
                  <option value="K40">ZKTeco K40 / IN01</option>
                  <option value="SilkFP">ZKTeco SilkFP / Live20R</option>
                  <option value="Other">جهاز بصمة شبكي آخر (ADMS)</option>
                </select>
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 700, color: '#475569', marginBottom: '6px' }}>
                  عنوان IP المحلي بالفرع (اختياري):
                </label>
                <input
                  type="text"
                  value={newDeviceIp}
                  onChange={(e) => setNewDeviceIp(e.target.value)}
                  placeholder="مثال: 192.168.1.3"
                  style={{
                    width: '100%',
                    padding: '10px 12px',
                    borderRadius: '10px',
                    border: '1px solid #cbd5e1',
                    fontSize: '0.9rem',
                    fontFamily: 'monospace'
                  }}
                />
              </div>

              <div style={{ display: 'flex', gap: '10px', marginTop: '10px' }}>
                <button
                  type="submit"
                  style={{
                    flex: 1,
                    padding: '12px',
                    borderRadius: '10px',
                    background: 'linear-gradient(135deg, #0284c7 0%, #0369a1 100%)',
                    color: '#ffffff',
                    border: 'none',
                    fontWeight: 800,
                    fontSize: '0.95rem',
                    cursor: 'pointer',
                    fontFamily: 'Cairo'
                  }}
                >
                  💾 حفظ الجهاز
                </button>
                <button
                  type="button"
                  onClick={() => setShowAddDeviceModal(false)}
                  style={{
                    padding: '12px 18px',
                    borderRadius: '10px',
                    background: '#f8fafc',
                    color: '#64748b',
                    border: '1px solid #cbd5e1',
                    fontWeight: 700,
                    cursor: 'pointer',
                    fontFamily: 'Cairo'
                  }}
                >
                  إلغاء
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ── Modal 2: نافذة إعدادات وأوامر الجهاز المتقدمة ───────────────────────── */}
      {selectedDeviceForManage && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(15, 23, 42, 0.6)',
            backdropFilter: 'blur(4px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 9999,
            padding: '20px'
          }}
        >
          <div
            style={{
              background: '#ffffff',
              borderRadius: '16px',
              padding: '24px',
              width: '100%',
              maxWidth: '520px',
              boxShadow: '0 20px 40px rgba(0, 0, 0, 0.2)',
              direction: 'rtl'
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', borderBottom: '1px solid #f1f5f9', paddingBottom: '12px' }}>
              <div>
                <h3 style={{ margin: '0 0 4px', fontSize: '1.2rem', fontWeight: 800, color: '#0f172a' }}>
                  ⚙️ إعدادات وأوامر ماكينة البصمة
                </h3>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                  <span style={{ fontSize: '0.8rem', color: '#64748b', fontFamily: 'monospace' }}>
                    السيريال: {selectedDeviceForManage.serial_number}
                  </span>
                  {(selectedDeviceForManage.company_name || selectedDeviceForManage.companyName) && (
                    <span style={{
                      fontSize: '0.72rem',
                      padding: '2px 8px',
                      borderRadius: '6px',
                      background: '#f0fdf4',
                      color: '#166534',
                      border: '1px solid #bbf7d0',
                      fontWeight: 700
                    }}>
                      المؤسسة: {selectedDeviceForManage.company_name || selectedDeviceForManage.companyName}
                    </span>
                  )}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedDeviceForManage(null)}
                style={{ background: 'none', border: 'none', fontSize: '18px', cursor: 'pointer', color: '#94a3b8' }}
              >
                ✕
              </button>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '14px', marginBottom: '18px' }}>
              <div>
                <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 700, color: '#475569', marginBottom: '6px' }}>
                  اسم الجهاز في المنظومة:
                </label>
                <input
                  type="text"
                  value={editDeviceName}
                  onChange={(e) => setEditDeviceName(e.target.value)}
                  style={{
                    width: '100%',
                    padding: '10px 12px',
                    borderRadius: '10px',
                    border: '1px solid #cbd5e1',
                    fontSize: '0.9rem',
                    fontFamily: 'Cairo'
                  }}
                />
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 700, color: '#475569', marginBottom: '6px' }}>
                  الفرع المخصص:
                </label>
                <select
                  value={editDeviceBranchId}
                  onChange={(e) => setEditDeviceBranchId(e.target.value)}
                  style={{
                    width: '100%',
                    padding: '10px 12px',
                    borderRadius: '10px',
                    border: '1px solid #cbd5e1',
                    fontFamily: 'Cairo',
                    fontWeight: 700,
                    fontSize: '0.9rem'
                  }}
                >
                  <option value="">-- اختر الفرع --</option>
                  {branches.map(b => (
                    <option key={b.id} value={b.id}>{b.name}</option>
                  ))}
                </select>
              </div>

              <button
                type="button"
                onClick={handleSaveDeviceSettings}
                style={{
                  padding: '10px',
                  borderRadius: '10px',
                  background: '#0284c7',
                  color: '#ffffff',
                  border: 'none',
                  fontWeight: 800,
                  cursor: 'pointer',
                  fontFamily: 'Cairo'
                }}
              >
                💾 حفظ الاسم والفرع
              </button>
            </div>

            {/* قسم الأوامر المباشرة عن بُعد */}
            <div style={{ borderTop: '1px solid #f1f5f9', paddingTop: '16px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
              <strong style={{ fontSize: '0.9rem', color: '#0f172a' }}>
                🚀 أوامر التحكم الفوري عن بُعد (Remote Commands):
              </strong>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
                <button
                  type="button"
                  disabled={isPushingUsers}
                  onClick={() => handlePushUsersToDevice(selectedDeviceForManage.serial_number, 'branch')}
                  style={{
                    padding: '10px 8px',
                    borderRadius: '8px',
                    background: '#ecfdf5',
                    color: '#059669',
                    border: '1px solid #a7f3d0',
                    fontWeight: 700,
                    fontSize: '0.8rem',
                    cursor: isPushingUsers ? 'not-allowed' : 'pointer',
                    fontFamily: 'Cairo'
                  }}
                >
                  📤 ترحيل موظفي الفرع
                </button>
                <button
                  type="button"
                  disabled={isPushingUsers}
                  onClick={() => handlePushUsersToDevice(selectedDeviceForManage.serial_number, 'all')}
                  style={{
                    padding: '10px 8px',
                    borderRadius: '8px',
                    background: '#f0fdf4',
                    color: '#166534',
                    border: '1px solid #86efac',
                    fontWeight: 700,
                    fontSize: '0.8rem',
                    cursor: isPushingUsers ? 'not-allowed' : 'pointer',
                    fontFamily: 'Cairo'
                  }}
                >
                  🌐 ترحيل كل الموظفين
                </button>
              </div>

              <button
                type="button"
                onClick={() => handlePullTemplates(selectedDeviceForManage.serial_number)}
                style={{
                  width: '100%',
                  padding: '9px 12px',
                  borderRadius: '8px',
                  background: '#f5f3ff',
                  color: '#7c3aed',
                  border: '1px solid #ddd6fe',
                  fontWeight: 700,
                  fontSize: '0.82rem',
                  cursor: 'pointer',
                  fontFamily: 'Cairo'
                }}
              >
                📥 سحب كافة قوالب البصمات المسجلة من الماكينة للخزنة السحابية
              </button>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
                <button
                  type="button"
                  onClick={() => handleSyncTime(selectedDeviceForManage.serial_number)}
                  style={{
                    padding: '9px 8px',
                    borderRadius: '8px',
                    background: '#f0f9ff',
                    color: '#0284c7',
                    border: '1px solid #bae6fd',
                    fontWeight: 700,
                    fontSize: '0.8rem',
                    cursor: 'pointer',
                    fontFamily: 'Cairo'
                  }}
                >
                  🕒 مزامنة التوقيت الذري
                </button>
                <button
                  type="button"
                  onClick={() => handleRebootDevice(selectedDeviceForManage.serial_number)}
                  style={{
                    padding: '9px 8px',
                    borderRadius: '8px',
                    background: '#fffbeb',
                    color: '#d97706',
                    border: '1px solid #fde68a',
                    fontWeight: 700,
                    fontSize: '0.8rem',
                    cursor: 'pointer',
                    fontFamily: 'Cairo'
                  }}
                >
                  🔄 إعادة تشغيل الماكينة
                </button>
              </div>

              <button
                type="button"
                disabled={isClearingCommands[selectedDeviceForManage.serial_number]}
                onClick={() => handleClearDeviceCommands(selectedDeviceForManage.serial_number)}
                style={{
                  width: '100%',
                  padding: '9px 12px',
                  borderRadius: '8px',
                  background: '#fff1f2',
                  color: '#e11d48',
                  border: '1px solid #fecdd3',
                  fontWeight: 800,
                  fontSize: '0.82rem',
                  cursor: isClearingCommands[selectedDeviceForManage.serial_number] ? 'not-allowed' : 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '8px',
                  fontFamily: 'Cairo',
                  boxShadow: '0 1px 3px rgba(225, 29, 72, 0.08)'
                }}
              >
                <span>🛑</span>
                {isClearingCommands[selectedDeviceForManage.serial_number] ? 'جاري إلغاء الأوامر وفك التعليق...' : 'إلغاء أي أمر معلق وتفريغ طابور الماكينة (Unblock)'}
              </button>

              <div style={{ display: 'flex', gap: '8px', marginTop: '6px' }}>
                <button
                  type="button"
                  onClick={() => handleClearDeviceLogs(selectedDeviceForManage.serial_number)}
                  style={{
                    flex: 1,
                    padding: '8px',
                    borderRadius: '8px',
                    background: '#fef2f2',
                    color: '#b91c1c',
                    border: '1px solid #fecaca',
                    fontWeight: 700,
                    fontSize: '0.78rem',
                    cursor: 'pointer',
                    fontFamily: 'Cairo'
                  }}
                >
                  🧹 مسح سجلات الحركات القديمة
                </button>
                <button
                  type="button"
                  onClick={() => handleDeleteDevice(selectedDeviceForManage.serial_number)}
                  style={{
                    padding: '8px 12px',
                    borderRadius: '8px',
                    background: '#fee2e2',
                    color: '#dc2626',
                    border: '1px solid #fca5a5',
                    fontWeight: 700,
                    fontSize: '0.78rem',
                    cursor: 'pointer',
                    fontFamily: 'Cairo'
                  }}
                >
                  🗑️ حذف الجهاز
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ── Modal 4: نافذة تعديل مستخدم الماكينة وصلاحياته ─────────────────── */}
      {editingDeviceUser && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(15, 23, 42, 0.6)',
            backdropFilter: 'blur(4px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 9999,
            padding: '20px'
          }}
        >
          <div
            style={{
              background: '#ffffff',
              borderRadius: '16px',
              padding: '24px',
              width: '100%',
              maxWidth: '480px',
              boxShadow: '0 20px 40px rgba(0, 0, 0, 0.2)',
              direction: 'rtl'
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', borderBottom: '1px solid #f1f5f9', paddingBottom: '12px' }}>
              <h3 style={{ margin: 0, fontSize: '1.15rem', fontWeight: 800, color: '#0f172a' }}>
                ✏️ تعديل بيانات وصلاحيات المستخدم على الماكينة
              </h3>
              <button
                type="button"
                onClick={() => setEditingDeviceUser(null)}
                style={{ background: 'none', border: 'none', fontSize: '18px', cursor: 'pointer', color: '#94a3b8' }}
              >
                ✕
              </button>
            </div>

            {(() => {
              const isPinChanged = Boolean(
                editingDeviceUser.originalPin &&
                String(editingDeviceUser.pin || '').trim() !== String(editingDeviceUser.originalPin || '').trim()
              );

              const conflictUser = deviceUsers.find(u =>
                String(u.device_user_pin || '').trim() === String(editingDeviceUser.pin || '').trim() &&
                String(u.device_user_pin || '').trim() !== String(editingDeviceUser.originalPin || '').trim()
              );

              const linkedEmp = employees.find(e =>
                String(e.id) === String(editingDeviceUser.employeeId) ||
                String(e.code) === String(editingDeviceUser.originalPin) ||
                String(e.code) === String(editingDeviceUser.pin)
              );

              return (
                <form onSubmit={handleSaveDeviceUserEdit} style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
                      <label style={{ fontSize: '0.85rem', fontWeight: 700, color: '#475569' }}>
                        رقم الـ PIN على الماكينة:
                      </label>
                      {isPinChanged ? (
                        <span style={{ fontSize: '0.72rem', fontWeight: 800, padding: '2px 8px', borderRadius: '12px', background: '#fef3c7', color: '#b45309', border: '1px solid #fde68a' }}>
                          🔄 ترحيل ذري: ({editingDeviceUser.originalPin}) ➔ ({editingDeviceUser.pin})
                        </span>
                      ) : (
                        <span style={{ fontSize: '0.72rem', fontWeight: 700, color: '#0284c7' }}>
                          قابل للتعديل والترحيل العتادي
                        </span>
                      )}
                    </div>

                    <input
                      type="text"
                      inputMode="numeric"
                      required
                      value={editingDeviceUser.pin || ''}
                      onChange={(e) => {
                        const val = e.target.value.replace(/\D/g, '');
                        setEditingDeviceUser({ ...editingDeviceUser, pin: val });
                      }}
                      placeholder="أدخل رقم الـ PIN الجديد"
                      style={{
                        width: '100%',
                        padding: '10px 12px',
                        borderRadius: '10px',
                        border: conflictUser ? '2px solid #ef4444' : isPinChanged ? '2px solid #0284c7' : '1px solid #cbd5e1',
                        background: conflictUser ? '#fef2f2' : '#ffffff',
                        fontSize: '1rem',
                        fontFamily: 'monospace',
                        fontWeight: 800,
                        color: conflictUser ? '#b91c1c' : '#0f172a'
                      }}
                    />

                    {/* كاشف التضارب اللحظي (Zero-Collision Realtime Validator) */}
                    {conflictUser && (
                      <div style={{ marginTop: '6px', padding: '6px 10px', borderRadius: '8px', background: '#fef2f2', border: '1px solid #fecaca', color: '#dc2626', fontSize: '0.78rem', fontWeight: 700, display: 'flex', alignItems: 'center', gap: '6px' }}>
                        <span>⚠️ تنبيه تضارب: الرقم ({editingDeviceUser.pin}) محجوز حالياً للمستخدم <strong>({conflictUser.display_name})</strong> على هذه الماكينة!</span>
                      </div>
                    )}

                    {/* زر المطابقة السحرية بكود الموظف الإداري في HR (1-Click HR Code Match) */}
                    {linkedEmp && linkedEmp.code && String(linkedEmp.code).trim() !== String(editingDeviceUser.pin || '').trim() && (
                      <div style={{ marginTop: '6px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '6px' }}>
                        <button
                          type="button"
                          onClick={() => setEditingDeviceUser({ ...editingDeviceUser, pin: String(linkedEmp.code).trim() })}
                          style={{
                            padding: '4px 10px',
                            borderRadius: '7px',
                            background: '#ecfdf5',
                            border: '1px solid #a7f3d0',
                            color: '#059669',
                            fontSize: '0.78rem',
                            fontWeight: 800,
                            cursor: 'pointer',
                            fontFamily: 'Cairo',
                            display: 'flex',
                            alignItems: 'center',
                            gap: '5px'
                          }}
                        >
                          <span>⚡ مطابقة مع كود الموظف بالسيستم (كود: {linkedEmp.code})</span>
                        </button>
                        <span style={{ fontSize: '0.75rem', color: '#64748b' }}>
                          ملف: {linkedEmp.name}
                        </span>
                      </div>
                    )}
                  </div>

                  <div>
                    <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 700, color: '#475569', marginBottom: '6px' }}>
                      الاسم المعروض على شاشة الماكينة:
                    </label>
                    <input
                      type="text"
                      required
                      value={editingDeviceUser.name || ''}
                      onChange={(e) => setEditingDeviceUser({ ...editingDeviceUser, name: e.target.value })}
                      style={{ width: '100%', padding: '10px 12px', borderRadius: '10px', border: '1px solid #cbd5e1', fontSize: '0.9rem', fontFamily: 'Cairo', fontWeight: 700 }}
                    />
                  </div>

                  <div>
                    <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 700, color: '#475569', marginBottom: '6px' }}>
                      مستوى الصلاحية على الماكينة:
                    </label>
                    <select
                      value={editingDeviceUser.privilege || 0}
                      onChange={(e) => setEditingDeviceUser({ ...editingDeviceUser, privilege: Number(e.target.value) })}
                      style={{ width: '100%', padding: '10px 12px', borderRadius: '10px', border: '1px solid #cbd5e1', fontSize: '0.9rem', fontFamily: 'Cairo', fontWeight: 700, background: '#ffffff' }}
                    >
                      <option value={0}>👤 مستخدم عادي (Normal User - لا يفتح القائمة)</option>
                      <option value={6}>👔 مشرف فرع (Manager - صلاحيات محدودة)</option>
                      <option value={14}>🛡️ سوبر أدمن (Super Admin - يفتح قائمة الجهاز بالكامل)</option>
                    </select>
                  </div>

                  <div>
                    <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 700, color: '#475569', marginBottom: '6px' }}>
                      نمط التحقق المطلوب:
                    </label>
                    <select
                      value={editingDeviceUser.verifyMode || 0}
                      onChange={(e) => setEditingDeviceUser({ ...editingDeviceUser, verifyMode: Number(e.target.value) })}
                      style={{ width: '100%', padding: '10px 12px', borderRadius: '10px', border: '1px solid #cbd5e1', fontSize: '0.9rem', fontFamily: 'Cairo', fontWeight: 700, background: '#ffffff' }}
                    >
                      <option value={0}>⚡ افتراضي / أي وسيلة (Any / Default)</option>
                      <option value={1}>👆 بصمة إصبع فقط (Fingerprint Only)</option>
                      <option value={2}>🔢 PIN فقط</option>
                      <option value={3}>🔑 كلمة مرور فقط (Password Only)</option>
                      <option value={4}>👆+🔑 بصمة + كلمة مرور</option>
                      <option value={5}>👤 بصمة وجه فقط (Face Only)</option>
                    </select>
                  </div>

                  <div>
                    <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 700, color: '#475569', marginBottom: '6px' }}>
                      كلمة مرور لوحة المفاتيح (اختياري):
                    </label>
                    <input
                      type="password"
                      value={editingDeviceUser.password || ''}
                      onChange={(e) => setEditingDeviceUser({ ...editingDeviceUser, password: e.target.value })}
                      placeholder="اتركه فارغاً إن لم ترغب بتعيين كلمة سر"
                      style={{ width: '100%', padding: '10px 12px', borderRadius: '10px', border: '1px solid #cbd5e1', fontSize: '0.9rem' }}
                    />
                  </div>

                  {/* تفاصيل بروتوكول الترحيل الذري وخيار تعميم الفروع */}
                  {isPinChanged && !conflictUser && (
                    <div style={{
                      background: '#f0fdf4',
                      border: '1px solid #bbf7d0',
                      borderRadius: '10px',
                      padding: '12px',
                      fontSize: '0.82rem',
                      color: '#166534',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '8px'
                    }}>
                      <div style={{ fontWeight: 800, display: 'flex', alignItems: 'center', gap: '6px', color: '#15803d' }}>
                        <span>🔄 بروتوكول الترحيل الذري للبصمات (Atomic Re-indexing):</span>
                      </div>
                      <div style={{ lineHeight: 1.5, color: '#14532d', fontSize: '0.78rem' }}>
                        عند الحفظ، سيقوم السيرفر آلياً بـ:
                        <ul style={{ margin: '4px 0 0 0', paddingRight: '16px' }}>
                          <li>إنشاء المستخدم بالرقم الجديد <strong>({editingDeviceUser.pin})</strong> على الماكينة.</li>
                          <li>نسخ كافة بصمات الأصابع والوجه المخزنة له في الخزنة السحابية وإعادة حقنها بالرقم الجديد.</li>
                          <li>إعدام وحذف الرقم القديم <strong>({editingDeviceUser.originalPin})</strong> من ذاكرة الماكينة لمنع التكرار.</li>
                        </ul>
                      </div>
                      <label style={{ display: 'flex', alignItems: 'center', gap: '8px', marginTop: '4px', cursor: 'pointer', fontWeight: 800, color: '#0f172a' }}>
                        <input
                          type="checkbox"
                          checked={editingDeviceUser.replicateAllDevices !== false}
                          onChange={(e) => setEditingDeviceUser({ ...editingDeviceUser, replicateAllDevices: e.target.checked })}
                          style={{ width: '16px', height: '16px', cursor: 'pointer', accentColor: '#0284c7' }}
                        />
                        <span>تعميم رقم الـ PIN الجديد على كافة ماكينات الفروع المرتبط بها الموظف</span>
                      </label>
                    </div>
                  )}

                  <div style={{ display: 'flex', gap: '10px', marginTop: '10px' }}>
                    <button
                      type="submit"
                      disabled={Boolean(conflictUser) || !editingDeviceUser.pin}
                      style={{
                        flex: 1,
                        padding: '12px',
                        borderRadius: '10px',
                        background: conflictUser || !editingDeviceUser.pin
                          ? '#cbd5e1'
                          : isPinChanged
                            ? 'linear-gradient(135deg, #059669 0%, #047857 100%)'
                            : 'linear-gradient(135deg, #0284c7 0%, #0369a1 100%)',
                        color: '#ffffff',
                        border: 'none',
                        fontWeight: 800,
                        fontSize: '0.9rem',
                        cursor: conflictUser || !editingDeviceUser.pin ? 'not-allowed' : 'pointer',
                        fontFamily: 'Cairo',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: '6px'
                      }}
                    >
                      {isPinChanged ? '🚀 ترحيل الـ PIN وإرسال الأوامر للماكينة' : '💾 حفظ وإرسال للماكينة'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditingDeviceUser(null)}
                      style={{
                        padding: '12px 18px',
                        borderRadius: '10px',
                        background: '#f1f5f9',
                        color: '#475569',
                        border: 'none',
                        fontWeight: 700,
                        cursor: 'pointer',
                        fontFamily: 'Cairo'
                      }}
                    >
                      إلغاء
                    </button>
                  </div>
                </form>
              );
            })()}
          </div>
        </div>
      )}
      {/* ── Modal 5: تخصيص وتحديث خلفية / لوجو شاشة ماكينة البصمة ─────────────────── */}
      {showWallpaperModal && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(15, 23, 42, 0.65)',
            backdropFilter: 'blur(5px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 9999,
            padding: '20px'
          }}
        >
          <div
            style={{
              background: '#ffffff',
              borderRadius: '20px',
              padding: '24px',
              width: '100%',
              maxWidth: '560px',
              maxHeight: '90vh',
              overflowY: 'auto',
              boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.25)',
              direction: 'rtl'
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', borderBottom: '1px solid #f1f5f9', paddingBottom: '12px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <span style={{ fontSize: '26px' }}>🖼️</span>
                <div>
                  <h3 style={{ margin: 0, fontSize: '1.15rem', fontWeight: 800, color: '#0f172a' }}>
                    تخصيص خلفية وشعار شاشة ماكينة البصمة (ZKTeco Screen Wallpaper)
                  </h3>
                  <p style={{ margin: '3px 0 0', fontSize: '0.8rem', color: '#64748b' }}>
                    الماكينة المستهدفة: <strong>{testDeviceSn || selectedDeviceSnForUsers || devices[0]?.serial_number}</strong>
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowWallpaperModal(false)}
                style={{ background: 'none', border: 'none', fontSize: '20px', cursor: 'pointer', color: '#94a3b8' }}
              >
                ✕
              </button>
            </div>

            {/* تقرير خبير الأجهزة: الدعم الفني لخلفيات ZKTeco MB20 */}
            <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '12px', padding: '12px 14px', marginBottom: '16px', fontSize: '0.82rem', color: '#334155', lineHeight: '1.6' }}>
              <div style={{ fontWeight: 800, color: '#0369a1', marginBottom: '4px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                <span>🔍 تقرير خبير أجهزة ZKTeco MB20:</span>
              </div>
              <ul style={{ margin: 0, paddingRight: '18px' }}>
                <li><strong>التحكم السحابي (ADMS):</strong> يقوم بتغيير سمة الألوان (Theme)، شعار المؤسسة، واسم الصيدلية المعروض على شريط الحالة العلوي للماكينة فوراً.</li>
                <li><strong>صورة الخلفية التامة (Custom Wallpaper):</strong> ماكينات ZKTeco MB20 بمعالج ZLM60 تدعم تحميل صورة خلفية عبر <strong>فلاشة USB</strong>: ضع صورة بأبعاد <code>320x240</code> بكسل، صيغة <code>JPG</code> وحجم أقل من 30KB داخل مجلد <code>wallpaper</code> في فلاشة FAT32، ثم استوردها من قائمة: <em>USB Mgt ➔ Upload ➔ Wallpaper</em>.</li>
              </ul>
            </div>

            <div style={{ marginBottom: '16px' }}>
              <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 700, color: '#475569', marginBottom: '8px' }}>
                اختر جهاز البصمة المراد تعيين الخلفية له:
              </label>
              <select
                value={testDeviceSn}
                onChange={(e) => setTestDeviceSn(e.target.value)}
                style={{
                  width: '100%',
                  padding: '10px 12px',
                  borderRadius: '10px',
                  border: '1px solid #cbd5e1',
                  fontSize: '0.9rem',
                  fontFamily: 'Cairo',
                  fontWeight: 700
                }}
              >
                {devices.map(d => (
                  <option key={d.serial_number} value={d.serial_number}>
                    {d.device_name || 'MB20'} ({d.branch_name || 'الفرع'}) [{d.serial_number}]
                  </option>
                ))}
              </select>
            </div>

            <div style={{ marginBottom: '16px' }}>
              <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 700, color: '#475569', marginBottom: '8px' }}>
                اختر قالب وتصميم الخلفية المفضل:
              </label>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                {[
                  { id: 'luxury_pharmacy', title: '🏥 صيدلية فاخرة وحديثة', desc: 'مظهر احترافي فائق بألوان زرقاء وطبية أنيقة' },
                  { id: 'medical_emblem', title: '⚕️ الشعار الطبي العصري', desc: 'خلفية داكنة مع رمز الصيدلية والدواء الذهبي' },
                  { id: 'corporate_clean', title: '🏢 مؤسسي كلاسيكي نظيف', desc: 'تصميم بسيط ومريح للعين مع درجات الرصاصي والأزرق' },
                  { id: 'custom', title: '✨ الشعار المخصص للصيدلية', desc: 'عرض شعار الصيدلية الرسمي كشاشة توقف وشاشة رئيسية' }
                ].map(theme => (
                  <div
                    key={theme.id}
                    onClick={() => setSelectedWallpaperTheme(theme.id)}
                    style={{
                      border: '2px solid ' + (selectedWallpaperTheme === theme.id ? '#0284c7' : '#e2e8f0'),
                      background: selectedWallpaperTheme === theme.id ? '#f0f9ff' : '#ffffff',
                      borderRadius: '12px',
                      padding: '12px',
                      cursor: 'pointer',
                      transition: 'all 0.2s ease'
                    }}
                  >
                    <div style={{ fontWeight: 800, fontSize: '0.85rem', color: '#0f172a', marginBottom: '4px' }}>{theme.title}</div>
                    <div style={{ fontSize: '0.75rem', color: '#64748b', lineHeight: '1.4' }}>{theme.desc}</div>
                  </div>
                ))}
              </div>
            </div>

            {/* معاينة الشاشة الافتراضية */}
            <div style={{ background: '#0f172a', borderRadius: '14px', padding: '16px', color: '#ffffff', textAlign: 'center', marginBottom: '18px', border: '3px solid #334155', position: 'relative' }}>
              <div style={{ fontSize: '0.7rem', color: '#94a3b8', marginBottom: '6px' }}>📱 محاكاة شاشة ماكينة ZKTeco TFT Color</div>
              <div style={{ fontSize: '1.6rem', fontWeight: 900, fontFamily: 'monospace', color: '#38bdf8' }}>
                12:45<span style={{ fontSize: '1rem', color: '#94a3b8' }}>:00</span>
              </div>
              <div style={{ fontSize: '0.8rem', color: '#cbd5e1', marginTop: '2px' }}>
                {selectedWallpaperTheme === 'luxury_pharmacy' && '🏥 صيدلية النخبة التخصصية'}
                {selectedWallpaperTheme === 'medical_emblem' && '⚕️ رعاية طبية متكاملة 24/7'}
                {selectedWallpaperTheme === 'corporate_clean' && '🏢 نظام الحضور الذكي الموحد'}
                {selectedWallpaperTheme === 'custom' && '✨ شعار وهوية الصيدلية المعتمدة'}
              </div>
              <div style={{ fontSize: '0.72rem', color: '#4ade80', marginTop: '6px' }}>● متصل بالسحابة (ADMS Online)</div>
            </div>

            <div style={{ display: 'flex', gap: '10px' }}>
              <button
                type="button"
                onClick={() => handleSetDeviceWallpaper(testDeviceSn, selectedWallpaperTheme)}
                style={{
                  flex: 1,
                  padding: '12px',
                  borderRadius: '10px',
                  background: 'linear-gradient(135deg, #0284c7 0%, #0369a1 100%)',
                  color: '#ffffff',
                  border: 'none',
                  fontWeight: 800,
                  fontSize: '0.9rem',
                  cursor: 'pointer',
                  fontFamily: 'Cairo'
                }}
              >
                🚀 تطبيق وإرسال الخلفية لشاشة الماكينة فوراً
              </button>
              <button
                type="button"
                onClick={() => setShowWallpaperModal(false)}
                style={{
                  padding: '12px 18px',
                  borderRadius: '10px',
                  background: '#f1f5f9',
                  color: '#475569',
                  border: 'none',
                  fontWeight: 700,
                  cursor: 'pointer',
                  fontFamily: 'Cairo'
                }}
              >
                إلغاء
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Modal 6: الفحص والاختبار التفاعلي الذاتي للماكينة ──────────────────────── */}
      {showTestModal && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(15, 23, 42, 0.65)',
            backdropFilter: 'blur(5px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 9999,
            padding: '20px'
          }}
        >
          <div
            style={{
              background: '#ffffff',
              borderRadius: '20px',
              padding: '24px',
              width: '100%',
              maxWidth: '560px',
              maxHeight: '90vh',
              overflowY: 'auto',
              boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.25)',
              direction: 'rtl'
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', borderBottom: '1px solid #f1f5f9', paddingBottom: '12px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <span style={{ fontSize: '26px' }}>🧪</span>
                <div>
                  <h3 style={{ margin: 0, fontSize: '1.15rem', fontWeight: 800, color: '#0f172a' }}>
                    الفحص والتشخيص التفاعلي الذاتي للماكينة (Hardware Self-Test)
                  </h3>
                  <p style={{ margin: '3px 0 0', fontSize: '0.8rem', color: '#64748b' }}>
                    الماكينة: <strong>{testDeviceSn || selectedDeviceSnForUsers || devices[0]?.serial_number}</strong>
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowTestModal(false)}
                style={{ background: 'none', border: 'none', fontSize: '20px', cursor: 'pointer', color: '#94a3b8' }}
              >
                ✕
              </button>
            </div>

            <div style={{ marginBottom: '16px' }}>
              <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 700, color: '#475569', marginBottom: '8px' }}>
                اختر جهاز البصمة المستهدف للفحص:
              </label>
              <select
                value={testDeviceSn}
                onChange={(e) => setTestDeviceSn(e.target.value)}
                style={{
                  width: '100%',
                  padding: '10px 12px',
                  borderRadius: '10px',
                  border: '1px solid #cbd5e1',
                  fontSize: '0.9rem',
                  fontFamily: 'Cairo',
                  fontWeight: 700
                }}
              >
                {devices.map(d => (
                  <option key={d.serial_number} value={d.serial_number}>
                    {d.device_name || 'MB20'} ({d.branch_name || 'الفرع'}) [{d.serial_number}]
                  </option>
                ))}
              </select>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', marginBottom: '20px' }}>
              <div style={{ background: '#f8fafc', padding: '14px', borderRadius: '12px', border: '1px solid #e2e8f0', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <div>
                  <strong style={{ color: '#0f172a', fontSize: '0.88rem' }}>🔊 فحص مكبر الصوت (Voice: شكراً لك)</strong>
                  <div style={{ fontSize: '0.75rem', color: '#64748b' }}>إرسال أمر النبرة الصوتية "Thank You" للتحقق من سلامة السماعة (أمر صوتي آمن لا يعيد تشغيل الماكينة)</div>
                </div>
                <button
                  type="button"
                  disabled={isTestingDevice}
                  onClick={() => handleSendTestCommand('voice_thankyou', testDeviceSn)}
                  style={{ padding: '8px 14px', borderRadius: '8px', background: '#0284c7', color: '#fff', border: 'none', fontWeight: 700, fontSize: '0.8rem', cursor: isTestingDevice ? 'not-allowed' : 'pointer' }}
                >
                  اختبار الصوت
                </button>
              </div>

              <div style={{ background: '#f8fafc', padding: '14px', borderRadius: '12px', border: '1px solid #e2e8f0', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <div>
                  <strong style={{ color: '#0f172a', fontSize: '0.88rem' }}>👆 فحص حساس بصمة الإصبع (Sensor Check)</strong>
                  <div style={{ fontSize: '0.75rem', color: '#64748b' }}>إضاءة حساس البصمة والتأكد من سلامة كاشف السيليكون الضوئي</div>
                </div>
                <button
                  type="button"
                  disabled={isTestingDevice}
                  onClick={() => handleSendTestCommand('sensor', testDeviceSn)}
                  style={{ padding: '8px 14px', borderRadius: '8px', background: '#059669', color: '#fff', border: 'none', fontWeight: 700, fontSize: '0.8rem', cursor: isTestingDevice ? 'not-allowed' : 'pointer' }}
                >
                  فحص الحساس
                </button>
              </div>

              <div style={{ background: '#f8fafc', padding: '14px', borderRadius: '12px', border: '1px solid #e2e8f0', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <div>
                  <strong style={{ color: '#0f172a', fontSize: '0.88rem' }}>📺 فحص شاشة العرض LCD والألوان</strong>
                  <div style={{ fontSize: '0.75rem', color: '#64748b' }}>اختبار إضاءة شاشة العرض TFT ووضوح عناصر واجهة الماكينة</div>
                </div>
                <button
                  type="button"
                  disabled={isTestingDevice}
                  onClick={() => handleSendTestCommand('lcd', testDeviceSn)}
                  style={{ padding: '8px 14px', borderRadius: '8px', background: '#7c3aed', color: '#fff', border: 'none', fontWeight: 700, fontSize: '0.8rem', cursor: isTestingDevice ? 'not-allowed' : 'pointer' }}
                >
                  فحص الشاشة
                </button>
              </div>

              <div style={{ background: '#f8fafc', padding: '14px', borderRadius: '12px', border: '1px solid #e2e8f0', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <div>
                  <strong style={{ color: '#0f172a', fontSize: '0.88rem' }}>⚡ نبض فحص الاتصال الفوري (Live Pulse Ping)</strong>
                  <div style={{ fontSize: '0.75rem', color: '#64748b' }}>إرسال نبضة CHECK للتأكد من استجابة بروتوكول ADMS ومزامنة التوقيت</div>
                </div>
                <button
                  type="button"
                  disabled={isTestingDevice}
                  onClick={() => handleSendTestCommand('ping', testDeviceSn)}
                  style={{ padding: '8px 14px', borderRadius: '8px', background: '#d97706', color: '#fff', border: 'none', fontWeight: 700, fontSize: '0.8rem', cursor: isTestingDevice ? 'not-allowed' : 'pointer' }}
                >
                  إرسال النبضة
                </button>
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button
                type="button"
                onClick={() => setShowTestModal(false)}
                style={{
                  padding: '10px 20px',
                  borderRadius: '10px',
                  background: '#f1f5f9',
                  color: '#475569',
                  border: 'none',
                  fontWeight: 700,
                  cursor: 'pointer',
                  fontFamily: 'Cairo'
                }}
              >
                إغلاق النافذة
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Modal 7: نافذة إرسال قالب البصمة لفرع/ماكينة محددة ──────────────────────── */}
      {dispatchModalTpl && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(15, 23, 42, 0.65)',
            backdropFilter: 'blur(5px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 9999,
            padding: '20px'
          }}
        >
          <div
            style={{
              background: '#ffffff',
              borderRadius: '20px',
              padding: '24px',
              width: '100%',
              maxWidth: '520px',
              boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.25)',
              direction: 'rtl'
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', borderBottom: '1px solid #f1f5f9', paddingBottom: '12px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <span style={{ fontSize: '24px' }}>🏢</span>
                <div>
                  <h3 style={{ margin: 0, fontSize: '1.15rem', fontWeight: 800, color: '#0f172a' }}>
                    إرسال قالب البصمة إلى فرع محدد
                  </h3>
                  <p style={{ margin: '3px 0 0', fontSize: '0.8rem', color: '#64748b' }}>
                    الموظف: <strong>{(() => {
                      const emp = employees.find(e => String(e.id) === String(dispatchModalTpl.employee_id) || String(e.code) === String(dispatchModalTpl.device_user_pin));
                      return emp?.name || dispatchModalTpl.employee_name || `موظف PIN: ${dispatchModalTpl.device_user_pin}`;
                    })()}</strong> (PIN: {dispatchModalTpl.device_user_pin})
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setDispatchModalTpl(null)}
                style={{ background: 'none', border: 'none', fontSize: '20px', cursor: 'pointer', color: '#94a3b8' }}
              >
                ✕
              </button>
            </div>

            <div style={{ marginBottom: '18px' }}>
              <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 700, color: '#475569', marginBottom: '8px' }}>
                اختر الفرع / ماكينة البصمة المستهدفة:
              </label>
              <select
                value={dispatchTargetDeviceSn}
                onChange={(e) => setDispatchTargetDeviceSn(e.target.value)}
                style={{
                  width: '100%',
                  padding: '12px',
                  borderRadius: '10px',
                  border: '1px solid #cbd5e1',
                  fontSize: '0.9rem',
                  fontFamily: 'Cairo',
                  fontWeight: 700,
                  background: '#ffffff'
                }}
              >
                {devices.map(d => {
                  const bName = d.branch_name || branches.find(b => b.id === d.branch_id)?.name || 'الفرع';
                  const isSource = d.serial_number === dispatchModalTpl.source_device_sn;
                  return (
                    <option key={d.serial_number} value={d.serial_number}>
                      {d.device_name || 'ماكينة'} - {bName} [{d.serial_number}] {isSource ? '(ماكينة التسجيل الأصلية)' : ''}
                    </option>
                  );
                })}
              </select>
              <div style={{ marginTop: '8px', fontSize: '0.8rem', color: '#64748b' }}>
                💡 سيقوم السيرفر بترحيل بيانات الموظف والقالب البيومتري فوراً للماكينة المختارة عبر بروتوكول ADMS.
              </div>
            </div>

            <div style={{ display: 'flex', gap: '10px' }}>
              <button
                type="button"
                disabled={isDispatchingSingleTpl || !dispatchTargetDeviceSn}
                onClick={handleDispatchTemplateToSingleBranch}
                style={{
                  flex: 1,
                  padding: '12px',
                  borderRadius: '10px',
                  background: 'linear-gradient(135deg, #0284c7 0%, #0369a1 100%)',
                  color: '#ffffff',
                  border: 'none',
                  fontWeight: 800,
                  fontSize: '0.9rem',
                  cursor: (isDispatchingSingleTpl || !dispatchTargetDeviceSn) ? 'not-allowed' : 'pointer',
                  fontFamily: 'Cairo'
                }}
              >
                {isDispatchingSingleTpl ? '⏳ جاري الإرسال...' : '🚀 إرسال البصمة للفرع المختار'}
              </button>
              <button
                type="button"
                onClick={() => setDispatchModalTpl(null)}
                style={{
                  padding: '12px 18px',
                  borderRadius: '10px',
                  background: '#f1f5f9',
                  color: '#475569',
                  border: 'none',
                  fontWeight: 700,
                  cursor: 'pointer',
                  fontFamily: 'Cairo'
                }}
              >
                إلغاء
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Modal 8: نافذة تعديل بيانات قالب البصمة في الخزنة السحابية ───────────────── */}
      {editingTemplate && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(15, 23, 42, 0.65)',
            backdropFilter: 'blur(5px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 9999,
            padding: '20px'
          }}
        >
          <div
            style={{
              background: '#ffffff',
              borderRadius: '20px',
              padding: '24px',
              width: '100%',
              maxWidth: '500px',
              boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.25)',
              direction: 'rtl'
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', borderBottom: '1px solid #f1f5f9', paddingBottom: '12px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <span style={{ fontSize: '24px' }}>✏️</span>
                <div>
                  <h3 style={{ margin: 0, fontSize: '1.15rem', fontWeight: 800, color: '#0f172a' }}>
                    تعديل بيانات القالب في الخزنة السحابية
                  </h3>
                  <p style={{ margin: '3px 0 0', fontSize: '0.8rem', color: '#64748b' }}>
                    معرف القالب: <strong>#{editingTemplate.id}</strong> | النوع: <strong>{editingTemplate.bio_type === 9 ? 'بصمة وجه' : `بصمة إصبع #${editingTemplate.finger_id ?? 0}`}</strong>
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setEditingTemplate(null)}
                style={{ background: 'none', border: 'none', fontSize: '20px', cursor: 'pointer', color: '#94a3b8' }}
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleSaveTemplateEdit} style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
              <div>
                <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 700, color: '#475569', marginBottom: '6px' }}>
                  ربط القالب بموظف من النظام:
                </label>
                <select
                  value={editTplEmpId}
                  onChange={(e) => {
                    const selId = e.target.value;
                    setEditTplEmpId(selId);
                    if (selId) {
                      const emp = employees.find(em => String(em.id) === String(selId));
                      if (emp) {
                        setEditTplName(emp.name);
                        const prof = profiles.find(p => String(p.employee_id) === String(emp.id));
                        if (prof?.device_user_pin) {
                          setEditTplPin(prof.device_user_pin);
                        } else if (emp.code) {
                          setEditTplPin(emp.code);
                        }
                      }
                    }
                  }}
                  style={{
                    width: '100%',
                    padding: '10px 12px',
                    borderRadius: '10px',
                    border: '1px solid #cbd5e1',
                    fontSize: '0.9rem',
                    fontFamily: 'Cairo',
                    fontWeight: 700,
                    background: '#ffffff'
                  }}
                >
                  <option value="">-- غير مرتبط بموظف محدد (حر) --</option>
                  {employees.map(emp => (
                    <option key={emp.id} value={emp.id}>
                      {emp.name} ({emp.code || 'بدون كود'}) - {branches.find(b => b.id === emp.branchId)?.name || 'الفرع الرئيسي'}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 700, color: '#475569', marginBottom: '6px' }}>
                  اسم الموظف المعروض (Display Name):
                </label>
                <input
                  type="text"
                  required
                  value={editTplName}
                  onChange={(e) => setEditTplName(e.target.value)}
                  placeholder="مثال: د. أحمد محمد"
                  style={{
                    width: '100%',
                    padding: '10px 12px',
                    borderRadius: '10px',
                    border: '1px solid #cbd5e1',
                    fontSize: '0.9rem',
                    fontFamily: 'Cairo',
                    fontWeight: 700
                  }}
                />
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 700, color: '#475569', marginBottom: '6px' }}>
                  رقم الـ PIN على ماكينة البصمة:
                </label>
                <input
                  type="text"
                  required
                  value={editTplPin}
                  onChange={(e) => setEditTplPin(e.target.value)}
                  placeholder="مثال: 107"
                  style={{
                    width: '100%',
                    padding: '10px 12px',
                    borderRadius: '10px',
                    border: '1px solid #cbd5e1',
                    fontSize: '0.95rem',
                    fontFamily: 'monospace',
                    fontWeight: 800,
                    textAlign: 'center'
                  }}
                />
              </div>

              <div style={{ display: 'flex', gap: '10px', marginTop: '10px' }}>
                <button
                  type="submit"
                  disabled={isSavingTplEdit}
                  style={{
                    flex: 1,
                    padding: '12px',
                    borderRadius: '10px',
                    background: 'linear-gradient(135deg, #0284c7 0%, #0369a1 100%)',
                    color: '#ffffff',
                    border: 'none',
                    fontWeight: 800,
                    fontSize: '0.9rem',
                    cursor: isSavingTplEdit ? 'not-allowed' : 'pointer',
                    fontFamily: 'Cairo'
                  }}
                >
                  {isSavingTplEdit ? '⏳ جاري الحفظ...' : '💾 حفظ التعديلات'}
                </button>
                <button
                  type="button"
                  onClick={() => setEditingTemplate(null)}
                  style={{
                    padding: '12px 18px',
                    borderRadius: '10px',
                    background: '#f1f5f9',
                    color: '#475569',
                    border: 'none',
                    fontWeight: 700,
                    cursor: 'pointer',
                    fontFamily: 'Cairo'
                  }}
                >
                  إلغاء
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {/* ── Modal: إعادة تسجيل البصمة على ماكينة الإدارة ── */}
      {reEnrollModalTpl && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(15, 23, 42, 0.65)',
            backdropFilter: 'blur(5px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 9999,
            padding: '20px'
          }}
        >
          <div
            style={{
              background: '#ffffff',
              borderRadius: '20px',
              padding: '24px',
              width: '100%',
              maxWidth: '520px',
              boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.25)',
              direction: 'rtl'
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', borderBottom: '1px solid #f1f5f9', paddingBottom: '12px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <span style={{ fontSize: '24px' }}>🔄</span>
                <h3 style={{ margin: 0, fontSize: '1.15rem', fontWeight: 800, color: '#0f172a' }}>
                  إعادة تسجيل البصمة على ماكينة الإدارة
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setReEnrollModalTpl(null)}
                style={{ background: 'none', border: 'none', fontSize: '20px', cursor: 'pointer', color: '#94a3b8' }}
              >
                ✕
              </button>
            </div>

            <div style={{ background: '#f8fafc', borderRadius: '12px', padding: '12px 14px', marginBottom: '16px', border: '1px solid #e2e8f0', fontSize: '0.88rem' }}>
              <div>👤 <strong>الموظف:</strong> {reEnrollModalTpl.employee_name || 'غير محدد'} (PIN: {reEnrollModalTpl.device_user_pin})</div>
              <div>🧬 <strong>نوع القالب:</strong> {reEnrollModalTpl.template_type === 'face' ? '👤 بصمة وجه' : `👆 بصمة إصبع #${reEnrollModalTpl.finger_id ?? 0}`}</div>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
              <div>
                <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 700, color: '#334155', marginBottom: '6px' }}>
                  اختر ماكينة البصمة (بصمة الإدارة المستهدفة):
                </label>
                <select
                  value={reEnrollTargetDeviceSn}
                  onChange={(e) => setReEnrollTargetDeviceSn(e.target.value)}
                  style={{
                    width: '100%',
                    padding: '10px 12px',
                    borderRadius: '10px',
                    border: '1px solid #cbd5e1',
                    fontSize: '0.9rem',
                    fontFamily: 'Cairo',
                    fontWeight: 700,
                    background: '#ffffff'
                  }}
                >
                  {devices.map(d => {
                    const isHq = (d.device_name || '').includes('إدارة') || (d.device_name || '').includes('ادارة') || (d.branch_name || '').includes('إدارة') || (d.branch_name || '').includes('ادارة');
                    return (
                      <option key={d.serial_number} value={d.serial_number}>
                        {isHq ? '⭐ [ماكينة الإدارة] ' : ''}{d.device_name || 'MB20'} ({d.branch_name || 'بدون فرع'}) [{d.serial_number}]
                      </option>
                    );
                  })}
                </select>
              </div>

              {reEnrollModalTpl.template_type !== 'face' && (
                <div>
                  <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 700, color: '#334155', marginBottom: '6px' }}>
                    رقم الإصبع المراد إعادة تسجيله:
                  </label>
                  <select
                    value={reEnrollFingerId}
                    onChange={(e) => setReEnrollFingerId(Number(e.target.value))}
                    style={{
                      width: '100%',
                      padding: '10px 12px',
                      borderRadius: '10px',
                      border: '1px solid #cbd5e1',
                      fontSize: '0.9rem',
                      fontFamily: 'Cairo',
                      fontWeight: 700,
                      background: '#ffffff'
                    }}
                  >
                    <option value={0}>👍 الإبهام الأيمن (Finger 0)</option>
                    <option value={1}>👉 السبابة اليمنى (Finger 1 - أساسي)</option>
                    <option value={2}>🖕 الوسطى اليمنى (Finger 2)</option>
                    <option value={3}>💍 البنصر الأيمن (Finger 3)</option>
                    <option value={4}>🖐️ الخنصر الأيمن (Finger 4)</option>
                    <option value={5}>👍 الإبهام الأيسر (Finger 5)</option>
                    <option value={6}>👈 السبابة اليسرى (Finger 6 - بديل)</option>
                    <option value={7}>🖕 الوسطى اليسرى (Finger 7)</option>
                    <option value={8}>💍 البنصر الأيسر (Finger 8)</option>
                    <option value={9}>🖐️ الخنصر الأيسر (Finger 9)</option>
                  </select>
                </div>
              )}

              <div style={{ background: '#fffbeb', border: '1px solid #fef3c7', borderRadius: '10px', padding: '10px 12px', fontSize: '0.82rem', color: '#92400e', lineHeight: 1.6 }}>
                💡 <strong>تعليمات الماكينة:</strong> فور إرسال الأمر، ستضيء ماكينة البصمة ويطلب من الموظف وضع إصبعه على الحساس 3 مرات. يتم التقاط البصمة وتحديث الخزنة السحابية تلقائياً.
              </div>

              <div style={{ display: 'flex', gap: '10px', marginTop: '8px' }}>
                <button
                  type="button"
                  disabled={isSubmittingReEnroll || !reEnrollTargetDeviceSn}
                  onClick={handleConfirmReEnroll}
                  style={{
                    flex: 1,
                    padding: '12px',
                    borderRadius: '10px',
                    background: 'linear-gradient(135deg, #d97706 0%, #b45309 100%)',
                    color: '#ffffff',
                    border: 'none',
                    fontWeight: 800,
                    fontSize: '0.9rem',
                    cursor: (isSubmittingReEnroll || !reEnrollTargetDeviceSn) ? 'not-allowed' : 'pointer',
                    fontFamily: 'Cairo',
                    boxShadow: '0 4px 12px rgba(217, 119, 6, 0.25)'
                  }}
                >
                  {isSubmittingReEnroll ? '⏳ جاري إرسال الأمر للماكينة...' : '🚀 إرسال أمر إعادة التسجيل للماكينة'}
                </button>
                <button
                  type="button"
                  onClick={() => setReEnrollModalTpl(null)}
                  style={{
                    padding: '12px 18px',
                    borderRadius: '10px',
                    background: '#f1f5f9',
                    color: '#475569',
                    border: 'none',
                    fontWeight: 700,
                    cursor: 'pointer',
                    fontFamily: 'Cairo'
                  }}
                >
                  إلغاء
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ── Modal: خيارات مسح بصمات أو مستخدم الماكينة ── */}
      {deleteUserModalData && (() => {
        const { user, userTpls = [], fpTpls = [], faceTpls = [] } = deleteUserModalData;
        const FINGER_NAMES = {
          0: '👍 الإبهام الأيمن (Finger #0)',
          1: '👉 السبابة اليمنى (Finger #1)',
          2: '🖕 الوسطى اليمنى (Finger #2)',
          3: '💍 البنصر الأيمن (Finger #3)',
          4: '🖐️ الخنصر الأيمن (Finger #4)',
          5: '👍 الإبهام الأيسر (Finger #5)',
          6: '👈 السبابة اليسرى (Finger #6)',
          7: '🖕 الوسطى اليسرى (Finger #7)',
          8: '💍 البنصر الأيسر (Finger #8)',
          9: '🖐️ الخنصر الأيسر (Finger #9)'
        };

        return (
          <div
            style={{
              position: 'fixed',
              inset: 0,
              background: 'rgba(15, 23, 42, 0.65)',
              backdropFilter: 'blur(5px)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              zIndex: 9999,
              padding: '20px'
            }}
          >
            <div
              style={{
                background: '#ffffff',
                borderRadius: '20px',
                padding: '24px',
                width: '100%',
                maxWidth: '560px',
                maxHeight: '90vh',
                overflowY: 'auto',
                boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.25)',
                direction: 'rtl'
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', borderBottom: '1px solid #f1f5f9', paddingBottom: '12px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <span style={{ fontSize: '24px' }}>🗑️</span>
                  <h3 style={{ margin: 0, fontSize: '1.15rem', fontWeight: 800, color: '#991b1b' }}>
                    تحديد نطاق مسح البصمة / المستخدم
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={() => setDeleteUserModalData(null)}
                  style={{ background: 'none', border: 'none', fontSize: '20px', cursor: 'pointer', color: '#94a3b8' }}
                >
                  ✕
                </button>
              </div>

              <div style={{ background: '#fef2f2', borderRadius: '12px', padding: '12px 14px', marginBottom: '16px', border: '1px solid #fecaca', fontSize: '0.88rem', color: '#991b1b' }}>
                <div>👤 <strong>الموظف:</strong> {user.display_name || user.name || 'مستخدم'} (PIN: {user.device_user_pin})</div>
                <div>📟 <strong>الماكينة:</strong> {selectedDeviceSnForUsers}</div>
                <div>🧬 <strong>القوالب بالسحابة:</strong> 👆 {fpTpls.length} إصبع | 👤 {faceTpls.length} وجه (الإجمالي: {userTpls.length})</div>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                <span style={{ fontSize: '0.86rem', fontWeight: 800, color: '#334155' }}>
                  اختر الإجراء المطلوب تنفيذه على الماكينة:
                </span>

                {/* خيار 1: حذف إصبع محدد */}
                <label style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', padding: '12px', borderRadius: '10px', border: `1px solid ${deleteScope === 'single_finger' ? '#dc2626' : '#e2e8f0'}`, background: deleteScope === 'single_finger' ? '#fff5f5' : '#ffffff', cursor: 'pointer' }}>
                  <input
                    type="radio"
                    name="deleteScope"
                    value="single_finger"
                    checked={deleteScope === 'single_finger'}
                    onChange={() => setDeleteScope('single_finger')}
                    style={{ marginTop: '3px' }}
                  />
                  <div style={{ flex: 1 }}>
                    <strong style={{ fontSize: '0.88rem', color: '#111827', display: 'block' }}>
                      👆 حذف بصمة إصبع محدد فقط
                    </strong>
                    <span style={{ fontSize: '0.8rem', color: '#64748b' }}>
                      إزالة بصمة إصبع معين من الماكينة وترك باقي أصابع الموظف وبصمة وجهه وحسابه سليماً.
                    </span>

                    {deleteScope === 'single_finger' && (
                      <div style={{ marginTop: '10px' }}>
                        <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: 700, color: '#475569', marginBottom: '4px' }}>
                          اختر الإصبع المراد حذفه:
                        </label>
                        <select
                          value={deleteFingerId}
                          onChange={(e) => setDeleteFingerId(Number(e.target.value))}
                          style={{
                            width: '100%',
                            padding: '8px 10px',
                            borderRadius: '8px',
                            border: '1px solid #cbd5e1',
                            fontSize: '0.85rem',
                            fontFamily: 'Cairo',
                            fontWeight: 700,
                            background: '#ffffff'
                          }}
                        >
                          {fpTpls.length > 0 ? (
                            fpTpls.map(t => (
                              <option key={t.finger_id} value={t.finger_id}>
                                {FINGER_NAMES[t.finger_id] || `بصمة إصبع #${t.finger_id}`}
                              </option>
                            ))
                          ) : (
                            [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map(fid => (
                              <option key={fid} value={fid}>{FINGER_NAMES[fid]}</option>
                            ))
                          )}
                        </select>
                      </div>
                    )}
                  </div>
                </label>

                {/* خيار 2: حذف بصمة الوجه فقط */}
                <label style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', padding: '12px', borderRadius: '10px', border: `1px solid ${deleteScope === 'face_only' ? '#7c3aed' : '#e2e8f0'}`, background: deleteScope === 'face_only' ? '#faf5ff' : '#ffffff', cursor: 'pointer' }}>
                  <input
                    type="radio"
                    name="deleteScope"
                    value="face_only"
                    checked={deleteScope === 'face_only'}
                    onChange={() => setDeleteScope('face_only')}
                    style={{ marginTop: '3px' }}
                  />
                  <div>
                    <strong style={{ fontSize: '0.88rem', color: '#6d28d9', display: 'block' }}>
                      👤 حذف بصمة الوجه فقط (مع بقاء بصمات الأصابع)
                    </strong>
                    <span style={{ fontSize: '0.8rem', color: '#64748b' }}>
                      مسح قوالب الوجه (Type=9/2) وصور الوجه من ذاكرة الماكينة دون المساس بالأصابع أو الحساب.
                    </span>
                  </div>
                </label>

                {/* خيار 3: حذف كافة بصمات الموظف (إصبع + وجه) فقط */}
                <label style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', padding: '12px', borderRadius: '10px', border: `1px solid ${deleteScope === 'all_biometrics' ? '#dc2626' : '#e2e8f0'}`, background: deleteScope === 'all_biometrics' ? '#fff5f5' : '#ffffff', cursor: 'pointer' }}>
                  <input
                    type="radio"
                    name="deleteScope"
                    value="all_biometrics"
                    checked={deleteScope === 'all_biometrics'}
                    onChange={() => setDeleteScope('all_biometrics')}
                    style={{ marginTop: '3px' }}
                  />
                  <div>
                    <strong style={{ fontSize: '0.88rem', color: '#111827', display: 'block' }}>
                      🖐️ حذف جميع البصمات (أصابع + وجه) مع إبقاء الحساب
                    </strong>
                    <span style={{ fontSize: '0.8rem', color: '#64748b' }}>
                      مسح كافة القوالب الحيوية على الماكينة مع بقاء اسمه وكود PIN لتسجيل بصمة جديدة له لاحقاً.
                    </span>
                  </div>
                </label>

                {/* خيار 4: حذف كامل للمستخدم وكافة بصماته */}
                <label style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', padding: '12px', borderRadius: '10px', border: `1px solid ${deleteScope === 'full_user' ? '#dc2626' : '#e2e8f0'}`, background: deleteScope === 'full_user' ? '#fff5f5' : '#ffffff', cursor: 'pointer' }}>
                  <input
                    type="radio"
                    name="deleteScope"
                    value="full_user"
                    checked={deleteScope === 'full_user'}
                    onChange={() => setDeleteScope('full_user')}
                    style={{ marginTop: '3px' }}
                  />
                  <div>
                    <strong style={{ fontSize: '0.88rem', color: '#dc2626', display: 'block' }}>
                      ⚠️ حذف المستخدم بالكامل من الماكينة (حذف شامل بالترتيب المعتمد)
                    </strong>
                    <span style={{ fontSize: '0.8rem', color: '#64748b' }}>
                      مسح كافة قوالب الأصابع والوجه أولاً ثم مسح ملف المستخدم من ذاكرة الماكينة مع التحقق عبر ACK.
                    </span>
                  </div>
                </label>

                <label style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '10px 12px', borderRadius: '10px', background: '#f8fafc', border: '1px solid #cbd5e1', cursor: 'pointer', fontSize: '0.82rem', fontWeight: 700, color: '#334155' }}>
                  <input
                    type="checkbox"
                    checked={deleteFromVaultOnUserDelete}
                    onChange={(e) => setDeleteFromVaultOnUserDelete(e.target.checked)}
                  />
                  <span>حذف القوالب المقابلة من الخزنة السحابية أيضاً (اتركه غير محدد للاحتفاظ بالنسخة الاحتياطية بالسحابة)</span>
                </label>

                <div style={{ display: 'flex', gap: '10px', marginTop: '6px' }}>
                  <button
                    type="button"
                    disabled={isDeletingUserScope}
                    onClick={handleConfirmDeleteUserScope}
                    style={{
                      flex: 1,
                      padding: '12px',
                      borderRadius: '10px',
                      background: 'linear-gradient(135deg, #dc2626 0%, #b91c1c 100%)',
                      color: '#ffffff',
                      border: 'none',
                      fontWeight: 800,
                      fontSize: '0.9rem',
                      cursor: isDeletingUserScope ? 'not-allowed' : 'pointer',
                      fontFamily: 'Cairo',
                      boxShadow: '0 4px 12px rgba(220, 38, 38, 0.25)'
                    }}
                  >
                    {isDeletingUserScope ? '⏳ جاري تنفيذ أمر الحذف...' : '🗑️ تأكيد الحذف من الماكينة'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setDeleteUserModalData(null)}
                    style={{
                      padding: '12px 18px',
                      borderRadius: '10px',
                      background: '#f1f5f9',
                      color: '#475569',
                      border: 'none',
                      fontWeight: 700,
                      cursor: 'pointer',
                      fontFamily: 'Cairo'
                    }}
                  >
                    إلغاء
                  </button>
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* ── Modal: ربط مستخدم الماكينة غير المقترن بملف HR ── */}
      {bindModalUser && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(15, 23, 42, 0.65)', backdropFilter: 'blur(4px)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 9999, padding: '20px' }}>
          <div style={{ background: '#ffffff', borderRadius: '18px', padding: '24px', width: '100%', maxWidth: '480px', boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.25)', direction: 'rtl' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px', borderBottom: '1px solid #f1f5f9', paddingBottom: '10px' }}>
              <h3 style={{ margin: 0, fontSize: '1.1rem', fontWeight: 800, color: '#0f172a' }}>🔗 ربط مستخدم الماكينة بملف الموظف (HR)</h3>
              <button type="button" onClick={() => setBindModalUser(null)} style={{ background: 'none', border: 'none', fontSize: '18px', cursor: 'pointer', color: '#94a3b8' }}>✕</button>
            </div>
            <div style={{ background: '#f8fafc', padding: '10px 12px', borderRadius: '10px', border: '1px solid #e2e8f0', fontSize: '0.86rem', marginBottom: '14px' }}>
              <div>📟 <strong>المستخدم على الماكينة:</strong> {bindModalUser.display_name} (PIN: <code>{bindModalUser.device_user_pin}</code>)</div>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <div>
                <label style={{ display: 'block', fontSize: '0.84rem', fontWeight: 700, color: '#475569', marginBottom: '6px' }}>اختر الموظف في شؤون الموظفين (HR):</label>
                <select
                  value={bindTargetEmpId}
                  onChange={(e) => setBindTargetEmpId(e.target.value)}
                  style={{ width: '100%', padding: '10px', borderRadius: '8px', border: '1px solid #cbd5e1', fontFamily: 'Cairo', fontSize: '0.9rem' }}
                >
                  <option value="">-- اختر الموظف --</option>
                  {employees.map(emp => (
                    <option key={emp.id} value={emp.id}>{emp.name} ({emp.code || emp.id})</option>
                  ))}
                </select>
              </div>
              <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.82rem', fontWeight: 700, color: '#334155', cursor: 'pointer' }}>
                <input type="checkbox" checked={bindMigrateCode} onChange={(e) => setBindMigrateCode(e.target.checked)} />
                <span>ترحيل الـ PIN وتوحيده تلقائياً مع كود الموظف الرسمي في HR (مع نقل قوالبه وحذف القديم من الماكينة)</span>
              </label>
              <div style={{ display: 'flex', gap: '10px', marginTop: '6px' }}>
                <button
                  type="button"
                  disabled={!bindTargetEmpId || isBindingUser}
                  onClick={() => handleBindDeviceUser(selectedDeviceSnForUsers, bindModalUser.device_user_pin, bindTargetEmpId, bindMigrateCode)}
                  style={{ flex: 1, padding: '10px', borderRadius: '10px', background: bindTargetEmpId ? '#0284c7' : '#cbd5e1', color: '#fff', border: 'none', fontWeight: 800, cursor: bindTargetEmpId ? 'pointer' : 'not-allowed', fontFamily: 'Cairo' }}
                >
                  {isBindingUser ? '⏳ جاري الربط والترحيل...' : '✅ تأكيد الربط'}
                </button>
                <button type="button" onClick={() => setBindModalUser(null)} style={{ padding: '10px 16px', borderRadius: '10px', background: '#f1f5f9', color: '#475569', border: 'none', fontWeight: 700, cursor: 'pointer', fontFamily: 'Cairo' }}>
                  إلغاء
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ── Modal: تأكيد حذف قالب من الخزنة السحابية ── */}
      {deleteVaultModalTpl && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(15, 23, 42, 0.65)', backdropFilter: 'blur(4px)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 9999, padding: '20px' }}>
          <div style={{ background: '#ffffff', borderRadius: '18px', padding: '24px', width: '100%', maxWidth: '460px', boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.25)', direction: 'rtl' }}>
            <h3 style={{ margin: '0 0 12px', fontSize: '1.1rem', fontWeight: 800, color: '#991b1b' }}>🗑️ حذف قالب من الخزنة السحابية</h3>
            <p style={{ margin: '0 0 12px', fontSize: '0.86rem', color: '#334155', lineHeight: 1.6 }}>
              القالب: <strong>{deleteVaultModalTpl.employee_name || `PIN ${deleteVaultModalTpl.device_user_pin}`}</strong> — ({deleteVaultModalTpl.template_type === 'FACE' ? 'بصمة وجه' : `بصمة إصبع #${deleteVaultModalTpl.finger_id || 0}`})
            </p>
            <label style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '10px', borderRadius: '10px', background: '#fff5f5', border: '1px solid #fecaca', fontSize: '0.82rem', fontWeight: 700, color: '#991b1b', cursor: 'pointer', marginBottom: '14px' }}>
              <input type="checkbox" checked={deleteVaultFromDevices} onChange={(e) => setDeleteVaultFromDevices(e.target.checked)} />
              <span>مسح هذا القالب أيضاً من كافة أجهزة البصمة المربوطة بالسحابة</span>
            </label>
            <div style={{ display: 'flex', gap: '10px' }}>
              <button
                type="button"
                disabled={isDeletingVaultTpl}
                onClick={handleConfirmDeleteVaultTemplate}
                style={{ flex: 1, padding: '10px', borderRadius: '10px', background: '#dc2626', color: '#fff', border: 'none', fontWeight: 800, cursor: 'pointer', fontFamily: 'Cairo' }}
              >
                {isDeletingVaultTpl ? '⏳ جاري الحذف...' : '🗑️ تأكيد الحذف'}
              </button>
              <button type="button" onClick={() => setDeleteVaultModalTpl(null)} style={{ padding: '10px 16px', borderRadius: '10px', background: '#f1f5f9', color: '#475569', border: 'none', fontWeight: 700, cursor: 'pointer', fontFamily: 'Cairo' }}>
                إلغاء
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── نافذة فاحص وخادم جهاز البصمة المحلي ── */}
      {showLocalInspectorModal && (
        <LocalBiometricInspectorModal
          isOpen={showLocalInspectorModal}
          onClose={() => setShowLocalInspectorModal(false)}
        />
      )}
    </div>
  );
}
