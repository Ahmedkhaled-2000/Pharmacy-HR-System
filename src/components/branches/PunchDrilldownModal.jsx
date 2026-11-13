import React, { useEffect } from 'react';
import { X, User, AlertTriangle } from 'lucide-react';

/**
 * 🔍 PunchDrilldownModal
 * نافذة الفحص المعمق للبصمات الخام وتفاصيل حضور الموظف في هذا اليوم
 */
export default function PunchDrilldownModal({
  isOpen = false,
  onClose,
  employee = null,
  rowDetails = null,
  targetDate = '',
  branchName = ''
}) {
  // إغلاق بمفتاح Escape
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.key === 'Escape' && onClose) {
        onClose();
      }
    };
    if (isOpen) {
      window.addEventListener('keydown', handleKeyDown);
    }
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen || !employee) return null;

  const shift = rowDetails?.shift;
  const simOt = rowDetails?.simultaneousOvertime;
  const punches = Array.isArray(shift?.punches) && shift.punches.length > 0
    ? shift.punches
    : [
      (shift?.timeIn || shift?.checkIn || shift?.inTime) ? { time: (shift?.timeIn || shift?.checkIn || shift?.inTime), type: 'in', label: 'بصمة حضور أولى', method: shift?.source || shift?.punchSource || shift?.biometricDeviceName || 'جهاز بصمة / تطبيق' } : null,
      (shift?.timeOut || shift?.checkOut || shift?.outTime) ? { time: (shift?.timeOut || shift?.checkOut || shift?.outTime), type: 'out', label: 'بصمة انصراف أخيرة', method: shift?.punchOutSource || shift?.source || shift?.biometricDeviceName || 'جهاز بصمة / تطبيق' } : null
    ].filter(Boolean);

  return (
    <div
      style={{
        position: 'fixed',
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        background: 'rgba(15, 23, 42, 0.65)',
        backdropFilter: 'blur(3px)',
        zIndex: 9999,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '16px',
        direction: 'rtl'
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        style={{
          background: '#ffffff',
          borderRadius: '16px',
          width: '100%',
          maxWidth: '620px',
          maxHeight: '90vh',
          overflowY: 'auto',
          boxShadow: '0 20px 25px -5px rgba(0, 0, 0, 0.1), 0 10px 10px -5px rgba(0, 0, 0, 0.04)',
          border: '1px solid #e2e8f0',
          position: 'relative'
        }}
      >
        {/* ترويسة النافذة */}
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            padding: '18px 24px',
            borderBottom: '1px solid #f1f5f9',
            background: '#f8fafc',
            borderRadius: '16px 16px 0 0'
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <div
              style={{
                width: '38px',
                height: '38px',
                borderRadius: '50%',
                background: '#e0f2fe',
                color: '#0284c7',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center'
              }}
            >
              <User size={20} />
            </div>
            <div>
              <h3 style={{ margin: 0, fontSize: '16px', fontWeight: 800, color: '#0f172a' }}>
                {employee.name || 'تفاصيل الموظف'}
              </h3>
              <div style={{ fontSize: '12px', color: '#64748b', marginTop: '2px' }}>
                كود الموظف: <strong>{employee.code || employee.id}</strong> • الفرع: {branchName || 'غير محدد'}
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            style={{
              background: '#f1f5f9',
              border: 'none',
              borderRadius: '8px',
              width: '32px',
              height: '32px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: '#64748b',
              cursor: 'pointer'
            }}
          >
            <X size={18} />
          </button>
        </div>

        {/* محتوى النافذة */}
        <div style={{ padding: '20px 24px' }}>
          {/* شريط معلومات التاريخ وساعات العمل */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(3, 1fr)',
              gap: '12px',
              marginBottom: '18px'
            }}
          >
            <div style={{ background: '#f8fafc', padding: '10px 14px', borderRadius: '10px', border: '1px solid #e2e8f0' }}>
              <div style={{ fontSize: '11px', color: '#64748b', fontWeight: 700 }}>التاريخ المطلوب</div>
              <div style={{ fontSize: '13.5px', fontWeight: 800, color: '#0f172a', marginTop: '2px' }}>
                {targetDate || '--'}
              </div>
            </div>

            <div style={{ background: '#f8fafc', padding: '10px 14px', borderRadius: '10px', border: '1px solid #e2e8f0' }}>
              <div style={{ fontSize: '11px', color: '#64748b', fontWeight: 700 }}>إجمالي ساعات اليوم</div>
              <div style={{ fontSize: '13.5px', fontWeight: 800, color: '#0284c7', marginTop: '2px', direction: 'ltr', textAlign: 'right' }}>
                {rowDetails?.totalHoursFormatted || '--:--'}
              </div>
            </div>

            <div style={{ background: '#f8fafc', padding: '10px 14px', borderRadius: '10px', border: '1px solid #e2e8f0' }}>
              <div style={{ fontSize: '11px', color: '#64748b', fontWeight: 700 }}>حالة الشفت</div>
              <div style={{ fontSize: '13px', fontWeight: 800, color: '#15803d', marginTop: '2px' }}>
                {rowDetails?.statusLabel || 'طبيعي'}
              </div>
            </div>
          </div>

          {/* تنبيه الساعات الإضافية المتزامنة إن وجدت */}
          {simOt && (
            <div
              style={{
                background: '#fffbeb',
                border: '1px solid #fde68a',
                borderRadius: '10px',
                padding: '12px 16px',
                marginBottom: '18px',
                color: '#92400e',
                fontSize: '12.5px'
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontWeight: 800, color: '#b45309', marginBottom: '4px' }}>
                <AlertTriangle size={15} />
                <span>ساعات إضافية متزامنة في وجود زملاء بالفرع</span>
              </div>
              <div>
                قضى الموظف <strong>{simOt.overtimeHours} ساعة إضافية</strong> (من {simOt.otStartTime} إلى {simOt.otEndTime}) في وجود:
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginTop: '6px' }}>
                {simOt.simultaneousColleagues.map((colleague) => (
                  <span
                    key={colleague.id}
                    style={{
                      background: '#ffffff',
                      border: '1px solid #fcd34d',
                      padding: '2px 8px',
                      borderRadius: '6px',
                      fontSize: '11px',
                      fontWeight: 700,
                      color: '#78350f'
                    }}
                  >
                    • {colleague.name} ({colleague.role})
                  </span>
                ))}
              </div>
            </div>
          )}

          {/* قائمة البصمات المسجلة */}
          <div style={{ marginBottom: '18px' }}>
            <h4 style={{ margin: '0 0 10px 0', fontSize: '14px', fontWeight: 800, color: '#0f172a' }}>
              سجل البصمات والأجهزة المسجلة
            </h4>

            {punches.length === 0 ? (
              <div style={{ padding: '16px', textAlign: 'center', color: '#94a3b8', background: '#f8fafc', borderRadius: '8px' }}>
                لا توجد بصمات خام مسجلة لهذا اليوم.
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                {punches.map((p, idx) => (
                  <div
                    key={idx}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      padding: '10px 14px',
                      background: '#ffffff',
                      border: '1px solid #e2e8f0',
                      borderRadius: '8px'
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                      <span
                        style={{
                          width: '10px',
                          height: '10px',
                          borderRadius: '50%',
                          background: p.type === 'in' ? '#10b981' : '#f59e0b'
                        }}
                      />
                      <div>
                        <div style={{ fontWeight: 800, fontSize: '13px', color: '#0f172a' }}>
                          {p.label || (p.type === 'in' ? 'بصمة حضور' : 'بصمة انصراف')}
                        </div>
                        <div style={{ fontSize: '11px', color: '#64748b' }}>
                          وسيلة التسجيل: {p.method || 'جهاز بصمة / تطبيق ذكي'}
                        </div>
                      </div>
                    </div>

                    <div style={{ textAlign: 'left', direction: 'ltr', fontWeight: 800, color: '#0f172a', fontSize: '13.5px' }}>
                      {p.time ? String(p.time).slice(11, 16) || String(p.time).slice(0, 5) : '--:--'}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* تذييل النافذة */}
        <div
          style={{
            padding: '14px 24px',
            borderTop: '1px solid #f1f5f9',
            background: '#f8fafc',
            display: 'flex',
            justifyContent: 'flex-end',
            borderRadius: '0 0 16px 16px'
          }}
        >
          <button
            type="button"
            onClick={onClose}
            style={{
              padding: '8px 18px',
              borderRadius: '8px',
              background: '#0284c7',
              color: '#ffffff',
              border: 'none',
              fontWeight: 700,
              fontSize: '13px',
              cursor: 'pointer'
            }}
          >
            إغلاق
          </button>
        </div>
      </div>
    </div>
  );
}
