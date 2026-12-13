import React, { memo } from 'react';
import { arabicWeekday } from '../../utils/formatters';

/**
 * صف خط زمني معزول ومثبت بـ React.memo لتسريع عرض وتصفية سجل البصمات ومنع إعادة التصيير الكامل.
 */
const AttendanceTimelineRow = memo(function AttendanceTimelineRow({
  item,
  index,
  rowVM = null,
  employee,
  branchId = null,
  isMultiBranchView = false,
  isStoppingShift = false,
  isCycleFrozen = false,
  onOpenDetails,
  onOpenAddPunch,
  onStopShiftForRow,
  onOpenEdit,
  onDeletePunch,
  onApproveAndCalculateShift,
  onQuickApproveOvertime,
  onQuickRejectOvertime,
  onReassignOperationalDate = null
}) {
  if (!item) return null;

  if (item.recordType === 'leave') {
    return (
      <tr
        style={{
          background: item.leaveBadge?.bg || '#f0f9ff',
          borderBottom: '1px solid ' + (item.leaveBadge?.border || '#bae6fd'),
          contentVisibility: 'auto',
          containIntrinsicSize: '0 48px'
        }}
      >
        <td style={{ textAlign: 'center', fontWeight: 800, color: item.leaveBadge?.color || '#0284c7' }}>#{index + 1}</td>
        <td style={{ fontWeight: 800, color: item.leaveBadge?.color || '#0369a1' }}>{item.date}</td>
        <td style={{ fontWeight: 800 }}>{arabicWeekday(item.date)}</td>
        <td style={{ textAlign: 'center', whiteSpace: 'nowrap' }}>
          <span style={{
            background: item.leaveBadge?.bg || '#e0f2fe',
            color: item.leaveBadge?.color || '#0284c7',
            border: '1px solid ' + (item.leaveBadge?.border || '#bae6fd'),
            padding: '4px 10px',
            borderRadius: '8px',
            fontSize: '11.5px',
            fontWeight: 800,
            display: 'inline-flex',
            alignItems: 'center',
            gap: '4px'
          }}>
            <span>{item.leaveBadge?.icon || '🏖️'}</span>
            <span>{item.leaveTypeName || 'إجازة معتمدة'}</span>
          </span>
        </td>
        <td style={{ textAlign: 'center', color: 'var(--muted)' }}>—</td>
        <td style={{ textAlign: 'center', color: 'var(--muted)' }}>—</td>
        <td style={{ textAlign: 'center', color: 'var(--muted)' }}>—</td>
        <td style={{ textAlign: 'center', color: '#0284c7', fontWeight: 800, fontSize: '12.5px' }}>
          {item.hours > 0 ? `${item.hours} س (مدفوعة)` : '0 س (بدون راتب)'}
        </td>
        <td style={{ textAlign: 'center', fontSize: '12px', color: '#0369a1', fontWeight: 700 }}>
          {item.notes || `${item.leaveTypeName} معتمدة رسمياً`}
        </td>
        <td style={{ textAlign: 'center' }}>
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => onOpenDetails({ date: item.date, employee, record: item })}
            style={{ fontSize: '12px', padding: '3px 8px' }}
            title="عرض تفاصيل يوم الإجازة"
          >
            👁️ التفاصيل
          </button>
        </td>
      </tr>
    );
  }

  if (item.recordType === 'past_absence' || item.recordType === 'missing_shift') {
    return (
      <tr
        style={{
          background: '#fffbeb',
          borderBottom: '1px solid #fde68a',
          contentVisibility: 'auto',
          containIntrinsicSize: '0 48px'
        }}
      >
        <td style={{ textAlign: 'center', fontWeight: 800, color: '#b45309' }}>#{index + 1}</td>
        <td style={{ fontWeight: 800, color: '#b45309' }}>{item.date}</td>
        <td style={{ fontWeight: 800, color: '#92400e' }}>{arabicWeekday(item.date)}</td>
        <td style={{ textAlign: 'center', whiteSpace: 'nowrap' }}>
          <span style={{
            background: '#fef3c7',
            color: '#92400e',
            border: '1px solid #fde68a',
            padding: '4px 10px',
            borderRadius: '8px',
            fontSize: '11.5px',
            fontWeight: 800,
            display: 'inline-flex',
            alignItems: 'center',
            gap: '4px'
          }}>
            <span>⚠️</span>
            <span>غياب سابق غير مسجل</span>
          </span>
        </td>
        <td style={{ textAlign: 'center', color: '#b45309', fontWeight: 700 }}>
          {item.timeIn && item.timeIn !== '—' ? item.timeIn : '—'} <span style={{ fontSize: '10px', color: '#92400e' }}>(مقرر)</span>
        </td>
        <td style={{ textAlign: 'center', color: '#b45309', fontWeight: 700 }}>
          {item.timeOut && item.timeOut !== '—' ? item.timeOut : '—'} <span style={{ fontSize: '10px', color: '#92400e' }}>(مقرر)</span>
        </td>
        <td style={{ textAlign: 'center', color: 'var(--muted)' }}>—</td>
        <td style={{ textAlign: 'center', color: '#d97706', fontWeight: 800, fontSize: '12px' }}>
          0 س <span style={{ fontSize: '10.5px', color: '#92400e' }}>(مقرر {item.scheduledHours || 8} س)</span>
        </td>
        <td style={{ textAlign: 'center', fontSize: '11.5px', color: '#92400e', fontWeight: 700 }}>
          {item.notes || `يوم عمل ماضٍ (${item.date}) لم تسجل له بصمة ولم يكن راحة أو إجازة`}
        </td>
        <td style={{ textAlign: 'center' }}>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => onOpenAddPunch(item.date, item.branchId || branchId || null, item.timeIn && item.timeIn !== '—' ? item.timeIn : '09:00', item.timeOut && item.timeOut !== '—' ? item.timeOut : '18:00')}
            style={{ fontSize: '11px', padding: '4px 10px', background: '#0284c7', color: '#fff', border: 'none', borderRadius: '6px', fontWeight: 800, cursor: 'pointer', opacity: isCycleFrozen ? 0.65 : 1 }}
            title="تسجيل واحتساب بصمة يدوية لهذا اليوم"
          >
            ➕ تسجيل البصمة
          </button>
        </td>
      </tr>
    );
  }

  if (item.recordType === 'future_scheduled') {
    return (
      <tr
        style={{
          background: '#f8fafc',
          borderBottom: '1px solid #e2e8f0',
          opacity: 0.9,
          contentVisibility: 'auto',
          containIntrinsicSize: '0 48px'
        }}
      >
        <td style={{ textAlign: 'center', fontWeight: 700, color: '#64748b' }}>#{index + 1}</td>
        <td style={{ fontWeight: 700, color: '#475569' }}>{item.date}</td>
        <td style={{ fontWeight: 700, color: '#64748b' }}>{arabicWeekday(item.date)}</td>
        <td style={{ textAlign: 'center', whiteSpace: 'nowrap' }}>
          <span style={{
            background: '#f1f5f9',
            color: '#475569',
            border: '1px solid #cbd5e1',
            padding: '4px 10px',
            borderRadius: '8px',
            fontSize: '11.5px',
            fontWeight: 700,
            display: 'inline-flex',
            alignItems: 'center',
            gap: '4px'
          }}>
            <span>📅</span>
            <span>وردية مجدولة مستقبلاً</span>
          </span>
        </td>
        <td style={{ textAlign: 'center', color: '#64748b' }}>{item.timeIn && item.timeIn !== '—' ? item.timeIn : '—'} <span style={{ fontSize: '10px' }}>(مقرر)</span></td>
        <td style={{ textAlign: 'center', color: '#64748b' }}>{item.timeOut && item.timeOut !== '—' ? item.timeOut : '—'} <span style={{ fontSize: '10px' }}>(مقرر)</span></td>
        <td style={{ textAlign: 'center', color: 'var(--muted)' }}>—</td>
        <td style={{ textAlign: 'center', color: '#94a3b8', fontSize: '12px', fontWeight: 700 }}>0 س <span style={{ fontSize: '10px' }}>(مقرر {item.scheduledHours || 8} س)</span></td>
        <td style={{ textAlign: 'center', fontSize: '11.5px', color: '#64748b' }}>وردية عمل مقررة بالجدول الشهري لم يحن موعدها بعد</td>
        <td style={{ textAlign: 'center', color: '#94a3b8', fontSize: '11.5px' }}>—</td>
      </tr>
    );
  }

  if (item.recordType === 'off_day') {
    return (
      <tr
        style={{
          background: item.isOtherBranchShift ? '#f8fafc' : '#fefce8',
          borderBottom: '1px solid ' + (item.isOtherBranchShift ? '#cbd5e1' : '#fde68a'),
          contentVisibility: 'auto',
          containIntrinsicSize: '0 48px'
        }}
      >
        <td style={{ textAlign: 'center', fontWeight: 800, color: '#b45309' }}>#{index + 1}</td>
        <td style={{ fontWeight: 800, color: item.isOtherBranchShift ? '#1e40af' : '#b45309' }}>{item.date}</td>
        <td style={{ fontWeight: 800, color: item.isOtherBranchShift ? '#1e40af' : '#b45309' }}>{arabicWeekday(item.date)}</td>
        <td style={{ textAlign: 'center', whiteSpace: 'nowrap' }}>
          <span style={{
            background: item.isOtherBranchShift ? '#eff6ff' : '#fefce8',
            color: item.isOtherBranchShift ? '#1e40af' : '#92400e',
            border: '1px solid ' + (item.isOtherBranchShift ? '#bfdbfe' : '#fde68a'),
            padding: '4px 10px',
            borderRadius: '8px',
            fontSize: '11.5px',
            fontWeight: 800,
            display: 'inline-flex',
            alignItems: 'center',
            gap: '4px'
          }}>
            <span>{item.isOtherBranchShift ? '🏢' : '☕'}</span>
            <span>{item.isOtherBranchShift ? `مجدول بفرع ${item.otherBranchName}` : 'راحة أسبوعية (Off)'}</span>
          </span>
        </td>
        <td style={{ textAlign: 'center', color: item.prevOvernightShift ? '#0369a1' : 'var(--muted)', fontWeight: item.prevOvernightShift ? 800 : 'normal', fontSize: item.prevOvernightShift ? '11.5px' : 'inherit' }}>{item.timeIn || '—'}</td>
        <td style={{ textAlign: 'center', color: item.prevOvernightShift ? '#0369a1' : 'var(--muted)', fontWeight: item.prevOvernightShift ? 800 : 'normal', fontSize: item.prevOvernightShift ? '11.5px' : 'inherit' }}>{item.timeOut || '—'}</td>
        <td style={{ textAlign: 'center', color: 'var(--muted)' }}>—</td>
        <td style={{ textAlign: 'center', color: item.prevOvernightShift ? '#0284c7' : '#94a3b8', fontWeight: 800, fontSize: '12px' }}>
          {item.prevOvernightShift ? '(محسوبة بالأمس)' : '0 س'}
        </td>
        <td style={{ textAlign: 'center', fontSize: '11.5px', color: item.prevOvernightShift ? '#0369a1' : '#78350f', fontWeight: item.prevOvernightShift ? 700 : 'normal' }}>
          {item.notes || (item.isOtherBranchShift ? `مجدول بفرع ${item.otherBranchName}` : 'راحة أسبوعية حسب جدول الروستر')}
        </td>
        <td style={{ textAlign: 'center' }}>
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => onOpenAddPunch(item.date, item.branchId || branchId || null)}
            style={{ fontSize: '11px', padding: '3px 8px', color: '#0284c7', border: '1px solid #bae6fd', borderRadius: '6px' }}
            title="تسجيل بصمة عمل يدوية في هذا اليوم"
          >
            ➕ إضافة بصمة
          </button>
        </td>
      </tr>
    );
  }

  if (!rowVM) return null;

  const {
    punch: p,
    dateStr,
    dayName,
    isRejectedPhoto,
    totalH,
    breakH,
    hasPerm,
    permHours,
    isOtExplicitlyRejected,
    isOtExplicitlyApproved,
    isOtPending,
    finalOtHours,
    isSecondmentPunch,
    punchMethod,
    branchDisplayName,
    isManualPunch,
    sameDaySiblingMeta = null,
    otherBranchCoverageHints = [],
    operationalShiftDateBadge = null,
    detailsPayload
  } = rowVM;

  const shiftInHour = Number(String(p.timeIn || p.checkIn || p.inTime || '0').split(':')[0]);
  const isAlreadyShiftedForward = Boolean(p.actualPunchDate && String(p.actualPunchDate).slice(0, 10) < dateStr);
  const canShiftForward = Boolean(!p.isLiveActive && !p.isStaleUnclosed && p.timeOut && p.timeOut !== '—' && Number.isFinite(shiftInHour) && shiftInHour >= 17 && !isAlreadyShiftedForward);

  return (
    <tr
      style={{
        background: isRejectedPhoto ? '#fff1f2' : (hasPerm ? 'rgba(254, 243, 199, 0.25)' : 'transparent'),
        contentVisibility: 'auto',
        containIntrinsicSize: '0 54px'
      }}
    >
      <td style={{ textAlign: 'center', fontWeight: '700' }}>{index + 1}</td>
      <td style={{ fontWeight: '700' }}>
        {dateStr}
        {isRejectedPhoto && (
          <span style={{ display: 'block', marginTop: '3px', background: '#fee2e2', color: '#991b1b', border: '1px solid #f87171', padding: '2px 6px', borderRadius: '4px', fontSize: '10.5px', fontWeight: 800 }}>
            ⚠️ تم رفض البصمة بسبب رفض الصورة
          </span>
        )}
        {hasPerm && !isRejectedPhoto && (
          <span style={{ display: 'block', marginTop: '2px', background: '#fef3c7', color: '#b45309', border: '1px solid #fcd34d', padding: '1px 6px', borderRadius: '4px', fontSize: '10.5px', fontWeight: 800 }}>
            ⏰ معدلة بإذن (+{permHours} س)
          </span>
        )}
        {isManualPunch && (
          <span style={{ display: 'block', marginTop: '2px', background: '#e0f2fe', color: '#0369a1', border: '1px solid #bae6fd', padding: '1px 6px', borderRadius: '4px', fontSize: '10.5px', fontWeight: 800 }}>
            🖐️ بصمة يدوية
          </span>
        )}
        {p.isOfflineSynced && (
          <span style={{ display: 'block', marginTop: '2px', background: '#fef3c7', color: '#92400e', border: '1px solid #fde68a', padding: '1px 6px', borderRadius: '4px', fontSize: '10.5px', fontWeight: 800 }} title="سُجلت في وضع عدم الاتصال وموزامنة لاحقاً">
            📴 مزامنة أوفلاين {p.syncedAt ? `(${String(p.syncedAt).slice(11, 16)})` : ''}
          </span>
        )}
        {!isMultiBranchView && (p.branchId || p.branchName) && (
          <span style={{ display: 'block', marginTop: '2px', background: '#f0fdf4', color: '#166534', border: '1px solid #bbf7d0', padding: '1px 6px', borderRadius: '4px', fontSize: '10.5px', fontWeight: 800 }}>
            🏢 {branchDisplayName || p.branchName}
          </span>
        )}
        {p.isEmergencyCover && (
          <span style={{ display: 'block', marginTop: '2px', background: '#ffe4e6', color: '#be123c', border: '1px solid #fecdd3', padding: '1px 6px', borderRadius: '4px', fontSize: '10.5px', fontWeight: 800 }}>
            🚨 تغطية طوارئ {p.surgeAllowance ? `(+${p.surgeAllowance} ج.م)` : ''}
          </span>
        )}
        {(p.isScheduledOffDay || p.isWorkOnOffDay) && (
          <span style={{ display: 'block', marginTop: '2px', background: '#fef2f2', color: '#b91c1c', border: '1px solid #fca5a5', padding: '1px 6px', borderRadius: '4px', fontSize: '10.5px', fontWeight: 800 }}>
            ⚡ عمل في يوم راحة مجدول
          </span>
        )}
        {sameDaySiblingMeta && sameDaySiblingMeta.order >= 2 && (
          <span
            style={{
              display: 'block',
              marginTop: '2px',
              background: sameDaySiblingMeta.gapHours !== null && sameDaySiblingMeta.gapHours < 3 ? '#fffbeb' : '#f0f9ff',
              color: sameDaySiblingMeta.gapHours !== null && sameDaySiblingMeta.gapHours < 3 ? '#b45309' : '#0369a1',
              border: `1px solid ${sameDaySiblingMeta.gapHours !== null && sameDaySiblingMeta.gapHours < 3 ? '#fde68a' : '#bae6fd'}`,
              padding: '2px 6px',
              borderRadius: '4px',
              fontSize: '10px',
              fontWeight: 800
            }}
            title={`الوردية السابقة بنفس اليوم والفرع: ${sameDaySiblingMeta.prevTimeIn} ← ${sameDaySiblingMeta.prevTimeOut}`}
          >
            📌 وردية #{sameDaySiblingMeta.order} في نفس اليوم{sameDaySiblingMeta.gapHours !== null ? ` (فارق ${sameDaySiblingMeta.gapHours} س عن ${sameDaySiblingMeta.prevTimeIn}←${sameDaySiblingMeta.prevTimeOut})` : ''}
          </span>
        )}
        {operationalShiftDateBadge && (
          <span
            style={{
              display: 'block',
              marginTop: '2px',
              background: '#ecfeff',
              color: '#0e7490',
              border: '1px solid #a5f3fc',
              padding: '1px 6px',
              borderRadius: '4px',
              fontSize: '10px',
              fontWeight: 800
            }}
          >
            🔁 {operationalShiftDateBadge.autoReconciled ? 'مُرحّلة تلقائياً' : 'مُرحّلة تشغيلياً'} (بصمت {operationalShiftDateBadge.actualPunchDate})
          </span>
        )}
        {otherBranchCoverageHints.length > 0 && (
          <span
            style={{
              display: 'block',
              marginTop: '2px',
              background: '#f8fafc',
              color: '#475569',
              border: '1px solid #cbd5e1',
              padding: '1px 6px',
              borderRadius: '4px',
              fontSize: '10px',
              fontWeight: 700
            }}
          >
            🏢 تغطية أخرى بنفس اليوم: {otherBranchCoverageHints.map((h) => `${h.branchName} (${h.timeIn}→${h.timeOut})`).join(' · ')}
          </span>
        )}
        {isSecondmentPunch && (
          <span style={{ display: 'block', marginTop: '2px', background: '#eff6ff', color: '#1d4ed8', border: '1px solid #bfdbfe', padding: '1px 6px', borderRadius: '4px', fontSize: '10.5px', fontWeight: 800 }}>
            🔄 بصمة انتداب {p.deviceName || p.deviceSerial ? `- ماكينة [${p.deviceName || p.deviceSerial}]` : ''}
          </span>
        )}
      </td>
      <td style={{ fontWeight: '600' }}>{dayName}</td>

      {/* Punch Method / Source Badge */}
      <td style={{ textAlign: 'center' }}>
        <div style={{ display: 'inline-flex', flexDirection: 'column', alignItems: 'center', gap: '2px' }}>
          <span style={{
            background: punchMethod.bg,
            color: punchMethod.color,
            border: `1px solid ${punchMethod.border}`,
            padding: '3px 8px',
            borderRadius: '8px',
            fontWeight: '800',
            fontSize: '11px',
            display: 'inline-flex',
            alignItems: 'center',
            gap: '4px',
            whiteSpace: 'nowrap'
          }}>
            <span>{punchMethod.icon}</span>
            <span>{punchMethod.label}</span>
          </span>
          {punchMethod.subText && (
            <span style={{ fontSize: '9.5px', color: 'var(--muted)', opacity: 0.85, whiteSpace: 'nowrap' }}>
              {punchMethod.subText}
            </span>
          )}
        </div>
      </td>

      {/* Entry Time Pill */}
      <td style={{ textAlign: 'center' }}>
        <span style={{
          background: '#dcfce7',
          color: '#15803d',
          padding: '4px 10px',
          borderRadius: '12px',
          fontWeight: '800',
          fontSize: '12.5px',
          display: 'inline-block'
        }}>
          {(p.timeIn && p.timeIn !== '—') ? p.timeIn : (p.checkIn || p.inTime || '—')}
        </span>
      </td>

      {/* Exit Time Pill */}
      <td style={{ textAlign: 'center' }}>
        {p.isLiveActive ? (
          <span style={{ background: p.isOvernight ? '#ecfdf5' : '#dcfce7', color: '#15803d', border: `1px solid ${p.isOvernight ? '#6ee7b7' : '#86efac'}`, padding: '4px 10px', borderRadius: '12px', fontWeight: '800', fontSize: '11.5px', display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
            {p.isOvernight ? '🟢 🌙 وردية ليلية جارية' : '🟢 قيد العمل الآن'}
          </span>
        ) : (
          <span style={{
            background: '#fee2e2',
            color: '#b91c1c',
            padding: '4px 10px',
            borderRadius: '12px',
            fontWeight: '800',
            fontSize: '12.5px',
            display: 'inline-block'
          }}>
            {(p.timeOut && p.timeOut !== '—' && p.timeOut !== 'قيد العمل الآن') ? p.timeOut : (p.checkOut || p.outTime || '—')}
          </span>
        )}
      </td>

      {/* Break Hours Pill */}
      <td style={{ textAlign: 'center' }}>
        {breakH ? (
          <span style={{
            background: '#fef3c7',
            color: '#b45309',
            padding: '4px 8px',
            borderRadius: '10px',
            fontWeight: '700',
            fontSize: '12px'
          }}>
            {breakH} س
          </span>
        ) : (
          <span style={{ color: 'var(--muted)' }}>—</span>
        )}
      </td>

      {/* Net Hours */}
      <td style={{ textAlign: 'center' }}>
        <div style={{ color: isRejectedPhoto ? '#dc2626' : '#0d9488', fontWeight: '800', fontSize: '13.5px' }}>
          {isRejectedPhoto ? '0.00 س' : `${parseFloat(totalH).toFixed(2)} س`}
        </div>
        {!isRejectedPhoto && isOtExplicitlyApproved && finalOtHours > 0 && (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '2px', marginTop: '3px', background: '#dcfce7', color: '#15803d', border: '1px solid #86efac', padding: '1px 6px', borderRadius: '4px', fontSize: '10px', fontWeight: 800 }}>
            ⭐ +{finalOtHours.toFixed(2)} س إضافي معتمد
          </span>
        )}
        {!isRejectedPhoto && isOtPending && finalOtHours > 0 && (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '2px', marginTop: '3px', background: '#fef3c7', color: '#b45309', border: '1px solid #fde68a', padding: '1px 6px', borderRadius: '4px', fontSize: '10px', fontWeight: 800 }}>
            ⏳ +{finalOtHours.toFixed(2)} س إضافي معلق
          </span>
        )}
        {!isRejectedPhoto && isOtExplicitlyRejected && finalOtHours > 0 && (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '2px', marginTop: '3px', background: '#fee2e2', color: '#b91c1c', border: '1px solid #fca5a5', padding: '1px 6px', borderRadius: '4px', fontSize: '10px', fontWeight: 800 }}>
            ❌ إضافي مرفوض (+{finalOtHours.toFixed(2)} س)
          </span>
        )}
      </td>

      {/* Notes - Icon-only button to open DayDetailsModal */}
      <td style={{ textAlign: 'center' }}>
        <button
          type="button"
          onClick={() => onOpenDetails(detailsPayload)}
          title="عرض تفاصيل اليوم وسجل التعديلات"
          style={{
            padding: '5px 10px',
            borderRadius: '8px',
            border: '1px solid #cbd5e1',
            background: '#f8fafc',
            cursor: 'pointer',
            fontSize: '15px',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            color: '#0f766e',
            boxShadow: '0 1px 2px rgba(0,0,0,0.05)'
          }}
        >
          📋
        </button>
      </td>

      {/* Actions */}
      <td style={{ textAlign: 'center', whiteSpace: 'nowrap' }}>
        <div style={{ display: 'flex', gap: '4px', justifyContent: 'center', alignItems: 'center' }}>
          {p.isLiveActive ? (
            <>
              <span style={{ color: '#059669', fontSize: '11px', fontWeight: '800', background: '#ecfdf5', padding: '3px 8px', borderRadius: '6px', border: '1px solid #a7f3d0' }}>
                🟢 جاري الآن
              </span>
              <button
                type="button"
                className="btn btn-stop"
                style={{ padding: '3px 8px', fontSize: '11px', background: '#dc2626', color: '#fff', border: 'none', borderRadius: '6px', fontWeight: 800, cursor: isStoppingShift ? 'not-allowed' : 'pointer', whiteSpace: 'nowrap' }}
                title="إنهاء الوردية وتسجيل وقت الانصراف"
                disabled={isStoppingShift}
                onClick={() => onStopShiftForRow(p)}
              >
                ⏹ إنهاء
              </button>
              {typeof onReassignOperationalDate === 'function' && (canShiftForward || isAlreadyShiftedForward) && (
                <button
                  type="button"
                  className="btn btn-ghost"
                  style={{
                    padding: '3px 7px',
                    fontSize: '11px',
                    color: isAlreadyShiftedForward ? '#0e7490' : '#b45309',
                    border: `1px solid ${isAlreadyShiftedForward ? '#a5f3fc' : '#fde68a'}`,
                    background: isAlreadyShiftedForward ? '#ecfeff' : '#fffbeb',
                    borderRadius: '6px',
                    fontWeight: 800,
                    cursor: 'pointer',
                    whiteSpace: 'nowrap'
                  }}
                  title={isAlreadyShiftedForward ? 'إرجاع التاريخ التشغيلي إلى تاريخ البصمة الأصلي (-1 يوم)' : 'ترحيل التاريخ التشغيلي للوردية الليلية لليوم التالي (+1 يوم)'}
                  onClick={() => onReassignOperationalDate(p, isAlreadyShiftedForward ? -1 : 1)}
                >
                  {isAlreadyShiftedForward ? '↩ الأصل' : '📅 +1 يوم'}
                </button>
              )}
              <button
                type="button"
                className="btn btn-ghost"
                style={{ padding: '3px 8px', fontSize: '11.5px', color: '#0284c7', border: '1px solid #bae6fd', background: '#f0f9ff' }}
                title="تعديل البصمة"
                onClick={() => onOpenEdit(p)}
              >
                ✏️
              </button>
              <button
                type="button"
                className="del-btn"
                style={{ padding: '3px 6px', fontSize: '11px' }}
                title="حذف البصمة"
                onClick={() => onDeletePunch(p)}
              >
                🗑️
              </button>
            </>
          ) : p.isStaleUnclosed ? (
            <>
              <span style={{ color: '#b45309', fontSize: '11px', fontWeight: '800', background: '#fffbeb', padding: '3px 8px', borderRadius: '6px', border: '1px solid #fde68a' }}>
                ⚠️ غير مكتملة
              </span>
              <button
                type="button"
                className="btn btn-warning"
                style={{ padding: '3px 8px', fontSize: '11px', background: '#d97706', color: '#fff', border: 'none', borderRadius: '6px', fontWeight: 800, cursor: isStoppingShift ? 'not-allowed' : 'pointer', whiteSpace: 'nowrap' }}
                title="إغلاق الوردية السابقة واعتماد ساعاتها"
                disabled={isStoppingShift}
                onClick={() => onStopShiftForRow(p)}
              >
                ⏹ إغلاق
              </button>
              {typeof onReassignOperationalDate === 'function' && (canShiftForward || isAlreadyShiftedForward) && (
                <button
                  type="button"
                  className="btn btn-ghost"
                  style={{
                    padding: '3px 7px',
                    fontSize: '11px',
                    color: isAlreadyShiftedForward ? '#0e7490' : '#b45309',
                    border: `1px solid ${isAlreadyShiftedForward ? '#a5f3fc' : '#fde68a'}`,
                    background: isAlreadyShiftedForward ? '#ecfeff' : '#fffbeb',
                    borderRadius: '6px',
                    fontWeight: 800,
                    cursor: 'pointer',
                    whiteSpace: 'nowrap'
                  }}
                  title={isAlreadyShiftedForward ? 'إرجاع التاريخ التشغيلي إلى تاريخ البصمة الأصلي (-1 يوم)' : 'ترحيل التاريخ التشغيلي للوردية الليلية لليوم التالي (+1 يوم)'}
                  onClick={() => onReassignOperationalDate(p, isAlreadyShiftedForward ? -1 : 1)}
                >
                  {isAlreadyShiftedForward ? '↩ الأصل' : '📅 +1 يوم'}
                </button>
              )}
              <button
                type="button"
                className="btn btn-ghost"
                style={{ padding: '3px 8px', fontSize: '11.5px', color: '#0284c7', border: '1px solid #bae6fd', background: '#f0f9ff' }}
                title="تعديل البصمة"
                onClick={() => onOpenEdit(p)}
              >
                ✏️
              </button>
              <button
                type="button"
                className="del-btn"
                style={{ padding: '3px 6px', fontSize: '11px' }}
                title="حذف البصمة"
                onClick={() => onDeletePunch(p)}
              >
                🗑️
              </button>
            </>
          ) : (
            <>
              {isRejectedPhoto && (
                <button
                  type="button"
                  className="btn btn-success"
                  style={{ padding: '3px 8px', fontSize: '11px', background: '#10b981', color: '#fff', border: 'none', borderRadius: '6px', fontWeight: 800, cursor: 'pointer', whiteSpace: 'nowrap' }}
                  title="احتساب وتفعيل البصمة في نظام الأجور"
                  onClick={() => onApproveAndCalculateShift(p)}
                >
                  ✅ احتساب البصمة
                </button>
              )}
              {!isRejectedPhoto && isOtPending && finalOtHours > 0 && (
                <>
                  <button
                    type="button"
                    className="btn btn-success"
                    style={{ padding: '3px 8px', fontSize: '11px', background: 'linear-gradient(135deg, #16a34a, #15803d)', color: '#fff', border: 'none', borderRadius: '6px', fontWeight: 800, cursor: 'pointer', whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: '3px' }}
                    title="اعتماد الساعات الإضافية فوراً في نظام الرواتب"
                    onClick={() => onQuickApproveOvertime(p)}
                  >
                    ✅ اعتماد الإضافي (+{finalOtHours.toFixed(2)} س)
                  </button>
                  <button
                    type="button"
                    className="btn btn-danger"
                    style={{ padding: '3px 8px', fontSize: '11px', background: 'linear-gradient(135deg, #ef4444, #dc2626)', color: '#fff', border: 'none', borderRadius: '6px', fontWeight: 800, cursor: 'pointer', whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: '3px' }}
                    title="رفض الساعات الإضافية واستبعادها من الحساب المالي"
                    onClick={() => onQuickRejectOvertime(p)}
                  >
                    ❌ رفض الإضافي
                  </button>
                </>
              )}
              {typeof onReassignOperationalDate === 'function' && (canShiftForward || isAlreadyShiftedForward) && (
                <button
                  type="button"
                  className="btn btn-ghost"
                  style={{
                    padding: '3px 7px',
                    fontSize: '11px',
                    color: isAlreadyShiftedForward ? '#0e7490' : '#b45309',
                    border: `1px solid ${isAlreadyShiftedForward ? '#a5f3fc' : '#fde68a'}`,
                    background: isAlreadyShiftedForward ? '#ecfeff' : '#fffbeb',
                    borderRadius: '6px',
                    fontWeight: 800,
                    cursor: 'pointer',
                    whiteSpace: 'nowrap'
                  }}
                  title={isAlreadyShiftedForward ? 'إرجاع التاريخ التشغيلي إلى تاريخ البصمة الأصلي (-1 يوم)' : 'ترحيل التاريخ التشغيلي للوردية الليلية لليوم التالي (+1 يوم)'}
                  onClick={() => onReassignOperationalDate(p, isAlreadyShiftedForward ? -1 : 1)}
                >
                  {isAlreadyShiftedForward ? '↩ الأصل' : '📅 +1 يوم'}
                </button>
              )}
              <button
                type="button"
                className="btn btn-ghost"
                style={{ padding: '3px 8px', fontSize: '11.5px', color: '#0284c7', border: '1px solid #bae6fd', background: '#f0f9ff' }}
                title="تعديل البصمة"
                onClick={() => onOpenEdit(p)}
              >
                ✏️ تعديل
              </button>
              <button
                type="button"
                className="del-btn"
                style={{ padding: '3px 6px', fontSize: '11px' }}
                title="حذف البصمة"
                onClick={() => onDeletePunch(p)}
              >
                🗑️
              </button>
            </>
          )}
        </div>
      </td>
    </tr>
  );
});

export default AttendanceTimelineRow;
