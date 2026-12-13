import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  MessageSquare,
  QrCode,
  CheckCircle2,
  AlertTriangle,
  RefreshCw,
  Power,
  Send,
  Phone,
  Building2,
  FileText,
  Clock,
  ExternalLink,
  Sparkles,
  Smartphone,
  ShieldCheck,
  Check,
  Truck,
  Package,
  Search,
  Users,
  AlertCircle,
  Copy,
  BarChart3
} from 'lucide-react';
import { getResolvedWhatsAppServerUrl } from '../../../utils/systemUrlHelper';
import WhatsAppPairingBox from '../../whatsapp/WhatsAppPairingBox';
import { requestSessionPairingCode, isWhatsAppPendingPairingStatus } from '../../../utils/whatsappPairingClient';
import { outstockGetBranches, outstockGetProcurementAggregated, outstockGetWhatsappTemplates } from '../../../utils/outstockApiClient';
import { renderOutstockClientTemplate, setCachedOutstockTemplates } from '../../../utils/outstockWhatsappTemplates';
import ProcurementReportsDispatchPanel from './ProcurementReportsDispatchPanel';
import ProcurementTeamNumbersPanel from './ProcurementTeamNumbersPanel';
import ProcurementBotCommandsPanel from './ProcurementBotCommandsPanel';
import ProcurementReportTemplatesPanel from './ProcurementReportTemplatesPanel';

/**
 * ProcurementWhatsAppCenterTab.jsx
 * مركز اتصال الواتساب الخاص بإدارة المشتريات والتوريدات
 * يسمح لمدير المشتريات بـ:
 * 1. الربط بهاتف إدارة المشتريات عبر رمز الـ QR أو استخدام الخادم المشترك
 * 2. دليل هواتف كافة فروع الصيدليات مع إمكانية التعديل الفوري للأرقام
 * 3. إرسال إشعارات خروج شحنات النواقص، النواقص الحرجة، والبدائل المعتمدة
 * 4. إمكانية الإرسال لفرع محدد أو التعميم الجماعي لكافة الفروع بضغطة زر
 * 5. محاكاة فاصل زمني بشري (1.2 ثانية) لمنع حظر الرقم أثناء الإرسال الجماعي
 */
