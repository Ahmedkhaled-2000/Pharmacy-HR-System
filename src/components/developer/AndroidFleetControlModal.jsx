import React, { useState, useEffect, useCallback } from 'react';
import {
  X, QrCode, Smartphone, Copy, Check, ExternalLink, Shield,
  Globe, Palette, Save, AlertTriangle, RefreshCw, Trash2, Ban, CheckCircle2,
  Share2, Zap, RotateCcw, Server, Download
} from 'lucide-react';
import QRCode from 'qrcode';
import { API_BASE_URL } from '../../utils/apiClient';

export default function AndroidFleetControlModal({
  isOpen,
  onClose,
  company,
  devToken,
  rootDomain,
  showToast,
  onCompanyUpdated
}) {
  const [activeTab, setActiveTab] = useState('pairing'); // 'pairing' | 'subdomain' | 'policies' | 'devices'
  const [isLoading, setIsLoading] = useState(false);
  const [isRegenerating, setIsRegenerating] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [copiedKey, setCopiedKey] = useState('');

  // بيانات التوكن والـ QR
  const [provisionData, setProvisionData] = useState(null);
  const [localQrDataUrl, setLocalQrDataUrl] = useState('');

  // النطاق الجذري الفعال
  const activeRootDomain = provisionData?.root_domain || rootDomain || 'pharmacore.site';

  // إعدادات الدومين والهوية والخادم
  const [subdomain, setSubdomain] = useState('');
  const [customCname, setCustomCname] = useState('');
  const [brandColor, setBrandColor] = useState('#0d9488');
  const [shortCode, setShortCode] = useState('');
  const [vpsServerUrl, setVpsServerUrl] = useState('');
  const [isSavingVps, setIsSavingVps] = useState(false);

  // سياسات الأندرويد
  const [policies, setPolicies] = useState({
    force_kiosk: false,
    enforce_geofence: false,
    geofence_radius_meters: 150,
    allow_offline_punches: true,
    session_timeout_hours: 720,
    min_app_version: '2.5.0'
  });

  // قائمة أجهزة الشركة
  const [devices, setDevices] = useState([]);
  const [isLoadingDevices, setIsLoadingDevices] = useState(false);

  // دالة استخراج التوكن الفعال
  const getValidToken = useCallback(() => {
    return devToken ||
      localStorage.getItem('developer_token') ||
      localStorage.getItem('app_auth_token') ||
      '';
  }, [devToken]);

  const fetchProvisionData = useCallback(async (regenerate = false) => {
    if (!company?.id) return;
    if (regenerate) setIsRegenerating(true);
    else setIsLoading(true);

    try {
      const token = getValidToken();
      const url = `${API_BASE_URL}/developer/companies/${company.id}/provision-token${regenerate ? '?regenerate=true' : ''}`;
      const res = await fetch(url, {
        headers: {
          'Authorization': `Bearer ${token}`,
          'Accept': 'application/json'
        }
      });
      const data = await res.json();
      if (data.success) {
        setProvisionData(data);
        setSubdomain(data.subdomain || '');
        setShortCode(data.pairing_short_code || '');
        setVpsServerUrl(data.vps_server_url || data.effective_server_url || '');
        setBrandColor(data.company?.brand_color || '#0d9488');
        if (data.company?.android_fleet_policies) {
          setPolicies(prev => ({ ...prev, ...data.company.android_fleet_policies }));
        }

        // توليد رمز الـ QR محلياً فورياً (0ms Local Generation)
        if (data.qr_payload) {
          try {
            const url = await QRCode.toDataURL(data.qr_payload, {
              width: 280,
              margin: 2,
              color: {
                dark: '#0f172a',
                light: '#ffffff'
              }
            });
            setLocalQrDataUrl(url);
          } catch {
            // رابط احتياطي سحابي
            setLocalQrDataUrl(`https://api.qrserver.com/v1/create-qr-code/?size=260x260&margin=10&data=${encodeURIComponent(data.qr_payload)}`);
          }
        }

        if (regenerate) {
          showToast?.('✅ تم توليد كود ورابط تهيئة جديدين بنجاح!');
          onCompanyUpdated?.();
        }
      } else {
        showToast?.(`❌ تعذر تحميل بيانات التهيئة: ${data.error || 'خطأ غير معروف'}`);
      }
    } catch (err) {
      console.warn('Failed to load provision data:', err.message);
    } finally {
      setIsLoading(false);
      setIsRegenerating(false);
    }
  }, [company?.id, getValidToken, showToast, onCompanyUpdated]);

  const fetchCompanyDevices = useCallback(async () => {
    if (!company?.id) return;
    setIsLoadingDevices(true);
    try {
      const token = getValidToken();
      const res = await fetch(`${API_BASE_URL}/developer/mobile-devices?company_id=${company.id}`, {
        headers: {
          'Authorization': `Bearer ${token}`,
          'Accept': 'application/json'
        }
      });
      const data = await res.json();
      if (data.success) {
        setDevices(data.devices || []);
      }
    } catch (err) {
      console.warn('Failed to fetch devices:', err.message);
    } finally {
      setIsLoadingDevices(false);
    }
  }, [company?.id, getValidToken]);

  useEffect(() => {
    if (isOpen && company?.id) {
      fetchProvisionData();
      fetchCompanyDevices();
    }
  }, [isOpen, company?.id, fetchProvisionData, fetchCompanyDevices]);

  const copyToClipboard = (text, key) => {
    if (!text) return;
    navigator.clipboard.writeText(text);
    setCopiedKey(key);
    showToast?.('📋 تم النسخ إلى الحافظة بنجاح');
    setTimeout(() => setCopiedKey(''), 2500);
  };

  const handleSaveVpsUrl = async (e) => {
    if (e) e.preventDefault();
    if (!vpsServerUrl.trim()) {
      showToast?.('⚠️ يرجى إدخال عنوان خادم الـ VPS أو رابط الـ IP');
      return;
    }
    setIsSavingVps(true);
    try {
      const token = getValidToken();
      let cleanUrl = vpsServerUrl.trim().replace(/\/+$/, '');
      if (!cleanUrl.startsWith('http://') && !cleanUrl.startsWith('https://')) {
        cleanUrl = `https://${cleanUrl}`;
      }
      const res = await fetch(`${API_BASE_URL}/developer/companies/${company.id}/vps-url`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({ vps_server_url: cleanUrl })
      });
      const data = await res.json();
      if (data.success) {
        showToast?.('✅ تم حفظ وتحديث عنوان خادم الـ VPS والـ IP وتضمينه في رمز الـ QR فورياً');
        onCompanyUpdated?.();
        fetchProvisionData();
      } else {
        showToast?.(`❌ خطأ: ${data.error || 'تعذر حفظ رابط الـ VPS'}`);
      }
    } catch (err) {
      showToast?.(`❌ فشل الاتصال: ${err.message}`);
    } finally {
      setIsSavingVps(false);
    }
  };

  const handleDownloadQr = () => {
    if (!localQrDataUrl) return;
    const link = document.createElement('a');
    link.href = localQrDataUrl;
    link.download = `QR_Pairing_${company.company_code || company.name}.png`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    showToast?.('💾 تم تنزيل صورة رمز الـ QR بنجاح');
  };

  const handleSaveSubdomain = async (e) => {
    e.preventDefault();
    setIsSaving(true);
    try {
      const token = getValidToken();
      const res = await fetch(`${API_BASE_URL}/developer/companies/${company.id}/subdomain`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({
          subdomain,
          custom_cname: customCname,
          primary_brand_color: brandColor,
          pairing_short_code: shortCode
        })
      });
      const data = await res.json();
      if (data.success) {
        showToast?.('✅ تم تحديث الدومين الفرعي وهوية المؤسسة بنجاح');
        onCompanyUpdated?.();
        fetchProvisionData();
      } else {
        showToast?.(`❌ خطأ: ${data.error || 'تعذر التحديث'}`);
      }
    } catch (err) {
      showToast?.(`❌ فشل الاتصال: ${err.message}`);
    } finally {
      setIsSaving(false);
    }
  };

  const handleSavePolicies = async (e) => {
    e.preventDefault();
    setIsSaving(true);
    try {
      const token = getValidToken();
      const res = await fetch(`${API_BASE_URL}/developer/companies/${company.id}/android-policies`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({ policies })
      });
      const data = await res.json();
      if (data.success) {
        showToast?.('✅ تم تعميم سياسات أجهزة الأندرويد على هواتف وكشك الشركة');
        onCompanyUpdated?.();
      } else {
        showToast?.(`❌ خطأ: ${data.error || 'تعذر الحفظ'}`);
      }
    } catch (err) {
      showToast?.(`❌ فشل الاتصال: ${err.message}`);
    } finally {
      setIsSaving(false);
    }
  };

  const handleDeviceAction = async (deviceId, action) => {
    const actionNames = {
      block: 'حظر الجهاز',
      unblock: 'إلغاء حظر الجهاز',
      wipe: 'مسح بيانات الجهاز عن بُعد (Remote Wipe)',
      delete: 'حذف الجهاز من السجل'
    };
    if (!window.confirm(`هل أنت متأكد من تنفيذ إجراء [${actionNames[action]}]؟`)) return;

    try {
      const token = getValidToken();
      const res = await fetch(`${API_BASE_URL}/developer/mobile-devices/${deviceId}/action`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({ action })
      });
      const data = await res.json();
      if (data.success) {
        showToast?.(data.message || 'تم تنفيذ الإجراء بنجاح');
        fetchCompanyDevices();
      } else {
        showToast?.(`❌ خطأ: ${data.error || 'تعذر تنفيذ الإجراء'}`);
      }
    } catch (err) {
      showToast?.(`❌ فشل الاتصال: ${err.message}`);
    }
  };

  if (!isOpen || !company) return null;

  return (
    <div className="dev-modal-overlay">
      <div className="dev-modal-surface" style={{ maxWidth: '1080px', width: '95vw' }}>
        {/* Header */}
        <div className="dev-modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
            <div style={{
              background: 'linear-gradient(135deg, #059669 0%, #0284c7 100%)',
              color: '#fff',
              width: '42px',
              height: '42px',
              borderRadius: '12px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              boxShadow: '0 4px 12px rgba(2, 132, 199, 0.25)'
            }}>
              <Smartphone size={22} />
            </div>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <h3 style={{ margin: 0, fontSize: '18px', fontWeight: 900, color: '#0f172a' }}>
                  {company.company_name}
                </h3>
                <span style={{
                  background: 'rgba(2, 132, 199, 0.1)',
                  color: '#0284c7',
                  border: '1px solid rgba(2, 132, 199, 0.25)',
                  padding: '2px 8px',
                  borderRadius: '6px',
                  fontSize: '11.5px',
                  fontFamily: 'monospace',
                  fontWeight: 900
                }}>
                  {company.company_code}
                </span>
              </div>
              <div style={{ fontSize: '12.5px', color: '#64748b', marginTop: '3px' }}>
                إدارة التهيئة السريعة، الدومين الفرعي، وسياسات أسطول الأندرويد
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            style={{
              background: '#f1f5f9',
              border: '1px solid #e2e8f0',
              borderRadius: '10px',
              color: '#64748b',
              width: '36px',
              height: '36px',
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              transition: 'all 0.15s ease'
            }}
          >
            <X size={18} />
          </button>
        </div>

        {/* Tabs Bar */}
        <div style={{
          display: 'flex',
          borderBottom: '1px solid #e2e8f0',
          background: '#f8fafc',
          padding: '0 20px',
          overflowX: 'auto',
          scrollbarWidth: 'none',
          gap: '8px'
        }}>
          {[
            { id: 'pairing', label: '⚡ رمز الـ QR وكود التهيئة', icon: QrCode },
            { id: 'subdomain', label: '🌐 الدومين الفرعي والهوية', icon: Globe },
            { id: 'policies', label: '🛡️ سياسات أجهزة الأندرويد', icon: Shield },
            { id: 'devices', label: `📱 أجهزة الشركة (${devices.length})`, icon: Smartphone }
          ].map(tab => {
            const Icon = tab.icon;
            const isSel = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '8px',
                  padding: '14px 22px',
                  background: 'none',
                  border: 'none',
                  borderBottom: isSel ? '3px solid #0284c7' : '3px solid transparent',
                  color: isSel ? '#0284c7' : '#64748b',
                  fontSize: '13.5px',
                  fontWeight: isSel ? 900 : 700,
                  cursor: 'pointer',
                  transition: 'all 0.15s ease',
                  whiteSpace: 'nowrap',
                  flexShrink: 0
                }}
              >
                <Icon size={16} />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        {/* Modal Body */}
        <div className="dev-modal-body">
          {/* TAB 1: QR & PAIRING CODE */}
          {activeTab === 'pairing' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '22px' }}>
              <div style={{
                background: 'linear-gradient(135deg, rgba(5, 150, 105, 0.07) 0%, rgba(2, 132, 199, 0.08) 100%)',
                border: '1px solid rgba(2, 132, 199, 0.25)',
                borderRadius: '14px',
                padding: '16px 20px',
                display: 'flex',
                alignItems: 'center',
                gap: '14px',
                color: '#334155',
                fontSize: '13px',
                lineHeight: '1.6'
              }}>
                <Zap size={22} color="#059669" style={{ flexShrink: 0 }} />
                <div>
                  <strong style={{ color: '#0f172a' }}>التهيئة لمرة واحدة فقط (One-Time Setup):</strong> عند فتح تطبيق الأندرويد لأول مرة، يمسح المسؤول رمز الـ QR أدناه أو يُدخل كود التهيئة القصير. يتم ربط التطبيق بالكامل وتخزينه في عتاد الهاتف المشفر وتوجيهه مباشرة لسيرفر الـ VPS المحدد!
                </div>
              </div>

              {/* 🌐 بطاقة إعداد خادم الـ VPS والـ IP الخاص بالمؤسسة */}
              <div style={{
                background: '#ffffff',
                border: '1.5px solid #0284c7',
                borderRadius: '16px',
                padding: '16px 20px',
                display: 'flex',
                flexDirection: 'column',
                gap: '12px',
                boxShadow: '0 4px 14px rgba(2, 132, 199, 0.08)'
              }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <Server size={18} color="#0284c7" />
                    <span style={{ fontSize: '13.5px', fontWeight: 900, color: '#0f172a' }}>
                      🌐 عنوان خادم الـ VPS والـ IP الخاص بهذه المؤسسة (Server IP / API Host):
                    </span>
                  </div>
                  <span style={{ fontSize: '11px', background: 'rgba(2, 132, 199, 0.1)', color: '#0284c7', padding: '2px 8px', borderRadius: '6px', fontWeight: 800 }}>
                    مضمن تلقائياً داخل كود الـ QR
                  </span>
                </div>

                <div style={{ display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' }}>
                  <input
                    type="text"
                    value={vpsServerUrl}
                    onChange={(e) => setVpsServerUrl(e.target.value)}
                    placeholder="مثال: https://169-58-214-20.sslip.io أو https://[IP-Address]"
                    className="dev-input-light"
                    style={{ flex: 1, minWidth: '260px', direction: 'ltr', textAlign: 'left', fontFamily: 'monospace', fontWeight: 700 }}
                  />
                  <button
                    type="button"
                    onClick={handleSaveVpsUrl}
                    disabled={isSavingVps}
                    className="dev-btn-cyber"
                    style={{ padding: '9px 18px', fontSize: '12.5px', display: 'flex', alignItems: 'center', gap: '6px' }}
                  >
                    <Save size={15} />
                    <span>{isSavingVps ? 'جارٍ الحفظ...' : 'حفظ وتحديث QR'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => copyToClipboard(vpsServerUrl, 'vps')}
                    className="dev-btn-secondary"
                    style={{ padding: '9px 14px', display: 'flex', alignItems: 'center', gap: '6px' }}
                    title="نسخ الرابط والـ IP"
                  >
                    {copiedKey === 'vps' ? <Check size={16} /> : <Copy size={16} />}
                    <span>نسخ الـ IP</span>
                  </button>
                </div>
                <div style={{ fontSize: '11.5px', color: '#64748b' }}>
                  💡 أي جهاز أندرويد يمسح رمز الـ QR سيتصل مباشرة بهذا السيرفر والـ IP دون أي إعداد يدوي. يمكنك توجيه كل شركة إلى VPS مختلف وعنوان IP مستقل تماماً.
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '24px', alignItems: 'center' }}>
                {/* QR Code Container */}
                <div style={{
                  background: '#ffffff',
                  border: '1.5px solid #e2e8f0',
                  borderRadius: '18px',
                  padding: '20px',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                  boxShadow: '0 8px 24px -4px rgba(15, 23, 42, 0.08)'
                }}>
                  {localQrDataUrl ? (
                    <img
                      src={localQrDataUrl}
                      alt="Provisioning QR Code"
                      style={{ width: '220px', height: '220px', borderRadius: '10px' }}
                    />
                  ) : (
                    <div style={{ width: '220px', height: '220px', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#94a3b8' }}>
                      <RefreshCw size={28} className="spin-anim" />
                    </div>
                  )}
                  <div style={{ marginTop: '12px', fontSize: '12px', color: '#64748b', fontWeight: 800, textAlign: 'center' }}>
                    امسح هذا الرمز بكاميرا تطبيق الأندرويد للربط المباشر
                  </div>
                  {localQrDataUrl && (
                    <button
                      type="button"
                      onClick={handleDownloadQr}
                      style={{
                        marginTop: '10px',
                        background: '#f8fafc',
                        border: '1px solid #cbd5e1',
                        borderRadius: '8px',
                        padding: '6px 14px',
                        fontSize: '11.5px',
                        fontWeight: 800,
                        color: '#334155',
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        gap: '6px'
                      }}
                    >
                      <Download size={14} />
                      <span>تنزيل صورة الـ QR</span>
                    </button>
                  )}
                </div>

                {/* Short Code & Direct Link & Actions */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                  {/* Short Code Box */}
                  <div style={{
                    background: '#f8fafc',
                    border: '1px solid #cbd5e1',
                    borderRadius: '14px',
                    padding: '16px'
                  }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                      <span style={{ fontSize: '12.5px', color: '#0f172a', fontWeight: 800 }}>
                        🔑 كود التهيئة القصير (لإدخاله يدوياً):
                      </span>
                      <button
                        type="button"
                        onClick={() => fetchProvisionData(true)}
                        disabled={isRegenerating}
                        style={{
                          background: 'none',
                          border: 'none',
                          color: '#0284c7',
                          fontSize: '11.5px',
                          fontWeight: 800,
                          cursor: 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '4px'
                        }}
                        title="إعادة توليد كود ورابط جديد"
                      >
                        <RotateCcw size={13} className={isRegenerating ? 'spin-anim' : ''} />
                        توليد كود جديد
                      </button>
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                      <div style={{
                        flex: 1,
                        background: '#ffffff',
                        border: '1.5px solid #d97706',
                        borderRadius: '10px',
                        padding: '10px 14px',
                        color: '#d97706',
                        fontFamily: 'monospace',
                        fontSize: '18px',
                        fontWeight: 900,
                        letterSpacing: '1px',
                        textAlign: 'center'
                      }}>
                        {provisionData?.pairing_short_code || '---'}
                      </div>
                      <button
                        type="button"
                        onClick={() => copyToClipboard(provisionData?.pairing_short_code, 'code')}
                        style={{
                          background: '#d97706',
                          border: 'none',
                          borderRadius: '10px',
                          color: '#ffffff',
                          padding: '12px 18px',
                          fontWeight: 800,
                          cursor: 'pointer',
                          display: 'flex',
                          alignItems: 'center',
                          gap: '6px',
                          boxShadow: '0 2px 8px rgba(217, 119, 6, 0.3)'
                        }}
                      >
                        {copiedKey === 'code' ? <Check size={16} /> : <Copy size={16} />}
                        نسخ
                      </button>
                    </div>
                  </div>

                  {/* Magic Direct Link */}
                  <div style={{
                    background: '#f8fafc',
                    border: '1px solid #cbd5e1',
                    borderRadius: '14px',
                    padding: '16px'
                  }}>
                    <div style={{ fontSize: '12.5px', color: '#0f172a', marginBottom: '8px', fontWeight: 800 }}>
                      ⚡ الرابط السريع للتهيئة التلقائية (Magic Link):
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                      <input
                        type="text"
                        readOnly
                        value={provisionData?.magic_link || ''}
                        className="dev-input-light"
                        style={{
                          direction: 'ltr',
                          fontSize: '12px',
                          fontFamily: 'monospace',
                          color: '#0369a1',
                          fontWeight: 700
                        }}
                      />
                      <button
                        type="button"
                        onClick={() => copyToClipboard(provisionData?.magic_link, 'link')}
                        className="dev-btn-secondary"
                        style={{ padding: '10px 14px' }}
                      >
                        {copiedKey === 'link' ? <Check size={16} /> : <Copy size={16} />}
                      </button>
                    </div>

                    <div style={{ marginTop: '12px' }}>
                      <a
                        href={`https://wa.me/?text=${encodeURIComponent(`رابط تهيئة تطبيق صيدليات ${company.company_name} على أجهزة الأندرويد:\nالسيرفر والـ IP: ${vpsServerUrl}\nكود التهيئة: ${provisionData?.pairing_short_code}\nالرابط المباشر: ${provisionData?.magic_link}`)}`}
                        target="_blank"
                        rel="noreferrer"
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '8px',
                          background: '#059669',
                          color: '#fff',
                          textDecoration: 'none',
                          padding: '8px 16px',
                          borderRadius: '8px',
                          fontSize: '12.5px',
                          fontWeight: 800,
                          boxShadow: '0 2px 8px rgba(5, 150, 105, 0.25)'
                        }}
                      >
                        <Share2 size={15} />
                        إرسال الـ IP والـ QR والكود عبر واتساب
                      </a>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* TAB 2: SUBDOMAIN & BRANDING */}
          {activeTab === 'subdomain' && (
            <form onSubmit={handleSaveSubdomain} style={{ display: 'flex', flexDirection: 'column', gap: '18px' }}>
              <div>
                <label style={{ display: 'block', fontSize: '13.5px', fontWeight: 800, color: '#0f172a', marginBottom: '6px' }}>
                  الدومين الفرعي للشركة (Subdomain):
                </label>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <span style={{ color: '#64748b', fontSize: '14px', fontFamily: 'monospace', fontWeight: 700 }}>https://</span>
                  <input
                    type="text"
                    value={subdomain}
                    onChange={(e) => setSubdomain(e.target.value.trim().toLowerCase().replace(/[^a-z0-9-]/g, ''))}
                    placeholder="alamal"
                    required
                    className="dev-input-light"
                    style={{
                      flex: 1,
                      color: '#0284c7',
                      fontSize: '14px',
                      fontWeight: 800,
                      fontFamily: 'monospace'
                    }}
                  />
                  <span style={{ color: '#64748b', fontSize: '14px', fontFamily: 'monospace', fontWeight: 700 }}>.{activeRootDomain}</span>
                </div>
                <div style={{ fontSize: '12px', color: '#64748b', marginTop: '4px' }}>
                  حروف إنجليزية صغيرة وأرقام وشرطات فقط بدون مسافات.
                </div>
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '13.5px', fontWeight: 800, color: '#0f172a', marginBottom: '6px' }}>
                  الدومين المخصص الخارجي (Custom CNAME Domain):
                </label>
                <input
                  type="text"
                  value={customCname}
                  onChange={(e) => setCustomCname(e.target.value.trim().toLowerCase())}
                  placeholder="hr.elamal-group.com (اختياري للشركات الكبرى)"
                  className="dev-input-light"
                  style={{ fontFamily: 'monospace' }}
                />
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '13.5px', fontWeight: 800, color: '#0f172a', marginBottom: '6px' }}>
                  كود تهيئة الأجهزة المخصص (Pairing Short Code):
                </label>
                <input
                  type="text"
                  value={shortCode}
                  onChange={(e) => setShortCode(e.target.value.trim().toUpperCase())}
                  placeholder="AMAL-9421"
                  required
                  className="dev-input-light"
                  style={{
                    color: '#d97706',
                    fontSize: '15px',
                    fontWeight: 900,
                    fontFamily: 'monospace'
                  }}
                />
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '13.5px', fontWeight: 800, color: '#0f172a', marginBottom: '6px' }}>
                  لون الهوية الأساسي لتطبيق الأندرويد:
                </label>
                <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                  <input
                    type="color"
                    value={brandColor}
                    onChange={(e) => setBrandColor(e.target.value)}
                    style={{ width: '44px', height: '44px', borderRadius: '10px', border: '1px solid #cbd5e1', cursor: 'pointer', padding: 0 }}
                  />
                  <input
                    type="text"
                    value={brandColor}
                    onChange={(e) => setBrandColor(e.target.value)}
                    className="dev-input-light"
                    style={{ width: '130px', fontFamily: 'monospace' }}
                  />
                  <span style={{ fontSize: '12.5px', color: '#64748b' }}>سيظهر التطبيق بهذا اللون للموظفين عند إتمام التهيئة</span>
                </div>
              </div>

              <div style={{ marginTop: '10px' }}>
                <button
                  type="submit"
                  disabled={isSaving}
                  className="dev-btn-primary"
                >
                  <Save size={16} />
                  {isSaving ? 'جارِ الحفظ...' : 'حفظ تعديلات الدومين والهوية'}
                </button>
              </div>
            </form>
          )}

          {/* TAB 3: ANDROID FLEET POLICIES */}
          {activeTab === 'policies' && (
            <form onSubmit={handleSavePolicies} style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
              <div style={{ fontSize: '13.5px', color: '#64748b', marginBottom: '4px' }}>
                السياسات الأمنية والتشغيلية المطبقة على هواتف موظفي وكشك <strong>{company.company_name}</strong>:
              </div>

              <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '14px 16px', borderRadius: '12px', background: '#f8fafc', border: '1.5px solid #e2e8f0', cursor: 'pointer' }}>
                <div>
                  <div style={{ fontSize: '14px', fontWeight: 800, color: '#0f172a' }}>🔒 قفل الجهاز على وضع الكشك (Force Kiosk Lock)</div>
                  <div style={{ fontSize: '12px', color: '#64748b', marginTop: '2px' }}>منع الخروج من شاشة كشك البصمة اللوحي على التابلت المعلق بالفرع</div>
                </div>
                <input
                  type="checkbox"
                  checked={policies.force_kiosk}
                  onChange={(e) => setPolicies(p => ({ ...p, force_kiosk: e.target.checked }))}
                  style={{ width: '20px', height: '20px', cursor: 'pointer', accentColor: '#0284c7' }}
                />
              </label>

              <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '14px 16px', borderRadius: '12px', background: '#f8fafc', border: '1.5px solid #e2e8f0', cursor: 'pointer' }}>
                <div>
                  <div style={{ fontSize: '14px', fontWeight: 800, color: '#0f172a' }}>📍 إلزام البصمة بالنطاق الجغرافي (Enforce GPS Geofence)</div>
                  <div style={{ fontSize: '12px', color: '#64748b', marginTop: '2px' }}>منع البصمة من هواتف الموظفين الشخصية خارج النطاق المعتمد للفرع</div>
                </div>
                <input
                  type="checkbox"
                  checked={policies.enforce_geofence}
                  onChange={(e) => setPolicies(p => ({ ...p, enforce_geofence: e.target.checked }))}
                  style={{ width: '20px', height: '20px', cursor: 'pointer', accentColor: '#0284c7' }}
                />
              </label>

              {policies.enforce_geofence && (
                <div style={{ paddingRight: '20px' }}>
                  <label style={{ display: 'block', fontSize: '12.5px', fontWeight: 800, color: '#334155', marginBottom: '4px' }}>
                    نصف القطر المسموح للبصمة (بالمتر):
                  </label>
                  <input
                    type="number"
                    value={policies.geofence_radius_meters}
                    onChange={(e) => setPolicies(p => ({ ...p, geofence_radius_meters: parseInt(e.target.value, 10) || 150 }))}
                    className="dev-input-light"
                    style={{ width: '140px' }}
                  />
                </div>
              )}

              <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '14px 16px', borderRadius: '12px', background: '#f8fafc', border: '1.5px solid #e2e8f0', cursor: 'pointer' }}>
                <div>
                  <div style={{ fontSize: '14px', fontWeight: 800, color: '#0f172a' }}>📶 السماح بالبصمة بدون إنترنت (Offline Punch Sync)</div>
                  <div style={{ fontSize: '12px', color: '#64748b', marginTop: '2px' }}>تخزين البصمات مشفرة على التابلت ومزامنتها فور عودة الإنترنت</div>
                </div>
                <input
                  type="checkbox"
                  checked={policies.allow_offline_punches}
                  onChange={(e) => setPolicies(p => ({ ...p, allow_offline_punches: e.target.checked }))}
                  style={{ width: '20px', height: '20px', cursor: 'pointer', accentColor: '#059669' }}
                />
              </label>

              <div>
                <label style={{ display: 'block', fontSize: '12.5px', fontWeight: 800, color: '#334155', marginBottom: '6px' }}>
                  الحد الأدنى لرقم إصدار التطبيق الإلزامي (Minimum App Version):
                </label>
                <input
                  type="text"
                  value={policies.min_app_version}
                  onChange={(e) => setPolicies(p => ({ ...p, min_app_version: e.target.value.trim() }))}
                  placeholder="2.5.0"
                  className="dev-input-light"
                  style={{ width: '160px', fontFamily: 'monospace' }}
                />
              </div>

              <div style={{ marginTop: '10px' }}>
                <button
                  type="submit"
                  disabled={isSaving}
                  className="dev-btn-cyber"
                >
                  <Save size={16} />
                  {isSaving ? 'جارِ التعميم...' : 'حفظ وتعميم السياسات على أجهزة الشركة'}
                </button>
              </div>
            </form>
          )}

          {/* TAB 4: REGISTERED FLEET DEVICES */}
          {activeTab === 'devices' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <div style={{ fontSize: '13.5px', color: '#475569' }}>
                  الأجهزة المسجلة التي تم تهيئتها لشركة <strong>{company.company_name}</strong>:
                </div>
                <button
                  type="button"
                  onClick={fetchCompanyDevices}
                  style={{
                    background: 'none',
                    border: 'none',
                    color: '#0284c7',
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '4px',
                    fontSize: '12.5px',
                    fontWeight: 800
                  }}
                >
                  <RefreshCw size={13} className={isLoadingDevices ? 'spin-anim' : ''} />
                  تحديث القائمة
                </button>
              </div>

              {devices.length === 0 ? (
                <div style={{
                  background: '#f8fafc',
                  border: '1.5px dashed #cbd5e1',
                  borderRadius: '16px',
                  padding: '40px',
                  textAlign: 'center',
                  color: '#64748b'
                }}>
                  <Smartphone size={36} style={{ margin: '0 auto 12px auto', opacity: 0.5 }} />
                  <div style={{ fontSize: '14px', fontWeight: 800, color: '#0f172a' }}>لم يتم ربط أي أجهزة أندرويد لهذه الشركة حتى الآن</div>
                  <div style={{ fontSize: '12.5px', marginTop: '4px' }}>قم بمسح رمز الـ QR أو كتابة كود التهيئة في التطبيق وسيظهر الجهاز هنا فورياً.</div>
                </div>
              ) : (
                <div style={{ overflowX: 'auto' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'right', fontSize: '13px' }}>
                    <thead>
                      <tr style={{ borderBottom: '2px solid #e2e8f0', color: '#64748b', background: '#f8fafc' }}>
                        <th style={{ padding: '10px 12px' }}>الجهاز والموديل</th>
                        <th style={{ padding: '10px 12px' }}>بصمة العتاد (Fingerprint)</th>
                        <th style={{ padding: '10px 12px' }}>الإصدار</th>
                        <th style={{ padding: '10px 12px' }}>الحالة</th>
                        <th style={{ padding: '10px 12px' }}>آخر اتصال</th>
                        <th style={{ padding: '10px 12px', textAlign: 'center' }}>إجراءات التحكم</th>
                      </tr>
                    </thead>
                    <tbody>
                      {devices.map(d => (
                        <tr key={d.id} style={{ borderBottom: '1px solid #f1f5f9' }}>
                          <td style={{ padding: '12px' }}>
                            <div style={{ fontWeight: 800, color: '#0f172a' }}>{d.device_model || 'هاتف أندرويد'}</div>
                            <div style={{ fontSize: '11px', color: '#64748b' }}>IP: {d.last_ip || 'غير معروف'}</div>
                          </td>
                          <td style={{ padding: '12px', fontFamily: 'monospace', fontSize: '12px', color: '#64748b' }}>
                            {String(d.device_fingerprint || d.id).slice(0, 16)}...
                          </td>
                          <td style={{ padding: '12px' }}>
                            <span style={{ background: '#f1f5f9', padding: '3px 8px', borderRadius: '6px', fontWeight: 700 }}>
                              v{d.app_version || '2.5.0'}
                            </span>
                          </td>
                          <td style={{ padding: '12px' }}>
                            <span style={{
                              background: d.status === 'active' ? '#f0fdf4' : '#fef2f2',
                              color: d.status === 'active' ? '#15803d' : '#b91c1c',
                              border: `1px solid ${d.status === 'active' ? '#bbf7d0' : '#fecaca'}`,
                              padding: '3px 10px',
                              borderRadius: '8px',
                              fontWeight: 900,
                              fontSize: '11.5px'
                            }}>
                              {d.status === 'active' ? 'نشط ✅' : d.status === 'blocked' ? 'محظور ⛔' : 'تم المسح 🗑️'}
                            </span>
                          </td>
                          <td style={{ padding: '12px', color: '#64748b' }}>
                            {d.last_seen_at ? new Date(d.last_seen_at).toLocaleTimeString('ar-EG') : '---'}
                          </td>
                          <td style={{ padding: '12px', textAlign: 'center' }}>
                            <div style={{ display: 'flex', gap: '6px', justifyContent: 'center' }}>
                              {d.status === 'active' ? (
                                <button
                                  type="button"
                                  onClick={() => handleDeviceAction(d.id, 'block')}
                                  title="حظر الجهاز"
                                  style={{
                                    background: '#fef2f2',
                                    border: '1px solid #fecaca',
                                    color: '#dc2626',
                                    borderRadius: '8px',
                                    padding: '5px 10px',
                                    cursor: 'pointer',
                                    fontSize: '11.5px',
                                    fontWeight: 800
                                  }}
                                >
                                  حظر
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => handleDeviceAction(d.id, 'unblock')}
                                  title="إلغاء حظر الجهاز"
                                  style={{
                                    background: '#f0fdf4',
                                    border: '1px solid #bbf7d0',
                                    color: '#16a34a',
                                    borderRadius: '8px',
                                    padding: '5px 10px',
                                    cursor: 'pointer',
                                    fontSize: '11.5px',
                                    fontWeight: 800
                                  }}
                                >
                                  تنشيط
                                </button>
                              )}

                              <button
                                type="button"
                                onClick={() => handleDeviceAction(d.id, 'wipe')}
                                title="مسح بيانات الجهاز عن بُعد"
                                style={{
                                  background: '#fffbeb',
                                  border: '1px solid #fde68a',
                                  color: '#d97706',
                                  borderRadius: '8px',
                                  padding: '5px 10px',
                                  cursor: 'pointer',
                                  fontSize: '11.5px',
                                  fontWeight: 800
                                }}
                              >
                                مسح
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
