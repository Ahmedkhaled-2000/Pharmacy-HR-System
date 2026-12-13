import React, { useState } from 'react';
import { Users } from 'lucide-react';

/**
 * 📊 BranchStaffDensityChart
 * الرسم البياني لكثافة وتداخل الموظفين لكل ساعة من ساعات اليوم الـ 24
 * مع التوافق 100% مع المخطط الأفقي وإظهار البطاقات العائمة التفاعلية
 */
export default function BranchStaffDensityChart({
  hourlyDensity = [],
  branchOperatingHours = null,
  selectedHour = null,
  timeDirection = 'rtl',
  roleFilter = 'all',
  onChangeRoleFilter = () => {},
  availableRoleGroups = [],
  scrollContainerRef = null,
  trackContainerRef = null,
  onChartScroll = undefined,
  onSelectHour = () => {}
}) {
  const isRTL = timeDirection === 'rtl';
  const [hoveredHourData, setHoveredHourData] = useState(null); // { item, clientX, clientY }

  const presetPills = [
    { key: 'all', label: 'الكل (شامل المدير)' },
    { key: 'non_manager', label: 'الكل (بدون المدير)' },
    { key: 'pharmacist', label: '💊 الصيادلة فقط' },
    { key: 'assistant_pharmacist', label: '🧑‍⚕️ مساعد صيدلي' },
    { key: 'delivery', label: '🛵 الدليفري' },
    { key: 'cashier', label: '💳 الكاشير' }
  ];
  const presetKeys = new Set(presetPills.map((p) => p.key));
  const dynamicPills = (Array.isArray(availableRoleGroups) ? availableRoleGroups : [])
    .filter((rg) => rg && rg.groupKey && !presetKeys.has(rg.groupKey) && !rg.isExempt)
    .map((rg) => ({
      key: rg.groupKey,
      label: `${rg.groupKey === 'warehouse' ? '📦' : rg.groupKey === 'data_entry' ? '⌨️' : '👤'} ${rg.groupLabel}`
    }));
  const filterPills = [...presetPills, ...dynamicPills];

  // إيجاد أقصى عدد موظفين لتحديد ارتفاع الأعمدة البيانية نسبياً
  const maxCount = Math.max(1, ...hourlyDensity.map((h) => h.count || 0));

  return (
    <div
      style={{
        background: '#ffffff',
        border: '1px solid #cbd5e1',
        borderRadius: '12px',
        padding: '16px 20px',
        marginTop: '16px',
        boxShadow: '0 4px 6px -1px rgba(0,0,0,0.05), 0 2px 4px -2px rgba(0,0,0,0.05)'
      }}
    >
      {/* الترويسة والمعلومات الإرشادية */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '12px',
          marginBottom: '14px',
          paddingBottom: '10px',
          borderBottom: '1px solid #f1f5f9',
          direction: 'rtl'
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <div
            style={{
              width: '34px',
              height: '34px',
              borderRadius: '8px',
              background: '#e0f2fe',
              color: '#0284c7',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center'
            }}
          >
            <Users size={19} />
          </div>
          <div>
            <h4 style={{ margin: 0, fontSize: '15px', fontWeight: 800, color: '#0f172a' }}>
              عدد الموظفين في كل ساعة (Hourly Staff Overlap)
            </h4>
            <p style={{ margin: 0, fontSize: '12px', color: '#64748b' }}>
              متابعة تداخل الورديات وكثافة الحضور الفعلي وتحديد فترات الذروة وثغرات التغطية
            </p>
          </div>
        </div>

        {/* مؤشر ساعات عمل الفرع */}
        {branchOperatingHours && (
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
              background: branchOperatingHours.is24h ? '#ecfdf5' : '#f0f9ff',
              border: `1px solid ${branchOperatingHours.is24h ? '#a7f3d0' : '#bae6fd'}`,
              color: branchOperatingHours.is24h ? '#065f46' : '#0369a1',
              padding: '4px 12px',
              borderRadius: '20px',
              fontSize: '12px',
              fontWeight: 800
            }}
          >
            <span>{branchOperatingHours.is24h ? '🟢' : '🏢'}</span>
            <span>ساعات عمل الفرع المعتمدة: {branchOperatingHours.label}</span>
          </div>
        )}
      </div>

      {/* أزرار تصفية الوظائف (Role Filter Pills) */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '6px',
          marginBottom: '12px',
          direction: 'rtl'
        }}
      >
        <span style={{ fontSize: '11.5px', fontWeight: 800, color: '#475569', marginLeft: '4px' }}>
          تصفية التغطية حسب الوظيفة:
        </span>
        {filterPills.map((pill) => {
          const active = roleFilter === pill.key;
          return (
            <button
              key={pill.key}
              type="button"
              onClick={() => onChangeRoleFilter(pill.key)}
              style={{
                padding: '4px 10px',
                borderRadius: '999px',
                fontSize: '11.5px',
                fontWeight: 800,
                cursor: 'pointer',
                background: active ? '#0284c7' : '#f8fafc',
                color: active ? '#ffffff' : '#334155',
                border: `1px solid ${active ? '#0284c7' : '#cbd5e1'}`,
                transition: 'all 0.15s ease'
              }}
            >
              {pill.label}
            </button>
          );
        })}
      </div>

      {/* منطقة الرسم البياني (متزامنة التمرير والاتجاه مع المخطط الزمني أعلاه) */}
      <div
        ref={scrollContainerRef}
        onScroll={onChartScroll}
        style={{ overflowX: 'auto', paddingBottom: '8px', direction: isRTL ? 'rtl' : 'ltr' }}
      >
        <div
          ref={trackContainerRef}
          style={{
            minWidth: '1100px',
            display: 'grid',
            gridTemplateColumns: 'repeat(24, 1fr)',
            gap: '4px',
            alignItems: 'end',
            height: '130px',
            paddingTop: '25px',
            borderBottom: '2px solid #cbd5e1',
            direction: isRTL ? 'rtl' : 'ltr'
          }}
        >
          {hourlyDensity.map((item) => {
            const count = item.count || 0;
            const isSelected = selectedHour === item.hour;
            const isHovered = hoveredHourData?.item?.hour === item.hour;
            const isInBranchHours = item.isInBranchHours !== false;
            const isPharmGap = Boolean(item.isPharmacistGap);

            // حساب الارتفاع النسبي (الحد الأدنى 28px عند وجود موظف)
            const heightPercent = maxCount > 0 ? (count / maxCount) : 0;
            const barHeight = count === 0 ? 10 : Math.max(28, Math.round(heightPercent * 85));

            // تحديد اللون والحالة بدقة ووضوح عالي
            let barBg = '#e2e8f0';
            let barBorder = '#cbd5e1';
            let textColor = '#64748b';

            if (!isInBranchHours) {
              barBg = count > 0 ? '#fef3c7' : '#f1f5f9';
              barBorder = count > 0 ? '#fcd34d' : '#e2e8f0';
              textColor = count > 0 ? '#b45309' : '#94a3b8';
            } else if (count === 0) {
              barBg = '#fee2e2';
              barBorder = '#fca5a5';
              textColor = '#dc2626';
            } else if (isPharmGap) {
              barBg = '#ffedd5';
              barBorder = '#fb923c';
              textColor = '#c2410c';
            } else if (count === 1) {
              barBg = '#fef3c7';
              barBorder = '#fcd34d';
              textColor = '#d97706';
            } else if (count >= 2 && count <= 3) {
              barBg = '#dcfce7';
              barBorder = '#86efac';
              textColor = '#15803d';
            } else {
              barBg = '#e0e7ff';
              barBorder = '#a5b4fc';
              textColor = '#4338ca';
            }

            if (isSelected) {
              barBorder = '#0284c7';
              barBg = '#bae6fd';
            }

            return (
              <div
                key={item.hour}
                onClick={() => onSelectHour(isSelected ? null : item.hour)}
                onMouseEnter={(e) => {
                  const rect = e.currentTarget.getBoundingClientRect();
                  setHoveredHourData({
                    item,
                    clientX: rect.left + rect.width / 2,
                    clientY: rect.top
                  });
                }}
                onMouseLeave={() => setHoveredHourData(null)}
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'flex-end',
                  height: '100%',
                  cursor: 'pointer',
                  position: 'relative'
                }}
              >
                {isPharmGap && (
                  <span
                    style={{
                      fontSize: '9px',
                      fontWeight: 900,
                      color: '#dc2626',
                      lineHeight: 1,
                      marginBottom: '1px'
                    }}
                    title="عجز صيدلي: 0 صيادلة متواجدين"
                  >
                    ⚠️
                  </span>
                )}
                {/* الرقم أعلى العمود البياني */}
                <div
                  style={{
                    fontSize: '12.5px',
                    fontWeight: 900,
                    color: textColor,
                    marginBottom: '4px',
                    transition: 'transform 0.15s ease',
                    transform: isHovered || isSelected ? 'scale(1.25)' : 'scale(1)'
                  }}
                >
                  {count}
                </div>

                {/* العمود البياني */}
                <div
                  style={{
                    width: '100%',
                    height: `${barHeight}px`,
                    background: barBg,
                    border: `1px solid ${barBorder}`,
                    borderRadius: '4px 4px 0 0',
                    transition: 'all 0.2s ease',
                    boxShadow: isHovered || isSelected ? '0 4px 10px rgba(0,0,0,0.15)' : 'none'
                  }}
                />
              </div>
            );
          })}
        </div>

        {/* سطر تسميات الساعات أسفل الأعمدة البيانية (00:00 -> 23:00) */}
        <div
          style={{
            minWidth: '1100px',
            display: 'grid',
            gridTemplateColumns: 'repeat(24, 1fr)',
            gap: '4px',
            marginTop: '8px',
            direction: isRTL ? 'rtl' : 'ltr'
          }}
        >
          {hourlyDensity.map((item) => (
            <div
              key={item.hour}
              onClick={() => onSelectHour(selectedHour === item.hour ? null : item.hour)}
              style={{
                textAlign: 'center',
                fontSize: '11px',
                fontWeight: selectedHour === item.hour ? 900 : 700,
                color: selectedHour === item.hour ? '#0284c7' : '#475569',
                cursor: 'pointer',
                position: 'relative',
                paddingTop: '14px'
              }}
            >
              {item.hour === 23 && (
                <span
                  style={{
                    position: 'absolute',
                    [isRTL ? 'left' : 'right']: '1px',
                    top: '0px',
                    fontSize: '8.5px',
                    fontWeight: 800,
                    color: '#dc2626',
                    background: '#fee2e2',
                    padding: '0 3px',
                    borderRadius: '4px',
                    lineHeight: '13px'
                  }}
                  title="نهاية اليوم 23:59"
                >
                  23:59
                </span>
              )}
              {item.hourLabel}
            </div>
          ))}
        </div>
      </div>

      {/* ── البطاقة العائمة الطافية الحرة (Fixed Viewport Floating Tooltip) لمنع الاقتطاع نهائياً ── */}
      {hoveredHourData && (
        <div
          style={{
            position: 'fixed',
            top: `${Math.max(10, hoveredHourData.clientY - 160)}px`,
            left: `${Math.min(window.innerWidth - 310, Math.max(10, hoveredHourData.clientX - 130))}px`,
            zIndex: 99999,
            background: '#0f172a',
            color: '#ffffff',
            padding: '10px 14px',
            borderRadius: '10px',
            fontSize: '12px',
            maxWidth: '300px',
            boxShadow: '0 10px 25px -5px rgba(0,0,0,0.4)',
            pointerEvents: 'none',
            textAlign: 'right',
            direction: 'rtl'
          }}
        >
          <div style={{ fontWeight: 800, color: '#38bdf8', marginBottom: '3px' }}>
            الساعة: {hoveredHourData.item.hourLabel}
          </div>
          <div>
            المعروض بالفلتر: <strong>{hoveredHourData.item.count} موظفين</strong>
            {hoveredHourData.item.totalCount !== undefined && hoveredHourData.item.totalCount !== hoveredHourData.item.count && (
              <span style={{ color: '#94a3b8', fontSize: '11px' }}> (إجمالي الفرع: {hoveredHourData.item.totalCount})</span>
            )}
          </div>
          {hoveredHourData.item.isPharmacistGap && (
            <div style={{ marginTop: '4px', background: '#7f1d1d', color: '#fecaca', padding: '3px 7px', borderRadius: '6px', fontSize: '11px', fontWeight: 800 }}>
              ⚠️ عجز صيدلي! (0 صيادلة متواجدين في هذه الساعة)
            </div>
          )}
          {hoveredHourData.item.roleBreakdown && Object.keys(hoveredHourData.item.roleBreakdown).length > 0 && (
            <div style={{ fontSize: '11px', color: '#bae6fd', marginTop: '4px', lineHeight: 1.5 }}>
              • {Object.values(hoveredHourData.item.roleBreakdown).map((rb) => `${rb.groupLabel}: ${rb.count}`).join(' · ')}
            </div>
          )}
          <div style={{ fontSize: '11px', color: '#94a3b8', marginTop: '2px' }}>
            {hoveredHourData.item.isInBranchHours ? '🟢 ضمن أوقات عمل الفرع الرسمية' : '🌙 خارج أوقات عمل الفرع'}
          </div>
          {hoveredHourData.item.employees && hoveredHourData.item.employees.length > 0 && (
            <div style={{ marginTop: '6px', borderTop: '1px solid #334155', paddingTop: '6px', maxHeight: '120px', overflowY: 'auto' }}>
              {hoveredHourData.item.employees.map((emp) => (
                <div key={emp.id} style={{ color: '#e2e8f0', fontSize: '11.5px', marginBottom: '2px' }}>
                  • {emp.name} {emp.jobTitle || emp.role ? `(${emp.jobTitle || emp.role})` : ''}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* شريط الإيضاح اللوني المصغر أسفل الرسم البياني */}
      <div
        style={{
          display: 'flex',
          gap: '16px',
          alignItems: 'center',
          flexWrap: 'wrap',
          marginTop: '14px',
          paddingTop: '10px',
          borderTop: '1px dashed #e2e8f0',
          fontSize: '12.5px',
          color: '#334155',
          direction: 'rtl'
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
          <span style={{ width: '14px', height: '14px', background: '#fee2e2', border: '1px solid #fca5a5', borderRadius: '3px' }} />
          <span>0 موظف (فراغ تغطية حرج)</span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
          <span style={{ width: '14px', height: '14px', background: '#ffedd5', border: '1px solid #fb923c', borderRadius: '3px' }} />
          <span>⚠️ عجز صيدلي (0 صيادلة رغم وجود طاقم)</span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
          <span style={{ width: '14px', height: '14px', background: '#fef3c7', border: '1px solid #fcd34d', borderRadius: '3px' }} />
          <span>1 موظف (تغطية فردية)</span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
          <span style={{ width: '14px', height: '14px', background: '#dcfce7', border: '1px solid #86efac', borderRadius: '3px' }} />
          <span>2-3 موظفين (تغطية مثالية)</span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
          <span style={{ width: '14px', height: '14px', background: '#e0e7ff', border: '1px solid #a5b4fc', borderRadius: '3px' }} />
          <span>4+ موظفين (ذروة وتداخل)</span>
        </div>
      </div>
    </div>
  );
}
