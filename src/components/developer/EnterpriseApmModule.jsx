import React, { useState, useEffect, useCallback } from 'react';
import {
  ShieldCheck,
  Activity,
  Database,
  Server,
  Zap,
  RefreshCw,
  Clock,
  CheckCircle2,
  AlertTriangle,
  Send,
  Cpu,
  Layers,
  ArrowUpRight,
  TrendingUp,
  RotateCcw,
  Sliders,
  Check
} from 'lucide-react';
import { API_BASE_URL, getDeveloperAuthHeaders } from '../../utils/apiClient';
import { developerApi } from '../../services/developerApi';

export default function EnterpriseApmModule({ showToast }) {
  const [telemetry, setTelemetry] = useState(null);
  const [impactData, setImpactData] = useState({ by_company: [], by_release: [], deployments: [] });
  const [deployForm, setDeployForm] = useState({ release_version: '', notes: '' });
  const [isRecordingDeploy, setIsRecordingDeploy] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [isReconciling, setIsReconciling] = useState(false);
  const [isFlushingOutbox, setIsFlushingOutbox] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [lastRefreshedAt, setLastRefreshedAt] = useState(null);

  const getAuthHeaders = useCallback(() => {
    return getDeveloperAuthHeaders({ 'Content-Type': 'application/json' });
  }, []);

  const fetchTelemetry = useCallback(async (silent = false) => {
    if (!silent) setIsLoading(true);
    try {
      const [res, imp] = await Promise.all([
        fetch(`${API_BASE_URL}/developer/health/telemetry`, { headers: getAuthHeaders() }),
        developerApi.getTelemetryImpact().catch(() => null)
      ]);
      const data = await res.json();
      if (data?.success) {
        setTelemetry(data);
        setLastRefreshedAt(new Date().toLocaleTimeString('ar-EG'));
      } else if (!silent && showToast) {
        showToast(data?.error || 'فشل جلب مقاييس الأداء', 'error');
      }
      if (imp?.success) {
        setImpactData({
          by_company: imp.by_company || [],
          by_release: imp.by_release || [],
          deployments: imp.deployments || []
        });
      }
    } catch (err) {
      if (!silent && showToast) showToast('تعذر الاتصال بخادم المقاييس: ' + err.message, 'error');
    } finally {
      if (!silent) setIsLoading(false);
    }
  }, [getAuthHeaders, showToast]);

  const handleRecordDeployment = async (e) => {
    e.preventDefault();
    if (!deployForm.release_version.trim()) return;
    setIsRecordingDeploy(true);
    try {
      const res = await developerApi.createDeploymentMarker({
        release_version: deployForm.release_version.trim(),
        notes: deployForm.notes.trim()
      });
      if (res?.success) {
        showToast?.(`تم تسجيل علامة النشر ${deployForm.release_version.trim()} بنجاح`);
        setDeployForm({ release_version: '', notes: '' });
        fetchTelemetry(true);
      } else {
        showToast?.(res?.error || 'تعذر تسجيل علامة النشر');
      }
    } catch {
      showToast?.('حدث خطأ أثناء تسجيل علامة النشر');
    } finally {
      setIsRecordingDeploy(false);
    }
  };

  useEffect(() => {
    fetchTelemetry(false);
    if (!autoRefresh) return;
    const interval = setInterval(() => {
      fetchTelemetry(true);
    }, 10000);
    return () => clearInterval(interval);
  }, [fetchTelemetry, autoRefresh]);

  const handleRunReconciliation = async () => {
    setIsReconciling(true);
    try {
      const res = await fetch(`${API_BASE_URL}/developer/reconcile/run`, {
        method: 'POST',
        headers: getAuthHeaders()
      });
      const data = await res.json();
      if (data && data.success) {
        if (showToast) showToast('✅ اكتملت عملية مصالحة البيانات وترميم السجلات بنجاح!', 'success');
        fetchTelemetry(true);
      } else {
        if (showToast) showToast(data.error || 'فشلت عملية المصالحة', 'error');
      }
    } catch (err) {
      if (showToast) showToast('خطأ أثناء تشغيل المصالحة: ' + err.message, 'error');
    } finally {
      setIsReconciling(false);
    }
  };

  const handleFlushOutbox = async () => {
    setIsFlushingOutbox(true);
    try {
      const res = await fetch(`${API_BASE_URL}/developer/outbox/flush`, {
        method: 'POST',
        headers: getAuthHeaders()
      });
      const data = await res.json();
      if (data && data.success) {
        if (showToast) showToast(`📬 تمت معالجة ${data.processedCount || 0} حدث في طابور المعاملات!`, 'success');
        fetchTelemetry(true);
      } else {
        if (showToast) showToast(data.error || 'فشل تفريغ صندوق الإرسال', 'error');
      }
    } catch (err) {
      if (showToast) showToast('خطأ أثناء معالجة الصندوق: ' + err.message, 'error');
    } finally {
      setIsFlushingOutbox(false);
    }
  };

  const perf = telemetry?.performance || {};
  const infra = telemetry?.infrastructure || {};
  const outbox = telemetry?.outbox || {};
  const reconciliation = telemetry?.reconciliation || {};
  const slowQueries = telemetry?.slowQueries || [];
  const reconcileLogs = reconciliation?.recentLogs || [];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
      {/* ── Top Header & Actions ── */}
      <div style={{
        background: '#ffffff',
        border: '1px solid #e2e8f0',
        borderRadius: '16px',
        padding: '24px',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        flexWrap: 'wrap',
        gap: '16px',
        boxShadow: '0 1px 3px rgba(0,0,0,0.05)'
      }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <div style={{ background: 'rgba(16, 185, 129, 0.1)', color: '#059669', padding: '8px', borderRadius: '12px' }}>
              <ShieldCheck size={26} />
            </div>
            <div>
              <h2 style={{ margin: 0, fontSize: '20px', fontWeight: 900, color: '#0f172a' }}>
                مركز صحة النظام والمعاملات الذرية ومراقبة الأداء (APM Hub)
              </h2>
              <p style={{ margin: '4px 0 0 0', fontSize: '13px', color: '#64748b' }}>
                مراقبة حية للمعاملات الذرية (ACID)، صندوق الإرسال (Outbox)، شيطان المصالحة، والاستعلامات البطيئة
              </p>
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
          {lastRefreshedAt && (
            <span style={{ fontSize: '12px', color: '#94a3b8', display: 'flex', alignItems: 'center', gap: '4px' }}>
              <Clock size={13} />
              آخر تحديث: {lastRefreshedAt}
            </span>
          )}

          <button
            type="button"
            onClick={() => setAutoRefresh(!autoRefresh)}
            style={{
              padding: '8px 14px',
              borderRadius: '10px',
              border: '1px solid #cbd5e1',
              background: autoRefresh ? '#f0fdf4' : '#ffffff',
              color: autoRefresh ? '#15803d' : '#475569',
              fontSize: '12px',
              fontWeight: 700,
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: '6px'
            }}
          >
            <Activity size={14} />
            {autoRefresh ? 'التحديث التلقائي نشط (10s)' : 'التحديث التلقائي متوقف'}
          </button>

          <button
            type="button"
            onClick={() => fetchTelemetry(false)}
            disabled={isLoading}
            style={{
              padding: '8px 16px',
              borderRadius: '10px',
              border: '1px solid #cbd5e1',
              background: '#ffffff',
              color: '#334155',
              fontSize: '13px',
              fontWeight: 700,
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: '6px'
            }}
          >
            <RefreshCw size={14} className={isLoading ? 'animate-spin' : ''} />
            تحديث
          </button>

          <button
            type="button"
            onClick={handleFlushOutbox}
            disabled={isFlushingOutbox}
            style={{
              padding: '8px 16px',
              borderRadius: '10px',
              border: '1px solid #0284c7',
              background: '#0284c7',
              color: '#ffffff',
              fontSize: '13px',
              fontWeight: 700,
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: '6px'
            }}
          >
            <Send size={14} className={isFlushingOutbox ? 'animate-pulse' : ''} />
            معالجة الـ Outbox الآن
          </button>

          <button
            type="button"
            onClick={handleRunReconciliation}
            disabled={isReconciling}
            style={{
              padding: '8px 18px',
              borderRadius: '10px',
              border: 'none',
              background: '#059669',
              color: '#ffffff',
              fontSize: '13px',
              fontWeight: 700,
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
              boxShadow: '0 2px 4px rgba(5, 150, 105, 0.25)'
            }}
          >
            <RotateCcw size={14} className={isReconciling ? 'animate-spin' : ''} />
            تشغيل فحص ومصالحة البيانات الآن 🔄
          </button>
        </div>
      </div>

      {/* ── Architecture Health Banner ── */}
      <div style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
        gap: '16px'
      }}>
        <div style={{ background: '#ffffff', border: '1px solid #cbd5e1', borderRadius: '14px', padding: '18px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: '13px', color: '#475569', fontWeight: 700 }}>سلامة المعاملات ومجمع قاعدة البيانات</span>
            <span style={{ background: '#dcfce7', color: '#166534', padding: '2px 8px', borderRadius: '8px', fontSize: '11px', fontWeight: 800 }}>READ COMMITTED</span>
          </div>
          <div style={{ fontSize: '22px', fontWeight: 900, color: '#0f172a', marginTop: '10px' }}>
            {infra.dbPool ? `${infra.dbPool.totalCount || 0} قناة متصلة` : 'في انتظار القياس'}
          </div>
          <p style={{ margin: '4px 0 0 0', fontSize: '12px', color: '#15803d', fontWeight: 600 }}>
            انتظار: {infra.dbPool?.waitingCount || 0} · خاملة: {infra.dbPool?.idleCount || 0}
          </p>
        </div>

        <div style={{ background: '#ffffff', border: '1px solid #cbd5e1', borderRadius: '14px', padding: '18px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: '13px', color: '#475569', fontWeight: 700 }}>منع تكرار العمليات (Idempotency)</span>
            <span style={{ background: '#e0f2fe', color: '#075985', padding: '2px 8px', borderRadius: '8px', fontSize: '11px', fontWeight: 800 }}>
              {infra.idempotencyActive !== false ? 'مفعل' : 'متوقف'}
            </span>
          </div>
          <div style={{ fontSize: '22px', fontWeight: 900, color: '#0f172a', marginTop: '10px' }}>
            {infra.redisConnected ? 'محمي بـ Redis + PostgreSQL' : 'محمي بـ PostgreSQL'}
          </div>
          <p style={{ margin: '4px 0 0 0', fontSize: '12px', color: '#0369a1', fontWeight: 600 }}>تحقق فعلي من طلبات المعاملات المكررة</p>
        </div>

        <div style={{ background: '#ffffff', border: '1px solid #cbd5e1', borderRadius: '14px', padding: '18px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: '13px', color: '#475569', fontWeight: 700 }}>طابور المعاملات (Transactional Outbox)</span>
            <span style={{ background: outbox.pending > 0 ? '#fef3c7' : '#dcfce7', color: outbox.pending > 0 ? '#92400e' : '#166534', padding: '2px 8px', borderRadius: '8px', fontSize: '11px', fontWeight: 800 }}>
              {outbox.pending > 0 ? `${outbox.pending} معلق` : 'لا توجد معلقات'}
            </span>
          </div>
          <div style={{ fontSize: '22px', fontWeight: 900, color: '#0f172a', marginTop: '10px' }}>
            {outbox.completed || 0} <span style={{ fontSize: '14px', color: '#475569', fontWeight: 600 }}>حدث مكتمل</span>
          </div>
          <p style={{ margin: '4px 0 0 0', fontSize: '12px', color: '#475569', fontWeight: 600 }}>
            فشل متوقف (Dead Letter): {outbox.deadLetter || 0}
          </p>
        </div>

        <div style={{ background: '#ffffff', border: '1px solid #cbd5e1', borderRadius: '14px', padding: '18px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: '13px', color: '#475569', fontWeight: 700 }}>محرك المصالحة الآلية (Daemon)</span>
            <span style={{ background: reconciliation.isDaemonRunning !== false ? '#dcfce7' : '#fee2e2', color: reconciliation.isDaemonRunning !== false ? '#166534' : '#991b1b', padding: '2px 8px', borderRadius: '8px', fontSize: '11px', fontWeight: 800 }}>
              {reconciliation.isDaemonRunning !== false ? 'يعمل دورياً' : 'متوقف'}
            </span>
          </div>
          <div style={{ fontSize: '20px', fontWeight: 900, color: '#0f172a', marginTop: '10px' }}>
            {reconcileLogs[0]?.created_at
              ? `آخر فحص: ${new Date(reconcileLogs[0].created_at).toLocaleTimeString('ar-EG')}`
              : 'لم يتم تسجيل فحوصات بعد'}
          </div>
          <p style={{ margin: '4px 0 0 0', fontSize: '12px', color: '#475569', fontWeight: 600 }}>
            إجمالي التشغيلات المسجلة: {reconcileLogs.length}
          </p>
        </div>
      </div>

      {/* ── Performance & System Telemetry Grid ── */}
      <div style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))',
        gap: '20px'
      }}>
        {/* Latency & API Profiling */}
        <div style={{ background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '16px', padding: '20px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '16px' }}>
            <Zap size={18} color="#f59e0b" />
            <h3 style={{ margin: 0, fontSize: '16px', fontWeight: 800, color: '#0f172a' }}>سرعة استجابة الـ API و زمن المعالجة</h3>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '12px', textAlign: 'center' }}>
            <div style={{ background: '#f8fafc', padding: '12px', borderRadius: '10px' }}>
              <div style={{ fontSize: '11px', color: '#64748b' }}>الوسيط (P50)</div>
              <div style={{ fontSize: '18px', fontWeight: 900, color: '#0f172a', marginTop: '4px' }}>{perf.p50_ms || 0} ms</div>
            </div>
            <div style={{ background: '#f8fafc', padding: '12px', borderRadius: '10px' }}>
              <div style={{ fontSize: '11px', color: '#64748b' }}>الشريحة 95% (P95)</div>
              <div style={{ fontSize: '18px', fontWeight: 900, color: '#0284c7', marginTop: '4px' }}>{perf.p95_ms || 0} ms</div>
            </div>
            <div style={{ background: '#f8fafc', padding: '12px', borderRadius: '10px' }}>
              <div style={{ fontSize: '11px', color: '#64748b' }}>الذروة (P99)</div>
              <div style={{ fontSize: '18px', fontWeight: 900, color: (perf.p99_ms > 500) ? '#e11d48' : '#059669', marginTop: '4px' }}>
                {perf.p99_ms || 0} ms
              </div>
            </div>
          </div>
          <div style={{ marginTop: '16px', fontSize: '12px', color: '#64748b', display: 'flex', justifyContent: 'space-between' }}>
            <span>إجمالي الطلبات المقاسة: {perf.total_requests || 0}</span>
            <span>الاستعلامات البطيئة المكتشفة: {perf.slow_queries_count || 0}</span>
          </div>
        </div>

        {/* Database & Pool Status */}
        <div style={{ background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '16px', padding: '20px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '16px' }}>
            <Database size={18} color="#0284c7" />
            <h3 style={{ margin: 0, fontSize: '16px', fontWeight: 800, color: '#0f172a' }}>مجمع اتصالات قاعدة البيانات (PostgreSQL Pool)</h3>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '12px', textAlign: 'center' }}>
            <div style={{ background: '#f8fafc', padding: '12px', borderRadius: '10px' }}>
              <div style={{ fontSize: '11px', color: '#64748b' }}>إجمالي القنوات</div>
              <div style={{ fontSize: '18px', fontWeight: 900, color: '#0f172a', marginTop: '4px' }}>{infra.dbPool?.totalCount || 0} / 30</div>
            </div>
            <div style={{ background: '#f8fafc', padding: '12px', borderRadius: '10px' }}>
              <div style={{ fontSize: '11px', color: '#64748b' }}>القنوات الخاملة (Idle)</div>
              <div style={{ fontSize: '18px', fontWeight: 900, color: '#16a34a', marginTop: '4px' }}>{infra.dbPool?.idleCount || 0}</div>
            </div>
            <div style={{ background: '#f8fafc', padding: '12px', borderRadius: '10px' }}>
              <div style={{ fontSize: '11px', color: '#64748b' }}>في الانتظار (Waiting)</div>
              <div style={{ fontSize: '18px', fontWeight: 900, color: (infra.dbPool?.waitingCount > 0) ? '#e11d48' : '#64748b', marginTop: '4px' }}>
                {infra.dbPool?.waitingCount || 0}
              </div>
            </div>
          </div>
          <div style={{ marginTop: '16px', fontSize: '12px', color: '#475569', display: 'flex', justifyContent: 'space-between', fontWeight: 600 }}>
            <span>حالة Redis: {infra.redisConnected ? 'متصل' : 'غير متصل (PostgreSQL مباشر)'}</span>
            <span>الحد الأقصى للمجمع: 30 اتصال</span>
          </div>
        </div>

        {/* VPS & Memory Infrastructure */}
        <div style={{ background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '16px', padding: '20px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '16px' }}>
            <Server size={18} color="#8b5cf6" />
            <h3 style={{ margin: 0, fontSize: '16px', fontWeight: 800, color: '#0f172a' }}>موارد السيرفر وذاكرة محرك Node.js</h3>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '12px', textAlign: 'center' }}>
            <div style={{ background: '#f8fafc', padding: '12px', borderRadius: '10px' }}>
              <div style={{ fontSize: '11px', color: '#64748b' }}>الذاكرة الفعلية RSS</div>
              <div style={{ fontSize: '18px', fontWeight: 900, color: '#0f172a', marginTop: '4px' }}>{infra.memory?.rssMb || 0} MB</div>
            </div>
            <div style={{ background: '#f8fafc', padding: '12px', borderRadius: '10px' }}>
              <div style={{ fontSize: '11px', color: '#64748b' }}>V8 Heap المستخدم</div>
              <div style={{ fontSize: '18px', fontWeight: 900, color: '#7c3aed', marginTop: '4px' }}>{infra.memory?.heapUsedMb || 0} MB</div>
            </div>
            <div style={{ background: '#f8fafc', padding: '12px', borderRadius: '10px' }}>
              <div style={{ fontSize: '11px', color: '#64748b' }}>مدة التشغيل المستمر</div>
              <div style={{ fontSize: '18px', fontWeight: 900, color: '#059669', marginTop: '4px' }}>
                {Math.floor((infra.uptimeSeconds || 0) / 3600)}h {Math.floor(((infra.uptimeSeconds || 0) % 3600) / 60)}m
              </div>
            </div>
          </div>
          <div style={{ marginTop: '16px', fontSize: '12px', color: '#475569', display: 'flex', justifyContent: 'space-between', fontWeight: 600 }}>
            <span>حجم Heap الإجمالي: {infra.memory?.heapTotalMb || 0} MB</span>
            <span>
              نسبة إشغال Heap:{' '}
              {infra.memory?.heapTotalMb
                ? `${Math.round(((infra.memory?.heapUsedMb || 0) / infra.memory.heapTotalMb) * 100)}%`
                : '0%'}
            </span>
          </div>
        </div>
      </div>

      {/* ── Observability 2.0: Impact by Company/Release & Deployment Markers ── */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: '16px' }}>
        <div style={{ background: '#ffffff', border: '1px solid #cbd5e1', borderRadius: '16px', padding: '20px' }}>
          <h3 style={{ margin: '0 0 12px', fontSize: '15px', fontWeight: 800, color: '#0f172a' }}>
            تأثير الأعطال حسب المؤسسة والإصدار
          </h3>
          {impactData.by_company.length === 0 && impactData.by_release.length === 0 ? (
            <div style={{ background: '#f8fafc', padding: '16px', borderRadius: '12px', color: '#475569', fontSize: '12.5px', fontWeight: 600 }}>
              لا توجد أعطال مرتبطة بشركات أو إصدارات في السجل الحالي.
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              {impactData.by_company.slice(0, 5).map((row, idx) => (
                <div key={idx} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '8px 12px', background: '#f8fafc', borderRadius: '10px', border: '1px solid #e2e8f0', fontSize: '12.5px' }}>
                  <span style={{ fontWeight: 800, color: '#0f172a' }}>{row.company_code || 'SYSTEM'}</span>
                  <span style={{ color: '#991b1b', fontWeight: 800 }}>
                    {row.total_errors} خطأ ({row.open_errors} مفتوح)
                  </span>
                </div>
              ))}
              {impactData.by_release.slice(0, 4).map((rel, idx) => (
                <div key={`rel-${idx}`} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '8px 12px', background: '#eff6ff', borderRadius: '10px', border: '1px solid #bfdbfe', fontSize: '12px' }}>
                  <span style={{ fontWeight: 800, color: '#1e3a8a' }}>إصدار: {rel.release_version}</span>
                  <span style={{ color: '#1d4ed8', fontWeight: 800 }}>{rel.total_errors} خطأ</span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div style={{ background: '#ffffff', border: '1px solid #cbd5e1', borderRadius: '16px', padding: '20px' }}>
          <h3 style={{ margin: '0 0 12px', fontSize: '15px', fontWeight: 800, color: '#0f172a' }}>
            سجل علامات النشر (Deployment Markers)
          </h3>
          <form onSubmit={handleRecordDeployment} style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginBottom: '12px' }}>
            <input
              type="text"
              value={deployForm.release_version}
              onChange={(e) => setDeployForm((prev) => ({ ...prev, release_version: e.target.value }))}
              placeholder="الإصدار (مثال: v2.4.1)"
              style={{ flex: '1 1 110px', padding: '8px 10px', borderRadius: '8px', border: '1px solid #cbd5e1', fontSize: '12.5px' }}
            />
            <input
              type="text"
              value={deployForm.notes}
              onChange={(e) => setDeployForm((prev) => ({ ...prev, notes: e.target.value }))}
              placeholder="ملاحظة النشر"
              style={{ flex: '2 1 150px', padding: '8px 10px', borderRadius: '8px', border: '1px solid #cbd5e1', fontSize: '12.5px' }}
            />
            <button
              type="submit"
              disabled={isRecordingDeploy}
              style={{ background: '#1d4ed8', color: '#ffffff', border: 'none', borderRadius: '8px', padding: '8px 14px', fontWeight: 800, fontSize: '12.5px', cursor: 'pointer' }}
            >
              {isRecordingDeploy ? 'حفظ...' : 'تسجيل نشر'}
            </button>
          </form>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', maxHeight: '170px', overflowY: 'auto' }}>
            {impactData.deployments.slice(0, 5).map((dep) => (
              <div key={dep.id} style={{ padding: '7px 10px', background: '#f8fafc', borderRadius: '8px', border: '1px solid #e2e8f0', fontSize: '12px', display: 'flex', justifyContent: 'space-between', gap: '8px' }}>
                <div>
                  <strong style={{ color: '#0f172a' }}>{dep.release_version}</strong>
                  {dep.notes ? <span style={{ color: '#475569', marginRight: '6px' }}>— {dep.notes}</span> : null}
                </div>
                <span style={{ color: '#475569', fontSize: '11px', whiteSpace: 'nowrap' }}>
                  {dep.deployed_at ? new Date(dep.deployed_at).toLocaleDateString('ar-EG') : ''}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* ── Slow Queries Section ── */}
      <div style={{ background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '16px', padding: '24px' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '16px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Clock size={18} color="#e11d48" />
            <h3 style={{ margin: 0, fontSize: '16px', fontWeight: 800, color: '#0f172a' }}>
              سجل الاستعلامات والمسارات التي تجاوزت 500ms
            </h3>
          </div>
          <span style={{ fontSize: '12px', color: '#64748b' }}>
            يتم التقاط الاستعلامات البطيئة آلياً عبر محرك PerformanceProfiler
          </span>
        </div>

        {slowQueries.length === 0 ? (
          <div style={{ textAlign: 'center', padding: '32px', color: '#64748b', background: '#f8fafc', borderRadius: '12px' }}>
            <CheckCircle2 size={32} color="#16a34a" style={{ margin: '0 auto 8px' }} />
            <div style={{ fontWeight: 700, color: '#1e293b' }}>لا توجد استعلامات بطيئة مسجلة!</div>
            <div style={{ fontSize: '12px', color: '#94a3b8', marginTop: '4px' }}>كافة الاستعلامات والمزامنات تتم في أقل من 500ms بنجاح تام</div>
          </div>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px' }}>
              <thead>
                <tr style={{ background: '#f8fafc', borderBottom: '1px solid #e2e8f0', textAlign: 'right' }}>
                  <th style={{ padding: '10px' }}>المسار / العملية</th>
                  <th style={{ padding: '10px' }}>المدة المستغرقة</th>
                  <th style={{ padding: '10px' }}>نص الاستعلام</th>
                  <th style={{ padding: '10px' }}>التوقيت</th>
                </tr>
              </thead>
              <tbody>
                {slowQueries.map((sq, idx) => (
                  <tr key={idx} style={{ borderBottom: '1px solid #f1f5f9' }}>
                    <td style={{ padding: '10px', fontWeight: 600, color: '#0f172a' }}>{sq.caller_route || sq.operation_name || 'Database Query'}</td>
                    <td style={{ padding: '10px', color: '#e11d48', fontWeight: 800 }}>{sq.duration_ms} ms</td>
                    <td style={{ padding: '10px', fontFamily: 'monospace', fontSize: '11px', color: '#475569', maxWidth: '300px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {sq.query_text}
                    </td>
                    <td style={{ padding: '10px', color: '#94a3b8', fontSize: '12px' }}>
                      {new Date(sq.created_at).toLocaleString('ar-EG')}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* ── Data Reconciliation Audit Log ── */}
      <div style={{ background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '16px', padding: '24px' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '16px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <RotateCcw size={18} color="#059669" />
            <h3 style={{ margin: 0, fontSize: '16px', fontWeight: 800, color: '#0f172a' }}>
              سجل عمليات مصالحة وترميم البيانات السحابية (Reconciliation Log)
            </h3>
          </div>
          <span style={{ fontSize: '12px', color: '#64748b' }}>
            يوثق نتائج تسوية الورديات العالقة وتكرار البصمات ومطابقة الطلبات
          </span>
        </div>

        {reconcileLogs.length === 0 ? (
          <div style={{ textAlign: 'center', padding: '32px', color: '#64748b', background: '#f8fafc', borderRadius: '12px' }}>
            <CheckCircle2 size={32} color="#059669" style={{ margin: '0 auto 8px' }} />
            <div style={{ fontWeight: 700, color: '#1e293b' }}>لم يتم تسجيل أي عمليات مصالحة بعد</div>
            <div style={{ fontSize: '12px', color: '#94a3b8', marginTop: '4px' }}>يمكنك تشغيل أول فحص يدوي بالنقر على الزر بالأعلى</div>
          </div>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px' }}>
              <thead>
                <tr style={{ background: '#f8fafc', borderBottom: '1px solid #e2e8f0', textAlign: 'right' }}>
                  <th style={{ padding: '10px' }}>نوع التشغيل</th>
                  <th style={{ padding: '10px' }}>الحالة</th>
                  <th style={{ padding: '10px' }}>تعارضات معالجة</th>
                  <th style={{ padding: '10px' }}>ورديات عالقة أغلقت</th>
                  <th style={{ padding: '10px' }}>بصمات مكررة حُذفت</th>
                  <th style={{ padding: '10px' }}>المدة</th>
                  <th style={{ padding: '10px' }}>التاريخ</th>
                </tr>
              </thead>
              <tbody>
                {reconcileLogs.map((log, idx) => (
                  <tr key={idx} style={{ borderBottom: '1px solid #f1f5f9' }}>
                    <td style={{ padding: '10px', fontWeight: 700, color: '#0f172a' }}>
                      {log.run_type === 'MANUAL_PORTAL' ? 'تشغيل يدوي (المطور)' : (log.run_type === 'SCHEDULED' ? 'آلي (كل ساعتين)' : log.run_type)}
                    </td>
                    <td style={{ padding: '10px' }}>
                      <span style={{
                        background: log.status === 'SUCCESS' ? '#dcfce7' : '#fee2e2',
                        color: log.status === 'SUCCESS' ? '#15803d' : '#b91c1c',
                        padding: '2px 8px',
                        borderRadius: '6px',
                        fontSize: '11px',
                        fontWeight: 800
                      }}>
                        {log.status === 'SUCCESS' ? 'ناجح' : log.status}
                      </span>
                    </td>
                    <td style={{ padding: '10px', fontWeight: 700, color: '#0284c7' }}>{log.discrepancies_repaired || 0}</td>
                    <td style={{ padding: '10px', fontWeight: 700, color: '#f59e0b' }}>{log.stuck_shifts_closed || 0}</td>
                    <td style={{ padding: '10px', fontWeight: 700, color: '#8b5cf6' }}>{log.orphaned_punches_fixed || 0}</td>
                    <td style={{ padding: '10px', color: '#64748b' }}>{log.duration_ms || 0} ms</td>
                    <td style={{ padding: '10px', color: '#94a3b8', fontSize: '12px' }}>
                      {new Date(log.created_at).toLocaleString('ar-EG')}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
