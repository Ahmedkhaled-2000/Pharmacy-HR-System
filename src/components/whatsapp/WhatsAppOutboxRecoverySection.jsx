import React, { useState, useEffect, useCallback } from 'react';
import { RefreshCw, Send, Trash2, AlertTriangle, CheckCircle2, Clock, ShieldAlert, Cpu } from 'lucide-react';
import { getSocket } from '../../utils/socketClient';

const REQUEST_STATUS_AR = {
  PENDING: 'معلق بانتظار القرار',
  PENDING_ADMIN: 'معلق لدى الإدارة',
  PENDING_BRANCH: 'معلق لدى مدير الفرع',
  APPROVED: 'تمت الموافقة مسبقاً',
  REJECTED: 'مرفوض مسبقاً',
  CANCELLED: 'ملغى'
};

export default function WhatsAppOutboxRecoverySection({ branches = [], showToast, onOpenPairingTab }) {
  const [loading, setLoading] = useState(true);
  const [draining, setDraining] = useState(false);
  const [dismissing, setDismissing] = useState(false);
  const [retryingId, setRetryingId] = useState(null);
  const [resendingDate, setResendingDate] = useState('');
  const [inventory, setInventory] = useState(null);
  const [pdfEngine, setPdfEngine] = useState(null);

  const getAuthHeaders = () => ({
    'Content-Type': 'application/json',
    'Authorization': `Bearer ${localStorage.getItem('app_auth_token') || ''}`,
    'X-App-Role': localStorage.getItem('app_auth_role') || 'owner'
  });

  const getBranchLabel = useCallback((branchId) => {
    if (!branchId || branchId === 'none') return 'غير محدد';
    const cleanId = String(branchId).replace(/^branch_+/i, '');
    const found = branches.find((b) =>
      b && (String(b.id) === String(branchId) || String(b.id).replace(/^branch_+/i, '') === cleanId)
    );
    return found?.name || branchId;
  }, [branches]);

  const fetchInventory = useCallback(async () => {
    setLoading(true);
    try {
      const [invRes, monRes] = await Promise.all([
        fetch('/api/whatsapp/outbox/inventory', { headers: getAuthHeaders() }),
        fetch('/api/whatsapp/sessions/monitor', { headers: getAuthHeaders() })
      ]);
      if (invRes.ok) {
        const data = await invRes.json();
        if (data.success) setInventory(data);
      }
      if (monRes.ok) {
        const mon = await monRes.json();
        if (mon.success && mon.pdfEngine) setPdfEngine(mon.pdfEngine);
      }
    } catch (err) {
      console.warn('Outbox inventory fetch error:', err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchInventory();
    const socket = getSocket();
    if (!socket) return;
    const onRefresh = () => { fetchInventory(); };
    socket.on('wa:outbox_updated', onRefresh);
    socket.on('wa:session_health', onRefresh);
    return () => {
      socket.off('wa:outbox_updated', onRefresh);
      socket.off('wa:session_health', onRefresh);
    };
  }, [fetchInventory]);

  const handleDrainAll = async () => {
    setDraining(true);
    try {
      const resp = await fetch('/api/whatsapp/outbox/drain', {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({ includePendingRequests: true })
      });
      const data = await resp.json().catch(() => ({}));
      if (resp.ok && data.success) {
        const sentOutbox = data.outbox?.sent || 0;
        const expiredOutbox = data.outbox?.expired || 0;
        const retriedReqs = data.requestsRetried || 0;
        showToast?.(`✅ تم تفريغ الطابور: أُرسلت ${sentOutbox} رسالة من الصندوق + ${retriedReqs} طلب معلق (وتم استبعاد ${expiredOutbox} منتهية).`);
        await fetchInventory();
      } else {
        showToast?.(`⚠️ تعذر التفريغ: ${data.error || 'تأكد من اقتران جلسة الواتساب أولاً'}`);
      }
    } catch {
      showToast?.('❌ خطأ في الاتصال بالخادم.');
    } finally {
      setDraining(false);
    }
  };

  const handleDismissStale = async () => {
    setDismissing(true);
    try {
      const resp = await fetch('/api/whatsapp/outbox/dismiss-stale', {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({})
      });
      const data = await resp.json().catch(() => ({}));
      if (resp.ok && data.success) {
        showToast?.(`🧹 تم أرشفة ${data.closedRequestsDismissed || 0} سجل طلبات محسومة و${data.oldOutboxDismissed || 0} رسائل قديمة.`);
        await fetchInventory();
      } else {
        showToast?.(`❌ فشل الأرشفة: ${data.error || 'خطأ غير متوقع'}`);
      }
    } finally {
      setDismissing(false);
    }
  };

  const handleRetryItem = async (id) => {
    setRetryingId(id);
    try {
      const resp = await fetch(`/api/whatsapp/outbox/retry/${id}`, {
        method: 'POST',
        headers: getAuthHeaders()
      });
      const data = await resp.json().catch(() => ({}));
      if (resp.ok && data.success) {
        showToast?.(`🔄 تمت محاولة إعادة الإرسال (${data.drainRes?.sent ? 'تم التسليم بنجاح' : 'ما زال بانتظار اتصال الجلسة'}).`);
        await fetchInventory();
      }
    } finally {
      setRetryingId(null);
    }
  };

  const handleResendDailySummary = async (reportDate) => {
    setResendingDate(reportDate);
    try {
      const resp = await fetch('/api/whatsapp/daily-summary/send', {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({ date: reportDate, attachPdf: true })
      });
      const data = await resp.json().catch(() => ({}));
      if (resp.ok && data.success) {
        showToast?.(`✅ تم إعادة إرسال الملخص التنفيذي ليوم ${reportDate} بنجاح!`);
        await fetchInventory();
      } else {
        showToast?.(`⚠️ تعذر إعادة الإرسال ليوم ${reportDate}: ${data.error || 'تأكد من اتصال hr_main'}`);
      }
    } finally {
      setResendingDate('');
    }
  };

  const outboxPending = inventory?.outboxQueue?.pendingItems || [];
  const reqFailedItems = inventory?.requestDispatches?.failedItems || [];
  const stillPendingReqs = reqFailedItems.filter((r) => {
    const st = String(r.current_req_status || '').toUpperCase();
    return st === 'PENDING' || st === 'PENDING_ADMIN' || st === 'PENDING_BRANCH' || st === '';
  });
  const procByBranch = inventory?.procurementDispatches?.byBranch || [];
  const procRecentFailed = inventory?.procurementDispatches?.recentFailed || [];
  const dailySummaryFailed = inventory?.dailySummaryFailed || [];
  const sessions = inventory?.sessions || [];

  const totalProcUnsent = procByBranch.reduce((acc, r) => acc + (Number(r.unsent_count) || 0), 0);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '18px' }}>
      {/* ── رأس القسم وأزرار الإجراءات الفورية ── */}
      <div style={{
        background: 'var(--surface)',
        border: '1.5px solid var(--border)',
        borderRadius: '16px',
        padding: '18px 20px',
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: '12px'
      }}>
        <div>
          <h3 style={{ margin: '0 0 4px 0', fontSize: '17px', fontWeight: 800, display: 'flex', alignItems: 'center', gap: '8px' }}>
            <ShieldAlert style={{ width: '20px', height: '20px', color: '#dc2626' }} />
            <span>صندوق حصر الرسائل غير المرسلة وحارس الجلسات (Outbox & Recovery)</span>
          </h3>
          <p style={{ margin: 0, fontSize: '12.5px', color: 'var(--muted)' }}>
            حصر لحظي لكل الرسائل التي تعذر إرسالها بسبب فك الاقتران، مع إعادة تفريغ تلقائي وفوري عند عودة اتصال الهاتف.
          </p>
        </div>

        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          <button
            type="button"
            className="btn"
            disabled={loading}
            onClick={fetchInventory}
            style={{ padding: '8px 14px', borderRadius: '10px', border: '1px solid var(--border)', background: 'var(--surface-muted)', fontWeight: 700, fontSize: '12.5px', display: 'inline-flex', alignItems: 'center', gap: '6px', cursor: 'pointer' }}
          >
            <RefreshCw style={{ width: '14px', height: '14px' }} className={loading ? 'animate-spin' : ''} />
            <span>تحديث الحصر</span>
          </button>

          <button
            type="button"
            className="btn"
            disabled={dismissing}
            onClick={handleDismissStale}
            style={{ padding: '8px 14px', borderRadius: '10px', border: '1px solid #cbd5e1', background: '#f8fafc', color: '#334155', fontWeight: 700, fontSize: '12.5px', display: 'inline-flex', alignItems: 'center', gap: '6px', cursor: dismissing ? 'wait' : 'pointer' }}
          >
            <Trash2 style={{ width: '14px', height: '14px' }} />
            <span>{dismissing ? 'جاري الأرشفة...' : 'أرشفة الطلبات المحسومة'}</span>
          </button>

          <button
            type="button"
            className="btn"
            disabled={draining}
            onClick={handleDrainAll}
            style={{ padding: '8px 16px', borderRadius: '10px', border: 'none', background: 'linear-gradient(135deg, #059669, #10b981)', color: '#fff', fontWeight: 800, fontSize: '12.5px', display: 'inline-flex', alignItems: 'center', gap: '6px', cursor: draining ? 'wait' : 'pointer', boxShadow: '0 4px 12px rgba(16, 185, 129, 0.3)' }}
          >
            <Send style={{ width: '14px', height: '14px' }} />
            <span>{draining ? 'جاري التفريغ...' : 'إعادة إرسال المعلقة الآن'}</span>
          </button>
        </div>
      </div>

      {/* ── مؤشرات الحصر + محرك PDF الدافئ ── */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: '12px' }}>
        <div style={{ background: '#fff7ed', border: '1.5px solid #fdba74', borderRadius: '14px', padding: '14px 16px' }}>
          <div style={{ fontSize: '12px', color: '#9a3412', fontWeight: 700 }}>صندوق الطوارئ الموحد (Outbox)</div>
          <div style={{ fontSize: '24px', fontWeight: 900, color: '#c2410c', marginTop: '4px' }}>{outboxPending.length}</div>
          <div style={{ fontSize: '11.5px', color: '#7c2d12' }}>رسائل بانتظار التفريغ التلقائي</div>
        </div>

        <div style={{ background: stillPendingReqs.length > 0 ? '#fef2f2' : '#f0fdf4', border: `1.5px solid ${stillPendingReqs.length > 0 ? '#fca5a5' : '#86efac'}`, borderRadius: '14px', padding: '14px 16px' }}>
          <div style={{ fontSize: '12px', color: stillPendingReqs.length > 0 ? '#991b1b' : '#166534', fontWeight: 700 }}>طلبات HR معلقة لم تُرسل</div>
          <div style={{ fontSize: '24px', fontWeight: 900, color: stillPendingReqs.length > 0 ? '#dc2626' : '#15803d', marginTop: '4px' }}>
            {stillPendingReqs.length} <span style={{ fontSize: '12px', fontWeight: 700 }}>/ {reqFailedItems.length} إجمالي</span>
          </div>
          <div style={{ fontSize: '11.5px', color: '#64748b' }}>الباقي تم البت فيه باللوحة</div>
        </div>

        <div style={{ background: totalProcUnsent > 0 ? '#fefce8' : '#f0fdf4', border: `1.5px solid ${totalProcUnsent > 0 ? '#fde047' : '#86efac'}`, borderRadius: '14px', padding: '14px 16px' }}>
          <div style={{ fontSize: '12px', color: '#854d0e', fontWeight: 700 }}>إشعارات نواقص المشتريات</div>
          <div style={{ fontSize: '24px', fontWeight: 900, color: '#a16207', marginTop: '4px' }}>{totalProcUnsent}</div>
          <div style={{ fontSize: '11.5px', color: '#713f12' }}>رسالة فورية لم تستلم معرف WhatsApp</div>
        </div>

        <div style={{ background: '#eff6ff', border: '1.5px solid #93c5fd', borderRadius: '14px', padding: '14px 16px' }}>
          <div style={{ fontSize: '12px', color: '#1e40af', fontWeight: 700, display: 'flex', alignItems: 'center', gap: '5px' }}>
            <Cpu style={{ width: '13px', height: '13px' }} />
            <span>سرعة محرك PDF الدافئ</span>
          </div>
          <div style={{ fontSize: '22px', fontWeight: 900, color: '#1d4ed8', marginTop: '4px' }}>
            {pdfEngine?.avgRenderMs ? `${pdfEngine.avgRenderMs} ms` : 'Warm Pool'}
          </div>
          <div style={{ fontSize: '11.5px', color: '#1e3a8a' }}>
            وضع: {pdfEngine?.mode || 'cdp-warm'} · منجز: {pdfEngine?.cdpRenders || 0}
          </div>
        </div>
      </div>

      {/* ── مراقبة استقرار جلسات الواتساب (Session Down Guardian) ── */}
      {sessions.length > 0 && (
        <div style={{ background: 'var(--surface)', border: '1.5px solid var(--border)', borderRadius: '16px', padding: '16px 18px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
            <h4 style={{ margin: 0, fontSize: '15px', fontWeight: 800 }}>🛰️ حالة جلسات الواتساب المراقبة ({sessions.length})</h4>
            {onOpenPairingTab && (
              <button
                type="button"
                onClick={onOpenPairingTab}
                style={{ fontSize: '12px', fontWeight: 700, color: '#059669', background: '#ecfdf5', border: '1px solid #a7f3d0', padding: '4px 10px', borderRadius: '8px', cursor: 'pointer' }}
              >
                🔗 إدارة الاقتران
              </button>
            )}
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '10px' }}>
            {sessions.map((s) => {
              const isUp = s.status === 'CONNECTED';
              return (
                <div key={s.sessionId} style={{
                  padding: '10px 12px',
                  borderRadius: '10px',
                  border: `1.5px solid ${isUp ? '#86efac' : '#fca5a5'}`,
                  background: isUp ? '#f0fdf4' : '#fef2f2'
                }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontWeight: 800, fontSize: '13px' }}>
                    <span>{s.sessionId.startsWith('branch_') ? getBranchLabel(s.sessionId) : s.sessionId}</span>
                    <span style={{ fontSize: '11px', color: isUp ? '#15803d' : '#dc2626' }}>
                      {isUp ? '🟢 متصل' : `🔴 ${s.status}`}
                    </span>
                  </div>
                  <div style={{ fontSize: '11.5px', color: '#475569', marginTop: '4px' }}>
                    {s.phone ? `📞 +${s.phone}` : 'غير مقترن بهاتف'}
                    {!isUp && s.downMinutes > 0 ? ` · متوقف منذ ${s.downMinutes} د` : ''}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* ── 1. طلبات الموظفين الفاشلة ── */}
      {reqFailedItems.length > 0 && (
        <div style={{ background: 'var(--surface)', border: '1.5px solid var(--border)', borderRadius: '16px', padding: '16px 18px' }}>
          <h4 style={{ margin: '0 0 10px 0', fontSize: '15px', fontWeight: 800 }}>
            📩 إشعارات طلبات الموظفين التي لم تُرسل ({reqFailedItems.length} طلباً — {stillPendingReqs.length} ما زالت معلقة)
          </h4>
          <div className="table-responsive" style={{ maxHeight: '300px', overflowY: 'auto' }}>
            <table className="bylaws-table">
              <thead>
                <tr>
                  <th>الموظف</th>
                  <th>الفرع</th>
                  <th>النوع</th>
                  <th>التاريخ</th>
                  <th>حالة الطلب الحالية</th>
                  <th>السبب</th>
                </tr>
              </thead>
              <tbody>
                {reqFailedItems.map((r) => {
                  const st = String(r.current_req_status || '').toUpperCase();
                  const isPending = st === 'PENDING' || st === 'PENDING_ADMIN' || st === 'PENDING_BRANCH' || st === '';
                  return (
                    <tr key={r.request_id} style={{ background: isPending ? '#fef2f2' : 'transparent' }}>
                      <td style={{ fontWeight: 800 }}>{r.emp_name || '—'}</td>
                      <td>{r.branch_name || '—'}</td>
                      <td>{r.request_type}</td>
                      <td>{r.req_date || String(r.failed_at || '').slice(0, 10)}</td>
                      <td>
                        <span className={`badge ${isPending ? 'badge-danger' : 'badge-success'}`}>
                          {REQUEST_STATUS_AR[st] || r.current_req_status}
                        </span>
                      </td>
                      <td style={{ fontSize: '11.5px', color: '#64748b' }}>{r.error_message || 'غير متصل'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ── 2. إشعارات نواقص المشتريات غير المرسلة حسب الفرع ── */}
      {procByBranch.length > 0 && (
        <div style={{ background: 'var(--surface)', border: '1.5px solid var(--border)', borderRadius: '16px', padding: '16px 18px' }}>
          <h4 style={{ margin: '0 0 10px 0', fontSize: '15px', fontWeight: 800 }}>
            💊 طلبات نواقص المشتريات الفورية بدون تأكيد إرسال ({totalProcUnsent} رسالة)
          </h4>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px', marginBottom: '12px' }}>
            {procByBranch.map((b) => (
              <div key={b.branch_id} style={{ padding: '10px 14px', borderRadius: '10px', background: '#fffbeb', border: '1px solid #fcd34d', fontSize: '12.5px' }}>
                <strong>{getBranchLabel(b.branch_id)}</strong>: {b.unsent_count} رسالة ({b.unique_orders} طلب)
              </div>
            ))}
          </div>
          {procRecentFailed.length > 0 && (
            <div className="table-responsive" style={{ maxHeight: '240px', overflowY: 'auto' }}>
              <table className="bylaws-table">
                <thead>
                  <tr>
                    <th>الفرع</th>
                    <th>الكود</th>
                    <th>رقم المستلم</th>
                    <th>الأصناف</th>
                    <th>التوقيت</th>
                  </tr>
                </thead>
                <tbody>
                  {procRecentFailed.map((p) => (
                    <tr key={p.id}>
                      <td style={{ fontWeight: 700 }}>{getBranchLabel(p.branch_id)}</td>
                      <td style={{ fontFamily: 'monospace' }}>{p.batch_code}</td>
                      <td style={{ direction: 'ltr', textAlign: 'right' }}>{p.recipient_phone}</td>
                      <td>{p.items_count}</td>
                      <td style={{ fontSize: '11.5px' }}>{new Date(p.created_at).toLocaleString('ar-EG')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* ── 3. تقارير الملخص اليومي الفاشلة ── */}
      {dailySummaryFailed.length > 0 && (
        <div style={{ background: 'var(--surface)', border: '1.5px solid var(--border)', borderRadius: '16px', padding: '16px 18px' }}>
          <h4 style={{ margin: '0 0 10px 0', fontSize: '15px', fontWeight: 800 }}>
            📊 تقارير الملخص التنفيذي اليومي المتعثرة ({dailySummaryFailed.length})
          </h4>
          <div className="table-responsive">
            <table className="bylaws-table">
              <thead>
                <tr>
                  <th>تاريخ التقرير</th>
                  <th>تاريخ الجدولة</th>
                  <th>الحالة</th>
                  <th>إجراء</th>
                </tr>
              </thead>
              <tbody>
                {dailySummaryFailed.map((d) => (
                  <tr key={d.id}>
                    <td style={{ fontWeight: 800 }}>{d.report_date}</td>
                    <td>{d.dispatch_date}</td>
                    <td><span className="badge badge-danger">{d.status}</span></td>
                    <td>
                      <button
                        type="button"
                        disabled={resendingDate === d.report_date}
                        onClick={() => handleResendDailySummary(d.report_date)}
                        style={{ padding: '4px 10px', borderRadius: '8px', border: '1px solid #10b981', background: '#ecfdf5', color: '#065f46', fontWeight: 700, fontSize: '11.5px', cursor: 'pointer' }}
                      >
                        {resendingDate === d.report_date ? 'جاري الإرسال...' : '🔄 إعادة إرسال التقرير'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ── 4. رسائل الطابور الموحد المباشر (whatsapp_outbox_queue) ── */}
      <div style={{ background: 'var(--surface)', border: '1.5px solid var(--border)', borderRadius: '16px', padding: '16px 18px' }}>
        <h4 style={{ margin: '0 0 10px 0', fontSize: '15px', fontWeight: 800 }}>
          📬 طابور الإرسال التلقائي الموحد ({outboxPending.length})
        </h4>
        {outboxPending.length === 0 ? (
          <div style={{ padding: '16px', textAlign: 'center', color: '#15803d', background: '#f0fdf4', borderRadius: '10px', fontSize: '13px', fontWeight: 700 }}>
            <CheckCircle2 style={{ width: '16px', height: '16px', display: 'inline', marginLeft: '6px' }} />
            لا توجد رسائل متأخرة في الطابور الموحد حالياً.
          </div>
        ) : (
          <div className="table-responsive" style={{ maxHeight: '280px', overflowY: 'auto' }}>
            <table className="bylaws-table">
              <thead>
                <tr>
                  <th>القسم</th>
                  <th>الجلسة</th>
                  <th>المستلم</th>
                  <th>مقتطف الرسالة</th>
                  <th>الحالة</th>
                  <th>إجراء</th>
                </tr>
              </thead>
              <tbody>
                {outboxPending.map((item) => (
                  <tr key={item.id}>
                    <td style={{ fontWeight: 700 }}>{item.source_module}</td>
                    <td style={{ fontFamily: 'monospace' }}>{item.session_id}</td>
                    <td>{item.recipient_name ? `${item.recipient_name} (${item.recipient_phone})` : item.recipient_phone}</td>
                    <td style={{ fontSize: '11.5px', maxWidth: '260px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{item.message_preview || '📎 مرفق'}</td>
                    <td>
                      <span className="badge badge-danger">{item.status}</span>
                      {item.last_error && <div style={{ fontSize: '10.5px', color: '#64748b' }}>{item.last_error}</div>}
                    </td>
                    <td>
                      <button
                        type="button"
                        disabled={retryingId === item.id}
                        onClick={() => handleRetryItem(item.id)}
                        style={{ padding: '4px 10px', borderRadius: '8px', border: '1px solid #2563eb', background: '#eff6ff', color: '#1d4ed8', fontWeight: 700, fontSize: '11.5px', cursor: 'pointer' }}
                      >
                        {retryingId === item.id ? '...' : 'إعادة إرسال'}
                      </button>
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
