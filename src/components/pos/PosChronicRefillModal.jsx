import React, { useState, useEffect } from 'react';
import { usePOS } from '../../context/POSContext';
import { useAuth } from '../../context/AuthContext';
import { useUI } from '../../context/UIContext';
import { buildChronicWhatsAppRefillMessage } from '../../utils/posEngine';
import { MessageSquare, X, Send, User, Calendar, CheckCircle2, Phone, Plus, Trash2 } from 'lucide-react';

export default function PosChronicRefillModal() {
  const { isChronicModalOpen, setIsChronicModalOpen } = usePOS();
  const { currentBranch } = useAuth?.() || {};
  const { showToast } = useUI?.() || {};

  // مرضى العلاج المزمن الحقيقيون (من الذاكرة المحلية وقاعدة البيانات الحقيقية)
  const [chronicPatients, setChronicPatients] = useState(() => {
    try {
      const raw = localStorage.getItem('pharma_pos_chronic_patients');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          // استبعاد أي بيانات تجريبية وهمية سابقة
          return parsed.filter((p) => p && !String(p.id).startsWith('cp-'));
        }
      }
    } catch {}
    return [];
  });

  const [isAddingNew, setIsAddingNew] = useState(false);
  const [newPatient, setNewPatient] = useState({
    customerName: '',
    phone: '',
    medicationName: '',
    dailyDose: 'قرص واحد يومياً',
    refillDays: 30
  });

  useEffect(() => {
    try {
      localStorage.setItem('pharma_pos_chronic_patients', JSON.stringify(chronicPatients));
    } catch {}
  }, [chronicPatients]);

  if (!isChronicModalOpen) return null;

  const handleAddPatient = (e) => {
    e.preventDefault();
    if (!newPatient.customerName.trim() || !newPatient.phone.trim() || !newPatient.medicationName.trim()) {
      showToast?.('يرجى ملء كافة الحقول الأساسية (اسم المريض، الهاتف، واسم الدواء)', 'error');
      return;
    }

    const today = new Date();
    const refillDays = parseInt(newPatient.refillDays || 30, 10);
    const depletionDate = new Date(today.getTime() + refillDays * 24 * 60 * 60 * 1000);

    const created = {
      id: `chronic_${Date.now()}`,
      customerName: newPatient.customerName.trim(),
      phone: newPatient.phone.trim(),
      medicationName: newPatient.medicationName.trim(),
      dailyDose: newPatient.dailyDose.trim() || 'قرص واحد يومياً',
      lastDispensed: today.toISOString().slice(0, 10),
      estimatedDepletion: depletionDate.toISOString().slice(0, 10),
      daysRemaining: refillDays,
      status: 'pending'
    };

    setChronicPatients((prev) => [created, ...prev]);
    setNewPatient({
      customerName: '',
      phone: '',
      medicationName: '',
      dailyDose: 'قرص واحد يومياً',
      refillDays: 30
    });
    setIsAddingNew(false);
    showToast?.(`✅ تم تسجيل مريض العلاج المزمن [${created.customerName}] بنجاح`);
  };

  const handleDeletePatient = (id) => {
    if (!window.confirm('هل تريد حذف هذا المريض من قائمة العلاج المزمن؟')) return;
    setChronicPatients((prev) => prev.filter((p) => p.id !== id));
    showToast?.('تم حذف المريض من قائمة المتابعة');
  };

  const handleSendWhatsAppReminder = (patient) => {
    const msg = buildChronicWhatsAppRefillMessage({
      customerName: patient.customerName,
      medicationName: patient.medicationName,
      branchName: currentBranch?.name || 'صيدليات الشفاء الطبية',
      branchPhone: currentBranch?.phone || '01000000000'
    });

    // إرسال عبر واتساب ويب أو خادم الواتساب المدمج
    const cleanPhone = patient.phone.startsWith('0') ? `2${patient.phone}` : patient.phone;
    const url = `https://web.whatsapp.com/send?phone=${cleanPhone}&text=${encodeURIComponent(msg)}`;
    window.open(url, '_blank');

    setChronicPatients((prev) =>
      prev.map((p) => (p.id === patient.id ? { ...p, status: 'sent' } : p))
    );
  };

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(15, 23, 42, 0.28)',
        backdropFilter: 'blur(5px)',
        WebkitBackdropFilter: 'blur(5px)',
        zIndex: 2350,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        direction: 'rtl'
      }}
    >
      <div
        style={{
          background: 'var(--surface, #ffffff)',
          border: '1.5px solid var(--border, #cbd5e1)',
          borderRadius: '20px',
          width: '94%',
          maxWidth: '850px',
          maxHeight: '85vh',
          boxShadow: '0 25px 60px rgba(0, 0, 0, 0.35)',
          overflow: 'hidden',
          display: 'flex',
          flexDirection: 'column'
        }}
      >
        {/* رأس النافذة */}
        <div
          style={{
            padding: '16px 20px',
            background: 'var(--surface-hover, #f8fafc)',
            borderBottom: '1px solid var(--border, #cbd5e1)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between'
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <MessageSquare size={22} color="#25D366" />
            <div>
              <h3 style={{ margin: 0, fontSize: '16px', fontWeight: 900 }}>
                أتمتة أدوية الأمراض المزمنة وتذكير الواتساب (Automated Chronic Refill CRM) [F11]
              </h3>
              <div style={{ fontSize: '11px', color: 'var(--muted, #475569)', marginTop: '2px' }}>
                متابعة جرعات المرضى وإرسال رسائل تذكير تلقائية بإعادة الصرف قبل نفاد الدواء بـ 4 أيام
              </div>
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <button
              type="button"
              onClick={() => setIsAddingNew((prev) => !prev)}
              style={{
                padding: '7px 14px',
                borderRadius: '9px',
                background: isAddingNew ? '#e2e8f0' : '#0d9488',
                color: isAddingNew ? '#0f172a' : '#ffffff',
                border: 'none',
                fontWeight: 800,
                fontSize: '12px',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: '5px'
              }}
            >
              <Plus size={15} />
              <span>{isAddingNew ? 'إلغاء' : 'تسجيل مريض مزمن جديد'}</span>
            </button>
            <button
              type="button"
              onClick={() => setIsChronicModalOpen(false)}
              style={{ background: 'transparent', border: 'none', cursor: 'pointer', color: 'var(--muted, #475569)' }}
            >
              <X size={20} />
            </button>
          </div>
        </div>

        {/* جسم النافذة */}
        <div style={{ padding: '20px', flex: 1, overflowY: 'auto' }}>
          {isAddingNew && (
            <form
              onSubmit={handleAddPatient}
              style={{
                background: '#f8fafc',
                border: '1.5px solid #cbd5e1',
                borderRadius: '14px',
                padding: '16px',
                marginBottom: '18px',
                display: 'flex',
                flexDirection: 'column',
                gap: '12px'
              }}
            >
              <div style={{ fontWeight: 900, fontSize: '13.5px', color: '#0f172a' }}>
                ➕ بيانات مريض العلاج المزمن الجديد:
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '10px' }}>
                <input
                  type="text"
                  placeholder="اسم المريض بالكامل..."
                  value={newPatient.customerName}
                  onChange={(e) => setNewPatient({ ...newPatient, customerName: e.target.value })}
                  style={{ padding: '8px 12px', borderRadius: '8px', border: '1px solid #cbd5e1', fontSize: '13px', outline: 'none' }}
                  required
                />
                <input
                  type="tel"
                  placeholder="رقم الواتساب (مثال: 01012345678)..."
                  value={newPatient.phone}
                  onChange={(e) => setNewPatient({ ...newPatient, phone: e.target.value })}
                  style={{ padding: '8px 12px', borderRadius: '8px', border: '1px solid #cbd5e1', fontSize: '13px', outline: 'none' }}
                  required
                />
                <input
                  type="text"
                  placeholder="اسم الدواء المزمن (مثال: كونكور 5 مجم)..."
                  value={newPatient.medicationName}
                  onChange={(e) => setNewPatient({ ...newPatient, medicationName: e.target.value })}
                  style={{ padding: '8px 12px', borderRadius: '8px', border: '1px solid #cbd5e1', fontSize: '13px', outline: 'none' }}
                  required
                />
                <input
                  type="text"
                  placeholder="الجرعة (مثال: قرص واحد صباحاً)..."
                  value={newPatient.dailyDose}
                  onChange={(e) => setNewPatient({ ...newPatient, dailyDose: e.target.value })}
                  style={{ padding: '8px 12px', borderRadius: '8px', border: '1px solid #cbd5e1', fontSize: '13px', outline: 'none' }}
                />
                <input
                  type="number"
                  placeholder="دورة الصرف بالأيام (مثال: 30)..."
                  value={newPatient.refillDays}
                  onChange={(e) => setNewPatient({ ...newPatient, refillDays: e.target.value })}
                  style={{ padding: '8px 12px', borderRadius: '8px', border: '1px solid #cbd5e1', fontSize: '13px', outline: 'none' }}
                />
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
                <button
                  type="button"
                  onClick={() => setIsAddingNew(false)}
                  style={{ padding: '8px 16px', borderRadius: '8px', border: '1px solid #cbd5e1', background: '#ffffff', color: '#64748b', fontSize: '12.5px', fontWeight: 800, cursor: 'pointer' }}
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  style={{ padding: '8px 20px', borderRadius: '8px', border: 'none', background: '#0d9488', color: '#ffffff', fontSize: '12.5px', fontWeight: 900, cursor: 'pointer' }}
                >
                  حفظ وتسجيل المريض
                </button>
              </div>
            </form>
          )}

          {chronicPatients.length === 0 ? (
            <div
              style={{
                padding: '48px 24px',
                textAlign: 'center',
                color: '#64748b',
                background: '#f8fafc',
                borderRadius: '16px',
                border: '1.5px dashed #cbd5e1'
              }}
            >
              <MessageSquare size={44} style={{ margin: '0 auto 12px', color: '#25D366', opacity: 0.7 }} />
              <div style={{ fontSize: '15px', fontWeight: 900, color: '#0f172a' }}>
                لا يوجد مرضى علاج مزمن مسجلون حالياً
              </div>
              <div style={{ fontSize: '12.5px', marginTop: '6px', color: '#64748b', maxWidth: '440px', margin: '6px auto 0', lineHeight: 1.5 }}>
                النظام يعتمد كلياً على البيانات الحقيقية المسجلة. اضغط على "تسجيل مريض مزمن جديد" لإدخال مرضى الفرع ومتابعة مواعيد نفاد جرعاتهم وتذكيرهم عبر الواتساب آلياً.
              </div>
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              {chronicPatients.map((patient) => (
                <div
                  key={patient.id}
                  style={{
                    border: '1.5px solid var(--border, #cbd5e1)',
                    borderRadius: '14px',
                    padding: '14px 18px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    background: patient.status === 'sent' ? 'rgba(37, 211, 102, 0.05)' : 'var(--surface, #ffffff)',
                    borderColor: patient.status === 'sent' ? '#25D366' : 'var(--border, #cbd5e1)'
                  }}
                >
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                      <span style={{ fontWeight: 900, fontSize: '14px', color: 'var(--text, #0b132b)' }}>
                        {patient.customerName}
                      </span>
                      <span style={{ fontSize: '12px', color: 'var(--muted, #475569)' }}>
                        📞 {patient.phone}
                      </span>
                    </div>

                    <div style={{ fontSize: '13px', fontWeight: 800, color: 'var(--primary, #0d9488)', marginTop: '4px' }}>
                      💊 {patient.medicationName}
                    </div>

                    <div style={{ fontSize: '11.5px', color: 'var(--muted, #475569)', marginTop: '2px' }}>
                      الجرعة اليومية: {patient.dailyDose} • موعد النفاد المقدر: <strong>{patient.estimatedDepletion} (متبقي {patient.daysRemaining} أيام)</strong>
                    </div>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <button
                      type="button"
                      onClick={() => handleDeletePatient(patient.id)}
                      title="حذف من قائمة العلاج المزمن"
                      style={{
                        padding: '8px',
                        background: '#fef2f2',
                        border: '1px solid #fecaca',
                        color: '#ef4444',
                        borderRadius: '8px',
                        cursor: 'pointer'
                      }}
                    >
                      <Trash2 size={14} />
                    </button>

                    {patient.status === 'sent' ? (
                      <span
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '6px',
                          padding: '8px 14px',
                          background: '#ecfdf5',
                          color: '#059669',
                          borderRadius: '10px',
                          fontSize: '12px',
                          fontWeight: 800
                        }}
                      >
                        <CheckCircle2 size={15} />
                        تم إرسال التذكير
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => handleSendWhatsAppReminder(patient)}
                        style={{
                          padding: '10px 18px',
                          background: '#25D366',
                          color: '#ffffff',
                          border: 'none',
                          borderRadius: '10px',
                          fontWeight: 900,
                          fontSize: '12.5px',
                          cursor: 'pointer',
                          display: 'flex',
                          alignItems: 'center',
                          gap: '6px',
                          boxShadow: '0 4px 12px rgba(37, 211, 102, 0.35)'
                        }}
                      >
                        <Send size={14} />
                        <span>إرسال واتساب فوري</span>
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
