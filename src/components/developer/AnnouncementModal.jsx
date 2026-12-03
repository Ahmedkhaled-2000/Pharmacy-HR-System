import React, { useState, useEffect, useCallback } from 'react';
import { Megaphone, Send, Trash2, X, AlertTriangle, Bell, RefreshCw } from 'lucide-react';
import { developerApi } from '../../services/developerApi';

/**
 * AnnouncementModal
 * نافذة إرسال وإدارة التعميمات والإشعارات السحابية المباشرة للإدارات العليا داخل الشركات
 */
export default function AnnouncementModal({
  isOpen,
  onClose,
  companies = [],
  showToast
}) {
  const [announcements, setAnnouncements] = useState([]);
  const [loadingList, setLoadingList] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [form, setForm] = useState({
    title: '',
    content: '',
    target_company_id: 'all',
    priority: 'normal'
  });

  const loadAnnouncements = useCallback(async () => {
    setLoadingList(true);
    try {
      const data = await developerApi.getAnnouncements();
      if (data?.success && Array.isArray(data.announcements)) {
        setAnnouncements(data.announcements);
      }
    } catch { } finally {
      setLoadingList(false);
    }
  }, []);

  useEffect(() => {
    if (isOpen) {
      loadAnnouncements();
    }
  }, [isOpen, loadAnnouncements]);

  if (!isOpen) return null;

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!form.title.trim() || !form.content.trim()) {
      showToast?.('⚠️ يرجى إدخال عنوان ومحتوى التعميم أولاً');
      return;
    }
    setSubmitting(true);
    try {
      const data = await developerApi.createAnnouncement({
        title: form.title.trim(),
        content: form.content.trim(),
        target_company_id: form.target_company_id || 'all',
        priority: form.priority || 'normal'
      });
      if (data?.success) {
        showToast?.('📢 تم بث التعميم السحابي بنجاح إلى الشركات المستهدفة');
        setForm({ title: '', content: '', target_company_id: 'all', priority: 'normal' });
        loadAnnouncements();
      } else {
        showToast?.(`⚠️ ${data?.error || 'تعذر نشر التعميم'}`);
      }
    } catch {
      showToast?.('⚠️ حدث خطأ أثناء إرسال التعميم');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async (id) => {
    try {
      const data = await developerApi.deleteAnnouncement(id);
      if (data?.success) {
        showToast?.('تم حذف التعميم بنجاح');
        setAnnouncements((prev) => prev.filter((item) => item.id !== id));
      } else {
        showToast?.(`⚠️ ${data?.error || 'تعذر حذف التعميم'}`);
      }
    } catch {
      showToast?.('⚠️ تعذر حذف التعميم');
    }
  };

  return (
    <div className="dev-modal-overlay" role="dialog" aria-modal="true" aria-labelledby="announcement-modal-title">
      <div className="dev-modal-surface" style={{ maxWidth: '720px' }}>
        <div className="dev-modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <div style={{ width: '36px', height: '36px', borderRadius: '10px', background: '#eff6ff', border: '1px solid #bfdbfe', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#1d4ed8' }}>
              <Megaphone size={18} />
            </div>
            <div>
              <h3 id="announcement-modal-title" style={{ margin: 0, fontSize: '16px', fontWeight: 900, color: '#0f172a' }}>
                بث التعميمات والإشعارات السحابية المباشرة
              </h3>
              <p style={{ margin: 0, fontSize: '12px', color: '#475569' }}>
                تظهر التعميمات فورياً داخل لوحات الإدارة العليا للشركات المحددة أو لجميع المشتركين
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="إغلاق نافذة التعميمات"
            style={{ background: '#ffffff', border: '1px solid #cbd5e1', borderRadius: '8px', padding: '6px', cursor: 'pointer', color: '#334155', display: 'flex' }}
          >
            <X size={18} />
          </button>
        </div>

        <div className="dev-modal-body" style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
          <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '12px', background: '#f8fafc', padding: '16px', borderRadius: '14px', border: '1px solid #e2e8f0' }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: '10px' }}>
              <div>
                <label style={{ display: 'block', fontSize: '12px', fontWeight: 800, color: '#334155', marginBottom: '5px' }}>
                  عنوان التعميم
                </label>
                <input
                  type="text"
                  className="dev-input-light"
                  value={form.title}
                  onChange={(e) => setForm((p) => ({ ...p, title: e.target.value }))}
                  placeholder="مثال: تحديث أمني وميزات جديدة"
                />
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '12px', fontWeight: 800, color: '#334155', marginBottom: '5px' }}>
                  الجمهور المستهدف
                </label>
                <select
                  className="dev-select-light"
                  value={form.target_company_id}
                  onChange={(e) => setForm((p) => ({ ...p, target_company_id: e.target.value }))}
                >
                  <option value="all">جميع المؤسسات المشتركة (All Tenants)</option>
                  {companies.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.company_name || c.name} ({c.company_code})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '12px', fontWeight: 800, color: '#334155', marginBottom: '5px' }}>
                  الأولوية
                </label>
                <select
                  className="dev-select-light"
                  value={form.priority}
                  onChange={(e) => setForm((p) => ({ ...p, priority: e.target.value }))}
                >
                  <option value="normal">اعتيادي (معلوماتي)</option>
                  <option value="urgent">عاجل / تنبيه حرج</option>
                </select>
              </div>
            </div>

            <div>
              <label style={{ display: 'block', fontSize: '12px', fontWeight: 800, color: '#334155', marginBottom: '5px' }}>
                نص التعميم والتوجيهات
              </label>
              <textarea
                rows={3}
                className="dev-input-light"
                value={form.content}
                onChange={(e) => setForm((p) => ({ ...p, content: e.target.value }))}
                placeholder="اكتب نص الإشعار الذي سيظهر لحظياً على شاشات الإدارة العليا..."
              />
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
              <button type="submit" disabled={submitting} className="dev-btn-cyber">
                <Send size={15} />
                <span>{submitting ? 'جاري البث...' : 'بث التعميم الآن'}</span>
              </button>
            </div>
          </form>

          <div>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '10px' }}>
              <h4 style={{ margin: 0, fontSize: '14px', fontWeight: 900, color: '#0f172a' }}>
                التعميمات النشطة المرسلة ({announcements.length})
              </h4>
              <button type="button" onClick={loadAnnouncements} className="dev-btn-secondary" style={{ padding: '5px 10px', fontSize: '12px' }}>
                <RefreshCw size={13} className={loadingList ? 'spin' : ''} />
                <span>تحديث</span>
              </button>
            </div>

            {announcements.length === 0 ? (
              <div style={{ textAlign: 'center', padding: '22px', background: '#f8fafc', borderRadius: '12px', border: '1px solid #e2e8f0', color: '#475569', fontSize: '13px', fontWeight: 600 }}>
                لا توجد تعميمات نشطة منشورة حالياً.
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                {announcements.map((ann) => (
                  <div
                    key={ann.id}
                    style={{
                      display: 'flex',
                      alignItems: 'flex-start',
                      justifyContent: 'space-between',
                      gap: '12px',
                      padding: '12px 14px',
                      borderRadius: '12px',
                      background: ann.priority === 'urgent' ? '#fef2f2' : '#ffffff',
                      border: `1px solid ${ann.priority === 'urgent' ? '#fecaca' : '#cbd5e1'}`
                    }}
                  >
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                        {ann.priority === 'urgent' ? <AlertTriangle size={15} color="#b91c1c" /> : <Bell size={15} color="#1d4ed8" />}
                        <strong style={{ fontSize: '13.5px', color: '#0f172a' }}>{ann.title}</strong>
                        <span style={{ fontSize: '11px', fontWeight: 800, padding: '2px 8px', borderRadius: '999px', background: '#f1f5f9', color: '#334155', border: '1px solid #cbd5e1' }}>
                          {ann.target_company_id === 'all' ? 'كل الشركات' : ann.target_company_id}
                        </span>
                      </div>
                      <p style={{ margin: '6px 0 4px', fontSize: '12.5px', color: '#334155', lineHeight: 1.55 }}>{ann.content}</p>
                      <div style={{ fontSize: '11px', color: '#475569' }}>
                        {ann.created_at ? new Date(ann.created_at).toLocaleString('ar-EG') : ''}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleDelete(ann.id)}
                      aria-label="حذف التعميم"
                      style={{
                        background: '#ffffff',
                        border: '1px solid #fecaca',
                        color: '#b91c1c',
                        borderRadius: '8px',
                        padding: '6px 9px',
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        flexShrink: 0
                      }}
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
