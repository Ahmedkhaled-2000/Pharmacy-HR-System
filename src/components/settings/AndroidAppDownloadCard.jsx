import React, { useState, useEffect, useMemo } from 'react';
import QRCode from 'qrcode';
import {
  triggerAndroidApkDownload,
  getAndroidReleaseConfig
} from '../../utils/nativeAppUpdater';
import { API_BASE_URL } from '../../utils/apiClient';
import AndroidPermissionsManager from './AndroidPermissionsManager';

export default function AndroidAppDownloadCard({
  showToast,
  isCompact = false,
  state,
  setState,
  saveState,
  executeWithOwnerGuard
}) {
  const [copied, setCopied] = useState(false);
  const [serverManifest, setServerManifest] = useState(null);
  const [downloadCount, setDownloadCount] = useState(null);
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [showEditor, setShowEditor] = useState(false);
  const [testingUrl, setTestingUrl] = useState(false);
  const [urlTestResult, setUrlTestResult] = useState(null);

  const releaseCfg = useMemo(
    () => getAndroidReleaseConfig(state?.orgSettings, serverManifest),
    [state?.orgSettings, serverManifest]
  );

  const [draftUrl, setDraftUrl] = useState('');
  const [draftVersion, setDraftVersion] = useState('');
  const [draftBuild, setDraftBuild] = useState('');
  const [draftSizeLabel, setDraftSizeLabel] = useState('');
  const [draftFileName, setDraftFileName] = useState('');
  const [draftPackageName, setDraftPackageName] = useState('');
  const [draftCompatibility, setDraftCompatibility] = useState('');

  // مزامنة تلقائية مع بيانات التطبيق والحزمة الحية على السيرفر
  useEffect(() => {
    let cancelled = false;
    const base = String(API_BASE_URL || '').replace(/\/+$/, '');
    const infoUrl = base ? `${base}/app/download-info` : '/api/app/download-info';
    fetch(infoUrl, { method: 'GET', headers: { Accept: 'application/json' }, cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (cancelled || !data || !data.success) return;
        setServerManifest(data);
        if (typeof data.download_count === 'number') {
          setDownloadCount(data.download_count);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  // توليد رمز الـ QR محلياً 100% Offline عبر مكتبة qrcode بدون اعتماد على مواقع خارجية
  useEffect(() => {
    let active = true;
    if (!releaseCfg.downloadUrl) return;
    QRCode.toDataURL(releaseCfg.downloadUrl, {
      width: 220,
      margin: 2,
      errorCorrectionLevel: 'M',
      color: {
        dark: '#0f172a',
        light: '#ffffff'
      }
    })
      .then((dataUrl) => {
        if (active) setQrDataUrl(dataUrl);
      })
      .catch(() => {
        if (active) setQrDataUrl('');
      });
    return () => {
      active = false;
    };
  }, [releaseCfg.downloadUrl]);

  const handleOpenEditor = () => {
    setDraftUrl(releaseCfg.downloadUrl || '');
    setDraftVersion(releaseCfg.version || '');
    setDraftBuild(String(releaseCfg.build || ''));
    setDraftSizeLabel(releaseCfg.fileSizeLabel || '');
    setDraftFileName(releaseCfg.fileName || '');
    setDraftPackageName(releaseCfg.packageName || '');
    setDraftCompatibility(releaseCfg.compatibility || '');
    setShowEditor((prev) => !prev);
  };

  const handleSaveReleaseConfig = async (e) => {
    e.preventDefault();
    const updatedRelease = {
      downloadUrl: draftUrl.trim(),
      version: draftVersion.trim().replace(/^v/i, '') || releaseCfg.version,
      build: parseInt(draftBuild, 10) || releaseCfg.build,
      fileSizeLabel: draftSizeLabel.trim() || releaseCfg.fileSizeLabel,
      fileName: draftFileName.trim() || releaseCfg.fileName,
      packageName: draftPackageName.trim() || releaseCfg.packageName,
      compatibility: draftCompatibility.trim() || releaseCfg.compatibility,
      updatedAt: new Date().toISOString()
    };

    const nextOrgSettings = {
      ...(state?.orgSettings || {}),
      androidAppRelease: updatedRelease
    };
    const nextState = { ...state, orgSettings: nextOrgSettings };
    if (setState) setState(nextState);
    if (saveState) {
      await saveState(nextState, {
        entityType: 'orgSettings',
        entityId: 'all',
        data: nextOrgSettings,
        action: 'update'
      });
    }
    setShowEditor(false);
    showToast?.('✅ تم حفظ رابط وبيانات حزمة تطبيق الأندرويد على مستوى المنظومة');
  };

  const handleResetToServerDefaults = async () => {
    const nextOrgSettings = { ...(state?.orgSettings || {}) };
    delete nextOrgSettings.androidAppRelease;
    const nextState = { ...state, orgSettings: nextOrgSettings };
    if (setState) setState(nextState);
    if (saveState) {
      await saveState(nextState, {
        entityType: 'orgSettings',
        entityId: 'all',
        data: nextOrgSettings,
        action: 'update'
      });
    }
    setShowEditor(false);
    showToast?.('🔄 تم استعادة الرابط وبيانات التطبيق الافتراضية من السيرفر');
  };

  const handleCopyLink = () => {
    try {
      navigator.clipboard.writeText(releaseCfg.downloadUrl);
      setCopied(true);
      showToast?.('✅ تم نسخ رابط تحميل التطبيق إلى الحافظة');
      setTimeout(() => setCopied(false), 2500);
    } catch {
      showToast?.('⚠️ تعذر نسخ الرابط تلقائياً');
    }
  };

  const handleDownloadQrPng = () => {
    if (!qrDataUrl) return;
    const a = document.createElement('a');
    a.href = qrDataUrl;
    a.download = `QR-PharmacyApp-v${releaseCfg.version}.png`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  };

  const handlePrintQrPoster = () => {
    if (!qrDataUrl) return;
    const win = window.open('', '_blank', 'width=520,height=680');
    if (!win) return;
    const orgTitle = state?.orgSettings?.orgName || 'منظومة إدارة الصيدليات';
    win.document.write(`
      <html dir="rtl" lang="ar">
        <head>
          <meta charset="utf-8" />
          <title>ملصق تحميل تطبيق الموظفين - ${orgTitle}</title>
          <style>
            body { font-family: 'Tajawal', Arial, sans-serif; text-align: center; padding: 32px; background: #fff; color: #0f172a; }
            .card { border: 2px solid #0d9488; border-radius: 18px; padding: 28px; max-width: 400px; margin: 0 auto; }
            h2 { color: #0f766e; margin: 0 0 8px; }
            .ver { display: inline-block; background: #059669; color: #fff; padding: 3px 12px; border-radius: 99px; font-weight: bold; font-size: 13px; margin-bottom: 16px; }
            img { width: 230px; height: 230px; border: 1px solid #e2e8f0; border-radius: 12px; padding: 8px; }
            .url { direction: ltr; font-size: 11px; color: #475569; word-break: break-all; margin-top: 12px; background: #f8fafc; padding: 8px; border-radius: 8px; }
          </style>
        </head>
        <body onload="window.print()">
          <div class="card">
            <h2>📱 ${orgTitle}</h2>
            <div class="ver">تطبيق الأندرويد — الإصدار v${releaseCfg.version} (Build ${releaseCfg.build})</div>
            <div><img src="${qrDataUrl}" alt="QR Code" /></div>
            <p style="font-weight:bold;margin:14px 0 4px;">امسح الرمز بكاميرا الهاتف لتنزيل وتثبيت التطبيق</p>
            <p style="font-size:12px;color:#64748b;margin:0;">الحجم: ${releaseCfg.fileSizeLabel} | ${releaseCfg.compatibility}</p>
            <div class="url">${releaseCfg.downloadUrl}</div>
          </div>
        </body>
      </html>
    `);
    win.document.close();
  };

  const handleTestUrl = async () => {
    setTestingUrl(true);
    setUrlTestResult(null);
    const t0 = performance.now();
    try {
      const res = await fetch(releaseCfg.downloadUrl, { method: 'HEAD', cache: 'no-store' });
      const ms = Math.round(performance.now() - t0);
      const len = Number(res.headers.get('content-length') || 0);
      setUrlTestResult({
        ok: res.ok,
        status: res.status,
        ms,
        sizeLabel: len > 0 ? `${(len / (1024 * 1024)).toFixed(2)} MB` : null
      });
    } catch {
      setUrlTestResult({
        ok: false,
        status: 'CORS / External',
        ms: Math.round(performance.now() - t0)
      });
    } finally {
      setTestingUrl(false);
    }
  };

  if (isCompact) {
    return (
      <div
        className="card settings-card"
        style={{
          background: 'linear-gradient(135deg, #f0fdf4 0%, #ecfdf5 100%)',
          border: '1px solid #a7f3d0',
          borderRadius: '14px',
          padding: '16px 20px',
          marginBottom: '20px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: '14px',
          boxShadow: '0 2px 8px rgba(16, 185, 129, 0.08)'
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
          <div
            style={{
              width: '46px',
              height: '46px',
              borderRadius: '12px',
              background: 'linear-gradient(135deg, #059669, #10b981)',
              color: '#ffffff',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: '24px',
              boxShadow: '0 4px 10px rgba(5, 150, 105, 0.25)',
              flexShrink: 0
            }}
          >
            📱
          </div>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <h4 style={{ margin: 0, fontSize: '15px', color: '#065f46', fontWeight: '800' }}>
                تطبيق الأندرويد للهواتف الذكية (Android APK)
              </h4>
              <span
                style={{
                  background: '#059669',
                  color: '#ffffff',
                  fontSize: '11px',
                  fontWeight: '800',
                  padding: '2px 8px',
                  borderRadius: '99px'
                }}
              >
                v{releaseCfg.version}
              </span>
            </div>
            <p style={{ margin: '3px 0 0', fontSize: '12.5px', color: '#047857' }}>
              متاح للتنزيل المباشر للموظفين ومديري الفروع مع دعم المزامنة اللحظية والتحديث الذاتي
            </p>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          <button
            type="button"
            onClick={() => triggerAndroidApkDownload({ orgSettings: state?.orgSettings, serverManifest })}
            style={{
              background: 'linear-gradient(135deg, #059669, #10b981)',
              color: '#ffffff',
              border: 'none',
              padding: '9px 18px',
              borderRadius: '8px',
              fontSize: '13px',
              fontWeight: '800',
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
              boxShadow: '0 2px 6px rgba(5, 150, 105, 0.3)'
            }}
          >
            <span>📥</span>
            <span>تنزيل ملف APK</span>
          </button>
          <button
            type="button"
            onClick={handleCopyLink}
            style={{
              background: '#ffffff',
              color: '#065f46',
              border: '1px solid #a7f3d0',
              padding: '9px 14px',
              borderRadius: '8px',
              fontSize: '12.5px',
              fontWeight: '700',
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: '5px'
            }}
          >
            <span>{copied ? '✅' : '📋'}</span>
            <span>{copied ? 'تم النسخ' : 'نسخ الرابط'}</span>
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      className="card settings-card fade-in"
      style={{
        background: 'var(--surface, #ffffff)',
        border: '1px solid var(--border, #e2e8f0)',
        borderRadius: '16px',
        padding: '24px',
        marginBottom: '24px',
        boxShadow: '0 4px 20px rgba(0,0,0,0.04)'
      }}
    >
      {/* Top Banner Header */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '16px',
          paddingBottom: '20px',
          borderBottom: '1px solid var(--border, #e2e8f0)'
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
          <div
            style={{
              width: '56px',
              height: '56px',
              borderRadius: '14px',
              background: 'linear-gradient(135deg, #059669, #10b981)',
              color: '#ffffff',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: '30px',
              boxShadow: '0 4px 14px rgba(5, 150, 105, 0.3)',
              flexShrink: 0
            }}
          >
            📱
          </div>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
              <h3 style={{ margin: 0, fontSize: '19px', fontWeight: '800', color: 'var(--text, #1e293b)' }}>
                تطبيق الأندرويد للهواتف الذكية (Android Mobile App)
              </h3>
              <span
                style={{
                  background: '#059669',
                  color: '#ffffff',
                  fontSize: '12px',
                  fontWeight: '800',
                  padding: '3px 10px',
                  borderRadius: '99px'
                }}
              >
                الإصدار v{releaseCfg.version} (Build {releaseCfg.build})
              </span>
              {downloadCount !== null && (
                <span
                  style={{
                    background: '#eff6ff',
                    color: '#1d4ed8',
                    border: '1px solid #bfdbfe',
                    fontSize: '11.5px',
                    fontWeight: '800',
                    padding: '2px 9px',
                    borderRadius: '99px'
                  }}
                >
                  ⬇️ {downloadCount} تحميل
                </span>
              )}
            </div>
            <p style={{ margin: '4px 0 0', color: 'var(--muted, #64748b)', fontSize: '13.5px' }}>
              تطبيق مخصص للهواتف يتيح للموظفين ومديري الفروع تسجيل البصمة، متابعة الورديات، وتقديم الطلبات مع المزامنة اللحظية
            </p>
          </div>
        </div>

        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          <button
            type="button"
            onClick={() => triggerAndroidApkDownload({ orgSettings: state?.orgSettings, serverManifest })}
            style={{
              background: 'linear-gradient(135deg, #059669, #10b981)',
              color: '#ffffff',
              border: 'none',
              padding: '11px 20px',
              borderRadius: '10px',
              fontSize: '14px',
              fontWeight: '800',
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: '8px',
              boxShadow: '0 4px 12px rgba(16, 185, 129, 0.35)',
              transition: 'transform 0.15s ease'
            }}
          >
            <span style={{ fontSize: '18px' }}>📥</span>
            <span>تحميل ملف APK مباشرة</span>
          </button>
          <button
            type="button"
            onClick={handleCopyLink}
            style={{
              background: 'var(--surface-muted, #f8fafc)',
              color: 'var(--text, #334155)',
              border: '1px solid var(--border, #cbd5e1)',
              padding: '11px 15px',
              borderRadius: '10px',
              fontSize: '13.5px',
              fontWeight: '700',
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: '6px'
            }}
          >
            <span>{copied ? '✅' : '📋'}</span>
            <span>{copied ? 'تم النسخ' : 'نسخ رابط التحميل'}</span>
          </button>
          {setState && (
            <button
              type="button"
              onClick={handleOpenEditor}
              style={{
                background: showEditor ? '#0f766e' : '#f0fdfa',
                color: showEditor ? '#ffffff' : '#0f766e',
                border: '1px solid #99f6e4',
                padding: '11px 14px',
                borderRadius: '10px',
                fontSize: '13px',
                fontWeight: '800',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: '5px'
              }}
            >
              <span>✏️</span>
              <span>{showEditor ? 'إغلاق المحرر' : 'تعديل الرابط والبيانات'}</span>
            </button>
          )}
        </div>
      </div>

      {/* Live Link Bar & Test Utility */}
      <div
        style={{
          marginTop: '14px',
          padding: '10px 14px',
          background: '#f8fafc',
          border: '1px solid #e2e8f0',
          borderRadius: '10px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: '10px'
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flex: 1, minWidth: '240px', overflow: 'hidden' }}>
          <span style={{ fontSize: '13px', fontWeight: 800, color: '#0f766e', whiteSpace: 'nowrap' }}>🔗 رابط التحميل الفعّال:</span>
          <code style={{ direction: 'ltr', fontSize: '12px', color: '#334155', background: '#fff', padding: '3px 8px', borderRadius: '6px', border: '1px solid #e2e8f0', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {releaseCfg.downloadUrl}
          </code>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          {urlTestResult && (
            <span
              style={{
                fontSize: '11.5px',
                fontWeight: 800,
                padding: '3px 9px',
                borderRadius: '99px',
                background: urlTestResult.ok ? '#dcfce7' : '#fef3c7',
                color: urlTestResult.ok ? '#15803d' : '#92400e',
                border: `1px solid ${urlTestResult.ok ? '#86efac' : '#fde68a'}`
              }}
            >
              {urlTestResult.ok
                ? `🟢 متاح HTTP ${urlTestResult.status} (${urlTestResult.ms}ms${urlTestResult.sizeLabel ? ` • ${urlTestResult.sizeLabel}` : ''})`
                : `⚠️ ${urlTestResult.status} (${urlTestResult.ms}ms)`}
            </span>
          )}
          <button
            type="button"
            disabled={testingUrl}
            onClick={handleTestUrl}
            style={{
              background: '#fff',
              color: '#0284c7',
              border: '1px solid #bae6fd',
              padding: '5px 11px',
              borderRadius: '8px',
              fontSize: '12px',
              fontWeight: 800,
              cursor: testingUrl ? 'wait' : 'pointer'
            }}
          >
            {testingUrl ? 'جاري الفحص...' : '🔎 فحص الرابط'}
          </button>
        </div>
      </div>

      {/* Collapsible Dynamic Release Config Editor */}
      {showEditor && (
        <form
          onSubmit={handleSaveReleaseConfig}
          className="fade-in"
          style={{
            marginTop: '16px',
            padding: '18px',
            background: '#f0fdfa',
            border: '1.5px solid #5eead4',
            borderRadius: '12px',
            display: 'flex',
            flexDirection: 'column',
            gap: '12px'
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
            <strong style={{ color: '#0f766e', fontSize: '14.5px' }}>
              ⚙️ تحديث رابط التحميل وبيانات حزمة التطبيق مركزياً (يُعمم تلقائياً على جميع البوابات والـ QR)
            </strong>
            {releaseCfg.hasCustomOverride && (
              <button
                type="button"
                onClick={handleResetToServerDefaults}
                style={{
                  background: '#fff',
                  color: '#b45309',
                  border: '1px solid #fde68a',
                  padding: '4px 10px',
                  borderRadius: '7px',
                  fontSize: '11.5px',
                  fontWeight: 800,
                  cursor: 'pointer'
                }}
              >
                🔄 استعادة بيانات السيرفر التلقائية
              </button>
            )}
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '10px' }}>
            <div style={{ gridColumn: '1 / -1' }}>
              <label style={{ display: 'block', fontSize: '12px', fontWeight: 800, color: '#115e59', marginBottom: '4px' }}>
                رابط التحميل المباشر (Download URL):
              </label>
              <input
                type="text"
                dir="ltr"
                value={draftUrl}
                onChange={(e) => setDraftUrl(e.target.value)}
                placeholder="https://pharmasystem.net/downloads/pharmacy-employee-portal.apk"
                style={{ width: '100%', padding: '8px 10px', borderRadius: '8px', border: '1px solid #99f6e4', fontSize: '13px', fontWeight: 600 }}
              />
            </div>

            <div>
              <label style={{ display: 'block', fontSize: '12px', fontWeight: 800, color: '#115e59', marginBottom: '4px' }}>
                رقم الإصدار (Version):
              </label>
              <input
                type="text"
                dir="ltr"
                value={draftVersion}
                onChange={(e) => setDraftVersion(e.target.value)}
                style={{ width: '100%', padding: '8px 10px', borderRadius: '8px', border: '1px solid #99f6e4', fontSize: '13px', fontWeight: 700 }}
              />
            </div>

            <div>
              <label style={{ display: 'block', fontSize: '12px', fontWeight: 800, color: '#115e59', marginBottom: '4px' }}>
                رقم البناء (Build Code):
              </label>
              <input
                type="number"
                dir="ltr"
                value={draftBuild}
                onChange={(e) => setDraftBuild(e.target.value)}
                style={{ width: '100%', padding: '8px 10px', borderRadius: '8px', border: '1px solid #99f6e4', fontSize: '13px', fontWeight: 700 }}
              />
            </div>

            <div>
              <label style={{ display: 'block', fontSize: '12px', fontWeight: 800, color: '#115e59', marginBottom: '4px' }}>
                حجم الملف المعروض:
              </label>
              <input
                type="text"
                value={draftSizeLabel}
                onChange={(e) => setDraftSizeLabel(e.target.value)}
                style={{ width: '100%', padding: '8px 10px', borderRadius: '8px', border: '1px solid #99f6e4', fontSize: '13px', fontWeight: 700 }}
              />
            </div>

            <div>
              <label style={{ display: 'block', fontSize: '12px', fontWeight: 800, color: '#115e59', marginBottom: '4px' }}>
                اسم الملف:
              </label>
              <input
                type="text"
                dir="ltr"
                value={draftFileName}
                onChange={(e) => setDraftFileName(e.target.value)}
                style={{ width: '100%', padding: '8px 10px', borderRadius: '8px', border: '1px solid #99f6e4', fontSize: '13px', fontWeight: 600 }}
              />
            </div>

            <div>
              <label style={{ display: 'block', fontSize: '12px', fontWeight: 800, color: '#115e59', marginBottom: '4px' }}>
                اسم الحزمة (Package ID):
              </label>
              <input
                type="text"
                dir="ltr"
                value={draftPackageName}
                onChange={(e) => setDraftPackageName(e.target.value)}
                style={{ width: '100%', padding: '8px 10px', borderRadius: '8px', border: '1px solid #99f6e4', fontSize: '13px', fontWeight: 600 }}
              />
            </div>

            <div>
              <label style={{ display: 'block', fontSize: '12px', fontWeight: 800, color: '#115e59', marginBottom: '4px' }}>
                التوافق (Android Min SDK):
              </label>
              <input
                type="text"
                value={draftCompatibility}
                onChange={(e) => setDraftCompatibility(e.target.value)}
                style={{ width: '100%', padding: '8px 10px', borderRadius: '8px', border: '1px solid #99f6e4', fontSize: '13px', fontWeight: 600 }}
              />
            </div>
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
            <button type="button" className="btn btn-ghost" onClick={() => setShowEditor(false)}>
              إلغاء
            </button>
            <button
              type="submit"
              style={{
                background: '#059669',
                color: '#fff',
                border: 'none',
                padding: '8px 18px',
                borderRadius: '8px',
                fontWeight: 800,
                fontSize: '13px',
                cursor: 'pointer'
              }}
            >
              💾 حفظ وتحديث جميع البوابات والـ QR
            </button>
          </div>
        </form>
      )}

      {/* Main Content Grid: Offline QR Code & Real Server Specifications */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))',
          gap: '20px',
          marginTop: '18px'
        }}
      >
        {/* QR Code Card for Scanning from Mobile (Generated Locally Offline) */}
        <div
          style={{
            background: 'linear-gradient(135deg, #f8fafc 0%, #f1f5f9 100%)',
            border: '1px solid var(--border, #e2e8f0)',
            borderRadius: '12px',
            padding: '20px',
            textAlign: 'center',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center'
          }}
        >
          <div
            style={{
              background: '#ffffff',
              padding: '10px',
              borderRadius: '12px',
              boxShadow: '0 4px 12px rgba(0,0,0,0.06)',
              marginBottom: '12px'
            }}
          >
            {qrDataUrl ? (
              <img
                src={qrDataUrl}
                alt="QR Code for Android APK Download"
                style={{ width: '164px', height: '164px', display: 'block', borderRadius: '6px' }}
              />
            ) : (
              <div style={{ width: '164px', height: '164px', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '12px', color: '#64748b' }}>
                جاري توليد QR...
              </div>
            )}
          </div>
          <h5 style={{ margin: '0 0 4px', fontSize: '14px', fontWeight: '800', color: 'var(--text, #1e293b)' }}>
            📷 امسح الرمز بكاميرا هاتفك
          </h5>
          <p style={{ margin: '0 0 10px', fontSize: '12px', color: 'var(--muted, #64748b)' }}>
            مولّد محلياً للرابط المباشر لبدء تنزيل التطبيق فوراً على الهاتف
          </p>
          <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', justifyContent: 'center' }}>
            <button
              type="button"
              onClick={handleDownloadQrPng}
              disabled={!qrDataUrl}
              style={{
                background: '#fff',
                color: '#0f766e',
                border: '1px solid #99f6e4',
                padding: '4px 10px',
                borderRadius: '7px',
                fontSize: '11.5px',
                fontWeight: 800,
                cursor: qrDataUrl ? 'pointer' : 'not-allowed'
              }}
            >
              💾 حفظ صورة QR
            </button>
            <button
              type="button"
              onClick={handlePrintQrPoster}
              disabled={!qrDataUrl}
              style={{
                background: '#0d9488',
                color: '#fff',
                border: 'none',
                padding: '4px 10px',
                borderRadius: '7px',
                fontSize: '11.5px',
                fontWeight: 800,
                cursor: qrDataUrl ? 'pointer' : 'not-allowed'
              }}
            >
              🖨️ طباعة ملصق للفروع
            </button>
          </div>
        </div>

        {/* Technical Specs & Version Info */}
        <div
          style={{
            background: 'var(--surface-muted, #f8fafc)',
            border: '1px solid var(--border, #e2e8f0)',
            borderRadius: '12px',
            padding: '20px',
            display: 'flex',
            flexDirection: 'column',
            gap: '10px'
          }}
        >
          <h5 style={{ margin: '0 0 2px', fontSize: '14.5px', fontWeight: '800', color: '#0f766e' }}>
            ℹ️ بيانات حزمة التطبيق (Package Details)
          </h5>

          <div style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 0', borderBottom: '1px solid rgba(0,0,0,0.06)', fontSize: '13px' }}>
            <span style={{ color: 'var(--muted, #64748b)' }}>اسم الملف:</span>
            <span style={{ fontWeight: '700', direction: 'ltr' }}>{releaseCfg.fileName}</span>
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 0', borderBottom: '1px solid rgba(0,0,0,0.06)', fontSize: '13px' }}>
            <span style={{ color: 'var(--muted, #64748b)' }}>رقم الإصدار:</span>
            <span style={{ fontWeight: '800', color: '#059669' }}>v{releaseCfg.version} (Build {releaseCfg.build})</span>
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 0', borderBottom: '1px solid rgba(0,0,0,0.06)', fontSize: '13px' }}>
            <span style={{ color: 'var(--muted, #64748b)' }}>حجم الملف:</span>
            <span style={{ fontWeight: '700' }}>{releaseCfg.fileSizeLabel}</span>
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 0', borderBottom: '1px solid rgba(0,0,0,0.06)', fontSize: '13px' }}>
            <span style={{ color: 'var(--muted, #64748b)' }}>اسم الحزمة:</span>
            <span style={{ fontWeight: '600', direction: 'ltr', fontSize: '12px' }}>{releaseCfg.packageName}</span>
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 0', borderBottom: releaseCfg.sha256 ? '1px solid rgba(0,0,0,0.06)' : 'none', fontSize: '13px' }}>
            <span style={{ color: 'var(--muted, #64748b)' }}>التوافق:</span>
            <span style={{ fontWeight: '700' }}>{releaseCfg.compatibility}</span>
          </div>

          {releaseCfg.sha256 && (
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '4px 0', fontSize: '11.5px' }}>
              <span style={{ color: 'var(--muted, #64748b)' }}>بصمة SHA-256:</span>
              <code style={{ direction: 'ltr', fontWeight: '700', color: '#475569', background: '#fff', padding: '2px 6px', borderRadius: '5px', border: '1px solid #e2e8f0' }} title={releaseCfg.sha256}>
                {releaseCfg.sha256.slice(0, 12)}…{releaseCfg.sha256.slice(-8)}
              </code>
            </div>
          )}
        </div>

        {/* Installation Instructions */}
        <div
          style={{
            background: 'linear-gradient(135deg, #eff6ff 0%, #e0f2fe 100%)',
            border: '1px solid #bfdbfe',
            borderRadius: '12px',
            padding: '20px',
            display: 'flex',
            flexDirection: 'column',
            gap: '8px'
          }}
        >
          <h5 style={{ margin: '0 0 4px', fontSize: '14.5px', fontWeight: '800', color: '#1d4ed8' }}>
            🚀 خطوات تثبيت التطبيق على الهاتف
          </h5>

          <div style={{ display: 'flex', gap: '8px', alignItems: 'flex-start', fontSize: '12.5px', color: '#1e40af' }}>
            <span style={{ background: '#3b82f6', color: '#fff', borderRadius: '50%', width: '18px', height: '18px', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '11px', flexShrink: 0 }}>1</span>
            <span>اضغط زر <strong>تحميل ملف APK</strong> أو امسح رمز الـ QR أعلاه.</span>
          </div>

          <div style={{ display: 'flex', gap: '8px', alignItems: 'flex-start', fontSize: '12.5px', color: '#1e40af' }}>
            <span style={{ background: '#3b82f6', color: '#fff', borderRadius: '50%', width: '18px', height: '18px', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '11px', flexShrink: 0 }}>2</span>
            <span>افتح الملف بعد اكتمال التحميل من شريط الإشعارات أو مدير الملفات.</span>
          </div>

          <div style={{ display: 'flex', gap: '8px', alignItems: 'flex-start', fontSize: '12.5px', color: '#1e40af' }}>
            <span style={{ background: '#3b82f6', color: '#fff', borderRadius: '50%', width: '18px', height: '18px', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '11px', flexShrink: 0 }}>3</span>
            <span>في حال ظهور رسالة أمان، اختر <strong>السماح بتثبيت التطبيقات غير المعروفة</strong> لهذا المتصفح.</span>
          </div>

          <div style={{ display: 'flex', gap: '8px', alignItems: 'flex-start', fontSize: '12.5px', color: '#1e40af' }}>
            <span style={{ background: '#3b82f6', color: '#fff', borderRadius: '50%', width: '18px', height: '18px', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '11px', flexShrink: 0 }}>4</span>
            <span>افتح التطبيق وسجّل الدخول بكود الموظف وكلمة المرور الخاصة بك.</span>
          </div>
        </div>
      </div>

      {/* وحدة إدارة والتحكم الموحدة في صلاحيات صفحات وميزات تطبيق الأندرويد */}
      {!isCompact && state && (
        <AndroidPermissionsManager
          state={state}
          setState={setState}
          saveState={saveState}
          showToast={showToast}
          executeWithOwnerGuard={executeWithOwnerGuard}
        />
      )}
    </div>
  );
}
