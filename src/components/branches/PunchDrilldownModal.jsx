import React, { useEffect } from 'react';
import { X, User, AlertTriangle, Calendar, ShieldCheck, CheckCircle2 } from 'lucide-react';
import { formatRosterScheduledLabel } from '../../utils/branchTimelineEngine';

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
  const isExempt = Boolean(rowDetails?.isBranchManagerExempt || rowDetails?.isExempt);
  const roleLabel = rowDetails?.roleGroup?.groupLabel || employee.jobTitle || employee.role || 'موظف';
  const rosterLabel = rowDetails?.rosterScheduledLabel || formatRosterScheduledLabel(rowDetails?.rosterInfo);
  const carryOverSegments = Array.isArray(rowDetails?.carryOverSegments) ? rowDetails.carryOverSegments : [];

  const complianceMap = {
    exempt: { label: 'مستثنى (مدير فرع)', bg: '#e0f2fe', color: '#0369a1', border: '#7dd3fc' },
    compliant: { label: 'مطابق للجدول الشهري', bg: '#dcfce7', color: '#15803d', border: '#86efac' },
    flexible_roster: { label: 'دوام مرن بالروستر', bg: '#dcfce7', color: '#15803d', border: '#86efac' },
    carry_over_continuation: { label: 'استمرار وردية ليلية من الأمس', bg: '#fef3c7', color: '#b45309', border: '#fde68a' },
    outside_roster_window: { label: 'خارج ساعات الروستر المجدول', bg: '#fef3c7', color: '#b45309', border: '#fde68a' },
    unplanned_shift_attendance: { label: 'حضور في يوم راحة / بدون وردية', bg: '#ffedd5', color: '#c2410c', border: '#fed7aa' },
    unplanned_same_role_overlap: { label: 'تداخل غير مخطط (نفس الوظيفة)', bg: '#fee2e2', color: '#b91c1c', border: '#fecaca' },
    simultaneous_overtime: { label: 'إضافي متزامن (نفس الوظيفة)', bg: '#ffedd5', color: '#c2410c', border: '#fed7aa' },
    absent_scheduled: { label: 'مجدول بالروستر ولم يحضر', bg: '#fee2e2', color: '#991b1b', border: '#fecaca' },
    scheduled_off: { label: 'راحة أسبوعية مجدولة', bg: '#f1f5f9', color: '#475569', border: '#cbd5e1' },
    unscheduled: { label: 'بدون جدول شهري مسجل', bg: '#f1f5f9', color: '#475569', border: '#cbd5e1' }
  };
  const complianceMeta = complianceMap[rowDetails?.rosterComplianceStatus] || complianceMap.unscheduled;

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

          {/* مطابقة البصمة بالجدول الشهري (Roster vs. Actual) */}
          <div
            style={{
              background: '#f8fafc',
              border: '1px solid #cbd5e1',
              borderRadius: '10px',
              padding: '12px 16px',
              marginBottom: '14px'
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px', flexWrap: 'wrap', gap: '8px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '13.5px', fontWeight: 800, color: '#0f172a' }}>
                <Calendar size={15} color="#0284c7" />
                <span>مطابقة البصمة بالجدول الشهري (Roster vs. Actual)</span>
              </div>
              <span
                style={{
                  background: complianceMeta.bg,
                  color: complianceMeta.color,
                  border: `1px solid ${complianceMeta.border}`,
                  padding: '2px 10px',
                  borderRadius: '999px',
                  fontSize: '11px',
                  fontWeight: 800
                }}
              >
                {complianceMeta.label}
              </span>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '10px', fontSize: '12px' }}>
              <div style={{ background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '8px', padding: '8px 10px' }}>
                <div style={{ fontSize: '11px', color: '#64748b', fontWeight: 700 }}>المجدول بالروستر الشهري</div>
                <div style={{ fontWeight: 800, color: '#0f172a', marginTop: '2px' }}>{rosterLabel}</div>
              </div>
              <div style={{ background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '8px', padding: '8px 10px' }}>
                <div style={{ fontSize: '11px', color: '#64748b', fontWeight: 700 }}>البصمة الفعلية المسجلة</div>
                <div style={{ fontWeight: 800, color: '#0284c7', marginTop: '2px', direction: 'ltr', textAlign: 'right' }}>
                  {rowDetails?.firstPunch || '--:--'} ➔ {rowDetails?.lastPunch || '--:--'}
                </div>
              </div>
            </div>

            {carryOverSegments.length > 0 ? (
              <div style={{ marginTop: '8px', fontSize: '11.5px', color: '#b45309', fontWeight: 700 }}>
                🌙 يشمل امتداد وردية ليلية من اليوم السابق: {carryOverSegments.map((s) => s.label).join('، ')}
              </div>
            ) : rowDetails?.prevDayCarryOverEndTime ? (
              <div style={{ marginTop: '8px', fontSize: '11.5px', color: '#64748b', fontWeight: 700 }}>
                🌙 ملاحظة غير مالية: سُجل خروج وردية الأمس الساعة {rowDetails.prevDayCarryOverEndTime} فجراً (محسوبة في يوم الأمس — بدون بصمة دخول اليوم).
              </div>
            ) : null}
          </div>

          {/* حالة التداخل الوظيفي */}
          <div style={{ marginBottom: '18px' }}>
            <h4 style={{ margin: '0 0 8px 0', fontSize: '13.5px', fontWeight: 800, color: '#0f172a' }}>
              حالة التداخل الوظيفي ({roleLabel})
            </h4>

            {isExempt ? (
              <div
                style={{
                  background: '#e0f2fe',
                  border: '1px solid #7dd3fc',
                  borderRadius: '10px',
                  padding: '10px 14px',
                  color: '#0369a1',
                  fontSize: '12.5px',
                  fontWeight: 700,
                  display: 'flex',
                  alignItems: 'center',
                  gap: '8px'
                }}
              >
                <ShieldCheck size={17} />
                <span>🛡️ مدير فرع — مستثنى من حسابات التداخل الوظيفي (لا يُحسب عليه ولا يُحسب ضده).</span>
              </div>
            ) : simOt ? (
              <div
                style={{
                  background: '#fffbeb',
                  border: '1px solid #fde68a',
                  borderRadius: '10px',
                  padding: '12px 16px',
                  color: '#92400e',
                  fontSize: '12.5px'
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '6px', marginBottom: '4px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontWeight: 800, color: '#b45309' }}>
                    <AlertTriangle size={15} />
                    <span>
                      {simOt.overlapKind === 'unplanned_roster_deviation'
                        ? 'تداخل غير مخطط خارج الروستر (نفس الوظيفة)'
                        : 'ساعات إضافية متزامنة (نفس الوظيفة)'}
                    </span>
                  </div>
                  <span style={{ background: '#ffedd5', color: '#c2410c', padding: '1px 8px', borderRadius: '6px', fontSize: '11px', fontWeight: 800 }}>
                    {simOt.chargeableOvertimeHours ?? simOt.overtimeHours} س محتسبة
                  </span>
                </div>
                <div>
                  فترة التداخل: <strong>{simOt.otStartTime} – {simOt.otEndTime}</strong> في وجود زملاء من نفس الوظيفة:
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
                      • {colleague.name} ({colleague.role}) - {colleague.overlapHoursFormatted} س
                    </span>
                  ))}
                </div>
              </div>
            ) : (
              <div
                style={{
                  background: '#f0fdf4',
                  border: '1px solid #bbf7d0',
                  borderRadius: '10px',
                  padding: '10px 14px',
                  color: '#15803d',
                  fontSize: '12.5px',
                  fontWeight: 700,
                  display: 'flex',
                  alignItems: 'center',
                  gap: '8px'
                }}
              >
                <CheckCircle2 size={16} />
                <span>لا يوجد تداخل غير مخطط ضمن نفس الوظيفة ({roleLabel}).</span>
              </div>
            )}
          </div>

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