export default function ProcurementWhatsAppCenterTab({ currentOfficer = 'مسؤول المشتريات', showToast, currentUser = null, userRole = '' }) {
  const [activeSubTab, setActiveSubTab] = useState('reports_to_manager'); // 'branches' | 'reports_to_manager' | 'team_numbers'
  // حالة خادم الواتساب
  const [waState, setWaState] = useState({
    status: 'CHECKING', // 'CHECKING' | 'CONNECTED' | 'QR_READY' | 'PAIRING_CODE_READY' | 'DISCONNECTED'
    phone: '',
    deviceName: '',
    qrCodeDataUrl: '',
    pairingCode: '',
    pairingCodeFormatted: '',
    pairingPhone: '',
    pairingExpiresAt: null,
    sentCount: 0,
    lastError: null
  });

  const [isLoadingStatus, setIsLoadingStatus] = useState(false);
  const [isActionLoading, setIsActionLoading] = useState(false);

  // قائمة الفروع
  const [branches, setBranches] = useState([]);
  const [isLoadingBranches, setIsLoadingBranches] = useState(true);
  const [branchSearch, setBranchSearch] = useState('');

  // وضع الإرسال: لفرع محدد أو تعميم جماعي
  const [dispatchMode, setDispatchMode] = useState('single'); // 'single' | 'broadcast'
  const [selectedBranchId, setSelectedBranchId] = useState('');
  const [selectedBranchIds, setSelectedBranchIds] = useState([]);

  // بيانات التعديل الفوري لهاتف الفرع
  const [branchPhoneOverride, setBranchPhoneOverride] = useState('');

  // قالب الرسالة المختار
  const [selectedTemplate, setSelectedTemplate] = useState('shipment_dispatched'); // 'shipment_dispatched' | 'items_available' | 'market_shortage' | 'substitute_advice' | 'general_announcement'

  // حقول بيانات الشحنة / التوريد
  const [shipmentDetails, setShipmentDetails] = useState({
    driverName: '',
    driverPhone: '',
    deliveryReceiptNo: '',
    arrivalEstimate: 'خلال ساعتين',
    medicationsSummary: ''
  });

  // حقول النقص الحرج والبدائل
  const [shortageDetails, setShortageDetails] = useState({
    medicationName: '',
    suggestedSubstitute: '',
    expectedRestockDate: 'الأسبوع القادم',
    shortageReason: 'نقص عام من الشركة المصنعة'
  });

  // نص الرسالة القابل للتعديل
  const [customMessage, setCustomMessage] = useState('');

  // حالة الإرسال والتقدم
  const [isSending, setIsSending] = useState(false);
  const [sendProgress, setSendProgress] = useState({ current: 0, total: 0, currentTarget: '' });
  const [dispatchLog, setDispatchLog] = useState([]);

  // عنوان سيرفر الواتساب المعتمد
  const waServerUrl = useMemo(() => getResolvedWhatsAppServerUrl(), []);
  const procurementSessionId = 'procurement';

  // ── 1. جلب وفحص حالة خادم الواتساب الخاص بإدارة المشتريات ──────────────────
  const fetchWhatsAppStatus = useCallback(async (silent = false) => {
    if (!silent) setIsLoadingStatus(true);
    try {
      const res = await fetch(`${waServerUrl}/api/status?sessionId=${procurementSessionId}`, {
        headers: { 'bypass-tunnel-reminder': 'true' }
      });
      const data = await res.json();
      setWaState({
        status: data.status || 'DISCONNECTED',
        phone: data.phone || '',
        deviceName: data.deviceName || '',
        qrCodeDataUrl: data.qrCodeDataUrl || '',
        pairingCode: data.pairingCode || '',
        pairingCodeFormatted: data.pairingCodeFormatted || '',
        pairingPhone: data.pairingPhone || '',
        pairingExpiresAt: data.pairingExpiresAt || null,
        sentCount: data.sentCount || 0,
        lastError: data.lastError || null
      });
    } catch (err) {
      setWaState(prev => ({
        ...prev,
        status: 'DISCONNECTED',
        lastError: 'تعذر الوصول لخادم الواتساب'
      }));
    } finally {
      if (!silent) setIsLoadingStatus(false);
    }
  }, [waServerUrl]);

  useEffect(() => {
    fetchWhatsAppStatus();
    const interval = setInterval(() => {
      fetchWhatsAppStatus(true);
    }, isWhatsAppPendingPairingStatus(waState.status) ? 4000 : 25000);

    return () => clearInterval(interval);
  }, [fetchWhatsAppStatus, waState.status]);

  const handleRequestProcurementPhonePairing = useCallback(async (phone) => {
    const res = await requestSessionPairingCode({
      serverUrl: waServerUrl,
      sessionId: procurementSessionId,
      phone
    });
    if (res?.success) {
      setWaState((prev) => ({
        ...prev,
        status: res.status || 'PAIRING_CODE_READY',
        qrCodeDataUrl: '',
        pairingCode: res.pairingCode || '',
        pairingCodeFormatted: res.pairingCodeFormatted || '',
        pairingPhone: res.pairingPhone || '',
        pairingExpiresAt: res.pairingExpiresAt || null
      }));
    }
    return res;
  }, [waServerUrl]);

  // ── 2. جلب فروع الصيدليات ──────────────────────────────────────────────────
  const fetchBranches = useCallback(async () => {
    setIsLoadingBranches(true);
    try {
      const res = await outstockGetBranches();
      if (res?.success && Array.isArray(res.branches)) {
        setBranches(res.branches);
        if (res.branches.length > 0) {
          const first = res.branches[0];
          setSelectedBranchId(first.id);
          setBranchPhoneOverride(first.whatsapp_phone || first.phone || '');
          setSelectedBranchIds(res.branches.map(b => b.id));
        }
      }
    } catch (err) {
      console.warn('Fetch branches error:', err);
    } finally {
      setIsLoadingBranches(false);
    }
  }, []);

  useEffect(() => {
    fetchBranches();
  }, [fetchBranches]);

  // الفرع المختار حالياً
  const currentSelectedBranch = useMemo(() => {
    return branches.find(b => String(b.id) === String(selectedBranchId)) || null;
  }, [branches, selectedBranchId]);

  // تحديث هاتف الفرع عند تغيير الاختيار
  useEffect(() => {
    if (currentSelectedBranch) {
      setBranchPhoneOverride(currentSelectedBranch.whatsapp_phone || currentSelectedBranch.phone || '');
    }
  }, [currentSelectedBranch]);

  // ── 3. قوالب الرسائل الاحترافية لمدير المشتريات (مدمجة مع استوديو قوالب المالك) ──
  const [templatesVersion, setTemplatesVersion] = useState(0);
  useEffect(() => {
    outstockGetWhatsappTemplates()
      .then((res) => {
        if (res?.success && res.config) {
          setCachedOutstockTemplates(res.config);
          setTemplatesVersion((v) => v + 1);
        }
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    const bName = currentSelectedBranch?.name || 'الفرع';
    const dateStr = new Date().toLocaleDateString('ar-EG');
    const timeStr = new Date().toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' });

    let msg = '';
    if (selectedTemplate === 'shipment_dispatched') {
      msg = renderOutstockClientTemplate('proc_shipment_dispatched', {
        branch_name: bName,
        receipt_no: shipmentDetails.deliveryReceiptNo || 'DISP-' + Math.floor(1000 + Math.random() * 9000),
        driver_name: shipmentDetails.driverName || 'مندوب المشتريات',
        driver_phone_line: shipmentDetails.driverPhone ? `• هاتف المندوب: ${shipmentDetails.driverPhone}\n` : '',
        arrival_estimate: shipmentDetails.arrivalEstimate || 'خلال ساعتين',
        medications_summary_block: shipmentDetails.medicationsSummary ? `\n📦 *أبرز الأصناف المحملة:*\n${shipmentDetails.medicationsSummary}\n` : '',
        date: dateStr,
        time: timeStr
      });
    } else if (selectedTemplate === 'items_available') {
      msg = renderOutstockClientTemplate('proc_items_available', {
        branch_name: bName,
        medications_summary_block: shipmentDetails.medicationsSummary ? `💊 *الأصناف التي تم توفيرها:*\n${shipmentDetails.medicationsSummary}\n\n` : ''
      });
    } else if (selectedTemplate === 'market_shortage') {
      msg = renderOutstockClientTemplate('proc_market_shortage', {
        branch_name: bName,
        medication_name: shortageDetails.medicationName || 'الصنف الدوائي',
        shortage_reason: shortageDetails.shortageReason || 'نقص عام من المصدر',
        expected_restock_date: shortageDetails.expectedRestockDate || 'غير محدد حالياً',
        suggested_substitute_block: shortageDetails.suggestedSubstitute ? `💡 *البديل الموصى به طبياً (Drug Eye):*\n${shortageDetails.suggestedSubstitute}\n\n` : ''
      });
    } else if (selectedTemplate === 'substitute_advice') {
      msg = renderOutstockClientTemplate('proc_substitute_advice', {
        branch_name: bName,
        medication_name: shortageDetails.medicationName || 'الصنف الناقص',
        suggested_substitute: shortageDetails.suggestedSubstitute || 'البديل المعتمد بالاسم والتركيز'
      });
    } else {
      msg = renderOutstockClientTemplate('proc_general_announcement', {
        branch_name: bName,
        officer_name: currentOfficer
      });
    }

    setCustomMessage(msg);
  }, [selectedTemplate, currentSelectedBranch, shipmentDetails, shortageDetails, currentOfficer, templatesVersion]);

  // ── 4. إجراءات الخادم لجلسة المشتريات (إعادة تشغيل / فك الاقتران) ────────
  const handleRestartServer = async () => {
    setIsActionLoading(true);
    try {
      const res = await fetch(`${waServerUrl}/api/restart?sessionId=${procurementSessionId}`, {
        method: 'POST',
        headers: { 'bypass-tunnel-reminder': 'true' }
      });
      const data = await res.json().catch(() => ({}));
      showToast?.(data.message || 'تم إرسال أمر إعادة تشغيل واتساب المشتريات بنجاح');
      setTimeout(fetchWhatsAppStatus, 1500);
    } catch (err) {
      showToast?.('تعذر إعادة تشغيل الخادم');
    } finally {
      setIsActionLoading(false);
    }
  };

  const handleLogoutServer = async () => {
    if (!window.confirm('هل أنت متأكد من تسجيل الخروج وفك اقتران واتساب المشتريات؟ لن تتأثر باقي الفروع أو شؤون العاملين.')) return;
    setIsActionLoading(true);
    try {
      await fetch(`${waServerUrl}/api/logout?sessionId=${procurementSessionId}`, {
        method: 'POST',
        headers: { 'bypass-tunnel-reminder': 'true' }
      });
      showToast?.('تم تسجيل الخروج بنجاح. يمكنك الآن مسح الـ QR بهاتف آخر.');
      setTimeout(fetchWhatsAppStatus, 1500);
    } catch (err) {
      showToast?.('تعذر تسجيل الخروج');
    } finally {
      setIsActionLoading(false);
    }
  };

  // ── 5. إرسال الرسالة لفرع واحد أو تعميم جماعي لكافة الفروع ───────────────────
  const handleDispatch = async () => {
    if (!customMessage.trim()) {
      showToast?.('⚠️ يرجى كتابة نص الرسالة قبل الإرسال');
      return;
    }

    // تحديد قائمة الفروع المستهدفة
    let targetBranches = [];
    if (dispatchMode === 'single') {
      if (!currentSelectedBranch) {
        showToast?.('⚠️ يرجى اختيار الفرع المستهدف');
        return;
      }
      const phoneToUse = (branchPhoneOverride || currentSelectedBranch.whatsapp_phone || currentSelectedBranch.phone || '').trim();
      if (!phoneToUse) {
        showToast?.(`⚠️ لا يوجد رقم هاتف مسجل لفرع ${currentSelectedBranch.name}. يرجى إدخال الرقم.`);
        return;
      }
      targetBranches = [{ ...currentSelectedBranch, targetPhone: phoneToUse }];
    } else {
      targetBranches = branches
        .filter(b => selectedBranchIds.includes(b.id))
        .map(b => ({ ...b, targetPhone: (b.whatsapp_phone || b.phone || '').trim() }))
        .filter(b => b.targetPhone.length >= 9);

      if (targetBranches.length === 0) {
        showToast?.('⚠️ لم يتم العثور على فروع بأرقام هواتف مسجلة ضمن الفروع المحددة');
        return;
      }
    }

    setIsSending(true);
    setSendProgress({ current: 0, total: targetBranches.length, currentTarget: '' });

    let successCount = 0;
    let failedCount = 0;

    for (let i = 0; i < targetBranches.length; i++) {
      const b = targetBranches[i];
      let cleanPhone = b.targetPhone.replace(/\D/g, '');
      if (cleanPhone.startsWith('01') && cleanPhone.length === 11) {
        cleanPhone = '2' + cleanPhone;
      }

      setSendProgress({
        current: i + 1,
        total: targetBranches.length,
        currentTarget: b.name
      });

      // تخصيص نص الرسالة باسم الفرع تلقائياً في التعميم الجماعي
      let finalMsg = customMessage;
      if (dispatchMode === 'broadcast') {
        finalMsg = customMessage.replace(new RegExp(currentSelectedBranch?.name || 'الفرع', 'g'), b.name);
      }

      let sentSuccess = false;
      let usedBackup = false;
      let lastErrMsg = '';

      // محاولة 1: عبر جلسة المشتريات الأساسية
      try {
        const res = await fetch(`${waServerUrl}/api/send-message`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'bypass-tunnel-reminder': 'true' },
          body: JSON.stringify({
            sessionId: procurementSessionId,
            phone: cleanPhone,
            message: finalMsg
          })
        });

        const data = await res.json().catch(() => ({}));
        if (res.ok && data.success) {
          sentSuccess = true;
        } else {
          lastErrMsg = data.error || 'جلسة المشتريات غير متصلة';
        }
      } catch (err) {
        lastErrMsg = err.message;
      }

      // محاولة 2: الاحتياطي عبر جلسة الإدارة العليا hr_main
      if (!sentSuccess) {
        try {
          const backupRes = await fetch(`${waServerUrl}/api/send-message`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'bypass-tunnel-reminder': 'true' },
            body: JSON.stringify({
              sessionId: 'hr_main',
              phone: cleanPhone,
              message: finalMsg
            })
          });
          const backupData = await backupRes.json().catch(() => ({}));
          if (backupRes.ok && backupData.success) {
            sentSuccess = true;
            usedBackup = true;
          } else {
            lastErrMsg = backupData.error || lastErrMsg;
          }
        } catch (_) {}
      }

      if (sentSuccess) {
        successCount++;
        setDispatchLog(prev => [
          {
            id: Date.now() + Math.random(),
            branchName: b.name,
            phone: cleanPhone,
            status: 'success',
            note: usedBackup ? 'عبر واتساب الإدارة الاحتياطي' : 'عبر واتساب المشتريات',
            time: new Date().toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' })
          },
          ...prev
        ]);
      } else {
        failedCount++;
        setDispatchLog(prev => [
          {
            id: Date.now() + Math.random(),
            branchName: b.name,
            phone: cleanPhone,
            status: 'error',
            error: lastErrMsg || 'فشل الإرسال',
            time: new Date().toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' })
          },
          ...prev
        ]);
      }

      // فاصل زمني 1.2 ثانية بين الفروع لمنع خوارزميات الحظر
      if (i < targetBranches.length - 1) {
        await new Promise(r => setTimeout(r, 1200));
      }
    }

    setIsSending(false);
    fetchWhatsAppStatus(true);

    if (successCount > 0) {
      showToast?.(`✅ تم إرسال الرسائل بنجاح إلى ${successCount} فرع ${failedCount > 0 ? `(وتعذر ${failedCount})` : ''}`);
    } else {
      showToast?.('⚠️ تعذر إرسال الرسائل للفروع. يرجى التحقق من اتصال الخادم وأرقام الهواتف.');
    }
  };

  // فتح WhatsApp Web كبديل مباشر
  const handleOpenWhatsAppWeb = () => {
    let raw = (branchPhoneOverride || currentSelectedBranch?.phone || '').trim();
    let cleanPhone = raw.replace(/\D/g, '');
    if (cleanPhone.startsWith('01') && cleanPhone.length === 11) {
      cleanPhone = '2' + cleanPhone;
    }
    if (!cleanPhone) {
      showToast?.('⚠️ يرجى إدخال رقم هاتف الفرع أولاً');
      return;
    }

    const url = `https://web.whatsapp.com/send?phone=${cleanPhone}&text=${encodeURIComponent(customMessage)}`;
    window.open(url, '_blank');
  };

  // تصفية الفروع بالبحث
  const filteredBranches = useMemo(() => {
    const q = branchSearch.trim().toLowerCase();
    if (!q) return branches;
    return branches.filter(b =>
      (b.name && b.name.toLowerCase().includes(q)) ||
      (b.phone && b.phone.includes(q)) ||
      (b.address && b.address.toLowerCase().includes(q))
    );
  }, [branches, branchSearch]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      {/* ── 1. بطاقة حالة خادم الواتساب والربط بالـ QR ── */}
      <div style={{
        background: '#ffffff',
        border: '1.5px solid #cbd5e1',
        borderRadius: '16px',
        padding: '16px 20px',
        boxShadow: '0 4px 14px rgba(0,0,0,0.04)',
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: '12px'
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
          <div style={{
            width: '46px',
            height: '46px',
            borderRadius: '12px',
            background: waState.status === 'CONNECTED' ? '#dcfce7' : isWhatsAppPendingPairingStatus(waState.status) ? '#fef3c7' : '#fee2e2',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            color: waState.status === 'CONNECTED' ? '#15803d' : isWhatsAppPendingPairingStatus(waState.status) ? '#b45309' : '#dc2626'
          }}>
            <MessageSquare size={24} />
          </div>

          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <h3 style={{ margin: 0, fontSize: '16px', fontWeight: '800', color: '#0f172a' }}>
                مركز واتساب إدارة المشتريات والتوريدات
              </h3>
              <span style={{
                padding: '3px 10px',
                borderRadius: '12px',
                fontSize: '11px',
                fontWeight: '800',
                background: waState.status === 'CONNECTED' ? '#ecfdf5' : isWhatsAppPendingPairingStatus(waState.status) ? '#fffbeb' : '#fef2f2',
                color: waState.status === 'CONNECTED' ? '#065f46' : isWhatsAppPendingPairingStatus(waState.status) ? '#92400e' : '#991b1b',
                border: `1px solid ${waState.status === 'CONNECTED' ? '#a7f3d0' : isWhatsAppPendingPairingStatus(waState.status) ? '#fde68a' : '#fecaca'}`
              }}>
                {waState.status === 'CONNECTED'
                  ? '● متصل ومقترن بالهاتف'
                  : waState.status === 'PAIRING_CODE_READY'
                  ? '🔑 بانتظار إدخال رمز الأمان'
                  : waState.status === 'QR_READY'
                  ? '⏳ بانتظار مسح QR أو الربط برقم الهاتف'
                  : '○ غير متصل'}
              </span>

              <span style={{
                fontSize: '11px',
                fontWeight: '800',
                padding: '3px 10px',
                borderRadius: '12px',
                background: '#eff6ff',
                color: '#1d4ed8',
                border: '1px solid #bfdbfe'
              }}>
                📱 جلسة مستقلة للمشتريات (procurement)
              </span>
            </div>

            <p style={{ margin: '3px 0 0', fontSize: '12px', color: '#64748b' }}>
              {waState.status === 'CONNECTED'
                ? `الهاتف المقترن: ${waState.phone || 'هاتف المشتريات'} (${waState.deviceName || 'WhatsApp Web'}) - تم إرسال ${waState.sentCount} رسالة`
                : 'امسح رمز الاستجابة السريعة (QR) بهاتف المشتريات لإرسال الرسائل تلقائياً لكافة هواتف الفروع'}
            </p>
          </div>
        </div>

        {/* أزرار التحكم بالخادم */}
        <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
          <button
            type="button"
            className="outstock-btn outstock-btn-secondary"
            onClick={() => fetchWhatsAppStatus(false)}
            disabled={isLoadingStatus}
            style={{ padding: '7px 12px', fontSize: '12px' }}
            title="تحديث حالة الاتصال اللحظية"
          >
            <RefreshCw size={13} className={isLoadingStatus ? 'outstock-spin' : ''} />
            <span>تحديث</span>
          </button>

          <button
            type="button"
            className="outstock-btn outstock-btn-secondary"
            onClick={handleRestartServer}
            disabled={isActionLoading}
            style={{ padding: '7px 12px', fontSize: '12px' }}
            title="إعادة تشغيل محرك الواتساب في حال التعليق"
          >
            <Power size={13} />
            <span>إعادة تشغيل</span>
          </button>

          {waState.status === 'CONNECTED' && (
            <button
              type="button"
              className="outstock-btn outstock-btn-secondary"
              onClick={handleLogoutServer}
              disabled={isActionLoading}
              style={{ padding: '7px 12px', fontSize: '12px', color: '#dc2626' }}
              title="فك الاقتران والربط برقم آخر"
            >
              <span>فك الاقتران</span>
            </button>
          )}
        </div>
      </div>

      {/* ── 2. نافذة الاقتران المباشر (QR Code أو رقم الهاتف) ── */}
      {((waState.status === 'QR_READY' && waState.qrCodeDataUrl) || waState.status === 'PAIRING_CODE_READY' || Boolean(waState.pairingCode)) && (
        <WhatsAppPairingBox
          status={waState.status}
          qrCodeDataUrl={waState.qrCodeDataUrl}
          pairingCode={waState.pairingCode}
          pairingCodeFormatted={waState.pairingCodeFormatted}
          pairingPhone={waState.pairingPhone}
          pairingExpiresAt={waState.pairingExpiresAt}
          onRequestPairingCode={handleRequestProcurementPhonePairing}
          onRefreshQr={handleRestartServer}
          isActionLoading={isActionLoading}
          title="ربط هاتف إدارة المشتريات"
          subtitle="امسح رمز الـ QR بهاتف إدارة المشتريات أو اختر الربط برقم الهاتف"
          theme="emerald"
          showToast={showToast}
        />
      )}

      {/* ── شريط التبويبات الفرعية لمركز واتساب المشتريات ── */}
      <div style={{
        display: 'flex',
        gap: '8px',
        flexWrap: 'wrap',
        background: '#f1f5f9',
        padding: '6px',
        borderRadius: '14px',
        border: '1px solid #cbd5e1'
      }}>
        {[
          { id: 'reports_to_manager', label: '📊 تقارير الطلبات والنواقص (نص + Excel)' },
          { id: 'bot_commands', label: '🎛️ التحكم بالبوت وقائمة الأوامر' },
          { id: 'report_templates', label: '📝 قوالب تقارير المشتريات' },
          { id: 'team_numbers', label: '👥 أرقام الفريق والجدولة الآلية' },
          { id: 'branches', label: '🏥 مراسلة الفروع والتعميم' }
        ].map((tab) => {
          const isActive = activeSubTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveSubTab(tab.id)}
              style={{
                flex: '1 1 180px',
                padding: '10px 12px',
                borderRadius: '10px',
                border: 'none',
                cursor: 'pointer',
                fontWeight: '800',
                fontSize: '12px',
                background: isActive ? '#0f766e' : 'transparent',
                color: isActive ? '#ffffff' : '#475569',
                boxShadow: isActive ? '0 3px 10px rgba(15, 118, 110, 0.25)' : 'none',
                transition: 'all 0.2s'
              }}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {activeSubTab === 'reports_to_manager' && (
        <ProcurementReportsDispatchPanel branches={branches} showToast={showToast} />
      )}

      {activeSubTab === 'bot_commands' && (
        <ProcurementBotCommandsPanel showToast={showToast} />
      )}

      {activeSubTab === 'report_templates' && (
        <ProcurementReportTemplatesPanel showToast={showToast} />
      )}

      {activeSubTab === 'team_numbers' && (
        <ProcurementTeamNumbersPanel branches={branches} showToast={showToast} />
      )}

      {activeSubTab === 'branches' && (
        <>
      {/* ── 3. جسم الشاشة: دليل الفروع على اليمين + صياغة الرسائل على اليسار ── */}
      <div style={{
        display: 'grid',
        gridTemplateColumns: 'minmax(320px, 380px) 1fr',
        gap: '16px',
        alignItems: 'start'
      }}>
        {/* العمود الأيمن: دليل هواتف الفروع واختيار المستهدف */}
        <div style={{
          background: '#ffffff',
          border: '1.5px solid #cbd5e1',
          borderRadius: '16px',
          padding: '16px',
          boxShadow: '0 4px 14px rgba(0,0,0,0.04)',
          display: 'flex',
          flexDirection: 'column',
          gap: '12px'
        }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <div style={{ fontSize: '14px', fontWeight: '900', color: '#0f172a', display: 'flex', alignItems: 'center', gap: '6px' }}>
              <Building2 size={16} color="#0d9488" />
              <span>دليل هواتف فروع الصيدليات</span>
            </div>
            <span style={{ fontSize: '11px', fontWeight: 'bold', color: '#0d9488', background: '#ecfdf5', padding: '2px 8px', borderRadius: '8px' }}>
              {branches.length} فروع مسجلة
            </span>
          </div>

          {/* تبديل نمط الإرسال (فرع محدد vs تعميم جماعي) */}
          <div style={{
            display: 'flex',
            background: '#f1f5f9',
            padding: '3px',
            borderRadius: '10px'
          }}>
            <button
              type="button"
              onClick={() => setDispatchMode('single')}
              style={{
                flex: 1,
                padding: '6px 10px',
                fontSize: '12px',
                fontWeight: 'bold',
                border: 'none',
                borderRadius: '8px',
                cursor: 'pointer',
                background: dispatchMode === 'single' ? '#ffffff' : 'transparent',
                color: dispatchMode === 'single' ? '#0d9488' : '#64748b',
                boxShadow: dispatchMode === 'single' ? '0 2px 6px rgba(0,0,0,0.06)' : 'none',
                transition: 'all 0.2s'
              }}
            >
              فرع محدد 🎯
            </button>
            <button
              type="button"
              onClick={() => setDispatchMode('broadcast')}
              style={{
                flex: 1,
                padding: '6px 10px',
                fontSize: '12px',
                fontWeight: 'bold',
                border: 'none',
                borderRadius: '8px',
                cursor: 'pointer',
                background: dispatchMode === 'broadcast' ? '#ffffff' : 'transparent',
                color: dispatchMode === 'broadcast' ? '#0d9488' : '#64748b',
                boxShadow: dispatchMode === 'broadcast' ? '0 2px 6px rgba(0,0,0,0.06)' : 'none',
                transition: 'all 0.2s'
              }}
            >
              تعميم جماعي لكافة الفروع 📢
            </button>
          </div>

          {/* حقل البحث في الفروع */}
          <div style={{ position: 'relative' }}>
            <input
              type="text"
              placeholder="🔍 ابحث باسم الفرع أو رقم الهاتف..."
              value={branchSearch}
              onChange={(e) => setBranchSearch(e.target.value)}
              className="outstock-form-input"
              style={{ paddingRight: '12px', fontSize: '12px', minHeight: '34px' }}
            />
          </div>

          {/* قائمة الفروع */}
          <div style={{
            maxHeight: '340px',
            overflowY: 'auto',
            display: 'flex',
            flexDirection: 'column',
            gap: '8px'
          }}>
            {isLoadingBranches ? (
              <div style={{ textAlign: 'center', padding: '20px', color: '#64748b', fontSize: '12px' }}>
                جاري تحميل الفروع...
              </div>
            ) : filteredBranches.length === 0 ? (
              <div style={{ textAlign: 'center', padding: '20px', color: '#64748b', fontSize: '12px' }}>
                لم يتم العثور على فروع مطابقة للبحث
              </div>
            ) : (
              filteredBranches.map(branch => {
                const isSelected = dispatchMode === 'single'
                  ? String(branch.id) === String(selectedBranchId)
                  : selectedBranchIds.includes(branch.id);

                return (
                  <div
                    key={branch.id}
                    onClick={() => {
                      if (dispatchMode === 'single') {
                        setSelectedBranchId(branch.id);
                      } else {
                        setSelectedBranchIds(prev =>
                          prev.includes(branch.id) ? prev.filter(id => id !== branch.id) : [...prev, branch.id]
                        );
                      }
                    }}
                    style={{
                      padding: '10px 12px',
                      borderRadius: '10px',
                      border: `1.5px solid ${isSelected ? '#0d9488' : '#e2e8f0'}`,
                      background: isSelected ? '#f0fdfa' : '#ffffff',
                      cursor: 'pointer',
                      transition: 'all 0.15s'
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        {dispatchMode === 'broadcast' && (
                          <input
                            type="checkbox"
                            checked={isSelected}
                            onChange={() => {}}
                            style={{ cursor: 'pointer' }}
                          />
                        )}
                        <strong style={{ fontSize: '13px', color: '#0f172a' }}>{branch.name}</strong>
                      </div>
                      <span style={{ fontSize: '10.5px', color: '#64748b' }}>
                        {branch.branchCode || branch.code || ''}
                      </span>
                    </div>

                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '4px', fontSize: '11.5px' }}>
                      <span style={{ color: branch.phone ? '#059669' : '#dc2626', fontWeight: 'bold' }} dir="ltr">
                        {branch.phone || '⚠️ لا يوجد رقم هاتف'}
                      </span>
                      {branch.address && (
                        <span style={{ color: '#64748b', fontSize: '11px', maxWidth: '140px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {branch.address}
                        </span>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {/* تعديل هاتف الفرع الفوري في وضع الفرع الفردي */}
          {dispatchMode === 'single' && currentSelectedBranch && (
            <div style={{
              background: '#f8fafc',
              border: '1px solid #e2e8f0',
              borderRadius: '10px',
              padding: '10px 12px',
              display: 'flex',
              flexDirection: 'column',
              gap: '6px'
            }}>
              <label style={{ fontSize: '11.5px', fontWeight: 'bold', color: '#475569' }}>
                رقم واتساب الفرع المستهدف للإرسال:
              </label>
              <input
                type="tel"
                placeholder="01xxxxxxxxx"
                value={branchPhoneOverride}
                onChange={(e) => setBranchPhoneOverride(e.target.value)}
                className="outstock-form-input"
                dir="ltr"
                style={{ textAlign: 'right', fontSize: '13px', minHeight: '36px' }}
              />
              <span style={{ fontSize: '10.5px', color: '#64748b' }}>
                يمكنك كتابة رقم مباشر أو رقم هاتف مدير الفرع.
              </span>
            </div>
          )}

          {/* ملخص الإرسال الجماعي */}
          {dispatchMode === 'broadcast' && (
            <div style={{
              background: '#eff6ff',
              border: '1px solid #bfdbfe',
              borderRadius: '10px',
              padding: '10px 12px',
              fontSize: '12px',
              color: '#1e40af'
            }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 'bold', marginBottom: '4px' }}>
                <span>الفروع المحددة للإرسال:</span>
                <span>{selectedBranchIds.length} من {branches.length} فرع</span>
              </div>
              <p style={{ margin: 0, fontSize: '11px' }}>
                ⚡ يتم الإرسال المتتابع مع فاصل 1.2 ثانية بين كل فرع لمنع قيود الواتساب.
              </p>
            </div>
          )}
        </div>

        {/* العمود الأيسر: اختيار القالب وصياغة الرسالة والتنفيذ */}
        <div style={{
          background: '#ffffff',
          border: '1.5px solid #cbd5e1',
          borderRadius: '16px',
          padding: '18px 20px',
          boxShadow: '0 4px 14px rgba(0,0,0,0.04)',
          display: 'flex',
          flexDirection: 'column',
          gap: '14px'
        }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <div style={{ fontSize: '15px', fontWeight: '900', color: '#0f172a', display: 'flex', alignItems: 'center', gap: '6px' }}>
              <Sparkles size={18} color="#0284c7" />
              <span>صياغة رسالة المشتريات والقوالب الجاهزة</span>
            </div>

            <div style={{ fontSize: '12px', color: '#0d9488', fontWeight: 'bold' }}>
              {dispatchMode === 'single' ? `المستلم: صيدلية ${currentSelectedBranch?.name || ''}` : `تعميم إلى ${selectedBranchIds.length} فروع`}
            </div>
          </div>

          {/* نوع الإشعار */}
          <div>
            <label style={{ fontSize: '12px', fontWeight: 'bold', color: '#475569', display: 'block', marginBottom: '5px' }}>
              اختر نوع الإشعار التلقائي للمشتريات:
            </label>
            <select
              value={selectedTemplate}
              onChange={(e) => setSelectedTemplate(e.target.value)}
              className="outstock-form-select"
              style={{ fontSize: '13px', fontWeight: '700', minHeight: '40px' }}
            >
              <option value="shipment_dispatched">🚚 إشعار خروج شحنة توريد نواقص أدوية للفرع</option>
              <option value="items_available">📦 إشعار توفير وتجهيز نواقص مطلوبة لفرعكم</option>
              <option value="market_shortage">⚠️ تنبيه بنقص صنف دوائي حرج في السوق المصري</option>
              <option value="substitute_advice">💡 تعميم بدائل ومثائل معتمدة (Drug Eye) متاحة بالمخزن</option>
              <option value="general_announcement">📢 تعميم إداري دوري لجميع فروع الصيدليات</option>
            </select>
          </div>

          {/* حقول مساعدة بحسب القالب */}
          {selectedTemplate === 'shipment_dispatched' && (
            <div style={{
              background: '#f8fafc',
              border: '1px solid #e2e8f0',
              borderRadius: '10px',
              padding: '12px',
              display: 'grid',
              gridTemplateColumns: '1fr 1fr 1fr',
              gap: '10px'
            }}>
              <div>
                <label style={{ fontSize: '11px', color: '#64748b', fontWeight: 'bold', display: 'block', marginBottom: '3px' }}>
                  اسم مندوب الشحن:
                </label>
                <input
                  type="text"
                  placeholder="مثال: كابتن أحمد محمود"
                  value={shipmentDetails.driverName}
                  onChange={(e) => setShipmentDetails(prev => ({ ...prev, driverName: e.target.value }))}
                  className="outstock-form-input"
                  style={{ minHeight: '34px', fontSize: '12px' }}
                />
              </div>

              <div>
                <label style={{ fontSize: '11px', color: '#64748b', fontWeight: 'bold', display: 'block', marginBottom: '3px' }}>
                  هاتف المندوب:
                </label>
                <input
                  type="tel"
                  placeholder="01xxxxxxxxx"
                  value={shipmentDetails.driverPhone}
                  onChange={(e) => setShipmentDetails(prev => ({ ...prev, driverPhone: e.target.value }))}
                  className="outstock-form-input"
                  dir="ltr"
                  style={{ minHeight: '34px', fontSize: '12px', textAlign: 'right' }}
                />
              </div>

              <div>
                <label style={{ fontSize: '11px', color: '#64748b', fontWeight: 'bold', display: 'block', marginBottom: '3px' }}>
                  وقت الوصول المتوقع:
                </label>
                <input
                  type="text"
                  placeholder="مثال: خلال ساعتين / الساعة 4 مساءً"
                  value={shipmentDetails.arrivalEstimate}
                  onChange={(e) => setShipmentDetails(prev => ({ ...prev, arrivalEstimate: e.target.value }))}
                  className="outstock-form-input"
                  style={{ minHeight: '34px', fontSize: '12px' }}
                />
              </div>

              <div style={{ gridColumn: 'span 3' }}>
                <label style={{ fontSize: '11px', color: '#64748b', fontWeight: 'bold', display: 'block', marginBottom: '3px' }}>
                  ملخص الأصناف المحملة في هذه الشحنة:
                </label>
                <input
                  type="text"
                  placeholder="مثال: 5 علب كونكور 5 مجم + 3 علب جانوميت 50/1000 + 4 علب أوجمنتين 1 جم"
                  value={shipmentDetails.medicationsSummary}
                  onChange={(e) => setShipmentDetails(prev => ({ ...prev, medicationsSummary: e.target.value }))}
                  className="outstock-form-input"
                  style={{ minHeight: '34px', fontSize: '12px' }}
                />
              </div>
            </div>
          )}

          {(selectedTemplate === 'market_shortage' || selectedTemplate === 'substitute_advice') && (
            <div style={{
              background: '#f8fafc',
              border: '1px solid #e2e8f0',
              borderRadius: '10px',
              padding: '12px',
              display: 'grid',
              gridTemplateColumns: '1fr 1fr',
              gap: '10px'
            }}>
              <div>
                <label style={{ fontSize: '11px', color: '#64748b', fontWeight: 'bold', display: 'block', marginBottom: '3px' }}>
                  اسم الصنف الدوائي:
                </label>
                <input
                  type="text"
                  placeholder="مثال: بنادول أزرق أقراص / كليكسان 40"
                  value={shortageDetails.medicationName}
                  onChange={(e) => setShortageDetails(prev => ({ ...prev, medicationName: e.target.value }))}
                  className="outstock-form-input"
                  style={{ minHeight: '34px', fontSize: '12px' }}
                />
              </div>

              <div>
                <label style={{ fontSize: '11px', color: '#64748b', fontWeight: 'bold', display: 'block', marginBottom: '3px' }}>
                  البديل أو المثيل المعتمد (Drug Eye):
                </label>
                <input
                  type="text"
                  placeholder="مثال: بارامول 500 مجم / إنوكسا 40"
                  value={shortageDetails.suggestedSubstitute}
                  onChange={(e) => setShortageDetails(prev => ({ ...prev, suggestedSubstitute: e.target.value }))}
                  className="outstock-form-input"
                  style={{ minHeight: '34px', fontSize: '12px' }}
                />
              </div>
            </div>
          )}

          {/* محرر الرسالة المباشر */}
          <div>
            <label style={{ fontSize: '12px', fontWeight: 'bold', color: '#475569', display: 'block', marginBottom: '5px' }}>
              معاينة وتعديل نص الرسالة قبل الإرسال:
            </label>
            <textarea
              rows={8}
              value={customMessage}
              onChange={(e) => setCustomMessage(e.target.value)}
              className="outstock-form-input"
              style={{
                width: '100%',
                padding: '12px',
                fontSize: '13px',
                lineHeight: 1.5,
                borderRadius: '10px',
                resize: 'vertical'
              }}
            />
          </div>

          {/* مؤشر تقدم الإرسال المتتابع */}
          {isSending && (
            <div style={{
              background: '#ecfdf5',
              border: '1px solid #86efac',
              borderRadius: '10px',
              padding: '12px 14px',
              color: '#065f46'
            }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 'bold', fontSize: '12px', marginBottom: '6px' }}>
                <span>جاري الإرسال للفروع...</span>
                <span>{sendProgress.current} من {sendProgress.total}</span>
              </div>
              <div style={{ height: '6px', background: '#bbf7d0', borderRadius: '3px', overflow: 'hidden' }}>
                <div style={{
                  height: '100%',
                  background: '#059669',
                  width: `${(sendProgress.current / (sendProgress.total || 1)) * 100}%`,
                  transition: 'width 0.3s ease'
                }} />
              </div>
              <small style={{ fontSize: '11px', display: 'block', marginTop: '4px' }}>
                المستهدف الحالي: {sendProgress.currentTarget}
              </small>
            </div>
          )}

          {/* أزرار الإجراءات */}
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginTop: 'auto' }}>
            <button
              type="button"
              onClick={handleDispatch}
              disabled={isSending || waState.status !== 'CONNECTED'}
              className="outstock-btn outstock-btn-whatsapp"
              style={{
                flex: 1,
                padding: '11px 18px',
                fontSize: '13.5px',
                fontWeight: '800',
                opacity: waState.status !== 'CONNECTED' ? 0.6 : 1
              }}
            >
              <Send size={16} />
              <span>
                {isSending
                  ? 'جاري الإرسال المتتابع...'
                  : dispatchMode === 'single'
                  ? 'إرسال لهاتف الفرع عبر خادم الواتساب ⚡'
                  : `إرسال تعميم لكافة الفروع المحددة (${selectedBranchIds.length}) 📢`}
              </span>
            </button>

            {dispatchMode === 'single' && (
              <button
                type="button"
                onClick={handleOpenWhatsAppWeb}
                className="outstock-btn outstock-btn-secondary"
                style={{ padding: '11px 16px', fontSize: '13px' }}
                title="فتح المحادثة مباشرة في تطبيق أو موقع WhatsApp Web"
              >
                <ExternalLink size={15} />
                <span>WhatsApp Web</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {/* ── 4. سجل إرسال الرسائل الحية لهذه الجلسة ── */}
      {dispatchLog.length > 0 && (
        <div style={{
          background: '#ffffff',
          border: '1.5px solid #cbd5e1',
          borderRadius: '16px',
          padding: '16px',
          boxShadow: '0 4px 14px rgba(0,0,0,0.04)'
        }}>
          <h4 style={{ margin: '0 0 10px', fontSize: '13.5px', fontWeight: '800', color: '#0f172a' }}>
            سجل الرسائل المرسلة لهواتف الفروع في هذه الجلسة ({dispatchLog.length})
          </h4>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', maxHeight: '180px', overflowY: 'auto' }}>
            {dispatchLog.map(item => (
              <div
                key={item.id}
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  padding: '7px 12px',
                  borderRadius: '8px',
                  background: item.status === 'success' ? '#f0fdf4' : '#fef2f2',
                  border: `1px solid ${item.status === 'success' ? '#bbf7d0' : '#fecaca'}`,
                  fontSize: '12px'
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  {item.status === 'success' ? <CheckCircle2 size={15} color="#15803d" /> : <AlertCircle size={15} color="#dc2626" />}
                  <strong>{item.branchName}</strong>
                  <span dir="ltr" style={{ color: '#64748b' }}>({item.phone})</span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <span style={{ color: item.status === 'success' ? '#15803d' : '#dc2626', fontWeight: 'bold' }}>
                    {item.status === 'success' ? 'تم الإرسال بنجاح' : `فشل: ${item.error || ''}`}
                  </span>
                  <span style={{ color: '#94a3b8', fontSize: '11px' }}>{item.time}</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
        </>
      )}
    </div>
  );
}
